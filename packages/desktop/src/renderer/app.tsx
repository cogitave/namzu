import { Dialog } from '@base-ui/react/dialog'
import { ArrowDown, MessageSquare, Minus } from 'lucide-react'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import {
	type BackgroundWorkStatus,
	freshBackgroundWorkStatus,
} from '../shared/background-work-protocol.js'
import { MAX_BROWSER_TABS } from '../shared/browser-pane.js'
import {
	COMMANDS,
	type CommandId,
	commandHint,
	commandKeyAllowed,
	commandPressed,
} from '../shared/commands.js'
import { resolveComposerSendOptions } from '../shared/composer-send-options.js'
import { applyOrdered, hasGap, rebase } from '../shared/event-order.js'
import type { LimitsNotification } from '../shared/limits-protocol.js'
import { duplicatePalNameMessage, isDuplicatePalName } from '../shared/pal-name.js'
import {
	BROWSER_PANE_FOCUS_EVENT,
	PANE_FOCUS_ACTIONS,
	type PaneFocusAction,
	paneChord,
	paneFocusChord,
} from '../shared/pane-keys.js'
import { type ThreadState, applyEvent, emptyThread, restoreMessages } from '../shared/projection.js'
import type {
	ChatMessage,
	ComposerModelSettings,
	PalComputerView as ComputerState,
	ConversationView,
	DesktopEvent,
	DraftSettings,
	ForkPrompt,
	HarnessView,
	HumanComputerView,
	JobView,
	PalComputerInput,
	PalComputerStreamView,
	PalCreateInput,
	PalScreenView,
	PalView,
	ProjectCompareRequest,
	ProjectGitView,
	ProjectView,
	ProviderView,
} from '../shared/protocol.js'
import { usableProviders } from '../shared/provider-connections.js'
import { ReconnectRetry } from '../shared/reconnect-retry.js'
import type { DataFolderKind, SettingsSection } from '../shared/settings-protocol.js'
import { dictationPressed } from '../shared/shortcuts.js'
import type { SidebarSnapshot } from '../shared/sidebar-snapshot.js'
import { PROMPT_NOT_PASSED, TERMINAL_ENGINE_LABELS } from '../shared/terminal-tabs.js'
import type { UpdateState } from '../shared/update-protocol.js'
import {
	BackgroundJobsContext,
	BackgroundWorkContext,
	type DelegationActions,
} from './activity-actions.js'
import {
	ADD_PROJECT_LABEL,
	AddProjectMenu,
	START_FROM_SCRATCH_LABEL,
	USE_EXISTING_FOLDER_LABEL,
} from './add-project-menu.js'
import {
	type ArchiveBatch,
	addToArchiveBatch,
	archiveNoticeText,
	removeFromArchiveBatch,
} from './archive-notice.js'
import { applyCachedAttachmentPreviewEviction } from './attachment-preview-events.js'
import { showTasksButton } from './background-tasks-model.js'
import {
	BackgroundTasksPane,
	ClearFinishedButton,
	type TasksFocus,
	useTaskChoices,
} from './background-tasks-pane.js'
import { type LinkClick, decideBrowserLink, matchingPersonTab } from './browser-link-routing.js'
import { createCatalogueWait } from './catalogue-wait.js'
import { ChangesPanel } from './changes-panel.js'
import { ChangesHeaderSlot } from './changes-review/header-store.js'
import { type ChangeTotals, changeTotals, receiptOf } from './changes-totals.js'
import { ChatErrorBanner } from './chat-error-banner.js'
import { applyClosedTabEvent } from './closed-tab.js'
import { CommandPalette, type CommandPaletteItem } from './command-palette.js'
import { CommandShortcutsContext } from './command-shortcuts-context.js'
import { CommitDialog } from './commit-dialog.js'
import { changedPaths, commitButtonState } from './commit-model.js'
import { unlessSlow } from './compare-reply.js'
import type { AddMenuToolServers } from './composer-add-menu.js'
import { historyEntries } from './composer-history.js'
import { closedModeFallback, offeredPermissionModes } from './composer-permissions.js'
import type { ComposerPluginInventory } from './composer-plugins.js'
import { Composer } from './composer.js'
import { type ComputerChatLayout, useComputerChatMotion } from './computer-chat-motion.js'
import { ComputerInputRetiredError, computerSurfaceOwnsFocus } from './computer-input-focus.js'
import { ComputerInputQueue, computerInputOwnerMatches } from './computer-input-queue.js'
import { ComputerKeyboardOwners } from './computer-keyboard-owner.js'
import { createComputerReadScheduler } from './computer-read-pace.js'
import { computerWorkspaceIds } from './computer-workspace-toolbar.js'
import { ConfirmRemovalDialog } from './confirm-removal-dialog.js'
import type { ContextPanelSource } from './context-panel.js'
import { ConversationActionsMenu } from './conversation-actions-menu.js'
import {
	type ConversationActionEntry,
	type ConversationActionId,
	type ConversationActionInput,
	type ConversationBatchAction,
	archiveBlockedReason,
	conversationActionGroups,
	conversationBatchMessage,
	conversationShortcut,
	conversationSources,
	forkBlockedReason,
	lastReplyText,
} from './conversation-actions.js'
import { ConversationBar, PaneButtons } from './conversation-bar.js'
import { compareConversationRecency } from './conversation-order.js'
import {
	blankConversationTabs,
	readShowTabsHint,
	tabsReplacedOnOpen,
	visibleChordTabs,
	writeShowTabsHint,
} from './conversation-tabs-visibility.js'
import {
	type ConversationPalWorkspace,
	type ConversationTabActions,
	ConversationTabs,
} from './conversation-tabs.js'
import { useConversationUnread } from './conversation-unread-store.js'
import { copyPlainText } from './copy-button.js'
import type { CustomizeTab } from './customize-model.js'
import { CustomizePage } from './customize-page.js'
import { DelegationPane, useBackgroundAgents } from './delegation-pane.js'
import { holdsDiscardableDraft } from './discard-draft.js'
import { signInHelpFor } from './engine-setup.js'
import { setEngineSignedOut } from './engine-sign-in.js'
import { ExtensionsLayer } from './extensions-layer.js'
import { createFailingPoll } from './failing-poll.js'
import { useFileEdits } from './file-panel/file-editor.js'
import { FolderTreeIcon } from './file-panel/file-icons.js'
import { FilePanelBody } from './file-panel/file-panel.js'
import {
	type PanelTabsState,
	activatePanelTab,
	activeFilePath,
	closePanelTab,
	emptyPanelTabs,
	filePaths,
	fileTab,
	openFileTab,
	readPanelTabs,
	writePanelTabs,
} from './file-panel/file-tabs.js'
import { type FileMark, FileTree } from './file-panel/file-tree.js'
import { useEditors } from './file-panel/open-in.js'
import { ProjectFilesContext } from './file-panel/project-files.js'
import { createLinkCache, parentOf } from './file-panel/project-refs.js'
import { FolderAccessDialog } from './folder-access-dialog.js'
import {
	combineStopped,
	describeBlockedRetry,
	describeEngineFailure,
	describeFailure,
	lostConnectionText,
	providerName,
} from './friendly-errors.js'
import { type GapRetry, createGapRetry } from './gap-retry.js'
import { pickAgentTab } from './handoff-card-model.js'
import { type EngineSurface, type EngineSurfaceControl, engineLabel } from './harness-picker.js'
import {
	ArchiveIcon,
	ArrowUpIcon,
	ChevronDownIcon,
	FolderIcon,
	PanelLeftIcon,
	PlusIcon,
	SearchIcon,
	SettingsIcon,
	SplitDownIcon,
	SplitRightIcon,
	SquareIcon,
	SquarePenIcon,
	TerminalIcon,
	XIcon,
} from './icons.js'
import { KeepAwakeItem } from './keep-awake.js'
import { LineFeedback, type ReferenceJump } from './line-feedback.js'
import {
	type LineReference,
	formatReferenceDraft,
	readReferenceDraft,
	referenceKey,
} from './line-reference.js'
import { LinkRoutedToasts } from './link-route.js'
import { LocalSpeechReadAloud } from './local-speech-settings.js'
import { requestAddConnector } from './mcp-servers-model.js'
import { ForkMessageAction, MessageActions, RewindMessageAction } from './message-actions.js'
import {
	invalidateModelCatalogueDisplayCache,
	modelCatalogueDisplayCacheForApi,
} from './model-catalogue-display-cache.js'
import {
	effortToSend,
	followsPalModel,
	isUnchosen,
	resolveAutoRouting,
	resolveComposerModelChoice,
	staleEffort,
} from './model-choice.js'
import { NavigationRail, ScheduledSidebarRow, SidebarFoot } from './navigation-rail.js'
import {
	type NewTabActionId,
	type NewTabPlacement,
	terminalUnavailableReason,
} from './new-tab-menu.js'
import { normalConversationProject } from './normal-conversation.js'
import { noticeClickAction } from './notice-target.js'
import { dismissNotice, notify } from './notify.js'
import { OutputCardsContext, type OutputCardsContextValue } from './output-card.js'
import {
	type MadeOutput,
	type OutputFile,
	opensInBrowser,
	outputFiles,
	outputOpensInBrowser,
	outputToOpen,
} from './outputs-model.js'
import { PalChatTranscript } from './pal-chat-transcript.js'
import { PalCommunicationDialog, type PalSettingsTab } from './pal-communication-dialog.js'
import {
	computerNotSetUp,
	computerPodmanStopped,
	presentComputerNotice,
} from './pal-computer-notice.js'
import {
	type PalComputerRowAction,
	palComputerRowView,
	setupOutcomeToast,
	setupRowVisible,
	setupStartCard,
	setupWaitingLine,
	withoutDockerHelp,
} from './pal-computer-row-model.js'
import { PalComputerView } from './pal-computer-view.js'
import { PalContextCard, type PalContextProps } from './pal-context.js'
import { palDeletionCopy } from './pal-deletion-copy.js'
import { PalStartContext, type PalStartControls, palMessageSends } from './pal-message-receipts.js'
import {
	PalCatalogueActivity,
	latestPalConversation,
	mergeConversationCatalogues,
	warmPalConversation,
} from './pal-navigation.js'
import { palRecentActivity } from './pal-recent-activity.js'
import { palMarker, palStartCard, palWaitingLine } from './pal-start-model.js'
import { retireStaleTabs, stalePalTabs } from './pal-tab-siblings.js'
import { unreadAfterOpen, unreadAfterSends } from './pal-unread.js'
import { PalCustomizeDialog, type PalOpening, PalSidebarSection, PalsPage } from './pals-page.js'
import { BrowserBody, BrowserTabs, PaneTabs, fileTabItem, useBrowserPane } from './pane-bodies.js'
import { readLayout, writeLayout } from './pane-grid-state.js'
import { type PaneContent, PaneGrid, focusGridPane } from './pane-grid-view.js'
import {
	type GridKind,
	type PaneKind,
	type Layout as PaneLayout,
	closePane,
	columnCapacity,
	hasPane,
	openKinds,
	placePane,
	setMaximised,
	setSessionWanted,
} from './pane-grid.js'
import { type PasteRange, addPaste, confirmedRanges, trackEdit } from './paste-ranges.js'
import { pendingMessages } from './pending-messages.js'
import type { PendingActions } from './pending-tail.js'
import { plainError, plainErrorText } from './plain-error.js'
import { NEW_PLUGIN_EVENT, NEW_PLUGIN_PROMPT } from './plugin-create.js'
import {
	EMPTY_CONVERSATION_TITLE,
	emptyProjectConversation,
	landWithSendHeld,
	reusableProjectDraft,
} from './project-draft-reuse.js'
import {
	createdProjectNotice,
	homeStarters,
	newProjectFailure,
	projectHomeHeading,
	projectHomeHeadingParts,
} from './project-home.js'
import { refreshAllFiles, refreshChangedFiles } from './project-refresh.js'
import { projectStage } from './project-stage.js'
import { ProjectConnecting, ProjectFolderMissing, ProjectOpenError } from './project-views.js'
import { ProviderNameContext } from './provider-name-context.js'
import { quickEntryReadyToSend } from './quick-entry-ready.js'
import { RecordingReview } from './record-review.js'
import { RenameConversationDialog } from './rename-conversation-dialog.js'
import { createReplaceHold } from './replace-hold.js'
import { RestoreSkeleton } from './restore-skeleton.js'
import { retryableReply } from './retry-reply.js'
import { NEW_SCHEDULE_PROMPT } from './schedule-model.js'
import { OPEN_SCHEDULED_EVENT } from './schedule-open.js'
import { SchedulePage } from './schedule-page.js'
import { readSessionPanelOpen, writeSessionPanelOpen } from './session-panel-state.js'
import { SessionPanel } from './session-panel.js'
import { type SessionServers, type SessionWork, sessionSummary } from './session-summary-model.js'
import { projectRemovalCopy, removalNotice, settingsRoute } from './settings-model.js'
import { SettingsDialog } from './settings-page.js'
import { SideChatPanel } from './side-chat-panel.js'
import type { ArchiveView } from './sidebar-archive.js'
import {
	type ListOutcome,
	replaceProject,
	rowsToRemember,
	snapshotConversations,
	stableConversationRows,
	withRememberedRows,
} from './sidebar-catalogue.js'
import { useSidebarSections } from './sidebar-section.js'
import { type ConversationCollection, Sidebar } from './sidebar.js'
import { NEW_SKILL_EVENT, OPEN_SKILLS_EVENT, newSkillPrompt } from './skill-create.js'
import type { SlashHandlers } from './slash-actions.js'
import {
	launchSeed,
	rememberSidebar,
	restoreDecision,
	settleLaunchSeed,
	sidebarSeed,
} from './startup-restore.js'
import { useStatusMarksSetting } from './status-marks.js'
import { type StopRequests, clearStop, isStopping, requestStop } from './stop-request.js'
import { createSubmitGuard } from './submit-guard.js'
import { type TabChord, movedTabIndex, selectedTabIndex, tabChord } from './tab-keys.js'
import { chooseTerminalForPane } from './terminal-pane-choice.js'
import { TerminalMark, TerminalPane } from './terminal-pane.js'
import { openTerminalFind, terminalApi, terminalSessions } from './terminal-registry.js'
import { engineTerminalRequest, shellTerminalRequest } from './terminal-request.js'
import type { ThreadRowActions } from './thread-card.js'
import { CONTINUE_STOPPED_PROMPT, turnEndTime } from './transcript-layout.js'
import { Transcript } from './transcript.js'
import { TurnRecovery, recoveryKey } from './turn-recovery.js'
import { Button } from './ui/button.js'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from './ui/empty.js'
import { UndoDialog } from './undo-dialog.js'
import { undoNotice } from './undo-model.js'
import {
	createLimitsRefresher,
	mergeLimits,
	readBudgets,
	readStoredLimits,
	writeBudgets,
	writeStoredLimits,
} from './usage-limits-model.js'
import type { UsageLimitsControl } from './usage-limits-popover.js'
import { useAppearancePrefs } from './use-appearance-prefs.js'
import { useArchivedConversations } from './use-archived-conversations.js'
import { useAttachments } from './use-attachments.js'
import { useClock } from './use-clock.js'
import { useConversationSearch } from './use-conversation-search.js'
import { useDesktopInfo, useDesktopSettings, useUpdateInfo } from './use-desktop-settings.js'
import { useDraftSettings } from './use-draft-settings.js'
import { useEngineUpdates } from './use-engine-updates.js'
import { useLocalListening } from './use-local-listening.js'
import { useLocalSpeech } from './use-local-speech.js'
import { useMcpServers } from './use-mcp-servers.js'
import { usePalComputerSetup } from './use-pal-computer-setup.js'
import { usePalOperatorMessages } from './use-pal-operator-messages.js'
import { usePalStarts } from './use-pal-starts.js'
import { usePullRequest } from './use-pull-request.js'
import { useRecording } from './use-recording.js'
import { useTranscriptScroll } from './use-transcript-scroll.js'
import { useUndoKept } from './use-undo-kept.js'
import { useBargeIn, useSpokenReplies, useVoiceInput } from './use-voice-input.js'
import { viewState } from './view-state.js'
import { VoiceInputStatus, VoiceMicButton, micAvailable } from './voice-input-ui.js'
import { WindowTitlebar } from './window-titlebar.js'
import {
	WorkspaceBreadcrumb,
	WorkspaceBreadcrumbItem,
	WorkspaceBreadcrumbSeparator,
	WorkspaceBreadcrumbText,
} from './workspace-breadcrumb.js'
import { WorkspacePageHeader } from './workspace-page-header.js'
import { createWorkspacePaneApi } from './workspace-pane-api.js'
import type { WorkspacePaneProps } from './workspace-pane-types.js'
import {
	type WorkDisclosureChoices,
	chooseWorkDisclosure,
	readWorkspacePresentation,
	writeWorkspacePresentation,
} from './workspace-presentation.js'
import { WorkspaceSessionCache } from './workspace-session-cache.js'

const errorText = plainErrorText
const conversationIsGone = (error: unknown) =>
	/does not belong to this project/.test(error instanceof Error ? error.message : String(error))
function omitRecords<T>(records: Record<string, T>, ids: ReadonlySet<string>): Record<string, T> {
	return Object.fromEntries(Object.entries(records).filter(([id]) => !ids.has(id)))
}
function Icon({ name }: { name: 'folder' | 'plus' | 'menu' | 'arrow' | 'stop' | 'close' }) {
	const Component = {
		folder: FolderIcon,
		plus: PlusIcon,
		menu: PanelLeftIcon,
		arrow: ArrowUpIcon,
		stop: SquareIcon,
		close: XIcon,
	}[name]
	return <Component aria-hidden="true" />
}
const NO_UPDATER: UpdateState = { status: 'disabled' }
/** How many of the newest conversations the command palette lists under "Recent". */
const RECENT_PALETTE_CONVERSATIONS = 5
/** How long the Undo toast after archiving stays: long enough to read where the conversation went. */
const ARCHIVE_UNDO_MS = 20_000
const VOICE_REQUEST_WAIT_MS = 10_000
/** How long a Quick Entry line waits for a new conversation to be ready to send before it stays in the message box. */
const QUICK_ENTRY_WAIT_MS = 10_000
/**
 * A model or engine read names a project and a conversation. While a tab change is settling the
 * page can briefly hold the new tab's project with the conversation it just left (the two are
 * separate state); the host refuses that pair, so the page does not ask. A conversation the
 * catalogue does not list yet is asked for as before.
 */
function conversationOfProject(
	rows: readonly { id: string; projectId: string }[],
	conversationId: string,
	projectId: string,
): boolean {
	if (!conversationId) return true
	const known = rows.find((item) => item.id === conversationId)
	return !known || known.projectId === projectId
}
export function App({
	group,
	terminals: terminalGroup,
	windowId,
	focused,
	shell,
	frozen: externalFrozen,
	appearance,
	startAtHome = false,
	update,
	onAppearanceChange,
	sideCollapsed,
	onSideCollapsedChange,
	onShellState,
	onAction,
	registerController,
	onReady,
	onLoadFailure,
	onComputerFocus,
	onDetach,
	onSplit,
}: WorkspacePaneProps) {
	const macPlatform = /Mac/.test(navigator.platform)
	const [localFrozen, setLocalFrozen] = useState(false)
	const frozen = externalFrozen || localFrozen
	const mounted = useRef(true)
	useEffect(() => {
		mounted.current = true
		facade.current?.activate()
		return () => {
			facade.current?.invalidate()
			mounted.current = false
		}
	}, [])
	// True while an older tab is being closed by a flow that put another conversation in front: the
	// pane is held still until the host answers, and a box shown before then would lose what is typed.
	const [replacingTabs, setReplacingTabs] = useState(false)
	// A close that never settles must not leave a dead box, so each hold also ends on its own after ten
	// seconds, and every hold ends when the pane unmounts (the page and its box go with it).
	const replaceHold = useRef(
		createReplaceHold({
			onChange: setReplacingTabs,
			after: (fn, ms) => {
				const timer = window.setTimeout(fn, ms)
				return () => window.clearTimeout(timer)
			},
			limitMs: 10_000,
		}),
	)
	useEffect(() => {
		const hold = replaceHold.current
		return () => hold.release()
	}, [])
	const computerIds = computerWorkspaceIds(`${windowId}-${group.id}`)
	const paneRoot = useRef<HTMLElement>(null)
	const context = useRef({ group, focused, frozen })
	context.current = { group, focused, frozen }
	const createdSessions = useRef(new Set<string>())
	for (const id of group.tabs) createdSessions.current.delete(id)
	const operations = useRef(new Set<Promise<unknown>>())
	const removedPals = useRef(new Set<string>())
	const removedProjects = useRef(new Set<string>())
	const removedConversations = useRef(new Set<string>())
	const [removedCatalogue, setRemovedCatalogue] = useState(() => ({
		pals: new Set<string>(),
		projects: new Set<string>(),
		conversations: new Set<string>(),
	}))
	const facade = useRef<ReturnType<typeof createWorkspacePaneApi> | null>(null)
	if (!facade.current)
		facade.current = createWorkspacePaneApi(window.namzu, {
			owns: (target) =>
				mounted.current &&
				(target.startsWith('project:') ||
					context.current.group.tabs.includes(target) ||
					createdSessions.current.has(target)),
			blocked: () => !mounted.current || (context.current.frozen && operations.current.size === 0),
			beforeNewConversation: async () => {
				await onAction({ kind: 'focus', groupId: context.current.group.id })
			},
			created: (id) => {
				createdSessions.current.add(id)
				hydratedSession.current = id
			},
		})
	const api = facade.current.api
	useStatusMarksSetting(api)
	const [projectsLoaded, setProjectsLoaded] = useState(false)
	// A clicked notification's conversation, until the window can open it.
	const [noticeConversation, setNoticeConversation] = useState<string | null>(null)
	const [catalogueReady, setCatalogueReady] = useState(false)
	const catalogueWait = useRef(createCatalogueWait())
	const [catalogueEpoch, setCatalogueEpoch] = useState(0)
	// How each project's own conversation list went this session, and the sort keys those lists
	// delivered. The sidebar draws remembered rows until a project's list arrives, and keeps what
	// it shows in place while the start settles; nothing else reads either.
	const [lists, setLists] = useState<ReadonlyMap<string, ListOutcome>>(() => new Map())
	const deliveredKeys = useRef(new Map<string, { pinned: boolean; updatedAt: string }>())
	// True for the render that a background list caused, so nothing in the sidebar slides.
	const quietSidebarMotion = useRef(false)
	const noteListing = useCallback(
		(
			targets: readonly ProjectView[],
			results: readonly PromiseSettledResult<ConversationView[]>[],
		) => {
			quietSidebarMotion.current = true
			for (const result of results)
				if (result.status === 'fulfilled')
					for (const row of result.value)
						deliveredKeys.current.set(row.id, {
							pinned: row.pinned === true,
							updatedAt: row.updatedAt,
						})
			setLists((previous) => {
				let next: Map<string, ListOutcome> | undefined
				for (const [index, target] of targets.entries()) {
					const outcome = results[index]?.status === 'fulfilled' ? 'listed' : 'failed'
					if (previous.get(target.id) === outcome) continue
					next ??= new Map(previous)
					next.set(target.id, outcome)
				}
				// An outcome already recorded is not a change; a new map would render again.
				return next ?? previous
			})
		},
		[],
	)
	const catalogueTabsKey = JSON.stringify(group.tabs)
	const catalogueOwner = useRef<{ projects: unknown; tabsKey: string } | null>(null)
	const activation = useRef<string | null>(null)
	const missingActivation = useRef<string | null>(null)
	const hydratedSession = useRef<string | null>(null)
	const warmSessions = useRef(
		new WorkspaceSessionCache<{
			providers: ProviderView
			harness?: HarnessView
			modelSettings: Map<string, ComposerModelSettings>
		}>(),
	)
	const [metadataEpoch, setMetadataEpoch] = useState(0)
	const lostProjects = useRef(new Set<string>())
	warmSessions.current.synchronizeMembers([...group.tabs, ...createdSessions.current])
	const openFlights = useRef(new Map<string, { generation: number; promise: Promise<void> }>())
	const previousMembership = useRef(group.tabs)
	if (
		hydratedSession.current &&
		previousMembership.current.includes(hydratedSession.current) &&
		!group.tabs.includes(hydratedSession.current)
	)
		hydratedSession.current = null
	previousMembership.current = group.tabs
	const openingHistory = useRef<number | null>(null)
	const writePresentation = useRef<() => void>(() => {})
	const [workDisclosureView, setWorkDisclosureView] = useState<{
		sessionId: string
		choices: WorkDisclosureChoices
	}>({ sessionId: '', choices: {} })
	const workDisclosureViewRef = useRef(workDisclosureView)
	const pendingPresentationScroll = useRef<{
		generation: number
		sessionId: string
		scrollTop: number
		follow: boolean
	} | null>(null)

	const [palRecords, setPals] = useState<PalView[]>([])
	const pals = useMemo(
		() => palRecords.filter((item) => !removedCatalogue.pals.has(item.id)),
		[palRecords, removedCatalogue],
	)
	// Names for an approval that only carries a Pal's ID.
	const palNames = useMemo(() => new Map(pals.map((item) => [item.id, item.name])), [pals])
	const [palsLoading, setPalsLoading] = useState(true)
	const [palsError, setPalsError] = useState('')
	const [palsLoadFailed, setPalsLoadFailed] = useState(false)
	const [palsSaving, setPalsSaving] = useState(false)
	const savingPal = useRef(createSubmitGuard())
	const openingRun = useRef(0)
	const [palOpening, setPalOpening] = useState<PalOpening>()
	const [palsPage, setPalsPage] = useState(false)
	const [creatingPal, setCreatingPal] = useState(false)
	const [editingPal, setEditingPal] = useState<PalView>()
	const [deletingPal, setDeletingPal] = useState<PalView>()
	// The in-app folder consent. `broad` is main's one-time proof for a drive, home or system folder.
	const [folderAccess, setFolderAccess] = useState<{
		projectId: string
		broad?: NonNullable<ProjectView['broadFolder']>
		risky?: NonNullable<ProjectView['riskySettings']>
		/** A picked folder that is not in the app yet; only a confirmed trust adds it. */
		pending?: { name: string; path: string }
	}>()
	const [removingConversation, setRemovingConversation] = useState<ConversationView>()
	const [deletingArchived, setDeletingArchived] = useState<ConversationView>()
	const [archivedPreview, setArchivedPreview] = useState<{
		view: ConversationView
		thread: ThreadState
	}>()
	// A draft pane being closed while it holds words or attachments: the person is asked first.
	const [discardingDraft, setDiscardingDraft] = useState<ConversationView>()
	// Stop is a request; the reply goes on until the host reports it ended.
	const [stopRequests, setStopRequests] = useState<StopRequests>({})
	const [removingProject, setRemovingProject] = useState<ProjectView>()
	const [renamingProject, setRenamingProject] = useState<ProjectView>()
	const projectRemovalTrigger = useRef<HTMLElement | null>(null)
	const projectRenameTrigger = useRef<HTMLElement | null>(null)
	const removalTrigger = useRef<HTMLElement | null>(null)
	const [communicationOwner, setCommunicationOwner] = useState<{
		palId: string
		sessionId: string
		tab?: PalSettingsTab
	}>()
	// A Pal whose messages the person asked to see; shown once its conversation is the open one.
	const [pendingPalInbox, setPendingPalInbox] = useState<string>()
	const communicationTrigger = useRef<HTMLButtonElement | null>(null)
	const [draftPalModel, setDraftPalModel] = useState<PalView['model']>(null)
	const [palComputers, setPalComputers] = useState<Record<string, ComputerState>>({})
	// A computer tab stays open when its owning chat is selected. Selection is
	// view state only: it never opens another conversation or changes its draft.
	const [palScreen, setPalScreen] = useState<{
		palId: string
		activeTab: 'chat' | 'computer'
	}>()
	const [palProfileOpen, setPalProfileOpen] = useState(true)
	const [computerProfileOpen, setComputerProfileOpen] = useState(false)
	const [computerChat, setComputerChatState] = useState<ComputerChatLayout>('hidden')
	const [floatingChatMinimized, setFloatingChatMinimizedState] = useState(false)
	const [streamRefresh, setStreamRefresh] = useState(0)
	const [liveStream, setLiveStream] = useState<{
		palId: string
		value?: PalComputerStreamView
		loading?: boolean
		error?: string
	}>()
	const [palScreens, setPalScreens] = useState<
		Record<
			string,
			{
				generation?: string
				screen?: PalScreenView
				loading?: boolean
				error?: string
			}
		>
	>({})
	const [humanComputer, setHumanComputer] = useState<HumanComputerView>()
	const [screenRefresh, setScreenRefresh] = useState(0)
	const [controlBusy, setControlBusy] = useState(false)
	const controlPending = useRef(false)
	const computerReadEpoch = useRef(0)
	const startingComputers = useRef(new Set<string>())
	const captureFlight = useRef<Promise<PalScreenView> | undefined>(undefined)
	const inputSequence = useRef(0)
	const computerInputViewEpoch = useRef(0)
	const computerInputReadyStream = useRef<string | undefined>(undefined)
	const retireComputerPendingInput = useCallback(() => {
		computerInputViewEpoch.current += 1
	}, [])
	const invalidateComputerInput = useCallback(() => {
		retireComputerPendingInput()
		computerInputReadyStream.current = undefined
	}, [retireComputerPendingInput])
	useEffect(() => {
		const focus = () => {
			if (
				!context.current.focused ||
				context.current.frozen ||
				!paneRoot.current?.contains(document.activeElement) ||
				!computerSurfaceOwnsFocus(document.activeElement)
			)
				retireComputerPendingInput()
		}
		document.addEventListener('focusin', focus)
		window.addEventListener('blur', retireComputerPendingInput)
		return () => {
			document.removeEventListener('focusin', focus)
			window.removeEventListener('blur', retireComputerPendingInput)
		}
	}, [retireComputerPendingInput])
	const [inputBusy, setInputBusy] = useState(false)
	const previousNormalProject = useRef<string | undefined>(undefined)
	// Seed data from the pre-paint snapshot, for the panes of the launch commit only; the
	// asynchronous reads below replace all of it.
	const [seed] = useState(() => launchSeed())
	useEffect(() => settleLaunchSeed(), [])
	// What the sidebar draws before anything is read: main's picture of the projects (in their saved
	// order) and how the lists looked when the app last closed. Live reads replace them in place.
	const [sidebarStart] = useState(() => sidebarSeed())
	const [projectRecords, setProjects] = useState<ProjectView[]>(() => sidebarStart?.projects ?? [])
	const projects = useMemo(
		() =>
			projectRecords.filter(
				(item) =>
					!removedCatalogue.projects.has(item.id) &&
					(!item.palId || !removedCatalogue.pals.has(item.palId)),
			),
		[projectRecords, removedCatalogue],
	)
	// The project in front is known before the first render, so its panel is open on the first frame.
	const [projectId, setProjectId] = useState(() => {
		const listed = (sidebarStart?.projects ?? []).filter((item) => !item.palId)
		const tabbed = startAtHome
			? undefined
			: sidebarStart?.tabs.find((view) => view.id === group.activeTabId)?.projectId
		return listed.find((item) => item.id === tabbed)?.id ?? listed[0]?.id ?? ''
	})
	const [initialExpanded] = useState(() => {
		const listed = new Set((sidebarStart?.projects ?? []).map((item) => item.id))
		return [...new Set([...(sidebarStart?.snapshot?.expandedProjects ?? []), projectId])].filter(
			(id) => listed.has(id),
		)
	})
	const [conversationRecords, setConversations] = useState<ConversationView[]>([])
	// Saved views of the launch tabs. They are never listed: a row is actionable only once its
	// folder is connected. They tell the restore which folder a tab belongs to before the
	// authoritative listing arrives.
	const [savedViews] = useState(() => seed?.conversations ?? [])
	const conversations = useMemo(
		() =>
			conversationRecords.filter(
				(item) =>
					!removedCatalogue.conversations.has(item.id) &&
					!removedCatalogue.projects.has(item.projectId) &&
					(!item.palId || !removedCatalogue.pals.has(item.palId)),
			),
		[conversationRecords, removedCatalogue],
	)
	const catalogueRows = useRef({ projects, conversations })
	catalogueRows.current = { projects, conversations }
	const palCatalogueActivity = useRef(new PalCatalogueActivity())
	const [sessionId, setSessionId] = useState('')
	const [sideChat, setSideChat] = useState<{ sessionId: string; question: string; key: string }>()
	useEffect(() => {
		setSideChat((current) => (current?.sessionId === sessionId ? current : undefined))
	}, [sessionId])
	const [agentEngine, setAgentEngine] = useState('')
	const [agentPane, setAgentPane] = useState<{ owner: string; child: string; label: string }>()
	useEffect(() => {
		if (!sessionId || !api.agentSupport) return
		let current = true
		void api.agentSupport(sessionId).then(
			(supported) => {
				if (current) setAgentEngine(supported ? sessionId : '')
			},
			() => {
				if (current) setAgentEngine('')
			},
		)
		return () => {
			current = false
		}
	}, [api, sessionId])
	const readDelegation = useCallback(
		(cursor?: number) => {
			if (!api.readAgent || !agentPane) return Promise.reject(new Error('Transcript unavailable.'))
			return api.readAgent(agentPane.owner, agentPane.child, cursor)
		},
		[api, agentPane],
	)

	useEffect(() => {
		if (projectId) return
		const first = projects.find((item) => !item.palId)
		if (first) setProjectId(first.id)
	}, [projects, projectId])
	const [, setOpenTabIds] = useState<string[]>([])
	const [loading, setLoading] = useState(false)
	const [, setTabsRestored] = useState(false)
	const [restoringTabs, setRestoringTabs] = useState(true)
	const [tabRestoreAttempt, setTabRestoreAttempt] = useState(0)
	const restoreNavigation = useRef(-1)
	const abandonTabRestore = useCallback(() => {
		// Deliberate navigation also retires the previous view's pending load.
		setLoading(false)
		setRestoringTabs(false)
		setTabsRestored(true)
	}, [])
	const closedTabs = useRef(new Set<string>())
	const providerGeneration = useRef(0)
	const harnessGeneration = useRef(0)
	const [harnessState, setHarnessState] = useState<{
		owner: string
		view: HarnessView
	}>()
	const [harnessBusy, setHarnessBusy] = useState(false)
	// The engine whose process the pending choice is starting; the trigger says so while it waits.
	const [startingEngine, setStartingEngine] = useState<HarnessView['selected']>()
	const harnessChoicePending = useRef(false)
	// A pane that is not a tab (a landing or a draft) while an engine choice settles on it: tab
	// restore must not take the pane away to open another tab or clear it.
	const paneHold = useRef('')
	// The untouched draft this window last opened for each project, so a project switch reuses it.
	const projectDrafts = useRef(new Map<string, string>())
	const harnessChoiceFailure = useRef<{
		sessionId: string
		message: string
	} | null>(null)
	const [conversationSelection, setConversationSelection] = useState<{
		sessionId: string
		collection: ConversationCollection
	} | null>(null)
	const conversationCollection =
		conversationSelection?.sessionId === sessionId ? conversationSelection.collection : 'projects'
	const [railSection, setRailSection] = useState<'spaces' | 'customize' | 'scheduled' | null>(null)
	const [navigationHistory, setNavigationHistory] = useState<{
		entries: (
			| { view: 'conversation'; projectId: string; sessionId: string }
			| { view: 'scheduled' }
		)[]
		index: number
	}>({ entries: [], index: -1 })
	const historyReplay = useRef<string | null>(null)
	const historyBusy = useRef(false)
	const [historyLoading, setHistoryLoading] = useState(false)
	const scheduledVisible = railSection === 'scheduled'
	const historyProjectId = scheduledVisible ? '' : projectId
	const historySessionId = scheduledVisible ? '' : sessionId
	useEffect(() => {
		if (!scheduledVisible && !historyProjectId) return
		const key = scheduledVisible ? 'scheduled' : `${historyProjectId}/${historySessionId}`
		const replay = historyReplay.current === key
		historyReplay.current = null
		setNavigationHistory((previous) => {
			const current = previous.entries[previous.index]
			if (replay) return previous
			if (
				scheduledVisible
					? current?.view === 'scheduled'
					: current?.view === 'conversation' &&
						current.projectId === historyProjectId &&
						current.sessionId === historySessionId
			)
				return previous
			const entry = scheduledVisible
				? { view: 'scheduled' as const }
				: {
						view: 'conversation' as const,
						projectId: historyProjectId,
						sessionId: historySessionId,
					}
			const entries = [...previous.entries.slice(0, previous.index + 1), entry].slice(-100)
			return { entries, index: entries.length - 1 }
		})
	}, [scheduledVisible, historyProjectId, historySessionId])
	const [threads, setThreads] = useState<Record<string, ThreadState>>({})
	// Display provenance is separate from write admission. A closed tab may show
	// its last loaded history while main refreshes it; it cannot reuse metadata.
	const loadedHistory = useRef(new Map<string, { projectId: string; connection: number }>())
	const [historyDisplay, setHistoryDisplay] = useState<{
		sessionId: string
		saved: boolean
		refreshing: boolean
		pending?: boolean
	} | null>(null)
	const threadsRef = useRef(threads)
	threadsRef.current = threads
	const [drafts, setDrafts] = useState<Record<string, string>>({})
	const draftsRef = useRef<Record<string, string>>({})
	const draftEditRevisions = useRef(new Map<string, number>())
	const draftAdmissions = useRef(
		new Map<
			string,
			{
				prompt: string
				editRevision: number
				restored: boolean
				started: boolean
			}
		>(),
	)
	const navigation = useRef(0)
	const snapshotRead = useRef<{
		generation: number
		sessionId: string
		events: DesktopEvent[]
		characters: number
		overflow: boolean
	} | null>(null)
	const activeSession = useRef('')
	activeSession.current = sessionId
	const activeProjectId = useRef('')
	const engineTimeoutNotices = useRef(new Map<string, string>())
	activeProjectId.current = projectId
	const editingQueue = useRef(new Set<string>())
	const [, setQueueEditing] = useState<Record<string, boolean>>({})
	const [providers, setProviders] = useState<ProviderView>({
		available: [],
		selected: null,
	})
	const [providerOwner, setProviderOwner] = useState('')
	const providerKey = JSON.stringify([projectId, sessionId])
	const providerReadOwner = useRef(providerKey)
	providerReadOwner.current = providerKey
	const [modelSettings, setModelSettings] = useState<{
		key: string
		value: ComposerModelSettings
	} | null>(null)
	const [pluginStates, setPluginStates] = useState<
		Record<string, { loading: boolean; value?: ComposerPluginInventory }>
	>({})
	const [sideOpen, setSideOpen] = useState(false)
	const [commandOpen, setCommandOpen] = useState(false)
	const conversationSearch = useConversationSearch(api, commandOpen)
	const commandTrigger = useRef<HTMLElement | null>(null)
	const commandRead = useRef(0)
	const [commandListing, setCommandListing] = useState({
		loading: false,
		notice: '',
	})
	const openCommands = useCallback(() => {
		commandTrigger.current =
			document.activeElement instanceof HTMLElement ? document.activeElement : null
		setCommandOpen(true)
	}, [])
	const refreshCommands = useCallback(() => {
		if (!api) return
		const generation = ++commandRead.current
		const readable = projects.filter((item) => item.trusted && item.status === 'ready')
		const activities = readable.map((item) =>
			item.palId ? palCatalogueActivity.current.ticket(item.palId) : undefined,
		)
		setCommandListing({ loading: true, notice: '' })
		void Promise.allSettled(readable.map((item) => api.conversations(item.id))).then((results) => {
			if (generation !== commandRead.current) return
			for (const [index, result] of results.entries()) {
				const palId = readable[index]?.palId
				const activity = activities[index]
				if (!palId || activity === undefined) continue
				if (result.status === 'fulfilled') palCatalogueActivity.current.confirm(palId, activity)
				else palCatalogueActivity.current.changed(palId)
			}
			const rows = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
			const refreshed = readable
				.filter((_item, index) => results[index]?.status === 'fulfilled')
				.map((item) => item.id)
			noteListing(readable, results)
			setConversations((previous) => mergeConversationCatalogues(previous, rows, refreshed))
			const partial =
				readable.length < projects.length || results.some((result) => result.status === 'rejected')
			setCommandListing({
				loading: false,
				notice: partial ? 'Some conversations could not be loaded.' : '',
			})
		})
	}, [projects, api, noteListing])
	useEffect(() => {
		if (!commandOpen) return
		refreshCommands()
		return () => {
			commandRead.current += 1
		}
	}, [commandOpen, refreshCommands])
	const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 767px)').matches)
	useEffect(() => {
		const media = window.matchMedia('(max-width: 767px)')
		const update = () => {
			setMobile(media.matches)
			if (!media.matches) setSideOpen(false)
		}
		media.addEventListener('change', update)
		return () => media.removeEventListener('change', update)
	}, [])
	const previousSideOpen = useRef(sideOpen)
	useEffect(() => {
		const wasOpen = previousSideOpen.current
		previousSideOpen.current = sideOpen
		if (!wasOpen || sideOpen || !mobile) return
		const focused = document.activeElement
		if (
			focused === document.body ||
			(focused instanceof HTMLElement && focused.closest('#namzu-sidebar'))
		)
			document
				.querySelector<HTMLButtonElement>('button[aria-label="Toggle sidebar"]')
				?.focus({ preventScroll: true })
	}, [sideOpen, mobile])
	const setSideCollapsed = onSideCollapsedChange
	const toggleSidebar = useCallback(() => {
		if (window.matchMedia('(max-width: 767px)').matches) setSideOpen((value) => !value)
		else
			setSideCollapsed((value) => {
				viewState.setItem('namzu.sidebar-collapsed', String(!value))
				return !value
			})
	}, [setSideCollapsed])
	const previousCollapsed = useRef(sideCollapsed)
	useEffect(() => {
		if (previousCollapsed.current === sideCollapsed) return
		previousCollapsed.current = sideCollapsed
		if (window.matchMedia('(max-width: 767px)').matches) return
		const control = document.querySelector<HTMLButtonElement>('button[aria-label="Toggle sidebar"]')
		control?.focus({ preventScroll: true })
	}, [sideCollapsed])
	const setAppearance = onAppearanceChange
	/** The task the Scheduled page opens as soon as its list has it (the created card's link). */
	const [scheduledFocus, setScheduledFocus] = useState<string>()
	const [settingsSection, setSettingsSection] = useState<SettingsSection>('general')
	const [settingsFocus, setSettingsFocus] = useState<string>()
	// Counts every ask to open Settings, so a repeated ask for the same row still reaches the dialog.
	const [settingsRequest, setSettingsRequest] = useState(0)
	const settingsSectionPending = useRef(false)
	/** Settings is a dialog over whatever is showing; nothing behind it changes. */
	const [settingsOpen, setSettingsOpen] = useState(false)
	const settingsOpenRef = useRef(settingsOpen)
	settingsOpenRef.current = settingsOpen
	/** The control that had the focus when Settings opened, so closing puts it back. */
	const settingsOpener = useRef<HTMLElement | null>(null)
	/** Customize replaces the conversation with a page of its own. */
	const pageOpen = railSection === 'customize' || railSection === 'scheduled'
	/** The tab Customize opens on: the one left last, for as long as the window lives. */
	const [customizeTab, setCustomizeTab] = useState<CustomizeTab>('skills')
	// Read at all times: it decides whether the strip of tabs or the bar stands above the conversation.
	const desktopSettings = useDesktopSettings(api, true)
	const commandShortcuts = desktopSettings.settings?.commandShortcuts
	useAppearancePrefs(desktopSettings.settings)
	const tabsHint = useMemo(() => readShowTabsHint(viewState), [])
	const showTabs = desktopSettings.settings?.showConversationTabs ?? tabsHint
	const showTabsRef = useRef(showTabs)
	showTabsRef.current = showTabs
	useEffect(() => {
		if (desktopSettings.settings) writeShowTabsHint(viewState, showTabs)
	}, [desktopSettings.settings, showTabs])
	const desktopInfo = useDesktopInfo(
		api,
		settingsOpen && (settingsSection === 'about' || settingsSection === 'speech'),
	)
	const updateInfo = useUpdateInfo(api, update?.state ?? NO_UPDATER, settingsOpen)
	const previousRailSection = useRef(railSection)
	useEffect(() => {
		const previous = previousRailSection.current
		previousRailSection.current = railSection
		if ((previous === 'customize' || previous === 'scheduled') && railSection === null)
			input.current?.focus({ preventScroll: true })
	}, [railSection])
	// The panes beside the conversation are showing. What they hold is the layout below; this flag is
	// what a conversation switch or a new conversation clears, so a pane is never carried across.
	const [jobsOpen, setJobsOpen] = useState(false)
	// Which panes are open, where, and how big, remembered per conversation group.
	const [paneLayout, setPaneLayout] = useState<PaneLayout>(() =>
		readLayout(viewState, group.id, readSessionPanelOpen(viewState)),
	)
	const paneLayoutGroup = useRef(group.id)
	if (paneLayoutGroup.current !== group.id) {
		paneLayoutGroup.current = group.id
		setPaneLayout(readLayout(viewState, group.id, readSessionPanelOpen(viewState)))
	}
	const updatePaneLayout = useCallback(
		(change: (layout: PaneLayout) => PaneLayout) =>
			setPaneLayout((value) => {
				const next = change(value)
				if (next !== value) writeLayout(viewState, paneLayoutGroup.current, next)
				return next
			}),
		[],
	)
	// The pane the narrow overlay shows, and the page the Browser pane shows: not remembered.
	const [overlayPane, setOverlayPane] = useState<GridKind>()
	const [tasksFocus, setTasksFocus] = useState<TasksFocus>()
	const [terminalShown, setTerminalShown] = useState('')
	// The file a clicked reply row names; a fresh object each click, so the same row can be chosen again.
	// Tied to its conversation, so a switch never shows another conversation's file for a frame.
	const [changesFocusState, setChangesFocusState] = useState<{
		sessionId: string
		focus: { path?: string; turn: number }
	}>()
	const changesFocus =
		changesFocusState?.sessionId === sessionId ? changesFocusState.focus : undefined
	const focusChangesFile = useCallback(
		(path: string | undefined, turn: number) =>
			setChangesFocusState({ sessionId, focus: { path, turn } }),
		[sessionId],
	)
	const clearChangesFocus = useCallback(() => setChangesFocusState(undefined), [])
	// The drawer opens from the details popover, so closing it returns focus to the popover's icon.
	const [limitsView, setLimitsViewState] = useState<LimitsNotification | undefined>(() =>
		readStoredLimits(viewState, Date.now()),
	)
	// What the account says is laid over what it last said, and kept so a restart does not start empty.
	const setLimitsView = useCallback((live: LimitsNotification) => {
		setLimitsViewState((before) => mergeLimits(before, live))
	}, [])
	// The write follows the state, outside the updater, which React may run twice.
	useEffect(() => {
		if (limitsView) writeStoredLimits(viewState, limitsView)
	}, [limitsView])
	// The conversation and files the dialog was opened for: what it shows does not move under the person.
	const [commitFor, setCommitFor] = useState<{ sessionId: string; paths: string[] }>()
	const commitTrigger = useRef<HTMLElement | null>(null)
	const [budgets, setBudgets] = useState(() => readBudgets(viewState))
	const sessionPanelOpen = paneLayout.sessionWanted
	const setSessionPanelOpen = useCallback(
		(open: boolean) => {
			updatePaneLayout((value) => setSessionWanted(value, open))
			// The last choice is what a conversation group with no layout of its own starts from.
			writeSessionPanelOpen(viewState, open)
		},
		[updatePaneLayout],
	)
	const [renamingConversation, setRenamingConversation] = useState<ConversationView>()
	const [undoingTurn, setUndoingTurn] = useState<{
		sessionId: string
		turnId: string
		redo?: boolean
	}>()
	const [rewinding, setRewinding] = useState<{
		view: ConversationView
		before: ForkPrompt
		both: boolean
	}>()
	const [restoreSupport, setRestoreSupport] = useState<{
		owner: string
		redo: boolean
		rewind: boolean
	}>()
	// The sidebar's Recents section shows its archived conversations for this window only.
	const [archiveView, setArchiveView] = useState<ArchiveView>('recents')
	const [restoringArchived, setRestoringArchived] = useState('')
	// Only a connected, trusted project can answer (main refuses the others); the rest are read as
	// each one connects and is trusted.
	const archivedProjects = useMemo(
		() =>
			projects.filter(
				(item) => !item.palId && !item.isChat && item.trusted && item.status === 'ready',
			),
		[projects],
	)
	const archived = useArchivedConversations(api, archivedProjects, archiveView)
	const removeArchiveRow = archived.remove
	const renameTrigger = useRef<HTMLElement | null>(null)
	const announce = useCallback((text: string) => void notify(text), [])
	const [git, setGit] = useState<{ projectId: string; value: ProjectGitView | null }>()
	const closeDetails = useCallback(() => {
		setJobsOpen(false)
	}, [])
	// A pane's close hands the keyboard back to the button that opened it.
	const focusPaneButton = useCallback((kind: PaneKind) => {
		requestAnimationFrame(() =>
			document
				.querySelector<HTMLButtonElement>(`[data-pane-button="${kind}"]`)
				?.focus({ preventScroll: true }),
		)
	}, [])
	const [jobs, setJobs] = useState<JobView[]>([])
	const [backgroundWork, setBackgroundWork] = useState<Record<string, BackgroundWorkStatus>>({})
	const backgroundWorkVersions = useRef(new Map<string, number>())
	const [jobsSessionId, setJobsSessionId] = useState('')
	const refreshJobs = useRef<(() => Promise<void>) | undefined>(undefined)
	const [jobsError, setJobsError] = useState('')
	const [jobsLoading, setJobsLoading] = useState(false)
	const [error, setError] = useState('')
	// The cleaned original of the sentence in `error`, shown only behind Details.
	const [errorDetails, setErrorDetails] = useState<{ text: string; details: string }>()
	// What detection of a signed-out engine reads: the cleaned original, since its sentence is the clue.
	const rawError = errorDetails && errorDetails.text === error ? errorDetails.details : error
	const showError = useCallback((failure: unknown, context?: string) => {
		const plain = plainError(failure, context)
		setError(plain.text)
		setErrorDetails(plain.details ? { text: plain.text, details: plain.details } : undefined)
	}, [])
	// The conversation whose "Continue without this reply" failed, so the card also offers a copy.
	const [sending, setSending] = useState<Record<string, boolean>>({})
	const sendingRef = useRef(new Set<string>())
	const input = useRef<HTMLTextAreaElement>(null)
	// Reads what a global shortcut left for this window (Quick Entry lines, a voice request).
	const pullPendingRef = useRef<() => void>(() => undefined)
	const transcript = useRef<HTMLDivElement>(null)
	const follow = useRef(true)
	// Where the reader stopped is kept with the rest of the conversation's view, so a restart
	// reopens it there and not where it was when something else last changed.
	const keepScrollPosition = useCallback(() => {
		if (context.current.frozen || openingHistory.current !== null) return
		try {
			writePresentation.current()
		} catch (failure) {
			showError(failure, 'save your view settings')
		}
	}, [showError])
	const transcriptScroll = useTranscriptScroll(sessionId, transcript, follow, keepScrollPosition)
	const project = projects.find((item) => item.id === projectId)
	// A folder that failed to open gets its own stage, which already carries the error text.
	const stage = project ? projectStage(project) : undefined
	// Terminal tabs share this pane's strip. The conversation side never sees them.
	const terminalById = new Map((terminalGroup?.tabs ?? []).map((tab) => [tab.id, tab]))
	const stripTerminals = (terminalGroup?.order ?? []).flatMap((id) => {
		const tab = terminalById.get(id)
		return tab ? [tab] : []
	})
	const activeTerminal =
		!startAtHome && terminalGroup?.activeId ? terminalById.get(terminalGroup.activeId) : undefined
	const terminalBridge = terminalApi(window.namzu)
	const terminalReady = Boolean(
		terminalBridge &&
			window.namzu.openTerminal &&
			project?.trusted &&
			project.status === 'ready' &&
			!project.palId,
	)
	const terminalSessionsHere = terminalBridge ? terminalSessions(terminalBridge) : undefined
	const activeTabProject = projects.find(
		(item) =>
			item.id ===
			(
				conversations.find((row) => row.id === group.activeTabId) ??
				savedViews.find((row) => row.id === group.activeTabId)
			)?.projectId,
	)
	const restoreHold =
		restoreDecision({
			startupHome: startAtHome,
			activeTabId: group.activeTabId,
			restoring: restoringTabs,
			failed: Boolean(error),
			tabProject: activeTabProject,
		}) === 'restore'
	const openErrorStage = stage === 'error'
	const conversation = conversations.find((item) => item.id === sessionId)
	const speech = useLocalSpeech(api, sessionId || undefined)
	const historyPending = historyDisplay?.sessionId === sessionId && !!historyDisplay.pending
	const thread = historyPending ? emptyThread() : (threads[sessionId] ?? emptyThread())
	const backgroundDelegation = Object.values(thread.tools)
		.filter(
			(tool) =>
				tool.status === 'completed' &&
				!tool.historicalStatus &&
				tool.facts?.kind === 'delegate' &&
				(tool.facts.childStatus === 'running' || tool.facts.childStatus === 'pending'),
		)
		.at(-1)
	const backgroundAgents = useBackgroundAgents(
		api,
		sessionId,
		agentEngine === sessionId ? backgroundDelegation?.toolCallId : undefined,
	)
	const delegationActions = useMemo<DelegationActions | undefined>(
		() =>
			agentEngine === sessionId && sessionId
				? {
						live: backgroundAgents,
						open: (child, label) => setAgentPane({ owner: sessionId, child, label }),
						stop: async (child) => {
							try {
								const result = await api.stopAgent?.(sessionId, child)
								if (!result?.stopped) notify('This agent is no longer running.')
							} catch (failure) {
								showError(failure, 'stop delegated work')
							}
						},
					}
				: undefined,
		[agentEngine, sessionId, backgroundAgents, api, showError],
	)
	const listening = useLocalListening(api)
	// Conversations whose running reply was started by voice: its answer is read aloud when it ends.
	const voiceStarted = useRef(new Set<string>())
	const voice = useVoiceInput(api, sessionId || undefined, {
		sent: (id) => voiceStarted.current.add(id),
		replyStopped: (id) => voiceStarted.current.delete(id),
	})
	useSpokenReplies({ sessionId, thread, speech, started: voiceStarted })
	useBargeIn(
		voice.phase,
		speech.playingMessageId !== undefined && speech.playingMessageId !== 'preview',
		speech.stop,
	)
	const pal = pals.find((item) => item.id === project?.palId)
	// A Pal row shows a marker from the moment the person messages it until they open it.
	const {
		collapsed: collapsedSections,
		setSectionCollapsed,
		filter,
		setRecentsFilter,
	} = useSidebarSections(api)
	const { ids: unreadConversations, set: setConversationUnread } = useConversationUnread(api)
	const [unreadPals, setUnreadPals] = useState<ReadonlySet<string>>(() => new Set())
	const countedPalSends = useRef(new Set<string>())
	useEffect(() => {
		setUnreadPals((previous) =>
			unreadAfterSends(previous, countedPalSends.current, threads, pals, pal?.id),
		)
	}, [threads, pals, pal?.id])
	useEffect(() => {
		if (pal?.id) setUnreadPals((previous) => unreadAfterOpen(previous, pal.id))
	}, [pal?.id])
	const palStarts = usePalStarts(api, threads, pals, pal?.id)
	// What this PC needs before a Pal's computer can run (Windows only; otherwise nothing changes).
	const palSetup = usePalComputerSetup(api)
	const [setupConsentPal, setSetupConsentPal] = useState<string | null>(null)
	const startMessagesAfterSetup = useRef(new Set<string>())
	const [startFailures, setStartFailures] = useState<Record<string, { details?: string }>>({})
	const setupActive = useRef(false)
	setupActive.current = palSetup.state?.available === true
	const palMarkers = useMemo(
		() => new Map(pals.map((item) => [item.id, palMarker(item.name, palStarts.entries[item.id])])),
		[pals, palStarts.entries],
	)
	// A failed start belongs to the moment it happened: once the Pal's computer is in another state,
	// the old failure is hidden instead of read as current. The messages keep waiting.
	const failureComputer = useRef(new Map<string, string>())
	useEffect(() => {
		for (const item of pals) {
			const entry = palStarts.entries[item.id]
			const failed = (entry?.view?.state === 'failed' && !entry.failureHidden) || entry?.error
			if (!failed) {
				failureComputer.current.delete(item.id)
				continue
			}
			const computer = palComputers[item.id]
			const state = `${computer?.status ?? ''}|${computer?.notice ?? ''}`
			const seen = failureComputer.current.get(item.id)
			if (seen === undefined) failureComputer.current.set(item.id, state)
			else if (seen !== state) {
				failureComputer.current.delete(item.id)
				palStarts.clearFailure(item.id)
			}
		}
	}, [pals, palStarts.entries, palStarts.clearFailure, palComputers])
	const palRunning = useMemo(
		() =>
			new Set(
				pals
					.filter((item) => palStarts.entries[item.id]?.view?.state === 'reading')
					.map((item) => item.name),
			),
		[pals, palStarts.entries],
	)
	// Main keeps the markers, so a restart brings them back. `savedUnread` is what main holds now.
	const savedUnread = useRef<ReadonlySet<string> | undefined>(undefined)
	const openPalIdRef = useRef(pal?.id)
	openPalIdRef.current = pal?.id
	useEffect(() => {
		if (!api.palUnread) {
			savedUnread.current = new Set()
			return
		}
		let current = true
		void api
			.palUnread()
			.then((ids) => {
				if (!current) return
				savedUnread.current = new Set(ids)
				setUnreadPals((previous) => {
					const next = new Set(previous)
					for (const id of ids) if (id !== openPalIdRef.current) next.add(id)
					// Always a new set, so the sync below runs once even when nothing was added.
					return next
				})
			})
			.catch(() => {
				savedUnread.current = new Set()
				setUnreadPals((previous) => new Set(previous))
			})
		return () => {
			current = false
		}
	}, [api])
	useEffect(() => {
		const saved = savedUnread.current
		if (!saved || !api.setPalUnread) return
		const next = new Set(saved)
		for (const id of unreadPals) if (!saved.has(id)) next.add(id)
		for (const id of saved) if (!unreadPals.has(id)) next.delete(id)
		for (const id of next) if (!saved.has(id)) void api.setPalUnread(id, true).catch(() => {})
		for (const id of saved) if (!next.has(id)) void api.setPalUnread(id, false).catch(() => {})
		savedUnread.current = next
	}, [api, unreadPals])
	const palOperatorMessages = usePalOperatorMessages(
		api,
		sessionId,
		pal?.id,
		`${thread.turn}:${thread.running}`,
	)
	const palConversation = Boolean(project?.palId || conversation?.palId)
	const detailsOpen = jobsOpen && !palConversation
	// Files belong to a trusted, ready project the person opened; never a chat or a Pal's workspace.
	const filesEnabled = Boolean(
		project?.trusted &&
			project.status === 'ready' &&
			!project.isChat &&
			!project.palId &&
			!palConversation &&
			api.readProjectFile &&
			api.listProjectDirectory,
	)
	const [panelTabsState, setPanelTabsState] = useState<{
		sessionId: string
		tabs: PanelTabsState
	}>({ sessionId: '', tabs: emptyPanelTabs })
	// The tabs are remembered per conversation, so a switch loads that conversation's tabs.
	// biome-ignore lint/correctness/useExhaustiveDependencies: only a conversation switch reloads them.
	useEffect(() => {
		setPanelTabsState((value) =>
			value.sessionId === sessionId
				? value
				: {
						sessionId,
						tabs: sessionId
							? readPanelTabs(
									viewState,
									sessionId,
									// Before tabs, the panel remembered which of the two it showed.
									readWorkspacePresentation(viewState, sessionId)?.panelTab === 'changes'
										? 'changes'
										: 'activity',
								)
							: emptyPanelTabs,
					},
		)
	}, [sessionId])
	const panelTabs = panelTabsState.sessionId === sessionId ? panelTabsState.tabs : emptyPanelTabs
	const updatePanelTabs = useCallback(
		(change: (state: PanelTabsState) => PanelTabsState) =>
			setPanelTabsState((value) => {
				const base = value.sessionId === sessionId ? value.tabs : emptyPanelTabs
				const tabs = change(base)
				if (sessionId && tabs !== base) writePanelTabs(viewState, sessionId, tabs)
				return { sessionId, tabs }
			}),
		[sessionId],
	)
	// A conversation that cannot show files never lists file tabs, though it keeps them stored.
	const filesTabs = useMemo(
		() => (filesEnabled ? filePaths(panelTabs) : []),
		[filesEnabled, panelTabs],
	)
	const activePath = filesEnabled ? activeFilePath(panelTabs) : undefined
	const fileEdits = useFileEdits(api)
	const guardFile = fileEdits.guard
	const projectIdForEdits = project?.id
	// What the conversation wrote, from the receipts the Changes panel reads.
	const outputsEnabled = Boolean(api.readSessionOutput && !palConversation && sessionId)
	// Result files a command or a tool made, found by the host when a turn ends.
	const [madeFiles, setMadeFiles] = useState<{ sessionId: string; files: MadeOutput[] }>()
	// biome-ignore lint/correctness/useExhaustiveDependencies: only a turn ending or another conversation decides.
	useEffect(() => {
		const ask = api.madeSessionFiles
		if (!ask || !outputsEnabled || !sessionId || thread.running || historyPending) return
		let current = true
		ask(sessionId).then(
			(files) => current && setMadeFiles({ sessionId, files }),
			() => undefined,
		)
		return () => {
			current = false
		}
	}, [sessionId, thread.running, historyPending, outputsEnabled])
	const outputs = useMemo(
		() =>
			outputsEnabled
				? outputFiles(thread, madeFiles?.sessionId === sessionId ? madeFiles.files : [])
				: [],
		[outputsEnabled, thread, madeFiles, sessionId],
	)
	// The conversation's browser pages; a page a turn writes is opened in them by the effect below.
	const browserPane = useBrowserPane(api, sessionId)
	const browserActRef = useRef(browserPane?.act)
	browserActRef.current = browserPane?.act
	// The first time Namzu opens a tab of its own in a conversation, the Browser pane shows (as the Files
	// pane does for a page a turn wrote). It is only laid out: nothing takes focus from the composer.
	const agentTabsSeen = useRef(new Map<string, Set<string>>())
	const agentTabsRevealed = useRef(new Set<string>())
	const browserState = browserPane?.state
	const paneTurnRunning = thread.running
	// biome-ignore lint/correctness/useExhaustiveDependencies: the pane's state decides; a turn starting is read, not a trigger.
	useEffect(() => {
		if (!browserState || browserState.sessionId !== sessionId) return
		const ids = browserState.tabs.filter((tab) => tab.owner === 'agent').map((tab) => tab.id)
		const known = agentTabsSeen.current.get(sessionId)
		// A conversation opened again with agent tabs already there is not news, unless a turn is running.
		const fresh = known ? ids.filter((id) => !known.has(id)) : paneTurnRunning ? ids : []
		agentTabsSeen.current.set(sessionId, new Set([...(known ?? []), ...ids]))
		if (fresh.length === 0) return
		if (agentTabsRevealed.current.has(sessionId)) return
		agentTabsRevealed.current.add(sessionId)
		// Where the pane would cover the conversation (a narrow window) it stays shut: the card that
		// asks for a sign-in is in the conversation, and its Show the tab opens the page on purpose.
		const room = paneRoot.current?.clientWidth ?? window.innerWidth
		if (columnCapacity(room) === 0) return
		openPaneRef.current('browser')
	}, [browserState, sessionId])
	// Shows the tab Namzu is using, for a card that asks the person to do something in it.
	const showAgentTab = useCallback((tabId?: string) => {
		const tab = browserActRef.current && pickAgentTab(browserStateRef.current?.tabs ?? [], tabId)
		if (!tab) return
		browserActRef.current?.({ kind: 'select', tabId: tab.id })
		openPaneRef.current('browser')
	}, [])
	const browserStateRef = useRef(browserState)
	browserStateRef.current = browserState
	// Off, what a turn writes is remembered as seen but never opened by itself.
	const autoOpenRef = useRef(true)
	autoOpenRef.current = desktopSettings.settings?.autoOpenFiles ?? true
	// A link in a reply opens in the Browser pane while the setting is on and the pane can take it.
	const openLinksInBrowser = desktopSettings.settings?.openLinksInBrowser ?? true
	const routeLink = useCallback(
		(url: string, click?: LinkClick): boolean => {
			const act = browserActRef.current
			if (!act) return false
			const tabs = browserStateRef.current?.tabs ?? []
			const match = matchingPersonTab(tabs, url)
			const atCap = tabs.filter((tab) => tab.owner === 'person').length >= MAX_BROWSER_TABS
			const decision = decideBrowserLink(click, openLinksInBrowser, atCap, !!match)
			if (decision === 'external') return false
			if (decision === 'switchTab' && match) act({ kind: 'switch', tabId: match.id })
			else act({ kind: 'new', address: url })
			openPaneRef.current('browser')
			return true
		},
		[openLinksInBrowser],
	)
	const openFileInBrowser = useCallback((path: string) => {
		const act = browserActRef.current
		if (!act) return
		act({ kind: 'open', path })
		openPaneRef.current('browser')
	}, [])
	const canOpenFileInBrowser = !!browserPane
	const madeOutputs = useMemo(() => outputs.filter((file) => file.made), [outputs])
	// A document a card or a link names opens in the Files pane, which reads Markdown as a page.
	const openOutputBeside = useCallback(
		(path: string) => {
			// The Files pane names files from the project folder; a handed-over file arrives absolute.
			const root = project?.path.replace(/\\/g, '/').replace(/\/+$/, '')
			const unified = path.replace(/\\/g, '/')
			const inside =
				root && unified.toLowerCase().startsWith(`${root.toLowerCase()}/`)
					? unified.slice(root.length + 1)
					: path
			const open = () => {
				updatePanelTabs((state) => openFileTab(state, inside))
				openPaneRef.current('files')
			}
			guardFile(projectIdForEdits, inside === activePath ? undefined : activePath, open)
		},
		[updatePanelTabs, project?.path, guardFile, projectIdForEdits, activePath],
	)
	// A page or a picture opens in the Browser pane; a document or code opens in Files.
	const openOutput = useCallback(
		(file: OutputFile) => {
			if (outputOpensInBrowser(file) && browserActRef.current) {
				openFileInBrowser(file.path)
			} else openOutputBeside(file.path)
		},
		[openFileInBrowser, openOutputBeside],
	)
	const outputCardsValue = useMemo<OutputCardsContextValue | undefined>(
		() =>
			outputsEnabled && sessionId
				? {
						api,
						sessionId,
						projectPath: project?.path,
						made: madeOutputs,
						onOpen: openOutputBeside,
						onNotice: announce,
					}
				: undefined,
		[outputsEnabled, api, sessionId, project?.path, madeOutputs, openOutputBeside, announce],
	)
	// The versions of each output already known, so only a write made after this is news.
	const outputsSeen = useRef(new Map<string, Map<string, number>>())
	// Opens a pane for the kind of file a turn wrote: a page in the Browser, a document in Files.
	const openPaneRef = useRef<(kind: GridKind) => void>(() => undefined)
	// A document a turn wrote opens as a tab of the Files pane (the ref was declared but never pointed at it).
	const openChangedFileRef = useRef<(path: string) => void>(() => undefined)
	openChangedFileRef.current = openOutputBeside
	// biome-ignore lint/correctness/useExhaustiveDependencies: only a change to the outputs or a turn starting or ending decides.
	useEffect(() => {
		if (!sessionId || historyPending) return
		const seen = outputsSeen.current.get(sessionId) ?? new Map<string, number>()
		outputsSeen.current.set(sessionId, seen)
		const news = thread.running && autoOpenRef.current ? outputToOpen(outputs, seen) : undefined
		for (const file of outputs) seen.set(file.path, file.version)
		if (!news) return
		if (opensInBrowser(news.kind)) {
			openFileInBrowser(news.path)
		} else openChangedFileRef.current(news.path)
	}, [sessionId, outputs, thread.running, historyPending, openFileInBrowser])
	/** Opens a pane (the panes are showing from here on) where the layout puts it. */
	const openPane = useCallback(
		(kind: GridKind) => {
			setJobsOpen(true)
			const height = paneRoot.current?.clientHeight ?? window.innerHeight
			updatePaneLayout((value) => placePane(value, kind, height))
		},
		[updatePaneLayout],
	)
	openPaneRef.current = openPane
	const [referenceJump, setReferenceJump] = useState<ReferenceJump & { owner?: string }>()
	const referenceJumpSequence = useRef(0)
	/** Opens one file in the Files pane, as a tab. */
	const openProjectFile = useCallback(
		(path: string, line?: number, reference?: LineReference) => {
			guardFile(
				projectIdForEdits,
				reference || path !== activePath ? activePath : undefined,
				() => {
					setReferenceJump(
						reference
							? { reference, owner: sessionId, sequence: ++referenceJumpSequence.current }
							: undefined,
					)
					updatePanelTabs((state) => openFileTab(state, path, line))
					openPane('files')
				},
			)
		},
		[updatePanelTabs, openPane, guardFile, projectIdForEdits, activePath, sessionId],
	)
	// Opens the Session pane: its list holds what the work in this conversation is doing.
	const openSessionPane = useCallback(() => setSessionPanelOpen(true), [setSessionPanelOpen])
	/** Opens the Background tasks pane, at one task or at its Finished section. */
	const openBackgroundWork = useCallback(
		(target?: { id?: string; finished?: boolean }) => {
			openPane('tasks')
			if (target) setTasksFocus((value) => ({ ...target, nonce: (value?.nonce ?? 0) + 1 }))
		},
		[openPane],
	)
	const editors = useEditors(api, filesEnabled)
	const linkCache = useMemo(
		() =>
			createLinkCache((id, refs) =>
				api.resolveProjectLinks ? api.resolveProjectLinks(id, refs) : Promise.resolve([]),
			),
		[api],
	)
	// Keyed on the id: any other change to the project must not make every reply look its links up again.
	const filesProjectId = project?.id
	const projectFiles = useMemo(
		() =>
			filesEnabled && filesProjectId && api.resolveProjectLinks
				? {
						resolve: (refs: readonly string[]) => linkCache.resolve(filesProjectId, refs),
						open: openProjectFile,
						openInBrowser: canOpenFileInBrowser ? openFileInBrowser : undefined,
					}
				: null,
		[
			filesEnabled,
			filesProjectId,
			api,
			linkCache,
			openProjectFile,
			canOpenFileInBrowser,
			openFileInBrowser,
		],
	)
	// The working tree is read through the host, for a trusted, ready project the person opened.
	const workingTree = useMemo(
		() =>
			filesEnabled && filesProjectId && api.projectChanges && api.projectDiff
				? {
						projectId: filesProjectId,
						changes: () => api.projectChanges?.(filesProjectId) ?? Promise.resolve(null),
						diff: (path: string) =>
							api.projectDiff?.(filesProjectId, path) ?? Promise.reject(new Error('Unavailable.')),
						compare: api.projectCompare
							? (request: ProjectCompareRequest) =>
									(api.projectCompare?.(filesProjectId, request) ?? Promise.resolve(null)).then(
										unlessSlow,
									)
							: undefined,
					}
				: undefined,
		[filesEnabled, filesProjectId, api],
	)
	useLayoutEffect(() => {
		const pending = pendingPresentationScroll.current
		if (
			!pending ||
			pending.sessionId !== sessionId ||
			pending.generation !== navigation.current ||
			historyPending ||
			(historyDisplay?.sessionId === sessionId && historyDisplay.saved) ||
			workDisclosureView.sessionId !== sessionId
		)
			return
		let second: number | undefined
		const apply = (complete: boolean) => {
			if (
				pendingPresentationScroll.current !== pending ||
				pending.generation !== navigation.current ||
				activeSession.current !== pending.sessionId
			)
				return
			const node = transcript.current
			if (!node) return
			node.scrollTop = pending.scrollTop
			follow.current = pending.follow
			if (complete) pendingPresentationScroll.current = null
		}
		// The transcript can mount a few frames after its history is ready (the page behind it is
		// still settling); wait for it, up to a second's worth of frames, instead of giving up.
		let first = 0
		const attempt = (left: number) => {
			first = requestAnimationFrame(() => {
				if (!transcript.current && left > 0) return attempt(left - 1)
				apply(false)
				second = requestAnimationFrame(() => apply(true))
			})
		}
		attempt(60)
		return () => {
			cancelAnimationFrame(first)
			if (second !== undefined) cancelAnimationFrame(second)
		}
	}, [
		sessionId,
		historyPending,
		historyDisplay?.sessionId,
		historyDisplay?.saved,
		workDisclosureView,
	])
	useLayoutEffect(() => {
		const node = transcript.current
		if (!node || !sessionId) return
		const retire = () => {
			const pending = pendingPresentationScroll.current
			if (pending?.sessionId === sessionId && activeSession.current === sessionId)
				pendingPresentationScroll.current = null
		}
		const onKey = (event: KeyboardEvent) => {
			if (
				!event.defaultPrevented &&
				!event.altKey &&
				!event.ctrlKey &&
				!event.metaKey &&
				['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)
			)
				retire()
		}
		// A reader action on visible retained history supersedes its old saved offset.
		// Scroll events alone also come from layout and programmatic restoration.
		node.addEventListener('wheel', retire, { passive: true })
		node.addEventListener('touchmove', retire, { passive: true })
		node.addEventListener('keydown', onKey)
		return () => {
			node.removeEventListener('wheel', retire)
			node.removeEventListener('touchmove', retire)
			node.removeEventListener('keydown', onKey)
		}
	}, [sessionId])
	useEffect(() => {
		if (
			!focused ||
			communicationOwner?.palId !== pal?.id ||
			communicationOwner?.sessionId !== sessionId
		)
			setCommunicationOwner(undefined)
	}, [focused, pal?.id, sessionId, communicationOwner])
	useEffect(() => {
		if (!pendingPalInbox || !focused || loading || !pal || pal.id !== pendingPalInbox || !sessionId)
			return
		setPendingPalInbox(undefined)
		communicationTrigger.current = null
		setCommunicationOwner({ palId: pal.id, sessionId, tab: 'inbox' })
	}, [pendingPalInbox, focused, loading, pal, sessionId])
	useEffect(() => {
		if (project?.id && !project?.palId) previousNormalProject.current = project.id
	}, [project?.id, project?.palId])
	// Promoting a new Pal conversation keeps its open views. Explicit session
	// navigation already closes them in openConversation; owner changes do here.
	const routeKey = JSON.stringify([projectId, railSection, palsPage])
	const previousRoute = useRef(routeKey)
	useEffect(() => {
		if (previousRoute.current !== routeKey) {
			previousRoute.current = routeKey
			if (railSection !== null || palsPage || palScreen?.palId !== project?.palId)
				setPalScreen(undefined)
		}
	}, [routeKey, railSection, palsPage, palScreen?.palId, project?.palId])
	useEffect(() => {
		if (!api.humanComputer) return
		let current = true
		void api.humanComputer().then(
			(value) => {
				if (current) setHumanComputer(value)
			},
			(failure) => {
				if (current) showError(failure, 'check this computer')
			},
		)
		return () => {
			current = false
		}
	}, [api, showError])
	const visibleJobs = jobsSessionId === sessionId ? jobs : []
	const changes = Object.values(thread.tools).filter(
		(tool) => tool.status === 'completed' && tool.view.kind === 'diff',
	).length
	// Line totals compare whole files, so they are read only while someone is looking.
	// Also read for the top bar's changes button, so it follows the count of finished edits (a
	// finished edit is never revised) and not every streamed update.
	// biome-ignore lint/correctness/useExhaustiveDependencies: `changes` stands for the finished edits in thread.tools.
	const totals = useMemo<ChangeTotals>(() => {
		if (changes === 0) return { added: 0, removed: 0, files: 0, cut: false }
		const receipts = []
		for (const tool of Object.values(thread.tools)) {
			const receipt = tool.status === 'completed' ? receiptOf(tool) : undefined
			if (receipt) receipts.push(receipt)
		}
		return changeTotals(receipts)
	}, [sessionId, changes])
	const sources = useMemo(
		() => (sessionPanelOpen && !palConversation ? conversationSources(thread.messages) : []),
		[sessionPanelOpen, palConversation, thread.messages],
	)
	const providerReady = providerOwner === providerKey
	const activeProviders: ProviderView = providerReady
		? providers
		: { available: [], selected: null }
	const harnessView = harnessState?.owner === providerKey ? harnessState.view : undefined
	const permissionEngine = pal
		? 'namzu'
		: (harnessView?.selected ?? conversation?.harness ?? 'namzu')
	const externalHarness = permissionEngine !== 'namzu'
	const sessionWork = externalHarness
		? ({ state: 'unavailable' } as const)
		: freshBackgroundWorkStatus(backgroundWork[sessionId])
	const needsAttention = sessionWork.state === 'known' && sessionWork.needsAttention
	const pullRequest = usePullRequest(api, !pal && !externalHarness ? project?.id : undefined, {
		enabled: Boolean(project?.trusted) && project?.status === 'ready',
		running: thread.running,
	})
	const contextPanelSource: ContextPanelSource | undefined =
		palConversation || !sessionId || !api.contextUsage
			? undefined
			: {
					ask: (detail) => api.contextUsage?.(sessionId, detail) ?? Promise.resolve(null),
					compacting: thread.compaction?.state === 'running',
				}
	const detailsWork: SessionWork = externalHarness
		? { state: 'unavailable' }
		: jobsSessionId === sessionId && !jobsLoading && !jobsError
			? {
					state: 'known',
					running: visibleJobs.filter((job) => job.status === 'running').length,
					finished: visibleJobs.filter((job) => job.status !== 'running').length,
					needsAttention,
				}
			: sessionWork.state === 'known'
				? { state: 'known', running: sessionWork.runningCount, needsAttention }
				: jobsSessionId === sessionId && jobsError
					? { state: 'unavailable' }
					: { state: 'checking' }
	const gitProjectId =
		project && !palConversation && !project.isChat && project.trusted && project.status === 'ready'
			? project.id
			: undefined
	const openedAgent =
		agentPane?.owner === sessionId && agentEngine === sessionId ? agentPane : undefined
	// The session panel reads the project's tool servers only while it is open.
	const sessionPanelActive = sessionPanelOpen && !palConversation && Boolean(sessionId)
	const mcp = useMcpServers(api, sessionPanelActive ? gitProjectId : undefined)
	const sessionServers: SessionServers =
		!project || project.isChat || externalHarness || !api.mcpServers
			? { state: 'hidden' }
			: !project.trusted
				? { state: 'untrusted' }
				: mcp.view
					? { state: 'known', view: mcp.view }
					: mcp.error
						? { state: 'hidden' }
						: { state: 'checking' }
	const jobsRunning = visibleJobs.some((job) => job.status === 'running')
	const tasksPaneOpen = detailsOpen && hasPane(paneLayout, 'tasks') && Boolean(sessionId)
	const taskChoices = useTaskChoices(sessionId, visibleJobs)
	// Cleared finished tasks stay out of the short list too, so it agrees with the pane.
	const panelJobs = useMemo(
		() => [...taskChoices.sections.running, ...taskChoices.sections.finished],
		[taskChoices.sections],
	)
	const backgroundJobs = useMemo(
		() => ({ known: jobsSessionId === sessionId && !jobsLoading && !jobsError, jobs: visibleJobs }),
		[jobsSessionId, sessionId, jobsLoading, jobsError, visibleJobs],
	)
	// The jobs are read while something shows them (the Session panel, the tasks pane), while this
	// conversation has started a background command, and while the engine says one runs.
	const hasBackgroundCommand = useMemo(
		() =>
			Object.values(thread.tools).some(
				(tool) => tool.facts?.kind === 'command' && tool.facts.background === true,
			),
		[thread.tools],
	)
	const jobsWanted =
		sessionPanelOpen ||
		tasksPaneOpen ||
		hasBackgroundCommand ||
		(sessionWork.state === 'known' && sessionWork.runningCount > 0)
	const clock = useClock((sessionPanelActive || tasksPaneOpen) && jobsRunning)
	const sessionPanelSummary = sessionPanelActive
		? sessionSummary({
				...(project
					? {
							project: {
								name: project.name,
								path: project.path,
								trusted: project.trusted,
								...(project.isChat ? { kind: 'chat' as const } : {}),
							},
						}
					: {}),
				git: git && git.projectId === gitProjectId ? git.value : null,
				usage: thread.usage,
				servers: sessionServers,
				totals,
				work: detailsWork,
			})
		: undefined
	// The vendor is asked when the usage popover opens, and at most once a minute.
	const limitsRefresher = useMemo(
		() =>
			api.refreshLimits && projectId
				? createLimitsRefresher({
						request: () => api.refreshLimits?.(projectId) ?? Promise.resolve(null),
						now: Date.now,
					})
				: undefined,
		[api, projectId],
	)
	// What Settings, Usage lists. A Pal conversation has no indicator but the account's numbers still exist.
	const usageSettings = useMemo<UsageLimitsControl>(
		() => ({
			view: limitsView,
			currentProvider: activeProviders.selected?.id,
			budgets,
			onBudget: (provider, usd) =>
				setBudgets((all) => {
					const next = { ...all }
					if (usd === undefined) delete next[provider]
					else next[provider] = usd
					writeBudgets(viewState, next)
					return next
				}),
			onOpen: () =>
				void limitsRefresher?.refresh()?.then(
					(view) => {
						if (view) setLimitsView(view)
					},
					() => {},
				),
			now: Date.now,
		}),
		[limitsView, activeProviders.selected?.id, budgets, limitsRefresher, setLimitsView],
	)
	const usageLimits = useMemo<UsageLimitsControl | undefined>(
		() =>
			palConversation
				? undefined
				: {
						...usageSettings,
						onSeeAll: () => openSettingsRef.current('usage'),
						onDetails: () => setSessionPanelOpen(true),
					},
		[palConversation, usageSettings, setSessionPanelOpen],
	)
	const commitPaths = useMemo(() => {
		if (!sessionPanelActive) return []
		const receipts = []
		for (const tool of Object.values(thread.tools)) {
			const receipt = tool.status === 'completed' ? receiptOf(tool) : undefined
			if (receipt) receipts.push(receipt)
		}
		return changedPaths(receipts)
	}, [sessionPanelActive, thread.tools])
	const commitState = commitButtonState({
		hasChanges: commitPaths.length > 0,
		trusted: Boolean(project?.trusted),
		repository: Boolean(git && git.projectId === gitProjectId && git.value),
		running: thread.running,
	})
	const turnRunning = thread.running
	const readyToRestore = !frozen && project?.status === 'ready'
	useEffect(() => {
		if (!sessionId || !readyToRestore) return
		let current = true
		void api
			.turnRestoreSupport?.(sessionId)
			.then((support) => {
				if (current) setRestoreSupport({ owner: sessionId, ...support })
			})
			.catch(() => {
				if (current) setRestoreSupport(undefined)
			})
		return () => {
			current = false
		}
	}, [api, readyToRestore, sessionId])
	const canRedo = readyToRestore && restoreSupport?.owner === sessionId && restoreSupport.redo
	const canRewind =
		readyToRestore && restoreSupport?.owner === sessionId && restoreSupport.rewind && api.rewindCode
	const undoKept = useUndoKept(api.undoPreview, sessionId, thread.undo)
	// A settled turn may have written files; the open file and the tree read the disk again.
	const [{ tree: filesRefresh, preview: previewRefresh }, setFilesRefresh] = useState({
		tree: 0,
		preview: 0,
	})
	// What a change in the working tree shows beside the file in the Files pane: U for a file git has not
	// seen yet, M for one it has. Read when that pane is open, and again after each turn settles.
	const [fileMarks, setFileMarks] = useState<{ projectId: string; marks: Map<string, FileMark> }>()
	const filesPaneOpen = detailsOpen && hasPane(paneLayout, 'files')
	const changesPaneOpen = detailsOpen && hasPane(paneLayout, 'changes')
	const watchedProject =
		filesEnabled && (filesPaneOpen || changesPaneOpen) ? filesProjectId : undefined
	const [expandedFileTree, setExpandedFileTree] = useState<{
		sessionId: string
		folders: readonly string[]
	}>()
	const setExpandedFileFolders = useCallback(
		(folders: readonly string[]) => setExpandedFileTree({ sessionId, folders }),
		[sessionId],
	)
	const watchFolders = useMemo(() => {
		const fileFolders = filesPaneOpen ? filesTabs.map(parentOf) : []
		const treeFolders =
			filesPaneOpen && expandedFileTree?.sessionId === sessionId ? expandedFileTree.folders : []
		return [...new Set([...fileFolders, ...treeFolders])]
	}, [filesPaneOpen, filesTabs, expandedFileTree, sessionId])
	useLayoutEffect(() => {
		if (!watchedProject) return
		return api.onEvent((event) => {
			if (event.kind !== 'project-files-changed') return
			setFilesRefresh((value) =>
				refreshChangedFiles(
					value,
					watchedProject,
					activePath,
					event,
					/Win/.test(navigator.platform),
				),
			)
		})
	}, [api, watchedProject, activePath])
	useEffect(() => {
		void api.watchProjectFiles?.(watchedProject, watchFolders).catch(() => {})
	}, [api, watchedProject, watchFolders])
	useEffect(
		() => () => {
			void api.watchProjectFiles?.().catch(() => {})
		},
		[api],
	)
	// biome-ignore lint/correctness/useExhaustiveDependencies: a settled turn (filesRefresh) reads the tree again.
	useEffect(() => {
		if (!filesPaneOpen || !workingTree) return
		let current = true
		void workingTree
			.changes()
			.then((view) => {
				if (!current || !view) return
				const marks = new Map<string, FileMark>()
				for (const file of view.files) {
					if (file.status === 'deleted') continue
					marks.set(file.path, file.status === 'untracked' || file.status === 'added' ? 'U' : 'M')
				}
				setFileMarks({ projectId: workingTree.projectId, marks })
			})
			.catch(() => current && setFileMarks(undefined))
		return () => {
			current = false
		}
	}, [filesPaneOpen, workingTree, filesRefresh])
	const wasRunning = useRef(false)
	useEffect(() => {
		if (wasRunning.current && !turnRunning) setFilesRefresh(refreshAllFiles)
		wasRunning.current = turnRunning
	}, [turnRunning])
	// Read when the popover opens, and again if a turn ends while it is open. The host caches briefly.
	useEffect(() => {
		void turnRunning
		if (!sessionPanelOpen || !gitProjectId || !api.projectGit) return
		let current = true
		void api.projectGit(gitProjectId).then(
			(value) => {
				if (current) setGit({ projectId: gitProjectId, value })
			},
			() => {
				if (current) setGit({ projectId: gitProjectId, value: null })
			},
		)
		return () => {
			current = false
		}
	}, [sessionPanelOpen, gitProjectId, turnRunning, api])
	const normalTabs = group.tabs.map(
		(id): ConversationView =>
			conversations.find((item) => item.id === id) ??
			// A folder that is gone lists nothing, but the saved view of the tab still has its real title.
			savedViews.find((item) => item.id === id) ?? {
				id,
				projectId: '',
				title: 'Conversation',
				updatedAt: '',
			},
	)
	const composerHistory = useMemo(() => historyEntries(thread.messages), [thread.messages])
	const draftOwner = sessionId || `project:${projectId}:workspace:${windowId}:${group.id}`
	const draft = drafts[draftOwner] ?? ''
	const [lineSelection, setLineSelection] = useState<{ id: string; reference: LineReference }>()
	const selectLine = useCallback((id: string, reference?: LineReference) => {
		setLineSelection((current) =>
			reference ? { id, reference } : current?.id === id ? undefined : current,
		)
	}, [])
	const openReference = (reference: LineReference) => {
		if (reference.side) {
			setReferenceJump({ reference, owner: sessionId, sequence: ++referenceJumpSequence.current })
			openPane('changes')
		} else openProjectFile(reference.path, reference.start, reference)
	}
	// Main answers a draft only for a project it has registered. A project the window is told about
	// before main has reached it (the start opens them one at a time) is still `connecting`, and the
	// pane shows the connecting stage instead of a composer: the draft is read once it has connected,
	// so a read that cannot succeed yet is never made, and never shown as a failure.
	const draftReadable = Boolean(project) && project?.status !== 'connecting' && !project?.missing
	const attached = useAttachments(
		draftOwner,
		draftReadable && !historyPending,
		(failure) => showError(failure, 'attach the file'),
		api,
	)
	// Counts the times this project's connection came back after it was down, so a read that failed
	// once is asked once more then (and not on a timer).
	const [reconnects, setReconnects] = useState(0)
	const lastStatus = useRef(project?.status)
	useEffect(() => {
		const before = lastStatus.current
		lastStatus.current = project?.status
		if (before && before !== 'ready' && project?.status === 'ready') setReconnects((n) => n + 1)
	}, [project?.status])
	const savedSettings = useDraftSettings(
		draftOwner,
		draftReadable && !historyPending,
		(failure) => showError(failure, 'save your message settings'),
		api,
		reconnects,
	)
	const savedOptions = resolveComposerSendOptions(savedSettings.value.options, pal?.id)
	// A saved Full access or Auto the engine's settings have since closed shows and sends the
	// conversation's starting mode instead; the effect below saves it so the note is said once.
	const closedMode = closedModeFallback(
		permissionEngine,
		savedOptions.permissionMode ?? 'prompt',
		project?.permissionModes,
		resolveComposerSendOptions(undefined, pal?.id).permissionMode ?? 'prompt',
	)
	const settings = closedMode ? { ...savedOptions, permissionMode: closedMode.mode } : savedOptions
	const [closedModeNote, setClosedModeNote] = useState<{ owner: string; text: string } | null>(null)
	const closedModeText = closedMode?.note
	const closedModeReady = !savedSettings.loading && !savedSettings.error
	// biome-ignore lint/correctness/useExhaustiveDependencies: only a closed mode may save
	useEffect(() => {
		if (!closedModeText || !closedModeReady) return
		setClosedModeNote({ owner: draftOwner, text: closedModeText })
		void act(() => savedSettings.save(draftOwner, keepAuto({ choice, options: { ...settings } })))
	}, [closedModeText, closedModeReady, draftOwner])
	const choice = resolveComposerModelChoice({
		providers: activeProviders,
		draftChoice: savedSettings.value.choice,
		palModel: pal?.model,
		sessionId,
		palConversation: Boolean(pal),
	})
	const composerModel =
		choice.provider && choice.model ? { provider: choice.provider, model: choice.model } : undefined
	const autoRouting = resolveAutoRouting({
		providers: activeProviders,
		saved: savedSettings.value.autoRouting,
		palConversation: Boolean(pal),
		engine: permissionEngine,
	})
	/** The settings to save with a change: the person's Auto choice rides along unless it is being set. */
	const keepAuto = (value: DraftSettings): DraftSettings => ({
		...(savedSettings.value.autoRouting !== undefined
			? { autoRouting: savedSettings.value.autoRouting }
			: {}),
		...(savedSettings.value.modelPending ? { modelPending: true as const } : {}),
		...value,
	})
	/** Applies the conversation's model the way a send does: Auto when it is on, else the picked model. */
	const applyRoute = (
		target: string,
		route: { provider: string; model: string },
		auto: boolean,
	): Promise<void> =>
		auto && api.selectAuto
			? api.selectAuto(target)
			: api.selectProvider(target, route.provider, route.model)
	const choiceUnchosen =
		!pal &&
		isUnchosen({
			providers: activeProviders,
			draftChoice: savedSettings.value.choice,
			started: thread.messages.length > 0 || thread.running,
		})
	const modelId =
		choice.model ||
		activeProviders.available.find((provider) => provider.id === choice.provider)?.defaultModel ||
		''
	const modelSettingsKey = JSON.stringify([projectId, sessionId, choice.provider, modelId])
	const modelSettingsBusy =
		harnessBusy ||
		loading ||
		restoringTabs ||
		savedSettings.loading ||
		Boolean(sending[draftOwner]) ||
		thread.running
	const modelSettingsRetry = useRef(new ReconnectRetry())
	const resumeJobs = useRef<(() => void) | undefined>(undefined)
	useEffect(() => {
		if (reconnects > 0) {
			modelSettingsRetry.current.reconnected()
			resumeJobs.current?.()
		}
	}, [reconnects])
	const capabilities = modelSettings?.key === modelSettingsKey ? modelSettings.value : null
	const warmSession = warmSessions.current.read(sessionId, projectId)
	if (warmSession) {
		if (providerReady) warmSession.providers = providers
		if (harnessView) warmSession.harness = harnessView
		if (capabilities) warmSession.modelSettings.set(modelSettingsKey, capabilities)
	}
	const pluginsKey = modelSettingsKey
	// "Desktop | CLI": the CLI side opens the chosen engine's own command line in a terminal tab.
	const [surfacePref, setSurfacePref] = useState<EngineSurface>(() => {
		try {
			return viewState.getItem('namzu.surface') === 'cli' ? 'cli' : 'desktop'
		} catch {
			return 'desktop'
		}
	})
	const surfaceEngine = permissionEngine ?? harnessView?.selected ?? 'namzu'
	const surfaceReason = !terminalReady
		? 'Open a trusted project to run this in a terminal.'
		: thread.messages.length > 0 || thread.running
			? 'Start a new conversation to open this engine’s command line.'
			: undefined
	const cliSurface = surfacePref === 'cli' && !surfaceReason && !pal
	const surfaceControl: EngineSurfaceControl | undefined =
		terminalReady && !pal
			? {
					value: cliSurface ? 'cli' : 'desktop',
					onChange: (value) => {
						setSurfacePref(value)
						try {
							viewState.setItem('namzu.surface', value)
						} catch {
							/* The choice lasts for this window. */
						}
					},
					disabled: Boolean(surfaceReason),
					reason: surfaceReason,
				}
			: undefined
	// A tab that opens beside or below the pane, or in a window of its own, joins this pane first,
	// then leaves as a move; the tab that was in front stays in front where it was.
	// The tab in front now: a terminal when one is, else the pane's active conversation.
	const frontTabNow = () =>
		(!startAtHome && terminalGroup?.activeId) || context.current.group.activeTabId
	const placeNewTab = async (tabId: string, place: NewTabPlacement | undefined, before: string) => {
		if (!place) return
		const groupId = context.current.group.id
		if (before && before !== tabId) await onAction({ kind: 'activate', groupId, tabId: before })
		if (place === 'window') onDetach(groupId, tabId)
		else onSplit(groupId, tabId, place)
	}
	const openShellTerminal = async (place?: NewTabPlacement) => {
		if (context.current.frozen || !project || !terminalReady || !window.namzu.openTerminal) return
		const before = frontTabNow()
		const opened = await window.namzu.openTerminal(shellTerminalRequest(project.id, group.id))
		await placeNewTab(opened.terminal.id, place, before)
	}
	const openConversationAt = async (place: NewTabPlacement) => {
		if (context.current.frozen) return
		let destination = normalConversationProject(projects, projectId, previousNormalProject.current)
		if (!destination) {
			if (!api.openChat) throw new Error('Restart the desktop app to open a normal conversation.')
			destination = await api.openChat()
			updateProject(destination)
		}
		if (destination.palId) throw new Error('A normal conversation cannot use a Pal workspace.')
		if (!destination.trusted || destination.status !== 'ready')
			throw new Error('Trust this project to start a conversation.')
		previousNormalProject.current = destination.id
		const before = frontTabNow()
		const view = await api.newConversation(destination.id)
		upsertConversation(view)
		await onAction({ kind: 'open', tabId: view.id, groupId: context.current.group.id })
		await placeNewTab(view.id, place, before)
	}
	const newTabMenuAction = (id: NewTabActionId) => {
		const place = (value: string): NewTabPlacement =>
			value === 'right' ? 'right' : value === 'below' ? 'bottom' : 'window'
		if (id === 'conversation') return void act(newConversation)
		if (id === 'terminal') return void act(() => openShellTerminal())
		if (id === 'window') return void act(() => openConversationAt('window'))
		const [kind, where] = id.split('-') as ['conversation' | 'terminal', string]
		return void act(() =>
			kind === 'terminal' ? openShellTerminal(place(where)) : openConversationAt(place(where)),
		)
	}
	const openShellRef = useRef(openShellTerminal)
	openShellRef.current = openShellTerminal
	// A terminal for the Terminal pane. It joins the group behind the tab in front, so the
	// conversation stays in front and the pane shows the shell.
	const openTerminalInPane = async () => {
		if (context.current.frozen || !project || !terminalReady || !window.namzu.openTerminal) return
		// The host adds the shell behind the tab in front in one change, so the conversation never
		// loses the front and a shell opened right after cannot be overtaken by a late "put it back".
		const opened = await window.namzu.openTerminal(
			shellTerminalRequest(project.id, group.id, { background: true }),
		)
		setTerminalShown(opened.terminal.id)
	}
	const terminalStarting = useRef(false)
	/** A pane button: opens its pane, or closes it when it is open. */
	const togglePaneKind = (kind: PaneKind) => {
		if (kind === 'session') {
			setSessionPanelOpen(!paneLayout.sessionWanted)
			return
		}
		// A window too narrow for columns draws one pane over the conversation. A button for a pane
		// that is open but behind the one in front brings it forward; only the front one closes.
		const host = paneRoot.current
		const overlayed = host?.dataset.paneMode === 'overlay'
		if (overlayed && hasPane(paneLayout, kind) && host?.dataset.paneFront !== kind) {
			setOverlayPane(kind)
			return
		}
		if (detailsOpen && hasPane(paneLayout, kind)) {
			const close = () => {
				updatePaneLayout((value) => closePane(value, kind))
				focusPaneButton(kind)
			}
			if (kind === 'files') guardFile(projectIdForEdits, activePath, close)
			else close()
			return
		}
		openPane(kind)
		if (overlayed) setOverlayPane(kind)
		// The pane only hides: a live terminal of this project is shown again, and a fresh one starts
		// only when there is none (an ended one stays for its Restart).
		if (kind === 'terminal' && terminalReady) {
			const choice = chooseTerminalForPane(stripTerminals, project?.id, terminalShown)
			if ('reuse' in choice) setTerminalShown(choice.reuse)
			else if (!terminalStarting.current) {
				// A press before the first shell is listed must not start a second one.
				terminalStarting.current = true
				void act(() => openTerminalInPane()).finally(() => {
					terminalStarting.current = false
				})
			}
		}
	}
	const togglePaneRef = useRef(togglePaneKind)
	togglePaneRef.current = togglePaneKind
	const headerActionsVisibleRef = useRef(false)
	const openEngineTerminal = async () => {
		if (context.current.frozen || !project || !terminalReady || !window.namzu.openTerminal) return
		const engine = surfaceEngine
		const request = engineTerminalRequest({
			engine,
			projectId: project.id,
			groupId: group.id,
			provider: choice.provider,
			model: choice.model || undefined,
			modelIsDefault: choice.preset === 'default',
			effort: effortToSend(capabilities, settings.effort),
			permissionMode: settings.permissionMode,
			draft,
		})
		const result = await window.namzu.openTerminal(request)
		if (request.kind === 'engine' && request.prompt && !result.omitted.includes(PROMPT_NOT_PASSED))
			changeDraft(draftOwner, '')
		if (result.omitted.length > 0) {
			const kept = result.omitted.includes(PROMPT_NOT_PASSED)
				? ' Windows Command Prompt would read part of the message as a command, so it stays in the composer.'
				: ''
			notify(
				`${TERMINAL_ENGINE_LABELS[engine]} started without ${result.omitted.join(' and ')}.${kept}`,
				{ tone: 'warning' },
			)
		}
	}
	// A quiet notice when an engine's terminal ends badly; one that ended before this window knew of it stays quiet.
	const terminalStatuses = useRef(new Map<string, string>())
	useEffect(() => {
		const known = terminalStatuses.current
		for (const tab of terminalGroup?.tabs ?? []) {
			const previous = known.get(tab.id)
			known.set(tab.id, tab.status)
			if (
				previous === 'running' &&
				tab.status === 'exited' &&
				tab.kind === 'engine' &&
				tab.exitCode !== undefined &&
				tab.exitCode !== 0 &&
				terminalGroup?.order.includes(tab.id)
			)
				notify(`${tab.title} closed with an error.`, { tone: 'warning' })
		}
	}, [terminalGroup?.tabs, terminalGroup?.order])
	const pluginOwner = useRef({ key: pluginsKey, generation: 0 })
	if (pluginOwner.current.key !== pluginsKey) {
		pluginOwner.current.key = pluginsKey
		pluginOwner.current.generation++
	}
	const loadPlugins = useCallback(async () => {
		const targetProject = projectId
		const targetSession = sessionId
		const key = pluginsKey
		setPluginStates((all) => ({
			...all,
			[key]: { ...all[key], loading: true },
		}))
		try {
			const value = await api.plugins(targetProject, targetSession || undefined)
			setPluginStates((all) => ({ ...all, [key]: { loading: false, value } }))
		} catch {
			setPluginStates((all) => ({
				...all,
				[key]: {
					loading: false,
					value: {
						plugins: [],
						live: false,
						canChange: false,
						notice: 'Plugins could not be loaded. Try again.',
					},
				},
			}))
		}
	}, [projectId, sessionId, pluginsKey, api])
	const setPluginEnabled = async (
		plugin: ComposerPluginInventory['plugins'][number],
		enabled: boolean,
	) => {
		if (!sessionId) throw new Error('Send a message before changing conversation plugins.')
		const key = pluginsKey
		const value = await api.setPluginEnabled(sessionId, plugin.name, enabled)
		setPluginStates((all) => ({ ...all, [key]: { loading: false, value } }))
	}
	useEffect(() => {
		if (!projectId || !providerReady || !choice.provider || !modelId || modelSettingsBusy) return
		const remembered = warmSessions.current
			.read(sessionId, projectId)
			?.modelSettings.get(modelSettingsKey)
		if (remembered) {
			if (modelSettings?.key !== modelSettingsKey || modelSettings.value !== remembered)
				setModelSettings({ key: modelSettingsKey, value: remembered })
			return
		}
		if (modelSettings?.key === modelSettingsKey) return
		let current = true
		void api
			.modelSettings(projectId, choice.provider, modelId, sessionId || undefined)
			.then((value) => {
				modelSettingsRetry.current.succeeded(modelSettingsKey)
				if (current) setModelSettings({ key: modelSettingsKey, value })
			})
			.catch((failure) => {
				// Once more when the connection comes back; the sentence names what is wrong.
				modelSettingsRetry.current.failed(modelSettingsKey, () => setModelSettings(null))
				if (current)
					setModelSettings({
						key: modelSettingsKey,
						value: {
							notice: plainError(failure, 'load the model settings', 'modelSettings').text,
						},
					})
			})
		return () => {
			current = false
		}
	}, [
		projectId,
		sessionId,
		providerReady,
		choice.provider,
		modelId,
		modelSettingsKey,
		modelSettingsBusy,
		modelSettings,
		api,
	])
	// An effort carried over from another model is cleared once this model's levels are known and
	// it does not offer that level; the composer then falls back to the model's own default.
	const effortIsStale = staleEffort(capabilities, settings.effort)
	// biome-ignore lint/correctness/useExhaustiveDependencies: only a change in staleness may save
	useEffect(() => {
		if (!effortIsStale || modelSettingsBusy || !providerReady) return
		void act(() =>
			savedSettings.save(
				draftOwner,
				keepAuto({ choice, options: { ...settings, effort: undefined } }),
			),
		)
	}, [effortIsStale, modelSettingsBusy, providerReady, draftOwner])
	// A project stays where it is whatever its connection does; only a new one is added, at the end.
	const updateProject = useCallback(
		(item: ProjectView) => setProjects((items) => replaceProject(items, item)),
		[],
	)
	// A refreshed row replaces the old one in place; a copy that is new to this window leads.
	const upsertConversation = useCallback((view: ConversationView) => {
		if (removedConversations.current.has(view.id)) return
		setConversations((all) =>
			all.some((item) => item.id === view.id)
				? all.map((item) => (item.id === view.id ? view : item))
				: [view, ...all],
		)
	}, [])
	// An archived conversation is blocked from upserts and hidden from the sidebar until it is
	// restored; both records must forget it, or the restored row never comes back.
	const unblockRestoredConversation = useCallback((id: string) => {
		removedConversations.current.delete(id)
		setRemovedCatalogue((current) => {
			if (!current.conversations.has(id)) return current
			const conversations = new Set(current.conversations)
			conversations.delete(id)
			return { ...current, conversations }
		})
	}, [])
	const act = useCallback(
		async (action: () => Promise<unknown>) => {
			// A key pressed while a replaced tab is still closing is acted on once the pane has settled.
			if (replaceHold.current.held()) await replaceHold.current.settled()
			if (context.current.frozen) return
			harnessChoiceFailure.current = null
			setError('')
			const pending = Promise.resolve().then(action)
			operations.current.add(pending)
			try {
				await pending
			} catch (failure) {
				showError(failure, 'finish that')
			} finally {
				operations.current.delete(pending)
			}
		},
		[showError],
	)
	const restartProject = useCallback(
		(id: string) => {
			if (context.current.frozen) return
			void api.restartProject(id).catch((failure) => showError(failure, 'restart the engine'))
		},
		[api, showError],
	)
	const runJobAction = async <T,>(owner: string, generation: number, action: () => Promise<T>) => {
		const current = () =>
			mounted.current && activeSession.current === owner && navigation.current === generation
		if (context.current.frozen || !current()) return undefined
		const pending = Promise.resolve().then(action)
		operations.current.add(pending)
		try {
			const result = await pending
			return current() ? result : undefined
		} catch (failure) {
			if (current()) throw failure
			return undefined
		} finally {
			operations.current.delete(pending)
		}
	}
	const retryConversationSetup = async () => {
		if (!project || !project.trusted || project.status !== 'ready' || harnessBusy) return
		invalidateModelCatalogueDisplayCache(window.namzu, project.id)
		const owner = providerKey
		const epoch = ++providerGeneration.current
		const harnessEpoch = ++harnessGeneration.current
		warmSessions.current.read(sessionId, projectId)?.modelSettings.clear()
		setModelSettings(null)
		savedSettings.retry()
		await Promise.all([
			api.providers(project.id, sessionId || undefined).then((available) => {
				if (providerReadOwner.current !== owner || providerGeneration.current !== epoch) return
				setProviders(available)
				setProviderOwner(owner)
			}),
			!pal && api.harnesses
				? api.harnesses(project.id, sessionId || undefined).then((view) => {
						if (providerReadOwner.current !== owner || harnessGeneration.current !== harnessEpoch)
							return
						setHarnessState({ owner, view })
					})
				: Promise.resolve(),
		])
	}
	const [palsRetry, setPalsRetry] = useState(0)
	useEffect(() => {
		let current = true
		void palsRetry
		setPalsLoading(true)
		setPalsLoadFailed(false)
		void api
			.pals()
			.then((items) => {
				if (current) setPals(items)
			})
			.catch((failure) => {
				if (!current) return
				setPalsError(errorText(failure, 'load your Pals'))
				setPalsLoadFailed(true)
			})
			.finally(() => {
				if (current) setPalsLoading(false)
			})
		return () => {
			current = false
		}
	}, [api, palsRetry])
	useEffect(() => {
		if (!api.backgroundWorkStatuses) return
		let current = true
		const versions = new Map(backgroundWorkVersions.current)
		void api.backgroundWorkStatuses().then(
			(statuses) => {
				if (!current) return
				setBackgroundWork((all) => {
					const next = { ...all }
					for (const [id, status] of Object.entries(statuses)) {
						if (
							!removedConversations.current.has(id) &&
							backgroundWorkVersions.current.get(id) === versions.get(id)
						)
							next[id] = status
					}
					return next
				})
			},
			() => {},
		)
		return () => {
			current = false
		}
	}, [api])
	// A conversation that is waiting on an event it has not got is read again from main, which holds
	// the whole row: the snapshot says which number it follows, the waiting events go on top of it.
	const reconciling = useRef(new Set<string>())
	// What a conversation's row looked like when it was last read without closing its gap, so the same
	// gap is not read again in a loop; a new event or a closed gap changes it.
	const reconcileMark = useRef(new Map<string, string>())
	const reconcileThread = useCallback(
		(id: string): boolean => {
			if (!api || reconciling.current.has(id) || removedConversations.current.has(id)) return false
			// A conversation being opened is read whole by the open itself.
			if (snapshotRead.current?.sessionId === id || openFlights.current.has(id)) return false
			const projectId = catalogueRows.current.conversations.find(
				(item) => item.id === id,
			)?.projectId
			if (!projectId) return false
			reconciling.current.add(id)
			void api
				.openConversation(projectId, id)
				.then((history) => {
					const snapshot = history.thread
					if (!snapshot) return
					setThreads((all) => {
						const current = all[id]
						if (!current) return all
						const fresh: ThreadState = {
							...emptyThread(),
							...snapshot,
							messages: history.messages,
							partial: history.partial,
							...(current.overflowUpTo !== undefined ? { overflowUpTo: current.overflowUpTo } : {}),
						}
						// Main's snapshot may not have reached the events kept waiting: they stay, none above the
						// snapshot's number is dropped, and the next event for the conversation reads again.
						const rebased = rebase(
							fresh.revision >= current.revision ? fresh : current,
							current.held,
						)
						return { ...all, [id]: rebased }
					})
				})
				.catch(() => {})
				.finally(() => {
					reconciling.current.delete(id)
					// The snapshot may lag the held events: read again, a few times, while the gap is open.
					gapRetryRef.current?.afterRead(id)
				})
			return true
		},
		[api],
	)
	const reconcileRef = useRef(reconcileThread)
	reconcileRef.current = reconcileThread
	const gapRetryRef = useRef<GapRetry | null>(null)
	if (!gapRetryRef.current) {
		gapRetryRef.current = createGapRetry({
			gapOpen: (id) => !removedConversations.current.has(id) && hasGap(threadsRef.current[id]),
			read: (id) => reconcileRef.current(id),
		})
	}
	useEffect(() => {
		const retry = gapRetryRef.current
		return () => {
			for (const id of Object.keys(threadsRef.current)) retry?.stop(id)
		}
	}, [])
	useEffect(() => {
		for (const [id, thread] of Object.entries(threads)) {
			if (!hasGap(thread)) {
				reconcileMark.current.delete(id)
				gapRetryRef.current?.stop(id)
				continue
			}
			const mark = `${thread.revision}:${thread.overflowUpTo ?? ''}:${thread.held?.map((item) => item.revision).join(',')}`
			if (reconcileMark.current.get(id) === mark) continue
			if (reconcileThread(id)) reconcileMark.current.set(id, mark)
		}
	}, [threads, reconcileThread])
	useEffect(() => {
		if (!api) {
			setError('Open Namzu using the desktop application.')
			return
		}
		return api.onEvent((event: DesktopEvent) => {
			if (event.kind === 'workspace' || event.kind === 'project-files-changed') return
			if (event.kind === 'pending-entry') {
				pullPendingRef.current()
				return
			}
			if (event.kind === 'background-work-status') {
				if (
					removedConversations.current.has(event.sessionId) ||
					removedProjects.current.has(event.projectId)
				)
					return
				backgroundWorkVersions.current.set(
					event.sessionId,
					(backgroundWorkVersions.current.get(event.sessionId) ?? 0) + 1,
				)
				setBackgroundWork((all) => ({
					...all,
					[event.sessionId]: event.status,
				}))
				return
			}
			if (event.kind === 'pal-deleted') {
				removedPals.current.add(event.palId)
				const ids = new Set(event.sessionIds)
				const projectIds = new Set(event.projectIds)
				for (const item of catalogueRows.current.projects)
					if (item.palId === event.palId) projectIds.add(item.id)
				for (const item of catalogueRows.current.conversations)
					if (item.palId === event.palId || projectIds.has(item.projectId)) ids.add(item.id)
				for (const id of projectIds) {
					removedProjects.current.add(id)
					warmSessions.current.invalidateProject(id)
					invalidateModelCatalogueDisplayCache(window.namzu, id)
				}
				for (const id of ids) {
					removedConversations.current.add(id)
					loadedHistory.current.delete(id)
					warmSessions.current.forget(id)
					createdSessions.current.delete(id)
					draftEditRevisions.current.delete(id)
					draftAdmissions.current.delete(id)
				}
				setRemovedCatalogue({
					pals: new Set(removedPals.current),
					projects: new Set(removedProjects.current),
					conversations: new Set(removedConversations.current),
				})
				setPals((all) => all.filter((item) => item.id !== event.palId))
				setProjects((all) => all.filter((item) => !projectIds.has(item.id)))
				setConversations((all) => all.filter((item) => !ids.has(item.id)))
				setThreads((all) => omitRecords(all, ids))
				setBackgroundWork((all) => omitRecords(all, ids))
				setDrafts((all) => omitRecords(all, ids))
				draftsRef.current = omitRecords(draftsRef.current, ids)
				setEditingPal((value) => (value?.id === event.palId ? undefined : value))
				setDeletingPal((value) => (value?.id === event.palId ? undefined : value))
				setCommunicationOwner((value) => (value?.palId === event.palId ? undefined : value))
				setPalScreen((value) => (value?.palId === event.palId ? undefined : value))
				setPalComputers((all) => omitRecords(all, new Set([event.palId])))
				setPalScreens((all) => omitRecords(all, new Set([event.palId])))
				if (ids.has(activeSession.current)) {
					navigation.current++
					snapshotRead.current = null
					invalidateComputerInput()
					setSessionId('')
					setProjectId('')
					setHistoryDisplay(null)
				}
				return
			}
			if (event.kind === 'settings' || event.kind === 'terminals') return
			if (event.kind === 'tab-command') {
				if (context.current.focused && !context.current.frozen)
					runTabChordRef.current({ kind: event.command })
				return
			}
			if (event.kind === 'show-conversation') {
				// Acted on by the effect below, which waits for the list and the window when it must.
				setNoticeConversation(event.sessionId)
				return
			}
			if (event.kind === 'open-settings') {
				if (context.current.focused && !context.current.frozen)
					openSettingsRef.current(event.section)
				return
			}
			if (event.kind === 'project-removed') {
				const ids = new Set(event.sessionIds)
				for (const item of catalogueRows.current.conversations)
					if (item.projectId === event.projectId) ids.add(item.id)
				removedProjects.current.add(event.projectId)
				warmSessions.current.invalidateProject(event.projectId)
				invalidateModelCatalogueDisplayCache(window.namzu, event.projectId)
				for (const id of ids) {
					removedConversations.current.add(id)
					loadedHistory.current.delete(id)
					warmSessions.current.forget(id)
					createdSessions.current.delete(id)
					draftEditRevisions.current.delete(id)
					draftAdmissions.current.delete(id)
				}
				setRemovedCatalogue({
					pals: new Set(removedPals.current),
					projects: new Set(removedProjects.current),
					conversations: new Set(removedConversations.current),
				})
				setProjects((all) => all.filter((item) => item.id !== event.projectId))
				setConversations((all) => all.filter((item) => !ids.has(item.id)))
				setThreads((all) => omitRecords(all, ids))
				setBackgroundWork((all) => omitRecords(all, ids))
				setDrafts((all) => omitRecords(all, ids))
				draftsRef.current = omitRecords(draftsRef.current, ids)
				setRemovingProject((value) => (value?.id === event.projectId ? undefined : value))
				if (ids.has(activeSession.current) || activeProjectId.current === event.projectId) {
					navigation.current++
					snapshotRead.current = null
					invalidateComputerInput()
					setSessionId('')
					setProjectId('')
					setHistoryDisplay(null)
				}
				return
			}
			if (event.kind === 'conversation-removed') {
				const id = event.sessionId
				if (!event.archived) {
					removeArchiveRow(id)
					setArchivedPreview((current) => (current?.view.id === id ? undefined : current))
				}
				const ids = new Set([id])
				removedConversations.current.add(id)
				setRemovedCatalogue({
					pals: new Set(removedPals.current),
					projects: new Set(removedProjects.current),
					conversations: new Set(removedConversations.current),
				})
				loadedHistory.current.delete(id)
				warmSessions.current.forget(id)
				createdSessions.current.delete(id)
				draftEditRevisions.current.delete(id)
				draftAdmissions.current.delete(id)
				setConversations((all) => all.filter((item) => item.id !== id))
				setThreads((all) => omitRecords(all, ids))
				setBackgroundWork((all) => omitRecords(all, ids))
				setDrafts((all) => omitRecords(all, ids))
				draftsRef.current = omitRecords(draftsRef.current, ids)
				setRemovingConversation((value) => (value?.id === id ? undefined : value))
				if (
					snapshotRead.current?.sessionId === id ||
					openFlights.current.get(id)?.generation === navigation.current
				)
					navigation.current++
				if (activeSession.current === id) {
					navigation.current++
					snapshotRead.current = null
					setSessionId('')
					setHistoryDisplay(null)
				}
				return
			}
			if (event.kind === 'conversation-updated') {
				// Rename and pin come from any window; tabs, sidebar and recents read this one list.
				upsertConversation(event.view)
				return
			}
			if (event.kind === 'project-request-timeout') {
				if (activeProjectId.current === event.projectId) {
					const id = event.projectId
					const notice = notify(`The engine for “${event.projectName}” did not answer.`, {
						tone: 'error',
						action: { label: 'Restart engine', onClick: () => restartProject(id) },
						onClose: () => engineTimeoutNotices.current.delete(id),
					})
					engineTimeoutNotices.current.set(id, notice)
				}
				return
			}
			if (event.kind === 'connection') {
				if (event.project.status === 'ready') {
					const notice = engineTimeoutNotices.current.get(event.project.id)
					if (notice) dismissNotice(notice)
					engineTimeoutNotices.current.delete(event.project.id)
				}
				// A message about a dropped connection ends with the drop: once Namzu is back it is stale.
				if (event.project.lost) lostProjects.current.add(event.project.id)
				else if (lostProjects.current.delete(event.project.id) && event.project.status === 'ready')
					setError('')
				// While the connection is down the conversation stays exactly as it is on screen; only
				// the way back (a ready project) forgets what was read and reads it again.
				if (event.project.lost) {
					updateProject(event.project)
					return
				}
				const ids = new Set(
					catalogueRows.current.conversations
						.filter((item) => item.projectId === event.project.id)
						.map((item) => item.id),
				)
				for (const id of ids)
					backgroundWorkVersions.current.set(id, (backgroundWorkVersions.current.get(id) ?? 0) + 1)
				setBackgroundWork((all) => omitRecords(all, ids))
				warmSessions.current.invalidateProject(event.project.id)
				invalidateModelCatalogueDisplayCache(window.namzu, event.project.id)
				if (event.project.palId) palCatalogueActivity.current.changed(event.project.palId)
				for (const [id, owner] of loadedHistory.current)
					if (owner.projectId === event.project.id) loadedHistory.current.delete(id)
				// Events sent while the connection was away are not coming back: the tabs on screen are
				// read again from main, so what they show is what main holds.
				for (const id of ids)
					if (context.current.group.tabs.includes(id) || activeSession.current === id)
						reconcileRef.current(id)
				if (
					providerReadOwner.current === JSON.stringify([event.project.id, activeSession.current])
				) {
					providerGeneration.current++
					harnessGeneration.current++
					hydratedSession.current = null
					activation.current = null
					setProviderOwner('')
					setHarnessState(undefined)
					setModelSettings(null)
				}
				updateProject(event.project)
				return
			}
			if (event.kind === 'model-catalogue-updated') {
				modelCatalogueDisplayCacheForApi(window.namzu).catalogueUpdated(
					event.engine,
					event.provider,
				)
				return
			}
			// The unread store listens for its own event; nothing here belongs to a conversation.
			if (event.kind === 'unread') return
			// Settings listens for this one itself.
			if (event.kind === 'config-file-changed') return
			// What the providers say about the account: held in memory for the popover and the ring.
			if (event.kind === 'limits') {
				setLimitsView(event.limits)
				return
			}
			// A marketplace or plugin step's phase belongs to the page that started it, not to a conversation.
			if (event.kind === 'op-progress') return
			// The Extensions page and the window mark listen for their own event.
			if (event.kind === 'extensions-state') return
			// A page of an extension speaks to its own host, not to a conversation.
			if (event.kind === 'extension-page') return
			if (event.kind === 'providers-changed') {
				// A key was saved or removed. Forget what each pane remembered about providers
				// and read them again; the send button follows the new answer.
				warmSessions.current.invalidateAll()
				providerGeneration.current++
				setProviderOwner('')
				setMetadataEpoch((epoch) => epoch + 1)
				return
			}
			const id = event.kind === 'permission' ? event.request.sessionId : event.sessionId
			if (removedConversations.current.has(id)) return
			if (event.kind === 'state') {
				const admission = draftAdmissions.current.get(id)
				if (admission && event.running) admission.started = true
				if (event.restoredDraft !== undefined) {
					const restoredDraft = event.restoredDraft
					if (admission) admission.restored = true
					const editRevision = draftEditRevisions.current.get(id) ?? 0
					const currentDraft = draftsRef.current[id] ?? ''
					if (
						(admission
							? admission.prompt === restoredDraft && admission.editRevision === editRevision
							: editRevision === 0) &&
						(!currentDraft || currentDraft === restoredDraft)
					) {
						draftsRef.current[id] = restoredDraft
						setDrafts((all) => ({ ...all, [id]: restoredDraft }))
					}
				}
				if (
					!event.running &&
					(admission?.started || event.error || event.restoredDraft !== undefined)
				)
					draftAdmissions.current.delete(id)
			}
			if (event.kind === 'live-input' && event.status === 'delivered') {
				const admission = draftAdmissions.current.get(id)
				if (
					admission?.prompt === event.prompt &&
					admission.editRevision === (draftEditRevisions.current.get(id) ?? 0) &&
					draftsRef.current[id] === event.prompt
				) {
					draftsRef.current[id] = ''
					setDrafts((all) => ({ ...all, [id]: '' }))
				}
			}
			if (event.kind === 'prompt' || event.kind === 'update' || event.kind === 'retry') {
				const rows = catalogueRows.current
				const owner =
					rows.conversations.find((item) => item.id === id)?.palId ??
					(event.kind === 'update'
						? rows.projects.find((item) => item.id === event.projectId)?.palId
						: undefined)
				if (owner) palCatalogueActivity.current.changed(owner)
			}
			const read = snapshotRead.current
			if (read?.sessionId === id && read.generation === navigation.current && !read.overflow) {
				read.characters += JSON.stringify(event).length
				if (read.characters > 8 * 1024 * 1024 || read.events.length >= 10_000) {
					read.overflow = true
					read.events.length = 0
				} else read.events.push(event)
			}
			if (event.kind === 'attachment-previews-evicted') {
				setThreads((all) => applyCachedAttachmentPreviewEviction(all, event))
				return
			}
			if (
				!context.current.group.tabs.includes(id) &&
				read?.sessionId !== id &&
				activeSession.current !== id
			) {
				// Only whether it runs and how full it is; a finished turn clears its compaction note.
				if (
					event.kind === 'state' ||
					event.kind === 'usage' ||
					event.kind === 'permission' ||
					event.kind === 'permission-cleared'
				)
					setThreads((all) => ({
						...all,
						[id]: applyClosedTabEvent(all[id] ?? emptyThread(), event),
					}))
				return
			}
			setThreads((all) => ({
				...all,
				[id]: applyOrdered(all[id] ?? emptyThread(), event),
			}))
			// The refresh after a turn is the last thing for a conversation. The early return above spares
			// a tab this page already knows is closed; the page's layout lags the host's, so a tab that
			// has just left the window (closed, moved, promoted) can still reach the host here, which
			// refuses the read and the refusal is shown only while the conversation is in front.
			if (event.kind === 'state' && !event.running) {
				const generation = navigation.current
				void attached.reload(event.sessionId).catch((failure) => {
					if (
						mounted.current &&
						activeSession.current === event.sessionId &&
						navigation.current === generation
					)
						showError(failure, 'update the conversation')
				})
			}
			if (event.kind === 'prompt')
				setConversations((all) =>
					all.map((item) =>
						item.id === id && item.title === 'New conversation'
							? {
									...item,
									title: (
										event.prompt.trim() ||
										event.attachments?.map((file) => file.name).join(', ') ||
										'New conversation'
									).slice(0, 80),
								}
							: item,
					),
				)
		})
	}, [
		removeArchiveRow,
		updateProject,
		upsertConversation,
		attached.reload,
		api,
		restartProject,
		invalidateComputerInput,
		showError,
		setLimitsView,
	])
	useEffect(() => {
		// Choice settlement resumes metadata admission even for the same active ID.
		void metadataEpoch
		if (!project || project.status === 'connecting' || !project.trusted || historyPending) return
		if (warmSessions.current.mutating(sessionId)) return
		const remembered = warmSessions.current.read(sessionId, project.id)
		if (remembered) {
			setProviders(remembered.providers)
			setProviderOwner(JSON.stringify([project.id, sessionId]))
			return
		}
		if (openingHistory.current !== null) return
		if (!conversationOfProject(catalogueRows.current.conversations, sessionId, project.id)) return
		let current = true
		const owner = JSON.stringify([project.id, sessionId])
		const epoch = ++providerGeneration.current
		void api
			.providers(project.id, sessionId || undefined)
			.then((available) => {
				if (!current || providerReadOwner.current !== owner || providerGeneration.current !== epoch)
					return
				setProviders(available)
				setProviderOwner(owner)
			})
			.catch((failure) => {
				if (current && providerReadOwner.current === owner)
					showError(failure, 'load the models for this conversation')
			})
		return () => {
			current = false
		}
	}, [project, sessionId, api, metadataEpoch, historyPending, showError])
	useEffect(() => {
		if (!projectId || !api || !draftReadable) return
		let current = true
		const owner = `project:${projectId}:workspace:${windowId}:${group.id}`
		if (draftsRef.current[owner] !== undefined) return
		void api
			.draft(owner)
			.then((saved) => {
				if (!current || draftsRef.current[owner] !== undefined) return
				draftsRef.current[owner] = saved
				setDrafts((all) => ({ ...all, [owner]: all[owner] ?? saved }))
			})
			.catch((failure) => {
				if (current) showError(failure, 'restore your draft')
			})
		return () => {
			current = false
		}
	}, [projectId, windowId, group.id, api, showError, draftReadable])
	useEffect(() => {
		if (!sessionId || !api || palConversation || historyPending || restoringTabs || !jobsWanted) {
			setJobs([])
			setJobsSessionId('')
			return
		}
		let current = true
		let pending: Promise<boolean> | undefined
		setJobs([])
		setJobsSessionId(sessionId)
		setJobsLoading(true)
		setJobsError('')
		// The poll slows down after failures and stops after four in a row; a reconnect, a manual
		// refresh or the window coming back starts it again.
		const read = (): Promise<boolean> => {
			if (pending) return pending
			pending = (async () => {
				let ok = false
				try {
					const rows = await api.jobs(sessionId)
					ok = true
					if (current) {
						setJobs(rows)
						setJobsSessionId(sessionId)
						setJobsError('')
					}
				} catch (failure) {
					if (current) setJobsError(errorText(failure, 'load the scheduled tasks'))
				} finally {
					pending = undefined
					if (current) setJobsLoading(false)
				}
				return ok
			})()
			return pending
		}
		const poll = createFailingPoll({ baseMs: 2000, read })
		// A stop refresh follows any older in-flight poll, so that an older
		// running snapshot cannot overwrite the newly confirmed terminal state.
		const refresh = async () => {
			if (pending) await pending
			if (current && (await poll.run())) poll.schedule()
		}
		refreshJobs.current = refresh
		resumeJobs.current = () => {
			if (current && poll.stopped) poll.resume()
		}
		const back = () => resumeJobs.current?.()
		window.addEventListener('focus', back)
		poll.start()
		return () => {
			current = false
			if (refreshJobs.current === refresh) refreshJobs.current = undefined
			resumeJobs.current = undefined
			window.removeEventListener('focus', back)
			poll.stop()
		}
	}, [sessionId, palConversation, api, historyPending, restoringTabs, jobsWanted])
	// With nothing polling, one read when a conversation opens (after a restart too) is enough for the
	// tasks button to know whether the conversation has any tasks.
	useEffect(() => {
		if (!sessionId || !api || palConversation || historyPending || restoringTabs || jobsWanted)
			return
		let current = true
		api
			.jobs(sessionId)
			.then((rows) => {
				if (!current) return
				setJobs(rows)
				setJobsSessionId(sessionId)
			})
			.catch(() => {
				// No list only means the button stays hidden until a task shows up.
			})
		return () => {
			current = false
		}
	}, [sessionId, palConversation, api, historyPending, restoringTabs, jobsWanted])
	const palTasksVisible = Boolean(
		pal &&
			(palScreen?.palId === pal.id && palScreen.activeTab === 'computer'
				? computerProfileOpen
				: palProfileOpen),
	)
	useEffect(() => {
		if (
			!sessionId ||
			!api?.refreshTasks ||
			historyPending ||
			restoringTabs ||
			(!palTasksVisible && !sessionPanelOpen)
		)
			return
		let current = true
		void api.refreshTasks(sessionId).catch((failure) => {
			if (current) showError(failure, 'load the task list')
		})
		return () => {
			current = false
		}
	}, [sessionId, sessionPanelOpen, palTasksVisible, api, historyPending, restoringTabs, showError])
	useEffect(() => {
		if (
			!pal &&
			sessionId &&
			!closedTabs.current.has(sessionId) &&
			conversations.some((view) => view.id === sessionId && !view.palId)
		)
			setOpenTabIds((all) => (all.includes(sessionId) ? all : [...all, sessionId]))
	}, [sessionId, pal, conversations])
	useEffect(() => {
		void metadataEpoch
		if (
			!api.harnesses ||
			!project ||
			pal ||
			!project.trusted ||
			project.status !== 'ready' ||
			historyPending ||
			restoringTabs
		)
			return
		if (warmSessions.current.mutating(sessionId)) return
		const remembered = warmSessions.current.read(sessionId, project.id)?.harness
		if (remembered) {
			setHarnessState({ owner: providerKey, view: remembered })
			return
		}
		if (!conversationOfProject(catalogueRows.current.conversations, sessionId, project.id)) return
		let current = true
		const owner = providerKey
		const epoch = ++harnessGeneration.current
		void api
			.harnesses(project.id, sessionId || undefined)
			.then((view) => {
				if (current && providerReadOwner.current === owner && harnessGeneration.current === epoch)
					setHarnessState({ owner, view })
			})
			.catch((failure) => {
				if (current) showError(failure, 'load the engines for this conversation')
			})
		return () => {
			current = false
		}
	}, [
		project,
		pal,
		sessionId,
		providerKey,
		api,
		metadataEpoch,
		historyPending,
		restoringTabs,
		showError,
	])
	// The text the next new conversation opens with in its message box, set by "New skill".
	const pendingSeed = useRef<string | null>(null)
	// Older tabs a new conversation or a sidebar click replaces (strip hidden, or a Pal's sibling).
	// One flow retires a tab at a time, and a tab the pane no longer holds is never asked about: the
	// host refuses a read for a conversation that is not in this window.
	const retiringTabs = useRef(new Set<string>())
	// The tab a flow is reading or closing, and the flow that has it, so an overlapping flow waits for it.
	const retiringFlights = useRef(new Map<string, Promise<unknown>>())
	const retireTabs = useCallback(
		(stale: readonly string[], groupId: string, settle?: boolean) => {
			const unsent = api.unsentOfTab?.bind(api)
			return retireStaleTabs({
				stale,
				reader: {
					draft: (id) => api.draft(id),
					attachments: (id) => api.attachments(id),
					...(unsent ? { unsent } : {}),
				},
				retiring: retiringTabs.current,
				inFlight: retiringFlights.current,
				holds: (id) => context.current.group.tabs.includes(id),
				close: (tabId) => onAction({ kind: 'close', groupId, tabId }),
				...(settle ? { settle } : {}),
			})
		},
		[api, onAction],
	)
	// Every flow that closes the tabs a conversation replaces goes through here: the box and the keys
	// stay held until those closes have settled (never awaited, since a flow may be inside an operation
	// that the close itself waits for).
	const retireTabsHeld = useCallback(
		(stale: readonly string[], groupId: string) => {
			if (stale.length === 0) return
			replaceHold.current.run(retireTabs(stale, groupId, true))
		},
		[retireTabs],
	)
	const newConversation = useCallback(async () => {
		abandonTabRestore()
		const generation = ++navigation.current
		setLoading(true)
		try {
			let destination = normalConversationProject(
				projects,
				projectId,
				previousNormalProject.current,
			)
			if (!destination) {
				if (!api.openChat) throw new Error('Restart the desktop app to open a normal conversation.')
				destination = await api.openChat()
				updateProject(destination)
			}
			if (generation !== navigation.current) return
			if (destination.palId) throw new Error('A normal conversation cannot use a Pal workspace.')
			previousNormalProject.current = destination.id
			setProjectId(destination.id)
			if (destination.trusted && destination.status === 'ready') {
				const view = await api.newConversation(destination.id)
				setConversations((all) => [view, ...all.filter((item) => item.id !== view.id)])
				setThreads((all) => ({ ...all, [view.id]: emptyThread() }))
				setOpenTabIds((all) => [...all, view.id])
				if (generation !== navigation.current) return
				// With the strip hidden a new conversation takes the place of the one before, as a
				// sidebar row does; otherwise the old tabs would stay open where nobody can see them.
				if (!showTabsRef.current && !destination.palId) {
					const groupId = context.current.group.id
					const stale = tabsReplacedOnOpen(
						view,
						context.current.group.tabs,
						catalogueRows.current.conversations,
					)
					// A close waits for the operation that asked for it before it holds the pane still, so it
					// cannot be waited for here. The composer stays off until it has landed instead: it would
					// otherwise take the first words typed and lose them to the pane being held.
					retireTabsHeld(stale, groupId)
				}
				setSessionId(view.id)
				// "New skill" starts here with its request in the box, ready to send.
				const seed = pendingSeed.current
				pendingSeed.current = null
				if (seed) {
					draftsRef.current[view.id] = seed
					setDrafts((all) => ({ ...all, [view.id]: seed }))
					void api.saveDraft(view.id, seed).catch(() => undefined)
				}
			} else {
				pendingSeed.current = null
				setSessionId('')
			}
			setConversationSelection(null)
			setError('')
			setPalScreen(undefined)
			setRailSection(null)
			setPalsPage(false)
			setSideOpen(false)
			setJobsOpen(false)
			requestAnimationFrame(() => input.current?.focus())
		} finally {
			if (generation === navigation.current) setLoading(false)
		}
	}, [projects, projectId, updateProject, abandonTabRestore, api, retireTabsHeld])

	const selectHarness = async (engine: HarnessView['selected']) => {
		if (
			!api.selectHarness ||
			!project ||
			pal ||
			harnessBusy ||
			harnessChoicePending.current ||
			thread.running ||
			loading ||
			restoringTabs
		)
			return
		if ((harnessView?.selected ?? 'namzu') === engine) return
		const generation = navigation.current
		const sourceProject = project
		const sourceOwner = draftOwner
		const capturedDraft = draftsRef.current[sourceOwner] ?? ''
		let target = sessionId
		let finishMutation: (() => void) | undefined
		// Providers and the engine view were read for the current pane and applied.
		let applied = false
		harnessChoicePending.current = true
		setHarnessBusy(true)
		setStartingEngine(engine)
		try {
			const create = !target || harnessView?.locked || thread.messages.length > 0
			if (create) {
				const view = await api.newConversation(sourceProject.id)
				target = view.id
				// Held before the pane shows it: the awaits below let tab restore run in between.
				paneHold.current = target
				setConversations((all) => [view, ...all.filter((item) => item.id !== view.id)])
				setThreads((all) => ({ ...all, [view.id]: emptyThread() }))
				setOpenTabIds((all) => (all.includes(view.id) ? all : [...all, view.id]))
				if (!sessionId) {
					const current = generation === navigation.current
					const text = current ? (draftsRef.current[sourceOwner] ?? capturedDraft) : capturedDraft
					draftsRef.current[target] = text
					setDrafts((all) => ({ ...all, [target]: text }))
					if (current) {
						setSessionId(target)
						draftsRef.current[sourceOwner] = ''
						setDrafts((all) => ({ ...all, [sourceOwner]: '' }))
						await Promise.all([api.saveDraft(target, text), api.saveDraft(sourceOwner, '')])
						await attached.promote(sourceOwner, target)
					} else await api.saveDraft(target, text)
				}
				if (generation === navigation.current) setSessionId(target)
			}
			if (!context.current.group.tabs.includes(target)) paneHold.current = target
			finishMutation = warmSessions.current.beginMutation(target)
			setMetadataEpoch((epoch) => epoch + 1)
			const view = await api.selectHarness(target, engine)
			invalidateModelCatalogueDisplayCache(window.namzu, sourceProject.id)
			setConversations((all) =>
				all.map((item) => (item.id === target ? { ...item, harness: view.selected } : item)),
			)
			const owner = JSON.stringify([sourceProject.id, target])
			if (generation === navigation.current) {
				harnessGeneration.current++
				providerGeneration.current++
				setHarnessState({ owner, view })
				setProviderOwner('')
				setSessionId(target)
				setConversationSelection({ sessionId: target, collection: 'projects' })
				setRailSection(null)
				setJobsOpen(false)
			}
			// The two reads are independent; waiting for one before starting the other doubled the time
			// the trigger spent on the previous engine.
			const [, available] = await Promise.all([
				savedSettings.save(target, {
					options: { permissionMode: 'prompt' },
				}),
				api.providers(sourceProject.id, target),
			])
			if (generation !== navigation.current) return
			setProviders(available)
			setProviderOwner(owner)
			applied = true
		} catch (failure) {
			if (finishMutation)
				harnessChoiceFailure.current = {
					sessionId: target,
					message: errorText(failure, 'switch the engine'),
				}
			throw failure
		} finally {
			harnessChoicePending.current = false
			setHarnessBusy(false)
			setStartingEngine(undefined)
			if (finishMutation) {
				// A user may return to this owner while its choice ACK is pending.
				// Retire visible metadata before waking that activation, regardless
				// of the navigation generation which initiated the mutation.
				const tabbed = context.current.group.tabs.includes(target)
				// A pane that is not a tab has nothing to restore: re-arming tab restore opened another
				// tab, or cleared the pane, and the engine choice vanished with it.
				if (
					tabbed &&
					(activeSession.current === target || context.current.group.activeTabId === target)
				) {
					providerGeneration.current++
					harnessGeneration.current++
					hydratedSession.current = null
					activation.current = null
					setProviderOwner('')
					setHarnessState(undefined)
					setModelSettings(null)
					setRestoringTabs(true)
				}
				// Everything this pane shows was just read and applied; reading it all again is the
				// duplicate that kept the trigger on its placeholder.
				if (tabbed || !applied || generation !== navigation.current)
					setMetadataEpoch((epoch) => epoch + 1)
				finishMutation()
			}
		}
	}

	// A draft kept for a project may be a tab behind another one, or no tab at all once another
	// conversation took its place (a hidden strip closes the empty one). Showing it while the tab in
	// front is another conversation leaves the message box off, so it comes to the front first.
	const bringDraftToFront = useCallback(
		async (draftId: string) => {
			const { group: pane, frozen: held } = context.current
			if (held) return
			if (pane.tabs.includes(draftId)) {
				if (pane.activeTabId !== draftId)
					await onAction({ kind: 'activate', groupId: pane.id, tabId: draftId })
				return
			}
			const view = catalogueRows.current.conversations.find((row) => row.id === draftId)
			if (!view) return
			await onAction({ kind: 'open', tabId: draftId, groupId: pane.id })
			if (showTabsRef.current) return
			const stale = tabsReplacedOnOpen(
				view,
				context.current.group.tabs,
				catalogueRows.current.conversations,
			)
			retireTabsHeld(stale, pane.id)
		},
		[retireTabsHeld, onAction],
	)
	const draftFlights = useRef(new Map<string, Promise<string>>())
	const createProjectDraft = useCallback(
		async (item: ProjectView) => {
			if (!item.trusted || item.status !== 'ready') return ''
			// Until the conversations are listed an untouched one cannot be told from none, so a click
			// right after a restart waits for the list instead of making another empty conversation.
			await catalogueWait.current.whenReady()
			// After a restart nothing remembers which conversation was the project's draft, so an
			// untouched one that is already in the list is reused before another is made.
			const candidate =
				projectDrafts.current.get(item.id) ??
				emptyProjectConversation(catalogueRows.current.conversations, item.id)
			const reused = reusableProjectDraft({
				candidate,
				projectId: item.id,
				conversations: catalogueRows.current.conversations,
				thread: threadsRef.current[candidate ?? ''],
				draftText: draftsRef.current[candidate ?? ''],
			})
			if (reused) {
				projectDrafts.current.set(item.id, reused)
				await bringDraftToFront(reused)
				return reused
			}
			// Clicks that come while the project's conversation is still being made share that one, so a
			// double click does not leave a second empty conversation behind.
			const making = draftFlights.current.get(item.id)
			if (making) return making
			const flight = (async () => {
				const view = await api.newConversation(item.id)
				projectDrafts.current.set(item.id, view.id)
				setConversations((all) => [view, ...all.filter((row) => row.id !== view.id)])
				setThreads((all) => ({ ...all, [view.id]: emptyThread() }))
				return view.id
			})()
			draftFlights.current.set(item.id, flight)
			try {
				return await flight
			} finally {
				if (draftFlights.current.get(item.id) === flight) draftFlights.current.delete(item.id)
			}
		},
		[api, bringDraftToFront],
	)
	// The composer is usable while a project's conversation is still being made, and what a person
	// types in that gap lives under the pane's own key. The landing hands it on once the new
	// conversation is the pane's owner: text typed up to the render that shows it is still carried.
	const pendingCarry = useRef<{ projectKey: string; target: string } | undefined>(undefined)
	const carryPendingDraftRef = useRef((_projectKey: string, _target: string) => {})
	carryPendingDraftRef.current = (projectKey, target) => {
		const owner = `project:${projectKey}:workspace:${windowId}:${group.id}`
		const text = draftsRef.current[owner] ?? ''
		const files = attached.get(owner).length > 0
		if (!target || owner === target || (!text && !files)) return
		if (text && !(draftsRef.current[target] ?? '')) {
			draftsRef.current[target] = text
			setDrafts((all) => ({ ...all, [target]: text }))
			void api.saveDraft(target, text).catch((failure) => showError(failure, 'save your draft'))
		}
		draftsRef.current[owner] = ''
		setDrafts((all) => ({ ...all, [owner]: '' }))
		void api.saveDraft(owner, '').catch((failure) => showError(failure, 'save your draft'))
		if (files) void attached.promote(owner, target)
	}
	const carryPendingDraft = useCallback((projectKey: string, target: string) => {
		pendingCarry.current = { projectKey, target }
	}, [])
	useEffect(() => {
		const carry = pendingCarry.current
		if (!carry || carry.target !== draftOwner) return
		pendingCarry.current = undefined
		carryPendingDraftRef.current(carry.projectKey, carry.target)
	})
	const composerFocusFor = useRef(-1)
	useEffect(() => {
		const field = input.current
		if (composerFocusFor.current !== navigation.current || !field || field.disabled) return
		if (!context.current.focused || context.current.frozen) return
		composerFocusFor.current = -1
		field.focus()
	})
	// A folder this app trusted whose automatic settings changed asks again, once per change,
	// as soon as it is known: until the person answers it behaves as untrusted.
	const promptedChanges = useRef(new Map<string, string>())
	useEffect(() => {
		if (folderAccess) return
		for (const item of projects) {
			if (item.trusted || item.status !== 'ready' || !item.settingsChanged?.length) continue
			const signature = item.settingsChanged.join('|')
			if (promptedChanges.current.get(item.id) === signature) continue
			promptedChanges.current.set(item.id, signature)
			setFolderAccess({ projectId: item.id })
			return
		}
	}, [projects, folderAccess])
	// A project that was just added lands on its home with the composer focused; there is no
	// step in between for a trusted one.
	const landOnProject = useCallback(
		async (item: ProjectView, generation: number) => {
			updateProject(item)
			// Main trusted an ordinary pick itself; a broad folder or one with settings that run
			// code waits for the dialog.
			if (item.broadFolder) setFolderAccess({ projectId: item.id, broad: item.broadFolder })
			else if (item.riskySettings)
				setFolderAccess({ projectId: item.id, risky: item.riskySettings })
			if (generation !== navigation.current) return
			// Sending stays held until the draft is in front: a message sent in between would make
			// its own conversation, and the landing would then put the empty draft over it.
			await landWithSendHeld({
				hold: setLoading,
				current: () => generation === navigation.current,
				make: () => createProjectDraft(item),
				arrive: (target) => {
					carryPendingDraft(item.id, target)
					setProjectId(item.id)
					setSessionId(target)
					setConversationSelection(null)
					setPalScreen(undefined)
					setRailSection(null)
					setPalsPage(false)
					setSideOpen(false)
					setJobsOpen(false)
				},
			})
			if (generation !== navigation.current) return
			// The composer of a project that was just added mounts, and is enabled, after this
			// render; a menu that started the add hands focus back to its button as it closes.
			// The effect below focuses it once it can take focus, for this navigation only.
			composerFocusFor.current = generation
			if (context.current.focused && !context.current.frozen) input.current?.focus()
		},
		[updateProject, createProjectDraft, carryPendingDraft],
	)
	// What a pick (or an add-back) answered: a folder that still needs an answer waits in the
	// dialog and is not in the app yet; any other lands on its home.
	const adoptPicked = useCallback(
		async (item: ProjectView | null, generation: number) => {
			if (item?.pending && (item.riskySettings || item.broadFolder)) {
				// Not in the app yet: only a confirmed answer adds it, and cancelling adds nothing.
				setFolderAccess({
					projectId: item.id,
					risky: item.riskySettings,
					broad: item.broadFolder,
					pending: { name: item.name, path: item.path },
				})
			} else if (item) {
				const { alreadyAdded, ...project } = item
				await landOnProject(project, generation)
				// Said once, so a pick that adds nothing does not look like a silent failure.
				if (alreadyAdded) notify(`“${item.name}” is already in your projects, so it was opened.`)
			}
		},
		[landOnProject],
	)
	const openProject = useCallback(async () => {
		abandonTabRestore()
		const generation = ++navigation.current
		setLoading(true)
		try {
			await adoptPicked(await api.openProject(), generation)
		} catch (failure) {
			if (generation === navigation.current) throw failure
		} finally {
			if (generation === navigation.current) setLoading(false)
		}
	}, [abandonTabRestore, adoptPicked, api])
	const locateProject = useCallback(
		async (value: ProjectView) => {
			if (!api.locateProject) return
			abandonTabRestore()
			const generation = ++navigation.current
			setLoading(true)
			try {
				await adoptPicked(await api.locateProject(value.id), generation)
			} catch (failure) {
				if (generation === navigation.current) throw failure
			} finally {
				if (generation === navigation.current) setLoading(false)
			}
		},
		[abandonTabRestore, adoptPicked, api],
	)
	const createProject = useCallback(async () => {
		abandonTabRestore()
		const generation = ++navigation.current
		setLoading(true)
		try {
			if (!api.createProject)
				throw newProjectFailure(new Error('Restart the desktop app, then try again.'))
			let item: ProjectView
			try {
				item = await api.createProject()
			} catch (failure) {
				throw newProjectFailure(failure)
			}
			await landOnProject(item, generation)
			// Nothing else says where a project made from scratch lives.
			const created = createdProjectNotice(item)
			notify(created.text, {
				tone: 'success',
				tooltip: created.tooltip,
				timeoutMs: 12_000,
				action: api.openProjectPath
					? {
							label: 'Show in folder',
							onClick: () =>
								void act(async () => {
									await api.openProjectPath?.(item.id, '', 'file-manager')
								}),
						}
					: undefined,
			})
		} catch (failure) {
			if (generation === navigation.current) throw failure
		} finally {
			if (generation === navigation.current) setLoading(false)
		}
	}, [abandonTabRestore, landOnProject, api, act])
	const leaveProject = async () => {
		if (!api.openChat) throw new Error('Restart the desktop app to open a normal conversation.')
		abandonTabRestore()
		const generation = ++navigation.current
		setLoading(true)
		try {
			const item = await api.openChat()
			updateProject(item)
			if (generation !== navigation.current) return
			const target = await createProjectDraft(item)
			if (generation !== navigation.current) return
			carryPendingDraft(item.id, target)
			setProjectId(item.id)
			setSessionId(target)
			setConversationSelection(null)
			setPalScreen(undefined)
			setRailSection(null)
			setPalsPage(false)
			setSideOpen(false)
			setJobsOpen(false)
			requestAnimationFrame(() => input.current?.focus())
		} finally {
			if (generation === navigation.current) setLoading(false)
		}
	}
	const selectProject = async (id: string) => {
		const item = projects.find((item) => item.id === id)
		if (!item || context.current.frozen) return
		abandonTabRestore()
		const generation = ++navigation.current
		setLoading(true)
		try {
			const target = await createProjectDraft(item)
			if (generation !== navigation.current) return
			carryPendingDraft(id, target)
			setProjectId(id)
			setSessionId(target)
			setConversationSelection(null)
			setPalScreen(undefined)
			setRailSection(null)
			setPalsPage(false)
			setSideOpen(false)
			setJobsOpen(false)
		} finally {
			if (generation === navigation.current) setLoading(false)
		}
	}
	const openConversation = useCallback(
		(
			view: ConversationView,
			collection: ConversationCollection = 'projects',
			restoring = false,
		) => {
			if (removedConversations.current.has(view.id) || removedProjects.current.has(view.projectId))
				return Promise.resolve()
			const flight = openFlights.current.get(view.id)
			if (flight?.generation === navigation.current) return flight.promise
			const generation = ++navigation.current
			const pending = (async () => {
				writePresentation.current()
				if (!restoring) {
					if (context.current.frozen) return
					const next = await onAction({
						kind: 'open',
						tabId: view.id,
						groupId: context.current.group.id,
					})
					const destination = next.layout.windows.find((item) => item.id === windowId)
					if (
						generation !== navigation.current ||
						destination?.focusedGroupId !== context.current.group.id
					)
						return
					abandonTabRestore()
					// A Pal has one tab: opening its newest conversation replaces an older one.
					// With the strip hidden the conversation just opened takes the place of the one before.
					const stale = [
						...stalePalTabs(view, context.current.group.tabs, catalogueRows.current.conversations),
						...(showTabsRef.current
							? []
							: tabsReplacedOnOpen(
									view,
									context.current.group.tabs,
									catalogueRows.current.conversations,
								)),
					]
					// An older tab that holds an unsent draft or attachments stays open.
					const groupId = context.current.group.id
					retireTabsHeld(stale, groupId)
				}
				closedTabs.current.delete(view.id)
				setPalScreen(undefined)
				if (snapshotRead.current) snapshotRead.current.events.length = 0
				await warmSessions.current.whenSettled(view.id)
				if (generation !== navigation.current) return
				openingHistory.current = generation
				const remembered = warmSessions.current.read(view.id, view.projectId)
				const ticket = warmSessions.current.ticket(view.id, view.projectId)
				const previousHistory = loadedHistory.current.get(view.id)
				const retained =
					previousHistory?.projectId === view.projectId &&
					previousHistory.connection === ticket.connection
				const read = {
					generation,
					sessionId: view.id,
					events: [] as DesktopEvent[],
					characters: 0,
					overflow: false,
				}
				snapshotRead.current = remembered ? null : read
				let shown = false
				const showConversation = () => {
					if (shown) return
					shown = true
					setSessionId(view.id)
					setConversationSelection({ sessionId: view.id, collection })
					setProjectId(view.projectId)
					setRailSection(null)
					setPalsPage(false)
					setSideOpen(false)
					// This view record is scoped to the selected catalogue conversation;
					// it never supplies history or write authority.
					const presentation = readWorkspacePresentation(viewState, view.id, view.palId)
					const disclosureView = {
						sessionId: view.id,
						choices: presentation?.workDisclosures ?? {},
					}
					workDisclosureViewRef.current = disclosureView
					setWorkDisclosureView(disclosureView)
					if (presentation) {
						setPalScreen(
							!restoring && presentation.palScreen
								? { ...presentation.palScreen, activeTab: 'chat' }
								: presentation.palScreen,
						)
						setComputerChatState(presentation.computerChat)
						setFloatingChatMinimizedState(presentation.floatingChatMinimized)
						setPalProfileOpen(presentation.palProfileOpen)
						setComputerProfileOpen(presentation.computerProfileOpen)
						setJobsOpen(presentation.jobsOpen)
						follow.current = presentation.follow
						pendingPresentationScroll.current = {
							generation,
							sessionId: view.id,
							scrollTop: presentation.scrollTop,
							follow: presentation.follow,
						}
					} else {
						setJobsOpen(false)
						follow.current = true
						pendingPresentationScroll.current = null
					}
				}
				try {
					let status = remembered?.providers
					if (!remembered) {
						// Retained messages are a saved display, never admission. Main's
						// current history and all metadata must still succeed before actions.
						setRestoringTabs(true)
						hydratedSession.current = null
						setProviderOwner('')
						setHistoryDisplay({
							sessionId: view.id,
							saved: retained,
							refreshing: true,
							pending: !retained,
						})
						showConversation()
						const readMetadata = () =>
							Promise.all([
								api.providers(view.projectId, view.id),
								api.draft(view.id).then((savedDraft) => {
									// The owned local draft can be displayed while model readiness
									// is pending. Publishing it does not enable the composer.
									if (
										generation === navigation.current &&
										(restoring || draftsRef.current[view.id] === undefined)
									) {
										draftsRef.current[view.id] = savedDraft
										setDrafts((all) => ({ ...all, [view.id]: savedDraft }))
									}
									return savedDraft
								}),
								savedSettings.refresh(view.id),
								attached.reload(view.id),
							])
						// A retained session already exists in main. Its independent metadata
						// can overlap history; first opens wait for main registration.
						const metadata = retained ? readMetadata() : undefined
						void metadata?.catch(() => {})
						const history = await api.openConversation(view.projectId, view.id)
						if (generation !== navigation.current) return
						if (read.overflow)
							throw new Error(
								'This conversation changed while opening. Open it again for its latest history.',
							)
						const replay = [...read.events]
						if (snapshotRead.current === read) snapshotRead.current = null
						setThreads((all) => {
							let restored: ThreadState = {
								...emptyThread(),
								...history.thread,
								messages: history.messages,
								partial: history.partial,
							}
							if (!history.thread) {
								restored = restoreMessages(restored, history.messages)
								for (const event of replay) restored = applyEvent(restored, event)
							} else restored = rebase(restored, undefined, replay)
							return (all[view.id]?.revision ?? 0) > restored.revision
								? all
								: { ...all, [view.id]: restored }
						})
						loadedHistory.current.set(view.id, {
							projectId: view.projectId,
							connection: ticket.connection,
						})
						setHistoryDisplay({
							sessionId: view.id,
							saved: false,
							refreshing: false,
						})
						showConversation()
						const [[available, savedDraft]] = await Promise.all([
							metadata ?? readMetadata(),
							api.readyConversation?.(view.projectId, view.id),
						])
						if (generation !== navigation.current) return
						status = available
						if (restoring || draftsRef.current[view.id] === undefined) {
							draftsRef.current[view.id] = savedDraft
							setDrafts((all) => ({ ...all, [view.id]: savedDraft }))
						}
						if (
							!warmSessions.current.remember(ticket, {
								providers: available,
								modelSettings: new Map(),
							})
						)
							throw new Error('This conversation changed while it was opening. Try again.')
					}
					if (!status) return
					hydratedSession.current = view.id
					setError(
						harnessChoiceFailure.current?.sessionId === view.id
							? harnessChoiceFailure.current.message
							: '',
					)
					setProviders(status)
					setProviderOwner(JSON.stringify([view.projectId, view.id]))
					if (remembered) showConversation()
					setTabsRestored(true)
					setRestoringTabs(false)
					if (context.current.focused && !context.current.frozen) input.current?.focus()
				} catch (failure) {
					if (generation === navigation.current) {
						setHistoryDisplay((current) =>
							current?.sessionId === view.id ? { ...current, refreshing: false } : current,
						)
						throw failure
					}
				} finally {
					if (snapshotRead.current === read) snapshotRead.current = null
					if (openingHistory.current === generation) openingHistory.current = null
				}
			})()
			const current = { generation, promise: pending }
			openFlights.current.set(view.id, current)
			const settled = () => {
				if (openFlights.current.get(view.id) === current) openFlights.current.delete(view.id)
			}
			void pending.then(settled, settled)
			return pending
		},
		[
			abandonTabRestore,
			api,
			onAction,
			windowId,
			savedSettings.refresh,
			attached.reload,
			retireTabsHeld,
		],
	)
	useEffect(() => {
		let current = true
		void tabRestoreAttempt
		setProjectsLoaded(false)
		void api
			.projects()
			.then((items) => {
				if (!current) return
				setProjects(items)
				setProjectsLoaded(true)
				setProjectId((previous) => previous || items.find((item) => !item.palId)?.id || '')
			})
			.catch((failure) => {
				if (!current) return
				showError(failure, 'load your projects')
				const target = context.current.group.activeTabId
				if (target) onLoadFailure(target, failure)
			})
		return () => {
			current = false
		}
	}, [api, tabRestoreAttempt, onLoadFailure, showError])
	// Only a project that has not been listed yet is listed: a project that connects after the
	// others adds its own rows and leaves the rest of the catalogue as it is. A tab this window does
	// not know yet still asks every readable project.
	const listing = useRef({
		listed: new Set<string>(),
		inflight: 0,
		latest: { projects: [] as ProjectView[], tabsKey: '' },
		attempt: 0,
		// A project whose list was refused is read once more, silently, before anything is said.
		retried: new Set<string>(),
	})
	const [listingRetry, setListingRetry] = useState(0)
	useEffect(() => {
		void tabRestoreAttempt
		void listingRetry
		const state = listing.current
		// A retry of the restore reads everything again.
		if (state.attempt !== tabRestoreAttempt) {
			state.attempt = tabRestoreAttempt
			state.listed.clear()
			state.retried.clear()
		}
		const readable = projects.filter((item) => item.trusted && item.status === 'ready')
		// A project that dropped is listed again when it comes back.
		for (const id of state.listed)
			if (!readable.some((item) => item.id === id)) state.listed.delete(id)
		state.latest = { projects, tabsKey: catalogueTabsKey }
		// Opening an indexed Recent only changes membership, not the catalogue.
		// Unknown transferred/restored IDs still require an authoritative listing.
		const tabsKnown =
			catalogueOwner.current?.tabsKey === catalogueTabsKey ||
			group.tabs.every((id) => conversations.some((item) => item.id === id))
		const targets =
			catalogueReady && !tabsKnown
				? readable
				: readable.filter((item) => !state.listed.has(item.id))
		if (catalogueReady && targets.length === 0) {
			if (state.inflight === 0) catalogueOwner.current = { projects, tabsKey: catalogueTabsKey }
			return
		}
		const activities = targets.map((item) =>
			item.palId ? palCatalogueActivity.current.ticket(item.palId) : undefined,
		)
		for (const item of targets) state.listed.add(item.id)
		state.inflight += 1
		void Promise.allSettled(targets.map((item) => api.conversations(item.id))).then((results) => {
			state.inflight -= 1
			if (!mounted.current) return
			for (const [index, result] of results.entries()) {
				const palId = targets[index]?.palId
				const activity = activities[index]
				if (result.status === 'rejected') state.listed.delete(targets[index]?.id ?? '')
				if (!palId || activity === undefined) continue
				if (result.status === 'fulfilled') palCatalogueActivity.current.confirm(palId, activity)
				else palCatalogueActivity.current.changed(palId)
			}
			const rows = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
			const refreshed = targets
				.filter((_item, index) => results[index]?.status === 'fulfilled')
				.map((item) => item.id)
			const again = targets.filter(
				(item, index) => results[index]?.status === 'rejected' && !state.retried.has(item.id),
			)
			for (const item of again) state.retried.add(item.id)
			const said = targets.map((_item, index) => !again.includes(targets[index] as ProjectView))
			noteListing(
				targets.filter((_item, index) => said[index]),
				results.filter((_result, index) => said[index]),
			)
			setConversations((all) => mergeConversationCatalogues(all, rows, refreshed))
			// The catalogue is ready, and the restore may act on it, only when no listing is in flight
			// and none is about to be read again.
			if (again.length > 0) setListingRetry((count) => count + 1)
			else if (state.inflight === 0) {
				catalogueOwner.current = state.latest
				setCatalogueReady(true)
				setCatalogueEpoch((count) => count + 1)
			}
		})
	}, [
		api,
		projects,
		catalogueTabsKey,
		tabRestoreAttempt,
		listingRetry,
		conversations,
		group.tabs,
		catalogueReady,
		noteListing,
	])
	// The catalogue counts as listed once it was read for the projects now known: it can be "ready"
	// from an empty project list a moment before the first project's conversations arrive.
	useEffect(() => {
		void catalogueEpoch
		void conversations
		catalogueWait.current.set(
			projectsLoaded && catalogueReady && catalogueOwner.current?.projects === projects,
		)
	}, [projectsLoaded, catalogueReady, catalogueEpoch, projects, conversations])
	useEffect(() => {
		void metadataEpoch
		setOpenTabIds([...group.tabs])
		if (paneHold.current) {
			if (paneHold.current === sessionId && !group.tabs.includes(sessionId)) {
				setTabsRestored(true)
				setRestoringTabs(false)
				return
			}
			paneHold.current = ''
		}
		const target = startAtHome ? '' : group.activeTabId || ''
		if (!target) {
			activation.current = null
			if (sessionId && !group.tabs.includes(sessionId)) {
				navigation.current++
				setSessionId('')
				setConversationSelection(null)
			}
			setTabsRestored(true)
			setRestoringTabs(false)
			return
		}
		if (
			!projectsLoaded ||
			!catalogueReady ||
			catalogueOwner.current?.projects !== projects ||
			catalogueOwner.current.tabsKey !== catalogueTabsKey ||
			activation.current === target
		)
			return
		// A deliberate navigation is under way (opening a Pal, adding a project): re-opening the
		// tab in front now would start a newer navigation and silently abandon that one. The
		// effect runs again when it ends.
		if (loading) return
		// The person is on the Pals page or another page that replaced the conversation: opening the
		// tab in front now would navigate away from it (and unmount what they are using) whenever the
		// catalogue is read again. The effect runs again when they come back.
		if (palsPage || railSection !== null) return
		const view = conversations.find((item) => item.id === target)
		if (!view) {
			const savedOwner = projects.find(
				(item) => item.id === savedViews.find((row) => row.id === target)?.projectId,
			)
			// Its folder is connected but not trusted here (new, or its settings changed), so
			// nothing can be listed: the trust dialog explains, not a load failure.
			if (savedOwner?.status === 'ready' && !savedOwner.trusted) {
				setTabsRestored(true)
				setRestoringTabs(false)
				return
			}
			// Its folder is gone: the project's own page says so and offers Locate or Remove, under the
			// project's own name. The tab stays with its title; no banner speaks over another project.
			if (savedOwner?.missing) {
				if (missingActivation.current === target) return
				missingActivation.current = target
				setError('')
				setProjectId(savedOwner.id)
				setSessionId('')
				setConversationSelection(null)
				setTabsRestored(true)
				setRestoringTabs(false)
				return
			}
			if (loading || operations.current.size > 0) return
			if (missingActivation.current === target) return
			// Its project is connected but its list has not been answered yet (a refused first read is
			// read once more): the conversation is not missing, it has not been listed.
			if (savedOwner?.status === 'ready' && savedOwner.trusted && !lists.has(savedOwner.id)) return
			if (projects.every((item) => item.status === 'ready' || item.status === 'error')) {
				missingActivation.current = target
				setRestoringTabs(true)
				const failure = new Error(
					'This conversation could not be loaded. Reconnect its project or try again.',
				)
				setError(failure.message)
				onLoadFailure(target, failure)
			}
			return
		}
		missingActivation.current = null
		activation.current = target
		if (
			sessionId === target &&
			hydratedSession.current === target &&
			openingHistory.current === null
		) {
			setTabsRestored(true)
			setRestoringTabs(false)
			return
		}
		setRestoringTabs(true)
		const opening = openConversation(view, 'projects', true)
		const generation = navigation.current
		restoreNavigation.current = generation
		const current = () =>
			generation === navigation.current &&
			activation.current === target &&
			context.current.group.activeTabId === target
		void opening
			.then(() => {
				if (!current()) return
				setTabsRestored(true)
				setRestoringTabs(false)
			})
			.catch((failure) => {
				if (!current()) return
				if (conversationIsGone(failure)) {
					// Its journal is gone: there is nothing to open, so the tab closes and the
					// project's home shows instead of an error over an empty composer.
					activation.current = null
					setError('')
					setConversations((all) => all.filter((item) => item.id !== target))
					void api.removeConversation?.(target).catch(() => undefined)
					void onAction({ kind: 'close', groupId: context.current.group.id, tabId: target })
						.catch((closeFailure) => showError(closeFailure, 'close the tab'))
						.finally(() => {
							setSessionId('')
							setConversationSelection(null)
							setTabsRestored(true)
							setRestoringTabs(false)
						})
					return
				}
				showError(failure, 'open the conversation')
				onLoadFailure(target, failure)
			})
	}, [
		group.activeTabId,
		startAtHome,
		savedViews,
		group.tabs,
		catalogueReady,
		catalogueTabsKey,
		loading,
		palsPage,
		railSection,
		projectsLoaded,
		conversations,
		projects,
		metadataEpoch,
		openConversation,
		sessionId,
		onLoadFailure,
		onAction,
		api,
		showError,
		lists,
	])
	useEffect(() => {
		void metadataEpoch
		if (
			!group.activeTabId ||
			warmSessions.current.mutating(sessionId) ||
			sessionId !== group.activeTabId ||
			hydratedSession.current !== sessionId ||
			restoringTabs ||
			!providerReady ||
			savedSettings.loading ||
			savedSettings.error ||
			!attached.loaded ||
			project?.status !== 'ready'
		)
			return
		if (!warmSessions.current.read(sessionId, projectId))
			warmSessions.current.remember(warmSessions.current.ticket(sessionId, projectId), {
				providers,
				harness: harnessView,
				modelSettings: new Map(),
			})
		onReady(group.id, sessionId)
	}, [
		group.id,
		group.activeTabId,
		sessionId,
		restoringTabs,
		providerReady,
		savedSettings.loading,
		savedSettings.error,
		attached.loaded,
		project?.status,
		projectId,
		metadataEpoch,
		providers,
		harnessView,
		onReady,
	])
	useEffect(
		() =>
			registerController(group.id, {
				prepare: async () => {
					context.current.frozen = true
					setLocalFrozen(true)
					setCommandOpen(false)
					setCreatingPal(false)
					setEditingPal(undefined)
					writePresentation.current()
					paneRoot.current?.querySelector<HTMLElement>(':focus')?.blur()
					await Promise.all([...operations.current])
					await inputQueue.current?.flush()
					await facade.current?.flush()
					flushSync(() => setLocalFrozen(true))
					writePresentation.current()
				},
				resume: () => {
					setLocalFrozen(false)
				},
			}),
		[group.id, registerController],
	)

	const upsertPal = (value: PalView) =>
		setPals((all) =>
			all.some((item) => item.id === value.id)
				? all.map((item) => (item.id === value.id ? value : item))
				: [...all, value],
		)
	const showPalOnboarding = () => {
		abandonTabRestore()
		navigation.current += 1
		if (!palsPage) setDraftPalModel(null)
		setEditingPal(undefined)
		setCreatingPal(false)
		setPalsPage(true)
		setRailSection(null)
		setJobsOpen(false)
		setSideOpen(false)
		setPalsError('')
	}
	const showPalEditor = (value?: PalView) => {
		setEditingPal(value)
		setCreatingPal(!value)
		if (value) setDraftPalModel(value.model)
		setPalsError('')
	}
	const requestPalDeletion = (value: PalView) => {
		if (context.current.frozen || palsSaving || !api.deletePal) return
		removalTrigger.current =
			document.activeElement instanceof HTMLElement ? document.activeElement : null
		setDeletingPal(value)
	}
	const requestConversationRemoval = (value: ConversationView, trigger: HTMLElement | null) => {
		if (context.current.frozen || value.palId || !api.removeConversation) return
		removalTrigger.current = trigger
		setRemovingConversation(value)
	}
	// Archives and offers Undo through the same host path whether a menu, a shortcut or a row button asked.
	const archiveBatch = useRef<ArchiveBatch | undefined>(undefined)
	const archiveNoticeId = useRef('')
	const showArchiveNotice = (
		batch: ArchiveBatch,
		message = archiveNoticeText(batch.ids.length),
	) => {
		archiveBatch.current = batch
		const mine = { id: '' }
		mine.id = notify(message, {
			tone: 'success',
			// A notice rebuilt after a restore keeps the time that was left, not a fresh window.
			timeoutMs: Math.max(batch.until - Date.now(), 1000),
			bound: true,
			// Once it has gone (timed out, closed, or taken over by another notice) a later restore
			// has nothing to update, and must not bring it back.
			onClose: () => {
				if (archiveNoticeId.current === mine.id) archiveNoticeId.current = ''
			},
			action: api.restoreConversation
				? {
						label: 'Undo',
						onClick: () => {
							// Only what is still archived comes back: restored ones left the batch.
							const stillArchived = archiveBatch.current?.ids ?? []
							archiveBatch.current = undefined
							archiveNoticeId.current = ''
							void act(async () => {
								// One that cannot come back must not strand the others.
								let failure: unknown
								for (const archivedId of stillArchived) {
									try {
										const restored = await api.restoreConversation?.(archivedId)
										if (!restored) continue
										unblockRestoredConversation(restored.id)
										upsertConversation(restored)
										archived.remove(restored.id)
									} catch (error) {
										failure ??= error
									}
								}
								if (failure) throw failure
							})
						},
					}
				: undefined,
		})
		archiveNoticeId.current = mine.id
	}
	// A conversation that came back no longer belongs to the archive notice: the count follows,
	// and a notice with nothing left to undo goes away.
	const withdrawFromArchiveNotice = (id: string) => {
		const before = archiveBatch.current
		if (!before) return
		const after = removeFromArchiveBatch(before, id, Date.now())
		if (after === before) return
		archiveBatch.current = after
		// A notice that is gone (timed out, closed, replaced by another) is not brought back.
		if (after && archiveNoticeId.current) showArchiveNotice(after)
		else if (!after && archiveNoticeId.current) dismissNotice(archiveNoticeId.current)
		if (!after) archiveNoticeId.current = ''
	}
	const archiveConversation = async (value: ConversationView, report = true) => {
		if (!api.removeConversation) throw new Error('Conversation removal is unavailable.')
		const result = await api.removeConversation(value.id)
		if (result.sessionId !== value.id || result.removed !== true)
			throw new Error('Conversation removal was not confirmed. Try again.')
		if (!result.archived) return false
		archived.add(value)
		// The row added here does not say whether this engine can delete it; the host's answer does.
		if (api.deleteConversation) archived.refresh()
		// Archiving again while the notice is up merges into it: one notice, one Undo for all.
		if (report)
			showArchiveNotice(
				addToArchiveBatch(archiveBatch.current, value.id, Date.now(), ARCHIVE_UNDO_MS),
			)
		return true
	}
	const restoreConversation = async (value: ConversationView) => {
		const restored = await api.restoreConversation?.(value.id)
		if (!restored) return false
		unblockRestoredConversation(restored.id)
		upsertConversation(restored)
		archived.remove(restored.id)
		withdrawFromArchiveNotice(restored.id)
		return true
	}
	// A row's Restore in the archived view: the conversation returns to Recents and its project.
	const restoreArchivedConversation = (value: ConversationView) => {
		if (restoringArchived || !api.restoreConversation) return
		setRestoringArchived(value.id)
		void act(async () => {
			try {
				const restored = await restoreConversation(value)
				if (restored) {
					setArchivedPreview((current) => (current?.view.id === value.id ? undefined : current))
				}
			} finally {
				setRestoringArchived('')
			}
		})
	}
	// A row's Archive button: with an Undo path there is nothing to confirm, so it archives at once.
	const archiveConversationNow = (value: ConversationView, trigger: HTMLElement | null) => {
		if (context.current.frozen || value.palId || !api.removeConversation) return
		if (!api.restoreConversation) return requestConversationRemoval(value, trigger)
		void act(() => confirmedRemoval(() => archiveConversation(value)))
	}
	const requestProjectRemoval = (value: ProjectView, trigger: HTMLElement | null) => {
		if (context.current.frozen || value.palId || value.isChat || !api.removeProject) return
		projectRemovalTrigger.current = trigger
		setRemovingProject(value)
	}
	const requestProjectRename = (value: ProjectView, trigger: HTMLElement | null) => {
		if (context.current.frozen || value.palId || value.isChat || !api.renameProject) return
		projectRenameTrigger.current = trigger
		setRenamingProject(value)
	}
	const removeProject = async (value: ProjectView) => {
		if (!api.removeProject) throw new Error('Removing a project is unavailable.')
		const result = await api.removeProject(value.id)
		if (result.projectId !== value.id)
			throw new Error('Removing the project was not confirmed. Try again.')
		const readd = result.readdToken
		const restore = api.restoreProject
		notify(removalNotice(value.name, result.trust), {
			tone: 'success',
			timeoutMs: readd && restore ? 10_000 : result.trust.state === 'removed' ? undefined : 10_000,
			action:
				readd && restore
					? {
							label: 'Add it again',
							onClick: () =>
								void act(async () => {
									const generation = ++navigation.current
									await adoptPicked(await restore(readd), generation)
								}),
						}
					: undefined,
		})
	}
	const projectRemovalReturnFocus = () =>
		projectRemovalTrigger.current?.isConnected
			? projectRemovalTrigger.current
			: (document.getElementById('settings-content') ??
				document.querySelector<HTMLElement>('.sidebar-new-conversation'))
	const removalReturnFocus = () =>
		removalTrigger.current?.isConnected
			? removalTrigger.current
			: document.querySelector<HTMLElement>('.sidebar-new-conversation')
	const confirmedRemoval = async (action: () => Promise<unknown>) => {
		if (context.current.frozen) throw new Error('Wait for this conversation to finish moving.')
		const pending = Promise.resolve().then(action)
		operations.current.add(pending)
		try {
			await pending
		} finally {
			operations.current.delete(pending)
		}
	}
	const conversationActionInput = (view: ConversationView): ConversationActionInput => {
		const owner = projects.find((item) => item.id === view.projectId)
		const isPal = Boolean(view.palId || owner?.palId)
		const state = view.id === sessionId ? thread : (threads[view.id] ?? emptyThread())
		// A thread read from the journal (or the one on screen) is this window's own record. For any
		// other row this window holds at most the events it happened to see, so what main says about
		// the row stands in: a conversation can have a reply this window never loaded.
		const loaded = view.id === sessionId ? !historyPending : loadedHistory.current.has(view.id)
		const threadReply = lastReplyText(state.messages)
		const hasReply = loaded
			? threadReply !== undefined
			: threadReply !== undefined || !!view.replied
		const work =
			isPal || (view.harness && view.harness !== 'namzu')
				? ({ state: 'unavailable' } as const)
				: freshBackgroundWorkStatus(backgroundWork[view.id])
		return {
			view,
			isPal,
			running: state.running,
			queued: state.queued.length,
			permissions: state.permissions.length,
			backgroundRunning: work.state === 'known' ? work.runningCount : 0,
			hasMessages: state.messages.length > 0 || (!loaded && hasReply),
			hasReply,
			loaded,
			replyReadable: threadReply !== undefined,
			hasProjectPath: Boolean(owner && !owner.isChat && !owner.palId && owner.path),
			unread: unreadConversations.has(view.id),
			editorLabel: editors[0]?.label,
			canMoveRight: group.tabs.length > 1,
			can: {
				rename: Boolean(api.renameConversation),
				pin: Boolean(api.setConversationPinned),
				fork: Boolean(api.forkConversation),
				sideChat: Boolean(api.askSideChat) && view.id === sessionId,
				markdown: Boolean(api.conversationMarkdown),
				copy: Boolean(window.namzu?.copyText),
				archive: Boolean(api.removeConversation),
				moveRight: true,
				moveWindow: true,
				openIn: Boolean(api.openProjectPath),
				unread: Boolean(api.setConversationUnread),
			},
		}
	}
	const runSidebarBatch = async (action: ConversationBatchAction, rows: ConversationView[]) => {
		await act(() =>
			confirmedRemoval(async () => {
				const archivedIds: string[] = []
				let succeeded = 0
				let running = 0
				let other = 0
				for (const view of rows) {
					const input = conversationActionInput(view)
					const live = threadsRef.current[view.id]
					const activity = live
						? {
								...input,
								running: live.running,
								queued: live.queued.length,
								permissions: live.permissions.length,
							}
						: input
					if (action === 'archive' && archiveBlockedReason(activity)) {
						if (activity.running && activity.permissions === 0) running += 1
						else other += 1
						continue
					}
					try {
						if (input.isPal || context.current.frozen) throw new Error('Conversation unavailable.')
						if (action === 'archive' && api.restoreConversation) {
							if (!(await archiveConversation(view, false))) {
								other += 1
								continue
							}
							archivedIds.push(view.id)
						} else if (action === 'restore') {
							if (!(await restoreConversation(view))) {
								other += 1
								continue
							}
						} else if (action === 'pin' || action === 'unpin') {
							const next = await api.setConversationPinned?.(view.id, action === 'pin')
							if (!next) throw new Error('Pin change was not confirmed.')
							upsertConversation(next)
						} else {
							throw new Error('Conversation action was not confirmed.')
						}
						succeeded += 1
					} catch {
						other += 1
					}
				}
				const message = conversationBatchMessage(action, succeeded, running, other)
				if (archivedIds.length > 0) {
					let batch = archiveBatch.current
					const now = Date.now()
					for (const id of archivedIds) batch = addToArchiveBatch(batch, id, now, ARCHIVE_UNDO_MS)
					if (batch) showArchiveNotice(batch, message)
				} else notify(message, { tone: running || other ? 'warning' : 'success' })
			}),
		)
	}
	// An edit card names the path the tool wrote; the host maps it to the project's own path.
	const openChangedFile = (path: string) => {
		if (!projectFiles) return
		void projectFiles.resolve([path]).then((found) => {
			const hit = found.get(path)
			if (hit) projectFiles.open(hit.path, hit.line)
			else notify('That file is not in this project.', { tone: 'warning' })
		})
	}
	// The host already confirmed a working-tree path is inside the folder, so there is no link to look up.
	const openWorkingTreeFile = (path: string) => projectFiles?.open(path)
	const openWorkingTreeFileInEditor = (path: string) => {
		if (!filesProjectId || !api.openProjectPath) return
		void act(() => api.openProjectPath?.(filesProjectId, path, 'editor') ?? Promise.resolve())
	}
	const showWorkingTreeFileInFolder = (path: string) => {
		if (!filesProjectId || !api.openProjectPath) return
		void act(() => api.openProjectPath?.(filesProjectId, path, 'file-manager') ?? Promise.resolve())
	}
	const openChangedFileInEditor = (path: string) => {
		if (!projectFiles || !api.openProjectPath) return
		void projectFiles.resolve([path]).then((found) => {
			const hit = found.get(path)
			if (hit && filesProjectId)
				void act(
					() =>
						api.openProjectPath?.(filesProjectId, hit.path, 'editor', hit.line) ??
						Promise.resolve(),
				)
			else notify('That file is not in this project.', { tone: 'warning' })
		})
	}
	const openFork = async (view: ConversationView, before?: ForkPrompt) => {
		const copy = await api.forkConversation?.(view.id, before)
		if (!copy) return
		const { composerText, ...fork } = copy
		if (composerText !== undefined) {
			draftsRef.current[fork.id] = composerText
			setDrafts((all) => ({ ...all, [fork.id]: composerText }))
		}
		upsertConversation(fork)
		await openConversation(fork)
	}
	const copyToClipboard = async (text: string, done: string) => {
		await copyPlainText(text)
		notify(done, { tone: 'success' })
	}
	const runConversationAction = (
		id: ConversationActionId,
		view: ConversationView,
		trigger: HTMLElement | null,
	) => {
		if (context.current.frozen) return
		const state = view.id === sessionId ? thread : (threads[view.id] ?? emptyThread())
		switch (id) {
			case 'rename':
				if (!api.renameConversation) return
				renameTrigger.current = trigger
				setRenamingConversation(view)
				return
			case 'pin':
				if (!api.setConversationPinned) return
				void act(async () => {
					const next = await api.setConversationPinned?.(view.id, !view.pinned)
					if (!next) return
					upsertConversation(next)
					notify(next.pinned ? 'Conversation pinned.' : 'Conversation unpinned.', {
						tone: 'success',
						action: {
							label: 'Undo',
							onClick: () =>
								void act(async () => {
									const back = await api.setConversationPinned?.(view.id, !next.pinned)
									if (back) upsertConversation(back)
								}),
						},
					})
				})
				return
			case 'mark-unread':
				if (!api.setConversationUnread) return
				void act(() => setConversationUnread(view.id, !unreadConversations.has(view.id)))
				return
			case 'fork':
				if (!api.forkConversation) return
				void act(() => openFork(view))
				return
			case 'side-chat':
				if (api.askSideChat && view.id === sessionId)
					setSideChat({ sessionId, question: '', key: crypto.randomUUID() })
				return
			case 'copy-reply': {
				const text = lastReplyText(state.messages)
				if (text === undefined) return
				void act(() => copyToClipboard(text, 'Reply copied.'))
				return
			}
			case 'copy-markdown':
				if (!api.conversationMarkdown) return
				void act(async () => {
					const result = await api.conversationMarkdown?.(view.id)
					if (!result) return
					if (result.truncated)
						throw new Error(
							'This conversation is too large to copy. The limit is 4 MB, so nothing was copied.',
						)
					await copyToClipboard(result.markdown, 'Conversation copied as text.')
				})
				return
			case 'copy-id':
				void act(() => copyToClipboard(view.id, 'Copied to clipboard.'))
				return
			case 'copy-path': {
				const owner = projects.find((item) => item.id === view.projectId)
				if (owner?.path)
					void act(() => copyToClipboard(owner.path, 'Folder location copied to clipboard.'))
				return
			}
			case 'open-editor':
			case 'open-file-manager':
			case 'open-terminal': {
				if (!api.openProjectPath) return
				const target =
					id === 'open-editor' ? 'editor' : id === 'open-file-manager' ? 'file-manager' : 'terminal'
				// The empty path is the project folder itself.
				void act(() => api.openProjectPath?.(view.projectId, '', target) ?? Promise.resolve())
				return
			}
			case 'move-right':
				if (group.tabs.length > 1) onSplit(group.id, view.id, 'right')
				return
			case 'move-window':
				onDetach(group.id, view.id)
				return
			case 'archive':
				requestConversationRemoval(view, trigger)
				return
		}
	}
	const tabActions: ConversationTabActions = {
		mac: macPlatform,
		input: conversationActionInput,
		run: runConversationAction,
	}
	// A row that is only remembered (its project has not listed it yet) has nothing to act on: it
	// does nothing for the moments until its project lists it, rather than fail against it.
	const isListed = (view: ConversationView) => conversations.some((item) => item.id === view.id)
	// It is carried out once the project lists the row, or says so if the row turns out not to be there.
	const afterListed = (view: ConversationView, run: (live: ConversationView) => void) => {
		sidebarTouched.current = true
		waitingToOpen.current = { view, collection: 'projects', navigation: null, run }
		setWaitingTick((value) => value + 1)
	}
	const sidebarRowActions: ThreadRowActions = {
		mac: macPlatform,
		input: conversationActionInput,
		run: (id, view, trigger) => {
			if (!isListed(view))
				return afterListed(view, (live) =>
					id === 'archive'
						? archiveConversationNow(live, null)
						: runConversationAction(id, live, null),
				)
			return id === 'archive'
				? archiveConversationNow(view, trigger)
				: runConversationAction(id, view, trigger)
		},
		archive: api.removeConversation
			? (view, trigger) => {
					if (isListed(view)) return archiveConversationNow(view, trigger)
					afterListed(view, (live) => archiveConversationNow(live, null))
				}
			: undefined,
		pin: api.setConversationPinned
			? (view) => {
					if (isListed(view)) return runConversationAction('pin', view, null)
					afterListed(view, (live) => runConversationAction('pin', live, null))
				}
			: undefined,
		loadGit: api.projectGit,
	}
	// The key handler is registered once per state change; it reads the latest runner here.
	// Returns whether the chord meant something here, so an inert chord stays the browser's.
	const shortcutRunner = useRef<(id: ConversationActionId) => boolean>(() => false)
	shortcutRunner.current = (id) => {
		const view = conversations.find((item) => item.id === sessionId)
		if (!view || palConversation || loading || restoringTabs || railSection !== null) return false
		const input = conversationActionInput(view)
		const entry = conversationActionGroups(input)
			.flat()
			.find((item) => item.id === id)
		if (!entry) return false
		if (entry.reason) {
			notify(entry.reason, { tone: 'warning' })
			return true
		}
		runConversationAction(
			id,
			view,
			document.activeElement instanceof HTMLElement ? document.activeElement : null,
		)
		return true
	}
	const openPal = async (value: PalView) => {
		const remembered = warmPalConversation(
			value.id,
			projects,
			conversations,
			context.current.group.tabs,
			(view) =>
				palCatalogueActivity.current.current(value.id) &&
				Boolean(warmSessions.current.read(view.id, view.projectId)),
		)
		if (remembered) {
			setLoading(false)
			return openConversation(remembered)
		}
		// Knowing the latest target does not admit a closed tab. Canonical opening
		// and a fresh history/metadata read still run, without rediscovering the Pal.
		const target = palCatalogueActivity.current.confirmedCurrent(value.id)
			? latestPalConversation(value.id, projects, conversations)
			: undefined
		if (target) {
			setLoading(false)
			return openConversation(target)
		}
		abandonTabRestore()
		const generation = ++navigation.current
		setPalScreen(undefined)
		setLoading(true)
		let loadingGeneration = generation
		try {
			const activity = palCatalogueActivity.current.ticket(value.id)
			const opened = await api.openPal(value.id)
			if (removedPals.current.has(value.id)) throw new Error('This Pal has been deleted.')
			palCatalogueActivity.current.confirm(value.id, activity)
			upsertPal(opened.pal)
			updateProject(opened.project)
			setConversations((all) => [
				...all.filter((item) => item.projectId !== opened.project.id),
				...opened.conversations,
			])
			if (generation !== navigation.current) return
			setPalsPage(false)
			setRailSection(null)
			setSideOpen(false)
			setJobsOpen(false)
			setProjectId(opened.project.id)
			setSessionId('')
			let latest = [...opened.conversations].sort(compareConversationRecency)[0]
			if (!latest) {
				// Claim an owned conversation without starting inference or its computer.
				const created = await api.newConversation(opened.project.id)
				latest = created
				setConversations((all) => [created, ...all.filter((item) => item.id !== created.id)])
				setThreads((all) => ({ ...all, [created.id]: emptyThread() }))
				if (generation !== navigation.current) return
			}
			const opening = openConversation(latest)
			loadingGeneration = navigation.current
			await opening
		} finally {
			if (loadingGeneration === navigation.current) setLoading(false)
		}
	}
	/** The open conversation when nothing was ever said, typed or run in it; otherwise nothing. */
	const untouchedConversation = (): string | undefined => {
		const view = conversations.find((item) => item.id === sessionId)
		const owned = threads[sessionId]
		if (
			!view ||
			view.palId ||
			view.title !== 'New conversation' ||
			owned?.messages.length ||
			owned?.running ||
			owned?.queued.length ||
			owned?.permissions.length ||
			draftsRef.current[sessionId]?.trim()
		)
			return undefined
		return view.id
	}
	/**
	 * Starts the new Pal's own host and shows it. The Pal already exists: a slow or failed start never
	 * undoes it, never holds the saving state, and is cancelled or retried from the notice.
	 */
	const beginOpeningPal = async (saved: PalView, blank?: string) => {
		const run = ++openingRun.current
		setPalOpening({ palId: saved.id, name: saved.name, startedAt: Date.now() })
		try {
			await openPal(saved)
		} catch (failure) {
			if (run === openingRun.current)
				setPalOpening({
					palId: saved.id,
					name: saved.name,
					startedAt: Date.now(),
					failure: plainErrorText(failure, 'open this Pal'),
				})
			return
		}
		if (run === openingRun.current) setPalOpening(undefined)
		// An empty, untouched "New conversation" would stay open beside the new Pal for no reason.
		if (blank && context.current.group.tabs.includes(blank))
			await onAction({
				kind: 'close',
				groupId: context.current.group.id,
				tabId: blank,
			}).catch(() => undefined)
	}
	// A start that failed is told on the Pals page; once the person is elsewhere it is old news.
	useEffect(() => {
		if (!palsPage && palOpening?.failure) setPalOpening(undefined)
	}, [palsPage, palOpening])
	// "Opening…" is true until the Pal can be seen, not until every background read behind it ends:
	// once its conversation is on screen the label goes, and the composer opens when it is ready.
	useEffect(() => {
		if (!palOpening || palOpening.failure || palsPage) return
		const shown = conversations.find((item) => item.id === sessionId)
		if (shown?.palId === palOpening.palId) setPalOpening(undefined)
	}, [palOpening, palsPage, sessionId, conversations])
	const cancelOpeningPal = () => {
		openingRun.current += 1
		navigation.current += 1
		setLoading(false)
		setPalOpening(undefined)
	}
	const savePal = (value: PalCreateInput, id?: string) =>
		new Promise<void>((resolve) => {
			// Synchronous: a second submit before the next render must not start a second save.
			const started = savingPal.current.run(async () => {
				try {
					await saveOnce(value, id)
				} finally {
					resolve()
				}
			})
			if (!started) resolve()
		})
	const saveOnce = async (value: PalCreateInput, id?: string) => {
		setPalsSaving(true)
		setPalsError('')
		let created: PalView | undefined
		let blank: string | undefined
		try {
			const editing = editingPal
			if (id && (!editing || editing.id !== id))
				throw new Error('Open this Pal’s customization again.')
			const others = pals.filter((item) => item.id !== id).map((item) => item.name)
			if (isDuplicatePalName(value.name, others))
				throw new Error(duplicatePalNameMessage(value.name, others))
			const saved = id
				? await api.updatePal(id, editing?.revision ?? 0, value)
				: await api.createPal(value)
			palCatalogueActivity.current.changed(saved.id)
			upsertPal(saved)
			setEditingPal(undefined)
			setCreatingPal(false)
			// Editing stays in the current conversation; its model choice is local.
			if (!id) {
				created = saved
				blank = untouchedConversation()
			}
		} catch (failure) {
			setPalsError(errorText(failure, 'create the Pal'))
		} finally {
			setPalsSaving(false)
		}
		// After the saving state is released, so the dialog and every control stay usable meanwhile.
		if (created) void beginOpeningPal(created, blank)
	}
	// The scheduler of the read loop that runs now; its `parked` says the computer is not set up.
	// Cleared when that loop ends, so a Pal that was left never holds a wake-up for another.
	const computerReadLoop = useRef<{ readonly parked: boolean } | undefined>(undefined)
	const setupPhase = palSetup.state?.phase
	useEffect(() => {
		if (!pal?.id || palsPage || pageOpen || project?.status !== 'ready') return
		// Explicit refresh invalidates a pending capture and starts a new read.
		void screenRefresh
		// A change in what setup says (started, finished, blocked) is a known reason to read again.
		void setupPhase
		const id = pal.id
		const epoch = computerReadEpoch.current
		let current = true
		// Chains the reads: slower after failures, and none at all while the computer is not set up.
		const scheduler = createComputerReadScheduler({ run: () => void read() })
		computerReadLoop.current = scheduler
		const read = async () => {
			let ready = false
			let failed = false
			// The computer said it is not set up: nothing here changes that, so the loop ends.
			let parked = false
			// Only a read that answered ends the back-off; a skipped read (hidden, pending) keeps it.
			let answered = false
			try {
				if (document.hidden) return
				if (controlPending.current || startingComputers.current.has(id)) return
				const computer = await api.palComputer(id)
				answered = true
				if (
					!current ||
					epoch !== computerReadEpoch.current ||
					controlPending.current ||
					startingComputers.current.has(id)
				)
					return
				setPalComputers((all) => ({ ...all, [id]: computer }))
				if (computer.status !== 'ready' || !computer.generation) {
					if (computer.status === 'unavailable') {
						if (computerNotSetUp(computer.status, computer.notice)) parked = true
						else failed = true
					}
					setPalScreens((all) => ({
						...all,
						[id]: { generation: computer.generation },
					}))
					return
				}
				const generation = computer.generation
				ready = true
				// The content route uses a persistent RFB stream. PNG captures are
				// only for the small card thumbnail while the chat is visible.
				if (palScreen?.palId === id && palScreen.activeTab === 'computer') return
				setPalScreens((all) => ({
					...all,
					[id]:
						all[id]?.generation === generation
							? { ...all[id], loading: !all[id]?.screen }
							: { generation, loading: true },
				}))
				try {
					await captureFlight.current?.catch(() => {})
					if (
						!current ||
						epoch !== computerReadEpoch.current ||
						controlPending.current ||
						startingComputers.current.has(id)
					)
						return
					const capture = api.palScreen(id, generation)
					captureFlight.current = capture
					let screen: PalScreenView
					try {
						screen = await capture
					} finally {
						if (captureFlight.current === capture) captureFlight.current = undefined
					}
					if (current && epoch === computerReadEpoch.current)
						setPalScreens((all) => ({ ...all, [id]: { generation, screen } }))
				} catch (failure) {
					ready = false
					failed = true
					if (current && epoch === computerReadEpoch.current)
						setPalScreens((all) => ({
							...all,
							[id]: {
								generation,
								loading: false,
								error: errorText(failure, 'show the Pal’s computer'),
							},
						}))
				}
			} catch (failure) {
				if (
					computerNotSetUp(
						'unavailable',
						failure instanceof Error ? failure.message : String(failure),
					)
				)
					parked = true
				else failed = true
				if (current && epoch === computerReadEpoch.current) {
					setPalComputers((all) => ({
						...all,
						[id]: { status: 'unavailable', notice: errorText(failure, 'show the Pal’s computer') },
					}))
					setPalScreens((all) => ({
						...all,
						[id]: { error: errorText(failure, 'show the Pal’s computer') },
					}))
				}
			} finally {
				if (current) {
					scheduler.settle({
						ready,
						watching:
							!document.hidden && palScreen?.palId === id && palScreen.activeTab === 'computer',
						failed,
						answered,
						parked,
					})
				}
			}
		}
		void read()
		return () => {
			current = false
			scheduler.stop()
			if (computerReadLoop.current === scheduler) computerReadLoop.current = undefined
		}
	}, [
		pal?.id,
		project?.status,
		palsPage,
		pageOpen,
		palScreen?.palId,
		palScreen?.activeTab,
		screenRefresh,
		setupPhase,
		api,
	])
	useEffect(() => {
		const wake = () => {
			if (!document.hidden) setScreenRefresh((value) => value + 1)
		}
		// Coming back to the window is when a person has just installed what was missing: a computer
		// that is not set up is read once then, and only then.
		const back = () => {
			if (computerReadLoop.current?.parked) wake()
		}
		document.addEventListener('visibilitychange', wake)
		window.addEventListener('focus', back)
		return () => {
			document.removeEventListener('visibilitychange', wake)
			window.removeEventListener('focus', back)
		}
	}, [])

	/** A Start on a set-up Windows PC ended without a running computer: say so once, plainly. */
	const noteStartFailure = (value: PalView, raw: string | undefined) => {
		const details = raw?.trim().slice(0, 400)
		setStartFailures((all) => ({ ...all, [value.id]: details ? { details } : {} }))
		notify(`${value.name}’s computer could not start`, { tone: 'error' })
	}
	const startPalComputer = async (value: PalView) => {
		if (startingComputers.current.has(value.id)) return
		startingComputers.current.add(value.id)
		setStartFailures((all) => {
			if (!(value.id in all)) return all
			const { [value.id]: _cleared, ...rest } = all
			return rest
		})
		computerReadEpoch.current += 1
		setScreenRefresh((value) => value + 1)
		setPalComputers((all) => ({
			...all,
			[value.id]: { status: 'stopped', notice: 'Starting the local computer…' },
		}))
		try {
			const computer = await api.startPalComputer(value.id)
			setPalComputers((all) => ({ ...all, [value.id]: computer }))
			setScreenRefresh((value) => value + 1)
			if (computer.status === 'unavailable' && setupActive.current) {
				noteStartFailure(value, computer.notice)
			}
		} catch (failure) {
			if (setupActive.current)
				noteStartFailure(value, errorText(failure, 'start the Pal’s computer'))
			setPalComputers((all) => ({
				...all,
				[value.id]: {
					status: 'unavailable',
					notice: errorText(failure, 'update the Pal’s computer'),
				},
			}))
		} finally {
			startingComputers.current.delete(value.id)
			setScreenRefresh((value) => value + 1)
		}
	}
	const setupAvailable = palSetup.state?.available === true
	// Until main has answered what this PC needs, an ordinary Start could skip setup altogether.
	const setupPending =
		api.palComputerSetup !== undefined &&
		(palSetup.state === undefined || palSetup.state.phase === 'checking')
	const refreshSetup = palSetup.refresh
	// The Pal panel asks again when it opens: the person may have changed this PC meanwhile.
	useEffect(() => {
		if (pal?.id && setupAvailable) void refreshSetup()
	}, [pal?.id, setupAvailable, refreshSetup])
	const handledSetupRun = useRef<number | undefined>(undefined)
	const startComputerRef = useRef(startPalComputer)
	startComputerRef.current = startPalComputer
	const setupCompleted = palSetup.state?.completed
	useEffect(() => {
		if (!palSetup.state) return
		// A run that finished before this window looked is not this window's to act on.
		if (handledSetupRun.current === undefined) {
			handledSetupRun.current = setupCompleted?.seq ?? 0
			return
		}
		if (!setupCompleted || setupCompleted.seq <= handledSetupRun.current) return
		handledSetupRun.current = setupCompleted.seq
		const target = pals.find((item) => item.id === setupCompleted.palId)
		if (setupCompleted.ranSetup)
			notify(target ? `${target.name}’s computer is ready` : 'The Pal computer is ready', {
				tone: 'success',
			})
		if (!target || target.paused) return
		if (startMessagesAfterSetup.current.delete(target.id)) void palStarts.start(target.id)
		else void startComputerRef.current(target)
	}, [palSetup.state, setupCompleted, pals, palStarts.start])
	const setupOutcome = palSetup.state?.outcome
	/** The row's own actions while this PC is being set up. */
	const onSetupAction = (kind: PalComputerRowAction) => {
		const setup = palSetup.state
		if (!pal || !setup) return
		if (kind === 'restart') void palSetup.restart()
		else if (kind === 'retry-start') void startComputerRef.current(pal)
		else if (kind === 'start') {
			if (setup.plan) void palSetup.run(setup.plan.id, pal.id)
		} else setSetupConsentPal(pal.id)
	}
	const onSetupAnswer = (agreed: boolean) => {
		const plan = palSetup.state?.plan
		setSetupConsentPal(null)
		if (agreed && plan && pal) void palSetup.run(plan.id, pal.id)
	}
	/** Start from a waiting message: it follows the same states as the Pal computer row. */
	const startFromMessages = (target: PalView) => {
		const setup = palSetup.state
		if (setupPending) return
		if (!setup?.available) return void palStarts.start(target.id)
		if (setup.running) return
		switch (setup.phase) {
			case 'image-only':
				if (setup.plan) {
					startMessagesAfterSetup.current.add(target.id)
					void palSetup.run(setup.plan.id, target.id)
				}
				return
			case 'needs-setup':
				setSetupConsentPal(target.id)
				void act(() => openPal(target))
				return
			case 'restart-pending':
			case 'blocked':
				void act(() => openPal(target))
				return
			default:
				return void palStarts.start(target.id)
		}
	}
	const openPalScreen = (value: PalView) => {
		if (palScreen?.palId === value.id && palScreen.activeTab === 'computer') return
		invalidateComputerInput()
		setJobsOpen(false)
		setSideOpen(false)
		setPalScreen({ palId: value.id, activeTab: 'computer' })
	}
	const showPalChat = useCallback(() => {
		if (!palScreen || palScreen.activeTab === 'chat') return
		invalidateComputerInput()
		setPalScreen({ ...palScreen, activeTab: 'chat' })
	}, [palScreen, invalidateComputerInput])

	const ownedConversations = pal ? conversations.filter((item) => item.palId === pal.id) : []
	const palBusy = ownedConversations.some((item) => {
		const owned = threads[item.id]
		return owned && (owned.running || owned.queued.length > 0 || owned.permissions.length > 0)
	})
	const palComputer = pal ? palComputers[pal.id] : undefined
	const palCanWork =
		!pal ||
		(!pal.paused &&
			palComputer?.status === 'ready' &&
			(!palComputer.control?.supported || palComputer.control.mode === 'pal'))
	const palCanChat = !pal || !pal.paused
	const computerCapture = pal ? palScreens[pal.id] : undefined
	const currentScreen =
		palComputer?.status === 'ready' && computerCapture?.generation === palComputer.generation
			? (computerCapture?.screen ?? null)
			: null
	const palWorkspace = !!pal && !palsPage && railSection === null
	const computerTabOpen = palWorkspace && palScreen?.palId === pal.id
	const computerPage = computerTabOpen && palScreen?.activeTab === 'computer'
	const setupRow = pal
		? palComputerRowView({
				palName: pal.name,
				setup: palSetup.state,
				consenting: setupConsentPal === pal.id,
				paused: pal.paused,
				...(startFailures[pal.id] ? { startFailure: startFailures[pal.id] } : {}),
			})
		: undefined
	const toastedSetupOutcome = useRef('')
	// The Pal computer row lives in the Pal's context card; it is on screen only while that card
	// is rendered (see setupRowVisible), and the person is looking at this window.
	const rowVisible = setupRowVisible({
		focused,
		palWorkspace,
		hasPal: !!pal,
		computerPage,
		palProfileOpen,
		computerProfileOpen,
		computerChat,
		floatingChatMinimized,
	})
	const shownSetupNote = rowVisible ? setupRow?.note : undefined
	const shownSetupAction = rowVisible ? setupRow?.action?.kind : undefined
	useEffect(() => {
		const key = setupOutcome ? JSON.stringify(setupOutcome) : ''
		if (key === toastedSetupOutcome.current) return
		toastedSetupOutcome.current = key
		const toast = setupOutcomeToast(
			setupOutcome,
			{ note: shownSetupNote, action: shownSetupAction },
			pal?.name,
		)
		if (toast) notify(toast.message, { tone: toast.tone })
	}, [setupOutcome, shownSetupNote, shownSetupAction, pal?.name])
	useEffect(() => {
		if (focused)
			onShellState({
				page:
					railSection === 'customize' || railSection === 'scheduled'
						? railSection
						: palsPage
							? 'pals'
							: computerPage
								? 'computer'
								: 'chat',
			})
	}, [focused, railSection, palsPage, computerPage, onShellState])
	const savePresentation = useCallback(() => {
		if (!sessionId || !context.current.group.tabs.includes(sessionId)) return
		const disclosureView = workDisclosureViewRef.current
		const pendingPosition = pendingPresentationScroll.current
		const position = pendingPosition?.sessionId === sessionId ? pendingPosition : undefined
		const workDisclosures =
			!palConversation &&
			disclosureView.sessionId === sessionId &&
			Object.keys(disclosureView.choices).length
				? disclosureView.choices
				: undefined
		// A transcript that is hidden or detached (a window closing, a pane being moved) reads as
		// scrolled to the top; that is not where the reader was, so the saved position is kept.
		const node = transcript.current
		const measured = Boolean(node?.isConnected && node.clientHeight > 0)
		const kept = measured ? null : readWorkspacePresentation(viewState, sessionId)
		writeWorkspacePresentation(viewState, sessionId, {
			palScreen,
			computerChat,
			floatingChatMinimized,
			palProfileOpen,
			computerProfileOpen,
			jobsOpen: detailsOpen,
			panelTab: hasPane(paneLayout, 'changes') ? 'changes' : 'jobs',
			follow: position?.follow ?? kept?.follow ?? follow.current,
			scrollTop:
				position?.scrollTop ?? (measured ? (node?.scrollTop ?? 0) : (kept?.scrollTop ?? 0)),
			workDisclosures,
		})
	}, [
		sessionId,
		palScreen,
		computerChat,
		floatingChatMinimized,
		palProfileOpen,
		computerProfileOpen,
		detailsOpen,
		paneLayout,
		palConversation,
	])
	writePresentation.current = savePresentation
	const onWorkDisclosureChange = useCallback(
		(owner: string, key: string, open: boolean) => {
			// A conversation started in this window has no saved view yet: it begins with no choices
			// rather than ignoring the click, or its work summary could not be opened until reopened.
			const held = workDisclosureViewRef.current
			const current = held.sessionId === owner ? held : { sessionId: owner, choices: {} }
			if (
				owner !== activeSession.current ||
				palConversation ||
				context.current.frozen ||
				current.choices[key] === open
			)
				return
			const next = {
				sessionId: owner,
				choices: chooseWorkDisclosure(current.choices, key, open),
			}
			if (next.choices === current.choices) return
			if (pendingPresentationScroll.current?.sessionId === owner)
				pendingPresentationScroll.current = null
			workDisclosureViewRef.current = next
			setWorkDisclosureView(next)
			try {
				writePresentation.current()
			} catch (failure) {
				showError(failure, 'save your view settings')
			}
		},
		[palConversation, showError],
	)
	useEffect(() => {
		if (frozen || openingHistory.current !== null) return
		try {
			savePresentation()
		} catch (failure) {
			showError(failure, 'save your view settings')
		}
	}, [frozen, savePresentation, showError])
	const chatMotion = useComputerChatMotion({
		enabled: computerPage,
		layout: computerChat,
		minimized: floatingChatMinimized,
		owner: pal?.id ?? projectId,
	})
	const setComputerChat = (next: React.SetStateAction<ComputerChatLayout>) => {
		retireComputerPendingInput()
		chatMotion.capture()
		setComputerChatState(next)
	}
	const setFloatingChatMinimized = (next: React.SetStateAction<boolean>) => {
		retireComputerPendingInput()
		chatMotion.capture()
		setFloatingChatMinimizedState(next)
	}
	const liveViewer = liveStream?.value
	const activeStream =
		liveStream?.palId === pal?.id && liveViewer?.generation === palComputer?.generation
			? (liveViewer ?? null)
			: null
	const livePalId = pal?.id
	const liveGeneration = palComputer?.generation
	const liveStatus = palComputer?.status
	useEffect(() => {
		invalidateComputerInput()
		if (!computerPage || !livePalId || liveStatus !== 'ready' || !liveGeneration) {
			setLiveStream(undefined)
			return
		}
		void streamRefresh
		const id = livePalId
		const generation = liveGeneration
		let current = true
		let viewer: PalComputerStreamView | undefined
		setLiveStream({ palId: id, loading: true })
		const open = async () => {
			try {
				if (!api.openPalComputerStream || !api.closePalComputerStream)
					throw new Error('Update the desktop app to enable live computer views.')
				viewer = await api.openPalComputerStream(id, generation)
				if (!current) {
					await api.closePalComputerStream(viewer.id)
					return
				}
				setLiveStream({ palId: id, value: viewer })
			} catch (failure) {
				if (current)
					setLiveStream({ palId: id, error: errorText(failure, 'show the Pal’s computer') })
			}
		}
		void open()
		return () => {
			current = false
			invalidateComputerInput()
			if (viewer)
				void api
					.closePalComputerStream?.(viewer.id)
					.catch((failure) => showError(failure, 'close the live view'))
		}
	}, [
		computerPage,
		livePalId,
		liveStatus,
		liveGeneration,
		streamRefresh,
		invalidateComputerInput,
		api,
		showError,
	])
	const computerOwner = useRef<{
		id?: string
		generation?: string
		mode?: string
		status?: ComputerState['status']
		streamId?: string
		navigation: number
		visible: boolean
	}>({ navigation: 0, visible: false })
	computerOwner.current = {
		id: pal?.id,
		generation: palComputer?.generation,
		mode: palComputer?.control?.mode,
		status: palComputer?.status,
		streamId: activeStream?.id,
		navigation: navigation.current,
		visible: computerPage && focused && !frozen,
	}
	const keyboardOwners = useRef(new ComputerKeyboardOwners())
	const inputQueue = useRef<ComputerInputQueue | null>(null)
	if (!inputQueue.current)
		inputQueue.current = new ComputerInputQueue(async (action, owner) => {
			if (action.type === 'release_keys') {
				keyboardOwners.current.assertRelease(action.keyboardId, owner)
				if (!api.palComputerInput) throw new ComputerInputRetiredError()
				// Focus loss retires new input, but cleanup still targets only its captured
				// allocation/lifetime. Main, runtime and guest keep their authority fences.
				await api.palComputerInput(owner.id, owner.generation, action)
				return
			}
			const current = computerOwner.current
			if (
				!computerInputOwnerMatches(owner, {
					...current,
					viewEpoch: computerInputViewEpoch.current,
				}) ||
				navigation.current !== owner.navigation ||
				!current.visible ||
				current.status !== 'ready' ||
				!current.streamId ||
				current.streamId !== computerInputReadyStream.current ||
				current.mode !== 'operator' ||
				!document.hasFocus() ||
				!paneRoot.current?.contains(document.activeElement) ||
				!context.current.focused ||
				context.current.frozen ||
				!computerSurfaceOwnsFocus(document.activeElement) ||
				!api.palComputerInput
			)
				throw new ComputerInputRetiredError()
			await api.palComputerInput(owner.id, owner.generation, action)
		})
	const computerInputQueue = inputQueue.current
	const releaseComputerKeyboard = async (keyboardId: string): Promise<void> => {
		const owner = keyboardOwners.current.owner(keyboardId)
		if (!owner) return
		try {
			await computerInputQueue.enqueue({ type: 'release_keys', keyboardId }, owner)
		} finally {
			keyboardOwners.current.retire(keyboardId, owner)
		}
	}
	const changeComputerControl = async (takeOver: boolean) => {
		const id = pal?.id
		const generation = palComputer?.generation
		const viewGeneration = navigation.current
		const viewEpoch = computerInputViewEpoch.current
		const operation = takeOver ? api.takeOverPalComputer : api.returnPalComputerControl
		if (!id || !generation || !operation || controlPending.current) return
		controlPending.current = true
		computerReadEpoch.current += 1
		setScreenRefresh((value) => value + 1)
		setControlBusy(true)
		try {
			await computerInputQueue.flush()
			await captureFlight.current?.catch(() => {})
			if (
				computerOwner.current.id !== id ||
				computerOwner.current.generation !== generation ||
				computerOwner.current.navigation !== viewGeneration ||
				navigation.current !== viewGeneration ||
				computerInputViewEpoch.current !== viewEpoch ||
				!computerOwner.current.visible
			)
				throw new Error('The computer view changed. Open it again to change control.')
			const state = await operation(id, generation)
			setPalComputers((all) => ({ ...all, [id]: state }))
			setScreenRefresh((value) => value + 1)
		} finally {
			controlPending.current = false
			setControlBusy(false)
			setScreenRefresh((value) => value + 1)
		}
	}
	const sendComputerInput = (action: PalComputerInput): Promise<void> => {
		if (action.type === 'release_keys') return releaseComputerKeyboard(action.keyboardId)
		const owner = { ...computerOwner.current }
		if (
			!document.hasFocus() ||
			!context.current.focused ||
			context.current.frozen ||
			!paneRoot.current?.contains(document.activeElement) ||
			!computerSurfaceOwnsFocus(document.activeElement)
		)
			return Promise.reject(new ComputerInputRetiredError())
		if (
			!owner.id ||
			!owner.generation ||
			!owner.visible ||
			owner.status !== 'ready' ||
			!owner.streamId ||
			owner.streamId !== computerInputReadyStream.current ||
			owner.mode !== 'operator' ||
			controlPending.current ||
			!api.palComputerInput
		)
			return Promise.reject(new Error('Take over this computer before sending input.'))
		const captured = {
			id: owner.id,
			generation: owner.generation,
			navigation: owner.navigation,
			viewEpoch: computerInputViewEpoch.current,
		}
		try {
			keyboardOwners.current.capture(action, captured)
		} catch (error) {
			return Promise.reject(error)
		}
		const sequence = ++inputSequence.current
		setInputBusy(true)
		const operation = computerInputQueue.enqueue(action, captured)
		void operation
			.finally(() => {
				if (sequence === inputSequence.current) {
					setInputBusy(false)
				}
			})
			.catch(() => {})
		return operation
	}

	const togglePalPaused = (value: PalView) =>
		void act(async () => {
			upsertPal(await api.updatePal(value.id, value.revision, { paused: !value.paused }))
		})
	const openPalInbox = (palName: string) => {
		const matches = pals.filter((item) => item.name === palName)
		const target = matches[0]
		if (!target) return
		if (matches.length > 1) {
			notify(`More than one Pal is called ${palName}. Open the one you meant from the sidebar.`, {
				tone: 'warning',
			})
			return
		}
		setPendingPalInbox(target.id)
		void act(() => openPal(target))
	}

	// Only the newest message to a Pal in the open conversation asks to start it.
	const newestPalSends = useMemo(() => {
		const newest = new Map<string, string>()
		for (const send of palMessageSends(thread.timeline, thread)) newest.set(send.name, send.id)
		return newest
	}, [thread])
	// Rebuilt each render: only the few lines that say "sent to a Pal" read it.
	const palStartControls = ((): PalStartControls | undefined => {
		if (!palStarts.enabled) return undefined
		const byName = (name: string) => {
			const matches = pals.filter((item) => item.name === name)
			return matches.length === 1 ? matches[0] : undefined
		}
		return {
			card: (name, sendId) => {
				const target = byName(name)
				if (!target || newestPalSends.get(name) !== sendId) return { kind: 'none' }
				return setupStartCard(
					name,
					palSetup.state,
					palStartCard(
						name,
						target.paused,
						withoutDockerHelp(palStarts.entries[target.id], palSetup.state),
					),
				)
			},
			onStart: (name) => {
				const target = byName(name)
				if (target) startFromMessages(target)
			},
			onNotNow: (name) => {
				const target = byName(name)
				if (target) palStarts.dismiss(target.id)
			},
			onOpenPal: (name) => {
				const target = byName(name)
				if (!target) return
				// The run wrote to a conversation this window has not listed yet.
				palCatalogueActivity.current.changed(target.id)
				void act(() => openPal(target))
			},
			onResume: (name) => {
				const target = byName(name)
				if (target) {
					togglePalPaused(target)
					void palStarts.refresh(target.id)
				}
			},
		}
	})()

	const palContextProps: PalContextProps | null = pal
		? {
				pal,
				status: pal.paused
					? 'paused'
					: palComputer?.control?.mode === 'operator'
						? 'operator'
						: palBusy
							? thread.permissions.length
								? 'approval'
								: 'working'
							: project?.status !== 'ready'
								? 'offline'
								: 'idle',
				computer: {
					name: `${pal.name}’s computer`,
					workspace: pal.workspace,
					status:
						palComputer?.status === 'ready'
							? 'ready'
							: !palComputer || palComputer.notice === 'Starting the local computer…'
								? 'connecting'
								: 'error',
					// The same test that parks the read loop, so a parked loop always has its card; where
					// setup is offered, its row is the surface instead.
					setupMissing:
						!setupAvailable && computerNotSetUp(palComputer?.status ?? '', palComputer?.notice),
					podmanStopped: computerPodmanStopped(palComputer?.notice),
					setup: setupRow,
					screen: currentScreen,
					loading: computerCapture?.loading,
					notice: presentComputerNotice(
						palComputer?.notice ??
							(palComputer?.status === 'stopped'
								? 'Start your Pal’s local computer to use apps and tools.'
								: undefined),
						{ setupRan: palSetup.state?.phase === 'ready' },
					),
				},
				hostComputer: humanComputer,
				activity: palRecentActivity(thread),
				outputs: changes
					? [
							{
								id: sessionId,
								label: `${changes} changed ${changes === 1 ? 'file' : 'files'}`,
								content: (
									<ChangesPanel
										tools={thread.tools}
										dark={
											appearance === 'dark' ||
											(appearance === 'system' &&
												window.matchMedia('(prefers-color-scheme: dark)').matches)
										}
									/>
								),
							},
						]
					: [],
				tasks: thread,
				onCustomize: () => showPalEditor(pal),
				onCommunication: sessionId
					? (trigger) => {
							communicationTrigger.current = trigger
							setCommunicationOwner({ palId: pal.id, sessionId })
						}
					: undefined,
				customizeDisabled: palBusy || palsSaving,
				onPause: () => togglePalPaused(pal),
				pauseDisabled: palBusy || palsSaving,
				waiting: setupWaitingLine(
					pal.name,
					palSetup.state,
					palWaitingLine(
						pal.name,
						pal.paused,
						withoutDockerHelp(palStarts.entries[pal.id], palSetup.state),
					),
				),
				onWaitingAction: (action) => {
					if (action === 'resume') {
						togglePalPaused(pal)
						void palStarts.refresh(pal.id)
					} else startFromMessages(pal)
				},
				onSetupAction,
				onSetupAnswer,
				onDismissWaiting: () => palStarts.clearFailure(pal.id),
				onStartComputer: pal.paused || setupPending ? undefined : () => void startPalComputer(pal),
				onOpenComputer: () => void openPalScreen(pal),
				onStopComputer:
					palComputer?.status === 'ready' || palComputer?.requiresStop
						? () =>
								void act(async () => {
									computerReadEpoch.current += 1
									try {
										const stopped = await api.stopPalComputer(pal.id)
										setPalComputers((all) => ({ ...all, [pal.id]: stopped }))
									} finally {
										setScreenRefresh((value) => value + 1)
									}
								})
						: undefined,
				stopComputerDisabled: palBusy || controlBusy || inputBusy,
			}
		: null

	const navigateHistory = async (direction: -1 | 1) => {
		if (historyBusy.current) return
		const index = navigationHistory.index + direction
		const destination = navigationHistory.entries[index]
		if (!destination) return
		historyBusy.current = true
		setHistoryLoading(true)
		const key =
			destination.view === 'scheduled'
				? 'scheduled'
				: `${destination.projectId}/${destination.sessionId}`
		historyReplay.current = key
		const generation = navigation.current + 1
		try {
			if (destination.view === 'scheduled') {
				setScheduledFocus(undefined)
				openScheduled()
			} else if (destination.sessionId) {
				const view = conversations.find(
					(item) => item.id === destination.sessionId && item.projectId === destination.projectId,
				)
				if (!view) throw new Error('This conversation is no longer available.')
				await openConversation(view)
			} else {
				abandonTabRestore()
				navigation.current += 1
				invalidateComputerInput()
				setPalScreen(undefined)
				setProjectId(destination.projectId)
				setSessionId('')
				setRailSection(null)
				setPalsPage(false)
				setSideOpen(false)
			}
			if (generation === navigation.current) {
				setNavigationHistory((previous) => ({ ...previous, index }))
				setJobsOpen(false)
			}
		} catch (failure) {
			if (historyReplay.current === key) historyReplay.current = null
			throw failure
		} finally {
			if (generation !== navigation.current) historyReplay.current = null
			historyBusy.current = false
			setHistoryLoading(false)
		}
	}
	// Opens the sidebar (its drawer when the window is narrow) on the archived list and moves focus there.
	const showArchivedConversations = () => {
		setArchiveView('archived')
		revealSidebar('[data-archive-list]')
	}
	const revealSidebar = (selector: string) => {
		setSideOpen(window.matchMedia('(max-width: 767px)').matches)
		setSideCollapsed(false)
		viewState.setItem('namzu.sidebar-collapsed', 'false')
		requestAnimationFrame(() =>
			document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }),
		)
	}
	const showSpaces = () => {
		abandonTabRestore()
		navigation.current += 1
		setPalScreen(undefined)
		setPalsPage(false)
		setRailSection('spaces')
		revealSidebar('[data-project-group] .project-row')
	}
	/**
	 * Settings is a dialog over the app; `settings/<section>` is its route and a search result adds a
	 * target row. A section asked for wins; with none, it opens on the one visited last, and an open
	 * dialog stays where it is. Nothing behind it changes.
	 */
	const openSettings = (section?: SettingsSection, focusId?: string) => {
		if (!settingsOpenRef.current) {
			const active = document.activeElement
			settingsOpener.current =
				active instanceof HTMLElement && active !== document.body ? active : null
			setSettingsSection(section ?? desktopSettings.settings?.lastSettingsSection ?? 'general')
			// Before the settings file has loaded the stored section is unknown: settle on it once it is.
			settingsSectionPending.current = !section && !desktopSettings.settings
		} else if (section) {
			setSettingsSection(section)
			settingsSectionPending.current = false
		}
		setSettingsFocus(focusId)
		setSettingsRequest((count) => count + 1)
		setSettingsOpen(true)
		setSideOpen(false)
	}
	const closeSettings = () => setSettingsOpen(false)
	/** Opens Customize on a tab: from the rail, a slash command, a link in a card, or Settings. */
	const openCustomize = (tab?: CustomizeTab) => {
		abandonTabRestore()
		navigation.current += 1
		setPalScreen(undefined)
		setPalsPage(false)
		if (tab) setCustomizeTab(tab)
		setRailSection('customize')
		setSettingsOpen(false)
		setSideOpen(false)
	}
	/** The Scheduled page replaces the conversation the way Customize does. */
	const openScheduled = () => {
		abandonTabRestore()
		navigation.current += 1
		setPalScreen(undefined)
		setPalsPage(false)
		setRailSection('scheduled')
		setSettingsOpen(false)
		setSideOpen(false)
	}
	const openCustomizeRef = useRef(openCustomize)
	openCustomizeRef.current = openCustomize
	const openScheduledRef = useRef(openScheduled)
	openScheduledRef.current = openScheduled
	const settingsReturnFocus = () =>
		settingsOpener.current?.isConnected && settingsOpener.current.getClientRects().length > 0
			? settingsOpener.current
			: input.current
	// The section shown is the one reopened next time, also after a restart.
	const storedSettingsSection = useRef(desktopSettings.settings?.lastSettingsSection)
	storedSettingsSection.current = desktopSettings.settings?.lastSettingsSection
	const changeDesktopSettings = desktopSettings.change
	// biome-ignore lint/correctness/useExhaustiveDependencies: a visit is the trigger; the stored value is read through its ref
	useEffect(() => {
		if (!settingsOpen || !desktopSettings.settings) return
		if (settingsSectionPending.current) {
			settingsSectionPending.current = false
			const stored = desktopSettings.settings.lastSettingsSection
			if (stored !== settingsSection) {
				setSettingsSection(stored)
				return
			}
		}
		if (storedSettingsSection.current !== settingsSection)
			void changeDesktopSettings({ lastSettingsSection: settingsSection })
	}, [settingsOpen, settingsSection, desktopSettings.settings])
	/** Home, from the rail or from the foot of a sidebar with no "New conversation" row: a new conversation. */
	const goHome = () => {
		if (!loading) void act(newConversation)
	}
	/** The confirmation for removing a project; while Settings is open it stacks inside that dialog. */
	const projectRemovalDialog = removingProject
		? (() => {
				const copy = projectRemovalCopy(removingProject)
				return (
					<ConfirmRemovalDialog
						key={`remove-project:${removingProject.id}`}
						title={copy.title}
						description={copy.description}
						actionLabel={copy.actionLabel}
						pendingLabel={copy.pendingLabel}
						onClose={() => setRemovingProject(undefined)}
						returnFocus={projectRemovalReturnFocus}
						onConfirm={() => confirmedRemoval(() => removeProject(removingProject))}
					/>
				)
			})()
		: null
	// While the sidebar is open its foot holds the rail's controls, and the rail is drawn only when the
	// sidebar is collapsed (or an overlay, in a narrow window). A control with the focus moves with it.
	const railDrawn = mobile || sideCollapsed
	const frameFocus = useRef<string | null>(null)
	useEffect(() => {
		const track = (event: FocusEvent) => {
			const control =
				event.target instanceof Element
					? event.target.closest<HTMLElement>('[data-frame-control]')
					: null
			frameFocus.current = control?.dataset.frameControl ?? null
		}
		document.addEventListener('focusin', track)
		return () => document.removeEventListener('focusin', track)
	}, [])
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the rail and the foot swap, and reads the focus then
	useEffect(() => {
		const key = frameFocus.current
		if (!key) return
		const active = document.activeElement
		const usable = (element: HTMLElement) =>
			element.getClientRects().length > 0 &&
			!element.closest('[inert]') &&
			getComputedStyle(element).visibility !== 'hidden'
		const candidates = [
			...document.querySelectorAll<HTMLElement>(`[data-frame-control="${key}"]`),
			// The sidebar has no second Home: its "New conversation" row leads to the same screen.
			...(key === 'home'
				? document.querySelectorAll<HTMLElement>('.sidebar-new-conversation')
				: []),
		]
		// Only a focus that has nowhere to stay moves: the control is gone, hidden or inert.
		if (active instanceof HTMLElement && active !== document.body && usable(active)) return
		candidates.find(usable)?.focus({ preventScroll: true })
	}, [railDrawn])
	const openSettingsRef = useRef(openSettings)
	openSettingsRef.current = openSettings
	// Settings > Skills > New skill: a new conversation that opens with the skill request in its box.
	const sessionIdRef = useRef(sessionId)
	sessionIdRef.current = sessionId
	const newConversationRef = useRef(newConversation)
	newConversationRef.current = newConversation
	useEffect(() => {
		const start = () => {
			pendingSeed.current = newSkillPrompt('')
			setSettingsOpen(false)
			void act(newConversationRef.current)
		}
		// The saved-skill card's link: Customize on the Skills tab.
		const openSkills = () => openCustomizeRef.current('skills')
		// Plugins, Add, Create with Namzu: the request waits in the box, unsent.
		const startPlugin = () => {
			setSettingsOpen(false)
			// An empty conversation with nothing typed in it takes the request, so no second tab is left behind.
			const current = sessionIdRef.current
			const empty = current ? threadsRef.current[current] : undefined
			if (
				current &&
				empty &&
				empty.messages.length === 0 &&
				!empty.running &&
				!draftsRef.current[current]?.trim()
			) {
				draftsRef.current[current] = NEW_PLUGIN_PROMPT
				setDrafts((all) => ({ ...all, [current]: NEW_PLUGIN_PROMPT }))
				void api.saveDraft(current, NEW_PLUGIN_PROMPT).catch(() => undefined)
				setConversationSelection(null)
				setPalScreen(undefined)
				setRailSection(null)
				setPalsPage(false)
				setSideOpen(false)
				setJobsOpen(false)
				requestAnimationFrame(() => input.current?.focus())
				return
			}
			pendingSeed.current = NEW_PLUGIN_PROMPT
			void act(newConversationRef.current)
		}
		window.addEventListener(NEW_SKILL_EVENT, start)
		window.addEventListener(NEW_PLUGIN_EVENT, startPlugin)
		// The created-task card's link: the Scheduled page, on that task.
		const openTask = (event: Event) => {
			const name = (event as CustomEvent<{ name?: unknown }>).detail?.name
			setScheduledFocus(typeof name === 'string' && name ? name : undefined)
			openScheduledRef.current()
		}
		window.addEventListener(OPEN_SKILLS_EVENT, openSkills)
		window.addEventListener(OPEN_SCHEDULED_EVENT, openTask)
		return () => {
			window.removeEventListener(NEW_PLUGIN_EVENT, startPlugin)
			window.removeEventListener(NEW_SKILL_EVENT, start)
			window.removeEventListener(OPEN_SKILLS_EVENT, openSkills)
			window.removeEventListener(OPEN_SCHEDULED_EVENT, openTask)
		}
	}, [act, api])
	// Record your screen: whether the Skills Add menu offers it, and the recording waiting above the box.
	const recording = useRecording(api, {
		onMessage: (text) => notify(text, { tone: 'warning' }),
		// A finished recording is shown over a conversation's message box, so leave a page for it.
		onReview: () => {
			if (palsPage) setPalsPage(false)
			if (railSection !== null) setRailSection(null)
		},
	})
	const startRecording = async () => {
		// The chooser says where the recording goes once it is sent: the model this project uses.
		let provider = 'the model you have chosen'
		const forProject = project?.trusted && project.status === 'ready' ? projectId : undefined
		if (forProject) {
			try {
				const view = await api.providers(forProject)
				const picked = view.selected
				const label = view.available.find((entry) => entry.id === picked?.id)
				if (picked && label)
					provider = `${label.label} ${picked.model ?? label.defaultModel}`.trim()
			} catch {
				// The generic wording stands.
			}
		}
		await recording.start(provider)
	}
	// A toast about a program that is behind opens Settings ▸ Updates in the pane that was focused last.
	const engineUpdates = useEngineUpdates()
	useEffect(
		() =>
			focused
				? engineUpdates?.registerOpenUpdates(() => openSettingsRef.current('updates'))
				: undefined,
		[focused, engineUpdates?.registerOpenUpdates],
	)
	// Where a paste into the box landed, until the change it causes arrives.
	const pendingPaste = useRef<{ owner: string; start: number; text: string } | undefined>(undefined)
	const pasteRanges = useRef(new Map<string, readonly PasteRange[]>())
	const changeDraft = (target: string, value: string) => {
		if (editingQueue.current.has(target)) return
		// What was pasted stays known while the person edits around it.
		const pending = pendingPaste.current
		pendingPaste.current = undefined
		let tracked = trackEdit(
			pasteRanges.current.get(target) ?? [],
			draftsRef.current[target] ?? '',
			value,
		)
		if (pending?.owner === target) tracked = addPaste(tracked, value, pending.start, pending.text)
		if (tracked.length) pasteRanges.current.set(target, tracked)
		else pasteRanges.current.delete(target)
		draftEditRevisions.current.set(target, (draftEditRevisions.current.get(target) ?? 0) + 1)
		draftsRef.current[target] = value
		setDrafts((all) => ({ ...all, [target]: value }))
		void api.saveDraft(target, value).catch((failure) => showError(failure, 'save your draft'))
	}
	// Which waiting message is open for editing in the conversation. It is only what the person is doing
	// right now, like an open dialog: it is not kept, and it is not part of the conversation.
	const [pendingEditing, setPendingEditing] = useState<{ sessionId: string; id: string } | null>(
		null,
	)
	const pendingActions: PendingActions = {
		canSendNow: Boolean(api.sendNow),
		disabled: loading || restoringTabs || frozen,
		onSendNow: (id) => void act(() => api.sendNow?.(sessionId, id) ?? Promise.resolve()),
		onSave: (id, text) => act(() => api.updateQueued?.(sessionId, id, text) ?? Promise.resolve()),
		onRemove: (id) => void act(() => api.removeQueued(sessionId, id)),
	}
	const onPendingEditingChange = (id: string | null) =>
		setPendingEditing(id === null ? null : { sessionId, id })
	const editQueued = useCallback(
		async (itemId?: string) => {
			const target = sessionId
			if (loading || restoringTabs || !target || editingQueue.current.has(target)) return
			if ((draftsRef.current[target] ?? '').length > 0 || attached.get(target).length > 0)
				throw new Error('Send or clear your current draft before editing a queued message.')
			editingQueue.current.add(target)
			setQueueEditing((all) => ({ ...all, [target]: true }))
			try {
				const items = threadsRef.current[target]?.queuedItems ?? []
				const item = itemId ? items.find((item) => item.id === itemId) : items.at(-1)
				const message = await api.takeQueued(target, itemId)
				if (message !== null) {
					draftsRef.current[target] = message
					setDrafts((all) => ({ ...all, [target]: message }))
					await attached.reload(target)
					if (item)
						await savedSettings.save(target, {
							...savedSettings.get(target),
							options: {
								effort: item.effort,
								permissionMode: item.permissionMode ?? (pal ? 'auto' : 'prompt'),
							},
						})
				}
			} finally {
				editingQueue.current.delete(target)
				setQueueEditing((all) => ({ ...all, [target]: false }))
				if (activeSession.current === target) input.current?.focus()
			}
		},
		[
			sessionId,
			loading,
			restoringTabs,
			attached.reload,
			attached.get,
			savedSettings.get,
			savedSettings.save,
			api,
			pal,
		],
	)
	// What a stopped reply says: plain words with a next step; the runtime's own text sits behind Details.
	const failedProviderLabel = activeProviders.available.find(
		(item) => item.id === choice.provider,
	)?.label
	const replyFailures = combineStopped(
		thread.error ? describeFailure(thread.error, failedProviderLabel) : undefined,
		thread.retryNotice ? describeBlockedRetry(thread.retryNotice) : undefined,
	)
	// Retry runs on the model selected now. When that is not the one that stopped, say which.
	const selectedModelId =
		choice.model ||
		activeProviders.available.find((item) => item.id === choice.provider)?.defaultModel ||
		''
	const retryModel =
		thread.retry?.original &&
		selectedModelId &&
		(thread.retry.original.provider !== choice.provider ||
			thread.retry.original.model !== selectedModelId)
			? selectedModelId
			: undefined
	// The stop row below the transcript draws whenever it has a failure to say or a retry to offer, and
	// carries the time the reply stopped; the reply's own turn then draws no second clock above it.
	const stopShownBelow = replyFailures.length > 0 || Boolean(api.retryTurn && thread.retry)
	const retrySavedMessage =
		replyFailures.some((failure) => failure.actions.includes('try-again')) &&
		!thread.retry &&
		!thread.retryNotice
	const retryUnavailable =
		!sessionId || project?.status !== 'ready' || frozen
			? 'Reopen this conversation to try again.'
			: thread.running || loading || restoringTabs
				? 'Wait for this conversation’s active work to finish.'
				: !api.retryLastTurn
					? 'Update Namzu to try this saved message again.'
					: thread.retryLastTurnUnavailable
	const stopTime = turnEndTime(thread, thread.turn) ?? thread.messages.at(-1)?.time
	const promptForkInput = conversation ? conversationActionInput(conversation) : undefined
	const promptForkReason =
		promptForkInput &&
		(forkBlockedReason(promptForkInput) ??
			(promptForkInput.permissions ? 'Answer the pending approval first.' : undefined) ??
			(promptForkInput.queued ? 'Clear the queued messages first.' : undefined))
	const renderPromptAction =
		conversation &&
		promptForkInput?.can.fork &&
		!promptForkInput.isPal &&
		(!conversation.harness || conversation.harness === 'namzu')
			? ({ messageId }: ChatMessage, userOrdinal: number) => (
					<Fragment key={`${userOrdinal}:${messageId}`}>
						<ForkMessageAction
							reason={promptForkReason ?? (!messageId ? 'Open the conversation again.' : undefined)}
							onFork={() => {
								if (messageId) void act(() => openFork(conversation, { userOrdinal, messageId }))
							}}
						/>
						{canRewind && (
							<RewindMessageAction
								disabled={Boolean(promptForkReason || !messageId)}
								onRestore={(choice) => {
									if (!messageId) return
									const before = { userOrdinal, messageId }
									if (choice === 'conversation') void act(() => openFork(conversation, before))
									else setRewinding({ view: conversation, before, both: choice === 'both' })
								}}
							/>
						)}
					</Fragment>
				)
			: undefined
	const putMessageBack = (text: string) => {
		draftsRef.current[sessionId] = text
		setDrafts((all) => ({ ...all, [sessionId]: text }))
		requestAnimationFrame(() => input.current?.focus())
	}
	const continueWithoutReply = async () => {
		const from = sessionId
		if (!api.continueWithoutReply || !from) return
		const restored = await api.continueWithoutReply(from)
		if (activeSession.current === from) putMessageBack(restored.text)
		await attached.reload(from)
	}
	const send = async (delivery: 'current' | 'queue' = 'current') => {
		if (context.current.frozen) return
		if (cliSurface) {
			await openEngineTerminal()
			return
		}
		if (!thread.retryClosable && (thread.retry || thread.retryNotice || thread.reason === 'paused'))
			throw new Error(
				thread.retryNotice
					? describeBlockedRetry(thread.retryNotice).text
					: 'The last reply stopped early. Choose Try again, or Continue without this reply. Your message is kept.',
			)
		if (
			loading ||
			restoringTabs ||
			(!draft.trim() && attached.get(draftOwner).length === 0) ||
			!project?.trusted ||
			!palCanChat ||
			project.status !== 'ready' ||
			!choice.provider ||
			!providerReady ||
			// Free keyless models are offered, not a connection; the composer says what to do.
			usableProviders(activeProviders).length === 0 ||
			!attached.loaded ||
			savedSettings.loading ||
			harnessBusy ||
			sendingRef.current.has(draftOwner) ||
			attached.isBusy(draftOwner)
		)
			return
		const owner = draftOwner
		const prompt = draft
		const attachmentIds = attached.get(owner).map((file) => file.id)
		const pastedRanges = confirmedRanges(pasteRanges.current.get(owner), prompt)
		const speedTiers = capabilities?.speedTiers
		if (
			settings.speed &&
			(!capabilities || (speedTiers && !speedTiers.some(({ tier }) => tier === settings.speed)))
		)
			throw new Error(
				'This speed is unavailable for the selected model. Choose Standard speed or wait for model settings.',
			)
		const options = {
			...settings,
			speed: speedTiers ? settings.speed : undefined,
			effort: effortToSend(capabilities, settings.effort),
			attachmentIds,
			...(pastedRanges.length ? { pasted: pastedRanges } : {}),
		}
		const originalSettings = savedSettings.get(owner)
		if (thread.running && originalSettings.modelPending)
			throw new Error('Wait for the reply to finish to send with your selected model.')
		const route = { ...choice }
		const autoNow = autoRouting.active
		const generation = navigation.current
		let target = sessionId
		let targetEditRevision = draftEditRevisions.current.get(owner) ?? 0
		let submitted = false
		sendingRef.current.add(owner)
		setSending((all) => ({ ...all, [owner]: true }))
		try {
			if (!target) {
				const view = await api.newConversation(project.id)
				target = view.id
				targetEditRevision = draftEditRevisions.current.get(target) ?? 0
				setConversations((all) => [view, ...all])
				setThreads((all) => ({ ...all, [view.id]: emptyThread() }))
				// The created conversation owns retries, even if route selection fails.
				// Move typing that arrived during creation rather than replacing it.
				const latest =
					generation === navigation.current ? (draftsRef.current[owner] ?? prompt) : prompt
				draftsRef.current[target] = latest
				setDrafts((all) => ({ ...all, [target]: latest }))
				const promotedSettings = savedSettings.save(
					target,
					keepAuto({
						choice: route,
						options: settings,
					}),
				)
				sendingRef.current.add(target)
				setSending((all) => ({ ...all, [target]: true }))
				const draftWrites: Promise<void>[] = []
				if (generation === navigation.current) {
					draftWrites.push(api.saveDraft(owner, ''))
					draftsRef.current[owner] = ''
					setDrafts((all) => ({ ...all, [owner]: '' }))
					setSessionId(target)
					setConversationSelection({
						sessionId: target,
						collection: 'projects',
					})
					setSideOpen(false)
				}
				// Admit both saves before yielding to newer typing in the promoted editor.
				draftWrites.push(api.saveDraft(target, latest))
				await Promise.all(draftWrites)
				await attached.promote(owner, target)
				await promotedSettings
				if (savedSettings.get(owner) === originalSettings) await savedSettings.save(owner, {})
			}
			// Preserve the actual route even when it came from a provider default.
			// A Pal's conversation runs on the Pal's own model and never pins a copy of it.
			await savedSettings.save(
				target,
				keepAuto({
					...(pal ? {} : { choice: route }),
					options: settings,
				}),
			)
			const admission = {
				prompt,
				editRevision: targetEditRevision,
				restored: false,
				started: false,
			}
			const currentSender = api.sendCurrent
			const usingCurrent =
				delivery === 'current' &&
				thread.running &&
				thread.liveInputSupported &&
				attachmentIds.length === 0 &&
				!palConversation &&
				!!currentSender
			if (!thread.running || usingCurrent) draftAdmissions.current.set(target, admission)
			if (!thread.running) {
				const destination = target
				await savedSettings.applyModel(destination, () => applyRoute(destination, route, autoNow))
			}
			if (usingCurrent && currentSender) {
				const result = await currentSender(target, prompt, options)
				if (result === 'queued') draftAdmissions.current.delete(target)
			} else await api.send(target, prompt, options)
			submitted = true
			pasteRanges.current.delete(owner)
			attached.consume(target, attachmentIds)
			// A fast failure may settle before this admission reply arrives. Read main's
			// draft after consumption as well as on settlement, so retry files stay visible.
			void attached.reload(target).catch((failure) => {
				if (
					mounted.current &&
					activeSession.current === target &&
					navigation.current === generation
				)
					showError(failure, 'open the conversation')
			})
			if (
				draftsRef.current[target] === prompt &&
				!admission.restored &&
				admission.editRevision === (draftEditRevisions.current.get(target) ?? 0)
			) {
				draftsRef.current[target] = ''
				setDrafts((all) => ({ ...all, [target]: '' }))
			}
			if (activeSession.current === target) {
				follow.current = true
				transcriptScroll.pinNow()
			}
		} finally {
			if (!submitted) draftAdmissions.current.delete(target)
			sendingRef.current.delete(owner)
			sendingRef.current.delete(target)
			setSending((all) => ({ ...all, [owner]: false, [target]: false }))
		}
	}

	// Quick Entry: a line typed into the global box starts a new conversation with that text, in the
	// project the last conversation used, or on Home. The steps wait for each render in between.
	const [quickEntry, setQuickEntry] = useState<{
		text: string
		stage: 'new' | 'creating' | 'fill' | 'send'
	} | null>(null)
	const quickQueue = useRef<string[]>([])
	const voiceRequested = useRef(false)
	const sendRef = useRef(send)
	sendRef.current = send
	const voiceRef = useRef({ voice, listening, hasConversation: Boolean(sessionId) })
	voiceRef.current = { voice, listening, hasConversation: Boolean(sessionId) }
	const startNextQuickEntry = useCallback(() => {
		if (quickEntry) return
		const text = quickQueue.current.shift()
		if (text !== undefined) setQuickEntry({ text, stage: 'new' })
	}, [quickEntry])
	const startVoiceRequest = useCallback(() => {
		if (!voiceRequested.current) return
		input.current?.focus()
		const { voice: controls, listening: engine, hasConversation } = voiceRef.current
		// Not ready yet (window still opening, engine loading): keep the request for the retry below.
		if (controls.phase !== 'off') {
			voiceRequested.current = false
		} else if (micAvailable({ voice: controls, engine, hasConversation })) {
			voiceRequested.current = false
			controls.toggle()
		}
	}, [])
	pullPendingRef.current = () => {
		void api?.takePendingEntries?.().then(
			(pending) => {
				if (!pending || !mounted.current) return
				quickQueue.current.push(...pending.quickEntries)
				if (pending.voice) {
					voiceRequested.current = true
					// A request that never becomes possible is dropped, so it cannot start the microphone much later.
					window.setTimeout(() => {
						voiceRequested.current = false
					}, VOICE_REQUEST_WAIT_MS)
				}
				startNextQuickEntry()
				startVoiceRequest()
			},
			() => undefined,
		)
	}
	// A window opened by a shortcut asks once it is up; one already open is told by an event.
	useEffect(() => {
		pullPendingRef.current()
	}, [])
	useEffect(() => {
		if (!quickEntry) {
			if (quickQueue.current.length > 0 && !loading && !context.current.frozen)
				startNextQuickEntry()
			return
		}
		if (quickEntry.stage !== 'creating' && (loading || context.current.frozen)) return
		if (quickEntry.stage === 'new') {
			setQuickEntry({ ...quickEntry, stage: 'creating' })
			void act(newConversation).then(() =>
				setQuickEntry((current) => (current ? { ...current, stage: 'fill' } : current)),
			)
		} else if (quickEntry.stage === 'creating') {
			return
		} else if (quickEntry.stage === 'fill') {
			draftsRef.current[draftOwner] = quickEntry.text
			setDrafts((all) => ({ ...all, [draftOwner]: quickEntry.text }))
			setQuickEntry({ ...quickEntry, stage: 'send' })
		} else if (draft === quickEntry.text) {
			// A new conversation reads its saved choices and attachments for a moment; sending before
			// that ends would do nothing. Wait for them. When they never come (no model connected, say),
			// the timer below lets go and the line stays in the box.
			if (
				!quickEntryReadyToSend({
					savedChoicesLoading: savedSettings.loading,
					attachmentsLoaded: attached.loaded,
					hasModel: Boolean(choice.provider),
					modelReady: providerReady,
				})
			)
				return
			setQuickEntry(null)
			void act(() => sendRef.current())
		}
	}, [
		quickEntry,
		loading,
		draft,
		draftOwner,
		act,
		newConversation,
		startNextQuickEntry,
		savedSettings.loading,
		attached.loaded,
		choice.provider,
		providerReady,
	])
	const quickEntryStage = quickEntry?.stage
	useEffect(() => {
		if (quickEntryStage !== 'send') return
		const timer = window.setTimeout(
			() => setQuickEntry((current) => (current?.stage === 'send' ? null : current)),
			QUICK_ENTRY_WAIT_MS,
		)
		return () => window.clearTimeout(timer)
	}, [quickEntryStage])
	// biome-ignore lint/correctness/useExhaustiveDependencies: a waiting voice request tries again when the conversation or the voice engine changes.
	useEffect(() => {
		if (voiceRequested.current) startVoiceRequest()
	}, [startVoiceRequest, sessionId, listening.state])
	// Dictation: the chosen keys start and stop voice input while typing in the message box.
	const dictationChoice = desktopSettings.settings?.dictationShortcut ?? 'ctrl-d'
	useEffect(() => {
		if (dictationChoice === 'off') return
		const onKey = (event: KeyboardEvent) => {
			if (
				event.defaultPrevented ||
				event.isComposing ||
				!dictationPressed(dictationChoice, event, macPlatform)
			)
				return
			if (!(event.target instanceof Element) || !event.target.closest('.composer-input')) return
			event.preventDefault()
			const { voice: controls, listening: engine, hasConversation } = voiceRef.current
			if (controls.phase !== 'off' || micAvailable({ voice: controls, engine, hasConversation }))
				controls.toggle()
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [dictationChoice, macPlatform])

	/** Asks the newest reply's question again, exactly as it was typed. */
	const retryable = retryableReply(thread)
	const retryReply = async (prompt: string) => {
		if (
			context.current.frozen ||
			thread.running ||
			loading ||
			restoringTabs ||
			!sessionId ||
			!project?.trusted ||
			project.status !== 'ready' ||
			!choice.provider ||
			!providerReady
		)
			return
		const route = { ...choice }
		await applyRoute(sessionId, route, autoRouting.active)
		await api.send(sessionId, prompt, {
			...settings,
			effort: effortToSend(capabilities, settings.effort),
			attachmentIds: [],
		})
		follow.current = true
		transcriptScroll.pinNow()
	}

	// The pane's strip in order (terminals included) and the tab in front.
	const stripIds = terminalGroup ? terminalGroup.order : group.tabs
	const frontTabId = activeTerminal?.id ?? (group.activeTabId || sessionId)
	const showTab = (id: string) => {
		const activate = () =>
			void onAction({ kind: 'activate', groupId: group.id, tabId: id }).catch((failure) =>
				showError(failure, 'switch tabs'),
			)
		if (terminalById.has(id)) return activate()
		const view = conversations.find((item) => item.id === id)
		if (!view?.projectId) return
		if (activeTerminal) activate()
		else void act(() => openConversation(view))
	}
	// Returns whether the chord meant something here, so an inert chord stays the browser's.
	// Closing a pane never written in that holds words or attachments asks first; everything else closes.
	const closeConversationTab = (tabId: string): Promise<unknown> => {
		const view =
			conversations.find((item) => item.id === tabId) ??
			savedViews.find((item) => item.id === tabId)
		if (
			view &&
			holdsDiscardableDraft({
				view,
				thread: threads[tabId],
				draft: drafts[tabId] ?? '',
				attachmentCount: attached.get(tabId).length,
			})
		) {
			removalTrigger.current =
				document.activeElement instanceof HTMLElement ? document.activeElement : null
			setDiscardingDraft(view)
			return Promise.resolve()
		}
		return onAction({ kind: 'close', groupId: group.id, tabId, remember: true })
	}
	// With the strip hidden the chords step through the conversation in front (and the one behind a
	// terminal), the terminals, and blank conversations kept for unsent work, which have no sidebar
	// row. Tabs that a sidebar row opens (an upgrader's saved tabs) are not stepped through.
	const chordIds = (): readonly string[] =>
		showTabsRef.current || palConversation || pal || computerPage
			? stripIds
			: visibleChordTabs({
					tabs: stripIds,
					front: frontTabId,
					behind: group.activeTabId || sessionId,
					terminals: new Set(terminalById.keys()),
					conversations,
				})
	const runTabChord = (chord: TabChord): boolean => {
		if (replaceHold.current.held()) {
			// Queued, not dropped: it runs when the pane settles, against the pane as it is then.
			void replaceHold.current.settled().then(() => {
				if (mounted.current) runTabChordRef.current(chord)
			})
			return true
		}
		if (context.current.frozen || loading) return false
		const stripIds = chordIds()
		const at = stripIds.indexOf(frontTabId)
		switch (chord.kind) {
			case 'reopen':
				void onAction({ kind: 'reopen' }).catch((failure) => showError(failure, 'reopen the tab'))
				return true
			case 'close':
				if (!frontTabId) return false
				void closeConversationTab(frontTabId).catch((failure) =>
					showError(failure, 'close the tab'),
				)
				return true
			case 'next':
			case 'previous': {
				if (stripIds.length === 0) return false
				const step = chord.kind === 'next' ? 1 : -1
				const target = stripIds[(Math.max(at, 0) + step + stripIds.length) % stripIds.length]
				if (target && target !== frontTabId) showTab(target)
				return true
			}
			case 'select': {
				const index = selectedTabIndex(chord.number, stripIds.length)
				const target = index === undefined ? undefined : stripIds[index]
				if (target && target !== frontTabId) showTab(target)
				return true
			}
			case 'move': {
				const to = at < 0 ? undefined : movedTabIndex(at, chord.delta, stripIds.length)
				if (at < 0 || to === undefined) return true
				// The drop index counts the tab being moved, as a drop on the far half of a neighbour does.
				void onAction({
					kind: 'move',
					tabId: frontTabId,
					sourceGroupId: group.id,
					targetWindowId: windowId,
					targetGroupId: group.id,
					position: 'center',
					index: chord.delta > 0 ? at + 2 : at - 1,
				}).catch((failure) => showError(failure, 'move the tab'))
				return true
			}
			case 'split-right':
				if (!terminalReady) return false
				newTabMenuAction('terminal-right')
				return true
		}
	}
	const openConversationRef = useRef<(view: ConversationView) => void>(() => {})
	openConversationRef.current = (view) => void act(() => openConversation(view))
	const runTabChordRef = useRef(runTabChord)
	runTabChordRef.current = runTabChord
	useEffect(() => {
		if (!noticeConversation) return
		const action = noticeClickAction(noticeConversation, {
			conversations,
			loaded: projectsLoaded,
			frozen,
		})
		if (action.kind === 'wait') return
		setNoticeConversation(null)
		if (action.kind === 'open') openConversationRef.current(action.view)
		else if (!loading) void act(newConversation)
	}, [noticeConversation, conversations, projectsLoaded, frozen, loading, act, newConversation])

	const runPaneFocus = useCallback(
		(action: PaneFocusAction, from: Element | null) => {
			const host = paneRoot.current
			if (!host || !headerActionsVisibleRef.current) return false
			if (action === 'focus-conversation') {
				if (!input.current) return false
				if (host.dataset.paneMode === 'overlay' || host.dataset.paneMode === 'maximised') {
					closeDetails()
					requestAnimationFrame(() => input.current?.focus())
				} else input.current.focus()
				return true
			}
			return focusGridPane(host, action === 'next-pane' ? 1 : -1, from)
		},
		[closeDetails],
	)

	useEffect(() => {
		const onBrowserFocus = (event: Event) => {
			if (
				!context.current.focused ||
				context.current.frozen ||
				settingsOpenRef.current ||
				commandOpen ||
				creatingPal ||
				editingPal ||
				renamingConversation ||
				removingConversation
			)
				return
			const action = PANE_FOCUS_ACTIONS.find(({ id }) => id === (event as CustomEvent).detail)
			const browser = paneRoot.current?.querySelector('.pane-tile[data-pane="browser"]')
			if (action && browser) runPaneFocus(action.id, browser)
		}
		window.addEventListener(BROWSER_PANE_FOCUS_EVENT, onBrowserFocus)
		return () => window.removeEventListener(BROWSER_PANE_FOCUS_EVENT, onBrowserFocus)
	}, [
		commandOpen,
		creatingPal,
		editingPal,
		renamingConversation,
		removingConversation,
		runPaneFocus,
	])

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (!context.current.focused || context.current.frozen || !commandKeyAllowed(event)) return
			if (event.defaultPrevented) return
			// The dialog owns the keyboard while it is open: nothing behind it reacts.
			if (settingsOpenRef.current) return
			const target = event.target instanceof HTMLElement ? event.target : undefined
			const typing = target?.isContentEditable || target?.matches('input, textarea, select')
			const terminalInput = target?.classList.contains('xterm-helper-textarea')
			const acceptsWindowChord =
				!typing || terminalInput || event.ctrlKey || event.metaKey || event.altKey
			const pressed = (id: CommandId) =>
				(acceptsWindowChord || commandShortcuts?.[id] === undefined) &&
				commandPressed(id, event, macPlatform, commandShortcuts)
			if (pressed('command-palette')) {
				event.preventDefault()
				if (commandOpen) setCommandOpen(false)
				else openCommands()
				return
			}
			// Modal dismissal must never become a cancellation of the underlying turn.
			if (commandOpen || creatingPal || editingPal) return
			const paneFocus = paneFocusChord(event, macPlatform)
			if (
				paneFocus &&
				!renamingConversation &&
				!removingConversation &&
				runPaneFocus(paneFocus, document.activeElement)
			) {
				event.preventDefault()
				return
			}
			if (pressed('toggle-sidebar')) {
				event.preventDefault()
				toggleSidebar()
				return
			}
			const pane = acceptsWindowChord ? paneChord(event, macPlatform, commandShortcuts) : undefined
			if (pane && headerActionsVisibleRef.current) {
				event.preventDefault()
				togglePaneRef.current(pane)
				return
			}
			if (pressed('new-terminal')) {
				event.preventDefault()
				void act(() => openShellRef.current())
				return
			}
			const tabAction = tabChord(event, { mac: macPlatform, overrides: commandShortcuts })
			if (tabAction && acceptsWindowChord && runTabChordRef.current(tabAction)) {
				event.preventDefault()
				return
			}
			if (pressed('open-settings')) {
				event.preventDefault()
				openSettingsRef.current()
				return
			}
			if (pressed('dismiss-or-cancel')) {
				if (computerPage) {
					showPalChat()
					return
				}
				// The panes stay open: they hold a terminal, a page, a diff. A maximised one steps back first.
				if (sideOpen) setSideOpen(false)
				else if (detailsOpen && paneLayout.maximised)
					updatePaneLayout((value) => setMaximised(value, undefined))
				else if (thread.running && !loading && !restoringTabs && !pageOpen)
					void act(() => api.cancel(sessionId))
				return
			}
			// Dialogs own the keyboard, and a chord only means an action when it is not AltGr or IME input.
			const shortcut =
				sessionId && !renamingConversation && !removingConversation
					? conversationShortcut(event, macPlatform, commandShortcuts, Boolean(typing))
					: null
			if (shortcut && shortcutRunner.current(shortcut)) {
				event.preventDefault()
				return
			}
			if (api.openDataFolder && pressed('open-support-logs')) {
				event.preventDefault()
				void act(() => api.openDataFolder?.('diagnostics') ?? Promise.resolve())
				return
			}
			if (pressed('open-project')) {
				event.preventDefault()
				if (!loading) void act(openProject)
			}
			if (pressed('new-conversation')) {
				event.preventDefault()
				if (!loading) void act(newConversation)
			}
			if (pressed('edit-queued') && sessionId && !pageOpen) {
				event.preventDefault()
				void act(() => editQueued())
			}
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [
		sideOpen,
		detailsOpen,
		paneLayout.maximised,
		updatePaneLayout,
		sessionId,
		thread.running,
		restoringTabs,
		act,
		newConversation,
		openProject,
		editQueued,
		commandOpen,
		creatingPal,
		editingPal,
		openCommands,
		loading,
		pageOpen,
		computerPage,
		showPalChat,
		api,
		renamingConversation,
		removingConversation,
		macPlatform,
		runPaneFocus,
		commandShortcuts,
		toggleSidebar,
	])
	const paletteKeys = (id: CommandId) => commandHint(id, macPlatform, commandShortcuts)?.split('+')
	// Conversations that were never written in are left out, and each one is listed once: the
	// newest few as "Recent", the rest under "Conversations".
	const paletteConversations = [
		...new Map(
			conversations
				.filter(
					(view) =>
						projects.some((item) => item.id === view.projectId) &&
						(view.palId ||
							view.title !== EMPTY_CONVERSATION_TITLE ||
							threads[view.id]?.messages.length),
				)
				.map((view) => [view.id, view] as const),
		).values(),
	].sort(compareConversationRecency)
	const indexedSearchItems = (conversationSearch.matches?.hits ?? []).flatMap(
		(hit): CommandPaletteItem[] => {
			const owner = projects.find((item) => item.id === hit.projectId)
			if (!owner || !owner.trusted || owner.status !== 'ready') return []
			if (!hit.archived && paletteConversations.some((view) => view.id === hit.conversationId))
				return []
			const view =
				archived.load.status === 'ready' && hit.archived
					? archived.load.rows.find((row) => row.id === hit.conversationId)
					: undefined
			const target: ConversationView = view ?? {
				id: hit.conversationId,
				projectId: owner.id,
				title: 'Conversation',
				updatedAt: '',
			}
			return [
				{
					id: `${hit.archived ? 'archived' : 'conversation'}:${target.id}`,
					label: view?.title ?? hit.excerpt,
					meta: owner.name,
					group: hit.archived ? 'Archived' : 'Conversations',
					onAction: () =>
						void act(async () => {
							if (!hit.archived) {
								await openConversation(target)
								return
							}
							const preview = await api.openArchivedConversation?.(target.id)
							if (preview)
								setArchivedPreview({
									view: { ...target, title: preview.title },
									thread: preview.thread,
								})
						}),
				},
			]
		},
	)
	const frontConversation = conversations.find((item) => item.id === sessionId)
	const conversationChordReady =
		Boolean(frontConversation) && !palConversation && !loading && !restoringTabs
	const headerActionsVisible =
		!palConversation && Boolean(sessionId && conversation && !activeTerminal)
	headerActionsVisibleRef.current = headerActionsVisible
	const canCyclePanes = detailsOpen && openKinds(paneLayout).length > 0
	const addLineReference = () => {
		if (
			!draftReadable ||
			cliSurface ||
			!lineSelection ||
			sendingRef.current.has(draftOwner) ||
			editingQueue.current.has(draftOwner)
		)
			return
		const { text, references } = readReferenceDraft(draftsRef.current[draftOwner] ?? '')
		const key = referenceKey(lineSelection.reference)
		const value = formatReferenceDraft(text, [
			...references.filter((reference) => referenceKey(reference) !== key),
			lineSelection.reference,
		])
		if (value.length > 50_000) {
			announce('Keep this draft under 50,000 characters.')
			return
		}
		changeDraft(draftOwner, value)
		selectLine(lineSelection.id)
	}
	const lineFeedback =
		draftReadable && !cliSurface && !loading && !restoringTabs && !replacingTabs && !frozen
			? {
					selection: lineSelection,
					select: selectLine,
					add: addLineReference,
					jump: referenceJump?.owner === sessionId ? referenceJump : undefined,
				}
			: null
	const commandItems: CommandPaletteItem[] = [
		{
			id: 'add-line-selection',
			label: 'Add selected lines to message',
			group: 'Actions',
			disabled: !lineSelection || !lineFeedback,
			onAction: addLineReference,
		},
		...PANE_FOCUS_ACTIONS.map(({ id, label, key }) => ({
			id,
			label,
			group: 'Actions',
			shortcut: [macPlatform ? 'Cmd' : 'Ctrl', 'Shift', key],
			disabled: !headerActionsVisible || (id !== 'focus-conversation' && !canCyclePanes),
			onAction: () => {
				const from = commandTrigger.current
				requestAnimationFrame(() => runPaneFocus(id, from))
			},
		})),
		...paletteConversations.map((view, index) => {
			const owner = projects.find((item) => item.id === view.projectId)
			return {
				id: `conversation:${view.id}`,
				label: view.title,
				group: index < RECENT_PALETTE_CONVERSATIONS ? 'Recent' : 'Conversations',
				meta: owner?.name,
				keywords: [owner?.name ?? '', view.id],
				disabled: !owner?.trusted || owner.status !== 'ready',
				onAction: () => void act(() => openConversation(view)),
			}
		}),
		...indexedSearchItems,
		{
			id: 'new-conversation',
			label: 'New conversation',
			group: 'Actions',
			icon: <SquarePenIcon aria-hidden="true" />,
			shortcut: paletteKeys('new-conversation'),
			disabled: loading,
			onAction: () => void act(newConversation),
		},
		{
			id: 'new-terminal',
			label: 'New terminal',
			group: 'Actions',
			icon: <TerminalIcon aria-hidden="true" />,
			shortcut: paletteKeys('new-terminal'),
			keywords: ['shell', 'command line', 'console', 'cli'],
			disabled: loading || !terminalReady,
			onAction: () => void act(openShellTerminal),
		},
		{
			id: 'terminal-right',
			label: 'New terminal to the right',
			group: 'Actions',
			icon: <SplitRightIcon aria-hidden="true" />,
			shortcut: paletteKeys('terminal-right'),
			keywords: ['split', 'beside', 'side by side', 'shell'],
			disabled: loading || !terminalReady,
			onAction: () => newTabMenuAction('terminal-right'),
		},
		...(['terminal', 'browser', 'files'] as const).map((pane) => ({
			id: `toggle-${pane}`,
			label: COMMANDS[`toggle-${pane}`].label,
			group: 'Actions',
			shortcut: paletteKeys(`toggle-${pane}`),
			disabled: !headerActionsVisibleRef.current,
			onAction: () => togglePaneRef.current(pane),
		})),
		{
			id: 'terminal-below',
			label: 'New terminal below',
			group: 'Actions',
			icon: <SplitDownIcon aria-hidden="true" />,
			keywords: ['split', 'under', 'shell'],
			disabled: loading || !terminalReady,
			onAction: () => newTabMenuAction('terminal-below'),
		},
		{
			id: 'conversation-right',
			label: 'New conversation to the right',
			group: 'Actions',
			icon: <SplitRightIcon aria-hidden="true" />,
			keywords: ['split', 'beside', 'side by side'],
			disabled: loading,
			onAction: () => newTabMenuAction('conversation-right'),
		},
		{
			id: 'conversation-below',
			label: 'New conversation below',
			group: 'Actions',
			icon: <SplitDownIcon aria-hidden="true" />,
			keywords: ['split', 'under'],
			disabled: loading,
			onAction: () => newTabMenuAction('conversation-below'),
		},
		...(activeTerminal
			? [
					{
						id: 'find-in-terminal',
						label: 'Find in terminal',
						group: 'Actions',
						icon: <SearchIcon aria-hidden="true" />,
						shortcut: paletteKeys('find-in-terminal'),
						keywords: ['search', 'terminal'],
						onAction: () => openTerminalFind(activeTerminal.id),
					},
				]
			: []),
		{
			id: 'rename-conversation',
			label: 'Rename conversation',
			group: 'Actions',
			shortcut: paletteKeys('rename-conversation'),
			disabled: !conversationChordReady,
			onAction: () => void shortcutRunner.current('rename'),
		},
		{
			id: 'pin-conversation',
			label: frontConversation?.pinned ? 'Unpin conversation' : 'Pin conversation',
			group: 'Actions',
			shortcut: paletteKeys('pin-conversation'),
			disabled: !conversationChordReady,
			onAction: () => void shortcutRunner.current('pin'),
		},
		{
			id: 'archive-conversation',
			label: 'Archive conversation',
			group: 'Actions',
			shortcut: paletteKeys('archive-conversation'),
			disabled: !conversationChordReady,
			onAction: () => void shortcutRunner.current('archive'),
		},
		...(api.archivedConversations
			? [
					{
						id: 'archived-conversations',
						label: 'Archived conversations',
						group: 'Actions',
						icon: <ArchiveIcon aria-hidden="true" />,
						keywords: ['restore', 'archive', 'old'],
						onAction: () =>
							archiveView === 'archived' ? setArchiveView('recents') : showArchivedConversations(),
					},
				]
			: []),
		{
			id: 'close-tab',
			label: 'Close tab',
			group: 'Tabs',
			shortcut: paletteKeys('close-tab'),
			keywords: ['tab', 'close'],
			disabled: !frontTabId,
			onAction: () => void runTabChord({ kind: 'close' }),
		},
		{
			id: 'reopen-closed-tab',
			label: 'Reopen closed tab',
			group: 'Tabs',
			shortcut: paletteKeys('reopen-closed-tab'),
			keywords: ['tab', 'restore'],
			onAction: () => void runTabChord({ kind: 'reopen' }),
		},
		{
			id: 'toggle-conversation-tabs',
			label: showTabs ? 'Hide conversation tabs' : 'Show conversation tabs',
			group: 'Tabs',
			keywords: ['tabs', 'strip', 'bar', 'view'],
			disabled: !desktopSettings.settings,
			onAction: () => void desktopSettings.change({ showConversationTabs: !showTabs }),
		},
		{
			id: 'next-tab',
			label: 'Next tab',
			group: 'Tabs',
			shortcut: paletteKeys('next-tab'),
			keywords: ['switch', 'tab'],
			disabled: stripIds.length < 2,
			onAction: () => void runTabChord({ kind: 'next' }),
		},
		{
			id: 'previous-tab',
			label: 'Previous tab',
			group: 'Tabs',
			shortcut: paletteKeys('previous-tab'),
			keywords: ['switch', 'tab'],
			disabled: stripIds.length < 2,
			onAction: () => void runTabChord({ kind: 'previous' }),
		},
		{
			id: 'move-tab-left',
			label: 'Move tab left',
			group: 'Tabs',
			shortcut: paletteKeys('move-tab-left'),
			keywords: ['reorder', 'tab'],
			disabled: stripIds.length < 2,
			onAction: () => void runTabChord({ kind: 'move', delta: -1 }),
		},
		{
			id: 'move-tab-right',
			label: 'Move tab right',
			group: 'Tabs',
			shortcut: paletteKeys('move-tab-right'),
			keywords: ['reorder', 'tab'],
			disabled: stripIds.length < 2,
			onAction: () => void runTabChord({ kind: 'move', delta: 1 }),
		},
		{
			id: 'open-settings',
			label: 'Settings',
			group: 'Actions',
			icon: <SettingsIcon aria-hidden="true" />,
			shortcut: paletteKeys('open-settings'),
			keywords: [
				'preferences',
				'options',
				'theme',
				'updates',
				'projects',
				settingsRoute('general'),
			],
			onAction: () => openSettings(),
		},
		{
			id: 'create-project',
			label: `Add project: ${START_FROM_SCRATCH_LABEL.toLowerCase()}`,
			group: 'Actions',
			icon: <FolderIcon aria-hidden="true" />,
			keywords: ['new project', 'folder', 'create'],
			disabled: loading,
			onAction: () => void act(createProject),
		},
		{
			id: 'open-project',
			label: `Add project: ${USE_EXISTING_FOLDER_LABEL.toLowerCase()}`,
			group: 'Actions',
			icon: <FolderIcon aria-hidden="true" />,
			shortcut: paletteKeys('open-project'),
			keywords: ['new project', 'open folder'],
			disabled: loading,
			onAction: () => void act(openProject),
		},
		...projects
			.filter((item) => !item.palId && !item.isChat && !item.missing)
			.map((item) => ({
				id: `project:${item.id}`,
				label: item.name,
				group: 'Projects',
				icon: <FolderIcon aria-hidden="true" />,
				keywords: [item.path],
				onAction: () => {
					void act(() => selectProject(item.id))
					if (context.current.focused && !context.current.frozen) input.current?.focus()
				},
			})),
	]
	const palTabs: ConversationPalWorkspace | undefined =
		palWorkspace && pal && sessionId
			? {
					conversationId: sessionId,
					idPrefix: `${windowId}-${group.id}`,
					palName: pal.name,
					paused: pal.paused,
					busy: palBusy || controlBusy || palsSaving,
					activeTab: computerPage ? 'computer' : 'chat',
					computerTabOpen,
					profileOpen: computerPage ? computerProfileOpen : palProfileOpen,
					split: computerPage && computerChat === 'split',
					chatOpen: computerChat !== 'hidden',
					floating: computerChat === 'floating',
					onRename: () => showPalEditor(pal),
					onDelete: api.deletePal ? () => requestPalDeletion(pal) : undefined,
					onPause: palContextProps?.onPause,
					onReboot:
						palComputer?.status === 'ready' && !pal.paused && api.rebootPalComputer
							? () =>
									void act(async () => {
										controlPending.current = true
										setControlBusy(true)
										computerReadEpoch.current += 1
										try {
											await computerInputQueue.flush()
											const generation = palComputer.generation
											if (!generation || !api.rebootPalComputer)
												throw new Error('Computer reboot is unavailable.')
											const state = await api.rebootPalComputer(pal.id, generation)
											setPalComputers((all) => ({ ...all, [pal.id]: state }))
										} finally {
											controlPending.current = false
											setControlBusy(false)
											setScreenRefresh((value) => value + 1)
										}
									})
							: undefined,
					onOpenChat: showPalChat,
					onToggleProfile: () => {
						if (computerPage) setComputerProfileOpen((value) => !value)
						else setPalProfileOpen((value) => !value)
					},
					onOpenComputer: () => {
						openPalScreen(pal)
						setFloatingChatMinimized(false)
					},
					onCloseComputer: () => {
						invalidateComputerInput()
						setPalScreen(undefined)
						requestAnimationFrame(() =>
							paneRoot.current
								?.querySelector<HTMLElement>('[data-pal-chat-tab]')
								?.focus({ preventScroll: true }),
						)
					},
					onToggleChat: () => {
						setComputerChat((value) => (value === 'hidden' ? 'split' : 'hidden'))
						setFloatingChatMinimized(false)
					},
					onToggleFloating: () => {
						setComputerChat((value) => (value === 'floating' ? 'split' : 'floating'))
						setFloatingChatMinimized(false)
					},
				}
			: undefined
	const groupTabs = (
		<ConversationTabs
			tabs={normalTabs}
			active={startAtHome ? '' : group.activeTabId || sessionId}
			busy={loading || harnessBusy || frozen}
			onRemove={api.removeConversation ? requestConversationRemoval : undefined}
			actions={tabActions}
			palNames={Object.fromEntries(pals.map((item) => [item.id, item.name]))}
			palAppearances={Object.fromEntries(pals.map((item) => [item.id, item.appearance]))}
			palWorkspace={palTabs}
			backgroundWork={backgroundWork}
			running={(id) => threads[id]?.running ?? false}
			onNew={() => void act(newConversation)}
			onSelect={(view) =>
				// A tab whose conversation the catalogue has not delivered yet names no project to open it in.
				!view.projectId
					? undefined
					: activeTerminal
						? // The conversation behind the terminal is already open; fronting its tab is a layout change.
							void onAction({ kind: 'activate', groupId: group.id, tabId: view.id }).catch(
								(failure) => showError(failure, 'switch tabs'),
							)
						: void act(() => openConversation(view))
			}
			terminals={
				terminalGroup
					? {
							tabs: stripTerminals,
							order: terminalGroup.order,
							activeId: activeTerminal?.id,
							onSelect: (tab) =>
								void onAction({ kind: 'activate', groupId: group.id, tabId: tab.id }).catch(
									(failure) => showError(failure, 'switch tabs'),
								),
							onClose: (tab) =>
								void onAction({ kind: 'close', groupId: group.id, tabId: tab.id }).catch(
									(failure) => showError(failure, 'close the tab'),
								),
							onDetach: (tab, bounds) => onDetach(group.id, tab.id, bounds),
							onSplit:
								terminalGroup.order.length > 1
									? (tab, position) => onSplit(group.id, tab.id, position)
									: undefined,
							onNew: terminalReady ? () => void act(() => openShellTerminal()) : undefined,
						}
					: undefined
			}
			newMenu={{
				onAction: newTabMenuAction,
				terminalReason: terminalUnavailableReason({ bridge: Boolean(terminalBridge), project }),
			}}
			windowId={windowId}
			groupId={group.id}
			onDetach={(view, bounds) => onDetach(group.id, view.id, bounds)}
			onSplit={
				group.tabs.length > 1 ? (view, position) => onSplit(group.id, view.id, position) : undefined
			}
			onClose={(view) =>
				void closeConversationTab(view.id).catch((failure) => showError(failure, 'close the tab'))
			}
		/>
	)
	// The strip of tabs stays for a Pal (its computer is a tab) and wherever the person turned it on;
	// otherwise one bar carries the conversation's title, how full it is, and its panel buttons.
	const stripVisible = showTabs || palConversation || Boolean(pal) || computerPage
	const barVisible =
		!stripVisible &&
		!pageOpen &&
		!palsPage &&
		(normalTabs.length > 0 || stripTerminals.length > 0) &&
		Boolean(activeTerminal || conversation)
	const barTitle = activeTerminal?.title ?? conversation?.title ?? ''
	// Blank conversations kept open for unsent work have no sidebar row; the bar lists them. The
	// words in each one name it, so "New conversation" is never the only label.
	const keptDrafts = blankConversationTabs(group.tabs, conversations)
		.filter((id) => id !== conversation?.id)
		.map((id) => {
			const text = (drafts[id] ?? '').trim().replace(/\s+/g, ' ')
			const files = attached.get(id).length
			const held = text
				? text.length > 40
					? `${text.slice(0, 40)}…`
					: text
				: files > 0
					? `${files} ${files === 1 ? 'attachment' : 'attachments'}`
					: ''
			return { id, title: held ? `New conversation · ${held}` : 'New conversation' }
		})
	// What the message box's "/" list can run in this conversation. A command that cannot run here has
	// no handler, so it is not listed; none of them starts a reply.
	const slashHandlers: SlashHandlers = {}
	if (!palConversation && !frozen) {
		const offered = new Set<ConversationActionId>()
		if (conversation) {
			const walk = (entries: readonly ConversationActionEntry[]) => {
				for (const entry of entries) {
					if (!entry.reason) offered.add(entry.id)
					if (entry.children) walk(entry.children)
				}
			}
			for (const group of conversationActionGroups(conversationActionInput(conversation)))
				walk(group)
		}
		const runAction = (id: ConversationActionId) => () => {
			if (conversation) runConversationAction(id, conversation, null)
		}
		if (offered.has('side-chat'))
			slashHandlers.btw = (question) =>
				setSideChat({
					sessionId,
					question: question.trim().slice(0, 2000),
					key: crypto.randomUUID(),
				})
		if (offered.has('fork')) slashHandlers.fork = runAction('fork')
		if (offered.has('rename'))
			slashHandlers.rename = (argument) => {
				const title = argument.trim()
				if (title && conversation && api.renameConversation) {
					const target = conversation.id
					void act(async () => {
						const next = await api.renameConversation?.(target, title)
						if (next) upsertConversation(next)
					})
				} else runAction('rename')()
			}
		if (offered.has('copy-markdown')) slashHandlers.export = runAction('copy-markdown')
		if (offered.has('copy-reply')) slashHandlers.copy = runAction('copy-reply')
		if (offered.has('archive')) slashHandlers.archive = runAction('archive')
		if (headerActionsVisible) {
			if (project?.trusted && project.status === 'ready' && !project.isChat)
				slashHandlers.diff = () => togglePaneKind('changes')
			if (terminalReady || stripTerminals.length > 0)
				slashHandlers.terminal = () => togglePaneKind('terminal')
			slashHandlers.browser = () => togglePaneKind('browser')
			if (filesEnabled) slashHandlers.files = () => togglePaneKind('files')
			slashHandlers.tasks = () => openSessionPane()
		}
		if (project?.trusted && !project.isChat && !externalHarness && api.mcpServers)
			slashHandlers.mcp = () => openCustomize('connectors')
		if (!externalHarness) slashHandlers.hooks = () => openSettings('tools', 'hooks')
		slashHandlers.config = () => openSettings()
		if (!externalHarness) slashHandlers.plugins = () => openCustomize('plugins')
		slashHandlers.theme = () => openSettings('appearance')
		slashHandlers.login = () => openSettings('models', 'models')
		slashHandlers['release-notes'] = () => openSettings('updates')
		// The request goes back into the box, to be read and sent; the skill-creator flow takes it on.
		if (!externalHarness) slashHandlers['skills-new'] = (argument) => newSkillPrompt(argument)
		if (conversations.length > 1) slashHandlers.resume = () => setCommandOpen(true)
		slashHandlers.new = () => {
			if (!loading) void act(newConversation)
		}
	}
	// The plus menu lists a project's tool servers; they are read the first time that menu opens.
	const [toolServersWanted, setToolServersWanted] = useState(false)
	const composerServers = useMcpServers(
		api,
		toolServersWanted && !sessionPanelActive ? gitProjectId : undefined,
	)
	const plusServers: AddMenuToolServers | undefined =
		palConversation || !gitProjectId || externalHarness || !api.mcpServers
			? undefined
			: {
					view: (sessionPanelActive ? mcp.view : composerServers.view) ?? undefined,
					onOpen: () => setToolServersWanted(true),
					onManage: () => openCustomize('connectors'),
				}

	// A pane is open while the panes are showing and the layout holds it; the Session pane is its own flag.
	const paneOpen: Record<PaneKind, boolean> = {
		session: paneLayout.sessionWanted,
		terminal: detailsOpen && hasPane(paneLayout, 'terminal'),
		changes: detailsOpen && hasPane(paneLayout, 'changes'),
		browser: detailsOpen && hasPane(paneLayout, 'browser'),
		files: detailsOpen && hasPane(paneLayout, 'files'),
		tasks: detailsOpen && hasPane(paneLayout, 'tasks'),
	}
	// What the grid draws: with the panes hidden (a conversation switch clears them) nothing of the layout shows.
	const shownPaneLayout = useMemo<PaneLayout>(
		() => ({
			...(detailsOpen ? paneLayout : { ...paneLayout, columns: [], maximised: undefined }),
			sessionWanted: Boolean(openedAgent) || paneLayout.sessionWanted,
		}),
		[detailsOpen, openedAgent, paneLayout],
	)
	const darkTheme =
		appearance === 'dark' ||
		(appearance === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
	// The Terminal pane lists this project's terminals only: one restored from an earlier run belongs to
	// the folder it was opened in, and is not shown beside another conversation.
	const paneTerminals = stripTerminals.filter((tab) => tab.projectId === project?.id)
	const shownTerminal = paneTerminals.find((tab) => tab.id === terminalShown) ?? paneTerminals[0]
	const closeTerminalTab = (id: string) =>
		void onAction({ kind: 'close', groupId: group.id, tabId: id }).catch((failure) =>
			showError(failure, 'close the terminal'),
		)
	const stopJob = (job: JobView) => {
		const owner = sessionId
		const generation = navigation.current
		const refresh = refreshJobs.current
		return act(() =>
			runJobAction(owner, generation, async () => {
				await api.stopJob(owner, job.id)
				await refresh?.()
			}),
		)
	}
	/** What each pane puts in its tile: the header's left side, its own controls, and the body. */
	const renderPane = (kind: GridKind): PaneContent => {
		if (kind === 'tasks')
			return {
				title: <span>Background tasks</span>,
				actions: <ClearFinishedButton choices={taskChoices} />,
				body: (
					<BackgroundTasksPane
						key={sessionId}
						choices={taskChoices}
						known={jobsSessionId === sessionId && !jobsLoading && !jobsError}
						now={clock}
						focus={tasksFocus}
						onRead={(job) => api.readJob(sessionId, job.id)}
						onStop={stopJob}
					/>
				),
			}
		if (kind === 'terminal')
			return {
				title: (
					<PaneTabs
						label="Terminals"
						tabs={paneTerminals.map((tab) => ({
							id: tab.id,
							label: tab.title,
							icon: <TerminalMark tab={tab} />,
						}))}
						active={shownTerminal?.id}
						onSelect={setTerminalShown}
						onClose={closeTerminalTab}
						onNew={terminalReady ? () => void act(() => openTerminalInPane()) : undefined}
						newLabel="New terminal"
					/>
				),
				body:
					shownTerminal && terminalSessionsHere ? (
						<TerminalPane
							key={shownTerminal.id}
							tab={shownTerminal}
							session={terminalSessionsHere.get(shownTerminal.id)}
							focused={false}
							onClose={() => closeTerminalTab(shownTerminal.id)}
							onRestart={
								shownTerminal.kind === 'shell' && terminalReady
									? () =>
											void (async () => {
												await openTerminalInPane()
												await onAction({
													kind: 'close',
													groupId: group.id,
													tabId: shownTerminal.id,
												})
											})().catch((failure) => showError(failure, 'restart the terminal'))
									: undefined
							}
						/>
					) : (
						<div className="pane-empty">
							<p>
								{terminalReady
									? 'No terminal is open.'
									: (terminalUnavailableReason({ bridge: Boolean(terminalBridge), project }) ??
										'Terminals are not available here.')}
							</p>
							{terminalReady && (
								<Button
									type="button"
									size="xs"
									variant="ghost-muted"
									onClick={() => void act(() => openTerminalInPane())}
								>
									New terminal
								</Button>
							)}
						</div>
					),
			}
		if (kind === 'changes')
			return {
				title: <ChangesHeaderSlot part="title" />,
				actions: <ChangesHeaderSlot part="actions" />,
				ownMenu: true,
				body: (
					<LineFeedback.Provider value={lineFeedback}>
						<ChangesPanel
							key={sessionId}
							tools={thread.tools}
							timeline={thread.timeline}
							focus={changesFocus}
							onFocusHandled={clearChangesFocus}
							scopeKey={sessionId}
							projectRoot={project?.path}
							source={workingTree}
							refreshToken={filesRefresh}
							onOpenFile={projectFiles ? openChangedFile : undefined}
							onOpenInEditor={
								projectFiles && api.openProjectPath ? openChangedFileInEditor : undefined
							}
							onOpenWorkingFile={projectFiles ? openWorkingTreeFile : undefined}
							onOpenWorkingInEditor={
								projectFiles && api.openProjectPath ? openWorkingTreeFileInEditor : undefined
							}
							onShowInFolder={
								filesProjectId && api.openProjectPath ? showWorkingTreeFileInFolder : undefined
							}
							onCopy={(text, done) =>
								void copyToClipboard(text, done).catch(() =>
									notify('Copy is unavailable.', { tone: 'error' }),
								)
							}
							dark={darkTheme}
						/>
					</LineFeedback.Provider>
				),
			}
		if (kind === 'browser')
			return {
				title: <BrowserTabs browser={browserPane} />,
				body: <BrowserBody browser={browserPane} />,
			}
		const homeId = 'files:home'
		return {
			title: (
				<PaneTabs
					label="Files"
					tabs={[
						{
							id: homeId,
							label: 'Files',
							fixed: true,
							icon: <FolderTreeIcon className="size-4" />,
						},
						...filesTabs.map(fileTabItem),
					]}
					active={activePath ? `file:${activePath}` : homeId}
					onSelect={(id) => {
						const path = id === homeId ? undefined : id.slice('file:'.length)
						guardFile(projectIdForEdits, path === activePath ? undefined : activePath, () =>
							updatePanelTabs((state) =>
								path === undefined
									? { ...state, active: undefined, browsing: false, line: undefined }
									: activatePanelTab(state, fileTab(path)),
							),
						)
					}}
					onClose={(id) => {
						const path = id.slice('file:'.length)
						guardFile(projectIdForEdits, path, () =>
							updatePanelTabs((state) => closePanelTab(state, fileTab(path))),
						)
					}}
				/>
			),
			body:
				project && filesEnabled ? (
					activePath ? (
						<LineFeedback.Provider value={lineFeedback}>
							<FilePanelBody
								edits={fileEdits}
								key={sessionId}
								api={api}
								projectId={project.id}
								projectName={project.name}
								activePath={activePath}
								line={panelTabs.line}
								editors={editors}
								dark={darkTheme}
								wide={false}
								browsing={false}
								onOpenPath={openProjectFile}
								onOpenInBrowser={canOpenFileInBrowser ? openFileInBrowser : undefined}
								onNotice={announce}
								refreshToken={filesRefresh}
								previewRefreshToken={previewRefresh}
								onExpandedFolders={setExpandedFileFolders}
								marks={fileMarks?.projectId === project.id ? fileMarks.marks : undefined}
							/>
						</LineFeedback.Provider>
					) : (
						<div className="file-panel" data-wide data-files-home>
							<FileTree
								key={sessionId}
								api={api}
								onExpandedFolders={setExpandedFileFolders}
								projectId={project.id}
								home
								onOpen={(path) => openProjectFile(path)}
								refreshToken={filesRefresh}
								marks={fileMarks?.projectId === project.id ? fileMarks.marks : undefined}
							/>
						</div>
					)
				) : (
					<div className="pane-empty">
						<p>Files are shown for a project folder.</p>
					</div>
				),
		}
	}
	const headerActions =
		headerActionsVisible && conversation ? (
			<div className="conversation-header-actions">
				<PaneButtons
					open={paneOpen}
					onToggle={togglePaneKind}
					unavailable={{
						...(filesEnabled ? {} : { files: 'Files are shown for a project folder.' }),
						...(terminalReady || stripTerminals.length > 0
							? {}
							: {
									terminal:
										terminalUnavailableReason({ bridge: Boolean(terminalBridge), project }) ??
										'Terminals are not available here.',
								}),
					}}
					changes={{ files: totals.files, added: totals.added, removed: totals.removed }}
					tasks={{
						show: showTasksButton(visibleJobs.length, paneOpen.tasks),
						running: visibleJobs.filter((job) => job.status === 'running').length,
					}}
					mac={macPlatform}
					disabled={loading || harnessBusy || frozen}
					viewOptions={{
						onSideChat:
							api.askSideChat && !palConversation && !externalHarness
								? () => runConversationAction('side-chat', conversation, null)
								: undefined,
						sideChatReason:
							loading || harnessBusy || frozen ? 'Wait for the conversation to open.' : undefined,
						children:
							sessionId && api.keepAwake && !palConversation ? (
								<KeepAwakeItem api={api} sessionId={sessionId} />
							) : null,
					}}
				/>
			</div>
		) : null
	// An engine that says it needs an account is remembered as signed out, so Settings > Updates can
	// say so. It is forgotten only on proof: a finished reply from a conversation on that engine.
	const signInEngine = signInHelpFor(
		savedSettings.error || rawError || project?.error || '',
	)?.engine
	const repliedEngine = thread.messages.some(
		(message) => message.role === 'assistant' && message.status !== 'pending' && message.text,
	)
		? surfaceEngine
		: undefined
	// biome-ignore lint/correctness/useExhaustiveDependencies: the two names are the whole input.
	useEffect(() => {
		if (signInEngine) setEngineSignedOut(signInEngine, true)
		else if (repliedEngine && repliedEngine !== 'namzu') setEngineSignedOut(repliedEngine, false)
	}, [signInEngine, repliedEngine])
	// What the sidebar draws. Until a project's own list arrives it shows that project's remembered
	// rows; the live state above is never mixed with them, so nothing that decides whether a
	// conversation or a tab exists can be fooled by a picture of last time.
	const sidebarSettled = useRef(false)
	// A project that stays slow must not hide a new row for good: once the person acts on the
	// sidebar, what is listed is what they are looking at. The snapshot still waits for the lists.
	const sidebarTouched = useRef(false)
	if (
		!sidebarSettled.current &&
		projectsLoaded &&
		catalogueReady &&
		projects.every((item) => item.status !== 'connecting') &&
		projects.every((item) => !(item.trusted && item.status === 'ready') || lists.has(item.id))
	) {
		sidebarSettled.current = true
		quietSidebarMotion.current = true
	}
	const rememberedRows = sidebarStart?.snapshot?.conversations
	const shownRows = useRef<ConversationView[]>([])
	const sidebarRows = stableConversationRows(
		withRememberedRows(
			conversations.filter(
				(view) =>
					view.palId || view.title !== 'New conversation' || threads[view.id]?.messages.length,
			),
			rememberedRows ?? [],
			lists,
			projects,
			removedCatalogue,
		),
		shownRows.current,
		deliveredKeys.current,
		sidebarSettled.current || sidebarTouched.current,
	)
	useLayoutEffect(() => {
		shownRows.current = sidebarRows
		quietSidebarMotion.current = false
	})
	// Pals the same way: the remembered ones stand in until the live list answers.
	const rememberedPals = sidebarStart?.snapshot?.pals
	const sidebarPals = useMemo<PalView[]>(
		() =>
			(palsLoading || palsLoadFailed) && rememberedPals
				? rememberedPals.map((item) => ({
						...item,
						purpose: '',
						revision: 0,
						workspace: '',
						model: null,
						createdAt: '',
						updatedAt: '',
					}))
				: pals,
		[palsLoading, palsLoadFailed, rememberedPals, pals],
	)
	const [expandedProjects, setExpandedProjects] = useState(initialExpanded)
	const reportExpanded = useCallback(
		(ids: string[]) =>
			setExpandedProjects((previous) => (previous.join('\n') === ids.join('\n') ? previous : ids)),
		[],
	)
	// What the archive held when last read, else what the last run remembered.
	// A read that left a project out is a partial count and is never taken for the whole. A
	// connected folder that is not trusted is never read (main refuses it), so it does not hold
	// the count back; one that is still connecting does, until it can be read.
	const archiveComplete = projects
		.filter(
			(item) =>
				!item.palId &&
				!item.isChat &&
				!item.missing &&
				item.status !== 'error' &&
				!(item.status === 'ready' && !item.trusted),
		)
		.every((item) => archived.read.has(item.id))
	const archivedCount =
		archived.load.status === 'ready' && archiveComplete
			? archived.load.rows.filter((item) => {
					const project = projects.find((entry) => entry.id === item.projectId)
					return project && !project.missing
				}).length
			: sidebarStart?.snapshot?.archivedCount
	// The picture for the next start, once the lists have settled; main keeps it on disk.
	const snapshotText =
		sidebarSettled.current && !palsLoading
			? JSON.stringify({
					v: 1,
					// A Pals read that failed says nothing about which Pals exist; last time's stand.
					pals: palsLoadFailed
						? (rememberedPals ?? [])
						: pals.map(({ id, name, appearance, paused }) => ({
								id,
								name,
								...(appearance ? { appearance } : {}),
								paused,
							})),
					conversations: snapshotConversations(
						rowsToRemember(sidebarRows, rememberedRows ?? [], lists, removedCatalogue),
						projects,
					),
					expandedProjects,
					...(archivedCount !== undefined ? { archivedCount } : {}),
				} satisfies SidebarSnapshot)
			: ''
	useEffect(() => {
		if (!snapshotText) return
		const value = JSON.parse(snapshotText) as SidebarSnapshot
		rememberSidebar({ snapshot: value })
		void api.setSidebarSnapshot?.(value).catch(() => undefined)
	}, [snapshotText, api])
	useEffect(() => rememberSidebar({ projects: projectRecords }), [projectRecords])
	// A remembered row that is clicked before its project has connected opens once the project
	// lists it, or says so if it turns out not to be there. A remembered Pal waits the same way.
	const waitingToOpen = useRef<{
		view: ConversationView
		collection: ConversationCollection
		// Null for an action on the row, which holds whatever the person opens meanwhile.
		navigation: number | null
		run?: (live: ConversationView) => void
	} | null>(null)
	const waitingPal = useRef<{ id: string; navigation: number } | null>(null)
	// Opening the tab in front on start is the app's doing, not the person's: a click made
	// before it began is still wanted after it, and only the person's own navigation retires it.
	const navigationSuperseded = useCallback(
		(since: number) =>
			navigation.current !== since && navigation.current !== restoreNavigation.current,
		[],
	)
	const [waitingTick, setWaitingTick] = useState(0)
	const openPalRef = useRef(openPal)
	openPalRef.current = openPal
	useEffect(() => {
		void waitingTick
		const waiting = waitingToOpen.current
		if (!waiting) return
		if (waiting.navigation !== null && navigationSuperseded(waiting.navigation)) {
			waitingToOpen.current = null
			return
		}
		const live = conversations.find((item) => item.id === waiting.view.id)
		if (live) {
			waitingToOpen.current = null
			if (waiting.run) waiting.run(live)
			else void act(() => openConversation(live, waiting.collection))
			return
		}
		const owner = projects.find((item) => item.id === waiting.view.projectId)
		if (
			lists.has(waiting.view.projectId) ||
			!owner ||
			owner.missing ||
			owner.status === 'error' ||
			(owner.status === 'ready' && !owner.trusted)
		) {
			waitingToOpen.current = null
			setError('This conversation is no longer available.')
		}
	}, [conversations, lists, projects, act, openConversation, waitingTick, navigationSuperseded])
	useEffect(() => {
		const waiting = waitingPal.current
		if (!waiting || palsLoading) return
		waitingPal.current = null
		if (navigationSuperseded(waiting.navigation)) return
		const live = pals.find((item) => item.id === waiting.id)
		if (live) void act(() => openPalRef.current(live))
	}, [palsLoading, pals, act, navigationSuperseded])
	const content = (
		<LinkRoutedToasts route={routeLink} focused={focused} pane={paneRoot}>
			{focused &&
				shell &&
				createPortal(
					<>
						<ExtensionsLayer
							api={api}
							pane={paneRoot}
							openSettings={() => openSettings('extensions')}
							closeSettings={closeSettings}
						/>
						{communicationOwner &&
							pal?.id === communicationOwner.palId &&
							sessionId === communicationOwner.sessionId && (
								<PalCommunicationDialog
									key={`${sessionId}:${pal.id}:${communicationOwner.tab ?? 'general'}`}
									api={api}
									sessionId={sessionId}
									pal={pal}
									tab={communicationOwner.tab}
									conversationTitle={(id) => conversations.find((item) => item.id === id)?.title}
									settings={{
										pal,
										disabled: palBusy || palsSaving,
										onCustomize: () => {
											setCommunicationOwner(undefined)
											showPalEditor(pal)
										},
										onTogglePause: () => {
											setCommunicationOwner(undefined)
											togglePalPaused(pal)
										},
										onDelete: api.deletePal
											? () => {
													setCommunicationOwner(undefined)
													requestPalDeletion(pal)
												}
											: undefined,
									}}
									onClose={() => setCommunicationOwner(undefined)}
									returnFocus={() =>
										communicationTrigger.current?.isConnected ? communicationTrigger.current : null
									}
								/>
							)}
						{(creatingPal || editingPal) && (
							<PalCustomizeDialog
								key={editingPal ? `${editingPal.id}:${editingPal.revision}` : 'new'}
								editing={editingPal}
								existingNames={pals
									.filter((item) => item.id !== editingPal?.id)
									.map((item) => item.name)}
								saving={palsSaving}
								error={palsError}
								model={draftPalModel}
								onModelChange={setDraftPalModel}
								onClose={() => {
									setCreatingPal(false)
									setEditingPal(undefined)
								}}
								onSave={savePal}
								onDelete={api.deletePal ? requestPalDeletion : undefined}
								loadProviders={api.palProviders}
								loadModels={api.palModels}
								preferredModel={composerModel}
							/>
						)}
						{folderAccess &&
							(() => {
								const target = folderAccess.pending
									? { id: folderAccess.projectId, ...folderAccess.pending }
									: projects.find((item) => item.id === folderAccess.projectId)
								if (!target) return null
								return (
									<FolderAccessDialog
										key={`folder-access:${target.id}:${folderAccess.broad ? 'broad' : folderAccess.risky ? 'risky' : 'review'}`}
										name={target.name}
										path={target.path}
										broad={folderAccess.broad?.kind}
										risky={folderAccess.risky?.found}
										details={folderAccess.risky?.details}
										incomplete={folderAccess.risky?.incomplete}
										changed={
											'settingsChanged' in target && !folderAccess.risky && !folderAccess.broad
												? target.settingsChanged
												: undefined
										}
										onClose={() => setFolderAccess(undefined)}
										returnFocus={() => document.querySelector<HTMLElement>('.welcome .primary')}
										onCancel={() => {
											const choose = Boolean(folderAccess.broad)
											setFolderAccess(undefined)
											if (choose) void act(openProject)
										}}
										onConfirm={async () => {
											// Confirming a known folder is consent the renderer captured: the person
											// already added it. A broad folder needs main's token; main answers an
											// unproven broad folder with a token, and this dialog asks again.
											if (folderAccess.pending) {
												const proof = folderAccess.broad?.token ?? folderAccess.risky?.token
												if (!proof || !api.trustFolder)
													throw new Error('Restart the desktop app, then choose the folder again.')
												// Sending is held from the answer until the first conversation is in front, not
												// only while it is made: the trusted folder is usable in between.
												const generation = ++navigation.current
												setLoading(true)
												try {
													const added = await api.trustFolder(proof)
													setFolderAccess(undefined)
													await landOnProject(added, generation)
												} finally {
													if (generation === navigation.current) setLoading(false)
												}
												return
											}
											const token = folderAccess.broad?.token ?? folderAccess.risky?.token
											const result = await api.trustProject(target.id, token)
											updateProject(result)
											setFolderAccess(
												result.broadFolder
													? { projectId: result.id, broad: result.broadFolder }
													: result.riskySettings
														? { projectId: result.id, risky: result.riskySettings }
														: undefined,
											)
										}}
									/>
								)
							})()}
						{deletingPal && (
							<ConfirmRemovalDialog
								key={`delete-pal:${deletingPal.id}:${deletingPal.revision}`}
								title={`Delete ${deletingPal.name}?`}
								description={palDeletionCopy(deletingPal).description}
								details={palDeletionCopy(deletingPal).details}
								actionLabel="Delete Pal"
								sideAction={[
									...(api.openPalFolder
										? [
												{
													label: 'Open folder',
													run: () =>
														(api.openPalFolder as (id: string) => Promise<void>)(deletingPal.id),
												},
											]
										: []),
									...(api.copyText
										? [
												{
													label: 'Copy path',
													run: () =>
														(api.copyText as (text: string) => Promise<void>)(
															deletingPal.workspace,
														),
												},
											]
										: []),
								]}
								onClose={() => setDeletingPal(undefined)}
								returnFocus={removalReturnFocus}
								onConfirm={() =>
									confirmedRemoval(async () => {
										if (!api.deletePal) throw new Error('Pal deletion is unavailable.')
										const result = await api.deletePal(deletingPal.id, deletingPal.revision)
										if (result.id !== deletingPal.id || result.deleted !== true)
											throw new Error('Pal deletion was not confirmed. Try again.')
									})
								}
							/>
						)}
						{rewinding && (
							<ConfirmRemovalDialog
								title={
									rewinding.both ? 'Restore code and conversation?' : 'Restore code to this prompt?'
								}
								description={
									rewinding.both
										? 'Restore covered file changes from this prompt onward and open a new conversation from before it. Files changed outside those replies are left alone.'
										: 'Restore covered file changes from this prompt onward. Files changed outside those replies are left alone.'
								}
								actionLabel={rewinding.both ? 'Restore both' : 'Restore code'}
								pendingLabel="Restoring…"
								tone="default"
								returnFocus={() => input.current}
								onClose={() => setRewinding(undefined)}
								onConfirm={async () => {
									if (!api.rewindCode || context.current.frozen)
										throw new Error('Wait for this conversation to finish moving.')
									const report = await api.rewindCode(rewinding.view.id, rewinding.before)
									setFilesRefresh(refreshAllFiles)
									const incomplete = report.kept > 0 || report.uncovered
									const files = `${report.changed} ${report.changed === 1 ? 'file' : 'files'}`
									notify(
										incomplete
											? `Restored ${files}. Some changes could not be restored.`
											: `Restored ${files}.`,
										{ tone: incomplete ? 'warning' : 'success' },
									)
									if (rewinding.both) await openFork(rewinding.view, rewinding.before)
								}}
							/>
						)}
						{undoingTurn && api.undoPreview && api.undoTurn && (
							<UndoDialog
								key={`undo:${undoingTurn.sessionId}:${undoingTurn.turnId}:${undoingTurn.redo}`}
								redo={undoingTurn.redo}
								queued={threads[undoingTurn.sessionId]?.queued.length ?? 0}
								onClose={() => setUndoingTurn(undefined)}
								returnFocus={() => input.current}
								loadPreview={(options) =>
									(api.undoPreview as NonNullable<typeof api.undoPreview>)(
										undoingTurn.sessionId,
										undoingTurn.turnId,
										undoingTurn.redo ? { redo: true } : options,
									)
								}
								apply={async (planToken, options) => {
									if (context.current.frozen)
										throw new Error('Wait for this conversation to finish moving.')
									const result = await (api.undoTurn as NonNullable<typeof api.undoTurn>)(
										undoingTurn.sessionId,
										undoingTurn.turnId,
										planToken,
										undoingTurn.redo ? { redo: true } : options,
									)
									// The files moved: the open file, the tree and the Changes view read the disk again.
									if (result.status !== 'plan-changed') {
										setFilesRefresh(refreshAllFiles)
										const summary = undoingTurn.redo
											? result.status === 'applied'
												? { text: 'Reply changes redone.', tone: 'success' as const }
												: { text: 'Some files could not be redone.', tone: 'warning' as const }
											: undoNotice(result)
										notify(summary.text, {
											tone: summary.tone,
											action: {
												label: 'Show',
												onClick: () => {
													openPane('changes')
												},
											},
										})
									}
									return result
								}}
							/>
						)}
						{renamingProject && (
							<RenameConversationDialog
								key={`rename-project:${renamingProject.id}`}
								heading="Rename project"
								description="This changes the name Namzu shows. The folder keeps its name. Leave the name empty to show the folder name."
								fieldLabel="Project name"
								maxLength={80}
								initialTitle={renamingProject.name}
								onClose={() => setRenamingProject(undefined)}
								returnFocus={() =>
									projectRenameTrigger.current?.isConnected
										? projectRenameTrigger.current
										: document.querySelector<HTMLElement>('.sidebar-new-conversation')
								}
								onSave={async (name) => {
									if (context.current.frozen)
										throw new Error('Wait for this conversation to finish moving.')
									if (!api.renameProject) throw new Error('Renaming a project is unavailable.')
									const renamed = await api.renameProject(renamingProject.id, name)
									setProjects((items) =>
										items.map((row) => (row.id === renamed.id ? renamed : row)),
									)
								}}
							/>
						)}
						{fileEdits.dialog}
						{renamingConversation && (
							<RenameConversationDialog
								key={`rename-conversation:${renamingConversation.id}`}
								initialTitle={renamingConversation.title}
								onClose={() => setRenamingConversation(undefined)}
								returnFocus={() =>
									renameTrigger.current?.isConnected ? renameTrigger.current : input.current
								}
								onSave={async (title) => {
									if (context.current.frozen)
										throw new Error('Wait for this conversation to finish moving.')
									if (!api.renameConversation) throw new Error('Renaming is unavailable.')
									upsertConversation(await api.renameConversation(renamingConversation.id, title))
								}}
							/>
						)}
						{removingConversation && (
							<ConfirmRemovalDialog
								key={`remove-conversation:${removingConversation.id}`}
								title="Archive this conversation?"
								description="It leaves your sidebar. Its history stays saved on this computer."
								actionLabel="Archive"
								pendingLabel="Archiving…"
								onClose={() => setRemovingConversation(undefined)}
								returnFocus={removalReturnFocus}
								onConfirm={() => confirmedRemoval(() => archiveConversation(removingConversation))}
							/>
						)}

						{deletingArchived && (
							<ConfirmRemovalDialog
								title="Permanently delete this conversation?"
								description="This cannot be undone. Project files and worktrees are untouched."
								actionLabel="Delete permanently"
								pendingLabel="Deleting…"
								onClose={() => setDeletingArchived(undefined)}
								returnFocus={removalReturnFocus}
								onConfirm={async () => {
									const id = deletingArchived.id
									if (!api.deleteConversation) throw new Error('Permanent deletion is unavailable.')
									await api.deleteConversation(id)
									withdrawFromArchiveNotice(id)
								}}
							/>
						)}
						{archivedPreview && (
							<Dialog.Root
								open
								onOpenChange={(open) => {
									if (!open) setArchivedPreview(undefined)
								}}
							>
								<Dialog.Portal>
									<Dialog.Backdrop className="dialog-scrim" />
									<Dialog.Viewport className="dialog-viewport">
										<Dialog.Popup className="dialog-popup max-w-2xl">
											<Dialog.Title className="dialog-title">
												{archivedPreview.view.title}
											</Dialog.Title>
											<Dialog.Description className="dialog-body">
												Restore this conversation to reply.
											</Dialog.Description>
											<div className="max-h-[55vh] overflow-y-auto">
												<Transcript thread={archivedPreview.thread} />
											</div>
											<textarea
												className="w-full"
												aria-label="Message"
												placeholder="Archived conversation"
												disabled
											/>
											<div className="dialog-actions">
												<Dialog.Close render={<Button variant="ghost-muted" />}>Close</Dialog.Close>
												<Button
													disabled={Boolean(restoringArchived)}
													onClick={() => restoreArchivedConversation(archivedPreview.view)}
												>
													Restore
												</Button>
											</div>
										</Dialog.Popup>
									</Dialog.Viewport>
								</Dialog.Portal>
							</Dialog.Root>
						)}

						{discardingDraft && (
							<ConfirmRemovalDialog
								key={`discard-draft:${discardingDraft.id}`}
								title="Discard draft?"
								description="This conversation has not been written in yet. Closing it throws away what you typed and any files you attached."
								actionLabel="Discard"
								pendingLabel="Discarding…"
								onClose={() => setDiscardingDraft(undefined)}
								returnFocus={removalReturnFocus}
								onConfirm={async () => {
									const target = discardingDraft
									const files = attached.get(target.id)
									// The removal runs inside confirmedRemoval; closing the tab waits for it, because
									// the tab's controller waits for every operation in flight and would wait for itself.
									await confirmedRemoval(async () => {
										draftEditRevisions.current.set(
											target.id,
											(draftEditRevisions.current.get(target.id) ?? 0) + 1,
										)
										draftsRef.current[target.id] = ''
										setDrafts((all) => ({ ...all, [target.id]: '' }))
										await api.saveDraft(target.id, '')
										for (const file of files) await api.removeAttachment(target.id, file.id)
										if (files.length > 0) await attached.reload(target.id)
									})
									await onAction({
										kind: 'close',
										groupId: group.id,
										tabId: target.id,
										remember: true,
									})
								}}
							/>
						)}
						{!settingsOpen && projectRemovalDialog}
						<CommandPalette
							open={commandOpen}
							onOpenChange={setCommandOpen}
							triggerRef={commandTrigger}
							fallbackFocusRef={input}
							items={commandItems}
							loading={commandListing.loading}
							notice={commandListing.notice}
							onRetry={refreshCommands}
							onQueryChange={conversationSearch.onQueryChange}
							textMatches={conversationSearch.matches}
						/>
						<WindowTitlebar
							appearance={appearance}
							onBack={() => void act(() => navigateHistory(-1))}
							onForward={() => void act(() => navigateHistory(1))}
							canGoBack={!historyLoading && navigationHistory.index > 0}
							canGoForward={
								!historyLoading && navigationHistory.index < navigationHistory.entries.length - 1
							}
							onToggleSidebar={toggleSidebar}
							sidebarExpanded={mobile ? sideOpen : !sideCollapsed}
							onOpenProject={() => void act(openProject)}
							onCreateProject={() => void act(createProject)}
							onNewConversation={() => void act(newConversation)}
							newConversationDisabled={loading}
							onError={setError}
						/>
						{railDrawn && (
							<NavigationRail
								section={railSection ?? 'home'}
								onHome={goHome}
								onSearch={openCommands}
								onCustomize={() => openCustomize()}
								onScheduled={() => {
									setScheduledFocus(undefined)
									openScheduled()
								}}
								onSettings={() => openSettings()}
								update={update}
								onOpenUpdates={() => openSettings('updates')}
							/>
						)}
						<Sidebar
							foot={
								<SidebarFoot
									section={railSection ?? 'home'}
									onCustomize={() => openCustomize()}
									onSettings={() => openSettings()}
									update={update}
									onOpenUpdates={() => openSettings('updates')}
								/>
							}
							scheduled={
								<ScheduledSidebarRow
									active={railSection === 'scheduled'}
									onClick={() => {
										setScheduledFocus(undefined)
										openScheduled()
									}}
								/>
							}
							projectsLoaded={projectsLoaded}
							activeProject={project}
							collapsedSections={collapsedSections}
							filter={filter}
							onFilterChange={setRecentsFilter}
							onBatch={runSidebarBatch}
							onSectionCollapsedChange={setSectionCollapsed}
							initialExpandedProjects={initialExpanded}
							onExpandedProjectsChange={reportExpanded}
							quietMotion={() => quietSidebarMotion.current}
							startSettled={sidebarSettled.current}
							projects={projects.filter((item) => !item.palId)}
							pals={
								<PalSidebarSection
									pals={sidebarPals}
									selectedId={palsPage ? undefined : pal?.id}
									unreadIds={unreadPals}
									markers={palMarkers}
									creating={palsPage}
									openingId={palOpening && !palOpening.failure ? palOpening.palId : undefined}
									loading={palsLoading && !rememberedPals}
									failed={palsLoadFailed}
									onRetry={() => setPalsRetry((value) => value + 1)}
									collapsed={collapsedSections.has('pals')}
									onCollapsedChange={(next) => setSectionCollapsed('pals', next)}
									onCreate={showPalOnboarding}
									onOpen={(value) => {
										if (!palsLoading) return void act(() => openPal(value))
										waitingPal.current = { id: value.id, navigation: navigation.current }
									}}
								/>
							}
							conversations={sidebarRows}
							projectId={palsPage ? '' : projectId}
							sessionId={palsPage ? '' : sessionId}
							conversationCollection={conversationCollection}
							rowActions={sidebarRowActions}
							threads={threads}
							backgroundWork={backgroundWork}
							unread={unreadConversations}
							open={sideOpen}
							onRemoveProject={api.removeProject ? requestProjectRemoval : undefined}
							onRenameProject={api.renameProject ? requestProjectRename : undefined}
							onRestartProject={restartProject}
							onLocateProject={
								api.locateProject ? (value) => void act(() => locateProject(value)) : undefined
							}
							onOpenProjectFolder={
								api.openProjectPath
									? (item) =>
											void act(
												() =>
													api.openProjectPath?.(item.id, '', 'file-manager') ?? Promise.resolve(),
											)
									: undefined
							}
							archive={
								api.archivedConversations
									? {
											view: archiveView,
											rememberedCount: sidebarStart?.snapshot?.archivedCount,
											onViewChange: setArchiveView,
											onShowArchived: showArchivedConversations,
											load: archived.load,
											onRetry: archived.refresh,
											restoringId: restoringArchived,
											onRestore: restoreArchivedConversation,
											onMore: archived.showMore
												? () =>
														void act(async () => {
															await archived.showMore?.()
														})
												: undefined,
											loadingMore: archived.loadingMore,
											onDelete: api.deleteConversation
												? (view, trigger) => {
														removalTrigger.current = trigger
														setDeletingArchived(view)
													}
												: undefined,
										}
									: undefined
							}
							collapsed={sideCollapsed}
							opening={loading}
							onClose={() => setSideOpen(false)}
							onOpenProject={() => void act(openProject)}
							onCreateProject={() => void act(createProject)}
							onNewConversation={() => void act(newConversation)}
							onSearch={openCommands}
							onProject={(id) => void act(() => selectProject(id))}
							onConversation={(view, collection) => {
								if (conversations.some((item) => item.id === view.id))
									return void act(() => openConversation(view, collection))
								sidebarTouched.current = true
								waitingToOpen.current = { view, collection, navigation: navigation.current }
								// Nothing is listed yet for this project: the effect above opens it when it is.
								setWaitingTick((value) => value + 1)
							}}
							terminals={terminalGroup?.tabs}
							activeTerminalId={activeTerminal?.id}
							onTerminal={(tab) =>
								void onAction({ kind: 'open', tabId: tab.id }).catch((failure) =>
									showError(failure, 'open the terminal'),
								)
							}
							onCloseTerminal={
								api.closeTerminal
									? (tab) =>
											void api
												.closeTerminal?.(tab.id)
												.catch((failure) => showError(failure, 'close the terminal'))
									: undefined
							}
						/>
					</>,
					shell,
				)}
			<main
				ref={paneRoot}
				inert={frozen}
				data-pane-id={group.id}
				data-moving={frozen}
				className="workspace"
				data-side-chat={sideChat?.sessionId === sessionId || undefined}
				data-conversation-bar={!stripVisible || undefined}
				data-pal-workspace={palWorkspace}
				data-computer-chat={computerPage ? chatMotion.renderedLayout : undefined}
				data-chat-minimized={computerPage && floatingChatMinimized}
				data-page={
					railSection === 'customize' || railSection === 'scheduled'
						? railSection
						: palsPage
							? 'pals'
							: computerPage
								? 'computer'
								: 'chat'
				}
			>
				<WorkspacePageHeader
					className="topbar workspace-conversation-header"
					aria-label="Conversation workspace"
				>
					{stripVisible && (normalTabs.length > 0 || stripTerminals.length > 0) ? (
						groupTabs
					) : barVisible ? (
						<ConversationBar
							title={barTitle}
							project={project?.isChat ? undefined : project?.name}
							disabled={loading || harnessBusy || frozen}
							drafts={keptDrafts}
							onSelectDraft={showTab}
							onRename={
								conversation && !activeTerminal && api.renameConversation
									? async (name) => {
											try {
												upsertConversation(
													(await api.renameConversation?.(conversation.id, name)) ?? conversation,
												)
											} catch (failure) {
												showError(failure, 'rename the conversation')
											}
										}
									: undefined
							}
							actions={
								conversation && !activeTerminal ? (
									<ConversationActionsMenu
										input={conversationActionInput(conversation)}
										mac={macPlatform}
										busy={loading || harnessBusy || frozen}
										label={`More options for ${barTitle}`}
										align="start"
										trigger={
											<Button
												type="button"
												variant="ghost-muted"
												size="icon-xs"
												className="conversation-bar-chevron"
												aria-label={`More options for ${barTitle}`}
											>
												<ChevronDownIcon className="size-4" aria-hidden="true" />
											</Button>
										}
										onAction={(id, trigger) => runConversationAction(id, conversation, trigger)}
									/>
								) : undefined
							}
						>
							{headerActions}
						</ConversationBar>
					) : !stripVisible && (pageOpen || palsPage) ? (
						<div className="flex-1" aria-hidden="true" />
					) : !pal && !project && !conversation ? (
						// The welcome page already says what to do; a breadcrumb of "Workspace" would repeat it.
						<div className="flex-1" aria-hidden="true" />
					) : (
						<WorkspaceBreadcrumb ariaLabel="Conversation breadcrumb" className="breadcrumb flex-1">
							<WorkspaceBreadcrumbItem className="breadcrumb-project shrink">
								<WorkspaceBreadcrumbText className="max-w-40" data-project-label>
									{pal?.name ?? project?.name ?? 'Workspace'}
								</WorkspaceBreadcrumbText>
							</WorkspaceBreadcrumbItem>
							<WorkspaceBreadcrumbSeparator className="breadcrumb-separator">
								<WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
							</WorkspaceBreadcrumbSeparator>
							<WorkspaceBreadcrumbItem current className="min-w-10 flex-1">
								<h2 className="min-w-0 flex-1">
									<WorkspaceBreadcrumbText data-conversation-title>
										{conversation?.title ?? 'Start a conversation'}
									</WorkspaceBreadcrumbText>
								</h2>
							</WorkspaceBreadcrumbItem>
						</WorkspaceBreadcrumb>
					)}
					{headerActionsVisible && !barVisible && headerActions}
				</WorkspacePageHeader>
				{computerPage && pal && palContextProps && (
					<PalComputerView
						id={computerIds.computerPanel}
						aria-labelledby={computerIds.computerTab}
						role="tabpanel"
						key={`${pal.id}:${palComputer?.generation ?? 'offline'}`}
						palName={pal.name}
						computer={{
							...palContextProps.computer,
							notice:
								presentComputerNotice(liveStream?.error, {
									setupRan: palSetup.state?.phase === 'ready',
								}) ?? palContextProps.computer.notice,
						}}
						screen={null}
						stream={activeStream}
						hideHeader
						loading={liveStream?.loading ?? false}
						onStreamReady={(id) => {
							if (computerOwner.current.streamId === id) computerInputReadyStream.current = id
						}}
						onStreamDisconnected={(id) => {
							if (computerOwner.current.streamId === id) invalidateComputerInput()
							void api
								.closePalComputerStream?.(id)
								.catch((failure) => showError(failure, 'close the live view'))
						}}
						control={palComputer?.control}
						controlBusy={controlBusy}
						inputBusy={inputBusy}
						inputEnabled={focused && !frozen}
						onBack={showPalChat}
						onRefresh={() => {
							invalidateComputerInput()
							setStreamRefresh((value) => value + 1)
						}}
						onStart={palContextProps.onStartComputer}
						onTakeOver={
							api.takeOverPalComputer
								? () => void act(() => changeComputerControl(true))
								: undefined
						}
						onRelease={
							api.returnPalComputerControl
								? () => void act(() => changeComputerControl(false))
								: undefined
						}
						onInput={api.palComputerInput ? sendComputerInput : undefined}
						onReleaseKeyboard={api.palComputerInput ? releaseComputerKeyboard : undefined}
						onKeyboardFocus={onComputerFocus}
					/>
				)}
				{computerPage &&
					(computerChat === 'hidden' || (computerChat === 'floating' && floatingChatMinimized)) && (
						<Button
							variant="glass"
							size="icon-sm"
							className="computer-chat-launcher"
							aria-label={floatingChatMinimized ? 'Restore chat' : 'Open floating chat'}
							onClick={() => {
								setComputerChat('floating')
								setFloatingChatMinimized(false)
							}}
						>
							<MessageSquare aria-hidden="true" />
						</Button>
					)}
				{computerPage && computerChat === 'hidden' && computerProfileOpen && palContextProps && (
					<div className="computer-profile-overlay">
						<PalContextCard {...palContextProps} />
					</div>
				)}
				{settingsOpen && (
					<SettingsDialog
						onClose={closeSettings}
						returnFocus={settingsReturnFocus}
						stacked={projectRemovalDialog}
						section={settingsSection}
						onSection={(section, focusId) => {
							settingsSectionPending.current = false
							setSettingsSection(section)
							setSettingsFocus(focusId)
						}}
						focusId={settingsFocus}
						request={settingsRequest}
						modelSettingsTarget={
							!pal && project?.trusted && project.status === 'ready'
								? {
										projectId,
										sessionId: permissionEngine === 'namzu' ? undefined : sessionId || undefined,
										engine: permissionEngine,
									}
								: undefined
						}
						engineTarget={{
							groupId: group.id,
							...(projectId ? { projectId } : {}),
							...(terminalReady
								? {
										onOpenTerminal: () => {
											closeSettings()
											void act(() => openShellTerminal())
										},
									}
								: {}),
							onShowOutput: (tabId) => {
								closeSettings()
								void onAction({ kind: 'activate', groupId: group.id, tabId }).catch((failure) =>
									showError(failure, 'switch tabs'),
								)
							},
						}}
						settings={desktopSettings}
						appearance={appearance}
						onAppearanceChange={setAppearance}
						projects={projects.filter((item) => !item.palId && !item.isChat)}
						onRemoveProject={api.removeProject ? requestProjectRemoval : undefined}
						onLocateProject={
							api.locateProject ? (value) => void act(() => locateProject(value)) : undefined
						}
						update={
							update
								? {
										...update,
										info: updateInfo,
										onDownload: api.downloadUpdate
											? () =>
													void api
														.downloadUpdate?.()
														.catch((failure) => showError(failure, 'download the update'))
											: undefined,
									}
								: undefined
						}
						usage={usageSettings}
						speech={speech}
						listening={listening}
						info={desktopInfo.info}
						infoError={desktopInfo.error}
						onOpenPlugins={() => openCustomize('plugins')}
						onOpenFolder={
							api.openDataFolder
								? (kind: DataFolderKind) =>
										void api
											.openDataFolder?.(kind)
											.catch((failure) => showError(failure, 'open the folder'))
								: undefined
						}
						now={Date.now()}
					/>
				)}
				{railSection === 'customize' && (
					<CustomizePage
						api={api}
						projectId={project?.trusted && project.status === 'ready' ? projectId : undefined}
						tab={customizeTab}
						onTabChange={setCustomizeTab}
						scope={pluginsKey}
						view={pluginStates[pluginsKey]?.value}
						loading={pluginStates[pluginsKey]?.loading ?? false}
						disabled={!project?.trusted || project.status !== 'ready'}
						contextLabel={project?.name}
						onLoadPlugins={loadPlugins}
						onSetEnabled={setPluginEnabled}
						onChooseSpace={showSpaces}
						onCreateSkill={() => window.dispatchEvent(new Event(NEW_SKILL_EVENT))}
						onTryInChat={(name) => {
							pendingSeed.current = `/${name} `
							void act(newConversation)
						}}
						onOpenConnector={() => openSettings('tools', 'mcpServers')}
						onAddConnector={() => {
							requestAddConnector()
							openSettings('tools', 'mcpServers')
						}}
						onRecordScreen={recording.available ? () => void act(startRecording) : undefined}
					/>
				)}
				{railSection === 'scheduled' && (
					<SchedulePage
						api={api}
						{...(scheduledFocus ? { focusName: scheduledFocus } : {})}
						onFocusHandled={() => setScheduledFocus(undefined)}
						onCreateWithNamzu={() => {
							pendingSeed.current = NEW_SCHEDULE_PROMPT
							void act(newConversation)
						}}
						onOpenSession={async (runSessionId, folder) => {
							// A run's conversation is kept with the task's folder; it opens here only when that
							// folder is one of the projects in this window.
							const target = folder
								? projects.find((item) => item.path === folder && !item.palId)
								: undefined
							if (!target) return false
							const view = (await api.conversations(target.id)).find(
								(item) => item.id === runSessionId,
							)
							if (!view) return false
							setRailSection(null)
							await openConversation(view)
							return true
						}}
					/>
				)}
				{palsPage && (
					<PalsPage
						model={draftPalModel}
						onModelChange={setDraftPalModel}
						onCustomize={() => showPalEditor()}
						opening={palOpening}
						onRetryOpening={() => {
							const target = pals.find((item) => item.id === palOpening?.palId)
							if (target) void act(() => beginOpeningPal(target))
						}}
						onCancelOpening={cancelOpeningPal}
						loadProviders={api.palProviders}
						loadModels={api.palModels}
						preferredModel={composerModel}
					/>
				)}

				{/* A trust dialog for the folder is the explanation; the banner behind it would repeat it. */}
				{!folderAccess &&
					!project?.missing &&
					(error || (project?.error && !openErrorStage) || savedSettings.error) && (
						<div className="connection-error">
							<ChatErrorBanner
								details={
									errorDetails && errorDetails.text === error ? errorDetails.details : undefined
								}
								message={
									project?.lost
										? lostConnectionText(project)
										: (externalHarness &&
												describeEngineFailure(
													savedSettings.error || rawError || project?.error || '',
													engineLabel(harnessView, permissionEngine),
												)) ||
											savedSettings.error ||
											error ||
											project?.error ||
											''
								}
								signIn={signInHelpFor(savedSettings.error || rawError || project?.error || '')}
								onOpenTerminal={
									terminalReady ? () => void act(() => openShellTerminal()) : undefined
								}
								onRetry={
									project?.lost && project.reconnecting
										? undefined
										: restoringTabs
											? () =>
													void act(async () => {
														const generation = navigation.current
														if (project?.status === 'error')
															updateProject(await api.reconnectProject(project.id))
														if (generation === navigation.current) {
															activation.current = null
															missingActivation.current = null
															setCatalogueReady(false)
															setError('')
															setTabRestoreAttempt((attempt) => attempt + 1)
														}
													})
											: project?.status === 'error'
												? () =>
														void act(async () =>
															updateProject(await api.reconnectProject(project.id)),
														)
												: savedSettings.error ||
														(project?.trusted &&
															(!providerReady || (!pal && api.harnesses && !harnessView)))
													? () => void act(retryConversationSetup)
													: undefined
								}
								retryLabel={project?.status === 'error' ? 'Reconnect' : 'Retry setup'}
								onDismiss={
									!restoringTabs && project?.status !== 'error' && !savedSettings.error
										? () => setError('')
										: undefined
								}
							/>
						</div>
					)}
				{activeTerminal && terminalSessionsHere && !pageOpen && !palsPage ? (
					<TerminalPane
						key={activeTerminal.id}
						tab={activeTerminal}
						session={terminalSessionsHere.get(activeTerminal.id)}
						focused={focused && !frozen}
						onClose={() =>
							void onAction({ kind: 'close', groupId: group.id, tabId: activeTerminal.id }).catch(
								(failure) => showError(failure, 'close the terminal'),
							)
						}
						onRestart={
							activeTerminal.kind === 'shell' && terminalReady && window.namzu.openTerminal
								? () =>
										// Not through `act`: closing a tab waits for every pending operation, this one too.
										void (async () => {
											// The same shell starts again in this pane, then the ended tab, which holds
											// nothing but its last screen, goes.
											await openShellTerminal()
											await onAction({
												kind: 'close',
												groupId: group.id,
												tabId: activeTerminal.id,
											})
										})().catch((failure) => showError(failure, 'restart the terminal'))
								: undefined
						}
					/>
				) : restoreHold ? (
					<RestoreSkeleton />
				) : !project && !projectsLoaded ? (
					// The list has not been read yet: not knowing is not the same as having none.
					<div className="welcome" aria-busy="true" />
				) : !project ? (
					<Empty className="welcome">
						<EmptyHeader className="max-w-lg px-8">
							<EmptyTitle>
								<h1>What would you like to work on?</h1>
							</EmptyTitle>
							<EmptyDescription>
								Open a project to pick up where you left off,
								<br />
								or start a new conversation.
							</EmptyDescription>
						</EmptyHeader>
						<AddProjectMenu
							disabled={loading}
							onCreate={() => void act(createProject)}
							onOpen={() => void act(openProject)}
							trigger={
								<Button type="button" className="primary" size="default">
									<Icon name="folder" />
									{ADD_PROJECT_LABEL}
								</Button>
							}
						/>
					</Empty>
				) : stage === 'connecting' ? (
					<ProjectConnecting key={project.id} name={project.name} />
				) : stage === 'error' && project.missing ? (
					<ProjectFolderMissing
						name={project.name}
						path={project.path}
						onLocate={
							api.locateProject
								? () => void act(() => locateProject(project))
								: () => void act(openProject)
						}
						onRemove={
							api.removeProject ? (trigger) => requestProjectRemoval(project, trigger) : undefined
						}
						removeDisabled={frozen}
					/>
				) : stage === 'error' ? (
					<ProjectOpenError
						message={project.error || 'Namzu could not connect to this folder.'}
						onRetry={() =>
							void act(async () => {
								// Show connecting at once; the answer replaces it.
								updateProject({ ...project, status: 'connecting', error: undefined })
								try {
									updateProject(await api.reconnectProject(project.id))
								} catch (failure) {
									updateProject(project)
									throw failure
								}
							})
						}
					/>
				) : stage === 'gate' ? (
					<Empty className="welcome">
						<EmptyHeader className="max-w-lg px-8">
							<EmptyTitle>
								<h1>Make this your workspace</h1>
							</EmptyTitle>
							<EmptyDescription className="project-path">{project.path}</EmptyDescription>
							<EmptyDescription>
								Namzu will work with the files in this folder.
								<br />
								{project.settingsChanged?.length
									? 'Its automatic settings changed since you last trusted it.'
									: 'Review the folder before allowing access.'}
							</EmptyDescription>
						</EmptyHeader>
						<Button
							type="button"
							className="primary"
							size="default"
							disabled={project.status !== 'ready'}
							onClick={() => setFolderAccess({ projectId: project.id })}
						>
							Review folder access
						</Button>
					</Empty>
				) : (
					<div
						className="chat-stage"
						ref={chatMotion.stageRef}
						inert={computerPage && !chatMotion.interactive}
						aria-hidden={computerPage && !chatMotion.interactive ? true : undefined}
						id={palWorkspace ? computerIds.chatPanel : undefined}
						role={palWorkspace ? 'tabpanel' : undefined}
						aria-labelledby={palWorkspace ? computerIds.chatTab : undefined}
						data-empty={!pal && !historyPending && thread.messages.length === 0}
						data-pal-context={Boolean(palContextProps) && !computerPage && palProfileOpen}
					>
						{palContextProps && !computerPage && palProfileOpen && (
							<PalContextCard {...palContextProps} />
						)}
						{palContextProps &&
							computerPage &&
							computerChat !== 'hidden' &&
							computerProfileOpen && (
								<div className="computer-profile-overlay">
									<PalContextCard {...palContextProps} />
								</div>
							)}
						{computerPage && (
							<header className="computer-floating-chat-heading">
								<Button
									variant="ghost-muted"
									size="icon-xs"
									aria-label="Minimize chat"
									onClick={() => setFloatingChatMinimized(true)}
								>
									<Minus aria-hidden="true" />
								</Button>
								<span>Chat</span>
								<Button
									variant="ghost-muted"
									size="icon-xs"
									aria-label="Dock chat panel"
									onClick={() => {
										setComputerChat('split')
										setFloatingChatMinimized(false)
									}}
								>
									<PanelLeftIcon />
								</Button>
							</header>
						)}
						<div className="conversation-lane">
							{historyPending && (
								<output className="notice conversation-refresh" aria-live="polite">
									{historyDisplay?.refreshing
										? 'Opening conversation…'
										: 'Conversation could not be loaded.'}
								</output>
							)}
							{historyDisplay?.sessionId === sessionId && historyDisplay.saved && (
								<output className="notice conversation-refresh">
									{historyDisplay.refreshing ? 'Updating conversation…' : 'Saved messages'}
								</output>
							)}
							<div
								className="transcript"
								data-history-state={
									historyPending
										? 'loading'
										: historyDisplay?.sessionId === sessionId && historyDisplay.saved
											? 'saved'
											: 'authoritative'
								}
								role={pal ? 'region' : undefined}
								aria-label={pal ? `${pal.name} conversation` : undefined}
								tabIndex={pal ? 0 : undefined}
								ref={transcriptScroll.ref}
							>
								<div className="conversation-body" aria-busy={historyPending}>
									{thread.partial && (
										<p className="notice">
											Showing the latest part of this conversation. The full record remains on this
											device.
										</p>
									)}
									{pal ? (
										<PalChatTranscript
											key={sessionId}
											thread={thread}
											name={pal.name}
											providerName={providerName(choice.provider, failedProviderLabel)}
											intro={conversation?.palGreeting}
											received={palOperatorMessages}
											pending={pendingMessages(thread)}
											pendingActions={pendingActions}
											pendingEditing={
												pendingEditing?.sessionId === sessionId ? pendingEditing.id : null
											}
											onPendingEditingChange={onPendingEditingChange}
											renderMessageAction={(message, key) => (
												<MessageActions text={message.text}>
													<LocalSpeechReadAloud
														speech={speech}
														messageId={key}
														text={message.text}
													/>
												</MessageActions>
											)}
										/>
									) : (
										<ProviderNameContext.Provider
											value={providerName(choice.provider, failedProviderLabel)}
										>
											<ProjectFilesContext.Provider value={projectFiles}>
												<BackgroundWorkContext.Provider value={openBackgroundWork}>
													<BackgroundJobsContext.Provider value={backgroundJobs}>
														<PalStartContext.Provider value={palStartControls}>
															<OutputCardsContext.Provider value={outputCardsValue}>
																<Transcript
																	key={sessionId || 'blank'}
																	thread={thread}
																	delegation={delegationActions}
																	sessionId={sessionId || undefined}
																	pending={pendingMessages(thread)}
																	pendingActions={pendingActions}
																	pendingEditing={
																		pendingEditing?.sessionId === sessionId
																			? pendingEditing.id
																			: null
																	}
																	onPendingEditingChange={onPendingEditingChange}
																	animate={!historyPending && !restoringTabs}
																	workDisclosures={
																		workDisclosureView.sessionId === sessionId
																			? workDisclosureView.choices
																			: undefined
																	}
																	onWorkDisclosureChange={(key, open) =>
																		onWorkDisclosureChange(sessionId, key, open)
																	}
																	onOpenTurnChanges={(path, turn) => {
																		focusChangesFile(path, turn)
																		openPane('changes')
																	}}
																	onOpenChangedFile={projectFiles ? openChangedFile : undefined}
																	onOpenPalInbox={openPalInbox}
																	onCopySummary={(text) =>
																		void copyToClipboard(text, 'Summary copied.').catch(() =>
																			notify('Copy is unavailable.', { tone: 'error' }),
																		)
																	}
																	onOpenTasks={() => {
																		openSessionPane()
																	}}
																	onUndoTurn={
																		api.undoPreview && api.undoTurn
																			? (turnId) => setUndoingTurn({ sessionId, turnId })
																			: undefined
																	}
																	onRedoTurn={
																		canRedo && api.undoPreview && api.undoTurn
																			? (turnId) =>
																					setUndoingTurn({ sessionId, turnId, redo: true })
																			: undefined
																	}
																	undoKept={undoKept}
																	projectRoot={project?.path}
																	closedWhileRunning={conversation?.closedWhileRunning === true}
																	onContinueStopped={
																		conversation?.closedWhileRunning === true &&
																		!thread.running &&
																		!loading &&
																		!restoringTabs &&
																		!frozen &&
																		project?.trusted &&
																		project.status === 'ready' &&
																		choice.provider &&
																		providerReady
																			? () => void act(() => retryReply(CONTINUE_STOPPED_PROMPT))
																			: undefined
																	}
																	stopShownBelow={stopShownBelow}
																	renderPromptAction={renderPromptAction}
																	renderMessageAction={(message, key) => (
																		<MessageActions
																			text={message.text}
																			onRetry={
																				retryable && retryable.reply === message
																					? () => void act(() => retryReply(retryable.prompt))
																					: undefined
																			}
																		>
																			<LocalSpeechReadAloud
																				speech={speech}
																				messageId={key}
																				text={message.text}
																			/>
																		</MessageActions>
																	)}
																/>
															</OutputCardsContext.Provider>
														</PalStartContext.Provider>
													</BackgroundJobsContext.Provider>
												</BackgroundWorkContext.Provider>
											</ProjectFilesContext.Provider>
										</ProviderNameContext.Provider>
									)}
									<TurnRecovery
										key={recoveryKey(sessionId, replyFailures)}
										retry={thread.retry}
										retrySavedMessage={retrySavedMessage}
										retryUnavailable={retryUnavailable}
										model={retryModel}
										failures={replyFailures}
										time={stopTime}
										onAction={(action) => {
											if (action === 'settings') openSettings('models', 'models')
											else if (action === 'continue') void act(continueWithoutReply)
										}}
										disabled={
											thread.running ||
											loading ||
											restoringTabs ||
											frozen ||
											project.status !== 'ready'
										}
										onRetry={
											api.retryTurn && thread.retry
												? () => {
														const retry = thread.retry
														const retryTurn = api.retryTurn
														// Retry runs on the model chosen now. The choice is applied the way a
														// send applies it, so a switch made after the stop is not lost.
														const route = { ...choice }
														const autoNow = autoRouting.active
														if (retry && retryTurn)
															void act(async () => {
																if (route.provider) await applyRoute(sessionId, route, autoNow)
																await retryTurn(sessionId, retry.turnId, retry.checkpointId)
															})
													}
												: retrySavedMessage && !retryUnavailable
													? () =>
															void act(async () => {
																if (choice.provider)
																	await applyRoute(sessionId, choice, autoRouting.active)
																await api.retryLastTurn?.(sessionId)
															})
													: undefined
										}
									/>
								</div>
							</div>
							{transcriptScroll.showLatest && !historyPending && (
								<Button
									className="transcript-latest"
									variant="glass"
									size="icon"
									aria-label="Jump to latest messages"
									title="Jump to latest messages"
									onClick={transcriptScroll.jumpToLatest}
								>
									<ArrowDown aria-hidden="true" />
								</Button>
							)}
							<Composer
								slashHandlers={slashHandlers}
								loadProjectFiles={
									filesEnabled && api.projectFileIndex
										? (id) =>
												api.projectFileIndex?.(id) ?? Promise.reject(new Error('no file list'))
										: undefined
								}
								toolServers={plusServers}
								variant={pal ? 'pal' : 'default'}
								surface={surfaceControl}
								pluginsSupported={!pal}
								toolsAvailable={palCanWork}
								blockedNotice={
									pal?.paused ? `${pal.name} is paused. Resume ${pal.name} to chat.` : undefined
								}
								draftDisabled={
									loading ||
									restoringTabs ||
									replacingTabs ||
									frozen ||
									Boolean(group.activeTabId && group.activeTabId !== sessionId)
								}
								inputRef={input}
								permissions={thread.permissions}
								palNames={palNames}
								palRunning={palRunning}
								onApproval={async (permission, response) => {
									// The card stays usable when the answer did not get through.
									let delivered = false
									await act(async () => {
										await api.respondPermission(permission.sessionId, permission.id, response)
										delivered = true
									})
									return delivered
								}}
								handoff={thread.handoff}
								onShowHandoffTab={
									// Nothing to show while the pane already has Namzu's tab in front of the person.
									thread.handoff?.window === 'pane' &&
									!(
										paneOpen.browser &&
										browserState?.active !== undefined &&
										browserState.active ===
											pickAgentTab(browserState.tabs, thread.handoff?.tabId)?.id
									)
										? () => showAgentTab(thread.handoff?.tabId)
										: undefined
								}
								onContinueHandoff={
									api.retryTurn && thread.handoff
										? async () => {
												const waiting = thread.handoff
												const resume = api.retryTurn
												if (waiting && resume)
													await act(() => resume(sessionId, waiting.turnId, waiting.checkpointId))
											}
										: undefined
								}
								onStopHandoff={
									api.stopHandoff && thread.handoff
										? async () => {
												const stop = api.stopHandoff
												if (stop) await act(() => stop(sessionId))
											}
										: undefined
								}
								onAnswerQuestion={async (permission, response) => {
									// The card stays open when the answer did not get through.
									let delivered = false
									await act(async () => {
										if (!api.answerQuestion)
											throw new Error('This window cannot answer a question.')
										await api.answerQuestion(permission.sessionId, permission.id, response)
										delivered = true
										if (permission.planApproval) await savedSettings.refresh(permission.sessionId)
									})
									return delivered
								}}
								projectName={project.name}
								starters={homeStarters(project)}
								emptyHeading={projectHomeHeading(project)}
								emptyHeadingParts={projectHomeHeadingParts(project)}
								projectId={project.id}
								sessionId={sessionId || undefined}
								projectPath={project.path}
								harnessView={harnessView}
								permissionEngine={permissionEngine}
								harnessBusy={harnessBusy || loading || restoringTabs || frozen}
								onHarnessChange={(engine) => void act(() => selectHarness(engine))}
								onRecheckEngines={() => act(retryConversationSetup)}
								attachmentsSupported={!externalHarness}
								reviewModes={offeredPermissionModes(permissionEngine, project.permissionModes)}
								permissionScope={draftOwner}
								onLeaveProject={() => void act(leaveProject)}
								projects={projects.filter((item) => !item.palId)}
								onSelectProject={(item) => selectProject(item.id)}
								onOpenProject={() => void act(openProject)}
								onCreateProject={() => void act(createProject)}
								empty={!pal && !historyPending && thread.messages.length === 0}
								draft={draft}
								onOpenReference={openReference}
								onDraftChange={(value) => changeDraft(draftOwner, value)}
								onMaterialPaste={(paste) => {
									pendingPaste.current = { owner: draftOwner, ...paste }
								}}
								providers={activeProviders}
								modelSelectionReady={
									project.status === 'ready' &&
									providerReady &&
									attached.loaded &&
									project.trusted &&
									!savedSettings.loading &&
									!harnessBusy &&
									!loading &&
									!restoringTabs
								}
								connected={
									project.status === 'ready' &&
									// A reply that stopped on a provider failure does not hold the conversation: sending
									// closes it and runs on the model selected now.
									(thread.retryClosable ||
										(!thread.retry && !thread.retryNotice && thread.reason !== 'paused')) &&
									palCanChat &&
									providerReady &&
									attached.loaded &&
									project.trusted &&
									!savedSettings.loading &&
									!harnessBusy &&
									!loading &&
									!restoringTabs
								}
								providersLoading={!providerReady}
								onOpenModelSettings={() => openSettings('models', 'models')}
								catalogueReady={
									project.status === 'ready' && providerReady && project.trusted && !harnessBusy
								}
								startingEngine={harnessBusy ? startingEngine : undefined}
								startFailed={Boolean(error)}
								modelPending={
									project.status === 'ready' &&
									project.trusted &&
									(!providerReady ||
										!attached.loaded ||
										savedSettings.loading ||
										harnessBusy ||
										loading ||
										restoringTabs)
								}
								choice={choice}
								allowRunningModelPick={!palConversation}
								deferredModel={savedSettings.value.modelPending}
								choiceUnchosen={choiceUnchosen}
								onChoiceChange={(value, source) => {
									// A Pal has one model, the Pal's own: choosing here changes the Pal (the same
									// thing its settings change), never a copy pinned to the conversation.
									if (pal) {
										if (source === 'person' && !followsPalModel(pal.model, value))
											void act(async () => {
												upsertPal(
													await api.updatePal(pal.id, pal.revision, {
														model: { provider: value.provider, model: value.model },
													}),
												)
											})
										return
									}
									void act(() =>
										savedSettings.save(draftOwner, {
											choice: value,
											modelPending:
												(source === 'person' && thread.running) || savedSettings.value.modelPending
													? true
													: undefined,
											// The saved effort stays while the new model offers it; the effect below
											// clears it once that model's levels are known and it does not.
											options:
												value.provider === choice.provider && value.model === choice.model
													? settings
													: { ...settings, speed: undefined },
											// A model picked by hand ends Auto; the picker settling or refreshing a label does not.
											...(source === 'person' && autoRouting.available
												? { autoRouting: false }
												: savedSettings.value.autoRouting !== undefined
													? { autoRouting: savedSettings.value.autoRouting }
													: {}),
										}),
									)
								}}
								auto={
									autoRouting.available
										? {
												active: autoRouting.active,
												onSelect: () =>
													void act(() =>
														savedSettings.save(draftOwner, {
															choice,
															options: { ...settings, speed: undefined },
															autoRouting: true,
															modelPending: thread.running
																? true
																: savedSettings.value.modelPending,
														}),
													),
											}
										: undefined
								}
								topSlot={
									recording.review ? (
										<RecordingReview
											view={recording.review}
											onEdit={(change) => void act(() => recording.edit(change))}
											onDiscard={() => void act(recording.discard)}
											onSend={async (note) => {
												const sent = await recording.send(draftOwner, note)
												const { text, references } = readReferenceDraft(
													draftsRef.current[draftOwner] ?? '',
												)
												const next = text.trim() ? `${text}\n\n${sent.text}` : sent.text
												changeDraft(draftOwner, formatReferenceDraft(next, references))
												await attached.reload(draftOwner)
											}}
										/>
									) : undefined
								}
								attachments={attached.files}
								attachmentsBusy={attached.busy}
								onAttach={() => void act(attached.pick)}
								onAddFiles={(files) => void act(() => attached.add(files))}
								onRemoveAttachment={(id) => void act(() => attached.remove(id))}
								settings={settings}
								capabilities={capabilities}
								notice={closedModeNote?.owner === draftOwner ? closedModeNote.text : undefined}
								onSettingsChange={(value) => {
									setClosedModeNote(null)
									void act(() =>
										savedSettings.save(draftOwner, keepAuto({ choice, options: value })),
									)
								}}
								plugins={pluginStates[pluginsKey]?.value}
								pluginsLoading={pluginStates[pluginsKey]?.loading ?? false}
								onOpenPlugins={() => void loadPlugins()}
								onSetPluginEnabled={setPluginEnabled}
								speechControl={
									<VoiceMicButton
										voice={voice}
										engine={listening}
										hasConversation={Boolean(sessionId)}
										onOpenSettings={() => openSettings('speech', 'voice-input')}
									/>
								}
								speechStatus={<VoiceInputStatus voice={voice} />}
								running={thread.running}
								stopping={isStopping(stopRequests, sessionId, thread)}
								history={composerHistory}
								liveInputSupported={thread.liveInputSupported && !palConversation}
								sending={sending[draftOwner] ?? false}
								usage={palConversation ? undefined : thread.usage}
								limits={usageLimits}
								contextPanel={contextPanelSource}
								tasks={
									// The job list is the freshest count; before it is read, the observer's.
									detailsWork.state === 'known' &&
									(detailsWork.running > 0 || taskChoices.sections.finished.length > 0)
										? {
												running: detailsWork.running,
												finished: taskChoices.sections.finished.length,
												open: paneOpen.tasks,
												onOpen: () => openBackgroundWork(),
											}
										: undefined
								}
								pullRequest={
									pullRequest
										? {
												pr: pullRequest,
												onOpen: () =>
													void act(() => api.openExternal?.(pullRequest.url) ?? Promise.resolve()),
											}
										: undefined
								}
								pending={pendingMessages(thread)}
								onEditPending={(id) => setPendingEditing({ sessionId, id })}
								editingPending={pendingEditing?.sessionId === sessionId}
								onSend={() => void act(send)}
								onQueue={() => void act(() => send('queue'))}
								onStop={() => {
									const target = sessionId
									setStopRequests((all) => requestStop(all, target, thread))
									void act(async () => {
										try {
											await api.cancel(target)
										} catch (failure) {
											setStopRequests((all) => clearStop(all, target))
											throw failure
										}
									})
								}}
							/>
							{speech.error && (
								<p className="inline-error" role="alert">
									{speech.error}
								</p>
							)}
						</div>
					</div>
				)}
				{commitFor && commitFor.sessionId === sessionId && api.commitPreview && api.commit && (
					<CommitDialog
						load={() =>
							api.commitPreview?.(commitFor.sessionId, commitFor.paths) ?? Promise.resolve(null)
						}
						run={(request) => {
							const owner = commitFor.sessionId
							return (
								api.commit?.(owner, request) ??
								Promise.reject(new Error('This engine cannot commit from here.'))
							)
						}}
						onClose={() => setCommitFor(undefined)}
						returnFocus={() => commitTrigger.current}
					/>
				)}
				{headerActionsVisible && (
					<PaneGrid
						layout={shownPaneLayout}
						update={updatePaneLayout}
						host={paneRoot}
						render={renderPane}
						shown={overlayPane}
						onShow={setOverlayPane}
						onHide={closeDetails}
						onClosed={focusPaneButton}
						onCloseSession={() =>
							openedAgent ? setAgentPane(undefined) : setSessionPanelOpen(false)
						}
						session={
							openedAgent ? (
								<DelegationPane
									key={openedAgent.child}
									label={openedAgent.label}
									read={readDelegation}
									close={() => setAgentPane(undefined)}
								/>
							) : sessionPanelActive && sessionPanelSummary ? (
								<SessionPanel
									summary={sessionPanelSummary}
									chatOnly={!project || Boolean(project.isChat)}
									jobs={panelJobs}
									jobsKnown={jobsSessionId === sessionId && !jobsLoading && !jobsError}
									now={clock}
									onClose={() => setSessionPanelOpen(false)}
									onCopyPath={
										project
											? () => void act(() => copyToClipboard(project.path, 'Path copied.'))
											: undefined
									}
									contextPanel={contextPanelSource}
									usage={thread.usage}
									outputs={outputs}
									onOpenOutput={openOutput}
									onOpenChanges={() => {
										openPane('changes')
									}}
									onOpenWork={() => {
										openSessionPane()
									}}
									detached={git?.projectId === gitProjectId && git?.value?.branch === null}
									sources={sources}
									attachReason={
										externalHarness
											? 'This engine does not take attachments.'
											: loading || restoringTabs || frozen
												? 'Wait for the conversation to finish loading.'
												: undefined
									}
									onAttach={() => void act(attached.pick)}
									onOpenArchived={
										project && !project.isChat && api.archivedConversations
											? showArchivedConversations
											: undefined
									}
									apps={thread.computerApps}
									computerBackend={thread.computerBackend}
									onRevokeApp={
										api.revokeComputerApp && sessionId
											? (app) =>
													void act(
														() => api.revokeComputerApp?.(sessionId, app) ?? Promise.resolve(),
													)
											: undefined
									}
									commit={
										api.commitPreview && api.commit && !externalHarness ? (
											<Button
												type="button"
												variant="ghost-muted"
												size="xs"
												className="session-commit"
												data-testid="session-commit"
												disabled={!commitState.enabled}
												title={commitState.reason}
												aria-label={
													commitState.reason
														? `Commit changes. ${commitState.reason}.`
														: 'Commit changes'
												}
												onClick={(event) => {
													commitTrigger.current = event.currentTarget
													setCommitFor({ sessionId, paths: commitPaths })
												}}
											>
												Commit changes
											</Button>
										) : undefined
									}
									onStopJob={stopJob}
									onOpenTask={(job) => openBackgroundWork({ id: job.id })}
									onOpenFinishedTasks={() => openBackgroundWork({ finished: true })}
								/>
							) : undefined
						}
					/>
				)}
				{sideChat?.sessionId === sessionId && (
					<SideChatPanel
						key={sideChat.key}
						api={api}
						sessionId={sessionId}
						context={thread.messages}
						question={sideChat.question}
						onClose={() => {
							setSideChat(undefined)
							input.current?.focus()
						}}
					/>
				)}
			</main>
		</LinkRoutedToasts>
	)
	return (
		<CommandShortcutsContext.Provider value={commandShortcuts}>
			{content}
		</CommandShortcutsContext.Provider>
	)
}
