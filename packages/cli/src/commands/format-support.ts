import type { FormatName } from '../output/formatter.js'

/** Commands whose only successful output is a terminal screen or text session view. */
const TEXT_ONLY: Readonly<Record<string, string>> = {
	agents: 'It opens a screen.',
	resume: 'It opens the interactive session.',
	watch: 'It follows a session as text.',
	workspaces: 'It opens a terminal screen.',
}

/** The refusal for `name` under an explicit `--format`, or undefined when the command can honour it. */
export function formatRefusal(name: string, format: FormatName | undefined): string | undefined {
	if (format === undefined || format === 'text') return undefined
	const why = Object.hasOwn(TEXT_ONLY, name) ? TEXT_ONLY[name] : undefined
	if (why === undefined) return undefined
	return `namzu ${name} does not support --format ${format}. ${why} Run it without --format, or use a command that prints data, such as \`namzu state\` or \`namzu doctor\`.`
}
