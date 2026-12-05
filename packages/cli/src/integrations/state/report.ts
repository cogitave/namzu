import { constants, type Stats } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'

import { hashedSlugForCwd, isEntityId, slugForCwd } from '@namzu/sdk'

import {
	PROJECT_AUTHORED_NAMES,
	PROJECT_LEGACY_NAMES,
	PROJECT_SETTINGS_NAMES,
} from './project-legacy.js'
import { cliProjectRoot } from './project.js'

const MAX_METADATA_BYTES = 4 * 1024 * 1024
const MAX_REPORTED_ISSUES = 100
const MAX_ENTRIES = 100_000

const AUTHORED_TOP_LEVEL = new Set(['agents', 'commands', 'plugins', 'skills', 'MEMORY.md'])
const CONFIG_TOP_LEVEL = new Set([
	'accounts.json',
	// Recovery copies of the files in this set: `<file>.backup.<ms>` and `<file>.corrupted.<ms>`.
	'backups',
	// A project's `.namzu/settings.json` and `.namzu/settings.local.json`.
	'settings.json',
	'settings.local.json',
	'config.yaml',
	'credentials.json',
	'goal-gate-approvals.json',
	'identity.json',
	'mcp-approvals.json',
	'preferences.json',
	'plugin-settings',
	'trust.json',
])
const RUNTIME_TOP_LEVEL = new Set([
	'attachments',
	'cli',
	'cli.json',
	'projects',
	'index.sqlite',
	'schedule',
])
/**
 * The layout before sessions became logs (spec §3.4). Nothing reads these any
 * more; the report names them so a person can decide what to keep. It never
 * writes or removes them.
 */
const LEGACY_TOP_LEVEL = new Set([
	'state',
	'sessions',
	'titles.json',
	'desktop-sessions.json',
	'delegation-history',
	'checkpoints',
	'tenants',
	'goals',
	'feedback',
	'learning',
	'residents',
	'worktrees',
	'memory',
])
const CONTROL_TOP_LEVEL = new Set(['.migration'])
/** A current file under a legacy top-level name: the memory curation log. */
const CURRENT_MEMORY_LOG = 'memory/curation.jsonl'
const PRIVATE_BOUNDARIES = ['attachments', 'plugin-settings', 'projects'] as const

export type StateCategory =
	| 'authored'
	| 'configuration'
	| 'runtime'
	| 'legacy'
	| 'control'
	| 'transient'
	| 'unknown'

export interface StateMeasure {
	readonly files: number
	readonly logicalBytes: number
}

export interface StateIssue {
	readonly code:
		| 'corrupt_metadata'
		| 'entry_changed'
		| 'inspection_skipped'
		| 'owner_mismatch'
		| 'permission_denied'
		| 'symlink_not_followed'
		| 'unsupported_entry'
		| 'unreadable'
	readonly path: string
	readonly detail: string
}

export interface StatePrivacyBoundary {
	readonly path: string
	readonly status: 'secure' | 'insecure' | 'unknown'
	readonly detail: string
}

/** One path of the old layout, and what it holds. */
export interface LegacyStateEntry {
	/** Relative to the state root, with `/` separators. */
	readonly path: string
	/**
	 * A top-level name of the old layout, or a `projects/<uuid>/` directory. In a
	 * project's own `.namzu`, every name an earlier Namzu wrote there is
	 * `top-level`, `projects/` included.
	 */
	readonly kind: 'top-level' | 'uuid-project'
	readonly files: number
	readonly logicalBytes: number
}

export interface StateInventory {
	/** `projects/<slug>/` directories that hold a `project.json`. */
	readonly projects: number
	/** Root session logs: `projects/<slug>/<session-id>.jsonl`. */
	readonly sessionLogs: StateMeasure
	/** Child session logs: `…/subagents/<child-id>.jsonl`. */
	readonly subagentLogs: StateMeasure
	/** `projects/<slug>/<session-id>/checkpoints/<id>.json`, at any depth. */
	readonly checkpointFiles: StateMeasure
	/** `tool-results/` spills beside the logs. */
	readonly toolResultFiles: StateMeasure
	readonly attachments: StateMeasure & {
		readonly pairs: number
		readonly orphanedDataFiles: number
		readonly orphanedTypeFiles: number
	}
}

