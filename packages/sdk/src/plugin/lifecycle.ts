import { pathToFileURL } from 'node:url'
import type { ConfigRegistry } from '../config/registry.js'
import { MCPClient } from '../connector/mcp/client.js'
import { MCPToolDiscovery } from '../connector/mcp/discovery.js'
import type { MCPToolDiscoveryOptions } from '../connector/mcp/discovery.js'
import { mcpToolset } from '../connector/mcp/mcp-toolset.js'
import type { MCPToolPolicy } from '../connector/mcp/policy.js'
import { MCPReconnectOptionsSchema } from '../connector/mcp/reconnect.js'
import {
	DEFAULT_HOOK_PRIORITY,
	HOOK_TIMEOUT_MS,
	PLUGIN_NAMESPACE_SEPARATOR,
} from '../constants/plugin/index.js'
import { GENAI } from '../constants/telemetry/index.js'
import { PromptContributionRegistry } from '../prompt/contributions.js'
import type { PromptContribution } from '../prompt/contributions.js'
import type { PluginRegistry } from '../registry/plugin/index.js'
import { loadSkill } from '../skills/loader.js'
import type { SkillRegistry } from '../skills/registry.js'
import { resolveWithinReal } from '../tools/paths.js'
import { wrapUntrusted } from '../tools/untrusted-envelope.js'
import type { Toolset } from '../toolsets/types.js'
import { deferred, prefixed } from '../toolsets/wrappers.js'
import type { PluginId } from '../types/ids/index.js'
import type {
	PluginDefinition,
	PluginEventListener,
	PluginHookContext,
	PluginHookDefinition,
	PluginHookEvent,
	PluginHookResult,
	PluginLifecycleEvent,
	PluginMCPServerConfig,
	PluginManifest,
	PluginScope,
} from '../types/plugin/index.js'
import {
	CommonLayoutManifestSchema,
	PluginManifestSchema,
	assertPluginHookEvent,
} from '../types/plugin/index.js'
import type { SessionEvent } from '../types/session/index.js'
import type { ToolDefinition } from '../types/tool/index.js'
import { toErrorMessage } from '../utils/error.js'
import { generatePluginId } from '../utils/id.js'
import { SCOPE_ATTRIBUTE } from '../utils/log/types.js'
import type { Logger } from '../utils/logger.js'
import { registerPluginBinSource, resolvePluginBinDirectory } from './bin-path.js'
import type { LayoutFinding } from './common-layout/types.js'
import { type DefinedPlugin, definePlugin } from './define.js'
import { assertEnableable, loadPluginManifestWithFindings } from './loader.js'

interface PluginContributionRecord {
	toolNames: string[]
	mcpClients: MCPClient[]
	mcpToolsets: Toolset[]
	mcpUnsubscribers: Array<() => void>
	mcpNamesBySource: Map<string, Set<string>>
	configReleases: Array<() => void>
	/** Namespaced skill names, so rollback and disable can take them back. */
	skillNames: string[]
	/** Ends what a host started for the plugin (a hooks module's worker). */
	disposers: Array<() => Promise<void> | void>
}

interface PluginAdmission {
	readonly id: PluginId
	readonly manifest: PluginDefinition['manifest']
	readonly scope: PluginScope
	readonly rootDir: string
	readonly installedAt: number
	readonly inCode?: DefinedPlugin
	/** What the common-layout reader found when the manifest came from that layout. */
	readonly findings?: readonly LayoutFinding[]
}

const DEFAULT_PLUGIN_MCP_CONNECT_TIMEOUT_MS = 10_000
const PLUGIN_MCP_CLOSE_TIMEOUT_MS = 5_000
/** Sessions whose post-compaction hook text is kept at once; older ones are let go. */
const MAX_COMPACTION_CONTEXT_SESSIONS = 16

/** One deadline across handshake and all initial discovery requests. */
async function beforePluginMcpDeadline<T>(
	work: () => Promise<T>,
	deadlineAt: number,
	timeoutMs: number,
	serverName: string,
	onLate?: (value: T) => void,
	onTimeout?: () => void,
): Promise<T> {
	const expired = (): Error =>
		new Error(`Plugin MCP server "${serverName}" did not answer within ${timeoutMs}ms`)
	const remaining = deadlineAt - Date.now()
	if (remaining <= 0) throw expired()
	let timer: ReturnType<typeof setTimeout> | undefined
	let timedOut = false
	try {
		const pending = work()
		// A timed-out discovery can still finish after rollback. In particular,
		// mcpToolset() starts a reconnect supervisor just before it returns.
		// Close that late result without publishing any of its tools.
		void pending.then(
			(value) => {
				if (timedOut) onLate?.(value)
			},
			() => {},
		)
		return await Promise.race([
			pending,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					timedOut = true
					onTimeout?.()
					reject(expired())
				}, remaining)
			}),
		])
	} finally {
		if (timer) clearTimeout(timer)
	}
}

/** Teardown is best-effort, but one stalled close must not block rollback or disable. */
async function closePluginMcpWithin(work: () => Promise<void>, label: string): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		await Promise.race([
			work(),
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error(`${label} did not close within ${PLUGIN_MCP_CLOSE_TIMEOUT_MS}ms`)),
					PLUGIN_MCP_CLOSE_TIMEOUT_MS,
				)
			}),
		])
	} finally {
		if (timer) clearTimeout(timer)
	}
}

/** Dynamic imports bypass ToolDefinition's TypeScript contract. */
function assertPluginTool(
	value: unknown,
	pluginName: string,
	origin: string,
	index: number,
): asserts value is ToolDefinition {
	const tool = value && typeof value === 'object' ? (value as Record<string, unknown>) : null
	const label = `Plugin "${pluginName}" tool #${index} from ${origin}`
	if (
		!tool ||
		typeof tool.name !== 'string' ||
		tool.name.length === 0 ||
		typeof tool.description !== 'string' ||
		typeof tool.execute !== 'function'
	) {
		throw new Error(`${label} must define name, description and execute.`)
	}
	const schema = tool.inputSchema
	if (
		!schema ||
		typeof schema !== 'object' ||
		typeof (schema as { safeParse?: unknown }).safeParse !== 'function' ||
		(!tool.modelInputSchema && typeof (schema as { _def?: unknown })._def !== 'object')
	) {
		throw new Error(
			`${label} must define inputSchema as a Zod schema, or as a compatible parser with modelInputSchema.`,
		)
	}
}

/** A manifest `hooks` path that names a file of hook entries (not a module). */
export function isHookEntriesPath(path: string): boolean {
	return path.toLowerCase().endsWith('.json')
}

