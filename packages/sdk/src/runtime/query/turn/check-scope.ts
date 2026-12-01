/**
 * Whether a later run of a check says what an earlier failed run of it would
 * have said, had it passed.
 *
 * The outcome record keys a check by its command line, so the same suite run
 * once for a single file and later for its whole folder, or once with a
 * reporter flag and once with an environment variable, reads as two commands
 * and the first failure would stand for the rest of the turn beside a final
 * state that passes. A pass of a run that includes everything the failed run
 * ran, with nothing narrowing it, settles the failure. Anything the reading
 * cannot place (a different program, a different option, a path outside the
 * later run's paths, a filter the later run adds) leaves the failure standing. A
 * run under a different program prefix (a root-level `pnpm exec biome check` against an
 * in-package `biome check`) is not matched and also leaves it standing.
 */

/** Words of a command line; a quoted run is one word. */
function words(line: string): string[] {
	const out: string[] = []
	for (const match of line.matchAll(/'[^']*'|"[^"]*"|\S+/gu)) out.push(match[0])
	return out
}

/** Flags that narrow what a test run runs, with a value in the next word. */
const FILTER_WITH_VALUE = new Set(['-t', '--testNamePattern', '-k', '--grep', '-g'])

/** A file or folder; `@scope/package` names a workspace package, not a path. */
const looksLikePath = (word: string): boolean =>
	!word.startsWith('-') &&
	!word.startsWith('@') &&
	(word.includes('/') || /\.[cm]?[jt]sx?$/u.test(word))

interface Scope {
	readonly program: string
	readonly options: readonly string[]
	readonly paths: readonly string[]
	readonly filtered: boolean
}

function scopeOf(command: string): Scope | undefined {
	const all = words(command)
	while (all.length > 0 && /^[A-Za-z_]\w*=/u.test(all[0] as string)) all.shift()
	const program: string[] = []
	const options: string[] = []
	const paths: string[] = []
	let filtered = false
	let seenPath = false
	for (let at = 0; at < all.length; at++) {
		const word = all[at] as string
		if (word === '--') continue
		if (FILTER_WITH_VALUE.has(word)) {
			filtered = true
			at++
			continue
		}
		if (/^--(?:testNamePattern|grep)=/u.test(word)) {
			filtered = true
			continue
		}
		if (word.startsWith('--reporter')) {
			// `--reporter=dot` and `--reporter dot` change how the answer is drawn, not what runs.
			if (!word.includes('=')) at++
			continue
		}
		if (looksLikePath(word)) {
			seenPath = true
			paths.push(word.replace(/\/+$/u, ''))
		} else if (word.startsWith('-') && program.length > 0) options.push(word)
		else if (!seenPath) program.push(word)
		else return undefined
	}
	if (program.length === 0) return undefined
	return { program: program.join(' '), options: options.sort(), paths, filtered }
}

/** True when a passing `later` run covers everything a failed `earlier` run ran. */
export function laterRunCovers(later: string, earlier: string): boolean {
	const after = scopeOf(later)
	const before = scopeOf(earlier)
	if (after === undefined || before === undefined) return false
	if (after.filtered || after.program !== before.program) return false
	if (before.options.some((option) => !after.options.includes(option))) return false
	// A run with no path names the whole of what its program checks, so it covers any
	// earlier run of that program; an earlier path-less run is covered only by another.
	if (after.paths.length === 0) return true
	if (before.paths.length === 0) return false
	return before.paths.every((path) =>
		after.paths.some((held) => path === held || path.startsWith(`${held}/`)),
	)
}
