/**
 * The turn's outcome record: what changed in the workspace, what was run to
 * check it, and whether the last word of each check was said about the
 * workspace as the turn left it.
 *
 * It is derived from the turn's own tool calls and, when the host supplies a
 * change detector, from the workspace itself. Never from what the model says.
 * Nothing here blocks or prolongs a turn; the completion audit keeps its own
 * rule. Every uncertainty is reported as uncertainty: a check whose exit status
 * something else may have decided is `masked`, not `passed`; a detector that
 * cannot answer is `null`, never a match.
 */

import { isReadOnlyCommandLine } from '../../../authorization/readonly-commands.js'
import { lexShellCommandLine } from '../../../authorization/shell-lexer.js'
import {
	OUTCOME_DEFAULT_DETECT_TIMEOUT_MS,
	OUTCOME_MAX_CHECKS,
	OUTCOME_MAX_COMMAND_CHARS,
	OUTCOME_MAX_PATHS,
	OUTCOME_MAX_PATH_CHARS,
	type TurnOutcome,
	type TurnOutcomeCheck,
	type TurnOutcomeCheckResult,
	type TurnOutcomeConfig,
	type TurnOutcomeVerdict,
} from '../../../types/session/outcome.js'
import type { ToolFacts } from '../../../types/tool/index.js'
import { laterRunCovers } from './check-scope.js'
import { WRITING_TOOLS, isVerificationCommand } from './completion-audit.js'

/** A finished tool call as the ledger sees it. */
export interface OutcomeCall {
	readonly toolName: string
	/** The call's parsed input, when it had one. */
	readonly input?: unknown
	readonly isError?: boolean
	/** A hook stopped it before it ran. */
	readonly skipped?: boolean
	/** It never ran: declined by the person, refused by a rule or by its own input, or the turn ended first. */
	readonly notRun?: boolean
	/** It only started work that goes on after it returned; the call itself changed nothing. */
	readonly launched?: boolean
	/** The tool declared this call read-only (or it only keeps the task list). */
	readonly readOnly?: boolean
	/** What the call did, as typed fields. Absent when a hook replaced the output. */
	readonly facts?: ToolFacts
}

/** A call about to run: enough to tell whether it could change the workspace. */
export interface PendingOutcomeCall {
	readonly toolName: string
	readonly input?: unknown
	readonly readOnly?: boolean
}

/** Beyond these the ledger counts but no longer remembers. */
const MAX_REMEMBERED_PATHS = 1000
const MAX_REMEMBERED_CHECKS = 200

/** Programs that print or search text. A line that only names a check to one of them does not run it. */
const NOT_A_RUNNER = new Set([
	'echo',
	'printf',
	'cat',
	'grep',
	'rg',
	'sed',
	'awk',
	'head',
	'tail',
	'less',
	'more',
	'man',
	'which',
	'type',
	'command',
	'ls',
	'find',
	'wc',
	'true',
	'false',
	'test',
	'[',
	':',
])

/** Package managers whose `install`-like subcommands name a check word without running it. */
const PACKAGE_MANAGERS = new Set([
	'npm',
	'pnpm',
	'yarn',
	'bun',
	'pip',
	'pip3',
	'uv',
	'poetry',
	'cargo',
	'composer',
	'gem',
])
const INSTALLING = new Set([
	'install',
	'add',
	'i',
	'ci',
	'remove',
	'rm',
	'uninstall',
	'update',
	'upgrade',
])
const HELP_OR_VERSION = new Set(['--help', '-h', '--version', '-V', '--list', '--listTests'])
/** `-v` is verbose to these, a version flag to the rest. */
const VERBOSE_V = new Set(['pytest', 'py.test', 'mocha', 'vitest', 'jest'])

const SNAPSHOT_VERSION = 1

interface CheckState {
	key: string
	command: string
	step: number
	result: TurnOutcomeCheckResult
	exitCode?: number
	/** A successful write tool call came after this run. */
	afterWrite: boolean
	/** A call that could change the workspace, and is not a write tool, came after this run. */
	afterUnknown: boolean
	/** The fingerprint taken when it finished; `null` when it could not be taken or was not trustworthy. */
	fingerprint: string | null | undefined
}

