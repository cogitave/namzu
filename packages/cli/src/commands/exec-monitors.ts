/**
 * A headless run and the background work its model started.
 *
 * A monitor watches, and a background command runs, while the model works; the
 * model may finish its turn with either still going. In the terminal the person
 * is there and the session wakes on the next event; a single-shot run has nobody
 * to wake it, so it would exit and the session close would stop the work before
 * it reported anything. This waits instead: while the session owns a running
 * command or monitor it waits for one to speak or end (the registry tells it,
 * nothing is polled), hands the model what arrived as one message, and lets it
 * report. A stop nobody should wake for does not start a reporting turn.
 *
 * The wait has one ceiling for the whole run ({@link EXEC_BACKGROUND_WAIT_CEILING_MS}
 * by default, `NAMZU_PRINT_BG_WAIT_CEILING_MS` to change it, `0` for none). At the
 * ceiling the jobs still running are stopped and the person is told once.
 */

import { createRuntimeContextMessage } from '@namzu/sdk'
import type { RuntimeContextOrigin, UserMessage } from '@namzu/sdk'

import { formatDuration } from '../integrations/workflows/notice.js'
import type { SessionMonitors } from '../tui/agent.js'

/**
 * How long a single-shot run waits for background work after its last turn, in
 * total. It is also the longest a single `monitor` may watch in such a run (the
 * kernel's own cap is 30 minutes), so there is one rule, not two.
 */
export const EXEC_BACKGROUND_WAIT_CEILING_MS = 600_000

/**
 * The ceiling from `NAMZU_PRINT_BG_WAIT_CEILING_MS`: a whole number of
 * milliseconds, `0` for no ceiling. Anything else (not a number, negative,
 * fractional) is ignored and the default applies.
 */
export function backgroundWaitCeilingMs(env: NodeJS.ProcessEnv = process.env): number {
	const raw = env.NAMZU_PRINT_BG_WAIT_CEILING_MS?.trim()
	if (raw === undefined || !/^\d+$/.test(raw)) return EXEC_BACKGROUND_WAIT_CEILING_MS
	const value = Number(raw)
	return Number.isSafeInteger(value) ? value : EXEC_BACKGROUND_WAIT_CEILING_MS
}

/** How the wait for background work ended; absent from a run that never waited. */
export type BackgroundWaitOutcome = 'finished' | 'ceiling' | 'interrupted'

export interface MonitorWatch {
	/**
	 * Resolves with the text of what the background work said since the last
	 * report, or `undefined` when none is left running and nothing is waiting.
	 * `signal` ends the wait for a signal the process received.
	 */
	report(options: { readonly signal: AbortSignal }): Promise<string | undefined>
	/** The typed origins of the text the last {@link report} returned: which jobs it speaks for. */
	readonly lastOrigins: readonly RuntimeContextOrigin[]
	/** How the wait ended, once the run has waited for something that was still running. */
	readonly outcome: BackgroundWaitOutcome | undefined
}

export interface WatchOptions {
	/** The run's one ceiling in milliseconds; `0` or absent waits with no limit. */
	readonly ceilingMs?: number
	/** Tells the person the ceiling was reached. */
	readonly onCeiling?: (line: string) => void
}

export function ceilingLine(
	waitedMs: number,
	counts: { readonly commands: number; readonly monitors: number },
): string {
	return `Background work still running ${formatDuration(waitedMs)} after the last turn (${counts.commands} commands, ${counts.monitors} monitors); stopping it. Set NAMZU_PRINT_BG_WAIT_CEILING_MS=0 to wait with no limit.`
}

export function watchMonitors(
	monitors: SessionMonitors | undefined,
	options: WatchOptions = {},
): MonitorWatch | undefined {
	if (!monitors) return undefined
	const ceilingMs = options.ceilingMs ?? 0
	let waitedMs = 0
	let waited = false
	let outcome: BackgroundWaitOutcome | undefined
	const watch: { lastOrigins: readonly RuntimeContextOrigin[] } & Omit<
		MonitorWatch,
		'lastOrigins'
	> = {
		lastOrigins: [],
		get outcome() {
			return outcome
		},
		async report({ signal }) {
			while (!signal.aborted) {
				// Only something wake-worthy costs a reporting turn. A stop the
				// operator asked for is nothing to report on its own: it stays
				// pending and rides with the next real report, or is dropped with
				// the session when no job is left to speak.
				if (monitors.wakes()) {
					const taken = monitors.take()
					watch.lastOrigins = taken.origins ?? []
					return taken.text
				}
				const running = monitors.jobs()
				if (running.commands + running.monitors === 0) {
					if (waited) outcome = 'finished'
					return undefined
				}
				waited = true
				const startedAt = Date.now()
				const timedOut = await new Promise<boolean>((resolve) => {
					let timer: ReturnType<typeof setTimeout> | undefined
					const done = (late: boolean): void => {
						off()
						if (timer) clearTimeout(timer)
						signal.removeEventListener('abort', onAbort)
						resolve(late)
					}
					const onAbort = (): void => done(false)
					// Subscribed in the same tick as the checks above, so an event
					// that lands between them cannot be missed.
					const off = monitors.onChange(() => done(false))
					signal.addEventListener('abort', onAbort, { once: true })
					if (ceilingMs > 0) {
						timer = setTimeout(() => done(true), Math.max(0, ceilingMs - waitedMs))
					}
				})
				waitedMs += Date.now() - startedAt
				if (timedOut) {
					// Counted before the stop, which empties the registry's running list.
					const counts = monitors.jobs()
					await monitors.stopRunning()
					options.onCeiling?.(ceilingLine(ceilingMs, counts))
					outcome = 'ceiling'
					return undefined
				}
			}
			if (waited) outcome = 'interrupted'
			return undefined
		},
	}
	return watch
}

/**
 * What the monitors said and what background commands ended, as the model
 * receives it: runtime context, not something typed. The origins go in the
 * session log beside the text.
 */
export function monitorReportMessage(
	text: string,
	origins: readonly RuntimeContextOrigin[] = [],
): UserMessage {
	return createRuntimeContextMessage(text, 'job-exit', origins)
}
