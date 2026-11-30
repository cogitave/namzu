import { z } from 'zod'
import {
	COMMON_LAYOUT_MAX_AGENTS,
	COMMON_LAYOUT_MAX_COMMANDS,
	COMMON_LAYOUT_MAX_MCP_SERVERS,
	COMMON_LAYOUT_MAX_SKILLS,
	MAX_AGENT_DIRS_PER_PLUGIN,
	MAX_COMMAND_DIRS_PER_PLUGIN,
	MAX_CONNECTORS_PER_PLUGIN,
	MAX_HOOKS_PER_PLUGIN,
	MAX_MCP_SERVERS_PER_PLUGIN,
	MAX_PERSONAS_PER_PLUGIN,
	MAX_SKILLS_PER_PLUGIN,
	MAX_TOOLS_PER_PLUGIN,
	PLUGIN_NAME_MAX_LENGTH,
} from '../../constants/plugin/index.js'
import type {
	RequestContextChange,
	RequestContextSnapshot,
} from '../../runtime/query/request-context.js'
import type { PluginId, SessionId, TurnId } from '../ids/index.js'
import type { Message, ToolResultContent } from '../message/index.js'
import type { CancelCause } from '../session/cancel-cause.js'
import type { ToolResult } from '../tool/index.js'

// ---------------------------------------------------------------------------
// Plugin scope — where the plugin is installed
// ---------------------------------------------------------------------------

export type PluginScope = 'project' | 'user'

export function assertPluginScope(scope: PluginScope): void {
	switch (scope) {
		case 'project':
		case 'user':
			return
		default: {
			const _exhaustive: never = scope
			throw new Error(`Unknown PluginScope: ${_exhaustive}`)
		}
	}
}

// ---------------------------------------------------------------------------
// Plugin status — lifecycle state machine
// ---------------------------------------------------------------------------

export type PluginStatus = 'installed' | 'enabled' | 'disabled' | 'error'

export function assertPluginStatus(status: PluginStatus): void {
	switch (status) {
		case 'installed':
		case 'enabled':
		case 'disabled':
		case 'error':
			return
		default: {
			const _exhaustive: never = status
			throw new Error(`Unknown PluginStatus: ${_exhaustive}`)
		}
	}
}

// ---------------------------------------------------------------------------
// Plugin contribution types
// ---------------------------------------------------------------------------

export type PluginContributionType =
	| 'tool'
	| 'skill'
	| 'hook'
	| 'mcp_server'
	| 'connector'
	| 'persona'

export function assertPluginContributionType(type: PluginContributionType): void {
	switch (type) {
		case 'tool':
		case 'skill':
		case 'hook':
		case 'mcp_server':
		case 'connector':
		case 'persona':
			return
		default: {
			const _exhaustive: never = type
			throw new Error(`Unknown PluginContributionType: ${_exhaustive}`)
		}
	}
}

// ---------------------------------------------------------------------------
// Hook system
// ---------------------------------------------------------------------------

