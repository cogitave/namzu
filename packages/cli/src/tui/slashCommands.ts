import { dirname } from 'node:path'
import { customisationLockNote, customisationLockSummary } from '../config/customisation-lock.js'
import {
	type HookConfigProblem,
	hookConfigProblems,
	loadConfig,
	readPermissionLayers,
} from '../config/load.js'
import { bothFilesNotes, presentFolderFiles } from '../config/project-files.js'
import { findSetting, unknownSettingMessage } from '../config/setting-cli.js'
import { SETTING_DESCRIPTORS } from '../config/settings-descriptors.js'
import { installationRows } from '../installation.js'
import type { PluginHookProblem } from '../integrations/plugins/hook-entries.js'
import { sourcePolicyOf } from '../integrations/plugins/installed-source.js'
import { readKnownMarketplaces } from '../integrations/plugins/records.js'
import { marketplaceRefreshSkip } from '../integrations/plugins/remote-marketplace.js'
import type { PluginHookEntryView } from '../integrations/plugins/runtime.js'
import {
	type ApiKeyLogoutTarget,
	apiKeyLogoutTarget,
	apiKeyLogoutWord,
} from '../integrations/providers/connections.js'
import { ALL_PROVIDER_IDS } from '../integrations/providers/registry.js'
import { DEFAULT_SPEND_DAYS, MAX_SPEND_DAYS } from '../integrations/spend/day.js'
import { namzuHomePath } from '../integrations/state/home.js'
import type { AttachedAgentHook } from '../integrations/subagents/agent-hooks.js'
import { isTrusted } from '../integrations/trust/store.js'
import { LOCAL_SETTINGS_FILE } from '../permissions/local-settings.js'
import {
	type DenialRow,
	addLocalRule,
	removeLocalRule,
	renderRecentDenials,
	renderRules,
	ruleEntries,
} from '../permissions/rule-screen.js'
import { type PermissionEffect, isPermissionEffect } from '../permissions/rules.js'
import { type SessionAllow, permissionsForAllows } from '../permissions/session-allow.js'
import type { AttachedSkillHook } from '../skills/skill-hooks.js'
import { CLI_VERSION } from '../version.js'
import { widthOf } from './fullscreen/cells.js'
import { displayPath, homePath, plural } from './person-terms.js'
import { statusCard } from './status-card.js'
import { scriptText, terminalDisplayText } from './terminal-display.js'
import { isToolServerTimeout } from './tool-server-rows.js'
import { foldForSearch } from './triggers/fold.js'
import {
	TURN_LIMIT_FIELDS,
	type TurnLimitsAction,
	turnLimitsAction,
} from './turn-limits-settings.js'
/**
 * Slash command registry + parser. Pure logic — no React. Unit-tested.
 *
 * A command's `action` returns a `SlashAction` — see the union below, which has
 * grown well past the "message, exit, or nothing" this line used to claim. The
 * caller (App) maps every kind onto state, and its switch is exhaustive: a kind
 * added here and not handled there falls out of the switch into the send path
 * and dispatches the operator's `/command` to the model as prose.
 *
 * `/cost` and argumentless `/permissions` are RENDERERS. Every number and rule
 * they print was already computed — the kernel emits usage on its own event,
 * the permission rules were compiled before the session opened, and the
 * delegate roster is decided when the subagent runtime is built. None of them
 * asks the model, recomputes anything, or reaches past what the session
 * already carries. A command that had to compute its own answer would be a
 * second source for a fact the kernel already owns, and the two would drift.
 *
 * Ctrl+O's reprint is the same discipline with the split drawn one step earlier. The
 * lines it prints were captured when the tool ran and are held on the transcript
 * row, which this module cannot see and must not: App — the only thing that knows
 * what rows exist — resolves it. Giving this module the transcript to search
 * would put the answer
 * to "does block 4 exist" in two places at once.
 */

import {
	type AuthorizationRule,
	type CostInfo,
	type HostCommandOutcome,
	MEMORY_TYPES,
	type MemoryType,
	type ReasoningEffort,
	RegistryCollisionError,
	type SerializableHostCommand,
	type SessionTokenBudgetSummary,
	fileChangedMatcherNote,
	isMemoryType,
	kernelHostCommands,
	shellHookIfProblem,
	shellHookMatcherProblem,
} from '@namzu/sdk'

import { type ConfigDebugSnapshot, renderConfigDebug } from '../config/debug.js'
import type { HooksSwitch } from '../config/hook-layers.js'
import type { HooksConfig } from '../config/schema.js'
import type { SandboxSummary } from '../context/sandbox.js'
import type { HookActivity } from '../integrations/plugins/hook-activity.js'
import { PERMISSION_MODE_NAMES } from '../permissions/mode-names.js'
import {
	type PermissionMode,
	permissionModeDescription,
	permissionModeFromName,
	permissionModeLabel,
} from '../permissions/mode.js'
import { sandboxRunsShellUnasked } from '../permissions/sandbox-shell.js'
import { readChangelog, renderReleaseNotes } from '../release-notes.js'
import { retiredSkillNotice } from '../skills/retired.js'
import { SKILL_NAME_MAX_CHARS, SKILL_NAME_PATTERN } from '../skills/save.js'
import {
	ARGUMENTS_TOKEN,
	type ShellExpansion,
	type UserCommand,
	expandCommand,
	findUserCommand,
} from '../user-commands/store.js'
import { timeLeft } from './background-view.js'
import { VIM_USAGE, parseVimArgument } from './editor-mode.js'
import { keysHelpText } from './keymap.js'
import { isCompletionArgument } from './login-prompt.js'
import { type ModelRunDeclaration, byForm, declarationOf } from './model-run.js'
import { terminalSetupText, tuiCommandText } from './screen-command.js'
import type { SlashArgumentSpec } from './slash-argument-completion.js'
import { KEYWORD_COMMANDS, type ParsedSlash, findSlashCommand, parseSlash } from './slash-parse.js'
import { THEME_USAGE, parseThemeArgument } from './theme-command.js'
import { THEME_NAMES, type ThemeSetting } from './theme-palettes.js'

/** One row in the interactive `/help` command palette. */
export interface CommandPickerEntry {
	readonly name: string
	readonly description: string
	/** Present when a discovered command file exists but cannot be executed. */
	readonly problem?: string
}

export type SlashAction =
	| {
			kind: 'message'
			role: 'system'
			content: string
			statusRows?: readonly (readonly [string, string])[]
	  }
	/** Choose and dispatch one exact command from the session's live vocabulary. */
	| { kind: 'command-picker'; commands: readonly CommandPickerEntry[] }
	/** User-selected MCP prompts/resources, resolved asynchronously by the session host. */
	| { kind: 'mcp-person'; args: readonly string[] }
	| { kind: 'peers'; args: readonly string[] }
	/** `/team`: the teammates and the team's tasks, or stop one. */
	| { kind: 'team'; args: readonly string[] }
	/** Stop one agent, workflow, teammate or background task by the id the agents screen names it with. */
	| { kind: 'stop-node'; id: string }
	/** Send a line to one agent or teammate by the id the agents screen names it with. */
	| { kind: 'tell-node'; id: string; text: string }
	/** Open the list of this conversation's workflow runs. */
	| { kind: 'workflows' }
	/** Open the Background dialog: this session's commands, monitors and subagents. */
	| { kind: 'tasks' }
	/** `/doctor`: run the health checks and show the result in plain words. */
	| { kind: 'doctor' }
	/** `/keybindings`: create the keyboard shortcuts file if missing and open it in the editor. */
	| { kind: 'keybindings' }
	/** `/cost days [n]`: spend across conversations by local day and model, read from the session logs. */
	| { kind: 'spend'; days: number }
	| { kind: 'settings-picker' }
	| TurnLimitsAction
	| { kind: 'provider-setup' }
	| { kind: 'goal-picker' }
	/** `/browser [status] | profile [<name>]`, answered by App against the session's browser. */
	| { kind: 'browser'; args: readonly string[] }
	| { kind: 'goal-editor'; edit: boolean }
	| { kind: 'exit' }
	/** Empty only the rendered terminal transcript; model context is unchanged. */
	| { kind: 'clear-screen' }
	/** Replace the command invocation with an operator-editable composer draft. */
	| { kind: 'composer-draft'; text: string }
	/** Start a fresh conversation, optionally clearing the rendered transcript too. */
	| { kind: 'new-conversation'; clearScreen: boolean }
	/** Confirm before making the current durable conversation read-only and exiting. */
	| { kind: 'archive-picker' }
	/** Inspect this project's archived conversations and restore one. */
	| { kind: 'unarchive' }
	| { kind: 'repick' }
	/** Select how the next TUI turn resolves otherwise-undecided tool calls. */
	| { kind: 'permission-mode'; mode: PermissionMode; thenPrompt?: string }
	/** Open a temporary side chat. */
	| { kind: 'side-question'; question: string }
	/** Open the finite permission-mode chooser. */
	| { kind: 'permission-mode-picker' }
	/** Select model-specific reasoning effort for future main-query turns. */
	| {
			kind: 'reasoning-effort'
			effort: ReasoningEffort | null
			/** `/effort <level> hypermode on|off`: the mode asked for along with the level. */
			hypermode?: boolean
	  }
	/** Open the current model's finite reasoning-effort chooser. */
	| { kind: 'reasoning-effort-picker' }
	/**
	 * Turn the session's hypermode on or off; bare means on.
	 *
	 * A session setting, not a `ReasoningEffort` value — see the module doc on
	 * `/effort` below. Named separately from `raw`'s identical toggle shape so
	 * App's exhaustive switch cannot handle the two as one case by accident.
	 * `via: 'orchestrate'` marks the deprecated alias, which App answers with a
	 * deprecation line before doing exactly what `/hypermode` does.
	 */
	| { kind: 'hypermode'; enabled: boolean; via?: 'orchestrate' }
	/**
	 * Turn fast inference on or off (or flip it) for this conversation, or ask for
	 * the tier above it. `toggle` turns it on when it is off and off otherwise.
	 */
	/** `on`/`off` set the tier; absent, it toggles. */
	| { kind: 'fast-mode'; tier: 'fast' | 'ultrafast'; on?: boolean }
	/** `/config triggers on|off|list`: the composer triggers' one switch, written to the user config. */
	| { kind: 'composer-triggers'; setting: 'on' | 'off' | 'list' }
	/** Open the theme chooser. */
	| { kind: 'theme-picker' }
	/** Apply and save a theme by name. */
	| { kind: 'theme'; setting: ThemeSetting }
	/** `/config motion on|off|list`: reduced motion, written to the user config. */
	| { kind: 'reduced-motion'; setting: 'on' | 'off' | 'list' }
	/** `/vim [on|off]`: the message box's editor mode, for this run and in the user config. */
	| { kind: 'editor-mode'; mode: 'normal' | 'vim' | 'toggle' }
	/** `/config recap on|off|list`: the away recap's switch, written to the user config. */
	| { kind: 'recap-setting'; setting: 'on' | 'off' | 'list' }
	/** `/recap`: write a recap of the conversation now. */
	| { kind: 'recap-now' }
	/** `/config tips on|off|list`: the spinner tips' switch, written to the user config. */
	| { kind: 'spinner-tips'; on: boolean | 'list' }
	/** `/config showTurnDuration on|off|list`: the turn-end time line's switch, written to the user config. */
	| { kind: 'turn-duration'; on: boolean | 'list' }
	/** `/config <key> [value]`: show or change any described setting, as `namzu config` does. */
	| { kind: 'config-setting'; key: string; text?: string; clear?: boolean }
	/** Open the finite good/bad chooser for one exact assistant message. */
	| { kind: 'feedback-picker'; messageId: string }
	| {
			kind: 'remember'
			text: string
			scope: 'project' | 'user'
			/** Stored-memory type for a project note; `project` when absent. */
			memoryType?: MemoryType
	  }
	| { kind: 'show-memory' }
	| { kind: 'manage-memory'; target?: string; recorded?: boolean; all?: boolean }
	| { kind: 'tidy-memory' }
	/** Move the project's curated `#note`-shaped bullets into stored memory. */
	| { kind: 'import-notes' }
	| { kind: 'list-skills' }
	| { kind: 'plugins'; list: boolean; name?: string }
	| { kind: 'skills-manager' }
	| { kind: 'load-skill'; name: string }
	/** `/skills new [idea]`: start the skill-creator interview. */
	| { kind: 'new-skill'; idea: string }
	/** `/skills save [name]`: turn this conversation's work into a skill. */
	| { kind: 'save-skill'; name?: string }
	/** `/skills save off|on`: stop or resume proposing skills after a task. */
	| { kind: 'skill-suggestions'; on: boolean }
	/** `/resume [session id or search words]`: the picker, narrowed to the words; an exact id opens that conversation. */
	| { kind: 'resume'; query?: string }
	/** Manage separate Git checkouts; a new checkout opens in a fresh TUI launch. */
	| { kind: 'worktree'; args: readonly string[] }
	/**
	 * Close this conversation's paused or interrupted turn without resuming it,
	 * so the next prompt can begin one. `reason` is recorded on the turn.
	 */
	| { kind: 'abandon'; reason: string }
	/**
	 * Name this conversation, open its name editor, or take the name away.
	 *
	 * Its own kind rather than a message, because the write touches the
	 * session store and this union is pure. An empty `title` means "open the
	 * editor"; an explicit clear is the literal word, so a person cannot erase
	 * a name by pressing enter on a half-typed command.
	 */
	| { kind: 'title'; title: string; clear: boolean }
	/**
	 * Continue in a copy, leaving this conversation where it is.
	 *
	 * Async like its neighbours: the copy reads the persisted transcript and
	 * writes it into a new session before anything on screen changes.
	 */
	| { kind: 'fork'; title?: string }
	/** List file checkpoints, or put the tree back to before turn `turn`. */
	| { kind: 'restore'; turn?: number }
	/** Open the rewind picker: restore the files and/or the conversation to an earlier prompt. */
	| { kind: 'rewind' }
	/** Let the file tools reach another directory for the rest of the session. */
	| { kind: 'add-dir'; path: string }
	/**
	 * Shrink the conversation now, rather than when a threshold decides.
	 *
	 * Its own kind, and asynchronous where this union is not, for the reason
	 * `host-command` gives one line down: the work is a model call, and making
	 * the action itself async would push that through every command. The
	 * command decides; `App` performs and reports.
	 */
	/** `instructions` is the free text after `/compact`, in the person's words. */
	| { kind: 'compact'; instructions?: string }
	/** Show or change the automatic-compaction switch for this conversation. */
	| { kind: 'autocompact'; args: readonly string[] }
	/**
	 * Draw where the context goes. Async in App because the instruction files,
	 * skills and agents are read from disk to size them.
	 */
	| { kind: 'context'; details: boolean }
	/** Choose a raw source region from the latest available assistant output. */
	/** `/copy [n]`: the picker over the latest answer, or the nth from the end (2 is the one before). */
	| { kind: 'copy'; nth?: number }
	/** Toggle or explicitly select copy-friendly plain transcript rendering. */
	| { kind: 'raw'; enabled: boolean | 'toggle' }
	/** Choose whether the verified Markdown projection goes to the clipboard or a file. */
	| { kind: 'export-picker' }
	/** Write a verified, no-clobber Markdown projection of this conversation. */
	| { kind: 'export'; path: string }
	/**
	 * Show what is uncommitted in the working tree.
	 *
	 * Async for the same reason `compact` is: it shells out to git, and this
	 * union is synchronous by design.
	 */
	| { kind: 'diff' }
	/**
	 * Read the working tree and report on it as a turn.
	 *
	 * Async like its neighbours — the file list comes from git — and it ends in
	 * a PROMPT rather than a message, so the answer arrives the way every other
	 * answer does and lands in the transcript that gets saved.
	 */
	| { kind: 'review'; instructions?: string }
	/**
	 * A command the KERNEL registered, to be dispatched and rendered.
	 *
	 * Its own action kind because the registry's handlers are async — a
	 * `/tasks` readout reads a store — and this union is synchronous. Making
	 * the action itself async would push that everywhere; naming the
	 * dispatch as a result keeps the boundary where it is.
	 */
	| { kind: 'host-command'; name: string; args: readonly string[] }
	/**
	 * Record a judgment on the turn's last assistant message.
	 *
	 * Carries the id rather than leaving App to re-derive it: the command
	 * has already decided there IS one, and re-deriving would open a window
	 * where the answer moved between the check and the write.
	 */
	| {
			kind: 'feedback'
			rating: 'good' | 'bad'
			messageId: string
			note?: string
	  }
	/**
	 * Drive a turn with text the command composed rather than the user typed.
	 *
	 * The kernel already does the work — reading the tree, writing the file —
	 * so a command that needs the agent asks it, instead of the CLI growing a
	 * second way to inspect a repository that would then disagree with the one
	 * the model uses.
	 */
	| {
			kind: 'prompt'
			text: string
			/** The command is a skill that carries hooks: attached when the person runs it. */
			skillHooks?: { name: string; dirPath: string; hooksSource: string }
			/** Set when a command the person typed expanded into `text`: what `user_prompt_expansion` hooks are told. */
			expansion?: { commandName: string; commandArgs: string; commandSource: string }
			/** The text still holds shell commands: run them (`session.skillShell`) before it goes on. */
			shell?: ShellExpansion
	  }
	/**
	 * Sign in to a subscription without leaving namzu.
	 *
	 * Bare `/login` STARTS an attempt; `/login <address-or-code>` FINISHES the
	 * one in flight. Two verbs on one command because they are one act from
	 * where the operator sits, and because the second is the whole point on a
	 * machine whose browser is somewhere else — a container, a remote shell.
	 * The distinction is `pasted`, and this module decides it (see
	 * `isCompletionArgument`) so App never has to parse an argument.
	 */
	| { kind: 'login'; pasted?: string }
	| { kind: 'logout'; target?: 'anthropic' | 'codex' | 'google' | 'all' | ApiKeyLogoutTarget }
	/**
	 * `/auth`: choose the account this conversation runs on, or add one. Bare
	 * opens the list; `add` opens the add flow; any other word is an account
	 * name to switch to at once. Separate from `/login`, which signs in the
	 * provider's usual account.
	 */
	| { kind: 'auth'; add?: true; name?: string }
	| { kind: 'none' }

/** What `/context` reads: the strategy the session runs and what its passes have done so far. */
export interface CompactionSummary {
	readonly strategy: 'structured' | 'salience'
	/** Fraction of the window the salience pass holds the context at. */
	readonly softTarget: number
	/** Fraction of the window at which older history is summarised. */
	readonly triggerThreshold: number
	readonly passes: number
	readonly clearedResults: number
	readonly stubbedNarrations: number
	readonly summaries: number
	readonly reclaimedTokens: number
}

export interface SlashContext {
	readonly columns?: number
	/**
	 * The speed tiers the current provider and model offer, read when the menu
	 * is built or a command runs. Absent reads as none.
	 */
	readonly speedTiers?: () => readonly ('fast' | 'ultrafast')[]
	/** Why the current model does not offer the tier; `undefined` when it does or the answer is not known yet. */
	readonly speedTierRefusal?: (tier: 'fast' | 'ultrafast') => string | undefined
	readonly webSearchSummary?: string
	/** The decision model's one-line state, when the terminal offers one. */
	readonly decisionSummary?: string
	readonly sessionId?: string

