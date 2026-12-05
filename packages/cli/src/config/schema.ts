/**
 * Public @namzu/cli configuration vocabulary.
 *
 * Runtime admission lives in `load.ts`, beside the source/precedence facts it
 * needs for actionable errors. Keeping this file declarative makes the public
 * type the one list of settings while the loader's total reader map forces a
 * validation decision whenever that list grows.
 */

import type {
	ReasoningEffort,
	ShellHookEvent,
	ShellHookHandler,
	ShellHooksConfig,
} from '@namzu/sdk'
import type { McpServersConfig } from '../integrations/mcp/servers.js'
import type { PolicyEntry } from '../integrations/plugins/fetch/policy.js'
import type { FormatName } from '../output/index.js'
import type { BrowserSitesConfig } from '../permissions/browser-sites.js'
import type { PermissionChecksConfig } from '../permissions/checks.js'
import type { PermissionsConfig } from '../permissions/rules.js'
import type { PermissionSettings } from '../permissions/settings.js'
import type { ThemeSetting } from '../tui/theme-palettes.js'
import type { CustomisationLockSetting } from './customisation-lock.js'
import type { ToolResultScreenConfig } from './tool-result-screens.js'

/**
 * What one profile may set.
 *
 * Executable plugins are intentionally excluded as well as nested profiles:
 * `NAMZU_PROFILE` may select a declared profile, and ambient shell state must
 * not be able to turn code loading on.
 */
export type ProfileConfig = Omit<NamzuCliConfig, 'profiles' | 'plugins'>

export type ProfilesConfig = Readonly<Record<string, ProfileConfig>>

/** The two operator-visible moments the TUI can notify about. */
export type TerminalNotificationEvent =
	| 'turn-settled'
	| 'approval-required'
	| 'idle-prompt'
	| 'agent-message'

/** Escape protocol used for an opted-in terminal notification. */
export type TerminalNotificationMethod = 'osc9' | 'bel' | 'kitty' | 'ghostty'

export interface TuiConfig {
	/**
	 * Notify for TUI events through the terminal itself.
	 *
	 * Absent means `turn-settled`, `approval-required` and `idle-prompt` (the
	 * "waiting for your input" notice after a minute of quiet). `false` turns
	 * them all off. `true` enables `turn-settled` and `approval-required`; a
	 * list enables only the named events (`agent-message`, which lets the model
	 * send its own one-line notification when a long task is done, is never on
	 * unless named), and an empty list explicitly disables all of them.
	 * No command is started and no conversation content is included.
	 */
	readonly notifications?: boolean | readonly TerminalNotificationEvent[]
	/** Terminal protocol to write. Defaults to `osc9`. */
	readonly notificationMethod?: TerminalNotificationMethod
	/**
	 * Play a short chime when a turn needs you back: a soft rising pair when a
	 * turn that ran for ten seconds or more finishes, a double tap when it stops,
	 * fails or waits for approval. On by default; `false` turns it off. It plays
	 * where Namzu runs (so not over SSH) and is separate from `notifications`.
	 * `NAMZU_NO_SOUND=1` in the environment turns it off whatever this says.
	 */
	readonly sound?: boolean
	/**
	 * The key that puts `namzu workspaces` in navigate mode: `ctrl+<letter>` or
	 * `ctrl+space`. Absent means `ctrl+b`. Keys a terminal program needs for itself
	 * (`ctrl+c`, `ctrl+d`, `ctrl+z`) and the ones that are Tab, Enter, Backspace or
	 * Escape cannot be used. Pressing it twice sends it to the session.
	 */
	readonly workspacesPrefix?: string
	/**
	 * Which screen the left arrow on an empty message box and `namzu agents` open: `agents`
	 * (workspaces with their sessions and each session's agents as a list; the default) or
	 * `sidebar` (the earlier screen: a sidebar beside tiled panes). `sidebar` is on its way
	 * out and is removed in the next major.
	 */
	readonly workspacesScreen?: 'agents' | 'sidebar'
	/**
	 * @deprecated The name from before `namzu workspaces` was renamed. It is still read
	 * when `workspacesPrefix` is absent; move the value to `workspacesPrefix`. Removed in the next major.
	 */
	readonly spacesPrefix?: string
	/**
	 * How much of the mouse `namzu workspaces` captures: `full` (clicks, drags and the
	 * wheel; lets you drag to select text inside a pane), `scroll` (the wheel only) or
	 * `off` (nothing, so your terminal keeps its own selection and the screen is driven
	 * by keys). Absent means `full`. `NAMZU_DISABLE_MOUSE` and
	 * `NAMZU_DISABLE_MOUSE_CLICKS` in the environment override it.
	 */
	readonly mouse?: 'full' | 'scroll' | 'off'
	/**
	 * Whether text selected with the mouse in `namzu workspaces` is copied the moment the
	 * button is released. Absent means `true`. When `false`, ctrl+c copies the selection.
	 */
	readonly copyOnSelect?: boolean
	/**
	 * The colours the terminal UI is drawn in: `auto` (follow the terminal's
	 * light or dark background), `dark`, `light`, `dark-daltonized`,
	 * `light-daltonized`, `dark-ansi` or `light-ansi`. Absent means `dark`.
	 * Taken from your own config files only: a project file cannot restyle
	 * your terminal, so it is ignored there. `/theme` sets it.
	 */
	readonly theme?: ThemeSetting
	/**
	 * Turn off the working line's moving highlight and the composer's pulse.
	 * Absent or `false` means motion is on. Your own config files only.
	 */
	readonly reducedMotion?: boolean
	/**
	 * Whether the model's task checklist is open above the message box (every
	 * task, up to five rows) rather than folded to the one current step.
	 * Ctrl+T flips it and saves it here. Absent or `false` means folded. Your own
	 * config files only.
	 */
	readonly showExpandedTodos?: boolean
	/**
	 * Show a waited-on agent's last calls under it while it runs, one block for a
	 * batch that finished, and the calls behind a finished agent's row. Off keeps
	 * the one-line group and the two rows per agent. Default on. Your own config
	 * files only.
	 */
	readonly agentCalls?: boolean
	/**
	 * Draw the terminal UI on the alternate screen with its own scrolling (mouse
	 * wheel, PgUp and PgDn, Home and End, and the mouse) instead of the terminal's
	 * scrollback. Absent or `true` means fullscreen; `false` keeps the scrollback.
	 * `NAMZU_FULLSCREEN=1` or `=0` in the environment overrides it. Your own
	 * config files only.
	 */
	readonly fullscreen?: boolean
	/**
	 * Rows one mouse-wheel notch scrolls the fullscreen view, from 1 to 20. Absent
	 * means 3. For terminals that send several wheel reports per physical notch.
	 * Your own config files only.
	 */
	readonly wheelRows?: number
	/**
	 * Whether a fast run of wheel notches speeds up in the fullscreen view. Absent
	 * or `true` means it does; `false` makes every notch the plain step. Your own
	 * config files only.
	 */
	readonly wheelAccel?: boolean
	/**
	 * Whether `←` on an empty message box, while a reply is running and the workspaces
	 * screen is not available, shows "Press ← again to open agents" and then opens the
	 * agents list under the status line. Absent or `true` means it does; `false` leaves
	 * the key alone. Your own config files only.
	 */
	readonly leftArrowOpensAgents?: boolean
	/**
	 * How the message box is edited: `normal` (the usual keys) or `vim` (vim's modes
	 * and keys; it starts in INSERT, Esc goes to NORMAL, `/vim` switches it for the
	 * running session and saves it). Absent means `normal`. Your own config files only.
	 */
	readonly editorMode?: 'normal' | 'vim'
	/**
	 * The one-line recap shown when a person returns to the terminal after a few
	 * minutes away. Absent or `true` means on; only `false` turns it off. The
	 * `NAMZU_RECAP` variable overrides this either way.
	 */
	readonly recap?: boolean
	/**
	 * Show one dim tip under the working row while a reply runs. Default
	 * `true`; only an explicit `false` turns it off. The `Next:` row (the
	 * plan's next task) is not a tip and shows either way.
	 */
	readonly spinnerTips?: boolean
	/**
	 * Close a reply with the `Worked for 24s · done 10:47 PM` line. Default
	 * `true`; only an explicit `false` leaves the line out, for live and
	 * restored replies alike. A reply that delegated work still says what its
	 * agents came to, without the duration.
	 */
	readonly showTurnDuration?: boolean
	/**
	 * Start a reply by itself when a `!` command ends, so the model answers the
	 * output the way it answers a message. Default `true`; only an explicit
	 * `false` records the command and its output without a reply (the model
	 * still reads it with your next message).
	 */
	readonly respondToShellCommands?: boolean
	/**
	 * Colour the syntax of a fenced code block that names a language it knows
	 * (keywords, strings, numbers, comments, names, and the added and removed
	 * lines of a diff). Default `true`; only an explicit `false` draws every
	 * code block in the one code colour. The text is the same either way. Your
	 * own config files only.
	 */
	readonly syntaxHighlight?: boolean
	/**
	 * The most cells a line of prose (paragraphs, headings, lists, quotes) is
	 * wrapped to, at least 40. Tables and code keep the full width. Absent means
	 * no cap. Your own config files only.
	 */
	readonly maxProseWidth?: number
	/**
	 * Ask the terminal to show its own progress indicator (OSC 9;4) while a reply
	 * runs. On by default in every interactive terminal except under tmux or
	 * screen and on a `dumb` terminal; `false` turns it off, `true` turns it on
	 * even there. Your own config files only.
	 */
	readonly terminalProgressBar?: boolean
}

