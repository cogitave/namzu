/**
 * Shared TUI types — kept rendering-agnostic so the slash parser and
 * agent adapter (which we unit-test) can speak them without pulling in
 * the React/Ink layer.
 */

import type { AuthorizationRule } from '@namzu/sdk'

import type { ConfigDebugSnapshot } from '../config/debug.js'
import type { HooksSwitch } from '../config/hook-layers.js'
import type {
	BrowserConfig,
	CodeAnalysisConfig,
	CompactionCliConfig,
	ComposerTriggersConfig,
	ComputerUseConfig,
	DecisionConfig,
	GoalCliConfig,
	HandBackCliConfig,
	HooksConfig,
	ImageGenerationConfig,
	MemoryCliConfig,
	NamzuCliConfig,
	PluginConfig,
	ProgressNudgeConfig,
	RoutingConfig,
	SandboxConfig,
	SkillsConfig,
	StatusLineConfig,
	TeamsConfig,
	TuiConfig,
	TurnLimitsConfig,
	UpdatesConfig,
	WebConfig,
	WorkflowCliConfig,
} from '../config/schema.js'
import type { ToolResultScreenConfig } from '../config/tool-result-screens.js'
import type { LearningGeneratorConfig } from '../integrations/learning/generator-settings.js'
import type { McpServersConfig } from '../integrations/mcp/servers.js'
import type { ResolvedLogging } from '../logging.js'
import type { ChecklistItem } from './Checklist.js'
import type { AttachmentRow } from './attachment-rows.js'
import type { CodeFlow } from './code-highlight.js'
import type { ContextView } from './context-grid.js'
import type { DiffInfo } from './diff-view.js'
import type { GroupState } from './read-search-group.js'
import type { ShellOutput } from './shell-cell.js'
import type { TaskOperation } from './task-activity.js'

export type MessageRole = 'user' | 'assistant' | 'system' | 'tool'

/**
 * A part of a streaming reply that has been frozen and printed into the
 * transcript. It is never drawn again, and never differently.
 */
export interface PrintedChunk {
	/** The reply's own source text, as received. */
	readonly text: string
	/** How this chunk joins the text before it: a new block, or the rest of an open paragraph or code fence. */
	readonly join: 'block' | 'text' | 'code'
	/** The language of the open fence a `code` chunk continues. */
	readonly lang?: string
	/** The opening fence line of that block (its character, length and indentation), so the rest is read as the block it was. */
	readonly fence?: string
	/** What the last block of this chunk is: the next chunk's first block is spaced by it. */
	readonly last: MdBlockType | null
	/** What the chunk leaves open for the next one. */
	readonly open: 'none' | 'text' | 'code'
	/**
	 * What the code after this chunk starts from: the open lines of the block it leaves
	 * open, and the reply's colour budget spent so far. The next chunk is drawn from it.
	 * Absent where the reply is printed without syntax colour.
	 */
	readonly next?: CodeFlow
}

export type MdBlockType = 'paragraph' | 'heading' | 'bullet' | 'quote' | 'rule' | 'code' | 'table'

