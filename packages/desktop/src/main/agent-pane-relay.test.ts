import { EventEmitter } from 'node:events'
import type { BrowserWindow, Session, WebContents, WebContentsView } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_AGENT_BROWSER_TABS, MAX_BROWSER_TABS } from '../shared/browser-pane.js'
import type { BrowserCookieScope } from '../shared/settings-protocol.js'
import {
	AgentPaneRelay,
	type DebuggerLike,
	MAX_RESULT_BYTES,
	RelayError,
	type RelayEvent,
	eventAllowed,
	readSites,
	screenAddress,
	screenMethod,
} from './agent-pane-relay.js'
import { siteAllowed } from './browser-address.js'
import {
	AGENT_PERSISTENT_PARTITION,
	BrowserPaneHost,
	agentPartitionOf,
	partitionOf,
} from './browser-pane.js'

type Handler = (details: { url: string }) => { url: string } | undefined

class FakeDebugger extends EventEmitter implements DebuggerLike {
	attached = false
	/** Another client already holds the page. */
	held = false
	calls: { method: string; params: unknown; sessionId?: string }[] = []
	answers = new Map<string, (params: unknown) => unknown>()
	attach() {
		if (this.held || this.attached) throw new Error('Another debugger is already attached')
		this.attached = true
	}
	detach() {
		this.attached = false
	}
	isAttached() {
		return this.attached
	}
	async sendCommand(method: string, params?: object, sessionId?: string) {
		this.calls.push({ method, params, ...(sessionId ? { sessionId } : {}) })
		const answer = this.answers.get(method)
		if (answer) return answer(params)
		if (method === 'Target.getTargetInfo')
			return { targetInfo: { targetId: `T-${this.calls.length}` } }
		return {}
	}
	message(method: string, params: unknown, sessionId?: string) {
		this.emit('message', {}, method, params, sessionId ?? '')
	}
}

interface FakePage {
	id: number
	partition: string
	dbg: FakeDebugger
	loaded: string[]
	view?: unknown
	visible: boolean
	bounds: { x: number; y: number; width: number; height: number }
	/** Every visibility and bounds the view was given, in order. */
	placed: string[]
	inWindow: boolean
	throttling: boolean
	closed: boolean
	openHandler?: (details: { url: string }) => unknown
	/** Set by a test: the page then answers a picture through Electron's capture, as a real one does. */
	capture?: (rect: unknown, options: unknown) => Promise<unknown>
	/** How many times the page was asked to draw two frames, and the state of the view each time. */
	frames?: number
	framesSeenAt?: Array<{ visible: boolean; x: number }>
	/** Set by a test: the page never runs an animation frame, as one whose view is not drawn. */
	drawsNoFrame?: boolean
}

function setup(workFolders: Record<string, string> = { a: '/work/a', b: '/work/b' }) {
	let scope: BrowserCookieScope = 'quit'
	let next = 1
	const pages: FakePage[] = []
	// The window's children in stacking order, the first at the bottom; the window's own interface is the first.
	const mainInterface = { name: 'interface' }
	const children: unknown[] = [mainInterface]
	const host = new BrowserPaneHost({
		window: {
			isDestroyed: () => false,
			getContentSize: () => [1000, 700],
			contentView: {
				children,
				addChildView: (view: unknown, index?: number) => {
					const at = children.indexOf(view)
					if (at >= 0) children.splice(at, 1)
					children.splice(index ?? children.length, 0, view)
					for (const page of pages) if (view === page.view) page.inWindow = true
				},
				removeChildView: (view: unknown) => {
					const at = children.indexOf(view)
					if (at >= 0) children.splice(at, 1)
					for (const page of pages) if (view === page.view) page.inWindow = false
				},
			},
		} as unknown as BrowserWindow,
		createView: (partition) => {
			const page: FakePage = {
				id: next++,
				partition,
				dbg: new FakeDebugger(),
				loaded: [],
				visible: true,
				bounds: { x: 0, y: 0, width: 0, height: 0 },
				placed: [],
				inWindow: false,
				throttling: true,
				closed: false,
			}
			const contents = {
				id: page.id,
				isDestroyed: () => false,
				debugger: page.dbg,
				getURL: () => page.loaded.at(-1) ?? '',
				on: () => undefined,
				once: () => undefined,
				setWindowOpenHandler: (handler: FakePage['openHandler']) => {
					page.openHandler = handler
				},
				setBackgroundThrottling: (on: boolean) => {
					page.throttling = on
				},
				loadURL: (url: string) => {
					page.loaded.push(url)
					return Promise.resolve()
				},
				close: () => {
					page.closed = true
				},
				executeJavaScript: () => {
					page.frames = (page.frames ?? 0) + 1
					page.framesSeenAt?.push({ visible: page.visible, x: page.bounds.x })
					return page.drawsNoFrame ? new Promise(() => undefined) : Promise.resolve(true)
				},
				...(() => ({
					capturePage: (rect: unknown, options: unknown) =>
						page.capture ? page.capture(rect, options) : Promise.reject(new Error('no capture')),
				}))(),
				navigationHistory: { canGoBack: () => false, canGoForward: () => false },
			}
			const view = {
				webContents: contents,
				setVisible: (on: boolean) => {
					page.visible = on
					page.placed.push(`visible ${on}`)
				},
				setBounds: (bounds: FakePage['bounds']) => {
					page.bounds = bounds
					page.placed.push(`bounds ${bounds.x},${bounds.y}`)
				},
				getBounds: () => page.bounds,
			}
			page.view = view
			pages.push(page)
			return view as unknown as WebContentsView
		},
		sessionOf: () =>
			({
				setPermissionRequestHandler: () => undefined,
				setPermissionCheckHandler: () => undefined,
				setDevicePermissionHandler: () => undefined,
				on: () => undefined,
				webRequest: { onBeforeRequest: (_handler: Handler) => undefined },
			}) as unknown as Session,
		workFolder: (sessionId) => workFolders[sessionId],
		caseless: false,
		send: () => undefined,
		cookieScope: () => scope,
	})
	const shrink = vi.fn(async () => 'small')
	const relay = new AgentPaneRelay({
		shrinkImage: shrink,
		debuggerOf: (contents: WebContents) =>
			(contents as unknown as { debugger: DebuggerLike }).debugger,
	})
	relay.addHost(host)
	const events: RelayEvent[] = []
	relay.onEvent((event) => events.push(event))
	return {
		host,
		relay,
		pages,
		events,
		shrink,
		stack: children,
		mainInterface,
		setScope: (value: BrowserCookieScope) => {
			scope = value
		},
	}
}

const ctx = {
	rules: { workFolder: '/work/a', caseless: false },
	sites: undefined,
	children: new Set<string>(),
	sessionId: undefined,
}

