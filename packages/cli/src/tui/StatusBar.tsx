/**
 * One-line composer footer, directly below the input box.
 *
 * Left to right, items joined by a dim ` · `: the permission mode (`⏵⏵ bypass
 * permissions on`, colored by mode, with its cycle key while it fits), the
 * pull request for the branch (`PR #592`, underlined, colored by review
 * state), the background pills (`2 shells`, `1 monitor`), the reasoning effort when
 * the operator has set one, then the hints: `esc to interrupt` while a turn
 * runs, `← 2 agents` when the empty composer's left arrow opens them, and
 * `↓ to manage` when the empty composer's down arrow reaches the shells or
 * the agents rail. Right-aligned: an interaction hint, else the notice that is
 * up (the context meter, `Esc again to clear`), else a durable goal, else the model identity,
 * which is Namzu's own addition and the first thing to go when the row is narrow. The right side owns its
 * columns first so a long mode label cannot erase the key that exits a
 * prompt. The folder is not here; the header names it.
 */

import { Box, type DOMElement, Text, useWindowSize } from 'ink'
import { useContext, useEffect, useRef, useState } from 'react'
import stringWidth from 'string-width'

import type { PermissionMode } from '../permissions/mode.js'
import { fitHintText } from './key-hints.js'
import type { NoticeTone } from './notifications.js'
import { PointerRegionsContext } from './pointer/context.js'
import { elementRect } from './pointer/regions.js'
import type { PrFooterState, PrReview } from './pr-status.js'
import { terminalWebHyperlink } from './terminal-hyperlinks.js'
import { theme } from './theme.js'
import type { VimMode } from './vim/index.js'

export interface StatusBarProps {
	readonly provider: string | null
	readonly model: string | null
	/** An explicit reasoning-effort override; omitted/undefined means the model's own default, which this footer does not name. */
	readonly effort?: string | null
	/** The standing hypermode is on: the effort item reads `effort high · hypermode`. */
	readonly hypermode?: boolean
	/**
	 * Fast inference is on for this conversation: shown as `fast`, or `ultrafast`
	 * for the faster tier (`true` is the fast tier), never when off.
	 */
	readonly fast?: boolean | 'fast' | 'ultrafast'
	/** Ambient durable goal status; interaction hints take precedence. */
	readonly goal?: string | null
	readonly state: 'idle' | 'thinking' | 'tool' | 'awaiting-permission'
	readonly hint?: string
	/** Draw the hint dim (a passing notice such as the exit reminder) rather than in the state's colour. */
	readonly hintDim?: boolean
	/**
	 * The notice that is up (`notifications.ts`): it takes the right end when no
	 * hint claims it, ahead of the goal and the model, and is dim unless it names
	 * a tone. It does not stand in for the hint line, so `esc to interrupt` stays.
	 */
	readonly notice?: { readonly text: string; readonly tone?: NoticeTone } | null
	/**
	 * A dialog or picker owns the keyboard and prints its own keys. One rule
	 * for every such screen: the footer keeps the mode and its facts, and names
	 * no key the screen does not answer to, neither the cycle key nor
	 * `esc to interrupt` (Esc belongs to the dialog).
	 */
	readonly dialogOpen?: boolean
	/**
	 * The message box's vim mode. The footer says `-- INSERT --`, `-- VISUAL --` or `-- VISUAL LINE --`
	 * at the left end of the row, and says nothing in NORMAL (nor when a dialog owns the keyboard).
	 */
	readonly vimMode?: VimMode
	/** The mode governing undecided tool calls. Omitted or 'prompt' shows the quiet cycle reminder instead of a badge. */
	readonly permissionMode?: PermissionMode
	/**
	 * Shell commands inside the sandbox run without asking (a sandbox that
	 * confines the file system and the process table is on). In `prompt` mode
	 * the resting hint says so.
	 */
	readonly sandboxShell?: boolean
	/** Whether Shift+Tab actually reaches `permissionMode` here, so the footer never advertises a dead key. */
	readonly canCycleMode?: boolean
	/**
	 * Whether a composer is on screen. Shift+Tab is the composer's key, so with
	 * none mounted (a picker, the trust prompt, a stopped start) the footer
	 * names no cycle key; the active mode is still a fact.
	 */
	readonly composerMounted?: boolean
	/**
	 * Whether the quiet `shift+tab to cycle` reminder may fill an otherwise
	 * empty row. Off while a custom status line is configured: the resting hint is suppressed then,
	 * and the operator's line owns the
	 * quiet moments.
	 */
	readonly restingHint?: boolean
	/** Machines waiting for an Allow to join the Namzu network; 0 or omitted hides the mark. */
	readonly joinRequests?: number
	/** Background shells that are running now; 0 or omitted hides the pill. */
	readonly shellCount?: number
	/** Monitors that are watching now; counted apart from shells in the same pill. */
	readonly monitorCount?: number
	/** The pull request for the current branch, from `pr-status.ts`. */
	readonly pr?: PrFooterState
	/** Whether the terminal understands OSC 8 links; the PR number is plain text without it. */
	readonly hyperlinks?: boolean
	/**
	 * Agents that are running now, offered as `← N agents`. Pass 0 (or omit it)
	 * whenever `←` would not open them: input typed, a panel open, the rail focused.
	 */
	readonly agentCount?: number
	/** Workflow runs that are running now, offered after the agents as `1 workflow`; a run is never counted as an agent. */
	readonly workflowCount?: number
	/** The empty composer's `←` opens the agents screen: with nothing running the line reads `← for agents`. */
	readonly offerAgentsScreen?: boolean
	/** Whether `↓` from the empty composer reaches the shells or the agents rail; adds `↓ to manage`. */
	readonly canManage?: boolean
	/** The shell pill holds the keyboard: it is drawn inverted and `enter to view tasks` replaces `↓ to manage`. */
	readonly shellsSelected?: boolean
	/** The model's checklist has tasks: `ctrl+t to hide tasks` while it is open, `ctrl+t to show tasks` while it is folded. */
	readonly tasksOpen?: boolean | undefined
	/**
	 * The key line of the focused agents-rail row. While set it takes the
	 * place of the whole line — mode, pills and model — so the keys the row
	 * answers to are the only thing on it, as the rail's rows stay put below.
	 */
	readonly railHint?: string
	/**
	 * Where the pointer is reported, the items a click answers. Each is absent when it does
	 * nothing: `mode` cycles the permission mode, `effort` and `model` open the choosers of
	 * `/effort` and `/model`.
	 */
	readonly onClickItem?: {
		readonly mode?: () => void
		readonly effort?: () => void
		readonly model?: () => void
	}
}

