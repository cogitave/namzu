import { describe, expect, it } from 'vitest'
import { createReplaceHold } from './replace-hold.js'

function rig() {
	const timers: Array<{ fn: () => void; cancelled: boolean }> = []
	const states: boolean[] = []
	const hold = createReplaceHold({
		onChange: (held) => states.push(held),
		after: (fn) => {
			const timer = { fn, cancelled: false }
			timers.push(timer)
			return () => {
				timer.cancelled = true
			}
		},
		limitMs: 1000,
	})
	const fire = (index: number) => {
		if (!timers[index]?.cancelled) timers[index]?.fn()
	}
	return { hold, states, fire, timers }
}

function deferred() {
	let finish: () => void = () => undefined
	const promise = new Promise<void>((resolve) => {
		finish = resolve
	})
	return { promise, finish }
}

const flush = async () => {
	for (let turn = 0; turn < 5; turn++) await Promise.resolve()
}

describe('the replacing hold', () => {
	it('opens only when no overlapping close is still pending', async () => {
		const { hold } = rig()
		const first = deferred()
		const second = deferred()
		hold.run(first.promise)
		hold.run(second.promise)
		first.finish()
		await flush()
		expect(hold.held()).toBe(true)
		second.finish()
		await flush()
		expect(hold.held()).toBe(false)
	})

	it('releases waiting callers when the last hold ends, and not before', async () => {
		const { hold } = rig()
		const done = deferred()
		hold.run(done.promise)
		let ready = false
		void hold.settled().then(() => {
			ready = true
		})
		await flush()
		expect(ready).toBe(false)
		done.finish()
		await flush()
		expect(ready).toBe(true)
		await expect(hold.settled()).resolves.toBeUndefined()
	})

	it('ends a close that never settles when its time limit passes', () => {
		const { hold, fire } = rig()
		hold.run(new Promise<void>(() => undefined))
		expect(hold.held()).toBe(true)
		fire(0)
		expect(hold.held()).toBe(false)
	})

	it('treats a failed close as settled', async () => {
		const { hold } = rig()
		hold.run(Promise.reject(new Error('refused')))
		await flush()
		expect(hold.held()).toBe(false)
	})

	it('release ends every hold, cancels the timers and wakes waiters', async () => {
		const { hold, timers } = rig()
		hold.run(new Promise<void>(() => undefined))
		hold.run(new Promise<void>(() => undefined))
		let ready = false
		void hold.settled().then(() => {
			ready = true
		})
		hold.release()
		await flush()
		expect(hold.held()).toBe(false)
		expect(ready).toBe(true)
		expect(timers.every((timer) => timer.cancelled)).toBe(true)
	})

	it('reports each change once and ignores a hold that already ended', async () => {
		const { hold, states, fire } = rig()
		const done = deferred()
		hold.run(done.promise)
		done.finish()
		await flush()
		fire(0)
		expect(states).toEqual([true, false])
	})
})
