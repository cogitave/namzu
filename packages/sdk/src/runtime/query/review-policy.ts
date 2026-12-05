/**
 * How a turn resolves calls routed to review.
 *
 * An authorization rule says what a tool may do. A review policy says what
 * happens to calls the rules did not cover or explicitly routed to REVIEW.
 * The two axes are separate on purpose — a rule is a durable
 * statement an operator reviewed, and a mode is a property of ONE turn, the
 * difference between "we never force-push" and "this turn is unattended".
 *
 * Only calls the gate routed to review arrive here. A rule that denied one
 * already stopped it, and a rule that allowed one never asked. So a mode
 * decides the undecided and can never reopen what a rule closed; a host's
 * `--permission-mode` flag cannot widen a `deny`. That is the whole
 * precedence story between a flag and a config file, in one sentence.
 *
 * This lived in the operator application as one closure. It moved here
 * because none of it is about a terminal: the modes name kernel tools, the
 * exemptions reason about kernel tools' blast radius, and a second host
 * would otherwise write the same five branches and drift on the sixth.
 * What a host supplies is the one thing the kernel cannot: how to ask a
 * person (`prompt`).
 */

import { homedir } from 'node:os'
import { dirname, parse } from 'node:path'

import { allowRuleScope } from '../../authorization/gate.js'
import { unknownProgramInLine } from '../../authorization/program.js'
import type { ShellWord } from '../../authorization/shell-lexer.js'
import {
	type ShellInvocation,
	readShellLine,
	shellPathAccess,
} from '../../authorization/shell-paths.js'
import { withShellSession } from '../../authorization/shell-session-state.js'
import { effectiveBashWorkingDirectory } from '../../tools/builtins/bash-cwd.js'
import { BashTool } from '../../tools/builtins/bash.js'
import { isTrustedReadOnly } from '../../tools/trusted-read-only.js'
import type { ToolManager } from '../../toolsets/manager.js'
import type { AuthorizationRule } from '../../types/authorization/index.js'
import type {
	HITLResumeDecision,
	LaunchedScript,
	ResumeContext,
	ResumeHandler,
	ToolCallDeclined,
	ToolCallSummary,
	ToolModification,
} from '../../types/hitl/index.js'
import type { ApprovalPolicy } from '../../types/hitl/policy.js'
import type { SessionId, TurnId } from '../../types/ids/index.js'
import {
	CLASSIFY_NESTED_REFUSAL,
	PLAN_MODE_REFUSAL,
	PLAN_MODE_REFUSAL_WITH_PLAN_FILE,
	STRICT_MODE_REFUSAL,
	nestedCallModeRefusal,
} from '../../types/permission/index.js'
import type { ToolDefinition } from '../../types/tool/index.js'
import type { AutoReviewClassifier, AutoReviewDecision } from './auto-review/classifier.js'
import {
	autoReviewBlockedFeedback,
	autoReviewOversizedFeedback,
	autoReviewStoppedFeedback,
	autoReviewUnavailableFeedback,
} from './auto-review/feedback.js'
import { DECLINED_TOOL_CALL_FEEDBACK } from './declined.js'
import { shellEscalations } from './path-escalation.js'

/**
 * What the model is told about a call the classifier did not let run: a
 * verdict is a block not to route around, an action too long to read has to
 * be made smaller, and any other answer with no verdict is a hold that may be
 * tried again.
 */
function classifierRefusal(decision: Extract<AutoReviewDecision, { verdict: 'block' }>): string {
	if (decision.cause === 'rule') return autoReviewBlockedFeedback(decision.reason)
	if (decision.cause === 'oversized') return autoReviewOversizedFeedback(decision.reason)
	return autoReviewUnavailableFeedback(decision.reason)
}

export type ReviewMode =
	/** Ask a person. The default when a `prompt` is supplied. */
	| 'prompt'
	/** Approve it. The default without a `prompt`, and what every headless turn has always done. */
	| 'auto'
	/**
	 * Approve a file edit, ask about everything else.
	 *
	 * The mode an operator watching the agent write code actually wants: an
	 * `edit` or `write` inside the working directory is what they asked for
	 * and is undoable with `git`, so a prompt on each one is a prompt they
	 * answer `y` to forty times an hour — and a prompt that is always
	 * answered the same way trains the hand to answer the next one, which is
	 * the shell prompt, the same way. Shell commands, delegation and anything
	 * a tool declares destructive still ask.
	 */
	| 'accept-edits'
	/**
	 * Read and think, do not act. A call that only reads is approved (one that
	 * reads outside the roots is asked about, as in every mode but `strict`); a
	 * call that would change anything is refused with feedback telling the model
	 * to present its plan instead. The operator reads the plan and switches
	 * mode to have it carried out — the switch IS the approval. The kernel's
	 * `permissionMode: 'plan'` is the floor under this: it blocks a mutating
	 * call at execution with no feedback, where this refuses it at review
	 * with the words that make the model plan.
	 */
	| 'plan'
	/**
	 * Refuse it. Nothing runs unless a rule allowed it by name or pattern —
	 * the allowlist is the whole permission surface, which is the only form
	 * an unattended turn can actually be reasoned about.
	 */
	| 'strict'
	/**
	 * Run everything except what no mode may approve in advance.
	 *
	 * Where `auto` approves what remains after the questions a person must
	 * answer (a path outside the roots, a program nobody can name, a protected
	 * write), `bypass` approves outside paths and unknown programs but not protected
	 * writes. It still asks, or refuses when
	 * nobody can be asked: a `deny` rule (the gate refuses before this is
	 * reached), an `ask` rule or a hook that asked for a person, a catastrophic
	 * removal, a protected write, a tool's own `requiresApproval`, a sandbox escape, and a call
	 * whose safety checks did not finish. The dangerous-pattern floor refuses in
	 * the gate, unchanged. With nobody to ask, whatever would have been asked is
	 * refused.
	 */
	| 'bypass'
	/**
	 * Let a classifier model decide what a person would otherwise be asked.
	 *
	 * Needs a {@link ReviewPolicyOptions.classifier}. A call that `prompt` would
	 * ask about goes to it instead, and it allows or blocks; the questions that
	 * are a person's to answer (the same set `bypass` keeps) still go to one,
	 * or are refused when nobody can be asked. Calls that would not be asked
	 * about in `prompt`, calls `accept-edits` would approve, and the tools on
	 * {@link CLASSIFIER_SAFE_TOOLS} never reach it. See
	 * `runtime/query/auto-review/`.
	 */
	| 'classify'

export const REVIEW_MODES: readonly ReviewMode[] = [
	'prompt',
	'accept-edits',
	'auto',
	'strict',
	'plan',
	'bypass',
	'classify',
]

export function isReviewMode(value: unknown): value is ReviewMode {
	return typeof value === 'string' && (REVIEW_MODES as readonly string[]).includes(value)
}

export {
	CLASSIFY_NESTED_REFUSAL,
	PLAN_MODE_REFUSAL,
	PLAN_MODE_REFUSAL_WITH_PLAN_FILE,
	STRICT_MODE_REFUSAL,
	nestedCallModeRefusal,
}

/** The tools `accept-edits` approves without asking. Everything else prompts. */
export const ACCEPT_EDITS_TOOLS: ReadonlySet<string> = new Set(['edit', 'write', 'notebook_edit'])

/**
 * `write` declares every call destructive (its input cannot say whether the
 * file exists), so the flag cannot be what keeps `accept-edits` from covering
 * it: a new file and a replaced one are the same kind of edit to that mode.
 * A path outside the roots, a protected file and a rule's ask still stop it.
 */
function isFileWrite(name: string): boolean {
	return name === 'write'
}

/**
 * Writes that skip review anyway, in spite of declaring `readOnly: false`.
 *
 * This is an OVERRIDE of the tool's own declaration, and it is named as one.
 * The bar for an entry is that prompting would be unusable AND a bad write
 * cannot reach beyond the agent's own bookkeeping:
 *
 * - `task_create` / `task_update` / `update_goal` — the model's own plan for
 *   the current request, written several times per planning turn; asking
 *   each time would put a consent dialog between the agent and its todo
 *   list. What a bad write costs is a polluted task list, visible in the
 *   transcript, and it grants nothing.
 *
 * `save_memory` is deliberately NOT here. Content saved now is retrievable
 * by `search_memory` in a later session, so a tool result that talks the
 * model into saving something reaches a future turn's reasoning. A write
 * that survives the process is not read-only under any reading.
 */
export const REVIEW_EXEMPT_WRITES: ReadonlySet<string> = new Set([
	'task_create',
	'task_update',
	'update_goal',
])

/**
 * Whether a call runs without review: it declares itself read-only and is
 * trusted to say so, or it is a named exemption above.
 *
 * The read-only half comes from the tool's own declaration through
 * `isTrustedReadOnly`, the predicate the authorization gate uses, never from
 * a list of names kept here: a renamed tool would otherwise change posture
 * with nothing to notice. A fetch declares itself read-only and is still a
 * request leaving the machine to an address the model chose, so `network`
 * tools are reviewed like a shell command. A tool the registry does not
 * know, or one that declares nothing, is reviewed.
 */
export function isReviewExempt(
	registry: Pick<ToolManager, 'get' | 'sourceOf'>,
	name: string,
	input: unknown,
): boolean {
	if (REVIEW_EXEMPT_WRITES.has(name.toLowerCase())) return true
	const resolvedName = registry.get(name) ? name : name.toLowerCase()
	const tool = registry.get(resolvedName)
	if (tool?.category === 'network') return false
	const source = tool ? registry.sourceOf(resolvedName) : undefined
	return isTrustedReadOnly(tool, input, source)
}

