/** The operator's job panel may only read or stop this session's processes. */

import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type BackgroundJob, BackgroundJobRegistry, UnknownBackgroundJobError } from '@namzu/sdk'
import { afterEach, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import type { DetectedProvider, Preferences } from '../../integrations/providers/index.js'
import { childJobOwner } from '../../integrations/subagents/runtime.js'
import { createAgentSession } from '../agent.js'

const queryCalls: Record<string, unknown>[] = []
vi.mock('@namzu/sdk', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@namzu/sdk')>()
	return {
		...actual,
		query: (params: Record<string, unknown>) => {
			queryCalls.push(params)
			return (async function* () {})()
		},
	}
})

const preferences = {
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

const temporaryDirectories: string[] = []
afterEach(() => {
	vi.restoreAllMocks()
	queryCalls.length = 0
	for (const directory of temporaryDirectories.splice(0)) removeTempDir(directory)
})

it('reads and stops own jobs while treating another owner’s id as unknown', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-job-panel-cwd-'))
	const stateRoot = mkdtempSync(join(tmpdir(), 'namzu-job-panel-state-'))
	temporaryDirectories.push(cwd, stateRoot)
	const session = await createAgentSession(preferences, detected, { cwd, stateRoot })
	try {
		for await (const _ of session.send([{ role: 'user', content: 'hello', timestamp: 0 }])) {
			// The fake query records the real registry and owner the turn received.
		}
		const registry = queryCalls[0]?.backgroundJobs
		expect(registry).toBeInstanceOf(BackgroundJobRegistry)
		const jobs = registry as BackgroundJobRegistry
		const owner = queryCalls[0]?.backgroundJobOwner as string
		const own: BackgroundJob = {
			id: 'job_own',
			owner,
			command: 'npm run dev',
			status: 'running',
			startedAt: 0,
		}
		const foreign: BackgroundJob = { ...own, id: 'job_foreign', owner: 'another-session' }
		const child: BackgroundJob = { ...own, id: 'job_child', owner: childJobOwner('child-row') }
		vi.spyOn(jobs, 'get').mockImplementation((id) => {
			if (id === own.id) return own
			if (id === foreign.id) return foreign
			if (id === child.id) return child
			throw new UnknownBackgroundJobError({ id })
		})
		const output = {
			chunk: 'ready on 3000\n',
			nextOffset: 18,
			droppedBytes: 0,
			status: 'running' as const,
		}
		const read = vi.spyOn(jobs, 'read').mockReturnValue(output)
		const stopped = { ...own, status: 'killed' as const }
		const kill = vi.spyOn(jobs, 'kill').mockResolvedValue(stopped)

		expect(session.readJob?.(own.id, 5)).toEqual(output)
		expect(read).toHaveBeenCalledExactlyOnceWith(own.id, { fromOffset: 5 })
		expect(() => session.readJob?.(foreign.id)).toThrow(UnknownBackgroundJobError)
		expect(read).toHaveBeenCalledTimes(1)
		// A job a delegated turn holds is this session's job too: the operator
		// reaches it from the same controls as one the session started.
		expect(session.readJob?.(child.id)).toEqual(output)
		expect(read).toHaveBeenLastCalledWith(child.id, {})

		await expect(session.stopJob?.(own.id)).resolves.toEqual(stopped)
		expect(kill).toHaveBeenCalledExactlyOnceWith(own.id)
		await expect(session.stopJob?.(foreign.id)).rejects.toThrow(UnknownBackgroundJobError)
		await expect(session.stopJob?.(child.id)).resolves.toEqual(stopped)
		expect(kill).toHaveBeenCalledTimes(2)
	} finally {
		await session.close()
	}
})

function fakeProcess() {
	const child = Object.assign(new EventEmitter(), {
		stdout: new EventEmitter(),
		stderr: new EventEmitter(),
	})
	return {
		child,
		out: (text: string) => child.stdout.emit('data', Buffer.from(text)),
		close: (code: number | null) => child.emit('close', code, null),
	}
}

it('announces a delegated command handed over for a message when it ends, and stops it with the session', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-job-panel-cwd-'))
	const stateRoot = mkdtempSync(join(tmpdir(), 'namzu-job-panel-state-'))
	temporaryDirectories.push(cwd, stateRoot)
	const session = await createAgentSession(preferences, detected, { cwd, stateRoot })
	try {
		for await (const _ of session.send([{ role: 'user', content: 'hello', timestamp: 0 }])) {
			// The fake query records the real registry the turn received.
		}
		const registry = queryCalls[0]?.backgroundJobs as BackgroundJobRegistry
		const childOwner = childJobOwner('child-row')
		// What send_message does before continuing the child: the running
		// command is handed over for the message and keeps running as a job.
		const withdrawn = registry.registerForeground(childOwner, {
			command: 'pnpm test',
			background: () => true,
		})
		expect(registry.backgroundForeground(childOwner, 'message')).toBe(1)
		withdrawn()

		const proc = fakeProcess()
		const job = registry.start({
			owner: childOwner,
			command: 'pnpm test',
			workingDirectory: cwd,
			spawn: () => ({ child: proc.child as never }),
		})
		expect(session.jobs?.().map((listed) => listed.id)).toContain(job.id)
		expect(session.monitors?.jobs()).toEqual({ commands: 1, monitors: 0 })
		proc.out('suite passed\n')
		expect(session.readJob?.(job.id).chunk).toBe('suite passed\n')

		const exit = new Promise<BackgroundJob>((resolve) => {
			const off = session.onJobExit?.((ended) => {
				off?.()
				resolve(ended)
			})
		})
		proc.close(0)
		await expect(exit).resolves.toMatchObject({
			id: job.id,
			owner: childOwner,
			status: 'exited',
			exitCode: 0,
		})
		expect(session.monitors?.jobs()).toEqual({ commands: 0, monitors: 0 })
		expect(session.jobs?.()).toEqual([
			expect.objectContaining({ id: job.id, owner: childOwner, status: 'exited' }),
		])

		const serving = fakeProcess()
		const second = registry.start({
			owner: childOwner,
			command: 'pnpm serve',
			workingDirectory: cwd,
			spawn: () => ({ child: serving.child as never, kill: () => serving.close(0) }),
		})
		expect(session.monitors?.jobs()).toEqual({ commands: 1, monitors: 0 })
		await session.monitors?.stopRunning()
		expect(registry.get(second.id).status).toBe('killed')
		expect(session.monitors?.jobs()).toEqual({ commands: 0, monitors: 0 })
	} finally {
		await session.close()
	}
})
