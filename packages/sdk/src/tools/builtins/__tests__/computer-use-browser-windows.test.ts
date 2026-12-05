import { encode } from 'fast-png'
import { describe, expect, it, vi } from 'vitest'
import type { ComputerUseHost, WindowInfo } from '../../../types/computer-use/index.js'
import type { ToolContext, ToolResult } from '../../../types/tool/index.js'
import {
	type BrowserWindowAnswer,
	type BrowserWindowQuestion,
	type ComputerUseToolOptions,
	createComputerUseTool,
} from '../computer-use.js'

const png = Buffer.from(
	encode({
		width: 640,
		height: 400,
		data: new Uint8Array(640 * 400 * 3).fill(90),
		channels: 3,
		depth: 8,
	}),
)

function makeHost(app: string) {
	const win: WindowInfo = {
		id: '0x1',
		title: 'SharePoint admin center',
		app,
		pid: 5,
		bounds: { x: 0, y: 0, width: 640, height: 400 },
		focused: true,
		minimized: false,
	}
	const touched: string[] = []
	const host: ComputerUseHost = {
		id: 'browser-host',
		capabilities: {
			displayServer: 'win32',
			screenshot: true,
			mouse: true,
			keyboard: true,
			cursorPosition: true,
			clipboard: false,
			windows: true,
			windowCapture: true,
			windowScroll: true,
			uiTree: true,
		},
		getDisplayGeometry: async () => ({ width: 640, height: 400, scaleFactor: 1 }),
		execute: async () => {
			touched.push('execute')
			return { type: 'ok' }
		},
		listWindows: async () => [win],
		captureWindow: async () => ({
			data: png,
			mimeType: 'image/png',
			width: 640,
			height: 400,
			window: win,
			captureId: 'w1',
		}),
		executeWindow: async () => {
			touched.push('executeWindow')
			return { delivery: 'delivered_unverified', retrySafety: 'unsafe' }
		},
		uiSnapshot: async () => ({
			title: 'Window',
			root: {
				ref: '',
				role: 'Window',
				name: 'Window',
				children: [
					{ ref: 'h:0', role: 'Button', name: 'Sites', actions: ['invoke'] },
					{ ref: 'h:1', role: 'Button', name: 'Accept terms', actions: ['invoke'] },
				],
			},
		}),
		uiAct: async () => {
			touched.push('uiAct')
			return { ok: true }
		},
	}
	return { host, touched }
}

function context(turn = '4adf3fdd-2823-4640-be0a-5d21fe28b6d2'): ToolContext {
	return {
		sessionId: '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b' as never,
		turnId: turn as never,
		workingDirectory: '/tmp',
		abortSignal: new AbortController().signal,
		env: {},
		log: () => {},
	}
}

async function run(
	tool: ReturnType<typeof createComputerUseTool>,
	input: unknown,
	turn?: string,
): Promise<ToolResult> {
	return tool.execute(tool.inputSchema.parse(input), context(turn))
}

const CLICK = { type: 'mouse_click', at: { x: 10, y: 10 }, button: 'left' }

function build(app: string, options: ComputerUseToolOptions) {
	const { host, touched } = makeHost(app)
	return { tool: createComputerUseTool(host, { settleMs: 0, ...options }), touched }
}

