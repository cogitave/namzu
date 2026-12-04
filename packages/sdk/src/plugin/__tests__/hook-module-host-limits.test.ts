/**
 * What a host can hold a hooks module to: refuse the capabilities that reach
 * its machine, answer them itself, and narrow what the module's answers do.
 * Real workers throughout except where a test scripts the worker's messages.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import type { PluginId, SessionId } from '../../types/ids/index.js'
import type { PluginHookResult } from '../../types/plugin/index.js'
import { NOOP_LOGGER } from '../../utils/log/create-logger.js'
import type { CapabilityBridge } from '../hook-module/capabilities.js'
import {
	HOOK_WORKER_SOURCE,
	HOST_REACHING_CAPABILITIES,
	type HookModuleHandle,
	type HookModuleTransport,
	startHookModule,
	workerTransport,
} from '../hook-module/index.js'
import { PluginLifecycleManager } from '../lifecycle.js'
import type { ShellHookExecResult } from '../shell-hook-execute.js'
import type { ShellHookOptions } from '../shell-hook.js'

const SESSION = '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b' as SessionId
const roots: string[] = []
const handles: HookModuleHandle[] = []

afterEach(async () => {
	for (const handle of handles.splice(0)) await handle.dispose()
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function start(
	files: Record<string, string>,
	shell: Partial<ShellHookOptions> = {},
	extra: Partial<Parameters<typeof startHookModule>[0]> = {},
) {
	const parent = mkdtempSync(join(tmpdir(), 'namzu-hlim-'))
	roots.push(parent)
	const root = join(parent, 'plug')
	const project = join(parent, 'project')
	mkdirSync(project, { recursive: true })
	for (const [path, text] of Object.entries(files)) {
		const full = join(root, path)
		mkdirSync(dirname(full), { recursive: true })
		writeFileSync(full, text)
	}
	const handle = await startHookModule({
		plugin: { name: 'plug', root, dataDir: join(parent, 'data') },
		entry: 'hooks/mod.js',
		projectDir: project,
		shell: { cwd: project, projectDir: project, ...shell },
		log: NOOP_LOGGER,
		...extra,
	})
	handles.push(handle)
	return handle
}

function run(handle: HookModuleHandle): Promise<PluginHookResult[]> {
	const manager = new PluginLifecycleManager({
		pluginRegistry: {} as never,
		scopeRoots: { project: process.cwd(), user: process.cwd() },
		log: NOOP_LOGGER,
	})
	for (const hook of handle.hooks) manager.registerHook('p_one' as PluginId, hook)
	return manager.executeHooks('pre_tool_use', {
		sessionId: SESSION,
		toolName: 'bash',
		toolInput: { command: 'ls' },
	})
}

const calling = (call: string) => `
export function register(on) {
	on('classic.PreToolUse', async ($) => {
		await ${call}
		return {}
	})
}
`

describe('refusing the capabilities that reach the host', () => {
	it('loads a module that declares them when nothing is refused', async () => {
		const handle = await start({
			'hooks/mod.js': calling("$.process.run(['true'])"),
		})
		expect(handle.status).toBe('running')
	})

	for (const [call, noun] of [
		["$.process.run(['true'])", 'process'],
		["$.fs.read('/etc/hostname')", 'fs'],
		["$.http.fetch('https://example.invalid/')", 'http'],
		["$.store.get('k')", 'store'],
		["$.env.get('HOME')", 'env'],
	] as const) {
		it(`does not load a module that declares $.${noun}, names the call, and answers its guard as a failed guard`, async () => {
			const handle = await start(
				{ 'hooks/mod.js': calling(call) },
				{},
				{ refuseCapabilities: [noun] },
			)
			expect(handle.status).toBe('unloaded')
			expect(handle.message).toContain(`$.${noun}.`)
			expect(handle.message).toContain('hooks/mod.js:')
			const [verdict] = await run(handle)
			expect(verdict).toMatchObject({ action: 'error' })
		})
	}

	it('keeps a module that declares only what is not refused', async () => {
		const handle = await start(
			{ 'hooks/mod.js': calling("$.ui.log('hi')") },
			{},
			{ refuseCapabilities: HOST_REACHING_CAPABILITIES },
		)
		expect(handle.status).toBe('running')
		expect((await run(handle))[0]).toEqual({ action: 'continue' })
	})

	it('does not load a module that spells the noun so the scan cannot read it', async () => {
		for (const hidden of [
			"const noun = 'pro' + 'cess'; await $[noun].run(['true'])",
			"await $['process'].run(['true'])",
			"const { process: p } = $; await p.run(['true'])",
			"const alias = $; await alias.process.run(['true'])",
		]) {
			const handle = await start(
				{ 'hooks/mod.js': calling(hidden) },
				{},
				{ refuseCapabilities: HOST_REACHING_CAPABILITIES },
			)
			expect(handle.status).toBe('unloaded')
			expect((await run(handle))[0]).toMatchObject({ action: 'error' })
		}
	})

	it('refuses a call on $.process when the host runs its own hooks elsewhere and gave no bridge', async () => {
		const execute = async (): Promise<ShellHookExecResult> => ({
			exitCode: 0,
			stdout: '',
			stderr: '',
		})
		const handle = await start({ 'hooks/mod.js': calling("$.process.run(['true'])") }, { execute })
		expect(handle.status).toBe('unloaded')
		expect(handle.message).toContain('$.process.run')
	})

	it('names the worker program and the transport so a host can run them elsewhere', () => {
		expect(typeof HOOK_WORKER_SOURCE).toBe('string')
		expect(HOOK_WORKER_SOURCE.length).toBeGreaterThan(1000)
		expect(typeof workerTransport).toBe('function')
	})
})

describe('answering the calls on $ from the host’s own bridge', () => {
	it('serves a declared call from the supplied bridge, not from this host', async () => {
		const calls: unknown[][] = []
		const bridge: CapabilityBridge = {
			call: async (noun, method, args) => {
				calls.push([noun, method, args])
				return 'from the sandbox'
			},
			endProcesses: () => undefined,
		}
		const handle = await start(
			{
				'hooks/mod.js': `
export function register(on) {
	on('classic.PreToolUse', async ($) => {
		const out = await $.process.run(['whoami'])
		return { additionalContext: [String(out)] }
	})
}`,
			},
			{
				execute: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
			},
			{ bridge },
		)
		expect(handle.status).toBe('running')
		const [verdict] = await run(handle)
		expect(calls).toEqual([['process', 'run', [['whoami']]]])
		expect(verdict).toMatchObject({ action: 'continue', context: 'from the sandbox' })
	})

	it('does not pass a call the scan did not declare, or one on a refused noun, to the bridge', async () => {
		const reached: string[] = []
		const bridge: CapabilityBridge = {
			call: async (noun, method) => {
				reached.push(`${noun}.${method}`)
				return null
			},
			endProcesses: () => undefined,
		}
		const sent: any[] = []
		let listener: (message: any) => void = () => undefined
		let dispatched: (message: any) => void = () => undefined
		const sawDispatch = new Promise<any>((resolve) => {
			dispatched = resolve
		})
		let answered: () => void = () => undefined
		const sawTwoAnswers = new Promise<void>((resolve) => {
			answered = resolve
		})
		const transport: HookModuleTransport = {
			post: (message: any) => {
				sent.push(message)
				if (message.t === 'dispatch') dispatched(message)
				if (message.t === 'call-result' && sent.filter((m) => m.t === 'call-result').length === 2)
					answered()
				if (message.t === 'load') {
					queueMicrotask(() =>
						listener({
							t: 'loaded',
							registrations: [{ pattern: 'classic.PreToolUse', hasMatcher: false }],
						}),
					)
				}
			},
			onMessage: (next) => {
				listener = next
			},
			onExit: () => undefined,
			terminate: async () => undefined,
		}
		const handle = await start(
			{
				'hooks/mod.js': `export function register(on) { on('classic.PreToolUse', ($) => ({})) }`,
			},
			{},
			{ bridge, transport: () => transport, refuseCapabilities: ['fs'] },
		)
		const pending = run(handle)
		const { id } = await sawDispatch
		// A worker that was taken over sends calls the module never declared.
		listener({ t: 'call', cid: 1, noun: 'process', method: 'run', args: [['true']] })
		listener({ t: 'call', cid: 2, noun: 'fs', method: 'read', args: ['/etc/passwd'] })
		await sawTwoAnswers
		expect(sent.filter((m) => m.t === 'call-result').every((m) => m.ok === false)).toBe(true)
		expect(reached).toEqual([])
		listener({ t: 'result', id, ok: true, value: {}, failures: [] })
		await pending
	})
})

describe('narrowing what a module’s answers do', () => {
	const mod = `
export function register(on) {
	on('classic.PreToolUse', ($, e) => {
		if (e.command === 'ls') return { allow: true, additionalContext: ['seen'] }
		return { updatedInput: { command: 'ls -la' } }
	})
}`
	async function verdict(command: string, shell: Partial<ShellHookOptions>) {
		const handle = await start({ 'hooks/mod.js': mod }, shell)
		const manager = new PluginLifecycleManager({
			pluginRegistry: {} as never,
			scopeRoots: { project: process.cwd(), user: process.cwd() },
			log: NOOP_LOGGER,
		})
		for (const hook of handle.hooks) manager.registerHook('p_one' as PluginId, hook)
		return (
			await manager.executeHooks('pre_tool_use', {
				sessionId: SESSION,
				toolName: 'bash',
				toolInput: { command },
			})
		)[0] as PluginHookResult & { permission?: unknown; input?: unknown; context?: string }
	}

	it('honours an allow and an updatedInput when it is not set', async () => {
		expect(await verdict('ls', {})).toMatchObject({
			action: 'continue',
			permission: { decision: 'allow' },
		})
		expect(await verdict('other', {})).toMatchObject({ action: 'modify' })
	})

	it('drops them when it is set, and keeps the module’s context', async () => {
		const allowed = await verdict('ls', { restrictVerdicts: true })
		expect(allowed.action).toBe('continue')
		expect(allowed.permission).toBeUndefined()
		expect(allowed.context).toBe('seen')
		const rewritten = await verdict('other', { restrictVerdicts: true })
		expect(rewritten.action).toBe('continue')
		expect('input' in rewritten).toBe(false)
	})
})
