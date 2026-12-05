import { type Formatter, createFormatter } from '../output/index.js'
import { scriptText } from '../tui/terminal-display.js'
import type { Pal } from './store.js'

/** Keep the machine output shape while rendering a readable terminal response. */
export function palOutput(formatter: Formatter, json: boolean) {
	const output = json ? createFormatter('json', { quiet: false }) : formatter
	return {
		error: (value: { message: string }) => output.error(value),
		print: <T>(value: T, text: (value: T) => string) =>
			output.print(output.name === 'text' ? text(value) : value),
	}
}

export function palHeading(pal: Pal): string {
	return `${scriptText(pal.name)} · ${pal.paused ? 'paused' : 'active'} · ${pal.id}`
}

export function palDetails(pal: Pal): string {
	return [
		palHeading(pal),
		`Revision ${pal.revision}`,
		`Model ${pal.model ? scriptText(`${pal.model.provider}/${pal.model.model}`) : 'default'}`,
		...(pal.appearance ? [`Appearance ${pal.appearance.character}/${pal.appearance.color}`] : []),
		...(pal.purpose ? [`Purpose ${scriptText(pal.purpose)}`] : []),
		`Workspace ${scriptText(pal.workspace)}`,
	].join('\n')
}
