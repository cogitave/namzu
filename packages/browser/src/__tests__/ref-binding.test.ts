import { describe, expect, it, vi } from 'vitest'
import { PlaywrightBrowserHost } from '../host.js'

const origin = 'https://shop.example.com'
const other = 'https://checkout.example.com'

function fixture() {
	const host = new PlaywrightBrowserHost({ sites: { [origin]: 'act', [other]: 'act' } })
	let url = `${origin}/items`
	const tab = { id: 't1', page: { url: () => url, isClosed: () => false }, mainFrameCommits: 0 }
	let active = tab
	let name = 'Add item'
	const internals = host as unknown as {
		activeTab(): Promise<typeof tab>
		settle(): Promise<{ quiet: boolean; waitedMs: number; capMs: number }>
		pageInfo(tab: typeof active): Promise<{ url: string; origin: string; tab: string }>
		readTree(): Promise<unknown>
		beginDocumentResponseChange(): Promise<undefined>
		finishDocumentResponseChange(): Promise<void>
		checkLanding(): void
		checkHuman(): Promise<void>
		perform(): Promise<void>
	}
	vi.spyOn(internals, 'activeTab').mockImplementation(async () => active)
	vi.spyOn(internals, 'settle').mockResolvedValue({ quiet: true, waitedMs: 0, capMs: 0 })
	vi.spyOn(internals, 'pageInfo').mockImplementation(async (current) => ({
		url,
		origin: new URL(url).origin,
		tab: current.id,
	}))
	vi.spyOn(internals, 'readTree').mockImplementation(async () => ({
		whole: {
			text: `- button "${name}" [ref=e1]`,
			refs: new Map([['e1', { role: 'button', name }]]),
		},
	}))
	vi.spyOn(internals, 'beginDocumentResponseChange').mockResolvedValue(undefined)
	vi.spyOn(internals, 'finishDocumentResponseChange').mockResolvedValue(undefined)
	vi.spyOn(internals, 'checkLanding').mockReturnValue(undefined)
	vi.spyOn(internals, 'checkHuman').mockResolvedValue(undefined)
	const dispatch = vi.spyOn(internals, 'perform').mockResolvedValue(undefined)
	return {
		host,
		dispatch,
		snapshot: () => host.observe({ action: 'snapshot' }),
		click: () => host.act({ action: 'click', ref: 'e1', origin }),
		rename: (next: string) => {
			name = next
		},
		move: (next: string) => {
			url = next
			tab.mainFrameCommits++
		},
		switchTab: () => {
			active = { ...tab, id: 't2' }
		},
	}
}

describe('refs shown to the model', () => {
	it('refuses all 50 reassigned refs without dispatching a click', async () => {
		const f = fixture()
		for (let i = 0; i < 50; i++) {
			f.rename(`Add item ${i}`)
			expect((await f.snapshot()).snapshot?.text).toContain(`Add item ${i}`)
			f.rename(`Delete item ${i}`)
			await expect(f.click()).rejects.toMatchObject({ code: 'browser_stale_ref', ref: 'e1' })
		}
		expect(f.dispatch).not.toHaveBeenCalled()
	})

	it('accepts the same role and name, including after an internal effect read', async () => {
		const f = fixture()
		await f.snapshot()
		await f.click()
		await f.click()
		expect(f.dispatch).toHaveBeenCalledTimes(2)
	})

	it('refuses a ref after a reload at the same address', async () => {
		const f = fixture()
		await f.snapshot()
		f.move(`${origin}/items`)
		await expect(f.click()).rejects.toMatchObject({ code: 'browser_stale_ref' })
		expect(f.dispatch).not.toHaveBeenCalled()
	})

	it('refuses a ref on a different tab with the same page and ref', async () => {
		const f = fixture()
		await f.snapshot()
		f.switchTab()
		await expect(f.click()).rejects.toMatchObject({ code: 'browser_stale_ref' })
		expect(f.dispatch).not.toHaveBeenCalled()
	})

	it('checks all refs before dispatching a multi-field action', async () => {
		const f = fixture()
		await f.snapshot()
		await expect(
			f.host.act({
				action: 'fill_form',
				origin,
				fields: [
					{ ref: 'e1', value: 'first' },
					{ ref: 'e2', value: 'second' },
				],
			}),
		).rejects.toMatchObject({ code: 'browser_stale_ref', ref: 'e2' })
		expect(f.dispatch).not.toHaveBeenCalled()
	})

	it('accepts a role and name target without a previously seen ref', async () => {
		const f = fixture()
		await f.host.act({ action: 'click', role: 'button', name: 'Add item', origin })
		expect(f.dispatch).toHaveBeenCalledTimes(1)
	})

	it('refuses a redirect even when both origins allow actions', async () => {
		const f = fixture()
		await f.snapshot()
		f.move(`${other}/items`)
		await expect(f.click()).rejects.toMatchObject({
			code: 'browser_origin_mismatch',
			expected: origin,
			actual: other,
		})
		expect(f.dispatch).not.toHaveBeenCalled()
	})
})
