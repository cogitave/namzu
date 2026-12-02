/**
 * A running daemon follows a re-installed service: when `schedule/service.json`
 * names another entry point than the one the daemon runs, it drains like it
 * does for an upgrade. Driven by ticks and a fake clock, never by real time.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NOOP_LOGGER } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type FireSpawnRequest, ScheduleDaemon, type SpawnedRun } from '../daemon/daemon.js'
import { pinnedEntryMoved } from '../daemon/pinned.js'
import { writeRunResult } from '../fire/result.js'
import { type ServiceManifest, writeManifest } from '../service/manifest.js'
import { type Sandbox, confirmedJob, sandbox } from './fixtures.js'

let sb: Sandbox
let clock: number
let spawned: FireSpawnRequest[]
let releases: (() => void)[]
let bins: { old: string; next: string; node: string }

beforeEach(() => {
	sb = sandbox()
	clock = Date.parse('2026-09-23T02:59:50Z')
	spawned = []
	releases = []
	const dir = mkdtempSync(join(tmpdir(), 'namzu-repin-bins-'))
	const make = (name: string) => {
		const path = join(dir, name)
		writeFileSync(path, '')
		return realpathSync(path)
	}
	bins = { old: make('old-bin.js'), next: make('new-bin.js'), node: make('node') }
})

afterEach(() => sb.cleanup())

function manifest(over: Partial<ServiceManifest> = {}): ServiceManifest {
	return {
		v: 1,
		kind: 'schedule-service',
		platform: 'systemd-user',
		name: 'svc',
		installedAt: '2026-09-23T00:00:00Z',
		cliVersion: 'test',
		nodePath: bins.node,
		binPath: bins.old,
		namzuHome: sb.paths.home,
		artifacts: [],
		...over,
	}
}

function fakeSpawn(req: FireSpawnRequest): SpawnedRun {
	spawned.push(req)
	let resolveExit: (code: number | null) => void = () => {}
	const exited = new Promise<number | null>((resolve) => {
		resolveExit = resolve
	})
	releases.push(() => {
		writeRunResult(sb.paths, {
			v: 1,
			kind: 'schedule-run-result',
			runId: req.runId,
			jobId: req.job.id,
			exitCode: 0,
			startedAt: new Date(clock).toISOString(),
			endedAt: new Date(clock).toISOString(),
			status: 'completed',
			summary: 'done',
		})
		resolveExit(0)
	})
	return { exited, terminate: () => {} }
}

function daemon(warn = vi.fn(), probe: (node: string, bin: string) => boolean = () => true) {
	return new ScheduleDaemon({
		paths: sb.paths,
		log: { ...NOOP_LOGGER, warn },
		version: 'test',
		epoch: crypto.randomUUID(),
		maxConcurrentRuns: 2,
		notifications: false,
		spawnFire: fakeSpawn,
		notify: async () => {},
		fingerprint: () => 'same',
		repinned: pinnedEntryMoved({
			paths: sb.paths,
			bin: bins.old,
			node: bins.node,
			log: { ...NOOP_LOGGER, warn },
			probe,
			now: () => clock,
		}),
		now: () => clock,
		monotonic: () => clock,
		watchJobs: false,
	})
}

/** A daemon with one run in flight, ready to be ticked. */
async function withRun() {
	confirmedJob(sb, {}, new Date(clock - 60_000))
	clock = Date.parse('2026-09-23T03:00:01Z')
	const warn = vi.fn()
	const d = daemon(warn)
	await d.claimOwnership()
	await d.tick()
	expect(spawned).toHaveLength(1)
	return { d, warn }
}

