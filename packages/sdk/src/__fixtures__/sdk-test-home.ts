import { mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

/**
 * Setup file: no SDK test writes into the Namzu home of the person running it.
 *
 * `resolveNamzuHome` falls back to `~/.namzu` when `NAMZU_HOME` is unset, and a
 * session store given no root of its own files its logs under
 * `~/.namzu/projects/<slug>/`, where `<slug>` is the working directory. A test
 * that makes a temporary folder and runs a session in it therefore left one
 * project folder per run in the real home (about 1,950 of them on one machine),
 * and every later start of Namzu there read them all.
 *
 * `scripts/run-sdk-tests.mjs` already points `NAMZU_HOME` into the owned test
 * root. This file makes the worker enforce it too, so a run started any other
 * way gets the same result: an unset `NAMZU_HOME` is pointed at a folder inside
 * the owned root, and one that names a folder outside it is refused before any
 * test runs.
 */
function contains(parent: string, child: string): boolean {
	const path = relative(parent, child)
	return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path))
}

const ownedRoot = process.env.NAMZU_SDK_TEST_ROOT
if (!ownedRoot) {
	throw new Error('SDK tests require NAMZU_SDK_TEST_ROOT to name their owned root.')
}
const root = realpathSync(ownedRoot)

if (process.env.NAMZU_HOME === undefined || process.env.NAMZU_HOME.length === 0) {
	const home = join(root, 'namzu-home')
	mkdirSync(home, { recursive: true })
	process.env.NAMZU_HOME = home
}

const home = realpathSync(process.env.NAMZU_HOME as string)
if (!contains(root, home) || contains(resolve(homedir(), '.namzu'), home)) {
	throw new Error(
		`SDK tests must not use ${home} as the Namzu home: it is outside the owned test root ${root}.`,
	)
}
