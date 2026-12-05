import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as sdk from '@namzu/sdk'
import {
	DiskSessionLog,
	type MessageId,
	type SessionLease,
	type SessionLog,
	type TurnId,
	createAssistantMessage,
	createUserMessage,
	generateCheckpointId,
	generateMessageId,
	generateTurnId,
} from '@namzu/sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import {
	closeSessions,
	openSessions,
	startConversation,
} from '../../integrations/sessions/store.js'
import * as storage from '../../integrations/sessions/store.js'
import { decideHeadlessTrust } from '../../permissions/headless-trust.js'
import { type AcpRuntimeDependencies, createCliAcpRuntime } from '../acp.js'
import { createDesktopHostExtensions } from '../desktop-host.js'

let root: string
let cwd: string
const withoutJournalMetadata = <T extends { time?: unknown; messageId?: string }>(
	rows: readonly T[],
) => rows.map(({ time: _time, messageId: _messageId, ...row }) => row)
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'namzu-history-work-'))
	cwd = join(root, 'project')
	mkdirSync(join(cwd, '.git'), { recursive: true })
	mkdirSync(join(root, 'state'))
	vi.stubEnv('NAMZU_HOME', join(root, 'state'))
})
afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllEnvs()
	removeTempDir(root)
})
async function fixture(deps: Partial<AcpRuntimeDependencies> = {}) {
	const runtime = createCliAcpRuntime(
		{ config: {}, formatter: { name: 'text', print() {}, info() {}, error() {} } },
		{
			decideTrust: decideHeadlessTrust,
			resolveSession: async (sessionId: string) => ({ sessionId }),
			...deps,
		} as unknown as AcpRuntimeDependencies,
	)
	const host = createDesktopHostExtensions(runtime, cwd)
	host['namzu/project/trust']({ confirmed: true, cwd })
	const state = await openSessions(cwd)
	const sessionId = await startConversation(state)
	const log = DiskSessionLog.at(state.paths, { sessionId })
	const lease = await log.claim({ holder: 'test:history-work', ttlMs: 30_000 })
	if (!lease) throw new Error('Expected fixture writer')
	return {
		state,
		runtime,
		sessionId,
		log,
		lease,
		history: () => host['namzu/conversations/history']({ sessionId }),
		close: async () => {
			await log.release(lease)
			closeSessions(state)
			await runtime.close()
		},
	}
}
async function begin(log: SessionLog, lease: SessionLease, prompt = 'Review file.') {
	const turnId = generateTurnId()
	const userMessageId = generateMessageId()
	await log.beginTurn(lease, {
		turnId,
		userMessageId,
		config: { model: 'fixture', timeoutMs: 0, tokenBudget: 0 },
	})
	await log.append(lease, {
		type: 'message',
		turnId,
		messageId: userMessageId,
		role: 'user',
		content: createUserMessage(prompt),
	})
	return { turnId, userMessageId }
}
async function answer(
	log: SessionLog,
	lease: SessionLease,
	turnId: TurnId,
	text = 'Ready.',
	messageId = generateMessageId(),
) {
	await log.append(lease, {
		type: 'message',
		turnId,
		messageId,
		role: 'assistant',
		content: createAssistantMessage(text),
	})
	return messageId
}
async function finish(
	log: SessionLog,
	lease: SessionLease,
	turnId: TurnId,
	status: 'completed' | 'cancelled' | 'failed' = 'completed',
) {
	const settlement = {
		iterations: 1,
		usage: {
			promptTokens: 0,
			completionTokens: 0,
			totalTokens: 0,
			cachedTokens: 0,
			cacheWriteTokens: 0,
		},
		cost: { totalCost: 0, cacheDiscount: 0, unpricedTokens: 0 },
		durationMs: 4321,
		resultSource: 'model' as const,
		abandonedTaskIds: [],
		abandonedJobIds: [],
		status,
	}
	if (status === 'failed')
		await log.append(lease, {
			type: 'turn_failed',
			turnId,
			error: 'PRIVATE_PROVIDER_ERROR',
			settlement,
		})
	else
		await log.append(lease, {
			type: 'turn_completed',
			turnId,
			result: 'Ready.',
			settlement,
			...(status === 'cancelled'
				? { stopReason: 'cancelled' as const }
				: { stopReason: 'end_turn' as const }),
		})
}

