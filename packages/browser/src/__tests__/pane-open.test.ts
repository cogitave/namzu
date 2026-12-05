import { type Browser, type ConnectOverCDPTransport, chromium } from 'playwright-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlaywrightBrowserHost } from '../host.js'
import type { PaneChannel } from '../pane-channel.js'
import { createPaneProvider } from '../pane-provider.js'

const targetUrl = 'https://example.test/device/success'

function fakePage(initial: string) {
	let url = initial
	const frame = {}
	return {
		url: () => url,
		isClosed: () => false,
		title: async () => 'Page',
		on: vi.fn(),
		frames: () => [frame],
		mainFrame: () => frame,
		evaluate: async (fn: { name: string }) => {
			if (fn.name === 'msSinceLastChange') return 1000
			if (fn.name === 'countCredentialFields') return { passwordFields: 0, oneTimeCodeFields: 0 }
			return false
		},
		waitForLoadState: async () => undefined,
		bringToFront: vi.fn(async () => undefined),
		goto: vi.fn(async (next: string) => {
			url = next
		}),
	}
}

function hostWith(secondUrl?: string) {
	const first = fakePage('about:blank')
	const second = fakePage(secondUrl ?? 'about:blank')
	const stop = () => () => undefined
	const channel: PaneChannel = {
		listTabs: async () => [],
		cdp: async () => ({}),
		onClose: stop,
		onEvent: stop,
		onTabAdded: stop,
		onTabClosed: stop,
		close: async () => undefined,
	}
	const context = {
		pages: () => (secondUrl === undefined ? [] : [first, second]),
		newPage: vi.fn(),
		setDefaultTimeout: vi.fn(),
		setDefaultNavigationTimeout: vi.fn(),
		addInitScript: async () => undefined,
		on: vi.fn(),
		browser: () => undefined,
		route: async () => undefined,
	}
	vi.spyOn(chromium, 'connectOverCDP').mockImplementation(async (endpoint) => {
		const transport = endpoint as unknown as ConnectOverCDPTransport
		context.newPage.mockImplementation(
			() =>
				new Promise((resolve, reject) => {
					transport.onmessage = (message) => {
						const reply = message as { error?: { message: string }; result?: unknown }
						if (reply.error) reject(new Error(reply.error.message))
						else resolve(reply.result)
					}
					transport.send({ id: 1, method: 'Target.createTarget', params: { url: 'about:blank' } })
				}),
		)
		return {
			contexts: () => [context],
			close: async () => transport.close(),
		} as unknown as Browser
	})
	const host = new PlaywrightBrowserHost({
		preferredProvider: createPaneProvider(channel),
		sites: { 'https://example.test': 'act' },
	})
	return { host, first, second, newPage: context.newPage }
}

afterEach(() => {
	vi.useRealTimers()
	vi.restoreAllMocks()
})

describe('opening a URL in a pane without tab creation', () => {
	it('asks the user to open a tab when the pane is empty', async () => {
		const { host, newPage } = hostWith()
		try {
			await expect(host.observe({ action: 'tabs', op: 'new', url: targetUrl })).rejects.toThrow(
				'Open a tab in the Browser pane first.',
			)
			expect(newPage).not.toHaveBeenCalled()
		} finally {
			await host.dispose()
		}
	})

	it('navigates the selected pane tab when the URL is not open', async () => {
		vi.useFakeTimers()
		const { host, first, second, newPage } = hostWith('about:blank')
		try {
			await host.observe({ action: 'tabs', op: 'select', tab: 't2' })
			const opened = host.observe({ action: 'tabs', op: 'new', url: targetUrl })
			const [result] = await Promise.all([opened, vi.runAllTimersAsync()])
			expect(result.page).toMatchObject({ url: targetUrl, tab: 't2' })
			expect(second.goto).toHaveBeenCalledWith(targetUrl, { waitUntil: 'domcontentloaded' })
			expect(first.goto).not.toHaveBeenCalled()
			expect(newPage).not.toHaveBeenCalled()
		} finally {
			await host.dispose()
		}
	})

	it.each(['navigate', 'tabs'] as const)(
		'selects a matching tab for %s without reloading it',
		async (action) => {
			vi.useFakeTimers()
			const { host, first, second, newPage } = hostWith(targetUrl)
			try {
				const opened = host.observe(
					action === 'navigate'
						? { action, url: targetUrl }
						: { action, op: 'new', url: targetUrl },
				)
				const [result] = await Promise.all([opened, vi.runAllTimersAsync()])
				expect(result.page).toMatchObject({ url: targetUrl, tab: 't2' })
				expect(second.bringToFront).toHaveBeenCalledOnce()
				expect(first.goto).not.toHaveBeenCalled()
				expect(second.goto).not.toHaveBeenCalled()
				expect(newPage).not.toHaveBeenCalled()
				expect((await host.observe({ action: 'tabs', op: 'list' })).tabs).toMatchObject([
					{ tab: 't1', url: 'about:blank', active: false },
					{ tab: 't2', url: targetUrl, active: true },
				])
			} finally {
				await host.dispose()
			}
		},
	)
})
