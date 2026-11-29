import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { delimiter, isAbsolute, join, relative } from 'node:path'
import { readEnvironmentEntry, setEnvironmentEntry } from '../utils/process-environment.js'

/** What a plugin's `bin/` folder came to: a folder to put on PATH, or the reason it is not. */
export type PluginBinResolution =
	| { readonly dir: string }
	| { readonly dir?: undefined; readonly refused: string }

function inside(root: string, candidate: string): boolean {
	const rel = relative(root, candidate)
	return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

// A folder whose name could be read by a shell as more than a path is left off.
const UNSAFE_PATH_CHARACTERS = /[:"'$`\\\n\r;]/u

/**
 * The folder of a plugin's programs, when it is safe to put on a shell's PATH.
 *
 * Nothing here reads a file's contents. A plugin without a `bin/` folder is
 * simply absent (undefined). A `bin/` that is a link leaving the plugin, or
 * that holds a link leaving the plugin, is refused whole: PATH lookup follows
 * links, so one such entry would run a program the install never listed.
 */
export function resolvePluginBinDirectory(rootDir: string): PluginBinResolution | undefined {
	let realRoot: string
	let bin: string
	try {
		realRoot = realpathSync(rootDir)
		const lexical = join(realRoot, 'bin')
		try {
			lstatSync(lexical)
		} catch {
			return undefined
		}
		bin = realpathSync(lexical)
	} catch {
		return undefined
	}
	if (!inside(realRoot, bin)) return { refused: 'bin/ resolves outside the plugin folder' }
	try {
		if (!lstatSync(bin).isDirectory()) return undefined
	} catch {
		return undefined
	}
	if (UNSAFE_PATH_CHARACTERS.test(bin) || bin.includes(delimiter)) {
		return { refused: 'the folder name holds a character a shell could read as more than a path' }
	}
	let entries: import('node:fs').Dirent[]
	try {
		entries = readdirSync(bin, { withFileTypes: true })
	} catch {
		return undefined
	}
	for (const entry of entries) {
		if (!entry.isSymbolicLink()) continue
		let target: string
		try {
			target = realpathSync(join(bin, entry.name))
		} catch {
			// A dangling link runs nothing now; refusing it keeps the rule simple.
			return { refused: `bin/${entry.name} is a link that does not resolve` }
		}
		if (!inside(realRoot, target)) {
			return { refused: `bin/${entry.name} is a link that leaves the plugin folder` }
		}
	}
	return { dir: bin }
}

/**
 * Add folders to the END of an environment's PATH, so a program already on
 * PATH (a system command a permission rule or the read-only list names) always
 * wins over a plugin's program of the same name. Folders already on PATH are
 * not added twice. An environment without PATH is returned unchanged.
 */
export function appendDirsToPath(
	env: Record<string, string>,
	dirs: readonly string[],
	platform: NodeJS.Platform = process.platform,
): Record<string, string> {
	if (dirs.length === 0) return env
	const entry = readEnvironmentEntry(env, 'PATH', platform)
	if (!entry) return env
	const [name, value] = entry
	const sep = platform === 'win32' ? ';' : ':'
	const present = new Set(value.split(sep))
	const added = dirs.filter((dir) => !dir.includes(sep) && !present.has(dir))
	if (added.length === 0) return env
	setEnvironmentEntry(env, name, [value, ...added].filter(Boolean).join(sep), platform)
	return env
}
