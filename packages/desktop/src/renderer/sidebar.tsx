import { Fragment, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BackgroundWorkStatus } from '../shared/background-work-protocol.js'
import type { ThreadState } from '../shared/projection.js'
import type { ConversationView, ProjectView } from '../shared/protocol.js'
import type { SidebarFilter, SidebarSectionId } from '../shared/sidebar-sections.js'
import type { TerminalTabView } from '../shared/terminal-tabs.js'
import { ADD_PROJECT_LABEL, AddProjectMenu } from './add-project-menu.js'
import { ArchivedThreadRow } from './archived-thread-row.js'
import type { ConversationBatchAction } from './conversation-actions.js'
import { compareConversationOrder } from './conversation-order.js'
import {
	ArchiveIcon,
	FolderIcon,
	FolderOpenIcon,
	PlusIcon,
	RefreshIcon,
	SearchIcon,
	SquarePenIcon,
	XIcon,
} from './icons.js'
import { ProjectContextMenu, ProjectMoreMenu } from './project-row-actions.js'
import {
	type ArchiveLoad,
	type ArchiveView,
	archiveEmptyText,
	archiveHeading,
	archiveSectionVisible,
	archiveToggleLabel,
	nextArchiveView,
} from './sidebar-archive.js'
import { recentSections } from './sidebar-date-groups.js'
import {
	type SidebarSelection,
	filterLabels,
	filterSidebarRows,
	nextSidebarFilter,
	selectSidebarRow,
} from './sidebar-filter.js'
import { createSidebarListMotion } from './sidebar-motion.js'
import { conversationsAttention, hasVisibleBackgroundWork } from './sidebar-section-attention.js'
import { SidebarSection } from './sidebar-section.js'
import { TerminalBadge, TerminalMark, terminalStatusText } from './terminal-pane.js'
import { ThreadCard, type ThreadRowActions } from './thread-card.js'
import { Button } from './ui/button.js'
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from './ui/collapsible.js'
import { Tooltip, TooltipPopup, TooltipTrigger } from './ui/tooltip.js'
import { useLocalDay } from './use-local-day.js'
import './sidebar-navigation.css'

export type Appearance = 'system' | 'light' | 'dark'
export type ConversationCollection = 'projects' | 'recents'