/** The part of the ledger a checkpoint keeps, so a resumed turn does not forget what came before it. */
export interface OutcomeLedgerSnapshot {
	readonly v: typeof SNAPSHOT_VERSION
	readonly started: boolean
	readonly startFingerprint: string | null
	readonly paths: readonly string[]
	readonly writes: number
	/** Absent in a snapshot written before it existed. */
	readonly unseen?: boolean
	/** Absent in a snapshot written before it existed. */
	readonly pathless?: number
	/** Background jobs that run a recognised check: job id and command. Absent in an older snapshot. */
	readonly jobs?: readonly (readonly [string, string])[]
	readonly checks: readonly {
		readonly key: string
		readonly command: string
		readonly step: number
		readonly result: TurnOutcomeCheckResult
		readonly exitCode?: number
		readonly afterWrite: boolean
		readonly afterUnknown: boolean
		readonly fingerprint: string | null
	}[]
}

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}…` : text
}

function normalise(command: string): string {
	return command.trim().replace(/\s+/g, ' ')
}

function commandOf(input: unknown): string | undefined {
	const command = (input as { command?: unknown } | undefined)?.command
	return typeof command === 'string' ? command : undefined
}

function pathOf(call: OutcomeCall): string | undefined {
	if (call.facts?.kind === 'edit' || call.facts?.kind === 'write') {
		if (call.facts.path !== undefined) return call.facts.path
	}
	const input = call.input as Record<string, unknown> | undefined
	for (const key of ['path', 'file_path', 'filePath', 'notebook_path']) {
		const value = input?.[key]
		if (typeof value === 'string' && value !== '') return value
	}
	return undefined
}

/**
 * Whether the line's exit status is its last check's own: every command of the
 * line is a plain command, joined to the others only by `&&`, with nothing
 * before the first, and nothing after the last but a closing `;`. A pipe, a
 * `;` between commands, `||`, a trailing `&`, a group, a nested shell or
 * anything the lexer cannot read to the end lets something else decide the
 * status, and the answer is no. `a && b` exits 0 only when both did.
 *
 * The bash tool does not set `pipefail`, so `pnpm test | tail` exits with
 * `tail`'s status.
 */
function exitStatusIsOwn(line: string): boolean {
	const { body, pipesAllowed, firstStageOnly } = readStatusGuards(line)
	const lexed = lexShellCommandLine(body)
	if (!lexed.complete || lexed.opaque || lexed.commands.length === 0) return false
	if (lexed.compoundWords.length > 0) return false
	let cursor = 0
	for (const [index, command] of lexed.commands.entries()) {
		if (command.origin !== 'line' || command.depth !== 0) return false
		const at = body.indexOf(command.text, cursor)
		if (at < 0) return false
		const gap = body.slice(cursor, at).trim()
		if (index === 0 ? gap !== '' : gap !== '&&' && !(pipesAllowed && gap === '|')) return false
		if (firstStageOnly && gap === '|' && isVerificationCommand(command.text)) return false
		cursor = at + command.text.length
	}
	const tail = body.slice(cursor).trim()
	return tail === '' || tail === ';'
}

const PIPEFAIL_PREFIX =
	/^\s*set\s+(?:-[A-Za-z]*o\s+pipefail|-o\s+pipefail|-[a-z]*\s+-o\s+pipefail)\s*(?:;|&&)\s*/
const PIPESTATUS_EXIT = /;\s*exit\s+"?\$(?:\{PIPESTATUS(?:\[0\])?\}|PIPESTATUS)"?\s*;?\s*$/

/**
 * The line a status is read from, and whether its pipes hand their status on:
 * a line that starts with `set -o pipefail` exits with the first failing stage,
 * and one that ends with `exit ${PIPESTATUS[0]}` exits with the first stage's
 * own status. Either way the pipe no longer hides it.
 */
function readStatusGuards(line: string): {
	body: string
	pipesAllowed: boolean
	firstStageOnly: boolean
} {
	const pipefail = PIPEFAIL_PREFIX.exec(line)
	if (pipefail !== null) {
		return { body: line.slice(pipefail[0].length), pipesAllowed: true, firstStageOnly: false }
	}
	const exit = PIPESTATUS_EXIT.exec(line)
	// `exit ${PIPESTATUS[0]}` is the first stage's status: a check that sits
	// after a pipe (`x | npm test`) is not that stage.
	if (exit !== null) {
		return { body: line.slice(0, exit.index), pipesAllowed: true, firstStageOnly: true }
	}
	return { body: line, pipesAllowed: false, firstStageOnly: false }
}

/**
 * What the test runner's own summary in a command's output says: `passed` when
 * it reports passes and no failure, `failed` when it reports any failure, and
 * `undefined` when the output holds no summary that can be read. Recognised:
 * node's `# pass N` / `# fail N`, vitest and jest `Tests ...` lines, pytest's
 * closing line, cargo's `test result:` lines and go's `PASS` / `FAIL` lines (a bare
 * `ok pkg` line does not prove a pass: the lines before it may have been cut).
 */
