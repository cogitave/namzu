import type {
	HandBack,
	Message,
	SessionEvent,
	SessionRecord,
	ToolCall,
	ToolFacts,
	ToolPresenter,
	TurnOutcome,
} from '@namzu/sdk'
import {
	HAND_BACK_RECEIPT,
	HAND_BACK_TOOL_NAME,
	compareAnswerToOutcome,
	parseHandBack,
	parseTurnOutcome,
} from '@namzu/sdk'

import { DEFAULT_SHOW_TURN_DURATION } from '../config/turn-duration-default.js'
import {
	DEFAULT_AGENT_WORKFLOW,
	type SubagentActivity,
} from '../integrations/subagents/activity.js'
import { NARRATION_TOOL_NAME } from '../integrations/subagents/runtime.js'
import { isWorkflowRunAgent } from '../integrations/workflows/view.js'
import { settledWorkflows } from './AgentExplorer.js'
import { messageCollapses } from './Transcript.js'
import {
	agentDetailLines,
	agentDoneRows,
	agentMessageRow,
	agentNotice,
	launchFollowNote,
	launchReceipt,
	reportsAsNotification,
	settleLine,
	waitedOnBlock,
	workflowNotice,
} from './agent-transcript-rows.js'
import { type AgentEvent, toAgentEvent } from './agent.js'
import type { AskedQuestion } from './answered-questions.js'
import { isRunning } from './background-agents.js'
import { GENERATE_IMAGE_TOOL } from './generated-image-rows.js'
import { type UsedMemory, memoryUsedRow, mergeUsedMemories } from './memory-used-row.js'
import { claimMismatchLine, handedBackLines, outcomeNotice } from './outcome-line.js'
import { systemRowStyle } from './system-rows.js'
import { tokenColor } from './theme.js'
import { type ToolEndStart, type ToolRow, formatToolCall, toolEndRows } from './tool-end-rows.js'
import { EXPAND_HINT } from './truncation.js'
import { describeTurnStop } from './turn-interruption.js'
import type { TranscriptMessage } from './types.js'
import { webCallTitle } from './web-activity.js'

/**
 * What a saved conversation shows of the work it did.
 *
 * The live run draws a tool call from the events the kernel emits as it runs.
 * The same events are journaled, so a resumed conversation replays them
 * through the same translation (`toAgentEvent`) and the same row builder
 * (`toolEndRows`) the live path calls: a change to how a read, an edit or a
 * command is drawn reaches both. A conversation saved without its journal (a
 * fork, an old log) is drawn from the saved messages alone, which keep every
 * call and its result but not the typed facts or timings.
 */

type Record_ = Readonly<Record<string, unknown>>

interface CallTrail {
	start?: Record_
	end?: Record_
	/** The call was put to the operator for approval. */
	asked?: true
}

interface TurnTrail {
	startedAt?: number
	endedAt?: number
	stopReason?: string
	cancelCause?: string
	budget?: unknown
	/** Launches of the `Agent` tool in this turn, and whether each failed. */
	agents: boolean[]
	/**
	 * What the agents this turn launched WROTE (their `completionTokens`, the
	 * number their rows show), from the `child_session_ended`
	 * records the conversation's own log holds. Absent when none of them
	 * recorded an end, so the closing line names no total it cannot know.
	 */
	agentTokens?: number
	/** The turn ended with `turn_completed`; a failed turn draws no outcome line, as live. */
	completed?: true
	/** The kernel's outcome record for the turn, when the log holds one that reads. */
	outcome?: TurnOutcome
	/** The journal holds this turn's tool starts or approval questions, so a call without a start never ran. */
	journaled?: true
}

/** What the journal remembers about the calls and turns of one conversation. */
export interface RestoredTrail {
	readonly calls: ReadonlyMap<string, CallTrail>
	readonly turns: ReadonlyMap<string, TurnTrail>
	/** The turn each saved message was written in, by message id. */
	readonly turnOfMessage: ReadonlyMap<string, string>
	/** The stored memories a recall put into each turn, in the order recalled. */
	readonly recalled?: ReadonlyMap<string, readonly UsedMemory[]>
	/**
	 * The turn a live process is still running. A call of that turn that has no
	 * result yet is in flight, not interrupted: it is drawn as one pending row.
	 */
	readonly liveTurnId?: string
}

const NO_TRAIL: RestoredTrail = {
	calls: new Map(),
	turns: new Map(),
	turnOfMessage: new Map(),
	recalled: new Map(),
}

