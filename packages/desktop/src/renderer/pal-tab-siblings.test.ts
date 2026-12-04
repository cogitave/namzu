import { describe, expect, it } from 'vitest'
import { closableStaleTabs, retireStaleTabs, stalePalTabs } from './pal-tab-siblings.js'

const rows = [
	{ id: 'k1', palId: 'kiro' },
	{ id: 'k2', palId: 'kiro' },
	{ id: 'm1', palId: 'mira' },
	{ id: 'c1' },
]

describe('stalePalTabs', () => {
	it('lists the other tabs of the same Pal', () => {
		expect(stalePalTabs(rows[1] as never, ['k1', 'c1', 'm1', 'k2'], rows)).toEqual(['k1'])
	})
	it('leaves other Pals and ordinary conversations alone', () => {
		expect(stalePalTabs(rows[2] as never, ['k1', 'c1', 'm1'], rows)).toEqual([])
	})
	it('does nothing for an ordinary conversation', () => {
		expect(stalePalTabs(rows[3] as never, ['k1', 'c1'], rows)).toEqual([])
	})
})

describe('closableStaleTabs', () => {
	const reader = (drafts: Record<string, string>, files: Record<string, number> = {}) => ({
		draft: async (id: string) => drafts[id] ?? '',
		attachments: async (id: string) => new Array(files[id] ?? 0).fill({}),
	})
	it('closes tabs with nothing unsent', async () => {
		expect(await closableStaleTabs(['a', 'b'], reader({}))).toEqual(['a', 'b'])
	})
	it('keeps a tab with a draft or attachments', async () => {
		const closable = await closableStaleTabs(
			['a', 'b', 'c'],
			reader({ a: 'half a thought' }, { b: 1 }),
		)
		expect(closable).toEqual(['c'])
	})
	it('keeps a tab that cannot be read', async () => {
		const broken = {
			draft: async () => Promise.reject(new Error('x')),
			attachments: async () => [],
		}
		expect(await closableStaleTabs(['a'], broken)).toEqual([])
	})
})

/** A host that refuses a read for a tab that is no longer in the window, as the real one does. */
function strictHost(open: Set<string>) {
	const asked: string[] = []
	const refusals: string[] = []
	const read = async <T>(kind: string, id: string, value: T): Promise<T> => {
		asked.push(`${kind}:${id}`)
		await Promise.resolve()
		if (!open.has(id)) {
			refusals.push(`${kind}:${id}`)
			throw new Error('This conversation moved to another window. Open it there to continue.')
		}
		return value
	}
	return {
		asked,
		refusals,
		reader: {
			draft: (id: string) => read('draft', id, ''),
			attachments: (id: string) => read('attachments', id, [] as unknown[]),
		},
	}
}

