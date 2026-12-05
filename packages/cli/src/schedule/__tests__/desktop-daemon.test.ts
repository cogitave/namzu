import { NOOP_LOGGER } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type DaemonOptions, ScheduleDaemon, requestStop } from '../daemon/daemon.js'
import { callEndpoint, readEndpoint } from '../daemon/endpoint.js'
import { writeRunResult } from '../fire/result.js'
import { readState } from '../store/state.js'
import { confirmedJob, sandbox } from './fixtures.js'

vi.mock('../daemon/endpoint.js', () => ({
	readEndpoint: vi.fn(),
	callEndpoint: vi.fn(),
	startEndpoint: async () => ({ port: 0, close: async () => {} }),
}))

describe('the Desktop scheduler', () => {
	let sb: ReturnType<typeof sandbox>
	const start = new Date('2026-12-05T08:58:55Z')

	beforeEach(() => {
		sb = sandbox()
		vi.resetAllMocks()
		vi.useFakeTimers()
		vi.setSystemTime(start)
	})

	afterEach(() => {
		vi.useRealTimers()
		sb.cleanup()
	})

	function host(overrides: Partial<DaemonOptions> = {}) {
		const spawnFire = vi.fn<DaemonOptions['spawnFire']>(({ job, runId }) => {
			writeRunResult(sb.paths, {
				v: 1,
				kind: 'schedule-run-result',
				jobId: job.id,
				runId,
				startedAt: new Date().toISOString(),
				endedAt: new Date().toISOString(),
				exitCode: 0,
				status: 'completed',
			})
			return { exited: Promise.resolve(0), terminate: () => {} }
		})
		const daemon = new ScheduleDaemon({
			paths: sb.paths,
			desktop: true,
			epoch: crypto.randomUUID(),
			version: 'test',
			log: NOOP_LOGGER,
			maxConcurrentRuns: 2,
			notifications: false,
			notify: async () => {},
			spawnFire,
			fingerprint: () => 'test',
			watchJobs: false,
			onceOrExit: true,
			...overrides,
		})
		const oneTick = async () => {
			const tick = daemon.tick.bind(daemon)
			vi.spyOn(daemon, 'tick').mockImplementationOnce(async () => {
				await tick()
				daemon.stop()
			})
			return daemon.run()
		}
		return { daemon, spawnFire, oneTick }
	}

	it('runs a due job once and keeps its finished slot across a restart', async () => {
		const job = confirmedJob(sb, { when: 'in 1m' }, start)
		// Stopping the optional OS service leaves a stop file for service hosts.
		requestStop(sb.paths, true)
		vi.setSystemTime(new Date(start.getTime() + 60_000))
		const first = host()
		expect(await first.oneTick()).toBe(0)
		expect(first.spawnFire).toHaveBeenCalledOnce()
		expect(readState(sb.paths, job.id).lastRun?.status).toBe('completed')
		const restarted = host()
		expect(await restarted.oneTick()).toBe(0)
		expect(restarted.spawnFire).not.toHaveBeenCalled()
	})

	it('cannot run the same slot while the service owns the lease', async () => {
		confirmedJob(sb, { when: 'in 1m' }, start)
		vi.setSystemTime(new Date(start.getTime() + 60_000))
		const service = host({ desktop: false })
		const desktop = host()
		expect(await service.daemon.claimOwnership()).toBe(true)
		try {
			expect(await desktop.daemon.run()).toBe(75)
			await service.daemon.tick()
			expect(service.spawnFire).toHaveBeenCalledOnce()
			expect(desktop.spawnFire).not.toHaveBeenCalled()
		} finally {
			await service.daemon.releaseOwnership()
		}
	})

	it('defers to an answering service even when the local lease is available', async () => {
		const endpoint = {
			v: 1,
			kind: 'schedule-endpoint',
			port: 123,
			token: 'test',
			epoch: 'service',
			pid: 123,
		} as const
		vi.mocked(readEndpoint).mockReturnValue(endpoint)
		vi.mocked(callEndpoint).mockResolvedValue({ ok: true })
		let onStandby = () => {}
		const standby = new Promise<void>((resolve) => {
			onStandby = resolve
		})
		const { daemon, spawnFire, oneTick } = host({
			onceOrExit: false,
			log: {
				...NOOP_LOGGER,
				info: (message) => {
					if (message === 'scheduler on standby') onStandby()
				},
			},
		})
		const running = oneTick()
		await standby
		expect(callEndpoint).toHaveBeenCalledWith(endpoint, 'status')
		expect(daemon.lease).toBeNull()
		expect(spawnFire).not.toHaveBeenCalled()

		vi.mocked(readEndpoint).mockReturnValue(undefined)
		await vi.advanceTimersByTimeAsync(30_000)
		expect(await running).toBe(0)
	})
})
