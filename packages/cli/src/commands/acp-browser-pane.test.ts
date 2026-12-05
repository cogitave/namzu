import type { PaneEvent } from '@namzu/browser'
import { describe, expect, it } from 'vitest'
import {
	BROWSER_PANE_CAPABILITY,
	BROWSER_PANE_METHODS,
	BROWSER_PANE_NEW_TAB_CAPABILITY,
	BROWSER_PANE_SERVED_METHODS,
	type PaneConnection,
	createAcpPaneLink,
	paneSiteRules,
} from './acp-browser-pane.js'
import { desktopServerExtensions, handoffWindow } from './acp.js'

interface Call {
	method: string
	params: Record<string, unknown>
	answer(value: unknown): void
	fail(message: string): void
}

/** A connection that records each request and answers it when the test says so. */
function fakeConnection(offered = true) {
	const calls: Call[] = []
	const connection: PaneConnection = {
		offers: (capability) => offered && capability === BROWSER_PANE_CAPABILITY,
		ask: (method, params) =>
			new Promise((resolve, reject) => {
				calls.push({
					method,
					params,
					answer: resolve,
					fail: (message) => reject(new Error(message)),
				})
			}),
	}
	return { connection, calls }
}

const next = async (calls: Call[], count: number): Promise<void> => {
	while (calls.length < count) await Promise.resolve()
}

