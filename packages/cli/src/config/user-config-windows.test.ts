import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Document } from 'yaml'

import { removeTempDir } from '../__fixtures__/temp-dir.js'
import { CredentialStoreError } from '../integrations/providers/credential-store.js'
import { explainFailure } from '../tui/plain-failure.js'
import {
	UserConfigWriteError,
	type UserConfigWriteIo,
	writePrivateUserConfigWith,
} from './user-config.js'

const dirs: string[] = []
afterEach(() => {
	for (const dir of dirs.splice(0)) removeTempDir(dir)
})
function home(): string {
	const dir = mkdtempSync(join(tmpdir(), 'namzu-user-config-win-'))
	dirs.push(dir)
	return dir
}
const doc = () => new Document({ computerUse: { enabled: true } })

/** The Windows write path on Linux: every machine step is replaceable, and nothing waits. */
function io(over: Partial<UserConfigWriteIo> = {}): UserConfigWriteIo & { pauses: number[] } {
	const pauses: number[] = []
	return {
		platform: () => 'win32',
		restrict: () => {},
		rename: renameSync,
		makeWritable: () => {},
		pause: (ms) => pauses.push(ms),
		...over,
		pauses,
	}
}
const errno = (code: string) => Object.assign(new Error(code), { code })
const leftovers = (dir: string) => readdirSync(dir).filter((name) => name.endsWith('.tmp'))

describe('the user config write on Windows', () => {
	it('writes when every step answers', () => {
		const dir = home()
		const file = join(dir, 'config.yaml')
		const seen: string[] = []
		writePrivateUserConfigWith(file, doc(), io({ restrict: (path) => void seen.push(path) }))
		expect(readFileSync(file, 'utf8')).toMatch(/enabled: true/)
		expect(seen[0]).toBe(dir)
		expect(seen).toHaveLength(3)
	})

	it('asks again when Windows does not answer once, and writes', () => {
		const dir = home()
		const file = join(dir, 'config.yaml')
		let calls = 0
		const fake = io({
			restrict: () => {
				calls += 1
				if (calls === 1) throw new CredentialStoreError('icacls.exe timed out', { transient: true })
			},
		})
		writePrivateUserConfigWith(file, doc(), fake)
		expect(existsSync(file)).toBe(true)
		expect(fake.pauses).toEqual([100])
	})

	it('names the cause and the step when Windows never answers, and leaves nothing behind', () => {
		const dir = home()
		const file = join(dir, 'config.yaml')
		writeFileSync(file, 'keep: me\n')
		const fake = io({
			restrict: () => {
				throw new CredentialStoreError('could not read back the access-control list', {
					transient: true,
				})
			},
		})
		let thrown: unknown
		try {
			writePrivateUserConfigWith(file, doc(), fake)
		} catch (error) {
			thrown = error
		}
		expect(thrown).toBeInstanceOf(UserConfigWriteError)
		expect((thrown as UserConfigWriteError).problem).toBe('private-folder')
		expect(explainFailure(thrown, 'Could not save that setting.')).toMatch(
			/Windows did not answer.*Try again in a moment/,
		)
		expect(readFileSync(file, 'utf8')).toBe('keep: me\n')
		expect(leftovers(dir)).toEqual([])
		expect(fake.pauses).toHaveLength(2)
	})

	it('does not ask twice when another account has access, and says what to do', () => {
		const dir = home()
		const file = join(dir, 'config.yaml')
		const fake = io({
			restrict: () => {
				throw new CredentialStoreError('the folder grants Users (BU) access')
			},
		})
		let thrown: unknown
		try {
			writePrivateUserConfigWith(file, doc(), fake)
		} catch (error) {
			thrown = error
		}
		expect(fake.pauses).toEqual([])
		const sentence = explainFailure(thrown, 'Could not save that setting.')
		expect(sentence).toMatch(/gives other accounts access that Namzu cannot remove/)
		expect(sentence).toMatch(/NAMZU_HOME/)
		expect(sentence).not.toMatch(/--debug/)
	})

	it('reports a file that is not private when the temporary file fails its proof', () => {
		const dir = home()
		const file = join(dir, 'config.yaml')
		let calls = 0
		const fake = io({
			restrict: () => {
				calls += 1
				if (calls === 2) throw new CredentialStoreError('the file grants Everyone (WD) access')
			},
		})
		expect(() => writePrivateUserConfigWith(file, doc(), fake)).toThrow(/gives other accounts/)
		expect(existsSync(file)).toBe(false)
		expect(leftovers(dir)).toEqual([])
	})

	it('waits out a file another program is holding, then replaces it', () => {
		const dir = home()
		const file = join(dir, 'config.yaml')
		writeFileSync(file, 'old: true\n')
		let held = 3
		const fake = io({
			rename: (from, to) => {
				if (held-- > 0) throw errno('EBUSY')
				renameSync(from, to)
			},
		})
		writePrivateUserConfigWith(file, doc(), fake)
		expect(readFileSync(file, 'utf8')).toMatch(/enabled: true/)
		expect(fake.pauses).toEqual([25, 50, 75])
	})

	it('says a program is holding the file when the hold never ends', () => {
		const dir = home()
		const file = join(dir, 'config.yaml')
		writeFileSync(file, 'old: true\n')
		const fake = io({
			rename: () => {
				throw errno('EBUSY')
			},
		})
		let thrown: unknown
		try {
			writePrivateUserConfigWith(file, doc(), fake)
		} catch (error) {
			thrown = error
		}
		expect(explainFailure(thrown, 'Could not save that setting.')).toMatch(
			/Another program is holding .*OneDrive/,
		)
		expect(readFileSync(file, 'utf8')).toBe('old: true\n')
		expect(leftovers(dir)).toEqual([])
	})

	it('clears a read-only mark on the old file once and then succeeds', () => {
		const dir = home()
		const file = join(dir, 'config.yaml')
		writeFileSync(file, 'old: true\n')
		let readOnly = true
		const cleared: string[] = []
		const fake = io({
			rename: (from, to) => {
				if (readOnly) throw errno('EPERM')
				renameSync(from, to)
			},
			makeWritable: (path) => {
				cleared.push(path)
				readOnly = false
			},
		})
		writePrivateUserConfigWith(file, doc(), fake)
		expect(cleared).toEqual([file])
		expect(readFileSync(file, 'utf8')).toMatch(/enabled: true/)
	})

	it('names a read-only or forbidden file when clearing the mark does not help', () => {
		const dir = home()
		const file = join(dir, 'config.yaml')
		writeFileSync(file, 'old: true\n')
		const fake = io({
			rename: () => {
				throw errno('EACCES')
			},
		})
		expect(() => writePrivateUserConfigWith(file, doc(), fake)).toThrow(
			/read-only or you are not allowed/,
		)
		expect(readFileSync(file, 'utf8')).toBe('old: true\n')
	})

	it('writes a path with spaces and Turkish letters, over a file that already exists', () => {
		const dir = join(home(), 'Ayşe Çelik ğüşıöç')
		const file = join(dir, 'config.yaml')
		writePrivateUserConfigWith(file, new Document({ a: 1 }), io())
		writePrivateUserConfigWith(file, new Document({ a: 2 }), io())
		expect(readFileSync(file, 'utf8')).toBe('a: 2\n')
	})
})
