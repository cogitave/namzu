import { describe, expect, it } from 'vitest'
import { readLiveInputStatus } from './operator.js'

describe('readLiveInputStatus', () => {
	it('leaves out an input in a state a newer engine added, and ignores unknown keys', () => {
		const status = readLiveInputStatus({
			available: true,
			scopeId: 'scope',
			future: 1,
			inputs: [
				{ id: 'a', status: 'pending', extra: 1 },
				{ id: 'b', status: 'cancelled' },
				{ id: 'c', status: 'delivered' },
				{ status: 'pending' },
			],
		})
		expect(status).toEqual({
			available: true,
			scopeId: 'scope',
			inputs: [
				{ id: 'a', status: 'pending' },
				{ id: 'c', status: 'delivered' },
			],
		})
	})

	it('still refuses a reply that is not the status shape at all', () => {
		expect(() => readLiveInputStatus({ available: 'yes', inputs: [] })).toThrow()
		expect(() => readLiveInputStatus(null)).toThrow()
	})
})
