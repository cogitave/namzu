import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import {
	type AcpSessionPromptParams,
	type AcpSessionPromptResult,
	DiskTaskStore,
	MESSAGES_WITHDRAWN_DETAIL,
	type PalComputerInput,
	SessionEvidenceOffsetError,
	type SessionRecord,
	type ToolCallView,
	type ToolFacts,
	admitToolFacts,
	admitToolImageReferences,
	asSessionId,
	createSessionTextEvidenceSource,
	isEntityId,
	toolImageAt,
} from '@namzu/sdk'
import { checkSetting, readSettings, writeSetting } from '../config/desktop-settings.js'
import { loadConfig } from '../config/load.js'
import type { SkillsConfig } from '../config/schema.js'
import { planSettingChange } from '../config/setting-cli.js'
import { userConfigPath } from '../config/user-config.js'
import {
	approveListedAnyMcpServers,
	listAllMcpServers,
	pluginConfigFor,
} from '../integrations/mcp/all-servers.js'
import {
	checkUserMcpServerSave,
	listEntryForUserMcpServer,
	readUserMcpServerForms,
	removeUserMcpServer,
	saveUserMcpServer,
} from '../integrations/mcp/user-config.js'
import {
	archiveAfterMs,
	archiveIdleConversations,
	readArchiveInactive,
} from '../integrations/sessions/archive-inactive.js'
import type { RecapTurn } from '../integrations/sessions/recap.js'
import { searchExcerpt, searchHitExcerpt } from '../integrations/sessions/search-excerpt.js'
import {
	SIDE_QUESTION_MAX_CHARS,
	SIDE_QUESTION_TURNS,
} from '../integrations/sessions/side-question.js'
import {
	type CliSessionScope,
	FORK_PROMPT_CHANGED,
	archiveConversation,
	closeSessions,
	conversationLogPath,
	deleteArchivedConversation,
	displayTitleOf,
	forkConversation,
	forkConversationBeforeUser,
	hasReply,
	listArchived,
	listRecent,
	loadConversation,
	loadConversationSnapshot,
	openSessionScope,
	openSessions,
	readConversationFacts,
	readConversationRecords,
	readRecentConversation,
	setTitle,
	storedAssistantPhase,
	unarchiveConversation,
} from '../integrations/sessions/store.js'
import {
	historyUsage,
	lastTurnStatus,
	storedContext,
} from '../integrations/sessions/stored-context.js'
import { conversationMarkdown } from '../integrations/sessions/transcript-export.js'
import { resolveNamzuHome } from '../integrations/state/home.js'
import { StateFileUnreadableError } from '../integrations/state/state-file.js'
import { createSavedAgentHistory } from '../integrations/subagents/saved-agents.js'
import {
	isTrusted,
	isTrustedAtStateRoot,
	trustDir,
	untrustDir,
} from '../integrations/trust/store.js'
import {
	claimPalConversation,
	listPalConversations,
	palConversationBinding,
} from '../pals/conversations.js'
import { createDesktopPalCommunicationExtensions } from '../pals/desktop-communication.js'
import {
	cliPalComputerStatus,
	cliPalScreen,
	cliPalScreenStream,
	executeCliPalComputerInput,
	existingCliPalRuntime,
	getCliPalRuntime,
	returnCliPalComputerControl,
	startCliPalComputer,
	stopCliPalComputer,
	takeOverCliPalComputer,
} from '../pals/environment.js'
import type { CliPalInboxStarter } from '../pals/inbox-start.js'
import { palPublicAssistantText } from '../pals/public-transcript.js'
import { createPal, deletePal, getPal, listPals, palAtWorkspace, updatePal } from '../pals/store.js'
import { canonicalProjectPath } from '../permissions/canonical-project.js'
import { isPermissionMode } from '../permissions/mode.js'
import {
	type CatalogPlugin,
	buildSkillCatalog,
	readSkillFile,
	skillFiles,
} from '../skills/desktop-catalog.js'
import { ANSWER_QUESTION_METHOD } from './acp-desktop-question.js'
import type { CliHarnessRuntime } from './acp-harness.js'
import type { CliAcpRuntime } from './acp.js'
/** Scoped operator methods; ACP owns prompts, cancellation and review. */
import {
	COMMIT_METHOD,
	COMMIT_PREVIEW_METHOD,
	CommitRefused,
	type ProjectCommit,
	createProjectCommit,
} from './desktop-commit.js'
import { readContextRequest } from './desktop-context.js'
import { createProjectChanges } from './desktop-host-changes.js'
import { createCustomEndpointMethods } from './desktop-host-custom-endpoints.js'
import { type ProjectGitState, capMarkdown, createProjectGit } from './desktop-host-header.js'
import { createDesktopMcpActions } from './desktop-host-mcp.js'
import { createMemoryHost } from './desktop-host-memory.js'
import { createDesktopPluginActions } from './desktop-host-plugins.js'
import { projectPr } from './desktop-host-pr.js'
import { createDesktopScheduleActions } from './desktop-host-schedule-actions.js'
import { createDesktopScheduleMethods } from './desktop-host-schedule.js'
import { createProviderSignInMethods } from './desktop-host-signin.js'
import { createDesktopSkillActions } from './desktop-host-skills.js'
import { LIMITS_REFRESH_METHOD, type LimitsFeed } from './desktop-limits-feed.js'
import { type SavedTurnOutcome, savedTurnOutcome } from './desktop-outcome-feed.js'
import { storedContextReport } from './desktop-stored-context.js'
import { readDesktopSavedCost } from './desktop-usage-feed.js'

/** What a damaged trusted folders list refusal tells a Desktop user to do. */
const DESKTOP_NEW_TRUST_LIST =
	'To start a new list, open Settings, Trusted folders, and choose Start a new list; the old one stays where it is kept.'

/** How many conversations the idle-archive sweep looks at; the list shown stays at 100. */
const IDLE_SWEEP_POOL = 2000
/** Conversations the sweep was refused, and when, so a listing does not retry them each time. */
const refusedIdleArchives = new Map<string, number>()
const SEARCH_QUERY_MIN = 2
const SEARCH_QUERY_MAX = 200
/** The index returns many parts per conversation; a window this size still finds one hit for each of many. */

export { searchExcerpt, searchHitExcerpt }

/** The user file's tool servers as the Settings form reads them: the file and the entries, no secrets. */
function userServersAnswer(name?: string) {
	const forms = readUserMcpServerForms()
	return {
		file: userConfigPath(),
		// The list carries no arguments and no address path (either may hold a key); the one entry
		// being edited is read whole, by name.
		servers:
			name === undefined
				? forms.map(listEntryForUserMcpServer)
				: forms.filter((f) => f.name === name),
	}
}

function text(params: Record<string, unknown>, key: string, max = 400): string {
	const value = params[key]
	if (typeof value !== 'string' || !value.trim() || value.length > max)
		throw new Error(`Invalid ${key}.`)
	return value
}
function pageOffset(params: Record<string, unknown>): number {
	const offset = params.offset === undefined ? 0 : params.offset
	if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
		throw new Error('Invalid conversation page offset.')
	return offset
}

function session(params: Record<string, unknown>): string {
	const value = text(params, 'sessionId')
	if (!isEntityId(value, 'session')) throw new Error('Invalid conversation id.')
	return value
}

function undoTurnId(params: Record<string, unknown>): string {
	const turnId = text(params, 'turnId')
	if (!isEntityId(turnId, 'turn')) throw new Error('Invalid turn.')
	return turnId
}
function undoTurnIds(value: unknown): string[] {
	if (!Array.isArray(value) || value.length > 500) throw new Error('Invalid turnIds.')
	return value.map((id) => {
		if (typeof id !== 'string' || !isEntityId(id, 'turn')) throw new Error('Invalid turnIds.')
		return id
	})
}
function undoFlag(params: Record<string, unknown>, key: string): boolean {
	const value = params[key]
	if (value !== undefined && typeof value !== 'boolean') throw new Error(`Invalid ${key}.`)
	return value === true
}
/** Per path, skip or keep a copy. A null-prototype map, so a path named `__proto__` is just a path. */
function undoResolutions(value: unknown): Record<string, 'skip' | 'keep_copy'> {
	if (typeof value !== 'object' || value === null || Array.isArray(value))
		throw new Error('Invalid resolutions.')
	const entries = Object.entries(value)
	if (entries.length > 10_000) throw new Error('Invalid resolutions.')
	const out = Object.create(null) as Record<string, 'skip' | 'keep_copy'>
	for (const [path, choice] of entries) {
		if (path.length === 0 || path.length > 4096 || (choice !== 'skip' && choice !== 'keep_copy'))
			throw new Error('Invalid resolutions.')
		out[path] = choice
	}
	return out
}

/** First recorded public-message boundary, bound to the folded message identity. */
function recordedMessageTimes(records: readonly SessionRecord[]) {
	const starts = new Map<string, { turnId: string; seq: number; at: number; ambiguous: boolean }>()
	const messages = new Map<
		string,
		{
			turnId: string
			role: 'user' | 'assistant'
			seq: number
			at: number
			ambiguous: boolean
		}
	>()
	for (const record of records) {
		if (record.type !== 'message_started' && record.type !== 'message') continue
		const at = Date.parse(record.ts)
		if (!Number.isFinite(at) || at < 0) continue
		if (record.type === 'message_started') {
			const previous = starts.get(record.messageId)
			starts.set(record.messageId, {
				turnId: record.turnId,
				seq: previous?.seq ?? record.seq,
				at: previous?.at ?? at,
				ambiguous: Boolean(previous && (previous.ambiguous || previous.turnId !== record.turnId)),
			})
		} else if (record.role === 'user' || record.role === 'assistant') {
			const previous = messages.get(record.messageId)
			messages.set(record.messageId, {
				turnId: record.turnId,
				role: record.role,
				seq: previous?.seq ?? record.seq,
				at: previous?.at ?? at,
				ambiguous: Boolean(previous),
			})
		}
	}
	return (messageId: string | undefined, role: 'user' | 'assistant') => {
		if (!historyId(messageId)) return undefined
		const message = messages.get(messageId)
		if (!message || message.ambiguous || message.role !== role) return undefined
		const start = starts.get(messageId)
		return {
			at:
				start && !start.ambiguous && start.turnId === message.turnId && start.seq <= message.seq
					? start.at
					: message.at,
			source: 'journal' as const,
		}
	}
}

/** Only a durable completion for this exact, unchanged Pal reply can hide it. */
function cancelledPalReplies(records: readonly SessionRecord[]): ReadonlyMap<string, string> {
	const messages = new Map<string, { turnId: string; seq: number; ambiguous: boolean }>()
	const completions = new Map<
		string,
		{ turnId: string; seq: number; stopReason: string; content?: string }
	>()
	const replacements = new Map<string, number>()
	for (const record of records) {
		if (record.type === 'message' && record.role === 'assistant') {
			const previous = messages.get(record.messageId)
			messages.set(record.messageId, {
				turnId: record.turnId,
				seq: record.seq,
				ambiguous: Boolean(previous && (previous.ambiguous || previous.turnId !== record.turnId)),
			})
		} else if (record.type === 'message_completed') {
			completions.set(record.messageId, {
				turnId: record.turnId,
				seq: record.seq,
				stopReason: record.stopReason,
				...(record.content === undefined ? {} : { content: record.content }),
			})
		} else if (record.type === 'message_replaced') {
			replacements.set(record.targetMessageId, record.seq)
		}
	}
	const cancelled = new Map<string, string>()
	for (const [id, completion] of completions) {
		const message = messages.get(id)
		if (
			completion.stopReason === 'cancelled' &&
			typeof completion.content === 'string' &&
			message &&
			!message.ambiguous &&
			message.turnId === completion.turnId &&
			message.seq < completion.seq &&
			(replacements.get(id) ?? 0) < completion.seq
		)
			cancelled.set(id, completion.content)
	}
	return cancelled
}

interface CancelledReply {
	messageId: string
	turnId: string
	startSeq: number
	seq: number
	content: string
	phase?: 'commentary' | 'final_answer'
	time?: { at: number; source: 'journal' }
}

/**
 * Ordinary conversations: the partial answer of a stopped turn lives only on its
 * `message_completed` record (the SDK commits no `message` for it). Same guards as
 * `cancelledPalReplies`: one start in the same turn before the completion, no committed
 * message, no later replacement. `turnOf`/`seqOf` locate committed rows by turn and seq.
 */
/** Turns closed with `messagesWithdrawn`: the fold leaves their messages out of the history. */
function withdrawnTurns(records: readonly SessionRecord[]): ReadonlySet<string> {
	const turns = new Set<string>()
	for (const record of records)
		if (
			record.type === 'turn_failed' &&
			record.failure?.code === 'abandoned' &&
			record.failure.details?.[MESSAGES_WITHDRAWN_DETAIL] === true
		)
			turns.add(record.turnId)
	return turns
}

