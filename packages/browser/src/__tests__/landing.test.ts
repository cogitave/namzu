import { describe, expect, it, vi } from 'vitest'
import { PlaywrightBrowserHost } from '../host.js'

function setup() {
	const host = new PlaywrightBrowserHost({
		env: {},
		platform: 'linux',
		sites: { 'https://allowed.test': 'act' },
	})
	let url = 'about:blank'
	const page = {
		url: () => url,
		goto: vi.fn(async (target: string) => {
			url = target
		}),
	}
	const tab = { id: 't1', page } as unknown as Parameters<PlaywrightBrowserHost['checkLanding']>[0]
	return {
		page,
		landOn(target: string) {
			url = target
			host['checkLanding'](tab)
		},
		async result() {
			await Promise.all(host['blanking'])
			return host['result']({})
		},
	}
}

describe('landing notices', () => {
	it.each([1, 2])('clears %i error-page landings without leaving a notice', async (count) => {
		const { page, landOn, result } = setup()
		for (let attempt = 0; attempt < count; attempt += 1) {
			landOn('chrome-error://chromewebdata/')
			expect(page.url()).toBe('about:blank')
		}
		expect(page.goto).toHaveBeenCalledTimes(count)

		landOn('https://allowed.test/')
		expect((await result()).message).toBeUndefined()
	})

	it('reports identical policy clearances once', async () => {
		const { landOn, result } = setup()
		landOn('https://unapproved.test/first')
		landOn('https://unapproved.test/second')

		const { message } = await result()
		expect(message).toContain('https://unapproved.test')
		expect(message?.match(/It was cleared to about:blank\./g)).toHaveLength(1)
	})
})
