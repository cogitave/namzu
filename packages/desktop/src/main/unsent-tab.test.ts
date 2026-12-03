import { describe, expect, it } from 'vitest'
import { unsentOfTab } from './unsent-tab.js'

const reads = (draft = '', files = 0) => ({
	draft: async () => draft,
	attachments: async () => new Array(files).fill({}),
})

describe('unsentOfTab', () => {
	it('answers gone, and reads nothing, for a tab the window no longer has', async () => {
		let read = 0
		const answer = await unsentOfTab('a', {
			holds: () => false,
			draft: async () => {
				read++
				return ''
			},
			attachments: async () => {
				read++
				return []
			},
		})
		expect(answer).toBe('gone')
		expect(read).toBe(0)
	})
	it('answers gone for something that is not a tab id', async () => {
		expect(await unsentOfTab(42, { holds: () => true, ...reads() })).toBe('gone')
	})
	it('answers empty when nothing is unsent', async () => {
		expect(await unsentOfTab('a', { holds: () => true, ...reads() })).toBe('empty')
	})
	it('answers unsent for a draft or attachments', async () => {
		expect(await unsentOfTab('a', { holds: () => true, ...reads('half a thought') })).toBe('unsent')
		expect(await unsentOfTab('a', { holds: () => true, ...reads('', 1) })).toBe('unsent')
	})
})
