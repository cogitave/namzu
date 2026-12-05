/**
 * Conversation persistence for the CLI, built on the SDK's session log.
 *
 * Every conversation is one session: an append-only, hash-chained JSONL file
 * at `$NAMZU_HOME/projects/<slug>/<session-id>.jsonl`. The log is the source
 * of truth. The rebuildable index at `$NAMZU_HOME/index.sqlite` answers the
 * questions a list needs (which sessions this project has, which one a
 * desktop key names) and is refreshed from the log after every write here.
 *
 * The CLI writes only the records that happen outside a turn: the
 * `session_started` that creates a conversation, `session_updated` for its
 * title, archive flag and caller-side names, and the `compaction` record that
 * seeds a fork with the history it copied. Messages and turns are appended by
 * the kernel's turn recorder while `query()` runs, under the session lease.
 *
 * This is what powers `/resume`: list recent sessions, fold a chosen
 * session's messages, and keep chatting in it. The project is the canonical
 * checkout root, so every directory of one checkout shares its history.
 */

import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync } from 'node:fs'
import { lstat, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
	type AccountBoundReason,
	type AssistantMessage,
	DiskSessionGoalStore,
	DiskSessionLog,
	type Message,
	ProjectDocumentSchema,
	type ProjectId,
	type Session,
	type SessionGoalStore,
	type SessionId,
	type SessionIndex,
	type SessionLease,
	type SessionLog,
	SessionPaths,
	type SessionRecord,
	type SessionRecordDraft,
	type SessionStartedRecord,
	type TenantId,
	type TopicId,
	type UserMessage,
	accountBoundPayload,
	asSessionId,
	asTopicId,
	ensureProject,
	foldSessionMessages,
	generateSessionId,
	hashedSlugForCwd,
	isEntityId,
	openSessionIndex,
	readSessionLog,
	selectAssistantText,
	slugForCwd,
} from '@namzu/sdk'
import { palAtWorkspace } from '../../pals/store.js'
import { isDefaultAccountId } from '../accounts/binding.js'
import {
	type PullRequestLink,
	pullRequestOfRecords,
	pullRequestRef,
} from '../github/pull-request.js'
import { resolveNamzuHome } from '../state/home.js'
import { loadIdentity, readIdentity } from '../state/identity.js'
import { ensurePrivateStateDirectory } from '../state/private-directory.js'
import { cliProjectRoot } from '../state/project.js'
import {
	type ConversationFacts,
	type ConversationRecords,
	type SkillHooksFact,
	conversationFactsOf,
	foldConversationFacts,
} from './conversation-facts.js'
import { titleFromMessages } from './display-title.js'
import { rememberJournal } from './journal-trail.js'

/**
 * The part of the kernel's `SessionStore` contract the CLI still reads: one
 * session by id, scoped to the tenant. Derived from the session's log, so it
 * can never disagree with it. The goal store takes this for its ownership
 * check.
 */
export interface CliSessionCatalog {
	getSession(sessionId: SessionId, tenantId: TenantId): Promise<Session | null>
}

/** Fresh project and tenant ownership for direct journal reads; no installation index is opened. */
export interface CliSessionScope {
	/** Absolute `NAMZU_HOME`. */
	readonly root: string
	/** The project's layout under `root`. */
	readonly paths: SessionPaths
	/** The project's directory name under `projects/`. */
	readonly slug: string
	/** The canonical checkout root, or the validated Pal control directory's stored spelling. */
	readonly projectRoot: string
	readonly projectId: ProjectId
	readonly topicId: TopicId
	readonly tenantId: TenantId
	/** Sessions by id, read from their logs. */
	readonly store: CliSessionCatalog
}

export interface CliSessions extends CliSessionScope {
	/** The rebuildable index over every session log under `root`. */
	readonly index: SessionIndex
	/** Durable completion goal owned by each conversation Session. */
	readonly goals: SessionGoalStore
}

/** The exact scope needed to verify and fold one persisted conversation. */
export type ConversationReadContext = Pick<CliSessionScope, 'paths' | 'projectId' | 'tenantId'>

/** Persisted conversation ownership and history; no goal or UI sidecars are needed for retrieval. */
export type ConversationContext = Pick<
	CliSessions,
	'root' | 'paths' | 'slug' | 'projectId' | 'topicId' | 'tenantId' | 'store' | 'index'
>

export interface RecentConversation {
	readonly id: SessionId
	readonly title: string
	/**
	 * Whether a person chose that title, or it was taken from the first thing
	 * they typed.
	 *
	 * Surfaced rather than inferred, because the two read identically in a
	 * list and mean different things: a derived title changes meaning as a
	 * conversation moves on from its opening question, and a named one does
	 * not. `/resume` is the place that difference matters.
	 */
	readonly named: boolean
	readonly updatedAt: string
	readonly count: number
	readonly preview?: string
	/** The first thing the person typed, line breaks kept, for search and the picker's preview. */
	readonly firstPrompt?: string
	/** The folder's short name; set only on rows listed from another folder. */
	readonly folder?: string
	/** The pull request this conversation made or worked on, when its log links one. */
	readonly pr?: PullRequestLink
	/** The log holds at least one reply from the assistant that a person could read. */
	readonly replied?: true
}

export interface OpenSessionsOptions {
	/** Exact `NAMZU_HOME`; test/embedding seam. */
	readonly stateRoot?: string
	/** OS-home and environment seams used by the application-home resolver. */
	readonly home?: string
	readonly env?: NodeJS.ProcessEnv
	/** Index backend; `auto` (the default) uses SQLite when `node:sqlite` loads. */
	readonly indexBackend?: 'auto' | 'sqlite' | 'scan'
	/** Inspect existing history without initializing identity, project or SQLite files. */
	readonly readOnly?: boolean
	/** Open the index without waiting for it to catch up with every log; reads wait for it. */
	readonly syncInBackground?: boolean
	/**
	 * Open the index without reading any log; the first list, search or lookup catches
	 * it up, and a write never does. On unless set to false, so no caller pays for the
	 * whole history just to open the store.
	 */
	readonly syncOnDemand?: boolean
}

/** Who created a conversation, as its `session_started.agent` records it. */
const CLI_AGENT = { id: 'namzu-cli', name: 'Namzu' } as const

/** How long a write outside a turn waits for a lease another writer holds. */
const LEASE_WAIT_MS = 5_000
const LEASE_POLL_MS = 25
const LEASE_TTL_MS = 30_000

/**
 * Open (or initialize) the working directory's project and installation tenant
 * for direct journal reads. This does not open or synchronize the index.
 *
 * The project is the nearest checkout root (a `.git` file or directory), so
 * worktrees and nested repositories keep distinct history while every
 * directory of one checkout shares it. Tool cwd is unchanged.
 */