function cancelledAssistantReplies(records: readonly SessionRecord[]) {
	const committed = new Map<string, { turnId: string; seq: number; ambiguous: boolean }>()
	const starts = new Map<string, { turnId: string; seq: number; ts: string; ambiguous: boolean }>()
	const completions = new Map<
		string,
		{
			turnId: string
			seq: number
			stopReason: string
			content?: string
			phase?: 'commentary' | 'final_answer'
			ambiguous: boolean
		}
	>()
	const replacements = new Map<string, number>()
	const promptTurns = new Map<string, string>()
	for (const record of records) {
		if (record.type === 'message') {
			const previous = committed.get(record.messageId)
			committed.set(record.messageId, {
				turnId: previous?.turnId ?? record.turnId,
				seq: previous?.seq ?? record.seq,
				ambiguous: Boolean(previous && (previous.ambiguous || previous.turnId !== record.turnId)),
			})
		} else if (record.type === 'turn_started') {
			promptTurns.set(record.userMessageId, record.turnId)
		} else if (record.type === 'message_started') {
			const previous = starts.get(record.messageId)
			starts.set(record.messageId, {
				turnId: previous?.turnId ?? record.turnId,
				seq: previous?.seq ?? record.seq,
				ts: previous?.ts ?? record.ts,
				ambiguous: Boolean(previous && (previous.ambiguous || previous.turnId !== record.turnId)),
			})
		} else if (record.type === 'message_completed') {
			const previous = completions.get(record.messageId)
			const phase = record.textParts?.at(-1)?.phase
			completions.set(record.messageId, {
				turnId: record.turnId,
				seq: record.seq,
				stopReason: record.stopReason,
				...(record.content === undefined ? {} : { content: record.content }),
				...(phase === 'commentary' || phase === 'final_answer' ? { phase } : {}),
				ambiguous: Boolean(previous && (previous.ambiguous || previous.turnId !== record.turnId)),
			})
		} else if (record.type === 'message_replaced') {
			replacements.set(record.targetMessageId, record.seq)
		}
	}
	const replies: CancelledReply[] = []
	for (const [id, completion] of completions) {
		const start = starts.get(id)
		if (
			completion.stopReason !== 'cancelled' ||
			completion.ambiguous ||
			typeof completion.content !== 'string' ||
			!completion.content.trim() ||
			!historyId(id) ||
			committed.has(id) ||
			!start ||
			start.ambiguous ||
			start.turnId !== completion.turnId ||
			start.seq >= completion.seq ||
			(replacements.get(id) ?? 0) > completion.seq
		)
			continue
		const at = Date.parse(start.ts)
		replies.push({
			messageId: id,
			turnId: completion.turnId,
			startSeq: start.seq,
			seq: completion.seq,
			content: completion.content,
			...(completion.phase ? { phase: completion.phase } : {}),
			...(Number.isFinite(at) && at >= 0 ? { time: { at, source: 'journal' as const } } : {}),
		})
	}
	replies.sort((a, b) => a.seq - b.seq)
	const turnOf = (messageId: string | undefined) => {
		if (!messageId) return undefined
		const message = committed.get(messageId)
		return message && !message.ambiguous ? message.turnId : promptTurns.get(messageId)
	}
	const seqOf = (messageId: string | undefined) =>
		messageId ? committed.get(messageId)?.seq : undefined
	return { replies, turnOf, seqOf }
}

// Additive display-only history wire. Keep this closed shape aligned with Desktop
// shared/history-work.ts; it carries no execution, permission or recovery authority.
interface HistoryTurnView {
	turnId: string
	userMessageId: string
	repeated?: true
	order: number
	status: 'completed' | 'failed' | 'cancelled' | 'paused' | 'interrupted'
	reason?: string
	durationMs?: number
	startedAt?: number
	endedAt?: number
	/** What the turn changed and what checked it, from the kernel's record of it. */
	outcome?: SavedTurnOutcome | undefined
}
interface HistoryToolView {
	outputClipped?: true
	turnId: string
	toolUseId: string
	name: string
	order: number
	status: 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'skipped'
	presentation?: ToolCallView
	facts?: ToolFacts
	attachments?: Extract<SessionRecord, { type: 'tool_completed' }>['attachments']
	durationMs?: number
	detailUnavailable?: true
	hosted?: true
	startedAt?: number
	endedAt?: number
}
const historyReasons = new Set([
	'end_turn',
	'stop_condition',
	'cancelled',
	'token_budget',
	'cost_limit',
	'cost_unmeasurable',
	'timeout',
	'max_iterations',
	'plan_rejected',
	'step_refused',
	'structured_output_failed',
	'output_limit',
	'refused',
	'answer_rejected',
	'input_guardrail',
	'output_guardrail',
])
const historyCount = (value: unknown): value is number =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const recordedAt = (record: SessionRecord): number | undefined => {
	const at = Date.parse(record.ts)
	return Number.isFinite(at) && at >= 0 ? at : undefined
}
const historyId = (value: unknown): value is string =>
	typeof value === 'string' &&
	value.length > 0 &&
	Buffer.byteLength(value) <= 512 &&
	[...value].every((char) => char.charCodeAt(0) >= 32)

interface HostedHistoryActivity {
	id: string
	status: 'running' | 'completed' | 'failed'
	query?: string
	url?: string
	results?: number
}

function hostedHistoryActivity(value: unknown): HostedHistoryActivity | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
	const data = value as Record<string, unknown>
	if (
		data.name !== 'web_search' ||
		!historyId(data.id) ||
		typeof data.status !== 'string' ||
		!['running', 'completed', 'failed'].includes(data.status) ||
		(data.query !== undefined &&
			(typeof data.query !== 'string' || Buffer.byteLength(data.query) > 4096)) ||
		(data.url !== undefined &&
			(typeof data.url !== 'string' || Buffer.byteLength(data.url) > 4096)) ||
		(data.results !== undefined && !historyCount(data.results))
	)
		return undefined
	return {
		id: data.id,
		status: data.status as HostedHistoryActivity['status'],
		...(typeof data.query === 'string' ? { query: data.query } : {}),
		...(typeof data.url === 'string' ? { url: data.url } : {}),
		...(typeof data.results === 'number' ? { results: data.results } : {}),
	}
}

function hostedHistoryView(activity: HostedHistoryActivity): ToolCallView {
	const page = Boolean(activity.url && !activity.query)
	const title = page ? 'Web fetch' : 'Web search'
	const target = (page ? activity.url : activity.query)?.replace(/\s+/g, ' ').trim()
	return {
		kind: 'generic',
		label: `${title}${target ? `: ${target.slice(0, 200)}` : ''}${
			activity.status === 'failed'
				? ' failed'
				: !page && activity.results !== undefined
					? ` · ${activity.results} ${activity.results === 1 ? 'source' : 'sources'}`
					: ''
		}`,
		presentation: 'activity',
	}
}

// UTF-16 units: the kernel cuts at 4,000 code points, which can be twice that.
const DECLINED_NOTE_MAX = 4_000
/** A person's No is a closed object holding at most their note. */
function declinedShape(value: unknown): boolean {
	if (value === undefined) return true
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false
	const note = (value as Record<string, unknown>).note
	return note === undefined || (typeof note === 'string' && note.length <= DECLINED_NOTE_MAX * 2)
}
function declinedCopy(value: unknown): { note?: string } {
	const note = (value as { note?: unknown }).note
	return typeof note === 'string' && note ? { note } : {}
}

/** A recorded public view is distinct from raw arguments and selected tool output. */
function historyPresentation(value: unknown): ToolCallView | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
	const data = value as Record<string, unknown>
	const optional = (key: string) => data[key] === undefined || typeof data[key] === 'string'
	let view: ToolCallView
	if (
		data.kind === 'generic' &&
		typeof data.label === 'string' &&
		(data.presentation === undefined || data.presentation === 'activity') &&
		(data.activity === undefined || data.activity === 'exploration') &&
		(data.visibility === undefined || data.visibility === 'hidden') &&
		(data.outcome === undefined || data.outcome === 'cancelled') &&
		declinedShape(data.declined)
	) {
		view = {
			kind: 'generic',
			label: data.label,
			...(data.presentation === 'activity' ? { presentation: 'activity' } : {}),
			...(data.activity === 'exploration' ? { activity: 'exploration' } : {}),
			...(data.visibility === 'hidden' ? { visibility: 'hidden' } : {}),
			...(data.outcome === 'cancelled' ? { outcome: 'cancelled' } : {}),
			...(data.declined === undefined ? {} : { declined: declinedCopy(data.declined) }),
		}
	} else if (
		data.kind === 'diff' &&
		typeof data.before === 'string' &&
		typeof data.after === 'string' &&
		optional('path') &&
		optional('label')
	) {
		view = {
			kind: 'diff',
			before: data.before,
			after: data.after,
			...(typeof data.path === 'string' ? { path: data.path } : {}),
			...(typeof data.label === 'string' ? { label: data.label } : {}),
		}
	} else if (data.kind === 'terminal' && typeof data.output === 'string' && optional('command')) {
		view = {
			kind: 'terminal',
			output: data.output,
			...(typeof data.command === 'string' ? { command: data.command } : {}),
		}
	} else return undefined
	return Buffer.byteLength(JSON.stringify(view)) <= 32 * 1024 ? view : undefined
}

