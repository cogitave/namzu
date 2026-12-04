import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { updaterEventAmbient } from '../../tui/update-notice.js'
import { type InstallerRequest, type Release, scopeOf, sharedStateHome } from './apply.js'
import type { InstallKind } from './install-kind.js'
import { readInstalledVersion } from './installed-version.js'
import type { UpdatePolicy } from './policy.js'
import { acquireUpdateLock, readAttempt, readCheck, readLastResult } from './state.js'
import {
	CHECK_EVERY_MS,
	FIRST_CHECK_AFTER_MS,
	LOCKED_RETRY_MS,
	RETRY_AFTER_MS,
	SHARED_THROTTLE_MS,
	type UpdaterDeps,
	type UpdaterEvent,
	createUpdater,
} from './updater.js'

let dir: string
let home: string
let root: string

function writePackage(version: string): void {
	mkdirSync(root, { recursive: true })
	writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@namzu/cli', version }))
}

/** The folder the test install's lock and marker are filed under. */
const install = (): Extract<InstallKind, { kind: 'npm-global' }> => ({
	kind: 'npm-global',
	root,
	prefix: join(dir, 'prefix'),
	owned: false,
	writable: true,
})
const scope = () => scopeOf(install(), 'linux')

const policy = (over: Partial<UpdatePolicy> = {}): UpdatePolicy => ({
	check: true,
	install: true,
	channel: 'latest',
	decidedBy: 'default',
	...over,
})

beforeEach(() => {
	vi.useFakeTimers()
	vi.setSystemTime(new Date('2026-10-27T10:00:00Z'))
	dir = mkdtempSync(join(tmpdir(), 'namzu-updater-'))
	home = join(dir, 'home')
	root = join(dir, 'prefix', 'lib', 'node_modules', '@namzu', 'cli')
	writePackage('1.0.0')
})
afterEach(() => {
	vi.useRealTimers()
	rmSync(dir, { recursive: true, force: true })
})

function harness(
	over: Partial<UpdaterDeps> = {},
	release: Release = { version: '2.0.0', integrity: 'sha512-AAAA' },
	failWith?: string,
) {
	const events: UpdaterEvent[] = []
	// Progress, not outcomes: an install has started, or ended with nothing to report.
	const progress: UpdaterEvent[] = []
	// The first outcome, awaited directly: the backup copy is real, asynchronous file I/O that a
	// fake clock does not move, so a test waits for the event rather than for a number of ticks.
	let firstOutcome: (event: UpdaterEvent) => void = () => {}
	const outcome = new Promise<UpdaterEvent>((resolve) => {
		firstOutcome = resolve
	})
	const fetchRelease = vi.fn(async (_channel: 'latest' | 'stable') => release)
	const installs: InstallerRequest[] = []
	const install: InstallKind = {
		kind: 'npm-global',
		root,
		prefix: join(dir, 'prefix'),
		owned: false,
		writable: true,
	}
	const deps: UpdaterDeps = {
		currentVersion: '1.0.0',
		install,
		policy: policy(),
		home,
		platform: 'linux',
		fetchRelease,
		uptimeMs: () => 0,
		onEvent: (event) => {
			if (event.type === 'installing' || event.type === 'idle') progress.push(event)
			else {
				events.push(event)
				firstOutcome(event)
			}
		},
		applyDeps: {
			installedVersion: readInstalledVersion,
			smokeTest: async (at, version) => readInstalledVersion(at) === version,
			pid: 4242,
			isAlive: () => true,
			fetchTarball: async (_release, file) => {
				mkdirSync(dirname(file), { recursive: true })
				writeFileSync(file, 'checked tarball')
			},
			runInstaller: async (request) => {
				installs.push(request)
				if (failWith !== undefined) {
					request.onOutput(failWith)
					return 1
				}
				writePackage('2.0.0')
				return 0
			},
		},
		...over,
	}
	const updater = createUpdater(deps)
	return { updater, events, progress, fetchRelease, installs, deps, outcome }
}

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)