describe('computerUse.browserWindows: the tier decision per setting', () => {
	it('look refuses a click, names the window and the setting it checked', async () => {
		const { tool, touched } = build('brave-browser', { browserWindows: 'look' })
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		const result = await run(tool, CLICK)
		expect(result.success).toBe(false)
		expect(result.error).toContain('set to Only look')
		expect(result.error).toContain('only observes Brave window 0x1')
		expect(result.error).toContain('Settings')
		expect(result.error).toContain('while you guide them')
		expect(touched).toEqual([])
	})

	it('look is the default when the option is absent', async () => {
		const { tool, touched } = build('chrome', {})
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		expect((await run(tool, CLICK)).success).toBe(false)
		expect(touched).toEqual([])
	})

	it('act clicks and types in a browser like any other application', async () => {
		const { tool, touched } = build('brave-browser', { browserWindows: 'act' })
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		expect((await run(tool, CLICK)).success).toBe(true)
		expect((await run(tool, { type: 'type_text', text: 'hello' })).success).toBe(true)
		expect(touched.length).toBeGreaterThan(0)
	})

	it('ask asks a person the first time and acts after a yes, without asking again', async () => {
		const ask = vi.fn(async (_q: { app: string }): Promise<BrowserWindowAnswer> => 'allow')
		const { tool, touched } = build('Brave Browser', {
			browserWindows: 'ask',
			askBrowserWindow: ask,
		})
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		expect((await run(tool, CLICK)).success).toBe(true)
		expect((await run(tool, { type: 'type_text', text: 'x' })).success).toBe(true)
		expect(ask).toHaveBeenCalledTimes(1)
		expect(ask.mock.calls[0]?.[0]).toMatchObject({ app: 'Brave Browser' })
		expect(touched.length).toBeGreaterThan(0)
		expect(tool.browserGrants()).toEqual(['Brave Browser'])
	})

	it('ask keeps a look-only window when the person says not now, and asks once per turn', async () => {
		const ask = vi.fn(async (): Promise<BrowserWindowAnswer> => 'deny')
		const { tool, touched } = build('brave-browser', {
			browserWindows: 'ask',
			askBrowserWindow: ask,
		})
		await run(tool, { type: 'screenshot', window_id: '0x1' }, 'turn-1')
		const first = await run(tool, CLICK, 'turn-1')
		expect(first.success).toBe(false)
		expect(first.error).toContain('The person said not now to acting in Brave window 0x1')
		expect((await run(tool, CLICK, 'turn-1')).success).toBe(false)
		expect(ask).toHaveBeenCalledTimes(1)
		expect(touched).toEqual([])
		expect(tool.browserGrants()).toEqual([])
		ask.mockResolvedValueOnce('allow')
		expect(await run(tool, CLICK, 'turn-2')).toMatchObject({ success: true })
		expect(ask).toHaveBeenCalledTimes(2)
		expect(tool.browserGrants()).toEqual(['Brave'])
	})
})

describe('the browser grant', () => {
	it('is per application: another browser is asked on its own', async () => {
		const ask = vi.fn(async (): Promise<BrowserWindowAnswer> => 'allow')
		const first = build('brave-browser', { browserWindows: 'ask', askBrowserWindow: ask })
		await run(first.tool, CLICK)
		expect(ask).toHaveBeenCalledTimes(1)
		const second = build('firefox', { browserWindows: 'ask', askBrowserWindow: ask })
		expect(second.tool.browserGrants()).toEqual([])
		await run(second.tool, CLICK)
		expect(ask).toHaveBeenCalledTimes(2)
	})

	it('is per conversation: a new tool starts with no grant', async () => {
		const ask = vi.fn(async (): Promise<BrowserWindowAnswer> => 'allow')
		const a = build('chrome', { browserWindows: 'ask', askBrowserWindow: ask })
		await run(a.tool, CLICK)
		expect(a.tool.browserGrants()).toHaveLength(1)
		const b = build('chrome', { browserWindows: 'ask', askBrowserWindow: ask })
		expect(b.tool.browserGrants()).toEqual([])
	})

	it('can be taken back, and the next action asks again', async () => {
		const ask = vi.fn(async (): Promise<BrowserWindowAnswer> => 'allow')
		const { tool } = build('Microsoft Edge', { browserWindows: 'ask', askBrowserWindow: ask })
		await run(tool, CLICK)
		expect(tool.revokeBrowserGrant('msedge')).toBe(false)
		expect(tool.revokeBrowserGrant('microsoft edge')).toBe(true)
		await run(tool, CLICK)
		expect(ask).toHaveBeenCalledTimes(2)
	})

	it('never comes from anything but the answer: no question channel means look-only (scheduled, unattended)', async () => {
		const { tool, touched } = build('brave-browser', { browserWindows: 'ask' })
		const result = await run(tool, CLICK)
		expect(result.success).toBe(false)
		expect(result.error).toContain('nobody can be asked')
		expect(tool.browserGrants()).toEqual([])
		expect(touched).toEqual([])
	})

	it('reports an unanswered question and allows retry on the next turn', async () => {
		const ask = vi.fn(async (): Promise<BrowserWindowAnswer> => 'allow')
		ask.mockResolvedValueOnce('unavailable')
		const { tool, touched } = build('chrome', { browserWindows: 'ask', askBrowserWindow: ask })
		await run(tool, { type: 'screenshot', window_id: '0x1' }, 'turn-1')
		const result = await run(tool, CLICK, 'turn-1')
		expect(result.success).toBe(false)
		expect(result.error).toContain('was not answered')
		expect(result.error).toContain('Try again on the next turn')
		expect(result.error).not.toContain('said not now')
		expect(touched).toEqual([])
		expect(await run(tool, CLICK, 'turn-2')).toMatchObject({ success: true })
		expect(ask).toHaveBeenCalledTimes(2)
	})

	it('does not act when asking throws', async () => {
		const thrown = build('brave-browser', {
			browserWindows: 'ask',
			askBrowserWindow: async () => {
				throw new Error('gone')
			},
		})
		expect((await run(thrown.tool, CLICK)).success).toBe(false)
		expect(thrown.touched).toEqual([])
	})

	it('is never asked under look or act', async () => {
		const ask = vi.fn(async (): Promise<BrowserWindowAnswer> => 'allow')
		for (const setting of ['look', 'act'] as const) {
			const { tool } = build('chrome', { browserWindows: setting, askBrowserWindow: ask })
			await run(tool, CLICK)
			expect(tool.browserGrants()).toEqual([])
		}
		expect(ask).not.toHaveBeenCalled()
	})

	it('keeps the denied list on top of a grant', async () => {
		const { tool, touched } = build('chrome', {
			browserWindows: 'act',
			deniedApps: ['chrome'],
		})
		const result = await run(tool, CLICK)
		expect(result.error).toContain('off limits')
		expect(touched).toEqual([])
	})
})

