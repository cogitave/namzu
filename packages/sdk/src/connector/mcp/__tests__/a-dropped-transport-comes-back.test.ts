import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { MCPJsonRpcMessage, MCPTransport } from '../../../types/connector/index.js'
import { MCPClient } from '../client.js'
import { createMcpEraCache } from '../era.js'
import { MCPReconnectOptionsSchema, MCPReconnectSupervisor } from '../reconnect.js'

/**
 * `MCPClient.connect()` was called exactly once, by whoever built the client.
 * `transport.onClose` set `status = 'disconnected'`, emitted the lifecycle
 * event and rejected everything pending — and nothing anywhere scheduled a
 * second attempt. One blip, one server restart, one laptop sleep, and the
 * plugin's tools were gone for the life of the process while the plugin
 * itself kept reporting as enabled.
 *
 * The awkward part is the one these tests spend the most on: a deliberate
 * `disconnect()` emits the SAME `mcp_client_disconnected` event a dead
 * transport does, and the event carries nothing that separates them. So the
 * stop-before-disconnect ordering is the contract, and a supervisor that
 * ignored it would reconnect exactly what a host had just torn down.
 *
 * Stop settles a pending backoff, then the loop observes `stopped`. A connect
 * already in progress may settle later; neither success nor failure may read
 * a policy scope the host has since disposed or report a late reconnect.
 *
 * The other half of the story is how LONG it keeps trying. A fixed handful of
 * attempts with a capped delay is over in about half a minute, which is the
 * span of a blip rather than of the outages a remote server actually has, so
 * the bound is a window (`maxElapsedMs`) and giving up at its end is
 * reported.
 */

type Listener = (event: { type: string; clientId?: string; error?: string }) => void

function fakeClient(connect: () => Promise<unknown>) {
	const listeners: Listener[] = []
	/** The lifecycle events the client published, in order. */
	const lifecycle: string[] = []
	let connected = true
	const emit = (type: string): void => {
		lifecycle.push(type)
		for (const l of [...listeners]) l({ type })
	}
	const disconnect = vi.fn(async () => {
		connected = false
		emit('mcp_client_disconnected')
	})
	return {
		client: {
			isConnected: () => connected,
			connect: async () => {
				await connect()
				// A transport that answers publishes a connection even when the
				// deadline already retired it: this is the case the supervisor
				// has to close a second time.
				connected = true
				emit('mcp_client_connected')
			},
			disconnect,
			onLifecycle: (l: Listener) => {
				listeners.push(l)
				return () => {
					const i = listeners.indexOf(l)
					if (i >= 0) listeners.splice(i, 1)
				}
			},
		} as unknown as MCPClient,
		/** What the transport does when it dies. */
		drop(type = 'mcp_client_disconnected') {
			connected = false
			emit(type)
		},
		lifecycle,
		listenerCount: () => listeners.length,
		disconnect,
	}
}

/**
 * A real `MCPClient` over a transport whose last legacy handshake step can be
 * held, then finished after the client has already been closed.
 *
 * `notifications/initialized` is the send a legacy connection makes once
 * `initialize` has answered and before it commits. A socket close does not
 * necessarily stop a send that is already on its way, so a transport can
 * complete it after the close returned — the exact window in which a
 * handshake the supervisor has retired answers anyway.
 */