it('returns only recorded public views and anchored durable work from one strict snapshot', async () => {
	const f = await fixture()
	try {
		const { turnId, userMessageId } = await begin(f.log, f.lease)
		const toolUseId = generateMessageId()
		await f.log.append(f.lease, {
			type: 'tool_executing',
			turnId,
			toolUseId,
			toolName: 'edit',
			input: { SECRET_INPUT: 'private' },
		})
		await f.log.append(f.lease, {
			type: 'tool_completed',
			turnId,
			toolUseId,
			toolName: 'edit',
			result: 'PRIVATE_RAW_OUTPUT',
			isError: false,
			presentation: {
				kind: 'diff',
				path: 'note.txt',
				before: 'Old',
				after: 'New',
				opaqueProviderField: 'PRIVATE_OPAQUE',
			} as never,
			durationMs: 123,
		})
		const steerId = generateMessageId()
		await f.log.append(f.lease, {
			type: 'message',
			turnId,
			messageId: steerId,
			role: 'user',
			content: {
				...createUserMessage('Also check.'),
				source: { type: 'runtime-context', kind: 'steering' },
			},
		})
		const answerId = await answer(f.log, f.lease, turnId)
		await finish(f.log, f.lease, turnId)
		const loaded = vi.spyOn(storage, 'loadConversationSnapshot')
		const indexed = vi.spyOn(sdk, 'openSessionIndex')
		const presenters = vi.spyOn(sdk, 'createToolPresenter')
		const result = await f.history()
		expect(withoutJournalMetadata(result.messages)).toEqual([
			{ role: 'user', text: 'Review file.' },
			{ role: 'user', text: 'Also check.' },
			{ role: 'assistant', text: 'Ready.' },
		])
		expect(result.work?.messages).toMatchObject([
			{ index: 0, messageId: userMessageId, turnId },
			{ index: 1, messageId: steerId, turnId },
			{ index: 2, messageId: answerId, turnId },
		])
		expect(result.work?.turns).toMatchObject([
			{ turnId, userMessageId, status: 'completed', reason: 'end_turn', durationMs: 4321 },
		])
		expect(result.work?.tools).toMatchObject([
			{
				turnId,
				toolUseId,
				status: 'completed',
				durationMs: 123,
				presentation: { kind: 'diff', path: 'note.txt', before: 'Old', after: 'New' },
			},
		])
		expect(result.work?.tools[0]?.order).toBeLessThan(result.work?.messages[1]?.order ?? 0)
		expect(JSON.stringify(result)).not.toContain('PRIVATE_')
		expect(JSON.stringify(result)).not.toContain('SECRET_INPUT')
		expect(loaded).toHaveBeenCalledTimes(1)
		expect(indexed).not.toHaveBeenCalled()
		expect(presenters).not.toHaveBeenCalled()
	} finally {
		await f.close()
	}
})

