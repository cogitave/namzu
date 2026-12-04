import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DownloadError } from '../integrations/auto-update/download.js'
import {
	acquireUpdateLock,
	installScope,
	previousDir,
	writeLastResult,
} from '../integrations/auto-update/state.js'
import type { Formatter } from '../output/index.js'
import {
	type NpmUpdateRequest,
	type UpdateCommandDeps,
	createUpdateCommand,
	npmGlobalPrefixFor,
	removeOwnPowerShellShim,
} from './update.js'

/** What the registry says about a version: its digest and where the tarball is. */
const release = (version: string) => ({
	version,
	integrity: 'sha512-AAAA',
	tarball: `https://registry.npmjs.org/@namzu/cli/-/cli-${version}.tgz`,
})

function harness(overrides: Partial<UpdateCommandDeps> = {}) {
	const printed: unknown[] = []
	const errors: unknown[] = []
	const info: string[] = []
	const formatter: Formatter = {
		name: 'text',
		print: (value) => printed.push(value),
		error: (value) => errors.push(value),
		info: (value) => info.push(value),
	}
	const requests: NpmUpdateRequest[] = []
	const tarballs: string[] = []
	const deps: UpdateCommandDeps = {
		currentVersion: '14.2.1',
		packageRoot: '/opt/namzu/lib/node_modules/@namzu/cli',
		platform: 'linux',
		latestRelease: async () => release('14.3.0'),
		fetchTarball: async (_release, file) => {
			tarballs.push(file)
			mkdirSync(dirname(file), { recursive: true })
			writeFileSync(file, 'checked tarball')
		},
		runNpm: async (request) => {
			requests.push(request)
			return 0
		},
		installedVersion: () => '14.3.0',
		...overrides,
	}
	const command = createUpdateCommand(deps)
	const invoke = (rawArgs: readonly string[] = []) =>
		command.handler({ ctx: { config: {}, formatter }, rawArgs })
	return { invoke, requests, printed, errors, info, tarballs }
}

describe('npm global installation ownership', () => {
	it('derives Unix and Windows prefixes from the executing package root', () => {
		expect(npmGlobalPrefixFor('/home/a/.namzu/lib/node_modules/@namzu/cli', 'linux')).toBe(
			'/home/a/.namzu',
		)
		expect(
			npmGlobalPrefixFor('C:\\Users\\A\\AppData\\Roaming\\npm\\node_modules\\@namzu\\cli', 'win32'),
		).toBe('C:\\Users\\A\\AppData\\Roaming\\npm')
	})

	it('does not mistake a checkout or another package-manager layout for npm global', () => {
		expect(npmGlobalPrefixFor('/work/namzu/packages/cli', 'linux')).toBeNull()
		expect(
			npmGlobalPrefixFor('/home/a/.local/share/pnpm/global/5/node_modules/@namzu/cli', 'linux'),
		).toBeNull()
	})
})

describe('namzu update with other windows open', () => {
	it('says how many windows still run the old version, and to reopen them', async () => {
		const one = harness({ windowsOpen: () => 1 })
		expect(await one.invoke()).toBe(0)
		expect(one.printed).toEqual([
			expect.objectContaining({
				updated: true,
				text: expect.stringContaining('still open in another window; close and reopen it'),
			}),
		])
		const two = harness({ windowsOpen: () => 2 })
		await two.invoke()
		expect(two.printed).toEqual([
			expect.objectContaining({ text: expect.stringContaining('still open in 2 other windows') }),
		])
	})

	it('says nothing about windows when none is open', async () => {
		const h = harness({ windowsOpen: () => 0 })
		await h.invoke()
		expect(JSON.stringify(h.printed)).not.toContain('still open')
	})
})

