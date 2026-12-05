import type {
	AcpSessionUpdate,
	AcpTask,
	PalAppearance,
	PalComputerControlState,
	PalComputerInput,
	ReasoningEffort,
	ReviewMode,
} from '@namzu/sdk'
import type { BackgroundWorkStatus, BackgroundWorkStatusEvent } from './background-work-protocol.js'
import type { BrowserPaneRequest, BrowserPaneState } from './browser-pane.js'
import type { CommitOutcomeView, CommitPreviewView, CommitRequestView } from './commit-protocol.js'
import type {
	ComputerAppsView,
	ComputerBackendView,
	ComputerFrameView,
} from './computer-protocol.js'
import type {
	EngineBrowserView,
	InstalledSkillsView,
	UserMcpServerChange,
	UserMcpServerResult,
	UserMcpServerView,
	UserMcpServersView,
} from './config-lists-protocol.js'
import type {
	ConfigSettingChange,
	ConfigSettingResult,
	ConfigSettingsView,
} from './config-settings-protocol.js'
import type { ContextReport } from './context-protocol.js'
import type {
	CustomEndpointAction,
	CustomEndpointCheck,
	CustomEndpointsView,
} from './custom-endpoint-protocol.js'
import type {
	MarketplaceAddView,
	MarketplaceAvailableView,
	MarketplaceListView,
	MarketplacePreviewView,
	MarketplaceRemoveView,
	MarketplaceReviewView,
	MarketplaceUpdateView,
	OpProgressView,
	PluginEnableView,
	PluginInstallView,
	PluginPlanView,
	PluginScope,
	PluginStageView,
	PluginUninstallView,
	PluginUpdateCheckView,
	PluginUpdateView,
	SkillCatalogView,
	SkillChange,
	SkillChangeView,
	SkillCreateView,
	SkillFileTextView,
	SkillFilesView,
	SkillInstallView,
	SkillPathChoiceView,
	SkillRemoveView,
	SkillScope,
	SkillStageView,
} from './customize-protocol.js'
import type { EngineDeliveryView } from './engine-delivery-protocol.js'
import type {
	EngineUpdateAnnouncement,
	EngineUpdateNotice,
	EngineUpdateRequest,
	EngineUpdateResult,
	EngineUpdatesState,
} from './engine-update-protocol.js'
import type { ExtensionPageEvent, PageBounds } from './extension-ui.js'
import type { ExtensionStateEvent } from './extensions-view.js'
import type { HooksReport } from './hooks-report.js'
import type { LimitsNotification } from './limits-protocol.js'
import type {
	SavedMemoriesView,
	SavedMemoryDetail,
	SavedMemoryOutcome,
	StandingInstructionsView,
} from './memory-protocol.js'
import type { ModelMemory, RememberedModel } from './model-memory.js'
import type { OutcomeNotice } from './outcome-protocol.js'
import type {
	PalCommunicationView,
	PalInboxView,
	PalPermissionChange,
	PalSubscriptionCreate,
	PalSubscriptionDisable,
} from './pal-communication-protocol.js'
import type { PalComputerSetupState } from './pal-computer-setup.js'
import type {
	PlanApprovalCard,
	QuestionItem,
	QuestionResponse,
	ScheduleReviewCard,
	SkillSaveCard,
} from './question-protocol.js'
import type {
	ScheduleActionAnswer,
	ScheduleActionName,
	ScheduleHistoryAnswer,
	ScheduleJobAnswer,
	ScheduleJobsView,
	ScheduleServiceAnswer,
} from './schedule-protocol.js'
import type {
	DataFolderKind,
	DesktopInfo,
	DesktopSettings,
	SettingsChangeResult,
	SettingsSection,
} from './settings-protocol.js'
import type { SidebarFilter, SidebarSectionId } from './sidebar-sections.js'
import type { SidebarSnapshot } from './sidebar-snapshot.js'
import type { SignInStart, SignInStatus } from './sign-in-protocol.js'
import type { TerminalTabView } from './terminal-tabs.js'
import type {
	TerminalAttachOptions,
	TerminalAttachView,
	TerminalAvailability,
	TerminalEvent,
	TerminalOpenRequest,
	TerminalOpenResult,
	TerminalShellChoice,
} from './terminal-view.js'
import type {
	UpdateInfo,
	UpdateInstallResult,
	UpdateState,
	UpdateUiBusy,
} from './update-protocol.js'
import type { UsageNotice } from './usage-protocol.js'
export type { PalComputerInput } from '@namzu/sdk'
import type {
	WorkspaceDropPosition,
	WorkspaceLayoutSnapshot,
	WorkspaceNode,
	WorkspaceWindowBounds,
} from './workspace-layout.js'

export interface WorkspaceView {
	windowId: string
	/** Includes uncommitted transfer preparation changes as well as layout revisions. */
	sequence: number
	/** Stable controller identity for the ordinary empty conversation before its first session. */
	homeGroupId: string
	layout: WorkspaceLayoutSnapshot
	/** Render-only destination. The source retains its writer lease until ready is acknowledged. */
	pendingTransfer?: {
		id: string
		tabId: string
		sourceWindowId: string
		destinationWindowId: string
		sourcePrepared: boolean
		previewRoot: WorkspaceNode
	}
	outgoingTransfer?: {
		id: string
		tabId: string
		destinationWindowId: string
		prepared: boolean
	}
	closingWindow?: { id: string; tabIds: string[] }
}
export type WorkspaceAction =
	| { kind: 'open'; tabId: string; groupId?: string }
	| { kind: 'cancel-transfer'; transferId: string }
	| { kind: 'cancel-close'; closeId: string }
	| { kind: 'focus'; groupId: string }
	| { kind: 'close'; groupId: string; tabId: string; remember?: true }
	| { kind: 'activate'; groupId: string; tabId: string }
	| { kind: 'reopen' }
	| {
			kind: 'move'
			tabId: string
			sourceGroupId: string
			sourceWindowId?: string
			targetWindowId: string
			targetGroupId: string
			position: WorkspaceDropPosition
			index?: number
			size?: { width: number; height: number }
	  }
	| { kind: 'resize'; splitId: string; ratio: number }
	| {
			kind: 'detach'
			tabId: string
			sourceGroupId: string
			bounds?: WorkspaceWindowBounds
	  }

export interface AttachmentView {
	id: string
	name: string
	kind: 'image' | 'text'
	size: number
	mediaType: string
	preview?: string
}
export interface AttachmentInput {
	name: string
	bytes: Uint8Array
}
export interface DesktopSendOptions {
	attachmentIds?: string[]
	/**
	 * Which stretches of the message were pasted, `[start, end)` in the text. The engine sets
	 * them apart from what the person typed; what the person sees does not change.
	 */
	pasted?: { start: number; end: number }[]
	effort?: ReasoningEffort
	speed?: 'fast' | 'ultrafast'
	permissionMode?: ReviewMode
	/**
	 * Hypermode for this conversation, from the effort panel: `true`/`false` is the person's choice,
	 * absent follows the engine's saved setting. Never saved to the settings file.
	 */
	hypermode?: boolean
}
/** What saving message settings answers: set only when the engine refused a mode change. */
export interface DraftSaveResult {
	/** Why the engine did not take the permission mode the person chose; the draft kept the one before. */
	permissionModeRefused?: string
}

/** A writer that has nothing to report resolves with nothing, as every one did before a mode could be refused. */
// biome-ignore lint/suspicious/noConfusingVoidType: a writer that resolves with nothing stays valid
export type DraftSaveAnswer = DraftSaveResult | void

export interface DraftSettings {
	/** The selected route still needs to be applied at the next idle send. */
	modelPending?: true
	/** `preset: 'default'` follows the engine's own default model as its catalogue changes. */
	choice?: {
		provider: string
		model: string
		label?: string
		preset?: 'default'
		/** The picker settled on this model by itself; it is saved but not remembered as a pick. */
		auto?: true
	}
	options?: Omit<DesktopSendOptions, 'attachmentIds'>
	/**
	 * Auto routing, as the person left it. `true`: they chose Auto. `false`: they picked a model by
	 * hand while Auto was available. Absent: follow what the conversation starts with. Not the same
	 * as `choice.auto`, which only says the picker settled on a model by itself.
	 */
	autoRouting?: boolean
}
export interface ComposerModelSettings {
	speedTiers?: readonly { tier: 'fast' | 'ultrafast'; cost: string }[]
	effortLevels?: readonly ReasoningEffort[]
	effortDefault?: ReasoningEffort
	/** Dynamic workflows are off in Settings, so the effort panel cannot turn hypermode on. */
	workflowsOff?: boolean
	/** The saved `hypermode` setting starts conversations in the mode (and workflows are on). */
	hypermodeDefault?: boolean
	notice?: string
}
export interface PluginInventoryView {
	/** Catalogue entries are distinct from installation locations. Absent means unavailable. */
	publicPlugins?: readonly {
		name: string
		version: string
		description: string
	}[]
	publicNotice?: string
	plugins: readonly {
		name: string
		version: string
		description: string
		scope: 'project' | 'user'
		status: string
		startupEnabled?: boolean
		startupError?: string
		/** What the manifest says the plugin brings; absent from an engine that predates it. */
		skills?: { name: string; description: string }[]
		servers?: { name: string }[]
		author?: string
		updatedAt?: string
		id?: string
		marketplace?: string
		layout?: 'common' | 'namzu'
		installed?: ('user' | 'project' | 'local')[]
		findings?: Record<string, number>
		updateKnown?: true
	}[]
	live: boolean
	canChange: boolean
	notice?: string
}

/** What happened to a removed project's entry in Namzu's trust list. */
export type ProjectUntrust =
	| { state: 'removed' | 'not-connected' | 'unsupported' }
	/** An ancestor folder is trusted, so this one still is until that entry goes. */
	| { state: 'still-trusted'; by: string }

export interface ProjectRemovalResult {
	projectId: string
	/** Conversations whose tabs were closed with the project. */
	sessionIds: string[]
	trust: ProjectUntrust
	/**
	 * Main's one-time proof, valid for a few minutes in this window, that the person just
	 * removed this folder: `restoreProject` takes it to add the folder back.
	 */
	readdToken?: string
}

/** Why a folder needs an explicit in-app confirmation before it is trusted. */
export type BroadFolderKind = 'drive' | 'home' | 'system'

