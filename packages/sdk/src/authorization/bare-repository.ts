/**
 * Whether a folder looks like a bare git repository that is not one.
 *
 * Git started in a folder that holds `HEAD`, `objects/` and `refs/` outside a
 * `.git` folder reads it as a repository and obeys its `config`, which can name
 * a program to run. A model that may write files can plant such a folder, so a
 * `git` line that looks harmless is not harmless when the folder it starts in,
 * or one above it, looks like that. The read-only decision asks the person when
 * this is true (see `readonly-commands.ts`).
 */

import { statSync } from 'node:fs'
import { dirname, sep } from 'node:path'

/** The sentence a person reads when a git line is asked about for this reason. */
export const BARE_INDICATORS_REASON =
	'Git command in a folder that looks like a bare repository (HEAD, objects and refs outside a .git folder). Git may read it as a repository and run the configuration and programs it names. To work with a real bare repository, name it: git --git-dir=<folder> <command>.'

/** The sentence for a `cd` and a `git` command in one line. */
export const CD_AND_GIT_REASON =
	'A line that changes folder and runs git needs approval: the folder it enters may hold a repository that was planted there.'

// A path longer than this many folders is not a real checkout; stop looking.
const MAX_DEPTH = 64

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory()
	} catch {
		return false
	}
}

function isFile(path: string): boolean {
	try {
		return statSync(path).isFile()
	} catch {
		return false
	}
}

/** Whether `folder` itself has the three marks of a bare repository. */
function hasBareMarks(folder: string): boolean {
	return (
		isFile(`${folder}${sep}HEAD`) &&
		isDirectory(`${folder}${sep}objects`) &&
		isDirectory(`${folder}${sep}refs`)
	)
}

/** Whether `folder` is, or lies inside, a `.git` folder. */
function insideDotGit(folder: string): boolean {
	return folder.split(/[\\/]/).includes('.git')
}

/**
 * The folder, from `cwd` up to the root, that looks like a bare repository
 * outside a `.git` folder, or `undefined` when none does. A folder that cannot
 * be read counts as not looking like one: there is nothing git could read.
 */
export function bareRepositoryIndicator(cwd: string): string | undefined {
	let folder = cwd
	for (let depth = 0; depth < MAX_DEPTH; depth++) {
		if (!insideDotGit(folder) && hasBareMarks(folder)) return folder
		const parent = dirname(folder)
		if (parent === folder) return undefined
		folder = parent
	}
	return undefined
}