function historyWork(
	records: readonly SessionRecord[],
	rows: readonly { messageId?: string; role: 'user' | 'assistant' }[],
) {
	const retainedIds = new Set(rows.flatMap((row) => (row.messageId ? [row.messageId] : [])))
	const owners = new Map<
		string,
		{ turnId: string; role: string; order: number; ambiguous: boolean }
	>()
	const starts = new Map<string, { turnId: string; order: number; ambiguous: boolean }>()
	const turns = new Map<string, HistoryTurnView>()
	const ambiguousTurns = new Set<string>()
	for (const record of records) {
		if (record.type === 'turn_started') {
			const origin =
				record.origin?.protocol === 'desktop' ? record.origin.externalTurnId : undefined
			const repeated = origin?.startsWith('retry:') ? origin.slice('retry:'.length) : undefined
			const userMessageId = repeated ?? record.userMessageId
			if (!retainedIds.has(userMessageId)) continue
			if (turns.has(record.turnId)) ambiguousTurns.add(record.turnId)
			turns.set(record.turnId, {
				turnId: record.turnId,
				userMessageId,
				...(repeated ? { repeated: true } : {}),
				order: record.seq,
				status: 'interrupted',
				reason: 'interrupted',
				...(recordedAt(record) === undefined ? {} : { startedAt: recordedAt(record) }),
			})
		} else if (record.type === 'message_started' && retainedIds.has(record.messageId)) {
			const previous = starts.get(record.messageId)
			starts.set(record.messageId, {
				turnId: record.turnId,
				order: previous?.order ?? record.seq,
				ambiguous: Boolean(previous && (previous.ambiguous || previous.turnId !== record.turnId)),
			})
		} else if (record.type === 'message' && retainedIds.has(record.messageId)) {
			const previous = owners.get(record.messageId)
			const start = starts.get(record.messageId)
			owners.set(record.messageId, {
				turnId: record.turnId,
				role: record.role,
				order:
					previous?.order ??
					(start && !start.ambiguous && start.turnId === record.turnId ? start.order : record.seq),
				ambiguous: Boolean(
					previous &&
						(previous.ambiguous ||
							previous.turnId !== record.turnId ||
							previous.role !== record.role),
				),
			})
		} else if ('turnId' in record && typeof record.turnId === 'string') {
			const turn = turns.get(record.turnId)
			if (!turn) continue
			if (record.type === 'turn_outcome_recorded') {
				// A body that does not read leaves the turn with no outcome, never a guess.
				turn.outcome = savedTurnOutcome(record.outcome)
			} else if (record.type === 'turn_paused') {
				turn.status = 'paused'
				turn.reason = 'paused'
			} else if (record.type === 'turn_resuming') {
				turn.status = 'interrupted'
				turn.reason = 'interrupted'
			} else if (record.type === 'turn_failed') {
				turn.status = 'failed'
				turn.reason = 'error'
				turn.durationMs = record.settlement.durationMs
				turn.endedAt = recordedAt(record)
			} else if (record.type === 'turn_completed') {
				turn.status = record.settlement.status === 'cancelled' ? 'cancelled' : 'completed'
				turn.reason =
					record.settlement.status === 'cancelled'
						? 'cancelled'
						: record.stopReason && historyReasons.has(record.stopReason)
							? record.stopReason
							: undefined
				turn.durationMs = record.settlement.durationMs
				turn.endedAt = recordedAt(record)
			}
		}
	}
	const anchors = rows.flatMap((row, index) => {
		const owner = row.messageId && owners.get(row.messageId)
		return owner &&
			!owner.ambiguous &&
			owner.role === row.role &&
			historyId(row.messageId) &&
			historyId(owner.turnId)
			? [
					{
						index,
						messageId: row.messageId,
						turnId: owner.turnId,
						order: owner.order,
					},
				]
			: []
	})
	const selectedTurns = [...turns.values()]
		.filter((turn) => {
			const prompt = anchors.find(
				(anchor) => anchor.messageId === turn.userMessageId && rows[anchor.index]?.role === 'user',
			)
			const own = anchors.filter((anchor) => anchor.turnId === turn.turnId)
			// Compaction can retain/reorder old bodies. Ambiguous order supplies no work anchor.
			return (
				!ambiguousTurns.has(turn.turnId) &&
				prompt &&
				(turn.repeated
					? prompt.turnId !== turn.turnId &&
						prompt.order < turn.order &&
						own[0] &&
						prompt.index < own[0].index
					: prompt.turnId === turn.turnId && own[0] === prompt) &&
				own.every(
					(anchor, index) =>
						anchor.order > turn.order &&
						(index === 0 || anchor.order > (own[index - 1]?.order ?? Number.POSITIVE_INFINITY)),
				) &&
				own.every((anchor, index) => {
					const previous = own[index - 1]
					return (
						!previous ||
						rows.every(
							(row, rowIndex) =>
								rowIndex <= previous.index ||
								rowIndex >= anchor.index ||
								row.role !== 'user' ||
								anchors.some((other) => other.index === rowIndex && other.turnId === turn.turnId),
						)
					)
				}) &&
				own.every(
					(anchor, index) =>
						index === 0 ||
						!anchors.some(
							(other) =>
								other.index > (own[index - 1]?.index ?? Number.POSITIVE_INFINITY) &&
								other.index < anchor.index &&
								other.turnId !== turn.turnId,
						),
				)
			)
		})
		.slice(-200)
	const accepted = new Set(selectedTurns.map((turn) => turn.turnId))
	let partial = false
	// Select only a bounded set of latest identities before collecting their boundaries.
	const wanted = new Set<string>()
	const hostedWanted = new Set<string>()
	for (let index = records.length - 1; index >= 0; index--) {
		const record = records[index]
		if (!record) continue
		if (typeof record.turnId !== 'string' || !accepted.has(record.turnId)) continue
		let key: string
		let selected: Set<string>
		if (record.type === 'tool_executing' || record.type === 'tool_completed') {
			if (!historyId(record.toolUseId)) {
				partial = true
				continue
			}
			key = JSON.stringify([record.turnId, record.toolUseId])
			selected = wanted
		} else if (record.type === 'hosted_tool') {
			const hosted = hostedHistoryActivity(record.tool)
			if (!hosted || !historyCount(record.iteration)) {
				partial = true
				continue
			}
			key = JSON.stringify([record.turnId, record.iteration, hosted.id])
			selected = hostedWanted
		} else continue
		if (selected.has(key)) continue
		if (wanted.size + hostedWanted.size >= 100) {
			partial = true
			break
		}
		selected.add(key)
	}
	const calls = new Map<
		string,
		{
			firstOrder: number
			startedAt?: number
			name: string
			ambiguous: boolean
			latest: Extract<SessionRecord, { type: 'tool_executing' | 'tool_completed' }>
		}
	>()
	for (const record of records) {
		if (record.type !== 'tool_executing' && record.type !== 'tool_completed') continue
		const key = JSON.stringify([record.turnId, record.toolUseId])
		if (!wanted.has(key)) continue
		const previous = calls.get(key)
		calls.set(key, {
			firstOrder: previous?.firstOrder ?? record.seq,
			startedAt:
				previous?.startedAt ?? (record.type === 'tool_executing' ? recordedAt(record) : undefined),
			name: record.toolName,
			ambiguous: Boolean(previous && (previous.ambiguous || previous.name !== record.toolName)),
			latest: record,
		})
	}
	const childSpawns = new Map<string, Extract<SessionRecord, { type: 'child_session_spawned' }>>()
	const childEnds = new Map<string, Extract<SessionRecord, { type: 'child_session_ended' }>>()
	for (const record of records) {
		if (record.type === 'child_session_spawned')
			childSpawns.set(`${record.turnId}:${record.toolCallId}`, record)
		else if (record.type === 'child_session_ended') childEnds.set(record.childSessionId, record)
	}
	const compacted = records.filter((record) => record.type === 'compaction')
	let presentationBytes = 0
	const tools: HistoryToolView[] = []
	for (const call of [...calls.values()].sort((a, b) => a.firstOrder - b.firstOrder)) {
		const latest = call.latest
		const turn = turns.get(latest.turnId)
		if (
			call.ambiguous ||
			!historyId(call.name) ||
			!turn ||
			call.firstOrder <= turn.order ||
			compacted.some((record) => call.firstOrder <= record.replacesSeqRange[1])
		) {
			partial = true
			continue
		}
		let status: HistoryToolView['status'] = 'interrupted'
		let presentation: ToolCallView | undefined
		let facts: ToolFacts | undefined
		let durationMs: number | undefined
		if (
			latest.type === 'tool_completed' &&
			typeof latest.isError === 'boolean' &&
			typeof latest.result === 'string'
		) {
			status = latest.skipped === true ? 'skipped' : latest.isError ? 'failed' : 'completed'
			// A truncated output blocks the result view only; the saved label never held output.
			if (latest.skipped === undefined)
				presentation = historyPresentation(
					latest.outputTruncated === true
						? latest.savedPresentation
						: (latest.presentation ?? latest.savedPresentation),
				)
			if (presentation?.kind === 'generic' && presentation.outcome === 'cancelled') {
				if (latest.isError) status = 'cancelled'
				else presentation = undefined
			}
			// A declined call never ran: only a failed completion can carry the person's No.
			if (presentation?.kind === 'generic' && presentation.declined && !latest.isError)
				presentation = undefined
			if (presentation) {
				const size = Buffer.byteLength(JSON.stringify(presentation))
				if (presentationBytes + size > 128 * 1024) presentation = undefined
				else presentationBytes += size
			}
			if (historyCount(latest.durationMs)) durationMs = latest.durationMs
			// What the call did, as fields, so a restored row is headlined the way a
			// live one was. The streams' text is not kept.
			if (latest.skipped === undefined) facts = admitToolFacts(latest.facts)
		}
		if (
			(!facts || facts.kind === 'delegate') &&
			(call.name === 'Agent' || call.name === 'create_task')
		) {
			const child = childSpawns.get(`${latest.turnId}:${latest.toolUseId}`)
			if (child) {
				const status = childEnds.get(child.childSessionId)?.status
				facts = admitToolFacts({
					kind: 'delegate',
					childSessionId: child.childSessionId,
					description: facts?.description ?? child.description.slice(0, 240),
					childStatus: status === 'cancelled' ? 'canceled' : (status ?? facts?.childStatus),
				})
			}
		}
		if (!presentation) partial = true
		tools.push({
			turnId: latest.turnId,
			toolUseId: latest.toolUseId,
			name: call.name,
			order: call.firstOrder,
			status,
			...(presentation ? { presentation } : { detailUnavailable: true as const }),
			...(facts ? { facts } : {}),
			...(latest.type === 'tool_completed' && !latest.skipped && latest.toolName !== 'computer_use'
				? { attachments: admitToolImageReferences(latest.attachments) }
				: {}),
			...(latest.type === 'tool_completed' && latest.toolName === 'bash' && latest.outputTruncated
				? { outputClipped: true as const }
				: {}),
			...(durationMs === undefined ? {} : { durationMs }),
			...(call.startedAt === undefined ? {} : { startedAt: call.startedAt }),
			...(latest.type !== 'tool_completed' || recordedAt(latest) === undefined
				? {}
				: { endedAt: recordedAt(latest) }),
		})
	}
	const hostedCalls = new Map<
		string,
		{
			turnId: string
			firstOrder: number
			toolUseId: string
			activity: HostedHistoryActivity
			startedAt?: number
			endedAt?: number
			ambiguous: boolean
		}
	>()
	for (const record of records) {
		if (record.type !== 'hosted_tool' || !accepted.has(record.turnId)) continue
		const hosted = hostedHistoryActivity(record.tool)
		if (!hosted || !historyCount(record.iteration)) continue
		const key = JSON.stringify([record.turnId, record.iteration, hosted.id])
		if (!hostedWanted.has(key)) continue
		const previous = hostedCalls.get(key)
		hostedCalls.set(key, {
			turnId: record.turnId,
			firstOrder: previous?.firstOrder ?? record.seq,
			toolUseId: `provider-hosted-web-search:${record.iteration}:${hosted.id}`,
			activity: {
				...hosted,
				...(hosted.query === undefined && previous?.activity.query
					? { query: previous.activity.query }
					: {}),
				...(hosted.url === undefined && previous?.activity.url
					? { url: previous.activity.url }
					: {}),
			},
			startedAt:
				previous?.startedAt ?? (hosted.status === 'running' ? recordedAt(record) : undefined),
			endedAt: hosted.status === 'running' ? previous?.endedAt : recordedAt(record),
			ambiguous: Boolean(
				previous &&
					(previous.ambiguous || (previous.endedAt !== undefined && hosted.status === 'running')),
			),
		})
	}
	for (const call of hostedCalls.values()) {
		const turn = turns.get(call.turnId)
		if (
			call.ambiguous ||
			!turn ||
			call.firstOrder <= turn.order ||
			compacted.some((record) => call.firstOrder <= record.replacesSeqRange[1]) ||
			tools.some((tool) => tool.turnId === call.turnId && tool.toolUseId === call.toolUseId)
		) {
			partial = true
			continue
		}
		const activity = call.activity
		const status = activity.status === 'running' ? 'interrupted' : activity.status
		tools.push({
			turnId: call.turnId,
			toolUseId: call.toolUseId,
			name: activity.url && !activity.query ? 'Web fetch' : 'Web search',
			order: call.firstOrder,
			status,
			hosted: true,
			...(status === 'interrupted'
				? { detailUnavailable: true as const }
				: { presentation: hostedHistoryView(activity) }),
			...(call.startedAt === undefined ? {} : { startedAt: call.startedAt }),
			...(call.endedAt === undefined ? {} : { endedAt: call.endedAt }),
		})
	}
	tools.sort((a, b) => a.order - b.order)
	return {
		v: 1 as const,
		partial,
		messages: anchors.filter((anchor) => accepted.has(anchor.turnId)),
		turns: selectedTurns,
		tools,
	}
}