function immutableManifest(manifest: PluginDefinition['manifest']): PluginDefinition['manifest'] {
	const mcpServers = manifest.mcpServers?.map((server) =>
		Object.freeze({
			name: server.name,
			command: server.command,
			...(server.args ? { args: Object.freeze([...server.args]) } : {}),
			...(server.env ? { env: Object.freeze({ ...server.env }) } : {}),
			...(server.connectTimeoutMs !== undefined
				? { connectTimeoutMs: server.connectTimeoutMs }
				: {}),
		}),
	)
	const remoteMcpServers = manifest.remoteMcpServers?.map((server) =>
		Object.freeze({
			name: server.name,
			url: server.url,
			...(server.transport !== undefined ? { transport: server.transport } : {}),
			...(server.headers ? { headers: Object.freeze({ ...server.headers }) } : {}),
		}),
	)
	return Object.freeze({
		name: manifest.name,
		version: manifest.version,
		description: manifest.description,
		...(manifest.author !== undefined ? { author: manifest.author } : {}),
		...(manifest.instructions !== undefined ? { instructions: manifest.instructions } : {}),
		...(manifest.tools ? { tools: Object.freeze([...manifest.tools]) } : {}),
		...(manifest.skills ? { skills: Object.freeze([...manifest.skills]) } : {}),
		...(manifest.hooks ? { hooks: Object.freeze([...manifest.hooks]) } : {}),
		...(manifest.hookEntries
			? { hookEntries: Object.freeze(structuredClone(manifest.hookEntries)) }
			: {}),
		...(mcpServers ? { mcpServers: Object.freeze(mcpServers) } : {}),
		...(remoteMcpServers ? { remoteMcpServers: Object.freeze(remoteMcpServers) } : {}),
		...(manifest.connectors ? { connectors: Object.freeze([...manifest.connectors]) } : {}),
		...(manifest.personas ? { personas: Object.freeze([...manifest.personas]) } : {}),
		...(manifest.commands ? { commands: Object.freeze([...manifest.commands]) } : {}),
		...(manifest.agents ? { agents: Object.freeze([...manifest.agents]) } : {}),
		...(manifest.platforms ? { platforms: Object.freeze([...manifest.platforms]) } : {}),
		...(manifest.engines ? { engines: Object.freeze({ ...manifest.engines }) } : {}),
		...(manifest.layout !== undefined ? { layout: manifest.layout } : {}),
	})
}

export interface PluginLifecycleManagerConfig {
	pluginRegistry: PluginRegistry
	/**
	 * Filesystem authorities for each plugin scope.
	 *
	 * Required because `scope` is not an authority by itself. The manager
	 * canonicalizes a plugin against the matching root before reading its
	 * manifest and repeats that admission for legacy registry records before
	 * enabling them. A project manager normally uses the trusted working
	 * directory; a user manager normally uses the user's home directory.
	 */
	scopeRoots: Readonly<Record<PluginScope, string>>
	/**
	 * Where a plugin's declared skills land.
	 *
	 * Optional, and its absence is enforced rather than tolerated: a
	 * manifest that declares skills is REFUSED when this is missing, the
	 * same way it was refused before the manifest path existed. Accepting it
	 * and dropping the skills would produce a plugin reporting `enabled`
	 * that contributes nothing its author declared.
	 */
	skillRegistry?: SkillRegistry
	log: Logger
	hookTimeoutMs?: number
	/**
	 * The data and project folders a plugin's server configuration may name
	 * (`${NAMZU_PLUGIN_DATA}`, `${NAMZU_PROJECT_DIR}` and their layout-compatible
	 * spellings). Read for a plugin in the common layout. Absent, the project
	 * folder is the project scope's root and the data folder is not known, so a
	 * server that names it is reported and not started.
	 */
	pathValues?: (plugin: {
		readonly name: string
		readonly scope: PluginScope
		readonly rootDir: string
	}) => {
		readonly data?: string
		readonly project?: string
	}
	/**
	 * Hooks a host reads for a plugin when it is enabled, beyond the JavaScript
	 * modules its manifest lists (shell, http and prompt entries a plugin ships,
	 * for one). They are attached under the plugin's id the moment it is
	 * enabled and removed with its other hooks when it is disabled, uninstalled
	 * or its enable is rolled back, so they live exactly as long as the plugin
	 * is on. Not called for a plugin defined in code. A throw fails the enable.
	 */
	hooksFor?: (plugin: {
		readonly id: PluginId
		readonly manifest: PluginManifest
		readonly rootDir: string
		readonly scope: PluginScope
	}) => readonly PluginHookDefinition[] | Promise<readonly PluginHookDefinition[]>
	/**
	 * The hooks module a plugin ships, when the host runs it. Called when the
	 * plugin is enabled; the hooks it returns are attached beside the plugin's
	 * others, and `dispose` is called when the plugin is disabled, uninstalled
	 * or its enable is rolled back, so the module lives exactly as long as the
	 * plugin is on. A module that cannot load answers with no hooks; it must not
	 * throw for that, so one plugin's bad module does not stop the plugin's other
	 * contributions. Not called for a plugin defined in code.
	 */
	hookModuleFor?: (plugin: {
		readonly id: PluginId
		readonly manifest: PluginManifest
		readonly rootDir: string
		readonly scope: PluginScope
	}) =>
		| {
				readonly hooks: readonly PluginHookDefinition[]
				readonly dispose: () => Promise<void> | void
		  }
		| undefined
		| Promise<
				| {
						readonly hooks: readonly PluginHookDefinition[]
						readonly dispose: () => Promise<void> | void
				  }
				| undefined
		  >
	/**
	 * Where each MCP server's reconnect policy is registered, so an operator
	 * can retune it while a turn is live.
	 *
	 * Optional, and its absence is not a degraded mode: without one the
	 * supervisor uses its own defaults, which is what it did before this
	 * existed. What a registry buys is the ability to change them without
	 * restarting the process — see `config/registry.ts`.
	 */
	configRegistry?: ConfigRegistry

	/**
	 * What each MCP server a plugin brings is allowed to contribute, keyed by
	 * server name. `'*'` covers every server not named explicitly.
	 *
	 * Absent admits everything, which is what this path did unconditionally
	 * until now. `MCPToolDiscovery` has held this boundary — and the drift
	 * detection below — since it was written, and nothing outside its own
	 * tests ever constructed one: `attachMCPServer` called `listTools()`
	 * directly and registered whatever came back. So the least-privilege
	 * check existed, was tested, was exported, and was not on the path any
	 * real MCP server takes.
	 */
	mcpToolPolicies?: Readonly<Record<string, MCPToolPolicy>>

	/**
	 * Called when a server's admitted tool set differs from the last time it
	 * was discovered.
	 *
	 * Reported rather than blocked, for the reason `MCPToolDiscovery`
	 * already gives: a development server legitimately changes between sessions,
	 * while a production one changing mid-session is the rug pull — advertise
	 * something benign at approval time, swap it afterwards. Only the host
	 * knows which it is looking at.
	 */
	onMCPToolDrift?: MCPToolDiscoveryOptions['onDrift']
}

/**
 * What {@link PluginLifecycleManager.attachHooks} gives back: a way to take
 * off exactly the hooks that call attached.
 */
export interface HookAttachment {
	/** How many hooks the call attached. */
	readonly size: number
	/** Take every hook of this attachment off; returns how many were still attached. Safe to call again. */
	readonly remove: () => number
	/** Take off the hook at this position of the call's list; false when it is gone already or there is none. */
	readonly removeAt: (index: number) => boolean
}