export type ReviewExemption = (name: string, input: unknown) => boolean

/**
 * Review explicit requests, escalated calls, and calls that are destructive
 * or not exempt.
 *
 * An escalated call (`ToolCallSummary.escalation`) is reviewed even when its
 * tool only reads: a read of a file outside the working directory is exactly
 * the read the boundary was about, and "the tool is read-only" answers a
 * different question.
 */
export function batchNeedsReview(
	toolCalls: readonly ToolCallSummary[],
	exempt: ReviewExemption,
): boolean {
	return toolCalls.some(
		(tc) =>
			tc.authorization?.explicitReview ||
			tc.escalation !== undefined ||
			tc.isDestructive ||
			tc.requiresApproval === true ||
			!exempt(tc.name, tc.input),
	)
}

/**
 * Whether every call in a batch only reads, so that what brought it to review
 * can only be a path outside the roots: no explicit review from a rule,
 * nothing destructive, no sandbox escape, and a tool exempt from review.
 */
function onlyReadsOutsideRoots(
	toolCalls: readonly ToolCallSummary[],
	exempt: ReviewExemption,
): boolean {
	return toolCalls.every(
		(tc) =>
			!tc.authorization?.explicitReview &&
			!tc.isDestructive &&
			tc.escalation?.sandboxEscape !== true &&
			exempt(tc.name, tc.input),
	)
}

/**
 * What the model is told when a batch asks to leave the sandbox and nobody
 * can be asked.
 *
 * The whole batch is refused rather than the escape alone: the policy
 * answers for the batch as a unit, and approving its other calls while the
 * one that needed a person is dropped would run a plan with a hole in it.
 */
export const SANDBOX_ESCAPE_UNATTENDED_REFUSAL =
	'Refused: this call asks to run outside the sandbox, which needs a person to confirm it each time, and nobody can be asked in this session. This call did not run; the other calls in the batch are not affected. Run the command inside the sandbox instead.'

/**
 * What the model is told when a batch reaches a path outside the turn's roots
 * and nobody can be asked.
 *
 * Refused rather than approved by `auto`: the path is outside what the turn
 * was given, and an approval of it is a person's, per call. A host with
 * nobody to ask widens the roots up front instead (`additionalDirectories`,
 * the CLI's `--add-dir`), where an operator wrote the directory down.
 */
export const OUTSIDE_ROOTS_UNATTENDED_REFUSAL =
	"Refused: this call reaches a path outside the working directory and the directories added to this session, which needs a person to approve it each time, and nobody can be asked in this session. This call did not run; the other calls in the batch are not affected. Use a path inside the working directory, or tell the user which directory you need so they can start the session with it added (the CLI's --add-dir)."

/**
 * What the model is told when a batch carries a call the tool itself
 * declared always needs a person's approval and nobody can be asked.
 *
 * Refuses the whole batch, the same way a sandbox escape does: the
 * declaration is the tool author's, not the operator's, so no rule, mode or
 * remembered grant can stand in for the person it names.
 */
export const REQUIRES_APPROVAL_UNATTENDED_REFUSAL =
	"Refused: this call is one the tool itself declared always needs a person's approval, and nobody can be asked in this session. This call did not run; the other calls in the batch are not affected. This cannot be granted by a rule, an automation mode, a remembered approval or a skill; run it in a session where a person can be asked."

/**
 * What the model is told when a batch runs a command whose own program name
 * is decided at runtime and nobody can be asked.
 *
 * Refused rather than approved by `auto`: no rule, allow, grant or
 * unattended setting can vouch for a program nobody can read the name of
 * before it runs — unlike a sandbox escape, there is no equivalent
 * "unattended allow" for this.
 */
export const UNKNOWN_PROGRAM_UNATTENDED_REFUSAL =
	'Refused: this call runs a command whose own program name is decided at runtime (a substitution or a variable stands for it), which needs a person to approve it each time, and nobody can be asked in this session. This call did not run; the other calls in the batch are not affected. Write the program name literally; compute what needs computing in the arguments instead.'

/**
 * What the model is told when a batch writes a protected path (a git hook, a
 * shell rc file, editor or tool configuration, the project's `.namzu`
 * directory) and nobody can be asked.
 *
 * Refused in every mode, `auto` included: a write there runs later, outside
 * the turn, with the operator's rights, so an answer given before the call
 * existed (a mode, a rule, "approve all") is not an answer about it.
 */
export const PROTECTED_PATH_UNATTENDED_REFUSAL =
	"Refused: this call writes a protected path (a git hook or config, a shell startup file, editor or tool configuration, or the project's .namzu directory) or creates or deletes a top-level entry directly in the home folder or the filesystem root, which needs a person to approve it each time, and nobody can be asked in this session. This call did not run; the other calls in the batch are not affected. Work inside a project folder instead (create it first, or use an existing one), or tell the user what change you need so they can make it."

/**
 * What the model is told when a batch removes something catastrophic (the
 * root, the home directory, the working directory or a parent of it, a glob
 * across directories, a target a variable may empty) and nobody can be asked.
 */
export const DANGEROUS_REMOVAL_UNATTENDED_REFUSAL =
	'Refused: this call removes something this check treats as catastrophic (the file system root, a top-level or home directory, the working directory or a parent of it, a glob across directories, or a target a variable or substitution may leave empty), which needs a person to approve it each time, and nobody can be asked in this session. This call did not run; the other calls in the batch are not affected. Name the exact directory to remove with a literal path.'

/**
 * What the model is told when a batch carries a call a rule or a hook asked a
 * person to approve and nobody can be asked.
 */
export const ASK_RULE_UNATTENDED_REFUSAL =
	'Refused: this call is one a rule or a hook says a person must approve, and nobody can be asked in this session. This call did not run; the other calls in the batch are not affected. Run it in a session where a person can be asked, or have the operator change the rule.'

/**
 * What the model is told when the checks that decide whether a call reaches
 * past its boundary did not finish and nobody can be asked.
 */
export const UNFINISHED_CHECK_UNATTENDED_REFUSAL =
	'Refused: the safety checks on this call did not finish, so it cannot be shown to be safe, and a person has to approve it and nobody can be asked in this session. This call did not run; the other calls in the batch are not affected. Try a simpler form of the call.'

/** What the model is told when the conversation is too long for the classifier to read. */
export const CLASSIFIER_TRANSCRIPT_TOO_LONG_FEEDBACK =
	'Blocked by auto mode: the conversation has become too long for the safety check to read, so this action was not run. The conversation is being shortened; try the action again.'

/**
 * Tools the classifier is never asked about: they read, plan or keep the
 * agent's own notes, and cannot change anything outside the session.
 */
export const CLASSIFIER_SAFE_TOOLS: ReadonlySet<string> = new Set([
	'read',
	'grep',
	'glob',
	'ls',
	'lsp',
	'code_analysis',
	'search_tools',
	'view_image',
	'task_create',
	'task_update',
	'task_list',
	'agent_task_list',
	'get_goal',
	'update_goal',
	'exit_plan_mode',
])

/**
 * Programs an allow rule must not stand in for the classifier on: each runs
 * whatever it is handed, so a rule that let `python` through would approve any
 * script without the classifier reading it. Matched on the program's base name
 * with any `.exe` removed, so `/usr/bin/python3` and `Python3.11` count.
 */
const CLASSIFIER_LAUNCHERS: ReadonlySet<string> = new Set([
	'node',
	'nodejs',
	'deno',
	'tsx',
	'ts-node',
	'ruby',
	'perl',
	'php',
	'lua',
	'rscript',
	'julia',
	'osascript',
	'npx',
	'bunx',
	'uvx',
	'pipx',
	'bash',
	'sh',
	'dash',
	'ash',
	'ksh',
	'zsh',
	'fish',
	'csh',
	'tcsh',
	'pwsh',
	'powershell',
	'cmd',
	'busybox',
	'ssh',
	'eval',
	'exec',
	'env',
	'xargs',
	'sudo',
	'doas',
	'make',
	'gmake',
	'awk',
	'gawk',
	'mawk',
	'nawk',
])

/** Interpreters named by a pattern rather than a list: `python`, `python3`, `python3.11`. */
const CLASSIFIER_LAUNCHER_PATTERNS: readonly RegExp[] = [/^python[0-9.]*$/, /^pypy[0-9.]*$/]

/**
 * Package managers and what they run. `npm` starts a script only through
 * these verbs; the others treat any verb that is not one of their own commands
 * as a script name (`pnpm build`, `yarn test`, `bun app.ts`).
 */
const NPM_SCRIPT_VERBS: ReadonlySet<string> = new Set([
	'run',
	'run-script',
	'rum',
	'urn',
	'test',
	't',
	'tst',
	'start',
	'stop',
	'restart',
	'exec',
	'x',
	'init',
	'create',
	'innit',
	'explore',
])
const SCRIPT_RUNNERS_WITH_OWN_VERBS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
	[
		'pnpm',
		new Set(['install', 'i', 'add', 'remove', 'rm', 'uninstall', 'un', 'update', 'up', 'upgrade']),
	],
	['yarn', new Set(['install', 'add', 'remove', 'upgrade', 'up', 'info', 'why', 'list', 'config'])],
	[
		'bun',
		new Set(['install', 'i', 'add', 'a', 'remove', 'rm', 'update', 'pm', 'outdated', 'info']),
	],
])
/** Package-manager and tool flags whose value is the next word, so the verb is not that word. */
const FLAGS_WITH_A_VALUE: ReadonlySet<string> = new Set([
	'-C',
	'--dir',
	'--cwd',
	'--prefix',
	'--filter',
	'-F',
	'-w',
	'--workspace',
	'--registry',
	'--userconfig',
	'--cache',
	'--loglevel',
	'--config',
	'--cd',
])

