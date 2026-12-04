import {
	type HookModuleCapability,
	type PluginHookDefinition,
	PluginLifecycleManager,
	PluginRegistry,
	SHELL_HOOKS_PLUGIN_ID,
	SHELL_HOOK_EVENTS,
	type ShellHookOptions,
	SkillRegistry,
	attachShellHooks,
	createShellHook,
	discoverAllPluginDirs,
	hookModuleRecovery,
	loadPluginManifestWithFindings,
	locateHookModule,
	shellHookEntryLimitProblem,
	startHookModule,
	withHookModuleRecovery,
} from '@namzu/sdk'

import type { HooksSwitch } from '../../config/hook-layers.js'
import type { HookEntry, HooksConfig, PluginConfig, PluginScope } from '../../config/schema.js'
import { cliLogger } from '../../logging.js'
import { type PluginRemoteServer, remoteServersOfPlugin } from '../mcp/plugin-remote.js'
import { resolveNamzuHome } from '../state/home.js'
import { isTrusted } from '../trust/store.js'
import { recordLayerPath, setEnabledPlugin } from './enabled-records.js'
import { listMarkdownNames, resolvePluginFileDirs } from './files.js'
import { type SessionHookActivity, createSessionHookActivity } from './hook-activity.js'
import {
	type PluginHookProblem,
	dataDirOverlapsPlugin,
	pluginDataDir,
	readPluginHookEntriesOf,
} from './hook-entries.js'
import { createHookPathFilter } from './hook-path-filter.js'
import {
	currentEnabledAnswer,
	planInstalledPlugins,
	readInstalledManifest,
	sourcePolicyOf,
} from './installed-source.js'
import { isReservedPluginDir } from './records.js'
import { PluginSettingsStore } from './settings.js'

/**
 * How long a `session_end` hook may run when its entry sets no `timeoutMs`.
 * Closing a session waits for these hooks, so one that hangs would hold
 * `/exit` and the end of `namzu exec` for the ordinary ten minutes.
 */
export const SESSION_END_HOOK_TIMEOUT_MS = 5_000

/** The most a hook entry may run: the SDK's own cap on any hook deadline. */
const MAX_HOOK_TIMEOUT_MS = 10 * 60_000

/**
 * The longest a session close can spend in `session_end` hooks: the largest
 * deadline among the entries that are waited for (an `async` one is not), five
 * seconds for an entry that names none. Zero when there are none. A host that
 * stops waiting for the close must wait at least this long beyond its own
 * allowance for the rest of the close, or it leaves before the hook's deadline
 * can end the hook's process.
 */
export function sessionEndHookBudgetMs(hooks: HooksConfig | undefined): number {
	let longest = 0
	for (const entry of hooks?.session_end ?? []) {
		if ('async' in entry && entry.async === true) continue
		const own = entry.timeoutMs ?? SESSION_END_HOOK_TIMEOUT_MS
		longest = Math.max(longest, Math.min(MAX_HOOK_TIMEOUT_MS, Math.max(1, own)))
	}
	return longest
}

/** The one plain line that says a hook was ended at its deadline. */
export function hookTimeoutLine(info: {
	readonly event: string
	readonly hook: string
	readonly timeoutMs: number
}): string {
	const seconds = info.timeoutMs / 1000
	return `The ${info.event} hook \`${info.hook}\` did not finish within ${seconds} second${seconds === 1 ? '' : 's'} and was ended.`
}

/** One hook entry a plugin ships, as `/hooks` lists it. */
export interface PluginHookEntryView {
	/** The plugin's name. */
	readonly plugin: string
	readonly event: string
	readonly entry: HookEntry
	/** Set when a switch left it off; it is listed and does not run. */
	readonly off?: HooksSwitch
}

