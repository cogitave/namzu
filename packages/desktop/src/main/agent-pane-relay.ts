import type { WebContents } from 'electron'
import type { BrowserTabControl } from '../shared/browser-pane.js'
import {
	type AddressRules,
	type SiteRules,
	cleanPath,
	isAbsolutePath,
	isInside,
	resolveAddress,
	siteAllowed,
} from './browser-address.js'
import type { AgentTabEvent, AgentTabHandle, BrowserPaneHost } from './browser-pane.js'

/**
 * The only door between an agent and the pages of the Browser pane.
 *
 * The engine drives a page with the browser protocol (CDP). Here it does so through the page's own
 * in-process debugger, never a debugging port: nothing in the app listens, and no `/json` address
 * exists. The relay attaches that debugger to a tab only when the tab is the agent's (opened for it
 * by `BrowserPaneHost`, in the conversation that asks) and refuses every other tab, so a page the
 * person opened, a tab of another conversation, the app's own window and a made-up id are all out of
 * reach. A call goes through four checks before it reaches the page, and none depends on the engine
 * being well behaved:
 *
 * 1. the tab and, if given, the child session belong to that conversation;
 * 2. the method is on the allowlist below, with the exceptions inside the allowed domains (cookies,
 *    storage, downloads, the user agent, files read by path) refused;
 * 3. an address a call would load (`Page.navigate`, a rewritten request) passes the same rules as
 *    an address the person types, plus the site rules the engine gave when it opened the tab, and
 *    the request has the shape and size the relay expects;
 * 4. the tab is not taken over by the person.
 *
 * The session's request filter in the host stays under all of this as a backstop. The relay never
 * records a call's parameters, which can hold what a person typed: only a method name and sizes
 * leave it, through `note`.
 */

/** The largest request and result, in bytes. A screenshot over the result limit is re-encoded first. */
export const MAX_REQUEST_BYTES = 1024 * 1024
export const MAX_RESULT_BYTES = 4 * 1024 * 1024
/** How many calls one conversation may have in flight at once. */
const MAX_IN_FLIGHT = 64
/** How long one call may take before it is given up on; a screenshot gets less. */
const CALL_MS = 60_000
const SCREENSHOT_MS = 30_000

export type RelayErrorCode =
	| 'unavailable'
	| 'no-window'
	| 'not-found'
	| 'tab-cap'
	| 'human-in-control'
	| 'method-refused'
	| 'address-refused'
	| 'too-large'
	| 'debugger-busy'
	| 'detached'
	| 'busy'
	| 'timeout'
	| 'cdp-error'

/** What a refused or failed call says. `code` is for the engine; `message` is plain words. */
export class RelayError extends Error {
	constructor(
		readonly code: RelayErrorCode,
		message: string,
	) {
		super(message)
		this.name = 'RelayError'
	}
}

/** What an agent tab's debugger offers; Electron's `webContents.debugger` is this. */
export interface DebuggerLike {
	attach(protocolVersion?: string): void
	detach(): void
	isAttached(): boolean
	sendCommand(method: string, params?: object, sessionId?: string): Promise<unknown>
	on(event: 'message', listener: (...args: unknown[]) => void): unknown
	on(event: 'detach', listener: (...args: unknown[]) => void): unknown
	removeListener(event: 'message' | 'detach', listener: (...args: unknown[]) => void): unknown
}

export type RelayEvent =
	| {
			kind: 'cdp'
			conversationId: string
			tabId: string
			method: string
			params: unknown
			sessionId?: string
	  }
	| {
			kind: 'tab-added'
			conversationId: string
			tabId: string
			openerTabId?: string
			targetInfo: unknown
	  }
	| { kind: 'tab-closed'; conversationId: string; tabId: string }
	| { kind: 'detached'; conversationId: string; tabId: string; reason: string }
	| { kind: 'state'; conversationId: string; tabId: string; state: BrowserTabControl }

export interface AgentPaneRelayDeps {
	/** The window that should hold a conversation's first agent tab (the focused one). */
	preferredHost?: () => BrowserPaneHost | undefined
	/**
	 * Re-encodes a screenshot's base64 data to fit `maxChars` characters, or returns undefined when it
	 * cannot. Electron's image codec lives behind it so the relay has no Electron in it.
	 */
	shrinkImage?: (data: string, format: string, maxChars: number) => Promise<string | undefined>
	/** Method names and sizes only, for diagnostics. Never a parameter. */
	note?: (what: string, detail: { method?: string; bytes?: number; code?: string }) => void
	/** The debugger of a page; Electron's by default. */
	debuggerOf?: (contents: WebContents) => DebuggerLike
	callMs?: number
	screenshotMs?: number
}

interface Driven {
	conversationId: string
	host: BrowserPaneHost
	tab: AgentTabHandle
	dbg: DebuggerLike
	/** Child sessions (frames in other processes, workers) the page announced, by id. */
	children: Set<string>
	/** Child attachments the driver can initialize once the person hands back the tab. */
	deferredChildren: Map<string, { params: object; sessionId?: string }>
	/** Interception settings to suspend during take-over, by debugger session. */
	fetch: Map<string | undefined, object>
	/** Sessions in which the driver disabled native page input. */
	ignoredInput: Set<string | undefined>
	attached: boolean
	inFlight: number
	/** Rejects each call now waiting on the page, so a take-over can end them. */
	pending: Set<(error: RelayError) => void>
	/** Scripts the agent set to run in every new document, so a take-over can remove them. */
	scripts: Map<string | undefined, Set<string>>
	onMessage: (...args: unknown[]) => void
	onDetach: (...args: unknown[]) => void
}

/** How many times a refused capture of a view is tried before the view is put just outside the window. */
const HIDDEN_CAPTURE_TRIES = 3

/** How many tries a picture took in each mode, and the last refusal; it is put in the error that ends the call. */
interface PictureTrace {
	hidden: number
	corner: number
	stage: 'hidden' | 'corner'
	last?: string
}

