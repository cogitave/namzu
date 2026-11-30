/**
 * Git configuration carried in the environment of a command.
 *
 * A folder that looks like a bare repository (`HEAD`, `objects/`, `refs/` and a
 * `config` outside a `.git` folder) is read by git as a repository when git is
 * started inside it, and its `config` can name a program for git to run
 * (`core.fsmonitor`) before it prints anything. A model in a mode that allows
 * edits can write such a folder, and a later read-only looking `git status`
 * from inside it then runs that program. So every git a session starts is
 * given the same three settings, through git's own `GIT_CONFIG_COUNT`
 * variables, which beat a repository's `config`:
 *
 * - `safe.bareRepository=explicit`: git only treats a folder as a bare
 *   repository when it is named (`--git-dir=.`, `GIT_DIR`), never because the
 *   current folder happens to look like one.
 * - `core.fsmonitor=` (empty): no file-system monitor program is started.
 * - `core.hooksPath` (host-side calls only): no hook runs. The model's own
 *   commands keep their hooks, because a person's `pre-commit` is part of how
 *   the project wants commits made.
 *
 * The entries are appended after whatever `GIT_CONFIG_COUNT` the caller
 * already set, so a caller's own entries survive and these win a key they
 * share. Applying the helper twice changes nothing. A count that is not a
 * non-negative whole number is not trusted: it is read as zero, so the
 * settings still apply.
 *
 * git older than 2.31 ignores `GIT_CONFIG_COUNT`, and older than 2.38 does not
 * know `safe.bareRepository`; there the helper is inert, not harmful.
 */

/** One `key=value` pair of git configuration. */
export type GitConfigEntry = readonly [key: string, value: string]

/** The settings every git a session starts carries. */
export const SAFE_GIT_CONFIG: readonly GitConfigEntry[] = Object.freeze([
	['safe.bareRepository', 'explicit'] as const,
	['core.fsmonitor', ''] as const,
])

/** The null device git accepts as a hooks folder, so no hook runs. */
export function nullHooksPath(platform: NodeJS.Platform = process.platform): string {
	return platform === 'win32' ? '\\\\.\\NUL' : '/dev/null'
}

/** The settings for git run by the host itself: the above, and no hooks. */
export function hostGitConfig(platform: NodeJS.Platform = process.platform): GitConfigEntry[] {
	return [...SAFE_GIT_CONFIG, ['core.hooksPath', nullHooksPath(platform)] as const]
}

// A count past this is not a real list of settings; reading it as zero keeps a
// hostile value from making the helper loop.
const MAX_ENTRIES = 4096

function readCount(raw: string | undefined): number {
	if (raw === undefined) return 0
	const text = raw.trim()
	if (!/^\d+$/.test(text)) return 0
	const n = Number(text)
	return Number.isSafeInteger(n) && n <= MAX_ENTRIES ? n : 0
}

function findKey(env: Record<string, string | undefined>, name: string): string | undefined {
	if (Object.hasOwn(env, name)) return name
	const upper = name.toUpperCase()
	return Object.keys(env).find((k) => k.toUpperCase() === upper)
}

/**
 * Return a copy of `env` with `entries` appended to its git configuration.
 * Never mutates its input.
 */
export function withGitConfig<E extends Record<string, string | undefined>>(
	env: E,
	entries: readonly GitConfigEntry[],
): E {
	const out: Record<string, string | undefined> = { ...env }
	const countKey = findKey(out, 'GIT_CONFIG_COUNT')
	const count = readCount(countKey === undefined ? undefined : out[countKey])
	if (countKey !== undefined && countKey !== 'GIT_CONFIG_COUNT') delete out[countKey]

	// The last value each key holds among the entries already there.
	const last = new Map<string, string>()
	for (let i = 0; i < count; i++) {
		const k = out[`GIT_CONFIG_KEY_${i}`]
		const v = out[`GIT_CONFIG_VALUE_${i}`]
		if (k !== undefined && v !== undefined) last.set(k.toLowerCase(), v)
	}

	let next = count
	for (const [key, value] of entries) {
		if (last.get(key.toLowerCase()) === value) continue
		out[`GIT_CONFIG_KEY_${next}`] = key
		out[`GIT_CONFIG_VALUE_${next}`] = value
		last.set(key.toLowerCase(), value)
		next++
	}
	out.GIT_CONFIG_COUNT = String(next)
	return out as E
}

/** `env` with the settings a command a model started carries. */
export function withSafeGitConfig<E extends Record<string, string | undefined>>(env: E): E {
	return withGitConfig(env, SAFE_GIT_CONFIG)
}

/** `env` with the full settings for git the host itself runs. */
export function withHostGitConfig<E extends Record<string, string | undefined>>(env: E): E {
	return withGitConfig(env, hostGitConfig())
}

/**
 * A copy of `base` (the process environment by default) with the full settings
 * for git the host itself runs, for an `execFile('git', ...)` that names no
 * environment of its own: `{ env: hostGitEnv() }`.
 */
export function hostGitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	return withHostGitConfig({ ...base })
}

/** The program name without folder or Windows extension, lower case. */
function programName(command: string): string {
	const base = command.split(/[\\/]/).pop() ?? command
	return base.replace(/\.(exe|cmd|bat|com)$/i, '').toLowerCase()
}

/** Whether `command` starts git itself rather than a shell or another program. */
export function isGitProgram(command: string): boolean {
	return programName(command) === 'git'
}
