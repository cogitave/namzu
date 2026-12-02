import { z } from 'zod'

import { type MCPClient, MCP_RETIRE_CONNECTING_ATTEMPT } from './client.js'

/**
 * Keeps an MCP connection alive across a transport that drops.
 *
 * `MCPClient.connect()` is called exactly once, by whoever built the client.
 * `transport.onClose` sets `status = 'disconnected'`, emits the lifecycle
 * event and rejects everything pending — and nothing in the module schedules
 * another attempt. So one blip, one server restart, one laptop sleep, and the
 * plugin's tools are gone for the rest of the process while the plugin itself
 * still reports as enabled: the failure is silent at the layer a host looks at.
 *
 * This is a supervisor rather than a retry inside `connect()` on purpose. A
 * caller awaiting `connect()` wants to know whether the first attempt worked;
 * burying an unbounded retry in it would turn a fast, actionable failure at
 * startup into a hang. Recovery after a connection that once succeeded is a
 * different question, and it belongs to a different object.
 *
 * ## What bounds the retry
 *
 * A WINDOW, not a handful of attempts. `maxElapsedMs` (ten minutes by
 * default) is how long the supervisor keeps trying; the delay between
 * attempts doubles to `maxDelayMs` and stays there. An outage that a fixed
 * six attempts covered was over in about half a minute — the span of a
 * network blip, not of a VPN drop, a laptop that slept, or a server
 * restarting — and a process that had stopped trying while still reporting
 * the server as enabled had lost that server's tools for the rest of its
 * life. `maxAttempts` remains available as an optional ceiling for a caller
 * that wants one; it is absent by default, so the window alone bounds the
 * retry.
 *
 * Giving up is a report, not a silence: `onGaveUp` is called with the number
 * of attempts made when the window runs out.
 */

/** How the supervisor backs off. Every field has a default. */
export interface MCPReconnectOptions {
	/** Defaults to true. `false` makes this object inert rather than absent. */
	readonly enabled?: boolean
	/** First wait, in ms. Defaults to 500. */
	readonly initialDelayMs?: number
	/** Ceiling for the exponential wait, in ms. Defaults to 30_000. */
	readonly maxDelayMs?: number
	/**
	 * How long, in ms, the supervisor keeps retrying before it gives up.
	 * Defaults to 600_000 (ten minutes).
	 */
	readonly maxElapsedMs?: number
	/**
	 * A ceiling on the number of attempts, if the window has not already run
	 * out. Absent by default: the window bounds the retry.
	 */
	readonly maxAttempts?: number
	/**
	 * Called after a reconnect succeeds.
	 *
	 * A reconnected client is not the same as one that never dropped: its
	 * server may have restarted with a different tool list, and every
	 * subscription the host made through `onNotification` was made against a
	 * transport that no longer exists. The supervisor cannot know what a host
	 * needs to redo, so it says when rather than guessing what.
	 */
	readonly onReconnected?: () => void | Promise<void>
	/** Called when the attempts are exhausted. */
	readonly onGaveUp?: (attempts: number) => void
}

const DEFAULTS = {
	enabled: true,
	initialDelayMs: 500,
	maxDelayMs: 30_000,
	maxElapsedMs: 600_000,
	// Not a finite default on purpose. A finite one is what made a dropped
	// server's tools disappear for good about half a minute after the drop;
	// see the module doc above.
	maxAttempts: Number.POSITIVE_INFINITY,
} as const

/**
 * Watches one client and reconnects it when its transport drops.
 *
 * ## Stop it before you disconnect deliberately
 *
 * `MCPClient.disconnect()` emits the same `mcp_client_disconnected` event the
 * transport does when it dies, and the event carries nothing that tells the
 * two apart. So a supervisor that is still attached when a host tears its
 * client down will read the teardown as a fault and reconnect the thing the
 * host just closed.
 *
 * `stop()` is therefore part of the teardown sequence, not an optimisation:
 * call it BEFORE `disconnect()`. The ordering is the contract because the
 * event cannot be, and widening the event to carry a cause would change a
 * published union for every consumer.
 */
/**
 * Where the policy comes from, read fresh.
 *
 * A function rather than a value, and that is the difference between a
 * configuration seam that is live and one that merely exists: an operator
 * raising `maxAttempts` during an outage wants the retry that is happening
 * NOW to take it, not the next process. `ConfigRegistry` supplies
 * `() => scope.get()`; a caller with a fixed policy supplies a constant.
 */
export type MCPReconnectPolicySource = () => MCPReconnectOptions

