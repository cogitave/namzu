/**
 * Does the service now name another entry point than the one this daemon runs?
 *
 * `schedule service install` pins the service to the CLI it was run from and
 * records that in `schedule/service.json`. A person who installs a new copy of
 * the CLI in another folder and runs `schedule service install` from it changes
 * what the supervisor starts next, but the daemon already running keeps
 * watching the folder it started from, which never changes. This check lets
 * that daemon see the new pin and drain like it does for an upgrade.
 *
 * It only ever says "changed" when
 *
 * - this daemon was started by the service: when the check was made, the
 *   manifest's pin was this daemon's own entry point and node. A daemon started
 *   by hand from another copy, or one the supervisor started from an older pin
 *   after a failed re-install, never follows the manifest, so it cannot drain
 *   without a supervisor to restart it, nor loop against one;
 * - the manifest was read, belongs to this home, and names an entry point (and
 *   node) that exist and differ from what this process runs;
 * - the new command starts: `<node> <bin> --version` exits 0 within a few
 *   seconds. A half-installed copy would otherwise replace a healthy scheduler
 *   with a crash loop. A failed probe is told once per pin and tried again
 *   after a minute.
 *
 * Everything else (no manifest, one that cannot be read, one for another home,
 * a pin whose files are gone) says "same": a transient read error must not
 * drain a scheduler.
 */

import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Logger } from '@namzu/sdk'
import type { SchedulePaths } from '../paths.js'
import { type ServiceManifest, readManifest } from '../service/manifest.js'

export interface PinnedEntryOptions {
	readonly paths: SchedulePaths
	/** The realpath of the CLI entry point this daemon runs. */
	readonly bin: string
	/** The realpath of the node this daemon runs under. */
	readonly node: string
	readonly log: Logger
	/** Test seam: the manifest reader. */
	readonly read?: (paths: SchedulePaths) => ServiceManifest | undefined
	/** Test seam: does `<node> <bin>` start? Default runs it with `--version`. */
	readonly probe?: (node: string, bin: string) => boolean
	/** Test seam: the clock for the probe's retry interval. */
	readonly now?: () => number
}

const PROBE_RETRY_MS = 60_000
const PROBE_TIMEOUT_MS = 10_000

function startsOk(node: string, bin: string): boolean {
	try {
		const result = spawnSync(node, [bin, '--version'], {
			stdio: 'ignore',
			timeout: PROBE_TIMEOUT_MS,
			windowsHide: true,
		})
		return result.status === 0
	} catch {
		return false
	}
}

function real(path: string): string | undefined {
	try {
		return realpathSync(path)
	} catch {
		return undefined
	}
}

type Pin = { bin: string; node: string | undefined }

/** A function that answers, cheaply and without throwing, whether the pin has moved. */
export function pinnedEntryMoved(options: PinnedEntryOptions): () => boolean {
	const read = options.read ?? readManifest
	const probe = options.probe ?? startsOk
	const now = options.now ?? Date.now
	let unreadableLogged = false
	let owned: boolean | undefined
	let probed: { key: string; ok: boolean; at: number } | undefined

	/** The pin the manifest names for this home, or undefined when it names none to follow. */
	const pinOf = (): Pin | undefined => {
		let manifest: ServiceManifest | undefined
		try {
			manifest = read(options.paths)
			unreadableLogged = false
		} catch (error) {
			if (!unreadableLogged) {
				unreadableLogged = true
				options.log.warn('service manifest unreadable; staying on this entry point', {
					'exception.message': error instanceof Error ? error.message : String(error),
				})
			}
			return undefined
		}
		if (!manifest) return undefined
		if (resolve(manifest.namzuHome) !== resolve(options.paths.home)) return undefined
		const bin = typeof manifest.binPath === 'string' ? real(manifest.binPath) : undefined
		if (bin === undefined) return undefined
		return {
			bin,
			node: typeof manifest.nodePath === 'string' ? real(manifest.nodePath) : undefined,
		}
	}
	const isOwn = (pin: Pin) =>
		pin.bin === options.bin && (pin.node === undefined || pin.node === options.node)

	// The daemon's start: the pin it was started under, when the manifest says.
	const first = pinOf()
	if (first) owned = isOwn(first)

	return () => {
		const pin = pinOf()
		if (!pin) return false
		if (owned === undefined) owned = isOwn(pin)
		if (!owned || isOwn(pin)) return false
		const node = pin.node ?? options.node
		const key = `${node}\0${pin.bin}`
		const t = now()
		if (probed?.key === key && (probed.ok || t - probed.at < PROBE_RETRY_MS)) return probed.ok
		const ok = probe(node, pin.bin)
		if (!ok && probed?.key !== key) {
			options.log.warn(
				'service now names an entry point that does not start; staying on this one',
				{
					'namzu.schedule.pinned_bin': pin.bin,
				},
			)
		}
		probed = { key, ok, at: t }
		return ok
	}
}
