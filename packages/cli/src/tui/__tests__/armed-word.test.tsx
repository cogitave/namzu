/**
 * An armed trigger word: a lavender word with one sweep, a bold lighter letter
 * moving across it with its neighbours bold. The sweep is a pure function of
 * elapsed time, so it is checked at fixed instants and never by waiting.
 */

import { createRequire } from 'node:module'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	ARMED_SWEEP_STEP_MS,
	ArmedWord,
	armedLetters,
	coloursDrawn,
	sweepHead,
} from '../ArmedWord.js'
import { setReducedMotion } from '../motion.js'
import { theme } from '../theme.js'
import { type Screen, renderToScreen } from './support/screen.js'

const inkRequire = createRequire(createRequire(import.meta.url).resolve('ink'))
const chalk = (await import(inkRequire.resolve('chalk'))).default as { level: number }
const originalColorLevel = chalk.level
beforeAll(() => {
	chalk.level = 3
})
afterAll(() => {
	chalk.level = originalColorLevel
})

describe('the sweep', () => {
	it('moves one letter per step and ends after the last letter', () => {
		expect(sweepHead(0, 9)).toBe(0)
		expect(sweepHead(ARMED_SWEEP_STEP_MS - 1, 9)).toBe(0)
		expect(sweepHead(ARMED_SWEEP_STEP_MS, 9)).toBe(1)
		expect(sweepHead(ARMED_SWEEP_STEP_MS * 8, 9)).toBe(8)
		expect(sweepHead(ARMED_SWEEP_STEP_MS * 9, 9)).toBeUndefined()
		expect(sweepHead(0, 0)).toBeUndefined()
	})

	it('puts the head on one letter, bold neighbours on the two beside it, the rest plain', () => {
		const parts = armedLetters('hypermode', 3).map((letter) => letter.part)
		expect(parts).toEqual(['rest', 'rest', 'edge', 'head', 'edge', 'rest', 'rest', 'rest', 'rest'])
		expect(armedLetters('hypermode', 0).map((letter) => letter.part)[1]).toBe('edge')
		expect(armedLetters('hypermode', undefined).every((letter) => letter.part === 'rest')).toBe(
			true,
		)
	})

	it('cuts a word into whole letters', () => {
		expect(armedLetters('çalış', 0).map((letter) => letter.char)).toEqual(['ç', 'a', 'l', 'ı', 'ş'])
	})

	it('draws lavender, with a head lighter than the word', () => {
		expect(theme.accent.trigger).toBe('ansi256(147)')
		expect(theme.accent.triggerHead).toBe('ansi256(189)')
		expect(theme.accent.trigger).not.toBe(theme.accent.hypermode)
	})
})

describe('where colour is refused', () => {
	it('says no for NO_COLOR, FORCE_COLOR=0 and a dumb terminal', () => {
		expect(coloursDrawn({})).toBe(true)
		expect(coloursDrawn({ NO_COLOR: '1' })).toBe(false)
		expect(coloursDrawn({ FORCE_COLOR: '0' })).toBe(false)
		expect(coloursDrawn({ TERM: 'dumb' })).toBe(false)
		expect(coloursDrawn({ NO_COLOR: '' })).toBe(true)
	})
})

let screen: Screen | undefined
beforeEach(() => setReducedMotion(true))
afterEach(async () => {
	await screen?.unmount()
	screen = undefined
	setReducedMotion(false)
	vi.unstubAllEnvs()
})

describe('the word on screen', () => {
	it('settles at once under reduced motion: static lavender, no bold, no underline', async () => {
		screen = await renderToScreen(<ArmedWord text="hypermode" />, { cols: 40, rows: 3 })
		const bytes = screen.writes().join('')
		expect(bytes).toContain('38;5;147mhypermode')
		expect(bytes).not.toContain('38;5;189')
		expect(bytes).not.toContain('\u001b[1m')
		expect(bytes).not.toContain('\u001b[4m')
	})

	it('is bold and underlined, with no colour, where colour is refused', async () => {
		vi.stubEnv('NO_COLOR', '1')
		screen = await renderToScreen(<ArmedWord text="hypermode" />, { cols: 40, rows: 3 })
		const bytes = screen.writes().join('')
		expect(bytes).not.toContain('38;5;147')
		expect(bytes).toContain('\u001b[1m')
		expect(bytes).toContain('\u001b[4m')
		expect(screen.viewport().join('\n')).toContain('hypermode')
	})
})