const callKey = (turnId: string | undefined, toolUseId: string): string =>
	`${turnId ?? ''}\u0000${toolUseId}`

function atOf(record: Record_): number | undefined {
	const at = typeof record.ts === 'string' ? Date.parse(record.ts) : Number.NaN
	return Number.isFinite(at) ? at : undefined
}

function usedMemoriesOf(raw: readonly unknown[]): readonly UsedMemory[] {
	const out: UsedMemory[] = []
	for (const item of raw) {
		const memory = item as Record_ | null
		if (
			!memory ||
			typeof memory.id !== 'string' ||
			typeof memory.title !== 'string' ||
			typeof memory.updatedAt !== 'number' ||
			(memory.origin !== 'operator' && memory.origin !== 'model' && memory.origin !== 'derived')
		)
			continue
		out.push({
			id: memory.id,
			...(typeof memory.name === 'string' ? { name: memory.name } : {}),
			...(typeof memory.reason === 'string' && memory.reason ? { reason: memory.reason } : {}),
			title: memory.title,
			origin: memory.origin,
			updatedAt: memory.updatedAt,
		})
	}
	return out
}

/** Index the journal's records for the tool calls, turns and messages a saved conversation shows. */
export function trailFromRecords(
	records: readonly SessionRecord[] | undefined,
	options?: { readonly liveTurnId?: string },
): RestoredTrail {
	if (!records || records.length === 0) return NO_TRAIL
	const calls = new Map<string, CallTrail>()
	const turns = new Map<string, TurnTrail>()
	const turnOfMessage = new Map<string, string>()
	const recalled = new Map<string, readonly UsedMemory[]>()
	const spawnedIn = new Map<string, string>()
	const turn = (id: string): TurnTrail => {
		let found = turns.get(id)
		if (!found) {
			found = { agents: [] }
			turns.set(id, found)
		}
		return found
	}
	for (const raw of records) {
		const record = raw as unknown as Record_
		const turnId = typeof record.turnId === 'string' ? record.turnId : undefined
		switch (record.type) {
			case 'message':
				if (turnId && typeof record.messageId === 'string')
					turnOfMessage.set(record.messageId, turnId)
				break
			case 'turn_started':
				if (turnId) turn(turnId).startedAt = atOf(record)
				break
			case 'memory_recalled':
				if (turnId && Array.isArray(record.memories))
					recalled.set(
						turnId,
						mergeUsedMemories(recalled.get(turnId) ?? [], usedMemoriesOf(record.memories)),
					)
				break
			case 'turn_outcome_recorded':
				// A body that does not read leaves the turn with no outcome, never a guess.
				if (turnId) {
					const outcome = parseTurnOutcome(record.outcome)
					if (outcome) turn(turnId).outcome = outcome
					else delete turn(turnId).outcome
				}
				break
			case 'turn_completed':
			case 'turn_failed':
				if (turnId) {
					const t = turn(turnId)
					t.endedAt = atOf(record)
					if (record.type === 'turn_completed') {
						t.completed = true
						if (typeof record.stopReason === 'string') t.stopReason = record.stopReason
						if (typeof record.cancelCause === 'string') t.cancelCause = record.cancelCause
						t.budget = record.budget
					} else {
						t.stopReason = 'failed'
					}
				}
				break
			case 'child_session_spawned':
				if (turnId && typeof record.childSessionId === 'string')
					spawnedIn.set(record.childSessionId, turnId)
				break
			case 'child_session_ended': {
				// The record leaves the turn out once the turn has closed: the spawn names it.
				const owner =
					typeof record.childSessionId === 'string'
						? spawnedIn.get(record.childSessionId)
						: undefined
				const spent = (record.usage as { completionTokens?: unknown } | undefined)?.completionTokens
				if (owner && typeof spent === 'number' && Number.isFinite(spent)) {
					const t = turn(owner)
					t.agentTokens = (t.agentTokens ?? 0) + spent
				}
				break
			}
			case 'tool_executing': {
				if (typeof record.toolUseId !== 'string' || record.via) break
				const key = callKey(turnId, record.toolUseId)
				calls.set(key, { ...calls.get(key), start: record })
				if (turnId) turn(turnId).journaled = true
				if (turnId && String(record.toolName).toLowerCase() === 'agent')
					turn(turnId).agents.push(false)
				break
			}
			case 'tool_completed': {
				if (typeof record.toolUseId !== 'string' || record.via) break
				const key = callKey(turnId, record.toolUseId)
				calls.set(key, { ...calls.get(key), end: record })
				break
			}
			case 'tool_review_requested': {
				if (turnId) turn(turnId).journaled = true
				const asked = Array.isArray(record.toolCalls) ? record.toolCalls : []
				for (const entry of asked) {
					const id = (entry as { id?: unknown } | null)?.id
					if (typeof id !== 'string') continue
					const key = callKey(turnId, id)
					calls.set(key, { ...calls.get(key), asked: true })
				}
				break
			}
			default:
				break
		}
	}
	// A launch that ended in an error counts as a failed agent in the closing line.
	for (const [key, call] of calls) {
		if (call.end?.isError !== true || String(call.end.toolName).toLowerCase() !== 'agent') continue
		const turnId = key.split('\u0000')[0]
		const agents = turnId ? turns.get(turnId)?.agents : undefined
		const index = agents?.indexOf(false) ?? -1
		if (agents && index >= 0) agents[index] = true
	}
	return {
		calls,
		turns,
		turnOfMessage,
		recalled,
		...(options?.liveTurnId !== undefined ? { liveTurnId: options.liveTurnId } : {}),
	}
}