export type ProjectBinding =
	| { readonly status: 'uninitialized'; readonly detail: string }
	| {
			readonly status: 'corrupt-project'
			readonly slug: string
			readonly detail: string
	  }
	| {
			readonly status: 'bound'
			readonly slug: string
			readonly projectId: string
			readonly detail: string
	  }
	| { readonly status: 'unknown'; readonly detail: string }

export interface StateRootReport {
	readonly path: string
	readonly roles: readonly ('project' | 'user')[]
	readonly exists: boolean
	readonly complete: boolean
	readonly files: number
	readonly directories: number
	readonly logicalBytes: number
	readonly categories: Readonly<Record<StateCategory, StateMeasure>>
	readonly inventory: StateInventory
	/** The old layout found under this root. Reported, never read or changed. */
	readonly legacy: readonly LegacyStateEntry[]
	readonly privacy: readonly StatePrivacyBoundary[]
	readonly issues: readonly StateIssue[]
	readonly omittedIssues: number
}

export interface NamzuStateReport {
	readonly version: 2
	readonly readOnly: true
	readonly snapshot: {
		readonly consistency: 'best-effort-unlocked'
		readonly detail: string
	}
	readonly complete: boolean
	readonly scopeRoots: {
		readonly project: string
		readonly user: string
		readonly overlap: boolean
	}
	readonly physicalTotals: StateMeasure & { readonly roots: number }
	readonly roots: readonly StateRootReport[]
	readonly projectConfig: {
		readonly path: string
		readonly status: 'present' | 'absent' | 'unreadable' | 'unsupported'
		readonly logicalBytes: number
	}
	/**
	 * `namzu.config.local.json`, the local settings file's earlier place at the
	 * top of the folder. Still read until a session moves it into
	 * `.namzu/settings.local.json`.
	 */
	readonly legacyLocalConfig: {
		readonly path: string
		readonly status: 'present' | 'absent' | 'unreadable' | 'unsupported'
		readonly logicalBytes: number
	}
	readonly projectBinding: ProjectBinding
}

interface Entry {
	readonly absolute: string
	readonly relative: string
	readonly kind: 'directory' | 'file' | 'symlink' | 'socket' | 'other'
	readonly size: number
	readonly device: number
	readonly inode: number
	readonly modifiedAt: number
	readonly mode: number
	readonly uid?: number
}

class EntryChangedError extends Error {}

interface MutableMeasure {
	files: number
	logicalBytes: number
}

interface IssueSink {
	readonly issues: StateIssue[]
	omitted: number
}

interface RootCollection {
	readonly root: string
	readonly exists: boolean
	readonly entries: readonly Entry[]
	readonly rootEntry?: Entry
	readonly issues: readonly StateIssue[]
	readonly omittedIssues: number
}

export interface InspectNamzuStateOptions {
	readonly cwd?: string
	readonly home?: string
	readonly env?: NodeJS.ProcessEnv
	readonly platform?: NodeJS.Platform
	readonly uid?: number
	/** Internal test seam; the production command uses the bounded default. */
	readonly entryLimit?: number
}

/**
 * Inspect Namzu's filesystem estate without changing it.
 *
 * Collection uses direct bounded filesystem reads only: no store, no index,
 * no lease. A report about an untouched tree leaves that tree untouched, the
 * old layout included, which it names as `legacy` and never opens.
 */
