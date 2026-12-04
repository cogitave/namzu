/**
 * The TUI owns a user/assistant-only model history and asks the real session
 * to compact it between turns. A helper-level test cannot prove that
 * `createAgentSession().compact` reaches that host-shaped path: the mounted
 * App test used a fake session whose compact method manufactured a summary,
 * while the real planner refused every history without a leading system
 * message.
 */

import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type Message, createAssistantMessage, createUserMessage, generateTurnId } from '@namzu/sdk'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import type { Preferences } from '../../integrations/providers/index.js'
import {
	closeSessions,
	openConversationLog,
	openSessions,
	startConversation,
} from '../../integrations/sessions/store.js'
import { createAgentSession } from '../agent.js'

vi.mock('../../integrations/subagents/runtime.js', () => ({
	createSubagentRuntime: async () => ({
		gatewayForTurn: async () => ({}) as never,
		completionInboxForTurn: async () => new (await import('@namzu/sdk')).CompletionInbox(),
		releaseTurn: async () => {},
		liveChildSessionIds: () => new Set<string>(),
		agentTool: {
			name: 'Agent',
			description: 'stub',
			inputSchema: { type: 'object', properties: {} },
			execute: async () => ({ success: true, output: '' }),
		},
		waitForTaskTool: {
			name: 'wait_for_task',
			description: 'stub',
			inputSchema: { type: 'object', properties: {} },
			execute: async () => ({ success: true, output: '' }),
		},
		allowedAgentIds: [],
	}),
}))

const detectedAnthropic = [
	{
		entry: {
			id: 'anthropic',
			label: 'Anthropic',
			defaultModel: 'a-model',
			requiresApiKey: true,
			envVars: ['ANTHROPIC_API_KEY'],
		},
		source: { kind: 'env', envName: 'ANTHROPIC_API_KEY' },
		apiKey: 'not-a-real-key',
		alternatives: [],
	},
] as never

const workDirs: string[] = []

afterEach(() => {
	for (const dir of workDirs.splice(0)) removeTempDir(dir)
})