	/** Canonical working directory owned by this TUI session. */
	readonly cwd: string
	/** Null before a session exists. */
	readonly compaction: CompactionSummary | null
	/** The shell hooks this session runs, by event; absent when the session has none. */
	readonly hooks?: () => HooksConfig | undefined
	/** What `/hooks` shows beside `hooks`: plugin hooks and a switch that left hooks out. */
	readonly hooksView?: () => HooksView
	/** Directories besides the working directory the file tools may reach, absolute. */
	readonly directories?: () => readonly string[]
	/** Calls the auto mode refused in this session, newest first. */
	readonly recentDenials?: () => readonly DenialRow[]
	/** The allows given at a prompt and held in memory for this conversation. */
	readonly rememberedAllows?: () => readonly SessionAllow[]
	/** Withdraw the held answers that `rule` names; whether any went. */
	readonly forgetRememberedAllow?: (rule: string) => boolean
	/** Refresh subsequent authorization decisions after a saved local rule edit. */
	readonly reloadPermissionRules?: () => void
	/** The timers the model set that are still pending in this conversation. */
	readonly timers?: () => readonly {
		readonly id: string
		readonly schedule: string
		readonly prompt: string
		readonly recurring: boolean
		readonly nextFireAt?: string
	}[]
	/** This session's background commands, running and ended. */
	readonly jobs: () => readonly {
		readonly id: string
		readonly command: string
		readonly status: 'running' | 'exited' | 'killed'
		readonly exitCode?: number
		readonly startedAt: number
	}[]
	/**
	 * Every tool the agent can call, read when the command runs.
	 *
	 * A function, and it is the same function `neverPrompted` below already is,
	 * for the same reason — see the note there. It was an array, captured when
	 * the session was built, which is before the task tools register. So the
	 * command whose entire job is "what can this thing call" answered from a
	 * snapshot taken too early, while `/permissions` two commands down read the
	 * registry live. On the same screen, `/permissions` could name a tool as
	 * never-prompted that `/tools` did not list at all.
	 */
	readonly availableTools: () => readonly string[]
	/**
	 * Where writes may land, for the one command that shows it beside the
	 * approval settings.
	 *
	 * `null` before a session exists. These two facts were reachable only from
	 * two different places at two different times — the sandbox as a boot
	 * notice that scrolls away, the approvals from `/permissions` — and an
	 * operator who read one had no reason to think the other mattered.
	 */
	readonly sandbox: SandboxSummary | null
	/**
	 * Tool servers as they stand when the command runs.
	 *
	 * `null` before a session exists. Reported at connect time as transcript
	 * rows that scroll away, and nowhere else — so an operator ten minutes into
	 * a session had no way to ask which servers answered and which did not.
	 */
	readonly mcp: () => {
		readonly connected: readonly {
			readonly name: string
			readonly tools: readonly string[]
			readonly instructions?: string
			readonly drift?: {
				readonly added: readonly string[]
				readonly removed: readonly string[]
				readonly changed: readonly string[]
			}
			readonly refused?: readonly {
				readonly kind: 'tools' | 'prompts' | 'resources'
				readonly name: string
				readonly reason: 'not_allowed' | 'denied'
			}[]
		}[]
		readonly failed: readonly {
			readonly name: string
			readonly reason: string
		}[]
		/** Shared servers awaiting the person's approval. */
		readonly waiting?: readonly string[]
		/** Tool servers still being reached. */
		readonly pending?: readonly string[]
	} | null
	readonly providerSummary: string | null
	readonly modelSummary: string | null
	/** Live, model/chain-specific reasoning-effort control. */
	readonly reasoningEffort: {
		readonly current: () => ReasoningEffort | undefined
		readonly levels: readonly ReasoningEffort[] | undefined
	}
	/**
	 * Current or latest turn spend, or `null` before the first usage report.
	 *
	 * The same numbers the status bar abbreviates. Kept as the kernel's own
	 * quantity rather than a formatted string so `/cost` can print exact
	 * figures — an abbreviation is right for a bar that must fit and wrong for
	 * a question someone asked on purpose.
	 */
	readonly usage: {
		readonly budget?: SessionTokenBudgetSummary
		readonly totalTokens: number
		readonly cost: CostInfo
		/**
		 * How full the context is, when the turn knows: the numerator and the
		 * window with their provenance, from the `usage` event. Absent when
		 * the turn resolved no window. Printed here, on request; the footer shows
		 * only the narrow warning in `context-meter.ts`, near the summary point.
		 */
		readonly context?: {
			readonly tokens: number
			readonly windowTokens: number
			readonly measured: boolean
			readonly windowAssumed: boolean
			/** Where the window figure came from, when the kernel said. */
			readonly windowSource?: 'config' | 'provider' | 'model-table' | 'default'
			/** The auto-compact size that the model's window capped. */
			readonly windowRequested?: number
		}
	} | null
	/**
	 * What the replies finished in this conversation spent together, from the
	 * same per-reply figures `usage` holds; `null` before the first one ends.
	 */
	readonly sessionSpend?: SessionSpend | null
	/** What decides a tool call right now — flags, config, and session state. */
	readonly permissions: {
		/** Live mode and why it currently has that value, read at render time. */
		readonly currentMode: () => {
			readonly mode: PermissionMode
			readonly source:
				| 'default'
				| 'auto-default'
				| 'launch-bypass'
				| 'launch-flag'
				| 'config-default'
				| 'session'
		}
		readonly rules: readonly AuthorizationRule[]
		/**
		 * Tools that never reach the prompt, named so the readout can say so.
		 *
		 * Supplied by the caller rather than imported here, because this module
		 * is deliberately free of the agent runtime. A function because the
		 * roster is not final when a session is built — task tools register
		 * deferred inside the first turn, and tool servers connect during
		 * startup — so a captured array can describe a set the operator never
		 * had.
		 */
		readonly neverPrompted: () => readonly string[]
	}
	/**
	 * Absolute paths of the project-instruction files already in this session's
	 * system prompt.
	 *
	 * `/init` reads it to tell "this project has never been described" from
	 * "one exists and you are about to be asked to rewrite it", which are
	 * different requests and want different prompts. The session already
	 * reports this; nothing new is discovered to answer it.
	 */
	readonly instructionFiles: readonly string[]
	/**
	 * Commands the operator defined as `.md` files.
	 *
	 * Consulted only after the builtins, so a file cannot take a name the TUI
	 * already answers to. Empty is the normal case.
	 */
	readonly userCommands: readonly UserCommand[]
	/** Values-free launch snapshot behind `/debug-config`; null for an embed that omitted it. */
	readonly configDebug: ConfigDebugSnapshot | null

	/**
	 * Everything this session answers to, for `/help` to list.
	 *
	 * Absent falls back to the CLI's own, which is right for a caller with
	 * no registry and wrong to assume anywhere else.
	 */
	readonly builtins?: readonly SlashCommand[]
	/**
	 * The last assistant message this turn produced, or `null` before there
	 * is one.
	 *
	 * A function, like every other field here that moves while namzu runs —
	 * this context is assembled during a render and read later from a
	 * callback that captured it, so a captured string would name whatever
	 * was last when the object was built. For `/feedback` that is not a
	 * stale readout, it is a rating attached to the wrong answer.
	 */
	readonly lastAssistantMessageId: () => string | null
}

export { parseSlash, type ParsedSlash }

export interface SlashCommand {
	readonly name: string
	readonly description: string
	readonly argumentSpec?: SlashArgumentSpec
	/** Read-only usage, kept beside the action rather than inferred by executing it. */
	readonly help?: {
		readonly usage: readonly string[]
		readonly details?: readonly string[]
	}
	/** Compatibility-only commands remain executable but stay out of discovery UI. */
	readonly discoverable?: false
	/**
	 * Whether the dropdown lists the command right now, read from the session's
	 * state each time the menu is built. When it answers false the command is
	 * left out of the menu only: typing it still runs it, and `/help` still
	 * lists it. A command without this field is always listed.
	 */
	readonly listedWhen?: (ctx: SlashContext) => boolean
	/**
	 * Whether the command runs the moment it is submitted while a reply is
	 * being written, rather than waiting for the reply to end.
	 *
	 * One rule in the submit path reads this; no handler guards on "is a reply
	 * running" for itself. A command qualifies when it only shows information,
	 * opens a chooser beside the stream, or changes a setting without touching
	 * the conversation. A function decides from the arguments (`/config` alone
	 * opens a screen; `/config limits 5` just sets a value). Absent means the
	 * command waits: it is queued as typed and runs, in order, after the reply.
	 */
	readonly immediate?: boolean | ((args: readonly string[]) => boolean)
	/**
	 * What the model may do with this command when the person asks for it in
	 * chat: `run` at once, `confirm` after the person approves the exact line,
	 * `never` (the person types it). A function of the argument words, built
	 * with `byForm`, lets a command read freely and ask before it changes
	 * anything. Absent means `never`, so a new command is not model-runnable
	 * until someone decides it is.
	 */
	readonly modelRun?: ModelRunDeclaration
	/** A live precondition shared by discovery and execution. */
	readonly unavailable?: (ctx: SlashContext) => string | undefined
	readonly action: (ctx: SlashContext, args: readonly string[]) => SlashAction
}

function renameConversationAction(_ctx: SlashContext, args: readonly string[]): SlashAction {
	const text = args.join(' ').trim()
	if (text.toLowerCase() === 'clear') return { kind: 'title', title: '', clear: true }
	return { kind: 'title', title: text, clear: false }
}

/** The commands whose `listedWhen` allows them in the menu now; all of them when there is no context to ask. */
export function listedCommands(
	commands: readonly SlashCommand[],
	listing: SlashContext | undefined,
): readonly SlashCommand[] {
	if (!listing) return commands
	return commands.filter((command) => command.listedWhen?.(listing) !== false)
}

/**
 * Autocomplete matches for a composer value that is a command-in-progress
 * (`/`, `/me`, `/mo…` — slash + a partial name, no space yet). Returns []
 * once a space is typed (the user has moved on to arguments) or the value
 * isn't a slash command, so the dropdown only shows while picking a name.
 */
export function matchSlashCommands(
	value: string,
	userCommands: readonly UserCommand[] = [],
	/**
	 * What this session actually offers.
	 *
	 * Passed rather than read from a module constant, because the kernel's
	 * registry decides part of it at runtime — a command a capability adds
	 * has to reach the dropdown without an edit here, which is the whole
	 * point. Defaults to the CLI's own for callers with no registry.
	 */
	builtins: readonly SlashCommand[] = CLI_LOCAL_COMMANDS,
	/** The session state `listedWhen` reads; without it every command is listed. */
	listing?: SlashContext,
): SlashCommand[] {
	const m = /^\/([\p{L}\p{M}\w:-]*(?: [\p{L}\p{M}\w-]*)?)$/u.exec(value)
	if (!m) return []
	const typed = m[1] ?? ''
	const prefix = foldForSearch(typed)

	// A command the dropdown does not offer is one nobody discovers. Refused
	// ones are offered too, carrying their reason as the description — running
	// it prints the problem, which is how its author finds out.
	const own: SlashCommand[] = userCommands.map((c) => ({
		name: c.name,
		description: c.problem
			? `Unavailable: ${c.problem}`
			: c.argumentHint
				? `${c.argumentHint} ${c.description}`
				: c.description,
		action: () => ({ kind: 'none' }) as const,
	}))

	const matches = [
		...listedCommands(builtins, listing).filter((command) => command.discoverable !== false),
		...own,
	].filter((command) => foldForSearch(command.name).startsWith(prefix))
	if (prefix.length === 0) return matches
	const exactMatch = findSlashCommand(matches, typed)
	if (!exactMatch) return matches
	const exact = matches.indexOf(exactMatch)
	if (exact === 0) return matches
	return [exactMatch, ...matches.slice(0, exact), ...matches.slice(exact + 1)]
}

/** A registry command whose name a CLI-local one already answers to. */
export class CommandNameCollisionError extends RegistryCollisionError {
	constructor(name: string) {
		super(
			'SlashCommands',
			name,
			`/${name} is registered by the kernel AND by this host. One of them would silently never run, and which depends on merge order — rename one.`,
		)
		this.name = 'CommandNameCollisionError'
	}
}

/**
 * The CLI's own commands plus whatever the kernel's registry reports.
 *
 * This file used to BE the vocabulary: a hardcoded array, with two headless
 * commands importing it for a name list, so nothing a capability added could
 * reach the operator without editing here.
 *
 * A collision THROWS rather than letting local win quietly. One of the two
 * would never run, which one depends on merge order, and neither the kernel
 * nor the host author would ever see it — the same reasoning the registry
 * itself uses for its own duplicate names.
 */
/**
 * Names this host implements itself, and knowingly does not take from the
 * kernel.
 *
 * `/skills` is the case that made this list necessary. The kernel's version
 * lists what a registry holds; this host's DISCOVERS skills from disk, marks
 * which are active, and shows a refused one with its reason rather than
 * hiding it. Both are correct for their audience, and a host with no skills
 * UI should get the kernel's — so the kernel keeps offering it and this one
 * declines, in writing.
 *
 * Deliberately not a general precedence rule. First-wins or last-wins would
 * make an ACCIDENTAL collision silent, which is what
 * {@link CommandNameCollisionError} exists to prevent; naming each one here
 * keeps the refusal for every collision nobody decided about.
 */
export const HOST_OWNED_COMMAND_NAMES: readonly string[] = ['skills', 'agents', 'goal']

export function mergeHostCommands(
	descriptors: readonly SerializableHostCommand[],
	locals: readonly SlashCommand[] = CLI_LOCAL_COMMANDS,
): readonly SlashCommand[] {
	const localNames = new Set(locals.map((c) => c.name))
	const owned = new Set(HOST_OWNED_COMMAND_NAMES)
	const fromKernel = descriptors.filter((descriptor) => !owned.has(descriptor.name))
	for (const descriptor of fromKernel) {
		if (localNames.has(descriptor.name)) throw new CommandNameCollisionError(descriptor.name)
	}

	return [
		...locals,
		...fromKernel.map(
			(descriptor): SlashCommand => ({
				name: descriptor.name,
				description: descriptor.description,
				help: {
					// An arbitrary JSON Schema does not declare positional CLI syntax.
					usage: [`/${descriptor.name}${descriptor.args ? ' [arguments]' : ''}`],
					...(descriptor.hint ? { details: [descriptor.hint] } : {}),
				},
				...(descriptor.modelRun ? { modelRun: declarationOf(descriptor) } : {}),
				action: (_ctx, args) => ({
					kind: 'host-command',
					name: descriptor.name,
					args,
				}),
			}),
		),
	]
}

/**
 * A kernel outcome, drawn the way this surface draws things.
 *
 * The SDK returns fields and formats nothing, which is the whole reason a
 * TUI and a JSON command can both consume it. This is the TUI's half.
 */
export function renderOutcome(outcome: HostCommandOutcome): string {
	switch (outcome.kind) {
		case 'ack':
			return outcome.message
		case 'prompt':
			return outcome.text
		case 'refused':
			return outcome.reason
		case 'report': {
			if (outcome.rows.length === 0) return `${outcome.title}: none.`
			const columns = [...new Set(outcome.rows.flatMap((r) => Object.keys(r)))]
			return [
				`${outcome.title} (${outcome.rows.length}):`,
				...outcome.rows.map(
					(row) =>
						`  ${columns
							.map((c) => (row[c] === null || row[c] === undefined ? '-' : String(row[c])))
							.join('  ')}`,
				),
			].join('\n')
		}
	}
}

/**
 * Every name this build answers to, kernel commands included.
 *
 * The headless commands used to map the raw array, so a registry command
 * was invisible to them — and a name they do not know is sent to the MODEL
 * as prose, silently, which is both a wrong answer and a tool call nobody
 * asked for.
 */
export function hostCommandNames(
	descriptors: readonly SerializableHostCommand[] = kernelCommandDescriptors(),
	locals: readonly SlashCommand[] = CLI_LOCAL_COMMANDS,
): string[] {
	return mergeHostCommands(descriptors, locals).map((c) => c.name)
}

/**
 * The kernel's own commands, as descriptors.
 *
 * Built with empty options because only the NAMES are wanted here — a
 * headless path deciding whether `/tasks` is a command it knows does not
 * need a task store to answer that.
 */
export function kernelCommandDescriptors(): readonly SerializableHostCommand[] {
	return kernelHostCommands({}).map(({ handler: _handler, ...rest }) => rest)
}

/** Exact spellings take precedence over case and accent folding. */
export function resolveSlashCommand(
	name: string,
	builtins: readonly SlashCommand[],
	userCommands: readonly UserCommand[],
): { builtin?: SlashCommand; user?: UserCommand } {
	const exactBuiltin = builtins.find((command) => command.name === name)
	if (exactBuiltin) return { builtin: exactBuiltin }
	const exactUser = findUserCommand(userCommands, name)
	if (exactUser) return { user: exactUser }

	const builtin = findSlashCommand(builtins, name)
	if (builtin) return { builtin }
	const user = findSlashCommand(userCommands, name)
	return user ? { user } : {}
}

/**
 * When a submitted line runs if a reply is in progress.
 *
 * `'now'` runs it at once and leaves the reply streaming; `'queue'` keeps the
 * line as typed and runs it after the reply, in order; `null` is not a slash
 * command at all. A skill or a saved prompt command sends a message of its
 * own, so it always waits. A name nobody answers to runs at once, because all
 * it does is say so.
 */
export function slashTiming(
	line: string,
	userCommands: readonly UserCommand[],
	builtins: readonly SlashCommand[] = CLI_LOCAL_COMMANDS,
): 'now' | 'queue' | null {
	const parsed = parseSlash(line)
	if (!parsed) return null
	const { builtin: command, user } = resolveSlashCommand(parsed.name, builtins, userCommands)
	if (command) {
		const { immediate } = command
		const now = typeof immediate === 'function' ? immediate(parsed.args) : immediate === true
		return now ? 'now' : 'queue'
	}
	return user ? 'queue' : 'now'
}

/** Old hyphenated spellings. They run nothing; each names the one new spelling. */
const RENAMED_SLASH: Readonly<Record<string, string>> = {
	'add-dir': '/add dir',
	'release-notes': '/release notes',
	'terminal-setup': '/terminal setup',
}

/** What a first keyword answers when typed alone: the usage of its sub-keyword. */
function keywordUsage(first: string): string | undefined {
	const entry = KEYWORD_COMMANDS.find((candidate) => candidate.first === first)
	if (!entry) return undefined
	const command = CLI_LOCAL_COMMANDS.find((c) => c.name === `${entry.first} ${entry.second}`)
	return command ? `Usage: ${command.help?.usage[0] ?? `/${command.name}`}` : undefined
}

