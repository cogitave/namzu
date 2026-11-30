/**
 * A turn whose record cannot say whether files changed, or that was not
 * checked, draws no line in the terminal: live, and in a resumed conversation.
 * A failing check and a stale check still draw theirs.
 */
import {
	type Message,
	type SessionRecord,
	type TurnOutcome,
	createAssistantMessage,
	createUserMessage,
} from '@namzu/sdk'
import { describe, expect, it } from 'vitest'

import { projectConversation } from '../App.js'
import { outcomeNotice } from '../outcome-line.js'
import { type RestoreOptions, trailFromRecords } from '../restored-rows.js'

const SESSION = '00000000-0000-4000-8000-0000000000aa'
const turnId = (n: number) => `00000000-0000-4000-8000-00000000010${n}`

const record = (over: Partial<TurnOutcome>): TurnOutcome => ({
	verdict: 'unknown',
	basis: 'calls',
	changes: { total: 0, paths: [], outsideKnownTools: false },
	checks: [],
	...over,
})
const UNKNOWN = record({})
const UNCHECKED = record({
	verdict: 'unchecked',
	changes: { total: 1, paths: ['a.ts'], outsideKnownTools: false },
})

const FAILING = record({
	verdict: 'failing',
	changes: { total: 1, paths: ['a.ts'], outsideKnownTools: false },
	checks: [{ command: 'pnpm test', step: 2, result: 'failed', exitCode: 1 }],
})
const FAILED_LINE = 'Changed 1 file this turn · pnpm test failed'

interface Turn {
	readonly outcome?: unknown
	readonly end?: 'turn_completed' | 'turn_failed'
}

function conversation(turns: readonly Turn[], extra: Partial<RestoreOptions> = {}) {
	const messages: Message[] = []
	const records: SessionRecord[] = []
	let seq = 0
	const push = (r: Record<string, unknown>) =>
		records.push({
			v: 1,
			id: `r-${seq}`,
			seq: seq++,
			ts: '2026-10-24T10:00:00.000Z',
			sessionId: SESSION,
			...r,
		} as unknown as SessionRecord)
	turns.forEach((turn, i) => {
		const id = turnId(i)
		const user = { ...createUserMessage(`ask ${i}`), id: `u-${i}` } as Message
		const reply = { ...createAssistantMessage(`reply ${i}`), id: `a-${i}` } as Message
		messages.push(user, reply)
		push({ type: 'turn_started', turnId: id })
		for (const m of [user, reply])
			push({ type: 'message', turnId: id, messageId: m.id, role: m.role, content: m })
		if (turn.outcome !== undefined)
			push({ type: 'turn_outcome_recorded', turnId: id, ignorable: true, outcome: turn.outcome })
		push({ type: turn.end ?? 'turn_completed', turnId: id, result: '' })
	})
	let n = 0
	const rows = projectConversation(messages, () => `row-${++n}`, [], {
		trail: trailFromRecords(records),
		...extra,
	})
	return rows.map((row) => row.content)
}

describe('the end-of-turn line, live', () => {
	it('draws nothing for a turn the record cannot judge or that was not checked', () => {
		expect(outcomeNotice(UNKNOWN)).toBeUndefined()
		expect(outcomeNotice(UNCHECKED)).toBeUndefined()
	})

	it('still draws a failing check, every time', () => {
		expect(outcomeNotice(FAILING)).toBe(FAILED_LINE)
		expect(outcomeNotice(FAILING)).toBe(FAILED_LINE)
	})
})

describe('the end-of-turn line, in a resumed conversation', () => {
	it('draws nothing for unknown and not-checked turns, and a failing check as live', () => {
		const rows = conversation([{ outcome: UNKNOWN }, { outcome: UNCHECKED }, { outcome: FAILING }])
		expect(rows.filter((text) => /cannot tell|not checked|A command ran/.test(text))).toEqual([])
		expect(rows).toContain(FAILED_LINE)
	})

	it('draws nothing for a turn with no record, an unreadable one, or an unchanged one', () => {
		expect(
			conversation([
				{},
				{ outcome: { verdict: 'nonsense' } },
				{ outcome: record({ verdict: 'unchanged' }) },
			]),
		).toEqual(['ask 0', 'reply 0', 'ask 1', 'reply 1', 'ask 2', 'reply 2'])
	})

	it('reads like the live run over the same turns', () => {
		const verdicts = [UNKNOWN, FAILING, UNCHECKED]
		const live: string[] = []
		verdicts.forEach((outcome, i) => {
			live.push(`ask ${i}`, `reply ${i}`)
			const line = outcomeNotice(outcome)
			if (line) live.push(line)
		})
		expect(conversation(verdicts.map((outcome) => ({ outcome })))).toEqual(live)
	})
})
