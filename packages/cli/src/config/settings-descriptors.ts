/**
 * Every setting Namzu Desktop shows, described once, next to the config loader.
 *
 * Desktop does not copy this list. The engine hands it over (`namzu/config/describe`)
 * and Desktop draws controls from it, so a key added here appears in Settings with
 * no Desktop change. A test fails when a top-level config key is neither described
 * here nor excluded with a reason.
 *
 * Writes go to the user file only. A project file is the repository's, so Desktop
 * never writes one.
 */

import { SESSION_EXPORT_EVENT_TYPES } from '../integrations/telemetry/session-export-events.js'
import { PREFIX_KEYS } from '../workspaces/prefix.js'
import { COMPOSER_TRIGGER_DEFAULTS, COMPOSER_TRIGGER_IDS } from './composer-triggers.js'
import type { ComposerTriggerId } from './schema.js'
import { TOOL_RESULT_SCREEN_NAMES, type ToolResultScreenName } from './tool-result-screens.js'
import { DEFAULT_SHOW_TURN_DURATION } from './turn-duration-default.js'

export type SettingSection =
	| 'general'
	| 'models'
	| 'projects'
	| 'appearance'
	| 'updates'
	| 'agent'
	| 'tools'
	| 'telemetry'
	| 'terminal'

/**
 * A heading inside a section, for rows that share one kind of effect. Closed on purpose: a screen
 * draws the heading from `SETTING_GROUP_LABELS`, so the words live here once and no page invents
 * its own. A row with no group sits above the grouped ones, under the section's own title.
 *
 * The words are the ones the Settings page shows. `command-line` is shared by two sections: it
 * marks what changes only the command line, what you type in a shell (its output, its profiles,
 * how it updates itself); the Desktop app and its conversations do not read those.
 */
export type SettingGroup =
	| 'choosing-models'
	| 'while-working'
	| 'limits'
	| 'helpers-workflows'
	| 'long-conversations'
	| 'memory'
	| 'learning-skills'
	| 'scheduled-tasks'
	| 'servers-hooks'
	| 'web'
	| 'browser'
	| 'computer-use'
	| 'code-plugins'
	| 'permissions'
	| 'folders'
	| 'conversations'
	| 'worktrees'
	| 'sandbox'
	| 'terminal-look'
	| 'terminal-mouse'
	| 'terminal-notifications'
	| 'terminal-message-box'
	| 'terminal-network'
	| 'saved-conversations'
	| 'traces'
	| 'command-line'

/** The heading each group is drawn under, and the order groups follow inside a section. */
export const SETTING_GROUP_LABELS: Readonly<Record<SettingGroup, string>> = {
	'choosing-models': 'Choosing models',
	'while-working': 'While Namzu works',
	limits: 'Limits',
	'helpers-workflows': 'Helpers and workflows',
	'long-conversations': 'Long conversations',
	memory: 'Memory',
	'learning-skills': 'Learning and skills',
	'scheduled-tasks': 'Scheduled tasks',
	'servers-hooks': 'Tool servers and hooks',
	web: 'Web',
	browser: 'Browser',
	'computer-use': 'Computer use',
	'code-plugins': 'Code and plugins',
	permissions: 'Permissions',
	folders: 'Folders',
	conversations: 'Conversations',
	worktrees: 'Worktrees',
	sandbox: 'Sandbox',
	'terminal-look': 'Terminal app: look',
	'terminal-mouse': 'Terminal app: mouse and scrolling',
	'terminal-notifications': 'Terminal app: notifications',
	'terminal-message-box': 'Terminal app: message box',
	'terminal-network': 'Terminal app: your other machines',
	'saved-conversations': 'Saved conversations',
	traces: 'Traces',
	'command-line': 'Command line',
}

export const SETTING_GROUP_ORDER: readonly SettingGroup[] = [
	'choosing-models',
	'while-working',
	'limits',
	'helpers-workflows',
	'long-conversations',
	'memory',
	'learning-skills',
	'scheduled-tasks',
	'servers-hooks',
	'web',
	'browser',
	'computer-use',
	'code-plugins',
	'permissions',
	'folders',
	'conversations',
	'worktrees',
	'sandbox',
	'terminal-look',
	'terminal-mouse',
	'terminal-notifications',
	'terminal-message-box',
	'terminal-network',
	'saved-conversations',
	'traces',
	'command-line',
]

/**
 * When a saved change reaches what the person is doing.
 *
 * - `now`: the next thing that reads it, with no wait.
 * - `next-turn`: the next message sent in an open conversation.
 * - `next-conversation`: a conversation started after the change; an open one keeps what it began with.
 * - `next-start`: the next time the terminal app or the engine starts.
 * - `next-launch`: the next time the Desktop app is opened.
 */
export type AppliesWhen = 'now' | 'next-turn' | 'next-conversation' | 'next-start' | 'next-launch'

/** The sentence a screen shows for each apply time. */
export const APPLIES_WHEN_TEXT: Readonly<Record<AppliesWhen, string>> = {
	now: 'Applies at once.',
	'next-turn': 'Applies from your next message.',
	'next-conversation': 'Applies to new conversations. Open ones keep what they have.',
	'next-start': 'Applies the next time Namzu starts.',
	'next-launch': 'Applies the next time the app opens.',
}

/**
 * The apply sentence for one row. A row only the terminal app reads says so, because "Namzu" alone
 * could mean the Desktop app, which does not wait for these.
 */
export function appliesTextFor(entry: Pick<SettingDescriptor, 'path' | 'appliesWhen'>): string {
	if (
		entry.appliesWhen === 'next-start' &&
		(entry.path.startsWith('tui.') ||
			entry.path.startsWith('composerTriggers.') ||
			entry.path === 'statusLine' ||
			entry.path === 'fast' ||
			entry.path === 'promptSuggestions')
	)
		return 'Applies the next time the terminal app starts.'
	return APPLIES_WHEN_TEXT[entry.appliesWhen]
}

/**
 * A value a setting holds when nothing is saved. A list is the list of ticked option values; a map
 * (a `levels` control) is the level each entry holds.
 */
export type SettingDefault =
	| boolean
	| number
	| string
	| readonly string[]
	| Readonly<Record<string, string>>

export interface SettingOption {
	/** The value written to the file. Never changes once shipped. */
	readonly value: string
	/** What a person reads. */
	readonly label: string
	/** One line saying what choosing it does. */
	readonly help?: string
}

export type SettingControl =
	| { readonly kind: 'toggle' }
	| { readonly kind: 'select'; readonly options: readonly SettingOption[] }
	| {
			readonly kind: 'checks'
			readonly options: readonly SettingOption[]
			/** Said for a list that holds every option (a missing key meaning all, for example). */
			readonly allLabel?: string
			/** Said beside a list with nothing ticked, when that is a choice with a consequence. */
			readonly emptyNote?: string
	  }
	/**
	 * A switch with event checks beside it, saved as `true` (the events in `whenOn`), `false`, or the
	 * list of ticked events. Unticking the last event writes `false`.
	 */
	| {
			readonly kind: 'toggle-checks'
			readonly options: readonly SettingOption[]
			readonly whenOn: readonly string[]
	  }
	/** A switch saved as one of two fixed lists: `on` when it is on, `off` when it is off. */
	| {
			readonly kind: 'toggle-list'
			readonly on: readonly string[]
			readonly off: readonly string[]
	  }
	/** One key of a closed list, chosen from a picker; the key is written as its `value`. */
	| { readonly kind: 'key'; readonly options: readonly SettingOption[] }
	/**
	 * A map from a fixed set of entries to one level each. An entry set to its default is left out of
	 * the file, and the key goes when the map is empty. The map of defaults is the descriptor's
	 * `default`.
	 */
	| {
			readonly kind: 'levels'
			readonly entries: readonly SettingOption[]
			readonly levels: readonly SettingOption[]
	  }
	/**
	 * The screens a tool result passes, each a name or `{ name, <field> }`. `passthrough` names the
	 * screen that takes a list of tools to let through, and the field that holds it.
	 */
	| {
			readonly kind: 'screens'
			readonly options: readonly SettingOption[]
			readonly passthrough: {
				readonly screen: string
				readonly field: string
				readonly label: string
				readonly placeholder?: string
			}
	  }
	/**
	 * A list of words typed one per entry, saved as a list of strings. `picker` names a way to choose
	 * an entry other than typing it; a screen that does not know it keeps the typed entry. `source`
	 * names the engine's own list the entries are offered from (the installed skills, each with a
	 * switch); a screen or a terminal that does not know it keeps the typed entries.
	 */
	| {
			readonly kind: 'list'
			readonly itemLabel: string
			readonly placeholder?: string
			readonly picker?: 'folder'
			readonly source?: 'skills'
	  }
	| {
			readonly kind: 'number'
			readonly min?: number
			readonly max?: number
			readonly unit?: string
	  }
	/** One line of text. `picker` names a way to choose it other than typing; a screen that does not know it keeps the box. */
	| {
			readonly kind: 'text'
			readonly placeholder?: string
			readonly picker?: 'folder'
			/** Prose a person writes: a box that wraps and keeps line breaks, under the row. */
			readonly multiline?: true
	  }
	/**
	 * A model named as `provider/model`, or just the model of the provider a conversation runs on.
	 * A screen offers the models it knows and still takes a name it does not list.
	 */
	| { readonly kind: 'model'; readonly placeholder?: string }
	/**
	 * The routing table, as a form: a default model, a fast and a large one, how a task is sized
	 * and how long that may take. Saved as the table the loader reads; thresholds kept as written.
	 */
	| { readonly kind: 'routing'; readonly example: string }
	/**
	 * The auto mode reviewer: a model and four lists of sentences (`lists`: the field is the option's
	 * `value`). A list left out keeps the built-in rules, a list that is given replaces them, and the
	 * entry `$defaults` stands for the built-ins at that place.
	 */
	| {
			readonly kind: 'auto-mode'
			readonly lists: readonly SettingOption[]
			readonly example: string
	  }
	/**
	 * The tool rules inside `permissions`: each a tool, an optional pattern of its input and an
	 * answer from `effects`. Only the rules are read and written; the mode keys that share the
	 * table (`defaultMode`, `disableBypassMode`, `disableAutoMode`, `outsideRoot`, `autoMode`) stay
	 * as they are. The saved value is the rule table (`{ tool: effect | { pattern: effect } }`).
	 */
	| {
			readonly kind: 'permission-rules'
			readonly effects: readonly SettingOption[]
			readonly example: string
	  }
	/**
	 * Cases that must come out as an answer, saved as a list of `{ tool, input, expect }`. A tool
	 * in `commandTools` takes its input as the one field `commandField`, so a screen offers a
	 * command box for it; any other tool's input is an object written as JSON.
	 */
	| {
			readonly kind: 'permission-checks'
			readonly effects: readonly SettingOption[]
			readonly commandTools: readonly string[]
			readonly commandField: string
			readonly example: string
	  }
	/**
	 * `browser.sites`: a site as the engine matches it and a level from `levels`, and the line `*`
	 * for every other site, which reads as `defaultLevel` when it is not written. Saved as the map.
	 */
	| {
			readonly kind: 'sites'
			readonly levels: readonly SettingOption[]
			readonly defaultLevel: string
			readonly example: string
	  }
	/** A list or table, edited as JSON and checked by the same reader the engine loads with. */
	| { readonly kind: 'json'; readonly example: string }
	/** Holds secrets or runs commands: Desktop shows whether it is set, never its value. */
	| { readonly kind: 'file-only' }

export interface SettingDescriptor {
	/** Dotted path inside the user config, for example `limits.maxIterations`. */
	readonly path: string
	readonly label: string
	readonly description: string
	readonly section: SettingSection
	/** The heading it sits under inside its section. Absent means directly under the section. */
	readonly group?: SettingGroup
	readonly control: SettingControl
	/**
	 * What the setting holds when its key is absent, as a typed value: a switch's on or off, a
	 * number, the chosen option, or the ticked options of a list. Screens draw the default from this,
	 * never from prose. Absent when the default cannot be written as one value (see `defaultText`).
	 */
	readonly default?: SettingDefault
	/** Said beside a typed default when it needs a caveat, for example that it differs in CI. */
	readonly defaultNote?: string
	/**
	 * Cases where the default is not `default`. The first rule whose key is set (`non-empty`) or
	 * equals `is` decides.
	 */
	readonly defaultWhen?: readonly {
		readonly path: string
		readonly is: 'non-empty' | string
		readonly value: SettingDefault
	}[]
	/** The default in words, for the rare setting with no typed default. */
	readonly defaultText?: string
	/** When a saved change reaches the work. */
	readonly appliesWhen: AppliesWhen
	/** A sentence shown in the confirmation dialog. Present means the change is confirmed first. */
	readonly confirm?: string
	/**
	 * Which new value asks. `on` and `off` apply to a toggle (for a `toggle-list`, `off` is its `off`
	 * list), `zero` to a number where 0 removes a cap, `drops-default` to a list of choices that
	 * leaves out an entry the default holds, and `widens` to a list of things Namzu may reach, where
	 * only a new list with an entry the list in force lacks asks (removing one never does), and
	 * `loosens` to the auto mode reviewer, which asks when its model changes or a list lets more
	 * run without a person (see `autoModeLoosened`), and to the permission rules, the self-checks and
	 * the browser sites, which ask when a change lets more run without a person (see `loosenedBy`). Absent means every change asks. Clearing a setting asks
	 * unless a select names its risky values and its default is none of them.
	 */
	readonly confirmWhen?: 'on' | 'off' | 'zero' | 'drops-default' | 'widens' | 'loosens'
	/**
	 * For a select, the one new value that asks; choosing any other value applies at once. Clearing
	 * asks only when the setting's default is that value. Absent means every change to a select asks.
	 */
	readonly confirmValue?: string
	/**
	 * For a select where more than one value is the risky direction, every value that asks.
	 * Choosing any other value applies at once. Clearing asks only when the default is one of them.
	 */
	readonly confirmValues?: readonly string[]
	/**
	 * Another setting this one does nothing without. Screens warn while that setting is not `is`
	 * (its saved value, or its default when unsaved); the control stays usable.
	 */
	readonly requires?: {
		readonly path: string
		readonly is: string
		readonly note: string
	}
	/**
	 * The row is shown only while another setting is `is` (its saved value, or its default when
	 * unsaved); a screen leaves it out otherwise. The saved value is untouched.
	 */
	readonly shownWhen?: {
		readonly path: string
		readonly is: string
	}
	/** Search words beyond the label. */
	readonly keywords?: readonly string[]
}