export interface ProjectView {
	id: string
	path: string
	name: string
	trusted: boolean
	status: 'connecting' | 'ready' | 'error'
	error?: string
	palId?: string
	/**
	 * Auto (`classify`) and Full access (`bypass`), whichever of them this project's engine
	 * lets a conversation use (its settings can close either). Absent: an older engine that
	 * did not say, so the composer keeps offering both. An empty list: it closes both.
	 */
	permissionModes?: ('bypass' | 'classify')[]
	/** App-created ordinary chat context, not a user project or Pal workspace. */
	isChat?: boolean
	/**
	 * The folder is gone (moved, renamed or deleted). The project stays listed, without a
	 * connection, so the person can point Namzu at the new place (`locateProject`) or remove it.
	 */
	missing?: true
	/** The folder held nothing the person made when the project connected: a project to start from scratch. */
	emptyFolder?: true
	/**
	 * Present only on the answer to a pick or a trust request for a broad folder: it was
	 * not trusted, and `token` is the one-time proof to send back to `trustProject`.
	 */
	broadFolder?: { kind: BroadFolderKind; token: string }
	/**
	 * Present on the answer to a pick or a trust request when the folder holds settings that
	 * run code on their own: it was not trusted, `found` names what main saw, and `token` is
	 * the one-time proof to send back (`trustFolder` for a pending pick, else `trustProject`).
	 */
	riskySettings?: {
		found: string[]
		/** The commands, servers or names behind some of `found`, for the dialog's Details. */
		details?: { label: string; lines: string[] }[]
		/** The engine could not list the folder's hooks, so `found` may leave some out. */
		incomplete?: true
		token: string
	}
	/**
	 * The folder was trusted but its automatic settings changed since (hooks, servers, plugins,
	 * commands…). It is treated as untrusted until the person confirms; `trust` clears this.
	 */
	settingsChanged?: string[]
	/**
	 * The connection to Namzu dropped while the project was open. The conversation stays on
	 * screen; `reconnecting` is true while Namzu is already trying again on its own.
	 */
	lost?: true
	reconnecting?: true
	/**
	 * A picked folder that is not in the app yet: only `trustFolder` adds it. It carries either
	 * `broadFolder` or `riskySettings`, whose token is what `trustFolder` takes.
	 */
	pending?: true
	/** The picked folder was already one of the projects: it is opened as it is, with no new trust prompt. */
	alreadyAdded?: true
}
/** The unread conversations and which change of the set this is; a higher `sequence` is newer. */
export interface ConversationUnreadView {
	ids: string[]
	sequence: number
}
export interface ConversationView {
	canDeleteArchived?: boolean
	id: string
	projectId: string
	title: string
	updatedAt: string
	palId?: string
	harness?: 'namzu' | 'codex-cli' | 'claude-code'
	/** Host-authored prelude from the durable claim's original profile revision. */
	palGreeting?: { id: string; text: string }
	/** Desktop-local: pinned conversations lead their lists. */
	pinned?: true
	/** Desktop-local: the window was closed while a reply was running, so that reply never finished. */
	closedWhileRunning?: true
	/**
	 * Main knows the conversation holds a reply a person could read: true to the log across a
	 * restart, and set when a turn ends with one. A window that has not loaded the conversation
	 * reads this instead of a thread it does not have.
	 */
	replied?: true
}
/** Repository facts for a trusted project; `branch` is null on a detached head. */
/** The pull request of a project's branch, when the machine can say; otherwise there is nothing to show. */
export interface ProjectPrView {
	number: number
	url: string
	review: 'approved' | 'changes' | 'pending' | 'merged' | 'draft'
}
/** Where a tool server is defined. */
export type McpServerOrigin = 'your-config' | 'this-project' | 'project-file' | 'plugin'
/**
 * `idle`: set up and approved, and no conversation has started it yet. `needs-setup`: a plugin's
 * server that cannot start until a variable it names is set (`reason` says which).
 */
export type McpServerState = 'connected' | 'waiting' | 'failed' | 'idle' | 'needs-setup'
export interface McpServerView {
	needsAuthorization?: boolean
	hasSignIn?: boolean
	name: string
	origin: McpServerOrigin
	state: McpServerState
	/** The plugin it comes from; only on origin `plugin`. */
	plugin?: string
	/** Why it failed or needs setup; only on `failed` and `needs-setup`. */
	reason?: string
	/** The command name or web address it uses; never its arguments or secrets. */
	detail?: string
	/** Only on `waiting`: what an approval is bound to, handed back with the approval. */
	fingerprint?: string
	/** Only on a plugin's `waiting` server: the environment variables its headers will send. */
	sends?: string[]
}
export interface McpServersView {
	actionsSupported?: boolean
	servers: McpServerView[]
	/** Set when the project's settings could not be read. */
	error?: string
}
/**
 * What runs by itself, as the engine reads it. `own` is true when no folder is open and the answer
 * is about the person's own (user-level) hooks.
 */
export interface HooksView {
	report: HooksReport
	own: boolean
}
/** A conversation whose replies or tool output contain the search text. */
export interface ConversationSearchHit {
	projectId?: string
	archived?: boolean
	conversationId: string
	excerpt: string
}
export interface ProjectGitView {
	branch: string | null
	subject: string | null
}
export interface HarnessView {
	selected: 'namzu' | 'codex-cli' | 'claude-code'
	locked: boolean
	engines: {
		id: HarnessView['selected']
		label: string
		available: boolean
		notice?: string
	}[]
	/** What engine starts cost since the last report; the main process records it, the UI ignores it. */
	timings?: EngineTimingReport[]
}
/** What starting an external engine cost, in milliseconds. A step that did not run is absent. */
export interface EngineTimingReport {
	engine: 'codex-cli' | 'claude-code'
	operation: 'open' | 'models'
	timings: {
		spawnMs?: number
		initializeMs?: number
		modelListMs?: number
		totalMs: number
		reused?: boolean
	}
}
export interface SideChatRequest {
	requestId: string
	question: string
	turns: readonly Pick<ChatMessage, 'role' | 'text'>[]
	history: readonly Pick<ChatMessage, 'role' | 'text'>[]
}
export interface ForkPrompt {
	/** Position among displayed user messages. */
	userOrdinal: number
	messageId: string
}

export type ForkedConversation = ConversationView & { composerText?: string }

export interface ChatMessage {
	/** First host observation or durable journal time; absent when timing is unknown. */
	time?: { at: number; source: 'host' | 'journal' }
	role: 'user' | 'assistant'
	text: string
	messageId?: string
	textPartId?: string
	phase?: 'commentary' | 'final_answer'
	status?: 'pending' | 'completed'
	stopReason?: import('@namzu/sdk').MessageStopReason
	attachments?: AttachmentView[]
}
export interface ProviderView {
	available: {
		id: string
		label: string
		defaultModel: string
		/** An external engine's installed build; a stored model list is keyed by it. */
		identity?: string
		/** Free models with no key: usable, but not a connection a person set up. */
		anonymous?: true
		/** How Namzu found it: a sign-in or key already on this computer, a local server, or the free models. */
		via?: 'sign-in' | 'key' | 'local' | 'free'
	}[]
	/** `automatic`: nothing was saved, so this is what Namzu found and picked by itself. */
	selected: { id: string; model?: string; automatic?: true } | null
	/**
	 * Present only when Auto (Namzu picks a model for each task) is available: the user config has a
	 * `routing` block, and the conversation is not a Pal's or an external engine's. `active` is
	 * whether Auto is what this conversation runs on now.
	 */
	auto?: { active: boolean }
}
/** One provider in Settings ▸ Models. Never carries a key. */
export interface ProviderConnectionView {
	canSignIn?: boolean
	id: string
	label: string
	/** `free` is the keyless free tier: offered, not a connection. */
	state: 'connected' | 'free' | 'not-connected' | 'unknown'
	how?:
		| 'environment'
		| 'saved-key'
		| 'claude-sign-in'
		| 'codex-sign-in'
		| 'gemini-sign-in'
		| 'namzu-sign-in'
		| 'opencode-key'
		| 'local'
		| 'free'
	/** The environment variable's name that supplied the key; never its value. */
	envName?: string
	canSaveKey: boolean
	/** A pasted key Namzu holds, which Remove deletes. */
	hasSavedKey: boolean
	help?: string
}
/**
 * `unchecked` means the provider offers no cheap check; `quota`, `busy`, `down` and `no-answer`
 * say why a check learned nothing.
 */
export type ProviderTestResult =
	| 'ok'
	| 'rejected'
	| 'unchecked'
	| 'missing'
	| 'quota'
	| 'busy'
	| 'down'
	| 'no-answer'

export interface ModelCatalogueView {
	/** `default` marks this engine's own recommended default model. */
	models: {
		id: string
		label: string
		note?: string
		default?: true
		/** The source itself calls this model current (an engine's own alias or default), not an older release. */
		current?: true
		/** Zen only: `free` is a stated 0/0 price, `key` a stated non-zero one; absent when no price is published. */
		group?: 'free' | 'key'
		/** Tokens the model's context holds, when its source published a window; absent when unknown. */
		contextWindow?: number
		/** USD per million input and output tokens, when its source published them; 0 and 0 is free, absent is unknown. */
		inputPrice?: number
		outputPrice?: number
		/** ISO time main first saw this id in a list it had already stored; absent when unknown. */
		firstSeen?: string
	}[]
	notice: string | null
	/** Epoch milliseconds of the read behind a stored list; absent on a live read. */
	fetchedAt?: number
	/** What the engine start behind a live read cost; the main process records it. */
	timings?: EngineTimingReport[]
}
/** What the File menu's tab entries ask a window to do. */
export type TabCommand = 'close' | 'next' | 'previous'
export interface PalView {
	id: string
	name: string
	purpose: string
	revision: number
	workspace: string
	model: { provider: string; model: string } | null
	appearance?: PalAppearance
	paused: boolean
	createdAt: string
	updatedAt: string
}
export interface PalInput {
	name: string
	purpose?: string
	model?: PalView['model']
	appearance?: PalAppearance
}
/**
 * A create carries the id of the attempt. The same id sent twice (a double click, a retry) makes
 * one Pal and returns it both times.
 */