describe('when the loop looks', () => {
	it('waits until the process is ten seconds old, counting the time already passed', async () => {
		const h = harness({ uptimeMs: () => 4_000 })
		h.updater.start()
		await tick(FIRST_CHECK_AFTER_MS - 4_000 - 1)
		expect(h.fetchRelease).not.toHaveBeenCalled()
		await tick(1)
		expect(h.fetchRelease).toHaveBeenCalledTimes(1)
		h.updater.stop()
	})

	it('looks at once when the process is already older than that', async () => {
		const h = harness({ uptimeMs: () => 60_000 })
		h.updater.start()
		await tick(0)
		expect(h.fetchRelease).toHaveBeenCalledTimes(1)
		h.updater.stop()
	})

	it('looks again every thirty minutes while the terminal stays open', async () => {
		const h = harness({}, { version: '1.0.0', integrity: 'sha512-AAAA' })
		h.updater.start()
		await tick(FIRST_CHECK_AFTER_MS)
		expect(h.fetchRelease).toHaveBeenCalledTimes(1)
		await tick(CHECK_EVERY_MS)
		expect(h.fetchRelease).toHaveBeenCalledTimes(2)
		await tick(CHECK_EVERY_MS)
		expect(h.fetchRelease).toHaveBeenCalledTimes(3)
		h.updater.stop()
		await tick(CHECK_EVERY_MS * 2)
		expect(h.fetchRelease).toHaveBeenCalledTimes(3)
	})

	it('looks again after a minute, not half an hour, when another window holds the install lock, and then says the install landed', async () => {
		const other = acquireUpdateLock({
			home: sharedStateHome(install()),
			scope: scope(),
			pid: 1,
			isAlive: () => true,
		})
		expect(other).not.toBeNull()
		const h = harness()
		h.updater.start()
		await tick(FIRST_CHECK_AFTER_MS)
		expect(h.progress.map((e) => e.type)).toEqual(['installing', 'idle'])
		expect(h.installs).toEqual([])
		// The other window finishes: the folder on disk now holds the new version.
		writePackage('2.0.0')
		other?.release()
		await tick(LOCKED_RETRY_MS)
		expect(h.events).toEqual([{ type: 'installed', from: '1.0.0', to: '2.0.0' }])
		expect(h.installs).toEqual([])
		expect(h.fetchRelease).toHaveBeenCalledTimes(1)
		h.updater.stop()
	})

	it('does not start twice', async () => {
		const h = harness({}, { version: '1.0.0' })
		h.updater.start()
		h.updater.start()
		await tick(FIRST_CHECK_AFTER_MS)
		expect(h.fetchRelease).toHaveBeenCalledTimes(1)
		h.updater.stop()
	})

	it('shares one look between processes started within five minutes', async () => {
		const first = harness({}, { version: '2.0.0', integrity: 'sha512-AAAA' })
		await first.updater.runCycle()
		expect(first.fetchRelease).toHaveBeenCalledTimes(1)
		writePackage('1.0.0')
		const second = harness({ policy: policy({ install: false }) })
		await tick(SHARED_THROTTLE_MS - 1)
		await second.updater.runCycle()
		expect(second.fetchRelease).not.toHaveBeenCalled()
		expect(second.events).toEqual([expect.objectContaining({ type: 'available', latest: '2.0.0' })])
		await tick(1)
		const third = harness({ policy: policy({ install: false }) })
		await third.updater.runCycle()
		expect(third.fetchRelease).toHaveBeenCalledTimes(1)
	})

	it('does not reuse another channel’s answer', async () => {
		const stable = harness({ policy: policy({ channel: 'stable', install: false }) })
		await stable.updater.runCycle()
		expect(readCheck(home)?.channel).toBe('stable')
		const latest = harness({ policy: policy({ install: false }) })
		await latest.updater.runCycle()
		expect(latest.fetchRelease).toHaveBeenCalledWith('latest')
	})
})