export interface CliPluginRuntime {
	readonly manager: PluginLifecycleManager
	/** What every shell hook of this session is run with; a skill's hooks use the same. */
	readonly hookOptions: ShellHookOptions
	readonly skills: SkillRegistry
	readonly pluginCount: number
	/** How long closing the session may spend in `session_end` hooks; see {@link sessionEndHookBudgetMs}. */
	readonly sessionEndBudgetMs: number
	/**
	 * What hooks do beside answering: the variables they set for later commands,
	 * the files they watch and the lines they gave for the person.
	 */
	readonly hookActivity: SessionHookActivity
	list(): readonly CliPluginInfo[]
	/**
	 * Installed plugins that were not loaded, with the reason, so a listing can
	 * say so. A plugin that fails never stops the others.
	 */
	installedProblems(): readonly { readonly id: string | undefined; readonly message: string }[]
	/** The JavaScript hooks plugins registered right now: the plugin's name and the event. */
	pluginHooks(): readonly { readonly plugin: string; readonly event: string }[]
	/** The hook entries (commands, addresses, prompts) enabled plugins ship, apart from their JavaScript hooks. */
	pluginHookEntries(): readonly PluginHookEntryView[]
	/** What could not be loaded from the hook entries plugins ship, with the plugin's name. */
	pluginHookProblems(): readonly (PluginHookProblem & {
		readonly plugin: string
	})[]
	/** The lines the launch says once about those problems; each call returns what is new. */
	takePluginHookWarnings(): string[]
	/**
	 * The remote tool servers of the installed plugins loaded here, on or off, with
	 * the ones that need setup. Nothing in the runtime connects to them: the
	 * session's remote host does, after the person's approval and while the plugin is on.
	 */
	remoteServers(): readonly PluginRemoteServer[]
	/** Whether the installed plugin with this id (`<plugin>@<marketplace>`) is on right now. */
	isInstalledOn(installId: string): boolean
	/** Called after a plugin was turned on or off in this session. Returns the unsubscribe. */
	onEnabledChange(listener: () => void): () => void
	setEnabled(name: string, enabled: boolean): Promise<void>
	rememberState(name: string): Promise<void>
	close(): Promise<void>
}