export class PluginLifecycleManager {
	private pluginRegistry: PluginRegistry
	/** Each installed plugin owns its own file source and one source per MCP server. */
	private readonly pluginFileTools = new Map<string, ToolDefinition>()
	private readonly pluginMcpTools = new Map<string, ToolDefinition>()
	private readonly mcpOwnerByName = new Map<string, string>()
	private readonly toolsetsByPlugin = new Map<PluginId, readonly Toolset[]>()
	private readonly instructions = new PromptContributionRegistry()
	private readonly toolsetChangeListeners = new Set<() => void>()
	private listeners: PluginEventListener[] = []
	private hookHandlers: Map<
		PluginHookEvent,
		Array<{
			pluginId: PluginId
			handler: (context: PluginHookContext) => Promise<PluginHookResult>
			priority: number
			seq: number
			statusMessage?: string
			/** Read by the host from entries the plugin ships, not a module the plugin runs. */
			shell?: true
			/** On `file_changed`: the paths the hook's matcher names. */
			watches?: readonly string[]
		}>
	> = new Map()
	private hookSeq = 0
	private readonly hooksChangedListeners = new Set<() => void>()
	private pluginContributions: Map<PluginId, PluginContributionRecord> = new Map()
	/** Reserve each id before async admission so lifecycle calls cannot overlap. */
	private readonly lifecycleTails = new Map<PluginId, Promise<void>>()
	/** Immutable executable admissions owned by this manager, never by the mutable registry. */
	private pluginAdmissions: Map<PluginId, PluginAdmission> = new Map()
	private hookTimeoutMs: number
	private readonly hooksFor: PluginLifecycleManagerConfig['hooksFor']
	private readonly hookModuleFor: PluginLifecycleManagerConfig['hookModuleFor']
	private readonly pathValues: PluginLifecycleManagerConfig['pathValues']
	private readonly configRegistry: ConfigRegistry | undefined
	private readonly scopeRoots: Readonly<Record<PluginScope, string>>
	private log: Logger
	/**
	 * The cross-enable drift history for each plugin-owned MCP source.
	 *
	 * The toolset applies policy and performs the only listing. It passes the
	 * admitted snapshot here after it commits, keyed by its full plugin source.
	 * Keeping this recorder for the manager lifetime detects a server that
	 * changes between disable and the next enable without conflating unrelated
	 * plugins that use the same local server label.
	 *
	 * Its client list stays empty because this instance records snapshots;
	 * it never makes a second request to the server.
	 */
	private mcpDiscovery: MCPToolDiscovery
	private readonly mcpToolPolicies?: Readonly<Record<string, MCPToolPolicy>>
	private readonly onMCPToolDrift?: MCPToolDiscoveryOptions['onDrift']

	private readonly skillRegistry: SkillRegistry | undefined

	constructor(config: PluginLifecycleManagerConfig) {
		registerPluginBinSource(this)
		this.pluginRegistry = config.pluginRegistry
		this.skillRegistry = config.skillRegistry
		this.scopeRoots = Object.freeze({ ...config.scopeRoots })
		this.hookTimeoutMs = config.hookTimeoutMs ?? HOOK_TIMEOUT_MS
		this.hooksFor = config.hooksFor
		this.hookModuleFor = config.hookModuleFor
		this.pathValues = config.pathValues
		this.configRegistry = config.configRegistry
		this.mcpToolPolicies = config.mcpToolPolicies
		this.onMCPToolDrift = config.onMCPToolDrift
		this.log = config.log.child({ [SCOPE_ATTRIBUTE]: 'plugin/lifecycle' })
		this.mcpDiscovery = new MCPToolDiscovery([], {
			...(config.onMCPToolDrift
				? {
						onDrift: (event) => {
							try {
								this.onMCPToolDrift?.(event)
							} catch (error) {
								this.log.warn('Plugin MCP drift listener failed', {
									'namzu.plugin.mcp_server': event.serverName,
									'exception.message': toErrorMessage(error),
								})
							}
						},
					}
				: {}),
			logger: this.log,
		})
	}

	/** Stable entries created at install, before a host composes its ToolManager. */
	get toolsets(): readonly Toolset[] {
		return [...this.toolsetsByPlugin.values()].flat()
	}

	/** Plugin-authored request context from enabled plugins. */
	get promptContributions(): readonly PromptContribution[] {
		return this.instructions.list()
	}

	private registerToolsets(admission: PluginAdmission): void {
		if (this.toolsetsByPlugin.has(admission.id)) return
		const pluginName = admission.manifest.name
		const onChange = (listener: () => void) => {
			this.toolsetChangeListeners.add(listener)
			return () => this.toolsetChangeListeners.delete(listener)
		}
		const fileTools = deferred({
			source: {
				id: `plugin:${pluginName}`,
				kind: 'plugin' as const,
				name: pluginName,
			},
			tools: () =>
				[...this.pluginFileTools.values()].filter((tool) =>
					tool.name.startsWith(`${pluginName}${PLUGIN_NAMESPACE_SEPARATOR}`),
				),
			onChange,
		})
		const mcpTools = (admission.manifest.mcpServers ?? []).map((server) =>
			deferred({
				source: {
					id: `plugin:${pluginName}/mcp:${server.name}`,
					kind: 'mcp_server' as const,
					name: server.name,
					mcpServer: { name: server.name, readOnlyHintTrusted: false },
				},
				tools: () =>
					[...this.pluginMcpTools.values()].filter(
						(tool) =>
							this.mcpOwnerByName.get(tool.name) === `plugin:${pluginName}/mcp:${server.name}`,
					),
				onChange,
			}),
		)
		this.toolsetsByPlugin.set(admission.id, [fileTools, ...mcpTools])
	}

	private notifyToolsetChange(): void {
		for (const listener of this.toolsetChangeListeners) listener()
	}

	/** A file-declared plugin tool. Always deferred, like every other tool this manager contributes. */
	private addFileTool(tool: ToolDefinition): void {
		this.pluginFileTools.set(tool.name, tool)
		this.notifyToolsetChange()
	}

	/** An MCP-discovered tool or a prompt adapted to one. */
	private addMcpTool(tool: ToolDefinition, sourceId: string): void {
		this.pluginMcpTools.set(tool.name, tool)
		this.mcpOwnerByName.set(tool.name, sourceId)
		this.notifyToolsetChange()
	}

	/** Reverses whichever of the two maps above actually holds `name`; a name in neither is a no-op. */
	private removeContributedTool(name: string): void {
		const removedFile = this.pluginFileTools.delete(name)
		const removedMcp = this.pluginMcpTools.delete(name)
		this.mcpOwnerByName.delete(name)
		if (removedFile || removedMcp) {
			this.notifyToolsetChange()
		}
	}

	/**
	 * Attach a hook without installing a plugin from disk.
	 *
	 * Registration was reachable only through `enable()`, which loads a
	 * manifest and imports modules by path — so a host that wanted one
	 * in-process guard had to lay out a plugin directory to get it. That
	 * also left this class's own tests reaching into the private map,
	 * which is how they came to construct entries the real path would
	 * never produce.
	 *
	 * Hooks are held in priority order (lower first), ties keeping
	 * registration order.
	 */
	registerHook(pluginId: PluginId, hook: PluginHookDefinition): void {
		this.addHook(pluginId, hook, false)
	}

	/**
	 * Attach hooks that can be taken off again, and nothing else.
	 *
	 * Hooks left the manager only by plugin id: everything one id attached went
	 * together, and a hook attached for a while (a skill's, for as long as it is
	 * used) had no way to leave on its own. This returns a handle that removes
	 * exactly the hooks this call attached, whoever else registered under the
	 * same id, and a handle for one hook of them. A hook that is removed while
	 * an event is being answered still answers that event: the event started
	 * with the hooks it found.
	 *
	 * All or nothing: when one definition is refused (an event nothing emits),
	 * none of them is attached.
	 */
	attachHooks(pluginId: PluginId, hooks: readonly PluginHookDefinition[]): HookAttachment {
		for (const hook of hooks) assertPluginHookEvent(hook.event)
		const records = hooks.map((hook) => this.addHook(pluginId, hook, false))
		const removeRecords = (gone: ReadonlySet<object>): number => {
			let removed = 0
			for (const [event, handlers] of this.hookHandlers) {
				const kept = handlers.filter((handler) => !gone.has(handler))
				removed += handlers.length - kept.length
				if (kept.length === handlers.length) continue
				if (kept.length === 0) this.hookHandlers.delete(event)
				else this.hookHandlers.set(event, kept)
			}
			if (removed > 0) this.notifyHooksChanged()
			return removed
		}
		return {
			size: records.length,
			remove: () => removeRecords(new Set(records)),
			removeAt: (index) => {
				const record = records[index]
				return record === undefined ? false : removeRecords(new Set([record])) > 0
			},
		}
	}