type ClickItem = 'mode' | 'effort' | 'model'

/**
 * The mode marks. `⏵⏵` is outside the emoji set; the pause mark a plan mode
 * would pair with, `⏸` (U+23F8), is an emoji code point that Windows Terminal
 * draws as a blue two-cell tile. `‖` (U+2016, DOUBLE VERTICAL LINE) says "held"
 * in one text cell with no emoji form.
 */
export const MODE_MARK = { moving: '⏵⏵', held: '‖' } as const

/** Icon, color and words for an active (non-default) permission mode; the footer adds ` on`. */
export function modeGlyph(mode: PermissionMode): {
	readonly icon: string
	readonly color: string
	readonly label: string
} {
	switch (mode) {
		case 'bypass':
			return { icon: MODE_MARK.moving, color: theme.status.error, label: 'bypass permissions' }
		case 'classify':
			return { icon: MODE_MARK.moving, color: theme.status.warn, label: 'auto mode' }
		case 'auto':
			// The kernel's unattended default: nobody is asked and routine calls run.
			// It is not bypass, so it does not borrow bypass's red.
			return { icon: MODE_MARK.moving, color: theme.status.warn, label: 'unattended' }
		case 'accept-edits':
			return { icon: MODE_MARK.moving, color: theme.accent.user, label: 'accept edits' }
		case 'plan':
			return { icon: MODE_MARK.held, color: theme.accent.plan, label: 'plan mode' }
		case 'strict':
			return { icon: MODE_MARK.held, color: theme.status.warn, label: 'preapproved only' }
		case 'prompt':
			return { icon: MODE_MARK.held, color: theme.text.muted, label: 'ask first' }
	}
}