/** The archived view of the Recents section: what the host lists and what the rows can do. */
export interface SidebarArchive {
	view: ArchiveView
	onViewChange: (view: ArchiveView) => void
	/** Shows the archived list from a menu item elsewhere, and moves focus onto it. */
	onShowArchived: () => void
	load: ArchiveLoad
	/** Reads the archive again after a failed read. */
	onRetry: () => void
	/** Id of the conversation being restored, or an empty string. */
	restoringId: string
	onRestore: (view: ConversationView) => void
	onDelete?: (view: ConversationView, trigger: HTMLElement) => void
	onMore?: () => void
	loadingMore?: boolean
	/** Archived conversations remembered from the last run, so the section is there on the first frame. */
	rememberedCount?: number
}
/** The rows a project's list shows: the first five, the open one, and any that are busy; or all. */
function visibleProjectRows(
	rows: readonly ConversationView[],
	options: {
		expanded: boolean
		sessionId: string
		threads: Record<string, ThreadState>
		backgroundWork?: Readonly<Record<string, BackgroundWorkStatus>>
	},
): ConversationView[] {
	if (options.expanded) return [...rows]
	return rows.filter(
		(item, index) =>
			index < 5 ||
			item.id === options.sessionId ||
			options.threads[item.id]?.running ||
			hasVisibleBackgroundWork(item, options.backgroundWork?.[item.id]),
	)
}
export function Sidebar({
	projects,
	conversations,
	projectId,
	sessionId,
	conversationCollection,
	threads,
	backgroundWork,
	open,
	opening,
	onClose,
	onSearch,
	collapsed,
	onOpenProject,
	onCreateProject,
	onNewConversation,
	onProject,
	onConversation,
	rowActions,
	onRemoveProject,
	onRenameProject,
	onRestartProject,
	onLocateProject,
	onOpenProjectFolder,
	archive,
	filter = 'all',
	onFilterChange,
	onBatch,
	pals,
	terminals = [],
	activeTerminalId,
	onTerminal,
	onCloseTerminal,
	projectsLoaded = true,
	collapsedSections,
	onSectionCollapsedChange,
	initialExpandedProjects,
	onExpandedProjectsChange,
	quietMotion,
	startSettled,
	unread,
	foot,
	scheduled,
}: {
	/** The controls the rail holds while the sidebar is collapsed: Settings and the update button. */
	foot?: ReactNode
	/** The Scheduled row, drawn in the top navigation group, right after New conversation. */
	scheduled?: ReactNode
	/** False until the first list of projects has arrived; the empty hint waits for it. */
	projectsLoaded?: boolean
	activeProject?: ProjectView
	projects: ProjectView[]
	conversations: ConversationView[]
	projectId: string
	sessionId: string
	conversationCollection: ConversationCollection
	threads: Record<string, ThreadState>
	backgroundWork?: Readonly<Record<string, BackgroundWorkStatus>>
	open: boolean
	opening: boolean
	onClose: () => void
	onSearch: () => void
	collapsed: boolean
	onOpenProject: () => void
	onCreateProject?: () => void
	onNewConversation: () => void
	onProject: (id: string) => void
	onConversation: (view: ConversationView, collection: ConversationCollection) => void
	rowActions?: ThreadRowActions
	/** Absent when the host cannot remove a project; the hover button and menu are then not offered. */
	onRemoveProject?: (project: ProjectView, trigger: HTMLElement | null) => void
	/** Absent when the host cannot rename a project; the menu then has no Rename. */
	onRenameProject?: (project: ProjectView, trigger: HTMLElement | null) => void
	onRestartProject?: (id: string) => void
	/** Absent when the host cannot relink a project; a missing folder then offers only Remove. */
	onLocateProject?: (project: ProjectView) => void
	/** Absent when the host cannot show a folder in the file manager. */
	onOpenProjectFolder?: (project: ProjectView) => void
	/** Absent when the host keeps no archive; the archive button and the Archived entries are then not offered. */
	archive?: SidebarArchive
	filter?: SidebarFilter
	onFilterChange?: (filter: SidebarFilter) => void
	onBatch?: (action: ConversationBatchAction, rows: ConversationView[]) => Promise<void>
	pals?: ReactNode
	/** Open terminal tabs; each is listed under its project with a terminal mark. */
	terminals?: readonly TerminalTabView[]
	activeTerminalId?: string
	onTerminal?: (tab: TerminalTabView) => void
	onCloseTerminal?: (tab: TerminalTabView) => void
	/** Sections the person folded away; absent keeps each section's state inside the sidebar. */
	collapsedSections?: ReadonlySet<SidebarSectionId>
	onSectionCollapsedChange?: (id: SidebarSectionId, collapsed: boolean) => void
	/** Projects that are open in the very first render, so no panel opens after the first paint. */
	initialExpandedProjects?: readonly string[]
	/** Told which projects are open, for the next start's first frame. */
	onExpandedProjectsChange?: (ids: string[]) => void
	/** True while rows change because data arrived, not because a person acted: nothing slides. */
	quietMotion?: () => boolean
	/** True once every project has answered; until then remembered rows may stand in for live ones. */
	startSettled?: boolean
	/** Conversations with a finished turn nobody has looked at; main owns this set. */
	unread?: ReadonlySet<string>
}) {
	const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>(() =>
		Object.fromEntries((initialExpandedProjects ?? []).map((id) => [id, false])),
	)
	// A panel that is open from the first frame appears open. Travel is for a person's own click.
	// A panel animates its height only once the person has used that project's own toggle.
	const [travelling, setTravelling] = useState<ReadonlySet<string>>(() => new Set())
	const panelTravels = (id: string) =>
		setTravelling((current) => (current.has(id) ? current : new Set(current).add(id)))
	const expandedKey = Object.entries(collapsedProjects)
		.filter(([, folded]) => folded === false)
		.map(([id]) => id)
		.sort()
		.join('\n')
	useEffect(() => {
		onExpandedProjectsChange?.(expandedKey ? expandedKey.split('\n') : [])
	}, [expandedKey, onExpandedProjectsChange])
	const [expandedLists, setExpandedLists] = useState<Record<string, boolean>>({})
	const newConversationDisabled = opening
	const sectionProps = (id: SidebarSectionId) => ({
		collapsed: collapsedSections?.has(id),
		onCollapsedChange: onSectionCollapsedChange
			? (next: boolean) => onSectionCollapsedChange(id, next)
			: undefined,
	})
	const groups = projects
		.filter((project) => !project.isChat)
		.map((project) => ({
			project,
			rows: conversations.filter((item) => item.projectId === project.id),
		}))
	const projectById = new Map(projects.map((project) => [project.id, project]))
	const candidates = [...new Map(conversations.map((item) => [item.id, item])).values()]
		.filter((item) => projectById.has(item.projectId) && !projectById.get(item.projectId)?.missing)
		.sort(compareConversationOrder)
	const recentCandidates = candidates.filter(
		(item, index) =>
			index < 10 ||
			item.id === sessionId ||
			threads[item.id]?.running ||
			hasVisibleBackgroundWork(item, backgroundWork?.[item.id]),
	)
	// A conversation is listed once: Recents holds only the ones their project's list is not
	// showing (a collapsed project, or the part behind "Show more"), each with its project's name.
	const listedUnderProject = new Set(
		groups.flatMap(({ project, rows }) =>
			collapsedProjects[project.id] === false && !collapsedSections?.has('projects')
				? visibleProjectRows(rows, {
						expanded: Boolean(expandedLists[project.id]),
						sessionId,
						threads,
						backgroundWork,
					}).map((item) => item.id)
				: [],
		),
	)
	const recent =
		filter === 'all'
			? recentCandidates.filter((item) => !listedUnderProject.has(item.id))
			: filterSidebarRows(candidates, filter, threads, unread)
	const archiveView = archive?.view ?? 'recents'
	const previousView = useRef(archiveView)
	const swapped = useRef(false)
	if (previousView.current !== archiveView) swapped.current = true
	// An archived conversation of a project that is gone or missing has nowhere to return to.
	const archiveRows =
		archive?.load.status === 'ready'
			? archive.load.rows.filter((item) => {
					const project = projectById.get(item.projectId)
					return project && !project.missing
				})
			: []
	// Until the archive has been read, the count from the last run decides whether the section is there.
	const archivedKnown =
		archive?.load.status === 'ready' ? archiveRows.length : (archive?.rememberedCount ?? 0)
	const [selection, setSelection] = useState<SidebarSelection>({ ids: new Set() })
	const [batchBusy, setBatchBusy] = useState(false)
	useEffect(() => {
		if (previousView.current !== archiveView) setSelection({ ids: new Set() })
		previousView.current = archiveView
	}, [archiveView])
	const clearSelection = () => setSelection({ ids: new Set() })
	const selectRow = (id: string, range?: readonly string[]) => {
		if (!batchBusy)
			setSelection((current) => {
				const start =
					range && !current.anchor && range.includes(sessionId)
						? { ids: current.ids, anchor: sessionId }
						: current
				return selectSidebarRow(start, id, range)
			})
	}
	const checkbox: RowCheckbox = (view) =>
		selection.ids.size > 0 && (
			<input
				type="checkbox"
				className="sidebar-selection-checkbox"
				aria-label={`Select ${view.title}`}
				checked={selection.ids.has(view.id)}
				disabled={batchBusy}
				onChange={() => selectRow(view.id)}
			/>
		)
	const selected = (archiveView === 'archived' ? archiveRows : candidates).filter((row) =>
		selection.ids.has(row.id),
	)
	const runBatch = async (action: ConversationBatchAction) => {
		if (!onBatch || batchBusy || selected.length === 0) return
		setBatchBusy(true)
		try {
			await onBatch(action, selected)
			clearSelection()
		} finally {
			setBatchBusy(false)
		}
	}
	const changeFilter = (next: SidebarFilter) => {
		clearSelection()
		onFilterChange?.(next)
	}
	const emptyText =
		archiveView === 'recents' && filter !== 'all'
			? recent.length === 0
				? filter === 'needs-you'
					? 'Nothing needs you.'
					: 'Nothing is running.'
				: ''
			: archive
				? archiveEmptyText({
						view: archiveView,
						load:
							archive.load.status === 'ready'
								? { ...archive.load, rows: archiveRows }
								: archive.load,
						recents: recent.length,
					})
				: ''
	const activeProjectId = sessionId
		? (conversations.find((item) => item.id === sessionId)?.projectId ?? projectId)
		: projectId
	useLayoutEffect(() => {
		if (!activeProjectId || (sessionId && conversationCollection === 'recents')) return
		setCollapsedProjects((current) =>
			current[activeProjectId] !== false ? { ...current, [activeProjectId]: false } : current,
		)
	}, [activeProjectId, sessionId, conversationCollection])
	return (
		<>
			{open && (
				<button type="button" className="scrim" aria-label="Close sidebar" onClick={onClose} />
			)}
			<aside
				id="namzu-sidebar"
				className={`sidebar ${open ? 'open' : ''}`}
				data-app-sidebar
				data-start-settled={startSettled ? 'true' : 'false'}
				inert={collapsed && !open}
				aria-hidden={collapsed && !open}
				aria-label="Projects and conversations"
				data-selecting={selection.ids.size > 0 || undefined}
				onClickCapture={(event) => {
					if (!onBatch || !(event.target instanceof Element)) return
					const row = event.target.closest<HTMLElement>('.sidebar-conversation-button')
					const id = row?.closest<HTMLElement>('[data-thread-item]')?.dataset.sessionId
					if (!id || !(selection.ids.size || event.shiftKey || event.ctrlKey || event.metaKey))
						return
					event.preventDefault()
					event.stopPropagation()
					const range = event.shiftKey
						? [
								...event.currentTarget.querySelectorAll<HTMLElement>(
									'[data-thread-item][data-session-id]',
								),
							]
								.filter((item) => item.getClientRects().length > 0 && !item.closest('[hidden]'))
								.map((item) => item.dataset.sessionId ?? '')
						: undefined
					selectRow(id, range && [...new Set(range)])
				}}
				onKeyDownCapture={(event) => {
					if (event.key === 'Escape' && selection.ids.size > 0) {
						event.preventDefault()
						event.stopPropagation()
						const row =
							event.target instanceof Element ? event.target.closest('[data-thread-item]') : null
						clearSelection()
						const focus =
							row?.querySelector<HTMLElement>('.sidebar-conversation-button') ??
							event.currentTarget.querySelector<HTMLElement>('.sidebar-new-conversation')
						focus?.focus()
					}
					if (
						!onBatch ||
						event.key !== ' ' ||
						!(event.ctrlKey || event.metaKey || event.shiftKey) ||
						!(event.target instanceof Element) ||
						!event.target.matches('.sidebar-conversation-button')
					)
						return
					const id = event.target.closest<HTMLElement>('[data-thread-item]')?.dataset.sessionId
					if (!id) return
					event.preventDefault()
					event.stopPropagation()
					selectRow(id)
				}}
			>
				<div className="sidebar-chrome relative flex h-(--frame-header-height) shrink-0 items-center gap-2 px-3 md:px-0">
					<span className="sidebar-wordmark" data-sidebar-wordmark>
						Namzu
					</span>
					<Tooltip>
						<TooltipTrigger
							render={
								<Button
									variant="ghost-muted"
									size="icon-sm"
									className="sidebar-search relative z-10 ml-auto"
									aria-label="Search conversations"
									aria-keyshortcuts="Control+k Meta+k"
									data-sidebar-search
									onClick={onSearch}
								/>
							}
						>
							<SearchIcon className="size-4" aria-hidden="true" />
						</TooltipTrigger>
						<TooltipPopup side="bottom">Search conversations</TooltipPopup>
					</Tooltip>
					<Button
						variant="ghost-muted"
						size="icon-xs"
						className="sidebar-close"
						aria-label="Close sidebar"
						onClick={onClose}
					>
						<XIcon />
					</Button>
				</div>
				<button
					type="button"
					className="sidebar-new-conversation"
					onClick={onNewConversation}
					disabled={newConversationDisabled}
				>
					<SquarePenIcon aria-hidden="true" />
					New conversation
				</button>
				{scheduled}
				<div className="sidebar-scroll">
					{pals}
					<SidebarSection
						label="Projects"
						ariaLabel="Projects"
						headingClassName="sidebar-section-heading"
						onAttention={() => {
							changeFilter('needs-you')
							archive?.onViewChange('recents')
						}}
						{...sectionProps('projects')}
						attention={
							conversationsAttention(candidates, threads, backgroundWork, unread) ??
							(candidates.some((row) => threads[row.id]?.error)
								? 'A conversation needs attention'
								: undefined)
						}
						actions={
							<AddProjectMenu
								disabled={opening}
								onCreate={onCreateProject}
								onOpen={onOpenProject}
								align="end"
								trigger={
									<Button
										variant="ghost-muted"
										size="icon-xs"
										className="sidebar-add-project"
										aria-label={ADD_PROJECT_LABEL}
										title={ADD_PROJECT_LABEL}
									>
										<PlusIcon aria-hidden="true" />
									</Button>
								}
							/>
						}
					>
						<nav
							className="conversations sidebar-project-navigation"
							aria-label="Projects and conversations"
						>
							{groups.map(({ project, rows }) =>
								project.missing ? (
									<MissingProjectRow
										key={project.id}
										project={project}
										onLocate={onLocateProject}
										onRemove={onRemoveProject}
									/>
								) : (
									<Collapsible
										key={project.id}
										className="sidebar-project-group"
										data-project-group={project.id}
										data-sidebar-key={`project:${project.id}`}
										open={collapsedProjects[project.id] === false}
										onOpenChange={(expanded) => {
											panelTravels(project.id)
											setCollapsedProjects((current) => ({
												...current,
												[project.id]: !expanded,
											}))
										}}
									>
										<ProjectHeading
											project={project}
											selected={!sessionId && projectId === project.id}
											onRemoveProject={onRemoveProject}
											onRenameProject={onRenameProject}
											onRestartProject={onRestartProject}
											onOpenProjectFolder={onOpenProjectFolder}
											onOpenArchived={archive?.onShowArchived}
										>
											<CollapsibleTrigger
												aria-label={`${collapsedProjects[project.id] === false ? 'Collapse' : 'Expand'} ${project.name} conversations`}
												render={
													<Button
														variant="ghost-muted"
														size="icon-xs"
														className="sidebar-project-toggle"
													/>
												}
											>
												<span className="sidebar-project-folder" aria-hidden="true">
													<FolderIcon className="sidebar-project-folder-closed" />
													<FolderOpenIcon className="sidebar-project-folder-open" />
												</span>
											</CollapsibleTrigger>
											<button
												type="button"
												className="project-row"
												aria-label={`Open ${project.name}`}
												aria-current={!sessionId && projectId === project.id ? 'page' : undefined}
												onClick={() => {
													panelTravels(project.id)
													setCollapsedProjects((current) => ({
														...current,
														[project.id]: false,
													}))
													onProject(project.id)
												}}
											>
												<span className="sidebar-project-name">{project.name}</span>
											</button>
										</ProjectHeading>
										<CollapsiblePanel
											className="sidebar-project-panel"
											instant={!travelling.has(project.id)}
										>
											<TerminalList
												tabs={terminals.filter((tab) => tab.projectId === project.id)}
												project={project}
												activeId={activeTerminalId}
												onOpen={onTerminal}
												onClose={onCloseTerminal}
											/>
											<ThreadList
												rows={rows}
												project={project}
												threads={threads}
												backgroundWork={backgroundWork}
												unread={unread}
												sessionId={sessionId}
												active={conversationCollection === 'projects'}
												expanded={Boolean(expandedLists[project.id])}
												onExpandedChange={(expanded) =>
													setExpandedLists((current) => ({
														...current,
														[project.id]: expanded,
													}))
												}
												onConversation={(view) => onConversation(view, 'projects')}
												checkbox={checkbox}
												rowActions={rowActions}
												quietMotion={quietMotion}
											/>
										</CollapsiblePanel>
									</Collapsible>
								),
							)}
							{projects.length === 0 &&
								(projectsLoaded ? (
									<p className="sidebar-empty-note">Use + to add a project.</p>
								) : (
									<output className="sidebar-skeleton" aria-busy="true">
										<span className="sr-only">Loading projects</span>
									</output>
								))}
							{groups.length === 0 && projects.length > 0 && (
								<AddProjectMenu
									disabled={opening}
									onCreate={onCreateProject}
									onOpen={onOpenProject}
									align="start"
									trigger={
										<Button
											variant="ghost-muted"
											className="sidebar-add-project-row"
											data-sidebar-add-project-row
										>
											<PlusIcon aria-hidden="true" />
											<span>{ADD_PROJECT_LABEL}</span>
										</Button>
									}
								/>
							)}
						</nav>
					</SidebarSection>
					{(filter !== 'all' ||
						archiveSectionVisible({
							view: archiveView,
							recents: onFilterChange ? candidates.length : recent.length,
							archived: archivedKnown,
						})) && (
						<section
							className="sidebar-recents"
							aria-label={
								archiveView === 'archived' ? 'Archived conversations' : 'Recent conversations'
							}
							data-archive-view={archiveView}
							data-swapped={swapped.current || undefined}
						>
							<div className="sidebar-recents-head">
								<h2 className="sidebar-section-title" data-sidebar-key="heading:recents">
									<span
										key={archiveView}
										className="sidebar-recents-label"
										data-direction={archiveView === 'archived' ? 'forward' : 'back'}
									>
										{archiveHeading(archiveView)}
									</span>
								</h2>
								{archiveView === 'recents' && onFilterChange && (
									<Button
										variant="ghost-muted"
										size="xs"
										aria-label={`Recents filter: ${filterLabels[filter]}`}
										title={`Show ${filterLabels[nextSidebarFilter[filter]]}`}
										onClick={() => changeFilter(nextSidebarFilter[filter])}
									>
										{filterLabels[filter]}
									</Button>
								)}
								{archive && (
									<Tooltip>
										<TooltipTrigger
											render={
												<Button
													variant="ghost-muted"
													size="icon-xs"
													className="sidebar-archive-toggle"
													aria-label={archiveToggleLabel(archiveView)}
													aria-pressed={archiveView === 'archived'}
													data-archive-toggle
													onClick={() => {
														clearSelection()
														archive.onViewChange(nextArchiveView(archiveView))
													}}
												/>
											}
										>
											<ArchiveIcon aria-hidden="true" />
										</TooltipTrigger>
										<TooltipPopup side="top">{archiveToggleLabel(archiveView)}</TooltipPopup>
									</Tooltip>
								)}
							</div>
							<div
								key={archiveView}
								className="sidebar-recents-body"
								data-archive-list
								tabIndex={-1}
							>
								{archiveView === 'archived' && archive ? (
									<ArchivedList
										load={archive.load}
										rows={archiveRows}
										projects={projectById}
										restoringId={archive.restoringId}
										emptyText={emptyText}
										onRestore={archive.onRestore}
										onDelete={archive.onDelete}
										onMore={archive.onMore}
										loadingMore={archive.loadingMore}
										onRetry={archive.onRetry}
										checkbox={checkbox}
										selectable={Boolean(onBatch)}
										quietMotion={quietMotion}
									/>
								) : (
									<>
										{recent.length > 0 && (
											<RecentList
												rows={recent}
												checkbox={checkbox}
												groupByDay={filter === 'all'}
												projects={projectById}
												threads={threads}
												backgroundWork={backgroundWork}
												unread={unread}
												sessionId={sessionId}
												active={conversationCollection === 'recents'}
												onConversation={(view) => onConversation(view, 'recents')}
												rowActions={rowActions}
												quietMotion={quietMotion}
											/>
										)}
										{emptyText && <p className="sidebar-empty-note">{emptyText}</p>}
									</>
								)}
							</div>
						</section>
					)}
				</div>
				{selected.length > 0 && (
					<fieldset className="sidebar-selection-bar">
						<legend className="sr-only">Selected conversations</legend>
						<span>{selected.length} selected</span>
						{archiveView === 'archived' ? (
							<Button
								size="xs"
								disabled={batchBusy || !!archive?.restoringId}
								onClick={() => void runBatch('restore')}
							>
								Restore
							</Button>
						) : (
							<>
								{rowActions?.pin && (
									<Button
										size="xs"
										disabled={batchBusy}
										onClick={() =>
											void runBatch(selected.every((row) => row.pinned) ? 'unpin' : 'pin')
										}
									>
										{selected.every((row) => row.pinned) ? 'Unpin' : 'Pin'}
									</Button>
								)}
								{rowActions?.archive && archive && (
									<Button size="xs" disabled={batchBusy} onClick={() => void runBatch('archive')}>
										Archive
									</Button>
								)}
							</>
						)}
						<Button
							size="icon-xs"
							variant="ghost-muted"
							aria-label="Clear selection"
							onClick={clearSelection}
						>
							<XIcon aria-hidden="true" />
						</Button>
					</fieldset>
				)}
				{foot}
			</aside>
		</>
	)
}

