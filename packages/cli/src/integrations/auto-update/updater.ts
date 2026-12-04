/**
 * The background update loop of the terminal UI.
 *
 * Ten seconds after the process started it looks for a newer version, then
 * every thirty minutes while the terminal stays open. Two Namzu processes never
 * look more often than every five minutes between them (the last look and its
 * answer are kept on disk). It never blocks anything and reports at most one
 * event per outcome: an update was installed, or one is available and here is
 * the exact command.
 */

import { compareVersions } from '../updates.js'
import {
	type ApplyDeps,
	type FailureStatus,
	type Release,
	activeRoot,
	applyUpdate,
	describeFailure,
	manualUpdateCommand,
	repairInterruptedUpdate,
	scopeOf,
} from './apply.js'
import type { InstallKind } from './install-kind.js'
import { describeInstall } from './install-plan.js'
import type { UpdatePolicy } from './policy.js'
import {
	type AttemptRecord,
	type CheckRecord,
	readAttempt,
	readCheck,
	writeAttempt,
	writeCheck,
	writeLastResult,
} from './state.js'

export const FIRST_CHECK_AFTER_MS = 10_000
export const CHECK_EVERY_MS = 30 * 60_000
export const SHARED_THROTTLE_MS = 5 * 60_000
/** Another process held the install lock: look again soon, to say once its install has landed. */
export const LOCKED_RETRY_MS = 60_000
/**
 * Failures that say nothing about the version itself: a download that broke off, a
 * file another program held, a full disk. They are tried again after this long.
 * Every other failure (no permission, a copy that did not start, a checksum that did
 * not match) is final for that version until a newer one is published.
 */
export const RETRY_AFTER_MS = 6 * 60 * 60_000
const PASSING_FAILURES: ReadonlySet<string> = new Set([
	'network',
	'in_use',
	'disk_full',
	'backup_failed',
])

/** A failure that stays true for that version: nothing is offered for it. */
function isFinal(code: string): boolean {
	return !PASSING_FAILURES.has(code)
}

function mayTryAgain(attempt: AttemptRecord, now: number): boolean {
	return PASSING_FAILURES.has(attempt.code) && now - attempt.at >= RETRY_AFTER_MS
}

/** After this many failed installs in a row the loop stops trying until the next start. */
export const MAX_CONSECUTIVE_FAILURES = 3

export type UpdaterEvent =
	/** An install has started; one of `installed`, `available`, `failed` or `idle` follows. */
	| { readonly type: 'installing'; readonly to: string }
	/** The install ended with nothing to report (another Namzu did it, or is doing it). */
	| { readonly type: 'idle' }
	/** Installed; the next start uses it. */
	| { readonly type: 'installed'; readonly from: string; readonly to: string }
	/** A newer version exists and Namzu will not (or could not) install it. */
	| {
			readonly type: 'available'
			readonly latest: string
			/** What to run; null when there is nothing the person can run (unknown layout). */
			readonly command: string | null
			/** Set when an automatic install was attempted and failed. */
			readonly failure?: FailureStatus
			/**
			 * Namzu cannot write to the folder it is installed in, so the command needs
			 * administrator rights; `namzu doctor` shows it in full.
			 */
			readonly blocked?: true
	  }
	/**
	 * A newer version may be installed here, and will be when no Namzu process runs from this
	 * install any more (this one included): the running process is never changed under.
	 */
	| { readonly type: 'pending'; readonly to: string }
	/**
	 * A version that already failed on this install. Namzu stays on the current
	 * version and offers nothing for it; said once, until a newer one is published.
	 */
	| {
			readonly type: 'failed'
			readonly latest: string
			readonly current: string
			readonly code: FailureStatus
	  }

export interface UpdaterDeps {
	readonly currentVersion: string
	readonly install: InstallKind
	readonly policy: UpdatePolicy
	readonly home: string
	readonly platform: NodeJS.Platform
	readonly fetchRelease: (channel: 'latest' | 'stable') => Promise<Release>
	readonly applyDeps: Omit<ApplyDeps, 'install' | 'home' | 'currentVersion' | 'platform'>
	readonly onEvent: (event: UpdaterEvent) => void
	/**
	 * `defer`: the loop only says an install is due (a `pending` event and `onPending`); something else
	 * installs it once nothing runs from the install. `now`: the loop installs (what the process that
	 * waits for that moment does). Default `now`.
	 */
	readonly applyMode?: 'now' | 'defer'
	readonly onPending?: (version: string) => void
	/** Run once at start, after the repair of an interrupted update: removes what an earlier swap left. */
	readonly housekeeping?: () => Promise<void> | void
	readonly now?: () => number
	/** Milliseconds this process has been running. */
	readonly uptimeMs?: () => number
}

