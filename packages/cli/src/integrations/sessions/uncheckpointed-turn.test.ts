import { beforeEach, describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => ({ loadTurnState: vi.fn() }))

vi.mock('@namzu/sdk', async (importOriginal) => ({
	...(await importOriginal<typeof import('@namzu/sdk')>()),
	loadTurnState: sdk.loadTurnState,
}))

const { busyTurnMessage, closeTurnWithoutCheckpoint, drainCommandLine } = await import(
	'./uncheckpointed-turn.js'
)

const scope: Record<string, string> = {
	tenantId: 'ten',
	projectId: 'prj',
	topicId: 'top',
	sessionId: 'ses',
}

beforeEach(() => sdk.loadTurnState.mockReset())

describe('closing a turn that never reached a checkpoint', () => {
	it('closes it when the turn left no checkpoint', async () => {
		sdk.loadTurnState.mockResolvedValue(null)
		const abandon = vi.fn(async () => {})
		const closed = await closeTurnWithoutCheckpoint({
			log: {} as never,
			store: {} as never,
			scope: scope as never,
			turnId: 'trn' as never,
			abandon,
		})
		expect(closed).toBe(true)
		expect(abandon).toHaveBeenCalledWith(
			'trn',
			expect.stringContaining('before its first checkpoint'),
		)
		expect(sdk.loadTurnState).toHaveBeenCalledWith({}, {}, { ...scope, turnId: 'trn' })
	})

	it('leaves a turn that has a checkpoint alone', async () => {
		sdk.loadTurnState.mockResolvedValue({ checkpointId: 'chk' })
		const abandon = vi.fn(async () => {})
		const closed = await closeTurnWithoutCheckpoint({
			log: {} as never,
			store: {} as never,
			scope: scope as never,
			turnId: 'trn' as never,
			abandon,
		})
		expect(closed).toBe(false)
		expect(abandon).not.toHaveBeenCalled()
	})
})

describe('the recovery command a message prints', () => {
	it('needs only the home and the session, which the message knows', () => {
		expect(drainCommandLine('/home/u/.namzu', 'ses-1')).toBe(
			'namzu drain --store /home/u/.namzu --session ses-1',
		)
	})

	it('quotes a home with spaces so it runs as printed', () => {
		expect(drainCommandLine("/Users/a b/it's", 's')).toBe(
			"namzu drain --store '/Users/a b/it'\\''s' --session s",
		)
	})

	it('names how to continue or close a turn that has a checkpoint', () => {
		const message = busyTurnMessage(
			{ sessionId: 'ses', state: 'interrupted', activeTurnId: 'trn' },
			'/h',
		)
		expect(message).toContain('already has an interrupted turn')
		expect(message).toContain('`namzu drain --store /h --session ses`')
		expect(message).toContain('`namzu drain --store /h --session ses --abandon`')
	})

	it('tells a caller to wait for a turn that is still running', () => {
		expect(
			busyTurnMessage({ sessionId: 'ses', state: 'running', activeTurnId: 'trn' }, '/h'),
		).toContain('Wait for it to finish')
	})
})
