/**
 * The input surface of `namzu exec`, the headless one-shot.
 *
 * `exec` prints its reply for a shell by default and, with `--json`, emits one
 * JSON event per line for a host UI. Those used to be two commands with two
 * inputs that drifted: one learned to parse `--cwd`, `--model`, `--provider`,
 * `--session` and `--skills` while the other joined every argument into the
 * prompt, so `--cwd /elsewhere "fix the test"` sent the model a prompt
 * beginning `--cwd /elsewhere` and worked in this directory anyway.
 *
 * One parser, so the two output modes cannot drift again. The parser
 * is shared by every command that starts a turn.
 *
 * What the modes still differ on is how a bad argument is REPORTED, and that is
 * deliberate: the default mode answers a shell, so it exits non-zero; `--json`
 * answers a line-scanning host, so it emits an error event and exits 0. Each is
 * the only signal its caller is listening for.
 */

import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { parseConversationId } from './conversation-id.js'

import { DEFAULT_GATE_MAX_RETRIES, createCommandGate } from '@namzu/sdk'
import type { AccountRegistry, ReasoningEffort, ReviewAnswer } from '@namzu/sdk'

import { customisationLocked } from '../config/customisation-lock.js'
import { ConfigLoadError } from '../config/load.js'
import { positiveTokenCount } from '../config/model-environment.js'
import type { SkillsConfig } from '../config/schema.js'
import {
	accountForProvider,
	bindAccount,
	findAccountByName,
} from '../integrations/accounts/binding.js'
import { openCliAccounts } from '../integrations/accounts/open.js'
import type { McpServersConfig } from '../integrations/mcp/servers.js'
import { McpServerFileError, mergeLaunchMcpServers } from '../integrations/mcp/shared-file.js'
import type { Preferences, ProviderChoice, ProviderId } from '../integrations/providers/index.js'
import { REASONING_EFFORT_LEVELS } from './effort-levels.js'
import { durationMs } from './provider-wait.js'

export { REASONING_EFFORT_LEVELS }

/** A nonnegative safe integer; zero disables the corresponding turn limit. */
function turnLimit(value: string, flag: string): number {
	const n = /^\d+(\.\d+)?$/u.test(value.trim()) ? Number(value.trim()) : Number.NaN
	if (!value.trim() || !Number.isSafeInteger(n) || n < 0)
		throw new Error(`${flag} takes a safe whole number at least 0 (unlimited), got ${value}`)
	return n
}

/** A positive, finite dollar amount, or an error naming the flag. */
function dollars(value: string, flag: string): number {
	const n = Number(value.trim())
	if (!value.trim() || !Number.isFinite(n) || n <= 0)
		throw new Error(`${flag} takes a number of dollars greater than 0, got ${value}`)
	return n
}

/** The level a `--effort` value names, or an error that lists the levels. */
export function parseReasoningEffort(value: string, flag: string): ReasoningEffort {
	const level = REASONING_EFFORT_LEVELS.find((entry) => entry === value)
	if (level === undefined)
		throw new Error(`${flag} takes one of ${REASONING_EFFORT_LEVELS.join(', ')}; got ${value}`)
	return level
}

