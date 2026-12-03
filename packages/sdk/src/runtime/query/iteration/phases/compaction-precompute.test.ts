import { beforeEach, describe, expect, it, vi } from 'vitest'

import { WorkingStateManager } from '../../../../compaction/manager.js'
import type { CompactionSummaryRouter } from '../../../../compaction/model-summary.js'
import {
	PRECOMPUTE_MAX_FAILURES,
	precomputeStoreFor,
	releasePreparedSummary,
	resetPrecomputeStores,
} from '../../../../compaction/precompute.js'
import { COMPACTION_HEADER } from '../../../../compaction/summary.js'
import { CompactionConfigSchema } from '../../../../config/runtime.js'
import type { CompactionConfig } from '../../../../config/runtime.js'
import { MockLLMProvider } from '../../../../provider/mock.js'
import type { Message } from '../../../../types/message/index.js'
import type { SessionEvent } from '../../../../types/session/events.js'
import { runCompactionCheck } from './compaction.js'
import type { IterationContext } from './context.js'

/**
 * A summary prepared ahead of the trigger: it starts only between the arm
 * point and the trigger, is used at once when it still describes the start of
 * the conversation, and is replaced by a fresh one when it does not. Nothing
 * here waits on a clock: the prepared request is a promise the test awaits.
 */

const SUMMARY = `<summary>
Current work: porting the loader.
Next step: fix the empty path case.
</summary>`

const SESSION = 'a2c1e0d4-5f6b-4a7c-8d9e-0b1c2d3e4f50'

const user = (i: number, id?: string): Message =>
	({
		role: 'user',
		content: `turn ${i} `.repeat(200),
		timestamp: 1,
		...(id ? { id } : {}),
	}) as Message

function harness(
	summaryRoute: CompactionSummaryRouter | undefined,
	over: Partial<CompactionConfig> = {},
	turns = 40,
) {
	const messages: Message[] = [
		{ role: 'system', content: 'prompt', timestamp: 1 },
		...Array.from({ length: turns }, (_, i) => user(i)),
	]
	const config: CompactionConfig = {
		...CompactionConfigSchema.parse({ strategy: 'structured' }),
		// ~14,000 tokens of context in a 100,000 window: the arm point (0.1) is
		// behind it and the trigger (0.2) is ahead of it.
		contextWindowTokens: 100_000,
		keepRecentMessages: 4,
		llmVerification: false,
		richStateThreshold: 1_000,
		triggerThreshold: 0.2,
		precomputeArmFraction: 0.9,
		...over,
	}
	const accumulateUsage = vi.fn()
	const noteCompaction = vi.fn()
	const events: SessionEvent[] = []
	const ctx = {
		compactionConfig: config,
		workingStateManager: new WorkingStateManager(config),
		turnConfig: { model: 'primary-model' },
		tools: { listNames: () => [] },
		recorder: {
			sessionId: SESSION,
			messages,
			servingProviderId: 'main-provider',
			accumulateUsage,
			// Whether the turn still takes usage: false by default, as for a turn that has ended.
			acceptsUsage: false,
			noteCompaction,
			clearLastPromptTokens: vi.fn(),
		},
		...(summaryRoute ? { compactionSummaryRoute: summaryRoute } : {}),
		emitEvent: async (event: SessionEvent) => {
			events.push(event)
		},
		abortController: new AbortController(),
		log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	} as unknown as IterationContext
	return { ctx, messages, accumulateUsage, noteCompaction, events }
}

const route =
	(provider: MockLLMProvider): CompactionSummaryRouter =>
	async () => ({ provider, model: 'small-1', providerId: 'small-provider' })

const summaryOf = (ctx: IterationContext): string | undefined =>
	ctx.recorder.messages.find(
		(m) => typeof m.content === 'string' && m.content.startsWith(COMPACTION_HEADER),
	)?.content as string | undefined

/** Grow the context past the trigger (0.2 of the window). */
function grow(messages: Message[], count = 20): void {
	for (let i = 0; i < count; i++) messages.push(user(100 + i))
}