describe('what it never touches', () => {
	it.each(['development', 'ephemeral', 'desktop'] as const)(
		'does not even look in a %s copy',
		async (kind) => {
			const h = harness({ install: { kind, root } as InstallKind })
			await h.updater.runCycle()
			expect(h.fetchRelease).not.toHaveBeenCalled()
			expect(h.events).toEqual([])
		},
	)

	it('does not look when checking is off', async () => {
		const h = harness({ policy: policy({ check: false, install: false }) })
		await h.updater.runCycle()
		expect(h.fetchRelease).not.toHaveBeenCalled()
		expect(h.events).toEqual([])
	})

	it('offers an unknown layout the way to a supported install, and installs nothing', async () => {
		const h = harness({ install: { kind: 'unknown', root } })
		await h.updater.runCycle()
		expect(h.events).toEqual([
			{ type: 'available', latest: '2.0.0', command: 'namzu update --migrate' },
		])
		expect(h.installs).toEqual([])
	})

	it('stays quiet when up to date, when offline, and when the registry is behind', async () => {
		const upToDate = harness({}, { version: '1.0.0' })
		await upToDate.updater.runCycle()
		const behind = harness({}, { version: '0.9.0' })
		await behind.updater.runCycle()
		const offline = harness({
			fetchRelease: vi.fn(async () => Promise.reject(new Error('offline'))),
		})
		await offline.updater.runCycle()
		expect([...upToDate.events, ...behind.events, ...offline.events]).toEqual([])
	})
})

describe('installing, or telling', () => {
	it('installs in the background and reports it once', async () => {
		const h = harness()
		h.updater.start()
		await tick(FIRST_CHECK_AFTER_MS)
		await h.outcome
		expect(h.events).toEqual([{ type: 'installed', from: '1.0.0', to: '2.0.0' }])
		// The footer is told the install has started before it ends, so it can say "Updating…".
		expect(h.progress).toEqual([{ type: 'installing', to: '2.0.0' }])
		expect(h.installs).toHaveLength(1)
		expect(readLastResult(home, scope())).toMatchObject({
			outcome: 'installed',
			from: '1.0.0',
			to: '2.0.0',
		})
		await tick(CHECK_EVERY_MS * 3)
		expect(h.fetchRelease).toHaveBeenCalledTimes(1)
		expect(h.events).toHaveLength(1)
		h.updater.stop()
	})

	it('only tells the person, with the command, when installing is off', async () => {
		const h = harness({ policy: policy({ install: false, decidedBy: 'ci' }) })
		await h.updater.runCycle()
		expect(h.installs).toEqual([])
		expect(h.events).toEqual([{ type: 'available', latest: '2.0.0', command: 'namzu update' }])
	})

	it('tells the person the exact command, and does not try, where the folder is not writable', async () => {
		const h = harness({
			install: { kind: 'npm-global', root, prefix: '/usr', owned: false, writable: false },
		})
		await h.updater.runCycle()
		expect(h.installs).toEqual([])
		expect(h.events).toEqual([
			{
				type: 'available',
				latest: '2.0.0',
				command: 'sudo npm install --global --prefix /usr @namzu/cli@2.0.0',
				blocked: true,
			},
		])
	})

	it('stays silent while another process is updating and tries again next time', async () => {
		const held = acquireUpdateLock({
			home: sharedStateHome(install()),
			scope: scope(),
			pid: 77,
			isAlive: () => true,
		})
		const h = harness()
		await h.updater.runCycle()
		expect(h.events).toEqual([])
		// "Updating…" must not stay on the footer for an install this process never made.
		expect(h.progress.map((e) => e.type)).toEqual(['installing', 'idle'])
		held?.release()
		await tick(SHARED_THROTTLE_MS)
		await h.updater.runCycle()
		expect(h.events).toEqual([{ type: 'installed', from: '1.0.0', to: '2.0.0' }])
	})

	it('reports an install another process finished without installing again', async () => {
		writePackage('2.0.0')
		const h = harness()
		await h.updater.runCycle()
		expect(h.installs).toEqual([])
		expect(h.events).toEqual([{ type: 'installed', from: '1.0.0', to: '2.0.0' }])
	})
})