function describeTrace(trace: PictureTrace): string {
	const last = trace.last ? `, last refusal: ${trace.last.slice(0, 200)}` : ''
	return `(picture tries: hidden ${trace.hidden}, in the corner ${trace.corner}, ended while ${trace.stage}${last})`
}

/**
 * The most a capture waits for the page to draw before it asks anyway. A page whose view makes no
 * frame never runs an animation frame, so the wait has an end of its own.
 */
const FRAME_WAIT_MS = 500

/**
 * Settles once the page has drawn two frames, or after `FRAME_WAIT_MS`, whichever is first; a page
 * that cannot run script just goes on to the capture.
 */
async function frameDrawn(contents: WebContents): Promise<void> {
	if (typeof contents.executeJavaScript !== 'function') return
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		await Promise.race([
			contents.executeJavaScript(
				'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))',
			),
			new Promise<void>((done) => {
				timer = setTimeout(done, FRAME_WAIT_MS)
			}),
		])
	} catch {
		// A page that refuses script is still asked for its picture.
	} finally {
		if (timer) clearTimeout(timer)
	}
}

interface PictureRequest {
	format: 'png' | 'jpeg'
	quality: number
	rect?: { x: number; y: number; width: number; height: number }
}

/**
 * A screenshot call Electron's capture can answer as it is: PNG or JPEG of the viewport or a clip at
 * scale 1. Anything else (WebP, a page beyond the viewport, a scaled clip) stays a protocol call.
 */
function pictureRequest(
	params: Record<string, unknown> | undefined,
	contents: WebContents,
): PictureRequest | undefined {
	if (typeof contents.capturePage !== 'function') return undefined
	const format = params?.format ?? 'png'
	if (format !== 'png' && format !== 'jpeg') return undefined
	if (params?.captureBeyondViewport === true) return undefined
	const quality =
		typeof params?.quality === 'number' && params.quality >= 0 && params.quality <= 100
			? Math.round(params.quality)
			: 90
	const clip = asObject(params?.clip)
	if (!clip) return { format, quality }
	const { x, y, width, height, scale } = clip
	if (scale !== undefined && scale !== 1) return undefined
	if (![x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n)))
		return undefined
	if ((width as number) <= 0 || (height as number) <= 0) return undefined
	return {
		format,
		quality,
		rect: {
			x: Math.round(x as number),
			y: Math.round(y as number),
			width: Math.max(1, Math.round(width as number)),
			height: Math.max(1, Math.round(height as number)),
		},
	}
}

// ---- What may be called -------------------------------------------------------------------------

/** Domains whose methods are all open, bar the exceptions in `REFUSED`. */
const OPEN_DOMAINS = new Set(['Runtime', 'DOM', 'Log', 'Accessibility', 'Emulation'])

/** Methods open in domains that are otherwise shut. Everything not here or above is refused. */
const OPEN_METHODS = new Set([
	'Browser.getVersion',
	// Input, method by method: a drag can carry files by path, so it is screened (see `screenMethod`).
	'Input.dispatchKeyEvent',
	'Input.dispatchMouseEvent',
	'Input.dispatchTouchEvent',
	'Input.dispatchDragEvent',
	'Input.insertText',
	'Input.imeSetComposition',
	'Input.emulateTouchFromMouseEvent',
	'Input.synthesizeScrollGesture',
	'Input.synthesizePinchGesture',
	'Input.synthesizeTapGesture',
	'Input.setIgnoreInputEvents',
	'Input.setInterceptDrags',
	'Input.cancelDragging',
	// The page itself: load, reload, history, scripts that run on each document, pictures, dialogs.
	'Page.enable',
	'Page.disable',
	'Page.navigate',
	'Page.reload',
	'Page.stopLoading',
	'Page.getFrameTree',
	'Page.getNavigationHistory',
	'Page.navigateToHistoryEntry',
	'Page.resetNavigationHistory',
	'Page.addScriptToEvaluateOnNewDocument',
	'Page.removeScriptToEvaluateOnNewDocument',
	'Page.setLifecycleEventsEnabled',
	'Page.createIsolatedWorld',
	'Page.bringToFront',
	'Page.captureScreenshot',
	'Page.printToPDF',
	'Page.setBypassCSP',
	'Page.setInterceptFileChooserDialog',
	'Page.handleJavaScriptDialog',
	'Page.setDocumentContent',
	'Page.getLayoutMetrics',
	'Page.startScreencast',
	'Page.stopScreencast',
	'Page.screencastFrameAck',
	// The network's request lifecycle. No cookie, no cache wipe, no loading a URL by itself.
	'Network.enable',
	'Network.disable',
	'Network.setCacheDisabled',
	'Network.setExtraHTTPHeaders',
	'Network.emulateNetworkConditions',
	'Network.setBypassServiceWorker',
	'Network.getResponseBody',
	// Interception. A stream of a body is not offered.
	'Fetch.enable',
	'Fetch.disable',
	'Fetch.continueRequest',
	'Fetch.fulfillRequest',
	'Fetch.failRequest',
	'Fetch.continueResponse',
	'Fetch.continueWithAuth',
	'Fetch.getResponseBody',
	// The child sessions of this page only; making or listing other targets belongs to the pane.
	'Target.setAutoAttach',
	'Target.getTargetInfo',
	'Target.detachFromTarget',
])

/** Refused even inside an open domain. */
const REFUSED = new Set([
	// The user agent says who is asking; the page is the person's own browser.
	'Emulation.setUserAgentOverride',
	// A file read by its path on the disk.
	'DOM.getFileInfo',
])

/** The network events the host reads. Body-by-body events and socket frames are dropped. */
const NETWORK_EVENTS = new Set([
	'Network.requestWillBeSent',
	'Network.responseReceived',
	'Network.loadingFinished',
	'Network.loadingFailed',
	'Network.requestServedFromCache',
])

