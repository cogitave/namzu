import { describe, expect, it } from 'vitest'
import type { BrowserTabView } from '../shared/browser-pane.js'
import { decideBrowserLink, matchingPersonTab } from './browser-link-routing.js'

describe('decideBrowserLink', () => {
	const gestures = [
		{ ctrlKey: false, metaKey: false, button: 0 },
		{ ctrlKey: true, metaKey: false, button: 0 },
		{ ctrlKey: false, metaKey: true, button: 0 },
		{ ctrlKey: false, metaKey: false, button: 1 },
	]
	const routes = {
		pane: ['newTab', 'switchTab', 'external', 'switchTab'],
		system: ['external', 'external', 'external', 'external'],
	}
	it.each(gestures)('routes each setting, cap and match combination for %j', (click) => {
		const plain = click === gestures[0]
		const decisions = (enabled: boolean) =>
			[false, true].flatMap((atCap) =>
				[false, true].map((hasMatch) => decideBrowserLink(click, enabled, atCap, hasMatch)),
			)
		expect(decisions(true)).toEqual(plain ? routes.pane : routes.system)
		expect(decisions(false)).toEqual(plain ? routes.system : routes.pane)
	})
})

describe('matchingPersonTab', () => {
	const person: BrowserTabView = {
		id: 'person',
		title: 'Page',
		address: 'HTTPS://EXAMPLE.COM/page/?lang=tr#old',
		loading: false,
		canGoBack: false,
		canGoForward: false,
		owner: 'person',
	}
	const agent: BrowserTabView = { ...person, id: 'agent', owner: 'agent', control: 'person' }
	it('normalizes scheme and host case, trailing slashes and fragments, and skips agent tabs', () => {
		expect(matchingPersonTab([agent, person], 'https://example.com/page?lang=tr#new')).toBe(person)
		expect(matchingPersonTab([agent], person.address)).toBeUndefined()
	})
	it.each([
		'http://example.com/page?lang=tr',
		'https://example.com/Page?lang=tr',
		'https://example.com/page?lang=en',
		'file:///page',
		'invalid',
	])('keeps %s distinct', (url) => {
		expect(matchingPersonTab([person], url)).toBeUndefined()
	})
})
