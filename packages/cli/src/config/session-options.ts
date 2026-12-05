import { resolve } from 'node:path'

import { type LaunchEnvironment, launchRefusal } from '../permissions/launch.js'
import type { AgentSessionOptions } from '../tui/agent.js'
import { hookSwitch } from './hook-layers.js'
import type { NamzuCliConfig, TurnLimitsConfig } from './schema.js'

/**
 * The one place a loaded configuration becomes the options of a session.
 *
 * `namzu exec`, `exec --json` and the ACP host (what Desktop runs) each used
 * to spell this out by hand, and each missed keys another passed: Desktop
 * saved a spending limit it never read. They all call this now, so a key
 * added here reaches every host, and `session-options.test.ts` fails when a
 * key is added to the schema without being named here or excluded below with
 * a reason.
 */

/** What a host adds to the configuration: command-line flags and its own resolution. */
export interface SessionOptionsExtras {
	/** The folder the session works in; relative `additionalDirectories` resolve against it. */
	readonly cwd: string
	/** Flag overrides of the `limits` block, each winning over the file. */
	readonly limitsFromFlags?: TurnLimitsConfig
	/** `--hand-back`: on even when the config leaves it off. */
	readonly handBackFlag?: boolean
	/** Tool servers after the host resolved its flags; absent: the config's own. */
	readonly mcpServers?: AgentSessionOptions['mcpServers']
	/** `--add-dir` folders, already absolute and checked; added to the configured list. */
	readonly additionalDirectories?: readonly string[]
}

/** The session options a configuration decides. Hosts spread this and add their own. */
export type ConfigSessionOptions = Pick<
	AgentSessionOptions,
	| 'learningObservations'
	| 'permissionSettings'
	| 'mcpServers'
	| 'disableMcpSkills'
	| 'plugins'
	| 'skills'
	| 'web'
	| 'smallModel'
	| 'hooks'
	| 'hooksSwitch'
	| 'skillShellDisabled'
	| 'compaction'
	| 'memory'
	| 'limits'
	| 'workflow'
	| 'handBack'
	| 'savedEffort'
	| 'closingSummary'
	| 'outputStyle'
	| 'attribution'
	| 'instructionExcludes'
	| 'includeGitInstructions'
	| 'language'
	| 'timeZone'
	| 'timeFormat'
	| 'sandbox'
	| 'decision'
	| 'toolResultScreens'
	| 'codeAnalysis'
	| 'imageGeneration'
	| 'additionalDirectories'
	| 'deniedComputerApps'
	| 'browserWindows'
>

/**
 * Every top-level configuration key, and where it goes. A key is either
 * mapped by `sessionOptionsFromConfig` (the session option it feeds) or
 * excluded with the reason no session option is built from it. The guard test
 * compares this table with the schema.
 */
