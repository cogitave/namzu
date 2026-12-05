import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { projectLoadingServer } from '../__fixtures__/project-loading.js'
import { StdioCodeNavigationProvider } from '../stdio.js'

vi.mock('node:child_process', () => ({ spawn: vi.fn() }))

const rootDir = fileURLToPath(new URL('../__fixtures__/workspace', import.meta.url))
const caller = join(rootDir, 'b.ts')
const declaration = {
	kind: 'locations',
	locations: [{ path: join(rootDir, 'a.ts'), line: 0, character: 16 }],
}
const signature = { kind: 'hover', contents: 'function computeTotal()' }

let provider: StdioCodeNavigationProvider
beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
afterEach(async () => {
	await provider.dispose()
	vi.useRealTimers()
})

function setup(mode: Parameters<typeof projectLoadingServer>[1] = 'reports') {
	const server = projectLoadingServer(rootDir, mode)
	vi.mocked(spawn).mockReturnValue(server.child as unknown as ReturnType<typeof spawn>)
	provider = new StdioCodeNavigationProvider({ command: process.execPath, rootDir })
	return server
}

it.each(['definition', 'hover', 'concurrent'] as const)(
	'resolves the declaration when the first request is %s',
	async (first) => {
		const server = setup()
		const results = Promise.all([
			...(first !== 'hover' ? [provider.definition(caller, 3, 20)] : []),
			...(first !== 'definition' ? [provider.hover(caller, 3, 20)] : []),
		])
		await server.didOpen
		await vi.advanceTimersByTimeAsync(1_500)
		server.finish()
		expect(await results).toEqual([
			...(first !== 'hover' ? [declaration] : []),
			...(first !== 'definition' ? [signature] : []),
		])
		expect(server.messages.filter(({ method }) => method === 'textDocument/didOpen')).toHaveLength(
			1,
		)
	},
)

it.each([
	['silent', 1_000],
	['stalled', 5_000],
] as const)('continues at the deadline when progress is %s', async (mode, deadline) => {
	const server = setup(mode)
	const result = provider.definition(caller, 3, 20)
	await server.didOpen
	await vi.advanceTimersByTimeAsync(deadline - 1)
	expect(server.messages.some(({ method }) => method === 'textDocument/definition')).toBe(false)
	await vi.advanceTimersByTimeAsync(1)
	expect(await result).toMatchObject({ kind: 'locations' })
	server.finish()
	expect(await provider.definition(caller, 3, 20)).toEqual(declaration)
})

it('interrupts one caller without releasing other callers waiting for progress', async () => {
	const server = setup()
	const controller = new AbortController()
	const cancelled = provider.definition(caller, 3, 20, { signal: controller.signal })
	const hover = provider.hover(caller, 3, 20)
	await server.didOpen
	await vi.advanceTimersByTimeAsync(25)
	controller.abort()
	expect(await cancelled).toMatchObject({ kind: 'interrupted' })
	expect(server.messages.some(({ method }) => method === 'textDocument/hover')).toBe(false)
	server.finish()
	expect(await hover).toEqual(signature)
	expect(server.messages.some(({ method }) => method === 'textDocument/definition')).toBe(false)
})