/** See `NamzuCliConfig.network`. */
export interface NetworkConfig {
	/**
	 * `auto` (default): on in an interactive terminal on a network known to be private, off elsewhere and
	 * for every headless run. `true`: on in an interactive terminal on any network. `false`: off entirely
	 * (no advertisement, no listener).
	 */
	readonly enabled?: 'auto' | boolean
	/** Messages from your other machines: `members` delivers, `hold` always asks first, `off` refuses. */
	readonly acceptMail?: 'members' | 'hold' | 'off'
	/** What this machine is called to the others; absent means its host name. At most 40 characters. */
	readonly machineName?: string
	/**
	 * Whether a new machine on your network joins without asking you: `trusted-networks` (default) when it is
	 * on a network you marked as trusted, `always` on any private network (anyone on that network can then
	 * join), `never` to be asked every time.
	 */
	readonly autoAdmit?: 'trusted-networks' | 'always' | 'never'
	/**
	 * Whether another Namzu of yours on this same computer joins without asking: it must prove it holds this
	 * computer's secret (see `namzu peers same computer`). Default true; `false` asks for each one.
	 */
	readonly sameComputer?: boolean
}

/** See `NamzuCliConfig.teams`. */
export interface TeamsConfig {
	/**
	 * Whether the `Agent` tool, given a name, starts a teammate: a long-lived helper with its own
	 * conversation that can message the others and share a task list. Default false. The `NAMZU_TEAMS`
	 * variable and the `--teams` flag turn it on for one run; neither turns it on in a headless run.
	 */
	readonly enabled?: boolean
	/** Most teammates alive at once in one conversation. Default 5; at most 16. */
	readonly maxTeammates?: number
	/** Minutes a teammate with nothing to do waits before it ends. Default 30; at most 1440. */
	readonly idleExitMinutes?: number
	/** Seconds a teammate has to answer a shutdown request before it is stopped. Default 20; at most 600. */
	readonly shutdownGraceSeconds?: number
}

/** Release channel the background updater follows. */
export type UpdateChannel = 'latest' | 'stable'

/** See `NamzuCliConfig.updates`. */
export interface UpdatesConfig {
	/**
	 * Install a newer version in the background. Absent means on for a person
	 * at a terminal and off in CI; `true` asks for it everywhere the terminal
	 * runs, `false` leaves only the footer notice. `NAMZU_AUTO_UPDATE`
	 * overrides this either way.
	 */
	readonly auto?: boolean
	/** `latest` (default) or `stable`. `NAMZU_UPDATE_CHANNEL` overrides it. */
	readonly channel?: UpdateChannel
	/** `false` stops the background look for a newer version altogether, notice included. */
	readonly check?: boolean
}

/** Where the CLI may discover executable plugin bundles. */
export type PluginScope = 'project' | 'user'

/**
 * Shell hooks are the kernel's contract (`@namzu/sdk` `plugin/shell-hook`);
 * the config file carries its shape and nothing more. Aliased here so the
 * loader and the session option name the same types the kernel exports.
 */
export type HookEvent = ShellHookEvent
export type HookEntry = ShellHookHandler
export type HooksConfig = ShellHooksConfig

/** See `NamzuCliConfig.limits`. */
export interface TurnLimitsConfig {
	/** Per model call output allowance, including reasoning. Omitted keeps 8192. Must be positive. */
	readonly maxResponseTokens?: number
	/**
	 * Most reasoning, in tokens, one model call may stream before it has made a
	 * call. Past it the call is cut short and the model is asked to act. Omitted
	 * keeps the default (24,000 at medium effort and above); 0 removes the cap.
	 */
	readonly maxReasoningTokens?: number
	/**
	 * `true` asks a turn that tries to end after changing files without running a
	 * test, lint or typecheck to check first, once. Off by default.
	 */
	readonly doneGate?: boolean
	/**
	 * How many times in a row a hook may refuse to let a turn end before Namzu
	 * ends it anyway, with one notice naming the hook. Omitted keeps 8; 0
	 * removes the limit. A tool call between refusals starts the count over.
	 */
	readonly maxHookRefusals?: number
	/** Main-loop iterations one turn may make. Omitted or 0 means unlimited. */
	readonly maxIterations?: number
	/** Aggregate prompt and completion tokens for the turn and descendants. Omitted or 0 means unlimited. */
	readonly tokenBudget?: number
	/** Total turn duration in milliseconds. Omitted or 0 means unlimited. */
	readonly timeoutMs?: number
	/**
	 * Dollars one turn may spend, priced from the model's rates, before it stops
	 * with `cost_limit`. Omitted or 0 means unlimited. `namzu exec
	 * --max-budget-usd` overrides it for one run. The check runs between model
	 * calls, so the last call can finish past the limit. A model with no known
	 * rate is refused rather than allowed to spend unmeasured.
	 */
	readonly costLimitUsd?: number
	/**
	 * Milliseconds a headless `namzu exec` may spend waiting out provider
	 * pauses — a rate limit, an outage — resuming from its checkpoint after
	 * each, before it stops with exit code 75. Default 0: a pause ends it at once.
	 */
	readonly waitForProviderMs?: number
}

/** See `NamzuCliConfig.goal`. */
export interface GoalCliConfig {
	/**
	 * What ends a goal. `model` (the default today): the model's report that the
	 * goal is met ends it. `record`: the kernel reads the record of the work done
	 * for the goal first, and the goal ends as that record allows (confirmed,
	 * stated and not checked, or not confirmed). A goal set with
	 * `--confirmed-by` keeps its own choice. The default is intended to become
	 * `record` in a later major release.
	 */
	readonly confirmedBy?: 'model' | 'record'
	/**
	 * The most automatic turns one goal may be given before it stops (a backstop,
	 * not the way a goal normally ends). Default 1000. `/goal resume` raises a
	 * stopped goal to this when it is larger.
	 */
	readonly maxRounds?: number
	/**
	 * Pause a goal for a check-in after this many automatic turns, and again after
	 * each further batch. The pause says what has been spent; `/goal resume`
	 * continues with no count reset. Default 0: no check-ins. A positive number turns them on.
	 */
	readonly checkInEvery?: number
	/** Tokens a goal's automatic turns may spend; one last turn is given at the budget. Unset: no budget. */
	readonly tokenBudget?: number
	/**
	 * Automatic turns in a row that change nothing, or end on the same failure,
	 * after which a goal stops. Default 3.
	 */
	readonly stallRounds?: number
	/**
	 * The model that checks a goal's completion report when the decision model is
	 * on, as `provider/model` or a model of the current provider. Unset: the
	 * model for quick tasks.
	 */
	readonly judgeModel?: string
	/**
	 * Commands Namzu itself runs when each round of a goal ends. The goal is
	 * complete only when every one of them passed on the files as they are. Each
	 * entry is `{ command: [program, ...arguments], name?, cwd?, timeoutMs? }`: the
	 * command is a list of words, never a line for a shell, `cwd` is a folder inside
	 * the project and `timeoutMs` defaults to five minutes. Read from your own
	 * settings, or from a project folder you trusted; a folder you have not trusted
	 * never contributes (its files are not read), and a list from a project's own
	 * file runs only after you approve that exact list for the folder. The list is
	 * shown when a goal starts and fixed for that goal. Unset: no gates.
	 */
	readonly gates?: readonly GoalGateConfig[]
	/**
	 * Rounds in a row that may end with a failing gate before the goal stops and
	 * names the gates that failed. Default 3.
	 */
	readonly gateMaxFailures?: number
	/**
	 * Whose file `gates` came from: `user` for your own settings, the managed file
	 * or a launch flag, `project` for a file kept in the folder. Set by the loader;
	 * a settings file that names it is refused. Gates from a project's file run
	 * only after you approve that exact list for the folder.
	 */
	readonly gatesFrom?: 'user' | 'project'
}

/** One entry of `goal.gates`; see {@link GoalCliConfig.gates}. */
export interface GoalGateConfig {
	readonly command: readonly string[]
	readonly name?: string
	readonly cwd?: string
	readonly timeoutMs?: number
}

/** See `NamzuCliConfig.handBack`. */
export interface HandBackCliConfig {
	/**
	 * Offer the model a way to hand a task back to a person when it cannot be
	 * done as specified (`hand_back_task`). On by default; `false` removes the tool
	 * and leaves the system prompt unchanged.
	 */
	readonly enabled?: boolean
}

/** See `NamzuCliConfig.worktrees`. */
export interface WorktreesCliConfig {
	/** A new worktree's branch is `<branchPrefix>/<name>`. Default `namzu`. */
	readonly branchPrefix?: string
	/** The folder new worktrees are made in. Absent means `<NAMZU_HOME>/projects/<slug>/worktrees`. */
	readonly location?: string
	/** Folders of the project a new worktree holds; the rest is left out of its files. */
	readonly sparseFolders?: readonly string[]
	/**
	 * What a new worktree starts from: `head` (default) is the committed HEAD of the checkout you run
	 * it in, so unpushed commits are present; `default` is the remote's default branch (`origin`),
	 * fetched first, for a clean start. When the remote cannot be reached the last fetched copy is
	 * used, and with none, HEAD, with a notice.
	 */
	readonly baseRef?: 'head' | 'default'
	/**
	 * Folders of the main checkout, written from its top (`node_modules`), that a new worktree links
	 * to instead of copying or reinstalling. None by default. A folder that is absolute, leaves the
	 * project, or whose real place is outside it is refused.
	 */
	readonly symlinkDirectories?: readonly string[]
}