export async function inspectNamzuState(
	options: InspectNamzuStateOptions = {},
): Promise<NamzuStateReport> {
	const cwd = await canonicalBase(options.cwd ?? process.cwd())
	const home = await canonicalBase(options.home ?? homedir())
	const projectRoot = join(cwd, '.namzu')
	const environment = options.env ?? (options.home !== undefined ? {} : process.env)
	const configuredHome = environment.NAMZU_HOME
	const userRoot = await canonicalBase(
		configuredHome === undefined || configuredHome.length === 0
			? join(home, '.namzu')
			: configuredHome,
	)
	const overlap = projectRoot === userRoot
	const specs: Array<{ path: string; roles: Array<'project' | 'user'> }> = overlap
		? [{ path: projectRoot, roles: ['project', 'user'] }]
		: [
				{ path: projectRoot, roles: ['project'] },
				{ path: userRoot, roles: ['user'] },
			]

	const roots: StateRootReport[] = []
	const collections = new Map<string, RootCollection>()
	for (const spec of specs) {
		const collection = await collectRoot(
			spec.path,
			Math.max(1, Math.floor(options.entryLimit ?? MAX_ENTRIES)),
		)
		collections.set(spec.path, collection)
		roots.push(
			await projectRootReport(collection, spec.roles, {
				platform: options.platform ?? process.platform,
				uid: options.uid ?? process.getuid?.(),
			}),
		)
	}

	const physicalTotals = roots.reduce(
		(acc, root) => ({
			roots: acc.roots + (root.exists ? 1 : 0),
			files: acc.files + root.files,
			logicalBytes: acc.logicalBytes + root.logicalBytes,
		}),
		{ roots: 0, files: 0, logicalBytes: 0 },
	)
	const projectConfigPath = join(cwd, 'namzu.config.json')
	const projectConfig = await inspectOneRegularFile(projectConfigPath)
	const legacyLocalConfigPath = join(cwd, 'namzu.config.local.json')
	const legacyLocalConfig = await inspectOneRegularFile(legacyLocalConfigPath)
	const userCollection = collections.get(userRoot) as RootCollection
	const projectBinding = await inspectProjectBinding(userCollection, cwd)

	return {
		version: 2,
		readOnly: true,
		snapshot: {
			consistency: 'best-effort-unlocked',
			detail:
				'No writer lease is acquired. Metadata files are re-statted when inspected, but concurrent writers can change other counts after they are observed.',
		},
		complete:
			roots.every((root) => root.complete) &&
			projectBinding.status !== 'unknown' &&
			(projectConfig.status === 'present' || projectConfig.status === 'absent'),
		scopeRoots: { project: projectRoot, user: userRoot, overlap },
		physicalTotals,
		roots,
		projectConfig: {
			path: projectConfigPath,
			status: projectConfig.status,
			logicalBytes: projectConfig.logicalBytes,
		},
		legacyLocalConfig: {
			path: legacyLocalConfigPath,
			status: legacyLocalConfig.status,
			logicalBytes: legacyLocalConfig.logicalBytes,
		},
		projectBinding,
	}
}

async function canonicalBase(path: string): Promise<string> {
	const absolute = resolve(path)
	try {
		return await realpath(absolute)
	} catch {
		return absolute
	}
}

async function inspectOneRegularFile(path: string): Promise<{
	readonly status: 'present' | 'absent' | 'unreadable' | 'unsupported'
	readonly logicalBytes: number
}> {
	try {
		const stat = await lstat(path)
		return stat.isFile()
			? { status: 'present', logicalBytes: stat.size }
			: { status: 'unsupported', logicalBytes: 0 }
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return { status: 'absent', logicalBytes: 0 }
		}
		return { status: 'unreadable', logicalBytes: 0 }
	}
}

