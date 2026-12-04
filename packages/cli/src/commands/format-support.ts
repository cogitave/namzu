import type { FormatName } from '../output/formatter.js'

/**
 * Top-level commands that print only text, or whose output is their own and
 * not the global `--format`: with `--format json` or `yaml` they would print
 * text and exit 0, which a script parsing the output reads as a broken reply.
 * They are refused instead, with the spelling that does work where one exists.
 */
const TEXT_ONLY: Readonly<Record<string, string>> = {
	acp: 'It speaks the agent-client protocol on stdio.',
	agents: 'It opens a screen.',
	computer: 'It prints a setup note.',
	drain: 'It continues a turn and prints no report.',
	eval: 'It prints its own report; see `namzu eval --help`.',
	exec: 'Use `namzu exec --json` or `--output-format json`.',
	extension: 'It prints text.',
	github: 'It installs workflow files and prints text.',
	learn: 'It prints text.',
	resume: 'It opens the interactive session.',
	send: 'It prints a note, not a report.',
	serve: 'It prints a note.',
	watch: 'It follows a session as text.',
	workspaces: 'It opens a terminal screen.',
}

/** The refusal for `name` under an explicit `--format`, or undefined when the command can honour it. */
export function formatRefusal(name: string, format: FormatName | undefined): string | undefined {
	if (format === undefined || format === 'text') return undefined
	const why = TEXT_ONLY[name]
	if (why === undefined) return undefined
	return `namzu ${name} does not support --format ${format}. ${why} Run it without --format, or use a command that prints data, such as \`namzu state\` or \`namzu doctor\`.`
}
