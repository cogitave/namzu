import { readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import { EXIT_FAIL, EXIT_OK, EXIT_UNAVAILABLE, EXIT_USAGE } from '../exit-codes.js'
import {
	PUBLIC_REGISTRY,
	backupPackage,
	describeFailure,
	fetchFromRegistry,
	npmInstallArgs,
	pnpmInstallArgs,
	pruneStaleDownloads,
	reinstallPnpm,
	restorePackage,
	settlePnpmByName,
	smokeTestInstalled,
	tarballPath,
} from '../integrations/auto-update/apply.js'
import { currentInstall } from '../integrations/auto-update/current-install.js'
import { DownloadError } from '../integrations/auto-update/download.js'
import {
	type InstallKind,
	classifyInstall,
	realRoot,
} from '../integrations/auto-update/install-kind.js'
import { describeInstall, describeRefusal } from '../integrations/auto-update/install-plan.js'
import { resolveUpdatePolicy } from '../integrations/auto-update/policy.js'
import { otherRunning } from '../integrations/auto-update/running.js'
import {
	acquireUpdateLock,
	clearInProgress,
	installScope,
	pruneOlderPrevious,
	readLastResult,
	writeInProgress,
} from '../integrations/auto-update/state.js'
import {
	type NpmUpdateRequest,
	npmGlobalPrefixFor,
	removeOwnPowerShellShim,
	runNpmUpdate,
} from '../integrations/npm-global.js'
import { NoLinuxPackageManagerError } from '../integrations/npm-invocation.js'
import { resolveNamzuHome } from '../integrations/state/home.js'
import {
	type NamzuRelease,
	compareVersions,
	fetchNamzuRelease,
	parseUpdateTarget,
} from '../integrations/updates.js'
import type { CommandDef } from './types.js'
import { type MigrateDeps, migrateInstall } from './update-migrate.js'
import { startUpdateProgress } from './update-progress.js'

const HELP = `namzu update — update the active global Namzu installation

Usage:
  namzu update [target] [--check] [--force]
  namzu update --migrate [--yes]

Target is stable, latest, or a version number such as 14.2.1. A version older than the
one running is a downgrade, and the command says so before it installs. Only releases
published on the npm registry can be installed.

Options:
  --check   Check the registry without changing the installation
  --force   Reinstall even when the chosen version is the one already running
  --migrate Move a copy Namzu cannot update by itself (a private folder, an unrecognized
            layout) to a global npm installation in the Namzu home, and point the launcher at it
  --yes     Do not ask before --migrate changes anything
  -h, --help  Show this help`

export { npmGlobalPrefixFor, removeOwnPowerShellShim, runNpmUpdate }
export type { NpmUpdateRequest }

export interface UpdateCommandDeps {
	readonly currentVersion: string
	readonly packageRoot: string
	readonly platform: NodeJS.Platform
	/**
	 * What the registry says a channel (`stable`, `latest`) or one exact version is, with the
	 * digest and address of its tarball.
	 */
	readonly latestRelease: (target: string) => Promise<NamzuRelease>
	/**
	 * Put the tarball at `file`, checked against the release's digest. Left out, it is
	 * downloaded from the registry the release came from.
	 */
	readonly fetchTarball?: (release: NamzuRelease, file: string) => Promise<void>
	readonly runNpm: (request: NpmUpdateRequest) => Promise<number>
	readonly installedVersion: (packageRoot: string) => string
	/** How this copy was installed; left out, it is read from where `packageRoot` sits. */
	readonly install?: InstallKind
	/** The launcher `--migrate` may repoint (`~/.local/bin/namzu`); absent where there is none. */
	readonly launcherPath?: string
	/** Asks the person one yes/no question for `--migrate`; absent when nobody can answer. */
	readonly confirm?: MigrateDeps['confirm']
	/**
	 * After a verified update: ask a running scheduler to finish its runs and
	 * restart on the new code. Best effort; the scheduler also notices by itself.
	 */
	readonly afterUpdate?: () => Promise<void>
	/**
	 * How many other Namzu windows run from the installation that was just replaced. They keep the
	 * old code in memory and can fail to load more of it, so the person is told.
	 */
	readonly windowsOpen?: () => number
	/**
	 * After a verified update on Windows: remove the `namzu.ps1` shim npm wrote
	 * into the global prefix. Defaults to {@link removeOwnPowerShellShim}.
	 */
	readonly removePowerShellShim?: (prefix: string) => void
	/**
	 * Keep the previous version and put it back when an update fails, and
	 * keep two updates from running at once. Left out, the command only
	 * installs and verifies.
	 */
	readonly safety?: {
		/** The Namzu home, where the lock and the kept copy live. */
		readonly home: string
		/** Start the new copy once; true when it answers with `version`. */
		readonly smokeTest: (
			root: string,
			version: string,
			depth?: 'version' | 'session',
		) => Promise<boolean>
	}
}

function scopeFor(
	platform: NodeJS.Platform,
	prefix: string | null,
	pnpmDir: string | null,
): string {
	return installScope(pnpmDir ?? prefix ?? '', platform)
}

function readInstalledVersion(packageRoot: string): string {
	const parsed = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
		name?: unknown
		version?: unknown
	}
	if (parsed.name !== '@namzu/cli') {
		throw new Error('the active package root is not @namzu/cli')
	}
	if (typeof parsed.version !== 'string') {
		throw new Error('the active @namzu/cli package has no readable version')
	}
	return parsed.version
}

