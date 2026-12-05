import { randomBytes } from 'node:crypto'
import type {
	BrowserActAction,
	BrowserCallOptions,
	BrowserCapabilities,
	BrowserEffect,
	BrowserHost,
	BrowserObserveAction,
	BrowserPageInfo,
	BrowserRefDescription,
	BrowserResult,
	BrowserSessionInfo,
	BrowserSnapshot,
	BrowserSnapshotView,
	BrowserTabInfo,
	BrowserTarget,
	BrowserValue,
} from '@namzu/sdk'
import {
	BROWSER_FIND_MAX_MATCHES,
	canonicalizeBrowserOrigin,
	canonicalizeBrowserUrl,
	resolveNamzuHome,
} from '@namzu/sdk'
import type {
	BrowserContext,
	CDPSession,
	Dialog,
	ElementHandle,
	Locator,
	Page,
	Request,
	Route,
} from 'playwright-core'
import {
	type BrowserHumanClassifierOptions,
	type BrowserPageSignals,
	asksForCredential,
	classifyHumanRequired,
	isCredentialField,
	signInNotice,
} from './classifier.js'
import {
	type BrowserContextProvider,
	type ExternalConnection,
	LocalProvider,
	type OpenedBrowserContext,
	WindowsCdpProvider,
	firstLine,
	quoteShort,
} from './context-providers.js'
import {
	type BrowserEnginePlan,
	type BrowserEngineSetting,
	type BrowserHeadlessSetting,
	type BrowserRunMode,
	detectBrowserEnvironment,
	runnableBrowserPlan,
} from './detect.js'
import {
	BrowserHumanRequiredError,
	BrowserNoEffectError,
	BrowserOriginMismatchError,
	BrowserOutcomeUnknownError,
	BrowserSiteDeniedError,
	BrowserStaleRefError,
	BrowserTargetUnclearError,
	BrowserUnavailableError,
} from './errors.js'
import {
	type ElementFieldFacts,
	countCredentialFields,
	fieldFacts,
	hasVisibleContent,
	installMutationClock,
	msSinceLastChange,
	valueFacts,
} from './page-scripts.js'
import { paneReusesTabs } from './pane-provider.js'
import { BrowserSitePolicy, type BrowserSiteRules, DEFAULT_BROWSER_SITE_RULES } from './policy.js'
import { type BrowserLease, DEFAULT_BROWSER_PROFILE } from './profiles.js'
import {
	type Aim,
	CANDIDATES_MAX,
	KEY_DELAY_MS,
	NAMED_KEYS,
	type NamedKey,
	aimInside,
	deepFocus,
	describeCandidate,
	failedBeforeActing,
	focusIsOpaque,
	keyCanCommit,
	namedKey,
	noEffectReason,
} from './reach.js'
import { type SettleOutcome, type SettleProbe, waitUntilQuiet } from './settle.js'
import {
	EFFECT_REQUESTS_SHOWN,
	SnapshotPager,
	buildEffect,
	captureAriaTree,
	diffLines,
	findInTree,
	locateRef,
	renderAriaTree,
	renderInteractive,
	renderReading,
	subtreeOf,
} from './snapshot.js'

export interface PlaywrightBrowserHostOptions {
	/** Diagnostic reporting for a switch from the preferred pane to the plan's browser. */
	readonly onPaneFallback?: (detail: { stage: 'open'; category: string }) => void
	/** Profile to run under. Default `default`. Chosen by the operator, never by the model. */
	readonly profile?: string
	/** `NAMZU_HOME`. Default: resolved from the environment when the browser first starts. */
	readonly home?: string
	/** Names this host's lease on the profile. Default: random. */
	readonly sessionId?: string
	/** The engine plan. Default: {@link detectBrowserEnvironment} over `env` and `platform`. */
	readonly plan?: BrowserEnginePlan
	readonly env?: NodeJS.ProcessEnv
	readonly platform?: NodeJS.Platform
	readonly engine?: BrowserEngineSetting
	readonly headless?: BrowserHeadlessSetting
	readonly mode?: BrowserRunMode
	/** Site rules for the checks after the fact. Default `{ '*': 'ask' }`. */
	readonly sites?: BrowserSiteRules
	/**
	 * Leave the browser running when this host is disposed. For the Windows
	 * engine this also leaves it running if this process dies.
	 */
	readonly keepOpen?: boolean
	/** Default 30 000. */
	readonly navigationTimeoutMs?: number
	/** Default 10 000. */
	readonly actionTimeoutMs?: number
	/** Snapshot page size in characters. Default and ceiling 20 000. */
	readonly snapshotMaxChars?: number
	/** A browser binary to launch instead of the plan's. */
	readonly executablePath?: string
	/** More sign-in addresses for the classifier. */
	readonly signInAddresses?: BrowserHumanClassifierOptions['signInAddresses']
	/** What makes a page a sign-in page: `page` (default) or `address`. See {@link BrowserHumanClassifierOptions.signInDetection}. */
	readonly signInDetection?: BrowserHumanClassifierOptions['signInDetection']
	/**
	 * A person is present in the conversation and can answer a question. When the browser also has a
	 * window, the notice for a page with a password field tells the model to ask them to sign in
	 * there and wait, instead of naming `namzu browser login`. Unattended runs leave it off.
	 */
	readonly askPersonToSignIn?: boolean | (() => boolean)
	/** The command that opens a visible window for signing in. Default `namzu browser login <profile> <url>`. */
	readonly loginCommand?: (profile: string, url: string) => string
	/** Windows engine: how long starting and connecting to the browser may take. Default 60 000. */
	readonly windowsLaunchTimeoutMs?: number
	/**
	 * Where the browser context comes from. Default: the one the plan names (local Chromium or the
	 * Windows browser). A Desktop pane passes a {@link PaneProvider}, which drives the app's own tab.
	 */
	readonly provider?: BrowserContextProvider
	/**
	 * A provider to try before the plan's own browser, with the plan as the way back. A Desktop
	 * app passes a {@link PaneProvider} here: if its pane cannot be driven (the app has no window,
	 * another tool holds the page), the host says so in one line and opens its own browser as it
	 * would have without it. Unlike `provider`, the plan stays real, so a machine with no browser
	 * of its own can still use the pane and only fails when both are out.
	 */
	readonly preferredProvider?: BrowserContextProvider
}

interface Tab {
	readonly id: string
	readonly page: Page
	onDialogOpened?: (() => void) | undefined
	seen: RefSnapshot | undefined
	/** Main-frame navigation events, including same-document history moves. */
	mainFrameCommits: number
	mainDocumentResponses: number
	cdp?: CDPSession
	readonly responsesByLoader: Map<string, DocumentResponse>
	/** Requests that can still change the page: documents, scripts, styles, fetch and XHR. */
	readonly inflight: Set<Request>
	/** Requests the page started since an action began; undefined outside an action. */
	sent?: { count: number; list: { method: string; url: string }[] }
	/** When a request of that kind last started or ended. */
	lastNetworkAt: number
	/** The whole-page tree the model was last shown for this tab, for `delta` and effects. */
	lastSeen?: string
	/** HTTP status of the main document's last response. */
	status?: number
	wwwAuthenticate?: string
	proxyAuthenticate?: string
	/** The address the sign-in notice was last given for, so it is said once. */
	signInNoticeFor?: string
}

interface RefSnapshot {
	readonly tabId: string
	readonly url: string
	readonly commits: number
	readonly refs: ReadonlyMap<string, BrowserRefDescription>
}

type DocumentResponse = Pick<Tab, 'status' | 'wwwAuthenticate' | 'proxyAuthenticate'>

interface DocumentResponseCheckpoint {
	readonly previous: DocumentResponse
	readonly loaderId?: string
	readonly responsesBefore: number
	readonly commitsBefore: number
}

interface PendingDialog {
	readonly tab: Tab
	readonly dialog: Dialog
	checkpoint?: DocumentResponseCheckpoint
}

const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000
const DEFAULT_ACTION_TIMEOUT_MS = 10_000
/** How long a history move waits for the document after it committed. */
const HISTORY_LOAD_WAIT_MS = 5_000
const SNAPSHOT_PAGE_MAX = 20_000
/**
 * A page is quiet after this long with no change to the document and no
 * request in flight. It also bounds how long an event the browser has not
 * announced yet (a popup, a download, a dialog) has to arrive.
 */
const QUIET_MS = 250
/** The most an action waits for quiet. A page that never settles is reported, not waited on. */
const ACT_SETTLE_CAP_MS = 2_000
/** The same for a navigation, which loads more. */
const NAVIGATE_SETTLE_CAP_MS = 5_000
/** The wait before an action, for events left over from the last one. */
const PRE_ACT_QUIET_MS = 100
const PRE_ACT_CAP_MS = 500
/** `wait_for` with `stable` and no time: how long it waits. */
const STABLE_DEFAULT_WAIT_MS = 5_000
/** Request kinds that can change what the page shows. */
const PAGE_REQUEST_KINDS = new Set(['document', 'script', 'stylesheet', 'fetch', 'xhr'])
/** Request kinds an effect counts: a script's call or a navigation, never a beacon or a resource. */
const SENT_REQUEST_KINDS = new Set(['document', 'fetch', 'xhr'])
/** Lines of a `delta` snapshot that are listed in full. */
const DELTA_LINES_SHOWN = 80
/** Lines of an effect the model is shown. */
const EFFECT_LINES_SHOWN = 10
/** Smallest frame that can hold a CAPTCHA a person is meant to solve. */
const CAPTCHA_FRAME_MIN_PX = 30
const REMEMBERED_DOCUMENTS_MAX = 64

/** Something the credential guards can ask about: a located element or a handle to one. */
type Probe = Locator | ElementHandle

function evaluateOn<R>(target: Probe, fn: (element: Element) => R): Promise<R> {
	return 'asElement' in target
		? (target as ElementHandle).evaluate(fn)
		: (target as Locator).evaluate(fn)
}
const SCREENSHOT_INPUT_MASK_COLOR = '#666666'
/** Most inputs one screenshot checks for a credential. */
const MASK_CANDIDATES_MAX = 200

/** The page's origin as the header shows it: canonical, or `null` for anything that is not a web page. */
function originOf(url: string): string {
	if (url === 'about:blank' || url === '') return 'null'
	const verdict = canonicalizeBrowserUrl(url)
	if (verdict.ok) return verdict.url === 'about:blank' ? 'null' : verdict.origin
	return 'null'
}