/** How long a conversation sits idle before it is archived. */
export type ArchiveInactiveAfter = 'never' | '1d' | '7d' | '30d'

/** See `NamzuCliConfig.workflow`. */
export interface WorkflowCliConfig {
	/**
	 * Whether the `workflow` tool is offered to the model. Default true. `false` leaves it out of
	 * every conversation started afterwards, and hypermode then delegates with the `Agent` tool.
	 */
	readonly enabled?: boolean
	/**
	 * Whether typing the mode's keyword (`hypermode`, `workflow`) in a message opts that message in.
	 * Default true. `false` leaves those words as plain words; the `/effort hypermode` option and the
	 * `workflow` tool itself are unaffected.
	 */
	readonly keywordTrigger?: boolean
	/** Agents one workflow runs at once. Default `min(16, CPUs - 2)`, at least 2; at most 16. */
	readonly maxConcurrency?: number
	/** Agents one workflow run may start. Default 1000; at most 1000. */
	readonly maxAgents?: number
	/**
	 * How big a workflow the model is advised to write: `small` (under 5 agents),
	 * `medium` (under 10, the default), `large` (under 50) or `unrestricted`
	 * (no advice). A guideline, not a limit. Also sets when the rail warns of a
	 * large run.
	 */
	readonly sizeGuideline?: 'unrestricted' | 'small' | 'medium' | 'large'
	/**
	 * Total tokens a running workflow may spend, or be on course to spend,
	 * before the rail warns. Default 1,500,000. The environment variable
	 * `NAMZU_WORKFLOW_SIZE_WARNING_TOKENS` wins when both are set.
	 */
	readonly sizeWarningTokens?: number
}

/** See `NamzuCliConfig.compaction`. */
export interface CompactionCliConfig {
	/** Automatic-summary window, bounded by the real model context without redefining it. */
	readonly autoCompactWindowTokens?: number
	/**
	 * `false` stops the compaction the context size starts. `/compact` still
	 * works, and a prompt the provider refuses as too large is still relieved
	 * once, so a conversation that outgrows the window is not lost mid-turn.
	 * Default `true`. The environment variable `NAMZU_DISABLE_AUTO_COMPACT`
	 * (`1` or `true`) turns it off.
	 */
	readonly autoCompact?: boolean
	/**
	 * Summarise when the context reaches this percent of the window (1 to 100).
	 * Absent, the trigger is derived from the window less room for the reply.
	 * The environment variable `NAMZU_AUTOCOMPACT_PCT` sets it.
	 */
	readonly autoCompactPercent?: number
	/** Bounded historical evidence recall in recorded conversations. Default true; false disables it. */
	readonly recallEvidence?: boolean
	/** Resolve follow-up search references with a metered model call when recall is enabled. Default true. */
	readonly resolveEvidenceQueries?: boolean
	/** Retained overflow preview in recorded conversations; default 4,000 chars. 0 keeps the ordinary 40,000-char budget. */
	readonly retainedToolPreviewChars?: number
	/** Mask exact repeated read-only observations in model requests; enabled unless false. */
	readonly deduplicateObservations?: boolean
	/**
	 * Which context-management strategy the kernel runs. `salience` is the
	 * default: every message scored, the context held near half the window
	 * (see the SDK's compaction module). `structured` is the previous
	 * behaviour — positional retention, a pass only at the trigger.
	 */
	readonly strategy?: 'structured' | 'salience'
	/**
	 * `salience` only: how far below the soft target (half the window), as a
	 * fraction of the window from 0 to 1, a pass sheds. A pass still starts at
	 * the soft target and then keeps going until the context is this much
	 * lower, so the next pass comes only after that room is used rather than
	 * on the next turn. Fewer passes and a request rewritten once per stretch
	 * instead of once per turn; the context is held that much lower. Absent,
	 * the terminal uses `0.05` with the `salience` strategy; `0` restores a
	 * pass that sheds to the soft target and no further.
	 */
	readonly softTargetHeadroom?: number
	/**
	 * The model's context window, in tokens, when the kernel's table for the
	 * model is wrong or a project wants compaction to run earlier than the
	 * real window would make it. Absent means the kernel resolves it from
	 * the model, which is right for almost every project.
	 */
	readonly contextWindowTokens?: number
	/**
	 * Use consolidation (one `learning` entry) instead of the default
	 * extracted-claim promoter when the turn ends. Both write to the project's
	 * memory store. This selects the writer; `memory.recall` controls retrieval.
	 */
	readonly consolidate?: boolean
	/**
	 * Compact a large conversation nobody is using just before its one-hour
	 * prompt cache expires, so coming back does not re-write the whole context.
	 * Default `true`. Acts only with `promptCacheTtl: '1h'` on a provider that
	 * reports the cache lifetime; never on one that does not, so with the 5-minute default
	 * cache it does nothing. `false` turns it off.
	 */
	readonly idleCompaction?: boolean
	/**
	 * The smallest context, in tokens, worth compacting while idle. Default
	 * 200,000; values under 100,000 are raised to 100,000. The environment
	 * variable `NAMZU_IDLE_COMPACT_MIN_TOKENS` overrides it.
	 */
	readonly idleCompactionMinTokens?: number
	/**
	 * When you come back to a conversation after the provider's prompt cache
	 * has expired, replace old, large tool results with a short placeholder
	 * (the call's own summary and how to read it again stay) before the first
	 * request, if that saves at least 20,000 tokens. The whole prefix is paid
	 * for at full price at that moment anyway. Default `true`; `false` sends
	 * the old results as they were. Acts only on a provider that reports the
	 * cache lifetime, within the process that saw the last request.
	 */
	readonly clearStaleResultsAfterIdle?: boolean
	/**
	 * How long the provider keeps the prompt cache: `'5m'` (default, the
	 * provider's own) or `'1h'`. Passed to providers that can be asked
	 * (not every provider can be asked). A one-hour cache costs more per write.
	 */
	readonly promptCacheTtl?: '5m' | '1h'
	/**
	 * Let the small model (`smallModel`, else the provider's cheapest text
	 * model) write the compaction summary. Default `true`; with no small model
	 * set aside, or when its call fails, the summary is the one the kernel
	 * extracts without a model. `false` always uses the extracted summary.
	 */
	readonly modelSummary?: boolean
	/**
	 * Write the model summary before it is needed: when the conversation nears
	 * the point where it is shortened, one summary request starts in the
	 * background and is used at once if the conversation it saw is still the
	 * start of this one. Default `true`; it needs a model set aside for
	 * summaries and does nothing when automatic shortening is off. `false`
	 * writes the summary only when it is needed.
	 */
	readonly precompute?: boolean
}

/** See `NamzuCliConfig.computerUse`. */
export interface ComputerUseConfig {
	/** Show stage timings in the operator report. Defaults to true. */
	readonly timings?: boolean
	/**
	 * Offer the computer tools (screen, mouse, keyboard on this computer) in the
	 * terminal app and in Desktop conversations that use this computer. Default
	 * `false`: nothing in a conversation can reach the screen until a person
	 * turns it on. Only the user's file and the managed file can turn it on.
	 */
	readonly enabled?: boolean
	/**
	 * Applications computer use never acts in, as the window list names them
	 * (case and a trailing `.exe` do not matter). Every file may add to the
	 * list; none can take another file's entry out.
	 */
	readonly deniedApps?: readonly string[]
	/**
	 * What computer use does in a browser window. `look` only looks (a page is the browser tool's),
	 * `ask` (the default) asks the person the first time in a conversation and acts after their yes,
	 * `act` clicks and types there like in any other application. A project file can only tighten it.
	 */
	readonly browserWindows?: 'look' | 'ask' | 'act'
}

/** See `NamzuCliConfig.browser`. */
export interface BrowserConfig {
	/**
	 * Mount the browser tools in the interactive terminal. Default `true`.
	 * `exec`, `exec --json`, `drain` and `acp` never mount them; a scheduled
	 * job gets them only through its own grant.
	 */
	readonly enabled?: boolean
	/**
	 * The profile the TUI starts on (`default` when absent). A profile holds
	 * the sites' sign-ins, so a project file may not choose it.
	 */
	readonly defaultProfile?: string
	/** `auto` (default) follows the machine; `windows` forces the Windows browser from WSL; `local` a browser this process launches. */
	readonly engine?: 'auto' | 'windows' | 'local'
	/** `auto` (default) shows a window when there is a display; `always` never does; `never` always does. */
	readonly headless?: 'auto' | 'always' | 'never'
	/** Site key to level (`deny`, `read`, `ask`, `act`); `*` is every other site, `ask` when absent. */
	readonly sites?: BrowserSitesConfig
	/** Leave the browser running when the session ends. Default `false`. */
	readonly keepOpen?: boolean
	/**
	 * What makes a page a sign-in page. `page` (default) stops the turn only
	 * for the known sign-in hosts, a challenge or an HTTP authentication
	 * prompt; any other page that shows a password or code field loads, and
	 * the model is told once that it cannot type one. `address` stops the turn
	 * on any address that looks like a sign-in (`/login`, `/signin`, `/sso`, …).
	 */
	readonly signInDetection?: 'address' | 'page'
	/**
	 * While a turn waits for you to sign in, look at the open browser window
	 * every few seconds (read-only: no clicks, no typing, no cookies) and
	 * continue by itself once the page no longer asks. Default `true`.
	 */
	readonly signInWatch?: boolean
}

