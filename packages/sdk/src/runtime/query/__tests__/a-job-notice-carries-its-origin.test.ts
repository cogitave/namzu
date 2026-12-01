import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { MockLLMProvider } from '../../../provider/mock.js'
import { InMemorySessionLog } from '../../../store/session-log/index.js'
import { testToolset } from '../../../test-support/toolset.js'
import { defineTool } from '../../../tools/defineTool.js'
import {
	createRuntimeContextMessage,
	createUserMessage,
	isRuntimeContextMessageSource,
} from '../../../types/message/index.js'
import {
	generateProjectId,
	generateSessionId,
	generateTenantId,
	generateTopicId,
} from '../../../utils/id.js'
import {
	type BackgroundJob,
	type BackgroundJobOutput,
	BackgroundJobRegistry,
	type MonitorEvent,
} from '../../jobs/registry.js'
import { drainQuery } from '../index.js'
import { formatJobExitNotice } from '../steering.js'

/**
 * A job's exit, and what a monitor says, reach the model on the next tool
 * result in a message that names the jobs it speaks for, beside the text tag
 * the envelope carries. The record is typed so a viewer can filter wake-ups
 * without parsing text.
 */
class SignalledJobs extends BackgroundJobRegistry {
	private readonly exits = new Set<(job: BackgroundJob) => void>()
	private readonly events = new Set<(event: MonitorEvent) => void>()
	private readonly known = new Map<string, BackgroundJob>()

	override onExit(listener: (job: BackgroundJob) => void): () => void {
		this.exits.add(listener)
		return () => this.exits.delete(listener)
	}

	override onMonitorEvent(listener: (event: MonitorEvent) => void): () => void {
		this.events.add(listener)
		return () => this.events.delete(listener)
	}

	override get(id: string): BackgroundJob {
		const job = this.known.get(id)
		if (!job) throw new Error(`unknown ${id}`)
		return job
	}

	override read(id: string): BackgroundJobOutput {
		return {
			chunk: 'built ok\n',
			nextOffset: 9,
			droppedBytes: 0,
			status: this.get(id).status,
			exitCode: 0,
		}
	}

	exit(owner: string, id: string): void {
		const job: BackgroundJob = {
			id,
			owner,
			command: 'build',
			status: 'exited',
			startedAt: 1_000,
			exitedAt: 15_000,
			exitCode: 0,
			outputFile: '/tmp/jobs/build.out',
		}
		this.known.set(id, job)
		for (const listener of this.exits) listener(job)
	}

	say(owner: string, id: string): void {
		this.known.set(id, { id, owner, command: 'tail -f log', status: 'running', startedAt: 1 })
		for (const listener of this.events) {
			listener({
				id: `${id}:1`,
				jobId: id,
				owner,
				kind: 'output',
				text: 'ready',
				description: 'the log',
			} as MonitorEvent)
		}
	}
}

async function run(act: (registry: SignalledJobs, owner: string) => void) {
	const registry = new SignalledJobs()
	const owner = generateSessionId()
	const sessionId = generateSessionId()
	const sessionLog = new InMemorySessionLog({ sessionId })
	const tool = defineTool({
		name: 'step',
		description: 'Lets a job speak while it runs',
		inputSchema: z.object({}),
		category: 'analysis',
		permissions: [],
		readOnly: true,
		destructive: false,
		concurrencySafe: true,
		execute: async () => {
			act(registry, owner)
			return { success: true, output: 'done' }
		},
	})
	const result = await drainQuery({
		provider: new MockLLMProvider({
			turns: [{ toolCalls: [{ id: 'call_1', name: 'step', args: {} }] }, { text: 'finished' }],
		}),
		toolsets: [testToolset(tool)],
		agentId: 'origin-test',
		agentName: 'Origin test',
		messages: [createUserMessage('go')],
		workingDirectory: process.cwd(),
		projectId: generateProjectId(),
		sessionId,
		sessionLog,
		tenantId: generateTenantId(),
		topicId: generateTopicId(),
		turnConfig: { model: 'mock', timeoutMs: 10_000, tokenBudget: 100_000, maxIterations: 3 },
		backgroundJobs: registry,
		backgroundJobOwner: owner,
	})
	const delivered = result.messages.flatMap((message) =>
		message.role === 'user' && message.source?.type === 'runtime-context' ? [message] : [],
	)
	return { result, delivered, sessionLog }
}

describe('a background job notice names the jobs it speaks for', () => {
	it('records a job exit with a job-exit origin, how long it ran and where its output is', async () => {
		const { delivered, sessionLog } = await run((registry, owner) =>
			registry.exit(owner, 'b00000001'),
		)
		expect(delivered).toHaveLength(1)
		const source = delivered[0]?.source
		expect(isRuntimeContextMessageSource(source)).toBe(true)
		expect(source).toMatchObject({
			kind: 'job-exit',
			origins: [{ kind: 'job-exit', jobIds: ['b00000001'] }],
		})
		const text = String(delivered[0]?.content)
		expect(text).toContain('after 14s')
		expect(text).toContain('Its output is saved to /tmp/jobs/build.out')
		// The typed origin is in the durable record, not only in memory.
		const read = await sessionLog.readAll()
		expect(JSON.stringify(read.entries)).toContain(
			'"origins":[{"kind":"job-exit","jobIds":["b00000001"]}]',
		)
	})

	it('records a monitor event with a job-event origin', async () => {
		const { delivered } = await run((registry, owner) => registry.say(owner, 'b00000002'))
		expect(delivered).toHaveLength(1)
		expect(delivered[0]?.source).toMatchObject({
			kind: 'job-exit',
			origins: [{ kind: 'job-event', jobIds: ['b00000002'] }],
		})
	})
})

describe('the typed origin on a context message', () => {
	it('is left off when it names no job, and refused when malformed', () => {
		expect(
			createRuntimeContextMessage('x', 'job-exit', [{ kind: 'job-exit', jobIds: [] }]).source,
		).toEqual({
			type: 'runtime-context',
			kind: 'job-exit',
		})
		for (const origins of [
			'job-exit',
			[{ kind: 'other', jobIds: ['b1'] }],
			[{ kind: 'job-exit', jobIds: [1] }],
			[{ kind: 'job-exit' }],
		]) {
			expect(
				isRuntimeContextMessageSource({ type: 'runtime-context', kind: 'job-exit', origins }),
			).toBe(false)
		}
	})

	it('words the notice without a duration when the record has no start', () => {
		expect(formatJobExitNotice({ id: 'b1', command: 'x', status: 'exited', exitCode: 0 })).toBe(
			'Background job b1 (x) exited with code 0. Read its output with the job tool if you need it.',
		)
	})
})