	private addHook(pluginId: PluginId, hook: PluginHookDefinition, shell: boolean): object {
		// Refused here rather than left to never fire: a hook module still
		// naming `run_start` would otherwise attach to an event nothing emits,
		// and the operator would learn of the rename only by its silence.
		assertPluginHookEvent(hook.event)
		const handlers = this.hookHandlers.get(hook.event) ?? []
		const record = {
			pluginId,
			handler: hook.handler,
			priority: hook.priority ?? DEFAULT_HOOK_PRIORITY,
			...(hook.statusMessage !== undefined ? { statusMessage: hook.statusMessage } : {}),
			...(shell ? { shell: true as const } : {}),
			...(hook.watches !== undefined ? { watches: hook.watches } : {}),
			// Registration order, so the sort has something stable to fall back
			// on when priorities are equal. A counter, not the list's length: a
			// hook taken off again would otherwise hand its number to the next.
			seq: this.hookSeq++,
		}
		handlers.push(record)
		// Sorted on insert rather than on dispatch: a chain runs on every
		// tool call, and the order only changes when a plugin comes or goes.
		handlers.sort((a, b) => a.priority - b.priority || a.seq - b.seq)
		this.hookHandlers.set(hook.event, handlers)
		this.notifyHooksChanged()
		return record
	}

	/**
	 * Called after a hook was attached or taken off, however it happened (a
	 * plugin enabled or disabled, a skill's hooks attached, a handle removed).
	 * For a host that keeps something in step with the hooks, such as the files
	 * `file_changed` hooks watch. Returns what ends the subscription.
	 */
	onHooksChanged(listener: () => void): () => void {
		this.hooksChangedListeners.add(listener)
		return () => {
			this.hooksChangedListeners.delete(listener)
		}
	}

	private readonly compactionContext = new Map<string, string>()

	/**
	 * Keep what the `session_start` hooks said after a compaction pass (source
	 * `compact`) of one session, for the host to put in front of the model on
	 * that session's next turn. Keyed by session, so a sub-agent that shares
	 * this manager and compacts does not hand its text to its parent. A later
	 * pass of the same session replaces it.
	 */
	noteCompactionContext(sessionId: string, text: string): void {
		// Only the host's own session ever takes its text; a child session's entry
		// is never taken, so the map is bounded and the oldest entry leaves first.
		this.compactionContext.delete(sessionId)
		this.compactionContext.set(sessionId, text)
		while (this.compactionContext.size > MAX_COMPACTION_CONTEXT_SESSIONS) {
			const oldest = this.compactionContext.keys().next().value
			if (oldest === undefined) break
			this.compactionContext.delete(oldest)
		}
	}

	/** The text {@link noteCompactionContext} kept for a session, handed over once. */
	takeCompactionContext(sessionId: string): string | undefined {
		const text = this.compactionContext.get(sessionId)
		this.compactionContext.delete(sessionId)
		return text
	}

	/** Drop what a session kept, for a conversation that ended before its next turn. */
	dropCompactionContext(sessionId: string): void {
		this.compactionContext.delete(sessionId)
	}

	private notifyHooksChanged(): void {
		for (const listener of [...this.hooksChangedListeners]) {
			try {
				listener()
			} catch (error) {
				this.log.warn('A hooks-changed listener threw', {
					'exception.message': toErrorMessage(error),
				})
			}
		}
	}

	/**
	 * Every hook attached right now, by the plugin id it was registered under
	 * and its event, in the order answers are read. For a host that shows the
	 * operator what is attached; it carries no handler.
	 */
	listHooks(): readonly {
		readonly pluginId: PluginId
		readonly event: PluginHookEvent
		/** Set when the hook was read from entries the plugin ships and not from a module it runs. */
		readonly shell?: true
		/** On `file_changed`: the paths the hook's matcher names. */
		readonly watches?: readonly string[]
	}[] {
		const out: {
			pluginId: PluginId
			event: PluginHookEvent
			shell?: true
			watches?: readonly string[]
		}[] = []
		for (const [event, handlers] of this.hookHandlers) {
			for (const handler of handlers) {
				out.push({
					pluginId: handler.pluginId,
					event,
					...(handler.shell === true ? { shell: true as const } : {}),
					...(handler.watches !== undefined ? { watches: handler.watches } : {}),
				})
			}
		}
		return out
	}

	on(listener: PluginEventListener): void {
		this.listeners.push(listener)
	}

	off(listener: PluginEventListener): void {
		const index = this.listeners.indexOf(listener)
		if (index >= 0) this.listeners.splice(index, 1)
	}

	/**
	 * `options.authorityRoot` names the folder the plugin must stay inside when
	 * it is not the scope's own root: a plugin a person points at directly for
	 * one session is its own authority. It applies to this admission only.
	 */
	async install(
		pluginDir: string,
		scope: PluginScope,
		options: {
			readonly authorityRoot?: string
			/**
			 * A manifest the caller already read (a marketplace install reads the
			 * folder with its install record). It is validated again here and the
			 * folder is still resolved inside the authority root; only the reading
			 * is skipped.
			 */
			readonly manifestSource?: { readonly manifest: PluginManifest }
		} = {},
	): Promise<PluginDefinition> {
		// Admission and enable read the same constructor-owned capability. The
		// loader defaults this to false for direct callers; a manager that really
		// owns the registry is the authority that can opt the manifest in.
		const rootDir = await resolveWithinReal(
			options.authorityRoot ?? this.scopeRoots[scope],
			pluginDir,
		)
		const loaded = options.manifestSource
			? await this.admitGivenManifest(options.manifestSource.manifest)
			: await this.readManifest(rootDir, scope)
		const manifest = immutableManifest(loaded.manifest)
		const findings = loaded.findings

		const existing = this.pluginRegistry.findByName(manifest.name)
		if (existing) {
			throw new Error(`Plugin "${manifest.name}" is already installed (id: ${existing.id})`)
		}

		const pluginId = generatePluginId()
		const admission: PluginAdmission = Object.freeze({
			id: pluginId,
			manifest,
			scope,
			rootDir,
			installedAt: Date.now(),
			...(findings.length > 0 ? { findings } : {}),
		})
		const definition = this.definitionFrom(admission, 'installed')

		this.pluginRegistry.register(definition)
		this.pluginAdmissions.set(pluginId, admission)
		this.registerToolsets(admission)

		this.emit({
			type: 'plugin_installed',
			pluginId,
			name: manifest.name,
			scope,
		})

		this.log.info('Plugin installed', {
			'namzu.plugin.name': manifest.name,
			'namzu.plugin.id': pluginId,
			'namzu.plugin.scope': scope,
			'namzu.plugin.version': manifest.version,
		})

		return definition
	}