/** See `NamzuCliConfig.progressNudge`. */
export interface ProgressNudgeConfig {
	/**
	 * `auto` (default) nudges on the terminal and in Desktop, where a person
	 * watches the work live, and nowhere else. `on` also nudges `namzu exec`
	 * (text output; never `--json`, scheduled runs, Pals or sub-agents).
	 * `off` never nudges.
	 */
	readonly mode?: 'auto' | 'on' | 'off'
	/** Seconds of work, since the person last saw text from the assistant, before the nudge. Default 90. */
	readonly afterSeconds?: number
	/** Tool calls in that stretch before the nudge. Default 6. */
	readonly afterCalls?: number
}

/** Configuration of the local project vector index and its embedding endpoint. */
export interface SemanticSearchConfig {
	readonly mode?: 'auto' | 'on' | 'off'
	readonly provider?: 'ollama' | 'lmstudio' | 'openai-compatible'
	readonly model?: string
	readonly baseUrl?: string
	readonly apiKeyEnv?: string
}

/** See `NamzuCliConfig.codeAnalysis`. */
export interface CodeAnalysisConfig {
	/** Mount the `code_analysis` tool in the terminal, the desktop app and other ACP clients. Default `true`. */
	readonly enabled?: boolean
}

/** See `NamzuCliConfig.imageGeneration`. */
export interface ImageGenerationConfig {
	/** Offer the `generate_image` tool while a subscription plan sign-in is connected. Default `true`. */
	readonly enabled?: boolean
}

/** See `NamzuCliConfig.web`. */
export interface WebConfig {
	/** Web search is live by default. Set off to disable it. */
	readonly search?: 'off' | 'cached' | 'live'
	/** Auto prefers declared native support, otherwise Exa. Explicit choices never silently switch. */
	readonly backend?: 'auto' | 'exa' | 'native'
	/**
	 * Mount `web_fetch` over the guarded provider. Default `true`; each new domain is
	 * asked once. `false` removes the tool.
	 */
	readonly fetch?: boolean
}

export interface MemoryCliConfig {
	/** Recall bounded active project records before each model step. Default true. */
	readonly recall?: boolean
	/** Ground automatic recall in mixed letter/digit identifiers when present. Default true. */
	readonly identifierGrounding?: boolean
	/**
	 * Let the small model choose which stored memories go with a message.
	 * `on` (default): it reads the message and each candidate's title and
	 * description and picks up to three; where there is no small model (the
	 * side route would be the conversation's own model) recall uses its word
	 * match, which then needs two shared words. `off`: the word match alone,
	 * one shared word, as before. The small model sees the message and
	 * memory titles, on your own provider. Your own config and managed
	 * config only; a project file, or a profile in one, cannot set it.
	 */
	readonly select?: 'on' | 'off'
	/**
	 * Let the small model curate what turns learn. `on` (default): a turn's
	 * claims wait in a durable inbox and, off the turn, the small model
	 * compares each with the memories you already have and adds, updates,
	 * replaces or skips; where there is no small model (the side route would
	 * be the conversation's own model) the screened claims are written as
	 * before. `off`: the screened claims are written when the turn ends, with
	 * no inbox and no model. The small model sees the claims and the titles of
	 * related memories, on your own provider. Your own config and managed
	 * config only; a project file, or a profile in one, cannot set it.
	 */
	readonly curation?: 'on' | 'off'
	/**
	 * Days a memory a turn recorded (not one you or Namzu saved) may go
	 * without being recalled before the idle sweep sets it aside as retired.
	 * Default 21. Retired memories stay on disk and `/memory` restores them;
	 * `0` never retires one (exact duplicates are still archived). Counted
	 * from its creation or last recall, and only where recall counts are
	 * known. Your own config and managed config only; a project file, or a
	 * profile in one, cannot set it.
	 */
	readonly retireAfterDays?: number
	/**
	 * Write memory from conversations. Default true. `false`: nothing a
	 * conversation learned is saved as memory (no claim is promoted at the end
	 * of a turn or at compaction, and none is consolidated); memory you save
	 * yourself, `/memory add` and recall are unchanged. Your own config and
	 * managed config only; a project file, or a profile in one, cannot set it.
	 */
	readonly fromConversations?: boolean
	/**
	 * Offer the model a tool that searches this project's earlier
	 * conversations (deferred: one name line in the tool listing until it is
	 * loaded). Default true. `false` removes the tool. Excerpts of past
	 * conversations are sent to the model when it searches. Your own config
	 * and managed config only; a project file, or a profile in one, cannot
	 * set it.
	 */
	readonly searchPastConversations?: boolean
}

/**
 * Session plugin runtime settings.
 *
 * Plugins may import JavaScript hooks and tools, so the runtime is disabled
 * unless an operator opts in explicitly. Project plugins are considered only
 * after the existing project trust gate has pinned the canonical cwd.
 */
export interface PluginConfig {
	/** Start the plugin runtime. Only the exact value `true` enables it. */
	readonly enabled?: boolean
	/** Scan admitted plugin directories. Defaults to `true` once enabled. */
	readonly autoDiscovery?: boolean
	/** Locations the discovery pass may read. Defaults to project and user. */
	readonly allowedScopes?: readonly PluginScope[]
	/** Per-hook deadline in milliseconds. Defaults to the SDK runtime default. */
	readonly hookTimeoutMs?: number
	/**
	 * Plugin folders named with `--plugin-dir` for this launch. Never read
	 * from a file, and loaded even when `enabled` is not set: naming the
	 * folder on the command line is the consent.
	 */
	readonly launchDirs?: readonly string[]
	/**
	 * Marketplaces `namzu plugin marketplace add` and every download from one
	 * refuse. An entry is `*` (every source, local ones too), `owner/repo`,
	 * `owner/*`, `host/path`, `host/*`, a bare host (that host and its
	 * subdomains), `*.host` (its subdomains only) or an absolute folder or file
	 * path (that path and what is under it), `{ address, ref }` (a repository entry bound to a
	 * branch, tag or commit id), `{ hostPattern }` or `{ pathPattern }` (a regular expression over
	 * the host, or over a folder or file source's path). Entries are compared with the
	 * source's normalised address, so `www.`, an scp or ssh spelling and GitHub's
	 * content hosts name the same repository. Checked again on every redirect
	 * hop of a download, and a plugin already installed from a marketplace that
	 * is blocked now is not loaded. Read from the user's own file and the
	 * managed file only; a project or local file cannot set it.
	 */
	readonly blockedMarketplaces?: readonly PolicyEntry[]
	/**
	 * The only marketplace sources that may be added or installed from, in the
	 * entry forms of `blockedMarketplaces`. When it is set, a source it does not
	 * name is refused, and an empty list admits none. A plugin installed from a
	 * marketplace it no longer admits is not loaded. Managed file only: a user,
	 * project or local file cannot set it.
	 */
	readonly allowedMarketplaces?: readonly PolicyEntry[]
	/**
	 * Refuse the launch flags that add plugins or tool servers for one run
	 * (`--plugin-dir` and `--mcp-config`), so none can be added around the
	 * marketplace lists. Managed file only.
	 */
	readonly disableLaunchSources?: boolean
	/**
	 * Limit what the session customises itself from to plugin, managed and built-in sources:
	 * `true` locks skills (and custom commands), agents, hooks and tool servers; a list such as
	 * `[skills, hooks]` locks those surfaces (`skills`, `agents`, `hooks`, `servers`). The user's
	 * own and the project's folders and files are ignored for a locked surface. Managed file only.
	 */
	readonly lockCustomization?: CustomisationLockSetting
}