function heldLegacyClient() {
	let onMessage: ((message: MCPJsonRpcMessage) => void) | undefined
	let onClose: (() => void) | undefined
	let connected = false
	/** Whether the NEXT `notifications/initialized` send waits for `release`. */
	let hold = false
	let release: (() => void) | undefined
	/** Whether the NEXT `close()` waits for `finishClose()`. */
	let deferClose = false
	let finishClose: (() => void) | undefined
	const lifecycle: string[] = []

	const transport: MCPTransport = {
		connect: async () => {
			connected = true
		},
		close: async () => {
			if (deferClose) {
				deferClose = false
				await new Promise<void>((resolve) => {
					finishClose = resolve
				})
			}
			connected = false
		},
		send: async (message) => {
			if (message.method === 'notifications/initialized') {
				if (hold) {
					hold = false
					await new Promise<void>((resolve) => {
						release = resolve
					})
				}
				return
			}
			const result =
				message.method === 'initialize'
					? { serverInfo: { name: 'srv', version: '1' }, capabilities: {} }
					: {}
			// A real transport answers asynchronously; a same-tick reply would
			// make "sent" and "answered" one atomic step.
			queueMicrotask(() => onMessage?.({ jsonrpc: '2.0', id: message.id, result }))
		},
		onMessage: (handler) => {
			onMessage = handler
		},
		onClose: (handler) => {
			onClose = handler
		},
		onError: () => undefined,
		isConnected: () => connected,
	}

	const client = new MCPClient({
		serverName: 'srv',
		// Never dialled: `transport` is swapped in below before `connect()`
		// runs, the same way the other MCP fixtures do it. `command` still has
		// to satisfy the config type.
		transport: { type: 'stdio', command: 'unused' },
		eraCache: createMcpEraCache(),
	})
	;(client as unknown as { transport: MCPTransport }).transport = transport
	client.onLifecycle((event) => {
		lifecycle.push(event.type)
	})

	return {
		client,
		lifecycle,
		/** Hold the next connection's last handshake send until `release`. */
		hold: () => {
			hold = true
		},
		release: () => {
			release?.()
		},
		/** The transport dying, as an outage does. */
		drop: () => {
			connected = false
			onClose?.()
		},
		/** Hold the next `close()` until `finishClose()`. */
		deferNextClose: () => {
			deferClose = true
		},
		finishClose: () => {
			finishClose?.()
			finishClose = undefined
		},
	}
}