function withoutQuery(url: string): string {
	try {
		const parsed = new URL(url)
		return `${parsed.origin}${parsed.pathname}`
	} catch {
		return url
	}
}

function pngSize(data: Uint8Array): { width: number; height: number } {
	if (data.length < 24) return { width: 0, height: 0 }
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
	return { width: view.getUint32(16), height: view.getUint32(20) }
}

/**
 * A {@link BrowserHost} that runs Chromium (or an installed Chrome or Edge)
 * in this process with Playwright, on a persistent profile. Inside WSL it
 * drives the Windows Chrome or Edge instead, through the PowerShell bridge
 * (`windows-engine.ts`).
 *
 * Nothing starts at construction: the browser is launched by the first call
 * that needs it, so mounting the tools costs nothing until the model uses
 * them.
 *
 * What it enforces, whatever the gate allowed:
 *
 * - every `browser_act` call's `origin` equals the live page's, checked
 *   immediately before acting;
 * - a page that a navigation, redirect, script or popup lands on must be
 *   allowed by the site rules at `read` or `act`, or be an address the caller
 *   asked to open this session, or `about:blank`. A top-level request to
 *   anything else is blocked before it is sent; a redirect is caught when it
 *   lands, and the tab is cleared to `about:blank`;
 * - acting needs the live origin at `ask` or `act`;
 * - a sign-in, second factor, CAPTCHA, bot wall or HTTP authentication challenge
 *   stops the call with `browser_human_required`;
 * - nothing is ever typed into a password or one-time-code field;
 * - downloads are cancelled and reported; a leave-page prompt is answered so
 *   navigation proceeds; other dialogs wait for `browser_act dialog`, which accepts or dismisses them.
 */
export class PlaywrightBrowserHost implements BrowserHost {
	readonly id: string
	readonly capabilities: BrowserCapabilities
	readonly plan: BrowserEnginePlan
	readonly profile: string

	private readonly options: PlaywrightBrowserHostOptions
	private readonly policy: BrowserSitePolicy
	private readonly sessionId: string
	private readonly pager: SnapshotPager
	private readonly provider: BrowserContextProvider | undefined
	private preferredProvider: BrowserContextProvider | undefined
	private viaPreferred = false

	private context: BrowserContext | undefined
	private connection: ExternalConnection | undefined
	private launching: Promise<BrowserContext> | undefined
	private lease: BrowserLease | undefined
	private readonly tabs = new Map<string, Tab>()
	private readonly tabOf = new WeakMap<Page, Tab>()
	private tabCounter = 0
	private activeTabId: string | undefined
	private ownPageOpening = false
	private pendingDialog: PendingDialog | undefined
	private readonly notes: string[] = []
	private paneFallback: BrowserResult['paneFallback']
	private readonly blanking = new Set<Promise<unknown>>()
	private cursorSnapshot: { tab: Tab; reading: RefSnapshot } | undefined

	constructor(options: PlaywrightBrowserHostOptions = {}) {
		this.options = options
		this.profile = options.profile ?? DEFAULT_BROWSER_PROFILE
		this.sessionId = options.sessionId ?? `s${randomBytes(6).toString('hex')}`
		this.policy = new BrowserSitePolicy(options.sites ?? DEFAULT_BROWSER_SITE_RULES)
		const detected =
			options.plan ??
			detectBrowserEnvironment(
				options.env ?? process.env,
				options.platform ?? process.platform,
				undefined,
				{
					...(options.engine ? { engine: options.engine } : {}),
					...(options.headless ? { headless: options.headless } : {}),
					...(options.mode ? { mode: options.mode } : {}),
				},
			)
		this.provider = options.provider
		this.preferredProvider = options.provider ? undefined : options.preferredProvider
		this.plan = options.provider
			? // The provider decides where the browser is; the plan only describes it.
				{
					engine: 'local',
					platform: detected.platform,
					browser: 'chromium',
					headless: false,
					display: true,
					warnings: [],
				}
			: runnableBrowserPlan(detected)
		const pageChars = Math.min(options.snapshotMaxChars ?? SNAPSHOT_PAGE_MAX, SNAPSHOT_PAGE_MAX)
		this.pager = new SnapshotPager(pageChars)
		this.id = `playwright-${options.provider?.id ?? (this.plan.engine === 'local' ? this.plan.browser : this.plan.engine)}`
		this.capabilities = {
			engine: options.provider
				? options.provider.id
				: this.plan.engine === 'local'
					? `local-${this.plan.browser}`
					: this.plan.engine,
			headless: this.plan.headless,
			screenshot: true,
			upload: true,
			snapshotMaxChars: pageChars,
			// With a preferred provider the plan's browser is only the way back: a machine that has
			// none can still use the pane, and the refusal comes when both are out.
			...(this.plan.unavailableReason !== undefined && !this.preferredProvider
				? { unavailableReason: this.plan.unavailableReason }
				: {}),
		}
	}

	/**
	 * Where the browser runs: `pane` when it drives an app's own tabs, `own` for a browser this
	 * host opened, and `unknown` before the first call that needs one.
	 */
	get where(): 'pane' | 'own' | 'unknown' {
		if (!this.context) return 'unknown'
		return this.viaPreferred || this.provider?.id === 'pane' ? 'pane' : 'own'
	}

	/** The host was given a pane to try first and has not started yet. */
	get prefersPane(): boolean {
		return this.preferredProvider !== undefined && !this.context
	}

	/** Warnings from engine detection, for the operator. */
	get warnings(): readonly string[] {
		return this.plan.warnings
	}

	/** Whether the browser is running now. */
	get running(): boolean {
		return this.context !== undefined
	}

	// -------------------------------------------------------------------------
	// Lifecycle
	// -------------------------------------------------------------------------

	private async ensureContext(): Promise<BrowserContext> {
		if (this.context) return this.context
		if (!this.launching) {
			this.launching = this.launch().finally(() => {
				this.launching = undefined
			})
		}
		return this.launching
	}

	private async launch(): Promise<BrowserContext> {
		const plan = this.plan
		const services = {
			note: (text: string) => {
				this.notes.push(text)
			},
		}
		let opened: OpenedBrowserContext | undefined
		let fallback: { reason: string; message: string } | undefined
		this.viaPreferred = false
		if (!this.provider && this.preferredProvider) {
			try {
				opened = await this.preferredProvider.open(services)
				this.viaPreferred = true
			} catch (error) {
				const cause = error instanceof Error ? (error.cause ?? error) : error
				const code = (cause as { data?: { code?: unknown } } | null)?.data?.code
				const reason =
					typeof code === 'string' && /^[a-z][a-z-]{0,39}$/.test(code) ? code : 'open-failed'
				fallback = { reason, message: firstLine(error) }
			}
		}
		if (!opened) {
			if (!this.provider && plan.unavailableReason !== undefined)
				throw new BrowserUnavailableError(fallback?.message ?? plan.unavailableReason)
			try {
				opened = await this.contextProvider(plan).open(services)
			} catch (error) {
				if (!fallback) throw error
				throw new BrowserUnavailableError(
					`The Browser pane could not be used (${fallback.message}). ${firstLine(error)}`,
				)
			}
			if (fallback) {
				this.notes.push(
					`The Browser pane could not be used (${fallback.message}), so Namzu opened its own browser.`,
				)
				this.paneFallback = { reason: fallback.reason }
				this.options.onPaneFallback?.({ stage: 'open', category: fallback.reason })
			}
		}
		const context = opened.context
		this.lease = opened.lease
		this.connection = opened.connection
		this.context = context
		context.setDefaultTimeout(this.options.actionTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS)
		context.setDefaultNavigationTimeout(
			this.options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS,
		)
		// Every new document keeps a clock of its last change, for the quiet-page wait.
		await context.addInitScript(installMutationClock).catch(() => undefined)
		context.on('page', (page) => this.adopt(page))
		context.on('close', () => this.forget(context))
		context.browser()?.on('disconnected', () => this.forget(context))
		// Before a top-level request leaves: a link, script or popup heading for
		// a site the rules do not allow is stopped here, so its address (and
		// anything a page smuggled into it) never reaches the network.
		try {
			await context.route(
				() => true,
				(route) => this.screen(route),
			)
		} catch (error) {
			// An embedder that enforces the rules itself may hand over a context that cannot
			// intercept requests; the check after the navigation lands still runs.
			if (opened.policy !== 'external') throw error
		}
		for (const page of context.pages()) {
			this.adopt(page, false)
			void page.evaluate(installMutationClock).catch(() => undefined)
		}
		return context
	}

	private contextProvider(plan: BrowserEnginePlan): BrowserContextProvider {
		if (this.provider) return this.provider
		const services = {
			profile: this.profile,
			sessionId: this.sessionId,
			home: () => this.home(),
			note: (text: string) => {
				this.notes.push(text)
			},
		}
		if (plan.engine === 'local') {
			return new LocalProvider(services, {
				plan,
				...(this.options.executablePath ? { executablePath: this.options.executablePath } : {}),
			})
		}
		return new WindowsCdpProvider(services, {
			plan,
			env: this.options.env ?? process.env,
			...(this.options.keepOpen !== undefined ? { keepOpen: this.options.keepOpen } : {}),
			...(this.options.windowsLaunchTimeoutMs !== undefined
				? { windowsLaunchTimeoutMs: this.options.windowsLaunchTimeoutMs }
				: {}),
		})
	}

	private home(): string {
		return this.options.home ?? resolveNamzuHome({ env: this.options.env ?? process.env })
	}

	private forget(context: BrowserContext): void {
		if (this.context !== context) return
		this.context = undefined
		const connection = this.connection
		this.connection = undefined
		if (connection) void connection.detach().catch(() => undefined)
		this.tabs.clear()
		this.activeTabId = undefined
		this.pendingDialog = undefined
		this.cursorSnapshot = undefined
		this.lease?.release()
		this.lease = undefined
	}

	async initialize(): Promise<void> {
		// Deliberately nothing: the browser starts on first use.
	}

	/**
	 * Release this host's lease. The browser closes when that was the last
	 * lease on the profile, unless `keepOpen` was set.
	 */
	async dispose(): Promise<void> {
		const lease = this.lease
		this.lease = undefined
		const last = lease ? lease.release().last : true
		if (last && !this.options.keepOpen) {
			await this.close()
			return
		}
		// The Windows browser is shared with every other holder of the
		// profile, or is to stay open: disconnect without closing it.
		const context = this.context
		const connection = this.connection
		if (!context || !connection) return
		this.connection = undefined
		this.forget(context)
		await connection.detach().catch(() => undefined)
	}

