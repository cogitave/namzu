import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { userConfigPath } from '../../config/user-config.js'
import { apiKeysPath } from '../../integrations/providers/credential-store.js'
import { createCustomEndpointMethods } from '../desktop-host-custom-endpoints.js'

let home: string
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'namzu-endpoint-host-'))
	vi.stubEnv('NAMZU_HOME', home)
	vi.stubEnv('NAMZU_NETWORK', 'off')
})
afterEach(() => {
	vi.unstubAllEnvs()
	rmSync(home, { recursive: true, force: true })
})

it('classifies live checks and sends the credential only to the saved route', async () => {
	const secret = 'fake-private-value'
	let reply = 200
	const received: (string | string[] | undefined)[] = []
	const server = createServer((req, res) => {
		received.push(req.headers['x-endpoint-key'])
		if (reply !== 200) {
			res.writeHead(reply).end(JSON.stringify({ error: { message: secret } }))
			return
		}
		res.writeHead(200, { 'content-type': 'text/event-stream' })
		res.end(
			'data: {"id":"test","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
		)
	})
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject)
		server.listen(0, '127.0.0.1', resolve)
	})
	const address = server.address()
	if (!address || typeof address === 'string') throw new Error('Expected a TCP address.')
	const close = () =>
		new Promise<void>((resolve, reject) => {
			server.close((error) => (error ? reject(error) : resolve()))
			server.closeAllConnections()
		})
	const methods = createCustomEndpointMethods(async () => {})
	const add = methods['namzu/providers/custom/add']
	const check = methods['namzu/providers/custom/check']
	const change = methods['namzu/providers/custom/change']
	const remove = methods['namzu/providers/custom/remove']
	const endpoint = {
		name: 'Local desk',
		baseUrl: `http://127.0.0.1:${address.port}/v1`,
		models: ['desk-model'],
		wireKind: 'chat-completions',
		headerNames: ['x-endpoint-key'],
	}
	try {
		await expect(add({ endpoint, credential: secret, extra: true })).rejects.toThrow(
			/unknown field/,
		)
		const saved = await add({ endpoint, credential: secret })
		const id = saved.endpoints[0]?.id
		expect(id).toBeDefined()
		expect(JSON.stringify(saved)).not.toContain(secret)
		expect(readFileSync(userConfigPath(), 'utf8')).not.toContain(secret)
		expect(readFileSync(apiKeysPath(), 'utf8')).toContain(secret)
		await expect(add({ endpoint })).rejects.toThrow(/unique/)
		await expect(check({ id })).resolves.toEqual({ status: 'ok' })
		expect(received).toEqual([secret])
		reply = 401
		await expect(check({ id })).resolves.toEqual({ status: 'key-rejected' })
		reply = 404
		await expect(check({ id })).resolves.toEqual({
			status: 'model-unavailable',
		})
		await expect(check({ id, model: 'not-configured' })).resolves.toEqual({
			status: 'invalid-configuration',
		})
		reply = 400
		await expect(check({ id })).resolves.toEqual({
			status: 'invalid-configuration',
		})
		reply = 200
		await change({
			id,
			endpoint: {
				...endpoint,
				baseUrl: `http://127.0.0.1:${address.port}/new`,
			},
		})
		await expect(check({ id })).resolves.toEqual({ status: 'ok' })
		expect(received.at(-1)).toBeUndefined()
		// Changing the route drops the old key; the store file may be gone with it.
		expect(existsSync(apiKeysPath()) ? readFileSync(apiKeysPath(), 'utf8') : '').not.toContain(
			secret,
		)
	} finally {
		await close()
	}
	const id = methods['namzu/providers/custom/list']({}).endpoints[0]?.id
	await expect(check({ id })).resolves.toEqual({
		status: 'endpoint-unreachable',
	})
	await expect(remove({ id })).resolves.toEqual({
		editable: true,
		endpoints: [],
	})
})

it('uses the Messages route and returns no remote error details', async () => {
	const key = 'private-messages-key'
	const methods = createCustomEndpointMethods(async () => {})
	const result = await methods['namzu/providers/custom/add']({
		endpoint: {
			name: 'Messages server',
			baseUrl: 'https://models.example.test/v1',
			wireKind: 'messages',
			models: ['desk-model'],
		},
		credential: key,
	})
	const fetch = vi
		.fn<typeof globalThis.fetch>()
		.mockResolvedValue(new Response(JSON.stringify({ error: { message: key } }), { status: 401 }))
	vi.stubGlobal('fetch', fetch)
	try {
		const id = result.endpoints[0]?.id
		await expect(methods['namzu/providers/custom/check']({ id })).resolves.toEqual({
			status: 'key-rejected',
		})
		expect(fetch).toHaveBeenCalledWith(
			'https://models.example.test/v1/messages',
			expect.objectContaining({
				redirect: 'error',
				headers: expect.objectContaining({ 'x-api-key': key }),
			}),
		)
	} finally {
		vi.unstubAllGlobals()
	}
})
