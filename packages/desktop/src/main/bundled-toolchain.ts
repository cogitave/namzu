import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync } from 'node:fs'
import { delimiter, join } from 'node:path'

/**
 * The tools an installed Desktop carries so nothing has to be installed by hand: a Node (the app's
 * own, run as Node), the npm and npx that go with it, and on Windows a portable Git. They live under
 * `<resources>/toolchain` (staged by `scripts/stage-toolchain.mjs`). This module decides, once per
 * engine start, which of them the engine gets on its PATH; the machine's own tools always win for
 * git, and for Node unless the person asked for the app's.
 */

/** The oldest Node a machine's own is trusted with: the same line the engine itself needs. */
export const MIN_SYSTEM_NODE = { major: 22, minor: 13 } as const

/** The folder name under `<resources>`. */
export const TOOLCHAIN_FOLDER = 'toolchain'

export interface ToolchainLayout {
	root: string
	/** Shims for `node`, `npm` and `npx`. */
	bin: string
	/** Folder holding `git` (or `git.exe`) on Windows. */
	gitBin: string
}

export function toolchainLayout(resourcesPath: string): ToolchainLayout {
	const root = join(resourcesPath, TOOLCHAIN_FOLDER)
	return { root, bin: join(root, 'bin'), gitBin: join(root, 'git', 'cmd') }
}

/** `v22.13.1` (what `node --version` prints) as a number pair, or undefined when it is not a version. */
export function parseNodeVersion(output: string): { major: number; minor: number } | undefined {
	const match = /^v?(\d+)\.(\d+)\.\d+/.exec(output.trim())
	return match ? { major: Number(match[1]), minor: Number(match[2]) } : undefined
}

export function nodeIsNewEnough(output: string): boolean {
	const version = parseNodeVersion(output)
	if (!version) return false
	return (
		version.major > MIN_SYSTEM_NODE.major ||
		(version.major === MIN_SYSTEM_NODE.major && version.minor >= MIN_SYSTEM_NODE.minor)
	)
}

/** The PATH value of an environment, whichever way Windows spelled its name. */
export function pathKey(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
	if (platform !== 'win32') return 'PATH'
	return Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'Path'
}

/** The first file of `names` found in a PATH folder, as a full path, or undefined. */
export function findOnPath(
	names: readonly string[],
	pathValue: string | undefined,
	isFile: (path: string) => boolean,
): string | undefined {
	for (const folder of (pathValue ?? '').split(delimiter)) {
		if (!folder) continue
		for (const name of names) {
			const candidate = join(folder, name)
			if (isFile(candidate)) return candidate
		}
	}
	return undefined
}

const regularFile = (path: string): boolean => {
	try {
		return lstatSync(path).isFile()
	} catch {
		return false
	}
}

const versions = new Map<string, string | undefined>()

/** What `node --version` prints for the program at `path`, or undefined when it does not run. Asked once per path. */
export function runNodeVersion(path: string): string | undefined {
	if (versions.has(path)) return versions.get(path)
	const output = readNodeVersion(path)
	versions.set(path, output)
	return output
}

function readNodeVersion(path: string): string | undefined {
	try {
		return execFileSync(path, ['--version'], {
			encoding: 'utf8',
			timeout: 3000,
			windowsHide: true,
			env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
		})
	} catch {
		return undefined
	}
}

export interface ToolchainInput {
	platform: NodeJS.Platform
	/** `<resources>/toolchain` exists; false for an unpacked app or a build without it. */
	layout: ToolchainLayout | undefined
	env: NodeJS.ProcessEnv
	/** The person asked for the app's own Node whatever the machine has. */
	alwaysBundledNode: boolean
	/** Test seams. */
	isFile?: (path: string) => boolean
	versionOf?: (path: string) => string | undefined
}

export interface ToolchainPlan {
	node: 'system' | 'bundled'
	git: 'system' | 'bundled' | 'missing'
	/** Folders put before the machine's own PATH. */
	prepend: string[]
	/** Folders put after it. */
	append: string[]
}

/** Which tools the engine runs on, and where they go on its PATH. Reads the file system; changes nothing. */
export function planToolchain(input: ToolchainInput): ToolchainPlan {
	const win = input.platform === 'win32'
	const isFile = input.isFile ?? regularFile
	const versionOf = input.versionOf ?? runNodeVersion
	const path = input.env[pathKey(input.env, input.platform)]
	const plan: ToolchainPlan = { node: 'system', git: 'system', prepend: [], append: [] }
	if (!input.layout) {
		plan.git = findOnPath(win ? ['git.exe'] : ['git'], path, isFile) ? 'system' : 'missing'
		return plan
	}
	const systemNode = findOnPath(win ? ['node.exe'] : ['node'], path, isFile)
	const usable = systemNode !== undefined && nodeIsNewEnough(versionOf(systemNode) ?? '')
	if (input.alwaysBundledNode || !usable) {
		plan.node = 'bundled'
		plan.prepend.push(input.layout.bin)
	} else {
		// The machine's Node stays first; the shims only supply a tool it lacks (npm or npx).
		plan.append.push(input.layout.bin)
	}
	if (findOnPath(win ? ['git.exe'] : ['git'], path, isFile)) plan.git = 'system'
	else if (win && isFile(join(input.layout.gitBin, 'git.exe'))) {
		plan.git = 'bundled'
		plan.append.push(input.layout.gitBin)
	} else plan.git = 'missing'
	return plan
}

/** The environment of a tool the engine starts: the plan's folders on PATH, and what the engine reads to match. */
export function applyToolchain(
	env: NodeJS.ProcessEnv,
	plan: ToolchainPlan,
	layout: ToolchainLayout | undefined,
	platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
	if (!layout) return env
	const key = pathKey(env, platform)
	const current = (env[key] ?? '').split(delimiter).filter(Boolean)
	const path = [...plan.prepend, ...current, ...plan.append].join(delimiter)
	return {
		...env,
		[key]: path,
		NAMZU_TOOLCHAIN_DIR: layout.root,
		NAMZU_TOOLCHAIN_NODE: plan.node,
	}
}

export interface ToolchainHandle {
	/** The environment to start the engine, or a tool of it, with. Plans again at each call, so a changed setting applies at the next start. */
	env(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv
	/** The last plan, for diagnostics. */
	lastPlan(): ToolchainPlan | undefined
}

/** The toolchain of a running app. `layout` is undefined when the app carries none. */
export function createToolchain(options: {
	platform: NodeJS.Platform
	resourcesPath: string | undefined
	isPackaged: boolean
	alwaysBundledNode: () => boolean
	exists?: (path: string) => boolean
	plan?: (input: ToolchainInput) => ToolchainPlan
}): ToolchainHandle {
	const exists = options.exists ?? existsSync
	const layout =
		options.isPackaged && options.resourcesPath ? toolchainLayout(options.resourcesPath) : undefined
	const present = layout && exists(layout.bin) ? layout : undefined
	let last: ToolchainPlan | undefined
	return {
		env(base) {
			const plan = (options.plan ?? planToolchain)({
				platform: options.platform,
				layout: present,
				env: base,
				// Only asked when the app carries a toolchain: an unpacked app never reads the setting.
				alwaysBundledNode: present ? options.alwaysBundledNode() : false,
			})
			last = plan
			return applyToolchain(base, plan, present, options.platform)
		},
		lastPlan: () => last,
	}
}
