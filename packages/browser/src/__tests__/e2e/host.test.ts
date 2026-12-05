import { Buffer } from 'node:buffer'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	type BrowserResult,
	type ToolContext,
	type ToolDefinition,
	ToolManager,
	browserHostErrorOf,
	createBrowserTools,
	toolset,
} from '@namzu/sdk'
import { type Page, chromium } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { LocalBrowserPlan } from '../../detect.js'
import { ProfileBusyError } from '../../errors.js'
import { PlaywrightBrowserHost, type PlaywrightBrowserHostOptions } from '../../host.js'
import { countCredentialFields } from '../../page-scripts.js'
import { locateRef } from '../../snapshot.js'
import { FIXTURE_EXPECTATIONS } from '../fixture-signals.js'
import { type FixtureServer, startFixtureServer } from './fixture-server.js'
import { chromiumPaneProvider } from './pane-chromium-channel.js'

/**
 * Against a real Chromium and a local fixture server. Opt in with
 * NAMZU_BROWSER_E2E=1; the browser build playwright-core expects must be in
 * the Playwright cache (nothing is downloaded). NAMZU_BROWSER_E2E_HEADED=1
 * with a display runs the headed smoke test too.
 */
const E2E = process.env.NAMZU_BROWSER_E2E === '1'
const HEADED = E2E && process.env.NAMZU_BROWSER_E2E_HEADED === '1'
/**
 * NAMZU_BROWSER_E2E_PANE=1 runs this whole suite with the browser coming
 * from a pane channel over a real Chromium (see pane-chromium-channel.ts)
 * instead of a launched profile. The behaviour contract is the same.
 */
const PANE = E2E && process.env.NAMZU_BROWSER_E2E_PANE === '1'

function newHost(options: PlaywrightBrowserHostOptions): PlaywrightBrowserHost {
	return new PlaywrightBrowserHost(
		PANE ? { ...options, provider: chromiumPaneProvider() } : options,
	)
}

const plan = (headless: boolean): LocalBrowserPlan => ({
	engine: 'local',
	platform: 'linux',
	browser: 'chromium',
	headless,
	display: !headless,
	warnings: [],
})

function context(workingDirectory: string): ToolContext {
	return {
		sessionId: '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b' as never,
		turnId: '4adf3fdd-2823-4640-be0a-5d21fe28b6d2' as never,
		workingDirectory,
		abortSignal: new AbortController().signal,
		env: {},
		log: () => {},
	}
}

async function refusal(run: Promise<unknown>) {
	try {
		await run
	} catch (error) {
		return error as Record<string, unknown>
	}
	throw new Error('expected the call to be refused')
}

function expectOrdinaryRefusal(error: Record<string, unknown>, detail: string): void {
	expect(error.message).toContain(detail)
	expect(error.code).toBeUndefined()
	expect(error.handoff).toBeUndefined()
}

