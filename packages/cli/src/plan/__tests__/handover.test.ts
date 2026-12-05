import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InMemoryTaskStore, generateTurnId } from '@namzu/sdk'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { openSessions, startConversation } from '../../integrations/sessions/store.js'
import type { SideModel } from '../../integrations/small-model/side-model.js'
import {
	leavePlanHandoverNote,
	preparePlanHandover,
	readPlanHandoverNotes,
	summarizeHandover,
} from '../handover.js'

const roots: string[] = []

afterEach(() => {
	vi.useRealTimers()
	for (const root of roots.splice(0)) removeTempDir(root)
})

function sideModel(ask: SideModel['ask']): SideModel {
	return {
		ask,
		route: async () => ({ providerId: 'fixture', model: 'small', source: 'configured' }),
		smallProvider: async () => undefined,
	}
}

async function conversations() {
	const cwd = await mkdtemp(join(tmpdir(), 'namzu-plan-handover-'))
	roots.push(cwd)
	const sessions = await openSessions(cwd)
	const sessionId = await startConversation(sessions)
	const target = await startConversation(sessions)
	const request = {
		planPath: sessions.paths.planFile({ sessionId }),
		plan: '## Approved\nChange src/config.ts.\n',
		bypassAvailable: false,
	}
	return {
		sessions,
		sessionId,
		target,
		request,
		turnId: generateTurnId(),
		transcript: 'Keep the config format.',
	}
}

it('uses a plain fallback when the small model fails or ignores the deadline', async () => {
	const input = await conversations()
	expect(
		await summarizeHandover({
			...input,
			sideModel: sideModel(async () => {
				throw new Error('provider failed')
			}),
		}),
	).toContain('Read the approved plan')
	vi.useFakeTimers()
	const ask = vi.fn<SideModel['ask']>(() => new Promise(() => {}))
	const pending = summarizeHandover({ ...input, sideModel: sideModel(ask) })
	await vi.runAllTimersAsync()
	expect(await pending).toContain('Read the approved plan')
	expect(ask.mock.calls[0]?.[0].signal.aborted).toBe(true)
})

it('saves the approved text and carries open todos, their dependencies and the summary into the first prompt', async () => {
	const input = await conversations()
	const sourceTasks = new InMemoryTaskStore()
	const targetTasks = new InMemoryTaskStore()
	const create = (subject: string) =>
		sourceTasks.create({
			sessionId: input.sessionId,
			turnId: input.turnId,
			subject,
		})
	const inspect = await create('Inspect the config')
	await sourceTasks.update(inspect.id, { status: 'in_progress' })
	const update = await create('Update the defaults')
	await sourceTasks.block(inspect.id, update.id)
	const finished = await create('Locate the tests')
	await sourceTasks.update(finished.id, { status: 'completed' })
	const failed = await create('Try a schema rewrite')
	await sourceTasks.update(failed.id, { status: 'failed' })

	const ask = vi.fn<SideModel['ask']>(async () => 'Keep the existing config format.')
	const prompt = await preparePlanHandover({
		...input,
		sourceTasks,
		targetTasks,
		sideModel: sideModel(ask),
	})
	const planPath = input.sessions.paths.planFile({ sessionId: input.target })
	expect(await readFile(input.request.planPath, 'utf8')).toBe(input.request.plan)
	expect(await readFile(planPath, 'utf8')).toBe(input.request.plan)
	expect(prompt).toContain(JSON.stringify(planPath))
	expect(prompt).toContain('[in_progress] Inspect the config')
	expect(prompt).toContain('[pending] Update the defaults')
	expect(prompt).not.toContain(finished.subject)
	expect(prompt).not.toContain(failed.subject)
	expect(prompt).toContain('Keep the existing config format.')
	expect(ask).toHaveBeenCalledWith(
		expect.objectContaining({
			sessionId: input.sessionId,
			turnId: input.turnId,
			timing: 'beside-turn',
			body: expect.stringContaining(input.transcript),
		}),
	)
	const copies = await targetTasks.list({ sessionId: input.target })
	expect(copies).toHaveLength(2)
	const copiedInspect = copies.find((task) => task.subject === inspect.subject)
	expect(copiedInspect?.status).toBe('in_progress')
	expect(copies.find((task) => task.subject === update.subject)?.blockedBy).toEqual([
		copiedInspect?.id,
	])
})

it('leaves one durable line in the source pointing to the new session', async () => {
	const { sessions, sessionId, target } = await conversations()
	const note = await leavePlanHandoverNote(sessions, sessionId, target)
	expect(note).toContain(target)
	expect(note).not.toContain('\n')
	expect(await readPlanHandoverNotes(sessions, sessionId)).toEqual([note])
	expect(await readPlanHandoverNotes(sessions, target)).toEqual([])
})
