import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../__fixtures__/temp-dir.js'
import type { ProjectId, TenantId, TopicId } from '../../../types/ids/index.js'
import { generateMessageId, generateSessionId, generateTurnId } from '../../../utils/id.js'
import { type LogMedium, SessionLogCore, type SessionLogWriteHealth } from '../core.js'
import { DiskLogMedium } from '../disk.js'
import type { SessionLease, SessionLog } from '../index.js'
import { InMemorySessionLeaseStore } from '../lease.js'
import { InMemoryLogMedium } from '../memory.js'
import { InMemorySpillStore } from '../spill.js'

type Draft = Parameters<SessionLog['append']>[1]

/** A medium whose volume can be filled and emptied, and which can leave half a record behind. */
class FullableMedium implements LogMedium {
	constructor(readonly inner: LogMedium = new InMemoryLogMedium()) {}
	/** Let this many writes succeed before refusing the next one. */
	writesBeforeFailure = 0
	code: string | undefined
	/** Bytes of a refused record that still land, as a short write leaves them. */
	partial = 0
	size = () => this.inner.size()
	read = (offset: number, length: number) => this.inner.read(offset, length)
	stream = (offset: number) => this.inner.stream(offset)
	truncate = (size: number, expected: number) => this.inner.truncate(size, expected)
	async append(bytes: Uint8Array, expectedOffset: number, sync: boolean): Promise<void> {
		if (this.code !== undefined && this.writesBeforeFailure === 0) {
			if (this.partial > 0) {
				await this.inner.append(bytes.subarray(0, this.partial), expectedOffset, sync)
				this.partial = 0
			}
			throw Object.assign(new Error('write failed'), { code: this.code })
		}
		if (this.writesBeforeFailure > 0) this.writesBeforeFailure -= 1
		await this.inner.append(bytes, expectedOffset, sync)
	}
}

const tempDirs: string[] = []
afterAll(() => removeTempDirs(tempDirs))

function open(options: { degradedBufferBytes?: number } = {}, medium = new FullableMedium()) {
	const sessionId = generateSessionId()
	const leases = new InMemorySessionLeaseStore()
	const log = new SessionLogCore({
		sessionId,
		medium,
		leases,
		spills: new InMemorySpillStore(),
		sync: 'none',
		...options,
	})
	const changes: SessionLogWriteHealth[] = []
	log.onWriteHealth((change) => changes.push(change))
	return { log, medium, sessionId, changes, leases }
}

async function begin(log: SessionLogCore) {
	const lease = (await log.claim({ holder: 'test', ttlMs: 60_000 })) as SessionLease
	await log.append(lease, {
		type: 'session_started',
		projectId: '4dfa889d-312b-4570-a8e3-e1ccd3f2274b' as ProjectId,
		tenantId: '2c8e25c0-8fc7-4427-8e9e-f338d6e51c02' as TenantId,
		topicId: '07c17470-7e89-4c5e-9680-2d10d92ac22a' as TopicId,
		cwd: '/tmp',
		agent: { id: 'a', name: 'A' },
	} as Draft)
	const turnId = generateTurnId()
	await log.beginTurn(lease, {
		turnId,
		userMessageId: generateMessageId(),
		config: { model: 'mock', tokenBudget: 0, timeoutMs: 0 },
	})
	return { lease, turnId }
}

const say = (log: SessionLogCore, lease: SessionLease, turnId: string, text: string) =>
	log.append(lease, {
		type: 'message',
		turnId,
		messageId: generateMessageId(),
		role: 'assistant',
		content: { role: 'assistant', content: text },
	} as unknown as Draft)

async function texts(log: SessionLogCore): Promise<string[]> {
	const read = await log.readAll()
	return read.entries.flatMap((e) => {
		const r = e.record as { type: string; content?: { content?: string } }
		return r.type === 'message' ? [String(r.content?.content)] : []
	})
}

