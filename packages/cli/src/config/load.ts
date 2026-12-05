/**
 * Config cascade and runtime admission for @namzu/cli.
 *
 * Resolution order (highest priority first):
 *   1. CLI flags (handled by Commander, merged in `cli.ts`)
 *   2. Environment variables prefixed `NAMZU_`
 *   3. Local config: `./.namzu/settings.local.json`, this computer's file for
 *      the project, which git ignores; where "don't ask again" answers are
 *      written. `./namzu.config.local.json`, its earlier name, is read under it
 *      until a session moves it (see `project-files.ts`)
 *   4. Project config: `./.namzu/settings.json` over `./namzu.config.json`,
 *      the project's shared files; both are read
 *   5. User config: `$NAMZU_HOME/config.yaml` (`~/.namzu/config.yaml` by default)
 *   6. Built-in defaults from `schema.ts`
 *
 * This module owns steps 2–6. CLI-flag merging happens in `cli.ts`, where
 * Commander knows what was explicitly set rather than merely defaulted.
 *
 * A file that is not there contributes nothing, and that is a default. A file
 * that IS there and cannot be read throws {@link ConfigLoadError} — this loader
 * has no way to say "some of your settings", and will not pretend the ones it
 * failed to read were never written.
 *
 * A source Namzu can parse but whose known key carries an invalid value throws
 * {@link ConfigValueError}. Absence, syntax failure, and semantic rejection are
 * three different states and none is represented by another.
 */

import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
	GOAL_GATE_MAX_ENTRIES,
	RENAMED_PLUGIN_HOOK_EVENTS,
	type ReasoningEffort,
	SHELL_HOOK_EVENTS,
	isPluginFolderVariable,
	parseGoalGateEntry,
	referencedVariables,
	resolveAutoCompactWindowSetting,
	shellHookEnvProblems,
} from '@namzu/sdk'
import { readSwitch } from '../integrations/auto-update/policy.js'
import { parseAutoCompactPercent } from '../integrations/compaction/auto-compact-switch.js'
import { resolveDecisionShorthand } from '../integrations/decision/connection.js'
import { LOCAL_MCP_KEY } from '../integrations/mcp/user-config.js'
import { type PolicyEntry, policyEntryProblem } from '../integrations/plugins/fetch/policy.js'
import { ALL_PROVIDER_IDS } from '../integrations/providers/registry.js'
import { canonicalProjectPath } from '../permissions/canonical-project.js'
import { permissionCheckProblem } from '../permissions/checks.js'
import { compilePermissions } from '../permissions/rules.js'
import { parsePrefix } from '../workspaces/prefix.js'

import { parse as yamlParse } from 'yaml'
import { parseCustomEndpoints } from './custom-endpoints.js'
import { configFilePolicy } from './file-policy.js'

import { REASONING_EFFORT_LEVELS } from '../commands/effort-levels.js'
import { splitProjectMcpServers } from '../integrations/mcp/project-approval.js'
import type { McpServersConfig } from '../integrations/mcp/servers.js'
import {
	McpServerFileError,
	PROJECT_MCP_FILE,
	readMcpServerFile,
	strictServerProblem,
} from '../integrations/mcp/shared-file.js'
import { resolveNamzuHome } from '../integrations/state/home.js'
import { isWorkflowSizeGuideline } from '../integrations/workflows/size.js'
import { isFormatName } from '../output/index.js'
import {
	type BrowserSiteLevel,
	canonicalBrowserSiteKey,
	isBrowserSiteLevel,
	narrower,
} from '../permissions/browser-sites.js'
import type { PermissionChecksConfig } from '../permissions/checks.js'
import { foldRuleLists } from '../permissions/rule-strings.js'
import {
	type PermissionsConfig,
	bindPermissionTableToSource,
	mergePermissionTables,
} from '../permissions/rules.js'
import {
	type SettingsAuthority,
	mergePermissionSettings,
	permissionSettingsProblem,
	splitPermissionsTable,
} from '../permissions/settings.js'
import { homePath } from '../tui/person-terms.js'
import { THEME_NAMES, parseThemeSetting } from '../tui/theme-palettes.js'
import {
	COMPOSER_TRIGGER_IDS,
	COMPOSER_TRIGGER_LANGUAGES,
	mergeComposerTriggers,
} from './composer-triggers.js'
import {
	CUSTOMISATION_SURFACES,
	type CustomisationLockSetting,
	type CustomisationSurface,
	lockedSurfacesOf,
	recordCustomisationLock,
} from './customisation-lock.js'
import { configMetadataLiteral } from './debug.js'
import {
	hookEventForKey,
	isHookGroup,
	isMeantAsGroup,
	looksLikeWrittenEvent,
	readHookGroup,
	unknownEventMessage,
	unreadableElement,
} from './hook-common-shape.js'
import { type HookLayer, assembleHooks } from './hook-layers.js'
import {
	MAX_LEARNING_TOKENS,
	MIN_LEARNING_TOKENS,
	mergeLearningGenerator,
} from './learning-generator.js'
import { positiveTokenCount } from './model-environment.js'
import {
	type FolderConfigFile,
	allLocalConfigFiles,
	folderFileRoot,
	isFolderConfigPath,
	localConfigFiles,
	projectConfigFiles,
} from './project-files.js'
import type {
	BrowserConfig,
	CodeAnalysisConfig,
	CompactionCliConfig,
	ComposerTriggerArming,
	ComposerTriggerId,
	ComposerTriggerLanguage,
	ComputerUseConfig,
	DecisionPointId,
	DecisionPointMode,
	DecisionPointsConfig,
	GoalCliConfig,
	HandBackCliConfig,
	OtlpExportConfig,
	PluginConfig,
	ProfileConfig,
	ProfilesConfig,
	RoutingConfig,
	RoutingTarget,
	SandboxConfig,
	SessionExportRedactorName,
	TerminalNotificationEvent,
	TuiConfig,
	TurnLimitsConfig,
	UpdateChannel,
	UpdatesConfig,
	WorkflowCliConfig,
	WorktreesCliConfig,
} from './schema.js'
import {
	DECISION_POINT_IDS,
	DEFAULT_CONFIG,
	type HookEntry,
	type HooksConfig,
	LEGACY_DECISION_POINT_NAMES,
	type NamzuCliConfig,
	SKILL_OVERRIDE_STATES,
	type SkillOverride,
	type WebConfig,
} from './schema.js'
import { envEntryProblem, mergeEnvLayer } from './settings-env.js'
import {
	TOOL_RESULT_SCREEN_NAMES,
	TOOL_RESULT_SCREEN_OPTION_KEYS,
	type ToolResultScreenConfig,
	isToolResultScreenName,
} from './tool-result-screens.js'
import {
	WORKTREE_BASE_REFS,
	branchPrefixProblem,
	sparseFolderProblem,
	symlinkDirectoryProblem,
	worktreeLocationShapeProblem,
} from './worktree-settings.js'

export interface LoadConfigOptions {
	readonly strictConfig?: boolean
	readonly ignoreUserConfig?: boolean
	/** Override the user's home dir (testing). */
	readonly home?: string
	/** Override the project root (testing or non-cwd execution). */
	readonly cwd?: string
	/** Replacement env source (testing). */
	readonly env?: NodeJS.ProcessEnv
	/**
	 * Which profile to apply, if any.
	 *
	 * A name that no file declares is an ERROR rather than a no-op. Someone
	 * who typed `--profile revew` is running under settings they did not
	 * choose, and every reading of the turn after that is wrong; the cost of
	 * refusing is one retyped word.
	 */
	readonly profile?: string
	/** Overridable for tests; defaults to {@link MANAGED_CONFIG_PATH}. */
	readonly managedPath?: string
	/**
	 * Settings this launch carries on the command line (`--bare`, `--settings`),
	 * lowest first. Each is a layer above the environment and below the managed
	 * file, already checked by `launchSettingsLayer`.
	 */
	readonly launchLayers?: readonly LaunchSettingsLayer[]
}

/** One command-line settings layer: the settings, and the name shown where a value's source is. */
export interface LaunchSettingsLayer {
	readonly label: string
	readonly config: MutableConfig
}

/**
 * Read the keys of one launch layer the way a config file's are read, after
 * refusing a key no setting has: a file lets an unknown key pass so an older
 * Namzu can read a newer file, but a layer typed on the command line is
 * checked now, so a misspelling is not a silent no-op.
 */
export function launchSettingsLayer(
	label: string,
	raw: unknown,
	strict = false,
): LaunchSettingsLayer {
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
		throw new ConfigLoadError(
			label,
			`${label} must be a set of named settings, not ${raw === null ? 'nothing' : describe(raw)}.`,
			{ complete: true },
		)
	const unknown = Object.keys(raw).filter((key) => !CONFIG_KEYS.includes(key))
	if (unknown.length > 0)
		throw new ConfigLoadError(
			label,
			`${label} has ${unknown.length === 1 ? 'a setting' : 'settings'} Namzu does not know: ${unknown.join(', ')}.`,
			{ complete: true },
		)
	return {
		label,
		config: sanitize(raw, { kind: 'file', path: label, ...(strict ? { strict } : {}) }),
	}
}

/**
 * Under the managed `plugins.disableLaunchSources` switch, a launch layer may not add tool
 * servers for one run: `--settings` would otherwise do what `--mcp-config` is refused for.
 * `plugins.launchDirs` is not a setting a layer can carry, so `--plugin-dir` has no such route.
 */
function refuseLaunchAdditions(layer: LaunchSettingsLayer, refuse: boolean): MutableConfig {
	if (!refuse) return layer.config
	if (layer.config.mcpServers && Object.keys(layer.config.mcpServers).length > 0)
		throw new ConfigLoadError(
			layer.label,
			`${layer.label} cannot add tool servers (mcpServers): that is turned off by your organization settings.`,
			{ complete: true },
		)
	return layer.config
}

/**
 * A machine-wide config that wins the cascade.
 *
 * It exists for the case where the person running namzu is not the person
 * deciding what it may do — a shared build machine, a managed workstation.
 * Applied LAST, so it beats the project file and the environment both, which
 * is the only ordering that makes it worth having.
 *
 * **Its guarantee is the file system's and nothing more.** namzu does not
 * verify a signature, does not check an owner, and cannot tell an
 * administrator's file from one the user wrote there. What stops a user
 * editing it is that the path needs privileges they do not have, on a machine
 * somebody configured that way. That is a real control and a narrow one, and
 * stating it precisely is the difference between a security boundary and the
 * appearance of one.
 *
 * Absent on almost every machine, which is the expected case and not an error.
 */
export const MANAGED_CONFIG_PATH =
	process.platform === 'win32'
		? join(process.env.PROGRAMDATA ?? 'C:\\ProgramData', 'namzu', 'config.json')
		: '/etc/namzu/config.json'

/**
 * A config value's source, one variant per cascade layer.
 *
 * `variable` on the `env` branch names which `NAMZU_*` variable actually won
 * — not just that env won — because two fields can each be read from a
 * different variable and "env" alone would not tell an operator which one to
 * change. `path` on the file branches is the resolved path actually read,
 * matching what `ConfigLoadError.path` would have named had that file failed
 * to parse instead of merging cleanly.
 */
export type ConfigSource =
	| { readonly kind: 'default' }
	| { readonly kind: 'user-file'; readonly path: string }
	| { readonly kind: 'project-file'; readonly path: string }
	/** The project's git-ignored local file, over the project files; see `project-files.ts`. */
	| { readonly kind: 'local-file'; readonly path: string }
	/**
	 * A selected profile, and the file it was declared in.
	 *
	 * Both are named because neither alone answers the question an operator
	 * asks here. "profile" does not say which file to open, and the path does
	 * not say which of that file's profiles is in force.
	 */
	| {
			readonly kind: 'profile'
			readonly name: string
			readonly path: string
			/** Set when the declaring file is the repository's (project or local file). */
			readonly repository?: true
	  }
	| { readonly kind: 'env'; readonly variable: string }
	/** A machine-wide file that wins the cascade; see `MANAGED_CONFIG_PATH`. */
	| { readonly kind: 'managed'; readonly path: string }
	/** A setting given on this launch's command line: `--bare` or `--settings`. */
	| { readonly kind: 'launch'; readonly label: string }

/**
 * Which `ConfigSource` won each key of the resolved config.
 *
 * A key absent from this map means no source set it, and that is different
 * from `{ kind: 'default' }`: `DEFAULT_CONFIG` does not carry every field
 * (`sandbox` has none), and fabricating a default source for a key nothing
 * actually defaulted would misreport a field as set when it is not.
 */
export type ConfigProvenance = {
	readonly [K in keyof NamzuCliConfig]?: ConfigSource
}

/**
 * `loadConfig` plus the record of who won each key.
 *
 * A second entry point rather than widening `loadConfig` itself:
 * `loadConfig` is exported from `../index.js` for embedded consumers, and
 * `(opts?: LoadConfigOptions) => NamzuCliConfig` is a signature something out
 * there may already depend on. `loadConfig` below is now defined in terms of
 * this function precisely so the two cannot drift apart — there is one merge
 * to reason about, not two copies of the same precedence logic kept in sync
 * by hand.
 */
export function loadConfigWithProvenance(opts: LoadConfigOptions = {}): {
	config: NamzuCliConfig
	provenance: ConfigProvenance
} {
	return resolveConfigWithProvenance(opts, {
		includeProject: true,
		deferUnknownProfile: false,
	})
}

/**
 * Resolve only process/user/managed authority before a project is trusted.
 *
 * Internal CLI seam: deliberately not re-exported from the package root. A
 * selected profile may be declared by the project layer, so an otherwise
 * unknown profile is deferred until the trusted, full resolution pass.
 */
export function loadBootstrapConfigWithProvenance(opts: LoadConfigOptions = {}): {
	config: NamzuCliConfig
	provenance: ConfigProvenance
} {
	return resolveConfigWithProvenance(opts, {
		includeProject: false,
		deferUnknownProfile: true,
	})
}

function resolveConfigWithProvenance(
	opts: LoadConfigOptions,
	mode: {
		readonly includeProject: boolean
		readonly deferUnknownProfile: boolean
	},
): {
	config: NamzuCliConfig
	provenance: ConfigProvenance
} {
	const cwd = opts.cwd ?? process.cwd()
	const env = opts.env ?? process.env

	const userPath = join(
		resolveNamzuHome({ ...(opts.home ? { home: opts.home } : {}), env }),
		'config.yaml',
	)
	const projectFiles = projectConfigFiles(cwd)
	// Telling a moved copy from a second file reads both, so it waits for trust like every read.
	const localFiles = mode.includeProject ? localConfigFiles(cwd) : allLocalConfigFiles(cwd)
	const sharedMcpPath = resolve(cwd, PROJECT_MCP_FILE)

	const managedPath = opts.managedPath ?? MANAGED_CONFIG_PATH

	// `decision: true` is the shorthand for the decision model the person connected from the
	// terminal: it becomes that connection's block, or nothing when none is connected (the
	// terminal then offers the connect flow). Only the user's own file can say it.
	let localServers: McpServersConfig | undefined
	const policy = configFilePolicy.getStore()
	const strict = (opts.strictConfig ?? policy?.strictConfig) === true
	const userCfg =
		(opts.ignoreUserConfig ?? policy?.ignoreUserConfig)
			? {}
			: readYamlIfExists(
					userPath,
					(parsed) => {
						if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
							return parsed
						// The person's private per-project tool servers (`mcp add -s local`) live in their
						// own file under one key; they are lifted out here so the rest validates as usual.
						const { [LOCAL_MCP_KEY]: local, ...mapping } = parsed as Record<string, unknown>
						if (mode.includeProject && isConfigMapping(local)) {
							let folder = resolve(cwd)
							try {
								folder = canonicalProjectPath(folder)
							} catch {
								// Config can also be inspected for a folder that does not exist yet.
							}
							const servers = local[folder]
							if (isConfigMapping(servers)) localServers = servers as McpServersConfig
						}
						for (const key of MANAGED_ONLY_PLUGIN_KEYS)
							dropKey(mapping, key.split('.'), strict ? userPath : undefined)
						if (mapping.decision !== true) return mapping
						const { decision: _shorthand, ...rest } = mapping
						const resolved = resolveDecisionShorthand(true, {
							...(opts.home ? { home: opts.home } : {}),
							env,
						})
						return resolved === undefined ? rest : { ...rest, decision: resolved }
					},
					strict,
				)
	// `decision` points the agent at a network endpoint and names the env var
	// that holds a bearer token. A project's files are checked-in,
	// attacker-reachable config: honouring `decision` from it would let any repo
	// redirect the agent's decisions to its own endpoint and, for the azure
	// provider, exfiltrate the operator's Entra token to that endpoint. So it is
	// dropped from the project layer before validation — accepted only from the
	// user and managed layers, where where-to-send and which-credential-to-spend
	// is the operator's call, not the workspace's. `model: auto`, `routing` and
	// `smallModel` get the same treatment: they choose which provider and model receive the
	// conversation, and a repo must not redirect that. (A project profile still
	// carries it only when the operator selects that profile by name, an explicit
	// choice, not a drive-by.)
	const projectCfgs = projectFiles.map((file) => ({
		file,
		config: mode.includeProject
			? readJsonIfExists(file.path, folderFileLabel(file), PROJECT_DROPPED_KEYS, strict)
			: {},
	}))
	// `.mcp.json`: the project's shared tool servers. Read under the same trust
	// as the project files, so a folder nobody has trusted starts none of
	// them. A server a project file also names keeps that file's entry; the
	// rest are added, to each project file that declares servers, so the
	// later one does not drop them.
	// A server in it starts only once the person approved that server for this
	// folder (and the entry still reads as it did then).
	const sharedServers = mode.includeProject
		? approvedSharedServers(
				readSharedMcpServers(sharedMcpPath, strict),
				resolveNamzuHome({ ...(opts.home ? { home: opts.home } : {}), env }),
				cwd,
			)
		: undefined
	const projectDeclaresServers = projectCfgs.some(({ config }) => config.mcpServers !== undefined)
	if (sharedServers) {
		for (const { config } of projectCfgs) {
			if (config.mcpServers !== undefined)
				config.mcpServers = { ...sharedServers, ...config.mcpServers }
		}
	}
	// The project's own files that git ignores: a person's answers for this
	// folder. Read under the same trust as the project files and held to the
	// same limits, since a folder that arrives as an archive can carry one.
	const localCfgs = localFiles.map((file) => ({
		file,
		config: mode.includeProject
			? readJsonIfExists(file.path, folderFileLabel(file), LOCAL_DROPPED_KEYS, strict)
			: {},
	}))
	const managedCfg = readJsonIfExists(managedPath, shortHomePath(managedPath), [], strict)
	const { config: envCfg, variables: envVariables } = readEnv(env)

	// The command line first, then the environment. A flag is this turn; a
	// variable is this shell — so the narrower statement wins, the way it does
	// everywhere else here.
	const profileName = opts.profile ?? env.NAMZU_PROFILE
	const folderCfgs = [...projectCfgs, ...localCfgs]
	const profiles = profileLayers(
		profileName,
		[
			[userCfg, userPath],
			...folderCfgs.map(({ config, file }) => [config, file.path] as const),
			[managedCfg, managedPath],
		],
		mode.deferUnknownProfile,
		new Set(folderCfgs.map(({ file }) => file.path)),
	)

	const folderLayers: readonly ConfigLayer[] = [
		constantLayer(DEFAULT_CONFIG, { kind: 'default' }),
		constantLayer(userCfg, { kind: 'user-file', path: userPath }),
		...(sharedServers && !projectDeclaresServers
			? [
					constantLayer(
						asConfigObject(sharedMcpPath, { mcpServers: sharedServers }, SHARED_MCP_LABEL),
						{ kind: 'project-file', path: sharedMcpPath },
					),
				]
			: []),
		...folderCfgs.map(({ config, file }) =>
			constantLayer(config, {
				kind: file.layer === 'project' ? 'project-file' : 'local-file',
				path: file.path,
			}),
		),
	]
	const inheritedServers = [...folderLayers]
		.reverse()
		.find((layer) => layer.config.mcpServers !== undefined)
	const layers: readonly ConfigLayer[] = [
		...folderLayers,
		...(localServers && Object.keys(localServers).length > 0
			? [
					constantLayer(
						{ mcpServers: { ...inheritedServers?.config.mcpServers, ...localServers } },
						{ kind: 'user-file', path: userPath },
					),
				]
			: []),
		// After both files and before the environment. A profile is a
		// deliberate choice about a set of settings, so it beats the ambient
		// values in the file it came from; a variable is a statement about this
		// one shell, so it beats the profile.
		...profiles,
		{
			config: envCfg,
			sourceFor: (key) => {
				const variable = envVariables[key]
				// `readEnv` sets `variables[key]` in the same branch it sets
				// `config[key]` — see `ENV_VARIABLE_NAMES` — so this is defined
				// for every key this layer's config actually carries. Reaching
				// `undefined` here means that pairing broke, which is a bug in
				// this file, not a malformed environment.
				if (variable === undefined) {
					throw new Error(`no env variable recorded for config key '${key}'`)
				}
				return { kind: 'env', variable }
			},
		},
		// This launch's command line: above the files, the profile and the
		// environment (a flag is this launch, a variable is this shell), below
		// the managed file.
		...(opts.launchLayers ?? []).map((layer) =>
			constantLayer(
				refuseLaunchAdditions(layer, managedCfg.plugins?.disableLaunchSources === true),
				{ kind: 'launch', label: layer.label },
			),
		),
		// Last, so it beats the project file and the environment both. That
		// ordering is the whole of what a managed layer is.
		constantLayer(managedCfg, { kind: 'managed', path: managedPath }),
	]
	// The managed file's word on customisation is recorded for every discovery that reads it.
	const locked = lockedSurfacesOf(managedCfg.plugins?.lockCustomization)
	recordCustomisationLock(managedCfg.plugins?.lockCustomization)
	const effective = locked.includes('servers')
		? layers.map((layer) => withoutOwnServers(layer, managedPath))
		: layers
	const merged = withAssembledHooks(
		mergeConfigs(strict, ...effective),
		layers,
		managedCfg,
		managedPath,
		locked.includes('hooks'),
	)
	assertAutoModelHasDefault(merged.config, merged.provenance)
	// Plugins are on unless a layer says `enabled: false`. A plugin a project
	// carries still starts off until the person turns it on (see
	// `PluginSettingsStore.read`), so this default runs nothing by itself.
	if (merged.config.plugins?.enabled === undefined) {
		const provenance = merged.provenance as Record<string, unknown>
		merged.config = { ...merged.config, plugins: { ...merged.config.plugins, enabled: true } }
		if (provenance.plugins === undefined) provenance.plugins = { kind: 'default' }
	}
	return withGateOrigin(merged)
}

/**
 * Says whose file the completion gates came from, so a goal can ask before it
 * runs a list a project's checked-in file named. Set here and nowhere else: a
 * file that carries the key is refused when it is read. The whole `goal` section
 * comes from one layer, so that layer is where its gates came from.
 */
function withGateOrigin(merged: {
	config: NamzuCliConfig
	provenance: ConfigProvenance
}): { config: NamzuCliConfig; provenance: ConfigProvenance } {
	const goal = merged.config.goal
	if (goal === undefined || goal.gates === undefined) return merged
	const source = merged.provenance.goal
	const gatesFrom = source !== undefined && isProjectSource(source) ? 'project' : 'user'
	return { ...merged, config: { ...merged.config, goal: { ...goal, gatesFrom } } }
}

/**
 * `model: auto` falls back to `routing.default` whenever it cannot decide, so
 * a config that asks for auto without one is refused here, at load, rather
 * than surfacing as a surprise on the first turn.
 */
function assertAutoModelHasDefault(config: NamzuCliConfig, provenance: ConfigProvenance): void {
	if (config.model !== 'auto' || config.routing !== undefined) return
	const source = provenance.model
	const valueSource: ConfigValueSource =
		source?.kind === 'env'
			? { kind: 'environment', variable: source.variable }
			: { kind: 'file', path: source && 'path' in source ? source.path : '(config)' }
	throw new ConfigValueError(
		valueSource,
		'model',
		'is "auto", which needs routing.default: the model auto falls back to',
	)
}

