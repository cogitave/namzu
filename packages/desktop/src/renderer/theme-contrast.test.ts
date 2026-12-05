import { readFileSync } from 'node:fs'
import { getSharedHighlighter } from '@pierre/diffs'
import { describe, expect, it } from 'vitest'

import { codePrefsOf } from './code-prefs.js'

const css = readFileSync(new URL('./theme.css', import.meta.url), 'utf8')
const dark = css.slice(css.indexOf('\n.dark {'))

function token(name: string, theme = dark): string {
	const match = new RegExp(`${name}: (#[0-9a-f]{6});`).exec(theme)
	if (!match?.[1]) throw new Error(`missing theme token ${name}`)
	return match[1]
}
function luminance(hex: string): number {
	const [r, g, b] = [1, 3, 5].map((i) => {
		const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
	}) as [number, number, number]
	return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function ratio(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
	return (hi + 0.05) / (lo + 0.05)
}

describe('dark muted text contrast', () => {
	// The composer sits on --surface-raised; transcript on --background; popovers on --popover.
	const surfaces = ['--background', '--surface', '--popover', '--surface-raised', '--muted']
	for (const name of ['--muted-foreground', '--placeholder', '--icon-muted', '--secondary-label']) {
		it(`${name} reads at 4.5:1 on every dark surface`, () => {
			for (const surface of surfaces) {
				expect(ratio(token(name), token(surface))).toBeGreaterThanOrEqual(4.5)
			}
		})
	}
})

describe('light theme contrast', () => {
	const light = css.slice(css.indexOf('\n:root {'), css.indexOf('\n.dark {'))
	const motion = readFileSync(new URL('./transcript-motion.css', import.meta.url), 'utf8')
	const elapsed = motion.match(
		/\.activity-trigger\[data-sentence\] \.turn-activity-elapsed \{([^}]+)\}/,
	)?.[1]

	it('draws finished activity time in readable secondary text', () => {
		expect(elapsed).toContain('color: var(--muted-foreground);')
		expect(
			ratio(token('--muted-foreground', light), token('--background', light)),
		).toBeGreaterThanOrEqual(4.5)
	})

	it('inherits the finished activity sentence typography', () => {
		expect(elapsed).toContain('font-size: inherit;')
		expect(elapsed).toContain('line-height: inherit;')
	})

	it('keeps the default light syntax palette readable on plain and tinted code rows', async () => {
		const theme = codePrefsOf({}).light
		const highlighter = await getSharedHighlighter({ themes: [theme], langs: [] })
		const { bg, fg, settings } = highlighter.getTheme(theme)
		const colours = new Set([fg, ...settings.map((rule) => rule.settings.foreground)])
		// Test the full-strength 50% tint targets as well as the plain surface. Rendered
		// diff rows mix these targets back toward the code background.
		for (const surface of [bg, '#82cbb4', '#f7a2a2']) {
			for (const colour of colours) {
				if (colour)
					expect(ratio(colour, surface), `${colour} on ${surface}`).toBeGreaterThanOrEqual(4.5)
			}
		}
	})
})
