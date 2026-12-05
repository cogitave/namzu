/**
 * Single-line composer with input history and slash-command autocomplete.
 * Ink `useInput` covers all keys we need; no extra `ink-text-input` dep.
 *
 * Keys: Enter submits/steers (or runs the highlighted command while the
 * autocomplete dropdown is open), tab completes that command or queues the
 * draft, a second Esc clears (the first only offers it) / Esc closes the dropdown, ↑/↓ navigate the dropdown when open
 * else browse history, Ctrl+R/Ctrl+S search history, Ctrl+W rubs out a word,
 * Ctrl+G edits the draft in VISUAL/EDITOR, Alt+Up recalls the latest queued
 * message into an empty composer, Backspace deletes, Alt+W drops or
 * arms the composer trigger nearest the cursor (`./triggers/`).
 */

import type { MessageAttachment } from '@namzu/sdk'
import { Box, type Key, Text, useInput, usePaste, useWindowSize } from 'ink'
import {
	Fragment,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from 'react'
import stringWidth from 'string-width'

import {
	isMacScreenshotPreviewPath,
	loadImageFiles,
	parsePastedImagePaths,
} from '../integrations/clipboard/image-paths.js'
import {
	type ClipboardImage,
	imageFitsProvider,
	readClipboardImage,
} from '../integrations/clipboard/image.js'
import { readClipboardText } from '../integrations/clipboard/text-read.js'
import { currentPathEnvironment } from '../integrations/clipboard/wsl.js'
import type { UserCommand } from '../user-commands/store.js'
import { ArmedWord } from './ArmedWord.js'
import {
	QUEUED_HINT,
	type QueuedHintCount,
	type QueuedHintEpisode,
	nextQueuedHintEpisode,
} from './composer-hints.js'
import { createUndoStack } from './composer-undo.js'
import { fitHints } from './key-hints.js'
import {
	imagePasteKeyName,
	isAction,
	isChordAction,
	isChordLead,
	pressedKeyLabel,
	primaryKeyLabel,
} from './keymap.js'
import { type MentionExtra, activeFileMention, matchMentionSuggestions } from './mentions.js'
import { parseModelSelectionIntent } from './model-selection-intent.js'
import type { Notice } from './notifications.js'
import {
	type ChipRange,
	type PasteRange,
	attachmentChip,
	chipRanges,
	expandChips,
	expandChipsWithRanges,
	isChipPaste,
	keepChipsWhole,
	noteAttachmentNumber,
	numberAttachments,
	pasteChip,
	shiftRanges,
	snapOutOfChip,
	widenOverChips,
} from './paste-chips.js'
import { explainFailure } from './plain-failure.js'
import { type ArgumentMatches, matchSlashArguments } from './slash-argument-completion.js'
import {
	CLI_LOCAL_COMMANDS,
	type SlashCommand,
	argumentHintFor,
	matchSlashCommands,
} from './slashCommands.js'
import {
	capChoiceLines,
	choiceDisplayWidth,
	truncateChoiceText,
	wrapChoiceText,
} from './terminal-choice-text.js'
import { terminalDisplayText } from './terminal-display.js'
import { paint, theme } from './theme.js'
import { tagRow } from './triggers/copy.js'
import {
	type Detection,
	EMPTY_DETECTION,
	type TriggerContext,
	type TriggerHit,
	detectTriggers,
} from './triggers/detect.js'
import {
	type EditOrigin,
	type Span,
	type TriggerOverride,
	applyEdit,
	diffEdit,
	overrideMap,
	replaceAll,
	shiftOverrides,
} from './triggers/provenance.js'
import type { TriggerId, TriggerRegistry } from './triggers/registry.js'
import {
	type VimMode,
	type VimResult,
	type VimState,
	createVimState,
	resetVim,
	vimKeys,
	vimOwnsEscape,
	vimSelection,
} from './vim/index.js'
import { ARM_MS, LeftGesture, REPEAT_MS } from './zoom/gesture.js'

/** The footer notice that offers the second Esc. */
const ESC_CLEAR_KEY = 'escape-again-to-clear'
const STASH_KEY = 'draft-stash'
const WORKSPACES_HINT_KEY = 'workspaces-arm'
const AGENTS_HINT_KEY = 'agents-arm'
const STASH_NOTICE_MS = 3000
const STASH_RESTORED_NOTICE_MS = 5000
/** The second Esc clears inside this window. */
export const ESC_CLEAR_WINDOW_MS = 800
/** The notice outlives the window by 200 ms: a press in between only arms again. */
export const ESC_CLEAR_NOTICE_MS = 1000
/** A second Esc on an empty composer within this long opens the rewind picker. */
export const REWIND_DOUBLE_ESC_MS = 800

/** What the box tells its host about vim mode: the mode, and whether Esc is the box's right now. */
export interface VimIndicator {
	readonly mode: VimMode
	/**
	 * Esc belongs to vim (INSERT, VISUAL, or a command half typed), so the host must not use it
	 * to stop a running turn on this keypress.
	 */
	readonly ownsEscape: boolean
}

/** A key event with nothing pressed, for the keys vim hands back to the box's own handling. */
const BARE_KEY: Key = {
	upArrow: false,
	downArrow: false,
	leftArrow: false,
	rightArrow: false,
	pageDown: false,
	pageUp: false,
	home: false,
	end: false,
	return: false,
	escape: false,
	ctrl: false,
	shift: false,
	tab: false,
	backspace: false,
	delete: false,
	meta: false,
	super: false,
	hyper: false,
	capsLock: false,
	numLock: false,
}

export interface ComposerProps {
	/**
	 * The highest image or document number the conversation has used. A new
	 * attachment is numbered after it, so a number names one attachment for the
	 * life of the conversation.
	 */
	readonly attachmentFloor?: number
	readonly disabled?: boolean
	/** A bounded text editor for a child conversation, without host commands or image attachments. */
	readonly plainText?: boolean
	readonly placeholder?: string
	/** In place of the `❯` mark: who the line is written to (a teammate's `@name`, in its colour). */
	readonly badge?: { readonly text: string; readonly color: string }
	/**
	 * A suggested next message, shown in place of the placeholder while the composer is empty;
	 * Tab puts it in the draft. Typing anything else leaves it unused.
	 */
	readonly promptSuggestion?: string
	/** Keep an operator draft when the host changes which child it displays. */
	readonly onDraftChange?: (draft: Omit<ComposerDraft, 'token'>) => void
	readonly reasoningEffortLevels?: readonly string[]
	readonly onSubmit: (
		value: string,
		attachments: readonly MessageAttachment[] | undefined,
		mode: ComposerSubmitMode,
		meta: SubmitMeta,
	) => void
	readonly history: readonly string[]
	/** Operator-defined commands, offered in the dropdown alongside builtins. */
	readonly userCommands?: readonly UserCommand[]
	/** The command vocabulary actually available in this session. */
	readonly builtins?: readonly SlashCommand[]
	readonly slashServers?: readonly string[]
	readonly loadModelArguments?: (signal: AbortSignal) => Promise<readonly string[]>
	/** Project-relative paths admitted once by App for `@` completion. */
	readonly mentionCandidates?: readonly string[]
	/** Sub-agents and tool-server resources the `@` picker offers beside files. */
	readonly mentionExtras?: readonly MentionExtra[]
	/**
	 * Draw nothing, but stay mounted and keep the draft.
	 *
	 * The permission overlay takes the composer's place on screen. Rendering it
	 * in a ternary against this component unmounted it, and the draft lives in
	 * this component's own state — so a prompt arriving mid-sentence took the
	 * sentence with it, along with any paste chips and pasted images, without
	 * the operator touching a key.
	 */
	readonly hidden?: boolean
	/**
	 * Whether Esc belongs to something more urgent than the draft.
	 *
	 * While a turn runs, the status bar tells the operator that Esc interrupts
	 * it. Both handlers fire on the same keypress, so following that instruction
	 * also cleared the composer — the draft was collateral damage from the
	 * documented way to stop a turn. Esc still clears an idle composer, which is
	 * what it is for when nothing more urgent is happening.
	 */
	readonly escapeInterrupts?: boolean
	/**
	 * Say something to the operator that is not a message to the agent.
	 *
	 * The composer has no transcript of its own, so without this a key it
	 * advertises can fail with nowhere to report it. Optional so the component
	 * stays usable in isolation, but a caller that omits it re-creates the
	 * silence this exists to end.
	 */
	readonly onNotice?: (text: string) => void
	/**
	 * Whether a pasted image path may be read: `null` when it may, otherwise a
	 * plain sentence saying why not. Built from the session's read policy
	 * (permission rules, working directory, added directories). Absent means
	 * every path may be read, which only tests rely on.
	 */
	readonly mayReadImage?: (path: string) => Promise<string | null>
	/** Put a passing notice in the footer's slot / take it back out (`notifications.ts`). */
	readonly onFooterNotice?: (notice: Notice) => void
	readonly onFooterNoticeRemove?: (key: string) => void
	/** The second Esc threw a typed draft away: hand its text over so Up can bring it back. */
	readonly onClearedDraft?: (text: string) => void
	/** Step through the active model's published reasoning menu. */
	readonly onStepReasoningEffort?: (direction: 'lower' | 'raise') => void
	/** Open the complete text draft in an operator-owned external editor. */
	readonly onExternalEdit?: (seed: string, pressed?: string) => Promise<string>
	/** Alt+T: switch the model's thinking on or off. The host words the outcome. */
	readonly onToggleThinking?: () => void
	/** Empty-composer Esc ×2 (inside REWIND_DOUBLE_ESC_MS) asks App to open the rewind picker. */
	readonly onEditPrevious?: () => void
	/** One-shot prompt restored after App has created a source-preserving fork. */
	readonly draftToRestore?: ComposerDraft | null
	/** Lets App clear the one-shot value without racing the local state update. */
	readonly onDraftRestored?: (token: number) => void
	/**
	 * Reports only empty ↔ actionable transitions, never text or cursor changes.
	 * App uses this to reveal active-turn controls without re-rendering the
	 * transcript on every keypress.
	 */
	readonly onDraftPresenceChange?: (hasDraft: boolean) => void
	/**
	 * The box's text and attachments after every change. The host keeps them in a
	 * ref (no render), so what a resume put back in the box can be kept on disk
	 * until it is sent or deleted.
	 */
	readonly onDraftContent?: (content: {
		readonly text: string
		readonly attachments: readonly MessageAttachment[]
	}) => void
	/** True while a history search owns Ctrl+C (it cancels the search, not the turn). */
	readonly onHistorySearchChange?: (searching: boolean) => void
	/**
	 * Told whenever the box enters or leaves shell mode: typing `!` into an empty
	 * draft enters it (the `!` is not kept in the text), Backspace on the empty
	 * draft or Esc leaves it. The host colours the frame; the line is still sent
	 * as `!` plus the text.
	 */
	readonly onShellModeChange?: (on: boolean) => void
	/**
	 * `tui.editorMode`: `vim` puts vim's editing keys on the box (it starts in INSERT, Esc leaves
	 * it). Absent or `normal` leaves every key as it was.
	 */
	readonly editorMode?: 'normal' | 'vim'
	/** Told when vim's mode changes, and `null` when the box is not in vim mode. */
	readonly onVimModeChange?: (indicator: VimIndicator | null) => void
	/**
	 * Empty-composer ↓ opens the currently active delegated-work panel.
	 *
	 * The result is deliberately not read here. Opening may have to wait on a
	 * read of what finished children left on disk, so whether anything opened
	 * is the host's answer to give, not a value this key press can hold.
	 */
	readonly onOpenAgentPanel?: () => void
	/**
	 * `←` on an empty composer, only while a reply is running and only where there is no
	 * workspaces screen: the first press says "Press ← again to open agents", the second calls
	 * this. Anything typed, pasted or attached keeps `←` as cursor movement, so editing is
	 * never taken over. It never opens the workflow view.
	 */
	readonly onOpenAgents?: () => void
	/** A reply is running: the only time `←` has the agents gesture. */
	readonly replyRunning?: boolean
	/** `tui.leftArrowOpensAgents`: false takes the agents gesture off `←`. On when absent. */
	readonly leftArrowOpensAgents?: boolean
	/** What `←` on an empty box opens, in the words of the notice that arms it. `agents` when absent. */
	readonly screenName?: 'agents' | 'workspaces'
	/**
	 * `←` on an empty composer opens the workspaces screen (see `zoom/gesture.ts` for when a
	 * press fires, only arms, or is ignored). Absent where there is none, and the agents
	 * gesture (`onOpenAgents`) has the key while a reply runs.
	 */
	readonly onOpenWorkspaces?: () => void
	/** Page up at the composer: open the scrollable transcript. */
	readonly onScrollTranscript?: () => void
	/** Recall the latest operator-authored next-turn message into an empty draft. */
	readonly onRecallQueued?: () => Omit<ComposerDraft, 'token'> | null
	/**
	 * Messages typed while a reply runs and still waiting. Up on an empty draft
	 * takes every one of them back into the draft, one per line in the order they
	 * were sent, and empties the waiting list; nothing is sent.
	 */
	readonly queuedEdit?: {
		/** At least one waiting message can be taken back into the box. */
		readonly available: boolean
		/** Empty the waiting list into one draft; null when there was nothing to take. */
		readonly onTakeAll: () => Omit<ComposerDraft, 'token'> | null
	}
	/**
	 * Where the queued-messages hint's appearance count lives. Absent, the count
	 * starts at zero each launch and is not kept.
	 */
	readonly queuedHintCount?: QueuedHintCount
	/** ctrl+x ctrl+s: deliver the waiting messages now instead of at the next boundary. */
	readonly onSendNow?: () => void
	/**
	 * ctrl+b: move the shell command that is running in the foreground to the
	 * background. Returns whether there was one to move; when there was not, the
	 * key keeps its editing meaning (cursor left).
	 */
	readonly onBackgroundCommand?: () => boolean
	/** ctrl+x ctrl+k: stop the background agents (the host arms and confirms). */
	readonly onStopAllAgents?: () => void
	/** The agents rail has the keyboard: the composer stays on screen, dim. */
	readonly railFocused?: boolean
	/** Shift+Tab. Absent means the key does nothing, which the composer footer then does not advertise. */
	readonly onCycleMode?: () => void
	/**
	 * Composer triggers (`./triggers/`). Absent means the feature is off: no
	 * highlight, no tag row, and every submit carries no triggers.
	 */
	readonly triggers?: ComposerTriggerSettings
	/** A turn is running, so Enter steers into it; the tag row says what that means for a trigger. */
	readonly turnActive?: boolean
}

export interface ComposerTriggerSettings {
	readonly registry: TriggerRegistry
	/** Show suggestions (`composerTriggers.suggest`). */
	readonly suggest: boolean
	readonly context: TriggerContext
	/** The model's highest published effort level, named in the tag row by the max-effort trigger. */
	readonly highestEffort?: string
}

/** Return addresses the active turn; Tab deliberately addresses the follow-up queue. */
export type ComposerSubmitMode = 'submit' | 'queue'

/**
 * Where a submitted line came from. Every caller of the App's submit path
 * names one; none is optional, so a new caller cannot inherit the operator's
 * authority by leaving an argument out.
 *
 * - `composer`: the operator's own keys in this composer, sent with Enter or Tab.
 * - `composer-dropdown`: a command the operator ran from the slash dropdown.
 * - `command-picker`: a command a picker or menu re-entered through the command path.
 * - `operator-loop`: a `/loop` the operator made, firing.
 * - `model-loop`: a loop the model made with `session_loop`, firing. Its text
 *   is always a plain prompt: never a `/` command, a `!` shell line, a `#`
 *   memory note or a model switch, and never an entry in composer history.
 * - `launch-message`: the `--message` text of this launch, sent once. Like a loop's text it is a
 *   plain prompt (a leading `/`, `!` or `#` is not a command), but it is the operator's own
 *   words, so it is kept in history.
 */
export type SubmitSource =
	| 'composer'
	| 'composer-dropdown'
	| 'command-picker'
	| 'keybinding'
	| 'operator-loop'
	| 'model-loop'
	| 'launch-message'
	/**
	 * A command the operator typed while a reply was running and the queue is
	 * now handing back at the reply's end. The operator's words are already in
	 * history, and the command runs at once rather than waiting a second time.
	 */
	| 'queued-command'

/**
 * A trigger armed when the operator pressed Enter or Tab, with its words'
 * offsets in the message as sent (the trimmed text `onSubmit` receives).
 */
export interface ArmedTrigger {
	readonly id: TriggerId
	readonly start: number
	readonly end: number
}

/**
 * Only the composer's own submit can carry triggers: the type has no
 * `triggers` for any other source, so a loop, a picker or a menu cannot arm
 * one by passing an argument.
 */
export type SubmitMeta =
	| {
			readonly source: 'composer'
			readonly triggers: readonly ArmedTrigger[]
			/**
			 * The message is nothing but armed triggers and filler words, with no
			 * paste chip or attachment: a standalone trigger runs its command.
			 */
			readonly onlyTriggers: boolean
			/** Which stretches of the message are pasted text: `[start, end)` in the message. */
			readonly pasted?: readonly PasteRange[]
	  }
	| {
			readonly source: 'keybinding'
			/**
			 * What was typed when the key was pressed. A chooser the key opens takes
			 * the screen, so the host keeps this and puts it back when the chooser
			 * closes. Absent when nothing was typed.
			 */
			readonly draft?: Omit<ComposerDraft, 'token'>
	  }
	| { readonly source: Exclude<SubmitSource, 'composer' | 'keybinding'> }

export interface ComposerDraft {
	readonly token: number
	readonly text: string
	readonly attachments?: readonly MessageAttachment[]
	/** Keep a queued message's explicit trigger decisions when it is recalled. */
	readonly triggers?: readonly TriggerId[]
}

const MIN_SUGGESTIONS = 6
const MAX_SUGGESTIONS = 12
const SUGGESTION_FURNITURE_ROWS = 12
// A recalled or branch-restored prompt can be much larger than anything the
// operator typed one key at a time. Keep the exact source in state, but never
// hand an unbounded string to Ink's wrapping engine. The bounded view follows
// the real cursor rather than assuming every edit happens at the end.
const COMPOSER_DISPLAY_CODE_UNITS = 2048
const COMPOSER_DISPLAY_LINES = 8
const graphemeSegmenter = new Intl.Segmenter(undefined, {
	granularity: 'grapheme',
})

interface ComposerDisplay {
	readonly before: string
	readonly after: string
	readonly leadingEllipsis: boolean
	readonly trailingEllipsis: boolean
	/** The window of the source drawn, `[start, end)`. */
	readonly start: number
	readonly end: number
}

/** A run of the drawn draft, styled when it is a trigger's words. */
interface DisplaySegment {
	readonly text: string
	readonly style?: 'armed' | 'unavailable' | 'chip'
}

/**
 * `source[from, to)` cut at trigger words, each piece made terminal-safe on
 * its own. Escaping after cutting, never before, is what keeps the highlight
 * on the right cells: `terminalDisplayText` turns one unsafe code point into
 * several characters, and offsets into the source would miss them.
 */
function displaySegments(
	source: string,
	from: number,
	to: number,
	styled: readonly {
		readonly start: number
		readonly end: number
		readonly style: 'armed' | 'unavailable' | 'chip'
	}[],
): DisplaySegment[] {
	const segments: DisplaySegment[] = []
	let at = from
	for (const span of styled) {
		const start = Math.max(from, span.start)
		const end = Math.min(to, span.end)
		if (end <= start || start < at) continue
		if (start > at) segments.push({ text: terminalDisplayText(source.slice(at, start)) })
		segments.push({ text: terminalDisplayText(source.slice(start, end)), style: span.style })
		at = end
	}
	if (to > at) segments.push({ text: terminalDisplayText(source.slice(at, to)) })
	return segments
}

function renderSegments(segments: readonly DisplaySegment[]) {
	// An armed word keeps its place among the armed words of this run, so a
	// word typed before it does not start its sweep again.
	let armed = 0
	return segments.map((segment, index) => {
		if (segment.style === 'armed') return <ArmedWord key={`armed-${armed++}`} text={segment.text} />
		return segment.style ? (
			<Text
				// biome-ignore lint/suspicious/noArrayIndexKey: segments of one draft, in order.
				key={index}
				color={segment.style === 'chip' ? theme.accent.system : theme.status.warn}
			>
				{segment.text}
			</Text>
		) : (
			segment.text
		)
	})
}

interface SavedDraft {
	readonly value: string
	readonly cursor: number
	/** Which of its characters were not typed here (`./triggers/provenance.ts`). */
	readonly spans: readonly Span[]
	/** The box was in shell mode (a leading `!` taken out of the text). */
	readonly shell?: boolean
}

interface HistorySearchState {
	readonly draft: SavedDraft
	readonly query: string
	readonly matches: readonly string[]
	/** -1 is the original draft; zero is the newest matching history entry. */
	readonly position: number
}

/**
 * Visible rows in a completion menu for this terminal height.
 *
 * Each option is budgeted as two rows because a description may wrap. The
 * composer, borders, footer and status area retain twelve rows before the
 * menu grows. A short/unknown terminal keeps the established six-row window;
 * a tall terminal uses the space it actually has, capped so the menu never
 * takes over the whole conversation view.
 */
export function suggestionWindowSize(rows: number | undefined): number {
	if (rows === undefined || !Number.isFinite(rows)) return MIN_SUGGESTIONS
	return Math.min(
		MAX_SUGGESTIONS,
		Math.max(MIN_SUGGESTIONS, Math.floor((rows - SUGGESTION_FURNITURE_ROWS) / 2)),
	)
}

/**
 * A command's description in at most two lines at this width.
 *
 * The menu budgets two rows for each option, and a description that wraps to
 * four at 40 columns pushed the menu past the top of the screen. The last line
 * ends in `…` where the description goes on, so nothing is cut without saying so.
 */
export function clampDescription(description: string, width: number): readonly string[] {
	return capChoiceLines(wrapChoiceText(description, width), 2, width)
}

function graphemeBoundaries(source: string): number[] {
	const boundaries = [0]
	for (const segment of graphemeSegmenter.segment(source)) {
		const end = segment.index + segment.segment.length
		if (end > (boundaries[boundaries.length - 1] ?? -1)) boundaries.push(end)
	}
	return boundaries
}

function previousGraphemeBoundary(source: string, cursor: number): number {
	let previous = 0
	for (const boundary of graphemeBoundaries(source)) {
		if (boundary >= cursor) break
		previous = boundary
	}
	return previous
}

function nextGraphemeBoundary(source: string, cursor: number): number {
	for (const boundary of graphemeBoundaries(source)) {
		if (boundary > cursor) return boundary
	}
	return source.length
}

/** How many backslashes end `text`, in a row. */
export function trailingBackslashes(text: string): number {
	let count = 0
	while (count < text.length && text[text.length - 1 - count] === '\\') count++
	return count
}

function lineStart(source: string, cursor: number): number {
	return cursor <= 0 ? 0 : source.lastIndexOf('\n', cursor - 1) + 1
}

function lineEnd(source: string, cursor: number): number {
	const newline = source.indexOf('\n', cursor)
	return newline < 0 ? source.length : newline
}

function graphemeColumn(source: string, start: number, cursor: number): number {
	let column = 0
	for (const _segment of graphemeSegmenter.segment(source.slice(start, cursor))) column += 1
	return column
}

function cursorAtGraphemeColumn(
	source: string,
	start: number,
	end: number,
	column: number,
): number {
	let current = 0
	for (const segment of graphemeSegmenter.segment(source.slice(start, end))) {
		if (current === column) return start + segment.index
		current += 1
	}
	return end
}

function verticalCursor(
	source: string,
	cursor: number,
	direction: -1 | 1,
	preferredColumn?: number,
): { readonly cursor: number; readonly column: number } | null {
	const currentStart = lineStart(source, cursor)
	const currentEnd = lineEnd(source, cursor)
	const column = preferredColumn ?? graphemeColumn(source, currentStart, cursor)
	if (direction === -1) {
		if (currentStart === 0) return null
		const previousEnd = currentStart - 1
		const previousStart = lineStart(source, previousEnd)
		return {
			cursor: cursorAtGraphemeColumn(source, previousStart, previousEnd, column),
			column,
		}
	}
	if (currentEnd === source.length) return null
	const nextStart = currentEnd + 1
	return {
		cursor: cursorAtGraphemeColumn(source, nextStart, lineEnd(source, nextStart), column),
		column,
	}
}

function composerDisplayValue(
	source: string,
	cursor: number,
	codeUnits = COMPOSER_DISPLAY_CODE_UNITS,
	lines = COMPOSER_DISPLAY_LINES,
): ComposerDisplay {
	let start = Math.max(0, cursor - Math.floor(codeUnits / 2))
	let end = Math.min(source.length, start + codeUnits)
	if (end === source.length) start = Math.max(0, end - codeUnits)
	if (cursor > end) {
		end = cursor
		start = Math.max(0, end - codeUnits)
	}

	let afterBreaks = 0
	for (let index = cursor; index < end; index += 1) {
		if (source.charCodeAt(index) !== 0x0a) continue
		afterBreaks += 1
		if (afterBreaks === Math.min(3, lines - 1)) {
			end = index
			break
		}
	}
	let beforeBreaks = 0
	const beforeBudget = lines - afterBreaks
	for (let index = cursor - 1; index >= start; index -= 1) {
		if (source.charCodeAt(index) !== 0x0a) continue
		beforeBreaks += 1
		if (beforeBreaks === beforeBudget) {
			start = index + 1
			break
		}
	}

	// Only the view is rounded to complete grapheme boundaries. The exact source
	// remains untouched even when the cap lands inside a combining sequence.
	const boundaries = graphemeBoundaries(source)
	start = boundaries.find((boundary) => boundary >= start) ?? source.length
	end = [...boundaries].reverse().find((boundary) => boundary <= end) ?? 0
	return {
		before: terminalDisplayText(source.slice(start, cursor)),
		after: terminalDisplayText(source.slice(cursor, end)),
		leadingEllipsis: start > 0,
		trailingEllipsis: end < source.length,
		start,
		end,
	}
}

/**
 * Terminal Ctrl+W / Unix word-rubout semantics.
 *
 * Punctuation is part of the word: `hello-world` disappears as one unit. The
 * boundary is whitespace, matching the shell habit
 * operators already bring to this key.
 */
export function deletePreviousWord(source: string): string {
	return deletePreviousWordAt(source, source.length).value
}

function previousWordBoundary(source: string, cursor: number): number {
	let start = cursor
	while (start > 0) {
		const previous = previousGraphemeBoundary(source, start)
		if (!/\s/u.test(source.slice(previous, start))) break
		start = previous
	}
	while (start > 0) {
		const previous = previousGraphemeBoundary(source, start)
		if (/\s/u.test(source.slice(previous, start))) break
		start = previous
	}
	return start
}

function nextWordBoundary(source: string, cursor: number): number {
	let end = cursor
	while (end < source.length) {
		const next = nextGraphemeBoundary(source, end)
		if (!/\s/u.test(source.slice(end, next))) break
		end = next
	}
	while (end < source.length) {
		const next = nextGraphemeBoundary(source, end)
		if (/\s/u.test(source.slice(end, next))) break
		end = next
	}
	return end
}

function deletePreviousWordAt(
	source: string,
	cursor: number,
): { readonly value: string; readonly cursor: number } {
	const start = previousWordBoundary(source, cursor)
	return {
		value: source.slice(0, start) + source.slice(cursor),
		cursor: start,
	}
}

function deleteNextWordAt(
	source: string,
	cursor: number,
): { readonly value: string; readonly cursor: number } {
	const end = nextWordBoundary(source, cursor)
	return { value: source.slice(0, cursor) + source.slice(end), cursor }
}

export function Composer({
	attachmentFloor = 0,
	disabled = false,
	plainText = false,
	mayReadImage,
	placeholder = 'Type a message… (/help for commands)',
	badge,
	promptSuggestion,
	onDraftChange,
	reasoningEffortLevels,
	onSubmit,
	history,
	userCommands = [],
	builtins = CLI_LOCAL_COMMANDS,
	slashServers,
	loadModelArguments,
	mentionCandidates = [],
	mentionExtras = [],
	hidden = false,
	escapeInterrupts = false,
	onNotice,
	onFooterNotice,
	onFooterNoticeRemove,
	onClearedDraft,
	onStepReasoningEffort,
	onExternalEdit,
	onToggleThinking,
	onEditPrevious,
	draftToRestore = null,
	onDraftRestored,
	onDraftContent,
	onDraftPresenceChange,
	onShellModeChange,
	onHistorySearchChange,
	onOpenAgentPanel,
	onOpenAgents,
	replyRunning = false,
	leftArrowOpensAgents = true,
	screenName = 'agents',
	onOpenWorkspaces,
	onScrollTranscript,
	onRecallQueued,
	queuedEdit,
	queuedHintCount,
	onSendNow,
	onBackgroundCommand,
	onStopAllAgents,
	railFocused = false,
	onCycleMode,
	triggers,
	turnActive = false,
	editorMode = 'normal',
	onVimModeChange,
}: ComposerProps) {
	const terminal = useWindowSize()
	type ArgumentCycle = {
		readonly draft: string
		readonly matches: ArgumentMatches
		readonly index: number
		readonly value: string
		readonly cursor: number
	}
	const [argumentCycle, setArgumentCycle] = useState<ArgumentCycle | null>(null)
	const argumentCycleRef = useRef<ArgumentCycle | null>(null)
	const modelCompletionRef = useRef<{ controller: AbortController; index: number } | null>(null)
	const clearArgumentCycle = useCallback(() => {
		modelCompletionRef.current?.controller.abort()
		modelCompletionRef.current = null
		if (!argumentCycleRef.current) return
		argumentCycleRef.current = null
		setArgumentCycle(null)
	}, [])
	useEffect(() => {
		if (disabled || hidden || !loadModelArguments) clearArgumentCycle()
		return () => clearArgumentCycle()
	}, [clearArgumentCycle, disabled, hidden, loadModelArguments])
	const [value, setValueState] = useState<string>('')
	const leftGestureRef = useRef(new LeftGesture())
	/** When the first `←` of the agents gesture was pressed (see `onOpenAgents`). */
	const agentsArmedAtRef = useRef<number | undefined>(undefined)
	const valueRef = useRef('')
	const [cursor, setCursorState] = useState(0)
	const cursorRef = useRef(0)
	const [, setHistoryIndexState] = useState<number>(-1)
	const historyIndexRef = useRef(-1)
	const historyDraftRef = useRef<SavedDraft | null>(null)
	// Shell mode: a leading `!` typed into an empty draft. The ref is what the key
	// handler reads; the state is what renders.
	const [shellMode, setShellModeState] = useState(false)
	const shellRef = useRef(false)
	const onShellModeChangeRef = useRef(onShellModeChange)
	onShellModeChangeRef.current = onShellModeChange
	const setShellMode = useCallback((on: boolean) => {
		if (shellRef.current === on) return
		shellRef.current = on
		setShellModeState(on)
		onShellModeChangeRef.current?.(on)
	}, [])
	// A composer that goes away takes its mode with it, so the frame never stays green.
	useEffect(() => () => onShellModeChangeRef.current?.(false), [])
	// Vim keys (`tui.editorMode`). The machine's state is a ref the key handler reads and writes;
	// `vimTick` redraws the box when it moves, and the host hears of the mode through
	// `onVimModeChange`.
	const vimOn = editorMode === 'vim'
	const vimOnRef = useRef(vimOn)
	vimOnRef.current = vimOn
	const vimRef = useRef<VimState>(createVimState())
	const [, setVimTick] = useState(0)
	/** The undo depth when an INSERT began, so the whole insert undoes as one step. */
	const vimUndoBaseRef = useRef<number | null>(null)
	const onVimModeChangeRef = useRef(onVimModeChange)
	onVimModeChangeRef.current = onVimModeChange
	const keysOwnedRef = useRef(false)
	keysOwnedRef.current = !disabled && !hidden
	const vimReportRef = useRef('')
	const publishVim = useCallback(() => {
		setVimTick((tick) => tick + 1)
		const on = vimOnRef.current
		const state = vimRef.current
		const ownsEscape = on && keysOwnedRef.current && vimOwnsEscape(state)
		const report = on ? `${state.mode}|${ownsEscape}` : 'off'
		if (report === vimReportRef.current) return
		vimReportRef.current = report
		onVimModeChangeRef.current?.(on ? { mode: state.mode, ownsEscape } : null)
	}, [])
	useEffect(() => {
		// Turning the setting on or off starts the machine over.
		void vimOn
		vimRef.current = createVimState()
		vimUndoBaseRef.current = null
		publishVim()
	}, [vimOn, publishVim])
	useEffect(() => {
		void disabled
		void hidden
		publishVim()
	}, [disabled, hidden, publishVim])
	useEffect(
		() => () => {
			vimReportRef.current = 'gone'
			onVimModeChangeRef.current?.(null)
		},
		[],
	)
	// Characters of the draft not typed here, and Alt+W decisions. Refs, so
	// submit reads what the last key left; `triggerVersion` re-renders when
	// only an Alt+W decision changed.
	const spansRef = useRef<readonly Span[]>([])
	const overridesRef = useRef<readonly TriggerOverride[]>([])
	const [triggerVersion, setTriggerVersion] = useState(0)
	const [historySearch, setHistorySearchState] = useState<HistorySearchState | null>(null)
	const historySearchRef = useRef<HistorySearchState | null>(null)
	const verticalColumnRef = useRef<number | null>(null)
	const killBufferRef = useRef('')
	const [selected, setSelected] = useState<number>(0)
	const selectedRef = useRef(0)
	// Esc on an open suggestion menu closes it and keeps the draft. The menu stays
	// closed for exactly this text; the next edit opens it again.
	const [menuClosedFor, setMenuClosedForState] = useState<string | null>(null)
	const menuClosedForRef = useRef<string | null>(null)
	const setMenuClosedFor = useCallback((next: string | null) => {
		menuClosedForRef.current = next
		setMenuClosedForState(next)
	}, [])
	// A large paste stands in the text as a chip such as `[Pasted text #1 +40 lines]`;
	// what it stands for is held here and put back when the message is sent.
	const pasteStoreRef = useRef<Map<number, string>>(new Map())
	const nextPasteIdRef = useRef(1)
	const [queuedHintEpisode, setQueuedHintEpisode] = useState<QueuedHintEpisode>(() => ({
		active: false,
		show: false,
		count: queuedHintCount?.read() ?? 0,
	}))
	const clearPastes = useCallback(() => {
		pasteStoreRef.current = new Map()
		nextPasteIdRef.current = 1
	}, [])
	// Pasted images and restored durable attachments, shown as chips and sent
	// back in the exact SDK union on submit.
	const [attachments, setAttachments] = useState<readonly MessageAttachment[]>([])
	const attachmentsRef = useRef<readonly MessageAttachment[]>([])
	// A chip's number is the attachment's own id, fixed when it joins and never
	// reused: deleting a chip renumbers nothing, and a new one never takes a
	// number the conversation has already seen.
	const attachmentIdsRef = useRef<WeakMap<MessageAttachment, number>>(new WeakMap())
	// The highest number given out here or named by the conversation so far.
	const attachmentHighRef = useRef(attachmentFloor)
	const attachmentFloorRef = useRef(attachmentFloor)
	const idFor = useCallback((attachment: MessageAttachment): number => {
		let id = attachmentIdsRef.current.get(attachment)
		if (id === undefined) {
			id = Math.max(attachmentHighRef.current, attachmentFloorRef.current) + 1
			attachmentHighRef.current = id
			attachmentIdsRef.current.set(attachment, id)
		}
		return id
	}, [])
	// A conversation that starts over (cleared, a new one) starts its numbers over;
	// a draft's own attachments keep theirs.
	useLayoutEffect(() => {
		const before = attachmentFloorRef.current
		attachmentFloorRef.current = attachmentFloor
		if (attachmentFloor >= before) {
			attachmentHighRef.current = Math.max(attachmentHighRef.current, attachmentFloor)
			return
		}
		let high = attachmentFloor
		for (const attachment of attachmentsRef.current) {
			const id = attachmentIdsRef.current.get(attachment)
			if (id !== undefined) high = Math.max(high, id)
		}
		attachmentHighRef.current = high
	}, [attachmentFloor])
	const replaceAttachments = useCallback(
		(
			next:
				| readonly MessageAttachment[]
				| ((previous: readonly MessageAttachment[]) => readonly MessageAttachment[]),
		) => {
			const resolved = typeof next === 'function' ? next(attachmentsRef.current) : next
			attachmentsRef.current = resolved
			setAttachments(resolved)
		},
		[],
	)
	// The first Esc on an empty composer arms the rewind picker for a short
	// window and shows nothing; a second Esc inside it opens the picker.
	const editPreviousTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const setEditPreviousArmed = useCallback((armed: boolean) => {
		if (editPreviousTimerRef.current) clearTimeout(editPreviousTimerRef.current)
		editPreviousTimerRef.current = armed
			? setTimeout(() => {
					editPreviousTimerRef.current = null
				}, REWIND_DOUBLE_ESC_MS)
			: null
	}, [])
	/** The first Esc on a typed draft waits this long for the second, which clears it. */
	const clearArmRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	/** End the clear window and take its notice down; does nothing when it is not open. */
	const disarmClear = useCallback(() => {
		if (clearArmRef.current === null) return
		clearTimeout(clearArmRef.current)
		clearArmRef.current = null
		onFooterNoticeRemove?.(ESC_CLEAR_KEY)
	}, [onFooterNoticeRemove])
	useEffect(
		() => () => {
			if (editPreviousTimerRef.current) clearTimeout(editPreviousTimerRef.current)
			if (clearArmRef.current !== null) clearTimeout(clearArmRef.current)
		},
		[],
	)
	const restoredTokenRef = useRef<number | null>(null)
	const draftPresenceRef = useRef(false)
	useEffect(() => {
		onDraftChange?.({
			text: expandChips(value, pasteStoreRef.current),
			...(attachments.length ? { attachments } : {}),
		})
	}, [attachments, onDraftChange, value])

	// An attachment whose chip left the text by any route (Backspace, Ctrl+W,
	// Ctrl+U, a selection delete) is no longer part of the draft.
	// biome-ignore lint/correctness/useExhaustiveDependencies: `value` is the trigger; the check reads the ref.
	useEffect(() => {
		// Read the ref, not the render's value: a restore sets both in one step.
		const current = valueRef.current
		const kept = attachmentsRef.current.filter((attachment) =>
			current.includes(chipFor(attachment, idFor(attachment))),
		)
		if (kept.length !== attachmentsRef.current.length) replaceAttachments(kept)
	}, [idFor, replaceAttachments, value])

	// Any edit opens the menu again, even back to the same text.
	useEffect(() => {
		if (menuClosedForRef.current !== null && menuClosedForRef.current !== value)
			setMenuClosedFor(null)
	}, [setMenuClosedFor, value])

	const searching = historySearch !== null && !escapeInterrupts
	useEffect(() => {
		onHistorySearchChange?.(searching)
		// A composer that goes away (dialog, transcript view) takes its search with it.
		return () => onHistorySearchChange?.(false)
	}, [onHistorySearchChange, searching])

	useEffect(() => {
		onDraftContent?.({ text: value, attachments })
	}, [attachments, onDraftContent, value])

	useEffect(() => {
		const hasDraft = value.trim().length > 0 || attachments.length > 0
		if (hasDraft === draftPresenceRef.current) return
		draftPresenceRef.current = hasDraft
		onDraftPresenceChange?.(hasDraft)
	}, [attachments.length, onDraftPresenceChange, value])

	// Keep the complete match set. The six-row limit belongs to the rendered
	// window, not to navigation: slicing here made every later command
	// unreachable no matter how many times the operator pressed Down.
	const menuClosed = menuClosedFor === value
	const commandSuggestions =
		plainText || shellMode || menuClosed ? [] : matchSlashCommands(value, userCommands, builtins)
	const argumentHint = plainText || shellMode ? undefined : argumentHintFor(value, userCommands)
	const activeMention = activeFileMention(value, cursor)
	const fileSuggestions =
		activeMention && !menuClosed
			? matchMentionSuggestions(activeMention.query, mentionCandidates, mentionExtras)
			: []
	const suggestionKind =
		commandSuggestions.length > 0 ? 'command' : fileSuggestions.length > 0 ? 'file' : null
	const suggestionCount =
		suggestionKind === 'command' ? commandSuggestions.length : fileSuggestions.length
	const suggestionWindow = suggestionWindowSize(terminal.rows)
	const selIdx = Math.min(selected, Math.max(0, suggestionCount - 1))
	const suggestionStart = Math.min(
		Math.max(0, selIdx - suggestionWindow + 1),
		Math.max(0, suggestionCount - suggestionWindow),
	)
	const visibleCommandSuggestions = commandSuggestions.slice(
		suggestionStart,
		suggestionStart + suggestionWindow,
	)
	const visibleFileSuggestions = fileSuggestions.slice(
		suggestionStart,
		suggestionStart + suggestionWindow,
	)
	const displayValue = plainText
		? composerDisplayValue(
				value,
				cursor,
				Math.max(1, Math.floor(((terminal.columns ?? 80) - 12) / 2)),
				2,
			)
		: composerDisplayValue(value, cursor)
	// The menu sits inside the message frame: its border and padding take four
	// columns and the menu's own padding two more.
	const menuTextWidth = Math.max(1, (terminal.columns ?? 80) - 6)
	const commandColumnWidth = Math.min(
		24,
		Math.max(1, Math.floor(menuTextWidth / 2)),
		Math.max(
			10,
			...visibleCommandSuggestions.map((command) => choiceDisplayWidth(command.name) + 4),
		),
	)
	const descriptionWidth = Math.max(1, menuTextWidth - commandColumnWidth)
	const visibleArguments =
		argumentCycle?.value === value &&
		argumentCycle.cursor === cursor &&
		!plainText &&
		!shellMode &&
		!hidden
			? argumentCycle
			: null
	const argumentStart = Math.max(0, (visibleArguments?.index ?? 0) - suggestionWindow + 1)

	/**
	 * Replace the whole draft. `spans` says which characters were not typed
	 * here; absent, the whole text counts as `origin`. Alt+W decisions belong
	 * to the text they were made on and go with it.
	 */
	const setBuffer = useCallback(
		(
			nextValue: string,
			nextCursor = nextValue.length,
			origin: EditOrigin = 'recalled',
			spans?: readonly Span[],
		) => {
			clearArgumentCycle()
			if (valueRef.current.length > 0 && nextValue.length === 0)
				leftGestureRef.current.noteEmptied()
			else if (nextValue.length > 0) leftGestureRef.current.noteFilled()
			valueRef.current = nextValue
			cursorRef.current = nextCursor
			spansRef.current = spans ?? replaceAll(nextValue.length, origin)
			overridesRef.current = []
			setValueState(nextValue)
			setCursorState(nextCursor)
		},
		[clearArgumentCycle],
	)

	const promptSuggestionRef = useRef(promptSuggestion)
	promptSuggestionRef.current = promptSuggestion

	const setHistoryIndex = useCallback((next: number) => {
		historyIndexRef.current = next
		setHistoryIndexState(next)
	}, [])

	const setHistorySearch = useCallback((next: HistorySearchState | null) => {
		historySearchRef.current = next
		setHistorySearchState(next)
	}, [])

	const setSelectedIndex = useCallback((next: number | ((current: number) => number)) => {
		const resolved = typeof next === 'function' ? next(selectedRef.current) : next
		selectedRef.current = resolved
		setSelected(resolved)
	}, [])

	/** The triggers `draft` names, read with this draft's provenance and Alt+W decisions. */
	const detect = (draft: string): Detection =>
		triggers && !shellRef.current
			? detectTriggers(draft, triggers.registry, triggers.context, {
					nonTyped: spansRef.current,
					overrides: overrideMap(overridesRef.current),
					suggest: triggers.suggest,
				})
			: EMPTY_DETECTION

	const setOverride = (hit: TriggerHit, state: TriggerOverride['state'] | null) => {
		const others = overridesRef.current.filter(
			(override) => !(override.id === hit.id && override.start === hit.start),
		)
		overridesRef.current =
			state === null ? others : [...others, { id: hit.id, start: hit.start, end: hit.end, state }]
		setTriggerVersion((version) => version + 1)
	}

	/** Alt+W: the trigger nearest the cursor changes state. */
	const toggleNearestTrigger = () => {
		const cursor = cursorRef.current
		const distance = (hit: TriggerHit) =>
			cursor < hit.start ? hit.start - cursor : cursor > hit.end ? cursor - hit.end : 0
		const nearest = [...detect(valueRef.current).hits].sort((a, b) => distance(a) - distance(b))[0]
		if (!nearest) return
		const decided = overridesRef.current.some(
			(override) => override.id === nearest.id && override.start === nearest.start,
		)
		if (decided) setOverride(nearest, null)
		else if (nearest.state === 'suggested') setOverride(nearest, 'armed')
		else setOverride(nearest, 'dropped')
	}

	/** The markers in the draft with something behind them: an attached file or a held paste. */
	const chipsNow = useCallback(
		(): readonly ChipRange[] =>
			chipRanges(valueRef.current, {
				attachments: new Set(
					attachmentsRef.current.map((attachment) => chipFor(attachment, idFor(attachment))),
				),
				pastes: new Set(pasteStoreRef.current.keys()),
			}),
		[idFor],
	)
	/** Put the cursor at `position`, never inside a marker; `bias` is the way it was heading. */
	const placeCursor = (position: number, bias: -1 | 0 | 1): void => {
		const at = snapOutOfChip(chipsNow(), position, bias)
		cursorRef.current = at
		setCursorState(at)
	}
	/** The range to delete, grown to take any marker it cuts into whole. */
	const wholeRange = (start: number, end: number): readonly [number, number] =>
		widenOverChips(chipsNow(), start, end)

	const undoRef = useRef(createUndoStack())
	/** The draft set aside with Ctrl+S, brought back by Ctrl+S on an empty draft or after the next message. */
	const stashRef = useRef<Omit<ComposerDraft, 'token'> | null>(null)
	/** Save the draft as it is now, ahead of an edit that makes it `after`. */
	const recordUndo = useCallback((after: string, typed: string | null) => {
		undoRef.current.record(
			{
				value: valueRef.current,
				cursor: cursorRef.current,
				spans: spansRef.current,
				attachments: attachmentsRef.current,
			},
			after,
			typed,
		)
	}, [])

	/**
	 * One edit of the draft, by the operator (`typed`) or not. The characters
	 * it inserts are remembered as typed or not, and the draft's other spans
	 * and Alt+W decisions move with it.
	 */
	const editBuffer = useCallback(
		(initialValue: string, initialCursor = initialValue.length, origin: EditOrigin = 'typed') => {
			let nextValue = initialValue
			let nextCursor = initialCursor
			verticalColumnRef.current = null
			historyDraftRef.current = null
			setHistorySearch(null)
			setHistoryIndex(-1)
			let edit = diffEdit(valueRef.current, nextValue, cursorRef.current)
			// A marker is one unit: an edit that reaches into one takes all of it.
			const chips = chipsNow()
			if (chips.length > 0) {
				const whole = keepChipsWhole(
					valueRef.current,
					chips,
					edit,
					nextValue.slice(edit.start, edit.start + edit.insertLength),
					nextCursor,
				)
				if (whole.value !== nextValue) {
					nextValue = whole.value
					nextCursor = whole.cursor
					edit = diffEdit(valueRef.current, nextValue, cursorRef.current)
				}
			}
			// One typed character is part of a run; anything else is an edit of its own.
			const inserted = nextValue.slice(edit.start, edit.start + edit.insertLength)
			recordUndo(
				nextValue,
				origin === 'typed' && edit.deleteEnd === edit.start && inserted.length > 0
					? inserted
					: null,
			)
			const spans = applyEdit(spansRef.current, edit, origin)
			const overrides = shiftOverrides(overridesRef.current, edit)
			setBuffer(nextValue, nextCursor, origin, spans)
			overridesRef.current = overrides
		},
		[chipsNow, recordUndo, setBuffer, setHistoryIndex, setHistorySearch],
	)

	const reset = useCallback(() => {
		setShellMode(false)
		undoRef.current.clear()
		// A fresh prompt starts in INSERT.
		if (vimOnRef.current && vimRef.current.mode !== 'INSERT') {
			vimRef.current = resetVim(vimRef.current)
			vimUndoBaseRef.current = null
			publishVim()
		} else vimRef.current = resetVim(vimRef.current)
		verticalColumnRef.current = null
		historyDraftRef.current = null
		setHistorySearch(null)
		setBuffer('', 0, 'typed')
		// Sending or clearing a draft is not editing it away: `←` right after is not an accident to guard against.
		leftGestureRef.current.noteFilled()
		setHistoryIndex(-1)
		setSelectedIndex(0)
		clearPastes()
		replaceAttachments([])
		setEditPreviousArmed(false)
	}, [
		clearPastes,
		publishVim,
		replaceAttachments,
		setBuffer,
		setEditPreviousArmed,
		setHistoryIndex,
		setHistorySearch,
		setSelectedIndex,
		setShellMode,
	])

	/**
	 * Put a history line in the box. A shell line (stored with its `!`) comes back
	 * in shell mode without it; any other line leaves shell mode.
	 */
	const recallEntry = (entry: string): void => {
		const shellLine = !plainText && entry.length > 1 && entry.startsWith('!')
		setShellMode(shellLine)
		setBuffer(shellLine ? entry.slice(1) : entry, undefined, 'recalled')
	}

	const sendNowChordRef = useRef(false)
	/** Restore synchronously when Alt+Up is pressed, before the next typed key. */
	const restoreDraft = useCallback(
		(draft: Omit<ComposerDraft, 'token'>) => {
			// A stored image has no chip in text that never showed it: add one.
			let restoredText = draft.text
			const restoredAttachments = draft.attachments ? [...draft.attachments] : []
			// The text names its attachments by number; they keep those numbers.
			attachmentIdsRef.current = new WeakMap()
			const numbers = numberAttachments(
				draft.text,
				restoredAttachments.map((attachment) =>
					isDocumentLike(attachment) ? 'Document' : 'Image',
				),
				Math.max(attachmentFloorRef.current, attachmentHighRef.current),
			)
			restoredAttachments.forEach((attachment, index) => {
				const number = numbers[index] as number
				attachmentIdsRef.current.set(attachment, number)
				attachmentHighRef.current = Math.max(attachmentHighRef.current, number)
			})
			// An attachment the text does not name yet gets its marker in front, in order.
			const missing = restoredAttachments
				.map((attachment) => chipFor(attachment, idFor(attachment)))
				.filter((chip) => !restoredText.includes(chip))
			if (missing.length > 0)
				restoredText = `${missing.join(' ')}${restoredText ? ' ' : ''}${restoredText}`
			clearPastes()
			// A message put back in the box is a fresh prompt: vim starts it in INSERT.
			if (vimOnRef.current && vimRef.current.mode !== 'INSERT') {
				vimRef.current = resetVim(vimRef.current)
				vimUndoBaseRef.current = null
				publishVim()
			}
			setBuffer(restoredText, restoredText.length, 'restored')
			if (triggers && draft.triggers?.length) {
				const selected = new Set(draft.triggers)
				const hits = detectTriggers(draft.text, triggers.registry, triggers.context, {
					nonTyped: spansRef.current,
					suggest: true,
				}).hits
				overridesRef.current = hits
					.filter((hit) => selected.has(hit.id))
					.map((hit) => ({ id: hit.id, start: hit.start, end: hit.end, state: 'armed' as const }))
				setTriggerVersion((version) => version + 1)
			}
			setHistoryIndex(-1)
			setSelectedIndex(0)
			verticalColumnRef.current = null
			historyDraftRef.current = null
			setHistorySearch(null)
			replaceAttachments(restoredAttachments)
			setEditPreviousArmed(false)
		},
		[
			idFor,
			clearPastes,
			publishVim,
			replaceAttachments,
			setBuffer,
			setEditPreviousArmed,
			setHistoryIndex,
			setHistorySearch,
			setSelectedIndex,
			triggers,
		],
	)

	useLayoutEffect(() => {
		if (!draftToRestore || restoredTokenRef.current === draftToRestore.token) return
		restoredTokenRef.current = draftToRestore.token
		restoreDraft(draftToRestore)
		onDraftRestored?.(draftToRestore.token)
	}, [draftToRestore, onDraftRestored, restoreDraft])

	/** Hold a large paste beside the draft and return the chip that stands for it. */
	const holdPaste = (text: string): string => {
		const id = nextPasteIdRef.current
		nextPasteIdRef.current += 1
		pasteStoreRef.current.set(id, text)
		return pasteChip(id, text)
	}

	/** Put pasted text in the draft at the cursor, holding a large paste as a chip. */
	const insertPastedText = (pasted: string): void => {
		let normalized = pasted
		// A leading `!` pasted into an empty draft enters shell mode, as typing it does.
		if (
			!plainText &&
			!shellRef.current &&
			valueRef.current.length === 0 &&
			attachmentsRef.current.length === 0 &&
			normalized.startsWith('!')
		) {
			setShellMode(true)
			normalized = normalized.slice(1)
			if (normalized.length === 0) return
		}
		const position = cursorRef.current
		setSelectedIndex(0)
		const inserted = isChipPaste(normalized, terminal.rows ?? 24)
			? holdPaste(normalized)
			: normalized
		editBuffer(
			valueRef.current.slice(0, position) + inserted + valueRef.current.slice(position),
			position + inserted.length,
			'pasted',
		)
	}

	/** Attach images at the cursor, one chip each. */
	const attachImages = (all: readonly ClipboardImage[]): void => {
		const images = all.filter(imageFitsProvider)
		if (images.length < all.length) {
			onNotice?.('This image is too large to attach. Save a smaller copy and paste its path.')
		}
		if (images.length === 0) return
		let value = valueRef.current
		let position = cursorRef.current
		for (const image of images) {
			// A chip set down against the word before it would read as part of it;
			// after a space it needs none, so the words around it keep one space.
			const apart = position > 0 && !/\s/u.test(value.charAt(position - 1))
			const chip = `${apart ? ' ' : ''}${chipFor(image, idFor(image))}`
			value = value.slice(0, position) + chip + value.slice(position)
			position += chip.length
		}
		replaceAttachments((p) => [...p, ...images])
		editBuffer(value, position, 'pasted')
	}

	// One clipboard read at a time. A second press while one is running is
	// ignored, and Enter pressed meanwhile waits so the chip it would leave
	// behind as text is not sent before the image exists.
	const imageReadRef = useRef(false)
	const deferredEnterRef = useRef<{ input: string; key: Key } | null>(null)
	const keyHandlerRef = useRef<((input: string, key: Key, vimBypass?: boolean) => void) | null>(
		null,
	)
	const lastEmptyPasteRef = useRef(0)

	const finishImageRead = (): void => {
		imageReadRef.current = false
		const deferred = deferredEnterRef.current
		deferredEnterRef.current = null
		if (deferred) keyHandlerRef.current?.(deferred.input, deferred.key)
	}

	/** Attach what loading image files returned, or say why not. `false` when it was not images. */
	const attachLoaded = (loaded: Awaited<ReturnType<typeof loadImageFiles>>): boolean => {
		if (loaded.kind === 'images') {
			attachImages(loaded.images)
			return true
		}
		if (loaded.kind === 'refused') onNotice?.(loaded.message)
		return false
	}

	const imageFileDeps = { ...(mayReadImage ? { mayRead: mayReadImage } : {}) }

	/**
	 * Read the clipboard for an image. `fromKey` is true for the paste key and
	 * false for an empty bracketed paste: only the key falls back to the
	 * clipboard's text, because only there did the terminal swallow a text paste.
	 */
	const pasteImageFromClipboard = (fromKey: boolean): void => {
		if (imageReadRef.current) return
		imageReadRef.current = true
		const environment = currentPathEnvironment()
		const slow = setTimeout(() => onNotice?.('Reading the clipboard...'), 300)
		void (async () => {
			try {
				const read = await readClipboardImage()
				if (read.kind === 'image') {
					attachImages([read.image])
					return
				}
				if (read.kind === 'files') {
					const paths = parsePastedImagePaths(read.paths.join('\n'), environment)
					const loaded = paths
						? await loadImageFiles(paths, imageFileDeps)
						: ({ kind: 'text' } as const)
					if (!attachLoaded(loaded) && loaded.kind === 'text') {
						onNotice?.("Could not read the copied image files. Paste the file's path instead.")
					}
					return
				}
				if (read.kind === 'refused') {
					onNotice?.(read.message)
					return
				}
				if (fromKey) {
					const text = await readClipboardText()
					if (text !== null) {
						insertPastedText(text.replace(/\r\n?/g, '\n'))
						return
					}
				}
				if (read.kind === 'empty') {
					onNotice?.(
						process.env.SSH_CONNECTION || process.env.SSH_TTY
							? 'No image over SSH. Copy the file over, then paste its path.'
							: `No image found in the clipboard. Copy one, then press ${imagePasteKeyName(process.platform, environment.wsl)}.`,
					)
				} else if (read.kind === 'unavailable') {
					onNotice?.(
						read.wsl
							? "Can't reach the Windows clipboard from here. Check that Windows interop is on (powershell.exe must run), or paste the file's path."
							: `Cannot read images from the clipboard here — ${read.detail}.`,
					)
				} else {
					onNotice?.(
						read.detail === 'timed out'
							? "Reading the clipboard took too long. Try again, or paste the file's path."
							: "Could not read an image from the clipboard. Try again, or paste the file's path.",
					)
				}
			} finally {
				clearTimeout(slow)
				finishImageRead()
			}
		})()
	}

	// Bracketed paste is one event even when the terminal splits its bytes.
	// Its newlines are content, never Enter/shortcut events.
	usePaste(
		(text) => {
			if (disabled || hidden) return
			const normalized = text.replace(/\r\n?/g, '\n')
			// A paste is input like any other key: it ends both Esc windows.
			if (editPreviousTimerRef.current) setEditPreviousArmed(false)
			disarmClear()
			if (normalized.length === 0) {
				// Terminals send an empty paste for a clipboard holding only an image.
				if (plainText || !(process.platform === 'darwin' || currentPathEnvironment().wsl)) return
				const now = Date.now()
				if (now - lastEmptyPasteRef.current < 50) return
				lastEmptyPasteRef.current = now
				pasteImageFromClipboard(false)
				return
			}
			// A paste made only of image paths (a dropped file) is attached.
			const paths = plainText ? null : parsePastedImagePaths(normalized, currentPathEnvironment())
			if (paths) {
				// Enter pressed while the files load waits, like a clipboard read.
				imageReadRef.current = true
				// A macOS screenshot preview's file is gone once the preview closes. The path then
				// names nothing, but the picture is still on the clipboard, so that is read instead.
				let readClipboard = false
				void loadImageFiles(paths, imageFileDeps)
					.then((loaded) => {
						if (attachLoaded(loaded)) return
						if (
							loaded.kind === 'text' &&
							process.platform === 'darwin' &&
							isMacScreenshotPreviewPath(normalized)
						) {
							readClipboard = true
							return
						}
						insertPastedText(normalized)
					})
					.finally(() => {
						if (readClipboard) {
							// Keep a waiting Enter: the clipboard read's own finally releases it.
							imageReadRef.current = false
							pasteImageFromClipboard(false)
						} else {
							finishImageRead()
						}
					})
				return
			}
			insertPastedText(normalized)
		},
		{ isActive: !disabled && !hidden },
	)

	/**
	 * In NORMAL and VISUAL the cursor rests on a character, never past the end of its line.
	 * Keys and recalls that leave it there (End, history, undo, a paste) are brought back.
	 */
	const settleVimCursor = (): void => {
		if (!vimOnRef.current || vimRef.current.mode === 'INSERT') return
		const source = valueRef.current
		const position = cursorRef.current
		const start = lineStart(source, position)
		const end = lineEnd(source, position)
		if (end > start && position >= end) placeCursor(previousGraphemeBoundary(source, end), -1)
	}

	/** Undo one edit, as Ctrl+_ does. */
	const undoDraft = (): void => {
		const previous = undoRef.current.undo()
		if (!previous) return
		verticalColumnRef.current = null
		historyDraftRef.current = null
		setHistorySearch(null)
		setHistoryIndex(-1)
		setSelectedIndex(0)
		// An image whose marker the edit took out comes back with it.
		if (previous.attachments) replaceAttachments(previous.attachments)
		setBuffer(previous.value, previous.cursor, 'typed', previous.spans)
	}

	/** Put what the vim machine decided into the box. */
	const applyVim = (before: VimState, result: VimResult): void => {
		const savedBefore = undoRef.current.saved
		vimRef.current = result.state
		if (result.text !== valueRef.current) {
			undoRef.current.breakRun()
			editBuffer(result.text, result.cursor, result.pasted ? 'yank' : 'typed')
		} else {
			verticalColumnRef.current = null
			placeCursor(result.cursor, result.cursor >= cursorRef.current ? 1 : -1)
		}
		// Everything typed between `i` and Esc undoes as one step.
		if (before.mode !== 'INSERT' && result.state.mode === 'INSERT') {
			vimUndoBaseRef.current = savedBefore
		} else if (before.mode === 'INSERT' && result.state.mode !== 'INSERT') {
			const base = vimUndoBaseRef.current
			vimUndoBaseRef.current = null
			if (base !== null) undoRef.current.collapseSince(base)
		}
		publishVim()
		for (const effect of result.effects) {
			if (effect === 'undo') undoDraft()
			else if (effect === 'history-up')
				keyHandlerRef.current?.('', { ...BARE_KEY, upArrow: true }, true)
			// Down on a live draft would open the agents panel; only a recalled line is stepped back from.
			else if (effect === 'history-down' && historyIndexRef.current >= 0)
				keyHandlerRef.current?.('', { ...BARE_KEY, downArrow: true }, true)
			else if (effect === 'history-search')
				keyHandlerRef.current?.('r', { ...BARE_KEY, ctrl: true }, true)
		}
	}

	/** Offer one key to the vim machine; true when it took the key. */
	const vimStep = (input: string, key: Key, hasLiveSuggestions: boolean): boolean => {
		const state = vimRef.current
		let keys: { key: string; ctrl?: boolean; meta?: boolean }[]
		if (state.mode === 'INSERT') {
			// Esc closes an open menu, or leaves shell mode, before it leaves INSERT.
			if (!key.escape || hasLiveSuggestions || shellRef.current) return false
			keys = [{ key: 'Escape' }]
		} else if (key.escape) {
			keys = [{ key: 'Escape' }]
		} else if (key.ctrl || key.meta) {
			keys = [
				{
					key: input || '?',
					...(key.ctrl ? { ctrl: true } : {}),
					...(key.meta ? { meta: true } : {}),
				},
			]
		} else if (key.tab || key.pageUp || key.pageDown || key.home || key.end) {
			return false
		} else if (key.return) {
			keys = [{ key: 'Enter' }]
		} else if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) {
			// Shift+arrows step the effort; an open menu keeps its arrows.
			if (key.shift || (hasLiveSuggestions && (key.upArrow || key.downArrow))) return false
			keys = [
				{ key: key.upArrow ? 'Up' : key.downArrow ? 'Down' : key.leftArrow ? 'Left' : 'Right' },
			]
		} else if (key.backspace) {
			keys = [{ key: 'Backspace' }]
		} else if (key.delete) {
			keys = [{ key: 'Delete' }]
		} else if (input.length > 0 && !input.includes('\n')) {
			keys = Array.from(graphemeSegmenter.segment(input), (segment) => ({ key: segment.segment }))
		} else {
			return false
		}
		const result = vimKeys(state, valueRef.current, cursorRef.current, keys, chipsNow())
		if (!result.handled) {
			// A key the box does not take can still drop a half-typed command (Enter with nothing to send).
			if (result.state.pending !== state.pending && result.state.pending.length === 0) {
				vimRef.current = { ...state, pending: [] }
				publishVim()
			}
			return false
		}
		applyVim(state, result)
		// Image paste stays Ctrl+V in every mode: VISUAL lets go first, then the key goes on.
		if ((key.ctrl || key.meta) && isAction('chat:imagePaste', input, key)) return false
		return true
	}

	const applyArgument = (source: string, matches: ArgumentMatches, step: number) => {
		const count = matches.choices.length
		if (count === 0) return
		const index = ((step % count) + count) % count
		const candidate = matches.choices[index]
		if (candidate === undefined) return
		const replacement = candidate + (matches.end === source.length ? ' ' : '')
		const next = source.slice(0, matches.start) + replacement + source.slice(matches.end)
		const nextCursor = matches.start + replacement.length
		editBuffer(next, nextCursor, 'completion')
		const cycle = { draft: source, matches, index, value: next, cursor: nextCursor }
		argumentCycleRef.current = cycle
		setArgumentCycle(cycle)
	}

	const completeSlashArgument = (backwards: boolean): boolean => {
		const draft = valueRef.current
		if (plainText || shellRef.current || historySearchRef.current || !draft.startsWith('/'))
			return false
		const position = cursorRef.current
		const previous = argumentCycleRef.current
		const direction = backwards ? -1 : 1
		if (previous?.value === draft && previous.cursor === position) {
			applyArgument(previous.draft, previous.matches, previous.index + direction)
			return true
		}
		// Shift+Tab only walks back through a list Tab opened; with none open it
		// keeps its meaning, cycling the permission mode.
		if (backwards) return false
		const context = {
			efforts: reasoningEffortLevels ?? [],
			servers: slashServers ?? [],
			get skills() {
				return userCommands
					.filter((command) => command.source === 'skill' && !command.problem)
					.map((command) => command.name)
			},
			get commands() {
				return builtins
					.filter((command) => command.discoverable !== false)
					.map((command) => command.name)
					.concat(userCommands.map((command) => command.name))
			},
		}
		const matches = matchSlashArguments(draft, position, builtins, context)
		if (!matches) return false
		// Nothing to offer: Tab keeps its other meaning (queueing the draft).
		if (matches.choices.length === 0 && !(loadModelArguments && matches.source === 'models'))
			return false
		const first = 0
		if (!loadModelArguments || matches.source !== 'models') {
			applyArgument(draft, matches, first)
			return true
		}
		const pending = modelCompletionRef.current
		if (pending) {
			pending.index += direction
			return true
		}
		const request = { controller: new AbortController(), index: first }
		modelCompletionRef.current = request
		void loadModelArguments(request.controller.signal).then(
			(models) => {
				if (modelCompletionRef.current !== request) return
				modelCompletionRef.current = null
				if (valueRef.current !== draft || cursorRef.current !== position) return
				const modelMatches = matchSlashArguments(draft, position, builtins, { models })
				if (modelMatches) applyArgument(draft, modelMatches, request.index)
			},
			() => {
				if (modelCompletionRef.current === request) modelCompletionRef.current = null
			},
		)
		return true
	}

	const withKeyHandler = (handler: (input: string, key: Key, vimBypass?: boolean) => void) => {
		const wrapped = (input: string, key: Key, vimBypass = false): void => {
			handler(input, key, vimBypass)
			settleVimCursor()
		}
		keyHandlerRef.current = wrapped
		return wrapped
	}
	// A recall, an undo or a paste can leave the cursor past the last character: settle after
	// the draft changes however it changed.
	useEffect(() => {
		void value
		void cursor
		settleVimCursor()
	})

	useInput(
		withKeyHandler((input, key, vimBypass = false) => {
			// Hidden means the screen belongs to something else, so a keypress
			// aimed at that must not also land here.
			if (disabled || hidden) return
			const argumentMenuOpen = argumentCycleRef.current !== null
			const argumentTab = key.tab && !key.ctrl && !key.meta
			if (!argumentTab) clearArgumentCycle()
			if (argumentMenuOpen && isAction('chat:cancel', input, key) && !escapeInterrupts) return
			if (key.return && imageReadRef.current) {
				deferredEnterRef.current = { input, key }
				return
			}
			const openExternalEditor = (pressed: string): void => {
				if (!onExternalEdit) {
					onNotice?.('External editor support is unavailable in this terminal.')
					return
				}
				const seed = expandChips(valueRef.current, pasteStoreRef.current).trim()
				void onExternalEdit(seed, pressed)
					.then((edited) => {
						// An image the editor text no longer names stays attached: its chip goes back.
						let cleaned = edited.trimEnd()
						for (const attachment of attachmentsRef.current) {
							const chip = chipFor(attachment, idFor(attachment))
							if (!cleaned.includes(chip)) cleaned += `${cleaned ? ' ' : ''}${chip}`
						}
						clearPastes()
						setHistoryIndex(-1)
						setHistorySearch(null)
						setSelectedIndex(0)
						historyDraftRef.current = null
						verticalColumnRef.current = null
						recordUndo(cleaned, null)
						setBuffer(cleaned, cleaned.length, 'editor')
					})
					.catch((error: unknown) => {
						onNotice?.(
							// The editor module words its own refusals for a person ("set VISUAL or EDITOR…").
							error instanceof Error && error.name === 'ExternalEditorError'
								? `Cannot open your editor: ${error.message}.`
								: explainFailure(error, 'Cannot open your editor.'),
						)
					})
			}
			// ctrl+x ctrl+s, a two-key chord: any other key in between drops it.
			const chordArmed = sendNowChordRef.current
			sendNowChordRef.current = false
			if (isChordLead(input, key)) {
				sendNowChordRef.current = true
				return
			}
			if (isAction('task:background', input, key) && onBackgroundCommand?.()) return
			if (chordArmed && isChordAction('chat:killAgents', input, key) && onStopAllAgents) {
				onStopAllAgents()
				return
			}
			if (chordArmed && isChordAction('chat:externalEditor', input, key)) {
				openExternalEditor(pressedKeyLabel('chat:externalEditor', input, key, true))
				return
			}
			if (
				queuedEdit?.available &&
				key.upArrow &&
				!key.meta &&
				!key.shift &&
				valueRef.current.length === 0 &&
				attachmentsRef.current.length === 0
			) {
				// Read from the host's ref, not the last render: Up can follow a paste.
				const taken = queuedEdit.onTakeAll()
				if (taken) {
					restoreDraft(taken)
					return
				}
			}
			const liveMenuClosed = menuClosedForRef.current === valueRef.current
			const liveCommandSuggestions =
				plainText || shellRef.current || liveMenuClosed
					? []
					: matchSlashCommands(valueRef.current, userCommands, builtins)
			const liveMention = liveMenuClosed
				? null
				: activeFileMention(valueRef.current, cursorRef.current)
			const liveFileSuggestions = liveMention
				? matchMentionSuggestions(liveMention.query, mentionCandidates, mentionExtras)
				: []
			const liveSuggestionKind =
				liveCommandSuggestions.length > 0
					? 'command'
					: liveFileSuggestions.length > 0
						? 'file'
						: null
			const liveSuggestionCount =
				liveSuggestionKind === 'command'
					? liveCommandSuggestions.length
					: liveFileSuggestions.length
			const hasLiveSuggestions = liveSuggestionKind !== null
			const liveSelection = Math.min(selectedRef.current, Math.max(0, liveSuggestionCount - 1))
			const acceptSuggestion = (): boolean => {
				if (liveSuggestionKind === 'command') {
					const completed = `/${liveCommandSuggestions[liveSelection]?.name ?? ''} `
					editBuffer(completed, completed.length, 'completion')
					setSelectedIndex(0)
					return true
				}
				if (liveSuggestionKind === 'file' && liveMention) {
					const picked = liveFileSuggestions[liveSelection]
					if (!picked) return false
					const replacement = `${picked.insert} `
					// A quoted token the person closed already: the closing quote
					// belongs to the mention being replaced, not to the text after it.
					const isQuoted = valueRef.current[liveMention.start + 1] === '"'
					const end =
						isQuoted && valueRef.current[liveMention.end] === '"'
							? liveMention.end + 1
							: liveMention.end
					editBuffer(
						valueRef.current.slice(0, liveMention.start) +
							replacement +
							valueRef.current.slice(end),
						liveMention.start + replacement.length,
						'completion',
					)
					setSelectedIndex(0)
					return true
				}
				return false
			}
			if (isAction('chat:recallQueued', input, key) && onRecallQueued) {
				if (valueRef.current.length > 0 || attachmentsRef.current.length > 0) {
					onNotice?.('Send or clear the current draft before recalling a queued message.')
					return
				}
				const recalled = onRecallQueued()
				if (recalled) restoreDraft(recalled)
				return
			}
			if (
				!hasLiveSuggestions &&
				onStepReasoningEffort &&
				isAction('chat:effortLower', input, key)
			) {
				onStepReasoningEffort('lower')
				return
			}
			if (
				!hasLiveSuggestions &&
				onStepReasoningEffort &&
				isAction('chat:effortRaise', input, key)
			) {
				onStepReasoningEffort('raise')
				return
			}
			// Any other key ends both Esc windows: a second Esc after typing, deleting or
			// moving the cursor is a first press again, never the end of the earlier one.
			if (!key.escape) {
				if (editPreviousTimerRef.current) setEditPreviousArmed(false)
				disarmClear()
			}
			// Vim keys come first in NORMAL and VISUAL, and take Esc in INSERT. A history search,
			// a chosen queued message and the keys vim hands back (`vimBypass`) skip them.
			if (
				vimOnRef.current &&
				!vimBypass &&
				historySearchRef.current === null &&
				vimStep(input, key, hasLiveSuggestions)
			)
				return
			const submit = (mode: ComposerSubmitMode): boolean => {
				const pastes = pasteStoreRef.current
				// A held paste becomes its text; an image's marker stays where it was put.
				const toMessage = (draft: string) => expandChips(draft, pastes)
				const typedMessage = toMessage(valueRef.current).trim()
				const shell = shellRef.current
				// Shell mode sends the line the way it was always spelled, `!` first.
				const message = shell ? `!${typedMessage}` : typedMessage
				// An image whose chip was deleted from the text is not sent.
				const currentAttachments = attachmentsRef.current.filter((attachment) =>
					valueRef.current.includes(chipFor(attachment, idFor(attachment))),
				)
				if (typedMessage.length === 0 && currentAttachments.length === 0) return false
				const submittedAttachments = currentAttachments.length > 0 ? currentAttachments : undefined
				for (const attachment of currentAttachments)
					noteAttachmentNumber(attachment, idFor(attachment))
				// Read again from what the last key left, not from the last render.
				const detection = detect(valueRef.current)
				// The message is the draft trimmed: offsets move by what the trim took.
				const whole = toMessage(valueRef.current)
				const lead = whole.length - whole.trimStart().length
				const wholeRanges = expandChipsWithRanges(valueRef.current, pastes).ranges
				// Ranges are offsets in the typed text; a `!` line is a command, not a prompt.
				const pastedRanges = shell ? [] : shiftRanges(wholeRanges, lead, typedMessage.length)
				const armed = detection.hits
					.filter((hit) => hit.state === 'armed')
					.map((hit) => ({
						id: hit.id,
						start: toMessage(valueRef.current.slice(0, hit.start)).length - lead,
						end: toMessage(valueRef.current.slice(0, hit.end)).length - lead,
					}))
				onSubmit(message, submittedAttachments, mode, {
					source: 'composer',
					triggers: armed,
					onlyTriggers:
						armed.length > 0 && detection.onlyTriggers && currentAttachments.length === 0,
					...(pastedRanges.length > 0 ? { pasted: pastedRanges } : {}),
				})
				reset()
				// The box is empty because of Enter: a `←` typed ahead of the reply must not leave it.
				leftGestureRef.current.noteSent()
				// A draft set aside comes back once the message in its place is sent.
				const stashed = stashRef.current
				if (stashed && !message.startsWith('/')) {
					stashRef.current = null
					restoreDraft(stashed)
					onFooterNotice?.({
						key: STASH_KEY,
						text: 'Draft restored',
						priority: 'immediate',
						timeoutMs: STASH_RESTORED_NOTICE_MS,
					})
				}
				return true
			}
			if (chordArmed && isChordAction('chat:sendNow', input, key) && onSendNow) {
				// With text in the box, send-now sends that text first (it reaches the
				// reply being cut); with an empty box it sends what is already waiting.
				// A slash or `!` line is a command, not a message: it runs on its own
				// and leaves the reply alone.
				const typed = valueRef.current.trim()
				const isCommand = shellRef.current || typed.startsWith('/')
				if (turnActive) submit('submit')
				if (!(turnActive && isCommand)) onSendNow()
				return
			}
			if (isAction('chat:newline', input, key) || input === '\n') {
				const position = cursorRef.current
				editBuffer(
					`${valueRef.current.slice(0, position)}\n${valueRef.current.slice(position)}`,
					position + 1,
				)
				return
			}
			if (isAction('chat:undo', input, key)) {
				undoDraft()
				return
			}
			// A key that opens a chooser keeps what was typed: the draft goes to the
			// host with the request and comes back when the chooser closes.
			const typedDraft = (): Omit<ComposerDraft, 'token'> | undefined => {
				const text = expandChips(valueRef.current, pasteStoreRef.current)
				if (text.trim().length === 0 && attachmentsRef.current.length === 0) return undefined
				return {
					text,
					...(attachmentsRef.current.length ? { attachments: attachmentsRef.current } : {}),
				}
			}
			if (isAction('chat:modelPicker', input, key) && !plainText) {
				const draft = typedDraft()
				onSubmit('/model', undefined, 'submit', {
					source: 'keybinding',
					...(draft ? { draft } : {}),
				})
				return
			}
			if (isAction('chat:thinkingToggle', input, key) && !plainText) {
				onToggleThinking?.()
				return
			}
			if (isAction('chat:stash', input, key) && historySearchRef.current === null && !plainText) {
				const empty = valueRef.current.trim().length === 0 && attachmentsRef.current.length === 0
				if (empty) {
					const stashed = stashRef.current
					if (!stashed) return
					stashRef.current = null
					onFooterNoticeRemove?.(STASH_KEY)
					restoreDraft(stashed)
					return
				}
				const draft = expandChips(valueRef.current, pasteStoreRef.current)
				// A draft already set aside is not overwritten: the two trade places,
				// and the same key swaps them back.
				const earlier = stashRef.current
				stashRef.current = {
					text: draft,
					...(attachmentsRef.current.length ? { attachments: attachmentsRef.current } : {}),
				}
				reset()
				if (earlier) restoreDraft(earlier)
				onFooterNotice?.({
					key: STASH_KEY,
					text: earlier
						? `Swapped with the draft set aside · ${primaryKeyLabel('chat:stash')} to swap back`
						: `Draft set aside · ${primaryKeyLabel('chat:stash')} to bring it back`,
					priority: 'immediate',
					timeoutMs: STASH_NOTICE_MS,
				})
				return
			}
			if (
				isAction('history:search', input, key) ||
				(historySearchRef.current !== null && isAction('historySearch:newer', input, key))
			) {
				verticalColumnRef.current = null
				const browsedHistoryDraft = historyDraftRef.current
				historyDraftRef.current = null
				setHistoryIndex(-1)
				let search = historySearchRef.current
				if (!search) {
					const query = valueRef.current
					const normalizedQuery = query.toLowerCase()
					search = {
						draft: browsedHistoryDraft ?? {
							value: query,
							cursor: cursorRef.current,
							spans: spansRef.current,
							shell: shellRef.current,
						},
						query,
						matches: [...history]
							.reverse()
							.filter((entry) => entry.toLowerCase().includes(normalizedQuery)),
						position: -1,
					}
				}
				const position = isAction('history:search', input, key)
					? Math.min(search.position + 1, search.matches.length - 1)
					: Math.max(search.position - 1, -1)
				const next = { ...search, position }
				setHistorySearch(next)
				if (position < 0) {
					setShellMode(next.draft.shell === true)
					setBuffer(next.draft.value, next.draft.cursor, 'typed', next.draft.spans)
				} else recallEntry(next.matches[position] ?? next.draft.value)
				return
			}
			if (historySearchRef.current && !escapeInterrupts) {
				// While the search is open, text and Backspace edit what is searched for.
				// Enter, Esc, Ctrl+R, Ctrl+S and Ctrl+C keep their own meaning below.
				const search = historySearchRef.current
				let query: string | null = null
				if (key.backspace || key.delete) {
					if (search.query.length === 0) {
						// Backspace on an empty query leaves the search, as Ctrl+C does.
						setHistorySearch(null)
						setShellMode(search.draft.shell === true)
						setBuffer(search.draft.value, search.draft.cursor, 'typed', search.draft.spans)
						return
					}
					query = search.query.slice(0, previousGraphemeBoundary(search.query, search.query.length))
				} else if (
					!key.ctrl &&
					!key.meta &&
					!key.escape &&
					!key.return &&
					!key.tab &&
					!key.upArrow &&
					!key.downArrow &&
					!key.leftArrow &&
					!key.rightArrow &&
					!key.pageUp &&
					!key.pageDown &&
					!key.home &&
					!key.end &&
					input.length > 0
				) {
					query = search.query + input.replace(/[\r\n]+/g, ' ')
				}
				if (query !== null) {
					const normalizedQuery = query.toLowerCase()
					const matches = [...history]
						.reverse()
						.filter((entry) => entry.toLowerCase().includes(normalizedQuery))
					const position = matches.length > 0 ? 0 : -1
					setHistorySearch({ ...search, query, matches, position })
					if (position < 0) {
						setShellMode(search.draft.shell === true)
						setBuffer(search.draft.value, search.draft.cursor, 'typed', search.draft.spans)
					} else recallEntry(matches[0] ?? search.draft.value)
					return
				}
			}
			if (key.return) {
				if (liveSuggestionKind === 'command') {
					// Run the highlighted command.
					onSubmit(`/${liveCommandSuggestions[liveSelection]?.name ?? ''}`, undefined, 'submit', {
						source: 'composer-dropdown',
					})
					reset()
					return
				}
				if (acceptSuggestion()) return
				// A backslash right before the cursor turns Enter into a new line: the
				// backslash goes, the line break takes its place. A doubled backslash is
				// an escaped one and stays.
				const position = cursorRef.current
				const before = valueRef.current.slice(0, position)
				if (trailingBackslashes(before) % 2 === 1) {
					editBuffer(`${before.slice(0, -1)}\n${valueRef.current.slice(position)}`, position)
					return
				}
				submit('submit')
				return
			}
			if (argumentTab && liveSuggestionKind !== 'file' && completeSlashArgument(key.shift)) return
			if (isAction('chat:cycleMode', input, key)) {
				// Shift+Tab cycles the permission mode. Before the plain-Tab
				// branch below, which would otherwise queue the draft.
				onCycleMode?.()
				return
			}
			if (isAction('chat:queue', input, key)) {
				if (plainText) return
				// Tab right after Esc closed a menu brings the menu back; it must not
				// send the half-typed command or mention.
				if (liveMenuClosed) {
					setMenuClosedFor(null)
					return
				}
				if (acceptSuggestion()) return
				// An empty composer with a suggested next message: Tab takes it.
				const suggested = promptSuggestionRef.current
				if (
					suggested !== undefined &&
					valueRef.current.length === 0 &&
					attachmentsRef.current.length === 0
				) {
					setBuffer(suggested, undefined, 'typed')
					return
				}
				submit('queue')
				return
			}
			if (historySearchRef.current && !escapeInterrupts && isAction('app:interrupt', input, key)) {
				// Ctrl+C backs out of the search to the draft that was there before.
				const before = historySearchRef.current.draft
				setHistorySearch(null)
				setShellMode(before.shell === true)
				setBuffer(before.value, before.cursor, 'typed', before.spans)
				return
			}
			if (isAction('chat:cancel', input, key)) {
				// A running turn owns Esc. App aborts it on this same keypress,
				// and clearing the draft too would punish the operator for
				// following the hint the status bar is showing them.
				if (escapeInterrupts) return
				// Esc leaves the search with the match it found in the box.
				if (historySearchRef.current) {
					setHistorySearch(null)
					return
				}
				// An open suggestion menu takes the Esc: it closes, the draft stays,
				// and the clear window is not armed.
				if (hasLiveSuggestions) {
					setMenuClosedFor(valueRef.current)
					return
				}
				// Esc in shell mode goes back to a prompt and keeps what was typed.
				if (shellRef.current) {
					setShellMode(false)
					return
				}
				const empty = valueRef.current.length === 0 && attachmentsRef.current.length === 0
				if (empty && onEditPrevious) {
					if (editPreviousTimerRef.current) {
						setEditPreviousArmed(false)
						onEditPrevious()
					} else setEditPreviousArmed(true)
					return
				}
				if (empty) return
				// One Esc on a typed draft only says how to clear it: a stray key
				// should not throw the text away. The second inside the window does.
				if (clearArmRef.current !== null) {
					clearTimeout(clearArmRef.current)
					clearArmRef.current = null
					onFooterNoticeRemove?.(ESC_CLEAR_KEY)
					// A cleared draft stays recallable, like a submitted line.
					const cleared = expandChips(valueRef.current, pasteStoreRef.current)
					if (cleared.trim().length > 0) onClearedDraft?.(cleared)
					reset()
					return
				}
				const timer = setTimeout(() => {
					clearArmRef.current = null
				}, ESC_CLEAR_WINDOW_MS)
				timer.unref?.()
				clearArmRef.current = timer
				onFooterNotice?.({
					key: ESC_CLEAR_KEY,
					text: 'Esc again to clear',
					priority: 'immediate',
					timeoutMs: ESC_CLEAR_NOTICE_MS,
				})
				return
			}
			// Backspace on an empty shell draft leaves shell mode and deletes nothing.
			if (
				key.backspace &&
				shellRef.current &&
				valueRef.current.length === 0 &&
				attachmentsRef.current.length === 0
			) {
				setShellMode(false)
				return
			}
			if (isAction('edit:deleteWordBack', input, key) && key.backspace) {
				const source = valueRef.current
				const position = cursorRef.current
				const [start] = wholeRange(previousWordBoundary(source, position), position)
				if (start < position) killBufferRef.current = source.slice(start, position)
				const result = deletePreviousWordAt(valueRef.current, cursorRef.current)
				editBuffer(result.value, result.cursor)
				return
			}
			if (key.backspace) {
				const position = cursorRef.current
				// A marker goes whole: half of one would send its brackets as text.
				const chip = chipsNow().find((range) => range.end === position)
				if (chip) {
					editBuffer(
						valueRef.current.slice(0, chip.start) + valueRef.current.slice(position),
						chip.start,
					)
					return
				}
				// Right after an armed keyword, Backspace drops the trigger first
				// and deletes nothing; the next Backspace deletes as usual.
				const keyword = detect(valueRef.current).hits.find(
					(hit) => hit.state === 'armed' && hit.id === 'hypermode' && hit.end === position,
				)
				if (keyword && keyword.end - keyword.start === 'hypermode'.length) {
					setOverride(keyword, 'dropped')
					return
				}
				const previous = previousGraphemeBoundary(valueRef.current, position)
				editBuffer(valueRef.current.slice(0, previous) + valueRef.current.slice(position), previous)
				return
			}
			if (isAction('edit:deleteForward', input, key)) {
				const position = cursorRef.current
				const next = nextGraphemeBoundary(valueRef.current, position)
				editBuffer(valueRef.current.slice(0, position) + valueRef.current.slice(next), position)
				return
			}
			if (isAction('edit:wordLeft', input, key)) {
				verticalColumnRef.current = null
				placeCursor(previousWordBoundary(valueRef.current, cursorRef.current), -1)
				return
			}
			if (isAction('edit:wordRight', input, key)) {
				verticalColumnRef.current = null
				placeCursor(nextWordBoundary(valueRef.current, cursorRef.current), 1)
				return
			}
			if (key.leftArrow && onOpenWorkspaces) {
				const verdict = leftGestureRef.current.press({
					empty: valueRef.current.length === 0,
					attachments: attachmentsRef.current.length > 0,
					busy: replyRunning,
					shift: key.shift,
					ctrl: key.ctrl,
					meta: key.meta,
				})
				if (verdict === 'fire') {
					onFooterNoticeRemove?.(WORKSPACES_HINT_KEY)
					onOpenWorkspaces()
					return
				}
				if (verdict === 'arm') {
					onFooterNotice?.({
						key: WORKSPACES_HINT_KEY,
						text: `Press ← again to open ${screenName}`,
						priority: 'immediate',
						timeoutMs: ARM_MS,
					})
					return
				}
				if (verdict === 'swallow') return
			} else if (
				key.leftArrow &&
				!key.shift &&
				!key.ctrl &&
				!key.meta &&
				onOpenAgents &&
				replyRunning &&
				leftArrowOpensAgents &&
				valueRef.current.length === 0 &&
				attachmentsRef.current.length === 0
			) {
				// Two presses: the first says what the second does, so a stray arrow opens nothing.
				const at = Date.now()
				const armedAt = agentsArmedAtRef.current
				if (armedAt !== undefined && at - armedAt <= ARM_MS) {
					if (at - armedAt < REPEAT_MS) return
					agentsArmedAtRef.current = undefined
					onFooterNoticeRemove?.(AGENTS_HINT_KEY)
					onOpenAgents()
					return
				}
				agentsArmedAtRef.current = at
				onFooterNotice?.({
					key: AGENTS_HINT_KEY,
					text: 'Press ← again to open agents',
					priority: 'immediate',
					timeoutMs: ARM_MS,
				})
				return
			}
			if (isAction('edit:charLeft', input, key)) {
				verticalColumnRef.current = null
				placeCursor(previousGraphemeBoundary(valueRef.current, cursorRef.current), -1)
				return
			}
			if (isAction('edit:charRight', input, key)) {
				verticalColumnRef.current = null
				placeCursor(nextGraphemeBoundary(valueRef.current, cursorRef.current), 1)
				return
			}
			if (key.pageUp && !hasLiveSuggestions && onScrollTranscript) {
				onScrollTranscript()
				return
			}
			if (hasLiveSuggestions && (key.home || key.end || key.pageUp || key.pageDown)) {
				if (key.home) setSelectedIndex(0)
				else if (key.end) setSelectedIndex(liveSuggestionCount - 1)
				else if (key.pageUp) setSelectedIndex((index) => Math.max(0, index - suggestionWindow))
				else
					setSelectedIndex((index) => Math.min(liveSuggestionCount - 1, index + suggestionWindow))
				return
			}
			if (isAction('edit:lineStart', input, key)) {
				verticalColumnRef.current = null
				placeCursor(lineStart(valueRef.current, cursorRef.current), -1)
				return
			}
			if (isAction('edit:lineEnd', input, key)) {
				verticalColumnRef.current = null
				placeCursor(lineEnd(valueRef.current, cursorRef.current), 1)
				return
			}
			if (isAction('edit:linePrevious', input, key)) {
				if (hasLiveSuggestions) {
					setSelectedIndex((i) => Math.max(0, i - 1))
					return
				}
				const vertical = verticalCursor(
					valueRef.current,
					cursorRef.current,
					-1,
					verticalColumnRef.current ?? undefined,
				)
				if (vertical) {
					verticalColumnRef.current = vertical.column
					placeCursor(vertical.cursor, -1)
					return
				}
				verticalColumnRef.current = null
				if (history.length === 0) return
				if (historyIndexRef.current < 0) {
					historyDraftRef.current = {
						value: valueRef.current,
						cursor: cursorRef.current,
						spans: spansRef.current,
						shell: shellRef.current,
					}
				}
				const next = Math.min(historyIndexRef.current + 1, history.length - 1)
				setHistoryIndex(next)
				recallEntry(history[history.length - 1 - next] ?? '')
				return
			}
			if (isAction('edit:lineNext', input, key)) {
				if (hasLiveSuggestions) {
					setSelectedIndex((i) => Math.min(liveSuggestionCount - 1, i + 1))
					return
				}
				const vertical = verticalCursor(
					valueRef.current,
					cursorRef.current,
					1,
					verticalColumnRef.current ?? undefined,
				)
				if (vertical) {
					verticalColumnRef.current = vertical.column
					placeCursor(vertical.cursor, 1)
					return
				}
				verticalColumnRef.current = null
				if (historyIndexRef.current < 0) {
					// Reached only with the caret on the last line, no suggestion list
					// and history on the live draft. A typed draft goes into the rows
					// untouched and is waiting when Up brings the keyboard back.
					if (attachmentsRef.current.length === 0) {
						onOpenAgentPanel?.()
					}
					return
				}
				if (historyIndexRef.current === 0) {
					const draft = historyDraftRef.current
					historyDraftRef.current = null
					setHistoryIndex(-1)
					setShellMode(draft?.shell === true)
					setBuffer(draft?.value ?? '', draft?.cursor ?? 0, 'typed', draft?.spans ?? [])
					return
				}
				const next = historyIndexRef.current - 1
				setHistoryIndex(next)
				recallEntry(history[history.length - 1 - next] ?? '')
				return
			}
			if (isAction('chat:externalEditor', input, key)) {
				openExternalEditor(pressedKeyLabel('chat:externalEditor', input, key))
				return
			}
			// Ctrl+V / Alt+V: pull an image off the clipboard and hold it as an attachment.
			//
			// Every outcome says something. The status bar advertises this key, so
			// a press that produces no chip and no words is indistinguishable from
			// a key that was never wired up — and the operator's next move differs
			// per reason: copy an image, install a tool, or stop pressing it.
			if (isAction('chat:imagePaste', input, key)) {
				if (plainText) {
					onNotice?.(
						'Messages to a child accept text. Paste text using the terminal paste command.',
					)
					return
				}
				pasteImageFromClipboard(true)
				return
			}
			if (isAction('edit:deleteWordBack', input, key)) {
				const source = valueRef.current
				const position = cursorRef.current
				const [start] = wholeRange(previousWordBoundary(source, position), position)
				if (start < position) killBufferRef.current = source.slice(start, position)
				const result = deletePreviousWordAt(valueRef.current, cursorRef.current)
				editBuffer(result.value, result.cursor)
				return
			}
			if (isAction('edit:deleteToLineStart', input, key)) {
				const position = cursorRef.current
				const [start] = wholeRange(lineStart(valueRef.current, position), position)
				if (start < position) killBufferRef.current = valueRef.current.slice(start, position)
				editBuffer(valueRef.current.slice(0, start) + valueRef.current.slice(position), start)
				return
			}
			if (isAction('edit:deleteToLineEnd', input, key)) {
				const position = cursorRef.current
				const [, end] = wholeRange(position, lineEnd(valueRef.current, position))
				if (position < end) killBufferRef.current = valueRef.current.slice(position, end)
				editBuffer(valueRef.current.slice(0, position) + valueRef.current.slice(end), position)
				return
			}
			if (isAction('edit:deleteWordForward', input, key)) {
				const source = valueRef.current
				const position = cursorRef.current
				const [, end] = wholeRange(position, nextWordBoundary(source, position))
				if (position < end) killBufferRef.current = source.slice(position, end)
				const result = deleteNextWordAt(valueRef.current, cursorRef.current)
				editBuffer(result.value, result.cursor)
				return
			}
			if (isAction('edit:yank', input, key)) {
				const killed = killBufferRef.current
				if (killed.length === 0) return
				const position = cursorRef.current
				editBuffer(
					valueRef.current.slice(0, position) + killed + valueRef.current.slice(position),
					position + killed.length,
					'yank',
				)
				return
			}
			// Alt+W: drop the trigger nearest the cursor, or bring one back, or
			// arm one the row only suggested.
			if (isAction('chat:triggerToggle', input, key)) {
				toggleNearestTrigger()
				return
			}
			if (key.ctrl || key.meta) return
			if (input.length === 0) return
			// A multi-line chunk arriving in one keypress is a paste — hold it as
			// an attachment chip instead of flooding the input. A long chunk on
			// ONE line is not: it is what typing looks like when keystrokes queue
			// up behind a busy render and arrive in a single read. Held as a chip
			// it was joined back to the typed text with a paragraph break, which
			// split the word it landed in two ("subag" / "ents") in the message
			// the model received. A real paste reaches `usePaste` above, where a
			// long one is still a chip.
			if (input.includes('\n')) {
				const position = cursorRef.current
				const inserted = isChipPaste(input, terminal.rows ?? 24) ? holdPaste(input) : input
				setSelectedIndex(0)
				editBuffer(
					valueRef.current.slice(0, position) + inserted + valueRef.current.slice(position),
					position + inserted.length,
					'pasted',
				)
				return
			}
			// `!` as the first thing in an empty draft turns the box into a shell line;
			// the character itself is not kept. Anywhere else it is just a character.
			if (
				input === '!' &&
				!plainText &&
				!shellRef.current &&
				valueRef.current.length === 0 &&
				attachmentsRef.current.length === 0
			) {
				setShellMode(true)
				return
			}
			setSelectedIndex(0)
			const position = cursorRef.current
			// One grapheme is a key. More in one chunk is queued keys or a paste
			// without bracketed-paste markers; nothing here can tell which, so it
			// does not count as typed.
			let graphemes = 0
			for (const _ of graphemeSegmenter.segment(input)) if (++graphemes > 1) break
			editBuffer(
				valueRef.current.slice(0, position) + input + valueRef.current.slice(position),
				position + input.length,
				graphemes > 1 ? 'burst' : 'typed',
			)
		}),
		// A text prompt hides the composer without disabling it. Keep this
		// listener attached across that transition: Ink installs it in an
		// effect after painting, so reattaching on unhide can lose the first key.
		// The guard above ignores keys while another prompt owns the screen.
		{ isActive: !disabled },
	)

	// After every hook, so the component keeps its state while it is off screen.
	// This is the whole fix: React preserves a mounted component's state, and
	// preserving it is what an unmounting ternary could not do.
	// The queued-messages hint is offered for the first few appearances, then the
	// plain placeholder takes over. The decision is made while rendering, so the
	// frame that first shows the placeholder already has the right words in it.
	const queuedHintWanted =
		(!disabled || railFocused) && value.length === 0 && queuedEdit?.available === true
	const settledEpisode = nextQueuedHintEpisode(queuedHintEpisode, queuedHintWanted)
	if (settledEpisode !== queuedHintEpisode) setQueuedHintEpisode(settledEpisode)
	useEffect(() => {
		if (queuedHintEpisode.active && queuedHintEpisode.show)
			queuedHintCount?.write(queuedHintEpisode.count)
	}, [queuedHintEpisode, queuedHintCount])

	if (hidden) return null

	const modelIntent =
		!plainText && !shellMode && !attachments.length ? parseModelSelectionIntent(value) : undefined
	const effortIntent =
		!plainText && !shellMode && !attachments.length
			? /^\/effort\s+([a-z]+)$/.exec(value.trim())?.[1]
			: undefined
	const effortAvailable =
		effortIntent === 'default' ||
		(effortIntent !== undefined && reasoningEffortLevels?.includes(effortIntent))
	void triggerVersion
	const detection = !modelIntent && !effortIntent && !disabled ? detect(value) : EMPTY_DETECTION
	const triggerRow = triggers
		? tagRow(detection, {
				columns: Math.max(1, (terminal.columns ?? 80) - 4),
				turnActive,
				highestEffort: triggers.highestEffort,
				standaloneAllowed: attachments.length === 0,
			})
		: null
	// A marker reads as an object, not as typed words: its own colour, brackets kept.
	const styledSpans = [
		...detection.hits.flatMap((hit) =>
			hit.state === 'armed' || hit.state === 'unavailable'
				? [{ start: hit.start, end: hit.end, style: hit.state }]
				: [],
		),
		...chipsNow().map((chip) => ({ start: chip.start, end: chip.end, style: 'chip' as const })),
	].sort((a, b) => a.start - b.start)
	const beforeSegments = displaySegments(value, displayValue.start, cursor, styledSpans)
	const afterSegments = displaySegments(value, cursor, displayValue.end, styledSpans)
	// NORMAL and VISUAL draw the cursor as a block over a character, and VISUAL marks what is selected.
	const vimNow = vimOn ? vimRef.current : null
	const blockCursor = vimNow !== null && vimNow.mode !== 'INSERT' && !disabled
	const blockLine = (): ReactNode[] => {
		const from = displayValue.start
		const to = displayValue.end
		const charEnd =
			cursor < value.length && value[cursor] !== '\n' ? nextGraphemeBoundary(value, cursor) : cursor
		const picked = vimNow ? vimSelection(vimNow, value, cursor) : null
		const lit: readonly [number, number] =
			picked && picked[1] > picked[0]
				? [Math.max(from, picked[0]), Math.min(to, picked[1])]
				: [cursor, charEnd]
		const lead = Math.max(from, Math.min(lit[0], to))
		const trail = Math.max(lead, Math.min(lit[1], to))
		return [
			<Fragment key="vim-before">
				{renderSegments(displaySegments(value, from, lead, styledSpans))}
			</Fragment>,
			trail > lead ? (
				<Text key="vim-cursor" inverse>
					{renderSegments(displaySegments(value, lead, trail, styledSpans))}
				</Text>
			) : (
				<Text key="vim-cursor" inverse>
					{' '}
				</Text>
			),
			<Fragment key="vim-after">
				{renderSegments(displaySegments(value, trail, to, styledSpans))}
			</Fragment>,
		]
	}
	const shown = railFocused
	const shellGlyph = shellMode && !(disabled && !shown)
	const promptGlyph = disabled && !shown ? '…' : shellGlyph ? '!' : '❯'
	// Shell mode clears the placeholder: the `!` and the green rules already say what the line is.
	const showPlaceholder = (!disabled || shown) && value.length === 0 && !shellMode
	const historySearchQuery = historySearch
		? composerDisplayValue(historySearch.query, historySearch.query.length)
		: null
	return (
		<Box flexDirection="column">
			{effortIntent ? (
				<Box>
					<Text color={effortAvailable ? theme.accent.tool : theme.status.warn}>
						Effort: {effortIntent} · {effortAvailable ? 'requested' : 'unavailable for this model'}
					</Text>
				</Box>
			) : null}
			{modelIntent ? (
				<Box>
					<Text color={theme.accent.tool}>Model: {modelIntent.query} · requested</Text>
				</Box>
			) : null}
			{triggerRow ? (
				<Box>
					<Text
						color={
							detection.hits.some((hit) => hit.state === 'armed')
								? theme.accent.trigger
								: theme.text.muted
						}
						wrap="truncate-end"
					>
						{triggerRow}
					</Text>
				</Box>
			) : null}
			<Box>
				{badge !== undefined && !shellGlyph ? (
					<Box width={stringWidth(badge.text) + 1} flexShrink={0}>
						<Text color={paint(badge.color)} bold>
							{badge.text}
						</Text>
					</Box>
				) : (
					<Box width={2} flexShrink={0}>
						<Text color={shellGlyph ? theme.accent.shellMode : theme.text.muted} bold={shellGlyph}>
							{promptGlyph}
						</Text>
					</Box>
				)}
				<Box flexGrow={1}>
					{showPlaceholder ? (
						<Text color={theme.text.muted}>
							{settledEpisode.active && settledEpisode.show
								? QUEUED_HINT
								: promptSuggestion !== undefined
									? `${promptSuggestion} · Tab to use`
									: placeholder}
						</Text>
					) : (
						<Text color={disabled ? theme.text.muted : theme.text.primary} wrap="wrap">
							{displayValue.leadingEllipsis ? '… ' : ''}
							{blockCursor ? (
								blockLine()
							) : (
								<>
									{renderSegments(beforeSegments)}
									{disabled ? null : <Text color={theme.border.focus}>▏</Text>}
									{renderSegments(afterSegments)}
								</>
							)}
							{argumentHint ? <Text color={theme.text.muted}>{argumentHint}</Text> : null}
							{displayValue.trailingEllipsis ? ' …' : ''}
						</Text>
					)}
				</Box>
			</Box>
			{historySearch && historySearchQuery ? (
				<Box paddingTop={1}>
					<Text color={theme.text.muted}>
						history “{historySearchQuery.leadingEllipsis ? '… ' : ''}
						{historySearchQuery.before}” ·{' '}
						{historySearch.position < 0
							? `draft · ${historySearch.matches.length} match${historySearch.matches.length === 1 ? '' : 'es'}`
							: `${historySearch.position + 1}/${historySearch.matches.length}`}{' '}
						· Ctrl+R older · Ctrl+S newer · Esc keep · Ctrl+C restore
					</Text>
				</Box>
			) : null}
			{visibleArguments ? (
				<Box flexDirection="column" paddingTop={1} width="100%">
					{visibleArguments.matches.choices
						.slice(argumentStart, argumentStart + suggestionWindow)
						.map((choice, offset) => {
							const active = argumentStart + offset === visibleArguments.index
							return (
								<Text
									key={choice}
									color={active ? theme.accent.user : theme.text.secondary}
									bold={active}
									wrap="truncate-end"
								>
									{truncateChoiceText(`${active ? '› ' : '  '}${choice}`, menuTextWidth)}
								</Text>
							)
						})}
					<Text color={theme.text.muted}>
						{fitHints(
							[
								{
									text: `${visibleArguments.index + 1}/${visibleArguments.matches.choices.length}`,
									rank: 5,
								},
								{ text: 'Tab next', rank: 5 },
								{ text: 'Shift+Tab back', rank: 5 },
							],
							menuTextWidth,
						)}
					</Text>
				</Box>
			) : suggestionKind === 'command' ? (
				<Box flexDirection="column" paddingTop={1} width="100%">
					{visibleCommandSuggestions.map((cmd, i) => {
						const absoluteIndex = suggestionStart + i
						return (
							<Box key={cmd.name} width="100%" flexDirection="row">
								<Box width={commandColumnWidth} flexShrink={0}>
									<Text
										color={absoluteIndex === selIdx ? theme.accent.user : theme.text.secondary}
										bold={absoluteIndex === selIdx}
									>
										{truncateChoiceText(
											`${absoluteIndex === selIdx ? '› ' : '  '}/${cmd.name}`,
											Math.max(1, commandColumnWidth - 1),
										)}
									</Text>
								</Box>
								<Box flexGrow={1} minWidth={0} flexDirection="column">
									{clampDescription(cmd.description, descriptionWidth).map((line, at) => (
										<Text key={`${cmd.name}:${at}`} color={theme.text.muted} wrap="truncate-end">
											{line}
										</Text>
									))}
								</Box>
							</Box>
						)
					})}
					<Text color={theme.text.muted}>
						{fitHints(
							[
								{ text: `${selIdx + 1}/${commandSuggestions.length}`, rank: 5 },
								{ text: '↑↓ select', rank: 5 },
								{ text: 'PgUp/PgDn jump', short: 'PgUp/PgDn', rank: 1 },
								{ text: 'enter run', rank: 5 },
								{ text: 'tab complete', rank: 3 },
							],
							menuTextWidth,
						)}
					</Text>
				</Box>
			) : suggestionKind === 'file' ? (
				<Box flexDirection="column" paddingTop={1} width="100%">
					{visibleFileSuggestions.map((row, i) => {
						const absoluteIndex = suggestionStart + i
						return (
							<Text
								key={`${row.kind}:${row.label}`}
								color={absoluteIndex === selIdx ? theme.accent.user : theme.text.secondary}
								bold={absoluteIndex === selIdx}
								wrap="truncate-end"
							>
								{absoluteIndex === selIdx ? '› ' : '  '}@{row.label}
								{row.description ? (
									<Text color={theme.text.muted} bold={false}>
										{'  '}
										{row.description}
									</Text>
								) : null}
							</Text>
						)
					})}
					<Text color={theme.text.muted}>
						{fitHints(
							[
								{ text: `${selIdx + 1}/${fileSuggestions.length}`, rank: 5 },
								{ text: '↑↓ select', rank: 5 },
								{ text: 'PgUp/PgDn jump', short: 'PgUp/PgDn', rank: 1 },
								{ text: 'enter / tab insert', short: 'enter insert', rank: 4 },
							],
							menuTextWidth,
						)}
					</Text>
				</Box>
			) : null}
		</Box>
	)
}

/** The chip that stands for the attachment with this stable `id` in the draft text. */
function chipFor(attachment: MessageAttachment, id: number): string {
	return attachmentChip(isDocumentLike(attachment) ? 'Document' : 'Image', id)
}

function isDocumentLike(attachment: MessageAttachment): boolean {
	return (
		attachment.type === 'document' || (attachment.type === 'stored' && attachment.kind !== 'image')
	)
}
