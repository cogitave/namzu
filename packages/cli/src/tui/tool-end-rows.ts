import { isBackgroundLaunch } from '../integrations/workflows/notice.js'
import { WORKFLOW_TOOL_NAME, workflowLaunchNote } from '../integrations/workflows/offering.js'
import type { AgentEvent } from './agent.js'
import { type AskedQuestion, questionOutcome } from './answered-questions.js'
import { connectorToolLabel, plainConnectorSummary } from './connector-label.js'
import { conversationEvidenceView } from './conversation-evidence-view.js'
import { type ProposedChange, proposedBody } from './diff-rows.js'
import { spansText } from './diff-view.js'
import { GENERATE_IMAGE_TOOL, generatedImageRows } from './generated-image-rows.js'
import { commandSection } from './group-rows.js'
import { modelCatalogueView } from './model-catalogue-view.js'
import { EMPTY_GROUP, type FoldOp, foldOp, groupText } from './read-search-group.js'
import { type ShellOutput, shellCommandFull, shellCommandHeader } from './shell-cell.js'
import { isTaskTool } from './task-activity.js'
import { tokenColor } from './theme.js'
import { TURN_STOPPED_LINE, declinedLine } from './tidy-tool-output.js'
import { firstLineOf, toolFailureText } from './tool-failure-text.js'
import { EXPAND_HINT } from './truncation.js'
import type { TranscriptMessage } from './types.js'
import { settledElapsed } from './units.js'
import { type WebActivity, webCallTitle, webSettledLine } from './web-activity.js'

/**
 * The rows a finished tool call leaves in the transcript.
 *
 * This is the one place those rows are decided. The live run calls it as each
 * call ends, and a resumed conversation calls it for every call it saved, so
 * a change to how a read, an edit, a command or a search is drawn reaches both
 * without a second edit.
 */

export type ToolEndEvent = Extract<AgentEvent, { kind: 'tool-end' }>

/** What the call's start said, kept until it ends. */
export interface ToolEndStart {
	readonly label: string
	readonly detail?: readonly string[]
	readonly command?: string
	readonly web?: WebActivity
	readonly activity?: 'exploration'
	/** The call only looks; it folds into a counted line with its neighbours. */
	readonly fold?: FoldOp
	/** What an edit or write asked for, drawn dimmed if the person refuses it. */
	readonly proposed?: ProposedChange
	/** The questions a question call asked, where the call is known (a resumed conversation), to read an older receipt by. */
	readonly asked?: readonly AskedQuestion[]
}

/** One row to add, in the order of `pushMessage`'s arguments that matter. */
export type ToolRow = Pick<TranscriptMessage, 'role' | 'content'> &
	Partial<
		Pick<
			TranscriptMessage,
			| 'glyph'
			| 'glyphColor'
			| 'contentColor'
			| 'spans'
			| 'box'
			| 'meta'
			| 'detail'
			| 'activity'
			| 'shell'
			| 'diff'
			| 'group'
			| 'pending'
		>
	>

export type ToolEndRows =
	/** Add these rows. */
	| { readonly kind: 'rows'; readonly rows: readonly ToolRow[] }
	/** The task checklist owns this result; the caller writes (or skips) its block. */
	| { readonly kind: 'task-block' }
	/** Nothing to add. */
	| { readonly kind: 'none' }

export interface ToolEndContext {
	/** How long the call took, when known; the default row shows it. */
	readonly elapsedMs?: number
	/** Whether the model's plan has items, so a task listing refreshes the block instead of a row. */
	readonly hasPlan: boolean
	/** The working folder, to find where a refused edit would have landed. */
	readonly cwd?: string
	/** The person stopped the turn at this call's question; it was not answered No. */
	readonly stoppedByPerson?: boolean
	/** The workflow size guideline the person configured (never the default), named under a workflow's launch row. */
	readonly workflowSizeGuideline?: string
}

/** Tools headed under another name: an edit is an `Update`. */
const DISPLAY_NAMES: Readonly<Record<string, string>> = { edit: 'Update' }

/**
 * A call's label: the tool name title-cased, then its most identifying
 * argument, as `Bash(ls -la)` or `Read(file.ts)`. A bare tool name in a
 * transcript of forty calls says nothing about which one this was. An edit
 * reads `Update(file.ts)`.
 */
