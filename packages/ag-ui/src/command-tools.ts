/**
 * The tools whose result is a command's output as it was printed, escape codes
 * included. Only these results are read as terminal text; any other tool's
 * result (a file read, a search) is sent as it is, so a lone carriage return
 * in a file is not taken for a redraw.
 */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(['bash', 'job', 'wait_for_job', 'run_code'])

export function isCommandTool(name: string): boolean {
	return COMMAND_TOOLS.has(name)
}
