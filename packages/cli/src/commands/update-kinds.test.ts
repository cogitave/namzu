/**
 * `namzu update` for each way a copy can have been installed, on real scratch layouts:
 * every copy Namzu will not replace gets the reason and an exact command, `--check` agrees
 * with the command, and `--migrate` moves a private folder to a global installation.
 */

import {
	chmodSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { describeUpdates } from '../doctor/checks/updates.js'
import { classifyInstall } from '../integrations/auto-update/install-kind.js'
import { writeCheck } from '../integrations/auto-update/state.js'
import type { Formatter } from '../output/index.js'
import { type NpmUpdateRequest, type UpdateCommandDeps, createUpdateCommand } from './update.js'

let scratch: string
beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), 'namzu-update-kinds-'))
})
afterEach(() => rmSync(scratch, { recursive: true, force: true }))

const release = (version: string) => ({
	version,
	integrity: 'sha512-AAAA',
	tarball: `https://registry.npmjs.org/@namzu/cli/-/cli-${version}.tgz`,
})

function write(path: string, text: string): string {
	mkdirSync(dirname(path), { recursive: true })
	writeFileSync(path, text)
	return path
}

/** `<dir>/node_modules/@namzu/cli` with a package.json, and the folder's own manifest. */
function layout(dir: string, manifest: object | null): string {
	const root = join(dir, 'node_modules', '@namzu', 'cli')
	write(join(root, 'package.json'), JSON.stringify({ name: '@namzu/cli', version: '63.1.0' }))
	if (manifest) write(join(dir, 'package.json'), JSON.stringify(manifest))
	return root
}

function harness(packageRoot: string, overrides: Partial<UpdateCommandDeps> = {}) {
	const printed: Record<string, unknown>[] = []
	const errors: unknown[] = []
	const infos: string[] = []
	const formatter: Formatter = {
		name: 'text',
		print: (value) => printed.push(value as Record<string, unknown>),
		error: (value) => errors.push(value),
		info: (value) => infos.push(value),
	}
	const requests: NpmUpdateRequest[] = []
	const deps: UpdateCommandDeps = {
		currentVersion: '63.1.0',
		packageRoot,
		platform: 'linux',
		latestRelease: async () => release('63.2.0'),
		fetchTarball: async (_release, file) => {
			write(file, 'checked tarball')
		},
		runNpm: async (request) => {
			requests.push(request)
			return 0
		},
		installedVersion: () => '63.2.0',
		...overrides,
	}
	const command = createUpdateCommand(deps)
	const invoke = (rawArgs: readonly string[] = []) =>
		command.handler({ ctx: { config: {}, formatter }, rawArgs })
	return { invoke, printed, errors, infos, requests }
}

describe('the owner layout: a launcher into a private folder built from local tarballs', () => {
	const manifest = {
		name: 'namzu-main-install',
		private: true,
		dependencies: { '@namzu/cli': 'file:tgz/namzu-cli-63.1.0.tgz' },
		overrides: { '@namzu/sdk': 'file:tgz/namzu-sdk-65.3.0.tgz' },
	}

	it('names the folder and the command, never a dead end, and installs nothing', async () => {
		const home = join(scratch, 'home')
		const root = layout(join(home, 'dev', 'main'), manifest)
		const h = harness(root, { safety: { home, smokeTest: async () => true } })
		expect(await h.invoke()).toBe(69)
		expect(h.requests).toEqual([])
		expect(h.errors).toEqual([])
		const text = String(h.printed[0]?.text)
		expect(h.printed[0]).toMatchObject({ kind: 'wrapper', canUpdate: false })
		expect(text).toContain('Namzu 63.2.0 is available')
		expect(text).toContain(join(home, 'dev', 'main'))
		expect(text).toContain(`npm install --global --prefix ${home} @namzu/cli@63.2.0`)
		expect(text).toContain('namzu update --migrate')
		expect(text).not.toContain('Reinstall with the same package manager')
	})

	it('--check says the same thing, and does not promise `namzu update`', async () => {
		const home = join(scratch, 'home')
		const root = layout(join(home, 'dev', 'main'), manifest)
		const h = harness(root, { safety: { home, smokeTest: async () => true } })
		expect(await h.invoke(['--check'])).toBe(0)
		const text = String(h.printed[0]?.text)
		expect(text).toContain('namzu update --migrate')
		expect(text).not.toContain('Run `namzu update` to install it')
	})

	it('doctor leads with the kind, the version and the root', () => {
		const home = join(scratch, 'home')
		const root = layout(join(home, 'dev', 'main'), manifest)
		writeCheck(home, { at: 1, channel: 'latest', version: '63.2.0', integrity: 'sha512-AAAA' })
		const install = classifyInstall({ packageRoot: root, platform: 'linux', namzuHome: home })
		const result = describeUpdates({ currentVersion: '63.1.0', install, home, platform: 'linux' })
		expect(result.message?.startsWith(`Running: private folder (Namzu 63.1.0) from ${root}.`)).toBe(
			true,
		)
		expect(result.status).toBe('warn')
		expect(result.remediation).toContain('namzu update --migrate')
		expect(result.remediation).toContain(`npm install --global --prefix ${home} @namzu/cli@63.2.0`)
	})
})

