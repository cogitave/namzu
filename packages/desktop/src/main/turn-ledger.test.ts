import { describe, expect, it } from 'vitest'
import { applyOrdered, rebase } from '../shared/event-order.js'
import { emptyThread } from '../shared/projection.js'
import type { DesktopEvent, PermissionView, TurnLedgerView } from '../shared/protocol.js'
import { type LiveInputReceipt, type PendingMessage, TurnLedger } from './turn-ledger.js'

function message(id: string, createdAt = 1): PendingMessage {
	return { id, prompt: id, createdAt, files: [], draftRevision: 0 }
}

function steer(id: string, predecessors: string[] = []): LiveInputReceipt {
	return {
		id,
		prompt: id,
		createdAt: 2,
		scopeId: 'scope',
		status: 'pending',
		unknown: true,
		predecessors,
		draftRevision: 0,
	}
}

function prompt(id: string, details: Partial<PermissionView> = {}): PermissionView {
	return { id, sessionId: 'session', projectId: 'project', calls: [], ...details }
}

describe('the turn ledger', () => {
	it('settles one turn before handing the next queued message off', () => {
		const phases: TurnLedgerView['phase'][] = []
		const ledger = new TurnLedger(() => phases.push(ledger.phase))
		expect(ledger.phase).toBe('idle')
		expect(ledger.submit()).toBe(true)
		ledger.enqueue(message('first'))
		ledger.enqueue(message('second'))
		expect(ledger.takeNextQueued()).toBeUndefined()
		const settlement = Symbol()
		expect(ledger.endTurn(settlement, 'end_turn')).toBe(true)
		expect(ledger.running).toBe(false)
		expect(ledger.submit()).toBe(false)
		expect(ledger.releaseAdmission(Symbol())).toBe(false)
		expect(ledger.takeNextQueued()).toBeUndefined()
		expect(ledger.releaseAdmission(settlement)).toBe(true)
		expect(ledger.takeNextQueued()?.id).toBe('first')
		expect(ledger.submit()).toBe(true)
		expect(ledger.queue.map(({ id }) => id)).toEqual(['second'])
		expect(phases).toEqual(['running', 'running', 'running', 'settling', 'idle', 'idle', 'running'])
	})

	const kinds = [
		['approval', {}],
		['question', { question: { questions: [] } }],
		['plan', { calls: [{ id: 'call', name: 'exit_plan_mode', input: {}, isDestructive: false }] }],
		['consent', { appRequest: { apps: ['Editor'] } }],
	] as const satisfies readonly (readonly [
		TurnLedgerView['prompts'][number]['kind'],
		Partial<PermissionView>,
	])[]

	it.each(kinds)('opens and settles a %s prompt by id', (kind, details) => {
		const ledger = new TurnLedger()
		ledger.submit()
		expect(ledger.openPrompt(prompt('first', details), 'engine-first')).toBe(true)
		ledger.openPrompt(prompt('second'), 'engine-second')
		expect(ledger.phase).toBe('waiting')
		expect(ledger.snapshot().prompts).toEqual([
			{ promptId: 'first', kind, state: 'open' },
			{ promptId: 'second', kind: 'approval', state: 'open' },
		])
		expect(ledger.settlePrompt('first', 'answer')).toEqual({
			promptId: 'first',
			kind,
			state: 'settled',
			by: 'answer',
		})
		expect(ledger.phase).toBe('waiting')
		expect(ledger.settlePrompt('second', 'message')?.by).toBe('message')
		expect(ledger.phase).toBe('running')
	})

	it('shows an answer in flight and returns to open when the request finishes without settlement', () => {
		const ledger = new TurnLedger()
		ledger.submit()
		ledger.openPrompt(prompt('question', { question: { questions: [] } }), 'wire')
		const finish = ledger.beginAnswer('question')
		expect(ledger.snapshot().prompts[0]?.state).toBe('sending')
		finish()
		expect(ledger.snapshot().prompts[0]?.state).toBe('open')
		const finishSecond = ledger.beginAnswer('question')
		ledger.settlePrompt('question', 'answer')
		finishSecond()
		expect(ledger.snapshot().prompts).toEqual([])
	})

	it('keeps Stop busy until settlement, closes prompts and marks retained rows parked', () => {
		const ledger = new TurnLedger()
		ledger.submit()
		ledger.openPrompt(prompt('review'), 1)
		ledger.admitSteer(steer('steer'))
		ledger.enqueue(message('queue'))
		expect(ledger.stop()).toEqual([
			{ promptId: 'review', kind: 'approval', state: 'settled', by: 'stop' },
		])
		expect(ledger.phase).toBe('stopping')
		expect(ledger.running).toBe(true)
		const receipt = ledger.liveInputs.get('steer')
		expect(receipt && ledger.requeueSteer(receipt, false)).toBe(true)
		expect(ledger.snapshot().rows.map(({ id, state }) => [id, state])).toEqual([
			['steer', 'parked'],
			['queue', 'parked'],
		])
		const settlement = Symbol()
		ledger.endTurn(settlement, 'cancelled')
		ledger.releaseAdmission(settlement)
		expect(ledger.phase).toBe('idle')
		expect(ledger.queue).toHaveLength(2)
	})

	it('keeps rows on engine close and never revives the run from a late settlement', () => {
		const ledger = new TurnLedger()
		ledger.submit()
		ledger.openPrompt(prompt('review'), 1)
		ledger.admitSteer(steer('steer'))
		ledger.enqueue(message('queue'))
		expect(ledger.engineClosed()).toEqual([
			{ promptId: 'review', kind: 'approval', state: 'settled', by: 'engine' },
		])
		expect(ledger.phase).toBe('lost')
		expect(ledger.running).toBe(false)
		expect(ledger.snapshot().rows.map(({ id, state }) => [id, state])).toEqual([
			['queue', 'unverified'],
			['steer', 'unverified'],
		])
		const settlement = Symbol()
		ledger.endTurn(settlement, 'error')
		ledger.releaseAdmission(settlement)
		expect(ledger.phase).toBe('lost')
		expect(ledger.endTurn(Symbol(), 'error')).toBe(false)
		expect(ledger.restartLoaded()).toBe(true)
		expect(ledger.phase).toBe('idle')
		expect(ledger.snapshot().rows[0]?.state).toBe('unverified')
		expect(ledger.submit()).toBe(true)
	})

	it('preserves the row id and creation time when a queue row becomes a steer receipt', () => {
		const ledger = new TurnLedger()
		ledger.submit()
		ledger.enqueue(message('prior'))
		ledger.enqueue(message('next', 35))
		const before = ledger.snapshot()
		const receipt = steer('next', ['prior'])
		ledger.admitSteer(receipt, 'next')
		expect(ledger.queue.map(({ id }) => id)).toEqual(['prior'])
		expect(ledger.snapshot().rows[1]).toMatchObject({
			id: 'next',
			createdAt: 35,
			delivery: 'steer',
			state: 'delivering',
		})
		expect(before.rows[1]).toMatchObject({ id: 'next', delivery: 'queue', state: 'waiting' })
		expect(ledger.confirmReceipt(receipt, 'delivered')).toBe(true)
		expect(ledger.snapshot().rows[1]?.state).toBe('delivered')
		expect(ledger.requeueSteer(receipt, false)).toBe(false)
	})

	it('retains uncertain steers in predecessor order and blocks replay at the head', () => {
		const ledger = new TurnLedger()
		ledger.submit()
		const receipt = steer('uncertain', ['first'])
		ledger.enqueue(message('first'))
		ledger.enqueue(message('last'))
		ledger.admitSteer(receipt)
		expect(ledger.requeueSteer(receipt, true)).toBe(true)
		expect(ledger.snapshot().rows.map(({ id, state }) => [id, state])).toEqual([
			['first', 'waiting'],
			['uncertain', 'unverified'],
			['last', 'waiting'],
		])
		const settlement = Symbol()
		ledger.endTurn(settlement, 'end_turn')
		ledger.releaseAdmission(settlement)
		expect(ledger.takeNextQueued()?.id).toBe('first')
		expect(ledger.takeNextQueued()).toBeUndefined()
		expect(ledger.editQueued('uncertain', 'replacement')).toBe(false)
	})

	it('refuses transitions with no matching active turn, prompt or receipt', () => {
		const ledger = new TurnLedger()
		const review = prompt('review')
		expect(ledger.openPrompt(review, 1)).toBe(false)
		expect(ledger.stop()).toEqual([])
		expect(ledger.endTurn(Symbol())).toBe(false)
		expect(ledger.admitSteer(steer('idle'))).toBe(false)
		ledger.submit()
		expect(ledger.submit()).toBe(false)
		expect(ledger.openPrompt(review, 1)).toBe(true)
		expect(ledger.openPrompt(review, 2)).toBe(false)
		expect(ledger.settlePrompt('missing', 'answer')).toBeUndefined()
		expect(ledger.settlePrompt(review.id, 'answer')).toBeDefined()
		expect(ledger.settlePrompt(review.id, 'answer')).toBeUndefined()
		const receipt = steer('steer')
		expect(ledger.admitSteer(receipt)).toBe(true)
		expect(ledger.admitSteer(steer('steer'))).toBe(false)
		ledger.removeReceipt(receipt.id)
		expect(ledger.confirmReceipt(receipt, 'delivered')).toBe(false)
	})

	it('reuses a steer id only for the same authored draft and live scope', () => {
		const ledger = new TurnLedger()
		const attempt = {
			client: {},
			runtimeId: 'runtime',
			executionRevision: 1,
			scopeId: 'scope',
			draftRevision: 1,
			prompt: 'same text',
		}
		let minted = 0
		const mint = () => String(++minted)
		expect(ledger.steerId(attempt, mint)).toBe('1')
		expect(ledger.steerId({ ...attempt }, mint)).toBe('1')
		expect(ledger.steerId({ ...attempt, draftRevision: 2 }, mint)).toBe('2')
		expect(ledger.steerId({ ...attempt, scopeId: 'new scope' }, mint)).toBe('3')
		ledger.clearSteerAttempt()
		expect(ledger.steerId(attempt, mint)).toBe('4')
	})

	it('replaces the ledger in revision order and carries it through a snapshot read', () => {
		const ledger = new TurnLedger()
		ledger.submit()
		ledger.enqueue(message('turn two'))
		const event: DesktopEvent = {
			kind: 'turn-state',
			sessionId: 'session',
			revision: 1,
			ledger: ledger.snapshot(),
		}
		ledger.removeQueued(0)
		const next: DesktopEvent = { ...event, revision: 2, ledger: ledger.snapshot() }
		const waiting = applyOrdered(emptyThread(), next)
		expect(waiting.revision).toBe(0)
		const thread = applyOrdered(waiting, event)
		expect(thread.revision).toBe(2)
		expect(thread.turnLedger).toEqual(next.ledger)
		expect(applyOrdered(thread, event).turnLedger).toEqual(next.ledger)
		const snapshot = { ...emptyThread(), revision: 2, turnLedger: next.ledger }
		expect(rebase(snapshot, waiting.held, [event]).turnLedger).toEqual(next.ledger)
	})
})