it('restores provider-hosted search rows and exact journal clocks without inventing source links', async () => {
	const f = await fixture()
	try {
		const { turnId, userMessageId } = await begin(f.log, f.lease, 'Find H100 prices.')
		const running = await f.log.append(f.lease, {
			type: 'hosted_tool',
			turnId,
			iteration: 0,
			tool: { id: 'same-hosted-id', name: 'web_search', status: 'running' },
		})
		const completed = await f.log.append(f.lease, {
			type: 'hosted_tool',
			turnId,
			iteration: 0,
			tool: {
				id: 'same-hosted-id',
				name: 'web_search',
				status: 'completed',
				query: 'H100 hourly price',
				results: 9,
				privateProviderPayload: 'DO_NOT_PROJECT',
			} as never,
		})
		await f.log.append(f.lease, {
			type: 'hosted_tool',
			turnId,
			iteration: 1,
			tool: { id: 'same-hosted-id', name: 'web_search', status: 'failed' },
		})
		const answerId = await answer(f.log, f.lease, turnId, 'Public answer.')
		await finish(f.log, f.lease, turnId)
		const snapshot = await storage.loadConversationSnapshot(f.state, f.sessionId)
		const userRecord = snapshot.records.find(
			(record) => record.type === 'message' && record.messageId === userMessageId,
		)
		const answerRecord = snapshot.records.find(
			(record) => record.type === 'message' && record.messageId === answerId,
		)
		const result = await f.history()
		expect(withoutJournalMetadata(result.messages)).toEqual([
			{ role: 'user', text: 'Find H100 prices.' },
			{ role: 'assistant', text: 'Public answer.' },
		])
		expect(result.messages.map((message) => message.time?.source)).toEqual(['journal', 'journal'])
		expect(result.messages[0]?.time?.at).toBe(Date.parse(userRecord?.ts ?? ''))
		expect(result.messages[1]?.time?.at).toBe(Date.parse(answerRecord?.ts ?? ''))
		expect(result.messages.map((message) => message.messageId)).toEqual([userMessageId, answerId])
		expect(result.work?.tools).toMatchObject([
			{
				toolUseId: 'provider-hosted-web-search:0:same-hosted-id',
				name: 'Web search',
				status: 'completed',
				hosted: true,
				startedAt: Date.parse(running.record.ts),
				endedAt: Date.parse(completed.record.ts),
				presentation: {
					kind: 'generic',
					label: 'Web search: H100 hourly price · 9 sources',
				},
			},
			{
				toolUseId: 'provider-hosted-web-search:1:same-hosted-id',
				status: 'failed',
				hosted: true,
				presentation: { kind: 'generic', label: 'Web search failed' },
			},
		])
		expect(JSON.stringify(result)).not.toContain('DO_NOT_PROJECT')
		expect(JSON.stringify(result)).not.toContain('https://')
		expect((await f.history()).messages.map((message) => message.time)).toEqual(
			result.messages.map((message) => message.time),
		)
	} finally {
		await f.close()
	}
})

it('does not publish a malformed hosted status as a completed web search', async () => {
	const f = await fixture()
	try {
		const { turnId } = await begin(f.log, f.lease)
		await f.log.append(f.lease, {
			type: 'hosted_tool',
			turnId,
			iteration: 0,
			tool: { id: 'invalid-status', name: 'web_search', status: ['completed'] } as never,
		})
		await answer(f.log, f.lease, turnId)
		await finish(f.log, f.lease, turnId)
		const result = await f.history()
		expect(result.work?.tools).toEqual([])
		expect(result.work?.partial).toBe(true)
	} finally {
		await f.close()
	}
})

it('invalidates old success after another start, scopes reused call IDs to their actual turn, and accepts standalone completion', async () => {
	const f = await fixture()
	try {
		const first = await begin(f.log, f.lease)
		const toolUseId = generateMessageId()
		await f.log.append(f.lease, {
			type: 'tool_completed',
			turnId: first.turnId,
			toolUseId,
			toolName: 'read',
			result: 'OLD_RESULT',
			isError: false,
			presentation: { kind: 'generic', label: 'OLD_PUBLIC_SUCCESS' },
		})
		await f.log.append(f.lease, {
			type: 'tool_executing',
			turnId: first.turnId,
			toolUseId,
			toolName: 'read',
			input: { PRIVATE_RETRY_INPUT: true },
		})
		await answer(f.log, f.lease, first.turnId)
		await finish(f.log, f.lease, first.turnId)
		const second = await begin(f.log, f.lease, 'Next.')
		await f.log.append(f.lease, {
			type: 'tool_completed',
			turnId: second.turnId,
			toolUseId,
			toolName: 'read',
			result: 'PRIVATE_RESULT',
			isError: true,
			presentation: { kind: 'generic', label: 'Cancelled by user', outcome: 'cancelled' },
		})
		await answer(f.log, f.lease, second.turnId)
		await finish(f.log, f.lease, second.turnId, 'cancelled')
		const result = await f.history()
		expect(result.work?.tools).toMatchObject([
			{ turnId: first.turnId, toolUseId, status: 'interrupted', detailUnavailable: true },
			{
				turnId: second.turnId,
				toolUseId,
				status: 'cancelled',
				presentation: { kind: 'generic', outcome: 'cancelled' },
			},
		])
		expect(result.work?.tools[0]?.presentation).toBeUndefined()
		expect(result.work?.tools[1]?.order).toBeGreaterThan(result.work?.turns[1]?.order ?? 0)
		expect(JSON.stringify(result)).not.toContain('OLD_PUBLIC_SUCCESS')
		expect(JSON.stringify(result)).not.toContain('PRIVATE_')
	} finally {
		await f.close()
	}
})