const QUIET_MODE_HINT = 'shift+tab to cycle'
/** The offer made while no agent runs; unlike the running count it is a reminder, so it gives way before the model does. */
const AGENTS_OFFER = '← for agents'
const QUIET_SANDBOX_HINT = 'sandbox commands run unasked · shift+tab to cycle'
const CYCLE_SUFFIX = ' (shift+tab to cycle)'
const INTERRUPT_HINT = 'esc to interrupt'
const MANAGE_HINT = '↓ to manage'
/** What the pointer shrinks to when the full hint does not fit. */
const SHORT_MANAGE_HINT = '↓ agents'
const VIEW_TASKS_HINT = 'enter to view tasks'
const HIDE_TASKS_HINT = 'ctrl+t to hide tasks'
const SHOW_TASKS_HINT = 'ctrl+t to show tasks'

/** Read when drawn: the theme can change while Namzu runs. */
function prColor(review: PrReview): string | null {
	switch (review) {
		case 'approved':
			return theme.status.ok
		case 'changes':
			return theme.status.error
		case 'pending':
			return theme.status.warn
		case 'merged':
			return theme.status.merged
		default:
			return null
	}
}

/** `-- INSERT --`: the footer's words for a vim mode. */
export function vimLabel(mode: VimMode): string {
	return `-- ${mode} --`
}

/** `2 shells` / `1 shell`: running background commands, named for what they are. */
export function shellPill(count: number): string | null {
	return count > 0 ? `${count} ${count === 1 ? 'shell' : 'shells'}` : null
}

/** `2 monitors` / `1 monitor`: running monitors, a pill of their own beside the shells. */
export function monitorPill(count: number): string | null {
	return count > 0 ? `${count} ${count === 1 ? 'monitor' : 'monitors'}` : null
}

/** `1 join request · /peers`: machines waiting for an Allow, one mark however often each asks. */
export function joinRequestPill(count: number): string | null {
	return count > 0
		? `${count > 99 ? '99+' : count} join ${count === 1 ? 'request' : 'requests'} · /peers`
		: null
}