export type PluginHookEvent =
	/**
	 * The operator's prompt, before the model sees it. Carries `prompt`.
	 * The one event that can BLOCK a turn (`skip`) and the one that can add
	 * to what the model is told (`annotate`).
	 */
	| 'user_prompt_submit'
	/**
	 * A host's session opened or closed. Carries `sessionId` and no `turnId`:
	 * these hooks run outside any turn. `session_start` carries `source`;
	 * `session_end` carries `endReason`. A `session_start` hook may answer with
	 * `context` (on `continue`) or `annotate`: text the model reads, from the
	 * first turn of the session on.
	 */
	| 'session_start'
	| 'session_end'
	/** A compaction pass is about to run / has run. Carries `compaction`. */
	| 'pre_compact'
	| 'post_compact'
	/**
	 * A child session is starting, before its first prompt. Carries `parentSessionId`,
	 * `parentTurnId` and `agentType`. A hook may `annotate` to add context to the
	 * child's turn.
	 */
	| 'subagent_start'
	/** A child session's turn ended. Fired after its own `turn_end`; carries `parentSessionId`, `parentTurnId` and `agentType`. */
	| 'subagent_stop'
	| 'turn_start'
	| 'turn_end'
	/**
	 * A turn ended because the model call or the turn itself failed, not because
	 * the model finished. Carries `error` (the message). Observational: the turn
	 * has already failed.
	 */
	| 'turn_failure'
	| 'turn_interrupt'
	| 'pre_tool_use'
	| 'post_tool_use'
	/**
	 * A tool call ended in failure. Fired after `post_tool_use` for the same
	 * call, only when the result is a failure. Carries `toolName`, `toolInput`
	 * and `toolResult`.
	 */
	| 'post_tool_use_failure'
	/**
	 * Every tool call of one model step has settled, before the next model
	 * request. Fired once per step; carries `toolCalls`. `post_tool_use` fires
	 * per call and calls may run side by side, so this is the place to look at
	 * the step as a whole. `continue` may carry `halt`.
	 */
	| 'post_tool_batch'
	/**
	 * A tool call was refused without a person saying No: by a rule, the
	 * policy of the current mode, a classifier, or a hook. Carries `toolName`,
	 * `toolInput` and `reason`. Observational.
	 */
	| 'permission_denied'
	/**
	 * A person is about to be asked whether a tool call may run. Carries
	 * `toolName` and `toolInput`. A hook may answer before the question is
	 * shown: `continue` with `permission: { decision: 'allow' }` approves the
	 * call (never one that is always asked about), `skip` refuses it.
	 */
	| 'permission_request'
	/**
	 * The host wants the operator's attention: a review is waiting, or a turn
	 * settled. Carries `notification` (`type` and `message`). Observational.
	 */
	| 'notification'
	/**
	 * A file a hook asked to watch changed on disk. Carries `filePath` and
	 * `change`. Fired by the host once the file has been still for a moment, so a
	 * burst of writes is one event. A hook cannot refuse anything here; it may
	 * hand back a new list of paths to watch (`watchPaths`).
	 */
	| 'file_changed'
	/**
	 * The folder the session's shell commands run in changed. Carries `oldCwd`
	 * and `newCwd`. Fired by the host, never when the two are the same folder.
	 */
	| 'cwd_changed'
	/**
	 * A worktree is about to be created. Carries `worktreeName` (the suggested
	 * name) and `worktreeRoot` (where a relative answer is placed). A hook that
	 * answers with a path (`worktreePath`) makes the worktree itself; the host
	 * then creates none.
	 */
	| 'worktree_create'
	/**
	 * A worktree is about to be removed. Carries `worktreePath`. A hook on it
	 * does the removing; the host then removes nothing.
	 */
	| 'worktree_remove'
	/**
	 * The session's model is about to change (`/model`, the model picker, the
	 * model's own switch request). Carries `modelSwitch` (the model left, the
	 * model asked for, and what asked). A hook answers before anything changes:
	 * `skip` refuses the switch, `continue` with `permission: { decision: 'ask' }`
	 * has the person confirm it, and `allow` (or no answer) lets it go ahead.
	 */
	| 'pre_model_switch'
	/**
	 * The session's model changed, whatever the cause. Carries `modelSwitch`.
	 * A hook may `annotate`: the text reaches the model with the first request
	 * the new model serves.
	 */
	| 'post_model_switch'
	/**
	 * A tool server asked the person for input. Carries `elicitation`. A hook
	 * may answer for the person (`elicitation: { action, content }`, with
	 * `accept`, `decline` or `cancel`) and the question is not shown; `skip`
	 * declines it.
	 */
	| 'elicitation'
	/**
	 * The person (or an `elicitation` hook) answered a tool server's question,
	 * before the answer is sent. Carries `elicitation` with the `action` and
	 * `content` about to go. A hook may replace either (`elicitation`); `skip`
	 * turns the answer into a decline.
	 */
	| 'elicitation_result'
	/**
	 * A folder was added to the session's working folders (`/add-dir`). Carries
	 * `directory` (absolute) and `directorySource`. Observational.
	 */
	| 'directory_added'
	/**
	 * An instruction file (AGENTS.md, a rule, a file it includes) was read into
	 * the session. Carries `instructions`. Observational: it cannot be refused.
	 */
	| 'instructions_loaded'
	/**
	 * A command the person typed (`/name args`) expanded into a prompt, before
	 * that prompt goes on. Carries `expansion` and, as `prompt`, what the
	 * command expanded to. `skip` stops it, and `annotate` adds context.
	 */
	| 'user_prompt_expansion'
	/**
	 * A shell command written inside a skill or a custom command is about to run
	 * while that text loads (`!`cmd`` or a fenced block opened with three backticks
	 * and a bang), after the permission check allowed it and before it starts.
	 * Carries `toolName`, `toolInput` (`command`), `toolCallId` (new for each
	 * command) and `skillShell`. `skip` refuses that one command, which stays
	 * out of the text; `continue` with `halt` stops the whole load.
	 */
	| 'pre_skill_shell_command'
	/**
	 * A task is being created (`task_create`), before it is. Carries `task`.
	 * `skip` refuses it, and the reason reaches the model.
	 */
	| 'task_created'
	/**
	 * A task is being marked completed (`task_update` with a status of
	 * `completed`), before it is. Carries `task`. `skip` refuses it, and the
	 * reason reaches the model.
	 */
	| 'task_completed'
	/**
	 * A teammate has finished its turn and is about to go idle. Carries
	 * `teammateName` and `teamName`. `skip` keeps it working: the reason is sent
	 * to it as feedback (shell exit code 2).
	 */
	| 'teammate_idle'
	/** A teammate was started. Carries `teammateName` and `teamName`. Observational. */
	| 'teammate_start'
	/** A teammate left the team (shut down, stopped or ended). Carries `teammateName` and `teamName`. Observational. */
	| 'teammate_stop'
	| 'pre_llm_call'
	| 'post_llm_call'
	| 'iteration_start'
	| 'iteration_end'

/**
 * Hook event names that were renamed when turns replaced runs. A config that
 * still names one is refused, and the refusal names the replacement.
 */
export const RENAMED_PLUGIN_HOOK_EVENTS: Readonly<Record<string, PluginHookEvent>> = {
	run_start: 'turn_start',
	run_end: 'turn_end',
	run_interrupt: 'turn_interrupt',
}