/** Public operator metadata only; never expose MCP environment or hook bodies. */
export interface CliPluginInfo {
	readonly name: string
	readonly version: string
	readonly description: string
	readonly scope: PluginScope
	readonly rootDir: string
	readonly status: string
	readonly startupEnabled?: boolean
	readonly startupError?: string
	readonly tools: readonly string[]
	readonly skills: readonly string[]
	readonly hookModules: readonly string[]
	/** How many shell, http or prompt hook entries the plugin ships, enabled or not. */
	readonly hookEntries?: number
	readonly mcpServers: readonly string[]
	/** Slash commands from the plugin's command folders, as typed (`<plugin>__<file>`). */
	readonly commands: readonly string[]
	/** Agent files from the plugin's agent folders, as named to the model. */
	readonly agents: readonly string[]
	/** `<plugin>@<marketplace>` of a plugin that was installed from a marketplace record. */
	readonly installId?: string
	/** The scope of the install record the plugin was loaded from. */
	readonly installScope?: 'user' | 'project' | 'local'
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

/**
 * Build the executable extension runtime owned by one agent session.
 *
 * The exact `enabled === true` check is the default-off boundary. Nothing in
 * the plugin directories is discovered, read, or imported on every other
 * value. Callers invoke this only after project trust has pinned `cwd`.
 *
 * No longer takes a tool registry to register into (plan.md v3 §7):
 * `PluginLifecycleManager` exposes one live file source per plugin and one
 * live MCP source per plugin server (`manager.toolsets`); a caller folds them into
 * its own `toolsets` array. The `skill` tool itself is the CALLER's concern
 * now too — this runtime only reports `skills.size` so the caller can decide
 * live whether to offer it, rather than this module owning a "who registered
 * it first" flag over a shared mutable registry.
 */
export async function createCliPluginRuntime(
	config: PluginConfig | undefined,
	cwd: string,
	/**
	 * Operator shell hooks. They ride the same lifecycle manager plugins use,
	 * so a session with hooks and no plugins still builds one — with nothing
	 * installed, and `pluginCount` honestly 0.
	 */
	hooks?: HooksConfig,
	/** What a hook's stdin says about the session; each is read at every hook run. */
	hookHost?: Pick<
		ShellHookOptions,
		| 'transcriptPath'
		| 'permissionMode'
		| 'judge'
		| 'mcpToolCall'
		| 'execute'
		| 'restrictVerdicts'
		| 'handlerTypes'
		| 'matcherForms'
	> & {
		/**
		 * Capabilities of `$` a hooks module may not declare (a host that runs its tools in a
		 * sandbox names the ones that reach the machine). Absent, nothing is refused.
		 */
		readonly refuseModuleCapabilities?: readonly HookModuleCapability[]
		/** The session now, for the hooks the host fires itself (`file_changed`, `cwd_changed`). */
		readonly sessionId?: () => string
	},
	/**
	 * What the host knows beyond the hook entries themselves.
	 *
	 * `keepForSkills`: a skill of this session carries hooks, which attach to
	 * the lifecycle manager when it is used, so the manager is built even when
	 * there are no plugins and no configured hooks.
	 *
	 * `hooksSwitch` is the switch limiting hooks to the organisation-managed file
	 * (`hooksManagedOnly`) or turning them off (`disableHooks`, `NAMZU_DISABLE_HOOKS`).
	 * Hook entries a plugin ships obey it: no plugin comes from the managed file,
	 * so under either they are read and listed but not attached. It is the same
	 * value the host hands the code that attaches a skill's and an agent file's
	 * hooks.
	 */
	host?: {
		readonly keepForSkills?: boolean
		readonly hooksSwitch?: HooksSwitch
		/**
		 * Whether `cwd` is a trusted folder. Only then are the folder's install
		 * records and its two settings files read. Absent: the trust list says.
		 */
		readonly projectTrusted?: boolean
	},
): Promise<CliPluginRuntime | undefined> {
	const pluginsEnabled = config?.enabled === true
	const launchDirs = config?.launchDirs ?? []
	const hookCount = hooks ? Object.values(hooks).reduce((n, list) => n + (list?.length ?? 0), 0) : 0
	if (
		!pluginsEnabled &&
		hookCount === 0 &&
		launchDirs.length === 0 &&
		host?.keepForSkills !== true
	) {
		return undefined
	}

	const log = cliLogger()
	const userRoot = resolveNamzuHome()
	const settings = new PluginSettingsStore(userRoot)
	const plugins = new PluginRegistry()
	const skills = new SkillRegistry(log)
	const { sessionId: currentSession, refuseModuleCapabilities, ...shellHost } = hookHost ?? {}
	const hookActivity = createSessionHookActivity({
		hooks,
		cwd,
		sessionId: currentSession ?? (() => ''),
	})
	const shellOptions: ShellHookOptions = {
		hookEnv: hookActivity.hookEnv,
		cwd,
		// The folder the session was started for, for a hook script to find its own files.
		projectDir: cwd,
		pathFilter: createHookPathFilter(cwd),
		log,
		defaultTimeoutMs: { session_end: SESSION_END_HOOK_TIMEOUT_MS },
		// Only the close of a session says so out loud: it is the one place
		// a person is left waiting with nothing on screen to explain it.
		onTimeout: (info) => {
			if (info.event === 'session_end') process.stderr.write(`${hookTimeoutLine(info)}\n`)
		},
		...shellHost,
	}
	// The hook entries each enabled plugin ships, read when it is enabled and
	// attached under the plugin's id, so disabling the plugin removes them.
	const shipped = new Map<
		string,
		{
			readonly name: string
			readonly entries: readonly {
				readonly event: string
				readonly entry: HookEntry
			}[]
			readonly problems: readonly PluginHookProblem[]
			readonly off?: HooksSwitch
		}
	>()
	const warningLines: string[] = []
	const hooksSwitch = host?.hooksSwitch
	// Installed plugins by the folder they run from, so their data lives under
	// `plugins/data/<id>/` and not under the hand-placed plugins' folders.
	const installedIdByRoot = new Map<string, string>()
	const dataDirOf = (plugin: {
		readonly name: string
		readonly scope: PluginScope
		readonly rootDir: string
	}): string => {
		const installedId = installedIdByRoot.get(plugin.rootDir)
		return pluginDataDir(userRoot, {
			...plugin,
			...(installedId !== undefined ? { installedId } : {}),
		})
	}
	const manager = new PluginLifecycleManager({
		pluginRegistry: plugins,
		skillRegistry: skills,
		scopeRoots: { project: cwd, user: userRoot },
		pathValues: ({ name, scope, rootDir }) => ({
			data: dataDirOf({ name, scope, rootDir }),
			project: cwd,
		}),
		log,
		...(config?.hookTimeoutMs !== undefined ? { hookTimeoutMs: config.hookTimeoutMs } : {}),
		// The hooks module a plugin in the common layout ships runs in a worker of its own, for as
		// long as the plugin is on. The same switch that leaves its hook entries listed and unattached
		// leaves its module unstarted; a module that cannot load is said once and runs nothing.
		hookModuleFor: async (plugin) => {
			if (plugin.manifest.layout !== 'common' || hooksSwitch !== undefined) return undefined
			const dataDir = pluginDataDir(userRoot, {
				name: plugin.manifest.name,
				scope: plugin.scope,
				rootDir: plugin.rootDir,
			})
			const located = locateHookModule(plugin.rootDir)
			// A module that is named but cannot start guards nothing, so the person is told rather than left to assume it does.
			if (located.kind === 'refused') {
				warningLines.push(
					withHookModuleRecovery(
						`Plugin ${plugin.manifest.name}: its hooks module is not loaded, so none of its hooks run: ${located.message}`,
						plugin.manifest.name,
					),
				)
				return undefined
			}
			if (located.kind !== 'found') return undefined
			if (dataDirOverlapsPlugin(dataDir, plugin.rootDir)) {
				warningLines.push(
					`Plugin ${plugin.manifest.name}: its hooks module is not loaded, so none of its hooks run: its data folder ${dataDir} would overlap the plugin's own folder. ${hookModuleRecovery(plugin.manifest.name)}`,
				)
				return undefined
			}
			const handle = await startHookModule({
				plugin: { name: plugin.manifest.name, root: plugin.rootDir, dataDir },
				entry: located.entry,
				projectDir: cwd,
				shell: shellOptions,
				...(refuseModuleCapabilities !== undefined
					? { refuseCapabilities: refuseModuleCapabilities }
					: {}),
				log,
				onUnload: (why) => warningLines.push(`Plugin ${plugin.manifest.name}: ${why}`),
			})
			return { hooks: handle.hooks, dispose: () => handle.dispose() }
		},
		hooksFor: (plugin): readonly PluginHookDefinition[] => {
			const read = readPluginHookEntriesOf(plugin)
			const name = plugin.manifest.name
			const dataDir = dataDirOf({ name, scope: plugin.scope, rootDir: plugin.rootDir })
			const problems = [...read.problems]
			let usable = true
			if (read.count > 0 && dataDirOverlapsPlugin(dataDir, plugin.rootDir)) {
				usable = false
				problems.push({
					severity: 'problem',
					code: 'hook-entries-invalid',
					file: name,
					message: `its data folder ${dataDir} would overlap the plugin's own folder, so its hook entries are not attached.`,
				})
			}
			// A host's limits on entry types and matcher forms: an entry over them is
			// reported by name and not attached; the plugin's other entries still are.
			const entries = SHELL_HOOK_EVENTS.flatMap((event) =>
				(read.hooks[event] ?? []).map((entry) => ({
					event: event as string,
					entry,
				})),
			).filter(({ event, entry }) => {
				const why = shellHookEntryLimitProblem(entry, shellOptions)
				if (why === undefined) return true
				problems.push({
					severity: 'problem',
					code: 'hook-entries-invalid',
					file: name,
					message: `${event}: ${why}`,
				})
				return false
			})
			shipped.set(plugin.id, {
				name,
				entries,
				problems,
				...(hooksSwitch !== undefined ? { off: hooksSwitch } : {}),
			})
			for (const problem of problems) {
				warningLines.push(
					`${problem.severity === 'problem' ? 'Hook problem' : 'Hook note'} in plugin ${name}, ${problem.file}: ${problem.message}`,
				)
			}
			// A switch someone set is honoured: the entries are read and listed, and none runs.
			if (hooksSwitch !== undefined || !usable) return []
			const options: ShellHookOptions = {
				...shellOptions,
				plugin: {
					root: plugin.rootDir,
					dataDir,
					...(plugin.manifest.layout === 'common' ? { layout: 'common' as const } : {}),
				},
			}
			return entries.map(({ event, entry }) =>
				createShellHook(event as (typeof SHELL_HOOK_EVENTS)[number], entry, options),
			)
		},
	})
	// The watcher and the variables file need the manager; the manager's hooks need the file.
	hookActivity.attach(manager)
	if (hooks && hookCount > 0) {
		// An operator entry over the host's limits is named and left off; the rest attach.
		const allowed: Record<string, HookEntry[]> = {}
		for (const [event, list] of Object.entries(hooks as Record<string, readonly HookEntry[]>)) {
			if (!Array.isArray(list)) continue
			allowed[event] = list.filter((entry) => {
				const why = shellHookEntryLimitProblem(entry, shellOptions)
				if (why === undefined) return true
				warningLines.push(`Hook problem in your hooks, ${event}: ${why}`)
				return false
			})
		}
		attachShellHooks(manager, allowed as unknown as HooksConfig, shellOptions)
	}
	const allowedScopes = config?.allowedScopes ?? (['project', 'user'] as const)
	const discovered = pluginsEnabled
		? await discoverAllPluginDirs(cwd, {
				enabled: true,
				autoDiscovery: config?.autoDiscovery ?? true,
				allowedScopes,
				userRoot,
				log,
			})
		: { project: [], user: [] }
	// The folders under `plugins/` that hold Namzu's own state are not plugins to scan.
	discovered.user = discovered.user.filter((dir) => {
		if (!isReservedPluginDir(userRoot, dir)) return true
		// Discovery only lists folders that hold a plugin manifest, so this one was meant as a plugin.
		warningLines.push(
			`The folder ${dir} holds a plugin but is named for Namzu's own plugin state, so it was not loaded. Rename the folder to load it.`,
		)
		return false
	})
	const installed: Awaited<ReturnType<PluginLifecycleManager['install']>>[] = []
	const installedInfo = new Map<string, { id: string; scope: 'user' | 'project' | 'local' }>()
	const installedSkipped: { id: string | undefined; message: string }[] = []
	const remoteServers: PluginRemoteServer[] = []
	const enabledListeners = new Set<() => void>()
	// What the common plugin layout reader left out or refused, said once per plugin.
	const noteLayoutFindings = (
		plugin: Awaited<ReturnType<PluginLifecycleManager['install']>>,
	): void => {
		for (const finding of manager.layoutFindings(plugin.id)) {
			// A remote server waits for the person's approval; that is listed, not a warning.
			if (finding.code === 'mcp-server-remote') continue
			if (finding.level === 'notUsed' || finding.level === 'refused') {
				warningLines.push(`Plugin ${plugin.manifest.name}: ${finding.message}`)
			}
		}
	}

	const isLayoutRefusal = (error: unknown): boolean =>
		error instanceof Error && error.name === 'PluginLayoutRefusedError'

	let projectTrusted = host?.projectTrusted
	const folderIsTrusted = (): boolean => {
		if (projectTrusted === undefined) {
			try {
				projectTrusted = isTrusted(cwd)
			} catch {
				projectTrusted = false
			}
		}
		return projectTrusted
	}
	/**
	 * The third source: plugins with an install record. One that cannot load (a
	 * changed file, a refused manifest, a name already used, a missing folder) is
	 * reported and skipped; the others load.
	 */
	const loadInstalledPlugins = async (): Promise<void> => {
		const plan = planInstalledPlugins({
			home: userRoot,
			cwd,
			projectTrusted: folderIsTrusted(),
			allowedScopes,
			policy: sourcePolicyOf(config),
		})
		for (const problem of plan.problems) {
			warningLines.push(problem.message)
			installedSkipped.push(problem)
		}
		if (plan.candidates.length === 0) return
		// A `--plugin-dir` folder wins a name over an installed plugin.
		const launchNames = new Set<string>()
		for (const dir of launchDirs) {
			try {
				launchNames.add((await loadPluginManifestWithFindings(dir)).manifest.name)
			} catch {
				// Reported when that folder itself is loaded below.
			}
		}
		for (const candidate of plan.candidates) {
			const skip = (reason: string): void => {
				const text = `${candidate.id} was not loaded: ${reason}`
				warningLines.push(text)
				installedSkipped.push({ id: candidate.id, message: text })
			}
			if (launchNames.has(candidate.name) || plugins.findByName(candidate.name)) {
				skip(`the name "${candidate.name}" is already used by another plugin.`)
				continue
			}
			installedIdByRoot.set(candidate.installPath, candidate.id)
			let plugin: (typeof installed)[number]
			try {
				const read = await readInstalledManifest(candidate, {
					home: userRoot,
					cwd,
					installedNames: new Set(plugins.getAll().map((p) => p.manifest.name)),
				})
				const manifestSource = read.manifest ? { manifest: read.manifest } : undefined
				const findings = read.findings
				plugin = await manager.install(candidate.installPath, candidate.scope, {
					authorityRoot: candidate.installPath,
					...(manifestSource ? { manifestSource } : {}),
				})
				for (const finding of findings) {
					if (finding.code === 'mcp-server-remote') continue
					if (finding.level === 'notUsed' || finding.level === 'refused')
						warningLines.push(`Plugin ${plugin.manifest.name}: ${finding.message}`)
				}
				remoteServers.push(
					...remoteServersOfPlugin(
						{ id: candidate.id, name: candidate.name },
						plugin.manifest,
						findings,
					),
				)
			} catch (error) {
				installedIdByRoot.delete(candidate.installPath)
				skip(message(error))
				continue
			}
			installed.push(plugin)
			installedInfo.set(plugin.id, { id: candidate.id, scope: candidate.record.scope })
			noteLayoutFindings(plugin)
			if (candidate.answer.on) {
				try {
					await manager.enable(plugin.id)
				} catch (error) {
					skip(`it could not be turned on (${message(error)}).`)
				}
			}
		}
	}

	try {
		for (const scope of allowedScopes) {
			const dirs = [...discovered[scope]].sort((a, b) => a.localeCompare(b))
			for (const dir of dirs) {
				let plugin: (typeof installed)[number]
				try {
					plugin = await manager.install(dir, scope as PluginScope)
				} catch (error) {
					// A folder in the common plugin layout that is refused is reported;
					// the other plugins still load.
					if (isLayoutRefusal(error)) {
						warningLines.push(message(error))
						continue
					}
					throw error
				}
				installed.push(plugin)
				noteLayoutFindings(plugin)
				// A project plugin the person never turned on stays off: the folder
				// came with the repository, and enabling it would run its code.
				const enabled = settings.read(
					{ rootDir: plugin.rootDir, name: plugin.manifest.name },
					scope !== 'project',
				)
				if (enabled) await manager.enable(plugin.id)
			}
		}
		if (pluginsEnabled) await loadInstalledPlugins()
		// Folders named on the command line: each is its own authority, loaded
		// without `plugins.enabled`, and a plugin already found above keeps its
		// place.
		for (const dir of launchDirs) {
			const plugin = await manager.install(dir, 'user', { authorityRoot: dir })
			installed.push(plugin)
			noteLayoutFindings(plugin)
			const enabled = settings.read({
				rootDir: plugin.rootDir,
				name: plugin.manifest.name,
			})
			if (enabled) await manager.enable(plugin.id)
		}
	} catch (error) {
		const cleanupErrors: unknown[] = []
		for (const plugin of [...installed].reverse()) {
			try {
				await manager.uninstall(plugin.id)
			} catch (cleanupError) {
				cleanupErrors.push(cleanupError)
			}
		}
		const cleanupSuffix =
			cleanupErrors.length === 0
				? ''
				: ` Cleanup also failed: ${cleanupErrors.map(message).join('; ')}`
		throw new Error(`Plugin runtime could not start: ${message(error)}.${cleanupSuffix}`, {
			cause: error,
		})
	}

	let closePromise: Promise<void> | undefined
	let closed = false
	let mutation: Promise<void> | undefined
	const contributedToolNames = (prefix: string): string[] =>
		manager.toolsets
			.flatMap((ts) => ts.tools())
			.map((tool) => tool.name)
			.filter((name) => name.startsWith(prefix))
			.sort()
	return {
		manager,
		hookOptions: shellOptions,
		skills,
		pluginCount: installed.length,
		sessionEndBudgetMs: sessionEndHookBudgetMs(hooks),
		hookActivity,
		pluginHookEntries: () =>
			plugins
				.getAll()
				.filter((plugin) => plugin.status === 'enabled')
				.flatMap((plugin) => {
					const state = shipped.get(plugin.id)
					return (state?.entries ?? []).map(({ event, entry }) => ({
						plugin: state?.name ?? plugin.manifest.name,
						event,
						entry,
						...(state?.off !== undefined ? { off: state.off } : {}),
					}))
				}),
		pluginHookProblems: () =>
			plugins
				.getAll()
				.filter((plugin) => plugin.status === 'enabled')
				.flatMap((plugin) =>
					(shipped.get(plugin.id)?.problems ?? []).map((problem) => ({
						...problem,
						plugin: plugin.manifest.name,
					})),
				),
		takePluginHookWarnings: () => warningLines.splice(0),
		installedProblems: () => installedSkipped,
		pluginHooks: () =>
			manager
				.listHooks()
				.filter((hook) => hook.pluginId !== SHELL_HOOKS_PLUGIN_ID && hook.shell !== true)
				.map((hook) => ({
					plugin: plugins.get(hook.pluginId)?.manifest.name ?? String(hook.pluginId),
					event: hook.event,
				})),
		list: () =>
			plugins
				.getAll()
				.map((plugin) => {
					const prefix = `${plugin.manifest.name}__`
					let startupEnabled: boolean | undefined
					let startupError: string | undefined
					const from = installedInfo.get(plugin.id)
					try {
						startupEnabled = from
							? currentEnabledAnswer(
									{ home: userRoot, cwd, projectTrusted: folderIsTrusted() },
									from.id,
								).on
							: settings.read(
									{ rootDir: plugin.rootDir, name: plugin.manifest.name },
									plugin.scope !== 'project',
								)
					} catch (error) {
						startupError = message(error)
					}
					return {
						name: plugin.manifest.name,
						version: plugin.manifest.version,
						description: plugin.manifest.description,
						scope: plugin.scope,
						rootDir: plugin.rootDir,
						status: plugin.status === 'installed' ? 'disabled' : plugin.status,
						...(startupEnabled !== undefined ? { startupEnabled } : {}),
						...(startupError ? { startupError } : {}),
						tools: contributedToolNames(prefix),
						skills: skills
							.list()
							.map((skill) => skill.metadata.name)
							.filter((name) => name.startsWith(prefix))
							.sort(),
						hookModules: [
							...(plugin.manifest.hooks ?? []).filter(
								(path) => !path.toLowerCase().endsWith('.json'),
							),
							...(plugin.manifest.layout === 'common'
								? (() => {
										const located = locateHookModule(plugin.rootDir)
										return located.kind === 'found' ? [located.entry] : []
									})()
								: []),
						],
						hookEntries: readPluginHookEntriesOf(plugin).count,
						mcpServers: (plugin.manifest.mcpServers ?? []).map((server) => server.name),
						...(from ? { installId: from.id, installScope: from.scope } : {}),
						commands: resolvePluginFileDirs(
							plugin.manifest.name,
							plugin.rootDir,
							plugin.manifest.commands,
						).dirs.flatMap((source) =>
							listMarkdownNames(source.dir, source.only).map((file) => `${prefix}${file}`),
						),
						agents: resolvePluginFileDirs(
							plugin.manifest.name,
							plugin.rootDir,
							plugin.manifest.agents,
						).dirs.flatMap((source) =>
							listMarkdownNames(source.dir, source.only).map((file) => `${prefix}${file}`),
						),
					}
				})
				.sort((a, b) => a.name.localeCompare(b.name)),
		async setEnabled(name, enabled) {
			if (closed) throw new Error('Plugin runtime is closed.')
			if (mutation) throw new Error('Another plugin change is in progress.')
			const plugin = plugins.findByName(name)
			if (!plugin) throw new Error(`Plugin "${name}" is not loaded in this session.`)
			if (
				(enabled && plugin.status === 'enabled') ||
				(!enabled && (plugin.status === 'disabled' || plugin.status === 'installed'))
			)
				return
			mutation = enabled ? manager.enable(plugin.id) : manager.disable(plugin.id)
			try {
				await mutation
			} finally {
				mutation = undefined
			}
			for (const listener of [...enabledListeners]) listener()
		},
		remoteServers: () => remoteServers,
		isInstalledOn(installId) {
			for (const plugin of plugins.getAll()) {
				if (installedInfo.get(plugin.id)?.id === installId) return plugin.status === 'enabled'
			}
			return false
		},
		onEnabledChange(listener) {
			enabledListeners.add(listener)
			return () => enabledListeners.delete(listener)
		},
		async rememberState(name) {
			if (closed) throw new Error('Plugin runtime is closed.')
			if (mutation) throw new Error('Another plugin change is in progress.')
			const plugin = plugins.findByName(name)
			if (!plugin) throw new Error(`Plugin "${name}" is not loaded in this session.`)
			if (!['enabled', 'disabled', 'installed'].includes(plugin.status)) {
				throw new Error('Resolve the plugin error before remembering its state.')
			}
			const enabled = plugin.status === 'enabled'
			const from = installedInfo.get(plugin.id)
			if (from) {
				// A recorded yes for an installed plugin: the user's own file for a user
				// install, this computer's file for the folder otherwise, so a shared
				// file is never edited by a toggle.
				const layer = from.scope === 'user' ? 'user' : 'local'
				setEnabledPlugin(
					recordLayerPath(layer, { home: userRoot, cwd }),
					userRoot,
					from.id,
					enabled,
				)
				// This computer's file for the folder outranks the shared and the user
				// file, so a yes or no left there still decides: write it there too.
				if (
					layer === 'user' &&
					currentEnabledAnswer({ home: userRoot, cwd, projectTrusted: folderIsTrusted() }, from.id)
						.on !== enabled
				) {
					setEnabledPlugin(
						recordLayerPath('local', { home: userRoot, cwd }),
						userRoot,
						from.id,
						enabled,
					)
				}
				return
			}
			settings.write({ rootDir: plugin.rootDir, name }, enabled)
		},
		close() {
			if (closePromise) return closePromise
			closed = true
			closePromise = (async () => {
				hookActivity.close()
				if (mutation) await mutation.catch(() => {})
				const errors: unknown[] = []
				for (const plugin of [...installed].reverse()) {
					try {
						await manager.uninstall(plugin.id)
					} catch (error) {
						errors.push(error)
					}
				}
				if (errors.length > 0) {
					throw new AggregateError(errors, 'One or more plugins could not be uninstalled.')
				}
			})()
			return closePromise
		},
	}
}
