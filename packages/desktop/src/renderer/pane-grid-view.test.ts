import { describe, expect, it, vi } from 'vitest'
import { focusGridPane } from './pane-grid-view.js'

function tile() {
	const child = {} as Element
	return { child, contains: (node: Element | null) => node === child, focus: vi.fn() }
}

function grid(...visible: ReturnType<typeof tile>[]): HTMLElement {
	return { querySelectorAll: () => visible } as unknown as HTMLElement
}

describe('pane grid focus', () => {
	it('follows the rendered grid order in both directions and wraps', () => {
		const files = tile()
		const terminal = tile()
		const browser = tile()
		const host = grid(files, terminal, browser)
		focusGridPane(host, 1, null)
		focusGridPane(host, 1, files.child)
		focusGridPane(host, -1, files.child)
		focusGridPane(host, 1, browser.child)
		expect(files.focus).toHaveBeenCalledTimes(2)
		expect(terminal.focus).toHaveBeenCalledOnce()
		expect(browser.focus).toHaveBeenCalledOnce()
	})

	it('skips closed or hidden tiles and stays on the only visible tile', () => {
		const files = tile()
		const terminal = tile()
		const browser = tile()
		expect(focusGridPane(grid(files, browser), 1, files.child)).toBe(true)
		expect(browser.focus).toHaveBeenCalledOnce()
		expect(terminal.focus).not.toHaveBeenCalled()
		expect(focusGridPane(grid(files), -1, files.child)).toBe(true)
		expect(files.focus).toHaveBeenCalledOnce()
		expect(focusGridPane(grid(), 1, null)).toBe(false)
	})
})
