import { describe, expect, it } from 'vitest'

import {
	MONITOR_EVENT_DETAIL_LINES,
	MONITOR_EVENT_ROWS_PER_MONITOR,
	createMonitorEventTracker,
	monitorEventRow,
	monitorRunningNote,
} from '../monitor-event-rows.js'
import { BACKGROUND_NOTE } from '../tidy-tool-output.js'

const base = { jobId: 'b1', description: 'the server log' }

describe('the transcript row for what a monitor said', () => {
	it('is one dim line: what was said, then which watch said it', () => {
		expect(monitorEventRow({ ...base, kind: 'output', text: 'READY: ready on 8765' })).toEqual({
			text: 'Monitor event: READY: ready on 8765 · the server log',
		})
	})

	it('shows the first line of a batch and a few more under it, counting the rest', () => {
		const lines = Array.from({ length: 8 }, (_, i) => `line ${i + 1}`)
		const row = monitorEventRow({ ...base, kind: 'output', text: lines.join('\n') })
		expect(row?.text).toBe('Monitor event: line 1 · the server log')
		expect(row?.detail).toEqual([
			...lines.slice(1, 1 + MONITOR_EVENT_DETAIL_LINES),
			`… ${7 - MONITOR_EVENT_DETAIL_LINES} more lines`,
		])
	})

	it('draws nothing for an empty batch, and not the notices that end a watch (the end row says it)', () => {
		expect(monitorEventRow({ ...base, kind: 'output', text: '  \n ' })).toBeUndefined()
		expect(
			monitorEventRow({ ...base, kind: 'notice', text: '[Monitor stopped: it ran out of time]' }),
		).toBeUndefined()
	})

	it("calls the monitor's own other notices a notice", () => {
		expect(
			monitorEventRow({ ...base, kind: 'notice', text: '[3 events suppressed — rate too high]' })
				?.text,
		).toBe('Monitor notice: 3 events suppressed — rate too high · the server log')
	})
})

describe('a run of events from one monitor', () => {
	it('is drawn one by one, then folded into one row, and counted for the Monitor row', () => {
		const tracker = createMonitorEventTracker()
		const drawn: string[] = []
		let delivered = 0
		for (let i = 1; i <= MONITOR_EVENT_ROWS_PER_MONITOR + 4; i++) {
			const step = tracker.next({ ...base, kind: 'output', text: `tick ${i}` })
			delivered = step.delivered
			drawn.push(...step.rows.map((row) => row.text))
		}
		expect(delivered).toBe(MONITOR_EVENT_ROWS_PER_MONITOR + 4)
		// Six events, the fold row, and nothing for the four after it.
		expect(drawn).toHaveLength(MONITOR_EVENT_ROWS_PER_MONITOR + 1)
		expect(drawn[MONITOR_EVENT_ROWS_PER_MONITOR - 1]).toBe(
			`Monitor event: tick ${MONITOR_EVENT_ROWS_PER_MONITOR} · the server log`,
		)
		expect(drawn.at(-1)).toBe(
			'Monitor events continue · the server log · counted on its Monitor row, not drawn one by one',
		)
	})

	it('counts each monitor on its own, and a notice does not count as an event', () => {
		const tracker = createMonitorEventTracker()
		tracker.next({ ...base, kind: 'output', text: 'a' })
		expect(tracker.next({ ...base, kind: 'notice', text: 'a notice' }).delivered).toBe(1)
		expect(tracker.next({ ...base, jobId: 'b2', kind: 'output', text: 'x' }).delivered).toBe(1)
	})

	it('puts the count on the Monitor(...) row, and the plain note before any', () => {
		expect(monitorRunningNote(0)).toBe(BACKGROUND_NOTE)
		expect(monitorRunningNote(1)).toBe('Running in the background · 1 event (↓ to manage)')
		expect(monitorRunningNote(5)).toBe('Running in the background · 5 events (↓ to manage)')
	})
})