export interface ExecFlags {
	session: string | null
	model: string | null
	provider: string | null
	/** `--account <label|provider:label>`: the account this run uses, from `/auth`. */
	account: string | null
	/** Exact reasoning effort forwarded to the selected provider. */
	effort: ReasoningEffort | null
	/** Where the agent works: filesystem tools, sub-agents, session store, skills. */
	cwd: string | null
	/** How calls no `[permissions]` rule decided are resolved: one of the `--permission-mode` words. */
	permissionMode: string | null
	/** --dangerously-skip-permissions was given. */
	skipPermissions: boolean
	/**
	 * `--trust`: the operator accepts this working directory, for this turn.
	 *
	 * Separate from `skipPermissions` on purpose, and the two must never imply
	 * each other. Skipping permissions is a statement about which tool calls may
	 * run inside a folder; trust is a statement about the folder. Someone who
	 * passes `--dangerously-skip-permissions` in their own repository has asserted nothing whatever
	 * about a stranger's, and letting an existing flag satisfy a new gate is the
	 * definition of a gate satisfied by accident.
	 */
	trust: boolean
	/** --continue: pick up the most recent conversation here. */
	continueLast: boolean
	/** --resume <id>: pick up this conversation and no other. */
	resume: string | null
	/**
	 * `--fork-session`: with `--continue` or `--resume`, carry on in a copy so
	 * the original conversation is left as it was.
	 */
	forkSession: boolean
	/**
	 * `--no-session-persistence`: keep no record of this run. The conversation
	 * is removed when the run ends, and a conversation named by `--continue` or
	 * `--resume` is worked on as a copy, so the original is never written to.
	 */
	noSessionPersistence: boolean
	/** `--hand-back`: offer the model the way to hand a task back to a person. */
	handBack: boolean
	/**
	 * `--browser`: mount the browser tools for this run. Off otherwise: the saved browser setting
	 * is not read as a reason to start a browser in a script.
	 */
	browser: boolean
	skills: string[]
	/** `--max-iterations <n>`: main-loop iterations; 0 is unlimited. */
	maxIterations: number | null
	/** `--token-budget <n>`: cumulative token limit; 0 is unlimited. */
	tokenBudget: number | null
	/** Per-call output tokens, including reasoning; must be positive. */
	maxOutputTokens: number | null
	/**
	 * `--wait-for-provider <duration>`: how long the turn may spend waiting out
	 * provider pauses (a rate limit, an outage) before it gives up with 75.
	 * Milliseconds; null means the flag was not given and the config decides.
	 */
	waitForProviderMs: number | null
	/**
	 * `--append-system-prompt <text|@file>`: standing instructions added to the
	 * uncached tail of the system prompt for this run. The value as given; the
	 * command reads the file when it starts with `@`.
	 */
	appendSystemPrompt: string | null
	/**
	 * `--system-prompt <text|@file>`: replaces Namzu's own system prompt text for
	 * this run. The value as given; the command reads the file when it starts with `@`.
	 */
	systemPrompt: string | null
	/**
	 * `--tools <list>`: the tools offered to the model. The value as given
	 * (possibly empty, meaning none); null when the flag was not given.
	 */
	tools: string | null
	/** `-n, --name <name>`: the name this run's conversation is listed under. */
	name: string | null
	/** `--strict-mcp-config`: use only the tool servers named by `--mcp-config`. */
	strictMcpConfig: boolean
	strictConfig: boolean
	ignoreUserConfig: boolean
	/**
	 * `--max-budget-usd <amount>`: the turn stops when its priced spend reaches
	 * this many dollars. Null means the flag was not given and the config decides.
	 */
	maxBudgetUsd: number | null
	/** `--allowed-tools <list>`, repeatable: permission `allow` entries for this run. */
	allowedTools: string[]
	/** `--disallowed-tools <list>`, repeatable: permission `deny` entries for this run. */
	disallowedTools: string[]
	/**
	 * `--fallback-model <provider/model[,…]>`, repeatable: the models to fall
	 * over to, in order, for this run.
	 */
	fallbackModels: string[]
	/**
	 * `--gate '<command>'`, repeatable — commands that must pass before the
	 * turn is allowed to settle.
	 *
	 * An ARRAY rather than a single value, and repeat-to-append rather than
	 * last-wins, because "typecheck AND test" is the ordinary case and a
	 * last-wins flag would silently drop the first one. Order is preserved:
	 * they run in the order given and stop at the first failure.
	 */
	gates: string[]
	/**
	 * `--gate-retries <n>`: how many times a failing gate may hand the answer
	 * back before the turn stops with `answer_rejected`.
	 */
	gateRetries: number | null
	/**
	 * `--json`: print the turn as one JSON event per line instead of the reply.
	 */
	json: boolean
	/** Absent preserves the existing stdin history contract of --json. */
	inputFormat: 'text' | 'stream-json' | null
	outputFormat: 'text' | 'json' | 'stream-json' | null
	/**
	 * `--output-schema <file>`: a JSON Schema file the final answer is bound
	 * to, through the provider's native structured output. The path as given;
	 * the command resolves it against the process's directory.
	 */
	outputSchema: string | null
	/**
	 * `--mcp-config <file>`, repeatable: tool servers for this run, in the same
	 * `{ "mcpServers": { ... } }` shape a project's `.mcp.json` uses. The paths
	 * as given; the command resolves them against the process's directory.
	 */
	mcpConfigs: string[]
	/**
	 * `--add-dir <path>`, repeatable: another folder the file tools may reach
	 * for this run, as given. `resolveAddDirs` checks and canonicalizes them.
	 */
	addDirs: string[]
	/**
	 * `--flags` this parser does not know.
	 *
	 * Collected rather than folded into `rest`, because `rest` becomes the
	 * PROMPT. Anything unrecognised is refused instead of being quietly said
	 * out loud to a model — a typo'd flag is a mistake, and reading it aloud is
	 * the worst available response to one.
	 */
	unknown: string[]
	rest: string[]
}