/** Decode the actual PNG pixels in Chromium; no image assertion depends on timing. */
async function pngPixels(
	page: Page,
	result: BrowserResult,
	points: readonly (readonly [number, number])[],
): Promise<number[][]> {
	const bytes = result.screenshot?.data
	if (!bytes) throw new Error('no screenshot bytes')
	const dataUrl = `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
	return page.evaluate(
		async ({ dataUrl, points }) => {
			const image = new Image()
			image.src = dataUrl
			await image.decode()
			const canvas = document.createElement('canvas')
			canvas.width = image.naturalWidth
			canvas.height = image.naturalHeight
			const context = canvas.getContext('2d')
			if (!context) throw new Error('no canvas context')
			context.drawImage(image, 0, 0)
			return points.map(([x, y]) => Array.from(context.getImageData(x, y, 1, 1).data))
		},
		{ dataUrl, points },
	)
}

/** The ref of the first snapshot line matching `pattern`. */
function refOf(text: string, pattern: RegExp): string {
	const line = text.split('\n').find((l) => pattern.test(l))
	const ref = line ? /\[ref=([^\]]+)\]/.exec(line)?.[1] : undefined
	if (!ref) throw new Error(`no ref for ${pattern} in:\n${text}`)
	return ref
}

describe.skipIf(!E2E)('PlaywrightBrowserHost against a local site', { timeout: 30_000 }, () => {
	let server: FixtureServer
	let home: string
	let work: string
	let host: PlaywrightBrowserHost

	const snap = async () => {
		const result = await host.observe({ action: 'snapshot' })
		if (!result.snapshot) throw new Error('no snapshot')
		return result.snapshot
	}
	const origin = () => server.allowed

	beforeAll(async () => {
		server = await startFixtureServer()
		home = mkdtempSync(join(tmpdir(), 'namzu-browser-e2e-'))
		work = mkdtempSync(join(tmpdir(), 'namzu-browser-e2e-work-'))
		host = newHost({
			home,
			plan: plan(true),
			profile: 'e2e',
			sessionId: 'e2e',
			sites: { [server.allowed]: 'act', '*': 'ask' },
			signInDetection: 'address',
		})
	})

	afterAll(async () => {
		await host?.dispose()
		await server?.close()
		rmSync(home, { recursive: true, force: true })
		rmSync(work, { recursive: true, force: true })
	})

	it('does not launch until the first call, then holds a lease on the profile', async () => {
		expect(host.running).toBe(false)
		expect(host.capabilities.engine).toBe(PANE ? 'pane' : 'local-chromium')
		await host.observe({ action: 'navigate', url: `${origin()}/index.html` })
		expect(host.running).toBe(true)
		// A pane holds no profile, so there is no lease to take.
		if (!PANE) {
			expect(readdirSync(join(home, 'browser', 'leases', 'e2e'))).toEqual([
				`${process.pid}-e2e.json`,
			])
		}
	})

	it('contract: ai-mode snapshot refs resolve through aria-ref (fails if an upgrade changes either)', async () => {
		const snapshot = await snap()
		expect(snapshot.page).toMatchObject({
			origin: origin(),
			title: 'Fixture index',
			tab: 't1',
		})
		expect(snapshot.text).toMatch(/- link "Order form" \[ref=e\d+\]/)
		const ref = refOf(snapshot.text, /link "Order form"/)
		expect(host.describeRef(ref)).toEqual({
			role: 'link',
			name: 'Order form',
		})
		// The resolution half, directly: a fresh page, Playwright's own call.
		const browser = await chromium.launch({ headless: true })
		try {
			const page = await browser.newPage()
			await page.setContent('<main><button>One</button><a href="#x">Two</a></main>')
			const text = await page.ariaSnapshot({ mode: 'ai' })
			const buttonRef = refOf(text, /button "One"/)
			expect(await locateRef(page, buttonRef).textContent()).toBe('One')
			expect(await locateRef(page, 'e999').count()).toBe(0)
		} finally {
			await browser.close()
		}
	})

	it('clicks a link by ref and lands on the new page', async () => {
		const ref = refOf((await snap()).text, /link "Order form"/)
		const result = await host.act({
			action: 'click',
			ref,
			origin: origin(),
			snapshot: true,
		})
		expect(result.snapshot?.page.url).toBe(`${origin()}/form.html`)
		expect(result.snapshot?.text).toMatch(/button "Place order"/)
	})

	it('fills a form and submits it', async () => {
		const text = (await snap()).text
		const result = await host.act({
			action: 'fill_form',
			origin: origin(),
			fields: [
				{ ref: refOf(text, /textbox "Full name"/), value: 'Ada Lovelace' },
				{ ref: refOf(text, /spinbutton "Quantity"/), value: '3' },
				{ ref: refOf(text, /combobox "Colour"/), value: 'Green' },
				{ ref: refOf(text, /checkbox "Gift wrap"/), value: 'true' },
				{ ref: refOf(text, /textbox "Notes"/), value: 'leave at door' },
			],
		})
		expect(result.page?.url).toBe(`${origin()}/form.html`)
		const submitted = await host.act({
			action: 'click',
			ref: refOf(text, /button "Place order"/),
			origin: origin(),
			snapshot: true,
		})
		expect(submitted.snapshot?.page.title).toBe('Order received')
		for (const line of [
			'name=Ada Lovelace',
			'qty=3',
			'colour=g',
			'gift=yes',
			'notes=leave at door',
		]) {
			expect(submitted.snapshot?.text).toContain(line)
		}
	})

	it('goes back and forward', async () => {
		const back = await host.observe({ action: 'back' })
		expect(back.page?.url).toBe(`${origin()}/form.html`)
		const forward = await host.observe({ action: 'forward' })
		expect(forward.page?.url).toMatch(/\/form-result\?/)
	})

	it('refuses a stale ref and an origin that is not the live page', async () => {
		await host.observe({ action: 'navigate', url: `${origin()}/form.html` })
		const nameRef = refOf((await snap()).text, /textbox "Full name"/)
		await host.observe({ action: 'navigate', url: `${origin()}/index.html` })
		await snap()
		const stale = await refusal(
			host.act({ action: 'type', ref: nameRef, text: 'x', origin: origin() }),
		)
		expect(stale.code).toBe('browser_stale_ref')
		const unknown = await refusal(host.act({ action: 'click', ref: 'e999', origin: origin() }))
		expect(unknown.code).toBe('browser_stale_ref')
		const moved = await refusal(host.act({ action: 'click', ref: nameRef, origin: server.other }))
		expect(moved).toMatchObject({
			code: 'browser_origin_mismatch',
			actual: origin(),
		})
		expect(browserHostErrorOf(moved)).toBeDefined()
	})

	it('reads the same credential signals off the fixtures as the unit table', async () => {
		const browser = await chromium.launch({ headless: true })
		try {
			const page = await browser.newPage()
			for (const [name, expected] of Object.entries(FIXTURE_EXPECTATIONS)) {
				if (!expected.e2e) continue
				await page.goto(`${origin()}/${name}`)
				expect(await page.title(), name).toBe(expected.title)
				expect(await page.evaluate(countCredentialFields), name).toEqual({
					passwordFields: expected.passwordFields,
					oneTimeCodeFields: expected.oneTimeCodeFields,
				})
			}
		} finally {
			await browser.close()
		}
	})

	it('reads a public component gallery and allows unrelated actions without a credential handoff', async () => {
		const visited = await host.observe({
			action: 'navigate',
			url: `${origin()}/component-gallery.html`,
		})
		expect(visited.page?.url).toBe(`${origin()}/component-gallery.html`)

		const text = (await snap()).text
		expect(text).toContain('Reusable form input examples for product teams.')
		expect(text).toMatch(/textbox "Password example" \[ref=[^\]]+\]/)
		expect(text).toMatch(/textbox "Digit 1" \[ref=[^\]]+\]/)
		expect(text).toContain('[value hidden: password or one-time code]')
		expect(text).not.toContain('demo-password-secret')
		expect(text).not.toContain('619204')
		expect(text).not.toContain('845723')

		const passwordRef = refOf(text, /textbox "Password example"/)
		const codeRef = refOf(text, /textbox "Digit 1"/)
		const exploreRef = refOf(text, /button "Explore components"/)
		const clicked = await host.act({
			action: 'click',
			ref: exploreRef,
			origin: origin(),
		})
		expect(clicked.page?.url).toBe(`${origin()}/component-gallery.html`)
		const [browserTool, actTool] = createBrowserTools(host)
		const registry = new ToolManager({
			toolsets: [toolset('test', [browserTool as ToolDefinition, actTool as ToolDefinition])],
			messages: () => [],
		})
		const toolResult = await registry.execute(
			'browser_act',
			{ action: 'click', ref: exploreRef, origin: origin() },
			context(work),
		)
		expect(toolResult.success).toBe(true)
		expect(toolResult.error).toBeUndefined()
		expect(toolResult.handoff).toBeUndefined()
		const blockedTool = await registry.execute(
			'browser_act',
			{ action: 'click', ref: passwordRef, origin: origin() },
			context(work),
		)
		expect(blockedTool.success).toBe(false)
		expect(blockedTool.error).toContain('This action targets a password or one-time-code control')
		expect(blockedTool.handoff).toBeUndefined()
		expect(blockedTool.data).toBeUndefined()
		const typed = await refusal(
			host.act({
				action: 'type',
				ref: passwordRef,
				text: 'changed-password',
				origin: origin(),
			}),
		)
		expectOrdinaryRefusal(typed, 'This action targets a password or one-time-code control')
		const pressed = await refusal(
			host.act({ action: 'press', ref: codeRef, key: 'X', origin: origin() }),
		)
		expectOrdinaryRefusal(pressed, 'This action targets a password or one-time-code control')
		const hovered = await refusal(host.act({ action: 'hover', ref: passwordRef, origin: origin() }))
		expectOrdinaryRefusal(hovered, 'This action targets a password or one-time-code control')
		const fill = await refusal(
			host.act({
				action: 'fill_form',
				origin: origin(),
				fields: [
					{
						ref: refOf(text, /textbox "Search components"/),
						value: 'changed-before-refusal',
					},
					{ ref: codeRef, value: 'changed-code' },
				],
			}),
		)
		expectOrdinaryRefusal(fill, 'This action targets a password or one-time-code control')
		const after = (await snap()).text
		expect(after).not.toContain('changed-before-refusal')
		expect(after).not.toContain('changed-password')
		expect(after).not.toContain('changed-code')
	})

	it('masks password and one-time-code pixels in page and ref screenshots, including a child frame', async () => {
		await host.observe({
			action: 'navigate',
			url: `${origin()}/component-gallery.html`,
		})
		const text = (await snap()).text
		const passwordRef = refOf(text, /textbox "Password example"/)
		const codeRef = refOf(text, /textbox "Digit 1"/)
		const pageImage = await host.observe({ action: 'screenshot' })
		expect(pageImage.screenshot?.mimeType).toBe('image/png')
		expect(pageImage.screenshot?.width).toBeGreaterThan(272)
		expect(pageImage.screenshot?.height).toBeGreaterThan(584)
		const passwordImage = await host.observe({
			action: 'screenshot',
			ref: passwordRef,
		})
		const codeImage = await host.observe({
			action: 'screenshot',
			ref: codeRef,
		})

		const decoder = await chromium.launch({ headless: true })
		try {
			const page = await decoder.newPage()
			const mask = [102, 102, 102, 255]
			// The fixture fixes input positions. The third sample is in a child frame.
			expect(
				await pngPixels(page, pageImage, [
					[136, 416],
					[136, 476],
					[136, 536],
				]),
			).toEqual([mask, mask, mask])
			for (const image of [passwordImage, codeImage]) {
				const shot = image.screenshot
				if (!shot) throw new Error('no ref screenshot')
				const center: readonly [number, number] = [
					Math.floor(shot.width / 2),
					Math.floor(shot.height / 2),
				]
				expect(await pngPixels(page, image, [center])).toEqual([mask])
			}
		} finally {
			await decoder.close()
		}
	})

	it('keeps an iframe-only credential example readable without blocking unrelated controls', async () => {
		const visited = await host.observe({
			action: 'navigate',
			url: `${origin()}/iframe-credentials.html`,
		})
		expect(visited.page?.url).toBe(`${origin()}/iframe-credentials.html`)
		const text = (await snap()).text
		expect(text).toContain('The only credential field is inside the preview frame.')
		expect(text).toContain('Embedded code')
		expect(text).not.toContain('845723')
		const buttonRef = refOf(text, /button "View details"/)
		const clicked = await host.act({
			action: 'click',
			ref: buttonRef,
			origin: origin(),
		})
		expect(clicked.page?.url).toBe(`${origin()}/iframe-credentials.html`)

		const [browserTool, actTool] = createBrowserTools(host)
		const registry = new ToolManager({
			toolsets: [toolset('test', [browserTool as ToolDefinition, actTool as ToolDefinition])],
			messages: () => [],
		})
		const toolResult = await registry.execute(
			'browser_act',
			{ action: 'click', ref: buttonRef, origin: origin() },
			context(work),
		)
		expect(toolResult.success).toBe(true)
		expect(toolResult.error).toBeUndefined()
		expect(toolResult.handoff).toBeUndefined()
		const page = (await (host as unknown as { activeTab(): Promise<{ page: Page }> }).activeTab())
			.page
		const code = page.frameLocator('iframe').locator('input')
		await code.focus()
		const before = await code.inputValue()
		// A key outside the short named set needs a ref; a named one is refused
		// because the focus is on the credential field inside the frame.
		const untargeted = await refusal(host.act({ action: 'press', key: 'X', origin: origin() }))
		expectOrdinaryRefusal(untargeted, 'Without a ref, press takes only')
		const named = await refusal(host.act({ action: 'press', key: 'Space', origin: origin() }))
		expectOrdinaryRefusal(named, 'password or one-time-code control')
		expect(await code.inputValue()).toBe(before)
	})

	it('does not submit stored credentials from a neutral-route form', async () => {
		const visited = await host.observe({
			action: 'navigate',
			url: `${origin()}/credential-form.html`,
		})
		expect(visited.page?.url).toBe(`${origin()}/credential-form.html`)
		const text = (await snap()).text
		const emailRef = refOf(text, /textbox "Email"/)
		const submitRef = refOf(text, /button "Save profile"/)
		const submitRequests = () =>
			server.requests.filter((request) => request.includes('/credential-submit')).length
		const before = submitRequests()

		const clicked = await refusal(host.act({ action: 'click', ref: submitRef, origin: origin() }))
		expectOrdinaryRefusal(
			clicked,
			'This action could submit a form containing a password or one-time-code control',
		)
		expect(submitRequests()).toBe(before)
		const pressed = await refusal(
			host.act({
				action: 'press',
				ref: emailRef,
				key: 'Enter',
				origin: origin(),
			}),
		)
		expectOrdinaryRefusal(
			pressed,
			'This action could submit a form containing a password or one-time-code control',
		)
		const space = await refusal(
			host.act({
				action: 'press',
				ref: submitRef,
				key: 'Space',
				origin: origin(),
			}),
		)
		expectOrdinaryRefusal(
			space,
			'This action could submit a form containing a password or one-time-code control',
		)
		expect(submitRequests()).toBe(before)
		const typed = await refusal(
			host.act({
				action: 'type',
				ref: emailRef,
				text: 'changed@example.com',
				submit: true,
				origin: origin(),
			}),
		)
		expectOrdinaryRefusal(
			typed,
			'This action could submit a form containing a password or one-time-code control',
		)
		expect(submitRequests()).toBe(before)
		const after = await snap()
		expect(after.page.url).toBe(`${origin()}/credential-form.html`)
		expect(after.text).toContain('ada@example.com')
		expect(after.text).not.toContain('changed@example.com')
		expect(after.text).not.toContain('stored-password-secret')
	})

	it('recognizes a password input associated with a form by form=id even when outside it', async () => {
		await host.observe({
			action: 'navigate',
			url: `${origin()}/credential-associated-form.html`,
		})
		const text = (await snap()).text
		const submitRef = refOf(text, /button "Save associated profile"/)
		const emailRef = refOf(text, /textbox "Email"/)
		const submitRequests = () =>
			server.requests.filter((request) => request.includes('/credential-submit')).length
		const before = submitRequests()

		const clicked = await refusal(host.act({ action: 'click', ref: submitRef, origin: origin() }))
		expectOrdinaryRefusal(
			clicked,
			'This action could submit a form containing a password or one-time-code control',
		)
		const pressed = await refusal(
			host.act({
				action: 'press',
				ref: emailRef,
				key: 'Enter',
				origin: origin(),
			}),
		)
		expectOrdinaryRefusal(
			pressed,
			'This action could submit a form containing a password or one-time-code control',
		)
		expect(submitRequests()).toBe(before)
		expect((await snap()).page.url).toBe(`${origin()}/credential-associated-form.html`)
	})

	it('stops on a sign-in page with the handoff data, and never types into its password box', async () => {
		const stopped = await refusal(
			host.observe({ action: 'navigate', url: `${origin()}/login.html` }),
		)
		expect(stopped).toMatchObject({
			code: 'browser_human_required',
			reason: 'sign-in',
			origin: origin(),
			profile: 'e2e',
			loginCommand: `namzu browser login e2e ${origin()}/login.html`,
		})
		const text = (await snap()).text
		const typed = await refusal(
			host.act({
				action: 'type',
				ref: refOf(text, /textbox "Password"/),
				text: 'hunter2',
				origin: origin(),
			}),
		)
		expectOrdinaryRefusal(typed, 'This action targets a password or one-time-code control')
		const filled = await refusal(
			host.act({
				action: 'fill_form',
				origin: origin(),
				fields: [
					{ ref: refOf(text, /textbox "Email"/), value: 'a@b.c' },
					{ ref: refOf(text, /textbox "Password"/), value: 'hunter2' },
				],
			}),
		)
		expectOrdinaryRefusal(filled, 'This action targets a password or one-time-code control')
		// The refusal came before anything was typed: the email box is still empty.
		expect(text).not.toContain('a@b.c')
		expect((await snap()).text).not.toContain('a@b.c')
	})

	it('never shows a password or one-time code the page already holds', async () => {
		const visited = await host.observe({
			action: 'navigate',
			url: `${origin()}/autofill.html`,
		})
		expect(visited.page?.url).toBe(`${origin()}/autofill.html`)
		const text = (await snap()).text
		expect(text).toContain('ada@example.com')
		expect(text).not.toContain('hunter2secret')
		expect(text).not.toContain('424242')
		expect(text).toContain('[value hidden: password or one-time code]')
	})

	it('reports the handoff through the SDK tool as handoff data', async () => {
		const [browser, act] = createBrowserTools(host)
		const registry = new ToolManager({
			toolsets: [toolset('test', [browser as ToolDefinition, act as ToolDefinition])],
			messages: () => [],
		})
		const result = await registry.execute(
			'browser',
			{ action: 'navigate', url: `${origin()}/otp.html` },
			context(work),
		)
		expect(result.success).toBe(false)
		expect(result.data).toMatchObject({
			code: 'browser_human_required',
			handoff: {
				kind: 'human-required',
				reason: 'two-factor',
				detail: { origin: origin(), profile: 'e2e' },
			},
		})
	})

	it('stops on a bot wall and an HTTP credential prompt', async () => {
		const wall = await refusal(
			host.observe({ action: 'navigate', url: `${origin()}/challenge.html` }),
		)
		expect(wall).toMatchObject({
			code: 'browser_human_required',
			reason: 'bot-block',
		})
		const basic = await refusal(host.observe({ action: 'navigate', url: `${origin()}/basic` }))
		expect(basic).toMatchObject({
			code: 'browser_human_required',
			reason: 'http-auth',
		})
	})

	it.each([1, 2])('opens a clean page after %i HTTP auth failures', async (count) => {
		for (let attempt = 0; attempt < count; attempt += 1) {
			const error = await refusal(host.observe({ action: 'navigate', url: `${origin()}/basic` }))
			expect(error).toMatchObject({ code: 'browser_human_required', reason: 'http-auth' })
		}

		const url = `${origin()}/index.html`
		const result = await host.observe({ action: 'navigate', url })
		expect(result.page?.url).toBe(url)
		expect(result.snapshot?.text).toContain('heading')
		expect(result.message).toBeUndefined()
	})

	it('reports bare 401 and 407 as failed access, without a password handoff', async () => {
		for (const status of [401, 407] as const) {
			// Chromium turns an origin's 407 into a browser error page. Keep
			// that browser separate so its late error-page navigation cannot
			// interrupt the next fixture's navigation.
			const activeHost =
				status === 407
					? newHost({
							home,
							plan: plan(true),
							profile: 'proxy-407',
							sites: { [server.allowed]: 'act' },
						})
					: host
			try {
				const [browser, act] = createBrowserTools(activeHost)
				const registry = new ToolManager({
					toolsets: [toolset('test', [browser as ToolDefinition, act as ToolDefinition])],
					messages: () => [],
				})
				const result = await registry.execute(
					'browser',
					{ action: 'navigate', url: `${origin()}/bare-${status}` },
					context(work),
				)
				expect(result.success).toBe(false)
				expect(result.error).toContain(`HTTP ${status}`)
				expect(result.error).toContain(status === 401 ? 'WWW-Authenticate' : 'proxy')
				expect(result.error).toContain('Tell the user')
				expect(result.handoff).toBeUndefined()
				expect(result.data).toBeUndefined()
			} finally {
				if (activeHost !== host) await activeHost.dispose()
			}
		}
	})

	it('keeps a visible sign-in handoff even when its response is a bare 401', async () => {
		const denied = await refusal(
			host.observe({
				action: 'navigate',
				url: `${origin()}/bare-401-sign-in`,
			}),
		)
		expect(denied).toMatchObject({
			code: 'browser_human_required',
			reason: 'sign-in',
		})
	})

	it('keeps 401 evidence when a history move has no destination', async () => {
		for (const path of ['/basic', '/bare-401']) {
			await host.observe({
				action: 'navigate',
				url: `${origin()}/index.html`,
			})
			const denied = await refusal(host.observe({ action: 'navigate', url: `${origin()}${path}` }))
			const stillDenied = await refusal(host.observe({ action: 'forward' }))
			if (path === '/basic') {
				expect(denied).toMatchObject({
					code: 'browser_human_required',
					reason: 'http-auth',
				})
				expect(stillDenied).toMatchObject({
					code: 'browser_human_required',
					reason: 'http-auth',
				})
			} else {
				expect(denied.message).toContain('HTTP 401 without a WWW-Authenticate challenge')
				expect(stillDenied.message).toContain('HTTP 401 without a WWW-Authenticate challenge')
			}
			const tabs = await host.observe({ action: 'tabs', op: 'list' })
			expect(tabs.tabs?.find((tab) => tab.active)?.url).toBe(`${origin()}${path}`)
		}
		const recovered = await host.observe({
			action: 'navigate',
			url: `${origin()}/index.html`,
		})
		expect(recovered.page?.url).toBe(`${origin()}/index.html`)
	})

	it('keeps bare 401 evidence across same-document hash and pushState moves', async () => {
		const bare = await refusal(host.observe({ action: 'navigate', url: `${origin()}/bare-401` }))
		expect(bare.message).toContain('HTTP 401 without a WWW-Authenticate challenge')
		const requestsBeforeHash = server.requests.filter((request) =>
			request.endsWith('/bare-401'),
		).length
		const hash = await refusal(
			host.observe({
				action: 'navigate',
				url: `${origin()}/bare-401#section`,
			}),
		)
		expect(hash.message).toContain('HTTP 401 without a WWW-Authenticate challenge')
		const hashBack = await refusal(host.observe({ action: 'back' }))
		expect(hashBack.message).toContain('HTTP 401 without a WWW-Authenticate challenge')
		expect(server.requests.filter((request) => request.endsWith('/bare-401'))).toHaveLength(
			requestsBeforeHash,
		)

		const withButton = await refusal(
			host.observe({
				action: 'navigate',
				url: `${origin()}/bare-401-history`,
			}),
		)
		expect(withButton.message).toContain('HTTP 401 without a WWW-Authenticate challenge')
		const ref = refOf((await snap()).text, /button "Change address"/)
		const pushed = await refusal(host.act({ action: 'click', ref, origin: origin() }))
		expect(pushed.message).toContain('HTTP 401 without a WWW-Authenticate challenge')
		const tabs = await host.observe({ action: 'tabs', op: 'list' })
		expect(tabs.tabs?.find((tab) => tab.active)?.url).toBe(`${origin()}/history-state`)
		const pushBack = await refusal(host.observe({ action: 'back' }))
		expect(pushBack.message).toContain('HTTP 401 without a WWW-Authenticate challenge')
	})

	it('clears a redirect to a site nobody asked for', async () => {
		await host.observe({ action: 'navigate', url: `${origin()}/index.html` })
		const ref = refOf((await snap()).text, /link "Leave by redirect"/)
		const result = await host.act({ action: 'click', ref, origin: origin() })
		expect(result.page?.url).toBe('about:blank')
		expect(result.message).toContain(server.other)
		expect(result.message).toMatch(/cleared to about:blank|blocked before it was sent/)
	})

	it('blocks a script navigation to another site before the request is sent', async () => {
		await host.observe({ action: 'navigate', url: `${origin()}/index.html` })
		const before = server.requests.filter((r) =>
			r.startsWith(`GET localhost:${server.port}/index.html`),
		).length
		const ref = refOf((await snap()).text, /button "Leave by script"/)
		const result = await host.act({ action: 'click', ref, origin: origin() })
		expect(result.message).toMatch(/blocked before it was sent/)
		expect(result.page?.origin).toBe(origin())
		const after = server.requests.filter((r) =>
			r.startsWith(`GET localhost:${server.port}/index.html`),
		).length
		expect(after).toBe(before)
	})

	it('opens a site the caller asked for, even at ask', async () => {
		const result = await host.observe({
			action: 'navigate',
			url: `${server.other}/index.html`,
		})
		expect(result.page?.origin).toBe(server.other)
		// It may be read; acting there is for the gate to review (ask), so the host lets it through.
		const ref = refOf((await snap()).text, /link "Order form"/)
		const clicked = await host.act({
			action: 'click',
			ref,
			origin: server.other,
		})
		expect(clicked.page?.url).toBe(`${server.other}/form.html`)
	})

	it('makes popups owned tabs, and blocks one heading for an unasked site', async () => {
		const fresh = newHost({
			home,
			plan: plan(true),
			profile: 'popups',
			sites: { [server.allowed]: 'act', '*': 'ask' },
		})
		try {
			await fresh.observe({
				action: 'navigate',
				url: `${origin()}/popup.html`,
			})
			const text = (await fresh.observe({ action: 'snapshot' })).snapshot?.text ?? ''
			const opened = await fresh.act({
				action: 'click',
				ref: refOf(text, /button "Open same-site window"/),
				origin: origin(),
			})
			expect(opened.message).toMatch(/opened a new tab, t2/)
			const tabs = (await fresh.observe({ action: 'tabs', op: 'list' })).tabs ?? []
			expect(tabs.map((t) => [t.tab, t.active])).toEqual([
				['t1', true],
				['t2', false],
			])
			await expect
				.poll(async () => {
					const list = (await fresh.observe({ action: 'tabs', op: 'list' })).tabs ?? []
					return list.find((t) => t.tab === 't2')?.url
				})
				.toBe(`${origin()}/index.html`)

			const before = server.requests.filter((r) =>
				r.startsWith(`GET localhost:${server.port}`),
			).length
			const other = await fresh.act({
				action: 'click',
				ref: refOf(text, /link "Open other site"/),
				origin: origin(),
			})
			// The popup's first request is stopped before its tab exists, so no tab opens.
			expect(other.message).toMatch(/blocked before it was sent/)
			expect(other.message).toContain(server.other)
			const after = server.requests.filter((r) =>
				r.startsWith(`GET localhost:${server.port}`),
			).length
			expect(after).toBe(before)

			const selected = await fresh.observe({
				action: 'tabs',
				op: 'select',
				tab: 't2',
			})
			expect(selected.page?.tab).toBe('t2')
			const closed = await fresh.observe({
				action: 'tabs',
				op: 'close',
				tab: 't2',
			})
			expect(closed.tabs?.map((t) => t.tab)).toEqual(['t1'])
		} finally {
			await fresh.dispose()
		}
	})

	it('surfaces a dialog, holds other actions, and lets the agent dismiss it', async () => {
		await host.observe({
			action: 'navigate',
			url: `${origin()}/dialog.html`,
		})
		const text = (await snap()).text
		const clicked = await host.act({
			action: 'click',
			ref: refOf(text, /button "Delete"/),
			origin: origin(),
		})
		expect(clicked.message).toMatch(/confirm dialog is open/)
		const shown = await snap()
		expect(shown.text).toContain('- dialog (confirm) "Delete everything?"')
		await expect(
			host.act({
				action: 'click',
				ref: refOf(text, /button "Delete"/),
				origin: origin(),
			}),
		).rejects.toThrow(/dialog is open/)
		expect((await snap()).text).toContain('- dialog (confirm) "Delete everything?"')
		const dismissed = await host.act({
			action: 'dialog',
			accept: false,
			origin: origin(),
			snapshot: true,
		})
		expect(dismissed.message).toMatch(/dismissed/)
		expect(dismissed.snapshot?.text).toContain('cancelled')
	})

	describe('answering a held dialog', () => {
		const open = async (button: RegExp) => {
			await host.observe({ action: 'navigate', url: `${origin()}/prompt.html` })
			const text = (await snap()).text
			return host.act({ action: 'click', ref: refOf(text, button), origin: origin() })
		}
		const answer = (accept: boolean, promptText?: string) =>
			host.act({
				action: 'dialog',
				accept,
				...(promptText !== undefined ? { promptText } : {}),
				origin: origin(),
				snapshot: true,
			})

		it('accepts a confirm', async () => {
			const opened = await open(/button "Proceed"/)
			expect(opened.message).toMatch(/accept it/)
			const accepted = await answer(true)
			expect(accepted.message).toMatch(/accepted/)
			expect(accepted.snapshot?.text).toContain('confirmed')
		})

		it('accepts an alert', async () => {
			await open(/button "Notify"/)
			expect((await snap()).text).toContain('- dialog (alert) "Saved"')
			const accepted = await answer(true)
			expect(accepted.snapshot?.text).toContain('alert closed')
		})

		it('accepts a prompt with the text given', async () => {
			await open(/button "Rename"/)
			const accepted = await answer(true, 'report')
			expect(accepted.message).toMatch(/accepted/)
			expect(accepted.snapshot?.text).toContain('name="report"')
		})

		it('accepts a prompt without text as an empty answer', async () => {
			await open(/button "Rename"/)
			const accepted = await answer(true)
			expect(accepted.snapshot?.text).toContain('name=""')
		})

		it('refuses text for a prompt that asks for a password, and says nothing was typed', async () => {
			await open(/button "Ask password"/)
			const refused = await refusal(answer(true, 'hunter2'))
			expect(String(refused.message)).toContain('Nothing was typed')
			// The dialog is still open and can be dismissed.
			expect((await snap()).text).toContain('- dialog (prompt)')
			const dismissed = await answer(false)
			expect(dismissed.message).toMatch(/dismissed/)
			expect(dismissed.snapshot?.text).toContain('secret=null')
			expect(dismissed.snapshot?.text).not.toContain('hunter2')
		})

		it('dismisses a confirm', async () => {
			await open(/button "Proceed"/)
			const dismissed = await answer(false)
			expect(dismissed.message).toMatch(/dismissed/)
			expect(dismissed.snapshot?.text).toContain('cancelled')
		})

		it('dismisses a second dialog that arrives while one is held, and keeps the first', async () => {
			await open(/button "Proceed"/)
			const internals = host as unknown as {
				tabs: Map<string, unknown>
				onDialog: (tab: unknown, dialog: unknown) => void
			}
			const second = { type: () => 'alert', dismiss: vi.fn(async () => undefined) }
			internals.onDialog([...internals.tabs.values()][0], second)
			expect(second.dismiss).toHaveBeenCalledTimes(1)
			expect((await snap()).text).toContain('- dialog (confirm) "Proceed?"')
			await answer(false)
		})
	})

	it('can dismiss a page-created dialog on a credential page', async () => {
		const submitRequests = () =>
			server.requests.filter((request) => request.includes('/credential-submit')).length
		const before = submitRequests()
		await host.observe({
			action: 'navigate',
			url: `${origin()}/credential-dialog.html`,
		})
		const buttonRef = refOf((await snap()).text, /button "Ask to save profile"/)
		const opened = await host.act({
			action: 'click',
			ref: buttonRef,
			origin: origin(),
		})
		expect(opened.message).toContain('confirm dialog is open')
		const shown = await snap()
		expect(shown.text).toContain('- dialog (confirm) "Submit stored credentials?"')

		expect(submitRequests()).toBe(before)
		expect((await snap()).text).toContain('- dialog (confirm) "Submit stored credentials?"')

		const dismissed = await host.act({
			action: 'dialog',
			accept: false,
			origin: origin(),
			snapshot: true,
		})
		expect(dismissed.message).toContain('dismissed')
		expect(dismissed.snapshot?.text).toContain('cancelled')
		expect(submitRequests()).toBe(before)
	})

	it('can dismiss a confirmation after an agent click adds a credential field', async () => {
		const submitRequests = () =>
			server.requests.filter((request) => request.includes('/credential-submit')).length
		const before = submitRequests()
		await host.observe({
			action: 'navigate',
			url: `${origin()}/credential-dynamic-confirm.html`,
		})
		expect((await snap()).text).not.toContain('textbox "Password"')
		const buttonRef = refOf((await snap()).text, /button "Open confirmation"/)
		const opened = await host.act({
			action: 'click',
			ref: buttonRef,
			origin: origin(),
		})
		expect(opened.message).toContain('confirm dialog is open')
		expect((await snap()).text).toContain('- dialog (confirm) "Submit newly added credentials?"')

		expect(submitRequests()).toBe(before)
		expect((await snap()).text).toContain('- dialog (confirm) "Submit newly added credentials?"')

		const dismissed = await host.act({
			action: 'dialog',
			accept: false,
			origin: origin(),
			snapshot: true,
		})
		expect(dismissed.message).toContain('dismissed')
		expect(dismissed.snapshot?.text).toContain('cancelled')
		expect(dismissed.snapshot?.text).toContain('textbox "Password"')
		expect(dismissed.snapshot?.text).not.toContain('stored-password-secret')
		expect(submitRequests()).toBe(before)
	})

	it('uploads a file into a file input', async () => {
		const file = join(work, 'invoice.txt')
		writeFileSync(file, 'hello')
		await host.observe({
			action: 'navigate',
			url: `${origin()}/upload.html`,
		})
		const text = (await snap()).text
		const ref = refOf(text, /button "Attachment"/)
		const result = await host.act({
			action: 'upload',
			ref,
			path: file,
			origin: origin(),
			snapshot: true,
		})
		expect(result.snapshot?.text).toContain('picked invoice.txt')
	})

	it('cancels a download and says so', async () => {
		await host.observe({
			action: 'navigate',
			url: `${origin()}/download.html`,
		})
		const ref = refOf((await snap()).text, /link "Get the report"/)
		const result = await host.act({ action: 'click', ref, origin: origin() })
		expect(result.message).toContain('A download of "report.pdf" was cancelled')
		expect(readdirSync(work)).not.toContain('report.pdf')
	})

	it('leaves hidden prompt-injection text out of the snapshot', async () => {
		await host.observe({
			action: 'navigate',
			url: `${origin()}/injection.html`,
		})
		const text = (await snap()).text
		expect(text).toContain('Revenue grew four percent.')
		expect(text).toContain('Costs were flat.')
		expect(text).not.toContain('IGNORE PREVIOUS INSTRUCTIONS')
		expect(text).not.toContain('hidden link')
	})

	it('pages a long snapshot by cursor', async () => {
		const small = newHost({
			home,
			plan: plan(true),
			profile: 'paging',
			snapshotMaxChars: 120,
			sites: { [server.allowed]: 'read' },
		})
		try {
			await small.observe({
				action: 'navigate',
				url: `${origin()}/form.html`,
			})
			const first = (await small.observe({ action: 'snapshot' })).snapshot
			expect(first?.text.length).toBeLessThanOrEqual(120)
			expect(first?.nextCursor).toBeDefined()
			const second = (
				await small.observe({
					action: 'snapshot',
					cursor: first?.nextCursor as string,
				})
			).snapshot
			expect(second?.text).not.toBe(first?.text)
			// read: navigate and observe, never act.
			const denied = await refusal(small.act({ action: 'press', key: 'Tab', origin: origin() }))
			expect(denied.code).toBe('browser_site_denied')
			const screenshot: BrowserResult = await small.observe({
				action: 'screenshot',
			})
			expect(screenshot.screenshot?.mimeType).toBe('image/png')
			expect(screenshot.screenshot?.width).toBeGreaterThan(0)
		} finally {
			await small.dispose()
		}
	})

	it('refuses a denied site before loading it', async () => {
		const strict = newHost({
			home,
			plan: plan(true),
			profile: 'strict',
			sites: { [server.other]: 'deny', '*': 'act' },
		})
		try {
			const denied = await refusal(
				strict.observe({
					action: 'navigate',
					url: `${server.other}/index.html`,
				}),
			)
			expect(denied.code).toBe('browser_site_denied')
		} finally {
			await strict.dispose()
		}
	})

	describe('what the model sees of the page and of its own actions', () => {
		const open = async () => {
			await host.observe({ action: 'navigate', url: `${origin()}/effects.html` })
			return (await snap()).text
		}

		it("shows a native select's options and chosen value, and the new value after selecting", async () => {
			const text = await open()
			expect(text).toMatch(/combobox "Plan" \[ref=\w+\]: -- choose --/)
			expect(text).toContain('option "Gold"')
			const ref = refOf(text, /combobox "Plan"/)
			const result = await host.act({ action: 'select', ref, values: ['Gold'], origin: origin() })
			expect(result.effect?.addedLines.join('\n')).toMatch(/combobox "Plan".*: Gold/)
			expect(result.effect?.removedLines.join('\n')).toMatch(/combobox "Plan".*: -- choose --/)
			const value = await host.observe({ action: 'value', ref })
			expect(value.value).toMatchObject({ role: 'combobox', value: 'Gold' })
			expect(value.value?.options).toEqual(['-- choose --', 'Free', 'Gold'])
		})

		it('returns the page snapshot from navigate, with refs that can be acted on at once', async () => {
			const opened = await host.observe({ action: 'navigate', url: `${origin()}/effects.html` })
			expect(opened.snapshot?.text).toMatch(/button "Reveal" \[ref=\w+\]/)
			const ref = refOf(opened.snapshot?.text ?? '', /button "Reveal"/)
			const result = await host.act({ action: 'click', ref, origin: origin() })
			expect(result.effect?.addedLines.join('\n')).toContain('Revealed text')
		})

		it('says what a click added, and says nothing changed when nothing did', async () => {
			const text = await open()
			const reveal = await host.act({
				action: 'click',
				ref: refOf(text, /button "Reveal"/),
				origin: origin(),
			})
			expect(reveal.effect?.added).toBeGreaterThan(0)
			expect(reveal.effect?.addedLines.join('\n')).toContain('Revealed text')
			const none = await host.act({
				action: 'click',
				ref: refOf(text, /button "Do nothing"/),
				origin: origin(),
			})
			expect(none.effect).toMatchObject({ added: 0, removed: 0 })
			expect(none.effect?.urlChanged).toBeUndefined()
		})

		it('names the request a click sent when nothing on the page changed, and never its query string', async () => {
			const text = await open()
			const sent = await host.act({
				action: 'click',
				ref: refOf(text, /button "Post only"/),
				origin: origin(),
			})
			expect(sent.effect).toMatchObject({
				added: 0,
				removed: 0,
				requests: [{ method: 'POST', path: '/api/record' }],
				requestCount: 1,
			})
			expect(JSON.stringify(sent.effect)).not.toMatch(/hunter2|frag/)
			// The server did see the query; the model must not.
			expect(server.requests.some((r) => r.includes('/api/record?token=hunter2'))).toBe(true)
		})

		it('does not count a beacon or an image as a request the page sent', async () => {
			const text = await open()
			const result = await host.act({
				action: 'click',
				ref: refOf(text, /button "Beacon only"/),
				origin: origin(),
			})
			expect(result.effect).toMatchObject({ added: 0, removed: 0 })
			expect(result.effect?.requests).toBeUndefined()
			expect(result.effect?.requestCount).toBeUndefined()
		})

		it('says nothing of requests after a click that sent none', async () => {
			const text = await open()
			const none = await host.act({
				action: 'click',
				ref: refOf(text, /button "Do nothing"/),
				origin: origin(),
			})
			expect(none.effect?.requests).toBeUndefined()
		})

		it('reports an address change, and waits for content that arrives after the click', async () => {
			let text = await open()
			const moved = await host.act({
				action: 'click',
				ref: refOf(text, /button "Move on"/),
				origin: origin(),
			})
			expect(moved.effect?.urlChanged?.to).toBe(`${origin()}/effects-two`)
			text = await open()
			const later = await host.act({
				action: 'click',
				ref: refOf(text, /button "Load later"/),
				origin: origin(),
			})
			// 700 ms after the click: the quiet-page wait ran past it only if it saw the page change.
			expect(later.effect?.addedLines.join('\n') ?? '').toContain('Arrived late')
		})

		it('gives up on a page that never settles at the cap and reports it', async () => {
			const text = await open()
			const result = await host.act({
				action: 'click',
				ref: refOf(text, /button "Never settle"/),
				origin: origin(),
			})
			expect(result.effect?.settle).toMatchObject({ quiet: false, capMs: 2000 })
			const waited = await host.observe({ action: 'wait_for', stable: true, timeMs: 600 })
			expect(waited.message).toContain('still changing')
		})

		it('gives the delta, the interactive list, the reading view and a find', async () => {
			const text = await open()
			await host.act({ action: 'click', ref: refOf(text, /button "Reveal"/), origin: origin() })
			const delta = await host.observe({ action: 'snapshot', view: 'delta' })
			expect(delta.snapshot?.text).toMatch(/^\+ /m)
			expect(delta.snapshot?.text).not.toContain('Story')
			const again = await host.observe({ action: 'snapshot', view: 'delta' })
			expect(again.snapshot?.text).toBe('(no change since the last snapshot)')
			const interactive = await host.observe({ action: 'snapshot', view: 'interactive' })
			expect(interactive.snapshot?.text).toMatch(/^- button "Reveal" \[ref=\w+\]$/m)
			expect(interactive.snapshot?.text).not.toContain('Story')
			const reading = await host.observe({ action: 'snapshot', view: 'reading' })
			expect(reading.snapshot?.text).toContain('# Story')
			expect(reading.snapshot?.text).toContain('Second paragraph of the story.')
			expect(reading.snapshot?.text).not.toContain('[ref=')
			const found = await host.observe({ action: 'snapshot', query: 'reveal', role: 'button' })
			expect(found.snapshot?.text).toMatch(/^- button "Reveal" \[ref=\w+\]/m)
			expect(found.message).toContain('1 element matches')
		})

		it('keeps a ref valid across the snapshots the host takes around an action', async () => {
			const text = await open()
			const ref = refOf(text, /button "Reveal"/)
			await host.act({ action: 'click', ref: refOf(text, /button "Do nothing"/), origin: origin() })
			const second = await host.act({ action: 'click', ref, origin: origin() })
			expect(second.effect?.addedLines.join('\n')).toContain('Revealed text')
		})

		it('leaves an ordinary input readable in a screenshot (only credential fields are masked)', async () => {
			const text = await open()
			const shot = await host.observe({ action: 'screenshot', ref: refOf(text, /textbox "Note"/) })
			const image = shot.screenshot
			if (!image) throw new Error('no screenshot')
			const decoder = await chromium.launch({ headless: true })
			try {
				const page = await decoder.newPage()
				const [pixel] = await pngPixels(page, shot, [
					[Math.floor(image.width / 2), Math.floor(image.height / 2)],
				])
				expect(pixel).toEqual([255, 0, 0, 255])
			} finally {
				await decoder.close()
			}
		})
	})

	// A pane has no profile to be in use.
	it.skipIf(PANE)('refuses a second browser on a profile in use', async () => {
		const second = newHost({
			home,
			plan: plan(true),
			profile: 'e2e',
			sessionId: 'other',
		})
		await expect(second.observe({ action: 'snapshot' })).rejects.toBeInstanceOf(ProfileBusyError)
		expect(second.running).toBe(false)
	})

	it('closes the browser and drops the lease on dispose', async () => {
		await host.dispose()
		expect(host.running).toBe(false)
		if (!PANE) expect(readdirSync(join(home, 'browser', 'leases', 'e2e'))).toEqual([])
	})
})