/**
 * A project whose folder is gone. It stays in the list, dimmed, instead of vanishing: the person
 * can point Namzu at the folder's new place or take the project out.
 */
function MissingProjectRow({
	project,
	onLocate,
	onRemove,
}: {
	project: ProjectView
	onLocate?: (project: ProjectView) => void
	onRemove?: (project: ProjectView, trigger: HTMLElement | null) => void
}) {
	return (
		<div
			className="sidebar-project-group sidebar-project-missing"
			data-project-group={project.id}
			data-sidebar-key={`project:${project.id}`}
			data-project-missing
		>
			<div className="sidebar-project-missing-name" title={project.path}>
				<FolderIcon aria-hidden="true" />
				<span className="sidebar-project-name">{project.name}</span>
			</div>
			<p className="sidebar-project-missing-note">Folder not found</p>
			<div className="sidebar-project-missing-actions">
				{onLocate && (
					<Button
						variant="outline"
						size="xs"
						aria-label={`Locate the folder for “${project.name}”`}
						onClick={() => onLocate(project)}
					>
						Locate folder
					</Button>
				)}
				{onRemove && (
					<Button
						variant="ghost-muted"
						size="xs"
						aria-label={`Remove “${project.name}”`}
						onClick={(event) => onRemove(project, event.currentTarget)}
					>
						Remove
					</Button>
				)}
			</div>
		</div>
	)
}