export function assertPluginHookEvent(event: PluginHookEvent): void {
	const renamed = RENAMED_PLUGIN_HOOK_EVENTS[event as string]
	if (renamed !== undefined) {
		throw new Error(`Hook event '${event as string}' was renamed to '${renamed}'.`)
	}
	switch (event) {
		case 'user_prompt_submit':
		case 'session_start':
		case 'session_end':
		case 'pre_compact':
		case 'post_compact':
		case 'subagent_start':
		case 'subagent_stop':
		case 'turn_start':
		case 'turn_end':
		case 'turn_failure':
		case 'turn_interrupt':
		case 'pre_tool_use':
		case 'post_tool_use':
		case 'post_tool_use_failure':
		case 'post_tool_batch':
		case 'permission_denied':
		case 'permission_request':
		case 'notification':
		case 'file_changed':
		case 'cwd_changed':
		case 'worktree_create':
		case 'worktree_remove':
		case 'pre_model_switch':
		case 'post_model_switch':
		case 'elicitation':
		case 'elicitation_result':
		case 'directory_added':
		case 'instructions_loaded':
		case 'user_prompt_expansion':
		case 'pre_skill_shell_command':
		case 'task_created':
		case 'task_completed':
		case 'teammate_idle':
		case 'teammate_start':
		case 'teammate_stop':
		case 'pre_llm_call':
		case 'post_llm_call':
		case 'iteration_start':
		case 'iteration_end':
			return
		default: {
			const _exhaustive: never = event
			throw new Error(`Unknown PluginHookEvent: ${_exhaustive}`)
		}
	}
}

/**
 * What an extension is shown about a model call it is about to make.
 *
 * A projection, not the live request object. The wire params carry driver
 * concerns an extension has no business depending on, and handing them
 * over would make every future field of that type part of the plugin
 * contract by accident.
 */
export interface PluginModelRequest {
	/** SDK provider-input content inventory; excludes adapter/server-private transformations. */
	readonly context?: {
		readonly snapshot: RequestContextSnapshot
		/** Compared with the preceding pre_llm_call in this turn; absent on the first. */
		readonly change?: RequestContextChange
	}
	readonly model: string
	readonly messages: readonly Message[]
	/** Names only. A hook auditing tool exposure needs the set, not the schemas. */
	readonly toolNames: readonly string[]
	readonly temperature?: number
	readonly maxTokens?: number
}

/** What an extension is shown about the model's reply. */
export interface PluginModelResponse {
	readonly content: string | null
	readonly toolNames: readonly string[]
	readonly finishReason: string
	readonly usage: {
		readonly promptTokens: number
		readonly completionTokens: number
		readonly totalTokens: number
	}
}

/** What a compaction hook is shown about the pass. */
export interface PluginCompactionInfo {
	/**
	 * `threshold`: the estimate crossed the line. `overflow`: the provider
	 * rejected the prompt. `manual`: a host asked for the pass outside a turn
	 * (a person's `/compact`, a summarised span, an idle pass); test `trigger`
	 * to tell a person's request from the kernel's own.
	 */
	readonly reason: 'threshold' | 'overflow' | 'manual'
	readonly tokensBefore: number
	/** Present on `post_compact`. */
	readonly tokensAfter?: number
	readonly contextWindowTokens: number
	/**
	 * Who started the pass: `manual` for one a person asked for (`/compact`,
	 * summarising a span), `auto` for every pass the kernel or a host started
	 * on its own (the threshold, a provider overflow, an idle pass). The
	 * kernel always sets it; it is optional only so a host that builds this
	 * context by hand keeps compiling. A matcher on these two events tests it.
	 */
	readonly trigger?: 'manual' | 'auto'
	/**
	 * On `pre_compact`: what the person typed with the command, or `null` when
	 * they typed nothing or the pass is not one a person asked for.
	 */
	readonly instructions?: string | null
	/**
	 * On `post_compact`: the summary the pass wrote, cut to
	 * `MAX_COMPACTION_SUMMARY_HOOK_CHARS`. Absent when the pass wrote none (a
	 * context reducer shed the history, or the pass shed nothing).
	 */
	readonly summary?: string
}

/** One call in a `post_tool_batch` hook's context. */
export interface PluginToolBatchCall {
	readonly toolCallId: string
	readonly toolName: string
	readonly toolInput: unknown
	/** The text the model was given for the call, a refusal or an error included. */
	readonly output: string
	readonly isError: boolean
}

/** What happened to a watched file, on `file_changed`. */
export type PluginFileChange = 'change' | 'add' | 'unlink'

/** What a `notification` hook is shown. */
export interface PluginNotificationInfo {
	/**
	 * `approval_required` (a review is waiting), `turn_settled` (a turn ended) or
	 * `idle_prompt` (the host has waited for the operator for a while).
	 */
	readonly type: 'approval_required' | 'turn_settled' | 'idle_prompt'
	readonly message: string
}

/**
 * Why a conversation began, on `session_start`: `startup` for a conversation
 * with no earlier turn, `resume` for one that already had turns (a resumed
 * conversation, a `--continue`, a fork, or a session rebuilt under a running
 * one), `clear` for the empty conversation a host opens when the person
 * clears the old one (`/clear`, `/new`), `fork` for the copy `/fork` opens, and
 * `compact` for the `session_start` run that follows a compaction pass in the
 * same conversation (what its hooks say reaches the model on its next turn).
 */
export type PluginSessionSource = 'startup' | 'resume' | 'clear' | 'fork' | 'compact'

/**
 * Why a conversation ended, on `session_end`: `exit` when the host is
 * finishing with it (the process ends, the person quits), `replaced` when the
 * host moves to another session or conversation in its place (a model or
 * account switch, another conversation opened or forked), `clear` when the
 * person cleared it and a new, empty conversation begins (`/clear`, `/new`).
 */