describe('namzu update', () => {
	it('checks without spawning and names the command that can apply the update', async () => {
		const h = harness()
		expect(await h.invoke(['--check'])).toBe(0)
		expect(h.requests).toEqual([])
		expect(h.printed).toEqual([
			expect.objectContaining({
				current: '14.2.1',
				latest: '14.3.0',
				upToDate: false,
				text: expect.stringContaining('namzu update'),
			}),
		])
	})

	it('installs the tarball it checked into the active prefix, then reads that root back', async () => {
		const readback = vi.fn(() => '14.3.0')
		const h = harness({ installedVersion: readback })

		expect(await h.invoke()).toBe(0)
		expect(h.requests).toEqual([
			{
				executable: 'npm',
				prefix: '/opt/namzu',
				args: [
					'install',
					'--global',
					'--prefix',
					'/opt/namzu',
					'--no-fund',
					'--no-audit',
					'--registry',
					'https://registry.npmjs.org',
					'--@namzu:registry=https://registry.npmjs.org',
					h.tarballs[0],
				],
			},
		])
		expect(h.tarballs).toHaveLength(1)
		expect(existsSync(h.tarballs[0] ?? '')).toBe(false)
		expect(readback).toHaveBeenCalledWith('/opt/namzu/lib/node_modules/@namzu/cli')
		expect(h.printed).toEqual([
			expect.objectContaining({
				previous: '14.2.1',
				current: '14.3.0',
				updated: true,
			}),
		])
	})

	it('installs nothing when the download does not match the registry’s checksum', async () => {
		const runNpm = vi.fn(async () => 0)
		const h = harness({
			runNpm,
			fetchTarball: async () => {
				throw new DownloadError('integrity', 'mismatch')
			},
		})
		expect(await h.invoke()).toBe(1)
		expect(runNpm).not.toHaveBeenCalled()
		expect(h.errors).toEqual([
			expect.objectContaining({
				message:
					'The download did not match its checksum, so it was not installed. Nothing was changed.',
			}),
		])
	})

	it('installs nothing when the registry gave no checksum to check against', async () => {
		const runNpm = vi.fn(async () => 0)
		const h = harness({
			runNpm,
			latestRelease: async () => ({ version: '14.3.0' }),
			fetchTarball: undefined,
		})
		expect(await h.invoke()).toBe(1)
		expect(runNpm).not.toHaveBeenCalled()
		expect(h.errors).toEqual([
			expect.objectContaining({ message: expect.stringContaining('did not give a checksum') }),
		])
	})

	it('refuses an unrecognized active layout without spawning into an ambient prefix', async () => {
		const runNpm = vi.fn(async () => 0)
		const h = harness({ packageRoot: '/work/namzu/packages/cli', runNpm })
		expect(await h.invoke()).toBe(69)
		expect(runNpm).not.toHaveBeenCalled()
		expect(h.errors).toEqual([])
		expect(h.printed).toEqual([
			expect.objectContaining({
				canUpdate: false,
				kind: 'unknown',
				text: expect.stringContaining('npm install --global @namzu/cli@14.3.0'),
			}),
		])
	})

	it('does not claim success when npm exits zero but the active root stays old', async () => {
		const h = harness({ installedVersion: () => '14.2.1' })
		expect(await h.invoke()).toBe(1)
		expect(h.errors).toEqual([
			expect.objectContaining({
				message: expect.stringContaining('still reports 14.2.1'),
			}),
		])
		expect(h.printed).toEqual([])
	})

	it('does not spawn when the active version is already current', async () => {
		const runNpm = vi.fn(async () => 0)
		const h = harness({ latestRelease: async () => release('14.2.1'), runNpm })
		expect(await h.invoke()).toBe(0)
		expect(runNpm).not.toHaveBeenCalled()
		expect(h.printed).toEqual([expect.objectContaining({ upToDate: true })])
	})

	it('refuses unknown arguments before checking the registry', async () => {
		const latestRelease = vi.fn(async () => release('14.3.0'))
		const h = harness({ latestRelease })
		expect(await h.invoke(['--frobnicate'])).toBe(64)
		expect(latestRelease).not.toHaveBeenCalled()
	})
})