const EVENT_DOMAINS = new Set(['Page', 'Runtime', 'Fetch', 'DOM', 'Input', 'Log', 'Accessibility'])
const TARGET_EVENTS = new Set([
	'Target.attachedToTarget',
	'Target.detachedFromTarget',
	'Target.targetCrashed',
])

export interface MethodContext {
	rules: AddressRules
	sites: SiteRules | undefined
	/** The session id the call names, already known to belong to the tab; undefined for the page's own. */
	children: ReadonlySet<string>
	sessionId: string | undefined
}

export type Screened =
	| { ok: true; params: Record<string, unknown> | undefined }
	| { ok: false; code: 'method-refused' | 'address-refused'; message: string }

const WORDS_METHOD = 'Namzu does not let a browser tab be used that way.'
const WORDS_ADDRESS = 'That address is not open to Namzu here.'

/**
 * An address a call would load, judged like one the person types plus the site rules. Only an
 * absolute address is accepted (a call is not a place for a bare host). Returns the address to load.
 */
export function screenAddress(
	url: unknown,
	rules: AddressRules,
	sites: SiteRules | undefined,
): string | undefined {
	if (typeof url !== 'string') return undefined
	if (url === 'about:blank') return url
	let parsed: URL
	try {
		parsed = new URL(url)
	} catch {
		return undefined
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'file:')
		return undefined
	const found = resolveAddress(url, rules)
	if (!found.ok || !siteAllowed(found.url, sites)) return undefined
	return found.url
}

/** Whether every file named is an absolute path inside the work folder. An empty list names none. */
function filesInside(files: unknown, rules: AddressRules, required: boolean): boolean {
	if (files === undefined) return !required
	if (!Array.isArray(files)) return false
	if (files.length === 0) return true
	const root = rules.workFolder
	return (
		root !== undefined &&
		files.every(
			(file) =>
				typeof file === 'string' &&
				isAbsolutePath(file) &&
				isInside(root, cleanPath(file), rules.caseless),
		)
	)
}

/**
 * Whether a call may go to the page, and with what parameters. Pure: no page, no Electron, so every
 * row of the policy has a test. A call that carries an address is returned with the address the
 * rules resolved, not the one asked for.
 */
export function screenMethod(
	method: string,
	params: Record<string, unknown> | undefined,
	context: MethodContext,
): Screened {
	const refused = (code: 'method-refused' | 'address-refused', message: string): Screened => ({
		ok: false,
		code,
		message,
	})
	const domain = method.slice(0, method.indexOf('.'))
	if (REFUSED.has(method) || !(OPEN_DOMAINS.has(domain) || OPEN_METHODS.has(method)))
		return refused('method-refused', WORDS_METHOD)
	switch (method) {
		case 'Page.navigate': {
			const url = screenAddress(params?.url, context.rules, context.sites)
			return url === undefined
				? refused('address-refused', WORDS_ADDRESS)
				: { ok: true, params: { ...params, url } }
		}
		case 'Fetch.continueRequest': {
			// A request may be sent on to another address; that address is judged like any other.
			if (params?.url === undefined) return { ok: true, params }
			const url = screenAddress(params.url, context.rules, context.sites)
			return url === undefined
				? refused('address-refused', WORDS_ADDRESS)
				: { ok: true, params: { ...params, url } }
		}
		case 'DOM.setFileInputFiles': {
			// A file may be given to a page's file field only from inside the work folder.
			return filesInside(params?.files, context.rules, true)
				? { ok: true, params }
				: refused('address-refused', WORDS_ADDRESS)
		}
		case 'Input.dispatchDragEvent': {
			// A drop may carry files by path; they are judged like a file field's, and none is fine.
			const data = asObject(params?.data)
			return filesInside(data?.files, context.rules, false)
				? { ok: true, params }
				: refused('address-refused', WORDS_ADDRESS)
		}
		case 'Target.setAutoAttach':
		case 'Target.getTargetInfo':
			return { ok: true, params }
		case 'Target.detachFromTarget': {
			// Only a child session this page announced may be let go; the page's own stays.
			const id = params?.sessionId
			return typeof id === 'string' && context.children.has(id)
				? { ok: true, params }
				: refused('method-refused', WORDS_METHOD)
		}
		default:
			return { ok: true, params }
	}
}

const COOKIE_NAME = /^(set-)?cookie2?$/i

/** A header map ({name: value}) or a header list ([{name, value}]) without the cookie headers. */
function withoutCookies(headers: unknown): unknown {
	if (Array.isArray(headers))
		return headers.filter((entry) => {
			const name = asObject(entry)?.name
			return !(typeof name === 'string' && COOKIE_NAME.test(name))
		})
	const map = asObject(headers)
	if (!map) return headers
	const kept: Record<string, unknown> = {}
	for (const [name, value] of Object.entries(map)) if (!COOKIE_NAME.test(name)) kept[name] = value
	return kept
}

/**
 * Keeps cookie headers out of a network or interception event: the agent reads a page, not the
 * person's cookies (a `Set-Cookie` of an HttpOnly cookie included). Covers the request, the
 * response, the response a redirect answered with, and a paused request's response headers.
 */
function scrubHeaders(params: unknown): unknown {
	const object = asObject(params)
	if (!object) return params
	const copy = { ...object }
	for (const key of ['request', 'response', 'redirectResponse']) {
		const part = asObject(copy[key])
		if (part && part.headers !== undefined)
			copy[key] = { ...part, headers: withoutCookies(part.headers) }
	}
	// What a form sent (a password among it) is the person's, never the agent's: the request says
	// that it had a body and nothing of what was in it.
	const request = asObject(copy.request)
	if (request && (request.postData !== undefined || request.postDataEntries !== undefined)) {
		const { postData: _body, postDataEntries: _entries, ...rest } = request
		copy.request = { ...rest, hasPostData: true }
	}
	if (copy.responseHeaders !== undefined)
		copy.responseHeaders = withoutCookies(copy.responseHeaders)
	return copy
}