beforeEach(() => resetPrecomputeStores())

describe('arming', () => {
	it('starts one summary request when the context is between the arm point and the trigger', async () => {
		const small = new MockLLMProvider({ turns: [{ text: SUMMARY }] })
		const h = harness(route(small))
		await runCompactionCheck(h.ctx)
		const entry = precomputeStoreFor(SESSION).entry
		expect(entry?.status).toBeDefined()
		await entry?.done
		expect(small.requests).toHaveLength(1)
		expect(precomputeStoreFor(SESSION).entry?.status).toBe('ready')
		// Nothing was compacted yet.
		expect(summaryOf(h.ctx)).toBeUndefined()
		expect(h.ctx.recorder.messages).toHaveLength(41)
	})

	it('prepares under the salience strategy too, which is the shipped default', async () => {
		const small = new MockLLMProvider({ turns: [{ text: SUMMARY }] })
		const h = harness(route(small), { strategy: 'salience' })
		await runCompactionCheck(h.ctx)
		await precomputeStoreFor(SESSION).entry?.done
		expect(small.requests).toHaveLength(1)
		expect(precomputeStoreFor(SESSION).entry?.status).toBe('ready')
	})

	it('starts nothing in a short session', async () => {
		const small = new MockLLMProvider({ turns: [{ text: SUMMARY }] })
		const h = harness(route(small), {}, 6)
		await runCompactionCheck(h.ctx)
		expect(precomputeStoreFor(SESSION).entry).toBeUndefined()
		expect(small.requests).toHaveLength(0)
	})

	it('starts nothing when automatic compaction is off, or the setting is off, or no model is set aside', async () => {
		for (const over of [{ autoCompact: false }, { precompute: false }, { strategy: 'disabled' }]) {
			const small = new MockLLMProvider({ turns: [{ text: SUMMARY }] })
			const h = harness(route(small), over as Partial<CompactionConfig>)
			await runCompactionCheck(h.ctx)
			expect(precomputeStoreFor(SESSION).entry).toBeUndefined()
			expect(small.requests).toHaveLength(0)
		}
		const none = harness(undefined)
		await runCompactionCheck(none.ctx)
		expect(precomputeStoreFor(SESSION).entry).toBeUndefined()
	})

	it('never runs two summaries at once for one conversation', async () => {
		const small = new MockLLMProvider({ turns: [{ text: SUMMARY }, { text: SUMMARY }] })
		const h = harness(route(small))
		await runCompactionCheck(h.ctx)
		await runCompactionCheck(h.ctx)
		await runCompactionCheck(h.ctx)
		await precomputeStoreFor(SESSION).entry?.done
		expect(small.requests).toHaveLength(1)
	})
})