it('keeps folded replacements and compaction authoritative without resurrecting removed work', async () => {
	const f = await fixture()
	try {
		const { turnId, userMessageId } = await begin(f.log, f.lease)
		const toolUseId = generateMessageId()
		const executing = await f.log.append(f.lease, {
			type: 'tool_executing',
			turnId,
			toolUseId,
			toolName: 'edit',
			input: {},
		})
		const completed = await f.log.append(f.lease, {
			type: 'tool_completed',
			turnId,
			toolUseId,
			toolName: 'edit',
			result: 'Old',
			isError: false,
			presentation: { kind: 'diff', before: 'Old', after: 'New' },
		})
		const answerId = await answer(f.log, f.lease, turnId, 'Old answer.')
		await finish(f.log, f.lease, turnId)
		await f.log.append(f.lease, {
			type: 'message_replaced',
			targetMessageId: answerId,
			content: createAssistantMessage('Corrected answer.'),
			reason: 'review',
		})
		expect((await f.history()).messages.at(-1)?.text).toBe('Corrected answer.')
		await f.log.append(f.lease, {
			type: 'compaction',
			compactionId: 'fixture-compaction',
			strategy: 'test',
			trigger: 'manual',
			replacesSeqRange: [executing.record.seq, completed.record.seq],
			summary: [createAssistantMessage('Saved summary.')],
			keptMessageIds: [userMessageId, answerId],
			tokensBefore: 100,
			tokensAfter: 50,
		})
		const result = await f.history()
		expect(withoutJournalMetadata(result.messages)).toContainEqual({
			role: 'assistant',
			text: 'Saved summary.',
		})
		expect(result.messages.at(-1)?.text).toBe('Corrected answer.')
		expect(result.work?.tools).toEqual([])
		expect(result.work?.messages.every((row) => row.messageId !== 'fixture-compaction')).toBe(true)
	} finally {
		await f.close()
	}
})

it('projects paused, resumed incomplete and failed boundaries with the failure message and without the private pause reason or checkpoint', async () => {
	const f = await fixture()
	try {
		const { turnId } = await begin(f.log, f.lease)
		const checkpointId = generateCheckpointId()
		await f.log.append(f.lease, {
			type: 'turn_paused',
			turnId,
			reason: 'PRIVATE_DECISION',
			checkpointId,
		})
		const paused = await f.history()
		expect(paused.work?.turns).toMatchObject([{ status: 'paused', reason: 'paused' }])
		expect(paused.work?.turns[0]?.durationMs).toBeUndefined()
		await f.log.append(f.lease, { type: 'turn_resuming', turnId, fromCheckpointId: checkpointId })
		expect((await f.history()).work?.turns).toMatchObject([
			{ status: 'interrupted', reason: 'interrupted' },
		])
		await finish(f.log, f.lease, turnId, 'failed')
		const failed = await f.history()
		expect(failed.work?.turns).toMatchObject([
			{ status: 'failed', reason: 'error', error: 'PRIVATE_PROVIDER_ERROR', durationMs: 4321 },
		])
		expect(JSON.stringify(paused)).not.toContain(checkpointId)
		expect(JSON.stringify(paused)).not.toContain('PRIVATE_')
		expect(JSON.stringify(failed)).not.toContain('PRIVATE_DECISION')
	} finally {
		await f.close()
	}
})

it('keeps a provider error when going on closes the paused turn as abandoned', async () => {
	const f = await fixture()
	try {
		const { turnId } = await begin(f.log, f.lease)
		const error = 'The subscription refresh token is no longer usable. Sign in again with /login.'
		await f.log.append(f.lease, {
			type: 'turn_paused',
			turnId,
			reason: error,
			checkpointId: generateCheckpointId(),
			failure: { code: 'credentials', message: error, retryable: false },
		})
		await f.log.abandonTurn(f.lease, turnId, 'Closed so a new message can start.')
		expect((await f.history()).work?.turns).toMatchObject([
			{ turnId, status: 'failed', reason: 'abandoned', error },
		])
	} finally {
		await f.close()
	}
})

