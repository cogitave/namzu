import { stripVTControlCharacters } from 'node:util'

/**
 * The last line a background-job tool result ends with, written for the model:
 * `[job <id> is exited with code 0; next_offset 2010; the whole output is in <path>]`
 * or `[next_offset 2010; ...]`. It carries the cursor to read from next and the
 * path of a temp file, neither of which the person reading the transcript can use.
 */
const JOB_RESULT_FOOTER = /\n*\[(?:job \S+ is [^;\]\n]+; )?next_offset \d+[^\]\n]*\]\s*$/u

const JOB_TOOLS: ReadonlySet<string> = new Set(['job', 'wait_for_job'])

/** `Job <id> is killed.`: the answer to a stop, in the model's words. */
const JOB_STATUS_SENTENCE = /^Job \S+ is (\w+)\.$/gmu
/** `Job <id> has been running for 45s without finishing. It has not been stopped — call ...`. */
const JOB_STILL_RUNNING =
	/^Job \S+ (has been running for [^.\n]+ without finishing\.) (It has not been stopped) — [^\n]*$/gmu

/**
 * A job tool's result as the person is shown it: the output without the
 * model's cursor line, without colour codes, and the sentences that name the job by its id say
 * `The job` instead. The id is how the model finds the job again; the person
 * sees the command in the row above and has no use for it.
 */
export function withoutJobFooter(toolName: string, result: string): string {
	if (!JOB_TOOLS.has(toolName)) return result
	// The model reads a job's output as it was printed; this row draws it as plain text.
	return (
		stripVTControlCharacters(result)
			// biome-ignore lint/suspicious/noControlCharactersInRegex: a lone escape byte has no sequence to belong to
			.replace(/\u001b/gu, '')
			.replace(JOB_RESULT_FOOTER, '')
			.replace(JOB_STILL_RUNNING, 'The job $1 $2.')
			.replace(JOB_STATUS_SENTENCE, (_whole, status: string) =>
				status === 'killed' ? 'The job was stopped.' : `The job is ${status}.`,
			)
	)
}
