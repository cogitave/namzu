import { describe, expect, it } from 'vitest'

import type { Message } from '../types/message/index.js'
import {
	type PrecomputeEntry,
	PrecomputeStore,
	armUsage,
	assessPrepared,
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
})
