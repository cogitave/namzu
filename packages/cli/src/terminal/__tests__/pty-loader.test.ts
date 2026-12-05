import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makePtyHelpersExecutable } from '../pty.js'

describe('the CLI PTY loader', () => {
	const preferred = vi.fn()
	const fallback = vi.fn()

	beforeEach(() => {
		vi.resetModules()
		vi.resetAllMocks()
		vi.doMock('@lydell/node-pty', () => preferred())
		vi.doMock('node-pty', () => fallback())
		vi.doMock('node:fs/promises', async (importOriginal) => ({
			...(await importOriginal<typeof import('node:fs/promises')>()),
			// Loader selection must leave the installed helpers alone, including on macOS.
			stat: vi
				.fn()
				.mockRejectedValue(Object.assign(new Error('missing helper'), { code: 'ENOENT' })),
		}))
	})

	afterEach(() => {
		vi.doUnmock('node:fs/promises')
	})

	it('loads the prebuilt binding first and leaves the fallback unloaded', async () => {
		const spawn = vi.fn()
		preferred.mockReturnValue({ spawn: undefined, default: { spawn } })
		const { loadHostPty } = await import('../pty.js')
		expect((await loadHostPty()).spawn).toBe(spawn)
		expect(fallback).not.toHaveBeenCalled()
	})

	it('loads the fallback after the preferred binding fails to import', async () => {
		const spawn = vi.fn()
		preferred.mockImplementation(() => {
			throw new Error('no native binary for this platform')
		})
		fallback.mockReturnValue({ spawn })
		const { loadHostPty } = await import('../pty.js')
		expect((await loadHostPty()).spawn).toBe(spawn)
		expect(preferred).toHaveBeenCalledBefore(fallback)
	})
})

it.skipIf(process.platform === 'win32')('repairs the macOS helper mode bits on disk', async () => {
	const root = await mkdtemp(join(tmpdir(), 'namzu-pty-'))
	try {
		// An absent prebuild is normal when the installed copy only has one architecture.
		await makePtyHelpersExecutable(root)
		const helpers = ['darwin-arm64', 'darwin-x64', 'linux-x64'].map((platform) =>
			join(root, 'prebuilds', platform),
		)
		for (const dir of helpers) {
			await mkdir(dir, { recursive: true })
			const helper = join(dir, 'spawn-helper')
			await writeFile(helper, '')
			await chmod(helper, 0o644)
		}

		await makePtyHelpersExecutable(root)
		for (const [index, dir] of helpers.entries()) {
			expect((await stat(join(dir, 'spawn-helper'))).mode & 0o777).toBe(index < 2 ? 0o755 : 0o644)
		}
	} finally {
		await rm(root, { recursive: true, force: true })
	}
})