export function StatusBar({
	provider,
	model,
	effort,
	hypermode = false,
	fast = false,
	goal,
	state,
	hint,
	hintDim = false,
	dialogOpen = false,
	vimMode,
	permissionMode,
	canCycleMode,
	sandboxShell = false,
	composerMounted = true,
	restingHint = true,
	shellCount = 0,
	monitorCount = 0,
	joinRequests = 0,
	pr,
	hyperlinks = false,
	agentCount = 0,
	workflowCount = 0,
	offerAgentsScreen = false,
	canManage = false,
	shellsSelected = false,
	tasksOpen,
	railHint,
	notice,
	onClickItem,
}: StatusBarProps) {
	const terminal = useWindowSize()
	const regions = useContext(PointerRegionsContext)
	const rowRef = useRef<DOMElement>(null)
	// Where each clickable item stands on the row, in cells, as laid out this frame.
	const spansRef = useRef<Partial<Record<ClickItem, { from: number; width: number }>>>({})
	const clicksRef = useRef(onClickItem)
	clicksRef.current = onClickItem
	const [hovered, setHovered] = useState<ClickItem | null>(null)
	useEffect(() => {
		if (!regions) return undefined
		const offs = (['mode', 'effort', 'model'] as const).map((item) =>
			regions.register({
				rect: () => {
					const span = spansRef.current[item]
					const row = elementRect(rowRef.current)
					return span && row && clicksRef.current?.[item]
						? { x: row.x + span.from, y: row.y, width: span.width, height: 1 }
						: null
				},
				onClick: () => clicksRef.current?.[item]?.(),
				onHover: (on) => setHovered((now) => (on ? item : now === item ? null : now)),
			}),
		)
		return () => {
			for (const off of offs) off()
			setHovered(null)
		}
	}, [regions])
	const activeMode =
		permissionMode !== undefined && permissionMode !== 'prompt' ? modeGlyph(permissionMode) : null
	const working = state !== 'idle'
	const hasPr = pr !== undefined && pr.kind !== 'none'
	// Nothing else on the row: only then is the quiet reminder worth a column.
	const nothingElse =
		!activeMode &&
		shellCount + monitorCount === 0 &&
		joinRequests === 0 &&
		!hasPr &&
		agentCount === 0 &&
		workflowCount === 0 &&
		!canManage &&
		!shellsSelected
	const layout = fitStatusLine({
		// The line starts in the first column and App keeps one cell empty at the
		// right edge. Ink's stdout width is the whole terminal, so reserve that cell
		// here rather than letting its final character be clipped after fitting
		// succeeds.
		columns: Math.max(0, terminal.columns - 1),
		vim: vimMode !== undefined && vimMode !== 'NORMAL' && !dialogOpen ? vimLabel(vimMode) : null,
		model,
		provider,
		effort: effort ?? null,
		hypermode,
		fast,
		hint,
		notice: notice?.text ?? null,
		goal,
		modeLabel: activeMode
			? `${activeMode.icon} ${activeMode.label} on`
			: composerMounted && !dialogOpen && restingHint && !working && nothingElse
				? sandboxShell
					? QUIET_SANDBOX_HINT
					: QUIET_MODE_HINT
				: '',
		// The cycle key is dropped as soon as a background task is on
		// the row: the pill is what the row is about then.
		cycleSuffix:
			activeMode &&
			canCycleMode &&
			composerMounted &&
			!dialogOpen &&
			shellCount + monitorCount === 0
				? CYCLE_SUFFIX
				: null,
		interrupt: working && !hint && !dialogOpen ? INTERRUPT_HINT : null,
		joins: joinRequestPill(joinRequests),
		shells: shellPill(shellCount),
		monitors: monitorPill(monitorCount),
		agents: runningText(agentCount, workflowCount) ?? (offerAgentsScreen ? AGENTS_OFFER : null),
		tasks: tasksOpen === undefined ? null : tasksOpen ? HIDE_TASKS_HINT : SHOW_TASKS_HINT,
		manage:
			shellsSelected && shellCount + monitorCount > 0
				? VIEW_TASKS_HINT
				: canManage
					? MANAGE_HINT
					: null,
		pr:
			pr === undefined || pr.kind === 'none'
				? null
				: pr.kind === 'pr'
					? { prefix: 'PR', label: `#${pr.number}` }
					: { prefix: null, label: pr.text },
	})
	const sep = <Text color={theme.text.muted}> · </Text>
	const parts: React.ReactElement[] = []
	const lit = (item: ClickItem): boolean => hovered === item && onClickItem?.[item] !== undefined
	if (layout.vim) {
		parts.push(
			<Text key="vim" color={theme.text.muted}>
				{layout.vim}
			</Text>,
		)
	}
	if (layout.mode) {
		parts.push(
			<Text key="mode" underline={lit('mode')}>
				<Text color={activeMode ? activeMode.color : theme.text.muted}>{layout.mode}</Text>
				{layout.cycleSuffix ? <Text color={theme.text.muted}>{layout.cycleSuffix}</Text> : null}
			</Text>,
		)
	}
	if (layout.joins) {
		parts.push(
			<Text key="joins" color={theme.status.warn}>
				{layout.joins}
			</Text>,
		)
	}
	if (layout.pr) {
		parts.push(
			<Text key="pr">
				{pr?.kind === 'pr' && layout.pr.prefix ? (
					<>
						<Text color={theme.text.muted}>{layout.pr.prefix} </Text>
						<PrLabel pr={pr} label={layout.pr.label} hyperlinks={hyperlinks} />
					</>
				) : (
					<Text color={theme.text.muted}>{layout.pr.label}</Text>
				)}
			</Text>,
		)
	}
	if (layout.shells) {
		parts.push(
			<Text key="shells" color={theme.accent.shells} inverse={shellsSelected}>
				{layout.shells}
			</Text>,
		)
	}
	if (layout.monitors) {
		parts.push(
			<Text key="monitors" color={theme.accent.shells} inverse={shellsSelected}>
				{layout.monitors}
			</Text>,
		)
	}
	if (layout.effort) {
		parts.push(
			<Text key="effort" color={theme.text.secondary} underline={lit('effort')}>
				{layout.effortHypermode ? (
					<>
						{layout.effort.slice(0, -'hypermode'.length)}
						<Text color={theme.accent.hypermode}>hypermode</Text>
					</>
				) : (
					layout.effort
				)}
			</Text>,
		)
	}
	if (layout.fast) {
		parts.push(
			<Text key="fast" color={theme.text.secondary}>
				{layout.fast}
			</Text>,
		)
	}
	if (layout.interrupt) {
		parts.push(
			<Text key="interrupt" color={theme.text.muted}>
				{layout.interrupt}
			</Text>,
		)
	}
	if (layout.agents) {
		parts.push(
			<Text key="agents" color={theme.text.muted}>
				{layout.agents}
			</Text>,
		)
	}
	if (layout.manage) {
		parts.push(
			<Text key="manage" color={theme.text.muted}>
				{layout.manage}
			</Text>,
		)
	}
	if (layout.tasks) {
		parts.push(
			<Text key="tasks" color={theme.text.muted}>
				{layout.tasks}
			</Text>,
		)
	}
	if (railHint) {
		return (
			<Box>
				<Text color={theme.text.muted} wrap="truncate-end">
					{railHint}
				</Text>
			</Box>
		)
	}
	// Where the items stand, from the same strings the row is built of: the left items are joined
	// by ` · `, then the gap, then the right end.
	const leftTexts: [string, string | null][] = [
		['vim', layout.vim ?? null],
		['mode', layout.mode ? `${layout.mode}${layout.cycleSuffix ?? ''}` : null],
		['joins', layout.joins],
		[
			'pr',
			layout.pr ? `${layout.pr.prefix ? `${layout.pr.prefix} ` : ''}${layout.pr.label}` : null,
		],
		['shells', layout.shells],
		['monitors', layout.monitors],
		['effort', layout.effort],
		['fast', layout.fast],
		['interrupt', layout.interrupt],
		['agents', layout.agents],
		['manage', layout.manage],
		['tasks', layout.tasks],
	]
	const spans: Partial<Record<ClickItem, { from: number; width: number }>> = {}
	let cursor = 0
	for (const [id, text] of leftTexts) {
		if (!text) continue
		if (id === 'mode' || id === 'effort') spans[id] = { from: cursor, width: stringWidth(text) }
		cursor += stringWidth(text) + 3
	}
	if (layout.right.kind === 'model' && layout.right.model) {
		const leftWidth = Math.max(0, cursor - 3)
		spans.model = {
			from: leftWidth + stringWidth(layout.gap),
			width: stringWidth(layout.right.model),
		}
	}
	spansRef.current = spans
	return (
		<Box ref={rowRef}>
			<Text wrap="truncate-end">
				{parts.flatMap((part, index) =>
					index === 0 ? [part] : [<Text key={`sep-${part.key}`}>{sep}</Text>, part],
				)}
				<Text>{layout.gap}</Text>
				{layout.right.kind === 'text' ? (
					<Text
						color={
							layout.right.source === 'goal'
								? theme.accent.system
								: layout.right.source === 'notice'
									? toneColor(notice?.tone)
									: hintDim
										? theme.text.muted
										: colorForState(state)
						}
					>
						{layout.right.text}
					</Text>
				) : layout.right.model ? (
					<Text color={theme.text.primary} bold underline={lit('model')}>
						{layout.right.model}
					</Text>
				) : null}
			</Text>
		</Box>
	)
}