describe('a full disk does not end the session', () => {
	it.each([
		['ENOSPC', 'disk_full'],
		['EDQUOT', 'quota_exceeded'],
		['EROFS', 'read_only'],
	])('keeps going when a write fails with %s and says so once', async (code, cause) => {
		const { log, medium, changes } = open()
		const { lease, turnId } = await begin(log)
		medium.code = code
		const first = await say(log, lease, turnId, 'one')
		const second = await say(log, lease, turnId, 'two')
		expect(second.record.seq).toBe(first.record.seq + 1)
		expect(second.record.prev?.seq).toBe(first.record.seq)
		expect(log.degraded).toBe(true)
		expect(changes).toEqual([
			{ state: 'degraded', cause, bufferedRecords: 1, bufferedBytes: expect.any(Number) },
		])
	})

	it('writes the waiting records in order when the disk has room, and says so once', async () => {
		const { log, medium, sessionId, changes } = open()
		const { lease, turnId } = await begin(log)
		await say(log, lease, turnId, 'saved')
		medium.code = 'ENOSPC'
		await say(log, lease, turnId, 'a')
		await say(log, lease, turnId, 'b')
		expect(await texts(log)).toEqual(['saved'])
		medium.code = undefined
		await say(log, lease, turnId, 'c')
		expect(log.degraded).toBe(false)
		expect(await texts(log)).toEqual(['saved', 'a', 'b', 'c'])
		await say(log, lease, turnId, 'd')
		expect(changes.map((c) => c.state)).toEqual(['degraded', 'recovered'])
		expect(changes[1]).toEqual({ state: 'recovered', flushedRecords: 3, droppedRecords: 0 })
		// The file is a whole chain a second reader accepts.
		const copy = new SessionLogCore({
			sessionId,
			medium,
			leases: new InMemorySessionLeaseStore(),
			spills: new InMemorySpillStore(),
		})
		expect((await copy.readAll()).intact).toBe(true)
	})

	it('cuts back the half of a record a refused write left behind', async () => {
		const { log, medium } = open()
		const { lease, turnId } = await begin(log)
		medium.code = 'ENOSPC'
		medium.partial = 20
		await say(log, lease, turnId, 'a')
		medium.code = undefined
		await say(log, lease, turnId, 'b')
		expect(await texts(log)).toEqual(['a', 'b'])
	})

	it('stays degraded while the disk is still full, retrying on each record', async () => {
		const { log, medium, changes } = open()
		const { lease, turnId } = await begin(log)
		medium.code = 'ENOSPC'
		for (const t of ['a', 'b', 'c']) await say(log, lease, turnId, t)
		expect(changes).toHaveLength(1)
		expect(log.degraded).toBe(true)
	})

	it.each([false, true])(
		'recovers an overflow on disk (interrupted flush: %s)',
		async (interrupted) => {
			const dir = await mkdtemp(join(tmpdir(), 'namzu-gap-'))
			tempDirs.push(dir)
			const disk = new DiskLogMedium(join(dir, 'session.jsonl'))
			const medium = new FullableMedium(disk)
			const { log, sessionId, leases, changes } = open({ degradedBufferBytes: 2000 }, medium)
			const { lease, turnId } = await begin(log)
			medium.code = 'ENOSPC'
			const body = 'x'.repeat(500)
			for (let i = 0; i < 12; i++) await say(log, lease, turnId, `${i}:${body}`)
			expect(changes.filter((c) => c.state === 'degraded' && c.dropping)).toHaveLength(1)

			const gap = {
				type: 'log_gap',
				seq: 3,
				droppedRecords: 11,
				firstDroppedSeq: 3,
				lastDroppedSeq: 13,
			}
			if (interrupted) {
				medium.writesBeforeFailure = 1
				medium.partial = 20
				await say(log, lease, turnId, 'retry')
				expect(log.degraded).toBe(true)
				const prefix = await log.readAll()
				expect(prefix.intact).toBe(true)
				expect(prefix.tornBytes).toBe(20)
				expect(prefix.entries.at(-1)?.record).toMatchObject(gap)
			}
			medium.code = undefined
			const recovered = await say(log, lease, turnId, 'last')
			await say(log, lease, turnId, 'after recovery')
			expect(changes.at(-1)).toEqual({
				state: 'recovered',
				flushedRecords: interrupted ? 3 : 2,
				droppedRecords: 11,
			})
			expect(await texts(log)).toEqual([
				`11:${body}`,
				...(interrupted ? ['retry'] : []),
				'last',
				'after recovery',
			])

			await log.release(lease)
			const copy = new SessionLogCore({
				sessionId,
				medium: disk,
				leases,
				spills: new InMemorySpillStore(),
			})
			const reopened = await copy.claim({ holder: 'reopened', ttlMs: 60_000 })
			expect(reopened?.fence).toBeGreaterThan(lease.fence)
			if (reopened === null) throw new Error('claim failed')
			const all = await copy.readAll()
			expect(all.intact).toBe(true)
			expect(all.tornBytes).toBe(0)
			expect(all.entries[2]?.record).toMatchObject({ ...gap, prev: all.entries[1]?.pointer })
			expect(all.entries.filter(({ record }) => String(record.type) === 'log_gap')).toHaveLength(1)
			expect(all.entries.at(-2)).toEqual(recovered)
			await copy.append(reopened, { type: 'session_updated', title: 'reopened' })
		},
	)

	it('keeps the session start when the first write fails and the buffer overflows', async () => {
		const { log, medium } = open({ degradedBufferBytes: 1 })
		medium.code = 'ENOSPC'
		const { lease, turnId } = await begin(log)
		await say(log, lease, turnId, 'discarded')
		medium.code = undefined
		await say(log, lease, turnId, 'saved')

		const all = await log.readAll()
		expect(all.intact).toBe(true)
		expect(all.entries.map(({ record }) => record.type)).toEqual([
			'session_started',
			'log_gap',
			'message',
		])
		expect(all.entries[1]?.record).toMatchObject({
			droppedRecords: 2,
			firstDroppedSeq: 2,
			lastDroppedSeq: 3,
		})
	})

	it('does not swallow an error that is not a refused volume', async () => {
		const { log, medium } = open()
		const { lease, turnId } = await begin(log)
		medium.code = 'EIO'
		await expect(say(log, lease, turnId, 'a')).rejects.toMatchObject({ code: 'EIO' })
		expect(log.degraded).toBe(false)
	})

	it('drops a failing queued record when the flush hits a different error', async () => {
		const { log, medium } = open()
		const { lease, turnId } = await begin(log)
		medium.code = 'ENOSPC'
		await say(log, lease, turnId, 'a')
		medium.code = 'EIO'
		await expect(say(log, lease, turnId, 'b')).rejects.toMatchObject({ code: 'EIO' })
		medium.code = undefined
		const c = await say(log, lease, turnId, 'c')
		expect(await texts(log)).toEqual(['a', 'c'])
		expect(c.record.prev?.seq).toBe(c.record.seq - 1)
	})

	it('gives a body it cannot spill an honest preview instead of failing', async () => {
		const sessionId = generateSessionId()
		const medium = new FullableMedium()
		const spills = new InMemorySpillStore()
		const log = new SessionLogCore({
			sessionId,
			medium,
			leases: new InMemorySessionLeaseStore(),
			spills: {
				write: () => Promise.reject(Object.assign(new Error('full'), { code: 'ENOSPC' })),
				read: (ref, options) => spills.read(ref, options),
			},
			sync: 'none',
			spillAboveBytes: 4000,
		})
		const { lease, turnId } = await begin(log)
		const entry = await say(log, lease, turnId, 'y'.repeat(20_000))
		const content = (entry.record as unknown as { content: { content: string } }).content.content
		expect(content).toContain('could not be saved')
	})
})
