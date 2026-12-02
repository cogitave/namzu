import { describe, expect, it, vi } from 'vitest'

import { TurnRecorder } from '../../../manager/session/turn-recorder.js'
import { ActivityStore } from '../../../store/activity/memory.js'
import { InMemorySessionLog } from '../../../store/session-log/index.js'
import type { SessionId, TurnId } from '../../../types/ids/index.js'
import { EventTranslator } from '../events.js'

/**
 * A store calls its listeners and does not wait on them. The activity listener
 * writes to the session log, so a log that refuses the write (a log whose file
 * was removed under a running turn starts over empty and refuses everything
 * but its first record) made the listener's promise reject into nobody's hands:
 * an unhandled rejection, which stops a process. The write is still refused;
 * what changed is that the refusal is reported on the log and the event still
 * reaches the live stream.
 */

const TURN = 'b20a3380-db4f-47a7-b446-d48bcbbbdfef' as TurnId
const SESSION = '661ca27b-88d4-4c9c-9c61-a2f296ac9aae' as SessionId

function deferred() {
	let resolve!: () => void
	const promise = new Promise<void>((settle) => {
		resolve = settle
	})
	return { promise, resolve }
}

describe('an activity the log refuses to record', () => {
	it('is reported on the log, still delivered live, and rejects nothing', async () => {
		const warned = deferred()
		const log = {
			info: vi.fn(),
			warn: vi.fn(() => warned.resolve()),
			error: vi.fn(),
			debug: vi.fn(),
			child: vi.fn(() => log),
		}
		const recorder = new TurnRecorder({
			turnId: TURN,
			agentId: 'a',
			agentName: 'A',
			turnConfig: { model: 'mock', tokenBudget: 0, timeoutMs: 0 },
			providerId: 'mock',
			log,
			sessionId: SESSION,
			topicId: 'bcc64cd7-b81a-4dff-a633-203f1a03a837',
			projectId: 'b0f376f8-52af-4302-bf4f-d7bcf3cf34c3',
			tenantId: 'a8bb2035-b5d5-4866-815b-a67fc7085cc6',
			sessionLog: new InMemorySessionLog({ sessionId: SESSION }),
		} as never)
		await recorder.open({ session: { cwd: '/tmp' } })
		await recorder.begin()
		vi.spyOn(recorder, 'appendEvent').mockRejectedValue(new Error('the log refused the record'))

		const unhandled: unknown[] = []
		const onUnhandled = (reason: unknown) => unhandled.push(reason)
		process.on('unhandledRejection', onUnhandled)
		try {
			const emitter = new EventTranslator(recorder, undefined, log)
			const store = new ActivityStore(TURN, {
				enabled: true,
				trackToolCalls: true,
				trackLlmTurns: true,
			})
			emitter.wireActivityStore(store)
			const activity = store.create({ type: 'tool_call', description: 'work' })
			if (!activity) throw new Error('the store did not create the activity')
			store.start(activity.id)
			await warned.promise
			// Let the rejection, had there been one, reach the process.
			await new Promise<void>((resolve) => setImmediate(resolve))

			expect(unhandled).toEqual([])
			expect(log.warn).toHaveBeenCalledWith(
				'Could not record a session event raised by a store',
				expect.objectContaining({ 'exception.message': 'the log refused the record' }),
			)
			expect([...emitter.drainPending()].map((event) => event.type)).toContain('activity_created')
		} finally {
			process.off('unhandledRejection', onUnhandled)
			await recorder.release()
		}
	})
})