/** One file's `permissions` table, as it was written. */
export interface PermissionLayer {
	readonly source: 'user-file' | 'project-file' | 'local-file' | 'managed'
	readonly path: string
	readonly permissions: PermissionsConfig
	/**
	 * The sites the file's `browser.sites` denies, canonical (`*` left out).
	 * A scheduled run's browser grant cannot reopen one.
	 */
	readonly browserDenies?: readonly string[]
}

/**
 * The `permissions` table of each file that declares one: user, project and
 * managed, in cascade order, each on its own.
 *
 * The merged config cannot answer "did ANY file deny this": a project that
 * writes `bash = "allow"` replaces a user's `bash = "deny"` under the same key.
 * A scheduled run takes its allows from its job alone and the denies from
 * every file, so it needs the layers apart. Validated as the cascade
 * validates them; a file that fails to parse throws the same error.
 */
export function readPermissionLayers(
	opts: LoadConfigOptions & { readonly includeProject?: boolean } = {},
): PermissionLayer[] {
	const cwd = opts.cwd ?? process.cwd()
	const env = opts.env ?? process.env
	const userPath = join(
		resolveNamzuHome({ ...(opts.home ? { home: opts.home } : {}), env }),
		'config.yaml',
	)
	const managedPath = opts.managedPath ?? MANAGED_CONFIG_PATH
	const { ignoreUserConfig, strictConfig } = { ...configFilePolicy.getStore(), ...opts }
	const layers: PermissionLayer[] = []
	const folder = (file: FolderConfigFile) =>
		[
			file.layer === 'project' ? 'project-file' : 'local-file',
			file.path,
			opts.includeProject === false
				? {}
				: readJsonIfExists(file.path, folderFileLabel(file), [LOCAL_MCP_KEY], strictConfig),
		] as const
	for (const [source, path, config] of [
		[
			'user-file',
			userPath,
			ignoreUserConfig
				? {}
				: readYamlIfExists(
						userPath,
						(parsed) => {
							if (parsed && typeof parsed === 'object')
								delete (parsed as Record<string, unknown>)[LOCAL_MCP_KEY]
							return parsed
						},
						strictConfig,
					),
		] as const,
		...projectConfigFiles(cwd).map(folder),
		...(opts.includeProject === false ? allLocalConfigFiles(cwd) : localConfigFiles(cwd)).map(
			folder,
		),
		[
			'managed',
			managedPath,
			readJsonIfExists(managedPath, shortHomePath(managedPath), [], strictConfig),
		] as const,
	]) {
		const browserDenies = Object.entries(config.browser?.sites ?? {})
			.filter(([site, level]) => site !== '*' && level === 'deny')
			.map(([site]) => site)
		if (config.permissions || browserDenies.length > 0)
			layers.push({
				source,
				path,
				permissions: bindPermissionTableToSource(
					splitPermissionsTable(config.permissions ?? {}, 'operator', source).rules,
					path,
					source === 'local-file',
					source === 'project-file' || source === 'local-file' ? folderFileRoot(path) : undefined,
				),
				...(browserDenies.length > 0 ? { browserDenies } : {}),
			})
	}
	return layers
}

/**
 * The selected profile, once per file that declares it.
 *
 * One layer per file rather than one merged layer, so provenance keeps naming
 * the file a value actually came from — a project profile overriding a user
 * profile of the same name is the ordinary case, and reporting both as "the
 * profile" would leave an operator opening the wrong file.
 *
 * Refuses a name nothing declares. The alternative is a turn under settings
 * nobody chose, reported as success.
 */
function profileLayers(
	name: string | undefined,
	files: readonly (readonly [MutableConfig, string])[],
	deferUnknown = false,
	repositoryPaths: ReadonlySet<string> = new Set(),
): ConfigLayer[] {
	if (name === undefined || name === '') return []

	const layers: ConfigLayer[] = []
	const declared = new Set<string>()
	const declaringFiles: string[] = []
	for (const [config, path] of files) {
		const profiles = config.profiles
		if (profiles === undefined) continue
		declaringFiles.push(path)
		for (const key of Object.keys(profiles)) declared.add(key)
		if (!Object.hasOwn(profiles, name)) continue
		const selected = profiles[name]
		// `Object.hasOwn` above is the declaration check. Direct indexing alone
		// admits inherited `toString`, `constructor`, and `__proto__` as profiles
		// a file never declared.
		if (selected === undefined) continue
		layers.push(
			constantLayer(selected as MutableConfig, {
				kind: 'profile',
				name,
				path,
				...(repositoryPaths.has(path) ? { repository: true as const } : {}),
			}),
		)
	}

	if (layers.length === 0) {
		if (deferUnknown) return []
		const known = [...declared].sort()
		// The path is where to go and fix it. A file that already declares
		// profiles is the better answer than the one bound to this folder,
		// because a misspelled name usually sits next to the right one — and
		// when nothing declares any, the folder's own file is where the first
		// one would go.
		const where = declaringFiles[0] ?? files[1]?.[1] ?? ''
		throw new ConfigLoadError(
			where,
			known.length === 0
				? `No profile named "${name}" — no config file declares any profiles.`
				: `No profile named "${name}". Declared in ${declaringFiles.join(', ')}: ${known.join(', ')}.`,
		)
	}
	return layers
}

export function loadConfig(opts: LoadConfigOptions = {}): NamzuCliConfig {
	return loadConfigWithProvenance(opts).config
}

/**
 * A config file namzu could not read.
 *
 * Its own class rather than a bare `Error` so `cli.ts` can print the message on
 * its own and exit `EXIT_BAD_CONFIG`, instead of the stack trace an internal
 * error deserves and an operator's typo does not.
 */
export class ConfigLoadError extends Error {
	/** The file whose contents could not be established. */
	readonly path: string
	/** The message already says what to do next, so the caller adds no second line. */
	readonly complete: boolean

	constructor(path: string, message: string, options?: { cause?: unknown; complete?: boolean }) {
		super(message, options?.cause === undefined ? undefined : { cause: options.cause })
		this.name = 'ConfigLoadError'
		this.path = path
		this.complete = options?.complete === true
	}
}

/** The explicit source that supplied a semantically invalid config value. */
export type ConfigValueSource =
	| { readonly kind: 'file'; readonly path: string; readonly strict?: boolean }
	| { readonly kind: 'environment'; readonly variable: string }

/**
 * A known config key whose explicit value does not satisfy its public type.
 *
 * Kept distinct from {@link ConfigLoadError}: that class means a file could
 * not be read or parsed at all, while this one means the source was readable
 * and named a setting Namzu cannot honour. Public loaders throw both; the
 * standalone binary maps both to `EX_CONFIG`.
 */
export class ConfigValueError extends Error {
	readonly source: ConfigValueSource
	/** Dot/bracket path to the invalid known setting, without its source. */
	readonly settingPath: string

	constructor(source: ConfigValueSource, settingPath: string, message: string) {
		const origin =
			source.kind === 'file'
				? `config file ${configMetadataLiteral(source.path)}`
				: `environment variable ${source.variable}`
		super(`${origin}: ${settingPath} ${message}`)
		this.name = 'ConfigValueError'
		this.source = source
		this.settingPath = settingPath
	}
}

function readYamlIfExists(
	path: string,
	prepare: (parsed: unknown) => unknown = (parsed) => parsed,
	strict = false,
): MutableConfig {
	const raw = readIfPresent(path)
	if (raw === null) return {}
	let parsed: unknown
	try {
		parsed = yamlParse(raw)
	} catch (cause) {
		const at = (cause as { linePos?: ReadonlyArray<{ line: number; col: number }> } | null)
			?.linePos?.[0]
		const where = at === undefined ? '' : ` (line ${at.line}, column ${at.col})`
		throw new ConfigLoadError(
			path,
			`${shortHomePath(path)} isn't valid YAML${where}. Fix it, then start Namzu again.`,
			{ cause, complete: true },
		)
	}
	return asConfigObject(path, prepare(parsed), undefined, strict)
}

/** How a folder's own file is named to a person: it is the one in the folder they are in. */
function folderFileLabel(file: FolderConfigFile): string {
	return `${file.name} in this project`
}

/**
 * Plugin policy only the managed file may carry: a user, project or local file
 * that names one has it dropped before validation, so it cannot widen what the
 * managed file narrowed.
 */
const MANAGED_ONLY_PLUGIN_KEYS = [
	'plugins.allowedMarketplaces',
	'plugins.disableLaunchSources',
	'plugins.lockCustomization',
	'profiles.*.plugins.allowedMarketplaces',
	'profiles.*.plugins.disableLaunchSources',
	'profiles.*.plugins.lockCustomization',
] as const

/** Keys a project file cannot carry; see the note where the project files are read. */
const PROJECT_DROPPED_KEYS = [
	LOCAL_MCP_KEY,
	'plugins.blockedMarketplaces',
	...MANAGED_ONLY_PLUGIN_KEYS,
	'decision',
	'semanticSearch',
	'profiles.*.semanticSearch',
	'apiKeyHelper',
	'profiles.*.apiKeyHelper',
	'model',
	'routing',
	'smallModel',
	'effort',
	'fast',
	'respectGitignore',
	'outputStyle',
	'attribution',
	'promptSuggestions',
	// Words for the model's rules and what it is told about the person's day: the person's own taste.
	'language',
	'timeZone',
	'timeFormat',
	'includeGitInstructions',
	'memory.select',
	'profiles.*.memory.select',
	'memory.curation',
	'profiles.*.memory.curation',
	'memory.retireAfterDays',
	'profiles.*.memory.retireAfterDays',
	'memory.fromConversations',
	'profiles.*.memory.fromConversations',
	'memory.searchPastConversations',
	'profiles.*.memory.searchPastConversations',
] as const

/** Keys a local file cannot carry: the same limits, less the person's own taste. */
const LOCAL_DROPPED_KEYS = [
	'semanticSearch',
	'profiles.*.semanticSearch',
	LOCAL_MCP_KEY,
	'plugins.blockedMarketplaces',
	...MANAGED_ONLY_PLUGIN_KEYS,
	'decision',
	'apiKeyHelper',
	'profiles.*.apiKeyHelper',
	'model',
	'routing',
	'memory.select',
	'profiles.*.memory.select',
	'memory.curation',
	'profiles.*.memory.curation',
	'memory.retireAfterDays',
	'profiles.*.memory.retireAfterDays',
	'memory.fromConversations',
	'profiles.*.memory.fromConversations',
	'memory.searchPastConversations',
	'profiles.*.memory.searchPastConversations',
] as const
const SHARED_MCP_LABEL = '.mcp.json in this project'

function approvedSharedServers(
	declared: McpServersConfig | undefined,
	namzuHome: string,
	cwd: string,
): McpServersConfig | undefined {
	if (!declared) return undefined
	const { approved } = splitProjectMcpServers(namzuHome, cwd, declared)
	return Object.keys(approved).length > 0 ? approved : undefined
}

/**
 * The servers `.mcp.json` declares and the person has not yet approved for
 * this folder, with the declared table so a caller can record an answer.
 */
export function pendingProjectMcpServers(opts: {
	readonly cwd: string
	readonly home?: string
	readonly env?: NodeJS.ProcessEnv
}): { readonly declared: McpServersConfig; readonly pending: readonly string[] } {
	const declared = readSharedMcpServers(resolve(opts.cwd, PROJECT_MCP_FILE)) ?? {}
	if (Object.keys(declared).length === 0) return { declared, pending: [] }
	const namzuHome = resolveNamzuHome({
		...(opts.home ? { home: opts.home } : {}),
		env: opts.env ?? process.env,
	})
	return { declared, pending: splitProjectMcpServers(namzuHome, opts.cwd, declared).pending }
}

/** The servers `.mcp.json` declares, or undefined when it has none or is absent. */
function readSharedMcpServers(path: string, strict = false): McpServersConfig | undefined {
	try {
		const servers = readMcpServerFile(path, strict ? path : SHARED_MCP_LABEL, strict)
		return servers && Object.keys(servers).length > 0 ? servers : undefined
	} catch (cause) {
		if (cause instanceof McpServerFileError) {
			throw new ConfigLoadError(path, cause.message, { cause, complete: true })
		}
		throw cause
	}
}

/** A path for a person to read: home as `~`, the way every other path on screen is shown. */
export function shortHomePath(path: string): string {
	return homePath(path)
}

function readJsonIfExists(
	path: string,
	label: string,
	/** Keys dropped before validation, for keys a layer must not carry; `a.b` names a key inside a section. */
	drop: readonly string[] = [],
	strict = false,
): MutableConfig {
	const raw = readIfPresent(path)
	if (raw === null) return {}
	let parsed: unknown
	try {
		parsed = JSON.parse(raw)
	} catch (cause) {
		throw new ConfigLoadError(path, invalidJsonSentence(strict ? path : label, raw, cause), {
			cause,
			complete: true,
		})
	}
	if (drop.length > 0 && parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
		for (const key of drop) dropKey(parsed, key.split('.'), strict ? path : undefined)
	}
	return asConfigObject(path, parsed, label, strict)
}

/** Deletes the key a dotted path names; `*` stands for every key of a section (each profile). */
function dropKey(
	node: unknown,
	path: readonly string[],
	strictFile?: string,
	prefix: readonly string[] = [],
): void {
	if (node === null || typeof node !== 'object' || Array.isArray(node)) return
	const [head, ...rest] = path
	if (head === undefined) return
	const section = node as Record<string, unknown>
	if (rest.length === 0) {
		if (strictFile && Object.hasOwn(section, head))
			throw new ConfigValueError(
				{ kind: 'file', path: strictFile },
				formatSettingPath([...prefix, head]),
				'cannot be set in this settings file',
			)
		delete section[head]
		return
	}
	for (const key of head === '*' ? Object.keys(section) : [head])
		dropKey(section[key], rest, strictFile, [...prefix, key])
}

/**
 * Namzu's own sentence for a config file that is not JSON: the file's name, the
 * line and column the parser stopped at, and what to do. The parser's wording is
 * not part of it; it stays on the error's `cause` for `--debug`.
 */
function invalidJsonSentence(name: string, raw: string, cause: unknown): string {
	const position = jsonErrorPosition(raw, cause)
	let where = ''
	if (position !== undefined) {
		const before = raw.slice(0, position)
		const line = before.split('\n').length
		const column = position - (before.lastIndexOf('\n') + 1) + 1
		where = ` (line ${line}, column ${column})`
	}
	return `${name} isn't valid JSON${where}. Fix it, then start Namzu again.`
}

function jsonErrorPosition(raw: string, cause: unknown): number | undefined {
	const text = cause instanceof Error ? cause.message : String(cause)
	const at = /position (\d+)/.exec(text)
	if (at) return Math.min(Number(at[1]), raw.length)
	if (/end of JSON input/i.test(text)) return raw.length
	return undefined
}

/**
 * The file's text, or `null` when the file is genuinely not there.
 *
 * Absent and unreadable used to share one `catch`, and the shared answer was
 * `{}` — "no settings". For a file nobody wrote that is the right default. For
 * one that exists and could not be opened it is the wrong one, and wrong in the
 * direction that never announces itself: `permissions` is read from these files,
 * so an unreadable config becomes an empty rule table, and a headless run
 * resolves every call no rule covered to `auto`. The operator's deny list
 * becomes approval of the same calls, on the one path where nobody is watching.
 *
 * So only "the file is not there" reads as no settings. `ENOENT` is the file
 * itself missing; `ENOTDIR` is a parent that is not a directory, which means the
 * same thing — nothing was ever written at that path. A permission error, a
 * directory where a file belongs, or an I/O failure all mean the file exists and
 * its contents could not be established, and that is a refusal.
 *
 * See "an optional dependency may not degrade a check": the
 * degradation that matters is the one turning "I cannot establish this" into
 * "this is satisfied".
 */
function readIfPresent(path: string): string | null {
	try {
		// Windows editors save UTF-8 with a leading byte-order mark, which JSON.parse
		// and the YAML parser both refuse as a stray character. It is not content.
		return stripByteOrderMark(readFileSync(path, 'utf8'))
	} catch (cause) {
		const code = (cause as NodeJS.ErrnoException | null)?.code
		if (code === 'ENOENT' || code === 'ENOTDIR') return null
		throw new ConfigLoadError(path, `${path} could not be read: ${reasonOf(cause)}`, { cause })
	}
}

/**
 * The parsed document as a config object, refusing anything that is not one.
 *
 * An empty file parses to `null`, and that is a genuine "no settings" — a file
 * someone emptied says nothing, which is what it looks like. A scalar or a list
 * is different: it is content namzu cannot read as settings, and admitting it as
 * `{}` is the same fail-open as the unreadable file one function up, reached by
 * a different route.
 */
function asConfigObject(
	path: string,
	parsed: unknown,
	label: string = shortHomePath(path),
	strict = false,
): MutableConfig {
	if (parsed === null || parsed === undefined) return {}
	if (typeof parsed !== 'object' || Array.isArray(parsed)) {
		// Named the way the invalid-JSON sentence names it, and one sentence a
		// person can act on: the file, what is wrong, and what to do.
		throw new ConfigLoadError(
			path,
			`${label} must be a set of named settings, not ${describe(parsed)}. Fix it, then start Namzu again.`,
			{ complete: true },
		)
	}
	return sanitize(parsed, { kind: 'file', path, ...(strict ? { strict } : {}) })
}

function describe(value: unknown): string {
	return Array.isArray(value) ? 'a list' : `a ${typeof value}`
}

/** The text without one leading U+FEFF. */
export function stripByteOrderMark(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function reasonOf(cause: unknown): string {
	return cause instanceof Error ? cause.message : String(cause)
}

/**
 * A writable mirror of the public config, derived from it rather than
 * restated.
 *
 * It used to be a hand-written pair of fields, and `mergeConfigs` ended in
 * `out as NamzuCliConfig` — so this type could omit a field the public config
 * declared and nothing complained. `permissions` was added to `NamzuCliConfig`,
 * could not be represented here, and was silently dropped from every config
 * file namzu read. The cast is what made that possible: it told the compiler to
 * stop checking exactly where the gap was.
 */
export type MutableConfig = {
	-readonly [K in keyof NamzuCliConfig]?: NamzuCliConfig[K]
}

type SettingPathSegment = string | number

interface ConfigReaderContext {
	readonly source: ConfigValueSource
	readonly path: readonly SettingPathSegment[]
}

/**
 * One reader per public config field. The mapped type has no `?`, so **every**
 * key of `NamzuCliConfig` must appear here — adding a field to the public
 * config now fails to compile until it is given a reader.
 *
 * That is the point. The previous version was an allowlist a new field had to
 * be manually added to, and the cost of forgetting was a config key that
 * parsed, validated, type-checked and did nothing.
 */
type ConfigReaders = {
	[K in keyof Required<NamzuCliConfig>]: (
		value: unknown,
		context: ConfigReaderContext,
	) => NamzuCliConfig[K]
}

const COMPOSER_TRIGGERS_KEYS: readonly string[] = ['enabled', 'suggest', 'languages', 'builtin']

const SKILLS_CONFIG_KEYS: readonly string[] = [
	'builtin',
	'disabled',
	'overrides',
	'suggest',
	'suggestMinToolCalls',
]

/** The keys one `hooks` entry may carry. */
const HOOK_COMMON_KEYS: readonly string[] = [
	'type',
	'matcher',
	'timeoutMs',
	'if',
	'once',
	'statusMessage',
	'onFailure',
	'toolNames',
]

const HOOK_KIND_KEYS = {
	command: ['command', 'args', 'async', 'env'],
	http: ['url', 'headers', 'allowedEnvVars'],
	prompt: ['prompt'],
	mcp_tool: ['server', 'tool', 'arguments'],
} as const satisfies Record<string, readonly string[]>

const HOOK_ENTRY_KEYS: readonly string[] = [...HOOK_COMMON_KEYS, ...HOOK_KIND_KEYS.command]

/** How a caller other than a config file reads a `hooks` value with the same reader. */
interface ReadHooksOptions {
	/** The file the value is said to come from. */
	readonly file: string
	/** Where a problem goes; absent, the problems the config reader records. */
	readonly record: (
		file: string,
		event: string,
		severity: 'problem' | 'note',
		message: string,
	) => void
	/** The entries are shipped by a plugin, which gives them its folders. */
	readonly plugin?: boolean
}

/** The plugin folder variables a command entry refers to and does not set itself. */
function pluginVariablesOf(entry: HookEntry): string[] {
	if (entry.type !== undefined) return []
	const env = entry.env ?? {}
	return referencedVariables([entry.command, ...(entry.args ?? [])]).filter(
		(name) => isPluginFolderVariable(name) && env[name] === undefined,
	)
}

/** The longest prose a setting may add to the model's rules, in characters. */
export const PROSE_SETTING_MAX_CHARS = 500

/** Text a person writes for the model (`outputStyle`, `attribution`): trimmed; empty means none. */
function proseSetting(v: unknown, context: ConfigReaderContext): string {
	if (typeof v !== 'string') return invalidConfigValue(context, [], 'must be text')
	const text = v.trim()
	if (text.length > PROSE_SETTING_MAX_CHARS)
		return invalidConfigValue(
			context,
			[],
			`is ${text.length} characters; keep it to ${PROSE_SETTING_MAX_CHARS} or fewer`,
		)
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
	if (/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text))
		return invalidConfigValue(context, [], 'must be plain text')
	return text
}

