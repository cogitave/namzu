import { afterEach, describe, expect, it } from 'vitest'
import { compactionConfigFor } from '../../tui/agent.js'
import {
	parseAutoCompactPercent,
	runAutoCompactCommand,
	setAutoCompactOverride,
} from './auto-compact-switch.js'

afterEach(() => setAutoCompactOverride({}))

describe('the percent trigger', () => {
	it.each([
		['70', 70],
		['70%', 70],
		[' 100 ', 100],
		['1', 1],
		['12.5', 12.5],
	])('reads %j as %d', (raw, value) => {
		expect(parseAutoCompactPercent(raw)).toBe(value)
	})

	it.each(['0', '101', '-5', 'abc', '', '7x'])('refuses %j', (raw) => {
		expect(parseAutoCompactPercent(raw)).toBeUndefined()
	})

	it('reaches the kernel as a fraction of the model window, whatever the window is', () => {
		expect(compactionConfigFor({ autoCompactPercent: 70 }).triggerThreshold).toBe(0.7)
		expect(compactionConfigFor({}).triggerThreshold).toBeUndefined()
	})
})

describe('the off switch', () => {
	it('reaches the kernel only when off', () => {
		expect(compactionConfigFor({ autoCompact: false }).autoCompact).toBe(false)
		expect(compactionConfigFor({ autoCompact: true }).autoCompact).toBeUndefined()
		expect(compactionConfigFor(undefined).autoCompact).toBeUndefined()
	})

	it('changes nothing else', () => {
		const { autoCompact, ...rest } = compactionConfigFor({ autoCompact: false })
		expect(autoCompact).toBe(false)
		expect(rest).toEqual(compactionConfigFor(undefined))
	})
})

describe('/autocompact for the running conversation', () => {
	const saved = { autoCompact: true }

	it('turns the switch off and on without touching the saved settings', () => {
		expect(runAutoCompactCommand(['off'], saved)).toContain('is off')
		expect(compactionConfigFor({}).autoCompact).toBe(false)
		expect(runAutoCompactCommand(['on'], saved)).toContain('is on')
		expect(compactionConfigFor({ autoCompact: false }).autoCompact).toBeUndefined()
	})

	it('outranks a saved off, and auto goes back to it', () => {
		runAutoCompactCommand(['on'], { autoCompact: false })
		expect(compactionConfigFor({ autoCompact: false }).autoCompact).toBeUndefined()
		runAutoCompactCommand(['auto'], { autoCompact: false })
		expect(compactionConfigFor({ autoCompact: false }).autoCompact).toBe(false)
	})

	it('takes a size, turns compaction on with it, and says what it reads', () => {
		expect(runAutoCompactCommand(['200k'], saved)).toContain('200,000 tokens')
		expect(compactionConfigFor({}).autoCompactWindowTokens).toBe(200_000)
		expect(runAutoCompactCommand(['50k'], saved)).toContain('100k minimum')
	})

	it('reports the state with no argument and refuses what it cannot read', () => {
		expect(runAutoCompactCommand([], { autoCompact: false })).toContain('is off')
		expect(runAutoCompactCommand([], { autoCompact: true, percent: 70 })).toContain('70%')
		expect(runAutoCompactCommand(['soon'], saved)).toContain('Usage: /autocompact')
		expect(runAutoCompactCommand(['off', 'on'], saved)).toContain('Usage: /autocompact')
		expect(compactionConfigFor({}).autoCompact).toBeUndefined()
	})
})