// Keep the driver's document and execution world state current during a person's navigation.
const PERSON_EVENTS = new Set([
	'Page.domContentEventFired',
	'Page.frameAttached',
	'Page.frameDetached',
	'Page.frameNavigated',
	'Page.frameStartedLoading',
	'Page.frameStoppedLoading',
	'Page.lifecycleEvent',
	'Page.loadEventFired',
	'Page.navigatedWithinDocument',
	'Runtime.executionContextCreated',
	'Runtime.executionContextDestroyed',
	'Runtime.executionContextsCleared',
])

/** Whether an event from the page is passed on. */
export function eventAllowed(method: string): boolean {
	const domain = method.slice(0, method.indexOf('.'))
	return EVENT_DOMAINS.has(domain) || NETWORK_EVENTS.has(method) || TARGET_EVENTS.has(method)
}

const sizeOf = (value: unknown): number => {
	try {
		return Buffer.byteLength(JSON.stringify(value ?? null))
	} catch {
		return Number.POSITIVE_INFINITY
	}
}

const asObject = (value: unknown): Record<string, unknown> | undefined =>
	value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined

const idText = (value: unknown, label: string): string => {
	if (typeof value !== 'string' || !value || value.length > 400)
		throw new RelayError('not-found', `The ${label} is not known.`)
	return value
}

/**
 * Reads the site rules the engine passed. Not given (undefined or null) is `undefined`: the rules a
 * conversation already has stay. A rule that is malformed, too long or past the cap fails the open
 * rather than being cut short, because a dropped `deny` is a looser policy. Note that an empty
 * `allow` allows every site; `deny: ['*']` is how "no site" is said.
 */
export function readSites(value: unknown): SiteRules | undefined {
	if (value === undefined || value === null) return undefined
	const bad = () =>
		new RelayError('method-refused', 'The site rules are not in a form Namzu reads.')
	const object = asObject(value)
	if (!object) throw bad()
	const list = (entry: unknown): string[] | undefined => {
		if (entry === undefined) return undefined
		if (
			!Array.isArray(entry) ||
			entry.length > 512 ||
			!entry.every((item) => typeof item === 'string' && item.length > 0 && item.length <= 253)
		)
			throw bad()
		return entry as string[]
	}
	const allow = list(object.allow)
	const deny = list(object.deny)
	return { ...(allow ? { allow } : {}), ...(deny ? { deny } : {}) }
}

export class AgentPaneRelay {
	private readonly hosts = new Map<BrowserPaneHost, () => void>()
	private readonly driven = new Map<string, Map<string, Driven>>()
	private readonly listeners = new Set<(event: RelayEvent) => void>()

	constructor(private readonly deps: AgentPaneRelayDeps = {}) {}

	// ---- Windows --------------------------------------------------------------------------------

	/** A window's pane host joins; its agent tabs are the relay's to drive from now on. */
	addHost(host: BrowserPaneHost): void {
		if (this.hosts.has(host)) return
		this.hosts.set(
			host,
			host.subscribeAgent((event) => this.hostEvent(host, event)),
		)
	}

	/** A window's pane host leaves (the window closed): its tabs are let go. */
	removeHost(host: BrowserPaneHost): void {
		this.hosts.get(host)?.()
		this.hosts.delete(host)
		for (const [conversationId, tabs] of this.driven)
			for (const record of [...tabs.values()])
				if (record.host === host) this.drop(record, 'window-closed', false, conversationId)
	}

	onEvent(listener: (event: RelayEvent) => void): () => void {
		this.listeners.add(listener)
		return () => this.listeners.delete(listener)
	}

	private emit(event: RelayEvent): void {
		for (const listener of this.listeners) {
			try {
				listener(event)
			} catch {
				// A listener that fails does not stop the others.
			}
		}
	}

	private hostFor(conversationId: string): BrowserPaneHost | undefined {
		for (const host of this.hosts.keys()) if (host.agentTabs(conversationId).length > 0) return host
		const preferred = this.deps.preferredHost?.()
		if (preferred && this.hosts.has(preferred)) return preferred
		return this.hosts.keys().next().value
	}

	private find(conversationId: string, tabId: string): Driven | undefined {
		return this.driven.get(conversationId)?.get(tabId)
	}

	// ---- Opening ---------------------------------------------------------------------------------

	/**
	 * Opens the agent's tab in this conversation (or finds the one it has), attaches the debugger to it
	 * and returns the page's own description of itself. A debugger that cannot be attached (something
	 * else holds the page) fails the open and leaves no half-driven tab.
	 */
	async open(input: {
		conversationId: string
		rules?: unknown
	}): Promise<{ tabId: string; targetInfo: unknown }> {
		const conversationId = idText(input.conversationId, 'conversation')
		const host = this.hostFor(conversationId)
		if (!host) throw new RelayError('no-window', 'There is no Browser pane to open a tab in.')
		const opened = host.openAgentTab(conversationId, readSites(input.rules))
		if (!opened.ok)
			throw new RelayError('tab-cap', 'Close one of the tabs Namzu opened before it opens another.')
		return this.openedTarget(conversationId, host, opened.tab)
	}

