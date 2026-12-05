import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
	net,
	BrowserWindow,
	Menu,
	Notification,
	Tray,
	WebContentsView,
	app,
	clipboard,
	dialog,
	globalShortcut,
	ipcMain,
	nativeImage,
	nativeTheme,
	powerMonitor,
	powerSaveBlocker,
	screen,
	session,
	shell,
} from 'electron'
import { ATTACHMENT_PICKER_HINT } from '../shared/attachment-limits.js'
import { type BrowserPaneRequest, readBrowserRequest } from '../shared/browser-pane.js'
import type { CommitRequestView } from '../shared/commit-protocol.js'
import { UNAVAILABLE_ENGINE_VIEW } from '../shared/engine-delivery-protocol.js'
import { readEngineUpdateRequest } from '../shared/engine-update-protocol.js'
import { ExpectedHostAnswer, answerExpected } from '../shared/expected-host-answer.js'
import { readBounds, readExtensionId, readPageId, readTheme } from '../shared/extension-ui.js'
import { EXTENSION_BRIDGE_METHODS } from '../shared/extensions-view.js'
import { type OsState, trayName } from '../shared/os-state.js'
import type {
	PalPermissionChange,
	PalSubscriptionCreate,
	PalSubscriptionDisable,
} from '../shared/pal-communication-protocol.js'
import type {
	AttachmentInput,
	DesktopBoot,
	DesktopEvent,
	DesktopSendOptions,
	DesktopUndoOptions,
	DraftSettings,
	PalChanges,
	PalComputerInput,
	PalCreateInput,
	PermissionResponse,
	WindowAppearance,
	WorkspaceAction,
} from '../shared/protocol.js'
import { PLAN_APPROVAL_CAPABILITY } from '../shared/question-protocol.js'
import type { DataFolderKind, DesktopInfo, DesktopSettings } from '../shared/settings-protocol.js'
import { defineOf } from '../shared/state-registry.js'
import { SHELL_CHOICE_LABELS, availableShells, isTerminalTabId } from '../shared/terminal-tabs.js'
import {
	type TerminalEvent,
	readTerminalAttachOptions,
	readTerminalOpenRequest,
} from '../shared/terminal-view.js'
import { readVoiceChunk } from '../shared/voice-input-protocol.js'
import {
	type WorkspaceWindowBounds,
	locateWorkspaceTab,
	parseWorkspaceLayout,
	workspaceGroups,
} from '../shared/workspace-layout.js'
import { hasDisplay, offersAgentPane } from './agent-pane-acp.js'
import { AgentPaneRelay } from './agent-pane-relay.js'
import { shrinkImage } from './agent-pane-shrink.js'
import { OVERLAY_SIZE, overlayBitmap } from './attention-overlay.js'
import { AttentionSignals } from './attention-signals.js'
import { BringBack } from './bring-back.js'
import { AGENT_PERSISTENT_PARTITION, BrowserPaneHost, partitionOf } from './browser-pane.js'
import { bundledCliEntry } from './bundled-runtime.js'
import { createToolchain } from './bundled-toolchain.js'
import { ClipboardTextWriter } from './clipboard-text.js'
import { ConfigSettings } from './config-settings.js'
import {
	DamagedFileError,
	DamagedFilesNotices,
	parseJsonShape,
	readStoredFile,
} from './damaged-files.js'
import { DesktopSettingsStore } from './desktop-settings.js'
import { DesktopDiagnostics, observeDesktopIpc, observeRendererConsole } from './diagnostics.js'
import { createEngineDelivery, webFetch } from './engine-delivery.js'
import { type NetLike, netCall } from './engine-net.js'
import {
	engineUpdateCacheFile,
	realPathOf,
	registryBase,
	registryLatest,
	shimTextOf,
	versionRunner,
} from './engine-updates-system.js'
import { EngineUpdates } from './engine-updates.js'
import { existingFolders } from './existing-folders.js'
import { isQuitRefusal } from './expected-close.js'
import { closePageAfter } from './extension-page-close.js'
import { ExtensionUiService, registerExtensionScheme } from './extension-ui/electron.js'
import { externalSourceUrl } from './external-url.js'
import { FolderAccessTokens, canonicalFolder } from './folder-access.js'
import { FolderAccess } from './folder-access.js'
import { createFolderHooksReader, inspectFolderWithHooks } from './folder-hooks.js'
import { humanComputer } from './host-computer.js'
import { electronLinkPreviewNetwork } from './link-preview-electron.js'
import { createLinkPreviewService } from './link-preview.js'
import {
	LocalListeningService,
	LocalSpeechRecognizer,
	LocalVoiceActivityDetector,
} from './local-listening.js'
import { LocalSpeechRouting } from './local-speech-routing.js'
import { LocalSpeechService } from './local-speech.js'
import { applyLoginItem, loginItemAvailable, readLoginItem } from './login-item.js'
import { openMainWindow, secondInstance } from './main-window-open.js'
import { installMediaPermissions } from './media-permissions.js'
import { MeteredWatch, windowsCostQuery } from './metered-network.js'
import { nativeFailureBody } from './native-failure.js'
import { createNewProject } from './new-project.js'
import { OpenIn, systemOpenInHost } from './open-in.js'
import { Operator } from './operator.js'
import {
	type ComputerCliCommand,
	type ComputerCliLease,
	createComputerCli,
} from './pal-computer-cli.js'
import { ConsentStore } from './pal-computer-consent.js'
import {
	CONTINUE_SETUP_FLAG,
	continueSetupCommand,
	isEverydayLaunch,
	palComputerEnvironment,
	palComputerSetupSettings,
	restartPc,
} from './pal-computer-env.js'
import { IdleStopper } from './pal-computer-idle.js'
import { PalComputerSetupService } from './pal-computer-setup.js'
import { PalStreamProxy } from './pal-stream-proxy.js'
import { PendingQueue } from './pending-entries.js'
import { projectDraftOwner } from './project-draft-owner.js'
import { setFileSortLocale } from './project-files.js'
import { ProjectNameStore } from './project-names.js'
import { ProjectWatch } from './project-watch.js'
import {
	QUICK_ENTRY_CANCEL,
	QUICK_ENTRY_SIZE,
	QUICK_ENTRY_SUBMIT,
	quickEntryUrl,
} from './quick-entry-page.js'
import { RecordingHost } from './recording/host.js'
import { RecordingQuitGuard } from './recording/quit-guard.js'
import { readRecordingStart } from './recording/start-options.js'
import { recoveryCardPage, recoveryCardUrl } from './recovery-card.js'
import { selectRendererPage } from './renderer-page.js'
import {
	DESKTOP_BROWSER_PANE_CAPABILITY,
	DESKTOP_BROWSER_PANE_NEW_TAB_CAPABILITY,
	DESKTOP_SCHEDULE_CARD_CAPABILITY,
} from './required-extensions.js'
import { restoreProjects } from './restore-projects.js'
import type { RuntimeCommand } from './rpc-client.js'
import { RunningReplyGuard } from './running-reply-guard.js'
import {
	desktopCliPrefix,
	desktopRuntimeNodeArgs,
	desktopRuntimeNodeFlags,
} from './runtime-node-args.js'
import { readRuntimeVersions } from './runtime-versions.js'
import { createSessionEndFlush } from './session-end.js'
import { SettingsConfirmation } from './settings-confirmation.js'
import { ShortcutController } from './shortcut-controller.js'
import { runShutdown } from './shutdown-sequence.js'
import { SidebarSnapshotStore } from './sidebar-snapshot-store.js'
import { createSkillPathRegistry } from './skill-paths.js'
import { SleepGuard } from './sleep-guard.js'
import { nodeStateFs } from './state-store/node-fs.js'
import { StateStore } from './state-store/store.js'
import {
	applyWindowMode,
	captureWindowMode,
	readWindowMode,
	writeWindowMode,
} from './state-store/window-mode.js'
import { type StorageLayout, clearStorage, measureStorage } from './storage-usage.js'
import { installStreamRendererPolicy, withStreamRendererPort } from './stream-renderer-policy.js'
import { SupersededConversationSettingsError } from './superseded-settings.js'
import { SystemNotices } from './system-notices.js'
import { SHOW_TABS_MENU_ID, commandMenuKeys, showTabsMenuItem, tabMenuItems } from './tab-menu.js'
import { TerminalHostClient } from './terminal-client.js'
import { engineHost, findProgram, shellEnvironment } from './terminal-env.js'
import { TerminalHub } from './terminal-hub.js'
import { TerminalTabStore } from './terminal-tab-store.js'
import { productTitle, testProfileName } from './test-profile.js'
import { TrayController } from './tray-controller.js'
import { trayRepresentations, trayTheme } from './tray-icons.js'
import { paintTestMark } from './tray-mark.js'
import { EngineTrustList } from './trust-list.js'
import { TrustedFolderStore, createFolderTrustGuard } from './trusted-folders.js'
import { unsentOfTab } from './unsent-tab.js'
import { clearInstalledPending } from './updater-cache.js'
import {
	type AutoUpdaterLike,
	UpdateController,
	bakedFeedDeclared,
	updateFeedFromEnv,
} from './updater.js'
import { UserMcpServers } from './user-mcp-servers.js'
import { viewedTabs, windowsHoldingTab } from './viewed-conversations.js'
import { VoiceInputManager } from './voice-input.js'
import {
	WINDOW_CAPTION_FILL,
	windowCaptionColors,
	windowChrome,
	windowChromeOptions,
} from './window-chrome.js'
import { clickWindowMenuItem, windowMenuItem, windowMenuModel } from './window-menu.js'
import { WindowRecovery } from './window-recovery.js'
import { createPillSurface } from './working-pill-window.js'
import { WorkingPill } from './working-pill.js'
import {
	WorkspaceWindowRegistry,
	WorkspaceWindows,
	clampWorkspaceBounds,
} from './workspace-windows.js'

// One operator owns this profile's sessions and persistent view metadata.
// Additional native views are created only through the authenticated workspace API.
if (!app.requestSingleInstanceLock()) app.exit(0)
// Windows shows a notification only under the identity the installer registered for the app; without
// this, a toast is dropped or credited to the runtime instead of Namzu.
if (process.platform === 'win32') app.setAppUserModelId('com.cogitave.namzu')

const here = dirname(fileURLToPath(import.meta.url))
// The scheme an extension's page is served from has to be known before the app is ready.
registerExtensionScheme()
let extensionUi: ExtensionUiService | undefined
// The Pal computer's engine and image are decided before anything reads the environment, so the
// runtime, the setup commands and the diagnostics all see the same ones.
Object.assign(
	process.env,
	palComputerEnvironment({
		platform: process.platform,
		env: process.env,
		resourcesPath: process.resourcesPath,
		exists: existsSync,
	}),
)
const diagnostics = new DesktopDiagnostics(app.getPath('userData'))
// An instance on its own user-data folder is a test copy: its window title and tray tooltip say so.
const testProfile = testProfileName({
	argv: process.argv,
	userData: app.getPath('userData'),
	defaultUserData: join(app.getPath('appData'), app.getName()),
})
const appTitle = productTitle(testProfile)
/** The first time each of these happens, with how long after the process started: the open and quit timeline. */
const timeline = new Set<string>()
function recordOnce(
	event: 'window_shown' | 'engine_ready' | 'conversations_listed' | 'quit_requested',
): void {
	if (timeline.has(event)) return
	timeline.add(event)
	diagnostics.record(event, { elapsedMs: Math.round(process.uptime() * 1000) })
}
diagnostics.record('started', {
	engine:
		process.env.NAMZU_PAL_COMPUTER_ENGINE === undefined
			? 'default-docker'
			: process.env.NAMZU_PAL_COMPUTER_ENGINE === 'wslc'
				? 'wslc'
				: process.env.NAMZU_PAL_COMPUTER_ENGINE === 'podman'
					? 'podman'
					: process.env.NAMZU_PAL_COMPUTER_ENGINE === 'docker'
						? 'docker'
						: 'invalid',
	platform:
		process.platform === 'win32' || process.platform === 'darwin' || process.platform === 'linux'
			? process.platform
			: 'other',
})
process.on('uncaughtExceptionMonitor', (error) => diagnostics.record('unhandled_error', { error }))
let page = (() => {
	try {
		return selectRendererPage({
			isPackaged: app.isPackaged,
			productionPage: pathToFileURL(join(here, '../renderer/index.html')).href,
			developmentUrl: process.env.NAMZU_DESKTOP_DEV_URL,
		})
	} catch (error) {
		diagnostics.record('startup_failed', { error })
		throw error
	}
})()
const streamProxy = new PalStreamProxy(() =>
	diagnostics.record('computer_stream_failed', { severity: 'error' }),
)
const windows = new WorkspaceWindowRegistry<BrowserWindow>()
const projectWatches = new Map<string, ProjectWatch>()
/** Each window's Browser pane pages; see browser-pane.ts for how a page is kept apart from the app. */
const browserPanes = new Map<string, BrowserPaneHost>()
/**
 * The one door between the agent and the pages of the Browser pane's agent tabs (see
 * `agent-pane-relay.ts`). The engine's requests reach it through the host's connection to the engine.
 */
const paneWindows = new Map<string, BrowserWindow>()
export const agentPaneRelay = new AgentPaneRelay({
	shrinkImage,
	preferredHost: () => {
		const focused = BrowserWindow.getFocusedWindow()
		for (const [id, host] of browserPanes) if (paneWindows.get(id) === focused) return host
		return undefined
	},
})
// An end-to-end run (never a packaged app) may drive the agent's tabs through the relay directly, as the
// engine's connection does, so a flow can show the pane without a model that opens a browser.
if (!app.isPackaged && process.env.NAMZU_E2E_AGENT_PANE === '1')
	(globalThis as unknown as Record<string, unknown>).__namzuAgentPane = agentPaneRelay
/**
 * "Keep computer awake" for one conversation: a power-save blocker held while it is on. It is
 * released when the person turns it off, when the window that asked closes, and when the
 * conversation is removed, so it never outlives the session it was asked for.
 */
const awakeHolds = new Map<string, { blocker: number; windowId: string }>()
function releaseAwake(match: (sessionId: string, hold: { windowId: string }) => boolean): void {
	for (const [sessionId, hold] of [...awakeHolds]) {
		if (!match(sessionId, hold)) continue
		if (powerSaveBlocker.isStarted(hold.blocker)) powerSaveBlocker.stop(hold.blocker)
		awakeHolds.delete(sessionId)
	}
}
const workspaceFile = join(app.getPath('userData'), 'workspace-layout.json')
/** Saved files this start could not read and set aside; told to the person once, in the window. */
const damagedNotices = new DamagedFilesNotices()
function noteDamagedFile(kind: 'settings' | 'layout' | 'projects', movedAside: boolean): void {
	diagnostics.record('project_restore_failed', { reason: 'file-damaged', severity: 'warn' })
	damagedNotices.add(kind, movedAside)
}
const restoredWorkspace = readStoredFile({
	file: workspaceFile,
	parse: (text) => {
		const value = parseJsonShape(text, 'object')
		if (!parseWorkspaceLayout(value)) throw new DamagedFileError('not a window layout')
		return value
	},
	onDamaged: (movedAside) => noteDamagedFile('layout', movedAside),
	onUnreadable: (error) => diagnostics.record('project_restore_failed', { error }),
})
let savedWorkspaceContent: string | undefined
const workspace = new WorkspaceWindows(
	restoredWorkspace,
	randomUUID,
	() => {
		// A tab became active, or a window came or went: what is on screen may have changed.
		reconcileViewed()
		const currentIds = new Set(workspace.snapshot().windows.map((item) => item.id))
		for (const [id, window] of windows.entries())
			if (!window.isDestroyed() && currentIds.has(id))
				try {
					window.webContents.send('namzu:event', {
						kind: 'workspace',
						view: workspace.view(id),
					})
				} catch (error) {
					diagnostics.record('renderer_failed', { error })
				}
	},
	(layout) => {
		// Transient transfer preparation changes only the in-memory revision. The saved
		// source membership stays intact until the destination has acknowledged readiness.
		const content = JSON.stringify({
			version: layout.version,
			windows: layout.windows,
		})
		if (content === savedWorkspaceContent) return
		writeFileSync(`${workspaceFile}.tmp`, JSON.stringify(layout), {
			mode: 0o600,
		})
		renameSync(`${workspaceFile}.tmp`, workspaceFile)
		savedWorkspaceContent = content
	},
)
/** The scheme the renderer last reported; the recovery card, which has no renderer, wears it. */
let heardAppearance: WindowAppearance = 'dark'
/** The tabs a person can see now: the active tab of every shown, not minimised window. */
let operatorReady = false
function viewedConversations(): ReadonlySet<string> {
	const open = new Map(windows.entries())
	return viewedTabs(workspace.snapshot(), (windowId) => {
		const window = open.get(windowId)
		return Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized())
	})
}
function reconcileViewed(): void {
	try {
		// `operator` is created after the workspace; a change before then has nothing to clear.
		if (operatorReady) operator.reconcileViewedConversations()
	} catch (error) {
		diagnostics.record('ipc_failed', { operation: 'conversationUnread', error })
	}
}
const transferTimers = new Map<string, ReturnType<typeof setTimeout>>()
const closeTimers = new Map<string, ReturnType<typeof setTimeout>>()
const allowNativeClose = new Set<string>()
const localSpeech = new LocalSpeechService({
	directory: join(app.getPath('userData'), 'local-speech'),
	// Chromium uses the native trust store and proxy policy; never disable TLS verification.
	fetch: (input, init) => net.fetch(input instanceof URL ? input.href : input, init),
})
/** The window is open, writable, not closing, and (when named) owns the conversation. */
function assertWindowOwner(windowId: string, sessionId?: string): void {
	const window = windows.entries().find(([id]) => id === windowId)?.[1]
	if (!window || window.isDestroyed())
		throw new ExpectedHostAnswer('This speech window has closed.')
	workspace.assertWindowWritable(windowId)
	if (workspace.view(windowId).closingWindow)
		throw new ExpectedHostAnswer('This speech window is closing.')
	if (sessionId !== undefined) workspace.assertOwner(windowId, sessionId)
}
const localSpeechRouting = new LocalSpeechRouting(localSpeech, {
	assertOwner: assertWindowOwner,
	deliver: (windowId, event) => {
		const window = windows.entries().find(([id]) => id === windowId)?.[1]
		if (window && !window.isDestroyed()) window.webContents.send('namzu:local-speech-event', event)
	},
})
let observedSpeechFailure: string | undefined
function observeSpeechFailure(message: string | undefined, operation: string): void {
	// Compare private fixed failure messages for deduplication; never write their text or audio.
	if (message && observedSpeechFailure !== message)
		diagnostics.record('local_speech_failed', { operation })
	observedSpeechFailure = message
}
localSpeech.subscribe((event) => {
	if (event.type === 'state') {
		observeSpeechFailure(
			event.state.error,
			event.state.installation === 'failed' ? 'localSpeechInstall' : 'localSpeechState',
		)
		for (const [, window] of windows.entries())
			if (!window.isDestroyed()) window.webContents.send('namzu:local-speech-event', event)
	} else {
		if (event.type === 'error') observeSpeechFailure(event.message, 'localSpeechSpeak')
		localSpeechRouting.event(event)
	}
})
const localListening = new LocalListeningService({
	directory: join(app.getPath('userData'), 'local-listening'),
	// Chromium uses the native trust store and proxy policy; never disable TLS verification.
	fetch: (input, init) => net.fetch(input instanceof URL ? input.href : input, init),
})
let observedListeningFailure: string | undefined
function observeListeningFailure(message: string | undefined, operation: string): void {
	// Compare private fixed failure messages for deduplication; never write their text or audio.
	if (message && observedListeningFailure !== message)
		diagnostics.record('local_listening_failed', { operation })
	observedListeningFailure = message
}
function discardAbortedWindows(): void {
	const current = new Set(workspace.snapshot().windows.map((item) => item.id))
	for (const [id, window] of windows.entries())
		if (!current.has(id)) {
			localSpeechRouting.cancelWindow(id)
			voiceInput.stopWindow(id)
			windows.remove(id)
			if (!window.isDestroyed()) window.destroy()
		}
	for (const [id, timer] of transferTimers)
		if (!workspace.hasTransfer(id)) {
			clearTimeout(timer)
			transferTimers.delete(id)
		}
}
/** The window's tabs move to another window, then it closes; the last one on Windows and Linux ends the app. */
function finishWindowClose(id: string, window: BrowserWindow): void {
	const pending = new Set(workspace.pendingNativeWindows())
	const target = windows
		.entries()
		.find(
			([otherId, candidate]) => otherId !== id && !pending.has(otherId) && !candidate.isDestroyed(),
		)
	if (target || staysRunningWithoutWindows()) {
		workspace.closeWindow(id, target?.[0])
		discardAbortedWindows()
		allowNativeClose.add(id)
		window.close()
	} else app.quit()
}
function watchTransfer(id: string): void {
	if (transferTimers.has(id)) return
	// This is a recovery deadline for an unresponsive renderer, not a test timing assertion.
	const timer = setTimeout(() => {
		transferTimers.delete(id)
		if (!workspace.hasTransfer(id)) return
		workspace.rollback(id)
		discardAbortedWindows()
		diagnostics.record('ipc_failed', {
			operation: 'workspaceAction',
			error: new Error('Workspace transfer was not acknowledged.'),
		})
	}, 30_000)
	timer.unref()
	transferTimers.set(id, timer)
}
app.on('second-instance', (_event, argv) =>
	secondInstance(
		argv,
		CONTINUE_SETUP_FLAG,
		() => void palComputerSetup.continueAfterRestart(),
		showMainWindow,
	),
)
const SAFE_START_FLAG = '--safe-start'
const safeStart = process.argv.includes(SAFE_START_FLAG)
const normalLaunchArgs = process.argv.slice(1).filter((arg) => arg !== SAFE_START_FLAG)
let safeStartNoticePending = safeStart
const cliEntry =
	process.env.NAMZU_DESKTOP_CLI ??
	bundledCliEntry({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath })
// The app's own Node, npm and (on Windows) Git for what the engine starts when the machine has none.
// `settingsStore` is made further down; the closures run only when an engine starts.
const toolchain = createToolchain({
	platform: process.platform,
	resourcesPath: process.resourcesPath,
	isPackaged: app.isPackaged,
	alwaysBundledNode: () => settingsStore.get().alwaysUseBundledNode,
})
const hostCommand = cliEntry
	? {
			program: process.execPath,
			args: desktopRuntimeNodeArgs(cliEntry),
			env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
		}
	: process.platform === 'win32'
		? {
				program: process.env.ComSpec ?? 'cmd.exe',
				args: ['/d', '/s', '/c', 'namzu acp --desktop'],
			}
		: { program: 'namzu', args: ['acp', '--desktop'] }
const kernelFirstCheck = Number(process.env.NAMZU_KERNEL_FIRST_CHECK_MS)
/**
 * Keeps the engine the app runs current and chooses it at every start. Undefined when this build has
 * no signing key (the repository has none): then the app asks nothing and behaves as it always did.
 */
const engineDelivery = createEngineDelivery({
	isPackaged: app.isPackaged,
	resourcesPath: process.resourcesPath,
	userData: app.getPath('userData'),
	env: process.env,
	platform: process.platform,
	arch: process.arch,
	execPath: process.execPath,
	clientVersion: app.getVersion(),
	// The platform adds the language of the app to a request; the feed is told none.
	fetch: webFetch(netCall(net as unknown as NetLike, { 'Accept-Language': '*' })),
	clock: {
		now: () => Date.now(),
		after: (ms, run) => {
			const timer = setTimeout(run, ms)
			timer.unref()
			return () => clearTimeout(timer)
		},
		every: (ms, run) => {
			const timer = setInterval(run, ms)
			timer.unref()
			return () => clearInterval(timer)
		},
	},
	enabled: () => settingsStore.get().keepEngineUpToDate && !downloadsPaused(),
	nodeFlags: () => desktopRuntimeNodeFlags(),
	publish: (view) => {
		sendToWindow(undefined, 'namzu:engine-delivery', view)
		// The command line row names what runs, so it is drawn again when that changes.
		engineUpdates.refresh()
	},
	...(!app.isPackaged &&
	Number.isFinite(kernelFirstCheck) &&
	kernelFirstCheck >= 0 &&
	kernelFirstCheck <= 30_000
		? { firstCheckDelayMs: kernelFirstCheck }
		: {}),
})
// The host is told which app it serves; the number is the app's own, read at run time.
const command: RuntimeCommand = {
	...hostCommand,
	transformEnv: (env) => toolchain.env(env),
	// Where the engine can read the app's own preferences, for the settings tools. Read only: a
	// change is asked of the app by notification.
	extraEnv: {
		NAMZU_DESKTOP_SETTINGS_FILE: join(app.getPath('userData'), 'desktop-settings.json'),
		NAMZU_DESKTOP_SAFE_START: safeStart ? '1' : '0',
	},
	clientVersion: app.getVersion(),
	// Told to each engine as it starts: it may ask for a tab of the Browser pane to work in.
	capabilities: () => [
		...(offersAgentPane({
			setting: settingsStore.get().agentBrowser,
			windows: browserPanes.size,
			display: hasDisplay(process.platform, process.env),
		})
			? [DESKTOP_BROWSER_PANE_CAPABILITY, DESKTOP_BROWSER_PANE_NEW_TAB_CAPABILITY]
			: []),
		// This app draws the card for a job the model proposes.
		DESKTOP_SCHEDULE_CARD_CAPABILITY,
		PLAN_APPROVAL_CAPABILITY,
	],
	...(engineDelivery ? { launcher: engineDelivery.launcher() } : {}),
}
const palComputerSettings = palComputerSetupSettings(
	process.platform,
	process.env,
	isEverydayLaunch(app.isPackaged, process.argv),
)
// How to run the same CLI as the runtime as its own short process: `computer status | setup |
// stop idle`, and the folder trust dialog's `hooks --cwd <folder> --json`.
const cliCommand: ComputerCliCommand | (() => Promise<ComputerCliLease>) = engineDelivery
	? async () => {
			const lease = await engineDelivery.lease()
			return {
				program: process.execPath,
				prefix: desktopCliPrefix(lease.entry),
				env: toolchain.env({ ...process.env, ELECTRON_RUN_AS_NODE: '1' }),
				release: lease.release,
			}
		}
	: cliEntry
		? {
				program: process.execPath,
				prefix: desktopCliPrefix(cliEntry),
				// Read at each use, not when this module loads: it reads `settingsStore`, made further down.
				get env() {
					return toolchain.env({ ...process.env, ELECTRON_RUN_AS_NODE: '1' })
				},
			}
		: process.platform === 'win32'
			? {
					program: process.env.ComSpec ?? 'cmd.exe',
					prefix: ['/d', '/s', '/c', 'namzu'],
					env: process.env,
				}
			: { program: 'namzu', prefix: [], env: process.env }
const computerCli = createComputerCli(cliCommand)
const folderHooks = createFolderHooksReader(cliCommand)
const palComputerConsent = new ConsentStore(
	join(app.getPath('userData'), 'pal-computer-setup.json'),
)
const palComputerSetup = new PalComputerSetupService({
	enabled: palComputerSettings.enabled,
	cli: computerCli,
	consent: palComputerConsent,
	resumeCommand: continueSetupCommand(process.execPath),
	now: () => Date.now(),
	publish: (state) => sendToWindow(undefined, 'namzu:pal-computer-setup', state),
})
const palComputerIdle = new IdleStopper({
	delayMs: palComputerSettings.idleMs,
	stop: (timeoutMs) => palComputerSetup.stopIdle(timeoutMs),
	busy: () => palComputerSetup.isRunning(),
	schedule: (ms, run) => {
		const timer = setTimeout(run, ms)
		timer.unref()
		return () => clearTimeout(timer)
	},
})
// Built before the operator that reports to it; `enabled` reads the settings store only when called.
/** What waits on the person, by kind, as the operator last reported it. */
let waitingByKind: { permission: string[]; question: string[] } = { permission: [], question: [] }
/** The conversations the icon counts: a kind set to Off adds none; Badge only and Banner both do. */
function countedForAttention(): string[] {
	const settings = settingsStore.get()
	const ids = new Set<string>()
	if (settings.notifyPermission !== 'off') for (const id of waitingByKind.permission) ids.add(id)
	if (settings.notifyQuestion !== 'off') for (const id of waitingByKind.question) ids.add(id)
	return [...ids]
}
const attention = new AttentionSignals({
	platform: process.platform,
	windows: () => windows.entries().map(([, window]) => window),
	setBadgeCount: (count) => {
		app.setBadgeCount(count)
	},
	bounceDock: () => app.dock?.bounce('informational'),
	cancelDockBounce: (id) => app.dock?.cancelBounce(id),
	overlayImage: (count) =>
		nativeImage.createFromBitmap(overlayBitmap(count).data, {
			width: OVERLAY_SIZE,
			height: OVERLAY_SIZE,
		}),
	enabled: () => settingsStore.get().attentionSignals,
})
// Brought forward once when something needs the main window and an application covers it.
const bringBack = new BringBack(() =>
	windows.entries().map(([, window]) => ({
		isDestroyed: () => window.isDestroyed(),
		isFocused: () => window.isFocused(),
		isMinimized: () => window.isMinimized(),
		isVisible: () => window.isVisible(),
		// Windows keeps another application's window on top of a background one: a request to move
		// up is dropped. A window made topmost and let go again lands above the ordinary windows
		// without taking focus, which is the one way a background program may show itself.
		moveTop: () => {
			if (process.platform === 'win32' && !window.isAlwaysOnTop()) {
				window.setAlwaysOnTop(true)
				window.setAlwaysOnTop(false)
			} else window.moveTop()
		},
		flashFrame: (flash: boolean) => window.flashFrame(flash),
	})),
)
// The pill is made when operator exists; events that arrive before then have nothing to show.
const working: { pill?: WorkingPill } = {}
/** A notification was clicked: bring a window forward and show that conversation. */
function showConversationFromNotice(sessionId: string): void {
	const open = new Map(windows.entries())
	// A click normally arrives with no window focused, so prefer a window that already has the
	// conversation as a tab, then the focused one, then any.
	const holder = windowsHoldingTab(workspace.snapshot(), sessionId)
		.map((windowId) => open.get(windowId))
		.find((window) => window && !window.isDestroyed())
	const target =
		holder ??
		BrowserWindow.getFocusedWindow() ??
		windows
			.entries()
			.map(([, window]) => window)
			.find((window) => !window.isDestroyed())
	if (!target || target.isDestroyed()) return
	if (target.isMinimized()) target.restore()
	target.show()
	target.focus()
	try {
		target.webContents.send('namzu:event', { kind: 'show-conversation', sessionId })
	} catch (error) {
		diagnostics.record('renderer_failed', { error })
	}
}
// An end-to-end run (never a packaged app) records each notification instead of showing it, so a
// test can read what would have been shown and click it without a notification service.
const noticeHook = !app.isPackaged && process.env.NAMZU_E2E_NOTICES === '1'
const noticeLog: { title: string; body: string; silent: boolean }[] = []
const noticeClicks: (() => void)[] = []
if (noticeHook) {
	const hooks = globalThis as unknown as Record<string, unknown>
	hooks.__namzuNotices = noticeLog
	hooks.__namzuNoticeClick = (index: number) => noticeClicks[index]?.()
}
// Built before the operator that reports to it; every callback reads its state only when called.
const notices = new SystemNotices({
	supported: () => noticeHook || Notification.isSupported(),
	windowFocused: () =>
		windows.entries().some(([, window]) => !window.isDestroyed() && window.isFocused()),
	show: (payload, onClick) => {
		if (noticeHook) {
			noticeLog.push({ ...payload })
			noticeClicks.push(onClick)
			return undefined
		}
		const notice = new Notification({ ...payload })
		notice.on('click', onClick)
		notice.show()
		return { close: () => notice.close() }
	},
	now: () => Date.now(),
	// A run that records instead of showing cannot wait half a minute for a turn to count as long,
	// nor three seconds for events to fold.
	...(noticeHook ? { finishedAfterMs: () => 1, foldMs: () => 50 } : {}),
	...(noticeHook
		? {}
		: { finishedAfterMs: () => settingsStore.get().notifyLongReplySeconds * 1000 }),
	schedule: (ms, run) => {
		const timer = setTimeout(run, ms)
		timer.unref()
		return () => clearTimeout(timer)
	},
	settings: () => {
		const settings = settingsStore.get()
		return {
			permission: settings.notifyPermission,
			question: settings.notifyQuestion,
			failed: settings.notifyError,
			finished: settings.notifyTaskComplete,
			sound: settings.notificationSound === 'system',
		}
	},
	projectName: (id): string | undefined => operator.projectNameOf(id),
	open: (id) => showConversationFromNotice(id),
})
const folderTrustGuard = createFolderTrustGuard({
	store: new TrustedFolderStore(join(app.getPath('userData'), 'trusted-folders.json'), {
		onError: (error, operation) =>
			diagnostics.record('ipc_failed', { operation: `trustedFolders.${operation}`, error }),
	}),
	// Read on each check: the setting can change while the app runs.
	enabled: () => settingsStore.get().retrustOnConfigChange,
	canonical: canonicalFolder,
})
const engineTrustList = new EngineTrustList(namzuHome(), (error, operation) =>
	diagnostics.record('ipc_failed', { operation: `trustList.${operation}`, error }),
)
const storageLayout = (): StorageLayout => ({
	userData: app.getPath('userData'),
	namzuHome: namzuHome(),
})
const operator = new Operator(
	command,
	(event: DesktopEvent) => {
		if (
			event.kind === 'pal-deleted' ||
			event.kind === 'conversation-removed' ||
			event.kind === 'project-removed'
		) {
			try {
				workspace.retireTabs(
					event.kind === 'conversation-removed' ? [event.sessionId] : event.sessionIds,
				)
				discardAbortedWindows()
			} catch (error) {
				diagnostics.record('ipc_failed', {
					operation: 'workspaceAction',
					error,
				})
			}
		}
		// A project whose folder is gone restores its unnamed conversations as one tab, not a row of
		// identical ones. The conversations and their drafts stay.
		if (event.kind === 'connection' && event.project.missing) {
			try {
				const layout = workspace.snapshot()
				const extra = operator
					.untitledConversationIds(event.project.id)
					.filter((id) => locateWorkspaceTab(layout, id))
					.slice(1)
				if (extra.length > 0) {
					workspace.retireTabs(extra)
					discardAbortedWindows()
				}
			} catch (error) {
				diagnostics.record('ipc_failed', { operation: 'workspaceAction', error })
			}
		}
		const unavailableProject =
			event.kind === 'project-removed'
				? event.projectId
				: event.kind === 'connection' &&
						(!event.project.trusted || event.project.status !== 'ready' || event.project.missing)
					? event.project.id
					: undefined
		if (unavailableProject)
			for (const watcher of projectWatches.values()) watcher.stopProject(unavailableProject)
		// A folder that is no longer trusted keeps no running terminal.
		const untrusted =
			event.kind === 'connection' && !event.project.trusted ? event.project.id : undefined
		if (event.kind === 'project-removed' || untrusted !== undefined)
			void terminals
				.closeProject(untrusted ?? (event as { projectId: string }).projectId)
				.then((tabs) => {
					if (tabs.length > 0) workspace.retireTabs(tabs)
					discardAbortedWindows()
				})
				.catch((error) => diagnostics.record('ipc_failed', { operation: 'closeTerminals', error }))
		if (
			event.kind === 'state' ||
			event.kind === 'turn-closed' ||
			event.kind === 'conversation-removed'
		) {
			sleepGuard.update()
			sleepGuard.updateSoon()
		}
		try {
			working.pill?.observe(event)
		} catch (error) {
			diagnostics.record('ipc_failed', { operation: 'workingPill', error })
		}
		// A page is told when its extension's state changes, so it can adapt; it cannot change it.
		if (event.kind === 'extensions-state') extensionUi?.stateChanged(event.id, event.state)
		windows.fanout(event, (error) => diagnostics.record('renderer_failed', { error }))
	},
	app.getPath('userData'),
	diagnostics,
	streamProxy,
	new OpenIn(
		systemOpenInHost({
			showItemInFolder: (path) => shell.showItemInFolder(path),
			openPath: (path) => shell.openPath(path),
		}),
	),
	folderTrustGuard,
	// A host that drops under an open conversation is reopened once, without a click.
	{
		autoReconnect: true,
		newConversationModel: () => settingsStore.get().newConversationModel,
		projectNames: new ProjectNameStore(join(app.getPath('userData'), 'project-names.json')),
		viewedConversations,
		openConversationTabs: () =>
			new Set(
				workspace
					.snapshot()
					.windows.flatMap((window) => workspaceGroups(window.root).flatMap((group) => group.tabs)),
			),
		attentionChanged: (_ids, byKind) => {
			waitingByKind = byKind
			attention.update(countedForAttention())
		},
		notices,
		// The agent is never allowed into Namzu's own windows: it could answer its own questions.
		ownAppNames: () => [app.getName(), 'Namzu', basename(process.execPath), 'Electron'],
		applyPreferences: (patch) => {
			settingsStore.set(patch)
		},
		needsMainWindow: () => {
			bringBack.needed()
		},
		// The agent's browser work in the Browser pane, when the setting leaves it there.
		agentPane: {
			relay: agentPaneRelay,
			allowed: () => settingsStore.get().agentBrowser === 'pane',
		},
	},
)
working.pill = new WorkingPill({
	create: (act) => createPillSurface(act),
	stop: (sessionId) => operator.cancel(sessionId),
	answer: (sessionId, requestId, response) =>
		operator.respondPermission(sessionId, requestId, response),
	own: (name) =>
		[app.getName(), 'Namzu', basename(process.execPath), 'Electron'].some(
			(own) =>
				own.replace(/\.exe$/i, '').toLowerCase() === name.replace(/\.exe$/i, '').toLowerCase(),
		),
})
operatorReady = true
/** Documents as the platform names it; the home folder's Documents when the platform has none. */
function documentsFolder(): string {
	try {
		return app.getPath('documents')
	} catch {
		return join(app.getPath('home'), 'Documents')
	}
}
function saveProjects(): void {
	const file = join(app.getPath('userData'), 'projects.json')
	writeFileSync(
		`${file}.tmp`,
		JSON.stringify([
			...new Set(
				operator
					.projectsForWindow()
					.filter((project) => !project.palId)
					// A folder that is gone stays listed (Locate or Remove), so it must come back next launch.
					.map((project) => project.path),
			),
		]),
		{ mode: 0o600 },
	)
	renameSync(`${file}.tmp`, file)
}
const sidebarSnapshot = new SidebarSnapshotStore(
	join(app.getPath('userData'), 'sidebar-snapshot.json'),
	{
		onError: (error) =>
			diagnostics.record('ipc_failed', { operation: 'setSidebarSnapshot', error }),
	},
)
/**
 * What each window should look like when it comes back: layout, panes, collapsed sections, and
 * whether a window was maximized. Read once, synchronously, before a window's first paint.
 */