export type PluginSessionEndReason = 'exit' | 'replaced' | 'clear'

/** What asked for a model change, on `pre_model_switch` and `post_model_switch`. */
export type PluginModelSwitchSource = 'command' | 'picker' | 'tool' | 'auto'

/** What a model-switch hook is shown. */
export interface PluginModelSwitchInfo {
	/** The model in use before the change, with its provider when known (`provider/model`). */
	readonly fromModel: string
	/** The model the session uses after the change. */
	readonly toModel: string
	/** What the person (or the model) typed, when it differs from `toModel`; `null` when nothing was typed. */
	readonly requestedModel: string | null
	/** `command` (`/model`), `picker`, `tool` (the model's own request) or `auto` (Auto on). */
	readonly source: PluginModelSwitchSource
}

/** A tool server's question to the person, and the answer, on `elicitation` and `elicitation_result`. */
export interface PluginElicitationInfo {
	readonly serverName: string
	readonly message: string
	readonly mode?: 'form' | 'url'
	readonly url?: string
	readonly elicitationId?: string
	/** The form the server wants filled in, as the server wrote it. */
	readonly requestedSchema?: unknown
	/** On `elicitation_result`: how the question was answered. */
	readonly action?: PluginElicitationAction
	/** On `elicitation_result`: the values given. */
	readonly content?: Readonly<Record<string, unknown>>
}

export type PluginElicitationAction = 'accept' | 'decline' | 'cancel'

/** What answers a tool server's question in place of the person. */
export interface PluginElicitationAnswer {
	readonly action: PluginElicitationAction
	readonly content?: Readonly<Record<string, unknown>>
}

/** What added a working folder, on `directory_added`. */
export type PluginDirectorySource = 'slash_command'

export type PluginInstructionMemoryType = 'User' | 'Project' | 'Local'

/** Why an instruction file was read, on `instructions_loaded`. */
export type PluginInstructionLoadReason =
	| 'session_start'
	| 'nested_traversal'
	| 'include'
	| 'compact'

/** What an `instructions_loaded` hook is shown. */
export interface PluginInstructionsInfo {
	readonly filePath: string
	readonly memoryType: PluginInstructionMemoryType
	readonly loadReason: PluginInstructionLoadReason
	/** The file that was being read when this one was included, for `include`. */
	readonly parentFilePath?: string
	/** The file whose location led to this one, for `nested_traversal`. */
	readonly triggerFilePath?: string
}

/** What a `user_prompt_expansion` hook is shown. */
export interface PluginPromptExpansionInfo {
	readonly expansionType: 'slash_command'
	/** The command's name, without the slash. */
	readonly commandName: string
	/** What was typed after the name. */
	readonly commandArgs: string
	/** Where the command came from (`user`, `project`, `plugin`, `skill`), when known. */
	readonly commandSource?: string
}

/** Who asked for a skill or command to load, on `pre_skill_shell_command`. */
export type PluginSkillShellInvoker = 'user' | 'model' | 'other'

/** What a `pre_skill_shell_command` hook is shown beside the command itself. */
export interface PluginSkillShellInfo {
	/** The skill or command whose text holds the shell command, without the slash. */
	readonly commandName: string
	/** Where it came from (`user`, `project`, `plugin`, `skill`, `system`), when known. */
	readonly commandSource?: string
	/**
	 * `user` for a command the person typed, `model` for the skill tool, `other`
	 * for a preload into a sub-agent or anything not known.
	 */
	readonly invokedBy: PluginSkillShellInvoker
}

/** What a task hook is shown. */
export interface PluginTaskInfo {
	/** Absent on `task_created`: the task has no id yet. */
	readonly id?: string
	readonly subject?: string
	readonly description?: string
}