/** The row: toggle and name from the caller, plus the "…" menu and the same menu on right-click. */
function ProjectHeading({
	project,
	selected,
	onRemoveProject,
	onRenameProject,
	onRestartProject,
	onOpenProjectFolder,
	onOpenArchived,
	children,
}: {
	project: ProjectView
	selected: boolean
	onRemoveProject?: (project: ProjectView, trigger: HTMLElement | null) => void
	onRenameProject?: (project: ProjectView, trigger: HTMLElement | null) => void
	onRestartProject?: (id: string) => void
	onOpenProjectFolder?: (project: ProjectView) => void
	onOpenArchived?: () => void
	children: ReactNode
}) {
	const row = useRef<HTMLDivElement>(null)
	const [menuOpen, setMenuOpen] = useState(false)
	const removable = onRemoveProject !== undefined && !project.palId && !project.isChat
	const props = {
		className: 'sidebar-project-heading',
		'data-selected': selected || undefined,
		'data-removable': removable || undefined,
		'data-menu-open': menuOpen || undefined,
	}
	const trigger = () => row.current?.querySelector<HTMLElement>('.project-row') ?? null
	const actions =
		onRemoveProject && removable
			? {
					onRemove: () => onRemoveProject(project, trigger()),
					...(onRenameProject ? { onRename: () => onRenameProject(project, trigger()) } : {}),
					...(onRestartProject && project.status === 'ready'
						? { onRestart: () => onRestartProject(project.id) }
						: {}),
					...(onOpenProjectFolder && project.path
						? { onOpenFolder: () => onOpenProjectFolder(project) }
						: {}),
					...(onOpenArchived ? { onArchived: onOpenArchived } : {}),
				}
			: undefined
	const body = (
		<>
			{children}
			{actions && (
				<ProjectMoreMenu
					label={`${project.name} actions`}
					triggerLabel={`Actions for ${project.name}`}
					restoreFocus={trigger}
					onOpenChange={setMenuOpen}
					actions={actions}
				/>
			)}
		</>
	)
	if (!actions)
		return (
			<div ref={row} {...props}>
				{body}
			</div>
		)
	return (
		<ProjectContextMenu
			label={`${project.name} actions`}
			render={<div ref={row} {...props} />}
			restoreFocus={trigger}
			onOpenChange={setMenuOpen}
			actions={actions}
		>
			{body}
		</ProjectContextMenu>
	)
}