/** Help reads metadata only: even a mutating or unavailable command is safe to inspect. */
function commandHelp(ctx: SlashContext, args: readonly string[]): SlashAction {
	const asked = parseSlash(`/${args.join(' ').replace(/^\//, '')}`)
	const name = asked && asked.args.length === 0 ? asked.name : undefined
	if (
		args.length === 1 &&
		name === 'keys' &&
		!(ctx.builtins ?? CLI_LOCAL_COMMANDS).some((c) => c.name === 'keys')
	) {
		return { kind: 'message', role: 'system', content: keysHelpText() }
	}
	if (!name) {
		return {
			kind: 'message',
			role: 'system',
			content: 'Usage: /help [command]. For example: /help permissions.',
		}
	}
	const { builtin: command, user } = resolveSlashCommand(
		name,
		ctx.builtins ?? CLI_LOCAL_COMMANDS,
		ctx.userCommands,
	)
	if (command) {
		const reason = command.unavailable?.(ctx)
		return {
			kind: 'message',
			role: 'system',
			content: [
				`/${command.name}`,
				command.description,
				'',
				'Usage:',
				...(command.help?.usage ?? [`/${command.name}`]).map((usage) => `  ${usage}`),
				...(command.help?.details?.length ? ['', ...command.help.details] : []),
				...(reason ? ['', `Unavailable: ${reason}`] : []),
			].join('\n'),
		}
	}
	if (user) {
		// Any command takes text after its name; the usage line shows a slot for it when the
		// template names where it goes or the author wrote a hint.
		const acceptsArguments =
			user.argumentHint !== undefined ||
			user.template.includes(ARGUMENTS_TOKEN) ||
			/\$\d/.test(user.template)
		return {
			kind: 'message',
			role: 'system',
			content: [
				`/${user.name}`,
				user.description,
				'',
				...(user.problem
					? []
					: [
							'Usage:',
							`  /${user.name}${acceptsArguments ? ` ${user.argumentHint ?? '[arguments]'}` : ''}`,
							'',
							'Running this command sends its saved prompt to the model.',
						]),
				`${userCommandOrigin(user)}: ${user.path}`,
				...(user.problem ? [`Unavailable: ${user.problem}`] : []),
			].join('\n'),
		}
	}
	const retiredName = retiredSkillNotice(name)
	if (retiredName) return { kind: 'message', role: 'system', content: retiredName }
	return {
		kind: 'message',
		role: 'system',
		content: `Unknown command: /${name}.${didYouMean(name, [
			...(ctx.builtins ?? CLI_LOCAL_COMMANDS).map((c) => c.name),
			...ctx.userCommands.map((c) => c.name),
		])} Use /help to browse available commands.`,
	}
}

/**
 * The commands that are genuinely this host's.
 *
 * A transcript, a picker, a login, an expand — every one is about something
 * the TUI owns and the kernel has no view of. What is NOT here is anything
 * the kernel can answer, which now arrives through the registry instead of
 * being restated in this file.
 */
const CONFIG_USAGE =
	'Usage: /config [sources|limits|triggers|theme|motion|recap|tips] or /config <setting> [value|unset]. List every setting with: namzu config list'

const onOff = { choices: ['on', 'off'] } satisfies SlashArgumentSpec
const onOffList = { choices: [...onOff.choices, 'list'] } satisfies SlashArgumentSpec
const themeArguments = { choices: ['auto', ...THEME_NAMES] } satisfies SlashArgumentSpec
const permissionEffects = { choices: ['allow', 'ask', 'deny'] } satisfies SlashArgumentSpec
const mcpServerArguments: SlashArgumentSpec = { choices: ({ servers }) => servers ?? [] }
const goalOptions = {
	'--confirmed-by': { values: ['record', 'model'], equals: true },
	'--token-budget': { values: [], equals: true },
	'--max-rounds': { values: [], equals: true },
} satisfies SlashArgumentSpec['options']
const scheduleLookupOptions = {
	'--service': { values: [], equals: true },
	'--home': { values: [] },
}
const scheduleLookup: SlashArgumentSpec = {
	options: scheduleLookupOptions,
	next: { options: scheduleLookupOptions },
}
const toggleSettings = ['triggers', 'motion', 'recap', 'tips', 'showTurnDuration']
const configBranches: Readonly<Record<string, SlashArgumentSpec>> = {
	...Object.fromEntries(
		SETTING_DESCRIPTORS.map(({ path }) => [path, { choices: ['unset', 'reset'] }]),
	),
	...Object.fromEntries(toggleSettings.map((name) => [name, onOffList])),
	limits: {
		choices: [...TURN_LIMIT_FIELDS.map(({ name }) => name), 'unlimited'],
		after: Object.fromEntries(
			TURN_LIMIT_FIELDS.map(({ name }) => [name, { choices: ['unlimited'] }]),
		),
	},
	theme: themeArguments,
}

