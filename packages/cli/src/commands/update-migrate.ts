/**
 * `namzu update --migrate`: the way out for a copy Namzu will not replace by itself (a private
 * folder, an unrecognized layout). It installs the verified registry release as a global npm
 * installation in the Namzu home, where `namzu update` and the background updater work, and
 * points the launcher at it when the launcher is one it can recognize. The old copy is never
 * deleted: going back is pointing the launcher at it again.
 */

import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import { EXIT_FAIL, EXIT_OK, EXIT_UNAVAILABLE } from '../exit-codes.js'
import {
	PUBLIC_REGISTRY,
	fetchFromRegistry,
	npmInstallArgs,
} from '../integrations/auto-update/apply.js'
import { DownloadError } from '../integrations/auto-update/download.js'
import type { InstallKind } from '../integrations/auto-update/install-kind.js'
import { describeInstall, describeRefusal } from '../integrations/auto-update/install-plan.js'
import { acquireUpdateLock, installScope } from '../integrations/auto-update/state.js'
import type { NpmUpdateRequest } from '../integrations/npm-global.js'
import type { NamzuRelease } from '../integrations/updates.js'
import type { CommandDef } from './types.js'

export interface MigrateDeps {
	readonly currentVersion: string
	readonly platform: NodeJS.Platform
	/** The Namzu home: the global prefix the new copy goes into. */
	readonly home: string
	readonly fetchTarball?: (release: NamzuRelease, file: string) => Promise<void>
	readonly runNpm: (request: NpmUpdateRequest) => Promise<number>
	readonly installedVersion: (packageRoot: string) => string
	readonly smokeTest: (root: string, version: string) => Promise<boolean>
	/** The launcher script a person runs as `namzu`; absent where there is none to repoint. */
	readonly launcherPath?: string
	/** Ask the person one yes/no question; absent when nobody can answer (then `--yes` is needed). */
	readonly confirm?: (question: string) => Promise<boolean>
}

export interface MigrateInput {
	readonly deps: MigrateDeps
	readonly ctx: Parameters<CommandDef['handler']>[0]['ctx']
	readonly install: InstallKind
	readonly release: NamzuRelease
	readonly yes: boolean
}

/** Where the new copy lands and the program npm writes for it. */
export function migrateTarget(home: string, platform: NodeJS.Platform) {
	return platform === 'win32'
		? {
				root: join(home, 'node_modules', '@namzu', 'cli'),
				bin: join(home, 'namzu.cmd'),
			}
		: {
				root: join(home, 'lib', 'node_modules', '@namzu', 'cli'),
				bin: join(home, 'bin', 'namzu'),
			}
}

/** What happened to the launcher. */
type LauncherResult = { readonly done: true; readonly previous: string } | { readonly done: false }

function repointLauncher(
	path: string,
	oldRoot: string,
	oldDir: string,
	newBin: string,
): LauncherResult {
	const info = lstatSyncSafe(path)
	if (!info) return { done: false }
	const mentionsOld = (text: string) => text.includes(oldRoot) || text.includes(oldDir)
	try {
		if (info.isSymbolicLink()) {
			const target = readlinkSync(path)
			if (!mentionsOld(target)) return { done: false }
			rmSync(path, { force: true })
			symlinkSync(newBin, path)
			return { done: true, previous: target }
		}
		if (!info.isFile()) return { done: false }
		const text = readFileSync(path, 'utf8')
		if (!mentionsOld(text) || text.length > 4096) return { done: false }
		const staged = `${path}.migrating-${process.pid}`
		writeFileSync(staged, `#!/bin/sh\nexec "${newBin}" "$@"\n`, { mode: 0o755 })
		renameSync(staged, path)
		return { done: true, previous: text.trim() }
	} catch {
		return { done: false }
	}
}

function lstatSyncSafe(path: string) {
	try {
		return lstatSync(path)
	} catch {
		return null
	}
}