// Real fsync-backed records exercise both bounds without allocating arbitrary raw tool results.
it('bounds selected receipts and saved public view bytes and rejects hostile metadata', async () => {
	const f = await fixture()
	try {
		const { turnId } = await begin(f.log, f.lease)
		for (let index = 0; index < 102; index++) {
			const presentation =
				index < 9
					? { kind: 'generic', label: 'v'.repeat(index === 2 ? 32768 : 31000) }
					: index === 9
						? { kind: 'terminal', output: { PRIVATE_OBJECT: true } }
						: index === 10
							? { kind: 'generic', label: '', visibility: 'hidden' }
							: { kind: 'generic', label: 'Saved observation', privateField: 'PRIVATE_EXTRA' }
			await f.log.append(f.lease, {
				type: 'tool_completed',
				turnId,
				toolUseId: generateMessageId(),
				toolName: 'read',
				result: 'PRIVATE_RESULT',
				isError: false,
				presentation: presentation as never,
			})
		}
		await answer(f.log, f.lease, turnId)
		await finish(f.log, f.lease, turnId)
		const result = await f.history()
		expect(result.work?.tools).toHaveLength(100)
		expect(result.work?.partial).toBe(true)
		const views =
			result.work?.tools.flatMap((tool) => (tool.presentation ? [tool.presentation] : [])) ?? []
		expect(views.every((view) => Buffer.byteLength(JSON.stringify(view)) <= 32768)).toBe(true)
		expect(
			views.reduce((sum, view) => sum + Buffer.byteLength(JSON.stringify(view)), 0),
		).toBeLessThanOrEqual(128 * 1024)
		expect(
			result.work?.tools.filter((tool) => tool.detailUnavailable).length,
		).toBeGreaterThanOrEqual(4)
		expect(
			views.filter((view) => view.kind === 'generic' && view.label.length === 31000),
		).toHaveLength(4)
		expect(JSON.stringify(result)).not.toContain('PRIVATE_')
	} finally {
		await f.close()
	}
}, 30_000)

it('does not reuse an ambiguous message or a renamed tool identity', async () => {
	const f = await fixture()
	try {
		const first = await begin(f.log, f.lease)
		const reused: MessageId = await answer(f.log, f.lease, first.turnId)
		await finish(f.log, f.lease, first.turnId)
		const second = await begin(f.log, f.lease, 'Next.')
		const toolUseId = generateMessageId()
		await f.log.append(f.lease, {
			type: 'tool_executing',
			turnId: second.turnId,
			toolUseId,
			toolName: 'read',
			input: {},
		})
		await f.log.append(f.lease, {
			type: 'tool_completed',
			turnId: second.turnId,
			toolUseId,
			toolName: 'write',
			result: 'PRIVATE_WRONG_CALL',
			isError: false,
			presentation: { kind: 'generic', label: 'WRONG_PUBLIC_VIEW' },
		})
		await answer(f.log, f.lease, second.turnId, 'Reused message.', reused)
		await finish(f.log, f.lease, second.turnId)
		const result = await f.history()
		expect(result.work?.messages.some((row) => row.messageId === reused)).toBe(false)
		expect(result.work?.tools).toEqual([])
		expect(JSON.stringify(result)).not.toContain('WRONG_PUBLIC_VIEW')
	} finally {
		await f.close()
	}
})

it('does not regroup retained work across a visible user whose reused identity is ambiguous', async () => {
	const f = await fixture()
	try {
		const first = await begin(f.log, f.lease, 'Prompt A')
		const reused = generateMessageId()
		await f.log.append(f.lease, {
			type: 'message',
			turnId: first.turnId,
			messageId: reused,
			role: 'user',
			content: {
				...createUserMessage('Steering A'),
				source: { type: 'runtime-context', kind: 'steering' },
			},
		})
		await f.log.append(f.lease, {
			type: 'tool_completed',
			turnId: first.turnId,
			toolUseId: generateMessageId(),
			toolName: 'read',
			result: 'Private output',
			isError: false,
			presentation: { kind: 'generic', label: 'Old observation' },
		})
		await answer(f.log, f.lease, first.turnId, 'Answer A')
		await finish(f.log, f.lease, first.turnId)
		const turnId = generateTurnId()
		await f.log.beginTurn(f.lease, {
			turnId,
			userMessageId: reused,
			config: { model: 'fixture', timeoutMs: 0, tokenBudget: 0 },
		})
		await f.log.append(f.lease, {
			type: 'message',
			turnId,
			messageId: reused,
			role: 'user',
			content: createUserMessage('Prompt B'),
		})
		await finish(f.log, f.lease, turnId)
		const result = await f.history()
		expect(withoutJournalMetadata(result.messages)).toEqual([
			{ role: 'user', text: 'Prompt A' },
			{ role: 'user', text: 'Prompt B' },
			{ role: 'assistant', text: 'Answer A' },
		])
		expect(result.work?.turns).toEqual([])
		expect(result.work?.tools).toEqual([])
	} finally {
		await f.close()
	}
})