describe('the Browser pane link', () => {
	it('is available only to an app that named the capability', () => {
		expect(createAcpPaneLink(fakeConnection(true).connection).available()).toBe(true)
		expect(createAcpPaneLink(fakeConnection(false).connection).available()).toBe(false)
	})

	it('opens the conversation’s tab once, with the site rules, and lists it', async () => {
		const { connection, calls } = fakeConnection()
		const link = createAcpPaneLink(connection)
		const channel = link.channel('s1', { deny: ['bad.example'] })
		const first = channel.listTabs()
		const second = channel.listTabs()
		await next(calls, 1)
		expect(calls).toHaveLength(1)
		expect(calls[0]?.method).toBe(BROWSER_PANE_METHODS.open)
		expect(calls[0]?.params).toEqual({
			sessionId: 's1',
			rules: { deny: ['bad.example'] },
		})
		calls[0]?.answer({ tabId: 'tab-1', targetInfo: {} })
		expect(await first).toEqual([{ tabId: 'tab-1' }])
		expect(await second).toEqual([{ tabId: 'tab-1' }])
		expect(calls).toHaveLength(1)
	})

	it('retries a failed first open only on the next listing and preserves the relay code', async () => {
		const asked: string[] = []
		const transient = Object.assign(new Error('The pane has no window.'), {
			data: { code: 'no-window' },
		})
		const link = createAcpPaneLink({
			offers: () => true,
			ask: async (method) => {
				asked.push(method)
				if (asked.length === 1) throw transient
				return { tabId: `tab-${asked.length}` }
			},
		})
		const channel = link.channel('s1')
		await expect(channel.listTabs()).rejects.toMatchObject({
			message: 'The pane has no window. (no-window)',
			data: { code: 'no-window' },
		})
		await expect(channel.listTabs()).resolves.toEqual([{ tabId: 'tab-2' }])
		expect(asked).toEqual([BROWSER_PANE_METHODS.open, BROWSER_PANE_METHODS.open])
		link.extensions[BROWSER_PANE_METHODS.event]?.({
			sessionId: 's1',
			kind: 'tab-closed',
			tabId: 'tab-2',
		})
		await expect(channel.listTabs()).resolves.toEqual([{ tabId: 'tab-3' }])
		link.close()
		await expect(channel.listTabs()).rejects.toThrow('not connected')
		expect(asked).toHaveLength(3)
	})

	it('asks only once per listing when every open fails', async () => {
		let opens = 0
		const channel = createAcpPaneLink({
			offers: () => true,
			ask: async () => {
				opens++
				throw new Error('Permanently unavailable')
			},
		}).channel('s1')
		await expect(channel.listTabs()).rejects.toThrow('Permanently unavailable')
		await expect(channel.listTabs()).rejects.toThrow('Permanently unavailable')
		expect(opens).toBe(2)
	})

	it('only offers new tabs after negotiation and passes the address and tab ids through', async () => {
		const { connection, calls } = fakeConnection()
		expect(createAcpPaneLink(connection).channel('s1').openTab).toBeUndefined()
		const channel = createAcpPaneLink({
			...connection,
			offers: (capability) =>
				connection.offers(capability) || capability === BROWSER_PANE_NEW_TAB_CAPABILITY,
		}).channel('s1')
		const opened = channel.openTab?.('https://fixture.invalid/')
		calls[0]?.answer({ tabId: 'primary' })
		await next(calls, 2)
		expect(calls[1]).toMatchObject({
			method: BROWSER_PANE_METHODS.newTab,
			params: { sessionId: 's1', tabId: 'primary', url: 'https://fixture.invalid/' },
		})
		calls[1]?.answer({ tabId: 'second' })
		await expect(opened).resolves.toEqual({ tabId: 'second' })
		const closed = channel.closeTab?.('second')
		expect(calls[2]).toMatchObject({
			method: BROWSER_PANE_METHODS.close,
			params: { sessionId: 's1', tabId: 'second' },
		})
		calls[2]?.answer({})
		await closed
		await expect(channel.listTabs()).resolves.toEqual([{ tabId: 'primary' }])
	})

	it('sends no rules when the channel has none, and fails the open when the app names no tab', async () => {
		const { connection, calls } = fakeConnection()
		const channel = createAcpPaneLink(connection).channel('s1')
		const listing = channel.listTabs()
		await next(calls, 1)
		expect(calls[0]?.params).toEqual({ sessionId: 's1' })
		calls[0]?.answer({})
		await expect(listing).rejects.toThrow('did not name the tab')
	})

	it('carries a command with its child session, unwraps the result, and keeps the order', async () => {
		const { connection, calls } = fakeConnection()
		const channel = createAcpPaneLink(connection).channel('s1')
		const listing = channel.listTabs()
		await next(calls, 1)
		calls[0]?.answer({ tabId: 't' })
		await listing

		const a = channel.cdp('t', 'Page.enable')
		const b = channel.cdp('t', 'Runtime.evaluate', { expression: '1' }, 'child-9')
		await next(calls, 3)
		expect(calls.slice(1).map((call) => call.method)).toEqual([
			BROWSER_PANE_METHODS.cdp,
			BROWSER_PANE_METHODS.cdp,
		])
		expect(calls[1]?.params).toEqual({
			sessionId: 's1',
			tabId: 't',
			method: 'Page.enable',
		})
		expect(calls[2]?.params).toEqual({
			sessionId: 's1',
			tabId: 't',
			method: 'Runtime.evaluate',
			params: { expression: '1' },
			cdpSessionId: 'child-9',
		})
		// Answered out of order: each caller still gets its own answer.
		calls[2]?.answer({ result: { value: 2 } })
		calls[1]?.answer({ result: {} })
		expect(await b).toEqual({ value: 2 })
		expect(await a).toEqual({})
	})

	it('rejects with the app’s own words, and refuses anything after the link closed', async () => {
		const { connection, calls } = fakeConnection()
		const link = createAcpPaneLink(connection)
		const channel = link.channel('s1')
		const failing = channel.cdp('t', 'Page.navigate', { url: 'x' })
		await next(calls, 1)
		calls[0]?.fail('The person has taken over this tab. Wait for them to hand it back.')
		await expect(failing).rejects.toThrow('taken over this tab')

		let reason: string | undefined
		channel.onClose((why) => {
			reason = why
		})
		link.close('The app went away.')
		expect(reason).toBe('The app went away.')
		await expect(channel.cdp('t', 'Page.enable')).rejects.toThrow('not connected')
		expect(link.available()).toBe(false)
		// Closing twice reports once.
		reason = undefined
		link.close('again')
		expect(reason).toBeUndefined()
	})

	it('routes the app’s events to the channel of that conversation, in the order they came', async () => {
		const { connection, calls } = fakeConnection()
		const link = createAcpPaneLink(connection)
		const mine = link.channel('s1')
		const other = link.channel('s2')
		const events: PaneEvent[] = []
		const added: string[] = []
		const closed: string[] = []
		mine.onEvent((event) => events.push(event))
		mine.onTabAdded((tab) => added.push(tab.tabId))
		mine.onTabClosed((tab) => closed.push(tab))
		const heardByOther: PaneEvent[] = []
		other.onEvent((event) => heardByOther.push(event))
		const listing = mine.listTabs()
		await next(calls, 1)
		calls[0]?.answer({ tabId: 't1' })
		await listing

		const event = link.extensions[BROWSER_PANE_METHODS.event]
		expect(event).toBeDefined()
		event?.({
			sessionId: 's1',
			kind: 'cdp',
			tabId: 't1',
			method: 'Page.loadEventFired',
			params: { n: 1 },
		})
		event?.({
			sessionId: 's1',
			kind: 'cdp',
			tabId: 't1',
			method: 'Runtime.consoleAPICalled',
			params: { n: 2 },
			cdpSessionId: 'child',
		})
		event?.({
			sessionId: 's1',
			kind: 'tab-added',
			tabId: 't2',
			openerTabId: 't1',
		})
		event?.({ sessionId: 's1', kind: 'tab-added', tabId: 't2' })
		event?.({ sessionId: 's1', kind: 'tab-closed', tabId: 't2' })
		event?.({
			sessionId: 's1',
			kind: 'detached',
			tabId: 't1',
			reason: 'target closed',
		})
		event?.({
			sessionId: 'unknown',
			kind: 'cdp',
			tabId: 't1',
			method: 'Page.enable',
		})
		event?.({ sessionId: 's1', kind: 'cdp', method: 'Page.enable' })

		expect(events).toEqual([
			{ tabId: 't1', method: 'Page.loadEventFired', params: { n: 1 } },
			{
				tabId: 't1',
				method: 'Runtime.consoleAPICalled',
				params: { n: 2 },
				sessionId: 'child',
			},
		])
		expect(added).toEqual(['t2'])
		expect(closed).toEqual(['t2', 't1'])
		expect(heardByOther).toEqual([])
	})

	it('records who holds the tab', async () => {
		const { connection, calls } = fakeConnection()
		const link = createAcpPaneLink(connection)
		const channel = link.channel('s1')
		const opened = channel.listTabs()
		await next(calls, 1)
		calls[0]?.answer({ tabId: 't' })
		await opened
		expect(channel.control()).toBe('agent')
		link.extensions[BROWSER_PANE_METHODS.state]?.({
			sessionId: 's1',
			tabId: 't',
			state: 'person',
		})
		expect(channel.control()).toBe('person')
		link.extensions[BROWSER_PANE_METHODS.state]?.({
			sessionId: 's1',
			tabId: 't',
			state: 'agent',
		})
		expect(channel.control()).toBe('agent')
		link.extensions[BROWSER_PANE_METHODS.state]?.({
			sessionId: 's1',
			tabId: 't',
			state: 'bogus',
		})
		expect(channel.control()).toBe('agent')
	})

	it('keeps the first tab open, closes a popup, and lets go of everything on close', async () => {
		const { connection, calls } = fakeConnection()
		const channel = createAcpPaneLink(connection).channel('s1')
		const listing = channel.listTabs()
		await next(calls, 1)
		calls[0]?.answer({ tabId: 'first' })
		await listing
		await expect(channel.closeTab?.('first')).rejects.toThrow('keeps this conversation’s first tab')
		expect(calls).toHaveLength(1)

		const closing = channel.closeTab?.('popup')
		await next(calls, 2)
		expect(calls[1]?.method).toBe(BROWSER_PANE_METHODS.close)
		expect(calls[1]?.params).toEqual({ sessionId: 's1', tabId: 'popup' })
		calls[1]?.answer({})
		await closing

		const done = channel.close()
		await next(calls, 3)
		// It lets go; it never asks the app to close the tab the person may be signed in on.
		expect(calls[2]?.params).toEqual({ sessionId: 's1', release: true })
		calls[2]?.answer({})
		await done
		// A channel that was never opened asks nothing when it closes.
		await createAcpPaneLink(connection).channel('s9').close()
		expect(calls).toHaveLength(3)
	})
})