export function createDesktopHostExtensions(
	runtime: CliAcpRuntime,
	directory: string,
	publishedSessionCwd?: (sessionId: string) => string | undefined,
	retrySession?: (
		sessionId: string,
		turnId: string,
		checkpointId: string,
		options?: AcpSessionPromptParams['options'],
	) => Promise<AcpSessionPromptResult>,
	projectGit: (cwd: string) => Promise<ProjectGitState | null> = createProjectGit(),
	projectChanges: ReturnType<typeof createProjectChanges> = createProjectChanges(),
	palInboxStart?: CliPalInboxStarter,
	limits?: Pick<LimitsFeed, 'refresh'>,
	commit: ProjectCommit = createProjectCommit({
		isTrusted,
		suggest: (request, signal, sessionId) =>
			sessionId
				? (runtime.suggestCommitMessage?.(sessionId, request, signal) ?? Promise.resolve(undefined))
				: Promise.resolve(undefined),
	}),
	/** Progress of a long step (a marketplace read, a plugin plan) goes to the app through this. */
	notify?: (method: string, params: Record<string, unknown>) => void,
	repeatFailedPrompt?: (
		id: string,
		options: AcpSessionPromptParams['options'],
	) => Promise<AcpSessionPromptResult>,
) {
	const cwd = canonicalProjectPath(directory)
	const pal = () => palAtWorkspace(cwd)
	const mcpActions = createDesktopMcpActions(
		cwd,
		() => Boolean(pal()),
		(name) => runtime.retryPluginMcpServer?.(cwd, name),
		(name, spec) => runtime.retryMcpServer?.(cwd, name, spec),
	)
	const scheduleView = createDesktopScheduleMethods({ pal: () => Boolean(pal()) })
	const scheduleActions = createDesktopScheduleActions({ pal: () => Boolean(pal()) })
	const pluginActions = createDesktopPluginActions({
		cwd,
		pal: () => Boolean(pal()),
		isTrusted,
		...(notify ? { notify } : {}),
		// A settings file that cannot be read stops the step: a block list nobody could read is not "empty".
		blockedMarketplaces: () => loadConfig({ cwd }).plugins?.blockedMarketplaces ?? [],
		allowedMarketplaces: () => loadConfig({ cwd }).plugins?.allowedMarketplaces,
		loadingOn: () => {
			try {
				return loadConfig({ cwd }).plugins?.enabled === true
			} catch {
				return false
			}
		},
		enableLoading: () => {
			const plan = planSettingChange('plugins.enabled', 'true')
			if (!plan.ok) throw new Error(plan.error)
			return plan.apply().replace(/^Plugins is now/, 'Plugin loading is now')
		},
	})
	const skillActions = createDesktopSkillActions({
		cwd,
		pal: () => Boolean(pal()),
		isTrusted,
	})
	/** What the skill catalog reads: the project's skills and settings only once the folder is trusted. */
	const catalogOptions = async () => {
		const trusted = isTrusted(cwd)
		let config: SkillsConfig | undefined
		let plugins: readonly CatalogPlugin[] | undefined
		if (trusted) {
			try {
				config = loadConfig({ cwd }).skills
			} catch {
				// A settings file that cannot be read leaves every skill on.
			}
			try {
				plugins = (await runtime.plugins(cwd)).plugins
			} catch {
				// Plugins that cannot be listed add no skills.
			}
		}
		return {
			cwd,
			includeProject: trusted,
			...(config ? { config } : {}),
			...(plugins ? { plugins } : {}),
		}
	}
	const withState = async <T>(
		run: (state: Awaited<ReturnType<typeof openSessions>>) => Promise<T>,
	): Promise<T> => {
		if (!isTrusted(cwd)) throw new Error('Trust this folder before opening its conversations.')
		const state = await openSessions(cwd)
		try {
			return await run(state)
		} finally {
			closeSessions(state)
		}
	}
	const savedHarness = (engine: string | undefined) =>
		engine === 'codex' ? 'codex-cli' : engine === 'claude' ? 'claude-code' : undefined
	const conversationRows = (
		state: Awaited<ReturnType<typeof openSessions>>,
		rows: Awaited<ReturnType<typeof listRecent>>,
	) =>
		Promise.all(
			rows.map(async (row) => {
				const engine = (await readConversationFacts(state, row.id))?.started.harness?.engineId
				const harness = savedHarness(engine)
				return { ...row, ...(harness ? { harness } : {}) }
			}),
		)
	const DIFFERENT_IDENTITY_MESSAGE = 'This conversation was saved by a different Namzu identity.'
	const withReadScope = async <T>(run: (state: CliSessionScope) => Promise<T>): Promise<T> => {
		const root = resolveNamzuHome()
		if (!isTrustedAtStateRoot(cwd, root))
			throw new Error('Trust this folder before opening its conversations.')
		const scope = await openSessionScope(cwd, { stateRoot: root })
		if (!isTrustedAtStateRoot(cwd, scope.root))
			throw new Error('Trust this folder before opening its conversations.')
		return await run(scope)
	}
	const ownedSessionIn = async (params: Record<string, unknown>, state: CliSessionScope) => {
		const id = session(params)
		const durable = Boolean(await state.store.getSession(asSessionId(id), state.tenantId))
		const currentPal = palAtWorkspace(cwd, state.root)
		if (!durable) {
			// New ordinary ACP sessions have no journal until their first turn.
			// Only a published slot on this connection can authorize preparation;
			// a client-supplied UUID or another workspace is never sufficient.
			let publishedHere = false
			const publishedCwd = publishedSessionCwd?.(id)
			if (!currentPal && publishedCwd !== undefined) {
				try {
					publishedHere = canonicalProjectPath(publishedCwd) === cwd
				} catch {
					/* A missing or redirected workspace grants no transient ownership. */
				}
			}
			if (!publishedHere) throw new Error('This conversation does not belong to this project.')
		}
		if (currentPal) {
			const binding = await palConversationBinding(cwd, id, state)
			if (!binding || binding.pal.id !== currentPal.id)
				throw new Error('This conversation is not claimed by this Pal.')
		}
		return id
	}
	const ownedSession = (params: Record<string, unknown>) =>
		withState((state) => ownedSessionIn(params, state))
	const ownedReadSession = (params: Record<string, unknown>) =>
		withReadScope((state) => ownedSessionIn(params, state))
	const withAgents = <T>(
		params: Record<string, unknown>,
		method: 'list' | 'read' | 'stop',
		run: (id: string, history: ReturnType<typeof createSavedAgentHistory>) => Promise<T>,
	) => {
		const fields =
			method === 'list'
				? ['sessionId']
				: method === 'stop'
					? ['sessionId', 'childSessionId']
					: ['sessionId', 'childSessionId', 'cursor']
		if (
			!isEntityId(params.sessionId, 'session') ||
			Object.keys(params).some((field) => !fields.includes(field)) ||
			(method !== 'list' && !isEntityId(params.childSessionId, 'session')) ||
			(params.cursor !== undefined &&
				(typeof params.cursor !== 'number' ||
					!Number.isSafeInteger(params.cursor) ||
					params.cursor < 0))
		) {
			throw new Error('Invalid delegated work request.')
		}
		return withState(async (state) => {
			const id = await ownedSessionIn(params, state)
			if (palAtWorkspace(cwd, state.root)) throw new Error('Delegated work is unavailable here.')
			return run(
				id,
				createSavedAgentHistory({
					index: state.index,
					paths: state.paths,
					session: { sessionId: asSessionId(id) },
				}),
			)
		})
	}
	const ownedPal = (params: Record<string, unknown>) => {
		const id = text(params, 'palId')
		if (!isTrusted(cwd) || pal()?.id !== id)
			throw new Error('This Pal does not own the current workspace.')
		return id
	}
	const sideChats = new Map<string, AbortController>()
	const sideChatTurns = (value: unknown): RecapTurn[] => {
		if (!Array.isArray(value) || value.length > SIDE_QUESTION_TURNS)
			throw new Error('Invalid side-chat messages.')
		return value.map((message) => {
			if (
				(message?.role !== 'user' && message?.role !== 'assistant') ||
				typeof message.text !== 'string' ||
				message.text.length > SIDE_QUESTION_MAX_CHARS
			)
				throw new Error('Invalid side-chat message.')
			return { role: message.role, text: message.text }
		})
	}
	const turnUndo = runtime.turnUndo
	const retryStatus = runtime.providerRetryStatus?.bind(runtime)
	const abandonPaused = runtime.abandonPausedTurn?.bind(runtime)
	const liveInputStatus = runtime.liveInputStatus?.bind(runtime)
	const liveInput = runtime.liveInput?.bind(runtime)
	const liveOwner = async (params: Record<string, unknown>, state: CliSessionScope) => {
		const id = await ownedSessionIn(params, state)
		const publishedCwd = publishedSessionCwd?.(id)
		if (
			publishedCwd === undefined ||
			canonicalProjectPath(publishedCwd) !== cwd ||
			palAtWorkspace(cwd, state.root) ||
			resolveNamzuHome() !== state.root ||
			!isTrustedAtStateRoot(cwd, state.root)
		)
			throw new Error('Live input requires this connection’s owned ordinary conversation.')
		return id
	}
	/** The archive every route shares: the sweep for idle conversations goes through the same gates. */
	const archiveConversationById = async (requestedId: string) => {
		const home = resolveNamzuHome()
		const assertTrust = () => {
			if (!isTrustedAtStateRoot(cwd, home))
				throw new Error('Trust this folder before archiving its conversations.')
		}
		assertTrust()
		const state = await openSessions(cwd, { stateRoot: home })
		try {
			assertTrust()
			const id = asSessionId(requestedId)
			const facts = await readConversationFacts(state, id)
			const assertJobsIdle = () => {
				const jobs = runtime.jobs(id)
				if (
					!Array.isArray(jobs) ||
					jobs.some((job) => job.status === 'running' || job.recoveryRequired)
				)
					throw new Error('Stop this conversation’s background work before archiving it.')
			}
			if (!facts) {
				let absent = false
				try {
					await lstat(state.paths.sessionLog({ sessionId: id }))
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
					absent = true
				}
				if (!absent) throw new Error('This conversation’s journal has no verified session header.')
				const publishedCwd = publishedSessionCwd?.(id)
				if (publishedCwd !== undefined && canonicalProjectPath(publishedCwd) !== cwd)
					throw new Error('This conversation does not belong to this project.')
				assertJobsIdle()
				assertTrust()
				// Absence is an observation, never an archive or execution admission.
				return {
					sessionId: id,
					archived: false as const,
					missing: true as const,
				}
			}
			if (facts.started.tenantId !== undefined && facts.started.tenantId !== state.tenantId)
				throw new Error(DIFFERENT_IDENTITY_MESSAGE)
			await ownedSessionIn({ sessionId: requestedId }, state)
			if (facts.activeTurn)
				throw new Error('Resolve this conversation’s open turn before archiving it.')
			assertJobsIdle()
			assertTrust()
			const archive = async () => {
				assertJobsIdle()
				assertTrust()
				try {
					await archiveConversation(state, id)
				} catch (error) {
					// An idempotent retry still passes the real writer/scope gate.
					if (
						!(error instanceof Error) ||
						error.message !== `Conversation ${id} is already archived.`
					)
						throw error
					const current = await readConversationFacts(state, id)
					if (!current?.archived || current.activeTurn) throw error
				}
				return { sessionId: id, archived: true as const }
			}
			const harness = runtime as Partial<CliHarnessRuntime>
			return !palAtWorkspace(cwd, state.root) &&
				typeof harness.withIdleConversationForArchive === 'function'
				? await harness.withIdleConversationForArchive(id, state, archive)
				: await archive()
		} finally {
			closeSessions(state)
		}
	}
	return {
		...createMemoryHost(cwd, pal),
		...(liveInputStatus && liveInput && publishedSessionCwd
			? {
					'namzu/conversations/input/status': async (params: Record<string, unknown>) => {
						if (Object.keys(params).some((key) => !['sessionId', 'scopeId'].includes(key)))
							throw new Error('Live input status accepts only sessionId and scopeId.')
						const scopeId = params.scopeId === undefined ? undefined : text(params, 'scopeId')
						return withReadScope(async (state) =>
							liveInputStatus(await liveOwner(params, state), scopeId, state),
						)
					},
					'namzu/conversations/input': async (params: Record<string, unknown>) => {
						if (
							Object.keys(params).some(
								(key) => !['sessionId', 'scopeId', 'inputId', 'prompt'].includes(key),
							)
						)
							throw new Error('Live input accepts only sessionId, scopeId, inputId and prompt.')
						const input = {
							scopeId: text(params, 'scopeId'),
							inputId: text(params, 'inputId'),
							prompt: text(params, 'prompt', 1_000_000),
						}
						return withReadScope(async (state) =>
							liveInput(await liveOwner(params, state), input, state),
						)
					},
				}
			: {}),
		...(turnUndo
			? {
					// Reads hash nothing the status call does not need; only `undo` writes.
					'namzu/turns/undo-status': async (params: Record<string, unknown>) => {
						if (Object.keys(params).some((key) => !['sessionId', 'turnIds'].includes(key)))
							throw new Error('Undo status accepts only sessionId and turnIds.')
						const turnIds = params.turnIds === undefined ? undefined : undoTurnIds(params.turnIds)
						return withReadScope(async (state) =>
							turnUndo.status(await ownedSessionIn(params, state), cwd, state, turnIds),
						)
					},
					'namzu/turns/undo-preview': async (params: Record<string, unknown>) => {
						if (
							Object.keys(params).some(
								(key) => !['sessionId', 'turnId', 'alsoUndoLater'].includes(key),
							)
						)
							throw new Error('Undo preview accepts only sessionId, turnId and alsoUndoLater.')
						const turnId = undoTurnId(params)
						const alsoUndoLater = undoFlag(params, 'alsoUndoLater')
						return withReadScope(async (state) =>
							turnUndo.preview(await ownedSessionIn(params, state), cwd, state, turnId, {
								alsoUndoLater,
							}),
						)
					},
					'namzu/turns/undo': async (params: Record<string, unknown>) => {
						if (
							Object.keys(params).some(
								(key) =>
									!['sessionId', 'turnId', 'planToken', 'resolutions', 'alsoUndoLater'].includes(
										key,
									),
							)
						)
							throw new Error(
								'Undo accepts only sessionId, turnId, planToken, resolutions and alsoUndoLater.',
							)
						const turnId = undoTurnId(params)
						const planToken = text(params, 'planToken', 200)
						const resolutions =
							params.resolutions === undefined ? undefined : undoResolutions(params.resolutions)
						const alsoUndoLater = undoFlag(params, 'alsoUndoLater')
						return withReadScope(async (state) =>
							turnUndo.undo(await ownedSessionIn(params, state), cwd, state, {
								turnId,
								planToken,
								...(resolutions ? { resolutions } : {}),
								...(alsoUndoLater ? { alsoUndoLater } : {}),
							}),
						)
					},
				}
			: {}),
		...(turnUndo?.redoPreview
			? {
					'namzu/turns/redo-preview': async (params: Record<string, unknown>) => {
						if (Object.keys(params).some((key) => !['sessionId', 'turnId'].includes(key)))
							throw new Error('Redo preview accepts only sessionId and turnId.')
						const turnId = undoTurnId(params)
						const preview = turnUndo.redoPreview
						return withReadScope(async (state) =>
							preview?.(await ownedSessionIn(params, state), cwd, state, turnId),
						)
					},
					'namzu/turns/redo': async (params: Record<string, unknown>) => {
						if (
							Object.keys(params).some((key) => !['sessionId', 'turnId', 'planToken'].includes(key))
						)
							throw new Error('Redo accepts only sessionId, turnId and planToken.')
						const turnId = undoTurnId(params)
						const planToken = text(params, 'planToken', 200)
						return withReadScope(async (state) =>
							turnUndo.undo(await ownedSessionIn(params, state), cwd, state, {
								turnId,
								planToken,
								redo: true,
							}),
						)
					},
				}
			: {}),
		...(turnUndo?.rewind
			? {
					'namzu/turns/rewind': async (params: Record<string, unknown>) => {
						const { userOrdinal, expectedText } = params
						if (
							Object.keys(params).some(
								(key) => !['sessionId', 'userOrdinal', 'expectedText'].includes(key),
							) ||
							typeof userOrdinal !== 'number' ||
							!Number.isSafeInteger(userOrdinal) ||
							userOrdinal < 0 ||
							typeof expectedText !== 'string'
						)
							throw new Error('Invalid prompt rewind request.')
						const rewind = turnUndo.rewind
						return withReadScope(async (state) =>
							rewind?.(await ownedSessionIn(params, state), cwd, state, userOrdinal, expectedText),
						)
					},
				}
			: {}),
		...(retryStatus && retrySession
			? {
					'namzu/sessions/retry-status': async (params: Record<string, unknown>) =>
						withReadScope(async (state) =>
							retryStatus(await ownedSessionIn(params, state), cwd, state),
						),
					'namzu/sessions/retry': async (params: Record<string, unknown>) => {
						if (
							Object.keys(params).some(
								(key) => !['sessionId', 'turnId', 'checkpointId', 'options'].includes(key),
							)
						)
							throw new Error(
								'Retry accepts only the original turn, checkpoint and explicit settings; send a new message after the turn settles.',
							)
						const id = await ownedSession(params)
						const turnId = text(params, 'turnId')
						const checkpointId = text(params, 'checkpointId')
						if (!isEntityId(turnId, 'turn') || !isEntityId(checkpointId, 'checkpoint'))
							throw new Error('Invalid retry turn or checkpoint.')
						return retrySession(
							id,
							turnId,
							checkpointId,
							params.options as AcpSessionPromptParams['options'],
						)
					},
				}
			: {}),
		...(repeatFailedPrompt
			? {
					'namzu/sessions/retry-last-turn': async (params: Record<string, unknown>) => {
						if (Object.keys(params).some((key) => key !== 'sessionId' && key !== 'options'))
							throw new Error('Retry accepts a conversation and message settings.')
						return repeatFailedPrompt(
							await ownedSession(params),
							params.options as AcpSessionPromptParams['options'],
						)
					},
				}
			: {}),
		...(abandonPaused
			? {
					'namzu/sessions/abandon-paused': async (params: Record<string, unknown>) => {
						if (
							Object.keys(params).some(
								(key) => !['sessionId', 'turnId', 'withdrawMessages'].includes(key),
							)
						)
							throw new Error(
								'Closing a paused turn accepts only the conversation, its turn and whether its message goes back to the person.',
							)
						const id = await ownedSession(params)
						const turnId = params.turnId === undefined ? undefined : text(params, 'turnId')
						if (turnId !== undefined && !isEntityId(turnId, 'turn'))
							throw new Error('Invalid turn.')
						if (
							params.withdrawMessages !== undefined &&
							typeof params.withdrawMessages !== 'boolean'
						)
							throw new Error('Invalid choice for the message.')
						return abandonPaused(id, cwd, turnId, {
							withdrawMessages: params.withdrawMessages !== false,
						})
					},
				}
			: {}),
		'namzu/harnesses/list': async (params: Record<string, unknown>) => {
			if (pal())
				return {
					selected: 'namzu',
					locked: true,
					engines: [{ id: 'namzu', label: 'Namzu', available: true }],
				}
			const id = params.sessionId === undefined ? undefined : await ownedReadSession(params)
			const harness = runtime as Partial<CliHarnessRuntime>
			return harness.harnesses
				? harness.harnesses(id)
				: {
						selected: 'namzu',
						locked: false,
						engines: [{ id: 'namzu', label: 'Namzu', available: true }],
					}
		},
		'namzu/harnesses/select': async (params: Record<string, unknown>) => {
			if (pal()) throw new Error('External engines are available in normal conversations only.')
			const harness = runtime as Partial<CliHarnessRuntime>
			if (!harness.selectHarness) throw new Error('Update Namzu to use external engines.')
			return harness.selectHarness(await ownedSession(params), text(params, 'engine'))
		},
		'namzu/harnesses/release': async (params: Record<string, unknown>) => {
			const harness = runtime as Partial<CliHarnessRuntime>
			if (!harness.releaseHarness) return { released: false as const }
			await harness.releaseHarness(text(params, 'engine'))
			return { released: true as const }
		},
		'namzu/project/status': () => ({
			cwd,
			trusted: isTrusted(cwd),
			...(pal() ? { pal: pal() } : {}),
		}),
		...createDesktopPalCommunicationExtensions({ cwd, withState }),
		'namzu/pals/list': () => listPals(),
		'namzu/pals/get': (params: Record<string, unknown>) => getPal(text(params, 'id')),
		'namzu/pals/create': (params: Record<string, unknown>) =>
			createPal({
				name: text(params, 'name', 80),
				...(params.purpose === undefined ? {} : { purpose: params.purpose as string }),
				...(params.model === undefined ? {} : { model: params.model as never }),
				...(params.appearance === undefined ? {} : { appearance: params.appearance as never }),
			}),
		'namzu/pals/update': async (params: Record<string, unknown>) => {
			if (!Number.isSafeInteger(params.expectedRevision) || (params.expectedRevision as number) < 1)
				throw new Error('Invalid Pal revision.')
			const id = text(params, 'id')
			if (pal()?.id === id && (await getCliPalRuntime()).busy(id))
				throw new Error('Stop this Pal’s active work before changing it.')
			return updatePal(id, params.expectedRevision as number, {
				...(params.name === undefined ? {} : { name: params.name as string }),
				...(params.purpose === undefined ? {} : { purpose: params.purpose as string }),
				...(params.model === undefined ? {} : { model: params.model as never }),
				...(params.appearance === undefined ? {} : { appearance: params.appearance as never }),
				...(params.paused === undefined ? {} : { paused: params.paused as boolean }),
			})
		},
		'namzu/pals/delete': async (params: Record<string, unknown>) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).some((key) => key !== 'id' && key !== 'expectedRevision')
			)
				throw new Error('Invalid Pal deletion request.')
			const id = text(params, 'id')
			if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(id))
				throw new Error('Invalid Pal id.')
			const expectedRevision = params.expectedRevision as number
			if (
				!Number.isSafeInteger(expectedRevision) ||
				expectedRevision < 1 ||
				!Number.isSafeInteger(expectedRevision + 1)
			)
				throw new Error('Invalid Pal revision.')
			const home = resolveNamzuHome()
			const active = await existingCliPalRuntime()
			const currentPal = palAtWorkspace(cwd, home)
			if (currentPal && currentPal.id !== id)
				throw new Error('This Pal does not own the current workspace.')
			if (active && (active.busy(id) || active.computer(id)))
				throw new Error('Stop this Pal’s active work and computer before deleting it.')
			deletePal(id, expectedRevision, home)
			return { id, deleted: true as const }
		},
		'namzu/pals/computer/status': (params: Record<string, unknown>) =>
			cliPalComputerStatus(ownedPal(params)),
		'namzu/pals/computer/start': (params: Record<string, unknown>) =>
			startCliPalComputer(ownedPal(params)),
		'namzu/pals/computer/stop': (params: Record<string, unknown>) =>
			stopCliPalComputer(ownedPal(params)),
		'namzu/pals/computer/screen': (params: Record<string, unknown>) =>
			cliPalScreen(
				ownedPal(params),
				params.generation === undefined ? undefined : text(params, 'generation', 16),
			),
		'namzu/pals/computer/stream': (params: Record<string, unknown>) =>
			cliPalScreenStream(ownedPal(params), text(params, 'generation', 16)),
		'namzu/pals/computer/take_over': (params: Record<string, unknown>) =>
			takeOverCliPalComputer(ownedPal(params), text(params, 'generation', 16)),
		'namzu/pals/computer/return_control': (params: Record<string, unknown>) =>
			returnCliPalComputerControl(ownedPal(params), text(params, 'generation', 16)),
		'namzu/pals/computer/input': (params: Record<string, unknown>) =>
			executeCliPalComputerInput(
				ownedPal(params),
				text(params, 'generation', 16),
				params.input as PalComputerInput,
			),
		...(palInboxStart
			? {
					'namzu/pals/inbox/status': async (params: Record<string, unknown>) =>
						palInboxStart.status(ownedPal(params)),
					'namzu/pals/inbox/start': async (params: Record<string, unknown>) =>
						palInboxStart.start(ownedPal(params), text(params, 'clickId', 80)),
				}
			: {}),
		'namzu/pals/conversations/claim': async (params: Record<string, unknown>) => {
			if (!isTrusted(cwd)) throw new Error('This Pal workspace is not trusted.')
			return claimPalConversation(cwd, text(params, 'palId'), session(params))
		},
		'namzu/pals/conversations/list': (params: Record<string, unknown>) =>
			listPalConversations(cwd, text(params, 'palId')),
		'namzu/project/trust': (params: Record<string, unknown>) => {
			if (params.confirmed !== true || text(params, 'cwd', 32768) !== cwd)
				throw new Error('Folder confirmation does not match this project.')
			try {
				trustDir(cwd)
			} catch (error) {
				// The way out Desktop offers: the list is started anew from Settings, keeping the old one.
				if (error instanceof StateFileUnreadableError)
					throw error.withRemedy(DESKTOP_NEW_TRUST_LIST)
				throw error
			}
			return { cwd, trusted: true }
		},
		'namzu/project/untrust': (params: Record<string, unknown>) => {
			if (params.confirmed !== true || text(params, 'cwd', 32768) !== cwd)
				throw new Error('Folder confirmation does not match this project.')
			const result = untrustDir(cwd)
			return { cwd, ...result, trusted: isTrusted(cwd) }
		},
		'namzu/conversations/list': (params: Record<string, unknown> = {}) =>
			withState(async (state) => {
				const currentPal = pal()
				if (currentPal) return listPalConversations(cwd, currentPal.id)
				const afterMs = archiveAfterMs(readArchiveInactive())
				// The sweep looks past the 100 shown rows: the longest idle are the oldest.
				const pool = await listRecent(state, afterMs === undefined ? 100 : IDLE_SWEEP_POOL)
				const archived = await archiveIdleConversations({
					candidates: pool,
					afterMs,
					now: Date.now(),
					archive: archiveConversationById,
					refused: refusedIdleArchives,
					protect: new Set(Array.isArray(params?.protect) ? params.protect : []),
				})
				const kept = archived.length === 0 ? pool : pool.filter((row) => !archived.includes(row.id))
				const rows = await conversationRows(state, kept.slice(0, 100))
				// The app may still hold a row it drew earlier for a conversation just archived: naming it
				// lets the app drop that row the way it drops one the person archived. Only an app that asks
				// for these names gets them; an older one would draw each as an empty row.
				const missingDrafts: { id: string; archivedDraftMissing: true }[] = []
				// The bounded archive listing cannot prove deletion. Check the journal itself in
				// this project's storage and preserve drafts whenever absence is uncertain.
				if (Array.isArray(params?.archivedDraftIds)) {
					for (const id of new Set(params.archivedDraftIds.slice(0, 16_384))) {
						if (typeof id !== 'string' || !isEntityId(id, 'session')) continue
						try {
							await lstat(state.paths.sessionLog({ sessionId: asSessionId(id) }))
						} catch (error) {
							if ((error as NodeJS.ErrnoException).code === 'ENOENT')
								missingDrafts.push({ id, archivedDraftMissing: true })
						}
					}
				}
				return [
					...rows,
					...(params?.idleArchivedRows === true
						? archived.map((id) => ({ id, idleArchived: true as const }))
						: []),
					...missingDrafts,
				]
			}),
		/** Search titles and indexed evidence. Queries and excerpts never enter logs. */
		'namzu/conversations/search': async (params: Record<string, unknown> = {}) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).some((key) => !['query', 'limit', 'offset', 'archived'].includes(key))
			)
				throw new Error('Invalid conversation search request.')
			const query = text(params, 'query', SEARCH_QUERY_MAX).trim()
			const limit = params.limit === undefined ? 20 : params.limit
			if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50)
				throw new Error('A search returns between 1 and 50 conversations.')
			const offset = pageOffset(params)
			const archived = params.archived === undefined ? false : params.archived
			if (archived !== true && archived !== false && archived !== 'both')
				throw new Error('Invalid archive filter.')
			if (query.length < SEARCH_QUERY_MIN) return { hits: [] }
			return withState(async (state) => {
				if (pal()) return { hits: [] }
				const rows = await state.index.listSessions({ slug: state.slug, rootsOnly: true })
				rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
				const titleIncludes = (value: string | undefined) =>
					value?.replace(/\s+/g, ' ').toLowerCase().includes(query.toLowerCase())
				const hits: { sessionId: string; excerpt: string; archived: boolean }[] = []
				let skipped = 0
				for (const row of rows) {
					if (
						row.projectId !== state.projectId ||
						(archived !== 'both' && row.archived !== archived)
					)
						continue
					const [hit] = await state.index.searchEvidence({
						sessionId: row.id,
						query,
						caseSensitive: false,
						limit: 1,
					})
					let title: string | undefined
					if (!hit) {
						const preview =
							!row.title || row.title === 'Conversation'
								? (await state.index.listTurns(row.id)).find((turn) => turn.userPreview)
										?.userPreview
								: undefined
						if (!titleIncludes(row.title) && !titleIncludes(preview)) continue
						const journal = await readConversationRecords(state, row.id, 'tolerant').catch(
							() => null,
						)
						if (journal) {
							const candidate = displayTitleOf(journal)
							if (titleIncludes(candidate)) title = candidate
						}
						if (!title) continue
					}
					const facts = await readConversationFacts(state, row.id, 'tolerant').catch(() => null)
					if (
						!facts ||
						facts.started.projectId !== state.projectId ||
						(facts.started.tenantId !== undefined && facts.started.tenantId !== state.tenantId) ||
						(archived !== 'both' && facts.archived !== archived)
					)
						continue
					if (skipped < offset) {
						skipped++
						continue
					}
					hits.push({
						sessionId: row.id,
						excerpt: hit ? searchHitExcerpt(hit, query) : (title ?? '').slice(0, 240),
						archived: facts.archived,
					})
					if (hits.length >= limit) break
				}
				return { hits }
			})
		},
		'namzu/conversations/archived': async (params: Record<string, unknown> = {}) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).some((key) => key !== 'offset' && key !== 'limit')
			)
				throw new Error('Invalid archived conversations request.')
			const offset = pageOffset(params)
			const limit = params.limit === undefined ? 100 : params.limit
			if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100)
				throw new Error('An archive page contains between 1 and 100 conversations.')
			return withState(async (state) => {
				if (pal()) return []
				return conversationRows(state, await listArchived(state, limit, offset))
			})
		},
		'namzu/conversations/delete': async (params: Record<string, unknown>) => {
			if (
				!params ||
				params.confirmed !== true ||
				Object.keys(params).some((key) => key !== 'sessionId' && key !== 'confirmed')
			)
				throw new Error('Confirm permanent conversation deletion first.')
			return withState(async (state) => {
				if (palAtWorkspace(cwd, state.root))
					throw new Error('A Pal conversation cannot be deleted here.')
				const id = asSessionId(await ownedSessionIn(params, state))
				const facts = await readConversationFacts(state, id)
				if (facts?.started.projectId !== state.projectId)
					throw new Error('This conversation does not belong to this project.')
				if (!facts.archived || facts.activeTurn)
					throw new Error('Only idle archived conversations can be deleted.')
				const assertJobsIdle = (sessionId: string) => {
					const jobs = runtime.jobs(sessionId)
					if (
						!Array.isArray(jobs) ||
						jobs.some((job) => job.status === 'running' || job.recoveryRequired)
					)
						throw new Error('Stop this conversation’s background work before deleting it.')
				}
				const remove = async () => {
					if (!isTrustedAtStateRoot(cwd, state.root))
						throw new Error('Trust this folder before deleting its conversations.')
					await deleteArchivedConversation(state, id, assertJobsIdle)
					return { sessionId: id, deleted: true as const }
				}
				const harness = runtime as Partial<CliHarnessRuntime>
				return harness.withIdleConversationForArchive
					? await harness.withIdleConversationForArchive(id, state, remove)
					: await remove()
			})
		},
		'namzu/conversations/unarchive': async (params: Record<string, unknown>) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).some((key) => key !== 'sessionId')
			)
				throw new Error('Invalid conversation restore request.')
			return withState(async (state) => {
				if (pal()) throw new Error('A Pal conversation cannot be restored here.')
				const id = asSessionId(await ownedSessionIn(params, state))
				const facts = await readConversationFacts(state, id)
				if (!facts) throw new Error('This conversation has no verified session header.')
				if (!facts.archived) throw new Error('This conversation is not archived.')
				if (!isTrusted(cwd)) throw new Error('Trust this folder before opening its conversations.')
				await unarchiveConversation(state, id)
				return (await conversationRows(state, [await readRecentConversation(state, id)]))[0]
			})
		},
		'namzu/tools/image': async (params: Record<string, unknown>) => {
			if (Object.keys(params).some((key) => !['sessionId', 'toolCallId', 'index'].includes(key)))
				throw new Error('Invalid image parameters.')
			const toolCallId = text(params, 'toolCallId')
			const { index } = params
			if (
				/[\p{Cc}]/u.test(toolCallId) ||
				typeof index !== 'number' ||
				!Number.isSafeInteger(index) ||
				index < 0
			)
				throw new Error('Invalid tool image.')
			return withReadScope(async (state) => {
				const id = asSessionId(await ownedSessionIn(params, state))
				const { records, messages } = await loadConversationSnapshot(state, id)
				const tool = records.filter(
					(record) => record.type === 'tool_completed' && record.toolUseId === toolCallId,
				)
				const completion = tool.length === 1 ? tool[0] : undefined
				const ref =
					completion?.type === 'tool_completed' && !completion.skipped
						? admitToolImageReferences(completion.attachments)?.find((ref) => ref.index === index)
						: undefined
				const results = messages.filter(
					(message) => message.role === 'tool' && message.toolCallId === toolCallId,
				)
				const result = results.length === 1 ? results[0] : undefined
				const image =
					result?.role === 'tool' && ref ? toolImageAt(result.content, index) : undefined
				if (!image || image.mediaType !== ref?.mediaType || image.size !== ref.size)
					throw new Error('This tool image is unavailable.')
				return { mediaType: image.mediaType, data: image.data }
			})
		},
		'namzu/tools/output': async (params: Record<string, unknown>) => {
			if (
				Object.keys(params).some(
					(key) => !['sessionId', 'turnId', 'toolCallId', 'byteOffset'].includes(key),
				)
			)
				throw new Error('Invalid output parameters.')
			const turnId = undoTurnId(params)
			const toolCallId = text(params, 'toolCallId')
			if (/[\p{Cc}]/u.test(toolCallId)) throw new Error('Invalid tool call.')
			const byteOffset = params.byteOffset === undefined ? 0 : params.byteOffset
			if (typeof byteOffset !== 'number' || !Number.isSafeInteger(byteOffset) || byteOffset < 0)
				throw new Error('Invalid byte offset.')
			return withReadScope(async (state) => {
				const sessionId = asSessionId(await ownedSessionIn(params, state))
				const journal = await readConversationRecords(state, sessionId, 'tolerant')
				let tool: Extract<SessionRecord, { type: 'tool_completed' }> | undefined
				for (const record of journal?.records ?? []) {
					if (
						record.type === 'tool_completed' &&
						record.turnId === turnId &&
						record.toolUseId === toolCallId &&
						record.toolName === 'bash'
					)
						tool = record
				}
				const expired = {
					text: '',
					totalBytes: 0,
					nextByteOffset: null,
					completeness: 'expired' as const,
				}
				if (!tool || tool.skipped) return expired
				const source = createSessionTextEvidenceSource({
					scope: { sessionId, turnId, tenantId: state.tenantId, projectId: state.projectId },
					logPath: conversationLogPath(state, sessionId),
					consistency: 'snapshot',
				})
				try {
					const query = { seq: tool.seq, part: 0, limit: 1 }
					let batch = await source.search(query)
					while (!batch.matches.length && batch.nextCursor) {
						// A bounded index page can end before reaching this record.
						// A refused read with no index progress cannot advance.
						if (!batch.cacheHit && batch.indexedRecords === 0) return expired
						batch = await source.search({ ...query, cursor: batch.nextCursor })
					}
					const match = batch.matches[0]
					if (!match) return expired
					let next: number | null = byteOffset
					let text = ''
					let bytes = 0
					let totalBytes = 0
					let partial =
						/truncated by the sandbox output cap|host output cap|maxBuffer length exceeded/i.test(
							tool.result,
						)
					while (next !== null && bytes < 64 * 1024) {
						const page = await source.read({ address: match.address, byteOffset: next })
						const size = Buffer.byteLength(page.text)
						if (bytes + size > 64 * 1024) break
						text += page.text
						bytes += size
						next = page.nextByteOffset
						totalBytes = page.totalBytes
						partial ||=
							page.retained === 'preview' ||
							(tool.facts?.kind === 'command' && tool.facts.background === true)
					}
					return {
						text,
						nextByteOffset: next,
						totalBytes,
						completeness: partial ? 'partial' : 'full',
					}
				} catch (error) {
					if (error instanceof SessionEvidenceOffsetError) throw error
					return expired
				}
			})
		},
		'namzu/conversations/history': async (params: Record<string, unknown>) => {
			return withReadScope(async (state) => {
				const id = await ownedSessionIn(params, state)
				const ownedPal = Boolean(palAtWorkspace(cwd, state.root))
				if (params.archived !== undefined && typeof params.archived !== 'boolean')
					throw new Error('Invalid archive flag.')
				const snapshot = await loadConversationSnapshot(state, asSessionId(id))
				const verifyArchive = params.archived !== undefined
				if (verifyArchive && (ownedPal || params.archived !== snapshot.facts.archived))
					throw new Error('This conversation’s archive status changed. Search again.')
				const messages = snapshot.messages
				const cancelled = ownedPal ? cancelledPalReplies(snapshot.records) : undefined
				const messageTime = recordedMessageTimes(snapshot.records)
				const includeForkPositions = !ownedPal && params.includeForkPositions === true
				let userOrdinal = -1
				const shown = messages.flatMap<{
					displayId?: string
					userOrdinal?: number
					messageId?: string
					role: 'user' | 'assistant'
					content: string | null
					phase?: 'commentary' | 'final_answer'
					time?: { at: number; source: 'journal' }
					stopReason?: 'cancelled'
					turnId?: string
					seq?: number
				}>((message) => {
					if (message.role === 'assistant') {
						if (!ownedPal) {
							// A tool-only assistant has no public message body or media.
							if (message.content === null && message.toolCalls?.length) return []
							const phase = storedAssistantPhase(message)
							return [
								{
									messageId: message.id,
									role: message.role,
									content: message.content,
									...(phase ? { phase } : {}),
									...(messageTime(message.id, message.role)
										? { time: messageTime(message.id, message.role) }
										: {}),
								},
							]
						}
						if (message.id && cancelled?.get(message.id) === message.content) return []
						const content = palPublicAssistantText(message)
						return content === undefined
							? []
							: [
									{
										messageId: message.id,
										role: message.role,
										content,
										...(messageTime(message.id, message.role)
											? { time: messageTime(message.id, message.role) }
											: {}),
									},
								]
					}
					if (message.role === 'user') userOrdinal += 1
					return message.role === 'user' &&
						(!message.source ||
							(message.source.type === 'runtime-context' && message.source.kind === 'steering'))
						? [
								{
									// Fork seeds have no journal message ids. Use a stable display identity
									// for their prompt actions, while keeping journal anchors separate.
									messageId: message.id,
									...(!ownedPal && !message.id
										? {
												displayId: `summary:${userOrdinal}:${createHash('sha256').update(message.content).digest('hex')}`,
											}
										: {}),
									...(includeForkPositions ? { userOrdinal } : {}),
									role: message.role,
									content: message.content,
									...(messageTime(message.id, message.role)
										? { time: messageTime(message.id, message.role) }
										: {}),
								},
							]
						: []
				})
				if (!ownedPal) {
					// Display-only: a stopped partial reply has no committed message to fold.
					const stopped = cancelledAssistantReplies(snapshot.records)
					// A turn whose message went back to the person leaves nothing behind, partial reply included.
					const withdrawn = withdrawnTurns(snapshot.records)
					for (const reply of stopped.replies) {
						if (withdrawn.has(reply.turnId)) continue
						let at = -1
						for (let index = 0; index < shown.length; index++)
							if (
								(shown[index]?.turnId ?? stopped.turnOf(shown[index]?.messageId)) === reply.turnId
							)
								at = index
						if (at < 0)
							for (let index = 0; index < shown.length; index++) {
								const seq = shown[index]?.seq ?? stopped.seqOf(shown[index]?.messageId)
								if (seq !== undefined && seq < reply.startSeq) at = index
							}
						shown.splice(at + 1, 0, {
							messageId: reply.messageId,
							role: 'assistant',
							content: reply.content,
							...(reply.phase ? { phase: reply.phase } : {}),
							...(reply.time ? { time: reply.time } : {}),
							stopReason: 'cancelled',
							turnId: reply.turnId,
							seq: reply.startSeq,
						})
					}
				}
				const retained: { messageId?: string; role: 'user' | 'assistant' }[] = []
				let remaining = 200_000
				let partial = false
				const rows: {
					userOrdinal?: number
					messageId?: string
					role: 'user' | 'assistant'
					text: string
					phase?: 'commentary' | 'final_answer'
					time?: { at: number; source: 'journal' }
					stopReason?: 'cancelled'
				}[] = []
				for (const message of shown.slice(-200).reverse()) {
					if (remaining <= 0) break
					const content = typeof message.content === 'string' ? message.content : '[Media message]'
					const value = content.slice(0, Math.min(32_000, remaining))
					partial ||= value.length < content.length
					remaining -= value.length
					retained.unshift({
						messageId: message.messageId,
						role: message.role,
					})
					rows.unshift({
						...(historyId(message.messageId ?? message.displayId)
							? { messageId: message.messageId ?? message.displayId }
							: {}),
						role: message.role as 'user' | 'assistant',
						text: value,
						...(message.userOrdinal !== undefined ? { userOrdinal: message.userOrdinal } : {}),
						...(message.phase ? { phase: message.phase } : {}),
						...(message.time ? { time: message.time } : {}),
						...(message.stopReason ? { stopReason: message.stopReason } : {}),
					})
				}
				const stored = ownedPal ? null : storedContext(snapshot.records, messages)
				const cost = stored
					? await readDesktopSavedCost(
							state.paths.sessionLog({ sessionId: asSessionId(id) }),
						).catch(() => undefined)
					: undefined
				const lastTurn = lastTurnStatus(snapshot.records)
				const started = snapshot.records.find((record) => record.type === 'session_started')
				return {
					...(verifyArchive
						? {
								conversation: {
									title: displayTitleOf(snapshot.facts),
									updatedAt: snapshot.facts.updatedAt,
									harness: savedHarness(snapshot.facts.started.harness?.engineId),
								},
							}
						: {}),
					messages: rows,
					partial: partial || rows.length < shown.length || remaining <= 0,
					...(!ownedPal ? { work: historyWork(snapshot.records, retained) } : {}),
					// Display reads from the log: no engine is started to answer them.
					...(stored ? { usage: { ...historyUsage(stored), ...cost } } : {}),
					...(lastTurn ? { lastTurn } : {}),
					...(started?.type === 'session_started' ? { environment: { cwd: started.cwd } } : {}),
				}
			})
		},
		'namzu/conversations/archive': async (params: Record<string, unknown>) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).some((key) => key !== 'sessionId')
			)
				throw new Error('Invalid conversation archive request.')
			return archiveConversationById(session(params))
		},
		'namzu/conversations/rename': async (params: Record<string, unknown>) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).some((key) => key !== 'sessionId' && key !== 'title') ||
				typeof params.title !== 'string' ||
				params.title.length > 200
			)
				throw new Error('Invalid conversation rename request.')
			const title = params.title
			return withState(async (state) => {
				const id = asSessionId(await ownedSessionIn(params, state))
				// A running reply holds the conversation's log; the name is kept and written when it ends.
				const held = runtime.holdName?.(id, title) === true
				if (!held) await setTitle(state, id, title)
				const facts = await readConversationRecords(state, id)
				if (held && title.trim() !== '') return { title: title.trim() }
				// An empty name restores the title derived from the first message.
				return { title: facts ? displayTitleOf(facts) : title.trim() }
			})
		},
		...(runtime.askSideChat
			? {
					'namzu/side-chat/ask': async (params: Record<string, unknown>) => {
						const id = session(params)
						const requestId = text(params, 'requestId', 64)
						const question = text(params, 'question', SIDE_QUESTION_MAX_CHARS)
						const turns = sideChatTurns(params.turns)
						const history = sideChatTurns(params.history)
						const key = JSON.stringify([id, requestId])
						if (sideChats.has(key)) throw new Error('This side-chat request is already running.')
						const controller = new AbortController()
						sideChats.set(key, controller)
						try {
							await withReadScope((state) => liveOwner(params, state))
							return (
								(await runtime.askSideChat?.(id, question, turns, history, controller.signal)) ??
								null
							)
						} finally {
							sideChats.delete(key)
						}
					},
					'namzu/side-chat/cancel': (params: Record<string, unknown>) => {
						const key = JSON.stringify([session(params), text(params, 'requestId', 64)])
						sideChats.get(key)?.abort()
						return null
					},
				}
			: {}),
		'namzu/conversations/fork': async (params: Record<string, unknown>) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).some(
					(key) => !['sessionId', 'userOrdinal', 'expectedText'].includes(key),
				)
			)
				throw new Error('Invalid conversation fork request.')
			const { userOrdinal, expectedText } = params
			const before = 'userOrdinal' in params || 'expectedText' in params
			if (
				before &&
				(typeof userOrdinal !== 'number' ||
					!Number.isSafeInteger(userOrdinal) ||
					userOrdinal < 0 ||
					typeof expectedText !== 'string')
			)
				throw new Error('Invalid conversation fork request.')
			return withState(async (state) => {
				const id = asSessionId(await ownedSessionIn(params, state))
				if (palAtWorkspace(cwd, state.root)) throw new Error('A Pal conversation cannot be forked.')
				const facts = await readConversationFacts(state, id)
				if (facts?.activeTurn)
					throw new Error('Wait for the current reply to finish before forking this conversation.')
				if (typeof userOrdinal === 'number') {
					const messages = await loadConversation(state, id)
					const selected = messages.filter((message) => message.role === 'user')[userOrdinal]
					if (!selected)
						throw new Error('The selected user message no longer exists in this conversation.')
					if (selected.content !== expectedText) throw new Error(FORK_PROMPT_CHANGED)
					const fork = await forkConversationBeforeUser(state, id, userOrdinal, selected)
					return { id: fork.id, title: fork.title, replied: hasReply(fork.messages) }
				}
				const fork = await forkConversation(state, id)
				return { id: fork.id, title: fork.title }
			})
		},
		'namzu/conversations/markdown': async (params: Record<string, unknown>) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).some((key) => key !== 'sessionId')
			)
				throw new Error('Invalid conversation markdown request.')
			return withState(async (state) => {
				const id = asSessionId(await ownedSessionIn(params, state))
				return capMarkdown((await conversationMarkdown(state, id)).markdown)
			})
		},
		/** What each provider in use says about its account, read again (a request at most once a minute). */
		...(limits
			? {
					[LIMITS_REFRESH_METHOD]: async (params: Record<string, unknown> = {}) => {
						if (
							!params ||
							typeof params !== 'object' ||
							Array.isArray(params) ||
							Object.keys(params).length > 0
						)
							throw new Error('Invalid usage limits request.')
						return limits.refresh()
					},
				}
			: {}),
		/** What one conversation's changes would commit, and a suggested message; reads, writes nothing. */
		[COMMIT_PREVIEW_METHOD]: async (params: Record<string, unknown> = {}) => {
			const sessionId = params?.sessionId
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				!Array.isArray(params.paths) ||
				typeof sessionId !== 'string' ||
				params.paths.length > 5000
			)
				throw new Error('Invalid commit preview request.')
			return commit.preview(cwd, params.paths, sessionId)
		},
		/** Commits the confirmed files of one conversation, never pushing. */
		[COMMIT_METHOD]: async (params: Record<string, unknown> = {}) => {
			if (!params || typeof params !== 'object' || Array.isArray(params))
				throw new Error('Invalid commit request.')
			try {
				return {
					ok: true,
					...(await commit.commit(cwd, {
						paths: Array.isArray(params.paths) ? params.paths : [],
						message: params.message,
						fingerprints: params.fingerprints,
					})),
				}
			} catch (failure) {
				// A refusal (an untrusted folder, a failing hook, no identity) is an answer with its words.
				if (failure instanceof CommitRefused) return { ok: false, reason: failure.message }
				throw failure
			}
		},
		'namzu/project/git': async (params: Record<string, unknown> = {}) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).length > 0
			)
				throw new Error('Invalid project git request.')
			// Never run git in a folder the person has not trusted: repository config can execute code.
			if (!isTrusted(cwd)) return null
			return projectGit(cwd)
		},
		/** The tool servers this project knows and where each stands; reads files, starts nothing. */
		...(pal() ? {} : mcpActions.methods),
		'namzu/mcp/servers': async (params: Record<string, unknown> = {}) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).length > 0
			)
				throw new Error('Invalid tool servers request.')
			// A folder nobody trusted reads none of its own files.
			if (!isTrusted(cwd) || pal()) return { servers: [] }
			return listAllMcpServers({
				cwd,
				live: runtime.mcpStatus?.(cwd) ?? { connected: [], failed: [] },
				plugins: pluginConfigFor(cwd),
				decorate: mcpActions.row,
			})
		},
		/** Which browser the engine would drive here, for the Connected browsers table; launches nothing. */
		'namzu/browser/status': async (params: Record<string, unknown> = {}) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).length > 0
			)
				throw new Error('Invalid browser status request.')
			if (pal()) throw new Error('Pals do not read the host settings.')
			const saved = new Map(readSettings().settings.map((item) => [item.path, item.value]))
			const choice = <T extends string>(path: string, allowed: readonly T[]): T | undefined =>
				allowed.find((item) => item === saved.get(path))
			const engine = choice('browser.engine', ['auto', 'windows', 'local'] as const)
			const headless = choice('browser.headless', ['auto', 'always', 'never'] as const)
			const { browserStatus } = await import('../browser/status.js')
			return browserStatus({
				enabled: saved.get('browser.enabled') !== false,
				...(engine ? { engine } : {}),
				...(headless ? { headless } : {}),
			})
		},
		/** Stage, install, create and remove skills for the Customize page. */
		...skillActions.methods,
		/** Scheduled jobs for the Scheduled screen: the list, one job, its history, the service. Reads only. */
		...scheduleView.methods,
		/** Pause, resume, run now and delete for the Scheduled screen, through the terminal's own lifecycle functions. */
		...scheduleActions.methods,
		/** Marketplaces and plugins for the Customize page: read, show, install, update, remove. */
		...pluginActions.methods,
		/** The skills this folder's engine finds, names and tiers only; reads files, runs nothing. */
		'namzu/skills/list': async (params: Record<string, unknown> = {}) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).length > 0
			)
				throw new Error('Invalid skills request.')
			const { listInstalledSkills } = await import('../skills/installed-list.js')
			return { skills: listInstalledSkills({ cwd, includeProject: isTrusted(cwd) && !pal() }) }
		},
		/** Every skill with what the Customize page shows of it: state, place, time, use. Reads files, runs nothing. */
		'namzu/skills/catalog': async (params: Record<string, unknown> = {}) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).length > 0
			)
				throw new Error('Invalid skills request.')
			if (pal()) throw new Error('Pals do not read the host skills.')
			return { skills: buildSkillCatalog(await catalogOptions()) }
		},
		/** The files in one skill's folder: relative paths and sizes, at most 200. */
		'namzu/skills/files': async (params: Record<string, unknown>) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Object.keys(params).some((key) => key !== 'name')
			)
				throw new Error('Invalid skill files request.')
			if (pal()) throw new Error('Pals do not read the host skills.')
			return { files: skillFiles(text(params, 'name', 200), await catalogOptions()) }
		},
		/** One text file of a skill's folder, up to 256 KiB. */
		'namzu/skills/read_file': async (params: Record<string, unknown>) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Object.keys(params).some((key) => key !== 'name' && key !== 'path')
			)
				throw new Error('Invalid skill file request.')
			if (pal()) throw new Error('Pals do not read the host skills.')
			return readSkillFile(
				text(params, 'name', 200),
				text(params, 'path', 512),
				await catalogOptions(),
			)
		},
		/** The tool servers in the user's own config file, as the Settings form edits them. */
		'namzu/mcp/user-servers': async (params: Record<string, unknown> = {}) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).some((key) => key !== 'name') ||
				(params.name !== undefined &&
					(typeof params.name !== 'string' || params.name.length === 0 || params.name.length > 64))
			)
				throw new Error('Invalid tool servers request.')
			if (pal()) throw new Error('Pals do not read the host settings.')
			return userServersAnswer(params.name as string | undefined)
		},
		/** Adds a server to the user's file, or changes the command or address of one in it. */
		'namzu/mcp/save-user-server': async (params: Record<string, unknown>) => {
			if (pal()) throw new Error('Pals do not change the host settings.')
			if (
				!params ||
				typeof params !== 'object' ||
				Object.keys(params).some(
					(key) => !['mode', 'name', 'command', 'args', 'url', 'headers', 'dryRun'].includes(key),
				)
			)
				throw new Error('Saving a tool server names only the server and what it runs or reaches.')
			if (params.mode !== 'add' && params.mode !== 'edit')
				throw new Error('Choose to add or to edit a tool server.')
			const args = params.args
			if (
				args !== undefined &&
				(!Array.isArray(args) || args.length > 200 || args.some((arg) => typeof arg !== 'string'))
			)
				throw new Error('The arguments are a list of words.')
			if (params.dryRun !== undefined && typeof params.dryRun !== 'boolean')
				throw new Error('dryRun is true or false.')
			const headers = params.headers
			if (
				headers !== undefined &&
				(typeof headers !== 'object' ||
					headers === null ||
					Array.isArray(headers) ||
					Object.keys(headers).length > 20 ||
					Object.values(headers).some((value) => typeof value !== 'string' || value.length > 200))
			)
				throw new Error('Headers are names with a value written as an environment reference.')
			const input = {
				...(typeof params.command === 'string' ? { command: params.command } : {}),
				...(args ? { args: args as string[] } : {}),
				...(typeof params.url === 'string' ? { url: params.url } : {}),
				...(headers ? { headers: headers as Record<string, string> } : {}),
			}
			const name = text(params, 'name', 64)
			// A dry run says whether the change would be taken, and writes nothing.
			if (params.dryRun === true) checkUserMcpServerSave(params.mode, name, input)
			else saveUserMcpServer(params.mode, name, input)
			return userServersAnswer()
		},
		'namzu/mcp/remove-user-server': async (params: Record<string, unknown>) => {
			if (pal()) throw new Error('Pals do not change the host settings.')
			if (
				!params ||
				typeof params !== 'object' ||
				Object.keys(params).some((key) => key !== 'name')
			)
				throw new Error('Removing a tool server names only the server.')
			removeUserMcpServer(text(params, 'name', 64))
			return userServersAnswer()
		},
		/**
		 * What runs by itself in this folder: every hook from the config files, plugins, skills and
		 * agent files, with its state and where it came from. Reads files only. A folder nobody
		 * trusted is described too, as what would start once it is trusted: nothing of it is executed
		 * or imported, and no plugin module is loaded.
		 */
		'namzu/hooks/list': async (params: Record<string, unknown> = {}) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).length > 0
			)
				throw new Error('Invalid hooks request.')
			const { describeFolderHooks } = await import('../config/hooks-report.js')
			return describeFolderHooks({ cwd, trusted: isTrusted(cwd) })
		},
		/** Approves servers `.mcp.json` declared, as they were listed, the way `namzu mcp approve` does. */
		'namzu/mcp/approve': async (params: Record<string, unknown>) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Object.keys(params).some((key) => key !== 'servers')
			)
				throw new Error('Approving tool servers names only the servers.')
			if (!isTrusted(cwd) || pal()) throw new Error('Trust this folder first.')
			const shown = params.servers
			if (!Array.isArray(shown) || shown.length === 0 || shown.length > 64)
				throw new Error('Choose the tool servers to approve.')
			const checked = shown.map((item) => {
				const row = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
				return { name: text(row, 'name', 64), fingerprint: text(row, 'fingerprint', 128) }
			})
			const approved = await approveListedAnyMcpServers({
				cwd,
				plugins: pluginConfigFor(cwd),
				shown: checked,
			})
			// A plugin server just approved starts in the conversations that are open now.
			runtime.syncPluginServers?.(cwd)
			return { approved }
		},
		'namzu/project/pr': async (params: Record<string, unknown> = {}) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).length > 0
			)
				throw new Error('Invalid project pull request request.')
			// gh runs git, and repository config can execute code in a folder nobody trusted.
			if (!isTrusted(cwd)) return { pr: null }
			return { pr: await projectPr(cwd) }
		},
		'namzu/project/changes': async (params: Record<string, unknown> = {}) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).length > 0
			)
				throw new Error('Invalid project changes request.')
			// Same rule as project/git: repository config can execute code in an untrusted folder.
			if (!isTrusted(cwd)) return null
			return projectChanges.changes(cwd)
		},
		'namzu/project/diff': async (params: Record<string, unknown>) => {
			if (
				!params ||
				typeof params !== 'object' ||
				Array.isArray(params) ||
				Object.keys(params).some((key) => key !== 'path') ||
				typeof params.path !== 'string'
			)
				throw new Error('Invalid project diff request.')
			if (!isTrusted(cwd)) throw new Error('Trust this folder before reading its changes.')
			return projectChanges.diff(cwd, params.path)
		},
		'namzu/tasks/list': async (params: Record<string, unknown>) => {
			return withReadScope(async (state) => {
				const id = asSessionId(await ownedSessionIn(params, state))
				const store = new DiskTaskStore({
					paths: state.paths,
					session: { sessionId: id },
					tenantId: state.tenantId,
				})
				let records: Awaited<ReturnType<DiskTaskStore['listStrict']>>
				try {
					records = await store.listStrict({ sessionId: id })
				} catch {
					throw new Error('Task list unavailable; its records could not be read completely.')
				}
				const tasks = records
					.filter((task) => task.sessionId === id && task.tenantId === state.tenantId)
					.map((task) => ({
						taskId: task.id,
						subject: task.subject,
						status: task.status,
						blockedBy: [...task.blockedBy],
						...(task.owner === undefined ? {} : { owner: task.owner }),
						...(task.activeForm ? { activeForm: task.activeForm } : {}),
					}))
				return { tasks }
			})
		},
		'namzu/providers/status': async (params: Record<string, unknown>) => {
			const id = params.sessionId === undefined ? undefined : await ownedReadSession(params)
			const raw = await runtime.providerStatus(id)
			// A Pal keeps its own model: Auto is never offered inside one.
			const { auto: _auto, ...withoutAuto } = (raw ?? {}) as Record<string, unknown>
			const status = pal() ? withoutAuto : raw
			const model = id ? undefined : pal()?.model
			if (!model) return status
			return {
				...(status as Record<string, unknown>),
				selected: {
					id: model.provider,
					model: model.model,
				},
			}
		},
		'namzu/providers/models': (params: Record<string, unknown>) => {
			const provider = text(params, 'provider')
			if (params.sessionId === undefined) return runtime.models(provider)
			session(params)
			return ownedReadSession(params).then((id) => runtime.models(provider, id))
		},
		'namzu/providers/settings': async (params: Record<string, unknown>) =>
			runtime.modelSettings(
				text(params, 'provider'),
				text(params, 'model'),
				params.sessionId === undefined ? undefined : await ownedReadSession(params),
			),
		'namzu/plugins/list': async (params: Record<string, unknown>) => {
			const id = params.sessionId === undefined ? undefined : await ownedReadSession(params)
			if (pal())
				return {
					plugins: [],
					live: false,
					canChange: false,
					notice: 'Host plugins are not inherited by Pals.',
				}
			return pluginActions.enrichList(
				await pluginActions.withInstalled(await runtime.plugins(cwd, id)),
			)
		},
		'namzu/plugins/set_enabled': async (params: Record<string, unknown>) => {
			if (!isTrusted(cwd)) throw new Error('Trust this folder first.')
			if (typeof params.enabled !== 'boolean') throw new Error('Invalid plugin choice.')
			return runtime.setPluginEnabled(
				await ownedSession(params),
				text(params, 'name'),
				params.enabled,
				cwd,
			)
		},
		'namzu/providers/select': async (params: Record<string, unknown>) => {
			if (!isTrusted(cwd)) throw new Error('Trust this folder first.')
			await runtime.selectProvider(
				await ownedSession(params),
				text(params, 'provider'),
				params.model === undefined ? undefined : text(params, 'model'),
			)
			return { selected: true }
		},
		'namzu/providers/select_auto': async (params: Record<string, unknown>) => {
			if (!isTrusted(cwd)) throw new Error('Trust this folder first.')
			if (!runtime.selectAuto) throw new Error('Auto is not available here.')
			await runtime.selectAuto(await ownedSession(params))
			return { selected: true }
		},
		...(pal()
			? {}
			: {
					...createProviderSignInMethods(),
					...createCustomEndpointMethods(() => runtime.refreshProviders()),
				}),
		'namzu/providers/connections': () => runtime.providerConnections(),
		'namzu/providers/save_key': async (params: Record<string, unknown>) => {
			if (Object.keys(params).some((key) => !['provider', 'apiKey'].includes(key)))
				throw new Error('Saving a key accepts only the provider and the key.')
			return runtime.saveProviderKey(text(params, 'provider'), text(params, 'apiKey', 4096))
		},
		'namzu/config/get': () => {
			if (pal()) throw new Error('Pals do not read the host settings.')
			return readSettings()
		},
		'namzu/config/set': (params: Record<string, unknown>) => {
			if (pal()) throw new Error('Pals do not change the host settings.')
			if (Object.keys(params).some((key) => !['path', 'value', 'dryRun'].includes(key)))
				throw new Error('A setting change names only the setting and its value.')
			if (params.dryRun !== undefined && typeof params.dryRun !== 'boolean')
				throw new Error('dryRun is true or false.')
			if (params.dryRun === true) {
				checkSetting({ path: text(params, 'path'), value: params.value })
				return readSettings()
			}
			writeSetting({ path: text(params, 'path'), value: params.value })
			return readSettings()
		},
		'namzu/providers/refresh': () => runtime.refreshProviders(),
		'namzu/providers/remove_key': async (params: Record<string, unknown>) =>
			runtime.removeProviderKey(text(params, 'provider')),
		'namzu/providers/test': async (params: Record<string, unknown>) =>
			runtime.testProvider(text(params, 'provider')),
		/** Where this conversation's context window goes; null until the engine has reported one. */
		'namzu/session/context': async (params: Record<string, unknown>) => {
			const request = readContextRequest(params)
			const id = await ownedReadSession({ sessionId: request.sessionId })
			const live = runtime.contextUsage ? await runtime.contextUsage(id, request.detail) : null
			if (live || pal()) return live
			// No engine holds this conversation (it was reopened, not resumed): the log's last
			// count answers, read without starting one.
			return withReadScope(async (state) => {
				try {
					const snapshot = await loadConversationSnapshot(state, asSessionId(id))
					return await storedContextReport({
						sessionId: id,
						detail: request.detail,
						records: snapshot.records,
						messages: snapshot.messages,
					})
				} catch {
					return null
				}
			})
		},
		/**
		 * The mode of the conversation's running turn, changed now: the next call it makes is
		 * decided under the new mode. A mode the settings close is refused with its reason.
		 */
		...(runtime.setPermissionMode
			? {
					'namzu/session/set-permission-mode': async (params: Record<string, unknown>) => {
						if (Object.keys(params).some((key) => !['sessionId', 'mode'].includes(key)))
							throw new Error('Setting the mode accepts only sessionId and mode.')
						const mode = text(params, 'mode')
						if (!isPermissionMode(mode)) throw new Error('Invalid permission mode.')
						return (runtime.setPermissionMode as NonNullable<CliAcpRuntime['setPermissionMode']>)(
							await ownedSession(params),
							mode,
						)
					},
				}
			: {}),
		/** The person's answer to a question the agent asked; see `acp-desktop-question.ts`. */
		...(runtime.answerQuestion
			? {
					[ANSWER_QUESTION_METHOD]: async (params: Record<string, unknown>) => {
						if (
							Object.keys(params).some((key) => !['sessionId', 'requestId', 'answer'].includes(key))
						)
							throw new Error('Answering a question accepts only sessionId, requestId and answer.')
						const sessionId = await ownedSession(params)
						const result = await runtime.answerQuestion?.(
							sessionId,
							text(params, 'requestId'),
							params.answer,
						)
						return { answered: true, ...result }
					},
				}
			: {}),
		/** The person took a browser's click-and-type yes back; the engine asks again. */
		...(runtime.revokeBrowserGrant
			? {
					'namzu/session/revoke-browser': async (params: Record<string, unknown>) => {
						if (Object.keys(params).some((key) => !['sessionId', 'app'].includes(key)))
							throw new Error('Revoking a browser accepts only sessionId and app.')
						const app = text(params, 'app')
						if (app.length > 120) throw new Error('Invalid application.')
						return {
							revoked: (
								runtime.revokeBrowserGrant as NonNullable<CliAcpRuntime['revokeBrowserGrant']>
							)(await ownedSession(params), app),
						}
					},
				}
			: {}),
		'namzu/agents/list': (params: Record<string, unknown>) =>
			withAgents(params, 'list', async (id, history) => {
				const saved = await history.list()
				const live = runtime.liveAgents?.(id) ?? []
				return {
					...saved,
					live: live.flatMap((child) =>
						child.sessionId || child.toolUseId
							? [
									{
										sessionId: child.sessionId,
										toolUseId: child.toolUseId,
										status: child.status,
										running: child.completedAt === undefined,
										activity: child.latestActivity?.slice(0, 240),
									},
								]
							: [],
					),
					agents: saved.agents.map((child) => ({
						...child,
						status: live.find((row) => row.sessionId === child.sessionId)?.status ?? child.status,
					})),
				}
			}),
		'namzu/agents/read': (params: Record<string, unknown>) =>
			withAgents(params, 'read', async (id, history) => {
				const child = asSessionId(text(params, 'childSessionId'))
				const { messages, records } = await history.transcript(child)
				const messageTime = recordedMessageTimes(records)
				const display = messages.flatMap((message) => {
					if (
						(message.role !== 'assistant' &&
							(message.role !== 'user' ||
								(message.source &&
									(message.source.type !== 'runtime-context' ||
										message.source.kind !== 'steering')))) ||
						(message.role === 'assistant' && message.content === null && message.toolCalls?.length)
					)
						return []
					const phase = message.role === 'assistant' ? storedAssistantPhase(message) : undefined
					const time = messageTime(message.id, message.role)
					return [
						{
							role: message.role,
							text:
								typeof message.content === 'string'
									? message.content.slice(0, 4_000)
									: '[Media message]',
							messageId: message.id,
							...(phase ? { phase } : {}),
							...(time ? { time } : {}),
						},
					]
				})
				const start = (params.cursor as number | undefined) ?? 0
				const rows = display.slice(start, start + 50)
				const end = start + rows.length
				const live = runtime.liveAgents?.(id)?.find((row) => row.sessionId === child)
				return {
					messages: rows,
					work: historyWork(records, rows),
					running: live !== undefined && live.completedAt === undefined,
					...(end < display.length ? { nextCursor: end } : {}),
				}
			}),
		'namzu/agents/stop': (params: Record<string, unknown>) =>
			withAgents(params, 'stop', async (id) => ({
				stopped: runtime.stopAgent?.(id, text(params, 'childSessionId')) ?? false,
			})),
		'namzu/jobs/list': async (params: Record<string, unknown>) =>
			runtime.jobs(await ownedReadSession(params)),
		'namzu/jobs/read': async (params: Record<string, unknown>) =>
			runtime.readJob(await ownedReadSession(params), text(params, 'jobId')),
		'namzu/jobs/stop': async (params: Record<string, unknown>) =>
			runtime.stopJob(await ownedSession(params), text(params, 'jobId')),
	}
}
