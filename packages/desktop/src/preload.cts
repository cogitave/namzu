import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { BrowserPaneState } from './shared/browser-pane.js'
import type { EngineDeliveryView } from './shared/engine-delivery-protocol.js'
import type { EngineUpdateNotice, EngineUpdatesState } from './shared/engine-update-protocol.js'
import type { LocalListeningEvent } from './shared/local-listening-protocol.js'
import type { LocalSpeechEvent } from './shared/local-speech-protocol.js'
import type { PalComputerSetupState } from './shared/pal-computer-setup.js'
import type { DesktopApi, DesktopBoot, DesktopEvent } from './shared/protocol.js'
import type { RecordingNotice } from './shared/recording-protocol.js'
import type { TerminalEvent } from './shared/terminal-view.js'
import type { UpdateState } from './shared/update-protocol.js'
import type { VoiceInputEvent } from './shared/voice-input-protocol.js'
/** Electron prefixes a rejected invoke with its own words; only the cause is for the person. */
const clean = (error: unknown): Error => {
	const raw = error instanceof Error ? error.message : String(error)
	return new Error(raw.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, ''))
}
/**
 * The sandboxed preload cannot load a local module, so the envelope check is written here; the
 * shape is the one `src/shared/expected-host-answer.ts` defines, and a test holds the two together.
 */
const expectedMessage = (value: unknown): string | undefined => {
	if (typeof value !== 'object' || value === null) return undefined
	const record = value as Record<string, unknown>
	return record.__namzuExpectedHostAnswer === true && typeof record.message === 'string'
		? record.message
		: undefined
}
const invoke = (name: string, ...args: unknown[]) =>
	ipcRenderer.invoke(`namzu:${name}`, ...args).then(
		(value) => {
			// An expected condition arrives as an answer; the renderer gets the same Error as for a rejection.
			const expected = expectedMessage(value)
			if (expected !== undefined) throw new Error(expected)
			return value
		},
		(error: unknown) => {
			throw clean(error)
		},
	)
