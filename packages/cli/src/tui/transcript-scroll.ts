/**
 * The scrollable transcript view: rows, follow state and the one-line hint.
 *
 * The conversation itself goes to the terminal's own scrollback and stays
 * there. This view is the opt-in alternative for an operator who wants to page
 * back through it inside the app: a full-height box in the live region (not
 * the alternate screen) that shows a window of the same rows.
 *
 * The state is deliberately small. The view only exists while the operator is
 * reading older rows, so "following the latest" is the absence of the view:
 * reaching the bottom, or asking for it, closes it. Everything here is a pure
 * function so the behaviour can be driven without a terminal or a clock.
 */

import {
	SHELL_RESULT_INDENT,
	renderedDetailLines,
	renderedDiffRows,
	renderedShellRows,
} from './Transcript.js'
import { contentColorForRole, glyphColorForRole, glyphForRole } from './Transcript.js'
import { attachmentLine } from './attachment-rows.js'
import { type ContextView, formatTokens } from './context-grid.js'
import { viewRowText } from './diff-view.js'
import { fitHintPlain } from './hint-fit.js'
import { type HintWords, NO_NEWS, type News, newOutputHint } from './new-output.js'
import { commandRows, hintRows } from './read-search-group.js'
import { laterReplyBlocks } from './reply-mark.js'
import { plainOf, sgrSpans, wrapColoured } from './sgr-colour.js'
import { truncateChoiceText, wrapChoiceText } from './terminal-choice-text.js'
import { terminalDisplayText } from './terminal-display.js'
import { paint, rowTints, theme } from './theme.js'
import { EXPAND_HINT } from './truncation.js'
import type { TranscriptMessage } from './types.js'

/** One physical row of the scroll view. */
export interface ScrollRow {
	readonly glyph: string
	readonly glyphColor: string
	readonly text: string
	readonly color: string
	/** The quiet background behind the row: the person's own message. Never part of `text`. */
	readonly tint?: string
	/** A command a group folded and lists under its line. */
	readonly command?: true
	/** The row the expand hint stands in, built as the hint and not read from text. */
	readonly hint?: true
	/** The glyph is the reply's plain round mark: drawn in its colour, not bold. */
	readonly plainMark?: true
	/** The row's own styling (a change's filled rows); `text` is the same row as plain characters. */
	readonly spans?: readonly ScrollSpan[]
}

/** A run of a row drawn in one style. */
export interface ScrollSpan {
	readonly text: string
	readonly color?: string
	/** The fill behind the run. */
	readonly background?: string
}

/** Columns the glyph gutter takes, as in the live transcript. */
const GUTTER = 2

/** The columns a change's body hangs in, under the result's `⎿`. */
const DIFF_HANG = SHELL_RESULT_INDENT

/** The columns the `⎿` and its two spaces take before a listed command. */
const COMMAND_HANG = 3

/**
 * The rows the view shows, oldest first.
 *
 * Messages are laid out the way the live transcript lays them out: a glyph
 * gutter with the text hanging under it, one blank row between entries, and a
 * `⎿` result hugging the call above it. Reply text is shown as written rather
 * than rendered as Markdown, so the row count never depends on a parser.
 */
export function transcriptScrollRows(
	messages: readonly TranscriptMessage[],
	pending: TranscriptMessage | null,
	pendingAt: number | undefined,
	columns: number,
): readonly ScrollRow[] {
	const at = Math.min(Math.max(pendingAt ?? messages.length, 0), messages.length)
	const ordered = pending ? [...messages.slice(0, at), pending, ...messages.slice(at)] : messages
	const width = scrollTextWidth(columns)
	const rows: ScrollRow[] = []
	const later = laterReplyBlocks(ordered)
	ordered.forEach((message, index) => {
		const block = messageScrollRows(message, index > 0, width, { later: later[index] ?? false })
		if (rows.length > 0 && block.gap) rows.push(block.gap)
		rows.push(...block.rows)
	})
	return rows
}

/** Columns left for text once the glyph gutter is taken. */
export function scrollTextWidth(columns: number): number {
	return Math.max(4, Math.floor(columns) - GUTTER)
}

/**
 * A group still open is drawn with its expand hint, as the normal transcript
 * draws it: the settled row carries the hint as its meta, the open one does not
 * yet, so the hint is given to it here.
 */
