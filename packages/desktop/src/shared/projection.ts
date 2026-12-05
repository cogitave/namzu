import type { AcpSessionUpdate, AcpTask, ToolCallView } from '@namzu/sdk'
import { splitAttachmentWrapper } from './attachment-wrapper.js'
import {
	type ComputerAppsView,
	type ComputerBackendView,
	type ComputerFrameView,
	keepFrames,
} from './computer-protocol.js'
import type { TurnOutcomeSummary } from './outcome-protocol.js'
import type {
	ChatMessage,
	DesktopEvent,
	DesktopTurnHandoff,
	DesktopTurnRetry,
	DesktopTurnUndo,
	PermissionView,
	QueuedMessageView,
	TurnLedgerView,
} from './protocol.js'

type TranscriptTime = NonNullable<ChatMessage['time']>

export type TimelineEntry =
	| { kind: 'message'; index: number; turn: number }
	| { kind: 'tool'; id: string; turn: number }
	| { kind: 'reasoning'; id: string; turn: number }
export interface ReasoningSegment {
	text: string
	status: 'pending' | 'completed'
	turn: number
	messageId?: string
	blockId?: string
	startedTime?: TranscriptTime
	endedTime?: TranscriptTime
}
export interface TurnState {
	/** Host admission/settlement timestamps, unavailable for cold text history. */
	startedAt?: number
	endedAt?: number
	/** Durable journal boundaries stay distinct from the host's observed clock. */
	startedTime?: TranscriptTime
	endedTime?: TranscriptTime
	/** Durable runtime duration, distinct from Desktop host admission/settlement clocks. */
	recordedDurationMs?: number
	turnId?: string
	stopReason?: string
	reason?: string
	result?: string
	/** What the turn changed and what checked it, as the kernel recorded it; absent until it says. */
	outcome?: TurnOutcomeSummary
	/** Time the turn spent waiting for the person to answer, so a running clock can leave it out. */
	waitedMs?: number
	/** When the turn began waiting for an answer; present only while it waits. */
	waitingSince?: number
	/** When the last wait ended, so a step that began before it counts only from here. */
	resumedAt?: number
}
/**
 * A finished edit reports a sentence for the model; the change itself is what the call carried.
 * Once the tool says it edited the file, the call's before and after are its receipt, so the
 * Changes panel and the reply's change card count it the way they count a written file.
 */
function withEditDiff(tool: ProjectedToolCall, callView?: ToolCallView): ProjectedToolCall {
	if (
		tool.status !== 'completed' ||
		tool.facts?.kind !== 'edit' ||
		tool.view.kind === 'diff' ||
		callView?.kind !== 'diff'
	)
		return tool
	const path = callView.path ?? tool.facts.path
	return { ...tool, view: { ...callView, ...(path ? { path } : {}) } }
}

