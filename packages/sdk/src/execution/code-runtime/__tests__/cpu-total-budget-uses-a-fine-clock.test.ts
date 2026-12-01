import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

import { QUICKJS_WORKER_SOURCE } from '../worker-program.js'

const requireFromSdk = createRequire(import.meta.url)

type Message = { kind: string; [key: string]: unknown }

/**
 * Runs the worker bootstrap in this thread with clocks the test owns. Time
 * moves only when the test says so: `Date.now()` ticks one whole millisecond
 * per event-loop turn (what a real wall clock does between slices), and
 * `performance.now()` advances a fixed step per read. Nothing here depends on
 * how fast the machine is.
 */
async function run(source: string, cpu: { sliceMs: number; totalMs: number }, turnCap: number) {
	const messages: Message[] = []
	let wallMs = 1_000_000
	let fineMs = 0
	let turns = 0
	const queue: Array<() => void> = []
	const parentPort = {
		postMessage: (message: Message) => messages.push(message),
		on: () => {},
	}
	const workerData = {
		source,
		corePath: requireFromSdk.resolve('quickjs-emscripten-core'),
		variantPath: requireFromSdk.resolve('@jitl/quickjs-wasmfile-release-sync'),
		limits: {
			memoryLimitBytes: 64 * 1024 * 1024,
			maxValueBytes: 1 << 20,
			maxHostCalls: 10,
			maxPendingHostCalls: 10,
		},
		maxOutputBytes: 1024,
		cpu,
		deadline: Number.MAX_SAFE_INTEGER,
	}
	const fakeRequire = (id: string) =>
		id === 'node:worker_threads' ? { parentPort, workerData } : requireFromSdk(id)
	const fakeDate = { now: () => wallMs }
	// 0.05 ms of CPU per read of the fine clock.
	const fakePerformance = {
		now: () => {
			fineMs += 0.05
			return fineMs
		},
	}
	const fakeSetImmediate = (fn: () => void) => {
		queue.push(fn)
	}
	new Function('require', 'Date', 'performance', 'setImmediate', 'Buffer', QUICKJS_WORKER_SOURCE)(
		fakeRequire,
		fakeDate,
		fakePerformance,
		fakeSetImmediate,
		Buffer,
	)
	// Drain event-loop turns. The cap is a count of turns, not time.
	while (
		turns < turnCap &&
		!messages.some((m) => ['done', 'error', 'timed-out'].includes(m.kind))
	) {
		await new Promise((resolve) => globalThis.setImmediate(resolve))
		const next = queue.shift()
		if (next) {
			turns++
			wallMs += 1
			next()
		}
	}
	return { messages, turns }
}

describe('the total CPU budget counts slices shorter than a millisecond', () => {
	it('stops a loop of microtasks once the slices add up to the total', async () => {
		const { messages, turns } = await run(
			'for (;;) { await Promise.resolve() }',
			{ sliceMs: 60_000, totalMs: 100 },
			3_000,
		)
		expect(messages.map((m) => m.kind)).toContain('timed-out')
		// 0.05 ms per clock read, a handful of reads per slice: well under the cap.
		expect(turns).toBeLessThan(3_000)
	})
})