export interface NamzuCliConfig {
	/** Named endpoints from operator-owned or managed settings. */
	readonly customEndpoints?: readonly import('./custom-endpoints.js').CustomEndpoint[]
	/** Default output format when not overridden by --format. */
	readonly format?: FormatName
	/** Default quiet mode. */
	readonly quiet?: boolean
	/**
	 * Which tools may run without asking, keyed by tool name.
	 *
	 * A value is `"allow" | "ask" | "deny"`, or a table of argument patterns
	 * mapping to those. Absent means every mutating tool prompts, which is what
	 * it meant before this existed — the absence of a policy never widens one.
	 */
	readonly permissions?: PermissionsConfig
	/**
	 * The `permissions` tables of the layers that set one, lowest precedence
	 * first (user, project, local, profile, managed). Filled in by the loader
	 * and never read from a file: `permissions` above is their combined view,
	 * and a call is decided layer by layer, a deny from any layer winning
	 * (`compilePermissionLayers`).
	 */
	readonly permissionLayers?: readonly PermissionsConfig[]
	/**
	 * The mode settings written beside the tool rules in the `permissions`
	 * table (`defaultMode`, `disableBypassMode`, `disableAutoMode`, `outsideRoot`, `autoMode`),
	 * lifted out and combined by the loader with each file's authority applied:
	 * a project file cannot make `bypass` or `auto` the default. Never read from
	 * a file as a key of its own.
	 */
	readonly permissionSettings?: PermissionSettings
	/**
	 * What the operator believes the table above decides, checked at startup.
	 *
	 * Each entry names a tool, an input, and the expected `"allow" | "ask" |
	 * "deny"`. A mismatch is reported by index and the turn continues — the
	 * point is to say that a policy does not do what its author said, which
	 * a table of globs cannot be read for. Absent means nothing is checked,
	 * which is what it meant before this existed.
	 */
	readonly permissionChecks?: PermissionChecksConfig
	/**
	 * Named bundles of settings to switch between.
	 *
	 * A profile is not another file. It sits INSIDE one, so the settings a
	 * person switches between live next to each other and can be read as a
	 * set — which is the thing a second config file cannot give you, because
	 * a second file has to be found before it can be compared.
	 *
	 * Selecting one applies it as a layer above the file it came from, so a
	 * profile overrides that file's own base values and is in turn overridden
	 * by the environment. A profile may set anything except `profiles` and
	 * executable `plugins`: a
	 * profile that carried profiles would be a cascade inside a cascade, and
	 * the question "which one is active" would stop having one answer.
	 * Plugins are excluded because `NAMZU_PROFILE` can select a profile; shell
	 * state must not be an executable-code authority.
	 */
	readonly profiles?: ProfilesConfig
	/**
	 * External tool servers to connect, keyed by the name their tools are
	 * prefixed with.
	 *
	 * Each entry names either a `command` to run or a `url` to reach. Absent
	 * means no external servers, which is what it meant before this existed.
	 */
	readonly mcpServers?: McpServersConfig
	/** Executable extension bundles. Absent keeps discovery and imports off. */
	readonly plugins?: PluginConfig
	/**
	 * How far one turn may go before the kernel stops it. Headless `exec` and
	 * `exec --json` read these; `--max-iterations` and `--token-budget` override
	 * them for one turn. Absent means unlimited tokens, iterations and turn duration.
	 * Explicit token budgets cover descendants.
	 */
	readonly limits?: TurnLimitsConfig
	/**
	 * Caps for the `workflow` tool's runs: how many of a run's agents go at once
	 * and how many it may start in all. Absent keeps the defaults. The review
	 * shows the values in force.
	 */
	readonly workflow?: WorkflowCliConfig
	/** What ends a goal set with `/goal`; see {@link GoalCliConfig}. */
	readonly goal?: GoalCliConfig
	/** Whether the model may hand a task back to a person; see {@link HandBackCliConfig}. */
	readonly handBack?: HandBackCliConfig
	/**
	 * Where and how a new worktree is made; see {@link WorktreesCliConfig}. Read from the user
	 * file and the managed file only: a project cannot choose where Namzu writes.
	 */
	readonly worktrees?: WorktreesCliConfig
	/**
	 * Archive a conversation left idle this long (the desktop app does the sweeping). Absent
	 * means `never`. An archived conversation is moved, never deleted, and can be restored.
	 */
	readonly archiveInactive?: ArchiveInactiveAfter
	/**
	 * Days a conversation is kept on this computer after it last changed. The terminal app removes
	 * older ones when it starts, at most once a day, with their folders, their scratch folders and the
	 * prompt history lines that old. A whole number, at least 1; absent means 30. To keep
	 * everything, set a large number such as 3650. Read from the user and managed files only: a
	 * repository cannot decide what is removed from the person's computer.
	 */
	readonly cleanupPeriodDays?: number
	/**
	 * Whether the prompts sent from the terminal app's box are kept in `history.jsonl`, so Up and
	 * Ctrl+R in a new conversation bring back the project's earlier ones. Absent means on; off
	 * writes and recalls nothing (the file is left as it is). Read from the user and managed files
	 * only.
	 */
	readonly promptHistory?: boolean
	/**
	 * Whether the desktop app marks a conversation in its sidebar when it needs the person, is
	 * running, failed or has a new reply. Absent means on. The marks come from state the app
	 * already holds, never from a model call, so turning them off saves nothing but screen space.
	 */
	readonly statusMarks?: boolean
	/**
	 * The reasoning effort a conversation starts with when nothing else chose one: `--effort` and
	 * `NAMZU_EFFORT_LEVEL` win, and so does the level picked inside a conversation. A level the
	 * model does not offer is ignored and the model's own default stands. Absent means the
	 * model's own default. Read from the user and managed files only.
	 */
	readonly effort?: ReasoningEffort
	/**
	 * Start the terminal app with fast inference on, for a model that offers it (a vendor's own
	 * API models, or a Codex subscription's; it bills at a multiple of the standard rate, or uses
	 * more of a subscription's allowance). `true` is the fast tier; the faster `ultrafast` tier is
	 * never saved and is asked for inside a conversation with `/ultrafast`. `--fast` and
	 * `/fast` still work; a model that cannot take it leaves fast mode off, with a message. Absent
	 * means off. Read from the user and managed files only.
	 */
	readonly fast?: boolean
	/**
	 * Whether the file pickers and file search of the terminal app and the desktop app leave out
	 * what `.gitignore` ignores. Absent means true. A model's own `glob` and `grep` keep skipping
	 * ignored files unless a call asks for them. Read from the user and managed files only.
	 */
	readonly respectGitignore?: boolean
	/**
	 * Whether the model closes finished work with what changed, what was verified and what is
	 * left. Absent means true; `false` leaves that one rule out of the working rules of new
	 * conversations. Delegated agents are unaffected.
	 */
	readonly closingSummary?: boolean
	/**
	 * Whether the model may read the safe settings and, with the person's yes on a card, change
	 * one (`get_settings`, `set_setting`; see `config/agent-settings.ts`). Absent means true;
	 * `false` leaves both tools out of new conversations. Read from the user and managed files
	 * only: a project file cannot turn it on.
	 */
	readonly agentSettings?: boolean
	/**
	 * How replies should read, in the person's own words (for example "short, plain sentences,
	 * no lists"). Added to the working rules of new conversations as a reply-style note that
	 * never overrides them; absent or empty adds nothing. Read from the user and managed files
	 * only.
	 */
	readonly outputStyle?: string
	/**
	 * Text the agent ends its commit messages and pull request descriptions with. Added to the
	 * working rules of new conversations; absent or empty adds nothing. The model follows it, it
	 * is not enforced by a hook. Read from the user and managed files only.
	 */
	readonly attribution?: string
	/**
	 * Whether the terminal app offers a suggested next message after a reply, written by the
	 * small model (one extra small request per reply). Absent means true; `false` sends no
	 * request. Read from the user and managed files only.
	 */
	readonly promptSuggestions?: boolean
	/**
	 * Isolation for the commands this CLI runs.
	 *
	 * Absent means OFF: commands and file tools run on this machine under the permission prompts.
	 * `sandbox.enabled: true` confines commands (see `SandboxConfig.enabled`); with `requireIsolation`
	 * naming a control or `workspace: 'ephemeral'` it is on without being named, because both only
	 * mean anything inside a sandbox.
	 *
	 * Named `sandbox` rather than `isolation` because the thing being
	 * configured is the sandbox; what it enforces is `requireIsolation`
	 * inside it, and collapsing the two would make "turn isolation off"
	 * ambiguous between "no sandbox" and "a sandbox that requires nothing".
	 */
	readonly sandbox?: SandboxConfig
	/**
	 * Whether the agent may reach the web, and how.
	 *
	 * Search defaults to automatic native/Exa routing; set `search: off`
	 * to disable it. Queries are sent only when the tool runs, subject to
	 * normal network-tool review. `backend: native` selects provider-hosted
	 * search instead, without local-tool review. `fetch` separately
	 * mounts guarded URL fetching, on by default; `fetch: false` removes it.
	 */
	readonly web?: WebConfig
	/**
	 * The browser the interactive terminal drives (`browser` and
	 * `browser_act`), and which sites it may open and change.
	 *
	 * Merged across files key by key, and a site any file denies stays
	 * denied: a project can add sites and narrow them, never reopen one a
	 * user or managed file closed, and cannot switch the browser on when a
	 * file above it switched it off. Not settable from the environment.
	 */
	readonly browser?: BrowserConfig
	/**
	 * The computer tools: whether they are offered at all and which
	 * applications they never act in. Off unless the user's file or the managed
	 * file turns it on: a project file can only close it. `deniedApps` is merged
	 * across files, so a project can add an application and never remove one.
	 * Not settable from the environment.
	 */
	readonly computerUse?: ComputerUseConfig
	/**
	 * The `code_analysis` tool in the interactive terminal, the desktop app and any other ACP
	 * client: cited, paged
	 * lookups over an index of the project's JavaScript and TypeScript (a
	 * string literal, the function around it, its source, its callers).
	 *
	 * On by default. `{ "enabled": false }` removes the tool from the session
	 * and the index is never built. Merged across files: `enabled: false` in
	 * any file holds, and a later file cannot switch it back on. Not settable
	 * from the environment. `exec`, `drain` and scheduled runs mount it only when this key is set.
	 */
	readonly codeAnalysis?: CodeAnalysisConfig
	readonly semanticSearch?: SemanticSearchConfig
	/**
	 * Image generation and editing on the person's subscription plan: the
	 * `generate_image` tool, offered to every model (not only the plan's own)
	 * while the subscription sign-in is connected and the plan is not Free. An API key
	 * alone does not enable it.
	 *
	 * On by default. `{ "enabled": false }` removes the tool. Merged across
	 * files: `enabled: false` in any file holds, and a later file cannot switch
	 * it back on. Not settable from the environment.
	 */
	readonly imageGeneration?: ImageGenerationConfig
	/**
	 * The one-sentence nudge after a long quiet stretch: when a run has worked
	 * for `afterSeconds` and made `afterCalls` tool calls since the person last
	 * saw text from the assistant, the model is asked, once, to say in one
	 * sentence what it is doing and what it has found, in the same response as
	 * its next tool call. Time spent waiting on the person does not count.
	 * Merged key by key across files: the last file to set a field wins. Not
	 * settable from the environment.
	 */
	readonly progressNudge?: ProgressNudgeConfig
	/**
	 * A System-1 decision model. When set, the host and Pal agents get an
	 * optional, advisory `decide` tool (yes/no, choice or score). A failing
	 * model never fails a turn: the tool reports it unavailable and the
	 * agent proceeds. Absent means the tool is not mounted.
	 *
	 * Accepted only from the user and managed config layers, never a project's
	 * `namzu.config.json` or the environment: it names a network endpoint and
	 * the env var holding a bearer token, so where decisions go and which
	 * credential pays for them is the operator's call, not the workspace's.
	 */
	readonly decision?: DecisionConfig
	/**
	 * `auto` lets the host pick, per task, which configured model runs it (see
	 * `routing`). Absent keeps today's behaviour: the saved provider and model
	 * run every turn. A model pinned for the launch (`--model`) or the session
	 * (`/model`) always wins over `auto`.
	 *
	 * `auto` needs `routing.default`, checked when the config loads. Accepted
	 * only from the user and managed config layers, like `routing`.
	 */
	readonly model?: 'auto'
	/**
	 * Tiers and thresholds for `model: auto`. A task is sized by the `decision`
	 * model and run on the `fast`, `default` or `big` tier; any failure to
	 * decide runs it on `routing.default`, never on `fast` or `big`.
	 *
	 * Accepted only from the user and managed config layers, never a project's
	 * `namzu.config.json` or the environment: it chooses which provider and
	 * model receive the conversation, which is the operator's call.
	 */
	readonly routing?: RoutingConfig
	/**
	 * The model for side jobs: a short conversation title, and the answer
	 * `web_fetch` extracts from a page. `provider/model` names one explicitly
	 * (for example `acme/small-chat`); a bare model id means that
	 * model at the provider the conversation runs on.
	 *
	 * Absent, a side job uses the cheapest priced text model the active
	 * provider lists, and the conversation's own model when none can be
	 * determined. A side job never blocks or fails a turn, and its tokens are
	 * counted on the turn's ledger. Accepted only from the user and managed
	 * config layers: it chooses where conversation text is sent.
	 */
	readonly smallModel?: string
	/**
	 * Shell commands to run at points in the agent's loop: before or after a
	 * tool call, when a turn starts or ends. File-only, never from the
	 * environment — a hook runs a command with the operator's authority, and
	 * a shell profile must not be able to plant one. Exit `2` from a
	 * `pre_tool_use` hook blocks the call and tells the model why; any other
	 * failure is reported and never blocks. The contract is the kernel's
	 * (`@namzu/sdk` `plugin/shell-hook`); this key is only where it is read.
	 */
	readonly hooks?: HooksConfig
	/**
	 * `true` turns off every hook that comes from the user file, the project
	 * file and the project's local file (profiles in them included). Hooks from
	 * the organisation-managed file keep running, and so do the JavaScript
	 * hooks of plugins, which have their own switch (`plugins.enabled`). Only the
	 * user file, the managed file and `NAMZU_DISABLE_HOOKS=1` can set it: in a
	 * project or local file it is ignored, with a note at launch. Once one of
	 * those says `true`, no later layer undoes it.
	 */
	readonly disableHooks?: boolean
	/**
	 * `true` ignores every `skills: true` on an `mcpServers` entry: no tool
	 * server's skills are asked for or offered. Only the user file and the
	 * organisation-managed file can set it; in a project or local file it is
	 * ignored, with a note at launch. Once one of those says `true`, no later
	 * layer undoes it.
	 */
	readonly disableMcpSkills?: boolean
	/**
	 * `true` stops the shell commands a skill or a custom command holds
	 * (`!`cmd`` and a fenced block opened with three backticks and a bang) from
	 * running while its text loads: each is replaced by a line saying shell
	 * commands are turned off, and the rest of the text loads. Applies to user,
	 * project and plugin skills and commands alike. It only tightens, so any
	 * layer may set it (the user file, a project's file, the managed file) and
	 * once one says `true` no later layer, the managed one included, undoes it;
	 * a managed `true` therefore cannot be lifted from below. Absent or `false`
	 * leaves the commands to run under the ordinary permission rules. See
	 * `docs/cli/skills.md`.
	 */
	readonly disableSkillShellExecution?: boolean
	/**
	 * `true`, in the organisation-managed file only, attaches only the hooks
	 * that file declares: entries from the user, project and local files are not
	 * attached. Any other file that sets it is ignored, with a note at launch.
	 */
	readonly hooksManagedOnly?: boolean
	/**
	 * A command per provider that prints that provider's API key, for a key that must be fetched
	 * when it is needed (a vault, a short-lived token) instead of sitting in an environment
	 * variable. Key: a provider id. Value: a string, run through the
	 * shell, or a list, run as a program and its arguments without one. The output is trimmed and
	 * must be one line. It is kept for five minutes (`NAMZU_API_KEY_HELPER_TTL_MS` changes that, in
	 * milliseconds; `0` runs it before every turn), is asked again when the service answers 401, and
	 * is never printed or logged. A key in the provider's environment variable still wins. Only your
	 * own config file and the managed file can set it: a command from a project's file is ignored.
	 */
	readonly apiKeyHelper?: Readonly<Record<string, string | readonly string[]>>
	/**
	 * Directories besides the working directory the file tools may reach,
	 * relative to the project or absolute. Bound read-write into the sandbox.
	 * `--add-dir` and `/add dir` add to this list for one launch or session.
	 */
	readonly additionalDirectories?: readonly string[]
	/**
	 * Instruction files to leave out, as absolute paths or globs (`**`, `*`, `?`, `{a,b}`) matched
	 * against the file's absolute path with forward slashes; a leading `~/` is your home folder and a
	 * path with no glob characters is also taken relative to the project. Lists from several files are
	 * combined. Applies to the project's own files (`AGENTS.md`, `AGENTS.local.md`, rules and what they
	 * include); the file in your Namzu home is never left out by it.
	 */
	readonly instructionExcludes?: readonly string[]
	/**
	 * Tell the model the repository facts (branch, worktree, `git status` and recent commits).
	 * Default `true`; `false` leaves them out and the model reads them with a tool when it needs them.
	 * `NAMZU_INCLUDE_GIT_INSTRUCTIONS` and `NAMZU_DISABLE_GIT_INSTRUCTIONS` override it.
	 */
	readonly includeGitInstructions?: boolean
	/** The language replies are written in, by name, for example `Turkish`. Absent: follow the person's own. */
	readonly language?: string
	/** IANA zone for the times Namzu shows and tells the model, for example `Europe/Istanbul`. Absent: this computer's zone. An unknown name falls back to it. */
	readonly timeZone?: string
	/** `auto` (default: this computer's habit), `12-hour` or `24-hour`. */
	readonly timeFormat?: 'auto' | '12-hour' | '24-hour'
	/**
	 * Screens to run against every tool result, by name.
	 *
	 * Absent runs the kernel's default: a result FRAMED as untrusted — a
	 * connected server's answer, or any tool that marked its own answer that
	 * way — that restates the request is refused before the model reads it.
	 * That default is deliberately narrow: this process's own unframed tools
	 * are left alone, because a tool whose answer is what it was handed is a
	 * working tool, and `web_fetch` returning a page whose body is its own URL
	 * is the case that named the rule.
	 *
	 * An empty list runs none, which is how an operator turns the default off.
	 * `correspondence` and `injection` are the names; see
	 * `config/tool-result-screens.ts`, which is the one place a name becomes a
	 * screen.
	 *
	 * An entry may also be written as an object — `{ "name":
	 * "correspondence", "passthroughTools": [...] }` — carrying that screen's
	 * options. `passthroughTools` names the tools whose answer IS the request
	 * and which must not be refused for saying so; it is the difference
	 * between a screen an operator keeps and one they switch off.
	 */
	readonly toolResultScreens?: readonly ToolResultScreenConfig[]
	/**
	 * How the kernel keeps a long conversation inside the model's window.
	 * File-only: a strategy is a property of a project's runs, not of a
	 * shell. Absent means the kernel's `salience` strategy.
	 */
	readonly compaction?: CompactionCliConfig
	/** Automatic project-memory recall; explicit curated notes are separate. */
	readonly memory?: MemoryCliConfig
	/**
	 * Observability this CLI turns on for itself.
	 *
	 * Absent means none, which is what it meant before this existed —
	 * `sessionExport` in particular sends conversation content off the
	 * machine, so it is a thing an operator asks for by name and never
	 * something a default arranges.
	 */
	readonly telemetry?: TelemetryConfig
	/** Interactive-terminal-only behaviour. Absent leaves the default notices on (see `notifications`). */
	readonly tui?: TuiConfig
	/**
	 * Your Namzu network: finding your other machines and messaging their sessions. Absent means the
	 * defaults (`enabled: auto`, `acceptMail: members`, the machine's host name). Your own config files
	 * only: a repository cannot open a listener on your machine.
	 */
	readonly network?: NetworkConfig
	/**
	 * Variables exported to the process every command, hook and tool server of a session inherits,
	 * name to text. Your own file and the managed file may set any name; a project file, its local
	 * file and a profile declared in either may not set names that change what runs or where a
	 * credential goes (`PATH`, `LD_*`, `GIT_*`, `NODE_OPTIONS`, proxies, provider keys and
	 * addresses, `NAMZU_*`): those are dropped with a note.
	 */
	readonly env?: Readonly<Record<string, string>>
	/**
	 * Teammates: named helpers with their own conversation that work beside the main one. Off by default.
	 * Your own config files only: a repository cannot start helpers that spend your limit.
	 */
	readonly teams?: TeamsConfig
	/**
	 * How the terminal keeps Namzu itself up to date. Absent means the
	 * defaults: check in the background, install quietly where Namzu may,
	 * `latest` channel, and no installing in CI. Your own config files only
	 * can turn installing on or pick a channel; a project file can only turn
	 * checking or installing off.
	 */
	readonly updates?: UpdatesConfig
	/**
	 * Refresh provider model catalogues in the background on every launch.
	 *
	 * Today this is the Zen and Zen Go catalogue. Absent or `true` means on: the
	 * interactive TUI, `resume`, `exec` and `acp` start one refresh
	 * that never delays startup, gives up after 30 seconds, and is cancelled when
	 * the command ends. A refresh that lands becomes the catalogue the session
	 * lists and routes with and is kept under the application home as the
	 * last-good copy; one that fails keeps the last-good copy, or the bundled
	 * snapshot, and logs one line. `false` turns it off entirely — no network
	 * read, and no last-good copy either: the bundled snapshot alone. Read
	 * before a project is trusted, so a project file does not affect it.
	 */
	readonly modelCatalogueRefresh?: boolean
	/**
	 * Inside WSL, read a subscription sign-in made in Namzu Desktop on Windows in place when
	 * this terminal has none of its own. Absent or `true` means on; `false` keeps the terminal to
	 * its own sign-ins. Read before a project is trusted, so a project file does not affect it.
	 * `NAMZU_SHARE_DESKTOP_SIGNIN` overrides it.
	 */
	readonly shareDesktopSignIn?: boolean
	/**
	 * Start with hypermode on. Absent or `false` means off: no conversation starts in it, and the
	 * word `hypermode` in a message still turns it on for that message. `true` makes the interactive
	 * terminal start every conversation with the mode on (`/hypermode off` ends it for that conversation;
	 * the file is never rewritten), and `exec`,
	 * `exec --json` and scheduled runs tell the model it is on, so a headless
	 * turn gets the same standing instruction to use workflows or, where a run
	 * cannot start one, parallel agents. Hypermode never changes the reasoning
	 * effort. File only: no environment variable sets it.
	 */
	readonly hypermode?: boolean
	/**
	 * What happens when the model declines to answer a message (its provider
	 * finished the reply as a refusal or a safety block). Absent or `'auto'`
	 * re-runs the message once on another model of the same provider (the one
	 * the provider recommends, or its own declared next one, only if the account
	 * can use it), says so in the transcript, and keeps that model for the
	 * session until `/model` switches back. `'off'` never changes the model: the
	 * message is retried once on the same model only when the refused reply had
	 * partial output, and otherwise the reply ends with a plain note. A refused
	 * reply is kept out of what is sent next either way. A file setting only: no
	 * environment variable sets it, because it decides which model receives a
	 * conversation's content.
	 */
	readonly refusalFallback?: 'auto' | 'off'
	/**
	 * Keep what a conversation already classifies as a failure or an unrecovered
	 * stop (a failed tool call, a provider error, a turn that ended early) as a
	 * learning observation, so `namzu learn` has real input. Absent means on;
	 * `false` records nothing. What is kept is a reference to the conversation
	 * and turn plus one short redacted sentence, in the project's own state
	 * directory, never uploaded, and dropped after 30 days. Read by the
	 * interactive terminal and `exec`.
	 */
	readonly learningObservations?: boolean
	/**
	 * Whether Namzu learns from what conversations kept, by itself, in the
	 * background of the interactive terminal. Absent means on. `false` turns
	 * it off; a mapping sets `enabled` and the token caps for one cycle
	 * (`cycleTokens`, default 120,000) and for one day (`dailyTokens`, default
	 * 300,000). A project file can only lower these, never raise them or turn
	 * learning back on. Not settable from the environment.
	 */
	readonly learningGenerator?:
		| boolean
		| {
				readonly enabled?: boolean
				readonly cycleTokens?: number
				readonly dailyTokens?: number
		  }
	/**
	 * The scheduler (`namzu schedule`). Read from the user and managed files
	 * only: a project file is repo content, and a repository must not be able
	 * to raise how many unattended runs a machine starts or silence their
	 * notifications.
	 */
	readonly schedule?: ScheduleConfig
	/**
	 * Which `SKILL.md` skills a session offers. Absent means every tier,
	 * built-ins included, with nothing disabled.
	 */
	readonly skills?: SkillsConfig
	/**
	 * Composer triggers: words typed into the interactive composer that name
	 * one namzu action for that message — the `hypermode` keyword, a
	 * save-as-skill phrase — highlighted with a tag row before Enter and
	 * dropped with Alt+W. Absent means on, with each built-in at its default.
	 *
	 * Never read from the environment, and a project file (or a profile it
	 * declares) can only turn things down: it cannot switch the feature back
	 * on, raise a trigger from `suggest` to `arm`, or add a language the user
	 * file left out. `/config triggers off` writes `enabled: false` to the user
	 * file. Only the interactive terminal reads it; `exec`, `drain`, ACP and
	 * scheduled runs never act on composer triggers.
	 */
	readonly composerTriggers?: ComposerTriggersConfig
	/**
	 * A command whose first output lines replace the footer's resting hints:
	 * the terminal pipes one JSON object on its stdin (model, workspace,
	 * context window, cost, effort, pull request, ...) and shows what it
	 * prints, dimmed, above the footer row. File-only, never from the
	 * environment, like `hooks`: it runs a command with the operator's
	 * authority. A project file may set it only once the folder is trusted.
	 * Only the interactive terminal runs it. See `docs/cli/status-line.md`.
	 */
	readonly statusLine?: StatusLineConfig
}