export interface TranscriptMessage {
	readonly id: string
	readonly role: MessageRole
	readonly content: string
	/**
	 * `recap`: the away recap, a display-only row (`※ recap: …`). Never sent to
	 * the model and never counted as something the person typed. `shell`: the
	 * echo of a `!command` the person ran themselves; a user row, but not a
	 * prompt (no reply follows it and no rewind point stands at it).
	 * `announcement`: a one-time notice from Namzu itself, its first line in
	 * bold and the rest dim (the auto mode default notice).
	 */
	readonly kind?: 'recap' | 'shell' | 'announcement'
	/** Host-only schedule result from the active conversation's sidecar inbox. */
	readonly sourceDelivery?: true
	/** Structured operator status snapshot; plain content remains available for raw/export. */
	readonly statusRows?: readonly (readonly [string, string])[]
	/** The `/context` grid and lists; `content` carries the same as plain text. */
	readonly contextView?: ContextView
	readonly pending?: boolean
	/** When a reply began (epoch milliseconds); only the detailed transcript shows it. */
	readonly at?: number
	/** The model that wrote a reply, as the footer names it; only the detailed transcript shows it. */
	readonly model?: string
	/** A streaming reply's frozen part: printed into the transcript already, in order. */
	readonly printed?: readonly PrintedChunk[]
	/**
	 * Compact successful observation, with full output available on expansion.
	 * `web` rows (a search or fetch and its `⎿` line) also sit together without
	 * a blank line between consecutive calls, and never wrap: they are cut at
	 * the terminal's width with an ellipsis.
	 */
	readonly activity?: 'exploration' | 'catalogue' | 'evidence' | 'agent-result' | 'web' | 'summary'
	/**
	 * Reads, searches, listings and connector calls folded into one counted line.
	 * `content` is the line as plain text, `detail` holds every call it covers
	 * (each call's headline, then its output) for expansion, and `pending` means
	 * more calls may still join it.
	 */
	readonly group?: GroupState
	/** Overrides the role's default gutter glyph (e.g. a per-tool icon). */
	readonly glyph?: string
	/** Overrides the glyph color (e.g. red for a failed tool). */
	readonly glyphColor?: string
	/** Overrides the colour of the row's text (the glyph keeps `glyphColor`). */
	readonly contentColor?: string
	/**
	 * The row's text as spans, when parts of it have a colour of their own (a teammate's name).
	 * `content` stays the same words as plain text, for copy, search and every screen that draws no spans.
	 */
	readonly spans?: readonly import('./markdown-wrap.js').DisplaySpan[]
	/**
	 * The row is a bordered box (see `box-rows.ts`) instead of a line: a title, body lines and dim
	 * footnotes inside a rounded border. `content` carries the same words as plain text.
	 */
	readonly box?: import('./box-rows.js').BoxRow
	/** On a message the person sent: the files that went with it, one quiet row each under it. */
	readonly attachments?: readonly AttachmentRow[]
	/** Dim suffix after the content (e.g. a tool's elapsed time). */
	readonly meta?: string
	/** Collapsible body under the line (tool diff / output). */
	readonly detail?: readonly string[]
	/**
	 * `detail` is the plain text of a change to a file; this is what draws it
	 * (see `diff-view.ts`): the hunks, whether the person refused it, and how
	 * many rows show before the fold.
	 */
	readonly diff?: DiffInfo
	/**
	 * Stable reference identifying an expandable body for Ctrl+O.
	 *
	 * Assigned once, when the row is pushed, and monotone for the life of the
	 * transcript. Deliberately NOT an index into the message list: system, user
	 * and assistant rows sit between the ones that carry detail, so an index
	 * would name a different row every time one of those arrived.
	 */
	readonly detailRef?: number
	/**
	 * Print the complete retained body, without clipping or omission markers.
	 * The detailed transcript screen (Ctrl+O) draws every row this way.
	 */
	readonly detailExpanded?: boolean
	/**
	 * What the model reasoned before this row. Kept so the detailed transcript
	 * screen can draw it; no other view shows it.
	 */
	readonly thinking?: string
	/**
	 * A shell call's output, drawn as the command cell: this row is the header
	 * (`content`) and the `⎿` result under it, elided to a preview until
	 * expanded. `detail` carries the same lines flat, for export and copy.
	 */
	readonly shell?: ShellOutput
	/**
	 * Set on a restored row after which the rows of the agents a saved
	 * conversation launched in this turn belong. Never rendered; cleared once
	 * those rows are placed.
	 */
	readonly agentTurnId?: string
	/** The model's plan as it stood when this row was written, drawn by `Checklist`. */
	readonly checklist?: readonly ChecklistItem[]
	/**
	 * Marks a row as a block of consecutive task operations (see
	 * `task-activity.ts`): which turn it belongs to, and the operations folded
	 * into it so far. Never rendered itself.
	 */
	readonly taskBlock?: {
		readonly key: string
		readonly operations: readonly TaskOperation[]
	}
}

