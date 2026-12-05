/**
 * The interactive session's browser: one `BrowserHost` the tools are built
 * over, whose profile the operator can switch without rebuilding them.
 *
 * `createBrowserTools(host)` reads `host` on every call, so the host handed
 * to it here is a delegate over the real `PlaywrightBrowserHost`. Switching
 * profile (`/browser profile <name>`) disposes the current host (which
 * closes its browser, unless `keepOpen`) and builds the next one; neither
 * launches anything until the model's first browser call.
 *
 * Constructing a `PlaywrightBrowserHost` detects the engine (file probes and
 * `wslinfo`, a few milliseconds) and starts nothing, which is why the
 * session can build one at boot.
 */

import type {
	BrowserContextProvider,
	BrowserEngineSetting,
	BrowserHeadlessSetting,
	BrowserRunMode,
	PaneChannel,
	PlaywrightBrowserHost,
	PlaywrightBrowserHostOptions,
} from '@namzu/browser'
import type {
	BrowserActAction,
	BrowserCallOptions,
	BrowserCapabilities,
	BrowserHost,
	BrowserObserveAction,
	BrowserRefDescription,
	BrowserResult,
	BrowserSessionInfo,
	ComputerUseToolOptions,
} from '@namzu/sdk'

import { closeBrowserLocalPages } from '@namzu/sdk'

import { cliLogger } from '../logging.js'
import type { BrowserSitesConfig } from '../permissions/browser-sites.js'

/** `@namzu/browser` profile names, restated so this file needs no runtime import to check one. */
export const BROWSER_PROFILE_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function isBrowserProfileName(name: string): boolean {
	return name.length <= 64 && BROWSER_PROFILE_NAME_PATTERN.test(name)
}

/** What the TUI asks the session for. */
export interface BrowserSessionOptions {
	/** Default `default`. */
	readonly profile?: string
	readonly engine?: BrowserEngineSetting
	readonly headless?: BrowserHeadlessSetting
	/** Canonical site rules, `*` included; the host checks landings against them. */
	readonly sites?: BrowserSitesConfig
	readonly keepOpen?: boolean
	/** What makes a page a sign-in page; `address` when absent. */
	readonly signInDetection?: 'address' | 'page'
	/** A person is in the conversation: a sign-in page is put to them as a question, not a command. */
	readonly askPersonToSignIn?: boolean | (() => boolean)
	/** `NAMZU_HOME`. */
	readonly home?: string
	/** `unattended` for a scheduled run: nobody at the window. Default `interactive`. */
	readonly mode?: BrowserRunMode
	/**
	 * The desktop application's Browser pane, tried before the browser of this host's own: a
	 * channel to the app's tabs, made fresh for each host built (a profile switch builds
	 * another). Returns nothing when the pane is not available, and the host then opens its own
	 * browser as it always did. Where the pane cannot be driven when the browser starts, the
	 * host falls back with a one-line note.
	 */
	readonly pane?: () => PaneChannel | undefined
	/** A host-provided check that the browser tools can address a specific external window. */
	readonly browserAttachedToWindow?: ComputerUseToolOptions['browserAttachedToWindow']
}

/** What `/browser` shows, and what the handoff notice needs. */
export interface BrowserStatus {
	readonly profile: string
	/** `windows-cdp`, `local-chrome`, `local-chromium`, … */
	readonly engine: string
	/** `chrome`, `msedge` or `chromium`. */
	readonly browser: string
	readonly headless: boolean
	readonly running: boolean
	readonly unavailableReason?: string
	readonly warnings: readonly string[]
	readonly sites: BrowserSitesConfig
	readonly keepOpen: boolean
	/**
	 * Where the browser runs: `pane` is a tab of the desktop application's Browser pane, `own` a
	 * browser this process opened, `unknown` before the first call that needs one.
	 */
	readonly where?: 'pane' | 'own' | 'unknown'
	/** The host will try the Browser pane when it starts. */
	readonly prefersPane?: boolean
}

export interface BrowserControl {
	/** The host the tools are built over. */
	readonly host: BrowserHost
	status(): BrowserStatus
	/**
	 * Whether the page open in the window still asks for a person, read
	 * without acting (no navigation, typing, cookies or storage). `unknown`
	 * when no window is open or it cannot be read.
	 */
	peekSignIn(): Promise<'still-required' | 'cleared' | 'unknown'>
	/** Run under another profile from the next browser call on. Closes the current browser. */
	switchProfile(name: string): Promise<BrowserStatus>
	/**
	 * Close the browser and release the profile, keeping everything else; the
	 * next call starts it again. For a sign-in in another process
	 * (`namzu browser login`) while this session waits.
	 */
	release(): Promise<void>
	/**
	 * Run under `profile` and `sites` from the next browser call on, until
	 * the returned function puts the session's own profile and sites back.
	 * For a parked scheduled run continued in this session: its turn drives
	 * the job's profile, and the host holds it to the job's sites. Closes the
	 * current browser, both ways.
	 */
	runAs(options: {
		readonly profile: string
		readonly sites: BrowserSitesConfig
	}): Promise<() => Promise<void>>
	dispose(): Promise<void>
}

type HostConstructor = new (options: PlaywrightBrowserHostOptions) => PlaywrightBrowserHost