	/** Close the browser now, whatever the leases say. */
	async close(): Promise<void> {
		const context = this.context
		if (!context) return
		const connection = this.connection
		this.connection = undefined
		this.forget(context)
		if (connection) await connection.close().catch(() => undefined)
		else await context.close().catch(() => undefined)
	}

	// -------------------------------------------------------------------------
	// Tabs and events
	// -------------------------------------------------------------------------

	private adopt(page: Page, announce = true): Tab {
		const known = this.tabOf.get(page)
		if (known) return known
		this.tabCounter += 1
		const tab: Tab = {
			id: `t${this.tabCounter}`,
			page,
			seen: undefined,
			mainFrameCommits: 0,
			mainDocumentResponses: 0,
			responsesByLoader: new Map(),
			inflight: new Set(),
			lastNetworkAt: Date.now(),
		}
		this.tabs.set(tab.id, tab)
		this.tabOf.set(page, tab)
		if (this.activeTabId === undefined) this.activeTabId = tab.id
		if (announce && !this.ownPageOpening) {
			this.notes.push(
				`The page opened a new tab, ${tab.id}; it is not the active tab. Use tabs list or select to look at it.`,
			)
		}
		page.on('framenavigated', (frame) => {
			if (frame === page.mainFrame()) {
				tab.mainFrameCommits += 1
				this.checkLanding(tab)
			}
		})
		page.on('response', (response) => {
			try {
				if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
					const headers = response.headers()
					tab.mainDocumentResponses += 1
					tab.status = response.status()
					tab.wwwAuthenticate = headers['www-authenticate']
					tab.proxyAuthenticate = headers['proxy-authenticate']
				}
			} catch {
				// A response without a frame (a service worker's) says nothing about the page.
			}
		})
		const kind = (request: Request): boolean => PAGE_REQUEST_KINDS.has(request.resourceType())
		page.on('request', (request) => {
			if (tab.sent && SENT_REQUEST_KINDS.has(request.resourceType())) {
				tab.sent.count += 1
				if (tab.sent.list.length < EFFECT_REQUESTS_SHOWN) {
					tab.sent.list.push({ method: request.method(), url: request.url() })
				}
			}
			if (!kind(request)) return
			tab.inflight.add(request)
			tab.lastNetworkAt = Date.now()
		})
		const ended = (request: Request): void => {
			if (tab.inflight.delete(request)) tab.lastNetworkAt = Date.now()
		}
		page.on('requestfinished', ended)
		page.on('requestfailed', ended)
		page.on('dialog', (dialog) => this.onDialog(tab, dialog))
		page.on('download', (download) => {
			const name = download.suggestedFilename()
			this.notes.push(
				`A download of ${quoteShort(name)} was cancelled: the browser does not download files.`,
			)
			void download.cancel().catch(() => undefined)
		})
		page.on('close', () => {
			this.tabs.delete(tab.id)
			if (this.pendingDialog?.tab === tab) this.pendingDialog = undefined
			if (this.activeTabId === tab.id) this.selectTab([...this.tabs.keys()].pop())
		})
		return tab
	}

	private onDialog(tab: Tab, dialog: Dialog): void {
		if (dialog.type() === 'beforeunload') {
			// The call that left the page was approved; a "leave site?" prompt
			// would otherwise hold the navigation until it timed out.
			void dialog.accept().catch(() => undefined)
			this.notes.push('The page asked before leaving; it was left.')
			return
		}
		if (this.pendingDialog) {
			void dialog.dismiss().catch(() => undefined)
			return
		}
		this.pendingDialog = { tab, dialog }
		tab.onDialogOpened?.()
		this.notes.push(
			`A ${dialog.type()} dialog is open on tab ${tab.id}. Answer it with browser_act dialog: accept it${dialog.type() === 'prompt' ? ' (with promptText for the answer)' : ''} or dismiss it. The page waits for the answer.`,
		)
	}

	/** The route handler: stop top-level navigations the policy does not allow. */
	private async screen(route: Route): Promise<void> {
		const request = route.request()
		let topLevel = false
		if (request.isNavigationRequest()) {
			try {
				topLevel = request.frame().parentFrame() === null
			} catch {
				// A popup's first request is issued before its frame exists; it is
				// the top-level document of the new tab.
				topLevel = true
			}
		}
		if (topLevel) {
			const verdict = this.policy.landing(request.url())
			if (!verdict.allowed) {
				this.notes.push(
					`A navigation to ${verdict.origin} was blocked before it was sent: ${verdict.reason}. To go there, open it with navigate.`,
				)
				// `aborted`, not `blockedbyclient`: Chromium commits an error page
				// for the latter, which would replace the page the tab was on.
				await route.abort('aborted').catch(() => undefined)
				return
			}
		}
		await route.fallback().catch(() => undefined)
	}

	/** After a navigation lands: clear the tab if the policy does not allow where it is. */
	private checkLanding(tab: Tab): void {
		const url = tab.page.url()
		const verdict = this.policy.landing(url)
		if (verdict.allowed) return
		// An internal error page belongs to a failed load. Clear it without
		// leaving a policy notice for the next successful call.
		if (!url.startsWith('chrome-error:')) {
			const note = `Tab ${tab.id} ended up on ${verdict.origin}: ${verdict.reason}. It was cleared to about:blank.`
			if (!this.notes.includes(note)) this.notes.push(note)
		}
		const blank = tab.page
			.goto('about:blank')
			.catch(() => undefined)
			.finally(() => this.blanking.delete(blank))
		this.blanking.add(blank)
	}

	/**
	 * Wait until the tab's page is quiet (nothing changed in it and no request
	 * in flight for `quietMs`), or `capMs` has passed. Events the browser
	 * announces late (a popup, a download, a dialog) arrive inside the window.
	 * Then let any tab that was cleared to `about:blank` finish clearing.
	 */
	private async settle(
		tab: Tab,
		options: { readonly quietMs: number; readonly capMs: number } = {
			quietMs: QUIET_MS,
			capMs: ACT_SETTLE_CAP_MS,
		},
	): Promise<SettleOutcome> {
		const outcome = await waitUntilQuiet(
			{ now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
			this.quietProbe(tab),
			options,
		)
		while (this.blanking.size > 0) await Promise.all([...this.blanking])
		return outcome
	}

	private quietProbe(tab: Tab): SettleProbe {
		return {
			stillForMs: async () => {
				// A dialog pauses the page; nothing more will happen until it is answered.
				if (this.pendingDialog?.tab === tab || tab.page.isClosed()) return Number.MAX_SAFE_INTEGER
				if (tab.inflight.size > 0) return 0
				const sinceNetwork = Date.now() - tab.lastNetworkAt
				const sincePage = await Promise.race([
					tab.page.evaluate(msSinceLastChange).catch(() => 0),
					new Promise<number>((resolve) => setTimeout(() => resolve(0), 1000)),
				])
				return Math.min(sinceNetwork, sincePage)
			},
		}
	}

	private async activeTab(): Promise<Tab> {
		const context = await this.ensureContext()
		const current = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined
		if (current && !current.page.isClosed()) return current
		if (paneReusesTabs(context))
			throw new BrowserUnavailableError(
				'The browser pane does not let the agent open tabs. Open a tab in the Browser pane first.',
			)
		const page = await this.openOwnPage(context)
		const tab = this.adopt(page, false)
		this.activeTabId = tab.id
		return tab
	}

	private async openOwnPage(context: BrowserContext): Promise<Page> {
		this.ownPageOpening = true
		try {
			return await context.newPage()
		} finally {
			this.ownPageOpening = false
		}
	}

	private drainNotes(): string | undefined {
		if (this.notes.length === 0) return undefined
		const text = this.notes.join(' ')
		this.notes.length = 0
		return text
	}

	private async title(tab: Tab): Promise<string> {
		if (this.pendingDialog?.tab === tab) return ''
		return Promise.race([
			tab.page.title().catch(() => ''),
			new Promise<string>((resolve) => setTimeout(() => resolve(''), 1000)),
		])
	}

	private async pageInfo(tab: Tab): Promise<BrowserPageInfo> {
		const url = tab.page.url()
		return {
			origin: originOf(url),
			url,
			title: await this.title(tab),
			tab: tab.id,
		}
	}

	private result(extra: Omit<BrowserResult, 'message' | 'paneFallback'>): BrowserResult {
		const message = this.drainNotes()
		const paneFallback = this.paneFallback
		this.paneFallback = undefined
		return {
			...extra,
			...(message !== undefined ? { message } : {}),
			...(paneFallback ? { paneFallback } : {}),
		}
	}

	// -------------------------------------------------------------------------
	// Human handoff
	// -------------------------------------------------------------------------

	/** Read when the notice is written, so a session can settle it after the host was built. */
	private asksPersonToSignIn(): boolean {
		const option = this.options.askPersonToSignIn
		return typeof option === 'function' ? option() === true : option === true
	}

	private loginCommandFor(url: string): string | undefined {
		// A provider's tabs have no profile to sign in to from a terminal: name a command only
		// when the embedder supplied one for them.
		if ((this.provider || this.viaPreferred) && !this.options.loginCommand) return undefined
		const target = withoutQuery(url)
		return this.options.loginCommand
			? this.options.loginCommand(this.profile, target)
			: `namzu browser login ${this.profile} ${target}`
	}

	private humanRequired(
		reason: BrowserHumanRequiredError['reason'],
		url: string,
	): BrowserHumanRequiredError {
		const loginCommand = this.loginCommandFor(url)
		return new BrowserHumanRequiredError(reason, originOf(url), {
			profile: this.profile,
			...(loginCommand !== undefined ? { loginCommand } : {}),
		})
	}

	/** What the page shows that decides whether it needs a person. Reads the page; changes nothing. */
	private async pageSignals(tab: Tab): Promise<BrowserPageSignals> {
		const page = tab.page
		const url = page.url()
		const counts = await page
			.evaluate(countCredentialFields)
			.catch(() => ({ passwordFields: 0, oneTimeCodeFields: 0 }))
		const frameUrls: string[] = []
		for (const frame of page.frames()) {
			if (frame === page.mainFrame()) continue
			try {
				const element = await frame.frameElement()
				const box = await element.boundingBox()
				if (box && box.width >= CAPTCHA_FRAME_MIN_PX && box.height >= CAPTCHA_FRAME_MIN_PX) {
					frameUrls.push(frame.url())
				}
			} catch {
				// A frame that went away while we looked is not a challenge.
			}
		}
		return {
			url,
			title: await this.title(tab),
			...(tab.status !== undefined ? { status: tab.status } : {}),
			...(tab.wwwAuthenticate !== undefined ? { wwwAuthenticate: tab.wwwAuthenticate } : {}),
			...(tab.proxyAuthenticate !== undefined ? { proxyAuthenticate: tab.proxyAuthenticate } : {}),
			...counts,
			frameUrls,
		}
	}

	/**
	 * Whether the page already open still needs a person, read without acting:
	 * it never starts the browser, navigates, types, clicks or reads cookies or
	 * storage. `unknown` when no page is open or it cannot be read.
	 */
	async peekHumanRequired(): Promise<'still-required' | 'cleared' | 'unknown'> {
		if (!this.running) return 'unknown'
		const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined
		if (!tab || tab.page.isClosed()) return 'unknown'
		try {
			if (originOf(tab.page.url()) === 'null') return 'unknown'
			const signals = await this.pageSignals(tab)
			const classifier: BrowserHumanClassifierOptions = {
				...(this.options.signInAddresses ? { signInAddresses: this.options.signInAddresses } : {}),
				...(this.options.signInDetection ? { signInDetection: this.options.signInDetection } : {}),
			}
			return classifyHumanRequired(signals, classifier) ? 'still-required' : 'cleared'
		} catch {
			return 'unknown'
		}
	}

	/** Throw `browser_human_required` if the page needs a person. */
	private async checkHuman(tab: Tab): Promise<void> {
		const page = tab.page
		const url = page.url()
		if (originOf(url) === 'null' || this.pendingDialog?.tab === tab) return
		const signals = await this.pageSignals(tab)
		const classifier: BrowserHumanClassifierOptions = {
			...(this.options.signInAddresses ? { signInAddresses: this.options.signInAddresses } : {}),
			...(this.options.signInDetection ? { signInDetection: this.options.signInDetection } : {}),
		}
		const reason = classifyHumanRequired(signals, classifier)
		if (reason) throw this.humanRequired(reason, url)
		// A page with a password field that did not stop the turn: say so once
		// per address, so the model reports it instead of trying to type.
		const notice = signInNotice(
			signals,
			classifier,
			this.loginCommandFor(url),
			this.asksPersonToSignIn() && (!this.plan.headless || this.viaPreferred),
			this.viaPreferred ? 'the Browser pane' : undefined,
		)
		if (notice && tab.signInNoticeFor !== withoutQuery(url)) {
			tab.signInNoticeFor = withoutQuery(url)
			this.notes.push(notice)
		}
		if (tab.status === 401) {
			throw new Error(
				'The site returned HTTP 401 without a WWW-Authenticate challenge. Access was denied or the response is incomplete; no HTTP password prompt was identified. Tell the user the site refused this request.',
			)
		}
		if (tab.status === 407) {
			throw new Error(
				'The proxy returned HTTP 407 without a Proxy-Authenticate challenge. Access was denied or the response is incomplete; no proxy password prompt was identified. Tell the user the proxy refused this request.',
			)
		}
	}

	private documentResponse(tab: Tab): DocumentResponse {
		return {
			status: tab.status,
			wwwAuthenticate: tab.wwwAuthenticate,
			proxyAuthenticate: tab.proxyAuthenticate,
		}
	}

	private clearDocumentResponse(tab: Tab): void {
		tab.status = undefined
		tab.wwwAuthenticate = undefined
		tab.proxyAuthenticate = undefined
	}

	private setDocumentResponse(tab: Tab, response: DocumentResponse): void {
		tab.status = response.status
		tab.wwwAuthenticate = response.wwwAuthenticate
		tab.proxyAuthenticate = response.proxyAuthenticate
	}

	/** Chromium's loader ID belongs to a document, and survives same-document history moves. */
	private async loaderId(tab: Tab): Promise<string | undefined> {
		try {
			tab.cdp ??= await tab.page.context().newCDPSession(tab.page)
			const tree = (await tab.cdp.send('Page.getFrameTree')) as {
				frameTree?: { frame?: { loaderId?: unknown } }
			}
			const id = tree.frameTree?.frame?.loaderId
			return typeof id === 'string' && id.length > 0 ? id : undefined
		} catch {
			tab.cdp = undefined
			return undefined
		}
	}

	private rememberDocumentResponse(tab: Tab, loaderId: string, response: DocumentResponse): void {
		tab.responsesByLoader.delete(loaderId)
		tab.responsesByLoader.set(loaderId, response)
		if (tab.responsesByLoader.size > REMEMBERED_DOCUMENTS_MAX) {
			const oldest = tab.responsesByLoader.keys().next().value
			if (oldest !== undefined) tab.responsesByLoader.delete(oldest)
		}
	}

	private async beginDocumentResponseChange(tab: Tab): Promise<DocumentResponseCheckpoint> {
		const loaderId = await this.loaderId(tab)
		const previous = this.documentResponse(tab)
		if (loaderId !== undefined) this.rememberDocumentResponse(tab, loaderId, previous)
		const checkpoint = {
			previous,
			...(loaderId !== undefined ? { loaderId } : {}),
			responsesBefore: tab.mainDocumentResponses,
			commitsBefore: tab.mainFrameCommits,
		}
		this.clearDocumentResponse(tab)
		return checkpoint
	}

	private async finishDocumentResponseChange(
		tab: Tab,
		checkpoint: DocumentResponseCheckpoint,
	): Promise<void> {
		if (this.pendingDialog?.tab === tab) {
			// CDP page queries wait behind an open JavaScript dialog. The page
			// cannot commit a navigation until the dialog is answered.
			this.pendingDialog.checkpoint = checkpoint
			this.setDocumentResponse(tab, checkpoint.previous)
			return
		}
		const currentLoader = await this.loaderId(tab)
		const freshResponse = tab.mainDocumentResponses !== checkpoint.responsesBefore
		const committed =
			(currentLoader !== undefined &&
				checkpoint.loaderId !== undefined &&
				currentLoader !== checkpoint.loaderId) ||
			tab.mainFrameCommits !== checkpoint.commitsBefore
		if (currentLoader !== undefined && currentLoader === checkpoint.loaderId) {
			// A hash change, pushState, no-op, or failed request left this document in place.
			this.setDocumentResponse(tab, checkpoint.previous)
		} else if (freshResponse && committed) {
			// A new main-document response and a committed navigation agree.
		} else if (freshResponse) {
			this.setDocumentResponse(tab, checkpoint.previous)
			throw new Error(
				'The browser received a document response but could not confirm that it replaced the current page. Its access status is unknown; do not treat this as a successful page load.',
			)
		} else if (!freshResponse && currentLoader && tab.responsesByLoader.has(currentLoader)) {
			// Back-forward cache restores a document without another response event.
			this.setDocumentResponse(tab, tab.responsesByLoader.get(currentLoader) as DocumentResponse)
		} else if (!freshResponse && !committed) {
			// CDP can be unavailable while the browser is closing; no frame moved.
			this.setDocumentResponse(tab, checkpoint.previous)
		} else if (!freshResponse && originOf(tab.page.url()) !== 'null') {
			throw new Error(
				'The browser moved to a page without a response that could be verified. Its access status is unknown; do not treat this as a successful page load.',
			)
		}
		if (currentLoader !== undefined) {
			this.rememberDocumentResponse(tab, currentLoader, this.documentResponse(tab))
		}
	}

	// -------------------------------------------------------------------------
	// Calls
	// -------------------------------------------------------------------------

	private async guarded<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
		if (signal?.aborted) throw new Error('The browser call was cancelled.')
		if (!signal) return run()
		let onAbort: (() => void) | undefined
		const aborted = new Promise<never>((_, reject) => {
			onAbort = () => reject(new Error('The browser call was cancelled.'))
			signal.addEventListener('abort', onAbort, { once: true })
		})
		try {
			return await Promise.race([run(), aborted])
		} finally {
			if (onAbort) signal.removeEventListener('abort', onAbort)
		}
	}

	async observe(
		action: BrowserObserveAction,
		options?: BrowserCallOptions,
	): Promise<BrowserResult> {
		return this.guarded(options?.signal, () => this.runObserve(action))
	}

	async act(action: BrowserActAction, options?: BrowserCallOptions): Promise<BrowserResult> {
		return this.guarded(options?.signal, () => this.runAct(action))
	}

	private async runObserve(action: BrowserObserveAction): Promise<BrowserResult> {
		switch (action.action) {
			case 'navigate':
				return this.navigate(await this.activeTab(), action.url)
			case 'back':
			case 'forward':
			case 'reload':
				return this.history(action.action)
			case 'snapshot':
				return this.snapshot(action)
			case 'screenshot':
				return this.screenshot(action.ref, action.fullPage)
			case 'scroll':
				return this.scroll(action.direction, action.ref, action.amount)
			case 'wait_for':
				return this.waitFor(action)
			case 'tabs':
				return this.tabsCall(action)
			case 'value':
				return this.readValue(action.ref)
		}
	}

	private async navigate(tab: Tab, rawUrl: string): Promise<BrowserResult> {
		const verdict = canonicalizeBrowserUrl(rawUrl)
		if (!verdict.ok)
			throw new BrowserSiteDeniedError('', `The address was refused: ${verdict.reason}`)
		if (verdict.url !== 'about:blank') {
			const level = this.policy.levelOf(verdict.origin)
			if (level === 'deny') throw new BrowserSiteDeniedError(verdict.origin)
			this.policy.approve(verdict.origin)
		}
		if (this.context && paneReusesTabs(this.context)) {
			const matching =
				tab.page.url() === verdict.url
					? tab
					: [...this.tabs.values()].find((t) => !t.page.isClosed() && t.page.url() === verdict.url)
			if (matching) {
				if (matching !== tab) {
					this.selectTab(matching.id)
					await matching.page.bringToFront().catch(() => undefined)
				}
				return this.afterNavigation(matching)
			}
		}
		await this.dismissPendingDialog(tab)
		const checkpoint = await this.beginDocumentResponseChange(tab)
		const notesBefore = this.notes.length
		const urlBefore = tab.page.url()
		try {
			await tab.page.goto(verdict.url, { waitUntil: 'domcontentloaded' })
		} catch (error) {
			await this.finishDocumentResponseChange(tab, checkpoint).catch(() => undefined)
			const reason = firstLine(error)
			// An origin auth challenge can reject goto before the document commits.
			if (/^page\.goto: net::ERR_INVALID_AUTH_CREDENTIALS\b/.test(reason)) {
				await this.settle(tab)
				throw this.humanRequired('http-auth', verdict.url)
			}
			if (reason.includes('ERR_UNEXPECTED_PROXY_AUTH')) {
				await this.settle(tab)
				throw new Error(
					'The browser refused an HTTP 407 proxy response before the page loaded. Proxy access is unavailable or its response is invalid; no usable password prompt was identified. Tell the user the proxy refused this request.',
				)
			}
			// A download is an answer to the navigation, not a failure; its note
			// says so. An abort or block that was superseded by a redirect has
			// moved the tab to another page and is read as before. Otherwise the
			// old document is still in place and its snapshot and sign-in
			// signals do not describe the requested navigation.
			const download = reason.includes('Download is starting')
			const superseded =
				/ERR_BLOCKED_BY_CLIENT|ERR_ABORTED/.test(reason) &&
				tab.page.url() !== urlBefore &&
				tab.page.url() !== 'about:blank'
			if (!download && !superseded) {
				const details = this.notes.splice(notesBefore).join(' ')
				throw new Error(`Could not open ${verdict.url}: ${reason}${details ? `\n${details}` : ''}`)
			}
		}
		await this.finishDocumentResponseChange(tab, checkpoint)
		return this.afterNavigation(tab)
	}

	private async afterNavigation(tab: Tab): Promise<BrowserResult> {
		// The document first (a page that has not finished loading has not
		// finished building itself), then the same quiet the actions wait for.
		await tab.page
			.waitForLoadState('load', { timeout: NAVIGATE_SETTLE_CAP_MS })
			.catch(() => undefined)
		const settled = await this.settle(tab, { quietMs: QUIET_MS, capMs: NAVIGATE_SETTLE_CAP_MS })
		this.checkLanding(tab)
		while (this.blanking.size > 0) await Promise.all([...this.blanking])
		await this.checkHuman(tab)
		if (!settled.quiet) {
			this.notes.push(
				`The page was still changing after ${settled.waitedMs} ms, so what it shows may be unfinished. Call browser with wait_for and stable, or take a snapshot.`,
			)
		}
		const populated =
			originOf(tab.page.url()) === 'null' ||
			(await tab.page.evaluate(hasVisibleContent).catch(() => true))
		if (!populated) {
			this.notes.push(
				`The page has nothing to read yet (waited ${settled.waitedMs} ms). Call browser with wait_for and stable, or reload.`,
			)
		}
		// The model's next step after opening a page is to read it, so the
		// reading comes with the open: one request fewer on every page visit.
		if (populated && originOf(tab.page.url()) !== 'null') {
			try {
				const snapshot = await this.takeSnapshot(tab)
				return this.result({ page: snapshot.page, snapshot })
			} catch {
				// An unreadable page still opened; say where we are and let the model ask again.
			}
		}
		return this.result({ page: await this.pageInfo(tab) })
	}

	private async history(which: 'back' | 'forward' | 'reload'): Promise<BrowserResult> {
		const tab = await this.activeTab()
		await this.dismissPendingDialog(tab)
		const checkpoint = await this.beginDocumentResponseChange(tab)
		// `commit`, then the document as a bonus: a page restored from the
		// back-forward cache fires no `domcontentloaded`, so waiting for it
		// timed out after a history move that had long finished (measured
		// with the Windows engine: 30 s, then a failure, on a page that was
		// already back).
		const options = { waitUntil: 'commit' as const }
		const before = tab.page.url()
		let response: unknown = true
		try {
			response =
				which === 'back'
					? await tab.page.goBack(options)
					: which === 'forward'
						? await tab.page.goForward(options)
						: await tab.page.reload(options)
		} catch (error) {
			await this.finishDocumentResponseChange(tab, checkpoint).catch(() => undefined)
			if (!/ERR_BLOCKED_BY_CLIENT|ERR_ABORTED/.test(firstLine(error))) throw error
		}
		await this.finishDocumentResponseChange(tab, checkpoint)
		if (response !== null) {
			await tab.page
				.waitForLoadState('domcontentloaded', { timeout: HISTORY_LOAD_WAIT_MS })
				.catch(() => undefined)
		}
		// `null` is also what a restore from the back-forward cache returns:
		// no network response. Only an unchanged address means nowhere to go.
		if (response === null && which !== 'reload' && tab.page.url() === before) {
			this.notes.push(`There is no page to go ${which} to.`)
		}
		return this.afterNavigation(tab)
	}

	private async dismissPendingDialog(tab: Tab): Promise<void> {
		const pending = this.pendingDialog
		if (!pending || pending.tab !== tab) return
		this.pendingDialog = undefined
		await pending.dialog.dismiss().catch(() => undefined)
		this.notes.push('The open dialog was dismissed.')
	}

	/** Read the live tree without changing the refs last shown to the model. */
	private async readTree(tab: Tab) {
		const url = tab.page.url()
		const commits = tab.mainFrameCommits
		const { nodes, hidden, redact } = await captureAriaTree(
			tab.page,
			this.options.actionTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS,
		)
		if (url !== tab.page.url() || commits !== tab.mainFrameCommits) {
			throw new Error('The page moved while being read. Take a new snapshot.')
		}
		const whole = renderAriaTree(nodes, hidden, undefined, redact)
		if (!whole) throw new Error('The page could not be read.')
		return { nodes, hidden, redact, whole }
	}

	private async takeSnapshot(
		tab: Tab,
		request: {
			readonly ref?: string
			readonly view?: BrowserSnapshotView
			readonly query?: string
			readonly role?: string
		} = {},
	): Promise<BrowserSnapshot> {
		const pending = this.pendingDialog
		if (pending && pending.tab === tab) {
			const dialog = pending.dialog
			const lines = [
				`- dialog (${dialog.type()}) ${JSON.stringify(dialog.message().replace(/\s+/g, ' ').trim())}`,
			]
			if (dialog.type() === 'prompt')
				lines.push(`  - /default: ${JSON.stringify(dialog.defaultValue())}`)
			lines.push('  - (the page is paused until the dialog is answered)')
			return { page: await this.pageInfo(tab), text: lines.join('\n') }
		}
		const { ref, view = 'full', query, role } = request
		const url = tab.page.url()
		const commits = tab.mainFrameCommits
		const { nodes, hidden, redact, whole } = await this.readTree(tab)
		if (ref !== undefined) this.requireRef(tab, ref, whole.refs)
		// A region is cut from the whole-page tree: a snapshot of one element would replace the ref table.
		const scope = ref === undefined ? nodes : (subtreeOf(nodes, ref) ?? [])
		let text: string
		if (query !== undefined || role !== undefined) {
			const found = findInTree(
				scope,
				hidden,
				redact,
				{ ...(query !== undefined ? { query } : {}), ...(role !== undefined ? { role } : {}) },
				BROWSER_FIND_MAX_MATCHES,
			)
			text = found.lines.join('\n')
			const what = [
				query !== undefined ? `text ${quoteShort(query, 60)}` : '',
				role !== undefined ? `role ${quoteShort(role, 30)}` : '',
			]
				.filter(Boolean)
				.join(' and ')
			this.notes.unshift(
				found.total === 0
					? `Nothing on the page matches ${what}.`
					: found.total > found.lines.length
						? `${found.total} elements match ${what}; the first ${found.lines.length} are listed. Narrow the search.`
						: `${found.total} element${found.total === 1 ? '' : 's'} match${found.total === 1 ? 'es' : ''} ${what}.`,
			)
		} else if (view === 'interactive') {
			text = renderInteractive(scope, hidden, redact)
			tab.lastSeen = whole.text
		} else if (view === 'reading') {
			text = renderReading(scope, hidden, redact)
			tab.lastSeen = whole.text
		} else if (view === 'delta') {
			const before = tab.lastSeen
			if (before === undefined) {
				this.notes.unshift(
					'There is no earlier snapshot of this tab to compare with; this is the whole page.',
				)
				text =
					ref === undefined ? whole.text : (renderAriaTree(nodes, hidden, ref, redact)?.text ?? '')
			} else {
				const diff = diffLines(before, whole.text, DELTA_LINES_SHOWN)
				text =
					diff.added === 0 && diff.removed === 0
						? '(no change since the last snapshot)'
						: [
								...diff.addedLines.map((l) => `+ ${l}`),
								...(diff.added > diff.addedLines.length
									? [`  (${diff.added - diff.addedLines.length} more lines added)`]
									: []),
								...diff.removedLines.map((l) => `- ${l}`),
								...(diff.removed > diff.removedLines.length
									? [`  (${diff.removed - diff.removedLines.length} more lines removed)`]
									: []),
							].join('\n')
				this.notes.unshift(
					`Changes since the last snapshot: ${diff.added} lines added, ${diff.removed} removed. Take a full snapshot to see the whole page again.`,
				)
			}
			tab.lastSeen = whole.text
		} else {
			text =
				ref === undefined ? whole.text : (renderAriaTree(nodes, hidden, ref, redact)?.text ?? '')
			if (ref === undefined) tab.lastSeen = whole.text
		}
		if (text.trim() === '') text = '(nothing readable on this page)'
		const page = await this.pageInfo(tab)
		if (url !== page.url || commits !== tab.mainFrameCommits) {
			throw new Error('The page moved while being read. Take a new snapshot.')
		}
		const reading = { tabId: tab.id, url, commits, refs: whole.refs }
		const first = this.pager.start(text)
		if (view !== 'reading' || query !== undefined || role !== undefined) {
			this.rememberRefs(tab, reading, first.text)
			this.cursorSnapshot = { tab, reading }
		} else {
			this.cursorSnapshot = { tab, reading: { ...reading, refs: new Map() } }
		}
		return {
			page,
			text: first.text,
			...(first.nextCursor !== undefined ? { nextCursor: first.nextCursor } : {}),
		}
	}

	private async snapshot(
		request: Extract<BrowserObserveAction, { action: 'snapshot' }>,
	): Promise<BrowserResult> {
		const tab = await this.activeTab()
		if (request.cursor !== undefined) {
			const cursor = this.cursorSnapshot
			const next =
				cursor?.tab === tab && this.isCurrent(tab, cursor.reading)
					? this.pager.resume(request.cursor)
					: undefined
			if (!cursor || !next) {
				throw new Error(
					'That cursor belongs to an older snapshot. Take a new snapshot and page through it.',
				)
			}
			const page = await this.pageInfo(tab)
			if (!this.isCurrent(tab, cursor.reading)) {
				throw new Error('The page moved while being read. Take a new snapshot.')
			}
			this.rememberRefs(tab, cursor.reading, next.text)
			return this.result({
				snapshot: {
					page,
					text: next.text,
					...(next.nextCursor !== undefined ? { nextCursor: next.nextCursor } : {}),
				},
			})
		}
		await this.settle(tab, { quietMs: PRE_ACT_QUIET_MS, capMs: PRE_ACT_CAP_MS })
		return this.result({
			snapshot: await this.takeSnapshot(tab, {
				...(request.ref !== undefined ? { ref: request.ref } : {}),
				...(request.view !== undefined ? { view: request.view } : {}),
				...(request.query !== undefined ? { query: request.query } : {}),
				...(request.role !== undefined ? { role: request.role } : {}),
			}),
		})
	}

	private isCurrent(tab: Tab, reading: RefSnapshot): boolean {
		return (
			reading.tabId === tab.id &&
			reading.url === tab.page.url() &&
			reading.commits === tab.mainFrameCommits
		)
	}

	private currentRefs(tab: Tab): ReadonlyMap<string, BrowserRefDescription> | undefined {
		const seen = tab.seen
		return seen && this.isCurrent(tab, seen) ? seen.refs : undefined
	}

	private rememberRefs(tab: Tab, reading: RefSnapshot, text: string): void {
		const refs = new Map(this.currentRefs(tab))
		for (const line of text.split('\n')) {
			// Removed delta lines describe the old page. A quoted name can itself contain "[ref=...]".
			const markup = line.replace(/"(?:[^"\\]|\\.)*"/g, '""')
			const own = /^ *(?:\+ |- )[\w-]+(?: "")?(?: \[(?!ref=)[^\]]*\])* \[ref=([\w-]+)\]/.exec(
				markup,
			)
			const context = / \(in [\w-]+(?: "")? \[ref=([\w-]+)\]\)$/.exec(markup)
			const ref = own?.[1] ?? (markup.startsWith('- ') ? context?.[1] : undefined)
			if (ref === undefined) continue
			const description = reading.refs.get(ref)
			if (description) refs.set(ref, description)
		}
		tab.seen = { ...reading, refs }
	}

	private requireRef(
		tab: Tab,
		ref: string,
		fresh?: ReadonlyMap<string, BrowserRefDescription>,
	): void {
		const seen = this.currentRefs(tab)?.get(ref)
		const live = fresh?.get(ref)
		if (!seen || (fresh && (!live || seen.role !== live.role || seen.name !== live.name))) {
			throw new BrowserStaleRefError(ref)
		}
	}

	private async resolveRef(tab: Tab, ref: string): Promise<Locator> {
		this.requireRef(tab, ref)
		const locator = locateRef(tab.page, ref)
		let count = 0
		try {
			count = await locator.count()
		} catch {
			count = 0
		}
		if (count !== 1) throw new BrowserStaleRefError(ref)
		return locator
	}

	private async screenshot(ref?: string, fullPage?: boolean): Promise<BrowserResult> {
		const tab = await this.activeTab()
		if (this.pendingDialog?.tab === tab) {
			throw new Error(
				'A dialog is open; answer it with browser_act dialog before taking a screenshot.',
			)
		}
		// Screenshots are image blocks sent to the model. Mask the fields that
		// take a password or a one-time code, in every frame; the other inputs
		// stay visible, because a search box or an address field the model
		// cannot read cannot be checked. Closed shadow roots and page-drawn
		// text remain outside this mask.
		const mask = await this.credentialMask(tab)
		const data =
			ref !== undefined
				? await (await this.resolveRef(tab, ref)).screenshot({
						type: 'png',
						mask,
						maskColor: SCREENSHOT_INPUT_MASK_COLOR,
					})
				: await tab.page.screenshot({
						type: 'png',
						fullPage: fullPage === true,
						mask,
						maskColor: SCREENSHOT_INPUT_MASK_COLOR,
					})
		const bytes = new Uint8Array(data)
		const size = pngSize(bytes)
		return this.result({
			screenshot: {
				page: await this.pageInfo(tab),
				data: bytes,
				mimeType: 'image/png',
				width: size.width,
				height: size.height,
			},
		})
	}

	/** Locators of the credential fields (password, one-time code) of every frame of the tab. */
	private async credentialMask(tab: Tab): Promise<Locator[]> {
		const out: Locator[] = []
		for (const frame of tab.page.frames()) {
			const inputs = frame.locator('input, textarea')
			let count = 0
			try {
				count = Math.min(await inputs.count(), MASK_CANDIDATES_MAX)
			} catch {
				// A frame that went away while we looked has nothing to mask.
				continue
			}
			const verdicts = await Promise.all(
				Array.from({ length: count }, async (_, index) => {
					try {
						return isCredentialField(
							await inputs.nth(index).evaluate(fieldFacts, undefined, { timeout: 2000 }),
						)
					} catch {
						// A field that cannot be asked about is hidden to be safe.
						return true
					}
				}),
			)
			verdicts.forEach((hide, index) => {
				if (hide) out.push(inputs.nth(index))
			})
		}
		return out
	}

	/** One element's current value and state, read from the page itself. */
	private async readValue(ref: string): Promise<BrowserResult> {
		const tab = await this.activeTab()
		if (this.pendingDialog?.tab === tab) {
			throw new Error('A dialog is open; answer it with browser_act dialog before reading a value.')
		}
		const locator = await this.resolveRef(tab, ref)
		const facts = await locator.evaluate(fieldFacts)
		const described = this.currentRefs(tab)?.get(ref)
		const page = await this.pageInfo(tab)
		const hidden = isCredentialField(facts)
		const read = hidden ? undefined : await locator.evaluate(valueFacts)
		const value: BrowserValue = {
			page,
			ref,
			...(described?.role !== undefined ? { role: described.role } : {}),
			...(described?.name !== undefined ? { name: described.name } : {}),
			...(read?.value !== undefined ? { value: read.value } : {}),
			state: read?.state ?? [],
			...(read?.options !== undefined ? { options: read.options } : {}),
			...(hidden ? { hidden: true } : {}),
		}
		return this.result({ value })
	}

	private async scroll(
		direction: 'up' | 'down' | 'left' | 'right',
		ref?: string,
		amount?: number,
	): Promise<BrowserResult> {
		const tab = await this.activeTab()
		const screens = amount ?? 1
		const vector = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[direction]
		const [dx, dy] = vector as [number, number]
		if (ref !== undefined) {
			const locator = await this.resolveRef(tab, ref)
			await locator.evaluate(
				(el, [x, y, n]) => {
					el.scrollBy({
						left: x * el.clientWidth * 0.9 * n,
						top: y * el.clientHeight * 0.9 * n,
					})
				},
				[dx, dy, screens] as const,
			)
		} else {
			await tab.page.evaluate(
				([x, y, n]) => {
					window.scrollBy({
						left: x * window.innerWidth * 0.9 * n,
						top: y * window.innerHeight * 0.9 * n,
					})
				},
				[dx, dy, screens] as const,
			)
		}
		this.notes.unshift(`Scrolled ${direction}.`)
		return this.result({ page: await this.pageInfo(tab) })
	}

	private async waitFor(
		action: Extract<BrowserObserveAction, { action: 'wait_for' }>,
	): Promise<BrowserResult> {
		const tab = await this.activeTab()
		const timeout = Math.min(action.timeMs ?? 30_000, 30_000)
		if (this.pendingDialog?.tab === tab) {
			return this.result({ page: await this.pageInfo(tab) })
		}
		if (action.text !== undefined || action.textGone !== undefined) {
			const text = (action.text ?? action.textGone) as string
			const state = action.text !== undefined ? 'visible' : 'hidden'
			try {
				await tab.page.getByText(text).first().waitFor({ state, timeout })
				this.notes.unshift(
					action.text !== undefined
						? `${quoteShort(text)} is on the page.`
						: `${quoteShort(text)} is gone.`,
				)
			} catch {
				this.notes.unshift(
					action.text !== undefined
						? `${quoteShort(text)} did not appear within ${timeout} ms.`
						: `${quoteShort(text)} was still there after ${timeout} ms.`,
				)
			}
		} else if (action.stable !== true) {
			await tab.page.waitForTimeout(timeout)
			this.notes.unshift(`Waited ${timeout} ms.`)
		}
		if (action.stable === true) {
			const cap = action.timeMs !== undefined ? timeout : STABLE_DEFAULT_WAIT_MS
			const settled = await this.settle(tab, { quietMs: QUIET_MS, capMs: cap })
			this.notes.push(
				settled.quiet
					? `The page is quiet (nothing changed for ${QUIET_MS} ms; waited ${settled.waitedMs} ms).`
					: `The page was still changing after ${settled.waitedMs} ms.`,
			)
		}
		return this.result({ page: await this.pageInfo(tab) })
	}

	private selectTab(id: string | undefined): void {
		if (this.activeTabId === id) return
		this.activeTabId = id
		const tab = id ? this.tabs.get(id) : undefined
		if (tab) tab.seen = undefined
		this.cursorSnapshot = undefined
	}

	private async tabsCall(
		action: Extract<BrowserObserveAction, { action: 'tabs' }>,
	): Promise<BrowserResult> {
		const context = await this.ensureContext()
		const active = await this.activeTab()
		switch (action.op) {
			case 'list':
				return this.result({ tabs: await this.tabList() })
			case 'select': {
				const tab = this.tabs.get(action.tab ?? '')
				if (!tab) throw new Error(`There is no tab ${action.tab}. List the tabs to see their ids.`)
				this.selectTab(tab.id)
				await tab.page.bringToFront().catch(() => undefined)
				return this.result({ page: await this.pageInfo(tab) })
			}
			case 'close': {
				const tab = this.tabs.get(action.tab ?? '')
				if (!tab) throw new Error(`There is no tab ${action.tab}. List the tabs to see their ids.`)
				await this.closeTabPage(tab)
				this.tabs.delete(tab.id)
				if (this.activeTabId === tab.id) this.selectTab([...this.tabs.keys()].pop())
				return this.result({ tabs: await this.tabList() })
			}
			case 'new': {
				if (action.url !== undefined && paneReusesTabs(context)) {
					return this.navigate(active, action.url)
				}
				const page = await this.openOwnPage(context)
				const tab = this.adopt(page, false)
				this.selectTab(tab.id)
				if (action.url === undefined || action.url === 'about:blank') {
					return this.result({ page: await this.pageInfo(tab) })
				}
				return this.navigate(tab, action.url)
			}
		}
	}

	private async closeTabPage(tab: Tab): Promise<void> {
		if (this.where !== 'pane') {
			await tab.page.close().catch(() => undefined)
			return
		}
		// Page.close waits for a detach even when the pane rejects Target.closeTarget.
		// Send the request directly so a held or primary tab returns its refusal.
		const context = tab.page.context()
		const browser = context.browser()
		if (!browser) throw new Error('The Browser pane is not connected.')
		tab.cdp ??= await context.newCDPSession(tab.page)
		const { targetInfo } = await tab.cdp.send('Target.getTargetInfo')
		const session = await browser.newBrowserCDPSession()
		try {
			await session.send('Target.closeTarget', { targetId: targetInfo.targetId })
		} finally {
			await session.detach().catch(() => undefined)
		}
	}

	private async tabList(): Promise<BrowserTabInfo[]> {
		const out: BrowserTabInfo[] = []
		for (const tab of this.tabs.values()) {
			if (tab.page.isClosed()) continue
			out.push({
				...(await this.pageInfo(tab)),
				active: tab.id === this.activeTabId,
			})
		}
		return out
	}

	// -------------------------------------------------------------------------
	// Acting
	// -------------------------------------------------------------------------

	private async guardField(locator: Probe): Promise<ElementFieldFacts> {
		const facts = await evaluateOn(locator, fieldFacts)
		if (isCredentialField(facts)) {
			throw new Error(
				'This action targets a password or one-time-code control. Ask the operator to use the browser window. Do the other steps of the task that do not need it, then tell the user which step was left and why.',
			)
		}
		return facts
	}

	/** Refuse direct form submission while a form holds a password or code input. */
	private async guardCredentialForm(
		locator: Probe,
		action: 'click' | 'press' | 'type-submit',
		key?: string,
	): Promise<void> {
		const context = await evaluateOn(locator, (element) => {
			const label = element.closest('label') as HTMLLabelElement | null
			const labelledField = label?.control
				? {
						tag: label.control.tagName.toLowerCase(),
						type: label.control instanceof HTMLInputElement ? label.control.type.toLowerCase() : '',
						autocomplete: label.control.getAttribute('autocomplete') ?? '',
						name: label.control.getAttribute('name') ?? '',
						id: label.control.id,
						label: label.textContent ?? '',
					}
				: undefined
			const button = element.closest('button, input[type="submit"], input[type="image"]')
			const associated = (button ?? element) as HTMLInputElement
			const form = associated.form ?? element.closest('form')
			const fields = form
				? Array.from(form.elements)
						.filter(
							(field) => field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement,
						)
						.map((field) => ({
							tag: field.tagName.toLowerCase(),
							type: field instanceof HTMLInputElement ? field.type.toLowerCase() : '',
							autocomplete: field.getAttribute('autocomplete') ?? '',
							name: field.getAttribute('name') ?? '',
							id: field.id,
							label: [
								field.getAttribute('aria-label') ?? '',
								field.getAttribute('placeholder') ?? '',
								...Array.from((field as HTMLInputElement).labels ?? []).map(
									(label) => label.textContent ?? '',
								),
							].join(' '),
						}))
				: []
			return { isFormButton: button !== null, labelledField, fields }
		})
		if (context.labelledField && isCredentialField(context.labelledField)) {
			throw new Error('This action targets a password or one-time-code control.')
		}
		if (!context.fields.some(isCredentialField)) return
		if (
			(action === 'click' && context.isFormButton) ||
			(action === 'press' && (context.isFormButton || /enter|return/i.test(key ?? ''))) ||
			action === 'type-submit'
		) {
			throw new Error(
				'This action could submit a form containing a password or one-time-code control. Ask the operator to use the browser window. Do the other steps of the task that do not need it, then tell the user which step was left and why.',
			)
		}
	}

	/** What the action did, from the tree before and the tree now. */
	private async effectSince(
		before: string | undefined,
		urlBefore: string,
		tabsBefore: number,
		tab: Tab,
		settled: SettleOutcome,
		sent: Tab['sent'],
		showLines: boolean,
	): Promise<BrowserEffect | undefined> {
		if (before === undefined || this.pendingDialog?.tab === tab || tab.page.isClosed())
			return undefined
		const url = tab.page.url()
		const commits = tab.mainFrameCommits
		let after: Awaited<ReturnType<PlaywrightBrowserHost['readTree']>>['whole']
		try {
			after = (await this.readTree(tab)).whole
		} catch {
			return undefined
		}
		const effect = buildEffect(
			{
				beforeTree: before,
				afterTree: after.text,
				urlBefore,
				urlNow: tab.page.url(),
				tabsBefore,
				tabsNow: this.tabs.size,
				settle: { quiet: settled.quiet, waitedMs: settled.waitedMs, capMs: settled.capMs },
				...(sent ? { sent: sent.list, sentCount: sent.count } : {}),
			},
			EFFECT_LINES_SHOWN,
		)
		const reading = { tabId: tab.id, url, commits, refs: after.refs }
		if (showLines && this.isCurrent(tab, reading)) {
			this.rememberRefs(tab, reading, effect.addedLines.map((line) => `+ ${line}`).join('\n'))
		}
		return effect
	}

	private requireOrigin(tab: Tab, origin: string): string {
		const expected = canonicalizeBrowserOrigin(origin)
		const live = originOf(tab.page.url())
		if (!expected.ok || expected.origin !== live) {
			throw new BrowserOriginMismatchError(
				expected.ok ? expected.origin : origin,
				live === 'null' ? 'about:blank' : live,
			)
		}
		return live
	}

	private async runAct(action: BrowserActAction): Promise<BrowserResult> {
		const tab = await this.activeTab()
		await this.settle(tab, { quietMs: PRE_ACT_QUIET_MS, capMs: PRE_ACT_CAP_MS })
		const live = this.requireOrigin(tab, action.origin)
		if (!this.policy.canAct(live)) {
			throw new BrowserSiteDeniedError(
				live,
				`${live} may be read but not changed under the site rules.`,
			)
		}
		if (action.action === 'dialog') return this.answerDialog(tab, action)
		if (this.pendingDialog?.tab === tab) {
			throw new Error(
				'A dialog is open on this tab; answer it with browser_act dialog first (accept or dismiss).',
			)
		}
		const urlBefore = tab.page.url()
		const commitsBefore = tab.mainFrameCommits
		const tabsBefore = this.tabs.size
		const refs =
			action.action === 'fill_form'
				? action.fields.map((field) => field.ref)
				: action.ref === undefined
					? []
					: [action.ref]
		const baseline = await this.readTree(tab).catch(() => undefined)
		this.requireOrigin(tab, action.origin)
		const fresh = baseline?.whole.refs ?? new Map()
		for (const ref of refs) this.requireRef(tab, ref, fresh)
		const treeBefore = baseline?.whole.text
		const checkpoint = await this.beginDocumentResponseChange(tab)
		let settled: SettleOutcome | undefined
		const sent: NonNullable<Tab['sent']> = { count: 0, list: [] }
		tab.sent = sent
		const beforeDispatch = () => {
			this.requireOrigin(tab, action.origin)
			for (const ref of refs) this.requireRef(tab, ref, fresh)
			if (tab.page.url() !== urlBefore || tab.mainFrameCommits !== commitsBefore) {
				throw new BrowserNoEffectError(action.action, 'the page moved before the action')
			}
		}
		try {
			beforeDispatch()
			await this.perform(tab, action, beforeDispatch)
			if (this.pendingDialog?.tab !== tab) {
				settled = await this.untilDialog(tab, () => this.settle(tab)).catch((error) => {
					if (this.pendingDialog?.tab !== tab) throw error
					return undefined
				})
			}
		} catch (error) {
			await this.finishDocumentResponseChange(tab, checkpoint).catch(() => undefined)
			throw error
		} finally {
			tab.sent = undefined
		}
		this.checkLanding(tab)
		while (this.blanking.size > 0) await Promise.all([...this.blanking])
		await this.finishDocumentResponseChange(tab, checkpoint)
		const dispatch = {
			dispatched: true as const,
			navigationCommitted: tab.mainFrameCommits !== commitsBefore,
		}
		const dialog = this.pendingDialog
		if (dialog?.tab === tab) {
			const type = dialog.dialog.type()
			if (type === 'alert' || type === 'confirm' || type === 'prompt') {
				return this.result({
					dialog: { type, message: dialog.dialog.message() },
					effect: {
						...dispatch,
						dialogPending: true,
						added: 0,
						removed: 0,
						addedLines: [],
						removedLines: [],
					},
					...(action.snapshot
						? { snapshot: await this.takeSnapshot(tab) }
						: { page: await this.pageInfo(tab) }),
				})
			}
		}
		await this.checkHuman(tab)
		const after = this.tabs.get(tab.id) ?? tab
		const observed =
			settled &&
			(await this.effectSince(
				treeBefore,
				urlBefore,
				tabsBefore,
				after,
				settled,
				sent,
				!action.snapshot,
			))
		const effect = {
			...(observed ?? { added: 0, removed: 0, addedLines: [], removedLines: [] }),
			...dispatch,
			...(settled ? { settle: settled } : {}),
		}
		if (action.snapshot) {
			return this.result({
				snapshot: await this.takeSnapshot(after),
				effect,
			})
		}
		return this.result({ page: await this.pageInfo(after), effect })
	}

	private async answerDialog(
		tab: Tab,
		action: Extract<BrowserActAction, { action: 'dialog' }>,
	): Promise<BrowserResult> {
		const pending = this.pendingDialog
		if (!pending || pending.tab !== tab) throw new Error('No dialog is open on this tab.')
		const dialogType = pending.dialog.type()
		if (action.accept && action.promptText !== undefined && dialogType !== 'prompt') {
			throw new Error(
				`promptText only answers a prompt dialog; this one is a ${dialogType} dialog. Nothing was typed and the dialog is still open: accept it without promptText, or dismiss it.`,
			)
		}
		if (
			action.accept &&
			dialogType === 'prompt' &&
			action.promptText !== undefined &&
			action.promptText !== '' &&
			asksForCredential(pending.dialog.message())
		) {
			throw new Error(
				'This prompt asks for a password, passcode or one-time code. Nothing was typed and the dialog is still open: credentials are only entered by the user, in the browser window. Dismiss it, or accept it without promptText.',
			)
		}
		this.pendingDialog = undefined
		const checkpoint = pending.checkpoint ?? {
			previous: this.documentResponse(tab),
			responsesBefore: tab.mainDocumentResponses,
			commitsBefore: tab.mainFrameCommits,
		}
		this.clearDocumentResponse(tab)
		try {
			if (action.accept) await pending.dialog.accept(action.promptText)
			else await pending.dialog.dismiss()
		} catch (error) {
			this.setDocumentResponse(tab, checkpoint.previous)
			throw new BrowserOutcomeUnknownError('dialog', error)
		}
		this.notes.unshift(
			action.accept
				? `The dialog was accepted${dialogType === 'prompt' ? (action.promptText ? ' with the text given' : ' with an empty answer') : ''}.`
				: 'The dialog was dismissed.',
		)
		await this.settle(tab)
		this.checkLanding(tab)
		while (this.blanking.size > 0) await Promise.all([...this.blanking])
		await this.finishDocumentResponseChange(tab, checkpoint)
		await this.checkHuman(tab)
		if (action.snapshot) return this.result({ snapshot: await this.takeSnapshot(tab) })
		return this.result({ page: await this.pageInfo(tab) })
	}

	/**
	 * Do the action. Everything that can refuse — refs, credential fields,
	 * actionability — is checked before anything happens; a failure after
	 * the first change is `browser_outcome_unknown`.
	 */
	private async perform(
		tab: Tab,
		action: BrowserActAction,
		beforeDispatch: () => void,
	): Promise<void> {
		const dispatch = (run: (begun: () => void) => Promise<unknown>) => {
			beforeDispatch()
			if (this.pendingDialog?.tab === tab) {
				throw new BrowserNoEffectError(action.action, 'a dialog opened before the action')
			}
			return this.unknownOnFailure(tab, action.action, run)
		}
		switch (action.action) {
			case 'click': {
				const target = await this.reach(tab, action)
				await this.guardField(target.locator)
				await this.guardCredentialForm(target.locator, 'click')
				const at = target.position ? { position: target.position } : {}
				await this.noEffectOnFailure('click', () => target.locator.click({ trial: true, ...at }))
				await dispatch(() =>
					action.doubleClick ? target.locator.dblclick(at) : target.locator.click(at),
				)
				return
			}
			case 'hover': {
				const target = await this.reach(tab, action)
				await this.guardField(target.locator)
				const at = target.position ? { position: target.position } : {}
				await this.noEffectOnFailure('hover', () => target.locator.hover({ trial: true, ...at }))
				await dispatch(() => target.locator.hover(at))
				return
			}
			case 'type': {
				const locator = await this.resolveRef(tab, action.ref)
				await this.guardField(locator)
				if (action.submit) await this.guardCredentialForm(locator, 'type-submit')
				await this.noEffectOnFailure('type', () => locator.click({ trial: true }))
				await dispatch(async (begun) => {
					if (action.keys) {
						await locator.focus()
						// Clearing and typing change the field; from here a failure is not harmless.
						begun()
						if (action.append) await locator.press('Control+End')
						else await locator.fill('')
						await locator.pressSequentially(action.text, { delay: KEY_DELAY_MS })
					} else if (action.append) {
						const held = await locator
							.inputValue()
							.catch(() => locator.evaluate((el) => el.textContent ?? ''))
						await locator.fill(held + action.text)
					} else {
						await locator.fill(action.text)
					}
					if (action.submit) await locator.press('Enter')
				})
				return
			}
			case 'fill_form': {
				const plan: {
					locator: Locator
					facts: ElementFieldFacts
					value: string
				}[] = []
				for (const field of action.fields) {
					const locator = await this.resolveRef(tab, field.ref)
					const facts = await this.guardField(locator)
					if (facts.kind === 'file') {
						throw new Error(`${field.ref} is a file input; use browser_act upload for it.`)
					}
					plan.push({ locator, facts, value: field.value })
				}
				await dispatch(async () => {
					for (const step of plan) {
						if (step.facts.kind === 'checkbox' || step.facts.kind === 'radio') {
							await step.locator.setChecked(step.value === 'true')
						} else if (step.facts.kind === 'select') {
							await step.locator
								.selectOption([{ label: step.value }])
								.catch(() => step.locator.selectOption(step.value))
						} else {
							await step.locator.fill(step.value)
						}
					}
				})
				return
			}
			case 'select': {
				const locator = await this.resolveRef(tab, action.ref)
				await dispatch(() => locator.selectOption([...action.values]))
				return
			}
			case 'press': {
				if (action.ref !== undefined) {
					const locator = await this.resolveRef(tab, action.ref)
					await this.guardField(locator)
					await this.guardCredentialForm(locator, 'press', action.key)
					await dispatch(() => locator.press(action.key))
					return
				}
				const key = namedKey(action.key)
				if (!key) {
					throw new Error(
						`Without a ref, press takes only ${NAMED_KEYS.join(', ')}. Any other key goes to a specific control: give its ref.`,
					)
				}
				await this.guardFocus(tab, key)
				await dispatch(() => tab.page.keyboard.press(key))
				return
			}
			case 'upload': {
				const locator = await this.resolveRef(tab, action.ref)
				await this.guardField(locator)
				const facts = await locator.evaluate(fieldFacts)
				if (facts.kind === 'file') {
					await dispatch(() => locator.setInputFiles(action.path))
					return
				}
				await this.guardCredentialForm(locator, 'click')
				await locator.click({ trial: true })
				await dispatch(async () => {
					const [chooser] = await Promise.all([
						tab.page.waitForEvent('filechooser'),
						locator.click(),
					])
					await chooser.setFiles(action.path)
				})
				return
			}
			case 'dialog':
				return
		}
	}

	/**
	 * The element a click or hover means, and where on it to aim. A ref names
	 * it directly; a role with a name, or visible text, is looked up and
	 * refused unless exactly one element matches. A container (a section, a
	 * list item holding a menu title) is not clicked in its middle, which is
	 * often empty: the aim goes to its first control or to its own text.
	 */
	private async reach(
		tab: Tab,
		target: BrowserTarget,
	): Promise<{ locator: Locator; position?: { x: number; y: number } }> {
		const found =
			target.ref !== undefined
				? await this.resolveRef(tab, target.ref)
				: await this.findTarget(tab, target)
		let aim: Aim = { kind: 'centre' }
		try {
			aim = await found.evaluate(aimInside)
		} catch {
			// Aim at the middle, as before.
		}
		if (aim.kind === 'descendant') return { locator: found.locator(`xpath=${aim.path}`) }
		if (aim.kind === 'text') return { locator: found, position: { x: aim.x, y: aim.y } }
		return { locator: found }
	}

	/** Find the one element a role/name or text target means, or refuse with the candidates. */
	private async findTarget(tab: Tab, target: BrowserTarget): Promise<Locator> {
		const page = tab.page
		const role = target.role
		const wanted =
			role !== undefined ? `${role} "${target.name ?? ''}"` : `text "${target.text ?? ''}"`
		const build = (exact: boolean): Locator =>
			role !== undefined
				? page.getByRole(role as Parameters<Page['getByRole']>[0], {
						name: target.name ?? '',
						exact,
					})
				: page.getByText(target.text ?? '', { exact }).filter({ visible: true })
		let locator = build(false)
		let count = await locator.count()
		if (count > 1) {
			// A short name also fits longer ones ("Save" in "Save draft"): the exact matches decide.
			const exact = build(true)
			const exactCount = await exact.count()
			if (exactCount > 0) {
				locator = exact
				count = exactCount
			}
		}
		if (count === 1) return locator
		const pool =
			count > 0 ? locator : role !== undefined ? page.getByRole(role as never) : undefined
		const candidates = []
		if (pool) {
			const total = Math.min(await pool.count(), CANDIDATES_MAX)
			for (let i = 0; i < total; i++) {
				candidates.push(await pool.nth(i).evaluate(describeCandidate))
			}
		}
		throw new BrowserTargetUnclearError(wanted, count, candidates)
	}

	/**
	 * Refuse a key sent to the page when the focus is on a credential, or
	 * when it cannot be told. Every frame is asked, because the key goes to
	 * whichever one holds the focus and a stale focus in another frame is
	 * still a reason to be careful.
	 */
	private async guardFocus(tab: Tab, key: NamedKey): Promise<void> {
		for (const frame of tab.page.frames()) {
			const handle = await frame.evaluateHandle(deepFocus).catch(() => undefined)
			const element = handle?.asElement() ?? null
			if (!element) continue
			if (keyCanCommit(key) && (await element.evaluate(focusIsOpaque))) {
				throw new Error(
					`The focus is on a component whose inside cannot be read, so ${key} could reach a password or code field. Use browser_act with the ref of a specific control.`,
				)
			}
			await this.guardField(element)
			await this.guardCredentialForm(element, 'press', key)
		}
	}

	/** A check Playwright runs without acting (`trial`) failed: nothing on the page changed. */
	private async noEffectOnFailure(
		action: BrowserActAction['action'],
		run: () => Promise<unknown>,
	): Promise<void> {
		try {
			await run()
		} catch (error) {
			throw new BrowserNoEffectError(action, noEffectReason(error))
		}
	}

	/**
	 * Run the change. A failure once it has started is `outcome unknown`. A
	 * dialog the action opens ends the wait: the page is paused until the
	 * dialog is answered, and so is anything Playwright was still waiting for.
	 */
	private async unknownOnFailure(
		tab: Tab,
		action: BrowserActAction['action'],
		run: (begun: () => void) => Promise<unknown>,
	): Promise<void> {
		let touched = false
		try {
			await this.untilDialog(tab, () =>
				run(() => {
					touched = true
				}),
			)
		} catch (error) {
			if (this.pendingDialog?.tab === tab) return
			// A timeout whose log never reached the input step left the page alone.
			throw !touched && failedBeforeActing(error)
				? new BrowserNoEffectError(action, noEffectReason(error))
				: new BrowserOutcomeUnknownError(action, error)
		}
	}

	private async untilDialog<T>(tab: Tab, run: () => Promise<T>): Promise<T | undefined> {
		const opened = new Promise<undefined>((resolve) => {
			tab.onDialogOpened = () => resolve(undefined)
		})
		try {
			return await Promise.race([opened, run()])
		} finally {
			tab.onDialogOpened = undefined
		}
	}

	// -------------------------------------------------------------------------
	// Labels
	// -------------------------------------------------------------------------

	describeRef(ref: string): BrowserRefDescription | undefined {
		const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined
		return tab ? this.currentRefs(tab)?.get(ref) : undefined
	}

	session(): BrowserSessionInfo {
		const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined
		const origin = tab && !tab.page.isClosed() ? originOf(tab.page.url()) : 'null'
		return { profile: this.profile, ...(origin !== 'null' ? { origin } : {}) }
	}
}
