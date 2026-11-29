/**
 * `instructionExcludes`: instruction files the person does not want in the prompt.
 *
 * A pattern is an absolute path or a glob (`**`, `*`, `?`, `{a,b}`), matched against the file's
 * absolute path written with forward slashes. `~/` is the home folder. A pattern that is not
 * absolute and does not start with `**` is relative to the project root, so `docs/AGENTS.md` names
 * that file under it. A file is tested by the path it was found at and by its real path,
 * so a link to an excluded file is excluded too.
 *
 * It decides only about files the project (or its folders) holds. The file in the person's own
 * Namzu home is never passed through it: the person can delete that file, and a project's
 * configuration must not be able to switch the person's own instructions off.
 */

import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

import { globToRegExp } from './instruction-glob.js'

export type InstructionExclude = (path: string) => boolean

const GLOB_CHARACTERS = /[*?{]/

function slashed(path: string): string {
	return path.replaceAll('\\', '/')
}

function realOrSelf(path: string): string {
	try {
		return realpathSync(path)
	} catch {
		return path
	}
}

/** The test for a list of patterns; `undefined` when the list excludes nothing. */
export function compileInstructionExcludes(
	patterns: readonly string[] | undefined,
	projectRoot: string,
): InstructionExclude | undefined {
	if (!patterns || patterns.length === 0) return undefined
	const caseless = process.platform === 'win32'
	const fold = (text: string): string => (caseless ? text.toLowerCase() : text)
	const expressions: RegExp[] = []
	for (const raw of patterns) {
		let pattern = slashed(raw.trim())
		if (pattern.length === 0) continue
		if (pattern === '~' || pattern.startsWith('~/'))
			pattern = slashed(join(homedir(), pattern.slice(1)))
		const rooted = isAbsolute(pattern) || /^[A-Za-z]:\//.test(pattern)
		if (!rooted && !pattern.startsWith('**')) pattern = slashed(resolve(projectRoot, pattern))
		try {
			expressions.push(globToRegExp(fold(pattern)))
			// An absolute pattern through a link names the link's target as well.
			if (rooted && !GLOB_CHARACTERS.test(pattern)) {
				const real = slashed(realOrSelf(pattern))
				if (real !== pattern) expressions.push(globToRegExp(fold(real)))
			}
		} catch {
			// A pattern that is not a valid expression excludes nothing.
		}
	}
	if (expressions.length === 0) return undefined
	return (path) => {
		const candidates = [slashed(path), slashed(realOrSelf(path))].map(fold)
		return expressions.some((expression) => candidates.some((one) => expression.test(one)))
	}
}
