import { afterEach, describe, expect, it, vi } from 'vitest'

import { createMonitorInbox } from '../../integrations/monitors/inbox.js'
import type { SessionMonitors } from '../../tui/agent.js'
import {
	EXEC_BACKGROUND_WAIT_CEILING_MS,
	backgroundWaitCeilingMs,
	ceilingLine,
	monitorReportMessage,
	watchMonitors,
} from '../exec-monitors.js'

function monitors(running: { count: number; commands?: number; stopped?: number }): {
	session: SessionMonitors
	inbox: ReturnType<typeof createMonitorInbox>
} {
	const inbox = createMonitorInbox()
	const session: SessionMonitors = {
		addEvent: (e) => inbox.addEvent(e),
		addEnd: (j, s) => inbox.addEnd(j, s),
		addExit: (j, o) => inbox.addExit(j, o),
		acknowledge: (ids) => inbox.acknowledge(ids),
		peek: () => inbox.peek(),
		take: () => inbox.take(),
		wakes: () => inbox.wakes(),
		get size() {
			return inbox.size
		},
		onChange: (l) => inbox.onChange(l),
		jobs: () => ({ commands: running.commands ?? 0, monitors: running.count }),
		stopRunning: async () => {
			running.count = 0
			if (running.commands) running.commands = 0
			running.stopped = (running.stopped ?? 0) + 1
		},
		stats: () => ({ stdoutChars: 0 }),
	}
	return { session, inbox }
}

const stoppedEnd = {
	id: 'b1',
	owner: 's',
	command: 'tail -f log',
	status: 'killed' as const,
	stopReason: 'stopped' as const,
	startedAt: 0,
	kind: 'monitor' as const,
	description: 'errors',
}

const event = {
	id: 'b1:1',
	jobId: 'b1',
	owner: 's',
	description: 'errors',
	kind: 'output' as const,
	text: 'FAILED',
	at: 1,
	command: 'tail -f log',
}

describe('the single-shot run and its monitors', () => {
	it('has nothing to wait for when no monitor is running and nothing is pending', async () => {
		const { session } = monitors({ count: 0 })
		const report = await watchMonitors(session)?.report({
			signal: new AbortController().signal,
		})
		expect(report).toBeUndefined()
	})

	it('waits for a running monitor to speak, reports it, then ends when none is left', async () => {
		const running = { count: 1 }
		const { session, inbox } = monitors(running)
		const watch = watchMonitors(session)
		const signal = new AbortController().signal
		const first = watch?.report({ signal })
		// Nothing has arrived; the report is still waiting on the registry, not a timer.
		inbox.addEvent(event)
		expect(await first).toContain('Monitor event: "errors"')
		// Delivered once: the monitor then ends with nothing more to say.
		const second = watch?.report({ signal })
		running.count = 0
		inbox.addEnd(
			{
				id: 'b1',
				owner: 's',
				command: 'tail -f log',
				status: 'exited',
				startedAt: 0,
				exitCode: 0,
				kind: 'monitor',
				description: 'errors',
			},
			{ stdoutChars: 6 },
		)
		expect(await second).toContain('stream ended')
		expect(await watch?.report({ signal })).toBeUndefined()
	})

	it('does not report an event the kernel already put in front of the model', async () => {
		const { session, inbox } = monitors({ count: 0 })
		inbox.addEvent(event)
		session.acknowledge([event.id])
		expect(
			await watchMonitors(session)?.report({
				signal: new AbortController().signal,
			}),
		).toBeUndefined()
	})

	it('stops waiting when the process is told to stop', async () => {
		const { session } = monitors({ count: 1 })
		const abort = new AbortController()
		const pending = watchMonitors(session)?.report({ signal: abort.signal })
		abort.abort()
		expect(await pending).toBeUndefined()
	})

	it('does not spend a reporting turn on a stop the operator asked for', async () => {
		const { session, inbox } = monitors({ count: 0 })
		inbox.addEnd(stoppedEnd, { stdoutChars: 0 })
		expect(inbox.size).toBe(1)
		expect(inbox.wakes()).toBe(false)
		expect(
			await watchMonitors(session)?.report({ signal: new AbortController().signal }),
		).toBeUndefined()
		// Not taken: it is told with the next turn, never lost.
		expect(inbox.size).toBe(1)
	})

	it('keeps waiting past a stop, and hands it over with the next real report', async () => {
		const running = { count: 1 }
		const { session, inbox } = monitors(running)
		inbox.addEnd(stoppedEnd, { stdoutChars: 0 })
		const pending = watchMonitors(session)?.report({ signal: new AbortController().signal })
		inbox.addEvent({ ...event, jobId: 'b2', id: 'b2:1', text: 'BOOM' })
		const report = await pending
		expect(report).toContain('BOOM')
		expect(report).toContain('stopped')
		expect(inbox.size).toBe(0)
	})
})