const PACKAGE_ROOT = realRoot(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'))

/** One yes/no question on the terminal; undefined without one, so `--yes` is needed. */
async function askOnTerminal(question: string): Promise<boolean> {
	const { createInterface } = await import('node:readline/promises')
	const rl = createInterface({ input: process.stdin, output: process.stdout })
	try {
		return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim())
	} finally {
		rl.close()
	}
}

function safeHome(): string {
	try {
		return resolveNamzuHome()
	} catch {
		return join(PACKAGE_ROOT, '.namzu-updates')
	}
}

const productionDeps: UpdateCommandDeps = {
	currentVersion: readInstalledVersion(PACKAGE_ROOT),
	packageRoot: PACKAGE_ROOT,
	platform: process.platform,
	latestRelease: (target) => fetchNamzuRelease({ channel: target }),
	runNpm: runNpmUpdate,
	installedVersion: readInstalledVersion,
	safety: { home: safeHome(), smokeTest: smokeTestInstalled },
	launcherPath:
		process.platform === 'win32' ? undefined : join(homedir(), '.local', 'bin', 'namzu'),
	...(process.stdin.isTTY && process.stdout.isTTY ? { confirm: askOnTerminal } : {}),
	windowsOpen: () => {
		const found = currentInstall()
		if (!found) return 0
		const { install } = found
		if (install.kind !== 'npm-global' && install.kind !== 'pnpm-global') return 0
		return otherRunning(install, { except: process.pid }).length
	},
	afterUpdate: async () => {
		const [{ callEndpoint, readEndpoint }, { schedulePaths }, { resolveNamzuHome }] =
			await Promise.all([
				import('../schedule/daemon/endpoint.js'),
				import('../schedule/paths.js'),
				import('../integrations/state/home.js'),
			])
		const endpoint = readEndpoint(schedulePaths(resolveNamzuHome()).endpoint)
		if (endpoint) await callEndpoint(endpoint, 'drain-and-restart')
	},
}

interface UpdateFlags {
	readonly check: boolean
	readonly force: boolean
	readonly migrate: boolean
	readonly yes: boolean
	/** The channel or exact version the person named; absent means the configured channel. */
	readonly target?: string
}

function parseArgs(rawArgs: readonly string[]): UpdateFlags | null {
	let check = false
	let force = false
	let migrate = false
	let yes = false
	let target: string | undefined
	for (const arg of rawArgs) {
		if (arg === '--check') check = true
		else if (arg === '--force') force = true
		else if (arg === '--migrate') migrate = true
		else if (arg === '--yes') yes = true
		else if (arg.startsWith('-') || target !== undefined) return null
		else target = arg
	}
	if (target !== undefined) {
		const parsed = parseUpdateTarget(target)
		if (!parsed) return null
		target = parsed.kind === 'channel' ? parsed.channel : parsed.version
	}
	if ((yes && !migrate) || (migrate && (check || force || target !== undefined))) return null
	return { check, force, migrate, yes, ...(target !== undefined ? { target } : {}) }
}

