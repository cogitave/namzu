import { describe, expect, it, vi } from 'vitest'
import { openMainWindow, secondInstance } from './main-window-open.js'
import { TrayController, type TrayHost, type TrayLike } from './tray-controller.js'

function setup(over: Partial<TrayHost> = {}) {
	const trays: (TrayLike & {
		clicks: Map<string, () => void>
		destroyed: boolean
		menu?: unknown
	})[] = []
	const host = {
		platform: 'win32',
		loadIcon: vi.fn(async () => 'icon' as unknown),
		makeTray: vi.fn(() => {
			const tray = {
				clicks: new Map<string, () => void>(),
				popUpContextMenu: vi.fn(),
				destroyed: false,
				menu: undefined as unknown,
				setToolTip: vi.fn(),
				setImage: vi.fn(),
				setContextMenu(menu: unknown) {
					tray.menu = menu
				},
				on(event: 'click' | 'double-click' | 'right-click', listener: () => void) {
					tray.clicks.set(event, listener)
				},
				destroy() {
					tray.destroyed = true
				},
			}
			trays.push(tray)
			return tray
		}),
		menu: vi.fn((template) => template),
		open: vi.fn(),
		quit: vi.fn(),
		record: vi.fn(),
		...over,
	} satisfies TrayHost
	return { host, trays, controller: new TrayController(host) }
}

describe('the tray', () => {
	it('shows an icon with Open and Quit, and a click opens a window', async () => {
		const { host, trays, controller } = setup()
		expect(controller.shown()).toBe(false)
		await controller.sync(true, 'System tray')
		expect(controller.shown()).toBe(true)
		const items = trays[0]?.menu as { label?: string; click?: () => void }[]
		expect(items.map((item) => item.label)).toEqual(['Open Namzu', undefined, 'Quit Namzu'])
		items[0]?.click?.()
		trays[0]?.clicks.get('click')?.()
		trays[0]?.clicks.get('double-click')?.()
		expect(host.open).toHaveBeenCalledTimes(3)
		items[2]?.click?.()
		expect(host.quit).toHaveBeenCalledTimes(1)
	})

	it('opens on macOS click and shows the menu on right click', async () => {
		const menu = [{ label: 'Open Namzu' }]
		const { host, trays, controller } = setup({ platform: 'darwin', menu: () => menu })
		await controller.sync(true, 'Menu bar')
		const tray = trays[0]
		expect(tray?.menu).toBeUndefined()
		tray?.clicks.get('click')?.()
		expect(host.open).toHaveBeenCalledOnce()
		tray?.clicks.get('right-click')?.()
		expect(tray?.popUpContextMenu).toHaveBeenCalledWith(menu)
	})

	it('reads Namzu in the tooltip, and the test profile when it has one', async () => {
		const plain = setup()
		await plain.controller.sync(true, 'System tray')
		expect(plain.trays[0]?.setToolTip).toHaveBeenCalledWith('Namzu')
		const test = setup({ title: 'Namzu (test: userdata)' })
		await test.controller.sync(true, 'System tray')
		expect(test.trays[0]?.setToolTip).toHaveBeenCalledWith('Namzu (test: userdata)')
	})

	it('draws one icon however often it is asked, and removes it when switched off', async () => {
		const { trays, controller } = setup()
		await controller.sync(true, 'System tray')
		await controller.sync(true, 'System tray')
		expect(trays).toHaveLength(1)
		await controller.sync(false, 'System tray')
		expect(trays[0]?.destroyed).toBe(true)
		expect(controller.shown()).toBe(false)
		await controller.sync(true, 'System tray')
		expect(trays).toHaveLength(2)
	})

	it('runs calls in the order they were made', async () => {
		const { trays, controller } = setup()
		void controller.sync(true, 'System tray')
		void controller.sync(false, 'System tray')
		await controller.settled()
		expect(trays[0]?.destroyed).toBe(true)
		expect(controller.shown()).toBe(false)
	})

	it('says why and does not claim to be shown when there is no icon', async () => {
		const { controller } = setup({ loadIcon: async () => undefined })
		await controller.sync(true, 'Menu bar')
		expect(controller.shown()).toBe(false)
		expect(controller.problem()).toBe(
			'Namzu could not find its icon for the menu bar, so closing the window still quits.',
		)
		await controller.sync(false, 'Menu bar')
		expect(controller.problem()).toBeUndefined()
	})

	it('draws the icon again for a theme change, and never before the tray is up', async () => {
		let n = 0
		const { host, trays, controller } = setup({ loadIcon: vi.fn(async () => `icon-${++n}`) })
		await controller.refreshIcon()
		expect(host.loadIcon).not.toHaveBeenCalled()
		await controller.sync(true, 'System tray')
		await controller.refreshIcon()
		expect(trays[0]?.setImage).toHaveBeenCalledWith('icon-2')
		expect(trays).toHaveLength(1)
	})

	it('keeps the old icon when the new one cannot be found, and shows no extension state', async () => {
		let first = true
		const { trays, controller } = setup({
			loadIcon: async () => {
				const was = first
				first = false
				return was ? 'icon' : undefined
			},
		})
		await controller.sync(true, 'System tray')
		await controller.refreshIcon()
		expect(trays[0]?.setImage).not.toHaveBeenCalled()
		const items = trays[0]?.menu as { label?: string }[]
		expect(items.map((i) => i.label)).toEqual(['Open Namzu', undefined, 'Quit Namzu'])
	})

	it('records a tray the system refused and keeps quitting on close', async () => {
		const failure = new Error('no tray here')
		const { host, controller } = setup({
			makeTray: () => {
				throw failure
			},
		})
		await controller.sync(true, 'System tray')
		expect(controller.shown()).toBe(false)
		expect(host.record).toHaveBeenCalledWith(failure)
		expect(controller.problem()).toContain('closing the window still quits')
	})
})

