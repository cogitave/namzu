import { expect, it, vi } from 'vitest'
import { PlaywrightBrowserHost } from '../host.js'

it('hands off a rejected HTTP authentication navigation using the requested address', async () => {
	const host = new PlaywrightBrowserHost({ env: {}, platform: 'linux', profile: 'test' })
	const url = 'https://protected.test/private?token=hidden'
	const page = {
		url: () => 'https://previous.test/',
		goto: vi
			.fn()
			.mockRejectedValue(new Error(`page.goto: net::ERR_INVALID_AUTH_CREDENTIALS at ${url}`)),
		isClosed: () => false,
		evaluate: async () => Number.MAX_SAFE_INTEGER,
	}
	const tab = {
		page,
		inflight: new Set(),
		lastNetworkAt: 0,
		mainDocumentResponses: 0,
		mainFrameCommits: 0,
	} as unknown as Parameters<PlaywrightBrowserHost['navigate']>[0]
	host['context'] = {} as NonNullable<PlaywrightBrowserHost['context']>
	host['tabs'].set('t1', tab)
	host['activeTabId'] = 't1'

	await expect(host.observe({ action: 'navigate', url })).rejects.toMatchObject({
		code: 'browser_human_required',
		reason: 'http-auth',
		origin: 'https://protected.test',
		profile: 'test',
		loginCommand: 'namzu browser login test https://protected.test/private',
	})
})
