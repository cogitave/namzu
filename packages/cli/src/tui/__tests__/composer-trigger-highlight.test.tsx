/**
 * The composer draws an armed trigger's words in the trigger colour (a
 * lavender) and nothing else; where colour is refused they are bold and
 * underlined: the highlight is cut from the draft before
 * unsafe characters are escaped for the terminal, so an escape sequence
 * earlier in the line cannot push it onto the wrong cells. The tag row sits
 * above the input, inside the frame, on one row, and says its state in words
 * even where colour is refused.
 */

import { createRequire } from 'node:module'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { Composer, type ComposerTriggerSettings } from '../Composer.js'
import { setReducedMotion } from '../motion.js'
import { compileRegistry } from '../triggers/registry.js'
import { type Screen, renderToScreen } from './support/screen.js'

const TRIGGERS: ComposerTriggerSettings = {
	registry: compileRegistry(),
	suggest: true,
	context: {
		permissionMode: 'prompt',
		sessionHypermode: false,
		effortMenu: true,
		agentTool: true,
		skillCreator: true,
		scheduleTool: true,
	},
	highestEffort: 'max',
}

// The test terminal is a colour TTY; the Vitest process itself usually is
// not. Colour is turned on on Ink's own Chalk instance, as the other colour
// checks do.
const inkRequire = createRequire(createRequire(import.meta.url).resolve('ink'))
const chalk = (await import(inkRequire.resolve('chalk'))).default as { level: number }
const originalColorLevel = chalk.level
beforeAll(() => {
	chalk.level = 3
})
afterAll(() => {
	chalk.level = originalColorLevel
})

let screen: Screen | undefined
afterEach(async () => {
	await screen?.unmount()
	screen = undefined
	vi.unstubAllEnvs()
})

async function typed(text: string, cols = 100, triggers: ComposerTriggerSettings = TRIGGERS) {
	screen = await renderToScreen(<Composer history={[]} onSubmit={vi.fn()} triggers={triggers} />, {
		cols,
		rows: 12,
	})
	for (const key of text) {
		screen.press(key)
		await screen.waitForRender()
	}
	return screen
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: matches terminal style codes.
const STYLE = '(?:\\u001b\\[[0-9;]*m)*'

describe('the highlight', () => {
	beforeEach(() => setReducedMotion(true))
	afterEach(() => setReducedMotion(false))

	it('styles only the keyword, in the lavender trigger colour', async () => {
		const mounted = await typed('hypermode fix it')
		const bytes = mounted.writes().join('')
		expect(bytes).toMatch(new RegExp(`38;5;147m${STYLE}hypermode`, 'u'))
		// No longer the sky blue, and nothing underlined while colour is drawn.
		expect(bytes).not.toMatch(/38;5;117m/u)
		expect(bytes).not.toMatch(new RegExp(`\\u001b\\[4m${STYLE}hypermode`, 'u'))
		// The rest of the line carries no trigger colour.
		expect(bytes).not.toMatch(new RegExp(`38;5;147m${STYLE}[^\\u001b]*fix`, 'u'))
	})

	it('lands on the keyword after an escaped control character', async () => {
		// U+202E is drawn as the six characters `\\u{202e}`; offsets into the
		// draft would put the colour on the wrong cells.
		const mounted = await typed('‮hypermode fix it')
		const input = mounted.viewport().find((row) => row.includes('fix it')) ?? ''
		expect(input).toContain('\\u{202e}hypermode fix it')
		const bytes = mounted.writes().join('')
		expect(bytes).toMatch(new RegExp(`38;5;147m${STYLE}hypermode${STYLE}`, 'u'))
		expect(bytes).not.toMatch(new RegExp(`38;5;147m${STYLE}\\\\u\\{202e\\}`, 'u'))
	})

	it('is bold and underlined where colour is refused', async () => {
		vi.stubEnv('NO_COLOR', '1')
		const mounted = await typed('hypermode fix it')
		const bytes = mounted.writes().join('')
		const run = new RegExp(`(${STYLE})hypermode`, 'u').exec(bytes)?.[1] ?? ''
		expect(run).toContain('\u001b[1m')
		expect(run).toContain('\u001b[4m')
		expect(run).not.toContain('38;5;147')
	})
})

describe('the tag row', () => {
	it('sits above the input and stays one row at 40 columns', async () => {
		const mounted = await typed('hypermode fix it', 40)
		const rows = mounted.viewport()
		const tag = rows.findIndex((row) => row.includes('Hypermode'))
		const input = rows.findIndex((row) => row.includes('fix it'))
		expect(tag).toBeGreaterThanOrEqual(0)
		expect(input).toBe(tag + 1)
	})

	it('says its state in words where colour is refused', async () => {
		vi.stubEnv('NO_COLOR', '1')
		const suggesting = {
			...TRIGGERS,
			registry: compileRegistry(undefined, { arming: { hypermode: 'suggest' } }),
		}
		const mounted = await typed('what is hypermode?', 100, suggesting)
		expect(mounted.viewport().join('\n')).toContain('Hypermode? · alt+w arms')
	})

	it('arms the word in the middle of a sentence, and Alt+W drops it', async () => {
		const mounted = await typed('please run hypermode on the parser module')
		expect(mounted.viewport().join('\n')).toContain('Hypermode · workflows requested')
		mounted.press('\u001bw')
		await mounted.waitForRender()
		expect(mounted.viewport().join('\n')).toContain('Hypermode (off) · alt+w restores')
	})

	it('drops and restores with Alt+W, and Backspace after the keyword drops it first', async () => {
		const mounted = await typed('hypermode fix it')
		mounted.press('\u001bw')
		await mounted.waitForRender()
		expect(mounted.viewport().join('\n')).toContain('Hypermode (off) · alt+w restores')
		mounted.press('\u001bw')
		await mounted.waitForRender()
		expect(mounted.viewport().join('\n')).toContain('Hypermode · workflows requested')

		await mounted.unmount()
		const again = await typed('hypermode')
		again.press('\u007f')
		await again.waitForRender()
		const text = again.viewport().join('\n')
		// Dropped, and not one character deleted.
		expect(text).toContain('Hypermode (off)')
		expect(text).toContain('hypermode▏')
	})
})