describe('a service re-installed from another copy of the CLI', () => {
	it('drains once the manifest names a new entry point, finishes its run and exits 0', async () => {
		writeManifest(sb.paths, manifest())
		const { d } = await withRun()
		await d.tick()
		expect(d.status().draining).toBe(false)
		writeManifest(sb.paths, manifest({ binPath: bins.next }))
		await d.tick()
		expect(d.status().draining).toBe(true)
		// Its own run is still going: nothing new starts, and it has not exited.
		clock = Date.parse('2026-09-23T03:01:01Z')
		await d.tick()
		expect(spawned).toHaveLength(1)
		for (const release of releases.splice(0)) release()
		await d.settled()
		await d.tick()
		expect(d.status().draining).toBe(true)
		await d.releaseOwnership()
	})

	it('run() returns 0 after the run ends', async () => {
		writeManifest(sb.paths, manifest())
		confirmedJob(sb, {}, new Date(clock - 60_000))
		clock = Date.parse('2026-09-23T03:00:01Z')
		const d = daemon()
		const done = d.run()
		await vi.waitFor(() => expect(spawned).toHaveLength(1))
		writeManifest(sb.paths, manifest({ binPath: bins.next }))
		// The loop sleeps between ticks; waking it runs the next tick now.
		await vi.waitFor(() => {
			d.wake()
			expect(d.status().draining).toBe(true)
		})
		for (const release of releases.splice(0)) release()
		d.wake()
		expect(await done).toBe(0)
	})

	it('drains when only the node path changed', async () => {
		writeManifest(sb.paths, manifest())
		const { d } = await withRun()
		writeManifest(sb.paths, manifest({ nodePath: bins.next }))
		await d.tick()
		expect(d.status().draining).toBe(true)
		for (const release of releases.splice(0)) release()
		await d.settled()
		await d.releaseOwnership()
	})

	it('keeps running while the manifest still names this entry point', async () => {
		writeManifest(sb.paths, manifest())
		const { d } = await withRun()
		writeManifest(sb.paths, manifest({ installedAt: '2026-09-24T00:00:00Z', cliVersion: 'other' }))
		await d.tick()
		await d.tick()
		expect(d.status().draining).toBe(false)
		for (const release of releases.splice(0)) release()
		await d.settled()
		await d.releaseOwnership()
	})

	it('keeps running with no manifest', async () => {
		const { d } = await withRun()
		await d.tick()
		expect(d.status().draining).toBe(false)
		for (const release of releases.splice(0)) release()
		await d.settled()
		await d.releaseOwnership()
	})

	it('keeps running, and says so once, when the manifest cannot be read', async () => {
		writeManifest(sb.paths, manifest())
		const { d, warn } = await withRun()
		writeFileSync(sb.paths.service, '{ not json')
		await d.tick()
		await d.tick()
		expect(d.status().draining).toBe(false)
		expect(warn).toHaveBeenCalledTimes(1)
		// Readable again and unchanged: still running, and a later failure is told again.
		writeManifest(sb.paths, manifest())
		await d.tick()
		writeFileSync(sb.paths.service, '{ not json')
		await d.tick()
		expect(warn).toHaveBeenCalledTimes(2)
		expect(d.status().draining).toBe(false)
		for (const release of releases.splice(0)) release()
		await d.settled()
		await d.releaseOwnership()
	})

	it('ignores a manifest for another home', async () => {
		writeManifest(sb.paths, manifest({ binPath: bins.next, namzuHome: join(sb.root, 'elsewhere') }))
		const { d } = await withRun()
		await d.tick()
		expect(d.status().draining).toBe(false)
		for (const release of releases.splice(0)) release()
		await d.settled()
		await d.releaseOwnership()
	})

	it('ignores a pin to a file that is not there', async () => {
		mkdirSync(sb.paths.root, { recursive: true })
		writeManifest(sb.paths, manifest({ binPath: join(sb.root, 'gone', 'bin.js') }))
		const { d } = await withRun()
		await d.tick()
		expect(d.status().draining).toBe(false)
		for (const release of releases.splice(0)) release()
		await d.settled()
		await d.releaseOwnership()
	})

	it('does not drain again after the restart: the successor sees an equal pin', async () => {
		writeManifest(sb.paths, manifest({ binPath: bins.next }))
		const successor = pinnedEntryMoved({
			paths: sb.paths,
			bin: bins.next,
			node: bins.node,
			log: NOOP_LOGGER,
			probe: () => true,
		})
		expect(successor()).toBe(false)
		expect(successor()).toBe(false)
	})

	it('a daemon started by hand from another copy never follows the manifest', async () => {
		// The service pins another copy than the one this daemon runs.
		writeManifest(sb.paths, manifest({ binPath: bins.next }))
		const { d } = await withRun()
		await d.tick()
		expect(d.status().draining).toBe(false)
		writeManifest(sb.paths, manifest({ binPath: bins.next, nodePath: bins.next }))
		await d.tick()
		expect(d.status().draining).toBe(false)
		for (const release of releases.splice(0)) release()
		await d.settled()
		await d.releaseOwnership()
	})

	it('an old daemon the supervisor restarted after a failed re-install stays up', async () => {
		// The manifest still names the new copy, the supervisor started the old one.
		writeManifest(sb.paths, manifest({ binPath: bins.next }))
		const probe = vi.fn(() => true)
		const move = pinnedEntryMoved({
			paths: sb.paths,
			bin: bins.old,
			node: bins.node,
			log: NOOP_LOGGER,
			probe,
		})
		expect(move()).toBe(false)
		expect(move()).toBe(false)
		expect(probe).not.toHaveBeenCalled()
	})

	it('keeps running, and says so once, while the new entry point does not start', async () => {
		writeManifest(sb.paths, manifest())
		const probe = vi.fn(() => false)
		const warn = vi.fn()
		confirmedJob(sb, {}, new Date(clock - 60_000))
		clock = Date.parse('2026-09-23T03:00:01Z')
		const d = daemon(warn, probe)
		await d.claimOwnership()
		await d.tick()
		writeManifest(sb.paths, manifest({ binPath: bins.next }))
		await d.tick()
		await d.tick()
		expect(d.status().draining).toBe(false)
		expect(probe).toHaveBeenCalledTimes(1)
		expect(warn).toHaveBeenCalledTimes(1)
		// A minute later it is tried again, and once it starts the daemon drains.
		clock += 61_000
		probe.mockReturnValue(true)
		await d.tick()
		expect(probe).toHaveBeenCalledTimes(2)
		expect(d.status().draining).toBe(true)
		for (const release of releases.splice(0)) release()
		await d.settled()
		await d.releaseOwnership()
	})
})
