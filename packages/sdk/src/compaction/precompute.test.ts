import { describe, expect, it } from 'vitest'

import type { Message } from '../types/message/index.js'
import {
	type PrecomputeEntry,
	PrecomputeStore,
	armUsage,
	assessPrepared,
	messageDigest,
	sameMessage,
} from './precompute.js'

const msg = (text: string, id?: string): Message =>
	({ role: 'user', content: text, timestamp: 1, ...(id ? { id } : {}) }) as Message
const system = { role: 'system', content: 's', timestamp: 1 } as Message

function entry(covered: Message[], over: Partial<PrecomputeEntry> = {}): PrecomputeEntry {
	return {
		status: 'ready',
		source: 'estimate',
		covered,
		coveredDigests: covered.map(messageDigest),
		prompt: undefined,
		controller: new AbortController(),
		done: Promise.resolve(),
		summary: 'S',
		spend: [],
		...over,
	}
}

const fits = { tokensAfterSwap: () => 10, limitTokens: 100, hookInstructions: undefined }

describe('armUsage', () => {
	it('is the share of the window at which a summary starts, never past the trigger', () => {
		expect(armUsage(0.9, 0.2)).toBeCloseTo(0.8)
		expect(armUsage(0.6, 0.2)).toBe(0.6)
		expect(armUsage(0.9, 0)).toBe(0.9)
	})
})

describe('sameMessage', () => {
	it('matches an object, or a copy that kept the recorded id', () => {
		const a = msg('a', 'x')
		expect(sameMessage(a, a)).toBe(true)
		expect(sameMessage(a, { ...a, content: 'edited' } as Message)).toBe(true)
		expect(sameMessage(a, msg('a'))).toBe(false)
		expect(sameMessage(undefined, a)).toBe(false)
	})
})

describe('assessPrepared', () => {
	const [a, b, c, d] = [msg('a'), msg('b'), msg('c'), msg('d')] as [
		Message,
		Message,
		Message,
		Message,
	]

	it('accepts a run still in place and cuts just past it', () => {
		const result = assessPrepared(entry([a, b]), [system, a, b, c, d], { floorLength: 1, ...fits })
		expect(result).toEqual({ ok: true, keepStart: 3 })
	})

	it('names why it refuses', () => {
		const run = (e: PrecomputeEntry, live: Message[], over = {}) =>
			assessPrepared(e, live, { floorLength: 1, ...fits, ...over })
		expect(run(entry([a, b]), [system, c, d])).toEqual({ ok: false, reason: 'boundary_missing' })
		expect(run(entry([a, b]), [system, c, a, b])).toEqual({ ok: false, reason: 'covered_changed' })
		expect(run(entry([a, b]), [system, a, c, b])).toEqual({ ok: false, reason: 'covered_changed' })
		expect(run(entry([a, b], { hookInstructions: 'keep x' }), [system, a, b, c])).toEqual({
			ok: false,
			reason: 'hook_rewrite',
		})
		expect(run(entry([a, b]), [system, a, b, c], { tokensAfterSwap: () => 100 })).toEqual({
			ok: false,
			reason: 'would_not_fit',
		})
		expect(run(entry([a], { status: 'failed' }), [system, a, c])).toEqual({
			ok: false,
			reason: 'summary_failed',
		})
	})
})