async function collectRoot(root: string, entryLimit: number): Promise<RootCollection> {
	const sink: IssueSink = { issues: [], omitted: 0 }
	let rootStat: Stats
	try {
		rootStat = await lstat(root)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return { root, exists: false, entries: [], issues: [], omittedIssues: 0 }
		}
		addIssue(sink, root, error)
		return { root, exists: true, entries: [], issues: sink.issues, omittedIssues: sink.omitted }
	}
	if (rootStat.isSymbolicLink()) {
		pushIssue(sink, {
			code: 'symlink_not_followed',
			path: '.',
			detail: 'The state root is a symbolic link and was not followed.',
		})
		return {
			root,
			exists: true,
			entries: [],
			rootEntry: rootEntry(root, rootStat),
			issues: sink.issues,
			omittedIssues: sink.omitted,
		}
	}
	if (!rootStat.isDirectory()) {
		pushIssue(sink, {
			code: 'unsupported_entry',
			path: '.',
			detail: 'The state root exists but is not a directory.',
		})
		return {
			root,
			exists: true,
			entries: [],
			rootEntry: rootEntry(root, rootStat),
			issues: sink.issues,
			omittedIssues: sink.omitted,
		}
	}

	const entries: Entry[] = []
	await walk(root, '', entries, sink, entryLimit)
	return {
		root,
		exists: true,
		entries,
		rootEntry: rootEntry(root, rootStat),
		issues: sink.issues,
		omittedIssues: sink.omitted,
	}
}

function entryKind(stat: Stats): Entry['kind'] {
	return stat.isDirectory()
		? 'directory'
		: stat.isFile()
			? 'file'
			: stat.isSymbolicLink()
				? 'symlink'
				: stat.isSocket()
					? 'socket'
					: 'other'
}

/**
 * Namzu's own runtime sockets (`run/netctl.sock`, `run/<session-id>.sock`) sit
 * directly under `run/`; a socket anywhere else is still not expected.
 */
function isRuntimeSocket(relative: string): boolean {
	const parts = relative.split('/')
	return parts.length === 2 && parts[0] === 'run' && parts[1]?.endsWith('.sock') === true
}

function rootEntry(root: string, stat: Stats): Entry {
	return {
		absolute: root,
		relative: '.',
		kind: entryKind(stat),
		size: stat.isFile() ? stat.size : 0,
		device: stat.dev,
		inode: stat.ino,
		modifiedAt: stat.mtimeMs,
		mode: stat.mode,
		...(typeof stat.uid === 'number' ? { uid: stat.uid } : {}),
	}
}

async function walk(
	root: string,
	relativeDir: string,
	entries: Entry[],
	sink: IssueSink,
	entryLimit: number,
): Promise<boolean> {
	const absoluteDir = relativeDir === '' ? root : join(root, relativeDir)
	const childDirectories: string[] = []
	try {
		const directory = await opendir(absoluteDir)
		for await (const child of directory) {
			const relativePath = relativeDir === '' ? child.name : join(relativeDir, child.name)
			if (entries.length >= entryLimit) {
				pushIssue(sink, {
					code: 'inspection_skipped',
					path: normalizeRelative(relativePath),
					detail: `Filesystem inventory reached its ${entryLimit}-entry memory bound; remaining entries were not counted.`,
				})
				return false
			}
			const absolute = join(root, relativePath)
			let stat: Stats
			try {
				stat = await lstat(absolute)
			} catch (error) {
				addIssue(sink, relativePath, error)
				continue
			}
			const entry: Entry = {
				absolute,
				relative: normalizeRelative(relativePath),
				kind: entryKind(stat),
				size: stat.isFile() ? stat.size : 0,
				device: stat.dev,
				inode: stat.ino,
				modifiedAt: stat.mtimeMs,
				mode: stat.mode,
				...(typeof stat.uid === 'number' ? { uid: stat.uid } : {}),
			}
			entries.push(entry)
			if (entry.kind === 'directory') {
				childDirectories.push(relativePath)
			} else if (entry.kind === 'symlink') {
				pushIssue(sink, {
					code: 'symlink_not_followed',
					path: entry.relative,
					detail: 'Symbolic link was counted as an entry but its target was not read.',
				})
			} else if (
				entry.kind === 'other' ||
				(entry.kind === 'socket' && !isRuntimeSocket(entry.relative))
			) {
				pushIssue(sink, {
					code: 'unsupported_entry',
					path: entry.relative,
					detail: 'Entry is not a regular file, directory, or symbolic link.',
				})
			}
		}
	} catch (error) {
		addIssue(sink, relativeDir || '.', error)
		return true
	}
	for (const childDirectory of childDirectories) {
		if (!(await walk(root, childDirectory, entries, sink, entryLimit))) return false
	}
	return true
}

