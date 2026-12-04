/**
 * A host's limits on hook entries reach the operator hooks of the CLI plugin
 * runtime: an entry over them is named and left off, the others attach.
 */
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { createCliPluginRuntime } from './runtime.js'

let root: string
let cwd: string

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'namzu-hlimit-cli-'))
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

describe('handlerTypes and matcherForms on the plugin runtime', () => {
	it('leaves off an http entry and a regular-expression matcher, and names them', async () => {
		const runtime = await createCliPluginRuntime(
			undefined,
			cwd,
			{
				pre_tool_use: [
					{ command: 'ok.sh', matcher: 'Edit|Write' },
					{ type: 'http', url: 'https://example.invalid/h' },
					{ command: 'bad.sh', matcher: '(a+)+$' },
				],
			} as never,
			{
				execute: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
				handlerTypes: ['command'],
				matcherForms: 'names',
			},
		)
		expect(runtime?.manager.listHooks('pre_tool_use' as never)).toHaveLength(1)
		const text = (runtime?.takePluginHookWarnings() ?? []).join('\n')
		expect(text).toMatch(/http hook is refused/)
		expect(text).toMatch(/matcher "\(a\+\)\+\$" is refused/)
	})
})
