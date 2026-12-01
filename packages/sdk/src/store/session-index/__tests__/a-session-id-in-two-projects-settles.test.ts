import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { discoverSessionLogs } from '../rebuild.js'
import { SqliteSessionIndex } from '../sqlite.js'
import { SLUG, homeWithFixtures } from './support.js'

let root: string
let home: string
let path: string

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'namzu-session-index-dup-'))
	home = join(root, 'home')
	path = join(home, 'index.sqlite')
	const copied = homeWithFixtures(home)
	// Every session folder copied into a second project, as a test fixture copied around does.
	for (const id of copied.keys()) {
		const other = join(home, 'projects', '-work-copy')
		mkdirSync(other, { recursive: true })
		copyFileSync(join(home, 'projects', SLUG, `${id}.jsonl`), join(other, `${id}.jsonl`))
	}
})

afterEach(() => {
	rmSync(root, { recursive: true, force: true })
})

describe('one session id under two projects', () => {
	it('discovers one log per id', async () => {
		const logs = await discoverSessionLogs(home)
		expect(new Set(logs.map((log) => log.sessionId)).size).toBe(logs.length)
	})

	it('is fresh on a second open: nothing is re-read from the start', async () => {
		const first = await SqliteSessionIndex.open({ home, path })
		const before = (await first.listSessions()).map((s) => s.id)
		first.close()

		const second = await SqliteSessionIndex.open({ home, path })
		try {
			const states = []
			for (const log of await discoverSessionLogs(home)) states.push(await second.staleness(log))
			expect(states.length).toBeGreaterThan(0)
			// A fixture with a torn tail stays 'grown' (read from its indexed head on); only a
			// read from the start ('rewritten', 'truncated', 'unindexed') means the rows moved.
			expect(states.filter((state) => state !== 'fresh' && state !== 'grown')).toEqual([])
			expect((await second.listSessions()).map((s) => s.id)).toEqual(before)
		} finally {
			second.close()
		}
	})

	it('a background catch-up is waited for by the first read', async () => {
		const seed = await SqliteSessionIndex.open({ home, path })
		const expected = (await seed.listSessions()).map((s) => s.id)
		seed.close()
		rmSync(path)
		const index = await SqliteSessionIndex.open({ home, path, syncInBackground: true })
		try {
			expect((await index.listSessions()).map((s) => s.id)).toEqual(expected)
		} finally {
			index.close()
		}
	})
})