function normalizeRelative(path: string): string {
	return sep === '/' ? path : path.split(sep).join('/')
}

function addIssue(sink: IssueSink, path: string, error: unknown): void {
	const code = (error as NodeJS.ErrnoException).code
	pushIssue(sink, {
		code: code === 'EACCES' || code === 'EPERM' ? 'permission_denied' : 'unreadable',
		path: normalizeRelative(path),
		detail: error instanceof Error ? error.message : String(error),
	})
}

function pushIssue(sink: IssueSink, issue: StateIssue): void {
	if (sink.issues.length < MAX_REPORTED_ISSUES) sink.issues.push(issue)
	else sink.omitted += 1
}

async function projectRootReport(
	collection: RootCollection,
	roles: readonly ('project' | 'user')[],
	privacyContext: { readonly platform: NodeJS.Platform; readonly uid?: number },
): Promise<StateRootReport> {
	const categories: Record<StateCategory, MutableMeasure> = {
		authored: emptyMeasure(),
		configuration: emptyMeasure(),
		runtime: emptyMeasure(),
		legacy: emptyMeasure(),
		control: emptyMeasure(),
		transient: emptyMeasure(),
		unknown: emptyMeasure(),
	}
	let files = 0
	let logicalBytes = 0
	let directories = 0
	// A project's own `.namzu` that is not also the Namzu home holds what a
	// person authors and nothing generated: whatever an earlier Namzu wrote
	// there is legacy, `cli.json` and `projects/` included.
	const project = roles.length === 1 && roles[0] === 'project'
	for (const entry of collection.entries) {
		if (entry.kind === 'directory') directories += 1
		if (entry.kind !== 'file') continue
		files += 1
		logicalBytes += entry.size
		const category = project ? projectCategoryOf(entry.relative) : categoryOf(entry.relative)
		categories[category].files += 1
		categories[category].logicalBytes += entry.size
	}

	const analysisSink: IssueSink = {
		issues: [...collection.issues],
		omitted: collection.omittedIssues,
	}
	const inventory = inventoryOf(collection)
	const legacy = legacyOf(collection, project ? projectLegacyKey : legacyKey)
	const privacy = privacyOf(collection, privacyContext, analysisSink)

	return {
		path: collection.root,
		roles,
		exists: collection.exists,
		complete: analysisSink.issues.length === 0 && analysisSink.omitted === 0,
		files,
		directories,
		logicalBytes,
		categories,
		inventory,
		legacy,
		privacy,
		issues: analysisSink.issues,
		omittedIssues: analysisSink.omitted,
	}
}

function emptyMeasure(): MutableMeasure {
	return { files: 0, logicalBytes: 0 }
}

/**
 * The top-level name, or `projects/<name>` when `<name>` is a UUID: a slug
 * never looks like one (a POSIX path's slug starts with `-`, a Windows
 * path's with `C-`), so only the old `projects/<projectId>/` tree matches.
 */
function legacyKey(path: string): { key: string; kind: LegacyStateEntry['kind'] } | undefined {
	const [top, second] = path.split('/')
	if (top === undefined) return undefined
	// The memory curation log lives under the old `memory/` name today.
	if (path === CURRENT_MEMORY_LOG) return undefined
	if (LEGACY_TOP_LEVEL.has(top)) return { key: top, kind: 'top-level' }
	if (top === 'projects' && second !== undefined && isEntityId(second, 'project')) {
		return { key: `projects/${second}`, kind: 'uuid-project' }
	}
	return undefined
}

