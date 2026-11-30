import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { removeTempDir } from '../__fixtures__/temp-dir.js'
import { sessionOptionsFromConfig } from '../config/session-options.js'
import { parseExecFlags, resolveAddDirs } from './exec-flags.js'

describe('exec --add-dir', () => {
	let root: string
	let work: string
	let other: string
	beforeAll(() => {
		root = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-add-dir-')))
		work = join(root, 'work')
		other = join(root, 'other')
		mkdirSync(join(work, 'sub'), { recursive: true })
		mkdirSync(other)
		writeFileSync(join(root, 'file.txt'), 'x')
		symlinkSync(other, join(work, 'link'))
	})
	afterAll(() => removeTempDir(root))

	it('is read after the command and, repeated, collects every folder', () => {
		const flags = parseExecFlags(['--add-dir', 'a', '--add-dir=b', 'do it'])
		expect(flags.addDirs).toEqual(['a', 'b'])
		expect(flags.unknown).toEqual([])
		expect(flags.rest).toEqual(['do it'])
		expect(parseExecFlags(['p']).addDirs).toEqual([])
	})

	it('refuses an empty value rather than reading the prompt as the folder', () => {
		expect(() => parseExecFlags(['--add-dir=', 'p'])).toThrow(/--add-dir takes a folder/)
	})

	it('accepts an existing folder by its real path', () => {
		expect(resolveAddDirs([other], work)).toEqual({ dirs: [other] })
	})

	it('refuses a folder that is missing', () => {
		const result = resolveAddDirs([join(root, 'nope')], work)
		expect(result).toEqual({ error: `--add-dir does not exist: ${join(root, 'nope')}` })
	})

	it('refuses a file', () => {
		const result = resolveAddDirs([join(root, 'file.txt')], work)
		expect(result).toEqual({ error: `--add-dir is not a directory: ${join(root, 'file.txt')}` })
	})

	it('leaves out the working directory and anything inside it, links followed', () => {
		expect(resolveAddDirs([work, join(work, 'sub')], work)).toEqual({ dirs: [] })
	})

	it('stores a link by where it leads, so a later retarget cannot change the root', () => {
		const dirs = resolveAddDirs([join(work, 'link')], work)
		expect(dirs).toEqual({ dirs: [other] })
	})

	it('treats a folder whose name merely starts with two dots as inside', () => {
		mkdirSync(join(work, '..odd'))
		expect(resolveAddDirs([join(work, '..odd')], work)).toEqual({ dirs: [] })
	})

	it('names each folder once', () => {
		expect(resolveAddDirs([other, join(other, '.')], work)).toEqual({ dirs: [other] })
	})

	it('joins the configured folders as session roots, without dropping either', () => {
		const options = sessionOptionsFromConfig({ additionalDirectories: ['sub'] } as never, {
			cwd: work,
			additionalDirectories: [other],
		})
		expect(options.additionalDirectories).toEqual([join(work, 'sub'), other])
		const none = sessionOptionsFromConfig({} as never, { cwd: work })
		expect(none.additionalDirectories).toBeUndefined()
	})
})