const viewState = new StateStore({
	file: join(app.getPath('userData'), 'view-state.json'),
	fs: nodeStateFs,
	now: Date.now,
	schedule: (run, ms) => {
		const timer = setTimeout(run, ms)
		timer.unref()
		return () => clearTimeout(timer)
	},
	onError: (error) => diagnostics.record('ipc_failed', { operation: 'viewState', error }),
})
/** The window whose write is being applied, so its change is not sent back to it. */
let viewStateOrigin: string | undefined
/** Windows created by this app start that have not read their pre-paint snapshot yet. */
const launchWindows = new Set<string>()
let refreshCommandMenu: (() => void) | undefined
const settingsStore = new DesktopSettingsStore({
	file: join(app.getPath('userData'), 'desktop-settings.json'),
	onChange: (settings, previous) => {
		windows.fanout({ kind: 'settings', settings }, (error) =>
			diagnostics.record('renderer_failed', { error }),
		)
		if (
			settings.notifyPermission !== previous.notifyPermission ||
			settings.notifyQuestion !== previous.notifyQuestion
		)
			attention.update(countedForAttention())
		else if (settings.attentionSignals !== previous.attentionSignals) attention.refresh()
		// Settings can change the tab strip's switch; the View menu's checkbox follows it.
		if (settings.showConversationTabs !== previous.showConversationTabs) {
			const item = Menu.getApplicationMenu()?.getMenuItemById(SHOW_TABS_MENU_ID)
			if (item) item.checked = settings.showConversationTabs
		}
		if (settings.restoreTerminals !== previous.restoreTerminals) terminals.settingsChanged()
		if (settings.autoDownloadUpdates !== previous.autoDownloadUpdates) updates.autoDownloadChanged()
		if (settings.keepEngineUpToDate !== previous.keepEngineUpToDate)
			engineDelivery?.settingChanged()
		if (previous.browserCookies !== settings.browserCookies)
			// The agent's tabs live in a partition the setting picks: they are let go, and re-opened in the new one.
			agentPaneRelay.releaseAll('browser-cookies-changed', true)
		if (previous.browserCookies === 'restarts' && settings.browserCookies !== 'restarts')
			for (const partition of [partitionOf('restarts', ''), AGENT_PERSISTENT_PARTITION])
				void session
					.fromPartition(partition)
					.clearStorageData()
					.catch((error) =>
						diagnostics.record('ipc_failed', { operation: 'clearBrowserSignIns', error }),
					)
		if (settings.commandShortcuts !== previous.commandShortcuts) refreshCommandMenu?.()
		osRowsChanged(settings, previous)
		if (settings.retrustOnConfigChange && !previous.retrustOnConfigChange)
			void operator
				.rebaselineTrusted()
				.catch((error) => diagnostics.record('ipc_failed', { operation: 'rebaseline', error }))
	},
	onError: (error, operation) =>
		diagnostics.record('ipc_failed', {
			operation: operation === 'read' ? 'settings' : 'setSettings',
			error,
		}),
	onDamaged: (movedAside) => noteDamagedFile('settings', movedAside),
})
// Read before the app is ready, the only time Electron lets the graphics card be turned off.
if (!settingsStore.get().hardwareAcceleration) app.disableHardwareAcceleration()
// The rows the operating system applies: start at sign-in, the tray, staying awake, metered data.
const loginItemApi = {
	get: () => app.getLoginItemSettings(),
	set: (value: { openAtLogin: boolean }) => app.setLoginItemSettings(value),
}
const canStartAtLogin = loginItemAvailable(process.platform, app.isPackaged)
let loginItemProblem: string | undefined
const trayController = new TrayController({
	platform: process.platform,
	// The installed app has no loose icon file; the system can hand back the executable's own.
	loadIcon: async () => {
		// Namzu's own mark in the tile that reads against the system's bar; never any extension state.
		const image = nativeImage.createEmpty()
		for (const rep of trayRepresentations(
			process.platform,
			trayTheme(nativeTheme.shouldUseDarkColorsForSystemIntegratedUI),
		)) {
			let buffer = rep.png
			if (testProfile !== undefined) {
				// A test profile's icon carries a small dot, so it is not taken for the person's own.
				const picture = nativeImage.createFromBuffer(rep.png)
				const { width, height } = picture.getSize()
				if (width === rep.size && height === rep.size) {
					buffer = nativeImage
						.createFromBitmap(paintTestMark(picture.toBitmap(), rep.size), { width, height })
						.toPNG()
				} else {
					diagnostics.record('ipc_failed', {
						operation: 'tray',
						error: new Error(
							`tray icon is ${width}x${height}, not ${rep.size}x${rep.size}: test mark skipped`,
						),
					})
				}
			}
			image.addRepresentation({
				scaleFactor: rep.scaleFactor,
				width: rep.size,
				height: rep.size,
				buffer,
			})
		}
		if (!image.isEmpty()) return image
		const fallback = await app.getFileIcon(process.execPath, { size: 'small' })
		return fallback.isEmpty() ? undefined : fallback
	},
	makeTray: (icon) => new Tray(icon as Electron.NativeImage),
	menu: (template) => Menu.buildFromTemplate(template),
	open: () => showMainWindow(),
	quit: () => app.quit(),
	record: (error) => diagnostics.record('ipc_failed', { operation: 'tray', error }),
	title: appTitle,
})
// The tray follows the system's bar, not the app's own appearance choice.
nativeTheme.on('updated', () => void trayController.refreshIcon())
/** The app stays running with no window: always on macOS, and on the others while the tray icon is up. */
const staysRunningWithoutWindows = () => process.platform === 'darwin' || trayController.shown()
const sleepGuard = new SleepGuard(
	{
		start: (type) => powerSaveBlocker.start(type),
		stop: (id) => powerSaveBlocker.stop(id),
		isStarted: (id) => powerSaveBlocker.isStarted(id),
	},
	{
		onBattery: () => powerMonitor.isOnBatteryPower(),
		subscribe: (listener) => {
			powerMonitor.on('on-battery', listener)
			powerMonitor.on('on-ac', listener)
			return () => {
				powerMonitor.off('on-battery', listener)
				powerMonitor.off('on-ac', listener)
			}
		},
	},
	() => operator.runningReplies(),
	() => {
		const settings = settingsStore.get()
		return {
			appOpen: settings.keepAwakeAppOpen,
			whileWorking: settings.keepAwakeWhileWorking,
			onBattery: settings.keepAwakeOnBattery,
		}
	},
)
const meteredWatch = new MeteredWatch({
	...(process.platform === 'win32' ? { query: windowsCostQuery(process.env.SystemRoot) } : {}),
	every: (ms, run) => {
		const timer = setInterval(run, ms)
		timer.unref()
		return () => clearInterval(timer)
	},
	// A connection that stops being metered lets a waiting update start.
	onChange: () => {
		updates.autoDownloadChanged()
		engineDelivery?.settingChanged()
	},
})
/** Whether downloads Namzu starts by itself wait now: the person asked, and the connection is metered. */
function downloadsPaused(): boolean {
	return settingsStore.get().pauseOnMetered && meteredWatch.state() === 'metered'
}
let revertingLoginItem = false
function osRowsChanged(settings: DesktopSettings, previous: DesktopSettings): void {
	// The put-back after a refusal is not a new request: it must not wipe the refusal line.
	if (settings.runOnStartup !== previous.runOnStartup && canStartAtLogin && !revertingLoginItem) {
		const result = applyLoginItem(loginItemApi, settings.runOnStartup, process.platform)
		loginItemProblem = result.problem
		// The system's answer is the truth: a refused change puts the saved wish back.
		if (result.enabled !== settings.runOnStartup)
			queueMicrotask(() => {
				revertingLoginItem = true
				try {
					settingsStore.set({ runOnStartup: result.enabled })
				} catch (error) {
					diagnostics.record('ipc_failed', { operation: 'loginItem', error })
				} finally {
					revertingLoginItem = false
				}
			})
	}
	if (settings.systemTray !== previous.systemTray)
		void trayController.sync(settings.systemTray, trayName(process.platform))
	if (
		settings.quickEntryShortcut !== previous.quickEntryShortcut ||
		settings.voiceShortcut !== previous.voiceShortcut
	)
		syncShortcuts()
	sleepGuard.update()
	if (settings.pauseOnMetered !== previous.pauseOnMetered) {
		updates.autoDownloadChanged()
		engineDelivery?.settingChanged()
	}
}
const pendingEntries = new PendingQueue()
let quickEntryWindow: BrowserWindow | undefined
function closeQuickEntry(): void {
	const window = quickEntryWindow
	quickEntryWindow = undefined
	if (window && !window.isDestroyed()) window.close()
}
/** The app's own face as a data address (a data page cannot reach the app's files); undefined when it is missing. */
function quickEntryFont(): string | undefined {
	try {
		const bytes = readFileSync(join(here, '../renderer/fonts/Geist-wght.woff2'))
		return `data:font/woff2;base64,${bytes.toString('base64')}`
	} catch {
		return undefined
	}
}
/** The small box a global shortcut opens: one line, closed by Enter, Escape or losing focus. */
function openQuickEntry(): void {
	if (quickEntryWindow && !quickEntryWindow.isDestroyed()) {
		closeQuickEntry()
		return
	}
	const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
	const { width, height } = QUICK_ENTRY_SIZE
	const window = new BrowserWindow({
		width,
		height,
		x: Math.round(display.workArea.x + (display.workArea.width - width) / 2),
		y: Math.round(display.workArea.y + display.workArea.height * 0.25),
		frame: false,
		resizable: false,
		minimizable: false,
		maximizable: false,
		skipTaskbar: true,
		alwaysOnTop: true,
		transparent: false,
		show: false,
		title: 'Namzu Quick Entry',
		webPreferences: {
			preload: join(here, '../quick-entry-preload.cjs'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			webSecurity: true,
		},
	})
	quickEntryWindow = window
	window.setMenuBarVisibility(false)
	window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
	window.webContents.on('will-navigate', (event) => event.preventDefault())
	window.once('ready-to-show', () => {
		if (window.isDestroyed()) return
		window.show()
		window.focus()
	})
	window.on('blur', () => {
		if (quickEntryWindow === window) closeQuickEntry()
	})
	window.on('closed', () => {
		if (quickEntryWindow === window) quickEntryWindow = undefined
	})
	void window
		.loadURL(quickEntryUrl({ appearance: heardAppearance, fontData: quickEntryFont() }))
		.catch((error) => {
			diagnostics.record('renderer_load_failed', { error })
			if (quickEntryWindow === window) closeQuickEntry()
		})
}
/** Bring an app window forward and tell it something is waiting; a window not open yet asks on its own. */
function deliverPending(): void {
	const target = showMainWindow()
	if (!target) return
	try {
		target.webContents.send('namzu:event', { kind: 'pending-entry' })
	} catch (error) {
		diagnostics.record('renderer_failed', { error })
	}
}
const shortcuts = new ShortcutController(
	{
		register: (accelerator, run) => globalShortcut.register(accelerator, run),
		unregister: (accelerator) => globalShortcut.unregister(accelerator),
	},
	{
		quickEntry: openQuickEntry,
		voice: () => {
			pendingEntries.addVoice()
			deliverPending()
		},
	},
)
function syncShortcuts(): void {
	const settings = settingsStore.get()
	shortcuts.sync({ quickEntry: settings.quickEntryShortcut, voice: settings.voiceShortcut })
}
let canOpenMainWindow = false
const windowFocusOrder = new Map<string, number>()
let windowFocusSequence = 0

/** Bring the last focused workspace forward, or reopen the saved workspace after close. */
function showMainWindow(): BrowserWindow | undefined {
	if (!canOpenMainWindow || quitting || stopped) return
	return openMainWindow({
		windows: windows.entries(),
		pending: workspace.pendingNativeWindows(),
		focusOrder: windowFocusOrder,
		create: () => {
			const saved = workspace.persisted().windows[0]
			void createWindow(saved?.id, saved?.bounds).catch((error) =>
				diagnostics.record('startup_failed', { error }),
			)
		},
	})
}
async function osState(): Promise<OsState> {
	await trayController.settled()
	// The system's answer is the truth: a startup entry changed outside Namzu is adopted as the wish.
	const startupNow = canStartAtLogin ? readLoginItem(loginItemApi) : undefined
	if (startupNow !== undefined && startupNow !== settingsStore.get().runOnStartup)
		try {
			settingsStore.set({ runOnStartup: startupNow })
		} catch (error) {
			diagnostics.record('ipc_failed', { operation: 'loginItem', error })
		}
	const tray = trayController.problem()
	return {
		platform: process.platform,
		...(canStartAtLogin
			? {
					loginItem: {
						enabled: readLoginItem(loginItemApi),
						...(loginItemProblem ? { problem: loginItemProblem } : {}),
					},
				}
			: {}),
		tray: { shown: trayController.shown(), ...(tray ? { problem: tray } : {}) },
		shortcuts: { quickEntry: shortcuts.state('quickEntry'), voice: shortcuts.state('voice') },
		...(meteredWatch.available() ? { metered: { state: meteredWatch.state() } } : {}),
	}
}
const voiceInput = new VoiceInputManager({
	conversation: {
		activity: (sessionId) => operator.voiceActivity(sessionId),
		cancel: (sessionId) => operator.cancel(sessionId),
		sendSpoken: async (sessionId, text) => {
			await operator.sendSpoken(sessionId, text)
		},
	},
	createAdapters: () => ({
		detector: new LocalVoiceActivityDetector(localListening),
		recognizer: new LocalSpeechRecognizer(localListening),
	}),
	assertOwner: assertWindowOwner,
	deliver: (windowId, event) => {
		const window = windows.entries().find(([id]) => id === windowId)?.[1]
		if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
			window.webContents.send('namzu:voice-input-event', event)
	},
	consentAccepted: () => settingsStore.get().voiceInputAccepted,
	engineState: () => localListening.state(),
	record: (operation, error) => diagnostics.record('ipc_failed', { operation, error }),
})
localListening.subscribe((event) => {
	observeListeningFailure(
		event.state.error,
		event.state.installation === 'failed' ? 'localListeningInstall' : 'localListeningState',
	)
	for (const [, window] of windows.entries())
		if (!window.isDestroyed()) window.webContents.send('namzu:local-listening-event', event)
	voiceInput.noteEngine(event.state)
})
/**
 * Record your screen. A recording lives in this process's memory: the pictures, the controls the
 * person used and their words reach no file, and no window sees them until Send on the review sheet.
 */
const recording = new RecordingHost({
	settings: () => settingsStore.get(),
	saveSettings: (patch) => settingsStore.set(patch),
	listening: localListening,
	broadcast: (notice, only) => {
		for (const [, window] of windows.entries())
			if (
				!window.isDestroyed() &&
				!window.webContents.isDestroyed() &&
				(only === undefined || window.webContents.id === only)
			)
				window.webContents.send('namzu:recording-notice', notice)
	},
	openSettings: () => showMainWindow(),
	fake: testProfile !== undefined && process.env.NAMZU_RECORDING_FAKE === '1',
})
app.on('browser-window-created', (_event, window) => recording.watchWindow(window))
/** `NAMZU_HOME`, default `~/.namzu`: where the command line keeps conversations and its trust list. */
function namzuHome(): string {
	const configured = process.env.NAMZU_HOME
	return configured ? resolve(configured) : join(app.getPath('home'), '.namzu')
}
const terminalStore = new TerminalTabStore(
	join(app.getPath('userData'), 'terminal-tabs.json'),
	(error, operation) =>
		diagnostics.record('ipc_failed', { operation: `terminalTabs.${operation}`, error }),
)
const sendTerminalEvent = (windowId: string, event: TerminalEvent): void => {
	const target = windows.entries().find(([id]) => id === windowId)?.[1]
	try {
		if (target && !target.isDestroyed() && !target.webContents.isDestroyed())
			target.webContents.send('namzu:terminal-event', event)
	} catch (error) {
		diagnostics.record('renderer_failed', { error })
	}
}
const terminals = new TerminalHub({
	projectHost: (projectId) => operator.terminalHost(projectId),
	createClient: (connection) => new TerminalHostClient(connection),
	settings: () => settingsStore.get(),
	shellEnvironment: () => shellEnvironment(),
	engineHost: async (engine) => {
		// A tab that runs Namzu's own command line runs the engine chosen now, and holds its folder.
		const lease = engine === 'namzu' && engineDelivery ? await engineDelivery.lease() : undefined
		return {
			...engineHost({
				execPath: process.execPath,
				...((lease?.entry ?? cliEntry) ? { cliEntry: lease?.entry ?? cliEntry } : {}),
				nodeArgs: desktopRuntimeNodeFlags(),
			}),
			...(lease ? { release: lease.release } : {}),
		}
	},
	publish: (tabs) =>
		windows.fanout({ kind: 'terminals', terminals: tabs }, (error) =>
			diagnostics.record('renderer_failed', { error }),
		),
	send: sendTerminalEvent,
	save: (tabs) => terminalStore.save(tabs),
	clock: {
		now: () => Date.now(),
		every: (ms, run) => {
			const timer = setInterval(run, ms)
			timer.unref()
			return () => clearInterval(timer)
		},
		after: (ms, run) => {
			const timer = setTimeout(run, ms)
			timer.unref()
			return () => clearTimeout(timer)
		},
	},
	onError: (error, operation) => diagnostics.record('ipc_failed', { operation, error }),
	onEnd: (info) => void engineUpdates.terminalEnded(info),
})
const dataFolders = (): Record<DataFolderKind, string> => ({
	app: app.getPath('userData'),
	namzu: namzuHome(),
	diagnostics: diagnostics.directory,
	speech: join(app.getPath('userData'), 'local-speech'),
})
const FOLDER_LABELS: Record<DataFolderKind, string> = {
	app: 'Desktop app data',
	namzu: 'Namzu home (conversations and trusted folders)',
	diagnostics: 'Diagnostic logs',
	speech: 'Downloaded voice',
}
function desktopInfo(): DesktopInfo {
	const folders = dataFolders()
	const separate = engineUpdates
		.state()
		.items.find((item) => item.id === 'namzu-cli' && !item.bundled && !item.missing)
	return {
		version: app.getVersion(),
		...readRuntimeVersions(cliEntry),
		...(separate?.installed ? { installedCliVersion: separate.installed } : {}),
		platform: `${process.platform} ${process.arch}`,
		folders: (Object.keys(folders) as DataFolderKind[]).map((kind) => ({
			kind,
			label: FOLDER_LABELS[kind],
			path: folders[kind],
		})),
	}
}
/** Opens one of the app's own folders. The renderer names a kind, never a path. */
async function openDataFolder(kind: unknown): Promise<void> {
	const folders = dataFolders()
	if (typeof kind !== 'string' || !Object.hasOwn(folders, kind)) throw new Error('Unknown folder.')
	const failure = await shell.openPath(folders[kind as DataFolderKind])
	if (failure) throw new ExpectedHostAnswer('This folder does not exist yet.')
}
function register(): void {
	let sequence = 0
	const clipboardWriter = new ClipboardTextWriter((text) => clipboard.writeText(text))
	// In-memory partition (no `persist:`): isolated from the app's cookies and cache.
	const linkPreview = createLinkPreviewService({
		network: electronLinkPreviewNetwork(session.fromPartition('namzu-link-preview')),
	})
	const conversationReads = new Map<
		string,
		{ projectId: string; promise: ReturnType<Operator['openConversation']> }
	>()
	type WindowContext = { id: string; window: BrowserWindow }
	const readOwners = new Map<string, number>([
		['palCommunication', 0],
		['palInbox', 0],
		['draft', 0],
		['draftSettings', 0],
		['attachments', 0],
		['jobs', 0],
		['browserPane', 0],
		['readJob', 0],
		['agentSupport', 0],
		['listAgents', 0],
		['readAgent', 0],
		['stopAgent', 0],
		['contextUsage', 0],
		['harnesses', 1],
		['providers', 1],
		['readyConversation', 1],
		['conversationMarkdown', 0],
		['undoStatus', 0],
		['undoPreview', 0],
		['turnRestoreSupport', 0],
		['toolOutput', 0],
		['readToolImage', 0],
		['toolOutputSupported', 0],
		['models', 2],
		['modelSettings', 3],
		['plugins', 1],
		['attachTerminal', 0],
	])
	const writeOwners = new Map<string, number>([
		['updatePalPermission', 0],
		['createPalSubscription', 0],
		['disablePalSubscription', 0],
		['selectHarness', 0],
		['selectProvider', 0],
		['selectAuto', 0],
		['setPluginEnabled', 0],
		['pickAttachments', 0],
		['addAttachments', 0],
		['removeAttachment', 0],
		['moveAttachments', 0],
		['send', 0],
		['sendCurrent', 0],
		['retryTurn', 0],
		['retryLastTurn', 0],
		['stopHandoff', 0],
		['continueWithoutReply', 0],
		['reopenLastMessage', 0],
		['undoTurn', 0],
		['rewindCode', 0],
		['saveDraft', 0],
		['saveDraftSettings', 0],
		['voiceInputStart', 0],
		['voiceInputAudio', 0],
		['recordingSend', 0],
		['cancel', 0],
		['takeQueued', 0],
		['removeQueued', 0],
		['updateQueued', 0],
		['sendNow', 0],
		['respondPermission', 0],
		['answerQuestion', 0],
		['revokeComputerApp', 0],
		['stopJob', 0],
		['renameConversation', 0],
		['setConversationPinned', 0],
		['forkConversation', 0],
		['askSideChat', 0],
		['cancelSideChat', 0],
		['writeTerminal', 0],
	])
	const catalogueActions = new Set([
		'renameConversation',
		'setConversationPinned',
		'forkConversation',
		'conversationMarkdown',
	])
	const globalWrites = new Set([
		'customEndpointAction',
		'startProviderSignIn',
		'cancelProviderSignIn',
		'completeProviderSignIn',
		'setSettings',
		'scheduleAction',
		'removeProject',
		'renameProject',
		'locateProject',
		'restoreProject',
		'localSpeechUninstall',
		'localSpeechConfigure',
		'localSpeechInstall',
		'localListeningUninstall',
		'localListeningInstall',
		'createPal',
		'updatePal',
		'deletePal',
		'removeConversation',
		'startPalComputer',
		'stopPalComputer',
		'rebootPalComputer',
		'takeOverPalComputer',
		'returnPalComputerControl',
		'palComputerInput',
		'openProject',
		'openChat',
		'createProject',
		'trustFolder',
		'reconnectProject',
		'restartProject',
		'trustProject',
		'newConversation',
		'forkConversation',
		'restoreConversation',
		'deleteConversation',
		'startPalInbox',
	])
	const registerHandler = (
		name: string,
		action: (context: WindowContext, args: unknown[]) => unknown,
	) => {
		ipcMain.handle(`namzu:${name}`, (event, ...args) =>
			// An expected condition answers as a value, so Electron logs no handler error.
			answerExpected(
				observeDesktopIpc(
					diagnostics,
					name,
					() => {
						const context = windows.authenticate(event, page)
						const writeIndex = writeOwners.get(name)
						if (writeIndex !== undefined || globalWrites.has(name))
							workspace.assertWindowWritable(context.id)
						if (globalWrites.has(name) && workspace.view(context.id).closingWindow)
							throw new ExpectedHostAnswer('This window is preparing to close.')
						const readIndex = readOwners.get(name)
						const owner = args[writeIndex ?? readIndex ?? -1]
						const projectOwner = projectDraftOwner(owner)
						if (projectOwner?.workspace) {
							if (projectOwner.workspace.windowId !== context.id)
								throw new ExpectedHostAnswer('This draft belongs to another window.')
							workspace.assertProjectDraft(
								context.id,
								projectOwner.workspace.groupId,
								writeIndex !== undefined,
							)
						}
						// A sidebar row has no tab anywhere. Only a tab in another window makes these
						// actions that window's to take; the operator adopts a tab-less conversation.
						const catalogueOnly =
							catalogueActions.has(name) &&
							typeof owner === 'string' &&
							!locateWorkspaceTab(workspace.snapshot(), owner)
						if (
							owner !== undefined &&
							!catalogueOnly &&
							!(typeof owner === 'string' && owner.startsWith('project:'))
						) {
							if (writeIndex !== undefined) workspace.assertOwner(context.id, owner)
							else if (readIndex !== undefined) workspace.assertReadable(context.id, owner)
						}
						if (name === 'moveAttachments') workspace.assertOwner(context.id, args[1])
						return action(context, args)
					},
					++sequence,
				).catch((error: unknown) => {
					// A request still in flight when the app begins to quit is refused by the layer below;
					// nobody is left to read the refusal, and Electron would print it as a handler error.
					if (quitting && isQuitRefusal(error)) return undefined
					throw error
				}),
			),
		)
	}
	const openExternal = (url: unknown) => shell.openExternal(externalSourceUrl(url))
	const handle = (name: string, action: (...args: never[]) => unknown) =>
		registerHandler(name, (_context, args) => action(...(args as never[])))
	const handleWindow = (
		name: string,
		action: (context: WindowContext, ...args: never[]) => unknown,
	) => registerHandler(name, (context, args) => action(context, ...(args as never[])))
	handleWindow('workspace', ({ id }) => workspace.view(id))
	handleWindow('workspaceReady', ({ id }, transferId: string) => {
		const view = workspace.ready(id, transferId)
		discardAbortedWindows()
		return view
	})
	handleWindow('workspaceCloseReady', ({ id, window }, closeId: string) => {
		workspace.assertCloseReady(id, closeId)
		const timer = closeTimers.get(id)
		if (timer) clearTimeout(timer)
		closeTimers.delete(id)
		finishWindowClose(id, window)
	})
	handleWindow('workspaceAction', async ({ id, window }, action: WorkspaceAction) => {
		if (!action || typeof action !== 'object') throw new Error('Invalid workspace action.')
		if (action.kind === 'reopen') {
			const owner = await workspace.reopen(id, (tabId, alreadyOpen) =>
				operator.admitClosedConversation(tabId, alreadyOpen),
			)
			const target = windows.entries().find(([windowId]) => windowId === owner)?.[1]
			if (target && !target.isDestroyed()) {
				if (target.isMinimized()) target.restore()
				if (!target.isVisible()) target.show()
				target.focus()
			}
			return workspace.view(id)
		}
		if (action.kind === 'detach') {
			const bounds = clampWorkspaceBounds(
				action.bounds ?? {
					...window.getBounds(),
					x: window.getBounds().x + 40,
					y: window.getBounds().y + 40,
				},
				screen.getAllDisplays().map((display) => display.workArea),
			)
			const transfer = workspace.beginDetach(id, action.tabId, action.sourceGroupId, bounds)
			watchTransfer(transfer.id)
			try {
				await createWindow(transfer.destinationWindowId, bounds)
			} catch (error) {
				workspace.rollback(transfer.id)
				discardAbortedWindows()
				throw error
			}
			return workspace.view(id)
		}
		let size: { width: number; height: number } | undefined
		if (action.kind === 'move') {
			const target = windows.entries().find(([windowId]) => windowId === action.targetWindowId)?.[1]
			if (!target || target.isDestroyed())
				throw new ExpectedHostAnswer('The destination window is unavailable.')
			const [width, height] = target.getContentSize()
			size = { width, height: Math.max(1, height - 32) }
			if (action.size && Number.isFinite(action.size.width) && Number.isFinite(action.size.height))
				size = {
					width: Math.max(1, Math.min(width, action.size.width)),
					height: Math.max(1, Math.min(size.height, action.size.height)),
				}
		}
		const view = workspace.action(id, action, size)
		// A terminal lives as long as its tab: closing the tab ends the process tree.
		if (action.kind === 'close' && isTerminalTabId(action.tabId))
			void terminals
				.close(action.tabId)
				.catch((error) => diagnostics.record('ipc_failed', { operation: 'closeTerminal', error }))
		if (view.outgoingTransfer) watchTransfer(view.outgoingTransfer.id)
		if (view.pendingTransfer) watchTransfer(view.pendingTransfer.id)
		discardAbortedWindows()
		return view
	})
	// The one synchronous read: the first render needs the saved layout before it paints. It
	// authenticates the exact owned main frame like every other handler, answers null on any
	// refusal, and carries seed data only (the async reads replace all of it).
	ipcMain.on('namzu:boot', (event) => {
		try {
			const context = windows.authenticate(event, page)
			const launch = launchWindows.delete(context.id)
			const view = workspace.view(context.id)
			const layout = view.layout.windows.find((item) => item.id === context.id)
			const tabs = workspaceGroups(layout?.root ?? null).flatMap((group) => group.tabs)
			const damaged = damagedNotices.current()
			const notice = safeStartNoticePending
				? {
						id: damaged?.id ?? 'safe-start',
						text: ['Namzu started without extensions.', damaged?.text].filter(Boolean).join(' '),
					}
				: damaged
			event.returnValue = {
				settings: settingsStore.get(),
				workspace: view,
				projects: operator.projectsForWindow(),
				conversations: operator.savedConversationViews(tabs),
				launch,
				sidebar: sidebarSnapshot.get(),
				collapsedSections: operator.sidebarCollapsed(),
				sidebarFilter: operator.sidebarFilter(),
				notice,
			} satisfies DesktopBoot
		} catch (error) {
			diagnostics.record('ipc_failed', { operation: 'boot', error })
			event.returnValue = null
		}
	})
	// The interface state: one synchronous read before the first paint, then writes that are
	// fire and forget. Each authenticates the exact owned main frame and answers a refusal quietly.
	const viewStateOwner = (event: Electron.IpcMainEvent): string | undefined => {
		try {
			return windows.authenticate(event, page).id
		} catch (error) {
			diagnostics.record('ipc_failed', { operation: 'viewState', error })
			return undefined
		}
	}
	ipcMain.on('namzu:viewState', (event) => {
		event.returnValue = viewStateOwner(event) ? viewState.snapshot() : null
	})
	ipcMain.on('namzu:viewStateImport', (event, legacy: unknown) => {
		const id = viewStateOwner(event)
		if (!id) {
			event.returnValue = null
			return
		}
		viewStateOrigin = id
		try {
			const result = viewState.importLegacy(legacy)
			event.returnValue = { snapshot: viewState.snapshot(), deletable: result.deletable }
		} finally {
			viewStateOrigin = undefined
		}
	})
	ipcMain.on('namzu:viewStateSet', (event, key: unknown, value: unknown) => {
		const id = viewStateOwner(event)
		if (!id || typeof key !== 'string' || typeof value !== 'string') return
		// These keys are written by the main process alone.
		const idOfKey = defineOf(key)?.id
		if (idOfKey === 'window.mode' || idOfKey === 'browser.tabs') return
		viewStateOrigin = id
		try {
			viewState.set(key, value)
		} finally {
			viewStateOrigin = undefined
		}
	})
	ipcMain.on('namzu:viewStateRemove', (event, key: unknown) => {
		const id = viewStateOwner(event)
		if (!id || typeof key !== 'string' || defineOf(key)?.id === 'browser.tabs') return
		viewStateOrigin = id
		try {
			viewState.remove(key)
		} finally {
			viewStateOrigin = undefined
		}
	})
	// Another window sees a change as the storage event it already listens for.
	viewState.onChange((change) => {
		for (const [id, window] of windows.entries()) {
			if (id === viewStateOrigin || window.isDestroyed() || window.webContents.isDestroyed())
				continue
			window.webContents.send('namzu:viewStateChanged', change)
		}
	})
	handle('terminals', () => terminals.list())
	handle('terminalAvailability', (projectId: string) => terminals.availability(projectId))
	handle('osState', () => osState())
	handle('storageUsage', () => measureStorage(storageLayout()))
	handle('clearStorage', (id: unknown) => clearStorage(storageLayout(), id))
	handle('trustedFolders', () => engineTrustList.view())
	handle('removeTrustedFolder', (path: unknown) => {
		const view = engineTrustList.remove(path)
		// Desktop's fingerprint of the folder goes too, so adding it back is a first trust again.
		try {
			folderTrustGuard.forget(path as string)
		} catch (error) {
			diagnostics.record('ipc_failed', { operation: 'forgetFolderRecord', error })
		}
		return view
	})
	handle('startNewTrustedFolders', () => engineTrustList.startNewList())
	handle('takePendingEntries', () => pendingEntries.take())
	ipcMain.on(QUICK_ENTRY_SUBMIT, (event, text: unknown) => {
		if (!quickEntryWindow || event.sender !== quickEntryWindow.webContents) return
		const kept = typeof text === 'string' && pendingEntries.addLine(text)
		closeQuickEntry()
		if (kept) deliverPending()
	})
	ipcMain.on(QUICK_ENTRY_CANCEL, (event) => {
		if (quickEntryWindow && event.sender === quickEntryWindow.webContents) closeQuickEntry()
	})
	handle('terminalShells', () =>
		availableShells(shellEnvironment()).map((value) => ({
			value,
			label: SHELL_CHOICE_LABELS[value],
		})),
	)
	handleWindow('openTerminal', async ({ id: windowId }, value: unknown) => {
		const request = readTerminalOpenRequest(value)
		workspace.assertWindowWritable(windowId)
		workspace.assertProjectDraft(windowId, request.groupId)
		const result = await terminals.open(request)
		try {
			workspace.open(windowId, result.terminal.id, request.groupId, {
				keepFront: request.kind === 'shell' && request.background === true,
			})
		} catch (error) {
			await terminals.close(result.terminal.id)
			throw error
		}
		return result
	})
	handleWindow(
		'attachTerminal',
		({ id: windowId }, tabId: string, viewerId: string, options?: unknown) =>
			terminals.attach(tabId, viewerId, windowId, readTerminalAttachOptions(options)),
	)
	handleWindow('detachTerminal', ({ id: windowId }, tabId: string, viewerId: string) =>
		terminals.detach(tabId, viewerId, windowId),
	)
	handleWindow('writeTerminal', ({ id: windowId }, tabId: string, viewerId: string, data: string) =>
		terminals.write(tabId, viewerId, windowId, data),
	)
	handleWindow(
		'resizeTerminal',
		({ id: windowId }, tabId: string, viewerId: string, cols: number, rows: number) =>
			terminals.resize(tabId, viewerId, windowId, cols, rows),
	)
	handleWindow('closeTerminal', async ({ id: windowId }, tabId: string) => {
		if (!isTerminalTabId(tabId)) throw new Error('Invalid terminal tab.')
		workspace.assertWindowWritable(windowId)
		const placed = locateWorkspaceTab(workspace.snapshot(), tabId)
		if (placed) workspace.assertOwner(windowId, tabId)
		await terminals.close(tabId)
		if (placed) workspace.retireTabs([tabId])
	})
	handle('settings', () => settingsStore.get())
	const settingsConfirmation = new SettingsConfirmation({
		get: () => settingsStore.get(),
		set: (patch) => settingsStore.set(patch),
	})
	handleWindow('setSettings', ({ id }, patch: unknown, token: unknown) =>
		settingsConfirmation.change(id, patch, token),
	)
	const configSettings = new ConfigSettings({
		read: (projectId) => operator.configSettings(projectId),
		write: (path, value) => operator.setConfigSetting(path, value),
		validate: (path, value) => operator.validateConfigSetting(path, value),
	})
	handle('configSettings', (projectId?: string) => configSettings.read(projectId))
	handleWindow('setConfigSetting', ({ id }, change: unknown, token: unknown) =>
		configSettings.change(id, change, token),
	)
	const userMcpServers = new UserMcpServers({
		read: () => operator.userMcpServers(),
		readOne: (name) => operator.userMcpServer(name),
		save: (change, dryRun) => operator.saveUserMcpServer(change, dryRun),
		remove: (name) => operator.removeUserMcpServer(name),
	})
	handleWindow('pickFolder', async ({ window }) => {
		if (!window) return null
		const picked = await dialog.showOpenDialog(window, {
			title: 'Add a folder',
			properties: ['openDirectory'],
		})
		return picked.canceled || !picked.filePaths[0] ? null : picked.filePaths[0]
	})
	handle('existingFolders', (paths: unknown) => existingFolders(paths))
	handle('installedSkills', (projectId?: string) => operator.installedSkills(projectId))
	handle('skillCatalog', (projectId?: string) => operator.skillCatalog(projectId))
	handle('skillFiles', (name: unknown, projectId?: string) => operator.skillFiles(name, projectId))
	handle('skillFile', (name: unknown, path: unknown, projectId?: string) =>
		operator.skillFile(name, path, projectId),
	)
	// Skills the person adds: main opens the dialog or takes the drop, checks each path and
	// remembers it; the engine is asked only about paths remembered for this window.
	const skillPaths = createSkillPathRegistry()
	// An end-to-end run (never a packaged app) names the files the dialog would have returned.
	const e2ePick = !app.isPackaged ? process.env.NAMZU_E2E_SKILL_PICK : undefined
	// The same for the plugin file dialog: the paths an end-to-end run names instead of a dialog.
	const e2ePluginPick = !app.isPackaged ? process.env.NAMZU_E2E_PLUGIN_PICK : undefined
	handleWindow('chooseSkillFiles', async ({ id, window }) => {
		if (!window) return []
		if (e2ePick) {
			const paths: unknown = JSON.parse(e2ePick)
			return skillPaths.register(
				id,
				Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [],
			)
		}
		const picked = await dialog.showOpenDialog(window, {
			title: 'Add a skill',
			properties: ['openFile', 'multiSelections'],
			filters: [{ name: 'Skills', extensions: ['skill', 'zip', 'md'] }],
		})
		return picked.canceled ? [] : skillPaths.register(id, picked.filePaths)
	})
	handleWindow('chooseSkillFolder', async ({ id, window }) => {
		if (!window) return []
		const picked = await dialog.showOpenDialog(window, {
			title: 'Choose a folder',
			properties: ['openDirectory'],
		})
		return picked.canceled ? [] : skillPaths.register(id, picked.filePaths)
	})
	handleWindow('dropSkillFiles', ({ id }, paths: unknown) =>
		skillPaths.register(
			id,
			Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [],
		),
	)
	handleWindow('stageSkills', ({ id }, paths: unknown, projectId?: string) => {
		const taken = skillPaths.take(id, paths)
		if ('error' in taken) throw new ExpectedHostAnswer(taken.error)
		return operator.stageSkills(taken.paths, projectId)
	})
	handle('installSkills', (change: unknown, projectId?: string) =>
		operator.installSkills(change, projectId),
	)
	handle('createSkill', (change: unknown, projectId?: string) =>
		operator.createSkill(change, projectId),
	)
	handle('changeSkill', (change: unknown, projectId?: string) =>
		operator.changeSkill(change, projectId),
	)
	handle('removeSkill', (name: unknown, tier: unknown, projectId?: string) =>
		operator.removeSkill(name, tier, projectId),
	)
	// Plugins the person adds: the same registry as skills; one file or folder at a time.
	handleWindow('choosePluginFile', async ({ id, window }) => {
		if (!window) return []
		if (e2ePluginPick) {
			const paths: unknown = JSON.parse(e2ePluginPick)
			return skillPaths.registerPlugin(
				id,
				Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [],
			)
		}
		const picked = await dialog.showOpenDialog(window, {
			title: 'Add a plugin',
			properties: ['openFile'],
			filters: [{ name: 'Plugins', extensions: ['zip', 'plugin'] }],
		})
		return picked.canceled ? [] : skillPaths.registerPlugin(id, picked.filePaths)
	})
	handleWindow('choosePluginFolder', async ({ id, window }) => {
		if (!window) return []
		const picked = await dialog.showOpenDialog(window, {
			title: 'Choose a folder',
			properties: ['openDirectory'],
		})
		return picked.canceled ? [] : skillPaths.registerPlugin(id, picked.filePaths)
	})
	handleWindow('dropPluginFile', ({ id }, paths: unknown) =>
		skillPaths.registerPlugin(
			id,
			Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [],
		),
	)
	handleWindow('stagePlugin', ({ id }, path: unknown, opId?: unknown, projectId?: string) => {
		const taken = skillPaths.takePlugin(id, path)
		if ('error' in taken) throw new ExpectedHostAnswer(taken.error)
		return operator.stagePlugin(taken.path, opId, projectId)
	})
	handle('previewMarketplace', (source: unknown, projectId?: string) =>
		operator.previewMarketplace(source, projectId),
	)
	handle('reviewMarketplace', (source: unknown, opId?: unknown, projectId?: string) =>
		operator.reviewMarketplace(source, opId, projectId),
	)
	handle('addMarketplace', (change: unknown, projectId?: string) =>
		operator.addMarketplace(change, projectId),
	)
	handle('marketplaces', (projectId?: string) => operator.marketplaces(projectId))
	handle('removeMarketplace', (change: unknown, projectId?: string) =>
		operator.removeMarketplace(change, projectId),
	)
	handle('updateMarketplaces', (change: unknown, projectId?: string) =>
		operator.updateMarketplaces(change, projectId),
	)
	handle('availablePlugins', (marketplace: unknown, projectId?: string) =>
		operator.availablePlugins(marketplace, projectId),
	)
	handle('planPlugin', (change: unknown, projectId?: string) =>
		operator.planPlugin(change, projectId),
	)
	handle('installPlugin', (change: unknown, projectId?: string) =>
		operator.installPlugin(change, projectId),
	)
	handle('enablePlugin', (change: unknown, projectId?: string) =>
		operator.enablePlugin(change, projectId),
	)
	handle('checkPluginUpdate', (change: unknown, projectId?: string) =>
		operator.checkPluginUpdate(change, projectId),
	)
	handle('updatePlugin', (change: unknown, projectId?: string) =>
		operator.updatePlugin(change, projectId),
	)
	handle('uninstallPlugin', (change: unknown, projectId?: string) =>
		operator.uninstallPlugin(change, projectId),
	)
	handle('cancelOp', (opId: unknown, projectId?: string) => operator.cancelOp(opId, projectId))
	handle('engineBrowser', () => operator.engineBrowser())
	handle('standingInstructions', () => operator.standingInstructions())
	handle('saveStandingInstructions', (text: unknown, revision: unknown) =>
		operator.saveStandingInstructions(text, revision),
	)
	handle('savedMemories', (projectId: unknown) => operator.savedMemories(projectId))
	handle('readSavedMemory', (projectId: unknown, id: unknown) =>
		operator.readSavedMemory(projectId, id),
	)
	handle('updateSavedMemory', (projectId: unknown, change: unknown) =>
		operator.updateSavedMemory(projectId, (change ?? {}) as Record<string, unknown>),
	)
	handle('deleteSavedMemory', (projectId: unknown, change: unknown) =>
		operator.deleteSavedMemory(projectId, (change ?? {}) as Record<string, unknown>),
	)
	handle('userMcpServers', () => userMcpServers.read())
	handle('userMcpServer', (name: unknown) => userMcpServers.readOne(name))
	handleWindow('saveUserMcpServer', ({ id }, change: unknown, token: unknown) =>
		userMcpServers.save(id, change, token),
	)
	handle('removeUserMcpServer', (name: unknown) => userMcpServers.remove(name))
	handle('desktopInfo', () => desktopInfo())
	handle('openDataFolder', (kind: unknown) => openDataFolder(kind))
	handle('openPalFolder', async (id: unknown) => {
		const failure = await shell.openPath(await operator.palFolder(id as string))
		if (failure) throw new Error('This Pal’s folder could not be opened.')
	})
	handle('updateState', () => updates.state)
	handle('updateInfo', () => updates.info())
	handle('downloadUpdate', () => updates.download())
	handle('checkForUpdate', () => updates.check())
	handle('installUpdate', () => updates.install())
	handle('cancelUpdateInstall', () => updates.cancel())
	handleWindow('reportUiBusy', ({ id }, busy: unknown) => updates.report(id, busy))
	handle('engineDelivery', () => engineDelivery?.view() ?? UNAVAILABLE_ENGINE_VIEW)
	handle('useOwnEngine', async () => {
		await engineDelivery?.useOwnEngine()
		return engineDelivery?.view() ?? UNAVAILABLE_ENGINE_VIEW
	})
	handle('engineUpdates', () => engineUpdates.state())
	handle('checkEngineUpdates', () => engineUpdates.check())
	handle('claimEngineUpdateAnnouncements', () => engineUpdates.claimAnnouncements())
	handleWindow('updateEngine', ({ id: windowId }, value: unknown) => {
		const request = readEngineUpdateRequest(value)
		workspace.assertWindowWritable(windowId)
		workspace.assertProjectDraft(windowId, request.groupId)
		return engineUpdates.update(request.engine, {
			windowId,
			groupId: request.groupId,
			...(request.projectId ? { projectId: request.projectId } : {}),
		})
	})
	handle('diagnostics', () => diagnostics.view())
	handle('openExternal', openExternal)
	// registerHandler authenticates the exact owned main frame before this
	// narrow write-only capability; no browser permission or read API is added.
	handle('copyText', (text: unknown) => clipboardWriter.copy(text))
	handleWindow('pasteTerminal', ({ window }) => {
		if (window.isFocused()) window.webContents.paste()
	})
	// Both resolve null for every refusal or failure, so nothing reaches diagnostics.
	handle('linkPreview', (url: unknown) => linkPreview.page(url))
	handle('linkPreviewImage', (url: unknown, kind: unknown) => linkPreview.image(url, kind))
	handle('localSpeechState', async () => {
		const state = await localSpeech.state()
		observeSpeechFailure(state.error, 'localSpeechState')
		return state
	})
	handle('localSpeechConfigure', (settings: Parameters<LocalSpeechService['configure']>[0]) =>
		localSpeech.configure(settings),
	)
	handle('localSpeechInstall', () => localSpeech.install())
	handle('localSpeechUninstall', () => localSpeech.uninstall())
	registerHandler('localSpeechSpeak', ({ id }, args) => localSpeechRouting.speak(id, args[0]))
	registerHandler('localSpeechCancel', ({ id }, args) => localSpeechRouting.cancel(id, args[0]))
	registerHandler('localSpeechAcknowledge', ({ id }, args) =>
		localSpeechRouting.acknowledge(id, args[0], args[1]),
	)
	handle('localListeningState', async () => {
		const state = await localListening.state()
		observeListeningFailure(state.error, 'localListeningState')
		return state
	})
	handle('localListeningInstall', () => localListening.install())
	handle('localListeningCancelInstall', () => localListening.cancelInstall())
	handle('localListeningUninstall', () => localListening.uninstall())
	registerHandler('voiceInputStart', ({ id }, args) => voiceInput.start(id, args[0]))
	registerHandler('voiceInputAudio', ({ id }, args) => voiceInput.audio(id, args[0], args[1]))
	registerHandler('voiceInputStop', ({ id }) => voiceInput.stop(id))
	handle('recordingAvailability', () => recording.availability())
	handleWindow('recordingStart', ({ window }, options: unknown) =>
		recording.begin(window, readRecordingStart(options)),
	)
	handle('recordingReview', () => recording.controller.review())
	handle('recordingEdit', (edit: unknown) => {
		if (!edit || typeof edit !== 'object') throw new Error('Invalid recording change.')
		const change = edit as { kind?: unknown; id?: unknown; index?: unknown }
		if (change.kind === 'step' && Number.isInteger(change.id))
			return recording.controller.removeStep(change.id as number)
		if (change.kind === 'picture' && Number.isInteger(change.index))
			return recording.controller.removePicture(change.index as number)
		if (change.kind === 'pictures') return recording.controller.removePictures()
		if (change.kind === 'voice') return recording.controller.removeVoice()
		throw new Error('Invalid recording change.')
	})
	handle('recordingDiscard', () => recording.controller.discardReview())
	handle('recordingSend', (ownerId: string, note: unknown) => {
		if (note !== undefined && (typeof note !== 'string' || note.length > 5_000))
			throw new Error('Invalid note.')
		const delivery = recording.controller.deliver(note)
		// The review closes only once the draft has taken the recording.
		const attachments = operator.addRecording(ownerId, delivery.attachment)
		recording.controller.confirmSent()
		return { attachments, text: delivery.composerText }
	})
	handleWindow('recordingAudio', ({ window }, samples: unknown) => {
		if (recording.isNarrator(window)) recording.controller.audio(readVoiceChunk(samples))
	})
	handleWindow('recordingNarrationLost', ({ window }) => {
		if (recording.isNarrator(window)) recording.controller.narrationLost()
	})
	handleWindow('setComputerKeyboardCapture', ({ window }, enabled: boolean) => {
		if (typeof enabled !== 'boolean') throw new Error('Invalid computer keyboard focus.')
		window.webContents.setIgnoreMenuShortcuts(enabled)
	})
	ipcMain.on('namzu:rendererDiagnostic', (event, report: unknown) => {
		try {
			windows.authenticate(event, page)
		} catch {
			return
		}
		if (!report || typeof report !== 'object') return
		const value = report as {
			reason?: unknown
			line?: unknown
			column?: unknown
		}
		const reason =
			value.reason === 'type-error' ||
			value.reason === 'reference-error' ||
			value.reason === 'unhandled-rejection'
				? value.reason
				: undefined
		diagnostics.record('renderer_failed', {
			reason,
			line: typeof value.line === 'number' ? value.line : undefined,
			column: typeof value.column === 'number' ? value.column : undefined,
		})
	})
	handle('windowChrome', () => windowChrome(process.platform))
	handleWindow('setWindowAppearance', ({ window }, appearance: unknown) => {
		const colors = windowCaptionColors(appearance)
		if (window.isDestroyed()) return
		nativeTheme.themeSource = appearance === 'light' ? 'light' : 'dark'
		heardAppearance = appearance === 'light' ? 'light' : 'dark'
		if (process.platform === 'win32' || process.platform === 'linux')
			window.setTitleBarOverlay(colors)
	})
	handle('windowMenuModel', () => windowMenuModel(Menu.getApplicationMenu()))
	handleWindow('runWindowMenuItem', ({ window }, id: unknown) => {
		if (window.isDestroyed()) return
		const item = windowMenuItem(Menu.getApplicationMenu(), id)
		clickWindowMenuItem(item, window, window.webContents)
	})
	handle('projects', () => operator.projectsForWindow())
	handle('pals', () => operator.listPals())
	handle('setSidebarFilter', (value: unknown) => operator.setSidebarFilter(value))
	handle('sidebarCollapsed', () => operator.sidebarCollapsed())
	handle('acknowledgeNotice', (id: unknown) => {
		const damagedAcknowledged = damagedNotices.acknowledge(id)
		if (id === 'safe-start' || damagedAcknowledged) safeStartNoticePending = false
	})
	handle('setSidebarSnapshot', (value: unknown) => {
		if (!sidebarSnapshot.set(value)) throw new Error('Invalid sidebar snapshot.')
	})
	handle('setSidebarSectionCollapsed', (id: unknown, collapsed: unknown) =>
		operator.setSidebarSectionCollapsed(id, collapsed),
	)
	handle('palUnread', () => operator.palUnread())
	handle('setPalUnread', (id: unknown, unread: unknown) => operator.setPalUnread(id, unread))
	handle('conversationUnread', () => operator.conversationUnread())
	handle('setConversationUnread', (id: unknown, unread: unknown) =>
		operator.setConversationUnread(id, unread),
	)
	handle('palInbox', (sessionId: string, palId: string) => operator.palInbox(sessionId, palId))
	handle('palCommunication', (sessionId: string, palId: string) =>
		operator.palCommunication(sessionId, palId),
	)
	handle('updatePalPermission', (sessionId: string, palId: string, change: PalPermissionChange) =>
		operator.updatePalPermission(sessionId, palId, change),
	)
	handle(
		'createPalSubscription',
		(sessionId: string, palId: string, input: PalSubscriptionCreate) =>
			operator.createPalSubscription(sessionId, palId, input),
	)
	handle(
		'disablePalSubscription',
		(sessionId: string, palId: string, input: PalSubscriptionDisable) =>
			operator.disablePalSubscription(sessionId, palId, input),
	)
	handle('palProviders', () => operator.palProviders())
	handle('startProviderSignIn', (provider: unknown) =>
		operator.startProviderSignIn(provider, openExternal),
	)
	handle('providerSignInStatus', (attemptId: unknown) => operator.providerSignInStatus(attemptId))
	handle('cancelProviderSignIn', (attemptId: unknown) => operator.cancelProviderSignIn(attemptId))
	handle('completeProviderSignIn', (attemptId: unknown, code: unknown) =>
		operator.completeProviderSignIn(attemptId, code),
	)
	handle('customEndpoints', () => operator.customEndpoints())
	handle('customEndpointAction', (input: Parameters<typeof operator.customEndpointAction>[0]) =>
		operator.customEndpointAction(input),
	)
	handle('providerConnections', () => operator.providerConnections())
	handle('saveProviderKey', (provider: unknown, apiKey: unknown) =>
		operator.saveProviderKey(provider, apiKey),
	)
	handle('removeProviderKey', (provider: unknown) => operator.removeProviderKey(provider))
	handle('testProvider', (provider: unknown) => operator.testProvider(provider))
	handle('palModels', (provider: string) => operator.palModels(provider))
	handle('createPal', (input: PalCreateInput) => operator.createPal(input))
	handle('updatePal', (id: string, revision: number, changes: Partial<PalChanges>) =>
		operator.updatePal(id, revision, changes),
	)
	handle('deletePal', (id: string, revision: number) => operator.deletePal(id, revision))
	handle('removeConversation', async (id: string) => {
		releaseAwake((sessionId) => sessionId === id)
		const result = await operator.removeConversation(id)
		// What the window kept about it (panel tabs, presentation) goes with it.
		if (typeof id === 'string') {
			for (const pane of browserPanes.values()) pane.forgetConversation(id)
			viewState.forgetConversation(id)
		}
		return result
	})
	// A removal can be taken back for a few minutes. The proof is main's own, bound to this
	// window and the exact folder, and it goes through the same pick checks as a new folder.
	const readdTokens = new FolderAccessTokens()
	handleWindow('removeProject', async ({ id: windowId }, id: string) => {
		const before = operator.listProjects().find((item) => item.id === id)
		const result = await operator.removeProject(id)
		// projects.json is read again at startup; a stale path would bring the project back.
		try {
			saveProjects()
		} catch (error) {
			diagnostics.record('ipc_failed', { operation: 'removeProject', error })
		}
		return before?.trusted
			? { ...result, readdToken: readdTokens.issue(windowId, canonicalFolder(before.path)) }
			: result
	})
	handleWindow('restoreProject', async ({ id: windowId }, token: string) => {
		const path = readdTokens.take(token, windowId)
		if (!path)
			throw new ExpectedHostAnswer(
				'Adding it back expired. Use Add new project to choose the folder again.',
			)
		const project = await folderAccess.picked(windowId, path)
		saveProjects()
		return project
	})
	handle('renameProject', (id: string, name: string) => operator.renameProject(id, name))
	handle('renameConversation', (id: string, title: string) =>
		operator.renameConversation(id, title),
	)
	handle('setConversationPinned', (id: string, pinned: boolean) =>
		operator.setConversationPinned(id, pinned),
	)
	handle('askSideChat', (id: string, request: import('../shared/protocol.js').SideChatRequest) =>
		operator.askSideChat(id, request),
	)
	handle('cancelSideChat', (id: string, requestId: string) =>
		operator.cancelSideChat(id, requestId),
	)
	handle('forkConversation', (...args: Parameters<Operator['forkConversation']>) =>
		operator.forkConversation(...args),
	)
	handle('conversationMarkdown', (id: string) => operator.conversationMarkdown(id))
	handle('projectGit', (id: string) => operator.projectGit(id))
	handle('refreshLimits', (id: string) => operator.refreshLimits(id))
	handle('commitPreview', (id: string, paths: string[]) => operator.commitPreview(id, paths))
	handle('commit', (id: string, request: CommitRequestView) => operator.commit(id, request))
	handle('startMcpSignIn', (projectId: string, name: unknown) =>
		operator.startMcpSignIn(projectId, name, openExternal),
	)
	handle('mcpSignInStatus', (attemptId: unknown) => operator.providerSignInStatus(attemptId))
	handle('cancelMcpSignIn', (attemptId: unknown) => operator.cancelProviderSignIn(attemptId))
	handle('mcpServerAction', (projectId: string, name: unknown, action: unknown) =>
		operator.mcpServerAction(projectId, name, action),
	)
	handle('mcpServers', (id: string) => operator.mcpServers(id))
	handle('hooksView', (id?: string) => operator.hooksView(id))
	// Scheduled jobs, read only: the renderer names a job by id and never a path.
	handle('scheduleJobs', () => operator.scheduleJobs())
	handle('scheduleJob', (id: unknown) => operator.scheduleJob(id))
	handle('scheduleHistory', (id: unknown, limit?: unknown) => operator.scheduleHistory(id, limit))
	handle('scheduleService', () => operator.scheduleService())
	handle('scheduleAction', (action: unknown, id: unknown) => operator.scheduleAction(action, id))
	// The Extensions page: only the methods the page uses go through, and adding a package is only ever
	// the file the person picked in the native dialog, never a path the page names.
	handle('extensionsCall', (method: string, params?: Record<string, unknown>) => {
		if (!EXTENSION_BRIDGE_METHODS.includes(method))
			throw new Error('That is not an extensions method.')
		// A page goes with the extension it belongs to, once the turn off or removal went through.
		return closePageAfter(
			method,
			readExtensionId(params?.id),
			Promise.resolve(operator.extensions(method, params)),
			(id) => extensionUi?.closeExtension(id),
		)
	})
	// Extension pages: the renderer reports a rectangle and the main process draws the page there, in its own
	// view and its own session. Every value from the renderer is read defensively before it is used.
	if (!safeStart)
		extensionUi ??= new ExtensionUiService({
			preloadPath: join(here, '../extension-page-preload.cjs'),
			engine: (method, params) => operator.extensionsForPages(method, params),
			locale: () => app.getLocale(),
			emit: (event) =>
				windows.fanout({ kind: 'extension-page', ...event }, (error) =>
					diagnostics.record('renderer_failed', { error }),
				),
			audit: (id, event, detail) =>
				diagnostics.record('ipc_failed', {
					operation: `extension-page ${event}`,
					error: `${id}: ${detail}`,
				}),
		})
	handleWindow(
		'extensionPageShow',
		async ({ window }, extensionId: unknown, pageId: unknown, bounds: unknown) => {
			const id = readExtensionId(extensionId)
			const page = readPageId(pageId)
			const b = readBounds(bounds)
			if (!window || !id || !page || !b || !extensionUi) return { ok: false, reason: 'refused' }
			return extensionUi.show(window, id, page, b)
		},
	)
	handle('extensionPageBounds', (extensionId: unknown, pageId: unknown, bounds: unknown) => {
		const id = readExtensionId(extensionId)
		const page = readPageId(pageId)
		const b = readBounds(bounds)
		if (id && page && b) extensionUi?.setBounds(id, page, b)
	})
	handle('extensionPageClose', (extensionId: unknown, pageId: unknown) => {
		const id = readExtensionId(extensionId)
		const page = readPageId(pageId)
		if (id && page) extensionUi?.close(id, page)
	})
	handle('extensionPageTheme', (theme: unknown) => {
		const t = readTheme(theme)
		if (t) extensionUi?.setTheme(t.dark, t.tokens)
	})
	handleWindow('extensionsAddFromFile', async ({ window }, locale?: string) => {
		if (!window) return null
		const picked = await dialog.showOpenDialog(window, {
			title: 'Add an extension',
			properties: ['openFile'],
			filters: [{ name: 'Namzu extension', extensions: ['nzx'] }],
		})
		if (picked.canceled || !picked.filePaths[0]) return null
		return operator.extensions('namzu/extensions/add', {
			path: picked.filePaths[0],
			...(typeof locale === 'string' && locale.length <= 35 ? { locale } : {}),
		})
	})
	handle('approveMcpServers', (id: string, servers: unknown) =>
		operator.approveMcpServers(id, servers),
	)
	handle('searchConversations', (query: unknown) => operator.searchConversations(query))
	handle('projectPr', (id: string) => operator.projectPr(id))
	handle('projectChanges', (id: string) => operator.projectChanges(id))
	handle('projectDiff', (id: string, path: string) => operator.projectDiff(id, path))
	handle('projectCompare', (id: string, request: unknown) => operator.projectCompare(id, request))
	handleWindow('watchProjectFiles', ({ id, window }, projectId?: unknown, folders?: unknown) => {
		if (projectId !== undefined && (typeof projectId !== 'string' || !Array.isArray(folders)))
			return
		let watcher = projectWatches.get(id)
		if (!watcher) {
			if (!projectId) return
			watcher = new ProjectWatch(
				(project) => operator.projectWatchRoot(project),
				(event, root) => {
					if (root) operator.invalidateProjectFiles(root)
					if (!window.isDestroyed()) window.webContents.send('namzu:event', event)
				},
			)
			projectWatches.set(id, watcher)
		}
		return watcher.setScope(
			typeof projectId === 'string' ? projectId : undefined,
			Array.isArray(folders) ? folders : undefined,
		)
	})
	handle('listProjectDirectory', (id: string, dir: string) =>
		operator.listProjectDirectory(id, dir),
	)
	handle('projectFileIndex', (id: string) => operator.projectFileIndex(id))
	handle('readProjectFile', (id: string, path: string) => operator.readProjectFile(id, path))
	handle('writeProjectFile', (id: string, path: string, contents: string, revision: string) =>
		operator.writeProjectFile(id, path, contents, revision),
	)
	handle('readSessionOutput', (id: string, path: string) => operator.readSessionOutput(id, path))
	handleWindow('browserPane', ({ id }, sessionId: string, request: BrowserPaneRequest) => {
		const host = browserPanes.get(id)
		if (!host) throw new ExpectedHostAnswer('The browser is not available here.')
		const read = readBrowserRequest(request)
		// The person's take-over and hand-back go through the relay, which tells the engine.
		if (read.kind === 'takeover') agentPaneRelay.takeOver(sessionId, read.tabId)
		else if (read.kind === 'handback') agentPaneRelay.handBack(sessionId, read.tabId)
		return host.handle(sessionId, read)
	})
	handleWindow('keepAwake', ({ id }, sessionId: string, on?: boolean) => {
		if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 400)
			throw new Error('Invalid conversation.')
		if (on === undefined) return awakeHolds.has(sessionId)
		if (on && !awakeHolds.has(sessionId))
			awakeHolds.set(sessionId, {
				blocker: powerSaveBlocker.start('prevent-display-sleep'),
				windowId: id,
			})
		else if (!on) releaseAwake((held) => held === sessionId)
		return awakeHolds.has(sessionId)
	})
	handle(
		'openSessionOutput',
		(id: string, path: string, target: 'browser' | 'file-manager' | 'system') =>
			operator.openSessionOutput(id, path, target),
	)
	handle('describeSessionOutputs', (id: string, paths: string[]) =>
		operator.describeSessionOutputs(id, paths),
	)
	handle('madeSessionFiles', (id: string) => operator.madeSessionFiles(id))
	// The dialog is the only place a destination is chosen; the window never names a path to write.
	handleWindow('saveSessionOutput', ({ window }, id: string, path: string) =>
		operator.saveSessionOutput(id, path, async (defaultName) => {
			if (!window) return undefined
			const picked = await dialog.showSaveDialog(window, {
				title: 'Save a copy',
				defaultPath: join(app.getPath('downloads'), defaultName),
			})
			return picked.canceled ? undefined : picked.filePath
		}),
	)
	handle('resolveProjectLinks', (id: string, refs: string[]) =>
		operator.resolveProjectLinks(id, refs),
	)
	handle(
		'openProjectPath',
		(id: string, path: string, target: 'editor' | 'file-manager' | 'terminal', line?: number) =>
			operator.openProjectPath(id, path, target, line),
	)
	handle('projectEditors', () => operator.projectEditors())
	handle('archivedConversations', (id: string, offset?: number) =>
		operator.archivedConversations(id, offset),
	)
	handle('openArchivedConversation', (id: string) => operator.openArchivedConversation(id))
	handle('deleteConversation', (id: string) => operator.deleteConversation(id))
	handle('restoreConversation', (sessionId: string) => operator.restoreConversation(sessionId))
	handle('openPal', (id: string) => operator.openPal(id))
	handle('palComputer', async (id: string) => {
		const state = await operator.palComputer(id)
		palComputerIdle.observe(id, state.status === 'ready')
		return state
	})
	handle('palInboxStart', (palId: string) => operator.palInboxStart(palId))
	handle('startPalInbox', (palId: string) => operator.startPalInbox(palId))
	handle('startPalComputer', async (id: string) => {
		// A computer that is starting is in use: the machine must not be stopped under it.
		palComputerIdle.observe(id, true)
		try {
			const state = await operator.startPalComputer(id)
			palComputerIdle.observe(id, state.status === 'ready' || state.requiresStop === true)
			return state
		} catch (error) {
			palComputerIdle.observe(id, false)
			throw error
		}
	})
	handle('stopPalComputer', async (id: string) => {
		const state = await operator.stopPalComputer(id)
		palComputerIdle.observe(id, state.status === 'ready' || state.requiresStop === true)
		return state
	})
	handle('palComputerSetup', (fresh?: boolean) => palComputerSetup.view(fresh === true))
	// Main runs only the plan it computed in its own latest check; the id is a confirmation, not an input.
	handle('runPalComputerSetup', (planId: unknown, palId?: unknown) =>
		palComputerSetup.run(planId, typeof palId === 'string' ? palId : undefined),
	)
	handle('restartPc', () =>
		restartPc({
			platform: process.platform,
			due: palComputerSetup.restartIsDue(),
			spawn: (program, args, options) => spawn(program, args, options),
			onError: (error) => diagnostics.record('restart_failed', { error }),
		}),
	)
	handle('rebootPalComputer', (id: string, generation: string) =>
		operator.rebootPalComputer(id, generation),
	)
	handle('palScreen', (id: string, generation?: string) => operator.palScreen(id, generation))
	handle('openPalComputerStream', (id: string, generation: string) =>
		operator.openPalComputerStream(id, generation),
	)
	handle('closePalComputerStream', (id: string) => operator.closePalComputerStream(id))
	handle('humanComputer', () => humanComputer())
	handle('takeOverPalComputer', (id: string, generation: string) =>
		operator.takeOverPalComputer(id, generation),
	)
	handle('returnPalComputerControl', (id: string, generation: string) =>
		operator.returnPalComputerControl(id, generation),
	)
	handle('palComputerInput', (id: string, generation: string, input: PalComputerInput) =>
		operator.palComputerInput(id, generation, input),
	)
	handle('openChat', async () => {
		const project = await operator.openChat()
		saveProjects()
		return project
	})
	const folderAccess = new FolderAccess({
		openProject: (path) => operator.openProject(path),
		findProject: (id) => operator.listProjects().find((item) => item.id === id),
		listProjects: () => operator.listProjects(),
		trust: (id) => operator.trust(id),
		// What would start by itself comes from the engine's own reading of the folder; the
		// dialog's parser answers only when the engine cannot.
		inspectFolder: (path) => inspectFolderWithHooks(path, folderHooks),
	})
	handleWindow('openProject', async ({ id: windowId, window }) => {
		if (!window) return null
		const picked = await dialog.showOpenDialog(window, {
			title: 'Open a project',
			properties: ['openDirectory'],
		})
		if (picked.canceled || !picked.filePaths[0]) return null
		// The native picker is the only consent a normal folder needs; main records it here.
		const project = await folderAccess.picked(windowId, picked.filePaths[0])
		saveProjects()
		return project
	})
	handleWindow('locateProject', async ({ id: windowId, window }, id: string) => {
		if (!window) return null
		const missing = operator.missingProject(id)
		if (!missing) throw new ExpectedHostAnswer('This project is no longer waiting for its folder.')
		const picked = await dialog.showOpenDialog(window, {
			title: `Find the folder for \u201c${missing.name}\u201d`,
			properties: ['openDirectory'],
		})
		if (picked.canceled || !picked.filePaths[0]) return null
		// The conversations stay with the project: the new folder takes over its id when it connects.
		operator.expectRelocation(canonicalFolder(picked.filePaths[0]), id)
		const project = await folderAccess.picked(windowId, picked.filePaths[0])
		if (project.id !== id && !project.pending) await operator.removeProject(id)
		saveProjects()
		return project
	})
	handle('createProject', async () => {
		const path = await createNewProject({ documents: documentsFolder() })
		const project = await folderAccess.created(path)
		saveProjects()
		return project
	})
	handleWindow('trustFolder', async ({ id: windowId }, token: string) => {
		const project = await folderAccess.admit(windowId, token)
		saveProjects()
		return project
	})
	handle('reconnectProject', (id: string) => operator.reconnect(id))
	handleWindow('restartProject', async ({ window }, id: string) => {
		const result = await operator.restart(id)
		if (!('confirm' in result)) return result.project
		const detail = [
			result.replies ? 'Any replies in progress will stop.' : '',
			result.permissions ? 'Any unanswered permission requests will close.' : '',
			'Your saved conversation history will still be available.',
		]
			.filter(Boolean)
			.join(' ')
		const { response } = await dialog.showMessageBox(window, {
			type: 'warning',
			message: 'Restart the project engine?',
			detail,
			buttons: ['Keep working', 'Restart engine'],
			defaultId: 0,
			cancelId: 0,
		})
		return response === 1 ? result.confirm() : result.project
	})
	handleWindow('trustProject', ({ id: windowId }, id: string, token?: string) =>
		folderAccess.confirm(windowId, id, token),
	)
	handle('conversations', async (id: string) => {
		const listed = await operator.listConversations(id)
		recordOnce('conversations_listed')
		return listed
	})
	handleWindow('newConversation', async ({ id: windowId }, id: string) => {
		const before = workspace.view(windowId)
		const groupId =
			before.layout.windows.find((item) => item.id === windowId)?.focusedGroupId ??
			before.homeGroupId
		const conversation = await operator.newConversation(id)
		workspace.open(windowId, conversation.id, groupId)
		return conversation
	})
	handle('harnesses', (id: string, sessionId?: string) =>
		operator.rereadCurrent(sessionId, () => operator.harnesses(id, sessionId)),
	)
	handle(
		'selectHarness',
		async (id: string, engine: import('../shared/protocol.js').HarnessView['selected']) => {
			try {
				return await operator.selectHarness(id, engine)
			} catch (error) {
				// A newer choice replaced this one: the answer is whatever is selected now.
				if (!(error instanceof SupersededConversationSettingsError)) throw error
				return operator.currentHarnesses(id)
			}
		},
	)
	handleWindow('openConversation', async ({ id: windowId }, project: string, id: string) => {
		const before = workspace.view(windowId)
		const groupId =
			before.layout.windows.find((item) => item.id === windowId)?.focusedGroupId ??
			before.homeGroupId
		const existingOwner = locateWorkspaceTab(workspace.snapshot(), id)
		if (existingOwner) workspace.assertReadable(windowId, id)
		else workspace.open(windowId, id, groupId)
		try {
			let read = conversationReads.get(id)
			if (read && read.projectId !== project)
				throw new ExpectedHostAnswer('This conversation belongs to another project.')
			if (!read) {
				const promise = operator.openConversation(project, id).finally(() => {
					if (conversationReads.get(id)?.promise === promise) conversationReads.delete(id)
				})
				read = { projectId: project, promise }
				conversationReads.set(id, read)
			}
			const result = await read.promise
			workspace.assertReadable(windowId, id)
			return result
		} catch (error) {
			if (!existingOwner) {
				workspace.abortTransfers(windowId)
				discardAbortedWindows()
				const current = locateWorkspaceTab(workspace.snapshot(), id)
				if (current?.windowId === windowId)
					workspace.action(windowId, {
						kind: 'close',
						tabId: id,
						groupId: current.groupId,
					})
			}
			throw error
		}
	})
	handleWindow('readyConversation', async ({ id: windowId }, project: string, id: string) => {
		await operator.rereadCurrent(id, () => operator.readyConversation(project, id))
		workspace.assertReadable(windowId, id)
	})
	handle('providers', (id: string, sessionId?: string) =>
		operator.rereadCurrent(sessionId, () => operator.providers(id, sessionId)),
	)
	handle('models', (id: string, provider: string, sessionId?: string) =>
		operator.rereadCurrent(sessionId, () => operator.models(id, provider, sessionId)),
	)
	handle('modelSettings', (id: string, provider: string, model: string, sessionId?: string) =>
		operator.rereadCurrent(sessionId, () => operator.modelSettings(id, provider, model, sessionId)),
	)
	handle('plugins', (id: string, sessionId?: string) =>
		operator.rereadCurrent(sessionId, () => operator.plugins(id, sessionId)),
	)
	handle('setPluginEnabled', (id: string, name: string, enabled: boolean) =>
		operator.setPluginEnabled(id, name, enabled),
	)
	handle('selectProvider', async (id: string, provider: string, model?: string) => {
		try {
			await operator.selectProvider(id, provider, model)
		} catch (error) {
			// A newer choice replaced this one; that choice is the one in force.
			if (!(error instanceof SupersededConversationSettingsError)) throw error
		}
	})
	handle('selectAuto', async (id: string) => {
		try {
			await operator.selectAuto(id)
		} catch (error) {
			// A newer choice replaced this one; that choice is the one in force.
			if (!(error instanceof SupersededConversationSettingsError)) throw error
		}
	})
	const choosingFiles = new Set<string>()
	handleWindow('pickAttachments', async ({ id: windowId, window }, owner: string) => {
		operator.attachments(owner)
		if (choosingFiles.has(windowId))
			throw new ExpectedHostAnswer('Finish choosing files before adding more.')
		choosingFiles.add(windowId)
		try {
			const picked = await dialog.showOpenDialog(window, {
				title: `Attach files (${ATTACHMENT_PICKER_HINT})`,
				message: ATTACHMENT_PICKER_HINT,
				properties: ['openFile', 'multiSelections'],
				filters: [
					{
						name: 'Images and text',
						extensions: [
							'png',
							'jpg',
							'jpeg',
							'webp',
							'gif',
							'txt',
							'md',
							'json',
							'yaml',
							'yml',
							'toml',
							'csv',
							'ts',
							'tsx',
							'js',
							'jsx',
							'py',
							'rs',
							'css',
							'html',
							'log',
						],
					},
					{ name: 'All files', extensions: ['*'] },
				],
			})
			if (!owner.startsWith('project:')) workspace.assertOwner(windowId, owner)
			const projectOwner = projectDraftOwner(owner)
			if (projectOwner?.workspace)
				workspace.assertProjectDraft(windowId, projectOwner.workspace.groupId, true)
			return picked.canceled ? [] : await operator.readChosenFiles(owner, picked.filePaths)
		} finally {
			choosingFiles.delete(windowId)
		}
	})
	handle('addAttachments', (owner: string, files: AttachmentInput[]) =>
		operator.addAttachments(owner, files),
	)
	handle('attachments', (owner: string) => operator.attachments(owner))
	handle('removeAttachment', (owner: string, id: string) => operator.removeAttachment(owner, id))
	handle('moveAttachments', (owner: string, target: string) =>
		operator.moveAttachments(owner, target),
	)
	handle('send', (id: string, prompt: string, options?: DesktopSendOptions) =>
		operator.send(id, prompt, options),
	)
	handle('sendCurrent', (id: string, prompt: string, options?: DesktopSendOptions) =>
		operator.sendCurrent(id, prompt, options),
	)
	handle(
		'retryTurn',
		(
			id: string,
			turnId: string,
			checkpointId: string,
			options?: Omit<DesktopSendOptions, 'attachmentIds'>,
		) => operator.retryTurn(id, turnId, checkpointId, options),
	)
	handle('retryLastTurn', (id: string) => operator.retryLastTurn(id))
	handle('stopHandoff', (id: string) => operator.stopHandoff(id))
	handle('continueWithoutReply', (id: string) => operator.continueWithoutReply(id))
	handle('reopenLastMessage', (id: string) => operator.reopenLastMessage(id))
	handle('undoStatus', (id: string, turnIds?: string[]) =>
		operator.rereadCurrent(id, () => operator.undoStatus(id, turnIds)),
	)
	handle('readToolImage', (id: string, call: string, index: number) =>
		operator.readToolImage(id, call, index),
	)
	handle('toolOutputSupported', (id: string) => operator.toolOutputSupported(id))
	handle('toolOutput', (id: string, turn: string, call: string, offset?: number) =>
		operator.toolOutput(id, turn, call, offset),
	)
	handle('turnRestoreSupport', (id: string) => operator.turnRestoreSupport(id))
	handle('rewindCode', (id: string, before: Parameters<typeof operator.rewindCode>[1]) =>
		operator.rewindCode(id, before),
	)
	handle(
		'undoPreview',
		(id: string, turnId: string, options?: { alsoUndoLater?: boolean; redo?: boolean }) =>
			operator.undoPreview(id, turnId, options),
	)
	handle(
		'undoTurn',
		(id: string, turnId: string, planToken: string, options?: DesktopUndoOptions) =>
			operator.undoTurn(id, turnId, planToken, options),
	)
	handle('draft', (id: string) => operator.draft(id))
	// Not in `readOwners`: a tab this window no longer has is answered `gone`, not refused.
	handleWindow('unsentOfTab', ({ id: windowId }, tabId: unknown) =>
		unsentOfTab(tabId, {
			holds: (id) => {
				try {
					workspace.assertReadable(windowId, id)
					return true
				} catch {
					return false
				}
			},
			draft: async (id) => operator.draft(id),
			attachments: async (id) => operator.attachments(id),
		}),
	)
	handle('saveDraft', (id: string, draft: string) => operator.saveDraft(id, draft))
	handle('modelMemory', () => operator.modelMemory.get())
	handle('setModelMemory', (kind, model, enabled) => operator.modelMemory.set(kind, model, enabled))
	handle('draftSettings', (owner: string) => operator.readDraftSettings(owner))
	handle('saveDraftSettings', (owner: string, value: DraftSettings) =>
		operator.saveDraftSettings(owner, value),
	)
	handle('cancel', (id: string) => operator.cancel(id))
	handle('takeQueued', (id: string, itemId?: string) => operator.takeQueued(id, itemId))
	handle('updateQueued', (id: string, itemId: string, prompt: string) =>
		operator.updateQueued(id, itemId, prompt),
	)
	handle('sendNow', (id: string, itemId?: string) => operator.sendNow(id, itemId))
	handle('removeQueued', (id: string, itemId: string) => operator.removeQueued(id, itemId))
	handle('respondPermission', (id: string, request: string, response: PermissionResponse) =>
		operator.respondPermission(id, request, response),
	)
	handle('answerQuestion', (id: string, request: string, response: unknown) =>
		operator.answerQuestion(id, request, response),
	)
	handle('revokeComputerApp', (id: string, app: string) => operator.revokeComputerApp(id, app))
	handle('jobs', (id: string) => operator.jobs(id))
	handle('backgroundWorkStatuses', () => operator.backgroundWorkStatuses())
	handle('refreshTasks', (id: string) => operator.refreshTasks(id))
	handle('listAgents', (id: string) => operator.listAgents(id))
	handle('agentSupport', (id: string) => operator.agentSupport(id))
	handle('readAgent', (id: string, child: string, cursor?: number) =>
		operator.readAgent(id, child, cursor),
	)
	handle('stopAgent', (id: string, child: string) => operator.stopAgent(id, child))
	handle('readJob', (id: string, job: string) => operator.readJob(id, job))
	handle('contextUsage', (id: string, detail?: 'summary' | 'full') =>
		operator.contextUsage(id, detail),
	)
	handle('stopJob', (id: string, job: string) => operator.stopJob(id, job))
}
// The development and unpacked app have no embedded executable icon; an installed build does, and
// ships no build/ folder, so this is then undefined and the executable's own icon is used.
const windowIconPath = join(
	here,
	'../../build',
	process.platform === 'win32' ? 'icon.ico' : 'icon.png',
)
const windowIcon = existsSync(windowIconPath) ? windowIconPath : undefined
async function createWindow(
	windowId: string = randomUUID(),
	savedBounds?: WorkspaceWindowBounds,
): Promise<void> {
	const bounds = clampWorkspaceBounds(
		savedBounds,
		screen.getAllDisplays().map((display) => display.workArea),
	)
	workspace.addWindow(windowId, bounds)
	const window = new BrowserWindow({
		title: appTitle,
		...(windowIcon ? { icon: windowIcon } : {}),
		...bounds,
		minWidth: 560,
		minHeight: 460,
		backgroundColor: WINDOW_CAPTION_FILL.dark,
		show: false,
		...windowChromeOptions(process.platform),
		webPreferences: {
			preload: join(here, '../preload.cjs'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			webSecurity: true,
		},
	})
	windows.register(windowId, window)
	// The page names itself `Namzu`; a test profile keeps the title that says which profile it is.
	if (testProfile !== undefined)
		window.on('page-title-updated', (event) => {
			event.preventDefault()
			window.setTitle(appTitle)
		})
	applyWindowMode(window, readWindowMode(viewState, windowId))
	const paneHost = new BrowserPaneHost({
		window,
		createView: (partition) =>
			new WebContentsView({
				webPreferences: {
					partition,
					nodeIntegration: false,
					contextIsolation: true,
					sandbox: true,
					webSecurity: true,
					allowRunningInsecureContent: false,
					safeDialogs: true,
				},
			}),
		sessionOf: (partition) => session.fromPartition(partition),
		workFolder: (sessionId) => operator.browserWorkFolder(sessionId),
		caseless: process.platform === 'win32',
		cookieScope: () => settingsStore.get().browserCookies,
		tabState: viewState,
		send: (state) => {
			if (!window.isDestroyed()) window.webContents.send('namzu:browser-event', state)
		},
	})
	browserPanes.set(windowId, paneHost)
	paneWindows.set(windowId, window)
	agentPaneRelay.addHost(paneHost)
	// The header's menu button stands in for the menu bar; keep the native accelerators without
	// adding the operating system's menu row on Windows and Linux.
	if (process.platform !== 'darwin') window.setMenuBarVisibility(false)
	window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
	const recovery = new WindowRecovery({
		timers: {
			now: () => Date.now(),
			after: (ms, run) => {
				const timer = setTimeout(run, ms)
				return () => clearTimeout(timer)
			},
		},
		reload: () => {
			if (window.isDestroyed()) return
			if (!window.isVisible() && !window.isMinimized()) window.show()
			void window.loadURL(page).catch(() => {
				// A failed load reaches did-fail-load, which shows the card; nothing more to do here.
			})
		},
		safeRestart: () => {
			if (window.webContents.getURL().startsWith('data:text/html')) restartWithoutExtensions()
		},
		showCard: (cause) => {
			if (window.isDestroyed()) return
			const html = recoveryCardPage(cause, {
				platform: process.platform,
				appearance: heardAppearance,
			})
			void window.loadURL(recoveryCardUrl(html)).catch((error) => {
				diagnostics.record('renderer_load_failed', { error })
			})
			// A window that failed before its first paint would otherwise never appear.
			if (!window.isVisible() && !window.isMinimized()) window.show()
		},
		hangExpired: () => diagnostics.record('renderer_process_gone', { reason: 'renderer-hung' }),
		endProcess: () => window.webContents.forcefullyCrashRenderer(),
		closed: () => window.isDestroyed() || window.webContents.isDestroyed(),
	})
	window.webContents.on('will-navigate', (event, url) => {
		// Recovery links are consumed here and only act while the card is showing.
		if (recovery.navigation(url)) {
			event.preventDefault()
			return
		}
		if (url !== page) event.preventDefault()
	})
	window.webContents.on('will-redirect', (event, url) => {
		if (url !== page) event.preventDefault()
	})
	window.webContents.on('will-attach-webview', (event) => event.preventDefault())
	const abortTransfers = () => {
		localSpeechRouting.cancelWindow(windowId)
		voiceInput.stopWindow(windowId)
		workspace.abortTransfers(windowId)
		discardAbortedWindows()
	}
	window.on('unresponsive', () => {
		abortTransfers()
		recovery.unresponsive()
	})
	window.on('responsive', () => recovery.responsive())
	window.webContents.on('render-process-gone', (_event, details) => {
		diagnostics.record('renderer_process_gone', {
			reason: 'process-ended',
			exitCode: details.exitCode,
		})
		abortTransfers()
		// What the page last wrote is on disk before anything reloads it.
		viewState.flush()
		terminals.releaseWindow(windowId)
		recovery.processGone(details.reason, details.exitCode)
	})
	window.webContents.on('did-fail-load', (_event, errorCode, _description, _url, isMainFrame) => {
		if (isMainFrame) {
			diagnostics.record('renderer_load_failed', { exitCode: errorCode })
			abortTransfers()
			recovery.loadFailed(errorCode)
		}
	})
	window.webContents.on('preload-error', (_event, _path, error) => {
		diagnostics.record('renderer_failed', { error })
		abortTransfers()
	})
	window.webContents.on('console-message', (details) =>
		observeRendererConsole(diagnostics, details),
	)
	window.webContents.on('did-start-loading', () => window.webContents.setIgnoreMenuShortcuts(false))
	window.webContents.on('did-start-navigation', (details) => {
		// A new document cannot acknowledge the old document's queued audio.
		if (details.isMainFrame && !details.isSameDocument) {
			localSpeechRouting.cancelWindow(windowId)
			voiceInput.stopWindow(windowId)
			// The old document's views are gone; the new one attaches afresh and may take the keyboard.
			terminals.releaseWindow(windowId)
			browserPanes.get(windowId)?.hide()
		}
	})
	window.once('ready-to-show', () => {
		window.show()
		recordOnce('window_shown')
	})
	// Showing, hiding and minimising change which conversations a person can see.
	window.on('show', reconcileViewed)
	window.on('hide', reconcileViewed)
	window.on('minimize', reconcileViewed)
	window.on('restore', reconcileViewed)
	// A focused window is the person looking; losing focus with something waiting signals again.
	window.on('focus', () => {
		windowFocusOrder.set(windowId, ++windowFocusSequence)
		projectWatches.get(windowId)?.focused()
		attention.refresh()
		notices.focused()
		bringBack.focused()
	})
	// Moving between two windows blurs one before the other focuses: look again once it has settled.
	window.on('blur', () => attention.windowBlurred())
	window.on('show', () => attention.refresh())
	window.on('restore', () => attention.refresh())
	const saveBounds = () => {
		if (!window.isDestroyed() && !window.isMinimized() && !window.isMaximized())
			workspace.setBounds(windowId, window.getBounds())
	}
	window.on('resized', saveBounds)
	window.on('moved', saveBounds)
	// Whether the window was maximized or full screen comes back with it.
	const saveMode = () => writeWindowMode(viewState, windowId, captureWindowMode(window))
	window.on('maximize', saveMode)
	window.on('unmaximize', saveMode)
	window.on('enter-full-screen', saveMode)
	window.on('leave-full-screen', saveMode)
	window.on('close', (event) => {
		if (stopped || quitting || allowNativeClose.delete(windowId)) return
		event.preventDefault()
		// The last window ends the app on Windows and Linux unless the tray keeps it running; ask first
		// when work would be cut off.
		if (!staysRunningWithoutWindows() && windows.entries().length <= 1) {
			const confirmation = confirmStoppingWork()
			if (confirmation) {
				void confirmation.then((quit) => {
					if (quit && !window.isDestroyed()) window.close()
				})
				return
			}
		}
		saveBounds()
		viewState.flush()
		// A window showing the recovery card, or whose process is gone, has no page to acknowledge
		// the close, so waiting for one would leave it open for half a minute.
		if (recovery.cardShowing || window.webContents.isCrashed()) {
			workspace.abortTransfers(windowId)
			finishWindowClose(windowId, window)
			return
		}
		if (workspace.pendingNativeWindows().includes(windowId)) {
			workspace.abortTransfers(windowId)
			discardAbortedWindows()
			return
		}
		workspace.beginClose(windowId)
		discardAbortedWindows()
		if (closeTimers.has(windowId)) return
		const timer = setTimeout(() => {
			closeTimers.delete(windowId)
			workspace.cancelClose(windowId)
			diagnostics.record('ipc_failed', {
				operation: 'workspaceCloseReady',
				error: new Error('Workspace close was not acknowledged.'),
			})
		}, 30_000)
		timer.unref()
		closeTimers.set(windowId, timer)
	})
	if (process.platform === 'win32') window.on('session-end', flushForSessionEnd)
	window.on('closed', () => {
		windowFocusOrder.delete(windowId)
		projectWatches.get(windowId)?.close()
		projectWatches.delete(windowId)
		recovery.dispose()
		localSpeechRouting.cancelWindow(windowId)
		voiceInput.stopWindow(windowId)
		terminals.releaseWindow(windowId)
		const closing = browserPanes.get(windowId)
		closing?.dispose()
		if (closing) agentPaneRelay.removeHost(closing)
		browserPanes.delete(windowId)
		paneWindows.delete(windowId)
		releaseAwake((_sessionId, hold) => hold.windowId === windowId)
		windows.remove(windowId)
		const timer = closeTimers.get(windowId)
		if (timer) clearTimeout(timer)
		closeTimers.delete(windowId)
	})
	try {
		await window.loadURL(page)
	} catch {
		// The recovery card handles load failures. The closed event handles destroyed windows.
	}
}
app.on('activate', showMainWindow)
app.on('window-all-closed', () => {
	if (!staysRunningWithoutWindows()) app.quit()
})
const updateFeed = updateFeedFromEnv(process.env, { packaged: app.isPackaged })
function bakedUpdateConfig(): string | undefined {
	try {
		return readFileSync(join(process.resourcesPath, 'app-update.yml'), 'utf8')
	} catch {
		return undefined
	}
}
const appCanUpdate =
	updateFeed !== undefined || (app.isPackaged && bakedFeedDeclared(bakedUpdateConfig()))
const updates = new UpdateController({
	// Required lazily: a development install carries no updater package, and only an enabled updater needs it.
	updater: () =>
		(createRequire(import.meta.url)('electron-updater') as { autoUpdater: AutoUpdaterLike })
			.autoUpdater,
	// Nothing is checked unless a feed was named (environment) or the build itself declares one.
	enabled: appCanUpdate,
	feed: updateFeed,
	autoDownload: () => settingsStore.get().autoDownloadUpdates && !downloadsPaused(),
	currentVersion: app.getVersion(),
	// electron-updater leaves each installed update's installer (about 500 MB) in its cache.
	onUpToDate: () => {
		if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) return
		const removed = clearInstalledPending(
			join(process.env.LOCALAPPDATA, 'namzu-updater'),
			app.getVersion(),
		)
		if (removed > 0) diagnostics.record('update_cache_cleared', { count: removed })
	},
	mainBlockers: () => {
		// A closed window can no longer be busy.
		updates.retainWindows(windows.entries().map(([id]) => id))
		return operator.updateBlockers()
	},
	shutdown,
	relaunch: () => {
		app.relaunch(safeStart ? { args: normalLaunchArgs } : undefined)
		app.exit(0)
	},
	broadcast: (state) => {
		for (const [, window] of windows.entries())
			if (!window.isDestroyed()) window.webContents.send('namzu:update-state', state)
	},
	record: (_event, details) =>
		diagnostics.record('update_failed', {
			severity: 'warn',
			// Which half failed: finding or fetching the update, or handing over to the installer.
			operation:
				details?.stage === 'shutdown' || details?.stage === 'install'
					? 'installUpdate'
					: 'checkForUpdate',
			error: details?.error,
		}),
})
/** The project an update's terminal tab starts in: the one asked for if it can run one, else any that can. */
function updateTerminalProject(preferred: string | undefined): string {
	const usable = operator
		.listProjects()
		.filter((item) => item.status === 'ready' && item.trusted && !item.palId && !item.isChat)
	const chosen = usable.find((item) => item.id === preferred) ?? usable[0]
	if (!chosen)
		throw new ExpectedHostAnswer(
			'Open a trusted folder in Namzu first, or run the command yourself.',
		)
	return chosen.id
}
function sendToWindow(windowId: string | undefined, channel: string, payload: unknown): void {
	const only = windowId ? windows.entries().filter(([id]) => id === windowId) : []
	for (const [, window] of only.length ? only : windows.entries())
		if (!window.isDestroyed()) window.webContents.send(channel, payload)
}
const engineFirstCheck = Number(process.env.NAMZU_ENGINE_FIRST_CHECK_MS)
const engineUpdates = new EngineUpdates({
	platform: process.platform,
	install: {
		platform: process.platform,
		home: app.getPath('home'),
		...(process.env.APPDATA ? { appData: process.env.APPDATA } : {}),
		...(process.env.npm_config_prefix || process.env.NPM_CONFIG_PREFIX
			? { npmPrefix: process.env.npm_config_prefix ?? process.env.NPM_CONFIG_PREFIX }
			: {}),
	},
	find: (name) => findProgram(name),
	realPath: realPathOf,
	shimText: shimTextOf,
	version: versionRunner({
		platform: process.platform,
		...(process.platform === 'win32' ? { commandPrompt: process.env.ComSpec ?? 'cmd.exe' } : {}),
	}),
	registry: registryBase(process.env, { packaged: app.isPackaged }),
	latest: registryLatest({
		base: registryBase(process.env, { packaged: app.isPackaged }),
		fetch: (url, init) => net.fetch(url, init),
	}),
	bundledVersion: () =>
		engineDelivery?.running().commandLine ?? readRuntimeVersions(cliEntry).cliVersion,
	bundledEngineVersion: () =>
		engineDelivery?.running().engine ?? readRuntimeVersions(cliEntry).sdkVersion,
	engineUpdatesItself: () => engineDelivery?.active ?? false,
	appCanUpdate: () => appCanUpdate,
	...(process.platform === 'win32' ? { commandPrompt: process.env.ComSpec ?? 'cmd.exe' } : {}),
	cache: engineUpdateCacheFile(join(app.getPath('userData'), 'engine-updates.json'), (error) =>
		diagnostics.record('ipc_failed', { operation: 'engineUpdates', error }),
	),
	clock: {
		now: () => Date.now(),
		after: (ms, run) => {
			const timer = setTimeout(run, ms)
			timer.unref()
			return () => clearTimeout(timer)
		},
		every: (ms, run) => {
			const timer = setInterval(run, ms)
			timer.unref()
			return () => clearInterval(timer)
		},
	},
	...(Number.isFinite(engineFirstCheck) && engineFirstCheck >= 0 && engineFirstCheck <= 30_000
		? { firstCheckDelayMs: engineFirstCheck }
		: {}),
	blocker: (id) => {
		if (id === 'namzu-cli') return undefined
		const label = id === 'codex-cli' ? 'Codex CLI' : 'Claude Code'
		if (operator.engineBusy(id))
			return `A ${label} reply is still running. Wait for it to finish, then update.`
		if (
			terminals
				.list()
				.some((tab) => tab.kind === 'engine' && tab.engine === id && tab.status === 'running')
		)
			return `Close the ${label} tab first.`
		return undefined
	},
	stopServers: async (id) => {
		if (id !== 'namzu-cli') await operator.releaseEngine(id)
	},
	open: async (context, launch) => {
		const result = await terminals.openCommand({
			projectId: updateTerminalProject(context.projectId),
			launch: { command: launch.command, args: launch.args, title: launch.title },
			cols: 100,
			rows: 30,
		})
		if (context.windowId) {
			try {
				workspace.open(context.windowId, result.terminal.id, context.groupId)
			} catch (error) {
				await terminals.close(result.terminal.id)
				throw error
			}
		}
		return { tabId: result.terminal.id }
	},
	updated: (id) => {
		if (id !== 'namzu-cli') operator.engineUpdated(id)
	},
	finished: (tabId) => {
		void (async () => {
			const placed = locateWorkspaceTab(workspace.snapshot(), tabId)
			await terminals.close(tabId)
			if (placed) workspace.retireTabs([tabId])
		})().catch((error) =>
			diagnostics.record('ipc_failed', { operation: 'closeFinishedUpdate', error }),
		)
	},
	broadcast: (state) => sendToWindow(undefined, 'namzu:engine-updates', state),
	notice: (windowId, notice) => sendToWindow(windowId, 'namzu:engine-update-notice', notice),
	record: (_event, details) =>
		diagnostics.record('ipc_failed', {
			severity: 'warn',
			operation: 'engineUpdates',
			error: details?.error,
		}),
})
let quitting = false
let stopped = false
const replyGuard = new RunningReplyGuard(dialog)
function confirmStoppingWork() {
	const { replies, backgroundJobs } = operator.shutdownActivity()
	return replyGuard.confirm({ replies, jobs: backgroundJobs })
}
const recordingGuard = new RecordingQuitGuard(dialog, () => recording.holdsRecording)
const flushForSessionEnd = createSessionEndFlush({
	flushSidebar: () => sidebarSnapshot.flush(true),
	flushViewState: () => viewState.flush(true),
	saveWindowBounds: () => {
		const pending = workspace.pendingNativeWindows()
		for (const [id, window] of windows.entries()) {
			if (!window.isDestroyed() && !pending.includes(id))
				workspace.setBounds(id, window.getNormalBounds())
		}
	},
	markCleanShutdown: () => viewState.markCleanShutdown(true),
	onError: (error) => diagnostics.record('shutdown_failed', { error }),
})
let shutdownRun: Promise<void> | undefined
/** Our graceful stop, shared by every way out: a normal quit and an app update. */
function shutdown(): Promise<void> {
	if (stopped) return Promise.resolve()
	recordOnce('quit_requested')
	if (shutdownRun) return shutdownRun
	quitting = true
	sleepGuard.close()
	meteredWatch.close()
	trayController.dispose()
	closeQuickEntry()
	shortcuts.dispose()
	working.pill?.close()
	sidebarSnapshot.flush()
	viewState.flush()
	// A check that runs is stopped and the engine log reaches its file; a stuck one is not waited for.
	const engineStop = engineDelivery
		? Promise.race([
				engineDelivery.stopAndFlush(),
				new Promise<void>((resolve) => setTimeout(resolve, 3000).unref()),
			]).catch(() => undefined)
		: Promise.resolve()
	// The terminals' last screens are read from their hosts, so they go before the hosts do.
	shutdownRun = runShutdown({
		stopListening: () => voiceInput.stopAll('quit'),
		shutdownTerminals: () => terminals.shutdown(),
		closeRuntimes: async () => {
			await operator.close()
			await engineStop
		},
		disposeSpeech: () => localSpeech.dispose(),
		disposeListening: () => localListening.dispose(),
		stopComputer: () => palComputerIdle.stopForQuit(),
		closeStreams: () => streamProxy.shutdown(),
		record: (error) => diagnostics.record('shutdown_failed', { error }),
		after: (ms, run) => {
			const timer = setTimeout(run, ms)
			return () => clearTimeout(timer)
		},
	})
		.then(() => {
			stopped = true
			// Last: the file now says this run ended by a quit, not by a crash.
			viewState.markCleanShutdown()
		})
		.catch((error: unknown) => {
			quitting = false
			throw error
		})
		.finally(() => {
			shutdownRun = undefined
		})
	return shutdownRun
}
function restartWithoutExtensions(): void {
	if (quitting || stopped) return
	void shutdown()
		.then(() => {
			app.relaunch({ args: [...normalLaunchArgs, SAFE_START_FLAG] })
			recording.dispose()
			app.exit(0)
		})
		.catch((error: unknown) => {
			diagnostics.record('shutdown_failed', { error })
			dialog.showErrorBox('Namzu couldn’t restart', nativeFailureBody(error, 'stop'))
		})
}
app.on('before-quit', (event) => {
	if (stopped) return
	event.preventDefault()
	const confirmation = confirmStoppingWork()
	if (confirmation) {
		void confirmation.then((quit) => {
			if (quit) app.quit()
		})
		return
	}
	if (!recordingGuard.approved && recording.holdsRecording) {
		void recordingGuard.confirm().then((quit) => {
			if (quit) app.quit()
		})
		return
	}
	if (shutdownRun) return
	void shutdown()
		.then(() => {
			recording.dispose()
			app.quit()
		})
		.catch((error: unknown) => {
			diagnostics.record('shutdown_failed', { error })
			dialog.showErrorBox('Namzu couldn’t close cleanly', nativeFailureBody(error, 'stop'))
		})
})
// Keep module loading independent of Electron's ready event.
void app
	.whenReady()
	.then(async () => {
		setFileSortLocale(app.getLocale())
		const streamPort = await streamProxy.start()
		page = withStreamRendererPort(page, streamPort)
		streamProxy.allowRenderer(page)
		// Changes the answer for the microphone only; every other permission stays granted as before.
		installMediaPermissions(session.defaultSession, {
			isOwnWindow: (webContents) =>
				windows
					.entries()
					.some(([, window]) => !window.isDestroyed() && window.webContents === webContents),
			page: () => page,
			accepted: () => settingsStore.get().voiceInputAccepted,
		})
		// What the system says wins over what was saved: a startup entry removed in the system's own
		// list is not turned back on, and the saved wish follows it.
		if (canStartAtLogin) {
			const actual = readLoginItem(loginItemApi)
			if (actual !== settingsStore.get().runOnStartup) settingsStore.set({ runOnStartup: actual })
		}
		void trayController.sync(settingsStore.get().systemTray, trayName(process.platform))
		sleepGuard.start()
		meteredWatch.start()
		syncShortcuts()
		if (process.platform === 'linux' || process.platform === 'darwin')
			powerMonitor.on('shutdown', flushForSessionEnd)
		// Listening never survives the computer going to sleep or being locked.
		powerMonitor.on('suspend', () => void voiceInput.stopAll('sleep'))
		powerMonitor.on('lock-screen', () => void voiceInput.stopAll('sleep'))
		// A recording stops on lock or sleep and can be taken up again within the hour.
		powerMonitor.on('suspend', () => recording.away('sleep'))
		powerMonitor.on('lock-screen', () => recording.away('lock'))
		screen.on('display-removed', (_event, display) =>
			recording.controller.displayLost(String(display.id)),
		)
		installStreamRendererPolicy({
			protocol: session.defaultSession.protocol,
			fetch: (request, options) => net.fetch(request, options),
			productionPage: pathToFileURL(join(here, '../renderer/index.html')).href,
			port: streamPort,
		})
		const sendToFocusedWindow = (event: DesktopEvent) => {
			const target =
				BrowserWindow.getFocusedWindow() ??
				windows
					.entries()
					.map(([, window]) => window)
					.find((window) => !window.isDestroyed())
			if (!target || target.isDestroyed()) return
			if (target.isMinimized()) target.restore()
			target.show()
			target.focus()
			try {
				target.webContents.send('namzu:event', event)
			} catch (error) {
				diagnostics.record('renderer_failed', { error })
			}
		}
		const openSettingsFromMenu = () => sendToFocusedWindow({ kind: 'open-settings' })
		refreshCommandMenu = () => {
			const shortcuts = settingsStore.get().commandShortcuts
			const tabItems = tabMenuItems(
				process.platform,
				(command) => sendToFocusedWindow({ kind: 'tab-command', command }),
				shortcuts,
			)
			const settingsItem = {
				...commandMenuKeys(process.platform, 'open-settings', 'Settings…', shortcuts),
				click: openSettingsFromMenu,
			}
			Menu.setApplicationMenu(
				Menu.buildFromTemplate([
					...(process.platform === 'darwin'
						? [
								{
									label: app.name,
									submenu: [
										{ role: 'about' as const },
										{ type: 'separator' as const },
										settingsItem,
										{ type: 'separator' as const },
										{ role: 'services' as const },
										{ type: 'separator' as const },
										{ role: 'hide' as const },
										{ role: 'hideOthers' as const },
										{ role: 'unhide' as const },
										{ type: 'separator' as const },
										{ role: 'quit' as const },
									],
								},
							]
						: []),
					{
						label: 'File',
						submenu:
							process.platform === 'darwin'
								? tabItems
								: [...tabItems, { type: 'separator' as const }, settingsItem],
					},
					{ id: 'edit', role: 'editMenu' },
					{
						id: 'view',
						label: 'View',
						// Namzu is an app, not a browser: no Reload / Force Reload, and the
						// developer tools only in a development build.
						submenu: [
							{ role: 'resetZoom' as const },
							{ role: 'zoomIn' as const },
							{ role: 'zoomOut' as const },
							{ type: 'separator' as const },
							showTabsMenuItem(settingsStore.get().showConversationTabs, (show) => {
								try {
									settingsStore.set({ showConversationTabs: show })
								} catch (error) {
									diagnostics.record('ipc_failed', { operation: 'setSettings', error })
									const item = Menu.getApplicationMenu()?.getMenuItemById(SHOW_TABS_MENU_ID)
									if (item) item.checked = settingsStore.get().showConversationTabs
								}
							}),
							{ type: 'separator' as const },
							{ role: 'togglefullscreen' as const },
							...(app.isPackaged
								? []
								: [{ type: 'separator' as const }, { role: 'toggleDevTools' as const }]),
						],
					},
					{ id: 'window', role: 'windowMenu' },
					{
						label: 'Help',
						submenu: [
							{
								...commandMenuKeys(
									process.platform,
									'open-support-logs',
									'Open support logs',
									shortcuts,
								),
								click: () => {
									void observeDesktopIpc(
										diagnostics,
										'openLogs',
										async () => {
											const error = await shell.openPath(diagnostics.directory)
											if (error) throw new Error('Diagnostic storage is unavailable.')
										},
										0,
									).catch(() =>
										dialog.showErrorBox(
											'Couldn’t open the support folder',
											'Try again. If it keeps failing, restart Namzu.',
										),
									)
								},
							},
						],
					},
				]),
			)
		}
		refreshCommandMenu()
		register()
		palComputerIdle.start()
		updates.start()
		engineUpdates.start()
		engineDelivery?.start()
		void operator.startSchedulerHost().catch((error: unknown) => {
			diagnostics.record('ipc_failed', { operation: 'startSchedulerHost', error })
		})
		const layoutTabs = (): string[] =>
			workspace
				.snapshot()
				.windows.flatMap((item) => workspaceGroups(item.root).flatMap((group) => group.tabs))
		// Terminal tabs come back as ended sessions; a layout tab with nothing behind it goes.
		const orphanTerminals = terminals.restore(
			terminalStore.load(),
			new Set(layoutTabs().filter(isTerminalTabId)),
		)
		if (orphanTerminals.length > 0) {
			try {
				workspace.retireTabs(orphanTerminals)
			} catch (error) {
				diagnostics.record('project_restore_failed', { error })
			}
		}
		const saved = workspace.snapshot().windows
		const tabs = layoutTabs()
		for (const layout of saved) launchWindows.add(layout.id)
		const storedPaths = readStoredFile({
			file: join(app.getPath('userData'), 'projects.json'),
			parse: (text) => parseJsonShape(text, 'array'),
			onDamaged: (movedAside) => noteDamagedFile('projects', movedAside),
			onUnreadable: (error) => diagnostics.record('project_restore_failed', { error }),
		})
		const priorPaths = Array.isArray(storedPaths)
			? storedPaths.slice(0, 20).filter((path): path is string => typeof path === 'string')
			: []
		const restorePaths = [
			...new Set([
				...operator.restoredProjectPaths(
					[
						...tabs,
						...saved.flatMap((item) => item.closedTabs?.map((tab) => tab.conversationId) ?? []),
					],
					terminals.list().map((tab) => tab.projectId),
				),
				...priorPaths,
			]),
		]
		// Told before any window can ask, so no first read sees "no projects" for a folder that
		// is only waiting its turn.
		operator.expectProjects(restorePaths)
		// The list keeps projects.json's order; the restore below may take them in another.
		operator.setProjectOrder([...priorPaths, ...restorePaths])
		// The saved projects start their runtimes while the windows load their page, not after.
		const restored = restoreProjects({
			paths: restorePaths,
			stopped: () => quitting,
			open: async (path) => {
				await operator.openProject(path)
				recordOnce('engine_ready')
			},
			settle: (path) => operator.settleExpectedProject(path),
			failed: (error) => diagnostics.record('project_restore_failed', { error }),
		})
		canOpenMainWindow = true
		// Every window is made first and they load side by side; each is shown as soon as it paints.
		if (saved.length)
			await Promise.all(saved.map((layout) => createWindow(layout.id, layout.bounds)))
		else await createWindow()
		if (process.argv.includes(CONTINUE_SETUP_FLAG)) void palComputerSetup.continueAfterRestart()
		void restored
	})
	.catch((error: unknown) => {
		diagnostics.record('startup_failed', { error })
		dialog.showErrorBox('Namzu couldn’t start', nativeFailureBody(error, 'start'))
		app.quit()
	})