export const SESSION_KEY_MAP: Readonly<Record<keyof NamzuCliConfig, string>> = {
	format: 'excluded: how the command prints, not the session',
	quiet: 'excluded: how the command prints, not the session',
	permissions: 'excluded: compiled to rules by the host with its own flag layers (`rules`)',
	permissionLayers: 'excluded: compiled to rules by the host with its own flag layers (`rules`)',
	permissionSettings: 'permissionSettings',
	permissionChecks: 'excluded: read by the permission compiler the host calls, not by the session',
	profiles: 'excluded: resolved into the loaded config before any host reads it',
	env: 'excluded: exported to the process environment when the settings are read, not a session option',
	mcpServers: 'mcpServers',
	plugins: 'plugins',
	limits: 'limits',
	workflow: 'workflow',
	goal: 'excluded: goal rounds are driven by the terminal app, not by a session option',
	handBack: 'handBack',
	worktrees: 'excluded: read when a worktree is made (`openManagedWorktrees`), not by the session',
	statusMarks: 'excluded: a sidebar display choice read by the desktop app, not by the session',
	effort: 'savedEffort',
	fast: 'excluded: read once by the terminal app at launch, like `--fast`; no other host has fast mode',
	respectGitignore:
		'excluded: read by the terminal app and the desktop app for their file pickers, not by the session',
	closingSummary: 'closingSummary',
	agentSettings:
		'excluded: the terminal app and the desktop host mount the settings tools (`agentSettingsOn`); other hosts have no card to ask on',
	outputStyle: 'outputStyle',
	attribution: 'attribution',
	instructionExcludes: 'instructionExcludes',
	includeGitInstructions: 'includeGitInstructions',
	language: 'language',
	timeZone: 'timeZone',
	timeFormat: 'timeFormat',
	promptSuggestions:
		'excluded: read by the terminal app after a reply, not by the session; no other host draws a suggestion',
	archiveInactive:
		'excluded: read by the desktop host when it lists conversations, not by the session',
	cleanupPeriodDays:
		'excluded: read by the terminal app when it starts, to remove old conversations, not by the session',
	promptHistory: 'excluded: read by the terminal app for its prompt box, not by the session',
	sandbox: 'sandbox',
	web: 'web',
	// Whether the tools are offered is `capabilityOptionsFromConfig`, from the host's descriptor.
	computerUse: 'deniedComputerApps',
	browser: 'excluded: the browser needs a host to own it (Desktop builds it in the ACP host)',
	codeAnalysis: 'codeAnalysis',
	semanticSearch: 'excluded: toolOptionsFromConfig mounts semantic search in interactive sessions',
	imageGeneration: 'imageGeneration',
	decision: 'decision',
	model: 'excluded: picks the model, which the host decides with `routing` and its provider flags',
	routing: 'excluded: only a host that routes (Auto) passes it, and each decides when',
	smallModel: 'smallModel',
	hooks: 'hooks',
	disableHooks: 'hooksSwitch',
	hooksManagedOnly: 'hooksSwitch',
	disableMcpSkills: 'disableMcpSkills',
	disableSkillShellExecution: 'skillShellDisabled',
	apiKeyHelper:
		'excluded: read where sessions find their credentials (`probeAgentSession`), from the user and managed files only',
	additionalDirectories: 'additionalDirectories',
	toolResultScreens: 'toolResultScreens',
	compaction: 'compaction',
	memory: 'memory',
	telemetry: 'excluded: set up once by the process, not per session',
	tui: 'excluded: terminal display settings',
	updates: 'excluded: the self-updater, not a session',
	network: 'excluded: read by the terminal app that runs the Namzu network, not by a session',
	teams:
		'excluded: read at each named Agent call through the teams gate (`integrations/teams/enabled.ts`), not carried in the session options',
	modelCatalogueRefresh: 'excluded: read by the catalogue refresher at start, not by a session',
	shareDesktopSignIn: 'excluded: read where a stored sign-in is looked up, not by a session',
	hypermode: 'excluded: a per-turn send option, see `turnOptionsFromConfig`',
	refusalFallback: 'excluded: a per-turn send option, see `turnOptionsFromConfig`',
	progressNudge:
		'excluded: needs to know whether anyone watches, so each host resolves it with `resolveProgressNudge`',
	learningObservations: 'learningObservations',
	learningGenerator: 'excluded: the terminal app starts the generator, no session option reads it',
	schedule: 'excluded: read by the scheduler daemon',
	skills: 'skills',
	composerTriggers: 'excluded: terminal composer keywords',
	statusLine: 'excluded: terminal status line',
}

