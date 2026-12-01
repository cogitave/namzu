/**
 * A scheduled run takes the saved settings as every other entry point does: the person's hooks
 * run, computer use is mounted when they turned it on (with nobody to ask, so whatever needs a
 * person is refused), and the job's own grant still decides what it names: sandbox, folders,
 * budget.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { answerModelsListing } from '../../__fixtures__/models-endpoint.js'
import { SCHEDULED_EXCLUSIONS, oneTurnSessionOptions } from '../../config/session-options.js'
import { __resetCliLoggerForTests } from '../../logging.js'
import { createAgentSession } from '../../tui/agent.js'
import { runFire } from '../fire/fire.js'
import { claimOccurrence } from '../store/claims.js'
import {
	DEEPSEEK,
	type Sandbox,
	completion,
	confirmedJob,
	recordingContext,
	sandbox,
} from './fixtures.js'

let sb: Sandbox
beforeEach(() => {
	sb = sandbox()
	vi.stubGlobal('fetch', answerModelsListing(vi.fn<typeof fetch>(async () => completion())))
})
afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
	__resetCliLoggerForTests()
	sb.cleanup()
})

async function optionsFor(config: object): Promise<Record<string, unknown>> {
	let seen: Record<string, unknown> = {}
	const job = confirmedJob(sb)
	const runId = crypto.randomUUID()
	const key = String(Date.parse('2026-09-23T03:00:00Z'))
	claimOccurrence(sb.paths, {
		jobId: job.id,
		key,
		runId,
		daemonEpoch: 'test',
		at: new Date().toISOString(),
	})
	await runFire(
		recordingContext(config),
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
					detected: [DEEPSEEK],
					credentialGap: null,
				}),
				createAgentSession: ((prefs, detected, options) => {
					seen = options as Record<string, unknown>
					return createAgentSession(prefs, detected, options)
				}) as typeof createAgentSession,
			},
			keepLogging: true,
			env: { HOME: sb.osHome },
		},
	)
	return seen
}

describe('a scheduled run and the saved settings', () => {
	it('runs the saved hooks and mounts computer use when the person turned it on', async () => {
		const seen = await optionsFor({
			hooks: { turn_end: [] },
			outputStyle: 'plain sentences',
			computerUse: { enabled: true },
		})
		expect(seen).toMatchObject({
			hooks: { turn_end: [] },
			outputStyle: 'plain sentences',
			enableComputerUse: true,
			computerUseUnattended: true,
		})
		expect((seen.computerUseSwitch as () => boolean)()).toBe(true)
	})

	it("hands the session every resolver key it does not exclude with a reason, with the resolver's own value", async () => {
		const config = {
			hooks: { turn_end: [{ hooks: [{ type: 'command', command: 'true' }] }] },
			effort: 'low',
			handBack: { enabled: true },
			workflow: { maxAgents: 2 },
			closingSummary: false,
			outputStyle: 'plain sentences',
			attribution: 'Signed-off-by: A Person',
			learningObservations: false,
			disableMcpSkills: true,
			disableSkillShellExecution: true,
			permissionSettings: { disableAutoMode: true },
			codeAnalysis: { enabled: true },
		} as never
		const seen = await optionsFor(config)
		const expected = oneTurnSessionOptions(
			config,
			{ cwd: String(seen.cwd) },
			SCHEDULED_EXCLUSIONS,
		) as Record<string, unknown>
		expect(Object.keys(expected)).toEqual(
			expect.arrayContaining(['hooks', 'savedEffort', 'handBack']),
		)
		for (const [key, value] of Object.entries(expected)) {
			expect(seen[key], `a scheduled run dropped or replaced ${key}`).toEqual(value)
		}
	})

	it("keeps the job's own budget, sandbox and folders over the saved ones", async () => {
		const seen = await optionsFor({
			limits: { tokenBudget: 1 },
			sandbox: { enabled: true },
			additionalDirectories: ['/elsewhere'],
			disableHooks: true,
		})
		expect((seen.limits as { tokenBudget: number }).tokenBudget).not.toBe(1)
		expect(seen.sandbox).toEqual({ enabled: false })
		expect(seen).not.toHaveProperty('additionalDirectories')
		expect(seen.hooksSwitch).toBe('disabled')
		expect((seen.computerUseSwitch as () => boolean)()).toBe(false)
	})
})
