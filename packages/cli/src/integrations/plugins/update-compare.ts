/**
 * What an update changes in what a plugin runs, compared with what the person agreed to when it was
 * installed. One reader for the command line and the desktop host, so both ask for a yes in exactly
 * the same cases.
 */

import { COMMON_MARKETPLACE_DIR, PLUGIN_MANIFEST_FILENAME } from '@namzu/sdk'
import { type InstallManifest, manifestDigest } from './install-manifest.js'
import type { InstallPlan } from './install-plan.js'
import { isExecutablePath, surfaceChanges } from './surface.js'

export interface UpdateComparison {
	/** One sentence per difference in what runs. */
	readonly changes: readonly string[]
	/**
	 * Nothing that runs changed: the same surface digest, or the same surface rows with only files that
	 * cannot run and configure nothing differing. A changed manifest always counts as a change. Such an update needs no new yes.
	 */
	readonly unchangedSurface: boolean
}

/** The manifest files of the plugin itself, in either layout. A `plugin.json` further down is a file like another. */
const OWN_MANIFESTS = new Set([
	PLUGIN_MANIFEST_FILENAME,
	`${COMMON_MARKETPLACE_DIR}/${PLUGIN_MANIFEST_FILENAME}`,
])

export function compareUpdate(recorded: InstallManifest, plan: InstallPlan): UpdateComparison {
	const before = recorded.surface as unknown as Parameters<typeof surfaceChanges>[0]
	const changes = surfaceChanges(before, plan.surface)
	const manifestChanged = recorded.manifestSha256 !== manifestDigest(plan.manifest)
	const nothingRunsDifferently =
		JSON.stringify(before) === JSON.stringify(plan.surface) &&
		[...new Set([...Object.keys(plan.files), ...Object.keys(recorded.files)])]
			.filter((path) => plan.files[path] !== recorded.files[path])
			// A manifest decides what the plugin loads (tools, hooks, servers, instructions). Its own
			// file may differ in version, description and author; a changed manifest anywhere else, or
			// one whose digest was never recorded, is not "a file that cannot run".
			.every((path) => {
				if (path.split('/').pop() === PLUGIN_MANIFEST_FILENAME)
					return OWN_MANIFESTS.has(path) && !manifestChanged
				return (
					!isExecutablePath(path, 0) && !plan.surface.scripts.some((script) => script.path === path)
				)
			})
	return {
		changes:
			recorded.manifestSha256 !== undefined && manifestChanged
				? [...changes, 'the plugin manifest changed']
				: changes,
		unchangedSurface: recorded.surfaceSha256 === plan.digest || nothingRunsDifferently,
	}
}