export function sessionOptionsFromConfig(
	config: NamzuCliConfig,
	extras: SessionOptionsExtras,
): ConfigSessionOptions {
	const limits = { ...config.limits, ...extras.limitsFromFlags }
	const mcpServers = extras.mcpServers ?? config.mcpServers
	const hooksSwitch = hookSwitch(config)
	const additionalDirectories = [
		...new Set(
			[...(config.additionalDirectories ?? []), ...(extras.additionalDirectories ?? [])].map(
				(dir) => resolve(extras.cwd, dir),
			),
		),
	]
	return {
		learningObservations: config.learningObservations !== false,
		...(config.permissionSettings ? { permissionSettings: config.permissionSettings } : {}),
		...(mcpServers ? { mcpServers } : {}),
		...(config.disableMcpSkills === true ? { disableMcpSkills: true } : {}),
		...(config.plugins ? { plugins: config.plugins } : {}),
		...(config.skills ? { skills: config.skills } : {}),
		...(config.web ? { web: config.web } : {}),
		...(config.smallModel ? { smallModel: config.smallModel } : {}),
		...(config.hooks ? { hooks: config.hooks } : {}),
		...(hooksSwitch ? { hooksSwitch } : {}),
		...(config.disableSkillShellExecution === true ? { skillShellDisabled: true } : {}),
		...(config.compaction ? { compaction: config.compaction } : {}),
		...(config.memory ? { memory: config.memory } : {}),
		...(Object.keys(limits).length > 0 ? { limits } : {}),
		...(config.workflow ? { workflow: config.workflow } : {}),
		...(extras.handBackFlag || config.handBack?.enabled !== false ? { handBack: true } : {}),
		...(config.effort ? { savedEffort: config.effort } : {}),
		...(config.closingSummary === false ? { closingSummary: false } : {}),
		...(config.outputStyle ? { outputStyle: config.outputStyle } : {}),
		...(config.attribution ? { attribution: config.attribution } : {}),
		...(config.instructionExcludes?.length
			? { instructionExcludes: config.instructionExcludes }
			: {}),
		...(config.includeGitInstructions === false ? { includeGitInstructions: false } : {}),
		...(config.language ? { language: config.language } : {}),
		...(config.timeZone ? { timeZone: config.timeZone } : {}),
		...(config.timeFormat ? { timeFormat: config.timeFormat } : {}),
		...(config.sandbox ? { sandbox: config.sandbox } : {}),
		...(config.decision ? { decision: config.decision } : {}),
		...(config.codeAnalysis ? { codeAnalysis: config.codeAnalysis } : {}),
		...(config.imageGeneration ? { imageGeneration: config.imageGeneration } : {}),
		...(additionalDirectories.length > 0 ? { additionalDirectories } : {}),
		...(config.computerUse?.deniedApps?.length
			? { deniedComputerApps: config.computerUse.deniedApps }
			: {}),
		...(config.computerUse?.browserWindows
			? { browserWindows: config.computerUse.browserWindows }
			: {}),
		// `!== undefined`, not truthiness: an empty list is the operator turning
		// the default screen OFF, and a falsy check would drop it.
		...(config.toolResultScreens !== undefined
			? { toolResultScreens: config.toolResultScreens }
			: {}),
	}
}

/** The session options a one-turn unattended host leaves out, each with the reason. */
export type SessionOptionExclusions = Readonly<Partial<Record<keyof ConfigSessionOptions, string>>>

/**
 * What `namzu drain` does not take from the saved settings, and why. Every other key the
 * resolver produces reaches a drain pass: its hooks run, its output style applies.
 */
export const DRAIN_EXCLUSIONS: SessionOptionExclusions = {
	learningObservations:
		'the observations feed defaults to on in the resolver; an unattended one-turn run has no person to learn from and would start writing under the project state directory, which is a default this change must not move',
	handBack:
		'a drain pass has no place to record that the model handed the task back, so the note would be lost; the turn it resumes was decided by a person already',
}

/**
 * What a scheduled run does not take from the saved settings, and why. The job's own grant and
 * budget decide these, so a saved setting cannot silently change what the person scheduled.
 */
export const SCHEDULED_EXCLUSIONS: SessionOptionExclusions = {
	learningObservations:
		'the observations feed defaults to on in the resolver; an unattended one-turn run has no person to learn from and would start writing under the project state directory, which is a default this change must not move',
	limits:
		"the job's own budget (iterations, tokens, wall clock) replaces the saved limits: the person budgeted this job",
	sandbox:
		"the job's execution grant decides: a sandbox when it says so, none otherwise, whatever the saved setting is",
	web: "the job's network policy decides whether the web tools exist",
	additionalDirectories:
		'the job lists the folders it was granted; saved extra folders would widen that grant',
}

/**
 * The capability defaults the entry points deliberately do not share, so nobody reads the
 * difference as an oversight. A default is not a setting: changing one changes what a person who
 * never touched Settings gets, which is a decision of its own.
 */
