import { Menu } from '@base-ui/react/menu'
import {
	Fragment,
	type ReactNode,
	cloneElement,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from 'react'
import { commandBindings } from '../shared/commands.js'
import { type CommandShortcuts, commandHint } from '../shared/commands.js'
import { formatLineCount } from './changes-totals.js'
import { useCommandShortcuts } from './command-shortcuts-context.js'
import {
	CheckIcon,
	FileDiffIcon,
	FileTextIcon,
	GlobeIcon,
	ListTodoIcon,
	MoreHorizontalIcon,
	PanelRightIcon,
	PencilIcon,
	SideChatIcon,
	TerminalIcon,
} from './icons.js'
import type { PaneKind } from './pane-grid.js'
import { Button } from './ui/button.js'
import { Tooltip, TooltipPopup, TooltipTrigger } from './ui/tooltip.js'
import { acceleratorLabel } from './window-menu-labels.js'
import './conversation-bar.css'
import { MENU_OFFSET } from './menu-metrics.js'

/** The name of the changes button: it says the count, so a number is never the only signal. */
export function changesButtonLabel(count: number, added = 0, removed = 0): string {
	if (count <= 0) return 'Changes'
	const lines =
		added + removed > 0
			? `, ${formatLineCount(added)} added, ${formatLineCount(removed)} removed`
			: ''
	return `Changes, ${count} changed ${count === 1 ? 'file' : 'files'}${lines}`
}

/** A blank conversation kept open for unsent work: it has no sidebar row, so the bar names it. */
export interface ConversationBarDraft {
	id: string
	/** What the person left in it: words, attachments, or a bare "New conversation". */
	title: string
}

export interface ConversationBarProps {
	/** Blank conversations kept open out of sight; the bar lists them so they can be reached. */
	drafts?: readonly ConversationBarDraft[]
	onSelectDraft?: (id: string) => void
	title: string
	project?: string
	disabled?: boolean
	/** Saves a new name; an empty one asks for the automatic title. Absent: the title is not editable. */
	onRename?: (title: string) => Promise<void> | void
	/** The "∨" menu right after the title: the conversation's actions. */
	actions?: ReactNode
	/** The pane buttons, drawn at the right edge. */
	children?: ReactNode
}

/**
 * The title as text; a click turns it into a field. Enter saves, Escape puts the old name back and
 * leaving the field saves, so a name is never lost to a stray click.
 */
function EditableTitle({
	title,
	onRename,
	disabled,
}: {
	title: string
	onRename?: ((title: string) => Promise<void> | void) | undefined
	disabled?: boolean | undefined
}) {
	const [editing, setEditing] = useState(false)
	const [value, setValue] = useState(title)
	const field = useRef<HTMLInputElement>(null)
	// One edit ends once: Enter saves and the blur that follows the field's removal must not save again.
	const ended = useRef(false)
	useEffect(() => {
		if (!editing) return
		field.current?.focus()
		field.current?.select()
	}, [editing])
	if (!onRename || disabled)
		return (
			<h2 className="conversation-bar-title" title={title} data-conversation-title>
				{title}
			</h2>
		)
	const finish = (save: boolean) => {
		if (ended.current) return
		ended.current = true
		setEditing(false)
		const next = value.trim()
		if (save && next !== title.trim()) void onRename(next)
	}
	if (editing)
		return (
			<h2 className="conversation-bar-title" data-editing data-conversation-title>
				<input
					ref={field}
					className="conversation-bar-rename"
					aria-label="Conversation name"
					maxLength={200}
					value={value}
					onChange={(event) => setValue(event.target.value)}
					onBlur={() => finish(true)}
					onKeyDown={(event) => {
						if (event.key === 'Enter') {
							event.preventDefault()
							finish(true)
						} else if (event.key === 'Escape') {
							event.preventDefault()
							event.stopPropagation()
							finish(false)
						}
					}}
				/>
			</h2>
		)
	return (
		<h2 className="conversation-bar-title" data-conversation-title>
			<button
				type="button"
				className="conversation-bar-title-text"
				title={title}
				onClick={() => {
					ended.current = false
					setValue(title)
					setEditing(true)
				}}
			>
				{title}
			</button>
		</h2>
	)
}

function DraftsControl({
	drafts,
	onSelect,
	disabled,
}: {
	drafts: readonly ConversationBarDraft[]
	onSelect: (id: string) => void
	disabled?: boolean
}) {
	return (
		<Menu.Root>
			<Menu.Trigger
				render={
					<Button
						variant="ghost-muted"
						size="icon-sm"
						className="conversation-bar-button"
						data-kept-drafts
						aria-label={`Unsent drafts, ${drafts.length} kept open`}
						title={`Unsent drafts (${drafts.length})`}
						disabled={disabled}
					/>
				}
			>
				<PencilIcon aria-hidden="true" />
				<span className="conversation-bar-count" aria-hidden="true">
					{drafts.length}
				</span>
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner
					className="conversation-actions-positioner"
					align="end"
					sideOffset={MENU_OFFSET}
				>
					<Menu.Popup className="conversation-actions-popup" aria-label="Unsent drafts">
						{drafts.map((draft) => (
							<Menu.Item
								key={draft.id}
								className="conversation-actions-item"
								data-kept-draft={draft.id}
								onClick={() => onSelect(draft.id)}
							>
								<span className="conversation-actions-label" title={draft.title}>
									{draft.title}
								</span>
							</Menu.Item>
						))}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	)
}

/**
 * The one 40 px bar above a conversation: its title and project, and the buttons
 * for the panels beside it. It stands where the strip of tabs stood.
 */
export function ConversationBar({
	title,
	project,
	drafts,
	onSelectDraft,
	disabled,
	onRename,
	actions,
	children,
}: ConversationBarProps) {
	return (
		<div className="conversation-bar">
			<EditableTitle title={title} onRename={onRename} disabled={disabled} />
			{actions}
			{project && (
				<span className="conversation-bar-project" title={project} data-project-label>
					{project}
				</span>
			)}
			<div className="conversation-bar-spacer" aria-hidden="true" />
			<div className="conversation-bar-buttons">
				{drafts && drafts.length > 0 && onSelectDraft && (
					<DraftsControl drafts={drafts} onSelect={onSelectDraft} disabled={disabled} />
				)}
				{children}
			</div>
		</div>
	)
}

/** The keys that toggle a pane, as the tooltip says them; the window listens for the same chords. */
export function paneShortcut(
	kind: PaneKind,
	mac: boolean,
	overrides?: CommandShortcuts,
): string | undefined {
	if (kind === 'terminal' || kind === 'browser' || kind === 'files')
		return commandHint(`toggle-${kind}`, mac, overrides)
	return undefined
}

const PANE_WORD: Record<PaneKind, string> = {
	session: 'session panel',
	terminal: 'terminal',
	changes: 'changes',
	browser: 'browser',
	files: 'files',
	tasks: 'background tasks',
}

/** "Show terminal (Ctrl+')" while it is closed, "Hide terminal (Ctrl+')" while it is open. */
export function paneTooltip(
	kind: PaneKind,
	open: boolean,
	mac: boolean,
	overrides?: CommandShortcuts,
): string {
	const keys = paneShortcut(kind, mac, overrides)
	return `${open ? 'Hide' : 'Show'} ${PANE_WORD[kind]}${keys ? ` (${keys})` : ''}`
}

export interface PaneButtonsProps {
	open: Record<PaneKind, boolean>
	onToggle: (kind: PaneKind) => void
	/** A pane that cannot open here, with the reason: its button is disabled and says why. */
	unavailable?: Partial<Record<PaneKind, string>>
	/** Changes shows how many files changed in its name, so a number is never the only signal. */
	changes: { files: number; added: number; removed: number }
	/**
	 * The Background tasks button: drawn only while the conversation has tasks or the pane is open, with
	 * how many run. Absent where there is no such pane.
	 */
	tasks?: { show: boolean; running: number }
	mac: boolean
	disabled?: boolean
	/** The conversation's own "…" menu, last in the row. */
	viewOptions: Omit<ViewOptionsProps, 'mac' | 'paneItems'>
}

/**
 * A top-bar button's tooltip. It sits to the left of the button, in the bar, so it never lies over a
 * pane's header; a press hides it, and it stays hidden until the pointer has left and come back.
 * A button that cannot be pressed keeps a plain title, which is also how its reason is said.
 */
function PaneButtonTip({
	tip,
	plain,
	children,
}: { tip: string; plain: boolean; children: React.ReactElement<Record<string, unknown>> }) {
	const [open, setOpen] = useState(false)
	const pressed = useRef(false)
	if (plain) return cloneElement(children, { title: tip })
	return (
		<Tooltip
			open={open}
			onOpenChange={(next) => {
				if (next && pressed.current) return
				setOpen(next)
			}}
		>
			<TooltipTrigger
				render={cloneElement(children, {
					onPointerDown: () => {
						pressed.current = true
						setOpen(false)
					},
					onPointerLeave: () => {
						pressed.current = false
					},
				})}
			/>
			<TooltipPopup side="left" align="center" sideOffset={8}>
				{tip}
			</TooltipPopup>
		</Tooltip>
	)
}

const ICONS = {
	session: PanelRightIcon,
	terminal: TerminalIcon,
	changes: FileDiffIcon,
	browser: GlobeIcon,
	files: FileTextIcon,
	tasks: ListTodoIcon,
} as const

const PANE_ORDER: readonly PaneKind[] = [
	'session',
	'terminal',
	'changes',
	'browser',
	'files',
	'tasks',
]

/** Session, Terminal, Changes, Browser, Files, Background tasks and View options. */
export function PaneButtons({
	open,
	onToggle,
	unavailable,
	changes,
	tasks,
	mac,
	disabled,
	viewOptions,
}: PaneButtonsProps) {
	const shortcuts = useCommandShortcuts()
	const toolbar = useRef<HTMLDivElement>(null)
	const [compact, setCompact] = useState(false)
	useLayoutEffect(() => {
		const bar = toolbar.current?.closest('.conversation-bar')
		if (!bar) return
		// Leave room for the title, its menu and kept drafts as well as the pane buttons.
		const update = (width: number) => setCompact(width < 328)
		update(bar.getBoundingClientRect().width)
		const observer = new ResizeObserver(([entry]) => update(entry.contentRect.width))
		observer.observe(bar)
		return () => observer.disconnect()
	}, [])

	const controls = PANE_ORDER.filter((kind) => kind !== 'tasks' || tasks?.show).map((kind) => {
		const reason = unavailable?.[kind]
		const name =
			kind === 'changes'
				? changesButtonLabel(changes.files, changes.added, changes.removed)
				: kind === 'tasks'
					? 'Background tasks'
					: kind.charAt(0).toUpperCase() + kind.slice(1)
		const running = kind === 'tasks' ? (tasks?.running ?? 0) : 0
		return {
			kind,
			reason,
			running,
			name: running > 0 ? `${name}, ${running} running` : name,
			Icon: ICONS[kind],
		}
	})
	return (
		<div ref={toolbar} className="pane-buttons" role="toolbar" aria-label="Panes">
			{!compact &&
				controls.map(({ kind, reason, running, name, Icon }) => (
					<Fragment key={kind}>
						<PaneButtonTip
							tip={reason ?? paneTooltip(kind, open[kind], mac, shortcuts)}
							plain={Boolean(reason) || Boolean(disabled)}
						>
							<Button
								type="button"
								variant="ghost-muted"
								size="icon-sm"
								className="pane-button"
								aria-label={name}
								aria-pressed={open[kind]}
								disabled={disabled || Boolean(reason)}
								data-pane-button={kind}
								data-open={open[kind] || undefined}
								data-testid={kind === 'session' ? 'session-panel-toggle' : undefined}
								onClick={() => onToggle(kind)}
							>
								<Icon aria-hidden="true" />
								{running > 0 && (
									<span className="conversation-bar-count" aria-hidden="true">
										{running}
									</span>
								)}
							</Button>
						</PaneButtonTip>
						{kind === 'session' && <span className="pane-buttons-divider" aria-hidden="true" />}
					</Fragment>
				))}
			<ViewOptionsMenu
				{...viewOptions}
				mac={mac}
				paneItems={
					compact &&
					controls.map(({ kind, reason, name, Icon }) => (
						<Menu.CheckboxItem
							key={kind}
							className="conversation-actions-item"
							checked={open[kind]}
							disabled={disabled || Boolean(reason)}
							title={reason}
							closeOnClick
							onCheckedChange={() => onToggle(kind)}
						>
							<Icon aria-hidden="true" />
							<span className="conversation-actions-label">{name}</span>
							<span aria-hidden="true">{open[kind] && <CheckIcon />}</span>
						</Menu.CheckboxItem>
					))
				}
			/>
		</div>
	)
}

export interface ViewOptionsProps {
	/** Opens a side chat; absent or disabled where the conversation cannot be forked. */
	onSideChat?: (() => void) | undefined
	sideChatReason?: string | undefined
	paneItems?: ReactNode
	mac: boolean
	/** Items after Side chat, set off by a rule: "Keep computer awake". */
	children?: ReactNode
}

/** "…" at the end of the pane buttons: a small card with Side chat and the switches for this session. */
function ViewOptionsMenu({
	onSideChat,
	sideChatReason,
	mac,
	paneItems,
	children,
}: ViewOptionsProps) {
	const shortcuts = useCommandShortcuts()
	const sideChatBindings = commandBindings('side-chat', mac, shortcuts)
	const sideChatBinding = sideChatBindings[1] ?? sideChatBindings[0]
	const sideChatHint =
		sideChatBinding && acceleratorLabel(sideChatBinding.replace('Super', 'Cmd'), mac)
	return (
		<Menu.Root>
			<PaneButtonTip tip="View options" plain={false}>
				<Menu.Trigger
					render={
						<Button
							type="button"
							variant="ghost-muted"
							size="icon-sm"
							className="pane-button"
							aria-label="View options"
						/>
					}
				>
					<MoreHorizontalIcon aria-hidden="true" />
				</Menu.Trigger>
			</PaneButtonTip>
			<Menu.Portal>
				<Menu.Positioner
					className="conversation-actions-positioner"
					align="end"
					sideOffset={MENU_OFFSET}
				>
					<Menu.Popup className="conversation-actions-popup" aria-label="View options">
						{paneItems}
						{paneItems && (onSideChat || children) && (
							<Menu.Separator className="conversation-actions-separator" />
						)}
						{onSideChat && (
							<Menu.Item
								className="conversation-actions-item"
								disabled={Boolean(sideChatReason)}
								title={sideChatReason}
								aria-keyshortcuts={sideChatBinding
									?.replace('Super', 'Meta')
									.replace('Ctrl', 'Control')}
								onClick={onSideChat}
							>
								<SideChatIcon aria-hidden="true" />
								<span className="conversation-actions-label">Side chat</span>
								{sideChatHint && <kbd className="conversation-actions-keys">{sideChatHint}</kbd>}
							</Menu.Item>
						)}
						{onSideChat && children && (
							<Menu.Separator className="conversation-actions-separator" />
						)}
						{children}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	)
}