/** The first word of `args` that is not an option or an option's value. */
function verbOf(args: readonly ShellWord[]): string | undefined {
	for (let i = 0; i < args.length; i += 1) {
		const value = (args[i] as ShellWord).value
		if (value === '--') return args[i + 1]?.value
		if (!value.startsWith('-')) return value
		if (!value.includes('=') && FLAGS_WITH_A_VALUE.has(value)) i += 1
	}
	return undefined
}

/** Whether a program in a line runs code it is handed, so that an allow rule cannot stand in for a reviewer. */
function launchesCode(invocation: ShellInvocation): boolean {
	const program = (invocation.program.split(/[\\/]/).pop() ?? invocation.program)
		.toLowerCase()
		.replace(/\.exe$/, '')
	if (CLASSIFIER_LAUNCHERS.has(program)) return true
	if (CLASSIFIER_LAUNCHER_PATTERNS.some((pattern) => pattern.test(program))) return true
	const verb = verbOf(invocation.args)
	switch (program) {
		case 'npm':
			return verb !== undefined && NPM_SCRIPT_VERBS.has(verb)
		case 'pnpm':
		case 'yarn':
		case 'bun': {
			// A bare `yarn` runs the install; anything else that is not the manager's
			// own command is a script, or for bun a file.
			if (verb === undefined) return false
			return !(SCRIPT_RUNNERS_WITH_OWN_VERBS.get(program) as ReadonlySet<string>).has(verb)
		}
		case 'uv':
			return verb === 'run' || verb === 'tool' || verb === 'x'
		case 'poetry':
		case 'pipenv':
		case 'cargo':
		case 'go':
			return verb === 'run'
		case 'git':
			// `-c key=value` can name a program git then runs (core.pager, core.sshCommand).
			return invocation.args.some((arg) => /^(?:-c|--config-env)/.test(arg.value))
		case 'find':
			return invocation.args.some((arg) =>
				/^-(?:exec|execdir|ok|okdir|fprint|fprintf|fls)/.test(arg.value),
			)
		default:
			return false
	}
}

/** Tools that start other agents; an allow rule for one is not consulted under `classify`. */
const CLASSIFIER_DELEGATION_TOOLS: ReadonlySet<string> = new Set([
	'agent',
	'create_task',
	'continue_task',
])

/**
 * Whether an allow rule is one `classify` should not defer to for this call: the
 * rule covers a whole shell tool, the line starts an interpreter or a launcher
 * that runs whatever it is given, or the tool starts other agents. Judged on the
 * call as well as the rule because a rule that names a program ("python") is a
 * rule about a program that can run anything. A nested call is judged the same
 * way, so a skill's command is held to what a direct one is.
 */
export function allowedCallTooWide(call: {
	readonly name: string
	readonly tool: Pick<ToolDefinition, 'commandArgument' | 'commandDialect'> | undefined
	readonly input: unknown
	readonly allowScope?: 'tool' | 'pattern' | undefined
	/** The rule that allowed it, when the caller has the gate's verdict and not the scope. */
	readonly allowRule?: AuthorizationRule | null
}): boolean {
	if (CLASSIFIER_DELEGATION_TOOLS.has(call.name.toLowerCase())) return true
	const argument = call.tool?.commandArgument
	if (call.tool === undefined || argument === undefined) return false
	if ((call.allowScope ?? allowRuleScope(call.allowRule ?? null)) === 'tool') return true
	const line = (call.input as Record<string, unknown> | null)?.[argument]
	if (typeof line !== 'string') return true
	const reading = readShellLine(line, call.tool.commandDialect?.({ sandboxed: false }) ?? 'sh')
	return !reading.complete || reading.invocations.some(launchesCode)
}

/** The shell commands `accept-edits` also approves, when every path they name is inside the roots. */
export const ACCEPT_EDITS_SHELL_COMMANDS: ReadonlySet<string> = new Set([
	'mkdir',
	'touch',
	'rm',
	'rmdir',
	'mv',
	'cp',
	'sed',
])

/**
 * What the model is told when a batch would show it the operator's screen for
 * the first time in a session and nobody can be asked.
 */
export const SCREEN_CONSENT_UNATTENDED_REFUSAL =
	"Refused: this call would send what is on the user's screen to the model provider, which a person agrees to once per session, and nobody can be asked in this session. Nothing in this batch ran. Do not try again in this run, and do not reach the screen another way. Tell the user computer use needs their consent in an interactive session, or a rule that allows this call by name."

/** What the model is told when the operator declines to share the screen. */
export const SCREEN_CONSENT_DECLINED_FEEDBACK =
	'The user declined to share their screen in this session. Nothing in this batch ran. Do not take screenshots or read windows again; ask the user how they want to proceed.'

/**
 * The sessions whose operator agreed to let the model see the screen.
 *
 * A host keeps one for as long as its sessions live and hands the same box to
 * every policy it builds, so a mode switch keeps the answer and a new session
 * (a different id) is asked again. The policy only adds to it.
 */
export interface ScreenConsentRecord {
	readonly sessions: Set<string>
}

/** The directory to name for a path the guard stopped: the path itself unless it looks like a file. */
function directoryToAllow(path: string): string {
	const last = path.split(/[\\/]/).pop() ?? ''
	return last.includes('.') ? dirname(path) : path
}

/** The outside-the-roots refusal, naming the directory and the way to allow it. */
export function outsideRootsRefusal(toolCalls: readonly ToolCallSummary[]): string {
	const paths = [...new Set(toolCalls.flatMap((tc) => tc.escalation?.outsidePaths ?? []))]
	if (paths.length === 0) return OUTSIDE_ROOTS_UNATTENDED_REFUSAL
	const blocked = `${OUTSIDE_ROOTS_UNATTENDED_REFUSAL} Blocked: ${paths.slice(0, 3).join(', ')}.`
	const directories = [...new Set(paths.map(directoryToAllow))]
	// A directory that is the file system root or the home directory is too wide to
	// suggest adding; a path directly under the root is more often a mistyped name.
	const wide = new Set([parse(directories[0] ?? '/').root, homedir()])
	const addable = directories.filter((d) => !wide.has(d)).slice(0, 3)
	if (addable.length === 0) {
		return `${blocked} It sits directly under a directory too wide to add; if the name is a typo, use a path inside the working directory or the system temp directory.`
	}
	return `${blocked} To allow it, the user starts the session with ${addable.map((d) => `--add-dir ${d}`).join(' ')}.`
}

/** The catastrophic-removal refusal with the one-line reason the check found. */
export function dangerousRemovalRefusal(toolCalls: readonly ToolCallSummary[]): string {
	const why = toolCalls.find((tc) => tc.escalation?.dangerousRemoval !== undefined)?.escalation
		?.dangerousRemoval
	return why === undefined
		? DANGEROUS_REMOVAL_UNATTENDED_REFUSAL
		: `${DANGEROUS_REMOVAL_UNATTENDED_REFUSAL} Why: ${why}.`
}

/**
 * Whether the call writes a protected path, removes something catastrophic, or
 * could not be checked.
 */
function reachesAFloor(tc: ToolCallSummary): boolean {
	return (
		(tc.escalation?.protectedPaths?.length ?? 0) > 0 ||
		tc.escalation?.dangerousRemoval !== undefined ||
		tc.escalation?.unfinishedCheck !== undefined
	)
}

/** The refusal for a batch that reaches a floor and cannot be asked about it. */
function floorRefusal(toolCalls: readonly ToolCallSummary[]): string {
	if (toolCalls.some((tc) => (tc.escalation?.protectedPaths?.length ?? 0) > 0)) {
		return PROTECTED_PATH_UNATTENDED_REFUSAL
	}
	return toolCalls.some((tc) => tc.escalation?.dangerousRemoval !== undefined)
		? dangerousRemovalRefusal(toolCalls)
		: UNFINISHED_CHECK_UNATTENDED_REFUSAL
}

/**
 * Whether a mode needs a batch a rule already allowed to come to the policy.
 *
 * `plan` must refuse a change a rule would have let through, and `classify`
 * must look at a call whose allow rule is too wide to vouch for it. A host
 * answers its `reviewAllowedCalls` with this for the mode it is in.
 */
export function modeReviewsAllowedCalls(mode: ReviewMode): boolean {
	return mode === 'plan' || mode === 'classify'
}

/** Whether the mode keeps only the questions a person must answer, and leaves the rest to itself. */
function isPermissive(mode: ReviewMode): boolean {
	return mode === 'bypass' || mode === 'classify'
}

/**
 * Whether the call is one of the few no mode may settle in advance: a rule or
 * hook asked for a person, a sandbox escape, a protected write, a catastrophic
 * removal, a check that did not finish, or a tool that always needs approval. The dangerous
 * pattern floor and `deny` rules are not here: the gate refuses those first.
 */
function isBypassImmune(tc: ToolCallSummary): boolean {
	return (
		tc.authorization?.askRule === true ||
		tc.escalation?.sandboxEscape === true ||
		(tc.escalation?.protectedPaths?.length ?? 0) > 0 ||
		tc.escalation?.dangerousRemoval !== undefined ||
		tc.escalation?.unfinishedCheck !== undefined ||
		tc.requiresApproval === true
	)
}