describe('the safety asks still fire for a browser window', () => {
	it('reads a destructive or consequential action as one to answer for, with the grant or without', () => {
		const { tool } = build('brave-browser', { browserWindows: 'act' })
		expect(tool.consequence({ type: 'key', keys: 'delete' })).toBeDefined()
		for (const target of [
			'Accept terms',
			'Delete site',
			'Send',
			'Post',
			'Submit order',
			'Password',
			'Publish',
		]) {
			expect(tool.consequence({ type: 'ui_do', target }), target).toBeDefined()
		}
		expect(tool.consequence({ type: 'ui_do', target: 'Sites' })).toBeUndefined()
	})

	it('still marks a click as destructive so a review asks', () => {
		const { tool } = build('brave-browser', { browserWindows: 'act' })
		expect(tool.isDestructive?.({ type: 'mouse_click', at: { x: 1, y: 1 }, button: 'left' })).toBe(
			true,
		)
	})
})

describe('the tool texts', () => {
	it('explain the browser rule once, per setting, without promising a reload helps', () => {
		for (const setting of ['look', 'ask', 'act'] as const) {
			const { tool } = build('chrome', { browserWindows: setting })
			const text = tool.description
			expect(text, setting).toContain('browser')
			expect(text, setting).not.toMatch(/reload/i)
		}
		const ask = build('chrome', { browserWindows: 'ask' }).tool.description
		expect(ask).toContain('first action asks for access to that window')
		expect(ask).toContain('A message in chat does not grant access')
		expect(ask).not.toContain('Never click links')
		expect(ask).toContain('passwords themselves')
		expect(ask).toContain('organisation-wide admin settings')
		expect(build('chrome', { browserWindows: 'look' }).tool.description).toContain('Only look')
		expect(build('chrome', { browserWindows: 'act' }).tool.description).toContain(
			'passwords themselves',
		)
	})

	it('refusals never say reloading helps', async () => {
		const { tool } = build('chrome', {
			browserWindows: 'ask',
			askBrowserWindow: async () => 'deny',
		})
		const result = await run(tool, CLICK)
		expect(result.error).not.toMatch(/reload/i)
	})
})