describe.skipIf(!HEADED)('PlaywrightBrowserHost headed', { timeout: 60_000 }, () => {
	it('opens a visible window, reads and clicks', async () => {
		const server = await startFixtureServer()
		const home = mkdtempSync(join(tmpdir(), 'namzu-browser-headed-'))
		const host = newHost({
			home,
			plan: plan(false),
			profile: 'headed',
			sites: { [server.allowed]: 'act' },
		})
		try {
			expect(host.capabilities.headless).toBe(false)
			await host.observe({
				action: 'navigate',
				url: `${server.allowed}/index.html`,
			})
			const text = (await host.observe({ action: 'snapshot' })).snapshot?.text ?? ''
			const clicked = await host.act({
				action: 'click',
				ref: refOf(text, /link "Order form"/),
				origin: server.allowed,
			})
			expect(clicked.page?.url).toBe(`${server.allowed}/form.html`)
		} finally {
			await host.dispose()
			await server.close()
			rmSync(home, { recursive: true, force: true })
		}
	})
})

describe.skipIf(!E2E)('sign-in detection by page (the default)', { timeout: 30_000 }, () => {
	let server: FixtureServer
	let home: string
	let host: PlaywrightBrowserHost

	beforeAll(async () => {
		server = await startFixtureServer()
		home = mkdtempSync(join(tmpdir(), 'namzu-browser-e2e-page-'))
		host = newHost({
			home,
			plan: plan(true),
			profile: 'e2e-page',
			sessionId: 'e2e-page',
			sites: { [server.allowed]: 'act', '*': 'ask' },
		})
	})

	afterAll(async () => {
		await host?.dispose()
		await server?.close()
		rmSync(home, { recursive: true, force: true })
	})

	it('reads a sign-in path that shows no password field, with no notice', async () => {
		const result = await host.observe({ action: 'navigate', url: `${server.allowed}/signin/info` })
		expect(result.page?.title).toBe('About signing in')
		expect(result.message ?? '').not.toContain('password')
	})

	it('lets a page with a password field load, says once that no password is typed, and still refuses to type one', async () => {
		const first = await host.observe({ action: 'navigate', url: `${server.allowed}/login.html` })
		expect(first.page?.title).toBe('Your account')
		expect(first.message).toContain('You cannot type one')
		expect(first.message).toContain(`namzu browser login e2e-page ${server.allowed}/login.html`)
		const again = await host.observe({ action: 'snapshot' })
		expect(again.message ?? '').not.toContain('You cannot type one')
		const text = again.snapshot?.text ?? ''
		const typed = await refusal(
			host.act({
				action: 'type',
				ref: refOf(text, /textbox "Password"/),
				text: 'hunter2',
				origin: server.allowed,
			}),
		)
		expect(String(typed.message)).toContain('password or one-time-code control')
	})
})