export interface PluginHookContext {
	/** The turn the hook fired in. Absent on `session_start` and `session_end`. */
	readonly turnId?: TurnId
	readonly pluginId: PluginId
	readonly event: PluginHookEvent
	/** The host's session. Always present. */
	readonly sessionId: SessionId
	/** The session that delegated, on `subagent_start` and `subagent_stop`. */
	readonly parentSessionId?: SessionId
	/** The turn whose tool call spawned the child, on `subagent_start` and `subagent_stop`. */
	readonly parentTurnId?: TurnId
	/** The name of the agent the child runs, on `subagent_start` and `subagent_stop`. */
	readonly agentType?: string
	/** Why the session started, on `session_start`. */
	readonly source?: PluginSessionSource
	/** Why the session closed, on `session_end`. */
	readonly endReason?: PluginSessionEndReason
	/** The operator's prompt, on `user_prompt_submit`. */
	readonly prompt?: string
	/** The file that changed, absolute, on `file_changed`. */
	readonly filePath?: string
	/** What happened to `filePath`, on `file_changed`. */
	readonly change?: PluginFileChange
	/** The folder commands ran in before, on `cwd_changed`. */
	readonly oldCwd?: string
	/** The folder commands run in now, on `cwd_changed`. */
	readonly newCwd?: string
	/** The suggested name of the worktree, on `worktree_create`. */
	readonly worktreeName?: string
	/** The folder a relative worktree path is placed under, on `worktree_create`. */
	readonly worktreeRoot?: string
	/** The commit or branch the worktree should start from, on `worktree_create`, when one was asked for. */
	readonly worktreeBaseRef?: string
	/** The worktree to remove, on `worktree_remove`. */
	readonly worktreePath?: string
	/** The model change, on `pre_model_switch` and `post_model_switch`. */
	readonly modelSwitch?: PluginModelSwitchInfo
	/** The tool server's question and the answer, on `elicitation` and `elicitation_result`. */
	readonly elicitation?: PluginElicitationInfo
	/** The folder added, absolute, on `directory_added`. */
	readonly directory?: string
	/** What added it, on `directory_added`. */
	readonly directorySource?: PluginDirectorySource
	/** The instruction file, on `instructions_loaded`. */
	readonly instructions?: PluginInstructionsInfo
	/** The command that expanded, on `user_prompt_expansion`. */
	readonly expansion?: PluginPromptExpansionInfo
	/** The skill or command that holds the shell command, on `pre_skill_shell_command`. */
	readonly skillShell?: PluginSkillShellInfo
	/** The task, on `task_created` and `task_completed`. */
	readonly task?: PluginTaskInfo
	/**
	 * The teammate's name, on `teammate_idle`, `teammate_start` and `teammate_stop`, and on
	 * `task_created` and `task_completed` when a teammate makes or completes the task.
	 */
	readonly teammateName?: string
	/** The team that teammate belongs to; present wherever `teammateName` is. */
	readonly teamName?: string
	/** The pass, on `pre_compact` and `post_compact`. */
	readonly compaction?: PluginCompactionInfo
	readonly toolName?: string
	/**
	 * The id of the call, on `pre_tool_use`, `post_tool_use`,
	 * `post_tool_use_failure`, `permission_request` and `permission_denied`: the
	 * same id `post_tool_batch` carries as `toolCallId`, so a hook can pair a
	 * before with an after. Absent on a call a tool makes through
	 * `dispatchTool` (it has no model-issued id).
	 */
	readonly toolCallId?: string
	readonly toolInput?: unknown
	readonly toolResult?: ToolResult
	/** The calls of one model step with their outcomes, on `post_tool_batch`. */
	readonly toolCalls?: readonly PluginToolBatchCall[]
	/** Why the call was refused, on `permission_denied`. */
	readonly reason?: string
	/** The failure's message, on `turn_failure`. */
	readonly error?: string
	/** What the host is telling the operator, on `notification`. */
	readonly notification?: PluginNotificationInfo
	/**
	 * On `turn_end` and `subagent_stop` when an earlier answer to the same
	 * event kept the turn going: the hook is being asked again about a turn it
	 * already refused to let end. A hook that always refuses would otherwise
	 * keep the model working until the turn's own limits stop it.
	 */
	readonly stopHookActive?: boolean
	/**
	 * On `turn_end` and `subagent_stop`: the text of the model's last message
	 * of the turn, cut to `MAX_LAST_MESSAGE_HOOK_CHARS`. Absent when the turn
	 * produced no text (it ended on a tool call, was interrupted before the
	 * model wrote anything, or failed).
	 */
	readonly lastAssistantMessage?: string
	readonly iteration?: number
	/**
	 * Why the turn was stopped, on `turn_interrupt`.
	 *
	 * That hook is emitted only for a root session's turn carrying the explicit `user`
	 * cause. Keeping the field typed as the complete cause vocabulary lets a
	 * host narrow normally and leaves room for a future, deliberate expansion
	 * without overloading `event` or an error sentence.
	 */
	readonly cancelCause?: CancelCause

	/**
	 * The request about to be sent, on `pre_llm_call`.
	 *
	 * Both model-call hooks fired directly beside this data and were handed
	 * none of it — only a turn id and an iteration number — so an extension
	 * could observe THAT a call was happening and nothing about what it
	 * was. A redaction pass, a prompt audit, a per-tenant token ledger: all
	 * of them needed the one thing the hook did not carry.
	 *
	 * Read-only. Frozen before fan-out for the same reason probe events
	 * are: a hook that mutated the live request would change what every
	 * later hook sees, and the last one registered would silently win.
	 * Shaping the request stays the job of the single-slot host callback
	 * that owns it, where one writer is the contract rather than an
	 * accident of registration order.
	 *
	 * The freeze is one level deep, as elsewhere: each message is a frozen
	 * copy, so writing to one is inert and cannot reach the turn's history,
	 * but a nested array inside a message is still the turn's own.
	 */
	readonly request?: Readonly<PluginModelRequest>

	/**
	 * What came back, on `post_llm_call`. Read-only, same reasoning.
	 */
	readonly response?: Readonly<PluginModelResponse>
	/**
	 * Aborts when this hook's run is cancelled or its deadline expires.
	 * `turn_interrupt` is the exception: the turn is already cancelled, so its
	 * handler receives a fresh signal that represents only the bounded cleanup
	 * deadline. The original verdict is available as `cancelCause`.
	 *
	 * The runtime stops waiting on a slow hook either way, but in-process
	 * JavaScript cannot be forcibly stopped. Without a signal the hook itself
	 * never learns it was abandoned: an HTTP request inside it keeps a socket
	 * open and its eventual side effects can happen after the turn moved on. A
	 * hook doing I/O must forward this signal and stop publishing when it
	 * aborts.
	 */
	readonly signal?: AbortSignal
}