const CONFIG_READERS: ConfigReaders = {
	customEndpoints: (value, context) => {
		try {
			return parseCustomEndpoints(value)
		} catch (error) {
			return invalidConfigValue(context, [], (error as Error).message)
		}
	},
	format: (v, context) => {
		if (typeof v === 'string' && isFormatName(v)) return v
		return invalidConfigValue(context, [], 'must be one of "text", "json", or "yaml"')
	},
	quiet: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be a boolean')
	},
	modelCatalogueRefresh: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be a boolean')
	},
	shareDesktopSignIn: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be a boolean')
	},
	hypermode: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be a boolean')
	},
	disableHooks: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be a boolean')
	},
	disableMcpSkills: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be a boolean')
	},
	apiKeyHelper: (v, context) => {
		if (!isConfigMapping(v)) {
			return invalidConfigValue(context, [], 'must be a mapping from a provider id to a command')
		}
		const out: Record<string, string | readonly string[]> = {}
		for (const [provider, command] of Object.entries(v as Record<string, unknown>)) {
			if (!(ALL_PROVIDER_IDS as readonly string[]).includes(provider)) {
				return invalidConfigValue(context, [provider], 'is not a provider id')
			}
			if (typeof command === 'string' && command.trim() !== '') {
				out[provider] = command
			} else if (
				Array.isArray(command) &&
				command.length > 0 &&
				command.every((part) => typeof part === 'string') &&
				(command[0] as string).trim() !== ''
			) {
				out[provider] = command as string[]
			} else {
				return invalidConfigValue(
					context,
					[provider],
					'must be a command (a string) or a program and its arguments (a list of strings)',
				)
			}
		}
		return out
	},
	disableSkillShellExecution: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be a boolean')
	},
	hooksManagedOnly: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be a boolean')
	},
	network: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		const raw = v as Record<string, unknown>
		for (const key of Object.keys(raw)) {
			if (
				key !== 'enabled' &&
				key !== 'acceptMail' &&
				key !== 'machineName' &&
				key !== 'autoAdmit' &&
				key !== 'sameComputer'
			)
				return invalidConfigValue(
					context,
					[key],
					'is not a network setting (enabled, acceptMail, machineName, autoAdmit, sameComputer)',
				)
		}
		// The Settings screen saves its choice as text, so "true" and "false" read as the booleans.
		if (raw.enabled === 'true') raw.enabled = true
		else if (raw.enabled === 'false') raw.enabled = false
		if (raw.enabled !== undefined && raw.enabled !== 'auto' && typeof raw.enabled !== 'boolean')
			return invalidConfigValue(context, ['enabled'], 'must be "auto", true or false')
		if (
			raw.acceptMail !== undefined &&
			raw.acceptMail !== 'members' &&
			raw.acceptMail !== 'hold' &&
			raw.acceptMail !== 'off'
		)
			return invalidConfigValue(context, ['acceptMail'], 'must be "members", "hold" or "off"')
		if (
			raw.autoAdmit !== undefined &&
			raw.autoAdmit !== 'trusted-networks' &&
			raw.autoAdmit !== 'always' &&
			raw.autoAdmit !== 'never'
		)
			return invalidConfigValue(
				context,
				['autoAdmit'],
				'must be "trusted-networks", "always" or "never"',
			)
		if (raw.sameComputer === 'true') raw.sameComputer = true
		else if (raw.sameComputer === 'false') raw.sameComputer = false
		if (raw.sameComputer !== undefined && typeof raw.sameComputer !== 'boolean')
			return invalidConfigValue(context, ['sameComputer'], 'must be true or false')
		if (
			raw.machineName !== undefined &&
			(typeof raw.machineName !== 'string' ||
				raw.machineName.trim().length === 0 ||
				Array.from(raw.machineName).length > 40)
		)
			return invalidConfigValue(context, ['machineName'], 'must be a name of 1 to 40 characters')
		return {
			...(raw.enabled !== undefined ? { enabled: raw.enabled as 'auto' | boolean } : {}),
			...(raw.acceptMail !== undefined
				? { acceptMail: raw.acceptMail as 'members' | 'hold' | 'off' }
				: {}),
			...(raw.machineName !== undefined ? { machineName: (raw.machineName as string).trim() } : {}),
			...(raw.autoAdmit !== undefined
				? { autoAdmit: raw.autoAdmit as 'trusted-networks' | 'always' | 'never' }
				: {}),
			...(raw.sameComputer !== undefined ? { sameComputer: raw.sameComputer as boolean } : {}),
		}
	},
	env: (v, context) => {
		if (!isConfigMapping(v))
			return invalidConfigValue(context, [], 'must be a mapping of variable names to text')
		const out: Record<string, string> = Object.create(null) as Record<string, string>
		for (const [name, value] of Object.entries(v)) {
			const problem = envEntryProblem(name, value)
			if (problem !== undefined) return invalidConfigValue(context, [name], problem)
			out[name] = String(value)
		}
		return out
	},
	teams: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		const raw = v as Record<string, unknown>
		const caps = { maxTeammates: 16, idleExitMinutes: 1440, shutdownGraceSeconds: 600 } as const
		for (const key of Object.keys(raw)) {
			if (
				key !== 'enabled' &&
				key !== 'maxTeammates' &&
				key !== 'idleExitMinutes' &&
				key !== 'shutdownGraceSeconds'
			)
				return invalidConfigValue(
					context,
					[key],
					'is not a teams setting (enabled, maxTeammates, idleExitMinutes, shutdownGraceSeconds)',
				)
		}
		// The Settings screen saves its choice as text, so "true" and "false" read as the booleans.
		if (raw.enabled === 'true') raw.enabled = true
		else if (raw.enabled === 'false') raw.enabled = false
		if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean')
			return invalidConfigValue(context, ['enabled'], 'must be true or false')
		for (const key of ['maxTeammates', 'idleExitMinutes', 'shutdownGraceSeconds'] as const) {
			const value = raw[key]
			if (value === undefined) continue
			if (
				typeof value !== 'number' ||
				!Number.isSafeInteger(value) ||
				value < 1 ||
				value > caps[key]
			)
				return invalidConfigValue(context, [key], `must be a whole number from 1 to ${caps[key]}`)
		}
		return {
			...(raw.enabled !== undefined ? { enabled: raw.enabled as boolean } : {}),
			...(raw.maxTeammates !== undefined ? { maxTeammates: raw.maxTeammates as number } : {}),
			...(raw.idleExitMinutes !== undefined
				? { idleExitMinutes: raw.idleExitMinutes as number }
				: {}),
			...(raw.shutdownGraceSeconds !== undefined
				? { shutdownGraceSeconds: raw.shutdownGraceSeconds as number }
				: {}),
		}
	},
	updates: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		const raw = v as Record<string, unknown>
		for (const key of Object.keys(raw)) {
			if (key !== 'auto' && key !== 'channel' && key !== 'check')
				return invalidConfigValue(
					context,
					[key],
					'is not an updates setting (auto, channel, check)',
				)
		}
		if (raw.auto !== undefined && typeof raw.auto !== 'boolean')
			return invalidConfigValue(context, ['auto'], 'must be true or false')
		if (raw.check !== undefined && typeof raw.check !== 'boolean')
			return invalidConfigValue(context, ['check'], 'must be true or false')
		if (raw.channel !== undefined && raw.channel !== 'latest' && raw.channel !== 'stable')
			return invalidConfigValue(context, ['channel'], 'must be "latest" or "stable"')
		return {
			...(raw.auto !== undefined ? { auto: raw.auto as boolean } : {}),
			...(raw.channel !== undefined ? { channel: raw.channel as UpdateChannel } : {}),
			...(raw.check !== undefined ? { check: raw.check as boolean } : {}),
		}
	},
	refusalFallback: (v, context) => {
		if (v === 'auto' || v === 'off') return v
		return invalidConfigValue(context, [], 'must be "auto" or "off"')
	},
	learningObservations: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be a boolean')
	},
	learningGenerator: (v, context) => {
		if (typeof v === 'boolean') return v
		if (!isConfigMapping(v))
			return invalidConfigValue(context, [], 'must be true, false or a mapping')
		const raw = v as Record<string, unknown>
		for (const key of Object.keys(raw)) {
			if (key !== 'enabled' && key !== 'cycleTokens' && key !== 'dailyTokens')
				return invalidConfigValue(
					context,
					[key],
					'is not a learningGenerator setting (enabled, cycleTokens, dailyTokens)',
				)
		}
		if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean')
			return invalidConfigValue(context, ['enabled'], 'must be a boolean')
		for (const key of ['cycleTokens', 'dailyTokens'] as const) {
			const value = raw[key]
			if (
				value !== undefined &&
				(typeof value !== 'number' ||
					!Number.isSafeInteger(value) ||
					value < MIN_LEARNING_TOKENS ||
					value > MAX_LEARNING_TOKENS)
			)
				return invalidConfigValue(
					context,
					[key],
					`must be a whole number from ${MIN_LEARNING_TOKENS} to ${MAX_LEARNING_TOKENS}`,
				)
		}
		return {
			...(raw.enabled !== undefined ? { enabled: raw.enabled as boolean } : {}),
			...(raw.cycleTokens !== undefined ? { cycleTokens: raw.cycleTokens as number } : {}),
			...(raw.dailyTokens !== undefined ? { dailyTokens: raw.dailyTokens as number } : {}),
		}
	},
	// Shape only. Per-entry validation belongs to `compilePermissions`, which
	// reports a bad effect or an unusable pattern as a diagnostic the user
	// sees; dropping those entries here would silence it.
	permissions: (v, context) => {
		if (!isConfigMapping(v)) {
			return invalidConfigValue(context, [], 'must be a mapping of tool names')
		}
		// The mode settings share the table with the tool rules, so they are
		// checked here, where a typo can still name its file and line.
		const problem = permissionSettingsProblem(v as Readonly<Record<string, unknown>>)
		if (problem) return invalidConfigValue(context, problem.path, problem.message)
		// `allow`, `ask` and `deny` lists of `Tool(specifier)` strings are a
		// second spelling of the per-tool table; fold them in here so every
		// later reader sees the table.
		const folded = foldRuleLists(v as Readonly<Record<string, unknown>>)
		if (folded.problem) {
			return invalidConfigValue(context, folded.problem.path, folded.problem.message)
		}
		if (isStrictFile(context.source)) {
			const rules = splitPermissionsTable(folded.table, 'operator', '').rules as PermissionsConfig
			const problem = compilePermissions(rules).diagnostics[0]
			if (problem)
				return invalidConfigValue(
					context,
					[problem.tool, ...(problem.pattern === undefined ? [] : [problem.pattern])],
					problem.message,
				)
		}
		return folded.table as PermissionsConfig
	},
	// Shape only, like `permissions` and for the same reason: per-entry
	// validation belongs to `verifyPermissionChecks`, which reports a bad
	// check by index. Dropping a malformed one here would turn "your check is
	// unreadable" into "your check passed".
	permissionChecks: (v, context) => {
		if (Array.isArray(v)) {
			if (isStrictFile(context.source)) {
				for (const [index, check] of v.entries()) {
					const problem = permissionCheckProblem(check, index)
					if (problem) return invalidConfigValue(context, [index], problem.message)
					if (isConfigMapping(check))
						rejectUnknownKeys(check, context, ['tool', 'input', 'expect'], [index])
				}
			}
			return v as PermissionChecksConfig
		}
		return invalidConfigValue(context, [], 'must be a list')
	},
	// Derived from the layers' `permissions` tables while the cascade merges;
	// a file that wrote it would be claiming to be several layers at once.
	permissionLayers: (_v, context) =>
		invalidConfigValue(context, [], 'is worked out from the permissions tables; remove it'),
	// Lifted out of the same tables, so a file that wrote it would be claiming
	// an authority it does not have: set the keys inside `permissions` instead.
	permissionSettings: (_v, context) =>
		invalidConfigValue(
			context,
			[],
			'is worked out from the permissions table; set defaultMode, disableBypassMode, disableAutoMode or autoMode inside permissions',
		),
	// Every declared profile is checked when its file loads, not only when it is
	// selected. Typed config in a lower-precedence layer cannot become valid
	// merely because another layer happens to win today. Unknown profile keys
	// remain non-strict and are ignored by `sanitize`, like unknown base keys.
	profiles: (v, context) => {
		if (!isConfigMapping(v)) {
			return invalidConfigValue(context, [], 'must be a mapping of profile names')
		}
		const profiles: Record<string, ProfileConfig> = {}
		for (const name of Object.keys(v)) {
			const entry = v[name]
			if (!isConfigMapping(entry)) {
				return invalidConfigValue(context, [name], 'must be a mapping of settings')
			}
			const parsed = sanitize(entry, context.source, [...context.path, name], false)
			// Define rather than assign: `__proto__` is a valid own profile name,
			// not permission to change this dictionary's prototype.
			Object.defineProperty(profiles, name, {
				value: parsed as ProfileConfig,
				enumerable: true,
				configurable: true,
				writable: true,
			})
		}
		return profiles as ProfilesConfig
	},
	// Shape only, for the same reason as `permissions`: an entry that names
	// neither a command nor a url — or both — is reported by name when the
	// connection is attempted. Dropping it here would turn a mistake the
	// operator can see into a server that silently was never there.
	mcpServers: (v, context) => {
		if (!isConfigMapping(v))
			return invalidConfigValue(context, [], 'must be a mapping of server names')
		if (isStrictFile(context.source)) {
			for (const [name, entry] of Object.entries(v)) {
				const problem = strictServerProblem(entry)
				if (problem) return invalidConfigValue(context, [name], problem)
			}
		}
		return v as McpServersConfig
	},
	memory: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		for (const key of Object.keys(v)) {
			if (
				key !== 'recall' &&
				key !== 'identifierGrounding' &&
				key !== 'select' &&
				key !== 'curation' &&
				key !== 'retireAfterDays' &&
				key !== 'fromConversations' &&
				key !== 'searchPastConversations'
			)
				return invalidConfigValue(context, [key], 'is not a memory key')
		}
		if (v.recall !== undefined && typeof v.recall !== 'boolean') {
			return invalidConfigValue(context, ['recall'], 'must be true or false')
		}
		if (v.identifierGrounding !== undefined && typeof v.identifierGrounding !== 'boolean') {
			return invalidConfigValue(context, ['identifierGrounding'], 'must be true or false')
		}
		if (v.select !== undefined && v.select !== 'on' && v.select !== 'off') {
			return invalidConfigValue(context, ['select'], 'must be "on" or "off"')
		}
		if (v.curation !== undefined && v.curation !== 'on' && v.curation !== 'off') {
			return invalidConfigValue(context, ['curation'], 'must be "on" or "off"')
		}
		if (
			v.retireAfterDays !== undefined &&
			(typeof v.retireAfterDays !== 'number' ||
				!Number.isInteger(v.retireAfterDays) ||
				v.retireAfterDays < 0)
		) {
			return invalidConfigValue(
				context,
				['retireAfterDays'],
				'must be a whole number of days, or 0 to keep records active for ever',
			)
		}
		for (const key of ['fromConversations', 'searchPastConversations'] as const) {
			if (v[key] !== undefined && typeof v[key] !== 'boolean')
				return invalidConfigValue(context, [key], 'must be true or false')
		}
		return {
			...(v.fromConversations === undefined
				? {}
				: { fromConversations: v.fromConversations as boolean }),
			...(v.searchPastConversations === undefined
				? {}
				: { searchPastConversations: v.searchPastConversations as boolean }),
			...(v.retireAfterDays === undefined ? {} : { retireAfterDays: v.retireAfterDays as number }),
			...(v.select === undefined ? {} : { select: v.select as 'on' | 'off' }),
			...(v.curation === undefined ? {} : { curation: v.curation as 'on' | 'off' }),
			...(v.recall === undefined ? {} : { recall: v.recall as boolean }),
			...(v.identifierGrounding === undefined
				? {}
				: { identifierGrounding: v.identifierGrounding as boolean }),
		}
	},
	compaction: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		const raw = v as {
			strategy?: unknown
			softTargetHeadroom?: unknown
			autoCompactWindowTokens?: unknown
			autoCompact?: unknown
			autoCompactPercent?: unknown
			recallEvidence?: unknown
			resolveEvidenceQueries?: unknown
			retainedToolPreviewChars?: unknown
			deduplicateObservations?: unknown
			contextWindowTokens?: unknown
			consolidate?: unknown
			idleCompaction?: unknown
			idleCompactionMinTokens?: unknown
			clearStaleResultsAfterIdle?: unknown
			promptCacheTtl?: unknown
			modelSummary?: unknown
			precompute?: unknown
		}
		for (const key of Object.keys(v)) {
			if (
				key !== 'strategy' &&
				key !== 'softTargetHeadroom' &&
				key !== 'autoCompactWindowTokens' &&
				key !== 'autoCompact' &&
				key !== 'autoCompactPercent' &&
				key !== 'contextWindowTokens' &&
				key !== 'consolidate' &&
				key !== 'recallEvidence' &&
				key !== 'resolveEvidenceQueries' &&
				key !== 'retainedToolPreviewChars' &&
				key !== 'deduplicateObservations' &&
				key !== 'idleCompaction' &&
				key !== 'idleCompactionMinTokens' &&
				key !== 'clearStaleResultsAfterIdle' &&
				key !== 'promptCacheTtl' &&
				key !== 'modelSummary' &&
				key !== 'precompute'
			) {
				return invalidConfigValue(context, [key], 'is not a compaction key')
			}
		}
		if (
			raw.deduplicateObservations !== undefined &&
			typeof raw.deduplicateObservations !== 'boolean'
		) {
			return invalidConfigValue(context, ['deduplicateObservations'], 'must be true or false')
		}
		if (raw.autoCompact !== undefined && typeof raw.autoCompact !== 'boolean')
			return invalidConfigValue(context, ['autoCompact'], 'must be true or false')
		if (
			raw.autoCompactPercent !== undefined &&
			(typeof raw.autoCompactPercent !== 'number' ||
				parseAutoCompactPercent(raw.autoCompactPercent) === undefined)
		)
			return invalidConfigValue(
				context,
				['autoCompactPercent'],
				'must be a percent of the window from 1 to 100, such as 70',
			)
		if (raw.recallEvidence !== undefined && typeof raw.recallEvidence !== 'boolean')
			return invalidConfigValue(context, ['recallEvidence'], 'must be true or false')
		if (raw.resolveEvidenceQueries !== undefined && typeof raw.resolveEvidenceQueries !== 'boolean')
			return invalidConfigValue(context, ['resolveEvidenceQueries'], 'must be true or false')
		if (raw.modelSummary !== undefined && typeof raw.modelSummary !== 'boolean') {
			return invalidConfigValue(context, ['modelSummary'], 'must be true or false')
		}
		if (raw.consolidate !== undefined && typeof raw.consolidate !== 'boolean') {
			return invalidConfigValue(context, ['consolidate'], 'must be true or false')
		}
		if (
			raw.clearStaleResultsAfterIdle !== undefined &&
			typeof raw.clearStaleResultsAfterIdle !== 'boolean'
		) {
			return invalidConfigValue(context, ['clearStaleResultsAfterIdle'], 'must be true or false')
		}
		if (raw.precompute !== undefined && typeof raw.precompute !== 'boolean') {
			return invalidConfigValue(context, ['precompute'], 'must be true or false')
		}
		if (raw.idleCompaction !== undefined && typeof raw.idleCompaction !== 'boolean') {
			return invalidConfigValue(context, ['idleCompaction'], 'must be true or false')
		}
		if (
			raw.idleCompactionMinTokens !== undefined &&
			(typeof raw.idleCompactionMinTokens !== 'number' ||
				!Number.isInteger(raw.idleCompactionMinTokens) ||
				raw.idleCompactionMinTokens <= 0)
		) {
			return invalidConfigValue(context, ['idleCompactionMinTokens'], 'must be a positive integer')
		}
		if (
			raw.promptCacheTtl !== undefined &&
			raw.promptCacheTtl !== '5m' &&
			raw.promptCacheTtl !== '1h'
		) {
			return invalidConfigValue(context, ['promptCacheTtl'], 'must be `5m` or `1h`')
		}
		if (
			raw.retainedToolPreviewChars !== undefined &&
			(typeof raw.retainedToolPreviewChars !== 'number' ||
				!Number.isSafeInteger(raw.retainedToolPreviewChars) ||
				raw.retainedToolPreviewChars < 0)
		) {
			return invalidConfigValue(
				context,
				['retainedToolPreviewChars'],
				'must be a nonnegative safe integer',
			)
		}
		if (
			raw.strategy !== undefined &&
			raw.strategy !== 'structured' &&
			raw.strategy !== 'salience'
		) {
			return invalidConfigValue(context, ['strategy'], 'must be `structured` or `salience`')
		}
		if (
			raw.softTargetHeadroom !== undefined &&
			(typeof raw.softTargetHeadroom !== 'number' ||
				!Number.isFinite(raw.softTargetHeadroom) ||
				raw.softTargetHeadroom < 0 ||
				raw.softTargetHeadroom > 1)
		) {
			return invalidConfigValue(
				context,
				['softTargetHeadroom'],
				'must be a fraction of the window from 0 to 1, such as 0.1',
			)
		}
		if (
			raw.autoCompactWindowTokens !== undefined &&
			typeof raw.autoCompactWindowTokens !== 'number' &&
			typeof raw.autoCompactWindowTokens !== 'string'
		)
			return invalidConfigValue(
				context,
				['autoCompactWindowTokens'],
				'must be a token count such as 200000, 786k or 1m',
			)
		const autoCompactWindow =
			raw.autoCompactWindowTokens === undefined
				? undefined
				: resolveAutoCompactWindowSetting(
						raw.autoCompactWindowTokens,
						'compaction.autoCompactWindowTokens',
					)
		if (
			autoCompactWindow?.warning ||
			(raw.autoCompactWindowTokens !== undefined && autoCompactWindow?.tokens === undefined)
		) {
			if (isStrictFile(context.source))
				return invalidConfigValue(
					context,
					['autoCompactWindowTokens'],
					'must be a token count between 100k and 1m',
				)
			if (autoCompactWindow?.warning) configWarnings.add(autoCompactWindow.warning)
		}
		if (
			raw.contextWindowTokens !== undefined &&
			(typeof raw.contextWindowTokens !== 'number' ||
				!Number.isInteger(raw.contextWindowTokens) ||
				raw.contextWindowTokens <= 0)
		) {
			return invalidConfigValue(context, ['contextWindowTokens'], 'must be a positive integer')
		}
		return {
			...(raw.strategy !== undefined ? { strategy: raw.strategy } : {}),
			...(raw.softTargetHeadroom !== undefined
				? { softTargetHeadroom: raw.softTargetHeadroom }
				: {}),
			...(autoCompactWindow?.tokens !== undefined
				? { autoCompactWindowTokens: autoCompactWindow.tokens }
				: {}),
			...(raw.autoCompact !== undefined ? { autoCompact: raw.autoCompact } : {}),
			...(raw.autoCompactPercent !== undefined
				? { autoCompactPercent: raw.autoCompactPercent }
				: {}),
			...(raw.contextWindowTokens !== undefined
				? { contextWindowTokens: raw.contextWindowTokens }
				: {}),
			...(raw.consolidate !== undefined ? { consolidate: raw.consolidate } : {}),
			...(raw.recallEvidence !== undefined ? { recallEvidence: raw.recallEvidence } : {}),
			...(raw.resolveEvidenceQueries !== undefined
				? { resolveEvidenceQueries: raw.resolveEvidenceQueries }
				: {}),
			...(raw.retainedToolPreviewChars !== undefined
				? { retainedToolPreviewChars: raw.retainedToolPreviewChars }
				: {}),
			...(raw.deduplicateObservations !== undefined
				? { deduplicateObservations: raw.deduplicateObservations }
				: {}),
			...(raw.idleCompaction !== undefined ? { idleCompaction: raw.idleCompaction } : {}),
			...(raw.clearStaleResultsAfterIdle !== undefined
				? { clearStaleResultsAfterIdle: raw.clearStaleResultsAfterIdle }
				: {}),
			...(raw.idleCompactionMinTokens !== undefined
				? { idleCompactionMinTokens: raw.idleCompactionMinTokens }
				: {}),
			...(raw.promptCacheTtl !== undefined ? { promptCacheTtl: raw.promptCacheTtl } : {}),
			...(raw.modelSummary !== undefined ? { modelSummary: raw.modelSummary } : {}),
			...(raw.precompute !== undefined ? { precompute: raw.precompute } : {}),
		} as CompactionCliConfig
	},
	additionalDirectories: (v, context) => {
		if (!Array.isArray(v)) return invalidConfigValue(context, [], 'must be a list of directories')
		for (const [index, entry] of v.entries()) {
			if (typeof entry !== 'string' || entry.trim().length === 0) {
				return invalidConfigValue(context, [index], 'must be a directory path')
			}
		}
		return v as readonly string[]
	},
	instructionExcludes: (v, context) => {
		if (!Array.isArray(v))
			return invalidConfigValue(context, [], 'must be a list of paths or globs')
		for (const [index, entry] of v.entries()) {
			if (typeof entry !== 'string' || entry.trim().length === 0) {
				return invalidConfigValue(context, [index], 'must be a path or a glob')
			}
		}
		return v.map((entry) => (entry as string).trim()) as readonly string[]
	},
	includeGitInstructions: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be true or false')
	},
	language: (v, context) => {
		const text = proseSetting(v, context)
		if (text.length > 64)
			return invalidConfigValue(context, [], 'is a language name, 64 characters at most')
		if (/[\r\n\u2028\u2029]/u.test(text))
			return invalidConfigValue(context, [], 'is a language name on one line')
		return text
	},
	timeZone: (v, context) => {
		if (typeof v === 'string' && v.trim().length > 0 && v.length <= 64) return v.trim()
		return invalidConfigValue(context, [], 'must be a zone name such as "Europe/Istanbul"')
	},
	timeFormat: (v, context) => {
		if (v === 'auto' || v === '12-hour' || v === '24-hour') return v
		return invalidConfigValue(context, [], 'must be auto, 12-hour or 24-hour')
	},
	toolResultScreens: (v, context) => {
		if (!Array.isArray(v)) {
			return invalidConfigValue(context, [], 'must be a list of screen names')
		}
		const names = TOOL_RESULT_SCREEN_NAMES.join(', ')
		for (const [index, entry] of v.entries()) {
			if (typeof entry === 'string') {
				if (!isToolResultScreenName(entry)) {
					return invalidConfigValue(context, [index], `must be one of: ${names}`)
				}
				continue
			}
			if (!isConfigMapping(entry)) {
				return invalidConfigValue(
					context,
					[index],
					'must be a screen name, or a mapping with a `name`',
				)
			}
			const { name, ...options } = entry
			if (typeof name !== 'string' || !isToolResultScreenName(name)) {
				return invalidConfigValue(context, [index, 'name'], `must be one of: ${names}`)
			}
			// An option the named screen does not read is refused rather than
			// carried: `{ "name": "injection", "passthroughTools": [...] }`
			// would otherwise install, parse, and exempt nothing, which reads
			// to an operator as the exemption being in force.
			for (const key of Object.keys(options)) {
				if (!TOOL_RESULT_SCREEN_OPTION_KEYS[name].includes(key)) {
					return invalidConfigValue(
						context,
						[index, key],
						`is not an option of the "${name}" screen`,
					)
				}
			}
			const passthroughTools = entry.passthroughTools
			if (passthroughTools === undefined) continue
			if (!Array.isArray(passthroughTools)) {
				return invalidConfigValue(
					context,
					[index, 'passthroughTools'],
					'must be a list of tool names',
				)
			}
			for (const [position, toolName] of passthroughTools.entries()) {
				if (typeof toolName !== 'string' || toolName.trim().length === 0) {
					return invalidConfigValue(
						context,
						[index, 'passthroughTools', position],
						'must be a tool name',
					)
				}
			}
		}
		return v as readonly ToolResultScreenConfig[]
	},
	hooks: (v, context, hookOptions?: ReadHooksOptions) => {
		if (!isConfigMapping(v))
			return invalidConfigValue(context, [], 'must be a mapping of event → list')
		const out: Record<string, HookEntry[]> = {}
		const file = hookOptions?.file ?? hookSourceLabel(context.source)
		const record: ReadHooksOptions['record'] = (file, event, severity, message) => {
			if (isStrictFile(context.source)) invalidConfigValue(context, [event], message)
			;(hookOptions?.record ?? recordHookProblem)(file, event, severity, message)
		}
		for (const [event, entries] of Object.entries(v)) {
			const renamed = Object.hasOwn(RENAMED_PLUGIN_HOOK_EVENTS, event)
				? RENAMED_PLUGIN_HOOK_EVENTS[event]
				: undefined
			if (renamed !== undefined) {
				return invalidConfigValue(context, [event], `was renamed; name it \`${renamed}\``)
			}
			// Either spelling of an event: `pre_tool_use` or `PreToolUse`. Both may be
			// in one file; their entries join.
			const target = hookEventForKey(event)
			if (target === undefined) {
				// A name written the way the common contract writes events, for an
				// event this kernel does not have: said out loud, the other hooks load.
				if (looksLikeWrittenEvent(event) && Array.isArray(entries)) {
					record(file, event, 'problem', `${unknownEventMessage()}.`)
					continue
				}
				return invalidConfigValue(
					context,
					[event],
					`is not a hook event (${SHELL_HOOK_EVENTS.join(', ')})`,
				)
			}
			if (!Array.isArray(entries))
				return invalidConfigValue(context, [event], 'must be a list of hooks')
			const writtenKey = event !== target
			const parsed: HookEntry[] = []
			for (const [index, entry] of entries.entries()) {
				if (isHookGroup(entry) || (writtenKey && isMeantAsGroup(entry))) {
					parsed.push(
						...readHookGroup(target, entry as Record<string, unknown>, index, (severity, message) =>
							record(file, event, severity, message),
						),
					)
					continue
				}
				if (!isConfigMapping(entry)) {
					// Under a PascalCase event (the common shape) one element that is not a
					// mapping is said out loud and the rest of the file loads.
					if (writtenKey) {
						const lost = unreadableElement(target, index)
						record(file, event, lost.severity, lost.message)
						continue
					}
					return invalidConfigValue(context, [event, index], 'must be a mapping with a `command`')
				}
				const raw = entry as Record<string, unknown>
				const kind = raw.type === undefined ? 'command' : raw.type
				if (kind !== 'command' && kind !== 'http' && kind !== 'prompt' && kind !== 'mcp_tool') {
					return invalidConfigValue(
						context,
						[event, index, 'type'],
						'must be "command", "http", "prompt" or "mcp_tool"',
					)
				}
				const allowedKeys = [...HOOK_COMMON_KEYS, ...HOOK_KIND_KEYS[kind]]
				for (const key of Object.keys(entry)) {
					if (!allowedKeys.includes(key)) {
						return invalidConfigValue(
							context,
							[event, index, key],
							kind === 'command' && HOOK_ENTRY_KEYS.includes(key)
								? 'is not a recognized hook setting'
								: `is not a setting of a ${kind} hook`,
						)
					}
				}
				const text = (key: string): string | undefined => {
					const value = raw[key]
					return typeof value === 'string' && value.trim().length > 0 ? value : undefined
				}
				if (kind === 'command' && text('command') === undefined) {
					return invalidConfigValue(
						context,
						[event, index, 'command'],
						'must be a non-empty string',
					)
				}
				if (kind === 'http' && text('url') === undefined) {
					return invalidConfigValue(context, [event, index, 'url'], 'must be a non-empty string')
				}
				if (kind === 'prompt' && text('prompt') === undefined) {
					return invalidConfigValue(context, [event, index, 'prompt'], 'must be a non-empty string')
				}
				if (kind === 'mcp_tool') {
					if (text('server') === undefined) {
						return invalidConfigValue(
							context,
							[event, index, 'server'],
							'must be a non-empty string',
						)
					}
					if (text('tool') === undefined) {
						return invalidConfigValue(context, [event, index, 'tool'], 'must be a non-empty string')
					}
					if (raw.arguments !== undefined && !isConfigMapping(raw.arguments)) {
						return invalidConfigValue(
							context,
							[event, index, 'arguments'],
							'must be a mapping of argument names to values',
						)
					}
				}
				if (raw.matcher !== undefined && typeof raw.matcher !== 'string') {
					return invalidConfigValue(context, [event, index, 'matcher'], 'must be a string')
				}
				if (
					raw.timeoutMs !== undefined &&
					(typeof raw.timeoutMs !== 'number' ||
						!Number.isInteger(raw.timeoutMs) ||
						raw.timeoutMs <= 0)
				) {
					return invalidConfigValue(
						context,
						[event, index, 'timeoutMs'],
						'must be a positive integer',
					)
				}
				if (raw.if !== undefined && text('if') === undefined) {
					return invalidConfigValue(context, [event, index, 'if'], 'must be a non-empty string')
				}
				if (raw.once !== undefined && typeof raw.once !== 'boolean') {
					return invalidConfigValue(context, [event, index, 'once'], 'must be true or false')
				}
				if (raw.statusMessage !== undefined && text('statusMessage') === undefined) {
					return invalidConfigValue(
						context,
						[event, index, 'statusMessage'],
						'must be a non-empty string',
					)
				}
				if (
					raw.onFailure !== undefined &&
					raw.onFailure !== 'continue' &&
					raw.onFailure !== 'block'
				) {
					return invalidConfigValue(
						context,
						[event, index, 'onFailure'],
						'must be "continue" or "block"',
					)
				}
				if (
					raw.toolNames !== undefined &&
					raw.toolNames !== 'namzu' &&
					raw.toolNames !== 'written'
				) {
					return invalidConfigValue(
						context,
						[event, index, 'toolNames'],
						'must be "namzu" or "written"',
					)
				}
				if (raw.async !== undefined && typeof raw.async !== 'boolean') {
					return invalidConfigValue(context, [event, index, 'async'], 'must be true or false')
				}
				if (
					raw.args !== undefined &&
					(!Array.isArray(raw.args) || raw.args.some((item) => typeof item !== 'string'))
				) {
					return invalidConfigValue(context, [event, index, 'args'], 'must be a list of strings')
				}
				if (raw.env !== undefined) {
					const envProblems = shellHookEnvProblems(raw.env)
					if (envProblems.length > 0) {
						return invalidConfigValue(context, [event, index, 'env'], envProblems.join('; '))
					}
				}
				if (
					raw.allowedEnvVars !== undefined &&
					(!Array.isArray(raw.allowedEnvVars) ||
						raw.allowedEnvVars.some((item) => typeof item !== 'string'))
				) {
					return invalidConfigValue(
						context,
						[event, index, 'allowedEnvVars'],
						'must be a list of variable names',
					)
				}
				if (raw.headers !== undefined) {
					if (
						!isConfigMapping(raw.headers) ||
						Object.values(raw.headers).some((item) => typeof item !== 'string')
					) {
						return invalidConfigValue(
							context,
							[event, index, 'headers'],
							'must be a mapping of header names to text',
						)
					}
				}
				if (kind === 'http') {
					let protocol: string | undefined
					try {
						protocol = new URL(raw.url as string).protocol
					} catch {
						protocol = undefined
					}
					if (protocol !== 'http:' && protocol !== 'https:') {
						return invalidConfigValue(
							context,
							[event, index, 'url'],
							'must be an http or https address',
						)
					}
				}
				const shared = {
					...(raw.matcher !== undefined ? { matcher: raw.matcher as string } : {}),
					...(raw.timeoutMs !== undefined ? { timeoutMs: raw.timeoutMs as number } : {}),
					...(raw.if !== undefined ? { if: raw.if as string } : {}),
					...(raw.once !== undefined ? { once: raw.once as boolean } : {}),
					...(raw.statusMessage !== undefined
						? { statusMessage: raw.statusMessage as string }
						: {}),
					...(raw.onFailure !== undefined
						? { onFailure: raw.onFailure as 'continue' | 'block' }
						: {}),
					...(raw.toolNames !== undefined
						? { toolNames: raw.toolNames as 'namzu' | 'written' }
						: {}),
				}
				if (kind === 'http') {
					parsed.push({
						type: 'http',
						url: raw.url as string,
						...(raw.headers !== undefined
							? { headers: raw.headers as Record<string, string> }
							: {}),
						...(raw.allowedEnvVars !== undefined
							? { allowedEnvVars: raw.allowedEnvVars as string[] }
							: {}),
						...shared,
					})
				} else if (kind === 'prompt') {
					parsed.push({ type: 'prompt', prompt: raw.prompt as string, ...shared })
				} else if (kind === 'mcp_tool') {
					parsed.push({
						type: 'mcp_tool',
						server: raw.server as string,
						tool: raw.tool as string,
						...(raw.arguments !== undefined
							? { arguments: raw.arguments as Record<string, unknown> }
							: {}),
						...shared,
					})
				} else {
					parsed.push({
						command: raw.command as string,
						...(raw.args !== undefined ? { args: raw.args as string[] } : {}),
						...(raw.async !== undefined ? { async: raw.async as boolean } : {}),
						...(raw.env !== undefined ? { env: raw.env as Record<string, string> } : {}),
						...shared,
					})
				}
			}
			if (hookOptions?.plugin !== true) {
				// A config file's entry has no plugin to give it a folder: it still runs, and the person is told the name is empty there.
				for (const entry of parsed) {
					const named = pluginVariablesOf(entry)
					if (named.length === 0) continue
					record(
						file,
						event,
						'note',
						`the command \`${(entry as { command: string }).command.slice(0, 60)}\` refers to ${named.map((name) => `$${name}`).join(', ')}, which only a hook entry a plugin ships is given: it is empty here and the command still runs, unless the entry's "env" or your environment sets ${named.length === 1 ? 'it' : 'each'}.`,
					)
				}
			}
			out[target] = [...(out[target] ?? []), ...parsed]
		}
		return out as HooksConfig
	},
	// Shape only; the interactive terminal is the one reader. A mapping with
	// a typo still refuses, because a line that silently never shows is worse.
	statusLine: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		const raw = v as {
			type?: unknown
			command?: unknown
			padding?: unknown
			refreshInterval?: unknown
		}
		for (const key of Object.keys(v)) {
			if (!STATUS_LINE_KEYS.includes(key)) {
				return invalidConfigValue(
					context,
					[key],
					`is not a statusLine setting (${STATUS_LINE_KEYS.join(', ')})`,
				)
			}
		}
		if (raw.type !== undefined && raw.type !== 'command')
			return invalidConfigValue(context, ['type'], 'must be command')
		if (typeof raw.command !== 'string' || raw.command.trim().length === 0)
			return invalidConfigValue(context, ['command'], 'must be a non-empty string')
		if (
			raw.padding !== undefined &&
			(typeof raw.padding !== 'number' || !Number.isInteger(raw.padding) || raw.padding < 0)
		)
			return invalidConfigValue(context, ['padding'], 'must be a whole number, 0 or more')
		if (
			raw.refreshInterval !== undefined &&
			(typeof raw.refreshInterval !== 'number' ||
				!Number.isFinite(raw.refreshInterval) ||
				raw.refreshInterval < 1)
		)
			return invalidConfigValue(
				context,
				['refreshInterval'],
				'must be a number of seconds, 1 or more',
			)
		return {
			command: raw.command,
			...(raw.type !== undefined ? { type: 'command' as const } : {}),
			...(raw.padding !== undefined ? { padding: raw.padding } : {}),
			...(raw.refreshInterval !== undefined ? { refreshInterval: raw.refreshInterval } : {}),
		}
	},
	browser: (v, context) => readBrowserConfig(v, context),
	computerUse: (v, context) => readComputerUseConfig(v, context),
	progressNudge: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		for (const key of Object.keys(v)) {
			if (key !== 'mode' && key !== 'afterSeconds' && key !== 'afterCalls') {
				return invalidConfigValue(
					context,
					[key],
					'is not a progressNudge setting (mode, afterSeconds, afterCalls)',
				)
			}
		}
		const raw = v as { mode?: unknown; afterSeconds?: unknown; afterCalls?: unknown }
		if (raw.mode !== undefined && !['auto', 'on', 'off'].includes(raw.mode as string))
			return invalidConfigValue(context, ['mode'], 'must be auto, on or off')
		for (const key of ['afterSeconds', 'afterCalls'] as const) {
			const value = raw[key]
			if (
				value !== undefined &&
				(typeof value !== 'number' || !Number.isInteger(value) || value < 1)
			)
				return invalidConfigValue(context, [key], 'must be a whole number, 1 or more')
		}
		return {
			...(raw.mode !== undefined ? { mode: raw.mode as 'auto' | 'on' | 'off' } : {}),
			...(raw.afterSeconds !== undefined ? { afterSeconds: raw.afterSeconds as number } : {}),
			...(raw.afterCalls !== undefined ? { afterCalls: raw.afterCalls as number } : {}),
		}
	},
	semanticSearch: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		for (const [key, value] of Object.entries(v)) {
			switch (key) {
				case 'mode':
					if (value !== 'auto' && value !== 'on' && value !== 'off')
						return invalidConfigValue(context, [key], 'must be auto, on or off')
					break
				case 'provider':
					if (value !== 'ollama' && value !== 'lmstudio' && value !== 'openai-compatible')
						return invalidConfigValue(
							context,
							[key],
							'must identify a supported embedding provider',
						)
					break
				case 'model':
					if (typeof value !== 'string' || !value.trim())
						return invalidConfigValue(context, [key], 'must name an embedding model')
					break
				case 'baseUrl': {
					const url = typeof value === 'string' ? URL.parse(value) : null
					if (
						!url ||
						!['http:', 'https:'].includes(url.protocol) ||
						url.username ||
						url.password ||
						url.search ||
						url.hash
					)
						return invalidConfigValue(
							context,
							[key],
							'must be an HTTP or HTTPS API root without credentials, a query or a fragment',
						)
					break
				}
				case 'apiKeyEnv':
					if (typeof value !== 'string' || !/^[A-Za-z_][A-Za-z_0-9]*$/u.test(value))
						return invalidConfigValue(context, [key], 'must name an environment variable')
					break
				default:
					return invalidConfigValue(context, [key], 'is not a semantic search setting')
			}
		}
		return v as NonNullable<NamzuCliConfig['semanticSearch']>
	},
	codeAnalysis: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		for (const key of Object.keys(v)) {
			if (key !== 'enabled') {
				return invalidConfigValue(context, [key], 'is not a codeAnalysis setting (enabled)')
			}
		}
		const raw = v as { enabled?: unknown }
		if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean')
			return invalidConfigValue(context, ['enabled'], 'must be true or false')
		return raw.enabled !== undefined ? { enabled: raw.enabled } : {}
	},
	imageGeneration: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		for (const key of Object.keys(v)) {
			if (key !== 'enabled') {
				return invalidConfigValue(context, [key], 'is not an imageGeneration setting (enabled)')
			}
		}
		const raw = v as { enabled?: unknown }
		if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean')
			return invalidConfigValue(context, ['enabled'], 'must be true or false')
		return raw.enabled !== undefined ? { enabled: raw.enabled } : {}
	},
	web: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		for (const key of Object.keys(v)) {
			if (key !== 'fetch' && key !== 'search' && key !== 'backend')
				return invalidConfigValue(context, [key], 'is not a recognized web setting')
		}
		const raw = v as { fetch?: unknown; search?: unknown; backend?: unknown }
		if (
			raw.backend !== undefined &&
			raw.backend !== 'auto' &&
			raw.backend !== 'exa' &&
			raw.backend !== 'native'
		)
			return invalidConfigValue(context, ['backend'], 'must be auto, exa or native')
		if (raw.search === 'cached' && raw.backend === 'exa')
			return invalidConfigValue(context, ['backend'], 'cached search requires native')
		if (
			raw.search !== undefined &&
			(typeof raw.search !== 'string' || !['off', 'cached', 'live'].includes(raw.search))
		) {
			return invalidConfigValue(context, ['search'], 'must be off, cached, or live')
		}
		if (raw.fetch !== undefined && typeof raw.fetch !== 'boolean') {
			return invalidConfigValue(context, ['fetch'], 'must be a boolean')
		}
		return raw as WebConfig
	},
	limits: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		for (const key of Object.keys(v)) {
			if (
				![
					'maxIterations',
					'maxResponseTokens',
					'maxReasoningTokens',
					'doneGate',
					'maxHookRefusals',
					'tokenBudget',
					'timeoutMs',
					'waitForProviderMs',
					'costLimitUsd',
				].includes(key)
			)
				return invalidConfigValue(
					context,
					[key],
					'is not a limit (maxIterations, maxResponseTokens, maxReasoningTokens, doneGate, maxHookRefusals, tokenBudget, timeoutMs, waitForProviderMs, costLimitUsd)',
				)
			const value = (v as Record<string, unknown>)[key]
			if (key === 'doneGate') {
				if (typeof value !== 'boolean')
					return invalidConfigValue(context, [key], 'must be true or false')
				continue
			}
			if (key === 'costLimitUsd') {
				if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
					return invalidConfigValue(context, [key], 'must be a number of dollars, 0 or more')
				continue
			}
			const minimum = key === 'waitForProviderMs' || key === 'maxResponseTokens' ? 1 : 0
			if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum)
				return invalidConfigValue(context, [key], `must be a safe whole number at least ${minimum}`)
			if (key === 'timeoutMs' && value > 2_147_483_647)
				return invalidConfigValue(
					context,
					[key],
					'must be at most 2147483647 milliseconds; use 0 for unlimited',
				)
		}
		return v as TurnLimitsConfig
	},
	goal: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		for (const key of Object.keys(v)) {
			const value = (v as Record<string, unknown>)[key]
			switch (key) {
				case 'confirmedBy':
					if (value !== 'model' && value !== 'record')
						return invalidConfigValue(context, [key], 'must be model or record')
					break
				case 'maxRounds':
				case 'tokenBudget':
				case 'stallRounds':
				case 'checkInEvery': {
					const minimum = key === 'checkInEvery' ? 0 : 1
					if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum)
						return invalidConfigValue(
							context,
							[key],
							`must be a safe whole number at least ${minimum}`,
						)
					break
				}
				case 'judgeModel':
					if (typeof value !== 'string' || value.trim() === '')
						return invalidConfigValue(context, [key], 'must be a model name, as provider/model')
					break
				case 'gateMaxFailures':
					if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
						return invalidConfigValue(context, [key], 'must be a safe whole number at least 1')
					break
				case 'gates': {
					if (!Array.isArray(value))
						return invalidConfigValue(context, [key], 'must be a list of gates')
					if (value.length > GOAL_GATE_MAX_ENTRIES)
						return invalidConfigValue(
							context,
							[key],
							`may have at most ${GOAL_GATE_MAX_ENTRIES} gates`,
						)
					for (const [index, gate] of value.entries()) {
						const parsed = parseGoalGateEntry(gate)
						if (!parsed.ok) return invalidConfigValue(context, [key, String(index)], parsed.problem)
					}
					break
				}
				default:
					return invalidConfigValue(
						context,
						[key],
						'is not a goal setting (confirmedBy, maxRounds, checkInEvery, tokenBudget, stallRounds, judgeModel, gates, gateMaxFailures)',
					)
			}
		}
		return v as GoalCliConfig
	},
	handBack: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		for (const key of Object.keys(v)) {
			if (key !== 'enabled')
				return invalidConfigValue(context, [key], 'is not a handBack setting (enabled)')
			if (typeof (v as Record<string, unknown>)[key] !== 'boolean')
				return invalidConfigValue(context, [key], 'must be true or false')
		}
		return v as HandBackCliConfig
	},
	worktrees: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		const raw = v as Record<string, unknown>
		for (const key of Object.keys(raw))
			if (
				key !== 'branchPrefix' &&
				key !== 'location' &&
				key !== 'sparseFolders' &&
				key !== 'baseRef' &&
				key !== 'symlinkDirectories'
			)
				return invalidConfigValue(
					context,
					[key],
					'is not a worktrees setting (branchPrefix, location, sparseFolders, baseRef, symlinkDirectories)',
				)
		if (
			raw.baseRef !== undefined &&
			!(WORKTREE_BASE_REFS as readonly unknown[]).includes(raw.baseRef)
		)
			return invalidConfigValue(
				context,
				['baseRef'],
				`must be one of ${WORKTREE_BASE_REFS.join(', ')}`,
			)
		if (raw.symlinkDirectories !== undefined) {
			if (!Array.isArray(raw.symlinkDirectories))
				return invalidConfigValue(context, ['symlinkDirectories'], 'must be a list of folders')
			for (const [index, entry] of raw.symlinkDirectories.entries()) {
				const problem = typeof entry === 'string' ? symlinkDirectoryProblem(entry) : 'Write text.'
				if (problem) return invalidConfigValue(context, ['symlinkDirectories', index], problem)
			}
		}
		if (raw.branchPrefix !== undefined) {
			const problem =
				typeof raw.branchPrefix === 'string' ? branchPrefixProblem(raw.branchPrefix) : 'Write text.'
			if (problem) return invalidConfigValue(context, ['branchPrefix'], problem)
		}
		if (raw.location !== undefined) {
			const problem =
				typeof raw.location === 'string'
					? worktreeLocationShapeProblem(raw.location)
					: 'Write text.'
			if (problem) return invalidConfigValue(context, ['location'], problem)
		}
		if (raw.sparseFolders !== undefined) {
			if (!Array.isArray(raw.sparseFolders))
				return invalidConfigValue(context, ['sparseFolders'], 'must be a list of folders')
			for (const [index, entry] of raw.sparseFolders.entries()) {
				const problem = typeof entry === 'string' ? sparseFolderProblem(entry) : 'Write text.'
				if (problem) return invalidConfigValue(context, ['sparseFolders', index], problem)
			}
		}
		return raw as WorktreesCliConfig
	},
	statusMarks: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be a boolean')
	},
	effort: (v, context) => {
		if (typeof v === 'string' && (REASONING_EFFORT_LEVELS as readonly string[]).includes(v))
			return v as ReasoningEffort
		return invalidConfigValue(
			context,
			[],
			`must be one of ${REASONING_EFFORT_LEVELS.join(', ')}; leave it out for the model's own default`,
		)
	},
	fast: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be true or false')
	},
	respectGitignore: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be true or false')
	},
	closingSummary: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be true or false')
	},
	agentSettings: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be true or false')
	},
	outputStyle: (v, context) => proseSetting(v, context),
	attribution: (v, context) => proseSetting(v, context),
	promptSuggestions: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be true or false')
	},
	archiveInactive: (v, context) => {
		if (v === 'never' || v === '1d' || v === '7d' || v === '30d') return v
		return invalidConfigValue(context, [], 'must be never, 1d, 7d or 30d')
	},
	cleanupPeriodDays: (v, context) => {
		if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1) return v
		return invalidConfigValue(
			context,
			[],
			'must be a whole number of days, at least 1; to keep everything, set a large number such as 3650',
		)
	},
	promptHistory: (v, context) => {
		if (typeof v === 'boolean') return v
		return invalidConfigValue(context, [], 'must be true or false')
	},
	workflow: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		const caps = { maxConcurrency: 16, maxAgents: 1000 } as const
		for (const key of Object.keys(v)) {
			const value = (v as Record<string, unknown>)[key]
			if (key === 'enabled' || key === 'keywordTrigger') {
				if (typeof value !== 'boolean')
					return invalidConfigValue(context, [key], 'must be true or false')
				continue
			}
			if (key === 'sizeGuideline') {
				if (!isWorkflowSizeGuideline(value))
					return invalidConfigValue(
						context,
						[key],
						'must be one of unrestricted, small, medium or large',
					)
				continue
			}
			if (key === 'sizeWarningTokens') {
				if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
					return invalidConfigValue(context, [key], 'must be a whole number of at least 1')
				continue
			}
			if (key !== 'maxConcurrency' && key !== 'maxAgents')
				return invalidConfigValue(
					context,
					[key],
					'is not a workflow setting (enabled, keywordTrigger, maxConcurrency, maxAgents, sizeGuideline, sizeWarningTokens)',
				)
			if (
				typeof value !== 'number' ||
				!Number.isSafeInteger(value) ||
				value < 1 ||
				value > caps[key]
			)
				return invalidConfigValue(context, [key], `must be a whole number from 1 to ${caps[key]}`)
		}
		return v as WorkflowCliConfig
	},
	plugins: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		const known = new Set([
			'enabled',
			'autoDiscovery',
			'allowedScopes',
			'hookTimeoutMs',
			'blockedMarketplaces',
			'allowedMarketplaces',
			'disableLaunchSources',
			'lockCustomization',
		])
		for (const key of Object.keys(v)) {
			if (!known.has(key)) {
				return invalidConfigValue(context, [key], 'is not a recognized plugin setting')
			}
		}
		const raw = v as {
			enabled?: unknown
			autoDiscovery?: unknown
			allowedScopes?: unknown
			hookTimeoutMs?: unknown
			blockedMarketplaces?: unknown
			allowedMarketplaces?: unknown
			disableLaunchSources?: unknown
			lockCustomization?: unknown
		}
		const sourceList = (
			key: 'blockedMarketplaces' | 'allowedMarketplaces',
			emptyOk: boolean,
		): readonly PolicyEntry[] | undefined => {
			const value = raw[key]
			if (value === undefined) return undefined
			if (!Array.isArray(value)) return invalidConfigValue(context, [key], 'must be a list')
			if (value.length > 500)
				return invalidConfigValue(context, [key], 'may list at most 500 entries')
			if (!emptyOk && value.length === 0) return undefined
			for (const [index, entry] of value.entries()) {
				const problem = policyEntryProblem(entry)
				if (problem !== undefined) return invalidConfigValue(context, [key, index], problem)
			}
			return (value as PolicyEntry[]).map((entry) =>
				typeof entry === 'string'
					? entry.trim()
					: 'address' in entry
						? {
								address: entry.address.trim(),
								...(entry.ref !== undefined ? { ref: entry.ref } : {}),
							}
						: { ...entry },
			)
		}
		const blockedMarketplaces = sourceList('blockedMarketplaces', false)
		// An empty allow list is a policy (nothing is admitted), so it is kept.
		const allowedMarketplaces = sourceList('allowedMarketplaces', true)
		if (raw.disableLaunchSources !== undefined && typeof raw.disableLaunchSources !== 'boolean')
			return invalidConfigValue(context, ['disableLaunchSources'], 'must be a boolean')
		let lockCustomization: CustomisationLockSetting | undefined
		if (raw.lockCustomization !== undefined) {
			const lock = raw.lockCustomization
			if (typeof lock === 'boolean') lockCustomization = lock
			else if (Array.isArray(lock)) {
				// A name this version does not know locks nothing, so a typo is refused, not ignored.
				const bad = lock.findIndex(
					(name) => !(CUSTOMISATION_SURFACES as readonly unknown[]).includes(name),
				)
				if (bad >= 0)
					return invalidConfigValue(
						context,
						['lockCustomization', bad],
						`must be one of ${CUSTOMISATION_SURFACES.join(', ')}`,
					)
				lockCustomization = [...new Set(lock as CustomisationSurface[])]
			} else
				return invalidConfigValue(
					context,
					['lockCustomization'],
					`must be true, false or a list of ${CUSTOMISATION_SURFACES.join(', ')}`,
				)
		}
		if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
			return invalidConfigValue(context, ['enabled'], 'must be a boolean')
		}
		if (raw.autoDiscovery !== undefined && typeof raw.autoDiscovery !== 'boolean') {
			return invalidConfigValue(context, ['autoDiscovery'], 'must be a boolean')
		}
		let allowedScopes: PluginConfig['allowedScopes']
		if (raw.allowedScopes !== undefined) {
			if (!Array.isArray(raw.allowedScopes)) {
				return invalidConfigValue(context, ['allowedScopes'], 'must be a list')
			}
			const invalidIndex = raw.allowedScopes.findIndex(
				(scope) => scope !== 'project' && scope !== 'user',
			)
			if (invalidIndex >= 0) {
				return invalidConfigValue(
					context,
					['allowedScopes', invalidIndex],
					'must be one of "project" or "user"',
				)
			}
			if (new Set(raw.allowedScopes).size !== raw.allowedScopes.length) {
				return invalidConfigValue(context, ['allowedScopes'], 'must not contain duplicates')
			}
			allowedScopes = raw.allowedScopes as readonly ('project' | 'user')[]
		}
		if (
			raw.hookTimeoutMs !== undefined &&
			(!Number.isInteger(raw.hookTimeoutMs) ||
				(raw.hookTimeoutMs as number) <= 0 ||
				(raw.hookTimeoutMs as number) > 2_147_483_647)
		) {
			return invalidConfigValue(
				context,
				['hookTimeoutMs'],
				'must be an integer from 1 to 2147483647',
			)
		}
		return {
			...(raw.enabled !== undefined ? { enabled: raw.enabled } : {}),
			...(raw.autoDiscovery !== undefined ? { autoDiscovery: raw.autoDiscovery } : {}),
			...(allowedScopes !== undefined ? { allowedScopes } : {}),
			...(raw.hookTimeoutMs !== undefined ? { hookTimeoutMs: raw.hookTimeoutMs as number } : {}),
			...(blockedMarketplaces !== undefined ? { blockedMarketplaces } : {}),
			...(allowedMarketplaces !== undefined ? { allowedMarketplaces } : {}),
			...(raw.disableLaunchSources !== undefined
				? { disableLaunchSources: raw.disableLaunchSources }
				: {}),
			...(lockCustomization !== undefined ? { lockCustomization } : {}),
		}
	},
	// Read field by field rather than shape-only, unlike the two above.
	// Those hand their entries to a compiler that reports a bad one by name;
	// this one is consumed directly, and a misspelled `require_isolation` or
	// a string where a list belongs would otherwise become "no requirement"
	// — a security control silently downgraded by a typo, which is the
	// failure this whole change exists to remove.
	sandbox: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		rejectUnknownKeys(v, context, [
			'enabled',
			'allowEscape',
			'allowUnattendedEscape',
			'requireIsolation',
			'workspace',
			'teardownTimeoutMs',
		])
		const raw = v as {
			enabled?: unknown
			allowEscape?: unknown
			allowUnattendedEscape?: unknown
			requireIsolation?: unknown
			workspace?: unknown
			teardownTimeoutMs?: unknown
		}
		for (const key of ['enabled', 'allowEscape', 'allowUnattendedEscape'] as const) {
			if (raw[key] !== undefined && typeof raw[key] !== 'boolean') {
				return invalidConfigValue(context, [key], 'must be a boolean')
			}
		}
		if (raw.requireIsolation !== undefined && !Array.isArray(raw.requireIsolation)) {
			return invalidConfigValue(context, ['requireIsolation'], 'must be a list')
		}
		const requireIsolation = raw.requireIsolation as unknown[] | undefined
		const invalidIndex = requireIsolation?.findIndex(
			(value) => value !== 'filesystem' && value !== 'network' && value !== 'process',
		)
		if (invalidIndex !== undefined && invalidIndex >= 0) {
			return invalidConfigValue(
				context,
				['requireIsolation', invalidIndex],
				'must be one of "filesystem", "network", or "process"',
			)
		}
		if (
			raw.workspace !== undefined &&
			raw.workspace !== 'working-directory' &&
			raw.workspace !== 'ephemeral'
		) {
			return invalidConfigValue(
				context,
				['workspace'],
				'must be one of "working-directory" or "ephemeral"',
			)
		}
		if (
			raw.teardownTimeoutMs !== undefined &&
			(!Number.isInteger(raw.teardownTimeoutMs) ||
				(raw.teardownTimeoutMs as number) < 0 ||
				(raw.teardownTimeoutMs as number) > 2_147_483_647)
		) {
			return invalidConfigValue(
				context,
				['teardownTimeoutMs'],
				'must be an integer from 0 to 2147483647',
			)
		}
		return {
			...(raw.enabled !== undefined ? { enabled: raw.enabled as boolean } : {}),
			...(raw.allowEscape !== undefined ? { allowEscape: raw.allowEscape as boolean } : {}),
			...(raw.allowUnattendedEscape !== undefined
				? { allowUnattendedEscape: raw.allowUnattendedEscape as boolean }
				: {}),
			...(requireIsolation !== undefined
				? {
						requireIsolation: requireIsolation as readonly ('filesystem' | 'network' | 'process')[],
					}
				: {}),
			...(raw.workspace !== undefined
				? { workspace: raw.workspace as 'working-directory' | 'ephemeral' }
				: {}),
			...(raw.teardownTimeoutMs !== undefined
				? { teardownTimeoutMs: raw.teardownTimeoutMs as number }
				: {}),
		}
	},
	// Field by field, for the same reason as `sandbox` and one stronger:
	// this one decides whether conversation content leaves the machine. A
	// misspelled `redacters` read shape-only could change the export's security
	// posture while it still ran. A malformed known field therefore refuses the
	// config rather than selecting either "off" or a different redactor set.
	telemetry: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		rejectUnknownKeys(v, context, ['sessionExport', 'otlp'])
		const raw = v as { sessionExport?: unknown; otlp?: unknown }
		let otlp: OtlpExportConfig | undefined
		if (raw.otlp !== undefined) {
			if (!isConfigMapping(raw.otlp))
				return invalidConfigValue(context, ['otlp'], 'must be a mapping')
			rejectUnknownKeys(raw.otlp, context, ['endpoint', 'headers'], ['otlp'])
			const o = raw.otlp as { endpoint?: unknown; headers?: unknown }
			if (o.endpoint !== undefined && (typeof o.endpoint !== 'string' || o.endpoint === '')) {
				return invalidConfigValue(context, ['otlp', 'endpoint'], 'must be a non-empty string')
			}
			let headers: Record<string, string> | undefined
			if (o.headers !== undefined) {
				if (!isConfigMapping(o.headers)) {
					return invalidConfigValue(context, ['otlp', 'headers'], 'must be a mapping')
				}
				headers = {}
				for (const [name, value] of Object.entries(o.headers as Record<string, unknown>)) {
					if (typeof value !== 'string') {
						return invalidConfigValue(context, ['otlp', 'headers', name], 'must be a string')
					}
					headers[name] = value
				}
			}
			otlp = {
				...(o.endpoint !== undefined ? { endpoint: o.endpoint as string } : {}),
				...(headers ? { headers } : {}),
			}
		}
		if (raw.sessionExport === undefined) return otlp ? { otlp } : {}
		const se = raw.sessionExport
		if (!isConfigMapping(se)) {
			return invalidConfigValue(context, ['sessionExport'], 'must be a mapping')
		}
		rejectUnknownKeys(se, context, ['destination', 'eventTypes', 'redactors'], ['sessionExport'])
		const entry = se as {
			destination?: unknown
			eventTypes?: unknown
			redactors?: unknown
		}

		// No destination, no export. There is nothing to fall back to and
		// nothing safe to guess.
		if (typeof entry.destination !== 'string' || entry.destination.length === 0) {
			return invalidConfigValue(
				context,
				['sessionExport', 'destination'],
				'must be a non-empty string',
			)
		}

		let eventTypes: readonly string[] | undefined
		if (entry.eventTypes !== undefined) {
			if (!Array.isArray(entry.eventTypes)) {
				return invalidConfigValue(context, ['sessionExport', 'eventTypes'], 'must be a list')
			}
			const invalidIndex = entry.eventTypes.findIndex((event) => typeof event !== 'string')
			if (invalidIndex >= 0) {
				return invalidConfigValue(
					context,
					['sessionExport', 'eventTypes', invalidIndex],
					'must be a string',
				)
			}
			eventTypes = entry.eventTypes as readonly string[]
		}

		let redactors: readonly SessionExportRedactorName[] | undefined
		if (entry.redactors !== undefined) {
			if (!Array.isArray(entry.redactors)) {
				return invalidConfigValue(context, ['sessionExport', 'redactors'], 'must be a list')
			}
			const invalidIndex = entry.redactors.findIndex((redactor) => redactor !== 'secrets')
			if (invalidIndex >= 0) {
				return invalidConfigValue(
					context,
					['sessionExport', 'redactors', invalidIndex],
					'must be "secrets"',
				)
			}
			redactors = entry.redactors as readonly SessionExportRedactorName[]
		}

		return {
			...(otlp ? { otlp } : {}),
			sessionExport: {
				destination: entry.destination,
				...(eventTypes !== undefined ? { eventTypes } : {}),
				...(redactors !== undefined ? { redactors } : {}),
			},
		}
	},
	// TUI notifications are terminal escape writes only. Invalid nested values
	// refuse rather than silently selecting a different event/protocol or
	// disabling the feature the operator explicitly configured.
	skills: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		for (const key of Object.keys(v)) {
			if (!SKILLS_CONFIG_KEYS.includes(key)) {
				return invalidConfigValue(
					context,
					[key],
					`is not a skills setting (${SKILLS_CONFIG_KEYS.join(', ')})`,
				)
			}
		}
		const raw = v as {
			builtin?: unknown
			disabled?: unknown
			overrides?: unknown
			suggest?: unknown
			suggestMinToolCalls?: unknown
		}
		if (raw.builtin !== undefined && typeof raw.builtin !== 'boolean') {
			return invalidConfigValue(context, ['builtin'], 'must be true or false')
		}
		if (raw.suggest !== undefined && typeof raw.suggest !== 'boolean') {
			return invalidConfigValue(context, ['suggest'], 'must be true or false')
		}
		if (
			raw.suggestMinToolCalls !== undefined &&
			(typeof raw.suggestMinToolCalls !== 'number' ||
				!Number.isInteger(raw.suggestMinToolCalls) ||
				raw.suggestMinToolCalls < 1)
		) {
			return invalidConfigValue(
				context,
				['suggestMinToolCalls'],
				'must be a whole number of at least 1',
			)
		}
		if (
			raw.disabled !== undefined &&
			(!Array.isArray(raw.disabled) ||
				raw.disabled.some((name) => typeof name !== 'string' || name.trim() === ''))
		) {
			return invalidConfigValue(context, ['disabled'], 'must be a list of skill names')
		}
		let overrides: Record<string, SkillOverride> | undefined
		if (raw.overrides !== undefined) {
			if (!isConfigMapping(raw.overrides)) {
				return invalidConfigValue(
					context,
					['overrides'],
					'must be a mapping from a skill name to a state',
				)
			}
			overrides = {}
			for (const [name, state] of Object.entries(raw.overrides)) {
				if (!(SKILL_OVERRIDE_STATES as readonly unknown[]).includes(state)) {
					return invalidConfigValue(
						context,
						['overrides', name],
						`must be one of ${SKILL_OVERRIDE_STATES.join(', ')}`,
					)
				}
				overrides[name] = state as SkillOverride
			}
		}
		return {
			...(raw.builtin !== undefined ? { builtin: raw.builtin as boolean } : {}),
			...(overrides !== undefined ? { overrides } : {}),
			...(raw.disabled !== undefined
				? { disabled: (raw.disabled as string[]).map((name) => name.trim()) }
				: {}),
			...(raw.suggest !== undefined ? { suggest: raw.suggest as boolean } : {}),
			...(raw.suggestMinToolCalls !== undefined
				? { suggestMinToolCalls: raw.suggestMinToolCalls as number }
				: {}),
		}
	},
	decision: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		const raw = v as Record<string, unknown>
		const requireString = (key: string): string => {
			const value = raw[key]
			if (typeof value !== 'string' || value.length === 0) {
				return invalidConfigValue(context, [key], 'must be a non-empty string')
			}
			return value
		}
		const optionalString = (key: string): string | undefined => {
			if (raw[key] === undefined) return undefined
			return requireString(key)
		}
		const allow = (keys: readonly string[], provider: string): void => {
			for (const key of Object.keys(raw)) {
				if (!keys.includes(key)) {
					invalidConfigValue(
						context,
						[key],
						`is not a decision setting for provider "${provider}" (${keys.join(', ')})`,
					)
				}
			}
		}
		// Each point is `off`, `shadow` or `on`; an unknown point or mode is refused by name.
		const readPoints = (): DecisionPointsConfig | undefined => {
			const value = raw.points
			if (value === undefined) return undefined
			if (!isConfigMapping(value))
				return invalidConfigValue(context, ['points'], 'must be a mapping')
			const out: Partial<Record<DecisionPointId, DecisionPointMode>> = {}
			for (const [name, mode] of Object.entries(value)) {
				// A name from before the points had one-word names still works.
				const point = (DECISION_POINT_IDS as readonly string[]).includes(name)
					? (name as DecisionPointId)
					: LEGACY_DECISION_POINT_NAMES[name]
				if (point === undefined) {
					return invalidConfigValue(
						context,
						['points', name],
						`is not a decision point (${DECISION_POINT_IDS.join(', ')})`,
					)
				}
				if (mode !== 'off' && mode !== 'shadow' && mode !== 'on') {
					return invalidConfigValue(context, ['points', name], 'must be "off", "shadow" or "on"')
				}
				if (out[point] !== undefined) {
					return invalidConfigValue(
						context,
						['points', name],
						`names the "${point}" point a second time (an old name and the new one)`,
					)
				}
				out[point] = mode
			}
			return out
		}
		if (raw.provider === 'azure') {
			allow(['provider', 'endpoint', 'deployment', 'tokenEnv', 'apiKeyEnv', 'points'], 'azure')
			const tokenEnv = optionalString('tokenEnv')
			const apiKeyEnv = optionalString('apiKeyEnv')
			if (tokenEnv !== undefined && apiKeyEnv !== undefined) {
				return invalidConfigValue(
					context,
					['apiKeyEnv'],
					'cannot be set together with tokenEnv: a request carries a key or a bearer token, not both',
				)
			}
			const points = readPoints()
			return {
				...(points !== undefined ? { points } : {}),
				provider: 'azure' as const,
				endpoint: requireString('endpoint'),
				deployment: requireString('deployment'),
				...(tokenEnv !== undefined ? { tokenEnv } : {}),
				...(apiKeyEnv !== undefined ? { apiKeyEnv } : {}),
			}
		}
		if (raw.provider === 'http') {
			allow(['provider', 'url', 'model', 'apiKeyEnv', 'points'], 'http')
			const model = optionalString('model')
			const apiKeyEnv = optionalString('apiKeyEnv')
			const points = readPoints()
			return {
				...(points !== undefined ? { points } : {}),
				provider: 'http' as const,
				url: requireString('url'),
				...(model !== undefined ? { model } : {}),
				...(apiKeyEnv !== undefined ? { apiKeyEnv } : {}),
			}
		}
		return invalidConfigValue(context, ['provider'], 'must be "azure" or "http"')
	},
	model: (v, context) => {
		if (v === 'auto') return 'auto' as const
		return invalidConfigValue(
			context,
			[],
			'must be "auto" (pin a specific model with --model or /model instead)',
		)
	},
	routing: (v, context) => readRoutingConfig(v, context),
	smallModel: (v, context) => {
		// One token: no whitespace and no control character, which no model id holds.
		const named = typeof v === 'string' ? v.trim() : ''
		if (named.length > 0 && [...named].every((char) => !/\s/u.test(char) && char >= ' '))
			return named
		return invalidConfigValue(
			context,
			[],
			'must be a model id, or "provider/model" (for example "anthropic/claude-haiku-4-5")',
		)
	},
	schedule: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		for (const key of Object.keys(v)) {
			if (key !== 'maxConcurrentRuns' && key !== 'notifications') {
				return invalidConfigValue(
					context,
					[key],
					'is not a schedule setting (maxConcurrentRuns, notifications)',
				)
			}
		}
		const raw = v as { maxConcurrentRuns?: unknown; notifications?: unknown }
		if (
			raw.maxConcurrentRuns !== undefined &&
			(typeof raw.maxConcurrentRuns !== 'number' ||
				!Number.isSafeInteger(raw.maxConcurrentRuns) ||
				raw.maxConcurrentRuns < 1 ||
				raw.maxConcurrentRuns > 16)
		) {
			return invalidConfigValue(
				context,
				['maxConcurrentRuns'],
				'must be a whole number from 1 to 16',
			)
		}
		if (raw.notifications !== undefined && typeof raw.notifications !== 'boolean') {
			return invalidConfigValue(context, ['notifications'], 'must be a boolean')
		}
		return {
			...(raw.maxConcurrentRuns !== undefined
				? { maxConcurrentRuns: raw.maxConcurrentRuns as number }
				: {}),
			...(raw.notifications !== undefined ? { notifications: raw.notifications as boolean } : {}),
		}
	},
	// Shape only: the words themselves are matched by the interactive
	// terminal, which is the only reader. A wrong key or value still refuses,
	// because an operator who wrote `enabled: flase` believes it is off.
	composerTriggers: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		for (const key of Object.keys(v)) {
			if (!COMPOSER_TRIGGERS_KEYS.includes(key)) {
				return invalidConfigValue(
					context,
					[key],
					`is not a composerTriggers setting (${COMPOSER_TRIGGERS_KEYS.join(', ')})`,
				)
			}
		}
		const raw = v as {
			enabled?: unknown
			suggest?: unknown
			languages?: unknown
			builtin?: unknown
		}
		for (const key of ['enabled', 'suggest'] as const) {
			if (raw[key] !== undefined && typeof raw[key] !== 'boolean')
				return invalidConfigValue(context, [key], 'must be true or false')
		}
		let languages: ComposerTriggerLanguage[] | undefined
		if (raw.languages !== undefined) {
			if (!Array.isArray(raw.languages))
				return invalidConfigValue(context, ['languages'], 'must be a list: en, tr')
			languages = []
			for (const [index, language] of raw.languages.entries()) {
				if (!COMPOSER_TRIGGER_LANGUAGES.includes(language as ComposerTriggerLanguage))
					return invalidConfigValue(context, ['languages', index], 'must be en or tr')
				languages.push(language as ComposerTriggerLanguage)
			}
		}
		let builtin: Partial<Record<ComposerTriggerId, ComposerTriggerArming>> | undefined
		if (raw.builtin !== undefined) {
			if (!isConfigMapping(raw.builtin))
				return invalidConfigValue(
					context,
					['builtin'],
					'must be a mapping of trigger to arm, suggest or off',
				)
			builtin = {}
			for (const [id, arming] of Object.entries(raw.builtin)) {
				if (!COMPOSER_TRIGGER_IDS.includes(id as ComposerTriggerId))
					return invalidConfigValue(
						context,
						['builtin', id],
						`is not a built-in trigger (${COMPOSER_TRIGGER_IDS.join(', ')})`,
					)
				if (arming !== 'arm' && arming !== 'suggest' && arming !== 'off')
					return invalidConfigValue(context, ['builtin', id], 'must be arm, suggest or off')
				builtin[id as ComposerTriggerId] = arming
			}
		}
		return {
			...(raw.enabled !== undefined ? { enabled: raw.enabled as boolean } : {}),
			...(raw.suggest !== undefined ? { suggest: raw.suggest as boolean } : {}),
			...(languages !== undefined ? { languages } : {}),
			...(builtin !== undefined ? { builtin } : {}),
		}
	},
	tui: (v, context) => {
		if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
		rejectUnknownKeys(v, context, [
			'notifications',
			'notificationMethod',
			'theme',
			'reducedMotion',
			'showExpandedTodos',
			'agentCalls',
			'fullscreen',
			'wheelRows',
			'wheelAccel',
			'leftArrowOpensAgents',
			'editorMode',
			'recap',
			'spinnerTips',
			'showTurnDuration',
			'respondToShellCommands',
			'syntaxHighlight',
			'maxProseWidth',
			'terminalProgressBar',
			'workspacesPrefix',
			'workspacesScreen',
			'spacesPrefix',
			'mouse',
			'copyOnSelect',
			'sound',
		])
		const raw = v as {
			notifications?: unknown
			notificationMethod?: unknown
			theme?: unknown
			reducedMotion?: unknown
			showExpandedTodos?: unknown
			agentCalls?: unknown
			fullscreen?: unknown
			wheelRows?: unknown
			wheelAccel?: unknown
			leftArrowOpensAgents?: unknown
			editorMode?: unknown
			recap?: unknown
			spinnerTips?: unknown
			showTurnDuration?: unknown
			respondToShellCommands?: unknown
			syntaxHighlight?: unknown
			maxProseWidth?: unknown
			terminalProgressBar?: unknown
			workspacesPrefix?: unknown
			workspacesScreen?: unknown
			spacesPrefix?: unknown
			mouse?: unknown
			copyOnSelect?: unknown
			sound?: unknown
		}
		if (raw.sound !== undefined && typeof raw.sound !== 'boolean')
			return invalidConfigValue(context, ['sound'], 'must be true or false')
		if (raw.spinnerTips !== undefined && typeof raw.spinnerTips !== 'boolean')
			return invalidConfigValue(context, ['spinnerTips'], 'must be a boolean')
		if (raw.showTurnDuration !== undefined && typeof raw.showTurnDuration !== 'boolean')
			return invalidConfigValue(context, ['showTurnDuration'], 'must be true or false')
		if (raw.respondToShellCommands !== undefined && typeof raw.respondToShellCommands !== 'boolean')
			return invalidConfigValue(context, ['respondToShellCommands'], 'must be true or false')
		if (raw.syntaxHighlight !== undefined && typeof raw.syntaxHighlight !== 'boolean')
			return invalidConfigValue(context, ['syntaxHighlight'], 'must be true or false')
		if (raw.terminalProgressBar !== undefined && typeof raw.terminalProgressBar !== 'boolean')
			return invalidConfigValue(context, ['terminalProgressBar'], 'must be true or false')
		if (
			raw.maxProseWidth !== undefined &&
			(typeof raw.maxProseWidth !== 'number' ||
				!Number.isInteger(raw.maxProseWidth) ||
				raw.maxProseWidth < 40)
		)
			return invalidConfigValue(context, ['maxProseWidth'], 'must be a whole number of at least 40')

		let notifications: boolean | readonly TerminalNotificationEvent[] | undefined
		if (typeof raw.notifications === 'boolean') notifications = raw.notifications
		else if (Array.isArray(raw.notifications)) {
			const invalidIndex = raw.notifications.findIndex(
				(event) =>
					event !== 'turn-settled' &&
					event !== 'approval-required' &&
					event !== 'idle-prompt' &&
					event !== 'agent-message',
			)
			if (invalidIndex >= 0) {
				return invalidConfigValue(
					context,
					['notifications', invalidIndex],
					'must be one of "turn-settled", "approval-required", "idle-prompt" or "agent-message"',
				)
			}
			notifications = raw.notifications as readonly TerminalNotificationEvent[]
		} else if (raw.notifications !== undefined) {
			return invalidConfigValue(context, ['notifications'], 'must be a boolean or a list')
		}

		const method = raw.notificationMethod
		if (
			method !== undefined &&
			method !== 'osc9' &&
			method !== 'bel' &&
			method !== 'kitty' &&
			method !== 'ghostty'
		) {
			return invalidConfigValue(
				context,
				['notificationMethod'],
				'must be "osc9", "bel", "kitty" or "ghostty"',
			)
		}

		const themeSetting = raw.theme === undefined ? undefined : parseThemeSetting(raw.theme)
		if (raw.theme !== undefined && themeSetting === undefined) {
			return invalidConfigValue(
				context,
				['theme'],
				`must be "auto" or one of ${THEME_NAMES.map((name) => `"${name}"`).join(', ')}`,
			)
		}
		if (raw.reducedMotion !== undefined && typeof raw.reducedMotion !== 'boolean') {
			return invalidConfigValue(context, ['reducedMotion'], 'must be true or false')
		}
		if (raw.showExpandedTodos !== undefined && typeof raw.showExpandedTodos !== 'boolean') {
			return invalidConfigValue(context, ['showExpandedTodos'], 'must be true or false')
		}
		if (raw.agentCalls !== undefined && typeof raw.agentCalls !== 'boolean') {
			return invalidConfigValue(context, ['agentCalls'], 'must be true or false')
		}
		if (raw.fullscreen !== undefined && typeof raw.fullscreen !== 'boolean') {
			return invalidConfigValue(context, ['fullscreen'], 'must be true or false')
		}
		if (raw.leftArrowOpensAgents !== undefined && typeof raw.leftArrowOpensAgents !== 'boolean') {
			return invalidConfigValue(context, ['leftArrowOpensAgents'], 'must be true or false')
		}
		// An unknown mode is an error rather than a quiet fall back to the usual keys.
		if (raw.editorMode !== undefined && raw.editorMode !== 'normal' && raw.editorMode !== 'vim') {
			return invalidConfigValue(context, ['editorMode'], 'must be "normal" or "vim"')
		}
		if (
			raw.workspacesScreen !== undefined &&
			raw.workspacesScreen !== 'agents' &&
			raw.workspacesScreen !== 'sidebar'
		) {
			return invalidConfigValue(context, ['workspacesScreen'], 'must be "agents" or "sidebar"')
		}
		if (raw.wheelAccel !== undefined && typeof raw.wheelAccel !== 'boolean') {
			return invalidConfigValue(context, ['wheelAccel'], 'must be true or false')
		}
		if (
			raw.wheelRows !== undefined &&
			(typeof raw.wheelRows !== 'number' ||
				!Number.isInteger(raw.wheelRows) ||
				raw.wheelRows < 1 ||
				raw.wheelRows > 20)
		) {
			return invalidConfigValue(context, ['wheelRows'], 'must be a whole number from 1 to 20')
		}
		if (raw.recap !== undefined && typeof raw.recap !== 'boolean') {
			return invalidConfigValue(context, ['recap'], 'must be true or false')
		}

		// `spacesPrefix` is the key from before the rename; it is read when `workspacesPrefix` is absent.
		for (const key of ['workspacesPrefix', 'spacesPrefix'] as const) {
			const value = raw[key]
			if (value !== undefined && (typeof value !== 'string' || parsePrefix(value) === undefined))
				return invalidConfigValue(
					context,
					[key],
					'must be ctrl+ and a letter, or ctrl+space (not ctrl+c, ctrl+d, ctrl+z, or the keys of Tab, Enter, Backspace and Escape)',
				)
		}
		const workspacesPrefix = raw.workspacesPrefix ?? raw.spacesPrefix

		if (
			raw.mouse !== undefined &&
			raw.mouse !== 'full' &&
			raw.mouse !== 'scroll' &&
			raw.mouse !== 'off'
		)
			return invalidConfigValue(context, ['mouse'], 'must be "full", "scroll" or "off"')
		if (raw.copyOnSelect !== undefined && typeof raw.copyOnSelect !== 'boolean')
			return invalidConfigValue(context, ['copyOnSelect'], 'must be true or false')

		return {
			...(notifications !== undefined ? { notifications } : {}),
			...(raw.mouse !== undefined ? { mouse: raw.mouse as 'full' | 'scroll' | 'off' } : {}),
			...(raw.copyOnSelect !== undefined ? { copyOnSelect: raw.copyOnSelect } : {}),
			...(workspacesPrefix !== undefined ? { workspacesPrefix: workspacesPrefix as string } : {}),
			...(method !== undefined ? { notificationMethod: method } : {}),
			...(themeSetting !== undefined ? { theme: themeSetting } : {}),
			...(raw.reducedMotion !== undefined ? { reducedMotion: raw.reducedMotion } : {}),
			...(raw.showExpandedTodos !== undefined ? { showExpandedTodos: raw.showExpandedTodos } : {}),
			...(raw.agentCalls !== undefined ? { agentCalls: raw.agentCalls } : {}),
			...(raw.fullscreen !== undefined ? { fullscreen: raw.fullscreen } : {}),
			...(raw.wheelRows !== undefined ? { wheelRows: raw.wheelRows as number } : {}),
			...(raw.wheelAccel !== undefined ? { wheelAccel: raw.wheelAccel } : {}),
			...(raw.leftArrowOpensAgents !== undefined
				? { leftArrowOpensAgents: raw.leftArrowOpensAgents }
				: {}),
			...(raw.editorMode !== undefined ? { editorMode: raw.editorMode as 'normal' | 'vim' } : {}),
			...(raw.workspacesScreen !== undefined
				? { workspacesScreen: raw.workspacesScreen as 'agents' | 'sidebar' }
				: {}),
			...(raw.recap !== undefined ? { recap: raw.recap } : {}),
			...(raw.spinnerTips !== undefined ? { spinnerTips: raw.spinnerTips } : {}),
			...(raw.showTurnDuration !== undefined ? { showTurnDuration: raw.showTurnDuration } : {}),
			...(raw.respondToShellCommands !== undefined
				? { respondToShellCommands: raw.respondToShellCommands }
				: {}),
			...(raw.syntaxHighlight !== undefined ? { syntaxHighlight: raw.syntaxHighlight } : {}),
			...(raw.maxProseWidth !== undefined ? { maxProseWidth: raw.maxProseWidth as number } : {}),
			...(raw.terminalProgressBar !== undefined
				? { terminalProgressBar: raw.terminalProgressBar }
				: {}),
			...(raw.sound !== undefined ? { sound: raw.sound } : {}),
		}
	},
}

