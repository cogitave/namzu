import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { PEER_PROTOCOL_VERSION } from './protocol.js'
import {
	PEER_AGENTS_MAX,
	PEER_RECORD_VERSION,
	PeerRecordReaderSchema,
	PeerRecordSchema,
	derivePeerRef,
} from './record.js'

function validRecord() {
	return {
		v: PEER_RECORD_VERSION as 1,
		sessionId: 'sess-1',
		ref: derivePeerRef('sess-1'),
		pid: process.pid,
		startedAt: Date.now(),
		kind: 'tui' as const,
		cwd: '/home/user/project',
		permissionMode: 'default',
		state: 'idle' as const,
		acceptsMessages: true,
		address: 'uds:/run/namzu/sess-1.sock',
		token: 't'.repeat(32),
		protocol: PEER_PROTOCOL_VERSION,
		cliVersion: '1.0.0',
	}
}

describe('the agents list of a record', () => {
	const node = (n: number) => ({
		id: `n${n}`,
		kind: 'agent' as const,
		state: 'working' as const,
		name: `agent ${n}`,
		since: 1000 + n,
	})

	it('accepts rows with a parent and a detail, up to the cap, and refuses one more', () => {
		const full = Array.from({ length: PEER_AGENTS_MAX }, (_, n) => node(n))
		const withParent = [
			{ ...node(0), kind: 'workflow' as const },
			{ ...node(1), parent: 'n0', detail: 'reading' },
		]
		expect(PeerRecordSchema.safeParse({ ...validRecord(), agents: withParent }).success).toBe(true)
		expect(PeerRecordSchema.safeParse({ ...validRecord(), agents: full }).success).toBe(true)
		expect(
			PeerRecordSchema.safeParse({ ...validRecord(), agents: [...full, node(99)] }).success,
		).toBe(false)
	})

	it('keeps a row to state, name, one line and a time: no other field, no long text', () => {
		const bad = [
			{ ...node(1), prompt: 'secret' },
			{ ...node(1), state: 'sleeping' },
			{ ...node(1), kind: 'monitor' },
			{ ...node(1), name: 'x'.repeat(81) },
			{ ...node(1), detail: 'x'.repeat(161) },
		]
		for (const row of bad)
			expect(PeerRecordSchema.safeParse({ ...validRecord(), agents: [row] }).success).toBe(false)
	})

	it('is dropped, not fatal, for a reader that predates it', () => {
		const parsed = PeerRecordReaderSchema.safeParse({
			...validRecord(),
			agents: [node(1)],
			future: 1,
		})
		expect(parsed.success).toBe(true)
	})
})

describe('the detail line of a record', () => {
	it('accepts one line of at most 160 characters and refuses a longer one', () => {
		expect(PeerRecordSchema.safeParse({ ...validRecord(), detail: 'x'.repeat(160) }).success).toBe(
			true,
		)
		expect(PeerRecordSchema.safeParse({ ...validRecord(), detail: 'x'.repeat(161) }).success).toBe(
			false,
		)
	})
})

describe('the detail line for a reader', () => {
	it('drops a line that is too long or not a string and keeps the session', () => {
		for (const detail of ['x'.repeat(161), 7, { a: 1 }]) {
			const parsed = PeerRecordReaderSchema.safeParse({ ...validRecord(), detail })
			expect(parsed.success).toBe(true)
			expect(parsed.success && parsed.data.detail).toBeUndefined()
		}
		const ok = PeerRecordReaderSchema.safeParse({ ...validRecord(), detail: 'fine' })
		expect(ok.success && ok.data.detail).toBe('fine')
	})
})

describe('derivePeerRef', () => {
	it('is the first 6 hex characters of sha256(sessionId)', () => {
		const expected = createHash('sha256').update('sess-1', 'utf8').digest('hex').slice(0, 6)
		expect(derivePeerRef('sess-1')).toBe(expected)
		expect(derivePeerRef('sess-1')).toMatch(/^[0-9a-f]{6}$/)
	})

	it('is deterministic and distinguishes different session ids', () => {
		expect(derivePeerRef('a')).toBe(derivePeerRef('a'))
		expect(derivePeerRef('a')).not.toBe(derivePeerRef('b'))
	})
})