/** The slice of a reviewed call {@link mustAskPerson} reads; a `ToolCallSummary` fits it. */
export interface MustAskCall {
	readonly escalation?: unknown
	readonly requiresApproval?: boolean
	readonly authorization?: {
		readonly explicitReview?: boolean
		readonly askRule?: boolean
		readonly installs?: boolean
	}
	readonly hookPermission?: { readonly decision?: string }
}

/**
 * Whether a standing "yes" (a remembered `approve-all`, or a host's own
 * "allow for this conversation") must not cover this call: it exists to put a
 * question to a person.
 *
 * It crosses the turn's boundary in any way (a sandbox escape, a path outside
 * the roots, a protected path, a catastrophic removal, a program nobody can
 * name, a check that did not finish), its tool needs a yes on every call, or a
 * rule or a hook asked for a person. `escalation` is tested as a whole rather
 * than field by field, so a kind of escalation added later is asked about
 * before anyone remembers to list it. A call that reaches the first look at
 * the screen is asked about too; that is a property of the request
 * (`ToolReviewRequest.screenConsent`), so a host adds it where it builds the
 * ask.
 */
export function mustAskPerson(call: MustAskCall): boolean {
	return (
		call.escalation !== undefined ||
		call.requiresApproval === true ||
		call.authorization?.explicitReview === true ||
		call.authorization?.askRule === true ||
		call.authorization?.installs === true ||
		call.hookPermission?.decision === 'ask'
	)
}

/** The refusal for the first immune thing in a batch nobody can be asked about, or undefined. */
function immuneRefusal(
	toolCalls: readonly ToolCallSummary[],
	escapeConfirmed: boolean,
): string | undefined {
	if (!escapeConfirmed && toolCalls.some((tc) => tc.escalation?.sandboxEscape === true)) {
		return SANDBOX_ESCAPE_UNATTENDED_REFUSAL
	}
	if (toolCalls.some((tc) => (tc.escalation?.protectedPaths?.length ?? 0) > 0)) {
		return PROTECTED_PATH_UNATTENDED_REFUSAL
	}
	if (toolCalls.some((tc) => tc.escalation?.dangerousRemoval !== undefined)) {
		return dangerousRemovalRefusal(toolCalls)
	}
	if (toolCalls.some((tc) => tc.escalation?.unfinishedCheck !== undefined)) {
		return UNFINISHED_CHECK_UNATTENDED_REFUSAL
	}
	if (toolCalls.some((tc) => tc.requiresApproval === true)) {
		return REQUIRES_APPROVAL_UNATTENDED_REFUSAL
	}
	if (toolCalls.some((tc) => tc.authorization?.askRule === true)) return ASK_RULE_UNATTENDED_REFUSAL
	return undefined
}

/** One sed command a script may hold: a substitution with plain flags, or a delete, print or line number. */
const SAFE_SED_COMMAND =
	/^\s*(?:\d+(?:,\d+)?|\$|\/[^/]*\/)?\s*(?:s(.)(?:(?!\1)[^\\]|\\.)*\1(?:(?!\1)[^\\]|\\.)*\1[gpiI0-9]*|[dpP=])\s*$/

/**
 * What an in-place `sed` edit may be: one `s/old/new/` script, the `/`
 * delimiter, plain flags. It leaves out everything that can reach past the
 * file it was asked to edit: a backup suffix written onto the `-i` (a place
 * for a second file), a second script, `-n`, `-s`, `-z`, a script read from a
 * file, an `e` or `w` flag, an escape, a character class, a `;`, and `..`.
 */
const SED_IN_PLACE_SCRIPT = /^s\/[^/\\\n]*\/[^/\\\n]*\/[gpimIM]*[1-9]?[gpimIM]*$/

/** Whether an argument is one `sed` takes as in-place: `-i`, `-ni`, `-i.bak`, `--in-place[=SUFFIX]`. */
function isSedInPlaceFlag(text: string): boolean {
	if (text.startsWith('--')) return text === '--in-place' || text.startsWith('--in-place=')
	return /^-[A-Za-z]*i/.test(text)
}

/**
 * The in-place form: `sed -i [-E|-r|--posix] 's/old/new/[flags]' file...`,
 * written exactly so, on at least one file. Anything else (including every
 * spelling that attaches a suffix to `-i`) is not a form this vouches for.
 */