export class ExecFlagUsageError extends Error {}

export function parseExecFlags(rawArgs: readonly string[]): ExecFlags {
	const out: ExecFlags = {
		session: null,
		model: null,
		provider: null,
		account: null,
		effort: null,
		cwd: null,
		permissionMode: null,
		skipPermissions: false,
		trust: false,
		continueLast: false,
		resume: null,
		forkSession: false,
		noSessionPersistence: false,
		handBack: false,
		browser: false,
		skills: [],
		maxIterations: null,
		tokenBudget: null,
		maxOutputTokens: null,
		waitForProviderMs: null,
		appendSystemPrompt: null,
		systemPrompt: null,
		tools: null,
		name: null,
		strictMcpConfig: false,
		strictConfig: false,
		ignoreUserConfig: false,
		maxBudgetUsd: null,
		allowedTools: [],
		disallowedTools: [],
		fallbackModels: [],
		gates: [],
		gateRetries: null,
		json: false,
		inputFormat: null,
		outputFormat: null,
		outputSchema: null,
		mcpConfigs: [],
		addDirs: [],
		unknown: [],
		rest: [],
	}
	const take = (a: string, name: string, set: (v: string) => void, i: { v: number }): boolean => {
		if (a === `--${name}`) {
			const value = rawArgs[i.v + 1]
			if (value === undefined || value.startsWith('--'))
				throw new ExecFlagUsageError(`--${name} takes a value`)
			i.v++
			set(value)
			return true
		}
		if (a.startsWith(`--${name}=`)) {
			set(a.slice(name.length + 3))
			return true
		}
		return false
	}
	const takeNonBlank = (
		a: string,
		name: string,
		set: (v: string) => void,
		i: { v: number },
	): boolean =>
		take(
			a,
			name,
			(value) => {
				const trimmedValue = value.trim()
				if (!trimmedValue) throw new ExecFlagUsageError(`--${name} takes a non-empty value`)
				set(trimmedValue)
			},
			i,
		)
	const trimmed = (assign: (v: string | null) => void) => (v: string) => assign(v.trim() || null)
	for (const idx = { v: 0 }; idx.v < rawArgs.length; idx.v++) {
		const a = rawArgs[idx.v]
		if (
			take(
				a,
				'max-output-tokens',
				(value) => {
					out.maxOutputTokens = positiveTokenCount(value, '--max-output-tokens')
				},
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'input-format',
				(v) => {
					if (v !== 'text' && v !== 'stream-json')
						throw new Error('--input-format takes text or stream-json')
					out.inputFormat = v
				},
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'output-format',
				(v) => {
					if (v !== 'text' && v !== 'json' && v !== 'stream-json')
						throw new Error('--output-format takes text, json or stream-json')
					out.outputFormat = v
				},
				idx,
			)
		)
			continue
		if (a === '--print' || a === '-p') continue
		if (
			take(
				a,
				'effort',
				(value) => {
					out.effort = parseReasoningEffort(value, '--effort')
				},
				idx,
			)
		)
			continue
		// End of options. Everything after it is prompt, verbatim — the escape
		// for a prompt that legitimately begins with a dash, which is the only
		// case the refusal below would otherwise take away.
		if (a === '--') {
			out.rest.push(...rawArgs.slice(idx.v + 1))
			break
		}
		if (
			takeNonBlank(
				a,
				'cwd',
				(v) => {
					out.cwd = v
				},
				idx,
			)
		)
			continue
		if (
			takeNonBlank(
				a,
				'permission-mode',
				(v) => {
					out.permissionMode = v
				},
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'max-iterations',
				(v) => {
					out.maxIterations = turnLimit(v, '--max-iterations')
				},
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'token-budget',
				(v) => {
					out.tokenBudget = turnLimit(v, '--token-budget')
				},
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'wait-for-provider',
				(v) => {
					out.waitForProviderMs = durationMs(v, '--wait-for-provider')
				},
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'append-system-prompt',
				(v) => {
					out.appendSystemPrompt = v
				},
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'system-prompt',
				(v) => {
					out.systemPrompt = v
				},
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'tools',
				(v) => {
					out.tools = v
				},
				idx,
			)
		)
			continue
		if (
			take(
				a === '-n' ? '--name' : a,
				'name',
				trimmed((v) => {
					out.name = v
				}),
				idx,
			)
		)
			continue
		if (a === '-n' && idx.v + 1 < rawArgs.length) {
			out.name = rawArgs[++idx.v].trim() || null
			continue
		}
		if (a === '--strict-config') {
			out.strictConfig = true
			continue
		}
		if (a === '--ignore-user-config') {
			out.ignoreUserConfig = true
			continue
		}
		if (a === '--strict-mcp-config') {
			out.strictMcpConfig = true
			continue
		}
		if (
			take(
				a,
				'max-budget-usd',
				(v) => {
					out.maxBudgetUsd = dollars(v, '--max-budget-usd')
				},
				idx,
			)
		)
			continue
		if (take(a, 'allowed-tools', (v) => out.allowedTools.push(v), idx)) continue
		if (take(a, 'disallowed-tools', (v) => out.disallowedTools.push(v), idx)) continue
		if (take(a, 'fallback-model', (v) => out.fallbackModels.push(v), idx)) continue
		if (a === '--continue' || a === '-c') {
			out.continueLast = true
			continue
		}
		if (a === '--fork-session') {
			out.forkSession = true
			continue
		}
		if (a === '--hand-back') {
			out.handBack = true
			continue
		}
		if (a === '--browser') {
			out.browser = true
			continue
		}
		if (a === '--no-session-persistence') {
			out.noSessionPersistence = true
			continue
		}
		if (a === '--trust') {
			out.trust = true
			continue
		}
		if (a === '--json') {
			out.json = true
			continue
		}
		if (
			takeNonBlank(
				a,
				'output-schema',
				(v) => {
					out.outputSchema = v
				},
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'add-dir',
				(v) => {
					const dir = v.trim()
					if (!dir) throw new Error('--add-dir takes a folder, got an empty value')
					out.addDirs.push(dir)
				},
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'mcp-config',
				(v) => {
					const file = v.trim()
					if (file) out.mcpConfigs.push(file)
				},
				idx,
			)
		)
			continue
		if (
			takeNonBlank(
				a === '-r' || a.startsWith('-r=') ? `--resume${a.slice(2)}` : a,
				'resume',
				(value) => {
					out.resume = value
				},
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'session',
				trimmed((v) => {
					out.session = v
				}),
				idx,
			)
		)
			continue
		if (
			takeNonBlank(
				a,
				'model',
				(v) => {
					out.model = v
				},
				idx,
			)
		)
			continue
		if (
			takeNonBlank(
				a,
				'provider',
				(v) => {
					out.provider = v
				},
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'account',
				trimmed((v) => {
					out.account = v
				}),
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'skills',
				(v) => {
					out.skills = v
						.split(',')
						.map((s) => s.trim())
						.filter(Boolean)
				},
				idx,
			)
		)
			continue
		// Appends rather than replaces. `--gate a --gate b` means both, in that
		// order; a last-wins reading would run only `b` and report success on a
		// project whose types do not compile.
		if (
			take(
				a,
				'gate',
				(v) => {
					const cmd = v.trim()
					if (cmd) out.gates.push(cmd)
				},
				idx,
			)
		)
			continue
		if (
			take(
				a,
				'gate-retries',
				(v) => {
					const retries = Number(v)
					if (!v || /\D/.test(v) || !Number.isSafeInteger(retries))
						throw new ExecFlagUsageError('--gate-retries takes a non-negative integer')
					out.gateRetries = retries
				},
				idx,
			)
		)
			continue
		// Bypass mode: the calls no rule decided run without a question, a path
		// outside the folder and a program the line does not name included. It
		// cannot reopen a `deny`, an `ask` rule or the dangerous-pattern floor,
		// and a catastrophic removal still needs a person, so with nobody to ask
		// that one is refused.
		if (a === '--dangerously-skip-permissions') {
			out.skipPermissions = true
			continue
		}
		if (a.startsWith('--') || /^-[A-Za-z]/.test(a)) {
			out.unknown.push(a.split('=')[0])
			continue
		}
		out.rest.push(a)
	}
	if (out.json && out.outputFormat !== null && out.outputFormat !== 'stream-json') {
		throw new Error('--json streams events; do not combine it with a different --output-format')
	}
	if (out.outputFormat === 'stream-json') out.json = true
	if (out.inputFormat === 'stream-json' && !out.json) {
		throw new Error('--input-format stream-json requires --json or --output-format stream-json')
	}
	if (out.resume !== null && !out.json) out.resume = parseConversationId(out.resume)
	return out
}