function parseInput(call: ToolCall): unknown {
	try {
		return JSON.parse(call.function.arguments)
	} catch {
		return {}
	}
}

function resultText(message: Message | undefined): string {
	if (!message || message.role !== 'tool') return ''
	const content = message.content
	if (typeof content === 'string') return content
	return content
		.map((block) => (block.type === 'text' ? block.text : ''))
		.filter((text) => text.length > 0)
		.join('\n')
}

const EDIT_RECEIPT = /^Edited .+?: (\d+) replacements?\(?s?\)? \(\+(\d+) -(\d+)\)/u

const WRITE_RECEIPT =
	/^(Created|Updated|Unchanged|Wrote) .+?(?: \(\+(\d+) -(\d+)\))?(?: · final newline changed)? · \d+ bytes(?:\. .*)?$/u

/**
 * What a call did, as far as a saved receipt says. The journal keeps the
 * kernel's own typed facts; a conversation without one (a fork, an older log)
 * has the call and the model's receipt, which is enough for the file a read,
 * an edit or a write named and, for a write, how it went.
 */
function factsFromReceipt(
	presenter: ToolPresenter,
	call: ToolCall,
	text: string,
	isError: boolean,
): ToolFacts | undefined {
	if (isError) return undefined
	const input = parseInput(call) as { path?: unknown }
	const view = presenter.presentCall(call.function.name, input)
	const name = call.function.name
	if (name === 'write' && typeof input.path === 'string') {
		const receipt = WRITE_RECEIPT.exec(text.split('\n')[0] ?? '')
		if (!receipt) return undefined
		const operation = { Created: 'created', Updated: 'updated', Unchanged: 'unchanged' }[
			receipt[1] as string
		] as 'created' | 'updated' | 'unchanged' | undefined
		return {
			kind: 'write',
			path: input.path,
			operation: operation ?? 'wrote',
			...(receipt[2] !== undefined ? { added: Number(receipt[2]) } : {}),
			...(receipt[3] !== undefined ? { removed: Number(receipt[3]) } : {}),
		}
	}
	if (name === 'edit' && typeof input.path === 'string') {
		const receipt = EDIT_RECEIPT.exec(text.split('\n')[0] ?? '')
		if (receipt) {
			return {
				kind: 'edit',
				path: input.path,
				replacements: Number(receipt[1]),
				added: Number(receipt[2]),
				removed: Number(receipt[3]),
			}
		}
	}
	// A command's output is read from its text; a call's facts hold no output.
	if (view.kind === 'generic') return view.facts?.kind === 'command' ? undefined : view.facts
	if (name === 'edit' && view.kind === 'diff' && view.path) return { kind: 'edit', path: view.path }
	return undefined
}

const INTERRUPTED_RESULT = 'Tool execution was interrupted and no durable result is available'

/** The questions a question call asked, from its input in either of the shapes it accepts. */
function askedQuestions(input: unknown): AskedQuestion[] {
	if (typeof input !== 'object' || input === null) return []
	const record = input as { questions?: unknown; question?: unknown; header?: unknown }
	const items = Array.isArray(record.questions) ? record.questions : [record]
	const out: AskedQuestion[] = []
	for (const item of items) {
		if (typeof item !== 'object' || item === null) continue
		const { question, header } = item as { question?: unknown; header?: unknown }
		if (typeof question !== 'string' || question.length === 0) continue
		out.push({ question, ...(typeof header === 'string' ? { header } : {}) })
	}
	return out
}