export class MCPReconnectSupervisor {
	private readonly readPolicy: MCPReconnectPolicySource
	private unsubscribe?: () => void
	private stopped = false
	private inFlight = false
	/**
	 * The most recent `connect()` call this supervisor made.
	 *
	 * `connect()` cannot be cancelled, so an attempt the deadline abandoned
	 * may settle after a newer one has started. The number tells the late
	 * completion whether the client is still its to close: a newer attempt
	 * owns whatever the client is doing by then.
	 */
	private latestAttempt = 0
	/**
	 * How many connections the client has published, by lifecycle event.
	 *
	 * Used to tell a cleanup close's own events from a fresh outage. The
	 * `mcp_client_disconnected` an explicit close emits is the same event a
	 * dead transport emits, so a supervisor that suppressed them by time —
	 * while a close was pending — also swallowed a real outage: a host that
	 * reconnected by hand and then lost that connection before the old close
	 * settled was left with no retry at all.
	 */
	private published = 0
	/**
	 * `published` as it stood when each deadline cleanup close began.
	 *
	 * `connect()` takes no signal, so an attempt that outlasts the window
	 * cannot be cancelled: the deadline closes the transport it opened and a
	 * late completion is closed again, and the lifecycle events those closes
	 * emit describe the abandoned attempt, not a fresh outage. Such an event
	 * is recognised as cleanup only while no connection has been published
	 * since its close began: the client cannot be disconnected for real
	 * without having published the connection that dropped, so an event at
	 * the same count is a settling attempt rather than an outage. A close
	 * that never settles therefore cannot hide one either — the connection
	 * that replaces it raises the count — and a genuine drop whose restored
	 * connection is later closed again still starts its own window.
	 */
	private cleanupStarts: number[] = []
	private timer?: ReturnType<typeof setTimeout>
	private finishWait?: () => void

	constructor(
		private readonly client: MCPClient,
		options: MCPReconnectOptions | MCPReconnectPolicySource = {},
	) {
		this.readPolicy = typeof options === 'function' ? options : () => options
	}

	/**
	 * The policy as of right now.
	 *
	 * Called at each decision point rather than cached in a field. Caching it
	 * in the constructor is what made this a declaration nothing drove: the
	 * registry could be updated and the supervisor would go on using the
	 * numbers it read at start-up.
	 */
	private policy(): Required<Omit<MCPReconnectOptions, 'onReconnected' | 'onGaveUp'>> &
		Pick<MCPReconnectOptions, 'onReconnected' | 'onGaveUp'> {
		return { ...DEFAULTS, ...this.readPolicy() }
	}

	/** Begin watching. Idempotent. */
	start(): void {
		if (this.stopped || this.unsubscribe || !this.policy().enabled) return
		this.unsubscribe = this.client.onLifecycle((event) => {
			if (event.type === 'mcp_client_connected') {
				this.published++
				return
			}
			if (event.type !== 'mcp_client_disconnected' && event.type !== 'mcp_client_error') return
			// An abandoned attempt is never published, so an event that arrives
			// before any connection has been published since its close began is
			// that attempt settling, not a transport that dropped again. An
			// event after a publish is a real drop of the connection that
			// replaced it, and gets its own window.
			if (this.cleanupStarts.includes(this.published)) return
			void this.recover()
		})
	}

	/**
	 * Stop watching and cancel any pending attempt.
	 *
	 * Safe to call more than once, and safe to call from inside a reconnect —
	 * the loop checks `stopped` between waits, so a teardown during a backoff
	 * does not have to wait it out.
	 */
	stop(): void {
		this.stopped = true
		this.unsubscribe?.()
		this.unsubscribe = undefined
		// Clearing the timer alone strands recover() inside an unresolved
		// promise. Settle it so the stopped check can retire the loop.
		this.finishWait?.()
	}