/**
 * Absolute path for a `--cwd`, or an error naming what is wrong with it.
 *
 * Relative values resolve against the process's own directory, which is the
 * only base a caller can predict. A path that is missing or is not a directory
 * is refused rather than silently falling back: falling back is how a typo'd
 * `--cwd` becomes a turn that searched somewhere else and reported finding
 * nothing, which reads as "the file isn't there".
 */
export function resolveWorkingDirectory(raw: string | null): { cwd: string } | { error: string } {
	if (!raw) return { cwd: process.cwd() }
	const cwd = resolve(process.cwd(), raw)
	try {
		if (!statSync(cwd).isDirectory()) return { error: `--cwd is not a directory: ${cwd}` }
	} catch {
		return { error: `--cwd does not exist: ${cwd}` }
	}
	return { cwd }
}

/**
 * The folders `--add-dir` names, checked and made canonical, or the reason one
 * cannot be used.
 *
 * Paths on the command line are relative to the directory the command was
 * started in, like `--cwd`. Each must exist and be a folder; it is stored by
 * its real path, because the file tools resolve a root through its links at
 * every call and a stored spelling would follow a link retargeted later. A
 * folder that is the working directory or inside it is left out (the tools
 * already reach it, and a root inside the tree the agent writes to could be
 * swapped for a link), as `/add dir` does. The run's own `permissions` and
 * sandbox settings still decide what the tools may do in each folder: this
 * only names the roots, it grants no permission.
 */