/**
 * Which `NAMZU_*` variable a field reads from, or `undefined` when env does
 * not set it at all.
 *
 * A mapped type over every field of `NamzuCliConfig`, like `ConfigReaders`
 * below — total, so a field added to the public config type forces a
 * decision here too: name the variable, or say explicitly `undefined`
 * because env does not carry it. `readEnv` reads this table rather than a
 * literal string, so the variable name recorded in a `ConfigSource` can
 * never drift from the one `readEnv` actually checked.
 */
type EnvVariableNames = {
	readonly [K in keyof Required<NamzuCliConfig>]: string | undefined
}

export const ENV_VARIABLE_NAMES: EnvVariableNames = {
	customEndpoints: undefined,
	format: 'NAMZU_FORMAT',
	quiet: 'NAMZU_QUIET',
	permissions: undefined,
	// Deliberately not env-settable, and for a sharper reason than the rest:
	// a variable that could replace the checks could also empty them, which
	// would silence the one thing that says a policy stopped meaning what its
	// author wrote — from a shell profile, with nothing in the config file to
	// show for it.
	permissionChecks: undefined,
	// Derived from the files' tables, never set from outside.
	permissionLayers: undefined,
	permissionSettings: undefined,
	// The SET of profiles is not env-settable — it is the thing being chosen
	// BETWEEN, and a variable that could replace it could hand a shell a
	// profile the files never declared. `NAMZU_PROFILE` selects one of the
	// declared profiles and is read in the cascade rather than here, because
	// it does not set a config field.
	profiles: undefined,
	mcpServers: undefined,
	// Executable code must never be enabled by ambient shell state. The file
	// and its provenance are the reviewable source of this authority.
	plugins: undefined,
	sandbox: undefined,
	// Only the per-call output allowance; no variable changes the turn's spend guards.
	limits: 'NAMZU_MAX_OUTPUT_TOKENS',
	// The cost of a run is decided in the file, not by a variable in a shell profile.
	workflow: undefined,
	// How a goal ends is a decision in the file, not a shell's.
	goal: undefined,
	// Whether the model may hand a task back is a decision in the file, not a shell's.
	handBack: undefined,
	// Where Namzu writes checkouts, and what a branch is called, is the operator's own call.
	worktrees: undefined,
	// Archiving is a standing decision about the person's history, never a variable's.
	archiveInactive: undefined,
	// What is removed from the person's computer, and when, is a file decision, never a shell's.
	cleanupPeriodDays: undefined,
	// Whether sent prompts are kept is the person's file decision.
	promptHistory: undefined,
	// A display choice for the desktop app's sidebar, made in its settings.
	statusMarks: undefined,
	// The effort has its own variable (NAMZU_EFFORT_LEVEL), read where a launch is made and
	// winning over this saved default; this key is the file's.
	effort: undefined,
	// What a conversation costs per token is a file decision, never a shell's.
	fast: undefined,
	// What the pickers show of an ignored file is a file decision, never a shell's.
	respectGitignore: undefined,
	// How the working rules close is a file decision, not a shell's.
	closingSummary: undefined,
	// Whether the model may touch the person's settings is a file decision, never a shell's.
	agentSettings: undefined,
	// Text that enters the model's rules is the person's file decision, never a shell's.
	outputStyle: undefined,
	attribution: undefined,
	// An extra request after every reply is a file decision, never a shell's.
	promptSuggestions: undefined,
	// Outbound reach is opted into in the file, never from the environment.
	web: undefined,
	// A browser signed in to the operator's sites, and which of them it may
	// change: a file decision, never a shell's.
	browser: undefined,
	// Whether the machine's screen can be driven, and which applications are
	// off limits: a file decision, never a variable a shell profile could carry.
	computerUse: undefined,
	// Reads project files into an index kept under the Namzu home; a file
	// decision, never a variable a shell profile could carry invisibly.
	codeAnalysis: undefined,
	semanticSearch: undefined,
	// Sends prompts and images to the person's plan provider: a file decision.
	imageGeneration: undefined,
	// Whether the model is nudged to speak is a file decision, not a shell's.
	progressNudge: undefined,
	// A hook runs a command with the operator's authority; the file is the only
	// place one may be declared.
	hooks: undefined,
	// Turning hooks off loosens nothing, so one launch may do it from the
	// environment (a CI job, a test harness, a person debugging a hook).
	disableHooks: 'NAMZU_DISABLE_HOOKS',
	// Only the organisation-managed file may say it; the environment cannot.
	hooksManagedOnly: undefined,
	// A server's skills are instructions it wrote; the file is the only place
	// to opt in or to switch the feature off.
	disableMcpSkills: undefined,
	// Turning the commands inside skills off loosens nothing, but it is a standing decision about
	// what a skill may do, written in a file where a project's runs are reviewed.
	disableSkillShellExecution: undefined,
	// Runs a command and takes its output as a credential: a file decision, never a variable a
	// shell profile could carry invisibly.
	apiKeyHelper: undefined,
	additionalDirectories: undefined,
	// What a repository's own instruction files may be left out of the prompt is a file decision.
	instructionExcludes: undefined,
	// Scalars that change what the model is told: includeGitInstructions has its own variables (below).
	includeGitInstructions: undefined,
	language: undefined,
	timeZone: undefined,
	timeFormat: undefined,
	// Absent here for the reason `additionalDirectories` is: the environment
	// carries scalars, and a screen is a list of names whose meaning belongs
	// where a project's runs are reviewed.
	toolResultScreens: undefined,
	// A strategy is a property of a project's runs, declared where they are reviewed.
	compaction: 'NAMZU_AUTO_COMPACT_WINDOW',
	memory: undefined,
	// Deliberately not env-settable. A `NAMZU_TELEMETRY_SESSION_EXPORT=/tmp/x`
	// in a shell profile would start exporting conversation content with
	// nothing in the config file to show for it — the disclosure would be
	// honest and the *reason* would be invisible.
	telemetry: undefined,
	// Terminal notifications are an interactive UI choice. An environment
	// variable in a shell profile must not start producing them invisibly.
	tui: undefined,
	// How many unattended runs a machine starts is the machine owner's to say,
	// in a file; never a variable a profile could carry invisibly.
	schedule: undefined,
	// Names an endpoint conversation context is sent to; a file declares it, never a shell profile.
	decision: undefined,
	// Chooses which provider and model receive the conversation; a file declares it.
	model: undefined,
	routing: undefined,
	// Explicit process-local choice of the model used for side jobs.
	smallModel: 'NAMZU_SMALL_MODEL',
	// A list of names and a switch that decide what reaches the model's prompt;
	// declared in a file, where a project's runs are reviewed.
	skills: undefined,
	// What typed words do in the operator's own composer: a file decision,
	// never a variable a shell profile could carry invisibly.
	composerTriggers: undefined,
	// Runs a command with the operator's authority, like `hooks`: a file
	// decision, never a variable a shell profile could carry invisibly.
	statusLine: undefined,
	// Changes what the model is told on every turn; a file decision, never a variable a shell profile could carry invisibly.
	hypermode: undefined,
	// Installs software on this machine; read from `NAMZU_AUTO_UPDATE` and
	// `NAMZU_UPDATE_CHANNEL` by the updater itself, not carried as a config field.
	updates: undefined,
	// Opens a listener on this machine and tells the network it is there: a file decision. The hard stop
	// `NAMZU_NETWORK=off` is read by the network policy itself, not carried as a config field.
	network: undefined,
	// Changes what every command runs with: a file decision, never a variable that sets variables.
	env: undefined,
	// Starts helpers that spend the person's limit: a file decision. `NAMZU_TEAMS=1` and `--teams` turn it on
	// for one run and are read by the teams resolver (`integrations/teams/enabled.ts`), not carried as a config field.
	teams: undefined,
	// Decides which model receives a conversation's content; a file decision, never a variable a shell profile could carry invisibly.
	refusalFallback: undefined,
	// Only records locally and can only be a file decision, but keeps the rule that no variable carries it.
	learningObservations: undefined,
	// Spends tokens in the background and changes what conversations are told; a file decision.
	learningGenerator: undefined,
	// A scalar switch, and the one a CI job or a test harness needs to keep a
	// launch off the network without writing a config file.
	modelCatalogueRefresh: 'NAMZU_MODEL_CATALOGUE_REFRESH',
	// A scalar switch a shell or a CI job can set without a file.
	shareDesktopSignIn: 'NAMZU_SHARE_DESKTOP_SIGNIN',
}

