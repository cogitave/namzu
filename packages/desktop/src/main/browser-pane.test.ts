import type { BrowserWindow, Input, Session, WebContentsView } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserCookieScope } from '../shared/settings-protocol.js'
import { BrowserPaneHost, partitionOf } from './browser-pane.js'

type Before = (
	details: { url: string; webContentsId?: number },
	callback: (response: { cancel: boolean }) => void,
) => void

/** A page whose only job is to be a view with an id and a partition. */
type OpenHandler = (details: { url: string }) => {
	action: string
	createWindow?: () => unknown
}
const openHandlers = new Map<number, OpenHandler>()
const destroyedListeners = new Map<number, () => void>()

type BeforeInput = (event: { preventDefault(): void }, input: Input) => void

function fakeView(
	id: number,
	partition: string,
	onInput?: (listener: BeforeInput) => void,
): WebContentsView {
	const contents = {
		id,
		partition,
		getURL: () => '',
		on: (event: string, listener: BeforeInput) => {
			if (event === 'before-input-event') onInput?.(listener)
		},
		setWindowOpenHandler: (handler: OpenHandler) => openHandlers.set(id, handler),
		once: (event: string, listener: () => void) => {
			if (event === 'destroyed') destroyedListeners.set(id, listener)
		},
		isDestroyed: () => false,
		loadURL: () => Promise.resolve(),
		close: () => undefined,
		navigationHistory: { canGoBack: () => false, canGoForward: () => false },
	}
	return { webContents: contents, setBounds: () => undefined } as unknown as WebContentsView
}

function setup(workFolders: Record<string, string>) {
	let scope: BrowserCookieScope = 'quit'
	let next = 1
	const requests = new Map<string, Before>()
	const views: WebContentsView[] = []
	const keyListeners: BeforeInput[] = []
	const forward = vi.fn().mockResolvedValue(undefined)
	const host = new BrowserPaneHost({
		window: {
			webContents: { focus: () => undefined, executeJavaScript: forward },
			isDestroyed: () => false,
			contentView: { addChildView: () => undefined, removeChildView: () => undefined },
		} as unknown as BrowserWindow,
		createView: (partition) => {
			const view = fakeView(next++, partition, (listener) => keyListeners.push(listener))
			views.push(view)
			return view
		},
		sessionOf: (partition) =>
			({
				setPermissionRequestHandler: () => undefined,
				setPermissionCheckHandler: () => undefined,
				setDevicePermissionHandler: () => undefined,
				on: () => undefined,
				webRequest: { onBeforeRequest: (handler: Before) => requests.set(partition, handler) },
			}) as unknown as Session,
		workFolder: (sessionId) => workFolders[sessionId],
		caseless: false,
		send: () => undefined,
		cookieScope: () => scope,
	})
	return {
		host,
		keyListeners,
		forward,
		requests,
		views,
		scope: (value: BrowserCookieScope) => {
			scope = value
		},
		partitions: () =>
			views.map((view) => (view.webContents as unknown as { partition: string }).partition),
	}
}

it('reports when the requested tab is gone before control can change', () => {
	const { host } = setup({})
	const state = host.handle('a', { kind: 'takeover', tabId: 'closed-tab' })
	expect(state.notice).toBe('Could not change control. The tab is no longer available.')
})

describe('the partition a browser tab lives in', () => {
	it('is one shared partition until the app quits, a persistent one across restarts, one per conversation otherwise', () => {
		expect(partitionOf('quit', 'a')).toBe(partitionOf('quit', 'b'))
		expect(partitionOf('quit', 'a')).not.toMatch(/^persist:/)
		expect(partitionOf('restarts', 'a')).toBe('persist:namzu-browser')
		expect(partitionOf('restarts', 'a')).toBe(partitionOf('restarts', 'b'))
		expect(partitionOf('conversation', 'a')).not.toBe(partitionOf('conversation', 'b'))
		expect(partitionOf('conversation', 'a')).not.toMatch(/^persist:/)
		expect(partitionOf('conversation', 'a')).not.toBe(partitionOf('quit', 'a'))
	})

	it('is chosen when a tab is made, so a change reaches new tabs and leaves open ones alone', () => {
		const pane = setup({})
		pane.host.handle('a', { kind: 'new' })
		pane.scope('restarts')
		pane.host.handle('a', { kind: 'new' })
		pane.scope('conversation')
		pane.host.handle('a', { kind: 'new' })
		pane.host.handle('b', { kind: 'new' })
		const [first, second, third, fourth] = pane.partitions()
		expect(first).toBe(partitionOf('quit', 'a'))
		expect(second).toBe('persist:namzu-browser')
		expect(third).toBe(partitionOf('conversation', 'a'))
		expect(fourth).toBe(partitionOf('conversation', 'b'))
		expect(third).not.toBe(fourth)
	})
})