export interface PalCreateInput extends PalInput {
	requestId?: string
}
export interface PalChanges extends PalInput {
	paused?: boolean
}
/**
 * What waits in a Pal's inbox for the person's go. `waiting` offers "Start"; `reading` means a run
 * is reading the messages now; `failed` carries plain words and offers Retry.
 */
export interface PalInboxStartView {
	v: 1
	palId: string
	waiting: number
	state: 'empty' | 'waiting' | 'reading' | 'failed'
	message?: string
}
export interface HumanComputerView {
	name: string
	platform: 'win32' | 'darwin' | 'linux' | 'other'
}
export interface PalComputerView {
	control?: PalComputerControlState
	status: 'stopped' | 'ready' | 'unavailable'
	requiresStop?: boolean
	notice?: string
	environmentId?: string
	generation?: string
}
export interface PalScreenView {
	source: string
	width: number
	height: number
}
/** A native, read-only viewer ticket. The guest allocation credential stays in main. */
export interface PalComputerStreamView {
	id: string
	url: string
	width: number
	height: number
	generation: string
}
export interface JobView {
	id: string
	command: string
	status: string
	startedAt: number
	/** When the job ended (epoch milliseconds); absent while it runs, and from an older engine. */
	completedAt?: number
	exitCode?: number
	/** Termination is unconfirmed; the job remains owned and running. */
	recoveryRequired?: boolean
	/** Safe registry diagnostic; never the process provider's raw error. */
	stopError?: string
	/** A monitor watches a command's output and reports each line; it is not a shell the person runs. */
	kind?: 'monitor'
	/** What a monitor watches, in the model's words; the row shows it as the label. */
	description?: string
	/** Why a monitor ended without being stopped by the person. */
	stopReason?: 'expired' | 'too_much_output' | 'stopped'
}
export interface QueuedMessageView {
	id: string
	prompt: string
	attachments?: AttachmentView[]
	effort?: ReasoningEffort
	permissionMode?: DesktopSendOptions['permissionMode']
}
/** The file change a pending edit or write would make, worked out by the CLI. `before: null` is a new file. */
export interface PermissionPreview {
	path: string
	before: string | null
	after: string
	truncated?: boolean
	/** The engine's own count of the whole change, when it sends one; a cut preview cannot give it. */
	added?: number
	removed?: number
}
export interface PermissionView {
	id: string
	sessionId: string
	projectId: string
	calls: {
		id: string
		name: string
		input: unknown
		isDestructive: boolean
		/** Absent for other tools and for engines that send none. */
		preview?: PermissionPreview
		/**
		 * Set by the agent on a call it asks about every time, whatever the person said before:
		 * a run outside the sandbox, a path outside the project or a protected one, a catastrophic
		 * removal, a program nobody can name, a tool or rule that always needs a person, the first
		 * look at the screen. Absent on an ordinary call and from an agent that sends none.
		 */
		alwaysAsk?: true
		/**
		 * For a `computer_use` call, when the agent could tell: the application it works on, and
		 * why it should be asked about even where that application was allowed (it closes, deletes,
		 * sends or submits).
		 */
		computer?: { app?: string; apps?: string[]; consequence?: string; browserAsk?: string[] }
		/**
		 * For a call that changes one of the person's settings: the setting's name and the old and
		 * new value in the words Settings uses. The card shows these instead of the call's input.
		 */
		settingChange?: { setting: string; from: string; to: string }
	}[]
	/**
	 * Set by this application on a request that asks whether Namzu may use these applications in
	 * this conversation, instead of asking about one action. "Allow" (`approve_all`) allows them for
	 * the conversation, "Allow once" (`approve`) answers this action only, and No refuses.
	 */
	appRequest?: { apps: string[]; browser?: true }
	/**
	 * Set by this application on a request that is a question the agent put to the person: the
	 * card offers the choices and answers with `answerQuestion`, never with `respondPermission`.
	 * Its one call is named for the question tool, so the status mark reads it as "Question waiting".
	 */
	question?: { questions: QuestionItem[] }
	/**
	 * Set with `question` on the request that asks whether to save a skill the agent drafted: the
	 * card shows the file and answers with `answerQuestion` (`user`, `project` or `cancel`).
	 */
	skillSave?: SkillSaveCard
	/**
	 * Set with `question` on the request that asks whether to create or change a scheduled task the
	 * agent proposed: the card shows the whole job and answers with `answerQuestion` (`create` or
	 * `save`, or `cancel`). Nothing is saved until the person presses Confirm.
	 */
	scheduleReview?: ScheduleReviewCard
	planApproval?: PlanApprovalCard
}
/**
 * Reject carries the person's note to the model (`feedback`) and, apart from any wrapper, as they wrote it (`note`) for the record; approve carries nothing.
 * `approve_all` allows this request and every later ordinary one in the same conversation (the agent's own latch), so a card offers it only where that is safe. The agent still asks about a call it marks `alwaysAsk`, and an `approve_all` given to a request holding one approves only that request.
 */
export type PermissionResponse =
	| { outcome: 'approve'; feedback?: undefined }
	| { outcome: 'approve_all'; feedback?: undefined }
	| { outcome: 'reject'; feedback?: string; note?: string }
export type WindowMenu = 'edit' | 'view' | 'window'
/** One entry of a window menu as the main process's application menu holds it, in its order. */
export interface WindowMenuEntry {
	/** `<menu>/<index>`: what `runWindowMenuItem` takes. Empty for a separator. */
	id: string
	kind: 'item' | 'checkbox' | 'separator'
	label: string
	/** The shortcut in Electron's spelling, for example `CmdOrCtrl+Z`. */
	accelerator?: string
	enabled: boolean
	checked?: boolean
}
export type WindowMenuModel = Record<WindowMenu, WindowMenuEntry[]>
export type WindowAppearance = 'light' | 'dark'
export interface WindowChrome {
	platform: 'darwin' | 'win32' | 'linux' | 'other'
	height: 36
}
export interface DesktopTurnRetry {
	turnId: string
	checkpointId: string
	/** The provider and model the turn stopped on; Try again runs on the model selected now. */
	original?: { provider: string; model: string }
}
/**
 * A turn a tool paused because it needs the person (a sign-in, a check on a page, a second factor).
 * It waits for nothing else: Continue resumes it from its checkpoint, Stop closes it, and a new
 * message moves on without it. `window` says whether the browser the agent drives has a window.
 */
export interface DesktopTurnHandoff {
	turnId: string
	checkpointId: string
	/** What the tool said the person has to do. */
	reason: string
	tool?: string
	cause?: string
	origin?: string
	profile?: string
	/** What opens a window to do it when the browser has none. */
	loginCommand?: string
	/** `pane`: the page is a tab in the Browser pane, so there is no separate window or login command. */
	window?: 'visible' | 'none' | 'pane'
	/** With `window: 'pane'`: the Browser pane tab the person has to act in; absent, the first agent tab. */
	tabId?: string
}
export interface DesktopRetryStatus {
	retry?: DesktopTurnRetry
	handoff?: DesktopTurnHandoff
	notice?: string
	/**
	 * The turn stopped on a provider failure and waits for no decision: sending a new message closes it
	 * first (as "Continue without this reply" does) and runs on the model selected now.
	 */
	closable?: true
	/** A repeat is a new request; what one earlier request cost is still unknown. */
	unknownUsage?: number
}
/** What undoing a reply stands at; read from the CLI's file history, never kept by the UI. */
export type DesktopUndoState = 'applied' | 'undone' | 'partially_undone' | 'none' | 'expired'
export type DesktopUndoSkipReason = 'too-large' | 'outside-cwd' | 'sandbox' | 'snapshot-failed'
export interface DesktopUndoSkipped {
	path: string
	reason: DesktopUndoSkipReason
}
export interface DesktopTurnUndo {
	redoAvailable?: true
	turnId: string
	status: DesktopUndoState
	files: number
	/** Of those files, how many the reply created (files, never lines). */
	created: number
	/** Of those files, how many the reply deleted (files, never lines). */
	deleted: number
	/** Some command or delegated work could not be tracked. */
	uncoveredShell: boolean
	skipped: DesktopUndoSkipped[]
	/** Host clock of an undo this window observed; absent after a cold reopen. */
	undoneAt?: number
}
export type DesktopUndoAction = 'restore' | 'delete' | 'noop' | 'conflict'
export type DesktopUndoConflictReason =
	| 'drifted'
	| 'later-reply'
	| 'unavailable'
	| 'symlink'
	| 'outside-cwd'
export interface DesktopUndoFile {
	turnId: string
	path: string
	rel: string
	action: DesktopUndoAction
	source?: 'shell' | 'child'
	reason?: DesktopUndoConflictReason
	blockedBy?: string[]
}
export interface DesktopUndoPreview {
	turnId: string
	status: 'applied' | 'undone' | 'partially_undone'
	/** Names the plan the operator saw; an undo of any other plan is refused and re-planned. */
	planToken: string
	files: DesktopUndoFile[]
	skipped: DesktopUndoSkipped[]
	uncoveredShell: boolean
	laterTurnsOnSameFiles: string[]
}
export type DesktopUndoFileResult = 'restored' | 'removed' | 'skipped' | 'failed' | 'noop'
export interface DesktopUndoOptions {
	redo?: boolean
	/** Per path: skip (the default) or keep a copy of the file as it is now, then restore. */
	resolutions?: Record<string, 'skip' | 'keep_copy'>
	alsoUndoLater?: boolean
}
export interface DesktopUndoResult {
	turnId: string
	/** `plan-changed` means nothing was written and `replan` is what to show instead. */
	status: 'applied' | 'undone' | 'partially_undone' | 'plan-changed'
	files: Record<string, DesktopUndoFileResult>
	later?: Record<string, Record<string, DesktopUndoFileResult>>
	copies?: { path: string; sha256: string }[]
	replan?: DesktopUndoPreview
}
/** Empty paths mean the filesystem did not identify a file, or watching is unavailable. */
export type ProjectFilesChanged = {
	kind: 'project-files-changed'
	projectId: string
	paths: string[]
}
export type TurnPromptKind = 'approval' | 'question' | 'plan' | 'consent'