export type ProjectedToolCall = Extract<AcpSessionUpdate, { kind: 'tool_call' }> & {
	outputClipped?: true
	/** First admitted call presentation, distinct from the current result view. */
	readonly callView?: ToolCallView
	/** Display-only historical outcome absent from ACP's live three-state union. */
	readonly historicalStatus?: 'skipped'
	/** A saved action whose view was never journaled: named from its tool, nothing to open. */
	readonly detailUnavailable?: true
	readonly startedTime?: TranscriptTime
	readonly endedTime?: TranscriptTime
}
export interface ThreadState {
	revision: number
	turnLedger?: TurnLedgerView
	/** Agent-maintained planning records; completion is not a verification receipt. */
	tasks: AcpTask[]
	tasksNotice?: string
	messages: ChatMessage[]
	/** Admission order, independent of clocks and subsequent tool progress. */
	timeline: TimelineEntry[]
	turn: number
	turns: Record<number, TurnState>
	running: boolean
	/**
	 * How full the conversation is, as the engine last said. Absent until it says; a field it did not
	 * report stays absent, and the context ring draws only from what is here.
	 */
	usage?: ThreadUsage
	/** A compaction pass in flight, or one that just finished; cleared by the next thing the turn does. */
	compaction?: { state: 'running' } | { state: 'done'; tokensBefore?: number; tokensAfter?: number }
	liveInputSupported: boolean
	queued: string[]
	queuedItems: QueuedMessageView[]
	/** Accepted current-turn input remains distinct from a started next-turn prompt. */
	liveInputs: {
		id: string
		prompt: string
		status: 'pending' | 'delivered' | 'unknown'
		/** Keep a delayed delivery confirmation at its original submission position. */
		timelineIndex: number
		time?: TranscriptTime
	}[]
	error?: string
	retryLastTurnUnavailable?: string
	retry?: DesktopTurnRetry
	retryNotice?: string
	/** A new message may close this provider-stopped turn and go on; see `DesktopRetryStatus.closable`. */
	retryClosable?: true
	/** The repeat is a new request; one earlier request's usage stays unknown. */
	retryUnknownUsage?: number
	/** A tool paused the turn for the person (a sign-in, a check); the card offers Continue and Stop. */
	handoff?: DesktopTurnHandoff
	/** What the engine is waiting on between steps, and since when. */
	activity?: { phase: Extract<DesktopEvent, { kind: 'activity' }>['phase']; at: number }
	/**
	 * The provider asked to be tried again later. Held only until the next thing happens in the
	 * turn, so a wait that is over never lingers on screen.
	 */
	providerWait?: ProviderWait
	/** Per journal turn id; only ever written from the CLI's undo-status. */
	undo?: Record<string, DesktopTurnUndo>
	tools: Record<string, ProjectedToolCall>
	activeToolIds: string[]
	permissions: PermissionView[]
	/**
	 * Requests already answered or withdrawn, newest last and short. A card whose settlement was
	 * seen before the card itself is never drawn afterwards.
	 */
	settledPermissions?: string[]
	/** A turn's outcome notice that came before the turn was known; placed when the turn shows up. */
	unplacedOutcomes?: Record<string, TurnOutcomeSummary>
	/**
	 * Versioned events that arrived ahead of one this thread has not seen yet. They wait here, in
	 * order, until the missing one comes or a snapshot read passes it; see `applyOrdered`.
	 */
	held?: DesktopEvent[]
	/**
	 * The highest revision that was not kept because `held` was full. The thread is behind main until
	 * a snapshot or an applied event reaches that number, whatever `held` holds in the meantime.
	 */
	overflowUpTo?: number
	/** What the model saw after its newest computer actions (small, the newest few), by call. */
	computerFrames?: ComputerFrameView[]
	computerBackend?: ComputerBackendView
	/** The applications this conversation has allowed and the ones it has used. */
	computerApps?: ComputerAppsView
	/** Calls that were still waiting for an answer when the turn ended: they never ran. */
	unanswered?: { turn: number; calls: { id: string; name: string }[] }
	reasoning: Record<string, ReasoningSegment>
	activeReasoningId?: string
	responding: boolean
	partial?: boolean
	/** Some saved action details were absent or exceeded their display bounds. */
	historyWorkPartial?: boolean
	stopReason?: string
	reason?: string
	result?: string
}
export interface ThreadUsage {
	contextTokens?: number
	contextWindowTokens?: number
	measuredBy?: 'provider' | 'estimate'
	/** A shortening rewrote the history after this count, so the figure is older than the history. */
	sizeOutOfDate?: boolean
	/** Cost so far in US dollars, only when every token was priced. */
	cost?: number
	costDescription?: string
}
export interface ProviderWait {
	/** When the host saw the failed attempt; the wait ends `delayMs` after it. */
	at: number
	delayMs: number
	/** The attempt that just failed, 1-based. */
	attempt: number
	maxRetries: number
	/** The provider is rate limiting (HTTP 429) rather than failing. */
	throttled: boolean
}
export const emptyThread = (): ThreadState => ({
	revision: 0,
	tasks: [],
	messages: [],
	timeline: [],
	turn: 0,
	turns: {},
	running: false,
	liveInputSupported: false,
	queued: [],
	queuedItems: [],
	liveInputs: [],
	tools: {},
	activeToolIds: [],
	permissions: [],
	reasoning: {},
	responding: false,
})
/** Durable text history provides no reasoning, tool receipts or host duration. */
export function restoreMessages(thread: ThreadState, input: ChatMessage[]): ThreadState {
	// A user message carries the model-facing attachment wrapper; show chips, not file text.
	const messages = input.map((message, index): ChatMessage => {
		if (message.role !== 'user' || message.attachments?.length) return message
		const split = splitAttachmentWrapper(message.text, `history-${index}`)
		return split.attachments.length
			? { ...message, text: split.text, attachments: split.attachments }
			: message
	})
	let turn = 0
	const timeline = messages.map((message, index): TimelineEntry => {
		if (message.role === 'user') turn += 1
		return { kind: 'message', index, turn }
	})
	return {
		...thread,
		messages,
		liveInputs: [],
		timeline,
		turn,
		liveInputSupported: false,
		turns: {},
		tools: {},
		activity: undefined,
		activeToolIds: [],
		reasoning: {},
		activeReasoningId: undefined,
		responding: false,
		stopReason: undefined,
		reason: undefined,
		result: undefined,
		retry: undefined,
		retryNotice: undefined,
		retryClosable: undefined,
		retryUnknownUsage: undefined,
		handoff: undefined,
		undo: undefined,
		historyWorkPartial: undefined,
	}
}
/** Explicit waiting and real tools take precedence over model streaming. */
export function threadPhase(
	thread: ThreadState,
): 'idle' | 'waiting' | 'tools' | 'thinking' | 'responding' | 'working' {
	if (!thread.running || thread.stopReason !== undefined) return 'idle'
	if (thread.permissions.length) return 'waiting'
	if (thread.activeToolIds.some((id) => thread.tools[id]?.status === 'pending')) return 'tools'
	const reasoning = thread.activeReasoningId
		? thread.reasoning[thread.activeReasoningId]
		: undefined
	if (reasoning?.turn === thread.turn && reasoning.status === 'pending') return 'thinking'
	return thread.responding ? 'responding' : 'working'
}
function timestamp(at: number | undefined): number | undefined {
	return at !== undefined && Number.isFinite(at) && at >= 0 ? at : undefined
}
function observedTime(at: number | undefined): TranscriptTime | undefined {
	const valid = timestamp(at)
	return valid === undefined ? undefined : { at: valid, source: 'host' }
}
function updateTurn(thread: ThreadState, update: AcpSessionUpdate): number {
	if (!('turnId' in update) || !update.turnId) return thread.turn
	for (const [turn, state] of Object.entries(thread.turns))
		if (state.turnId === update.turnId) return Number(turn)
	return thread.turn
}
function messageIndices(thread: ThreadState, turn: number, messageId?: string): number[] {
	return thread.timeline.flatMap((entry) =>
		entry.kind === 'message' &&
		entry.turn === turn &&
		thread.messages[entry.index]?.role === 'assistant' &&
		(messageId === undefined || thread.messages[entry.index]?.messageId === messageId)
			? [entry.index]
			: [],
	)
}
/**
 * A turn whose message went back to the message box is no longer a sent message: nothing of it
 * stays, as in the history a reload reads, where the runtime leaves a withdrawn turn out.
 */
