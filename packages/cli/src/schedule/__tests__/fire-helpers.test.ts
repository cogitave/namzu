/**
 * What a scheduled run offers its model for delegation, and which providers its helpers may use.
 *
 * A job names its own provider and, with `--child-provider`, others for the run's helpers. Their
 * credentials come from the job's own home exactly as the main provider's do; nothing else in the
 * home reaches a helper. A helper that asks for a provider the job does not name, or names without
 * a credential, is refused in one sentence and never moved onto another model.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { answerModelsListing } from '../../__fixtures__/models-endpoint.js'
import { PROVIDER_REGISTRY } from '../../integrations/providers/index.js'
import { __resetCliLoggerForTests } from '../../logging.js'
import type { createAgentSession } from '../../tui/agent.js'
import { runFire } from '../fire/fire.js'
import { readRunResult } from '../fire/result.js'
import { claimOccurrence } from '../store/claims.js'
import {
	DEEPSEEK,
	type Sandbox,
	completion,
	confirmedJob,
	recordingContext,
	sandbox,
} from './fixtures.js'

const CODEX = {
	entry: PROVIDER_REGISTRY.codex,
	source: { kind: 'env', envName: 'CODEX_API_KEY' },
	apiKey: 'codex-key-only-for-the-job',
	alternatives: [],
} as unknown as typeof DEEPSEEK
const OPENROUTER = {
	entry: PROVIDER_REGISTRY.openrouter,
	source: { kind: 'env', envName: 'OPENROUTER_API_KEY' },
	apiKey: 'openrouter-key-not-named',
	alternatives: [],
} as unknown as typeof DEEPSEEK

let sb: Sandbox
beforeEach(() => {
	sb = sandbox()
})
afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
	__resetCliLoggerForTests()
	sb.cleanup()
})

interface Wire {
	readonly toolNames: string[][]
	readonly agentDescriptions: string[]
	readonly toolResults: string[]
}

type Reply = Parameters<typeof completion>[0]

/**
 * A fake wire: every chat request is recorded and answered by `reply`, which sees the request's
 * messages as text and says what the model does next (a tool call, or nothing for a plain answer).
 */
function wire(
	reply: (text: string, last: { role?: string } | undefined) => Reply = () => undefined,
): Wire {
	const recorded: Wire = { toolNames: [], agentDescriptions: [], toolResults: [] }
	vi.stubGlobal(
		'fetch',
		answerModelsListing(
			vi.fn<typeof fetch>(async (_input, init) => {
				const body = JSON.parse(String(init?.body ?? '{}')) as {
					tools?: { function?: { name?: string; description?: string } }[]
					messages?: { role?: string; content?: unknown }[]
				}
				recorded.toolNames.push((body.tools ?? []).map((t) => t.function?.name ?? ''))
				for (const t of body.tools ?? [])
					if (t.function?.name === 'Agent')
						recorded.agentDescriptions.push(t.function.description ?? '')
				const messages = body.messages ?? []
				for (const m of messages)
					if (m.role === 'tool') recorded.toolResults.push(String(m.content))
				return completion(reply(JSON.stringify(messages), messages.at(-1)))
			}),
		),
	)
	return recorded
}

interface Seen {
	detectedIds: string[]
	options: Record<string, unknown>
}

async function fire(
	over: Parameters<typeof confirmedJob>[1],
	detected: (typeof DEEPSEEK)[] = [DEEPSEEK],
	extraEnv: Record<string, string> = {},
): Promise<Seen & { status: string | undefined }> {
	const seen: Seen = { detectedIds: [], options: {} }
	const job = confirmedJob(sb, over)
	const runId = crypto.randomUUID()
	const key = String(Date.parse('2026-09-23T03:00:00Z'))
	claimOccurrence(sb.paths, {
		jobId: job.id,
		key,
		runId,
		daemonEpoch: 'test',
		at: new Date().toISOString(),
	})
	const { createAgentSession: real } = await import('../../tui/agent.js')
	await runFire(
		recordingContext({}),
		sb.paths,
		{
			jobId: job.id,
			runId,
			key,
			revision: job.revision,
			trigger: 'scheduled',
			scheduledFor: '2026-09-23T03:00:00.000Z',
		},
		{
			agent: {
				probeAgentSession: async () => ({
					preferences: null,
					needsRepickReason: null,
					detected,
					credentialGap: null,
				}),
				createAgentSession: ((prefs, list, options) => {
					seen.detectedIds = list.map((d) => d.entry.id)
					seen.options = options as Record<string, unknown>
					return real(prefs, list, options)
				}) as typeof createAgentSession,
			},
			keepLogging: true,
			env: { HOME: sb.osHome, ...extraEnv },
		},
	)
	return { ...seen, status: readRunResult(sb.paths, job.id, runId)?.status }
}

const DELEGATION = ['Agent', 'wait_for_task', 'stop_task']