function categoryOf(path: string): StateCategory {
	const top = path.split('/')[0] ?? path
	const name = basename(path)
	if (legacyKey(path)) return 'legacy'
	// Where `namzu state move legacy` puts what it moved out of a project.
	if (top === 'legacy') return 'legacy'
	if (
		path === 'cache/compile' ||
		path.startsWith('cache/compile/') ||
		name.endsWith('.lock') ||
		name.endsWith('.tmp') ||
		name.includes('.tmp.') ||
		name.includes('.tmp-') ||
		name.endsWith('.candidate')
	) {
		return 'transient'
	}
	if (AUTHORED_TOP_LEVEL.has(top)) return 'authored'
	if (CONFIG_TOP_LEVEL.has(top)) return 'configuration'
	if (
		RUNTIME_TOP_LEVEL.has(top) ||
		/^index\.sqlite(-wal|-shm|-journal)?$/.test(top) ||
		path === CURRENT_MEMORY_LOG
	)
		return 'runtime'
	if (CONTROL_TOP_LEVEL.has(top)) return 'control'
	return 'unknown'
}

/** In a project's own `.namzu`: the top-level name, when an earlier Namzu wrote it. */
function projectLegacyKey(
	path: string,
): { key: string; kind: LegacyStateEntry['kind'] } | undefined {
	const top = path.split('/')[0]
	return top !== undefined && PROJECT_LEGACY_NAMES.has(top)
		? { key: top, kind: 'top-level' }
		: undefined
}

function projectCategoryOf(path: string): StateCategory {
	const top = path.split('/')[0] ?? path
	const name = basename(path)
	if (projectLegacyKey(path)) return 'legacy'
	if (PROJECT_SETTINGS_NAMES.has(top)) return 'configuration'
	if (
		path === 'cache/compile' ||
		path.startsWith('cache/compile/') ||
		name.endsWith('.lock') ||
		name.endsWith('.tmp') ||
		name.includes('.tmp.') ||
		name.includes('.tmp-')
	) {
		return 'transient'
	}
	if (PROJECT_AUTHORED_NAMES.has(top)) return 'authored'
	return 'unknown'
}

function legacyOf(
	collection: RootCollection,
	keyOf: (path: string) => { key: string; kind: LegacyStateEntry['kind'] } | undefined,
): LegacyStateEntry[] {
	const found = new Map<string, { kind: LegacyStateEntry['kind']; files: number; bytes: number }>()
	// A legacy-named folder whose only files are current ones is not legacy.
	const holdsCurrent = new Set<string>()
	for (const entry of collection.entries) {
		const legacy = keyOf(entry.relative)
		if (!legacy) {
			if (entry.kind === 'file') holdsCurrent.add(entry.relative.split('/')[0] ?? '')
			continue
		}
		const current = found.get(legacy.key) ?? { kind: legacy.kind, files: 0, bytes: 0 }
		if (entry.kind === 'file') {
			current.files += 1
			current.bytes += entry.size
		}
		found.set(legacy.key, current)
	}
	return [...found.entries()]
		.filter(([path, value]) => value.files > 0 || !holdsCurrent.has(path))
		.map(([path, value]) => ({
			path,
			kind: value.kind,
			files: value.files,
			logicalBytes: value.bytes,
		}))
		.sort((a, b) => a.path.localeCompare(b.path))
}

/** `projects/<slug>/…` split into the slug and the rest, for a slug directory only. */
function inSlugProject(path: string): { slug: string; rest: string[] } | undefined {
	const parts = path.split('/')
	if (parts[0] !== 'projects' || parts.length < 3) return undefined
	const slug = parts[1] as string
	if (isEntityId(slug, 'project') || !/^[A-Za-z0-9-]+$/.test(slug)) return undefined
	return { slug, rest: parts.slice(2) }
}

