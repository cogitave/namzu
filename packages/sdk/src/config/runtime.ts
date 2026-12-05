import { z } from 'zod'
import { HOOK_TIMEOUT_MS } from '../constants/plugin/index.js'
import { SandboxConfigSchema } from '../types/sandbox/index.js'

export { SandboxConfigSchema }

export const TaskRouterConfigSchema = z
	.object({
		compaction: z.string().nullish(),
		summarization: z.string().nullish(),
		exploration: z.string().nullish(),
		coding: z.string().nullish(),
		verification: z.string().nullish(),
		planning: z.string().nullish(),
		default: z.string().nullish(),
	})
	.optional()

export const CompactionConfigSchema = z.object({
	/** Request-only exact duplicate observation masking. Enabled unless false; disabled strategy opts out too. */
	deduplicateObservations: z.boolean().optional(),
	/**
	 * `salience` is the default: every message scored without a model, the
	 * context held from half the window. `structured` is the previous
	 * default — positional retention, a pass only at the trigger — and one
	 * word away for a host that wants it back.
	 */
	strategy: z.enum(['structured', 'salience', 'sliding-window', 'disabled']).default('salience'),
	/**
	 * `salience` only: the fraction of the window at which the working-set
	 * pass starts evicting low-salience messages, well before
	 * `triggerThreshold` summarises. The context is held around here.
	 */
	softTarget: z.number().min(0).max(1).optional(),
	/**
	 * `salience` only: how far below `softTarget`, as a fraction of the
	 * window, a pass sheds. A pass still starts when the context reaches the
	 * soft target, but it then keeps shedding until the context is
	 * `softTargetHeadroom` of the window under it, so the next pass is needed
	 * only after that headroom has been used instead of on the next turn.
	 * Fewer passes, and the request is rewritten (a prompt cache's prefix
	 * broken) once per headroom instead of once per turn; the cost is that
	 * the context is held that much lower, so that much less history stays
	 * whole. The messages shed are the same ones in the same order, only
	 * earlier. Absent or `0`, the default, a pass sheds to the soft target
	 * and no further, exactly as before.
	 */
	softTargetHeadroom: z.number().min(0).max(1).optional(),
	/**
	 * Optional model context-window size (tokens) the compaction trigger
	 * measures the CURRENT window against. NO default: when omitted the
	 * trigger falls back to the turn-level cumulative `tokenBudget` exactly as
	 * before, so existing consumers are byte-identical. Hosts that keep
	 * `tokenBudget` unlimited (0) set this so compaction fires on
	 * window-pressure instead of being a silent no-op.
	 */
	contextWindowTokens: z.number().int().positive().optional(),
	/**
	 * Fraction of the context window at which older history is summarised.
	 *
	 * Absent, the trigger is derived from the window: the window less room for
	 * the reply (the model's output cap, at most 20,000 tokens) less a
	 * 13,000-token buffer, so 83.5% of a 200,000-token window and 96.7% of a
	 * 1,000,000-token one (see `resolveTriggerThreshold`). It used to default
	 * to a flat `0.7`; pass that to keep the earlier behaviour.
	 */
	triggerThreshold: z.number().min(0).max(1).optional(),
	/**
	 * `false` stops the pass the context size starts (summary trigger and the
	 * salience soft target). A pass a provider overflow forces, and a
	 * host-requested compaction, still run. Absent or `true` keeps automatic
	 * compaction on.
	 */
	autoCompact: z.boolean().optional(),
	/**
	 * Write the summary before it is needed. When the context nears the
	 * trigger and the host has a model set aside for summaries, one summary
	 * request starts in the background; at the trigger the pass installs it at
	 * once if the conversation it saw is still the start of this one, and makes
	 * a fresh summary when it is not. Nothing runs when automatic compaction is
	 * off, and a short session never reaches the arm point. Absent or `true` keeps it on; `false`
	 * keeps every summary to the moment it is needed.
	 */
	precompute: z.boolean().optional(),
	/**
	 * How far before the window is full the summary starts: the arm point is
	 * `1 - precomputeArmFraction` of the window (0.2 when absent, so 0.8 of it), or
	 * the trigger when that is lower. `0` arms only at the trigger, which is no
	 * head start.
	 */
	precomputeArmFraction: z.number().min(0).max(1).optional(),
	/** Optional automatic-summary window; capped to the actual model window. */
	autoCompactWindowTokens: z.number().int().positive().safe().optional(),
	/**
	 * Fraction the pass must get the context BELOW to be worth keeping.
	 *
	 * This is hysteresis, and without it compaction can thrash: a pass that
	 * only shaves the context from 0.72 to 0.71 of the window leaves the
	 * trigger armed, so the next iteration compacts again — paying a
	 * summarization call and busting the prompt-cache prefix each time, for
	 * nothing. A pass that cannot reach this level logs the shortfall and
	 * the turn continues rather than repeating a move that does not work.
	 *
	 * The field was declared and set by the shipped CLI but read by nothing;
	 * the choice was to implement it or delete it, and thrash is a real
	 * failure mode once the trigger actually fires.
	 */
	resetThreshold: z.number().min(0).max(1).default(0.4),
	/**
	 * Give up on automatic compaction when it stops working.
	 *
	 * Three failed passes in a row switch it off for the rest of the turn.
	 * Three compactions in a row, each followed by the window filling again
	 * within three iterations, stop the turn: the loop refills the context
	 * faster than a summary can empty it. Each is announced once, as a
	 * `compaction_failed` event.
	 *
	 * Off unless set. Without it a pass that sheds nothing is retried on every
	 * iteration, and a turn that refills the window is never stopped for it.
	 */
	circuitBreaker: z.boolean().optional(),
	keepRecentMessages: z.number().int().positive().default(4),
	/**
	 * Size the retained tail by TOKENS instead of by message count.
	 *
	 * A count cannot express what the tail costs. Four messages is four
	 * short turns or three short turns and a 200 KB tool result, and in the
	 * second case the tail alone can approach `resetThreshold` — the pass
	 * completes, reports it did not reach the threshold, leaves the trigger
	 * armed, and the next iteration pays another summarization call and
	 * busts the prompt-cache prefix again.
	 *
	 * Absent means the count is used, exactly as before. Set, it replaces
	 * only the NAIVE boundary; the safe-cut search that keeps a `tool_use`
	 * with its `tool_result` runs from there unchanged.
	 */
	keepRecentTokens: z.number().int().positive().optional(),

	/**
	 * Before summarizing destructively, clear the OUTPUT of old, large tool
	 * results in place.
	 *
	 * Compaction paraphrases the agent's own reasoning away — the decisions,
	 * the false starts it learned from, the exact wording of a plan. That is
	 * a heavy price for a context problem usually caused by something much
	 * dumber: a few enormous tool outputs the agent already read and moved
	 * past. Clearing those reclaims most of the same tokens while keeping
	 * every message verbatim, and it is safe where trimming is not, because
	 * nothing moves — the `tool_use` ↔ `tool_result` pairing is untouched by
	 * construction.
	 *
	 * If the clear gets the context back under `triggerThreshold`, the
	 * summarization pass is skipped entirely. Set `false` to go straight to
	 * summarization.
	 */
	clearToolResults: z.boolean().default(true),
	/**
	 * Record what each pass removes, as a `compaction_shed` event.
	 *
	 * On by default: without it the shed content exists nowhere afterwards
	 * — not in memory, not in `messages.json`, not in the transcript — and
	 * "what did the agent decide three compactions ago" is unanswerable.
	 *
	 * Off is for an operator with a transcript-size constraint, and it is a
	 * real trade: the transcript grows by roughly what the compaction saved
	 * in context, since the whole point is that the bodies are kept.
	 */
	recordShedHistory: z.boolean().default(true),
	/** Most recent tool results left alone — the agent is likely still using them. */
	keepRecentToolResults: z.number().min(0).default(3),
	/**
	 * Don't clear results smaller than this. Below it the placeholder is
	 * comparable in size to the output, so the churn buys nothing and costs
	 * the model a confusing hole in its history.
	 */
	minToolResultCharsToClear: z.number().min(0).default(1_000),
	/** Tools whose output is never cleared, by name. */
	preserveToolResultsFrom: z.array(z.string()).optional(),
	/**
	 * Before the first request of a turn, clear the old, large tool results
	 * when that saves at least `minSavedTokens` by the kernel's own estimate.
	 * Meant for a host that knows the provider's prompt cache has expired since
	 * the last request, when the whole prefix is paid for at full price anyway.
	 * Off when absent. Keeps the newest `keepRecentToolResults` results, errors,
	 * pinned (`retain`) messages and already cleared results, exactly as the
	 * in-turn clear does, and records the originals as a `compaction_shed` event.
	 */
	clearStaleToolResultsAtStart: z
		.object({
			minSavedTokens: z.number().int().positive(),
			keepRecentToolResults: z.number().int().min(0).optional(),
		})
		.optional(),

	maxToolResults: z.number().int().positive().default(30),
	maxListSize: z.number().int().positive().default(25),
	/**
	 * Entries pinned at the head of each capped list, never evicted.
	 *
	 * Eviction used to drop the OLDEST entry, so a long turn silently
	 * deleted the decision that set its approach while keeping the last
	 * twenty-five incidental notes. The early entries are the load-bearing
	 * ones and the recent ones are still in the un-compacted tail.
	 */
	keepFirstEntries: z.number().min(0).default(3),
	llmVerification: z.boolean().default(true),
	llmVerificationMaxTokens: z.number().int().positive().default(2048),
	/**
	 * Let the model the host names for it write the compaction summary.
	 * Default `true`, and it takes effect only where the host supplies a
	 * model; without one, or when its call fails, the summary is the extracted
	 * working state. Left optional so an existing config literal still
	 * type-checks.
	 */
	modelSummary: z.boolean().optional(),
	/** Longest model-written summary, in tokens. Default: 5% of the summary model's window, between 8,192 and 16,384. */
	modelSummaryMaxTokens: z.number().int().positive().optional(),
	/** Characters of transcript the summary model reads; when it is longer the oldest tool output and replies go first and every message the person typed stays. Default: 60% of the summary model's window left after its reply, between 24,000 and 800,000. */
	modelSummaryInputChars: z.number().int().positive().optional(),
	/** Characters of one tool result the summary model reads; a failed result and one among the newest messages keep twice as many. Default 4,000. */
	modelSummaryToolResultChars: z.number().int().positive().optional(),
	/** Longest the whole summary call may take, in milliseconds, however steadily it streams. Past it the extracted summary is used. Default 120,000. */
	modelSummaryTimeoutMs: z.number().int().positive().optional(),
	richStateThreshold: z.number().int().positive().default(15),
	convoTextBudget: z.number().int().positive().default(12_000),
	maxSentencesPerTurn: z.number().int().positive().default(5),
	maxCharsPerNote: z.number().int().positive().default(500),
	maxCharsPerRequirement: z.number().int().positive().default(300),
	maxCharsPerTask: z.number().int().positive().default(400),
})