export function withLiveHint(message: TranscriptMessage): TranscriptMessage {
	if (!message.group || message.shell !== undefined || message.pending !== true) return message
	if (message.meta !== undefined || message.detailExpanded) return message
	return { ...message, meta: EXPAND_HINT }
}

/** The text a message's first rows show, before it is wrapped. */
export function scrollBodyText(message: TranscriptMessage, hint?: string, width?: number): string {
	if (message.statusRows) {
		return message.statusRows.map(([label, value]) => `${label}  ${value}`).join('\n')
	}
	const text = `${message.content.length > 0 ? message.content : message.pending ? '…' : ''}${
		message.meta ? ` · ${saying(terminalDisplayText(message.meta), hint)}` : ''
	}`
	// With the width known, a hint that would be cut across two rows moves whole.
	return width === undefined ? text : fitHintPlain(text, width)
}

/**
 * A meta with the expand hint worded as `hint` says. The hint is the end of a
 * meta; the same words inside it are text and stay as they are.
 */
function saying(meta: string, hint: string | undefined): string {
	if (hint === undefined || !meta.endsWith(EXPAND_HINT)) return meta
	return `${meta.slice(0, -EXPAND_HINT.length)}${hint}`
}

export interface ScrollRowsOptions {
	/** The wording of the expand hint, when it is not the default. */
	readonly hint?: string
	/** A later text block of a reply that already showed its mark: the mark column stays blank. */
	readonly later?: boolean
}

/** One message's rows, and the blank row that goes above them when something precedes. */
export interface MessageScrollRows {
	/** The message carries the expand hint: a folded body is behind it. */
	readonly hinted: boolean
	readonly gap: ScrollRow | null
	readonly rows: readonly ScrollRow[]
}

/**
 * The rows of one message at a text width from `scrollTextWidth`. `hasPrev` is
 * whether any message precedes it: the blank row above an entry depends on
 * nothing else, which is what lets a caller keep the result per message.
 */
