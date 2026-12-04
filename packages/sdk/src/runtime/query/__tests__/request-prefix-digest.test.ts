import { beforeEach, describe, expect, it } from 'vitest'

import { createRuntimeContextMessage } from '../../../types/message/index.js'
import type { Message } from '../../../types/message/index.js'
import { digestRequestPrefix, resetRequestPrefixDigests } from '../iteration/request-prefix.js'

const system = (content: string): Message => ({ role: 'system', content })
const user = (content: string): Message => ({ role: 'user', content })
const note = (content: string) => createRuntimeContextMessage(content, 'step-context')

function digest(
	messages: Message[],
	over: Partial<Parameters<typeof digestRequestPrefix>[0]> = {},
) {
	return digestRequestPrefix({
		conversation: 'c1',
		model: 'm',
		tools: [{ name: 'a' }],
		messages,
		wire: { cacheKey: true, sessionHeader: true },
		params: { effort: 'low' },
		...over,
	})
}

describe('the prefix digest of a request', () => {
	beforeEach(() => resetRequestPrefixDigests())

	it('has no comparison for the first request and keeps no content', () => {
		const first = digest([system('standing text'), user('a secret question')])
		expect(first.changed).toBeUndefined()
		expect(first.firstChangedItem).toBeUndefined()
		expect(first.cacheKey).toBe(true)
		expect(digest([system('s')], { wire: undefined }).cacheKey).toBeUndefined()
		expect(first.items).toHaveLength(6)
		expect(JSON.stringify(first)).not.toMatch(/secret|standing/)
	})

	it('says nothing moved when a request only adds to the end and drops its own notes', () => {
		digest([system('s'), user('q'), note('first note')])
		const next = digest([system('s'), user('q'), user('more'), note('second note')])
		expect(next.changed).toEqual([])
		expect(next.firstChangedItem).toBeUndefined()
	})

	it('names the first earlier message that was rewritten', () => {
		digest([system('s'), user('q1'), user('q2'), user('q3')])
		const next = digest([system('s'), user('q1'), user('q2 changed'), user('q3'), user('q4')])
		expect(next.firstChangedItem).toBe(1)
	})

	it('names what moved at the start', () => {
		digest([system('s'), user('q')])
		const next = digest([system('s2'), user('q')], {
			model: 'other',
			tools: [{ name: 'a' }, { name: 'b' }],
			params: { effort: 'high' },
		})
		expect(next.changed).toEqual(['model', 'tools', 'system', 'params'])
	})

	it('compares each conversation with its own earlier request', () => {
		digest([system('s'), user('q')], { conversation: 'one' })
		digest([system('t'), user('r')], { conversation: 'two' })
		const again = digest([system('s'), user('q'), user('more')], { conversation: 'one' })
		expect(again.changed).toEqual([])
		expect(again.firstChangedItem).toBeUndefined()
	})

	it('reports what the driver sent, so a dropped cache key reads as false and as a change', () => {
		digest([system('s'), user('q')])
		const next = digest([system('s'), user('q'), user('more')], {
			wire: { cacheKey: false, sessionHeader: true },
		})
		expect(next.cacheKey).toBe(false)
		expect(next.developerRefused).toBe(false)
		expect(next.changed).toEqual(['wire'])
	})

	it('reads a refused developer role as a change of the wire', () => {
		digest([system('s'), user('q')])
		const next = digest([system('s'), user('q'), user('more')], {
			wire: { cacheKey: true, sessionHeader: true, developerRefused: true },
		})
		expect(next.developerRefused).toBe(true)
		expect(next.changed).toEqual(['wire'])
	})

	it('does not move wire when a first developer item appears later in a healthy conversation', () => {
		// The digest never sees developer items; that the driver reports the same shape when
		// one first appears is covered in the subscription driver's shape-fallback test.
		digest([system('s'), user('q')])
		const next = digest([system('s'), user('q'), user('more')])
		expect(next.developerRefused).toBe(false)
		expect(next.changed).toEqual([])
	})
})