describe('each kind says what it is and what to run', () => {
	const cases: {
		name: string
		root: (s: string) => string
		prepare?: (s: string, root: string) => void
		includes: string[]
		kind: string
	}[] = [
		{
			name: 'a private folder that asks for a registry version',
			root: (s) => layout(join(s, 'w'), { dependencies: { '@namzu/cli': '^63.0.0' } }),
			includes: [`npm install --prefix ${'$S'}/w @namzu/cli@63.2.0`, 'namzu update --migrate'],
			kind: 'wrapper',
		},
		{
			name: 'a copy built from source',
			root: (s) => {
				const repo = join(s, 'repo')
				write(join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n')
				const root = join(repo, 'packages', 'cli')
				write(join(root, 'package.json'), '{"name":"@namzu/cli","version":"63.1.0"}')
				return root
			},
			includes: ['source checkout', 'git -C', 'pull', 'pnpm --dir', '-r build'],
			kind: 'development',
		},
		{
			name: 'a copy the Desktop app carries',
			root: (s) =>
				layout(join(s, 'Namzu', 'resources', 'cli'), null).replace(/\/node_modules.*$/, ''),
			includes: ['Namzu Desktop', 'npm install --global @namzu/cli@63.2.0'],
			kind: 'desktop',
		},
		{
			name: 'an npx copy',
			root: (s) => layout(join(s, '_npx', 'abc'), null),
			includes: ['one-off run', 'npm install --global @namzu/cli@63.2.0'],
			kind: 'ephemeral',
		},
		{
			name: 'a layout nothing recognizes',
			root: (s) => layout(join(s, 'somewhere'), null),
			includes: [
				'does not guess',
				'npm install --global @namzu/cli@63.2.0',
				'namzu update --migrate',
			],
			kind: 'unknown',
		},
	]
	for (const c of cases) {
		it(`${c.name}: reason and command, in the command and in --check`, async () => {
			const root = c.root(scratch)
			const h = harness(root)
			const code = await h.invoke()
			const check = await h.invoke(['--check'])
			expect(code).toBe(69)
			expect(check).toBe(0)
			expect(h.requests).toEqual([])
			expect(h.errors).toEqual([])
			expect(h.printed).toHaveLength(2)
			for (const printed of h.printed) {
				expect(printed.kind).toBe(c.kind)
				for (const part of c.includes)
					expect(String(printed.text)).toContain(part.replace('$S', scratch))
			}
		})
	}

	it('a global npm copy is still updated by namzu update, and --check says to run it', async () => {
		const root = join(scratch, 'prefix', 'lib', 'node_modules', '@namzu', 'cli')
		write(join(root, 'package.json'), '{"name":"@namzu/cli","version":"63.1.0"}')
		const h = harness(root)
		expect(await h.invoke(['--check'])).toBe(0)
		expect(String(h.printed[0]?.text)).toContain('Run `namzu update` to install it')
	})
})

describe('namzu update --migrate', () => {
	const manifest = { dependencies: { '@namzu/cli': 'file:tgz/namzu-cli-63.1.0.tgz' } }

	function setup(launcher: (oldRoot: string, path: string) => void) {
		const home = join(scratch, 'home')
		const oldDir = join(home, 'dev', 'main')
		const oldRoot = layout(oldDir, manifest)
		const launcherPath = join(scratch, 'bin', 'namzu')
		mkdirSync(dirname(launcherPath), { recursive: true })
		launcher(oldRoot, launcherPath)
		const newRoot = join(home, 'lib', 'node_modules', '@namzu', 'cli')
		const smoke = vi.fn(async () => true)
		const h = harness(oldRoot, {
			launcherPath,
			safety: { home, smokeTest: smoke },
			runNpm: async (request) => {
				h.requests.push(request)
				write(join(newRoot, 'package.json'), '{"name":"@namzu/cli","version":"63.2.0"}')
				return 0
			},
		})
		return { h, home, oldDir, oldRoot, launcherPath, newRoot, smoke }
	}

	const shim = (oldRoot: string, path: string) => {
		writeFileSync(path, `#!/bin/sh\nexec node "${oldRoot}/dist/bin.js" "$@"\n`)
		chmodSync(path, 0o755)
	}

	it('without --yes and without anyone to ask, changes nothing and says how to go on', async () => {
		const s = setup(shim)
		expect(await s.h.invoke(['--migrate'])).toBe(69)
		expect(s.h.requests).toEqual([])
		expect(String(s.h.printed[0]?.text)).toContain('namzu update --migrate --yes')
	})

	it('installs the checked release into the Namzu home and repoints a recognized launcher', async () => {
		const s = setup(shim)
		expect(await s.h.invoke(['--migrate', '--yes'])).toBe(0)
		expect(s.h.requests).toHaveLength(1)
		expect(s.h.requests[0]?.prefix).toBe(s.home)
		expect(s.h.requests[0]?.args).toContain('--global')
		expect(s.smoke).toHaveBeenCalledWith(s.newRoot, '63.2.0')
		const text = readFileSync(s.launcherPath, 'utf8')
		expect(text).toBe(`#!/bin/sh\nexec "${join(s.home, 'bin', 'namzu')}" "$@"\n`)
		expect(lstatSync(s.launcherPath).mode & 0o111).not.toBe(0)
		expect(String(s.h.printed[0]?.text)).toContain(`${s.oldRoot}/dist/bin.js`)
		// The old copy is never deleted.
		expect(readFileSync(join(s.oldRoot, 'package.json'), 'utf8')).toContain('63.1.0')
	})

	it('repoints a link into the old folder', async () => {
		const s = setup((oldRoot, path) => symlinkSync(join(oldRoot, 'dist', 'bin.js'), path))
		expect(await s.h.invoke(['--migrate', '--yes'])).toBe(0)
		expect(readlinkSync(s.launcherPath)).toBe(join(s.home, 'bin', 'namzu'))
	})

	it('leaves a launcher it does not recognize and prints the line to change', async () => {
		const s = setup((_oldRoot, path) => writeFileSync(path, '#!/bin/sh\nexec something-else\n'))
		expect(await s.h.invoke(['--migrate', '--yes'])).toBe(0)
		expect(readFileSync(s.launcherPath, 'utf8')).toBe('#!/bin/sh\nexec something-else\n')
		expect(String(s.h.printed[0]?.text)).toContain(
			`Point the launcher you start Namzu with at ${join(s.home, 'bin', 'namzu')}`,
		)
	})

	it('leaves a launcher that starts another program in the same folder', async () => {
		const other = (oldRoot: string, path: string) => {
			writeFileSync(
				path,
				`#!/bin/sh\nexec node "${dirname(dirname(dirname(oldRoot)))}/other.js" "$@"\n`,
			)
			chmodSync(path, 0o755)
		}
		const s = setup(other)
		const before = readFileSync(s.launcherPath, 'utf8')
		expect(await s.h.invoke(['--migrate', '--yes'])).toBe(0)
		expect(readFileSync(s.launcherPath, 'utf8')).toBe(before)
		expect(String(s.h.printed[0]?.text)).toContain('Point the launcher you start Namzu with at')
	})

	it('repoints a link to the package bin link, and a shim that starts the bin directly', async () => {
		const viaLink = setup((oldRoot, path) => {
			const link = join(dirname(dirname(dirname(oldRoot))), 'node_modules', '.bin', 'namzu')
			write(join(oldRoot, 'dist', 'bin.js'), '')
			mkdirSync(dirname(link), { recursive: true })
			symlinkSync(join(oldRoot, 'dist', 'bin.js'), link)
			symlinkSync(link, path)
		})
		expect(await viaLink.h.invoke(['--migrate', '--yes'])).toBe(0)
		expect(readlinkSync(viaLink.launcherPath)).toBe(join(viaLink.home, 'bin', 'namzu'))
	})

	it('repoints a shim without exec or node when it starts the bin', async () => {
		const s = setup((oldRoot, path) => {
			writeFileSync(path, `#!/bin/sh\n"${oldRoot}/dist/bin.js" "$@"\n`)
			chmodSync(path, 0o755)
		})
		expect(await s.h.invoke(['--migrate', '--yes'])).toBe(0)
		expect(readFileSync(s.launcherPath, 'utf8')).toBe(
			`#!/bin/sh\nexec "${join(s.home, 'bin', 'namzu')}" "$@"\n`,
		)
	})

	it('leaves a shim to the bin that carries extra arguments', async () => {
		const s = setup((oldRoot, path) => {
			writeFileSync(path, `#!/bin/sh\nexec node "${oldRoot}/dist/bin.js" --flag "$@"\n`)
			chmodSync(path, 0o755)
		})
		const before = readFileSync(s.launcherPath, 'utf8')
		expect(await s.h.invoke(['--migrate', '--yes'])).toBe(0)
		expect(readFileSync(s.launcherPath, 'utf8')).toBe(before)
	})

	it('asks once when a person can answer, and a no changes nothing', async () => {
		const s = setup(shim)
		const confirm = vi.fn(async () => false)
		const h = harness(s.oldRoot, { safety: { home: s.home, smokeTest: async () => true }, confirm })
		expect(await h.invoke(['--migrate'])).toBe(69)
		expect(confirm).toHaveBeenCalledTimes(1)
		expect(h.requests).toEqual([])
	})

	it('does not repoint anything when the new copy does not verify', async () => {
		const s = setup(shim)
		const home = s.home
		const h = harness(s.oldRoot, {
			launcherPath: s.launcherPath,
			safety: { home, smokeTest: async () => false },
			runNpm: async () => {
				write(join(s.newRoot, 'package.json'), '{"name":"@namzu/cli","version":"63.2.0"}')
				return 0
			},
		})
		expect(await h.invoke(['--migrate', '--yes'])).toBe(1)
		expect(readFileSync(s.launcherPath, 'utf8')).toContain(`${s.oldRoot}/dist/bin.js`)
		expect(h.errors).toEqual([
			expect.objectContaining({ message: expect.stringContaining('did not verify') }),
		])
	})

	it('has nothing to move on a global npm copy, and refuses a source checkout', async () => {
		const global = join(scratch, 'prefix', 'lib', 'node_modules', '@namzu', 'cli')
		write(join(global, 'package.json'), '{"name":"@namzu/cli","version":"63.1.0"}')
		const home = join(scratch, 'home2')
		const a = harness(global, { safety: { home, smokeTest: async () => true } })
		expect(await a.invoke(['--migrate', '--yes'])).toBe(0)
		expect(String(a.printed[0]?.text)).toContain('already a global npm installation')
		const repo = join(scratch, 'repo')
		write(join(repo, 'pnpm-workspace.yaml'), 'x')
		const dev = join(repo, 'packages', 'cli')
		write(join(dev, 'package.json'), '{"name":"@namzu/cli","version":"63.1.0"}')
		const b = harness(dev, { safety: { home, smokeTest: async () => true } })
		expect(await b.invoke(['--migrate', '--yes'])).toBe(69)
		expect(b.requests).toEqual([])
	})

	it('refuses --migrate together with other options', async () => {
		const s = setup(shim)
		expect(await s.h.invoke(['--migrate', '--check'])).toBe(64)
		expect(await s.h.invoke(['--yes'])).toBe(64)
	})
})