describe('a covered message that changed since the summary read it', () => {
	const run = (e: PrecomputeEntry, live: Message[], over = {}) =>
		assessPrepared(e, live, { floorLength: 1, ...fits, ...over })
	const assistant = (text: string, id?: string): Message =>
		({ role: 'assistant', content: text, timestamp: 1, ...(id ? { id } : {}) }) as Message
	const tool = (text: string, id: string): Message =>
		({ role: 'tool', content: text, toolCallId: 't', timestamp: 1, id }) as Message

	it('refuses a message edited in place under the same id', () => {
		const a = msg('a', 'x')
		const b = msg('b', 'y')
		const e = entry([a, b])
		expect(run(e, [system, a, b, msg('c')])).toEqual({ ok: true, keepStart: 3 })
		// A copy that kept the id and changed its text: same message by id, not by content.
		expect(run(e, [system, { ...a, content: 'edited' } as Message, b])).toEqual({
			ok: false,
			reason: 'covered_changed',
		})
		// The very object, changed after the summary read it.
		const mutable = msg('m', 'z')
		const armed = entry([mutable])
		;(mutable as { content: string }).content = 'changed after'
		expect(run(armed, [system, mutable])).toEqual({ ok: false, reason: 'covered_changed' })
	})

	it('digests a message by what it says, not by the order its keys were built in', () => {
		const one = { role: 'user', content: 'x', timestamp: 1, id: 'i' } as Message
		const two = { id: 'i', timestamp: 1, content: 'x', role: 'user' } as Message
		expect(messageDigest(one)).toBe(messageDigest(two))
		expect(messageDigest(one)).not.toBe(messageDigest({ ...one, content: 'y' } as Message))
	})

	it('refuses an assistant reply the summary never saw among what it covers', () => {
		const [u1, a1, u2] = [msg('u1', 'u1'), assistant('a1', 'a1'), msg('u2', 'u2')] as [
			Message,
			Message,
			Message,
		]
		const unseen = assistant('late reply', 'late')
		expect(run(entry([u1, a1, u2]), [system, u1, a1, unseen, u2])).toEqual({
			ok: false,
			reason: 'unseen_reply',
		})
	})

	it('refuses when the model now serving has another window', () => {
		const a = msg('a', 'x')
		const e = entry([a], { windowTokens: 200_000 })
		expect(run(e, [system, a, msg('c')], { windowTokens: 200_000 })).toEqual({
			ok: true,
			keepStart: 2,
		})
		expect(run(e, [system, a, msg('c')], { windowTokens: 1_000_000 })).toEqual({
			ok: false,
			reason: 'window_changed',
		})
		// A host that does not say what the window is now cannot contradict the summary.
		expect(run(e, [system, a, msg('c')])).toEqual({ ok: true, keepStart: 2 })
	})

	it('names withdrawn memory and withdrawn tool results', () => {
		const memory = {
			role: 'user',
			content: 'memory\nrecalled text',
			timestamp: 1,
			id: 'mem',
			source: { type: 'runtime-context', kind: 'turn-context', key: 'memory' },
		} as unknown as Message
		const a = msg('a', 'a')
		const result = tool('output', 'res')
		expect(run(entry([memory, a]), [system, a])).toEqual({
			ok: false,
			reason: 'memory_withdrawn',
		})
		expect(
			run(entry([a, result]), [system, a, { ...result, content: '[cleared]' } as Message]),
		).toEqual({
			ok: false,
			reason: 'tool_results_withdrawn',
		})
		expect(run(entry([a, result]), [system, a])).toEqual({
			ok: false,
			reason: 'tool_results_withdrawn',
		})
	})
})

describe('PrecomputeStore', () => {
	it('allows one entry, stops after three failures and vetoes a failed prompt', async () => {
		const store = new PrecomputeStore()
		const p = msg('p')
		expect(store.canArm(p)).toBe(true)
		const e = entry([])
		store.set(e)
		expect(store.canArm(p)).toBe(false)
		store.clear(e)
		store.countFailure(p)
		expect(store.canArm(p)).toBe(false)
		expect(store.canArm(msg('next'))).toBe(true)
		store.countFailure(undefined)
		store.countFailure(undefined)
		expect(store.canArm(msg('later'))).toBe(false)
		store.countSuccess()
		expect(store.canArm(p)).toBe(true)
	})

	it('cancel stops the entry in flight and waits for it', async () => {
		const store = new PrecomputeStore()
		const controller = new AbortController()
		const e = entry([], {
			status: 'pending',
			controller,
			done: new Promise<void>((resolve) =>
				controller.signal.addEventListener('abort', () => resolve()),
			),
		})
		store.set(e)
		await store.cancel()
		expect(controller.signal.aborted).toBe(true)
		expect(store.entry).toBeUndefined()
	})

	it('cancel hands back what the stopped summary spent, so the caller can book it', async () => {
		const store = new PrecomputeStore()
		const usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 } as never
		const e = entry([], { spend: [{ usage, route: { providerId: 'p', model: 'm' } }] })
		store.set(e)
		expect(await store.cancel()).toEqual([{ usage, route: { providerId: 'p', model: 'm' } }])
		expect(e.spend).toEqual([])
		expect(await store.cancel()).toEqual([])
	})

	it('spend nobody booked is kept, taken once and never evicts the store', () => {
		const store = new PrecomputeStore()
		const item = { usage: {} as never, route: { providerId: 'p', model: 'm' } }
		expect(store.holdsSpend()).toBe(false)
		store.addUnbooked([item])
		const left = entry([], { spend: [item] })
		store.set(left)
		expect(store.holdsSpend()).toBe(true)
		expect(store.takeSpend()).toEqual([item, item])
		expect(store.holdsSpend()).toBe(false)
		expect(store.takeSpend()).toEqual([])
		expect(store.entry).toBe(left)
	})
})