function inventoryOf(collection: RootCollection): StateInventory {
	const files = collection.entries.filter(
		(entry): entry is Entry & { kind: 'file' } => entry.kind === 'file',
	)
	const projects = new Set<string>()
	const sessionLogs: Entry[] = []
	const subagentLogs: Entry[] = []
	const checkpointFiles: Entry[] = []
	const toolResultFiles: Entry[] = []
	for (const entry of files) {
		const located = inSlugProject(entry.relative)
		if (!located) continue
		const { slug, rest } = located
		const file = rest.at(-1) ?? ''
		if (rest.length === 1 && file === 'project.json') projects.add(slug)
		else if (
			rest.length === 1 &&
			file.endsWith('.jsonl') &&
			isEntityId(file.slice(0, -6), 'session')
		)
			sessionLogs.push(entry)
		else if (
			rest.at(-2) === 'subagents' &&
			file.endsWith('.jsonl') &&
			isEntityId(file.slice(0, -6), 'session')
		)
			subagentLogs.push(entry)
		else if (
			rest.at(-2) === 'checkpoints' &&
			file.endsWith('.json') &&
			isEntityId(file.slice(0, -5), 'checkpoint')
		)
			checkpointFiles.push(entry)
		else if (rest.at(-2) === 'tool-results') toolResultFiles.push(entry)
	}

	const attachmentFiles = files.filter((entry) => entry.relative.startsWith('attachments/'))
	const attachmentKeys = new Map<string, { data?: Entry; type?: Entry }>()
	for (const entry of attachmentFiles) {
		const suffix = entry.relative.endsWith('.bin')
			? '.bin'
			: entry.relative.endsWith('.type')
				? '.type'
				: undefined
		if (!suffix) continue
		const key = entry.relative.slice('attachments/'.length, -suffix.length)
		const pair = attachmentKeys.get(key) ?? {}
		if (suffix === '.bin') pair.data = entry
		else pair.type = entry
		attachmentKeys.set(key, pair)
	}

	return {
		projects: projects.size,
		sessionLogs: measureFiles(sessionLogs),
		subagentLogs: measureFiles(subagentLogs),
		checkpointFiles: measureFiles(checkpointFiles),
		toolResultFiles: measureFiles(toolResultFiles),
		attachments: {
			...measureFiles(attachmentFiles),
			pairs: [...attachmentKeys.values()].filter((pair) => pair.data && pair.type).length,
			orphanedDataFiles: [...attachmentKeys.values()].filter((pair) => pair.data && !pair.type)
				.length,
			orphanedTypeFiles: [...attachmentKeys.values()].filter((pair) => pair.type && !pair.data)
				.length,
		},
	}
}

function measureFiles(entries: readonly Entry[]): StateMeasure {
	return {
		files: entries.length,
		logicalBytes: entries.reduce((sum, entry) => sum + entry.size, 0),
	}
}

function privacyOf(
	collection: RootCollection,
	context: { readonly platform: NodeJS.Platform; readonly uid?: number },
	sink: IssueSink,
): StatePrivacyBoundary[] {
	const byRelative = new Map(collection.entries.map((entry) => [entry.relative, entry]))
	const out: StatePrivacyBoundary[] = []
	for (const segment of PRIVATE_BOUNDARIES) {
		const entry = byRelative.get(segment)
		if (!entry) continue
		if (entry.kind !== 'directory') {
			out.push({ path: segment, status: 'insecure', detail: 'Boundary is not a directory.' })
			continue
		}
		if (context.platform === 'win32' || context.uid === undefined) {
			out.push({
				path: segment,
				status: 'unknown',
				detail: 'POSIX mode bits cannot establish the effective owner-only ACL on this platform.',
			})
			continue
		}
		const root = collection.rootEntry
		const rootOwnerMatches =
			root?.uid === undefined || context.uid === undefined || root.uid === context.uid
		const rootIsPrivate =
			root?.kind === 'directory' && rootOwnerMatches && (root.mode & 0o077) === 0
		if (entry.uid !== undefined && entry.uid !== context.uid) {
			pushIssue(sink, {
				code: 'owner_mismatch',
				path: segment,
				detail: `Boundary is owned by uid ${entry.uid}, current uid is ${context.uid}.`,
			})
			out.push({ path: segment, status: 'insecure', detail: 'Boundary owner does not match.' })
			continue
		}
		const exposed = entry.mode & 0o077
		out.push(
			exposed === 0 || rootIsPrivate
				? {
						path: segment,
						status: 'secure',
						detail:
							exposed === 0
								? 'Owner-only directory boundary.'
								: 'Shared child mode is contained by the owner-only state root.',
					}
				: {
						path: segment,
						status: 'insecure',
						detail: `Directory mode ${modeText(entry.mode)} grants group or other access.`,
					},
		)
	}
	return out
}