describe('what a scheduled run offers for delegation', () => {
	it('offers no delegation under unmatched deny when no rule names it', async () => {
		const w = wire()
		await fire({ permissions: { rules: { read: 'allow' }, unmatched: 'deny' } })
		expect(w.toolNames[0]).toBeDefined()
		for (const name of DELEGATION) expect(w.toolNames[0]).not.toContain(name)
	})

	it('offers Agent, wait_for_task and stop_task when the job allows them by name', async () => {
		const w = wire()
		await fire({
			permissions: {
				rules: { read: 'allow', Agent: 'allow', wait_for_task: 'allow', stop_task: 'allow' },
				unmatched: 'deny',
			},
		})
		for (const name of DELEGATION) expect(w.toolNames[0]).toContain(name)
	})

	it('offers no teammates unless the person turned them on', async () => {
		const w = wire()
		await fire({
			permissions: { rules: { Agent: 'allow' }, unmatched: 'deny' },
		})
		expect(w.agentDescriptions[0]).toBeDefined()
		expect(w.agentDescriptions[0]).not.toContain('Teammates are on')
	})

	it('offers teammates when they are on and the job allows the team tools by name', async () => {
		const w = wire()
		await fire({ permissions: TEAM_RULES }, [DEEPSEEK], { NAMZU_TEAMS: '1' })
		expect(w.agentDescriptions[0]).toContain('Teammates are on')
		expect(w.agentDescriptions[0]).toContain('Nobody is at this run')
	})

	it('offers none when the job leaves a team tool out, even with teams on', async () => {
		const w = wire()
		await fire(
			{ permissions: { rules: { Agent: 'allow', wait_for_task: 'allow' }, unmatched: 'deny' } },
			[DEEPSEEK],
			{ NAMZU_TEAMS: '1' },
		)
		expect(w.agentDescriptions[0]).toBeDefined()
		expect(w.agentDescriptions[0]).not.toContain('Teammates are on')
	})

	it('keeps NAMZU_TEAMS=0 as a hard stop', async () => {
		const w = wire()
		await fire({ permissions: TEAM_RULES }, [DEEPSEEK], { NAMZU_TEAMS: '0' })
		expect(w.agentDescriptions[0]).not.toContain('Teammates are on')
	})
})

const TEAM_RULES = {
	rules: {
		read: 'allow',
		Agent: 'allow',
		send_message: 'allow',
		wait_for_task: 'allow',
		stop_task: 'allow',
	},
	unmatched: 'deny',
} as const

/** The parent asks for one helper; the helper's own first request carries CHILD-TASK. */
function delegating(
	input: Record<string, unknown>,
): (text: string, last?: { role?: string }) => Reply {
	return (text, last) => {
		if (last?.role === 'tool') return undefined
		if (text.includes('CHILD-TASK')) return undefined
		return {
			name: 'Agent',
			input: { description: 'do one thing', prompt: 'CHILD-TASK: do one thing', ...input },
		}
	}
}

const ALLOW_AGENT = {
	rules: { read: 'allow', Agent: 'allow', wait_for_task: 'allow', stop_task: 'allow' },
	unmatched: 'deny',
} as const