export const CAPABILITY_DEFAULTS_NOT_UNIFIED: Readonly<Record<string, string>> = {
	codeAnalysis:
		'the code index is on by default in the terminal app, the desktop app and any other ACP client (built on the first call, so a conversation that never asks pays nothing), and off unless configured in exec, drain and scheduled runs (a one-turn run would pay for an index it never asks about); a configured value reaches every host through `sessionOptionsFromConfig`',
}

/**
 * `sessionOptionsFromConfig` for a one-turn unattended host (drain, a scheduled run): every key
 * the saved configuration sets, except the ones the host lists with a reason. A key can no longer
 * be dropped by leaving it out of a hand-written spread.
 */
export function oneTurnSessionOptions(
	config: NamzuCliConfig,
	extras: SessionOptionsExtras,
	exclusions: SessionOptionExclusions,
): ConfigSessionOptions {
	const all = sessionOptionsFromConfig(config, extras)
	return Object.fromEntries(
		Object.entries(all).filter(([key]) => !Object.hasOwn(exclusions, key)),
	) as ConfigSessionOptions
}

/**
 * What an entry point cannot do. Each host fills in only this; what the person's
 * settings turn on is then the same everywhere (`capabilityOptionsFromConfig`),
 * and a run with nobody to ask differs only in the named checks below.
 */
export interface HostDescriptor {
	/** A question can be put to a person during a turn (a question card or a prompt). */
	readonly canAsk: boolean
	/** A person sits at this host's own screen or window and sees what the agent does on it. */
	readonly hasScreenOwner: boolean
	/** The host runs a Pal, which has its own computer and never the person's. */
	readonly isPal: boolean
	/** One turn, then the session closes: a setting changed meanwhile cannot apply. */
	readonly oneTurn: boolean
	/**
	 * The code index tool is offered with no setting at all. It is built on the first call, so a
	 * conversation that never asks costs nothing; a one-turn run is left out because it would pay
	 * for an index it never asked about.
	 */
	readonly codeIndexByDefault: boolean
	/** The model may open a page in the person's own browser: the person is at this machine's screen. */
	readonly opensPages: boolean
	/**
	 * The model is given the `schedule` tool, and a person confirms every job it proposes on this
	 * host's own screen or card. Only a host with a person to answer has it; a host that cannot ask
	 * never does, because a job runs later with nobody watching.
	 */
	readonly mountsScheduleTool: boolean
	/**
	 * A background job's end can start a turn on an idle session here, so the model ends its turn
	 * on one and is told when it exits. Where it is false the run ends with its turn (or has no
	 * ledger to wake from) and `wait_for_job` stays a loaded tool.
	 */
	readonly wakesOnJobEnd: boolean
	/**
	 * The model is given `schedule_self`: leave a note for its own job's next run, pause that job,
	 * or file a proposed change a person accepts later. Only a scheduled run has it, bound to its
	 * own job; it is never mounted beside `schedule`, in an interactive session, or in a sub-agent.
	 */
	readonly mountsScheduleSelfTool: boolean
}

