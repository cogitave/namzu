import { describe, expect, it, vi } from 'vitest'
import { WorkingStateManager } from '../../../../compaction/manager.js'
import { CompactionConfigSchema } from '../../../../config/runtime.js'
import { MockLLMProvider } from '../../../../provider/mock.js'
import type { Message } from '../../../../types/message/index.js'
import type { PluginHookEvent } from '../../../../types/plugin/index.js'
import { NOOP_LOGGER } from '../../../../utils/log/create-logger.js'
import { runCompactionCheck } from './compaction.js'
import type { IterationContext } from './context.js'

/**
 * A host that turns automatic compaction off still gets the pass a provider
 * overflow forces; only the pass the context size starts is withheld.
 */

const WINDOW = 128_000

/** A history with nothing the salience pass could shed: short turns, no tool results. */
function quietHistory(): Message[] {
	return [
		{ role: 'user', content: 'start' },
		{ role: 'assistant', content: 'ok' },
		{ role: 'user', content: 'again' },
		{ role: 'assistant', content: 'ok' },
	]
}

function context(
	messages: Message[],
	promptTokens: number,
	strategy: 'structured' | 'salience',
	providerAutoCompactLimit?: number,
	extra: Record<string, unknown> = {},
) {
	const config = CompactionConfigSchema.parse({
		strategy,
		resetThreshold: 0.4,
		keepRecentMessages: 2,
		clearToolResults: true,
		keepRecentToolResults: 1,
		minToolResultCharsToClear: 1_000,
		softTargetHeadroom: 0.05,
		llmVerification: false,
		...extra,
	})
	const manager = new WorkingStateManager(config)
	manager.setTask('keep going')
	const events: PluginHookEvent[] = []
	const provider = new MockLLMProvider({ turns: [{ text: '- a summary' }] })
	const ctx = {
		turnConfig: { model: 'gpt-6.2-sol', tokenBudget: 0 },
		compactionConfig: config,
		workingStateManager: manager,
		provider,
		// The window is the provider's own statement, so the table is not what is measured.
		providerContextWindow: WINDOW,
		...(providerAutoCompactLimit !== undefined ? { providerAutoCompactLimit } : {}),
		tools: { toLLMTools: () => [] },
		log: NOOP_LOGGER,
		abortController: new AbortController(),
		pluginManager: {
			executeHooks: vi.fn(async (event: PluginHookEvent) => {
				events.push(event)
				return []
			}),
		},
		recorder: {
			id: '38adc63f-8628-4f78-8554-036c8d7a57a0',
			sessionId: 's',
			turnId: 't',
			currentIteration: 1,
			messages,
			lastPromptTokens: promptTokens,
			lastPromptMessageCount: messages.length,
			clearLastPromptTokens: vi.fn(),
			accumulateUsage: vi.fn(),
		},
		emitEvent: async () => {},
	} as unknown as IterationContext
	return { ctx, events }
}

async function started(
	history: Message[],
	promptTokens: number,
	extra: Record<string, unknown>,
	force = false,
) {
	const { ctx, events } = context(history, promptTokens, 'structured', undefined, extra)
	await runCompactionCheck(ctx, force ? { force: true } : undefined)
	return events.includes('pre_compact')
}

describe('autoCompact: false', () => {
	it('starts no pass from the context size, however full', async () => {
		expect(await started(quietHistory(), 120_000, { autoCompact: false })).toBe(false)
	})

	it('still runs when autoCompact is true or absent', async () => {
		expect(await started(quietHistory(), 120_000, {})).toBe(true)
		expect(await started(quietHistory(), 120_000, { autoCompact: true })).toBe(true)
	})

	it('still runs the pass a provider overflow forces', async () => {
		expect(await started(quietHistory(), 120_000, { autoCompact: false }, true)).toBe(true)
	})
})