describe('when installing fails', () => {
	it('keeps the old version, tells the person once, and never retries after a refused write', async () => {
		const h = harness({}, undefined, 'npm error code EACCES')
		const updater = h.updater
		await updater.runCycle()
		await tick(SHARED_THROTTLE_MS)
		await updater.runCycle()
		expect(h.installs).toHaveLength(1)
		expect(readInstalledVersion(root)).toBe('1.0.0')
		expect(h.events).toEqual([
			{
				type: 'available',
				latest: '2.0.0',
				command: 'sudo npm install --global --prefix '.concat(
					join(dir, 'prefix'),
					' @namzu/cli@2.0.0',
				),
				failure: 'no_permission',
				blocked: true,
			},
		])
		expect(readLastResult(home, scope())).toMatchObject({
			outcome: 'failed',
			status: 'no_permission',
		})
	})

	it('does not try a version again that did not work, in this window or the next start', async () => {
		const first = harness({}, undefined, 'npm error something odd')
		await first.updater.runCycle()
		await tick(CHECK_EVERY_MS)
		await first.updater.runCycle()
		expect(first.installs).toHaveLength(1)
		expect(first.events).toHaveLength(1)
		expect(first.events[0]).toEqual({
			type: 'failed',
			latest: '2.0.0',
			current: '1.0.0',
			code: 'install_failed',
		})
		expect(readAttempt(home, scope())).toMatchObject({
			version: '2.0.0',
			code: 'install_failed',
			shown: true,
		})

		// Another start, an hour and then a day later: the package folder is left alone.
		for (const later of [60 * 60_000, 24 * 60 * 60_000]) {
			await tick(later)
			const next = harness({}, undefined, 'npm error something odd')
			await next.updater.runCycle()
			expect(next.installs).toEqual([])
			expect(readInstalledVersion(root)).toBe('1.0.0')
		}
	})

	it('offers nothing for a version that failed, and speaks again when a newer one is published', async () => {
		const first = harness({}, undefined, 'npm error something odd')
		await first.updater.runCycle()
		expect(first.events.map((e) => e.type)).toEqual(['failed'])
		await tick(SHARED_THROTTLE_MS)
		const next = harness({}, { version: '2.0.1', integrity: 'sha512-AAAA' }, 'npm error again')
		await next.updater.runCycle()
		expect(next.events).toEqual([
			{ type: 'failed', latest: '2.0.1', current: '1.0.0', code: 'install_failed' },
		])
	})

	it('tries again as soon as a newer version is published', async () => {
		const first = harness({}, undefined, 'npm error something odd')
		await first.updater.runCycle()
		expect(first.installs).toHaveLength(1)
		await tick(SHARED_THROTTLE_MS)
		const next = harness({}, { version: '2.0.1', integrity: 'sha512-AAAA' })
		await next.updater.runCycle()
		// It is the newer version that is installed (its files come from the stub installer).
		expect(next.installs).toHaveLength(1)
		expect(next.installs[0]?.args.at(-1)).toContain('2.0.1')
	})

	it('tries a failure that says nothing about the version again after six hours, not before', async () => {
		const first = harness({}, undefined, 'npm error code ETIMEDOUT')
		await first.updater.runCycle()
		expect(readAttempt(home, scope())).toMatchObject({ code: 'network' })
		await tick(RETRY_AFTER_MS - 1)
		const early = harness({}, undefined, 'npm error code ETIMEDOUT')
		await early.updater.runCycle()
		expect(early.installs).toEqual([])
		await tick(1)
		const later = harness()
		await later.updater.runCycle()
		expect(later.installs).toHaveLength(1)
		expect(later.events).toEqual([{ type: 'installed', from: '1.0.0', to: '2.0.0' }])
	})

	it('says it could not update on its own once per version, then only that a version is available', async () => {
		const first = harness({}, undefined, 'npm error code EACCES')
		await first.updater.runCycle()
		const command = `sudo npm install --global --prefix ${join(dir, 'prefix')} @namzu/cli@2.0.0`
		expect(first.events).toEqual([
			{ type: 'available', latest: '2.0.0', command, failure: 'no_permission', blocked: true },
		])
		await tick(SHARED_THROTTLE_MS)
		const second = harness({}, undefined, 'npm error code EACCES')
		await second.updater.runCycle()
		expect(second.installs).toEqual([])
		// The same command, without the wording about failing.
		expect(second.events).toEqual([{ type: 'available', latest: '2.0.0', command, blocked: true }])
		// The footer stays short and points to `namzu doctor` for the command and the reason.
		expect(
			updaterEventAmbient(second.events[0] as Exclude<UpdaterEvent, { type: 'idle' }>).text,
		).toBe("Update available, can't install here. See namzu doctor")
	})

	it('keeps the last failed attempt where `namzu update --check` reads it', async () => {
		const h = harness({}, undefined, 'npm error something odd')
		await h.updater.runCycle()
		await tick(SHARED_THROTTLE_MS)
		const next = harness({}, undefined, 'npm error something odd')
		await next.updater.runCycle()
		expect(readLastResult(home, scope())).toMatchObject({
			outcome: 'failed',
			status: 'install_failed',
			to: '2.0.0',
			detail: expect.stringContaining('did not finish'),
		})
	})

	it('does not try again a version whose update was interrupted and had to be put back', async () => {
		mkdirSync(join(sharedStateHome(install()), 'updates'), { recursive: true })
		const backup = join(sharedStateHome(install()), 'updates', 'previous', scope(), '1.0.0')
		mkdirSync(backup, { recursive: true })
		writeFileSync(
			join(backup, 'package.json'),
			JSON.stringify({ name: '@namzu/cli', version: '1.0.0' }),
		)
		writePackage('2.0.0')
		writeFileSync(
			join(sharedStateHome(install()), 'updates', `in-progress-${scope()}.json`),
			JSON.stringify({
				pid: 99_999_999,
				from: '1.0.0',
				to: '2.0.0',
				backup,
				at: Date.now() - 60_000,
			}),
		)
		const h = harness({
			applyDeps: {
				installedVersion: readInstalledVersion,
				smokeTest: async (at, version) =>
					readInstalledVersion(at) === version && version === '1.0.0',
				pid: 4242,
				isAlive: () => false,
				runInstaller: async () => 0,
			},
		})
		await h.updater.repair()
		expect(readInstalledVersion(root)).toBe('1.0.0')
		expect(readAttempt(home, scope())).toMatchObject({
			version: '2.0.0',
			code: 'verify_failed',
			shown: false,
		})

		await h.updater.runCycle()
		expect(h.installs).toEqual([])
		// Said once, with no command to run for a version that did not start here.
		expect(h.events).toEqual([
			{ type: 'failed', latest: '2.0.0', current: '1.0.0', code: 'verify_failed' },
		])
		await tick(SHARED_THROTTLE_MS)
		const next = harness()
		await next.updater.runCycle()
		expect(next.installs).toEqual([])
		expect(next.events).toEqual([])
		expect(readAttempt(home, scope())).toMatchObject({ shown: true })
	})

	it('does not install a version the registry gave no checksum for', async () => {
		const h = harness({}, { version: '2.0.0' })
		await h.updater.runCycle()
		expect(h.installs).toEqual([])
		expect(h.events[0]).toMatchObject({ type: 'failed', code: 'unverifiable' })
	})
})