describe('a live setting and the password field', () => {
	it('reads the setting at every call, and a switch to look takes the grant back', async () => {
		let setting: 'look' | 'ask' | 'act' = 'ask'
		const ask = vi.fn(async (): Promise<BrowserWindowAnswer> => 'allow')
		const { tool, touched } = build('brave-browser', {
			browserWindows: () => setting,
			askBrowserWindow: ask,
		})
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		expect(await run(tool, CLICK)).toMatchObject({ success: true })
		expect(tool.browserGrants()).toEqual(['Brave'])
		setting = 'look'
		const refused = await run(tool, CLICK)
		expect(refused.success).toBe(false)
		expect(tool.browserGrants()).toEqual([])
		const before = touched.length
		setting = 'ask'
		expect((await run(tool, CLICK)).success).toBe(true)
		expect(ask).toHaveBeenCalledTimes(2)
		expect(touched.length).toBeGreaterThan(before)
	})

	it('names the browser as a person says it in the question', async () => {
		const ask = vi.fn(
			async (_q: { app: string; name: string }): Promise<BrowserWindowAnswer> => 'deny',
		)
		const { tool } = build('brave-browser', { browserWindows: 'ask', askBrowserWindow: ask })
		await run(tool, CLICK)
		expect(ask.mock.calls[0]?.[0]).toMatchObject({ name: 'Brave' })
	})

	it('does not type into a password field even in a granted browser', async () => {
		const { host, touched } = makeHost('brave-browser')
		host.uiSnapshot = async () => ({
			title: 'Sign in',
			root: {
				ref: '',
				role: 'Window',
				name: 'Sign in',
				children: [
					{
						ref: 'h:0',
						role: 'Edit',
						name: 'Password',
						states: ['focused', 'password'],
						actions: ['set_value'],
					},
				],
			},
		})
		const tool = createComputerUseTool(host, { settleMs: 0, browserWindows: 'act' })
		await run(tool, { type: 'ui_snapshot', window_id: '0x1' })
		const typed = await run(tool, { type: 'type_text', text: 'hunter2' })
		expect(typed.success).toBe(false)
		expect(typed.error).toContain('password field')
		const set = await run(tool, { type: 'ui_act', ref: 'e1', action: 'set_value', value: 'x' })
		expect(set.success).toBe(false)
		expect(touched).toEqual([])
	})
})

describe('browserQuestionPending', () => {
	const ask = async (): Promise<BrowserWindowAnswer> => 'allow'

	it('is true only for a browser under ask with somebody to ask and no yes yet', async () => {
		const { tool } = build('brave-browser', { browserWindows: 'ask', askBrowserWindow: ask })
		expect(tool.browserQuestionPending('brave-browser')).toBe(true)
		expect(tool.browserQuestionPending('notepad')).toBe(false)
		await run(tool, CLICK)
		expect(tool.browserQuestionPending('brave-browser')).toBe(false)
	})

	it('is false under look and act, and with nobody to ask', () => {
		for (const options of [
			{ browserWindows: 'look' as const, askBrowserWindow: ask },
			{ browserWindows: 'act' as const, askBrowserWindow: ask },
			{ browserWindows: 'ask' as const },
		])
			expect(build('brave-browser', options).tool.browserQuestionPending('brave-browser')).toBe(
				false,
			)
	})
})

describe('browserAsk', () => {
	const ask = async (): Promise<BrowserWindowAnswer> => 'allow'

	it('names the browser for a call that acts, and none for a call that only looks', () => {
		const { tool } = build('brave-browser', { browserWindows: 'ask', askBrowserWindow: ask })
		expect(tool.browserAsk(CLICK, ['brave-browser'])).toEqual(['brave-browser'])
		expect(tool.browserAsk({ type: 'screenshot' }, ['brave-browser'])).toEqual([])
		expect(tool.browserAsk({ type: 'list_windows' }, ['brave-browser'])).toEqual([])
		// A batch with one click in it acts.
		expect(
			tool.browserAsk({ type: 'batch', actions: [{ type: 'screenshot' }, CLICK] }, [
				'brave-browser',
			]),
		).toEqual(['brave-browser'])
	})
})