export function createUpdateCommand(deps: UpdateCommandDeps): CommandDef {
	return {
		name: 'update',
		description: 'Update the active global Namzu installation',
		passThrough: true,
		help: HELP,
		handler: async ({ ctx, rawArgs }) => {
			const flags = parseArgs(rawArgs)
			if (!flags) {
				ctx.formatter.error({
					message:
						'Usage: namzu update [stable|latest|<version>] [--check] [--force] | namzu update --migrate [--yes]',
				})
				return EXIT_USAGE
			}

			const policy = resolveUpdatePolicy({
				config: ctx.config.updates,
				env: process.env,
				interactive: true,
			})
			let release: NamzuRelease
			try {
				release = await deps.latestRelease(flags.target ?? policy.channel)
			} catch (error) {
				const text = error instanceof Error ? error.message : String(error)
				const named = flags.target !== undefined
				const exact = named && flags.target !== 'stable' && flags.target !== 'latest'
				ctx.formatter.error({
					message:
						exact && /HTTP 404/.test(text)
							? `Namzu ${flags.target} has not been published, so there is nothing to install.`
							: (named ? flags.target === 'stable' : policy.channel === 'stable') &&
									/HTTP 404/.test(text)
								? 'No stable release has been published yet, so there is nothing to follow. Set the channel to latest to follow new releases.'
								: `Could not check the ${exact ? `Namzu ${flags.target}` : 'latest Namzu'} version: ${text}`,
				})
				return EXIT_UNAVAILABLE
			}

			const latest = release.version
			const install =
				deps.install ??
				classifyInstall({
					packageRoot: deps.packageRoot,
					platform: deps.platform,
					...(deps.safety ? { namzuHome: deps.safety.home } : {}),
					env: process.env,
					isElectron: process.versions.electron !== undefined,
				})
			if (flags.migrate) {
				if (!deps.safety) {
					ctx.formatter.error({ message: 'Namzu has no home folder to move the install into.' })
					return EXIT_UNAVAILABLE
				}
				return migrateInstall({
					deps: {
						currentVersion: deps.currentVersion,
						platform: deps.platform,
						home: deps.safety.home,
						...(deps.fetchTarball ? { fetchTarball: deps.fetchTarball } : {}),
						runNpm: deps.runNpm,
						installedVersion: deps.installedVersion,
						smokeTest: (root, version) =>
							deps.safety?.smokeTest(root, version) ?? Promise.resolve(true),
						...(deps.launcherPath ? { launcherPath: deps.launcherPath } : {}),
						...(deps.confirm ? { confirm: deps.confirm } : {}),
					},
					ctx,
					install,
					release,
					yes: flags.yes,
				})
			}
			const plan = describeInstall({
				install,
				version: latest,
				platform: deps.platform,
				...(deps.safety ? { home: deps.safety.home } : {}),
			})
			const order = compareVersions(latest, deps.currentVersion)
			// Naming a target is a choice to land on exactly that: a lower one is a downgrade.
			// With no target the command only ever moves forward.
			const downgrade = flags.target !== undefined && order < 0
			const reinstall = flags.force && order === 0
			if (order <= 0 && !downgrade && !reinstall) {
				ctx.formatter.print({
					current: deps.currentVersion,
					latest,
					upToDate: true,
					text: `Namzu ${deps.currentVersion} is up to date.`,
				})
				return EXIT_OK
			}

			// One answer for `--check` and for the install itself: a copy Namzu does not replace is
			// never offered `namzu update`, and the person always gets the reason and a command.
			if (!plan.canSelfUpdate) {
				ctx.formatter.print({
					current: deps.currentVersion,
					latest,
					upToDate: false,
					kind: plan.kind,
					canUpdate: false,
					command: plan.command,
					migrate: plan.migrate,
					text: describeRefusal(plan, latest, order > 0),
				})
				return flags.check ? EXIT_OK : EXIT_UNAVAILABLE
			}

			if (flags.check && (downgrade || reinstall)) {
				ctx.formatter.print({
					current: deps.currentVersion,
					latest,
					upToDate: false,
					text: downgrade
						? `Namzu ${latest} is older than the running ${deps.currentVersion}. Run \`namzu update ${latest}\` to go back to it.`
						: `Namzu ${latest} is the running version. Run \`namzu update --force\` to reinstall it.`,
				})
				return EXIT_OK
			}

			if (flags.check) {
				// The record belongs to one install and to one offered version: an old
				// failure for another version or another install says nothing about this one.
				const checkPnpm = install.kind === 'pnpm-global' ? install.globalDir : null
				const checkPrefix = install.kind === 'npm-global' ? install.prefix : null
				const known = deps.safety && (checkPnpm || checkPrefix)
				const earlier = known
					? readLastResult(deps.safety?.home ?? '', scopeFor(deps.platform, checkPrefix, checkPnpm))
					: undefined
				const last = earlier?.to === latest ? earlier : undefined
				if (last?.outcome === 'failed' && last.status === 'verify_failed') {
					// A version that did not start here is not offered again: say so, and point to the log.
					ctx.formatter.print({
						current: deps.currentVersion,
						latest,
						upToDate: false,
						text: `Namzu ${latest} is available (current: ${deps.currentVersion}), but it did not start here last time, so the previous version was put back.${
							last.log ? `\nWhat the installer printed is in ${last.log}` : ''
						}`,
					})
					return EXIT_OK
				}
				ctx.formatter.print({
					current: deps.currentVersion,
					latest,
					upToDate: false,
					text: `Namzu ${latest} is available (current: ${deps.currentVersion}). Run \`namzu update${flags.target !== undefined ? ` ${flags.target}` : ''}\` to install it.${
						last?.outcome === 'failed' && last.detail
							? `\nThe last automatic update did not finish: ${last.detail}${
									last.log ? `\nWhat the installer printed is in ${last.log}` : ''
								}`
							: ''
					}`,
				})
				return EXIT_OK
			}

			const pnpmDir = install.kind === 'pnpm-global' ? install.globalDir : null
			const prefix = install.kind === 'npm-global' ? install.prefix : null

			let lock: ReturnType<typeof acquireUpdateLock> | undefined
			try {
				lock = deps.safety
					? acquireUpdateLock({
							// Filed inside the install, so a process with another Namzu home meets the same lock.
							home: join(pnpmDir ?? prefix ?? '', '.namzu-update'),
							scope: scopeFor(deps.platform, prefix, pnpmDir),
						})
					: undefined
			} catch {
				ctx.formatter.error({
					message:
						'Could not prepare the folder Namzu keeps update files in, so nothing was changed.',
				})
				return EXIT_FAIL
			}
			if (lock === null) {
				ctx.formatter.error({
					message: 'Another Namzu update is already running. Try again in a moment.',
				})
				return EXIT_FAIL
			}
			try {
				return await installUpdate({ deps, ctx, release, prefix, pnpmDir, downgrade })
			} finally {
				lock?.release()
			}
		},
	}
}