export function resolveAddDirs(
	raw: readonly string[],
	cwd: string,
	launchCwd = process.cwd(),
): { dirs: string[] } | { error: string } {
	const dirs: string[] = []
	let realCwd: string
	try {
		realCwd = realpathSync(cwd)
	} catch {
		realCwd = resolve(cwd)
	}
	for (const entry of raw) {
		const absolute = resolve(launchCwd, entry)
		let real: string
		try {
			if (!statSync(absolute).isDirectory())
				return { error: `--add-dir is not a directory: ${absolute}` }
			real = realpathSync(absolute)
		} catch {
			return { error: `--add-dir does not exist: ${absolute}` }
		}
		const rel = relative(realCwd, real)
		if (rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) continue
		if (!dirs.includes(real)) dirs.push(real)
	}
	return { dirs }
}

type MissingSkill = {
	name: string
	reason: 'unknown' | 'disabled' | 'unreadable'
	detail?: string
}

export function missingSkillMessage({ name, reason, detail }: MissingSkill): string {
	const status = reason === 'disabled' && detail ? detail : reason
	return `skill ${name} ${status}${detail && reason === 'unreadable' ? `: ${detail}` : ''}`
}

/** Resolve explicit skill names against the trusted working directory. */
export async function loadSkillsContext(
	cwd: string,
	names: readonly string[],
	config?: SkillsConfig,
): Promise<{ prompt: string | undefined; missing: MissingSkill[] }> {
	if (names.length === 0) return { prompt: undefined, missing: [] }
	const { discoverSkills, loadSkillBody, composeSkillsPrompt, isOffProblem } = await import(
		'../skills/store.js'
	)
	const wanted = new Set(names)
	const missing: MissingSkill[] = []
	const active: { name: string; body: string }[] = []
	for (const skill of discoverSkills({ cwd, ...(config ? { config } : {}) })) {
		const { name, problem } = skill
		if (!wanted.delete(name)) continue
		if (problem !== undefined) {
			missing.push({
				name,
				reason: isOffProblem(problem) ? 'disabled' : 'unreadable',
				detail: problem,
			})
			continue
		}
		try {
			active.push({ name, body: loadSkillBody(skill) })
		} catch (error) {
			missing.push({
				name,
				reason: 'unreadable',
				detail: error instanceof Error ? error.message : String(error),
			})
		}
	}
	for (const name of wanted) missing.push({ name, reason: 'unknown' })
	return { prompt: composeSkillsPrompt(active) ?? undefined, missing }
}