describe('a stale tab closed by another flow', () => {
	it('is not asked about once the pane no longer holds it', async () => {
		const open = new Set(['a', 'b'])
		const host = strictHost(open)
		// The pane drops "a" while the reads for the first tab are in flight.
		const reader = {
			draft: host.reader.draft,
			attachments: async (id: string) => {
				if (id === 'b') open.delete('a')
				return host.reader.attachments(id)
			},
		}
		const closable = await closableStaleTabs(['b', 'a'], reader, (id) => open.has(id))
		expect(host.refusals).toEqual([])
		expect(closable).toEqual(['b'])
	})

	it('is left alone, with no refused read, when only the page still lists it', async () => {
		// The host dropped "a" (Ctrl+W, a move to another window); the page's copy has not caught up,
		// so `holds` still says yes. The host's own answer is what keeps the tab out of the list.
		const open = new Set(['b'])
		const host = strictHost(open)
		const reader = {
			...host.reader,
			unsent: async (id: string) => (open.has(id) ? ('empty' as const) : ('gone' as const)),
		}
		const closable = await closableStaleTabs(['a', 'b'], reader, () => true)
		expect(closable).toEqual(['b'])
		expect(host.asked).toEqual([])
		expect(host.refusals).toEqual([])
	})

	it('keeps a tab the host says holds something unsent, and one it cannot answer for', async () => {
		const reader = {
			draft: async () => '',
			attachments: async () => [],
			unsent: async (id: string) => {
				if (id === 'c') throw new Error('x')
				return id === 'a' ? ('unsent' as const) : ('empty' as const)
			},
		}
		expect(await closableStaleTabs(['a', 'b', 'c'], reader)).toEqual(['b'])
	})

	it('is retired by one flow only when two flows name it', async () => {
		const open = new Set(['old'])
		const host = strictHost(open)
		const closed: string[] = []
		const retiring = new Set<string>()
		const options = {
			stale: ['old'],
			reader: host.reader,
			retiring,
			holds: (id: string) => open.has(id),
			close: async (id: string) => {
				closed.push(id)
				open.delete(id)
			},
		}
		await Promise.all([retireStaleTabs(options), retireStaleTabs(options)])
		expect(closed).toEqual(['old'])
		// The second flow neither read nor closed the tab, so the host refused nothing.
		expect(host.refusals).toEqual([])
		expect(host.asked).toEqual(['draft:old', 'attachments:old'])
		await Promise.resolve()
		expect(retiring.size).toBe(0)
	})

	it('is left alone when it holds an unsent draft, and a failed close does not stop the rest', async () => {
		const open = new Set(['kept', 'x', 'y'])
		const closed: string[] = []
		await retireStaleTabs({
			stale: ['kept', 'x', 'y'],
			reader: {
				draft: async (id) => (id === 'kept' ? 'half a thought' : ''),
				attachments: async () => [],
			},
			retiring: new Set(),
			holds: (id) => open.has(id),
			close: async (id) => {
				closed.push(id)
				if (id === 'x') throw new Error('already closed')
			},
		})
		expect(closed).toEqual(['x', 'y'])
	})

	it('does not wait for a close to settle, and keeps the tab claimed until it has', async () => {
		const retiring = new Set<string>()
		let finish: () => void = () => undefined
		const closing = new Promise<void>((resolve) => {
			finish = resolve
		})
		await retireStaleTabs({
			stale: ['a'],
			reader: { draft: async () => '', attachments: async () => [] },
			retiring,
			holds: () => true,
			close: () => closing,
		})
		expect([...retiring]).toEqual(['a'])
		finish()
		await closing
		await Promise.resolve()
		expect(retiring.size).toBe(0)
	})

	it('waits for the closes to settle when asked to, and still claims the tab until then', async () => {
		const retiring = new Set<string>()
		let finish: () => void = () => undefined
		const closing = new Promise<void>((resolve) => {
			finish = resolve
		})
		let settled = false
		const retired = retireStaleTabs({
			stale: ['a'],
			reader: { draft: async () => '', attachments: async () => [] },
			retiring,
			holds: () => true,
			close: () => closing,
			settle: true,
		}).then(() => {
			settled = true
		})
		for (let turn = 0; turn < 5; turn++) await Promise.resolve()
		expect(settled).toBe(false)
		expect([...retiring]).toEqual(['a'])
		finish()
		await retired
		expect(settled).toBe(true)
		expect(retiring.size).toBe(0)
	})

	it('waits for a close another flow has in flight on the same tab when asked to settle', async () => {
		const retiring = new Set<string>()
		const inFlight = new Map<string, Promise<unknown>>()
		let finish: () => void = () => undefined
		const closing = new Promise<void>((resolve) => {
			finish = resolve
		})
		const base = {
			stale: ['a'],
			reader: { draft: async () => '', attachments: async () => [] },
			retiring,
			holds: () => true,
			inFlight,
		}
		const first = retireStaleTabs({ ...base, close: () => closing })
		for (let turn = 0; turn < 5; turn++) await Promise.resolve()
		let second = false
		const overlapping = retireStaleTabs({
			...base,
			close: async () => undefined,
			settle: true,
		}).then(() => {
			second = true
		})
		for (let turn = 0; turn < 5; turn++) await Promise.resolve()
		expect(second).toBe(false)
		finish()
		await Promise.all([first, overlapping])
		expect(second).toBe(true)
		expect(inFlight.size).toBe(0)
	})
})
