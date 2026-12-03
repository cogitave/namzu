/**
 * `!command` — the operator's own shell command, run without the model.
 *
 * What other coding agents call bash mode: a line that starts with `!` is
 * not a prompt, it is a command the operator wants run right now, with the
 * output in the transcript where the model will see it on the next turn.
 * It runs on the host with the operator's authority, exactly as typing it
 * in another terminal would — so it is not the model's `bash`, it does not
 * pass the authorization gate, and it does not enter the sandbox. That is
 * the point: the operator is not a tool call.
 *
 * Bounded all the same. A command that does not end within the cap is
 * killed with its process group, and output is cut at a size the
 * transcript can hold.
 */

import { execHostShell, hostCommandShell } from '@namzu/sdk'

export const SHELL_ESCAPE_TIMEOUT_MS = 60_000
export const SHELL_ESCAPE_MAX_OUTPUT_CHARS = 20_000

export interface ShellEscapeResult {
	readonly output: string
	readonly exitCode: number | null
	readonly timedOut: boolean
	readonly truncated: boolean
	readonly durationMs: number
	/** The operator stopped it (the signal fired); nothing about it is worth a turn. */
	readonly interrupted?: boolean
}

/** The command behind a `!` line, or null when the line is not one. */
export function shellEscapeCommand(line: string): string | null {
	if (!line.startsWith('!')) return null
	const command = line.slice(1).trim()
	return command.length > 0 ? command : null
}

export async function runShellEscape(
	command: string,
	options: {
		readonly cwd: string
		readonly timeoutMs?: number
		readonly signal?: AbortSignal
	},
): Promise<ShellEscapeResult> {
	const startedAt = Date.now()
	let output = ''
	let truncated = false
	const append = (data: string) => {
		if (truncated) return
		output += data
		if (output.length > SHELL_ESCAPE_MAX_OUTPUT_CHARS) {
			output = output.slice(0, SHELL_ESCAPE_MAX_OUTPUT_CHARS)
			truncated = true
		}
	}
	let exitCode: number | null = 0
	let timedOut = false
	try {
		await execHostShell(command, {
			cwd: options.cwd,
			env: process.env,
			timeout: options.timeoutMs ?? SHELL_ESCAPE_TIMEOUT_MS,
			maxBuffer: SHELL_ESCAPE_MAX_OUTPUT_CHARS * 4,
			// The shell the model's own `bash` tool runs in, so a line behaves the same
			// typed after `!` as it does when the model runs it: bash where the machine
			// has it (arrays, `[[ ]]`, process substitution work), the POSIX shell where
			// it does not, and on Windows Git Bash, or cmd without it.
			shell: hostCommandShell(),
			signal: options.signal,
			onOutput: ({ data }) => append(data),
		})
	} catch (error) {
		const failure = error as Error & {
			code?: number | string
			timedOut?: boolean
			stdoutTruncated?: boolean
			stderrTruncated?: boolean
		}
		exitCode = options.signal?.aborted
			? null
			: typeof failure.code === 'number'
				? failure.code
				: null
		timedOut = failure.timedOut === true
		truncated ||= failure.stdoutTruncated === true || failure.stderrTruncated === true
		// A spawn failure otherwise looks like an empty command result.
		if (!output && !timedOut && !options.signal?.aborted) append(failure.message)
	}
	return {
		output,
		exitCode,
		timedOut,
		truncated,
		durationMs: Date.now() - startedAt,
		...(options.signal?.aborted ? { interrupted: true } : {}),
	}
}

/**
 * What the model is told on its next turn. The operator ran this with their
 * own hands; the model did not see it happen, and a `!` line that left no
 * trace for the model would be a command the operator has to repeat in
 * prose. Cut to a size a system block can carry.
 */
export function describeShellEscapeForModel(command: string, result: ShellEscapeResult): string {
	const body = result.output.replace(/\n$/u, '')
	const cut =
		body.length > SHELL_ESCAPE_MODEL_CHARS
			? `${body.slice(0, SHELL_ESCAPE_MODEL_CHARS)}\n… (output cut)`
			: body
	return `$ ${command}\n${cut.length > 0 ? `${cut}\n` : ''}(${shellEscapeState(result)})`
}

export const SHELL_ESCAPE_MODEL_CHARS = 8_000

/** How a `!` command ended, in words: `exit 0`, `exit 2`, `killed after 30s`, with `output cut` when shortened. */
function shellEscapeState(result: ShellEscapeResult): string {
	const state = result.interrupted
		? 'stopped'
		: result.timedOut
			? `killed after ${Math.round((result.durationMs ?? 0) / 1000)}s`
			: result.exitCode === 0
				? 'exit 0'
				: `exit ${result.exitCode ?? '?'}`
	return `${state}${result.truncated ? ' · output cut' : ''}`
}

const SHELL_ROW_COMMAND_CHARS = 60

/**
 * The transcript row for a finished `!` command: `ls finished (exit 0, output
 * shortened)`, `make failed (exit 2)`, `sleep 99 was stopped after 30s`.
 */