describe('the PowerShell shim after an upgrade', () => {
	const winRoot = 'C:\\Users\\A\\AppData\\Roaming\\npm\\node_modules\\@namzu\\cli'
	const winInstall = {
		kind: 'npm-global',
		root: winRoot,
		prefix: 'C:\\Users\\A\\AppData\\Roaming\\npm',
		owned: false,
		writable: true,
	} as const

	it('is removed from the npm prefix after a verified update on Windows', async () => {
		const removed: string[] = []
		const h = harness({
			platform: 'win32',
			packageRoot: winRoot,
			install: winInstall,
			removePowerShellShim: (prefix) => void removed.push(prefix),
		})
		expect(await h.invoke()).toBe(0)
		expect(removed).toEqual(['C:\\Users\\A\\AppData\\Roaming\\npm'])
	})

	it('is left alone on other platforms and when the update was not verified', async () => {
		const removed: string[] = []
		const remove = (prefix: string) => void removed.push(prefix)
		await harness({ removePowerShellShim: remove }).invoke()
		await harness({
			platform: 'win32',
			packageRoot: winRoot,
			install: winInstall,
			installedVersion: () => '14.2.1',
			removePowerShellShim: remove,
		}).invoke()
		await harness({
			platform: 'win32',
			packageRoot: winRoot,
			install: winInstall,
			runNpm: async () => 1,
			removePowerShellShim: remove,
		}).invoke()
		expect(removed).toEqual([])
	})

	it('does not turn a failing removal into a failed update', async () => {
		const h = harness({
			platform: 'win32',
			packageRoot: winRoot,
			install: winInstall,
			removePowerShellShim: () => {
				throw new Error('EPERM')
			},
		})
		expect(await h.invoke()).toBe(0)
	})

	it('removes only our own namzu.ps1, beside namzu.cmd', () => {
		const dir = mkdtempSync(join(tmpdir(), 'namzu-shim-'))
		try {
			const ours = join(dir, 'ours')
			const theirs = join(dir, 'theirs')
			const lone = join(dir, 'lone')
			for (const d of [ours, theirs, lone]) mkdirSync(d)
			writeFileSync(join(ours, 'namzu.cmd'), '@echo off')
			writeFileSync(
				join(ours, 'namzu.ps1'),
				'& "$basedir/node_modules/@namzu/cli/dist/bin.js" $args',
			)
			writeFileSync(join(theirs, 'namzu.cmd'), '@echo off')
			writeFileSync(join(theirs, 'namzu.ps1'), '# another tool')
			writeFileSync(join(lone, 'namzu.ps1'), '"@namzu/cli"')
			expect(removeOwnPowerShellShim(ours)).toBe(true)
			expect(existsSync(join(ours, 'namzu.ps1'))).toBe(false)
			expect(existsSync(join(ours, 'namzu.cmd'))).toBe(true)
			expect(removeOwnPowerShellShim(theirs)).toBe(false)
			expect(removeOwnPowerShellShim(lone)).toBe(false)
			expect(removeOwnPowerShellShim(join(dir, 'missing'))).toBe(false)
			expect(existsSync(join(theirs, 'namzu.ps1'))).toBe(true)
			expect(existsSync(join(lone, 'namzu.ps1'))).toBe(true)
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})
})

describe('namzu update keeps a working Namzu', () => {
	function layout() {
		const base = mkdtempSync(join(tmpdir(), 'namzu-upgrade-safety-'))
		const root = join(base, 'prefix', 'lib', 'node_modules', '@namzu', 'cli')
		const home = join(base, 'home')
		mkdirSync(root, { recursive: true })
		writeFileSync(
			join(root, 'package.json'),
			JSON.stringify({ name: '@namzu/cli', version: '14.2.1' }),
		)
		writeFileSync(join(root, 'marker.txt'), 'old')
		return { base, root, home, prefix: join(base, 'prefix') }
	}
	const install = (root: string, version: string) => {
		writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@namzu/cli', version }))
		writeFileSync(join(root, 'marker.txt'), 'new')
	}

	describe('the remembered failure in --check', () => {
		const failure = (to: string) => ({
			at: '2026-10-27T10:00:00.000Z',
			outcome: 'failed' as const,
			status: 'install_failed',
			method: 'npm-global',
			from: '14.2.1',
			to,
			detail: 'The installer did not finish.',
		})
		const checkText = async (write: (l: ReturnType<typeof layout>) => void) => {
			const l = layout()
			try {
				write(l)
				const h = harness({
					packageRoot: l.root,
					safety: { home: l.home, smokeTest: async () => true },
				})
				expect(await h.invoke(['--check'])).toBe(0)
				return (h.printed[0] as { text: string }).text
			} finally {
				rmSync(l.base, { recursive: true, force: true })
			}
		}

		it('prints the last failure when it was for the version now offered', async () => {
			const text = await checkText((l) =>
				writeLastResult(l.home, installScope(l.prefix, 'linux'), failure('14.3.0')),
			)
			expect(text).toContain('The last automatic update did not finish')
		})

		it('says a version that did not start here is available but is not offered, and points to the log', async () => {
			const text = await checkText((l) =>
				writeLastResult(l.home, installScope(l.prefix, 'linux'), {
					...failure('14.3.0'),
					status: 'verify_failed',
					detail: 'The new version did not start, so the previous one was put back.',
					log: '/tmp/install.log',
				}),
			)
			expect(text).toContain('Namzu 14.3.0 is available')
			expect(text).toContain('did not start here last time')
			expect(text).toContain('previous version was put back')
			expect(text).toContain('/tmp/install.log')
			expect(text).not.toContain('Run `namzu update`')
		})

		it('does not print a failure for another version', async () => {
			const text = await checkText((l) =>
				writeLastResult(l.home, installScope(l.prefix, 'linux'), failure('14.2.9')),
			)
			expect(text).not.toContain('did not finish')
		})

		it('does not print a failure recorded for another install', async () => {
			const text = await checkText((l) =>
				writeLastResult(
					l.home,
					installScope(join(l.base, 'elsewhere'), 'linux'),
					failure('14.3.0'),
				),
			)
			expect(text).not.toContain('did not finish')
		})
	})

	it('puts the previous version back when the new one does not start', async () => {
		const l = layout()
		try {
			const h = harness({
				packageRoot: l.root,
				runNpm: async () => {
					install(l.root, '14.3.0')
					return 0
				},
				installedVersion: (root) =>
					(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string })
						.version,
				safety: { home: l.home, smokeTest: async () => false },
			})
			expect(await h.invoke()).toBe(1)
			expect(h.errors).toEqual([
				expect.objectContaining({
					message: expect.stringContaining('previous version was put back'),
				}),
			])
			expect(readFileSync(join(l.root, 'marker.txt'), 'utf8')).toBe('old')
			expect(h.printed).toEqual([])
		} finally {
			rmSync(l.base, { recursive: true, force: true })
		}
	})

	it('puts the previous version back when the installer dies half way', async () => {
		const l = layout()
		try {
			const h = harness({
				packageRoot: l.root,
				runNpm: async () => {
					rmSync(join(l.root, 'package.json'))
					return 1
				},
				safety: { home: l.home, smokeTest: async () => true },
			})
			expect(await h.invoke()).toBe(1)
			expect(readFileSync(join(l.root, 'marker.txt'), 'utf8')).toBe('old')
			expect(existsSync(join(l.root, 'package.json'))).toBe(true)
		} finally {
			rmSync(l.base, { recursive: true, force: true })
		}
	})

	it('keeps the previous version on disk after a good update', async () => {
		const l = layout()
		try {
			const h = harness({
				packageRoot: l.root,
				runNpm: async () => {
					install(l.root, '14.3.0')
					return 0
				},
				safety: { home: l.home, smokeTest: async () => true },
			})
			expect(await h.invoke()).toBe(0)
			expect(
				readFileSync(
					join(
						previousDir(join(l.prefix, '.namzu-update'), '14.2.1', installScope(l.prefix, 'linux')),
						'marker.txt',
					),
					'utf8',
				),
			).toBe('old')
		} finally {
			rmSync(l.base, { recursive: true, force: true })
		}
	})

	it('does not start while another update holds the lock', async () => {
		const l = layout()
		try {
			const held = acquireUpdateLock({
				home: join(l.prefix, '.namzu-update'),
				scope: installScope(l.prefix, 'linux'),
				pid: process.pid,
				isAlive: () => true,
			})
			const runNpm = vi.fn(async () => 0)
			const h = harness({
				packageRoot: l.root,
				runNpm,
				safety: { home: l.home, smokeTest: async () => true },
			})
			expect(await h.invoke()).toBe(1)
			expect(runNpm).not.toHaveBeenCalled()
			expect(h.errors).toEqual([
				expect.objectContaining({
					message: 'Another Namzu update is already running. Try again in a moment.',
				}),
			])
			held?.release()
		} finally {
			rmSync(l.base, { recursive: true, force: true })
		}
	})

	it('updates a pnpm global installation through pnpm and reads the link it repoints', async () => {
		const base = mkdtempSync(join(tmpdir(), 'namzu-upgrade-pnpm-'))
		try {
			const globalDir = join(base, 'pnpm', 'global', '5')
			const storeRoot = join(
				globalDir,
				'.pnpm',
				'@namzu+cli@14.2.1',
				'node_modules',
				'@namzu',
				'cli',
			)
			const linked = join(globalDir, 'node_modules', '@namzu', 'cli')
			const requests: NpmUpdateRequest[] = []
			const read = vi.fn(() => '14.3.0')
			const h = harness({
				packageRoot: storeRoot,
				installedVersion: read,
				runNpm: async (request) => {
					requests.push(request)
					return 0
				},
			})
			expect(await h.invoke()).toBe(0)
			const pinned = [
				'--registry',
				'https://registry.npmjs.org',
				'--@namzu:registry=https://registry.npmjs.org',
			]
			expect(requests).toEqual([
				{
					executable: 'pnpm',
					prefix: globalDir,
					args: ['add', '--global', ...pinned, h.tarballs[0]],
				},
				// Then the registry's name for the version, so no `file:` entry stays in the manifest.
				{
					executable: 'pnpm',
					prefix: globalDir,
					args: ['add', '--global', '--offline', ...pinned, '@namzu/cli@14.3.0'],
				},
			])
			expect(read).toHaveBeenCalledWith(linked)
		} finally {
			rmSync(base, { recursive: true, force: true })
		}
	})

	it('keeps the checked install and says what is left when the store cannot record the name', async () => {
		const base = mkdtempSync(join(tmpdir(), 'namzu-upgrade-pnpm-'))
		try {
			const globalDir = join(base, 'pnpm', 'global', '5')
			const storeRoot = join(
				globalDir,
				'.pnpm',
				'@namzu+cli@14.2.1',
				'node_modules',
				'@namzu',
				'cli',
			)
			const calls: string[][] = []
			const h = harness({
				packageRoot: storeRoot,
				installedVersion: () => '14.3.0',
				runNpm: async (request) => {
					calls.push([...request.args])
					return request.args.includes('--offline') ? 1 : 0
				},
			})
			expect(await h.invoke()).toBe(0)
			expect(calls).toHaveLength(2)
			expect(calls[1]).toContain('--offline')
			expect(h.printed).toEqual([
				expect.objectContaining({
					updated: true,
					text: expect.stringContaining('pnpm still lists Namzu as a local file'),
				}),
			])
		} finally {
			rmSync(base, { recursive: true, force: true })
		}
	})

	it('follows the configured channel when it asks the registry', async () => {
		const latestRelease = vi.fn(async () => release('14.3.0'))
		const printed: unknown[] = []
		const command = createUpdateCommand({
			currentVersion: '14.2.1',
			packageRoot: '/opt/namzu/lib/node_modules/@namzu/cli',
			platform: 'linux',
			latestRelease,
			runNpm: async () => 0,
			installedVersion: () => '14.3.0',
		})
		await command.handler({
			ctx: {
				config: { updates: { channel: 'stable' } },
				formatter: {
					name: 'text',
					print: (v: unknown) => printed.push(v),
					error: () => {},
					info: () => {},
				},
			},
			rawArgs: ['--check'],
		} as never)
		expect(latestRelease).toHaveBeenCalledWith('stable')
	})
	it('says plainly that no stable release exists when the registry has none', async () => {
		const errors: { message: string }[] = []
		const command = createUpdateCommand({
			currentVersion: '14.2.1',
			packageRoot: '/opt/namzu/lib/node_modules/@namzu/cli',
			platform: 'linux',
			latestRelease: async () => {
				throw new Error('HTTP 404')
			},
			runNpm: async () => 0,
			installedVersion: () => '14.2.1',
		})
		await command.handler({
			ctx: {
				config: { updates: { channel: 'stable' } },
				formatter: {
					name: 'text',
					print: () => {},
					error: (v: { message: string }) => errors.push(v),
					info: () => {},
				},
			},
			rawArgs: ['--check'],
		} as never)
		expect(errors[0]?.message).toMatch(/No stable release has been published yet/)
	})

	describe('what an upgrade prints of the installer', () => {
		afterEach(() => {
			vi.restoreAllMocks()
			vi.unstubAllEnvs()
		})

		/** A terminal on stderr, so the activity indicator runs and the installer's output is collected. */
		function onTerminal() {
			vi.stubEnv('TERM', 'xterm-256color')
			vi.stubEnv('NO_COLOR', undefined as never)
			Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true })
			Object.defineProperty(process.stderr, 'columns', { value: 80, configurable: true })
			const order: string[] = []
			vi.spyOn(process.stderr, 'write').mockImplementation(((text: string) => {
				if (/changed 1 package|Details:/.test(String(text)))
					order.push(`stderr:${String(text).trim()}`)
				return true
			}) as never)
			return order
		}

		it('shows npm output only after the error, under details, when the update fails', async () => {
			const order = onTerminal()
			const l = layout()
			try {
				const h = harness({
					packageRoot: l.root,
					runNpm: async (request) => {
						request.onOutput?.('changed 1 package in 2s\n')
						install(l.root, '14.3.0')
						return 0
					},
					safety: { home: l.home, smokeTest: async () => false },
				})
				const original = h.errors.push.bind(h.errors)
				h.errors.push = (...items) => {
					order.push('error')
					return original(...items)
				}
				expect(await h.invoke()).toBe(1)
				expect(order).toEqual(['error', 'stderr:Details:\nchanged 1 package in 2s'])
			} finally {
				rmSync(l.base, { recursive: true, force: true })
			}
		})

		it('keeps npm output out of a successful update', async () => {
			const order = onTerminal()
			const l = layout()
			try {
				const h = harness({
					packageRoot: l.root,
					runNpm: async (request) => {
						request.onOutput?.('changed 1 package in 2s\n')
						install(l.root, '14.3.0')
						return 0
					},
					safety: { home: l.home, smokeTest: async () => true },
				})
				expect(await h.invoke()).toBe(0)
				expect(order).toEqual([])
			} finally {
				rmSync(l.base, { recursive: true, force: true })
			}
		})
	})
})