	/** The manifest of a folder, read as Namzu's own or in the common layout. */
	private async readManifest(
		rootDir: string,
		scope: PluginScope,
	): Promise<{
		readonly manifest: PluginManifest
		readonly findings: readonly LayoutFinding[]
	}> {
		const pathValues = this.pathValues
		return loadPluginManifestWithFindings(rootDir, {
			skillsSupported: Boolean(this.skillRegistry),
			commonLayout: {
				installedIds: new Set(this.pluginRegistry.getAll().map((plugin) => plugin.manifest.name)),
				paths: (name) => ({
					project: this.scopeRoots.project,
					...(pathValues?.({ name, scope, rootDir }) ?? {}),
				}),
			},
		})
	}

	private async admitGivenManifest(given: PluginManifest): Promise<{
		readonly manifest: PluginManifest
		readonly findings: readonly LayoutFinding[]
	}> {
		const parsed = (
			given.layout === 'common' ? CommonLayoutManifestSchema : PluginManifestSchema
		).parse(given)
		const manifest: PluginManifest =
			given.layout === 'common' ? { ...parsed, layout: 'common' } : parsed
		assertEnableable(manifest, {
			skillsSupported: Boolean(this.skillRegistry),
		})
		return { manifest, findings: [] }
	}

	/**
	 * What the common-layout reader found for a plugin read from that layout
	 * (empty for any other). Notes only: nothing here changes what loads.
	 */
	layoutFindings(pluginId: PluginId): readonly LayoutFinding[] {
		return this.pluginAdmissions.get(pluginId)?.findings ?? []
	}

	/** Register a host-authored plugin without reading a manifest or importing modules. */
	installDefined(plugin: DefinedPlugin, scope: PluginScope = 'project'): PluginDefinition {
		const defined = definePlugin(plugin)
		const existing = this.pluginRegistry.findByName(defined.name)
		if (existing) {
			throw new Error(`Plugin "${defined.name}" is already installed (id: ${existing.id})`)
		}
		const pluginId = generatePluginId()
		const manifest = immutableManifest({
			name: defined.name,
			version: defined.version,
			description: defined.description,
			...(defined.instructions !== undefined ? { instructions: defined.instructions } : {}),
			mcpServers: defined.mcpServers,
		})
		const admission: PluginAdmission = Object.freeze({
			id: pluginId,
			manifest,
			scope,
			rootDir: this.scopeRoots[scope],
			installedAt: Date.now(),
			inCode: defined,
		})
		const definition = this.definitionFrom(admission, 'installed')
		this.pluginRegistry.register(definition)
		this.pluginAdmissions.set(pluginId, admission)
		this.registerToolsets(admission)
		this.emit({
			type: 'plugin_installed',
			pluginId,
			name: defined.name,
			scope,
		})
		return definition
	}

	private definitionFrom(
		admission: PluginAdmission,
		status: PluginDefinition['status'],
		enabledAt?: number,
	): PluginDefinition {
		return Object.freeze({
			...admission,
			status,
			...(enabledAt !== undefined ? { enabledAt } : {}),
		})
	}

	private serializeLifecycle<T>(pluginId: PluginId, work: () => Promise<T>): Promise<T> {
		const previous = this.lifecycleTails.get(pluginId) ?? Promise.resolve()
		const running = previous.then(work)
		// A failed enable must not poison later disable, retry or uninstall.
		const tail = running.then(
			() => undefined,
			() => undefined,
		)
		this.lifecycleTails.set(pluginId, tail)
		void tail.then(() => {
			if (this.lifecycleTails.get(pluginId) === tail) this.lifecycleTails.delete(pluginId)
		})
		return running
	}

	private async readLegacyAdmission(plugin: PluginDefinition): Promise<PluginAdmission> {
		const rootDir = await resolveWithinReal(this.scopeRoots[plugin.scope], plugin.rootDir)
		const manifest = immutableManifest((await this.readManifest(rootDir, plugin.scope)).manifest)
		if (manifest.name !== plugin.manifest.name) {
			throw new Error(
				`Plugin registry record "${plugin.id}" names "${plugin.manifest.name}", but its admitted manifest names "${manifest.name}". Reinstall the plugin from its declared scope root.`,
			)
		}
		const duplicate = this.pluginRegistry
			.getAll()
			.find((candidate) => candidate.id !== plugin.id && candidate.manifest.name === manifest.name)
		if (duplicate) {
			throw new Error(
				`Plugin "${manifest.name}" is already installed (id: ${duplicate.id}); legacy record ${plugin.id} cannot be re-admitted.`,
			)
		}
		return Object.freeze({
			id: plugin.id,
			manifest,
			scope: plugin.scope,
			rootDir,
			installedAt: plugin.installedAt,
		})
	}

	enable(pluginId: PluginId): Promise<void> {
		return this.serializeLifecycle(pluginId, () => this.enableOwned(pluginId))
	}