/** The call's start as the live row held it. */
function startOf(event: Extract<AgentEvent, { kind: 'tool-start' }>): ToolEndStart {
	return {
		label: event.web
			? webCallTitle(event.web)
			: formatToolCall(event.toolName, event.summary, event.standalone),
		...(event.detail ? { detail: event.detail } : {}),
		...(event.command ? { command: event.command } : {}),
		...(event.proposed ? { proposed: event.proposed } : {}),
		...(event.web ? { web: event.web } : {}),
		...(event.activity ? { activity: event.activity } : {}),
		...(event.fold ? { fold: event.fold } : {}),
	}
}

/** Rows a call that never reported a result leaves: named, and said to be interrupted. */
function interruptedRows(label: string): ToolRow[] {
	return [
		{ role: 'tool', content: label, glyph: '○', glyphColor: tokenColor('text.muted') },
		{ role: 'tool', content: 'Interrupted', glyph: '⎿' },
	]
}

/** Rows a call leaves when the session ended before it started: it never ran. */
function notRunRows(label: string, asked: boolean): ToolRow[] {
	return [
		{
			role: 'tool',
			content: label,
			glyph: '○',
			glyphColor: tokenColor('text.muted'),
		},
		{
			role: 'tool',
			content: asked
				? 'Not run · it was waiting for approval when the session ended'
				: 'Not run · the session ended before it started',
			glyph: '⎿',
		},
	]
}

/** Whether a saved tool result is an error; the live path holds an image's rows only when it is not. */
function isFailedCall(message: Message | undefined): boolean {
	return message?.role === 'tool' && message.isError === true
}

/** The rows one saved tool call leaves, as the live run drew them. */
export function restoredToolRows(
	turnId: string | undefined,
	call: ToolCall,
	results: ReadonlyMap<string, Message>,
	trail: RestoredTrail,
	presenter: ToolPresenter,
	cwd?: string,
): readonly ToolRow[] {
	const toolName = call.function.name
	const saved = trail.calls.get(callKey(turnId, call.id))
	const sessionId = 'restored'
	const startRecord = (saved?.start ??
		({
			type: 'tool_executing',
			sessionId,
			turnId: turnId ?? 'restored',
			toolUseId: call.id,
			toolName,
			input: parseInput(call),
		} satisfies Record_)) as unknown as SessionEvent
	const started = toAgentEvent(startRecord, presenter, undefined, cwd)
	if (started?.kind !== 'tool-start') return []
	const message = results.get(call.id)
	const text = resultText(message)
	const interrupted = saved?.end === undefined && (!message || text.startsWith(INTERRUPTED_RESULT))
	const asked = toolName === 'ask_user_question' ? askedQuestions(parseInput(call)) : []
	const start = { ...startOf(started), ...(asked.length > 0 ? { asked } : {}) }
	if (interrupted) {
		// A call of the turn a live process is still running has not failed: it has not settled.
		if (turnId !== undefined && trail.liveTurnId === turnId) {
			return [{ role: 'tool', content: start.label, glyph: '○', pending: true }]
		}
		// A call the journal shows never started ran nothing: say that rather than "Interrupted".
		const journaled = turnId !== undefined && trail.turns.get(turnId)?.journaled === true
		return saved?.start === undefined && (saved?.asked === true || journaled)
			? notRunRows(start.label, saved?.asked === true)
			: interruptedRows(start.label)
	}
	const isError = message?.role === 'tool' && message.isError === true
	const facts = saved?.end ? undefined : factsFromReceipt(presenter, call, text, isError)
	const endRecord = (saved?.end ??
		({
			type: 'tool_completed',
			sessionId,
			turnId: turnId ?? 'restored',
			toolUseId: call.id,
			toolName,
			result: text,
			isError,
			...(facts ? { facts } : {}),
		} satisfies Record_)) as unknown as SessionEvent
	const ended = toAgentEvent(endRecord, presenter, undefined, cwd)
	if (ended?.kind !== 'tool-end') return []
	const name = toolName.toLowerCase()
	// Drawn by other surfaces in the live run: the rail and the agent rows own
	// a successful delegation, the band owns narration, the plan owns tasks.
	if (!ended.isError && (name === 'agent' || name === 'wait_for_task')) return []
	if (!ended.isError && toolName === NARRATION_TOOL_NAME) return []
	const built = toolEndRows(ended, start, {
		...(ended.durationMs !== undefined ? { elapsedMs: ended.durationMs } : {}),
		hasPlan: true,
		...(cwd ? { cwd } : {}),
	})
	return built.kind === 'rows' ? built.rows : []
}