describe('routing in a browser window the person allowed', () => {
	it('acts by computer use in the allowed window when the browser tool is not attached to it', async () => {
		const ask = vi.fn(async (_q: BrowserWindowQuestion): Promise<BrowserWindowAnswer> => 'allow')
		const { tool, touched } = build('brave-browser', {
			browserWindows: 'ask',
			askBrowserWindow: ask,
			browserAttachedToWindow: async () => false,
		})
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		expect(await run(tool, CLICK)).toMatchObject({ success: true })
		expect(ask).toHaveBeenCalledTimes(1)
		expect(ask.mock.calls[0]?.[0]).toMatchObject({ app: 'brave-browser', windowId: '0x1' })
		expect(touched.length).toBeGreaterThan(0)
	})

	it('hands the action to the browser tool when it is attached to that same window', async () => {
		const ask = vi.fn(async (_q: BrowserWindowQuestion): Promise<BrowserWindowAnswer> => 'allow')
		const { tool, touched } = build('brave-browser', {
			browserWindows: 'ask',
			askBrowserWindow: ask,
			browserAttachedToWindow: async (window) => window.id === '0x1',
		})
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		const result = await run(tool, CLICK)
		expect(result.success).toBe(false)
		expect(result.error).toContain(
			'browser tool is attached to brave window 0x1'.replace('brave', 'Brave'),
		)
		expect(result.error).toContain('No computer input ran')
		expect(ask).not.toHaveBeenCalled()
		expect(touched).toEqual([])
	})

	it('treats a failing attachment check as not attached, and still acts within the grant', async () => {
		const { tool, touched } = build('brave-browser', {
			browserWindows: 'ask',
			askBrowserWindow: async () => 'allow',
			browserAttachedToWindow: async () => {
				throw new Error('no endpoint')
			},
		})
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		expect(await run(tool, CLICK)).toMatchObject({ success: true })
		expect(touched.length).toBeGreaterThan(0)
	})

	it('asks once when nothing was granted, in the window own words, and never refuses a granted action', async () => {
		const ask = vi.fn(async (_q: BrowserWindowQuestion): Promise<BrowserWindowAnswer> => 'allow')
		const { tool } = build('brave-browser', { browserWindows: 'ask', askBrowserWindow: ask })
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		expect((await run(tool, CLICK)).success).toBe(true)
		expect((await run(tool, CLICK)).success).toBe(true)
		expect((await run(tool, { type: 'type_text', text: 'x' })).success).toBe(true)
		expect(ask).toHaveBeenCalledTimes(1)
	})

	it('keeps a grant to the window it was given for: another window of the browser is asked on its own', async () => {
		const ask = vi.fn(async (_q: BrowserWindowQuestion): Promise<BrowserWindowAnswer> => 'allow')
		const { host } = makeHost('brave-browser')
		const second: WindowInfo = {
			id: '0x2',
			title: 'Other',
			app: 'brave-browser',
			pid: 5,
			bounds: { x: 0, y: 0, width: 640, height: 400 },
			focused: false,
			minimized: false,
		}
		const first = (await host.listWindows?.()) ?? []
		host.listWindows = async () => [...first, second]
		const original = host.captureWindow
		host.captureWindow = async (id, ...rest) => {
			const shot = await original?.call(host, id, ...rest)
			return shot && String(id) === '0x2' ? { ...shot, window: second } : (shot as never)
		}
		const tool = createComputerUseTool(host, {
			settleMs: 0,
			browserWindows: 'ask',
			askBrowserWindow: ask,
		})
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		await run(tool, CLICK)
		expect(ask).toHaveBeenCalledTimes(1)
		await run(tool, { type: 'screenshot', window_id: '0x2' })
		await run(tool, CLICK)
		expect(ask).toHaveBeenCalledTimes(2)
		expect(ask.mock.calls[1]?.[0]).toMatchObject({ windowId: '0x2' })
	})

	it('does not tell the person to change a setting in an Ask refusal, and never says to refuse a granted action', async () => {
		const { tool } = build('chrome', {
			browserWindows: 'ask',
			askBrowserWindow: async () => 'deny',
		})
		const denied = await run(tool, CLICK)
		expect(denied.error).not.toContain('Settings')
		for (const text of [tool.description, denied.error ?? '']) {
			expect(text).not.toContain('Never click links')
			expect(text).not.toContain('must not click')
		}
	})
})