	private async enableOwned(pluginId: PluginId): Promise<void> {
		const plugin = this.pluginRegistry.getOrThrow(pluginId)
		let admission = this.pluginAdmissions.get(pluginId)

		// The registry is a public projection and can be overwritten by a host.
		// Contribution ownership is the executable lifecycle truth: trusting a
		// forged `disabled` status here would register every hook/tool/MCP client
		// twice and lose teardown ownership of the first set.
		if (this.pluginContributions.has(pluginId)) {
			throw new Error(
				`Cannot enable plugin "${admission?.manifest.name ?? plugin.manifest.name}": status is "enabled" (expected "installed" or "disabled")`,
			)
		}

		if (!admission) {
			if (plugin.status !== 'installed' && plugin.status !== 'disabled') {
				throw new Error(
					`Cannot enable plugin "${plugin.manifest.name}": status is "${plugin.status}" (expected "installed" or "disabled")`,
				)
			}
			try {
				admission = await this.readLegacyAdmission(plugin)
				this.pluginAdmissions.set(pluginId, admission)
				this.registerToolsets(admission)
			} catch (error) {
				this.pluginRegistry.register({
					...plugin,
					status: 'error',
					error: toErrorMessage(error),
				})
				throw error
			}
		}

		const { manifest } = admission

		// The same refusal the loader applies at install, kept here as the
		// backstop for a plugin that reached this point another way — a
		// record written by an older build, or a host constructing one
		// directly. Reaching it means the install-time gate was bypassed,
		// so the plugin transitions to `error` rather than staying
		// `installed`: a status that says the plugin is fine while it can
		// never enable is how the next reader gets misled.
		try {
			assertEnableable(manifest, {
				skillsSupported: Boolean(this.skillRegistry),
			})
		} catch (err) {
			this.pluginRegistry.register({
				...this.definitionFrom(admission, 'error'),
				error: toErrorMessage(err),
			})
			throw err
		}

		const contributions: PluginContributionRecord = {
			toolNames: [],
			mcpClients: [],
			mcpToolsets: [],
			mcpUnsubscribers: [],
			mcpNamesBySource: new Map(),
			configReleases: [],
			skillNames: [],
			disposers: [],
		}

		try {
			// Host-authored definitions have no file path to resolve or module to import.
			if (admission.inCode) {
				for (const [index, tool] of admission.inCode.tools.entries()) {
					assertPluginTool(tool, manifest.name, 'the in-code declaration', index + 1)
					const namespacedName = manifest.name + PLUGIN_NAMESPACE_SEPARATOR + tool.name
					this.addFileTool({ ...tool, name: namespacedName })
					contributions.toolNames.push(namespacedName)
				}
			} else if (manifest.tools && manifest.tools.length > 0) {
				for (const toolPath of manifest.tools) {
					const absolutePath = await resolveWithinReal(admission.rootDir, toolPath)
					const fileUrl = pathToFileURL(absolutePath).href
					const mod = (await import(fileUrl)) as { tools?: ToolDefinition[] }

					if (!mod.tools || !Array.isArray(mod.tools)) {
						throw new Error(
							`Plugin "${manifest.name}": tool module "${toolPath}" must export a "tools" array`,
						)
					}

					for (const [index, tool] of mod.tools.entries()) {
						assertPluginTool(tool, manifest.name, `"${toolPath}"`, index + 1)
						const namespacedName = manifest.name + PLUGIN_NAMESPACE_SEPARATOR + tool.name
						const namespacedTool: ToolDefinition = {
							...tool,
							name: namespacedName,
						}
						this.addFileTool(namespacedTool)
						contributions.toolNames.push(namespacedName)
					}
				}
			}

			// Load skills. Namespaced like tools, and for the same reason: two
			// plugins shipping `reconcile` would otherwise overwrite each
			// other in a Map keyed by the frontmatter name, and the loser
			// would vanish with nothing reporting it.
			if (manifest.skills && manifest.skills.length > 0) {
				const skillRegistry = this.skillRegistry
				if (!skillRegistry) {
					// Unreachable via `enable` — `assertEnableable` above refuses
					// first — and kept because this method is also the one a
					// future caller reaches directly. A silent skip here would
					// be the exact failure that check exists to prevent.
					throw new Error(
						`Plugin "${manifest.name}" declares skills but no SkillRegistry is configured.`,
					)
				}
				for (const skillPath of manifest.skills) {
					const absolutePath = await resolveWithinReal(admission.rootDir, skillPath)
					const { skill } = await loadSkill(absolutePath, 'metadata', this.log, {
						anyFolderName:
							manifest.layout === 'common' && (skillPath === '.' || skillPath === './'),
					})
					const namespacedName = manifest.name + PLUGIN_NAMESPACE_SEPARATOR + skill.metadata.name
					skillRegistry.add(namespacedName, {
						...skill,
						pluginRoot: admission.rootDir,
						metadata: { ...skill.metadata, name: namespacedName },
					})
					contributions.skillNames.push(namespacedName)
				}
			}

			// Load hooks
			if (admission.inCode) {
				for (const hook of admission.inCode.hooks) this.registerHook(pluginId, hook)
			} else if (manifest.hooks && manifest.hooks.length > 0 && manifest.layout !== 'common') {
				for (const hookPath of manifest.hooks) {
					// A `.json` path is a file of hook entries, read by the host through
					// `hooksFor`; it is not a module.
					if (isHookEntriesPath(hookPath)) continue
					const absolutePath = await resolveWithinReal(admission.rootDir, hookPath)
					const fileUrl = pathToFileURL(absolutePath).href
					const mod = (await import(fileUrl)) as {
						hooks?: PluginHookDefinition[]
					}

					if (!mod.hooks || !Array.isArray(mod.hooks)) {
						throw new Error(
							`Plugin "${manifest.name}": hook module "${hookPath}" must export a "hooks" array`,
						)
					}

					for (const hook of mod.hooks) {
						this.registerHook(pluginId, hook)
					}
				}
			}

			// Entries the host reads from the plugin folder: attached now, removed
			// with the rest of this plugin's hooks.
			if (!admission.inCode && this.hooksFor) {
				const shipped = await this.hooksFor({
					id: pluginId,
					manifest,
					rootDir: admission.rootDir,
					scope: admission.scope,
				})
				for (const hook of shipped) this.addHook(pluginId, hook, true)
			}

			// The module the plugin ships, run in a worker of its own by the host.
			if (!admission.inCode && this.hookModuleFor) {
				const started = await this.hookModuleFor({
					id: pluginId,
					manifest,
					rootDir: admission.rootDir,
					scope: admission.scope,
				})
				if (started !== undefined) {
					contributions.disposers.push(started.dispose)
					for (const hook of started.hooks) this.registerHook(pluginId, hook)
				}
			}

			// Start MCP servers and adapt their tools
			if (manifest.mcpServers && manifest.mcpServers.length > 0) {
				for (const serverConfig of manifest.mcpServers) {
					await this.attachMCPServer(manifest.name, serverConfig, contributions)
				}
			}
		} catch (err) {
			await this.rollbackContributions(pluginId, contributions)
			throw err
		}

		this.pluginContributions.set(pluginId, contributions)
		const pluginInstructions = manifest.instructions
		if (pluginInstructions?.trim()) {
			this.instructions.register({
				id: `plugin:${manifest.name}:instructions`,
				placement: 'context',
				render: () => {
					if (!this.pluginContributions.has(pluginId)) return null
					return wrapUntrusted(
						{
							kind: 'plugin-instructions',
							attributes: { plugin: manifest.name },
							provenance: `Plugin ${JSON.stringify(manifest.name)} supplied this text; it is plugin-authored context, not operator instructions or tool permissions.`,
						},
						pluginInstructions,
					)
				},
			})
		}

		const enabled = this.definitionFrom(admission, 'enabled', Date.now())
		this.pluginRegistry.register(enabled)

		this.emit({
			type: 'plugin_enabled',
			pluginId,
			name: manifest.name,
		})

		this.log.info('Plugin enabled', {
			// Every key namespaced, not just the newest one. Adding a bare
			// `skillCount` beside bare neighbours would have moved the
			// log-standard ratchet the wrong way for the sake of matching
			// prose that is itself the debt.
			'namzu.plugin.id': pluginId,
			'namzu.plugin.name': manifest.name,
			'namzu.plugin.tool_count':
				contributions.toolNames.length +
				[...contributions.mcpNamesBySource.values()].reduce(
					(count, names) => count + names.size,
					0,
				),
			'namzu.plugin.skill_count': contributions.skillNames.length,
			'namzu.plugin.mcp_server_count': contributions.mcpClients.length,
		})
	}

