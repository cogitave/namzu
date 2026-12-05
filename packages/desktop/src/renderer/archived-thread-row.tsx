import type { ReactNode } from 'react'
import type { ConversationView, ProjectView } from '../shared/protocol.js'
import { ArchiveRestoreIcon } from './file-panel/file-icons.js'
import { TrashIcon } from './icons.js'
import { ROW_TITLE_CHARS, shortenTitle } from './short-title.js'
import { relativeAge } from './sidebar-hover-card.js'
import { Button } from './ui/button.js'
import { Tooltip, TooltipPopup, TooltipTrigger } from './ui/tooltip.js'
import './thread-card.css'

/**
 * An archived conversation drawn like a Recents row, with actions on hover or focus.
 */
export function ArchivedThreadRow({
	conversation,
	project,
	busy,
	onRestore,
	onDelete,
	checkbox,
	selectable,
}: {
	conversation: ConversationView
	project: ProjectView
	/** A restore is running; no second one starts until it ends. */
	busy: boolean
	checkbox?: ReactNode
	selectable?: boolean
	onRestore: (view: ConversationView) => void
	onDelete?: (view: ConversationView, trigger: HTMLElement) => void
}) {
	return (
		<li
			className="sidebar-thread-item sidebar-archived-row relative list-none"
			data-thread-item
			data-archived-row={conversation.id}
			data-session-id={conversation.id}
			data-removable
			data-action-count={onDelete ? 2 : 1}
		>
			{checkbox}
			<div
				tabIndex={selectable ? 0 : undefined}
				aria-label={conversation.title}
				className="sidebar-conversation-button relative w-full overflow-hidden rounded-md text-left text-sidebar-foreground select-none hover:bg-sidebar-row-hover"
			>
				<div className="conversation-row">
					<span className="conversation-row-mark" aria-hidden="true" />
					<span className="conversation-row-title" title={conversation.title}>
						{shortenTitle(conversation.title, ROW_TITLE_CHARS)}
					</span>
					<span className="conversation-row-project" title={project.name}>
						{project.name}
					</span>
					<span className="conversation-row-state">
						<span className="conversation-age">
							{relativeAge(conversation.updatedAt, Date.now())}
						</span>
					</span>
				</div>
			</div>
			{!checkbox && (
				<div className="sidebar-thread-actions">
					<Tooltip>
						<TooltipTrigger
							render={
								<Button
									variant="ghost-muted"
									size="icon-xs"
									className="sidebar-thread-action"
									aria-label={`Restore ${conversation.title}`}
									aria-disabled={busy || undefined}
									onClick={() => {
										if (!busy) onRestore(conversation)
									}}
								/>
							}
						>
							<ArchiveRestoreIcon aria-hidden="true" />
						</TooltipTrigger>
						<TooltipPopup side="right" sideOffset={8}>
							Restore
						</TooltipPopup>
					</Tooltip>
					{onDelete && (
						<Tooltip>
							<TooltipTrigger
								render={
									<Button
										variant="ghost-muted"
										size="icon-xs"
										className="sidebar-thread-action"
										aria-label={`Delete ${conversation.title}`}
										aria-disabled={busy || undefined}
										onClick={(event) => {
											if (!busy) onDelete(conversation, event.currentTarget)
										}}
									/>
								}
							>
								<TrashIcon aria-hidden="true" />
							</TooltipTrigger>
							<TooltipPopup side="right" sideOffset={8}>
								Delete permanently
							</TooltipPopup>
						</Tooltip>
					)}
				</div>
			)}
		</li>
	)
}
