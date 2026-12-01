import { createRequire } from 'node:module'

import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'

import { ColouredText } from '../ColouredText.js'
import { Transcript } from '../Transcript.js'
import type { ShellOutput } from '../shell-cell.js'
import { messageScrollRows, scrollTextWidth } from '../transcript-scroll.js'
import type { TranscriptMessage } from '../types.js'
import { type Screen, renderToScreen } from './support/screen.js'

// The suite may run where the renderer's colour library reports no colour (a
// CI variable turns it off); the colours are the thing under test, so ask for them.
const inkRequire = createRequire(createRequire(import.meta.url).resolve('ink'))
const chalk = (await import(inkRequire.resolve('chalk'))).default as { level: number }
const originalLevel = chalk.level
beforeAll(() => {
	chalk.level = 3
})
afterAll(() => {
	chalk.level = originalLevel
})

const screens: Screen[] = []
afterEach(async () => {
	for (const screen of screens.splice(0)) await screen.unmount()
})

const stdout = ['\u001b[32m✓\u001b[39m adds two numbers', '\u001b[31m✗\u001b[39m fails']
const shell: ShellOutput = { stdout, stderr: [], failed: false }
const message: TranscriptMessage = {
	id: 'colour',
	role: 'tool',
	content: 'Bash(run tests)',
	glyph: '●',
	glyphColor: '#00ff00',
	detail: ['✓ adds two numbers', '✗ fails'],
	detailRef: 1,
	shell,
}

/** The foreground of the first cell of the row whose text holds `mark`. */
function fgOf(screen: Screen, mark: string): string {
	const rows = screen.viewport()
	const at = rows.findIndex((row) => row.includes(mark))
	expect(at, `a row holding ${mark}`).toBeGreaterThanOrEqual(0)
	return screen.cell(at, (rows[at] as string).indexOf(mark)).fg
}

async function draw(node: React.ReactElement, cols: number): Promise<Screen> {
	const screen = await renderToScreen(node, { cols, rows: 30 })
	screens.push(screen)
	await screen.waitForRender()
	return screen
}

for (const cols of [120, 40]) {
	it(`draws the finished row's output in its own colours at ${cols} columns`, async () => {
		const screen = await draw(
			<Transcript messages={[message]} pending={null} state="idle" settled={0} resetKey={0} />,
			cols,
		)
		expect(screen.viewport().join('\n')).not.toContain('u{001b}')
		expect(fgOf(screen, '✓')).toBe('palette:2')
		expect(fgOf(screen, '✗')).toBe('palette:1')
	})

	it(`draws a running line (the live tail) in its colours at ${cols} columns`, async () => {
		const screen = await draw(
			<ColouredText text={stdout.join(' ')} color="gray" wrap="truncate-end" />,
			cols,
		)
		expect(fgOf(screen, '✓')).toBe('palette:2')
		expect(fgOf(screen, '✗')).toBe('palette:1')
	})

	it(`hands the scroll view the colour as spans, never as escape text at ${cols} columns`, () => {
		const { rows } = messageScrollRows(message, false, scrollTextWidth(cols))
		const body = rows.filter((row) => row.text.includes('✓') || row.text.includes('✗'))
		expect(body).toHaveLength(2)
		for (const row of rows) {
			expect(row.text).not.toContain('u{001b}')
			expect(row.text).not.toContain('\u001b')
		}
		const colourOf = (mark: string) =>
			body.find((row) => row.text.includes(mark))?.spans?.find((span) => span.text === mark)?.color
		expect(colourOf('✓')).toBe('green')
		expect(colourOf('✗')).toBe('red')
	})
}