describe('the single-shot run and a background command that ended', () => {
	const exited = {
		id: 'b2',
		owner: 's',
		command: 'sh ./build.sh',
		status: 'exited' as const,
		exitCode: 0,
		startedAt: 0,
		exitedAt: 3000,
	}

	it('reports an exit that is pending, with its typed origin, without waiting on a command still running', async () => {
		// No monitor runs, so the run does not wait: only what already ended is reported.
		const { session, inbox } = monitors({ count: 0 })
		const watch = watchMonitors(session)
		const signal = new AbortController().signal
		expect(await watch?.report({ signal })).toBeUndefined()
		inbox.addExit(exited)
		const text = await watch?.report({ signal })
		expect(text).toContain('Background job b2 (sh ./build.sh) exited with code 0')
		expect(watch?.lastOrigins).toEqual([{ kind: 'job-exit', jobIds: ['b2'] }])
		const message = monitorReportMessage(text ?? '', watch?.lastOrigins)
		expect(message.source).toMatchObject({
			type: 'runtime-context',
			kind: 'job-exit',
			origins: [{ kind: 'job-exit', jobIds: ['b2'] }],
		})
	})

	it('does not start a reporting turn for a stop nobody asked to hear about', async () => {
		const { session, inbox } = monitors({ count: 0 })
		inbox.addExit({ ...exited, status: 'killed', exitCode: undefined })
		expect(
			await watchMonitors(session)?.report({ signal: new AbortController().signal }),
		).toBeUndefined()
	})
})

describe('the single-shot run and a background command still running', () => {
	afterEach(() => {
		vi.useRealTimers()
	})
	const exited = {
		id: 'b2',
		owner: 's',
		command: 'sh ./build.sh',
		status: 'exited' as const,
		exitCode: 0,
		startedAt: 0,
		exitedAt: 3000,
	}

	it('waits for a command that exits after the last turn and reports it as one more turn', async () => {
		const running = { count: 0, commands: 1 }
		const { session, inbox } = monitors(running)
		const watch = watchMonitors(session, { ceilingMs: 600_000 })
		const signal = new AbortController().signal
		const first = watch?.report({ signal })
		running.commands = 0
		inbox.addExit(exited)
		expect(await first).toContain('Background job b2 (sh ./build.sh) exited with code 0')
		expect(await watch?.report({ signal })).toBeUndefined()
		expect(watch?.outcome).toBe('finished')
	})

	it('stops what is left at the ceiling and says so once', async () => {
		vi.useFakeTimers()
		const running = { count: 2, commands: 1, stopped: 0 }
		const { session } = monitors(running)
		const lines: string[] = []
		const watch = watchMonitors(session, { ceilingMs: 600_000, onCeiling: (l) => lines.push(l) })
		const pending = watch?.report({ signal: new AbortController().signal })
		await vi.advanceTimersByTimeAsync(599_999)
		expect(lines).toEqual([])
		await vi.advanceTimersByTimeAsync(1)
		expect(await pending).toBeUndefined()
		expect(running.stopped).toBe(1)
		expect(lines).toEqual([
			'Background work still running 10m 0s after the last turn (1 commands, 2 monitors); stopping it. Set NAMZU_PRINT_BG_WAIT_CEILING_MS=0 to wait with no limit.',
		])
		expect(watch?.outcome).toBe('ceiling')
	})

	it('shares one ceiling across the reports of a run', async () => {
		vi.useFakeTimers()
		const running = { count: 0, commands: 1, stopped: 0 }
		const { session, inbox } = monitors(running)
		const lines: string[] = []
		const watch = watchMonitors(session, { ceilingMs: 1000, onCeiling: (l) => lines.push(l) })
		const signal = new AbortController().signal
		const first = watch?.report({ signal })
		await vi.advanceTimersByTimeAsync(600)
		inbox.addExit(exited)
		await first
		const second = watch?.report({ signal })
		await vi.advanceTimersByTimeAsync(399)
		expect(lines).toEqual([])
		await vi.advanceTimersByTimeAsync(1)
		await second
		expect(lines).toHaveLength(1)
	})

	it('waits with no ceiling when it is 0', async () => {
		vi.useFakeTimers()
		const running = { count: 0, commands: 1, stopped: 0 }
		const { session, inbox } = monitors(running)
		const lines: string[] = []
		const watch = watchMonitors(session, { ceilingMs: 0, onCeiling: (l) => lines.push(l) })
		const pending = watch?.report({ signal: new AbortController().signal })
		await vi.advanceTimersByTimeAsync(24 * 3_600_000)
		expect(running.stopped).toBe(0)
		expect(lines).toEqual([])
		running.commands = 0
		inbox.addExit(exited)
		expect(await pending).toContain('exited with code 0')
	})

	it('does not hold the run for a job the person stopped', async () => {
		const running = { count: 0, commands: 1 }
		const { session, inbox } = monitors(running)
		const watch = watchMonitors(session, { ceilingMs: 600_000 })
		const pending = watch?.report({ signal: new AbortController().signal })
		running.commands = 0
		inbox.addExit({ ...exited, status: 'killed', exitCode: undefined })
		expect(await pending).toBeUndefined()
		expect(watch?.outcome).toBe('finished')
	})

	it('reads the ceiling from the environment and ignores a bad value', () => {
		const at = (value: string | undefined) =>
			backgroundWaitCeilingMs(value === undefined ? {} : { NAMZU_PRINT_BG_WAIT_CEILING_MS: value })
		expect(at(undefined)).toBe(EXEC_BACKGROUND_WAIT_CEILING_MS)
		expect(at('5000')).toBe(5000)
		expect(at('0')).toBe(0)
		for (const bad of ['abc', '-1', '', '1.5', '10s', 'NaN'])
			expect(at(bad)).toBe(EXEC_BACKGROUND_WAIT_CEILING_MS)
		expect(ceilingLine(90_000, { commands: 0, monitors: 1 })).toContain('1m 30s after')
	})
})