describe('the agent site rules when two windows share a partition', () => {
	it('are judged by whichever window holds the tab, through the one handler', () => {
		const handlers: Before[] = []
		const sessions = new Map<string, unknown>()
		const make = (firstId: number) => {
			let next = firstId
			return new BrowserPaneHost({
				window: {
					isDestroyed: () => false,
					contentView: { addChildView: () => undefined, removeChildView: () => undefined },
				} as unknown as BrowserWindow,
				createView: (partition) => {
					const view = fakeView(next++, partition)
					Object.assign(view.webContents, { setBackgroundThrottling: () => undefined })
					Object.assign(view, { setVisible: () => undefined, setBounds: () => undefined })
					return view
				},
				sessionOf: (partition) => {
					if (!sessions.has(partition))
						sessions.set(partition, {
							setPermissionRequestHandler: () => undefined,
							setPermissionCheckHandler: () => undefined,
							setDevicePermissionHandler: () => undefined,
							on: () => undefined,
							webRequest: { onBeforeRequest: (handler: Before) => handlers.push(handler) },
						})
					return sessions.get(partition) as Session
				},
				workFolder: () => '/work/a',
				caseless: false,
				send: () => undefined,
				cookieScope: () => 'restarts',
			})
		}
		const one = make(1)
		const two = make(100)
		one.openAgentTab('a', { deny: ['bad.test'] })
		two.openAgentTab('b', { deny: ['worse.test'] })
		// Electron keeps one handler per session, so only one is installed, and it asks both windows.
		expect(handlers).toHaveLength(1)
		const answer = (url: string, webContentsId: number) => {
			const callback = vi.fn()
			;(handlers[0] as Before)({ url, webContentsId, resourceType: 'mainFrame' } as never, callback)
			return callback.mock.calls[0]?.[0].cancel
		}
		expect(answer('https://bad.test/', 1)).toBe(true)
		expect(answer('https://worse.test/', 100)).toBe(true)
		expect(answer('https://worse.test/', 1)).toBe(false)
		expect(answer('https://ok.test/', 100)).toBe(false)
		two.dispose()
		expect(answer('https://worse.test/', 100)).toBe(false)
	})
})

describe('files on a partition that conversations share', () => {
	it('are judged by the work folder of the conversation whose tab asked', () => {
		const pane = setup({ a: '/work/a', b: '/work/b' })
		pane.host.handle('a', { kind: 'new' })
		pane.host.handle('b', { kind: 'new' })
		const shared = pane.requests.get(partitionOf('quit', 'a'))
		expect(shared).toBeDefined()
		const answer = (url: string, webContentsId?: number) => {
			const callback = vi.fn()
			;(shared as Before)(
				{ url, ...(webContentsId === undefined ? {} : { webContentsId }) },
				callback,
			)
			return callback.mock.calls[0]?.[0].cancel
		}
		// The first view belongs to conversation a, the second to b.
		expect(answer('file:///work/a/index.html', 1)).toBe(false)
		expect(answer('file:///work/b/index.html', 1)).toBe(true)
		expect(answer('file:///work/b/index.html', 2)).toBe(false)
		expect(answer('file:///work/a/index.html', 2)).toBe(true)
		// A request from no known tab may load no file; the web is open to all.
		expect(answer('file:///work/a/index.html')).toBe(true)
		expect(answer('https://example.com/', 1)).toBe(false)
	})
})

describe('a page that opens a window', () => {
	function opened() {
		const pane = setup({})
		pane.host.handle('a', { kind: 'new' })
		const opener = openHandlers.get(1)
		if (!opener) throw new Error('the first tab has no open handler')
		return { pane, opener }
	}

	it('gets a tab that is the popup itself, so a sign-in page keeps its opener and its form', () => {
		const { pane, opener } = opened()
		for (const url of ['', 'about:blank', 'https://accounts.example.com/signin']) {
			const answer = opener({ url })
			expect(answer.action).toBe('allow')
			expect(answer.createWindow?.()).toBe(pane.views[pane.views.length - 1]?.webContents)
		}
		expect(pane.views).toHaveLength(4)
	})

	it('is refused when the address is not a web address, with no tab made', () => {
		const { pane, opener } = opened()
		expect(opener({ url: 'javascript:alert(1)' }).action).toBe('deny')
		expect(opener({ url: 'file:///etc/passwd' }).action).toBe('deny')
		expect(pane.views).toHaveLength(1)
	})

	it('takes its tab away when the page closes its own window', () => {
		const { pane, opener } = opened()
		opener({ url: '' })
		expect(pane.host.handle('a', { kind: 'state' }).tabs).toHaveLength(2)
		destroyedListeners.get(2)?.()
		expect(pane.host.handle('a', { kind: 'state' }).tabs).toHaveLength(1)
	})
})

it('forwards only pane focus chords from the attached guest', () => {
	const pane = setup({})
	pane.host.handle('a', { kind: 'new' })
	const mac = process.platform === 'darwin'
	const send = (over: Partial<Input>) => {
		const preventDefault = vi.fn()
		const [listener] = pane.keyListeners
		expect(listener).toBeDefined()
		listener?.(
			{ preventDefault },
			{
				type: 'keyDown',
				isAutoRepeat: false,
				isComposing: false,
				key: 'J',
				code: 'KeyJ',
				shift: true,
				control: !mac,
				meta: mac,
				alt: false,
				location: 0,
				modifiers: [],
				...over,
			},
		)
		return preventDefault
	}
	expect(send({})).not.toHaveBeenCalled()
	pane.host.handle('a', { kind: 'place', bounds: { x: 0, y: 0, width: 300, height: 200 } })
	for (const over of [
		{ code: 'KeyB' },
		{ code: 'KeyF' },
		{ code: 'Tab' },
		{ shift: false },
		{ alt: true },
		{ modifiers: ['altGr'] },
		{ control: false, meta: false },
		{ isComposing: true },
	]) {
		expect(send(over)).not.toHaveBeenCalled()
	}
	expect(pane.forward).not.toHaveBeenCalled()
	for (const [code, action] of [
		['KeyJ', 'next-pane'],
		['KeyH', 'previous-pane'],
		['KeyM', 'focus-conversation'],
	]) {
		expect(send({ code })).toHaveBeenCalledOnce()
		expect(send({ code, type: 'keyUp' })).toHaveBeenCalledOnce()
		expect(pane.forward).toHaveBeenLastCalledWith(expect.stringContaining(action))
	}
	expect(pane.forward).toHaveBeenCalledTimes(3)
})