/** The open terminals of a project, above its conversations. */
function TerminalList({
	tabs,
	project,
	activeId,
	onOpen,
	onClose,
}: {
	tabs: readonly TerminalTabView[]
	project: ProjectView
	activeId?: string
	onOpen?: (tab: TerminalTabView) => void
	onClose?: (tab: TerminalTabView) => void
}) {
	if (tabs.length === 0) return null
	return (
		<ul
			aria-label={`${project.name} terminals`}
			className="sidebar-project-list sidebar-terminal-list relative flex flex-col"
		>
			{tabs.map((tab) => (
				<li
					key={tab.id}
					className="sidebar-thread-item sidebar-terminal-item relative list-none"
					data-terminal-row={tab.id}
					data-removable={onClose ? true : undefined}
					data-ended={tab.status !== 'running' || undefined}
				>
					<button
						type="button"
						title={terminalStatusText(tab)}
						aria-label={`${tab.title}, terminal${tab.status === 'running' ? '' : ', ended'}`}
						aria-current={activeId === tab.id ? 'page' : undefined}
						onClick={() => onOpen?.(tab)}
						className={`group/sidebar-row sidebar-conversation-button relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-hidden select-none focus-visible:[box-shadow:var(--focus-ring-inset)]! text-sidebar-foreground ${
							activeId === tab.id
								? 'bg-sidebar-row-active'
								: 'bg-transparent hover:bg-sidebar-row-hover'
						}`}
					>
						<div className="conversation-row">
							<span className="sidebar-terminal-mark conversation-row-mark" aria-hidden="true">
								<TerminalMark tab={tab} />
							</span>
							<span className="conversation-row-title">{tab.title}</span>
							<span className="conversation-row-state">
								<TerminalBadge tab={tab} />
							</span>
						</div>
					</button>
					{onClose && (
						<div className="sidebar-thread-actions">
							<Button
								variant="ghost-muted"
								size="icon-xs"
								className="sidebar-thread-action"
								aria-label={`Close terminal ${tab.title}`}
								onClick={() => onClose(tab)}
							>
								<XIcon aria-hidden="true" />
							</Button>
						</div>
					)}
				</li>
			))}
		</ul>
	)
}

