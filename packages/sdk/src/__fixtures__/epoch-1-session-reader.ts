import { z } from 'zod'

/**
 * How the session log reader of the data epoch this tree started from reads a
 * line. Copied from `origin/main` at commit 0e3671f0adc6f98df67888f691956071bd2ad6b1
 * (`packages/sdk/src/types/session/records.ts`, `packages/sdk/src/session/log-hash.ts`
 * and `packages/sdk/src/types/message/index.ts`), before `compaction_measured`
 * existed. It is a fixture, not a copy to keep in step: it must keep saying
 * what that engine did, so a test can hold what this engine writes to it.
 *
 * - A known `type` is checked by its own strict schema. Only the one the
 *   `compaction` record is rebuilt here; every other known type is compared by
 *   name, because nothing else about its shape changed.
 * - An unknown `type` is read only when the line carries `ignorable: true`
 *   (`IgnorableRecordSchema`): the record stays in the hash chain and never moves
 *   a fold. Anything else on an unknown type is refused, and so is the whole log.
 */

/** Every `type` that engine's `SESSION_RECORD_TYPES` held. */
export const EPOCH_1_RECORD_TYPES: readonly string[] = [
	'tool_calls_admitted',
	'turn_started',
	'iteration_started',
	'approval_policy_changed',
	'request_envelope',
	'iteration_completed',
	'compaction_shed',
	'compaction_completed',
	'compaction_tool_results_cleared',
	'compaction_failed',
	'tool_executing',
	'hosted_tool',
	'provider_retry',
	'provider_fallback',
	'model_refusal',
	'tool_completed',
	'user_question_asked',
	'user_question_answered',
	'tool_review_requested',
	'tool_review_completed',
	'checkpoint_created',
	'turn_paused',
	'turn_resuming',
	'guardrail_triggered',
	'background_job_exited',
	'memory_consolidated',
	'memory_recalled',
	'turn_completed',
	'turn_failed',
	'capability_warning',
	'message_history_repaired',
	'token_usage_updated',
	'activity_created',
	'activity_updated',
	'plan_ready',
	'plan_approved',
	'plan_rejected',
	'plan_step_updated',
	'plan_completed',
	'plan_failed',
	'agent_pending',
	'agent_completed',
	'agent_failed',
	'agent_canceled',
	'task_created',
	'task_updated',
	'plugin_hook_executing',
	'plugin_hook_completed',
	'sandbox_created',
	'sandbox_exec',
	'sandbox_destroyed',
	'message_started',
	'reasoning_started',
	'reasoning_completed',
	'message_completed',
	'tool_input_started',
	'tool_input_completed',
	'child_session_spawned',
	'child_session_messaged',
	'child_session_idled',
	'session_started',
	'session_updated',
	'message',
	'message_replaced',
	'message_edited',
	'checkpoint_written',
	'checkpoint_pruned',
	'decision_requested',
	'decision_resolved',
	'decision_expired',
	'compaction',
	'child_session_ended',
	'audit',
	'budget_bound',
	'account_bound',
	'log_repaired',
	'turn_outcome_recorded',
	'child_outcome_recorded',
	'outcome_progress_written',
	'skill_hooks_attached',
]

/** Every `kind` that engine's `RUNTIME_CONTEXT_MESSAGE_KINDS` held. */
export const EPOCH_1_RUNTIME_CONTEXT_KINDS: readonly string[] = [
	'advisory',
	'answer-review',
	'auto-continuation',
	'channel-message',
	'hook-feedback',
	'host-observation',
	'job-exit',
	'limit-finalization',
	'peer-message',
	'peer-notice',
	'person-message',
	'progress-nudge',
	'reminder',
	'repeat-call',
	'refusal-retry',
	'steering',
	'step-context',
	'structured-output',
	'task-completion',
	'turn-context',
]

const count = z.number().int().nonnegative()
const positive = z.number().int().positive()
const text = z.string()

/**
 * That engine's `compaction` record: strict, a `trigger` of three values, and no
 * field beyond these. `summary` and `keptMessageIds` are loosened to their outer
 * shape; their contents are not what this branch changed.
 */
export const EPOCH_1_COMPACTION_RECORD = z
	.object({
		v: z.literal(1),
		id: text,
		sessionId: text,
		turnId: text.optional(),
		seq: positive,
		ts: text,
		prev: z.unknown(),
		prevText: z.unknown().optional(),
		gen: count,
		type: z.literal('compaction'),
		compactionId: text.min(1),
		strategy: text.min(1),
		trigger: z.enum(['auto', 'manual', 'idle']),
		replacesSeqRange: z.tuple([positive, positive]),
		summary: z.union([z.array(z.unknown()), z.object({}).passthrough()]),
		keptMessageIds: z.array(text),
		pinned: z.array(text).optional(),
		tokensBefore: count,
		tokensAfter: count,
	})
	.strict()

/** The verdict that engine reaches on one parsed log line. */
export function epoch1Reads(
	record: Record<string, unknown>,
): { ok: true } | { ok: false; why: string } {
	const type = record.type
	if (typeof type !== 'string') return { ok: false, why: 'no type' }
	if (type === 'compaction') {
		const parsed = EPOCH_1_COMPACTION_RECORD.safeParse(record)
		return parsed.success ? { ok: true } : { ok: false, why: parsed.error.message }
	}
	if (EPOCH_1_RECORD_TYPES.includes(type)) return { ok: true }
	// IgnorableRecordSchema: an unknown type flagged ignorable, passthrough.
	return record.ignorable === true
		? { ok: true }
		: { ok: false, why: `unknown record type ${type} without ignorable` }
}

/** That engine's `isRuntimeContextMessageSource` on the `kind`: a source of an unknown kind is refused. */
export function epoch1ReadsMessageSource(source: unknown): boolean {
	if (source === undefined) return true
	if (typeof source !== 'object' || source === null) return false
	const candidate = source as { type?: unknown; kind?: unknown }
	if (candidate.type !== 'runtime-context') return true
	return (
		typeof candidate.kind === 'string' && EPOCH_1_RUNTIME_CONTEXT_KINDS.includes(candidate.kind)
	)
}
