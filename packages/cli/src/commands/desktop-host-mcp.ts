import { randomUUID } from 'node:crypto'
import { customisationLocked } from '../config/customisation-lock.js'
import { pendingProjectMcpServers } from '../config/load.js'
import {
	clearMcpOAuthCredentials,
	hasMcpOAuthTokens,
	isSecureMcpOAuthUrl,
} from '../integrations/mcp/oauth-store.js'
import { pluginServerApproved } from '../integrations/mcp/plugin-remote.js'
import type { McpServerRow } from '../integrations/mcp/server-listing.js'
import type { McpServerSpec } from '../integrations/mcp/servers.js'
import { resolveNamzuHome } from '../integrations/state/home.js'
import { isTrusted } from '../integrations/trust/store.js'
import { loginMcpServer } from './mcp-oauth-login.js'
import {
	mcpApprovalReason,
	mcpLoginTransport,
	probeMcpServer,
	resolveMcpActionServer,
	safeTestReason,
} from './mcp.js'

type Status =
	| { state: 'pending' | 'connected' }
	| { state: 'cancelled' | 'expired' | 'failed'; reason: string }

interface Attempt {
	id: string
	owner: AbortController
	expiresAt: number
	status: Status
	done: Promise<void>
}

function readField(params: Record<string, unknown>, key: string): string {
	const value = params?.[key]
	if (
		!params ||
		typeof params !== 'object' ||
		Array.isArray(params) ||
		Object.keys(params).length !== 1 ||
		!Object.hasOwn(params, key) ||
		typeof value !== 'string' ||
		!value.trim() ||
		value.length > 64 ||
		[...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
	)
		throw new Error('Invalid tool server request.')
	return value
}

function hasCredentials(url: string | undefined): boolean {
	try {
		return !!url && hasMcpOAuthTokens(url)
	} catch {
		return false
	}
}

export function createDesktopMcpActions(
	cwd: string,
	isPal: () => boolean,
	retryPlugin: (name: string) => void,
	retryServer: (name: string, spec: McpServerSpec) => void = () => {},
) {
	const attempts = new Map<string, Attempt>()
	const checks = new Map<
		string,
		{ config: string; reason?: string; signedOut?: boolean; authorized?: boolean }
	>()
	const checkTrust = () => {
		if (isPal() || !isTrusted(cwd)) throw new Error('This project is not trusted.')
	}
	const select = async (params: Record<string, unknown>) => {
		const name = readField(params, 'name')
		checkTrust()
		const { spec, fromPlugin } = await resolveMcpActionServer(name, cwd).catch(() => {
			throw new Error('Effective tool server configuration could not be loaded.')
		})
		checkTrust()
		if (!customisationLocked('servers') && pendingProjectMcpServers({ cwd }).pending.includes(name))
			throw new Error(mcpApprovalReason('this project’s .mcp.json', name))
		if (fromPlugin && !pluginServerApproved(resolveNamzuHome(), fromPlugin))
			throw new Error(mcpApprovalReason('an installed plugin', name))
		if (!spec) throw new Error('No server with this name in effective MCP configuration.')
		return { name, spec, fromPlugin }
	}
	const owned = (params: Record<string, unknown>) => {
		const id = readField(params, 'attemptId')
		const attempt = [...attempts.values()].find((entry) => entry.id === id)
		if (!attempt) throw new Error('This sign-in attempt is unavailable.')
		return attempt
	}
	const abort = (attempt: Attempt, state: 'cancelled' | 'expired' | 'failed', reason: string) => {
		if (attempt.status.state !== 'pending') return
		attempt.status = { state, reason }
		attempt.owner.abort()
	}
	const signIn = async (params: Record<string, unknown>) => {
		const { name, spec, fromPlugin } = await select(params)
		if (!spec.url || spec.command || !isSecureMcpOAuthUrl(new URL(spec.url)))
			throw new Error('Choose an HTTP tool server that supports secure sign-in.')
		const transport = mcpLoginTransport(name, spec, cwd)
		if (typeof transport === 'string')
			throw new Error(
				'Check the server configuration and remove any configured Authorization header before sign-in.',
			)
		const previous = attempts.get(transport.url)
		if (previous?.status.state === 'pending')
			throw new Error('A sign-in is already in progress for this address.')
		await previous?.done
		if (attempts.get(transport.url) !== previous)
			throw new Error('A sign-in is already in progress for this address.')
		const timeoutMs = 5 * 60_000
		const owner = new AbortController()
		const config = JSON.stringify(spec)
		let reveal!: (url: string) => void
		let refuse!: (error: Error) => void
		const authorization = new Promise<string>((resolve, reject) => {
			reveal = resolve
			refuse = reject
		})
		const attempt: Attempt = {
			id: randomUUID(),
			owner,
			expiresAt: Date.now() + timeoutMs,
			status: { state: 'pending' },
			done: Promise.resolve(),
		}
		attempts.set(transport.url, attempt)
		const expiry = setTimeout(
			() => abort(attempt, 'expired', 'The sign-in expired. Try again.'),
			timeoutMs,
		).unref()
		const startup = setTimeout(
			() => abort(attempt, 'failed', 'Could not start sign-in. Try again.'),
			20_000,
		).unref()
		attempt.done = loginMcpServer({
			name,
			endpoint: transport.url,
			...(transport.headers ? { headers: transport.headers } : {}),
			noBrowser: true,
			timeoutMs,
			signal: owner.signal,
			openAuthorization: (url) => {
				clearTimeout(startup)
				reveal(url)
			},
			beforeExchange: async () => {
				const current = await select(params)
				if (JSON.stringify(current.spec) !== config)
					throw new Error('The tool server configuration changed.')
			},
			onConnected: () => {
				if (attempt.status.state !== 'pending') return
				checks.set(name, { config, authorized: true })
				if (fromPlugin) retryPlugin(name)
				else retryServer(name, spec)
				attempt.status = { state: 'connected' }
			},
			print: () => {},
		})
			.then(
				() => {
					refuse(new Error('The tool server is already connected.'))
				},
				() => {
					if (attempt.status.state === 'pending')
						attempt.status = {
							state: 'failed',
							reason: 'Could not complete tool server sign-in. Try again.',
						}
					refuse(new Error('Could not start tool server sign-in. Try again.'))
				},
			)
			.finally(() => {
				clearTimeout(expiry)
				clearTimeout(startup)
			})
		const url = await authorization
		return { attemptId: attempt.id, kind: 'url', url, expiresAt: attempt.expiresAt }
	}

	return {
		methods: {
			'namzu/mcp/login': signIn,
			'namzu/mcp/login/status': (params: Record<string, unknown>) => owned(params).status,
			'namzu/mcp/login/cancel': async (params: Record<string, unknown>) => {
				const attempt = owned(params)
				abort(attempt, 'cancelled', 'Sign-in was cancelled.')
				await attempt.done
				return attempt.status
			},
			'namzu/mcp/logout': async (params: Record<string, unknown>) => {
				const { name, spec } = await select(params)
				if (!spec.url || spec.command) throw new Error('Choose an HTTP tool server.')
				const attempt = attempts.get(spec.url)
				if (attempt) {
					abort(attempt, 'cancelled', 'Sign-in was cancelled.')
					await attempt.done
				}
				const removed = clearMcpOAuthCredentials(spec.url)
				checks.set(name, { config: JSON.stringify(spec), signedOut: true })
				return { removed }
			},
			'namzu/mcp/test': async (params: Record<string, unknown>) => {
				const { name, spec, fromPlugin } = await select(params)
				const { reason } = await probeMcpServer(name, spec, cwd)
				checks.set(name, { config: JSON.stringify(spec), ...(reason ? { reason } : {}) })
				if (!reason) {
					if (fromPlugin) retryPlugin(name)
					else retryServer(name, spec)
				}
				return { state: reason ? 'failed' : 'connected' }
			},
		},
		row(row: McpServerRow, spec: McpServerSpec): McpServerRow {
			if (row.state === 'waiting' || row.state === 'needs-setup') return row
			if (!spec || typeof spec !== 'object')
				return row.state === 'failed'
					? { ...row, reason: 'Invalid tool server configuration.' }
					: row
			const checked = checks.get(row.name)
			if (row.state === 'connected' && checked && !checked.signedOut) checks.delete(row.name)
			const hasSignIn = hasCredentials(spec.url)
			const result =
				checked?.config === JSON.stringify(spec) &&
				(checked.signedOut
					? !hasSignIn
					: row.state !== 'connected' && (!checked.authorized || hasSignIn))
					? checked
					: undefined
			const state = result
				? result.signedOut
					? 'idle'
					: result.reason
						? 'failed'
						: 'connected'
				: row.state
			const failure =
				state === 'failed' ? (result?.reason ?? safeTestReason(row.reason ?? '', spec)) : undefined
			const needsAuthorization = !!failure?.startsWith('HTTP 401: sign in to this server')
			const { reason: _reason, ...base } = row
			return {
				...base,
				state,
				...(needsAuthorization
					? { reason: 'This server needs authorization.', needsAuthorization }
					: failure
						? { reason: failure }
						: {}),
				...(hasSignIn ? { hasSignIn } : {}),
			}
		},
	}
}