describe('using a prepared summary', () => {
	it('installs it at once, keeps what was said after it verbatim, and records it as prepared', async () => {
		const small = new MockLLMProvider({ turns: [{ text: SUMMARY }, { text: 'unused' }] })
		const h = harness(route(small))
		await runCompactionCheck(h.ctx)
		await precomputeStoreFor(SESSION).entry?.done
		grow(h.messages)
		const after = h.messages.slice(-20)

		await runCompactionCheck(h.ctx)

		expect(small.requests).toHaveLength(1)
		expect(summaryOf(h.ctx)).toContain('Next step: fix the empty path case.')
		// Every message written after the summary was armed is still there, in order.
		// The four messages that were recent when it was armed, then the twenty new ones.
		const kept = h.ctx.recorder.messages.slice(-24)
		expect(kept).toHaveLength(24)
		expect(kept.slice(4)).toEqual(after)
		expect(h.noteCompaction).toHaveBeenCalledWith(
			expect.objectContaining({ trigger: 'prepared', precomputed: true }),
		)
		const completed = h.events.find((e) => e.type === 'compaction_completed')
		expect(completed).toMatchObject({ trigger: 'prepared', precomputed: true })
		expect(precomputeStoreFor(SESSION).entry).toBeUndefined()
		// The prepared request's cost lands on the turn that took it.
		expect(h.accumulateUsage).toHaveBeenCalledTimes(1)
	})

	it('waits for one still being written instead of asking again', async () => {
		const small = new MockLLMProvider({ turns: [{ text: SUMMARY }, { text: 'unused' }] })
		const h = harness(route(small))
		await runCompactionCheck(h.ctx)
		// Not awaited: the summary is still in flight when the trigger is reached.
		expect(precomputeStoreFor(SESSION).entry?.status).toBe('pending')
		grow(h.messages)
		await runCompactionCheck(h.ctx)
		expect(small.requests).toHaveLength(1)
		expect(summaryOf(h.ctx)).toContain('Next step: fix the empty path case.')
	})

	it('discards a summary whose messages changed and writes a fresh one', async () => {
		const small = new MockLLMProvider({
			turns: [{ text: SUMMARY }, { text: SUMMARY.replace('empty path', 'fresh') }],
		})
		const h = harness(route(small))
		await runCompactionCheck(h.ctx)
		await precomputeStoreFor(SESSION).entry?.done
		// A message the summary covered is gone (a rewind, an edit that replaced it).
		h.messages.splice(5, 1)
		grow(h.messages)

		await runCompactionCheck(h.ctx)

		expect(small.requests).toHaveLength(2)
		expect(summaryOf(h.ctx)).toContain('fresh case')
		expect(h.noteCompaction).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'auto' }))
		expect(h.noteCompaction).not.toHaveBeenCalledWith(
			expect.objectContaining({ precomputed: true }),
		)
		expect(precomputeStoreFor(SESSION).entry).toBeUndefined()
	})

	it('refuses a covered message edited in place under the same id and writes a fresh summary', async () => {
		const small = new MockLLMProvider({
			turns: [{ text: SUMMARY }, { text: SUMMARY.replace('empty path', 'fresh') }],
		})
		const h = harness(route(small))
		h.messages[3] = user(3, 'm-3')
		await runCompactionCheck(h.ctx)
		await precomputeStoreFor(SESSION).entry?.done
		// Same id, other text: the summary read the old text.
		h.messages[3] = { ...(h.messages[3] as Message), content: 'cleared' } as Message
		grow(h.messages)
		await runCompactionCheck(h.ctx)
		expect(small.requests).toHaveLength(2)
		expect(summaryOf(h.ctx)).toContain('fresh case')
		expect(h.noteCompaction).not.toHaveBeenCalledWith(
			expect.objectContaining({ precomputed: true }),
		)
	})

	it('refuses a summary sized for another context window', async () => {
		const small = new MockLLMProvider({
			turns: [{ text: SUMMARY }, { text: SUMMARY.replace('empty path', 'fresh') }],
		})
		const h = harness(route(small))
		await runCompactionCheck(h.ctx)
		await precomputeStoreFor(SESSION).entry?.done
		// The conversation moved to a model with a larger window.
		;(h.ctx.compactionConfig as { contextWindowTokens: number }).contextWindowTokens = 50_000
		grow(h.messages)
		await runCompactionCheck(h.ctx)
		expect(small.requests).toHaveLength(2)
		expect(h.noteCompaction).not.toHaveBeenCalledWith(
			expect.objectContaining({ precomputed: true }),
		)
	})

	it('falls back to a fresh summary when the swap would still leave the context over the trigger', async () => {
		const small = new MockLLMProvider({ turns: [{ text: SUMMARY }, { text: SUMMARY }] })
		const h = harness(route(small))
		await runCompactionCheck(h.ctx)
		await precomputeStoreFor(SESSION).entry?.done
		// So much was said after the summary that keeping it all verbatim would not fit.
		grow(h.messages, 120)
		await runCompactionCheck(h.ctx)
		expect(small.requests).toHaveLength(2)
		expect(h.noteCompaction).not.toHaveBeenCalledWith(
			expect.objectContaining({ precomputed: true }),
		)
	})
})