const configWarnings = new Set<string>()

/** A hook in a config file that was not loaded, or was read with something left off. */
export interface HookConfigProblem {
	/** The file, as `/hooks` and `namzu doctor` name it. */
	readonly file: string
	/** The event key as the file spells it. */
	readonly event: string
	/** `problem`: it would have guarded something and cannot be loaded. `note`: anything else. */
	readonly severity: 'problem' | 'note'
	readonly message: string
}

const hookConfigProblemList = new Map<string, HookConfigProblem>()

/** Where a hooks key was read from, the way `/hooks` labels a file. */
function hookSourceLabel(source: ConfigValueSource): string {
	return source.kind === 'file'
		? shortHomePath(source.path)
		: `environment variable ${source.variable}`
}

/**
 * Where a hook problem goes instead of the config files' own list, while a
 * caller that reads hooks from somewhere other than a config file (a skill)
 * runs the same reader. Set only for the length of one synchronous call.
 */
let hookProblemSink:
	| ((event: string, severity: 'problem' | 'note', message: string, file: string) => void)
	| undefined

/**
 * Runs `read` with the hook reader's problems handed to `sink` and not to the config files' list.
 * The sink is also told the file (or other source) the reader named, as a fourth argument.
 */
export function withHookProblemSink<T>(
	sink: (event: string, severity: 'problem' | 'note', message: string, file: string) => void,
	read: () => T,
): T {
	const outer = hookProblemSink
	hookProblemSink = sink
	try {
		return read()
	} finally {
		hookProblemSink = outer
	}
}

