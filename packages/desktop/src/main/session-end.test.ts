import { expect, it, vi } from 'vitest'
import { createSessionEndFlush } from './session-end.js'

function setup() {
	const calls: string[] = []
	const stores = {
		flushSidebar: vi.fn(() => calls.push('sidebar')),
		flushViewState: vi.fn(() => calls.push('view state')),
		saveWindowBounds: vi.fn(() => calls.push('window bounds')),
		markCleanShutdown: vi.fn(() => calls.push('clean shutdown')),
		onError: vi.fn(),
	}
	return { calls, stores, flushForSessionEnd: createSessionEndFlush(stores) }
}

it('saves interface state before marking a clean shutdown, once per app run', () => {
	const { calls, stores, flushForSessionEnd } = setup()
	flushForSessionEnd()
	flushForSessionEnd()
	expect(calls).toEqual(['sidebar', 'view state', 'window bounds', 'clean shutdown'])
	expect(stores.onError).not.toHaveBeenCalled()
})

it.each(['flushSidebar', 'flushViewState', 'saveWindowBounds'] as const)(
	'still attempts the other saves and leaves the clean marker unset when %s throws',
	(save) => {
		const { stores, flushForSessionEnd } = setup()
		const failure = new Error('Could not save interface state.')
		stores[save].mockImplementation(() => {
			throw failure
		})
		flushForSessionEnd()
		flushForSessionEnd()
		expect(stores.flushSidebar).toHaveBeenCalledOnce()
		expect(stores.flushViewState).toHaveBeenCalledOnce()
		expect(stores.saveWindowBounds).toHaveBeenCalledOnce()
		expect(stores.markCleanShutdown).not.toHaveBeenCalled()
		expect(stores.onError).toHaveBeenCalledExactlyOnceWith(failure)
	},
)
