import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SignInStatus } from '../shared/sign-in-protocol.js'
import { SignInAttempts } from './sign-in-attempts.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function fixture() {
	let serial = 0
	const attempts = new SignInAttempts({
		now: () => Date.now(),
		schedule(task, delay) {
			const timer = setTimeout(task, delay)
			return () => clearTimeout(timer)
		},
	})
	const transport = {
		start: vi.fn(async () => ({
			attemptId: String(++serial),
			kind: 'device-code',
			url: 'https://example.test/device',
			code: 'ABCD',
			expiresAt: Date.now() + 3_000,
		})),
		status: vi.fn(async (): Promise<SignInStatus> => ({ state: 'pending' })),
		cancel: vi.fn(
			async (): Promise<SignInStatus> => ({ state: 'cancelled', reason: 'Cancelled.' }),
		),
		complete: vi.fn(async () => ({ state: 'pending' })),
		refresh: vi.fn(async () => {}),
	}
	const open = vi.fn(async (_url: string) => {})
	const start = () => attempts.start('device', transport, open)
	return { attempts, transport, open, start }
}

it('shares a live attempt, opens the validated link, polls and refreshes before connecting', async () => {
	const { attempts, transport, open, start } = fixture()
	const [first, same] = await Promise.all([start(), start()])
	expect(first).toEqual(same)
	expect(transport.start).toHaveBeenCalledTimes(1)
	expect(open).toHaveBeenCalledExactlyOnceWith('https://example.test/device')
	await vi.advanceTimersByTimeAsync(1_000)
	expect(attempts.status(first.attemptId)).toEqual({ state: 'pending' })
	let finishRefresh: () => void = () => {}
	const refreshed = new Promise<void>((resolve) => {
		finishRefresh = resolve
	})
	transport.refresh.mockReturnValueOnce(refreshed)
	transport.status.mockResolvedValueOnce({ state: 'connected' })
	await vi.advanceTimersByTimeAsync(1_000)
	expect(transport.refresh).toHaveBeenCalledOnce()
	expect(attempts.status(first.attemptId).state).toBe('pending')
	finishRefresh()
	await refreshed
	expect(attempts.status(first.attemptId).state).toBe('connected')
	expect(vi.getTimerCount()).toBe(0)
})

it('cancels, retries and expires without leaving a poll scheduled', async () => {
	const { attempts, transport, start } = fixture()
	const first = await start()
	expect((await attempts.cancel(first.attemptId)).state).toBe('cancelled')
	expect(vi.getTimerCount()).toBe(0)
	const second = await start()
	expect(second.attemptId).not.toBe(first.attemptId)
	expect(() => attempts.status(first.attemptId)).toThrow('unavailable')
	await vi.advanceTimersByTimeAsync(3_000)
	expect(attempts.status(second.attemptId).state).toBe('expired')
	expect(transport.cancel.mock.calls).toEqual([[first.attemptId], [second.attemptId]])
	expect(vi.getTimerCount()).toBe(0)
})

it('cancels an attempt whose link fails the external-link rules', async () => {
	const { transport, start, open } = fixture()
	transport.start.mockResolvedValueOnce({
		attemptId: 'bad',
		kind: 'device-code',
		url: 'file:///private',
		code: 'ABCD',
		expiresAt: Date.now() + 3_000,
	})
	await expect(start()).rejects.toThrow('Only web source links')
	expect(transport.cancel).toHaveBeenCalledExactlyOnceWith('bad')
	expect(open).not.toHaveBeenCalled()
})

it('cancels a live attempt when the app closes', async () => {
	const { transport, start, attempts } = fixture()
	const { attemptId } = await start()
	await attempts.close()
	expect(transport.cancel).toHaveBeenCalledExactlyOnceWith(attemptId)
	expect(vi.getTimerCount()).toBe(0)
	expect(start).toThrow('closing')
})

it('finishes a browser flow with the pasted code and checks its result on the next poll', async () => {
	const { attempts, transport, start } = fixture()
	transport.start.mockResolvedValueOnce({
		attemptId: 'browser',
		kind: 'url',
		url: 'https://example.test/browser',
		expiresAt: Date.now() + 3_000,
		code: '',
	})
	const { attemptId } = await start()
	await attempts.complete(attemptId, '  test-code  ')
	expect(transport.complete).toHaveBeenCalledExactlyOnceWith(attemptId, 'test-code')
	transport.status.mockResolvedValueOnce({ state: 'connected' })
	await vi.advanceTimersByTimeAsync(1_000)
	expect(attempts.status(attemptId)).toEqual({ state: 'connected' })
})

it('reports success when the provider connected before cancellation reached the host', async () => {
	const { attempts, transport, start } = fixture()
	const { attemptId } = await start()
	transport.cancel.mockResolvedValueOnce({ state: 'connected' })
	expect(await attempts.cancel(attemptId)).toEqual({ state: 'connected' })
	expect(transport.refresh).toHaveBeenCalledOnce()
	expect(vi.getTimerCount()).toBe(0)
})

it('opens a callback-only tool server flow and expires it on the shared clock', async () => {
	const { attempts, transport, open } = fixture()
	const { complete: _complete, ...callbackTransport } = transport
	const url = 'http://127.0.0.1:8080/authorize?state=opaque'
	callbackTransport.start.mockResolvedValueOnce({
		attemptId: 'tool-server',
		kind: 'url',
		url,
		code: '',
		expiresAt: Date.now() + 3_000,
	})
	const { attemptId } = await attempts.start('tool-server', callbackTransport, open)
	expect(open).toHaveBeenCalledExactlyOnceWith(url)
	await expect(attempts.complete(attemptId, 'code')).rejects.toThrow('no longer waiting')
	await vi.advanceTimersByTimeAsync(3_000)
	expect(attempts.status(attemptId).state).toBe('expired')
	expect(callbackTransport.cancel).toHaveBeenCalledExactlyOnceWith(attemptId)
	expect(vi.getTimerCount()).toBe(0)
})