export interface Updater {
	start(): void
	stop(): void
	/** Check for and repair an update a previous process left unfinished (used by `start` and by tests). */
	repair(): Promise<void>
	/** Run one cycle now (used by `start` and by tests). */
	runCycle(): Promise<void>
}

/** Layouts that are never touched and never announced. */
function silentKind(kind: InstallKind['kind']): boolean {
	return kind === 'development' || kind === 'ephemeral' || kind === 'desktop'
}

export function createUpdater(deps: UpdaterDeps): Updater {
	const now = deps.now ?? Date.now
	let timer: ReturnType<typeof setTimeout> | undefined
	let stopped = false
	let started = false
	let running = false
	let installedThisSession = false
	let lockedByOther = false
	let failures = 0
	let announced: string | undefined

	/**
	 * Tell the person a newer version exists. `cause` is why Namzu did not install it;
	 * it decides which command is right, and is only named in the event the first time.
	 */
	const emitAvailable = (latest: string, cause?: FailureStatus, nameCause = true) => {
		if (announced === latest) return
		announced = latest
		const blocked =
			cause === 'no_permission' || ('writable' in deps.install && !deps.install.writable)
		// A copy Namzu does not replace is offered the way to a supported install, not a guess.
		const plan = describeInstall({
			install: deps.install,
			version: latest,
			platform: deps.platform,
		})
		const command = plan.migrate
			? plan.migrate
			: manualUpdateCommand(
					// A refused write means the plain command would be refused again.
					cause === 'no_permission' && 'writable' in deps.install
						? { ...deps.install, writable: false }
						: deps.install,
					latest,
					deps.platform,
				)
		deps.onEvent({
			type: 'available',
			latest,
			...(blocked ? { blocked: true as const } : {}),
			command,
			...(cause && nameCause ? { failure: cause } : {}),
		})
	}

	const emitFailed = (latest: string, code: FailureStatus) => {
		if (announced === latest) return
		announced = latest
		deps.onEvent({ type: 'failed', latest, current: deps.currentVersion, code })
	}

	/** True (after announcing it) when the folder on disk already holds a newer version than this process runs. */
	function noticeInstalledElsewhere(): boolean {
		const { install } = deps
		if (install.kind !== 'npm-global' && install.kind !== 'pnpm-global') return false
		let onDisk: string
		try {
			onDisk = deps.applyDeps.installedVersion(activeRoot(install))
			if (compareVersions(onDisk, deps.currentVersion) <= 0) return false
		} catch {
			return false
		}
		installedThisSession = true
		deps.onEvent({ type: 'installed', from: deps.currentVersion, to: onDisk })
		return true
	}

	async function learnRelease(): Promise<{ release: Release; fresh: boolean } | null> {
		const channel = deps.policy.channel
		const recorded = readCheck(deps.home)
		if (recorded && recorded.channel === channel && now() - recorded.at < SHARED_THROTTLE_MS) {
			return {
				release: {
					version: recorded.version,
					...(recorded.integrity ? { integrity: recorded.integrity } : {}),
					...(recorded.tarball ? { tarball: recorded.tarball } : {}),
				},
				fresh: false,
			}
		}
		try {
			const release = await deps.fetchRelease(channel)
			const record: CheckRecord = {
				at: now(),
				channel,
				version: release.version,
				...(release.integrity ? { integrity: release.integrity } : {}),
				...(release.tarball ? { tarball: release.tarball } : {}),
			}
			writeCheck(deps.home, record, deps.applyDeps.pid)
			return { release, fresh: true }
		} catch {
			return null
		}
	}

	async function runCycle(): Promise<void> {
		if (stopped || running || installedThisSession) return
		const { install, policy } = deps
		if (!policy.check || silentKind(install.kind)) return
		running = true
		try {
			// Someone else (the person, another window's updater) put a newer version on disk: say so once.
			if (noticeInstalledElsewhere()) return
			const learned = await learnRelease()
			if (!learned || stopped) return
			const { release } = learned
			if (compareVersions(release.version, deps.currentVersion) <= 0) return

			if (install.kind !== 'npm-global' && install.kind !== 'pnpm-global') {
				emitAvailable(release.version)
				return
			}
			if (!policy.install || !install.writable || failures >= MAX_CONSECUTIVE_FAILURES) {
				emitAvailable(release.version)
				return
			}

			// A version that already failed here is not tried again on every start: the package
			// folder is not swapped under open windows for something that did not work.
			const earlier = readAttempt(deps.home, scopeOf(install, deps.platform))
			if (earlier && earlier.version === release.version && !mayTryAgain(earlier, now())) {
				const first = !earlier.shown
				if (first)
					writeAttempt(
						deps.home,
						scopeOf(install, deps.platform),
						{ ...earlier, shown: true },
						deps.applyDeps.pid,
					)
				const code = earlier.code as FailureStatus
				if (isFinal(code) && code !== 'no_permission') {
					// Offering a command for a version that did not work here would fail again.
					if (first) emitFailed(release.version, code)
					return
				}
				emitAvailable(release.version, code, first)
				return
			}

			if (deps.applyMode === 'defer') {
				// Replacing the folder now would take files away from this very process.
				if (announced !== release.version) {
					announced = release.version
					deps.onEvent({ type: 'pending', to: release.version })
				}
				deps.onPending?.(release.version)
				return
			}
			deps.onEvent({ type: 'installing', to: release.version })
			const result = await applyUpdate(
				{
					...deps.applyDeps,
					install,
					home: deps.home,
					currentVersion: deps.currentVersion,
					platform: deps.platform,
				},
				release,
			)
			if (stopped) return
			const stamp = new Date(now()).toISOString()
			const method = install.kind
			switch (result.status) {
				case 'locked':
					lockedByOther = true
					deps.onEvent({ type: 'idle' })
					return
				case 'already':
					if (compareVersions(result.to, deps.currentVersion) > 0) {
						installedThisSession = true
						deps.onEvent({ type: 'installed', from: deps.currentVersion, to: result.to })
					} else deps.onEvent({ type: 'idle' })
					return
				case 'installed':
					failures = 0
					installedThisSession = true
					writeLastResult(deps.home, scopeOf(install, deps.platform), {
						at: stamp,
						outcome: 'installed',
						status: 'installed',
						method,
						from: result.from,
						to: result.to,
					})
					deps.onEvent({ type: 'installed', from: result.from, to: result.to })
					return
				case 'failed':
					failures = result.code === 'no_permission' ? MAX_CONSECUTIVE_FAILURES : failures + 1
					writeLastResult(deps.home, scopeOf(install, deps.platform), {
						at: stamp,
						outcome: 'failed',
						status: result.code,
						method,
						from: deps.currentVersion,
						to: release.version,
						detail: result.detail,
						...(result.log ? { log: result.log } : {}),
					})
					writeAttempt(
						deps.home,
						scopeOf(install, deps.platform),
						{ version: release.version, code: result.code, at: now(), shown: true },
						deps.applyDeps.pid,
					)
					if (isFinal(result.code) && result.code !== 'no_permission') {
						emitFailed(release.version, result.code)
					} else {
						emitAvailable(release.version, result.code)
					}
					return
			}
		} finally {
			running = false
		}
	}

	async function repair(): Promise<void> {
		const { install } = deps
		if (install.kind !== 'npm-global' && install.kind !== 'pnpm-global') return
		// With installing switched off nothing here may rewrite the package folder.
		if (!deps.policy.install) return
		const result = await repairInterruptedUpdate({
			...deps.applyDeps,
			install,
			home: deps.home,
			platform: deps.platform,
		})
		if (
			result.status === 'none' ||
			result.status === 'busy' ||
			result.status === 'unchanged' ||
			stopped
		)
			return
		const method = install.kind
		const stamp = new Date(now()).toISOString()
		if (result.status === 'completed') {
			writeLastResult(deps.home, scopeOf(install, deps.platform), {
				at: stamp,
				outcome: 'installed',
				status: 'installed',
				method,
				from: result.from,
				to: result.to,
			})
			if (compareVersions(result.to, deps.currentVersion) > 0) {
				installedThisSession = true
				deps.onEvent({ type: 'installed', from: deps.currentVersion, to: result.to })
			}
			return
		}
		writeAttempt(
			deps.home,
			scopeOf(install, deps.platform),
			{ version: result.to, code: 'verify_failed', at: now(), shown: false },
			deps.applyDeps.pid,
		)
		writeLastResult(deps.home, scopeOf(install, deps.platform), {
			at: stamp,
			outcome: 'failed',
			status: 'verify_failed',
			method,
			from: result.from,
			to: result.to,
			detail:
				result.status === 'restored'
					? describeFailure('verify_failed')
					: 'An update was interrupted and the previous version could not be put back; reinstall Namzu if it does not start.',
		})
	}

	function schedule(delayMs: number): void {
		if (stopped) return
		timer = setTimeout(() => {
			lockedByOther = false
			void runCycle()
				.catch(() => undefined)
				.finally(() => schedule(lockedByOther ? LOCKED_RETRY_MS : CHECK_EVERY_MS))
		}, delayMs)
		timer.unref?.()
	}

	return {
		start() {
			if (started || stopped) return
			started = true
			void repair()
				.catch(() => undefined)
				.then(() => deps.housekeeping?.())
				.catch(() => undefined)
			const uptime = deps.uptimeMs?.() ?? process.uptime() * 1000
			schedule(Math.max(0, FIRST_CHECK_AFTER_MS - uptime))
		},
		stop() {
			stopped = true
			if (timer) clearTimeout(timer)
			timer = undefined
		},
		repair,
		runCycle,
	}
}
