/**
 * Through the real session: the first request after a compaction still carries
 * the curated memory and the project instruction files, because the host
 * adds them to every request rather than keeping them in the history that
 * the pass folds into a summary.
 */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	MockLLMProvider,
	ProviderRegistry,
	createSystemMessage,
	createUserMessage,
} from '@namzu/sdk'
import { afterEach, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import type { DetectedProvider, Preferences } from '../../integrations/providers/index.js'

const roots: string[] = []
afterEach(() => {
	vi.restoreAllMocks()
	for (const root of roots.splice(0)) removeTempDir(root)
})

const prefs = {
	version: 3,
	providers: [{ id: 'anthropic' }],
	subagents: { active: [] },
} as Preferences

const detected = [
	{
		entry: {
			id: 'anthropic',
			label: 'Anthropic',
			defaultModel: 'claude-sonnet-4-5',
			requiresApiKey: true,
			envVars: ['ANTHROPIC_API_KEY'],
		},
		source: 'env',
		apiKey: 'sk-ant-not-a-real-key',
		alternatives: [],
	},
] as unknown as DetectedProvider[]

it('puts the memory and the instruction files in the first request after a compaction', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-compaction-memory-'))
	roots.push(cwd)
	mkdirSync(join(cwd, '.namzu'), { recursive: true })
	writeFileSync(join(cwd, '.namzu', 'MEMORY.md'), '- Releases go out on Thursdays.\n')
	writeFileSync(join(cwd, 'AGENTS.md'), 'Always run the linter before committing.\n')

	const provider = new MockLLMProvider({ turns: [{ text: 'ok' }] })
	vi.spyOn(ProviderRegistry, 'create').mockReturnValue({ provider } as never)
	const { createAgentSession } = await import('../agent.js')
	const session = await createAgentSession(prefs, detected, {
		cwd,
		compaction: { modelSummary: false, contextWindowTokens: 8_000 },
	})
	try {
		const history = [
			createSystemMessage('system prompt'),
			...Array.from({ length: 30 }, (_, i) => createUserMessage(`turn ${i} `.repeat(200))),
			createUserMessage('what is left?'),
		]
		const events: unknown[] = []
		for await (const event of session.send(history)) events.push(event)
		expect(provider.requests, JSON.stringify(events)).not.toHaveLength(0)
		const first = JSON.stringify(provider.requests[0])
		expect(first).toContain('COMPACTED CONTEXT')
		expect(first).toContain('Releases go out on Thursdays.')
		expect(first).toContain('Always run the linter before committing.')
	} finally {
		await session.close()
	}
})