	private async recover(): Promise<void> {
		// One recovery at a time. A transport can emit `error` and then
		// `close` for the same failure, and two overlapping loops would both
		// call `connect()` — the second landing on the "already connected"
		// throw of the first one's success.
		if (this.inFlight || this.stopped) return
		this.inFlight = true

		try {
			let delay = this.policy().initialDelayMs
			const startedAt = Date.now()
			let attempts = 0
			// Both bounds are re-read on EVERY iteration, not captured once. An
			// operator raising `maxAttempts` or `maxElapsedMs` mid-outage is
			// doing it because the attempts in flight are about to run out, and
			// a loop that had already fixed its ceiling would give up anyway.
			for (;;) {
				if (this.stopped) return
				if (attempts >= this.policy().maxAttempts) break
				// The first attempt always runs, so a window shorter than one
				// backoff still reaches the server once. Every later attempt
				// has to start inside what is left of the window.
				const firstAttempt = attempts === 0
				const elapsed = Date.now() - startedAt
				if (!firstAttempt && elapsed >= this.policy().maxElapsedMs) break
				// A wait never runs past the deadline: it is capped by what is
				// left of the window, so the attempt after it wakes at the
				// cutoff rather than a full backoff later.
				await this.wait(
					firstAttempt ? delay : Math.min(delay, this.policy().maxElapsedMs - elapsed),
				)
				if (this.stopped) return
				// A real wait can still outlast the window — a laptop that
				// slept through it wakes to a timer that already fired — so
				// the live deadline is checked again before any connect.
				if (!firstAttempt && Date.now() - startedAt >= this.policy().maxElapsedMs) break
				// The ceiling is read again HERE, after the wait, because the wait
				// is where a live policy changes: an operator lowering
				// `maxAttempts` during a backoff means the attempt about to start,
				// and checking it only at the top of the loop would let that
				// attempt run on a ceiling that no longer allows it.
				if (attempts >= this.policy().maxAttempts) break
				// Something else may have reconnected it while this waited —
				// a host retrying by hand, or a previous loop that had not yet
				// been observed. `connect()` throws when already connected, so
				// this asks rather than finding out by exception.
				if (this.client.isConnected()) return

				// Counted only once `connect()` is actually called: the number
				// the host is told when the retry gives up is what happened,
				// not what the backoff planned.
				attempts++
				// The window bounds the ATTEMPT as well as the wait before it:
				// a connect that is still in flight when the deadline passes
				// is abandoned there rather than awaited, so a server that
				// never answers cannot hold the report behind it.
				const outcome = await this.connectWithin(startedAt + this.policy().maxElapsedMs)
				if (this.stopped) {
					// A host may stop the supervisor and dispose its live policy
					// while connect() is still settling. Do not read that policy
					// or publish a reconnect callback after teardown. A failed
					// handshake can leave an opened transport too, and a
					// successful late connect needs a second close: the host may
					// have finished its own disconnect before this connect
					// settled. An expired attempt is still out and is closed by
					// `connectWithin` if it succeeds after the stop.
					if (outcome !== 'expired') this.closeLateConnection()
					return
				}
				if (outcome === 'expired') break
				if (outcome === 'failed') {
					// Deliberately swallowed: a failed attempt is the normal
					// case here and the client has already logged and emitted
					// its own error. Re-raising would surface a routine retry
					// as an unhandled rejection from a timer.
					delay = Math.min(delay * 2, this.policy().maxDelayMs)
					continue
				}
				// A completion that lands after the deadline never reaches
				// this line: the race below resolves `expired` and the loop
				// gives up, so no reconnect is published over a server the
				// host has been told is gone.
				await this.policy().onReconnected?.()
				return
			}
			if (this.stopped) return
			// A host may have reconnected the client by hand while the last
			// backoff ran. The timer wakes at the deadline, not at the moment
			// the transport came back, so reporting exhaustion here would tell
			// the host its tools are gone over a connection that is live.
			if (this.client.isConnected()) return
			// The attempts actually made, not the configured ceiling: with the
			// window as the bound the two are different numbers, and the host
			// reading this wants to know what happened, not what was allowed.
			this.policy().onGaveUp?.(attempts)
		} finally {
			this.inFlight = false
		}
	}