export async function openSessionScope(
	cwd: string,
	options: Pick<OpenSessionsOptions, 'stateRoot' | 'home' | 'env' | 'readOnly'> = {},
): Promise<CliSessionScope> {
	const workingDirectory = await realpath(resolve(cwd))
	const root = resolve(
		options.stateRoot ??
			resolveNamzuHome({
				...(options.home !== undefined ? { home: options.home } : {}),
				...(options.env !== undefined ? { env: options.env } : {}),
			}),
	)
	// Owner-only when this creates it: the home holds the conversation index.
	// An existing home keeps its mode (NAMZU_HOME can name a folder shared on
	// purpose); the files that hold conversation text are owner-only themselves.
	if (!options.readOnly) mkdirSync(root, { recursive: true, mode: 0o700 })
	// A transient copy reads only existing ownership. It must not initialize
	// persistent metadata merely to discover that there is nothing to resume.
	const identity = options.readOnly ? readIdentity(root) : loadIdentity(root)
	if (!identity) {
		throw Object.assign(new Error('No existing installation identity to resume.'), {
			code: 'ENOENT',
		})
	}
	const tenantId = identity.tenantId
	const projectsDir = options.readOnly
		? join(root, 'projects')
		: ensurePrivateStateDirectory(root, 'projects')
	// A Pal's private workspace is its project even if NAMZU_HOME was configured
	// under some outer Git checkout. It must never inherit that checkout's logs.
	const pal = palAtWorkspace(cwd, root)
	const palDirectory = pal ? lstatSync(pal.workspace, { bigint: true }) : undefined
	const projectCwd = pal ? workingDirectory : cliProjectRoot(workingDirectory)
	const project = options.readOnly
		? await readExistingProject(root, projectCwd)
		: await ensureProject({ home: root, cwd: projectCwd })
	if (pal && palDirectory) {
		// Native Windows realpath may change casing without changing the project.
		// Its document stays canonical, while Pal journal ownership uses the exact
		// stored control path. Revalidate that authority after project preparation.
		if (
			project.cwd !== pal.workspace &&
			(process.platform !== 'win32' || project.cwd.toLowerCase() !== pal.workspace.toLowerCase())
		)
			throw new Error('Pal workspace identity changed while opening its conversations.')
		const preparedDirectory = await lstat(project.cwd, { bigint: true })
		const current = palAtWorkspace(cwd, root)
		const liveDirectory = current ? lstatSync(current.workspace, { bigint: true }) : undefined
		const sameDirectory = (entry: typeof palDirectory | undefined) =>
			entry?.isDirectory() &&
			!entry.isSymbolicLink() &&
			palDirectory.ino > 0n &&
			entry.dev === palDirectory.dev &&
			entry.ino === palDirectory.ino &&
			entry.birthtimeNs === palDirectory.birthtimeNs
		if (
			!current ||
			current.id !== pal.id ||
			current.workspace !== pal.workspace ||
			!sameDirectory(preparedDirectory) ||
			!sameDirectory(liveDirectory)
		)
			throw new Error('Pal workspace identity changed while opening its conversations.')
	}
	if (!options.readOnly) ensurePrivateStateDirectory(projectsDir, project.slug)
	const paths = new SessionPaths({ home: root, slug: project.slug })
	const partial = {
		root,
		paths,
		slug: project.slug,
		projectRoot: pal?.workspace ?? project.cwd,
		projectId: project.projectId,
		topicId: topicIdFor(project.projectId),
		tenantId,
	}
	const store: CliSessionCatalog = {
		getSession: (sessionId, tenant) => readSessionEntity(partial, sessionId, tenant),
	}
	return { ...partial, store }
}

function parseJsonOrUndefined(raw: string): unknown {
	try {
		return JSON.parse(raw)
	} catch {
		return undefined
	}
}

/** Read project ownership without ensureProject's mkdir/publish side effects. */
async function readExistingProject(home: string, directory: string) {
	const cwd = await realpath(directory)
	for (const slug of [slugForCwd(cwd), hashedSlugForCwd(cwd)]) {
		let raw: string
		try {
			raw = await readFile(join(home, 'projects', slug, 'project.json'), 'utf8')
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
			throw error
		}
		// A project file this version cannot read is not an owner: skip it rather than failing the resume.
		const read = ProjectDocumentSchema.safeParse(parseJsonOrUndefined(raw))
		if (!read.success) continue
		const project = read.data
		if (project.cwd === cwd) return { ...project, slug }
	}
	throw Object.assign(new Error('No existing project history to resume.'), { code: 'ENOENT' })
}

/** Open the same owned scope with its synchronized installation index and goal store. */
export async function openSessions(
	cwd: string,
	options: OpenSessionsOptions = {},
): Promise<CliSessions> {
	const scope = await openSessionScope(cwd, options)
	const index = await openSessionIndex({
		home: scope.root,
		...(options.readOnly
			? { backend: 'scan' as const }
			: options.indexBackend
				? { backend: options.indexBackend }
				: {}),
		...(options.syncInBackground ? { syncInBackground: true } : {}),
		...(options.syncOnDemand !== false ? { syncOnDemand: true } : {}),
	})
	return {
		...scope,
		index,
		goals: new DiskSessionGoalStore({ rootDir: scope.paths.projectDir(), sessions: scope.store }),
	}
}

/** Release the index's database handle. Idempotent. */
export function closeSessions(s: Pick<CliSessions, 'index'>): void {
	try {
		s.index.close()
	} catch {
		// Already closed.
	}
}

/** One stable CLI topic per logical workspace, without an extra binding file. */
function topicIdFor(projectId: ProjectId): TopicId {
	const digest = createHash('sha256').update(`namzu:cli-topic:${projectId}`).digest('hex')
	return asTopicId(
		`${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`,
	)
}

// ─── the log ──────────────────────────────────────────────────────────────

/**
 * Record which account a conversation now runs under. Written between turns,
 * under the writer lease, and only for an account other than the provider's
 * usual sign-in: a conversation that never leaves it writes nothing. Writes
 * nothing when the log already ends in this binding, so a rebuilt session or a
 * resume does not repeat it. Returns whether a record was written.
 */
export async function recordAccountBound(
	s: Pick<CliSessions, 'paths' | 'slug' | 'index'>,
	sessionId: SessionId,
	binding: {
		readonly accountId: string
		readonly provider: string
		readonly reason: AccountBoundReason
	},
): Promise<boolean> {
	const facts = await readConversationFacts(s, sessionId, 'tolerant')
	const last = facts?.accountBinding(binding.provider)
	if (last === binding.accountId) return false
	// Nothing to undo: a conversation that never left the usual sign-in writes nothing.
	if (last === undefined && isDefaultAccountId(binding.accountId)) return false
	const payload = accountBoundPayload(binding.accountId, binding.provider, binding.reason)
	await appendOutsideTurn(s, sessionId, [payload], 'record account')
	return true
}

/** The file a root conversation's log lives in. */
export function conversationLogPath(s: Pick<CliSessions, 'paths'>, sessionId: SessionId): string {
	return s.paths.sessionLog({ sessionId })
}

/** A writer handle on one conversation's log. */
export function openConversationLog(
	s: Pick<CliSessions, 'paths'>,
	sessionId: SessionId,
): DiskSessionLog {
	return DiskSessionLog.at(s.paths, { sessionId })
}

function holderName(): string {
	return `namzu-cli:${process.pid}:${randomUUID()}`
}

/**
 * Take a conversation's writer lease, waiting briefly for another writer.
 *
 * A turn holds the lease while it runs, so a write between turns only ever
 * waits for a turn that is settling. One that is still running when the wait
 * ends is refused by name rather than waited on indefinitely.
 */
async function claimLease(log: SessionLog, op: string): Promise<SessionLease> {
	const deadline = Date.now() + LEASE_WAIT_MS
	const holder = holderName()
	for (;;) {
		const lease = await log.claim({ holder, ttlMs: LEASE_TTL_MS })
		if (lease) return lease
		if (Date.now() >= deadline) {
			throw new Error(
				`Conversation ${log.sessionId} is busy: another writer holds it — ${op} rejected. Wait for its turn to finish and try again.`,
			)
		}
		await new Promise((resolveWait) => setTimeout(resolveWait, LEASE_POLL_MS))
	}
}

/** Append records outside any turn, under a lease taken for just these records. */
async function appendOutsideTurn(
	s: Pick<CliSessions, 'paths' | 'slug' | 'index'>,
	sessionId: SessionId,
	drafts: readonly SessionRecordDraft[],
	op: string,
): Promise<void> {
	const log = openConversationLog(s, sessionId)
	const lease = await claimLease(log, op)
	try {
		for (const draft of drafts) await log.append(lease, draft)
	} finally {
		await log.release(lease)
	}
	await refreshIndex(s, sessionId)
}