export interface TurnLedgerView {
	phase: 'idle' | 'running' | 'waiting' | 'settling' | 'stopping' | 'lost'
	rows: {
		id: string
		text: string
		files: Omit<AttachmentView, 'preview'>[]
		options?: Omit<DesktopSendOptions, 'attachmentIds'>
		createdAt: number
		delivery: 'steer' | 'queue'
		state: 'waiting' | 'delivering' | 'delivered' | 'parked' | 'unverified'
	}[]
	prompts: { promptId: string; kind: TurnPromptKind; state: 'open' | 'sending' }[]
}

export type DesktopEvent = (
	| ProjectFilesChanged
	| BackgroundWorkStatusEvent
	| {
			kind: 'prompt'
			sessionId: string
			prompt: string
			repeatFailed?: true
			messageId?: string
			attachments?: AttachmentView[]
	  }
	| {
			kind: 'update'
			projectId: string
			sessionId: string
			update: AcpSessionUpdate
	  }
	| { kind: 'permission'; request: PermissionView }
	| { kind: 'task'; sessionId: string; task: AcpTask; deleted?: true }
	/** How full the conversation is and whether it is being compacted; see `UsageNotice`. */
	| ({ kind: 'usage' } & UsageNotice)
	/** What each provider in use says about its account; see `LimitsNotification`. Account data, kept in memory. */
	| { kind: 'limits'; limits: LimitsNotification }
	/** Which phase a long marketplace or plugin step (one the app named with an `opId`) is in. */
	| ({ kind: 'op-progress' } & OpProgressView)
	/** What a finished turn changed and what checked it; see `OutcomeNotice`. */
	| ({ kind: 'outcome' } & OutcomeNotice)
	/** What the engine is waiting on between steps. */
	| {
			kind: 'activity'
			sessionId: string
			phase: 'model' | 'computer-start' | 'preparing'
			at: number
	  }
	/** What the model saw after a computer action, small, with where a click landed. */
	| { kind: 'computer-backend'; sessionId: string; backend: ComputerBackendView }
	| { kind: 'computer-frame'; sessionId: string; frame: ComputerFrameView }
	/** The applications this conversation has allowed and the ones it has used. */
	| ({ kind: 'computer-apps'; sessionId: string } & ComputerAppsView)
	| { kind: 'tasks'; sessionId: string; tasks?: AcpTask[]; notice?: string }
	| { kind: 'permission-cleared'; sessionId: string; requestId?: string }
	/** Display-only retirement; admitted, queued and retry file bytes are unchanged. */
	| {
			kind: 'attachment-previews-evicted'
			sessionId: string
			attachmentIds: string[]
	  }
	| ({ kind: 'retry-status'; sessionId: string } & DesktopRetryStatus)
	| { kind: 'retry'; sessionId: string; turnId: string }
	| { kind: 'turn-state'; sessionId: string; ledger: TurnLedgerView }
	/**
	 * The paused turn was closed without being repeated; the conversation takes new messages.
	 * `withdrawn` means its message went back to the message box, so nothing of the turn stays in
	 * the transcript; without it the turn stays, marked as one the person went on without.
	 */
	| { kind: 'turn-closed'; sessionId: string; withdrawn?: true }
	| { kind: 'undo-status'; sessionId: string; turns: DesktopTurnUndo[] }
	| {
			kind: 'state'
			sessionId: string
			running: boolean
			liveInputSupported?: boolean
			retryLastTurnUnavailable?: string
			queued: string[]
			queuedItems?: QueuedMessageView[]
			error?: string
			/** The connection came back: drop the error that said it was lost. */
			clearError?: true
			/** Actual first-prompt preflight recovery; never overwrites a newer authored edit. */
			restoredDraft?: string
	  }
	| {
			kind: 'live-input'
			sessionId: string
			inputId: string
			prompt: string
			status: 'pending' | 'delivered' | 'unknown' | 'queued'
	  }
	| { kind: 'connection'; project: ProjectView }
	| { kind: 'project-request-timeout'; projectId: string; projectName: string }
	| { kind: 'workspace'; view: WorkspaceView }
	/** The terminal tabs changed (one added, ended, renamed, closed or its badge moved). */
	| { kind: 'terminals'; terminals: TerminalTabView[] }
	/** The saved preferences changed; every window follows. */
	| { kind: 'settings'; settings: DesktopSettings }
	/** The native menu or a shortcut asked for Settings; only the focused window gets it. */
	| { kind: 'open-settings'; section?: SettingsSection }
	/** A File menu tab entry (Close tab, Next tab, Previous tab); only the focused window gets it. */
	| { kind: 'tab-command'; command: TabCommand }
	/** A system notification was clicked: show this conversation; only the focused window gets it. */
	| { kind: 'show-conversation'; sessionId: string }
	/** A global shortcut left something for the window to pick up (`takePendingEntries`). */
	| { kind: 'pending-entry' }
	| { kind: 'project-removed'; projectId: string; sessionIds: string[] }
	/** A stored model list was refreshed and its rows differ; the next read returns the new rows. */
	| { kind: 'model-catalogue-updated'; engine: string; provider: string }
	/** An extension's state or its always-visible mark changed (from the engine that runs it). */
	| ({ kind: 'extensions-state' } & ExtensionStateEvent)
	/** An extension's page stopped, or asked Namzu to open one of Namzu's own screens about it. */
	| ({ kind: 'extension-page' } & ExtensionPageEvent)
	/** A key was saved or removed: every window re-reads which providers can answer. */
	| { kind: 'providers-changed' }
	/** The engine's config file changed on disk (an edit elsewhere or a save here): Settings reads it again. */
	| { kind: 'config-file-changed' }
	| {
			kind: 'pal-deleted'
			palId: string
			projectIds: string[]
			sessionIds: string[]
	  }
	| { kind: 'conversation-updated'; sessionId: string; view: ConversationView }
	/**
	 * The conversations with a finished turn nobody has looked at, whole each time. Main owns the
	 * set; `sequence` grows with every change, so a window keeps only the newest answer it saw.
	 */
	| { kind: 'unread'; ids: string[]; sequence: number }
	| {
			kind: 'conversation-removed'
			sessionId: string
			projectId: string
			archived: boolean
	  }
) & { readonly revision?: number; readonly at?: number }
/** One changed file of a project working tree. */
export interface ProjectChangeFile {
	path: string
	status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'binary'
	added: number
	removed: number
	/** Previous path when `status` is 'renamed'. */
	oldPath?: string
	/** Set on a renamed file whose content is not text. */
	binary?: true
	/** With whitespace hidden, a file whose only changes were whitespace. */
	whitespaceOnly?: true
}

/** The working-tree changes of a project; `truncated` when a cap was hit. */
export interface ProjectChangesView {
	files: ProjectChangeFile[]
	truncated: boolean
}

/** Both sides of one changed file; a null side means the file is absent there. */
export interface ProjectDiffView {
	before: string | null
	after: string | null
	binary: boolean
	truncated: boolean
}

/** What a Changes pane compares the working tree with, or looks at. */
export type ProjectCompareBase =
	| { kind: 'head' }
	| { kind: 'branch'; ref: string }
	| { kind: 'commit'; sha: string }

export type ProjectCompareRequest =
	| { op: 'branches' }
	| { op: 'commits' }
	| { op: 'resolve'; base: ProjectCompareBase }
	| { op: 'changes'; base: ProjectCompareBase; hideWhitespace?: boolean }
	| { op: 'diff'; base: ProjectCompareBase; path: string }

export type ProjectCompareReply =
	| {
			op: 'branches'
			current: string | null
			defaultBranch: string | null
			branches: { name: string; remote: boolean }[]
	  }
	| {
			op: 'commits'
			commits: { sha: string; short: string; subject: string }[]
			/** All commits behind HEAD, for "n older commits not shown". */
			total: number
	  }
	| { op: 'resolve'; exists: boolean; parent?: string | null }
	| ({ op: 'changes' } & ProjectChangesView)
	| ({ op: 'diff' } & ProjectDiffView)
	/** A git read ran past its bound: an expected answer for a big repository or a busy machine. */
	| { op: 'slow' }

/** One entry of a project directory listing. */
export interface ProjectFileEntry {
	name: string
	/** Project-relative, '/' separated. */
	path: string
	kind: 'file' | 'directory'
}
export interface ProjectFileContent {
	path: string
	size: number
	kind: 'text' | 'image' | 'binary' | 'too-large'
	/** Text up to 2 MiB, strict UTF-8. */
	text?: string
	/** Revision of editable project text. */
	revision?: string
	/** Sniffed raster image up to 4 MiB as a data: URL. */
	image?: string
	/** Markdown only, parsed with yaml in main. */
	frontmatter?: { key: string; value: string }[]
	/** Markdown body without the frontmatter block. */
	markdown?: string
}
export type ProjectFileWriteResult = { kind: 'saved' } | { kind: 'conflict'; revision: string }

export interface ProjectLinkResolution {
	ref: string
	path?: string
	line?: number
}
/**
 * What main knows before the page paints, read once through a synchronous preload call. It is
 * seed data only: every field is replaced by the asynchronous read that follows, and a window
 * that gets no snapshot works exactly as before.
 */
export interface DesktopBoot {
	settings: DesktopSettings
	workspace: WorkspaceView
	/** Saved projects not yet connected read as `connecting`; ids match the ones that connect. */
	projects: ProjectView[]
	/** The saved views of the conversations that are open as tabs in this window. */
	conversations: ConversationView[]
	/** True for a window created by this app start, once; false for one opened later or reloaded. */
	launch: boolean
	/** How the sidebar looked when the app last closed, for its first frame only; absent on a fresh profile. */
	sidebar?: SidebarSnapshot
	/** The sections the person folded, so the first frame already shows them folded. */
	collapsedSections?: SidebarSectionId[]
	sidebarFilter?: SidebarFilter
	/**
	 * One plain sentence about files this start set aside because they were damaged. It is handed
	 * to every window, including one reloaded after a crash, until a window acknowledges it.
	 */
	notice?: { id: string; text: string }
}

/** What a card shows about a made file besides its name. */
export interface SessionOutputDetail {
	path: string
	size?: number
	missing?: true
	preview?: string
}

/**
 * The interface state main keeps for the window (layout, panes, collapsed sections). `snapshot` is
 * read synchronously before the first paint; writes are fire and forget.
 */