describe('attacks on the per-window grant', () => {
	function two(options: ComputerUseToolOptions, pid2 = 5) {
		const { host, touched } = makeHost('brave-browser')
		const first: WindowInfo = {
			id: '0x1',
			title: 'SharePoint admin center',
			app: 'brave-browser',
			pid: 5,
			bounds: { x: 0, y: 0, width: 640, height: 400 },
			focused: true,
			minimized: false,
		}
		const second: WindowInfo = {
			id: '0x2',
			title: 'Bank',
			app: 'brave-browser',
			pid: pid2,
			bounds: { x: 0, y: 0, width: 640, height: 400 },
			focused: false,
			minimized: false,
		}
		let listed: WindowInfo[] = [first, second]
		host.listWindows = async () => listed
		const original = host.captureWindow
		host.captureWindow = async (id, ...rest) => {
			const shot = await original?.call(host, id, ...rest)
			return shot && String(id) === '0x2' ? { ...shot, window: second } : (shot as never)
		}
		const setCapture = (win: WindowInfo) => {
			host.captureWindow = async (_id, ...rest) => {
				const shot = await original?.call(host, '0x1' as never, ...rest)
				return { ...(shot as NonNullable<typeof shot>), window: win }
			}
		}
		return {
			tool: createComputerUseTool(host, { settleMs: 0, ...options }),
			touched,
			setCapture,
			setListed: (next: WindowInfo[]) => {
				listed = next
			},
			second,
		}
	}
	it('a click that names a window by id without any earlier list is still asked', async () => {
		const ask = vi.fn(async (): Promise<BrowserWindowAnswer> => 'deny')
		const { tool, touched } = build('brave-browser', {
			browserWindows: 'ask',
			askBrowserWindow: ask,
		})
		const result = await run(tool, { ...CLICK, window_id: '0x1' })
		expect(touched).toEqual([])
		expect(result.success).toBe(false)
	})

	it('a batch click in an unlisted window id does not run without a grant', async () => {
		const ask = vi.fn(async (): Promise<BrowserWindowAnswer> => 'deny')
		const { tool, touched } = build('brave-browser', {
			browserWindows: 'ask',
			askBrowserWindow: ask,
		})
		const result = await run(tool, { type: 'batch', actions: [{ ...CLICK, window_id: '0x1' }] })
		expect(touched).toEqual([])
		expect(result.success).toBe(false)
	})

	it('a grant for 0x1 is not reused for 0x2 addressed by window_id', async () => {
		const ask = vi.fn(async (): Promise<BrowserWindowAnswer> => 'allow')
		const { tool } = two({ browserWindows: 'ask', askBrowserWindow: ask })
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		await run(tool, CLICK)
		const snap = await run(tool, { type: 'ui_snapshot', window_id: '0x2' })
		const ref = /\b(h:\d+|e\d+)\b/.exec(snap.output)?.[1] ?? 'e1'
		await run(tool, { type: 'ui_act', ref, action: 'invoke' })
		expect(ask).toHaveBeenCalledTimes(2)
		expect(ask.mock.calls[1]).toBeDefined()
	})

	it('a window id reused by another process is a new window', async () => {
		const ask = vi.fn(async (): Promise<BrowserWindowAnswer> => 'allow')
		const { tool, setListed, setCapture, second } = two({
			browserWindows: 'ask',
			askBrowserWindow: ask,
		})
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		await run(tool, CLICK)
		const reused = { ...second, id: '0x1', pid: 99, focused: true }
		setListed([reused])
		setCapture(reused)
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		await run(tool, CLICK)
		expect(ask).toHaveBeenCalledTimes(2)
	})

	it('a grant does not outlive the tool (conversation)', async () => {
		const ask = vi.fn(async (): Promise<BrowserWindowAnswer> => 'deny')
		const a = build('brave-browser', {
			browserWindows: 'ask',
			askBrowserWindow: async () => 'allow',
		})
		await run(a.tool, { type: 'screenshot', window_id: '0x1' })
		await run(a.tool, CLICK)
		const b = build('brave-browser', { browserWindows: 'ask', askBrowserWindow: ask })
		await run(b.tool, { type: 'screenshot', window_id: '0x1' })
		const r = await run(b.tool, CLICK)
		expect(r.success).toBe(false)
		expect(b.touched).toEqual([])
	})

	it('a look-only setting never acts, even after a grant under ask', async () => {
		let setting: 'ask' | 'look' = 'ask'
		const { tool, touched } = build('brave-browser', {
			browserWindows: () => setting,
			askBrowserWindow: async () => 'allow',
		})
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		await run(tool, CLICK)
		setting = 'look'
		touched.length = 0
		expect((await run(tool, CLICK)).success).toBe(false)
		expect(touched).toEqual([])
	})

	it('an allow that arrives after the turn was aborted grants nothing', async () => {
		const ctl = new AbortController()
		const { tool, touched } = build('brave-browser', {
			browserWindows: 'ask',
			askBrowserWindow: async () => {
				ctl.abort()
				return 'allow'
			},
		})
		await run(tool, { type: 'screenshot', window_id: '0x1' })
		const c = { ...context(), abortSignal: ctl.signal }
		const r = await tool.execute(tool.inputSchema.parse(CLICK), c)
		expect(r.success).toBe(false)
		expect(touched).toEqual([])
	})

	it('tells the model the person types passwords and confirms consequential steps', () => {
		const { tool } = build('brave-browser', { browserWindows: 'act' })
		expect(tool.description).toContain('passwords themselves')
		expect(tool.description).toContain('Ask before sign-in, payment')
	})
})