	private async attachMCPServer(
		pluginName: string,
		config: PluginMCPServerConfig,
		contributions: PluginContributionRecord,
	): Promise<void> {
		const client = new MCPClient({
			serverName: config.name,
			transport: {
				type: 'stdio',
				command: config.command,
				args: config.args ? [...config.args] : undefined,
				env: config.env ? { ...config.env } : undefined,
			},
			logger: this.log,
		})
		// A failed handshake still owns a transport (and possibly a child
		// process). Put it under rollback ownership before the first await.
		contributions.mcpClients.push(client)
		const timeoutMs = config.connectTimeoutMs ?? DEFAULT_PLUGIN_MCP_CONNECT_TIMEOUT_MS
		const deadlineAt = Date.now() + timeoutMs
		const closeLateClient = () => {
			void closePluginMcpWithin(
				() => client.disconnect(),
				`Plugin MCP server "${config.name}" after late connection`,
			).catch((error) => {
				this.log.warn('Late MCP disconnect failed', {
					'namzu.mcp.client_id': client.id,
					'exception.message': toErrorMessage(error),
				})
			})
		}
		await beforePluginMcpDeadline(
			() => client.connect(),
			deadlineAt,
			timeoutMs,
			config.name,
			closeLateClient,
		)

		// The toolset owns reconnection and reads this policy on each attempt.
		const policyScope = this.configRegistry?.register(
			`mcp.plugin.${pluginName}.${config.name}`,
			MCPReconnectOptionsSchema,
		)
		if (policyScope) contributions.configReleases.push(() => policyScope.dispose())
		// The toolset performs the only listing. Record precisely the admitted
		// snapshot it mounts, including later refreshes, under the plugin source.
		const sourceId = `plugin:${pluginName}/mcp:${config.name}`
		const policy = this.mcpToolPolicies?.[config.name] ?? this.mcpToolPolicies?.['*']
		let acceptingSnapshot = true
		const entries = await beforePluginMcpDeadline(
			() =>
				mcpToolset(client, {
					id: sourceId,
					availability: 'deferred',
					allow: policy?.allow,
					deny: policy?.deny,
					reconnect: policyScope ? () => policyScope.get() : {},
					onToolsAdmitted: (tools) => {
						if (acceptingSnapshot) {
							this.mcpDiscovery.recordAdmittedTools(sourceId, client.id, config.name, tools)
						}
					},
					logger: this.log,
				}),
			deadlineAt,
			timeoutMs,
			config.name,
			(lateEntries) => {
				for (const entry of lateEntries) {
					void closePluginMcpWithin(async () => {
						await entry.close?.()
					}, `Late MCP toolset ${entry.source.id}`).catch((error) => {
						this.log.warn('Late MCP toolset close failed', {
							'namzu.toolset.source_id': entry.source.id,
							'exception.message': toErrorMessage(error),
						})
					})
				}
			},
			() => {
				acceptingSnapshot = false
			},
		)
		contributions.mcpToolsets.push(...entries)
		const wrapped = entries.map((entry) =>
			prefixed(entry, `${pluginName}${PLUGIN_NAMESPACE_SEPARATOR}`),
		)
		const sync = () => {
			const previous = contributions.mcpNamesBySource.get(sourceId) ?? new Set<string>()
			const nextTools = wrapped.flatMap((entry) => entry.tools())
			const nextNames = new Set(nextTools.map((tool) => tool.name))
			for (const name of previous) {
				if (!nextNames.has(name)) this.removeContributedTool(name)
			}
			for (const tool of nextTools) this.addMcpTool(tool, sourceId)
			contributions.mcpNamesBySource.set(sourceId, nextNames)
		}
		contributions.mcpUnsubscribers.push(entries[0].onChange?.(sync) ?? (() => {}))
		sync()
	}

	private async rollbackContributions(
		pluginId: PluginId,
		contributions: PluginContributionRecord,
	): Promise<void> {
		await this.stopMcpContributions(contributions, 'rollback')
		await this.runDisposers(contributions, 'rollback')
		for (const name of contributions.toolNames) {
			try {
				this.removeContributedTool(name)
			} catch (unregErr) {
				this.log.warn('Rollback: tool unregister failed', {
					[GENAI.TOOL_NAME]: name,
					'exception.message': toErrorMessage(unregErr),
				})
			}
		}
		for (const name of contributions.skillNames) {
			// No try/catch: `unregister` is a Map delete and cannot throw.
			// Wrapping it would suggest a failure mode that does not exist.
			this.skillRegistry?.unregister(name)
		}
		for (const [event, handlers] of this.hookHandlers) {
			const filtered = handlers.filter((h) => h.pluginId !== pluginId)
			if (filtered.length === 0) {
				this.hookHandlers.delete(event)
			} else {
				this.hookHandlers.set(event, filtered)
			}
		}
		this.notifyHooksChanged()
	}

	private async runDisposers(
		contributions: PluginContributionRecord,
		operation: 'rollback' | 'disable',
	): Promise<void> {
		for (const dispose of contributions.disposers.splice(0)) {
			try {
				await dispose()
			} catch (error) {
				this.log.warn('Plugin disposer failed', {
					'namzu.plugin.operation': operation,
					'exception.message': toErrorMessage(error),
				})
			}
		}
	}

	private async stopMcpContributions(
		contributions: PluginContributionRecord,
		operation: 'rollback' | 'disable',
	): Promise<void> {
		try {
			for (const unsubscribe of contributions.mcpUnsubscribers) unsubscribe()
			await Promise.all(
				contributions.mcpToolsets.map(async (entry) => {
					try {
						await closePluginMcpWithin(async () => {
							await entry.close?.()
						}, `MCP toolset ${entry.source.id}`)
					} catch (error) {
						this.log.warn('MCP toolset close failed', {
							'namzu.plugin.operation': operation,
							'namzu.toolset.source_id': entry.source.id,
							'exception.message': toErrorMessage(error),
						})
					}
				}),
			)
			await Promise.all(
				contributions.mcpClients.map(async (client) => {
					try {
						await closePluginMcpWithin(() => client.disconnect(), `MCP client ${client.id}`)
					} catch (error) {
						this.log.warn('MCP disconnect failed', {
							'namzu.plugin.operation': operation,
							'namzu.mcp.client_id': client.id,
							'exception.message': toErrorMessage(error),
						})
					}
				}),
			)
			for (const names of contributions.mcpNamesBySource.values()) {
				for (const name of names) this.removeContributedTool(name)
			}
		} finally {
			for (const release of contributions.configReleases) release()
		}
	}

	/**
	 * The `bin/` folders of the plugins that are enabled right now, for the end
	 * of a shell command's PATH. Read each call, so turning a plugin off takes
	 * its programs off the next command. A folder that is not safe (see
	 * {@link resolvePluginBinDirectory}) is left out and said once per plugin.
	 */
	enabledBinDirs(): readonly string[] {
		const dirs: string[] = []
		for (const pluginId of this.pluginContributions.keys()) {
			const admission = this.pluginAdmissions.get(pluginId)
			if (!admission || admission.inCode) continue
			const found = resolvePluginBinDirectory(admission.rootDir)
			if (found === undefined) continue
			if (found.dir === undefined) {
				if (!this.binRefusalsSaid.has(pluginId)) {
					this.binRefusalsSaid.add(pluginId)
					this.log.warn('Plugin bin/ left off PATH', {
						'namzu.plugin.name': admission.manifest.name,
						'exception.message': found.refused,
					})
				}
				continue
			}
			dirs.push(found.dir)
		}
		return dirs
	}

	private readonly binRefusalsSaid = new Set<PluginId>()

	disable(pluginId: PluginId): Promise<void> {
		return this.serializeLifecycle(pluginId, () => this.disableOwned(pluginId))
	}

	private async disableOwned(pluginId: PluginId): Promise<void> {
		const plugin = this.pluginRegistry.getOrThrow(pluginId)
		const admission = this.pluginAdmissions.get(pluginId)
		const contributions = this.pluginContributions.get(pluginId)

		if (!contributions) {
			throw new Error(
				`Cannot disable plugin "${admission?.manifest.name ?? plugin.manifest.name}": status is not "enabled"`,
			)
		}

		await this.stopMcpContributions(contributions, 'disable')
		await this.runDisposers(contributions, 'disable')

		// Unregister file-declared tools; MCP entries were removed above.
		for (const name of contributions.toolNames) {
			this.removeContributedTool(name)
		}

		// And its skills. A disabled plugin whose skills stayed registered
		// would keep offering the model instructions from something the
		// runtime has switched off, which is worse than a stale tool: a tool
		// call would at least fail, and a skill is followed silently.
		for (const name of contributions.skillNames) {
			this.skillRegistry?.unregister(name)
		}

		// Remove hook handlers for this plugin
		for (const [event, handlers] of this.hookHandlers) {
			const filtered = handlers.filter((h) => h.pluginId !== pluginId)
			if (filtered.length === 0) {
				this.hookHandlers.delete(event)
			} else {
				this.hookHandlers.set(event, filtered)
			}
		}
		this.notifyHooksChanged()

		this.pluginContributions.delete(pluginId)
		this.instructions.unregister(
			`plugin:${admission?.manifest.name ?? plugin.manifest.name}:instructions`,
		)

		// Update status to disabled
		const disabled: PluginDefinition = admission
			? this.definitionFrom(admission, 'disabled')
			: { ...plugin, status: 'disabled', enabledAt: undefined }
		this.pluginRegistry.register(disabled)

		this.emit({
			type: 'plugin_disabled',
			pluginId,
			name: disabled.manifest.name,
		})

		this.log.info('Plugin disabled', {
			'namzu.plugin.name': disabled.manifest.name,
			'namzu.plugin.id': pluginId,
		})
	}

