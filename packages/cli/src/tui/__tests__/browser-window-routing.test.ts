import { describe, expect, it } from 'vitest'
import { browserWindowRouting } from '../agent.js'

describe('what the model is told about the person’s own browser window', () => {
	it('keeps the rule honest for each setting and never offers a reload as a way forward', () => {
		for (const setting of ['look', 'ask', 'act'] as const) {
			const text = browserWindowRouting(setting)
			expect(text, setting).toContain('desktop browser window that is already open')
			expect(text, setting).toContain('separate Namzu-managed browser profile')
			expect(text, setting).not.toMatch(/reload/i)
			expect(text, setting).toContain('Do not claim to have verified')
		}
	})

	it('look says look only and names the setting, the Namzu browser and guiding', () => {
		const text = browserWindowRouting('look')
		expect(text).toContain('Look at it only')
		expect(text).toContain('Browser windows in Settings')
		expect(text).toContain('Namzu browser profile')
		expect(text).toContain('guide them from screenshots')
	})

	it('ask names the three ways forward and the asks that stay', () => {
		const text = browserWindowRouting('ask')
		expect(text).toContain('select Allow for this conversation on the browser-window approval card')
		expect(text).toContain('A message in chat does not grant access')
		expect(text).toContain('Namzu browser profile, where they sign in once')
		expect(text).toContain('password field')
		expect(text).toContain('organisation-wide admin settings')
	})

	it('act still keeps the asks that stay', () => {
		const text = browserWindowRouting('act')
		expect(text).toContain('work in the open window directly when computer_use permits it')
		expect(text).toContain('accept terms')
	})
})