/** Bring the index's row for one conversation up to date with its log. */
export async function refreshIndex(
	s: Pick<CliSessions, 'paths' | 'slug' | 'index'>,
	sessionId: SessionId,
): Promise<void> {
	await s.index.refresh({ slug: s.slug, logPath: conversationLogPath(s, sessionId), sessionId })
}

export type { ConversationFacts, ConversationRecords } from './conversation-facts.js'

/**
 * Read one conversation's log, or `null` when there is none.
 *
 * Answers the facts a caller asks about, from a reduction that keeps nothing
 * else of the log (see `conversation-facts.ts`); callers that fold messages
 * from the records read them with {@link readConversationRecords}.
 *
 * Strict by default: a log whose chain is broken is not something to resume
 * or fork. A list passes `tolerant` and reads what precedes the break.
 */
export async function readConversationFacts(
	s: Pick<CliSessions, 'paths'>,
	sessionId: SessionId,
	mode: 'strict' | 'tolerant' = 'strict',
): Promise<ConversationFacts | null> {
	return await foldConversationFacts(
		openConversationLog(s, sessionId),
		conversationLogPath(s, sessionId),
		sessionId,
		mode,
	)
}

/**
 * One conversation's facts together with every record of its log, for the
 * callers that fold messages, titles or a transcript from them. It keeps the
 * whole log in memory; a caller that only asks about the conversation uses
 * {@link readConversationFacts}.
 */
export async function readConversationRecords(
	s: Pick<CliSessions, 'paths'>,
	sessionId: SessionId,
	mode: 'strict' | 'tolerant' = 'strict',
): Promise<ConversationRecords | null> {
	const read = await readSessionLog(conversationLogPath(s, sessionId), { mode, sessionId })
	const records = read.entries.map((entry) => entry.record)
	const facts = conversationFactsOf(sessionId, records)
	return facts === null ? null : { ...facts, records }
}

/** The folded conversation a log's records describe, spills read back. */
async function foldConversation(
	s: Pick<CliSessions, 'paths'>,
	sessionId: SessionId,
	records: readonly SessionRecord[],
): Promise<Message[]> {
	const log = openConversationLog(s, sessionId)
	return await foldSessionMessages(records, { readSpill: (ref) => log.readSpill(ref) })
}

async function readSessionEntity(
	s: Pick<CliSessions, 'paths' | 'projectId'>,
	sessionId: SessionId,
	tenantId: TenantId,
): Promise<Session | null> {
	if (!isEntityId(sessionId, 'session')) return null
	const facts = await readConversationFacts(s, sessionId, 'tolerant')
	if (!facts) return null
	const recordedTenant = facts.started.tenantId
	if (recordedTenant !== undefined && recordedTenant !== tenantId) return null
	return {
		id: sessionId,
		topicId: facts.started.topicId ?? topicIdFor(facts.started.projectId),
		projectId: facts.started.projectId,
		tenantId,
		status: facts.archived ? 'archived' : 'idle',
		currentActor: null,
		previousActors: [],
		workspaceId: null,
		ownerVersion: 0,
		createdAt: new Date(facts.createdAt),
		updatedAt: new Date(facts.updatedAt),
	}
}

// ─── conversations ────────────────────────────────────────────────────────

export interface StartConversationOptions {
	/** The id to create the conversation under; minted when absent. */
	readonly id?: SessionId
	/** A caller-side name for the conversation (a desktop host's session key). */
	readonly origin?: SessionStartedRecord['origin']
}

/**
 * Start a fresh conversation; returns its session id.
 *
 * Writes the log's first record, `session_started`, naming the project, the
 * tenant and the CLI topic. An id that already has a log is refused: two
 * conversations never share one.
 */
export async function startConversation(
	s: Pick<
		CliSessions,
		'paths' | 'slug' | 'index' | 'projectId' | 'topicId' | 'tenantId' | 'projectRoot'
	>,
	idOrOptions?: SessionId | StartConversationOptions,
): Promise<SessionId> {
	const options: StartConversationOptions =
		typeof idOrOptions === 'string' ? { id: idOrOptions } : (idOrOptions ?? {})
	const id = options.id ?? generateSessionId()
	const log = openConversationLog(s, id)
	const lease = await claimLease(log, 'start conversation')
	try {
		if ((await log.head()) !== null) {
			throw new Error(`Conversation ${id} already exists — start conversation rejected.`)
		}
		await log.append(lease, {
			type: 'session_started',
			projectId: s.projectId,
			tenantId: s.tenantId,
			topicId: s.topicId,
			cwd: s.projectRoot,
			agent: { ...CLI_AGENT },
			origin: options.origin ?? { protocol: 'cli' },
		})
	} finally {
		await log.release(lease)
	}
	await refreshIndex(s, id)
	return id
}

/**
 * Remove a conversation this process created: its log, its folder and its
 * index row. For a run that was asked not to keep a record.
 *
 * Only ever called with an id the same process started, so it cannot reach a
 * conversation someone else is using. Absent files are fine.
 */
export async function discardConversation(
	s: Pick<CliSessions, 'paths' | 'slug' | 'index'>,
	sessionId: SessionId,
): Promise<void> {
	await rm(conversationLogPath(s, sessionId), { force: true })
	await rm(conversationDir(s, sessionId), { recursive: true, force: true })
	await refreshIndex(s, sessionId)
}

/**
 * Whether a log holds any record. Reads the first record only: `head()` brings
 * the log's whole chain up to date, which walks every record of a session of
 * any length, and a caller that only needs to know the log has started pays
 * for that on every turn. A first record that cannot be read as one is not an
 * answer; that case asks `head()`, which reports what is wrong with the log.
 */
export async function logHasStarted(log: SessionLog): Promise<boolean> {
	const first = await log.readAll({ throughSeq: 1 })
	if (first.entries.length > 0) return true
	if (first.intact && first.head === null && first.tornBytes === 0) return false
	return (await log.head()) !== null
}

/**
 * Give a session log its `session_started` if it has none yet, so a turn can
 * begin in it. A log that already starts is left alone. Used where a session
 * is brought into existence by its first turn rather than by
 * {@link startConversation}: a headless scope, an in-memory log.
 */
export async function ensureSessionStarted(
	log: SessionLog,
	session: {
		readonly projectId: ProjectId
		readonly tenantId: TenantId
		readonly topicId: TopicId
		readonly cwd: string
		readonly agent: { readonly id: string; readonly name: string }
		readonly origin?: SessionStartedRecord['origin']
	},
): Promise<void> {
	if (await logHasStarted(log)) return
	const lease = await claimLease(log, 'start session')
	try {
		if (await logHasStarted(log)) return
		await log.append(lease, {
			type: 'session_started',
			projectId: session.projectId,
			tenantId: session.tenantId,
			topicId: session.topicId,
			cwd: session.cwd,
			agent: { ...session.agent },
			origin: session.origin ?? { protocol: 'cli' },
		})
	} finally {
		await log.release(lease)
	}
}

/** The external id a desktop key is filed under: scoped to the project, like the map it replaces. */
function desktopExternalId(projectId: ProjectId, key: string): string {
	return JSON.stringify([projectId, key])
}

/**
 * Resolve (creating if needed) the conversation bound to an embedder's
 * session key. The binding is the conversation's own `session_started.origin`,
 * so a later turn or history load with the same key reuses it, and an index
 * rebuild finds it again.
 */