describe('the methods an agent may call', () => {
	const ok = (method: string, params?: Record<string, unknown>) =>
		screenMethod(method, params, ctx).ok
	it('opens the domains a driver needs and shuts the rest', () => {
		for (const method of [
			'Page.enable',
			'Page.captureScreenshot',
			'Runtime.evaluate',
			'DOM.getDocument',
			'Input.dispatchMouseEvent',
			'Emulation.setDeviceMetricsOverride',
			'Log.enable',
			'Accessibility.getFullAXTree',
			'Network.enable',
			'Network.setCacheDisabled',
			'Fetch.enable',
			'Fetch.continueRequest',
			'Target.setAutoAttach',
			'Browser.getVersion',
		])
			expect(ok(method), method).toBe(true)
		for (const method of [
			'Browser.close',
			'Browser.setDownloadBehavior',
			'Browser.getBrowserContexts',
			'Storage.getCookies',
			'Storage.clearDataForOrigin',
			'Network.getCookies',
			'Network.getAllCookies',
			'Network.setCookie',
			'Network.setCookies',
			'Network.deleteCookies',
			'Network.clearBrowserCookies',
			'Network.clearBrowserCache',
			'Network.loadNetworkResource',
			'Network.setUserAgentOverride',
			'IndexedDB.requestData',
			'DOMStorage.getDOMStorageItems',
			'Debugger.enable',
			'Tracing.start',
			'SystemInfo.getInfo',
			'Security.setIgnoreCertificateErrors',
			'Page.setDownloadBehavior',
			'Page.close',
			'Page.crash',
			'Emulation.setUserAgentOverride',
			'Target.createTarget',
			'Target.closeTarget',
			'Target.attachToTarget',
			'Target.setDiscoverTargets',
			'Fetch.takeResponseBodyAsStream',
			'IO.read',
			'DOM.getFileInfo',
			'Made.up',
		])
			expect(ok(method), method).toBe(false)
	})

	it('judges Page.navigate by the same rules as an address the person types, and sends the resolved one', () => {
		const navigate = (url: unknown) => screenMethod('Page.navigate', { url }, ctx)
		expect(navigate('https://example.com/a b')).toEqual({
			ok: true,
			params: { url: 'https://example.com/a%20b' },
		})
		expect(navigate('about:blank').ok).toBe(true)
		expect(navigate('file:///work/a/index.html').ok).toBe(true)
		// Dots are resolved before the folder is checked.
		expect(navigate('file:///work/a/../b/x.html')).toMatchObject({
			ok: false,
			code: 'address-refused',
		})
		expect(navigate('file:///etc/passwd')).toMatchObject({ ok: false, code: 'address-refused' })
		expect(navigate('file:///work/b/index.html').ok).toBe(false)
		for (const refused of [
			'javascript:alert(1)',
			'data:text/html,hi',
			'ftp://h/x',
			'example.com',
			'',
			5,
		])
			expect(navigate(refused).ok, String(refused)).toBe(false)
	})

	it('applies the site rules the engine passed, deny first', () => {
		const sites = { allow: ['example.com', '*.docs.test'], deny: ['bad.docs.test'] }
		expect(screenAddress('https://example.com/', ctx.rules, sites)).toBeDefined()
		expect(screenAddress('https://a.docs.test/', ctx.rules, sites)).toBeDefined()
		expect(screenAddress('https://bad.docs.test/', ctx.rules, sites)).toBeUndefined()
		expect(screenAddress('https://other.test/', ctx.rules, sites)).toBeUndefined()
		expect(siteAllowed('file:///work/a/x.html', sites)).toBe(true)
		expect(siteAllowed('https://anything.test/', undefined)).toBe(true)
		expect(siteAllowed('https://x.test/', { deny: ['*'] })).toBe(false)
	})

	it('judges a request sent on to another address, and a file given to a file field', () => {
		expect(screenMethod('Fetch.continueRequest', { requestId: '1' }, ctx).ok).toBe(true)
		expect(
			screenMethod('Fetch.continueRequest', { requestId: '1', url: 'file:///etc/passwd' }, ctx).ok,
		).toBe(false)
		const files = (list: unknown) => screenMethod('DOM.setFileInputFiles', { files: list }, ctx).ok
		expect(files(['/work/a/report.txt'])).toBe(true)
		expect(files(['/etc/passwd'])).toBe(false)
		expect(files(['/work/a/../../etc/passwd'])).toBe(false)
		expect(files(['relative.txt'])).toBe(false)
	})

	it('lets go of a child session only if the page announced it', () => {
		const detach = (id: string) =>
			screenMethod(
				'Target.detachFromTarget',
				{ sessionId: id },
				{ ...ctx, children: new Set(['S1']) },
			).ok
		expect(detach('S1')).toBe(true)
		expect(detach('S2')).toBe(false)
	})

	it('judges the files of a drag like a file field, and offers only the input a driver needs', () => {
		const drag = (files?: unknown) =>
			screenMethod('Input.dispatchDragEvent', { type: 'drop', data: { items: [], files } }, ctx)
		expect(drag(['/work/a/in.txt']).ok).toBe(true)
		expect(drag([]).ok).toBe(true)
		expect(drag(undefined).ok).toBe(true)
		expect(drag(['/work/secret.txt']).ok).toBe(false)
		expect(drag(['/work/a/../secret.txt']).ok).toBe(false)
		expect(drag(['relative.txt']).ok).toBe(false)
		expect(drag('/work/a/in.txt').ok).toBe(false)
		expect(ok('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })).toBe(true)
		expect(ok('Input.someFutureMethodThatTakesAPath')).toBe(false)
		expect(ok('Input.dispatchDragEvent', { type: 'drop' })).toBe(true)
	})

	it('reads site rules strictly: not given keeps, malformed fails, over the cap fails', () => {
		expect(readSites(undefined)).toBeUndefined()
		expect(readSites(null)).toBeUndefined()
		expect(readSites({ deny: ['*'] })).toEqual({ deny: ['*'] })
		expect(() => readSites('nope')).toThrow(RelayError)
		expect(() => readSites({ deny: 'x.test' })).toThrow(RelayError)
		expect(() => readSites({ deny: [1] })).toThrow(RelayError)
		expect(() => readSites({ deny: ['a'.repeat(254)] })).toThrow(RelayError)
		expect(() => readSites({ allow: Array.from({ length: 513 }, () => 'a.test') })).toThrow(
			RelayError,
		)
	})

	it('passes only the events a driver uses, and no cookie header', () => {
		for (const method of [
			'Page.frameNavigated',
			'Runtime.consoleAPICalled',
			'Network.responseReceived',
			'Target.attachedToTarget',
		])
			expect(eventAllowed(method), method).toBe(true)
		for (const method of [
			'Network.dataReceived',
			'Network.responseReceivedExtraInfo',
			'Network.requestWillBeSentExtraInfo',
			'Network.webSocketFrameReceived',
			'Debugger.paused',
			'Storage.cacheStorageUpdated',
		])
			expect(eventAllowed(method), method).toBe(false)
	})
})

describe('cookie headers in what the page says', () => {
	const secret = 'sid=HTTPONLYSECRET; HttpOnly'
	it('are removed from network and interception events, redirects included', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const dbg = (pane.pages[0] as FakePage).dbg
		dbg.message('Network.requestWillBeSent', {
			request: { headers: { Cookie: 'a=1', Accept: '*/*' } },
			redirectResponse: { headers: { 'Set-Cookie': secret, Location: '/x' } },
		})
		dbg.message('Fetch.requestPaused', {
			request: { headers: { cookie: 'a=1', Accept: '*/*' } },
			responseHeaders: [
				{ name: 'Set-Cookie', value: secret },
				{ name: 'Content-Type', value: 'text/html' },
			],
		})
		const seen = pane.events.filter((event) => event.kind === 'cdp' && event.tabId === tabId)
		expect(seen).toHaveLength(2)
		const text = JSON.stringify(seen)
		expect(text).not.toMatch(/HTTPONLYSECRET|a=1/)
		expect(text).toContain('Content-Type')
		expect(text).toContain('Location')
	})
})

describe('agent tabs in the pane', () => {
	it('keeps the site rules a tab has when a later open gives none, and a given set replaces them', () => {
		const pane = setup()
		pane.host.openAgentTab('a', { deny: ['*'] })
		pane.host.openAgentTab('a')
		expect(pane.host.agentSites('a')).toEqual({ deny: ['*'] })
		pane.host.openAgentTab('a', { deny: ['*', 'x.test'] })
		expect(pane.host.agentSites('a')).toEqual({ deny: ['*', 'x.test'] })
	})

	it('never loosens the rules a conversation has while the same engine holds them', async () => {
		const pane = setup()
		await pane.relay.open({
			conversationId: 'a',
			rules: { deny: ['localhost'] },
		})
		await pane.relay.open({ conversationId: 'a', rules: {} })
		expect(pane.host.agentSites('a')).toEqual({ deny: ['localhost'] })
		await pane.relay.open({
			conversationId: 'a',
			rules: { deny: ['other.test'] },
		})
		expect(pane.host.agentSites('a')).toEqual({ deny: ['localhost'] })
		await pane.relay.open({
			conversationId: 'a',
			rules: { allow: ['x.test'], deny: ['localhost'] },
		})
		expect(pane.host.agentSites('a')).toEqual({
			allow: ['x.test'],
			deny: ['localhost'],
		})
		await pane.relay.open({
			conversationId: 'a',
			rules: { allow: ['y.test'], deny: ['localhost'] },
		})
		expect(pane.host.agentSites('a')).toEqual({
			allow: ['x.test'],
			deny: ['localhost'],
		})
		// The engine lets go, and the next one brings its own.
		pane.relay.releaseConversation('a', 'released-by-engine', false)
		await pane.relay.open({ conversationId: 'a', rules: {} })
		expect(pane.host.agentSites('a')).toEqual({})
		pane.relay.conversationEnded('a')
		expect(pane.host.agentSites('a')).toBeUndefined()
	})

	it('fails an open whose rules are malformed and leaves the tab and its rules alone', async () => {
		const pane = setup()
		await pane.relay.open({ conversationId: 'a', rules: { deny: ['*'] } })
		const failure = await pane.relay.open({ conversationId: 'a', rules: { deny: 7 } }).then(
			() => undefined,
			(error: unknown) => error,
		)
		expect(failure).toMatchObject({ code: 'method-refused' })
		expect(pane.host.agentSites('a')).toEqual({ deny: ['*'] })
		expect(pane.host.agentTabs('a')).toHaveLength(1)
	})

	it('count against a cap of their own and leave the person eight', () => {
		const pane = setup()
		for (let i = 0; i < MAX_BROWSER_TABS; i++) pane.host.handle('a', { kind: 'new' })
		expect(pane.host.handle('a', { kind: 'new' }).notice).toMatch(/Close a tab/)
		const first = pane.host.openAgentTab('a')
		expect(first.ok && first.reused).toBe(false)
		// A second open reuses the agent's tab instead of making another.
		const again = pane.host.openAgentTab('a')
		expect(again.ok && again.reused).toBe(true)
		const state = pane.host.handle('a', { kind: 'state' })
		expect(state.tabs.filter((tab) => tab.owner === 'agent')).toHaveLength(1)
		expect(state.tabs.filter((tab) => tab.owner === 'person')).toHaveLength(MAX_BROWSER_TABS)
		expect(state.tabs.find((tab) => tab.owner === 'agent')?.control).toBe('agent')
	})

	it('hold at most four agent tabs through popups, and refuse the fifth', async () => {
		const pane = setup()
		const opened = await pane.relay.open({ conversationId: 'a' })
		const opener = pane.pages[0] as FakePage
		for (let i = 1; i < MAX_AGENT_BROWSER_TABS; i++)
			opener.openHandler?.({ url: `http://127.0.0.1/${i}` })
		await Promise.resolve()
		expect(pane.host.agentTabs('a')).toHaveLength(MAX_AGENT_BROWSER_TABS)
		opener.openHandler?.({ url: 'http://127.0.0.1/5' })
		expect(pane.host.agentTabs('a')).toHaveLength(MAX_AGENT_BROWSER_TABS)
		expect(pane.host.handle('a', { kind: 'state' }).notice).toMatch(/tabs Namzu opened/)
		expect(opened.tabId).toBeTruthy()
	})

	it('live in a partition of their own, by the same setting as the person’s', () => {
		const pane = setup()
		pane.host.handle('a', { kind: 'new' })
		pane.host.openAgentTab('a')
		const [person, agent] = pane.pages
		expect(person?.partition).toBe(partitionOf('quit', 'a'))
		expect(agent?.partition).toBe(agentPartitionOf('quit', 'a'))
		expect(agent?.partition).not.toBe(person?.partition)
		expect(agentPartitionOf('restarts', 'a')).toBe(AGENT_PERSISTENT_PARTITION)
		expect(agentPartitionOf('restarts', 'a')).not.toBe(partitionOf('restarts', 'a'))
		expect(agentPartitionOf('conversation', 'a')).not.toBe(agentPartitionOf('conversation', 'b'))
		expect(agentPartitionOf('conversation', 'a')).not.toMatch(/^persist:/)
		expect(agentPartitionOf('quit', 'a')).not.toMatch(/^persist:/)
	})

	it('are hidden, never removed from the window, while nobody looks at them; and keep running', () => {
		const pane = setup()
		pane.host.openAgentTab('a')
		const agent = pane.pages[0] as FakePage
		expect(agent.inWindow).toBe(true)
		expect(agent.visible).toBe(false)
		expect(agent.throttling).toBe(false)
		pane.host.handle('a', { kind: 'place', bounds: { x: 0, y: 0, width: 800, height: 600 } })
		expect(agent.visible).toBe(true)
		pane.host.handle('a', { kind: 'place', bounds: null })
		expect(agent.visible).toBe(false)
		expect(agent.inWindow).toBe(true)
		pane.host.hide()
		expect(agent.inWindow).toBe(true)
	})

	it('are not taken by the person’s open-a-page request, and a tab of the person is not the agent’s', () => {
		const pane = setup()
		pane.host.openAgentTab('a')
		pane.host.handle('a', { kind: 'open', path: '/work/a/page.html' })
		const state = pane.host.handle('a', { kind: 'state' })
		const agentId = state.tabs.find((tab) => tab.owner === 'agent')?.id as string
		const personId = state.tabs.find((tab) => tab.owner === 'person')?.id as string
		expect((pane.pages[0] as FakePage).loaded).not.toContain('/work/a/page.html')
		expect(pane.host.agentTab('a', agentId)).toBeDefined()
		expect(pane.host.agentTab('a', personId)).toBeUndefined()
		expect(pane.host.agentTab('b', agentId)).toBeUndefined()
	})
})

describe('the relay', () => {
	const rejection = async (promise: Promise<unknown>) => {
		try {
			await promise
		} catch (error) {
			return error as RelayError
		}
		throw new Error('expected a refusal')
	}

	it('opens a tab, attaches the debugger once and returns the page’s own target', async () => {
		const pane = setup()
		const opened = await pane.relay.open({ conversationId: 'a' })
		const dbg = (pane.pages[0] as FakePage).dbg
		expect(dbg.attached).toBe(true)
		expect(opened.targetInfo).toMatchObject({ targetId: expect.any(String) })
		const again = await pane.relay.open({ conversationId: 'a' })
		expect(again.tabId).toBe(opened.tabId)
		expect(pane.pages).toHaveLength(1)
	})

	it('sends a call to the page and returns what it answers', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const dbg = (pane.pages[0] as FakePage).dbg
		dbg.answers.set('Runtime.evaluate', () => ({ result: { value: 2 } }))
		await expect(
			pane.relay.cdp({
				conversationId: 'a',
				tabId,
				method: 'Runtime.evaluate',
				params: { expression: '1+1' },
			}),
		).resolves.toEqual({ result: { value: 2 } })
		await pane.relay.cdp({
			conversationId: 'a',
			tabId,
			method: 'Page.navigate',
			params: { url: 'http://127.0.0.1:1/x' },
		})
		expect(dbg.calls.at(-1)).toMatchObject({
			method: 'Page.navigate',
			params: { url: 'http://127.0.0.1:1/x' },
		})
	})

	it('never lets a refused method, or a file outside the work folder, reach the page', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const dbg = (pane.pages[0] as FakePage).dbg
		const before = dbg.calls.length
		expect(
			await rejection(
				pane.relay.cdp({ conversationId: 'a', tabId, method: 'Network.getAllCookies' }),
			),
		).toMatchObject({ code: 'method-refused' })
		expect(
			await rejection(pane.relay.cdp({ conversationId: 'a', tabId, method: 'Browser.close' })),
		).toMatchObject({ code: 'method-refused' })
		expect(
			await rejection(
				pane.relay.cdp({
					conversationId: 'a',
					tabId,
					method: 'Page.navigate',
					params: { url: 'file:///etc/passwd' },
				}),
			),
		).toMatchObject({ code: 'address-refused' })
		expect(
			await rejection(
				pane.relay.cdp({
					conversationId: 'a',
					tabId,
					method: 'Page.navigate',
					params: { url: 'file:///work/b/index.html' },
				}),
			),
		).toMatchObject({ code: 'address-refused' })
		expect(
			await rejection(pane.relay.cdp({ conversationId: 'a', tabId, method: 'not a method' })),
		).toMatchObject({ code: 'method-refused' })
		expect(dbg.calls.length).toBe(before)
	})

	it('binds navigations to the site rules given at open', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({
			conversationId: 'a',
			rules: { allow: ['127.0.0.1'] },
		})
		await pane.relay.cdp({
			conversationId: 'a',
			tabId,
			method: 'Page.navigate',
			params: { url: 'http://127.0.0.1:9/' },
		})
		expect(
			await rejection(
				pane.relay.cdp({
					conversationId: 'a',
					tabId,
					method: 'Page.navigate',
					params: { url: 'https://example.com/' },
				}),
			),
		).toMatchObject({ code: 'address-refused' })
	})

	it('fails closed on another conversation’s tab, a tab of the person’s and an unknown id', async () => {
		const pane = setup()
		const mine = await pane.relay.open({ conversationId: 'a' })
		const theirs = await pane.relay.open({ conversationId: 'b' })
		pane.host.handle('a', { kind: 'new' })
		const person = pane.host
			.handle('a', { kind: 'state' })
			.tabs.find((tab) => tab.owner === 'person')?.id as string
		const call = (conversationId: string, tabId: string) =>
			pane.relay.cdp({
				conversationId,
				tabId,
				method: 'Runtime.evaluate',
				params: { expression: '1' },
			})
		expect(await rejection(call('a', theirs.tabId))).toMatchObject({ code: 'not-found' })
		expect(await rejection(call('b', mine.tabId))).toMatchObject({ code: 'not-found' })
		expect(await rejection(call('a', person))).toMatchObject({ code: 'not-found' })
		expect(await rejection(call('a', 'nope'))).toMatchObject({ code: 'not-found' })
		expect(await rejection(call('c', mine.tabId))).toMatchObject({ code: 'not-found' })
		// The person's tab never had a debugger.
		expect((pane.pages[2] as FakePage).dbg.calls).toEqual([])
		expect((pane.pages[0] as FakePage).dbg.calls.map((c) => c.method)).toEqual([
			'Target.getTargetInfo',
		])
	})

	it('owns the child sessions a page announces, and refuses one from anywhere else', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const other = await pane.relay.open({ conversationId: 'b' })
		const dbg = (pane.pages[0] as FakePage).dbg
		dbg.message('Target.attachedToTarget', { sessionId: 'CHILD', targetInfo: {} })
		await pane.relay.cdp({
			conversationId: 'a',
			tabId,
			method: 'Runtime.enable',
			sessionId: 'CHILD',
		})
		expect(dbg.calls.at(-1)).toMatchObject({ method: 'Runtime.enable', sessionId: 'CHILD' })
		expect(
			await rejection(
				pane.relay.cdp({
					conversationId: 'a',
					tabId,
					method: 'Runtime.enable',
					sessionId: 'GUESS',
				}),
			),
		).toMatchObject({ code: 'not-found' })
		expect(
			await rejection(
				pane.relay.cdp({
					conversationId: 'b',
					tabId: other.tabId,
					method: 'Runtime.enable',
					sessionId: 'CHILD',
				}),
			),
		).toMatchObject({ code: 'not-found' })
		dbg.message('Target.detachedFromTarget', { sessionId: 'CHILD' })
		expect(
			await rejection(
				pane.relay.cdp({
					conversationId: 'a',
					tabId,
					method: 'Runtime.enable',
					sessionId: 'CHILD',
				}),
			),
		).toMatchObject({ code: 'not-found' })
	})

	it('reports a second client at attach time and removes the tab it could not drive', async () => {
		const pane = setup()
		const made = vi.spyOn(pane.host, 'openAgentTab').mockImplementation((sessionId, sites) => {
			const result = BrowserPaneHost.prototype.openAgentTab.call(pane.host, sessionId, sites)
			if (result.ok)
				(result.tab.contents as unknown as { debugger: FakeDebugger }).debugger.held = true
			return result
		})
		expect(await rejection(pane.relay.open({ conversationId: 'a' }))).toMatchObject({
			code: 'debugger-busy',
		})
		expect(pane.host.agentTabs('a')).toHaveLength(0)
		expect((pane.pages[0] as FakePage).closed).toBe(true)
		made.mockRestore()
	})

	it('refuses every call while the person has the tab, and resumes at hand-back', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const call = () =>
			pane.relay.cdp({
				conversationId: 'a',
				tabId,
				method: 'Runtime.evaluate',
				params: { expression: '1' },
			})
		expect(pane.relay.takeOver('a', tabId)).toBe(true)
		expect(await rejection(call())).toMatchObject({ code: 'human-in-control' })
		expect(pane.host.handle('a', { kind: 'state' }).tabs[0]?.control).toBe('person')
		expect(pane.events).toContainEqual({
			kind: 'state',
			conversationId: 'a',
			tabId,
			state: 'person',
		})
		expect(pane.relay.handBack('a', tabId)).toBe(true)
		await expect(call()).resolves.toEqual({})
		expect(pane.events).toContainEqual({
			kind: 'state',
			conversationId: 'a',
			tabId,
			state: 'agent',
		})
		expect(pane.relay.takeOver('b', tabId)).toBe(false)
	})

	it('suspends the driver’s request interception during take-over and restores it at hand-back', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const dbg = (pane.pages[0] as FakePage).dbg
		dbg.message('Target.attachedToTarget', { sessionId: 'frame' })
		const params = { patterns: [{ urlPattern: '*' }] }
		await pane.relay.cdp({ conversationId: 'a', tabId, method: 'Fetch.enable', params })
		await pane.relay.cdp({
			conversationId: 'a',
			tabId,
			sessionId: 'frame',
			method: 'Fetch.enable',
			params,
		})
		await pane.relay.cdp({
			conversationId: 'a',
			tabId,
			method: 'Input.setIgnoreInputEvents',
			params: { ignore: true },
		})

		dbg.calls.length = 0
		expect(pane.relay.takeOver('a', tabId)).toBe(true)
		expect(dbg.calls).toEqual([
			{ method: 'Fetch.disable', params: {} },
			{ method: 'Fetch.disable', params: {}, sessionId: 'frame' },
			{ method: 'Input.setIgnoreInputEvents', params: { ignore: false } },
		])

		dbg.message('Target.detachedFromTarget', { sessionId: 'frame' })
		dbg.calls.length = 0
		expect(pane.relay.handBack('a', tabId)).toBe(true)
		expect(dbg.calls).toEqual([{ method: 'Fetch.enable', params }])
	})

	it('reports a detach and then refuses calls until the tab is opened again', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const dbg = (pane.pages[0] as FakePage).dbg
		dbg.attached = false
		dbg.emit('detach', {}, 'target closed')
		expect(pane.events).toContainEqual({
			kind: 'detached',
			conversationId: 'a',
			tabId,
			reason: 'target closed',
		})
		expect(
			await rejection(pane.relay.cdp({ conversationId: 'a', tabId, method: 'Runtime.enable' })),
		).toMatchObject({ code: 'not-found' })
		const reopened = await pane.relay.open({ conversationId: 'a' })
		expect(reopened.tabId).toBe(tabId)
		expect(dbg.attached).toBe(true)
	})

	it('filters what the page says and strips cookie headers', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const dbg = (pane.pages[0] as FakePage).dbg
		dbg.message('Network.dataReceived', { dataLength: 5 })
		dbg.message('Network.responseReceivedExtraInfo', { headers: { 'set-cookie': 's=1' } })
		dbg.message('Debugger.paused', {})
		dbg.message('Page.frameNavigated', { frame: { id: 'F' } })
		dbg.message('Network.responseReceived', {
			response: { url: 'http://x/', headers: { 'Set-Cookie': 's=1', 'content-type': 'text/html' } },
		})
		dbg.message('Runtime.consoleAPICalled', { type: 'log' }, 'CHILD')
		expect(pane.events.map((event) => (event.kind === 'cdp' ? event.method : event.kind))).toEqual([
			'Page.frameNavigated',
			'Network.responseReceived',
			'Runtime.consoleAPICalled',
		])
		const network = pane.events[1]
		expect(network).toMatchObject({
			kind: 'cdp',
			tabId,
			params: { response: { headers: { 'content-type': 'text/html' } } },
		})
		expect(JSON.stringify(network)).not.toMatch(/set-cookie/i)
		expect(pane.events[2]).toMatchObject({ sessionId: 'CHILD' })
	})

	it('forwards document lifecycle events during take-over while withholding page contents and form data', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const dbg = (pane.pages[0] as FakePage).dbg
		const form = {
			request: {
				url: 'http://x/post',
				method: 'POST',
				postData: 'pw=hunter2PASS',
				headers: {},
			},
		}
		// Before the take-over a body still never leaves the app.
		dbg.message('Network.requestWillBeSent', form)
		dbg.message('Fetch.requestPaused', {
			request: {
				url: 'http://x/post',
				postDataEntries: [{ bytes: 'aHVudGVyMg==' }],
			},
		})
		expect(JSON.stringify(pane.events)).not.toMatch(/hunter2|aHVudGVyMg|postData"/)
		expect(pane.events[0]).toMatchObject({
			params: { request: { url: 'http://x/post', hasPostData: true } },
		})
		dbg.message('Target.attachedToTarget', { sessionId: 'S' })
		pane.relay.takeOver('a', tabId)
		pane.events.length = 0
		dbg.message('Network.requestWillBeSent', form)
		dbg.message('Fetch.requestPaused', form)
		dbg.message('Runtime.consoleAPICalled', {
			type: 'log',
			args: [{ value: 'hunter2PASS' }],
		})
		dbg.message('Input.dragIntercepted', {})
		dbg.message('Page.screencastFrame', { data: 'FRAME', sessionId: 1 })
		dbg.message('Runtime.executionContextDestroyed', { executionContextId: 1 })
		dbg.message('Runtime.executionContextsCleared', {})
		dbg.message('Page.frameAttached', { frameId: 'F', parentFrameId: 'main' })
		dbg.message('Page.frameNavigated', { frame: { id: 'F' } }, 'S')
		dbg.message('Runtime.executionContextCreated', { context: { id: 2 } }, 'S')
		dbg.message('Page.loadEventFired', { timestamp: 1 }, 'S')
		dbg.message('Page.frameDetached', { frameId: 'F', reason: 'remove' })
		dbg.message('Target.detachedFromTarget', { sessionId: 'S' })
		expect(pane.events).toMatchObject([
			{ method: 'Runtime.executionContextDestroyed', params: { executionContextId: 1 } },
			{ method: 'Runtime.executionContextsCleared' },
			{ method: 'Page.frameAttached' },
			{ method: 'Page.frameNavigated', sessionId: 'S' },
			{ method: 'Runtime.executionContextCreated', sessionId: 'S', params: { context: { id: 2 } } },
			{ method: 'Page.loadEventFired', sessionId: 'S' },
			{ method: 'Page.frameDetached' },
			{ method: 'Target.detachedFromTarget' },
		])
		expect(JSON.stringify(pane.events)).not.toMatch(/hunter2|FRAME/)
		pane.relay.handBack('a', tabId)
		pane.events.length = 0
		dbg.message('Runtime.consoleAPICalled', { type: 'log' })
		expect(pane.events).toHaveLength(1)
	})

	it('resumes new child sessions for the person and announces surviving sessions after hand-back', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const dbg = (pane.pages[0] as FakePage).dbg
		dbg.message('Target.attachedToTarget', { sessionId: 'parent' })
		pane.relay.takeOver('a', tabId)
		pane.events.length = 0
		dbg.calls.length = 0
		dbg.message('Target.attachedToTarget', { sessionId: 'removed', waitingForDebugger: true })
		dbg.message('Target.detachedFromTarget', { sessionId: 'removed' })
		dbg.message(
			'Target.attachedToTarget',
			{ sessionId: 'frame', waitingForDebugger: true },
			'parent',
		)
		expect(pane.events).toEqual([])
		await expect(
			pane.relay.cdp({
				conversationId: 'a',
				tabId,
				sessionId: 'frame',
				method: 'Runtime.enable',
			}),
		).rejects.toMatchObject({ code: 'human-in-control' })
		expect(dbg.calls).toEqual([
			{ method: 'Runtime.runIfWaitingForDebugger', params: {}, sessionId: 'removed' },
			{ method: 'Runtime.runIfWaitingForDebugger', params: {}, sessionId: 'frame' },
		])
		pane.relay.handBack('a', tabId)
		expect(pane.events).toMatchObject([
			{ kind: 'state', state: 'agent' },
			{
				kind: 'cdp',
				method: 'Target.attachedToTarget',
				params: { sessionId: 'frame', waitingForDebugger: false },
				sessionId: 'parent',
			},
		])
		await pane.relay.cdp({
			conversationId: 'a',
			tabId,
			sessionId: 'frame',
			method: 'Runtime.enable',
		})
	})

	it('keeps a popup opened during take-over under the person’s control', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		pane.relay.takeOver('a', tabId)
		const opener = pane.pages[0] as FakePage
		expect(opener.openHandler?.({ url: 'http://127.0.0.1:9/popup' })).toMatchObject({
			action: 'allow',
		})
		expect(pane.host.handle('a', { kind: 'state' }).tabs.map((tab) => tab.owner)).toEqual([
			'agent',
			'person',
		])
		expect(pane.pages[1]?.partition).toBe(opener.partition)
		expect(pane.host.agentTabs('a')).toHaveLength(1)
		expect(pane.events.some((event) => event.kind === 'tab-added')).toBe(false)
	})

	it('ends a call in flight, a running script and the agent’s own page scripts when the person takes over', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const dbg = (pane.pages[0] as FakePage).dbg
		dbg.answers.set('Page.addScriptToEvaluateOnNewDocument', () => ({
			identifier: 'S1',
		}))
		await pane.relay.cdp({
			conversationId: 'a',
			tabId,
			method: 'Page.addScriptToEvaluateOnNewDocument',
			params: { source: 'setInterval(()=>0,10)' },
		})
		dbg.message('Target.attachedToTarget', { sessionId: 'frame' })
		dbg.answers.set('Page.addScriptToEvaluateOnNewDocument', () => ({ identifier: 'S2' }))
		await pane.relay.cdp({
			conversationId: 'a',
			tabId,
			sessionId: 'frame',
			method: 'Page.addScriptToEvaluateOnNewDocument',
			params: { source: 'setInterval(()=>0,10)' },
		})
		dbg.answers.set('Page.addScriptToEvaluateOnNewDocument', () => ({ identifier: 'world' }))
		await pane.relay.cdp({
			conversationId: 'a',
			tabId,
			method: 'Page.addScriptToEvaluateOnNewDocument',
			params: { source: '', worldName: 'utility' },
		})
		dbg.answers.set('Runtime.evaluate', () => new Promise(() => undefined))
		const waiting = pane.relay
			.cdp({
				conversationId: 'a',
				tabId,
				method: 'Runtime.evaluate',
				params: { expression: '1' },
			})
			.catch((error: unknown) => error)
		await Promise.resolve()
		pane.relay.takeOver('a', tabId)
		expect(await waiting).toMatchObject({ code: 'human-in-control' })
		const sent = dbg.calls.map((call) => call.method)
		expect(sent).toContain('Runtime.terminateExecution')
		expect(
			dbg.calls.filter((call) => call.method === 'Page.removeScriptToEvaluateOnNewDocument'),
		).toEqual([
			{ method: 'Page.removeScriptToEvaluateOnNewDocument', params: { identifier: 'S1' } },
			{
				method: 'Page.removeScriptToEvaluateOnNewDocument',
				params: { identifier: 'S2' },
				sessionId: 'frame',
			},
		])
	})

	it('refuses an oversize request, shrinks an oversize screenshot and refuses any other oversize answer', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const dbg = (pane.pages[0] as FakePage).dbg
		const huge = 'x'.repeat(MAX_RESULT_BYTES + 10)
		expect(
			await rejection(
				pane.relay.cdp({
					conversationId: 'a',
					tabId,
					method: 'Runtime.evaluate',
					params: { expression: 'y'.repeat(1024 * 1024) },
				}),
			),
		).toMatchObject({ code: 'too-large' })
		const bigPicture = Buffer.alloc(MAX_RESULT_BYTES)
		;(pane.pages[0] as FakePage).capture = async () => ({
			isEmpty: () => false,
			toPNG: () => bigPicture,
		})
		await expect(
			pane.relay.cdp({
				conversationId: 'a',
				tabId,
				method: 'Page.captureScreenshot',
				params: { format: 'png' },
			}),
		).resolves.toEqual({ data: 'small' })
		expect(pane.shrink).toHaveBeenCalledWith(
			bigPicture.toString('base64'),
			'png',
			expect.any(Number),
		)
		dbg.answers.set('DOM.getOuterHTML', () => ({ outerHTML: huge }))
		expect(
			await rejection(
				pane.relay.cdp({
					conversationId: 'a',
					tabId,
					method: 'DOM.getOuterHTML',
					params: { nodeId: 1 },
				}),
			),
		).toMatchObject({ code: 'too-large' })
	})

	it('takes the picture of a tab through Electron’s capture, hidden and awake, never the protocol', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const page = pane.pages[0] as FakePage
		const calls: unknown[][] = []
		const image = (empty: boolean) => ({
			isEmpty: () => empty,
			toPNG: () => Buffer.from('png-bytes'),
			toJPEG: (quality: number) => Buffer.from(`jpeg-${quality}`),
		})
		page.capture = async (...args) => {
			calls.push(args)
			return image(false)
		}
		const shot = (params?: Record<string, unknown>) =>
			pane.relay.cdp({ conversationId: 'a', tabId, method: 'Page.captureScreenshot', params })
		await expect(shot({ format: 'png' })).resolves.toEqual({
			data: Buffer.from('png-bytes').toString('base64'),
		})
		await expect(
			shot({ format: 'jpeg', quality: 40, clip: { x: 1, y: 2, width: 30, height: 20, scale: 1 } }),
		).resolves.toEqual({
			data: Buffer.from('jpeg-40').toString('base64'),
		})
		expect(calls[0]?.[1]).toEqual({ stayHidden: true, stayAwake: true })
		expect(calls[1]?.[0]).toEqual({ x: 1, y: 2, width: 30, height: 20 })
		// Nothing the capture cannot give as asked goes to it: a scaled clip stays a protocol call.
		const dbg = page.dbg
		dbg.answers.set('Page.captureScreenshot', () => ({ data: 'from-protocol' }))
		await expect(shot({ clip: { x: 0, y: 0, width: 5, height: 5, scale: 2 } })).resolves.toEqual({
			data: 'from-protocol',
		})
		await expect(shot({ captureBeyondViewport: true })).resolves.toEqual({ data: 'from-protocol' })
		expect(calls).toHaveLength(2)
		// A capture that fails, or comes back empty, is a clear refusal.
		page.capture = async () => image(true)
		expect(await rejection(shot())).toMatchObject({ code: 'cdp-error' })
		page.capture = async () => Promise.reject(new Error('gone'))
		expect(await rejection(shot())).toMatchObject({ code: 'cdp-error' })
	})

	describe('a picture of a view that has never made a frame', () => {
		const image = {
			isEmpty: () => false,
			toPNG: () => Buffer.from('png-bytes'),
			toJPEG: () => Buffer.from('jpeg-bytes'),
		}
		const refusal = () => Promise.reject(new Error('UnknownVizError'))
		const shot = (pane: ReturnType<typeof setup>, tabId: string) =>
			pane.relay.cdp({ conversationId: 'a', tabId, method: 'Page.captureScreenshot' })

		it('asks again when the first call is refused, and never moves the view for that', async () => {
			const pane = setup()
			const { tabId } = await pane.relay.open({ conversationId: 'a' })
			const page = pane.pages[0] as FakePage
			let calls = 0
			page.capture = () => (++calls === 1 ? refusal() : Promise.resolve(image))
			const before = [...page.placed]
			await expect(shot(pane, tabId)).resolves.toEqual({
				data: Buffer.from('png-bytes').toString('base64'),
			})
			expect(calls).toBe(2)
			expect(page.placed).toEqual(before)
		})

		it('shows one pixel of the view inside the window’s corner for a last try, then puts it back as it was', async () => {
			const pane = setup()
			await pane.relay.open({ conversationId: 'a' })
			const { tabId } = await pane.relay.open({ conversationId: 'b' })
			const page = pane.pages[1] as FakePage
			page.bounds = { x: 0, y: 0, width: 1280, height: 800 }
			const before = { ...page.bounds }
			const stackBefore = [...pane.stack]
			const seen: Array<{ visible: boolean; bounds: unknown; order: unknown[] }> = []
			page.framesSeenAt = []
			page.capture = () => {
				seen.push({ visible: page.visible, bounds: { ...page.bounds }, order: [...pane.stack] })
				// Only a view that is shown gives a picture.
				return page.visible ? Promise.resolve(image) : refusal()
			}
			await expect(
				pane.relay.cdp({ conversationId: 'b', tabId, method: 'Page.captureScreenshot' }),
			).resolves.toMatchObject({ data: expect.any(String) })
			expect(seen.slice(0, 3).every((s) => !s.visible)).toBe(true)
			const last = seen.at(-1)
			expect(last?.visible).toBe(true)
			// At its own size, with its top-left pixel on the window's last pixel and the rest outside.
			expect(last?.bounds).toEqual({ x: 999, y: 699, width: 1280, height: 800 })
			// Nothing else in the window moves.
			expect(last?.order).toEqual(stackBefore)
			// The capture waited for the view to have drawn: a frame was asked for while it was shown.
			expect(page.framesSeenAt).toEqual([{ visible: true, x: 999 }])
			expect(page.visible).toBe(false)
			expect(page.bounds).toEqual(before)
			expect(pane.stack).toEqual(stackBefore)
		})

		it('does not wait for ever for a frame from a view that draws none, and still asks for the picture', async () => {
			vi.useFakeTimers()
			try {
				const pane = setup()
				const { tabId } = await pane.relay.open({ conversationId: 'a' })
				const page = pane.pages[0] as FakePage
				page.drawsNoFrame = true
				let asked = 0
				page.capture = () => {
					asked += 1
					return page.visible ? Promise.resolve(image) : refusal()
				}
				const taken = shot(pane, tabId)
				await vi.advanceTimersByTimeAsync(500)
				await expect(taken).resolves.toMatchObject({ data: expect.any(String) })
				expect(asked).toBe(4)
			} finally {
				vi.useRealTimers()
			}
		})

		it('says in its error how many tries each mode took and the last refusal', async () => {
			const pane = setup()
			const { tabId } = await pane.relay.open({ conversationId: 'a' })
			;(pane.pages[0] as FakePage).capture = refusal
			expect(await rejection(shot(pane, tabId))).toMatchObject({
				message: expect.stringContaining('hidden 3, in the corner 3'),
			})
			expect(await rejection(shot(pane, tabId))).toMatchObject({
				message: expect.stringContaining('last refusal: UnknownVizError'),
			})
		})

		it('puts the view back when the picture never comes and the time limit ends the call', async () => {
			vi.useFakeTimers()
			try {
				const pane = setup()
				const { tabId } = await pane.relay.open({ conversationId: 'a' })
				const page = pane.pages[0] as FakePage
				const before = { ...page.bounds }
				page.capture = () => (page.visible ? new Promise(() => undefined) : refusal())
				const pending = rejection(shot(pane, tabId))
				await vi.advanceTimersByTimeAsync(30_000)
				expect(await pending).toMatchObject({ code: 'timeout' })
				expect(page.visible).toBe(false)
				expect(page.bounds).toEqual(before)
			} finally {
				vi.useRealTimers()
			}
		})

		it('does not move the tab the person is looking at', async () => {
			const pane = setup()
			const { tabId } = await pane.relay.open({ conversationId: 'a' })
			const page = pane.pages[0] as FakePage
			pane.host.handle('a', { kind: 'place', bounds: { x: 10, y: 20, width: 600, height: 400 } })
			const before = [...page.placed]
			page.capture = refusal
			await rejection(shot(pane, tabId))
			expect(page.placed).toEqual(before)
			expect(page.visible).toBe(true)
		})
	})

	it('gives a capture that never answers the same time limit as any call, with a clear timeout', async () => {
		vi.useFakeTimers()
		try {
			const pane = setup()
			const { tabId } = await pane.relay.open({ conversationId: 'a' })
			;(pane.pages[0] as FakePage).capture = () => new Promise(() => undefined)
			const pending = rejection(
				pane.relay.cdp({ conversationId: 'a', tabId, method: 'Page.captureScreenshot' }),
			)
			await vi.advanceTimersByTimeAsync(30_000)
			expect(await pending).toMatchObject({ code: 'timeout' })
		} finally {
			vi.useRealTimers()
		}
	})

	it('opens an additional agent tab under the conversation cap, address and person controls', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({
			conversationId: 'a',
			rules: { deny: ['blocked.invalid'] },
		})
		const newTab = (url?: string) =>
			pane.relay.newTab({
				conversationId: 'a',
				tabId,
				...(url ? { url } : {}),
			})
		await expect(newTab('https://blocked.invalid/')).rejects.toMatchObject({
			code: 'address-refused',
		})
		await expect(newTab('file:///outside')).rejects.toMatchObject({ code: 'address-refused' })
		expect(pane.host.agentTabs('a')).toHaveLength(1)
		const second = await newTab('https://fixture.invalid/')
		expect(second.tabId).not.toBe(tabId)
		pane.relay.takeOver('a', second.tabId)
		await expect(newTab()).rejects.toMatchObject({ code: 'human-in-control' })
		expect(() => pane.relay.close({ conversationId: 'a', tabId: second.tabId })).toThrow(
			'hand back',
		)
		pane.relay.handBack('a', second.tabId)
		for (let count = 2; count < MAX_AGENT_BROWSER_TABS; count++) await newTab()
		await expect(newTab()).rejects.toMatchObject({ code: 'tab-cap' })
		pane.relay.close({ conversationId: 'a', tabId: second.tabId })
		await expect(newTab()).resolves.toMatchObject({ tabId: expect.any(String) })
	})

	it('announces a popup of the agent’s page as an agent tab, attached before its address loads', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		const opener = pane.pages[0] as FakePage
		expect(opener.openHandler?.({ url: 'http://127.0.0.1:9/popup' })).toEqual({ action: 'deny' })
		await vi.waitFor(() =>
			expect(pane.events.some((event) => event.kind === 'tab-added')).toBe(true),
		)
		const popup = pane.pages[1] as FakePage
		const added = pane.events.find((event) => event.kind === 'tab-added')
		expect(added).toMatchObject({ conversationId: 'a', openerTabId: tabId })
		expect(popup.dbg.attached).toBe(true)
		expect(pane.host.agentTabs('a')).toHaveLength(2)
		await vi.waitFor(() =>
			expect(popup.loaded).toEqual(['about:blank', 'http://127.0.0.1:9/popup']),
		)
		expect(
			pane.host.handle('a', { kind: 'state' }).tabs.filter((tab) => tab.owner === 'agent'),
		).toHaveLength(2)
	})

	it('turns a popup to a file outside the work folder away', async () => {
		const pane = setup()
		await pane.relay.open({ conversationId: 'a' })
		;(pane.pages[0] as FakePage).openHandler?.({ url: 'file:///etc/passwd' })
		expect(pane.pages).toHaveLength(1)
		expect(pane.host.handle('a', { kind: 'state' }).notice).toBeTruthy()
	})

	it('tells the engine when the person closes the tab, and detaches', async () => {
		const pane = setup()
		const { tabId } = await pane.relay.open({ conversationId: 'a' })
		pane.host.handle('a', { kind: 'close', tabId })
		expect(pane.events).toContainEqual({ kind: 'tab-closed', conversationId: 'a', tabId })
		expect((pane.pages[0] as FakePage).dbg.attached).toBe(false)
		expect(
			await rejection(pane.relay.cdp({ conversationId: 'a', tabId, method: 'Runtime.enable' })),
		).toMatchObject({ code: 'not-found' })
	})

	it('lets go on close, conversation end, engine restart, setting change and window close', async () => {
		const pane = setup()
		const a = await pane.relay.open({ conversationId: 'a' })
		const b = await pane.relay.open({ conversationId: 'b' })
		pane.relay.close({ conversationId: 'a', tabId: a.tabId })
		expect((pane.pages[0] as FakePage).dbg.attached).toBe(false)
		expect(pane.host.agentTabs('a')).toHaveLength(0)
		// Engine restart: detached, tab kept for the next open to reuse.
		pane.relay.releaseAll('engine-restarted', false)
		expect((pane.pages[1] as FakePage).dbg.attached).toBe(false)
		expect(pane.host.agentTabs('b')).toHaveLength(1)
		const again = await pane.relay.open({ conversationId: 'b' })
		expect(again.tabId).toBe(b.tabId)
		// A setting that changes the partition closes the tabs too.
		pane.relay.releaseAll('browser-cookies-changed', true)
		expect(pane.host.agentTabs('b')).toHaveLength(0)
		await pane.relay.open({ conversationId: 'a' })
		pane.relay.conversationEnded('a')
		expect(pane.host.agentTabs('a')).toHaveLength(0)
		await pane.relay.open({ conversationId: 'b' })
		const last = pane.pages.at(-1) as FakePage
		pane.host.dispose()
		expect(last.closed).toBe(true)
		expect(pane.events.at(-1)).toMatchObject({ kind: 'tab-closed', conversationId: 'b' })
	})

	it('lets go of one conversation’s tabs when its engine goes, and leaves the others driven', async () => {
		const pane = setup()
		const a = await pane.relay.open({ conversationId: 'a' })
		const b = await pane.relay.open({ conversationId: 'b' })
		pane.relay.releaseConversation('a', 'engine-restarted', false)
		expect((pane.pages[0] as FakePage).dbg.attached).toBe(false)
		expect((pane.pages[1] as FakePage).dbg.attached).toBe(true)
		// The tab stays for the next open to reuse; the other conversation is untouched.
		expect(pane.host.agentTabs('a')).toHaveLength(1)
		expect((await pane.relay.open({ conversationId: 'a' })).tabId).toBe(a.tabId)
		await pane.relay.cdp({
			conversationId: 'b',
			tabId: b.tabId,
			method: 'Runtime.enable',
		})
		pane.relay.releaseConversation('a', 'engine-restarted', true)
		expect(pane.host.agentTabs('a')).toHaveLength(0)
	})

	it('gives up on a call the page never answers', async () => {
		vi.useFakeTimers()
		try {
			const pane = setup()
			const relay = new AgentPaneRelay({
				callMs: 1000,
				debuggerOf: (c: WebContents) => (c as unknown as { debugger: DebuggerLike }).debugger,
			})
			relay.addHost(pane.host)
			const { tabId } = await relay.open({ conversationId: 'a' })
			const dbg = (pane.pages.at(-1) as FakePage).dbg
			dbg.answers.set('Runtime.evaluate', () => new Promise(() => undefined))
			const pending = relay.cdp({
				conversationId: 'a',
				tabId,
				method: 'Runtime.evaluate',
				params: { expression: '1' },
			})
			const settled = pending.catch((error) => error)
			await vi.advanceTimersByTimeAsync(1000)
			expect(await settled).toMatchObject({ code: 'timeout' })
		} finally {
			vi.useRealTimers()
		}
	})
})

afterEach(() => {
	vi.useRealTimers()
})