export function messageScrollRows(
	asked: TranscriptMessage,
	hasPrev: boolean,
	width: number,
	options: ScrollRowsOptions = {},
): MessageScrollRows {
	if (asked.contextView) {
		// `/context` is drawn as the transcript draws it, grid and legend side by
		// side, not as its plain-text copy.
		const glyphColor = glyphColorForRole(asked.role)
		const color = contentColorForRole(asked.role)
		return {
			hinted: false,
			gap: hasPrev ? { glyph: ' ', glyphColor, text: '', color } : null,
			rows: contextViewRows(asked.contextView, width + GUTTER, glyphColor),
		}
	}
	const message = withLiveHint(asked)
	const replyMark = message.role === 'assistant' && message.glyph === undefined
	const glyph =
		replyMark && options.later === true ? ' ' : (message.glyph ?? glyphForRole(message.role))
	const glyphColor =
		paint(message.glyphColor) ??
		(glyph === '⎿' ? theme.text.muted : glyphColorForRole(message.role))
	const color = paint(message.contentColor) ?? contentColorForRole(message.role)
	const joined = scrollBodyText(message, options.hint, width)
	const body = wrapChoiceText(joined, width)
	// An attachment is one quiet row, cut to the width rather than wrapped.
	const attachmentRows = message.statusRows
		? []
		: (message.attachments ?? []).map((row) =>
				truncateChoiceText(terminalDisplayText(attachmentLine(row)), width + GUTTER),
			)
	// The lines worded as asked, beside the same lines worded as always: the
	// ones that differ are the hint's own rows, whatever text a body quotes.
	const plainLines = message.statusRows ? [] : renderedDetailLines(message)
	const wordedLines =
		message.statusRows || options.hint === undefined
			? plainLines
			: renderedDetailLines(message, undefined, options.hint)
	// A command's rows keep the colour the output was printed in, as styled runs.
	const shellRows = message.statusRows ? null : renderedShellRows(message, undefined, options.hint)
	const plainShellRows =
		shellRows && options.hint !== undefined ? renderedShellRows(message) : shellRows
	// A change is painted as the transcript paints it: its own rows, fitted to
	// the width, with the fill and the colours, not wrapped as plain text.
	const columns = width + GUTTER
	const drawn = message.statusRows ? null : renderedDiffRows(message, columns)
	const drawnWorded =
		drawn && options.hint !== undefined ? renderedDiffRows(message, columns, options.hint) : drawn
	const detail: { text: string; hint: boolean; spans?: readonly ScrollSpan[] }[] =
		message.statusRows
			? []
			: [
					...attachmentRows.map((text) => ({ text, hint: false })),
					...(drawn
						? drawn.map((row, i) => {
								const worded = drawnWorded?.[i] ?? row
								const indent = ' '.repeat(DIFF_HANG)
								const spans: ScrollSpan[] = [
									{ text: indent },
									...worded.map((seg) => ({
										text: terminalDisplayText(seg.text),
										...(seg.fg || seg.dim ? { color: seg.fg ?? theme.text.muted } : {}),
										...(seg.bg ? { background: seg.bg } : {}),
									})),
								]
								const text = spans.map((span) => span.text).join('')
								return { text, hint: viewRowText(worded) !== viewRowText(row), spans }
							})
						: shellRows
							? shellRows.flatMap((row, i) => {
									const plainRow = plainShellRows?.[i]
									const hinted =
										plainRow !== undefined && plainOf(plainRow.text) !== plainOf(row.text)
									return shellRowDetail(row.text, width + GUTTER, hinted)
								})
							: wordedLines.flatMap((line, i) =>
									wrapChoiceText(
										fitHintPlain(line.length > 0 ? line : ' ', width + GUTTER),
										width + GUTTER,
									).map((text) => ({
										text,
										hint: line !== plainLines[i],
									})),
								)),
				]
	const hinted = (message.meta?.endsWith(EXPAND_HINT) ?? false) || detail.some((line) => line.hint)
	const rows: ScrollRow[] = []
	const tint = message.role === 'user' && glyph === '›' ? rowTints()?.user : undefined
	body.forEach((text, i) => {
		rows.push({
			glyph: i === 0 ? glyph : ' ',
			glyphColor,
			text,
			color,
			...(replyMark && i === 0 ? { plainMark: true as const } : {}),
			...(tint !== undefined ? { tint } : {}),
		})
	})
	// The commands a group folded, one row each, as the live transcript lists them.
	if (message.group && message.shell === undefined && !message.detailExpanded) {
		// While the group is open, the newest item it started goes under them.
		const newest = message.pending
			? hintRows(message.group).flatMap((line) =>
					wrapChoiceText(terminalDisplayText(line), Math.max(4, width - COMMAND_HANG)),
				)
			: []
		const listed = [...commandRows(message.group, width - COMMAND_HANG), ...newest]
		listed.forEach((line, i) => {
			rows.push({
				glyph: ' ',
				glyphColor,
				text: `${i === 0 ? '⎿' : ' '}  ${terminalDisplayText(line)}`,
				color: theme.text.muted,
				command: true,
			})
		})
	}
	for (const { text, hint, spans } of detail) {
		rows.push({
			glyph: ' ',
			glyphColor,
			text: text.trimStart() ? text : '',
			color: theme.text.muted,
			...(spans && text.trimStart() ? { spans } : {}),
			...(hint ? { hint: true as const } : {}),
		})
	}
	const wantsGap = hasPrev && glyph !== '⎿'
	return { hinted, gap: wantsGap ? { glyph: ' ', glyphColor, text: '', color } : null, rows }
}

/**
 * One row of a command's output for the scroll view: indented under the
 * result, wrapped to the width, each wrapped row a run per colour it was
 * printed in. A row with no colour is the plain text it always was.
 */
function shellRowDetail(
	text: string,
	columns: number,
	hint: boolean,
): { text: string; hint: boolean; spans?: readonly ScrollSpan[] }[] {
	const indent = ' '.repeat(SHELL_RESULT_INDENT)
	const room = Math.max(4, columns - SHELL_RESULT_INDENT)
	const wrap = (plain: string): string[] => [
		...wrapChoiceText(fitHintPlain(plain.length > 0 ? plain : ' ', room), room),
	]
	if (!text.includes('\u001b')) {
		return wrap(text).map((row) => ({ text: `${indent}${row}`, hint }))
	}
	return wrapColoured(text, wrap).map((row) => {
		const spans: ScrollSpan[] = [
			{ text: indent },
			...sgrSpans(row).map((span) => ({
				text: span.text,
				...(span.style.fg ? { color: span.style.fg } : {}),
				...(span.style.bg ? { background: span.style.bg } : {}),
			})),
		]
		return { text: spans.map((span) => span.text).join(''), hint, spans }
	})
}