function withdrawTurn(thread: ThreadState, turn: number): ThreadState {
	const dropped = thread.timeline.filter((entry) => entry.turn === turn)
	const droppedMessages = new Set(
		dropped.flatMap((entry) => (entry.kind === 'message' ? [entry.index] : [])),
	)
	const droppedIds = new Set(
		dropped.flatMap((entry) => (entry.kind === 'message' ? [] : [entry.id])),
	)
	const messages = thread.messages.filter((_, index) => !droppedMessages.has(index))
	const moved = (index: number) => {
		let before = 0
		for (const gone of droppedMessages) if (gone < index) before++
		return index - before
	}
	const timeline = thread.timeline
		.filter((entry) => entry.turn !== turn)
		.map(
			(entry): TimelineEntry =>
				entry.kind === 'message' ? { ...entry, index: moved(entry.index) } : entry,
		)
	const { [turn]: _gone, ...turns } = thread.turns
	const tools = Object.fromEntries(
		Object.entries(thread.tools).filter(([id]) => !droppedIds.has(id)),
	)
	const reasoning = Object.fromEntries(
		Object.entries(thread.reasoning).filter(([id]) => !droppedIds.has(id)),
	)
	const { unanswered } = thread
	return {
		...thread,
		messages,
		timeline,
		turns,
		// The next message takes this turn's number again, as a reload numbers them.
		turn: turn === thread.turn ? turn - 1 : thread.turn,
		tools,
		reasoning,
		activeToolIds: thread.activeToolIds.filter((id) => !droppedIds.has(id)),
		activeReasoningId:
			thread.activeReasoningId && droppedIds.has(thread.activeReasoningId)
				? undefined
				: thread.activeReasoningId,
		unanswered: unanswered?.turn === turn ? undefined : unanswered,
		permissions: [],
		liveInputs: [],
		error: undefined,
		stopReason: undefined,
		reason: undefined,
		result: undefined,
		retry: undefined,
		retryNotice: undefined,
		retryClosable: undefined,
		retryUnknownUsage: undefined,
		handoff: undefined,
		running: false,
	}
}
function appendMessage(thread: ThreadState, turn: number, message: ChatMessage): ThreadState {
	return {
		...thread,
		messages: [...thread.messages, message],
		timeline: [...thread.timeline, { kind: 'message', index: thread.messages.length, turn }],
	}
}
function replaceMessage(thread: ThreadState, index: number, message: ChatMessage): ThreadState {
	const messages = [...thread.messages]
	messages[index] = {
		...message,
		...(thread.messages[index]?.time ? { time: thread.messages[index].time } : {}),
	}
	return { ...thread, messages }
}
/** Remove superseded public rows and remap indexes without moving other activity. */
function removeMessages(thread: ThreadState, removed: number[]): ThreadState {
	if (!removed.length) return thread
	const remove = new Set(removed)
	const indices = new Map<number, number>()
	const messages = thread.messages.filter((_message, index) => {
		if (remove.has(index)) return false
		indices.set(index, indices.size)
		return true
	})
	const timeline = thread.timeline.flatMap((entry): TimelineEntry[] => {
		if (entry.kind !== 'message') return [entry]
		const index = indices.get(entry.index)
		return index === undefined ? [] : [{ ...entry, index }]
	})
	return { ...thread, messages, timeline }
}
function completedMessage(
	thread: ThreadState,
	turn: number,
	update: Extract<AcpSessionUpdate, { kind: 'agent_message' }>,
	time?: TranscriptTime,
): ThreadState {
	const last = thread.timeline.at(-1)
	const indices = update.messageId
		? messageIndices(thread, turn, update.messageId)
		: last?.kind === 'message' &&
				last.turn === turn &&
				thread.messages[last.index]?.role === 'assistant'
			? [last.index]
			: []
	if (update.textParts?.length) {
		const ids = new Set(update.textParts.map((part) => part.id))
		const superseded = indices.filter((index) => !ids.has(thread.messages[index]?.textPartId ?? ''))
		const retained = new Set<number>()
		let next = thread
		for (const part of update.textParts) {
			// A provider can expose part identities only in its settled message.
			// Reuse the aggregate's admitted position rather than moving it past tools.
			const index =
				indices.find((index) => thread.messages[index]?.textPartId === part.id) ??
				superseded.shift()
			if (index !== undefined) retained.add(index)
			const message: ChatMessage = {
				role: 'assistant',
				text: part.text,
				...(time ? { time } : {}),
				...(update.messageId ? { messageId: update.messageId } : {}),
				textPartId: part.id,
				...(part.phase ? { phase: part.phase } : {}),
				status: 'completed',
				stopReason: update.stopReason,
			}
			next =
				index === undefined
					? appendMessage(next, turn, message)
					: replaceMessage(next, index, message)
		}
		return removeMessages(
			next,
			indices.filter((index) => !retained.has(index)),
		)
	}
	if (update.content === undefined) {
		let next = thread
		for (const index of indices) {
			const message = thread.messages[index]
			if (message)
				next = replaceMessage(next, index, {
					...message,
					status: 'completed',
					stopReason: update.stopReason,
				})
		}
		return next
	}
	const index = indices.at(-1)
	const message: ChatMessage = {
		...(index === undefined ? {} : thread.messages[index]),
		role: 'assistant',
		text: update.content ?? '',
		...(time ? { time } : {}),
		...(update.messageId ? { messageId: update.messageId } : {}),
		status: 'completed',
		stopReason: update.stopReason,
	}
	if (index === undefined) return message.text ? appendMessage(thread, turn, message) : thread
	return removeMessages(
		replaceMessage(thread, index, message),
		indices.filter((entry) => entry !== index),
	)
}
function settledAnswer(
	thread: ThreadState,
	turn: number,
	result: string,
	messageId?: string,
	time?: TranscriptTime,
): ThreadState {
	const indices = messageIndices(thread, turn, messageId)
	const explicit = indices.filter((index) => thread.messages[index]?.phase === 'final_answer')
	const fallback = indices
		.filter((index) => {
			const message = thread.messages[index]
			return message?.phase !== 'commentary' && message?.stopReason !== 'tool_use'
		})
		.at(-1)
	const selected = explicit.length ? explicit : fallback === undefined ? [] : [fallback]
	if (!selected.length)
		return result
			? appendMessage(thread, turn, {
					role: 'assistant',
					text: result,
					...(time ? { time } : {}),
					status: 'completed',
					...(messageId ? { messageId } : {}),
				})
			: thread
	if (selected.map((index) => thread.messages[index]?.text).join('\n\n') === result) return thread
	if (!result)
		return removeMessages(
			thread,
			selected.filter((index) => thread.messages[index]?.stopReason !== 'cancelled'),
		)
	const first = selected[0]
	if (first === undefined || !thread.messages[first]) return thread
	return removeMessages(
		replaceMessage(thread, first, {
			...thread.messages[first],
			text: result,
			status: 'completed',
		}),
		selected.slice(1),
	)
}
/** The card for a project's tool server waiting for approval, which belongs to no running turn. */
export function isHostCard(request: {
	question?: { questions: readonly { id: string }[] }
}): boolean {
	return request.question?.questions[0]?.id === 'project-mcp-approval'
}

