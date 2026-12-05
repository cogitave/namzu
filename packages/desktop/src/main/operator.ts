import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, watch } from 'node:fs'
import { copyFile, lstat, mkdir, open as openFile, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import type {
	AcpRequestPermissionParams,
	AcpSessionPromptResult,
	AcpSessionUpdateNotification,
} from '@namzu/sdk'
import { MAX_ATTACHMENT_COUNT } from '../shared/attachment-limits.js'
import { splitAttachmentWrapper } from '../shared/attachment-wrapper.js'
import { needsYouIds } from '../shared/attention-state.js'
import type { BackgroundWorkStatus } from '../shared/background-work-protocol.js'
import {
	COMMIT_METHOD,
	COMMIT_PREVIEW_METHOD,
	type CommitOutcomeView,
	type CommitPreviewView,
	type CommitRequestView,
	readCommitOutcome,
	readCommitPreview,
} from '../shared/commit-protocol.js'
import { resolveComposerSendOptions } from '../shared/composer-send-options.js'
import {
	ACTIVITY_NOTIFICATION,
	COMPUTER_BACKEND_NOTIFICATION,
	COMPUTER_FRAME_NOTIFICATION,
	readComputerBackend,
	readComputerFrame,
} from '../shared/computer-protocol.js'
import {
	type EngineBrowserView,
	type InstalledSkillsView,
	type UserMcpServerChange,
	type UserMcpServerView,
	type UserMcpServersView,
	readEngineBrowser,
	readInstalledSkills,
	readUserMcpServersView,
} from '../shared/config-lists-protocol.js'
import {
	type ConfigSettingsView,
	readConfigSettingsView,
} from '../shared/config-settings-protocol.js'
import {
	CONTEXT_REQUEST,
	type ContextReport,
	readContextReport,
} from '../shared/context-protocol.js'
import { QUESTION_TOOL } from '../shared/conversation-status.js'
import type {
	CustomEndpointAction,
	CustomEndpointCheck,
	CustomEndpointsView,
} from '../shared/custom-endpoint-protocol.js'
import {
	type MarketplaceAddView,
	type MarketplaceAvailableView,
	type MarketplaceListView,
	type MarketplacePreviewView,
	type MarketplaceRemoveView,
	type MarketplaceReviewView,
	type MarketplaceUpdateView,
	OP_ID_PATTERN,
	OP_PROGRESS_NOTIFICATION,
	type PluginEnableView,
	type PluginInstallView,
	type PluginPlanView,
	type PluginStageView,
	type PluginUninstallView,
	type PluginUpdateCheckView,
	type PluginUpdateView,
	type SkillCatalogView,
	type SkillChangeView,
	type SkillCreateView,
	type SkillFileTextView,
	type SkillFilesView,
	type SkillInstallView,
	type SkillRemoveView,
	type SkillStageView,
	readMarketplaceAdd,
	readMarketplaceAvailable,
	readMarketplaceList,
	readMarketplacePreview,
	readMarketplaceRemove,
	readMarketplaceReview,
	readMarketplaceUpdate,
	readOpCancel,
	readOpProgress,
	readPluginEnable,
	readPluginInstall,
	readPluginPlan,
	readPluginStage,
	readPluginUninstall,
	readPluginUpdate,
	readPluginUpdateCheck,
	readSkillCatalog,
	readSkillChange,
	readSkillCreate,
	readSkillFileText,
	readSkillFiles,
	readSkillInstall,
	readSkillRemove,
	readSkillStage,
	withManifestDetails,
} from '../shared/customize-protocol.js'
import { isInRow } from '../shared/event-order.js'
import { ExpectedHostAnswer } from '../shared/expected-host-answer.js'
import { EXTENSION_BRIDGE_METHODS, readStateEvent } from '../shared/extensions-view.js'
import {
	type HistoryWorkSnapshot,
	restoreHistoryWork,
	seedStoredUsage,
} from '../shared/history-work.js'
import { readHooksReport } from '../shared/hooks-report.js'
import {
	LIMITS_NOTIFICATION,
	LIMITS_REFRESH_METHOD,
	type LimitsNotification,
	readLimitsNotice,
} from '../shared/limits-protocol.js'
import {
	type SavedMemoriesView,
	type SavedMemoryDetail,
	type SavedMemoryOutcome,
	type StandingInstructionsView,
	readSavedMemories,
	readSavedMemoryDetail,
	readSavedMemoryOutcome,
	readStandingInstructions,
} from '../shared/memory-protocol.js'
import { modelIdentityKey } from '../shared/model-memory.js'
import { OUTCOME_NOTIFICATION, readOutcomeNotice } from '../shared/outcome-protocol.js'
import { mayOpenWithSystem } from '../shared/output-files.js'
import type {
	PalPermissionChange,
	PalSubscriptionCreate,
	PalSubscriptionDisable,
} from '../shared/pal-communication-protocol.js'
import { duplicatePalNameMessage, isDuplicatePalName } from '../shared/pal-name.js'
import { readPermissionCalls, readPermissionResponse } from '../shared/permission-protocol.js'
import { engineFailureText } from '../shared/plain-error.js'
import { PREFERENCE_NOTIFICATION, readPreferenceRequest } from '../shared/preference-protocol.js'
import { type ThreadState, applyEvent, emptyThread, threadPhase } from '../shared/projection.js'
import type {
	AttachmentInput,
	AttachmentView,
	ChatMessage,
	ComposerModelSettings,
	ConversationSearchHit,
	ConversationView,
	DesktopEvent,
	DesktopRetryStatus,
	DesktopSendOptions,
	DesktopTurnHandoff,
	DesktopUndoOptions,
	DesktopUndoPreview,
	DesktopUndoResult,
	DraftSaveResult,
	DraftSettings,
	EngineTimingReport,
	ForkPrompt,
	ForkedConversation,
	HarnessView,
	HooksView,
	JobView,
	McpServersView,
	ModelCatalogueView,
	PalChanges,
	PalComputerInput,
	PalComputerStreamView,
	PalComputerView,
	PalCreateInput,
	PalInboxStartView,
	PalInput,
	PalScreenView,
	PalView,
	PermissionResponse,
	PermissionView,
	PluginInventoryView,
	ProjectChangeFile,
	ProjectChangesView,
	ProjectCompareReply,
	ProjectDiffView,
	ProjectFileContent,
	ProjectFileEntry,
	ProjectFileWriteResult,
	ProjectGitView,
	ProjectLinkResolution,
	ProjectPrView,
	ProjectRemovalResult,
	ProjectUntrust,
	ProjectView,
	ProviderConnectionView,
	ProviderTestResult,
	ProviderView,
	SavedToolOutput,
} from '../shared/protocol.js'
import { readProviderConnections } from '../shared/provider-connections.js'
import {
	ANSWER_QUESTION_METHOD,
	QUESTION_CLOSED_NOTIFICATION,
	QUESTION_NOTIFICATION,
	isPlanApprovalMode,
	readQuestionClosedNotice,
	readQuestionNotice,
	readQuestionNoticeIds,
	readQuestionResponse,
} from '../shared/question-protocol.js'
import { ReconnectRetries } from '../shared/reconnect-retry.js'
import { lastReplyText } from '../shared/reply.js'
import { isReviewModeId } from '../shared/review-modes.js'
import {
	SCHEDULE_ACTION_METHODS,
	SCHEDULE_METHODS,
	type ScheduleActionAnswer,
	type ScheduleHistoryAnswer,
	type ScheduleJobAnswer,
	type ScheduleJobsView,
	type ScheduleServiceAnswer,
	isScheduleActionName,
	isScheduleHistoryLimit,
	isScheduleJobId,
	readScheduleAction,
	readScheduleHistory,
	readScheduleJob,
	readScheduleJobs,
	readScheduleService,
} from '../shared/schedule-protocol.js'
import type { DesktopSettings } from '../shared/settings-protocol.js'
import {
	type SidebarFilter,
	type SidebarSectionId,
	collapsedSectionsFrom,
	isSidebarSection,
	sidebarFilterFrom,
} from '../shared/sidebar-sections.js'
import { readTaskUpdate, readTasks } from '../shared/task-protocol.js'
import { TITLE_NOTIFICATION, readTitleNotice } from '../shared/title-protocol.js'
import { readUndoPreview, readUndoResult, readUndoStatus } from '../shared/undo-protocol.js'
import type { UpdateBlocker } from '../shared/update-protocol.js'
import { USAGE_NOTIFICATION, readUsageNotice } from '../shared/usage-protocol.js'
import {
	type AgentPaneRelayLike,
	isAgentPaneRequest,
	paneNotification,
	serveAgentPane,
} from './agent-pane-acp.js'
import type { RelayEvent } from './agent-pane-relay.js'
import { AttachmentPreviewBudget } from './attachment-preview-budget.js'
import {
	admitAttachment,
	admitRecording,
	readChosenFile,
	validateAttachmentBatch,
} from './attachments.js'
import { type BackgroundWorkOwner, BackgroundWorkStatusTracker } from './background-work-status.js'
import { ComputerGrants } from './computer-grants.js'
import { ConversationUnread } from './conversation-unread.js'
import {
	type DesktopConversationSnapshot,
	DesktopConversationStore,
	type SavedArchivedDraft,
	type SavedLastModel,
} from './desktop-conversation-store.js'
import type { DesktopDiagnosticSink } from './diagnostics.js'
import { jobRows, jobTail } from './job-view.js'
import { type MadeFile, madeSince, scanFolder } from './made-files.js'
import { ModelListStore, type StoredModelList, modelListKey } from './model-list-store.js'
import { ModelMemoryStore } from './model-memory-store.js'
import { isNormalChatWorkspace, normalChatWorkspace } from './normal-chat-workspace.js'
import type { OpenIn, OpenTarget } from './open-in.js'
import { PalCommunicationManager } from './pal-communication.js'
import { palFolderToReveal } from './pal-folder.js'
import type { PalStreamProxy } from './pal-stream-proxy.js'
import { withPlainProgress } from './plain-progress.js'
import { createProjectCompare } from './project-compare.js'
import { projectDraftOwner } from './project-draft-owner.js'
import {
	ProjectFiles,
	ProjectPathError,
	confineProjectPath,
	resolveProjectLinks,
} from './project-files.js'
import { type ProjectNameStore, projectNameProblem } from './project-names.js'
import { parseUntrust, projectBusyReason, withoutProject } from './project-removal.js'
import { RuntimeClient, type RuntimeCommand } from './rpc-client.js'
import {
	type OutputAccess,
	type OutputDetail,
	describeOutputs,
	readOutput,
	resolveOutput,
	saveOutputCopy,
} from './session-output.js'
import { SignInAttempts } from './sign-in-attempts.js'
import { isSignedOutRefusal } from './signed-out.js'
import {
	ConversationHostChangedError,
	SupersededConversationSettingsError,
	readCurrent,
} from './superseded-settings.js'
import { terminalFolder } from './terminal-env.js'
import type { FolderTrustGuard } from './trusted-folders.js'
import {
	type LiveInputReceipt,
	type OwnedAttachment,
	type PendingMessage,
	TurnLedger,
} from './turn-ledger.js'
import { readUnreadFile, writeUnreadFile } from './unread-file.js'
import { mcpServerActionName } from './user-mcp-servers.js'

/** The engine's answer to a load of a conversation it already holds on this connection. */
const ENGINE_ALREADY_OPEN = 'is already open or being loaded on this connection'

/** The ranges of `prompt` a renderer says were pasted, or none when they do not fit it. */
function readPastedRanges(value: unknown, prompt: string): { start: number; end: number }[] {
	if (!Array.isArray(value) || value.length > 64) return []
	const ranges: { start: number; end: number }[] = []
	let floor = 0
	for (const item of value) {
		const range = item as { start?: unknown; end?: unknown } | null
		if (
			!range ||
			typeof range !== 'object' ||
			!Number.isInteger(range.start) ||
			!Number.isInteger(range.end) ||
			(range.start as number) < floor ||
			(range.end as number) <= (range.start as number) ||
			(range.end as number) > prompt.length
		)
			return []
		floor = range.end as number
		ranges.push({ start: range.start as number, end: range.end as number })
	}
	return ranges
}
export interface LiveInputStatus {
	available: boolean
	scopeId?: string
	inputs: { id: string; status: 'pending' | 'delivered' }[]
}
export function readLiveInputStatus(value: unknown): LiveInputStatus {
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new Error('Namzu returned an invalid live input status.')
	const row = value as Record<string, unknown>
	if (
		typeof row.available !== 'boolean' ||
		(row.scopeId !== undefined &&
			(typeof row.scopeId !== 'string' || !row.scopeId || row.scopeId.length > 400)) ||
		!Array.isArray(row.inputs) ||
		row.inputs.length > 20
	)
		throw new Error('Namzu returned an invalid live input status.')
	// An input this reader cannot use, or one in a state a newer engine added, is left out. A
	// message that is not listed is treated as not confirmed, never as delivered.
	const inputs: LiveInputStatus['inputs'] = []
	for (const item of row.inputs) {
		if (
			!item ||
			typeof item !== 'object' ||
			typeof item.id !== 'string' ||
			!item.id ||
			item.id.length > 400 ||
			(item.status !== 'pending' && item.status !== 'delivered')
		)
			continue
		inputs.push({ id: item.id, status: item.status })
	}
	return {
		available: row.available,
		...(typeof row.scopeId === 'string' ? { scopeId: row.scopeId } : {}),
		inputs,
	}
}
interface Project {
	view: ProjectView
	client: RuntimeClient
	providers?: ProviderView
	/** Display metadata from this connection's authoritative catalogue; never history admission. */
	conversationCatalogue?: Map<string, ConversationView>
}
interface ConversationRecord {
	view: ConversationView
	/** The words of the first message the title was made from; a title still equal to it is replaceable. */
	promptTitle?: string
	/** Stable UI ownership is separate from a replaceable, never-started runtime session. */
	runtimeSessionId: string
	hasPrompted: boolean
	reattaching?: Promise<void>
	/** A published replacement slot may need selection retry before it is ready. */
	replacement?: { client: RuntimeClient; id: string }
	/** Actual successful runtime choice, independent of unsubmitted composer settings. */
	providerSelection?: { provider: string; model?: string }
	providerSetupFailure?: string
	/** The host dropped under this conversation; its error line is cleared once Namzu reconnects. */
	connectionLost?: boolean
	selectionRevision?: number
	selectionPending?: boolean
	/** Settles when the selection in flight does; a read it overtook waits on it, then reads again. */
	selectionSettled?: Promise<void>
	client: RuntimeClient
	executionRevision?: number
	runSettled?: Promise<void>
	/** Waits for an in-flight Send now handoff before reconciling receipts. */
	takingInCall?: Promise<boolean>
	liveInputCalls?: Set<Promise<unknown>>
	liveInputRead?: Promise<LiveInputStatus | undefined>
	liveInputReadOnNextUpdate?: boolean
	draft: string
	draftRevision?: number
	draftSettings?: DraftSettings
	providers?: ProviderView
	projection: ThreadState
	/** Full-list reads never overwrite a newer streamed task mutation. */
	taskRevision?: number
	taskRead?: Promise<boolean>
	tasksClient?: RuntimeClient
	readyRead?: {
		client: RuntimeClient
		runtimeId: string
		executionRevision: number
		selectionRevision: number
		promise: Promise<void>
	}
	needsLoad?: boolean
	needsHistory?: boolean
	historyRead?: {
		client: RuntimeClient
		runtimeId: string
		executionRevision: number
		selectionRevision: number
		promise: Promise<void>
	}
	restorePending?: boolean
}
interface Conversation extends ConversationRecord {
	readonly turn: TurnLedger
	readonly running: boolean
	readonly admitting?: symbol
	readonly queue: TurnLedger['queue']
	readonly permissions: TurnLedger['permissions']
}
type ComputerAppsViewResult = import('../shared/computer-protocol.js').ComputerAppsView
/** A stored model list older than this is read again in the background. */
const MODEL_LIST_MAX_AGE_MS = 6 * 60 * 60 * 1000
// The CLI's own wording; only this notice describes the list rather than the conversation.
const MODEL_RETRY_AFTER_MS = 60 * 1000
const TRUNCATED_MODEL_NOTICE = 'Showing the first 4,096 models.'
interface ModelRead {
	view: ModelCatalogueView
	/** Present when the read was a usable list and is now stored. */
	entry?: StoredModelList
}
const CHANGE_STATUSES = new Set(['modified', 'added', 'deleted', 'renamed', 'untracked', 'binary'])

/** The host's changes answer, checked field by field; null when any part is malformed. */
export function checkedProjectChanges(value: unknown): ProjectChangesView | null {
	const raw = value as { files?: unknown; truncated?: unknown } | null
	if (
		!raw ||
		typeof raw !== 'object' ||
		!Array.isArray(raw.files) ||
		typeof raw.truncated !== 'boolean'
	)
		return null
	if (raw.files.length > 2_000) return null
	const pathOk = (path: unknown): path is string =>
		typeof path === 'string' &&
		path.length > 0 &&
		path.length <= 1_024 &&
		withoutControls(path) === path
	const count = (n: unknown): n is number =>
		typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
	const files: ProjectChangeFile[] = []
	for (const entry of raw.files as Record<string, unknown>[]) {
		if (
			!entry ||
			typeof entry !== 'object' ||
			!pathOk(entry.path) ||
			typeof entry.status !== 'string' ||
			!CHANGE_STATUSES.has(entry.status) ||
			!count(entry.added) ||
			!count(entry.removed) ||
			(entry.oldPath !== undefined && !pathOk(entry.oldPath))
		)
			return null
		files.push({
			path: entry.path,
			status: entry.status as ProjectChangeFile['status'],
			added: entry.added,
			removed: entry.removed,
			...(entry.oldPath === undefined ? {} : { oldPath: entry.oldPath as string }),
		})
	}
	return { files, truncated: raw.truncated }
}

/** One control-character filter for titles and git strings: C0, DEL and C1. */
function withoutControls(value: string): string {
	return Array.from(value)
		.filter((character) => {
			const code = character.codePointAt(0) as number
			return code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code < 0xa0)
		})
		.join('')
}
function withoutPin(view: ConversationView): ConversationView {
	const { pinned: _pinned, ...rest } = view
	return rest
}
/** Each project returns at most this many conversations for one search. */
const CONVERSATION_SEARCH_LIMIT = 20

const MCP_ORIGINS = ['your-config', 'this-project', 'project-file', 'plugin']
const MCP_STATES = ['connected', 'waiting', 'failed', 'idle', 'needs-setup']

function readSearchHits(value: unknown, projectId: string): ConversationSearchHit[] {
	const hits = (value as { hits?: unknown } | null)?.hits
	if (!Array.isArray(hits)) return []
	const out: ConversationSearchHit[] = []
	for (const hit of hits.slice(0, CONVERSATION_SEARCH_LIMIT)) {
		const { sessionId, excerpt, archived } = (hit ?? {}) as Record<string, unknown>
		if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 200) continue
		if (typeof excerpt !== 'string') continue
		out.push({
			conversationId: sessionId,
			excerpt: withoutControls(excerpt).slice(0, 240),
			...(typeof archived === 'boolean' ? { projectId, archived } : {}),
		})
	}
	return out
}

function readMcpServers(value: unknown): McpServersView | null {
	if (!value || typeof value !== 'object') return null
	const { servers, error } = value as { servers?: unknown; error?: unknown }
	if (!Array.isArray(servers)) return null
	const rows: McpServersView['servers'] = []
	for (const item of servers.slice(0, 200)) {
		const row = (item ?? {}) as Record<string, unknown>
		if (
			typeof row.name !== 'string' ||
			!row.name ||
			row.name.length > 64 ||
			!MCP_ORIGINS.includes(row.origin as string) ||
			!MCP_STATES.includes(row.state as string)
		)
			continue
		const text = (field: unknown, max: number) =>
			typeof field === 'string' && field ? withoutControls(field).slice(0, max) : undefined
		const reason = text(row.reason, 300)
		const detail = text(row.detail, 200)
		const plugin = row.origin === 'plugin' ? text(row.plugin, 64) : undefined
		const fingerprint = text(row.fingerprint, 128)
		rows.push({
			name: row.name,
			...(row.needsAuthorization === true ? { needsAuthorization: true } : {}),
			...(row.hasSignIn === true ? { hasSignIn: true } : {}),
			origin: row.origin as McpServersView['servers'][number]['origin'],
			state: row.state as McpServersView['servers'][number]['state'],
			...(reason ? { reason } : {}),
			...(detail ? { detail } : {}),
			...(plugin ? { plugin } : {}),
			...(fingerprint && row.state === 'waiting' ? { fingerprint } : {}),
		})
	}
	const failed =
		typeof error === 'string' && error ? withoutControls(error).slice(0, 300) : undefined
	return { servers: rows, ...(failed ? { error: failed } : {}) }
}

const HANDOFF_TEXT_KEYS = [
	'reason',
	'tool',
	'cause',
	'origin',
	'profile',
	'loginCommand',
	'tabId',
] as const
/** A handoff the host sent: every field a bounded string, so the card never draws a surprise. */
function validHandoff(value: unknown): value is DesktopTurnHandoff {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false
	const item = value as Record<string, unknown>
	const ids = ['turnId', 'checkpointId'].every(
		(key) =>
			typeof item[key] === 'string' && item[key] !== '' && (item[key] as string).length <= 200,
	)
	return (
		ids &&
		typeof item.reason === 'string' &&
		HANDOFF_TEXT_KEYS.every(
			(key) =>
				item[key] === undefined ||
				(typeof item[key] === 'string' && (item[key] as string).length <= 600),
		) &&
		(item.window === undefined ||
			item.window === 'visible' ||
			item.window === 'none' ||
			item.window === 'pane')
	)
}

/** What the model is told when a request for a call could not be put in front of the person. */
const NOT_SHOWN_FEEDBACK =
	"[Tool call not completed: the approval request for this call could not be shown, so the call did not run. Nobody refused it, so this is not the user's decision. Ask again if the action is still needed.]"

export class Operator {
	private readonly communication: PalCommunicationManager
	private communicationScope(sessionId: string, palId: string) {
		const session = this.session(sessionId)
		const project = this.project(session.view.projectId)
		const client = project.client
		const runtimeSessionId = session.runtimeSessionId
		const revision = this.palRecords.get(palId)?.revision
		const assertCurrent = () => {
			this.assertPalAvailable(palId)
			if (this.changingPals.has(palId))
				throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
			if (
				this.closing ||
				this.conversations.get(sessionId) !== session ||
				session.view.palId !== palId ||
				project.view.palId !== palId ||
				this.projects.get(project.view.id) !== project ||
				project.view.status !== 'ready' ||
				project.client !== client ||
				session.client !== client ||
				session.runtimeSessionId !== runtimeSessionId ||
				this.palRecords.get(palId)?.revision !== revision
			)
				throw new ExpectedHostAnswer('This Pal conversation changed. Open Communication again.')
		}
		assertCurrent()
		return { client, runtimeSessionId, assertCurrent }
	}
	palCommunication(sessionId: string, palId: string) {
		return this.communication.read(sessionId, palId)
	}
	/**
	 * The renderer asks as soon as it shows a Pal conversation, which can be before main has finished
	 * opening it (or after it closed). Nothing has been sent from a conversation that is not open, so
	 * the answer is an empty inbox, not an error that the handler would log; the renderer asks again
	 * when a turn starts or ends.
	 */
	async palInbox(sessionId: string, palId: string) {
		if (typeof sessionId === 'string' && !this.conversations.has(sessionId)) return []
		return this.communication.inbox(sessionId, palId)
	}
	updatePalPermission(sessionId: string, palId: string, change: PalPermissionChange) {
		return this.changePalCommunication(palId, () =>
			this.communication.updatePermission(sessionId, palId, change),
		)
	}
	createPalSubscription(sessionId: string, palId: string, input: PalSubscriptionCreate) {
		return this.changePalCommunication(palId, () =>
			this.communication.createSubscription(sessionId, palId, input),
		)
	}
	disablePalSubscription(sessionId: string, palId: string, input: PalSubscriptionDisable) {
		return this.changePalCommunication(palId, () =>
			this.communication.disableSubscription(sessionId, palId, input),
		)
	}
	private async changePalCommunication<T>(palId: string, change: () => Promise<T>): Promise<T> {
		this.assertPalAvailable(palId)
		if (this.changingPals.has(palId) || this.changingPalCommunication.has(palId))
			throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		this.changingPalCommunication.add(palId)
		try {
			return await change()
		} finally {
			this.changingPalCommunication.delete(palId)
		}
	}
	private closing = false
	private registryClient?: RuntimeClient
	private registryStarting?: Promise<RuntimeClient>
	private chatStarting?: Promise<ProjectView>
	/** Retain shutdown authority even when a disconnected client leaves its UI slot. */
	private readonly ownedClients = new Set<RuntimeClient>()
	/** Stops forwarding the Browser pane's events to the engines. */
	private readonly stopPaneEvents?: () => void
	private readonly palRecords = new Map<string, PalView>()
	private readonly computerAuthorityEpochs = new Map<string, number>()
	private readonly operatorComputers = new Map<string, string>()
	private readonly computerViewers = new Map<
		string,
		{ palId: string; client: RuntimeClient; onClosed: () => void }
	>()
	private readonly changingPals = new Set<string>()
	private readonly changingPalCommunication = new Set<string>()
	private readonly deletedPals = new Map<string, number>()
	private readonly deletingPals = new Map<
		string,
		{ expectedRevision: number; projectIds: string[]; sessionIds: string[] }
	>()
	private readonly openingPals = new Map<string, number>()
	private readonly startingPalComputers = new Set<string>()
	private readonly startingPalConversations = new Map<string, number>()
	private readonly archivingConversations = new Set<string>()
	private readonly pendingConversationRemovals = new Set<string>()
	private readonly removedConversations = new Map<string, boolean>()
	/**
	 * `respectGitignore` as the engine holds it. Asked at each listing and kept a few seconds, so a
	 * change in Settings reaches the next listing without a request per folder. Any failure keeps
	 * the safe answer: ignored files stay hidden.
	 */
	private respectGitignoreCache: { at: number; value: Promise<boolean> } | undefined
	private respectGitignore(): Promise<boolean> {
		const now = Date.now()
		if (this.respectGitignoreCache && now - this.respectGitignoreCache.at < 3_000)
			return this.respectGitignoreCache.value
		const value = (async () => {
			try {
				const view = readConfigSettingsView(
					await (await this.providerHost()).request('namzu/config/get'),
				)
				const state = view.settings.find((entry) => entry.path === 'respectGitignore')
				const effective = state?.effective ?? (state?.set ? state.value : undefined)
				return effective !== false
			} catch {
				return true
			}
		})()
		this.respectGitignoreCache = { at: now, value }
		return value
	}
	private readonly projectFiles = new ProjectFiles({
		respectGitignore: () => this.respectGitignore(),
	})
	private readonly conversationTitles = new Map<string, string>()
	/** Archived rows last shown per project, so a restore knows which project owns the id. */
	private readonly archivedDrafts = new Map<string, SavedArchivedDraft>()
	private readonly archivedOwners = new Map<string, string>()
	private readonly recentSearchRows = new Map<string, ConversationView>()
	private readonly projects = new Map<string, Project>()
	private readonly removingProjects = new Set<string>()
	private readonly projectStarting = new Map<string, Promise<ProjectView>>()
	private readonly conversations = new Map<string, Conversation>()
	private readonly projectDrafts = new Map<
		string,
		{ draft: string; draftSettings?: DraftSettings }
	>()
	private readonly attachmentFiles = new Map<string, OwnedAttachment>()
	private readonly attachmentPreviews = new AttachmentPreviewBudget()
	private readonly changingPlugins = new Set<string>()
	/** Conversations closing a paused turn: the one admission that may put its message back. */
	private readonly continuing = new Set<string>()
	private readonly backgroundWork: BackgroundWorkStatusTracker
	private readonly desktopStore?: DesktopConversationStore
	readonly modelMemory: ModelMemoryStore
	private readonly modelLists?: ModelListStore
	private readonly modelReads = new Map<string, Promise<ModelRead>>()
	/** Keys read from the CLI in this app run, so a stored list is revalidated once per launch. */
	private readonly modelsRevalidated = new Set<string>()
	/** Keys whose list the CLI contradicted; the next read refreshes them regardless of age. */
	private readonly modelsStale = new Set<string>()
	/** When a failed background read may be tried again, per key. */
	private readonly modelsRetryAt = new Map<string, number>()
	private savedDesktop?: DesktopConversationSnapshot
	/** The model last picked per engine; a new conversation of that engine starts from it. */
	private readonly lastModels = new Map<string, SavedLastModel>()
	/** Pals with a message from the person they have not opened; survives a restart. */
	private readonly unreadPals = new Set<string>()
	/** Conversations whose turn ended while no window showed them; main alone decides this. */
	private readonly unreadConversations: ConversationUnread
	/** Which Recents filter the person chose; survives a restart. */
	private recentsFilter: SidebarFilter = 'all'
	/** Sidebar sections the person folded away; survives a restart. */
	private readonly collapsedSections = new Set<SidebarSectionId>()
	constructor(
		private readonly command: RuntimeCommand,
		private readonly publish: (event: DesktopEvent) => void,
		private readonly registryDirectory?: string,
		private readonly diagnostics?: DesktopDiagnosticSink,
		private readonly streamProxy?: Pick<PalStreamProxy, 'onClosed' | 'open' | 'close'>,
		private readonly openIn?: Pick<OpenIn, 'editors' | 'open'>,
		private readonly folderGuard?: FolderTrustGuard,
		private readonly options: {
			autoReconnect?: boolean
			newConversationModel?: () => DesktopSettings['newConversationModel']
			projectNames?: ProjectNameStore
			/** The conversations some open window is showing right now. */
			viewedConversations?: () => ReadonlySet<string>
			openConversationTabs?: () => ReadonlySet<string>
			/** The conversations that need the person changed; called with every one that does. */
			attentionChanged?: (
				ids: string[],
				/** The same ids split by what is waiting: an approval or a question. */
				byKind: { permission: string[]; question: string[] },
			) => void
			/**
			 * Names of this application's own windows, as the engine reports an application. The agent
			 * is never allowed into them, so it cannot answer its own questions.
			 */
			ownAppNames?: () => readonly string[]
			/** Saves preferences the agent changed with the person's yes; the engine has checked, the caller checks again. */
			applyPreferences?: (patch: Partial<DesktopSettings>) => void
			/**
			 * A conversation needs the main window and the pill cannot answer it: bring the window
			 * forward once if it is covered. `question` is a turn that ended asking something.
			 */
			needsMainWindow?: (reason: 'approval' | 'question', sessionId: string) => void
			/**
			 * The agent's browser in the Browser pane: the relay that owns the tabs, and whether the
			 * setting still leaves the agent's browser work to it (read at every request).
			 */
			agentPane?: { relay: AgentPaneRelayLike; allowed: () => boolean }
			/**
			 * What the system notifications need to know. Facts only (a conversation id, how a turn
			 * ended); never a message, a file or a command.
			 */
			notices?: {
				/** Every conversation waiting on the person, Pals included, split by an approval or a question. */
				needsYou(permission: string[], question: string[]): void
				turnStarted(id: string): void
				turnEnded(
					id: string,
					outcome: 'finished' | 'failed' | 'other',
					pal: boolean,
					reply?: string,
				): void
			}
		} = {},
	) {
		this.unreadConversations = new ConversationUnread()
		this.backgroundWork = new BackgroundWorkStatusTracker((event) => this.publish(event))
		this.communication = new PalCommunicationManager(
			this.communicationScope.bind(this),
			diagnostics,
		)
		streamProxy?.onClosed((id) => this.closePalComputerStream(id))
		this.stopPaneEvents = options.agentPane?.relay.onEvent((event) => this.sayPaneEvent(event))
		this.modelMemory = new ModelMemoryStore(registryDirectory, (error) =>
			diagnostics?.record('ipc_failed', { operation: 'modelMemory', error }),
		)
		if (registryDirectory) {
			this.modelLists = new ModelListStore(registryDirectory, {
				onError: (error) => diagnostics?.record('ipc_failed', { operation: 'models', error }),
			})
			this.desktopStore = new DesktopConversationStore(registryDirectory)
			this.unreadConversations = new ConversationUnread(readUnreadFile(registryDirectory))
			try {
				this.savedDesktop = this.desktopStore.read()
				for (const [id, title] of Object.entries(this.savedDesktop?.conversationTitles ?? {}))
					this.conversationTitles.set(id, title)
				for (const item of this.savedDesktop?.archivedDrafts ?? [])
					this.archivedDrafts.set(item.sessionId, item)
				for (const item of this.savedDesktop?.projectDrafts ?? [])
					this.projectDrafts.set(item.ownerId, {
						draft: item.draft,
						...(item.draftSettings ? { draftSettings: structuredClone(item.draftSettings) } : {}),
					})
				for (const [engine, item] of Object.entries(this.savedDesktop?.lastModels ?? {}))
					this.lastModels.set(engine, { ...item })
				for (const palId of this.savedDesktop?.unreadPals ?? []) this.unreadPals.add(palId)
				this.recentsFilter = sidebarFilterFrom(this.savedDesktop?.sidebarFilter)
				for (const id of this.savedDesktop?.collapsedSections ?? []) this.collapsedSections.add(id)
				for (const item of this.savedDesktop?.attachments ?? [])
					this.attachmentFiles.set(item.view.id, structuredClone(item))
			} catch (error) {
				diagnostics?.record('project_restore_failed', { error })
			}
		}
	}
	/**
	 * What keeps an app update from restarting the process right now. A status that is only
	 * unknown or unavailable is not a reason: an engine that cannot report is covered while it runs.
	 */
	updateBlockers(): UpdateBlocker[] {
		const found = new Set<UpdateBlocker>()
		for (const item of this.conversations.values()) {
			if (item.running || item.admitting || item.queue.length) found.add('turn-running')
			if (item.permissions.size) found.add('permission-pending')
		}
		for (const status of Object.values(this.backgroundWork.snapshot()))
			if (status.state === 'known' && status.runningCount > 0) found.add('background-work')
		return [...found]
	}
	/** Whether a conversation on this engine has a reply running, queued, or a permission waiting. */
	engineBusy(engine: 'codex-cli' | 'claude-code'): boolean {
		for (const item of this.conversations.values())
			if (
				item.view.harness === engine &&
				(item.running || item.admitting || item.queue.length || item.permissions.size)
			)
				return true
		return false
	}
	/**
	 * Ends the idle servers every project's runtime keeps for this engine, so an update can replace
	 * its program. A runtime that is gone, or too old to know the call, is skipped.
	 */
	async releaseEngine(engine: 'codex-cli' | 'claude-code'): Promise<void> {
		await Promise.all(
			[...this.projects.values()].map(async (project) => {
				if (project.view.status !== 'ready' || project.view.palId) return
				try {
					await project.client.request('namzu/harnesses/release', { engine })
				} catch (error) {
					this.diagnostics?.record('cli_request_failed', {
						operation: 'releaseEngine',
						error,
					})
				}
			}),
		)
	}
	/**
	 * The engine's program changed on disk: every stored model list for it is dropped and the next
	 * read asks the new build. Open pickers read again.
	 */
	engineUpdated(engine: 'codex-cli' | 'claude-code'): void {
		this.modelLists?.forgetEngine(engine)
		for (const set of [this.modelsRevalidated, this.modelsStale])
			for (const key of [...set]) if (key.startsWith(`${engine}/`)) set.delete(key)
		for (const key of [...this.modelsRetryAt.keys()])
			if (key.startsWith(`${engine}/`)) this.modelsRetryAt.delete(key)
		this.emit({ kind: 'model-catalogue-updated', engine, provider: engine })
	}
	/** Volatile UI knowledge. Missing entries are unknown, never zero. */
	backgroundWorkStatuses(): Record<string, BackgroundWorkStatus> {
		const statuses = this.backgroundWork.snapshot()
		for (const session of this.conversations.values()) {
			if (session.view.palId) continue
			if (session.view.harness === 'codex-cli' || session.view.harness === 'claude-code')
				statuses[session.view.id] = { state: 'unavailable' }
		}
		return statuses
	}
	/** Observe only an exact connected ordinary Namzu owner. */
	trackBackgroundWork(sessionId: string): void {
		const session = this.conversations.get(sessionId)
		if (!session || session.view.palId || !session.hasPrompted) {
			this.backgroundWork.invalidate(sessionId)
			return
		}
		if (session.view.harness === 'codex-cli' || session.view.harness === 'claude-code') {
			this.backgroundWork.invalidate(sessionId, { state: 'unavailable' })
			return
		}
		const project = this.projects.get(session.view.projectId)
		if (
			!project ||
			project.view.status !== 'ready' ||
			!project.view.trusted ||
			session.client !== project.client
		) {
			this.backgroundWork.invalidate(sessionId)
			return
		}
		const client = project.client
		const runtimeSessionId = session.runtimeSessionId
		const owner: BackgroundWorkOwner = {
			projectId: project.view.id,
			sessionId,
			runtimeSessionId,
			connection: client,
		}
		const current = () =>
			!this.closing &&
			this.projects.get(project.view.id) === project &&
			project.view.status === 'ready' &&
			project.view.trusted &&
			this.conversations.get(sessionId) === session &&
			session.client === client &&
			session.runtimeSessionId === runtimeSessionId &&
			session.hasPrompted &&
			!session.view.palId &&
			(!session.view.harness || session.view.harness === 'namzu')
		this.backgroundWork.observe(
			owner,
			() => client.request('namzu/jobs/list', { sessionId: runtimeSessionId }, 8_000),
			current,
		)
	}
	/** Private desktop metadata restores view/draft identities; submitted prompts are never replayed. */
	private persistDesktop(reportOnly = false): void {
		if (!this.desktopStore) return
		const projects = new Map((this.savedDesktop?.projects ?? []).map((item) => [item.id, item]))
		for (const { view } of this.projects.values())
			projects.set(view.id, { id: view.id, path: view.path })
		const conversations = new Map(
			(this.savedDesktop?.conversations ?? []).map((item) => [item.view.id, item]),
		)
		for (const item of this.conversations.values())
			conversations.set(item.view.id, {
				view: { ...item.view },
				runtimeSessionId: item.runtimeSessionId,
				hasPrompted:
					!!item.needsHistory ||
					(item.hasPrompted &&
						(!item.view.palId ||
							item.projection.messages.some((message) => message.role === 'user'))),
				draft: item.draft,
				...(item.draftSettings ? { draftSettings: structuredClone(item.draftSettings) } : {}),
				...(item.providerSelection ? { providerSelection: { ...item.providerSelection } } : {}),
			})
		const snapshot: DesktopConversationSnapshot = {
			version: 1,
			projects: [...projects.values()],
			conversations: [...conversations.values()],
			archivedDrafts: [...this.archivedDrafts.values()],
			conversationTitles: Object.fromEntries(this.conversationTitles),
			projectDrafts: [...this.projectDrafts].map(([ownerId, item]) => ({
				ownerId,
				...structuredClone(item),
			})),
			...(this.lastModels.size ? { lastModels: Object.fromEntries(this.lastModels) } : {}),
			...(this.unreadPals.size ? { unreadPals: [...this.unreadPals] } : {}),
			sidebarFilter: this.recentsFilter,
			...(this.collapsedSections.size
				? { collapsedSections: collapsedSectionsFrom([...this.collapsedSections]) }
				: {}),
			attachments: [...this.attachmentFiles.values()]
				// A screen recording stays in memory: it is never written to the drafts file.
				.filter((item) => item.draft && !item.recording)
				.map((item) => ({ ...item, draft: true as const })),
		}
		try {
			this.desktopStore.write(snapshot)
			this.savedDesktop = snapshot
		} catch (error) {
			this.diagnostics?.record('ipc_failed', { operation: 'saveDraft', error })
			if (reportOnly) return
			throw new Error('Namzu could not save desktop drafts. Check diagnostic storage and retry.')
		}
	}
	restoredProjectPaths(
		tabIds: readonly string[],
		alsoProjectIds: readonly string[] = [],
	): string[] {
		const selected = new Set(tabIds)
		const projects = new Set([
			...(this.savedDesktop?.conversations ?? [])
				.filter((item) => selected.has(item.view.id))
				.map((item) => item.view.projectId),
			...alsoProjectIds,
		])
		return (this.savedDesktop?.projects ?? [])
			.filter((item) => projects.has(item.id))
			.map((item) => item.path)
	}
	/**
	 * An engine's connection ended (a restart, a drop, or the app closing it): the debuggers on the
	 * agent's tabs in the Browser pane are taken off. The tabs stay, so the page the person was
	 * looking at is there when the next engine asks for its tab.
	 */
	private releasePanes(client: RuntimeClient, reason: string): void {
		const relay = this.options.agentPane?.relay
		if (!relay) return
		for (const session of this.conversations.values())
			if (session.client === client) relay.releaseConversation(session.view.id, reason, false)
	}
	/** A conversation is gone for good: its tabs in the Browser pane close. */
	private endPanes(ids: Iterable<string>): void {
		const relay = this.options.agentPane?.relay
		if (relay) for (const id of ids) relay.conversationEnded(id)
	}
	/** One relay event, said to the engine of the conversation that owns it. */
	private sayPaneEvent(event: RelayEvent): void {
		const session = this.conversations.get(event.conversationId)
		if (!session?.runtimeSessionId || !session.client.supportsAgentBrowserPane()) return
		const said = paneNotification(event, session.runtimeSessionId)
		if (said) session.client.notify(said.method, said.params)
	}
	/** A request of the engine for its conversation's tab in the Browser pane, answered on its own connection. */
	private servePane(project: Project, frame: Record<string, unknown>): void {
		const id = frame.id
		if (typeof id !== 'string' && typeof id !== 'number') return
		const agentPane = this.options.agentPane
		const sessionId = (frame.params as { sessionId?: unknown } | undefined)?.sessionId
		const session =
			typeof sessionId === 'string' ? this.runtimeSession(project, sessionId) : undefined
		if (!agentPane || !session || session.view.palId) {
			project.client.answerError(
				id,
				-32000,
				'There is no Browser pane for this conversation.',
				'unavailable',
			)
			return
		}
		void serveAgentPane(
			agentPane.relay,
			session.view.id,
			String(frame.method),
			frame.params,
			agentPane.allowed,
		).then((answer) => {
			if (answer.ok) project.client.answer(id, answer.result)
			else project.client.answerError(id, answer.code, answer.message, answer.reason)
		})
	}
	private async closeClient(client: RuntimeClient): Promise<void> {
		for (const [id, viewer] of this.computerViewers)
			if (viewer.client === client) this.closePalComputerStream(id)
		this.releasePanes(client, 'engine-closed')
		await client.close()
		this.ownedClients.delete(client)
	}
	private async registry(requirePals = true): Promise<RuntimeClient> {
		const client = await this.startRegistry()
		if (requirePals && !client.supportsPals())
			throw new ExpectedHostAnswer('Update Namzu to a version that supports Pals.')
		return client
	}
	private async startRegistry(): Promise<RuntimeClient> {
		if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
		if (this.registryClient) return this.registryClient
		if (this.registryStarting) return this.registryStarting
		const operation = (async () => {
			const cwd = this.registryDirectory ?? process.cwd()
			await mkdir(cwd, { recursive: true, mode: 0o700 })
			if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
			const client = new RuntimeClient(
				cwd,
				{
					...this.command,
					extraEnv: { ...this.command.extraEnv, NAMZU_DESKTOP_SCHEDULER: '1' },
				},
				this.diagnostics,
			)
			this.ownedClients.add(client)
			client.on('closed', () => {
				if (this.registryClient === client) this.registryClient = undefined
			})
			// The engine that runs an extension tells the app each time its mark changes.
			client.on('frame', (frame: { method?: string; params?: unknown }) => {
				if (this.closing) return
				if (frame.method === 'namzu/extensions/state') {
					const event = readStateEvent(frame.params)
					if (event) this.emit({ kind: 'extensions-state', ...event })
				}
			})
			try {
				await client.start()
				if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
				this.registryClient = client
				return client
			} catch (error) {
				await this.closeClient(client)
				throw error
			}
		})()
		this.registryStarting = operation
		try {
			return await operation
		} finally {
			if (this.registryStarting === operation) this.registryStarting = undefined
		}
	}
	async startSchedulerHost(): Promise<void> {
		await this.startRegistry()
	}
	async listPals(): Promise<PalView[]> {
		const client = await this.registry()
		let pals: PalView[]
		try {
			pals = (await client.request('namzu/pals/list')) as PalView[]
		} catch (error) {
			// Nobody signed in is where a fresh install starts: there are no Pals to show, and that is
			// not a failure. A real fault (engine down, network) still throws.
			if (isSignedOutRefusal(error, 'pals')) return []
			throw error
		}
		if (!Array.isArray(pals)) throw new Error('Namzu returned an invalid Pal list.')
		const available = pals.filter((pal) => !this.deletedPals.has(pal.id))
		for (const pal of available) this.palRecords.set(pal.id, pal)
		return available
	}
	sidebarFilter(): SidebarFilter {
		return this.recentsFilter
	}
	setSidebarFilter(value: unknown): void {
		const filter = sidebarFilterFrom(value)
		if (filter === this.recentsFilter) return
		this.recentsFilter = filter
		this.persistDesktop(true)
	}
	/** The sidebar sections the person folded away. */
	sidebarCollapsed(): SidebarSectionId[] {
		return collapsedSectionsFrom([...this.collapsedSections])
	}
	/** Folds one sidebar section away or opens it again. */
	setSidebarSectionCollapsed(id: unknown, collapsed: unknown): SidebarSectionId[] {
		if (!isSidebarSection(id) || typeof collapsed !== 'boolean')
			throw new Error('Invalid sidebar section.')
		if (collapsed === this.collapsedSections.has(id)) return this.sidebarCollapsed()
		if (collapsed) this.collapsedSections.add(id)
		else this.collapsedSections.delete(id)
		this.persistDesktop(true)
		return this.sidebarCollapsed()
	}
	/** The Pals that have a message from the person they have not opened yet. */
	palUnread(): string[] {
		return [...this.unreadPals].filter((id) => !this.deletedPals.has(id))
	}
	/** Marks one Pal unread (a message was delivered) or read (its conversation was opened). */
	setPalUnread(id: unknown, unread: unknown): string[] {
		if (typeof id !== 'string' || !id.trim() || id.length > 400 || typeof unread !== 'boolean')
			throw new Error('Invalid Pal.')
		// The saved file rejects control characters in an id; one stored here would make the whole
		// file unreadable on the next start and lose every saved draft.
		if (Array.from(id).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
			throw new Error('Invalid Pal.')
		if (unread) {
			if (this.deletedPals.has(id) || this.unreadPals.has(id)) return this.palUnread()
			if (this.unreadPals.size >= 1024) throw new Error('Too many Pals are marked unread.')
			this.unreadPals.add(id)
		} else if (!this.unreadPals.delete(id)) return this.palUnread()
		this.persistDesktop(true)
		return this.palUnread()
	}
	/** The conversations with a finished turn the person has not looked at, and which change this is. */
	conversationUnread(): { ids: string[]; sequence: number } {
		return { ids: this.unreadConversations.ids(), sequence: this.unreadConversations.sequence }
	}
	/** The person marked one conversation unread or read from the menu. */
	setConversationUnread(id: unknown, unread: unknown): { ids: string[]; sequence: number } {
		if (typeof id !== 'string' || typeof unread !== 'boolean')
			throw new Error('Invalid conversation.')
		if (!this.conversations.has(id)) throw new ExpectedHostAnswer('That conversation is not open.')
		if (this.unreadConversations.set(id, unread)) this.unreadChanged()
		return this.conversationUnread()
	}
	/** The conversations whose turn is waiting on the person (an approval or a question). */
	needsYou(): string[] {
		// The sidebar's own rule, so the badge and the row mark cannot disagree.
		return this.needsYouRows(false)
	}
	/** One rule for "waiting on the person"; a Pal's conversation counts only when `includePals`. */
	private needsYouRows(includePals: boolean, kind?: 'permission' | 'question'): string[] {
		return needsYouIds(
			[...this.conversations.entries()].map(([id, session]) => ({
				id,
				running: session.projection.running,
				waiting:
					threadPhase(session.projection) === 'waiting'
						? session.projection.permissions.filter(
								(request) =>
									kind === undefined ||
									request.calls.some((call) => call.name === QUESTION_TOOL) ===
										(kind === 'question'),
							).length
						: 0,
				...(includePals ? {} : { pal: Boolean(session.view.palId) }),
			})),
		)
	}
	/** What each conversation has allowed the agent to drive, by conversation. */
	private readonly computerGrants = new Map<string, ComputerGrants>()
	/** Conversations whose running turn has driven the computer: only these may raise Namzu over other applications. */
	private readonly computerTurns = new Set<string>()
	/**
	 * Per conversation: the work folder as it stood when the running turn began, and the result
	 * files earlier turns made by running something. Never stored; a restored conversation has none.
	 */
	private readonly madeScans = new Map<
		string,
		{
			startedAt?: number
			settled?: Promise<void>
			made: (MadeFile & { turn: number })[]
		}
	>()
	private grantsFor(sessionId: string): ComputerGrants {
		let grants = this.computerGrants.get(sessionId)
		if (!grants) {
			grants = new ComputerGrants(() => this.options.ownAppNames?.() ?? ['Namzu', 'Electron'])
			this.computerGrants.set(sessionId, grants)
		}
		return grants
	}
	private announceComputerApps(sessionId: string): void {
		this.emit({ kind: 'computer-apps', sessionId, ...this.grantsFor(sessionId).view() })
	}
	/** The person took an application back; the next action in it asks again. */
	revokeComputerApp(sessionId: string, app: string): ComputerAppsViewResult {
		this.session(sessionId)
		if (typeof app !== 'string' || !app.trim() || app.length > 120)
			throw new Error('Invalid application.')
		const heldBrowser = this.grantsFor(sessionId).browserAllowed(app)
		this.grantsFor(sessionId).revoke(app)
		this.announceComputerApps(sessionId)
		// The engine holds its own copy of a browser's yes; take it back there too, or it would keep
		// acting in the browser without asking while this side shows it as taken away.
		if (heldBrowser) {
			const session = this.session(sessionId)
			if (session.client.supportsBrowserRevoke() && session.runtimeSessionId)
				void session.client
					.request(
						'namzu/session/revoke-browser',
						{ sessionId: session.runtimeSessionId, app },
						8_000,
					)
					.catch(() => {})
		}
		return this.grantsFor(sessionId).view()
	}
	/** The applications this conversation has allowed and the ones it has used. */
	computerApps(sessionId: string): ComputerAppsViewResult {
		this.session(sessionId)
		return this.grantsFor(sessionId).view()
	}
	private attentionChanged(): void {
		if (this.options.attentionChanged || this.options.notices) {
			try {
				this.options.attentionChanged?.(this.needsYou(), {
					permission: this.needsYouRows(false, 'permission'),
					question: this.needsYouRows(false, 'question'),
				})
				// A Pal that asks is still blocked on the person, so the notice counts it; the badge does not.
				this.options.notices?.needsYou(
					this.needsYouRows(true, 'permission'),
					this.needsYouRows(true, 'question'),
				)
			} catch (error) {
				this.diagnostics?.record('ipc_failed', { operation: 'attention', error })
			}
		}
	}
	/** The name of the project a conversation belongs to, for a notification title. */
	projectNameOf(conversationId: string): string | undefined {
		const projectId = this.conversations.get(conversationId)?.view.projectId
		return projectId ? this.projects.get(projectId)?.view.name : undefined
	}
	private noticeTurnEnded(session: Conversation): void {
		const { error, stopReason } = session.projection
		// Only a stop the person asked for is `other`. A reply that ended on its length limit, a
		// refusal or a forced finish is still a long turn the person is waiting to hear about.
		const outcome =
			error || stopReason === 'error' ? 'failed' : stopReason === 'cancelled' ? 'other' : 'finished'
		try {
			const reply = outcome === 'finished' ? lastReplyText(session.projection.messages) : undefined
			// The notice reads the reply's opening words for a finished turn, and nothing else of it.
			this.options.notices?.turnEnded(session.view.id, outcome, Boolean(session.view.palId), reply)
			// A reply that ends on a question waits for the person; if Namzu is covered by the
			// application it was driving, the window comes forward once.
			// Only a turn that drove the computer can have been covered by what it drove; any other
			// question is left to the notice above.
			if (
				reply &&
				!session.view.palId &&
				this.computerTurns.has(session.view.id) &&
				/[?？]\s*$/.test(reply.trim())
			)
				this.options.needsMainWindow?.('question', session.view.id)
			this.computerTurns.delete(session.view.id)
		} catch (error) {
			this.diagnostics?.record('ipc_failed', { operation: 'notice', error })
		}
	}
	/**
	 * Windows or their tabs changed: any marker whose conversation is on screen now is read. One
	 * place clears it, so two windows showing the same conversation never clear it twice.
	 */
	reconcileViewedConversations(): void {
		const viewed = this.options.viewedConversations?.()
		if (viewed && this.unreadConversations.reconcile(viewed).length > 0) this.unreadChanged()
	}
	private unreadChanged(): void {
		if (this.registryDirectory) {
			try {
				writeUnreadFile(this.registryDirectory, this.unreadConversations.ids())
			} catch (error) {
				// A marker that is not saved is only lost on a restart; the running app is unaffected.
				this.diagnostics?.record('ipc_failed', { operation: 'unreadConversations', error })
			}
		}
		this.publish({
			kind: 'unread',
			ids: this.unreadConversations.ids(),
			sequence: this.unreadConversations.sequence,
		})
	}
	/** The folder to reveal for one Pal; the Pal is named by id and the path comes from main's own record. */
	async palFolder(id: string): Promise<string> {
		if (typeof id !== 'string' || !id.trim() || id.length > 400) throw new Error('Invalid Pal.')
		if (this.deletedPals.has(id)) throw new ExpectedHostAnswer('This Pal was deleted.')
		let pal = this.palRecords.get(id)
		if (!pal) pal = (await (await this.registry()).request('namzu/pals/get', { id })) as PalView
		if (!pal || pal.id !== id) throw new ExpectedHostAnswer('This Pal is unavailable.')
		return palFolderToReveal(pal.workspace)
	}
	async palProviders(): Promise<ProviderView> {
		return (await (await this.registry()).request('namzu/providers/status')) as ProviderView
	}
	private async providerHost(): Promise<RuntimeClient> {
		const client = await this.registry(false)
		if (!client.supportsProviderSetup())
			throw new ExpectedHostAnswer('Update Namzu to a version that can connect providers.')
		return client
	}
	private readonly signInAttempts = new SignInAttempts()

	async customEndpoints(): Promise<CustomEndpointsView | undefined> {
		const client = await this.providerHost()
		if (!client.supportsCustomEndpoints()) return undefined
		return (await client.request('namzu/providers/custom/list')) as CustomEndpointsView
	}
	async customEndpointAction(
		input: CustomEndpointAction,
	): Promise<CustomEndpointsView | { status: CustomEndpointCheck }> {
		const { action, ...params } = input ?? {}
		if (action !== 'add' && action !== 'change' && action !== 'remove' && action !== 'check')
			throw new ExpectedHostAnswer('Choose an endpoint action.')
		const client = await this.providerHost()
		if (!client.supportsCustomEndpoints())
			throw new ExpectedHostAnswer('This engine does not support custom endpoints.')
		try {
			const result = await client.request(`namzu/providers/custom/${action}`, params)
			if (action === 'check') return result as { status: CustomEndpointCheck }
			await this.providersChanged(client)
			return result as CustomEndpointsView
		} catch (error) {
			// The host's endpoint input errors contain no submitted values.
			throw new ExpectedHostAnswer(
				error instanceof Error ? error.message : 'The endpoint action failed.',
			)
		}
	}
	async providerConnections(): Promise<ProviderConnectionView[]> {
		return this.readProviderRows(await this.providerHost())
	}
	private async readProviderRows(client: RuntimeClient): Promise<ProviderConnectionView[]> {
		const rows = readProviderConnections(await client.request('namzu/providers/connections'))
		if (!client.supportsProviderSignIn()) return rows
		const supported = await client
			.request('namzu/providers/signin/available')
			.catch(() => undefined)
		return Array.isArray(supported)
			? rows.map((row) => (supported.includes(row.id) ? { ...row, canSignIn: true } : row))
			: rows
	}
	async startProviderSignIn(provider: unknown, open: (url: string) => Promise<void>) {
		if (typeof provider !== 'string' || !provider.trim() || provider.length > 100)
			throw new ExpectedHostAnswer('Choose a provider.')
		const client = await this.providerHost()
		if (!client.supportsProviderSignIn())
			throw new ExpectedHostAnswer('This engine does not offer provider sign-in.')
		return this.signInAttempts.start(
			provider.trim(),
			{
				start: async (providerId) => {
					try {
						return await client.request('namzu/providers/signin/start', { providerId })
					} catch {
						throw new ExpectedHostAnswer('Could not start sign-in. Try again.')
					}
				},
				status: (attemptId) => client.request('namzu/providers/signin/status', { attemptId }),
				cancel: (attemptId) =>
					client.request('namzu/providers/signin/cancel', { attemptId }, 5_000),
				complete: (attemptId, code) =>
					client.request('namzu/providers/signin/complete', { attemptId, code }),
				refresh: async () => {
					await client.request('namzu/providers/refresh')
					await this.providersChanged(client)
				},
			},
			open,
		)
	}
	providerSignInStatus(attemptId: unknown) {
		return this.signInAttempts.status(attemptId)
	}
	cancelProviderSignIn(attemptId: unknown) {
		return this.signInAttempts.cancel(attemptId)
	}
	completeProviderSignIn(attemptId: unknown, code: unknown) {
		return this.signInAttempts.complete(attemptId, code)
	}
	/** The key goes straight to the CLI's private store; this process neither keeps nor logs it. */
	async saveProviderKey(provider: unknown, apiKey: unknown): Promise<ProviderConnectionView[]> {
		if (typeof provider !== 'string' || !provider.trim() || provider.length > 400)
			throw new Error('Choose a provider.')
		if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('Paste an API key.')
		if (apiKey.length > 4096) throw new Error('That is too long to be an API key.')
		const client = await this.providerHost()
		await client.request('namzu/providers/save_key', { provider, apiKey: apiKey.trim() })
		return this.providersChanged(client)
	}
	/** The engine's own list of settings and their saved values. Secrets never come back. */
	async configSettings(projectId?: unknown): Promise<ConfigSettingsView> {
		// The engine reads the project's own config file from its working folder, so the question
		// goes to the open project's engine; with none open, the registry engine answers.
		let project: Project | undefined
		try {
			if (projectId !== undefined && projectId !== null) project = this.project(projectId)
		} catch {
			// A project that is gone or not connected leaves the settings readable without it.
		}
		const registry = await this.providerHost()
		const client = project && !project.view.palId ? project.client : registry
		let view: ConfigSettingsView
		try {
			view = readConfigSettingsView(await client.request('namzu/config/get'))
		} catch (failure) {
			if (client === registry) throw failure
			view = readConfigSettingsView(await registry.request('namzu/config/get'))
		}
		this.watchConfigFile(view.file)
		return view
	}
	private configWatch: { file: string; close: () => void } | undefined
	/**
	 * Tells the windows when the engine's config file changes on disk, so Settings shows an edit
	 * made elsewhere. It watches the file's folder (an editor that replaces the file keeps working),
	 * waits for the burst of writes to settle, and holds nothing open on the process's behalf.
	 * Only the user file Settings writes is watched; an edit to a project's own config file shows
	 * when the window next takes focus, which reads the settings again.
	 */
	private watchConfigFile(file: string): void {
		if (!file || this.configWatch?.file === file) return
		this.configWatch?.close()
		this.configWatch = undefined
		try {
			const name = basename(file)
			let timer: ReturnType<typeof setTimeout> | undefined
			const watcher = watch(dirname(file), { persistent: false }, (_kind, changed) => {
				if (changed && String(changed) !== name) return
				if (timer) clearTimeout(timer)
				timer = setTimeout(() => this.emit({ kind: 'config-file-changed' }), 150)
			})
			watcher.on('error', () => undefined)
			this.configWatch = {
				file,
				close: () => {
					if (timer) clearTimeout(timer)
					watcher.close()
				},
			}
		} catch {
			// A folder that cannot be watched only costs the refresh on focus.
		}
	}
	/**
	 * The skills the engine finds: for a project, as that project's engine sees them (built-in, the
	 * person's and the project's); with no project, the person's own. Names and tiers only. Null
	 * where the engine does not know the question.
	 */
	async installedSkills(projectId?: unknown): Promise<InstalledSkillsView | null> {
		let client: RuntimeClient
		const project =
			projectId === undefined || projectId === null ? undefined : this.project(projectId)
		if (project && !project.view.palId) client = project.client
		else client = await this.registry(false)
		if (!client.supportsSkillsList()) return null
		const result = await client.request('namzu/skills/list', {})
		if (project && !project.view.palId && this.projects.get(project.view.id) !== project)
			return null
		return readInstalledSkills(result)
	}
	/** The client that answers skill questions for a project (or the person's own), or null without the catalog. */
	private async skillsClient(
		projectId: unknown,
	): Promise<{ client: RuntimeClient; current: () => boolean } | null> {
		const project =
			projectId === undefined || projectId === null ? undefined : this.project(projectId)
		const client = project && !project.view.palId ? project.client : await this.registry(false)
		if (!client.supportsSkillsCatalog()) return null
		return {
			client,
			current: () =>
				!project ||
				project.view.palId !== undefined ||
				this.projects.get(project.view.id) === project,
		}
	}
	/** Every skill with what the Customize page shows of it; null where the engine does not know the question. */
	async skillCatalog(projectId?: unknown): Promise<SkillCatalogView | null> {
		const skills = await this.skillsClient(projectId)
		if (!skills) return null
		const result = await skills.client.request('namzu/skills/catalog', {})
		return skills.current()
			? {
					...readSkillCatalog(result),
					canManage: skills.client.supportsSkillsManage(),
					canChange: skills.client.supportsSkillsChange(),
				}
			: null
	}
	/** The files in one skill's folder. */
	async skillFiles(name: unknown, projectId?: unknown): Promise<SkillFilesView | null> {
		if (typeof name !== 'string' || !name.trim() || name.length > 200)
			throw new Error('Invalid skill name.')
		const skills = await this.skillsClient(projectId)
		if (!skills) return null
		const result = await skills.client.request('namzu/skills/files', { name })
		return skills.current() ? readSkillFiles(result) : null
	}
	/** One text file of a skill's folder. */
	async skillFile(
		name: unknown,
		path: unknown,
		projectId?: unknown,
	): Promise<SkillFileTextView | null> {
		if (typeof name !== 'string' || !name.trim() || name.length > 200)
			throw new Error('Invalid skill name.')
		if (typeof path !== 'string' || !path.trim() || path.length > 512)
			throw new Error('Invalid file path.')
		const skills = await this.skillsClient(projectId)
		if (!skills) return null
		const result = await skills.client.request('namzu/skills/read_file', { name, path })
		return skills.current() ? readSkillFileText(result) : null
	}
	/** The client that adds, makes and removes skills, or null when the engine cannot. */
	private async skillsManageClient(
		projectId: unknown,
	): Promise<{ client: RuntimeClient; current: () => boolean } | null> {
		const project =
			projectId === undefined || projectId === null ? undefined : this.project(projectId)
		const client = project && !project.view.palId ? project.client : await this.registry(false)
		if (!client.supportsSkillsManage()) return null
		return {
			client,
			current: () =>
				!project ||
				project.view.palId !== undefined ||
				this.projects.get(project.view.id) === project,
		}
	}
	/**
	 * Reads what the person chose and says what each would do; writes nothing. The paths come from
	 * main's registry, never from the page. Null where the engine cannot.
	 */
	async stageSkills(paths: string[], projectId?: unknown): Promise<SkillStageView | null> {
		const skills = await this.skillsManageClient(projectId)
		if (!skills) return null
		const result = await skills.client.request('namzu/skills/stage', { paths })
		return skills.current() ? readSkillStage(result) : null
	}
	/** Writes the staged skills the person said yes to. */
	async installSkills(change: unknown, projectId?: unknown): Promise<SkillInstallView | null> {
		const row = change && typeof change === 'object' ? (change as Record<string, unknown>) : {}
		if (
			typeof row.stageId !== 'string' ||
			(row.scope !== 'user' && row.scope !== 'project') ||
			Object.keys(row).some((key) => !['stageId', 'scope', 'replace', 'accept'].includes(key))
		)
			throw new Error('Invalid skill install.')
		const skills = await this.skillsManageClient(projectId)
		if (!skills) return null
		const result = await skills.client.request('namzu/skills/install', {
			stageId: row.stageId,
			scope: row.scope,
			replace: row.replace ?? [],
			accept: row.accept ?? [],
		})
		return skills.current() ? readSkillInstall(result) : null
	}
	/** Makes a skill from the form's three fields. */
	async createSkill(change: unknown, projectId?: unknown): Promise<SkillCreateView | null> {
		const row = change && typeof change === 'object' ? (change as Record<string, unknown>) : {}
		if (
			typeof row.name !== 'string' ||
			typeof row.description !== 'string' ||
			typeof row.instructions !== 'string' ||
			(row.scope !== 'user' && row.scope !== 'project') ||
			(row.replace !== undefined && typeof row.replace !== 'boolean') ||
			Object.keys(row).some(
				(key) => !['name', 'description', 'instructions', 'scope', 'replace'].includes(key),
			)
		)
			throw new Error('Invalid skill.')
		const skills = await this.skillsManageClient(projectId)
		if (!skills) return null
		const result = await skills.client.request('namzu/skills/create', row)
		return skills.current() ? readSkillCreate(result) : null
	}
	async changeSkill(change: unknown, projectId?: unknown): Promise<SkillChangeView | null> {
		if (!change || typeof change !== 'object' || Array.isArray(change))
			throw new Error('Invalid skill change.')
		if (projectId != null && this.project(projectId).view.palId)
			throw new Error('Pals do not change the host skills.')
		const skills = await this.skillsClient(projectId)
		if (!skills?.client.supportsSkillsChange() || !skills.current()) return null
		const result = await skills.client.request(
			'namzu/skills/change',
			change as Record<string, unknown>,
		)
		return skills.current() ? readSkillChange(result) : null
	}
	/** Moves a skill the person added into the engine's backups folder. */
	async removeSkill(
		name: unknown,
		tier: unknown,
		projectId?: unknown,
	): Promise<SkillRemoveView | null> {
		if (typeof name !== 'string' || !name.trim() || name.length > 200)
			throw new Error('Invalid skill name.')
		if (tier !== 'user' && tier !== 'project') throw new Error('Invalid skill place.')
		const skills = await this.skillsManageClient(projectId)
		if (!skills) return null
		const result = await skills.client.request('namzu/skills/remove', {
			name,
			tier,
		})
		return skills.current() ? readSkillRemove(result) : null
	}
	/** The client that adds marketplaces and installs plugins, or null when the engine cannot. */
	private async pluginsManageClient(
		projectId: unknown,
		needs?: 'marketplaceReview',
	): Promise<{ client: RuntimeClient; current: () => boolean } | null> {
		const project =
			projectId === undefined || projectId === null ? undefined : this.project(projectId)
		const client = project && !project.view.palId ? project.client : await this.registry(false)
		if (!client.supportsPluginsManage()) return null
		if (needs === 'marketplaceReview' && !client.supportsMarketplaceReview()) return null
		return {
			client,
			current: () =>
				!project ||
				project.view.palId !== undefined ||
				this.projects.get(project.view.id) === project,
		}
	}
	/**
	 * One plugin or marketplace request: the keys the page may send are checked here, the engine
	 * answers, and the answer is read by `read`. Null where the engine cannot.
	 */
	private async pluginRequest<T>(
		method: string,
		change: unknown,
		shape: {
			allowed: readonly string[]
			required: readonly string[]
			what: string
			check?: (row: Record<string, unknown>) => boolean
		},
		read: (value: unknown) => T | null,
		projectId: unknown,
		needs?: 'marketplaceReview',
	): Promise<T | null> {
		const row =
			change && typeof change === 'object' && !Array.isArray(change)
				? (change as Record<string, unknown>)
				: undefined
		if (
			!row ||
			Object.keys(row).some((key) => !shape.allowed.includes(key)) ||
			shape.required.some((key) => row[key] === undefined) ||
			(row.opId !== undefined && (typeof row.opId !== 'string' || !OP_ID_PATTERN.test(row.opId))) ||
			(row.scope !== undefined &&
				row.scope !== 'user' &&
				row.scope !== 'project' &&
				row.scope !== 'local') ||
			(shape.check !== undefined && !shape.check(row))
		)
			throw new Error(`Invalid ${shape.what}.`)
		const plugins = await this.pluginsManageClient(projectId, needs)
		if (!plugins) return null
		const result = await plugins.client.request(method, row)
		return plugins.current() ? read(result) : null
	}
	async previewMarketplace(
		source: unknown,
		projectId?: unknown,
	): Promise<MarketplacePreviewView | null> {
		return this.pluginRequest(
			'namzu/marketplaces/preview',
			{ source },
			{
				allowed: ['source'],
				required: ['source'],
				what: 'marketplace address',
				check: (r) =>
					typeof r.source === 'string' && r.source.trim() !== '' && r.source.length <= 4096,
			},
			readMarketplacePreview,
			projectId,
		)
	}
	async reviewMarketplace(
		source: unknown,
		opId?: unknown,
		projectId?: unknown,
	): Promise<MarketplaceReviewView | null> {
		return this.pluginRequest(
			'namzu/marketplaces/review',
			{ source, ...(opId !== undefined ? { opId } : {}) },
			{
				allowed: ['source', 'opId'],
				required: ['source'],
				what: 'marketplace address',
				check: (r) =>
					typeof r.source === 'string' && r.source.trim() !== '' && r.source.length <= 4096,
			},
			readMarketplaceReview,
			projectId,
			'marketplaceReview',
		)
	}
	async addMarketplace(change: unknown, projectId?: unknown): Promise<MarketplaceAddView | null> {
		return this.pluginRequest(
			'namzu/marketplaces/add',
			change,
			{
				allowed: ['source', 'scope', 'accepted', 'commit', 'digest', 'opId'],
				required: ['source', 'scope', 'accepted'],
				what: 'marketplace',
				check: (r) =>
					typeof r.source === 'string' &&
					r.source.length <= 4096 &&
					r.accepted === 'marketplace-v1',
			},
			readMarketplaceAdd,
			projectId,
		)
	}
	async marketplaces(projectId?: unknown): Promise<MarketplaceListView | null> {
		return this.pluginRequest(
			'namzu/marketplaces/list',
			{},
			{ allowed: [], required: [], what: 'marketplace list' },
			readMarketplaceList,
			projectId,
		)
	}
	async removeMarketplace(
		change: unknown,
		projectId?: unknown,
	): Promise<MarketplaceRemoveView | null> {
		return this.pluginRequest(
			'namzu/marketplaces/remove',
			change,
			{
				allowed: ['name', 'confirm'],
				required: ['name', 'confirm'],
				what: 'marketplace removal',
				check: (r) => typeof r.name === 'string' && r.name.length <= 64 && r.confirm === true,
			},
			readMarketplaceRemove,
			projectId,
		)
	}
	async updateMarketplaces(
		change: unknown,
		projectId?: unknown,
	): Promise<MarketplaceUpdateView | null> {
		return this.pluginRequest(
			'namzu/marketplaces/update',
			change ?? {},
			{
				allowed: ['name', 'opId'],
				required: [],
				what: 'marketplace update',
				check: (r) => r.name === undefined || (typeof r.name === 'string' && r.name.length <= 64),
			},
			readMarketplaceUpdate,
			projectId,
		)
	}
	async availablePlugins(
		marketplace: unknown,
		projectId?: unknown,
	): Promise<MarketplaceAvailableView | null> {
		return this.pluginRequest(
			'namzu/marketplaces/available',
			{ marketplace },
			{
				allowed: ['marketplace'],
				required: ['marketplace'],
				what: 'marketplace name',
				check: (r) => typeof r.marketplace === 'string' && r.marketplace.length <= 64,
			},
			readMarketplaceAvailable,
			projectId,
		)
	}
	async planPlugin(change: unknown, projectId?: unknown): Promise<PluginPlanView | null> {
		return this.pluginRequest(
			'namzu/plugins/plan',
			change,
			{
				allowed: ['id', 'stageId', 'scope', 'opId'],
				required: ['scope'],
				what: 'plugin plan',
				check: (r) =>
					(r.id === undefined) !== (r.stageId === undefined) &&
					(r.id === undefined || (typeof r.id === 'string' && r.id.length <= 200)) &&
					(r.stageId === undefined || (typeof r.stageId === 'string' && r.stageId.length <= 100)),
			},
			readPluginPlan,
			projectId,
		)
	}
	/** Reads a chosen plugin aside. The path comes from main's registry, never from the page. */
	async stagePlugin(
		path: string,
		opId?: unknown,
		projectId?: unknown,
	): Promise<PluginStageView | null> {
		return this.pluginRequest(
			'namzu/plugins/stage',
			{ path, ...(opId === undefined ? {} : { opId }) },
			{
				allowed: ['path', 'opId'],
				required: ['path'],
				what: 'plugin file',
				check: (r) => typeof r.path === 'string' && r.path.length <= 4096,
			},
			readPluginStage,
			projectId,
		)
	}
	async installPlugin(change: unknown, projectId?: unknown): Promise<PluginInstallView | null> {
		return this.pluginRequest(
			'namzu/plugins/install',
			change,
			{
				allowed: ['planId', 'digest', 'scope', 'consent', 'enableLoading', 'opId'],
				required: ['planId', 'digest', 'scope', 'consent'],
				what: 'plugin install',
				check: (r) =>
					typeof r.planId === 'string' &&
					r.planId.length <= 100 &&
					typeof r.digest === 'string' &&
					/^[0-9a-fA-F]{64}$/.test(r.digest) &&
					r.consent === true &&
					(r.enableLoading === undefined || typeof r.enableLoading === 'boolean'),
			},
			readPluginInstall,
			projectId,
		)
	}
	async enablePlugin(change: unknown, projectId?: unknown): Promise<PluginEnableView | null> {
		return this.pluginRequest(
			'namzu/plugins/enable',
			change,
			{
				allowed: ['id', 'scope', 'enabled'],
				required: ['id', 'scope', 'enabled'],
				what: 'plugin choice',
				check: (r) =>
					typeof r.id === 'string' && r.id.length <= 200 && typeof r.enabled === 'boolean',
			},
			readPluginEnable,
			projectId,
		)
	}
	async checkPluginUpdate(
		change: unknown,
		projectId?: unknown,
	): Promise<PluginUpdateCheckView | null> {
		return this.pluginRequest(
			'namzu/plugins/update_check',
			change,
			{
				allowed: ['id', 'opId'],
				required: ['id'],
				what: 'plugin update check',
				check: (r) => typeof r.id === 'string' && r.id.length <= 200,
			},
			readPluginUpdateCheck,
			projectId,
		)
	}
	async updatePlugin(change: unknown, projectId?: unknown): Promise<PluginUpdateView | null> {
		return this.pluginRequest(
			'namzu/plugins/update',
			change,
			{
				allowed: ['id', 'acceptDigest', 'opId'],
				required: ['id'],
				what: 'plugin update',
				check: (r) =>
					typeof r.id === 'string' &&
					r.id.length <= 200 &&
					(r.acceptDigest === undefined ||
						(typeof r.acceptDigest === 'string' && /^[0-9a-fA-F]{64}$/.test(r.acceptDigest))),
			},
			readPluginUpdate,
			projectId,
		)
	}
	async uninstallPlugin(change: unknown, projectId?: unknown): Promise<PluginUninstallView | null> {
		return this.pluginRequest(
			'namzu/plugins/uninstall',
			change,
			{
				allowed: ['id', 'scope', 'deleteData', 'confirm'],
				required: ['id', 'scope', 'confirm'],
				what: 'plugin removal',
				check: (r) =>
					typeof r.id === 'string' &&
					r.id.length <= 200 &&
					r.confirm === true &&
					(r.deleteData === undefined || typeof r.deleteData === 'boolean'),
			},
			readPluginUninstall,
			projectId,
		)
	}
	/** Stops a long step by the id the page named it with; false when nothing by that id was running. */
	async cancelOp(opId: unknown, projectId?: unknown): Promise<boolean> {
		if (typeof opId !== 'string' || !OP_ID_PATTERN.test(opId)) throw new Error('Invalid opId.')
		// The step runs on the client it started on: a project's own host holds its ops.
		const plugins = await this.pluginsManageClient(projectId)
		if (!plugins) return false
		return (
			readOpCancel(await plugins.client.request('namzu/ops/cancel', { opId }))?.cancelled === true
		)
	}
	private async instructionsHost(): Promise<RuntimeClient> {
		const client = await this.registry(false)
		if (!client.supportsStandingInstructions())
			throw new ExpectedHostAnswer(
				'Update Namzu to a version that can change standing instructions here.',
			)
		return client
	}
	/** The person's own instructions every conversation starts from; null where the engine cannot say. */
	async standingInstructions(): Promise<StandingInstructionsView | null> {
		const client = await this.registry(false)
		if (!client.supportsStandingInstructions()) return null
		return readStandingInstructions(await client.request('namzu/instructions/get', {}))
	}
	async saveStandingInstructions(
		text: unknown,
		revision?: unknown,
	): Promise<StandingInstructionsView> {
		if (typeof text !== 'string' || text.length > 100_000) throw new Error('Invalid text.')
		if (revision !== undefined && (typeof revision !== 'string' || revision.length > 200))
			throw new Error('Invalid revision.')
		const client = await this.instructionsHost()
		return readStandingInstructions(
			await client.request('namzu/instructions/set', {
				text,
				...(revision === undefined ? {} : { revision }),
			}),
		)
	}
	/** The engine that serves one project's folder, when it can show saved memory. */
	private memoryHost(projectId: unknown): RuntimeClient | undefined {
		const project = this.project(projectId)
		if (project.view.palId || !project.client.supportsSavedMemory()) return undefined
		return project.client
	}
	/** The memories saved for a project; null where the engine cannot show them. */
	async savedMemories(projectId: unknown): Promise<SavedMemoriesView | null> {
		const client = this.memoryHost(projectId)
		if (!client) return null
		return readSavedMemories(await client.request('namzu/memory/list', {}))
	}
	async readSavedMemory(projectId: unknown, id: unknown): Promise<SavedMemoryDetail> {
		const client = this.memoryHost(projectId)
		if (!client || typeof id !== 'string')
			throw new ExpectedHostAnswer('This memory cannot be read here.')
		return readSavedMemoryDetail(await client.request('namzu/memory/read', { id }))
	}
	async updateSavedMemory(
		projectId: unknown,
		change: { id?: unknown; revision?: unknown; text?: unknown; title?: unknown },
	): Promise<SavedMemoryOutcome> {
		const client = this.memoryHost(projectId)
		if (!client) throw new ExpectedHostAnswer('This memory cannot be changed here.')
		return readSavedMemoryOutcome(
			await client.request('namzu/memory/update', {
				id: change.id,
				revision: change.revision,
				text: change.text,
				...(change.title === undefined ? {} : { title: change.title }),
			}),
		)
	}
	async deleteSavedMemory(
		projectId: unknown,
		change: { id?: unknown; revision?: unknown },
	): Promise<SavedMemoryOutcome> {
		const client = this.memoryHost(projectId)
		if (!client) throw new ExpectedHostAnswer('This memory cannot be deleted here.')
		return readSavedMemoryOutcome(
			await client.request('namzu/memory/delete', { id: change.id, revision: change.revision }),
		)
	}
	/** Which browser the engine would drive on this computer; null where the engine does not know the question. */
	async engineBrowser(): Promise<EngineBrowserView | null> {
		const client = await this.registry(false)
		if (!client.supportsBrowserStatus()) return null
		return readEngineBrowser(await client.request('namzu/browser/status', {}))
	}
	private async userServersHost(): Promise<RuntimeClient> {
		const client = await this.registry(false)
		if (!client.supportsUserMcpServers())
			throw new ExpectedHostAnswer('Update Namzu to a version that can change tool servers here.')
		return client
	}
	/** The tool servers in the person's own config file, as the form edits them. */
	async userMcpServers(): Promise<UserMcpServersView> {
		const client = await this.userServersHost()
		return readUserMcpServersView(await client.request('namzu/mcp/user-servers', {}))
	}
	/** One server of the user's file, whole, for its edit form. */
	async userMcpServer(name: string): Promise<UserMcpServerView | undefined> {
		const client = await this.userServersHost()
		const view = readUserMcpServersView(await client.request('namzu/mcp/user-servers', { name }))
		return view.servers.find((server) => server.name === name)
	}
	async saveUserMcpServer(
		change: UserMcpServerChange,
		dryRun: boolean,
	): Promise<UserMcpServersView> {
		const client = await this.userServersHost()
		return readUserMcpServersView(
			await client.request('namzu/mcp/save-user-server', {
				...change,
				...(dryRun ? { dryRun } : {}),
			}),
		)
	}
	async removeUserMcpServer(name: string): Promise<UserMcpServersView> {
		const client = await this.userServersHost()
		return readUserMcpServersView(await client.request('namzu/mcp/remove-user-server', { name }))
	}
	async setConfigSetting(path: string, value: unknown): Promise<ConfigSettingsView> {
		const client = await this.providerHost()
		const view = readConfigSettingsView(await client.request('namzu/config/set', { path, value }))
		if (path === 'respectGitignore') {
			this.respectGitignoreCache = undefined
			this.projectFiles.invalidate()
		}
		return view
	}
	async validateConfigSetting(path: string, value: unknown): Promise<void> {
		const client = await this.providerHost()
		await client.request('namzu/config/set', { path, value, dryRun: true })
	}
	async removeProviderKey(provider: unknown): Promise<ProviderConnectionView[]> {
		if (typeof provider !== 'string' || !provider.trim() || provider.length > 400)
			throw new Error('Choose a provider.')
		const client = await this.providerHost()
		await client.request('namzu/providers/remove_key', { provider })
		return this.providersChanged(client)
	}
	async testProvider(provider: unknown): Promise<ProviderTestResult> {
		if (typeof provider !== 'string' || !provider.trim() || provider.length > 400)
			throw new Error('Choose a provider.')
		const client = await this.providerHost()
		const result = (await client.request('namzu/providers/test', { provider }, 45_000)) as {
			status?: unknown
			cause?: unknown
		}
		if (result?.status === 'ok' || result?.status === 'rejected' || result?.status === 'missing')
			return result.status
		if (
			result?.status === 'unchecked' &&
			(result.cause === 'quota' ||
				result.cause === 'busy' ||
				result.cause === 'down' ||
				result.cause === 'no-answer')
		)
			return result.cause
		return 'unchecked'
	}
	/** Every open project host and every window must see the new set of providers. */
	private async providersChanged(registry: RuntimeClient): Promise<ProviderConnectionView[]> {
		const clients = new Set<RuntimeClient>()
		for (const project of this.projects.values()) {
			project.providers = undefined
			if (project.view.status === 'ready' && project.client.supportsProviderSetup())
				clients.add(project.client)
		}
		for (const session of this.conversations.values()) session.providers = undefined
		clients.delete(registry)
		await Promise.allSettled(
			[...clients].map((client) => client.request('namzu/providers/refresh', {}, 10_000)),
		)
		this.emit({ kind: 'providers-changed' })
		return this.readProviderRows(registry)
	}
	async palModels(provider: string): Promise<ModelCatalogueView> {
		if (typeof provider !== 'string' || !provider.trim() || provider.length > 400)
			throw new ExpectedHostAnswer('That AI service isn’t available.')
		return (await (
			await this.registry()
		).request('namzu/providers/models', {
			provider,
		})) as ModelCatalogueView
	}
	/** Creates in flight and recently finished, by attempt id: a repeated id never makes a second Pal. */
	private readonly creatingPals = new Map<string, Promise<PalView>>()
	private readonly createdPals = new Map<string, PalView>()
	async createPal(input: PalCreateInput): Promise<PalView> {
		const { requestId, ...fields } = input
		if (
			requestId !== undefined &&
			(typeof requestId !== 'string' || !requestId || requestId.length > 100)
		)
			throw new Error('Invalid Pal request.')
		if (requestId) {
			const done = this.createdPals.get(requestId)
			if (done) return done
			const flight = this.creatingPals.get(requestId)
			if (flight) return flight
		}
		const operation = this.createNewPal(fields)
		if (!requestId) return operation
		this.creatingPals.set(requestId, operation)
		try {
			const pal = await operation
			this.createdPals.set(requestId, pal)
			// Only the latest attempts are kept; a repeat comes within moments of the first.
			while (this.createdPals.size > 32) {
				const oldest = this.createdPals.keys().next().value
				if (oldest === undefined) break
				this.createdPals.delete(oldest)
			}
			return pal
		} finally {
			this.creatingPals.delete(requestId)
		}
	}
	private async createNewPal(input: PalInput): Promise<PalView> {
		if (typeof input?.name === 'string') {
			const names = [...this.palRecords.values()]
				.filter((item) => !this.deletedPals.has(item.id))
				.map((item) => item.name)
			if (isDuplicatePalName(input.name, names))
				throw new ExpectedHostAnswer(duplicatePalNameMessage(input.name, names))
		}
		const pal = (await (
			await this.registry()
		).request('namzu/pals/create', { ...input })) as PalView
		this.palRecords.set(pal.id, pal)
		return pal
	}
	async updatePal(
		id: string,
		expectedRevision: number,
		changes: Partial<PalChanges>,
	): Promise<PalView> {
		this.assertPalAvailable(id)
		if (typeof id !== 'string' || this.changingPals.has(id))
			throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		this.changingPals.add(id)
		try {
			const owned = [...this.conversations.values()].filter((item) => item.view.palId === id)
			if (owned.some((item) => item.running || item.queue.length || item.permissions.size))
				throw new ExpectedHostAnswer('Stop this Pal’s active work before changing it.')
			for (const item of owned) {
				const jobs = (await this.jobs(item.view.id)) as JobView[]
				if (!Array.isArray(jobs) || jobs.some((job) => job.status === 'running'))
					throw new ExpectedHostAnswer('Stop this Pal’s background work before changing it.')
			}
			const pal = (await (
				await this.registry()
			).request('namzu/pals/update', {
				...changes,
				id,
				expectedRevision,
			})) as PalView
			this.palRecords.set(pal.id, pal)
			return pal
		} finally {
			this.changingPals.delete(id)
		}
	}
	private assertPalAvailable(id: string): void {
		if (typeof id !== 'string' || !id.trim() || id.length > 400) throw new Error('Invalid Pal.')
		if (this.deletedPals.has(id)) throw new ExpectedHostAnswer('This Pal was deleted.')
		if (this.deletingPals.has(id))
			throw new ExpectedHostAnswer('This Pal deletion needs confirmation. Retry deleting it.')
	}
	private assertPalDeletionIdle(id: string, workspace?: string): void {
		this.assertPalComputerForegroundIdle(id)
		if (
			this.openingPals.has(id) ||
			this.startingPalComputers.has(id) ||
			this.startingPalConversations.has(id) ||
			this.changingPalCommunication.has(id) ||
			(workspace && this.projectStarting.has(workspace)) ||
			[...this.conversations.values()].some(
				(item) =>
					item.view.palId === id &&
					(item.reattaching ||
						item.selectionPending ||
						this.changingPlugins.has(item.view.id) ||
						this.archivingConversations.has(item.view.id) ||
						this.pendingConversationRemovals.has(item.view.id)),
			)
		)
			throw new ExpectedHostAnswer('Wait for this Pal’s connection or settings change to finish.')
	}
	async deletePal(id: string, expectedRevision: number): Promise<{ id: string; deleted: true }> {
		if (
			typeof id !== 'string' ||
			!id.trim() ||
			id.length > 400 ||
			!Number.isSafeInteger(expectedRevision) ||
			expectedRevision < 1
		)
			throw new Error('Invalid Pal deletion.')
		if (this.changingPals.has(id))
			throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		const deletedRevision = this.deletedPals.get(id)
		if (deletedRevision !== undefined) {
			if (deletedRevision !== expectedRevision)
				throw new ExpectedHostAnswer('This Pal changed. Refresh it.')
			return { id, deleted: true }
		}
		this.changingPals.add(id)
		this.advanceComputerAuthority(id)
		try {
			const registry = await this.registry()
			let scope = this.deletingPals.get(id)
			if (scope && scope.expectedRevision !== expectedRevision)
				throw new ExpectedHostAnswer('This Pal changed. Refresh it.')
			if (!scope) {
				const current = (await registry.request('namzu/pals/get', {
					id,
				})) as PalView
				if (!current || current.id !== id || current.revision !== expectedRevision)
					throw new ExpectedHostAnswer('This Pal changed. Refresh it before deleting.')
				this.assertPalDeletionIdle(id, current.workspace)
				const client = await this.controlClient(id, true)
				this.assertPalDeletionIdle(id, current.workspace)
				const computer = await this.computerStatus(client, id)
				if (computer.control?.mode === 'transitioning')
					throw new ExpectedHostAnswer('Wait for this Pal computer’s control change to finish.')
				const projects = [...this.projects.values()].filter((item) => item.view.palId === id)
				const owned = [...this.conversations.values()].filter((item) => item.view.palId === id)
				const claimed = (await client.request('namzu/pals/conversations/list', {
					palId: id,
				})) as {
					id: string
				}[]
				if (!Array.isArray(claimed) || claimed.some((item) => !item || typeof item.id !== 'string'))
					throw new Error('This Pal’s background work could not be verified.')
				const runtimeIds = new Set([
					...claimed.map((item) => item.id),
					...owned.map((item) => item.runtimeSessionId),
				])
				for (const sessionId of runtimeIds) {
					const jobs = (await client.request('namzu/jobs/list', {
						sessionId,
					})) as JobView[]
					if (
						!Array.isArray(jobs) ||
						jobs.some(
							(job) =>
								!job ||
								typeof job.status !== 'string' ||
								job.status === 'running' ||
								job.recoveryRequired,
						)
					)
						throw new ExpectedHostAnswer('Stop this Pal’s background work before deleting it.')
				}
				const latest = (await registry.request('namzu/pals/get', {
					id,
				})) as PalView
				if (
					!latest ||
					latest.id !== id ||
					latest.revision !== expectedRevision ||
					latest.workspace !== current.workspace
				)
					throw new ExpectedHostAnswer('This Pal changed. Refresh it before deleting.')
				this.assertPalDeletionIdle(id, current.workspace)
				if (
					!this.ownedClients.has(client) ||
					!projects.some(
						(item) => item.client === client && this.projects.get(item.view.id) === item,
					)
				)
					throw new ExpectedHostAnswer('This Pal’s connection changed before deleting.')
				const stopped = await this.stopOwnedPalComputer(id, client)
				if (stopped.status !== 'stopped' || stopped.requiresStop)
					throw new Error('The Pal computer did not confirm its stop. Recover it before deleting.')
				this.assertPalDeletionIdle(id, current.workspace)
				for (const ownedClient of new Set(projects.map((item) => item.client)))
					await this.closeClient(ownedClient)
				scope = {
					expectedRevision,
					projectIds: projects.map((item) => item.view.id),
					sessionIds: [
						...new Set([
							...claimed.map((item) => item.id),
							...owned.map((item) => item.view.id),
							...(this.savedDesktop?.conversations ?? [])
								.filter((item) => item.view.palId === id)
								.map((item) => item.view.id),
						]),
					],
				}
				// An uncertain metadata acknowledgement may be retried at the same
				// revision. It never reopens a guest or admits work before confirmation.
				this.deletingPals.set(id, scope)
			}
			const result = (await registry.request('namzu/pals/delete', {
				id,
				expectedRevision,
			})) as {
				id?: unknown
				deleted?: unknown
			}
			if (!result || result.id !== id || result.deleted !== true)
				throw new Error('Pal deletion was not confirmed. Retry deleting it.')
			this.deletedPals.set(id, expectedRevision)
			this.deletingPals.delete(id)
			this.palRecords.delete(id)
			this.unreadPals.delete(id)
			for (const sessionId of scope.sessionIds) this.backgroundWork.invalidate(sessionId)
			for (const projectId of scope.projectIds) {
				this.dropProjectArchivedDrafts(projectId)
				this.projects.delete(projectId)
			}
			for (const projectId of scope.projectIds) this.undoRetries.drop(projectId)
			this.endPanes(scope.sessionIds)
			for (const sessionId of scope.sessionIds) {
				this.conversations.delete(sessionId)
				this.attachmentPreviews.forget(sessionId)
			}
			this.attentionChanged()
			const retiredOwners = new Set(scope.sessionIds)
			for (const ownerId of this.projectDrafts.keys()) {
				const owner = projectDraftOwner(ownerId)
				if (owner && scope.projectIds.includes(owner.projectId)) {
					retiredOwners.add(ownerId)
					this.projectDrafts.delete(ownerId)
				}
			}
			for (const [attachmentId, file] of this.attachmentFiles)
				if (retiredOwners.has(file.ownerId)) this.attachmentFiles.delete(attachmentId)
			if (this.savedDesktop)
				this.savedDesktop = {
					...this.savedDesktop,
					projects: this.savedDesktop.projects.filter(
						(item) => !scope.projectIds.includes(item.id),
					),
					conversations: this.savedDesktop.conversations.filter((item) => item.view.palId !== id),
				}
			this.persistDesktop(true)
			this.emit({
				kind: 'pal-deleted',
				palId: id,
				projectIds: scope.projectIds,
				sessionIds: scope.sessionIds,
			})
			return { id, deleted: true }
		} finally {
			this.advanceComputerAuthority(id)
			this.changingPals.delete(id)
		}
	}
	async openPal(id: string): Promise<{
		pal: PalView
		project: ProjectView
		conversations: ConversationView[]
	}> {
		this.assertPalAvailable(id)
		if (this.changingPals.has(id))
			throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		this.openingPals.set(id, (this.openingPals.get(id) ?? 0) + 1)
		try {
			return await this.openOwnedPal(id)
		} finally {
			const remaining = (this.openingPals.get(id) ?? 1) - 1
			if (remaining) this.openingPals.set(id, remaining)
			else this.openingPals.delete(id)
		}
	}
	private async openOwnedPal(id: string): Promise<{
		pal: PalView
		project: ProjectView
		conversations: ConversationView[]
	}> {
		this.assertPalAvailable(id)
		const pal = (await (await this.registry()).request('namzu/pals/get', { id })) as PalView
		this.assertPalAvailable(id)
		if (!pal || pal.id !== id) throw new ExpectedHostAnswer('This Pal is unavailable.')
		this.palRecords.set(pal.id, pal)
		const view = await this.openProjectDirectory(pal.workspace, true)
		const project = this.projects.get(view.id)
		if (!project) throw new Error('This Pal could not connect its local workspace.')
		const assertConnected = () => {
			this.assertPalAvailable(id)
			if (this.closing || this.projects.get(view.id) !== project)
				throw new ExpectedHostAnswer('This Pal’s connection changed while opening. Reopen it.')
			if (project.view.status !== 'ready')
				throw new Error(project.view.error ?? 'This Pal could not connect its local workspace.')
			if (
				!project.view.trusted ||
				project.view.palId !== pal.id ||
				project.view.path !== pal.workspace
			)
				throw new Error('This Pal’s workspace ownership could not be verified.')
		}
		assertConnected()
		project.view.palId = pal.id
		project.view.name = pal.name
		let conversations: ConversationView[]
		try {
			conversations = await this.listConversations(view.id)
		} catch (error) {
			assertConnected()
			throw error
		}
		assertConnected()
		return {
			pal,
			project: { ...project.view },
			conversations,
		}
	}
	async palComputer(id: string): Promise<PalComputerView> {
		return this.computerStatus(await this.controlClient(id, true), id)
	}
	private advanceComputerAuthority(id: string): void {
		this.computerAuthorityEpochs.set(id, (this.computerAuthorityEpochs.get(id) ?? 0) + 1)
	}
	private async computerStatus(client: RuntimeClient, id: string): Promise<PalComputerView> {
		const epoch = this.computerAuthorityEpochs.get(id) ?? 0
		const state = (await client.request('namzu/pals/computer/status', {
			palId: id,
		})) as PalComputerView
		if (!client.supportsPalComputerControl())
			return { ...state, control: { supported: false, mode: 'unavailable' } }
		if (
			this.closing ||
			this.changingPals.has(id) ||
			epoch !== (this.computerAuthorityEpochs.get(id) ?? 0)
		)
			return state
		if (state.control?.mode === 'operator' && state.generation)
			this.operatorComputers.set(id, state.generation)
		else if (state.control?.mode === 'pal' || state.status === 'stopped')
			this.operatorComputers.delete(id)
		return state
	}
	private async controlClient(id: string, reuseReady: boolean): Promise<RuntimeClient> {
		if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
		this.assertPalAvailable(id)
		if (reuseReady) {
			const owned = [...this.projects.values()].find(
				({ view, client }) =>
					view.palId === id &&
					view.status === 'ready' &&
					view.trusted &&
					this.ownedClients.has(client),
			)
			if (owned) return this.project(owned.view.id).client
		}
		const { project } = await this.openOwnedPal(id)
		return this.project(project.id).client
	}
	private async controlledComputer(
		id: string,
		generation: string,
		expectedMode: 'pal' | 'operator',
		reuseReady = false,
	): Promise<RuntimeClient> {
		if (
			typeof generation !== 'string' ||
			!/^[1-9][0-9]{0,15}$/.test(generation) ||
			!Number.isSafeInteger(Number(generation))
		)
			throw new Error('Invalid Pal computer generation.')
		const client = await this.controlClient(id, reuseReady)
		if (!client.supportsPalComputerControl())
			throw new ExpectedHostAnswer('This computer can’t be controlled from Namzu.')
		const current = await this.computerStatus(client, id)
		if (
			current.status !== 'ready' ||
			current.generation !== generation ||
			!current.control?.supported
		)
			throw new ExpectedHostAnswer(
				'This Pal computer changed. Refresh its status before changing control.',
			)
		if (current.control.mode !== expectedMode)
			throw new ExpectedHostAnswer('This Pal computer’s control changed. Refresh its status.')
		return client
	}
	async takeOverPalComputer(id: string, generation: string): Promise<PalComputerView> {
		if (this.changingPals.has(id))
			throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		this.changingPals.add(id)
		this.advanceComputerAuthority(id)
		try {
			// Verify the exact current computer before cancelling any owned work.
			const client = await this.controlledComputer(id, generation, 'pal')
			const owned = [...this.conversations.values()].filter((item) => item.view.palId === id)
			for (const item of owned) {
				if (item.running) {
					const settled = item.runSettled
					if (!settled) throw new Error('Namzu couldn’t confirm that this Pal finished its reply.')
					await this.cancel(item.view.id)
					await settled
				}
				if (item.running || item.permissions.size)
					throw new ExpectedHostAnswer(
						'This Pal’s active work did not stop. Retry after it finishes.',
					)
				const jobs = (await this.jobs(item.view.id)) as JobView[]
				if (!Array.isArray(jobs))
					throw new Error('This Pal’s background work could not be verified.')
				for (const job of jobs)
					if (job.status === 'running') await this.stopJob(item.view.id, job.id)
				const remaining = (await this.jobs(item.view.id)) as JobView[]
				if (
					!Array.isArray(remaining) ||
					remaining.some((job) => job.status === 'running' || job.recoveryRequired)
				)
					throw new Error('This Pal’s background work did not stop. Retry after recovery.')
			}
			const state = (await client.request('namzu/pals/computer/take_over', {
				palId: id,
				generation,
			})) as PalComputerView
			if (
				state.status !== 'ready' ||
				state.generation !== generation ||
				state.control?.mode !== 'operator'
			)
				throw new Error('The Pal computer did not confirm operator control. Refresh its status.')
			this.operatorComputers.set(id, generation)
			return state
		} finally {
			this.advanceComputerAuthority(id)
			this.changingPals.delete(id)
		}
	}
	async returnPalComputerControl(id: string, generation: string): Promise<PalComputerView> {
		if (this.changingPals.has(id))
			throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		this.changingPals.add(id)
		this.advanceComputerAuthority(id)
		try {
			const client = await this.controlledComputer(id, generation, 'operator')
			const state = (await client.request('namzu/pals/computer/return_control', {
				palId: id,
				generation,
			})) as PalComputerView
			if (
				state.status !== 'ready' ||
				state.generation !== generation ||
				state.control?.mode !== 'pal'
			)
				throw new Error('The Pal computer did not confirm returned control. Refresh its status.')
			this.operatorComputers.delete(id)
			// Queued work remains parked. Returning input authority does not start a turn.
			return state
		} finally {
			this.advanceComputerAuthority(id)
			this.changingPals.delete(id)
		}
	}
	async palComputerInput(id: string, generation: string, input: PalComputerInput): Promise<void> {
		if (this.changingPals.has(id))
			throw new ExpectedHostAnswer('Wait for this Pal’s control change to finish.')
		const epoch = this.computerAuthorityEpochs.get(id) ?? 0
		const captured = structuredClone(input)
		const client = await this.controlledComputer(id, generation, 'operator', true)
		if (this.changingPals.has(id) || epoch !== (this.computerAuthorityEpochs.get(id) ?? 0))
			throw new ExpectedHostAnswer(
				'This input belongs to an earlier computer control. Refresh before sending input.',
			)
		const result = (await client.request('namzu/pals/computer/input', {
			palId: id,
			generation,
			input: captured,
		})) as { type?: string }
		if (result?.type !== 'ok') throw new Error('The Pal computer did not confirm this input.')
	}
	/** Starts in flight, by Pal: repeated clicks join the one start instead of making another. */
	private readonly startingPalInboxes = new Map<string, Promise<PalInboxStartView>>()
	private palInboxClient(client: RuntimeClient): RuntimeClient {
		if (!client.supportsPalInboxStart())
			throw new ExpectedHostAnswer('Update Namzu to start a Pal from its waiting messages.')
		return client
	}
	private readInboxStart(value: unknown, palId: string): PalInboxStartView {
		const view = value as Partial<PalInboxStartView> | null
		if (
			!view ||
			view.v !== 1 ||
			view.palId !== palId ||
			typeof view.waiting !== 'number' ||
			!Number.isSafeInteger(view.waiting) ||
			view.waiting < 0 ||
			!['empty', 'waiting', 'reading', 'failed'].includes(view.state as string)
		)
			throw new Error('Namzu returned an invalid Pal start state.')
		return {
			v: 1,
			palId,
			waiting: view.waiting,
			state: view.state as PalInboxStartView['state'],
			...(typeof view.message === 'string' ? { message: view.message.slice(0, 400) } : {}),
		}
	}
	/** What waits in one Pal's inbox. Reads only; it never starts anything. */
	async palInboxStart(palId: string): Promise<PalInboxStartView> {
		this.assertPalAvailable(palId)
		const client = this.palInboxClient(await this.controlClient(palId, true))
		this.assertPalAvailable(palId)
		return this.readInboxStart(await client.request('namzu/pals/inbox/status', { palId }), palId)
	}
	/**
	 * The person's click on "Start <Pal>". The consent is this call: main checks the Pal here
	 * (it exists, belongs to this registry, is not deleted or paused) and mints the evidence for
	 * the click itself, so nothing a conversation or the page says can stand in for it.
	 */
	async startPalInbox(palId: string): Promise<PalInboxStartView> {
		this.assertPalAvailable(palId)
		const running = this.startingPalInboxes.get(palId)
		if (running) return running
		const start = this.startOwnedPalInbox(palId).finally(() => {
			this.startingPalInboxes.delete(palId)
		})
		this.startingPalInboxes.set(palId, start)
		return start
	}
	private async startOwnedPalInbox(palId: string): Promise<PalInboxStartView> {
		if (this.changingPals.has(palId))
			throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		const current = (await (
			await this.registry()
		).request('namzu/pals/get', {
			id: palId,
		})) as PalView | null
		this.assertPalAvailable(palId)
		if (!current || current.id !== palId) throw new ExpectedHostAnswer('This Pal is unavailable.')
		this.palRecords.set(palId, current)
		if (current.paused) throw new ExpectedHostAnswer(`${current.name} is paused. Resume it first.`)
		const { project } = await this.openOwnedPal(palId)
		this.assertPalAvailable(palId)
		const client = this.palInboxClient(this.project(project.id).client)
		const clickId = randomUUID()
		return this.readInboxStart(
			await client.request('namzu/pals/inbox/start', { palId, clickId }, 60_000),
			palId,
		)
	}
	async startPalComputer(id: string): Promise<PalComputerView> {
		this.assertPalAvailable(id)
		if (this.changingPals.has(id))
			throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		if (this.startingPalComputers.has(id))
			throw new ExpectedHostAnswer('Wait for this Pal computer to start.')
		this.startingPalComputers.add(id)
		try {
			const epoch = this.computerAuthorityEpochs.get(id) ?? 0
			const { project } = await this.openOwnedPal(id)
			if (this.changingPals.has(id) || epoch !== (this.computerAuthorityEpochs.get(id) ?? 0))
				throw new ExpectedHostAnswer(
					'This Pal computer changed before it could start. Refresh its status.',
				)
			return await this.startOwnedPalComputer(id, this.project(project.id).client)
		} finally {
			this.startingPalComputers.delete(id)
		}
	}
	private async startOwnedPalComputer(id: string, client: RuntimeClient): Promise<PalComputerView> {
		return (await client.request(
			'namzu/pals/computer/start',
			{
				palId: id,
			},
			120_000,
		)) as PalComputerView
	}
	private assertPalComputerForegroundIdle(id: string): void {
		if (
			[...this.conversations.values()].some(
				(item) =>
					item.view.palId === id &&
					(item.running || item.admitting || item.queue.length || item.permissions.size),
			)
		)
			throw new ExpectedHostAnswer('Stop this Pal’s active work before stopping its computer.')
	}
	private async assertPalComputerIdle(id: string, restarting = false): Promise<void> {
		const owned = [...this.conversations.values()].filter((item) => item.view.palId === id)
		this.assertPalComputerForegroundIdle(id)
		for (const item of owned) {
			const jobs = (
				restarting
					? await item.client.request('namzu/jobs/list', {
							sessionId: item.runtimeSessionId,
						})
					: await this.jobs(item.view.id)
			) as JobView[]
			if (
				!Array.isArray(jobs) ||
				jobs.some((job) => job.status === 'running' || (restarting && job.recoveryRequired))
			)
				throw new ExpectedHostAnswer(
					'Stop this Pal’s background work before stopping its computer.',
				)
		}
		// A review notification can arrive while background jobs are being read.
		this.assertPalComputerForegroundIdle(id)
	}
	private async stopOwnedPalComputer(id: string, client: RuntimeClient): Promise<PalComputerView> {
		const state = (await client.request('namzu/pals/computer/stop', {
			palId: id,
		})) as PalComputerView
		if (state.status === 'stopped' && !state.requiresStop) {
			this.operatorComputers.delete(id)
			for (const [viewerId, viewer] of this.computerViewers)
				if (viewer.palId === id) this.closePalComputerStream(viewerId)
		}
		return state
	}
	async stopPalComputer(id: string): Promise<PalComputerView> {
		if (this.changingPals.has(id))
			throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		this.changingPals.add(id)
		this.advanceComputerAuthority(id)
		try {
			const { project } = await this.openOwnedPal(id)
			await this.assertPalComputerIdle(id)
			return await this.stopOwnedPalComputer(id, this.project(project.id).client)
		} finally {
			this.advanceComputerAuthority(id)
			this.changingPals.delete(id)
		}
	}
	async rebootPalComputer(id: string, generation: string): Promise<PalComputerView> {
		if (
			typeof generation !== 'string' ||
			!/^[1-9][0-9]{0,15}$/.test(generation) ||
			!Number.isSafeInteger(Number(generation))
		)
			throw new Error('Invalid Pal computer generation.')
		if (this.changingPals.has(id))
			throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		this.changingPals.add(id)
		this.advanceComputerAuthority(id)
		try {
			const { pal, project } = await this.openOwnedPal(id)
			if (pal.paused)
				throw new ExpectedHostAnswer('Resume this Pal before restarting its computer.')
			const client = this.project(project.id).client
			const assertGeneration = async () => {
				const state = await this.computerStatus(client, id)
				if (state.status !== 'ready' || state.generation !== generation)
					throw new ExpectedHostAnswer(
						'This Pal computer changed. Refresh its status before restarting.',
					)
			}
			await assertGeneration()
			await this.assertPalComputerIdle(id, true)
			await assertGeneration()
			// Profile pause may have changed in another process during the idle check.
			const current = (await (await this.registry()).request('namzu/pals/get', { id })) as PalView
			if (current?.id !== id || current.workspace !== pal.workspace)
				throw new ExpectedHostAnswer('This Pal changed before its computer could restart.')
			this.palRecords.set(id, current)
			if (current.paused)
				throw new ExpectedHostAnswer('Resume this Pal before restarting its computer.')
			this.assertPalComputerForegroundIdle(id)
			if (this.project(project.id).client !== client || !this.ownedClients.has(client))
				throw new ExpectedHostAnswer(
					'This Pal’s connection changed before restarting its computer.',
				)
			const stopped = await this.stopOwnedPalComputer(id, client)
			if (stopped.status !== 'stopped')
				throw new Error('The Pal computer did not confirm its stop. Recover it before restarting.')
			if (this.project(project.id).client !== client || !this.ownedClients.has(client))
				throw new ExpectedHostAnswer(
					'This Pal’s connection changed before its computer could start.',
				)
			const started = await this.startOwnedPalComputer(id, client)
			if (this.project(project.id).client !== client || !this.ownedClients.has(client))
				throw new ExpectedHostAnswer(
					'This Pal’s connection changed while its computer was starting.',
				)
			if (
				started.status !== 'ready' ||
				typeof started.generation !== 'string' ||
				!/^[1-9][0-9]{0,15}$/.test(started.generation) ||
				!Number.isSafeInteger(Number(started.generation)) ||
				started.generation === generation ||
				(started.control?.supported && started.control.mode !== 'pal')
			)
				throw new Error('The Pal computer did not confirm a new generation. Refresh its status.')
			return started
		} finally {
			this.advanceComputerAuthority(id)
			this.changingPals.delete(id)
		}
	}
	async palScreen(id: string, generation?: string): Promise<PalScreenView> {
		const client = await this.controlClient(id, true)
		const screen = (await client.request('namzu/pals/computer/screen', {
			palId: id,
			...(generation === undefined ? {} : { generation }),
		})) as PalScreenView
		if (
			!screen ||
			typeof screen.source !== 'string' ||
			screen.source.length > 7_000_000 ||
			!/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(screen.source) ||
			!Number.isSafeInteger(screen.width) ||
			!Number.isSafeInteger(screen.height) ||
			screen.width < 1 ||
			screen.height < 1 ||
			screen.width > 4096 ||
			screen.height > 3072
		)
			throw new Error('The Pal computer returned an invalid screen.')
		return screen
	}
	async openPalComputerStream(id: string, generation: string): Promise<PalComputerStreamView> {
		if (!this.streamProxy)
			throw new ExpectedHostAnswer('Update Namzu to enable live computer views.')
		if (!/^[1-9][0-9]{0,15}$/.test(generation) || !Number.isSafeInteger(Number(generation)))
			throw new Error('Invalid Pal computer generation.')
		if (this.changingPals.has(id))
			throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		const epoch = this.computerAuthorityEpochs.get(id) ?? 0
		const client = await this.controlClient(id, true)
		const descriptor = await client.request('namzu/pals/computer/stream', {
			palId: id,
			generation,
		})
		if (
			this.closing ||
			this.changingPals.has(id) ||
			epoch !== (this.computerAuthorityEpochs.get(id) ?? 0) ||
			!this.ownedClients.has(client)
		)
			throw new ExpectedHostAnswer('This Pal computer changed before the view opened.')
		const view = this.streamProxy.open(descriptor, generation)
		const onClosed = () => this.closePalComputerStream(view.id)
		this.computerViewers.set(view.id, { palId: id, client, onClosed })
		client.once('closed', onClosed)
		return view
	}
	closePalComputerStream(id: string): void {
		if (typeof id !== 'string') throw new Error('Invalid computer view.')
		const viewer = this.computerViewers.get(id)
		if (!viewer) return
		viewer.client.off('closed', viewer.onClosed)
		this.computerViewers.delete(id)
		this.streamProxy?.close(id)
	}
	private withTurnLedger(record: ConversationRecord): Conversation {
		const sessionId = record.view.id
		const ledger = new TurnLedger(() => {
			if (this.conversations.get(sessionId)?.turn === ledger)
				this.emit({ kind: 'turn-state', sessionId, ledger: ledger.snapshot() })
		})
		return {
			...record,
			turn: ledger,
			get running() {
				return ledger.running
			},
			get admitting() {
				return ledger.admitting
			},
			get queue() {
				return ledger.queue
			},
			get permissions() {
				return ledger.permissions
			},
		}
	}
	private emit(event: DesktopEvent): void {
		if (
			event.kind !== 'connection' &&
			event.kind !== 'project-request-timeout' &&
			event.kind !== 'workspace' &&
			event.kind !== 'terminals' &&
			event.kind !== 'pal-deleted' &&
			event.kind !== 'project-removed' &&
			event.kind !== 'project-files-changed' &&
			event.kind !== 'settings' &&
			event.kind !== 'open-settings' &&
			event.kind !== 'tab-command' &&
			event.kind !== 'show-conversation' &&
			event.kind !== 'pending-entry' &&
			event.kind !== 'model-catalogue-updated' &&
			event.kind !== 'providers-changed' &&
			event.kind !== 'config-file-changed' &&
			event.kind !== 'limits' &&
			event.kind !== 'op-progress' &&
			event.kind !== 'extensions-state' &&
			event.kind !== 'extension-page' &&
			event.kind !== 'unread'
		) {
			const id = event.kind === 'permission' ? event.request.sessionId : event.sessionId
			const session = this.conversations.get(id)
			if (session) {
				const versioned = {
					...event,
					// This is the host's observation time. Provider events have no
					// source clock on the ACP wire; never imply they do.
					...(event.at === undefined ? { at: Date.now() } : {}),
					...(isInRow(event) ? { revision: session.projection.revision + 1 } : {}),
				}
				const wasRunning = session.projection.running
				const wasWaiting = session.projection.permissions.length
				session.projection = applyEvent(session.projection, versioned)
				if (
					wasRunning !== session.projection.running ||
					wasWaiting !== session.projection.permissions.length
				)
					this.attentionChanged()
				if (!wasRunning && session.projection.running) {
					this.computerTurns.delete(id)
					this.options.notices?.turnStarted(id)
					this.beginMadeScan(session)
				}
				if (wasRunning && !session.projection.running) {
					this.noticeTurnEnded(session)
					this.endMadeScan(session)
				}
				if (
					wasRunning &&
					!session.projection.running &&
					!session.view.replied &&
					!session.view.palId &&
					lastReplyText(session.projection.messages) !== undefined
				)
					this.markReplied(session)
				if (wasRunning && !session.projection.running && !session.view.palId) {
					const viewed = this.options.viewedConversations?.() ?? new Set<string>()
					if (this.unreadConversations.turnEnded(id, viewed)) this.unreadChanged()
				}
				if (
					versioned.kind === 'prompt' ||
					versioned.kind === 'permission' ||
					(versioned.kind === 'state' && !versioned.running) ||
					(versioned.kind === 'update' &&
						(versioned.update.kind === 'turn_ended' ||
							(session.hasPrompted &&
								!this.savedDesktop?.conversations.some(
									(item) => item.view.id === session.view.id && item.hasPrompted,
								))))
				)
					this.persistDesktop(true)
				const retirements: DesktopEvent[] = []
				if (versioned.kind === 'prompt') {
					for (const eviction of this.attachmentPreviews.admit(id, versioned.attachments ?? [])) {
						const retired = this.conversations.get(eviction.sessionId)
						if (!retired) continue
						const retirement = {
							kind: 'attachment-previews-evicted' as const,
							...eviction,
							revision: retired.projection.revision + 1,
						}
						retired.projection = applyEvent(retired.projection, retirement)
						retirements.push(retirement)
					}
				}
				// Commit all display retirements before a renderer transport can fail.
				// Healthy clients still receive the prompt before its ordered retirements.
				this.publish(versioned)
				for (const retirement of retirements) this.publish(retirement)
				return
			}
		}
		this.publish(event)
	}
	listProjects(): ProjectView[] {
		return [...this.projects.values()].map(({ view }) => ({ ...view }))
	}
	/**
	 * Folders the app is about to reopen from the last run, keyed by path. Until a folder's
	 * connection is registered the window is told it is `connecting`, so a launch never reads
	 * as "no projects" while the pooled restore (three at a time) has not reached them yet.
	 */
	private readonly expectedProjects = new Map<string, ProjectView>()
	/** Saved projects whose folder no longer exists: listed as such until located or removed. */
	private readonly missingProjects = new Map<string, ProjectView>()
	/** Saved projects whose folder is there but whose connection failed at restore; reads for them are answered empty. */
	private readonly unopenedProjects = new Map<string, ProjectView>()
	/** A located folder takes over the id of the missing project it replaces, keyed by its path. */
	private readonly relocations = new Map<string, string>()
	expectProjects(paths: readonly string[]): void {
		for (const path of paths) {
			const saved = this.savedDesktop?.projects.find((item) => item.path === path)
			if (!saved || this.expectedProjects.has(path)) continue
			const palId = this.savedDesktop?.conversations.find(
				(item) => item.view.projectId === saved.id && item.view.palId,
			)?.view.palId
			this.expectedProjects.set(path, {
				id: saved.id,
				path,
				name: this.options.projectNames?.get(path) ?? basename(path),
				trusted: false,
				status: 'connecting',
				...(palId ? { palId } : {}),
			})
		}
	}
	/**
	 * A saved project that has no live connection yet or any more: waiting its turn in the
	 * restore, or listed as missing. A read for it is an expected state, not a fault.
	 */
	private unconnectedProject(id: string): ProjectView | undefined {
		if (this.projects.has(id)) return undefined
		return (
			this.missingProjects.get(id) ??
			this.unopenedProjects.get(id) ??
			[...this.expectedProjects.values()].find((item) => item.id === id)
		)
	}
	/** The restore of this folder is over; a folder that never registered is reported as failed. */
	settleExpectedProject(path: string): void {
		const placeholder = this.expectedProjects.get(path)
		if (!placeholder) return
		this.expectedProjects.delete(path)
		if ([...this.projects.values()].some(({ view }) => view.path === path)) return
		if (!existsSync(path)) {
			const missing: ProjectView = {
				...placeholder,
				status: 'error',
				error: 'Folder not found',
				missing: true,
			}
			this.missingProjects.set(missing.id, missing)
			this.emit({ kind: 'connection', project: { ...missing } })
			return
		}
		const failed: ProjectView = {
			...placeholder,
			status: 'error',
			error: 'Namzu could not open this folder.',
		}
		this.unopenedProjects.set(failed.id, failed)
		this.emit({ kind: 'connection', project: { ...failed } })
	}
	missingProject(id: string): ProjectView | undefined {
		// A folder that vanished while its project was open is missing too, though it is still connected.
		const open = this.projects.get(id)?.view
		const view = this.missingProjects.get(id) ?? (open?.missing ? open : undefined)
		return view && { ...view }
	}
	/**
	 * The saved conversations of a project that were never named, oldest first. When the project's
	 * folder is gone they would restore as a row of identical tabs; the window keeps one. The
	 * conversations themselves, and what is typed in them, stay.
	 */
	untitledConversationIds(projectId: string): string[] {
		return (this.savedDesktop?.conversations ?? [])
			.filter(
				(item) =>
					item.view.projectId === projectId &&
					!item.view.palId &&
					item.view.title === 'New conversation',
			)
			.map((item) => item.view.id)
	}
	missingProjectPaths(): string[] {
		return [...this.missingProjects.values()].map((item) => item.path)
	}
	expectRelocation(path: string, projectId: string): void {
		if (this.missingProjects.has(projectId)) this.relocations.set(path, projectId)
	}
	/** Forgets a project whose folder is gone: its saved row, conversations and drafts. Files are not touched. */
	async forgetMissingProject(projectId: string): Promise<ProjectRemovalResult> {
		const missing = this.missingProjects.get(projectId)
		if (!missing) throw new ExpectedHostAnswer('This project is no longer in Namzu.')
		const sessionIds = new Set<string>()
		for (const item of this.savedDesktop?.conversations ?? [])
			if (item.view.projectId === projectId) sessionIds.add(item.view.id)
		const retiredOwners = new Set(sessionIds)
		if (this.unreadConversations.forget(sessionIds)) this.unreadChanged()
		const isProjectDraft = (ownerId: string) => {
			try {
				return projectDraftOwner(ownerId)?.projectId === projectId
			} catch {
				return false
			}
		}
		for (const ownerId of [...this.projectDrafts.keys()])
			if (isProjectDraft(ownerId)) {
				retiredOwners.add(ownerId)
				this.projectDrafts.delete(ownerId)
			}
		for (const [attachmentId, file] of this.attachmentFiles)
			if (retiredOwners.has(file.ownerId)) this.attachmentFiles.delete(attachmentId)
		this.undoRetries.drop(projectId)
		this.endPanes(sessionIds)
		for (const id of sessionIds) {
			this.conversations.delete(id)
			this.attachmentPreviews.forget(id)
		}
		this.attentionChanged()
		this.dropProjectArchivedDrafts(projectId)
		this.forgetFolderRecord(missing.path)
		this.missingProjects.delete(projectId)
		this.unopenedProjects.delete(projectId)
		for (const [path, id] of this.relocations) if (id === projectId) this.relocations.delete(path)
		if (this.savedDesktop)
			this.savedDesktop = withoutProject(
				this.savedDesktop,
				projectId,
				isProjectDraft,
				retiredOwners,
			)
		this.persistDesktop(true)
		const retired = [...sessionIds]
		this.emit({ kind: 'project-removed', projectId, sessionIds: retired })
		// It never had a connection this session, so there is no trust entry to take back.
		return { projectId, sessionIds: retired, trust: { state: 'not-connected' } }
	}
	/**
	 * The saved order of the project list, by project id. A project keeps its place whatever its
	 * connection does: connecting, failing, turning missing or being trusted never moves it.
	 */
	private projectOrder: string[] = []
	/** Fixes the list order to the saved one (`paths`, as `projects.json` wrote them). */
	setProjectOrder(paths: readonly string[]): void {
		const byPath = new Map((this.savedDesktop?.projects ?? []).map((item) => [item.path, item.id]))
		const ids = paths.flatMap((path) => byPath.get(path) ?? [])
		this.projectOrder = [...new Set([...ids, ...this.projectOrder])]
	}
	private rememberProjectOrder(id: string): void {
		if (!this.projectOrder.includes(id)) this.projectOrder.push(id)
	}
	/**
	 * What a window reads, in the saved order. The first render, `projects()` and the
	 * connection events all read this one order; a project that is not saved yet follows the
	 * saved ones, in the order it arrived.
	 */
	projectsForWindow(): ProjectView[] {
		const listed = this.listProjects()
		const known = new Set(listed.map((item) => item.path))
		const connected = new Set(listed.map((item) => item.id))
		const all = [
			...listed,
			...[...this.missingProjects.values()]
				.filter((item) => !connected.has(item.id))
				.map((item) => ({ ...item })),
			...[...this.expectedProjects.values()]
				.filter((item) => !known.has(item.path))
				.map((item) => ({ ...item })),
		]
		const rank = (item: ProjectView): number => {
			const index = this.projectOrder.indexOf(item.id)
			return index < 0 ? this.projectOrder.length : index
		}
		return all
			.map((item, index) => ({ item, index }))
			.sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index)
			.map(({ item }) => item)
	}
	/** Saved views of the given conversations (open tabs), for the pre-paint snapshot. */
	savedConversationViews(ids: readonly string[]): ConversationView[] {
		const wanted = new Set(ids)
		return (this.savedDesktop?.conversations ?? [])
			.filter((item) => wanted.has(item.view.id))
			.map((item) => this.displayConversation(item.view))
	}
	async openChat(): Promise<ProjectView> {
		if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
		if (!this.registryDirectory)
			throw new ExpectedHostAnswer('The native chat workspace is unavailable.')
		if (this.chatStarting) return this.chatStarting
		const operation = (async () => {
			const path = await normalChatWorkspace(this.registryDirectory as string)
			const view = await this.openProject(path)
			if (view.palId) throw new Error('A Pal workspace cannot become a normal conversation.')
			if (view.status !== 'ready') return view
			return view.trusted ? view : this.trust(view.id)
		})()
		this.chatStarting = operation
		try {
			return await operation
		} finally {
			if (this.chatStarting === operation) this.chatStarting = undefined
		}
	}
	/** A folder that vanished or cannot be read is said once, plainly, instead of as an operating-system code. */
	private async reachableFolder<T>(read: () => Promise<T>): Promise<T> {
		try {
			return await read()
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | undefined)?.code
			if (code === 'ENOENT' || code === 'ENOTDIR')
				throw new ExpectedHostAnswer('That folder no longer exists. Choose another folder.')
			if (code === 'EACCES' || code === 'EPERM')
				throw new ExpectedHostAnswer(
					'Namzu can’t open that folder. Check that you have access to it, or choose another folder.',
				)
			throw error
		}
	}
	async openProject(path: string): Promise<ProjectView> {
		return this.openProjectDirectory(path)
	}
	private async openProjectDirectory(
		path: string,
		ownedPalWorkspace = false,
	): Promise<ProjectView> {
		if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
		const canonical = await this.reachableFolder(() => realpath(path))
		let cwd = canonical
		if (ownedPalWorkspace) {
			// Windows' native realpath can change only directory spelling while the
			// SDK's saved control path remains exact. Keep that approved spelling
			// only after fresh directory identity and the SDK's alias guard agree.
			const expected = resolve(path)
			const original = await lstat(expected, { bigint: true })
			if (
				path !== expected ||
				!original.isDirectory() ||
				original.isSymbolicLink() ||
				realpathSync(expected) !== expected
			)
				throw new ExpectedHostAnswer('This Pal’s workspace identity changed.')
			if (canonical !== expected) {
				if (process.platform !== 'win32' || canonical.toLowerCase() !== expected.toLowerCase())
					throw new ExpectedHostAnswer('This Pal’s workspace identity changed.')
				const actual = await lstat(canonical, { bigint: true })
				if (
					!actual.isDirectory() ||
					actual.isSymbolicLink() ||
					original.ino <= 0n ||
					actual.dev !== original.dev ||
					actual.ino !== original.ino ||
					actual.birthtimeNs !== original.birthtimeNs
				)
					throw new ExpectedHostAnswer('This Pal’s workspace identity changed.')
			}
			cwd = expected
		}
		if (!(await this.reachableFolder(() => stat(cwd))).isDirectory())
			throw new ExpectedHostAnswer('That is a file, not a folder. Choose a folder.')
		if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
		const pending = this.projectStarting.get(cwd)
		if (pending) return pending
		const operation = this.connectProject(cwd, ownedPalWorkspace ? canonical : undefined)
		this.projectStarting.set(cwd, operation)
		try {
			return await operation
		} finally {
			if (this.projectStarting.get(cwd) === operation) this.projectStarting.delete(cwd)
		}
	}
	private async connectProject(cwd: string, ownedPalCanonical?: string): Promise<ProjectView> {
		const existing = [...this.projects.values()].find(
			({ view }) =>
				view.path === cwd ||
				(view.status === 'error' &&
					ownedPalCanonical !== undefined &&
					view.path === ownedPalCanonical),
		)
		if (existing?.view.status !== 'error') {
			if (existing) return existing.view
		}
		if (existing) {
			this.backgroundWork.invalidateProject(existing.view.id)
			await this.closeClient(existing.client)
			if (this.restartingProjects.has(existing.view.id)) {
				const runs = [...this.conversations.values()]
					.filter((session) => session.view.projectId === existing.view.id)
					.map((session) => session.runSettled)
				await Promise.allSettled(runs)
			}
			if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
			this.projects.delete(existing.view.id)
		}
		// Read together, so noticing an empty folder adds no step to opening a project.
		const [isChat, noWork] = await Promise.all([
			isNormalChatWorkspace(cwd, this.registryDirectory),
			ownedPalCanonical ? Promise.resolve(false) : folderHasNoWork(cwd),
		])
		const emptyFolder = !isChat && noWork
		const view: ProjectView = {
			id:
				existing?.view.id ??
				this.relocations.get(cwd) ??
				this.savedDesktop?.projects.find((item) => item.path === cwd)?.id ??
				randomUUID(),
			path: cwd,
			name: isChat ? 'Chat' : (this.options.projectNames?.get(cwd) ?? basename(cwd)),
			...(isChat ? { isChat: true } : {}),
			...(emptyFolder ? { emptyFolder: true as const } : {}),
			trusted: false,
			status: 'connecting',
		}
		const client = new RuntimeClient(cwd, this.command, this.diagnostics)
		this.ownedClients.add(client)
		const project = { view, client }
		for (const saved of this.savedDesktop?.conversations ?? []) {
			if (saved.view.projectId !== view.id || this.conversations.has(saved.view.id)) continue
			this.conversations.set(
				saved.view.id,
				this.withTurnLedger({
					view: { ...saved.view },
					runtimeSessionId: saved.runtimeSessionId,
					hasPrompted: saved.hasPrompted,
					client,

					draft: saved.draft,
					projection: emptyThread(),
					needsLoad: true,
					needsHistory: saved.hasPrompted,
					restorePending: true,
					...(saved.draftSettings ? { draftSettings: structuredClone(saved.draftSettings) } : {}),
					...(saved.providerSelection ? { providerSelection: { ...saved.providerSelection } } : {}),
				}),
			)
		}
		for (const session of this.conversations.values()) {
			if (session.view.projectId !== view.id) continue
			session.client = client
			session.needsLoad = true
		}
		this.projects.set(view.id, project)
		this.unopenedProjects.delete(view.id)
		this.rememberProjectOrder(view.id)
		this.relocations.delete(cwd)
		this.missingProjects.delete(view.id)
		client.on('frame', (frame) => {
			if (!this.closing && this.projects.get(view.id) === project) this.onFrame(project, frame)
		})
		client.on('request-timeout', () => {
			if (!this.closing && this.projects.get(view.id) === project && view.status === 'ready')
				this.emit({ kind: 'project-request-timeout', projectId: view.id, projectName: view.name })
		})
		client.on('closed', (error: Error) => {
			this.releasePanes(client, 'engine-closed')
			if (this.closing || this.projects.get(view.id) !== project) return
			this.backgroundWork.invalidateProject(view.id)
			// A connection that was working and dropped is not an unopenable folder: the
			// conversation stays on screen and Namzu reconnects by itself.
			const lost = view.status === 'ready' && !view.missing
			const failure = view.status === 'error' && view.error ? view.error : engineFailureText(error)
			view.status = 'error'
			view.error = failure
			if (lost) view.lost = true
			for (const session of this.conversations.values()) {
				if (session.view.projectId !== view.id) continue
				session.turn.engineClosed()
				if (lost || this.restartingProjects.has(view.id)) session.connectionLost = true
				this.state(session, failure)
				this.emit({ kind: 'permission-cleared', sessionId: session.view.id })
			}
			this.emit({ kind: 'connection', project: { ...view } })
			if (lost && this.options.autoReconnect) void this.reconnectAfterLoss(view.id)
		})
		try {
			await client.start()
			if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
			const status = (await client.request('namzu/project/status')) as {
				trusted: boolean
				pal?: PalView
			}
			if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
			view.trusted = status.trusted === true
			if (view.trusted && !status.pal) {
				// The host says trusted, but the folder's automatic settings may have changed since
				// this app trusted it: until the person confirms again it behaves as untrusted.
				const changed = await this.settingsChangedSinceTrust(cwd)
				if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
				if (changed.length > 0) {
					view.trusted = false
					view.settingsChanged = changed
				}
			}
			if (status.pal) {
				view.palId = status.pal.id
				view.name = status.pal.name
				this.palRecords.set(status.pal.id, status.pal)
			}
			// The review modes the engine lets this project use: the composer offers no others.
			const permissionModes = client.promptPermissionModes?.()
			if (permissionModes) view.permissionModes = [...permissionModes]
			view.status = 'ready'
		} catch (error) {
			view.status = 'error'
			view.error = engineFailureText(error)
			await this.closeClient(client)
			if (this.closing) throw error
		}
		this.emit({ kind: 'connection', project: { ...view } })
		if (view.status === 'ready') {
			this.clearLostErrors(view.id)
			this.undoRetries.reconnected(view.id)
		}
		this.persistDesktop()
		return { ...view }
	}
	private project(id: unknown): Project {
		if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
		if (typeof id !== 'string') throw new Error('Invalid project.')
		if (this.removingProjects.has(id))
			throw new ExpectedHostAnswer('This project is being removed.')
		const project = this.projects.get(id)
		if (!project || project.view.status !== 'ready')
			throw new ExpectedHostAnswer(
				'Namzu is not connected to this project. Reconnect it, then try again.',
			)
		// Every action on a project passes here: a folder that has gone is said to be gone, not "untrusted".
		if (!existsSync(project.view.path)) {
			this.markFolderMissing(project)
			throw new ExpectedHostAnswer(project.view.error)
		}
		return project
	}
	/**
	 * The running host of a project that may hold terminals, for the terminal tabs. A terminal runs
	 * on the person's machine like the agent's own tools do, so the folder must be trusted first.
	 */
	async terminalHost(projectId: unknown): Promise<{
		project: { id: string; name: string; path: string }
		connection: RuntimeClient
	}> {
		if (typeof projectId === 'string') this.assertFolderPresent(projectId)
		const project = this.project(projectId)
		if (project.view.palId) throw new ExpectedHostAnswer('A Pal’s workspace has no terminal here.')
		if (!project.view.trusted)
			throw new ExpectedHostAnswer('Trust this project to open a terminal in it.')
		// The shell, and the `namzu` typed into it, would read folder settings that changed since the last look.
		await this.assertSettingsUnchanged(project)
		return {
			project: {
				id: project.view.id,
				name: project.view.name,
				path: terminalFolder(project.view, homedir()),
			},
			connection: project.client,
		}
	}
	private session(id: unknown): Conversation {
		if (typeof id !== 'string') throw new Error('Invalid conversation.')
		this.assertConversationAvailable(id)
		const session = this.conversations.get(id)
		if (!session) throw new ExpectedHostAnswer('Open this conversation first.')
		this.project(session.view.projectId)
		return session
	}
	async admitClosedConversation(id: string, alreadyOpen: boolean): Promise<boolean> {
		if (this.removedConversations.has(id) || this.archivedOwners.has(id)) return false
		const view =
			this.conversations.get(id)?.view ??
			[...this.projects.values()]
				.find((project) => project.conversationCatalogue?.has(id))
				?.conversationCatalogue?.get(id) ??
			this.savedDesktop?.conversations.find((item) => item.view.id === id)?.view
		if (!view || this.removingProjects.has(view.projectId)) return false
		this.assertConversationAvailable(id)
		if (alreadyOpen) return true
		try {
			await this.openConversation(view.projectId, id)
		} catch (error) {
			if (
				this.removedConversations.has(id) ||
				(error instanceof Error &&
					/does not belong to this project|no longer in this project/.test(error.message))
			)
				return false
			throw error
		}
		return true
	}
	private assertConversationAvailable(id: string): void {
		if (this.removedConversations.has(id))
			throw new ExpectedHostAnswer('This conversation is no longer available.')
		if (this.archivingConversations.has(id) || this.pendingConversationRemovals.has(id))
			throw new ExpectedHostAnswer('Wait for this conversation’s removal to finish.')
	}
	async trust(id: string): Promise<ProjectView> {
		const project = this.project(id)
		await project.client.request('namzu/project/trust', {
			cwd: project.view.path,
			confirmed: true,
		})
		project.view.trusted = true
		project.view.settingsChanged = undefined
		await this.recordTrustedSettings(project.view.path)
		// Every window hears it, the asking one included: a window's last word on a project is its
		// latest event, and an answer may reach the window before the event that preceded it.
		this.emit({ kind: 'connection', project: { ...project.view } })
		return { ...project.view }
	}
	/** Fail open on a read error: the host's own trust still applies, and the error is recorded. */
	private async settingsChangedSinceTrust(path: string): Promise<string[]> {
		if (!this.folderGuard) return []
		try {
			return await this.folderGuard.check(path)
		} catch (error) {
			this.diagnostics?.record('ipc_failed', { operation: 'folderFingerprint', error })
			return []
		}
	}
	/**
	 * The CLI reads a folder's hooks, plugins and commands when a session is created, long after
	 * connect: look again right before work that makes it read them. A folder that changed is
	 * untrusted until the person answers, and the work is refused.
	 */
	private async assertSettingsUnchanged(project: Project): Promise<void> {
		if (!this.folderGuard || project.view.palId || !project.view.trusted) return
		const changed = await this.settingsChangedSinceTrust(project.view.path)
		if (changed.length === 0) return
		project.view.trusted = false
		project.view.settingsChanged = changed
		this.emit({ kind: 'connection', project: { ...project.view } })
		throw new ExpectedHostAnswer(
			'This folder’s automatic settings changed. Review and trust it again.',
		)
	}
	/** The re-prompt setting went from off to on: what changed while it was off is not news. */
	async rebaselineTrusted(): Promise<void> {
		for (const project of [...this.projects.values()]) {
			if (project.view.status !== 'ready' || !project.view.trusted || project.view.palId) continue
			await this.recordTrustedSettings(project.view.path)
		}
	}
	private async recordTrustedSettings(path: string): Promise<void> {
		try {
			await this.folderGuard?.record(path)
		} catch (error) {
			this.diagnostics?.record('ipc_failed', { operation: 'folderFingerprint', error })
		}
	}
	private idleArchiveProtection(project: Project): string[] {
		const protect = new Set(this.options.openConversationTabs?.())
		for (const view of project.conversationCatalogue?.values() ?? [])
			if (view.pinned) protect.add(view.id)
		for (const { view, draft, runtimeSessionId } of this.savedDesktop?.conversations ?? [])
			if (view.pinned || draft || protect.has(view.id)) {
				protect.add(view.id)
				protect.add(runtimeSessionId)
			}
		for (const file of this.attachmentFiles.values()) if (file.draft) protect.add(file.ownerId)
		for (const { view, draft, runtimeSessionId } of this.conversations.values())
			if (view.pinned || draft || protect.has(view.id)) {
				protect.add(view.id)
				protect.add(runtimeSessionId)
			}
		return [...protect]
	}

	private dropArchivedDraft(sessionId: string): void {
		this.archivedDrafts.delete(sessionId)
		this.archivedOwners.delete(sessionId)
		for (const [attachmentId, file] of this.attachmentFiles)
			if (file.ownerId === sessionId) this.attachmentFiles.delete(attachmentId)
	}

	private dropProjectArchivedDrafts(projectId: string): void {
		for (const draft of this.archivedDrafts.values())
			if (draft.projectId === projectId) this.dropArchivedDraft(draft.sessionId)
	}

	async listConversations(id: string): Promise<ConversationView[]> {
		const known = this.projects.get(id)
		if (known?.view.status === 'error')
			return [...this.conversations.values()]
				.filter((session) => session.view.projectId === id)
				.map((session) => this.displayConversation(session.view))
		const project = this.project(id)
		if (!project.view.trusted) return []
		const assertCurrent = this.metadataRead(project)
		const archivedDrafts = new Map(
			[...this.archivedDrafts].filter(([, draft]) => draft.projectId === id),
		)
		const rows = (await project.client.request(
			project.view.palId ? 'namzu/pals/conversations/list' : 'namzu/conversations/list',
			project.view.palId
				? { palId: project.view.palId }
				: {
						idleArchivedRows: true,
						protect: this.idleArchiveProtection(project),
						archivedDraftIds: [...archivedDrafts.keys()],
					},
		)) as {
			id: string
			title: string
			updatedAt: string
			harness?: ConversationView['harness']
			palGreeting?: ConversationView['palGreeting']
			replied?: unknown
			archivedDraftMissing?: true
		}[]
		assertCurrent()
		if (!Array.isArray(rows)) throw new Error('Namzu returned an invalid conversation list.')
		let forgotDraft = false
		for (const row of rows)
			if (
				row.archivedDraftMissing === true &&
				archivedDrafts.has(row.id) &&
				this.archivedDrafts.get(row.id) === archivedDrafts.get(row.id)
			) {
				this.dropArchivedDraft(row.id)
				forgotDraft = true
			}
		if (forgotDraft) this.persistDesktop(true)
		// Conversations the engine archived for being idle: dropped the way a person's archive is, so a
		// row this window still holds goes with it and no one is left on an archived conversation.
		const swept = rows.filter((row) => (row as { idleArchived?: unknown }).idleArchived === true)
		for (const row of swept) {
			try {
				await this.removeConversation(row.id)
			} catch {
				// Not a row this window knew, or one that has since become busy: nothing to drop.
			}
		}
		const views = rows
			.filter((row) => !row.archivedDraftMissing)
			.filter(
				(row) =>
					!this.removedConversations.has(row.id) &&
					(row as { idleArchived?: unknown }).idleArchived !== true,
			)
			.map((row) => ({
				id: this.runtimeSession(project, row.id)?.view.id ?? row.id,
				title: row.title,
				updatedAt: row.updatedAt,
				projectId: id,
				...(this.runtimeSession(project, row.id)?.view.pinned ||
				(!this.runtimeSession(project, row.id) &&
					(project.conversationCatalogue?.get(row.id)?.pinned ||
						this.savedDesktop?.conversations.find((item) => item.view.id === row.id)?.view.pinned))
					? { pinned: true as const }
					: {}),
				...(row.harness
					? { harness: row.harness }
					: this.runtimeSession(project, row.id)?.view.harness
						? { harness: this.runtimeSession(project, row.id)?.view.harness }
						: {}),
				...(project.view.palId ? { palId: project.view.palId } : {}),
				// The log's word, or this run's own: a turn that just ended may not be indexed yet.
				...(row.replied === true ||
				this.runtimeSession(project, row.id)?.view.replied ||
				(!this.runtimeSession(project, row.id) &&
					this.savedDesktop?.conversations.find((item) => item.view.id === row.id)?.view.replied)
					? { replied: true as const }
					: {}),
				...(project.view.palId && row.palGreeting ? { palGreeting: row.palGreeting } : {}),
				...((
					this.runtimeSession(project, row.id)?.view ??
					this.savedDesktop?.conversations.find((item) => item.view.id === row.id)?.view
				)?.closedWhileRunning
					? { closedWhileRunning: true as const }
					: {}),
			}))
		const returned = new Set(views.map((row) => row.id))
		for (const session of this.conversations.values()) {
			if (session.view.projectId !== id || returned.has(session.view.id)) continue
			if (
				!session.needsLoad ||
				session.restorePending ||
				session.running ||
				session.queue.length ||
				session.draft.length ||
				this.attachments(session.view.id).length ||
				session.draftSettings?.choice ||
				session.draftSettings?.options?.speed !== undefined ||
				session.draftSettings?.options?.effort !== undefined ||
				session.draftSettings?.options?.hypermode !== undefined ||
				session.draftSettings?.options?.permissionMode !== undefined
			)
				views.unshift({ ...session.view })
		}
		project.conversationCatalogue = new Map(views.map((view) => [view.id, { ...view }]))
		for (const view of views) {
			const session = this.conversations.get(view.id)
			if (session && view.harness && view.harness !== 'namzu') session.view.title = view.title
		}
		return views.map((view) => this.displayConversation(view))
	}
	async removeConversation(
		sessionId: string,
	): Promise<{ sessionId: string; removed: true; archived: boolean }> {
		if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 400)
			throw new Error('Invalid conversation.')
		if (this.archivingConversations.has(sessionId))
			throw new ExpectedHostAnswer('Wait for this conversation’s removal to finish.')
		if (this.removedConversations.has(sessionId))
			return {
				sessionId,
				removed: true,
				archived: this.removedConversations.get(sessionId) as boolean,
			}
		const session = this.conversations.get(sessionId)
		const view =
			session?.view ??
			[...this.projects.values()]
				.flatMap((project) => [...(project.conversationCatalogue?.values() ?? [])])
				.find((item) => item.id === sessionId) ??
			this.savedDesktop?.conversations.find((item) => item.view.id === sessionId)?.view
		if (!view)
			throw new ExpectedHostAnswer('This conversation is no longer in the connected catalogue.')
		const runtimeId = session?.runtimeSessionId
		const unsent = Boolean(
			session &&
				!session.hasPrompted &&
				!session.needsHistory &&
				!session.projection.messages.some((message) => message.role === 'user') &&
				!session.projection.timeline.some((entry) => entry.kind !== 'message'),
		)
		// Only a row that was never live this run (unsent, catalogue-only, or restored from the
		// saved list and not yet loaded) may be dropped on the host's word that no journal exists.
		const deadRow = unsent || !session || Boolean(session.restorePending)
		const aliases = [...new Set([sessionId, ...(runtimeId ? [runtimeId] : [])])]
		const project = this.project(view.projectId)
		if (!project.view.trusted) throw new ExpectedHostAnswer('Trust this folder first.')
		if (view.palId) {
			this.assertPalAvailable(view.palId)
			if (this.changingPals.has(view.palId))
				throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		}
		const assertIdle = () => {
			if (this.projects.get(view.projectId) !== project || project.view.status !== 'ready')
				throw new ExpectedHostAnswer(
					'This conversation’s connection changed. Reopen it before removing.',
				)
			if (
				session &&
				(this.conversations.get(sessionId) !== session ||
					session.runtimeSessionId !== runtimeId ||
					session.client !== project.client)
			)
				throw new ExpectedHostAnswer('This conversation changed while removing it.')
			if (
				session &&
				(session.running ||
					session.admitting ||
					session.queue.length ||
					session.permissions.size ||
					session.reattaching ||
					session.selectionPending ||
					this.changingPlugins.has(sessionId))
			)
				throw new ExpectedHostAnswer('Stop this conversation’s active work before removing it.')
			if (view.palId && this.changingPals.has(view.palId))
				throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		}
		assertIdle()
		this.archivingConversations.add(sessionId)
		try {
			let archived = false
			for (const alias of aliases) {
				// A proven never-prompted local owner can have no log at all. The
				// archive endpoint validates absence/ownership and existing jobs without
				// creating a provider context. Ordinary durable rows still preflight jobs.
				if (!unsent) {
					// A row whose journal this home or identity can no longer open is refused
					// by the jobs route with the ownership error. The archive endpoint below
					// re-derives ownership and idleness itself, so it adjudicates those rows.
					let jobs: JobView[] | null
					try {
						jobs = (await project.client.request('namzu/jobs/list', {
							sessionId: alias,
						})) as JobView[]
					} catch (error) {
						if (!(error instanceof Error) || !/does not belong to this project/.test(error.message))
							throw error
						jobs = null
					}
					if (
						jobs !== null &&
						(!Array.isArray(jobs) ||
							jobs.some(
								(job) =>
									!job ||
									typeof job.status !== 'string' ||
									job.status === 'running' ||
									job.recoveryRequired,
							))
					)
						throw new ExpectedHostAnswer(
							'Stop this conversation’s background work before removing it.',
						)
				}
				assertIdle()
				this.pendingConversationRemovals.add(sessionId)
				let result: {
					sessionId?: unknown
					archived?: unknown
					missing?: unknown
				}
				try {
					result = (await project.client.request('namzu/conversations/archive', {
						sessionId: alias,
					})) as typeof result
				} catch (error) {
					// Saved under another identity: the journal is untouched, the row is dead.
					if (
						!(error instanceof Error) ||
						!/saved by a different Namzu identity/.test(error.message)
					)
						throw error
					result = { sessionId: alias, archived: false, missing: true }
				}
				// An absent journal is an observation the host reports for a row with no
				// durable conversation left; the row is dropped, nothing is archived.
				if (
					!result ||
					result.sessionId !== alias ||
					(result.archived !== true &&
						!(deadRow && result.archived === false && result.missing === true))
				)
					throw new Error('Conversation removal was not confirmed. Retry removing it.')
				archived ||= result.archived === true
				assertIdle()
			}
			this.removedConversations.set(sessionId, archived)
			// An archive can be undone straight away, without the archived list being opened first.
			if (archived) {
				this.archivedOwners.set(sessionId, view.projectId)
				const source =
					session ?? this.savedDesktop?.conversations.find((item) => item.view.id === sessionId)
				const draft = source?.draft ?? ''
				const draftSettings = source?.draftSettings
				if (
					draft ||
					draftSettings ||
					[...this.attachmentFiles.values()].some(
						(file) => file.ownerId === sessionId && file.draft,
					)
				)
					this.archivedDrafts.set(sessionId, {
						sessionId,
						projectId: view.projectId,
						draft,
						draftSettings,
					})
			}
			this.pendingConversationRemovals.delete(sessionId)
			this.backgroundWork.invalidate(sessionId)
			this.endPanes([sessionId])
			this.conversations.delete(sessionId)
			this.conversationTitles.delete(sessionId)
			this.undoRetries.forget(view.projectId, sessionId)
			this.attentionChanged()
			this.attachmentPreviews.forget(sessionId)
			if (this.unreadConversations.forget([sessionId])) this.unreadChanged()
			if (!archived) this.dropArchivedDraft(sessionId)
			else
				for (const [attachmentId, file] of this.attachmentFiles)
					if (file.ownerId === sessionId && !file.draft) this.attachmentFiles.delete(attachmentId)
			project.conversationCatalogue?.delete(sessionId)
			if (this.savedDesktop)
				this.savedDesktop = {
					...this.savedDesktop,
					conversations: this.savedDesktop.conversations.filter(
						(item) => item.view.id !== sessionId,
					),
				}
			this.persistDesktop(true)
			this.emit({
				kind: 'conversation-removed',
				sessionId,
				projectId: view.projectId,
				archived,
			})
			return { sessionId, removed: true, archived }
		} finally {
			this.archivingConversations.delete(sessionId)
		}
	}
	/**
	 * Gives a project the name Namzu shows for it. Only the display name changes: the folder on
	 * disk keeps its name. An empty name clears the choice and the folder's own name shows again.
	 */
	renameProject(projectId: unknown, name: unknown): ProjectView {
		if (typeof projectId !== 'string' || !projectId.trim() || projectId.length > 400)
			throw new Error('Invalid project.')
		if (typeof name !== 'string') throw new Error('Give the project a name.')
		const known =
			this.projects.get(projectId)?.view ??
			this.missingProjects.get(projectId) ??
			[...this.expectedProjects.values()].find((item) => item.id === projectId)
		if (!known) throw new ExpectedHostAnswer('This project is no longer in Namzu.')
		if (known.palId) throw new Error('A Pal’s name is changed on the Pal.')
		if (known.isChat) throw new Error('The chat workspace cannot be renamed.')
		const store = this.options.projectNames
		if (!store) throw new Error('Renaming a project is unavailable.')
		const trimmed = name.trim()
		const clearing = trimmed.length === 0
		if (!clearing) {
			const problem = projectNameProblem(trimmed)
			if (problem) throw new ExpectedHostAnswer(problem)
		}
		store.set(known.path, clearing ? undefined : trimmed)
		known.name = clearing ? basename(known.path) : trimmed
		this.emit({ kind: 'connection', project: { ...known } })
		return { ...known }
	}
	/**
	 * Takes a project out of Namzu. Its host connection is closed, its row, tabs, drafts and
	 * pins are forgotten, and its folder leaves the trust list. Nothing on disk is deleted:
	 * the folder and the conversation journals stay, so opening the folder again lists its
	 * conversations. Refused while any work in the project is still running.
	 */
	/** Drops Desktop's own record of a folder's automatic settings; a failure here never blocks a removal. */
	private forgetFolderRecord(path: string): void {
		try {
			this.folderGuard?.forget(path)
		} catch (error) {
			this.diagnostics?.record('ipc_failed', { operation: 'forgetFolderRecord', error })
		}
	}
	async removeProject(projectId: unknown): Promise<ProjectRemovalResult> {
		if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
		if (typeof projectId !== 'string' || !projectId.trim() || projectId.length > 400)
			throw new Error('Invalid project.')
		if (this.removingProjects.has(projectId))
			throw new ExpectedHostAnswer('This project is already being removed.')
		const project = this.projects.get(projectId)
		if (!project && this.missingProjects.has(projectId)) return this.forgetMissingProject(projectId)
		if (!project) throw new ExpectedHostAnswer('This project is no longer in Namzu.')
		const { view } = project
		if (view.palId) throw new Error('A Pal’s workspace is removed by deleting the Pal.')
		if (view.isChat) throw new Error('The chat workspace cannot be removed.')
		// A connection still starting would report itself back into the list after it was removed.
		if (view.status === 'connecting')
			throw new ExpectedHostAnswer(
				`${view.name} is still connecting. Wait a moment, then remove the project.`,
			)
		const ofProject = () =>
			[...this.conversations.values()].filter((item) => item.view.projectId === projectId)
		const assertIdle = () => {
			if (this.projects.get(projectId) !== project)
				throw new ExpectedHostAnswer('This project changed while removing it. Try again.')
			const busy = projectBusyReason(view.name, ofProject(), this.changingPlugins)
			if (busy) throw new ExpectedHostAnswer(busy)
			for (const item of ofProject())
				if (
					this.archivingConversations.has(item.view.id) ||
					this.pendingConversationRemovals.has(item.view.id)
				)
					throw new ExpectedHostAnswer(
						`${view.name} is still changing. Wait a moment, then remove the project.`,
					)
			const background = this.backgroundWork.snapshot()
			for (const item of ofProject()) {
				const status = background[item.view.id]
				if (status?.state === 'known' && status.runningCount > 0)
					throw new ExpectedHostAnswer(
						`Background work is still running in ${view.name}. Stop it, then remove the project.`,
					)
			}
		}
		assertIdle()
		this.removingProjects.add(projectId)
		try {
			if (view.status === 'ready' && view.trusted) {
				// Jobs live in the host this removal closes, so a running one is a reason to wait.
				const loaded = ofProject().filter(
					(item) => item.hasPrompted && !item.needsHistory && item.client === project.client,
				)
				for (const item of loaded.slice(0, 50)) {
					let jobs: unknown
					try {
						jobs = await project.client.request(
							'namzu/jobs/list',
							{ sessionId: item.runtimeSessionId },
							8_000,
						)
					} catch {
						// An unreadable job list is unknown, not a reason; the same policy as updates.
						continue
					}
					if (
						Array.isArray(jobs) &&
						jobs.some((job) => job?.status === 'running' || job?.recoveryRequired)
					)
						throw new ExpectedHostAnswer(
							`Background work is still running in ${view.name}. Stop it, then remove the project.`,
						)
				}
				assertIdle()
			}
			let trust: ProjectUntrust
			if (view.status !== 'ready') trust = { state: 'not-connected' }
			else if (!project.client.supportsProjectUntrust()) trust = { state: 'unsupported' }
			else {
				try {
					trust = parseUntrust(
						await project.client.request('namzu/project/untrust', {
							cwd: view.path,
							confirmed: true,
						}),
					)
				} catch (error) {
					this.diagnostics?.record('ipc_failed', { operation: 'removeProject', error })
					throw new Error(
						'Namzu could not take this folder off its trust list, so nothing was removed. Try again.',
					)
				}
				assertIdle()
			}
			// Leave the map first so the connection's own close is not reported as a failure.
			this.projects.delete(projectId)
			this.forgetFolderRecord(view.path)
			this.undoRetries.drop(projectId)
			this.backgroundWork.invalidateProject(projectId)
			try {
				await this.closeClient(project.client)
			} catch (error) {
				this.diagnostics?.record('ipc_failed', { operation: 'removeProject', error })
			}
			const sessionIds = new Set<string>()
			for (const item of this.conversations.values())
				if (item.view.projectId === projectId) sessionIds.add(item.view.id)
			for (const id of project.conversationCatalogue?.keys() ?? []) sessionIds.add(id)
			for (const item of this.savedDesktop?.conversations ?? [])
				if (item.view.projectId === projectId) sessionIds.add(item.view.id)
			const retiredOwners = new Set(sessionIds)
			if (this.unreadConversations.forget(sessionIds)) this.unreadChanged()
			this.endPanes(sessionIds)
			for (const id of sessionIds) {
				this.conversations.delete(id)
				this.conversationTitles.delete(id)
				this.attachmentPreviews.forget(id)
				this.backgroundWork.invalidate(id)
			}
			this.attentionChanged()
			const isProjectDraft = (ownerId: string) => {
				try {
					return projectDraftOwner(ownerId)?.projectId === projectId
				} catch {
					return false
				}
			}
			for (const ownerId of [...this.projectDrafts.keys()])
				if (isProjectDraft(ownerId)) {
					retiredOwners.add(ownerId)
					this.projectDrafts.delete(ownerId)
				}
			for (const [attachmentId, file] of this.attachmentFiles)
				if (retiredOwners.has(file.ownerId)) this.attachmentFiles.delete(attachmentId)
			for (const [id, owner] of this.archivedOwners)
				if (owner === projectId) this.archivedOwners.delete(id)
			this.dropProjectArchivedDrafts(projectId)
			this.projectFiles.invalidate(view.path)
			if (this.savedDesktop)
				this.savedDesktop = withoutProject(
					this.savedDesktop,
					projectId,
					isProjectDraft,
					retiredOwners,
				)
			this.persistDesktop(true)
			const retired = [...sessionIds]
			this.emit({ kind: 'project-removed', projectId, sessionIds: retired })
			return { projectId, sessionIds: retired, trust }
		} finally {
			this.removingProjects.delete(projectId)
		}
	}
	/** The conversation now has a reply: keep it on the row, save it, and tell every window. */
	private markReplied(session: Conversation): void {
		session.view.replied = true
		const catalogue = this.projects.get(session.view.projectId)?.conversationCatalogue
		const catalogued = catalogue?.get(session.view.id)
		if (catalogued) catalogue?.set(session.view.id, { ...catalogued, replied: true })
		this.persistDesktop(true)
		this.emit({
			kind: 'conversation-updated',
			sessionId: session.view.id,
			view: this.displayConversation(session.view),
		})
	}
	private displayConversation(view: ConversationView): ConversationView {
		const title =
			view.harness && view.harness !== 'namzu' ? this.conversationTitles.get(view.id) : undefined
		return { ...view, title: title ?? view.title }
	}
	/** Re-publishes one conversation's identity after a title, pin or fork change. */
	private commitConversationView(session: Conversation, project: Project): ConversationView {
		const view = { ...session.view }
		const catalogued = project.conversationCatalogue?.get(view.id)
		if (catalogued) {
			const { pinned: _pinned, ...rest } = catalogued
			project.conversationCatalogue?.set(view.id, {
				...rest,
				title: view.title,
				...(view.pinned ? { pinned: true as const } : {}),
			})
		}
		this.persistDesktop()
		const display = this.displayConversation(view)
		this.emit({ kind: 'conversation-updated', sessionId: view.id, view: display })
		return { ...display }
	}
	/**
	 * A sidebar row is catalogue-only until it is opened. Acting on it adopts it with the
	 * record shape a fork gets (history read lazily), so the change lands in the saved store.
	 */
	private adoptCatalogued(sessionId: string): void {
		if (this.conversations.has(sessionId)) return
		this.assertConversationAvailable(sessionId)
		const catalogued = [...this.projects.values()]
			.flatMap((item) => [...(item.conversationCatalogue?.values() ?? [])])
			.find((item) => item.id === sessionId)
		if (!catalogued) return
		const project = this.project(catalogued.projectId)
		this.conversations.set(
			sessionId,
			this.withTurnLedger({
				view: { ...catalogued },
				runtimeSessionId: sessionId,
				hasPrompted: true,
				needsLoad: true,
				needsHistory: true,
				client: project.client,

				draft: '',
				projection: emptyThread(),
			}),
		)
	}
	/** Rename, fork and Markdown export exist for Namzu-engine ordinary conversations only. */
	private namzuConversation(sessionId: unknown, action: string): Conversation {
		if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 400)
			throw new Error('Invalid conversation.')
		this.adoptCatalogued(sessionId)
		const session = this.session(sessionId)
		if (session.view.palId) throw new Error(`A Pal conversation cannot ${action}.`)
		if (session.view.harness && session.view.harness !== 'namzu')
			throw new Error(`This conversation can’t ${action} from Namzu.`)
		return session
	}
	private archivedClient(project: Project): RuntimeClient {
		if (!project.view.trusted) throw new ExpectedHostAnswer('Trust this folder first.')
		if (!project.client.supportsArchivedConversations())
			throw new ExpectedHostAnswer('Update Namzu to a version that lists archived conversations.')
		return project.client
	}
	private conversationActionsClient(project: Project): RuntimeClient {
		if (!project.view.trusted) throw new ExpectedHostAnswer('Trust this folder first.')
		if (!project.client.supportsConversationActions())
			throw new ExpectedHostAnswer(
				'Update Namzu to a version that supports this conversation action.',
			)
		return project.client
	}
	async renameConversation(sessionId: string, title: string): Promise<ConversationView> {
		if (typeof title !== 'string') throw new Error('Invalid conversation title.')
		if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 400)
			throw new Error('Invalid conversation.')
		this.adoptCatalogued(sessionId)
		const session = this.session(sessionId)
		if (session.view.palId) throw new Error('A Pal conversation cannot be renamed.')
		const cleaned = withoutControls(title).trim()
		if (cleaned.length > 200) throw new ExpectedHostAnswer('Use a title of at most 200 characters.')
		const project = this.project(session.view.projectId)
		if (session.view.harness && session.view.harness !== 'namzu') {
			const previous = this.conversationTitles.get(sessionId)
			if (cleaned) this.conversationTitles.set(sessionId, cleaned)
			else this.conversationTitles.delete(sessionId)
			try {
				return this.commitConversationView(session, project)
			} catch (error) {
				if (previous === undefined) this.conversationTitles.delete(sessionId)
				else this.conversationTitles.set(sessionId, previous)
				throw error
			}
		}
		const client = this.conversationActionsClient(project)
		const runtimeId = session.runtimeSessionId
		const result = (await client.request('namzu/conversations/rename', {
			sessionId: runtimeId,
			title: cleaned,
		})) as { title?: unknown }
		if (typeof result?.title !== 'string' || result.title.length > 4000)
			throw new Error('Namzu returned an invalid conversation title.')
		this.assertConversationAvailable(sessionId)
		if (this.conversations.get(sessionId) !== session)
			throw new ExpectedHostAnswer('This conversation changed while renaming it.')
		session.view.title = result.title
		return this.commitConversationView(session, project)
	}
	async setConversationPinned(sessionId: string, pinned: boolean): Promise<ConversationView> {
		if (typeof pinned !== 'boolean') throw new Error('Invalid pin state.')
		if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 400)
			throw new Error('Invalid conversation.')
		this.adoptCatalogued(sessionId)
		const session = this.session(sessionId)
		if (session.view.palId) throw new Error('A Pal conversation cannot be pinned.')
		const project = this.project(session.view.projectId)
		if (pinned) session.view.pinned = true
		else session.view = withoutPin(session.view)
		return this.commitConversationView(session, project)
	}
	async askSideChat(
		sessionId: string,
		request: import('../shared/protocol.js').SideChatRequest,
	): Promise<string | null> {
		const session = this.namzuConversation(sessionId, 'open a side chat')
		const project = this.project(session.view.projectId)
		if (!project.view.trusted) throw new ExpectedHostAnswer('Trust this folder first.')
		if (!project.client.supportsSideChat())
			throw new ExpectedHostAnswer('Update Namzu to use temporary side chats.')
		const result = await project.client.request(
			'namzu/side-chat/ask',
			{ ...request, sessionId: session.runtimeSessionId },
			50_000,
		)
		return typeof result === 'string' ? result : null
	}

	async cancelSideChat(sessionId: string, requestId: string): Promise<void> {
		const session = this.conversations.get(sessionId)
		if (!session) return
		const { client } = this.project(session.view.projectId)
		if (client.supportsSideChat())
			await client.request('namzu/side-chat/cancel', {
				sessionId: session.runtimeSessionId,
				requestId,
			})
	}

	private assertForkIdle(session: Conversation): void {
		if (
			session.running ||
			session.admitting ||
			session.queue.length ||
			session.permissions.size ||
			session.reattaching ||
			session.selectionPending
		)
			throw new ExpectedHostAnswer('Stop this conversation’s active work before forking it.')
	}

	private async forkPrompt(
		session: Conversation,
		client: RuntimeClient,
		before: ForkPrompt,
	): Promise<{ userOrdinal: number; expectedText: string; composerText: string }> {
		if (
			!before ||
			!Number.isSafeInteger(before.userOrdinal) ||
			before.userOrdinal < 0 ||
			typeof before.messageId !== 'string' ||
			!before.messageId
		)
			throw new ExpectedHostAnswer('Invalid conversation fork request.')
		const prompts = session.projection.messages.filter((message) => message.role === 'user')
		const selected = prompts[before.userOrdinal]
		const changed = () =>
			new ExpectedHostAnswer('The selected prompt has changed. Open the conversation again.')
		if (!selected || selected.messageId !== before.messageId) throw changed()

		const revision = session.executionRevision
		const runtimeId = session.runtimeSessionId
		const history = (await client.request('namzu/conversations/history', {
			sessionId: runtimeId,
			includeForkPositions: true,
		})) as { messages: (ChatMessage & { userOrdinal?: number })[] }
		this.assertConversationAvailable(session.view.id)
		this.assertForkIdle(session)
		if (
			this.conversations.get(session.view.id) !== session ||
			session.executionRevision !== revision ||
			session.runtimeSessionId !== runtimeId ||
			session.client !== client
		)
			throw changed()

		const durable = history.messages.filter((message) => message.role === 'user')
		const matchesText = (prompt: ChatMessage, row: ChatMessage | undefined) =>
			row !== undefined &&
			(prompt.text === row.text ||
				(Boolean(prompt.attachments?.length) &&
					prompt.text === splitAttachmentWrapper(row.text, 'fork').text))
		let row = durable.find((message) => message.messageId === selected.messageId)
		if (selected.messageId.startsWith('live:')) {
			// Live prompts have local ids until their journal rows are read. Match the
			// visible sequence in order, using durable ids wherever we already have them.
			const offset = durable.length - prompts.length
			if (
				offset < 0 ||
				(offset > 0 && !session.projection.partial) ||
				!prompts.every((prompt, index) => {
					const match = durable[offset + index]
					return (
						match &&
						matchesText(prompt, match) &&
						(!prompt.messageId ||
							prompt.messageId.startsWith('live:') ||
							prompt.messageId === match.messageId)
					)
				})
			)
				throw changed()
			row = durable[offset + before.userOrdinal]
		}
		if (!row || row.userOrdinal === undefined || !matchesText(selected, row)) throw changed()
		this.assertDraftSpace(selected.text)
		return { userOrdinal: row.userOrdinal, expectedText: row.text, composerText: selected.text }
	}

	async forkConversation(sessionId: string, before?: ForkPrompt): Promise<ForkedConversation> {
		const session = this.namzuConversation(sessionId, 'be forked')
		if (!session.hasPrompted && !session.needsHistory)
			throw new ExpectedHostAnswer('Send a message before forking this conversation.')
		this.assertForkIdle(session)
		const project = this.project(session.view.projectId)
		const client = this.conversationActionsClient(project)
		const runtimeId = session.runtimeSessionId
		const boundary =
			before === undefined ? undefined : await this.forkPrompt(session, client, before)
		const result = (await client.request('namzu/conversations/fork', {
			sessionId: runtimeId,
			...(boundary
				? { userOrdinal: boundary.userOrdinal, expectedText: boundary.expectedText }
				: {}),
		})) as { id?: unknown; title?: unknown; replied?: boolean }
		if (
			typeof result?.id !== 'string' ||
			!result.id.trim() ||
			result.id.length > 400 ||
			result.id.startsWith('project:') ||
			typeof result.title !== 'string' ||
			result.title.length > 4000
		)
			throw new Error('Namzu returned an invalid forked conversation.')
		if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
		if (this.projects.get(session.view.projectId) !== project || project.client !== client)
			throw new ExpectedHostAnswer('This conversation’s connection changed while forking it.')
		if (this.conversations.has(result.id) || this.removedConversations.has(result.id))
			throw new Error('Namzu returned a conversation that already exists.')
		const view: ConversationView = {
			id: result.id,
			title: result.title,
			projectId: session.view.projectId,
			updatedAt: new Date().toISOString(),
			...(session.view.harness ? { harness: session.view.harness } : {}),
			...((boundary ? result.replied === true : session.view.replied)
				? { replied: true as const }
				: {}),
		}
		this.conversations.set(
			view.id,
			this.withTurnLedger({
				view,
				runtimeSessionId: view.id,
				hasPrompted: true,
				// The copy's history is read from its own journal when it is first opened.
				needsLoad: true,
				needsHistory: true,
				client,
				draft: boundary?.composerText ?? '',
				projection: emptyThread(),
				...(session.draftSettings ? { draftSettings: structuredClone(session.draftSettings) } : {}),
				...(session.providerSelection
					? { providerSelection: { ...session.providerSelection } }
					: {}),
			}),
		)
		project.conversationCatalogue?.set(view.id, { ...view })
		this.persistDesktop()
		return { ...view, ...(boundary ? { composerText: boundary.composerText } : {}) }
	}
	async conversationMarkdown(sessionId: string): Promise<{ markdown: string; truncated: boolean }> {
		const session = this.namzuConversation(sessionId, 'be exported')
		const project = this.project(session.view.projectId)
		const client = this.conversationActionsClient(project)
		const result = (await client.request('namzu/conversations/markdown', {
			sessionId: session.runtimeSessionId,
		})) as { markdown?: unknown; truncated?: unknown }
		if (
			typeof result?.markdown !== 'string' ||
			typeof result.truncated !== 'boolean' ||
			result.markdown.length > 8 * 1024 * 1024
		)
			throw new Error('Namzu returned an invalid conversation export.')
		this.assertConversationAvailable(sessionId)
		return { markdown: result.markdown, truncated: result.truncated }
	}
	/**
	 * What each provider in use says about its account. The host makes any request itself and at most
	 * once a minute per vendor; the answer is read strictly, kept nowhere and logged never.
	 */
	async refreshLimits(projectId: string): Promise<LimitsNotification | null> {
		const project = this.project(projectId)
		if (!project.view.trusted || project.view.palId || !project.client.supportsLimits()) return null
		const client = project.client
		let result: unknown
		try {
			result = await client.request(LIMITS_REFRESH_METHOD, {})
		} catch {
			return null
		}
		if (this.projects.get(projectId) !== project || project.client !== client) return null
		return readLimitsNotice(result) ?? null
	}
	/** What this conversation's changes would commit. Reads only; the host asks the small model once. */
	async commitPreview(sessionId: string, paths: string[]): Promise<CommitPreviewView | null> {
		const session = this.namzuConversation(sessionId, 'be committed')
		const project = this.project(session.view.projectId)
		if (!project.view.trusted || project.view.palId || !project.client.supportsProjectCommit())
			return null
		if (!Array.isArray(paths) || paths.length > 5000) throw new Error('Invalid commit request.')
		const client = project.client
		const result = await client.request(COMMIT_PREVIEW_METHOD, {
			sessionId: session.runtimeSessionId,
			paths: paths.filter((path) => typeof path === 'string'),
		})
		this.assertConversationAvailable(sessionId)
		if (project.client !== client) return null
		return readCommitPreview(result) ?? null
	}
	/** Commits the files the person confirmed. The host never pushes and never skips a hook. */
	async commit(sessionId: string, request: CommitRequestView): Promise<CommitOutcomeView> {
		const session = this.namzuConversation(sessionId, 'be committed')
		const project = this.project(session.view.projectId)
		if (!project.view.trusted || project.view.palId)
			throw new ExpectedHostAnswer('Trust this folder to commit in it.')
		if (!project.client.supportsProjectCommit())
			throw new ExpectedHostAnswer('Update Namzu to a version that can commit from here.')
		if (
			!request ||
			typeof request.message !== 'string' ||
			!Array.isArray(request.paths) ||
			request.paths.length > 200 ||
			request.paths.some((path) => typeof path !== 'string') ||
			typeof request.fingerprints !== 'object' ||
			request.fingerprints === null
		)
			throw new Error('Invalid commit request.')
		const result = await project.client.request(
			COMMIT_METHOD,
			{
				paths: request.paths,
				message: request.message,
				fingerprints: request.fingerprints,
			},
			120_000,
		)
		const read = readCommitOutcome(result)
		if (!read) throw new Error('Namzu returned an unreadable answer to the commit.')
		return read
	}
	async projectGit(projectId: string): Promise<ProjectGitView | null> {
		const project = this.project(projectId)
		if (!project.view.trusted || project.view.palId || !project.client.supportsProjectGit())
			return null
		const client = project.client
		let result: unknown
		try {
			result = await client.request('namzu/project/git', {})
		} catch {
			// The row is informational; a failed read must not break the popover.
			return null
		}
		if (this.projects.get(projectId) !== project || project.client !== client) return null
		if (!result || typeof result !== 'object') return null
		const { branch, subject } = result as {
			branch?: unknown
			subject?: unknown
		}
		const text = (value: unknown, maximum: number): string | null | undefined =>
			value === null
				? null
				: typeof value === 'string'
					? withoutControls(value).slice(0, maximum) || null
					: undefined
		const checkedBranch = text(branch, 255)
		const checkedSubject = text(subject, 500)
		if (checkedBranch === undefined || checkedSubject === undefined) return null
		return { branch: checkedBranch, subject: checkedSubject }
	}
	/** The branch's pull request through `gh`; every failure is silence, never an error to show. */
	/** The tool servers this project's engine knows, read-only; null where it cannot say. */
	async mcpServers(projectId: string): Promise<McpServersView | null> {
		const project = this.project(projectId)
		if (!project.view.trusted || project.view.palId || !project.client.supportsMcpServers())
			return null
		const client = project.client
		let result: unknown
		try {
			result = await client.request('namzu/mcp/servers', {})
		} catch {
			return null
		}
		if (this.projects.get(projectId) !== project || project.client !== client) return null
		const view = readMcpServers(result)
		return view && client.supportsMcpActions() ? { ...view, actionsSupported: true } : view
	}

	private mcpActionClient(projectId: string) {
		const project = this.project(projectId)
		if (!project.view.trusted || project.view.palId || !project.client.supportsMcpActions())
			throw new ExpectedHostAnswer('This engine does not offer tool server actions here.')
		return project.client
	}

	async startMcpSignIn(projectId: string, raw: unknown, open: (url: string) => Promise<void>) {
		const client = this.mcpActionClient(projectId)
		const name = mcpServerActionName(raw)
		const { attemptId, expiresAt } = await this.signInAttempts.start(
			JSON.stringify(['mcp', projectId, name]),
			{
				start: () => client.request('namzu/mcp/login', { name }, 25_000),
				status: (attemptId) => client.request('namzu/mcp/login/status', { attemptId }),
				cancel: (attemptId) => client.request('namzu/mcp/login/cancel', { attemptId }, 5_000),
				browserRequired: true,
			},
			open,
		)
		return { attemptId, expiresAt }
	}

	async mcpServerAction(projectId: string, raw: unknown, action: unknown) {
		const client = this.mcpActionClient(projectId)
		if (action !== 'test' && action !== 'logout')
			throw new ExpectedHostAnswer('Choose a tool server action.')
		await client.request(`namzu/mcp/${action}`, { name: mcpServerActionName(raw) }, 120_000)
		return this.mcpServers(projectId)
	}
	/**
	 * What runs by itself in the project's folder, from the engine that serves it, or in the person's
	 * own settings when no project is given (or the project is a Pal's). Read-only: the engine reads
	 * files and runs nothing. Null where the engine does not know the question.
	 */
	/**
	 * One call of the engine's extensions group on behalf of the Extensions page. The person's own
	 * engine answers (the one that is not tied to a project), only the methods of the page go through,
	 * and an engine that does not offer the group is answered with null rather than an error.
	 */
	async extensions(method: unknown, params?: unknown): Promise<unknown> {
		if (
			typeof method !== 'string' ||
			(!EXTENSION_BRIDGE_METHODS.includes(method) && method !== 'namzu/extensions/add')
		)
			throw new Error('That is not an extensions method.')
		if (
			params !== undefined &&
			(typeof params !== 'object' || params === null || Array.isArray(params))
		)
			throw new Error('Invalid extensions parameters.')
		const client = await this.registry(false)
		if (!client.supportsExtensions()) return null
		return client.request(method, (params ?? {}) as Record<string, unknown>)
	}
	/**
	 * The three engine methods an extension's page is served by: what to draw, a declared query, a declared
	 * action. They are not part of the Extensions page's own list: only the page host in the main process
	 * calls them, on behalf of one page, after the bridge gate has allowed the call.
	 */
	async extensionsForPages(method: unknown, params: unknown): Promise<unknown> {
		if (
			method !== 'namzu/extensions/ui' &&
			method !== 'namzu/extensions/query' &&
			method !== 'namzu/extensions/action'
		)
			throw new Error('That is not an extension page method.')
		if (typeof params !== 'object' || params === null || Array.isArray(params))
			throw new Error('Invalid extension page parameters.')
		const client = await this.registry(false)
		if (!client.supportsExtensions()) return null
		return client.request(method, params as Record<string, unknown>)
	}
	/**
	 * The Scheduled screen's reads. Jobs belong to the person's Namzu home, not to a project, so the
	 * engine that answers is the person's own. Each is a plain read, and the only thing a
	 * request carries is a job id that matched the pattern here
	 * before it was sent. Null where the engine predates the reads.
	 */
	private async scheduleClient(): Promise<RuntimeClient | null> {
		const client = await this.registry(false)
		return client.supportsScheduleView() ? client : null
	}
	async scheduleJobs(): Promise<ScheduleJobsView | null> {
		const client = await this.scheduleClient()
		if (!client) return null
		let reply: unknown
		try {
			reply = await client.request(SCHEDULE_METHODS.jobs, {})
		} catch (error) {
			// Signed out: no jobs to list yet, which the page already shows as an empty schedule.
			if (isSignedOutRefusal(error, 'schedule')) return { v: 1, jobs: [], problems: [] }
			throw error
		}
		const answer = readScheduleJobs(reply)
		if (!answer)
			throw new Error('Namzu answered the scheduled jobs question in a way this app cannot read.')
		return answer
	}
	async scheduleJob(id: unknown): Promise<ScheduleJobAnswer | null> {
		if (!isScheduleJobId(id)) throw new Error('Invalid job id.')
		const client = await this.scheduleClient()
		if (!client) return null
		const answer = readScheduleJob(await client.request(SCHEDULE_METHODS.job, { id }))
		if (!answer || answer.job.id !== id)
			throw new Error('Namzu answered the scheduled job question in a way this app cannot read.')
		return answer
	}
	async scheduleHistory(id: unknown, limit?: unknown): Promise<ScheduleHistoryAnswer | null> {
		if (!isScheduleJobId(id)) throw new Error('Invalid job id.')
		if (limit !== undefined && !isScheduleHistoryLimit(limit)) throw new Error('Invalid limit.')
		const client = await this.scheduleClient()
		if (!client) return null
		const answer = readScheduleHistory(
			await client.request(SCHEDULE_METHODS.history, limit === undefined ? { id } : { id, limit }),
		)
		if (!answer || answer.jobId !== id)
			throw new Error(
				'Namzu answered the scheduled history question in a way this app cannot read.',
			)
		return answer
	}
	async scheduleService(): Promise<ScheduleServiceAnswer | null> {
		const client = await this.scheduleClient()
		if (!client) return null
		const answer = readScheduleService(await client.request(SCHEDULE_METHODS.service, {}))
		if (!answer)
			throw new Error('Namzu answered the schedule service question in a way this app cannot read.')
		return answer
	}
	/**
	 * One action on one job: pause, resume, run now or delete. The name is checked against the four, the
	 * id against the UUID rule, and the engine checks the job exists and the rules that belong to it (a
	 * job nobody confirmed cannot be resumed or run). A refusal comes back as an answer with `ok: false`
	 * and a line the person can read; only a request that was never valid throws. Null where the engine
	 * predates the actions.
	 */
	async scheduleAction(action: unknown, id: unknown): Promise<ScheduleActionAnswer | null> {
		if (!isScheduleActionName(action)) throw new Error('Invalid schedule action.')
		if (!isScheduleJobId(id)) throw new Error('Invalid job id.')
		const client = await this.registry(false)
		if (!client.supportsScheduleActions()) return null
		const answer = readScheduleAction(await client.request(SCHEDULE_ACTION_METHODS[action], { id }))
		if (!answer)
			throw new Error('Namzu answered the scheduled job action in a way this app cannot read.')
		return answer
	}
	async hooksView(projectId?: unknown): Promise<HooksView | null> {
		let client: RuntimeClient
		let own = true
		const project =
			projectId === undefined || projectId === null ? undefined : this.project(projectId)
		if (project && !project.view.palId) {
			client = project.client
			own = false
		} else client = await this.registry(false)
		if (!client.supportsHooksView()) return null
		const result = await client.request('namzu/hooks/list', {})
		if (project && !project.view.palId && this.projects.get(project.view.id) !== project)
			return null
		const report = readHooksReport(result)
		if (!report) throw new Error('Namzu answered the hooks question in a way this app cannot read.')
		return { report, own }
	}
	/**
	 * Approves waiting servers exactly as they were listed (name and fingerprint travel together, so
	 * an entry that changed since stays waiting), then returns the list as it stands.
	 */
	async approveMcpServers(projectId: string, servers: unknown): Promise<McpServersView | null> {
		const project = this.project(projectId)
		if (!project.view.trusted || project.view.palId || !project.client.supportsMcpServers())
			throw new ExpectedHostAnswer('This project’s tool servers cannot be approved from here.')
		if (!Array.isArray(servers) || servers.length === 0 || servers.length > 64)
			throw new Error('Choose the tool servers to approve.')
		const shown = servers.map((item) => {
			const { name, fingerprint } = (item ?? {}) as Record<string, unknown>
			if (
				typeof name !== 'string' ||
				!name ||
				name.length > 64 ||
				typeof fingerprint !== 'string' ||
				!fingerprint ||
				fingerprint.length > 128
			)
				throw new Error('Choose the tool servers to approve.')
			return { name, fingerprint }
		})
		const client = project.client
		await client.request('namzu/mcp/approve', { servers: shown })
		return this.mcpServers(projectId)
	}
	/**
	 * Conversations whose replies or tool output contain `query`, from every ready project the engine
	 * can search. The text and the excerpts only pass through; nothing here records them.
	 */
	async searchConversations(query: unknown): Promise<ConversationSearchHit[]> {
		if (typeof query !== 'string') throw new Error('Search for some text.')
		const text = query.trim()
		if (text.length < 2 || text.length > 200) return []
		const found = await Promise.allSettled(
			[...this.projects.values()]
				.filter(
					(project) =>
						project.view.trusted &&
						project.view.status === 'ready' &&
						!project.view.palId &&
						project.client.supportsConversationSearch(),
				)
				.map(async (project) => {
					const client = project.client
					const assertCurrent = this.metadataRead(project)
					const result = await client.request('namzu/conversations/search', {
						query: text,
						limit: CONVERSATION_SEARCH_LIMIT,
						...(client.supportsArchiveManagement() ? { archived: 'both' } : {}),
					})
					assertCurrent()
					if (project.client !== client || !project.view.trusted) return []
					return readSearchHits(result, project.view.id)
				}),
		)
		const hits = found
			.flatMap((outcome) => (outcome.status === 'fulfilled' ? outcome.value : []))
			.filter((hit) => this.removedConversations.get(hit.conversationId) !== false)
			.slice(0, CONVERSATION_SEARCH_LIMIT * 2)
		for (const hit of hits) {
			if (!hit.projectId) continue
			if (hit.archived) this.archivedOwners.set(hit.conversationId, hit.projectId)
			else {
				this.recentSearchRows.set(hit.conversationId, {
					id: hit.conversationId,
					projectId: hit.projectId,
					title: 'Conversation',
					updatedAt: '',
				})
			}
		}
		while (this.recentSearchRows.size > 100)
			this.recentSearchRows.delete(this.recentSearchRows.keys().next().value as string)
		return hits
	}
	async projectPr(projectId: string): Promise<ProjectPrView | null> {
		const project = this.project(projectId)
		if (!project.view.trusted || project.view.palId || !project.client.supportsProjectPr())
			return null
		const client = project.client
		let result: unknown
		try {
			result = await client.request('namzu/project/pr', {})
		} catch {
			return null
		}
		if (this.projects.get(projectId) !== project || project.client !== client) return null
		const pr = (result as { pr?: unknown } | null)?.pr
		if (!pr || typeof pr !== 'object') return null
		const { number, url, review } = pr as Record<string, unknown>
		if (
			typeof number !== 'number' ||
			!Number.isSafeInteger(number) ||
			number <= 0 ||
			typeof url !== 'string' ||
			url.length > 2048 ||
			!/^https:\/\/[^\s]+$/.test(url) ||
			typeof review !== 'string' ||
			!['approved', 'changes', 'pending', 'merged', 'draft'].includes(review)
		)
			return null
		return { number, url, review: review as ProjectPrView['review'] }
	}
	/** Working-tree changes from the host's git reader; null when there is nothing to review. */
	async projectChanges(projectId: string): Promise<ProjectChangesView | null> {
		const project = this.project(projectId)
		if (
			!project.view.trusted ||
			project.view.isChat ||
			project.view.palId ||
			!project.client.supportsProjectChanges()
		)
			return null
		const client = project.client
		const result = await client.request('namzu/project/changes', {})
		if (this.projects.get(projectId) !== project || project.client !== client) return null
		if (result === null) return null
		const view = checkedProjectChanges(result)
		if (!view) throw new Error('Namzu returned invalid changes.')
		return view
	}
	/**
	 * Branches, commits and changes against a base other than HEAD, read by Desktop's own git calls.
	 * The folder is the operator's record of a trusted project, never the renderer's word.
	 */
	async projectCompare(projectId: string, request: unknown): Promise<ProjectCompareReply | null> {
		const project = this.project(projectId)
		if (!project.view.trusted || project.view.isChat || project.view.palId) return null
		return this.compareProject(project.view.path, request)
	}
	private compareProject = createProjectCompare()
	async projectDiff(projectId: string, path: string): Promise<ProjectDiffView> {
		if (typeof path !== 'string' || path.length === 0 || path.length > 1_024)
			throw new Error('That path is not inside this project.')
		const project = this.project(projectId)
		if (!project.view.trusted) throw new ExpectedHostAnswer('Trust this folder first.')
		if (project.view.isChat || project.view.palId)
			throw new ExpectedHostAnswer('Changes are only available in a project folder.')
		if (!project.client.supportsProjectChanges())
			throw new ExpectedHostAnswer('Update Namzu to a version that can show changes.')
		const client = project.client
		const result = (await client.request('namzu/project/diff', {
			path,
		})) as Record<string, unknown>
		if (this.projects.get(projectId) !== project || project.client !== client)
			throw new ExpectedHostAnswer('This project changed while reading the file.')
		const side = (value: unknown) =>
			value === null || (typeof value === 'string' && value.length <= 8 * 1024 * 1024)
		if (
			!result ||
			typeof result !== 'object' ||
			!side(result.before) ||
			!side(result.after) ||
			typeof result.binary !== 'boolean' ||
			typeof result.truncated !== 'boolean'
		)
			throw new Error('Namzu returned an invalid file comparison.')
		return {
			before: result.before as string | null,
			after: result.after as string | null,
			binary: result.binary,
			truncated: result.truncated,
		}
	}
	/**
	 * The folder every file call is confined to. It comes from the operator's own record of a
	 * trusted, ordinary project, never from the renderer. It does not need the project's Namzu
	 * connection: these calls read the folder directly, so they work while it reconnects.
	 */
	private async projectRoots(projectId: unknown): Promise<string[]> {
		const project = this.project(projectId)
		if (!project.view.trusted) throw new ExpectedHostAnswer('Trust this folder first.')
		if (project.view.isChat || project.view.palId)
			throw new ExpectedHostAnswer('Files are only available in a project folder.')
		let real: string
		try {
			real = await realpath(project.view.path)
		} catch {
			throw new ExpectedHostAnswer('This project folder is not available.')
		}
		return [real, ...(project.view.path === real ? [] : [project.view.path])]
	}
	async projectWatchRoot(projectId: string): Promise<string | undefined> {
		const view = this.projects.get(projectId)?.view
		if (!view?.trusted || view.status !== 'ready' || view.isChat || view.palId || view.missing)
			return undefined
		return (await this.projectRoots(projectId).catch(() => []))[0]
	}
	invalidateProjectFiles(root: string): void {
		this.projectFiles.invalidate(root)
	}
	async listProjectDirectory(projectId: string, dir: string): Promise<ProjectFileEntry[]> {
		return this.projectFiles.list((await this.projectRoots(projectId))[0] as string, dir)
	}
	async projectFileIndex(projectId: string): Promise<{ paths: string[]; truncated: boolean }> {
		return this.projectFiles.index((await this.projectRoots(projectId))[0] as string)
	}
	async readProjectFile(projectId: string, path: string): Promise<ProjectFileContent> {
		return this.projectFiles.read((await this.projectRoots(projectId))[0] as string, path)
	}
	async writeProjectFile(
		projectId: string,
		path: string,
		contents: string,
		expectedRevision: string,
	): Promise<ProjectFileWriteResult> {
		const [root] = await this.projectRoots(projectId)
		try {
			return await this.projectFiles.write(root as string, path, contents, expectedRevision)
		} catch (error) {
			if (error instanceof ProjectPathError) throw new ExpectedHostAnswer(error.message)
			throw error
		}
	}
	/**
	 * What the preview pane may read for a conversation: its own work folder and the files its turns
	 * wrote. Both come from the host's own record, never from the renderer's word.
	 */
	private outputAccess(sessionId: unknown): OutputAccess {
		if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 400)
			throw new Error('Invalid conversation.')
		const session = this.session(sessionId)
		if (session.view.palId) throw new Error('A Pal conversation has no preview.')
		const project = this.project(session.view.projectId)
		const written: (string | { path: string; real: string })[] = []
		for (const tool of Object.values(session.projection.tools)) {
			if (tool.status !== 'completed') continue
			// A file the agent handed over is the one thing outside the folder the window may read.
			if (tool.facts?.kind === 'shared') {
				for (const file of tool.facts.files) {
					if (!isAbsolute(file.path)) continue
					written.push(file.real ? { path: file.path, real: file.real } : file.path)
				}
				continue
			}
			const path =
				tool.facts?.kind === 'write' || tool.facts?.kind === 'edit'
					? tool.facts.path
					: tool.view.kind === 'diff'
						? tool.view.path
						: undefined
			if (path && isAbsolute(path)) written.push(path)
			else if (path) written.push(resolve(project.view.path, path))
		}
		for (const made of this.madeScans.get(sessionId)?.made ?? []) written.push(made.path)
		return { root: project.view.path, written }
	}
	/** The folder a conversation's Browser pane may open local files from; none for a Pal. */
	browserWorkFolder(sessionId: unknown): string | undefined {
		try {
			const session = this.session(sessionId)
			return session.view.palId ? undefined : this.project(session.view.projectId).view.path
		} catch {
			return undefined
		}
	}
	/** The folder a conversation's made files are looked for in, or nothing when it has none to scan. */
	private madeFolder(session: Conversation): string | undefined {
		if (session.view.palId) return undefined
		const project = this.projects.get(session.view.projectId)
		if (!project?.view.trusted || project.view.palId) return undefined
		return project.view.path
	}
	private beginMadeScan(session: Conversation): void {
		if (!this.madeFolder(session)) return
		const entry = this.madeScans.get(session.view.id) ?? { made: [] }
		// Files are told apart by their own time, not by a listing taken now: a listing taken while
		// the turn already runs can miss a file the turn wrote first.
		entry.startedAt = Date.now()
		this.madeScans.set(session.view.id, entry)
	}
	private endMadeScan(session: Conversation): void {
		const entry = this.madeScans.get(session.view.id)
		const folder = this.madeFolder(session)
		const startedAt = entry?.startedAt
		if (!entry || startedAt === undefined || !folder) return
		entry.startedAt = undefined
		const turn = session.projection.turn
		entry.settled = (async () => {
			const scan = await scanFolder(folder).catch(() => undefined)
			// A walk cut short may miss files or cut at a different place than another; say nothing.
			if (!scan?.complete) return
			for (const file of madeSince(scan.files, startedAt))
				entry.made = [...entry.made.filter((old) => old.path !== file.path), { ...file, turn }]
		})().catch(() => undefined)
	}
	/** Result files the conversation's turns made by running something, with the turn that made each. */
	async madeSessionFiles(sessionId: string): Promise<{ path: string; turn: number }[]> {
		// A conversation the host has not opened yet has made nothing; the window asks again once it is.
		if (typeof sessionId === 'string' && !this.conversations.has(sessionId)) {
			this.assertConversationAvailable(sessionId)
			return []
		}
		this.outputAccess(sessionId)
		// A turn still ending has its scan under way; wait for it, so a pull right after sees it.
		await this.madeScans.get(sessionId)?.settled
		return (this.madeScans.get(sessionId)?.made ?? []).map(({ path, turn }) => ({ path, turn }))
	}
	async describeSessionOutputs(sessionId: string, paths: string[]): Promise<OutputDetail[]> {
		// The sizes are a tooltip: a conversation the host has not opened (or has let go of) has none to
		// give, and the window asks again when its list changes, so this is an empty answer, not a failure.
		if (typeof sessionId === 'string' && !this.conversations.has(sessionId)) {
			this.assertConversationAvailable(sessionId)
			return []
		}
		return describeOutputs(this.outputAccess(sessionId), paths, {
			stat: async (path) => {
				try {
					const info = await stat(path)
					return info.isFile() ? { size: info.size } : undefined
				} catch {
					return undefined
				}
			},
			head: async (path, bytes) => {
				const handle = await openFile(path, 'r')
				try {
					const buffer = Buffer.alloc(bytes)
					const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
					return buffer.subarray(0, bytesRead).toString('utf8')
				} finally {
					await handle.close()
				}
			},
		})
	}
	/** Saves a copy of a made file where the person chooses; `choose` is the system save dialog. */
	async saveSessionOutput(
		sessionId: string,
		path: string,
		choose: (defaultName: string) => Promise<string | undefined>,
	): Promise<{ saved: boolean }> {
		return saveOutputCopy(this.outputAccess(sessionId), path, {
			choose,
			copy: (from, to) => copyFile(from, to),
		})
	}
	async readSessionOutput(sessionId: string, path: string): Promise<ProjectFileContent> {
		return readOutput(this.outputAccess(sessionId), path, this.projectFiles)
	}
	async openSessionOutput(
		sessionId: string,
		path: string,
		target: 'browser' | 'file-manager' | 'system',
	): Promise<void> {
		if (!this.openIn) throw new ExpectedHostAnswer('Opening files is not available here.')
		if (target !== 'browser' && target !== 'file-manager' && target !== 'system')
			throw new Error('That way of opening is not supported.')
		const found = await resolveOutput(this.outputAccess(sessionId), path)
		// The system's own program opens results only, never something that could run.
		if (target === 'system' && !mayOpenWithSystem(found.absolute))
			throw new Error('Namzu only opens pages, documents, pictures, sheets and slides this way.')
		await this.openIn.open(found.absolute, 'file', target)
	}
	async resolveProjectLinks(projectId: string, refs: string[]): Promise<ProjectLinkResolution[]> {
		return resolveProjectLinks(await this.projectRoots(projectId), refs)
	}
	async openProjectPath(
		projectId: string,
		path: string,
		target: OpenTarget,
		line?: number,
	): Promise<void> {
		if (!this.openIn) throw new ExpectedHostAnswer('Opening files is not available here.')
		if (target !== 'editor' && target !== 'file-manager' && target !== 'terminal')
			throw new Error('That way of opening is not supported.')
		const confined = await confineProjectPath(
			(await this.projectRoots(projectId))[0] as string,
			path,
		)
		const kind = (await stat(confined.absolute)).isDirectory() ? 'directory' : 'file'
		await this.openIn.open(confined.absolute, kind, target, line)
	}
	async projectEditors(): Promise<{ id: 'vscode' | 'cursor'; label: string }[]> {
		return ((await this.openIn?.editors()) ?? []).map(({ id, label }) => ({
			id,
			label,
		}))
	}
	async archivedConversations(projectId: string, offset = 0): Promise<ConversationView[]> {
		const project = this.project(projectId)
		if (!project.view.trusted) throw new ExpectedHostAnswer('Trust this folder first.')
		if (project.view.palId) return []
		const client = this.archivedClient(project)
		if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid archive offset.')
		if (offset && !client.supportsArchiveManagement()) return []
		const rows = await client.request('namzu/conversations/archived', offset ? { offset } : {})
		if (!Array.isArray(rows)) throw new Error('Namzu returned an invalid archived list.')
		if (this.projects.get(projectId) !== project || project.client !== client)
			throw new ExpectedHostAnswer(
				'This project’s connection changed while reading archived conversations.',
			)
		const views: ConversationView[] = []
		for (const row of rows as {
			id?: unknown
			title?: unknown
			updatedAt?: unknown
		}[]) {
			if (
				typeof row?.id !== 'string' ||
				!row.id.trim() ||
				row.id.length > 400 ||
				typeof row.title !== 'string' ||
				row.title.length > 4000 ||
				typeof row.updatedAt !== 'string'
			)
				throw new Error('Namzu returned an invalid archived list.')
			views.push({
				id: row.id,
				title: row.title,
				updatedAt: row.updatedAt,
				projectId,
				...(client.supportsArchiveManagement() ? { canDeleteArchived: true } : {}),
			})
			this.archivedOwners.set(row.id, projectId)
		}
		return views
	}
	async openArchivedConversation(
		sessionId: string,
	): Promise<{ title: string; thread: ThreadState }> {
		const projectId = this.archivedOwners.get(sessionId)
		if (!projectId) throw new ExpectedHostAnswer('Find the archived conversation first.')
		const project = this.project(projectId)
		const client = this.archivedClient(project)
		const assertCurrent = this.metadataRead(project)
		const history = (await client.request('namzu/conversations/history', {
			sessionId,
			archived: true,
		})) as {
			messages: ChatMessage[]
			partial: boolean
			work?: HistoryWorkSnapshot
			conversation?: { title?: unknown }
		}
		assertCurrent()
		if (project.client !== client || this.archivedOwners.get(sessionId) !== projectId)
			throw new ExpectedHostAnswer('This conversation is no longer archived.')
		return {
			title:
				typeof history.conversation?.title === 'string'
					? withoutControls(history.conversation.title).slice(0, 4000)
					: 'Conversation',
			thread: {
				...restoreHistoryWork(emptyThread(), history.messages, history.work),
				partial: history.partial,
			},
		}
	}

	async deleteConversation(sessionId: string): Promise<void> {
		const projectId = this.archivedOwners.get(sessionId)
		if (!projectId) throw new ExpectedHostAnswer('Open the archived list first.')
		const project = this.project(projectId)
		const client = this.archivedClient(project)
		if (project.view.palId || !client.supportsArchiveManagement())
			throw new ExpectedHostAnswer('Permanent deletion is unavailable for this conversation.')
		const result = (await client.request('namzu/conversations/delete', {
			sessionId,
			confirmed: true,
		})) as { sessionId?: string; deleted?: boolean } | null
		if (result?.sessionId !== sessionId || result.deleted !== true)
			throw new Error('Permanent deletion was not confirmed.')
		this.removedConversations.set(sessionId, false)
		this.recentSearchRows.delete(sessionId)
		this.pendingConversationRemovals.delete(sessionId)
		this.backgroundWork.invalidate(sessionId)
		this.endPanes([sessionId])
		this.conversations.delete(sessionId)
		this.attentionChanged()
		this.undoRetries.forget(projectId, sessionId)
		this.attachmentPreviews.forget(sessionId)
		if (this.unreadConversations.forget([sessionId])) this.unreadChanged()
		this.dropArchivedDraft(sessionId)
		project.conversationCatalogue?.delete(sessionId)
		if (this.savedDesktop)
			this.savedDesktop = {
				...this.savedDesktop,
				conversations: this.savedDesktop.conversations.filter((item) => item.view.id !== sessionId),
			}
		this.persistDesktop(true)
		this.emit({ kind: 'conversation-removed', sessionId, projectId, archived: false })
	}
	async restoreConversation(sessionId: string): Promise<ConversationView> {
		if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 400)
			throw new Error('Invalid conversation.')
		const projectId = this.archivedOwners.get(sessionId)
		if (!projectId) throw new ExpectedHostAnswer('Open the archived list first.')
		const project = this.project(projectId)
		const client = this.archivedClient(project)
		const row = (await client.request('namzu/conversations/unarchive', {
			sessionId,
		})) as {
			id?: unknown
			title?: unknown
			updatedAt?: unknown
			replied?: unknown
		}
		if (
			row?.id !== sessionId ||
			typeof row.title !== 'string' ||
			row.title.length > 4000 ||
			typeof row.updatedAt !== 'string'
		)
			throw new Error('Namzu returned an invalid restored conversation.')
		if (this.closing) throw new ExpectedHostAnswer('Namzu is closing.')
		if (this.projects.get(projectId) !== project || project.client !== client)
			throw new ExpectedHostAnswer(
				'This project’s connection changed while restoring the conversation.',
			)
		const archivedDraft = this.archivedDrafts.get(sessionId)
		this.archivedDrafts.delete(sessionId)
		this.archivedOwners.delete(sessionId)
		this.removedConversations.delete(sessionId)
		const view: ConversationView = {
			id: sessionId,
			title: row.title,
			projectId,
			updatedAt: row.updatedAt,
			...(row.replied === true ? { replied: true as const } : {}),
		}
		if (!this.conversations.has(sessionId))
			this.conversations.set(
				sessionId,
				this.withTurnLedger({
					view,
					runtimeSessionId: sessionId,
					hasPrompted: true,
					// History is read from the journal when the conversation is first opened.
					needsLoad: true,
					needsHistory: true,
					client,
					draft: archivedDraft?.draft ?? '',
					draftSettings: archivedDraft?.draftSettings,
					projection: emptyThread(),
				}),
			)
		project.conversationCatalogue?.set(sessionId, { ...view })
		this.persistDesktop()
		this.emit({ kind: 'conversation-updated', sessionId, view })
		return { ...view }
	}
	async newConversation(projectId: string): Promise<ConversationView> {
		const project = this.project(projectId)
		if (!project.view.trusted) throw new ExpectedHostAnswer('Trust this folder first.')
		await this.assertSettingsUnchanged(project)
		this.assertPalAdmission(project.view.palId)
		const palId = project.view.palId
		if (palId)
			this.startingPalConversations.set(palId, (this.startingPalConversations.get(palId) ?? 0) + 1)
		try {
			const result = (await project.client.request('session/new', {
				cwd: project.view.path,
			})) as {
				sessionId: string
			}
			this.assertPalAdmission(palId)
			const claim = project.view.palId
				? ((await project.client.request('namzu/pals/conversations/claim', {
						palId: project.view.palId,
						sessionId: result.sessionId,
					})) as { palGreeting?: ConversationView['palGreeting'] })
				: undefined
			this.assertPalAdmission(palId)
			const view: ConversationView = {
				id: result.sessionId,
				title: 'New conversation',
				projectId,
				updatedAt: new Date().toISOString(),
				...(project.view.palId ? { palId: project.view.palId } : {}),
				...(claim?.palGreeting ? { palGreeting: claim.palGreeting } : {}),
			}
			this.conversations.set(
				view.id,
				this.withTurnLedger({
					view,
					runtimeSessionId: view.id,
					hasPrompted: Boolean(project.view.palId),
					client: project.client,

					draft: '',
					projection: emptyThread(),
				}),
			)
			this.persistDesktop()
			return view
		} finally {
			if (palId) {
				const remaining = (this.startingPalConversations.get(palId) ?? 1) - 1
				if (remaining) this.startingPalConversations.set(palId, remaining)
				else this.startingPalConversations.delete(palId)
			}
		}
	}
	async harnesses(projectId: string, sessionId?: string): Promise<HarnessView> {
		// The window reads this as soon as it lists a project, which can be before the sequential
		// restore has connected it or after its folder went. Say "nothing to choose yet" and let
		// the connection event bring the real answer; do not fail the read.
		// A connected project whose status is 'error' answers empty too: the failure itself is
		// reported by its connection event, not by this read.
		const known = this.projects.get(projectId)
		if (this.unconnectedProject(projectId) || known?.view.status === 'error')
			return { selected: 'namzu', locked: false, engines: [] }
		const project = this.project(projectId)
		if (!project.view.trusted) throw new ExpectedHostAnswer('Trust this folder first.')
		const session = sessionId ? this.session(sessionId) : undefined
		if (session && session.view.projectId !== projectId)
			throw new ExpectedHostAnswer('This conversation belongs to another project.')
		if (session?.needsLoad) await this.reattach(session)
		const assertCurrent = this.metadataRead(project, session)
		const view = (await project.client.request(
			'namzu/harnesses/list',
			session ? { sessionId: session.runtimeSessionId } : {},
		)) as HarnessView
		assertCurrent()
		this.recordEngineTimings(view.timings)
		if (session) {
			if (session.view.harness !== view.selected)
				this.backgroundWork.invalidate(
					session.view.id,
					view.selected === 'namzu' ? { state: 'unknown' } : { state: 'unavailable' },
				)
			session.view.harness = view.selected
			this.persistDesktop()
		}
		return view
	}
	async selectHarness(sessionId: string, engine: HarnessView['selected']): Promise<HarnessView> {
		const session = this.session(sessionId)
		if (session.view.palId)
			throw new ExpectedHostAnswer('External engines are available in normal conversations only.')
		if (!['namzu', 'codex-cli', 'claude-code'].includes(engine))
			throw new Error('Namzu doesn’t know that assistant. Choose another one.')
		if (
			session.running ||
			session.admitting ||
			session.queue.length ||
			this.changingPlugins.has(sessionId)
		)
			throw new ExpectedHostAnswer('Stop this reply before switching the assistant.')
		this.changingPlugins.add(sessionId)
		session.selectionRevision = (session.selectionRevision ?? 0) + 1
		session.selectionPending = true
		const settleSelection = this.beginSelection(session)
		try {
			if (session.needsLoad) await this.reattach(session, { engine })
			const assertCurrent = this.metadataRead(this.project(session.view.projectId), session, true)
			const previousEngine = session.view.harness
			const previousSelection = session.providerSelection
			const view = (await session.client.request('namzu/harnesses/select', {
				sessionId: session.runtimeSessionId,
				engine,
			})) as HarnessView
			assertCurrent()
			this.recordEngineTimings(view.timings)
			if (session.view.harness !== view.selected)
				this.backgroundWork.invalidate(
					sessionId,
					view.selected === 'namzu' ? { state: 'unknown' } : { state: 'unavailable' },
				)
			session.view.harness = view.selected
			session.providers = undefined
			session.providerSelection =
				previousEngine === view.selected && previousSelection?.provider === view.selected
					? previousSelection
					: undefined
			session.providerSetupFailure = undefined
			if (view.selected !== 'namzu') {
				try {
					const providers = (await session.client.request('namzu/providers/status', {
						sessionId: session.runtimeSessionId,
					})) as ProviderView
					assertCurrent()
					this.captureProviderSelection(session, providers)
					session.providers = providers
				} catch {
					assertCurrent()
					// The engine ACK remains authoritative when follow-up metadata is unavailable.
					session.providerSetupFailure =
						'Namzu couldn’t load the models for this assistant. Try again, or choose a model. Your draft is kept.'
				}
			}
			this.persistDesktop()
			this.trackBackgroundWork(sessionId)
			return view
		} finally {
			session.selectionPending = false
			settleSelection()
			this.changingPlugins.delete(sessionId)
		}
	}
	private beginSelection(session: Conversation): () => void {
		let settle = () => {}
		const settled = new Promise<void>((resolve) => {
			settle = resolve
		})
		session.selectionSettled = settled
		return () => {
			if (session.selectionSettled === settled) session.selectionSettled = undefined
			settle()
		}
	}
	/** The engine list for a conversation, once any selection in flight has settled. */
	currentHarnesses(sessionId: string): Promise<HarnessView> {
		const projectId = this.session(sessionId).view.projectId
		return this.rereadCurrent(sessionId, () => this.harnesses(projectId, sessionId))
	}
	/** Runs a metadata read until it answers for the current selection; see `readCurrent`. */
	rereadCurrent<T>(sessionId: string | undefined, read: () => Promise<T>): Promise<T> {
		return readCurrent(read, () =>
			sessionId === undefined ? undefined : this.conversations.get(sessionId)?.selectionSettled,
		)
	}
	private metadataRead(project: Project, session?: Conversation, selecting = false): () => void {
		const client = project.client
		const runtimeId = session?.runtimeSessionId
		const revision = session?.selectionRevision ?? 0
		const assertCurrent = () => {
			if (
				this.closing ||
				this.projects.get(project.view.id) !== project ||
				project.view.status !== 'ready' ||
				(session && (session.client !== client || session.runtimeSessionId !== runtimeId))
			)
				throw new ConversationHostChangedError()
			if (
				session &&
				((session.selectionRevision ?? 0) !== revision ||
					Boolean(session.selectionPending) !== selecting)
			)
				throw new SupersededConversationSettingsError()
		}
		assertCurrent()
		return assertCurrent
	}
	private captureProviderSelection(session: Conversation, providers: ProviderView): void {
		const engine = session.view.harness
		if (
			engine &&
			engine !== 'namzu' &&
			(providers.selected?.id !== engine || !providers.selected.model)
		)
			throw new Error('This assistant didn’t report which model it uses. Choose a model again.')
		if (providers.selected)
			session.providerSelection = {
				provider: providers.selected.id,
				...(providers.selected.model ? { model: providers.selected.model } : {}),
			}
		session.providerSetupFailure = undefined
		this.persistDesktop()
	}
	async openConversation(
		projectId: string,
		sessionId: string,
	): Promise<{
		messages: ChatMessage[]
		partial: boolean
		thread?: ThreadState
	}> {
		this.assertConversationAvailable(sessionId)
		const existing = this.conversations.get(sessionId)
		if (existing && existing.view.projectId !== projectId)
			throw new ExpectedHostAnswer('This conversation belongs to another project.')
		if (existing && this.projects.get(projectId)?.view.status === 'error') {
			this.attachmentPreviews.touch(sessionId)
			return {
				messages: existing.projection.messages,
				partial: existing.projection.partial ?? false,
				thread: { ...existing.projection, turnLedger: existing.turn.snapshot() },
			}
		}
		const project = this.project(projectId)
		if (!existing) {
			const assertCurrent = this.metadataRead(project)
			const searched = this.recentSearchRows.get(sessionId)
			const matched = searched?.projectId === projectId ? searched : undefined
			const listed =
				project.conversationCatalogue?.get(sessionId) ??
				(matched
					? undefined
					: (await this.listConversations(projectId)).find((row) => row.id === sessionId))
			assertCurrent()
			this.assertConversationAvailable(sessionId)
			let view = listed ?? matched
			if (!view) throw new ExpectedHostAnswer('This conversation is no longer in this project.')
			const history = (await project.client.request('namzu/conversations/history', {
				sessionId,
				...(!listed ? { archived: false } : {}),
			})) as {
				messages: ChatMessage[]
				partial: boolean
				work?: HistoryWorkSnapshot
				usage?: unknown
				conversation?: { title?: unknown; updatedAt?: unknown; harness?: unknown }
			}
			assertCurrent()
			this.assertConversationAvailable(sessionId)
			const metadata = history.conversation
			if (
				!listed &&
				typeof metadata?.title === 'string' &&
				typeof metadata.updatedAt === 'string'
			) {
				const harness =
					metadata.harness === 'codex-cli' || metadata.harness === 'claude-code'
						? metadata.harness
						: undefined
				view = {
					...view,
					title: withoutControls(metadata.title).slice(0, 4000),
					updatedAt: metadata.updatedAt,
					...(harness ? { harness } : {}),
				}
			}
			const record = this.withTurnLedger({
				view,
				runtimeSessionId: sessionId,
				hasPrompted: true,
				needsLoad: true,
				needsHistory: false,
				client: project.client,

				draft: '',
				projection: {
					...seedStoredUsage(
						restoreHistoryWork(emptyThread(), history.messages, history.work),
						history.usage,
					),
					partial: history.partial,
				},
			})
			this.conversations.set(sessionId, record)
			this.persistDesktop()
			if (!listed) this.emit({ kind: 'conversation-updated', sessionId, view })
			this.trackBackgroundWork(sessionId)
			await this.refreshUndoQuietly(record)
			return {
				...history,
				messages: record.projection.messages,
				thread: { ...record.projection, turnLedger: record.turn.snapshot() },
			}
		}
		await this.restoreConversationHistory(existing)
		this.assertConversationAvailable(sessionId)
		this.attachmentPreviews.touch(sessionId)
		this.trackBackgroundWork(sessionId)
		// An unsent tab already owns its local draft and projection. Display it
		// immediately; readiness and metadata restore the exact engine/model
		// against its replacement runtime before admitting actions.
		// Active/transient sessions are rendered from their live UI projection.
		return {
			messages: existing.projection.messages,
			partial: existing.projection.partial ?? false,
			thread: { ...existing.projection, turnLedger: existing.turn.snapshot() },
		}
	}
	/** Durable display does not require a provider context. Share the exact owned read with admission. */
	private async restoreConversationHistory(session: Conversation): Promise<void> {
		if (!session.needsHistory) return
		const project = this.project(session.view.projectId)
		const assertCurrent = this.metadataRead(project, session, Boolean(session.selectionPending))
		const client = session.client
		const runtimeId = session.runtimeSessionId
		const executionRevision = session.executionRevision ?? 0
		const selectionRevision = session.selectionRevision ?? 0
		const pending = session.historyRead
		if (
			pending?.client === client &&
			pending.runtimeId === runtimeId &&
			pending.executionRevision === executionRevision &&
			pending.selectionRevision === selectionRevision
		)
			return await pending.promise
		const promise = (async () => {
			const history = (await client.request('namzu/conversations/history', {
				sessionId: runtimeId,
			})) as {
				messages: ChatMessage[]
				partial: boolean
				work?: HistoryWorkSnapshot
				usage?: unknown
			}
			assertCurrent()
			if (
				this.conversations.get(session.view.id) !== session ||
				(session.executionRevision ?? 0) !== executionRevision ||
				session.running
			)
				throw new ExpectedHostAnswer('This conversation changed while opening. Open it again.')
			const attachmentIds = this.attachmentPreviews.forget(session.view.id)
			if (attachmentIds.length)
				this.emit({
					kind: 'attachment-previews-evicted',
					sessionId: session.view.id,
					attachmentIds,
				})
			session.projection = {
				...seedStoredUsage(
					restoreHistoryWork(session.projection, history.messages, history.work),
					history.usage,
				),
				partial: history.partial,
			}
			session.needsHistory = false
			await this.refreshUndoQuietly(session)
		})()
		const reading = {
			client,
			runtimeId,
			executionRevision,
			selectionRevision,
			promise,
		}
		session.historyRead = reading
		try {
			await promise
		} finally {
			if (session.historyRead === reading) session.historyRead = undefined
		}
	}
	/** Readiness is separate from display; actions still perform their own fresh admission. */
	async readyConversation(projectId: string, sessionId: string): Promise<void> {
		const session = this.conversations.get(sessionId)
		if (!session) throw new ExpectedHostAnswer('Open this conversation first.')
		if (session.view.projectId !== projectId)
			throw new ExpectedHostAnswer('This conversation belongs to another project.')
		const project = this.project(projectId)
		if (session.needsLoad) await this.reattach(session)
		const assertCurrent = this.metadataRead(project, session)
		if (session.running || session.admitting) return
		const client = session.client
		const runtimeId = session.runtimeSessionId
		const executionRevision = session.executionRevision ?? 0
		const selectionRevision = session.selectionRevision ?? 0
		const pending = session.readyRead
		if (
			pending?.client === client &&
			pending.runtimeId === runtimeId &&
			pending.executionRevision === executionRevision &&
			pending.selectionRevision === selectionRevision
		)
			return await pending.promise
		const promise = Promise.all([this.readTasksSnapshot(session), this.refreshRetry(session)]).then(
			() => {
				assertCurrent()
				if ((session.executionRevision ?? 0) !== executionRevision || session.running)
					throw new ExpectedHostAnswer(
						'This reply changed while it was loading. Open the conversation again.',
					)
			},
		)
		const reading = {
			client,
			runtimeId,
			executionRevision,
			selectionRevision,
			promise,
		}
		session.readyRead = reading
		try {
			await promise
		} finally {
			if (session.readyRead === reading) session.readyRead = undefined
		}
	}
	private runtimeSession(project: Project, runtimeId: string): Conversation | undefined {
		return [...this.conversations.values()].find(
			(session) =>
				session.view.projectId === project.view.id &&
				session.client === project.client &&
				session.runtimeSessionId === runtimeId,
		)
	}
	private async reattach(
		session: Conversation,
		requested?: {
			engine: HarnessView['selected']
			provider?: string
			model?: string
		},
	): Promise<void> {
		if (!session.needsLoad) return
		// One load per conversation in flight: a second caller joins the first one's promise. The
		// check comes before the folder read, which takes real time, and again after it, because the
		// load that was running when this caller arrived may have finished while it waited.
		if (session.reattaching) return await session.reattaching
		await this.assertSettingsUnchanged(this.project(session.view.projectId))
		if (!session.needsLoad) return
		if (session.reattaching) return await session.reattaching
		const project = this.project(session.view.projectId)
		if (!project.view.trusted) throw new ExpectedHostAnswer('Trust this folder first.')
		const client = session.client
		const selectionRevision = session.selectionRevision ?? 0
		const engine = requested?.engine ?? session.view.harness
		const draftChoice = session.draftSettings?.choice
		const choice =
			requested !== undefined
				? requested.model
					? {
							provider: requested.provider ?? requested.engine,
							model: requested.model,
						}
					: undefined
				: draftChoice?.provider !== undefined &&
						(draftChoice.provider === engine ||
							((!engine || engine === 'namzu') &&
								!['codex-cli', 'claude-code'].includes(draftChoice.provider)))
					? draftChoice
					: session.providerSelection
		const stillOwned = () => {
			if ((session.selectionRevision ?? 0) !== selectionRevision)
				throw new SupersededConversationSettingsError()
			if (session.client !== client || project.view.status !== 'ready')
				throw new ExpectedHostAnswer('The connection changed while reopening this conversation.')
		}
		const operation = (async () => {
			if (session.hasPrompted) {
				await this.restoreConversationHistory(session)
				stillOwned()
				try {
					await client.request('session/load', {
						sessionId: session.runtimeSessionId,
						cwd: project.view.path,
					})
				} catch (error) {
					// The engine already holds this conversation on this connection: it is open, which
					// is what the load was for.
					if (!(error instanceof Error && error.message.includes(ENGINE_ALREADY_OPEN))) throw error
				}
			} else {
				// A never-started session has no durable CLI history to load. Keep
				// its UI/draft owner and create only its replacement runtime slot.
				if (session.replacement?.client !== client) {
					const result = (await client.request('session/new', {
						cwd: project.view.path,
					})) as { sessionId: string }
					stillOwned()
					if (typeof result.sessionId !== 'string' || !result.sessionId)
						throw new Error('Namzu returned an invalid conversation identity.')
					const owner = this.runtimeSession(project, result.sessionId)
					if (owner && owner !== session)
						throw new Error('Namzu returned an identity owned by another conversation.')
					session.runtimeSessionId = result.sessionId
					this.backgroundWork.invalidate(session.view.id)
					session.replacement = { client, id: result.sessionId }
				}
				if (session.view.palId)
					await client.request('namzu/pals/conversations/claim', {
						palId: session.view.palId,
						sessionId: session.runtimeSessionId,
					})
				if (engine && engine !== 'namzu') {
					const restored = (await client.request('namzu/harnesses/select', {
						sessionId: session.runtimeSessionId,
						engine,
					})) as HarnessView
					stillOwned()
					if (restored.selected !== engine)
						throw new Error('Namzu couldn’t reopen this assistant. Your draft is kept.')
					if (choice?.provider === engine && choice.model) {
						await client.request('namzu/providers/select', {
							sessionId: session.runtimeSessionId,
							provider: choice.provider,
							model: choice.model,
						})
						stillOwned()
						session.providerSelection = {
							provider: choice.provider,
							model: choice.model,
						}
						session.providerSetupFailure = undefined
					} else if (requested) {
						// Explicit engine choice is confirmed independently of optional model metadata.
						session.providerSelection = undefined
					} else {
						throw new Error(
							session.providerSetupFailure ??
								'Choose a model for this engine again. Your draft is retained.',
						)
					}
					session.view.harness = engine
					this.backgroundWork.invalidate(session.view.id)
				} else if (requested) {
					const restored = (await client.request('namzu/harnesses/select', {
						sessionId: session.runtimeSessionId,
						engine: requested.engine,
					})) as HarnessView
					stillOwned()
					if (restored.selected !== requested.engine)
						throw new Error('Namzu couldn’t reopen this assistant. Your draft is kept.')
					session.view.harness = requested.engine
					this.backgroundWork.invalidate(session.view.id)
				}
				if (
					(!engine || engine === 'namzu') &&
					choice?.model &&
					!['codex-cli', 'claude-code'].includes(choice.provider)
				) {
					await client.request('namzu/providers/select', {
						sessionId: session.runtimeSessionId,
						provider: choice.provider,
						model: choice.model,
					})
					stillOwned()
					session.providerSelection = {
						provider: choice.provider,
						model: choice.model,
					}
				}
				// Auto the person chose before the runtime restarted. A runtime that can no longer
				// route (the routing block was removed) leaves the conversation on its model; the next
				// send asks for Auto again and says why it cannot.
				if (
					(!engine || engine === 'namzu') &&
					!session.view.palId &&
					session.draftSettings?.autoRouting === true
				) {
					try {
						await client.request('namzu/providers/select_auto', {
							sessionId: session.runtimeSessionId,
						})
					} catch {
						stillOwned()
					}
				}
			}
			stillOwned()
			session.needsLoad = false
			session.restorePending = false
			session.replacement = undefined
			session.turn.restartLoaded()
			this.persistDesktop()
		})()
		session.reattaching = operation
		try {
			await operation
		} finally {
			if (session.reattaching === operation) session.reattaching = undefined
		}
	}
	/**
	 * One automatic attempt after the host dropped. It either clears the loss (new connection,
	 * stale error gone) or leaves the notice with a Reconnect button; it never loops.
	 */
	private async reconnectAfterLoss(projectId: string): Promise<void> {
		const lost = this.projects.get(projectId)
		if (!lost || this.closing) return
		lost.view.reconnecting = true
		this.emit({ kind: 'connection', project: { ...lost.view } })
		let next: ProjectView | undefined
		try {
			next = await this.reconnect(projectId)
		} catch {
			next = undefined
		}
		const current = this.projects.get(projectId)
		if (!current || this.closing) return
		if (next?.status === 'ready') return
		// Still down: keep the conversation, stop saying "reconnecting", offer the button.
		current.view.lost = true
		current.view.reconnecting = undefined
		this.emit({ kind: 'connection', project: { ...current.view } })
	}
	/** The connection is back: the line that said it was lost no longer describes anything. */
	private clearLostErrors(projectId: string): void {
		for (const session of this.conversations.values()) {
			if (session.view.projectId !== projectId || !session.connectionLost) continue
			session.connectionLost = false
			this.state(session, undefined, undefined, true)
		}
	}
	/** The sentence for a project whose folder was moved or deleted while Namzu had it open. */
	private folderMissingMessage(path: string): string {
		return `This folder no longer exists: ${path}`
	}
	/**
	 * A folder that vanished is not an untrusted folder: say so before any trust check can. The
	 * project becomes a failed one that names the missing path; the window offers to locate it or
	 * remove the project.
	 */
	private assertFolderPresent(projectId: string): void {
		const project = this.projects.get(projectId)
		if (!project || project.view.status !== 'ready' || existsSync(project.view.path)) return
		this.markFolderMissing(project)
		throw new ExpectedHostAnswer(project.view.error)
	}
	private markFolderMissing(project: Project): void {
		project.view.missing = true
		project.view.status = 'error'
		project.view.error = this.folderMissingMessage(project.view.path)
		// Closing the host reports the failed project to every window.
		void this.closeClient(project.client)
	}
	private readonly restartingProjects = new Map<string, Promise<ProjectView>>()

	async restart(id: string): Promise<
		| { project: ProjectView }
		| {
				project: ProjectView
				replies: boolean
				permissions: boolean
				confirm: () => Promise<ProjectView>
		  }
	> {
		const pending = this.restartingProjects.get(id)
		if (pending) return { project: await pending }
		const project = this.projects.get(id)
		if (!project) throw new ExpectedHostAnswer('This project is not open.')
		if (project.view.status === 'connecting') return { project: { ...project.view } }
		const sessions = [...this.conversations.values()].filter(
			(session) => session.view.projectId === id,
		)
		const replies = sessions.some((session) => session.running || !!session.admitting)
		const permissions = sessions.some((session) => session.permissions.size > 0)
		const confirm = () => this.restartConnection(project)
		return replies || permissions
			? { project: { ...project.view }, replies, permissions, confirm }
			: { project: await confirm() }
	}

	private async restartConnection(project: Project): Promise<ProjectView> {
		const { id } = project.view
		const pending = this.restartingProjects.get(id)
		if (pending) return pending
		if (this.closing || this.removingProjects.has(id) || this.projects.get(id) !== project)
			throw new ExpectedHostAnswer('This project changed while the restart was being confirmed.')
		project.view.status = 'error'
		project.view.error = 'Restarting the project engine…'
		project.view.lost = true
		project.view.reconnecting = true
		const operation = Promise.resolve().then(async () => {
			try {
				await this.closeClient(project.client)
				if (this.removingProjects.has(id) || this.projects.get(id) !== project)
					throw new ExpectedHostAnswer('This project changed during the restart.')
				const reopened = await this.reopenProject(project)
				if (this.projects.get(id) !== project) return reopened
			} catch (error) {
				project.view.error = engineFailureText(error)
				throw error
			} finally {
				if (this.projects.get(id) === project) {
					project.view.reconnecting = undefined
					this.emit({ kind: 'connection', project: { ...project.view } })
				}
			}
			return { ...project.view }
		})
		this.restartingProjects.set(id, operation)
		try {
			return await operation
		} finally {
			this.restartingProjects.delete(id)
		}
	}

	async reconnect(id: string): Promise<ProjectView> {
		const pending = this.restartingProjects.get(id)
		if (pending) return pending
		const project = this.projects.get(id)
		if (!project) throw new Error('Unknown project.')
		if (project.view.status !== 'error') return { ...project.view }
		return this.reopenProject(project)
	}
	private async reopenProject(project: Project): Promise<ProjectView> {
		if (!project.view.palId && !existsSync(project.view.path)) {
			project.view.missing = true
			project.view.error = this.folderMissingMessage(project.view.path)
			return { ...project.view }
		}
		if (project.view.palId) return (await this.openPal(project.view.palId)).project
		return this.openProject(project.view.path)
	}
	async providers(id: string, sessionId?: string): Promise<ProviderView> {
		const session = sessionId ? this.draftSession(sessionId) : undefined
		if (session && session.view.projectId !== id)
			throw new ExpectedHostAnswer('This conversation belongs to another project.')
		const known = this.projects.get(id)
		if (this.unconnectedProject(id)) return { available: [], selected: null }
		if (known?.view.status === 'error')
			return session?.providers ?? known.providers ?? { available: [], selected: null }
		const project = this.project(id)
		if (session?.needsLoad) await this.reattach(session)
		const assertCurrent = this.metadataRead(project, session)
		const result = (await project.client.request(
			'namzu/providers/status',
			session ? { sessionId: session.runtimeSessionId } : {},
		)) as ProviderView
		assertCurrent()
		if (session) {
			this.captureProviderSelection(session, result)
			session.providers = result
		} else project.providers = result
		this.pruneModelLists(project, session, result)
		return result
	}
	/** A provider row that left the status (signed out) or changed takes its stored list along. */
	private pruneModelLists(
		project: Project,
		session: Conversation | undefined,
		status: ProviderView,
	): void {
		if (!this.modelLists || project.view.palId || !Array.isArray(status?.available)) return
		const keep = new Set<string>()
		for (const row of status.available) {
			const key = this.modelListKeyFor(project, session, row.id, status)
			if (key) keep.add(key)
		}
		this.modelLists.prune(session?.view.harness ?? 'namzu', keep)
	}
	async models(id: string, provider: string, sessionId?: string): Promise<ModelCatalogueView> {
		const project = this.project(id)
		if (typeof provider !== 'string' || !provider.trim() || provider.length > 400)
			throw new ExpectedHostAnswer('That AI service isn’t available.')
		const session = sessionId === undefined ? undefined : this.session(sessionId)
		if (session && session.view.projectId !== id)
			throw new ExpectedHostAnswer('This conversation belongs to another project.')
		// A stored list answers at once; the CLI is asked in the background, never awaited.
		const stored = this.storedModels(project, session, provider)
		if (stored) {
			if (
				(!this.modelsRevalidated.has(stored.key) ||
					this.modelsStale.has(stored.key) ||
					Date.now() - stored.entry.fetchedAt > MODEL_LIST_MAX_AGE_MS) &&
				Date.now() >= (this.modelsRetryAt.get(stored.key) ?? 0)
			)
				void this.readModels(project, session, provider, stored.key).then(
					(read) => {
						// The stored rows stay; the failure is only a diagnostics line.
						if (!read.entry) this.modelReadFailed(stored.key)
					},
					(error: unknown) => {
						if (error instanceof SupersededConversationSettingsError) return
						this.modelReadFailed(stored.key, error)
					},
				)
			return this.storedView(stored.entry, session, provider)
		}
		let read: ModelRead
		try {
			read = await this.readModels(project, session, provider)
		} catch (error) {
			// A read shared with another conversation can be superseded by that one's change;
			// this caller's own state is unchanged, so it asks once more for itself.
			if (!(error instanceof SupersededConversationSettingsError)) throw error
			read = await this.readModels(project, session, provider)
		}
		return read.entry ? this.storedView(read.entry, session, provider) : read.view
	}
	/** Spawn, initialize and model-list costs of external engine starts, as the CLI measured them. */
	private recordEngineTimings(reports: EngineTimingReport[] | undefined): void {
		if (!Array.isArray(reports)) return
		for (const report of reports.slice(0, 16))
			this.diagnostics?.record('engine_timing', {
				engineId: report?.engine,
				step: report?.operation,
				timings: report?.timings,
			})
	}
	private modelReadFailed(key: string, error?: unknown): void {
		// A source that keeps failing is tried again after a minute, not on every picker open.
		this.modelsRetryAt.set(key, Date.now() + MODEL_RETRY_AFTER_MS)
		this.diagnostics?.record('cli_request_failed', {
			operation: 'models',
			...(error === undefined ? {} : { error }),
		})
	}
	/** Resolves once no model list read is running; a test seam for the background refresh. */
	async modelReadsSettled(): Promise<void> {
		while (this.modelReads.size) await Promise.allSettled([...this.modelReads.values()])
	}
	/** The list kept for this provider, when the cached provider status can name its key. */
	private storedModels(
		project: Project,
		session: Conversation | undefined,
		provider: string,
	): { key: string; entry: StoredModelList } | undefined {
		const key = this.modelListKeyFor(project, session, provider)
		const entry = key ? this.modelLists?.get(key) : undefined
		return key && entry ? { key, entry } : undefined
	}
	private modelListKeyFor(
		project: Project,
		session: Conversation | undefined,
		provider: string,
		status = session ? session.providers : project.providers,
	): string | undefined {
		// A Pal reads its own provider set, which the key does not describe; it is always live.
		const row = project.view.palId
			? undefined
			: status?.available.find((item) => item.id === provider)
		return row
			? modelListKey({
					engine: session?.view.harness ?? 'namzu',
					id: row.id,
					label: row.label,
					...(row.identity ? { identity: row.identity } : {}),
				})
			: undefined
	}
	private storedView(
		entry: StoredModelList,
		session: Conversation | undefined,
		provider: string,
	): ModelCatalogueView {
		const models = entry.rows.models.map((model) =>
			Object.hasOwn(entry.firstSeen, model.id)
				? { ...model, firstSeen: entry.firstSeen[model.id] }
				: model,
		)
		// The selected-model warning belongs to the conversation, so it is never stored.
		const selected = session?.providers?.selected
		const engine = session?.view.harness ?? 'namzu'
		const missing =
			engine === 'namzu' &&
			entry.rows.notice === null &&
			selected?.id === provider &&
			selected.model !== undefined &&
			!models.some((model) => model.id === selected.model)
		return {
			models,
			notice: missing
				? 'The selected model is not in this catalogue. Choose a listed model or another provider.'
				: entry.rows.notice,
			fetchedAt: entry.fetchedAt,
		}
	}
	/** One CLI read per key at a time; a successful, non-empty list is stored. */
	private readModels(
		project: Project,
		session: Conversation | undefined,
		provider: string,
		knownKey?: string,
	): Promise<ModelRead> {
		const keyed = knownKey ?? this.modelListKeyFor(project, session, provider)
		const running = keyed ? this.modelReads.get(keyed) : undefined
		if (running) return running
		const operation = (async (): Promise<ModelRead> => {
			if (session?.needsLoad) await this.reattach(session)
			const assertCurrent = this.metadataRead(project, session)
			const view = (await project.client.request('namzu/providers/models', {
				provider,
				...(session ? { sessionId: session.runtimeSessionId } : {}),
			})) as ModelCatalogueView
			assertCurrent()
			this.recordEngineTimings(view?.timings)
			let key = keyed
			// A failed listing arrives as a notice with no rows. It is shown, never kept.
			if (!this.modelLists || !Array.isArray(view?.models) || !view.models.length) return { view }
			if (!key) {
				// The renderer reads provider status first, so this is the rare cold path.
				const status = (await project.client.request(
					'namzu/providers/status',
					session ? { sessionId: session.runtimeSessionId } : {},
				)) as ProviderView
				assertCurrent()
				key = this.modelListKeyFor(project, session, provider, status)
			}
			if (!key) return { view }
			// Only a usable list counts as this run's revalidation; a failed read is tried again.
			this.modelsRevalidated.add(key)
			this.modelsRetryAt.delete(key)
			this.modelsStale.delete(key)
			// The warning that the selected model is missing is per conversation; keep only
			// what describes the list itself.
			const notice = view.notice === TRUNCATED_MODEL_NOTICE ? view.notice : null
			const { changed, entry } = this.modelLists.put(key, {
				models: view.models,
				notice,
			})
			if (changed)
				this.emit({
					kind: 'model-catalogue-updated',
					engine: session?.view.harness ?? 'namzu',
					provider,
				})
			return { view, entry }
		})()
		if (keyed) {
			this.modelReads.set(keyed, operation)
			const clear = () => {
				if (this.modelReads.get(keyed) === operation) this.modelReads.delete(keyed)
			}
			operation.then(clear, clear)
		}
		return operation
	}
	/** A model the CLI refused means the stored list is out of date for the next read. */
	private markModelsStale(session: Conversation, provider: string): void {
		const project = this.projects.get(session.view.projectId)
		const key = project ? this.modelListKeyFor(project, session, provider) : undefined
		if (key) this.modelsStale.add(key)
	}
	async modelSettings(
		id: string,
		provider: string,
		model: string,
		sessionId?: string,
	): Promise<ComposerModelSettings> {
		const project = this.project(id)
		if (
			typeof provider !== 'string' ||
			!provider.trim() ||
			provider.length > 400 ||
			typeof model !== 'string' ||
			!model.trim() ||
			model.length > 400
		)
			throw new Error('Invalid model choice.')
		const session = sessionId === undefined ? undefined : this.session(sessionId)
		if (session && session.view.projectId !== id)
			throw new ExpectedHostAnswer('This conversation belongs to another project.')
		if (session?.needsLoad) await this.reattach(session)
		const assertCurrent = this.metadataRead(project, session)
		const result = (await project.client.request('namzu/providers/settings', {
			provider,
			model,
			...(session ? { sessionId: session.runtimeSessionId } : {}),
		})) as ComposerModelSettings
		assertCurrent()
		return result
	}
	async plugins(id: string, sessionId?: string): Promise<PluginInventoryView> {
		const project = this.project(id)
		if (!project.view.trusted) throw new ExpectedHostAnswer('Trust this folder first.')
		const session = sessionId === undefined ? undefined : this.session(sessionId)
		if (session && session.view.projectId !== id)
			throw new ExpectedHostAnswer('This conversation belongs to another project.')
		if (session?.needsLoad) await this.reattach(session)
		const assertCurrent = this.metadataRead(project, session)
		const result = (await project.client.request(
			'namzu/plugins/list',
			session ? { sessionId: session.runtimeSessionId } : {},
		)) as PluginInventoryView
		assertCurrent()
		return withManifestDetails(result)
	}
	async setPluginEnabled(
		sessionId: string,
		name: string,
		enabled: boolean,
	): Promise<PluginInventoryView> {
		const session = this.session(sessionId)
		if (
			session.running ||
			session.admitting ||
			// A question the host raised outside a turn (a project's tool server waiting for approval)
			// is not active work; only a request that belongs to a running turn holds a plugin change.
			[...session.permissions.values()].some((prompt) => !prompt.host) ||
			this.changingPlugins.has(sessionId)
		)
			throw new ExpectedHostAnswer('Stop this conversation’s active work before changing plugins.')
		if (
			typeof name !== 'string' ||
			!name.trim() ||
			name.length > 400 ||
			typeof enabled !== 'boolean'
		)
			throw new Error('Invalid plugin choice.')
		await this.assertSettingsUnchanged(this.project(session.view.projectId))
		this.changingPlugins.add(sessionId)
		session.selectionRevision = (session.selectionRevision ?? 0) + 1
		try {
			return withManifestDetails(
				(await session.client.request('namzu/plugins/set_enabled', {
					sessionId: session.runtimeSessionId,
					name,
					enabled,
				})) as PluginInventoryView,
			)
		} finally {
			this.changingPlugins.delete(sessionId)
		}
	}
	async selectProvider(sessionId: string, provider: string, model?: string): Promise<void> {
		const session = this.session(sessionId)
		if (
			typeof provider !== 'string' ||
			provider.length > 400 ||
			(model !== undefined && (typeof model !== 'string' || model.length > 400))
		)
			throw new Error('Invalid model choice.')
		if (session.running || session.admitting || this.changingPlugins.has(sessionId))
			throw new ExpectedHostAnswer('Stop this conversation before changing its model.')
		this.changingPlugins.add(sessionId)
		session.selectionRevision = (session.selectionRevision ?? 0) + 1
		session.selectionPending = true
		const settleSelection = this.beginSelection(session)
		try {
			if (session.needsLoad)
				await this.reattach(
					session,
					provider === session.view.harness && provider !== 'namzu'
						? {
								engine: provider,
								...(model?.trim() ? { model: model.trim() } : {}),
							}
						: session.view.harness === undefined || session.view.harness === 'namzu'
							? {
									engine: 'namzu',
									provider,
									...(model?.trim() ? { model: model.trim() } : {}),
								}
							: undefined,
				)
			const assertCurrent = this.metadataRead(this.project(session.view.projectId), session, true)
			try {
				await session.client.request('namzu/providers/select', {
					sessionId: session.runtimeSessionId,
					provider,
					...(model?.trim() ? { model: model.trim() } : {}),
				})
			} catch (error) {
				// The CLI refused this choice, so the list that offered it may be out of date.
				if (model?.trim()) this.markModelsStale(session, provider)
				throw error
			}
			assertCurrent()
			session.providerSelection = {
				provider,
				...(model?.trim() ? { model: model.trim() } : {}),
			}
			session.providerSetupFailure = undefined
			this.persistDesktop()
		} finally {
			session.selectionPending = false
			settleSelection()
			this.changingPlugins.delete(sessionId)
		}
	}
	/**
	 * Make Auto what this conversation runs on. The CLI refuses it in plain words when no `routing`
	 * block is configured; a Pal and an external engine keep their own model and are refused here.
	 */
	async selectAuto(sessionId: string): Promise<void> {
		const session = this.session(sessionId)
		if (session.running || session.admitting || this.changingPlugins.has(sessionId))
			throw new ExpectedHostAnswer('Stop this conversation before changing its model.')
		if (session.view.palId)
			throw new ExpectedHostAnswer(
				'Auto is not available in a Pal conversation. A Pal keeps its own model.',
			)
		if (session.view.harness !== undefined && session.view.harness !== 'namzu')
			throw new ExpectedHostAnswer('Auto works only with Namzu’s own assistant.')
		this.changingPlugins.add(sessionId)
		session.selectionRevision = (session.selectionRevision ?? 0) + 1
		session.selectionPending = true
		const settleSelection = this.beginSelection(session)
		try {
			if (session.needsLoad) await this.reattach(session)
			const assertCurrent = this.metadataRead(this.project(session.view.projectId), session, true)
			await session.client.request('namzu/providers/select_auto', {
				sessionId: session.runtimeSessionId,
			})
			assertCurrent()
			session.providerSetupFailure = undefined
			this.persistDesktop()
		} finally {
			session.selectionPending = false
			settleSelection()
			this.changingPlugins.delete(sessionId)
		}
	}
	private attachmentProject(ownerId: string): string {
		this.draftOwner(ownerId)
		return projectDraftOwner(ownerId)?.projectId ?? this.draftSession(ownerId).view.projectId
	}
	attachments(ownerId: string): AttachmentView[] {
		if (this.releasedWhileClosing(ownerId)) return []
		// A conversation the host has not opened yet has no draft files to list.
		if (
			typeof ownerId === 'string' &&
			!projectDraftOwner(ownerId) &&
			!this.conversations.has(ownerId)
		) {
			this.assertConversationAvailable(ownerId)
			return []
		}
		this.attachmentProject(ownerId)
		return [...this.attachmentFiles.values()]
			.filter((file) => file.ownerId === ownerId && file.draft)
			.map((file) => ({ ...file.view }))
	}
	addAttachments(ownerId: string, input: AttachmentInput[]): AttachmentView[] {
		const projectId = this.attachmentProject(ownerId)
		if (!this.project(projectId).view.trusted)
			throw new ExpectedHostAnswer('Trust this folder before attaching files.')
		if (!Array.isArray(input) || input.length > MAX_ATTACHMENT_COUNT)
			throw new ExpectedHostAnswer('Attach at most eight files.')
		const incoming = input.map(admitAttachment)
		const existing = [...this.attachmentFiles.values()].filter(
			(file) => file.ownerId === ownerId && file.draft,
		)
		validateAttachmentBatch([...existing, ...incoming])
		const retainedBytes = [...this.attachmentFiles.values()].reduce(
			(total, file) => total + (file.retained ?? file.view.size),
			0,
		)
		if (
			retainedBytes + incoming.reduce((total, file) => total + file.view.size, 0) >
			24 * 1024 * 1024
		)
			throw new ExpectedHostAnswer(
				'Attachment storage is full. Remove pending attachments before adding more.',
			)
		for (const file of incoming)
			this.attachmentFiles.set(file.view.id, { ...file, ownerId, draft: true })
		this.persistDesktop()
		return this.attachments(ownerId)
	}
	/**
	 * A reviewed screen recording as one attachment of the draft: the message block as text and its
	 * pictures in order. Memory only; the pictures reach the model only when the message is sent.
	 */
	addRecording(ownerId: string, input: unknown): AttachmentView[] {
		const projectId = this.attachmentProject(ownerId)
		if (!this.project(projectId).view.trusted)
			throw new ExpectedHostAnswer('Trust this folder before attaching a recording.')
		const incoming = admitRecording(input)
		const existing = [...this.attachmentFiles.values()].filter(
			(file) => file.ownerId === ownerId && file.draft && !file.recording,
		)
		validateAttachmentBatch([...existing, incoming])
		// A newer recording takes the place of one still waiting in the same draft.
		for (const [id, file] of this.attachmentFiles)
			if (file.recording && file.draft && file.ownerId === ownerId) this.attachmentFiles.delete(id)
		this.attachmentFiles.set(incoming.view.id, { ...incoming, ownerId, draft: true })
		return this.attachments(ownerId)
	}
	async readChosenFiles(ownerId: string, paths: string[]): Promise<AttachmentInput[]> {
		const projectId = this.attachmentProject(ownerId)
		if (!this.project(projectId).view.trusted)
			throw new ExpectedHostAnswer('Trust this folder before attaching files.')
		if (!Array.isArray(paths) || paths.length > MAX_ATTACHMENT_COUNT)
			throw new ExpectedHostAnswer('Attach at most eight files.')
		const files: AttachmentInput[] = []
		for (const path of paths) files.push(await readChosenFile(path))
		return files
	}
	removeAttachment(ownerId: string, id: string): void {
		this.attachmentProject(ownerId)
		const file = this.attachmentFiles.get(id)
		if (!file || file.ownerId !== ownerId || !file.draft)
			throw new ExpectedHostAnswer('This attachment no longer belongs to this draft.')
		this.attachmentFiles.delete(id)
		this.persistDesktop()
	}
	moveAttachments(fromOwner: string, toSessionId: string): AttachmentView[] {
		const projectId = this.attachmentProject(fromOwner)
		const target = this.draftSession(toSessionId)
		if (target.view.projectId !== projectId)
			throw new ExpectedHostAnswer('This conversation belongs to another project.')
		const files = [...this.attachmentFiles.values()].filter(
			(file) => file.ownerId === fromOwner && file.draft,
		)
		const existing = [...this.attachmentFiles.values()].filter(
			(file) => file.ownerId === toSessionId && file.draft,
		)
		validateAttachmentBatch([...new Set([...existing, ...files])])
		for (const file of files) file.ownerId = toSessionId
		this.persistDesktop()
		return this.attachments(toSessionId)
	}
	private assertPalAdmission(palId?: string, computerWork = false): void {
		if (!palId) return
		this.assertPalAvailable(palId)
		if (this.changingPals.has(palId))
			throw new ExpectedHostAnswer('Wait for this Pal’s changes to finish.')
		if (computerWork && this.operatorComputers.has(palId))
			throw new ExpectedHostAnswer('Return this Pal computer’s control before sending a message.')
		if (this.palRecords.get(palId)?.paused)
			throw new ExpectedHostAnswer('Resume this Pal before sending a message.')
	}
	private async liveInputStatus(
		session: Conversation,
		client: RuntimeClient,
		runtimeId: string,
		scopeId?: string,
	): Promise<LiveInputStatus> {
		const result = await client.request(
			'namzu/conversations/input/status',
			{ sessionId: runtimeId, ...(scopeId ? { scopeId } : {}) },
			8_000,
		)
		if (session.client !== client || session.runtimeSessionId !== runtimeId)
			throw new ExpectedHostAnswer(
				'The conversation connection changed while sending. Your draft is retained.',
			)
		const status = readLiveInputStatus(result)
		if (scopeId && status.scopeId !== scopeId)
			throw new Error('Namzu returned a different live input scope.')
		return status
	}
	private async refreshLiveInputs(session: Conversation): Promise<LiveInputStatus | undefined> {
		if (!session.turn.liveInputs.size) return
		if (session.liveInputRead) return session.liveInputRead
		const client = session.client
		const runtimeId = session.runtimeSessionId
		const revision = session.executionRevision ?? 0
		const scopeId = [...session.turn.liveInputs.values()][0]?.scopeId
		if (!scopeId) return undefined
		const read = (async () => {
			const status = await this.liveInputStatus(session, client, runtimeId, scopeId)
			if (
				this.conversations.get(session.view.id) !== session ||
				session.executionRevision !== revision
			)
				return undefined
			for (const receipt of session.turn.liveInputs.values()) {
				if (receipt.scopeId !== scopeId || receipt.status === 'delivered') continue
				const observed = status.inputs.find((item) => item.id === receipt.id)?.status
				if (!observed) continue
				if (receipt.unknown) {
					session.turn.confirmReceipt(receipt, 'pending')
					this.emit({
						kind: 'live-input',
						sessionId: session.view.id,
						inputId: receipt.id,
						prompt: receipt.prompt,
						status: 'pending',
					})
				}
				if (observed !== 'delivered') continue
				session.turn.confirmReceipt(receipt, 'delivered')
				if (session.draft === receipt.prompt && session.draftRevision === receipt.draftRevision) {
					session.draft = ''
					this.persistDesktop()
				}
				this.emit({
					kind: 'live-input',
					sessionId: session.view.id,
					inputId: receipt.id,
					prompt: receipt.prompt,
					status: 'delivered',
				})
			}
			return status
		})()
		session.liveInputRead = read
		try {
			return await read
		} finally {
			if (session.liveInputRead === read) session.liveInputRead = undefined
		}
	}
	async sendCurrent(
		sessionId: string,
		prompt: string,
		options?: DesktopSendOptions,
		/** The id the message already has as a waiting row, so it keeps its place on screen once taken in. */
		fixedInputId?: string,
	): Promise<'accepted' | 'queued'> {
		const session = this.session(sessionId)
		this.assertFolderPresent(session.view.projectId)
		if (session.admitting)
			throw new ExpectedHostAnswer('Wait for this conversation’s admission to finish.')
		if (this.changingPlugins.has(sessionId))
			throw new ExpectedHostAnswer('Wait for this conversation’s settings change to finish.')
		if (
			options !== undefined &&
			(!options || typeof options !== 'object' || Array.isArray(options))
		)
			throw new Error('Invalid message options.')
		if (
			options?.effort !== undefined &&
			(typeof options.effort !== 'string' ||
				!['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(
					options.effort,
				))
		)
			throw new Error('Invalid reasoning effort.')
		if (options?.permissionMode !== undefined && !isReviewModeId(options.permissionMode))
			throw new Error('Invalid permission mode.')
		if (options?.speed !== undefined && options.speed !== 'fast' && options.speed !== 'ultrafast')
			throw new Error('Invalid speed choice.')
		if (options?.hypermode !== undefined && typeof options.hypermode !== 'boolean')
			throw new Error('Invalid hypermode choice.')
		if (
			options?.attachmentIds !== undefined &&
			(!Array.isArray(options.attachmentIds) ||
				options.attachmentIds.length > MAX_ATTACHMENT_COUNT ||
				new Set(options.attachmentIds).size !== options.attachmentIds.length)
		)
			throw new Error('Invalid attachments.')
		if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 50_000)
			throw new ExpectedHostAnswer('Enter a message under 50,000 characters.')
		if (!session.running) await this.assertSettingsUnchanged(this.project(session.view.projectId))
		if (
			!session.running ||
			!!session.projection.stopReason ||
			session.view.palId ||
			(session.view.harness && session.view.harness !== 'namzu') ||
			options?.attachmentIds?.length ||
			!session.client.supportsLiveInput()
		) {
			// A waiting message the caller still owns stays where it is; only a fresh one is queued here.
			if (fixedInputId === undefined) await this.send(sessionId, prompt, options)
			return 'queued'
		}
		const client = session.client
		const runtimeId = session.runtimeSessionId
		const revision = session.executionRevision ?? 0
		const draftRevision = session.draftRevision ?? 0
		const assertCurrent = () => {
			const project = this.project(session.view.projectId)
			if (
				this.closing ||
				this.conversations.get(sessionId) !== session ||
				!session.running ||
				!!session.projection.stopReason ||
				session.client !== client ||
				session.runtimeSessionId !== runtimeId ||
				session.executionRevision !== revision ||
				project.client !== client ||
				project.view.status !== 'ready' ||
				!project.view.trusted ||
				session.view.palId ||
				(session.view.harness && session.view.harness !== 'namzu')
			)
				throw new ExpectedHostAnswer('The running conversation changed. Your draft is retained.')
		}
		const operation = (async (): Promise<'accepted' | 'queued'> => {
			assertCurrent()
			const waiting = session.queue.filter((item) => item.id !== fixedInputId)
			if (waiting.length + session.turn.liveInputs.size >= 20)
				throw new ExpectedHostAnswer('The message queue is full.')
			const predecessors = [
				...waiting.map((item) => item.id),
				...[...session.turn.liveInputs.values()].map((item) => item.id),
			]
			const status = await this.liveInputStatus(session, client, runtimeId)
			assertCurrent()
			if (!status.available || !status.scopeId) {
				if (fixedInputId === undefined) await this.send(sessionId, prompt, options)
				return 'queued'
			}
			const scopeId = status.scopeId
			const inputId = session.turn.steerId(
				{ client, runtimeId, executionRevision: revision, scopeId, draftRevision, prompt },
				() => fixedInputId ?? randomUUID(),
			)
			const receipt: LiveInputReceipt = session.turn.liveInputs.get(inputId) ?? {
				id: inputId,
				createdAt: Date.now(),
				prompt,
				scopeId,
				status: 'pending',
				unknown: true,
				predecessors,
				draftRevision,
				...(options ? { options: resolveComposerSendOptions(options) } : {}),
			}
			session.turn.admitSteer(receipt, fixedInputId)
			if (fixedInputId !== undefined) this.state(session)
			// Anchor the authored input before dispatch. A provider update can overtake
			// its ACK or the later delivery-status read.
			this.emit({
				kind: 'live-input',
				sessionId,
				inputId,
				prompt,
				status: 'unknown',
			})
			let acceptedStatus = status.inputs.find((item) => item.id === inputId)?.status
			try {
				if (!acceptedStatus) {
					const reply = (await client.request(
						'namzu/conversations/input',
						{ sessionId: runtimeId, scopeId, inputId, prompt },
						8_000,
					)) as Record<string, unknown>
					if (reply?.accepted !== true || reply.scopeId !== scopeId || reply.inputId !== inputId)
						throw new Error('Namzu did not confirm this live message.')
					acceptedStatus = 'pending'
				}
			} catch (error) {
				// The exact attempt exists before dispatch. A lost ACK plus a failed
				// status read must remain visible to settlement as an unknown delivery.
				try {
					const known = await this.liveInputStatus(session, client, runtimeId, scopeId)
					acceptedStatus = known.inputs.find((item) => item.id === inputId)?.status
				} catch {
					this.emit({
						kind: 'live-input',
						sessionId,
						inputId,
						prompt,
						status: 'unknown',
					})
					throw error
				}
				if (!acceptedStatus) {
					session.turn.removeReceipt(inputId)
					session.turn.clearSteerAttempt()
					this.emit({
						kind: 'live-input',
						sessionId,
						inputId,
						prompt,
						status: 'queued',
					})
					throw error
				}
			}
			if (
				this.conversations.get(sessionId) !== session ||
				session.client !== client ||
				session.runtimeSessionId !== runtimeId ||
				session.executionRevision !== revision
			)
				throw new ExpectedHostAnswer(
					'The conversation changed after live input admission. Its delivery is being reconciled.',
				)
			session.turn.confirmReceipt(receipt, acceptedStatus ?? 'pending')
			session.turn.clearSteerAttempt()
			if (session.draft === prompt && session.draftRevision === draftRevision) {
				session.draft = ''
				this.persistDesktop()
			}
			this.emit({
				kind: 'live-input',
				sessionId,
				inputId,
				prompt,
				status: 'pending',
			})
			if (receipt.status === 'delivered') {
				this.emit({
					kind: 'live-input',
					sessionId,
					inputId,
					prompt,
					status: 'delivered',
				})
			} else {
				session.liveInputReadOnNextUpdate = true
				// Read again at a model or tool boundary, then at settlement.
			}
			return 'accepted'
		})()
		if (!session.liveInputCalls) session.liveInputCalls = new Set()
		const calls = session.liveInputCalls
		calls.add(operation)
		try {
			return await operation
		} finally {
			calls.delete(operation)
		}
	}
	send(sessionId: string, prompt: string, options?: DesktopSendOptions): void | Promise<void> {
		const session = this.session(sessionId)
		this.assertFolderPresent(session.view.projectId)
		if (session.admitting)
			throw new ExpectedHostAnswer('Wait for this conversation’s admission to finish.')
		this.assertPalAdmission(session.view.palId)
		if (this.changingPlugins.has(sessionId))
			throw new ExpectedHostAnswer('Wait for this conversation’s settings change to finish.')
		if (
			options !== undefined &&
			(!options || typeof options !== 'object' || Array.isArray(options))
		)
			throw new Error('Invalid message options.')
		const ids = options?.attachmentIds ?? []
		if (session.view.harness && session.view.harness !== 'namzu') {
			if (ids.length)
				throw new ExpectedHostAnswer(
					'This assistant can’t take attachments yet. Your draft is kept.',
				)
			const supportedReviewModes =
				session.view.harness === 'codex-cli'
					? ['prompt', 'plan', 'accept-edits', 'auto', 'bypass', 'strict']
					: ['prompt', 'plan']
			if (options?.permissionMode && !supportedReviewModes.includes(options.permissionMode))
				throw new ExpectedHostAnswer(
					session.view.harness === 'claude-code'
						? 'This assistant only supports Ask first and Plan only. Pick one of those.'
						: 'This assistant doesn’t support that approval choice. Pick another one.',
				)
		}
		if (
			!Array.isArray(ids) ||
			ids.length > MAX_ATTACHMENT_COUNT ||
			new Set(ids).size !== ids.length
		)
			throw new Error('Invalid attachments.')
		const files = ids.map((id) => {
			const file = this.attachmentFiles.get(id)
			if (
				!file ||
				!file.draft ||
				(file.ownerId !== sessionId && file.ownerId !== `project:${session.view.projectId}`)
			)
				throw new ExpectedHostAnswer('This attachment belongs to another draft.')
			return file
		})
		validateAttachmentBatch(files)
		if (
			files.some((file) => file.image || file.images?.length) &&
			!session.client.supportsPromptAttachments()
		)
			throw new ExpectedHostAnswer('Update Namzu to a version that can receive image attachments.')
		if (
			options?.effort !== undefined &&
			(typeof options.effort !== 'string' ||
				!['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(
					options.effort,
				))
		)
			throw new Error('Invalid reasoning effort.')
		if (options?.permissionMode !== undefined && !isReviewModeId(options.permissionMode))
			throw new Error('Invalid permission mode.')
		if (options?.speed !== undefined && options.speed !== 'fast' && options.speed !== 'ultrafast')
			throw new Error('Invalid speed choice.')
		if (options?.hypermode !== undefined && typeof options.hypermode !== 'boolean')
			throw new Error('Invalid hypermode choice.')
		if (
			(options?.effort !== undefined ||
				options?.speed !== undefined ||
				options?.hypermode !== undefined ||
				(options?.permissionMode !== undefined && options.permissionMode !== 'prompt')) &&
			!session.client.supportsPromptOptions()
		)
			throw new ExpectedHostAnswer('Update Namzu to a version that can apply message settings.')
		if (typeof prompt !== 'string' || (!prompt.trim() && !files.length) || prompt.length > 50_000)
			throw new ExpectedHostAnswer('Enter a message under 50,000 characters.')
		const pasted = readPastedRanges(options?.pasted, prompt)
		const captured: PendingMessage = {
			id: randomUUID(),
			createdAt: Date.now(),
			prompt,
			files,
			draftRevision: session.draftRevision ?? 0,
			...(pasted.length ? { pasted } : {}),
			...(options || session.view.palId
				? {
						options: resolveComposerSendOptions(options, session.view.palId),
					}
				: {}),
		}
		if (session.running) {
			if (session.queue.length >= 20) throw new ExpectedHostAnswer('The message queue is full.')
			for (const file of files) {
				file.draft = false
				file.ownerId = sessionId
			}
			// A newer admitted queue item owns the empty composer. An earlier
			// preflight failure must not put its prompt back over that ownership.
			session.draftRevision = (session.draftRevision ?? 0) + 1
			captured.draftRevision = session.draftRevision
			session.turn.enqueue(captured)
			if (session.draft === prompt) session.draft = ''
			this.state(session)
			return
		}
		if (session.client.supportsTurnRetry()) {
			const admission = Symbol('prompt admission')
			const selectionRevision = session.selectionRevision ?? 0
			session.turn.holdAdmission(admission)
			return (async () => {
				await this.reattach(session)
				const assertCurrent = this.metadataRead(this.project(session.view.projectId), session)
				const status = await this.refreshRetry(session)
				assertCurrent()
				if (
					session.admitting !== admission ||
					(session.selectionRevision ?? 0) !== selectionRevision ||
					this.changingPlugins.has(sessionId)
				)
					throw new ExpectedHostAnswer(
						'This conversation’s settings changed during admission. Your draft is retained.',
					)
				if (status.closable && session.client.supportsAbandonPaused()) {
					// The person chose to go on, usually on another model. A reply that stopped on a provider
					// failure is closed first, durably and with its unknown usage kept, then this message runs
					// on the model selected now. A turn waiting for an approval never reaches this branch.
					this.assertPalAdmission(session.view.palId)
					await session.client.request('namzu/sessions/abandon-paused', {
						sessionId: session.runtimeSessionId,
						// The failed message stays in the transcript and in what the provider is shown.
						withdrawMessages: false,
					})
					// The turn is closed durably now, so the window must hear it even when this send is stale.
					this.emit({ kind: 'turn-closed', sessionId })
					if (
						session.admitting !== admission ||
						(session.selectionRevision ?? 0) !== selectionRevision ||
						this.changingPlugins.has(sessionId)
					)
						throw new ExpectedHostAnswer(
							'This conversation’s settings changed during admission. Your draft is retained.',
						)
				} else if (status.retry || status.notice || session.projection.reason === 'paused')
					throw new ExpectedHostAnswer(
						status.notice ??
							'This conversation has a paused reply. Try it again before you send a new message. Your draft is kept.',
					)
				this.assertPalAdmission(session.view.palId)
				this.admitMessage(session, captured)
			})().finally(() => {
				session.turn.releaseAdmission(admission)
			})
		}
		if (session.projection.reason === 'paused')
			throw new ExpectedHostAnswer(
				'This reply is paused. Your draft is kept. Update Namzu to try it again.',
			)
		this.admitMessage(session, captured)
	}
	private admitMessage(session: Conversation, captured: PendingMessage): void {
		const { prompt, files } = captured
		for (const file of files) {
			file.draft = false
			file.ownerId = session.view.id
		}
		if (session.draft === prompt) session.draft = ''
		this.startRun(session, captured)
	}
	private async refreshRetry(session: Conversation): Promise<DesktopRetryStatus> {
		const client = session.client
		const runtimeId = session.runtimeSessionId
		const executionRevision = session.executionRevision ?? 0
		const selectionRevision = session.selectionRevision ?? 0
		const result = client.supportsTurnRetry()
			? await client.request('namzu/sessions/retry-status', {
					sessionId: runtimeId,
				})
			: {}
		if (
			this.closing ||
			this.conversations.get(session.view.id) !== session ||
			this.projects.get(session.view.projectId)?.client !== client ||
			this.projects.get(session.view.projectId)?.view.status !== 'ready' ||
			session.client !== client ||
			session.runtimeSessionId !== runtimeId
		)
			throw new Error(
				'Namzu couldn’t check whether this reply can be tried again. Try again in a moment.',
			)
		if (!result || typeof result !== 'object' || Array.isArray(result))
			throw new Error(
				'Namzu couldn’t check whether this reply can be tried again. Try again in a moment.',
			)
		const { retry, notice, unknownUsage, closable, handoff } = result as DesktopRetryStatus
		if (
			(retry !== undefined &&
				(!retry ||
					typeof retry !== 'object' ||
					typeof retry.turnId !== 'string' ||
					!retry.turnId ||
					retry.turnId.length > 200 ||
					typeof retry.checkpointId !== 'string' ||
					!retry.checkpointId ||
					retry.checkpointId.length > 200 ||
					(retry.original !== undefined &&
						(!retry.original ||
							typeof retry.original !== 'object' ||
							typeof retry.original.provider !== 'string' ||
							typeof retry.original.model !== 'string' ||
							retry.original.provider.length > 200 ||
							retry.original.model.length > 400)))) ||
			(handoff !== undefined && !validHandoff(handoff)) ||
			(closable !== undefined && closable !== true) ||
			(notice !== undefined && (typeof notice !== 'string' || notice.length > 2_000)) ||
			(unknownUsage !== undefined &&
				(!Number.isSafeInteger(unknownUsage) || unknownUsage < 1 || unknownUsage > 100_000))
		)
			throw new Error(
				'Namzu couldn’t check whether this reply can be tried again. Try again in a moment.',
			)
		if ((session.executionRevision ?? 0) !== executionRevision || session.running)
			throw new ExpectedHostAnswer(
				'This reply changed while Namzu checked it. Open the conversation again.',
			)
		if (
			(session.selectionRevision ?? 0) !== selectionRevision ||
			session.selectionPending ||
			this.changingPlugins.has(session.view.id)
		)
			throw new ExpectedHostAnswer(
				'This conversation’s settings changed while Namzu checked it. Open the conversation again.',
			)
		if (
			JSON.stringify(session.projection.retry) !== JSON.stringify(retry) ||
			JSON.stringify(session.projection.handoff) !== JSON.stringify(handoff) ||
			session.projection.retryNotice !== notice ||
			session.projection.retryClosable !== closable ||
			session.projection.retryUnknownUsage !== unknownUsage
		)
			this.emit({
				kind: 'retry-status',
				sessionId: session.view.id,
				retry,
				...(handoff ? { handoff } : {}),
				notice,
				...(closable ? { closable } : {}),
				...(unknownUsage ? { unknownUsage } : {}),
			})
		return {
			...(retry ? { retry } : {}),
			...(handoff ? { handoff } : {}),
			...(notice ? { notice } : {}),
			...(closable ? { closable } : {}),
			...(unknownUsage ? { unknownUsage } : {}),
		}
	}
	private async readTasksSnapshot(session: Conversation, force = false): Promise<void> {
		const client = session.client
		if (
			this.closing ||
			this.projects.get(session.view.projectId)?.view.status !== 'ready' ||
			!client.supportsTasks() ||
			(session.view.harness && session.view.harness !== 'namzu')
		)
			return
		if (session.taskRead) {
			const current = await session.taskRead
			if (force || !current) await this.readTasksSnapshot(session, force)
			return
		}
		if (!force && session.tasksClient === client) return
		if (!session.hasPrompted) {
			session.tasksClient = client
			return
		}
		const runtimeId = session.runtimeSessionId
		const taskRevision = session.taskRevision ?? 0
		const executionRevision = session.executionRevision ?? 0
		const current = () =>
			!this.closing &&
			this.conversations.get(session.view.id) === session &&
			session.client === client &&
			session.runtimeSessionId === runtimeId &&
			this.projects.get(session.view.projectId)?.client === client &&
			this.projects.get(session.view.projectId)?.view.status === 'ready' &&
			(session.taskRevision ?? 0) === taskRevision &&
			(session.executionRevision ?? 0) === executionRevision
		const operation = (async () => {
			try {
				const result = await client.request('namzu/tasks/list', {
					sessionId: runtimeId,
				})
				if (!current()) return false
				const tasks = readTasks(result)
				if (!tasks) throw new Error('Invalid task list.')
				session.tasksClient = client
				this.emit({ kind: 'tasks', sessionId: session.view.id, tasks })
				return true
			} catch (error) {
				if (current()) {
					try {
						this.diagnostics?.record('cli_notice', {
							operation: 'namzu/tasks/list',
							error,
						})
					} catch {
						/* Diagnostics cannot break task readout or prompt settlement. */
					}
					this.emit({
						kind: 'tasks',
						sessionId: session.view.id,
						notice: 'Task list unavailable. Retained task states may be out of date.',
					})
				}
				return current()
			}
		})()
		session.taskRead = operation
		try {
			await operation
		} finally {
			if (session.taskRead === operation) session.taskRead = undefined
		}
	}
	async retryLastTurn(sessionId: string): Promise<void> {
		const session = this.session(sessionId)
		if (session.running || session.admitting || this.changingPlugins.has(sessionId))
			throw new ExpectedHostAnswer('Wait for this conversation’s active work to finish.')
		if (!session.hasPrompted)
			throw new ExpectedHostAnswer('Send your saved draft from the message box.')
		if (
			session.projection.stopReason !== 'error' ||
			session.projection.retry ||
			session.projection.retryNotice
		)
			throw new ExpectedHostAnswer('This reply is no longer available to try again.')
		this.assertPalAdmission(session.view.palId)
		const admission = Symbol('failed reply retry admission')
		session.turn.holdAdmission(admission)
		try {
			await this.reattach(session)
			if (!session.client.supportsRetryLastTurn())
				throw new ExpectedHostAnswer('Update Namzu to try this saved message again.')
			if (this.conversations.get(sessionId) !== session || session.admitting !== admission)
				throw new ExpectedHostAnswer('This conversation is no longer available.')
			this.startRun(session, {
				createdAt: Date.now(),
				id: randomUUID(),
				prompt: '',
				files: [],
				repeatFailed: true,
				draftRevision: session.draftRevision ?? 0,
				options: this.draftSettings(sessionId).options,
			})
		} finally {
			session.turn.releaseAdmission(admission)
		}
	}
	async retryTurn(
		sessionId: string,
		turnId: string,
		checkpointId: string,
		options?: Omit<DesktopSendOptions, 'attachmentIds'>,
	): Promise<void> {
		const session = this.session(sessionId)
		if (session.running || session.admitting || this.changingPlugins.has(sessionId))
			throw new ExpectedHostAnswer('Wait for this conversation’s active work to finish.')
		if (!session.client.supportsTurnRetry())
			throw new ExpectedHostAnswer('Update Namzu to retry paused turns.')
		this.assertPalAdmission(session.view.palId, true)
		if (
			options !== undefined &&
			(!options ||
				typeof options !== 'object' ||
				Array.isArray(options) ||
				Object.keys(options).some((key) => key !== 'effort' && key !== 'permissionMode') ||
				(options.effort !== undefined &&
					!['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(
						options.effort,
					)) ||
				(options.permissionMode !== undefined && !isReviewModeId(options.permissionMode)))
		)
			throw new Error('Invalid retry settings.')
		const admission = Symbol('retry admission')
		const selectionRevision = session.selectionRevision ?? 0
		session.turn.holdAdmission(admission)
		try {
			await this.reattach(session)
			const assertCurrent = this.metadataRead(this.project(session.view.projectId), session)
			const status = await this.refreshRetry(session)
			assertCurrent()
			if (
				session.admitting !== admission ||
				(session.selectionRevision ?? 0) !== selectionRevision ||
				this.changingPlugins.has(sessionId)
			)
				throw new ExpectedHostAnswer('This conversation’s settings changed during retry admission.')
			// A turn a tool paused for the person continues from the same checkpoint as a repeat does.
			const resumable = status.retry ?? status.handoff
			if (resumable?.turnId !== turnId || resumable.checkpointId !== checkpointId)
				throw new ExpectedHostAnswer(
					status.notice ??
						'This checkpoint is no longer available for retry. Open the conversation again.',
				)
			this.assertPalAdmission(session.view.palId, true)
			session.turn.submit()
			session.executionRevision = (session.executionRevision ?? 0) + 1
			const running = this.runRetry(session, turnId, checkpointId, options)
			session.runSettled = running
			const clear = () => {
				if (session.runSettled === running) session.runSettled = undefined
			}
			void running.then(clear, clear)
		} finally {
			session.turn.releaseAdmission(admission)
		}
	}
	/** Undo state is the CLI's to say. A failed or stale read leaves what the card already shows. */
	private async refreshUndo(session: Conversation, turnIds?: string[]): Promise<void> {
		const client = session.client
		const runtimeId = session.runtimeSessionId
		if (!client.supportsTurnUndo() || !session.hasPrompted) return
		if (turnIds?.length === 0) return
		const result = await client.request('namzu/turns/undo-status', {
			sessionId: runtimeId,
			...(turnIds ? { turnIds } : {}),
		})
		if (
			this.closing ||
			this.conversations.get(session.view.id) !== session ||
			session.client !== client ||
			session.runtimeSessionId !== runtimeId
		)
			return
		const turns = readUndoStatus(result)
		if (!turns) throw new Error('Namzu returned an invalid undo status.')
		this.emit({ kind: 'undo-status', sessionId: session.view.id, turns })
	}
	/** An undo read that failed is asked once more when its project reconnects, never on a timer. */
	private readonly undoRetries = new ReconnectRetries()
	private async refreshUndoQuietly(session: Conversation): Promise<void> {
		const key = session.view.id
		const projectId = session.view.projectId
		try {
			await this.refreshUndo(session)
			this.undoRetries.succeeded(projectId, key)
		} catch (error) {
			// A conversation that closed while the read was in flight is not asked for again.
			if (this.conversations.get(key) === session)
				this.undoRetries.failed(projectId, key, () => {
					const current = this.conversations.get(key)
					if (current && !this.closing) void this.refreshUndoQuietly(current)
				})
			try {
				this.diagnostics?.record('cli_notice', {
					operation: 'namzu/turns/undo-status',
					error,
				})
			} catch {
				/* Diagnostics cannot break opening a conversation. */
			}
		}
	}
	async undoStatus(sessionId: string, turnIds?: string[]): Promise<void> {
		const session = this.session(sessionId)
		if (
			turnIds !== undefined &&
			(!Array.isArray(turnIds) ||
				turnIds.length > 500 ||
				turnIds.some((id) => typeof id !== 'string' || !id || id.length > 200))
		)
			throw new Error('Invalid turns.')
		await this.refreshUndo(session, turnIds)
	}
	async readToolImage(sessionId: string, toolCallId: string, index: number): Promise<string> {
		const session = this.session(sessionId)
		const { client, runtimeSessionId } = session
		if (!client.toolImage) throw new ExpectedHostAnswer('Tool images are unavailable.')
		const image = (await client.request('namzu/tools/image', {
			sessionId: runtimeSessionId,
			toolCallId,
			index,
		})) as { mediaType?: unknown; data?: unknown } | null
		if (
			this.session(sessionId) !== session ||
			session.client !== client ||
			session.runtimeSessionId !== runtimeSessionId
		)
			throw new ExpectedHostAnswer('The connection changed while opening the image.')
		if (
			!image ||
			typeof image.mediaType !== 'string' ||
			!/^image\/(?:png|jpeg|webp|gif)$/.test(image.mediaType) ||
			typeof image.data !== 'string' ||
			image.data.length > Math.ceil((2 * 1024 * 1024) / 3) * 4 ||
			!/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
		)
			throw new ExpectedHostAnswer('This tool image is unavailable.')
		return `data:${image.mediaType};base64,${image.data}`
	}
	toolOutputSupported(sessionId: string): boolean {
		return this.session(sessionId).client.toolOutput
	}
	async toolOutput(
		sessionId: string,
		turnId: string,
		toolCallId: string,
		byteOffset?: number,
	): Promise<SavedToolOutput> {
		const session = this.session(sessionId)
		const client = session.client
		const runtimeId = session.runtimeSessionId
		if (!client.toolOutput) throw new ExpectedHostAnswer('Saved output is unavailable.')
		const page = (await client.request('namzu/tools/output', {
			sessionId: runtimeId,
			turnId,
			toolCallId,
			...(byteOffset === undefined ? {} : { byteOffset }),
		})) as Partial<SavedToolOutput> | null
		if (
			this.session(sessionId) !== session ||
			session.client !== client ||
			session.runtimeSessionId !== runtimeId
		)
			throw new ExpectedHostAnswer('The connection changed while opening saved output.')
		if (
			!page ||
			typeof page.text !== 'string' ||
			Buffer.byteLength(page.text) > 64 * 1024 ||
			typeof page.totalBytes !== 'number' ||
			!Number.isSafeInteger(page.totalBytes) ||
			page.totalBytes < 0 ||
			(page.nextByteOffset !== null &&
				(typeof page.nextByteOffset !== 'number' ||
					!Number.isSafeInteger(page.nextByteOffset) ||
					page.nextByteOffset <= (byteOffset ?? 0) ||
					page.nextByteOffset > page.totalBytes)) ||
			(page.completeness !== 'full' &&
				page.completeness !== 'partial' &&
				page.completeness !== 'expired')
		)
			throw new Error('Namzu returned an invalid saved output page.')
		return {
			text: page.text,
			totalBytes: page.totalBytes,
			nextByteOffset: page.nextByteOffset,
			completeness: page.completeness,
		}
	}
	turnRestoreSupport(sessionId: string): { redo: boolean; rewind: boolean } {
		const { client } = this.session(sessionId)
		return { redo: client.turnRedo, rewind: client.turnRewind }
	}

	async rewindCode(sessionId: string, before: ForkPrompt) {
		const session = this.namzuConversation(sessionId, 'be rewound')
		this.assertForkIdle(session)
		const client = session.client
		if (!client.turnRewind) throw new ExpectedHostAnswer('Update Namzu to rewind to a prompt.')
		const { userOrdinal, expectedText } = await this.forkPrompt(session, client, before)
		this.assertForkIdle(session)
		const admission = Symbol('rewind admission')
		session.turn.holdAdmission(admission)
		try {
			const result = (await client.request('namzu/turns/rewind', {
				sessionId: session.runtimeSessionId,
				userOrdinal,
				expectedText,
			})) as { changed: number; kept: number; uncovered: boolean }
			if (
				!Number.isSafeInteger(result?.changed) ||
				result.changed < 0 ||
				!Number.isSafeInteger(result.kept) ||
				result.kept < 0 ||
				typeof result.uncovered !== 'boolean'
			)
				throw new Error('Namzu returned an invalid rewind result.')
			return result
		} finally {
			try {
				await this.refreshUndoQuietly(session)
			} finally {
				session.turn.releaseAdmission(admission)
			}
		}
	}

	async undoPreview(
		sessionId: string,
		turnId: string,
		options?: { alsoUndoLater?: boolean; redo?: boolean },
	): Promise<DesktopUndoPreview> {
		const session = this.session(sessionId)
		if (options?.redo === true ? !session.client.turnRedo : !session.client.supportsTurnUndo())
			throw new ExpectedHostAnswer('Update Namzu to undo a reply.')
		if (typeof turnId !== 'string' || !turnId || turnId.length > 200)
			throw new Error('Invalid turn.')
		if (
			options !== undefined &&
			(!options ||
				typeof options !== 'object' ||
				Array.isArray(options) ||
				Object.keys(options).some((key) => key !== 'alsoUndoLater' && key !== 'redo') ||
				(options.redo !== undefined && typeof options.redo !== 'boolean') ||
				(options.alsoUndoLater !== undefined && typeof options.alsoUndoLater !== 'boolean'))
		)
			throw new Error('Invalid undo options.')
		const client = session.client
		const runtimeId = session.runtimeSessionId
		const result = await client.request(
			options?.redo ? 'namzu/turns/redo-preview' : 'namzu/turns/undo-preview',
			{
				sessionId: runtimeId,
				turnId,
				...(!options?.redo && options?.alsoUndoLater ? { alsoUndoLater: true } : {}),
			},
		)
		if (
			this.closing ||
			this.conversations.get(sessionId) !== session ||
			session.client !== client ||
			session.runtimeSessionId !== runtimeId
		)
			throw new ExpectedHostAnswer('The connection changed while planning the undo. Try again.')
		const preview = readUndoPreview(result)
		if (!preview) throw new Error('Namzu returned an invalid undo plan.')
		return preview
	}
	/**
	 * Holds the prompt queue the way a retry does: nothing is admitted while the files are being
	 * written, and nothing starts under it. The CLI refuses again on its own side.
	 */
	async undoTurn(
		sessionId: string,
		turnId: string,
		planToken: string,
		options?: DesktopUndoOptions,
	): Promise<DesktopUndoResult> {
		const session = this.session(sessionId)
		if (session.running || session.admitting || this.changingPlugins.has(sessionId))
			throw new ExpectedHostAnswer('Wait for this conversation’s active work to finish.')
		if (options?.redo === true ? !session.client.turnRedo : !session.client.supportsTurnUndo())
			throw new ExpectedHostAnswer('Update Namzu to undo a reply.')
		this.assertPalAdmission(session.view.palId, true)
		if (
			typeof turnId !== 'string' ||
			!turnId ||
			turnId.length > 200 ||
			typeof planToken !== 'string' ||
			!planToken ||
			planToken.length > 200
		)
			throw new Error('Invalid undo request.')
		if (
			options !== undefined &&
			(!options ||
				typeof options !== 'object' ||
				Array.isArray(options) ||
				Object.keys(options).some(
					(key) => key !== 'resolutions' && key !== 'alsoUndoLater' && key !== 'redo',
				) ||
				(options.redo !== undefined && typeof options.redo !== 'boolean') ||
				(options.alsoUndoLater !== undefined && typeof options.alsoUndoLater !== 'boolean') ||
				(options.resolutions !== undefined &&
					(!options.resolutions ||
						typeof options.resolutions !== 'object' ||
						Array.isArray(options.resolutions) ||
						Object.entries(options.resolutions).some(
							([path, choice]) => !path || (choice !== 'skip' && choice !== 'keep_copy'),
						))))
		)
			throw new Error('Invalid undo options.')
		const admission = Symbol('undo admission')
		const selectionRevision = session.selectionRevision ?? 0
		session.turn.holdAdmission(admission)
		try {
			const client = session.client
			const runtimeId = session.runtimeSessionId
			const assertCurrent = this.metadataRead(this.project(session.view.projectId), session)
			if (
				session.admitting !== admission ||
				(session.selectionRevision ?? 0) !== selectionRevision ||
				this.changingPlugins.has(sessionId)
			)
				throw new ExpectedHostAnswer('This conversation’s settings changed during undo admission.')
			const resolutions = options?.resolutions
				? Object.fromEntries(Object.entries(options.resolutions))
				: undefined
			let result: unknown
			try {
				result = await client.request(options?.redo ? 'namzu/turns/redo' : 'namzu/turns/undo', {
					sessionId: runtimeId,
					turnId,
					planToken,
					...(!options?.redo && resolutions ? { resolutions } : {}),
					...(!options?.redo && options?.alsoUndoLater ? { alsoUndoLater: true } : {}),
				})
			} catch (failure) {
				// A write that failed midway may still have changed files; the card must say so.
				await this.refreshUndoQuietly(session)
				throw failure
			}
			const undone = readUndoResult(result)
			if (!undone) throw new Error('Namzu returned an invalid undo result.')
			// The files changed whether or not the conversation did meanwhile; the status read
			// below checks the connection itself.
			try {
				assertCurrent()
			} catch {
				return undone
			}
			if (options?.redo) {
				if (undone.status !== 'plan-changed') {
					const row = session.projection.undo?.[turnId]
					if (row && undone.status === 'applied') {
						const { undoneAt: _undoneAt, redoAvailable: _redoAvailable, ...applied } = row
						this.emit({
							kind: 'undo-status',
							sessionId: session.view.id,
							turns: [{ ...applied, status: 'applied' }],
						})
					}
					await this.refreshUndoQuietly(session)
				}
				return undone
			}
			if (undone.status !== 'plan-changed') {
				const ids = [undone.turnId, ...Object.keys(undone.later ?? {})]
				let refreshed = false
				try {
					await this.refreshUndo(session)
					refreshed = true
				} catch {
					/* The result still tells the card what happened. */
				}
				const at = Date.now()
				const current = session.projection.undo
				const stamped = ids.flatMap((id) => {
					const row = current?.[id]
					// When the status read failed, the result itself says what became of the reply.
					const settled =
						!refreshed && id === undone.turnId && row && row.status !== undone.status
							? undone.status === 'undone' || undone.status === 'partially_undone'
								? { ...row, status: undone.status }
								: undefined
							: row
					return settled && (settled.status === 'undone' || settled.status === 'partially_undone')
						? [{ ...settled, undoneAt: at }]
						: []
				})
				if (stamped.length)
					this.emit({
						kind: 'undo-status',
						sessionId: session.view.id,
						turns: stamped,
					})
			}
			return undone
		} finally {
			session.turn.releaseAdmission(admission)
		}
	}
	private async runRetry(
		session: Conversation,
		turnId: string,
		checkpointId: string,
		options?: Omit<DesktopSendOptions, 'attachmentIds'>,
	): Promise<void> {
		this.emit({ kind: 'retry', sessionId: session.view.id, turnId })
		this.state(session)
		try {
			const result = (await session.client.request(
				'namzu/sessions/retry',
				{
					sessionId: session.runtimeSessionId,
					turnId,
					checkpointId,
					...(options ? { options } : {}),
				},
				0,
			)) as AcpSessionPromptResult
			if (!session.projection.stopReason)
				this.emit({
					kind: 'update',
					projectId: session.view.projectId,
					sessionId: session.view.id,
					update: {
						kind: 'turn_ended',
						turnId,
						stopReason: result.stopReason,
						...(result.reason ? { reason: result.reason } : {}),
					},
				})
			if (result.stopReason === 'error' && !session.projection.error)
				this.state(
					session,
					'Namzu couldn’t try this reply again. Your conversation and draft are kept.',
				)
		} catch (error) {
			if (!session.projection.stopReason)
				this.emit({
					kind: 'update',
					projectId: session.view.projectId,
					sessionId: session.view.id,
					update: {
						kind: 'turn_ended',
						turnId,
						stopReason: 'cancelled',
						reason: 'paused',
					},
				})
			this.state(session, engineFailureText(error))
		} finally {
			const settlement = Symbol('retry settlement')
			session.turn.endTurn(settlement, session.projection.stopReason)
			this.emit({ kind: 'permission-cleared', sessionId: session.view.id })
			try {
				await this.refreshRetry(session)
			} catch {
				/* Original failure remains visible. */
			}
			await this.readTasksSnapshot(session, true)
			this.state(session)
			session.turn.releaseAdmission(settlement)
		}
		// Retry resumes only the checkpoint. Authored queue and draft are retained.
	}
	private draftSession(sessionId: string): Conversation {
		const session = this.conversations.get(sessionId)
		if (!session) throw new ExpectedHostAnswer('Open this conversation first.')
		return session
	}
	private draftOwner(ownerId: string): {
		draft: string
		draftSettings?: DraftSettings
	} {
		const projectOwner = projectDraftOwner(ownerId)
		if (!projectOwner) return this.draftSession(ownerId)
		if (
			!this.projects.has(projectOwner.projectId) &&
			!this.unconnectedProject(projectOwner.projectId)
		)
			throw new Error('Unknown project.')
		let owner = this.projectDrafts.get(ownerId)
		if (!owner) {
			owner = { draft: '' }
			this.projectDrafts.set(ownerId, owner)
		}
		return owner
	}
	/**
	 * Whether the host still holds what a draft owner id names. Once the app is closing, main lets
	 * go of its projects and conversations while the windows are still up; a window that connected
	 * a project a moment before still asks for its draft, message settings and files, and those
	 * reads are answered empty rather than refused. Outside closing the check never applies: an
	 * owner the host does not know is refused as before.
	 */
	private releasedWhileClosing(ownerId: string): boolean {
		if (!this.closing || typeof ownerId !== 'string') return false
		const projectOwner = projectDraftOwner(ownerId)
		if (!projectOwner) return !this.conversations.has(ownerId)
		return (
			!this.projects.has(projectOwner.projectId) && !this.unconnectedProject(projectOwner.projectId)
		)
	}
	draft(sessionId: string): string {
		if (this.releasedWhileClosing(sessionId)) return ''
		return this.draftOwner(sessionId).draft
	}
	private startingDraftContext(ownerId: string) {
		const projectOwner = projectDraftOwner(ownerId)
		const session = projectOwner ? undefined : this.conversations.get(ownerId)
		if (session?.hasPrompted || session?.view.palId) return undefined
		const project = this.projects.get(projectOwner?.projectId ?? session?.view.projectId ?? '')
		if (!project || project.view.palId) return undefined
		return { project, session, engine: session?.view.harness ?? 'namzu' }
	}
	/** A fresh ordinary draft prefers the chosen model, then the last pick on its engine. */
	private startingModelSettings(
		ownerId: string,
		unavailableFixed?: string,
	): DraftSettings | undefined {
		const context = this.startingDraftContext(ownerId)
		if (!context) return undefined
		const { project, session, engine } = context
		const status = session ? session.providers : project.providers
		const fixed = this.options.newConversationModel?.()
		const fixedSession = engine === 'namzu' && !status ? undefined : session
		const fixedStatus = fixedSession ? status : project.providers
		if (
			fixed?.engine === engine &&
			modelIdentityKey(fixed) !== unavailableFixed &&
			(!fixedStatus || fixedStatus.available.some((item) => item.id === fixed.provider))
		) {
			const stored = this.storedModels(project, fixedSession, fixed.provider)
			if (!stored || stored.entry.rows.models.some((model) => model.id === fixed.model)) {
				const { provider, model, label } = fixed
				return {
					choice: { provider, model, ...(label === undefined ? {} : { label }) },
					autoRouting: false,
				}
			}
		}
		const last = this.lastModels.get(engine)
		if (!last) return undefined
		if (status && !status.available.some((item) => item.id === last.provider)) return undefined
		const stored = this.storedModels(project, session, last.provider)
		if (stored && !stored.entry.rows.models.some((model) => model.id === last.model)) {
			this.lastModels.delete(engine)
			this.persistDesktop(true)
			return undefined
		}
		return { choice: last }
	}
	private rememberModel(ownerId: string, choice: NonNullable<DraftSettings['choice']>): void {
		const projectOwner = projectDraftOwner(ownerId)
		const session = projectOwner ? undefined : this.conversations.get(ownerId)
		const project = this.projects.get(projectOwner?.projectId ?? session?.view.projectId ?? '')
		if (!project || project.view.palId || session?.view.palId) return
		const engine = session?.view.harness ?? 'namzu'
		this.modelMemory.remember({
			engine,
			provider: choice.provider,
			model: choice.model,
			label: choice.label,
		})
		this.lastModels.set(engine, {
			provider: choice.provider,
			model: choice.model,
			...(choice.label !== undefined ? { label: choice.label } : {}),
		})
	}
	/** A fixed choice can target a provider the new draft has never read before. */
	async readDraftSettings(ownerId: string): Promise<DraftSettings> {
		if (this.releasedWhileClosing(ownerId)) return {}
		const fixed = this.options.newConversationModel?.()
		const context = fixed && this.startingDraftContext(ownerId)
		if (
			!fixed ||
			!context ||
			fixed.engine !== context.engine ||
			this.draftOwner(ownerId).draftSettings?.choice
		)
			return this.draftSettings(ownerId)
		const { project, session, engine } = context
		const source = engine === 'namzu' ? undefined : session?.view.id
		let available = false
		try {
			const status =
				(source ? session?.providers : project.providers) ??
				(await this.providers(project.view.id, source))
			if (status.available.some((item) => item.id === fixed.provider)) {
				const catalogue = await this.models(project.view.id, fixed.provider, source)
				available = catalogue.models.some((model) => model.id === fixed.model)
			}
		} catch {
			// An unreadable list leaves the preference saved and falls back for this draft.
		}
		return this.draftSettings(ownerId, available ? undefined : modelIdentityKey(fixed))
	}
	draftSettings(ownerId: string, unavailableFixed?: string): DraftSettings {
		if (this.releasedWhileClosing(ownerId)) return {}
		const value = this.draftOwner(ownerId).draftSettings
		const starting = value?.choice
			? undefined
			: this.startingModelSettings(ownerId, unavailableFixed)
		const choice = value?.choice ?? starting?.choice
		const autoRouting = value?.autoRouting ?? starting?.autoRouting
		return value || choice
			? {
					...(choice ? { choice: { ...choice } } : {}),
					...(value?.modelPending ? { modelPending: true as const } : {}),
					...(value?.options ? { options: { ...value.options } } : {}),
					...(autoRouting !== undefined ? { autoRouting } : {}),
				}
			: {}
	}
	/**
	 * Saves the message settings of a conversation or project. A mode change on a conversation that
	 * is working, or waiting on a card, also reaches its engine now (see `applyLiveMode`); when the
	 * engine refuses the mode, the draft keeps the one before and the reply says why.
	 */
	saveDraftSettings(
		ownerId: string,
		value: DraftSettings,
	): Promise<DraftSaveResult | undefined> | undefined {
		const owner = this.draftOwner(ownerId)
		if (
			!value ||
			typeof value !== 'object' ||
			Array.isArray(value) ||
			Object.keys(value).some(
				(key) => !['choice', 'options', 'autoRouting', 'modelPending'].includes(key),
			)
		)
			throw new Error('Invalid draft settings.')
		const next: DraftSettings = {}
		if (value.modelPending !== undefined) {
			if (value.modelPending !== true) throw new Error('Invalid pending model choice.')
			next.modelPending = true
		}
		if (value.autoRouting !== undefined) {
			if (typeof value.autoRouting !== 'boolean') throw new Error('Invalid draft Auto choice.')
			next.autoRouting = value.autoRouting
		}
		if (value.choice !== undefined) {
			const choice = value.choice
			if (
				!choice ||
				typeof choice !== 'object' ||
				Array.isArray(choice) ||
				Object.keys(choice).some(
					(key) => !['provider', 'model', 'label', 'preset', 'auto'].includes(key),
				)
			)
				throw new Error('Invalid draft model choice.')
			for (const key of ['provider', 'model'] as const)
				if (typeof choice[key] !== 'string' || !choice[key].trim() || choice[key].length > 400)
					throw new Error('Invalid draft model choice.')
			if (
				choice.label !== undefined &&
				(typeof choice.label !== 'string' || choice.label.length > 400)
			)
				throw new Error('Invalid draft model label.')
			if (choice.preset !== undefined && choice.preset !== 'default')
				throw new Error('Invalid draft model preset.')
			next.choice = {
				provider: choice.provider,
				model: choice.model,
				...(choice.label !== undefined ? { label: choice.label } : {}),
				...(choice.preset !== undefined ? { preset: choice.preset } : {}),
			}
			if (choice.preset === undefined && choice.auto !== true)
				this.rememberModel(ownerId, next.choice)
		}
		if (value.options !== undefined) {
			const options = value.options
			if (
				!options ||
				typeof options !== 'object' ||
				Array.isArray(options) ||
				Object.keys(options).some(
					(key) => !['effort', 'permissionMode', 'hypermode', 'speed'].includes(key),
				)
			)
				throw new Error('Invalid draft message settings.')
			if (options.hypermode !== undefined && typeof options.hypermode !== 'boolean')
				throw new Error('Invalid hypermode choice.')
			if (
				options.effort !== undefined &&
				(typeof options.effort !== 'string' ||
					!['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(
						options.effort,
					))
			)
				throw new Error('Invalid reasoning effort.')
			if (options.permissionMode !== undefined && !isReviewModeId(options.permissionMode))
				throw new Error('Invalid permission mode.')
			const { speed } = options
			if (speed !== undefined && speed !== 'fast' && speed !== 'ultrafast')
				throw new Error('Invalid speed choice.')
			next.options = {
				...(speed !== undefined ? { speed } : {}),
				...(options.effort !== undefined ? { effort: options.effort } : {}),
				...(options.hypermode !== undefined ? { hypermode: options.hypermode } : {}),
				...(options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
			}
		}
		const wanted = next.options?.permissionMode
		const conversation = this.conversations.get(ownerId)
		const before = owner.draftSettings?.options?.permissionMode
		if (
			conversation &&
			wanted !== undefined &&
			wanted !== (before ?? 'prompt') &&
			this.canApplyLiveMode(conversation)
		) {
			// Saved once the engine has answered: a mode it refuses must not be saved or shown.
			return this.applyLiveMode(conversation, wanted).then((refusal) => {
				if (refusal) {
					const { permissionMode: _refused, ...kept } = next.options ?? {}
					next.options = { ...kept, ...(before !== undefined ? { permissionMode: before } : {}) }
				}
				owner.draftSettings = next
				this.persistDesktop()
				return refusal ? { permissionModeRefused: refusal } : undefined
			})
		}
		owner.draftSettings = next
		this.persistDesktop()
		return undefined
	}
	/** Whether the conversation has a reply running, or a card waiting, that an engine can be told about. */
	private canApplyLiveMode(session: Conversation): boolean {
		return (
			(session.running || session.permissions.size > 0) &&
			!session.view.palId &&
			(!session.view.harness || session.view.harness === 'namzu') &&
			session.client.supportsLivePermissionMode()
		)
	}
	/**
	 * Gives the running turn of a conversation a new mode at once, so its next call is decided under
	 * it, and lets the new mode answer what is on screen: the cards that Full access would never have
	 * shown. The few asks that no mode settles (a rule that asks, a protected path, the first look at
	 * the screen) stay open. Messages waiting in the queue follow the new mode too.
	 *
	 * Returns the engine's reason, in plain words, when it refused the mode; nothing when the mode
	 * was taken or there is nothing running to tell.
	 */
	private async applyLiveMode(
		session: Conversation,
		mode: NonNullable<DesktopSendOptions['permissionMode']>,
	): Promise<string | undefined> {
		try {
			await session.client.request(
				'namzu/session/set-permission-mode',
				{ sessionId: session.runtimeSessionId, mode },
				8_000,
			)
		} catch (error) {
			return error instanceof Error && error.message.trim()
				? error.message
				: 'Namzu could not change the mode for this conversation.'
		}
		session.turn.setQueuedPermissionMode(mode)
		this.state(session)
		if (mode === 'bypass') this.answerOpenAsks(session)
		return undefined
	}
	/** Approves the open cards that need no person once Full access is on; the rest stay as they are. */
	private answerOpenAsks(session: Conversation): void {
		for (const request of [...session.projection.permissions]) {
			if (
				!session.permissions.has(request.id) ||
				request.appRequest !== undefined ||
				request.calls.some((call) => call.alwaysAsk === true)
			)
				continue
			try {
				this.respondPermission(session.view.id, request.id, { outcome: 'approve' })
			} catch {
				/* The card was answered while this ran; nothing is left to approve. */
			}
		}
	}
	private assertDraftSpace(draft: string, owner?: Pick<Conversation, 'draft'>): void {
		if (typeof draft !== 'string' || draft.length > 50_000)
			throw new ExpectedHostAnswer('Keep this draft under 50,000 characters.')
		const otherCharacters = [...this.conversations.values(), ...this.projectDrafts.values()].reduce(
			(total, item) => total + (item === owner ? 0 : item.draft.length),
			0,
		)
		if (otherCharacters + draft.length > 1_000_000)
			throw new ExpectedHostAnswer(
				'Draft storage is full. Send or clear another draft before writing more.',
			)
	}
	saveDraft(sessionId: string, draft: string): void {
		const session = this.draftOwner(sessionId)
		this.assertDraftSpace(draft, session)
		session.draft = draft
		const conversation = this.conversations.get(sessionId)
		if (conversation) conversation.draftRevision = (conversation.draftRevision ?? 0) + 1
		this.persistDesktop()
	}
	private state(
		session: Conversation,
		error?: string,
		restoredDraft?: string,
		clearError?: true,
	): void {
		this.emit({
			kind: 'state',
			sessionId: session.view.id,
			running: session.running,
			liveInputSupported:
				session.running &&
				!session.projection.stopReason &&
				!session.view.palId &&
				(!session.view.harness || session.view.harness === 'namzu') &&
				session.client.supportsLiveInput(),
			...(session.projection.stopReason === 'error'
				? !session.hasPrompted
					? { retryLastTurnUnavailable: 'Send your saved draft from the message box.' }
					: !session.client.supportsRetryLastTurn()
						? { retryLastTurnUnavailable: 'Update Namzu to try this saved message again.' }
						: {}
				: {}),
			queued: session.queue.map((item) => item.prompt),
			queuedItems: session.queue.map((item) => ({
				id: item.id,
				prompt: item.prompt,
				...(item.files.length ? { attachments: item.files.map((file) => ({ ...file.view })) } : {}),
				...item.options,
			})),
			...(error ? { error } : {}),
			...(clearError ? { clearError } : {}),
			...(restoredDraft !== undefined ? { restoredDraft } : {}),
		})
	}
	private startRun(session: Conversation, item: PendingMessage): void {
		session.executionRevision = (session.executionRevision ?? 0) + 1
		session.turn.clearReceipts()
		session.turn.clearSteerAttempt()
		session.liveInputReadOnNextUpdate = false
		const running = this.run(session, item)
		session.runSettled = running
		const clear = () => {
			if (session.runSettled === running) session.runSettled = undefined
		}
		void running.then(clear, clear)
	}
	private async run(session: Conversation, item: PendingMessage): Promise<void> {
		const { prompt, files, options, pasted, repeatFailed } = item
		const hadPrompted =
			session.hasPrompted &&
			(!session.view.palId ||
				session.projection.messages.some((message) => message.role === 'user'))
		session.turn.submit()
		if (session.view.title === 'New conversation') {
			session.view.title = (prompt.trim() || files.map((file) => file.view.name).join(', ')).slice(
				0,
				80,
			)
			session.promptTitle = session.view.title
		}
		this.emit({
			kind: 'prompt',
			sessionId: session.view.id,
			prompt,
			...(repeatFailed ? { repeatFailed } : {}),
			messageId: `live:${randomUUID()}`,
			...(files.length ? { attachments: files.map((file) => ({ ...file.view })) } : {}),
		})
		this.state(session)
		let completed = false
		let failed = false
		let restoredDraft: string | undefined
		let promptedRuntime: { client: RuntimeClient; id: string } | undefined
		try {
			await this.reattach(session)
			await this.readTasksSnapshot(session)
			this.assertPalAdmission(session.view.palId)
			promptedRuntime = {
				client: session.client,
				id: session.runtimeSessionId,
			}
			session.hasPrompted = true
			if (session.view.closedWhileRunning) {
				// A new question settles the old one: the earlier reply is no longer the latest word.
				delete session.view.closedWhileRunning
				this.emit({
					kind: 'conversation-updated',
					sessionId: session.view.id,
					view: this.displayConversation(session.view),
				})
			}
			const content = [
				prompt,
				...files.map((file) =>
					file.text !== undefined
						? `Attached text file: ${JSON.stringify(file.view.name)}\n${file.text}`
						: `Attached image: ${JSON.stringify(file.view.name)}`,
				),
			]
				.filter(Boolean)
				.join('\n\n')
			const images = files.flatMap((file) =>
				file.images ? file.images : file.image ? [file.image] : [],
			)
			const result = (await session.client.request(
				repeatFailed ? 'namzu/sessions/retry-last-turn' : 'session/prompt',
				{
					sessionId: session.runtimeSessionId,
					...(!repeatFailed ? { prompt: content } : {}),
					...(images.length ? { attachments: images } : {}),
					...(options && session.client.supportsPromptOptions() ? { options } : {}),
					// `prompt` leads `content`, so its offsets still hold.
					...(pasted?.length && session.client.supportsPromptPasted() ? { pasted } : {}),
				},
				0,
			)) as AcpSessionPromptResult
			// Preparation can stop before the runtime emits a terminal update.
			// Admit the response once so a cancelled/paused turn has a stable end.
			if (!session.projection.stopReason)
				this.emit({
					kind: 'update',
					projectId: session.view.projectId,
					sessionId: session.view.id,
					update: {
						kind: 'turn_ended',
						stopReason: result.stopReason,
						...(result.reason ? { reason: result.reason } : {}),
					},
				})
			completed = result.stopReason === 'end_turn'
			failed = result.stopReason === 'error'
			if (result.stopReason === 'error' && !session.projection.error)
				this.state(
					session,
					'Namzu couldn’t finish this reply. Your conversation is saved. Try again.',
				)
		} catch (error) {
			failed = true
			if (!session.projection.stopReason)
				this.emit({
					kind: 'update',
					projectId: session.view.projectId,
					sessionId: session.view.id,
					update: { kind: 'turn_ended', stopReason: 'error' },
				})
			this.state(session, engineFailureText(error))
		} finally {
			if (
				!repeatFailed &&
				!hadPrompted &&
				failed &&
				!this.closing &&
				promptedRuntime &&
				session.client === promptedRuntime.client &&
				session.runtimeSessionId === promptedRuntime.id
			) {
				let unstarted = false
				try {
					const history = (await promptedRuntime.client.request('namzu/conversations/history', {
						sessionId: promptedRuntime.id,
					})) as { messages: ChatMessage[]; partial: boolean }
					unstarted =
						Array.isArray(history.messages) &&
						history.messages.length === 0 &&
						history.partial === false
				} catch (error) {
					// This exact CLI error follows its ownedSession project/published
					// slot gate. A transport, corrupt journal or foreign-scope error
					// provides no evidence that durable history is absent.
					unstarted =
						error instanceof Error &&
						error.message ===
							`Conversation ${promptedRuntime.id} was not found — load conversation history rejected`
				}
				if (
					unstarted &&
					session.client === promptedRuntime.client &&
					session.runtimeSessionId === promptedRuntime.id
				) {
					// Provider/engine preflight can refuse the first prompt before the
					// CLI creates a journal. Save its authored text without replaying it
					// or replacing a newer draft the user wrote while it was running.
					session.hasPrompted = false
					if (!session.draft && (session.draftRevision ?? 0) === item.draftRevision) {
						session.draft = prompt
						restoredDraft = prompt
					}
				}
			}
			for (const file of files) {
				if (completed) this.attachmentFiles.delete(file.view.id)
				else {
					file.draft = true
					file.ownerId = session.view.id
				}
			}
			// Let an admitted current-turn submission finish its exact-scope ACK
			// reconciliation before deciding whether its text was delivered.
			await Promise.allSettled([
				...(session.liveInputCalls ?? []),
				...(session.takingInCall ? [session.takingInCall] : []),
			])
			let liveStatusUnknown = false
			let liveRestoredDraft: string | undefined
			let finalLiveStatus: LiveInputStatus | undefined
			try {
				finalLiveStatus = await this.refreshLiveInputs(session)
			} catch {
				liveStatusUnknown = true
			}
			for (const receipt of session.turn.liveInputs.values()) {
				if (receipt.status === 'delivered') {
					if (session.draft === receipt.prompt && session.draftRevision === receipt.draftRevision) {
						session.draft = ''
						this.persistDesktop()
					}
					continue
				}
				const observed = finalLiveStatus?.inputs.find((item) => item.id === receipt.id)?.status
				if (receipt.unknown && !observed && finalLiveStatus) {
					// Exact retained scope confirms this attempted ID was never admitted.
					this.emit({
						kind: 'live-input',
						sessionId: session.view.id,
						inputId: receipt.id,
						prompt: receipt.prompt,
						status: 'queued',
					})
					continue
				}
				if (receipt.unknown || !finalLiveStatus || !observed) liveStatusUnknown = true
				if (
					!session.turn.sendNowRelease &&
					(!session.draft || session.draft === receipt.prompt) &&
					session.draftRevision === receipt.draftRevision
				) {
					session.draft = receipt.prompt
					this.persistDesktop()
					liveRestoredDraft = receipt.prompt
					this.emit({
						kind: 'live-input',
						sessionId: session.view.id,
						inputId: receipt.id,
						prompt: receipt.prompt,
						status: 'queued',
					})
					continue
				}
				session.turn.requeueSteer(receipt, !!(receipt.unknown || !finalLiveStatus || !observed))
				this.emit({
					kind: 'live-input',
					sessionId: session.view.id,
					inputId: receipt.id,
					prompt: receipt.prompt,
					status: 'queued',
				})
			}
			// An unreadable status cannot prove non-delivery; retain the authored
			// queue for review and never start it automatically on this settlement.
			if (liveStatusUnknown) completed = false
			// "Send now" stopped the reply to run what was waiting: keep its steers as queued rows, not as a draft.
			const released = session.turn.sendNowRelease === true && !liveStatusUnknown && !this.closing
			session.turn.setSendNowRelease(false)
			session.turn.clearReceipts()
			const settlement = Symbol('prompt settlement')
			session.turn.endTurn(settlement, session.projection.stopReason)
			this.emit({ kind: 'permission-cleared', sessionId: session.view.id })
			// The reads are independent of each other, so the conversation waits for the slowest of
			// them rather than their sum, and one that fails cannot keep it from being released.
			await Promise.allSettled([
				session.client.supportsTurnRetry() ? this.refreshRetry(session) : undefined,
				this.refreshUndoQuietly(session),
				this.readTasksSnapshot(session, true),
			])
			this.state(
				session,
				liveStatusUnknown
					? 'A live message may have been delivered. Check the answer before retrying its retained text.'
					: undefined,
				liveRestoredDraft ??
					((session.draftRevision ?? 0) === item.draftRevision && session.draft === restoredDraft
						? restoredDraft
						: undefined),
			)
			if (session.turn.releaseAdmission(settlement)) {
				// Release and hand off in one synchronous span; new admission cannot
				// race the previous run's status read or consume its authored queue.
				if (
					(completed || released) &&
					!this.restartingProjects.has(session.view.projectId) &&
					!this.closing &&
					(!session.view.palId || !this.changingPals.has(session.view.palId))
				) {
					const next = session.turn.takeNextQueued()
					if (next) this.startRun(session, next)
				}
			}
		}
	}
	/** What a spoken message must know first: is a reply running, and is a question waiting on the person. */
	voiceActivity(sessionId: string): { running: boolean; waitingOnPerson: boolean } {
		const session = this.session(sessionId)
		return { running: session.running, waitingOnPerson: session.permissions.size > 0 }
	}
	/**
	 * Sends spoken text exactly as the composer sends typed text with nothing attached: the saved
	 * model choice (or Auto, when this conversation runs on it) and message settings, a new turn
	 * when idle, and current-turn input (or the queue) while a reply runs.
	 */
	async sendSpoken(sessionId: string, text: string): Promise<'accepted' | 'queued'> {
		const session = this.session(sessionId)
		const saved = this.draftSettings(sessionId)
		const pending = session.draftSettings
		if (saved.modelPending && session.running)
			throw new ExpectedHostAnswer('Wait for the reply to finish to send with your selected model.')
		if (!session.running) {
			// The composer's rule: Auto is on only where the CLI offers it, never for a Pal or an
			// external engine, and the person's saved choice wins over what the conversation started
			// with. Selecting the saved model instead would be a hand pick, which turns Auto off.
			const reported = session.providers?.auto
			const onAuto =
				reported !== undefined &&
				!session.view.palId &&
				(session.view.harness === undefined || session.view.harness === 'namzu') &&
				(saved.autoRouting ?? reported.active)
			if (onAuto) await this.selectAuto(sessionId)
			else if (saved.choice)
				await this.selectProvider(sessionId, saved.choice.provider, saved.choice.model)
			if (pending?.modelPending && session.draftSettings === pending) {
				pending.modelPending = undefined
				this.persistDesktop()
			}
		}
		return this.sendCurrent(sessionId, text, saved.options ? { ...saved.options } : undefined)
	}
	async cancel(sessionId: string): Promise<void> {
		const session = this.session(sessionId)
		await session.client.request('session/cancel', {
			sessionId: session.runtimeSessionId,
		})
		// The engine stops waiting for an answer the moment it is told to stop. A card left on
		// screen would offer an answer to nothing, so it goes now, not when the reply settles.
		this.withdrawPermissions(session)
	}
	/** Closes every open approval card of a conversation without sending an answer (a stopped reply). */
	private withdrawPermissions(session: Conversation): void {
		if (!session.turn.stop().length) return
		// One notice for all of them, with no request named: the window reads that as the reply being
		// stopped, so the turn's closing line still says which action waiting for an answer never ran.
		this.emit({ kind: 'permission-cleared', sessionId: session.view.id })
	}
	/**
	 * Runs a waiting message now. While a reply runs it is stopped and the message starts in its place;
	 * a message sent into the reply that had not arrived yet starts the same way. After a stopped or
	 * failed reply it simply starts. Without an id the oldest waiting message goes first.
	 */
	async sendNow(sessionId: string, itemId?: string): Promise<void> {
		const session = this.session(sessionId)
		if (session.admitting)
			throw new ExpectedHostAnswer('Wait for this conversation’s admission to finish.')
		if (itemId !== undefined) {
			// A message the reply already has, or is being handed, has nothing left to do.
			if (
				(session.turn.liveInputs.has(itemId) || session.turn.takingIn.has(itemId)) &&
				session.running
			)
				return
			const index = session.queue.findIndex((item) => item.id === itemId)
			if (index < 0 && !session.turn.liveInputs.has(itemId))
				throw new ExpectedHostAnswer('This message has already started or was removed.')
		}
		if (session.running) {
			const taking = this.takeIntoReply(session, itemId)
			session.takingInCall = taking
			try {
				if (await taking) return
			} finally {
				if (session.takingInCall === taking) session.takingInCall = undefined
			}
		}
		if (itemId !== undefined) {
			const index = session.queue.findIndex((item) => item.id === itemId)
			if (index > 0) {
				session.turn.prioritizeQueued(index)
			}
		}
		if (!session.running) {
			const next = session.queue[0]
			if (!next || next.uncertainLiveInput)
				throw new ExpectedHostAnswer('This message has already started or was removed.')
			this.assertPalAdmission(session.view.palId)
			session.turn.removeQueued(0)
			this.startRun(session, next)
			return
		}
		if (!session.queue.length && !session.turn.liveInputs.size) return
		session.turn.setSendNowRelease(true)
		this.state(session)
		try {
			await this.cancel(sessionId)
		} catch (error) {
			session.turn.setSendNowRelease(false)
			throw error
		}
	}
	/**
	 * Hands a waiting message, and every one queued ahead of it, to the running reply at its next step
	 * without stopping it. False when the engine cannot take messages into a running reply, or a message
	 * carries files: the caller then stops the reply and runs the message instead.
	 */
	private async takeIntoReply(session: Conversation, itemId?: string): Promise<boolean> {
		if (
			!session.running ||
			session.projection.stopReason ||
			session.view.palId ||
			(session.view.harness && session.view.harness !== 'namzu') ||
			!session.client.supportsLiveInput()
		)
			return false
		const last =
			itemId === undefined
				? session.queue.length - 1
				: session.queue.findIndex((item) => item.id === itemId)
		if (last < 0) return false
		const carried = session.queue.slice(0, last + 1)
		if (carried.some((item) => item.files.length > 0 || item.uncertainLiveInput)) return false
		const status = await this.liveInputStatus(session, session.client, session.runtimeSessionId)
		if (!status.available || !status.scopeId || !session.running) return false
		session.turn.markTakingIn(carried, true)
		try {
			for (const item of carried) {
				if (!session.queue.some((queued) => queued.id === item.id)) continue
				let result: 'accepted' | 'queued'
				try {
					result = await this.sendCurrent(session.view.id, item.prompt, item.options, item.id)
				} catch (error) {
					// A message the reply never received is still waiting in its place, so the failure
					// is only reported; the reply ending meanwhile is not a failure of the message.
					if (!session.running && session.queue.some((queued) => queued.id === item.id))
						return false
					throw error
				}
				if (result === 'queued') return false
			}
			return true
		} finally {
			session.turn.markTakingIn(carried, false)
		}
	}
	takeQueued(sessionId: string, itemId?: string): string | null {
		const session = this.session(sessionId)
		if (session.draft.length > 0 || this.attachments(sessionId).length > 0)
			throw new ExpectedHostAnswer(
				'Send or clear your current draft before editing a queued message.',
			)
		const index =
			itemId === undefined
				? session.queue.length - 1
				: session.queue.findIndex((item) => item.id === itemId)
		if (index < 0) {
			if (itemId !== undefined)
				throw new ExpectedHostAnswer('This message has already started or was removed.')
			return null
		}
		const prompt = session.queue[index]?.prompt ?? null
		if (prompt !== null) this.saveDraft(sessionId, prompt)
		this.saveDraftSettings(sessionId, {
			...this.draftSettings(sessionId),
			options: resolveComposerSendOptions(session.queue[index]?.options, session.view.palId),
		})
		for (const file of session.queue[index]?.files ?? []) {
			file.draft = true
			file.ownerId = sessionId
		}
		session.turn.removeQueued(index)
		this.state(session)
		return prompt
	}
	/**
	 * Put the last message back in this conversation's composer, text and files, not sent. A draft
	 * the person already started stays after it. Used when a reply cannot be repeated.
	 */
	reopenLastMessage(sessionId: string): { text: string; attachments: AttachmentView[] } {
		const session = this.session(sessionId)
		if (session.running || (session.admitting && !this.continuing.has(sessionId)))
			throw new ExpectedHostAnswer('Wait for this conversation’s active work to finish.')
		const last = this.lastUserMessage(session)
		return this.putBack(sessionId, last, this.restorableFiles(sessionId, last))
	}
	private lastUserMessage(session: Conversation): ChatMessage {
		const last = [...session.projection.messages]
			.reverse()
			.find((message) => message.role === 'user')
		if (!last) throw new ExpectedHostAnswer('This conversation has no message to put back.')
		return last
	}
	/** The message's own files, checked against what the composer already holds. */
	private restorableFiles(sessionId: string, last: ChatMessage): OwnedAttachment[] {
		const files = (last.attachments ?? [])
			.map((view) => this.attachmentFiles.get(view.id))
			.filter((file): file is OwnedAttachment => file !== undefined && file.ownerId === sessionId)
		const existing = [...this.attachmentFiles.values()].filter(
			(file) => file.ownerId === sessionId && file.draft,
		)
		validateAttachmentBatch([...new Set([...existing, ...files])])
		return files
	}
	private putBack(
		sessionId: string,
		last: ChatMessage,
		files: OwnedAttachment[],
	): { text: string; attachments: AttachmentView[] } {
		const session = this.session(sessionId)
		const text = session.draft.trim() ? `${last.text}\n\n${session.draft}` : last.text
		this.saveDraft(sessionId, text)
		for (const file of files) file.draft = true
		this.persistDesktop()
		return { text, attachments: this.attachments(sessionId) }
	}
	/**
	 * Stop a turn a tool paused for the person. The turn closes durably; its message and what the tool
	 * found stay, and nothing goes back to the composer.
	 */
	async stopHandoff(sessionId: string): Promise<void> {
		const session = this.session(sessionId)
		if (session.running || session.admitting || this.changingPlugins.has(sessionId))
			throw new ExpectedHostAnswer('Wait for this conversation’s active work to finish.')
		if (!session.client.supportsAbandonPaused())
			throw new ExpectedHostAnswer('Update Namzu to stop this turn.')
		this.assertPalAdmission(session.view.palId, true)
		const admission = Symbol('stop admission')
		session.turn.holdAdmission(admission)
		try {
			await this.reattach(session)
			const status = await this.refreshRetry(session)
			if (!status.handoff)
				throw new ExpectedHostAnswer('This conversation is not waiting for you any more.')
			await session.client.request('namzu/sessions/abandon-paused', {
				sessionId: session.runtimeSessionId,
				turnId: status.handoff.turnId,
				withdrawMessages: false,
			})
			this.emit({ kind: 'turn-closed', sessionId })
			await this.refreshRetry(session).catch(() => undefined)
			this.state(session)
		} finally {
			session.turn.releaseAdmission(admission)
		}
	}
	/**
	 * Close the paused turn without repeating it and put its message back in the composer. What the
	 * stopped request may have cost stays recorded as unknown by the runtime.
	 */
	async continueWithoutReply(
		sessionId: string,
	): Promise<{ text: string; attachments: AttachmentView[] }> {
		const session = this.session(sessionId)
		if (session.running || session.admitting || this.changingPlugins.has(sessionId))
			throw new ExpectedHostAnswer('Wait for this conversation’s active work to finish.')
		if (!session.client.supportsAbandonPaused())
			throw new ExpectedHostAnswer('Update Namzu to continue without this reply.')
		// Taken before the turn closes: closing drops the message from the transcript.
		const last = this.lastUserMessage(session)
		const files = this.restorableFiles(sessionId, last)
		this.assertPalAdmission(session.view.palId, true)
		const admission = Symbol('continue admission')
		session.turn.holdAdmission(admission)
		this.continuing.add(sessionId)
		try {
			await this.reattach(session)
			await session.client.request('namzu/sessions/abandon-paused', {
				sessionId: session.runtimeSessionId,
				withdrawMessages: true,
			})
			// The message goes back to the box, so the transcript drops it here as the history does.
			this.emit({ kind: 'turn-closed', sessionId, withdrawn: true })
			await this.refreshRetry(session).catch(() => undefined)
			this.state(session, undefined, undefined, true)
			return this.putBack(sessionId, last, files)
		} finally {
			this.continuing.delete(sessionId)
			session.turn.releaseAdmission(admission)
		}
	}
	/** Rewrites the text of a message that has not gone out yet; it keeps its place and its files. */
	updateQueued(sessionId: string, itemId: string, prompt: string): void {
		const session = this.session(sessionId)
		if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 50_000)
			throw new ExpectedHostAnswer('Enter a message under 50,000 characters.')
		if (!session.turn.editQueued(itemId, prompt))
			throw new ExpectedHostAnswer('This message has already started or was removed.')
		this.state(session)
	}
	removeQueued(sessionId: string, itemId: string): void {
		const session = this.session(sessionId)
		const index = session.queue.findIndex((item) => item.id === itemId)
		if (index < 0) throw new ExpectedHostAnswer('This message has already started or was removed.')
		for (const file of session.queue[index]?.files ?? []) this.attachmentFiles.delete(file.view.id)
		session.turn.removeQueued(index)
		this.state(session)
	}
	/**
	 * A question the agent put to the person becomes a waiting request of its conversation, shown
	 * as a card. One this window cannot show (no such conversation, a Pal's, not running) is told
	 * unanswered at once, so the turn is not held for a card nobody will see.
	 */
	private openQuestion(project: Project, params: unknown): void {
		const notice = readQuestionNotice(params)
		if (!notice) {
			// A question that does not read (a very long text, too many options) is skipped, not left
			// to wait: the turn is holding for an answer no card will ever give.
			const ids = readQuestionNoticeIds(params)
			if (ids)
				void project.client
					.request(
						ANSWER_QUESTION_METHOD,
						{ sessionId: ids.sessionId, requestId: ids.requestId, answer: { kind: 'skip' } },
						8_000,
					)
					.catch(() => {})
			return
		}
		const session = this.runtimeSession(project, notice.sessionId)
		const host = notice.questions[0]?.id === 'project-mcp-approval'
		if (
			!session ||
			session.view.projectId !== project.view.id ||
			(!session.running && !host) ||
			session.view.palId ||
			(session.view.harness && session.view.harness !== 'namzu') ||
			!project.client.supportsQuestionAnswer()
		) {
			void project.client
				.request(
					ANSWER_QUESTION_METHOD,
					{ sessionId: notice.sessionId, requestId: notice.requestId, answer: { kind: 'skip' } },
					8_000,
				)
				.catch(() => {})
			return
		}
		const id = randomUUID()
		const request: PermissionView = {
			id,
			sessionId: session.view.id,
			projectId: project.view.id,
			calls: [
				{
					id,
					name: QUESTION_TOOL,
					input: { questions: notice.questions },
					isDestructive: false,
					alwaysAsk: true,
				},
			],
			question: { questions: notice.questions },
			...(notice.skillSave ? { skillSave: notice.skillSave } : {}),
			...(notice.scheduleReview ? { scheduleReview: notice.scheduleReview } : {}),
			...(notice.planApproval ? { planApproval: notice.planApproval } : {}),
		}
		session.turn.openPrompt(request, notice.requestId, undefined, host ? true : undefined)
		this.emit({ kind: 'permission', request })
	}
	/**
	 * The person's answer to a question card. It reaches the engine before the card goes away, so an
	 * answer that did not get through leaves the card up to be sent again.
	 */
	async answerQuestion(sessionId: string, requestId: string, response: unknown): Promise<void> {
		const session = this.session(sessionId)
		this.assertPalAdmission(session.view.palId, true)
		const answer = readQuestionResponse(response)
		const question = session.permissions.get(requestId)
		if (question?.kind !== 'question' || (!session.running && !question.host))
			throw new ExpectedHostAnswer('This question is no longer open.')
		const plan = session.projection.permissions.find(({ id }) => id === requestId)?.planApproval
		const finishAnswer = session.turn.beginAnswer(requestId)
		try {
			const result = (await session.client.request(
				ANSWER_QUESTION_METHOD,
				{
					sessionId: session.runtimeSessionId,
					requestId: question.wireId,
					answer:
						answer.kind === 'answer'
							? { kind: 'answer', selectedOptionIds: [], answers: answer.answers }
							: answer,
				},
				8_000,
			)) as { permissionMode?: unknown } | undefined
			const mode = result?.permissionMode
			if (isPlanApprovalMode(mode) && plan?.modes.some((row) => row.mode === mode)) {
				session.draftSettings = {
					...session.draftSettings,
					options: { ...session.draftSettings?.options, permissionMode: mode },
				}
				session.turn.setQueuedPermissionMode(mode)
				this.persistDesktop()
				this.state(session)
			}
			if (session.turn.settlePrompt(requestId, 'answer'))
				this.emit({ kind: 'permission-cleared', sessionId, requestId })
		} finally {
			finishAnswer()
		}
	}
	respondPermission(sessionId: string, requestId: string, response: PermissionResponse): void {
		const session = this.session(sessionId)
		this.assertPalAdmission(session.view.palId, true)
		const answer = readPermissionResponse(response)
		// A question has its own answer; a yes or a no from a card, the pill or a mode change
		// is never an answer to it.
		const pending = session.permissions.get(requestId)
		if (pending?.kind === 'question')
			throw new ExpectedHostAnswer('This is a question; answer it with its own card.')
		if (!pending || !session.running)
			throw new ExpectedHostAnswer('This approval is no longer pending.')
		session.turn.settlePrompt(requestId, 'answer')
		const {
			wireId,
			browserApp,
			request: { appRequest },
		} = pending
		// The person's yes to the engine's browser question is also their yes to the application here,
		// so Desktop's own card is not drawn for it as well.
		if (browserApp !== undefined && answer.outcome !== 'reject') {
			this.grantsFor(sessionId).grant([browserApp], { browser: true })
			this.announceComputerApps(sessionId)
		}
		if (appRequest) {
			// The yes of a whole conversation is Namzu's to keep; the engine is told one plain yes,
			// so its own "approve all" is never set by a question about an application.
			if (answer.outcome === 'approve_all') {
				this.grantsFor(sessionId).grant(
					appRequest.apps,
					appRequest.browser ? { browser: true } : undefined,
				)
				this.announceComputerApps(sessionId)
			}
			session.client.answer(
				wireId,
				answer.outcome === 'reject'
					? {
							outcome: 'reject',
							feedback:
								answer.feedback ??
								(appRequest.browser
									? `The person said not now to clicking and typing in ${appRequest.apps.join(' and ')} for this action.`
									: `The person did not allow Namzu to use ${appRequest.apps.join(' and ')} in this conversation.`),
							declined: answer.note ? { note: answer.note } : {},
						}
					: { outcome: 'approve' },
			)
			this.emit({ kind: 'permission-cleared', sessionId, requestId })
			return
		}
		// A No from the window is the person's, so the agent records the call as
		// declined by them; the refusals this host makes itself do not say so.
		session.client.answer(
			wireId,
			answer.outcome === 'reject'
				? {
						outcome: 'reject',
						...(answer.feedback ? { feedback: answer.feedback } : {}),
						declined: answer.note ? { note: answer.note } : {},
					}
				: answer,
		)
		this.emit({ kind: 'permission-cleared', sessionId, requestId })
	}
	private onFrame(project: Project, frame: Record<string, unknown>): void {
		if (frame.method === 'namzu/tasks/update' && project.client.supportsTasks()) {
			const params = readTaskUpdate(frame.params)
			if (!params) {
				try {
					this.diagnostics?.record('cli_notice', {
						operation: 'namzu/tasks/update',
						error: new Error('Invalid task update.'),
					})
				} catch {
					/* An invalid notification and its diagnostics grant no UI ownership. */
				}
				return
			}
			const session = params ? this.runtimeSession(project, params.sessionId) : undefined
			if (
				session?.running &&
				(!session.view.harness || session.view.harness === 'namzu') &&
				params
			) {
				session.taskRevision = (session.taskRevision ?? 0) + 1
				this.emit({
					kind: 'task',
					sessionId: session.view.id,
					task: params.task,
					...(params.deleted ? { deleted: true } : {}),
				})
			}
		} else if (frame.method === USAGE_NOTIFICATION) {
			// How full a conversation is. A notice that does not read, or names a conversation this
			// connection does not own, is dropped; a Pal's conversation has no ring to feed.
			const notice = readUsageNotice(frame.params)
			const session = notice ? this.runtimeSession(project, notice.sessionId) : undefined
			if (
				notice &&
				session &&
				!session.view.palId &&
				(!session.view.harness || session.view.harness === 'namzu')
			)
				this.emit({ ...notice, kind: 'usage', sessionId: session.view.id })
		} else if (frame.method === ACTIVITY_NOTIFICATION) {
			const params = frame.params as { sessionId?: unknown; phase?: unknown } | undefined
			const phase = params?.phase
			const session =
				typeof params?.sessionId === 'string'
					? this.runtimeSession(project, params.sessionId)
					: undefined
			if (
				session?.running &&
				(!session.view.harness || session.view.harness === 'namzu') &&
				(phase === 'model' || phase === 'computer-start' || phase === 'preparing')
			)
				this.emit({ kind: 'activity', sessionId: session.view.id, phase, at: Date.now() })
		} else if (frame.method === COMPUTER_BACKEND_NOTIFICATION) {
			const on = readComputerBackend(frame.params)
			const session = on ? this.runtimeSession(project, on.sessionId) : undefined
			if (on && session && (!session.view.harness || session.view.harness === 'namzu'))
				this.emit({
					kind: 'computer-backend',
					sessionId: session.view.id,
					backend: { ...on, sessionId: session.view.id },
				})
		} else if (frame.method === COMPUTER_FRAME_NOTIFICATION) {
			// What the model saw after a computer action, small. One that does not read, or names a
			// conversation this connection does not own, is dropped.
			const seen = readComputerFrame(frame.params)
			const session = seen ? this.runtimeSession(project, seen.sessionId) : undefined
			if (seen && session && (!session.view.harness || session.view.harness === 'namzu')) {
				this.emit({
					kind: 'computer-frame',
					sessionId: session.view.id,
					frame: { ...seen, sessionId: session.view.id },
				})
				this.computerTurns.add(session.view.id)
				if (seen.app && this.grantsFor(session.view.id).markUsed(seen.app))
					this.announceComputerApps(session.view.id)
			}
		} else if (frame.method === LIMITS_NOTIFICATION) {
			// What the providers say about the account. A notice that does not read is dropped.
			const limits = readLimitsNotice(frame.params)
			if (limits) this.emit({ kind: 'limits', limits })
		} else if (frame.method === OP_PROGRESS_NOTIFICATION) {
			// Which phase a marketplace or plugin step the person started is in. One that does not read is dropped.
			const progress = readOpProgress(frame.params)
			if (progress) this.emit({ kind: 'op-progress', ...progress })
		} else if (frame.method === TITLE_NOTIFICATION) {
			// The name the model gave a conversation. It replaces the words of the first message only
			// while the title is still those words: a name the person typed is never overwritten.
			const notice = readTitleNotice(frame.params)
			const session = notice ? this.runtimeSession(project, notice.sessionId) : undefined
			if (
				notice &&
				session &&
				!session.view.palId &&
				(!session.view.harness || session.view.harness === 'namzu') &&
				session.promptTitle !== undefined &&
				session.view.title === session.promptTitle
			) {
				session.view.title = notice.title
				session.promptTitle = undefined
				this.commitConversationView(session, project)
			}
		} else if (frame.method === PREFERENCE_NOTIFICATION) {
			// The person said yes on a card to a change of one of the app's own preferences. Only the
			// listed keys with a value that reads are applied; anything else is dropped.
			const patch = readPreferenceRequest(frame.params)
			if (patch) {
				try {
					this.options.applyPreferences?.(patch)
				} catch (error) {
					this.diagnostics?.record('ipc_failed', { operation: 'agentPreference', error })
				}
			}
		} else if (frame.method === OUTCOME_NOTIFICATION) {
			// What a finished turn changed and what checked it. A notice that does not read, or names a
			// conversation this connection does not own, is dropped.
			const notice = readOutcomeNotice(frame.params)
			const session = notice ? this.runtimeSession(project, notice.sessionId) : undefined
			if (notice && session && (!session.view.harness || session.view.harness === 'namzu'))
				this.emit({ ...notice, kind: 'outcome', sessionId: session.view.id })
		} else if (frame.method === '$/cancel_request') {
			// The engine took an approval request back: the person wrote a message instead of
			// answering it, or the turn stopped. The card comes down; an answer given in the same
			// moment is refused as no longer pending.
			const wireId = (frame.params as { requestId?: unknown } | undefined)?.requestId
			if (typeof wireId === 'string' || typeof wireId === 'number') {
				for (const session of this.conversations.values()) {
					if (session.view.projectId !== project.view.id) continue
					for (const [id, held] of session.permissions) {
						if (held.kind === 'question' || held.wireId !== wireId) continue
						session.turn.settlePrompt(id, session.turn.phase === 'stopping' ? 'stop' : 'message')
						this.emit({ kind: 'permission-cleared', sessionId: session.view.id, requestId: id })
					}
				}
			}
		} else if (frame.method === QUESTION_NOTIFICATION) {
			this.openQuestion(project, frame.params)
		} else if (frame.method === QUESTION_CLOSED_NOTIFICATION) {
			const closed = readQuestionClosedNotice(frame.params)
			const session = closed ? this.runtimeSession(project, closed.sessionId) : undefined
			if (closed && session) {
				for (const [id, question] of session.permissions) {
					if (question.kind !== 'question' || question.wireId !== closed.requestId) continue
					if (session.turn.settlePrompt(id, session.turn.phase === 'stopping' ? 'stop' : 'message'))
						this.emit({ kind: 'permission-cleared', sessionId: session.view.id, requestId: id })
				}
			}
		} else if (frame.method === 'session/update') {
			const params = frame.params as AcpSessionUpdateNotification
			const session = this.runtimeSession(project, params?.sessionId)
			if (session?.view.projectId === project.view.id && session.running) {
				this.emit({
					kind: 'update',
					projectId: project.view.id,
					sessionId: session.view.id,
					update: params.update ? withPlainProgress(params.update) : params.update,
				})
				if (
					session.turn.liveInputs.size &&
					[...session.turn.liveInputs.values()].some((item) => item.status === 'pending') &&
					((session.liveInputReadOnNextUpdate && params.update?.kind === 'agent_message_chunk') ||
						(params.update?.kind === 'tool_call' && params.update.status !== 'pending') ||
						params.update?.kind === 'turn_ended')
				) {
					session.liveInputReadOnNextUpdate = false
					void this.refreshLiveInputs(session).catch(() => {})
				}
				if (
					(params.update?.kind === 'tool_call' && params.update.status !== 'pending') ||
					params.update?.kind === 'turn_ended'
				)
					this.trackBackgroundWork(session.view.id)
			}
		} else if (isAgentPaneRequest(frame.method)) {
			this.servePane(project, frame)
		} else if (
			frame.method === 'session/request_permission' &&
			(typeof frame.id === 'string' || typeof frame.id === 'number')
		) {
			const params = frame.params as AcpRequestPermissionParams
			const session = this.runtimeSession(project, params?.sessionId)
			if (
				!session ||
				session.view.projectId !== project.view.id ||
				!session.running ||
				(session.view.palId &&
					(this.changingPals.has(session.view.palId) ||
						this.operatorComputers.has(session.view.palId))) ||
				!Array.isArray(params.toolCalls)
			) {
				// Nobody was asked, so the model is not told anyone refused.
				project.client.answer(frame.id, {
					outcome: 'reject',
					feedback: NOT_SHOWN_FEEDBACK,
				})
				return
			}
			const calls = readPermissionCalls(params.toolCalls)
			// Actions in an application this conversation allowed run without a card; an
			// application nobody allowed yet is asked about once, in place of its first action.
			// The engine's browser question, for a browser the person already said yes to on the card
			// that asked for it, is answered by that yes. Any other browser question is asked.
			const browserApp =
				calls.length === 1 && calls[0]?.name === 'browser_window' ? calls[0] : undefined
			if (browserApp) {
				const input = browserApp.input
				const app =
					typeof input === 'object' && input !== null && !Array.isArray(input)
						? (input as Record<string, unknown>).app
						: undefined
				if (
					typeof app === 'string' &&
					!(typeof input === 'object' && input !== null && 'windowId' in input) &&
					this.grantsFor(session.view.id).browserAllowed(app)
				) {
					project.client.answer(frame.id, { outcome: 'approve' })
					return
				}
			}
			const decision = this.grantsFor(session.view.id).decide(calls)
			if (decision.kind === 'allow') {
				for (const call of calls) {
					for (const app of call.computer?.apps ?? [call.computer?.app]) {
						if (app && this.grantsFor(session.view.id).markUsed(app))
							this.announceComputerApps(session.view.id)
					}
				}
				project.client.answer(frame.id, { outcome: 'approve' })
				return
			}
			const id = randomUUID()
			const request: PermissionView = {
				id,
				sessionId: session.view.id,
				projectId: project.view.id,
				calls,
				...(decision.kind === 'ask-app'
					? {
							appRequest: {
								apps: decision.apps,
								...(decision.browser ? { browser: true as const } : {}),
							},
						}
					: {}),
			}
			const browserInput = browserApp?.input as { app?: unknown } | undefined
			session.turn.openPrompt(
				request,
				frame.id,
				decision.kind !== 'ask-app' && typeof browserInput?.app === 'string'
					? browserInput.app
					: undefined,
			)
			this.emit({ kind: 'permission', request })
			const driving = calls.some(
				(call) =>
					call.name === 'computer_use' ||
					call.name === 'screen_moment' ||
					call.name === 'browser_window',
			)
			if (driving) this.computerTurns.add(session.view.id)
			// Anything the pill cannot answer, asked while the agent is driving the computer, needs
			// the main window; the application it drives may cover it. An ordinary approval in a
			// turn that never touched the computer leaves the window where it is.
			if (
				this.computerTurns.has(session.view.id) &&
				!calls.every(
					(call) =>
						call.name === 'computer_use' ||
						call.name === 'screen_moment' ||
						call.name === 'browser_window',
				)
			)
				this.options.needsMainWindow?.('approval', session.view.id)
		} else if (
			frame.id !== undefined &&
			(typeof frame.id === 'string' || typeof frame.id === 'number')
		) {
			project.client.answer(frame.id, { outcome: 'reject' })
		}
	}
	/** Explicit read-only Activity refresh; active runs retain their ordered event stream. */
	async refreshTasks(sessionId: string): Promise<void> {
		const session = this.session(sessionId)
		if (session.running || session.admitting || this.changingPlugins.has(sessionId)) return
		await this.readTasksSnapshot(session, true)
	}
	async jobs(sessionId: string): Promise<unknown> {
		const session = this.session(sessionId)
		if (session.projection.messages.length === 0 && !session.running) return []
		return jobRows(
			await session.client.request('namzu/jobs/list', {
				sessionId: session.runtimeSessionId,
			}),
		)
	}
	/**
	 * Where a conversation's window goes, from the engine that serves it. Null when the engine has
	 * not counted yet or cannot say; the ring still shows the total from the usage notices.
	 */
	async contextUsage(sessionId: string, detail?: unknown): Promise<ContextReport | null> {
		const session = this.session(sessionId)
		if (!session.client.supportsContextPanel()) return null
		if (session.view.palId || (session.view.harness && session.view.harness !== 'namzu'))
			return null
		if (detail !== undefined && detail !== 'summary' && detail !== 'full')
			throw new Error('Invalid context request.')
		const client = session.client
		const runtimeSessionId = session.runtimeSessionId
		const result = await client.request(
			CONTEXT_REQUEST,
			{ sessionId: runtimeSessionId, detail: detail ?? 'summary' },
			8_000,
		)
		if (this.session(sessionId) !== session || session.runtimeSessionId !== runtimeSessionId)
			return null
		return readContextReport(result)
	}
	agentSupport(sessionId: string): boolean {
		const session = this.session(sessionId)
		return (
			!session.view.palId &&
			(!session.view.harness || session.view.harness === 'namzu') &&
			session.client.supportsAgents()
		)
	}
	async listAgents(sessionId: string) {
		if (!this.agentSupport(sessionId)) throw new Error('Delegated work is unavailable.')
		const session = this.session(sessionId)
		return await session.client.request('namzu/agents/list', {
			sessionId: session.runtimeSessionId,
		})
	}
	async readAgent(sessionId: string, childSessionId: string, cursor?: number) {
		if (!this.agentSupport(sessionId)) throw new Error('Delegated work is unavailable.')
		const session = this.session(sessionId)
		return await session.client.request('namzu/agents/read', {
			sessionId: session.runtimeSessionId,
			childSessionId,
			cursor,
		})
	}
	async stopAgent(sessionId: string, childSessionId: string) {
		if (!this.agentSupport(sessionId)) throw new Error('Delegated work is unavailable.')
		const session = this.session(sessionId)
		return await session.client.request('namzu/agents/stop', {
			sessionId: session.runtimeSessionId,
			childSessionId,
		})
	}
	async readJob(sessionId: string, jobId: string): Promise<unknown> {
		const session = this.session(sessionId)
		if (typeof jobId !== 'string' || jobId.length > 400) throw new Error('Invalid job.')
		const result = (await session.client.request('namzu/jobs/read', {
			sessionId: session.runtimeSessionId,
			jobId,
		})) as {
			chunk: string
			droppedBytes: number
		}
		return jobTail(result.chunk, result.droppedBytes)
	}
	async stopJob(sessionId: string, jobId: string): Promise<void> {
		const session = this.session(sessionId)
		if (typeof jobId !== 'string' || jobId.length > 400) throw new Error('Invalid job.')
		await session.client.request('namzu/jobs/stop', {
			sessionId: session.runtimeSessionId,
			jobId,
		})
		this.backgroundWork.invalidate(sessionId)
		this.trackBackgroundWork(sessionId)
	}
	/** How many conversations have a reply running or waiting on the person right now. */
	runningReplies(): number {
		let count = 0
		for (const item of this.conversations.values()) if (item.running || item.admitting) count++
		return count
	}
	shutdownActivity(): { replies: number; backgroundJobs: number } {
		let backgroundJobs = 0
		for (const status of Object.values(this.backgroundWork.snapshot()))
			if (status.state === 'known' && status.runningCount > 0) backgroundJobs += status.runningCount
		return { replies: this.runningReplies(), backgroundJobs }
	}
	async close(): Promise<void> {
		this.closing = true
		this.stopPaneEvents?.()
		// Closing ends these replies; the next launch says so instead of a bare "Stopped.".
		for (const item of this.conversations.values())
			if (item.running && !item.view.palId) item.view.closedWhileRunning = true
		this.backgroundWork.close()
		await this.signInAttempts.close()
		this.configWatch?.close()
		this.configWatch = undefined
		for (const id of this.computerViewers.keys()) this.closePalComputerStream(id)
		const closing = await Promise.allSettled(
			[...this.ownedClients].map((client) => this.closeClient(client)),
		)
		const starting = await Promise.allSettled([
			...this.projectStarting.values(),
			...(this.registryStarting ? [this.registryStarting] : []),
		])
		if (this.ownedClients.size > 0) {
			throw new AggregateError(
				[...closing, ...starting]
					.filter((result) => result.status === 'rejected')
					.map((result) => result.reason),
				'Namzu couldn’t confirm that everything stopped. Try closing Namzu again.',
			)
		}
		this.registryClient = undefined
		this.persistDesktop()
		this.projects.clear()
		this.conversations.clear()
		this.attachmentFiles.clear()
		this.attachmentPreviews.clear()
		this.projectDrafts.clear()
	}
}

/** Files a file manager or version control adds on its own; they are not the person's work. */
const BACKGROUND_ENTRIES = new Set(['.git', '.DS_Store', 'desktop.ini', 'Thumbs.db'])

/** True when the folder holds nothing the person made: it is empty, or has only what the system adds. */
export async function folderHasNoWork(path: string): Promise<boolean> {
	try {
		const entries = await readdir(path)
		return entries.every((entry) => BACKGROUND_ENTRIES.has(entry))
	} catch {
		return false
	}
}
