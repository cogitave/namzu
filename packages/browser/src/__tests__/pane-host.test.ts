import type { BrowserContext } from 'playwright-core'
import { afterEach, expect, it, vi } from 'vitest'
import { LocalProvider } from '../context-providers.js'
import { PlaywrightBrowserHost } from '../host.js'

afterEach(() => {
	vi.restoreAllMocks()
	vi.useRealTimers()
})

function fakeContext() {
	const page = {
		evaluate: async () => undefined,
		on: vi.fn(),
		isClosed: () => false,
		title: async () => 'Blank',
		url: () => 'about:blank',
		goto: vi.fn(),
		waitForLoadState: vi.fn().mockResolvedValue(undefined),
		close: vi.fn(),
		context: () => context,
	}
	const context = {
		addInitScript: async () => undefined,
		browser: vi.fn(),
		newCDPSession: vi.fn(),
		on: vi.fn(),
		pages: () => [page],
		route: async () => undefined,
		setDefaultTimeout: vi.fn(),
		setDefaultNavigationTimeout: vi.fn(),
	}
	return { context, page }
}

it.each(['net::ERR_ABORTED', 'net::ERR_BLOCKED_BY_CLIENT', 'Timeout exceeded'])(
	'reports pane navigation failure (%s) even when the tab exists',
	async (reason) => {
		vi.useFakeTimers()
		const { context, page } = fakeContext()
		page.goto.mockRejectedValue(new Error(`page.goto: ${reason}`))
		const host = new PlaywrightBrowserHost({
			provider: {
				id: 'pane',
				open: async () => ({ context: context as unknown as BrowserContext, policy: 'external' }),
			},
		})
		const visit = host.observe({ action: 'navigate', url: 'https://example.test/' })
		await Promise.all([
			expect(visit).rejects.toThrow(`Could not open https://example.test/: page.goto: ${reason}`),
			vi.runAllTimersAsync(),
		])
		expect(page.waitForLoadState).not.toHaveBeenCalled()
	},
)

it('reads a navigation superseded by a redirect and a download as before', async () => {
	vi.useFakeTimers()
	for (const [reason, landed] of [
		['net::ERR_ABORTED', 'https://example.test/landed'],
		['Download is starting', 'about:blank'],
	] as const) {
		const { context, page } = fakeContext()
		let current = 'about:blank'
		page.url = () => current
		page.goto.mockImplementation(async () => {
			current = landed
			throw new Error(`page.goto: ${reason}`)
		})
		const host = new PlaywrightBrowserHost({
			provider: {
				id: 'pane',
				open: async () => ({ context: context as unknown as BrowserContext, policy: 'external' }),
			},
		})
		const after = vi
			.spyOn(host as unknown as { afterNavigation(): Promise<unknown> }, 'afterNavigation')
			.mockResolvedValue({ output: 'read' })
		const visit = host.observe({ action: 'navigate', url: 'https://example.test/' })
		await Promise.all([visit, vi.runAllTimersAsync()])
		expect(after).toHaveBeenCalledTimes(1)
	}
})

it('keeps the fallback note and reason on the first result from its own browser', async () => {
	vi.useFakeTimers()
	const { context } = fakeContext()
	const own = vi
		.spyOn(LocalProvider.prototype, 'open')
		.mockResolvedValue({ context: context as unknown as BrowserContext, policy: 'route' })
	const onPaneFallback = vi.fn()
	const host = new PlaywrightBrowserHost({
		platform: 'linux',
		env: {},
		engine: 'local',
		preferredProvider: {
			id: 'pane',
			open: async () => {
				throw Object.assign(new Error('No Browser pane window.'), { data: { code: 'no-window' } })
			},
		},
		onPaneFallback,
	})
	const first = await host.observe({ action: 'tabs', op: 'list' })
	expect(first).toMatchObject({
		message:
			'The Browser pane could not be used (No Browser pane window.), so Namzu opened its own browser.',
		paneFallback: { reason: 'no-window' },
	})
	expect(onPaneFallback).toHaveBeenCalledExactlyOnceWith({ stage: 'open', category: 'no-window' })
	expect(await host.observe({ action: 'tabs', op: 'list' })).not.toHaveProperty('paneFallback')
	expect(own).toHaveBeenCalledOnce()
})

it('surfaces a refused pane close immediately and lets the same tab close after hand-back', async () => {
	vi.useFakeTimers()
	const { context, page } = fakeContext()
	const refusal = new Error('The person has taken over this tab. (human-in-control)')
	const send = vi.fn().mockRejectedValueOnce(refusal).mockResolvedValueOnce({ success: true })
	const detach = vi.fn().mockResolvedValue(undefined)
	context.newCDPSession.mockResolvedValue({
		send: async () => ({ targetInfo: { targetId: 'frame' } }),
	})
	context.browser.mockReturnValue({
		newBrowserCDPSession: async () => ({ send, detach }),
		on: vi.fn(),
	})
	const host = new PlaywrightBrowserHost({
		provider: {
			id: 'pane',
			open: async () => ({ context: context as unknown as BrowserContext, policy: 'external' }),
		},
	})
	const close = { action: 'tabs', op: 'close', tab: 't1' } as const
	await expect(host.observe(close)).rejects.toBe(refusal)
	expect((await host.observe({ action: 'tabs', op: 'list' })).tabs).toHaveLength(1)
	expect((await host.observe(close)).tabs).toHaveLength(0)
	expect(send).toHaveBeenCalledTimes(2)
	expect(send).toHaveBeenCalledWith('Target.closeTarget', { targetId: 'frame' })
	expect(detach).toHaveBeenCalledTimes(2)
	expect(page.close).not.toHaveBeenCalled()
})
