import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createFixtureSet } from '../__fixtures__/plugin-folders.js'
import { removeTempDir } from '../__fixtures__/temp-dir.js'
import { validatePluginFolder } from '../integrations/plugins/validate.js'
import { runPluginInit } from './plugin-init.js'

let base: string
let set: ReturnType<typeof createFixtureSet>
beforeAll(() => {
	set = createFixtureSet()
	base = set.base
})
afterAll(() => removeTempDir(base))

function init(args: string[]) {
	const out: string[] = []
	const err: string[] = []
	const code = runPluginInit(args, {
		cwd: () => base,
		out: (t) => out.push(t),
		err: (t) => err.push(t),
	})
	return { code, out: out.join(''), err: err.join('') }
}

describe('namzu plugin init', () => {
	it('writes a plugin that validates clean', async () => {
		const r = init(['demo-plugin', '--description', 'A demo'])
		expect(r.code).toBe(0)
		const dir = join(base, 'demo-plugin')
		expect(JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')).description).toBe('A demo')
		expect(existsSync(join(dir, 'skills/hello/SKILL.md'))).toBe(true)
		expect(existsSync(join(dir, 'README.md'))).toBe(true)
		const report = await validatePluginFolder(dir)
		expect(report.problems).toEqual([])
		expect(report.status).toBe('clean')
	})

	it('refuses an existing folder and leaves it alone', () => {
		mkdirSync(join(base, 'taken'))
		const r = init(['taken'])
		expect(r.code).toBe(1)
		expect(r.err).toContain('already exists')
		expect(existsSync(join(base, 'taken', 'plugin.json'))).toBe(false)
	})

	it('refuses a bad name and a missing name with the usage status', () => {
		expect(init(['../Evil']).code).toBe(64)
		expect(init([]).code).toBe(64)
		expect(init(['a', '--nope']).code).toBe(64)
	})
})