export function testSummaryResult(output: string): 'passed' | 'failed' | undefined {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: colour codes are what this removes
	const text = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
	let passes = 0
	let failures = 0
	const count = (match: RegExpMatchArray | null, group = 1): number =>
		match?.[group] !== undefined ? Number.parseInt(match[group], 10) : 0

	// node --test
	const nodePass = /^(?:#|ℹ) pass (\d+)\s*$/m.exec(text)
	const nodeFail = /^(?:#|ℹ) fail (\d+)\s*$/m.exec(text)
	if (nodePass && nodeFail) {
		passes += count(nodePass)
		failures += count(nodeFail)
	}
	// vitest: `Tests  2 failed | 32 passed (34)`; jest: `Tests:       2 failed, 32 passed, 34 total`
	const vitest = /^\s*Tests:?\s+(.*\b(?:passed|failed)\b.*)$/m.exec(text)
	if (vitest?.[1] !== undefined) {
		passes += count(/(\d+) passed/.exec(vitest[1]))
		failures += count(/(\d+) failed/.exec(vitest[1]))
	}
	// pytest: `=== 2 failed, 32 passed in 0.5s ===`
	const pytest = /^=+ (.*\b(?:passed|failed|error|errors)\b.* in [\d.]+s.*) =+$/m.exec(text)
	if (pytest?.[1] !== undefined) {
		passes += count(/(\d+) passed/.exec(pytest[1]))
		failures += count(/(\d+) (?:failed|errors?)/.exec(pytest[1]))
	}
	// cargo: one `test result:` line per target
	for (const line of text.matchAll(/^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed/gm)) {
		passes += Number.parseInt(line[2] ?? '0', 10)
		failures += Number.parseInt(line[3] ?? '0', 10) + (line[1] === 'FAILED' ? 1 : 0)
	}
	// go test: a package's `ok` line says that package passed, and a run cut to
	// its last lines can have lost the `FAIL` of an earlier one, so only the bare
	// `PASS` a single package prints counts as a pass.
	if (/^PASS\s*$/m.test(text)) passes += 1
	failures += (text.match(/^(?:FAIL\s+\S+|--- FAIL:)/gm) ?? []).length
	if (failures > 0) return 'failed'
	return passes > 0 ? 'passed' : undefined
}

function outputOf(facts: Extract<ToolFacts, { kind: 'command' }>): string {
	const parts: string[] = []
	for (const window of [facts.stdout, facts.stderr]) {
		if (window === undefined) continue
		parts.push(window.head)
		if (window.tail !== undefined) parts.push(window.tail)
	}
	return parts.join('\n')
}

/**
 * Whether a simple command, as its words, only installs, removes, or asks for
 * help or a version. Such a command names a check word (`lint-staged`,
 * `eslint --version`) and establishes nothing about the work.
 */
function establishesNothing(values: readonly string[]): boolean {
	const program = (values[0] ?? '').split('/').pop() ?? ''
	const args = values.slice(1)
	if (args.some((word) => HELP_OR_VERSION.has(word))) return true
	if (args.includes('-v') && !VERBOSE_V.has(program)) return true
	if (PACKAGE_MANAGERS.has(program) && args.slice(0, 3).some((word) => INSTALLING.has(word))) {
		return true
	}
	return false
}

function isNamedCheck(text: string, hostIsCheck?: (command: string) => boolean): boolean {
	if (isVerificationCommand(text)) return true
	try {
		return hostIsCheck?.(text) === true
	} catch {
		return false
	}
}

/**
 * Whether the line holds a command that could change the workspace and is not
 * itself a check: `pnpm test && sed -i s/a/b/ f`. A line the lexer cannot read
 * to the end counts, because what it runs is not known.
 */
function changesBeyondChecks(line: string, hostIsCheck?: (command: string) => boolean): boolean {
	const lexed = lexShellCommandLine(line)
	if (!lexed.complete || lexed.opaque) return true
	for (const command of lexed.commands) {
		const values = command.words.slice(command.assignments).map((word) => word.value)
		const program = (values[0] ?? '').split('/').pop() ?? ''
		const isCheck =
			!NOT_A_RUNNER.has(program) &&
			!establishesNothing(values) &&
			isNamedCheck(command.text, hostIsCheck)
		if (isCheck) continue
		if (isReadOnlyCommandLine(command.text)) continue
		return true
	}
	return false
}

/** Whether some simple command of the line is a recognised check that is not merely named. */
function runsRecognisedCheck(line: string, hostIsCheck?: (command: string) => boolean): boolean {
	const lexed = lexShellCommandLine(line)
	if (!lexed.complete || lexed.opaque) {
		return !establishesNothing(line.trim().split(/\s+/)) && isNamedCheck(line, hostIsCheck)
	}
	for (const command of lexed.commands) {
		const values = command.words.slice(command.assignments).map((word) => word.value)
		const program = (values[0] ?? '').split('/').pop() ?? ''
		if (NOT_A_RUNNER.has(program)) continue
		if (establishesNothing(values)) continue
		if (isNamedCheck(command.text, hostIsCheck)) return true
	}
	return false
}

/** Tools that only write to the task list or to the mail between agents. */
const COORDINATION_TOOLS: ReadonlySet<string> = new Set([
	'task_create',
	'task_update',
	'send_message',
	'stop_task',
])

export class OutcomeLedger {
	private readonly config: TurnOutcomeConfig
	private started = false
	private startFingerprint: string | null = null
	private readonly paths = new Set<string>()
	private extraPaths = 0
	/** Successful writes whose path could not be read; each is a change that cannot be named. */
	private pathless = 0
	/** A call ran that could change the workspace and is not a write tool: only the detector could say whether it did. */
	private couldHaveChangedUnseen = false
	private writes = 0
	/** The loop step the last observed calls finished in. */
	private lastStep = 0
	private readonly checks = new Map<string, CheckState>()
	/** Background jobs that run a recognised check, by job id: the command they run. */
	private readonly jobChecks = new Map<string, string>()
	private unrecorded = false
	private settled: TurnOutcome | undefined

	constructor(config: TurnOutcomeConfig = {}) {
		this.config = config
	}

	/** False once the record is known to be missing what came before a resume. */
	get recorded(): boolean {
		return !this.unrecorded
	}

	/**
	 * The turn resumed from a checkpoint that carries no ledger. What happened
	 * before it is unknown, and a record that began as `unchanged` would be a
	 * lie, so the turn reports no outcome at all.
	 */
	markUnrecorded(): void {
		this.unrecorded = true
	}

	/** Take back what a checkpoint kept. A snapshot that does not parse leaves the turn unrecorded. */
	restore(snapshot: unknown): void {
		const parsed = parseSnapshot(snapshot)
		if (parsed === undefined) {
			this.unrecorded = true
			return
		}
		this.started = parsed.started
		this.startFingerprint = parsed.startFingerprint
		for (const path of parsed.paths) this.paths.add(path)
		this.writes = parsed.writes
		this.pathless = parsed.pathless ?? 0
		this.couldHaveChangedUnseen = parsed.unseen === true
		this.jobChecks.clear()
		for (const [id, command] of parsed.jobs ?? []) this.jobChecks.set(id, command)
		this.checks.clear()
		for (const check of parsed.checks) {
			this.checks.set(check.key, { ...check, fingerprint: check.fingerprint })
		}
	}

	/** What a checkpoint should keep. */
	snapshot(): OutcomeLedgerSnapshot {
		return {
			v: SNAPSHOT_VERSION,
			started: this.started,
			startFingerprint: this.startFingerprint,
			paths: [...this.paths],
			writes: this.writes,
			unseen: this.couldHaveChangedUnseen,
			pathless: this.pathless,
			jobs: [...this.jobChecks.entries()].slice(-MAX_REMEMBERED_CHECKS),
			checks: [...this.checks.values()].map((check) => ({
				key: check.key,
				command: check.command,
				step: check.step,
				result: check.result,
				...(check.exitCode !== undefined ? { exitCode: check.exitCode } : {}),
				afterWrite: check.afterWrite,
				afterUnknown: check.afterUnknown,
				fingerprint: check.fingerprint ?? null,
			})),
		}
	}

	/**
	 * Whether the call could change the workspace. Anything not provably
	 * read-only counts: a tool that does not say, a shell line that is not on
	 * the read-only list.
	 */
	private couldChange(call: PendingOutcomeCall): boolean {
		if (call.readOnly === true) return false
		// These keep the plan and the team's mail: they write to the task list and the mailboxes, never to
		// the workspace, so a turn that only used them has nothing it could have changed unseen.
		if (COORDINATION_TOOLS.has(call.toolName)) return false
		if (call.toolName === 'bash') {
			const command = commandOf(call.input)
			if (command !== undefined && isReadOnlyCommandLine(command)) return false
		}
		return true
	}

	private async detect(): Promise<string | null> {
		const detect = this.config.detectChanges
		if (detect === undefined) return null
		const deadline = this.config.detectTimeoutMs ?? OUTCOME_DEFAULT_DETECT_TIMEOUT_MS
		let timer: ReturnType<typeof setTimeout> | undefined
		try {
			const asked = Promise.resolve().then(detect)
			// A detector that settles after its deadline must not surface later.
			asked.catch(() => {})
			const late = new Promise<null>((resolve) => {
				timer = setTimeout(() => resolve(null), deadline)
			})
			const answer = await Promise.race([asked, late])
			return typeof answer === 'string' ? answer : null
		} catch {
			return null
		} finally {
			if (timer !== undefined) clearTimeout(timer)
		}
	}

	/**
	 * Called with a step's calls before any of them runs. The first call of the
	 * turn that could change the workspace takes the starting fingerprint; a turn
	 * of provably read-only calls never asks the detector anything.
	 */
	async before(calls: readonly PendingOutcomeCall[]): Promise<void> {
		if (this.started || this.config.detectChanges === undefined) return
		if (!calls.some((call) => this.couldChange(call))) return
		this.started = true
		this.startFingerprint = await this.detect()
	}

	/** Feed the calls of one finished step, in order. */
	async observe(step: number, calls: readonly OutcomeCall[]): Promise<void> {
		this.lastStep = Math.max(this.lastStep, step)
		// Checks that finished in this step with nothing after them that could
		// change the workspace: the detector, asked once at the end of the step,
		// answers for exactly the state they left.
		let pending: CheckState[] = []
		for (const call of calls) {
			// A check started as a background job is not a result yet; the wait that
			// reads its exit is. Remember which command the job runs.
			// A foreground check the time limit moved to the background is a job too,
			// though the call was not marked `launched`.
			if (
				call.toolName === 'bash' &&
				call.facts?.kind === 'command' &&
				call.facts.jobId !== undefined &&
				(call.launched === true || call.facts.background === true)
			) {
				const started = commandOf(call.input)
				if (started !== undefined && runsRecognisedCheck(started, this.config.isCheck)) {
					this.jobChecks.set(call.facts.jobId, started)
				}
			}
			// A call that did not run, or only started work elsewhere, changed nothing here.
			if (call.skipped === true || call.notRun === true || call.launched === true) continue
			const written = WRITING_TOOLS.has(call.toolName)
			if (written && call.isError !== true) {
				if (call.facts?.kind === 'write' && call.facts.operation === 'unchanged') continue
				this.recordWrite(call)
				this.afterEveryCheck('write')
				for (const check of pending) check.fingerprint = null
				pending = []
				continue
			}
			if (written) continue
			// The exit of a background check, read by `wait_for_job`, is that check's
			// result: the job's own command, with the exit code the wait reported.
			const jobCommand =
				call.toolName === 'wait_for_job' &&
				call.facts?.kind === 'command' &&
				call.facts.jobId !== undefined &&
				call.facts.exitCode !== undefined
					? this.jobChecks.get(call.facts.jobId)
					: undefined
			const command = call.toolName === 'bash' ? commandOf(call.input) : jobCommand
			if (command !== undefined && runsRecognisedCheck(command, this.config.isCheck)) {
				this.afterEveryCheck('other')
				for (const check of pending) check.fingerprint = null
				pending = []
				const state = this.recordCheck(step, command, call)
				// `pnpm test && sed -i ...`: the line changed something after the check.
				if (changesBeyondChecks(command, this.config.isCheck)) {
					state.afterUnknown = true
					this.couldHaveChangedUnseen = true
				}
				pending.push(state)
				continue
			}
			if (this.couldChange(call)) {
				this.couldHaveChangedUnseen = true
				this.afterEveryCheck('other')
				for (const check of pending) check.fingerprint = null
				pending = []
			}
		}
		if (pending.length > 0 && this.started && this.startFingerprint !== null) {
			const fingerprint = await this.detect()
			for (const check of pending) check.fingerprint = fingerprint
		}
	}

	private afterEveryCheck(kind: 'write' | 'other'): void {
		for (const check of this.checks.values()) {
			if (kind === 'write') check.afterWrite = true
			else check.afterUnknown = true
		}
	}

	private recordWrite(call: OutcomeCall): void {
		this.writes += 1
		const path = pathOf(call)
		if (path === undefined) {
			this.pathless += 1
			return
		}
		const clipped = clip(path, OUTCOME_MAX_PATH_CHARS)
		if (this.paths.has(clipped)) return
		if (this.paths.size >= MAX_REMEMBERED_PATHS) {
			this.extraPaths += 1
			return
		}
		this.paths.add(clipped)
	}

	/**
	 * A check the host ran itself, such as a gate the person set for a goal. It is
	 * recorded as the latest run of its command on the files as they are now: the
	 * fingerprint is taken here, so a write or an unseen change after it makes it
	 * stale as for any other check.
	 */
	async recordHostCheck(check: {
		readonly command: string
		readonly result: 'passed' | 'failed'
		readonly exitCode?: number
	}): Promise<void> {
		if (this.unrecorded) return
		const key = normalise(check.command)
		const fingerprint =
			this.started && this.startFingerprint !== null ? await this.detect() : undefined
		this.storeCheck(key, {
			key,
			command: clip(key, OUTCOME_MAX_COMMAND_CHARS),
			step: this.lastStep,
			result: check.result,
			...(check.exitCode !== undefined ? { exitCode: check.exitCode } : {}),
			afterWrite: false,
			afterUnknown: false,
			fingerprint,
		})
	}

	private recordCheck(step: number, command: string, call: OutcomeCall): CheckState {
		const key = normalise(command)
		const { result, exitCode } = this.judge(command, call)
		const state: CheckState = {
			key,
			command: clip(key, OUTCOME_MAX_COMMAND_CHARS),
			step,
			result,
			...(exitCode !== undefined ? { exitCode } : {}),
			afterWrite: false,
			afterUnknown: false,
			// Not asked for yet: `undefined` until the step's detector call answers.
			fingerprint: undefined,
		}
		return this.storeCheck(key, state)
	}

	private storeCheck(key: string, state: CheckState): CheckState {
		// A failure stands until the same command passes. A later run that never
		// settled (background, timed out) says nothing about the failure.
		const earlier = this.checks.get(key)
		if (earlier?.result === 'failed' && state.result !== 'passed') return earlier
		// Latest run of each distinct command, ordered by when it last ran.
		this.checks.delete(key)
		this.checks.set(key, state)
		// A pass of a run that includes what an earlier failed run ran settles that
		// failure: the line must not name it beside a final state that passes.
		if (state.result === 'passed') {
			for (const [held, check] of this.checks) {
				if (check.result === 'failed' && laterRunCovers(key, held)) this.checks.delete(held)
			}
		}
		if (this.checks.size > MAX_REMEMBERED_CHECKS) {
			// A failing check is never the one forgotten.
			for (const [candidate, held] of this.checks) {
				if (held.result !== 'failed' && candidate !== key) {
					this.checks.delete(candidate)
					break
				}
			}
		}
		return state
	}

	private judge(
		command: string,
		call: OutcomeCall,
	): { result: TurnOutcomeCheckResult; exitCode?: number } {
		const facts = call.facts
		if (facts?.kind === 'failure') return { result: 'failed' }
		if (facts?.kind !== 'command') {
			// No typed record of the run: a hook replaced the output. An error is
			// still an error; anything else says nothing about the exit status.
			return { result: call.isError === true ? 'failed' : 'unsettled' }
		}
		const exitCode = facts.exitCode
		const withCode = exitCode !== undefined ? { exitCode } : {}
		if (facts.background === true || facts.continued === true || facts.timedOut === true) {
			return { result: 'unsettled', ...withCode }
		}
		// Stopped by a signal (a job the operator or the model killed): it was cut
		// short, not found wanting, so it neither passes nor fails.
		if (facts.signal !== undefined && exitCode === undefined) return { result: 'unsettled' }
		if (exitCode === undefined) {
			return { result: call.isError === true ? 'failed' : 'unsettled' }
		}
		if (exitCode === 0) {
			if (call.isError === true) return { result: 'unsettled', exitCode }
			if (exitStatusIsOwn(command)) return { result: 'passed', exitCode }
			// A pipe hides the exit status, but not what the runner printed: its own
			// summary is the result, shown to the person right above the outcome line.
			const summary = testSummaryResult(outputOf(facts))
			return { result: summary ?? 'masked', exitCode }
		}
		if (!exitStatusIsOwn(command)) return { result: 'masked', exitCode }
		// A non-zero exit the command's own answer (`grep` found nothing) is not a
		// failure, and not a pass either.
		if (facts.exitNote !== undefined && call.isError !== true) {
			return { result: 'unsettled', exitCode }
		}
		return { result: 'failed', exitCode }
	}

	/** The outcome, once, when the turn ends. `undefined` when the record is not whole. */
	async finish(): Promise<TurnOutcome | undefined> {
		if (this.unrecorded) return undefined
		if (this.settled !== undefined) return this.settled
		let endFingerprint: string | null = null
		if (this.started) endFingerprint = await this.detect()
		const outcome = this.compute(endFingerprint)
		this.settled = outcome
		return outcome
	}

	/**
	 * The record as it stands, on the calls basis, without asking the detector
	 * and without settling: the turn goes on and `finish` still answers once.
	 */
	peek(): TurnOutcome | undefined {
		if (this.unrecorded) return undefined
		return this.compute(null)
	}

	/**
	 * The record as it stands now, with the workspace asked once, and without
	 * settling: the turn may go on and `finish` still answers once at the end.
	 * Used by a host that wants the whole record before it lets a turn end. A
	 * record that is not whole is `undefined`, as in `finish`.
	 */
	async preview(): Promise<TurnOutcome | undefined> {
		if (this.unrecorded) return undefined
		if (this.settled !== undefined) return this.settled
		return this.compute(this.started ? await this.detect() : null)
	}

	private compute(endFingerprint: string | null): TurnOutcome {
		const workspace = this.started && this.startFingerprint !== null && endFingerprint !== null
		const moved = workspace && this.startFingerprint !== endFingerprint
		// A write tool that succeeded changed something, even a file the detector
		// cannot see (an ignored one). Counting it is the cautious direction.
		const changed = this.writes > 0 || moved
		// Without the workspace, a shell command or another tool that may have
		// changed files cannot be ruled out, so "nothing changed" is not said.
		const unseen = !workspace && this.couldHaveChangedUnseen

		const all = [...this.checks.values()]
		const freshOf = (check: CheckState): boolean | undefined => {
			if (check.afterWrite) return false
			if (workspace && check.fingerprint !== undefined) {
				return check.fingerprint === null ? undefined : check.fingerprint === endFingerprint
			}
			return check.afterUnknown ? undefined : true
		}
		const rows = all.map((check) => ({ check, fresh: freshOf(check) }))

		let verdict: TurnOutcomeVerdict
		const passes = rows.filter((row) => row.check.result === 'passed')
		if (rows.some((row) => row.check.result === 'failed')) verdict = 'failing'
		else if (!changed) verdict = unseen ? 'unknown' : 'unchanged'
		else if (rows.length === 0) verdict = 'unchecked'
		else if (passes.some((row) => row.fresh === true)) verdict = 'checked'
		else if (passes.length > 0 && passes.every((row) => row.fresh === false)) verdict = 'stale'
		else verdict = 'inconclusive'

		// A write tool whose path could not be read still changed something.
		const total = this.paths.size + this.extraPaths + this.pathless
		const kept = rows.slice(-OUTCOME_MAX_CHECKS)
		const checks: TurnOutcomeCheck[] = kept.map(({ check, fresh }) => ({
			command: check.command,
			step: check.step,
			result: check.result,
			...(check.exitCode !== undefined ? { exitCode: check.exitCode } : {}),
			...(fresh !== undefined ? { fresh } : {}),
		}))
		return {
			verdict,
			basis: workspace ? 'workspace' : 'calls',
			changes: {
				total,
				paths: [...this.paths].slice(0, OUTCOME_MAX_PATHS),
				outsideKnownTools: moved && this.writes === 0,
			},
			checks,
			...(rows.length > OUTCOME_MAX_CHECKS ? { checksTotal: rows.length } : {}),
		}
	}
}

function parseSnapshot(value: unknown): OutcomeLedgerSnapshot | undefined {
	if (typeof value !== 'object' || value === null) return undefined
	const snap = value as Record<string, unknown>
	if (snap.v !== SNAPSHOT_VERSION || typeof snap.started !== 'boolean') return undefined
	const start = snap.startFingerprint
	if (start !== null && typeof start !== 'string') return undefined
	if (!Array.isArray(snap.paths) || !snap.paths.every((p) => typeof p === 'string'))
		return undefined
	if (typeof snap.writes !== 'number' || !Number.isSafeInteger(snap.writes) || snap.writes < 0) {
		return undefined
	}
	if (snap.unseen !== undefined && typeof snap.unseen !== 'boolean') return undefined
	if (
		snap.pathless !== undefined &&
		(typeof snap.pathless !== 'number' || !Number.isSafeInteger(snap.pathless) || snap.pathless < 0)
	) {
		return undefined
	}
	if (
		snap.jobs !== undefined &&
		(!Array.isArray(snap.jobs) ||
			!snap.jobs.every(
				(j) =>
					Array.isArray(j) &&
					j.length === 2 &&
					typeof j[0] === 'string' &&
					typeof j[1] === 'string',
			))
	) {
		return undefined
	}
	if (!Array.isArray(snap.checks)) return undefined
	const results = new Set<string>(['passed', 'failed', 'masked', 'unsettled'])
	for (const raw of snap.checks) {
		if (typeof raw !== 'object' || raw === null) return undefined
		const c = raw as Record<string, unknown>
		if (
			typeof c.key !== 'string' ||
			typeof c.command !== 'string' ||
			typeof c.step !== 'number' ||
			typeof c.result !== 'string' ||
			!results.has(c.result) ||
			(c.exitCode !== undefined && typeof c.exitCode !== 'number') ||
			typeof c.afterWrite !== 'boolean' ||
			typeof c.afterUnknown !== 'boolean' ||
			(c.fingerprint !== null && typeof c.fingerprint !== 'string')
		) {
			return undefined
		}
	}
	return snap as unknown as OutcomeLedgerSnapshot
}