async function stoppedReply(
	f: Awaited<ReturnType<typeof fixture>>,
	turnId: TurnId,
	text: string | undefined,
	phase: 'commentary' | 'final_answer' = 'final_answer',
) {
	const messageId = generateMessageId()
	const started = await f.log.append(f.lease, {
		type: 'message_started',
		turnId,
		iteration: 1,
		messageId,
	})
	await f.log.append(f.lease, {
		type: 'message_completed',
		turnId,
		iteration: 1,
		messageId,
		stopReason: 'cancelled',
		...(text === undefined
			? {}
			: { content: text, textParts: [{ id: 'part-1', phase, text }] as never }),
	})
	return { messageId, startedAt: Date.parse(started.record.ts) }
}

it('restores a stopped partial reply after its prompt with the stopped marker and journal clock, but never an empty one', async () => {
	const f = await fixture()
	try {
		const first = await begin(f.log, f.lease, 'First prompt')
		const stopped = await stoppedReply(f, first.turnId, 'Partial words')
		await finish(f.log, f.lease, first.turnId, 'cancelled')
		const second = await begin(f.log, f.lease, 'Second prompt')
		await stoppedReply(f, second.turnId, undefined)
		await finish(f.log, f.lease, second.turnId, 'cancelled')
		const result = await f.history()
		expect(result.messages.map((row) => [row.role, row.text])).toEqual([
			['user', 'First prompt'],
			['assistant', 'Partial words'],
			['user', 'Second prompt'],
		])
		expect(result.messages[1]).toEqual({
			messageId: stopped.messageId,
			role: 'assistant',
			text: 'Partial words',
			phase: 'final_answer',
			time: { at: stopped.startedAt, source: 'journal' },
			stopReason: 'cancelled',
		})
		expect(result.messages[0]).not.toHaveProperty('stopReason')
	} finally {
		await f.close()
	}
})

it('keeps work aligned across a stopped turn with tools followed by a normal turn', async () => {
	const f = await fixture()
	try {
		const first = await begin(f.log, f.lease, 'First prompt')
		const toolUseId = generateMessageId()
		await f.log.append(f.lease, {
			type: 'tool_executing',
			turnId: first.turnId,
			toolUseId,
			toolName: 'edit',
			input: {},
		})
		await f.log.append(f.lease, {
			type: 'tool_completed',
			turnId: first.turnId,
			toolUseId,
			toolName: 'edit',
			result: 'ok',
			isError: false,
			presentation: { kind: 'diff', before: 'a', after: 'b' },
		})
		const commentaryId = await answer(f.log, f.lease, first.turnId, 'Looking.')
		await stoppedReply(f, first.turnId, 'Cut off here')
		await finish(f.log, f.lease, first.turnId, 'cancelled')
		const second = await begin(f.log, f.lease, 'Second prompt')
		const answerId = await answer(f.log, f.lease, second.turnId, 'Done.')
		await finish(f.log, f.lease, second.turnId)
		const result = await f.history()
		expect(result.messages.map((row) => row.text)).toEqual([
			'First prompt',
			'Looking.',
			'Cut off here',
			'Second prompt',
			'Done.',
		])
		expect(result.work?.messages).toMatchObject([
			{ index: 0, messageId: first.userMessageId, turnId: first.turnId },
			{ index: 1, messageId: commentaryId, turnId: first.turnId },
			{ index: 3, messageId: second.userMessageId, turnId: second.turnId },
			{ index: 4, messageId: answerId, turnId: second.turnId },
		])
		expect(result.work?.turns).toMatchObject([
			{ turnId: first.turnId, status: 'cancelled' },
			{ turnId: second.turnId, status: 'completed' },
		])
		expect(result.work?.tools).toMatchObject([{ turnId: first.turnId, toolUseId }])
	} finally {
		await f.close()
	}
})