describe('the providers a run’s helpers may use', () => {
	it('hands the session the job’s provider and the named ones, and nothing else in the home', async () => {
		wire()
		const seen = await fire({ permissions: ALLOW_AGENT, childProviders: ['codex'] }, [
			DEEPSEEK,
			CODEX,
			OPENROUTER,
		])
		expect(seen.detectedIds).toEqual(['deepseek', 'codex'])
		expect(JSON.stringify(seen.options)).not.toContain(OPENROUTER.apiKey)
	})

	it('hands the session only the job’s own provider when none are named', async () => {
		wire()
		const seen = await fire({ permissions: ALLOW_AGENT }, [DEEPSEEK, CODEX, OPENROUTER])
		expect(seen.detectedIds).toEqual(['deepseek'])
	})

	it('does not stop the run for a named provider with no credential, and says so', async () => {
		wire()
		const seen = await fire({ permissions: ALLOW_AGENT, childProviders: ['codex'] }, [DEEPSEEK])
		expect(seen.detectedIds).toEqual(['deepseek'])
		expect(seen.status).toBe('completed')
		expect(seen.options.helperProviders).toMatchObject({ named: ['codex'], unsigned: ['codex'] })
	})

	it('refuses a helper that asks for a provider the job does not name, and names the fix', async () => {
		const w = wire(
			delegating({ provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1017' }),
		)
		await fire({ permissions: ALLOW_AGENT, childProviders: ['codex'] }, [
			DEEPSEEK,
			CODEX,
			OPENROUTER,
		])
		const refusal = w.toolResults.join('\n')
		expect(refusal).toContain('asked for the provider openrouter, which the job does not name')
		expect(refusal).toContain('--child-provider openrouter')
		expect(refusal).not.toContain(OPENROUTER.apiKey)
	})

	it('refuses a helper that asks for a named provider with no credential, and names the fix', async () => {
		const w = wire(delegating({ provider: 'codex', model: 'gpt-6.2-sol' }))
		await fire({ permissions: ALLOW_AGENT, childProviders: ['codex'] }, [DEEPSEEK])
		const refusal = w.toolResults.join('\n')
		expect(refusal).toContain('no credential for codex was found in the job')
		expect(refusal).toContain('namzu auth login codex')
		expect(refusal).not.toContain('does not name')
	})

	it('lets a helper reach a named provider that is signed in, past the refusal', async () => {
		const w = wire(delegating({ provider: 'codex', model: 'gpt-6.2-sol' }))
		await fire({ permissions: ALLOW_AGENT, childProviders: ['codex'] }, [DEEPSEEK, CODEX])
		const result = w.toolResults.join('\n')
		expect(result.length).toBeGreaterThan(0)
		expect(result).not.toContain('does not name')
		expect(result).not.toContain('no credential for codex')
	})
})

describe('the model and provider of a teammate in a scheduled run', () => {
	const team = (input: Record<string, unknown>) =>
		delegating({ name: 'dev', workspace: undefined, ...input })

	it('refuses a teammate on a provider the job does not name, and names the fix', async () => {
		const w = wire(team({ provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1017' }))
		await fire(
			{ permissions: TEAM_RULES, childProviders: ['codex'] },
			[DEEPSEEK, CODEX, OPENROUTER],
			{
				NAMZU_TEAMS: '1',
			},
		)
		const refusal = w.toolResults.join('\n')
		expect(refusal).toContain('asked for the provider openrouter, which the job does not name')
		expect(refusal).toContain('--child-provider openrouter')
		expect(refusal).not.toContain(OPENROUTER.apiKey)
	})

	it('lets a teammate past the provider check for a named provider that is signed in', async () => {
		const w = wire(team({ provider: 'codex', model: 'gpt-6.2-sol' }))
		await fire({ permissions: TEAM_RULES, childProviders: ['codex'] }, [DEEPSEEK, CODEX], {
			NAMZU_TEAMS: '1',
		})
		const result = w.toolResults.join('\n')
		// Past the provider check: what is left to refuse is a model the fake catalogue does not list.
		expect(result.length).toBeGreaterThan(0)
		expect(result).not.toContain('does not name')
		expect(result).not.toContain('no credential for codex')
	})
})

describe('a helper under the scheduled-run floor', () => {
	it('is refused a scheduler command even when the job allows bash and Agent', async () => {
		let asked = false
		const w = wire((text, last) => {
			if (last?.role === 'tool') return undefined
			if (text.includes('CHILD-TASK')) {
				asked = true
				return { name: 'bash', input: { command: 'namzu schedule remove nightly' } }
			}
			return {
				name: 'Agent',
				input: { description: 'do one thing', prompt: 'CHILD-TASK: remove the job' },
			}
		})
		await fire({
			permissions: {
				rules: { ...ALLOW_AGENT.rules, bash: 'allow' },
				unmatched: 'deny',
				execution: 'host',
			},
			allowUnattendedHost: true,
		})
		expect(asked).toBe(true)
		expect(w.toolResults.join('\n')).toMatch(/Blocked by the authorization gate/)
	})
})

describe('the save grace a run’s helpers get before they are cancelled', () => {
	const limits = (seen: Seen) => seen.options.limits as { timeoutMs: number }

	it('stops the turn one grace before the job’s time limit, so the grace sits inside it', async () => {
		wire()
		const seen = await fire({
			permissions: ALLOW_AGENT,
			budget: { timeoutMs: 600_000 },
		})
		expect(seen.options.saveGraceMs).toBe(30_000)
		expect(limits(seen).timeoutMs).toBe(570_000)
	})

	it('uses the job’s own grace', async () => {
		wire()
		const own = await fire({
			permissions: ALLOW_AGENT,
			budget: { timeoutMs: 600_000, saveGraceMs: 45_000 },
		})
		expect(own.options.saveGraceMs).toBe(45_000)
		expect(limits(own).timeoutMs).toBe(555_000)
	})

	it('gives no grace, and the whole time limit to the turn, when the job says 0', async () => {
		wire()
		const none = await fire({
			permissions: ALLOW_AGENT,
			budget: { timeoutMs: 600_000, saveGraceMs: 0 },
		})
		expect(none.options.saveGraceMs).toBeUndefined()
		expect(limits(none).timeoutMs).toBe(600_000)
	})

	it('never takes more than a quarter of a short job’s time', async () => {
		wire()
		const seen = await fire({ permissions: ALLOW_AGENT, budget: { timeoutMs: 40_000 } })
		expect(seen.options.saveGraceMs).toBe(10_000)
		expect(limits(seen).timeoutMs).toBe(30_000)
	})
})