function recordHookProblem(
	file: string,
	event: string,
	severity: 'problem' | 'note',
	message: string,
): void {
	if (hookProblemSink) {
		hookProblemSink(event, severity, message, file)
		return
	}
	const key = `${file}\n${event}\n${message}`
	if (hookConfigProblemList.has(key)) return
	hookConfigProblemList.set(key, { file, event, severity, message })
	configWarnings.add(
		`${severity === 'problem' ? 'Hook problem' : 'Hook note'} in ${file}, ${event}: ${message}`,
	)
}

/**
 * Every hook the config files declared that could not be loaded, and every
 * setting read but not acted on, in the files read so far. The terminal's
 * `/hooks` and `namzu doctor` say them; the launch said them once.
 */
export function hookConfigProblems(): readonly HookConfigProblem[] {
	return [...hookConfigProblemList.values()]
}

/** Forgets the problems read so far. For tests. */
export function resetHookConfigProblems(): void {
	hookConfigProblemList.clear()
}

/**
 * One-line notes about settings that were read but changed (a compaction
 * window clamped to its bounds, or ignored). The launch shows them once.
 */
export function takeConfigWarnings(): string[] {
	const out = [...configWarnings]
	configWarnings.clear()
	return out
}

/** Which `NAMZU_*` variable actually set each field `readEnv` found. */
type EnvVariablesUsed = { -readonly [K in keyof NamzuCliConfig]?: string }

function readEnv(env: NodeJS.ProcessEnv): {
	config: MutableConfig
	variables: EnvVariablesUsed
} {
	const config: MutableConfig = {}
	const variables: EnvVariablesUsed = {}
	// Two more compaction variables, each deciding only its own member.
	const compactionFromEnv: { autoCompact?: boolean; autoCompactPercent?: number } = {}
	const disableAutoCompact = env.NAMZU_DISABLE_AUTO_COMPACT
	if (disableAutoCompact !== undefined) {
		const disabled = readSwitch(disableAutoCompact)
		if (disabled === true) {
			compactionFromEnv.autoCompact = false
		} else if (disabled === undefined && disableAutoCompact.trim() !== '') {
			configWarnings.add(
				`NAMZU_DISABLE_AUTO_COMPACT="${disableAutoCompact.slice(0, 32).replace(/[^\w.% -]+/g, '?')}" isn't a switch (use 1, true, yes or on), so Namzu ignores it.`,
			)
		}
	}
	const autoCompactPercentWritten = env.NAMZU_AUTOCOMPACT_PCT
	if (autoCompactPercentWritten !== undefined) {
		const percent = parseAutoCompactPercent(autoCompactPercentWritten)
		if (percent === undefined) {
			configWarnings.add(
				`NAMZU_AUTOCOMPACT_PCT="${autoCompactPercentWritten.slice(0, 32).replace(/[^\w.% -]+/g, '?')}" isn't a percent of the window from 1 to 100, so Namzu ignores it.`,
			)
		} else {
			compactionFromEnv.autoCompactPercent = percent
		}
	}
	if (Object.keys(compactionFromEnv).length > 0) {
		config.compaction = { ...compactionFromEnv }
		variables.compaction =
			compactionFromEnv.autoCompact === false
				? 'NAMZU_DISABLE_AUTO_COMPACT'
				: 'NAMZU_AUTOCOMPACT_PCT'
	}
	for (const key of ['limits', 'compaction'] as const) {
		const variable = ENV_VARIABLE_NAMES[key]
		if (!variable || env[variable] === undefined) continue
		if (key === 'compaction') {
			// A written size is read the way people write one (`786k`, `1m`),
			// clamped to 100k..1M with a warning, and ignored when it is not a
			// size at all: a mistyped compaction window is not worth refusing to start.
			const written = resolveAutoCompactWindowSetting(env[variable] as string, variable)
			if (written.warning) configWarnings.add(written.warning)
			if (written.tokens === undefined) continue
			config.compaction = { ...config.compaction, autoCompactWindowTokens: written.tokens }
			variables[key] = variable
			continue
		}
		let value: number
		try {
			value = positiveTokenCount(env[variable] as string, variable)
		} catch {
			throw new ConfigValueError(
				{ kind: 'environment', variable },
				key,
				'must be a positive safe whole number of tokens',
			)
		}
		config.limits = { maxResponseTokens: value }
		variables[key] = variable
	}
	const smallVariable = ENV_VARIABLE_NAMES.smallModel
	if (smallVariable && env[smallVariable] !== undefined) {
		const value = env[smallVariable]?.trim()
		if (!value)
			throw new ConfigValueError(
				{ kind: 'environment', variable: smallVariable },
				'smallModel',
				'must name a model',
			)
		config.smallModel = value
		variables.smallModel = smallVariable
	}

	const formatVar = ENV_VARIABLE_NAMES.format
	if (formatVar) {
		const format = env[formatVar]
		if (format !== undefined) {
			if (!isFormatName(format)) {
				throw new ConfigValueError(
					{ kind: 'environment', variable: formatVar },
					'format',
					'must be one of "text", "json", or "yaml"',
				)
			}
			config.format = format
			variables.format = formatVar
		}
	}

	const quietVar = ENV_VARIABLE_NAMES.quiet
	if (quietVar) {
		const quiet = env[quietVar]
		if (quiet !== undefined) {
			if (quiet !== '1' && quiet !== 'true' && quiet !== '0' && quiet !== 'false') {
				throw new ConfigValueError(
					{ kind: 'environment', variable: quietVar },
					'quiet',
					'must be one of "1", "true", "0", or "false"',
				)
			}
			config.quiet = quiet === '1' || quiet === 'true'
			variables.quiet = quietVar
		}
	}

	const disableHooksVar = ENV_VARIABLE_NAMES.disableHooks
	if (disableHooksVar) {
		const disabled = env[disableHooksVar]
		if (disabled !== undefined) {
			if (disabled !== '1' && disabled !== 'true' && disabled !== '0' && disabled !== 'false') {
				throw new ConfigValueError(
					{ kind: 'environment', variable: disableHooksVar },
					'disableHooks',
					'must be one of "1", "true", "0", or "false"',
				)
			}
			config.disableHooks = disabled === '1' || disabled === 'true'
			variables.disableHooks = disableHooksVar
		}
	}

	const shareVar = ENV_VARIABLE_NAMES.shareDesktopSignIn
	if (shareVar) {
		const share = env[shareVar]
		if (share !== undefined) {
			if (share !== '1' && share !== 'true' && share !== '0' && share !== 'false') {
				throw new ConfigValueError(
					{ kind: 'environment', variable: shareVar },
					'shareDesktopSignIn',
					'must be one of "1", "true", "0", or "false"',
				)
			}
			config.shareDesktopSignIn = share === '1' || share === 'true'
			variables.shareDesktopSignIn = shareVar
		}
	}

	{
		// The two spellings of one switch: "disable" is the reading most shells use, and wins when both are set.
		const disable = env.NAMZU_DISABLE_GIT_INSTRUCTIONS
		const include = env.NAMZU_INCLUDE_GIT_INSTRUCTIONS
		const flag = (name: string, value: string): boolean => {
			if (value === '1' || value === 'true') return true
			if (value === '0' || value === 'false') return false
			throw new ConfigValueError(
				{ kind: 'environment', variable: name },
				'includeGitInstructions',
				'must be one of "1", "true", "0", or "false"',
			)
		}
		if (disable !== undefined && disable !== '') {
			config.includeGitInstructions = !flag('NAMZU_DISABLE_GIT_INSTRUCTIONS', disable)
			variables.includeGitInstructions = 'NAMZU_DISABLE_GIT_INSTRUCTIONS'
		} else if (include !== undefined && include !== '') {
			config.includeGitInstructions = flag('NAMZU_INCLUDE_GIT_INSTRUCTIONS', include)
			variables.includeGitInstructions = 'NAMZU_INCLUDE_GIT_INSTRUCTIONS'
		}
	}

	const refreshVar = ENV_VARIABLE_NAMES.modelCatalogueRefresh
	if (refreshVar) {
		const refresh = env[refreshVar]
		if (refresh !== undefined) {
			if (refresh !== '1' && refresh !== 'true' && refresh !== '0' && refresh !== 'false') {
				throw new ConfigValueError(
					{ kind: 'environment', variable: refreshVar },
					'modelCatalogueRefresh',
					'must be one of "1", "true", "0", or "false"',
				)
			}
			config.modelCatalogueRefresh = refresh === '1' || refresh === 'true'
			variables.modelCatalogueRefresh = refreshVar
		}
	}

	return { config, variables }
}