	/**
	 * Run one connection attempt against the end of the window.
	 *
	 * A handshake can HANG rather than fail: a server behind a VPN that is
	 * still down, or a socket that accepts and never answers, leaves
	 * `connect()` pending with nothing to time it out. Awaiting it directly
	 * would put the deadline behind the attempt, and the host would never be
	 * told the window ended.
	 *
	 * The deadline RETIRES the attempt, it does not merely stop waiting for
	 * it. `connect()` takes no signal, so the transport it opened keeps
	 * going: the deadline retires the attempt on the client so a handshake
	 * that answers past the cutoff cannot commit, then closes what the
	 * attempt opened, and a client that committed anyway is closed once more.
	 * Without that, the abandoned handshake would publish a connection
	 * (`mcp_client_connected`, a client that answers tool calls) over a
	 * server the host has just been told is gone — carrying the tool snapshot
	 * of the connection that dropped, because the recovery never ran the
	 * discovery a reconnect needs. The cleanup marks the publish count so
	 * that retirement's lifecycle events do not read as a fresh outage, and
	 * `latestAttempt` keeps this attempt from touching a client a newer one
	 * has taken over.
	 */
	private connectWithin(deadlineAt: number): Promise<'connected' | 'failed' | 'expired'> {
		const attempt = ++this.latestAttempt
		const connecting = this.client.connect().then(
			() => 'connected' as const,
			() => 'failed' as const,
		)
		let timer: ReturnType<typeof setTimeout> | undefined
		const deadline = new Promise<'expired'>((resolve) => {
			timer = setTimeout(
				() => {
					// The close below records the publish count it began at, and
					// its own lifecycle event is recognised as cleanup while that
					// count has not moved. A close rejects the pending handshake
					// at once and finishes on the transport later, so the mark
					// has to outlive the handshake rejection; but it must not
					// outlive the close itself, or a handshake that never
					// settles would suppress a genuine outage forever.
					const closeQuietly = async (): Promise<void> => {
						const mark = this.published
						this.cleanupStarts.push(mark)
						try {
							await this.client.disconnect().catch(() => {})
						} finally {
							const index = this.cleanupStarts.indexOf(mark)
							if (index >= 0) this.cleanupStarts.splice(index, 1)
						}
					}
					const retire = async () => {
						// Retire the attempt BEFORE closing it: a handshake
						// that answers past the close must refuse to publish a
						// connection rather than hand the host a server it has
						// been told is gone. A newer attempt has retired this
						// one already and owns whatever the client is doing.
						if (attempt === this.latestAttempt) {
							this.client[MCP_RETIRE_CONNECTING_ATTEMPT]?.()
						}
						// Retire the transport the attempt opened, so a handshake
						// still waiting cannot publish a connection later. A client
						// some other connection already restored by hand is not
						// this attempt's to close, and a stopped supervisor leaves
						// the teardown to its host.
						if (!this.stopped && attempt === this.latestAttempt && !this.client.isConnected()) {
							await closeQuietly()
						}
						const outcome = await connecting
						// A newer attempt owns the client by now; whatever
						// connected there is not this attempt's to close.
						if (outcome !== 'connected' || attempt !== this.latestAttempt) return
						// Teardown still owns the transport: a success that
						// lands after the stop gets the same second close the
						// direct path gives it.
						if (this.stopped) {
							this.closeLateConnection()
							return
						}
						// Unreachable through a client that honours the retirement
						// above, and kept for one that does not: a transport that
						// answered past the cutoff is closed again rather than
						// left live.
						await closeQuietly()
					}
					void retire().catch(() => {})
					resolve('expired')
				},
				Math.max(0, deadlineAt - Date.now()),
			)
		})
		return Promise.race([connecting, deadline]).finally(() => {
			if (timer) clearTimeout(timer)
		})
	}

	private closeLateConnection(): void {
		// A failed handshake can leave an opened transport, too. Stop is
		// synchronous and the host's disable path has its own bounded close;
		// keep this late cleanup best-effort without delaying recovery exit.
		void this.client.disconnect().catch(() => {})
	}

	private wait(ms: number): Promise<void> {
		return new Promise((resolve) => {
			const finish = () => {
				if (this.timer) clearTimeout(this.timer)
				this.timer = undefined
				if (this.finishWait === finish) this.finishWait = undefined
				resolve()
			}
			this.finishWait = finish
			this.timer = setTimeout(finish, ms)
		})
	}
}

/**
 * The policy as a schema, so a `ConfigRegistry` can validate an operator's
 * patch against it.
 *
 * The callbacks are absent from it on purpose: `onReconnected` and
 * `onGaveUp` are functions a host wires up in code, and neither survives
 * JSON or belongs in a file an operator edits. What is here is exactly the
 * part that is a NUMBER somebody wants to change during an outage.
 *
 * `maxAttempts` is the one key without a default. The supervisor's own
 * default for it is not a finite number, and a schema default has to be
 * one; a finite default here would silently put the short bound back that
 * `maxElapsedMs` exists to remove.
 */
export const MCPReconnectOptionsSchema = z.object({
	enabled: z.boolean().default(true),
	initialDelayMs: z.number().int().positive().default(DEFAULTS.initialDelayMs),
	maxDelayMs: z.number().int().positive().default(DEFAULTS.maxDelayMs),
	maxElapsedMs: z.number().int().positive().default(DEFAULTS.maxElapsedMs),
	maxAttempts: z.number().int().positive().optional(),
})