function PrLabel({
	pr,
	label,
	hyperlinks,
}: {
	readonly pr: Extract<PrFooterState, { kind: 'pr' }>
	readonly label: string
	readonly hyperlinks: boolean
}) {
	const linked = hyperlinks ? terminalWebHyperlink(label, pr.url) : null
	return (
		<Text underline color={prColor(pr.review) ?? theme.text.muted}>
			{linked ?? label}
		</Text>
	)
}

/** A notice with no tone is dim. */
export function toneColor(tone: NoticeTone | undefined): string {
	return tone === 'error'
		? theme.status.error
		: tone === 'warn'
			? theme.status.warn
			: tone === 'ok'
				? theme.status.ok
				: theme.text.muted
}

function colorForState(state: StatusBarProps['state']): string {
	switch (state) {
		case 'idle':
			return theme.text.secondary
		case 'thinking':
			return theme.accent.system
		case 'tool':
		case 'awaiting-permission':
			return theme.status.warn
	}
}

export interface StatusLineLayout {
	/** The vim mode's words (`-- INSERT --`); absent when none is shown. */
	readonly vim?: string
	readonly mode: string | null
	readonly cycleSuffix: string | null
	readonly interrupt: string | null
	readonly joins: string | null
	readonly shells: string | null
	readonly monitors: string | null
	readonly pr: { readonly prefix: string | null; readonly label: string } | null
	readonly effort: string | null
	/** The effort item ends with the standing-mode word `hypermode` (drawn in its own colour); false once the item is dropped. */
	readonly effortHypermode: boolean
	readonly fast: string | null
	readonly agents: string | null
	readonly manage: string | null
	readonly tasks: string | null
	readonly gap: string
	readonly right:
		| {
				readonly kind: 'text'
				readonly text: string
				/** Which input claimed the right end, so the row can colour it. */
				readonly source: 'hint' | 'notice' | 'goal'
		  }
		| { readonly kind: 'model'; readonly model: string | null }
}

