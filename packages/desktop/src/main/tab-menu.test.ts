import { expect, it, vi } from 'vitest'
import { showTabsMenuItem, tabMenuItems } from './tab-menu.js'

it('lists Close tab, Next tab and Previous tab with their shortcuts', () => {
	const items = tabMenuItems('linux', () => {})
	expect(items.map(({ label, accelerator }) => [label, accelerator])).toEqual([
		['Close tab', 'CmdOrCtrl+W'],
		['Next tab', 'Ctrl+Tab'],
		['Previous tab', 'Ctrl+Shift+Tab'],
	])
})

it('asks the window to run the matching tab action', () => {
	const send = vi.fn()
	const [close, next, previous] = tabMenuItems('win32', send)
	close?.click()
	next?.click()
	previous?.click()
	expect(send.mock.calls).toEqual([['close'], ['next'], ['previous']])
})

it('lets the renderer handle shortcuts on every platform', () => {
	for (const platform of ['win32', 'linux'] as const)
		expect(tabMenuItems(platform, () => {}).every((item) => !item.registerAccelerator)).toBe(true)
	const [close] = tabMenuItems('darwin', () => {})
	expect(close).toMatchObject({ label: 'Close tab (Cmd+W)', registerAccelerator: false })
	expect(close?.accelerator).toBeUndefined()
})

it('offers a checkbox for the tab strip that reports the new state', () => {
	const change = vi.fn()
	const item = showTabsMenuItem(false, change)
	expect(item).toMatchObject({ label: 'Show conversation tabs', type: 'checkbox', checked: false })
	item.click({ checked: true })
	expect(change).toHaveBeenCalledWith(true)
})