/** Everything a projection needs beyond the messages. */
export interface RestoreOptions {
	readonly presenter: ToolPresenter
	readonly trail?: RestoredTrail
	/** The working folder, so paths read as they did live. */
	readonly cwd?: string
	/** Where copies of attached files are kept, so their rows can link to them. */
	readonly attachmentDir?: string
	/** `tui.showTurnDuration`: false leaves the `Worked for` part of each turn's closing line out. */
	readonly showTurnDuration?: boolean
}

/**
 * The tool rows, closing line and interruption of the turn a message belongs
 * to, added around the messages the projection already draws.
 */
export interface RestoredTurnWriter {
	/**
	 * Rows for the tool calls an assistant message made, and the turn whose
	 * agents it launched (their rows are placed once the saved children are read).
	 */
	toolRows(message: Message): {
		readonly rows: readonly TranscriptMessage[]
		readonly launchedIn?: string
	}
	/**
	 * The `Used N memories` row of the turn an assistant message belongs to,
	 * once, before the turn's first assistant message; none when the journal
	 * holds no recall for it.
	 */
	memoryRows(message: Message): readonly TranscriptMessage[]
	/** Called with the turn of each projected message; yields the previous turn's closing rows on a change. */
	enter(message: Message): readonly TranscriptMessage[]
	/** The closing rows of the last turn. */
	finish(): readonly TranscriptMessage[]
}