/**
 * What a hook may say about a tool call beyond letting it run or not. Only
 * `allow` and `ask` exist here: a refusal is `skip`, which always wins.
 *
 * `allow` stands in for the person's yes ONLY on a call that would have been
 * asked about for no reason beyond "it changes something". It never covers a
 * sandbox escape, a path outside the roots, a call the tool declares it always
 * needs approval for, a call a rule sent to review explicitly, or one the tool
 * declares destructive; and it never reopens what a rule denied.
 * `ask` makes the call go to a person even where a rule or the tool's own
 * read-only declaration would have let it through.
 */
export interface PluginHookPermission {
	readonly decision: 'allow' | 'ask'
	readonly reason?: string
}

/** Extra facts a hook may attach to the verdicts that let the work go on. */
export interface PluginHookNotes {
	/**
	 * Text for the model. On a tool event it is appended to what the model
	 * reads of that call; on `user_prompt_submit` it joins the turn's context.
	 */
	readonly context?: string
	/** Stop the turn once the current step is done. `reason` is shown to the operator. */
	readonly halt?: { readonly reason: string }
	/** A warning for the operator, reported through the logger. */
	readonly notice?: string
	/**
	 * On `file_changed`, `cwd_changed` and `session_start`: the files the host
	 * should watch from now on, replacing the list hooks gave before. Other
	 * events ignore it.
	 */
	readonly watchPaths?: readonly string[]
	/**
	 * On `worktree_create`: the folder the hook made. The host uses it as the
	 * worktree and creates none. Other events ignore it.
	 */
	readonly worktreePath?: string
	/**
	 * On `elicitation` and `elicitation_result`: the answer that stands in for
	 * the person's, or replaces what they gave. Other events ignore it.
	 */
	readonly elicitation?: PluginElicitationAnswer
	/**
	 * On `permission_denied`: the call may be made again. The refusal's text
	 * tells the model so; the retry goes through the same permission check.
	 * Other events ignore it.
	 */
	readonly retryable?: boolean
}

export type PluginHookResult =
	| ({
			action: 'continue'
			permission?: PluginHookPermission
	  } & PluginHookNotes)
	/**
	 * Add to what the model is told, without changing anything else.
	 *
	 * The answer a `user_prompt_submit` hook gives when it has context the
	 * model should have — the branch, the time, a ticket — and no opinion
	 * on the prompt. Accepted on that event only: a tool hook that returns
	 * it is rejected, because a tool result is not a place for context.
	 */
	| {
			action: 'annotate'
			text: string
			watchPaths?: readonly string[]
			notice?: string
	  }
	| ({ action: 'skip'; reason: string } & PluginHookNotes)
	| ({
			action: 'modify'
			input: unknown
			permission?: PluginHookPermission
	  } & PluginHookNotes)
	| { action: 'error'; message: string }
	| { action: 'retry' }
	/**
	 * Replace what the model sees, WITHOUT reporting the call as failed.
	 *
	 * The substitution seam already existed and was typed as a failure channel:
	 * the only way a `post_tool_use` hook could change the output was
	 * `action: 'error'`, which prefixes `Error: ` and sets the error flag. So
	 * redacting a credential out of a successful result was delivered to the
	 * model as a tool failure, and the model routed around a call that had
	 * worked — retrying it, or reporting to the user that it had failed.
	 *
	 * That is the difference this variant exists for. `error` says the call went
	 * wrong; this says the call went right and the model may not see all of it.
	 *
	 * `modify` is not this. It carries `input` and belongs to the pre-call
	 * hooks, which is why `post_tool_use` rejects it — a result is not an input,
	 * and reusing the variant would have made one action mean two things
	 * depending on where it was returned.
	 *
	 * Rich content blocks SURVIVE a replace unless `content` is given, because
	 * the common case is redacting text from a result whose image or resource
	 * is unaffected. A hook that needs to drop them passes `content: []`, and a
	 * hook redacting a secret that also appears in an image must — this variant
	 * cannot inspect what it is preserving.
	 */
	| ({
			action: 'replace'
			output: string
			content?: ToolResultContent
			/**
			 * Say, beside the result the model and the record carry, that a hook
			 * replaced it, so rewritten text is not passed off as the tool's own
			 * words. Off by default: a plugin that redacts quietly keeps doing so.
			 * A shell hook's replacement always sets it.
			 */
			disclose?: boolean
	  } & PluginHookNotes)

export function assertPluginHookResult(result: PluginHookResult): asserts result {
	const action = result.action
	switch (action) {
		case 'continue':
		case 'annotate':
		case 'skip':
		case 'modify':
		case 'error':
		case 'retry':
		case 'replace':
			break
		default: {
			const _exhaustive: never = action
			throw new Error(`Unknown PluginHookResult action: ${_exhaustive}`)
		}
	}
}