export interface SettingExclusion {
	readonly key: string
	readonly reason: string
}

const on = { kind: 'toggle' } as const
/** A row of the workflow group that only means something while dynamic workflows are on. */
const WORKFLOWS_ON = { path: 'workflow.enabled', is: 'true' } as const
const num = (min?: number, max?: number, unit?: string): SettingControl => ({
	kind: 'number',
	...(min !== undefined ? { min } : {}),
	...(max !== undefined ? { max } : {}),
	...(unit ? { unit } : {}),
})
/** A choice list: each entry is `[saved value, label, one line of help]`. */
const pick = (...entries: (readonly [string, string, string])[]): SettingControl => ({
	kind: 'select',
	options: entries.map(([value, label, help]) => ({ value, label, help })),
})
const checks = (...entries: (readonly [string, string])[]): SettingControl => ({
	kind: 'checks',
	options: entries.map(([value, label]) => ({ value, label })),
})
const eventChecks = (
	whenOn: readonly string[],
	...entries: (readonly [string, string, string])[]
): SettingControl => ({
	kind: 'toggle-checks',
	whenOn,
	options: entries.map(([value, label, help]) => ({ value, label, help })),
})
const TRIGGER_WORDS: Readonly<Record<ComposerTriggerId, { label: string; help: string }>> = {
	hypermode: {
		label: 'Hypermode',
		help: 'The word hypermode lets the model use workflows for one reply.',
	},
	workflow: {
		label: 'Workflow',
		help: 'The word workflow opts one reply into the workflow tool.',
	},
	'save-skill': {
		label: 'Save as skill',
		help: 'Phrases like "save this as a skill" run /skills save after the reply.',
	},
	schedule: {
		label: 'Schedule',
		help: 'Phrases like "run it every day" propose a scheduled job.',
	},
	'max-effort': {
		label: 'Maximum effort',
		help: 'On by default: the word ultrathink sets the highest effort for one reply. Switch it off to leave the word as plain text.',
	},
}

const SCREEN_WORDS: Readonly<Record<ToolResultScreenName, { label: string; help: string }>> = {
	correspondence: {
		label: 'Repeats the request',
		help: 'Refuses a result framed as untrusted that only repeats the request it answers.',
	},
	injection: {
		label: 'Hidden instructions',
		help: 'Refuses a result that tries to give the model orders.',
	},
}

/** `text_delta` as a person reads it: `Text delta`. */
function eventLabel(type: string): string {
	const words = type.replace(/_/g, ' ')
	return words.charAt(0).toUpperCase() + words.slice(1)
}

/** `ctrl+b` as `Ctrl+B`, `ctrl+space` as `Ctrl+Space`. */
function keyLabel(key: string): string {
	return key
		.split('+')
		.map((part) =>
			part.length === 1 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1),
		)
		.join('+')
}

const PERMISSION_EFFECTS: readonly SettingOption[] = [
	{ value: 'allow', label: 'Allow', help: 'Runs without asking.' },
	{ value: 'ask', label: 'Ask', help: 'Asks you each time.' },
	{ value: 'deny', label: 'Deny', help: 'Never runs.' },
]

const fileOnly: SettingControl = { kind: 'file-only' }

/**
 * When a key's saved value is read. Found from the code that reads it: the terminal app, the
 * schedule service daemon, the update check, telemetry, the plugin loader, the model choice and the list of
 * permission modes a host offers read once at launch. The host re-reads the user and project files
 * whenever it starts a conversation (`ensureSession` in `commands/acp.ts`), and builds the session
 * options, the permission rules, the browser rules and the per-turn options from that fresh read,
 * so those keys reach the next conversation and never one that is already open. Every key not
 * traced to one of those readers defaults to `next-start`, the later and therefore safe claim.
 *
 * Two keys are read sooner than their prefix. `computerUse.timings` is read by the tool when it runs.
 * `computerUse.enabled` is read at the top of every turn
 * (`tui/computer-use-live.ts`), so it applies from the next message. `computerUse.deniedApps` stays
 * with the conversation, which builds the tool.
 */
export function appliesWhenFor(path: string): AppliesWhen {
	if (path === 'computerUse.enabled' || path === 'computerUse.timings') return 'next-turn'
	const startOnly = [
		'tui.',
		'updates.',
		'telemetry.',
		'schedule.',
		'plugins.',
		'composerTriggers.',
		'workflow.keywordTrigger',
		'learningGenerator.',
		// The modes a host offers and Auto's availability are read once when the host starts.
		'permissions.autoMode',
		'permissions.disableAutoMode',
		'permissions.disableBypassMode',
		'permissions.allowBypassMode',
	]
	if (startOnly.some((prefix) => path.startsWith(prefix))) return 'next-start'
	const conversationPrefixes = [
		'limits.',
		'workflow.',
		'handBack.',
		'worktrees.',
		'sandbox.',
		'compaction.',
		'memory.',
		'skills.',
		'web.',
		'browser.',
		'computerUse.',
		'permissions.',
		'codeAnalysis.',
		'semanticSearch.',
		'imageGeneration.',
	]
	const conversationKeys = new Set([
		'hypermode',
		'closingSummary',
		'agentSettings',
		'outputStyle',
		'attribution',
		'instructionExcludes',
		'includeGitInstructions',
		'language',
		'timeZone',
		'timeFormat',
		'effort',
		'respectGitignore',
		'refusalFallback',
		'smallModel',
		'decision',
		'learningObservations',
		'toolResultScreens',
		'additionalDirectories',
		'permissions',
		'permissionChecks',
		'mcpServers',
		'hooks',
		'disableHooks',
		'disableMcpSkills',
		'disableSkillShellExecution',
	])
	return conversationKeys.has(path) ||
		conversationPrefixes.some((prefix) => path.startsWith(prefix))
		? 'next-conversation'
		: 'next-start'
}

function d(
	path: string,
	section: SettingSection,
	label: string,
	description: string,
	control: SettingControl,
	more: Omit<
		SettingDescriptor,
		'path' | 'section' | 'label' | 'description' | 'control' | 'appliesWhen'
	> & { appliesWhen?: AppliesWhen } = {},
): SettingDescriptor {
	const { appliesWhen, ...rest } = more
	return {
		path,
		section,
		label,
		description,
		control,
		appliesWhen: appliesWhen ?? appliesWhenFor(path),
		...rest,
	}
}