	async newTab(input: {
		conversationId: string
		tabId?: string
		url?: string
	}): Promise<{ tabId: string; targetInfo: unknown }> {
		const conversationId = idText(input.conversationId, 'conversation')
		const host = this.hostFor(conversationId)
		if (!host) throw new RelayError('no-window', 'There is no Browser pane to open a tab in.')
		const tabs = host.agentTabs(conversationId)
		const tabId = input.tabId === undefined ? tabs[0]?.id : idText(input.tabId, 'tab')
		if (!tabId || !this.find(conversationId, tabId) || !host.agentTab(conversationId, tabId))
			throw new RelayError('not-found', 'That tab is not one of this conversation’s.')
		if (tabs.some((tab) => host.control(conversationId, tab.id) === 'person'))
			throw new RelayError(
				'human-in-control',
				'Wait for the person to hand back the Browser pane tab.',
			)
		const address =
			input.url === undefined
				? undefined
				: screenAddress(
						input.url,
						host.addressRules(conversationId),
						host.agentSites(conversationId),
					)
		if (input.url !== undefined && address === undefined)
			throw new RelayError('address-refused', WORDS_ADDRESS)
		const tab = host.newAgentTab(conversationId, address === 'about:blank' ? undefined : address)
		if (!tab)
			throw new RelayError('tab-cap', 'Close one of the tabs Namzu opened before it opens another.')
		return this.openedTarget(conversationId, host, tab)
	}

	private async openedTarget(conversationId: string, host: BrowserPaneHost, tab: AgentTabHandle) {
		const record = this.drive(conversationId, host, tab)
		try {
			const targetInfo = await this.targetInfo(record)
			return { tabId: tab.id, targetInfo }
		} catch (error) {
			this.drop(record, 'open-failed', true, conversationId)
			throw error instanceof RelayError
				? error
				: new RelayError('cdp-error', 'The tab did not answer.')
		}
	}

	/** Attaches to the tab, or finds it already attached. Fails closed if another client holds it. */
	private drive(conversationId: string, host: BrowserPaneHost, tab: AgentTabHandle): Driven {
		const existing = this.find(conversationId, tab.id)
		if (existing?.attached && existing.dbg.isAttached()) return existing
		if (existing) this.drop(existing, 'reattach', false, conversationId, false)
		const dbg = (this.deps.debuggerOf ?? defaultDebugger)(tab.contents)
		try {
			if (dbg.isAttached()) throw new Error('attached')
			dbg.attach('1.3')
		} catch {
			this.deps.note?.('debugger-busy', { code: 'debugger-busy' })
			if (!existing) host.closeAgentTab(conversationId, tab.id)
			throw new RelayError(
				'debugger-busy',
				'Another tool is attached to this page, so Namzu cannot use it.',
			)
		}
		const record: Driven = {
			conversationId,
			host,
			tab,
			dbg,
			children: new Set(),
			deferredChildren: new Map(),
			fetch: new Map(),
			ignoredInput: new Set(),
			attached: true,
			inFlight: 0,
			pending: new Set(),
			scripts: new Map(),
			onMessage: (...args) => this.message(record, args),
			onDetach: (...args) => {
				const reason = typeof args[1] === 'string' ? args[1] : 'detached'
				this.drop(record, reason, false, conversationId)
			},
		}
		dbg.on('message', record.onMessage)
		dbg.on('detach', record.onDetach)
		let tabs = this.driven.get(conversationId)
		if (!tabs) {
			tabs = new Map()
			this.driven.set(conversationId, tabs)
		}
		tabs.set(tab.id, record)
		return record
	}

	private async targetInfo(record: Driven): Promise<unknown> {
		await record.tab.ready
		const result = asObject(await this.send(record, 'Target.getTargetInfo', {}, undefined, CALL_MS))
		return result?.targetInfo
	}

	/** Takes the debugger off a tab and forgets it. `emit` tells the engine; `forget` drops the record. */
	private drop(
		record: Driven,
		reason: string,
		closeTab: boolean,
		conversationId: string,
		emit = true,
	): void {
		if (record.attached) {
			record.attached = false
			record.dbg.removeListener('message', record.onMessage)
			record.dbg.removeListener('detach', record.onDetach)
			try {
				if (record.dbg.isAttached()) record.dbg.detach()
			} catch {
				// The page is already gone.
			}
		}
		record.children.clear()
		const tabs = this.driven.get(conversationId)
		if (tabs?.get(record.tab.id) === record) tabs.delete(record.tab.id)
		if (tabs && tabs.size === 0) this.driven.delete(conversationId)
		if (closeTab) record.host.closeAgentTab(conversationId, record.tab.id)
		if (emit) this.emit({ kind: 'detached', conversationId, tabId: record.tab.id, reason })
	}

	// ---- Calls -----------------------------------------------------------------------------------