/** Actions the query can interpret for a particular hook event. */
export type PluginHookResultFor<E extends PluginHookEvent> = E extends 'user_prompt_submit'
	? Extract<PluginHookResult, { action: 'continue' | 'annotate' | 'skip' | 'error' }>
	: E extends 'user_prompt_expansion'
		? Extract<PluginHookResult, { action: 'continue' | 'annotate' | 'skip' | 'error' }>
		: E extends 'pre_skill_shell_command'
			? Extract<PluginHookResult, { action: 'continue' | 'skip' | 'error' }>
			: E extends
						| 'pre_model_switch'
						| 'elicitation'
						| 'elicitation_result'
						| 'task_created'
						| 'task_completed'
						| 'teammate_idle'
				? Extract<PluginHookResult, { action: 'continue' | 'skip' | 'error' }>
				: E extends 'post_model_switch'
					? Extract<PluginHookResult, { action: 'continue' | 'annotate' | 'error' }>
					: E extends 'directory_added' | 'instructions_loaded'
						? Extract<PluginHookResult, { action: 'continue' }>
						: E extends 'subagent_start'
							? Extract<PluginHookResult, { action: 'continue' | 'annotate' | 'error' }>
							: E extends 'pre_tool_use'
								? Extract<PluginHookResult, { action: 'continue' | 'skip' | 'modify' | 'error' }>
								: E extends 'post_tool_use'
									? Extract<
											PluginHookResult,
											{ action: 'continue' | 'replace' | 'retry' | 'error' }
										>
									: E extends 'post_tool_use_failure'
										? Extract<PluginHookResult, { action: 'continue' | 'error' }>
										: E extends 'permission_request'
											? Extract<PluginHookResult, { action: 'continue' | 'skip' }>
											: E extends 'pre_compact'
												? Extract<
														PluginHookResult,
														{
															action: 'continue' | 'annotate' | 'skip' | 'error'
														}
													>
												: E extends 'turn_end' | 'subagent_stop'
													? Extract<PluginHookResult, { action: 'continue' | 'skip' | 'error' }>
													: E extends 'session_start'
														? Extract<PluginHookResult, { action: 'continue' | 'annotate' }>
														: E extends
																	| 'turn_interrupt'
																	| 'session_end'
																	| 'notification'
																	| 'turn_failure'
																	| 'permission_denied'
																	| 'file_changed'
																	| 'cwd_changed'
																	| 'teammate_start'
																	| 'teammate_stop'
															? Extract<PluginHookResult, { action: 'continue' }>
															: Extract<PluginHookResult, { action: 'continue' | 'error' }>

/** The event and its handler verdict stay correlated, including in hook arrays. */
export type PluginHookDefinition<E extends PluginHookEvent = PluginHookEvent> =
	E extends PluginHookEvent
		? {
				readonly event: E
				readonly handler: (context: PluginHookContext) => Promise<PluginHookResultFor<E>>
				/**
				 * Lower comes first in the answers. Default 100.
				 *
				 * The hooks of one event start together and none waits for another, so
				 * priority no longer says who runs first; it says whose answer is read
				 * first. The first refusal in that order is the one the model is told,
				 * and of several rewrites the last in that order wins. Ties keep
				 * registration order. Convention: guards below 100, observers above.
				 */
				readonly priority?: number
				/**
				 * Text for the operator's status line while this hook runs. Carried on
				 * the `plugin_hook_executing` event; a host that draws no status line
				 * ignores it.
				 */
				readonly statusMessage?: string
				/**
				 * On a `file_changed` hook: the paths its matcher names, which the host
				 * watches for as long as the hook is attached. Listed by
				 * `PluginLifecycleManager.listHooks`.
				 */
				readonly watches?: readonly string[]
			}
		: never

// ---------------------------------------------------------------------------
// Plugin MCP server config
// ---------------------------------------------------------------------------

export interface PluginMCPServerConfig {
	readonly name: string
	readonly command: string
	readonly args?: readonly string[]
	readonly env?: Readonly<Record<string, string>>
	/** Maximum time to connect and discover this server. Default 10,000 ms. */
	readonly connectTimeoutMs?: number
}

/**
 * A server a plugin reaches over the network instead of starting. It is read
 * and reported; nothing connects to it yet, and the plugin file holds no
 * secret (a header value may name an environment variable as `${NAME}`).
 */
export interface PluginRemoteMCPServerConfig {
	readonly name: string
	readonly url: string
	/** Absent means `http`. */
	readonly transport?: 'http' | 'sse'
	readonly headers?: Readonly<Record<string, string>>
}

// ---------------------------------------------------------------------------
// Plugin manifest — validated at load time
// ---------------------------------------------------------------------------

export interface PluginManifest {
	readonly name: string
	readonly version: string
	readonly description: string
	readonly author?: string
	/** Plugin-authored request context, present only while this plugin is enabled. */
	readonly instructions?: string
	readonly tools?: readonly string[]
	readonly skills?: readonly string[]
	/**
	 * Paths inside the plugin folder. A path that ends in `.json` names a file of
	 * shell, http or prompt hook entries (read by the host, see `hookEntries`);
	 * any other path is a JavaScript module exporting a `hooks` array.
	 */
	readonly hooks?: readonly string[]
	/**
	 * Shell, http or prompt hook entries written inline: the same events object a
	 * hooks file holds (event name to a list of entries or groups). The runtime
	 * keeps it as written; the host that owns shell hooks reads it.
	 */
	readonly hookEntries?: Readonly<Record<string, unknown>>
	readonly mcpServers?: readonly PluginMCPServerConfig[]
	/** Servers reached over the network: read and reported, never started by the lifecycle. */
	readonly remoteMcpServers?: readonly PluginRemoteMCPServerConfig[]
	readonly connectors?: readonly string[]
	readonly personas?: readonly string[]
	/**
	 * Folders of markdown prompt files, relative to the plugin folder. Each
	 * file is a slash command named `<plugin>__<file name>`. The runtime does
	 * not read them: the host that owns slash commands does.
	 */
	readonly commands?: readonly string[]
	/**
	 * Folders of markdown agent files, relative to the plugin folder. Each
	 * file is an agent type named `<plugin>__<name>`. Read by the host that
	 * owns delegation, not by the runtime.
	 */
	readonly agents?: readonly string[]
	/** Operating systems the plugin supports, as `process.platform` names them. Absent means all. */
	readonly platforms?: readonly string[]
	/** Runtime versions the plugin supports. Absent means any. */
	readonly engines?: { readonly namzu?: string }
	/**
	 * Which layout the manifest was read from. Set only by the common-layout
	 * reader, never by the schema: a `plugin.json` cannot claim it.
	 */
	readonly layout?: 'common'
}