type RowCheckbox = (view: ConversationView) => ReactNode

function ThreadList({
	rows,
	project,
	threads,
	backgroundWork,
	unread,
	sessionId,
	active,
	expanded,
	onExpandedChange,
	onConversation,
	rowActions,
	checkbox,
	quietMotion,
}: {
	rows: ConversationView[]
	project: ProjectView
	threads: Record<string, ThreadState>
	backgroundWork?: Readonly<Record<string, BackgroundWorkStatus>>
	unread?: ReadonlySet<string>
	sessionId: string
	active: boolean
	expanded: boolean
	onExpandedChange: (expanded: boolean) => void
	onConversation: (view: ConversationView) => void
	rowActions?: ThreadRowActions
	checkbox: RowCheckbox
	quietMotion?: () => boolean
}) {
	const limitedRows = visibleProjectRows(rows, {
		expanded: false,
		sessionId,
		threads,
		backgroundWork,
	})
	const shownRows = expanded ? rows : limitedRows
	const hasExtra = limitedRows.length < rows.length
	const list = useThreadListMotion(quietMotion)
	return (
		<ul
			ref={list}
			aria-label={`${project.name} conversations`}
			className="sidebar-project-list relative flex flex-col"
		>
			{shownRows.map((item) => (
				<ThreadCard
					key={item.id}
					conversation={item}
					project={project}
					thread={threads[item.id]}
					backgroundWork={backgroundWork?.[item.id]}
					unread={unread?.has(item.id)}
					active={active && item.id === sessionId}
					onClick={() => onConversation(item)}
					rowActions={rowActions}
					checkbox={checkbox(item)}
				/>
			))}
			{hasExtra && (
				<li className="sidebar-list-disclosure">
					<button
						type="button"
						aria-label={`Show ${expanded ? 'less' : 'more'} ${project.name} conversations`}
						aria-expanded={expanded}
						onClick={() => onExpandedChange(!expanded)}
					>
						Show {expanded ? 'less' : 'more'}
					</button>
				</li>
			)}
		</ul>
	)
}