export function createBrowserControl(
	Host: HostConstructor,
	options: BrowserSessionOptions,
	/** Turns a pane channel into a provider; absent where `@namzu/browser` offers none. */
	paneProvider?: (channel: PaneChannel) => BrowserContextProvider,
): BrowserControl {
	const ownSites = options.sites ?? { '*': 'ask' }
	let sites = ownSites
	const build = (profile: string) => {
		// The pane holds the conversation's own profile only: another profile (a delegated run's,
		// or one switched to) keeps its own browser, so its cookies stay apart.
		const channel =
			paneProvider && profile === (options.profile ?? 'default') ? options.pane?.() : undefined
		const pane = channel && paneProvider ? paneProvider(channel) : undefined
		return new Host({
			...(pane
				? {
						preferredProvider: pane,
						onPaneFallback: ({ stage, category }) =>
							cliLogger().warn('Browser pane fallback', {
								'namzu.browser.stage': stage,
								'namzu.browser.category': category,
							}),
					}
				: {}),
			profile,
			mode: options.mode ?? 'interactive',
			sites,
			...(options.engine ? { engine: options.engine } : {}),
			...(options.headless ? { headless: options.headless } : {}),
			...(options.keepOpen ? { keepOpen: true } : {}),
			...(options.signInDetection ? { signInDetection: options.signInDetection } : {}),
			...(options.askPersonToSignIn ? { askPersonToSignIn: options.askPersonToSignIn } : {}),
			...(options.home ? { home: options.home } : {}),
		})
	}
	let current = build(options.profile ?? 'default')
	let disposed = false

	const host: BrowserHost = {
		id: 'namzu-browser',
		get capabilities(): BrowserCapabilities {
			return current.capabilities
		},
		observe(
			action: BrowserObserveAction,
			callOptions?: BrowserCallOptions,
		): Promise<BrowserResult> {
			return current.observe(action, callOptions)
		},
		act(action: BrowserActAction, callOptions?: BrowserCallOptions): Promise<BrowserResult> {
			return current.act(action, callOptions)
		},
		describeRef(ref: string): BrowserRefDescription | undefined {
			return current.describeRef(ref)
		},
		session(): BrowserSessionInfo {
			return current.session()
		},
		async initialize() {
			// Nothing: the browser starts on the first call that needs it.
		},
		async dispose() {
			await control.dispose()
		},
	}

	const control: BrowserControl = {
		host,
		status(): BrowserStatus {
			const plan = current.plan
			return {
				profile: current.profile,
				engine: current.capabilities.engine,
				browser: plan.browser,
				headless: current.capabilities.headless,
				running: current.running,
				...(current.capabilities.unavailableReason !== undefined
					? { unavailableReason: current.capabilities.unavailableReason }
					: {}),
				warnings: current.warnings,
				sites,
				keepOpen: options.keepOpen === true,
				where: current.where,
				prefersPane: current.prefersPane,
			}
		},
		async peekSignIn() {
			if (disposed) return 'unknown'
			return current.peekHumanRequired()
		},
		async switchProfile(name: string): Promise<BrowserStatus> {
			if (!isBrowserProfileName(name)) {
				throw new Error(
					`"${name}" is not a profile name: use lowercase letters, digits and single hyphens, at most 64 characters.`,
				)
			}
			if (disposed) throw new Error('The browser of this session is closed.')
			const previous = current
			current = build(name)
			await closeBrowserLocalPages(host)
			await previous.dispose()
			return control.status()
		},
		async release() {
			if (disposed) return
			const previous = current
			current = build(previous.profile)
			await closeBrowserLocalPages(host)
			await previous.dispose()
		},
		async runAs(run) {
			if (!isBrowserProfileName(run.profile)) {
				throw new Error(`"${run.profile}" is not a profile name.`)
			}
			if (disposed) throw new Error('The browser of this session is closed.')
			const previous = current
			const ownProfile = previous.profile
			sites = run.sites
			current = build(run.profile)
			await previous.dispose()
			let restored = false
			return async () => {
				if (restored || disposed) return
				restored = true
				const used = current
				sites = ownSites
				current = build(ownProfile)
				await used.dispose()
			}
		},
		async dispose() {
			if (disposed) return
			disposed = true
			// The local-page server of this session's tools goes with the browser.
			await closeBrowserLocalPages(host)
			await current.dispose()
		},
	}
	return control
}

/** The status as `/browser` prints it. */
export function describeBrowserStatus(status: BrowserStatus): string {
	const sites = Object.entries(status.sites)
		.map(([site, level]) => `${site} ${level}`)
		.join(' · ')
	const engine =
		status.where === 'pane'
			? 'Browser: a tab of the Browser pane · running'
			: `Browser: ${status.engine} (${status.browser}) · ${status.headless ? 'no window' : 'visible window'} · ${status.running ? 'running' : 'not started'}`
	const rows = [
		engine,
		`Profile: ${status.profile}${status.keepOpen ? ' · stays open after the session' : ''}`,
		`Sites: ${sites}`,
		...(status.unavailableReason ? [`Unavailable: ${status.unavailableReason}`] : []),
		...status.warnings.map((warning) => `Note: ${warning}`),
		'Sign in once with `namzu browser login <profile> <url>`; switch with /browser profile <name>.',
	]
	return rows.join('\n')
}
