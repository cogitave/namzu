import type { AcpSessionUpdate } from '@namzu/sdk'
import type { JobView } from '../shared/protocol.js'
import { backgroundNote, movedByLimitText } from './background-tasks-model.js'
import type { StreamText } from './tool-transcript-presentation.js'

/**
 * What a finished shell command shows under its headline, as the terminal's shell cell does: the first
 * lines of what it printed, stderr in the error colour, how it ended once, and a plain note when there
 * is nothing else to say. Built from typed fields, never from the model's text.
 */
export interface ShellCellData {
	stdout?: StreamText
	stderr?: StreamText
	/** The command ended badly: its preview is longer. */
	failed: boolean
	command?: string
	clipped?: boolean
	/** How it ended, once: "Exit code 3", "Timed out", "Stopped before it finished". */
	status?: string
	/** The command was handed to a background job. */
	background?: true
	/** That job, so the row can say what it is doing now. */
	jobId?: string
	/** The time limit that sent the command to the background, in milliseconds. */
	timeLimitMs?: number
	/** Output that is not text, in a sentence. */
	notice?: string
}

/** Lines of a stream shown before "+N lines"; a failed command shows more. */
export const SHELL_PREVIEW_LINES = 3
export const SHELL_FAILURE_LINES = 10

export interface ShellLine {
	text: string
	tone: 'out' | 'err' | 'gap'
}

export interface ShellCellRows {
	lines: ShellLine[]
	/** Output lines the preview leaves out; 0 when it shows everything. */
	hidden: number
	/** The words under the output: how it ended, "(No output)", or where it runs. */
	note?: string
	noteTone?: 'dim' | 'err'
	/** A second line of the note: why the command went to the background. */
	extraNote?: string
}

function split(text: string | undefined): string[] {
	return text ? text.split('\n') : []
}

function streamLines(
	stream: StreamText | undefined,
	tone: 'out' | 'err',
	limit: number,
	expanded: boolean,
	/** A command that ended badly shows the end of what it printed: that is where the reason is. */
	fromEnd = false,
): { lines: ShellLine[]; hidden: number } {
	if (!stream) return { lines: [], hidden: 0 }
	const head = split(stream.head)
	const tail = split(stream.tail)
	if (expanded) {
		return {
			lines: [
				...head.map((text) => ({ text, tone })),
				...(stream.omitted > 0
					? [
							{
								text: `… ${stream.omitted.toLocaleString('en')} lines not shown`,
								tone: 'gap' as const,
							},
						]
					: []),
				...tail.map((text) => ({ text, tone })),
			],
			hidden: 0,
		}
	}
	const total = Math.max(stream.total, head.length + tail.length + stream.omitted)
	if (fromEnd) {
		// The window keeps the last lines in `tail` when the output was cut, else all of it is in `head`.
		const last = (tail.length > 0 ? tail : head).slice(-limit)
		return { lines: last.map((text) => ({ text, tone })), hidden: Math.max(0, total - last.length) }
	}
	// One hidden line would cost a row to say so, so it is simply shown.
	const take = total - limit === 1 && head.length > limit ? limit + 1 : limit
	const shown = head.slice(0, take)
	return { lines: shown.map((text) => ({ text, tone })), hidden: Math.max(0, total - shown.length) }
}

export function shellCellRows(
	cell: ShellCellData,
	expanded: boolean,
	/** The command's background job as last read; absent while the jobs are unknown or the job is gone. */
	job?: JobView,
): ShellCellRows {
	const limit = cell.failed ? SHELL_FAILURE_LINES : SHELL_PREVIEW_LINES
	const out = streamLines(cell.stdout, 'out', limit, expanded, cell.failed)
	const err = streamLines(cell.stderr, 'err', limit, expanded, cell.failed)
	const lines = [...out.lines, ...err.lines]
	const hidden = out.hidden + err.hidden
	if (cell.notice) return { lines: [], hidden: 0, note: cell.notice, noteTone: 'dim' }
	if (cell.background) {
		const state = backgroundNote(job)
		return {
			lines,
			hidden,
			note: state.text,
			noteTone: state.tone,
			...(cell.timeLimitMs ? { extraNote: movedByLimitText(cell.timeLimitMs) } : {}),
		}
	}
	if (cell.status) return { lines, hidden, note: cell.status, noteTone: 'err' }
	if (lines.length === 0) return { lines, hidden, note: '(No output)', noteTone: 'dim' }
	return { lines, hidden }
}

export type ShellOutputWindow = NonNullable<
	NonNullable<Extract<AcpSessionUpdate, { kind: 'tool_call' }>['progress']>['output']
>

export function liveShellRows(output: ShellOutputWindow): ShellCellRows {
	const lines: ShellLine[] = []
	for (const [stream, tone] of [
		[output.stdout, 'out'],
		[output.stderr, 'err'],
	] as const) {
		if (stream.omitted > 0)
			lines.push({
				tone: 'gap',
				text: `… ${stream.omitted.toLocaleString('en')} earlier lines not shown`,
			})
		for (const text of stream.lines) lines.push({ tone, text })
	}
	return { lines, hidden: 0 }
}

export function shellOutputClipped(cell: ShellCellData): boolean {
	return Boolean(cell.stdout?.omitted || cell.stderr?.omitted || cell.clipped)
}
