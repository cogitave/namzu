import { describe, expect, it, vi } from 'vitest'

import type { PluginHookContext } from '../../types/plugin/index.js'
import { asSessionId } from '../../utils/id.js'
import {
	SHELL_HOOKS_PLUGIN_ID,
	type ShellHookHandler,
	type ShellHookMcpToolCaller,
	createShellHook,
} from '../shell-hook.js'

const CWD = '/tmp/project'
const SESSION = '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a00'
const TURN = '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a01'

function context(): PluginHookContext {
	return {
		sessionId: asSessionId(SESSION),
		pluginId: SHELL_HOOKS_PLUGIN_ID,
		event: 'pre_tool_use',
		turnId: TURN as never,
		toolName: 'bash',
		toolInput: { command: 'rm -rf /' },
	} as PluginHookContext
}

/** One `mcp_tool` hook on `pre_tool_use`, with the caller a test gives it. */
async function run(
	entry: Parameters<typeof createShellHook>[1],
	mcpToolCall?: ShellHookMcpToolCaller,
): Promise<{ action: string; reason?: string }> {
	const hook = createShellHook('pre_tool_use', entry, {
		cwd: CWD,
		...(mcpToolCall ? { mcpToolCall } : {}),
	})
	return (await hook.handler(context())) as { action: string; reason?: string }
}

const guard: ShellHookHandler = {
	type: 'mcp_tool',
	server: 'policy',
	tool: 'check_command',
	arguments: { strict: true },
	onFailure: 'block',
}

describe('an mcp_tool hook', () => {
	it('calls the server and tool the entry names, with its argument object', async () => {
		const call = vi.fn<ShellHookMcpToolCaller>(async () => ({ ok: true, output: '' }))
		await run(guard, call)
		expect(call).toHaveBeenCalledTimes(1)
		expect(call.mock.calls[0]?.[0]).toMatchObject({
			server: 'policy',
			tool: 'check_command',
			arguments: { strict: true },
			sessionId: SESSION,
			turnId: TURN,
		})
	})

	it('calls with no arguments when the entry names none', async () => {
		const call = vi.fn<ShellHookMcpToolCaller>(async () => ({ ok: true, output: '' }))
		await run({ type: 'mcp_tool', server: 'policy', tool: 'check_command' }, call)
		expect(call.mock.calls[0]?.[0].arguments).toEqual({})
	})

	it('reads a JSON answer the tool returned as the hook answer', async () => {
		const result = await run(
			{ type: 'mcp_tool', server: 'policy', tool: 'check_command' },
			async () => ({
				ok: true,
				output: JSON.stringify({ decision: 'block', reason: 'that command is not allowed' }),
			}),
		)
		expect(result).toMatchObject({ action: 'skip', reason: 'that command is not allowed' })
	})

	it('lets the action go ahead when the tool answers nothing to refuse it', async () => {
		const result = await run(
			{ type: 'mcp_tool', server: 'policy', tool: 'check_command' },
			async () => ({ ok: true, output: '' }),
		)
		expect(result.action).toBe('continue')
	})

	it('blocks the action when the call fails and onFailure is block', async () => {
		const result = await run(guard, async () => ({
			ok: false,
			output: '',
			error: 'the policy server refused the question',
		}))
		expect(result.action).toBe('skip')
		expect(result.reason).toContain('hook failed')
	})

	it('lets the action go ahead when the call fails and no failure was asked to block', async () => {
		const result = await run(
			{ type: 'mcp_tool', server: 'policy', tool: 'check_command' },
			async () => ({ ok: false, output: '', error: 'down' }),
		)
		expect(result.action).toBe('continue')
	})

	it('counts a tool no connected server offers as a failure', async () => {
		const result = await run(guard, async () => undefined)
		expect(result.action).toBe('skip')
	})

	it('counts a caller that throws as a failure', async () => {
		const result = await run(guard, async () => {
			throw new Error('connection closed')
		})
		expect(result.action).toBe('skip')
	})

	it('is a failure when the host has no caller at all, so a guard never goes quiet', async () => {
		expect((await run(guard)).action).toBe('skip')
		expect((await run({ type: 'mcp_tool', server: 'policy', tool: 'check_command' })).action).toBe(
			'continue',
		)
	})

	it('refuses to make a worktree, naming the kinds that can', async () => {
		const hook = createShellHook(
			'worktree_create',
			{ type: 'mcp_tool', server: 'policy', tool: 'make_worktree' },
			{ cwd: CWD, mcpToolCall: async () => ({ ok: true, output: '' }) },
		)
		const result = (await hook.handler(context())) as { action: string; message?: string }
		expect(result.action).toBe('error')
		expect(result.message).toContain('command or an http hook')
	})
})
