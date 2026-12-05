/**
 * How this copy of Namzu was installed, decided only from where the running
 * package sits. Namzu never guesses a package manager: a layout it does not
 * recognise is `unknown`, and only the layouts it owns are ever replaced.
 */

import { constants, accessSync, existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, posix, win32 } from 'node:path'
import { hasGitCheckoutMarker } from '@namzu/sdk'

import { npmGlobalPrefixFor } from '../npm-global.js'

export type InstallKind =
	/** `npm install --global`, including the installer's own `~/.namzu` prefix. */
	| {
			readonly kind: 'npm-global'
			readonly root: string
			readonly prefix: string
			/** The prefix is Namzu's own home (the installer fallback). */
			readonly owned: boolean
			readonly writable: boolean
	  }
	| {
			readonly kind: 'pnpm-global'
			readonly root: string
			/** `…/pnpm/global/<n>`: the folder pnpm keeps the global packages in. */
			readonly globalDir: string
			readonly writable: boolean
	  }
	/** A source checkout. Never updated. */
	| { readonly kind: 'development'; readonly root: string }
	/** `npx`, `pnpm dlx`, `bunx`: a throwaway copy; the next run is the update. */
	| { readonly kind: 'ephemeral'; readonly root: string }
	/** The copy inside the Desktop app, which moves only with the app. */
	| { readonly kind: 'desktop'; readonly root: string }
	/**
	 * A private folder with its own `package.json` and `node_modules/@namzu/cli` inside, that
	 * a script or `npm install --prefix` made. `spec` says what the folder's manifest asks for:
	 * a registry version, or local files (`file:` tarballs, links), which a script owns.
	 */
	| {
			readonly kind: 'wrapper'
			readonly root: string
			readonly wrapperDir: string
			readonly spec: 'registry' | 'local'
	  }
	| { readonly kind: 'unknown'; readonly root: string }

export interface ClassifyInstallInput {
	readonly packageRoot: string
	readonly platform: NodeJS.Platform
	/** The Namzu home, to tell the installer's own prefix from someone else's. */
	readonly namzuHome?: string
	readonly env?: NodeJS.ProcessEnv
	readonly isElectron?: boolean
	readonly exists?: (path: string) => boolean
	readonly writable?: (path: string) => boolean
	/** Reads a text file; throws when it cannot. Defaults to the real file system. */
	readonly readText?: (path: string) => string
}

function writableDir(path: string): boolean {
	try {
		accessSync(path, constants.W_OK)
		return true
	} catch {
		return false
	}
}

function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
	const paths = platform === 'win32' ? win32 : posix
	const left = paths.resolve(a)
	const right = paths.resolve(b)
	return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

/**
 * The global folders pnpm has used. The package a process runs from is one of:
 *
 * - `…/pnpm/global/<n>/.pnpm/@namzu+cli@x/node_modules/@namzu/cli` (the store inside the folder),
 * - `…/pnpm/global/<n>/node_modules/.pnpm/@namzu+cli@x/node_modules/@namzu/cli` (older pnpm keeps
 *   its store under `node_modules`),
 * - `…/pnpm/global/<n>/node_modules/@namzu/cli` (the link, when the path is not resolved).
 */
const PNPM_GLOBAL_STORE = /^(.*[\\/]pnpm[\\/]global[\\/]\d+)[\\/](?:node_modules[\\/])?\.pnpm[\\/]/i
const PNPM_GLOBAL_LINK =
	/^(.*[\\/]pnpm[\\/]global[\\/]\d+)[\\/]node_modules[\\/]@namzu[\\/]cli[\\/]?$/i

/** The `…/pnpm/global/<n>` folder a pnpm-global package root sits in, or null. */
export function pnpmGlobalDirFor(packageRoot: string): string | null {
	return PNPM_GLOBAL_STORE.exec(packageRoot)?.[1] ?? PNPM_GLOBAL_LINK.exec(packageRoot)?.[1] ?? null
}

/**
 * The two places the Desktop app keeps a copy it owns: the one inside the installer
 * (`…/resources/cli`) and one it fetched into its own data folder
 * (`…/kernel/versions/<version>`). Both move only when the app moves them; this program
 * never replaces either, whether or not it is running under the app's own program.
 */
