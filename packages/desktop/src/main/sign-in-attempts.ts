import { ExpectedHostAnswer } from '../shared/expected-host-answer.js'
import type { SignInStart, SignInStatus } from '../shared/sign-in-protocol.js'
import { externalSourceUrl } from './external-url.js'

export interface SignInTransport {
	start(providerId: string): Promise<unknown>
	status(attemptId: string): Promise<unknown>
	cancel(attemptId: string): Promise<unknown>
	complete?(attemptId: string, code: string): Promise<unknown>
	refresh?(): Promise<unknown>
	browserRequired?: boolean
}

interface Scheduler {
	now(): number
	schedule(task: () => void, delay: number): () => void
}

const systemScheduler: Scheduler = {
	now: Date.now,
	schedule(task, delay) {
		const timer = setTimeout(task, delay)
		return () => clearTimeout(timer)
	},
}

interface Attempt {
	provider: string
	start: SignInStart
	transport: SignInTransport
	status: SignInStatus
	stopPoll?: () => void
	stopExpiry?: () => void
	settling?: Promise<void>
}

function readStart(value: unknown): SignInStart {
	const start = value as Partial<SignInStart> | null
	if (
		!start ||
		typeof start.attemptId !== 'string' ||
		!start.attemptId ||
		typeof start.expiresAt !== 'number' ||
		!Number.isFinite(start.expiresAt) ||
		(start.kind !== 'url' && start.kind !== 'device-code') ||
		(start.kind === 'device-code' && (typeof start.code !== 'string' || !start.code))
	)
		throw new Error('The sign-in service returned an invalid request.')
	return {
		attemptId: start.attemptId,
		kind: start.kind,
		url: externalSourceUrl(start.url),
		...(start.kind === 'device-code' ? { code: start.code } : {}),
		expiresAt: start.expiresAt,
	}
}

function readStatus(value: unknown): SignInStatus {
	const status = value as Partial<SignInStatus> | null
	switch (status?.state) {
		case 'pending':
		case 'connected':
			return { state: status.state }
		case 'failed':
		case 'expired':
		case 'cancelled':
			if (typeof status.reason === 'string') return { state: status.state, reason: status.reason }
	}
	throw new Error('The sign-in service returned an invalid status.')
}

export class SignInAttempts {
	private readonly attempts = new Map<string, Attempt>()
	private readonly starting = new Map<string, Promise<SignInStart>>()
	private closed = false

	constructor(private readonly scheduler: Scheduler = systemScheduler) {}

	start(
		provider: string,
		transport: SignInTransport,
		open: (url: string) => Promise<void>,
	): Promise<SignInStart> {
		if (this.closed) throw new ExpectedHostAnswer('Namzu is closing.')
		const starting = this.starting.get(provider)
		if (starting) return starting
		const current = [...this.attempts.values()].find((attempt) => attempt.provider === provider)
		if (current?.status.state === 'pending') return Promise.resolve(current.start)
		if (current) this.attempts.delete(current.start.attemptId)
		const request = this.begin(provider, transport, open).finally(() =>
			this.starting.delete(provider),
		)
		this.starting.set(provider, request)
		return request
	}

	private async begin(
		provider: string,
		transport: SignInTransport,
		open: (url: string) => Promise<void>,
	): Promise<SignInStart> {
		const reply = await transport.start(provider)
		let start: SignInStart
		try {
			start = readStart(reply)
		} catch (error) {
			const id = (reply as Partial<SignInStart> | null)?.attemptId
			if (typeof id === 'string') await transport.cancel(id).catch(() => {})
			throw error
		}
		if (this.closed) {
			await transport.cancel(start.attemptId).catch(() => {})
			throw new ExpectedHostAnswer('Namzu is closing.')
		}
		const attempt: Attempt = { provider, start, transport, status: { state: 'pending' } }
		this.attempts.set(start.attemptId, attempt)
		attempt.stopExpiry = this.scheduler.schedule(
			() => void this.end(attempt, { state: 'expired', reason: 'The sign-in expired. Try again.' }),
			Math.max(0, start.expiresAt - this.scheduler.now()),
		)
		this.poll(attempt)
		// The URL stays available to copy if the system browser could not be opened.
		if (start.expiresAt > this.scheduler.now()) {
			void open(start.url).catch(() => {
				if (transport.browserRequired)
					return this.end(attempt, {
						state: 'failed',
						reason: 'Could not open your browser. Try again.',
					})
			})
		}
		return start
	}