describe('manual compaction reaches a real agent session', () => {
	it('bounds the screenshots retained by the session /compact entry point', async () => {
		const cwd = mkdtempSync(join(tmpdir(), 'namzu-manual-compact-images-'))
		workDirs.push(cwd)
		const preferences = { version: 3, providers: [{ id: 'anthropic' }] } as Preferences
		const sessions = await openSessions(cwd, { stateRoot: join(cwd, 'state') })
		const sessionId = await startConversation(sessions)
		const log = openConversationLog(sessions, sessionId)
		const header = Buffer.from('89504e470d0a1a0a0000000d494844520000040000000400', 'hex')
		const pixels = header.toString('base64').padEnd(140_000, 'b')
		const messages = Array.from({ length: 10 }, (_, i): Message[] => [
			createUserMessage(`Review frame ${i}`, [{ mediaType: 'image/png', data: pixels }]),
			{
				role: 'assistant',
				content: null,
				toolCalls: [
					{ id: `frame-${i}`, type: 'function', function: { name: 'screenshot', arguments: '{}' } },
				],
			},
			{
				role: 'tool',
				toolCallId: `frame-${i}`,
				content: Array.from({ length: 5 }, () => ({
					type: 'image',
					data: pixels,
					mediaType: 'image/png',
				})),
			},
		]).flat()

		let session: Awaited<ReturnType<typeof createAgentSession>> | undefined
		try {
			const lease = await log.claim({ holder: 'image-compaction-test', ttlMs: 60_000 })
			if (!lease) throw new Error('Could not claim the test conversation')
			try {
				const turnId = generateTurnId()
				const userMessageId = randomUUID() as NonNullable<Message['id']>
				await log.beginTurn(lease, {
					turnId,
					userMessageId,
					config: { model: 'a-model', tokenBudget: 0, timeoutMs: 0 },
				})
				for (const [index, message] of messages.entries()) {
					await log.append(lease, {
						type: 'message',
						turnId,
						messageId: index === 0 ? userMessageId : (randomUUID() as NonNullable<Message['id']>),
						role: message.role,
						content: message,
					})
				}
				await log.append(lease, {
					type: 'turn_completed',
					turnId,
					result: 'Captured frames.',
					settlement: {
						status: 'completed',
						iterations: 1,
						usage: {
							promptTokens: 0,
							completionTokens: 0,
							totalTokens: 0,
							cachedTokens: 0,
							cacheWriteTokens: 0,
						},
						cost: { totalCost: 0, cacheDiscount: 0, unpricedTokens: 0 },
						durationMs: 0,
						resultSource: 'model',
						abandonedTaskIds: [],
						abandonedJobIds: [],
					},
				})
			} finally {
				await log.release(lease)
			}
			const originalHead = await log.head()
			session = await createAgentSession(preferences, detectedAnthropic, {
				cwd,
				stateRoot: sessions.root,
				conversationSessions: sessions,
				scope: {
					sessionId,
					topicId: sessions.topicId,
					projectId: sessions.projectId,
					tenantId: sessions.tenantId,
				},
				compaction: { contextWindowTokens: 12_000 },
			})
			const result = await session.compact([])
			expect(result).not.toBeNull()
			const resumed = await log.messages()
			const kept = JSON.stringify(resumed)
			expect(kept).toContain('Review frame 9')
			expect(kept.includes('image omitted by compaction')).toBe(true)
			const foldedCount = kept.split(pixels).length - 1
			expect(foldedCount).toBeGreaterThan(0)
			expect(foldedCount).toBeLessThanOrEqual(4)
			expect(foldedCount).toBe(JSON.stringify(result?.messages).split(pixels).length - 1)
			const { entries } = await log.readAll()
			const record = entries.find(({ record }) => record.type === 'compaction')?.record
			expect(record).toMatchObject({ type: 'compaction', trigger: 'manual' })
			expect(Buffer.byteLength(JSON.stringify(record))).toBeLessThan(256 * 1024)
			expect(originalHead).not.toBeNull()
			const original = JSON.stringify(
				await log.messages({ throughSeq: originalHead?.pointer.seq ?? 0 }),
			)
			expect(original.split(pixels).length - 1).toBe(60)
		} finally {
			await session?.close()
			closeSessions(sessions)
		}
	})

	it('compacts the user/assistant-only history the TUI passes', async () => {
		const cwd = mkdtempSync(join(tmpdir(), 'namzu-manual-compact-session-'))
		workDirs.push(cwd)
		const preferences = {
			version: 3,
			providers: [{ id: 'anthropic' }],
		} as Preferences
		const session = await createAgentSession(preferences, detectedAnthropic, { cwd })
		const oldFact = 'REAL_SESSION_OWNS_THIS_EARLY_FACT'
		const messages = [
			createUserMessage(oldFact),
			createAssistantMessage('acknowledged'),
			createUserMessage('turn two'),
			createAssistantMessage('answer two'),
			createUserMessage('turn three'),
			createAssistantMessage('answer three'),
			createUserMessage('turn four'),
			createAssistantMessage('answer four'),
		]

		try {
			const result = await session.compact(messages)

			expect(session.hasProvider).toBe(true)
			expect(result).not.toBeNull()
			if (!result) return
			expect(result.messages[0]).toEqual(result.summary)
			expect(result.summary.role).toBe('system')
			expect(result.summary.retain).toBe(true)
			expect(String(result.summary.content)).toContain(oldFact)
			expect(result.shed).toBeGreaterThan(0)
			expect(result.usage).toEqual({
				promptTokens: 0,
				completionTokens: 0,
				totalTokens: 0,
				cachedTokens: 0,
				cacheWriteTokens: 0,
			})
		} finally {
			await session.close()
		}
	})
})