const DECLARED: readonly SettingDescriptor[] = [
	// Models
	d(
		'customEndpoints',
		'models',
		'Custom model endpoints',
		'Name a model server and its models. In Desktop, use Add endpoint to manage connections.',
		fileOnly,
		{ group: 'choosing-models' },
	),
	d(
		'model',
		'models',
		'Choose model automatically',
		"Let Namzu pick a model for each task. Needs a default model under 'Models for automatic choice'. The start of each task is sent to the model that chooses.",
		pick([
			'auto',
			'Automatic',
			'Namzu picks the model for each task. Needs a default model under Models for automatic choice.',
		]),
		{
			group: 'choosing-models',
			keywords: ['Choose the model automatically', 'model', 'auto', 'automatic'],
			confirm:
				'Namzu will send the start of each task to a model that chooses which model answers.',
		},
	),
	d(
		'routing',
		'models',
		'Models for automatic choice',
		'Set the default model, which models are fast and which are large, and how Namzu chooses between them. Task text is sent to the model that chooses.',
		{
			kind: 'routing',
			example:
				'{"default":{"provider":"anthropic","model":"claude-sonnet-4-5"},"tiers":{"fast":{"provider":"anthropic","model":"claude-haiku-4-5"}},"strategy":"yesno","timeoutMs":1500}',
		},
		{
			group: 'choosing-models',
			keywords: ['Automatic routing', 'routing', 'default model', 'fast model', 'large model'],
			defaultText:
				'off: Automatic choice needs a default model, and a fast and a large model, saved here first',
			confirm: 'The start of each task is sent to a model that decides which model answers.',
		},
	),
	d(
		'smallModel',
		'models',
		'Model for quick tasks',
		'The model for quick side jobs such as naming conversations. Use provider/model, or just the model. Text from your conversations is sent to it.',
		{ kind: 'model', placeholder: 'provider/model' },
		{
			group: 'choosing-models',
			keywords: ['Small model', 'titles', 'side requests'],
			defaultText: 'the cheapest model with a known price',
			confirm: 'Text from your conversations is sent to this model for side jobs.',
		},
	),
	d(
		'refusalFallback',
		'models',
		'When a model refuses',
		'Try another model when the first one declines to answer, or show the refusal and stop.',
		pick(
			['auto', 'Try another model', 'If a model declines, the request goes to a different one.'],
			['off', 'Show the refusal', 'The refusal is shown and nothing else is tried.'],
		),
		{
			group: 'choosing-models',
			keywords: ['refusal', 'declines', 'fallback'],
			default: 'auto',
			confirm: 'The request will be sent to a different model after a refusal.',
			confirmValue: 'auto',
		},
	),
	d(
		'effort',
		'models',
		'Default reasoning effort',
		'How much a model thinks before it answers in new conversations. A level the model does not offer is ignored. Higher levels use more of your limit.',
		pick(
			['none', 'None', 'No extra thinking.'],
			['minimal', 'Minimal', 'The least thinking a model offers.'],
			['low', 'Low', 'Quick answers with light thinking.'],
			['medium', 'Medium', 'Balanced thinking.'],
			['high', 'High', 'Careful thinking.'],
			['xhigh', 'Extra high', 'Very careful thinking.'],
			['max', 'Max', 'Maximum thinking.'],
			['ultra', 'Ultra', 'The highest level, where a model has one.'],
		),
		{
			group: 'choosing-models',
			keywords: ['effort', 'thinking', 'reasoning', 'reasoning effort', 'effort level'],
			defaultText: "the model's own default",
		},
	),
	d(
		'fast',
		'models',
		'Fast mode',
		'Start the terminal app with faster replies on models that offer it. Billed at a multiple of the standard rate.',
		on,
		{
			group: 'choosing-models',
			keywords: ['fast', 'speed', 'faster replies', 'priority'],
			default: false,
			confirm:
				'Replies on models that offer fast mode will cost more or use more of your plan allowance.',
			confirmWhen: 'on',
		},
	),
	d(
		'modelCatalogueRefresh',
		'models',
		'Check for new models',
		'Look for new models and prices when Namzu starts.',
		on,
		{
			group: 'choosing-models',
			keywords: ['Refresh the model list', 'catalogue', 'prices', 'model list'],
			default: true,
		},
	),
	d(
		'shareDesktopSignIn',
		'models',
		'Use the Desktop sign-in',
		'In WSL, use a Claude or Codex sign-in made in Namzu Desktop on Windows when this terminal has none of its own. Turn it off to keep the terminal to its own sign-ins.',
		on,
		{
			group: 'choosing-models',
			keywords: ['Windows', 'WSL', 'Desktop', 'subscription', 'sign in', 'share sign-in'],
			default: true,
		},
	),
	d(
		'decision',
		'models',
		'Set up a decision model',
		"Off until you connect a second model that makes small decisions (notifications, skills, picks) more accurate. Add a decision section to your config file (see the decision points page in the docs); the file names the variable that holds the key, never the key. /model also offers to set it up unless you chose Don't ask again. Text from your conversations is sent to it, so nothing is sent until you connect one.",
		fileOnly,
		{
			group: 'choosing-models',
			keywords: ['Decision model', 'second model', 'decision points', 'set up', 'connect'],
			defaultText: 'off: no decision model is connected',
		},
	),
	d(
		'permissions.autoMode',
		'models',
		'Auto mode model and rules',
		'Which model approves actions in auto mode, and the rules it follows. A list you leave alone keeps the built-in rules.',
		{
			kind: 'auto-mode',
			lists: [
				{
					value: 'allow',
					label: 'Always allowed',
					help: 'Ordinary work the auto mode model never blocks.',
				},
				{
					value: 'softDeny',
					label: 'Blocked unless you said so',
					help: 'Blocked unless your own messages name the action and its risky detail.',
				},
				{
					value: 'hardDeny',
					label: 'Always blocked',
					help: 'Blocked whatever you said.',
				},
				{
					value: 'environment',
					label: 'Trusted here',
					help: 'Places and services the auto mode model treats as yours.',
				},
			],
			example:
				'{"model":"anthropic/claude-haiku-4-5","hardDeny":["$defaults","Deleting a production database"]}',
		},
		{
			group: 'choosing-models',
			keywords: ['Auto mode reviewer', 'auto mode', 'classifier', 'approve'],
			defaultText: "the conversation's own model, with the built-in rules",
			confirm: 'This decides which actions are approved without asking you.',
			confirmWhen: 'loosens',
		},
	),

	// Projects: what may run
	d(
		'permissions.defaultMode',
		'projects',
		'Default permission mode',
		'How the terminal app asks before it acts, until you choose otherwise in a conversation. Left unset, it starts in auto mode when a model can check actions, and asks first when none can.',
		pick(
			[
				'prompt',
				'Ask before risky actions',
				'Reads run freely; edits, commands and other changes ask first.',
			],
			[
				'accept-edits',
				'Accept edits',
				'Edits and writes run without asking; everything else still asks.',
			],
			['plan', 'Plan only', 'Namzu may look and plan, and is refused any change.'],
			[
				'bypass',
				'Never ask',
				'Every action runs without asking. Use it only where nothing can be harmed.',
			],
			[
				'auto',
				'A model decides',
				'A reviewing model approves or refuses each action that would otherwise ask you. The terminal’s default.',
			],
			[
				'strict',
				'Only what a rule allows',
				'An action runs only when a permission rule allows it; the rest is refused.',
			],
		),
		{
			group: 'permissions',
			keywords: [
				'default mode',
				'permissions',
				'ask before risky actions',
				'allow file edits',
				'auto-approve edits',
				'auto',
				'plan',
			],
			default: 'auto',
			defaultNote:
				'In the terminal app, when a model can check actions; otherwise Ask before risky actions.',
			confirm: 'Some modes let Namzu act without asking. Only choose one you are comfortable with.',
			confirmValues: ['accept-edits', 'bypass', 'auto'],
		},
	),
	// `permissions.disableBypassMode` has no row: it is file-only, for administrators and the managed
	// layer, and it removes bypass mode for good. This row reads off while any layer sets it.
	d(
		'permissions.allowBypassMode',
		'projects',
		'Allow bypass permissions mode',
		'Lets you choose the mode that skips every question. Administrators can turn it off for everyone.',
		on,
		{
			group: 'permissions',
			keywords: ['bypass', 'dangerously skip', 'skip every question', 'full access'],
			default: false,
			confirm:
				'In this mode Namzu runs every action without asking you first, including ones that change or delete files. Only turn it on if you accept that.',
			confirmWhen: 'on',
		},
	),
	d(
		'permissions.disableAutoMode',
		'projects',
		'Disable auto mode',
		'Remove the mode that lets a model approve actions.',
		on,
		{
			group: 'permissions',
			keywords: ['Forbid auto mode', 'auto mode'],
			default: false,
			confirm: 'Auto mode, where a model approves actions, will be available again.',
			confirmWhen: 'off',
		},
	),
	d(
		'permissions.outsideRoot',
		'projects',
		'Files outside the project',
		'Ask before reading or changing a file outside the project folder and your extra folders, or refuse without asking.',
		pick(
			[
				'ask',
				'Ask me',
				'A file outside the working folder is shown to you before Namzu reads or changes it.',
			],
			['refuse', 'Refuse', 'Namzu is refused a file outside the working folder and does not ask.'],
		),
		{
			group: 'permissions',
			default: 'ask',
			confirm: 'Namzu will be able to ask about files outside the working folder again.',
			confirmValue: 'ask',
			keywords: [
				'Paths outside the working folder',
				'outside root',
				'outside the working folder',
				'outside',
				'folder',
				'directory',
				'boundary',
				'refuse',
			],
		},
	),
	d(
		'permissions',
		'projects',
		'Permission rules',
		'Allow, ask or deny a tool, or a pattern of its input.',
		{
			kind: 'permission-rules',
			effects: PERMISSION_EFFECTS,
			example: '{"bash":{"git status *":"allow","*":"ask"},"read":"allow"}',
		},
		{
			group: 'permissions',
			defaultText: 'no rules: every tool asks, or not, as the permission mode says',
			confirm: 'Rules can let tools run without asking you.',
			confirmWhen: 'loosens',
			keywords: ['rules', 'allow', 'deny', 'ask', 'tool', 'pattern'],
		},
	),
	d(
		'permissionChecks',
		'projects',
		'Permission tests',
		'Actions that must come out as allow, ask or deny, checked when Namzu starts.',
		{
			kind: 'permission-checks',
			effects: PERMISSION_EFFECTS,
			commandTools: ['bash'],
			commandField: 'command',
			example: '[{"tool":"bash","input":{"command":"rm -rf /"},"expect":"deny"}]',
		},
		{
			group: 'permissions',
			keywords: ['Permission self-checks', 'permission checks', 'self checks'],
			defaultText: 'no checks',
			confirm: 'Removing a check means a rule that lets the wrong thing through goes unnoticed.',
			confirmWhen: 'loosens',
		},
	),
	d(
		'additionalDirectories',
		'projects',
		'Extra folders',
		'Folders besides the project that Namzu may read and change. Desktop marks a folder that does not exist.',
		{ kind: 'list', itemLabel: 'folder', placeholder: '/path/to/folder', picker: 'folder' },
		{
			group: 'folders',
			keywords: ['additional directories', 'directories', 'add dir'],
			default: [],
			confirm: 'Namzu will be able to reach this folder in every project.',
			confirmWhen: 'widens',
		},
	),
	d(
		'respectGitignore',
		'projects',
		'Respect .gitignore',
		'Keep files that .gitignore ignores out of file pickers and file search.',
		on,
		{
			group: 'folders',
			keywords: ['gitignore', 'ignored files', 'file picker', 'file search', 'mentions'],
			default: true,
			confirm: 'Ignored files, such as local keys and installed packages, will show in file lists.',
			confirmWhen: 'off',
		},
	),
	d(
		'network.enabled',
		'terminal',
		'Your Namzu network',
		'Find your other machines on the same network and message their sessions. Auto turns it on in the terminal on a private network and leaves it off elsewhere and for every unattended run.',
		pick(
			[
				'auto',
				'Automatic',
				'On in the terminal on a private network; off on a network Namzu cannot tell is private.',
			],
			['true', 'On', 'On in the terminal on any network.'],
			[
				'false',
				'Off',
				'No advertisement and no listener: nothing on this machine reaches the network.',
			],
		),
		{
			group: 'terminal-network',
			keywords: ['peers', 'other machines', 'pairing', 'devices', 'lan', 'network'],
			default: 'auto',
			confirm:
				'This machine will tell its network that Namzu is here, and accept requests from your machines.',
			confirmValues: ['true'],
		},
	),
	d(
		'network.acceptMail',
		'terminal',
		'Messages from your other machines',
		'What to do with a message another of your machines sends to a session here: deliver it, always ask you first, or refuse it.',
		pick(
			[
				'members',
				'Deliver',
				'Delivered unless its permission mode differs or this session is in bypass; those wait for you.',
			],
			['hold', 'Ask me first', 'Every message waits for you to allow or deny it once.'],
			[
				'off',
				'Refuse',
				'Messages from other machines are refused. The list of machines still works.',
			],
		),
		{
			group: 'terminal-network',
			keywords: ['peers', 'other machines', 'messages', 'inbox'],
			default: 'members',
		},
	),
	d(
		'network.autoAdmit',
		'terminal',
		'New machines on your network',
		'Whether a new machine of yours joins your Namzu network without asking you first. By default it does so on a network you marked as trusted; anywhere else you are asked once.',
		pick(
			[
				'trusted-networks',
				'On trusted networks',
				'A new machine on a network you trusted joins without asking. Elsewhere you allow it once.',
			],
			[
				'never',
				'Always ask me',
				'Every new machine waits for your Allow, even on a trusted network.',
			],
			[
				'always',
				'On any private network',
				'Any machine on the same private network can join without asking.',
			],
		),
		{
			group: 'terminal-network',
			keywords: ['peers', 'other machines', 'join', 'trust', 'trusted network', 'allow', 'pairing'],
			default: 'trusted-networks',
			confirm:
				'Anyone on the same network as this machine can then join your Namzu network, see your sessions and message them, without asking you.',
			confirmValues: ['always'],
		},
	),
	d(
		'network.sameComputer',
		'terminal',
		'Other Namzu on this computer',
		'Whether another Namzu of yours on this same computer (Desktop, the terminal, WSL, a scheduled service) joins your Namzu network without asking you. Turn it off to be asked for each one.',
		on,
		{
			group: 'terminal-network',
			keywords: [
				'peers',
				'same computer',
				'this computer',
				'join',
				'allow',
				'wsl',
				'desktop',
				'pairing',
			],
			default: true,
		},
	),
	d(
		'network.machineName',
		'terminal',
		'This machine’s name',
		'What your other machines call this one in the list of sessions. Leave it empty to use the computer’s host name.',
		{ kind: 'text', placeholder: 'Host name' },
		{
			group: 'terminal-network',
			keywords: ['peers', 'host name', 'other machines', 'rename'],
			defaultText: 'the computer’s host name',
		},
	),
	d(
		'attribution',
		'projects',
		'Commit and pull request text',
		'Text Namzu ends the commit messages and pull request descriptions it writes with. Leave it empty to add nothing.',
		{ kind: 'text', placeholder: 'Nothing added', multiline: true },
		{
			group: 'worktrees',
			keywords: [
				'attribution',
				'co-author',
				'trailer',
				'signature',
				'commit message',
				'pull request',
			],
		},
	),
	d(
		'worktrees.branchPrefix',
		'projects',
		'Branch prefix',
		'Added to the start of every branch name Namzu makes for a new worktree.',
		{ kind: 'text', placeholder: 'namzu' },
		{
			group: 'worktrees',
			keywords: ['branch name', 'prefix', 'worktree branch'],
			default: 'namzu',
		},
	),
	d(
		'worktrees.location',
		'projects',
		'Worktree location',
		'Where Namzu stores Git worktrees for isolated coding conversations on this computer.',
		{ kind: 'text', placeholder: 'In the Namzu home', picker: 'folder' },
		{
			group: 'worktrees',
			keywords: [
				'worktrees folder',
				'where worktrees go',
				'worktree directory',
				'inside the project',
			],
			defaultText: "in the Namzu home, in this project's worktrees folder",
		},
	),
	d(
		'worktrees.sparseFolders',
		'projects',
		'Worktree folders',
		'When set, a new worktree holds only these folders, such as src/app, and the files at the top of the project.',
		{ kind: 'list', itemLabel: 'folder', placeholder: 'src/app' },
		{
			group: 'worktrees',
			keywords: ['sparse checkout', 'sparse folders', 'worktree sparse', 'only these folders'],
			default: [],
		},
	),
	d(
		'worktrees.baseRef',
		'projects',
		'Worktree starting point',
		'What a new worktree branches from.',
		pick(
			[
				'head',
				'This checkout',
				'The committed HEAD of the checkout you run it in, so unpushed commits are there.',
			],
			[
				'default',
				'Remote default branch',
				"The remote's default branch, fetched first, for a clean start. Falls back to the last fetched copy, then to this checkout.",
			],
		),
		{
			group: 'worktrees',
			keywords: ['base ref', 'branch from', 'origin main', 'fresh worktree', 'worktree start'],
			default: 'head',
		},
	),
	d(
		'worktrees.symlinkDirectories',
		'projects',
		'Linked folders',
		'Folders of the main checkout, such as node_modules, that a new worktree links to instead of copying.',
		{ kind: 'list', itemLabel: 'folder', placeholder: 'node_modules' },
		{
			group: 'worktrees',
			keywords: ['symlink', 'node_modules', 'share folders', 'link directories', 'worktree link'],
			default: [],
		},
	),
	d(
		'statusMarks',
		'appearance',
		'Label conversations by status',
		'Shows in the sidebar when a conversation needs you, is working or has a new reply.',
		on,
		{
			appliesWhen: 'now',
			group: 'conversations',
			keywords: ['status', 'label sessions', 'sidebar marks', 'blocked', 'unread', 'badge'],
			default: true,
		},
	),
	d(
		'archiveInactive',
		'projects',
		'Archive inactive conversations',
		'Moves a conversation to the archive after it has had no activity for this long.',
		pick(
			['never', 'Never', 'Conversations stay where they are.'],
			['1d', 'After 1 day', 'Archived once idle for a day.'],
			['7d', 'After 7 days', 'Archived once idle for a week.'],
			['30d', 'After 30 days', 'Archived once idle for thirty days.'],
		),
		{
			appliesWhen: 'now',
			group: 'conversations',
			keywords: ['archive inactive sessions', 'archive', 'idle', 'auto archive'],
			default: 'never',
		},
	),
	d(
		'cleanupPeriodDays',
		'projects',
		'Keep conversations for',
		'Conversations that have not changed for this many days are removed from this computer when the terminal app starts. To keep everything, set a large number such as 3650.',
		num(1, undefined, 'days'),
		{
			appliesWhen: 'next-start',
			group: 'conversations',
			keywords: [
				'cleanup period',
				'retention',
				'delete old conversations',
				'remove old sessions',
				'transcripts',
				'history',
			],
			default: 30,
			confirm:
				'Conversations older than this are removed from this computer and cannot be restored.',
		},
	),
	d(
		'promptHistory',
		'projects',
		'Remember sent prompts',
		'In the terminal app, Up and Ctrl+R in a new conversation bring back the prompts you sent earlier in the same project. Pasted text is not copied.',
		on,
		{
			appliesWhen: 'next-start',
			group: 'conversations',
			keywords: ['prompt history', 'input history', 'up arrow', 'recall', 'history.jsonl'],
			default: true,
		},
	),
	d(
		'sandbox.enabled',
		'projects',
		'Run in a sandbox',
		'Keep what Namzu runs inside an isolated space. Namzu turns it on by itself when isolation is required or the workspace is a throwaway copy.',
		on,
		{
			group: 'sandbox',
			keywords: ['sandbox', 'isolation'],
			default: false,
			defaultWhen: [
				{ path: 'sandbox.requireIsolation', is: 'non-empty', value: true },
				{ path: 'sandbox.workspace', is: 'ephemeral', value: true },
			],
			defaultNote: 'On when isolation is required or the workspace is a throwaway copy.',
			confirm: 'Without a sandbox, commands run directly on this computer.',
			confirmWhen: 'off',
		},
	),
	d(
		'sandbox.allowEscape',
		'projects',
		'Let Namzu ask to leave the sandbox',
		'Namzu may ask to run one command outside the sandbox.',
		on,
		{
			group: 'sandbox',
			keywords: ['Allow leaving the sandbox', 'allow escape', 'escape'],
			default: true,
			confirm: 'Namzu will be able to ask to run commands outside the sandbox.',
			confirmWhen: 'on',
		},
	),
	d(
		'sandbox.allowUnattendedEscape',
		'projects',
		'Leave the sandbox without asking when unattended',
		'Let work nobody is watching, such as a scheduled or headless run, leave the sandbox without a prompt. Work you are watching is not affected.',
		on,
		{
			group: 'sandbox',
			keywords: ['Allow leaving it without asking', 'unattended escape'],
			default: false,
			confirm: 'Unattended work could run commands outside the sandbox with nobody to stop it.',
			confirmWhen: 'on',
		},
	),
	d(
		'sandbox.requireIsolation',
		'projects',
		'Stop if isolation is missing',
		'If the sandbox cannot isolate every one of these, the run stops instead of going on without it.',
		checks(['filesystem', 'Files'], ['network', 'Network'], ['process', 'Processes']),
		{
			group: 'sandbox',
			keywords: ['Required isolation', 'require isolation', 'files', 'network', 'processes'],
			default: [],
		},
	),
	d(
		'sandbox.workspace',
		'projects',
		'Sandbox workspace',
		'Work in the project folder, or in a throwaway copy.',
		pick(
			['working-directory', 'The project folder', 'Commands work on your real files.'],
			[
				'ephemeral',
				'A throwaway copy',
				'Commands work in an empty temporary folder that is deleted afterwards.',
			],
		),
		{ group: 'sandbox', keywords: ['workspace', 'throwaway copy'], default: 'working-directory' },
	),
	d(
		'sandbox.teardownTimeoutMs',
		'projects',
		'Sandbox cleanup time limit',
		'How long to wait for a sandbox to be cleaned up after a reply. When time runs out, cleanup is told to stop and the reply ends without waiting. 0 waits as long as it takes.',
		num(0, undefined, 'ms'),
		{ group: 'sandbox', keywords: ['teardown timeout'], default: 30000 },
	),

	// Updates
	d(
		'updates.channel',
		'updates',
		'Release channel',
		'Which releases the command line updates to: Newest gets new versions first, Stable waits longer. The Desktop app has its own releases.',
		pick(
			['latest', 'Newest', 'New versions arrive as soon as they are released.'],
			['stable', 'Stable', 'New versions arrive later, after they have had more use.'],
		),
		{
			keywords: ['updates channel', 'channel', 'latest', 'stable'],
			default: 'latest',
			group: 'command-line',
		},
	),
	d(
		'updates.auto',
		'updates',
		'Install command line updates automatically',
		'The command line updates itself in the background. The Desktop app updates on its own. Off in automated runs such as CI.',
		on,
		{
			default: true,
			defaultNote: 'Off in automated runs such as CI.',
			confirm: 'Namzu will install new versions of its command line on its own.',
			confirmWhen: 'on',
			group: 'command-line',
			keywords: [
				'auto update',
				'updates auto',
				'automatic',
				'automatic updates',
				'background',
				'upgrade',
			],
		},
	),
	d(
		'updates.check',
		'updates',
		'Check for command line updates',
		'Look for a new version of the command line when it starts.',
		on,
		{
			default: true,
			group: 'command-line',
			keywords: [
				'Look for new versions',
				'updates check',
				'automatic',
				'check for updates',
				'upgrade',
			],
		},
	),

	// Agent
	d(
		'closingSummary',
		'agent',
		'Summary and next steps',
		'End finished work with a short note of what changed, what was checked and what is left.',
		on,
		{
			group: 'while-working',
			keywords: ['closing note', 'summary', 'next steps', 'what is left', 'wrap up'],
			default: true,
		},
	),
	d(
		'outputStyle',
		'agent',
		'Output style',
		'Say how replies should read, in your own words. Namzu follows it in new conversations, and it never overrides its working rules.',
		{
			kind: 'text',
			placeholder: 'For example: short, plain sentences with no lists',
			multiline: true,
		},
		{
			group: 'while-working',
			keywords: ['style', 'tone', 'reply style', 'verbosity', 'concise', 'formatting'],
		},
	),
	d(
		'language',
		'agent',
		'Language',
		'The language Namzu answers you in, for example Turkish. Leave it empty to follow the language you write in.',
		{ kind: 'text', placeholder: 'For example: Turkish' },
		{
			group: 'while-working',
			keywords: ['response language', 'reply language', 'locale'],
		},
	),
	d(
		'includeGitInstructions',
		'agent',
		'Git status in context',
		'Tell Namzu which branch you are on and what changed in the repository. Turn it off and it looks when it needs to.',
		on,
		{
			group: 'while-working',
			keywords: ['git instructions', 'branch', 'git status', 'repository facts'],
			default: true,
		},
	),
	d(
		'instructionExcludes',
		'projects',
		'Skip instruction files',
		'Instruction files Namzu leaves out, as full paths or patterns such as **/team/AGENTS.md. Your own file in the Namzu home is never skipped.',
		{ kind: 'list', itemLabel: 'path or pattern', placeholder: '**/legacy/AGENTS.md' },
		{
			group: 'folders',
			keywords: ['exclude', 'ignore instructions', 'skip AGENTS.md'],
			default: [],
		},
	),
	d(
		'timeZone',
		'agent',
		'Time zone',
		'The time zone for times Namzu shows and tells the model, for example Europe/Istanbul. Leave it empty to use this computer.',
		{ kind: 'text', placeholder: 'Europe/Istanbul' },
		{ group: 'while-working', keywords: ['timezone', 'iana', 'utc'] },
	),
	d(
		'timeFormat',
		'agent',
		'Time format',
		'How times are written.',
		pick(
			['auto', 'Automatic', "Follow this computer's habit."],
			['12-hour', '12-hour clock', 'Times such as 3:45 PM.'],
			['24-hour', '24-hour clock', 'Times such as 15:45.'],
		),
		{
			group: 'while-working',
			keywords: ['clock', '12 hour', '24 hour', 'am pm'],
			defaultText: 'automatic',
		},
	),
	d(
		'promptSuggestions',
		'agent',
		'Prompt suggestions',
		'Suggest a next message after Namzu replies, in the terminal app; Tab uses it. Adds one small request to your usage per reply.',
		on,
		{
			group: 'while-working',
			keywords: ['suggestion', 'next prompt', 'next message', 'autocomplete', 'ghost text'],
			default: true,
		},
	),
	d(
		'limits.maxResponseTokens',
		'agent',
		'Longest answer',
		'The most a model may write in one answer, in tokens.',
		num(1, undefined, 'tokens'),
		{ group: 'limits', keywords: [], default: 8192 },
	),
	d(
		'limits.maxReasoningTokens',
		'agent',
		'Thinking budget',
		'The most a model may think before answering, in tokens. 0 removes the cap.',
		num(0, undefined, 'tokens'),
		{
			group: 'limits',
			keywords: ['reasoning tokens'],
			defaultText: '24000 at medium effort and above',
		},
	),
	d(
		'limits.doneGate',
		'agent',
		'Check before finishing',
		'When a turn changed files, Namzu is asked once to check its work before it ends. Terminal app only.',
		on,
		{
			group: 'while-working',
			keywords: ['done gate', 'self check', 'check its own work'],
			default: false,
		},
	),
	d(
		'limits.maxHookRefusals',
		'agent',
		'Most hook refusals in a row',
		'How many times in a row a hook may refuse to let a reply end before Namzu ends it anyway. 0 means no limit.',
		num(0),
		{ group: 'limits', keywords: ['Hook refusals before a turn ends', 'stop hook'], default: 8 },
	),
	d(
		'limits.maxIterations',
		'agent',
		'Most steps per reply',
		'The most steps one reply may take before it stops. A step is one round of the model answering or running tools. 0 means no limit.',
		num(0),
		{
			group: 'limits',
			keywords: ['Most steps per turn', 'iterations', 'max iterations', 'turn'],
			defaultText: 'no limit',
			confirm: 'With no limit, a turn can keep taking steps until it ends on its own.',
			confirmWhen: 'zero',
		},
	),
	d(
		'limits.tokenBudget',
		'agent',
		'Most tokens per task',
		'The most tokens one task may use. 0 means no limit.',
		num(0, undefined, 'tokens'),
		{
			group: 'limits',
			keywords: ['token budget'],
			defaultText: 'no limit',
			confirm: 'With no limit, a task can use as many tokens as it needs.',
			confirmWhen: 'zero',
		},
	),
	d(
		'limits.timeoutMs',
		'agent',
		'Longest reply time',
		'How long one reply may run before it is stopped. Type minutes and seconds, for example 5m or 90s. 0 means no limit.',
		num(0, 2147483647, 'ms'),
		{ group: 'limits', keywords: ['Longest turn time', 'timeout'], defaultText: 'no limit' },
	),
	d(
		'limits.costLimitUsd',
		'agent',
		'Spending limit per task',
		'The most one task may spend, in US dollars. 0 means no limit.',
		num(0, undefined, 'USD'),
		{
			group: 'limits',
			keywords: ['Most spend per task', 'cost limit', 'budget', 'usd'],
			defaultText: 'no limit',
			confirm: 'With no limit, a task can spend as much as it takes.',
			confirmWhen: 'zero',
		},
	),
	d(
		'limits.waitForProviderMs',
		'agent',
		'Wait for a busy provider',
		'How long a one-shot command-line run or a scheduled run keeps waiting while a provider is busy or limiting requests, before it stops. Type minutes and seconds, for example 10m.',
		num(1, undefined, 'ms'),
		{
			group: 'limits',
			keywords: ['rate limit', 'busy', '429', 'overloaded'],
			defaultText: 'a one-shot run does not wait; a scheduled run waits 10 minutes',
		},
	),
	d(
		'workflow.enabled',
		'agent',
		'Dynamic workflows',
		'In the terminal app and one-shot runs, let Namzu run several helper agents at once on complex tasks. Uses your limit faster.',
		on,
		{
			group: 'helpers-workflows',
			keywords: ['workflow', 'workflows', 'workflow tool', 'helper agents', 'multi-agent'],
			default: true,
		},
	),
	d(
		'workflow.keywordTrigger',
		'agent',
		'Keyword trigger',
		'Typing hypermode or workflow in a message turns workflows on for that message only.',
		on,
		{
			group: 'helpers-workflows',
			keywords: ['hypermode', 'keyword', 'trigger word', 'workflow word'],
			default: true,
		},
	),
	d(
		'workflow.sizeGuideline',
		'agent',
		'Dynamic workflow size',
		'How large a workflow Namzu aims for.',
		pick(
			['unrestricted', 'No advice', 'Namzu is not told how large a workflow to aim for.'],
			['small', 'Small', 'Namzu is advised to keep a workflow under 5 helpers.'],
			['medium', 'Medium', 'Namzu is advised to keep a workflow under 10 helpers.'],
			['large', 'Large', 'Namzu is advised to keep a workflow under 50 helpers.'],
		),
		{
			group: 'helpers-workflows',
			keywords: ['Workflow size', 'Preferred workflow size', 'size guideline'],
			default: 'medium',
			shownWhen: WORKFLOWS_ON,
		},
	),
	d(
		'workflow.sizeWarningTokens',
		'agent',
		'Large workflow warning',
		'How many tokens a running workflow may spend before Namzu warns that it is large.',
		num(1, undefined, 'tokens'),
		{
			group: 'helpers-workflows',
			keywords: ['token warning', 'workflow cost', 'large workflow'],
			defaultText: '1,500,000',
			shownWhen: WORKFLOWS_ON,
		},
	),
	d(
		'workflow.maxConcurrency',
		'agent',
		'Helpers working at once',
		'How many helper agents may run side by side.',
		num(1, 16),
		{
			group: 'helpers-workflows',
			keywords: ['concurrency', 'parallel agents'],
			defaultText: 'processors minus 2, at most 16',
			shownWhen: WORKFLOWS_ON,
		},
	),
	d(
		'workflow.maxAgents',
		'agent',
		'Most helpers per workflow',
		'The most helper agents one workflow may start.',
		num(1, 1000),
		{
			group: 'helpers-workflows',
			keywords: ['max agents'],
			default: 1000,
			shownWhen: WORKFLOWS_ON,
		},
	),
	d(
		'hypermode',
		'agent',
		'Start in hypermode',
		'Start every new conversation in hypermode: Namzu plans around workflows and runs helper agents in parallel. It is off until you turn it on and uses your limit faster. Typing the word hypermode still turns it on for one message, and /hypermode off ends it for one conversation.',
		on,
		{
			group: 'helpers-workflows',
			keywords: ['hypermode', 'standing mode', 'parallel agents', 'start in hypermode'],
			default: false,
			requires: {
				...WORKFLOWS_ON,
				note: 'Dynamic workflows are off, so hypermode cannot start.',
			},
			confirm:
				'Every new conversation will start in hypermode and use your limit faster. You can end it for one conversation with /hypermode off.',
			confirmWhen: 'on',
		},
	),
	d(
		'teams.enabled',
		'agent',
		'Teammates',
		'Let Namzu start named helpers that keep their own conversation, message each other and share a task list while you talk to the main one. Each one uses your limit. Off by default; the --teams flag or NAMZU_TEAMS=1 turns it on for one run. Not used in one-shot runs.',
		on,
		{
			group: 'helpers-workflows',
			keywords: ['teams', 'team', 'teammates', 'helpers', 'multi-agent', 'agent team'],
			default: false,
			confirm: 'Namzu may start several helpers at once, and each of them spends your limit.',
			confirmWhen: 'on',
		},
	),
	d(
		'teams.maxTeammates',
		'agent',
		'Most teammates at once',
		'How many teammates one conversation may have alive at the same time.',
		num(1, 16),
		{
			group: 'helpers-workflows',
			keywords: ['teams', 'teammates', 'limit', 'how many helpers'],
			default: 5,
			shownWhen: { path: 'teams.enabled', is: 'true' },
		},
	),
	d(
		'teams.idleExitMinutes',
		'agent',
		'Teammate idle time',
		'How long a teammate with nothing to do waits before it ends. A message to it later brings it back with its conversation.',
		num(1, 1440, 'min'),
		{
			group: 'helpers-workflows',
			keywords: ['teams', 'teammates', 'idle', 'timeout'],
			default: 30,
			shownWhen: { path: 'teams.enabled', is: 'true' },
		},
	),
	d(
		'teams.shutdownGraceSeconds',
		'agent',
		'Teammate shutdown wait',
		'How long a teammate has to finish its current step and answer when the main conversation asks it to shut down, before it is stopped.',
		num(1, 600, 's'),
		{
			group: 'helpers-workflows',
			keywords: ['teams', 'teammates', 'shutdown', 'stop', 'grace'],
			default: 20,
			shownWhen: { path: 'teams.enabled', is: 'true' },
		},
	),
	d(
		'goal.confirmedBy',
		'agent',
		'When a goal counts as done',
		'What has to be true before a goal is treated as finished. The default may change to "After the record is checked" in a later major release.',
		pick(
			['model', 'When the model says so', 'A goal ends when the model says it is done.'],
			[
				'record',
				'After the record is checked',
				'Namzu reads the record of the work first; the goal ends as confirmed, stated and not checked, or not confirmed.',
			],
		),
		{
			group: 'helpers-workflows',
			keywords: ['What ends a goal', 'goal confirmed by', 'confirmedBy'],
			default: 'model',
			defaultNote: 'Intended to become record in a later major release.',
		},
	),
	d(
		'goal.maxRounds',
		'agent',
		'Most automatic turns per goal',
		'The most automatic turns one goal may take before it stops. This is a safety limit: a goal normally ends when it is done, gets stuck, or reaches a check-in if you turned them on. A stopped goal goes on with /goal resume.',
		num(1, undefined, 'turns'),
		{
			group: 'helpers-workflows',
			keywords: ['goal rounds', 'goal limit', 'round limit', 'maxRounds', 'automatic replies'],
			default: 1000,
		},
	),
	d(
		'goal.checkInEvery',
		'agent',
		'Check in during a goal every',
		'A goal pauses after this many automatic turns and tells you what it has used so far. /goal resume carries on without starting the count again. 0, the default, turns check-ins off.',
		num(0, undefined, 'turns'),
		{
			group: 'helpers-workflows',
			keywords: ['goal check-in', 'pause goal', 'checkInEvery'],
			default: 0,
		},
	),
	d(
		'goal.tokenBudget',
		'agent',
		'Most tokens per goal',
		'The most tokens a goal may use. At the limit the goal gets one last turn to wrap up, then stops. Not set means no limit.',
		num(1, undefined, 'tokens'),
		{
			group: 'helpers-workflows',
			keywords: ['goal budget', 'goal tokens', 'tokenBudget'],
			defaultText: 'no limit',
		},
	),
	d(
		'goal.stallRounds',
		'agent',
		'Stop a goal that is stuck after',
		'A goal stops when this many automatic turns in a row change nothing and check nothing, or end on the same failure.',
		num(1, undefined, 'turns'),
		{
			group: 'helpers-workflows',
			keywords: ['goal stuck', 'no progress', 'repeated failure', 'stallRounds'],
			default: 3,
		},
	),
	d(
		'goal.judgeModel',
		'agent',
		'Model that checks a finished goal',
		"When the decision model is on, this model reads a goal's completion report and says whether the goal is really met. Use provider/model, or just the model. Not set: the model for quick tasks.",
		{ kind: 'model', placeholder: 'provider/model' },
		{
			group: 'helpers-workflows',
			keywords: ['goal judge', 'judgeModel', 'completion check'],
			defaultText: 'the model for quick tasks',
			confirm: 'The goal, its evidence and the last answer are sent to this model to check them.',
		},
	),
	d(
		'goal.gates',
		'agent',
		'Commands a goal must pass',
		'Commands Namzu itself runs when each round of a goal ends. The goal is complete only when every one passes on the files as they are, and a command that failed is not run again until a file changes. Each is a list of words (the program first, never one line for a shell), with an optional folder inside the project and time limit. Edit them in your config file. A list in a project’s own file is shown when you set a goal and runs only after you type /goal approve gates for that exact list. They are shown when a goal starts.',
		fileOnly,
		{
			group: 'helpers-workflows',
			keywords: ['goal gates', 'completion gates', 'goal checks', 'must pass', 'gates'],
			defaultText: 'none',
		},
	),
	d(
		'goal.gateMaxFailures',
		'agent',
		'Stop a goal whose gates keep failing after',
		'A goal stops, naming the commands that failed, when this many rounds in a row end with a failing gate.',
		num(1, undefined, 'rounds'),
		{
			group: 'helpers-workflows',
			keywords: ['goal gates', 'gate retries', 'gateMaxFailures'],
			default: 3,
		},
	),
	d(
		'handBack.enabled',
		'agent',
		'Let Namzu hand a task back',
		'Namzu may stop and hand the task back to you when it cannot be done as specified, instead of forcing a result. On by default; switch it off to keep the prompt and tool list shorter. Adds one tool and a short paragraph to the prompt.',
		on,
		{
			group: 'helpers-workflows',
			keywords: ['Let the model hand a task back', 'hand back', 'handback'],
			default: true,
		},
	),
	d(
		'toolResultScreens',
		'agent',
		'Screen tool results',
		'Check what a tool returns for repeated requests and for hidden instructions before the model reads it, and refuse a result that fails. Only a result framed as untrusted is checked for repeating the request. Clearing every box turns screening off.',
		{
			kind: 'screens',
			options: TOOL_RESULT_SCREEN_NAMES.map((value) => ({ value, ...SCREEN_WORDS[value] })),
			passthrough: {
				screen: 'correspondence',
				field: 'passthroughTools',
				label: 'Tools that may repeat the request',
				placeholder: 'tool name',
			},
		},
		{
			group: 'while-working',
			keywords: ['Screens on tool results', 'prompt injection', 'injection'],
			default: ['correspondence'],
			defaultNote: 'Only a result framed as untrusted is checked.',
			confirm: 'Removing a screen lets tool output reach the model unchecked.',
			confirmWhen: 'drops-default',
		},
	),
	d(
		'compaction.strategy',
		'agent',
		'How to shorten long conversations',
		"The method used to fit a long conversation in the model's window.",
		pick(
			[
				'structured',
				'Keep the newest',
				'Keeps the most recent messages and shortens once the window is nearly full.',
			],
			[
				'salience',
				'Keep what matters',
				'Scores every message and keeps the conversation near half the window.',
			],
		),
		{
			group: 'long-conversations',
			keywords: ['How long chats are shortened', 'compaction', 'compact', 'strategy'],
			default: 'salience',
		},
	),
	d(
		'compaction.softTargetHeadroom',
		'agent',
		'Room left after shortening',
		'How much further below half the window one round of shortening goes, as a fraction of the window. A larger value shortens less often; 0 shortens only to half the window.',
		num(0, 1, 'of the window'),
		{ group: 'long-conversations', keywords: ['soft target headroom', 'advanced'], default: 0.05 },
	),
	d(
		'compaction.autoCompact',
		'agent',
		'Shorten automatically',
		'Shorten the conversation when the context fills. Off, only /compact shortens it, and a prompt the provider refuses as too large is shortened once and retried.',
		on,
		{
			group: 'long-conversations',
			keywords: ['auto compact', 'autocompact', 'NAMZU_DISABLE_AUTO_COMPACT'],
			default: true,
		},
	),
	d(
		'compaction.autoCompactPercent',
		'agent',
		'Shorten at this share of the window',
		'Shorten the conversation when it reaches this percent of the model window. Absent, Namzu leaves room for the reply.',
		num(1, 100, '%'),
		{
			group: 'long-conversations',
			keywords: ['auto compact percent', 'NAMZU_AUTOCOMPACT_PCT'],
			defaultText: 'room for the reply',
		},
	),
	d(
		'compaction.autoCompactWindowTokens',
		'agent',
		'Shorten at this size',
		'Shorten the conversation when it reaches this many tokens. Type a number or a short form such as 200k or 1m. Sizes under 100k or over 1m are treated as those limits.',
		num(100000, 1000000, 'tokens'),
		{
			group: 'long-conversations',
			keywords: ['auto compact', 'NAMZU_AUTO_COMPACT_WINDOW'],
			defaultText: "the model's own window",
		},
	),
	d(
		'compaction.contextWindowTokens',
		'agent',
		'Model window size',
		'Override the window size Namzu assumes for the model.',
		num(1, undefined, 'tokens'),
		{
			group: 'long-conversations',
			keywords: ['Assumed model window', 'context window', 'context window tokens', 'advanced'],
			defaultText: 'the window Namzu knows for the model, or 128000 for one it does not know',
		},
	),
	d(
		'compaction.modelSummary',
		'agent',
		'Summarize with a model',
		'Use the quick-tasks model to write the summary when shortening. With no model set for quick tasks, or with this off, the summary is built from the conversation without a model.',
		on,
		{
			group: 'long-conversations',
			keywords: ['Summarise with a model', 'model summary'],
			default: true,
		},
	),
	d(
		'compaction.precompute',
		'agent',
		'Write the summary ahead of time',
		'When a conversation nears the point where it is shortened, start the summary in the background so shortening is instant. Uses the quick-tasks model and does nothing without one, or when automatic shortening is off.',
		on,
		{
			group: 'long-conversations',
			keywords: ['precompute', 'prepare summary', 'summary ahead'],
			default: true,
		},
	),
	d(
		'compaction.recallEvidence',
		'agent',
		'Recall dropped details',
		'Bring back details that shortening removed when they matter.',
		on,
		{ group: 'long-conversations', keywords: ['recall evidence', 'evidence'], default: true },
	),
	d(
		'compaction.resolveEvidenceQueries',
		'agent',
		'Ask a model what to recall',
		'Pays for an extra model call to find the details worth bringing back.',
		on,
		{
			group: 'long-conversations',
			keywords: ['resolve evidence queries', 'paid call'],
			default: true,
		},
	),
	d(
		'compaction.retainedToolPreviewChars',
		'agent',
		'Kept tool output length',
		'How much of a tool result that was too large is kept in the conversation, in characters. It applies to new results only. 0 keeps up to 40000.',
		num(0, undefined, 'characters'),
		{
			group: 'long-conversations',
			keywords: ['Kept tool output', 'tool preview', 'retained tool preview chars'],
			default: 4000,
		},
	),
	d(
		'compaction.deduplicateObservations',
		'agent',
		'Drop repeated results',
		'Keep one copy of the same tool result.',
		on,
		{
			group: 'long-conversations',
			keywords: ['deduplicate observations', 'duplicates'],
			default: true,
		},
	),
	d(
		'compaction.consolidate',
		'agent',
		'Merge notes when shortening',
		"Merge related notes into one when shortening. Turning it on turns off 'Tidy memory with a model'.",
		on,
		{ group: 'long-conversations', keywords: ['consolidate', 'merge notes'], default: false },
	),
	d(
		'compaction.idleCompaction',
		'agent',
		'Shorten while you are away',
		'Shorten a large conversation while you are away. On by default, and it does nothing while the cache lifetime below is 5 minutes. Switch it off to never shorten on your behalf.',
		on,
		{
			group: 'long-conversations',
			keywords: ['Shorten while idle', 'idle compaction'],
			default: true,
			requires: {
				path: 'compaction.promptCacheTtl',
				is: '1h',
				note: 'Needs the cache lifetime set to 1 hour; with 5 minutes it does nothing.',
			},
		},
	),
	d(
		'compaction.clearStaleResultsAfterIdle',
		'agent',
		'Trim old results after a break',
		"When you return after the provider's cache has expired, old, large tool results are replaced with a short note before the first request.",
		on,
		{
			group: 'long-conversations',
			keywords: ['Shed old results after a long break', 'stale results', 'clear stale results'],
			default: true,
		},
	),
	d(
		'compaction.idleCompactionMinTokens',
		'agent',
		'Smallest conversation to shorten while away',
		'The smallest conversation worth shortening while you are away. Anything under 100000 is raised to 100000.',
		num(1, undefined, 'tokens'),
		{
			group: 'long-conversations',
			keywords: ['Idle shortening starts at', 'idle compact min tokens'],
			default: 200000,
		},
	),
	d(
		'compaction.promptCacheTtl',
		'agent',
		'Cache lifetime',
		"How long the provider keeps a conversation's start ready. 1 hour keeps a conversation cheap to resume but costs more to write.",
		pick(
			['5m', '5 minutes', 'The provider keeps a conversation warm for 5 minutes. No extra cost.'],
			[
				'1h',
				'1 hour',
				'Warm for an hour, so coming back is cheaper, but writing the cache costs more.',
			],
		),
		{ group: 'long-conversations', keywords: ['prompt cache', 'ttl', 'cache ttl'], default: '5m' },
	),
	d(
		'memory.fromConversations',
		'agent',
		'Generate memory from conversations',
		'Let Namzu save what it learns in your conversations as memory. Off, nothing is saved from them; memory you save yourself still works.',
		on,
		{
			group: 'memory',
			keywords: ['Generate memory from chats', 'remember from chats', 'learn from conversations'],
			default: true,
		},
	),
	d(
		'memory.searchPastConversations',
		'agent',
		'Search and reference conversations',
		"Let the model search this project's earlier conversations for relevant details. Excerpts from past conversations are sent to the model.",
		on,
		{
			group: 'memory',
			keywords: ['Search and reference chats', 'past chats', 'past conversations', 'history'],
			default: true,
		},
	),
	d(
		'agentSettings',
		'agent',
		'Let Namzu change settings',
		'Let Namzu read your settings and, when you say yes on a card, change a few harmless ones, such as notifications. It never changes permissions, the sandbox, the browser, sites, tool servers, models or keys.',
		on,
		{
			group: 'memory',
			keywords: [
				'change settings',
				'agent settings',
				'settings tool',
				'let the model change settings',
			],
			default: true,
		},
	),
	d('memory.recall', 'agent', 'Use saved memory', 'Bring saved memory into a conversation.', on, {
		group: 'memory',
		keywords: ['Recall memory', 'memory recall'],
		default: true,
	}),
	d(
		'memory.identifierGrounding',
		'agent',
		'Check numbers against memory',
		'When memory is recalled, match identifiers that contain digits, such as ticket or commit numbers, against what was recorded. File and function names are not checked against your files. On by default; switch it off to skip the check and use fewer tokens.',
		on,
		{
			group: 'memory',
			keywords: ['identifier grounding', 'ids', 'ticket numbers', 'Check ids against memory'],
			default: true,
		},
	),
	d(
		'memory.select',
		'agent',
		'Let a model choose memories',
		'A model picks which memories to bring in. It uses the model for quick tasks and sees your message and memory titles; with none set, Namzu matches words instead.',
		pick(
			['on', 'On', 'A model picks which memories to bring in.'],
			['off', 'Off', 'Memories are chosen without a model.'],
		),
		{
			group: 'memory',
			keywords: ['Choose memory with a model', 'memory select'],
			default: 'on',
			confirm: 'Memory titles are sent to a model to choose from.',
			confirmValue: 'on',
		},
	),
	d(
		'memory.curation',
		'agent',
		'Tidy memory with a model',
		'A model merges and retires memories. It uses the model for quick tasks and sees the new claims and the titles of related memories; with none set, memories are saved as they are.',
		pick(
			['on', 'On', 'A model merges and retires memories.'],
			['off', 'Off', 'Memories are left as they are.'],
		),
		{
			group: 'memory',
			keywords: ['memory curation', 'curate'],
			default: 'on',
			confirm: 'Memory content is sent to a model to tidy it.',
			confirmValue: 'on',
		},
	),
	d(
		'memory.retireAfterDays',
		'agent',
		'Retire unused memory after',
		'Days before a memory recorded during a reply retires if it goes unused. Other memories stay. 0 keeps them forever.',
		num(0, undefined, 'days'),
		{ group: 'memory', keywords: ['retire after days', 'expire memory'], default: 21 },
	),
	d(
		'learningObservations',
		'agent',
		'Learn from your work',
		'Note what you do so Namzu can suggest habits and skills.',
		on,
		{
			group: 'learning-skills',
			keywords: ['learning observations', 'observations'],
			default: true,
		},
	),
	d(
		'learningGenerator.enabled',
		'agent',
		'Suggest habits and skills',
		'Let a model turn what Namzu noticed into suggestions. It uses tokens, up to the limits below.',
		on,
		{
			group: 'learning-skills',
			keywords: ['Write suggestions from what it learned', 'learning generator'],
			default: true,
		},
	),
	d(
		'learningGenerator.cycleTokens',
		'agent',
		'Learning limit per pass',
		'The most tokens one learning pass may use.',
		num(1000, 10000000, 'tokens'),
		{
			group: 'learning-skills',
			keywords: ['Tokens per learning cycle', 'cycle tokens'],
			default: 120000,
		},
	),
	d(
		'learningGenerator.dailyTokens',
		'agent',
		'Learning limit per day',
		'The most tokens learning may use in a day.',
		num(1000, 10000000, 'tokens'),
		{
			group: 'learning-skills',
			keywords: ['Tokens per day for learning', 'daily tokens'],
			default: 300000,
		},
	),
	d('skills.builtin', 'agent', 'Built-in skills', 'Offer the skills that ship with Namzu.', on, {
		group: 'learning-skills',
		keywords: ['builtin skills'],
		default: true,
	}),
	d(
		'skills.disabled',
		'agent',
		'Skills',
		'Your installed skills. Turn one off and Namzu will not use it. A turned-off name that is no longer installed stays listed, with Remove.',
		{ kind: 'list', itemLabel: 'skill name', placeholder: 'skill-name', source: 'skills' },
		{
			group: 'learning-skills',
			keywords: [
				'disabled skills',
				'turned-off skills',
				'installed skills',
				'New skill',
				'Save to my skills',
			],
			default: [],
		},
	),
	d(
		'skills.suggest',
		'agent',
		'Suggest saving a skill',
		'After a long task, offer to keep it as a skill. Terminal app only.',
		on,
		{ group: 'learning-skills', keywords: ['skill suggestions'], default: true },
	),
	d(
		'skills.suggestMinToolCalls',
		'agent',
		'Suggest after this many steps',
		'How many successful steps a task needs before a skill is suggested. Terminal app only.',
		num(1),
		{ group: 'learning-skills', keywords: ['suggest min tool calls', 'tool calls'], default: 6 },
	),
	d(
		'schedule.maxConcurrentRuns',
		'agent',
		'Scheduled tasks at once',
		'How many scheduled tasks may run side by side.',
		num(1, 16),
		{
			group: 'scheduled-tasks',
			keywords: ['Scheduled runs at once', 'max concurrent runs'],
			default: 2,
		},
	),
	d(
		'schedule.notifications',
		'agent',
		'Notify when a scheduled task finishes',
		'Tell you when a scheduled task finishes.',
		on,
		{
			group: 'scheduled-tasks',
			keywords: ['Notify when a scheduled run ends', 'schedule notifications'],
			default: true,
		},
	),

	// Tools
	d(
		'web.search',
		'tools',
		'Web search',
		'Let Namzu search the web: off, saved results only, or live results. Live results send what Namzu searches for out to the web.',
		pick(
			['off', 'Off', 'Namzu cannot search the web.'],
			[
				'cached',
				'Saved results only',
				'Searches are answered from saved results, not the live web.',
			],
			['live', 'Live', 'Searches go out to the web.'],
		),
		{
			group: 'web',
			keywords: ['search the web', 'cached', 'live'],
			default: 'live',
			confirm: 'Namzu will search the web and send queries out.',
			confirmValue: 'live',
		},
	),
	d(
		'web.backend',
		'tools',
		'Web search service',
		'Which service answers web searches.',
		pick(
			['auto', 'Automatic', 'Namzu picks the service that fits the model.'],
			['exa', 'Exa', 'Searches go through Exa, with Namzu reviewing what is searched.'],
			[
				'native',
				'The model provider',
				'The provider searches for the model, with no local review of what is searched.',
			],
		),
		{
			group: 'web',
			keywords: ['exa', 'backend'],
			default: 'auto',
			confirm: 'The native option has no local review of what is searched.',
			confirmValue: 'native',
		},
	),
	d('web.fetch', 'tools', 'Read web pages', 'Let Namzu read the web pages it is pointed to.', on, {
		group: 'web',
		keywords: ['Fetch web pages', 'web fetch'],
		default: true,
		confirm: 'Namzu will download pages from the internet.',
		confirmWhen: 'on',
	}),
	d(
		'browser.enabled',
		'tools',
		'Browser tools',
		'Let Namzu use a browser for web tasks, in the terminal app and in Desktop conversations that use this computer. Off removes the browser tools.',
		on,
		{ group: 'browser', keywords: ['Browser', 'enabled'], default: true },
	),
	d(
		'computerUse.enabled',
		'tools',
		'Enable computer use',
		'Lets Namzu see your screen and use the mouse and keyboard in apps on this computer. Off until you turn it on here, or say yes when Namzu asks you.',
		on,
		{
			group: 'computer-use',
			keywords: ['computer use', 'screen', 'mouse', 'keyboard', 'control apps'],
			default: false,
			confirm:
				'Namzu will be able to see your screen and use the mouse and keyboard in apps on this computer. It still asks before it uses an app.',
			confirmWhen: 'on',
		},
	),
	d(
		'computerUse.timings',
		'tools',
		'Computer use timings',
		'Show how long computer use spent on input, observation and waiting.',
		on,
		{ group: 'computer-use', default: true },
	),
	d(
		'computerUse.browserWindows',
		'tools',
		'Browser windows',
		'What Namzu does in a browser window you already have open.',
		pick(
			['look', 'Only look', 'Namzu sees the window but does not click or type in it.'],
			[
				'ask',
				'Ask me',
				'The first time in a conversation Namzu asks whether it may click and type in that browser. Your answer covers every window of that browser until the conversation ends; switching this to Only look takes it back.',
			],
			[
				'act',
				'Click and type',
				'Namzu clicks and types in browser windows like in other apps. It is told to ask before it sends, deletes, pays or changes admin settings, and it does not type into a password field.',
			],
		),
		{
			group: 'computer-use',
			keywords: ['browser windows', 'browser', 'click in browser', 'open browser', 'computer use'],
			default: 'ask',
			requires: {
				path: 'computerUse.enabled',
				is: 'true',
				note: 'Computer use is off, so this does nothing yet.',
			},
		},
	),
	d(
		'computerUse.deniedApps',
		'tools',
		'Denied apps',
		'Apps Namzu will never use.',
		{ kind: 'list', itemLabel: 'app', placeholder: 'App name' },
		{
			group: 'computer-use',
			keywords: ['denied apps', 'blocked apps', 'never use', 'computer use'],
			default: [],
			requires: {
				path: 'computerUse.enabled',
				is: 'true',
				note: 'Computer use is off, so this list does nothing yet.',
			},
		},
	),
	d(
		'browser.defaultProfile',
		'tools',
		'Browser profile',
		'The browser profile Namzu uses. Sign-ins live in it. Use lowercase letters and digits with single dashes between them, up to 64 characters.',
		{ kind: 'text', placeholder: 'default' },
		{
			group: 'browser',
			keywords: ['default profile'],
			default: 'default',
			confirm: 'That profile holds the sign-ins Namzu would use.',
		},
	),
	d(
		'browser.engine',
		'tools',
		'Browser Namzu uses',
		'Which browser Namzu drives: automatic, a browser on Windows, or one Namzu starts itself.',
		pick(
			['auto', 'Automatic', 'Follows this computer.'],
			['windows', 'Windows browser', 'From WSL, drive the browser on Windows.'],
			['local', 'A browser Namzu starts', 'Namzu launches its own browser.'],
		),
		{ group: 'browser', keywords: ['Browser engine', 'Preferred browser'], default: 'auto' },
	),
	d(
		'browser.headless',
		'tools',
		'Show the browser window',
		'Whether the browser Namzu drives has a window you can see.',
		pick(
			[
				'auto',
				'Let Namzu decide',
				'Shown when you are in a live session on a computer with a screen; hidden otherwise.',
			],
			[
				'never',
				'Show it',
				'The window is always shown. With no screen on this computer the browser cannot start.',
			],
			['always', 'Hide it', 'The browser runs without a window.'],
		),
		{ group: 'browser', keywords: ['headless', 'hide browser'], default: 'auto' },
	),
	d(
		'browser.sites',
		'tools',
		'Site permissions',
		'Choose for each site whether Namzu blocks it, only reads it, asks first, or may act on it. * is every other site.',
		{
			kind: 'sites',
			levels: [
				{ value: 'deny', label: 'Deny', help: 'Namzu does not open the site.' },
				{ value: 'read', label: 'Read', help: 'Namzu may look at the site, not click or type.' },
				{ value: 'ask', label: 'Ask', help: 'Namzu asks before it opens or changes the site.' },
				{ value: 'act', label: 'Act', help: 'Namzu may open the site and click and type on it.' },
			],
			defaultLevel: 'ask',
			example: '{"https://example.com":"read","*":"ask"}',
		},
		{
			group: 'browser',
			keywords: ['Browser sites', 'allowed sites', 'deny', 'read', 'ask', 'act'],
			defaultText: 'every site asks',
			confirm: 'Allowing act lets Namzu click and type on that site.',
			confirmWhen: 'loosens',
		},
	),
	d(
		'browser.keepOpen',
		'tools',
		'Keep the browser open',
		'Leave the browser running between tasks.',
		on,
		{ group: 'browser', keywords: ['keep open'], default: false },
	),
	d(
		'browser.signInWatch',
		'tools',
		'Continue after sign-in',
		'While a reply waits for you to sign in, look at the open browser window every few seconds and continue by yourself once the page no longer asks. It only looks: no clicks, no typing, no cookies. Not available without a window.',
		on,
		{
			group: 'browser',
			keywords: ['sign in', 'login', 'continue', 'watch', 'auto continue'],
			default: true,
		},
	),
	d(
		'browser.signInDetection',
		'tools',
		'Detect sign-in pages',
		'How Namzu notices a sign-in page. By page stops only for known sign-in sites, CAPTCHAs, bot blocks and HTTP sign-in prompts and lets other pages load, telling Namzu it cannot type a password; By web address stops on any login-style address.',
		pick(
			[
				'page',
				'By page',
				'Stops only on known sign-in sites; other pages load and Namzu is told it cannot type a password.',
			],
			[
				'address',
				'By web address',
				'Stops on any address that looks like a sign-in, such as /login.',
			],
		),
		{
			group: 'browser',
			keywords: ['Sign-in pages', 'login', 'signin detection'],
			default: 'page',
		},
	),
	d(
		'progressNudge.mode',
		'agent',
		'Quiet-stretch nudge',
		'After a long stretch of work with nothing said, ask the model for one sentence on what it is doing. Auto: on the terminal and in Desktop only; On: also `namzu exec`; Off: never.',
		pick(
			['auto', 'Auto', 'On in the terminal app and in Desktop, off in `namzu exec`.'],
			['on', 'On', 'Also in `namzu exec`.'],
			['off', 'Off', 'Never.'],
		),
		{ group: 'while-working', keywords: ['progress nudge', 'quiet stretch'], default: 'auto' },
	),
	d(
		'progressNudge.afterSeconds',
		'agent',
		'Quiet-stretch seconds',
		'Seconds of work since the person last saw text before the nudge. Time spent waiting on the person does not count.',
		num(1, undefined, 'seconds'),
		{ group: 'while-working', keywords: ['progress nudge'], default: 90 },
	),
	d(
		'progressNudge.afterCalls',
		'agent',
		'Quiet-stretch tool calls',
		'Tool calls in that stretch before the nudge.',
		num(1),
		{ group: 'while-working', keywords: ['progress nudge'], default: 6 },
	),
	d(
		'codeAnalysis.enabled',
		'tools',
		'Code analysis',
		'Let Namzu read the structure of your code (definitions and references), in the terminal app and in Desktop conversations. Off removes the code analysis tool.',
		on,
		{ group: 'code-plugins', keywords: ['lsp', 'definitions', 'references'], default: true },
	),
	d(
		'semanticSearch.mode',
		'tools',
		'Semantic code search',
		'Build an index for searching project code by meaning. Indexing sends code to the embedding provider configured in your user settings.',
		pick(
			['auto', 'Local only', 'Index when the configured provider runs on this computer.'],
			['on', 'On', 'Index with the configured embedding provider, including a remote one.'],
			['off', 'Off', 'Stop indexing and searching.'],
		),
		{
			group: 'code-plugins',
			default: 'auto',
			keywords: ['semantic', 'embeddings', 'index'],
			confirmValue: 'on',
			confirm:
				'A remote embedding provider will receive code from your projects when indexing is on.',
		},
	),
	d(
		'imageGeneration.enabled',
		'tools',
		'Image generation',
		'Create and edit images with your OpenAI plan. Works with any model while you are signed in with your OpenAI subscription on a paid plan; off removes the image tool.',
		on,
		{
			group: 'code-plugins',
			keywords: ['images', 'imagegen', 'picture', 'openai', 'chatgpt'],
			default: true,
		},
	),
	d(
		'mcpServers',
		'tools',
		'Tool servers',
		'Tool servers Namzu starts or reaches. Desktop adds, edits and removes the ones in your config file; variables and headers hold secrets, so edit them in the file. In the terminal use namzu mcp.',
		fileOnly,
		{ group: 'servers-hooks', keywords: ['Connected servers', 'mcp'] },
	),
	d(
		'env',
		'tools',
		'Environment variables',
		'Variables set for every command, hook and tool server a conversation starts, as name: value pairs. Edit them in the config file. A project file may not set names that change what runs or where credentials go (PATH, LD_*, GIT_*, NODE_OPTIONS, proxies, keys, NAMZU_*); only your own file can.',
		fileOnly,
		{ group: 'servers-hooks', keywords: ['env', 'environment', 'variables', 'export'] },
	),
	d(
		'hooks',
		'tools',
		'Hooks',
		'Commands that run on events such as before a tool runs. Edit them in the config file.',
		fileOnly,
		{ group: 'servers-hooks', keywords: [] },
	),
	d(
		'disableMcpSkills',
		'tools',
		'Turn off tool server skills',
		'Never use the skills a tool server offers, even for a server that is set to offer them. Each server is off until you set skills to true on it in your config file. Only your own file or an administrator can set this.',
		on,
		{
			group: 'servers-hooks',
			default: false,
			keywords: ['mcp skills', 'server skills', 'skills from servers', 'disable skills'],
		},
	),
	d(
		'disableHooks',
		'tools',
		'Turn off hooks',
		"Do not run hooks from your config, project and local files. Hooks from an administrator's file and plugins' JavaScript hooks still run.",
		on,
		{ group: 'servers-hooks', default: false, keywords: ['disable hooks', 'run hooks', 'hooks'] },
	),
	d(
		'disableSkillShellExecution',
		'tools',
		'Turn off commands inside skills',
		'Do not run the shell commands a skill or a custom command holds while it loads: each is replaced by a line saying shell commands are off. Once it is on in your file, a project file or your administrator’s file, no other file turns it back off.',
		on,
		{
			group: 'servers-hooks',
			default: false,
			keywords: ['skills', 'shell', 'commands', 'bang', 'inline', 'disable', 'custom commands'],
		},
	),
	d(
		'plugins.enabled',
		'tools',
		'Plugins',
		'Allow plugins to run code. A folder of plugins can also be loaded for one run with --plugin-dir on the command line; that is not saved here.',
		on,
		{
			group: 'code-plugins',
			keywords: [],
			default: true,
			confirm: 'Plugins run code on this computer.',
			confirmWhen: 'on',
		},
	),
	d(
		'plugins.autoDiscovery',
		'tools',
		'Find plugins automatically',
		'Look for plugins in the usual folders.',
		on,
		{ group: 'code-plugins', keywords: ['auto discovery'], default: true },
	),
	d(
		'plugins.hookTimeoutMs',
		'tools',
		'Plugin hook time limit',
		'How long a plugin hook may run before it is cut off. Type minutes and seconds, for example 10m.',
		num(1, 2147483647, 'ms'),
		{ group: 'code-plugins', keywords: ['hook timeout'], default: 600000 },
	),
	d(
		'plugins.allowedScopes',
		'tools',
		'Where plugins may come from',
		'This project, your own folder, or both.',
		checks(['project', 'This project'], ['user', 'Your own folder']),
		{
			group: 'code-plugins',
			keywords: ['allowed scopes', 'scope'],
			default: ['project', 'user'],
			confirm: 'Plugins from a project run code that came with that project.',
		},
	),

	// Telemetry
	d(
		'telemetry.sessionExport.destination',
		'telemetry',
		'Save conversations to a file',
		'Write each conversation to this file. Clearing it stops the saving and also forgets the two choices below.',
		{ kind: 'text', placeholder: '/path/to/file' },
		{
			group: 'saved-conversations',
			keywords: ['session export', 'destination', 'telemetry'],
			confirm: 'Your conversations will be copied to this file.',
		},
	),
	d(
		'telemetry.sessionExport.eventTypes',
		'telemetry',
		'What to save',
		'Only these kinds of events are written to the file. Without this setting every kind is written; an empty choice writes none.',
		{
			kind: 'checks',
			options: SESSION_EXPORT_EVENT_TYPES.map((value) => ({
				value,
				label: eventLabel(value),
			})),
			allLabel: 'All events',
			emptyNote: 'Nothing will be saved.',
		},
		{
			group: 'saved-conversations',
			keywords: ['event types', 'events'],
			default: SESSION_EXPORT_EVENT_TYPES,
		},
	),
	d(
		'telemetry.sessionExport.redactors',
		'telemetry',
		'Hide secrets when saving',
		'Removes keys and tokens from the saved conversations. Off saves everything as it is.',
		{ kind: 'toggle-list', on: ['secrets'], off: [] },
		{
			group: 'saved-conversations',
			keywords: ['redactors', 'redact', 'secrets'],
			default: ['secrets'],
			confirm: 'With nothing hidden, secrets in a conversation are saved as they are.',
			confirmWhen: 'off',
		},
	),
	d(
		'telemetry.otlp.endpoint',
		'telemetry',
		'Send traces to',
		'The address of a trace collector, such as https://collector.example.com:4318. Setting it turns trace export on; clearing it turns it off. Do not put a password in it; the address is shown here as written.',
		{ kind: 'text', placeholder: 'https://' },
		{
			group: 'traces',
			keywords: ['otlp', 'opentelemetry', 'endpoint', 'collector'],
			confirm: 'Traces of your work will be sent to this address.',
		},
	),
	d(
		'telemetry.otlp.headers',
		'telemetry',
		'Trace request headers',
		'Headers sent with traces. They hold a token, so add them under telemetry in the config file shown here; this window does not show or change them.',
		fileOnly,
		{ group: 'traces', keywords: ['Trace sign-in headers', 'otlp headers', 'token'] },
	),

	// Terminal app
	d(
		'tui.theme',
		'terminal',
		'Terminal app theme',
		"The colors of the terminal app. This window's own colors are under Appearance.",
		pick(
			['auto', 'Match the terminal', 'Dark or light, whichever the terminal uses.'],
			['dark', 'Dark', 'Colors for a dark background.'],
			['light', 'Light', 'Colors for a light background.'],
			[
				'dark-daltonized',
				'Dark, color-blind friendly',
				'Dark colors chosen to stay apart for color blindness.',
			],
			[
				'light-daltonized',
				'Light, color-blind friendly',
				'Light colors chosen to stay apart for color blindness.',
			],
			['dark-ansi', 'Dark, basic colours', 'Only the 16 colours every terminal has.'],
			['light-ansi', 'Light, basic colours', 'Only the 16 colours every terminal has.'],
		),
		{ group: 'terminal-look', keywords: ['Theme', 'colour blind', 'colorblind'], default: 'dark' },
	),
	d(
		'tui.reducedMotion',
		'terminal',
		'Reduce motion in the terminal app',
		'Less movement on screen in the terminal app.',
		on,
		{
			group: 'terminal-look',
			keywords: ['reduced motion', 'animation', 'Reduce motion'],
			default: false,
		},
	),
	d(
		'tui.showExpandedTodos',
		'terminal',
		'Expand task lists',
		'Open the task list expanded. Even then it shows four tasks and a count of the rest.',
		on,
		{ group: 'terminal-look', keywords: ['todos', 'show expanded todos'], default: false },
	),
	d(
		'tui.agentCalls',
		'terminal',
		'Show agent activity',
		"Show a waiting agent's last calls and one block for agents that finished. Off drops that detail; the agent rows still show.",
		on,
		{ group: 'terminal-look', keywords: ['Agent calls'], default: true },
	),
	d(
		'tui.fullscreen',
		'terminal',
		'Full screen',
		"Use the whole terminal window, with the mouse. Off keeps the terminal's own scrollback.",
		on,
		{ group: 'terminal-look', keywords: ['fullscreen'], default: true },
	),
	d(
		'tui.leftArrowOpensAgents',
		'terminal',
		'Left arrow opens agents',
		'While a reply is running, press ← twice on an empty message box to open the agents list.',
		on,
		{ group: 'terminal-look', keywords: ['left arrow', 'agents', 'arrow'], default: true },
	),
	d(
		'tui.wheelAccel',
		'terminal',
		'Accelerate wheel scrolling',
		'A fast run of wheel notches scrolls faster in full screen.',
		on,
		{
			group: 'terminal-mouse',
			keywords: ['Wheel speed-up', 'wheel accel', 'scroll speed'],
			default: true,
		},
	),
	d(
		'tui.wheelRows',
		'terminal',
		'Wheel scroll distance',
		'How many rows one wheel notch scrolls in full screen.',
		num(1, 20, 'rows'),
		{ group: 'terminal-mouse', keywords: ['Rows per wheel notch', 'wheel rows'], default: 3 },
	),
	d(
		'tui.mouse',
		'terminal',
		'Mouse support',
		'Full clicks and scrolling, scrolling only, or off.',
		pick(
			['full', 'Clicks and scrolling', 'The mouse clicks, selects and scrolls.'],
			['scroll', 'Scrolling only', 'The mouse scrolls and nothing else.'],
			[
				'off',
				'Off',
				'Namzu asks for no mouse reports, so the terminal handles the mouse itself. Scroll with the keyboard.',
			],
		),
		{ group: 'terminal-mouse', keywords: ['Mouse', 'click'], default: 'full' },
	),
	d('tui.copyOnSelect', 'terminal', 'Copy on select', 'Copy text when you select it.', on, {
		group: 'terminal-mouse',
		keywords: ['clipboard'],
		default: true,
	}),
	d(
		'tui.recap',
		'terminal',
		'Recap when you return',
		'Write a short recap of a conversation while you are away, so it is there when you come back.',
		on,
		{ group: 'terminal-look', keywords: ['Recap on return', 'summary'], default: true },
	),
	d(
		'tui.syntaxHighlight',
		'terminal',
		'Color code blocks',
		'Color the syntax of code blocks.',
		on,
		{
			group: 'terminal-look',
			keywords: ['Code colour', 'syntax highlight', 'highlight'],
			default: true,
		},
	),
	d(
		'tui.maxProseWidth',
		'terminal',
		'Maximum prose width',
		'Wrap paragraphs, lists and quotes to at most this many columns; tables and code keep the full width. Empty means the whole window.',
		num(40, undefined, 'columns'),
		{ group: 'terminal-look', keywords: ['line length', 'text width', 'wrap'] },
	),
	d(
		'tui.terminalProgressBar',
		'terminal',
		'Terminal progress bar',
		"Show the terminal's own progress indicator while a reply runs, in terminals that have one (on by default everywhere except under tmux or screen and in a dumb terminal).",
		on,
		{ group: 'terminal-look', keywords: ['OSC 9;4', 'taskbar progress'], default: true },
	),
	d('tui.spinnerTips', 'terminal', 'Tips while working', 'Show a tip next to the spinner.', on, {
		group: 'terminal-look',
		keywords: ['spinner tips'],
		default: true,
	}),
	d(
		'tui.showTurnDuration',
		'terminal',
		'Show turn duration',
		'Show how long each reply took and when it finished, after the reply',
		on,
		{
			group: 'terminal-look',
			keywords: ['Worked for', 'reply time', 'duration'],
			default: DEFAULT_SHOW_TURN_DURATION,
		},
	),
	d(
		'tui.respondToShellCommands',
		'terminal',
		'Reply to shell commands',
		'When a command you ran with ! ends, Namzu answers it right away. Off records the command and its output and waits for your next message.',
		on,
		{
			group: 'terminal-look',
			keywords: ['shell mode', 'bang', 'bash mode', '! command'],
			default: true,
		},
	),
	d(
		'tui.notifications',
		'terminal',
		'Terminal notifications',
		'Tell you through the terminal when Namzu needs you. On by default for a finished reply, an approval and a prompt left waiting; choose the events, or none to turn it off. Sent by Namzu (the notice Namzu writes itself) is off until you choose it.',
		eventChecks(
			['turn-settled', 'approval-required'],
			['turn-settled', 'Turn finished', 'When a reply is done or stops.'],
			['approval-required', 'Approval needed', 'When Namzu waits for your yes or no.'],
			[
				'idle-prompt',
				'Waiting for you',
				'After a minute of quiet, a notice that Namzu is still waiting for your message.',
			],
			[
				'agent-message',
				'Sent by Namzu',
				'Lets Namzu send its own one-line notice when a long task is done and you are away. Off until you choose it, at most one a minute.',
			],
		),
		{
			group: 'terminal-notifications',
			keywords: ['Notifications', 'bell', 'alert'],
			default: ['turn-settled', 'approval-required', 'idle-prompt'],
		},
	),
	d(
		'tui.notificationMethod',
		'terminal',
		'Notification method',
		'How the terminal tells you.',
		pick(
			[
				'osc9',
				'Desktop notification',
				'A system notice through the terminal. Most terminals support it.',
			],
			['bel', 'Bell', 'The terminal bell.'],
			['kitty', 'Kitty', 'A notice in the Kitty terminal.'],
			['ghostty', 'Ghostty', 'A notice in the Ghostty terminal.'],
		),
		{ group: 'terminal-notifications', keywords: ['kitty', 'ghostty', 'bell'], default: 'osc9' },
	),
	d(
		'tui.sound',
		'terminal',
		'Terminal notification sound',
		'Play a sound with notifications from the terminal app. The Desktop app has its own switch under General.',
		on,
		{
			group: 'terminal-notifications',
			keywords: ['Sound', 'chime', 'Notification sound'],
			default: true,
		},
	),
	d(
		'tui.editorMode',
		'terminal',
		'Editor mode',
		'How the terminal app edits the message box: with the usual keys, or with vim keys (it starts in insert mode, Esc goes to normal mode). /vim switches it in a running terminal app.',
		pick(
			['normal', 'Normal', 'The usual keys.'],
			[
				'vim',
				'Vim',
				"Vim's insert, normal and visual modes, with its motions, operators and text objects.",
			],
		),
		{
			group: 'terminal-message-box',
			keywords: ['vim', 'vi', 'modal', 'editor', 'keybindings', 'keys'],
			default: 'normal',
		},
	),
	d(
		'tui.workspacesScreen',
		'terminal',
		'Agents screen',
		'Which screen the left arrow on an empty message box and `namzu agents` open: the agents list (workspaces, their sessions and each session’s agents), or the earlier sidebar beside tiled panes. The sidebar is on its way out and goes in the next major release.',
		pick(
			['agents', 'Agents list', 'Workspaces with their sessions and agents in one list.'],
			['sidebar', 'Sidebar (on its way out)', 'The earlier screen: a sidebar beside tiled panes.'],
		),
		{
			group: 'terminal-look',
			keywords: ['workspaces', 'agents screen', 'sidebar', 'left arrow'],
			default: 'agents',
		},
	),
	d(
		'tui.workspacesPrefix',
		'terminal',
		'Workspace shortcut key',
		'The key that starts a workspace shortcut. Ctrl+C, Ctrl+D, Ctrl+Z and the keys that are Tab, Enter, Backspace or Escape are not offered.',
		{
			kind: 'key',
			options: PREFIX_KEYS.map((value) => ({ value, label: keyLabel(value) })),
		},
		{
			group: 'terminal-message-box',
			keywords: ['Workspaces key', 'workspaces prefix', 'prefix', 'tmux'],
			default: 'ctrl+b',
		},
	),
	d(
		'composerTriggers.enabled',
		'terminal',
		'Trigger words',
		'Words in the message box that start things, such as hypermode or workflow.',
		on,
		{ group: 'terminal-message-box', keywords: ['Composer triggers', 'triggers'], default: true },
	),
	d(
		'composerTriggers.suggest',
		'terminal',
		'Suggest trigger words',
		'Offer a trigger word when one fits. Triggers you have armed still show.',
		on,
		{ group: 'terminal-message-box', keywords: ['Suggest triggers'], default: true },
	),
	d(
		'composerTriggers.languages',
		'terminal',
		'Trigger word languages',
		'The languages trigger words are listened for in.',
		checks(['en', 'English'], ['tr', 'Turkish']),
		{
			group: 'terminal-message-box',
			keywords: ['Trigger languages', 'turkish', 'english'],
			default: ['en', 'tr'],
		},
	),
	d(
		'composerTriggers.builtin',
		'terminal',
		'Each trigger word',
		'Per trigger word: Arm acts on what you type, Suggest only offers it (Alt+W arms), Off ignores it.',
		{
			kind: 'levels',
			entries: COMPOSER_TRIGGER_IDS.map((value) => ({ value, ...TRIGGER_WORDS[value] })),
			levels: [
				{ value: 'arm', label: 'Arm' },
				{ value: 'suggest', label: 'Suggest' },
				{ value: 'off', label: 'Off' },
			],
		},
		{
			group: 'terminal-message-box',
			keywords: ['Each trigger', 'builtin', 'arm'],
			default: { ...COMPOSER_TRIGGER_DEFAULTS },
		},
	),
	d(
		'statusLine',
		'terminal',
		'Status line',
		'A command whose output fills the terminal status line. It runs a command, so add a statusLine section to the config file shown here; this window does not edit it.',
		fileOnly,
		{ group: 'terminal-message-box', keywords: ['statusline'] },
	),

	// Terminal: the command line
	d(
		'format',
		'terminal',
		'Output format',
		'How commands such as namzu exec print their results: plain text, JSON or YAML. Does not change the terminal app or the Desktop app.',
		pick(
			['text', 'Plain text', 'Readable lines for a person.'],
			['json', 'JSON', 'One structured document, for a script to read.'],
			['yaml', 'YAML', 'Structured text a person can still read.'],
		),
		{ keywords: ['json', 'yaml'], default: 'text', group: 'command-line' },
	),
	d(
		'quiet',
		'terminal',
		'Quiet output',
		'Commands such as namzu exec print only what you asked for, with less around it. Does not change the terminal app or the Desktop app.',
		on,
		{ keywords: ['quiet'], default: false, group: 'command-line' },
	),
	d(
		'profiles',
		'terminal',
		'Profiles',
		'Named bundles of settings you switch between with --profile name on the command line. Add a profiles section to the config file shown here; this window does not edit it.',
		fileOnly,
		{ keywords: ['profile'], group: 'command-line' },
	),
]