/** See `NamzuCliConfig.statusLine`. */
export interface StatusLineConfig {
	/** The only kind there is; accepted so a block written for another terminal's settings pastes unchanged. */
	readonly type?: 'command'
	/** Run by the host shell in the working directory. */
	readonly command: string
	/** Columns of space on each side of the line. Default 0. */
	readonly padding?: number
	/** Also re-run every N seconds (at least 1), besides the event-driven updates. */
	readonly refreshInterval?: number
}

/** A composer trigger's arming: `arm` from typed text, `suggest` only (Alt+W arms), or `off`. */
export type ComposerTriggerArming = 'arm' | 'suggest' | 'off'

/** The built-in composer triggers. */
export type ComposerTriggerId = 'hypermode' | 'workflow' | 'save-skill' | 'schedule' | 'max-effort'

/** Languages whose phrases are matched. */
export type ComposerTriggerLanguage = 'en' | 'tr'

/** See `NamzuCliConfig.composerTriggers`. */
export interface ComposerTriggersConfig {
	/** The feature's one switch. Default `true`; `false` matches nothing at all. */
	readonly enabled?: boolean
	/** Offer loose matches and text that was not typed here as suggestions. Default `true`. */
	readonly suggest?: boolean
	/** Languages whose phrases are matched. Default `[en, tr]`. */
	readonly languages?: readonly ComposerTriggerLanguage[]
	/**
	 * Per built-in trigger. Defaults: `hypermode: arm`, `workflow: arm`, `save-skill: arm`,
	 * `schedule: suggest`, `max-effort: arm`.
	 */
	readonly builtin?: Readonly<Partial<Record<ComposerTriggerId, ComposerTriggerArming>>>
}