function windowStub(state: string) {
	return {
		isDestroyed: () => state === 'destroyed',
		isMinimized: () => state === 'minimised',
		restore: vi.fn(),
		show: vi.fn(),
		focus: vi.fn(),
	}
}

describe.each([
	...(['click', 'double-click', 'menu Open'] as const).map((event) => ({
		name: `tray ${event}`,
		trigger: async (open: () => void) => {
			const { trays, controller } = setup({ open })
			await controller.sync(true, 'System tray')
			const tray = trays[0]
			if (event === 'menu Open') {
				const items = tray?.menu as { click?: () => void }[]
				items[0]?.click?.()
			} else tray?.clicks.get(event)?.()
		},
	})),
	{
		name: 'second instance',
		trigger: (open: () => void) => secondInstance([], '--setup', vi.fn(), open),
	},
])('$name', ({ trigger }) => {
	it.each(['hidden', 'minimised', 'destroyed', 'absent'])('handles a %s window', async (state) => {
		const window = windowStub(state)
		const replacement = windowStub('hidden')
		const windows: [string, typeof window][] = state === 'absent' ? [] : [['saved', window]]
		const create = vi.fn(() => windows.splice(0, windows.length, ['saved', replacement]))
		const open = () => openMainWindow({ windows, pending: [], focusOrder: new Map(), create })

		await trigger(open)
		if (state === 'destroyed' || state === 'absent') {
			expect(create).toHaveBeenCalledOnce()
			expect(window.show).not.toHaveBeenCalled()
			await trigger(open)
			expect(create).toHaveBeenCalledOnce()
			expect(replacement.focus).toHaveBeenCalledOnce()
		} else {
			expect(create).not.toHaveBeenCalled()
			expect(window.show).toHaveBeenCalledOnce()
			expect(window.focus).toHaveBeenCalledOnce()
			expect(window.restore).toHaveBeenCalledTimes(state === 'minimised' ? 1 : 0)
		}
	})
})

it('uses the last focused window and skips a pending transfer destination', () => {
	const first = windowStub('hidden')
	const last = windowStub('hidden')
	const pending = windowStub('hidden')
	const windows: [string, typeof first][] = [
		['first', first],
		['last', last],
		['pending', pending],
	]
	const create = vi.fn()
	expect(
		openMainWindow({ windows, pending: ['pending'], focusOrder: new Map([['last', 1]]), create }),
	).toBe(last)
	expect(
		openMainWindow({
			windows,
			pending: ['pending'],
			focusOrder: new Map([['pending', 1]]),
			create,
		}),
	).toBe(first)
	expect(pending.show).not.toHaveBeenCalled()
})

it('continues setup and opens the window for a setup relaunch', () => {
	const continueSetup = vi.fn()
	const open = vi.fn()
	secondInstance(['--setup'], '--setup', continueSetup, open)
	expect(continueSetup).toHaveBeenCalledOnce()
	expect(open).toHaveBeenCalledOnce()
})