export function formatToolCall(toolName: string, summary: string, standalone = false): string {
	if (standalone) return summary
	// A connector's tool reads `slack · post(hello)`: its server and tool, then a few
	// words of what it was asked, never the wire name or the raw input.
	if (toolName.startsWith('mcp__')) {
		const label = connectorToolLabel(toolName)
		const plain = plainConnectorSummary(summary)
		return plain.length > 0 ? `${label}(${plain})` : label
	}
	const words = toolName.replace(/[_-]+/g, ' ')
	const display =
		DISPLAY_NAMES[toolName.toLowerCase()] ??
		(words.length > 0 ? words[0]?.toUpperCase() + words.slice(1) : words)
	return summary.length > 0 ? `${display}(${summary})` : display
}

/** A failure line without the interpreter's error name (`Error: `, `TypeError: `) in front of the sentence. */
export function withoutErrorName(text: string): string {
	return text.replace(/^(?:[A-Za-z]*Error:\s*)+/, '')
}

/** An error message drawn as the tool wrote it: error colour, ten lines, then the fold. */
function failureBody(lines: readonly string[], folded?: readonly string[]): ShellOutput {
	return { stdout: [], stderr: lines, failed: true, byLine: true, ...(folded ? { folded } : {}) }
}

/** What a start says the call is to the fold; a view that only says it explores counts as a read. */
function foldOf(start: ToolEndStart | undefined): FoldOp | undefined {
	if (start?.fold) return start.fold
	return start?.activity === 'exploration' ? { kind: 'read', key: start.label } : undefined
}

/**
 * The rows of a failed call that has no look of its own.
 *
 * A failure the kernel classed reads as one short sentence (dim when it is
 * advice, red when it is a fault) with the tool's own message behind ctrl+o.
 * Any other failure is the tool's message itself: `Error: <text>` in the error
 * colour, ten lines, then how many more ctrl+o shows. A schema failure reads
 * `Invalid tool parameters` until expanded.
 */
function failedCallRows(event: ToolEndEvent, start: ToolEndStart | undefined): readonly ToolRow[] {
	const head: ToolRow = {
		role: 'tool',
		content: headOf(event, start),
		glyph: '●',
		glyphColor: tokenColor('status.error'),
	}
	// A result that carried no text says what the summary said.
	const said = event.output ?? (event.summary.length > 0 ? event.summary : undefined)
	const full = toolFailureText(said, true).split('\n')
	if (event.plainFailure !== undefined) {
		return [
			head,
			{
				role: 'tool',
				content: event.plainFailure,
				glyph: '⎿',
				contentColor:
					event.plainFailureTone === 'muted'
						? tokenColor('text.muted')
						: tokenColor('status.error'),
				// A call that never started has nothing behind its sentence.
				...(said !== undefined && said.trim().length > 0 && event.plainFailure !== TURN_STOPPED_LINE
					? { detail: full, meta: EXPAND_HINT, activity: 'agent-result' as const }
					: {}),
			},
		]
	}
	const text = toolFailureText(said, false)
	const lines = text.split('\n')
	return [
		{
			...head,
			detail: full,
			shell: failureBody(full, text !== full.join('\n') ? lines : undefined),
		},
	]
}

/** The words a call is headed with when its start was never seen. */
function headOf(event: ToolEndEvent, start: ToolEndStart | undefined) {
	return start?.label ?? formatToolCall(event.toolName, event.summary)
}

/**
 * The header rows of the calls an interrupt cuts off, in start order: the same
 * `● Bash(…)` a finished call leaves, so the interruption line is a result under
 * its call. A call that is only a question, a fold member or a wait has no row here.
 */
export function interruptedCallHeads(
	tools: readonly {
		readonly label: string
		readonly queued?: true
		readonly fold?: unknown
		readonly waitingOn?: string
	}[],
): readonly ToolRow[] {
	return tools
		.filter((tool) => tool.queued === undefined && tool.fold === undefined && !tool.waitingOn)
		.map((tool) => ({
			role: 'tool' as const,
			content: tool.label,
			glyph: '●',
			glyphColor: tokenColor('text.muted'),
		}))
}