/** The states `skills.overrides` gives a skill; see {@link SkillsConfig.overrides}. */
export const SKILL_OVERRIDE_STATES = ['on', 'name-only', 'user-only', 'off'] as const

export type SkillOverride = (typeof SKILL_OVERRIDE_STATES)[number]

/** See `NamzuCliConfig.skills`. */
export interface SkillsConfig {
	/**
	 * Offer the skills shipped with the CLI (the lowest-precedence tier).
	 * Default `true`; `false` leaves them out of listings and the model's
	 * manifest alike.
	 */
	readonly builtin?: boolean
	/**
	 * Skill names neither the model nor `/skills <name>` may use, whatever
	 * tier they come from. They stay in listings, marked disabled.
	 */
	readonly disabled?: readonly string[]
	/**
	 * A per-skill state, by name. Absent means `on`. `name-only` lists the
	 * skill to the model without its description; `user-only` keeps it out of
	 * the model's listing and its `skill` tool and leaves `/<name>` to the
	 * operator; `off` is the same as naming it in `disabled`. `on` is how a
	 * layer lifts a name that a weaker layer's `disabled` list turned off. The
	 * `/skills` screen writes this under the project's local settings file.
	 */
	readonly overrides?: Readonly<Record<string, SkillOverride>>
	/**
	 * After a turn that took several steps, the interactive terminal prints
	 * one dim line proposing to save it as a skill (`/skills save`). Nothing
	 * is saved without the operator. Default `true`; `false` stops the
	 * proposals (`/skills save off` writes it to the user config).
	 */
	readonly suggest?: boolean
	/**
	 * Successful tool calls a turn needs before it is proposed as a skill.
	 * Default 6.
	 */
	readonly suggestMinToolCalls?: number
}