	/** One call to a tab's page, after every check. Resolves to the page's result. */
	async cdp(input: {
		conversationId: string
		tabId: string
		method: string
		params?: unknown
		sessionId?: string
	}): Promise<unknown> {
		const conversationId = idText(input.conversationId, 'conversation')
		const tabId = idText(input.tabId, 'tab')
		const record = this.find(conversationId, tabId)
		// A tab of another conversation, of the person's, or unknown looks the same: not found.
		if (!record || !record.host.agentTab(conversationId, tabId))
			throw new RelayError('not-found', 'That tab is not one of this conversation’s.')
		if (record.host.control(conversationId, tabId) === 'person')
			throw new RelayError(
				'human-in-control',
				'The person has taken over this tab. Wait for them to hand it back.',
			)
		if (!record.attached) throw new RelayError('detached', 'The tab is no longer attached.')
		const { method } = input
		if (typeof method !== 'string' || !/^[A-Z][A-Za-z]{0,40}\.[a-zA-Z]{1,60}$/.test(method))
			throw new RelayError('method-refused', WORDS_METHOD)
		let sessionId: string | undefined
		if (input.sessionId !== undefined) {
			if (typeof input.sessionId !== 'string' || !record.children.has(input.sessionId))
				throw new RelayError('not-found', 'That session is not one of this tab’s.')
			sessionId = input.sessionId
		}
		if (input.params !== undefined && !asObject(input.params))
			throw new RelayError('method-refused', 'The call’s parameters are not an object.')
		const screened = screenMethod(method, asObject(input.params), {
			rules: record.host.addressRules(conversationId),
			sites: record.host.agentSites(conversationId),
			children: record.children,
			sessionId,
		})
		if (!screened.ok) {
			this.deps.note?.('refused', { method, code: screened.code })
			throw new RelayError(screened.code, screened.message)
		}
		const requestBytes = sizeOf(screened.params)
		if (requestBytes > MAX_REQUEST_BYTES) {
			this.deps.note?.('too-large', { method, bytes: requestBytes })
			throw new RelayError('too-large', 'That call is too large to send.')
		}
		if (this.inFlight(conversationId) >= MAX_IN_FLIGHT)
			throw new RelayError('busy', 'Too many calls are waiting on this conversation’s tabs.')
		const timeout =
			method === 'Page.captureScreenshot'
				? (this.deps.screenshotMs ?? SCREENSHOT_MS)
				: (this.deps.callMs ?? CALL_MS)
		const picture =
			method === 'Page.captureScreenshot' && !sessionId
				? pictureRequest(screened.params, record.tab.contents)
				: undefined
		// Record the command before dispatch so a take-over can undo even a call still in flight.
		if (method === 'Fetch.enable') record.fetch.set(sessionId, screened.params ?? {})
		if (method === 'Fetch.disable') record.fetch.delete(sessionId)
		if (method === 'Input.setIgnoreInputEvents') {
			if (screened.params?.ignore === true) record.ignoredInput.add(sessionId)
			if (screened.params?.ignore === false) record.ignoredInput.delete(sessionId)
		}
		const result = picture
			? await this.capture(record, picture, timeout)
			: await this.send(record, method, screened.params, sessionId, timeout)
		// An empty source creates the driver's isolated world on each new document without
		// running agent code. Keep it installed so the driver can read after hand-back.
		if (method === 'Page.addScriptToEvaluateOnNewDocument' && screened.params?.source !== '') {
			const identifier = asObject(result)?.identifier
			if (typeof identifier === 'string') {
				const scripts = record.scripts.get(sessionId) ?? new Set<string>()
				scripts.add(identifier)
				record.scripts.set(sessionId, scripts)
			}
		}
		return this.fit(method, screened.params, result)
	}

	private inFlight(conversationId: string): number {
		let total = 0
		for (const record of this.driven.get(conversationId)?.values() ?? []) total += record.inFlight
		return total
	}

	/**
	 * The picture of a tab's page, taken by Electron's own capture. An agent's tab sits in the window
	 * hidden, and Chromium's protocol screenshot of a hidden view waits for a frame the view does not
	 * produce (the first one answers after about four seconds, the next ones not at all). `stayHidden`
	 * and `stayAwake` take the picture without showing the view or moving focus.
	 */
	private async capture(
		record: Driven,
		request: PictureRequest,
		timeoutMs: number,
	): Promise<unknown> {
		record.inFlight++
		record.host.setWorking(record.conversationId, record.tab.id, true)
		let timer: ReturnType<typeof setTimeout> | undefined
		let cancel: ((error: RelayError) => void) | undefined
		let abandoned = false
		const restores: Array<() => void> = []
		const trace: PictureTrace = { hidden: 0, corner: 0, stage: 'hidden' }
		try {
			const taken = this.shoot(record.tab, request, () => abandoned, restores, trace)
			const limit = new Promise<never>((_resolve, reject) => {
				cancel = reject
				record.pending.add(reject)
				timer = setTimeout(
					() =>
						reject(
							new RelayError('timeout', `The page did not answer in time. ${describeTrace(trace)}`),
						),
					timeoutMs,
				)
			})
			return await Promise.race([taken, limit])
		} catch (error) {
			if (error instanceof RelayError) throw error
			throw new RelayError('cdp-error', error instanceof Error ? error.message : 'The call failed.')
		} finally {
			abandoned = true
			for (const restore of restores) restore()
			if (timer) clearTimeout(timer)
			if (cancel) record.pending.delete(cancel)
			record.inFlight--
			if (record.inFlight === 0) record.host.setWorking(record.conversationId, record.tab.id, false)
		}
	}

	/**
	 * One picture through Electron's capture. The first call on a view that has never produced a frame
	 * can be refused at once (`UnknownVizError`) and the next ones answer, so a refusal is tried again
	 * a few times; if the view still gives nothing it is shown with one pixel inside the window's corner,
	 * where Chromium draws it and the window clips it, and the capture waits there for the view's first
	 * frame and is tried again. `restores` collects what undoes that, so the caller can run it however the
	 * call ends, a time-out included. `trace` counts the tries in each mode for the error that says why
	 * no picture came.
	 */
	private async shoot(
		tab: AgentTabHandle,
		request: PictureRequest,
		abandoned: () => boolean,
		restores: Array<() => void>,
		trace: PictureTrace,
	): Promise<unknown> {
		const take = async (): Promise<unknown> => {
			const image = await tab.contents.capturePage(request.rect, {
				stayHidden: true,
				stayAwake: true,
			})
			if (image.isEmpty()) throw new RelayError('cdp-error', 'The page has no picture to give.')
			const bytes = request.format === 'jpeg' ? image.toJPEG(request.quality) : image.toPNG()
			return { data: bytes.toString('base64') }
		}
		let failure: unknown
		const tries = async (mode: 'hidden' | 'corner'): Promise<unknown> => {
			trace.stage = mode
			for (let attempt = 0; attempt < HIDDEN_CAPTURE_TRIES; attempt++) {
				if (abandoned()) break
				try {
					// A view shown in the corner makes its frame a moment after it is shown; two
					// animation frames of its page say one was made, so the capture is not asked for nothing.
					trace[mode]++
					trace.stage = mode
					if (mode === 'corner') await frameDrawn(tab.contents)
					return await take()
				} catch (error) {
					failure = error
					trace.last = error instanceof Error ? error.message : String(error)
				}
			}
			return undefined
		}
		// A call abandoned before its first try has no error of its own; the caller has already answered.
		const refused = () => {
			const error = failure ?? new RelayError('cdp-error', 'The page has no picture to give.')
			const text = error instanceof Error ? error.message : 'The page has no picture to give.'
			return new RelayError('cdp-error', `${text} ${describeTrace(trace)}`)
		}
		const first = await tries('hidden')
		if (first !== undefined) return first
		const restore = abandoned() ? undefined : tab.revealInCorner?.()
		if (!restore) throw refused()
		restores.push(restore)
		const second = await tries('corner')
		if (second !== undefined) return second
		throw refused()
	}