describe('a transport that drops is reconnected', () => {
	beforeEach(() => {
		vi.useFakeTimers()
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	it('reconnects after the transport closes', async () => {
		const connect = vi.fn(async () => {})
		const { client, drop } = fakeClient(connect)
		new MCPReconnectSupervisor(client, { initialDelayMs: 10 }).start()

		drop()
		await vi.advanceTimersByTimeAsync(50)

		// Against the previous code this is 0: nothing retried, ever.
		expect(connect).toHaveBeenCalledTimes(1)
	})

	it('reconnects after a transport error too', async () => {
		const connect = vi.fn(async () => {})
		const { client, drop } = fakeClient(connect)
		new MCPReconnectSupervisor(client, { initialDelayMs: 10 }).start()

		drop('mcp_client_error')
		await vi.advanceTimersByTimeAsync(50)

		expect(connect).toHaveBeenCalledTimes(1)
	})

	it('backs off and gives up rather than retrying forever', async () => {
		const connect = vi.fn(async () => {
			throw new Error('still down')
		})
		const gaveUp = vi.fn()
		const { client, drop } = fakeClient(connect)
		new MCPReconnectSupervisor(client, {
			initialDelayMs: 10,
			maxDelayMs: 40,
			maxAttempts: 3,
			onGaveUp: gaveUp,
		}).start()

		drop()
		await vi.advanceTimersByTimeAsync(5_000)

		// Removing the `attempt <= maxAttempts` bound makes this unbounded and
		// the call count climbs with the clock.
		expect(connect).toHaveBeenCalledTimes(3)
		expect(gaveUp).toHaveBeenCalledWith(3)
	})

	it('does not reconnect what a host deliberately disconnected', async () => {
		// The whole hazard. `disconnect()` emits the same event, so the
		// supervisor has to be stopped first — and `stop()` has to take effect
		// even though the event still arrives.
		const connect = vi.fn(async () => {})
		const { client, drop } = fakeClient(connect)
		const supervisor = new MCPReconnectSupervisor(client, { initialDelayMs: 10 })
		supervisor.start()

		supervisor.stop()
		drop()
		await vi.advanceTimersByTimeAsync(200)

		expect(connect, 'a deliberately closed client was reopened').not.toHaveBeenCalled()
	})

	it('abandons a backoff already in flight when stopped', async () => {
		// Teardown must settle the pending wait, not only clear its timer.
		const connect = vi.fn(async () => {
			throw new Error('down')
		})
		const { client, drop } = fakeClient(connect)
		const supervisor = new MCPReconnectSupervisor(client, { initialDelayMs: 50, maxAttempts: 5 })
		supervisor.start()

		drop()
		await vi.advanceTimersByTimeAsync(60)
		expect(connect).toHaveBeenCalledTimes(1)

		supervisor.stop()
		await vi.advanceTimersByTimeAsync(0)
		expect(Reflect.get(supervisor, 'inFlight')).toBe(false)
		await vi.advanceTimersByTimeAsync(5_000)

		expect(connect).toHaveBeenCalledTimes(1)
	})

	it.each(['resolves', 'rejects'] as const)(
		'ignores a connect that %s after stop and policy disposal',
		async (outcome) => {
			let finishConnect: ((error?: Error) => void) | undefined
			const connect = vi.fn(
				() =>
					new Promise<void>((resolve, reject) => {
						finishConnect = (error) => (error ? reject(error) : resolve())
					}),
			)
			const onReconnected = vi.fn()
			let disposed = false
			const readPolicy = vi.fn(() => {
				if (disposed) throw new Error('policy scope disposed')
				return { initialDelayMs: 10, onReconnected }
			})
			const { client, drop, disconnect } = fakeClient(connect)
			const supervisor = new MCPReconnectSupervisor(client, readPolicy)
			supervisor.start()

			drop()
			await vi.advanceTimersByTimeAsync(10)
			expect(connect).toHaveBeenCalledTimes(1)
			const policyReadsBeforeStop = readPolicy.mock.calls.length

			supervisor.stop()
			await client.disconnect()
			disposed = true
			supervisor.start()
			finishConnect?.(outcome === 'rejects' ? new Error('late connect failure') : undefined)
			await vi.advanceTimersByTimeAsync(0)

			expect(readPolicy).toHaveBeenCalledTimes(policyReadsBeforeStop)
			expect(onReconnected).not.toHaveBeenCalled()
			expect(disconnect).toHaveBeenCalledTimes(2)
			expect(client.isConnected()).toBe(false)
			expect(Reflect.get(supervisor, 'inFlight')).toBe(false)
		},
	)

	it('runs one recovery when a failure emits both error and close', async () => {
		// A transport commonly reports both for the same fault. Two loops
		// would both call `connect()`, and the second lands on the
		// already-connected throw of the first one's success. Removing the
		// `inFlight` guard fails this.
		const connect = vi.fn(async () => {})
		const { client, drop } = fakeClient(connect)
		new MCPReconnectSupervisor(client, { initialDelayMs: 10 }).start()

		drop('mcp_client_error')
		drop('mcp_client_disconnected')
		await vi.advanceTimersByTimeAsync(200)

		expect(connect).toHaveBeenCalledTimes(1)
	})

	it('runs one recovery even when the reconnect itself is slow', async () => {
		// The test above is satisfied by the `isConnected()` check alone: with
		// an instant `connect`, the first loop has already flipped the flag by
		// the time the second looks. The `inFlight` guard is what covers the
		// real shape, where the reconnect is in flight while the second loop
		// wakes — both pass `isConnected()`, both call `connect()`, and the
		// second lands on the already-connected throw of the first one's
		// success. Removing `inFlight` fails this one and not the other.
		let resolveConnect: (() => void) | undefined
		const connect = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					resolveConnect = resolve
				}),
		)
		const { client, drop } = fakeClient(connect)
		new MCPReconnectSupervisor(client, { initialDelayMs: 10 }).start()

		drop('mcp_client_error')
		drop('mcp_client_disconnected')
		await vi.advanceTimersByTimeAsync(100)

		expect(connect).toHaveBeenCalledTimes(1)
		resolveConnect?.()
	})

	it('tells the host when the connection came back', async () => {
		// A reconnected client is not a client that never dropped: its server
		// may have restarted with a different tool list. The supervisor cannot
		// know what to redo, so it reports when.
		const onReconnected = vi.fn()
		const { client, drop } = fakeClient(async () => {})
		new MCPReconnectSupervisor(client, { initialDelayMs: 10, onReconnected }).start()

		drop()
		await vi.advanceTimersByTimeAsync(50)

		expect(onReconnected).toHaveBeenCalledTimes(1)
	})

	it('is inert when disabled, and unsubscribes on stop', async () => {
		const connect = vi.fn(async () => {})
		const { client, drop, listenerCount } = fakeClient(connect)
		const off = new MCPReconnectSupervisor(client, { enabled: false })
		off.start()

		expect(listenerCount(), 'a disabled supervisor still subscribed').toBe(0)
		drop()
		await vi.advanceTimersByTimeAsync(200)
		expect(connect).not.toHaveBeenCalled()

		const on = new MCPReconnectSupervisor(client, { initialDelayMs: 10 })
		on.start()
		expect(listenerCount()).toBe(1)
		on.stop()
		expect(listenerCount(), 'stop left its listener behind').toBe(0)
	})

	it('keeps retrying across an outage that outlasts a handful of attempts', async () => {
		// Six attempts capped at 30s is over in about 31 seconds. A VPN drop, a
		// laptop that slept and a server restarting for a minute all outlast
		// that, and the server then stayed disconnected for the rest of the
		// process while still reporting as enabled. The retry has to still be
		// running minutes later.
		const connect = vi.fn(async () => {
			throw new Error('still down')
		})
		const gaveUp = vi.fn()
		const { client, drop } = fakeClient(connect)
		new MCPReconnectSupervisor(client, {
			initialDelayMs: 1_000,
			maxDelayMs: 30_000,
			onGaveUp: gaveUp,
		}).start()

		drop()
		await vi.advanceTimersByTimeAsync(5 * 60_000)

		// Against a bound of six attempts this is six, and the sixth is at 31s.
		expect(connect.mock.calls.length).toBeGreaterThan(6)
		expect(gaveUp, 'the window ended before five minutes were up').not.toHaveBeenCalled()
	})

	it('gives up at the end of the window and reports how many attempts it made', async () => {
		const connect = vi.fn(async () => {
			throw new Error('still down')
		})
		const gaveUp = vi.fn()
		const { client, drop } = fakeClient(connect)
		new MCPReconnectSupervisor(client, {
			initialDelayMs: 1_000,
			maxDelayMs: 5_000,
			maxElapsedMs: 60_000,
			onGaveUp: gaveUp,
		}).start()

		drop()
		await vi.advanceTimersByTimeAsync(10 * 60_000)

		// The number reported is what happened, not the configured ceiling: the
		// host reading it is deciding what to say about a server that is down.
		const attempts = connect.mock.calls.length
		expect(attempts).toBeGreaterThan(6)
		expect(gaveUp).toHaveBeenCalledTimes(1)
		expect(gaveUp).toHaveBeenCalledWith(attempts)

		// Bounded, not merely long: nothing further is scheduled after it gives up.
		await vi.advanceTimersByTimeAsync(60_000)
		expect(connect.mock.calls.length).toBe(attempts)
	})

	it('still reaches the server once when the window is shorter than one backoff', async () => {
		const connect = vi.fn(async () => {})
		const { client, drop } = fakeClient(connect)
		new MCPReconnectSupervisor(client, { initialDelayMs: 10, maxElapsedMs: 1 }).start()

		drop()
		await vi.advanceTimersByTimeAsync(50)

		expect(connect).toHaveBeenCalledTimes(1)
	})

	it('starts no attempt past the end of the window', async () => {
		// The window has to bound the ATTEMPT, not only the sleep before it.
		// The first attempt always runs, at t = 10ms, and fails; the wait
		// after it is the 15ms left of the 25ms window, not the full 20ms
		// backoff, so it wakes exactly at the cutoff and nothing connects
		// after it. Against a bound checked only before the sleep this is two
		// attempts, the second at t = 30ms — past the deadline.
		const connect = vi.fn(async () => {
			throw new Error('still down')
		})
		const gaveUp = vi.fn()
		const { client, drop } = fakeClient(connect)
		new MCPReconnectSupervisor(client, {
			initialDelayMs: 10,
			maxDelayMs: 30,
			maxElapsedMs: 25,
			onGaveUp: gaveUp,
		}).start()

		drop()
		// At t = 24ms the first attempt is done and the wait after it is
		// still running, so the window has not ended and nothing is reported.
		await vi.advanceTimersByTimeAsync(24)
		expect(connect).toHaveBeenCalledTimes(1)
		expect(gaveUp, 'the window was cut short').not.toHaveBeenCalled()

		// At the 25ms cutoff the wait ends and the report happens, once.
		await vi.advanceTimersByTimeAsync(1)
		expect(gaveUp).toHaveBeenCalledTimes(1)
		expect(gaveUp).toHaveBeenCalledWith(1)
	})

	it('retires an attempt still in flight at the deadline so it cannot publish a connection', async () => {
		// A handshake to a server whose network is still down does not
		// necessarily fail — it waits. Awaiting it unconditionally puts the
		// deadline behind the attempt and withholds the report for as long as
		// the socket holds, which is forever when nothing ever answers. The
		// window has to end the attempt, and a completion that lands after it
		// must not read as a reconnect over a server the host was told is gone.
		//
		// Ending the WAIT is not enough: the transport keeps going, and a
		// handshake that answers past the cutoff would publish a connection
		// the recovery never refreshed. So the deadline retires it.
		let finishConnect: (() => void) | undefined
		const connect = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finishConnect = resolve
				}),
		)
		const onReconnected = vi.fn()
		const gaveUp = vi.fn()
		const { client, drop, disconnect, lifecycle } = fakeClient(connect)
		new MCPReconnectSupervisor(client, {
			initialDelayMs: 10,
			maxElapsedMs: 25,
			onReconnected,
			onGaveUp: gaveUp,
		}).start()

		drop()
		lifecycle.length = 0
		await vi.advanceTimersByTimeAsync(10)
		expect(connect).toHaveBeenCalledTimes(1)
		expect(client.isConnected(), 'the attempt is in flight, not connected').toBe(false)

		// The attempt is still out at the cutoff. Against a supervisor that
		// awaits it, nothing is reported here or ever.
		await vi.advanceTimersByTimeAsync(14)
		expect(gaveUp, 'the window ended before the attempt did').not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1)
		expect(gaveUp).toHaveBeenCalledTimes(1)
		expect(gaveUp).toHaveBeenCalledWith(1)

		// The deadline closed the transport it opened instead of leaving it
		// out, so the client is not left live next to a report saying the
		// server is gone.
		expect(disconnect).toHaveBeenCalledTimes(1)
		expect(client.isConnected()).toBe(false)

		// The abandoned attempt completes late anyway, as a transport that
		// ignored the close does. It still cannot publish a connection, and
		// its settlement does not open a second window.
		lifecycle.length = 0
		finishConnect?.()
		await vi.advanceTimersByTimeAsync(0)

		expect(client.isConnected(), 'the abandoned handshake left a live client').toBe(false)
		expect(lifecycle, 'the late connection was not closed').toEqual([
			'mcp_client_connected',
			'mcp_client_disconnected',
		])
		expect(onReconnected).not.toHaveBeenCalled()
		expect(gaveUp).toHaveBeenCalledTimes(1)
		expect(connect).toHaveBeenCalledTimes(1)
	})

	it('refuses to publish a connection the deadline retired', async () => {
		// The commit is where a connection becomes real, and the real client
		// is what has to refuse it: closing the transport at the deadline is
		// not enough, because a send already on its way can finish after the
		// close and reach the commit. The host would then have a live client
		// answering tool calls with the snapshot of the connection that
		// dropped, though it was just told the server is gone.
		const server = heldLegacyClient()
		await server.client.connect()
		expect(server.client.isConnected()).toBe(true)

		const gaveUp = vi.fn()
		const onReconnected = vi.fn()
		new MCPReconnectSupervisor(server.client, {
			initialDelayMs: 10,
			maxElapsedMs: 25,
			onGaveUp: gaveUp,
			onReconnected,
		}).start()

		// The outage starts, and the reconnect is the handshake whose last
		// send will be held.
		server.hold()
		server.drop()
		await vi.advanceTimersByTimeAsync(10)
		expect(server.client.isConnected(), 'the attempt is in flight').toBe(false)

		await vi.advanceTimersByTimeAsync(14)
		expect(gaveUp, 'the window ended before the attempt did').not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1)
		expect(gaveUp).toHaveBeenCalledTimes(1)
		expect(gaveUp).toHaveBeenCalledWith(1)

		server.lifecycle.length = 0
		// The held send finishes anyway, past the close.
		server.release()
		await vi.advanceTimersByTimeAsync(0)

		expect(server.client.isConnected(), 'the retired attempt published a connection').toBe(false)
		expect(server.lifecycle, 'a retired attempt published a connection').not.toContain(
			'mcp_client_connected',
		)
		expect(onReconnected).not.toHaveBeenCalled()
		expect(gaveUp).toHaveBeenCalledTimes(1)
	})

	it('does not let a retired attempt change the connection that replaced it', async () => {
		// The same late answer, but the host reconnected by hand in between.
		// The retired attempt owns neither the status nor the lifecycle any
		// more: committing would replace a live connection, and reporting its
		// own failure would mark that connection broken.
		const server = heldLegacyClient()
		await server.client.connect()

		const gaveUp = vi.fn()
		new MCPReconnectSupervisor(server.client, {
			initialDelayMs: 10,
			maxElapsedMs: 25,
			onGaveUp: gaveUp,
		}).start()

		server.hold()
		server.drop()
		await vi.advanceTimersByTimeAsync(10)
		await vi.advanceTimersByTimeAsync(15)
		expect(gaveUp).toHaveBeenCalledTimes(1)

		// The host retries by hand while the retired handshake is still out.
		await server.client.connect()
		expect(server.client.isConnected()).toBe(true)
		server.lifecycle.length = 0

		server.release()
		await vi.advanceTimersByTimeAsync(0)

		expect(
			server.client.isConnected(),
			'the retired attempt closed the connection that replaced it',
		).toBe(true)
		expect(server.lifecycle, 'the retired attempt published a lifecycle event').toEqual([])
		expect(gaveUp).toHaveBeenCalledTimes(1)
	})

	it('does not start another window from the close that ends an abandoned attempt', async () => {
		// A transport close rejects the waiting handshake immediately and
		// finishes later, as a socket close does. The handshake settling first
		// used to release the `abandoned` guard, so the close's own lifecycle
		// event arrived looking like a fresh outage and opened a whole second
		// window behind the report that had just been made.
		let connected = false
		let rejectHandshake: ((err: Error) => void) | undefined
		let finishClose: (() => void) | undefined
		const listeners: Listener[] = []
		const emit = (type: string): void => {
			for (const l of [...listeners]) l({ type })
		}
		const connect = vi.fn(
			() =>
				new Promise<void>((_resolve, reject) => {
					rejectHandshake = reject
				}),
		)
		const client = {
			isConnected: () => connected,
			connect,
			disconnect: () => {
				// The pending handshake is rejected at once; the transport
				// finishes closing later.
				rejectHandshake?.(new Error('MCPClient disconnecting'))
				return new Promise<void>((resolve) => {
					finishClose = () => {
						connected = false
						emit('mcp_client_disconnected')
						resolve()
					}
				})
			},
			onLifecycle: (l: Listener) => {
				listeners.push(l)
				return () => {
					const i = listeners.indexOf(l)
					if (i >= 0) listeners.splice(i, 1)
				}
			},
		} as unknown as MCPClient
		const gaveUp = vi.fn()
		new MCPReconnectSupervisor(client, {
			initialDelayMs: 10,
			maxElapsedMs: 25,
			onGaveUp: gaveUp,
		}).start()

		emit('mcp_client_disconnected')
		await vi.advanceTimersByTimeAsync(10)
		expect(connect).toHaveBeenCalledTimes(1)

		await vi.advanceTimersByTimeAsync(15)
		expect(gaveUp).toHaveBeenCalledTimes(1)

		// The handshake rejection has landed; the close finishes now, and its
		// lifecycle event arrives after the report.
		await vi.advanceTimersByTimeAsync(0)
		finishClose?.()
		await vi.advanceTimersByTimeAsync(0)
		await vi.advanceTimersByTimeAsync(500)

		expect(connect, 'the close of an abandoned attempt opened a new window').toHaveBeenCalledTimes(
			1,
		)
		expect(gaveUp).toHaveBeenCalledTimes(1)
	})

	it('a close that settles late leaves the connection that replaced it intact', async () => {
		// The cleanup's close is still out when the host reconnects by hand.
		// Its completion belongs to the retired attempt: it must not mark the
		// live connection disconnected or publish a stale event.
		const server = heldLegacyClient()
		await server.client.connect()
		const gaveUp = vi.fn()
		new MCPReconnectSupervisor(server.client, {
			initialDelayMs: 10,
			maxElapsedMs: 25,
			onGaveUp: gaveUp,
		}).start()

		server.hold()
		server.drop()
		await vi.advanceTimersByTimeAsync(10)
		server.deferNextClose()
		await vi.advanceTimersByTimeAsync(15)
		expect(gaveUp).toHaveBeenCalledTimes(1)

		// The host reconnects by hand while the cleanup's close is pending.
		await server.client.connect()
		expect(server.client.isConnected()).toBe(true)
		server.lifecycle.length = 0

		// The retired attempt's close settles now.
		server.finishClose()
		await vi.advanceTimersByTimeAsync(0)

		expect(
			server.client.isConnected(),
			'a deferred close marked the newer connection disconnected',
		).toBe(true)
		expect(server.lifecycle, 'a deferred close published a stale event').toEqual([])
	})

	it('a fresh outage still starts a window while the expired handshake is pending', async () => {
		// The deadline's close settles, but the retired handshake never does.
		// The cleanup guard must be released with the close, not held behind
		// a handshake that may never answer: the host reconnects by hand, and
		// when that connection drops it is a real outage that has to be
		// retried.
		const server = heldLegacyClient()
		await server.client.connect()
		const gaveUp = vi.fn()
		const onReconnected = vi.fn()
		new MCPReconnectSupervisor(server.client, {
			initialDelayMs: 10,
			maxElapsedMs: 25,
			onGaveUp: gaveUp,
			onReconnected,
		}).start()

		server.hold()
		server.drop()
		await vi.advanceTimersByTimeAsync(10)
		await vi.advanceTimersByTimeAsync(15)
		expect(gaveUp).toHaveBeenCalledTimes(1)
		// The held send is still out: the retired handshake never settled.

		await server.client.connect()
		expect(server.client.isConnected()).toBe(true)
		server.lifecycle.length = 0

		// The restored connection drops for real.
		server.drop()
		await vi.advanceTimersByTimeAsync(10)

		expect(server.client.isConnected(), 'the fresh outage was not retried').toBe(true)
		expect(onReconnected).toHaveBeenCalledTimes(1)
		expect(gaveUp).toHaveBeenCalledTimes(1)
	})

	it('a fresh outage is retried even while a cleanup close has not settled', async () => {
		// A socket that never finishes closing leaves the deadline's own
		// close pending indefinitely. Suppressing events for as long as that
		// close is out swallows a real outage in between: the host reconnects
		// by hand, loses that connection, and nothing retries because the old
		// close is still settling. The cleanup's events are only its own
		// while no connection has been published since it began.
		const server = heldLegacyClient()
		await server.client.connect()
		const gaveUp = vi.fn()
		const onReconnected = vi.fn()
		new MCPReconnectSupervisor(server.client, {
			initialDelayMs: 10,
			maxElapsedMs: 25,
			onGaveUp: gaveUp,
			onReconnected,
		}).start()

		server.hold()
		server.drop()
		await vi.advanceTimersByTimeAsync(10)
		server.deferNextClose()
		await vi.advanceTimersByTimeAsync(15)
		expect(gaveUp).toHaveBeenCalledTimes(1)

		// The host reconnects by hand while the cleanup's close is still out.
		await server.client.connect()
		expect(server.client.isConnected()).toBe(true)
		server.lifecycle.length = 0

		// That restored connection drops for real before the old close
		// settles. It is a fresh outage and has to be retried.
		server.drop()
		await vi.advanceTimersByTimeAsync(10)

		expect(
			server.client.isConnected(),
			'the fresh outage was not retried while the old close was pending',
		).toBe(true)
		expect(onReconnected).toHaveBeenCalledTimes(1)
		expect(server.lifecycle).toEqual(['mcp_client_disconnected', 'mcp_client_connected'])

		// The old close settles now. Its own event is the retired attempt's
		// and must not be read as another outage on top of the retry.
		server.finishClose()
		await vi.advanceTimersByTimeAsync(0)
		await vi.advanceTimersByTimeAsync(50)

		expect(onReconnected).toHaveBeenCalledTimes(1)
		expect(gaveUp).toHaveBeenCalledTimes(1)
	})

	it('re-reads the attempt ceiling after the wait, not only before it', async () => {
		// `maxAttempts` is a live policy. An operator who lowers it during a
		// backoff is talking about the attempt about to start, not the one
		// after it; read only at the top of the loop, that attempt runs on a
		// ceiling that no longer allows it and the report counts it.
		const connect = vi.fn(async () => {
			throw new Error('still down')
		})
		const gaveUp = vi.fn()
		let maxAttempts = 2
		const { client, drop } = fakeClient(connect)
		new MCPReconnectSupervisor(client, () => ({
			initialDelayMs: 10,
			maxDelayMs: 30,
			maxAttempts,
			onGaveUp: gaveUp,
		})).start()

		drop()
		await vi.advanceTimersByTimeAsync(10)
		expect(connect).toHaveBeenCalledTimes(1)

		// Mid-backoff, past the top-of-loop check for the next attempt.
		maxAttempts = 1
		await vi.advanceTimersByTimeAsync(200)

		// Without the second check this is two attempts and a report of 2.
		expect(connect).toHaveBeenCalledTimes(1)
		expect(gaveUp).toHaveBeenCalledWith(1)
	})

	it('does not report exhaustion over a connection the host restored by hand', async () => {
		// The timer wakes at the deadline, not at the moment the transport
		// came back. A host that retried by hand while the supervisor was
		// still waiting would otherwise be told its tools were gone although
		// the connection is live again.
		let attempt = 0
		const connect = vi.fn(async () => {
			attempt++
			if (attempt === 1) throw new Error('still down')
		})
		const gaveUp = vi.fn()
		const { client, drop } = fakeClient(connect)
		new MCPReconnectSupervisor(client, {
			initialDelayMs: 10,
			maxDelayMs: 30,
			maxElapsedMs: 25,
			onGaveUp: gaveUp,
		}).start()

		drop()
		await vi.advanceTimersByTimeAsync(10)
		expect(connect).toHaveBeenCalledTimes(1)

		// Mid-backoff, with the deadline still ahead: the host reconnects.
		await vi.advanceTimersByTimeAsync(10)
		await client.connect()
		expect(client.isConnected()).toBe(true)

		await vi.advanceTimersByTimeAsync(5)
		expect(
			gaveUp,
			'the host was told its tools were gone while the connection was live',
		).not.toHaveBeenCalled()
	})

	it('honours an attempt ceiling the caller sets, window or not', async () => {
		const connect = vi.fn(async () => {
			throw new Error('still down')
		})
		const gaveUp = vi.fn()
		const { client, drop } = fakeClient(connect)
		new MCPReconnectSupervisor(client, {
			initialDelayMs: 10,
			maxAttempts: 2,
			onGaveUp: gaveUp,
		}).start()

		drop()
		await vi.advanceTimersByTimeAsync(60_000)

		expect(connect).toHaveBeenCalledTimes(2)
		expect(gaveUp).toHaveBeenCalledWith(2)
	})

	it('leaves the attempt ceiling to the window in the policy an operator edits', () => {
		const parsed = MCPReconnectOptionsSchema.parse({})

		expect(parsed.maxElapsedMs).toBe(600_000)
		// A finite default here would put the short bound back that the window
		// exists to remove, so the key is absent until an operator sets it.
		expect(parsed.maxAttempts).toBeUndefined()
	})
})