export async function migrateInstall(input: MigrateInput): Promise<number> {
	const { deps, ctx, install, release, yes } = input
	const version = release.version
	const plan = describeInstall({ install, version, platform: deps.platform, home: deps.home })

	if (install.kind === 'npm-global' || install.kind === 'pnpm-global') {
		ctx.formatter.print({
			text: `This copy is already a global ${install.kind === 'pnpm-global' ? 'pnpm' : 'npm'} installation, so there is nothing to move. \`namzu update\` keeps it current.`,
			migrated: false,
		})
		return EXIT_OK
	}
	if (!plan.migrate) {
		ctx.formatter.print({ text: describeRefusal(plan, version), migrated: false })
		return EXIT_UNAVAILABLE
	}

	const target = migrateTarget(deps.home, deps.platform)
	const oldDir = install.kind === 'wrapper' ? install.wrapperDir : install.root
	const steps = [
		`Namzu ${version} will be installed as a global npm installation in ${deps.home} (the release is checked against the registry's digest first).`,
		deps.launcherPath
			? `The launcher ${deps.launcherPath} will point at it if it is the one that starts ${install.root}.`
			: `The launcher you start Namzu with is not changed; point it at ${target.bin}.`,
		`The old copy in ${oldDir} is left as it is.`,
	]
	if (!yes) {
		const agreed = deps.confirm ? await deps.confirm(`${steps.join('\n')}\nGo ahead?`) : undefined
		if (!agreed) {
			ctx.formatter.print({
				text: `${steps.join('\n')}\nNothing was changed. ${
					deps.confirm ? 'Run it again and answer yes' : 'Run `namzu update --migrate --yes`'
				} to do it.`,
				migrated: false,
			})
			return EXIT_UNAVAILABLE
		}
	}

	let lock: ReturnType<typeof acquireUpdateLock>
	try {
		mkdirSync(deps.home, { recursive: true })
		lock = acquireUpdateLock({
			home: join(deps.home, '.namzu-update'),
			scope: installScope(deps.home, deps.platform),
		})
	} catch {
		ctx.formatter.error({
			message: 'Could not prepare the folder Namzu keeps update files in, so nothing was changed.',
		})
		return EXIT_FAIL
	}
	if (lock === null) {
		ctx.formatter.error({
			message: 'Another Namzu update is already running. Try again in a moment.',
		})
		return EXIT_FAIL
	}
	const scratch = join(deps.home, '.namzu-update', `migrate-${process.pid}`)
	try {
		mkdirSync(scratch, { recursive: true })
		const file = join(scratch, `namzu-cli-${version}.tgz`)
		try {
			await (deps.fetchTarball ?? fetchFromRegistry(PUBLIC_REGISTRY))(release, file)
		} catch (error) {
			const code = error instanceof DownloadError ? error.code : 'network'
			ctx.formatter.error({
				message: `Could not download Namzu ${version} (${code}). Nothing was changed.`,
			})
			return EXIT_FAIL
		}
		ctx.formatter.info(`Installing Namzu ${version} into ${deps.home}…`)
		let code: number
		try {
			code = await deps.runNpm({
				executable: deps.platform === 'win32' ? 'npm.cmd' : 'npm',
				prefix: deps.home,
				args: npmInstallArgs(deps.home, version, PUBLIC_REGISTRY, file),
			})
		} catch (error) {
			ctx.formatter.error({
				message: `Could not start npm: ${error instanceof Error ? error.message : String(error)}. Your current copy was not touched.`,
			})
			return EXIT_FAIL
		}
		if (code !== 0) {
			ctx.formatter.error({
				message: `npm exited with status ${code}. Your current copy was not touched.`,
			})
			return EXIT_FAIL
		}
		let installed: string
		try {
			installed = deps.installedVersion(target.root)
		} catch {
			installed = ''
		}
		if (installed !== version || !(await deps.smokeTest(target.root, version))) {
			ctx.formatter.error({
				message: `Namzu ${version} was installed in ${deps.home} but did not verify, so nothing was repointed. Your current copy was not touched.`,
			})
			return EXIT_FAIL
		}

		const launcher = deps.launcherPath
			? repointLauncher(deps.launcherPath, install.root, oldDir, target.bin)
			: ({ done: false } as const)
		const closing = launcher.done
			? `The launcher ${deps.launcherPath} now starts the new copy. To go back, restore it to: ${launcher.previous}`
			: `Point the launcher you start Namzu with at ${target.bin}${existsSync(target.bin) ? '' : ' (npm writes it when the install finishes)'}.`
		ctx.formatter.print({
			previous: deps.currentVersion,
			current: installed,
			migrated: true,
			launcherChanged: launcher.done,
			text: `Moved Namzu to a global npm installation in ${deps.home} (version ${installed}). The old copy in ${oldDir} was left as it is.\n${closing}\nFrom now on \`namzu update\` keeps this copy current.`,
		})
		return EXIT_OK
	} finally {
		rmSync(scratch, { recursive: true, force: true })
		lock.release()
	}
}
