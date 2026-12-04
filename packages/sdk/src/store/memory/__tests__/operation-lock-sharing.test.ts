import { mkdtemp, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'

import { removeTempDirs } from '../../../__fixtures__/temp-dir.js'
import { MarkdownMemoryStore } from '../markdown.js'

const { sharing, wait, creating } = vi.hoisted(() => ({
	sharing: vi.fn(),
	wait: vi.fn(),
	creating: vi.fn(),
}))
vi.mock('node:timers/promises', () => ({ setTimeout: wait }))
vi.mock('node:fs/promises', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs/promises')>()
	return {
		...actual,
		open: async (...args: Parameters<typeof actual.open>) => {
			if (typeof args[0] === 'string' && basename(args[0]) === 'operation.lock') creating()
			return actual.open(...args)
		},
		readFile: async (...args: Parameters<typeof actual.readFile>) => {
			if (typeof args[0] === 'string' && basename(args[0]) === 'operation.lock') sharing()
			return actual.readFile(...args)
		},
	}
})

const roots: string[] = []
afterEach(async () => {
	vi.restoreAllMocks()
	sharing.mockReset()
	creating.mockReset()
	wait.mockReset()
	await removeTempDirs(roots.splice(0))
})

async function fixture() {
	const directory = await mkdtemp(join(tmpdir(), 'namzu-memory-sharing-'))
	roots.push(directory)
	const store = new MarkdownMemoryStore({ directory, lockTimeoutMs: 50 })
	await store.create({ title: 'Keep this', summary: 'A stored note', content: 'A stored note' })
	const path = join(await realpath(directory), 'operation.lock')
	await writeFile(path, JSON.stringify({ pid: process.pid, token: 'held' }))
	return { store, path }
}

it.each(['EACCES', 'EPERM', 'EBUSY'])(
	'reads stored memory after sharing error %s clears',
	async (code) => {
		const { store, path } = await fixture()
		let elapsed = 0
		vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
		sharing.mockImplementationOnce(() => {
			throw Object.assign(new Error('sharing violation'), { code })
		})
		wait.mockImplementationOnce(async () => {
			elapsed += 25
			await unlink(path)
		})

		await expect(store.readIndex()).resolves.toMatchObject({ total: 1 })
		expect(wait).toHaveBeenCalledTimes(1)
		await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
	},
)

it('reports the lock path when sharing contention outlasts the wait', async () => {
	const { store, path } = await fixture()
	let elapsed = 0
	vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
	sharing.mockImplementation(() => {
		throw Object.assign(new Error('sharing violation'), { code: 'EACCES' })
	})
	wait.mockImplementation(async (ms: number) => {
		elapsed += ms
	})

	await expect(store.readIndex()).rejects.toMatchObject({
		code: 'storage_error',
		details: { lockPath: path, timeoutMs: 50 },
	})
	expect(wait).toHaveBeenCalledTimes(2)
	await expect(stat(path)).resolves.toBeDefined()
})

it('preserves unrelated filesystem errors', async () => {
	const { store } = await fixture()
	sharing.mockImplementationOnce(() => {
		throw Object.assign(new Error('read failed'), { code: 'EIO' })
	})

	await expect(store.readIndex()).rejects.toMatchObject({ code: 'EIO' })
	expect(wait).not.toHaveBeenCalled()
})

it.each(['EACCES', 'EPERM', 'EBUSY'])(
	'waits when an exclusive create over an occupied lock fails with %s',
	async (code) => {
		const { store, path } = await fixture()
		let elapsed = 0
		vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
		creating.mockImplementationOnce(() => {
			throw Object.assign(new Error('sharing violation'), { code })
		})
		wait.mockImplementationOnce(async () => {
			elapsed += 25
			await unlink(path)
		})

		await expect(store.readIndex()).resolves.toMatchObject({ total: 1 })
		expect(wait).toHaveBeenCalledTimes(1)
	},
)

it('keeps a permission error when no lock file exists', async () => {
	const { store, path } = await fixture()
	await unlink(path)
	creating.mockImplementationOnce(() => {
		throw Object.assign(new Error('denied'), { code: 'EACCES' })
	})

	await expect(store.readIndex()).rejects.toMatchObject({ code: 'EACCES' })
	expect(wait).not.toHaveBeenCalled()
})