	private async send(
		record: Driven,
		method: string,
		params: object | undefined,
		sessionId: string | undefined,
		timeoutMs: number,
	): Promise<unknown> {
		record.inFlight++
		record.host.setWorking(record.conversationId, record.tab.id, true)
		let timer: ReturnType<typeof setTimeout> | undefined
		let cancel: ((error: RelayError) => void) | undefined
		try {
			const call = record.dbg.sendCommand(method, params ?? {}, sessionId)
			const limit = new Promise<never>((_resolve, reject) => {
				cancel = reject
				record.pending.add(reject)
				timer = setTimeout(
					() => reject(new RelayError('timeout', 'The page did not answer in time.')),
					timeoutMs,
				)
			})
			return await Promise.race([call, limit])
		} catch (error) {
			if (error instanceof RelayError) throw error
			// The page's own refusal, or the page went away. The wording is the protocol's; no parameter in it.
			throw new RelayError('cdp-error', error instanceof Error ? error.message : 'The call failed.')
		} finally {
			if (timer) clearTimeout(timer)
			if (cancel) record.pending.delete(cancel)
			record.inFlight--
			if (record.inFlight === 0) record.host.setWorking(record.conversationId, record.tab.id, false)
		}
	}

	/** A result inside the limit passes as it is; a screenshot over it is shrunk; anything else is refused. */
	private async fit(
		method: string,
		params: Record<string, unknown> | undefined,
		result: unknown,
	): Promise<unknown> {
		const bytes = sizeOf(result)
		if (bytes <= MAX_RESULT_BYTES) return result
		const shot = asObject(result)
		if (
			method === 'Page.captureScreenshot' &&
			typeof shot?.data === 'string' &&
			this.deps.shrinkImage
		) {
			const format = typeof params?.format === 'string' ? params.format : 'png'
			const data = await this.deps.shrinkImage(shot.data, format, MAX_RESULT_BYTES - 1024)
			if (data && sizeOf({ data }) <= MAX_RESULT_BYTES) return { ...shot, data }
		}
		this.deps.note?.('too-large', { method, bytes })
		throw new RelayError('too-large', 'The page’s answer is too large to send back.')
	}

	// ---- What the page says ----------------------------------------------------------------------

	private message(record: Driven, args: unknown[]): void {
		const method = args[1]
		const params = args[2]
		const sessionId = typeof args[3] === 'string' && args[3] ? args[3] : undefined
		if (typeof method !== 'string') return
		const person = record.host.control(record.conversationId, record.tab.id) === 'person'
		if (method === 'Target.attachedToTarget') {
			const attachment = asObject(params)
			const id = attachment?.sessionId
			if (attachment && typeof id === 'string') {
				record.children.add(id)
				if (person) {
					// A new frame must run for the person now. Announce it once the driver can
					// enable its domains and discover the execution contexts of its current document.
					if (attachment.waitingForDebugger === true)
						this.quietly(record, 'Runtime.runIfWaitingForDebugger', {}, id)
					if (sizeOf(attachment) <= MAX_RESULT_BYTES)
						record.deferredChildren.set(id, {
							params: { ...attachment, waitingForDebugger: false },
							sessionId,
						})
					return
				}
			}
		} else if (method === 'Target.detachedFromTarget') {
			const id = asObject(params)?.sessionId
			if (typeof id === 'string') {
				record.children.delete(id)
				record.fetch.delete(id)
				record.ignoredInput.delete(id)
				record.scripts.delete(id)
				if (record.deferredChildren.delete(id)) return
			}
		}
		if (!eventAllowed(method)) return
		// Keep document state flowing while withholding console, traffic, input and screen events.
		if (person && !method.startsWith('Target.') && !PERSON_EVENTS.has(method)) return
		if (sessionId && record.deferredChildren.has(sessionId)) return
		if (sizeOf(params) > MAX_RESULT_BYTES) {
			this.deps.note?.('event-dropped', { method })
			return
		}
		this.emit({
			kind: 'cdp',
			conversationId: record.conversationId,
			tabId: record.tab.id,
			method,
			params:
				method.startsWith('Network.') || method.startsWith('Fetch.')
					? scrubHeaders(params)
					: params,
			...(sessionId ? { sessionId } : {}),
		})
	}

	/** What a pane host says about an agent's tab. */
	private hostEvent(host: BrowserPaneHost, event: AgentTabEvent): void | Promise<void> {
		switch (event.kind) {
			case 'added': {
				// A tab the engine asked for is announced by `open`; only a popup is announced here.
				if (!event.openerTabId) return
				const opener = this.find(event.sessionId, event.openerTabId)
				if (!opener || opener.host !== host) return
				return this.announcePopup(host, event)
			}
			case 'closed': {
				const record = this.find(event.sessionId, event.tabId)
				if (record) this.drop(record, 'closed', false, event.sessionId, false)
				this.emit({ kind: 'tab-closed', conversationId: event.sessionId, tabId: event.tabId })
				return
			}
			case 'control': {
				const record = this.find(event.sessionId, event.tabId)
				this.changeControl(record, event.control)
				this.emit({
					kind: 'state',
					conversationId: event.sessionId,
					tabId: event.tabId,
					state: event.control,
				})
				if (record && event.control === 'agent') {
					const pending = [...record.deferredChildren.values()]
					record.deferredChildren.clear()
					for (const { params, sessionId } of pending)
						this.message(record, [undefined, 'Target.attachedToTarget', params, sessionId])
				}
			}
		}
	}