describe('repairing with installing switched off', () => {
	it('leaves an unfinished update alone', async () => {
		mkdirSync(join(sharedStateHome(install()), 'updates'), { recursive: true })
		writeFileSync(
			join(sharedStateHome(install()), 'updates', `in-progress-${scope()}.json`),
			JSON.stringify({ pid: 99_999_999, from: '1.0.0', to: '2.0.0', at: Date.now() }),
		)
		const h = harness({ policy: policy({ install: false }) })
		await h.updater.repair()
		expect(
			existsSync(join(sharedStateHome(install()), 'updates', `in-progress-${scope()}.json`)),
		).toBe(true)
		expect(readLastResult(home, scope())).toBeUndefined()
	})
})

describe('an update is never installed under the process that asks for it', () => {
	it('in the deferred mode says an install is due and installs nothing, however often it looks', async () => {
		const pending: string[] = []
		const h = harness({ applyMode: 'defer', onPending: (v) => pending.push(v) })
		await h.updater.runCycle()
		await h.updater.runCycle()
		expect(h.installs).toHaveLength(0)
		expect(h.progress.some((e) => e.type === 'installing')).toBe(false)
		expect(h.events).toEqual([{ type: 'pending', to: '2.0.0' }])
		// The hand-over is asked for each look (cheap and idempotent), the footer line once.
		expect(pending).toEqual(['2.0.0', '2.0.0'])
		// The package folder is exactly as it was.
		expect(readInstalledVersion(root)).toBe('1.0.0')
	})

	it('does not defer what it would not install anyway: a blocked folder, installing switched off', async () => {
		const off = harness({ applyMode: 'defer', policy: policy({ install: false }) })
		await off.updater.runCycle()
		expect(off.events.map((e) => e.type)).toEqual(['available'])
		const blocked = harness({
			applyMode: 'defer',
			install: { ...install(), writable: false },
		})
		await blocked.updater.runCycle()
		expect(blocked.events.map((e) => e.type)).toEqual(['available'])
	})

	it('still installs in the default mode, which is what the process that waits for its turn runs', async () => {
		const h = harness()
		await h.updater.runCycle()
		expect(h.installs).toHaveLength(1)
		expect(await h.outcome).toEqual({ type: 'installed', from: '1.0.0', to: '2.0.0' })
	})

	it('does not touch the folder when another process started running from it (idle, no install)', async () => {
		const h = harness({ applyDeps: { ...harness().deps.applyDeps, mayProceed: () => false } })
		await h.updater.runCycle()
		expect(h.installs).toHaveLength(0)
		expect(h.progress.map((e) => e.type)).toContain('idle')
		expect(readInstalledVersion(root)).toBe('1.0.0')
	})

	it('stops short again after the kept copy when a process started while it was made', async () => {
		let asked = 0
		const base = harness().deps.applyDeps
		const h = harness({
			applyDeps: {
				...base,
				// Free at the first look, taken at the second (after the copy).
				mayProceed: () => ++asked < 2,
			},
		})
		await h.updater.runCycle()
		expect(asked).toBe(2)
		expect(h.installs).toHaveLength(0)
		expect(readInstalledVersion(root)).toBe('1.0.0')
	})
})

describe('a newer version that somebody else installed', () => {
	it('says so once, from the folder on disk, without asking the registry', async () => {
		writePackage('1.1.0')
		const h = harness({ applyMode: 'defer' })
		await h.updater.runCycle()
		await h.updater.runCycle()
		expect(h.events).toEqual([{ type: 'installed', from: '1.0.0', to: '1.1.0' }])
		expect(h.fetchRelease).not.toHaveBeenCalled()
		expect(updaterEventAmbient(h.events[0] as Exclude<UpdaterEvent, { type: 'idle' }>).text).toBe(
			'✓ Updated to 1.1.0 · restart to use it',
		)
	})

	it('says nothing when the folder still holds the running version', async () => {
		const h = harness({ applyMode: 'defer' })
		await h.updater.runCycle()
		expect(h.events.map((e) => e.type)).toEqual(['pending'])
	})
})

describe('the footer line for a due update', () => {
	it('is quiet and says when it happens', () => {
		expect(updaterEventAmbient({ type: 'pending', to: '2.0.0' })).toEqual({
			text: 'Update 2.0.0 ready · installs when Namzu closes',
			tone: 'dim',
			strong: '2.0.0',
		})
	})
})