function modeText(mode: number): string {
	return (mode & 0o777).toString(8).padStart(3, '0')
}

/**
 * Which `projects/<slug>/project.json` stands for this working directory's
 * checkout, read without creating anything: the plain slug, or the hashed
 * one when two directories slug alike.
 */
async function inspectProjectBinding(
	collection: RootCollection,
	canonicalCwd: string,
): Promise<ProjectBinding> {
	if (!collection.exists) {
		return { status: 'uninitialized', detail: 'No application home exists yet.' }
	}
	let projectRoot: string
	try {
		projectRoot = await canonicalBase(cliProjectRoot(canonicalCwd))
	} catch (error) {
		return {
			status: 'unknown',
			detail: `The checkout root could not be resolved: ${errorMessage(error)}`,
		}
	}
	const files = new Map(
		collection.entries
			.filter((entry): entry is Entry & { kind: 'file' } => entry.kind === 'file')
			.map((entry) => [entry.relative, entry]),
	)
	for (const slug of [slugForCwd(projectRoot), hashedSlugForCwd(projectRoot)]) {
		const entry = files.get(`projects/${slug}/project.json`)
		if (!entry) continue
		let record: Record<string, unknown>
		try {
			const value = JSON.parse(await readBoundedRegularFile(entry, MAX_METADATA_BYTES)) as unknown
			if (typeof value !== 'object' || value === null || Array.isArray(value)) {
				return { status: 'corrupt-project', slug, detail: 'project.json is not an object.' }
			}
			record = value as Record<string, unknown>
		} catch (error) {
			return {
				status: 'corrupt-project',
				slug,
				detail: `project.json could not be read as bounded JSON: ${errorMessage(error)}`,
			}
		}
		if (
			record.v !== 1 ||
			record.kind !== 'project' ||
			!isEntityId(record.projectId, 'project') ||
			typeof record.cwd !== 'string'
		) {
			return { status: 'corrupt-project', slug, detail: 'project.json is not a project document.' }
		}
		// Two directories that slug alike: the plain slug belongs to the other one.
		if (record.cwd !== projectRoot) continue
		return {
			status: 'bound',
			slug,
			projectId: record.projectId,
			detail: `Project ${record.projectId} at projects/${slug} stands for ${projectRoot}.`,
		}
	}
	return {
		status: 'uninitialized',
		detail: 'No project in this application home stands for this working directory yet.',
	}
}

async function readBoundedRegularFile(entry: Entry, maxBytes: number): Promise<string> {
	if (entry.kind !== 'file') throw new Error('entry is not a regular file')
	if (entry.size > maxBytes) throw new Error(`metadata exceeds ${maxBytes} bytes`)
	const noFollow = process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW ?? 0)
	const handle = await open(entry.absolute, constants.O_RDONLY | noFollow)
	try {
		const before = await handle.stat()
		assertSameEntry(entry, before)
		if (before.size > maxBytes) throw new Error(`metadata exceeds ${maxBytes} bytes`)
		const contents = await handle.readFile({ encoding: 'utf8' })
		const after = await handle.stat()
		if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
			throw new EntryChangedError('entry changed while its contents were being read')
		}
		return contents
	} finally {
		await handle.close()
	}
}

function assertSameEntry(entry: Entry, stat: Stats): void {
	if (!stat.isFile()) throw new EntryChangedError('entry is no longer a regular file')
	if (
		stat.dev !== entry.device ||
		stat.ino !== entry.inode ||
		stat.size !== entry.size ||
		stat.mtimeMs !== entry.modifiedAt
	) {
		throw new EntryChangedError('entry changed after filesystem enumeration')
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}
