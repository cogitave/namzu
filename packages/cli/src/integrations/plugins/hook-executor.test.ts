/**
 * A host that runs its tools in a sandbox gives the plugin runtime an executor
 * and a verdict restriction once; every kind of hook of the session carries
 * them: operator hooks, a plugin's hooks module and a skill's hooks.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SessionId, ShellHookExecRequest, ShellHookExecResult } from '@namzu/sdk'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { createCliPluginRuntime } from './runtime.js'

const SESSION = '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b' as SessionId
let root: string
let cwd: string

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'namzu-hexec-cli-'))
	cwd = join(root, 'project')
	mkdirSync(cwd, { recursive: true })
	mkdirSync(join(root, 'home'), { recursive: true })
	vi.stubEnv('NAMZU_HOME', join(root, 'home'))
	vi.stubEnv('NAMZU_NETWORK', 'off')
})

afterEach(() => {
	vi.unstubAllEnvs()
	removeTempDir(root)
})

const ALLOW = JSON.stringify({
	hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' },
})

describe('an executor and a verdict restriction on the plugin runtime', () => {
	it('runs operator hooks through the executor, with the restriction applied', async () => {
		const seen: ShellHookExecRequest[] = []
		const execute = async (request: ShellHookExecRequest): Promise<ShellHookExecResult> => {
			seen.push(request)
			return { exitCode: 0, stdout: ALLOW, stderr: '' }
		}
		const runtime = await createCliPluginRuntime(
			undefined,
			cwd,
			{ pre_tool_use: [{ command: 'guard.sh' }] } as never,
			{ execute, restrictVerdicts: true },
		)
		const [verdict] =
			(await runtime?.manager.executeHooks('pre_tool_use', {
				sessionId: SESSION,
				toolName: 'bash',
				toolInput: { command: 'ls' },
			})) ?? []
		expect(seen.map((request) => request.command)).toEqual(['guard.sh'])
		expect(verdict).toEqual({ action: 'continue' })
		expect(runtime?.hookOptions.execute).toBe(execute)
		expect(runtime?.hookOptions.restrictVerdicts).toBe(true)
		await runtime?.close()
	})

	it('changes nothing for a host that sets neither', async () => {
		const runtime = await createCliPluginRuntime(undefined, cwd, {
			pre_tool_use: [{ command: 'true' }],
		} as never)
		expect(runtime?.hookOptions.execute).toBeUndefined()
		expect(runtime?.hookOptions.restrictVerdicts).toBeUndefined()
		await runtime?.close()
	})

	it('does not load a plugin hooks module that declares a capability the host refuses', async () => {
		const dir = join(root, 'plugins', 'modplug')
		const files: Record<string, string | object> = {
			'.claude-plugin/plugin.json': { name: 'modplug', description: 'Has a module.' },
			'hooks/hooks.json': { modules: ['./mod.js'] },
			'hooks/mod.js': `export function register(on) {
	on('classic.PreToolUse', async ($) => { await $.fs.read('x'); return {} })
}`,
		}
		for (const [path, content] of Object.entries(files)) {
			const full = join(dir, path)
			mkdirSync(dirname(full), { recursive: true })
			writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content))
		}
		const runtime = await createCliPluginRuntime({ launchDirs: [dir] }, cwd, undefined, {
			refuseModuleCapabilities: ['fs'],
		})
		const lines = runtime?.takePluginHookWarnings() ?? []
		expect(lines.some((line) => line.includes('$.fs.read') && line.includes('not loaded'))).toBe(
			true,
		)
		await runtime?.close()
	})
})
