import { existsSync, readFileSync } from 'node:fs'
import nodeModule from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * One SDK for the CLI and the optional packages that declare it as a peer.
 *
 * The CLI carries its own copy of `@namzu/sdk`, merged into its bundle. `@namzu/browser` is not
 * merged (it is optional, and found by name), and it imports `@namzu/sdk` from the installed
 * package: a second copy, about a thousand files that were compiled and linked again just to
 * reach a handful of helpers (measured: about 350 ms of the start, before the first prompt takes
 * input). A peer dependency asks for the host's copy, so the browser package's import is pointed
 * at the bundle's own, which is already loaded.
 *
 * Only `@namzu/browser`, and only its `@namzu/sdk` import: a package that keeps state in the SDK
 * (telemetry registers a tracer and a meter there) keeps the instance it has always had. Where
 * `module.registerHooks` does not exist (before Node 22.15) or the shared module is not beside
 * this one (a source checkout, a test), nothing is installed and the package loads its own copy,
 * as before.
 */

/** The packages whose `@namzu/sdk` import is pointed at the bundle's copy. */
export const SDK_PEER_PACKAGES: ReadonlySet<string> = new Set(['@namzu/browser'])

type ResolveResult = { url: string; format?: string; shortCircuit?: boolean }
type ResolveContext = { parentURL?: string }
type ResolveHook = (
	specifier: string,
	context: ResolveContext,
	nextResolve: (specifier: string, context?: ResolveContext) => ResolveResult,
) => ResolveResult

export interface SdkPeerHookOptions {
	/** Where the SDK module of this bundle lives. */
	readonly peerUrl: URL
	/** The `node:module` surface; a test supplies its own. */
	readonly module?: {
		readonly registerHooks?: (hooks: { resolve: ResolveHook }) => { deregister(): void }
	}
	/** Whether a file exists; a test supplies its own. */
	readonly exists?: (path: string) => boolean
	/** The name of the package that holds a file, or undefined; a test supplies its own. */
	readonly packageNameOf?: (file: string) => string | undefined
}

export type SdkPeerHookOutcome =
	| { readonly state: 'installed'; readonly deregister: () => void }
	| { readonly state: 'skipped'; readonly reason: string }

/** The `name` of the nearest `package.json` above `file`, remembered per directory. */
export function createPackageNameLookup(): (file: string) => string | undefined {
	const byDirectory = new Map<string, string | undefined>()
	return (file) => {
		const visited: string[] = []
		let dir = dirname(file)
		let found: string | undefined
		for (;;) {
			if (byDirectory.has(dir)) {
				found = byDirectory.get(dir)
				break
			}
			visited.push(dir)
			const manifest = join(dir, 'package.json')
			if (existsSync(manifest)) {
				try {
					const name = (JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown }).name
					found = typeof name === 'string' ? name : undefined
				} catch {
					found = undefined
				}
				break
			}
			const parent = dirname(dir)
			if (parent === dir) break
			dir = parent
		}
		for (const seen of visited) byDirectory.set(seen, found)
		return found
	}
}

export function installSdkPeerHook(options: SdkPeerHookOptions): SdkPeerHookOutcome {
	const mod = options.module ?? (nodeModule as NonNullable<SdkPeerHookOptions['module']>)
	if (typeof mod.registerHooks !== 'function') {
		return { state: 'skipped', reason: 'this Node has no module.registerHooks' }
	}
	const exists = options.exists ?? existsSync
	let peerPath: string
	try {
		peerPath = fileURLToPath(options.peerUrl)
	} catch {
		return { state: 'skipped', reason: 'the shared SDK module has no file address' }
	}
	if (!exists(peerPath)) return { state: 'skipped', reason: 'the shared SDK module is not built' }
	const packageNameOf = options.packageNameOf ?? createPackageNameLookup()
	const peerHref = options.peerUrl.href
	try {
		const handle = mod.registerHooks({
			resolve(specifier, context, nextResolve) {
				if (specifier !== '@namzu/sdk') return nextResolve(specifier, context)
				const parent = context.parentURL
				if (!parent?.startsWith('file:')) return nextResolve(specifier, context)
				let name: string | undefined
				try {
					name = packageNameOf(fileURLToPath(parent))
				} catch {
					name = undefined
				}
				if (name === undefined || !SDK_PEER_PACKAGES.has(name)) {
					return nextResolve(specifier, context)
				}
				return { url: peerHref, format: 'module', shortCircuit: true }
			},
		})
		return { state: 'installed', deregister: () => handle.deregister() }
	} catch (error) {
		return { state: 'skipped', reason: error instanceof Error ? error.message : String(error) }
	}
}