/**
 * Keeps each section together and puts its rows under their headings in the order of
 * `SETTING_GROUP_ORDER`. The rows are declared by topic; a screen and `namzu config list` read
 * them by heading, so the order a person sees is settled once, here. Rows of one heading stay in
 * the order they are declared in.
 */
function byHeading(entries: readonly SettingDescriptor[]): readonly SettingDescriptor[] {
	const sections = [...new Set(entries.map((entry) => entry.section))]
	const rank = (entry: SettingDescriptor) =>
		entry.group ? SETTING_GROUP_ORDER.indexOf(entry.group) : -1
	return entries
		.map((entry, at) => ({ entry, at }))
		.sort(
			(a, b) =>
				sections.indexOf(a.entry.section) - sections.indexOf(b.entry.section) ||
				rank(a.entry) - rank(b.entry) ||
				a.at - b.at,
		)
		.map(({ entry }) => entry)
}

export const SETTING_DESCRIPTORS: readonly SettingDescriptor[] = byHeading(DECLARED)

/** Top-level keys with no control, and why. */
export const SETTING_EXCLUSIONS: readonly SettingExclusion[] = [
	{
		key: 'permissionLayers',
		reason: 'Worked out by the loader from the permission rules; it is not a setting.',
	},
	{
		key: 'hooksManagedOnly',
		reason:
			'Only the organisation-managed file can set it, and Desktop writes the user file, so a control here would do nothing.',
	},
	{
		key: 'permissionSettings',
		reason: 'Worked out by the loader from `permissions`; set the keys inside `permissions`.',
	},
	{
		key: 'apiKeyHelper',
		reason:
			'A command per provider that the engine runs to get a key; it is written in the config file by hand, so no settings row offers to run a command typed into a form.',
	},
]