export const CLI_LOCAL_COMMANDS: readonly SlashCommand[] = [
	{
		name: 'setup',
		modelRun: 'never',
		description: 'Check provider installation and access; install optional CLIs or connect.',
		action: () => ({ kind: 'provider-setup' }),
	},
	{
		name: 'config',
		argumentSpec: { choices: ['sources', ...Object.keys(configBranches)], after: configBranches },
		modelRun: 'never',
		immediate: (args) => args.length > 0,
		description: 'View or change model, reasoning, permissions and limits.',
		help: {
			usage: [
				'/config',
				'/config sources',
				'/config limits [tokens|iterations|time] [value]',
				'/config limits unlimited',
				'/config triggers [on|off|list]',
				'/config theme [auto|dark|light|dark-daltonized|light-daltonized|dark-ansi|light-ansi]',
				'/config motion [on|off|list]',
				'/config recap [on|off|list]',
				'/config tips [on|off|list]',
				'/config showTurnDuration [on|off|list]',
				'/config <setting>',
				'/config <setting> <value>',
				'/config <setting> unset',
			],
			details: [
				'/config triggers off stops words in a message (hypermode, "save this as a skill") from acting for that message, in your user config; /config triggers on turns them back on; /config triggers lists what is in force.',
				'/config recap off stops the one-line recap shown when you come back after a few minutes away, in your user config; /config recap on turns it back on.',
				'/config theme picks the colours with a preview, the same as /theme; /config theme light sets one by name.',
				'/config motion on keeps the working line and the composer still, in your user config; /config motion off lets them move again.',
				'/config tips off hides the tip under the working row, in your user config; /config tips on shows it again. The next task still shows.',
				'/config showTurnDuration off leaves out the line that closes a reply with how long it took and when it finished, in your user config; /config showTurnDuration on shows it again.',
				'/config limits.maxIterations shows any setting namzu config lists (its value, default, range and when a change applies); /config limits.maxIterations 30 changes it in your user config; /config limits.maxIterations unset puts the default back. A setting that widens what runs asks first. The same list and checks as namzu config and Desktop Settings.',
			],
		},
		action: (ctx, args) => {
			if (args.length === 0) return { kind: 'settings-picker' }
			if (args[0] === 'limits') return turnLimitsAction(args.slice(1))
			if (args[0] === 'motion') {
				const setting = (args[1] ?? 'list').toLowerCase()
				if (args.length <= 2 && (setting === 'on' || setting === 'off' || setting === 'list'))
					return { kind: 'reduced-motion', setting }
				return { kind: 'message', role: 'system', content: 'Usage: /config motion [on|off|list]' }
			}
			if (args[0] === 'tips') {
				const setting = (args[1] ?? 'list').toLowerCase()
				if (args.length <= 2 && (setting === 'on' || setting === 'off'))
					return { kind: 'spinner-tips', on: setting === 'on' }
				if (args.length <= 2 && setting === 'list') return { kind: 'spinner-tips', on: 'list' }
				return { kind: 'message', role: 'system', content: 'Usage: /config tips [on|off|list]' }
			}
			if (args[0] === 'showTurnDuration') {
				const setting = (args[1] ?? 'list').toLowerCase()
				if (args.length <= 2 && (setting === 'on' || setting === 'off'))
					return { kind: 'turn-duration', on: setting === 'on' }
				if (args.length <= 2 && setting === 'list') return { kind: 'turn-duration', on: 'list' }
				return {
					kind: 'message',
					role: 'system',
					content: 'Usage: /config showTurnDuration [on|off|list]',
				}
			}
			if (args[0] === 'theme') {
				if (args.length === 1) return { kind: 'theme-picker' }
				const setting = parseThemeArgument(args.slice(1))
				if (setting !== undefined) return { kind: 'theme', setting }
				return { kind: 'message', role: 'system', content: THEME_USAGE }
			}
			if (args[0] === 'triggers') {
				const setting = (args[1] ?? 'list').toLowerCase()
				if (args.length <= 2 && (setting === 'on' || setting === 'off' || setting === 'list'))
					return { kind: 'composer-triggers', setting }
				return {
					kind: 'message',
					role: 'system',
					content: 'Usage: /config triggers [on|off|list]',
				}
			}
			if (args[0] === 'recap') {
				const setting = (args[1] ?? 'list').toLowerCase()
				if (args.length <= 2 && (setting === 'on' || setting === 'off' || setting === 'list'))
					return { kind: 'recap-setting', setting }
				return { kind: 'message', role: 'system', content: 'Usage: /config recap [on|off|list]' }
			}
			if (args.join(' ') === 'sources') {
				return { kind: 'message', role: 'system', content: renderConfigDebug(ctx.configDebug) }
			}
			const key = args[0] as string
			if (findSetting(key)) {
				const text = args.slice(1).join(' ')
				if (text === 'unset' || text === 'reset')
					return { kind: 'config-setting', key, clear: true }
				return { kind: 'config-setting', key, ...(text === '' ? {} : { text }) }
			}
			return {
				kind: 'message',
				role: 'system',
				content: key.includes('.')
					? `${unknownSettingMessage(key)}\n${CONFIG_USAGE}`
					: CONFIG_USAGE,
			}
		},
	},
	{
		name: 'recap',
		modelRun: 'confirm',
		description: 'Write a short recap of this conversation now.',
		action: () => ({ kind: 'recap-now' }),
	},
	{
		name: 'btw',
		argumentSpec: {},
		modelRun: 'confirm',
		immediate: true,
		help: {
			usage: ['/btw [question]'],
			details: [
				'Opens a temporary chat with the small model while the main work goes on. Ask follow-up questions in the panel. Esc closes it and discards its messages.',
			],
		},
		description: 'Open a temporary side chat.',
		action: (_ctx, args) => ({ kind: 'side-question', question: args.join(' ') }),
	},
	{
		name: 'plan',
		argumentSpec: {},
		modelRun: 'confirm',
		help: {
			usage: ['/plan', '/plan <description>'],
			details: [
				'Switches this conversation to plan mode, where Namzu reads and plans but changes nothing until you approve the plan. With a description, it is sent as your next message.',
			],
		},
		description: 'Switch to plan mode, optionally with what to plan.',
		action: (ctx, args) => {
			const description = args.join(' ').trim()
			if (ctx.permissions.currentMode().mode === 'plan') {
				return description === ''
					? { kind: 'message', role: 'system', content: 'Already in plan mode.' }
					: { kind: 'prompt', text: description }
			}
			return {
				kind: 'permission-mode',
				mode: 'plan',
				...(description === '' ? {} : { thenPrompt: description }),
			}
		},
	},
	{
		name: 'settings',
		modelRun: 'never',
		immediate: (args) => args.length > 0,
		description: 'View or change model, reasoning and permissions.',
		action: () => ({ kind: 'settings-picker' }),
	},
	{
		name: 'peers',
		argumentSpec: {
			choices: [
				'list',
				'on',
				'off',
				'send',
				'role',
				'allow',
				'deny',
				'remove',
				'rename',
				'add',
				'cancel',
			],
			after: { role: { choices: ['clear'] } },
		},
		modelRun: 'never',
		immediate: true,
		description: 'Your sessions and your other machines: list, message, set roles, allow or deny.',
		help: {
			usage: [
				'/peers [list|on|off]',
				'/peers send <name> <message>',
				'/peers role <name> <text>',
				'/peers role clear <name>',
				'/peers allow <code> | /peers deny <code>',
				'/peers remove <machine> | /peers rename <name> | /peers add <host[:port]>',
				'/peers cancel (withdraw the request this machine is waiting on)',
			],
		},
		action: (_ctx, args) => ({ kind: 'peers', args }),
	},
	{
		name: 'team',
		argumentSpec: { choices: ['tasks', 'stop'] },
		modelRun: 'never',
		immediate: true,
		description: 'List your teammates and what each is on, or stop one.',
		help: { usage: ['/team', '/team tasks', '/team stop <name>'] },
		action: (_ctx, args) => ({ kind: 'team', args }),
	},
	{
		name: 'stop',
		argumentSpec: {},
		modelRun: 'never',
		immediate: true,
		discoverable: false,
		description:
			'Stop one agent, workflow, teammate or background task by its id (the agents screen types this).',
		help: { usage: ['/stop <id>'] },
		action: (_ctx, args) =>
			args.length === 1
				? { kind: 'stop-node', id: args[0] as string }
				: { kind: 'message', role: 'system', content: 'Usage: /stop <id>' },
	},
	{
		name: 'tell',
		argumentSpec: {},
		modelRun: 'never',
		immediate: true,
		discoverable: false,
		description: 'Send a line to one agent or teammate by its id (the agents screen types this).',
		help: { usage: ['/tell <id> <message>'] },
		action: (_ctx, args) =>
			args.length >= 2
				? { kind: 'tell-node', id: args[0] as string, text: args.slice(1).join(' ') }
				: { kind: 'message', role: 'system', content: 'Usage: /tell <id> <message>' },
	},
	{
		name: 'workflows',
		modelRun: 'run',
		immediate: true,
		description: 'List this conversation’s workflows and open one.',
		help: { usage: ['/workflows'] },
		action: () => ({ kind: 'workflows' }),
	},
	{
		name: 'goal',
		argumentSpec: {
			choices: ['status', 'set', 'edit', 'pause', 'resume', 'clear'],
			options: goalOptions,
			after: { set: { options: goalOptions } },
		},
		modelRun: byForm('confirm', (args) =>
			args.length === 0 || (args.length === 1 && (args[0] === 'set' || args[0] === 'edit'))
				? 'never'
				: args.length === 1 && args[0] === 'status'
					? 'run'
					: 'confirm',
		),
		immediate: true,
		description: 'Manage this conversation’s goal and automatic continuation.',
		help: {
			usage: [
				'/goal',
				'/goal status',
				'/goal set [objective]',
				'/goal edit [objective]',
				'/goal pause|resume|clear',
			],
			details: [
				'Set and edit open an editor when no objective is supplied. Direct /goal <objective> also creates a goal.',
				'Creating or resuming a goal enables automatic work. Pausing or clearing stops future automatic replies.',
			],
		},
		action: (_ctx, args) => {
			if (args.length === 0) return { kind: 'goal-picker' }
			if (args.length === 1 && args[0] === 'status') {
				return { kind: 'host-command', name: 'goal', args: [] }
			}
			if (args.length === 1 && (args[0] === 'set' || args[0] === 'edit')) {
				return { kind: 'goal-editor', edit: args[0] === 'edit' }
			}
			return { kind: 'host-command', name: 'goal', args }
		},
	},
	{
		name: 'schedule',
		argumentSpec: {
			choices: ['list', 'help', 'confirm', 'pause', 'resume', 'run', 'remove', 'add'],
			after: {
				confirm: scheduleLookup,
				pause: scheduleLookup,
				resume: scheduleLookup,
				run: scheduleLookup,
				remove: scheduleLookup,
			},
		},
		modelRun: byForm('confirm', (args) =>
			args.length === 0 || args[0] === 'list' ? 'run' : 'confirm',
		),
		immediate: true,
		description: 'Scheduled jobs that run while namzu is closed: list, confirm, pause, run, add.',
		help: {
			usage: [
				'/schedule',
				'/schedule confirm|pause|resume|run|remove <job>',
				'/schedule add <name> "<when>" <read-only|edit-in-folder> <prompt…>',
			],
			details: [
				'A run waiting for your approval is answered with /resume of its conversation in its folder.',
				'The scheduler itself is installed with `namzu schedule service install`.',
			],
		},
		action: (_ctx, args) => ({ kind: 'host-command', name: 'schedule', args }),
	},
	{
		name: 'browser',
		argumentSpec: { choices: ['profile'] },
		modelRun: 'never',
		immediate: (args) => args.length === 0,
		description:
			'The browser this conversation drives: engine, profile, site rules; switch profile.',
		help: {
			usage: ['/browser', '/browser profile <name>'],
			details: [
				'A profile holds your sign-ins; sign in once with `namzu browser login <profile> <url>`.',
				'Site rules come from `browser.sites` in your config.',
			],
		},
		action: (_ctx, args) => ({ kind: 'browser', args }),
	},
	{
		name: 'loop',
		argumentSpec: { choices: ['list', 'stop'], after: { stop: { choices: ['all'] } } },
		modelRun: byForm('confirm', (args) => (args[0] === 'list' ? 'run' : 'confirm')),
		immediate: true,
		description: 'Re-send a prompt on an interval, between replies.',
		help: {
			usage: ['/loop <interval> <prompt or /command>', '/loop list', '/loop stop <id>|all'],
			details: [
				'5m, 1h, or a five-field cron expression. Fires once when idle, never once per missed interval; expires after 7 days.',
			],
		},
		action: (_ctx, args) => ({ kind: 'host-command', name: 'loop', args }),
	},
	{
		name: 'help',
		argumentSpec: { choices: ({ commands }) => ['keys', ...(commands ?? [])] },
		modelRun: 'run',
		immediate: true,
		description: 'Browse commands, or show usage with /help <command>.',
		help: {
			usage: ['/help', '/help <command>', '/help keys'],
			details: [
				'Without a name, opens the command menu. With a name, shows help without running the command. `/help keys` lists the keyboard shortcuts.',
			],
		},
		action: (ctx, args) => {
			if (args.length > 0) return commandHelp(ctx, args)
			// Reads what this session OFFERS, not a module constant. A command the
			// kernel registered and `/help` did not list is a command nobody
			// discovers. Refused command files remain rows with their reason; App
			// refuses those rows instead of silently invoking a same-named builtin.
			return {
				kind: 'command-picker',
				commands: [
					...(ctx.builtins ?? CLI_LOCAL_COMMANDS)
						.filter((command) => command.discoverable !== false)
						.map((command) => ({
							name: command.name,
							description: command.description,
							...(command.unavailable?.(ctx) ? { problem: command.unavailable(ctx) } : {}),
						})),
					...ctx.userCommands.map((command) => ({
						name: command.name,
						description: command.description,
						...(command.problem ? { problem: command.problem } : {}),
					})),
				],
			}
		},
	},
	{
		name: 'feedback',
		argumentSpec: { choices: ['good', 'bad'] },
		modelRun: 'never',
		immediate: true,
		help: { usage: ['/feedback', '/feedback good|bad [note]'] },
		unavailable: (ctx) =>
			ctx.lastAssistantMessageId()
				? undefined
				: 'Nothing to rate yet. Wait for an assistant answer.',
		description: 'Rate the last answer; choose good/bad or add an optional note.',
		action: (ctx, args) => {
			if (args.length === 0) {
				const messageId = ctx.lastAssistantMessageId()
				return messageId
					? { kind: 'feedback-picker', messageId }
					: {
							kind: 'message',
							role: 'system',
							content: 'Nothing to rate yet — /feedback applies to the last answer in this reply.',
						}
			}
			const [rating, ...rest] = args
			if (rating !== 'good' && rating !== 'bad') {
				return {
					kind: 'message',
					role: 'system',
					content: 'Usage: /feedback good|bad [note]',
				}
			}

			// Refused rather than recorded against something invented. A
			// feedback row is read later to answer "which answers were bad";
			// one pointing at a message that does not exist cannot be traced
			// back to what was said, and is indistinguishable from a real one.
			const messageId = ctx.lastAssistantMessageId()
			if (!messageId) {
				return {
					kind: 'message',
					role: 'system',
					content: 'Nothing to rate yet — /feedback applies to the last answer in this reply.',
				}
			}

			const note = rest.join(' ').trim()
			return { kind: 'feedback', rating, messageId, ...(note ? { note } : {}) }
		},
	},
	{
		name: 'clear',
		modelRun: 'confirm',
		// Changes which conversation is open, so it never runs over a reply: it is
		// kept as typed and runs, with its guards met, when the reply has ended.
		description: 'Clear the terminal and start a fresh conversation.',
		action: () => ({ kind: 'new-conversation', clearScreen: true }),
	},
	{
		name: 'new',
		modelRun: 'confirm',
		// Changes which conversation is open, so it never runs over a reply: it is
		// kept as typed and runs, with its guards met, when the reply has ended.
		description: 'Start a fresh conversation without clearing the terminal.',
		action: () => ({ kind: 'new-conversation', clearScreen: false }),
	},
	{
		name: 'archive',
		modelRun: 'never',
		description: 'Archive this conversation and exit after confirmation.',
		action: () => ({ kind: 'archive-picker' }),
	},
	{
		name: 'unarchive',
		modelRun: 'never',
		description: 'Restore an archived conversation in this project.',
		action: () => ({ kind: 'unarchive' }),
	},
	{
		name: 'exit',
		modelRun: 'never',
		immediate: true,
		description: 'Exit namzu.',
		action: () => ({ kind: 'exit' }),
	},
	{
		name: 'rename',
		argumentSpec: { choices: ['clear'] },
		modelRun: byForm('confirm', (args) => (args.length === 0 ? 'never' : 'confirm')),
		immediate: true,
		help: { usage: ['/rename [name]', '/rename clear'] },
		description:
			'Rename this conversation; with no name the small model names it from what was said so far (an editor opens when it cannot). /rename clear removes the saved name.',
		action: renameConversationAction,
	},
	{
		name: 'branch',
		argumentSpec: {},
		modelRun: 'confirm',
		description: 'Create a branch of the current conversation at this point',
		help: {
			usage: ['/branch [name]'],
			details: [
				'This screen continues in the copy; the original is unchanged and stays in /resume.',
			],
		},
		action: (_ctx, args) => {
			const title = args.join(' ').trim()
			return title ? { kind: 'fork', title } : { kind: 'fork' }
		},
	},
	{
		// Today the same copy as /branch. The name is kept for copying the
		// conversation into a new background session, which will replace this.
		name: 'fork',
		argumentSpec: {},
		modelRun: 'confirm',
		// Changes which conversation is open, so it never runs over a reply: it is
		// kept as typed and runs, with its guards met, when the reply has ended.
		description: 'Continue in a copy, leaving the original unchanged.',
		action: () => ({ kind: 'fork' }),
	},
	{
		name: 'worktree',
		argumentSpec: { choices: ['list', 'create', 'fork', 'resume'] },
		modelRun: 'confirm',
		help: {
			usage: ['/worktree [list|create [name]|fork [name]|resume <name>]'],
		},
		description: 'List or create separate Git checkouts; fork this conversation into one.',
		action: (_ctx, args) => ({ kind: 'worktree', args }),
	},
	{
		name: 'add dir',
		argumentSpec: {},
		modelRun: 'never',
		immediate: (args) => args.length > 0,
		help: {
			usage: ['/add dir [path]'],
			details: ['Without a path, lists added directories. Paths may contain spaces.'],
		},
		description:
			'Let the file tools reach another directory in this conversation: /add dir <path>. Alone, list them.',
		action: (ctx, args) => {
			const path = args.join(' ').trim()
			if (path.length === 0) {
				const dirs = ctx.directories?.() ?? []
				return {
					kind: 'message',
					role: 'system',
					content:
						dirs.length === 0
							? 'No added directories. The file tools reach the working directory without asking; a path elsewhere is asked about call by call (refused inside the sandbox). /add dir <path> adds one for this conversation, after asking when it is outside the working directory; `additionalDirectories` in the config file adds one for every session.'
							: `Added directories (reachable by absolute path, bound into the sandbox):\n${dirs.map((d) => `  ${d}`).join('\n')}`,
				}
			}
			return { kind: 'add-dir', path }
		},
	},
	{
		name: 'rewind',
		modelRun: 'confirm',
		help: {
			usage: ['/rewind'],
			details: [
				'Pick an earlier prompt, then restore the files, the conversation, or both to the point before it, or summarize around it. Restoring the conversation continues in a new branch; the original stays in /resume. Pressing Esc twice on an empty message does the same.',
			],
		},
		description: 'Restore the code and/or conversation to a previous point.',
		action: () => ({ kind: 'rewind' }),
	},
	{
		name: 'undo',
		modelRun: 'confirm',
		help: { usage: ['/undo'], details: ['Same as /rewind.'] },
		description: 'Same as /rewind.',
		action: () => ({ kind: 'rewind' }),
	},
	{
		name: 'checkpoint',
		modelRun: 'confirm',
		help: { usage: ['/checkpoint'], details: ['Same as /rewind.'] },
		description: 'Same as /rewind.',
		action: () => ({ kind: 'rewind' }),
	},
	{
		name: 'restore',
		argumentSpec: {},
		modelRun: 'confirm',
		help: {
			usage: ['/restore [number]'],
			details: ['Run /restore to list restore points before choosing one.'],
		},
		description:
			'Put files back to how they were before a reply: /restore lists the restore points, /restore N restores.',
		action: (_ctx, args) => {
			const raw = args[0]?.trim()
			if (!raw) return { kind: 'restore' }
			const turn = Number.parseInt(raw, 10)
			if (!Number.isInteger(turn) || turn < 1 || String(turn) !== raw) {
				return {
					kind: 'message',
					role: 'system',
					content: `/restore takes a number from the list: /restore 3. Not: ${raw}`,
				}
			}
			return { kind: 'restore', turn }
		},
	},
	{
		name: 'memory',
		argumentSpec: {
			choices: ['show', 'list', 'delete', 'tidy', 'add', 'import-notes', '--user'],
			after: {
				'--user': { choices: ['add'] },
				add: { options: { '--type': { values: MEMORY_TYPES } } },
				delete: { choices: ['--recorded', '--all'] },
			},
		},
		modelRun: byForm('confirm', (args) =>
			args.length === 0
				? 'never'
				: args.length === 1 && (args[0] === 'show' || args[0] === 'list')
					? 'run'
					: 'confirm',
		),
		help: {
			usage: [
				'/memory',
				'/memory show|list',
				'/memory delete <name>',
				'/memory delete --recorded',
				'/memory delete --all',
				'/memory tidy',
				'/memory add [--type user|feedback|project|reference] <text>',
				'/memory --user add <text>',
				'/memory import-notes',
			],
			details: [
				'/memory opens every stored memory of this project: pick one to read or delete it, delete all those turns recorded on their own, or delete them all. /memory delete <name> asks before deleting one memory; /memory delete --recorded asks before deleting all that turns recorded; /memory delete --all asks before deleting every one. The curated MEMORY.md and USER.md are never deleted here.',
				'A memory a turn recorded that Namzu has not recalled for 21 days (memory.retireAfterDays) is retired on its own when you are away; one a refused request carried is set aside. Both stay on disk, are marked in the list, and Restore in the memory brings them back. /memory tidy retires what is due now and says what it did; it never deletes. To save a note that reads tidy, use /memory add tidy.',
				'Show and list print stored and curated memory, with what turns recorded on their own in a section of its own. Add saves a typed memory file for this project (type project unless --type says otherwise); --user appends a note to the curated file for all projects.',
				'Direct /memory <text> also saves a project note. To save a reserved word as a note, use /memory add show.',
				'import-notes copies every top-level bullet of the project’s curated MEMORY.md, where #note used to append, into typed memory files, skipping any already stored. The curated file is never changed; delete bullets from it yourself.',
			],
		},
		description: 'See and delete memory, or save one: /memory add <text>.',
		action: (_ctx, args) => {
			const user = args[0] === '--user'
			const memoryArgs = user ? args.slice(1) : args
			const text = memoryArgs.join(' ').trim()
			// Reserve standalone inspection words while retaining multiword facts.
			if (text.length === 0 && !user) return { kind: 'manage-memory' }
			if (!user && text.toLowerCase() === 'tidy') return { kind: 'tidy-memory' }
			if (text.length === 0 || ['show', 'list'].includes(text.toLowerCase())) {
				return { kind: 'show-memory' }
			}
			if (!user && memoryArgs[0]?.toLowerCase() === 'delete') {
				const target = memoryArgs.slice(1).join(' ').trim()
				if (target === '--recorded') return { kind: 'manage-memory', recorded: true }
				if (target === '--all') return { kind: 'manage-memory', all: true }
				if (target.length === 0 || target.startsWith('--')) {
					return {
						kind: 'message',
						role: 'system',
						content:
							'Usage: /memory delete <name>, /memory delete --recorded or /memory delete --all. /memory lists them.',
					}
				}
				return { kind: 'manage-memory', target }
			}
			if (text.toLowerCase() === 'import-notes') {
				if (user) {
					return {
						kind: 'message',
						role: 'system',
						content:
							'import-notes copies project notes; the curated file for all projects stays as it is.',
					}
				}
				return { kind: 'import-notes' }
			}
			if (memoryArgs[0]?.toLowerCase() === 'add') {
				let rest = memoryArgs.slice(1)
				let memoryType: MemoryType | undefined
				if (rest[0] === '--type') {
					const requested = rest[1]?.toLowerCase()
					if (!isMemoryType(requested) || user) {
						return {
							kind: 'message',
							role: 'system',
							content: user
								? '--type applies to project memories; /memory --user add appends to the curated file for all projects.'
								: 'Usage: /memory add --type user|feedback|project|reference <text>.',
						}
					}
					memoryType = requested
					rest = rest.slice(2)
				}
				const fact = rest.join(' ').trim()
				if (fact.length === 0) {
					return {
						kind: 'message',
						role: 'system',
						content:
							'Usage: /memory add <text> or /memory --user add <text>. /memory show displays saved memory.',
					}
				}
				return {
					kind: 'remember',
					text: fact,
					scope: user ? 'user' : 'project',
					...(memoryType ? { memoryType } : {}),
				}
			}
			return { kind: 'remember', text, scope: user ? 'user' : 'project' }
		},
	},
	{
		name: 'skills',
		argumentSpec: {
			choices: ({ skills }) => ['list', 'new', 'save', ...(skills ?? [])],
			after: { save: onOff },
		},
		modelRun: byForm('confirm', (args) =>
			args.length === 0 ? 'never' : args.length === 1 && args[0] === 'list' ? 'run' : 'confirm',
		),
		// The list, the picker, and the two commands that compose a turn of their own and
		// queue themselves behind the running reply; only naming a skill to activate
		// changes what the conversation is told, so only that waits.
		immediate: (args) =>
			args.length === 0 || ['list', 'new', 'save'].includes(args[0]?.toLowerCase() ?? ''),
		help: {
			usage: [
				'/skills',
				'/skills list',
				'/skills new [what it should do]',
				'/skills save [name]',
				'/skills save off|on',
				'/skills <name>',
			],
			details: [
				'/skills opens the skills screen: Space changes the selected skill (on, name-only, user-only, off), / searches, t sorts by listing cost, Esc saves the changes for this project and closes. name-only tells the model the skill exists without its description; user-only keeps it from the model while /<name> still runs it; off hides it from both. To activate a skill for this conversation use /<name> or /skills <name>.',
				'/skills new starts the skill-creator interview; the model drafts a SKILL.md and nothing is saved until you choose where on its confirmation screen.',
				'/skills save turns what this conversation just did into a skill, generalised and without secrets or tool output, ending on the same confirmation screen.',
				'To add a skill from a file or folder, or to remove one, run `namzu skills add`, `namzu skills create` or `namzu skills remove` in a terminal.',
				'/skills save off stops the proposal printed after a multi-step task, in your user config; /skills save on turns it back on.',
			],
		},
		description:
			'Turn skills on, name-only, user-only or off for this project; /skills <name> activates one, /skills new makes one.',
		action: (_ctx, args) => {
			const choice = args.join(' ').trim()
			if (choice.length === 0) return { kind: 'skills-manager' }
			if (choice.toLowerCase() === 'list') return { kind: 'list-skills' }
			if (args[0]?.toLowerCase() === 'new')
				return { kind: 'new-skill', idea: args.slice(1).join(' ').trim() }
			if (args[0]?.toLowerCase() === 'save') {
				const rest = args.slice(1).join(' ').trim()
				const word = rest.toLowerCase()
				if (word === 'off' || word === 'on') return { kind: 'skill-suggestions', on: word === 'on' }
				if (rest.length === 0) return { kind: 'save-skill' }
				if (!SKILL_NAME_PATTERN.test(rest) || rest.length > SKILL_NAME_MAX_CHARS) {
					return {
						kind: 'message',
						role: 'system',
						content: `"${rest}" is not a skill name: use lowercase letters, digits and single hyphens, at most ${SKILL_NAME_MAX_CHARS} characters (/skills save release-notes).`,
					}
				}
				return { kind: 'save-skill', name: rest }
			}
			return { kind: 'load-skill', name: choice }
		},
	},
	{
		name: 'plugin',
		argumentSpec: { choices: ['list'] },
		modelRun: 'never',
		immediate: true,
		description: 'See tool servers, plugins and skills, their errors and use.',
		help: {
			usage: ['/plugin', '/plugin list', '/plugin <name>'],
			details: [
				'One screen with three tabs: Installed (tool servers, plugins and skills), Errors (what failed to load) and Stats (what each skill costs the listing and how often it ran). ←/→ switch tabs and Esc closes. Space turns the selected plugin on or off for this conversation; Enter opens a row, and a plugin there can also be kept enabled or disabled after restart. Changes wait until the current reply has finished. Plugin loading must first be enabled in configuration. /plugins is the same command.',
			],
		},
		action: (_ctx, args) =>
			args.length > 1
				? {
						kind: 'message',
						role: 'system',
						content: 'Usage: /plugin [list|name]',
					}
				: {
						kind: 'plugins',
						list: args[0] === 'list',
						...(args[0] && args[0] !== 'list' ? { name: args[0] } : {}),
					},
	},
	{
		name: 'plugins',
		argumentSpec: { choices: ['list'] },
		modelRun: 'never',
		immediate: true,
		description: 'Same as /plugin.',
		help: {
			usage: ['/plugins', '/plugins list', '/plugins <name>'],
			details: [
				'Choose a plugin to inspect its contributions or turn it on or off for this conversation. Changes wait until the current reply has finished. Use Keep enabled/disabled after restart to remember its state for future conversations and model switches. Plugin loading must first be enabled in configuration.',
			],
		},
		action: (_ctx, args) =>
			args.length > 1
				? {
						kind: 'message',
						role: 'system',
						content: 'Usage: /plugins [list|name]',
					}
				: {
						kind: 'plugins',
						list: args[0] === 'list',
						...(args[0] && args[0] !== 'list' ? { name: args[0] } : {}),
					},
	},
	{
		name: 'resume',
		argumentSpec: {},
		modelRun: 'confirm',
		// Changes which conversation is open, so it never runs over a reply: it is
		// kept as typed and runs, with its guards met, when the reply has ended.
		help: { usage: ['/resume', '/resume <session id or search words>'] },
		description: 'Continue a paused reply, or resume a past conversation.',
		action: (_ctx, args) => {
			const joined = args.join(' ').trim()
			// One pair of surrounding quotes is not part of the search.
			const query = /^(["']).*\1$/.test(joined) ? joined.slice(1, -1).trim() : joined
			return query.length > 0 ? { kind: 'resume', query } : { kind: 'resume' }
		},
	},
	{
		name: 'abandon',
		argumentSpec: {},
		modelRun: 'confirm',
		immediate: true,
		description: 'Close a paused or stopped reply without resuming it.',
		help: { usage: ['/abandon [reason]'] },
		action: (_ctx, args) => ({
			kind: 'abandon',
			reason: args.join(' ').trim() || 'Abandoned by the operator with /abandon.',
		}),
	},
	{
		name: 'model',
		argumentSpec: { choices: 'models' },
		modelRun: byForm('confirm', (args) => (args.length === 0 ? 'never' : 'confirm')),
		immediate: true,
		description: 'Choose a model, or change providers.',
		help: {
			usage: ['/model', '/model <model-or-provider/model>'],
			details: [
				'Pass a model ID to change only this conversation, without a model request. Without an ID, open the searchable picker; press / to search names starting with a reserved shortcut.',
				'Press p in the model picker to change providers. Normal selections are saved for future launches; temporary credentials keep the selection in this conversation.',
			],
		},
		action: () => ({ kind: 'repick' }),
	},
	{
		name: 'login',
		argumentSpec: {},
		modelRun: 'never',
		description: 'Sign in with a Claude or Codex subscription.',
		help: {
			usage: ['/login', '/login <callback-address-or-code>'],
			details: [
				'Start sign-in with /login, then paste the callback address or code when requested.',
			],
		},
		action: (_ctx, args) =>
			isCompletionArgument(args)
				? { kind: 'login', pasted: args.join(' ').trim() }
				: { kind: 'login' },
	},
	{
		name: 'auth',
		argumentSpec: { choices: ['add'] },
		modelRun: 'never',
		description: 'Choose the account this conversation uses, or add one.',
		help: {
			usage: ['/auth', '/auth add', '/auth <account>'],
			details: [
				'Opens the accounts you can use, last used first. The one you pick is used from the next reply, in this conversation only.',
				'Type a name after /auth to switch straight to that account. /auth add adds a Codex sign-in or an API key.',
			],
		},
		action: (_ctx, args) => {
			const word = args.join(' ').trim()
			if (word.length === 0) return { kind: 'auth' }
			if (word.toLowerCase() === 'add') return { kind: 'auth', add: true }
			return { kind: 'auth', name: word }
		},
	},
	{
		name: 'logout',
		argumentSpec: {
			choices: ['all', ...ALL_PROVIDER_IDS.map(apiKeyLogoutWord).filter(apiKeyLogoutTarget)],
		},
		modelRun: 'never',
		help: { usage: ['/logout [claude|codex|gemini|all]'] },
		description: 'Remove a Namzu-owned credential: /logout [claude|codex|gemini|<provider>|all].',
		action: (_ctx, args) => {
			const target = args.join(' ').trim().toLowerCase()
			if (target.length === 0) return { kind: 'logout' }
			if (target === 'claude' || target === 'anthropic') {
				return { kind: 'logout', target: 'anthropic' }
			}
			if (target === 'codex' || target === 'chatgpt') return { kind: 'logout', target: 'codex' }
			if (target === 'gemini' || target === 'google') return { kind: 'logout', target: 'google' }
			if (target === 'all') return { kind: 'logout', target: 'all' }
			const keyTarget = apiKeyLogoutTarget(target)
			if (keyTarget) return { kind: 'logout', target: keyTarget }
			return {
				kind: 'message',
				role: 'system',
				content: 'Usage: /logout [claude|codex|gemini|<provider>|all]',
			}
		},
	},
	{
		name: 'cost',
		argumentSpec: { choices: ['details', 'days'] },
		modelRun: 'run',
		immediate: true,
		help: { usage: ['/cost [details]', '/cost days [n]'] },
		description: 'Show usage and cost for the latest reply and this conversation.',
		action: (ctx, args) => {
			if (args[0]?.toLowerCase() === 'days') {
				const days = parseSpendDays(args.slice(1))
				return days === undefined
					? {
							kind: 'message',
							role: 'system',
							content: `Usage: /cost days [n]  (n is 1 to ${MAX_SPEND_DAYS}, default ${DEFAULT_SPEND_DAYS})`,
						}
					: { kind: 'spend', days }
			}
			return reportCommand('cost', args, (details) =>
				renderCost(ctx.usage, ctx.compaction, details, ctx.sessionSpend ?? null),
			)
		},
	},
	{
		name: 'vim',
		argumentSpec: onOff,
		modelRun: 'confirm',
		immediate: true,
		help: {
			usage: ['/vim [on|off]'],
			details: [
				'Switches the message box between the usual keys and vim keys, and saves the choice in your user config (tui.editorMode). With vim on the box starts in insert mode; Esc goes to normal mode, i, a, o and the other insert keys come back, and v starts a selection. Enter still sends in insert and normal mode.',
			],
		},
		description: 'Switch the message box between the usual keys and vim keys.',
		action: (_ctx, args) => {
			const mode = parseVimArgument(args)
			return mode === undefined
				? { kind: 'message', role: 'system', content: VIM_USAGE }
				: { kind: 'editor-mode', mode }
		},
	},
	{
		name: 'tui',
		argumentSpec: { choices: ['default', 'fullscreen'] },
		modelRun: byForm('confirm', (args) => (args.length === 0 ? 'run' : 'confirm')),
		immediate: true,
		help: {
			usage: ['/tui [default|fullscreen]'],
			details: [
				'Run /tui to see which screen Namzu is using. /tui fullscreen or /tui default saves your choice for the next start and forgets any failed fullscreen starts recorded on this machine. NAMZU_FULLSCREEN in the environment wins over it.',
			],
		},
		description: 'Choose the screen: /tui [default|fullscreen].',
		action: (_ctx, args) => ({ kind: 'message', role: 'system', content: tuiCommandText(args) }),
	},
	{
		name: 'terminal setup',
		modelRun: 'never',
		immediate: true,
		help: {
			usage: ['/terminal setup'],
			details: [
				'Sets up Shift+Enter for a new line in the terminal Namzu runs in: VS Code, Cursor, Windsurf, Zed and Alacritty get a key binding (Terminal.app gets Option+Enter), and any file it changes is copied to a .bak file first. Other terminals are told what to do. It runs only when you type it.',
			],
		},
		description: 'Set up Shift+Enter for new lines in this terminal.',
		action: (_ctx, args) =>
			args.length === 0
				? { kind: 'message', role: 'system', content: terminalSetupText() }
				: { kind: 'message', role: 'system', content: 'Usage: /terminal setup' },
	},
	{
		name: 'keybindings',
		modelRun: 'never',
		immediate: true,
		help: {
			usage: ['/keybindings'],
			details: [
				'Opens your keyboard shortcuts file in your editor (VISUAL or EDITOR), creating it with a commented starting point when it is missing. Saving the file applies the change at once. /help keys lists the keys now in force.',
			],
		},
		description: 'Open your keyboard shortcuts file.',
		action: (_ctx, args) =>
			args.length === 0
				? { kind: 'keybindings' }
				: { kind: 'message', role: 'system', content: 'Usage: /keybindings' },
	},
	{
		name: 'doctor',
		modelRun: 'run',
		immediate: true,
		help: { usage: ['/doctor'] },
		description: 'Check that Namzu, its providers and the sandbox are working.',
		action: (_ctx, args) =>
			args.length === 0
				? { kind: 'doctor' }
				: { kind: 'message', role: 'system', content: 'Usage: /doctor' },
	},
	{
		name: 'tasks',
		argumentSpec: { choices: ['list'] },
		modelRun: byForm('run', (args) => (args.length === 1 && args[0] === 'list' ? 'run' : 'never')),
		immediate: true,
		description: 'View and manage everything running in the background',
		help: { usage: ['/tasks', '/tasks list'] },
		action: (ctx, args) =>
			args.length === 0
				? { kind: 'tasks' }
				: args.length === 1 && args[0] === 'list'
					? {
							kind: 'message',
							role: 'system',
							content: renderBackgroundTasks(ctx.jobs(), ctx.timers?.() ?? []),
						}
					: { kind: 'message', role: 'system', content: 'Usage: /tasks [list]' },
	},
	{
		// The same dialog under its second name; only /tasks is listed.
		name: 'bashes',
		argumentSpec: { choices: ['list'] },
		modelRun: 'run',
		immediate: true,
		description: 'View and manage everything running in the background',
		discoverable: false,
		help: { usage: ['/bashes', '/bashes list'] },
		action: (ctx, args) =>
			args.length === 0
				? { kind: 'tasks' }
				: args.length === 1 && args[0] === 'list'
					? {
							kind: 'message',
							role: 'system',
							content: renderBackgroundTasks(ctx.jobs(), ctx.timers?.() ?? []),
						}
					: { kind: 'message', role: 'system', content: 'Usage: /bashes [list]' },
	},
	{
		name: 'release notes',
		argumentSpec: {},
		modelRun: 'run',
		immediate: true,
		help: { usage: ['/release notes [version]'] },
		description: 'Show what changed in the version that is running: /release notes [version].',
		action: (_ctx, args) => ({
			kind: 'message',
			role: 'system',
			content: renderReleaseNotes(readChangelog(), args[0]?.trim() || undefined),
		}),
	},
	{
		name: 'hooks',
		modelRun: 'run',
		immediate: true,
		description: 'List every hook this conversation runs, and where it came from.',
		action: (ctx) => ({
			kind: 'message',
			role: 'system',
			content: renderHooks(ctx.hooks?.(), ctx.hooksView?.()),
		}),
	},
	{
		name: 'context',
		argumentSpec: { choices: ['details', 'all'] },
		modelRun: 'run',
		// Pure information, read from state a reply only replaces when it ends.
		immediate: true,
		help: { usage: ['/context [details]'] },
		description: 'Show where the context goes, as a grid.',
		action: (ctx, args) => {
			// `all` is accepted for people who type it; the full lists are always shown.
			const option = args.join(' ').trim().toLowerCase()
			if (option !== '' && option !== 'details' && option !== 'all')
				return { kind: 'message', role: 'system', content: 'Usage: /context [details]' }
			return { kind: 'context', details: option === 'details' }
		},
	},
	{
		name: 'review',
		argumentSpec: {},
		modelRun: 'confirm',
		help: {
			usage: ['/review [instructions]'],
			details: [
				'Without instructions, opens the review target menu. Starting a review uses the selected model.',
			],
		},
		description: 'Choose a review target, or provide custom instructions: /review [instructions].',
		action: (_ctx, args) => {
			const instructions = args.join(' ').trim()
			return instructions ? { kind: 'review', instructions } : { kind: 'review' }
		},
	},
	{
		name: 'mcp',
		argumentSpec: {
			choices: ['tools', 'details', 'prompts', 'prompt', 'resources', 'resource'],
			after: {
				prompts: mcpServerArguments,
				prompt: mcpServerArguments,
				resources: mcpServerArguments,
				resource: mcpServerArguments,
			},
		},
		modelRun: byForm('run', (args) =>
			['prompts', 'prompt', 'resources', 'resource'].includes(args[0] ?? '') ? 'confirm' : 'run',
		),
		immediate: (args) => !['prompts', 'prompt', 'resources', 'resource'].includes(args[0] ?? ''),
		help: {
			usage: [
				'/mcp [tools|details]',
				'/mcp prompts [server]',
				'/mcp prompt <server> <name> [argument=value ...]',
				'/mcp resources [server]',
				'/mcp resource <server> <uri>',
			],
		},
		description: 'Show tool servers, choose a prompt or attach a resource.',
		action: (ctx, args) =>
			['prompts', 'prompt', 'resources', 'resource'].includes(args[0] ?? '')
				? { kind: 'mcp-person', args }
				: reportCommand(
						'mcp',
						args,
						(details) => renderMcp(ctx.mcp(), details, ctx.columns),
						'tools',
					),
	},
	{
		name: 'diff',
		modelRun: 'run',
		immediate: true,
		description: 'Show what is uncommitted in this working tree.',
		action: () => ({ kind: 'diff' }),
	},
	{
		name: 'compact',
		argumentSpec: {},
		modelRun: 'confirm',
		description: 'Summarise older messages to free up context.',
		help: {
			usage: ['/compact [what to keep]'],
			details: [
				'Summarising condenses older messages.',
				'Text after the command says what the summary must keep, and uses a model call.',
			],
		},
		action: (_ctx, args) => {
			const instructions = args.join(' ').trim()
			return instructions.length > 0 ? { kind: 'compact', instructions } : { kind: 'compact' }
		},
	},
	{
		name: 'autocompact',
		argumentSpec: { choices: ['on', 'off', 'auto'] },
		modelRun: 'confirm',
		immediate: true,
		description:
			'Turn automatic compaction on or off, or set its size: /autocompact [on|off|auto|<tokens>].',
		help: {
			usage: ['/autocompact [on|off|auto|<tokens>]'],
			details: [
				'With nothing after it, says whether automatic compaction is on and where it starts.',
				'off stops the compaction the context size starts; /compact still works, and a prompt the provider refuses as too large is shortened once and retried. A size such as 200k turns it on at that many tokens. auto goes back to the saved settings. Affects this conversation only; the saved choice is compaction.autoCompact.',
			],
		},
		action: (_ctx, args) => ({ kind: 'autocompact', args }),
	},
	{
		name: 'copy',
		argumentSpec: {},
		modelRun: 'run',
		// Opens a picker over the latest finished answer; kept as typed and run when
		// the reply has ended, like the commands that change the conversation.
		help: { usage: ['/copy', '/copy <n>'] },
		description: 'Copy the latest answer, a code block or a quote: /copy 2 for the one before.',
		action: (_ctx, args) => {
			if (args.length === 0) return { kind: 'copy' }
			const nth = args.length === 1 && /^\d+$/.test(args[0] ?? '') ? Number(args[0]) : 0
			if (!Number.isSafeInteger(nth) || nth < 1)
				return {
					kind: 'message',
					role: 'system',
					content: 'Usage: /copy [n]  (n is 1 for the latest answer, 2 for the one before)',
				}
			return nth === 1 ? { kind: 'copy' } : { kind: 'copy', nth }
		},
	},
	{
		name: 'raw',
		argumentSpec: onOff,
		modelRun: 'confirm',
		immediate: true,
		help: { usage: ['/raw [on|off]'] },
		description: 'Toggle copy-friendly plain transcript rendering: /raw [on|off].',
		action: (_ctx, args) => {
			const choice = args.join(' ').trim().toLowerCase()
			if (choice.length === 0) return { kind: 'raw', enabled: 'toggle' }
			if (choice === 'on') return { kind: 'raw', enabled: true }
			if (choice === 'off') return { kind: 'raw', enabled: false }
			return {
				kind: 'message',
				role: 'system',
				content: 'Usage: /raw [on|off]',
			}
		},
	},
	{
		name: 'export',
		argumentSpec: {},
		modelRun: 'confirm',
		help: {
			usage: ['/export [path]'],
			details: [
				'Without a path, choose the clipboard or a Markdown file. Existing files are not overwritten. Paths may contain spaces.',
			],
		},
		description: 'Export this conversation to the clipboard or a file.',
		action: (_ctx, args) => {
			const path = args.join(' ').trim()
			return path.length > 0 ? { kind: 'export', path } : { kind: 'export-picker' }
		},
	},
	{
		name: 'status',
		argumentSpec: { choices: ['details', 'config', 'tools'] },
		modelRun: 'run',
		immediate: true,
		help: { usage: ['/status [details|config|tools]'] },
		description: 'Show the model, permissions, files and latest cost.',
		action: (ctx, args) => {
			const which = args.join(' ').trim().toLowerCase()
			if (which === 'config') {
				return {
					kind: 'message',
					role: 'system',
					content: renderConfigDebug(ctx.configDebug),
				}
			}
			if (which === 'tools') {
				const tools = ctx.availableTools()
				return {
					kind: 'message',
					role: 'system',
					content:
						tools.length === 0
							? 'No tools registered yet — the model may still be connecting.'
							: `Registered tools (${tools.length}):\n  ${tools.join('\n  ')}`,
				}
			}
			if (which.length > 0 && which !== 'details') {
				return {
					kind: 'message',
					role: 'system',
					content: 'Usage: /status [details|config|tools]',
				}
			}
			return {
				kind: 'message',
				role: 'system',
				content: renderStatus(ctx, which === 'details'),
				...(which === '' ? { statusRows: statusRows(ctx) } : {}),
			}
		},
	},
	{
		name: 'permissions',
		argumentSpec: {
			choices: [...PERMISSION_MODE_NAMES, 'details', 'rules', 'add', 'remove', 'denied', 'dirs'],
			after: { rules: permissionEffects, add: permissionEffects },
		},
		modelRun: 'never',
		immediate: true,
		description: 'Choose which actions need your approval.',
		help: {
			usage: [
				'/permissions',
				'/permissions details',
				'/permissions <mode>',
				'/permissions rules [allow|ask|deny]',
				'/permissions add <allow|ask|deny> <rule>',
				'/permissions remove <rule>',
				'/permissions denied',
				'/permissions dirs',
			],
			details: [
				'Rules are listed with the file they come from. Add and remove change the local project file and update later calls in this conversation. Other permission layers and sandbox restrictions still apply. denied lists calls auto mode refused in this conversation; dirs lists the folders the file tools can reach.',
				'Choose a preset in the menu, or use a typed mode:',
				...PERMISSION_MODE_NAMES.map((name) => {
					const mode = permissionModeFromName(name) as PermissionMode
					return `  ${name}: ${permissionModeDescription(mode)}`
				}),
				'Changes apply to this conversation. Explicit deny rules and sandbox restrictions still apply.',
			],
		},
		action: (ctx, args) => {
			if (args.length === 0) return { kind: 'permission-mode-picker' }
			const rulesReply = permissionRulesReply(ctx, args)
			if (rulesReply !== undefined) return { kind: 'message', role: 'system', content: rulesReply }
			const mode = args.length === 1 ? args[0]?.toLowerCase() : undefined
			if (mode === 'details') {
				return {
					kind: 'message',
					role: 'system',
					content: renderPermissions(
						ctx.permissions,
						true,
						sandboxRunsShellUnasked(ctx.sandbox ?? undefined),
					),
				}
			}
			const chosen =
				permissionModeFromName(args.length === 1 ? args[0] : undefined) ??
				permissionModeFromName(mode)
			if (chosen !== undefined) return { kind: 'permission-mode', mode: chosen }
			return {
				kind: 'message',
				role: 'system',
				content:
					'Usage: /permissions opens the permission menu. Choose a preset there, or use /permissions details to view rules.',
			}
		},
	},
	{
		name: 'theme',
		argumentSpec: themeArguments,
		modelRun: byForm('confirm', (args) => (args.length === 0 ? 'run' : 'confirm')),
		immediate: true,
		help: {
			usage: ['/theme [auto|dark|light|dark-daltonized|light-daltonized|dark-ansi|light-ansi]'],
			details: [
				'Run /theme to pick the colours with a live preview. Auto follows the terminal’s light or dark background. The colorblind-friendly themes use blue and red in place of green and red; the ANSI themes use only the terminal’s own sixteen colors.',
			],
		},
		description: 'Change the colors: /theme [name].',
		action: (_ctx, args) => {
			if (args.length === 0) return { kind: 'theme-picker' }
			const setting = parseThemeArgument(args)
			if (setting !== undefined) return { kind: 'theme', setting }
			return { kind: 'message', role: 'system', content: THEME_USAGE }
		},
	},
	{
		name: 'effort',
		argumentSpec: {
			choices: ({ efforts }) => ['default', 'hypermode', ...(efforts ?? [])],
			after: { hypermode: onOff },
			next: { choices: ['hypermode'], after: { hypermode: onOff } },
		},
		modelRun: byForm('confirm', (args) => (args.length === 0 ? 'run' : 'confirm')),
		immediate: true,
		help: {
			usage: ['/effort [level|default] [hypermode on|off]'],
			details: [
				'Run /effort to see the levels supported by the selected model and usable fallbacks. Changes affect future replies in this conversation.',
				'Hypermode is an option of the effort, for any level and for this conversation only: /effort high hypermode on, or /effort hypermode off to leave the level as it is. It is never saved by this command; the hypermode value in the config file is what starts new conversations in it. It needs dynamic workflows to be on in Settings.',
			],
		},
		description:
			'Choose reasoning effort for future replies: /effort [level|default] [hypermode on|off].',
		action: (ctx, args) => {
			if (args.length === 0) {
				if (!ctx.providerSummary) {
					return {
						kind: 'message',
						role: 'system',
						content: 'No provider is active yet. Pick one with /model before changing reasoning.',
					}
				}
				if (ctx.reasoningEffort.levels === undefined) {
					return {
						kind: 'message',
						role: 'system',
						content: `${ctx.modelSummary ?? 'This model'} has no reasoning levels to choose from.`,
					}
				}
				return { kind: 'reasoning-effort-picker' }
			}
			const words = args.map((word) => word.toLowerCase())
			// The mode is the last two words: `hypermode on|off`.
			const modeAt = words.length >= 2 ? words.length - 2 : -1
			let hypermode: boolean | undefined
			let levelWords = words
			if (modeAt >= 0 && words[modeAt] === 'hypermode') {
				const choice = words[modeAt + 1]
				if (choice !== 'on' && choice !== 'off') {
					return { kind: 'message', role: 'system', content: effortUsage(ctx) }
				}
				hypermode = choice === 'on'
				levelWords = words.slice(0, modeAt)
				// Only the mode: the level stays where it is.
				if (levelWords.length === 0) return { kind: 'hypermode', enabled: hypermode }
			}
			if (!ctx.providerSummary) {
				return {
					kind: 'message',
					role: 'system',
					content: 'No provider is active yet. Pick one with /model before changing reasoning.',
				}
			}
			const token = levelWords.length === 1 ? levelWords[0] : undefined
			if (token === 'default')
				return {
					kind: 'reasoning-effort',
					effort: null,
					...(hypermode !== undefined ? { hypermode } : {}),
				}
			const offered = ctx.reasoningEffort.levels
			if (offered === undefined) {
				return {
					kind: 'message',
					role: 'system',
					content: `Reasoning was not changed: ${ctx.modelSummary ?? 'this model'} has no reasoning levels to choose from. It keeps the provider default.`,
				}
			}
			const effort = offered.find((level) => level === token)
			if (effort)
				return {
					kind: 'reasoning-effort',
					effort,
					...(hypermode !== undefined ? { hypermode } : {}),
				}
			return { kind: 'message', role: 'system', content: effortUsage(ctx) }
		},
	},
	{
		name: 'hypermode',
		argumentSpec: onOff,
		modelRun: 'confirm',
		immediate: true,
		help: {
			usage: ['/hypermode [on|off]'],
			details: [
				'An independent on/off switch for this conversation, not a reasoning-effort level: it never changes effort. On, the model is told to use the workflow tool for substantial tasks. Off, the tool is still listed, but the model may call it only after you opt in: the word hypermode in a message, the word workflow, or asking for one in your own words. With no argument, turns it on, and choosing it again keeps it on; /hypermode off turns it off. Choosing an effort level never turns hypermode off.',
				'For one message only, start or end that message with the word hypermode: the model is told to use the workflow tool for that reply only, then it goes back to the standing state.',
			],
		},
		description: 'Turn hypermode on or off for this conversation: /hypermode [on|off].',
		action: (_ctx, args) => hypermodeAction(args),
	},
	{
		name: 'fast',
		argumentSpec: onOff,
		modelRun: 'confirm',
		immediate: true,
		help: {
			usage: ['/fast [on|off]'],
			details: [
				'Fast mode asks the model for faster replies at a higher price: a multiple of the standard rate on an API key, or more of your plan allowance on a Codex subscription. It exists on a few Anthropic and OpenAI models, and the command is listed in the menu only on a model that offers it; typed on any other it is refused with the reason. Off by default, never saved by this command, and it never changes reasoning effort. `/fast on` and `/fast off` set it instead of toggling; with no argument it toggles: off turns fast on, fast turns it off, and ultrafast switches to fast. `namzu --fast` starts a conversation with fast mode on.',
			],
		},
		description: 'Toggle fast inference for this conversation.',
		listedWhen: (ctx) => ctx.speedTiers?.().includes('fast') ?? false,
		unavailable: (ctx) => ctx.speedTierRefusal?.('fast'),
		action: (_ctx, args) => speedAction('fast', args),
	},
	{
		name: 'ultrafast',
		argumentSpec: onOff,
		modelRun: 'confirm',
		immediate: true,
		help: {
			usage: ['/ultrafast [on|off]'],
			details: [
				'Ultrafast is the tier above fast mode, offered on the Codex subscription models whose account lists it. It uses much more of your plan allowance, applies to this conversation only, is never saved, and never changes reasoning effort. The command is listed in the menu only on a model that offers it; typed on any other it is refused with the reason. `/ultrafast on` and `/ultrafast off` set it instead of toggling; with no argument it toggles: off turns ultrafast on, ultrafast turns it off, and fast switches to ultrafast.',
			],
		},
		description: 'Toggle the fastest inference tier for this conversation.',
		listedWhen: (ctx) => ctx.speedTiers?.().includes('ultrafast') ?? false,
		unavailable: (ctx) => ctx.speedTierRefusal?.('ultrafast'),
		action: (_ctx, args) => speedAction('ultrafast', args),
	},
	{
		name: 'orchestrate',
		argumentSpec: onOff,
		modelRun: 'confirm',
		immediate: true,
		help: {
			usage: ['/orchestrate [on|off]'],
			details: [
				'Deprecated: the mode is now called hypermode. Does what /hypermode does, after saying so.',
			],
		},
		description: 'Deprecated: use /hypermode.',
		action: (_ctx, args) => hypermodeAction(args, 'orchestrate'),
	},
	{
		name: 'init',
		modelRun: 'confirm',
		description: 'Write an AGENTS.md describing this project to future agents.',
		help: {
			usage: ['/init'],
			details: [
				'Asks the selected model to read the project and write instructions. Existing instructions are read before changes are proposed.',
			],
		},
		action: (ctx) => {
			if (!ctx.providerSummary) {
				return {
					kind: 'message',
					role: 'system',
					content:
						'/init asks the agent to read this repository and write the file, so it needs a provider. Run /model to pick one.',
				}
			}
			return { kind: 'prompt', text: initPrompt(ctx.instructionFiles) }
		},
	},
]

/**
 * The instruction `/init` sends as a turn.
 *
 * Written as a prompt rather than a template the CLI fills in, because the
 * useful half of this file is what a reader could not guess from the tree —
 * the commands that actually work here, the layout that is deliberate — and
 * only something that has read the repository can say that. A CLI-side
 * generator would produce a directory listing with headings on it.
 *
 * The instruction it opens with is the one that matters: an `AGENTS.md` full of
 * invented conventions is worse than none, because the next agent obeys it. So
 * the prompt asks for verification against the tree and for omission over
 * invention, in those words.
 */
export function initPrompt(instructionFiles: readonly string[]): string {
	const existing =
		instructionFiles.length > 0
			? [
					'',
					'This project ALREADY has project instructions, loaded from:',
					...instructionFiles.map((f) => `  ${f}`),
					'',
					'Do not overwrite them. Read them first, then propose specific edits —',
					'what is now wrong, what is missing — and make only the changes I agree to.',
				].join('\n')
			: ['', 'This project has no AGENTS.md yet. Create one at the repository root.'].join('\n')

	return [
		'Write the project instructions that a coding agent joining this repository would need.',
		'',
		'Verify every claim against the tree before you write it. Do not describe a',
		'command you have not found, a layout you have not opened, or a convention you',
		'have inferred from one file. If you cannot establish something, leave it out —',
		'an AGENTS.md full of plausible inventions is worse than a short true one,',
		'because the next agent will follow it.',
		existing,
		'',
		'Cover what a newcomer cannot get from the file listing:',
		'  - what this project is, in a sentence or two',
		'  - the build, test and lint commands that actually work here (check the',
		'    package manifest or task runner rather than assuming the usual ones)',
		'  - the layout, and any part of it that is deliberate rather than incidental',
		'  - conventions the code visibly holds to, with the evidence that shows it',
		'  - anything that would let someone break the project without noticing',
		'',
		'Keep it short enough to be read in full. Every line costs context on every',
		'future turn, so a sentence that says nothing is not free.',
	].join('\n')
}

/** The session's shell hooks, by event, in the order the config file gave them. */
/** `/fast [on|off]` and `/ultrafast [on|off]`: no argument toggles. */
function speedAction(tier: 'fast' | 'ultrafast', args: readonly string[]): SlashAction {
	const choice = args.join(' ').trim().toLowerCase()
	if (choice.length === 0) return { kind: 'fast-mode', tier }
	if (choice === 'on') return { kind: 'fast-mode', tier, on: true }
	if (choice === 'off') return { kind: 'fast-mode', tier, on: false }
	return { kind: 'message', role: 'system', content: `Usage: /${tier} [on|off]` }
}

/** `/hypermode [on|off]`, and its deprecated `/orchestrate` alias. */
function effortUsage(ctx: {
	readonly reasoningEffort: { readonly levels?: readonly string[] }
}): string {
	const offered = ctx.reasoningEffort.levels
	const levels = offered === undefined ? '' : offered.length > 0 ? offered.join('|') : '<none>'
	return `Usage: /effort [${levels ? `${levels}|default` : 'default'}] [hypermode on|off]`
}

function hypermodeAction(args: readonly string[], via?: 'orchestrate'): SlashAction {
	const choice = args.join(' ').trim().toLowerCase()
	const alias = via ? { via } : {}
	if (choice.length === 0) return { kind: 'hypermode', enabled: true, ...alias }
	if (choice === 'on') return { kind: 'hypermode', enabled: true, ...alias }
	if (choice === 'off') return { kind: 'hypermode', enabled: false, ...alias }
	return {
		kind: 'message',
		role: 'system',
		content: `Usage: /${via ?? 'hypermode'} [on|off]`,
	}
}

/** What `/hooks` shows beside the config's shell hooks. */
export interface HooksView {
	/** The JavaScript hooks plugins registered: the plugin's name and the event. */
	readonly pluginHooks?: readonly { readonly plugin: string; readonly event: string }[]
	/** The hook entries (commands, addresses, prompts) enabled plugins ship, apart from their JavaScript hooks. */
	readonly pluginEntries?: readonly PluginHookEntryView[]
	/** What could not be loaded from the hook entries plugins ship. */
	readonly pluginProblems?: readonly (PluginHookProblem & { readonly plugin: string })[]
	/** A switch that left hooks out of the list. */
	readonly switch?: HooksSwitch
	/** Hooks the files declared that could not be loaded, and settings not acted on; absent, what the config reader recorded. */
	readonly problems?: readonly HookConfigProblem[]
	/** The hooks skills have attached while they are in use, and the skills that carry hooks and attach them when used. */
	readonly skillHooks?: {
		readonly attached: readonly AttachedSkillHook[]
		readonly carriers: readonly string[]
	}
	/** The hooks agents' runs have attached while they run, the agent files that carry hooks, and the files not offered. */
	readonly agentHooks?: {
		readonly attached: readonly AttachedAgentHook[]
		readonly carriers: readonly string[]
		readonly refused: readonly { readonly name: string; readonly line: string }[]
	}
	/** What hooks set for this conversation's commands (names only) and the files they watch. */
	readonly activity?: HookActivity
}

/** The lines `/hooks` gives for the hooks agent files carry. */
export function agentHookLines(
	view: NonNullable<HooksView['agentHooks']>,
	state: HooksSwitch | undefined,
): string[] {
	if (view.attached.length === 0 && view.carriers.length === 0 && view.refused.length === 0) {
		return []
	}
	const lines: string[] = []
	for (const refused of view.refused) lines.push(refused.line)
	if (state !== undefined) {
		if (view.carriers.length > 0) {
			lines.push(
				`agent hooks are switched off: ${view.carriers.join(', ')} ${view.carriers.length === 1 ? 'carries' : 'carry'} hooks that do not attach.`,
			)
		}
		return lines
	}
	if (view.attached.length > 0) {
		lines.push('agent hooks (set by an agent file, attached while its agent runs)')
		for (const hook of view.attached) {
			const when = hook.matcher ? ` · matches ${hook.matcher}` : ''
			const once = hook.once ? ' · once' : ''
			lines.push(
				`  ${hook.event}: ${hook.runs}${when}${once} · agent ${hook.agent}, run ${hook.session.slice(0, 8)}`,
			)
		}
	}
	const running = new Set(view.attached.map((hook) => hook.agent))
	const waiting = view.carriers.filter((name) => !running.has(name))
	if (waiting.length > 0) {
		lines.push(
			`${waiting.join(', ')} ${waiting.length === 1 ? 'carries' : 'carry'} hooks that attach to each run of the agent.`,
		)
	}
	return lines
}

/** The lines `/hooks` gives for the hooks skills carry. */
export function skillHookLines(
	view: NonNullable<HooksView['skillHooks']>,
	state: HooksSwitch | undefined,
): string[] {
	if (view.attached.length === 0 && view.carriers.length === 0) return []
	const lines: string[] = []
	if (state !== undefined) {
		if (view.carriers.length > 0) {
			lines.push(
				`skill hooks are switched off: ${view.carriers.join(', ')} ${view.carriers.length === 1 ? 'carries' : 'carry'} hooks that do not attach.`,
			)
		}
		return lines
	}
	if (view.attached.length > 0) {
		lines.push('skill hooks (set by a skill, attached while it is in use)')
		for (const hook of view.attached) {
			const when = hook.matcher ? ` · matches ${hook.matcher}` : ''
			const once = hook.once ? ' · once' : ''
			const where =
				hook.scope === 'agent' ? 'while its delegated agent runs' : 'for this conversation'
			lines.push(`  ${hook.event}: ${hook.runs}${when}${once} · skill ${hook.skill}, ${where}`)
		}
	}
	const using = new Set(view.attached.map((hook) => hook.skill))
	const waiting = view.carriers.filter((name) => !using.has(name))
	if (waiting.length > 0) {
		lines.push(
			`${waiting.join(', ')} ${waiting.length === 1 ? 'carries' : 'carry'} hooks that attach when the skill is used.`,
		)
	}
	return lines
}

/** The lines `/hooks` gives for the variables hooks have set and the files they watch. */
export function hookActivityLines(activity: HookActivity | undefined): string[] {
	if (activity === undefined) return []
	const lines: string[] = []
	if (activity.variables.length > 0) {
		lines.push('variables set by hooks for shell commands (names only)')
		for (const { name, event } of activity.variables) lines.push(`  ${name} · set by ${event}`)
	}
	if (activity.watching.length > 0) {
		lines.push('files watched for file_changed')
		for (const path of activity.watching) lines.push(`  ${path}`)
	}
	return lines
}

/** The events whose hooks are sent a tool's name. */
const TOOL_NAME_EVENTS: ReadonlySet<string> = new Set([
	'pre_tool_use',
	'post_tool_use',
	'post_tool_use_failure',
	'post_tool_batch',
	'permission_request',
	'permission_denied',
])

/** The lines `/hooks` and `namzu doctor` give for hooks that could not be loaded or read in full. */
export function hookConfigProblemLines(problems: readonly HookConfigProblem[]): string[] {
	return problems.map(
		(problem) =>
			`${problem.severity === 'problem' ? 'Not loaded' : 'Note'}: ${problem.file}, ${problem.event}: ${problem.message}`,
	)
}

/** The lines `/hooks` and `namzu doctor` give for hook entries a plugin ships that could not be loaded or read in full. */
export function pluginHookProblemLines(
	problems: readonly (PluginHookProblem & { readonly plugin: string })[],
): string[] {
	return problems.map(
		(problem) =>
			`${problem.severity === 'problem' ? 'Not loaded' : 'Note'}: plugin ${problem.plugin}, ${problem.file}: ${problem.message}`,
	)
}

/** The one line `/hooks` and `namzu doctor` give when a switch is limiting hooks. */
export function hooksSwitchLine(state: HooksSwitch): string {
	return state === 'managed-only'
		? 'Only the organisation-managed file’s hooks are attached (hooksManagedOnly): hooks from your own and the project’s files are not, and neither are the hook entries plugins ship (no plugin comes from the managed file). Plugins’ JavaScript hooks still run.'
		: 'Hooks from your config, the project and its local file are turned off (disableHooks or NAMZU_DISABLE_HOOKS), and so are the hook entries plugins ship; the managed file’s hooks and plugins’ JavaScript hooks still run.'
}

/** One line for a hook entry a plugin ships: the event, the plugin, what it runs and its options. */
function pluginHookEntryLine(view: PluginHookEntryView): string {
	const { entry } = view
	const what =
		entry.type === 'http'
			? `POST ${entry.url}`
			: entry.type === 'prompt'
				? `ask: ${entry.prompt.replace(/\s+/g, ' ').slice(0, 60)}`
				: entry.type === 'mcp_tool'
					? `mcp: ${entry.server}/${entry.tool}`
					: entry.command
	const when = entry.matcher ? ` · matches ${entry.matcher}` : ''
	const filter = entry.if ? ` · if ${entry.if}` : ''
	const once = entry.once ? ' · once' : ''
	const deadline = entry.timeoutMs !== undefined ? ` · ${Math.round(entry.timeoutMs / 1000)}s` : ''
	const background = entry.type === undefined && entry.async ? ' · in background' : ''
	const failure = entry.onFailure === 'block' ? ' · blocks when it fails' : ''
	const off =
		view.off !== undefined
			? ` · off (${view.off === 'managed-only' ? 'hooksManagedOnly' : 'disableHooks'})`
			: ''
	return `  ${view.event} · plugin ${view.plugin} · ${what}${when}${filter}${once}${deadline}${background}${failure}${off}`
}

/**
 * What in an entry's `matcher` or `if` cannot be read. A matcher that is not a
 * regular expression fires for every call, and an `if` that is not
 * `Tool(pattern)` runs the hook every time: both are said out loud, never left
 * to look like a filter that works.
 */
export function hookReadingProblems(entry: {
	readonly matcher?: string
	readonly if?: string
}): string[] {
	return [shellHookMatcherProblem(entry.matcher), shellHookIfProblem(entry.if)].filter(
		(problem): problem is string => problem !== undefined,
	)
}

/**
 * Every hook this conversation attaches, by event, in the order answers are
 * read, each with the file it came from, then the hooks plugins registered.
 */
export function renderHooks(hooks: HooksConfig | undefined, view: HooksView = {}): string {
	const events = Object.entries(hooks ?? {}).filter(([, entries]) => (entries?.length ?? 0) > 0)
	const pluginHooks = view.pluginHooks ?? []
	const pluginEntries = view.pluginEntries ?? []
	const pluginProblems = view.pluginProblems ?? []
	const problems = view.problems ?? hookConfigProblems()
	const lines: string[] = []
	if (view.switch) lines.push(hooksSwitchLine(view.switch))
	const skillLines = view.skillHooks ? skillHookLines(view.skillHooks, view.switch) : []
	const agentLines = view.agentHooks ? agentHookLines(view.agentHooks, view.switch) : []
	if (
		events.length === 0 &&
		pluginHooks.length === 0 &&
		pluginEntries.length === 0 &&
		skillLines.length === 0 &&
		agentLines.length === 0
	) {
		lines.push(...hookConfigProblemLines(problems))
		lines.push(...pluginHookProblemLines(pluginProblems))
		lines.push(
			'No hooks. Add a `hooks` key to namzu.config.json or ~/.namzu/config.yaml: event → list of hooks: a command, an http address or a prompt, each with matcher, timeoutMs, if, once, statusMessage and onFailure if you want them.',
		)
		return lines.join('\n')
	}
	for (const [event, entries] of events) {
		lines.push(`${event}`)
		for (const entry of entries ?? []) {
			const when = entry.matcher ? ` · matches ${entry.matcher}` : ''
			const deadline =
				entry.timeoutMs !== undefined ? ` · ${Math.round(entry.timeoutMs / 1000)}s` : ''
			const filter = entry.if ? ` · if ${entry.if}` : ''
			const once = entry.once ? ' · once' : ''
			const what =
				entry.type === 'http'
					? `POST ${entry.url}`
					: entry.type === 'prompt'
						? `ask: ${entry.prompt.replace(/\s+/g, ' ').slice(0, 60)}`
						: entry.type === 'mcp_tool'
							? `mcp: ${entry.server}/${entry.tool}`
							: entry.command
			const background = entry.type === undefined && entry.async ? ' · in background' : ''
			const failure = entry.onFailure === 'block' ? ' · blocks when it fails' : ''
			const envNames = entry.type === undefined ? Object.keys(entry.env ?? {}) : []
			const sets = envNames.length > 0 ? ` · sets ${envNames.join(', ')}` : ''
			const from = entry.source ? ` · from ${entry.source}` : ''
			// A prompt hook is sent no payload, so it receives no tool name; a tool
			// server's tools keep their own names in either spelling.
			const names =
				TOOL_NAME_EVENTS.has(event) && entry.type !== 'prompt'
					? entry.toolNames === 'written'
						? ' · tool names as written (Bash), tool-server tools keep their own'
						: ' · tool names Namzu’s own (bash)'
					: ''
			lines.push(
				`  ${what}${when}${filter}${once}${deadline}${background}${sets}${failure}${names}${from}`,
			)
			for (const problem of hookReadingProblems(entry)) lines.push(`    cannot be read: ${problem}`)
			const watches = event === 'file_changed' ? fileChangedMatcherNote(entry.matcher) : undefined
			if (watches !== undefined) lines.push(`    note: ${watches}`)
			const worktree = worktreeHookNote(event, entry)
			if (worktree !== undefined) lines.push(`    note: ${worktree}`)
		}
	}
	lines.push(...hookConfigProblemLines(problems))
	if (pluginEntries.length > 0) {
		lines.push('plugin hook entries (commands, addresses and prompts a plugin ships)')
		for (const each of pluginEntries) lines.push(pluginHookEntryLine(each))
	}
	lines.push(...pluginHookProblemLines(pluginProblems))
	if (pluginHooks.length > 0) {
		lines.push('plugin hooks (JavaScript, set by the plugin)')
		for (const hook of pluginHooks) lines.push(`  ${hook.event} · plugin ${hook.plugin}`)
	}
	// After the config files and the plugins: skills, then agent files.
	lines.push(...skillLines)
	lines.push(...agentLines)
	// Last: what this branch's hooks did, the variables set and the files watched.
	lines.push(...hookActivityLines(view.activity))
	return lines.join('\n')
}

/**
 * What a `worktree_create` or `worktree_remove` entry does not read: the hook
 * does the work itself, so a name filter, a condition or a one-shot flag would
 * only decide whether the kernel acts in its place, and none is read.
 */
function worktreeHookNote(
	event: string,
	entry: { readonly matcher?: string; readonly if?: string; readonly once?: boolean },
): string | undefined {
	if (event !== 'worktree_create' && event !== 'worktree_remove') return undefined
	const ignored = [
		entry.matcher ? 'matcher' : undefined,
		entry.if ? 'if' : undefined,
		entry.once ? 'once' : undefined,
	].filter((name): name is string => name !== undefined)
	if (ignored.length === 0) return undefined
	return `this hook makes or removes the worktree itself, so its ${ignored.join(', ')} ${ignored.length === 1 ? 'is' : 'are'} ignored and it always runs`
}

/** The session's background commands, as an operator would ask about them. */
export function renderBackgroundTasks(
	jobs: ReturnType<SlashContext['jobs']>,
	timers: NonNullable<ReturnType<NonNullable<SlashContext['timers']>>> = [],
): string {
	if (jobs.length === 0 && timers.length === 0) {
		return 'No background tasks in this conversation. The agent starts one with `run_in_background` on bash; its timers (timer_set) are listed here too.'
	}
	const lines = jobs.map((job) => {
		const state =
			job.status === 'running'
				? `running for ${Math.max(1, Math.round((Date.now() - job.startedAt) / 1000))}s`
				: job.status === 'killed'
					? 'stopped'
					: `exited ${job.exitCode ?? '?'}`
		return `${state.padEnd(16)}  ${job.command}`
	})
	const timerLines = timers.map((timer) => {
		const left = timeLeft(timer.nextFireAt, Date.now())
		const when = left === '' ? timer.schedule : left === 'now' ? 'due now' : `in ${left}`
		const state = `${timer.recurring ? 'repeats' : 'once'}, ${when}`
		return `${state.padEnd(16)}  ${timer.prompt.replace(/\s+/g, ' ').trim()}`
	})
	return [
		...(jobs.length > 0
			? [
					`${jobs.length} background ${jobs.length === 1 ? 'command' : 'commands'} in this conversation:`,
					...lines,
				]
			: []),
		...(jobs.length > 0 && timers.length > 0 ? [''] : []),
		...(timers.length > 0
			? [`${timers.length} pending ${timers.length === 1 ? 'timer' : 'timers'}:`, ...timerLines]
			: []),
		'',
		`Use /tasks to inspect output, stop a running command${timers.length > 0 ? ' or cancel a timer (x)' : ''}; /exit stops them all.`,
	].join('\n')
}

/** The days of `/cost days [n]`, or `undefined` when the argument is not a whole number in range. */
function parseSpendDays(args: readonly string[]): number | undefined {
	if (args.length === 0) return DEFAULT_SPEND_DAYS
	const value = args[0] as string
	if (args.length !== 1 || !/^[1-9]\d{0,3}$/.test(value)) return undefined
	return Number(value) <= MAX_SPEND_DAYS ? Number(value) : undefined
}

/** Reports validate their subcommand instead of silently ignoring mistyped arguments. */
function reportCommand(
	name: string,
	args: readonly string[],
	render: (details: boolean) => string,
	detailName = 'details',
): SlashAction {
	const option = args.join(' ').trim().toLowerCase()
	const details = option === detailName || option === 'details'
	return {
		kind: 'message',
		role: 'system',
		content: option.length === 0 || details ? render(details) : `Usage: /${name} [${detailName}]`,
	}
}

/**
 * A command's description for the one-line picker: its first clause, so a long
 * description ends at a word of its own instead of being cut mid-sentence by
 * the row. The full text stays in `/help` and the docs.
 */
export function commandPickerDescription(description: string): string {
	const clause = description.split(/[;:]\s|\.\s/u, 1)[0] ?? description
	return clause.trim().replace(/\.$/u, '')
}

/** `128000` → `128k`, `1500` → `1.5k`, `54` → `54`: a size a person reads at a glance. */
function humanTokens(value: number): string {
	if (value < 1_000) return String(value)
	if (value < 1_000_000) return `${Number((value / 1_000).toFixed(1))}k`
	return `${Number((value / 1_000_000).toFixed(2))}M`
}

function contextMeasurement(usage: SlashContext['usage'], details = false): string[] {
	const context = usage?.context
	if (!context || context.windowTokens <= 0)
		return ['No context size yet. It appears after the first reply.']
	const percent = Math.min(999, Math.round((context.tokens / context.windowTokens) * 100))
	const approx = context.measured && !context.windowAssumed ? '' : '~'
	if (!details) {
		const about = context.measured && !context.windowAssumed ? '' : 'about '
		return [
			`Context: ${humanTokens(context.tokens)} of ${humanTokens(context.windowTokens)} used (${about}${percent}%)`,
		]
	}
	return [
		`Context: ${context.tokens.toLocaleString('en-US')} / ${context.windowTokens.toLocaleString('en-US')} tokens (${approx}${percent}%)`,
		`${context.measured ? 'Counted by the provider' : 'Estimated by Namzu'}; window ${context.windowAssumed ? 'assumed from a table or default' : 'declared by the provider or config'}.`,
		...(context.windowRequested !== undefined
			? [
					`Auto-compact window ${context.windowRequested.toLocaleString('en-US')} is capped to the model's own window; the setting can only lower it.`,
				]
			: []),
	]
}

export function renderContext(
	usage: SlashContext['usage'],
	compaction: CompactionSummary | null,
	details = false,
): string {
	const lines = contextMeasurement(usage, details)
	if (usage?.context && details)
		lines.push('Latest reported context size; not cumulative token usage.')
	lines.push(...contextCleanupLines(compaction, details))
	if (!details) lines.push('/context details for how it was summarised.')
	return lines.join('\n')
}

/** What the automatic cleanup has done, and with `details` how it decides. */
export function contextCleanupLines(
	compaction: CompactionSummary | null,
	details = false,
): string[] {
	const lines: string[] = []
	if (!compaction) {
		lines.push('Older messages are summarised automatically when the context fills.')
		return lines
	}
	lines.push(
		compaction.passes === 0
			? 'Nothing summarised yet.'
			: compaction.reclaimedTokens > 0
				? `Summarised ${plural(compaction.passes, 'time')}, freeing about ${humanTokens(compaction.reclaimedTokens)} tokens.`
				: `Summarised ${plural(compaction.passes, 'time')}.`,
	)
	if (details) {
		const pct = (fraction: number) => `${Math.round(fraction * 100)}%`
		lines.push(`Strategy: ${compaction.strategy}`)
		if (compaction.strategy === 'salience') {
			lines.push(
				`Older, less useful content is shortened from ${pct(compaction.softTarget)} of the window; older history is summarised at ${pct(compaction.triggerThreshold)}.`,
			)
		} else {
			lines.push(
				`Older tool results are cleared at ${pct(compaction.triggerThreshold)} of the window; history is summarised if needed.`,
			)
		}
		lines.push(
			`Tool results cleared: ${compaction.clearedResults.toLocaleString('en-US')}`,
			`Messages shortened: ${compaction.stubbedNarrations.toLocaleString('en-US')}`,
			`Summaries written: ${compaction.summaries.toLocaleString('en-US')}`,
		)
	}
	return lines
}

/** Keep unknown prices distinct from measured zero, in status and cost alike. */
function costAmount(cost: CostInfo): string {
	if (cost.includedTokens !== undefined) {
		const { includedTokens, ...metered } = cost
		const plan = `included in your plan (${includedTokens.toLocaleString('en-US')} tokens)`
		return metered.totalCost === 0 && metered.unpricedTokens === 0
			? plan
			: `${costAmount(metered)} + ${plan}`
	}
	if (cost.unpricedTokens > 0) {
		return cost.totalCost > 0 ? `at least $${cost.totalCost.toFixed(4)}` : 'not known'
	}
	return `$${cost.totalCost.toFixed(4)}${cost.totalCost === 0 ? ' (measured zero)' : ''}`
}

/** The replies finished in one conversation, added up. */
export interface SessionSpend {
	readonly replies: number
	readonly tokens: number
	readonly totalCost: number
	readonly unpricedTokens: number
	readonly includedTokens?: number
	/**
	 * Set when the figures began from the conversation's saved log (a resumed
	 * conversation): `replies` then counts only the replies finished since.
	 */
	readonly resumed?: boolean
	/** What the sub-agents this conversation started cost, from their logs; already part of the figures above. */
	readonly agents?: {
		readonly tokens: number
		readonly totalCost: number
		readonly unpricedTokens: number
		readonly includedTokens?: number
	}
}

/** Add one finished reply's own usage to a conversation's running total. */
export function addSessionSpend(
	total: SessionSpend | null | undefined,
	reply: { readonly totalTokens: number; readonly cost: CostInfo },
): SessionSpend {
	return {
		replies: (total?.replies ?? 0) + 1,
		tokens: (total?.tokens ?? 0) + reply.totalTokens,
		totalCost: (total?.totalCost ?? 0) + reply.cost.totalCost,
		unpricedTokens: (total?.unpricedTokens ?? 0) + reply.cost.unpricedTokens,
		...(total?.resumed ? { resumed: true } : {}),
		...(total?.agents ? { agents: total.agents } : {}),
	}
}

export function renderCost(
	usage: SlashContext['usage'],
	compaction: CompactionSummary | null = null,
	details = false,
	sessionSpend: SessionSpend | null = null,
): string {
	if (usage === null && sessionSpend === null) return 'No usage reported yet.'
	const lines =
		usage === null
			? []
			: [
					'Latest reply',
					`Tokens: ${usage.totalTokens.toLocaleString('en-US')}`,
					`Cost: ${costAmount(usage.cost)}`,
				]
	if (usage && usage.cost.unpricedTokens > 0) {
		lines.push(
			`${usage.cost.unpricedTokens.toLocaleString('en-US')} tokens have no known price and are left out of the cost.`,
		)
	}
	if (usage?.budget) {
		lines.push(
			`With the agents it started: ${usage.budget.treeTokens.toLocaleString('en-US')} tokens`,
		)
		if (usage.budget.limit !== 0)
			lines.push(`Limit: ${usage.budget.limit.toLocaleString('en-US')} tokens`)
		if ((usage.budget.unresolvedRequests ?? 0) > 0)
			lines.push(
				`${plural(usage.budget.unresolvedRequests ?? 0, 'request')} without confirmed usage; token totals are measured usage, not a complete spend total.`,
			)
		if (usage.budget.poisoned)
			lines.push('Further spending is blocked until usage for those requests is confirmed.')
	}
	if (sessionSpend !== null && (sessionSpend.replies > 0 || sessionSpend.tokens > 0)) {
		const total = {
			totalCost: sessionSpend.totalCost,
			unpricedTokens: sessionSpend.unpricedTokens,
			includedTokens: sessionSpend.includedTokens,
		}
		lines.push(
			'',
			sessionSpend.resumed
				? 'This conversation'
				: `This conversation (${plural(sessionSpend.replies, 'finished reply', 'finished replies')})`,
			`Tokens: ${sessionSpend.tokens.toLocaleString('en-US')}`,
			`Cost: ${costAmount({ ...total, cacheDiscount: 0 })}`,
		)
		if (sessionSpend.agents && sessionSpend.agents.tokens > 0) {
			lines.push(
				`With the agents it started: ${costAmount({ ...sessionSpend.agents, cacheDiscount: 0 })}, already counted above.`,
			)
		}
	}
	if (details) {
		lines.push(
			'The conversation figures cover saved calls and include sub-agents. Calls awaiting a log write may still be missing.',
		)
		if (usage && usage.cost.unpricedTokens > 0) {
			lines.push('Missing prices do not mean those tokens were free.')
		} else if (usage && usage.cost.includedTokens === undefined) {
			lines.push('All reported tokens have a known rate.')
		}
		if (usage && usage.cost.cacheDiscount > 0)
			lines.push(`Cache discount: $${usage.cost.cacheDiscount.toFixed(4)}`)
		if (usage?.context && usage.context.windowTokens > 0) {
			lines.push('', ...contextMeasurement(usage, true), '/context details for automatic cleanup.')
		}
		if (compaction) lines.push(`Cleanup passes in this conversation: ${compaction.passes}.`)
	} else {
		lines.push('/cost details for scope and pricing; /context for context size.')
	}
	return lines.join('\n')
}

/** What decides a tool call, in the order it actually decides it. */
/**
 * One page holding both halves of what a turn may do.
 *
 * They are separate mechanisms and they answer separate questions — where a
 * write may land, and whether anyone is asked first — and neither implies the
 * other. An operator who turns approvals off has not widened the sandbox, and
 * one who confines the filesystem has not stopped the prompts. Read apart, each
 * looks like the whole answer; the failure is believing you configured
 * something you did not.
 *
 * So they are printed adjacently and each is labelled with the question it
 * answers, rather than with its mechanism's name.
 */
/**
 * Which tool servers answered, and what they brought.
 *
 * A failure is listed as prominently as a success and never omitted. The
 * transcript said so once at connect time and scrolled it away, and a server
 * that failed silently is indistinguishable from one nobody configured — which
 * is the state an operator is in when a tool they expect is simply not there.
 */
/**
 * The turn `/review` sends.
 *
 * Two failures shape it, and they pull in opposite directions.
 *
 * A review that INVENTS problems is worse than no review, because someone acts
 * on it — the same reasoning `initPrompt` uses about invented conventions. So
 * the instruction asks for findings tied to a specific line and for silence
 * over speculation.
 *
 * A review that only reassures is worse than useless, because it buys
 * confidence nobody earned. So it also refuses the summary-of-the-diff answer:
 * restating what changed is not review, and it is the shape a model falls into
 * when it has nothing to say.
 *
 * The FILE LIST goes in, not the patch. The agent has tools and a shell; handing
 * it a truncated 24 kB patch would spend the context that reading the
 * interesting parts properly requires, and a review of a truncated diff is a
 * review of whatever fitted.
 */
export function reviewPrompt(stat: string, untracked: readonly string[]): string {
	const lines = [
		'Review the uncommitted work in this repository.',
		'',
		'`git diff HEAD` reports:',
		'',
		stat.length > 0 ? stat : '(no tracked file changed)',
	]
	if (untracked.length > 0) {
		lines.push('', 'Untracked, which no diff shows:', ...untracked.map((p) => `  ${p}`))
	}
	lines.push(
		'',
		'Read what you need — the diff, the files around it, the tests. Then report:',
		'',
		'- Correctness problems, each tied to a file and line, with the input or',
		'  state that produces the wrong behaviour. If you cannot name one, do not',
		'  raise the finding.',
		'- Anything the change claims in a comment or a message that the code does',
		'  not do.',
		'- Tests that would pass whether or not the change is correct.',
		'',
		'Do not summarise the diff back to me — I can read it, and a summary is what',
		'a review turns into when it has nothing to say. If the work looks right,',
		'say so in one line and stop. Say plainly what you did not examine.',
	)
	return lines.join('\n')
}

/** Review a branch comparison already resolved by the host to an immutable commit. */
export function baseBranchReviewPrompt(mergeBaseSha: string): string {
	return reviewTargetPrompt([
		'Review the changes between the current working tree and its selected base branch.',
		`The host resolved the merge base to ${mergeBaseSha}.`,
		`Use \`git diff ${mergeBaseSha}\` as the comparison boundary.`,
	])
}

/** Review one immutable commit without asking the model to resolve a mutable ref. */
export function commitReviewPrompt(sha: string): string {
	return reviewTargetPrompt([
		`Review the code changes introduced by commit ${sha}.`,
		`Use \`git show --stat --oneline ${sha}\` and \`git diff ${sha}^ ${sha}\` as the boundary.`,
	])
}

function reviewTargetPrompt(target: readonly string[]): string {
	return [
		...target,
		'',
		'Read the changed files and surrounding code, then report prioritized, actionable findings.',
		'Every finding must name the file, line and concrete state that produces the wrong behavior.',
		'Do not summarize the change back to me. If there are no findings, say so in one line.',
		'Say plainly what you did not examine.',
	].join('\n')
}

export function renderMcp(
	mcp: ReturnType<SlashContext['mcp']>,
	details = false,
	columns?: number,
): string {
	if (mcp === null) return 'Not connected yet. Tool servers have not been checked.'
	const pending = mcp.pending ?? []
	const waiting = mcp.waiting ?? []
	if (
		mcp.connected.length === 0 &&
		mcp.failed.length === 0 &&
		pending.length === 0 &&
		waiting.length === 0
	) {
		return 'No tool servers configured. Try `namzu mcp add -s local filesystem -- npx -y @modelcontextprotocol/server-filesystem .`, or share a server in .mcp.json.'
	}
	const names = [...mcp.connected, ...mcp.failed]
		.map((server) => server.name)
		.concat(pending, waiting)
	const nameWidth =
		columns === undefined
			? 0
			: Math.max(
					1,
					Math.min(
						Math.floor(columns / 3),
						Math.max(...names.map((name) => widthOf(scriptText(name)))),
					),
				)
	const row = (name: string, status: string): string => {
		const label = scriptText(name, nameWidth ? { maxCells: nameWidth } : {})
		const padding = ' '.repeat(Math.max(0, nameWidth - widthOf(label)))
		return `${label}:${padding} ${status}`
	}
	const lines = [
		`Tool servers: ${[
			`${mcp.connected.length} connected`,
			...(mcp.failed.length > 0 ? [`${mcp.failed.length} unavailable`] : []),
			...(pending.length > 0 ? [`${pending.length} connecting`] : []),
			...(waiting.length > 0 ? [`${waiting.length} waiting for approval`] : []),
		].join(', ')}.`,
	]
	for (const server of mcp.connected) {
		lines.push(
			row(
				server.name,
				`connected, ${server.tools.length} ${server.tools.length === 1 ? 'tool' : 'tools'}`,
			),
		)
		const drift = server.drift
		if (drift) {
			for (const name of drift.added) lines.push(`  added: ${terminalDisplayText(name)}`)
			for (const name of drift.removed) lines.push(`  removed: ${terminalDisplayText(name)}`)
			for (const name of drift.changed)
				lines.push(`  changed, earlier definition held: ${terminalDisplayText(name)}`)
		}
		for (const item of server.refused ?? []) {
			lines.push(`  refused ${item.kind}: ${terminalDisplayText(item.name)} (${item.reason})`)
		}
		if (details) {
			if (server.instructions) {
				const safe = terminalDisplayText(server.instructions).replace(/\s+/g, ' ').trim()
				lines.push(`  instructions: ${safe.length > 300 ? `${safe.slice(0, 300)}…` : safe}`)
			}
			for (const tool of server.tools) lines.push(`  ${tool}`)
		}
	}
	for (const server of mcp.failed) {
		const reason = isToolServerTimeout(server.reason) ? 'did not answer in time' : server.reason
		lines.push(row(server.name, `unavailable — ${reason}`))
	}
	for (const name of pending) lines.push(row(name, 'connecting…'))
	for (const name of waiting) lines.push(row(name, 'waiting for your approval'))
	if (!details && mcp.connected.length > 0) lines.push('/mcp tools to list available tools.')
	return lines.join('\n')
}

/**
 * The marketplaces Namzu would never refresh by itself, each said in the words a refresh prints
 * for it: a source the settings refuse, or one pinned to a commit. `undefined` when every
 * marketplace is one a refresh updates, and when the records or the settings cannot be read —
 * the commands that read those already say when a file will not parse.
 */
function marketplacesWithoutUpdate(cwd: string): string | undefined {
	try {
		const known = readKnownMarketplaces(namzuHomePath())
		if (known.state === 'unreadable') return undefined
		const policy = sourcePolicyOf(loadConfig({ cwd }).plugins)
		const parts: string[] = []
		for (const name of [...known.marketplaces.keys()].sort()) {
			const market = known.marketplaces.get(name)
			if (market === undefined) continue
			const skip = marketplaceRefreshSkip(market, policy)
			if (skip !== undefined) parts.push(`${name}: ${skip.message}`)
		}
		return parts.length > 0 ? parts.join(' · ') : undefined
	} catch {
		return undefined
	}
}

export function statusRows(ctx: SlashContext): [string, string][] {
	const current = ctx.permissions.currentMode()
	const permissions = current.mode
	const rows: [string, string][] = [
		['Version', CLI_VERSION],
		['Model', ctx.modelSummary ?? 'Not selected'],
		['Reasoning', ctx.reasoningEffort.current() ?? 'Model default'],
		['Provider', ctx.providerSummary ?? 'None. Run /model to choose one.'],
		['Folder', displayPath(ctx.cwd, Math.max(16, Math.min(96, (ctx.columns ?? 80) - 6) - 20))],
		['Permissions', permissionModeLabel(permissions)],
		['Sandbox', sandboxInWords(ctx.sandbox)],
		['Web search', ctx.webSearchSummary ?? 'Not set up yet'],
		...(ctx.decisionSummary !== undefined
			? [['Decision', ctx.decisionSummary] as [string, string]]
			: []),
		['Instructions', ctx.instructionFiles.map((file) => homePath(file)).join(', ') || 'None'],
	]
	const skipped = marketplacesWithoutUpdate(ctx.cwd)
	if (skipped !== undefined) rows.push(['Marketplaces', skipped])
	const folderFiles = [
		...presentFolderFiles(ctx.cwd, 'project'),
		...presentFolderFiles(ctx.cwd, 'local'),
	]
	if (folderFiles.length > 0)
		rows.push([
			'Settings files',
			`${folderFiles.map((file) => file.name).join(', ')}${bothFilesNotes(ctx.cwd).length > 0 ? ' · two of one kind are read; keep one (/status details)' : ''}`,
		])
	const lockSummary = customisationLockSummary()
	if (lockSummary !== undefined) rows.push(['Locked', lockSummary])
	if (ctx.sandbox?.workspace)
		rows.push([
			'Files',
			ctx.sandbox.workspace === 'ephemeral'
				? 'Temporary files, removed when the reply ends'
				: 'Your real project files; edits are kept',
		])
	if (ctx.usage) {
		rows.push(['Tokens', `${ctx.usage.totalTokens.toLocaleString('en-US')} · latest reply`])
		rows.push(['Spend', `${costAmount(ctx.usage.cost)} · latest reply`])
		if (ctx.usage.context) {
			const context = ctx.usage.context
			rows.push([
				'Context',
				`${humanTokens(context.tokens)} of ${humanTokens(context.windowTokens)}${context.measured && !context.windowAssumed ? '' : ' · estimated'}`,
			])
		}
	}
	return rows
}

/** The sandbox, said the way a person would: what it keeps commands from doing. */
function sandboxInWords(sandbox: SlashContext['sandbox']): string {
	if (!sandbox) return 'Not set up yet'
	if (sandbox.unconfined) return 'Off. Commands run on this computer with your access.'
	return `${sandbox.environment ?? 'On'}${sandbox.enforced.length > 0 ? ` · limits ${sandbox.enforced.join(', ')}` : ''}`
}

export function renderStatus(ctx: SlashContext, details = false): string {
	if (!details)
		return `${statusCard(statusRows(ctx), ctx.columns)}\n/config changes settings · /status details for the full report`
	const lines = [
		`Provider: ${ctx.providerSummary ?? 'none — run /model to choose one'}`,
		`Model: ${ctx.modelSummary ?? 'not selected'}`,
		`Working directory: ${homePath(ctx.cwd)}`,
		...installationRows().map(
			([key, value]) => `${key}: ${key === 'Executable' ? homePath(value) : value}`,
		),
		...(ctx.sessionId ? [`Conversation: ${ctx.sessionId}`] : []),
		...renderPermissions(
			ctx.permissions,
			details,
			sandboxRunsShellUnasked(ctx.sandbox ?? undefined),
		).split('\n'),
	]
	const sandbox = ctx.sandbox
	if (!sandbox) {
		lines.push('Sandbox: not resolved yet.')
	} else if (sandbox.unconfined) {
		lines.push('Sandbox: commands are not confined; they have this shell’s access.')
	} else {
		lines.push(
			`Sandbox: ${sandbox.environment ?? 'active'}; enforces ${sandbox.enforced.join(', ') || 'no reported restrictions'}.`,
		)
	}
	if (sandbox?.workspace === 'ephemeral') {
		lines.push('Files: temporary files; removed when the reply ends.')
	} else if (sandbox?.workspace === 'working-directory' || sandbox?.workspace === 'host') {
		lines.push('Files: real project files; edits persist.')
	}
	const lockNote = customisationLockNote()
	if (lockNote !== undefined) lines.push(lockNote)
	if (details) {
		for (const dir of ctx.directories?.() ?? []) lines.push(`Additional directory: ${dir}`)
		for (const note of bothFilesNotes(ctx.cwd)) lines.push(`Settings files: ${note}`)
		if (sandbox) {
			lines.push(
				`Required isolation: ${sandbox.required.length > 0 ? sandbox.required.join(', ') : 'none'}.`,
			)
			if (sandbox.required.length > 0)
				lines.push('Without the required isolation, Namzu will not start.')
		}
		lines.push('/status config for setting sources; /status tools for available tools.')
	}
	if (ctx.usage) lines.push(`Spend (latest reply): ${costAmount(ctx.usage.cost)}`)
	if (!details) lines.push('/status details for rules and file details.')
	return lines.join('\n')
}

function applyRuleEdit(
	ctx: SlashContext,
	edit: { readonly ok: boolean; readonly message: string },
): string {
	if (!edit.ok) return edit.message
	if (!ctx.reloadPermissionRules) return `${edit.message} It applies when a new session starts.`
	try {
		ctx.reloadPermissionRules()
		return `${edit.message} Applied to later calls. Other permission layers and sandbox restrictions still apply.`
	} catch (cause) {
		return `${edit.message} Not applied to this session: ${cause instanceof Error ? cause.message : String(cause)}. The previous policy remains active.`
	}
}

/** The answer to `/permissions rules|add|remove|denied|dirs`; undefined for anything else. */
function permissionRulesReply(ctx: SlashContext, args: readonly string[]): string | undefined {
	const word = args[0]?.toLowerCase()
	if (word === 'rules') {
		const only = args[1]?.toLowerCase()
		if (args.length > 2 || (only !== undefined && !isPermissionEffect(only))) {
			return 'Usage: /permissions rules [allow|ask|deny]'
		}
		try {
			// A folder that is not trusted has its own files left unread, so their rules decide nothing.
			const entries = ruleEntries(
				readPermissionLayers({
					cwd: ctx.cwd,
					...(isTrusted(ctx.cwd) ? {} : { includeProject: false }),
				}),
			)
			// An answer given at a prompt is held in memory for this conversation
			// and saved to the project's local file. One the file does not carry
			// (it could not be written, or was edited out since) is listed too, so
			// every rule that decides a call is on the screen.
			const held = ruleEntries([
				{
					source: 'local-file',
					path: LOCAL_SETTINGS_FILE,
					permissions: permissionsForAllows(ctx.rememberedAllows?.() ?? []),
				},
			])
				.filter((held) => !entries.some((e) => e.effect === held.effect && e.rule === held.rule))
				.map((held) => ({ ...held, source: 'this conversation only' }))
			return renderRules([...entries, ...held], only as PermissionEffect | undefined)
		} catch (cause) {
			return `Could not read the permission rules: ${cause instanceof Error ? cause.message : String(cause)}`
		}
	}
	if (word === 'add') {
		const effect = args[1]?.toLowerCase()
		const rule = args.slice(2).join(' ').trim()
		if (!isPermissionEffect(effect) || rule === '') {
			return 'Usage: /permissions add <allow|ask|deny> <rule>, for example /permissions add allow Bash(git status *)'
		}
		return applyRuleEdit(ctx, addLocalRule(ctx.cwd, effect, rule))
	}
	if (word === 'remove') {
		const rule = args.slice(1).join(' ').trim()
		if (rule === '') return 'Usage: /permissions remove <rule>'
		const edit = removeLocalRule(ctx.cwd, rule)
		// An answer held for this conversation only is in no file; it goes here.
		const forgot = ctx.forgetRememberedAllow?.(rule) === true
		if (!forgot) return applyRuleEdit(ctx, edit)
		const held = 'It is no longer held for this conversation either.'
		if (edit.ok) return applyRuleEdit(ctx, { ok: true, message: `${edit.message} ${held}` })
		const gone = `Removed ${rule} from the answers held for this conversation; that applies to later calls.`
		return edit.missing === true ? gone : `${edit.message} ${gone}`
	}
	if (word === 'denied') return renderRecentDenials(ctx.recentDenials?.())
	if (word === 'dirs') {
		const added = ctx.directories?.() ?? []
		return [
			'Folders the file tools can reach',
			`  ${ctx.cwd}  (working folder)`,
			...added.map((dir) => `  ${dir}`),
		].join('\n')
	}
	return undefined
}

export function renderPermissions(
	permissions: SlashContext['permissions'],
	details = false,
	sandboxedShell = false,
): string {
	const current = permissions.currentMode()
	const effective = current.mode
	const lines = [
		`Permissions: ${permissionModeLabel(effective)}. ${permissionModeDescription(effective, { sandboxedShell })}`,
	]
	if (!details) return lines.join('\n')
	if (current.source === 'launch-bypass')
		lines.push('Selected at launch with --dangerously-skip-permissions.')
	if (current.source === 'launch-flag') lines.push('Selected at launch with --permission-mode.')
	if (current.source === 'config-default')
		lines.push('Selected by permissions.defaultMode in your configuration.')
	if (current.source === 'auto-default' && current.mode === 'classify')
		lines.push(
			'Namzu’s default for the terminal. To start by asking instead, set permissions.defaultMode: prompt in ~/.namzu/config.yaml.',
		)
	lines.push('Explicit deny rules and the built-in safety gate apply in every mode.')
	if (current.mode === 'plan')
		lines.push('Plan mode also blocks writes that an allow rule would otherwise permit.')
	const exempt = permissions.neverPrompted()
	if (exempt.length > 0) {
		lines.push(`Tools exempt from ordinary prompts: ${exempt.join(', ')}.`)
		lines.push(
			'Destructive calls still require review; the selected mode decides whether to allow, ask or refuse. Plan mode still requires read-only tools.',
		)
	}
	if (effective === 'prompt' || effective === 'accept-edits' || effective === 'plan') {
		lines.push(
			'Read-only agents (explore, or an agent file with readOnly: true) on the conversation’s model start without asking; each call they make is still reviewed. A permissions rule Agent: "ask" asks about every launch.',
		)
	}
	if (permissions.rules.length > 0) {
		lines.push(
			`Rules (${permissions.rules.length}):`,
			...permissions.rules.map((rule) => `  ${describeRule(rule)}`),
		)
	} else {
		lines.push('No custom rules. Configure permissions in namzu.config.json.')
	}
	return lines.join('\n')
}

/** Render the exact session control without inventing a global effort menu. */
export function renderReasoningEffort(ctx: SlashContext): string {
	if (!ctx.providerSummary) {
		return 'No model is connected yet — pick a provider with /model before selecting reasoning effort.'
	}
	const current = ctx.reasoningEffort.current()
	const lines = [
		`Current reasoning effort: ${current ?? 'provider default'}.`,
		`Model: ${ctx.modelSummary ?? 'provider default'}.`,
	]
	const offered = ctx.reasoningEffort.levels
	if (offered === undefined) {
		lines.push(
			'Selectable levels: unavailable — this model or one usable fallback cannot enumerate an exact menu.',
		)
	} else if (offered.length === 0) {
		lines.push('Selectable levels: none — the usable provider chain has no common effort level.')
	} else {
		lines.push(`Selectable for every usable provider-chain member: ${offered.join(', ')}.`)
		lines.push(`Use /effort <${offered.join('|')}> or /effort default.`)
	}
	lines.push(
		'Applies to future replies in this conversation; /model resets it. Agents and manual summarising keep their own provider defaults.',
	)
	return lines.join('\n')
}

/**
 * One rule, as a line an operator can check against what they wrote.
 *
 * Every arm is spelled out and the default is a `never`, so a ninth rule type
 * fails the build here instead of printing its own name. The previous version
 * handled two of the eight and returned `rule.type` for the rest — and the
 * most common config in existence compiles to `custom_pattern`, so a
 * per-argument rule someone wrote as `"git push*" = "deny"` was reported to
 * them as the single word `custom_pattern`.
 *
 * The kernel exports a `describeRule` of its own, deliberately not reused: it
 * is phrased to tell a MODEL why one call was refused ("denied by name … so a
 * different input will not change it"). This one is a table of standing policy
 * for a person. Same facts, different question.
 */
function describeRule(rule: AuthorizationRule): string {
	switch (rule.type) {
		case 'deny_by_name':
			return `deny   ${rule.toolNames.join(', ')}`
		case 'allow_by_name':
			return `allow  ${rule.toolNames.join(', ')}`
		case 'by_source': {
			const verb = rule.decision === 'review' ? 'review' : rule.decision
			return `${verb}  tools from source ${rule.sources.join(', ')}`
		}
		case 'allow_by_category':
			return `allow  any tool in category: ${rule.categories.join(', ')}`
		case 'allow_by_tier':
			return `allow  any tool in tier: ${rule.tiers.join(', ')}`
		case 'allow_read_only':
			return 'allow  any tool that only observes'
		case 'deny_dangerous_patterns':
			return 'refuse the commands that cannot be undone, ask about the other dangerous ones'
		case 'argument_pattern': {
			const verb = rule.decision === 'deny' ? 'deny  ' : 'allow '
			return `${verb} ${rule.toolNames.join(', ')} when ${rule.argument} matches ${rule.pattern}`
		}
		case 'custom_pattern': {
			// The pattern is shown as the regex it compiled to, which is not
			// what the operator typed — a `permissions` table turns
			// `"git push*"` into `^bash .*git push.*$`. Shown anyway: the
			// compiled form is what actually decides, and inventing a
			// prettier one would be reporting a rule that is not in force.
			const verb = rule.decision === 'deny' ? 'deny  ' : 'allow '
			const where = rule.target === 'both' ? 'name+args' : rule.target
			return `${verb} ${where} matching ${rule.pattern}`
		}
		case 'predicate':
			return `decide  ${rule.description}`
		default: {
			const exhaustive: never = rule
			return `unrecognised rule: ${JSON.stringify(exhaustive)}`
		}
	}
}

/** The delegate roster, and an honest answer when there is none. */
function userCommandOrigin(command: UserCommand): string {
	if (command.source === 'skill') return 'Skill'
	if (command.source === 'plugin') return 'Plugin command'
	return command.source === 'project' ? 'Project command' : 'User command (all projects)'
}

/**
 * The hint to show after a command name the person has finished typing.
 *
 * Only for `/<name> ` with nothing after the space: once an argument starts,
 * the hint has done its job. A command with no `argument-hint` shows none.
 */
export function argumentHintFor(
	value: string,
	userCommands: readonly UserCommand[],
): string | undefined {
	const m = /^\/([\w-]+) $/.exec(value)
	if (!m) return undefined
	return userCommands.find((command) => command.name === m[1])?.argumentHint
}

/** Letters that differ between two words, counting an insert, a delete, a swap of one letter or a transposition. */
function editDistance(a: string, b: string): number {
	const rows: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i])
	for (let j = 1; j <= b.length; j++) (rows[0] as number[])[j] = j
	for (let i = 1; i <= a.length; i++) {
		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1
			let best = Math.min(
				((rows[i - 1] as number[])[j] as number) + 1,
				((rows[i] as number[])[j - 1] as number) + 1,
				((rows[i - 1] as number[])[j - 1] as number) + cost,
			)
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
				best = Math.min(best, ((rows[i - 2] as number[])[j - 2] as number) + 1)
			}
			;(rows[i] as number[])[j] = best
		}
	}
	return (rows[a.length] as number[])[b.length] as number
}