/** One synchronous read so the first render knows the saved layout; any failure falls back to the async path. */
function readBoot(): DesktopBoot | undefined {
	// The recovery card is an inline page with no app behind it; main would refuse the read.
	if (location.protocol === 'data:') return undefined
	try {
		const value = ipcRenderer.sendSync('namzu:boot') as DesktopBoot | null
		return value && typeof value === 'object' && value.workspace && Array.isArray(value.projects)
			? value
			: undefined
	} catch {
		return undefined
	}
}
/** One synchronous read of the saved interface state, so the first paint is already restored. */
function readViewState(): Record<string, string> | undefined {
	if (location.protocol === 'data:') return undefined
	try {
		const value = ipcRenderer.sendSync('namzu:viewState') as Record<string, string> | null
		return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
	} catch {
		return undefined
	}
}
const api: DesktopApi = {
	boot: readBoot(),
	viewState: {
		snapshot: readViewState(),
		importLegacy: (entries) => {
			try {
				const value = ipcRenderer.sendSync('namzu:viewStateImport', entries) as {
					snapshot: Record<string, string>
					deletable: string[]
				} | null
				return value && typeof value === 'object' ? value : null
			} catch {
				return null
			}
		},
		set: (key, value) => ipcRenderer.send('namzu:viewStateSet', key, value),
		remove: (key) => ipcRenderer.send('namzu:viewStateRemove', key),
		onChange: (listener) => {
			const handler = (_event: unknown, data: { key: string; value: string | null }) =>
				listener(data)
			ipcRenderer.on('namzu:viewStateChanged', handler)
			return () => ipcRenderer.removeListener('namzu:viewStateChanged', handler)
		},
	},
	openExternal: (url) => invoke('openExternal', url),
	copyText: (text) => invoke('copyText', text),
	pasteTerminal: () => invoke('pasteTerminal'),
	linkPreview: (url) => invoke('linkPreview', url),
	linkPreviewImage: (url, kind) => invoke('linkPreviewImage', url, kind),
	localSpeechState: () => invoke('localSpeechState'),
	localSpeechConfigure: (settings) => invoke('localSpeechConfigure', settings),
	localSpeechInstall: () => invoke('localSpeechInstall'),
	localSpeechUninstall: () => invoke('localSpeechUninstall'),
	localSpeechSpeak: (input) => invoke('localSpeechSpeak', input),
	localSpeechCancel: (requestId) => invoke('localSpeechCancel', requestId),
	localSpeechAcknowledge: (requestId, sequence) =>
		invoke('localSpeechAcknowledge', requestId, sequence),
	onLocalSpeechEvent: (listener) => {
		const handler = (_event: unknown, data: LocalSpeechEvent) => listener(data)
		ipcRenderer.on('namzu:local-speech-event', handler)
		return () => ipcRenderer.removeListener('namzu:local-speech-event', handler)
	},
	localListeningState: () => invoke('localListeningState'),
	localListeningInstall: () => invoke('localListeningInstall'),
	localListeningCancelInstall: () => invoke('localListeningCancelInstall'),
	localListeningUninstall: () => invoke('localListeningUninstall'),
	onLocalListeningEvent: (listener) => {
		const handler = (_event: unknown, data: LocalListeningEvent) => listener(data)
		ipcRenderer.on('namzu:local-listening-event', handler)
		return () => ipcRenderer.removeListener('namzu:local-listening-event', handler)
	},
	voiceInputStart: (sessionId) => invoke('voiceInputStart', sessionId),
	voiceInputAudio: (sessionId, samples) => invoke('voiceInputAudio', sessionId, samples),
	voiceInputStop: () => invoke('voiceInputStop'),
	recordingAvailability: () => invoke('recordingAvailability'),
	recordingStart: (options) => invoke('recordingStart', options),
	recordingReview: () => invoke('recordingReview'),
	recordingEdit: (edit) => invoke('recordingEdit', edit),
	recordingDiscard: () => invoke('recordingDiscard'),
	recordingSend: (ownerId, note) => invoke('recordingSend', ownerId, note),
	recordingAudio: (samples) => invoke('recordingAudio', samples),
	recordingNarrationLost: () => invoke('recordingNarrationLost'),
	onRecordingNotice: (listener) => {
		const handler = (_event: unknown, data: RecordingNotice) => listener(data)
		ipcRenderer.on('namzu:recording-notice', handler)
		return () => ipcRenderer.removeListener('namzu:recording-notice', handler)
	},
	onVoiceInputEvent: (listener) => {
		const handler = (_event: unknown, data: VoiceInputEvent) => listener(data)
		ipcRenderer.on('namzu:voice-input-event', handler)
		return () => ipcRenderer.removeListener('namzu:voice-input-event', handler)
	},
	workspace: () => invoke('workspace'),
	workspaceAction: (action) => invoke('workspaceAction', action),
	workspaceReady: (transferId) => invoke('workspaceReady', transferId),
	workspaceCloseReady: (closeId) => invoke('workspaceCloseReady', closeId),
	settings: () => invoke('settings'),
	setSettings: (patch, token) => invoke('setSettings', patch, token),
	configSettings: (projectId) => invoke('configSettings', projectId),
	setConfigSetting: (change, token) => invoke('setConfigSetting', change, token),
	pickFolder: () => invoke('pickFolder'),
	existingFolders: (paths) => invoke('existingFolders', paths),
	installedSkills: (projectId) => invoke('installedSkills', projectId),
	skillCatalog: (projectId) => invoke('skillCatalog', projectId),
	skillFiles: (name, projectId) => invoke('skillFiles', name, projectId),
	skillFile: (name, path, projectId) => invoke('skillFile', name, path, projectId),
	chooseSkillFiles: () => invoke('chooseSkillFiles'),
	chooseSkillFolder: () => invoke('chooseSkillFolder'),
	// The path of a dropped file is read here, where Electron allows it; main registers it after its own check.
	dropSkillFiles: (files) =>
		invoke(
			'dropSkillFiles',
			Array.from(files)
				.slice(0, 20)
				.map((file) => webUtils.getPathForFile(file))
				.filter((path) => path.length > 0),
		),
	stageSkills: (paths, projectId) => invoke('stageSkills', paths, projectId),
	installSkills: (change, projectId) => invoke('installSkills', change, projectId),
	createSkill: (change, projectId) => invoke('createSkill', change, projectId),
	changeSkill: (change, projectId) => invoke('changeSkill', change, projectId),
	removeSkill: (name, tier, projectId) => invoke('removeSkill', name, tier, projectId),
	choosePluginFile: () => invoke('choosePluginFile'),
	choosePluginFolder: () => invoke('choosePluginFolder'),
	dropPluginFile: (files) =>
		invoke(
			'dropPluginFile',
			Array.from(files)
				.slice(0, 1)
				.map((file) => webUtils.getPathForFile(file))
				.filter((path) => path.length > 0),
		),
	stagePlugin: (path, opId, projectId) => invoke('stagePlugin', path, opId, projectId),
	previewMarketplace: (source, projectId) => invoke('previewMarketplace', source, projectId),
	reviewMarketplace: (source, opId, projectId) =>
		invoke('reviewMarketplace', source, opId, projectId),
	addMarketplace: (change, projectId) => invoke('addMarketplace', change, projectId),
	marketplaces: (projectId) => invoke('marketplaces', projectId),
	removeMarketplace: (change, projectId) => invoke('removeMarketplace', change, projectId),
	updateMarketplaces: (change, projectId) => invoke('updateMarketplaces', change, projectId),
	availablePlugins: (marketplace, projectId) => invoke('availablePlugins', marketplace, projectId),
	planPlugin: (change, projectId) => invoke('planPlugin', change, projectId),
	installPlugin: (change, projectId) => invoke('installPlugin', change, projectId),
	enablePlugin: (change, projectId) => invoke('enablePlugin', change, projectId),
	checkPluginUpdate: (change, projectId) => invoke('checkPluginUpdate', change, projectId),
	updatePlugin: (change, projectId) => invoke('updatePlugin', change, projectId),
	uninstallPlugin: (change, projectId) => invoke('uninstallPlugin', change, projectId),
	cancelOp: (opId, projectId) => invoke('cancelOp', opId, projectId),
	engineBrowser: () => invoke('engineBrowser'),
	standingInstructions: () => invoke('standingInstructions'),
	saveStandingInstructions: (text, revision) => invoke('saveStandingInstructions', text, revision),
	savedMemories: (projectId) => invoke('savedMemories', projectId),
	readSavedMemory: (projectId, id) => invoke('readSavedMemory', projectId, id),
	updateSavedMemory: (projectId, change) => invoke('updateSavedMemory', projectId, change),
	deleteSavedMemory: (projectId, change) => invoke('deleteSavedMemory', projectId, change),
	userMcpServers: () => invoke('userMcpServers'),
	userMcpServer: (name) => invoke('userMcpServer', name),
	saveUserMcpServer: (change, token) => invoke('saveUserMcpServer', change, token),
	removeUserMcpServer: (name) => invoke('removeUserMcpServer', name),
	desktopInfo: () => invoke('desktopInfo'),
	openDataFolder: (kind) => invoke('openDataFolder', kind),
	openPalFolder: (id) => invoke('openPalFolder', id),
	diagnostics: () => invoke('diagnostics'),
	windowChrome: () => invoke('windowChrome'),
	setComputerKeyboardCapture: (enabled) => invoke('setComputerKeyboardCapture', enabled),
	setWindowAppearance: (appearance) => invoke('setWindowAppearance', appearance),
	windowMenuModel: () => invoke('windowMenuModel'),
	runWindowMenuItem: (id) => invoke('runWindowMenuItem', id),
	projects: () => invoke('projects'),
	pals: () => invoke('pals'),
	setSidebarFilter: (filter) => invoke('setSidebarFilter', filter),
	sidebarCollapsed: () => invoke('sidebarCollapsed'),
	setSidebarSectionCollapsed: (id, collapsed) =>
		invoke('setSidebarSectionCollapsed', id, collapsed),
	setSidebarSnapshot: (snapshot) => invoke('setSidebarSnapshot', snapshot),
	acknowledgeNotice: (id) => invoke('acknowledgeNotice', id),
	palUnread: () => invoke('palUnread'),
	setPalUnread: (id, unread) => invoke('setPalUnread', id, unread),
	conversationUnread: () => invoke('conversationUnread'),
	setConversationUnread: (id, unread) => invoke('setConversationUnread', id, unread),
	palProviders: () => invoke('palProviders'),
	startProviderSignIn: (provider) => invoke('startProviderSignIn', provider),
	providerSignInStatus: (id) => invoke('providerSignInStatus', id),
	cancelProviderSignIn: (id) => invoke('cancelProviderSignIn', id),
	completeProviderSignIn: (id, code) => invoke('completeProviderSignIn', id, code),
	customEndpoints: () => invoke('customEndpoints'),
	customEndpointAction: (input) => invoke('customEndpointAction', input),
	providerConnections: () => invoke('providerConnections'),
	saveProviderKey: (provider, apiKey) => invoke('saveProviderKey', provider, apiKey),
	removeProviderKey: (provider) => invoke('removeProviderKey', provider),
	testProvider: (provider) => invoke('testProvider', provider),
	palModels: (provider) => invoke('palModels', provider),
	createPal: (input) => invoke('createPal', input),
	updatePal: (id, revision, changes) => invoke('updatePal', id, revision, changes),
	deletePal: (id, revision) => invoke('deletePal', id, revision),
	palCommunication: (sessionId, palId) => invoke('palCommunication', sessionId, palId),
	palInbox: (sessionId, palId) => invoke('palInbox', sessionId, palId),
	updatePalPermission: (sessionId, palId, change) =>
		invoke('updatePalPermission', sessionId, palId, change),
	createPalSubscription: (sessionId, palId, input) =>
		invoke('createPalSubscription', sessionId, palId, input),
	disablePalSubscription: (sessionId, palId, input) =>
		invoke('disablePalSubscription', sessionId, palId, input),
	openPal: (id) => invoke('openPal', id),
	palComputer: (id) => invoke('palComputer', id),
	startPalComputer: (id) => invoke('startPalComputer', id),
	palComputerSetup: (fresh) => invoke('palComputerSetup', fresh),
	runPalComputerSetup: (planId, palId) => invoke('runPalComputerSetup', planId, palId),
	restartPc: () => invoke('restartPc'),
	onPalComputerSetup: (listener) => {
		const handler = (_event: unknown, state: PalComputerSetupState) => listener(state)
		ipcRenderer.on('namzu:pal-computer-setup', handler)
		return () => ipcRenderer.removeListener('namzu:pal-computer-setup', handler)
	},
	palInboxStart: (palId) => invoke('palInboxStart', palId),
	startPalInbox: (palId) => invoke('startPalInbox', palId),
	stopPalComputer: (id) => invoke('stopPalComputer', id),
	rebootPalComputer: (id, generation) => invoke('rebootPalComputer', id, generation),
	palScreen: (id, generation) => invoke('palScreen', id, generation),
	openPalComputerStream: (id, generation) => invoke('openPalComputerStream', id, generation),
	closePalComputerStream: (id) => invoke('closePalComputerStream', id),
	humanComputer: () => invoke('humanComputer'),
	takeOverPalComputer: (id, generation) => invoke('takeOverPalComputer', id, generation),
	returnPalComputerControl: (id, generation) => invoke('returnPalComputerControl', id, generation),
	palComputerInput: (id, generation, input) => invoke('palComputerInput', id, generation, input),
	openProject: () => invoke('openProject'),
	removeProject: (id) => invoke('removeProject', id),
	renameProject: (id, name) => invoke('renameProject', id, name),
	locateProject: (id) => invoke('locateProject', id),
	restoreProject: (token) => invoke('restoreProject', token),
	openChat: () => invoke('openChat'),
	createProject: () => invoke('createProject'),
	trustFolder: (token) => invoke('trustFolder', token),
	reconnectProject: (id) => invoke('reconnectProject', id),
	restartProject: (id) => invoke('restartProject', id),
	trustProject: (id, token) => invoke('trustProject', id, token),
	conversations: (id) => invoke('conversations', id),
	newConversation: (id) => invoke('newConversation', id),
	harnesses: (id, sessionId) => invoke('harnesses', id, sessionId),
	selectHarness: (id, engine) => invoke('selectHarness', id, engine),
	openConversation: (project, id) => invoke('openConversation', project, id),
	readyConversation: (project, id) => invoke('readyConversation', project, id),
	removeConversation: (id) => invoke('removeConversation', id),
	renameConversation: (id, title) => invoke('renameConversation', id, title),
	setConversationPinned: (id, pinned) => invoke('setConversationPinned', id, pinned),
	askSideChat: (id, request) => invoke('askSideChat', id, request),
	cancelSideChat: (id, requestId) => invoke('cancelSideChat', id, requestId),
	forkConversation: (id, before) => invoke('forkConversation', id, before),
	conversationMarkdown: (id) => invoke('conversationMarkdown', id),
	projectGit: (id) => invoke('projectGit', id),
	refreshLimits: (id) => invoke('refreshLimits', id),
	commitPreview: (id, paths) => invoke('commitPreview', id, paths),
	commit: (id, request) => invoke('commit', id, request),
	startMcpSignIn: (id, name) => invoke('startMcpSignIn', id, name),
	mcpSignInStatus: (id) => invoke('mcpSignInStatus', id),
	cancelMcpSignIn: (id) => invoke('cancelMcpSignIn', id),
	mcpServerAction: (id, name, action) => invoke('mcpServerAction', id, name, action),
	mcpServers: (id) => invoke('mcpServers', id),
	hooksView: (id) => invoke('hooksView', id),
	scheduleJobs: () => invoke('scheduleJobs'),
	scheduleJob: (id) => invoke('scheduleJob', id),
	scheduleHistory: (id, limit) => invoke('scheduleHistory', id, limit),
	scheduleService: () => invoke('scheduleService'),
	scheduleAction: (action, id) => invoke('scheduleAction', action, id),
	extensionsCall: (method, params) => invoke('extensionsCall', method, params),
	extensionsAddFromFile: (locale) => invoke('extensionsAddFromFile', locale),
	extensionPageShow: (extensionId, pageId, bounds) =>
		invoke('extensionPageShow', extensionId, pageId, bounds),
	extensionPageBounds: (extensionId, pageId, bounds) =>
		invoke('extensionPageBounds', extensionId, pageId, bounds),
	extensionPageClose: (extensionId, pageId) => invoke('extensionPageClose', extensionId, pageId),
	extensionPageTheme: (theme) => invoke('extensionPageTheme', theme),
	approveMcpServers: (id, servers) => invoke('approveMcpServers', id, servers),
	searchConversations: (query) => invoke('searchConversations', query),
	projectPr: (id) => invoke('projectPr', id),
	projectChanges: (id) => invoke('projectChanges', id),
	projectDiff: (id, path) => invoke('projectDiff', id, path),
	projectCompare: (id, request) => invoke('projectCompare', id, request),
	watchProjectFiles: (id, folders) => invoke('watchProjectFiles', id, folders),
	listProjectDirectory: (id, dir) => invoke('listProjectDirectory', id, dir),
	projectFileIndex: (id) => invoke('projectFileIndex', id),
	readProjectFile: (id, path) => invoke('readProjectFile', id, path),
	writeProjectFile: (id, path, contents, revision) =>
		invoke('writeProjectFile', id, path, contents, revision),
	readSessionOutput: (id, path) => invoke('readSessionOutput', id, path),
	browserPane: (id, request) => invoke('browserPane', id, request),
	keepAwake: (id, on) => invoke('keepAwake', id, on),
	onBrowserEvent: (listener) => {
		const handler = (_event: unknown, data: BrowserPaneState) => listener(data)
		ipcRenderer.on('namzu:browser-event', handler)
		return () => ipcRenderer.removeListener('namzu:browser-event', handler)
	},
	openSessionOutput: (id, path, target) => invoke('openSessionOutput', id, path, target),
	describeSessionOutputs: (id, paths) => invoke('describeSessionOutputs', id, paths),
	madeSessionFiles: (id) => invoke('madeSessionFiles', id),
	saveSessionOutput: (id, path) => invoke('saveSessionOutput', id, path),
	resolveProjectLinks: (id, refs) => invoke('resolveProjectLinks', id, refs),
	openProjectPath: (id, path, target, line) => invoke('openProjectPath', id, path, target, line),
	projectEditors: () => invoke('projectEditors'),
	archivedConversations: (id, offset) => invoke('archivedConversations', id, offset),
	openArchivedConversation: (id) => invoke('openArchivedConversation', id),
	deleteConversation: (id) => invoke('deleteConversation', id),
	restoreConversation: (sessionId) => invoke('restoreConversation', sessionId),
	providers: (id, sessionId) => invoke('providers', id, sessionId),
	modelMemory: () => invoke('modelMemory'),
	setModelMemory: (kind, model, enabled) => invoke('setModelMemory', kind, model, enabled),
	models: (id, provider, sessionId) => invoke('models', id, provider, sessionId),
	modelSettings: (id, provider, model, sessionId) =>
		invoke('modelSettings', id, provider, model, sessionId),
	plugins: (id, sessionId) => invoke('plugins', id, sessionId),
	setPluginEnabled: (id, name, enabled) => invoke('setPluginEnabled', id, name, enabled),
	selectProvider: (id, provider, model) => invoke('selectProvider', id, provider, model),
	selectAuto: (id) => invoke('selectAuto', id),
	pickAttachments: (owner) => invoke('pickAttachments', owner),
	addAttachments: (owner, files) => invoke('addAttachments', owner, files),
	attachments: (owner) => invoke('attachments', owner),
	unsentOfTab: (tabId) => invoke('unsentOfTab', tabId),
	removeAttachment: (owner, id) => invoke('removeAttachment', owner, id),
	moveAttachments: (owner, target) => invoke('moveAttachments', owner, target),
	send: (id, prompt, options) => invoke('send', id, prompt, options),
	sendCurrent: (id, prompt, options) => invoke('sendCurrent', id, prompt, options),
	retryLastTurn: (id) => invoke('retryLastTurn', id),
	retryTurn: (id, turnId, checkpointId, options) =>
		invoke('retryTurn', id, turnId, checkpointId, options),
	stopHandoff: (id) => invoke('stopHandoff', id),
	continueWithoutReply: (id) => invoke('continueWithoutReply', id),
	reopenLastMessage: (id) => invoke('reopenLastMessage', id),
	undoStatus: (id, turnIds) => invoke('undoStatus', id, turnIds),
	readToolImage: (id, call, index) => invoke('readToolImage', id, call, index),
	toolOutputSupported: (id) => invoke('toolOutputSupported', id),
	toolOutput: (id, turn, call, offset) => invoke('toolOutput', id, turn, call, offset),
	turnRestoreSupport: (id) => invoke('turnRestoreSupport', id),
	rewindCode: (id, before) => invoke('rewindCode', id, before),
	undoPreview: (id, turnId, options) => invoke('undoPreview', id, turnId, options),
	undoTurn: (id, turnId, planToken, options) => invoke('undoTurn', id, turnId, planToken, options),
	draft: (id) => invoke('draft', id),
	saveDraft: (id, draft) => invoke('saveDraft', id, draft),
	draftSettings: (owner) => invoke('draftSettings', owner),
	saveDraftSettings: (owner, value) => invoke('saveDraftSettings', owner, value),
	cancel: (id) => invoke('cancel', id),
	takeQueued: (id, itemId) => invoke('takeQueued', id, itemId),
	removeQueued: (id, itemId) => invoke('removeQueued', id, itemId),
	sendNow: (id, itemId) => invoke('sendNow', id, itemId),
	updateQueued: (id, itemId, prompt) => invoke('updateQueued', id, itemId, prompt),
	respondPermission: (id, request, response) => invoke('respondPermission', id, request, response),
	answerQuestion: (id, request, response) => invoke('answerQuestion', id, request, response),
	revokeComputerApp: (id, app) => invoke('revokeComputerApp', id, app),
	jobs: (id) => invoke('jobs', id),
	backgroundWorkStatuses: () => invoke('backgroundWorkStatuses'),
	refreshTasks: (id) => invoke('refreshTasks', id),
	listAgents: (id) => invoke('listAgents', id),
	agentSupport: (id) => invoke('agentSupport', id),
	readAgent: (id, child, cursor) => invoke('readAgent', id, child, cursor),
	stopAgent: (id, child) => invoke('stopAgent', id, child),
	readJob: (id, job) => invoke('readJob', id, job),
	contextUsage: (id, detail) => invoke('contextUsage', id, detail),
	stopJob: (id, job) => invoke('stopJob', id, job),
	updateState: () => invoke('updateState'),
	updateInfo: () => invoke('updateInfo'),
	checkForUpdate: () => invoke('checkForUpdate'),
	downloadUpdate: () => invoke('downloadUpdate'),
	installUpdate: () => invoke('installUpdate'),
	cancelUpdateInstall: () => invoke('cancelUpdateInstall'),
	reportUiBusy: (busy) => invoke('reportUiBusy', busy),
	terminals: () => invoke('terminals'),
	terminalAvailability: (projectId) => invoke('terminalAvailability', projectId),
	osState: () => invoke('osState'),
	storageUsage: () => invoke('storageUsage'),
	clearStorage: (id) => invoke('clearStorage', id),
	trustedFolders: () => invoke('trustedFolders'),
	removeTrustedFolder: (path) => invoke('removeTrustedFolder', path),
	startNewTrustedFolders: () => invoke('startNewTrustedFolders'),
	takePendingEntries: () => invoke('takePendingEntries'),
	terminalShells: () => invoke('terminalShells'),
	openTerminal: (request) => invoke('openTerminal', request),
	attachTerminal: (tabId, viewerId, options) => invoke('attachTerminal', tabId, viewerId, options),
	detachTerminal: (tabId, viewerId) => invoke('detachTerminal', tabId, viewerId),
	writeTerminal: (tabId, viewerId, data) => invoke('writeTerminal', tabId, viewerId, data),
	resizeTerminal: (tabId, viewerId, cols, rows) =>
		invoke('resizeTerminal', tabId, viewerId, cols, rows),
	closeTerminal: (tabId) => invoke('closeTerminal', tabId),
	onTerminalEvent: (listener) => {
		const handler = (_event: unknown, data: TerminalEvent) => listener(data)
		ipcRenderer.on('namzu:terminal-event', handler)
		return () => ipcRenderer.removeListener('namzu:terminal-event', handler)
	},
	engineDelivery: () => invoke('engineDelivery'),
	useOwnEngine: () => invoke('useOwnEngine'),
	onEngineDelivery: (listener) => {
		const handler = (_event: unknown, view: EngineDeliveryView) => listener(view)
		ipcRenderer.on('namzu:engine-delivery', handler)
		return () => ipcRenderer.removeListener('namzu:engine-delivery', handler)
	},
	engineUpdates: () => invoke('engineUpdates'),
	checkEngineUpdates: () => invoke('checkEngineUpdates'),
	updateEngine: (request) => invoke('updateEngine', request),
	claimEngineUpdateAnnouncements: () => invoke('claimEngineUpdateAnnouncements'),
	onEngineUpdates: (listener) => {
		const handler = (_event: unknown, state: EngineUpdatesState) => listener(state)
		ipcRenderer.on('namzu:engine-updates', handler)
		return () => ipcRenderer.removeListener('namzu:engine-updates', handler)
	},
	onEngineUpdateNotice: (listener) => {
		const handler = (_event: unknown, notice: EngineUpdateNotice) => listener(notice)
		ipcRenderer.on('namzu:engine-update-notice', handler)
		return () => ipcRenderer.removeListener('namzu:engine-update-notice', handler)
	},
	onUpdateState: (listener) => {
		const handler = (_event: unknown, state: UpdateState) => listener(state)
		ipcRenderer.on('namzu:update-state', handler)
		return () => ipcRenderer.removeListener('namzu:update-state', handler)
	},
	onEvent: (listener) => {
		const handler = (_event: unknown, data: DesktopEvent) => listener(data)
		ipcRenderer.on('namzu:event', handler)
		return () => ipcRenderer.removeListener('namzu:event', handler)
	},
}
contextBridge.exposeInMainWorld('namzu', api)
// Report failures without transferring error text, stacks, URLs or page content.
window.addEventListener('error', (event) => {
	// The browser's own "ResizeObserver loop completed with undelivered notifications" is not a failure.
	if (typeof event.message === 'string' && event.message.startsWith('ResizeObserver loop')) return
	ipcRenderer.send('namzu:rendererDiagnostic', {
		reason:
			event.error instanceof TypeError
				? 'type-error'
				: event.error instanceof ReferenceError
					? 'reference-error'
					: undefined,
		line: event.lineno,
		column: event.colno,
	})
})
window.addEventListener('unhandledrejection', () =>
	ipcRenderer.send('namzu:rendererDiagnostic', {
		reason: 'unhandled-rejection',
	}),
)
