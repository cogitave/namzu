import { expect, it, vi } from 'vitest'
import { memorySession, records } from '../../../runtime/query/__tests__/support/session.js'
import { EventTranslator } from '../../../runtime/query/events.js'
import {
	type Message,
	createAssistantMessage,
	createUserMessage,
} from '../../../types/message/index.js'
import { generateTurnId } from '../../../utils/id.js'
import { TurnRecorder } from '../turn-recorder.js'

/**
 * A `compaction` record says what started the pass, how big the context was
 * before and after, real sizes. How long the pass took and the running total of tokens dropped are
 * a `compaction_measured` record after it, never fields of this one. A pass
 * that says nothing leaves the counts at zero and writes no second record.
 */

type Session = ReturnType<typeof memorySession>

async function open(session: Session, abandonInterrupted = false) {
	const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() }
	log.child.mockReturnValue(log)
	const rec = new TurnRecorder({
		...session,
		turnId: generateTurnId(),
		agentId: 'measured',
		agentName: 'Measured',
		turnConfig: { model: 'mock', tokenBudget: 0, timeoutMs: 0 },
		providerId: 'mock',
		log,
	})
	await rec.open({ session: { cwd: '/tmp' } })
	await new EventTranslator(rec).beginTurn(abandonInterrupted ? { abandonInterrupted: true } : {})
	rec.markRunning()
	return rec
}

function context(): Message[] {
	return [
		createUserMessage('first'),
		createAssistantMessage('one'),
		createUserMessage('second'),
		createAssistantMessage('two'),
	]
}

async function compactOnce(
	rec: TurnRecorder,
	live: Message[],
	facts?: Parameters<TurnRecorder['noteCompaction']>[0],
): Promise<Message[]> {
	const summary = createUserMessage('[COMPACTED CONTEXT] earlier work')
	const next = [summary, ...live.slice(-2)]
	if (facts) rec.noteCompaction(facts)
	rec.replaceMessages(next)
	await rec.flush()
	return next
}

it('writes the trigger, sizes, duration and running total of what the pass measured', async () => {
	const session = memorySession()
	const rec = await open(session)
	try {
		const live = context()
		for (const message of live) rec.pushMessage(message)
		await rec.flush()
		const next = await compactOnce(rec, live, {
			trigger: 'prepared',
			tokensBefore: 1000,
			tokensAfter: 400,
			durationMs: 62,
			precomputed: true,
		})
		await compactOnce(rec, [...next, createUserMessage('third'), createAssistantMessage('three')], {
			tokensBefore: 900,
			tokensAfter: 950,
			durationMs: 5,
		})
		const all = await records(session.sessionLog)
		const compactions = all.filter((r) => r.type === 'compaction')
		const measured = all.filter((r) => r.type === 'compaction_measured')
		expect(compactions).toHaveLength(2)
		expect(measured).toHaveLength(2)
		const [first, second] = compactions
		// The strict record says what an earlier release reads: real sizes, a trigger it knows.
		expect(first).toMatchObject({ trigger: 'auto', tokensBefore: 1000, tokensAfter: 400 })
		expect(first && 'durationMs' in first).toBe(false)
		expect(second).toMatchObject({ trigger: 'auto', tokensBefore: 900, tokensAfter: 950 })
		expect(measured[0]).toMatchObject({
			compactionId: first?.type === 'compaction' && first.compactionId,
			trigger: 'prepared',
			durationMs: 62,
			cumulativeDroppedTokens: 600,
			precomputed: true,
			ignorable: true,
		})
		// A pass that grew the context drops nothing: the total stays.
		expect(measured[1]).toMatchObject({ trigger: 'auto', cumulativeDroppedTokens: 600 })
		expect(measured[1] && 'precomputed' in measured[1]).toBe(false)
	} finally {
		await rec.release()
	}
})

it('leaves the counts at zero and the added fields out when the pass said nothing', async () => {
	const session = memorySession()
	const rec = await open(session)
	try {
		const live = context()
		for (const message of live) rec.pushMessage(message)
		await rec.flush()
		await compactOnce(rec, live)
		const record = (await records(session.sessionLog)).find((r) => r.type === 'compaction')
		expect(record).toMatchObject({ trigger: 'auto', tokensBefore: 0, tokensAfter: 0 })
		expect((await records(session.sessionLog)).some((r) => r.type === 'compaction_measured')).toBe(
			false,
		)
	} finally {
		await rec.release()
	}
})

it('a resumed session carries the running total on from its last record', async () => {
	const session = memorySession()
	const first = await open(session)
	const live = context()
	for (const message of live) first.pushMessage(message)
	await first.flush()
	await compactOnce(first, live, { tokensBefore: 1000, tokensAfter: 400, durationMs: 1 })
	await first.release()

	const again = await open(session, true)
	try {
		const history = context()
		for (const message of history) again.pushMessage(message)
		await again.flush()
		await compactOnce(again, history, { tokensBefore: 500, tokensAfter: 100, durationMs: 1 })
		const last = (await records(session.sessionLog))
			.filter((r) => r.type === 'compaction_measured')
			.at(-1)
		expect(last).toMatchObject({ cumulativeDroppedTokens: 1000 })
	} finally {
		await again.release()
	}
})