it('does not duplicate a committed reply or restore one that a later replacement superseded', async () => {
	const f = await fixture()
	try {
		const committed = await begin(f.log, f.lease, 'Committed prompt')
		const messageId = generateMessageId()
		await f.log.append(f.lease, {
			type: 'message_started',
			turnId: committed.turnId,
			iteration: 1,
			messageId,
		})
		await answer(f.log, f.lease, committed.turnId, 'Committed text', messageId)
		await f.log.append(f.lease, {
			type: 'message_completed',
			turnId: committed.turnId,
			iteration: 1,
			messageId,
			stopReason: 'cancelled',
			content: 'Committed text',
		})
		await finish(f.log, f.lease, committed.turnId, 'cancelled')
		const replaced = await begin(f.log, f.lease, 'Replaced prompt')
		const stopped = await stoppedReply(f, replaced.turnId, 'Original partial')
		await finish(f.log, f.lease, replaced.turnId, 'cancelled')
		const before = await f.history()
		expect(before.messages.map((row) => row.text)).toEqual([
			'Committed prompt',
			'Committed text',
			'Replaced prompt',
			'Original partial',
		])
		await f.log.append(f.lease, {
			type: 'message_replaced',
			targetMessageId: stopped.messageId,
			content: createAssistantMessage('Replacement'),
			reason: 'review',
		})
		const after = await f.history()
		expect(after.messages.map((row) => row.text)).not.toContain('Original partial')
		expect(after.messages.filter((row) => row.text === 'Committed text')).toHaveLength(1)
	} finally {
		await f.close()
	}
})

it('restores the label-only view a call saved, never its output', async () => {
	const f = await fixture()
	try {
		const { turnId } = await begin(f.log, f.lease)
		const toolUseId = generateMessageId()
		await f.log.append(f.lease, {
			type: 'tool_executing',
			turnId,
			toolUseId,
			toolName: 'bash',
			input: { command: 'ls' },
		})
		await f.log.append(f.lease, {
			type: 'tool_completed',
			turnId,
			toolUseId,
			toolName: 'bash',
			result: 'PRIVATE_RAW_OUTPUT',
			isError: false,
			savedPresentation: { kind: 'terminal', command: 'ls', output: '' },
			durationMs: 6000,
		})
		await answer(f.log, f.lease, turnId)
		await finish(f.log, f.lease, turnId)
		const result = await f.history()
		expect(result.work?.tools[0]?.presentation).toEqual({
			kind: 'terminal',
			command: 'ls',
			output: '',
		})
		expect(result.work?.tools[0]?.detailUnavailable).toBeUndefined()
		expect(JSON.stringify(result)).not.toContain('PRIVATE_RAW_OUTPUT')
	} finally {
		await f.close()
	}
})

it('keeps the saved label of a call whose output was truncated', async () => {
	const f = await fixture()
	try {
		const { turnId } = await begin(f.log, f.lease)
		const toolUseId = generateMessageId()
		await f.log.append(f.lease, {
			type: 'tool_executing',
			turnId,
			toolUseId,
			toolName: 'bash',
			input: { command: 'cat big.log' },
		})
		await f.log.append(f.lease, {
			type: 'tool_completed',
			turnId,
			toolUseId,
			toolName: 'bash',
			result: 'PRIVATE_RAW_OUTPUT',
			isError: false,
			outputTruncated: true,
			savedPresentation: { kind: 'terminal', command: 'cat big.log', output: '' },
			durationMs: 900,
		})
		await answer(f.log, f.lease, turnId)
		await finish(f.log, f.lease, turnId)
		const result = await f.history()
		expect(result.work?.tools[0]?.presentation).toEqual({
			kind: 'terminal',
			command: 'cat big.log',
			output: '',
		})
		expect(JSON.stringify(result)).not.toContain('PRIVATE_RAW_OUTPUT')
	} finally {
		await f.close()
	}
})