describe('PeerRecordSchema', () => {
	it('accepts a well-formed record', () => {
		expect(PeerRecordSchema.safeParse(validRecord()).success).toBe(true)
	})

	it('accepts a record with no title (falls back to a computed display name)', () => {
		const { title: _unused, ...rest } = { ...validRecord(), title: undefined }
		expect(PeerRecordSchema.safeParse(rest).success).toBe(true)
	})

	it('accepts a record with a title', () => {
		expect(
			PeerRecordSchema.safeParse({ ...validRecord(), title: 'Fix the flaky test' }).success,
		).toBe(true)
	})

	it('accepts a trail of at most four exchanges, newest last, and refuses a fifth', () => {
		const exchange = (n: number) => ({ with: 'abcdef', dir: n % 2 ? 'in' : 'out', at: 1000 + n })
		const four = [1, 2, 3, 4].map(exchange)
		expect(PeerRecordSchema.safeParse({ ...validRecord(), trail: four }).success).toBe(true)
		expect(
			PeerRecordSchema.safeParse({ ...validRecord(), trail: [...four, exchange(5)] }).success,
		).toBe(false)
	})

	it('keeps a trail to who, which way and when: no text, no other field', () => {
		const withText = { with: 'abcdef', dir: 'out', at: 1, text: 'secret' }
		expect(PeerRecordSchema.safeParse({ ...validRecord(), trail: [withText] }).success).toBe(false)
		expect(
			PeerRecordSchema.safeParse({
				...validRecord(),
				trail: [{ with: 'ZZZZZZ', dir: 'in', at: 1 }],
			}).success,
		).toBe(false)
		expect(
			PeerRecordSchema.safeParse({
				...validRecord(),
				trail: [{ with: 'abcdef', dir: 'up', at: 1 }],
			}).success,
		).toBe(false)
	})

	it('lets a reader that does not know a field drop it instead of losing the record', () => {
		const parsed = PeerRecordReaderSchema.safeParse({ ...validRecord(), future: 'field' })
		expect(parsed.success).toBe(true)
		expect(parsed.success && 'future' in parsed.data).toBe(false)
	})

	it('is a closed shape: refuses an unknown field', () => {
		expect(PeerRecordSchema.safeParse({ ...validRecord(), extra: true }).success).toBe(false)
	})

	it('refuses a record version other than 1', () => {
		expect(PeerRecordSchema.safeParse({ ...validRecord(), v: 2 }).success).toBe(false)
	})

	it('refuses a malformed ref', () => {
		expect(PeerRecordSchema.safeParse({ ...validRecord(), ref: 'ZZZZZZ' }).success).toBe(false)
	})

	it.each(['tui', 'exec', 'resident', 'scheduled'])('accepts session kind %s', (kind) => {
		expect(PeerRecordSchema.safeParse({ ...validRecord(), kind }).success).toBe(true)
	})

	it('refuses an unrecognised session kind', () => {
		expect(PeerRecordSchema.safeParse({ ...validRecord(), kind: 'daemon' }).success).toBe(false)
	})

	it.each(['busy', 'idle', 'awaiting-permission'])('accepts state %s', (state) => {
		expect(PeerRecordSchema.safeParse({ ...validRecord(), state }).success).toBe(true)
	})

	it('refuses a non-positive pid', () => {
		expect(PeerRecordSchema.safeParse({ ...validRecord(), pid: 0 }).success).toBe(false)
		expect(PeerRecordSchema.safeParse({ ...validRecord(), pid: -1 }).success).toBe(false)
	})

	it('refuses a protocol other than namzu-peer/1', () => {
		expect(PeerRecordSchema.safeParse({ ...validRecord(), protocol: 'namzu-peer/2' }).success).toBe(
			false,
		)
	})

	it('a scheduled run is a record of kind run that names its job and run, and a reader keeps both', () => {
		const run = { ...validRecord(), kind: 'run', jobName: 'nightly', runId: 'run-1' }
		const parsed = PeerRecordReaderSchema.safeParse(run)
		expect(parsed.success).toBe(true)
		expect(parsed.success && parsed.data.jobName).toBe('nightly')
		expect(PeerRecordSchema.safeParse(run).success).toBe(true)
		// An earlier reader's list of kinds does not have it, so it skips the record rather than misreading it.
		const earlier = ['tui', 'exec', 'resident', 'scheduled', 'cli', 'person', 'net']
		expect(earlier.includes(run.kind)).toBe(false)
		expect(PeerRecordReaderSchema.safeParse({ ...run, jobName: '' }).success).toBe(false)
	})
})