export function createRestoredTurnWriter(
	messages: readonly Message[],
	nextId: () => string,
	options: RestoreOptions,
): RestoredTurnWriter {
	const trail = options.trail ?? NO_TRAIL
	const results = new Map<string, Message>()
	for (const message of messages) {
		if (message.role === 'tool') results.set(message.toolCallId, message)
	}
	let current: string | undefined
	const shownMemories = new Set<string>()
	const atTurn = (turnId: string): number => trail.turns.get(turnId)?.startedAt ?? Date.now()
	// The final answer of each turn: the assistant text after its last tool result.
	const answers = new Map<string, string>()
	// The turns the model handed back: the saved call and its words are the record.
	const handedBack = new Map<string, HandBack>()
	let chain: { turnId: string; text: string } | undefined
	const noteAnswer = (message: Message, turnId: string | undefined): void => {
		if (message.role !== 'assistant' || !turnId) {
			chain = undefined
			return
		}
		const text = typeof message.content === 'string' ? message.content : ''
		chain =
			chain && chain.turnId === turnId ? { turnId, text: chain.text + text } : { turnId, text }
		answers.set(turnId, chain.text)
	}
	// The line under a finished turn, with the same rule as live.
	const outcomeRows = (turnId: string, turn: TurnTrail): TranscriptMessage[] => {
		if (turn.completed !== true) return []
		const line = outcomeNotice(turn.outcome)
		const style = systemRowStyle('notice')
		const notice = (content: string): TranscriptMessage => ({
			id: nextId(),
			role: 'system',
			content,
			glyph: style.glyph,
			glyphColor: style.color,
		})
		const rows: TranscriptMessage[] = []
		if (line) rows.push(notice(line))
		// The same comparison as live, from the answer and the record the log
		// holds: it is pure, so a reopened conversation draws the same line.
		const answer = answers.get(turnId)
		const handBack = handedBack.get(turnId)
		const claim = claimMismatchLine(
			answer !== undefined && handBack === undefined
				? compareAnswerToOutcome(answer, turn.outcome)
				: undefined,
		)
		if (claim) rows.push(notice(claim))
		// The model handed the task back: read from the saved call, as the live line is.
		const handed = handedBackLines(handBack)
		if (handed) {
			const warning = systemRowStyle('warning')
			rows.push({
				id: nextId(),
				role: 'system',
				content: handed.line,
				glyph: warning.glyph,
				glyphColor: warning.color,
			})
			for (const line of handed.model) rows.push(notice(line))
		}
		return rows
	}
	// A generated image is turn output: live it is drawn after the turn's answer, so a restored
	// turn holds its image rows until the turn is over and draws them just before its closing rows.
	const heldOutput = new Map<string, TranscriptMessage[]>()
	const releaseOutput = (turnId: string | undefined): readonly TranscriptMessage[] => {
		if (!turnId) return []
		const held = heldOutput.get(turnId)
		heldOutput.delete(turnId)
		return held ?? []
	}
	const closing = (turnId: string | undefined): readonly TranscriptMessage[] => {
		if (!turnId) return []
		const turn = trail.turns.get(turnId)
		if (!turn) return []
		const rows: TranscriptMessage[] = []
		if (turn.stopReason === 'cancelled' && turn.cancelCause === 'user') {
			rows.push({ id: nextId(), role: 'system', content: 'Interrupted.' })
			rows.push(...outcomeRows(turnId, turn))
			return rows
		}
		const notice = describeTurnStop(
			turn.stopReason === 'failed' ? undefined : (turn.stopReason as never),
			turn.budget as never,
		)
		if (notice) rows.push({ id: nextId(), role: 'system', content: notice, glyph: '■' })
		rows.push(...outcomeRows(turnId, turn))
		const completed = turn.stopReason === undefined || turn.stopReason === 'end_turn'
		if (turn.startedAt !== undefined && turn.endedAt !== undefined) {
			const stand = turn.agents.map(
				(failed) => ({ status: failed ? 'failed' : 'completed' }) as unknown as SubagentActivity,
			)
			const line =
				stand.length > 0 || completed
					? settleLine(
							Math.max(0, turn.endedAt - turn.startedAt),
							stand,
							new Date(turn.endedAt),
							turn.agentTokens,
							options.showTurnDuration ?? DEFAULT_SHOW_TURN_DURATION,
						)
					: undefined
			if (line)
				rows.push({
					id: nextId(),
					role: 'system',
					content: line,
					glyph: '✻',
					glyphColor: tokenColor('text.muted'),
				})
		}
		return rows
	}
	return {
		toolRows(message) {
			if (message.role !== 'assistant' || !message.toolCalls?.length) return { rows: [] }
			const turnId = message.id ? trail.turnOfMessage.get(message.id) : undefined
			const rows: TranscriptMessage[] = []
			let launched = false
			for (const call of message.toolCalls) {
				if (call.function.name.toLowerCase() === 'agent') launched = true
				if (turnId && call.function.name === HAND_BACK_TOOL_NAME) {
					const said = results.get(call.id)
					const read = parseHandBack(call.function.arguments)
					// Only a call the kernel accepted ended the turn; a refused one is answered
					// with an error, not this receipt.
					if (
						read &&
						typeof said?.content === 'string' &&
						said.content.startsWith(HAND_BACK_RECEIPT)
					)
						handedBack.set(turnId, read)
				}
				for (const row of restoredToolRows(
					turnId,
					call,
					results,
					trail,
					options.presenter,
					options.cwd,
				)) {
					const drawn: TranscriptMessage = { id: nextId(), ...row }
					if (
						turnId &&
						call.function.name === GENERATE_IMAGE_TOOL &&
						!isFailedCall(results.get(call.id))
					) {
						heldOutput.set(turnId, [...(heldOutput.get(turnId) ?? []), drawn])
					} else {
						rows.push(drawn)
					}
				}
			}
			return { rows, ...(launched && turnId ? { launchedIn: turnId } : {}) }
		},
		memoryRows(message) {
			const turnId = message.id ? trail.turnOfMessage.get(message.id) : undefined
			if (!turnId || shownMemories.has(turnId)) return []
			const row = memoryUsedRow(trail.recalled?.get(turnId) ?? [], atTurn(turnId))
			if (!row) return []
			shownMemories.add(turnId)
			const noticeStyle = systemRowStyle('notice')
			return [
				{
					id: nextId(),
					role: 'system',
					content: row.content,
					glyph: noticeStyle.glyph,
					glyphColor: noticeStyle.color,
					detail: row.detail,
					meta: row.hint,
					activity: 'summary',
				},
			]
		},
		enter(message) {
			const turnId = message.id ? trail.turnOfMessage.get(message.id) : undefined
			noteAnswer(message, turnId)
			if (!turnId || turnId === current) return []
			const before = [...releaseOutput(current), ...closing(current)]
			current = turnId
			return before
		},
		finish() {
			const rows = [...releaseOutput(current), ...closing(current)]
			current = undefined
			return rows
		},
	}
}