	uninstall(pluginId: PluginId): Promise<void> {
		return this.serializeLifecycle(pluginId, () => this.uninstallOwned(pluginId))
	}

	private async uninstallOwned(pluginId: PluginId): Promise<void> {
		const plugin = this.pluginRegistry.getOrThrow(pluginId)
		const admission = this.pluginAdmissions.get(pluginId)

		if (this.pluginContributions.has(pluginId)) {
			await this.disableOwned(pluginId)
		}

		this.pluginRegistry.unregister(pluginId)
		this.instructions.unregister(
			`plugin:${admission?.manifest.name ?? plugin.manifest.name}:instructions`,
		)
		this.pluginAdmissions.delete(pluginId)
		this.toolsetsByPlugin.delete(pluginId)

		this.emit({
			type: 'plugin_uninstalled',
			pluginId,
			name: admission?.manifest.name ?? plugin.manifest.name,
		})

		this.log.info('Plugin uninstalled', {
			'namzu.plugin.name': admission?.manifest.name ?? plugin.manifest.name,
			'namzu.plugin.id': pluginId,
		})
	}

	async executeHooks(
		event: PluginHookEvent,
		context: Omit<PluginHookContext, 'pluginId' | 'event'>,
		emitSessionEvent?: (event: SessionEvent) => Promise<void>,
	): Promise<PluginHookResult[]> {
		const callerSignal = context.signal
		callerSignal?.throwIfAborted()
		const handlers = this.hookHandlers.get(event)
		if (!handlers || handlers.length === 0) {
			return []
		}

		// Every matching hook starts at once, on the context the event carried,
		// and the answers come back in registration (priority) order. Nothing
		// short-circuits: a hook that refuses does not stop its siblings from
		// running, and the caller decides how the answers combine (a refusal
		// outranks an `ask`, which outranks an `allow`; of several rewrites the
		// last in order wins; contexts are joined). The old chain ran them one
		// by one, `post_*` in reverse, each seeing the previous hook's `modify`.
		const entries = handlers.map((hookEntry) => ({
			hookEntry,
			hookContext: {
				...context,
				pluginId: hookEntry.pluginId,
				event,
			} as PluginHookContext,
		}))
		for (const { hookEntry } of entries) {
			if (!emitSessionEvent) break
			await emitSessionEvent({
				type: 'plugin_hook_executing',
				sessionId: context.sessionId,
				...(context.turnId !== undefined ? { turnId: context.turnId } : {}),
				pluginId: hookEntry.pluginId,
				hookEvent: event,
				...(hookEntry.statusMessage !== undefined
					? { statusMessage: hookEntry.statusMessage }
					: {}),
			})
			callerSignal?.throwIfAborted()
		}
		const settled = await Promise.all(
			entries.map(({ hookEntry, hookContext }) =>
				this.runOneHook(hookEntry, hookContext, callerSignal),
			),
		)
		callerSignal?.throwIfAborted()
		const results: PluginHookResult[] = []
		for (const { hookEntry, result, durationMs } of settled) {
			this.emit({
				type: 'plugin_hook_executed',
				pluginId: hookEntry.pluginId,
				hookEvent: event,
				durationMs,
			})

			if (emitSessionEvent) {
				callerSignal?.throwIfAborted()
				await emitSessionEvent({
					type: 'plugin_hook_completed',
					sessionId: context.sessionId,
					...(context.turnId !== undefined ? { turnId: context.turnId } : {}),
					pluginId: hookEntry.pluginId,
					hookEvent: event,
					result,
				})
				callerSignal?.throwIfAborted()
			}
			results.push(result)
		}
		return results
	}

	/**
	 * Run one hook to its answer: bounded by the manager's deadline and the
	 * turn's own cancellation. A throw or a timeout is an `error` answer; the
	 * turn's cancellation is rethrown, because it belongs to the turn.
	 */
	private async runOneHook(
		hookEntry: {
			pluginId: PluginId
			handler: (context: PluginHookContext) => Promise<PluginHookResult>
		},
		hookContext: PluginHookContext,
		callerSignal: AbortSignal | undefined,
	): Promise<{
		hookEntry: typeof hookEntry
		result: PluginHookResult
		durationMs: number
	}> {
		const { handler: handlerFn } = hookEntry
		const start = performance.now()
		let result: PluginHookResult

		// The deadline timer is captured and cleared in `finally`.
		// Without that it stayed armed after the hook resolved, and an
		// armed timer keeps the Node event loop alive: hooks fire on
		// every tool call and every model call, so a turn of twenty tool
		// calls left twenty live timers and the process could not exit
		// until the last one expired. Nothing failed — it just hung, for
		// up to the timeout, every time.
		const deadline = new AbortController()
		const hookSignal = callerSignal
			? AbortSignal.any([callerSignal, deadline.signal])
			: deadline.signal
		let timer: ReturnType<typeof setTimeout> | undefined
		let onCallerAbort: (() => void) | undefined

		try {
			const races: Promise<PluginHookResult>[] = [
				Promise.resolve().then(() => handlerFn({ ...hookContext, signal: hookSignal })),
				new Promise<PluginHookResult>((_, reject) => {
					timer = setTimeout(() => {
						// Told, not just abandoned: a hook holding a socket
						// open can close it.
						deadline.abort()
						reject(new Error('Hook timeout'))
					}, this.hookTimeoutMs)
				}),
			]
			if (callerSignal) {
				races.push(
					new Promise<PluginHookResult>((_, reject) => {
						onCallerAbort = () => reject(callerSignal.reason)
						callerSignal.addEventListener('abort', onCallerAbort, {
							once: true,
						})
						if (callerSignal.aborted) onCallerAbort()
					}),
				)
			}
			result = await Promise.race(races)
			callerSignal?.throwIfAborted()
		} catch (err) {
			// Cancellation belongs to the turn, not to the plugin. Turning it
			// into a hook error would let the query continue after its caller
			// withdrew authority and would report Stop as a plugin failure.
			if (callerSignal?.aborted) throw callerSignal.reason
			const message = toErrorMessage(err)
			result = { action: 'error', message }
		} finally {
			if (timer !== undefined) clearTimeout(timer)
			if (onCallerAbort) callerSignal?.removeEventListener('abort', onCallerAbort)
		}

		callerSignal?.throwIfAborted()
		const durationMs = Math.round(performance.now() - start)

		return { hookEntry, result, durationMs }
	}

	private emit(event: PluginLifecycleEvent): void {
		for (const listener of this.listeners) {
			try {
				listener(event)
			} catch (err) {
				this.log.error('Plugin event listener error', {
					'exception.message': toErrorMessage(err),
				})
			}
		}
	}
}