	/** A popup of a driven page: the debugger is attached before its first address loads. */
	private async announcePopup(host: BrowserPaneHost, event: AgentTabEvent): Promise<void> {
		if (event.kind !== 'added') return
		const tab = host.agentTab(event.sessionId, event.tabId)
		if (!tab) return
		try {
			const record = this.drive(event.sessionId, host, tab)
			const targetInfo = await this.targetInfo(record)
			this.emit({
				kind: 'tab-added',
				conversationId: event.sessionId,
				tabId: event.tabId,
				...(event.openerTabId ? { openerTabId: event.openerTabId } : {}),
				targetInfo,
			})
		} catch {
			// A popup that cannot be driven is closed rather than left running unseen by the agent.
			host.closeAgentTab(event.sessionId, event.tabId)
		}
	}

	// ---- Take-over -------------------------------------------------------------------------------

	private changeControl(record: Driven | undefined, control: BrowserTabControl): void {
		if (!record?.attached) return
		if (control === 'person') this.interrupt(record)
		// The driver cannot answer paused requests while it is locked out. Suspend its interception
		// without detaching the debugger. The host's session request and navigation guards still apply.
		for (const [sessionId, params] of record.fetch) {
			if (control === 'person') this.quietly(record, 'Fetch.disable', {}, sessionId)
			else this.quietly(record, 'Fetch.enable', params, sessionId)
		}
		if (control === 'person') {
			for (const sessionId of record.ignoredInput)
				this.quietly(record, 'Input.setIgnoreInputEvents', { ignore: false }, sessionId)
			record.ignoredInput.clear()
		}
	}

	private quietly(record: Driven, method: string, params: object, sessionId?: string): void {
		try {
			void record.dbg.sendCommand(method, params, sessionId).catch(() => undefined)
		} catch {
			// The page is already gone.
		}
	}

	/**
	 * Ends what the agent has running on a tab the person has just taken: calls waiting on the page
	 * fail with `human-in-control`, a script still executing is stopped, and the scripts the agent set
	 * for every new document are removed. A timer a page script set for itself is the page's own and
	 * is not reached; the person is looking at the page and the agent's calls are refused.
	 */
	private interrupt(record: Driven): void {
		const refusal = new RelayError(
			'human-in-control',
			'The person has taken over this tab. Wait for them to hand it back.',
		)
		for (const reject of [...record.pending]) reject(refusal)
		record.pending.clear()
		if (record.inFlight > 0) this.quietly(record, 'Runtime.terminateExecution', {})
		for (const [sessionId, scripts] of record.scripts)
			for (const identifier of scripts)
				this.quietly(record, 'Page.removeScriptToEvaluateOnNewDocument', { identifier }, sessionId)
		record.scripts.clear()
	}

	/** The person takes the tab: the agent's calls are refused until `handBack`. */
	takeOver(conversationId: string, tabId: string): boolean {
		return (
			this.find(conversationId, tabId)?.host.setControl(conversationId, tabId, 'person') ?? false
		)
	}

	handBack(conversationId: string, tabId: string): boolean {
		return (
			this.find(conversationId, tabId)?.host.setControl(conversationId, tabId, 'agent') ?? false
		)
	}

	// ---- Letting go ------------------------------------------------------------------------------

	/** Closes a tab the engine asked to close, or all of the conversation's when none is named. */
	close(input: { conversationId: string; tabId?: string }): void {
		const conversationId = idText(input.conversationId, 'conversation')
		const records = [...(this.driven.get(conversationId)?.values() ?? [])].filter(
			(record) => input.tabId === undefined || record.tab.id === input.tabId,
		)
		if (records.some((record) => record.host.control(conversationId, record.tab.id) === 'person'))
			throw new RelayError(
				'human-in-control',
				'Wait for the person to hand back the Browser pane tab.',
			)
		for (const record of records) this.drop(record, 'closed-by-engine', true, conversationId, false)
	}

	/** The conversation ended: its tabs are detached and closed. */
	conversationEnded(conversationId: string): void {
		for (const record of [...(this.driven.get(conversationId)?.values() ?? [])])
			this.drop(record, 'conversation-ended', true, conversationId, false)
		for (const host of this.hosts.keys()) {
			host.closeAgentTabs(conversationId)
			host.forgetAgentSites(conversationId)
		}
	}

	/**
	 * Detaches every debugger: the engine restarted, or a setting that changes the agent's partition
	 * did. `closeTabs` also closes the tabs (a new partition cannot take over an open page).
	 */
	releaseAll(reason: string, closeTabs: boolean): void {
		for (const [conversationId, tabs] of [...this.driven])
			for (const record of [...tabs.values()]) this.drop(record, reason, closeTabs, conversationId)
		if (closeTabs)
			for (const host of this.hosts.keys())
				for (const conversationId of conversationsOf(host)) {
					host.closeAgentTabs(conversationId)
					host.forgetAgentSites(conversationId)
				}
	}

	/**
	 * One conversation's engine went away (it restarted, or its connection closed): the debuggers on
	 * its tabs are taken off and the tabs stay, so the page the person was looking at is still there
	 * when the engine asks for its tab again. `closeTabs` closes them too.
	 */
	releaseConversation(conversationId: string, reason: string, closeTabs: boolean): void {
		for (const record of [...(this.driven.get(conversationId)?.values() ?? [])])
			this.drop(record, reason, closeTabs, conversationId, false)
		// An engine that lets go (or went away) may bring other rules with the next one it starts.
		for (const host of this.hosts.keys()) host.forgetAgentSites(conversationId)
	}

	dispose(): void {
		this.releaseAll('disposed', false)
		for (const stop of this.hosts.values()) stop()
		this.hosts.clear()
		this.listeners.clear()
	}
}

const conversationsOf = (host: BrowserPaneHost): string[] => host.conversations()

function defaultDebugger(contents: WebContents): DebuggerLike {
	return contents.debugger as unknown as DebuggerLike
}