export async function resolveConversation(s: CliSessions, key: string): Promise<SessionId> {
	// A key that is a conversation's own id names that conversation. Treating
	// it as a fresh host key would start an empty one under the same-looking
	// name and answer without the history the caller pointed at.
	const own = await existingConversationNamedBy(s, key)
	if (own) {
		await requireWritableConversation(s, own, 'continue conversation')
		return own
	}
	const existing = await findMappedConversation(s, key)
	if (existing) {
		await requireWritableConversation(s, existing, 'continue keyed conversation')
		return existing
	}
	const id = await startConversation(s, {
		origin: { protocol: 'desktop', externalSessionId: desktopExternalId(s.projectId, key) },
	})
	// Another process may have claimed the key while this one was creating. The
	// earliest claim wins the name; a loser archives its empty conversation so it
	// never shows up in `/resume` as a second, indistinguishable row.
	const winner = await findMappedConversation(s, key)
	if (winner && winner !== id) {
		await archiveConversation(s, id).catch(() => undefined)
		await requireWritableConversation(s, winner, 'continue keyed conversation')
		return winner
	}
	return id
}

async function existingConversationNamedBy(s: CliSessions, key: string): Promise<SessionId | null> {
	let id: SessionId
	try {
		id = asSessionId(key)
	} catch {
		return null
	}
	const facts = await readConversationFacts(s, id)
	if (facts) {
		if (
			facts.started.projectId !== s.projectId ||
			(facts.started.tenantId !== undefined && facts.started.tenantId !== s.tenantId)
		) {
			throw new Error(`Conversation ${id} does not belong to this workspace`)
		}
		return id
	}
	// Not in this folder. If another folder holds it, say so rather than
	// quietly keying a new, empty conversation under the same text.
	const elsewhere = (await s.index.listSessions({ includeArchived: true })).some(
		(row) => row.id === id && row.slug !== s.slug,
	)
	if (elsewhere) {
		throw new Error(
			`${key} is a conversation in another folder, not a key for this one. Pass --cwd for that folder and use --resume ${key}, or pick a different key.`,
		)
	}
	return null
}

/** Read an external-session binding without creating or widening its scope. */
export async function findMappedConversation(
	s: CliSessions,
	key: string,
): Promise<SessionId | null> {
	const target = await s.index.resolveExternal(
		'desktop',
		'session',
		desktopExternalId(s.projectId, key),
	)
	if (!target) return null
	const facts = await readConversationFacts(s, target.sessionId, 'tolerant')
	return facts?.started.projectId === s.projectId ? target.sessionId : null
}

/**
 * Resolve a conversation through this project.
 *
 * A session id names a file under this project's directory, so a log that
 * exists proves the conversation is this project's; the project id it
 * recorded must also agree, and so must the tenant.
 */
async function requireConversationInScope(
	s: ConversationReadContext,
	sessionId: SessionId,
	op: string,
): Promise<ConversationFacts> {
	return assertInScope(s, sessionId, op, await readConversationFacts(s, sessionId))
}

/** As {@link requireConversationInScope}, for a caller that folds messages from the records. */
async function requireConversationRecordsInScope(
	s: ConversationReadContext,
	sessionId: SessionId,
	op: string,
): Promise<ConversationRecords> {
	return assertInScope(s, sessionId, op, await readConversationRecords(s, sessionId))
}

function assertInScope<F extends ConversationFacts>(
	s: ConversationReadContext,
	sessionId: SessionId,
	op: string,
	facts: F | null,
): F {
	if (!facts) {
		throw new Error(`Conversation ${sessionId} was not found — ${op} rejected`)
	}
	if (
		facts.started.projectId !== s.projectId ||
		(facts.started.tenantId !== undefined && facts.started.tenantId !== s.tenantId)
	) {
		throw new Error(`Conversation ${sessionId} does not belong to this workspace — ${op} rejected`)
	}
	return facts
}

/**
 * Sequential admission gate for a turn or conversation mutation: the target
 * exists in this project and is not archived. It is not a cross-process
 * transaction; the session lease is what serialises writers.
 */
export async function requireWritableConversation(
	s: ConversationReadContext,
	sessionId: SessionId,
	op = 'continue conversation',
): Promise<void> {
	const facts = await requireConversationInScope(s, sessionId, op)
	assertWritableConversation(facts, sessionId, op)
}

function assertWritableConversation(
	facts: ConversationFacts,
	sessionId: SessionId,
	op: string,
): void {
	if (facts.archived) {
		throw new Error(
			`Conversation ${sessionId} is archived and read-only — ${op} rejected. Its history remains available for inspection.`,
		)
	}
}

/**
 * Change the archive flag while holding the session's writer lease. The
 * earlier scope check prevents a missing log from being created by a lease
 * claim; the second check is the authoritative one after competing writers
 * have settled. An open turn, including one parked for a human, is not a
 * stable boundary to archive. Older versions could archive such a turn; a
 * restore must be allowed so the owner can resume or abandon it explicitly.
 */
async function setConversationArchived(
	s: CliSessions,
	sessionId: SessionId,
	archived: boolean,
): Promise<void> {
	const op = archived ? 'archive conversation' : 'restore conversation'
	await requireConversationInScope(s, sessionId, op)
	const log = openConversationLog(s, sessionId)
	const lease = await claimLease(log, op)
	let changed = false
	try {
		const facts = await requireConversationInScope(s, sessionId, op)
		if (facts.archived === archived) {
			throw new Error(`Conversation ${sessionId} is already ${archived ? 'archived' : 'active'}.`)
		}
		if (archived && facts.activeTurn) {
			throw new Error(
				`Conversation ${sessionId} has an open turn — ${op} rejected. Resume or abandon that turn first.`,
			)
		}
		await log.append(lease, { type: 'session_updated', archived })
		changed = true
	} finally {
		await log.release(lease)
	}
	if (changed) {
		try {
			await refreshIndex(s, sessionId)
		} catch (refreshCause) {
			// The append is already durable. A full sync can repair a failed
			// incremental refresh without telling the operator the transition did
			// not happen. If even that fails, name the actual durable state.
			try {
				await s.index.sync(s.root)
			} catch (syncCause) {
				throw new ConversationIndexRefreshError(sessionId, archived, refreshCause, syncCause)
			}
		}
	}
}

/** The log changed durably, but the rebuildable listing index could not catch up. */
export class ConversationIndexRefreshError extends Error {
	constructor(
		readonly sessionId: SessionId,
		readonly archived: boolean,
		readonly refreshCause: unknown,
		readonly syncCause: unknown,
	) {
		super(
			`Conversation ${sessionId} was ${archived ? 'archived' : 'restored'} in its durable log, but the list index could not refresh. Restart Namzu to rebuild the list, then inspect its state.`,
		)
		this.name = 'ConversationIndexRefreshError'
	}
}

/** Make a settled conversation read-only while preserving its log. */
export async function archiveConversation(s: CliSessions, sessionId: SessionId): Promise<void> {
	await setConversationArchived(s, sessionId, true)
}

/** Restore one archived conversation so the ordinary resume gate admits it. */
export async function unarchiveConversation(s: CliSessions, sessionId: SessionId): Promise<void> {
	await setConversationArchived(s, sessionId, false)
}

