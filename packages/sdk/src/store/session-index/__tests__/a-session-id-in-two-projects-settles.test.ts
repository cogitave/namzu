import { copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ids } from '../../../__fixtures__/session-log/build.js'
import type { SessionId } from '../../../types/ids/index.js'
import { discoverSessionLogs } from '../rebuild.js'
import { SqliteSessionIndex } from '../sqlite.js'
import { SLUG, homeWithFixtures, syntheticLog } from './support.js'

let root: string
let home: string
let path: string
let copiedIds: string[]

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'namzu-session-index-dup-'))
	home = join(root, 'home')
	path = join(home, 'index.sqlite')
	const copied = homeWithFixtures(home)
	copiedIds = [...copied.keys()]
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

	it('lists the copy written last', async () => {
		const touch = (slug: string, seconds: number) => {
			for (const id of copiedIds) {
				const at = new Date(Date.UTC(2026, 0, 1, 0, 0, seconds))
				utimesSync(join(home, 'projects', slug, `${id}.jsonl`), at, at)
			}
		}
		const slugsOfCopied = async () =>
			new Set(
				(await discoverSessionLogs(home))
					.filter((log) => copiedIds.includes(log.sessionId))
					.map((log) => log.slug),
			)
		touch(SLUG, 1)
		touch('-work-copy', 2)
		expect(await slugsOfCopied()).toEqual(new Set(['-work-copy']))
		touch(SLUG, 3)
		expect(await slugsOfCopied()).toEqual(new Set([SLUG]))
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

	it('a background catch-up that has a new log to index finishes, and reads see that log', async () => {
		const seed = await SqliteSessionIndex.open({ home, path })
		seed.close()
		// Written after the index was current, so the catch-up has to index it, which reads the
		// row it wrote back: that read must not wait for the catch-up it is part of.
		const { sessionId, text } = syntheticLog('arrived-after-the-last-open', 2)
		writeFileSync(join(home, 'projects', SLUG, `${sessionId}.jsonl`), text)
		const index = await SqliteSessionIndex.open({ home, path, syncInBackground: true })
		try {
			expect((await index.getSession(sessionId))?.id).toBe(sessionId)
			expect((await index.listSessions()).map((s) => s.id)).toContain(sessionId)
		} finally {
			index.close()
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

	it('an index opened on demand reads no log until the first read, and that read sees them all', async () => {
		const seed = await SqliteSessionIndex.open({ home, path })
		const expected = (await seed.listSessions()).map((s) => s.id)
		seed.close()
		rmSync(path)
		const index = await SqliteSessionIndex.open({ home, path, syncOnDemand: true })
		try {
			expect(index.syncPending).toBe(true)
			expect(index.syncing).toBe(false)
			expect((await index.listSessions()).map((s) => s.id)).toEqual(expected)
			expect(index.syncPending).toBe(false)
		} finally {
			index.close()
		}
	})

	it('a write on an index opened on demand does not start the catch-up', async () => {
		const seed = await SqliteSessionIndex.open({ home, path })
		seed.close()
		const index = await SqliteSessionIndex.open({ home, path, syncOnDemand: true })
		try {
			const { sessionId, text } = syntheticLog('written-before-any-read', 2)
			const logPath = join(home, 'projects', SLUG, `${sessionId}.jsonl`)
			writeFileSync(logPath, text)
			await index.refresh({ sessionId, slug: SLUG, logPath })
			expect(index.syncPending).toBe(true)
			expect((await index.getSession(sessionId))?.id).toBe(sessionId)
			expect((await index.listSessions()).map((row) => row.id)).toContain(sessionId)
			expect(index.syncPending).toBe(false)
		} finally {
			index.close()
		}
	})

	it('a read about one indexed session on an index opened on demand reads only that log', async () => {
		const seed = await SqliteSessionIndex.open({ home, path })
		const id = ids.session('valid') as SessionId
		seed.close()
		const index = await SqliteSessionIndex.open({ home, path, syncOnDemand: true })
		try {
			expect((await index.getSession(id))?.id).toBe(id)
			expect(await index.listChildren(id)).toEqual([])
			await index.listTurns(id)
			expect(index.syncPending).toBe(true)
			// A listing is not about one session: it reads every log first.
			await index.listSessions()
			expect(index.syncPending).toBe(false)
		} finally {
			index.close()
		}
	})
})
