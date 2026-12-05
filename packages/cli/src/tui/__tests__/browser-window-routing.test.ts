import { describe, expect, it } from 'vitest'
import { browserWindowRouting } from '../agent.js'

describe('what the model is told about the person’s own browser window', () => {
	it('keeps the same window as the target in every setting and never offers a reload', () => {
		for (const setting of ['look', 'ask', 'act'] as const) {
			const text = browserWindowRouting(setting)
			expect(text, setting).toContain('Keep the desktop browser window that is already open')
			expect(text, setting).toContain('Keep that window ID')
			expect(text, setting).toContain('Say which route you use')
			expect(text, setting).not.toMatch(/reload/i)
			expect(text, setting).not.toContain('Do not claim to have verified')
			expect(text, setting).not.toContain('Never click links')
		}
	})

	it('names the browser connection only when the session has one, and never treats a tab list as a match', () => {
		expect(browserWindowRouting('ask', true)).toContain(
			'Prefer the browser tool when the connection is confirmed for that window',
		)
		expect(browserWindowRouting('ask', true)).toContain(
			'A tab list alone does not establish a match',
		)
		const without = browserWindowRouting('ask', false)
		expect(without).toContain('no browser-tool connection configured')
		expect(without).toContain('separate targets')
	})

	it('ask acts in the same window through computer use and does not stop at the browser tool', () => {
		const text = browserWindowRouting('ask')
		expect(text).toContain('attempt the requested action in the same window using computer_use')
		expect(text).toContain('A message in chat does not grant access')
		expect(text).toContain('organisation-wide admin settings')
		expect(text).toContain('The person types passwords themselves')
		expect(text).not.toContain('Settings')
	})

	it('look only observes, and act works in the window directly', () => {
		expect(browserWindowRouting('look')).toContain('can observe the window')
		expect(browserWindowRouting('act')).toContain(
			'work in the open window directly when computer_use permits it',
		)
	})
})
