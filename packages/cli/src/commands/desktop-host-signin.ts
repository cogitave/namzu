import { randomUUID } from 'node:crypto'
import { type ProviderSignInFlow, providerSignInDrivers } from './login.js'

type Status =
	| { state: 'pending' | 'connected' }
	| { state: 'expired' | 'cancelled' | 'failed'; reason: string }

interface Attempt {
	id: string
	owner: AbortController
	expiresAt: number
	timer?: ReturnType<typeof setTimeout>
	status: Status
	flow?: ProviderSignInFlow
	completing?: boolean
}

class SignInError extends Error {
	constructor(code: string, message: string) {
		super(message)
		this.data = { code }
	}
	readonly data: { code: string }
}

function fields(params: Record<string, unknown>, ...keys: string[]): string[] {
	if (
		!params ||
		typeof params !== 'object' ||
		Array.isArray(params) ||
		Object.keys(params).length !== keys.length ||
		keys.some((key) => !Object.hasOwn(params, key))
	)
		throw new SignInError('invalid-signin-params', 'Invalid sign-in request.')
	return keys.map((key) => {
		const value = params[key]
		if (typeof value !== 'string' || !value.trim() || value.length > (key === 'code' ? 8192 : 100))
			throw new SignInError('invalid-signin-params', 'Invalid sign-in request.')
		return value.trim()
	})
}

export function createProviderSignInMethods(
	drivers: Readonly<
		Record<string, (signal: AbortSignal) => Promise<ProviderSignInFlow>>
	> = providerSignInDrivers,
) {
	// Only the most recent attempt for each supported provider is retained by this host.
	const attempts = new Map<string, Attempt>()
	const settle = (attempt: Attempt, status: Status) => {
		if (attempt.status.state !== 'pending') return
		attempt.status = status
		clearTimeout(attempt.timer)
		attempt.flow = undefined
		attempt.owner.abort()
	}
	const expire = (attempt: Attempt) =>
		settle(attempt, {
			state: 'expired',
			reason: 'The sign-in expired. Try again for a new request.',
		})
	const owned = (id: string | undefined) => {
		const attempt = [...attempts.values()].find((entry) => entry.id === id)
		if (!attempt)
			throw new SignInError('unknown-signin-attempt', 'This sign-in attempt is unavailable.')
		if (Date.now() >= attempt.expiresAt) expire(attempt)
		return attempt
	}
	const finish = async (attempt: Attempt, exchange: () => Promise<{ ok: boolean }>) => {
		attempt.completing = true
		try {
			if ((await exchange()).ok) {
				settle(attempt, { state: 'connected' })
				return
			}
		} catch {
			// Provider errors and exchange results may contain credentials. Use local wording.
		}
		settle(attempt, {
			state: 'failed',
			reason: 'The provider could not complete sign-in. Try again.',
		})
	}
	return {
		'namzu/providers/signin/available': (params: Record<string, unknown>) => {
			fields(params)
			return Object.keys(drivers)
		},
		'namzu/providers/signin/start': async (params: Record<string, unknown>) => {
			const [provider] = fields(params, 'providerId')
			const driver = provider && Object.hasOwn(drivers, provider) ? drivers[provider] : undefined
			if (!provider || !driver)
				throw new SignInError(
					'unsupported-provider-signin',
					'This provider does not offer sign-in here.',
				)
			if (attempts.get(provider)?.status.state === 'pending')
				throw new SignInError(
					'signin-in-progress',
					'A sign-in is already in progress for this provider.',
				)
			const lifetime = 5 * 60_000
			const attempt: Attempt = {
				id: randomUUID(),
				owner: new AbortController(),
				expiresAt: Date.now() + lifetime,
				status: { state: 'pending' },
			}
			attempts.set(provider, attempt)
			const startup = setTimeout(() => attempt.owner.abort(), 20_000).unref()
			attempt.timer = setTimeout(() => expire(attempt), lifetime).unref()
			let flow: ProviderSignInFlow
			try {
				flow = await driver(attempt.owner.signal)
				attempt.owner.signal.throwIfAborted()
			} catch {
				settle(attempt, { state: 'failed', reason: 'Could not start sign-in. Try again.' })
				throw new SignInError('signin-start-failed', 'Could not start sign-in. Try again.')
			} finally {
				clearTimeout(startup)
			}
			attempt.flow = flow
			if (flow.kind === 'device-code') void finish(attempt, flow.wait)
			return {
				attemptId: attempt.id,
				kind: flow.kind,
				url: flow.url,
				...(flow.kind === 'device-code' ? { code: flow.code } : {}),
				expiresAt: attempt.expiresAt,
			}
		},
		'namzu/providers/signin/status': (params: Record<string, unknown>) =>
			owned(fields(params, 'attemptId')[0]).status,
		'namzu/providers/signin/cancel': (params: Record<string, unknown>) => {
			const attempt = owned(fields(params, 'attemptId')[0])
			settle(attempt, { state: 'cancelled', reason: 'Sign-in was cancelled.' })
			return attempt.status
		},
		'namzu/providers/signin/complete': (params: Record<string, unknown>) => {
			const [id, code] = fields(params, 'attemptId', 'code')
			const attempt = owned(id)
			const flow = attempt.flow
			if (!code || flow?.kind !== 'url' || attempt.completing)
				throw new SignInError(
					'signin-code-unavailable',
					'This sign-in is no longer waiting for a code.',
				)
			void finish(attempt, () => flow.complete(code))
			return attempt.status
		},
	}
}