/** Every entry point that builds a session, as the descriptor it passes. */
export const HOSTS = {
	/** `namzu`, `namzu resume`: a person at the terminal. */
	terminal: {
		canAsk: true,
		hasScreenOwner: true,
		isPal: false,
		oneTurn: false,
		codeIndexByDefault: true,
		opensPages: true,
		mountsScheduleTool: true,
		wakesOnJobEnd: true,
		mountsScheduleSelfTool: false,
	},
	/** `namzu acp --desktop`: the desktop app draws the cards. */
	acpDesktop: {
		canAsk: true,
		hasScreenOwner: true,
		isPal: false,
		oneTurn: false,
		codeIndexByDefault: true,
		opensPages: true,
		mountsScheduleTool: true,
		wakesOnJobEnd: true,
		mountsScheduleSelfTool: false,
	},
	/** `namzu acp` for any other client: no card to ask on. */
	acpBare: {
		canAsk: false,
		hasScreenOwner: false,
		isPal: false,
		oneTurn: false,
		codeIndexByDefault: true,
		opensPages: false,
		mountsScheduleTool: false,
		wakesOnJobEnd: false,
		mountsScheduleSelfTool: false,
	},
	/** A Pal conversation over ACP: its own computer behind the same tool name. */
	pal: {
		canAsk: false,
		hasScreenOwner: false,
		isPal: true,
		oneTurn: false,
		codeIndexByDefault: false,
		opensPages: false,
		mountsScheduleTool: false,
		wakesOnJobEnd: false,
		mountsScheduleSelfTool: false,
	},
	/** `namzu exec`, `namzu -p`. */
	exec: {
		canAsk: false,
		hasScreenOwner: false,
		isPal: false,
		oneTurn: true,
		codeIndexByDefault: false,
		opensPages: false,
		mountsScheduleTool: false,
		wakesOnJobEnd: false,
		mountsScheduleSelfTool: false,
	},
	/** `namzu exec --json`. */
	execJson: {
		canAsk: false,
		hasScreenOwner: false,
		isPal: false,
		oneTurn: true,
		codeIndexByDefault: false,
		opensPages: false,
		mountsScheduleTool: false,
		wakesOnJobEnd: false,
		mountsScheduleSelfTool: false,
	},
	/** `namzu drain`: a durable background resume. */
	drain: {
		canAsk: false,
		hasScreenOwner: false,
		isPal: false,
		oneTurn: true,
		codeIndexByDefault: false,
		opensPages: false,
		mountsScheduleTool: false,
		wakesOnJobEnd: false,
		mountsScheduleSelfTool: false,
	},
	/** A scheduled run. */
	scheduled: {
		canAsk: false,
		hasScreenOwner: false,
		isPal: false,
		oneTurn: true,
		codeIndexByDefault: false,
		opensPages: false,
		mountsScheduleTool: false,
		wakesOnJobEnd: false,
		mountsScheduleSelfTool: true,
	},
} as const satisfies Record<string, HostDescriptor>

/** The part of the configuration the capability options read. */
export type CapabilityConfig = Pick<NamzuCliConfig, 'computerUse' | 'imageGeneration'>

/** The capability options a host gets from its descriptor and the person's settings. */
export type HostCapabilityOptions = Pick<
	AgentSessionOptions,
	| 'enableComputerUse'
	| 'computerUseSwitch'
	| 'computerUseUnattended'
	| 'deniedComputerApps'
	| 'browserWindows'
	| 'readBrowserWindows'
	| 'readComputerUseTimings'
	| 'readImageGenerationEnabled'
>

/**
 * The capabilities the person's settings turn on, for any host: one start-up path, where a host
 * states only what it cannot do.
 *
 * - Computer use is mounted for every host but a Pal's. It is on only while `computerUse.enabled`
 *   says so (read at the top of every turn from `readConfig`, so a change applies on the next
 *   message), and off by default. A host with nobody to ask (`canAsk` or `hasScreenOwner` false)
 *   is `computerUseUnattended`: whatever needs a person is refused at once, in plain words.
 * - Browser windows: a host that cannot ask stays `look`; one that can reads the saved value live.
 * - Image generation: a host that lives past one turn reads its switch live.
 *
 * `readConfig` is how a long-lived host re-reads its files; absent, the loaded configuration stands.
 */
export function capabilityOptionsFromConfig(
	config: CapabilityConfig,
	host: HostDescriptor,
	readConfig?: () => CapabilityConfig,
): HostCapabilityOptions {
	// A Pal drives its own computer, never this one: nothing of the person's settings reaches it.
	if (host.isPal) return {}
	const read = readConfig ?? (() => config)
	return {
		enableComputerUse: true,
		computerUseSwitch: () => computerUseEnabled(read()),
		readComputerUseTimings: () => read().computerUse?.timings !== false,
		...(host.canAsk && host.hasScreenOwner ? {} : { computerUseUnattended: true }),
		...(config.computerUse?.deniedApps?.length
			? { deniedComputerApps: config.computerUse.deniedApps }
			: {}),
		browserWindows: host.canAsk ? (config.computerUse?.browserWindows ?? 'ask') : 'look',
		...(host.canAsk && !host.oneTurn
			? { readBrowserWindows: () => read().computerUse?.browserWindows ?? 'ask' }
			: {}),
		...(host.oneTurn
			? {}
			: {
					readImageGenerationEnabled: () => read().imageGeneration?.enabled !== false,
				}),
	}
}