export const PluginMCPServerConfigSchema = z
	.object({
		name: z.string().min(1),
		command: z.string().min(1),
		args: z.array(z.string()).optional(),
		env: z.record(z.string(), z.string()).optional(),
		connectTimeoutMs: z.number().int().positive().max(3_600_000).optional(),
	})
	.strict()

export const PluginRemoteMCPServerConfigSchema = z
	.object({
		name: z.string().min(1),
		url: z.string().min(1).max(2048),
		transport: z.enum(['http', 'sse']).optional(),
		headers: z.record(z.string(), z.string()).optional(),
	})
	.strict()

/** A folder inside the plugin: relative, no `..` step, no drive or root. */
const PluginRelativeDirSchema = z
	.string()
	.min(1)
	.refine(
		(value) =>
			!/^([a-zA-Z]:|[\\/])/.test(value) && !value.split(/[\\/]/).some((part) => part === '..'),
		'must be a folder inside the plugin, with no ".." and no absolute path',
	)

const makePluginManifestSchema = (limits: {
	readonly mcpServers: number
	readonly skills: number
	readonly commands: number
	readonly agents: number
}) =>
	z.object({
		name: z
			.string()
			.min(1)
			.max(PLUGIN_NAME_MAX_LENGTH)
			.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Plugin name must be lowercase kebab-case'),
		version: z.string().min(1),
		description: z.string().min(1),
		author: z.string().optional(),
		instructions: z.string().min(1).optional(),
		tools: z.array(z.string()).max(MAX_TOOLS_PER_PLUGIN).optional(),
		skills: z.array(z.string()).max(limits.skills).optional(),
		hooks: z.array(z.string()).max(MAX_HOOKS_PER_PLUGIN).optional(),
		hookEntries: z.record(z.string(), z.unknown()).optional(),
		mcpServers: z.array(PluginMCPServerConfigSchema).max(limits.mcpServers).optional(),
		remoteMcpServers: z.array(PluginRemoteMCPServerConfigSchema).max(limits.mcpServers).optional(),
		connectors: z.array(z.string()).max(MAX_CONNECTORS_PER_PLUGIN).optional(),
		personas: z.array(z.string()).max(MAX_PERSONAS_PER_PLUGIN).optional(),
		commands: z.array(PluginRelativeDirSchema).max(limits.commands).optional(),
		agents: z.array(PluginRelativeDirSchema).max(limits.agents).optional(),
		/** Operating systems the plugin supports, as `process.platform` names them. Absent means all. */
		platforms: z.array(z.string().min(1)).max(16).optional(),
		/** Runtime versions the plugin supports. Absent means any. */
		engines: z.object({ namzu: z.string().min(1).max(200).optional() }).optional(),
	})

export const PluginManifestSchema = makePluginManifestSchema({
	mcpServers: MAX_MCP_SERVERS_PER_PLUGIN,
	skills: MAX_SKILLS_PER_PLUGIN,
	commands: MAX_COMMAND_DIRS_PER_PLUGIN,
	agents: MAX_AGENT_DIRS_PER_PLUGIN,
})

/** The same shape with the larger limits a plugin in the common plugin layout may use. */
export const CommonLayoutManifestSchema = makePluginManifestSchema({
	mcpServers: COMMON_LAYOUT_MAX_MCP_SERVERS,
	skills: COMMON_LAYOUT_MAX_SKILLS,
	commands: COMMON_LAYOUT_MAX_COMMANDS,
	agents: COMMON_LAYOUT_MAX_AGENTS,
})

// ---------------------------------------------------------------------------
// Plugin definition — stored in registry
// ---------------------------------------------------------------------------

export interface PluginDefinition {
	readonly id: PluginId
	readonly manifest: PluginManifest
	readonly scope: PluginScope
	readonly status: PluginStatus
	readonly rootDir: string
	readonly installedAt: number
	readonly enabledAt?: number
	readonly error?: string
}

// ---------------------------------------------------------------------------
// Plugin lifecycle events (discriminated union)
// ---------------------------------------------------------------------------

export type PluginLifecycleEvent =
	| {
			type: 'plugin_installed'
			pluginId: PluginId
			name: string
			scope: PluginScope
	  }
	| { type: 'plugin_enabled'; pluginId: PluginId; name: string }
	| { type: 'plugin_disabled'; pluginId: PluginId; name: string }
	| { type: 'plugin_uninstalled'; pluginId: PluginId; name: string }
	| { type: 'plugin_error'; pluginId: PluginId; name: string; error: string }
	| {
			type: 'plugin_hook_executed'
			pluginId: PluginId
			hookEvent: PluginHookEvent
			durationMs: number
	  }

export type PluginEventListener = (event: PluginLifecycleEvent) => void