export interface ViewStateBridge {
	/** Everything stored, as plain strings; absent when main did not answer. */
	readonly snapshot?: Record<string, string>
	/** Hands over what `localStorage` held before this store existed; main answers what may be deleted. */
	importLegacy(entries: Record<string, string>): {
		snapshot: Record<string, string>
		deletable: string[]
	} | null
	set(key: string, value: string): void
	remove(key: string): void
	/** Another window changed a key; `value` is null for a removal. Returns the way to stop listening. */
	onChange(listener: (change: { key: string; value: string | null }) => void): () => void
}

export interface DesktopApi {
	/** The pre-paint snapshot; absent when main did not answer. */
	readonly boot?: DesktopBoot
	/** The window's saved interface state. */
	readonly viewState?: ViewStateBridge
	/** Open a user-selected HTTP(S) source in the system browser. */
	openExternal?(url: string): Promise<void>
	/** Explicit plain-text copy; bounded to 4 MiB UTF-8 and never truncated. */
	copyText?(text: string): Promise<void>
	/** The visible project's folders to watch in this window. An absent project clears the watch. */
	watchProjectFiles?(projectId?: string, folders?: readonly string[]): Promise<void>
	pasteTerminal?(): Promise<void>
	/** One directory of a project, ignored paths hidden; `dir` '' is the root. */
	listProjectDirectory?(projectId: string, dir: string): Promise<ProjectFileEntry[]>
	/** Every project path for quick open; `truncated` when a cap was hit. */
	projectFileIndex?(projectId: string): Promise<{ paths: string[]; truncated: boolean }>
	/** A project file as text, image or a size/binary verdict. */
	readProjectFile?(projectId: string, path: string): Promise<ProjectFileContent>
	writeProjectFile?(
		projectId: string,
		path: string,
		contents: string,
		expectedRevision: string,
	): Promise<ProjectFileWriteResult>
	/**
	 * A file this conversation's turns wrote, or one inside its work folder, for the preview pane.
	 * The host decides what may be read; any other path is refused in plain words.
	 */
	readSessionOutput?(sessionId: string, path: string): Promise<ProjectFileContent>
	/**
	 * The Browser pane's pages for a conversation. The host owns the pages; this asks it to open,
	 * navigate, go back, place the active page in a rectangle of the window, and so on, and
	 * answers with the pages as they now are.
	 */
	browserPane?(sessionId: string, request: BrowserPaneRequest): Promise<BrowserPaneState>
	onBrowserEvent?(listener: (state: BrowserPaneState) => void): () => void
	/** Holds the computer awake for one conversation while on; with no `on`, only reads. */
	keepAwake?(sessionId: string, on?: boolean): Promise<boolean>
	/** Opens such a file in the default browser (a web page only) or shows it in its folder. */
	openSessionOutput?(
		sessionId: string,
		path: string,
		target: 'browser' | 'file-manager' | 'system',
	): Promise<void>
	/** Size and a one-line start for each file a conversation made, for its cards. */
	describeSessionOutputs?(sessionId: string, paths: string[]): Promise<SessionOutputDetail[]>
	/** Result files a turn made by running something, with the turn; empty when none were found. */
	madeSessionFiles?(sessionId: string): Promise<{ path: string; turn: number }[]>
	/**
	 * Saves a copy of such a file where the person chooses, in the system's save dialog. `saved` is
	 * false when they closed the dialog.
	 */
	saveSessionOutput?(sessionId: string, path: string): Promise<{ saved: boolean }>
	/** Working-tree changes; null when not a git repository, untrusted or unavailable. */
	projectChanges?(projectId: string): Promise<ProjectChangesView | null>
	/** Before and after text of one changed file. */
	projectDiff?(projectId: string, path: string): Promise<ProjectDiffView>
	/** Branches, commits and changes against a branch's fork point or a commit; null without a repository. */
	projectCompare?(
		projectId: string,
		request: ProjectCompareRequest,
	): Promise<ProjectCompareReply | null>
	/** Which reply references name real project files, and at which line. */
	resolveProjectLinks?(projectId: string, refs: string[]): Promise<ProjectLinkResolution[]>
	/** Open a project path in an editor, the file manager or a terminal. */
	openProjectPath?(
		projectId: string,
		path: string,
		target: 'editor' | 'file-manager' | 'terminal',
		line?: number,
	): Promise<void>
	/** Editors found on this machine. */
	projectEditors?(): Promise<{ id: 'vscode' | 'cursor'; label: string }[]>
	/** Archived conversations of a project. */
	archivedConversations?(projectId: string, offset?: number): Promise<ConversationView[]>
	openArchivedConversation?(sessionId: string): Promise<{
		title: string
		thread: import('./projection.js').ThreadState
	}>
	deleteConversation?(sessionId: string): Promise<void>
	/** Bring an archived conversation back into the catalogue. */
	restoreConversation?(sessionId: string): Promise<ConversationView>
	/**
	 * The head of a public HTTPS page a reader is looking at. `null` means no
	 * details for this link — refused, not HTML, unreachable or too slow — and
	 * never carries a reason, so no page text or address reaches diagnostics.
	 */
	linkPreview?(url: string): Promise<import('./link-preview-protocol.js').LinkPreviewPage | null>
	/** A sniffed raster image as a `data:` URL, or `null`. */
	linkPreviewImage?(
		url: string,
		kind: import('./link-preview-protocol.js').LinkPreviewImageKind,
	): Promise<string | null>
	localSpeechState?(): Promise<import('./local-speech-protocol.js').LocalSpeechState>
	localSpeechConfigure?(
		settings: Partial<import('./local-speech-protocol.js').LocalSpeechSettings>,
	): Promise<import('./local-speech-protocol.js').LocalSpeechState>
	localSpeechInstall?(): Promise<import('./local-speech-protocol.js').LocalSpeechState>
	/** Delete the downloaded voice engine; the saved speech preferences stay. */
	localSpeechUninstall?(): Promise<import('./local-speech-protocol.js').LocalSpeechState>
	localSpeechSpeak?(
		input: import('./local-speech-protocol.js').LocalSpeechSpeakInput,
	): Promise<{ requestId: string }>
	localSpeechCancel?(requestId: string): Promise<void>
	localSpeechAcknowledge?(requestId: string, sequence: number): Promise<void>
	onLocalSpeechEvent?(
		listener: (event: import('./local-speech-protocol.js').LocalSpeechEvent) => void,
	): () => void
	localListeningState?(): Promise<import('./local-listening-protocol.js').LocalListeningState>
	localListeningInstall?(): Promise<import('./local-listening-protocol.js').LocalListeningState>
	localListeningCancelInstall?(): Promise<
		import('./local-listening-protocol.js').LocalListeningState
	>
	/** Delete the downloaded voice input files; the agreement to use the microphone stays. */
	localListeningUninstall?(): Promise<import('./local-listening-protocol.js').LocalListeningState>
	onLocalListeningEvent?(
		listener: (event: import('./local-listening-protocol.js').LocalListeningEvent) => void,
	): () => void
	/** Start listening for this window's conversation. Rejects with a plain sentence. */
	voiceInputStart?(sessionId: string): Promise<void>
	/** About 100 ms of 16 kHz mono audio. Rejects once main has stopped listening. */
	voiceInputAudio?(sessionId: string, samples: Float32Array): Promise<void>
	voiceInputStop?(): Promise<void>
	onVoiceInputEvent?(
		listener: (event: import('./voice-input-protocol.js').VoiceInputEvent) => void,
	): () => void
	/** Whether Record your screen is offered on this computer, and why not. */
	recordingAvailability?(): Promise<import('./recording-protocol.js').RecordingAvailability>
	/** Opens the chooser; resolves when the person has started, cancelled or been refused. */
	recordingStart?(options: {
		provider: string
		microphones?: import('./recording-protocol.js').ChooserMicrophone[]
		microphone?: string
	}): Promise<
		| { started: true }
		| { started: false; reason: 'cancelled' | 'unavailable' | 'busy' | 'failed'; message?: string }
	>
	/** The recording waiting for review, if one is. */
	recordingReview?(): Promise<import('./recording-protocol.js').RecordingReviewView | undefined>
	recordingEdit?(
		edit:
			| { kind: 'step'; id: number }
			| { kind: 'picture'; index: number }
			| { kind: 'pictures' }
			| { kind: 'voice' },
	): Promise<import('./recording-protocol.js').RecordingReviewView | undefined>
	recordingDiscard?(): Promise<void>
	/** Send: puts the recording into this draft as one attachment; the text goes in the message box. */
	recordingSend?(
		ownerId: string,
		note?: string,
	): Promise<{ attachments: AttachmentView[]; text: string }>
	/** About 100 ms of 16 kHz mono narration audio. */
	recordingAudio?(samples: Float32Array): Promise<void>
	recordingNarrationLost?(): Promise<void>
	onRecordingNotice?(
		listener: (notice: import('./recording-protocol.js').RecordingNotice) => void,
	): () => void
	workspace?(): Promise<WorkspaceView>
	workspaceAction?(action: WorkspaceAction): Promise<WorkspaceView>
	workspaceReady?(transferId: string): Promise<WorkspaceView>
	workspaceCloseReady?(closeId: string): Promise<void>
	/** Native diagnostic paths and storage status; never journal or raw error payloads. */
	diagnostics?(): Promise<DesktopDiagnosticsView>
	setComputerKeyboardCapture?(enabled: boolean): Promise<void>
	/** Saved preferences main acts on; changes arrive as `settings` events. */
	settings?(): Promise<DesktopSettings>
	setSettings?(patch: Partial<DesktopSettings>, token?: string): Promise<SettingsChangeResult>
	/** Settings the engine owns (limits, tools, sandbox, ...); the engine describes and validates them. */
	configSettings?(projectId?: string): Promise<ConfigSettingsView>
	setConfigSetting?(change: ConfigSettingChange, token?: string): Promise<ConfigSettingResult>
	/** The system folder picker; the chosen folder's path, or null when the person cancels. */
	pickFolder?(): Promise<string | null>
	/** Which of these folders exist (a folder, not a file), asked with absolute paths only. */
	existingFolders?(paths: string[]): Promise<string[]>
	/** The installed skills (names and where they live), for a project or the person's own; null where the engine cannot say. */
	installedSkills?(projectId?: string): Promise<InstalledSkillsView | null>
	/** Every skill with its state, place, time and use, for the Customize page; null where the engine cannot say. */
	skillCatalog?(projectId?: string): Promise<SkillCatalogView | null>
	/** The files in one skill's folder; null where the engine cannot say. */
	skillFiles?(name: string, projectId?: string): Promise<SkillFilesView | null>
	/** One text file of a skill's folder, up to 256 KiB; null where the engine cannot say. */
	skillFile?(name: string, path: string, projectId?: string): Promise<SkillFileTextView | null>
	/** The file dialog for skills (.skill, .zip, .md); what was chosen, registered for staging. Empty when cancelled. */
	chooseSkillFiles?(): Promise<SkillPathChoiceView[]>
	/** The folder dialog for a skill folder. */
	chooseSkillFolder?(): Promise<SkillPathChoiceView[]>
	/** Files dropped on the page, by the paths the preload read from them; registered after a check. */
	dropSkillFiles?(files: File[]): Promise<SkillPathChoiceView[]>
	/** Reads what was chosen and says what each would do; nothing is written. Null where the engine cannot. */
	stageSkills?(paths: string[], projectId?: string): Promise<SkillStageView | null>
	/** Writes the staged skills the person said yes to, replacing and accepting only the names listed. */
	installSkills?(
		change: {
			stageId: string
			scope: SkillScope
			replace?: string[]
			accept?: string[]
		},
		projectId?: string,
	): Promise<SkillInstallView | null>
	/** Makes a skill from a name, a description and instructions. */
	createSkill?(
		change: {
			name: string
			description: string
			instructions: string
			scope: SkillScope
			replace?: boolean
		},
		projectId?: string,
	): Promise<SkillCreateView | null>
	changeSkill?(change: SkillChange, projectId?: string): Promise<SkillChangeView | null>
	/** Moves a skill the person added into the backups folder. */
	removeSkill?(name: string, tier: SkillScope, projectId?: string): Promise<SkillRemoveView | null>
	/** The file dialog for a plugin archive (.zip, .plugin); what was chosen, registered for staging. Empty when cancelled. */
	choosePluginFile?(): Promise<SkillPathChoiceView[]>
	/** The folder dialog for a plugin folder. */
	choosePluginFolder?(): Promise<SkillPathChoiceView[]>
	/** A plugin file dropped on the page, by the path the preload read from it; registered after a check. */
	dropPluginFile?(files: File[]): Promise<SkillPathChoiceView[]>
	/** Reads a chosen plugin aside and keeps it for ten minutes; null where the engine cannot. Nothing is installed. */
	stagePlugin?(path: string, opId?: string, projectId?: string): Promise<PluginStageView | null>
	/** What an address would be, from its text alone: no network. */
	previewMarketplace?(source: string, projectId?: string): Promise<MarketplacePreviewView | null>
	/** Reads the marketplace itself, keeping nothing: its owner, how many plugins it lists and the commit. Null where the engine cannot. */
	reviewMarketplace?(
		source: string,
		opId?: string,
		projectId?: string,
	): Promise<MarketplaceReviewView | null>
	/** Adds a marketplace after the person read the notice and what the review showed; `commit` is the one reviewed. */
	addMarketplace?(
		change: {
			source: string
			scope: PluginScope
			accepted: 'marketplace-v1'
			commit?: string
			digest?: string
			opId?: string
		},
		projectId?: string,
	): Promise<MarketplaceAddView | null>
	marketplaces?(projectId?: string): Promise<MarketplaceListView | null>
	removeMarketplace?(
		change: { name: string; confirm: true },
		projectId?: string,
	): Promise<MarketplaceRemoveView | null>
	updateMarketplaces?(
		change: { name?: string; opId?: string },
		projectId?: string,
	): Promise<MarketplaceUpdateView | null>
	availablePlugins?(
		marketplace: string,
		projectId?: string,
	): Promise<MarketplaceAvailableView | null>
	/** Reads a plugin and says what it would do, with the digest an install must send back. */
	planPlugin?(
		change: { id?: string; stageId?: string; scope: PluginScope; opId?: string },
		projectId?: string,
	): Promise<PluginPlanView | null>
	/** Installs what a plan showed, only with its digest. */
	installPlugin?(
		change: {
			planId: string
			digest: string
			scope: PluginScope
			consent: true
			enableLoading?: boolean
			opId?: string
		},
		projectId?: string,
	): Promise<PluginInstallView | null>
	/** Writes the saved yes or no for an installed plugin. */
	enablePlugin?(
		change: { id: string; scope: PluginScope; enabled: boolean },
		projectId?: string,
	): Promise<PluginEnableView | null>
	checkPluginUpdate?(
		change: { id: string; opId?: string },
		projectId?: string,
	): Promise<PluginUpdateCheckView | null>
	/** Updates an installed plugin; when what runs changed it answers `needs-consent` with the digest to send back as `acceptDigest`. */
	updatePlugin?(
		change: { id: string; acceptDigest?: string; opId?: string },
		projectId?: string,
	): Promise<PluginUpdateView | null>
	uninstallPlugin?(
		change: { id: string; scope: PluginScope; deleteData?: boolean; confirm: true },
		projectId?: string,
	): Promise<PluginUninstallView | null>
	/** Stops a long step by the id the app named it with. */
	cancelOp?(opId: string, projectId?: string): Promise<boolean>
	/** Which browser the engine would drive on this computer, read without launching it; null where the engine cannot say. */
	engineBrowser?(): Promise<EngineBrowserView | null>
	/** The person's own instructions every conversation starts from; null where the engine cannot say. */
	standingInstructions?(): Promise<StandingInstructionsView | null>
	/** Saves them; empty text removes them. */
	saveStandingInstructions?(text: string, revision?: string): Promise<StandingInstructionsView>
	/** The memories saved for a project; null where the engine cannot show them. */
	savedMemories?(projectId: string): Promise<SavedMemoriesView | null>
	readSavedMemory?(projectId: string, id: string): Promise<SavedMemoryDetail>
	/** Changes one memory, naming the version that was shown; 'changed' means it moved on since. */
	updateSavedMemory?(
		projectId: string,
		change: { id: string; revision: string; text: string; title?: string },
	): Promise<SavedMemoryOutcome>
	/** Deletes one memory for good, naming the version that was shown. */
	deleteSavedMemory?(
		projectId: string,
		change: { id: string; revision: string },
	): Promise<SavedMemoryOutcome>
	/** The tool servers in the person's own config file, as the Settings form edits them. */
	userMcpServers?(): Promise<UserMcpServersView>
	/** One tool server whole, for its edit form; the list carries no arguments or address path. */
	userMcpServer?(name: string): Promise<UserMcpServerView | undefined>
	/** Adds or edits one; a server that runs a command is answered with a question first. */
	saveUserMcpServer?(change: UserMcpServerChange, token?: string): Promise<UserMcpServerResult>
	removeUserMcpServer?(name: string): Promise<UserMcpServersView>
	desktopInfo?(): Promise<DesktopInfo>
	/** Opens one of the app's own data folders in the file manager. */
	openDataFolder?(kind: DataFolderKind): Promise<void>
	/** Reveal one Pal's workspace folder in the file manager; main resolves the path from the Pal. */
	openPalFolder?(id: string): Promise<void>
	windowChrome(): Promise<WindowChrome>
	setWindowAppearance(appearance: WindowAppearance): Promise<void>
	windowMenuModel(): Promise<WindowMenuModel>
	runWindowMenuItem(id: string): Promise<void>
	projects(): Promise<ProjectView[]>
	pals(): Promise<PalView[]>
	/** The Recents filter the person chose; kept by main across restarts. */
	setSidebarFilter?(filter: SidebarFilter): Promise<void>
	/** Sidebar sections the person folded away; kept by main across restarts. */
	sidebarCollapsed?(): Promise<SidebarSectionId[]>
	setSidebarSectionCollapsed?(id: SidebarSectionId, collapsed: boolean): Promise<SidebarSectionId[]>
	/** Reports how the sidebar looks now; main keeps it for the next start's first frame. */
	setSidebarSnapshot?(snapshot: SidebarSnapshot): Promise<void>
	/** The person has seen the start-up notice in `boot`; main stops handing it out. */
	acknowledgeNotice?(id: string): Promise<void>
	/** Ids of the Pals with an unread "New message" marker; kept by main across restarts. */
	palUnread?(): Promise<string[]>
	setPalUnread?(id: string, unread: boolean): Promise<string[]>
	/** Conversations that finished a turn while no window showed them; one owner in main. */
	conversationUnread?(): Promise<ConversationUnreadView>
	/** Mark one conversation unread (menu) or read. Every window follows through an `unread` event. */
	setConversationUnread?(id: string, unread: boolean): Promise<ConversationUnreadView>
	palProviders(): Promise<ProviderView>
	/** Settings ▸ Models: every provider Namzu can use and how each is connected. */
	startProviderSignIn?(provider: string): Promise<SignInStart>
	providerSignInStatus?(attemptId: string): Promise<SignInStatus>
	cancelProviderSignIn?(attemptId: string): Promise<SignInStatus>
	completeProviderSignIn?(attemptId: string, code: string): Promise<void>
	customEndpoints?(): Promise<CustomEndpointsView | undefined>
	customEndpointAction?(
		input: CustomEndpointAction,
	): Promise<CustomEndpointsView | { status: CustomEndpointCheck }>
	providerConnections?(): Promise<ProviderConnectionView[]>
	/** Saves a pasted key in the CLI's private store. The key is never returned or logged. */
	saveProviderKey?(provider: string, apiKey: string): Promise<ProviderConnectionView[]>
	removeProviderKey?(provider: string): Promise<ProviderConnectionView[]>
	/** A cheap authenticated check; never a model turn. */
	testProvider?(provider: string): Promise<ProviderTestResult>
	palModels(provider: string): Promise<ModelCatalogueView>
	createPal(input: PalCreateInput): Promise<PalView>
	updatePal(id: string, expectedRevision: number, changes: Partial<PalChanges>): Promise<PalView>
	/** Retire the profile after confirmed guest cleanup; workspace files and journals remain. */
	deletePal?(id: string, expectedRevision: number): Promise<{ id: string; deleted: true }>
	palCommunication?(sessionId: string, palId: string): Promise<PalCommunicationView>
	/** The inbox rows alone, read without disturbing an open settings dialog. */
	palInbox?(sessionId: string, palId: string): Promise<PalInboxView[]>
	updatePalPermission?(
		sessionId: string,
		palId: string,
		change: PalPermissionChange,
	): Promise<PalCommunicationView>
	createPalSubscription?(
		sessionId: string,
		palId: string,
		input: PalSubscriptionCreate,
	): Promise<PalCommunicationView>
	disablePalSubscription?(
		sessionId: string,
		palId: string,
		input: PalSubscriptionDisable,
	): Promise<PalCommunicationView>
	openPal(id: string): Promise<{
		pal: PalView
		project: ProjectView
		conversations: ConversationView[]
	}>
	palComputer(id: string): Promise<PalComputerView>
	/** What waits in one Pal's inbox. Optional: an older runtime cannot start a Pal from the app. */
	palInboxStart?(palId: string): Promise<PalInboxStartView>
	/**
	 * The person's click on "Start <Pal>". Main mints the evidence for the click itself; the caller
	 * supplies only the Pal.
	 */
	startPalInbox?(palId: string): Promise<PalInboxStartView>
	startPalComputer(id: string): Promise<PalComputerView>
	/**
	 * What this PC needs before a Pal's computer can run (Windows), checked again when `fresh`.
	 * Absent where the app has no host to ask.
	 */
	palComputerSetup?(fresh?: boolean): Promise<PalComputerSetupState>
	/**
	 * Run the setup plan the person agreed to, for the Pal whose Start began it. Main refuses a plan
	 * id it did not compute itself.
	 */
	runPalComputerSetup?(planId: string, palId?: string): Promise<PalComputerSetupState>
	/** Restart Windows. Only for the click on "Restart now", and only while setup waits for one. */
	restartPc?(): Promise<void>
	onPalComputerSetup?(listener: (state: PalComputerSetupState) => void): () => void
	stopPalComputer(id: string): Promise<PalComputerView>
	rebootPalComputer?(id: string, generation: string): Promise<PalComputerView>
	palScreen(id: string, generation?: string): Promise<PalScreenView>
	openPalComputerStream?(id: string, generation: string): Promise<PalComputerStreamView>
	closePalComputerStream?(id: string): Promise<void>
	humanComputer?(): Promise<HumanComputerView>
	takeOverPalComputer?(id: string, generation: string): Promise<PalComputerView>
	returnPalComputerControl?(id: string, generation: string): Promise<PalComputerView>
	palComputerInput?(id: string, generation: string, input: PalComputerInput): Promise<void>
	openProject(): Promise<ProjectView | null>
	/**
	 * Takes a project out of Namzu: closes its connection, removes it from the list and from
	 * the trust list. Refused while work is running. Files and conversation journals stay.
	 */
	removeProject?(projectId: string): Promise<ProjectRemovalResult>
	/** Gives a project the name Namzu shows for it; the folder keeps its name. An empty name clears the choice. */
	renameProject?(projectId: string, name: string): Promise<ProjectView>
	/**
	 * Asks for the folder a missing project moved to, in the native picker, and keeps the
	 * project's conversations with it. Resolves null when the picker is cancelled.
	 */
	locateProject?(projectId: string): Promise<ProjectView | null>
	/** Adds a just-removed folder back (`token` came from the removal); a risky or broad one still asks. */
	restoreProject?(token: string): Promise<ProjectView>
	openChat?(): Promise<ProjectView>
	/** Creates a new project folder in Documents, trusted and open. */
	createProject?(): Promise<ProjectView>
	/** Adds a pending picked folder after the in-app trust dialog; `token` came from the pick. */
	trustFolder?(token: string): Promise<ProjectView>
	reconnectProject(projectId: string): Promise<ProjectView>
	restartProject(projectId: string): Promise<ProjectView>
	trustProject(projectId: string, token?: string): Promise<ProjectView>
	conversations(projectId: string): Promise<ConversationView[]>
	newConversation(projectId: string): Promise<ConversationView>
	harnesses?(projectId: string, sessionId?: string): Promise<HarnessView>
	selectHarness?(sessionId: string, engine: HarnessView['selected']): Promise<HarnessView>
	openConversation(
		projectId: string,
		sessionId: string,
	): Promise<{
		messages: ChatMessage[]
		partial: boolean
		thread?: import('./projection.js').ThreadState
	}>
	/** Refresh tasks/retry state after history is visible, before admitting actions. */
	readyConversation?(projectId: string, sessionId: string): Promise<void>
	/** Durable title for a Namzu conversation; an empty title restores the automatic one. */
	renameConversation?(sessionId: string, title: string): Promise<ConversationView>
	/** Desktop-local pin; pinned conversations lead their project list and Recents. */
	setConversationPinned?(sessionId: string, pinned: boolean): Promise<ConversationView>
	/** Copies a Namzu conversation's history into a new conversation in the same project. */
	askSideChat?(sessionId: string, request: SideChatRequest): Promise<string | null>
	cancelSideChat?(sessionId: string, requestId: string): Promise<void>
	forkConversation?(sessionId: string, before?: ForkPrompt): Promise<ForkedConversation>
	/** The conversation as Markdown, bounded to 4 MiB UTF-8. */
	conversationMarkdown?(sessionId: string): Promise<{ markdown: string; truncated: boolean }>
	/** Branch and last commit subject, or null when not a repository, untrusted or unavailable. */
	projectGit?(projectId: string): Promise<ProjectGitView | null>
	/**
	 * What each provider in use says about its account, read again. The host asks a vendor at most once
	 * a minute; null where the engine cannot say. Account data: never stored or logged.
	 */
	refreshLimits?(projectId: string): Promise<LimitsNotification | null>
	/**
	 * Which of the conversation's changed files would be committed, with a suggested message; null
	 * where the engine cannot say. Reads only. `paths` are the files the conversation changed.
	 */
	commitPreview?(sessionId: string, paths: string[]): Promise<CommitPreviewView | null>
	/** Commits the confirmed files of one conversation. Never pushes; a refusal carries git's own words. */
	commit?(sessionId: string, request: CommitRequestView): Promise<CommitOutcomeView>
	/** The project's tool servers and where each stands; null where the engine cannot say. */
	startMcpSignIn?(
		projectId: string,
		name: string,
	): Promise<Pick<SignInStart, 'attemptId' | 'expiresAt'>>
	mcpSignInStatus?(attemptId: string): Promise<SignInStatus>
	cancelMcpSignIn?(attemptId: string): Promise<SignInStatus>
	mcpServerAction?(
		projectId: string,
		name: string,
		action: 'test' | 'logout',
	): Promise<McpServersView | null>
	mcpServers?(projectId: string): Promise<McpServersView | null>
	/**
	 * What runs by itself in the project's folder (or, with no project, in the person's own settings);
	 * null where the engine cannot say.
	 */
	hooksView?(projectId?: string): Promise<HooksView | null>
	/** Scheduled jobs with state and last run; null where the engine cannot say. Read only. */
	scheduleJobs?(): Promise<ScheduleJobsView | null>
	/** One scheduled job by id. */
	scheduleJob?(id: string): Promise<ScheduleJobAnswer | null>
	/** A job's recent runs and changes, newest first; `limit` is 1 to 200. */
	scheduleHistory?(id: string, limit?: number): Promise<ScheduleHistoryAnswer | null>
	/** Whether a schedule service is installed and its daemon alive; read from files, starts nothing. */
	scheduleService?(): Promise<ScheduleServiceAnswer | null>
	/** Pause, resume, run now or delete one job; the engine answers whether it was done. Null where the engine cannot. */
	scheduleAction?(action: ScheduleActionName, id: string): Promise<ScheduleActionAnswer | null>
	/**
	 * One call of the engine's `namzu/extensions/*` group, for the Extensions page. Only the methods in
	 * `EXTENSION_BRIDGE_METHODS` go through; a refusal the person can read comes back as `{ error }`.
	 * Absent or answering null where the engine does not offer extensions.
	 */
	extensionsCall?(method: string, params?: Record<string, unknown>): Promise<unknown>
	/**
	 * Show an extension's page in the rectangle the renderer measured, or move it. The main process loads the
	 * page from the extension's own origin in its own view; the renderer never loads it. Absent where the
	 * engine offers no pages.
	 */
	extensionPageShow?(
		extensionId: string,
		pageId: string,
		bounds: PageBounds,
	): Promise<{ ok: boolean; reason?: string }>
	extensionPageBounds?(extensionId: string, pageId: string, bounds: PageBounds): Promise<void>
	extensionPageClose?(extensionId: string, pageId: string): Promise<void>
	/** The tokens the pages may use, measured from the app's own page; sent again on every theme change. */
	extensionPageTheme?(theme: { dark: boolean; tokens: Record<string, string> }): Promise<void>
	/** Opens the file dialog for a `.nzx` package and adds the chosen file; null when cancelled or unsupported. */
	extensionsAddFromFile?(locale?: string): Promise<unknown>
	/** Approves the project's waiting tool servers, as listed; returns the list afterwards. */
	approveMcpServers?(
		projectId: string,
		servers: { name: string; fingerprint: string }[],
	): Promise<McpServersView | null>
	/** Conversations whose text matches, from every ready project, with a short excerpt each. */
	searchConversations?(query: string): Promise<ConversationSearchHit[]>
	/** The pull request of the project's branch through `gh`; null without one, or without `gh`. */
	projectPr?(projectId: string): Promise<ProjectPrView | null>
	/** Remove a conversation from active lists; its durable journal remains readable. */
	removeConversation?(
		sessionId: string,
	): Promise<{ sessionId: string; removed: true; archived: boolean }>
	providers(projectId: string, sessionId?: string): Promise<ProviderView>
	modelMemory?(): Promise<ModelMemory>
	setModelMemory?(
		kind: 'favourites' | 'hidden',
		model: RememberedModel,
		enabled: boolean,
	): Promise<ModelMemory>
	models(projectId: string, provider: string, sessionId?: string): Promise<ModelCatalogueView>
	modelSettings(
		projectId: string,
		provider: string,
		model: string,
		sessionId?: string,
	): Promise<ComposerModelSettings>
	plugins(projectId: string, sessionId?: string): Promise<PluginInventoryView>
	setPluginEnabled(sessionId: string, name: string, enabled: boolean): Promise<PluginInventoryView>
	selectProvider(sessionId: string, provider: string, model?: string): Promise<void>
	/** Make Auto (per-task model routing) what the conversation runs on; picking a model ends it. */
	selectAuto?(sessionId: string): Promise<void>
	pickAttachments(ownerId: string): Promise<AttachmentInput[]>
	addAttachments(ownerId: string, files: AttachmentInput[]): Promise<AttachmentView[]>
	attachments(ownerId: string): Promise<AttachmentView[]>
	/** Whether a tab this window is closing holds anything unsent; `gone` when the window no longer has it. */
	unsentOfTab?(tabId: string): Promise<'gone' | 'empty' | 'unsent'>
	removeAttachment(ownerId: string, id: string): Promise<void>
	moveAttachments(fromOwner: string, toSessionId: string): Promise<AttachmentView[]>
	send(sessionId: string, prompt: string, options?: DesktopSendOptions): Promise<void>
	/** Text-only current-turn input when supported; otherwise uses the normal next-turn queue. */
	sendCurrent?(
		sessionId: string,
		prompt: string,
		options?: DesktopSendOptions,
	): Promise<'accepted' | 'queued'>
	retryLastTurn?(id: string): Promise<void>
	retryTurn?(
		sessionId: string,
		turnId: string,
		checkpointId: string,
		options?: Omit<DesktopSendOptions, 'attachmentIds'>,
	): Promise<void>
	/**
	 * Close a turn a tool paused for the person (Stop on the card). Its message and what the tool
	 * found stay in the conversation; nothing goes back to the composer. Absent when the runtime cannot.
	 */
	stopHandoff?(sessionId: string): Promise<void>
	/**
	 * Close a paused turn without repeating it and put its message back in the composer, not sent.
	 * Absent when the runtime cannot.
	 */
	continueWithoutReply?(sessionId: string): Promise<{ text: string; attachments: AttachmentView[] }>
	/** Put the last message back in this conversation's composer without closing anything. */
	reopenLastMessage?(sessionId: string): Promise<{ text: string; attachments: AttachmentView[] }>
	/** Per-reply file undo; absent when the CLI keeps no file history. State arrives as `undo-status` events. */
	undoStatus?(sessionId: string, turnIds?: string[]): Promise<void>
	readToolImage?(sessionId: string, toolCallId: string, index: number): Promise<string>
	toolOutputSupported?(sessionId: string): Promise<boolean>
	toolOutput?(
		sessionId: string,
		turnId: string,
		toolCallId: string,
		byteOffset?: number,
	): Promise<SavedToolOutput>
	turnRestoreSupport?(sessionId: string): Promise<{ redo: boolean; rewind: boolean }>
	rewindCode?(
		sessionId: string,
		before: ForkPrompt,
	): Promise<{
		changed: number
		kept: number
		uncovered: boolean
	}>
	undoPreview?(
		sessionId: string,
		turnId: string,
		options?: { alsoUndoLater?: boolean; redo?: boolean },
	): Promise<DesktopUndoPreview>
	undoTurn?(
		sessionId: string,
		turnId: string,
		planToken: string,
		options?: DesktopUndoOptions,
	): Promise<DesktopUndoResult>
	draft(sessionId: string): Promise<string>
	saveDraft(sessionId: string, draft: string): Promise<void>
	draftSettings(ownerId: string): Promise<DraftSettings>
	saveDraftSettings(ownerId: string, value: DraftSettings): Promise<DraftSaveAnswer>
	cancel(sessionId: string): Promise<void>
	takeQueued(sessionId: string, itemId?: string): Promise<string | null>
	removeQueued(sessionId: string, itemId: string): Promise<void>
	/** Run a waiting message now: stop the reply and start it in its place. Absent in an older shell. */
	sendNow?(sessionId: string, itemId?: string): Promise<void>
	/** Change the text of a waiting message in place. It cannot change one that has gone out. */
	updateQueued?(sessionId: string, itemId: string, prompt: string): Promise<void>
	respondPermission(
		sessionId: string,
		requestId: string,
		response: PermissionResponse,
	): Promise<void>
	/** Answer a question the agent put to the person, or decline it. Absent in an older shell. */
	answerQuestion?(sessionId: string, requestId: string, response: QuestionResponse): Promise<void>
	/** Take an application back from the conversation: the next action in it asks again. Absent in an older shell. */
	revokeComputerApp?(sessionId: string, app: string): Promise<ComputerAppsView>
	jobs(sessionId: string): Promise<JobView[]>
	/** Metadata for already observed ordinary work; never admission or a job-output read. */
	backgroundWorkStatuses?(): Promise<Record<string, BackgroundWorkStatus>>
	/** Refresh the existing planning projection without starting a turn. */
	refreshTasks?(sessionId: string): Promise<void>
	/**
	 * Where the conversation's context window goes. Null when the engine has not counted yet or
	 * cannot say. Absent in an older shell.
	 */
	contextUsage?(sessionId: string, detail?: 'summary' | 'full'): Promise<ContextReport | null>
	/** The last 64 KB of the job's output; `size` is what the engine holds, so a large output is read less often. */
	listAgents?(sessionId: string): Promise<{ live: LiveAgentActivity[] }>
	agentSupport?(sessionId: string): Promise<boolean>
	readAgent?(
		sessionId: string,
		childSessionId: string,
		cursor?: number,
	): Promise<AgentTranscriptPage>
	stopAgent?(sessionId: string, childSessionId: string): Promise<{ stopped: boolean }>
	readJob(
		sessionId: string,
		jobId: string,
	): Promise<{ output: string; truncated?: boolean; size?: number }>
	stopJob(sessionId: string, jobId: string): Promise<void>
	/** App updates. Absent in a preview that has no updater. */
	updateState?(): Promise<UpdateState>
	updateInfo?(): Promise<UpdateInfo>
	/** Fetch an update that was only offered because automatic download is off. */
	downloadUpdate?(): Promise<void>
	checkForUpdate?(): Promise<void>
	/** Restart now. A blocked install waits for the next idle moment until `cancelUpdateInstall`. */
	installUpdate?(): Promise<UpdateInstallResult>
	cancelUpdateInstall?(): Promise<void>
	reportUiBusy?(busy: UpdateUiBusy): Promise<void>
	onUpdateState?(listener: (state: UpdateState) => void): () => void
	/** The engine the app runs and keeps current: what runs, where it came from, how the check stands. */
	engineDelivery?(): Promise<EngineDeliveryView>
	/** "Use this app's own engine": the next project open starts the engine inside the installer. */
	useOwnEngine?(): Promise<EngineDeliveryView>
	onEngineDelivery?(listener: (view: EngineDeliveryView) => void): () => void
	/** The two external engines and a standalone Namzu CLI: versions and the update action. */
	engineUpdates?(): Promise<EngineUpdatesState>
	checkEngineUpdates?(): Promise<void>
	/** Runs the update in a visible terminal tab in the given pane; only ever for a click. */
	updateEngine?(request: EngineUpdateRequest): Promise<EngineUpdateResult>
	/** Versions found since the person was last told, each returned once across all windows. */
	claimEngineUpdateAnnouncements?(): Promise<EngineUpdateAnnouncement[]>
	onEngineUpdates?(listener: (state: EngineUpdatesState) => void): () => void
	onEngineUpdateNotice?(listener: (notice: EngineUpdateNotice) => void): () => void
	/** Terminal tabs. Absent in a preview with no host to run them. */
	terminals?(): Promise<TerminalTabView[]>
	terminalAvailability?(projectId: string): Promise<TerminalAvailability>
	/** The shells a plain terminal tab can open on this machine, for the setting. */
	/** What the system says about the rows it applies (start at sign-in, tray, metered connection). */
	osState?(): Promise<import('./os-state.js').OsState>
	/** How much space Namzu uses on this computer, by part. */
	storageUsage?(): Promise<import('./storage-protocol.js').StorageReport>
	/** Empties one part that is safe to clear (logs, caches) and answers the new sizes. */
	clearStorage?(
		id: import('./storage-protocol.js').StoragePartId,
	): Promise<import('./storage-protocol.js').StorageReport>
	/** The folders the engine trusts: the list that decides trust. */
	trustedFolders?(): Promise<import('./storage-protocol.js').TrustedFoldersView>
	/** Takes one folder off that list (and forgets Desktop's fingerprint of it); it asks again next time. */
	removeTrustedFolder?(path: string): Promise<import('./storage-protocol.js').TrustedFoldersView>
	/** Starts an empty list in place of one that cannot be read; the old one is kept in backups/. */
	startNewTrustedFolders?(): Promise<import('./storage-protocol.js').TrustedFoldersView>
	/** What global shortcuts left for a window: Quick Entry lines and a voice request. Each is handed out once. */
	takePendingEntries?(): Promise<{ quickEntries: string[]; voice: boolean }>
	terminalShells?(): Promise<TerminalShellChoice[]>
	/** Start a terminal in a project and open it as a tab in the given pane. */
	openTerminal?(request: TerminalOpenRequest): Promise<TerminalOpenResult>
	attachTerminal?(
		tabId: string,
		viewerId: string,
		options?: TerminalAttachOptions,
	): Promise<TerminalAttachView>
	detachTerminal?(tabId: string, viewerId: string): Promise<void>
	writeTerminal?(tabId: string, viewerId: string, data: string): Promise<void>
	resizeTerminal?(tabId: string, viewerId: string, cols: number, rows: number): Promise<void>
	/** End the terminal's whole process tree, forget it and close its tab. */
	closeTerminal?(tabId: string): Promise<void>
	/** Output and endings of the terminals this window has open. */
	onTerminalEvent?(listener: (event: TerminalEvent) => void): () => void
	onEvent(listener: (event: DesktopEvent) => void): () => void
}

export interface DesktopDiagnosticsView {
	path: string
	previousPath: string
	available: boolean
	notice?: string
}
declare global {
	interface Window {
		namzu: DesktopApi
	}
}

export interface AgentTranscriptPage {
	messages: ChatMessage[]
	work?: import('./history-work.js').HistoryWorkSnapshot
	running: boolean
	nextCursor?: number
}

export interface LiveAgentActivity {
	sessionId?: string
	toolUseId?: string
	status: string
	running: boolean
	activity?: string
}

export interface SavedToolOutput {
	text: string
	totalBytes: number
	nextByteOffset: number | null
	completeness: 'full' | 'partial' | 'expired'
}