const DESKTOP_KERNEL_ROOT = /[\\/](?:resources[\\/]cli|kernel[\\/]versions[\\/][^\\/]+)[\\/]?$/i

/** Does a manifest's dependency on this package point at local files rather than the registry? */
function isLocalSpec(spec: unknown): boolean {
	return (
		typeof spec === 'string' &&
		/^(file:|link:|portal:|workspace:|\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(spec)
	)
}

/**
 * The private folder a package root sits in as `<folder>/node_modules/@namzu/cli`, when that
 * folder has a `package.json` of its own; its dependency on Namzu says who owns the copy.
 */
function wrapperFor(
	root: string,
	platform: NodeJS.Platform,
	exists: (path: string) => boolean,
	readText: (path: string) => string,
): InstallKind | null {
	const paths = platform === 'win32' ? win32 : posix
	const scope = paths.dirname(root)
	const modules = paths.dirname(scope)
	if (paths.basename(root) !== 'cli' || paths.basename(scope) !== '@namzu') return null
	if (paths.basename(modules) !== 'node_modules') return null
	const wrapperDir = paths.dirname(modules)
	const manifest = paths.join(wrapperDir, 'package.json')
	if (!exists(manifest)) return null
	try {
		const parsed = JSON.parse(readText(manifest)) as {
			dependencies?: Record<string, unknown>
			optionalDependencies?: Record<string, unknown>
		}
		const spec = parsed.dependencies?.['@namzu/cli'] ?? parsed.optionalDependencies?.['@namzu/cli']
		if (spec === undefined) return null
		return { kind: 'wrapper', root, wrapperDir, spec: isLocalSpec(spec) ? 'local' : 'registry' }
	} catch {
		return null
	}
}

export function classifyInstall(input: ClassifyInstallInput): InstallKind {
	const exists = input.exists ?? existsSync
	const canWrite = input.writable ?? writableDir
	const root = input.packageRoot
	const platform = input.platform
	const readText = input.readText ?? ((path: string) => readFileSync(path, 'utf8'))
	const orWrapper = (): InstallKind =>
		wrapperFor(root, platform, exists, readText) ?? { kind: 'unknown', root }

	if (input.isElectron || DESKTOP_KERNEL_ROOT.test(root)) return { kind: 'desktop', root }
	if (/[\\/](_npx|dlx-[^\\/]*|\.bun[\\/]install[\\/]cache|bunx-[^\\/]*)[\\/]/i.test(root)) {
		return { kind: 'ephemeral', root }
	}
	if (
		exists(join(root, 'src')) ||
		exists(join(root, '..', '..', 'pnpm-workspace.yaml')) ||
		hasGitCheckoutMarker(root)
	) {
		return { kind: 'development', root }
	}

	const pnpmDir = pnpmGlobalDirFor(root)
	if (pnpmDir) {
		// pnpm is a `.cmd` shim on Windows, which cannot be started without a shell: tell the person instead.
		const writable = platform !== 'win32' && canWrite(pnpmDir)
		return { kind: 'pnpm-global', root, globalDir: pnpmDir, writable }
	}

	const prefix = npmGlobalPrefixFor(root, platform)
	if (prefix) {
		const owned = input.namzuHome !== undefined && samePath(prefix, input.namzuHome, platform)
		// On Windows `node_modules\@namzu\cli` is also what a project-local install looks like.
		// A real global prefix has the launcher npm wrote beside it, or is Namzu's own home.
		if (platform === 'win32' && !owned && !exists(win32.join(prefix, 'namzu.cmd'))) {
			return orWrapper()
		}
		// npm replaces the package folder inside its scope folder and writes the launcher into the prefix.
		const writable = canWrite(dirname(root)) && canWrite(prefix)
		return { kind: 'npm-global', root, prefix, owned, writable }
	}
	return orWrapper()
}

/** The running package root with symlinks resolved, or the path as given. */
export function realRoot(path: string): string {
	try {
		return realpathSync(path)
	} catch {
		return path
	}
}