export function describeShellEscape(command: string, result: ShellEscapeResult): string {
	const flat = command.trim().split('\n')[0]?.replace(/\s+/gu, ' ') ?? ''
	const label =
		flat.length > SHELL_ROW_COMMAND_CHARS ? `${flat.slice(0, SHELL_ROW_COMMAND_CHARS - 1)}…` : flat
	const shortened = result.truncated ? ', output shortened' : ''
	if (result.interrupted)
		return `${label} was stopped${shortened ? ` (${shortened.slice(2)})` : ''}`
	if (result.timedOut) {
		return `${label} was stopped after ${Math.round((result.durationMs ?? 0) / 1000)}s${shortened ? ` (${shortened.slice(2)})` : ''}`
	}
	if (result.exitCode === 0) return `${label} finished (exit 0${shortened})`
	return `${label} failed (exit ${result.exitCode ?? '?'}${shortened})`
}

/**
 * Text that could close or forge one of the record's own tags is defused: a
 * backslash goes after the `<`, whatever the case and however it is spaced
 * (`</shell-output>`, `</SHELL-Output>`, `< / shell-exit>`).
 */
function defuseShellTags(text: string): string {
	return text.replace(/<(\s*\/?\s*shell-)/giu, '<\\$1')
}

/** The inverse of {@link defuseShellTags}, for reading a recorded command back. */
function restoreShellTags(text: string): string {
	return text.replace(/<\\(\s*\/?\s*shell-)/giu, '<$1')
}

/** The longest command a record carries; the rest of the 8,000 characters is for the output. */
const SHELL_RECORD_COMMAND_CHARS = 1_000
const SHELL_RECORD_CUT_NOTE = '\n… (output cut)'

/**
 * The `!` command as part of the conversation: what was run, what it printed
 * and how it ended, as one message. Unlike the one-turn context block, this is
 * a message, so it is in the history of every later request and comes back on
 * a resume. The whole record, tags included, stays within
 * {@link SHELL_ESCAPE_MODEL_CHARS}: the command is shortened first, then the
 * output takes what is left.
 */
export function shellEscapeRecord(command: string, result: ShellEscapeResult): string {
	const shortCommand =
		command.length > SHELL_RECORD_COMMAND_CHARS
			? `${command.slice(0, SHELL_RECORD_COMMAND_CHARS - 1)}…`
			: command
	const input = `<shell-input>${defuseShellTags(shortCommand)}</shell-input>`
	// Sized with the longest exit line, so a cut never needs more room than was kept.
	const exitLine = (state: ShellEscapeResult) =>
		`<shell-exit>${shellEscapeState(state)}</shell-exit>`
	const frame = `${input}\n<shell-output></shell-output>\n${exitLine({ ...result, truncated: true })}`
	const room = Math.max(0, SHELL_ESCAPE_MODEL_CHARS - frame.length)
	const body = defuseShellTags(result.output.replace(/\n$/u, ''))
	const cut = body.length > room
	const shown = cut
		? `${body.slice(0, Math.max(0, room - SHELL_RECORD_CUT_NOTE.length))}${SHELL_RECORD_CUT_NOTE}`
		: body
	return [
		input,
		`<shell-output>${shown}</shell-output>`,
		exitLine(cut ? { ...result, truncated: true } : result),
	].join('\n')
}

/** What a recorded `!` command holds, read back from its message. */
export interface ShellRecordParts {
	readonly command: string
	readonly output: string
	/** The result as the operator's row draws it. */
	readonly result: ShellEscapeResult
}

const SHELL_RECORD_SHAPE =
	/^<shell-input>([\s\S]*)<\/shell-input>\n<shell-output>([\s\S]*)<\/shell-output>\n<shell-exit>([^\n]*)<\/shell-exit>$/u

/** The parts of a `!` command's record, or `undefined` when the text is not one. */
export function parseShellRecord(content: string): ShellRecordParts | undefined {
	const match = SHELL_RECORD_SHAPE.exec(content)
	if (!match) return undefined
	const [, command = '', output = '', state = ''] = match
	const head = state.split(' · ')[0] ?? ''
	const killed = /^killed after (\d+)s$/u.exec(head)
	const exit = /^exit (\d+)$/u.exec(head)
	return {
		command: restoreShellTags(command),
		output: restoreShellTags(output),
		result: {
			output: output.length > 0 ? `${restoreShellTags(output)}\n` : '',
			exitCode: exit ? Number(exit[1]) : null,
			timedOut: killed !== null,
			truncated: state.includes('output cut'),
			durationMs: killed ? Number(killed[1]) * 1000 : 0,
			...(head === 'stopped' ? { interrupted: true as const } : {}),
		},
	}
}

/**
 * Whether a finished `!` command starts a model turn by itself. On by
 * default (`tui.respondToShellCommands`); never for a command the operator
 * stopped. A turn that is already running is not a reason to skip: the record
 * waits in the queue and goes out when the reply ends.
 */
export function shellEscapeStartsTurn(result: ShellEscapeResult, enabled: boolean): boolean {
	return enabled && result.interrupted !== true
}
