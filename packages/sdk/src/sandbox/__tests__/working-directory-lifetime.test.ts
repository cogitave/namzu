import { ok } from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, parse } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { removeTempDirs } from '../../__fixtures__/temp-dir.js'
import { NOOP_LOGGER } from '../../utils/log/create-logger.js'
import { LocalSandboxProvider } from '../provider/local.js'

/**
 * A sandbox handle and the workspace it exposes have different owners.
 *
 * The CLI creates one handle per SDK turn, while a coding session spans many
 * runs. A caller-owned working directory must therefore survive handle
 * teardown; only provider-created temporary roots may be removed.
 */

const workspaces: string[] = []

afterEach(async () => {
	await removeTempDirs(workspaces)
	workspaces.length = 0
})

async function workspace(): Promise<string> {
	const path = await mkdtemp(join(tmpdir(), 'namzu-local-workspace-'))
	workspaces.push(path)
	return path
}

describe('LocalSandboxProvider working-directory ownership', () => {
	it('keeps write and exec results across two sandbox allocations', async () => {
		const cwd = await workspace()
		const provider = new LocalSandboxProvider(NOOP_LOGGER)

		const first = await provider.create({ workingDirectory: cwd })
		await first.writeFile('from-write.txt', 'written in the first turn')
		const executed = await first.exec(process.execPath, [
			'-e',
			"require('node:fs').writeFileSync('from-exec.txt', 'executed in the first turn')",
		])
		expect(executed.exitCode).toBe(0)
		await first.destroy()

		const second = await provider.create({ workingDirectory: cwd })
		expect((await second.readFile('from-write.txt')).toString()).toBe('written in the first turn')
		expect((await second.readFile('from-exec.txt')).toString()).toBe('executed in the first turn')
		await second.writeFile('from-second-run.txt', 'still the same workspace')
		await second.destroy()

		expect(await readFile(join(cwd, 'from-second-run.txt'), 'utf8')).toBe(
			'still the same workspace',
		)
	})

	it.runIf(process.platform === 'darwin')(
		'runs mktemp with an explicit TMPDIR template and removes the scratch file on destroy',
		async () => {
			const cwd = await workspace()
			const provider = new LocalSandboxProvider(NOOP_LOGGER, { requireIsolation: ['filesystem'] })
			expect(provider.environment).toBe('macos-seatbelt')
			const sandbox = await provider.create({ workingDirectory: cwd })
			let file: string | undefined
			try {
				const result = await sandbox.exec('/bin/sh', [
					'-c',
					'printf "%s\\n" "${TMPDIR:?}"; /usr/bin/mktemp "$TMPDIR/x.XXXXXX"',
				])
				expect(result.exitCode, result.stderr).toBe(0)
				const [scratch, created] = result.stdout.trimEnd().split('\n')
				file = created
				ok(file)
				expect(dirname(file)).toBe(scratch)
				expect(existsSync(file)).toBe(true)
			} finally {
				await sandbox.destroy()
			}
			expect(existsSync(file)).toBe(false)
			expect(existsSync(cwd)).toBe(true)
		},
	)

	describe.runIf(process.platform === 'darwin')('native mktemp under Seatbelt', () => {
		it.each([
			{ name: 'plain mktemp', args: [], directory: false },
			{ name: 'mktemp -d', args: ['-d'], directory: true },
			{ name: 'mktemp -t demo', args: ['-t', 'demo'], directory: false },
		])('creates a writable result with $name', async ({ args, directory }) => {
			const cwd = await workspace()
			const provider = new LocalSandboxProvider(NOOP_LOGGER, { requireIsolation: ['filesystem'] })
			expect(provider.environment).toBe('macos-seatbelt')
			const sandbox = await provider.create({ workingDirectory: cwd })
			let created: string | undefined
			try {
				const result = await sandbox.exec('/usr/bin/mktemp', args)
				expect(result.exitCode, result.stderr).toBe(0)
				created = result.stdout.trimEnd()
				expect((await stat(created)).isDirectory()).toBe(directory)
				const file = directory ? join(created, 'child') : created
				const written = await sandbox.exec('/bin/sh', ['-c', 'printf test > "$1"', 'sh', file])
				expect(written.exitCode, written.stderr).toBe(0)
				expect(await readFile(file, 'utf8')).toBe('test')
			} finally {
				try {
					await sandbox.destroy()
				} finally {
					if (created) await rm(created, { recursive: true, force: true })
				}
			}
		})
	})

	it('still removes a provider-owned ephemeral root', async () => {
		const provider = new LocalSandboxProvider(NOOP_LOGGER)
		const sandbox = await provider.create()
		const root = sandbox.rootDir
		await sandbox.writeFile('temporary.txt', 'temporary')

		await sandbox.destroy()

		expect(existsSync(root)).toBe(false)
	})

	it('refuses a missing working directory before creating a handle', async () => {
		const parent = await workspace()
		const provider = new LocalSandboxProvider(NOOP_LOGGER)

		await expect(provider.create({ workingDirectory: join(parent, 'missing') })).rejects.toThrow(
			/does not exist/,
		)
	})

	it('refuses a file where a working directory was required', async () => {
		const parent = await workspace()
		const file = join(parent, 'not-a-directory')
		await writeFile(file, 'file')
		const provider = new LocalSandboxProvider(NOOP_LOGGER)

		await expect(provider.create({ workingDirectory: file })).rejects.toThrow(/not a directory/)
	})

	it('refuses a filesystem root because it provides no confinement boundary', async () => {
		const provider = new LocalSandboxProvider(NOOP_LOGGER)

		await expect(provider.create({ workingDirectory: parse(tmpdir()).root })).rejects.toThrow(
			/filesystem root/,
		)
	})

	it('refuses read, write, and exec cwd paths that escape through a symlink', async () => {
		const cwd = await workspace()
		const outside = await workspace()
		await writeFile(join(outside, 'secret.txt'), 'outside')
		try {
			await symlink(outside, join(cwd, 'escape'), 'dir')
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'EPERM') return
			throw error
		}
		const sandbox = await new LocalSandboxProvider(NOOP_LOGGER).create({
			workingDirectory: cwd,
		})

		await expect(sandbox.readFile('escape/secret.txt')).rejects.toThrow(/outside/)
		await expect(sandbox.writeFile('escape/new.txt', 'no')).rejects.toThrow(/outside/)
		await expect(sandbox.exec(process.execPath, ['-e', '0'], { cwd: 'escape' })).rejects.toThrow(
			/outside/,
		)
		expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('outside')
		expect(existsSync(join(outside, 'new.txt'))).toBe(false)
		await sandbox.destroy()
	})
})