/**
 * Fit the footer's items around an authoritative right-side indicator.
 *
 * A hint can be the only on-screen explanation of how to leave a prompt, and
 * a goal label is the durable work state, so both reserve their width before
 * the model identity does. The model is Namzu's own addition and shows only
 * while the whole row fits beside it. Past that the row loses items from its
 * right end: `↓ to manage` (which
 * first shrinks to `↓ agents`, the only way to the agents rail, and goes after
 * the cycle key), `← N agents`, `esc to interrupt`, then the cycle key (hidden
 * first once a task is running), the
 * effort label, the shell pill, the pull request item; after that the quiet reminder goes, then the mode
 * truncates, and last of all it goes. A line too wide for its room loses
 * whole items, never half of one, except the mode, which is the state itself.
 */
export function fitStatusLine(input: {
	readonly columns: number
	/** The vim mode's words, kept at the left end of the row ahead of every other item. */
	readonly vim?: string | null
	readonly provider: string | null
	readonly model: string | null
	readonly effort?: string | null
	/** Hypermode is on: the effort item ends `· hypermode`, or stands alone when no effort is named. */
	readonly hypermode?: boolean
	readonly fast?: boolean | 'fast' | 'ultrafast'
	readonly hint?: string | undefined
	/** The notice that is up; ahead of the goal, behind a hint. */
	readonly notice?: string | null | undefined
	readonly goal?: string | null | undefined
	readonly modeLabel: string
	readonly cycleSuffix?: string | null
	readonly interrupt?: string | null
	/** `1 join request · /peers`: a machine waits for an Allow; it outlasts everything but the mode. */
	readonly joins?: string | null
	readonly shells?: string | null
	readonly monitors?: string | null
	readonly agents?: string | null
	readonly manage?: string | null
	/** `ctrl+t to hide tasks` / `ctrl+t to show tasks`; the first hint to go. */
	readonly tasks?: string | null
	readonly pr?: { readonly prefix: string | null; readonly label: string } | null
}): StatusLineLayout {
	const columns = Math.max(0, input.columns)
	const source: 'hint' | 'notice' | 'goal' | null = input.hint
		? 'hint'
		: input.notice
			? 'notice'
			: input.goal
				? 'goal'
				: null
	// `hint` can arrive as '' (no hint right now, as opposed to none ever
	// wired up) — `??` does not treat that as absent, and an empty string
	// would otherwise win the slot a model needs to fall through to.
	let rightText: string | null = input.hint || input.notice || input.goal || null
	// The vim mode's words are the first thing on the row and are the last to go; a row too
	// narrow to hold them says nothing of the mode rather than cutting it.
	const vim = input.vim && input.vim.length <= columns ? input.vim : null
	// A line too wide for its room loses whole hints, never half of one.
	if (rightText !== null) {
		rightText = fitHintText(rightText, vim ? Math.max(0, columns - vim.length - 1) : columns)
		if (vim && rightText.length === 0) rightText = null
	}

	let modelLabel: string | null = input.model ?? input.provider
	const right = (): string => (rightText !== null ? rightText : (modelLabel ?? ''))

	let gapWidth = right().length > 0 ? 1 : 0
	let leftBudget = Math.max(0, columns - right().length - gapWidth)

	let mode: string | null = input.modeLabel.length > 0 ? input.modeLabel : null
	let cycleSuffix: string | null = input.cycleSuffix ?? null
	let interrupt: string | null = input.interrupt ?? null
	let joins: string | null = input.joins ?? null
	let shells: string | null = input.shells ?? null
	let monitors: string | null = input.monitors ?? null
	let agents: string | null = input.agents ?? null
	let manage: string | null = input.manage ?? null
	let tasks: string | null = input.tasks ?? null
	let pr = input.pr ?? null
	// The effort item carries the standing mode too (`effort high · hypermode`), as well as the
	// composer frame's upper rule, so the two places a person looks agree.
	let effort: string | null = input.effort ? `effort ${input.effort}` : null
	if (input.hypermode === true) effort = effort ? `${effort} · hypermode` : 'hypermode'
	let fast: string | null =
		input.fast === 'ultrafast'
			? 'ultrafast'
			: input.fast === true || input.fast === 'fast'
				? 'fast'
				: null

	const parts = (): string[] =>
		[
			vim,
			mode ? `${mode}${cycleSuffix ?? ''}` : null,
			joins,
			pr ? `${pr.prefix ? `${pr.prefix} ` : ''}${pr.label}` : null,
			shells,
			monitors,
			effort,
			fast,
			interrupt,
			agents,
			manage,
			tasks,
		].filter((value): value is string => Boolean(value))
	const left = (): string => parts().join(' · ')
	const over = (): boolean => left().length > leftBudget

	// A reminder of where `←` leads is not worth the model's column: it goes first.
	if (over() && agents === AGENTS_OFFER) agents = null
	if (over() && rightText === null && modelLabel !== null) {
		// The model is recoverable from `/status`; nothing on the left is.
		modelLabel = null
		gapWidth = 0
		leftBudget = columns
	}
	// The pointer to the agents is the one way to reach them: it shrinks before
	// the other items go and outlasts them.
	if (over()) tasks = null
	if (over() && manage === MANAGE_HINT) manage = SHORT_MANAGE_HINT
	if (over()) agents = null
	if (over()) interrupt = null
	if (over()) cycleSuffix = null
	// Only now does the pointer to the agents go: the mode's own cycle hint and the
	// other hints leave first, the effort, shells and pull request after.
	if (over()) manage = null
	if (over()) fast = null
	if (over()) effort = null
	if (over()) {
		shells = null
		monitors = null
	}
	if (over()) pr = null
	// The quiet reminder is only a reminder: cut in half it reads as "shift…cycle".
	if (over() && (mode === QUIET_MODE_HINT || mode === QUIET_SANDBOX_HINT)) mode = null
	// A machine waiting for an Allow is the one thing here that is time-bound: it goes after the rest.
	if (over()) joins = null
	if (over() && mode) {
		const whole: string = mode
		mode = null
		const rest = left().length
		const room = leftBudget - rest - (rest > 0 ? 3 : 0)
		mode = room >= 4 ? shortenRightToFit(whole, room) : null
	}
	if (over()) mode = null

	const leftWidth = left().length
	const rightWidth = right().length
	const visibleGap = leftWidth > 0 && rightWidth > 0 ? 1 : 0
	const gap = ' '.repeat(Math.max(visibleGap, columns - leftWidth - rightWidth))

	return {
		...(vim ? { vim } : {}),
		mode,
		cycleSuffix: mode ? cycleSuffix : null,
		interrupt,
		joins,
		shells,
		monitors,
		pr,
		effort,
		effortHypermode: effort !== null && input.hypermode === true,
		fast,
		agents,
		manage,
		tasks,
		gap,
		right:
			rightText !== null
				? { kind: 'text', text: rightText, source: source ?? 'hint' }
				: { kind: 'model', model: modelLabel },
	}
}

/** Preserve both the status identity and its trailing key/action on tiny screens. */
function shortenRightToFit(value: string, max: number): string {
	if (max <= 0) return ''
	if (value.length <= max) return value
	if (max === 1) return '…'
	const available = max - 1
	const head = Math.ceil(available * 0.45)
	return `${value.slice(0, head)}…${value.slice(-(available - head))}`
}

/** `← 2 agents`, `← 1 workflow`, or `← 2 agents · 1 workflow`; null when nothing runs. */
function runningText(agentCount: number, workflowCount: number): string | null {
	const count = (n: number) => (n > 99 ? '99+' : String(n))
	const parts = [
		agentCount > 0 ? `${count(agentCount)} ${agentCount === 1 ? 'agent' : 'agents'}` : null,
		workflowCount > 0
			? `${count(workflowCount)} ${workflowCount === 1 ? 'workflow' : 'workflows'}`
			: null,
	].filter((part): part is string => part !== null)
	return parts.length > 0 ? `← ${parts.join(' · ')}` : null
}