/**
 * The `reviewAnswer` a `--gate` set implies, or `undefined` for no gates.
 *
 * Lives beside the parser for the reason at the top of this file: both
 * headless commands take the same input, so both must build the same gate
 * from it. A flag parsed by the shared parser and honoured by only one
 * command is worse than a flag neither has — the operator gets a turn that
 * accepted `--gate` and settled on a red build, with nothing to read that
 * says why.
 *
 * Returns the reviewer AND the rejection budget together, because the two
 * have to agree: the gate stops executing after `maxRetries` and the turn
 * stops after `maxAnswerReviews`, and a turn whose budget outlasts its gate
 * spends its remaining turns being told the same thing.
 */
export function buildGate(
	flags: Pick<ExecFlags, 'gates' | 'gateRetries'>,
	cwd: string,
): { reviewAnswer: ReviewAnswer; maxAnswerReviews: number } | undefined {
	if (flags.gates.length === 0) return undefined
	const retries = flags.gateRetries ?? DEFAULT_GATE_MAX_RETRIES
	return {
		reviewAnswer: createCommandGate({ commands: flags.gates, cwd, maxRetries: retries }),
		maxAnswerReviews: retries,
	}
}

/**
 * Options that belong to the program rather than to a command, so they are
 * only accepted BEFORE the command name.
 *
 * Listed here so the refusal below can tell the two mistakes apart. Keep in
 * step with the `.option(...)` calls on the program in `cli.ts`.
 */
const GLOBAL_ONLY_OPTIONS: ReadonlySet<string> = new Set([
	'-v',
	'--verbose',
	'-q',
	'--quiet',
	'--log-format',
	'-f',
	'--format',
	'-V',
])

/** The `--flags` refusal message both commands use, so they word it the same. */
export function unknownOptionMessage(unknown: readonly string[]): string {
	// Two different mistakes reached the same sentence, and only one of them
	// was ever about a dash.
	//
	// `namzu exec "..." --verbose` is the order a person types, and the generic
	// message answered it with "pass `--` before a prompt that starts with a
	// dash" — advice for a prompt beginning with `-`, which this is not. The
	// reader is then looking at the wrong half of their command line. The flag
	// is real, it works, and it is simply positional.
	//
	// Same rule as the permission gate and the trust prompt: a refusal that
	// does not say what to do instead produces a retry of the same thing.
	const misplaced = unknown.filter((option) =>
		GLOBAL_ONLY_OPTIONS.has(option.split('=')[0] ?? option),
	)
	if (misplaced.length > 0) {
		const example = misplaced[0]
		return (
			`${misplaced.join(', ')} ${misplaced.length === 1 ? 'is a global option' : 'are global options'}, ` +
			`accepted before the command rather than after it — try \`namzu ${example} <command> …\``
		)
	}
	return `unknown option(s): ${unknown.join(', ')} — pass \`--\` before a prompt that starts with a dash`
}

/**
 * Apply `--provider` / `--model` to the configured provider chain.
 *
 * Here rather than in each command for the reason at the top of this file: both
 * commands take the same input, and the two `--provider` readings below differ
 * in a way that only shows up once failover exists. Written twice, they drift
 * once.
 *
 * **`--provider X` replaces the chain with X alone**, rather than moving X to
 * the head and keeping the rest as fallbacks. An operator who names one provider
 * on a command line and gets an answer from a different one has been switched
 * silently — and they would have no way to see it, because the flag they passed
 * says otherwise. Today the two readings behave identically, since nothing falls
 * over; the decision is recorded now so it is not settled later by whichever is
 * easier to write.
 *
 * **`--model` alone re-models the existing primary** and leaves the chain
 * intact: it is a statement about the model, not about which providers are
 * viable. Passed together with `--provider`, it models the single member that
 * replaced the chain.
 */