export function applyEvent(previous: ThreadState, event: DesktopEvent): ThreadState {
	if (event.kind === 'usage' || event.kind === 'outcome') {
		// These notices are stamped like every other event: one seen twice (a buffered copy replayed
		// over a snapshot that already holds it) is dropped, and one that is new advances the count.
		if (event.revision !== undefined && event.revision <= previous.revision) return previous
		const next =
			event.kind === 'usage' ? applyUsage(previous, event) : applyOutcome(previous, event)
		return event.revision === undefined ? next : { ...next, revision: event.revision }
	}
	const next = applyEventCore(previous, event)
	if (!next.compaction) return next
	// Compaction runs inside a turn: it ends with the turn, and a finished note lasts until the turn goes on.
	if (event.kind === 'state' && !event.running) return { ...next, compaction: undefined }
	if (event.kind === 'prompt') return { ...next, compaction: undefined }
	if ((event.kind === 'update' || event.kind === 'activity') && next.compaction.state === 'done')
		return { ...next, compaction: undefined }
	return next
}
/**
 * The turn the notice names. A notice for a turn this thread does not know (late, replayed after
 * a reconnect, or from another window) is dropped rather than put on whichever turn is current;
 * a restored conversation brings the outcome back from its history.
 */
const MAX_UNPLACED_OUTCOMES = 8
const MAX_SETTLED_PERMISSIONS = 32
function applyOutcome(
	thread: ThreadState,
	event: Extract<DesktopEvent, { kind: 'outcome' }>,
): ThreadState {
	const named = Object.entries(thread.turns).find(([, state]) => state.turnId === event.turnId)
	const outcome: TurnOutcomeSummary = {
		verdict: event.verdict,
		...(event.line ? { line: event.line } : {}),
		changed: event.changed,
	}
	if (!named) {
		// The notice can pass the turn's own updates on the way here: keep it until the turn is named.
		const kept = Object.entries({ ...thread.unplacedOutcomes, [event.turnId]: outcome })
		return { ...thread, unplacedOutcomes: Object.fromEntries(kept.slice(-MAX_UNPLACED_OUTCOMES)) }
	}
	const turn = Number(named[0])
	return {
		...thread,
		turns: {
			...thread.turns,
			[turn]: { ...thread.turns[turn], turnId: event.turnId, outcome },
		},
	}
}
function applyUsage(
	thread: ThreadState,
	event: Extract<DesktopEvent, { kind: 'usage' }>,
): ThreadState {
	const hasUsage =
		event.contextTokens !== undefined ||
		event.contextWindowTokens !== undefined ||
		event.cost !== undefined ||
		event.costDescription !== undefined
	// Each notice is the whole picture the engine has: a figure it left out is gone, not kept.
	const usage: ThreadUsage | undefined = hasUsage
		? {
				...(event.contextTokens === undefined ? {} : { contextTokens: event.contextTokens }),
				...(event.contextWindowTokens === undefined
					? {}
					: { contextWindowTokens: event.contextWindowTokens }),
				...(event.contextMeasuredBy ? { measuredBy: event.contextMeasuredBy } : {}),
				...(event.cost === undefined ? {} : { cost: event.cost }),
				...(event.costDescription === undefined ? {} : { costDescription: event.costDescription }),
			}
		: thread.usage
	const compaction: ThreadState['compaction'] =
		event.compaction === 'started'
			? { state: 'running' }
			: event.compaction === 'finished'
				? {
						state: 'done',
						...(event.tokensBefore === undefined ? {} : { tokensBefore: event.tokensBefore }),
						...(event.tokensAfter === undefined ? {} : { tokensAfter: event.tokensAfter }),
					}
				: event.compaction === 'failed'
					? undefined
					: thread.compaction
	return { ...thread, ...(usage ? { usage } : {}), compaction }
}
function applyEventCore(previous: ThreadState, event: DesktopEvent): ThreadState {
	if (event.kind === 'connection' || event.kind === 'background-work-status') return previous
	if (event.revision !== undefined && event.revision <= previous.revision) return previous
	let thread = event.revision === undefined ? previous : { ...previous, revision: event.revision }
	if (event.kind === 'turn-state') return { ...thread, turnLedger: event.ledger }
	if (event.kind === 'attachment-previews-evicted') {
		const ids = new Set(event.attachmentIds)
		let changed = false
		const messages = thread.messages.map((message) => {
			if (!message.attachments?.some((file) => ids.has(file.id) && file.preview !== undefined))
				return message
			changed = true
			return {
				...message,
				attachments: message.attachments.map((file) => {
					if (!ids.has(file.id) || file.preview === undefined) return file
					const { preview: _preview, ...metadata } = file
					return metadata
				}),
			}
		})
		return changed ? { ...thread, messages } : thread
	}
	if (event.kind === 'tasks')
		return {
			...thread,
			tasks: event.tasks ?? thread.tasks,
			tasksNotice: event.notice,
		}
	if (event.kind === 'task') {
		const index = thread.tasks.findIndex((task) => task.taskId === event.task.taskId)
		const tasks = [...thread.tasks]
		if (event.deleted) {
			if (index >= 0) tasks.splice(index, 1)
		} else if (index < 0) tasks.push(event.task)
		// An update keeps the task's place in the list.
		else tasks[index] = event.task
		return { ...thread, tasks }
	}
	if (event.kind === 'prompt') {
		const turn = thread.turn + 1
		const at = timestamp(event.at)
		return {
			...(event.repeatFailed
				? thread
				: appendMessage(thread, turn, {
						role: 'user',
						text: event.prompt,
						...(event.messageId ? { messageId: event.messageId } : {}),
						...(at === undefined ? {} : { time: { at, source: 'host' as const } }),
						...(event.attachments?.length ? { attachments: event.attachments } : {}),
					})),
			turn,
			liveInputSupported: thread.liveInputSupported,
			liveInputs: [],
			turns: {
				...thread.turns,
				[turn]: at === undefined ? {} : { startedAt: at },
			},
			error: undefined,
			stopReason: undefined,
			reason: undefined,
			result: undefined,
			retry: undefined,
			retryNotice: undefined,
			retryClosable: undefined,
			retryUnknownUsage: undefined,
			handoff: undefined,
			activity: undefined,
			activeToolIds: [],
			activeReasoningId: undefined,
			responding: false,
		}
	}
	if (event.kind === 'live-input') {
		if (event.status === 'queued')
			return {
				...thread,
				liveInputs: thread.liveInputs.filter((item) => item.id !== event.inputId),
			}
		const prior = thread.liveInputs.find((item) => item.id === event.inputId)
		if (
			prior?.status === 'delivered' ||
			(prior?.status === event.status && prior.prompt === event.prompt)
		)
			return thread
		const timelineIndex = prior?.timelineIndex ?? thread.timeline.length
		const time = prior?.time ?? observedTime(event.at)
		const liveInputs = [
			...thread.liveInputs.filter((item) => item.id !== event.inputId),
			{
				id: event.inputId,
				prompt: event.prompt,
				status: event.status,
				timelineIndex,
				...(time ? { time } : {}),
			},
		]
		if (event.status !== 'delivered' || !prior) return { ...thread, liveInputs }
		const insertion = Math.min(timelineIndex, thread.timeline.length)
		return {
			...thread,
			messages: [
				...thread.messages,
				{
					role: 'user',
					text: event.prompt,
					messageId: `live:${event.inputId}`,
					...(prior.time ? { time: prior.time } : {}),
				},
			],
			timeline: [
				...thread.timeline.slice(0, insertion),
				{ kind: 'message', index: thread.messages.length, turn: thread.turn },
				...thread.timeline.slice(insertion),
			],
			liveInputs: liveInputs.map((item) =>
				item.id !== event.inputId && item.timelineIndex >= insertion
					? { ...item, timelineIndex: item.timelineIndex + 1 }
					: item,
			),
		}
	}
	if (event.kind === 'undo-status') {
		const undo = { ...thread.undo }
		for (const turn of event.turns) {
			const before = undo[turn.turnId]
			// The time is this window's observation; keep it while the status it belongs to stands.
			const undoneAt =
				turn.undoneAt ??
				(before && before.status === turn.status && turn.status !== 'applied'
					? before.undoneAt
					: undefined)
			undo[turn.turnId] = { ...turn, ...(undoneAt === undefined ? {} : { undoneAt }) }
		}
		return { ...thread, undo }
	}
	if (event.kind === 'retry-status')
		return {
			...thread,
			retry: event.retry,
			retryNotice: event.notice,
			retryClosable: event.closable,
			retryUnknownUsage: event.unknownUsage,
			handoff: event.handoff,
		}
	if (event.kind === 'turn-closed' && event.withdrawn) return withdrawTurn(thread, thread.turn)
	if (event.kind === 'turn-closed')
		return {
			...thread,
			turns: {
				...thread.turns,
				[thread.turn]: { ...thread.turns[thread.turn], reason: 'abandoned' },
			},
			error: undefined,
			reason: 'abandoned',
			retry: undefined,
			retryNotice: undefined,
			retryClosable: undefined,
			retryUnknownUsage: undefined,
			handoff: undefined,
			running: false,
		}
	if (event.kind === 'retry') {
		const turn =
			Object.entries(thread.turns).find(([, state]) => state.turnId === event.turnId)?.[0] ??
			thread.turn
		return {
			...thread,
			turn: Number(turn),
			turns: {
				...thread.turns,
				[turn]: {
					...thread.turns[Number(turn)],
					turnId: event.turnId,
					endedAt: undefined,
					stopReason: undefined,
					reason: undefined,
					result: undefined,
				},
			},
			error: undefined,
			stopReason: undefined,
			reason: undefined,
			result: undefined,
			retry: undefined,
			retryNotice: undefined,
			retryClosable: undefined,
			retryUnknownUsage: undefined,
			handoff: undefined,
			activity: undefined,
			activeToolIds: [],
			activeReasoningId: undefined,
			responding: false,
		}
	}
	if (event.kind === 'state')
		return {
			...thread,
			running: event.running,
			retryLastTurnUnavailable: event.retryLastTurnUnavailable,
			// A settled turn has nothing left to confirm; pending/unknown stay visible.
			liveInputs: event.running
				? thread.liveInputs
				: thread.liveInputs.filter((item) => item.status !== 'delivered'),
			liveInputSupported: event.liveInputSupported === true,
			activity: event.running ? thread.activity : undefined,
			providerWait: event.running ? thread.providerWait : undefined,
			activeToolIds: event.running ? thread.activeToolIds : [],
			activeReasoningId: event.running ? thread.activeReasoningId : undefined,
			responding: event.running && thread.responding,
			queued: event.queued,
			queuedItems: event.queuedItems ?? [],
			...(event.error ? { error: event.error } : event.clearError ? { error: undefined } : {}),
		}
	if (event.kind === 'activity') {
		if (!thread.running || thread.stopReason !== undefined) return thread
		return {
			...thread,
			activity: { phase: event.phase, at: event.at },
			...(event.phase === 'model' ? { activeReasoningId: undefined, responding: false } : {}),
		}
	}
	if (event.kind === 'computer-backend') return { ...thread, computerBackend: event.backend }
	if (event.kind === 'computer-frame')
		return { ...thread, computerFrames: keepFrames(thread.computerFrames ?? [], event.frame) }
	if (event.kind === 'computer-apps')
		return { ...thread, computerApps: { granted: event.granted, used: event.used } }
	if (event.kind === 'permission') {
		// Its settlement already came: the card is over before it was drawn.
		if (thread.settledPermissions?.includes(event.request.id)) return thread
		const index = thread.permissions.findIndex((permission) => permission.id === event.request.id)
		const permissions = [...thread.permissions]
		if (index < 0) {
			// A project tool server's approval card is the host's, not the turn's: the turn's own
			// permissions and questions are shown before it, whenever each arrived.
			const firstHost = isHostCard(event.request) ? -1 : permissions.findIndex(isHostCard)
			if (firstHost < 0) permissions.push(event.request)
			else permissions.splice(firstHost, 0, event.request)
		} else permissions[index] = event.request
		// The first open request starts a wait: the turn's clock stops counting from here.
		const at = timestamp(event.at)
		const state = thread.turns[thread.turn]
		return {
			...thread,
			permissions,
			...(thread.permissions.length === 0 &&
			at !== undefined &&
			state &&
			state.waitingSince === undefined
				? { turns: { ...thread.turns, [thread.turn]: { ...state, waitingSince: at } } }
				: {}),
		}
	}
	if (event.kind === 'permission-cleared') {
		// Clearing everything at once is the turn ending; what still waited never ran.
		const calls = event.requestId
			? []
			: thread.permissions.flatMap((permission) =>
					permission.calls.map((call) => ({ id: call.id, name: call.name })),
				)
		const permissions = event.requestId
			? thread.permissions.filter((permission) => permission.id !== event.requestId)
			: []
		const settledPermissions = event.requestId
			? [
					...(thread.settledPermissions ?? []).filter((id) => id !== event.requestId),
					event.requestId,
				].slice(-MAX_SETTLED_PERMISSIONS)
			: thread.settledPermissions
		// The last answer ends the wait; its length is kept out of the turn's total.
		const at = timestamp(event.at)
		const state = thread.turns[thread.turn]
		const ended =
			permissions.length === 0 && state?.waitingSince !== undefined
				? (() => {
						const { waitingSince, ...rest } = state
						return {
							...rest,
							waitedMs:
								(state.waitedMs ?? 0) + (at === undefined ? 0 : Math.max(0, at - waitingSince)),
							...(at === undefined ? {} : { resumedAt: at }),
						}
					})()
				: undefined
		return {
			...thread,
			permissions,
			...(settledPermissions ? { settledPermissions } : {}),
			...(ended ? { turns: { ...thread.turns, [thread.turn]: ended } } : {}),
			...(calls.length ? { unanswered: { turn: thread.turn, calls } } : {}),
		}
	}
	if (event.kind !== 'update') return thread
	const update = event.update
	if (update.kind === 'provider_retry') {
		const at = timestamp(event.at)
		if (at === undefined) return thread
		return {
			...thread,
			providerWait: {
				at,
				delayMs: Math.max(0, update.delayMs),
				attempt: update.attempt,
				maxRetries: update.maxRetries,
				throttled: update.status === 429,
			},
		}
	}
	// Anything else happening in the turn means the wait is over.
	if (thread.providerWait) thread = { ...thread, providerWait: undefined }
	const turn = updateTurn(thread, update)
	const current = turn === thread.turn
	// The settled answer remains authoritative even if a delayed stream tail
	// arrives after its rejected/provisional row was removed.
	if (
		thread.turns[turn]?.stopReason !== undefined &&
		update.kind !== 'turn_ended' &&
		update.kind !== 'tool_call'
	)
		return thread
	if (
		'turnId' in update &&
		update.turnId &&
		thread.turns[turn]?.turnId &&
		thread.turns[turn]?.turnId !== update.turnId
	)
		return thread
	if ('turnId' in update && update.turnId && !thread.turns[turn]?.turnId) {
		const early = thread.unplacedOutcomes?.[update.turnId]
		const { [update.turnId]: _placed, ...rest } = thread.unplacedOutcomes ?? {}
		thread = {
			...thread,
			turns: {
				...thread.turns,
				[turn]: {
					...thread.turns[turn],
					turnId: update.turnId,
					...(early ? { outcome: early } : {}),
				},
			},
			...(early ? { unplacedOutcomes: rest } : {}),
		}
	}
	if (update.kind === 'agent_message_chunk') {
		const partId = update.textPart?.id
		const last = thread.timeline.at(-1)
		const index = update.messageId
			? messageIndices(thread, turn, update.messageId).find(
					(index) => thread.messages[index]?.textPartId === partId,
				)
			: last?.kind === 'message' &&
					last.turn === turn &&
					thread.messages[last.index]?.role === 'assistant'
				? last.index
				: undefined
		const prior = index === undefined ? undefined : thread.messages[index]
		if (prior?.status === 'completed') return thread
		const phase = update.textPart?.phase ?? update.phase ?? prior?.phase
		const time = prior?.time ?? observedTime(event.at)
		const message: ChatMessage = {
			...prior,
			role: 'assistant',
			text: (prior?.text ?? '') + update.text,
			...(time ? { time } : {}),
			...(update.messageId ? { messageId: update.messageId, status: 'pending' } : {}),
			...(partId ? { textPartId: partId } : {}),
			...(phase ? { phase } : {}),
		}
		thread =
			index === undefined
				? appendMessage(thread, turn, message)
				: replaceMessage(thread, index, message)
		return current ? { ...thread, responding: true, activeReasoningId: undefined } : thread
	}
	if (update.kind === 'agent_message') {
		thread = completedMessage(thread, turn, update, observedTime(event.at))
		return current ? { ...thread, responding: false, activeReasoningId: undefined } : thread
	}
	if (update.kind === 'agent_thought' || update.kind === 'agent_thought_chunk') {
		const last = thread.timeline.at(-1)
		const identity = update.blockId ?? update.messageId
		const id = identity
			? `${turn}:${identity}`
			: last?.kind === 'reasoning' &&
					last.turn === turn &&
					thread.reasoning[last.id]?.status === 'pending'
				? last.id
				: `${turn}:legacy-${Object.keys(thread.reasoning).length}`
		const prior = thread.reasoning[id]
		if (
			prior?.status === 'completed' &&
			(update.kind === 'agent_thought_chunk' || update.status === 'pending')
		)
			return thread
		const time = observedTime(event.at)
		const startedTime =
			prior?.startedTime ??
			(update.kind === 'agent_thought' && update.status === 'completed' ? undefined : time)
		const endedTime =
			prior?.endedTime ??
			(update.kind === 'agent_thought' && update.status === 'completed' ? time : undefined)
		const segment: ReasoningSegment = {
			text: (prior?.text ?? '') + (update.kind === 'agent_thought_chunk' ? update.text : ''),
			status: update.kind === 'agent_thought' ? update.status : 'pending',
			turn,
			...(update.messageId ? { messageId: update.messageId } : {}),
			...(update.blockId ? { blockId: update.blockId } : {}),
			...(startedTime ? { startedTime } : {}),
			...(endedTime ? { endedTime } : {}),
		}
		return {
			...thread,
			reasoning: { ...thread.reasoning, [id]: segment },
			timeline: prior ? thread.timeline : [...thread.timeline, { kind: 'reasoning', id, turn }],
			...(current
				? {
						activeReasoningId:
							segment.status === 'pending'
								? id
								: thread.activeReasoningId === id
									? undefined
									: thread.activeReasoningId,
						responding: false,
					}
				: {}),
		}
	}
	if (update.kind === 'tool_call') {
		const toolKey = `${turn}:${update.toolCallId}`
		const prior = thread.tools[toolKey]
		const callView =
			prior?.callView ?? (!update.progress && update.status === 'pending' ? update.view : undefined)
		const currentTool =
			update.progress && prior
				? { ...prior, ...update, status: prior.status, view: prior.view }
				: update
		const { historicalStatus: _historicalStatus, ...liveTool } = currentTool as ProjectedToolCall
		const time = observedTime(event.at)
		const startedTime = prior?.startedTime ?? (liveTool.status === 'pending' ? time : undefined)
		const endedTime = prior?.endedTime ?? (liveTool.status !== 'pending' ? time : undefined)
		const tool: ProjectedToolCall = {
			...withEditDiff(liveTool, callView),
			...(prior?.childSessionId && !liveTool.childSessionId
				? { childSessionId: prior.childSessionId }
				: {}),
			callView,
			...(startedTime ? { startedTime } : {}),
			...(endedTime ? { endedTime } : {}),
		}
		const activeToolIds = thread.activeToolIds.filter((id) => id !== toolKey)
		if (current && thread.running && thread.stopReason === undefined && tool.status === 'pending')
			activeToolIds.push(toolKey)
		return {
			...thread,
			activeToolIds,
			...(current ? { responding: false, activeReasoningId: undefined } : {}),
			tools: { ...thread.tools, [toolKey]: tool },
			timeline: prior ? thread.timeline : [...thread.timeline, { kind: 'tool', id: toolKey, turn }],
		}
	}
	if (update.result !== undefined)
		thread = settledAnswer(thread, turn, update.result, update.messageId, observedTime(event.at))
	const at = timestamp(event.at)
	return {
		...thread,
		turns: {
			...thread.turns,
			[turn]: {
				...thread.turns[turn],
				...(at === undefined || thread.turns[turn]?.endedAt !== undefined ? {} : { endedAt: at }),
				stopReason: update.stopReason,
				...(update.reason === undefined ? {} : { reason: update.reason }),
				...(update.result === undefined ? {} : { result: update.result }),
			},
		},
		...(current
			? {
					stopReason: update.stopReason,
					liveInputSupported: false,
					reason: update.reason,
					result: update.result,
					activity: undefined,
					activeToolIds: [],
					activeReasoningId: undefined,
					responding: false,
					...(update.error ? { error: update.error } : {}),
				}
			: {}),
	}
}

/** Queued messages only drain after a clean `end_turn`; after a stop or error they wait. */
export function queueParked(
	thread: Pick<ThreadState, 'running' | 'queuedItems' | 'stopReason'>,
): boolean {
	return !thread.running && thread.queuedItems.length > 0 && thread.stopReason !== 'end_turn'
}