/** See `NamzuCliConfig.schedule`. */
export interface ScheduleConfig {
	/** Runs of different jobs in progress at once. Default 2. */
	readonly maxConcurrentRuns?: number
	/** Desktop notifications for scheduled runs. Default true. */
	readonly notifications?: boolean
}

/**
 * See `NamzuCliConfig.decision`. Auth is declarative: the config names the
 * environment variable that holds a credential, never the credential itself.
 */
/** Every decision point the host knows, in the order the docs list them. */
export const DECISION_POINT_IDS = ['notify', 'memory', 'skill', 'pick', 'goal'] as const

export type DecisionPointId = (typeof DECISION_POINT_IDS)[number]

/**
 * The names the points were released under, still read so a config written for them keeps
 * working. The one-word name is the one to use; a point named both ways is refused.
 * @deprecated Use the one-word names.
 */
export const LEGACY_DECISION_POINT_NAMES: Readonly<Record<string, DecisionPointId>> = {
	'notify-worthy': 'notify',
	'memory-admit': 'memory',
	'skill-worthy': 'skill',
}

/** What a decision point does: `off` asks nothing, `shadow` asks and only records, `on` lets the answer act. */
export type DecisionPointMode = 'off' | 'shadow' | 'on'

/**
 * The decision points and their modes. A point not named here is `off`, because
 * its question carries text of the conversation to the decision service, except
 * `pick`: it is `on` once a decision model is configured, because it sends only
 * the names of a window's controls and acts only when the model is sure. Name
 * `pick: off` to turn it off.
 */
export type DecisionPointsConfig = Readonly<Partial<Record<DecisionPointId, DecisionPointMode>>>

export type DecisionConfig =
	| {
			readonly points?: DecisionPointsConfig
			readonly provider: 'azure'
			/** Resource endpoint of the Azure AI Foundry deployment. */
			readonly endpoint: string
			/** Foundry deployment name. */
			readonly deployment: string
			/** Environment variable holding the Entra bearer token. Default `AZURE_FOUNDRY_TOKEN`. */
			readonly tokenEnv?: string
			/**
			 * Environment variable holding an API key, for a resource that allows key authentication.
			 * Sent as `api-key` instead of a bearer token; naming both this and `tokenEnv` is refused.
			 */
			readonly apiKeyEnv?: string
	  }
	| {
			readonly points?: DecisionPointsConfig
			readonly provider: 'http'
			/** Endpoint of an HTTP decision service. */
			readonly url: string
			/** Model name sent to the service, when it takes one. */
			readonly model?: string
			/** Environment variable holding a bearer token. Keyless when unset. */
			readonly apiKeyEnv?: string
	  }

/** A concrete model to run on: the provider that serves it and its exact id. */
export interface RoutingTarget {
	/** Provider id, matching one of your configured providers. */
	readonly provider: string
	/** Exact model id at that provider. */
	readonly model: string
}

/** See `NamzuCliConfig.routing`. */
export interface RoutingConfig {
	/** The model `auto` falls back to whenever it cannot or should not decide. Required. */
	readonly default: RoutingTarget
	readonly tiers?: {
		/** Small, quick model for short chat and one-step tasks. */
		readonly fast?: RoutingTarget
		/** Larger model for deep multi-step reasoning and wide code changes. */
		readonly big?: RoutingTarget
	}
	/**
	 * How tasks are sized. `yesno` (default) asks two calibrated yes/no
	 * questions; `score` asks for one four-level rating.
	 */
	readonly strategy?: 'yesno' | 'score'
	/** Minimum probability (0 to 1) to leave the default tier. Default 0.7 each. */
	readonly thresholds?: {
		readonly fast?: number
		readonly big?: number
	}
	/** Milliseconds the sizing call may take before the default runs. Default 1500. */
	readonly timeoutMs?: number
}

export interface TelemetryConfig {
	/**
	 * Write this session's run events somewhere.
	 *
	 * The disclosure `@namzu/telemetry`'s `describeSessionExport` builds
	 * from this is printed at boot, because the operator configuring it and
	 * the person whose conversation leaves the machine are frequently not
	 * the same person.
	 */
	readonly sessionExport?: SessionExportConfig
	/**
	 * Send the kernel's spans and metrics to an OpenTelemetry collector.
	 * Present turns it on; `NAMZU_ENABLE_TELEMETRY=1` does too, with the
	 * standard `OTEL_EXPORTER_OTLP_*` variables, and these fields win over
	 * them. Timings and counts only; no conversation content.
	 */
	readonly otlp?: OtlpExportConfig
}

export interface OtlpExportConfig {
	/** Collector base address, e.g. `http://localhost:4318`. Absent uses the exporter's default. */
	readonly endpoint?: string
	/** Extra request headers, typically an authorisation token. */
	readonly headers?: Readonly<Record<string, string>>
}

export interface SessionExportConfig {
	/**
	 * Absolute or cwd-relative path to a JSONL file, one record per line.
	 *
	 * A file, not a URL, and that is a limit rather than an oversight: a
	 * network destination needs retry, backpressure and a credential, and
	 * a CLI that shipped a half-built one would be offering an export that
	 * silently drops. A host that needs a collector builds a
	 * `SessionExportSink` and attaches the listener itself — that seam is
	 * the package's public surface.
	 */
	readonly destination: string
	/**
	 * Which run event types to export. Absent means all of them.
	 *
	 * Not validated against the event union here: a name that matches no
	 * event exports nothing under it, and the boot disclosure prints the
	 * list verbatim, so a typo is visible rather than silently widening.
	 */
	readonly eventTypes?: readonly string[]
	/**
	 * Redactors to install, in order. `secrets` is the shipped one.
	 *
	 * An empty array means NO redaction, and it is spelled that way on
	 * purpose: omitting the key installs the default, so a config has to
	 * say `[]` to turn redaction off rather than reach it by forgetting.
	 */
	readonly redactors?: readonly SessionExportRedactorName[]
}

/** The redactors this CLI can install by name. */
export type SessionExportRedactorName = 'secrets'

export interface SandboxConfig {
	/**
	 * Run commands inside an OS sandbox.
	 *
	 * Off by default: commands and file tools run on this machine, under the
	 * permission prompts, the way other coding agents run them — a shell
	 * command is reviewed before it runs, and a file tool's path outside the
	 * working directory and the added directories is an approval request,
	 * not a refusal. `true` confines each command to the working directory
	 * and the added directories, with the network cut where the platform can
	 * cut it; whatever the sandbox cannot reach then needs `/add dir` or a
	 * per-command escape the user approves.
	 *
	 * Unset, it is on when `requireIsolation` names a control or `workspace`
	 * is `ephemeral`: both only mean anything inside a sandbox, and dropping
	 * a requirement because a switch was left at its default is the silent
	 * downgrade this key exists to prevent. The resolved state is announced
	 * on startup either way.
	 */
	readonly enabled?: boolean
	/**
	 * Whether a sandboxed `bash` call may ask to run one command outside the
	 * sandbox (`dangerously_disable_sandbox`). Default `true`: the request is
	 * put to the user every time — `auto` and `--dangerously-skip-permissions` included; `plan` and
	 * `strict` refuse it — and written to the session's audit trail. `false`
	 * refuses every such request.
	 */
	readonly allowEscape?: boolean
	/**
	 * Whether that escape may be granted with nobody to ask (a headless or
	 * `--print` turn, a drained turn). Default `false`: an unattended escape
	 * is refused. `true` grants it without a prompt, on the audit record;
	 * set it only for a host where leaving the sandbox is already decided.
	 */
	readonly allowUnattendedEscape?: boolean
	/**
	 * Controls this machine must actually enforce, or the CLI refuses to
	 * start.
	 *
	 * Empty by default, and the default is honest rather than safe: the
	 * available isolation differs per platform, so requiring anything by
	 * default would refuse to run on machines where the CLI works today.
	 * What the sandbox does and does not confine is reported on startup
	 * either way — an operator who needs a guarantee names it here and gets
	 * a refusal instead of a surprise.
	 */
	readonly requireIsolation?: readonly ('filesystem' | 'network' | 'process')[]
	/**
	 * Filesystem tree exposed as the sandbox root.
	 *
	 * The coding CLI defaults to `working-directory`: every turn gets a fresh
	 * process boundary over the same caller-owned project. `ephemeral` opts into
	 * a disposable empty tree for one-shot work.
	 */
	readonly workspace?: 'working-directory' | 'ephemeral'
	/**
	 * How long a completed or cancelled turn waits for sandbox teardown.
	 * Defaults to 30 seconds. Set to `0` to preserve the former unbounded wait.
	 */
	readonly teardownTimeoutMs?: number
}

export const DEFAULT_CONFIG: NamzuCliConfig = Object.freeze({
	format: 'text',
	quiet: false,
})