function RecentList({
	groupByDay,
	rows,
	projects,
	threads,
	backgroundWork,
	unread,
	sessionId,
	active,
	onConversation,
	rowActions,
	checkbox,
	quietMotion,
}: {
	rows: ConversationView[]
	projects: ReadonlyMap<string, ProjectView>
	threads: Record<string, ThreadState>
	backgroundWork?: Readonly<Record<string, BackgroundWorkStatus>>
	unread?: ReadonlySet<string>
	sessionId: string
	active: boolean
	onConversation: (view: ConversationView) => void
	rowActions?: ThreadRowActions
	checkbox: RowCheckbox
	groupByDay: boolean
	quietMotion?: () => boolean
}) {
	const list = useThreadListMotion(quietMotion)
	useLocalDay()
	const sections = groupByDay
		? recentSections(rows, Date.now())
		: [{ key: 'filtered', label: '', rows }]
	return (
		<ul
			ref={list}
			className="sidebar-recent-list relative flex flex-col"
			aria-label="Recent conversations"
		>
			{sections.map((section) => (
				<Fragment key={section.key}>
					{groupByDay && (
						<li
							className="sidebar-day-heading list-none"
							data-sidebar-key={`day:${section.key}`}
							data-day-group={section.key}
						>
							<h3>{section.label}</h3>
						</li>
					)}
					{section.rows.map((item) => {
						const project = projects.get(item.projectId)
						return project ? (
							<ThreadCard
								key={item.id}
								conversation={item}
								project={project}
								thread={threads[item.id]}
								backgroundWork={backgroundWork?.[item.id]}
								unread={unread?.has(item.id)}
								active={active && item.id === sessionId}
								onClick={() => onConversation(item)}
								rowActions={rowActions}
								checkbox={checkbox(item)}
								projectLabel={project.isChat ? 'No project' : project.name}
							/>
						) : null
					})}
				</Fragment>
			))}
		</ul>
	)
}