/** Spans cut to `columns` characters, the last one shortened with an ellipsis. */
function fitSpans(spans: readonly ScrollSpan[], columns: number): ScrollSpan[] {
	const out: ScrollSpan[] = []
	let used = 0
	for (const span of spans) {
		const room = columns - used
		if (room <= 0) break
		if (span.text.length <= room) {
			out.push(span)
			used += span.text.length
			continue
		}
		out.push({ ...span, text: truncateChoiceText(span.text, room) })
		break
	}
	return out
}

/**
 * The rows of a `/context` view, laid out as its live row draws it: the grid
 * of cells with the legend beside it, then the window and cache notes, the
 * lists, the suggestions and the notes. Spans carry the colours; the scroll
 * view has no bold or dim, so a dim text is drawn in the muted colour.
 */
export function contextViewRows(
	view: ContextView,
	columns: number,
	glyphColor: string,
): ScrollRow[] {
	const muted = theme.text.muted
	const primary = theme.text.primary
	const rows: ScrollRow[] = []
	const line = (spans: readonly ScrollSpan[]): void => {
		const fitted = fitSpans([{ text: ' ' }, ...spans], columns)
		const text = fitted.map((span) => span.text).join('')
		rows.push({ glyph: ' ', glyphColor, text, color: primary, spans: fitted })
	}
	const blank = (): void => {
		rows.push({ glyph: ' ', glyphColor, text: '', color: primary })
	}
	const shown = (text: string): string => terminalDisplayText(text)
	line([{ text: 'Context usage', color: primary }])
	if (view.overLimit) line([{ text: shown(view.overLimit), color: theme.status.error }])
	const right: ScrollSpan[][] = [
		...(view.model ? [[{ text: shown(view.model), color: muted }]] : []),
		[{ text: shown(view.usage), color: muted }],
		[],
		[{ text: 'Estimated usage by category', color: muted }],
		...view.legend.map((entry) => [
			{ text: `${entry.glyph} `, color: entry.dimGlyph ? muted : (paint(entry.color) ?? muted) },
			{ text: `${shown(entry.name)}: `, color: entry.dimName ? muted : primary },
			{ text: shown(entry.value), color: muted },
		]),
	]
	const gridColumns = (view.cells[0]?.length ?? 0) * 2
	const height = Math.max(view.cells.length, right.length)
	for (let index = 0; index < height; index += 1) {
		const cells = view.cells[index]
		const left: ScrollSpan[] = cells
			? cells.map((cell) => ({
					text: `${cell.glyph} `,
					color: cell.dim ? muted : (paint(cell.color) ?? muted),
				}))
			: [{ text: ' '.repeat(gridColumns) }]
		line([...left, ...(gridColumns > 0 ? [{ text: '  ' }] : []), ...(right[index] ?? [])])
	}
	if (view.windowNote) {
		blank()
		line([
			{ text: shown(view.windowNote.label), color: primary },
			{ text: shown(view.windowNote.value), color: muted },
		])
	}
	if (view.cacheNote) {
		if (!view.windowNote) blank()
		line([
			{ text: shown(view.cacheNote.label), color: primary },
			{ text: shown(view.cacheNote.value), color: muted },
		])
	}
	for (const section of view.sections) {
		blank()
		line([
			{ text: shown(section.title), color: primary },
			{ text: ` · ${shown(section.hint)}`, color: muted },
		])
		for (const group of section.groups) {
			if (group.heading) line([{ text: shown(group.heading), color: muted }])
			group.items.forEach((item, index) => {
				line([
					{ text: index === group.items.length - 1 ? '└ ' : '├ ', color: muted },
					{ text: shown(item.label), color: primary },
					{ text: `: ${shown(item.value)}`, color: muted },
				])
			})
		}
	}
	if (view.suggestions.length > 0) {
		blank()
		line([{ text: 'Suggestions', color: primary }])
		for (const suggestion of view.suggestions) {
			line([
				{
					text: suggestion.level === 'warning' ? '⚠ ' : 'ℹ ',
					color: suggestion.level === 'warning' ? theme.status.warn : muted,
				},
				{ text: shown(suggestion.title), color: primary },
				...(suggestion.savings > 0
					? [{ text: ` → save ~${formatTokens(suggestion.savings)}`, color: muted }]
					: []),
			])
			line([{ text: `  ${shown(suggestion.detail)}`, color: muted }])
		}
	}
	if (view.notes && view.notes.length > 0) {
		blank()
		for (const note of view.notes) line([{ text: shown(note), color: muted }])
	}
	return rows
}