function sedInPlaceEdits(
	args: readonly { readonly value: string; readonly expands: boolean }[],
): boolean {
	let script: string | undefined
	let files = 0
	let inPlace = false
	for (const arg of args) {
		if (arg.expands) return false
		const text = arg.value
		if (text === '--') return false
		if (text.startsWith('-') && text !== '-') {
			if (text === '-i' || text === '--in-place' || /^-[Er]+i$/.test(text)) inPlace = true
			else if (!['-E', '-r', '--regexp-extended', '--posix'].includes(text)) return false
			continue
		}
		if (script === undefined) script = text
		else files += 1
	}
	if (!inPlace || script === undefined || files === 0) return false
	if (!SED_IN_PLACE_SCRIPT.test(script)) return false
	return !/[;[{}#]|\.\.|[^\x20-\x7e]/.test(script)
}

/**
 * Whether a `sed` invocation can only edit text: an in-place edit in the one
 * form above, or a read whose script is made of substitutions and simple line
 * commands. A script with the `e`, `w` or `r` commands or flags can run a
 * program or reach another file, and a script from a file cannot be read here,
 * so those are not edits this vouches for.
 */
function sedOnlyEdits(
	args: readonly { readonly value: string; readonly expands: boolean }[],
): boolean {
	if (args.some((arg) => isSedInPlaceFlag(arg.value))) return sedInPlaceEdits(args)
	const scripts: string[] = []
	let positional = 0
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as { value: string; expands: boolean }
		if (arg.expands) return false
		const text = arg.value
		if (text === '-e') {
			const next = args[i + 1]
			if (next === undefined || next.expands) return false
			scripts.push(next.value)
			i += 1
			continue
		}
		if (text.startsWith('--expression=')) {
			scripts.push(text.slice('--expression='.length))
			continue
		}
		if (text === '-f' || text.startsWith('--file') || text === '--follow-symlinks') return false
		if (text.startsWith('-')) {
			if (!/^-(?:[nErsz]+|-quiet|-silent|-regexp-extended|-separate|-null-data)$/.test(text)) {
				return false
			}
			continue
		}
		positional += 1
		if (positional === 1 && scripts.length === 0) scripts.push(text)
	}
	if (scripts.length === 0) return false
	return scripts.every((script) =>
		script
			.split(/;|\n/)
			.filter((part) => part.trim() !== '')
			.every((part) => SAFE_SED_COMMAND.test(part)),
	)
}

/** The batch a person is asked about. */
export interface ToolReviewRequest {
	/** Originating session, preserved by createReviewHandler for host attribution. */
	readonly sessionId?: SessionId
	/** Originating turn, preserved by createReviewHandler for host attribution. */
	readonly turnId?: TurnId
	readonly toolCalls: readonly ToolCallSummary[]
	/**
	 * This batch would send the screen to the model provider for the first
	 * time in the session (see {@link ReviewPolicyOptions.screenConsent}).
	 * The question is whether the model may see the screen for the rest of
	 * the session; a yes also approves this batch, and later screen captures
	 * in the session run without asking.
	 */
	readonly screenConsent?: true
	/**
	 * Set when the request is the per-call review's question about one call (or
	 * the few asked together), not the whole batch. See `PerCallReviewConfig`.
	 */
	readonly perCall?: true
	/**
	 * Aborts when the question stops being open: the turn was cancelled, a
	 * rule or the mode now covers the call, an earlier refusal ended the
	 * turn, or the person wrote a message instead of answering. A host that
	 * shows the question closes it then; its answer is ignored. Present with
	 * `perCall`, and on any request when the host gave the turn a live message
	 * box (`ResumeContext.waitForOperator`).
	 */
	readonly signal?: AbortSignal
}

export type ToolReviewAnswer =
	| { readonly kind: 'approve' }
	/** Approve, and stop asking for the rest of the turn. */
	| { readonly kind: 'approve-all' }
	| {
			readonly kind: 'reject'
			readonly feedback?: string
			/**
			 * Set by a host when a person said No, so the refusal is recorded as
			 * theirs. `feedback` is what the model is told and a host may fill it
			 * for its own reasons (a closed screen, an interrupted turn), so it
			 * cannot carry this. `note` is the person's own words.
			 */
			readonly declined?: ToolCallDeclined
			/**
			 * The refusal also ends the turn: see `endTurn` on the `reject_tools`
			 * decision. A plain No sets it; a No that carries the person's reason
			 * leaves it out so the model reads the reason and carries on.
			 */
			readonly endTurn?: true
	  }

/** How a host asks a person. The one thing the kernel cannot supply. */
export type ToolReviewPrompt = (request: ToolReviewRequest) => Promise<ToolReviewAnswer>

export interface ReviewPolicyOptions {
	/** Default `prompt` when a `prompt` is supplied, `auto` otherwise. */
	readonly mode?: ReviewMode
	readonly prompt?: ToolReviewPrompt
	/** Which calls skip review; default `isReviewExempt` over `registry`, or nothing without one. */
	readonly exempt?: ReviewExemption
	readonly registry?: Pick<ToolManager, 'get' | 'sourceOf'>
	/**
	 * Where "approve all" is remembered. A host that shows the state (a
	 * badge saying the session is unattended) passes its own box so both
	 * read the same fact; omitted, the policy keeps one privately.
	 */
	readonly remembered?: { all: boolean }
	/**
	 * What happens to a sandbox escape when there is no `prompt`.
	 *
	 * `'refuse'` (the default) refuses the batch: an escape is consented to by
	 * a person, per call, and a turn with nobody to ask has no one to consent.
	 * `'allow'` confirms it without asking, for an unattended host whose
	 * operator decided in configuration that its commands may leave the
	 * sandbox. With a `prompt` this is not consulted: the person is asked,
	 * in every mode that does not refuse the call outright.
	 */
	readonly unattendedSandboxEscape?: 'refuse' | 'allow'
	/**
	 * Whether a skill's `allowed-tools` pre-approval stands in for a person.
	 *
	 * `'honour'` (the default) approves a batch without asking when every call
	 * that would be asked about carries `ToolCallSummary.skillGrant`. `'ignore'`
	 * asks as though no skill had been loaded — the behaviour before
	 * `allowed-tools` was read as a pre-approval, for a host that does not want
	 * repository content to reduce its prompts. `plan` and `strict` refuse
	 * either way.
	 */
	readonly skillGrants?: 'honour' | 'ignore'
	/**
	 * Ask once per session before the model first sees the screen.
	 *
	 * With a record, a batch holding a call that captures the screen
	 * ({@link capturesScreen}) in a session not yet in `sessions` is put to
	 * a person first, as a {@link ToolReviewRequest.screenConsent} request,
	 * even when every call in it only reads: in `prompt`, `accept-edits` and
	 * `plan`. A yes adds the session; a no refuses the batch. `strict`
	 * refuses such a call unless a rule allowed it, `auto` never asks, and a
	 * policy without a `prompt` refuses. A call a rule allowed is never
	 * asked about. Omitted, the screen is treated like any other read.
	 */
	readonly screenConsent?: ScreenConsentRecord
	/**
	 * Which calls capture the screen. Default: the tool's own
	 * `capturesScreen` declaration, read from `registry`; nothing without one.
	 */
	readonly capturesScreen?: (name: string, input: unknown) => boolean
	/**
	 * The one write `plan` mode lets through: a host that gives plan mode a plan
	 * file says here which call touches it. The predicate covers reads of the
	 * session's own plan file too, since that path is not one anyone needs to
	 * be asked about. In `plan`, a call this accepts is not
	 * a change — it is neither refused nor asked about — unless a rule asked to
	 * review it, in which case it is put to the person like a read outside the
	 * roots. Every other write stays refused. Omitted (the default), `plan`
	 * refuses every change, as it always has; the option does nothing in any
	 * other mode.
	 */
	readonly planModeWrite?: (call: ToolCallSummary) => boolean
	/**
	 * The classifier `classify` mode asks. Required for that mode (building a
	 * `classify` policy without one throws) and ignored in every other.
	 */
	readonly classifier?: AutoReviewClassifier
	/** Tool names added to {@link CLASSIFIER_SAFE_TOOLS} for `classify`: never sent to the classifier. */
	readonly safeTools?: readonly string[]
	/**
	 * The roots the turn works in, the working directory first and then the
	 * added directories (or a function that reads them now). `accept-edits`,
	 * and `classify` through it, approve `mkdir`, `touch`, `rm`, `rmdir`, `mv`,
	 * `cp` and `sed` only when every path the shell line names is inside them,
	 * and only when the host says what they are: without this those commands
	 * are asked about as before.
	 */
	readonly roots?: readonly string[] | (() => readonly string[])
	/**
	 * Called when the classifier has blocked enough calls (see
	 * `AutoReviewLimits`) that the host should stop relying on it. The policy
	 * then asks the person about the call that tripped the limit, or ends the
	 * turn when there is nobody to ask. It does not change the mode: the host,
	 * which owns the mode and how it is shown, does that here.
	 */
	readonly onClassifierLimit?: (event: {
		readonly limit: 'consecutive' | 'total'
		readonly reason: string
	}) => void
	/**
	 * Called when the conversation was too long for the classifier to read, so
	 * a host can start a compaction. The call is blocked once with a note telling
	 * the model to try again.
	 */
	readonly onClassifierTranscriptTooLong?: () => void
	/**
	 * Called when the classifier has given no verdict several times in a row
	 * (`AutoReviewLimits.noVerdict`): it could not be reached, or its answers
	 * could not be read. With nobody to ask, the policy refuses the batch and
	 * ends the turn rather than hold back call after call; with a person to ask,
	 * the person is asked instead and this is not called. This
	 * is where a host says so in its own words. `reason` is the last block's.
	 */
	readonly onClassifierUnavailable?: (event: { readonly reason: string }) => void
	/**
	 * Called when the classifier could not complete a check (or gave an answer
	 * that was not a verdict) and a person was asked about the call instead.
	 * Only with a `prompt`; without one the call is refused and
	 * {@link onClassifierUnavailable} is how a run of them is reported.
	 * `reason` names the class of failure.
	 */
	readonly onClassifierFellBack?: (event: { readonly reason: string }) => void
}

/**
 * Whether a skill's `allowed-tools` grant may stand in for a person on this
 * call: the kernel marked it, and nothing that outranks a skill is present.
 * The second half repeats what the kernel checked before marking, so a mark
 * on a persisted or host-built summary cannot carry more than it should.
 */
function isSkillGranted(tc: ToolCallSummary): boolean {
	return (
		tc.skillGrant !== undefined &&
		!tc.authorization?.explicitReview &&
		// Repository content never installs software on its own say-so.
		tc.authorization?.installs !== true &&
		tc.authorization?.decision !== 'deny' &&
		!tc.isDestructive &&
		tc.escalation === undefined &&
		tc.requiresApproval !== true
	)
}

/**
 * Whether a `pre_tool_use` hook's `allow` may stand in for a person on this
 * call. The same bar as a skill's grant, repeated here so that a mark on a
 * persisted or host-built summary cannot carry more than the kernel gave it.
 */
function isHookGranted(tc: ToolCallSummary): boolean {
	return (
		tc.hookGrant !== undefined &&
		tc.hookPermission?.decision !== 'ask' &&
		!tc.authorization?.explicitReview &&
		tc.authorization?.decision !== 'deny' &&
		!tc.isDestructive &&
		tc.escalation === undefined &&
		tc.requiresApproval !== true
	)
}

/**
 * What the model is told when a message from the person closed a question that
 * was open, or about to be shown. Nobody refused the call, and the text says so:
 * the refusal path would otherwise read as the person's decision.
 */
export const CLOSED_BY_MESSAGE_FEEDBACK =
	"[Tool call not completed: a message from the user arrived while the approval request for this call was open or about to be shown, so the request was closed and the call did not run. Nobody refused it, so this is not the user's decision. The message follows; ask again if the action is still needed.]"

/**
 * Put one question to the person, and take it back if they write instead.
 *
 * The host's prompt is handed a signal that closes it (the turn's own, joined
 * with this one), so a card is taken off the screen; the answer is then the
 * message's closing text rather than a refusal by the person. With no live
 * message box (`ResumeContext.waitForOperator`) the question waits as before.
 */
async function askUntilMessage(
	prompt: ToolReviewPrompt,
	request: Omit<ToolReviewRequest, 'signal'>,
	context: ResumeContext | undefined,
): Promise<ToolReviewAnswer> {
	const wake = context?.waitForOperator
	if (!wake) {
		return prompt({
			...request,
			...(request.perCall && context?.signal ? { signal: context.signal } : {}),
		})
	}
	const closing = new AbortController()
	const turn = context?.signal
	const signal = turn ? AbortSignal.any([turn, closing.signal]) : closing.signal
	const watching = new AbortController()
	return new Promise<ToolReviewAnswer>((resolve, reject) => {
		let done = false
		const finish = (settle: () => void): void => {
			if (done) return
			done = true
			watching.abort()
			settle()
		}
		turn?.addEventListener('abort', () => watching.abort(), { once: true })
		Promise.resolve(wake(watching.signal)).then(
			() =>
				finish(() => {
					// Settled first, so the prompt's own rejection on the close below is ignored.
					resolve({ kind: 'reject', feedback: CLOSED_BY_MESSAGE_FEEDBACK })
					closing.abort(new Error('A message from the user closed the approval request.'))
				}),
			// An aborted or closed wait is the turn ending, which is not a message.
			() => {},
		)
		// One turn of the microtask queue later, so a message that was already waiting has
		// settled the question before the person is shown it, not after.
		queueMicrotask(() => {
			if (done) return
			Promise.resolve(prompt({ ...request, signal })).then(
				(answer) => finish(() => resolve(answer)),
				(error: unknown) => finish(() => reject(error)),
			)
		})
	})
}

/** The handler behind `createReviewPolicy`, for a host that wants only the function. */
export function createReviewHandler(options: ReviewPolicyOptions = {}): ResumeHandler {
	const { prompt, registry } = options
	const mode: ReviewMode = options.mode ?? (prompt ? 'prompt' : 'auto')
	if (mode === 'classify' && options.classifier === undefined) {
		throw new TypeError(
			'The classify review mode needs a classifier (ReviewPolicyOptions.classifier).',
		)
	}
	const safeTools = new Set([...CLASSIFIER_SAFE_TOOLS, ...(options.safeTools ?? [])])
	/** Set once the classifier has said the conversation is too long, until it judges something. */
	let transcriptTooLong = false
	const toolOf = (name: string) => registry?.get(name) ?? registry?.get(name.toLowerCase())
	/**
	 * The working tree's status for a shell call that runs a destructive git
	 * command, read now; undefined for any other call, or when it cannot be read.
	 */
	const gitStatusOf = async (
		tc: ToolCallSummary,
		context: ResumeContext | undefined,
	): Promise<string | undefined> => {
		if (context?.gitStatus === undefined) return undefined
		const tool = toolOf(tc.name)
		const argument = tool?.commandArgument
		if (tool === undefined || argument === undefined) return undefined
		const line = (tc.input as Record<string, unknown> | null)?.[argument]
		if (typeof line !== 'string') return undefined
		try {
			return await context.gitStatus(line, tool.commandDialect?.({ sandboxed: false }) ?? 'sh')
		} catch {
			// The status is an addition to the review; without it the review is as before.
			return undefined
		}
	}
	/** The script files a shell call launches that the agent wrote, read now; none for any other call. */
	const launchedScriptsOf = async (
		tc: ToolCallSummary,
		context: ResumeContext | undefined,
	): Promise<readonly LaunchedScript[]> => {
		if (context?.launchedScripts === undefined) return []
		const tool = toolOf(tc.name)
		const argument = tool?.commandArgument
		if (tool === undefined || argument === undefined) return []
		const line = (tc.input as Record<string, unknown> | null)?.[argument]
		if (typeof line !== 'string') return []
		try {
			return await context.launchedScripts(
				tc.id,
				line,
				tool.commandDialect?.({ sandboxed: false }) ?? 'sh',
			)
		} catch {
			// Reading a script is an addition to the review. A failure to do it is
			// said to the reviewer rather than hidden.
			return [
				{
					path: '(unknown)',
					origin: 'unknown',
					state: 'unreadable',
					note: 'reading the script files this line launches failed, so what they run is not known',
				},
			]
		}
	}
	const rootsNow = (): readonly string[] =>
		typeof options.roots === 'function' ? options.roots() : (options.roots ?? [])
	const exempt: ReviewExemption =
		options.exempt ??
		(registry ? (name, input) => isReviewExempt(registry, name, input) : () => false)
	const remembered = options.remembered ?? { all: false }
	const capturesScreen =
		options.capturesScreen ??
		(registry
			? (name: string, input: unknown) => {
					const tool = registry.get(name) ?? registry.get(name.toLowerCase())
					return tool?.capturesScreen?.(input) === true
				}
			: () => false)
	/**
	 * Whether a shell call only makes, touches, removes, moves, copies or edits
	 * files, and every path it names is inside the roots: what `accept-edits`
	 * approves beyond `edit` and `write`. A catastrophic removal, a protected
	 * path, a path in a variable, a program nobody can name or a `sed` script
	 * that can run something is not that.
	 */
	const shellFileCommandsInRoots = (tc: ToolCallSummary, sessionId?: string): Promise<boolean> =>
		withShellSession(sessionId, () => shellFileCommandsInRootsIn(tc, sessionId))
	const shellFileCommandsInRootsIn = async (
		tc: ToolCallSummary,
		sessionId?: string,
	): Promise<boolean> => {
		const rootList = rootsNow()
		if (rootList.length === 0) return false
		if (
			tc.escalation !== undefined ||
			tc.isDestructive ||
			tc.requiresApproval === true ||
			tc.authorization?.explicitReview ||
			tc.authorization?.askRule
		) {
			return false
		}
		const tool = toolOf(tc.name)
		const argument = tool?.commandArgument
		if (tool === undefined || argument === undefined) return false
		const line = (tc.input as Record<string, unknown> | null)?.[argument]
		if (typeof line !== 'string') return false
		const dialect = tool.commandDialect?.({ sandboxed: false }) ?? 'sh'
		if (unknownProgramInLine(line, dialect) !== undefined) return false
		const reading = readShellLine(line, dialect)
		if (!reading.complete || reading.invocations.length === 0) return false
		for (const invocation of reading.invocations) {
			if (invocation.program === 'cd') continue
			if (!ACCEPT_EDITS_SHELL_COMMANDS.has(invocation.program)) return false
			if (invocation.program === 'sed' && !sedOnlyEdits(invocation.args)) return false
		}
		if (shellPathAccess(reading).uses.some((use) => use.unresolved)) return false
		const cwd =
			tool.execute === BashTool.execute && rootList[0] !== undefined
				? effectiveBashWorkingDirectory(sessionId, rootList[0])
				: undefined
		const found = await shellEscalations(line, dialect, {
			roots: rootList,
			...(cwd !== undefined ? { cwd } : {}),
			reviewOutside: true,
		})
		// A standalone review request carries no sandbox attribution. Retain the
		// original-root reading too: missing execution metadata can only ask more,
		// never approve a call the old reading would have sent to a person.
		const baseline =
			cwd !== undefined && cwd !== rootList[0]
				? await shellEscalations(line, dialect, { roots: rootList, reviewOutside: true })
				: found
		return [found, baseline].every(
			(reading) =>
				reading.outsidePaths.length === 0 &&
				reading.protectedPaths.length === 0 &&
				reading.dangerousRemoval === undefined,
		)
	}

	/** What `accept-edits` approves without asking: edits, exempt reads and file commands inside the roots. */
	const acceptEditsAllows = async (tc: ToolCallSummary, sessionId?: string): Promise<boolean> =>
		!tc.authorization?.explicitReview &&
		tc.escalation === undefined &&
		!tc.isDestructive &&
		tc.requiresApproval !== true &&
		(ACCEPT_EDITS_TOOLS.has(tc.name) ||
			exempt(tc.name, tc.input) ||
			(await shellFileCommandsInRoots(tc, sessionId)))

	/**
	 * Whether a rule's `allow` is one the classifier should not defer to: the
	 * rule covers a whole shell tool, or the line starts an interpreter or a
	 * launcher that runs whatever it is given, or the tool starts other agents.
	 * Judged on the call as well as the rule because a rule that names a
	 * program ("python") is a rule about a program that can run anything.
	 */
	const allowRuleTooWide = (tc: ToolCallSummary): boolean =>
		allowedCallTooWide({
			name: tc.name,
			tool: toolOf(tc.name),
			input: tc.input,
			allowScope: tc.authorization?.allowScope,
		})

	/** Whether `classify` decides this call without the classifier: it would not be asked, or is plainly safe. */
	const neverSent = async (tc: ToolCallSummary, sessionId?: string): Promise<boolean> => {
		if (tc.authorization?.decision === 'allow' && !allowRuleTooWide(tc)) return true
		// A name on the safe list is safe for what it does in the session; a read of
		// /etc/shadow is still a read of /etc/shadow, and a person's own ask is
		// still a person's ask. Anything that reaches past the boundary, or that a
		// rule or hook put to a person, is not "plainly safe".
		if (
			safeTools.has(tc.name.toLowerCase()) &&
			tc.escalation === undefined &&
			!tc.authorization?.explicitReview
		) {
			return true
		}
		if (
			tc.escalation === undefined &&
			!tc.isDestructive &&
			!tc.authorization?.explicitReview &&
			exempt(tc.name, tc.input)
		) {
			return true
		}
		return acceptEditsAllows(tc, sessionId)
	}

	// Decisions that refuse one call and say so. The wrapper below splits a batch on
	// this mark, never on the wording of the refusal.
	const perCallRefusals = new WeakSet<object>()
	const callRefusal = (feedback: string): HITLResumeDecision => {
		const decision: HITLResumeDecision = { action: 'reject_tools', feedback }
		perCallRefusals.add(decision)
		return decision
	}

	const decide = async (
		request: Parameters<ResumeHandler>[0],
		context?: ResumeContext,
		classified = false,
	): Promise<HITLResumeDecision> => {
		if (request.type !== 'tool_review') {
			return request.type === 'plan_approval' ? { action: 'approve_plan' } : { action: 'continue' }
		}
		// The one answer a person gives for this batch. The screen question
		// below shows the whole batch, so its yes also answers any question
		// the rest of this function would ask; nobody is asked twice.
		let answered: ToolReviewAnswer | undefined
		const ask = async (
			screenConsent?: true,
			shown?: readonly ToolCallSummary[],
		): Promise<ToolReviewAnswer> =>
			answered ??
			askUntilMessage(
				prompt as ToolReviewPrompt,
				{
					sessionId: request.sessionId,
					turnId: request.turnId,
					toolCalls: shown ?? request.toolCalls,
					...(screenConsent ? { screenConsent } : {}),
					...(request.perCall ? { perCall: true as const } : {}),
				},
				context,
			)
		// The first look at the screen in a session is the operator's to allow:
		// what is on it goes to the model provider, and a screenshot reads as
		// harmlessly as a file read to every rule below. Asked once, in the
		// modes where a person decides; a rule that allowed the call already
		// said yes, and a call a rule denied will not run.
		const consent = options.screenConsent
		const sessionKey = String(request.sessionId ?? '')
		if (
			consent &&
			// `auto` answers for a person who is there; with nobody to ask it cannot
			// answer for them, so the first look is refused in every mode.
			(mode !== 'auto' || !prompt) &&
			!consent.sessions.has(sessionKey) &&
			request.toolCalls.some(
				(tc) =>
					tc.authorization?.decision !== 'allow' &&
					tc.authorization?.decision !== 'deny' &&
					capturesScreen(tc.name, tc.input),
			)
		) {
			if (mode === 'strict') return { action: 'reject_tools', feedback: STRICT_MODE_REFUSAL }
			if (!prompt) return { action: 'reject_tools', feedback: SCREEN_CONSENT_UNATTENDED_REFUSAL }
			const answer = await ask(true)
			if (answer.kind === 'reject') {
				return {
					action: 'reject_tools',
					feedback: answer.feedback ?? SCREEN_CONSENT_DECLINED_FEEDBACK,
					...(answer.declined ? { declined: answer.declined } : {}),
					...(answer.endTurn ? { endTurn: true as const } : {}),
				}
			}
			consent.sessions.add(sessionKey)
			if (answer.kind === 'approve-all') remembered.all = true
			answered = answer
		}
		// The plan file, in `plan`: the one write that is not a change. A rule
		// that asked for review keeps the call in the batch, so it is asked.
		const isPlanFileWrite = (tc: ToolCallSummary): boolean =>
			mode === 'plan' &&
			options.planModeWrite?.(tc) === true &&
			tc.authorization?.decision !== 'deny'
		// A file written inside the session's own scratch folder, in any mode but
		// `strict`: the folder is the session's, so it is not a change anyone
		// reviews, and not "outside the roots". A rule that asked for review keeps
		// the call in the batch; a deny still refuses it.
		const isScratchpadWrite = (tc: ToolCallSummary): boolean =>
			mode !== 'strict' &&
			tc.scratchpadWrite === true &&
			tc.escalation === undefined &&
			tc.requiresApproval !== true &&
			!tc.authorization?.explicitReview &&
			tc.authorization?.decision !== 'deny'
		const reviewable = request.toolCalls.filter(
			(tc) => !(isPlanFileWrite(tc) && !tc.authorization?.explicitReview) && !isScratchpadWrite(tc),
		)
		if (!batchNeedsReview(reviewable, exempt)) {
			return { action: 'approve_tools' }
		}
		// A batch of nothing but non-destructive file edits is the case
		// `accept-edits` exists for. One shell call in the same batch and the
		// whole batch asks — the operator reviews the batch as a unit, and a
		// prompt that showed only the shell command while the edits went
		// through beside it would be approving something it did not show.
		if (
			mode === 'accept-edits' &&
			(
				await Promise.all(
					request.toolCalls.map((tc) =>
						// The mode covers a write although the flag is set; the classifier
						// still judges one, so only this branch lifts the flag.
						acceptEditsAllows(
							isFileWrite(tc.name) ? { ...tc, isDestructive: false } : tc,
							request.sessionId,
						),
					),
				)
			).every(Boolean)
		) {
			return { action: 'approve_tools' }
		}
		// Ordinary reads were approved above. Remaining calls either change
		// state or carry explicit review; plan mode does not grant that authority.
		// Except a batch of reads whose only reason to be here is a path outside
		// the roots: plan mode is for reading, a read is what it tells the model
		// to do, and the question such a path gets is the same in every mode that
		// lets reads run. It goes on to that question below; `strict` still
		// refuses it, since no rule can approve a path outside the roots.
		if (
			mode === 'plan' &&
			!onlyReadsOutsideRoots(
				reviewable.filter((tc) => !isPlanFileWrite(tc) && !isScratchpadWrite(tc)),
				exempt,
			)
		) {
			return {
				action: 'reject_tools',
				feedback: options.planModeWrite ? PLAN_MODE_REFUSAL_WITH_PLAN_FILE : PLAN_MODE_REFUSAL,
			}
		}
		if (mode === 'strict') return { action: 'reject_tools', feedback: STRICT_MODE_REFUSAL }
		if (isPermissive(mode)) {
			// A person's answer on the whole batch, as a decision. An escape is
			// confirmed by id only here, only for a person's yes.
			const askPerson = async (
				escapes: readonly string[],
				shown?: readonly ToolCallSummary[],
			): Promise<HITLResumeDecision> => {
				const answer = await ask(undefined, shown)
				if (answer.kind === 'reject') {
					return {
						action: 'reject_tools',
						feedback: answer.feedback ?? DECLINED_TOOL_CALL_FEEDBACK,
						...(answer.declined ? { declined: answer.declined } : {}),
						...(answer.endTurn ? { endTurn: true as const } : {}),
					}
				}
				if (answer.kind === 'approve-all') remembered.all = true
				return {
					action: 'approve_tools',
					...(escapes.length > 0 ? { confirmedEscalations: escapes } : {}),
				}
			}
			const live = request.toolCalls.filter((tc) => tc.authorization?.decision !== 'deny')
			const escapes = live.filter((tc) => tc.escalation?.sandboxEscape === true).map((tc) => tc.id)
			if (mode === 'classify' && !classified) {
				const classifier = options.classifier as AutoReviewClassifier
				const transcript = context?.transcript() ?? []
				// When the check cannot give a verdict and a person is asked, the
				// question is about the calls nothing else settled. A read the static
				// rules already allow runs without a prompt; it is not put to the
				// person beside the call that is, so one outage does not turn every
				// glob and grep of a batch into something to approve.
				const unsettled = async (): Promise<readonly ToolCallSummary[]> => {
					const kept: ToolCallSummary[] = []
					for (const call of request.toolCalls) {
						if (
							call.authorization?.decision === 'deny' ||
							isBypassImmune(call) ||
							!(await neverSent(call, request.sessionId))
						) {
							kept.push(call)
						}
					}
					return kept
				}
				for (const tc of live) {
					// The questions a person must answer are asked of a person, never of a model.
					if (isBypassImmune(tc) || (await neverSent(tc, request.sessionId))) continue
					const scripts = await launchedScriptsOf(tc, context)
					const gitStatus = await gitStatusOf(tc, context)
					const decision = await classifier.review({
						call: tc,
						transcript,
						...(scripts.length > 0 ? { scripts } : {}),
						...(gitStatus !== undefined ? { gitStatus } : {}),
						...(registry ? { tools: registry } : {}),
						...(context?.signal ? { signal: context.signal } : {}),
					})
					if (decision.verdict === 'allow') {
						transcriptTooLong = false
						continue
					}
					if (decision.verdict === 'too_long') {
						if (!transcriptTooLong) {
							transcriptTooLong = true
							options.onClassifierTranscriptTooLong?.()
							return { action: 'reject_tools', feedback: CLASSIFIER_TRANSCRIPT_TOO_LONG_FEEDBACK }
						}
						// Still too long after the host was told: nobody can judge it
						// automatically. A person decides, or the turn ends.
						if (!prompt) {
							return {
								action: 'abort',
								reason: 'auto mode stopped: the conversation is too long for the safety check',
							}
						}
						return askPerson(escapes, await unsettled())
					}
					transcriptTooLong = false
					// A check that could not be completed says nothing about the call,
					// so with a person to ask the person is asked, as for a call the
					// classifier was never going to judge. This is not a refusal and it
					// does not count toward ending the turn. The host hears why, so it
					// can say the check is down.
					if (decision.cause === 'unavailable' || decision.cause === 'unreadable') {
						if (prompt) {
							options.onClassifierFellBack?.({ reason: decision.reason })
							return askPerson(escapes, await unsettled())
						}
					}
					// With nobody to ask, a check that keeps giving no verdict ends the
					// turn: holding calls back one at a time against it gets nowhere, and
					// nothing is run unchecked.
					if (decision.noVerdictLimitReached === true) {
						options.onClassifierUnavailable?.({ reason: decision.reason })
						return {
							action: 'reject_tools',
							feedback: autoReviewStoppedFeedback(decision.reason),
							endTurn: true,
						}
					}
					if (decision.limitReached !== undefined) {
						options.onClassifierLimit?.({ limit: decision.limitReached, reason: decision.reason })
						if (!prompt) {
							return {
								action: 'abort',
								reason: `auto mode stopped: too many actions were blocked (${decision.reason})`,
							}
						}
						return askPerson(escapes)
					}
					return { action: 'reject_tools', feedback: classifierRefusal(decision) }
				}
			}
			if (!live.some(isBypassImmune)) return { action: 'approve_tools' }
			if (!prompt) {
				const refusal = immuneRefusal(live, options.unattendedSandboxEscape === 'allow')
				if (refusal !== undefined) return callRefusal(refusal)
				return {
					action: 'approve_tools',
					...(escapes.length > 0 ? { confirmedEscalations: escapes } : {}),
				}
			}
			return askPerson(escapes)
		}
		// A sandbox escape is asked about every time, in every mode that got
		// this far — `auto` and a remembered "approve all" included, because
		// both are answers somebody gave BEFORE this command existed. The
		// kernel refuses an escape an approval does not name by id, so the
		// ids below are the consent, and only a person (or an operator's
		// explicit unattended setting) supplies them.
		const escapes = request.toolCalls
			.filter((tc) => tc.escalation?.sandboxEscape === true)
			.map((tc) => tc.id)
		if (escapes.length > 0) {
			if (!prompt) {
				if (options.unattendedSandboxEscape !== 'allow') {
					return callRefusal(SANDBOX_ESCAPE_UNATTENDED_REFUSAL)
				}
				// This opt-in confirms only the sandbox escape. A different call in
				// the batch, or another boundary on this same call, still needs a
				// person; the early return must not approve that boundary too.
				if (request.toolCalls.some(reachesAFloor)) {
					return callRefusal(floorRefusal(request.toolCalls))
				}
				if (request.toolCalls.some((tc) => (tc.escalation?.outsidePaths?.length ?? 0) > 0)) {
					return callRefusal(outsideRootsRefusal(request.toolCalls))
				}
				if (request.toolCalls.some((tc) => tc.requiresApproval === true)) {
					return callRefusal(REQUIRES_APPROVAL_UNATTENDED_REFUSAL)
				}
				if (request.toolCalls.some((tc) => tc.escalation?.unknownProgram !== undefined)) {
					return callRefusal(UNKNOWN_PROGRAM_UNATTENDED_REFUSAL)
				}
				return { action: 'approve_tools', confirmedEscalations: escapes }
			}
			const answer = await ask()
			if (answer.kind === 'reject') {
				return {
					action: 'reject_tools',
					feedback: answer.feedback ?? DECLINED_TOOL_CALL_FEEDBACK,
					...(answer.declined ? { declined: answer.declined } : {}),
					...(answer.endTurn ? { endTurn: true as const } : {}),
				}
			}
			// "Approve all" still latches for the calls that follow; it never
			// reaches the next escape, which is asked about above regardless.
			if (answer.kind === 'approve-all') remembered.all = true
			return { action: 'approve_tools', confirmedEscalations: escapes }
		}
		// A write to a protected path, or a removal of something catastrophic,
		// is a question for a person, every time, in every mode that got this
		// far: `auto` and a remembered "approve all" were answers given before
		// the call existed. With nobody to ask it is refused, not approved.
		if (request.toolCalls.some(reachesAFloor)) {
			if (!prompt) return callRefusal(floorRefusal(request.toolCalls))
			const answer = await ask()
			if (answer.kind === 'reject') {
				return {
					action: 'reject_tools',
					feedback: answer.feedback ?? DECLINED_TOOL_CALL_FEEDBACK,
					...(answer.declined ? { declined: answer.declined } : {}),
					...(answer.endTurn ? { endTurn: true as const } : {}),
				}
			}
			// Latches for the ordinary calls that follow, never for the next floor.
			if (answer.kind === 'approve-all') remembered.all = true
			return { action: 'approve_tools' }
		}
		// A path outside the roots is a question for a person, every time,
		// like an escape: `auto` and a remembered "approve all" were answers
		// given about tools, before this path was named, and neither saw it.
		// With nobody to ask it is refused, not approved.
		if (request.toolCalls.some((tc) => (tc.escalation?.outsidePaths?.length ?? 0) > 0)) {
			if (!prompt) return callRefusal(outsideRootsRefusal(request.toolCalls))
			const answer = await ask()
			if (answer.kind === 'reject') {
				return {
					action: 'reject_tools',
					feedback: answer.feedback ?? DECLINED_TOOL_CALL_FEEDBACK,
					...(answer.declined ? { declined: answer.declined } : {}),
					...(answer.endTurn ? { endTurn: true as const } : {}),
				}
			}
			// Latches for the ordinary calls that follow, never for the next path.
			if (answer.kind === 'approve-all') remembered.all = true
			return { action: 'approve_tools' }
		}
		// A call the tool itself declared always needs a person's approval is
		// asked about every time, in every mode that got this far — `auto`
		// and a remembered "approve all" included, for the same reason an
		// escape or a path outside the roots is: the tool author's
		// declaration travels with the tool, and no rule, mode or remembered
		// grant was ever an answer to IT specifically.
		if (request.toolCalls.some((tc) => tc.requiresApproval === true)) {
			if (!prompt) return callRefusal(REQUIRES_APPROVAL_UNATTENDED_REFUSAL)
			const answer = await ask()
			if (answer.kind === 'reject') {
				return {
					action: 'reject_tools',
					feedback: answer.feedback ?? DECLINED_TOOL_CALL_FEEDBACK,
					...(answer.declined ? { declined: answer.declined } : {}),
					...(answer.endTurn ? { endTurn: true as const } : {}),
				}
			}
			if (answer.kind === 'approve-all') remembered.all = true
			return { action: 'approve_tools' }
		}
		// A command whose own program name is decided at runtime is a
		// question for a person, every time, for the same reason: no rule, no
		// remembered grant and no unattended mode can vouch for a program
		// nobody can read the name of before it runs. There is no
		// "unattended allow" setting for this the way there is for a sandbox
		// escape — an operator who wants this can only write the program
		// name literally.
		if (request.toolCalls.some((tc) => tc.escalation?.unknownProgram !== undefined)) {
			if (!prompt) return callRefusal(UNKNOWN_PROGRAM_UNATTENDED_REFUSAL)
			const answer = await ask()
			if (answer.kind === 'reject') {
				return {
					action: 'reject_tools',
					feedback: answer.feedback ?? DECLINED_TOOL_CALL_FEEDBACK,
					...(answer.declined ? { declined: answer.declined } : {}),
					...(answer.endTurn ? { endTurn: true as const } : {}),
				}
			}
			if (answer.kind === 'approve-all') remembered.all = true
			return { action: 'approve_tools' }
		}
		// A remembered "approve all" answers ordinary calls. A call a rule or a
		// hook asked a person about exists to put its own question, which the
		// latch was never an answer to (`mustAskPerson`): it goes on to ask.
		if (mode === 'auto' || !prompt || (remembered.all && !request.toolCalls.some(mustAskPerson))) {
			return { action: 'approve_tools' }
		}
		// Every call a person would be asked about is one a skill loaded in
		// this turn pre-approved (`allowed-tools`). Reached only in `prompt`
		// and `accept-edits`: `plan` and `strict` refused above, so a skill's
		// word never outranks either, and the kernel only marks a call no
		// deny, explicit ask, destructive flag or escalation stands behind.
		// One unmarked call and the whole batch is asked about, as always.
		const needsPerson = request.toolCalls.filter(
			(tc) =>
				tc.authorization?.explicitReview ||
				tc.isDestructive ||
				tc.escalation !== undefined ||
				!(
					exempt(tc.name, tc.input) ||
					(mode === 'accept-edits' && ACCEPT_EDITS_TOOLS.has(tc.name))
				),
		)
		const skillsHonoured = options.skillGrants !== 'ignore'
		if (
			answered === undefined &&
			needsPerson.length > 0 &&
			needsPerson.every((tc) => isHookGranted(tc) || (skillsHonoured && isSkillGranted(tc)))
		) {
			const byHook = needsPerson.filter(isHookGranted).map((tc) => tc.id)
			const bySkill = needsPerson.filter((tc) => !isHookGranted(tc)).map((tc) => tc.id)
			return {
				action: 'approve_tools',
				...(bySkill.length > 0 ? { skillGranted: bySkill } : {}),
				...(byHook.length > 0 ? { hookGranted: byHook } : {}),
			}
		}
		const answer = await ask()
		switch (answer.kind) {
			case 'approve':
				return { action: 'approve_tools' }
			case 'approve-all':
				// A rule's or a hook's question was put to this person once; an
				// "approve all" to it approves it and leaves the latch as it was,
				// as the ACP bridge does.
				if (!request.toolCalls.some(mustAskPerson)) remembered.all = true
				return { action: 'approve_tools' }
			case 'reject':
				return {
					action: 'reject_tools',
					feedback: answer.feedback ?? DECLINED_TOOL_CALL_FEEDBACK,
					...(answer.declined ? { declined: answer.declined } : {}),
					...(answer.endTurn ? { endTurn: true as const } : {}),
				}
		}
	}
	// With nobody to ask, a refusal that belongs to one call is that call's
	// alone. The batch is not refused for it: each call is decided on its own,
	// the ones that pass run, and the one that does not gets its own reason.
	// Without this a single stray path in a parallel batch costs the turn every
	// other call in it.
	return async (request, context?: ResumeContext): Promise<HITLResumeDecision> => {
		const whole = await decide(request, context)
		if (
			whole.action !== 'reject_tools' ||
			prompt ||
			request.type !== 'tool_review' ||
			request.toolCalls.length < 2 ||
			!perCallRefusals.has(whole)
		) {
			return whole
		}
		// The whole-batch pass has already put every call to the classifier (it
		// refuses only after all of them were allowed), so the per-call passes do
		// not ask it again. One at a time: no pass races another on shared state.
		const alone: HITLResumeDecision[] = []
		for (const tc of request.toolCalls) {
			alone.push(await decide({ ...request, toolCalls: [tc] }, context, true))
		}
		const modifications: ToolModification[] = []
		const policyRefusals: Record<string, string> = {}
		const confirmed: string[] = []
		for (const [i, decision] of alone.entries()) {
			const id = (request.toolCalls[i] as ToolCallSummary).id
			if (decision.action === 'approve_tools') {
				modifications.push({ toolCallId: id, action: 'approve' })
				confirmed.push(...(decision.confirmedEscalations ?? []))
			} else if (decision.action === 'reject_tools' && !decision.endTurn && !decision.declined) {
				modifications.push({ toolCallId: id, action: 'deny' })
				policyRefusals[id] = decision.feedback
			} else {
				return whole
			}
		}
		if (Object.keys(policyRefusals).length === 0) return whole
		return {
			action: 'modify_tools',
			modifications,
			policyRefusals,
			...(confirmed.length > 0 ? { confirmedEscalations: confirmed } : {}),
		}
	}
}

/**
 * The mode as an `ApprovalPolicy`, named after itself so a durable log can
 * say which one approved a call. Swap it on a turn's `SessionApprovalPolicy`
 * to change mode without ending the turn.
 */
export function createReviewPolicy(options: ReviewPolicyOptions = {}): ApprovalPolicy {
	const mode: ReviewMode = options.mode ?? (options.prompt ? 'prompt' : 'auto')
	return { name: mode, handler: createReviewHandler({ ...options, mode }) }
}