interface InstallInput {
	readonly deps: UpdateCommandDeps
	readonly ctx: Parameters<CommandDef['handler']>[0]['ctx']
	readonly release: NamzuRelease
	readonly prefix: string | null
	readonly pnpmDir: string | null
	/** The version is older than the running one and was asked for by name. */
	readonly downgrade?: boolean
}

/**
 * Fetch the release tarball and check it against the registry's digest, then
 * install that file. Nothing is touched before the file is known to be the one
 * the registry vouched for.
 */
async function installUpdate(input: InstallInput): Promise<number> {
	const { deps, ctx, release, prefix, pnpmDir } = input
	const scope = scopeFor(deps.platform, prefix, pnpmDir)
	// Loaded here, not at the top: `namzu update` should not pull the runtime in for a path it may not take.
	const scratch = deps.safety
		? undefined
		: (await import('@namzu/sdk')).createTempDirSync('update-')
	const file = deps.safety
		? tarballPath(deps.safety.home, scope, release.version)
		: join(scratch ?? '', `namzu-cli-${release.version}.tgz`)
	if (deps.safety) pruneStaleDownloads(deps.safety.home, scope, file)
	try {
		await (deps.fetchTarball ?? fetchFromRegistry(PUBLIC_REGISTRY))(release, file)
	} catch (error) {
		rmSync(file, { force: true })
		if (scratch) rmSync(scratch, { recursive: true, force: true })
		const code = error instanceof DownloadError ? error.code : 'network'
		ctx.formatter.error({ message: `${describeFailure(code)} Nothing was changed.` })
		return EXIT_FAIL
	}
	try {
		return await installVerified({ ...input, tarball: file })
	} finally {
		rmSync(file, { force: true })
		if (scratch) rmSync(scratch, { recursive: true, force: true })
	}
}

