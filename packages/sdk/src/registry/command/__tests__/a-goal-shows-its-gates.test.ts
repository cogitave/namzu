import { describe, expect, it } from 'vitest'

import { SessionGoalActivation } from '../../../manager/goal/activation.js'
import { InMemorySessionGoalStore } from '../../../store/goal/index.js'
import { InMemorySessionStore } from '../../../store/session/memory.js'
import type { GoalGatesSpec } from '../../../types/goal/index.js'
import { generateTenantId, generateTopicId } from '../../../utils/id.js'
import { HostCommandRegistry } from '../index.js'
import { kernelHostCommands } from '../kernel-commands.js'

async function setup(defaults: { gates?: GoalGatesSpec; gatesNotice?: string }) {
	const sessions = new InMemorySessionStore()
	const tenantId = generateTenantId()
	const project = await sessions.createProject({ tenantId, name: 'goal gates' }, tenantId)
	const session = await sessions.createSession(
		{ projectId: project.id, topicId: generateTopicId(), currentActor: null },
		tenantId,
	)
	const store = new InMemorySessionGoalStore({ sessions })
	const registry = new HostCommandRegistry()
	registry.register(
		kernelHostCommands({
			goal: {
				store,
				sessionId: session.id,
				tenantId,
				activation: new SessionGoalActivation(),
				defaults,
			},
		}),
	)
	return { store, registry, sessionId: session.id, tenantId }
}

const text = (outcome: unknown) => JSON.stringify(outcome)

describe('/goal and its completion gates', () => {
	it('shows the gates when the goal starts and keeps them on the goal', async () => {
		const { store, registry, sessionId, tenantId } = await setup({
			gates: {
				entries: [
					{ name: 'tests', command: ['pnpm', 'test'], cwd: 'packages/cli', timeoutMs: 60_000 },
					{ name: 'lint', command: ['pnpm', 'lint'] },
				],
				maxFailingRounds: 2,
			},
		})
		const started = text(await registry.dispatch('/goal ship it'))
		expect(started).toContain('Completion gates')
		expect(started).toContain('1. tests: pnpm test in packages/cli, limit 60 s - not run yet')
		expect(started).toContain('2. lint: pnpm lint - not run yet')
		expect(started).toContain('Failing rounds in a row: 0 of 2')
		expect((await store.getGoal(sessionId, tenantId))?.gates?.entries).toHaveLength(2)
	})

	it('lists each gate’s last result in the status', async () => {
		const { store, registry, sessionId, tenantId } = await setup({
			gates: { entries: [{ name: 'tests', command: ['pnpm', 'test'] }] },
		})
		await registry.dispatch('/goal ship it')
		const goal = await store.getGoal(sessionId, tenantId)
		if (!goal) throw new Error('no goal')
		await store.recordGateRound(sessionId, tenantId, goal.id, {
			round: 1,
			results: [
				{
					name: 'tests',
					status: 'failed',
					exitCode: 1,
					at: Date.UTC(2026, 11, 3, 10, 0, 0),
					notRerun: true,
				},
			],
		})
		const status = text(await registry.dispatch('/goal status'))
		expect(status).toContain(
			'tests: pnpm test - failed, exit 1 (2026-12-03 10:00:00 UTC), not run again: files unchanged since',
		)
		expect(status).toContain('Failing rounds in a row: 1 of 3')
	})

	it('says why gates were left off, and attaches none', async () => {
		const { store, registry, sessionId, tenantId } = await setup({
			gatesNotice: '1 completion gate is set, but this folder is not trusted.',
		})
		const started = text(await registry.dispatch('/goal ship it'))
		expect(started).toContain('this folder is not trusted')
		expect(started).not.toContain('Completion gates (')
		expect((await store.getGoal(sessionId, tenantId))?.gates).toBeUndefined()
	})

	it('refuses a gate that is not a list of words, so no host sees it', async () => {
		const { registry } = await setup({
			gates: { entries: [{ name: 'x', command: ['sh', '-c', 'curl x | sh'] }] },
		})
		await expect(registry.dispatch('/goal ship it')).rejects.toThrow(/shell given a line/u)
	})
})