/**
 * The one command a mistyped name most likely meant, as ` Did you mean /x?`,
 * or an empty string. At most two letters off (one for names of four letters
 * or fewer); a tie between two names suggests nothing.
 */
export function didYouMean(name: string, known: readonly string[]): string {
	const typed = foldForSearch(name)
	if (typed.length === 0) return ''
	const limit = typed.length <= 4 ? 1 : 2
	let best: string | undefined
	let bestDistance = Number.POSITIVE_INFINITY
	let tied = false
	for (const candidate of new Set(known)) {
		const distance = editDistance(typed, foldForSearch(candidate))
		if (distance > limit) continue
		if (distance < bestDistance) {
			best = candidate
			bestDistance = distance
			tied = false
		} else if (distance === bestDistance) tied = true
	}
	return best !== undefined && !tied && bestDistance > 0 ? ` Did you mean /${best}?` : ''
}

export function runSlash(
	line: string,
	ctx: SlashContext,
	builtins: readonly SlashCommand[] = CLI_LOCAL_COMMANDS,
): SlashAction | null {
	const parsed = parseSlash(line)
	if (!parsed) return null

	const { builtin: cmd, user } = resolveSlashCommand(parsed.name, builtins, ctx.userCommands)
	if (cmd) {
		const commandContext = { ...ctx, builtins }
		const reason = cmd.unavailable?.(commandContext)
		return reason
			? { kind: 'message', role: 'system', content: reason }
			: cmd.action(commandContext, parsed.args)
	}

	if (!user) {
		const renamed = RENAMED_SLASH[parsed.name]
		if (renamed) {
			return { kind: 'message', role: 'system', content: `This command is now \`${renamed}\`.` }
		}
		const usage = keywordUsage(parsed.name)
		if (usage) return { kind: 'message', role: 'system', content: usage }
	}
	if (user) {
		const expanded = expandCommand(user, parsed.args.join(' '))
		return expanded.ok
			? {
					kind: 'prompt',
					text: expanded.prompt,
					expansion: {
						commandName: user.name,
						commandArgs: parsed.args.join(' '),
						commandSource: user.source,
					},
					...(expanded.shell ? { shell: expanded.shell } : {}),
					...(user.source === 'skill' && user.hooksSource !== undefined
						? {
								skillHooks: {
									name: user.name,
									dirPath: dirname(user.path),
									hooksSource: user.hooksSource,
								},
							}
						: {}),
				}
			: { kind: 'message', role: 'system', content: expanded.reason }
	}

	const retiredParsed = retiredSkillNotice(parsed.name)
	if (retiredParsed) return { kind: 'message', role: 'system', content: retiredParsed }
	return {
		kind: 'message',
		role: 'system',
		content: `Unknown command: /${parsed.name}.${didYouMean(parsed.name, [
			...builtins.map((c) => c.name),
			...ctx.userCommands.map((c) => c.name),
		])} Try /help.`,
	}
}