describe('the channels of a link', () => {
	it('says an empty rule set, so an open replaces the stricter rules an earlier engine left', async () => {
		const { connection, calls } = fakeConnection()
		void createAcpPaneLink(connection).channel('s1', {}).listTabs()
		await next(calls, 1)
		expect(calls[0]?.params).toEqual({ sessionId: 's1', rules: {} })
		const none = fakeConnection()
		void createAcpPaneLink(none.connection).channel('s2').listTabs()
		await next(none.calls, 1)
		expect(none.calls[0]?.params).toEqual({ sessionId: 's2' })
	})

	it('hears the app only once it has opened, so an unstarted channel is never delivered to', async () => {
		const { connection, calls } = fakeConnection()
		const link = createAcpPaneLink(connection)
		const unused = link.channel('s1')
		const seen: string[] = []
		unused.onTabAdded((tab) => seen.push(tab.tabId))
		link.extensions[BROWSER_PANE_METHODS.event]?.({
			sessionId: 's1',
			kind: 'tab-added',
			tabId: 'x',
		})
		expect(seen).toEqual([])
		const used = link.channel('s1')
		const opened = used.listTabs()
		await next(calls, 1)
		calls[0]?.answer({ tabId: 'first' })
		await opened
		used.onTabAdded((tab) => seen.push(tab.tabId))
		link.extensions[BROWSER_PANE_METHODS.event]?.({
			sessionId: 's1',
			kind: 'tab-added',
			tabId: 'y',
		})
		expect(seen).toEqual(['y'])
	})
})