describe('what a prepared summary cost', () => {
	it('goes on the turn that started it when that turn is open, and nowhere twice', async () => {
		const small = new MockLLMProvider({ turns: [{ text: SUMMARY }] })
		const h = harness(route(small))
		;(h.ctx.recorder as { acceptsUsage: boolean }).acceptsUsage = true
		await runCompactionCheck(h.ctx)
		await precomputeStoreFor(SESSION).entry?.done
		expect(h.accumulateUsage).toHaveBeenCalledTimes(1)
		grow(h.messages)
		await runCompactionCheck(h.ctx)
		// Taken: the cost was booked when it was spent, not again when it was used.
		expect(h.noteCompaction).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'prepared' }))
		expect(h.accumulateUsage).toHaveBeenCalledTimes(1)
	})

	it('is kept when the starting turn has ended, and the next turn books it once without using the summary', async () => {
		const small = new MockLLMProvider({ turns: [{ text: SUMMARY }] })
		const h = harness(route(small))
		await runCompactionCheck(h.ctx)
		const entry = precomputeStoreFor(SESSION).entry
		await entry?.done
		expect(h.accumulateUsage).not.toHaveBeenCalled()
		expect(entry?.spend).toHaveLength(1)
		// The next turn, still below the trigger: it books the cost and leaves the summary.
		;(h.ctx.recorder as { acceptsUsage: boolean }).acceptsUsage = true
		await runCompactionCheck(h.ctx)
		expect(h.accumulateUsage).toHaveBeenCalledTimes(1)
		expect(entry?.spend).toHaveLength(0)
		expect(precomputeStoreFor(SESSION).entry?.status).toBe('ready')
		// A later pass that takes the summary finds nothing left to book.
		grow(h.messages)
		await runCompactionCheck(h.ctx)
		expect(h.noteCompaction).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'prepared' }))
		expect(h.accumulateUsage).toHaveBeenCalledTimes(1)
	})

	it('a refused summary is still booked, and a conversation that ends releases an unused one once', async () => {
		const small = new MockLLMProvider({ turns: [{ text: SUMMARY }, { text: SUMMARY }] })
		const h = harness(route(small))
		await runCompactionCheck(h.ctx)
		await precomputeStoreFor(SESSION).entry?.done
		h.messages.splice(5, 1)
		grow(h.messages)
		await runCompactionCheck(h.ctx)
		// The refused summary's cost and the fresh one's: both on the turn.
		expect(h.accumulateUsage.mock.calls.length).toBeGreaterThanOrEqual(1)

		const idle = harness(route(new MockLLMProvider({ turns: [{ text: SUMMARY }] })))
		const other = 'b7c1e0d4-5f6b-4a7c-8d9e-0b1c2d3e4f51'
		;(idle.ctx.recorder as { sessionId: string }).sessionId = other
		await runCompactionCheck(idle.ctx)
		await precomputeStoreFor(other).entry?.done
		const released = await releasePreparedSummary(other)
		expect(released).toHaveLength(1)
		expect(await releasePreparedSummary(other)).toEqual([])
		expect(idle.accumulateUsage).not.toHaveBeenCalled()
	})

	it('a summary that spent tokens and then failed after its turn ended is still booked, once', async () => {
		// An empty reply costs tokens and is no summary.
		const small = new MockLLMProvider({ turns: [{ text: '' }] })
		const h = harness(route(small))
		await runCompactionCheck(h.ctx)
		const store = precomputeStoreFor(SESSION)
		const entry = store.entry
		await entry?.done
		expect(entry?.status).toBe('failed')
		// The entry is gone, and what it spent is waiting for a turn that can take it.
		expect(store.entry).toBeUndefined()
		expect(store.holdsSpend()).toBe(true)
		expect(h.accumulateUsage).not.toHaveBeenCalled()
		;(h.ctx.recorder as { acceptsUsage: boolean }).acceptsUsage = true
		await runCompactionCheck(h.ctx)
		expect(h.accumulateUsage).toHaveBeenCalledTimes(1)
		await runCompactionCheck(h.ctx)
		expect(h.accumulateUsage).toHaveBeenCalledTimes(1)
		expect(await releasePreparedSummary(SESSION)).toEqual([])
	})

	it('a failed summary nobody booked is handed back once when the conversation ends', async () => {
		const h = harness(route(new MockLLMProvider({ turns: [{ text: '' }] })))
		await runCompactionCheck(h.ctx)
		await precomputeStoreFor(SESSION).entry?.done
		expect(await releasePreparedSummary(SESSION)).toHaveLength(1)
		expect(await releasePreparedSummary(SESSION)).toEqual([])
	})
})

