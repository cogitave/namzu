import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { ensureFreshStoredCodexCredential } from './codex-oauth.js'
import {
	clearStoredCodexCredential,
	readStoredCodexCredential,
	writeStoredCodexCredential,
} from './credential-store.js'
import { CredentialRefreshRejectedError, CredentialWithdrawnError } from './oauth.js'

const roots: string[] = []

afterEach(() => {
	for (const root of roots.splice(0)) removeTempDir(root)
})

function home(): string {
	const root = mkdtempSync(join(tmpdir(), 'namzu-codex-refresh-'))
	roots.push(root)
	return root
}

function accessToken(accountId: string, expiresAt: number): string {
	const payload = Buffer.from(
		JSON.stringify({
			exp: Math.floor(expiresAt / 1_000),
			'https://api.openai.com/auth': { chatgpt_account_id: accountId },
		}),
	).toString('base64url')
	return `header.${payload}.signature`
}

function deferred<T>() {
	let resolve: (value: T) => void = () => {}
	const promise = new Promise<T>((settle) => {
		resolve = settle
	})
	return { promise, resolve }
}

describe('stored Codex refresh', () => {
	it('publishes the refreshed account credential with the source-compatible request', async () => {
		const root = home()
		const now = Date.now()
		writeStoredCodexCredential(
			{
				accessToken: accessToken('account-1', now - 1),
				refreshToken: 'refresh-before',
				expiresAt: now - 1,
				accountId: 'account-1',
			},
			root,
		)
		const refreshedToken = accessToken('account-1', now + 60 * 60_000)
		const fetchFn = vi
			.fn<typeof fetch>()
			.mockResolvedValue(
				new Response(
					JSON.stringify({ access_token: refreshedToken, refresh_token: 'refresh-after' }),
					{ status: 200 },
				),
			)

		const result = await ensureFreshStoredCodexCredential(undefined, {
			home: root,
			fetch: fetchFn,
			authOrigin: 'https://auth.example.test/',
			now,
		})

		expect(fetchFn).toHaveBeenCalledTimes(1)
		expect(fetchFn.mock.calls[0]?.[0]).toBe('https://auth.example.test/oauth/token')
		expect(JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body))).toMatchObject({
			grant_type: 'refresh_token',
			refresh_token: 'refresh-before',
		})
		expect(result).toMatchObject({
			accessToken: refreshedToken,
			refreshToken: 'refresh-after',
			accountId: 'account-1',
		})
		expect(readStoredCodexCredential(root)).toEqual(result)
	})

	it('does not overwrite a newer credential that wins while the network request is pending', async () => {
		const root = home()
		const now = Date.now()
		const original = {
			accessToken: accessToken('account-1', now - 1),
			refreshToken: 'refresh-original',
			expiresAt: now - 1,
			accountId: 'account-1',
		}
		const winner = {
			accessToken: accessToken('account-2', now + 60 * 60_000),
			refreshToken: 'refresh-winner',
			expiresAt: now + 60 * 60_000,
			accountId: 'account-2',
		}
		writeStoredCodexCredential(original, root)
		const held = deferred<Response>()
		const pending = ensureFreshStoredCodexCredential(undefined, {
			home: root,
			fetch: () => held.promise,
			now,
		})

		writeStoredCodexCredential(winner, root)
		held.resolve(
			new Response(
				JSON.stringify({
					access_token: accessToken('account-1', now + 60 * 60_000),
					refresh_token: 'refresh-from-stale-request',
				}),
				{ status: 200 },
			),
		)

		await expect(pending).resolves.toEqual(winner)
		expect(readStoredCodexCredential(root)).toEqual(winner)
	})

	it.each(['fresh', 'expired', 'unchanged', 'rejected again'] as const)(
		'rechecks a refused grant when the stored credential is %s',
		async (replacement) => {
			const root = home()
			const now = 1_800_000_000_000
			const credential = (grant: string, expiresAt: number) => ({
				accessToken: accessToken('account-1', expiresAt),
				refreshToken: grant,
				accountId: 'account-1',
				expiresAt,
			})
			const original = credential('old-grant', now - 2_000)
			const winner = credential(
				'new-grant',
				replacement === 'fresh' ? now + 3_600_000 : now - 1_000,
			)
			const successor = credential('renewed-grant', now + 7_200_000)
			writeStoredCodexCredential(original, root)
			const reject = () =>
				new Response(JSON.stringify({ error: { code: 'refresh_token_reused' } }), {
					status: 401,
				})
			const fetchFn = vi.fn<typeof fetch>().mockImplementationOnce(async () => {
				if (replacement !== 'unchanged') writeStoredCodexCredential(winner, root)
				return reject()
			})
			fetchFn.mockImplementationOnce(async (_url, init) => {
				expect(JSON.parse(String(init?.body)).refresh_token === winner.refreshToken).toBe(true)
				if (replacement === 'rejected again') {
					writeStoredCodexCredential(credential('third-grant', now), root)
					return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
				}
				return new Response(
					JSON.stringify({
						access_token: successor.accessToken,
						refresh_token: successor.refreshToken,
					}),
				)
			})
			const pending = ensureFreshStoredCodexCredential(undefined, {
				home: root,
				fetch: fetchFn,
				now,
			})
			if (replacement === 'unchanged' || replacement === 'rejected again') {
				await expect(pending).rejects.toBeInstanceOf(CredentialRefreshRejectedError)
			} else {
				const result = await pending
				const expected = replacement === 'fresh' ? winner : successor
				expect(result.accessToken === expected.accessToken).toBe(true)
				expect(result.refreshToken === expected.refreshToken).toBe(true)
				expect(readStoredCodexCredential(root)?.refreshToken === result.refreshToken).toBe(true)
			}
			expect(fetchFn).toHaveBeenCalledTimes(
				replacement === 'fresh' || replacement === 'unchanged' ? 1 : 2,
			)
		},
	)

	it('uses a fresh rotation already in the store without making a request', async () => {
		const root = home()
		const now = 1_800_000_000_000
		const expiresAt = now + 3_600_000
		const winner = {
			accessToken: accessToken('account-1', expiresAt),
			refreshToken: 'new-grant',
			expiresAt,
			accountId: 'account-1',
		}
		writeStoredCodexCredential(winner, root)
		const fetchFn = vi.fn<typeof fetch>()
		const result = await ensureFreshStoredCodexCredential(undefined, {
			home: root,
			fetch: fetchFn,
			now,
		})
		expect(result.accessToken === winner.accessToken).toBe(true)
		expect(fetchFn).not.toHaveBeenCalled()
	})

	it('treats logout during refresh as credential withdrawal, never as a session-local grant', async () => {
		const root = home()
		const now = Date.now()
		writeStoredCodexCredential(
			{
				accessToken: accessToken('account-1', now - 1),
				refreshToken: 'refresh-before',
				expiresAt: now - 1,
				accountId: 'account-1',
			},
			root,
		)
		const held = deferred<Response>()
		const pending = ensureFreshStoredCodexCredential(undefined, {
			home: root,
			fetch: () => held.promise,
			now,
		})

		clearStoredCodexCredential(root)
		held.resolve(
			new Response(
				JSON.stringify({
					access_token: accessToken('account-1', now + 60 * 60_000),
					refresh_token: 'refresh-after',
				}),
				{ status: 200 },
			),
		)

		await expect(pending).rejects.toBeInstanceOf(CredentialWithdrawnError)
		expect(readStoredCodexCredential(root)).toBeNull()
	})
})