it('hands back what the turn changed and what checked it, in the terminal wording, from its outcome record', async () => {
	const f = await fixture()
	try {
		const failing = await begin(f.log, f.lease, 'Fix it.')
		await answer(f.log, f.lease, failing.turnId, 'Fixed.')
		await f.log.append(f.lease, {
			type: 'turn_outcome_recorded',
			ignorable: true,
			turnId: failing.turnId,
			outcome: {
				verdict: 'failing',
				basis: 'calls',
				changes: { total: 1, paths: ['slug.js'], outsideKnownTools: false },
				checks: [{ command: 'npm test', step: 1, result: 'failed', exitCode: 1 }],
			},
		} as never)
		await finish(f.log, f.lease, failing.turnId)
		const unread = await begin(f.log, f.lease, 'And this?')
		await answer(f.log, f.lease, unread.turnId, 'Done.')
		await f.log.append(f.lease, {
			type: 'turn_outcome_recorded',
			ignorable: true,
			turnId: unread.turnId,
			outcome: { verdict: 'checked', checks: 'not a record' },
		} as never)
		await finish(f.log, f.lease, unread.turnId)
		const result = await f.history()
		expect(result.work?.turns.map((turn) => turn.outcome)).toEqual([
			{ verdict: 'failing', line: 'Changed 1 file this turn · npm test failed', changed: 1 },
			undefined,
		])
	} finally {
		await f.close()
	}
})

it('starts a fresh turn from the journal without appending another user message', async () => {
	const send = vi.fn(async function* () {
		yield { kind: 'done', stopReason: 'end_turn' } as const
	})
	const model = {
		hasProvider: true,
		errorHint: null,
		mcpFailed: [],
		imageAttachmentsSupported: false,
		send,
		close: async () => {},
	}
	const f = await fixture({
		probe: async () => ({
			preferences: { version: 3, providers: [{ id: 'openai' }], subagents: { active: [] } },
			needsRepickReason: null,
			credentialGap: null,
			detected: [],
		}),
		resolveProjectContext: (ctx) => ctx,
		createSession: (async () => model) as unknown as AcpRuntimeDependencies['createSession'],
	})
	try {
		const turnId = generateTurnId()
		const userMessageId = generateMessageId()
		const prompt = 'Retry İstanbul 🐈 東京'
		await f.log.beginTurn(f.lease, {
			turnId,
			userMessageId,
			config: { model: 'fixture', timeoutMs: 0, tokenBudget: 0 },
		})
		await f.log.append(f.lease, {
			type: 'message',
			turnId,
			messageId: userMessageId,
			role: 'user',
			content: createUserMessage(prompt, [
				{ type: 'image', mediaType: 'image/png', data: 'aW1hZ2U=' },
			]),
		})
		await finish(f.log, f.lease, turnId, 'failed')

		const retry = () =>
			f.runtime.repeatFailedPrompt?.({
				sessionId: f.sessionId,
				cwd,
				prompt: '',
				onEvent: () => {},
				signal: new AbortController().signal,
				ask: async () => ({ kind: 'approve' }),
				filesystem: undefined,
				history: [],
			})
		await expect(retry()).rejects.toThrow('This model cannot receive images.')
		expect(send).not.toHaveBeenCalled()
		model.imageAttachmentsSupported = true
		await expect(retry()).resolves.toMatchObject({ stopReason: 'end_turn' })
		expect(send).toHaveBeenCalledWith(
			[],
			expect.objectContaining({
				typedInput: prompt,
				origin: { protocol: 'desktop', externalTurnId: `retry:${userMessageId}` },
			}),
		)
		const retriedTurnId = generateTurnId()
		await f.log.beginTurn(f.lease, {
			turnId: retriedTurnId,
			userMessageId: generateMessageId(),
			origin: { protocol: 'desktop', externalTurnId: `retry:${userMessageId}` },
			config: { model: 'fixture', timeoutMs: 0, tokenBudget: 0 },
		})
		await answer(f.log, f.lease, retriedTurnId)
		await finish(f.log, f.lease, retriedTurnId)
		const history = await f.history()
		expect(history.messages.filter((row) => row.role === 'user')).toHaveLength(1)
		expect(history.work?.turns.at(-1)).toMatchObject({
			turnId: retriedTurnId,
			userMessageId,
			repeated: true,
			status: 'completed',
		})
	} finally {
		await f.close()
	}
})