/** The archived conversations of every project: placeholders while they load, a sentence when they cannot. */
function ArchivedList({
	load,
	rows,
	projects,
	restoringId,
	emptyText,
	onRestore,
	checkbox,
	selectable,
	onRetry,
	onDelete,
	onMore,
	loadingMore,
	quietMotion,
}: {
	load: ArchiveLoad
	rows: ConversationView[]
	projects: ReadonlyMap<string, ProjectView>
	restoringId: string
	emptyText: string
	onRestore: (view: ConversationView) => void
	checkbox: RowCheckbox
	selectable: boolean
	onRetry: () => void
	onDelete?: SidebarArchive['onDelete']
	onMore?: () => void
	loadingMore?: boolean
	quietMotion?: () => boolean
}) {
	if (load.status === 'idle' || load.status === 'loading')
		return (
			<output className="sidebar-archive-loading" aria-busy="true">
				<span className="sr-only">Loading archived conversations</span>
				<span className="sidebar-archive-placeholder" />
				<span className="sidebar-archive-placeholder" />
				<span className="sidebar-archive-placeholder" />
			</output>
		)
	if (load.status === 'error')
		return (
			<div className="sidebar-archive-failure" role="alert">
				<p className="sidebar-empty-note">{load.message}</p>
				<Tooltip>
					<TooltipTrigger
						render={
							<Button
								variant="ghost-muted"
								size="icon-xs"
								aria-label="Try again"
								onClick={onRetry}
							/>
						}
					>
						<RefreshIcon aria-hidden="true" />
					</TooltipTrigger>
					<TooltipPopup side="top">Try again</TooltipPopup>
				</Tooltip>
			</div>
		)
	return (
		<>
			<ArchivedRows
				rows={rows}
				projects={projects}
				restoringId={restoringId}
				onRestore={onRestore}
				onDelete={onDelete}
				checkbox={checkbox}
				selectable={selectable}
				quietMotion={quietMotion}
			/>
			{onMore && (
				<Button variant="ghost-muted" disabled={loadingMore} onClick={onMore}>
					{loadingMore ? 'Loading…' : 'Show more'}
				</Button>
			)}
			{emptyText && <p className="sidebar-empty-note">{emptyText}</p>}
			{load.unreadable > 0 && rows.length > 0 && (
				<p className="sidebar-empty-note">
					{load.unreadable === 1
						? 'One project could not be read, so its archive is missing here.'
						: `${load.unreadable} projects could not be read, so their archives are missing here.`}
				</p>
			)}
		</>
	)
}

function ArchivedRows({
	rows,
	projects,
	restoringId,
	onRestore,
	onDelete,
	checkbox,
	selectable,
	quietMotion,
}: {
	rows: ConversationView[]
	projects: ReadonlyMap<string, ProjectView>
	restoringId: string
	onRestore: (view: ConversationView) => void
	onDelete?: SidebarArchive['onDelete']
	checkbox: RowCheckbox
	selectable: boolean
	quietMotion?: () => boolean
}) {
	const list = useThreadListMotion(quietMotion)
	return (
		<ul
			ref={list}
			className="sidebar-recent-list relative flex flex-col"
			aria-label="Archived conversations"
		>
			{rows.map((item) => {
				const project = projects.get(item.projectId)
				return project ? (
					<ArchivedThreadRow
						key={item.id}
						conversation={item}
						project={project}
						busy={restoringId !== ''}
						onRestore={onRestore}
						onDelete={item.canDeleteArchived ? onDelete : undefined}
						checkbox={checkbox(item)}
						selectable={selectable}
					/>
				) : null
			})}
		</ul>
	)
}

function useThreadListMotion(quiet?: () => boolean) {
	const list = useRef<HTMLUListElement>(null)
	const motion = useRef<ReturnType<typeof createSidebarListMotion> | null>(null)
	useLayoutEffect(() => {
		if (!list.current) return
		const instance = createSidebarListMotion(list.current)
		motion.current = instance
		instance.update(false)
		return () => {
			instance.dispose()
			motion.current = null
		}
	}, [])
	useLayoutEffect(() => {
		motion.current?.update(!quiet?.())
	})
	return list
}