export type CompactionConfig = z.infer<typeof CompactionConfigSchema>

export const AgentBusConfigSchema = z.object({
	enabled: z.boolean().default(false),
	lockTimeoutMs: z.number().int().positive().default(60_000),
	lockAcquireTimeoutMs: z.number().int().positive().default(5_000),
	maxLocksPerAgent: z.number().int().positive().default(10),
	breakerFailureThreshold: z.number().int().positive().default(5),
	breakerResetTimeoutMs: z.number().int().positive().default(30_000),
})

export type AgentBusConfig = z.infer<typeof AgentBusConfigSchema>

export const PromptCacheConfigSchema = z.object({
	enabled: z.boolean().default(true),
	strategy: z.enum(['auto', 'disabled']).default('auto'),
})

export const PluginRuntimeConfigSchema = z.object({
	enabled: z.boolean().default(false),
	autoDiscovery: z.boolean().default(true),
	allowedScopes: z.array(z.enum(['project', 'user'])).default(['project', 'user']),
	hookTimeoutMs: z.number().int().positive().default(HOOK_TIMEOUT_MS),
})

export type PluginRuntimeConfig = z.infer<typeof PluginRuntimeConfigSchema>

export const RuntimeConfigSchema = z.object({
	model: z.string().default('qwen/qwen3.6-plus:free'),
	temperature: z.number().min(0).max(2).default(0.3),
	tokenBudget: z.number().nonnegative().default(100_000),
	maxResponseTokens: z.number().int().positive().default(8192),
	timeoutMs: z.number().int().nonnegative().default(600_000),
	maxIterations: z.number().int().nonnegative().default(200),
	taskRouter: TaskRouterConfigSchema,
	compaction: CompactionConfigSchema.prefault({}),
	agentBus: AgentBusConfigSchema.optional(),
	plugins: PluginRuntimeConfigSchema.optional(),
	sandbox: SandboxConfigSchema.optional(),
})

export type RuntimeConfig = z.infer<typeof RuntimeConfigSchema>

export const RUNTIME_DEFAULTS: Readonly<RuntimeConfig> = RuntimeConfigSchema.parse({})
