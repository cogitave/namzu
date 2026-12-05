import { constants, accessSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'

export class NoLinuxPackageManagerError extends Error {
	constructor(manager: string) {
		super(
			`No Linux ${manager} was found next to this Node or on PATH; Windows ${manager} cannot install into a Linux folder`,
		)
	}
}

function mountInfo(): string {
	try {
		return readFileSync('/proc/self/mountinfo', 'utf8')
	} catch {
		return ''
	}
}

function windowsMounts(info: string): string[] {
	const mounts: string[] = []
	for (const line of info.split('\n')) {
		const [mount, filesystem] = line.split(' - ')
		if (!filesystem || !/^(?:drvfs |9p (?:[a-z]:|.*\baname=drvfs\b))/i.test(filesystem)) continue
		const path = mount?.split(' ')[4]
		if (path) {
			mounts.push(
				path.replace(/\\([0-7]{3})/g, (_, octal: string) =>
					String.fromCharCode(Number.parseInt(octal, 8)),
				),
			)
		}
	}
	return mounts
}

function usableFile(path: string, mode: number, mounts: readonly string[]): boolean {
	const allowed = (candidate: string): boolean =>
		!/^\/mnt\/[a-z](?:\/|$)/i.test(candidate) &&
		!/\.(?:cmd|exe|bat|ps1)$/i.test(candidate) &&
		!mounts.some((mount) => candidate === mount || candidate.startsWith(`${mount}/`))
	try {
		if (!allowed(path) || !allowed(realpathSync(path)) || !statSync(path).isFile()) return false
		accessSync(path, mode)
		return true
	} catch {
		return false
	}
}

/**
 * On POSIX, select a native package manager before spawning.
 * Native Windows cannot execute npm.cmd with shell:false. Use the npm CLI
 * bundled with the Node runtime running Namzu, keeping every argument literal.
 * Custom PATH wrappers are not interpreted or silently selected in its place.
 */
export function resolveNpmInvocation(
	executable: string,
	args: readonly string[],
	platform: NodeJS.Platform = process.platform,
	nodeExecutable: string = process.execPath,
	searchPath: string = process.env.PATH ?? '',
	readMountInfo: () => string = mountInfo,
): { readonly executable: string; readonly args: readonly string[] } {
	const npm = executable === 'npm' || executable === 'npm.cmd'
	if (platform !== 'win32' && (npm || executable === 'pnpm')) {
		const manager = npm ? 'npm' : 'pnpm'
		const mounts = platform === 'linux' ? windowsMounts(readMountInfo()) : []
		const bin = dirname(resolve(nodeExecutable))
		const sibling = join(bin, manager)
		if (usableFile(sibling, constants.X_OK, mounts)) return { executable: sibling, args }

		if (npm) {
			const npmCli = join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
			if (
				usableFile(npmCli, constants.R_OK, mounts) &&
				usableFile(resolve(nodeExecutable), constants.X_OK, mounts)
			) {
				return { executable: nodeExecutable, args: [npmCli, ...args] }
			}
		}
		for (const directory of searchPath.split(delimiter)) {
			if (!directory) continue
			const candidate = resolve(directory, manager)
			if (usableFile(candidate, constants.X_OK, mounts)) return { executable: candidate, args }
		}
		throw new NoLinuxPackageManagerError(manager)
	}
	if (!npm) return { executable, args }
	const npmCli = join(dirname(nodeExecutable), 'node_modules', 'npm', 'bin', 'npm-cli.js')
	try {
		if (statSync(npmCli).isFile()) {
			return { executable: nodeExecutable, args: [npmCli, ...args] }
		}
	} catch {
		// Give the same actionable refusal for absent or unreadable bundles.
	}
	throw new Error(
		`npm’s JavaScript entry point is unavailable at ${npmCli}. Namzu uses the npm bundled with its Node runtime on Windows. Repair that Node installation or run npm manually; custom PATH wrappers are not used.`,
	)
}