/** Remove an archived root journal and its private session data under the writer lease. */
export async function deleteArchivedConversation(
	s: CliSessions,
	sessionId: SessionId,
	assertJobsIdle: (id: SessionId) => void,
): Promise<void> {
	const op = 'delete conversation'
	const directory = conversationDir(s, sessionId)
	const journal = conversationLogPath(s, sessionId)
	const folder = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== 'ENOENT') throw error
		return undefined
	})
	if ((folder && !folder.isDirectory()) || !(await lstat(journal)).isFile())
		throw new Error('This conversation’s storage is not a regular journal and directory.')
	const log = openConversationLog(s, sessionId)
	const claim = { holder: holderName(), ttlMs: LEASE_TTL_MS, repairTornTail: false }
	const lease = await log.claim(claim)
	if (!lease) throw new Error('This conversation still has a writer.')
	const childLeases: { log: SessionLog; lease: SessionLease }[] = []
	try {
		const facts = await requireConversationInScope(s, sessionId, op)
		if (facts.started.parent || !facts.archived || facts.activeTurn)
			throw new Error('Only idle archived root conversations can be deleted.')
		const children = (await s.index.listSessions({ slug: s.slug })).filter(
			(row) => row.rootId === sessionId && row.id !== sessionId,
		)
		assertJobsIdle(sessionId)
		for (const child of children) {
			const path = relative(directory, child.logPath).split(sep)
			if (path[0] !== 'subagents') continue
			const ancestors = [
				sessionId,
				...path.filter((_, index) => index % 2 === 1 && index < path.length - 1).map(asSessionId),
			]
			const locator = { sessionId: child.id, ancestors }
			if (s.paths.sessionLog(locator) !== child.logPath) continue
			const childLog = DiskSessionLog.at(s.paths, locator)
			const held = await childLog.claim(claim)
			if (!held) throw new Error('A child conversation still has a writer.')
			childLeases.push({ log: childLog, lease: held })
			if (await childLog.activeTurn())
				throw new Error('A child conversation still has an open turn.')
			assertJobsIdle(child.id)
		}
		await rm(journal)
		await rm(directory, { recursive: true, force: true })
		await s.index.sync(s.root)
	} finally {
		await Promise.all([
			log.release(lease),
			...childLeases.map((child) => child.log.release(child.lease)),
		])
	}
}

export async function readRecentConversation(
	s: CliSessions,
	id: SessionId,
): Promise<RecentConversation> {
	const facts = await requireConversationRecordsInScope(s, id, 'list conversation')
	return recentRow(id, facts, await foldConversation(s, id, facts.records))
}

/** Load a conversation's folded message history. */
export async function loadConversation(
	s: ConversationReadContext,
	sessionId: SessionId,
): Promise<Message[]> {
	return (await loadConversationSnapshot(s, sessionId)).messages
}

/** Read one admitted journal snapshot with its folded history for display projections. */
export async function loadConversationSnapshot(
	s: ConversationReadContext,
	sessionId: SessionId,
): Promise<{ messages: Message[]; records: readonly SessionRecord[]; facts: ConversationRecords }> {
	const facts = await requireConversationRecordsInScope(s, sessionId, 'load conversation history')
	const messages = await foldConversation(s, sessionId, facts.records)
	rememberJournal(messages, facts.records)
	return { messages, records: facts.records, facts }
}

/**
 * Load one conversation for a new model turn.
 *
 * Reading an archived conversation remains legitimate — `history` and export
 * are inspection surfaces — but resuming it would turn a tombstone back into a
 * live writer without a restore operation.
 */
export async function loadResumableConversation(
	s: ConversationReadContext,
	sessionId: string,
): Promise<Message[]> {
	const checked = asSessionId(sessionId)
	const facts = await requireConversationRecordsInScope(s, checked, 'resume conversation')
	assertWritableConversation(facts, checked, 'resume conversation')
	const messages = await foldConversation(s, checked, facts.records)
	rememberJournal(messages, facts.records)
	return messages
}

/** The open turn of a conversation, if it has one: `paused` when it is parked. */
export async function activeConversationTurn(
	s: ConversationContext,
	sessionId: SessionId,
): Promise<ConversationFacts['activeTurn'] | undefined> {
	return (await requireConversationInScope(s, sessionId, 'inspect conversation')).activeTurn
}

/**
 * The paused turn a new message may close: one that stopped on a provider
 * failure (a rate limit, an outage, a rejected key) and waits for no person.
 * A turn that waits for a decision or a handoff is not closable here; it
 * keeps refusing a new message until it is answered, resumed or abandoned.
 * The same rule the desktop host reports as `closable`.
 */
export async function closableProviderPause(
	s: ConversationContext,
	sessionId: SessionId,
): Promise<{ readonly turnId: string } | undefined> {
	const facts = await requireConversationInScope(s, sessionId, 'inspect conversation')
	const active = facts.activeTurn
	if (!active?.paused) return undefined
	const pause = facts.latestPause(active.turnId)
	if (!pause || pause.handoff || !pause.providerError) return undefined
	return facts.pendingDecisions(active.turnId).size === 0 ? { turnId: active.turnId } : undefined
}

/**
 * The turn left on questions about tool calls whose process is gone: the
 * session ended while a person was being asked, so nothing can answer them any
 * more. Those calls never ran. The question is not asked again; the turn is
 * closed and the person goes on with their next message. A pause that waits
 * for anything else (a sign-in, a plan, a scheduled run) is not this.
 */
export async function unansweredReviewPark(
	s: ConversationContext,
	sessionId: SessionId,
): Promise<{ readonly turnId: string } | undefined> {
	const facts = await requireConversationInScope(s, sessionId, 'inspect conversation')
	const active = facts.activeTurn
	if (!active) return undefined
	// A turn another process is still running owns its questions.
	const state = await DiskSessionLog.at(s.paths, { sessionId }).activeTurn()
	if (!state || state.turnId !== active.turnId || state.state === 'running') return undefined
	if (facts.pausedForHandoff(active.turnId)) return undefined
	const pending = facts.pendingDecisions(active.turnId)
	if (pending.size === 0) return undefined
	for (const type of pending.values()) if (type !== 'tool_review') return undefined
	return { turnId: active.turnId }
}

/** Recent non-empty conversations, newest first — for the `/resume` list. */
export async function listRecent(s: CliSessions, limit = 20): Promise<RecentConversation[]> {
	return listConversations(s, false, limit)
}

/** Active root conversations in this project, including empty ones. */
export async function listActiveConversations(
	s: CliSessions,
	limit: number,
	offset: number,
): Promise<RecentConversation[]> {
	await refreshProjectListingIndex(s)
	return listConversations(s, false, limit, offset, true)
}

/** Archived root conversations in this project, newest first. Empty ones remain discoverable. */
export async function listArchived(
	s: CliSessions,
	limit = 100,
	offset = 0,
): Promise<RecentConversation[]> {
	await refreshProjectListingIndex(s)
	return listConversations(s, true, limit, offset)
}

/**
 * The scan backend is a per-process snapshot. Another CLI process may have
 * archived a conversation after this handle opened; querying its old rows
 * alone could return stale archive state. Refresh only root logs in the
 * selected project, and coalesce overlapping picker/list requests against
 * this index. Unchanged logs cost a head check, not another full fold.
 */
const projectListingRefreshes = new WeakMap<SessionIndex, Promise<void>>()

async function refreshProjectListingIndex(s: CliSessions): Promise<void> {
	if (s.index.backend !== 'scan') return
	let pending = projectListingRefreshes.get(s.index)
	if (!pending) {
		pending = (async () => {
			const entries = await readdir(s.paths.projectDir(), { withFileTypes: true })
			for (const entry of entries) {
				if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
				const rawId = entry.name.slice(0, -'.jsonl'.length)
				if (!isEntityId(rawId, 'session')) continue
				const sessionId = asSessionId(rawId)
				await s.index.refresh({
					slug: s.slug,
					logPath: conversationLogPath(s, sessionId),
					sessionId,
				})
			}
		})().finally(() => {
			projectListingRefreshes.delete(s.index)
		})
		projectListingRefreshes.set(s.index, pending)
	}
	await pending
}

