import { Menu } from '@base-ui/react/menu'
import { Undo2 } from 'lucide-react'
import { largestFile } from './changes-review/model.js'
import { CUT_NOTE, formatLineCount } from './changes-totals.js'
import { ChevronRightIcon, CopyIcon, MoreHorizontalIcon } from './icons.js'
import type { TurnChanges } from './turn-changes.js'
import { MENU_FILES, type ResultLineModel, menuFiles } from './turn-result-model.js'
import { type UndoCardView, partialLabel } from './undo-model.js'
import './conversation-actions-menu.css'
import './turn-result-line.css'
import { MENU_OFFSET } from './menu-metrics.js'

function UndoItem({ view, onUndo }: { view: UndoCardView; onUndo: () => void }) {
	if (view.kind === 'undone') return null
	const disabled = view.kind === 'disabled'
	return (
		<Menu.Item
			className="conversation-actions-item"
			disabled={disabled}
			data-undo-state={view.kind === 'partial' ? 'partial' : disabled ? 'disabled' : 'enabled'}
			title={disabled ? view.reason : 'Put the files this reply edited back'}
			onClick={onUndo}
		>
			<Undo2 aria-hidden="true" />
			<span className="conversation-actions-label">
				{disabled ? view.reason : view.kind === 'partial' ? partialLabel(view.kept) : 'Undo'}
			</span>
		</Menu.Item>
	)
}

/**
 * The foot of a finished turn: one 32 px line of text that says how it ended, how big the change
 * is and what the kernel's record says about checking it. The line opens the changes pane; Undo,
 * Open file and Copy summary are in the "..." at its end, drawn while the pointer is over the line,
 * focus is in it or the menu is open (always drawn where there is no hover).
 */
export function TurnResultLine({
	model,
	changes,
	onOpen,
	onOpenFile,
	undo,
	onUndo,
	onRedo,
	onCopy,
}: {
	model: ResultLineModel
	/** Absent when no receipt carried the edits: there is no pane to open. */
	changes?: TurnChanges
	onOpen?: (path?: string) => void
	/** Shows the file itself, not its diff; absent where the project's files are not available. */
	onOpenFile?: (path: string) => void
	/** Absent hides Undo: still streaming, nothing covered, or an older CLI. */
	undo?: UndoCardView
	onUndo?: () => void
	onRedo?: () => void
	onCopy?: (text: string) => void
}) {
	const opens = changes && onOpen
	const body = (
		<>
			<span className="turn-result-mark" data-tone={model.tone} aria-hidden="true" />
			<span className="turn-result-lead">
				{model.lead}
				{model.duration ? ` in ${model.duration}` : ''}
			</span>
			{model.files > 0 && (
				<span className="turn-result-size" aria-hidden="true">
					<span className="turn-result-files">
						{model.files} {model.files === 1 ? 'file' : 'files'}
					</span>
					{model.added !== undefined && model.removed !== undefined && (
						<span className="turn-result-counts">
							<span className="turn-result-added">+{formatLineCount(model.added)}</span>
							<span className="turn-result-removed">−{formatLineCount(model.removed)}</span>
						</span>
					)}
				</span>
			)}
			{model.cut && (
				<span className="turn-result-cut" aria-hidden="true">
					{CUT_NOTE}
				</span>
			)}
			{model.check && (
				<span
					className="turn-result-check"
					data-tone={model.check.tone}
					title={model.check.title ?? model.check.text}
					aria-hidden="true"
				>
					{model.check.text}
				</span>
			)}
			{model.undo && (
				<span className="turn-result-undo" title={model.undo} aria-hidden="true">
					{model.undo}
				</span>
			)}
			{opens && <ChevronRightIcon className="turn-result-chevron" aria-hidden="true" />}
		</>
	)
	// The same function the menu's Undo runs: it opens the confirmation that lists each file.
	const canUndo = Boolean(onUndo) && (undo?.kind === 'enabled' || undo?.kind === 'partial')
	const present = menuFiles(changes, undo)
	const listed = present.slice(0, MENU_FILES)
	const only = present.length === 1 ? present[0] : undefined
	return (
		<section
			className="turn-result"
			aria-label="Result of this reply"
			data-turn-result={changes?.turn}
			data-opens={opens ? '' : undefined}
			data-tone={model.tone}
			data-check={model.check?.tone}
			data-undo={undo?.kind}
		>
			{opens ? (
				<button
					type="button"
					className="turn-result-main"
					aria-label={`${model.label}. Open changes`}
					onClick={() => onOpen(largestFile(changes.files)?.path)}
				>
					{body}
				</button>
			) : (
				<p className="turn-result-main" data-static>
					<span className="sr-only">{model.label}</span>
					{body}
				</p>
			)}
			{(opens || canUndo || onRedo) && (
				<span className="turn-result-actions">
					{opens && (
						<button
							type="button"
							className="turn-result-action"
							data-turn-action="view-changes"
							onClick={() => onOpen(largestFile(changes.files)?.path)}
						>
							View changes
						</button>
					)}
					{onRedo && (
						<button
							type="button"
							className="turn-result-action"
							data-turn-action="redo"
							onClick={onRedo}
						>
							Redo
						</button>
					)}
					{canUndo && (
						<button
							type="button"
							className="turn-result-action"
							data-turn-action="undo"
							title="Put the files this reply edited back"
							onClick={onUndo}
						>
							Undo
						</button>
					)}
				</span>
			)}
			<Menu.Root>
				<Menu.Trigger
					className="turn-result-more"
					aria-label="More about this reply"
					title="Undo, open a file, copy a summary"
				>
					<MoreHorizontalIcon aria-hidden="true" />
				</Menu.Trigger>
				<Menu.Portal>
					<Menu.Positioner
						className="conversation-actions-positioner"
						align="end"
						sideOffset={MENU_OFFSET}
					>
						<Menu.Popup className="conversation-actions-popup" aria-label="This reply">
							{undo && onUndo && <UndoItem view={undo} onUndo={onUndo} />}
							{onOpenFile &&
								listed.map((file) => (
									<Menu.Item
										key={file.path}
										className="conversation-actions-item"
										title={file.path}
										onClick={() => onOpenFile(file.path)}
									>
										<span className="conversation-actions-label">
											{only ? 'Open file' : `Open ${file.name}`}
										</span>
									</Menu.Item>
								))}
							{onCopy && (
								<Menu.Item
									className="conversation-actions-item"
									onClick={() => onCopy(model.summary)}
								>
									<CopyIcon aria-hidden="true" />
									<span className="conversation-actions-label">Copy summary</span>
								</Menu.Item>
							)}
						</Menu.Popup>
					</Menu.Positioner>
				</Menu.Portal>
			</Menu.Root>
		</section>
	)
}