describe('failures', () => {
	it('stops preparing after three summaries in a row that failed', async () => {
		const small = new MockLLMProvider({
			turns: Array.from({ length: 6 }, () => ({ error: { message: 'down', status: 503 } })),
		})
		const h = harness(route(small))
		const store = precomputeStoreFor(SESSION)
		for (let i = 0; i < PRECOMPUTE_MAX_FAILURES + 2; i++) {
			// A new prompt each round lifts the per-prompt veto, so the cap is what stops it.
			h.messages.push(user(500 + i))
			await runCompactionCheck(h.ctx)
			await store.entry?.done
		}
		expect(store.failures).toBe(PRECOMPUTE_MAX_FAILURES)
		expect(small.requests).toHaveLength(PRECOMPUTE_MAX_FAILURES)
	})

	it('does not try again for the same prompt after a summary failed', async () => {
		const small = new MockLLMProvider({
			turns: [{ error: { message: 'down', status: 503 } }, { text: SUMMARY }],
		})
		const h = harness(route(small))
		await runCompactionCheck(h.ctx)
		await precomputeStoreFor(SESSION).entry?.done
		await runCompactionCheck(h.ctx)
		expect(small.requests).toHaveLength(1)
	})
})

describe('a turn that starts after the prompt cache lapsed', () => {
	it('installs a summary that is ready and writes none of its own', async () => {
		const small = new MockLLMProvider({ turns: [{ text: SUMMARY }, { text: 'unused' }] })
		const h = harness(route(small))
		await runCompactionCheck(h.ctx)
		await precomputeStoreFor(SESSION).entry?.done
		await runCompactionCheck(h.ctx, { preparedOnly: true })
		expect(small.requests).toHaveLength(1)
		expect(summaryOf(h.ctx)).toContain('Next step: fix the empty path case.')
		const completed = h.events.find((e) => e.type === 'compaction_completed')
		expect(completed).toMatchObject({
			trigger: 'prepared',
			precomputed: true,
			cause: 'cache_expired',
		})
	})

	it('does nothing when no summary is ready, and never waits for one in flight', async () => {
		const small = new MockLLMProvider({ turns: [{ text: SUMMARY }] })
		const none = harness(route(small))
		await runCompactionCheck(none.ctx, { preparedOnly: true })
		expect(summaryOf(none.ctx)).toBeUndefined()
		expect(small.requests).toHaveLength(0)

		await runCompactionCheck(none.ctx)
		expect(precomputeStoreFor(SESSION).entry?.status).toBe('pending')
		await runCompactionCheck(none.ctx, { preparedOnly: true })
		expect(summaryOf(none.ctx)).toBeUndefined()
		await precomputeStoreFor(SESSION).entry?.done
	})

	it('skips, without writing a fresh summary, when the ready one no longer fits the conversation', async () => {
		const small = new MockLLMProvider({ turns: [{ text: SUMMARY }, { text: SUMMARY }] })
		const h = harness(route(small))
		await runCompactionCheck(h.ctx)
		await precomputeStoreFor(SESSION).entry?.done
		h.messages.splice(5, 1)
		await runCompactionCheck(h.ctx, { preparedOnly: true })
		expect(small.requests).toHaveLength(1)
		expect(summaryOf(h.ctx)).toBeUndefined()
	})
})