/**
 * What each host offers that needs no card or answer from a person, from its descriptor and the
 * person's settings: the code index (on unless the settings switch it off, where the host builds
 * it by default; a configured value is honoured everywhere) and `open_url` (where the person is
 * at the screen).
 *
 * What a host leaves out on purpose, and why (the per-host table is
 * `HOST_TOOL_OFFERS`, read by its guard test):
 * - `open_url` has no setting of its own, as in the terminal: it is gated (network, not read-only), so a
 *   project file that makes it open a page is asked about in the default modes;
 * - the schedule tool needs the schedule card in Desktop, which has its own change;
 * - plan approval, the model switch and the command tool each need a card or a composer to
 *   answer on, which the desktop app has not got (its "Plan only" mode already reads and plans);
 * - goals are set by the person in the terminal, and only the terminal drives their rounds.
 */
export function toolOptionsFromConfig(
	config: Pick<NamzuCliConfig, 'codeAnalysis' | 'semanticSearch'>,
	host: HostDescriptor,
): Pick<AgentSessionOptions, 'codeAnalysis' | 'semanticSearch' | 'openUrl'> {
	if (host.isPal) return {}
	const configured = config.codeAnalysis
	return {
		...(configured?.enabled === false || !host.codeIndexByDefault
			? {}
			: { codeAnalysis: configured ?? {} }),
		...(host.codeIndexByDefault && config.semanticSearch
			? { semanticSearch: config.semanticSearch }
			: {}),
		...(host.opensPages ? { openUrl: true } : {}),
	}
}

/**
 * The session option a host's wake-up ability decides: `wait_for_job` waits behind `search_tools`
 * only where a job's end can wake an idle session. One function, so each entry point states only
 * its descriptor.
 */
export function waitOptionsFromHost(
	host: HostDescriptor,
): Pick<AgentSessionOptions, 'wakesOnJobEnd'> {
	return host.wakesOnJobEnd ? { wakesOnJobEnd: true } : {}
}

/**
 * The tools each host offers beyond the ones every host has, as the guard test reads them. A host
 * that does not offer one is listed with the reason, so a missing tool is never an oversight.
 */
export const HOST_TOOL_OFFERS: Readonly<
	Record<keyof typeof HOSTS, Readonly<Record<string, true | string>>>
> = {
	terminal: {
		code_analysis: true,
		schedule: true,
		skill: true,
		goals: true,
		model_switch: true,
		command: true,
		open_url: true,
		plan_mode: true,
	},
	acpDesktop: {
		code_analysis: true,
		schedule:
			'the other desktop app offers scheduling tools; Namzu Desktop has no schedule card to confirm on yet, so it is withheld until one lands',
		skill: 'the save-skill card already exists; the tool is mounted by the ACP host itself',
		goals:
			'the other desktop app has a goal tool; Namzu sets a goal in the terminal, which also drives its rounds, and Desktop has neither',
		model_switch:
			'the other desktop app has a model-switch tool; Namzu Desktop has its own picker and no answer card for the model asking',
		command: 'the command tool needs the terminal composer to run a command in',
		open_url: true,
		plan_mode:
			'the other desktop app has a plan-approval tool (ExitPlanMode) with an approval card; Namzu Desktop has "Plan only" and no approval card yet',
	},
	acpBare: {
		code_analysis: true,
		schedule: 'no card to confirm on',
		skill: 'no card to confirm on',
		goals: 'no way to set or drive one',
		model_switch: 'no way to answer',
		command: 'no composer',
		open_url: 'the person is not known to be at this machine',
		plan_mode: 'no approval card',
	},
	pal: {
		code_analysis: 'a Pal has its own computer, not this folder',
		schedule: 'a Pal has its own computer',
		skill: 'a Pal has its own computer',
		goals: 'a Pal has its own computer',
		model_switch: 'a Pal has its own computer',
		command: 'a Pal has its own computer',
		open_url: 'a Pal has its own computer',
		plan_mode: 'a Pal has its own computer',
	},
	exec: {
		code_analysis: 'a one-turn run would pay for an index it never asks about',
		schedule: 'nobody to confirm',
		skill: 'nobody to confirm',
		goals: 'one turn',
		model_switch: 'one turn',
		command: 'no composer',
		open_url: 'set by exec itself, from the terminal it runs in',
		plan_mode: 'nobody to approve',
	},
	execJson: {
		code_analysis: 'a one-turn run would pay for an index it never asks about',
		schedule: 'nobody to confirm',
		skill: 'nobody to confirm',
		goals: 'one turn',
		model_switch: 'one turn',
		command: 'no composer',
		open_url: 'machine-read output; no page opens',
		plan_mode: 'nobody to approve',
	},
	drain: {
		code_analysis: 'a one-turn run would pay for an index it never asks about',
		schedule: 'a background resume must not create schedules',
		skill: 'nobody to confirm',
		goals: 'one turn',
		model_switch: 'one turn',
		command: 'no composer',
		open_url: 'nobody is at the screen',
		plan_mode: 'nobody to approve',
	},
	scheduled: {
		code_analysis: 'a one-turn run would pay for an index it never asks about',
		schedule: 'a scheduled run must not create schedules',
		skill: 'nobody to confirm',
		goals: 'one turn',
		model_switch: 'one turn',
		command: 'no composer',
		open_url: 'nobody is at the screen',
		plan_mode: 'nobody to approve',
	},
}