/** Sub-keys left out on purpose. */
export const SETTING_SUBKEY_EXCLUSIONS: readonly SettingExclusion[] = [
	...['provider', 'model', 'baseUrl', 'apiKeyEnv'].map((key) => ({
		key: `semanticSearch.${key}`,
		reason: 'The embedding connection is specified in the user or managed config file.',
	})),
	{
		key: 'goal.gatesFrom',
		reason:
			'Set by the loader to say whose file goal.gates came from; a settings file that names it is refused.',
	},
	{ key: 'tui.spacesPrefix', reason: 'A deprecated alias of tui.workspacesPrefix; read only.' },
	{
		key: 'skills.overrides',
		reason:
			"A per-project state for each skill, written to the project's local settings file by the /skills screen in the terminal; Settings turns a skill on or off through skills.disabled.",
	},
	{
		key: 'plugins.launchDirs',
		reason:
			'Set for one run by --plugin-dir; the loader never reads it from a file, so a saved value would do nothing.',
	},
	{
		key: 'plugins.blockedMarketplaces',
		reason:
			'A list of marketplace addresses an organisation or a person forbids, written in the user or managed file by hand; a project file cannot set it, and there is no single value for Settings to show.',
	},
	{
		key: 'plugins.allowedMarketplaces',
		reason:
			'The only marketplace sources an organisation admits, written in the managed file by hand; no other file can set it, and there is no single value for Settings to show.',
	},
	{
		key: 'plugins.disableLaunchSources',
		reason:
			'An organisation switch that refuses --plugin-dir and --mcp-config, written in the managed file by hand; no other file can set it.',
	},
	{
		key: 'plugins.lockCustomization',
		reason:
			'An organisation switch (true, or a list of skills, agents, hooks and servers) that limits those surfaces to plugin, managed and built-in sources, written in the managed file by hand; no other file can set it.',
	},
]