async function installVerified({
	deps,
	ctx,
	release,
	prefix,
	pnpmDir,
	tarball,
	downgrade,
}: InstallInput & { readonly tarball: string }): Promise<number> {
	const latest = release.version
	const executable = pnpmDir ? 'pnpm' : deps.platform === 'win32' ? 'npm.cmd' : 'npm'
	const cwd = pnpmDir ?? prefix ?? ''
	const activeRootPath = pnpmDir ? join(pnpmDir, 'node_modules', '@namzu', 'cli') : deps.packageRoot
	const request: NpmUpdateRequest = {
		executable,
		prefix: cwd,
		args: pnpmDir
			? pnpmInstallArgs(latest, PUBLIC_REGISTRY, tarball)
			: npmInstallArgs(cwd, latest, PUBLIC_REGISTRY, tarball),
	}
	if (downgrade) {
		ctx.formatter.info(
			`Going back from ${deps.currentVersion} to the older ${latest}. Settings a newer version wrote may not be understood by it, and an automatic update can offer the newer version again.`,
		)
	}
	ctx.formatter.info(
		`${latest === deps.currentVersion ? 'Reinstalling' : 'Updating'} the active ${pnpmDir ? 'pnpm' : 'npm'} installation from ${deps.currentVersion} to ${latest}…`,
	)

	// The copy kept before the installer touches anything, so a failed update leaves a working Namzu.
	// Where the lock lives too: inside the install, so every Namzu home sees it.
	const shared = join(cwd, '.namzu-update')
	let backup: string | undefined
	if (deps.safety && prefix) {
		try {
			backup = await backupPackage(
				deps.packageRoot,
				shared,
				deps.currentVersion,
				scopeFor(deps.platform, prefix, pnpmDir),
			)
		} catch {
			ctx.formatter.error({
				message: 'Could not keep a copy of the current version, so nothing was changed.',
			})
			return EXIT_FAIL
		}
	}
	const scope = scopeFor(deps.platform, prefix, pnpmDir)
	// The same marker a background update leaves, so an interrupted run is repaired on the next start.
	const marking = deps.safety !== undefined
	if (marking) {
		try {
			writeInProgress(
				shared,
				{
					pid: process.pid,
					to: latest,
					from: deps.currentVersion,
					...(backup ? { backup } : {}),
					at: Date.now(),
				},
				scope,
			)
		} catch {
			// The update goes on without the marker; the lock still guards it.
		}
	}
	const pnpmRun = (args: readonly string[]): Promise<number> =>
		deps.runNpm({ executable: 'pnpm', prefix: cwd, args })
	const putBackOldVersion = async (): Promise<string> => {
		const lost =
			' The previous version could not be put back; reinstall Namzu if it does not start.'
		if (backup) {
			try {
				await restorePackage(deps.packageRoot, backup)
				if (marking) clearInProgress(shared, scope)
				return ' The previous version was put back.'
			} catch {
				return lost
			}
		}
		if (pnpmDir && deps.safety) {
			try {
				// The store still holds it: offline first, then the registry, and it must start.
				const back =
					(await reinstallPnpm(pnpmRun, deps.currentVersion, PUBLIC_REGISTRY)) &&
					deps.installedVersion(activeRootPath) === deps.currentVersion &&
					(await deps.safety.smokeTest(activeRootPath, deps.currentVersion, 'version'))
				if (back) {
					clearInProgress(shared, scope)
					return ' The previous version was put back.'
				}
			} catch {
				// Fall through to the plain sentence.
			}
			return lost
		}
		return ''
	}

	const progress =
		ctx.formatter.name === 'text' && !['silent', 'error'].includes(ctx.logging?.level ?? 'info')
			? startUpdateProgress()
			: undefined
	let output = ''
	// The installer's own words are for the failure details only; a success never shows them.
	const details = () => {
		const text = Array.from(stripVTControlCharacters(output))
			.filter(
				(char) =>
					char === '\n' ||
					char === '\t' ||
					(char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127),
			)
			.join('')
			.trim()
		if (text) process.stderr.write(`Details:\n${text}\n`)
	}
	const failWith = async (message: string): Promise<number> => {
		progress?.stop()
		const restored = await putBackOldVersion()
		ctx.formatter.error({ message: `${message}${restored}` })
		details()
		return EXIT_FAIL
	}
	try {
		let code: number
		try {
			code = await deps.runNpm(
				progress
					? {
							...request,
							onOutput: (text) => {
								output = (output + text).slice(-16_384)
							},
						}
					: request,
			)
		} catch (error) {
			if (error instanceof NoLinuxPackageManagerError) {
				progress?.stop()
				if (marking) clearInProgress(shared, scope)
				ctx.formatter.error({ message: error.message })
				return EXIT_FAIL
			}
			return await failWith(
				`Could not start ${pnpmDir ? 'pnpm' : 'npm'}: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
		if (code !== 0) {
			return await failWith(
				`${pnpmDir ? 'pnpm' : 'npm'} exited with status ${code}; Namzu was not verified.`,
			)
		}

		// A tarball path leaves a `file:` entry in pnpm's global manifest that points at a file
		// deleted afterwards; record the registry's name for the version instead, from pnpm's
		// store only, so what is installed is the checked copy.
		let leftFileEntry = false
		if (pnpmDir && !(await settlePnpmByName(pnpmRun, latest, PUBLIC_REGISTRY))) {
			leftFileEntry = true
		}

		let installed: string
		try {
			installed = deps.installedVersion(activeRootPath)
		} catch (error) {
			return await failWith(
				`${pnpmDir ? 'pnpm' : 'npm'} exited successfully, but the active installation could not be read back: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
		if (installed !== latest) {
			return await failWith(
				`${pnpmDir ? 'pnpm' : 'npm'} exited successfully, but the active installation still reports ${installed} instead of ${latest}. No update is being claimed.`,
			)
		}
		if (deps.safety && !(await deps.safety.smokeTest(activeRootPath, latest))) {
			return await failWith(`Namzu ${latest} was installed but did not start.`)
		}

		if (deps.platform === 'win32' && prefix) {
			try {
				;(deps.removePowerShellShim ?? removeOwnPowerShellShim)(prefix)
			} catch {
				// namzu.cmd still works; the update itself succeeded.
			}
		}

		progress?.stop(true)
		if (marking) clearInProgress(shared, scope)
		const open = deps.windowsOpen?.() ?? 0
		if (deps.safety) pruneOlderPrevious(shared, 2, scopeFor(deps.platform, prefix, pnpmDir))
		const previousVersion = deps.currentVersion
		ctx.formatter.print({
			previous: deps.currentVersion,
			current: installed,
			updated: true,
			text: `${installed === previousVersion ? `Reinstalled Namzu ${installed}.` : `Updated Namzu ${previousVersion} → ${installed}.`}${
				leftFileEntry
					? ' pnpm still lists Namzu as a local file; run `pnpm add --global @namzu/cli` once to switch it to the registry.'
					: ''
			}${
				open > 0
					? ` Namzu is still open in ${open === 1 ? 'another window' : `${open} other windows`}; close and reopen ${open === 1 ? 'it' : 'them'} to use the new version.`
					: ''
			}`,
		})
		await deps.afterUpdate?.().catch(() => undefined)
		return EXIT_OK
	} finally {
		progress?.stop()
	}
}

export const updateCommand: CommandDef = createUpdateCommand(productionDeps)