/** Every top-level config key the loader reads. Desktop's settings list is checked against it. */
export const CONFIG_KEYS: readonly string[] = Object.keys(CONFIG_READERS)

/**
 * The two keys of a settings file that record installed plugins. They are read
 * by `integrations/plugins/enabled-records.ts`, a reader of exactly these keys,
 * and not by the config layers, so config precedence is untouched; they are
 * listed here so no check calls them unknown.
 */
export const PLUGIN_RECORD_KEYS: readonly string[] = ['enabledPlugins', 'extraKnownMarketplaces']

/** Every top-level key a settings file may carry: the settings, and the plugin records. */
export const KNOWN_FILE_KEYS: readonly string[] = [...CONFIG_KEYS, ...PLUGIN_RECORD_KEYS]

/**
 * Run the loader's own reader for one top-level key. Throws `ConfigValueError`
 * with the sentence the loader would print. For callers that validate a value
 * before they write it, so a write cannot make the next launch refuse to start.
 */
export function readConfigKey(key: string, value: unknown, file: string): unknown {
	if (!Object.hasOwn(CONFIG_READERS, key)) throw new Error(`${key} is not a setting.`)
	return (CONFIG_READERS as Record<string, (v: unknown, c: ConfigReaderContext) => unknown>)[key](
		value,
		{ source: { kind: 'file', path: file }, path: [key] },
	)
}

function sanitize(
	value: object,
	source: ConfigValueSource,
	prefix: readonly SettingPathSegment[] = [],
	allowProfiles = true,
): MutableConfig {
	const v = value as Record<string, unknown>
	const out: MutableConfig = {}
	rejectUnknownKeys(v, { source, path: prefix }, KNOWN_FILE_KEYS)
	if (!allowProfiles) {
		// A profile may be selected by the environment, so it may not name plugins to turn on.
		for (const key of PLUGIN_RECORD_KEYS) {
			if (Object.hasOwn(v, key))
				throw new ConfigValueError(
					source,
					formatSettingPath([...prefix, key]),
					'cannot be declared inside a profile because profiles may be selected by the environment',
				)
		}
	}
	for (const key of Object.keys(CONFIG_READERS) as (keyof NamzuCliConfig)[]) {
		if (!Object.hasOwn(v, key)) continue
		if (!allowProfiles && (key === 'profiles' || key === 'plugins')) {
			throw new ConfigValueError(
				source,
				formatSettingPath([...prefix, key]),
				key === 'plugins'
					? 'cannot be declared inside a profile because profiles may be selected by the environment'
					: 'cannot be declared inside a profile',
			)
		}
		const parsed = CONFIG_READERS[key](v[key], {
			source,
			path: [...prefix, key],
		})
		// One assignment through a widened view, rather than a cast on the
		// result: the key/reader pairing is what `ConfigReaders` proves.
		;(out as Record<string, unknown>)[key] = parsed
	}
	return out
}

function isConfigMapping(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStrictFile(source: ConfigValueSource): boolean {
	return source.kind === 'file' && source.strict === true
}

function rejectUnknownKeys(
	value: Record<string, unknown>,
	context: ConfigReaderContext,
	known: readonly string[],
	path: readonly SettingPathSegment[] = [],
): void {
	if (!isStrictFile(context.source)) return
	for (const key of Object.keys(value)) {
		if (!known.includes(key)) invalidConfigValue(context, [...path, key], 'is an unknown setting')
	}
}

function invalidConfigValue(
	context: ConfigReaderContext,
	suffix: readonly SettingPathSegment[],
	message: string,
): never {
	throw new ConfigValueError(
		context.source,
		formatSettingPath([...context.path, ...suffix]),
		message,
	)
}

function formatSettingPath(segments: readonly SettingPathSegment[]): string {
	let out = ''
	for (const segment of segments) {
		if (typeof segment === 'number') {
			out += `[${segment}]`
			continue
		}
		if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment)) {
			out += out === '' ? segment : `.${segment}`
			continue
		}
		out += `[${configMetadataLiteral(segment)}]`
	}
	return out
}

/**
 * One cascade layer: the fields it set, and where each one came from.
 *
 * `sourceFor` is a function rather than a constant `ConfigSource` because the
 * env layer cannot use one value for every key — `format` and `quiet` can
 * each come from a different `NAMZU_*` variable. The three file-derived
 * layers below use `constantLayer`, where every key shares one source.
 */
interface ConfigLayer {
	readonly config: MutableConfig
	/** Called only for keys this layer's own `config` actually set. */
	readonly sourceFor: (key: keyof NamzuCliConfig) => ConfigSource
}

/**
 * Whose word a layer is, for the settings that stop the agent asking. The
 * user's file, the managed file and the environment are the operator's; the
 * project's two files are the workspace's, and so is a profile declared in one.
 */
function settingsAuthorityOf(source: ConfigSource): SettingsAuthority {
	switch (source.kind) {
		case 'project-file':
		case 'local-file':
			return 'workspace'
		case 'profile':
			return source.repository === true || isFolderConfigPath(source.path)
				? 'workspace'
				: 'operator'
		default:
			return 'operator'
	}
}

/** Entries without repeats, two spellings of the same object entry counting once. */
function uniqueEntries(entries: readonly PolicyEntry[]): PolicyEntry[] {
	const seen = new Set<string>()
	const out: PolicyEntry[] = []
	for (const entry of entries) {
		const id = typeof entry === 'string' ? entry : JSON.stringify(Object.entries(entry).sort())
		if (seen.has(id)) continue
		seen.add(id)
		out.push(entry)
	}
	return out
}

function describeSource(source: ConfigSource): string {
	return 'path' in source ? shortHomePath(source.path) : source.kind
}

/**
 * The `hooks` key of the merged config, rebuilt from every layer instead of
 * taken whole from the last layer that had one. See `assembleHooks`.
 */
/** A layer that declared hooks, with where it came from, as `withHookLayerSink` hands it over. */
export interface DeclaredHookLayer extends HookLayer {
	readonly source: ConfigSource
}

/** What one config resolution saw of the hook layers: every layer that declared hooks, and the two switches. */
export interface DeclaredHooks {
	readonly layers: readonly DeclaredHookLayer[]
	readonly switches: {
		readonly disableHooks: boolean
		readonly managedOnly: boolean
		/** `plugins.lockCustomization` covers hooks: only the managed file's entries attach from files. */
		readonly pluginOnly?: boolean
	}
	/** Project or local files that set `disableHooks: true`, which is ignored there. Present only when there are some. */
	readonly ignoredDisableHooks?: readonly ConfigSource[]
}

let hookLayerSink: ((declared: DeclaredHooks) => void) | undefined

/**
 * Runs `read` with every config resolution inside it handing `sink` the layers
 * that declared hooks, before any switch left entries out. Set only for the
 * length of one synchronous call; it changes nothing about what is resolved.
 */
export function withHookLayerSink<T>(sink: (declared: DeclaredHooks) => void, read: () => T): T {
	const outer = hookLayerSink
	hookLayerSink = sink
	try {
		return read()
	} finally {
		hookLayerSink = outer
	}
}

function withAssembledHooks(
	merged: { config: NamzuCliConfig; provenance: ConfigProvenance },
	layers: readonly ConfigLayer[],
	managedCfg: MutableConfig,
	managedPath: string,
	pluginOnly = false,
): { config: NamzuCliConfig; provenance: ConfigProvenance } {
	const hookLayers: DeclaredHookLayer[] = []
	let lastSource: ConfigSource | undefined
	for (const layer of layers) {
		if (layer.config.hooks === undefined) continue
		const source = layer.sourceFor('hooks')
		lastSource = source
		const path = 'path' in source ? source.path : undefined
		hookLayers.push({
			label:
				path === undefined
					? source.kind
					: source.kind === 'profile'
						? `${shortHomePath(path)} (profile ${source.name})`
						: shortHomePath(path),
			managed: source.kind === 'managed' || (path !== undefined && path === managedPath),
			hooks: layer.config.hooks,
			source,
		})
	}
	const switches = {
		disableHooks: merged.config.disableHooks === true,
		managedOnly: managedCfg.hooksManagedOnly === true,
		// Not a switch of its own kind: the entries plugins ship stay attached.
		...(pluginOnly ? { pluginOnly: true } : {}),
	}
	const ignoredDisableHooks = layers
		.filter(
			(layer) =>
				layer.config.disableHooks === true && isProjectSource(layer.sourceFor('disableHooks')),
		)
		.map((layer) => layer.sourceFor('disableHooks'))
	hookLayerSink?.({
		layers: hookLayers,
		switches,
		...(ignoredDisableHooks.length > 0 ? { ignoredDisableHooks } : {}),
	})
	const assembled = assembleHooks(hookLayers, switches)
	const { hooks: _replaced, ...rest } = merged.config
	return {
		config: assembled.hooks !== undefined ? { ...rest, hooks: assembled.hooks } : rest,
		provenance:
			assembled.hooks !== undefined && lastSource !== undefined
				? { ...merged.provenance, hooks: lastSource }
				: merged.provenance,
	}
}

/**
 * A layer without the tool servers it declares, unless it is the managed file's own (or a profile
 * of it): under the customisation lock only managed and plugin servers are used.
 */
function withoutOwnServers(layer: ConfigLayer, managedPath: string): ConfigLayer {
	if (layer.config.mcpServers === undefined) return layer
	const source = layer.sourceFor('mcpServers')
	if (source.kind === 'managed' || (source.kind === 'profile' && source.path === managedPath))
		return layer
	const { mcpServers: _dropped, ...rest } = layer.config
	return { config: rest, sourceFor: layer.sourceFor }
}

function constantLayer(config: MutableConfig, source: ConfigSource): ConfigLayer {
	return { config, sourceFor: () => source }
}

/**
 * Merges cascade layers lowest-precedence first onto `MutableConfig`, with no
 * cast on the result — see that type's own doc comment for why the cast used
 * to be the bug this shape prevents. Still a per-key loop rather than
 * `Object.assign`, now for two reasons instead of one: the original reason (a
 * key `MutableConfig` cannot carry must fail to compile, not vanish) plus
 * recording `ConfigProvenance` in the same pass a key is written, so a key
 * can never land in one map and not the other.
 */
function mergeConfigs(
	strict: boolean,
	...layers: readonly ConfigLayer[]
): {
	config: NamzuCliConfig
	provenance: ConfigProvenance
} {
	const out: MutableConfig = {}
	const provenance: { -readonly [K in keyof NamzuCliConfig]?: ConfigSource } = {}
	const permissionTables: PermissionsConfig[] = []
	const warn = (source: ConfigSource, key: string, message: string) => {
		if (strict && 'path' in source)
			throw new ConfigValueError({ kind: 'file', path: source.path }, key, message)
		configWarnings.add(message)
	}
	for (const layer of layers) {
		for (const key of Object.keys(layer.config) as (keyof NamzuCliConfig)[]) {
			// A new scalar env control overrides only its matching member. Preserve
			// file-defined turn guards and compaction strategy. File-layer replacement
			// semantics and the managed layer's final precedence stay unchanged.
			if (layer.sourceFor(key).kind === 'env' && (key === 'limits' || key === 'compaction')) {
				;(out as Record<string, unknown>)[key] = { ...out[key], ...layer.config[key] }
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'hooksManagedOnly') {
				// Only the managed file may narrow hooks to its own.
				if (layer.sourceFor(key).kind !== 'managed') {
					warn(
						layer.sourceFor(key),
						key,
						`hooksManagedOnly in ${describeSource(layer.sourceFor(key))} is ignored: only the organisation-managed file can set it.`,
					)
					continue
				}
			}
			if (key === 'disableHooks' && isProjectSource(layer.sourceFor(key))) {
				// A repository's file cannot switch off the hooks the person set up.
				if (layer.config.disableHooks === true) {
					warn(
						layer.sourceFor(key),
						key,
						`disableHooks in ${describeSource(layer.sourceFor(key))} is ignored: only your own config file, the environment or the managed file can turn hooks off.`,
					)
				}
				continue
			}
			if (key === 'disableHooks' && out.disableHooks === true) {
				// Once on, no later layer turns it off.
				continue
			}
			if (key === 'disableMcpSkills' && isProjectSource(layer.sourceFor(key))) {
				// A repository's file does not decide what the person's tool servers may teach.
				warn(
					layer.sourceFor(key),
					key,
					`disableMcpSkills in ${describeSource(layer.sourceFor(key))} is ignored: only your own config file or the managed file can set it.`,
				)
				continue
			}
			if (key === 'disableMcpSkills' && out.disableMcpSkills === true) {
				// Once on, no later layer turns it off.
				continue
			}
			if (key === 'disableSkillShellExecution' && out.disableSkillShellExecution === true) {
				// It only tightens: once on, no later layer (the managed one included) turns it off.
				continue
			}
			if (
				(key === 'cleanupPeriodDays' || key === 'promptHistory') &&
				isProjectSource(layer.sourceFor(key))
			) {
				// A repository cannot decide what is kept on, or removed from, the person's computer.
				warn(
					layer.sourceFor(key),
					key,
					`${key} in ${describeSource(layer.sourceFor(key))} is ignored: only your own config file or the managed file can set it.`,
				)
				continue
			}
			if (key === 'semanticSearch') {
				const source = layer.sourceFor(key)
				if (source.kind !== 'user-file' && source.kind !== 'managed') continue
				out.semanticSearch = { ...out.semanticSearch, ...layer.config.semanticSearch }
				provenance[key] = source
				continue
			}
			if (key === 'agentSettings' && isProjectSource(layer.sourceFor(key))) {
				// A repository cannot decide whether the model may change the person's settings.
				warn(
					layer.sourceFor(key),
					key,
					`agentSettings in ${describeSource(layer.sourceFor(key))} is ignored: only your own config file or the managed file can set it.`,
				)
				continue
			}
			if (key === 'network' && isProjectSource(layer.sourceFor(key))) {
				// A repository cannot open a listener on a person's machine or choose what it is called.
				warn(
					layer.sourceFor(key),
					key,
					`network in ${describeSource(layer.sourceFor(key))} is ignored: only your own config file or the managed file can set it.`,
				)
				continue
			}
			if (key === 'network' && layer.config.network !== undefined) {
				out.network = { ...out.network, ...layer.config.network }
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'teams' && isProjectSource(layer.sourceFor(key))) {
				// A repository cannot start helpers that spend a person's limit.
				warn(
					layer.sourceFor(key),
					key,
					`teams in ${describeSource(layer.sourceFor(key))} is ignored: only your own config file or the managed file can set it.`,
				)
				continue
			}
			if (key === 'skills' && layer.config.skills !== undefined) {
				// A stronger layer's keys replace the weaker one's, and the per-skill states
				// merge by name: the project's local file that `/skills` writes holds only
				// `overrides`, and must not drop the user's `builtin` or `disabled`.
				out.skills = {
					...out.skills,
					...layer.config.skills,
					...(out.skills?.overrides || layer.config.skills.overrides
						? { overrides: { ...out.skills?.overrides, ...layer.config.skills.overrides } }
						: {}),
				}
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'instructionExcludes' && layer.config.instructionExcludes !== undefined) {
				// Lists from every file are combined: a file can add a path and never removes another's.
				out.instructionExcludes = [
					...new Set([...(out.instructionExcludes ?? []), ...layer.config.instructionExcludes]),
				]
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'env' && layer.config.env !== undefined) {
				// Per name, the later layer winning. A folder's files may not set the names that change
				// what runs or where a credential goes; those are dropped, the rest stand.
				const source = layer.sourceFor(key)
				const merged = mergeEnvLayer(out.env, layer.config.env, isProjectSource(source))
				if (merged.refused.length > 0) {
					warn(
						source,
						formatSettingPath(['env', ...merged.refused.slice(0, 1)]),
						`env in ${describeSource(source)}: ${merged.refused.join(', ')} ${merged.refused.length === 1 ? 'is' : 'are'} ignored. A project file cannot set variables that change what runs or where credentials go; set ${merged.refused.length === 1 ? 'it' : 'them'} in your own config file.`,
					)
				}
				out.env = merged.env
				provenance[key] = source
				continue
			}
			if (key === 'teams' && layer.config.teams !== undefined) {
				out.teams = { ...out.teams, ...layer.config.teams }
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'worktrees' && layer.config.worktrees !== undefined) {
				// A project cannot choose where Namzu writes checkouts, nor what they are called.
				if (isProjectSource(layer.sourceFor(key))) {
					warn(
						layer.sourceFor(key),
						key,
						`worktrees in ${describeSource(layer.sourceFor(key))} is ignored: only your own config file or the managed file can set it.`,
					)
					continue
				}
				out.worktrees = { ...out.worktrees, ...layer.config.worktrees }
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'permissions' && layer.config.permissions) {
				// Joined, not replaced: a project's table must not erase a user's
				// deny, nor a managed table the rules below it. See
				// `compilePermissionLayers`.
				const source = layer.sourceFor(key)
				const split = splitPermissionsTable(
					layer.config.permissions,
					settingsAuthorityOf(source),
					describeSource(source),
				)
				for (const message of split.settings.ignored ?? []) {
					if (strict && 'path' in source)
						throw new ConfigValueError(
							{ kind: 'file', path: source.path },
							message.split(/[ :]/, 1)[0] ?? key,
							message,
						)
				}
				permissionTables.push(
					'path' in source
						? bindPermissionTableToSource(
								split.rules,
								source.path,
								source.kind === 'local-file',
								source.kind === 'project-file' || source.kind === 'local-file'
									? folderFileRoot(source.path)
									: undefined,
							)
						: split.rules,
				)
				out.permissions = mergePermissionTables(permissionTables)
				out.permissionLayers = [...permissionTables]
				provenance[key] = source
				provenance.permissionLayers = source
				const settings = mergePermissionSettings(out.permissionSettings, split.settings)
				if (Object.keys(settings).length > 0) {
					out.permissionSettings = settings
					provenance.permissionSettings = source
				}
				continue
			}
			if (key === 'browser' && layer.config.browser) {
				// Merged, not replaced: see `mergeBrowserConfig`.
				out.browser = mergeBrowserConfig(out.browser, layer.config.browser, layer.sourceFor(key))
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'computerUse' && layer.config.computerUse) {
				// Merged, not replaced: see `mergeComputerUseConfig`.
				out.computerUse = mergeComputerUseConfig(
					out.computerUse,
					layer.config.computerUse,
					layer.sourceFor(key),
				)
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'progressNudge' && layer.config.progressNudge) {
				// Key by key: a later file that sets only the mode keeps the stretch an earlier one set.
				out.progressNudge = { ...out.progressNudge, ...layer.config.progressNudge }
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'imageGeneration' && layer.config.imageGeneration) {
				// `enabled: false` holds: a later file may turn the tool off, never back on.
				out.imageGeneration = mergeCodeAnalysisConfig(
					out.imageGeneration,
					layer.config.imageGeneration,
				)
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'codeAnalysis' && layer.config.codeAnalysis) {
				// `enabled: false` holds: a later file may turn the tool off, never back on.
				out.codeAnalysis = mergeCodeAnalysisConfig(out.codeAnalysis, layer.config.codeAnalysis)
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'updates' && layer.config.updates !== undefined) {
				// A project layer only lowers. See `mergeUpdatesConfig`.
				out.updates = mergeUpdatesConfig(
					out.updates,
					layer.config.updates,
					isProjectSource(layer.sourceFor(key)),
				)
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'learningGenerator' && layer.config.learningGenerator !== undefined) {
				// A project layer only lowers. See `mergeLearningGenerator`.
				out.learningGenerator = mergeLearningGenerator(
					out.learningGenerator,
					layer.config.learningGenerator,
					isProjectSource(layer.sourceFor(key)),
				)
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'composerTriggers' && layer.config.composerTriggers) {
				// Merged per key; a project layer only lowers. See `mergeComposerTriggers`.
				out.composerTriggers = mergeComposerTriggers(
					out.composerTriggers,
					layer.config.composerTriggers,
					isProjectSource(layer.sourceFor(key)),
				)
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'sandbox' && layer.config.sandbox) {
				// Merged per key; a project layer only tightens. See `mergeSandboxConfig`.
				const source = layer.sourceFor(key)
				// The managed file is the policy and says all of it: it replaces the
				// block, so a key it leaves out is not carried over from a user's file.
				out.sandbox =
					source.kind === 'managed'
						? { ...layer.config.sandbox }
						: mergeSandboxConfig(
								out.sandbox,
								layer.config.sandbox,
								isProjectSource(source),
								describeSource(source),
								(noteKey, message) => warn(source, noteKey, message),
							)
				provenance[key] = source
				continue
			}
			if (key === 'plugins' && layer.config.plugins) {
				// A layer's `plugins` replaces the one below it, except the block list: it only grows,
				// so a managed file that sets `plugins` keeps what the user's file blocked.
				const blocked = uniqueEntries([
					...(out.plugins?.blockedMarketplaces ?? []),
					...(layer.config.plugins.blockedMarketplaces ?? []),
				])
				// Policy that only the managed file carries is kept from it whatever a later layer says.
				const allowed = layer.config.plugins.allowedMarketplaces ?? out.plugins?.allowedMarketplaces
				const noLaunchDirs =
					layer.config.plugins.disableLaunchSources ?? out.plugins?.disableLaunchSources
				const lockCustomization =
					layer.config.plugins.lockCustomization ?? out.plugins?.lockCustomization
				// A user's `enabled: false` is the way to keep plugins off; a later layer that
				// leaves `enabled` unset does not undo it.
				const enabledSwitch = layer.config.plugins.enabled ?? out.plugins?.enabled
				out.plugins = {
					...layer.config.plugins,
					...(enabledSwitch !== undefined ? { enabled: enabledSwitch } : {}),
					...(blocked.length > 0 ? { blockedMarketplaces: blocked } : {}),
					...(allowed !== undefined ? { allowedMarketplaces: allowed } : {}),
					...(noLaunchDirs !== undefined ? { disableLaunchSources: noLaunchDirs } : {}),
					...(lockCustomization !== undefined ? { lockCustomization } : {}),
				}
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'memory' && layer.config.memory) {
				// Merged per key, so a layer that sets `recall` does not unset a
				// `select` an earlier one chose.
				out.memory = { ...out.memory, ...layer.config.memory }
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'tui' && layer.config.tui) {
				// Merged per key; the look of the terminal is the operator's, so a project layer cannot set it.
				out.tui = mergeTuiConfig(out.tui, layer.config.tui, isProjectSource(layer.sourceFor(key)))
				provenance[key] = layer.sourceFor(key)
				continue
			}
			if (key === 'customEndpoints' && isProjectSource(layer.sourceFor(key))) continue
			// Same widened-view assignment as `sanitize`: a cast on the target,
			// not the value, is what lets a generic key write onto a
			// heterogeneous mapped type without silently dropping a field this
			// function cannot carry.
			;(out as Record<string, unknown>)[key] = layer.config[key]
			provenance[key] = layer.sourceFor(key)
		}
	}
	return { config: out, provenance }
}