async function listConversations(
	s: CliSessions,
	archived: boolean,
	limit: number,
	offset = 0,
	includeEmpty = archived,
): Promise<RecentConversation[]> {
	const boundedLimit = Number.isFinite(limit) ? Math.max(0, Math.min(Math.floor(limit), 100)) : 100
	const boundedOffset = Number.isSafeInteger(offset) && offset > 0 ? offset : 0
	if (boundedLimit === 0) return []
	// The index is rebuilt from logs on open and refreshed on every transition.
	// Filter there before reading a full log: an installation with thousands of
	// archived conversations must not fold them all to draw /resume. Recheck
	// each candidate's actual log and owner before exposing it.
	const rows = (
		await s.index.listSessions({
			slug: s.slug,
			rootsOnly: true,
			includeArchived: archived,
		})
	)
		.filter((row) => row.projectId === s.projectId && row.archived === archived)
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
	// A session id the index holds twice is one row: the newest.
	const seen = new Set<SessionId>()
	let skipped = 0
	const out: RecentConversation[] = []
	const candidates = archived ? rows : rows.slice(0, Math.max(100, boundedLimit * 5))
	for (const row of candidates) {
		if (seen.has(row.id)) continue
		seen.add(row.id)
		let facts: ConversationRecords | null
		let messages: Message[]
		try {
			facts = await readConversationRecords(s, row.id, 'tolerant')
			if (
				!facts ||
				facts.archived !== archived ||
				facts.started.projectId !== s.projectId ||
				(facts.started.tenantId !== undefined && facts.started.tenantId !== s.tenantId)
			)
				continue
			messages = await foldConversation(s, row.id, facts.records)
		} catch {
			// A log this process cannot read is not a row a person can resume.
			continue
		}
		if (!includeEmpty && messages.length === 0) continue
		if (skipped < boundedOffset) {
			skipped++
			continue
		}
		out.push(recentRow(row.id, facts, messages))
		if (out.length >= boundedLimit) break
	}
	return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** Preserve only a phase proved by the selected, unchanged public text. */
export function storedAssistantPhase(
	message: AssistantMessage,
): 'commentary' | 'final_answer' | undefined {
	const parts = message.textParts
	if (!parts?.length || typeof message.content !== 'string') return undefined
	if (selectAssistantText(parts) !== message.content) return undefined
	const finals = parts.filter((part) => part.phase === 'final_answer')
	const selected = finals.length ? finals : parts
	const phase = selected[0]?.phase
	return phase && selected.every((part) => part.phase === phase) ? phase : undefined
}

/** Whether the conversation holds an answer a person could read: not only commentary. */
export function hasReply(messages: readonly Message[]): boolean {
	return messages.some(
		(message) =>
			message.role === 'assistant' &&
			typeof message.content === 'string' &&
			message.content.trim().length > 0 &&
			storedAssistantPhase(message) !== 'commentary',
	)
}

/** One picker row from a conversation's facts and folded messages. */
function recentRow(
	id: SessionId,
	facts: ConversationRecords,
	messages: readonly Message[],
): RecentConversation {
	const typed = recordedMessages(facts.records).filter(
		(message): message is UserMessage => message.role === 'user' && message.source === undefined,
	)
	const first = typed[0]?.content.trim().slice(0, 600)
	const pr = pullRequestOfRecords(facts.records)
	return {
		id,
		...(pr ? { pr } : {}),
		...(hasReply(messages) ? { replied: true as const } : {}),
		title: displayTitleOf(facts),
		preview: typed.at(-1)?.content.replace(/\s+/g, ' ').trim().slice(0, 240),
		...(first ? { firstPrompt: first } : {}),
		named: facts.named,
		updatedAt: facts.updatedAt,
		count: messages.filter(
			(message) =>
				(message.role === 'user' && message.source === undefined) ||
				(message.role === 'assistant' &&
					typeof message.content === 'string' &&
					message.content.trim().length > 0),
		).length,
	}
}

/**
 * Recent conversations from the other folders of this installation, newest
 * first, each carrying its folder's short name.
 *
 * Read-only: a conversation belongs to the folder it was started in, so these
 * rows are listed and found, not opened from here. A folder whose records
 * cannot be read is left out rather than failing the list.
 */
export async function listOtherFolders(
	s: Pick<CliSessions, 'root' | 'slug' | 'tenantId' | 'index'>,
	limit = 50,
): Promise<RecentConversation[]> {
	const bounded = Math.max(0, Math.min(Math.floor(limit), 100))
	if (bounded === 0) return []
	const rows = (await s.index.listSessions({ rootsOnly: true, includeArchived: false }))
		.filter((row) => row.slug !== s.slug && !row.archived)
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
		.slice(0, bounded * 3)
	const folders = new Map<string, { paths: SessionPaths; name: string } | null>()
	const folderOf = async (slug: string) => {
		if (folders.has(slug)) return folders.get(slug) ?? null
		let found: { paths: SessionPaths; name: string } | null = null
		try {
			const raw = await readFile(join(s.root, 'projects', slug, 'project.json'), 'utf8')
			const doc = JSON.parse(raw) as { cwd?: unknown }
			const cwd = typeof doc.cwd === 'string' ? doc.cwd : ''
			found = {
				paths: new SessionPaths({ home: s.root, slug }),
				name: cwd.split(/[\\/]/).filter(Boolean).pop() || 'another folder',
			}
		} catch {
			found = null
		}
		folders.set(slug, found)
		return found
	}
	const out: RecentConversation[] = []
	for (const row of rows) {
		const folder = await folderOf(row.slug)
		if (!folder) continue
		try {
			const facts = await readConversationRecords(folder, row.id, 'tolerant')
			if (
				!facts ||
				facts.archived ||
				(facts.started.tenantId !== undefined && facts.started.tenantId !== s.tenantId)
			)
				continue
			const messages = await foldConversation(folder, row.id, facts.records)
			if (messages.length === 0) continue
			out.push({ ...recentRow(row.id, facts, messages), folder: folder.name })
		} catch {
			continue
		}
		if (out.length >= bounded) break
	}
	return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** The name a person gave this conversation, or `undefined`. */
export async function titleOf(
	s: ConversationContext,
	sessionId: SessionId,
): Promise<string | undefined> {
	const facts = await readConversationFacts(s, sessionId, 'tolerant')
	return facts?.named ? facts.title : undefined
}

/**
 * Name a conversation, or with an empty name, take the name away.
 *
 * Recorded as `session_updated{title, titleSource: 'named'}`; clearing records
 * an empty derived title, so the list derives one from the first message
 * again rather than showing a blank row.
 */
export async function setTitle(s: CliSessions, sessionId: SessionId, title: string): Promise<void> {
	await requireConversationInScope(s, sessionId, 'name conversation')
	const trimmed = title.trim()
	await appendOutsideTurn(
		s,
		sessionId,
		[
			trimmed === ''
				? { type: 'session_updated', title: '', titleSource: 'derived' }
				: { type: 'session_updated', title: trimmed, titleSource: 'named' },
		],
		'name conversation',
	)
}

/**
 * Record a title a model wrote, unless there is already one worth keeping.
 *
 * Stored as a derived title: `/rename` (a named one) always shows in its
 * place, and removing the name falls back to it. Nothing a person chose is
 * replaced, and a conversation is titled once. The check and the write happen
 * under the writer lease, so a rename that lands meanwhile is not overwritten.
 * Refuses (rejects) while a turn holds the lease; the caller tries again when
 * the turn ends.
 */
export async function recordGeneratedTitle(
	s: CliSessions,
	sessionId: SessionId,
	title: string,
): Promise<boolean> {
	await requireConversationInScope(s, sessionId, 'title conversation')
	const trimmed = title.trim()
	if (trimmed === '') return false
	const log = openConversationLog(s, sessionId)
	const lease = await claimLease(log, 'title conversation')
	let written = false
	try {
		const facts = await readConversationFacts(s, sessionId, 'tolerant')
		const worthKeeping =
			facts?.title !== undefined && facts.title.length > 0 && facts.title !== 'Conversation'
		if (facts && !facts.named && !worthKeeping) {
			await log.append(lease, {
				type: 'session_updated',
				title: trimmed,
				titleSource: 'derived',
			})
			written = true
		}
	} finally {
		await log.release(lease)
	}
	if (written) await refreshIndex(s, sessionId)
	return written
}

/**
 * Link a conversation to the pull request it made or worked on.
 *
 * Recorded as `session_updated.externalRefs` so the log carries it. The check
 * and the write happen under the writer lease; linking the request the log
 * already links last writes nothing. Rejects while a turn holds the lease, and
 * the caller tries again when the turn ends.
 */
export async function linkConversationToPullRequest(
	s: CliSessions,
	sessionId: SessionId,
	link: PullRequestLink,
): Promise<boolean> {
	await requireConversationInScope(s, sessionId, 'link conversation to pull request')
	const log = openConversationLog(s, sessionId)
	const lease = await claimLease(log, 'link conversation to pull request')
	let written = false
	try {
		const facts = await readConversationFacts(s, sessionId, 'tolerant')
		if (facts && facts.pullRequest?.url !== link.url) {
			await log.append(lease, {
				type: 'session_updated',
				externalRefs: { add: [pullRequestRef(link)] },
			})
			written = true
		}
	} finally {
		await log.release(lease)
	}
	if (written) await refreshIndex(s, sessionId)
	return written
}

/** The title a conversation shows and whether a person chose it, for the terminal title. */
export async function titlesOf(
	s: ConversationContext,
	sessionId: SessionId,
): Promise<{ readonly named?: string; readonly generated?: string }> {
	const facts = await readConversationFacts(s, sessionId, 'tolerant')
	if (!facts || facts.title === undefined || facts.title.length === 0) return {}
	if (facts.named) return { named: facts.title }
	return facts.title === 'Conversation' ? {} : { generated: facts.title }
}

/**
 * Seed a conversation that has no turns yet with a history, as one
 * `compaction` record outside any turn: the fold starts from its summary, so
 * the new conversation's context is exactly `messages`. Used by forks.
 */
export async function seedConversationHistory(
	s: Pick<CliSessions, 'paths' | 'slug' | 'index'>,
	sessionId: SessionId,
	messages: readonly Message[],
	strategy = 'fork',
): Promise<void> {
	if (messages.length === 0) return
	await appendOutsideTurn(
		s,
		sessionId,
		[
			{
				type: 'compaction',
				compactionId: randomUUID(),
				strategy,
				trigger: 'manual',
				replacesSeqRange: [1, 1],
				summary: [...messages],
				keptMessageIds: [],
				tokensBefore: 0,
				tokensAfter: 0,
			},
		],
		'seed conversation history',
	)
}

/** Save the mode a conversation is in, so a resume can bring plan mode back. */
export async function recordPermissionMode(
	s: Pick<CliSessions, 'paths' | 'slug' | 'index'>,
	sessionId: SessionId,
	mode: string,
): Promise<void> {
	await appendOutsideTurn(
		s,
		sessionId,
		[{ type: 'session_updated', approvalPolicy: mode }],
		'save the permission mode',
	)
}

/**
 * Continue in a copy, leaving the original where it is.
 *
 * The copy is a real Session with the transcript written into it, not a
 * pointer: the two diverge from here, and a pointer would make the original's
 * later turns appear in the fork.
 *
 * **The fork is always named, and that is the load-bearing part.** Both
 * conversations start with the same first message, so both DERIVE the same
 * title — and `/resume` would show two rows a person cannot tell apart. The
 * name is taken from the source's own, so a fork of a fork stays readable, and
 * it is numbered against the names already in use.
 */
export async function forkConversation(
	s: CliSessions,
	sourceId: SessionId,
): Promise<{ id: SessionId; title: string; copied: number; messages: readonly Message[] }> {
	await requireWritableConversation(s, sourceId, 'fork conversation')
	const messages = await loadConversation(s, sourceId)
	if (messages.length === 0) {
		// Refused rather than served. A fork of nothing is an empty session
		// that shows up in `/resume` forever and answers no question.
		throw new Error('There is nothing to fork yet — this conversation has no messages.')
	}
	const { id, title, messages: forkMessages } = await writeFork(s, s, sourceId, messages, messages)
	return { id, title, copied: messages.length, messages: forkMessages }
}

/**
 * Copy a settled conversation into another checkout's Project under the same
 * Namzu installation. A managed worktree is a distinct Project, so a normal
 * same-Project fork cannot be resumed there.
 */
export async function forkConversationInto(
	source: CliSessions,
	target: CliSessions,
	sourceId: SessionId,
): Promise<{ id: SessionId; title: string; copied: number }> {
	if (source.root !== target.root || source.tenantId !== target.tenantId) {
		throw new Error('A conversation can only be forked within the same Namzu installation.')
	}
	const facts = await requireConversationInScope(source, sourceId, 'fork conversation to worktree')
	if (facts.archived) {
		throw new Error(`Conversation ${sourceId} is archived and cannot be forked.`)
	}
	if (facts.activeTurn) {
		throw new Error('Wait for the current turn to finish before forking to a worktree.')
	}
	const messages = await loadConversation(source, sourceId)
	if (messages.length === 0) {
		throw new Error('There is nothing to fork yet — this conversation has no messages.')
	}
	const { id, title } = await writeFork(source, target, sourceId, messages, messages)
	return { id, title, copied: messages.length }
}

/**
 * Content equality ignoring the durable id a message's own record carries.
 *
 * A message read twice from the SAME conversation names the same id both
 * times, so this only matters where it stops being the same conversation:
 * a fork's copy is a brand new record for the same content, under a new
 * id, in the new conversation's own log — the kernel names it, and that
 * name being new is the point, not a sign the content itself changed.
 */
function sameMessageContent(a: Message, b: Message): boolean {
	const { id: _a, ...restA } = a
	const { id: _b, ...restB } = b
	return isDeepStrictEqual(
		JSON.parse(JSON.stringify(restA)) as unknown,
		JSON.parse(JSON.stringify(restB)) as unknown,
	)
}

function sameMessageSequence(a: readonly Message[], b: readonly Message[]): boolean {
	return (
		a.length === b.length &&
		a.every((message, index) => sameMessageContent(message, b[index] as Message))
	)
}

export interface ForkBeforeUserResult {
	readonly id: SessionId
	readonly title: string
	/**
	 * The fork's history as the FORK's own log folds it. A copy carries no
	 * message id the fork's log recorded (the seed is one summary record), so
	 * a cache seeded from the source's messages would name ids the fork never
	 * gave out and the kernel would refuse the first send. Seed from this.
	 */
	readonly messages: readonly Message[]
	/** Exact durable user message the caller selected and may reopen. */
	readonly selected: UserMessage
}

export const FORK_PROMPT_CHANGED =
	'The conversation changed after the prompt was selected. Nothing was forked; open the editor again from the current history.'

/**
 * Fork immediately before one durable user message.
 *
 * `userOrdinal` is zero-based among user messages, not among every message.
 * The expected message is a compare-and-swap guard: a picker selects from an
 * in-memory history, then this helper reloads disk. If another write changed
 * that position, it refuses BEFORE creating a session instead of branching at
 * a boundary the operator did not select.
 *
 * An empty prefix is valid. Editing the first prompt creates an empty branch
 * and restores that prompt to the composer.
 */
export async function forkConversationBeforeUser(
	s: CliSessions,
	sourceId: SessionId,
	userOrdinal: number,
	expected: UserMessage,
): Promise<ForkBeforeUserResult> {
	if (!Number.isInteger(userOrdinal) || userOrdinal < 0) {
		throw new Error('The selected user-message position is invalid.')
	}

	await requireWritableConversation(s, sourceId, 'fork conversation before a prompt')
	const messages = await loadConversation(s, sourceId)
	let seen = -1
	const messageIndex = messages.findIndex((message) => {
		if (message.role !== 'user') return false
		seen += 1
		return seen === userOrdinal
	})
	const selected = messages[messageIndex]
	if (messageIndex < 0 || selected?.role !== 'user') {
		throw new Error('The selected user message no longer exists in this conversation.')
	}
	if (!sameMessageContent(selected, expected)) {
		throw new Error(FORK_PROMPT_CHANGED)
	}

	const prefix = messages.slice(0, messageIndex)
	const { id, title, messages: forkMessages } = await writeFork(s, s, sourceId, messages, prefix)
	return { id, title, messages: forkMessages, selected }
}

/** Create, seed and name one fork after every boundary decision has been validated. */
async function writeFork(
	sourceStore: CliSessions,
	targetStore: CliSessions,
	sourceId: SessionId,
	sourceMessages: readonly Message[],
	copiedMessages: readonly Message[],
): Promise<{ id: SessionId; title: string; messages: Message[] }> {
	const sourceFacts = await readConversationRecords(sourceStore, sourceId, 'tolerant')
	const source =
		sourceFacts?.title !== undefined && sourceFacts.title.length > 0
			? sourceFacts.title
			: conversationTitle(sourceFacts ? recordedMessages(sourceFacts.records) : sourceMessages)
	const id = await startConversation(targetStore)
	await seedConversationHistory(targetStore, id, copiedMessages)
	await carrySkillHooks(
		targetStore,
		id,
		sourceFacts?.skillHooks ?? [],
		sourceMessages,
		copiedMessages,
	)
	const copiedBack = await loadConversation(targetStore, id)
	if (!sameMessageSequence(copiedBack, copiedMessages)) {
		throw new Error(`The forked conversation did not preserve its exact copied history (${id}).`)
	}
	const title = nextForkName(await takenTitles(targetStore), source)
	await setTitle(targetStore, id, title)
	return { id, title, messages: copiedBack }
}

/** The ids of the tool calls a history holds, asked or answered. */
function toolCallIdsOf(messages: readonly Message[]): Set<string> {
	const ids = new Set<string>()
	for (const message of messages) {
		if (message.role === 'tool') ids.add(message.toolCallId)
		if (message.role === 'assistant') for (const call of message.toolCalls ?? []) ids.add(call.id)
	}
	return ids
}

/**
 * Which of a conversation's skill-hooks facts a copy of it carries.
 *
 * A copy of the whole conversation carries all of them. A copy that stops
 * before a prompt (a branch) leaves behind the skills whose `skill` call is in
 * the part it does not copy, and keeps the ones it cannot place: a fact with no
 * call id, or whose call is in no message the source still folds (it was
 * compacted away, which only ever happens before the messages that remain).
 */
export function skillHooksCarriedBy(
	facts: readonly SkillHooksFact[],
	sourceMessages: readonly Message[],
	copiedMessages: readonly Message[],
): SkillHooksFact[] {
	if (copiedMessages.length === sourceMessages.length) return [...facts]
	const inSource = toolCallIdsOf(sourceMessages)
	const inCopy = toolCallIdsOf(copiedMessages)
	const carried: SkillHooksFact[] = []
	for (const fact of facts) {
		const uses = fact.toolCallIds ?? (fact.toolCallId !== undefined ? [fact.toolCallId] : [])
		if (uses.length === 0) {
			carried.push(fact)
			continue
		}
		// Every use is judged on its own: a skill used again after the cut still
		// has its earlier use inside the copy.
		const kept = uses.filter((id) => inCopy.has(id) || !inSource.has(id))
		const latest = kept[kept.length - 1]
		if (latest === undefined) continue
		carried.push({ ...fact, toolCallId: latest, toolCallIds: kept })
	}
	return carried
}

/** Write the skill-hooks records a copy carries into its own log, so it attaches them when it is continued. */
async function carrySkillHooks(
	targetStore: Pick<CliSessions, 'paths' | 'slug' | 'index'>,
	targetId: SessionId,
	facts: readonly SkillHooksFact[],
	sourceMessages: readonly Message[],
	copiedMessages: readonly Message[],
): Promise<void> {
	const carried = skillHooksCarriedBy(facts, sourceMessages, copiedMessages)
	if (carried.length === 0) return
	await appendOutsideTurn(
		targetStore,
		targetId,
		carried.flatMap((fact) =>
			(fact.toolCallIds ?? [undefined]).map((toolCallId) => ({
				type: 'skill_hooks_attached' as const,
				ignorable: true as const,
				skill: fact.skill,
				directory: fact.directory,
				grantsWithheld: fact.grantsWithheld,
				...(toolCallId !== undefined ? { toolCallId } : {}),
			})),
		),
		'carry skill hooks into a copy',
	)
}

/** Every title in use among this project's conversations, keyed by session id. */
async function takenTitles(s: CliSessions): Promise<Record<string, string>> {
	const taken: Record<string, string> = {}
	for (const row of await s.index.listSessions({ slug: s.slug, rootsOnly: true })) {
		if (row.title !== undefined && row.title.length > 0) taken[row.id] = row.title
	}
	return taken
}

/**
 * Every message the log ever recorded, in order: a fork's seeded history and
 * each `message` record, before any compaction or replacement folds them.
 *
 * A derived title and the list preview are read from this rather than from
 * the fold, so compacting a conversation away from its opening question does
 * not rename it: the opening message is still in the log.
 */
function recordedMessages(records: readonly SessionRecord[]): Message[] {
	const out: Message[] = []
	for (const record of records) {
		if (record.type === 'message') out.push(record.content)
		else if (record.type === 'compaction' && Array.isArray(record.summary)) {
			if (record.strategy === 'fork') out.push(...record.summary)
		}
	}
	return out
}

/**
 * `X (fork)`, then `X (fork 2)`, `X (fork 3)`.
 *
 * Numbered against the names in use rather than against a count of forks,
 * because a name that was removed frees its number and a fork that was renamed
 * never held one.
 */
export function nextForkName(taken: Record<string, string>, source: string): string {
	const used = new Set(Object.values(taken))
	const first = `${source} (fork)`
	if (!used.has(first)) return first
	for (let n = 2; n < 1000; n += 1) {
		const candidate = `${source} (fork ${n})`
		if (!used.has(candidate)) return candidate
	}
	// A thousand forks of one conversation is not a case worth a cleverer
	// answer, and a name that repeats is better than a refusal here.
	return `${source} (fork)`
}

/** The title a list row shows for these facts: the stored one, else derived from the first message. */
export function displayTitleOf(facts: ConversationRecords): string {
	return facts.title !== undefined &&
		facts.title.length > 0 &&
		(facts.named || facts.title !== 'Conversation')
		? facts.title
		: conversationTitle(recordedMessages(facts.records))
}

/**
 * A title is what a person typed, so a long paste in the first message shows as
 * its chip (`[Pasted text #1 +40 lines]`), as it does in the message box and the
 * transcript, not as its first words.
 */
export function conversationTitle(messages: readonly Message[]): string {
	return titleFromMessages(messages, true)
}

/** The project directory name, for messages that point a person at it. */
export function projectLabel(s: Pick<CliSessions, 'projectRoot'>): string {
	return basename(s.projectRoot) || s.projectRoot
}

/** Where a conversation's per-session files live (`<session-id>/`). */
export function conversationDir(s: Pick<CliSessions, 'paths'>, sessionId: SessionId): string {
	return s.paths.sessionDir({ sessionId })
}

/** The project's directory under `NAMZU_HOME` (`projects/<slug>/`). */
export function projectDir(s: Pick<CliSessions, 'root' | 'slug'>): string {
	return join(s.root, 'projects', s.slug)
}