/** Number the bodies Ctrl+O can open, in order, as `pushMessage` does for a live row. */
export function numberDetailRows(rows: readonly TranscriptMessage[]): readonly TranscriptMessage[] {
	let count = 0
	return rows.map((row) => {
		const expandable =
			row.role !== 'user' &&
			row.role !== 'assistant' &&
			((row.activity && row.detail?.length) ||
				messageCollapses({ detail: row.detail, shell: row.shell, diff: row.diff }))
		if (!expandable) {
			if (row.detailRef === undefined) return row
			const { detailRef: _dropped, ...rest } = row
			return rest
		}
		count += 1
		return row.detailRef === count ? row : { ...row, detailRef: count }
	})
}

function agentRowFor(row: ToolRow, nextId: () => string): TranscriptMessage {
	return { id: nextId(), ...row }
}

/** What an agent that ended leaves in the conversation, as the live run wrote it. */
export function agentCompletionRows(
	agent: SubagentActivity,
	/** The reason this agent's last failure notice gave: the same reason again reads `failed again`. */
	previousFailure?: string,
	/** Whether a waited-on agent's Done row opens to its calls (`tui.agentCalls`). */
	withCalls = true,
): readonly ToolRow[] {
	// A workflow's agents are read in its detail view; the workflow closes with one line.
	if (agent.workflow !== DEFAULT_AGENT_WORKFLOW) return []
	// An agent the parent waited on handed its result back inline: the line is
	// the tool's own result, not a notification.
	if (agent.status === 'completed' && !reportsAsNotification(agent)) {
		const done = agentDoneRows(agent)
		const detail = withCalls ? agentDetailLines(agent) : []
		return [
			{
				role: 'tool',
				content: done.header,
				glyph: '●',
				glyphColor: tokenColor('accent.assistant'),
			},
			{
				role: 'tool',
				content: done.result,
				glyph: '⎿',
				glyphColor: tokenColor('text.muted'),
				...(detail.length > 0
					? { detail, meta: EXPAND_HINT, activity: 'agent-result' as const }
					: {}),
			},
		]
	}
	// One row per completion: the line that says it ended, carrying the agent's
	// answer as its expandable detail (Ctrl+O) instead of a second row.
	const said = agent.status === 'completed' ? agentMessageRow(agent) : undefined
	const notice = agentNotice(agent, Date.now(), previousFailure)
	return [
		{
			role: 'tool',
			content: notice.content,
			glyph: '●',
			glyphColor:
				notice.tone === 'ok'
					? tokenColor('status.ok')
					: notice.tone === 'error'
						? tokenColor('status.error')
						: tokenColor('status.warn'),
			// Only the glyph carries the outcome; the sentence is the primary text.
			contentColor: tokenColor('text.primary'),
			...(said ? { detail: said.detail, meta: said.hint, activity: 'agent-result' as const } : {}),
		},
	]
}

/** The one row a teammate that went idle leaves in the lead's conversation, with its last answer behind Ctrl+O. */
export function teammateIdleRows(agent: SubagentActivity, text: string): readonly ToolRow[] {
	const said = agentMessageRow(agent)
	return [
		{
			role: 'tool',
			content: text,
			glyph: '●',
			glyphColor: tokenColor('text.muted'),
			contentColor: tokenColor('text.primary'),
			...(said ? { detail: said.detail, meta: said.hint, activity: 'agent-result' as const } : {}),
		},
	]
}

/**
 * The waited-on agents of a settled batch that one block stands for: two or
 * more that completed and handed their result back inline, once nothing in the
 * batch is still running. Empty otherwise (a lone one keeps its Done row, and a
 * failed or stopped one always keeps its own row).
 */
export function blockedAgents(
	members: readonly SubagentActivity[],
	/** `tui.agentCalls`: off keeps every agent's own rows. */
	enabled = true,
): readonly SubagentActivity[] {
	if (!enabled || members.length < 2 || members.some(isRunning)) return []
	if (members.some((agent) => agent.workflow !== DEFAULT_AGENT_WORKFLOW)) return []
	const done = members.filter(
		(agent) => agent.status === 'completed' && !reportsAsNotification(agent),
	)
	return done.length >= 2 ? done : []
}

/**
 * Whether a waited-on agent that has finished writes nothing yet: it is one of several in a batch
 * that still has a member running, and the batch ends as one block (or each keeps its Done row).
 * Never with `tui.agentCalls` off, which keeps each agent's own rows as they end.
 */
