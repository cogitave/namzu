import { expect, it } from 'vitest'
import { pickWindowTarget } from './window-target.js'

const windowStub = (destroyed = false, minimized = false) => ({
	isDestroyed: () => destroyed,
	isMinimized: () => minimized,
})

it('returns no target when no window is open', () => {
	expect(pickWindowTarget([], new Map(), [])).toBeUndefined()
})

it('selects a minimized window when it is the only live window', () => {
	const minimized = windowStub(false, true)
	expect(pickWindowTarget([['minimized', minimized]], new Map(), [])).toBe(minimized)
})

it('uses focus history ahead of registry order and skips destroyed or pending windows', () => {
	const first = windowStub()
	const recent = windowStub()
	const windows = [
		['first', first],
		['recent', recent],
		['pending', windowStub()],
		['destroyed', windowStub(true)],
	] as const
	const focusOrder = new Map([
		['first', 1],
		['recent', 2],
		['pending', 3],
		['destroyed', 4],
	])
	expect(pickWindowTarget(windows, focusOrder, ['pending'])).toBe(recent)
	expect(pickWindowTarget(windows, new Map(), ['pending'])).toBe(first)
	expect(pickWindowTarget(windows.slice(2), focusOrder, ['pending'])).toBeUndefined()
})