describe('the site rules the app enforces under the engine’s own', () => {
	it('says nothing when only the default asks', () => {
		expect(paneSiteRules({ '*': 'ask' })).toEqual({})
		expect(paneSiteRules({ '*': 'ask', 'https://github.com': 'act' })).toEqual({})
	})

	it('names the hosts a deny closes, with wildcards, dropping the port', () => {
		expect(
			paneSiteRules({
				'*': 'ask',
				'https://bank.example': 'deny',
				'https://*.ads.example': 'deny',
				'http://localhost:8080': 'deny',
			}),
		).toEqual({ deny: ['bank.example', '*.ads.example', 'localhost'] })
	})

	it('allows only the listed hosts when the default is deny, and no host when none is listed', () => {
		expect(
			paneSiteRules({
				'*': 'deny',
				'https://docs.example': 'read',
				'https://x.example': 'ask',
			}),
		).toEqual({ allow: ['docs.example', 'x.example'] })
		expect(paneSiteRules({ '*': 'deny' })).toEqual({ deny: ['*'] })
	})

	it('gives up on a key it cannot say as a host, so the engine’s own browser enforces it', () => {
		expect(paneSiteRules({ '*': 'ask', 'https://[::1]': 'deny' })).toBeUndefined()
	})
})

describe('where a paused turn’s sign-in happens', () => {
	it('is the pane when the browser runs there', () => {
		expect(handoffWindow({ headless: false, where: 'pane' })).toBe('pane')
	})
	it('is not said while a pane-capable browser has not started here', () => {
		expect(handoffWindow({ headless: false, where: 'unknown', prefersPane: true })).toBeUndefined()
	})
	it('is the browser’s own window, or none, once it fell back or never tried the pane', () => {
		expect(handoffWindow({ headless: true, where: 'own', prefersPane: true })).toBe('none')
		expect(handoffWindow({ headless: false })).toBe('visible')
		expect(handoffWindow({ headless: true })).toBe('none')
	})
})

describe('the methods the engine serves for the app', () => {
	it('are always listed, and answer nothing without a pane link', () => {
		const table = desktopServerExtensions(
			{} as never,
			process.cwd(),
			{
				getSessionCwd: () => undefined,
				retrySession: async () => ({}) as never,
			},
			undefined,
			undefined,
			undefined,
			{},
		)
		for (const name of BROWSER_PANE_SERVED_METHODS) expect(table[name]?.({})).toBeNull()
	})
})
