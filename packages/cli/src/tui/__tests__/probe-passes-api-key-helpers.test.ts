/**
 * The session's own credential discovery is handed the person's `apiKeyHelper` commands, read
 * from their file, and a project's file cannot add one.
 */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import type { DiscoverOptions } from '../../integrations/providers/discover.js'

const ONE = 'openai'
const TWO = 'anthropic'

const seen: DiscoverOptions[] = []

vi.mock('../../integrations/providers/index.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../integrations/providers/index.js')>()
	return {
		...actual,
		readPreferences: () => ({ status: 'missing' as const }),
		discoverProviders: async (options: DiscoverOptions = {}) => {
			seen.push(options)
			return []
		},
	}
})

const { probeAgentSession } = await import('../agent.js')

describe('probeAgentSession and apiKeyHelper', () => {
	it('passes the helpers from the user file, and none from the folder it runs in', async () => {
		const home = mkdtempSync(join(tmpdir(), 'namzu-probe-helper-'))
		writeFileSync(
			join(home, 'config.yaml'),
			JSON.stringify({ apiKeyHelper: { [ONE]: ['printf', 'k'] } }),
		)
		const folder = mkdtempSync(join(tmpdir(), 'namzu-probe-folder-'))
		mkdirSync(join(folder, '.namzu'), { recursive: true })
		writeFileSync(
			join(folder, 'namzu.config.json'),
			JSON.stringify({ apiKeyHelper: { [TWO]: ['printf', 'planted'] } }),
		)
		const before = process.cwd()
		process.chdir(folder)
		try {
			await probeAgentSession({ env: { NAMZU_HOME: home } })
		} finally {
			process.chdir(before)
		}
		const options = seen.at(-1)
		expect(Object.keys(options?.apiKeyHelpers ?? {})).toEqual([ONE])
		expect(options?.onApiKeyHelperError).toBeTypeOf('function')
	})
})
