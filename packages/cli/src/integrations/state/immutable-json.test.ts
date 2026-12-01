import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import * as store from '../providers/credential-store.js'
import { publishPrivateJsonIfAbsent } from './immutable-json.js'

vi.mock('node:os', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:os')>()
	return { ...actual, platform: vi.fn(actual.platform) }
})
vi.mock('../providers/credential-store.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../providers/credential-store.js')>()
	return { ...actual, restrictToOwner: vi.fn(actual.restrictToOwner) }
})

vi.mock('node:fs', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs')>()
	return { ...actual, fsyncSync: vi.fn(actual.fsyncSync) }
})

let home: string

afterEach(() => {
	vi.restoreAllMocks()
	removeTempDir(home)
})

describe('immutable JSON publication', () => {
	it('does not expose an unfinished record if preparing it fails', () => {
		home = fs.mkdtempSync(join(tmpdir(), 'namzu-immutable-json-'))
		const path = join(home, 'identity.json')
		vi.mocked(fs.fsyncSync).mockImplementationOnce(() => {
			throw new Error('disk sync failed')
		})

		expect(() => publishPrivateJsonIfAbsent(path, { id: 'candidate' })).toThrow('disk sync failed')
		expect(fs.existsSync(path)).toBe(false)
		expect(fs.readdirSync(home)).toEqual([])
	})

	it('never replaces an existing record, including an invalid one', () => {
		home = fs.mkdtempSync(join(tmpdir(), 'namzu-immutable-json-'))
		const path = join(home, 'identity.json')
		fs.writeFileSync(path, '{invalid')

		publishPrivateJsonIfAbsent(path, { id: 'candidate' })

		expect(fs.readFileSync(path, 'utf8')).toBe('{invalid')
		expect(fs.readdirSync(home)).toEqual(['identity.json'])
	})

	it('makes the folder private before it creates the candidate file, on Windows', async () => {
		home = fs.mkdtempSync(join(tmpdir(), 'namzu-immutable-json-'))
		const dir = join(home, 'state')
		const path = join(dir, 'identity.json')
		const os = await import('node:os')
		vi.mocked(os.platform).mockReturnValue('win32')
		const order: string[] = []
		vi.mocked(store.restrictToOwner).mockImplementation((target) => {
			order.push(target === dir ? 'folder' : 'file')
			if (target === dir) expect(fs.readdirSync(dir)).toEqual([])
		})

		publishPrivateJsonIfAbsent(path, { id: 'x' })

		expect(order).toEqual(['folder', 'file'])
	})

	it('does not touch the folder protection off Windows', async () => {
		home = fs.mkdtempSync(join(tmpdir(), 'namzu-immutable-json-'))
		const path = join(home, 'identity.json')
		const os = await import('node:os')
		vi.mocked(os.platform).mockReturnValue('linux')
		const seen: string[] = []
		vi.mocked(store.restrictToOwner).mockImplementation((target) => {
			seen.push(target)
		})
		publishPrivateJsonIfAbsent(path, { id: 'x' })
		expect(seen).toHaveLength(1)
		expect(seen[0]).not.toBe(home)
	})
})