export interface TuiContext {
	readonly structuredOutput?: import('@namzu/sdk').StructuredOutputConfig
	readonly cwd: string
	readonly version: string
	/** Exact durable conversation requested by `namzu resume <id>`. */
	readonly initialConversationId?: string
	/**
	 * `namzu --resume` with no title that matches: open the `/resume` picker once
	 * the screen is ready, pre-filtered by `query` when one was given.
	 */
	readonly openResumePicker?: {
		readonly query?: string
		/** Only conversations linked to a pull request (or to this one). */
		readonly pr?: import('../integrations/github/pull-request.js').PullRequestFilter
	}
	/** Required Pal owner for a Pal CLI launch; the durable log pins its profile revision. */
	readonly palId?: string
	/**
	 * Values-free launch-time config provenance for `/debug-config`.
	 *
	 * Optional for embedded callers and the many hand-built App fixtures. The
	 * standalone CLI always supplies it; the command says when an embed did not.
	 */
	readonly configDebug?: ConfigDebugSnapshot
	/** Initial TUI mode is bypass (--dangerously-skip-permissions / --dangerously-skip-permissions); /permissions may narrow it. */
	readonly skipPermissions?: boolean
	/** --allow-dangerously-skip-permissions: Shift+Tab may reach bypass without starting in it. */
	readonly allowDangerouslySkipPermissions?: boolean
	/**
	 * Whether Shift+Tab and `/permissions` may reach bypass. Worked out at launch
	 * from the flags, the operator's `permissions.defaultMode` and
	 * `permissions.disableBypassMode`. Absent (a hand-built context): the flags
	 * alone decide.
	 */
	readonly bypassAvailable?: boolean
	/**
	 * Where the starting mode came from. `auto-default`: nothing chose one, so
	 * the terminal starts in auto when the session's classifier can reach a
	 * model (and says so once), in `prompt` when it cannot.
	 */
	readonly permissionSource?:
		| 'launch-flag'
		| 'launch-bypass'
		| 'config-default'
		| 'auto-default'
		| 'default'
	/** `permissions.disableAutoMode` and friends, for the status and the picker. */
	readonly permissionSettings?: import('../permissions/settings.js').PermissionSettings
	/**
	 * `--provider`, `--model`, `--effort` and `--permission-mode` for this launch.
	 * Session-only: none of them is saved, and `/model`, `/effort` and
	 * `/permissions` change them as usual.
	 */
	readonly launchSettings?: import('./launch-settings.js').TuiLaunchSettings
	/**
	 * The operator's `permissions` table, compiled to kernel rules.
	 *
	 * A config file belongs to the user, not to a command: someone who writes
	 * `bash = "deny"` and then types `namzu` expects it to hold. Interactive
	 * mode having a human present is an argument about the default, not a
	 * licence to drop a rule they wrote — and `deny` in a session means "do not
	 * even ask me", which is exactly what protects someone from approving by
	 * reflex.
	 */
	readonly rules?: readonly AuthorizationRule[]
	/** Refresh only the host-owned local permission layer after an editor save. */
	readonly reloadPermissionRules?: () => void
	/**
	 * `--append-system-prompt`: standing instructions for this launch's turns,
	 * already read from the file when one was named. Session-only, never saved.
	 */
	readonly appendSystem?: string
	/** `--system-prompt`: replaces the default system prompt text for this launch. */
	readonly replaceSystem?: string
	/** `--tools`: the only tools offered to the model; an empty list offers none. */
	readonly onlyTools?: readonly string[]
	/** `--bare`: no project instruction files or saved memory notes in the prompt. */
	readonly bare?: boolean
	/**
	 * External tool servers from the operator's config, by the same reasoning as
	 * `rules`: a config file belongs to the user, not to a command, and a server
	 * they declared has to be there whichever way they started namzu.
	 */
	readonly mcpServers?: McpServersConfig
	/** Project tools are excluded by --strict-mcp-config. */
	readonly strictMcpConfig?: boolean
	/** Executable plugins from the trusted, project-aware config. */
	readonly plugins?: PluginConfig
	/** See `NamzuCliConfig.skills`. */
	readonly skills?: SkillsConfig
	/** See `NamzuCliConfig.composerTriggers`. Only the interactive terminal reads it. */
	readonly composerTriggers?: ComposerTriggersConfig
	/** See `NamzuCliConfig.hypermode`: the conversation starts with hypermode on. */
	readonly hypermode?: boolean
	/** See `NamzuCliConfig.refusalFallback`; absent means `'auto'`. */
	readonly refusalFallback?: 'auto' | 'off'
	/**
	 * What the saved settings decide about the session, from the one resolver every host
	 * reads (`sessionOptionsFromConfig`), with this launch's flags layered in. The App
	 * passes it to `createAgentSession` as it is. Absent in a hand-built context.
	 */
	readonly sessionOptions?: import('../config/session-options.js').ConfigSessionOptions
	/** See `NamzuCliConfig.learningObservations`; anything but `false` keeps them. */
	readonly learningObservations?: boolean
	/** See `NamzuCliConfig.learningGenerator`; absent means learning by itself is on. */
	readonly learningGenerator?: LearningGeneratorConfig
	/** See `NamzuCliConfig.web`. */
	readonly web?: WebConfig
	/** See `NamzuCliConfig.smallModel`. */
	readonly smallModel?: string
	/**
	 * The browser the session mounts, with canonical site keys and `*`
	 * filled in. Absent: no browser tools (the config switched it off, or an
	 * embed did not ask). Its site rules are already in `rules`.
	 */
	readonly browser?: BrowserConfig
	/** See `NamzuCliConfig.computerUse`. */
	readonly computerUse?: ComputerUseConfig
	/**
	 * `computerUse.enabled` as the settings files say it now. Read at the top of every turn, so
	 * turning computer use on or off in an open conversation applies from the next message.
	 * Absent: the value in `computerUse` at launch stands.
	 */
	readonly readComputerUseEnabled?: () => boolean
	/**
	 * `computerUse.browserWindows` as the settings files say it now, read at every computer use
	 * call: switching it to `look` in an open conversation takes back what the person allowed.
	 */
	readonly readBrowserWindows?: () => 'look' | 'ask' | 'act'
	/** See `NamzuCliConfig.codeAnalysis`. */
	readonly codeAnalysis?: CodeAnalysisConfig
	readonly semanticSearch?: NamzuCliConfig['semanticSearch']
	/** See `NamzuCliConfig.imageGeneration`. */
	readonly imageGeneration?: ImageGenerationConfig
	/** `imageGeneration.enabled` as the settings files say it now, read for every request. */
	readonly readImageGenerationEnabled?: () => boolean
	/** See `NamzuCliConfig.progressNudge`. */
	readonly progressNudge?: ProgressNudgeConfig
	/** See `NamzuCliConfig.hooks`. */
	readonly hooks?: HooksConfig
	/** Set when a switch left hooks out of `hooks`; `/hooks` says so. See `hookSwitch`. */
	readonly hooksSwitch?: HooksSwitch
	/** See `NamzuCliConfig.disableSkillShellExecution`: commands inside a skill or custom command are not run. */
	readonly skillShellDisabled?: boolean
	/** See `NamzuCliConfig.statusLine`. Only the interactive terminal runs it. */
	readonly statusLine?: StatusLineConfig
	readonly compaction?: CompactionCliConfig
	/** The `teams` settings as the config files and the `--teams` flag say now, read at every named `Agent` call. */
	readonly readTeams?: () => TeamsConfig | undefined
	readonly memory?: MemoryCliConfig
	/** Configured per-turn limits, also applied when rebuilding a session. */
	readonly limits?: TurnLimitsConfig
	/** See `NamzuCliConfig.workflow`. */
	readonly workflow?: WorkflowCliConfig
	/** See `NamzuCliConfig.goal`. */
	readonly goal?: GoalCliConfig
	/** See `NamzuCliConfig.handBack`. */
	readonly handBack?: HandBackCliConfig
	/** See `NamzuCliConfig.effort`. */
	readonly savedEffort?: import('@namzu/sdk').ReasoningEffort
	/** See `NamzuCliConfig.closingSummary`. Only `false` is ever set. */
	readonly closingSummary?: boolean
	/** See `NamzuCliConfig.agentSettings`. Only `false` is ever set. */
	readonly agentSettings?: boolean
	/** See `NamzuCliConfig.outputStyle`. */
	readonly outputStyle?: string
	/** See `NamzuCliConfig.attribution`. */
	readonly attribution?: string
	/** See `NamzuCliConfig.promptSuggestions`. Only `false` is ever set. */
	readonly promptSuggestions?: boolean
	/** See `NamzuCliConfig.respectGitignore`. Only `false` is ever set. */
	readonly respectGitignore?: boolean
	/** See `NamzuCliConfig.decision`. */
	readonly decision?: DecisionConfig
	/**
	 * See `NamzuCliConfig.routing`. Present whenever the user config sets it:
	 * its presence is what makes Auto an available choice in the model picker
	 * and `/model auto`. Whether Auto is also the default is `autoDefault`.
	 */
	readonly routing?: RoutingConfig
	/**
	 * Auto is the default for this launch: `model: auto` is set and no model
	 * was pinned with `--model`. Meaningless without `routing`.
	 */
	readonly autoDefault?: boolean
	/**
	 * See `NamzuCliConfig.toolResultScreens`.
	 *
	 * Optional for the same reason as `logging` below — the App fixtures under
	 * `tui/__tests__/` build a context by hand and should not have to grow a
	 * field to keep compiling — but the standalone CLI always supplies it once
	 * the config file sets the key, because a screen that refuses results is a
	 * policy the operator stated, and the interactive session is the surface
	 * most of them use.
	 */
	readonly toolResultScreens?: readonly ToolResultScreenConfig[]
	/** See `NamzuCliConfig.additionalDirectories`, resolved absolute, plus `--add-dir`. */
	readonly additionalDirectories?: readonly string[]
	/**
	 * Isolation config, by the same reasoning as the two above: it belongs
	 * to the user, not to a command, so it has to reach the session
	 * whichever way namzu was started.
	 */
	readonly sandbox?: SandboxConfig
	/** Opted-in terminal notification settings from the resolved CLI config. */
	readonly tui?: TuiConfig
	/** Your Namzu network settings; absent means the defaults. */
	readonly network?: import('../config/schema.js').NetworkConfig
	/**
	 * True only when the real terminal launcher started this App for a person: it may then run your Namzu
	 * network (still subject to `network.enabled` and to the network being private). Absent for a Pal, an
	 * embedded App and every hand-built test fixture, so none of them opens a listener or advertises.
	 */
	readonly runNetwork?: boolean
	/** The resolved `telemetry` block, for the health checks `/doctor` runs. */
	readonly telemetry?: NamzuCliConfig['telemetry']
	/** The `updates` settings of the resolved CLI config. */
	readonly updates?: UpdatesConfig
	/**
	 * --verbose/--quiet/NAMZU_LOG_LEVEL and --log-format/NAMZU_LOG_FORMAT,
	 * resolved once in `cli.ts` before the TUI launches. Optional for the
	 * same reason as `CommandContext.logging`: the many `<App ctx={...}>`
	 * fixtures under `tui/__tests__/` never touch logging and should not
	 * have to grow a field to keep compiling.
	 */
	readonly logging?: ResolvedLogging
}