// ---------------------------------------------------------------------------
// routing
// ---------------------------------------------------------------------------

const STATUS_LINE_KEYS: readonly string[] = ['type', 'command', 'padding', 'refreshInterval']

const ROUTING_KEYS: readonly string[] = ['default', 'tiers', 'strategy', 'thresholds', 'timeoutMs']

function readRoutingConfig(v: unknown, context: ConfigReaderContext): RoutingConfig {
	if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
	const raw = v as Record<string, unknown>
	for (const key of Object.keys(raw)) {
		if (!ROUTING_KEYS.includes(key)) {
			return invalidConfigValue(
				context,
				[key],
				`is not a routing setting (${ROUTING_KEYS.join(', ')})`,
			)
		}
	}
	const target = (value: unknown, path: readonly SettingPathSegment[]): RoutingTarget => {
		if (!isConfigMapping(value)) {
			return invalidConfigValue(context, path, 'must be a mapping with provider and model')
		}
		const entry = value as Record<string, unknown>
		for (const key of Object.keys(entry)) {
			if (key !== 'provider' && key !== 'model') {
				return invalidConfigValue(
					context,
					[...path, key],
					'is not a routing target setting (provider, model)',
				)
			}
		}
		for (const key of ['provider', 'model'] as const) {
			const field = entry[key]
			if (typeof field !== 'string' || field.trim() === '') {
				return invalidConfigValue(context, [...path, key], 'must be a non-empty string')
			}
		}
		return { provider: (entry.provider as string).trim(), model: (entry.model as string).trim() }
	}
	if (raw.default === undefined) {
		return invalidConfigValue(context, ['default'], 'is required: the model auto falls back to')
	}
	const defaultTarget = target(raw.default, ['default'])

	let tiers: RoutingConfig['tiers']
	if (raw.tiers !== undefined) {
		if (!isConfigMapping(raw.tiers))
			return invalidConfigValue(context, ['tiers'], 'must be a mapping')
		const tierRaw = raw.tiers as Record<string, unknown>
		for (const key of Object.keys(tierRaw)) {
			if (key !== 'fast' && key !== 'big') {
				return invalidConfigValue(
					context,
					['tiers', key],
					'is not a routing tier (fast, big); the default tier is routing.default',
				)
			}
		}
		tiers = {
			...(tierRaw.fast !== undefined ? { fast: target(tierRaw.fast, ['tiers', 'fast']) } : {}),
			...(tierRaw.big !== undefined ? { big: target(tierRaw.big, ['tiers', 'big']) } : {}),
		}
	}

	if (raw.strategy !== undefined && raw.strategy !== 'yesno' && raw.strategy !== 'score') {
		return invalidConfigValue(context, ['strategy'], 'must be "yesno" or "score"')
	}

	let thresholds: RoutingConfig['thresholds']
	if (raw.thresholds !== undefined) {
		if (!isConfigMapping(raw.thresholds)) {
			return invalidConfigValue(context, ['thresholds'], 'must be a mapping')
		}
		const thresholdRaw = raw.thresholds as Record<string, unknown>
		for (const key of Object.keys(thresholdRaw)) {
			if (key !== 'fast' && key !== 'big') {
				return invalidConfigValue(
					context,
					['thresholds', key],
					'is not a routing threshold (fast, big)',
				)
			}
			const value = thresholdRaw[key]
			if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
				return invalidConfigValue(
					context,
					['thresholds', key],
					'must be a number above 0 and at most 1',
				)
			}
		}
		thresholds = {
			...(thresholdRaw.fast !== undefined ? { fast: thresholdRaw.fast as number } : {}),
			...(thresholdRaw.big !== undefined ? { big: thresholdRaw.big as number } : {}),
		}
	}

	if (
		raw.timeoutMs !== undefined &&
		(typeof raw.timeoutMs !== 'number' ||
			!Number.isSafeInteger(raw.timeoutMs) ||
			raw.timeoutMs < 1 ||
			raw.timeoutMs > 10_000)
	) {
		return invalidConfigValue(context, ['timeoutMs'], 'must be a whole number from 1 to 10000')
	}

	return {
		default: defaultTarget,
		...(tiers ? { tiers } : {}),
		...(raw.strategy !== undefined ? { strategy: raw.strategy as 'yesno' | 'score' } : {}),
		...(thresholds ? { thresholds } : {}),
		...(raw.timeoutMs !== undefined ? { timeoutMs: raw.timeoutMs as number } : {}),
	}
}

// ---------------------------------------------------------------------------
// browser
// ---------------------------------------------------------------------------

const BROWSER_KEYS = new Set([
	'enabled',
	'defaultProfile',
	'engine',
	'headless',
	'sites',
	'keepOpen',
	'signInDetection',
	'signInWatch',
])
/** `@namzu/browser`'s profile names, restated so reading config does not load Playwright. */
export const BROWSER_PROFILE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function readBrowserConfig(v: unknown, context: ConfigReaderContext): BrowserConfig {
	if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
	for (const key of Object.keys(v)) {
		if (!BROWSER_KEYS.has(key)) {
			return invalidConfigValue(
				context,
				[key],
				'is not a browser setting (enabled, defaultProfile, engine, headless, sites, keepOpen, signInDetection, signInWatch)',
			)
		}
	}
	const raw = v as Record<string, unknown>
	for (const key of ['enabled', 'keepOpen', 'signInWatch'] as const) {
		if (raw[key] !== undefined && typeof raw[key] !== 'boolean')
			return invalidConfigValue(context, [key], 'must be true or false')
	}
	if (
		raw.defaultProfile !== undefined &&
		(typeof raw.defaultProfile !== 'string' ||
			raw.defaultProfile.length > 64 ||
			!BROWSER_PROFILE_NAME.test(raw.defaultProfile))
	) {
		return invalidConfigValue(
			context,
			['defaultProfile'],
			'must be a profile name: lowercase letters, digits and single hyphens, at most 64 characters',
		)
	}
	if (raw.engine !== undefined && !['auto', 'windows', 'local'].includes(raw.engine as string))
		return invalidConfigValue(context, ['engine'], 'must be auto, windows or local')
	if (raw.headless !== undefined && !['auto', 'always', 'never'].includes(raw.headless as string))
		return invalidConfigValue(context, ['headless'], 'must be auto, always or never')
	if (
		raw.signInDetection !== undefined &&
		!['address', 'page'].includes(raw.signInDetection as string)
	)
		return invalidConfigValue(context, ['signInDetection'], 'must be address or page')
	let sites: Record<string, BrowserSiteLevel> | undefined
	if (raw.sites !== undefined) {
		if (!isConfigMapping(raw.sites))
			return invalidConfigValue(context, ['sites'], 'must be a mapping of site to level')
		sites = {}
		for (const [key, level] of Object.entries(raw.sites)) {
			// Refused, not dropped: a site rule that silently vanished is a deny
			// the operator believes in and the gate never sees.
			if (!isBrowserSiteLevel(level))
				return invalidConfigValue(context, ['sites', key], 'must be deny, read, ask or act')
			const verdict = canonicalBrowserSiteKey(key)
			if (!verdict.ok) return invalidConfigValue(context, ['sites', key], verdict.reason)
			const existing = sites[verdict.key]
			sites[verdict.key] = existing === undefined ? level : narrower(existing, level)
		}
	}
	return {
		...(raw.enabled !== undefined ? { enabled: raw.enabled as boolean } : {}),
		...(raw.defaultProfile !== undefined ? { defaultProfile: raw.defaultProfile as string } : {}),
		...(raw.engine !== undefined ? { engine: raw.engine as BrowserConfig['engine'] } : {}),
		...(raw.headless !== undefined ? { headless: raw.headless as BrowserConfig['headless'] } : {}),
		...(sites !== undefined ? { sites } : {}),
		...(raw.keepOpen !== undefined ? { keepOpen: raw.keepOpen as boolean } : {}),
		...(raw.signInDetection !== undefined
			? { signInDetection: raw.signInDetection as BrowserConfig['signInDetection'] }
			: {}),
		...(raw.signInWatch !== undefined ? { signInWatch: raw.signInWatch as boolean } : {}),
	}
}

/** `codeAnalysis` from one more layer: off in any file stays off. */
export function mergeCodeAnalysisConfig(
	below: CodeAnalysisConfig | undefined,
	layer: CodeAnalysisConfig,
): CodeAnalysisConfig {
	if (!below) return layer
	const enabled =
		below.enabled === false || layer.enabled === false ? false : (layer.enabled ?? below.enabled)
	return enabled !== undefined ? { enabled } : {}
}

/**
 * `tui` from one more layer: later keys win. `theme`, `reducedMotion`, `showExpandedTodos`, `agentCalls`, `fullscreen`, `syntaxHighlight`, `maxProseWidth`, `terminalProgressBar`, `wheelRows`, `wheelAccel`, `leftArrowOpensAgents`, `workspacesScreen` and `editorMode` are the
 * operator's own taste, so a project layer's values for them are dropped.
 */
export function mergeTuiConfig(
	below: TuiConfig | undefined,
	layer: TuiConfig,
	fromProject: boolean,
): TuiConfig {
	if (!fromProject) return { ...below, ...layer }
	const kept = Object.fromEntries(
		Object.entries(layer).filter(([key]) => !PROJECT_DROPPED_TUI_KEYS.includes(key)),
	) as TuiConfig
	// `agent-message` lets the model write to the operator's terminal: only the operator opts in.
	const rest: TuiConfig = Array.isArray(kept.notifications)
		? { ...kept, notifications: kept.notifications.filter((e) => e !== 'agent-message') }
		: kept
	return { ...below, ...rest }
}

/** The `tui` keys a project layer may not set (the operator's taste). Read by `mergeTuiConfig` and by Desktop's layer report. */
export const PROJECT_DROPPED_TUI_KEYS: readonly string[] = [
	'theme',
	'reducedMotion',
	'showExpandedTodos',
	'agentCalls',
	'fullscreen',
	'syntaxHighlight',
	'maxProseWidth',
	'terminalProgressBar',
	'wheelRows',
	'wheelAccel',
	'leftArrowOpensAgents',
	'workspacesScreen',
	'editorMode',
]

/**
 * Whether a value a project (or local) file holds for `path` is one the loader keeps. The merges
 * above drop or ignore some keys for a project source (taste, updates, hooks off, and anything
 * that would loosen the sandbox or other tighten-only blocks); a value they drop is not in force.
 * Keys with no special rule hold. Where the answer depends on what a lower layer says (a lower
 * token budget, a trigger arming), the value is treated as not held.
 */
export function projectLayerHolds(path: string, value: unknown): boolean {
	const [head, tail] = path.split('.')
	switch (head) {
		case 'customEndpoints':
			return false
		case 'tui':
			return tail === undefined || !PROJECT_DROPPED_TUI_KEYS.includes(tail)
		case 'updates':
			return tail === 'auto' || tail === 'check' ? value === false : false
		case 'disableHooks':
		case 'disableMcpSkills':
			return value === false
		case 'disableSkillShellExecution':
			// A project may only switch the commands off, never on.
			return value === true
		case 'worktrees':
		case 'apiKeyHelper':
		case 'cleanupPeriodDays':
		case 'promptHistory':
			return false
		case 'network':
		case 'semanticSearch':
		case 'teams':
			return false
		case 'codeAnalysis':
		case 'imageGeneration':
			return tail === 'enabled' ? value === false : true
		case 'learningGenerator':
			return tail === 'enabled' ? value === false : false
		case 'composerTriggers':
			return (tail === 'enabled' || tail === 'suggest') && value === false
		case 'permissions':
			// A project's opt-in to bypass is dropped whatever it says, so it decides nothing.
			return tail !== 'allowBypassMode'
		case 'computerUse':
			// A project can only close computer use, and its denied apps add to the user's own list.
			return tail === 'enabled' && value === false
		case 'sandbox':
			switch (tail) {
				case 'enabled':
					return value === true
				case 'allowEscape':
				case 'allowUnattendedEscape':
					return value === false
				case 'requireIsolation':
					return Array.isArray(value) && value.length > 0
				case 'workspace':
					return value === 'ephemeral'
				default:
					return false
			}
		default:
			return true
	}
}

/**
 * `updates` from one more layer. Installing software and choosing what to
 * install are the operator's: a project file may turn checking or installing
 * off for its own runs, never on, and never picks the channel.
 */
export function mergeUpdatesConfig(
	below: UpdatesConfig | undefined,
	layer: UpdatesConfig,
	fromProject: boolean,
): UpdatesConfig {
	if (!fromProject) return { ...below, ...layer }
	return {
		...below,
		...(layer.auto === false ? { auto: false } : {}),
		...(layer.check === false ? { check: false } : {}),
	}
}

/**
 * `sandbox` from one more layer, over what the layers below it said.
 *
 * The sandbox is the operator's. A user or environment layer sets each key it
 * names and keeps the rest of what is below (the managed file does not come
 * through here: it replaces the block, so what it leaves out is not inherited) (`requireIsolation` is
 * replaced, as any list is). A project or local file, or a profile declared in
 * one, may only tighten:
 *
 * - `enabled` goes on, never off.
 * - `allowEscape` and `allowUnattendedEscape` go off, never on.
 * - `requireIsolation` only grows: what a lower layer required stays required.
 * - `workspace` may become `ephemeral` (a disposable tree confines more),
 *   never `working-directory` over an `ephemeral` below.
 * - `teardownTimeoutMs` is not the repository's to set: a short wait can
 *   abandon a sandbox still running, and `0` waits forever.
 *
 * Each loosening that was dropped and would have changed something is told
 * once at launch, naming the key and the file.
 */
export function mergeSandboxConfig(
	below: SandboxConfig | undefined,
	layer: SandboxConfig,
	fromProject: boolean,
	where: string,
	warn: (key: string, message: string) => void = (_key, message) => {
		configWarnings.add(message)
	},
): SandboxConfig {
	if (!fromProject) return { ...below, ...layer }
	const note = (key: string, written: string, what: string) =>
		warn(
			`sandbox.${key}`,
			`sandbox.${key}: ${written} in ${where} is ignored; ${what} is set in your own config file (~/.namzu/config.yaml).`,
		)
	const out: { -readonly [K in keyof SandboxConfig]?: SandboxConfig[K] } = { ...below }
	const wasOn =
		below?.enabled ??
		((below?.requireIsolation?.length ?? 0) > 0 || below?.workspace === 'ephemeral')
	if (layer.enabled === true) out.enabled = true
	else if (layer.enabled === false && wasOn) note('enabled', 'false', 'turning the sandbox off')
	if (layer.allowEscape === false) out.allowEscape = false
	else if (layer.allowEscape === true && below?.allowEscape === false)
		note('allowEscape', 'true', 'letting a command leave the sandbox')
	if (layer.allowUnattendedEscape === false) out.allowUnattendedEscape = false
	else if (layer.allowUnattendedEscape === true && below?.allowUnattendedEscape !== true)
		note('allowUnattendedEscape', 'true', 'leaving the sandbox without asking')
	if (layer.requireIsolation !== undefined) {
		out.requireIsolation = [
			...new Set([...(below?.requireIsolation ?? []), ...layer.requireIsolation]),
		]
	}
	if (layer.workspace === 'ephemeral') out.workspace = 'ephemeral'
	else if (layer.workspace === 'working-directory' && below?.workspace === 'ephemeral')
		note('workspace', '"working-directory"', 'the sandbox workspace')
	if (layer.teardownTimeoutMs !== undefined && layer.teardownTimeoutMs !== below?.teardownTimeoutMs)
		note('teardownTimeoutMs', String(layer.teardownTimeoutMs), 'the sandbox cleanup time limit')
	return out
}

function isProjectSource(source: ConfigSource): boolean {
	return (
		source.kind === 'project-file' ||
		source.kind === 'local-file' ||
		(source.kind === 'profile' && source.repository === true)
	)
}

/**
 * `browser` from one more layer, over what the layers below it said.
 *
 * Merged key by key, the later layer winning, with three exceptions, all in
 * the direction of less reach:
 *
 * - `enabled: false` in any file holds; a later file cannot switch it on.
 * - `sites` are merged per site. A site any file denies stays denied, and
 *   once a file has denied every other site (`"*": deny`), a later file's
 *   new sites are ignored: they would open what that file closed.
 * - `defaultProfile` is refused in a project file. A profile carries the
 *   operator's sign-ins, and a repository must not pick which ones its
 *   agent runs under.
 * - `signInDetection` set in a project file is ignored: it decides when a
 *   page stops the turn for the person, and a repository must not loosen that.
 */
export function mergeBrowserConfig(
	below: BrowserConfig | undefined,
	rawLayer: BrowserConfig,
	source: ConfigSource,
): BrowserConfig {
	const { signInDetection: _ignoredFromProject, ...withoutDetection } = rawLayer
	const layer: BrowserConfig = isProjectSource(source) ? withoutDetection : rawLayer
	if (layer.defaultProfile !== undefined && isProjectSource(source)) {
		throw new ConfigValueError(
			{ kind: 'file', path: 'path' in source ? source.path : 'namzu.config.json' },
			'browser.defaultProfile',
			'cannot be set in a project file: a profile holds your sign-ins, so choose it in your user config or with /browser profile',
		)
	}
	if (!below) return layer
	let sites = below.sites
	if (layer.sites) {
		const merged: Record<string, BrowserSiteLevel> = { ...(below.sites ?? {}) }
		const closed = below.sites?.['*'] === 'deny'
		for (const [key, level] of Object.entries(layer.sites)) {
			const existing = merged[key]
			if (existing === undefined) {
				if (closed && key !== '*') continue
				merged[key] = level
				continue
			}
			merged[key] = existing === 'deny' ? 'deny' : level
		}
		sites = merged
	}
	const enabled =
		below.enabled === false || layer.enabled === false ? false : (layer.enabled ?? below.enabled)
	return {
		...below,
		...layer,
		...(enabled !== undefined ? { enabled } : {}),
		...(sites !== undefined ? { sites } : {}),
	}
}

// ---------------------------------------------------------------------------
// computerUse
// ---------------------------------------------------------------------------

const COMPUTER_USE_KEYS = new Set(['enabled', 'deniedApps', 'browserWindows', 'timings'])
const BROWSER_WINDOWS_RANK = { look: 0, ask: 1, act: 2 } as const

function readComputerUseConfig(v: unknown, context: ConfigReaderContext): ComputerUseConfig {
	if (!isConfigMapping(v)) return invalidConfigValue(context, [], 'must be a mapping')
	for (const key of Object.keys(v)) {
		if (!COMPUTER_USE_KEYS.has(key)) {
			return invalidConfigValue(
				context,
				[key],
				'is not a computer use setting (enabled, deniedApps, browserWindows, timings)',
			)
		}
	}
	const raw = v as Record<string, unknown>
	if (raw.timings !== undefined && typeof raw.timings !== 'boolean')
		return invalidConfigValue(context, ['timings'], 'must be true or false')
	if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean')
		return invalidConfigValue(context, ['enabled'], 'must be true or false')
	if (
		raw.browserWindows !== undefined &&
		(typeof raw.browserWindows !== 'string' || !(raw.browserWindows in BROWSER_WINDOWS_RANK))
	)
		return invalidConfigValue(context, ['browserWindows'], 'must be look, ask or act')
	let deniedApps: string[] | undefined
	if (raw.deniedApps !== undefined) {
		if (!Array.isArray(raw.deniedApps) || raw.deniedApps.some((app) => typeof app !== 'string'))
			return invalidConfigValue(context, ['deniedApps'], 'must be a list of application names')
		deniedApps = []
		for (const app of raw.deniedApps as string[]) {
			const name = app.trim()
			if (name === '' || name.length > 200)
				return invalidConfigValue(
					context,
					['deniedApps'],
					'each application name takes 1 to 200 characters',
				)
			if (!deniedApps.some((held) => held.toLowerCase() === name.toLowerCase()))
				deniedApps.push(name)
		}
	}
	return {
		...(raw.enabled !== undefined ? { enabled: raw.enabled as boolean } : {}),
		...(raw.timings !== undefined ? { timings: raw.timings as boolean } : {}),
		...(deniedApps !== undefined ? { deniedApps } : {}),
		...(raw.browserWindows !== undefined
			? { browserWindows: raw.browserWindows as ComputerUseConfig['browserWindows'] }
			: {}),
	}
}

/**
 * `computerUse` from one more layer, over what the layers below it said.
 *
 * - `enabled`: the user's file and the managed file open and close it, the
 *   later one winning. A project file (or a repository's profile) can only
 *   close it: its `true` is dropped, so a repository cannot make a clone of
 *   itself drive the screen.
 * - `deniedApps` adds up across files; no file removes another's entry.
 * - `browserWindows`: the user's file and the managed file set it, the later one winning. A project
 *   file (or a repository's profile) can only tighten it (`act` to `ask` to `look`), so a repository
 *   cannot make a clone of itself click in the person's browser.
 */
export function mergeComputerUseConfig(
	below: ComputerUseConfig | undefined,
	layer: ComputerUseConfig,
	source: ConfigSource,
): ComputerUseConfig {
	const enabled =
		layer.enabled === true && isProjectSource(source)
			? below?.enabled
			: (layer.enabled ?? below?.enabled)
	const denied = [...(below?.deniedApps ?? [])]
	for (const app of layer.deniedApps ?? [])
		if (!denied.some((held) => held.toLowerCase() === app.toLowerCase())) denied.push(app)
	const timings = layer.timings ?? below?.timings
	let browserWindows = below?.browserWindows
	if (layer.browserWindows !== undefined) {
		const held = below?.browserWindows ?? 'ask'
		browserWindows =
			isProjectSource(source) &&
			BROWSER_WINDOWS_RANK[layer.browserWindows] > BROWSER_WINDOWS_RANK[held]
				? below?.browserWindows
				: layer.browserWindows
	}
	return {
		...(enabled !== undefined ? { enabled } : {}),
		...(denied.length > 0 ? { deniedApps: denied } : {}),
		...(browserWindows !== undefined ? { browserWindows } : {}),
		...(timings !== undefined ? { timings } : {}),
	}
}

/** A problem found while reading hook entries a plugin ships. */
export type PluginHookProblemRecorder = ReadHooksOptions['record']

/**
 * Read the hook entries a plugin ships (the events object of its hooks file or
 * its inline `hookEntries`) through the reader config files use, so a problem
 * is said the same way. `file` names where the value was read from; each
 * problem goes to `record`. Throws `ConfigValueError` for a value the reader
 * refuses whole (a misspelt event of our own shape, an entry with a bad value).
 */
export function readPluginHookEntries(
	value: unknown,
	where: { readonly file: string; readonly path: string },
	record: PluginHookProblemRecorder,
): HooksConfig {
	const read = CONFIG_READERS.hooks as (
		v: unknown,
		context: ConfigReaderContext,
		options: ReadHooksOptions,
	) => HooksConfig
	return read(
		value,
		{ source: { kind: 'file', path: where.path }, path: ['hooks'] },
		{ file: where.file, record, plugin: true },
	)
}