	private owned(id: unknown): Attempt {
		const attempt = typeof id === 'string' ? this.attempts.get(id) : undefined
		if (!attempt) throw new ExpectedHostAnswer('This sign-in attempt is unavailable.')
		return attempt
	}

	status(id: unknown): SignInStatus {
		return this.owned(id).status
	}

	async cancel(id: unknown): Promise<SignInStatus> {
		const attempt = this.owned(id)
		await this.end(attempt, { state: 'cancelled', reason: 'Sign-in was cancelled.' })
		return attempt.status
	}

	async complete(id: unknown, code: unknown): Promise<void> {
		const attempt = this.owned(id)
		if (
			!attempt.transport.complete ||
			attempt.status.state !== 'pending' ||
			attempt.settling ||
			attempt.start.kind !== 'url'
		)
			throw new ExpectedHostAnswer('This sign-in is no longer waiting for a code.')
		if (typeof code !== 'string' || !code.trim() || code.length > 8192)
			throw new ExpectedHostAnswer('Paste the code or address from the browser.')
		try {
			const status = readStatus(
				await attempt.transport.complete(attempt.start.attemptId, code.trim()),
			)
			if (status.state !== 'pending') await this.settle(attempt, status)
		} catch {
			throw new ExpectedHostAnswer(
				'Could not send the sign-in code. Check the attempt or try again.',
			)
		}
	}

	private poll(attempt: Attempt): void {
		attempt.stopPoll = this.scheduler.schedule(async () => {
			try {
				const status = readStatus(await attempt.transport.status(attempt.start.attemptId))
				if (attempt.settling || attempt.status.state !== 'pending') return
				if (status.state === 'pending') this.poll(attempt)
				else await this.settle(attempt, status)
			} catch {
				await this.end(attempt, {
					state: 'failed',
					reason: 'Lost contact with the sign-in service. Try again.',
				})
			}
		}, 1_000)
	}

	private stopTimers(attempt: Attempt): void {
		attempt.stopPoll?.()
		attempt.stopExpiry?.()
	}

	private async publish(attempt: Attempt, status: SignInStatus): Promise<void> {
		if (status.state === 'connected' && attempt.transport.refresh) {
			try {
				await attempt.transport.refresh()
			} catch {
				attempt.status = {
					state: 'failed',
					reason:
						'Sign-in succeeded, but the provider list could not refresh. Reopen Models to check it.',
				}
				return
			}
		}
		attempt.status = status
	}

	private settle(attempt: Attempt, status: SignInStatus): Promise<void> | undefined {
		if (attempt.settling || attempt.status.state !== 'pending') return attempt.settling
		this.stopTimers(attempt)
		attempt.settling = this.publish(attempt, status)
		return attempt.settling
	}

	private end(attempt: Attempt, fallback: SignInStatus): Promise<void> | undefined {
		if (attempt.settling || attempt.status.state !== 'pending') return attempt.settling
		this.stopTimers(attempt)
		attempt.settling = (async () => {
			let status: SignInStatus = fallback
			try {
				const reply = readStatus(await attempt.transport.cancel(attempt.start.attemptId))
				if (reply.state === 'connected' || reply.state === 'expired') status = reply
			} catch {
				// The host also enforces expiry if the connection has gone away.
			}
			await this.publish(attempt, status)
		})()
		return attempt.settling
	}

	async close(): Promise<void> {
		this.closed = true
		await Promise.allSettled([
			...this.starting.values(),
			...[...this.attempts.values()].map((attempt) => this.cancel(attempt.start.attemptId)),
		])
	}
}