/** Rows for a finished call, from the branches that need nothing but the call and its result. */
/** The receipts `send_message` gives for a message to a teammate and for a request to stop one. */
const TEAM_SEND_RECEIPT = /^(?:Message sent to teammate|Shutdown requested of teammate) /u

export function toolEndRows(
	event: ToolEndEvent,
	start: ToolEndStart | undefined,
	ctx: ToolEndContext,
): ToolEndRows {
	const rows = (list: readonly ToolRow[]): ToolEndRows => ({ kind: 'rows', rows: list })
	if (event.toolName === GENERATE_IMAGE_TOOL && !event.declined && !event.cancelled) {
		const drawn = generatedImageRows(event.output, event.isError)
		if (drawn) return rows(drawn)
	}
	// What the lead sent a teammate has its own line (`→ Sent to @one`); the receipt the model reads
	// (`Message sent to teammate one ...`, `Shutdown requested of teammate ...`) adds nothing to it.
	if (
		event.toolName === 'send_message' &&
		!event.isError &&
		!event.declined &&
		!event.cancelled &&
		TEAM_SEND_RECEIPT.test(event.output ?? event.summary ?? '')
	)
		return { kind: 'none' }
	// A question the person answered: one block, `· question → answer` a row, not the receipt the model reads.
	// One set aside to talk over comes back to the model as an error result, and is drawn as declined.
	if (event.toolName === 'ask_user_question' && !event.declined) {
		const outcome = questionOutcome(event.output, event.questions, start?.asked)
		if (
			outcome &&
			outcome.lines.length > 0 &&
			(outcome.kind === 'discussed' ? event.isError : !event.isError)
		) {
			return rows([
				{
					role: 'tool',
					content:
						outcome.kind === 'answered'
							? "Answered Namzu's questions:"
							: "Declined to answer Namzu's questions:",
					glyph: '●',
					...(outcome.kind === 'answered' ? { glyphColor: tokenColor('status.ok') } : {}),
				},
				{ role: 'tool' as const, content: outcome.lines.join('\n'), glyph: '⎿' },
			])
		}
	}
	// A call to a tool that does not exist did no work: it is not counted with the looks.
	const fold = event.unknownTool ? undefined : foldOf(start)
	if (!event.isError && !event.declined && fold) {
		// Preserve the result, including the summary removed from detail by the adapter.
		const raw =
			event.output !== undefined
				? event.output.split('\n')
				: [...(event.summary ? [event.summary] : []), ...(event.detail ?? [])]
		// A command that answered with its status and printed nothing reads as
		// that answer in the detailed transcript, not as "(no output)".
		const answer = event.shell?.note
		const output =
			answer !== undefined && raw.join('').trim().toLowerCase() === '(no output)' ? [answer] : raw
		const state = foldOp(EMPTY_GROUP, { ...fold, hint: undefined })
		const headline = event.headline ?? start?.label ?? headOf(event, start)
		return rows([
			{
				role: 'tool',
				content: groupText(state, false),
				detail: [headline, ...output],
				glyph: ' ',
				glyphColor: tokenColor('text.muted'),
				meta: EXPAND_HINT,
				activity: 'exploration',
				group: state,
			},
		])
	}
	if (event.isError && !event.declined && !event.cancelled && fold) {
		// A look that failed stays in its counted line with the others; the line
		// shows no error, and the detailed transcript shows the call with its error.
		const said = event.output ?? (event.summary.length > 0 ? event.summary : undefined)
		const state = foldOp(EMPTY_GROUP, { ...fold, hint: undefined })
		return rows([
			{
				role: 'tool',
				content: groupText(state, false),
				detail: [start?.label ?? headOf(event, start), ...toolFailureText(said, true).split('\n')],
				glyph: ' ',
				glyphColor: tokenColor('text.muted'),
				meta: EXPAND_HINT,
				activity: 'exploration',
				group: state,
			},
		])
	}
	const web = event.web ?? start?.web
	if (web && !event.isError) {
		// Two rows, the call and what it came to, drawn as `web` activity:
		// consecutive ones sit together and the result list stays behind
		// Ctrl+O.
		const activity: WebActivity = {
			...web,
			...((event.web?.target ?? start?.web?.target)
				? { target: event.web?.target ?? start?.web?.target }
				: {}),
		}
		const durationMs = event.durationMs ?? ctx.elapsedMs
		const output = web.hosted ? undefined : event.output
		const outputLines = output !== undefined ? output.split('\n') : undefined
		return rows([
			{
				role: 'tool',
				content: webCallTitle(activity),
				glyph: '●',
				glyphColor: tokenColor('status.ok'),
				activity: 'web',
			},
			{
				role: 'tool',
				content: webSettledLine(activity, {
					...(durationMs !== undefined ? { durationMs } : {}),
					...(activity.kind === 'fetch' && output !== undefined
						? { bytes: Buffer.byteLength(output, 'utf8') }
						: {}),
				}),
				glyph: '⎿',
				...(outputLines ? { detail: outputLines } : {}),
				...(outputLines && outputLines.length > 0 ? { meta: EXPAND_HINT } : {}),
				activity: 'web',
			},
		])
	}
	if (isTaskTool(event.toolName) && !event.isError) {
		// The task event already wrote the block. A listing refreshes it
		// while there is a plan to show; with none it keeps its own row.
		if (event.toolName !== 'task_list') return { kind: 'none' }
		if (ctx.hasPlan) return { kind: 'task-block' }
		// Its own row, in words: the call's label, and the result's
		// label rather than the model's receipt, which names ids.
		const said = event.resultLabel ?? ''
		return rows([
			{
				role: 'tool',
				content: start?.label ?? formatToolCall(event.toolName, event.summary, true),
				glyph: '●',
				glyphColor: tokenColor('status.ok'),
			},
			...(said.length > 0
				? [
						{
							role: 'tool' as const,
							content: said,
							glyph: '⎿',
						},
					]
				: []),
		])
	}
	if (event.declined) {
		// The person's own No: neither a failure nor a mystery. The model's
		// refusal text is for the model and is not shown. A refused edit shows
		// what it would have changed, dimmed; a refused write shows only that it
		// was declined, since the file it proposed is not something to read.
		const refused =
			start?.proposed?.kind === 'edit' ? proposedBody(start.proposed, ctx.cwd) : undefined
		return rows([
			{
				role: 'tool',
				content: headOf(event, start),
				glyph: '●',
				glyphColor: tokenColor('status.error'),
			},
			{
				role: 'tool',
				content: declinedLine(event.declined.note, ctx.stoppedByPerson === true),
				glyph: '⎿',
				...(refused ? { detail: refused.rows, diff: refused.diff } : {}),
			},
		])
	}
	if (event.cancelled) {
		// A No on the tool's own screen: the person's answer, not a failure.
		return rows([
			{
				role: 'tool',
				content: headOf(event, start),
				glyph: '●',
				glyphColor: tokenColor('text.muted'),
				...(settledElapsed(event.durationMs) !== undefined
					? { meta: settledElapsed(event.durationMs) }
					: {}),
			},
			{ role: 'tool', content: event.resultLabel ?? 'Cancelled', glyph: '⎿' },
		])
	}
	if (
		!event.isError &&
		event.toolName === WORKFLOW_TOOL_NAME &&
		isBackgroundLaunch(event.output ?? '')
	) {
		// The call returned at once and the run goes on in the background.
		// What the model was told (the run's id, how it will hear back) is
		// for the model; the person gets the name and where to manage it.
		return rows([
			{
				role: 'tool',
				content: headOf(event, start),
				glyph: '●',
				glyphColor: tokenColor('accent.assistant'),
			},
			{ role: 'tool', content: workflowLaunchNote(ctx.workflowSizeGuideline), glyph: '⎿' },
		])
	}
	if (event.isError && event.toolName === WORKFLOW_TOOL_NAME && event.output !== undefined) {
		// A script that could not run: the first line of its error, after the
		// failure mark, in the error colour. Nothing is folded behind ctrl+o.
		const said = [`✘ ${firstLineOf(event.output)}`]
		return rows([
			{
				role: 'tool',
				content: headOf(event, start),
				glyph: '●',
				glyphColor: tokenColor('status.error'),
				detail: said,
				shell: failureBody(said),
			},
		])
	}
	if (event.isError && event.toolName.toLowerCase() === 'agent') {
		// A failed agent call: the error text it produced, in the error colour,
		// ten lines and then how many more ctrl+o shows.
		const text = toolFailureText(event.output, false)
		const full = toolFailureText(event.output, true).split('\n')
		const lines = text.split('\n')
		return rows([
			{
				role: 'tool',
				content: headOf(event, start),
				glyph: '●',
				glyphColor: tokenColor('status.error'),
				detail: full,
				shell: failureBody(full, text !== full.join('\n') ? lines : undefined),
			},
		])
	}
	const catalogue =
		!event.isError && event.toolName === 'agent_models' && event.output !== undefined
			? modelCatalogueView(event.output)
			: undefined
	if (catalogue !== undefined) {
		return rows([
			{
				role: 'tool',
				content: catalogue,
				glyph: '●',
				detail: event.output?.split('\n'),
				glyphColor: tokenColor('status.ok'),
				meta: EXPAND_HINT,
				activity: 'catalogue',
			},
		])
	}
	const evidence =
		!event.isError && event.output !== undefined
			? conversationEvidenceView(event.toolName, event.output)
			: undefined
	if (evidence !== undefined) {
		return rows([
			{
				role: 'tool',
				content: evidence.content,
				glyph: '●',
				detail: evidence.detail,
				glyphColor: tokenColor('status.ok'),
				meta: EXPAND_HINT,
				activity: 'evidence',
			},
		])
	}
	if (event.shell && start?.command !== undefined) {
		// One row: the header, and the `⎿` result hung under it. The dot says
		// how it ended; the elapsed time is not repeated per command.
		const failed = event.isError || event.shell.failed
		const command = start.command
		const header = command
			? formatToolCall(event.toolName, shellCommandHeader(command))
			: start.label
		const full = command ? formatToolCall(event.toolName, shellCommandFull(command)) : undefined
		// A tool that failed without an exit status (blocked, refused) has its
		// words in stdout; they read as the error they are.
		const settled: ShellOutput =
			event.isError && event.shell.stderr.length === 0
				? { ...event.shell, stdout: [], stderr: event.shell.stdout, failed: true }
				: { ...event.shell, failed }
		const shell: ShellOutput =
			full !== undefined && full !== header ? { ...settled, fullHeader: full } : settled
		// A command that ended well folds into the line of what ran around it. Not
		// one that failed (its own row, in red, ends the line), was stopped, timed
		// out, was blocked or declined (all of those are errors or `failed`), or
		// moved to the background (it has not finished).
		if (
			!failed &&
			event.toolName === 'bash' &&
			shell.background !== true &&
			command.trim().length > 0
		) {
			const cell = { header, shell }
			const state = foldOp(EMPTY_GROUP, { kind: 'run', command, cell })
			return rows([
				{
					// The row a group of this one command is drawn as; see `groupFields`.
					role: 'tool',
					content: header,
					glyph: '●',
					glyphColor: tokenColor('status.ok'),
					shell,
					group: state,
					detail: [...commandSection(cell)],
				},
			])
		}
		return rows([
			{
				role: 'tool',
				content: header,
				glyph: '●',
				detail: [...settled.stdout, ...settled.stderr],
				glyphColor: failed ? tokenColor('status.error') : tokenColor('status.ok'),
				shell,
			},
		])
	}
	if (event.isError) return rows(failedCallRows(event, start))
	const elapsed = settledElapsed(event.durationMs ?? ctx.elapsedMs)
	const list: ToolRow[] = [
		{
			role: 'tool',
			content: headOf(event, start),
			glyph: '●',
			// The change to a file is drawn once, under its result.
			detail: event.diff ? undefined : start?.detail,
			glyphColor: tokenColor('status.ok'),
			...(elapsed !== undefined ? { meta: elapsed } : {}),
		},
	]
	if (!event.hidden && (event.summary.length > 0 || (event.detail?.length ?? 0) > 0)) {
		list.push({
			role: 'tool',
			content: event.diff?.summary ? spansText(event.diff.summary) : event.summary,
			glyph: '⎿',
			detail: event.detail,
			...(event.diff ? { diff: event.diff } : {}),
		})
	}
	return rows(list)
}
