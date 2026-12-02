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
 * It only ever says "changed" when the manifest was read, belongs to this home,
 * names an entry point (and node) that exist, and one of them differs from what
 * this process runs. Everything else (no manifest, one that cannot be read, one
 * for another home, a pin whose files are gone) says "same": a transient read
 * error must not drain a scheduler, and a pin to a missing file would only
 * restart it into a failure.
 */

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
}

function real(path: string): string | undefined {
	try {
		return realpathSync(path)
	} catch {
		return undefined
	}
}

/** A function that answers, cheaply and without throwing, whether the pin has moved. */
export function pinnedEntryMoved(options: PinnedEntryOptions): () => boolean {
	const read = options.read ?? readManifest
	let unreadableLogged = false
	return () => {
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
			return false
		}
		if (!manifest) return false
		if (resolve(manifest.namzuHome) !== resolve(options.paths.home)) return false
		const bin = typeof manifest.binPath === 'string' ? real(manifest.binPath) : undefined
		if (bin === undefined) return false
		if (bin !== options.bin) return true
		const node = typeof manifest.nodePath === 'string' ? real(manifest.nodePath) : undefined
		return node !== undefined && node !== options.node
	}
}