/** Where the view sits. `top` is the first visible row. */
export interface ScrollState {
	readonly top: number
	/** New output arrived below the window since the operator last saw the end. */
	readonly unseen: boolean
	/** What the end of the transcript looked like when `unseen` was last decided. */
	readonly signature: string
}

/** Outcome of an input: stay in the view at a new position, or return to the latest. */
export type ScrollResult = ScrollState | 'latest'

export type ScrollMove = 'page-up' | 'page-down' | 'line-up' | 'line-down' | 'top' | 'bottom'

/** The first row of the last page: the highest `top` that still shows the end. */
export function lastTop(total: number, height: number): number {
	return Math.max(0, total - height)
}

/** A cheap fingerprint of the end of the transcript, so a change can be told from none. */
export function endSignature(rows: readonly ScrollRow[]): string {
	const last = rows.at(-1)
	return `${rows.length}:${last?.text ?? ''}`
}

/**
 * Open the view one page above the end, or decline when everything already fits
 * (there is nothing above to read, and the terminal's own scrollback has it).
 */
export function openScroll(rows: readonly ScrollRow[], height: number): ScrollState | null {
	const total = rows.length
	if (total <= height) return null
	return {
		top: Math.max(0, lastTop(total, height) - pageSize(height)),
		unseen: false,
		signature: endSignature(rows),
	}
}

/** A page is one row less than the window, so the row at the edge stays in view. */
export function pageSize(height: number): number {
	return Math.max(1, height - 1)
}

/**
 * Apply a movement. Moving down to or past the last page resumes following on
 * its own, which closes the view; there is no separate "stay at the bottom".
 */
export function moveScroll(
	state: ScrollState,
	move: ScrollMove,
	total: number,
	height: number,
): ScrollResult {
	const max = lastTop(total, height)
	const page = pageSize(height)
	let top = state.top
	switch (move) {
		case 'page-up':
			top -= page
			break
		case 'page-down':
			top += page
			break
		case 'line-up':
			top -= 1
			break
		case 'line-down':
			top += 1
			break
		case 'top':
			top = 0
			break
		case 'bottom':
			return 'latest'
	}
	if (top >= max) return 'latest'
	return { ...state, top: Math.max(0, top) }
}

/**
 * Reconcile the view with the transcript as it is now. Called whenever the
 * rows change.
 *
 * The window does not move when output arrives: it is anchored to the row it
 * shows, so what is being read stays put. New output below sets `unseen` (a
 * flag, not a count); the end coming into view clears it, and being at the end
 * is the same as following, so the view closes.
 */
export function syncScroll(
	state: ScrollState,
	rows: readonly ScrollRow[],
	height: number,
): ScrollResult {
	const total = rows.length
	const max = lastTop(total, height)
	if (state.top >= max) return 'latest'
	const signature = endSignature(rows)
	return {
		top: state.top,
		unseen: state.unseen || signature !== state.signature,
		signature,
	}
}

/** What the scroll-back box calls the move and the key that makes it. */
export const FOLLOW_WORDS: HintWords = { long: 'Back to bottom', short: 'Bottom', key: 'esc' }

/**
 * The single hint row above the composer: the first label that fits, so it
 * shortens before it ever wraps. Null only when not even the arrow fits. With a
 * flag for `news` it says only that there is new activity; with the count it
 * says how many replies (see `new-output.ts`, which the fullscreen hint shares).
 */
export function followHint(columns: number, news: boolean | News): string | null {
	const told: News =
		typeof news === 'boolean' ? (news ? { count: 0, grown: false, activity: true } : NO_NEWS) : news
	return newOutputHint(columns, told, FOLLOW_WORDS)
}