export function applyProviderFlags(
	prefs: Preferences,
	flags: Pick<ExecFlags, 'provider' | 'model'>,
): Preferences {
	if (!flags.provider && !flags.model) return prefs

	if (flags.provider) {
		// The account configured for this provider stays with it: naming the
		// provider on the command line is not a request to sign in again.
		const account = accountForProvider(prefs, flags.provider)
		const member: ProviderChoice = {
			id: flags.provider as ProviderId,
			...(flags.model ? { model: flags.model } : {}),
			...(account !== undefined ? { account } : {}),
		}
		return { ...prefs, providers: [member] }
	}

	const [head, ...rest] = prefs.providers
	if (!head) return prefs
	// `flags.model` is non-null here: the early return above covers the case
	// where neither flag was given, and the branch above covers `--provider`.
	const remodelled: ProviderChoice = { ...head, model: flags.model as string }
	return { ...prefs, providers: [remodelled, ...rest] }
}

/**
 * Apply `--account` to the chain: the named account becomes the primary's
 * account, with its provider. Refused when the name matches no account, or
 * when it belongs to another provider than `--provider` named.
 */
export function applyAccountFlag(
	prefs: Preferences,
	flags: Pick<ExecFlags, 'provider' | 'model' | 'account'>,
	registry: Pick<AccountRegistry, 'list' | 'get'>,
): Preferences | { readonly error: string } {
	if (flags.account === null) return prefs
	const found = findAccountByName(registry, flags.account)
	if ('error' in found) return found
	if (flags.provider && flags.provider !== found.account.provider) {
		return {
			error: `--account ${flags.account} belongs to ${found.account.provider}, not ${flags.provider}. Drop --provider or name another account.`,
		}
	}
	return bindAccount(prefs, found.account, flags.model ? { model: flags.model } : {})
}

/**
 * `--provider`, `--model` and `--account` together, for the commands that run
 * one turn. The accounts are read only when `--account` is given.
 */
export function applyLaunchFlags(
	prefs: Preferences,
	flags: Pick<ExecFlags, 'provider' | 'model' | 'account'>,
	openRegistry: () => Pick<AccountRegistry, 'list' | 'get'> = () => openCliAccounts().registry,
): Preferences | { readonly error: string } {
	const applied = applyProviderFlags(prefs, flags)
	if (flags.account === null) return applied
	let registry: Pick<AccountRegistry, 'list' | 'get'>
	try {
		registry = openRegistry()
	} catch (error) {
		return { error: `Could not read your accounts: ${(error as Error).message}` }
	}
	return applyAccountFlag(applied, flags, registry)
}

/**
 * The tool servers this run starts: the config's, plus each `--mcp-config` file's.
 * `refuseLaunchSources` is the managed `plugins.disableLaunchSources` switch: a launch that adds
 * a server file is refused. `--strict-mcp-config` alone only removes servers and stays allowed.
 */
export function launchMcpServers(
	configured: McpServersConfig | undefined,
	files: readonly string[],
	strict = false,
	refuseLaunchSources = false,
	strictConfig = false,
	launchCwd = process.cwd(),
): { readonly servers: McpServersConfig | undefined } | { readonly error: string } {
	if (refuseLaunchSources && files.length > 0)
		return { error: '--mcp-config is turned off by your organization settings.' }
	if (customisationLocked('servers') && files.length > 0)
		return {
			error:
				'--mcp-config is turned off: your organization limits tool servers to its own and plugins.',
		}
	// Strict with no file names no servers at all.
	if (strict && files.length === 0) return { servers: {} }
	try {
		return {
			servers: mergeLaunchMcpServers(
				strict ? undefined : configured,
				files,
				(file) => resolve(launchCwd, file),
				strictConfig,
			),
		}
	} catch (error) {
		if (error instanceof McpServerFileError) {
			if (strictConfig) throw new ConfigLoadError('--mcp-config', error.message, { cause: error })
			return { error: error.message }
		}
		throw error
	}
}