describe('namzu update with a chosen version', () => {
	/** A registry that knows a few published versions and answers a request for any other one with a 404. */
	function registry(published: Record<string, string>) {
		const asked: string[] = []
		const latestRelease = async (target: string) => {
			asked.push(target)
			const version = published[target] ?? (/^\d/.test(target) ? target : undefined)
			if (!version || (/^\d/.test(target) && !Object.values(published).includes(target))) {
				throw new Error('npm registry returned HTTP 404')
			}
			return release(version)
		}
		return { asked, latestRelease }
	}

	it('installs the exact older version it was given and says it is a downgrade first', async () => {
		const r = registry({ latest: '14.3.0', '14.1.0': '14.1.0' })
		const h = harness({ latestRelease: r.latestRelease, installedVersion: () => '14.1.0' })
		expect(await h.invoke(['14.1.0'])).toBe(0)
		expect(r.asked).toEqual(['14.1.0'])
		expect(h.info[0]).toContain('Going back from 14.2.1 to the older 14.1.0')
		expect(h.requests).toHaveLength(1)
		expect(h.requests[0]?.args.join(' ')).toContain(h.tarballs[0])
		expect(h.printed).toEqual([
			expect.objectContaining({ previous: '14.2.1', current: '14.1.0', updated: true }),
		])
	})

	it('asks the registry for the named channel instead of the configured one', async () => {
		const r = registry({ latest: '14.3.0', stable: '14.2.5' })
		const h = harness({ latestRelease: r.latestRelease, installedVersion: () => '14.2.5' })
		expect(await h.invoke(['stable'])).toBe(0)
		expect(r.asked).toEqual(['stable'])
		expect(h.info.join('\n')).not.toContain('Going back')
	})

	it('treats a version the registry never published as nothing to install', async () => {
		const r = registry({ latest: '14.3.0' })
		const h = harness({ latestRelease: r.latestRelease })
		expect(await h.invoke(['9.9.9'])).toBe(69)
		expect(h.errors).toEqual([{ message: expect.stringContaining('9.9.9 has not been published') }])
		expect(h.requests).toEqual([])
	})

	it('does nothing for the running version unless --force, which reinstalls it', async () => {
		const r = registry({ latest: '14.3.0', '14.2.1': '14.2.1' })
		const plain = harness({ latestRelease: r.latestRelease })
		expect(await plain.invoke(['14.2.1'])).toBe(0)
		expect(plain.requests).toEqual([])
		expect(plain.printed).toEqual([expect.objectContaining({ upToDate: true })])

		const forced = harness({ latestRelease: r.latestRelease, installedVersion: () => '14.2.1' })
		expect(await forced.invoke(['14.2.1', '--force'])).toBe(0)
		expect(forced.requests).toHaveLength(1)
		expect(forced.printed).toEqual([
			expect.objectContaining({ text: expect.stringContaining('Reinstalled Namzu 14.2.1.') }),
		])
	})

	it('--force alone reinstalls the version the configured channel points at', async () => {
		const h = harness({
			latestRelease: async () => release('14.2.1'),
			installedVersion: () => '14.2.1',
		})
		expect(await h.invoke(['--force'])).toBe(0)
		expect(h.requests).toHaveLength(1)
	})

	it('never moves backwards without a target', async () => {
		const h = harness({ latestRelease: async () => release('14.1.0') })
		expect(await h.invoke([])).toBe(0)
		expect(h.requests).toEqual([])
		expect(await h.invoke(['--force'])).toBe(0)
		expect(h.requests).toEqual([])
	})

	it('--check with a target changes nothing and names the command', async () => {
		const r = registry({ latest: '14.3.0', '14.1.0': '14.1.0' })
		const h = harness({ latestRelease: r.latestRelease })
		expect(await h.invoke(['14.1.0', '--check'])).toBe(0)
		expect(h.requests).toEqual([])
		expect(h.printed).toEqual([
			expect.objectContaining({ text: expect.stringContaining('namzu update 14.1.0') }),
		])
	})

	it('--check with a newer target names the command that installs that target', async () => {
		const r = registry({ latest: '14.3.0', '14.5.0': '14.5.0' })
		const h = harness({ latestRelease: r.latestRelease })
		expect(await h.invoke(['14.5.0', '--check'])).toBe(0)
		expect(h.requests).toEqual([])
		expect(h.printed).toEqual([
			expect.objectContaining({
				text: expect.stringContaining('Run `namzu update 14.5.0` to install it'),
			}),
		])
	})

	it.each([
		['build metadata', ['14.1.0+build']],
		['a range', ['^14.0.0']],
		['a URL', ['https://example.invalid/cli.tgz']],
		['a path', ['./cli.tgz']],
		['a second target', ['14.1.0', '14.0.0']],
		['an unknown flag', ['--tag', 'next']],
		['a dist-tag that is not a channel', ['next']],
	])('refuses %s with a usage error and never asks the registry', async (_name, args) => {
		const latestRelease = vi.fn(async () => release('14.3.0'))
		const h = harness({ latestRelease })
		expect(await h.invoke(args)).toBe(64)
		expect(latestRelease).not.toHaveBeenCalled()
		expect(h.requests).toEqual([])
	})
})
