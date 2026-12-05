import { describe, expect, it } from 'vitest'
import { CODE_THEMES, codeThemeIds } from './code-themes.js'
import { catalogueEntry } from './settings-catalogue.js'

describe('the code colour sets', () => {
	it('maps the default choice for each appearance', () => {
		expect(codeThemeIds('default', 'default')).toMatchObject({
			light: 'namzu-default-light',
			dark: 'pierre-dark',
		})
	})

	it('falls back to the default for an unknown or missing choice', () => {
		expect(codeThemeIds(undefined, 'nope')).toMatchObject({
			lightKey: 'default',
			darkKey: 'default',
		})
	})

	it('is the list the two catalogue rows offer, labelled in plain words', () => {
		for (const id of ['code-theme-light', 'code-theme-dark']) {
			const control = catalogueEntry(id).control as unknown as {
				options: { value: string; label: string }[]
			}
			expect(control.options.map((option) => option.label)).toEqual([
				'Default',
				'Soft',
				'Vivid',
				'High contrast',
				'Warm',
			])
			expect(control.options.map((option) => option.value)).toEqual(CODE_THEMES.map((t) => t.value))
		}
	})
})