/** Whether the computer tools are on: off unless the loaded configuration turned them on. */
export function computerUseEnabled(config: Pick<NamzuCliConfig, 'computerUse'>): boolean {
	return config.computerUse?.enabled === true
}

/**
 * The one plain sentence said when hypermode is asked for while dynamic workflows are off: by the
 * `/effort` option, the picker, or the saved `hypermode` key. Absent when workflows are on.
 */
export const HYPERMODE_NEEDS_WORKFLOWS =
	'Hypermode needs dynamic workflows, and they are off. Turn them on in Settings (Dynamic workflows) first.'

export function hypermodeRefusal(
	config: Pick<NamzuCliConfig, 'workflow'> | undefined,
): string | undefined {
	return config?.workflow?.enabled === false ? HYPERMODE_NEEDS_WORKFLOWS : undefined
}

/** What a configuration decides about each turn, rather than the session. */
export function turnOptionsFromConfig(config: NamzuCliConfig): {
	readonly hypermode?: true
	readonly refusalFallback?: NonNullable<NamzuCliConfig['refusalFallback']>
} {
	return {
		// The standing hypermode: on for every turn, as the terminal starts it. Not while dynamic
		// workflows are off: the mode is a way of using them (see `hypermodeRefusal`).
		...(config.hypermode === true && config.workflow?.enabled !== false
			? { hypermode: true as const }
			: {}),
		...(config.refusalFallback ? { refusalFallback: config.refusalFallback } : {}),
	}
}

/**
 * Whether the person opted in to the mode that skips every question
 * (`permissions.allowBypassMode`) or made it their default. The one predicate
 * the advertised list and the refusal on a pick share.
 */
export function bypassOptedIn(
	settings:
		| Pick<NonNullable<NamzuCliConfig['permissionSettings']>, 'allowBypassMode' | 'defaultMode'>
		| undefined,
): boolean {
	return settings?.allowBypassMode === true || settings?.defaultMode === 'bypass'
}

/**
 * The prompt permission modes a host advertises: Auto (`classify`) and bypass
 * (only after the opt-in), each left out when the configuration or the machine closes it (the same
 * decision `launchRefusal` makes when the pick arrives, so the list and the
 * refusal cannot disagree). An empty list means neither is on offer.
 */
export function advertisedPromptModes(
	config: NamzuCliConfig,
	environment?: LaunchEnvironment,
): ('bypass' | 'classify')[] {
	const settings = config.permissionSettings
	// Bypass is offered only after the person opted in; the forbid key and the root guard still close it.
	return (['bypass', 'classify'] as const).filter(
		(mode) =>
			(mode !== 'bypass' || bypassOptedIn(settings)) &&
			launchRefusal(mode, { settings, environment }) === undefined,
	)
}
