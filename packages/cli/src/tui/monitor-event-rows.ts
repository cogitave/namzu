import type { MonitorEvent } from '@namzu/sdk'
import { BACKGROUND_NOTE } from './tidy-tool-output.js'

/**
 * What the transcript says about a monitor's events.
 *
 * A monitor works while the turn is over, so without a row the watch looks
 * silent: the model is told a line printed and the person sees nothing until
 * the answer. Each event the model receives is one dim row, in the batches the
 * model reads them in, so what is drawn is what was said.
 */

/** Event rows drawn one by one for a monitor before the rest are folded. */
export const MONITOR_EVENT_ROWS_PER_MONITOR = 6
/** Lines of one batch drawn under its row; the rest are counted. */
export const MONITOR_EVENT_DETAIL_LINES = 3

export interface MonitorEventRow {
	/** `Monitor event: <first line> · <description>` */
	readonly text: string
	/** The rest of a batch, shortened to {@link MONITOR_EVENT_DETAIL_LINES}. */
	readonly detail?: readonly string[]
}

/** The note on a monitor's call row: how many events it has delivered so far. */
export function monitorRunningNote(delivered: number): string {
	if (delivered <= 0) return BACKGROUND_NOTE
	const events = `${delivered} ${delivered === 1 ? 'event' : 'events'}`
	return `Running in the background · ${events} (↓ to manage)`
}

/** The row for a monitor that has more to say than the transcript draws one by one. */
export function monitorFoldRow(description: string): MonitorEventRow {
	return {
		text: `Monitor events continue · ${description} · counted on its Monitor row, not drawn one by one`,
	}
}

function clean(text: string): string[] {
	return text
		.split('\n')
		.map((line) => line.replace(/\s+/gu, ' ').trim())
		.filter((line) => line.length > 0)
}

/**
 * One event as a row. The monitor's own housekeeping notices that end it
 * (expired, stopped for printing too much) are told by the end row, so they
 * are not drawn twice.
 */
export function monitorEventRow(
	event: Pick<MonitorEvent, 'kind' | 'text' | 'description'>,
): MonitorEventRow | undefined {
	const lines = clean(event.text)
	if (lines.length === 0) return undefined
	if (event.kind === 'notice' && lines[0]?.startsWith('[Monitor ')) return undefined
	const head = event.kind === 'notice' ? 'Monitor notice' : 'Monitor event'
	const first = (lines[0] ?? '').replace(/^\[(.*)\]$/u, '$1')
	const rest = lines.slice(1)
	const shown = rest.slice(0, MONITOR_EVENT_DETAIL_LINES)
	const hidden = rest.length - shown.length
	const detail =
		hidden > 0 ? [...shown, `… ${hidden} more ${hidden === 1 ? 'line' : 'lines'}`] : shown
	return {
		text: `${head}: ${first} · ${event.description}`,
		...(detail.length > 0 ? { detail } : {}),
	}
}

export interface MonitorEventTracker {
	/** What to draw for this event, and how many output events its monitor has delivered. */
	next(event: Pick<MonitorEvent, 'jobId' | 'kind' | 'text' | 'description'>): {
		readonly rows: readonly MonitorEventRow[]
		readonly delivered: number
	}
}

export function createMonitorEventTracker(): MonitorEventTracker {
	const counts = new Map<string, number>()
	return {
		next(event) {
			const before = counts.get(event.jobId) ?? 0
			const delivered = event.kind === 'output' ? before + 1 : before
			counts.set(event.jobId, delivered)
			const row = monitorEventRow(event)
			if (!row) return { rows: [], delivered }
			if (event.kind === 'output' && delivered > MONITOR_EVENT_ROWS_PER_MONITOR + 1) {
				return { rows: [], delivered }
			}
			if (event.kind === 'output' && delivered === MONITOR_EVENT_ROWS_PER_MONITOR + 1) {
				return { rows: [monitorFoldRow(event.description)], delivered }
			}
			return { rows: [row], delivered }
		},
	}
}