export function holdsForBatch(
	agent: SubagentActivity,
	members: readonly SubagentActivity[],
	batchStillLive: boolean,
	enabled = true,
): boolean {
	return (
		enabled &&
		batchStillLive &&
		members.length > 1 &&
		agent.status === 'completed' &&
		!reportsAsNotification(agent)
	)
}

/**
 * What a batch leaves when it has settled: its receipt (left out when the
 * block says the same thing) and the block of the waited-on agents that
 * finished. The live run and a reopened conversation both build the rows here,
 * so the two cannot differ.
 */
export function settledBatchRows(
	members: readonly SubagentActivity[],
	enabled = true,
	/** True for a teammate: its launch does not say where to follow it, the team's rail already does. */
	isTeammate?: (member: SubagentActivity) => boolean,
): readonly ToolRow[] {
	const blocked = blockedAgents(members, enabled)
	const rows: ToolRow[] = []
	if (blocked.length !== members.length) {
		rows.push(agentLaunchRow(members))
		const follow = members.some((member) => isTeammate?.(member))
			? undefined
			: launchFollowNote(members)
		if (follow) rows.push({ role: 'tool', content: follow, glyph: '⎿' })
	}
	if (blocked.length > 0) {
		const block = waitedOnBlock(blocked)
		rows.push({
			role: 'tool',
			content: block.content,
			glyph: '●',
			glyphColor: tokenColor('accent.assistant'),
			...(block.detail.length > 0
				? { detail: block.detail, meta: EXPAND_HINT, activity: 'agent-result' as const }
				: {}),
		})
	}
	return rows
}

/** The launch receipt of one batch of agents. */
export function agentLaunchRow(members: readonly SubagentActivity[]): ToolRow {
	return {
		role: 'tool',
		content: launchReceipt(members).content,
		glyph: '●',
		glyphColor: tokenColor('accent.assistant'),
	}
}

/** The line a settled workflow leaves. */
export function workflowClosingRow(workflow: Parameters<typeof workflowNotice>[0]): ToolRow {
	const notice = workflowNotice(workflow)
	return {
		role: 'tool',
		content: notice.content,
		glyph: notice.glyph,
		glyphColor:
			notice.tone === 'error'
				? tokenColor('status.error')
				: notice.tone === 'warn'
					? tokenColor('status.warn')
					: tokenColor('text.muted'),
	}
}

/**
 * Place the rows of the agents a saved conversation launched, once its saved
 * children are known. A marker left by the projection says which turn's
 * agents go where; a marker whose agents are not (yet) known stays.
 */
export function withSavedAgentRows(
	rows: readonly TranscriptMessage[],
	agents: readonly SubagentActivity[],
	nextId: () => string,
	calls = true,
): readonly TranscriptMessage[] {
	if (!rows.some((row) => row.agentTurnId !== undefined)) return rows
	let changed = false
	const out: TranscriptMessage[] = []
	for (const row of rows) {
		if (row.agentTurnId === undefined) {
			out.push(row)
			continue
		}
		const { agentTurnId: _marker, ...plain } = row
		const mine = agents.filter(
			(agent) => agent.workflowId === row.agentTurnId && !isWorkflowRunAgent(agent),
		)
		if (mine.length === 0) {
			out.push(row)
			continue
		}
		changed = true
		out.push(plain)
		const batches = new Map<string, SubagentActivity[]>()
		for (const agent of mine) {
			const members = batches.get(agent.batchId) ?? []
			members.push(agent)
			batches.set(agent.batchId, members)
		}
		for (const members of batches.values()) {
			const first = members[0]
			if (!first) continue
			const blocked = new Set(blockedAgents(members, calls))
			if (first.workflow === DEFAULT_AGENT_WORKFLOW) {
				for (const row of settledBatchRows(members, calls)) out.push(agentRowFor(row, nextId))
			}
			for (const agent of members) {
				if (!['completed', 'failed', 'cancelled'].includes(agent.status)) continue
				if (blocked.has(agent)) continue
				for (const done of agentCompletionRows(agent, undefined, calls))
					out.push(agentRowFor(done, nextId))
			}
		}
		for (const workflow of settledWorkflows(mine)) {
			out.push(agentRowFor(workflowClosingRow(workflow), nextId))
		}
	}
	return changed ? numberDetailRows(out) : rows
}
