import {
	AdvisorRegistry,
	AdvisoryContext,
	AdvisoryExecutor,
	TriggerEvaluator,
	assertBudgetEnforceable,
} from '../../advisory/index.js'
import { AuthorizationGate } from '../../authorization/gate.js'
import { SkillGrantSet } from '../../authorization/skill-grant.js'
import type { ConsolidationScreen } from '../../compaction/consolidation.js'
import { repairToolMessageHistory, toolHistoryRepairChanged } from '../../compaction/dangling.js'
import { extractFromUserMessage } from '../../compaction/extractor.js'
import { WorkingStateManager } from '../../compaction/manager.js'
import type { CompactionSummaryRouter } from '../../compaction/model-summary.js'
import type { ContextReducer } from '../../compaction/reducer.js'
import { serializeState as serializeWorkingState } from '../../compaction/serializer.js'
import { restoreWorkingState, snapshotWorkingState } from '../../compaction/wire.js'
import { type CompactionConfig, CompactionConfigSchema } from '../../config/runtime.js'
import { childSessionLog } from '../../manager/agent/child-session.js'
import { type TurnRecorder, recordedTurnStart } from '../../manager/session/turn-recorder.js'
import { frameOperatorHookContext } from '../../plugin/hook-context.js'
import { PromptContributionRegistry } from '../../prompt/contributions.js'
import { modelReadsImages, resolveProviderCapabilities } from '../../provider/capabilities.js'
import type { ProviderChainMember } from '../../provider/fallback.js'
import { withStreamIdleTimeout } from '../../provider/idle-timeout.js'
import type { ProviderRetryConfig } from '../../provider/retry.js'
import { withTokenBudget } from '../../provider/token-budget.js'
// The session → turn surface QueryParams and query() are frozen against.
import type { SessionPaths } from '../../session/paths.js'
import type { SessionTokenBudget, SessionTokenBudgetStore } from '../../store/budget/index.js'
import type { SessionCheckpointStore } from '../../store/checkpoint/index.js'
import { DiskSessionLog } from '../../store/session-log/index.js'
import type { SessionLease, SessionLog } from '../../store/session-log/index.js'
import {
	GENAI,
	NAMZU,
	agentTurnSpanName,
	parentContext,
	serializeSpan,
} from '../../telemetry/attributes.js'
import { agentRunAttributes } from '../../telemetry/genai.js'
import { getTracer } from '../../telemetry/runtime-accessors.js'
import { buildAdvisoryTools } from '../../tools/advisory/index.js'
import { SearchToolsTool } from '../../tools/builtins/search-tools.js'
import { createStructuredOutputTool } from '../../tools/builtins/structuredOutput.js'
import {
	HAND_BACK_GUIDANCE,
	HAND_BACK_GUIDANCE_CONTRIBUTION_ID,
	HAND_BACK_TOOL_NAME,
	buildHandBackTool,
} from '../../tools/hand-back/index.js'
import { buildTaskTools } from '../../tools/task/index.js'
import { ToolManager } from '../../toolsets/manager.js'
import { toolset } from '../../toolsets/toolset.js'
import { type Toolset, toolsetIsReady } from '../../toolsets/types.js'
import { deferred } from '../../toolsets/wrappers.js'
import type { AdvisoryConfig } from '../../types/advisory/index.js'
import type { AgentRuntimeContext, RuntimeToolOverrides } from '../../types/agent/base.js'
import type { AgentContextLevel } from '../../types/agent/factory.js'
import type { WorkingMemoryProvider } from '../../types/agent/working-memory.js'
import type { AuthorizationGateConfig } from '../../types/authorization/index.js'
import { isTerminalStatus } from '../../types/common/index.js'
import { NamzuError } from '../../types/errors/index.js'
import type { InputGuardrailSpec, OutputGuardrailSpec } from '../../types/guardrail/index.js'
import {
	type HITLResumeDecision,
	type ResumeHandler,
	autoApproveHandler,
} from '../../types/hitl/index.js'
import type { CheckpointId, MessageId, SessionId, TenantId } from '../../types/ids/index.js'
import type { InvocationState } from '../../types/invocation/index.js'
import type { MemoryStore } from '../../types/memory/index.js'
import type { DurableInboundSource } from '../../types/message/inbound-delivery.js'
import {
	type AssistantMessage,
	type Message,
	createSystemMessage,
	lastPromptText,
} from '../../types/message/index.js'
import type { AgentPersona } from '../../types/persona/index.js'
import type { LLMProvider } from '../../types/provider/index.js'
import type { TaskRouterConfig } from '../../types/router/index.js'
import type { Sandbox, SandboxProvider } from '../../types/sandbox/index.js'
import type { ReviewAnswer } from '../../types/session/answer-review.js'
import type { ProjectId, TopicId } from '../../types/session/ids.js'
import type {
	BeforeStep,
	PrepareStepChain,
	StepResult,
	StopCondition,
} from '../../types/session/index.js'
import {
	type Origin,
	type SessionEvent,
	type SessionEventListener,
	type SessionLogCursor,
	type SessionLogReplay,
	type Turn,
	type TurnConfig,
	type TurnForkOrigin,
	type TurnId,
	isTurnInProgressError,
} from '../../types/session/index.js'
import type { PromoteMemory } from '../../types/session/memory-promotion.js'
import type { Skill } from '../../types/skills/index.js'
import type { StructuredOutputConfig } from '../../types/structured-output/index.js'
import type { TaskStore } from '../../types/task/index.js'
import type { ToolDefinition, ToolTierConfig } from '../../types/tool/index.js'
import type { RepairToolCall } from '../../types/tool/repair.js'
import type { BackoffPolicy } from '../../utils/backoff.js'
import type { ModelPricing } from '../../utils/cost.js'
import { toErrorMessage } from '../../utils/error.js'
import { errorAttributes } from '../../utils/log/exception.js'
import type { Logger } from '../../utils/logger.js'
import { NAMZU_SCRATCH_ENV, ensureScratchpadDirectory, scratchpadAlias } from '../../utils/temp.js'
import { AwaitedJobs } from '../jobs/awaited-jobs.js'
import type { BackgroundJobRegistry } from '../jobs/registry.js'
import { catchUpFromCursor, settlePreStartCancellation } from './cancelled-before-start.js'
import { CheckpointManager, findPendingCheckpoint } from './checkpoint.js'
import {
	type DeferredSandbox,
	type SandboxAcquireMode,
	type SandboxAcquisitionStop,
	SandboxAcquisitionStopped,
	createDeferredSandbox,
} from './deferred-sandbox.js'
import { DetachedCalls } from './detached-calls.js'
import type { EventTranslator } from './events.js'
import { finalizeTurn } from './finalize-turn.js'
import { GuardCoordinator } from './guard.js'
import { runInputGuardrails } from './guardrails.js'
import { IterationOrchestrator } from './iteration/index.js'
import { isCompactionMessage } from './iteration/phases/compaction.js'
import { isWorkingMemoryMessage } from './iteration/phases/working-memory.js'
import { applyLifecycleHookResults } from './plugin-hooks.js'
import {
	type SelectedResumeState,
	prepareTurn,
	projectStateBearingHistory,
	resolveProviderContextWindow,
	selectedResumeStates,
} from './prepare-turn.js'
import type { ProjectInstructionContext } from './project-instructions.js'
import type { PromptCache } from './prompt-cache.js'
import { PromptBuilder } from './prompt.js'
import type { PromptSegments } from './prompt.js'
import { PendingAnswers, QuestionParkBinding } from './question-park.js'
import { releaseTurnResources } from './release-turn.js'
import { RepeatCallTracker } from './repeat-call.js'
import { ResultAssembler } from './result.js'
import {
	type PendingResumePlan,
	answersParkOf,
	applyPendingResume,
	interruptedToolCalls,
	planCrashResume,
	planPendingResume,
	recoverCompletedCalls,
	supersededByRecovery,
} from './resume-pending.js'
import { acquireSandbox } from './sandbox-lifecycle.js'
import {
	SteeringBinding,
	type SteeringChannel,
	formatJobExitNotice,
	formatMonitorEnd,
	formatMonitorEvent,
	isOperatorUserMessage,
} from './steering.js'
import { ToolGrantSet } from './tool-grants.js'
import { createToolPause } from './tool-pause.js'
import { ToolingBootstrap } from './tooling.js'

export interface QueryParams {
	/** Share observations across turns of one conversation and filesystem; otherwise run-local. */
	fileReadTracker?: import('../../types/tool/index.js').FileReadTracker
	/** The `code_analysis` tool's index; see `ToolContext.codeAnalysis`. Absent: the tool is not offered. */
	codeAnalysis?: import('../../types/code-analysis/index.js').CodeAnalysisProvider
	/** One ledger shared with the task scheduler and descendant child sessions, keyed by (rootSessionId, rootTurnId). */
	budget?: SessionTokenBudget
	/**
	 * Where root-turn ledgers are kept (`<root-session-id>/budgets/<root-turn-id>.json`).
	 * Absent: beside the session under {@link QueryParams.paths}, or in memory
	 * for an in-memory {@link QueryParams.sessionLog}.
	 */
	tokenBudgetStore?: SessionTokenBudgetStore
	/**
	 * Notice when the model issues the identical tool call repeatedly, and
	 * say so on the next `tool_result`. Defaults on.
	 *
	 * `false` removes the tracker entirely rather than gating a branch, so
	 * an opted-out run produces byte-identical messages to one from before
	 * this existed.
	 */
	repeatCallAdvisory?: boolean

	/**
	 * Tool names this turn may not use, subtracted from its effective list.
	 * See {@link import('../../types/agent/base.js').BaseAgentConfig.deniedTools}.
	 */
	deniedTools?: readonly string[]

	systemPrompt?: string
	persona?: AgentPersona
	skills?: Skill[]
	basePrompt?: string
	provider: LLMProvider
	/**
	 * Transient-failure policy for model calls. A single 429 or 503 used to
	 * terminate a turn outright — no driver in the estate retries. Defaults
	 * to {@link DEFAULT_PROVIDER_RETRY}; pass `false` to opt out (e.g. when
	 * the host already wraps the provider with its own policy).
	 *
	 * Only failures that happen BEFORE the first content chunk are retried;
	 * see `withProviderRetry`.
	 */
	retry?: Partial<ProviderRetryConfig> | false

	/**
	 * Members to fall over to, in order, when {@link provider} cannot serve.
	 *
	 * Absent means what it always meant: one provider, no failover. Each member
	 * is tried at most once per call and the chain never rewinds, so the scope
	 * of a swap is this `query()` — for a host whose call is one user turn, that
	 * is turn scope with no reset to forget. See `withProviderFallback`.
	 *
	 * Two things this does NOT do, both deliberate. Capabilities are negotiated
	 * once against {@link provider}, so a member that declares less will be sent
	 * a request shaped for the head — refuse a disagreeing chain before you
	 * build one. And a fallback loses the prompt cache: the replacement provider
	 * has never seen this conversation, so the turn re-reads its whole context
	 * at full price.
	 */
	fallbackProviders?: readonly ProviderChainMember[]

	/**
	 * Durability for questions raised by a tool that closed over its
	 * binding before the turn existed.
	 *
	 * The built-in `ask_user_question` is built with the agent's tool
	 * registry, so only whoever builds the tools can hand it one — that is
	 * what lets a single tool instance be durable inside a turn and inert
	 * outside one. Without it, THAT tool's park is only a suspended
	 * `await`: kill the process while somebody is looking at the card and
	 * the answer can never be applied.
	 *
	 * Not required for `ToolContext.requestPause`. The turn builds that
	 * seam per call and binds its own recorder when none is passed, so a
	 * pause raised from a host-authored tool is durable on every surface
	 * rather than only on the one agent class that supplies this.
	 */
	questionParks?: QuestionParkBinding

	/**
	 * Channel a host uses to hand guidance to the running turn.
	 *
	 * Optional and additive: absent leaves the loop byte-identical. Present,
	 * anything queued during a tool batch is appended to that batch's last
	 * tool result — the only slot a provider will accept text in mid-batch,
	 * and the one the model already reads for tool outcomes.
	 */
	steering?: SteeringChannel

	/**
	 * The registry a re-entered `ask_user_question` reads its answer from.
	 *
	 * Same shape, same reason and same limit as {@link questionParks}: it
	 * exists for a tool that closed over the instance before the turn did,
	 * and without it a resumed turn re-asks that tool's question. A pause
	 * from `ToolContext.requestPause` needs none, because the turn fills
	 * its own on the resume path.
	 */
	pendingAnswers?: PendingAnswers

	/** Default per-tool execution deadline. See {@link ToolDefinition.timeoutMs}. */
	toolTimeoutMs?: number
	/**
	 * Where background jobs this turn starts are held, and killed.
	 *
	 * Host-owned so it can outlive one turn — a registry built per turn could
	 * never be the thing that kills a turn's jobs when the turn is already
	 * gone. This turn's jobs are torn down in the `finally` below; another
	 * run's are untouched. The registry launches host processes, so a turn
	 * that also supplies a {@link sandboxProvider} does not expose it to tools:
	 * background execution is refused rather than silently bypassing the sandbox.
	 */
	backgroundJobs?: BackgroundJobRegistry
	/**
	 * Which owner the turn's background jobs belong to. Absent, the turn id:
	 * jobs are stopped when the turn ends. A host that wants a job to
	 * outlive the turn that started it — a dev server started in one turn
	 * and read in the next — passes its session id here and calls
	 * `backgroundJobs.killOwner(sessionId)` when the session ends; the turn
	 * then stops nothing at its end and still tells the model when a job
	 * finishes.
	 */
	backgroundJobOwner?: string
	/**
	 * Whether a command that runs past its timeout is kept as a background job
	 * instead of killed. The default, when `backgroundJobs` is given, is to keep
	 * it. See `BaseAgentConfig.backgroundJobAdoptOnTimeout`.
	 */
	backgroundJobAdoptOnTimeout?: boolean
	/**
	 * Called with job ids only when their exit notices enter model context:
	 * a tool result or a recorded job-exit message. An exit event alone does not
	 * mean the model saw it. A host can carry unacknowledged exits to its next turn.
	 */
	onJobNoticeDelivered?: (jobIds: readonly string[]) => void
	/**
	 * Called with monitor event ids only when their text enters model context:
	 * a tool result or a recorded runtime message. A `monitor_event` alone does
	 * not mean the model saw it, so a host that wakes an idle session for
	 * events must not treat one as delivered until this says so. The end of a
	 * monitor is acknowledged through {@link onJobNoticeDelivered}, with its
	 * job id, as any job's exit is.
	 */
	onMonitorEventsDelivered?: (eventIds: readonly string[]) => void
	/**
	 * The longest a monitor started in this turn may live, in milliseconds.
	 * Absent, the SDK ceiling (30 minutes). A host lowers it where nobody will
	 * be around for the rest, such as a single-shot run. Larger requests are
	 * clamped to it without an error.
	 */
	monitorTimeoutCapMs?: number
	/**
	 * Told, once and awaited, when a shell command of this turn leaves the
	 * session's next shell command in a different folder (see
	 * `ToolContext.workingDirectoryChanged`). A host fires `cwd_changed` here.
	 */
	onWorkingDirectoryChange?: (change: {
		readonly from: string
		readonly to: string
	}) => Promise<void> | void

	/**
	 * What else goes in this turn's prompt.
	 *
	 * `static` and `dynamic` contributions reach the system prompt through
	 * `PromptBuilder`; `turn` contributions reach the ephemeral trailing
	 * message once per iteration. A host registers once and the placement
	 * decides where it lands.
	 */
	promptContributions?: import('../../prompt/contributions.js').PromptContributionRegistry

	/**
	 * Where the `skill` tool loads from.
	 *
	 * Separate from `skills`, which is the LIST that goes in the prompt
	 * manifest. A turn can have the manifest without the tool — that is what
	 * every turn did before the tool existed — and the two are wired
	 * independently on purpose: a host may want the guidance visible without
	 * granting a way to pull bodies in mid-run.
	 */
	skillRegistry?: import('../../types/tool/index.js').SkillRegistryRef

	/**
	 * Where a message's stored attachments are resolved from.
	 *
	 * Absent is fine for every turn whose attachments are inline, which is
	 * every turn that existed before this. A message carrying a ref with no
	 * store REFUSES rather than dropping the attachment.
	 */
	attachmentStore?: import('../../store/attachment/index.js').AttachmentStore
	/**
	 * Maximum wall-clock time for resolving the turn's stored attachments.
	 * Defaults to one minute; `0` retains the prior unbounded wait.
	 */
	attachmentResolveTimeoutMs?: number

	/**
	 * How this turn reaches the web.
	 *
	 * `fetch` and `search` are independent, and this kernel ships only the
	 * first — see `connector/web` for why choosing a search backend here
	 * would choose it for every consumer.
	 */
	web?: import('../../types/tool/index.js').ToolContext['web']

	/**
	 * Wait between in-loop retries of a failed tool call, with full jitter.
	 * Defaults to {@link DEFAULT_TOOL_RETRY_BACKOFF}.
	 *
	 * Only reached by a tool that opted into retrying
	 * ({@link ToolDefinition.maxRetries}) or a `post_tool_use` hook that asked
	 * for one. Set `initialDelayMs: 0` for the retry-immediately behaviour
	 * this loop had before it had any backoff at all.
	 */
	toolRetryBackoff?: Partial<BackoffPolicy>

	/** Max concurrently-executing concurrency-safe tools in one batch. */
	maxToolConcurrency?: number
	/** Per-turn cumulative tool attempt limit, including nested calls and retries. Unset is unlimited. Re-supply on resume; durable reservations are never refunded. */
	maxToolCalls?: number
	/**
	 * How many times in a row the loop nudges the model to carry on after a
	 * reply was cut off at its output limit, before the turn stops with an
	 * error naming the limit. The count restarts after any call that finishes
	 * on its own.
	 *
	 * Unset keeps the earlier behaviour: nudge every time, bounded only by
	 * `maxIterations`. Opt-in because a cap is a stop a host did not have
	 * before; `0` stops at the first cut-off.
	 */
	maxOutputContinuations?: number
	/**
	 * What the turn does when the model declines to answer (its provider
	 * finished the reply as a refusal or a safety block).
	 *
	 * `'auto'` (the default) re-runs the refused request once on another model
	 * of the same provider (the one the provider recommends, or the one its
	 * own fallback order names) and keeps that model for the rest of the turn;
	 * a `model_refusal` event names the swap so a host can keep it for later
	 * turns. `'off'` never changes the model: the turn tries once more on the
	 * same model only when the refused reply had partial output, and otherwise
	 * settles with stop reason `'refused'`. A refused reply is never added to
	 * the history sent next.
	 */
	refusalFallback?: 'auto' | 'off'

	/**
	 * Recorded-context keys (see `RecordedContextItem.key`) to leave out of the
	 * request when the provider refuses it. On a refusal, before any model
	 * fallback, the loop re-runs the step once with every entry filed under one
	 * of these keys left out of the request. The history itself is not changed,
	 * so nothing is lost for a later turn. The refused request is announced by a
	 * `model_refusal` event with `outcome: 'withheld'`, and the steps that
	 * follow, in this turn, see the keys in `PrepareStepContext.withheldKeys` so
	 * a stage can stop adding what was just set aside. When the entries are
	 * recalled memories the event carries their ids. A refusal of the retry
	 * falls through to `refusalFallback` unchanged. Nothing happens when the
	 * request carried no entry under a listed key. Absent means none.
	 */
	withholdOnRefusal?: readonly string[]

	/**
	 * Recorded-context keys to leave out of every request of this turn from the
	 * first one, for a host that remembers an earlier `outcome: 'withheld'`
	 * refusal and does not want the next turn refused again. History is not
	 * changed. Seen by stages as `PrepareStepContext.withheldKeys`.
	 */
	withheldKeys?: readonly string[]

	/**
	 * Model-visible size cap for a single tool result. Over-budget output is
	 * spilled to the turn directory and replaced with a head+tail preview
	 * naming the path, so nothing is lost and tokens are paid only if the
	 * agent decides the rest is worth re-reading. Set `0` to disable.
	 */
	maxToolOutputChars?: number
	/**
	 * Cap on the COMBINED model-visible text of every tool result one assistant
	 * message produced. Defaults to {@link DEFAULT_MAX_TOOL_OUTPUT_CHARS_PER_MESSAGE}
	 * (200,000 characters); `0` disables it. When a batch exceeds it, the
	 * largest results are replaced, largest first, by a short preview that
	 * names where the full text was kept, until the batch fits. The
	 * replacement is written into the result before it reaches the history, so
	 * it never changes afterwards and the prompt-cache prefix stays stable.
	 * Tools that bound their own output (`selfLimitingOutput`) are never
	 * replaced.
	 */
	maxToolOutputCharsPerMessage?: number
	/**
	 * Screens to run against every tool result. The turn builds its manager
	 * from `toolsets` and gives it this policy.
	 *
	 * Absent installs {@link DEFAULT_TOOL_RESULT_GUARDRAILS}; an empty array
	 * installs none, which is how a caller turns the default off.
	 */
	toolResultGuardrails?: readonly import('../../types/guardrail/index.js').ToolResultGuardrailSpec[]
	/**
	 * Tier labels/guidance for the `ToolManager` this turn builds. Absent
	 * means no tier legend and no `[label]` prefix on any tool's description
	 * — the same as before this existed. A tier is still a static
	 * `defineTool` field; this only configures how the manager renders it.
	 */
	tierConfig?: ToolTierConfig
	/**
	 * Smaller preview for text that exceeded maxToolOutputChars, after its full
	 * host output and integrity manifest have been saved. Unset/0 keeps the old
	 * preview size. Does not change the spill threshold, rich blocks or ordinary
	 * results. A failed spill/manifest or a cap too small for its recovery path
	 * retains the ordinary output budget. Re-supply on resume.
	 */
	retainedToolPreviewChars?: number

	/**
	 * Cap on the RICH channel of a single tool result, in base64 characters.
	 * `0` or absent disables it. Separate from {@link maxToolOutputChars}:
	 * that one bounds characters the model reads, this one bounds the image
	 * payload beside them, which no text budget ever touched.
	 */
	maxToolContentBytes?: number

	/**
	 * Last chance to fix a tool call the model got wrong, before the error
	 * reaches it.
	 *
	 * A malformed call costs a full round trip otherwise: the error goes
	 * back as a `tool_result`, the model re-reads the entire context, and
	 * issues a second inference to add a missing brace. A host that can
	 * repair the arguments locally — a cheap model handed the schema, or
	 * plain string surgery — turns that into nothing.
	 *
	 * See {@link RepairToolCall}. Declining is normal and cheap: the
	 * original error simply proceeds to the model as before.
	 */
	repairToolCall?: RepairToolCall

	/**
	 * Programmable halt condition, evaluated after each step's tools have
	 * run so a predicate can see what they returned.
	 *
	 * Before this the only halt was `GuardCoordinator`, which sees four
	 * numeric budgets and never the messages — so a terminal
	 * `submit_answer` tool could not end a turn, and the model had to be
	 * prompt-begged to stop with `maxIterations: 200` as the only backstop.
	 *
	 * Helpers: `stepCountIs`, `hasToolCall`, `anyOf`.
	 */
	stopWhen?: StopCondition

	/**
	 * Judge the answer the turn is about to settle with, and hand it back
	 * with feedback when it is not good enough.
	 *
	 * `stopWhen` is only consulted after tools have run, so there was no
	 * seam at the point the model stops calling them: the turn finalized
	 * with whatever it had. Verify-then-fix — run the build, feed the
	 * failure back, let it try again — meant starting a new turn and
	 * re-supplying the context the first one had already assembled.
	 *
	 * Bounded by {@link maxAnswerReviews}. Never called on the forced-final
	 * turn, which exists to extract a closing summary under pressure.
	 * Exceptions or malformed verdicts fail the turn; cancellation stops waiting.
	 */
	reviewAnswer?: ReviewAnswer

	/**
	 * Decide what this turn should leave behind when it settles.
	 *
	 * See {@link PromoteMemory}. Absent means nothing is offered and the
	 * run behaves exactly as it did.
	 */
	promoteMemory?: PromoteMemory

	/** Corrections allowed before the turn stops. Nonnegative safe integer; default 3. Consumed rejections survive checkpoints. */
	maxAnswerReviews?: number

	/** Called with each completed step, as it completes. */
	onStepFinish?: (step: StepResult) => void

	/**
	 * Shape each step before the model is called: narrow the tool surface,
	 * swap the model, add one-step guidance, change sampling.
	 *
	 * `stopWhen` let a turn decide TO STOP from what its steps produced;
	 * this is the other half — deciding how the next step should look.
	 * Without it, the tool surface and model are fixed at `query()` time,
	 * so a phased agent (research with search tools, write with file tools,
	 * verify with a cheaper model) had to be three separate turns, each
	 * starting blind to the last one's context.
	 *
	 * Narrowing `activeTools` costs a prompt-cache prefix, since tools
	 * render at position 0 — worth it at a real phase boundary, not every
	 * step. It does not touch `tool_choice`: not every provider has an
	 * `allowed_tools`, and moving `tool_choice` invalidates cached MESSAGE
	 * blocks too, which is a strictly worse trade for the same effect.
	 *
	 * Fails open — a throw leaves the step with the turn's configuration.
	 */
	prepareStep?: PrepareStepChain
	/**
	 * Refuse the next model call before it is made. See {@link BeforeStep}.
	 * A throw fails CLOSED, opposite to `prepareStep` beside it.
	 */
	beforeStep?: BeforeStep

	/**
	 * Produce a locally validated structured result. Defaults to an output tool;
	 * mode:'native' requests JSON Schema from an explicitly capable driver.
	 * Host review and bounded corrections apply before publication.
	 */
	structuredOutput?: StructuredOutputConfig

	/**
	 * Checks run BEFORE the first model call. A block settles the turn as
	 * `input_guardrail` having spent nothing.
	 *
	 * namzu's three tool gates all point one way — they protect the world
	 * from the agent. These are the other direction.
	 */
	inputGuardrails?: readonly InputGuardrailSpec[]

	/**
	 * Checks run against the FINAL result. A block settles the turn as
	 * `output_guardrail`; a `rewrite` replaces the text (so a PII policy
	 * can redact rather than discard the whole answer).
	 *
	 * These gate the result, not the stream: `text_delta` events already
	 * reached the host, so a rewrite arrives as a correction alongside a
	 * `guardrail_triggered` event.
	 */
	outputGuardrails?: readonly OutputGuardrailSpec[]
	/**
	 * Every tool this turn may see comes from one of these (`toolsets/types.ts`).
	 *
	 * `query()` never mutates what is passed here: its own generated tools
	 * (task tools, `search_tools`, the structured-output tool, advisory
	 * tools) are combined with these into the `ToolManager` it builds for
	 * itself, once, at the top of the turn — see `buildRuntimeToolset`
	 * below. A toolset here that contributes a name `query()` also generates
	 * is refused at construction (`ToolsetConflictError`, naming both
	 * sources), the same mechanism a plain toolset collision uses.
	 */
	toolsets: readonly Toolset[]
	turnConfig: TurnConfig
	allowedTools?: string[]
	agentId: string
	agentName: string
	/** Application-owned agent kind for lifecycle hooks; defaults to agentName. */
	agentType?: string
	workingDirectory?: string
	/**
	 * Directories besides the working directory the file tools may reach,
	 * absolute; a sandboxed turn binds each read-write. See
	 * `ToolContext.additionalDirectories`.
	 */
	additionalDirectories?: readonly string[]
	/** Host-owned absolute file paths available to read, write and edit, including in a sandbox. */
	allowedFiles?: readonly string[]
	/**
	 * What a file tool's path outside `workingDirectory` and
	 * `additionalDirectories` becomes, on a turn with no sandbox.
	 *
	 * `'refuse'` (the default) keeps the boundary a refusal the tool returns.
	 * `'review'` makes it a question asked before the call runs: the call is
	 * marked (`ToolCallSummary.escalation.outsidePaths`), routed to the
	 * turn's review even when its tool only reads and even where an `allow`
	 * rule or a remembered grant would have covered it, and — once approved
	 * — reaches exactly the named paths for that call alone. A `deny` rule
	 * still refuses it. The review's own mode decides it, so a turn whose
	 * policy approves everything approves these too, on the audit record.
	 *
	 * Only tools that declare `pathArgument` are looked at; a sandboxed turn
	 * is never, because the path is not mounted there to be reached.
	 */
	outsideRootAccess?: 'refuse' | 'review'
	/**
	 * The sentence a host wants the model to read when `outsideRootAccess` is
	 * `'refuse'` and a file tool names a path outside the roots, for example
	 * which setting made the wall and how to move it. Without it the tool's own
	 * generic refusal stands. The refusal is made before any review, so no
	 * permission mode (bypass included) lifts it.
	 */
	outsideRootRefusal?: string
	/**
	 * Whether a call may ask to run outside the turn's sandbox (the shipped
	 * `bash` tool's `dangerously_disable_sandbox`).
	 *
	 * `'refuse'` (the default) refuses every such request. `'review'` routes
	 * it to the turn's review every time; it runs unconfined only when the
	 * decision confirms its id (`HITLResumeDecision.confirmedEscalations`),
	 * which `createReviewHandler` does only after asking a person, or with
	 * `unattendedSandboxEscape: 'allow'`. Every confirmation and refusal is
	 * written to the audit trail.
	 */
	sandboxEscape?: 'refuse' | 'review'
	pricing?: ModelPricing
	enableActivityTracking?: boolean
	messages: Message[]
	signal?: AbortSignal
	resumeHandler: ResumeHandler
	resumeFromCheckpoint?: CheckpointId

	/**
	 * The answer to the decision the checkpoint parked on, collected
	 * out-of-band — typically in a different process.
	 *
	 * Recording a park makes the request survive a restart; this is what
	 * makes the ANSWER survive one. Without it a resumed turn repairs the
	 * unanswered `tool_use` blocks away and lets the model re-decide, so a
	 * human's "yes, delete that row" degrades into "ask the model again and
	 * hope it asks for the same thing".
	 *
	 * Applies only to a `tool_review` park (the others leave no tool calls
	 * to apply a decision to) and only when the checkpoint's tool calls
	 * still match the ones the decision was made about — otherwise the
	 * decision is ignored and the repair path runs, because consent to one
	 * batch is not consent to a different one.
	 */
	pendingDecision?: HITLResumeDecision

	/**
	 * How long a HITL decision may take before the park is written to the
	 * checkpoint store. Defaults to {@link PARK_RECORD_DELAY_MS}.
	 *
	 * A park is only worth persisting if a human is actually looking at it:
	 * a programmatic handler answers in microseconds, and the iteration
	 * gate runs on every iteration, so recording every park unconditionally
	 * would take a long turn from one full-history checkpoint write per
	 * iteration to three. Set `0` to record every park (tests, or a host
	 * that wants an unconditional audit trail).
	 */
	parkRecordDelayMs?: number

	/**
	 * Span this turn should hang off, when it is a delegated one.
	 *
	 * A spawned sub-agent is part of its parent's work, and a trace that
	 * shows the delegation is the whole reason to trace a supervisor at
	 * all. Absent for a top-level turn, which correctly starts its own root.
	 */
	parentSpan?: import('@opentelemetry/api').Span

	/** Session scope for the turn. Required — every turn is attributed to a Session. */
	sessionId: SessionId

	/**
	 * Topic the Session lives under. Required — every turn carries the full
	 * five-layer scope (Tenant → Project → Topic → Session → Turn).
	 * Denormalized from `session.topicId`; callers build this alongside
	 * `sessionId` so the query pipeline never needs a second SessionStore
	 * round-trip to recover it.
	 */
	topicId: TopicId

	/** Long-lived goal scope for the turn. Required. */
	projectId: ProjectId

	/** Isolation boundary (Convention #17). Required. */
	tenantId: TenantId

	/**
	 * Where the session lives on disk (`<NAMZU_HOME>/projects/<slug>/…`).
	 * Defaults to `SessionPaths` under `resolveNamzuHome()`. Namzu never writes
	 * under the working directory.
	 */
	paths?: SessionPaths

	/**
	 * Optional checkpoint persistence override. Absent: checkpoint documents go
	 * to `<session-id>/checkpoints/`, or stay in memory for an in-memory
	 * {@link QueryParams.sessionLog}.
	 */
	checkpointStore?: SessionCheckpointStore

	/**
	 * The lease this worker holds on the session, from `claimSession`. Every
	 * record the turn appends carries its fence (`gen`), so a worker that
	 * stalled past its lease is refused rather than writing into a session
	 * somebody else has taken over. Absent: `query()` claims the lease itself
	 * and releases it when the turn settles or parks.
	 */
	lease?: SessionLease

	/**
	 * The session log this turn appends to. Defaults to the log at
	 * {@link QueryParams.paths}. An `InMemorySessionLog` with no `paths` keeps
	 * the whole session in memory: its checkpoints, its ledger and its child
	 * sessions.
	 */
	sessionLog?: SessionLog

	/**
	 * Where a reconnecting consumer left off, so this turn's stream can start by
	 * handing back what it missed.
	 *
	 * The case this serves is the one that exists without a network hop: the
	 * process holding the turn died, and the consumer watching it is coming back
	 * to a turn that has to be resumed. Pair it with `resumeFromCheckpoint` — or
	 * reach it through {@link import('./resume-session.js').resumeSession}, which is the
	 * surface that does both — and the missed durable events are yielded, in
	 * order, before the resumed turn emits anything of its own.
	 *
	 * On a turn with no log to catch up on the cursor is answered honestly rather
	 * than ignored: a `sinceSeq` above what exists is `cursor_ahead`, not
	 * silence.
	 *
	 * What comes back is message-granular. Streaming deltas are never persisted
	 * — see {@link import('../../types/session/events.js').isEphemeralEvent} —
	 * so a late subscriber recovers the assistant text, the tool results and the
	 * lifecycle, not the keystroke cadence that produced them.
	 */
	eventCursor?: SessionLogCursor

	/**
	 * What became of {@link QueryParams.eventCursor}.
	 *
	 * A callback rather than an event on the stream, because the answer is about
	 * the SUBSCRIPTION and not about the turn — and rather than a throw, because
	 * a stale cursor is a client's problem and must not be able to stop a turn
	 * from continuing. A host that receives `unavailable` re-derives from the
	 * transcript; one that receives nothing at all would splice a hole into its
	 * state and never know.
	 *
	 * Called once, before the turn's first event, and only when a cursor was
	 * supplied.
	 */
	onEventReplay?: (replay: SessionLogReplay) => void

	/**
	 * Continue this turn (with `resumeFromCheckpoint`). Absent: a new turn is
	 * begun, and refused with `TurnInProgressError` when the session already
	 * has an active one.
	 */
	turnId?: TurnId

	/**
	 * Close an `interrupted` active turn — one whose process is gone — with
	 * `turn_failed{interrupted}` before this turn begins, instead of refusing
	 * with `TurnInProgressError`. A running or paused turn is never closed
	 * this way. An interactive host that never resumes an interrupted turn
	 * sets it.
	 */
	abandonInterrupted?: boolean

	/**
	 * Which protocol opened this turn, and the caller-side ids it used
	 * (`turn_started.origin`). A protocol adapter records the client's own
	 * turn id here (`externalTurnId`) rather than making it a namzu id.
	 */
	origin?: Origin

	/**
	 * Present when this session was forked from another session's checkpoint:
	 * written into `session_started.forkedFrom` when the log is started, and
	 * carried on the returned turn. See `prepareForkState`.
	 */
	forkedFrom?: TurnForkOrigin

	/** Present on a child session: the session that delegated it. */
	parentSessionId?: SessionId

	/** Present on a child session: the parent turn whose tool call spawned it. */
	parentTurnId?: TurnId

	depth?: number

	promptCache?: PromptCache

	contextLevel?: AgentContextLevel

	continuationMode?: boolean

	taskStore?: TaskStore

	/** The member name the task tools claim under when `taskStore` is a list a team shares. */
	taskMember?: string

	/** The team a teammate belongs to; with `taskMember` it names the teammate on the task hooks. */
	taskTeam?: string

	runtimeToolOverrides?: RuntimeToolOverrides

	runtimeContext?: AgentRuntimeContext

	taskScheduler?: import('../../types/agent/scheduler.js').TaskScheduler

	/**
	 * Text queued for this turn since its last turn, drained at the boundary.
	 *
	 * A callback because the queue belongs to whoever accepts the messages,
	 * and an array captured here would be whatever was queued before the turn
	 * started. See `BaseAgentConfig.inboundMessages` for what it closes.
	 */
	inboundMessages?: () => import('../../types/message/index.js').Message[]
	/**
	 * Hidden reminders a host feeds into the conversation, asked for before
	 * every model request of the turn. Opt-in: omitted, a turn carries none.
	 * See {@link ReminderSource}.
	 */
	reminders?: import('./reminders.js').ReminderSource
	/**
	 * Whether the kernel tells the model, once, that the approval policy
	 * changed ("Approval policy changed from X to Y ..."), as request-only
	 * context after the history. Default `true`. A host that already tells the
	 * model about a mode change itself (through `reminders`) sets `false` so
	 * the model hears it once; the `approval_policy_changed` event is
	 * recorded either way.
	 */
	announceApprovalPolicyChange?: boolean

	/**
	 * Wake a background-task hold when operator input is available, without draining it.
	 * Resolve immediately if input is already pending. Otherwise wait for its arrival;
	 * the supplied signal ends the wait and must release any listeners. Messages are
	 * still consumed only through `inboundMessages` at a provider-valid boundary.
	 */
	waitForInbound?: (signal: AbortSignal) => Promise<void>

	/**
	 * Answer the operator while a long tool call is still running.
	 *
	 * Default off. When on, and `waitForOperator` reports the operator wrote while
	 * a batch had been running for two seconds, each call not yet finished is answered with a "still running"
	 * placeholder so the model can read the message and reply at once. The
	 * calls are not interrupted and not repeated: their real results reach the
	 * model later in a message that names each call, and the turn is held open
	 * for them like any outstanding work. The host's wake is then also consulted
	 * during tool batches, not only when the turn would otherwise end. Ignored
	 * under per-call review, where the batch is waiting on a person.
	 */
	answerWhileCallsRun?: boolean

	/**
	 * Resolve when the operator wrote, and for no other reason. It is what
	 * `answerWhileCallsRun` listens to: a notice from a child agent or mail from
	 * a peer also wakes `waitForInbound`, but must not hand a running call back.
	 * Abort removes the waiter, as for `waitForInbound`.
	 */
	waitForOperator?: (signal: AbortSignal) => Promise<void>

	/** Durable host input: normal append, flush and exact acknowledgement before inference. Requires sessionLog. */
	durableInbound?: DurableInboundSource

	/**
	 * Live project policy for this turn. Unlike `inboundMessages`, snapshot
	 * replacement is durable state and never implies another model turn.
	 */
	projectInstructionContext?: ProjectInstructionContext

	/**
	 * Text the host wants carried across a compaction, such as where its plan
	 * file is. Asked once per pass, after the summary is written; the answer is
	 * appended to the restored context. Returning nothing adds nothing.
	 */
	postCompactionContext?: () => string | undefined | Promise<string | undefined>

	/**
	 * Names the model that writes a compaction summary. Asked once per pass;
	 * resolving nothing, or a call that fails, keeps the extracted summary.
	 */
	compactionSummaryRoute?: CompactionSummaryRouter

	/**
	 * Close a compaction summary with the wording that lets the model ask when
	 * something is unclear, instead of telling it to continue directly. Absent
	 * or false, it continues directly.
	 */
	compactionAskWhenUnclear?: boolean

	/**
	 * Where this conversation's durable state lives.
	 *
	 * Supplies the permission mode when `turnConfig.permissionMode` names
	 * none, and receives the flip when a plan is approved. Absent is the
	 * ordinary case: a turn with no topic state behaves exactly as it did.
	 */
	topicStateStore?: import('../../store/topic/state.js').TopicStateStore

	/**
	 * The live permission-mode box, when the caller holds one too.
	 *
	 * Whoever builds the coordinator tools needs to flip this from the
	 * approval hook, and that is not this function. Sharing the object is
	 * what lets an approved plan leave plan mode in the SAME run.
	 */
	permissionModeRef?: {
		current: import('../../types/permission/index.js').PermissionMode
	}

	/**
	 * Whether a batch that needs no review still goes to `resumeHandler`.
	 *
	 * A batch every call of which an authorization rule allows, or which a
	 * grant from earlier in the turn covers, runs without asking the handler.
	 * That is right while the handler would approve it anyway, and wrong under
	 * a policy stricter than the rules: a read-only mode such as `plan`, which
	 * refuses a change a rule would let through. Consulted once per batch,
	 * just before either shortcut; `true` sends the batch to the handler, each
	 * call carrying the gate's decision in `authorization`. A rule's `deny`
	 * still refuses a call whatever this returns.
	 *
	 * Absent, both shortcuts apply as they always have.
	 */
	reviewAllowedCalls?: () => boolean

	/**
	 * Ask about one call at a time while the batch runs, instead of reviewing the
	 * whole batch as a unit. Opt-in; absent, nothing about review changes. See
	 * {@link import('../../types/hitl/index.js').PerCallReviewConfig}.
	 *
	 * Only this turn is affected: a delegated child reviews its own batches as
	 * it did before.
	 */
	perCallReview?: import('../../types/hitl/index.js').PerCallReviewConfig

	/**
	 * A name for the policy `resumeHandler` implements.
	 *
	 * Only ever written to the durable log and shown to an operator, so it
	 * costs nothing to omit — but omitting it means every entry about who
	 * approved something says `host`, which is the answer that helps least.
	 */
	approvalPolicyName?: string

	/**
	 * Receive this turn's approval-policy box, so it can be swapped mid-run.
	 *
	 * The box is built HERE rather than passed in, unlike
	 * {@link permissionModeRef}, because changing the policy emits a durable
	 * event and only the turn holds the emitter. A host that constructed its
	 * own box would be able to change the policy without recording it, which
	 * is the one thing this must not allow.
	 */
	onApprovalPolicy?: (policy: import('../../types/hitl/policy.js').SessionApprovalPolicy) => void

	/**
	 * Where a worker completion goes when no tool call is waiting for it.
	 *
	 * Supplied by whoever built the coordinator tools, because the tools and
	 * this loop have to share one inbox: the tools claim what they deliver,
	 * and the loop delivers what is left. Omitted, the loop drains nothing and
	 * the behaviour is exactly what it was before the inbox existed.
	 */
	completionInbox?: import('../../scheduler/completion-inbox.js').CompletionInbox

	onContextCreated?: (ctx: {
		planManager: import('../../manager/plan/lifecycle.js').PlanManager
	}) => void

	taskRouter?: TaskRouterConfig

	advisory?: AdvisoryConfig

	compactionConfig?: CompactionConfig

	/**
	 * Where what the turn learned is written when it ends: its decisions,
	 * discoveries and failures, as one entry tagged `learning`. Episodic
	 * memory (the working state) dies with the turn; this is the bridge to
	 * the semantic store a later turn searches. Absent means nothing is
	 * written. A store that fails is logged and never fails the turn.
	 */
	consolidateInto?: MemoryStore

	/**
	 * What a consolidation may quote. Absent keeps the task, decisions,
	 * discoveries and failures verbatim; a host whose store is recalled into
	 * later prompts sets it to drop or neutralise what should not persist.
	 */
	consolidationScreen?: ConsolidationScreen

	/**
	 * Optional neutral working-memory seam. When set, the iteration loop
	 * re-renders the provider's string into a single pinned leading system
	 * message every turn (the primacy-edge, compaction-preserved slot).
	 * Absent ⇒ `refreshWorkingMemory` early-returns and the turn path is
	 * byte-identical.
	 */
	workingMemoryProvider?: WorkingMemoryProvider

	/**
	 * Replace context reduction for this turn.
	 *
	 * Outranks `compactionConfig.strategy`, and the built-in structured pass
	 * does not also run: two mechanisms editing one history in the same pass
	 * cannot both be reasoned about. See `ContextReducer` for the invariants a
	 * reducer is expected to keep.
	 */
	contextReducer?: ContextReducer

	agentBus?: import('../../bus/index.js').AgentBus

	authorizationGate?: AuthorizationGateConfig

	pluginManager?: import('../../plugin/lifecycle.js').PluginLifecycleManager

	sandboxProvider?: SandboxProvider

	/**
	 * The session's scratch folder, for a host whose session state is not on
	 * disk (an ephemeral run), where {@link paths} cannot name one. It must lie
	 * inside the per-user private temporary folder (`privateTempRootPath()`);
	 * anything else is refused and the turn runs without a scratch folder. With
	 * `paths` and no value here, the folder is `paths.scratchpadPath(sessionId)`
	 * (the parent's, for a delegated turn).
	 */
	scratchpadDirectory?: string

	/**
	 * Maximum time the turn waits for sandbox teardown, in milliseconds.
	 *
	 * Defaults to 30 seconds. A fresh private signal is passed to `destroy()`;
	 * the turn also races the returned promise so an implementation that ignores
	 * cancellation cannot pin `drainQuery()`. Set `0` to retain an unbounded
	 * teardown wait.
	 */
	sandboxTeardownTimeoutMs?: number

	invocationState?: InvocationState

	/**
	 * Capability-mismatch handling. Default `false`: when the request asks
	 * for something the provider driver declared it cannot do (tools
	 * registered against a `supportsTools: false` driver, image
	 * attachments against a `supportsVision: false` driver), the runtime
	 * warns loudly, emits a `capability_warning` run event, and degrades
	 * explicitly (tool surfaces stripped from prompt + request;
	 * attachments left unmapped by the driver). The same policy is checked
	 * immediately before every request for image/document blocks produced by a
	 * tool, because those do not exist at turn setup. `true`: throw instead of
	 * degrading.
	 */
	strictCapabilities?: boolean
}

/**
 * Remove the incomplete turn still owned by a durable resume plan.
 *
 * The plan re-appends the exact assistant with real/denied/recovered results.
 * Generic history repair must not synthesize a competing result first. Any
 * partial results for that turn are removed too; the executor reconstructs
 * them from the durable turn transcript through `recoveredResults`.
 */
function withoutOwnedResumeTurn(
	messages: readonly Message[],
	assistant: AssistantMessage,
): Message[] {
	const ownerIndex = messages.lastIndexOf(assistant)
	if (ownerIndex < 0) {
		throw new NamzuError({
			code: 'invalid_config',
			message: 'A pending checkpoint resume plan does not own a message in its checkpoint.',
		})
	}
	const ownedIds = new Set((assistant.toolCalls ?? []).map((call) => call.id))
	return messages.filter(
		(message, index) =>
			index !== ownerIndex &&
			!(index > ownerIndex && message.role === 'tool' && ownedIds.has(message.toolCallId)),
	)
}

/**
 * The history plus the part of the owned resume turn that already RAN, for the
 * observation ledger to be seeded from.
 *
 * `withoutOwnedResumeTurn` takes that turn out so generic repair cannot answer
 * it, and the plan re-appends it much later — after the sandbox exists, after
 * the input guardrails, immediately before the loop. Seeding from the list the
 * model finally sees would therefore have to happen after `applyPendingResume`,
 * and that is the wrong seam for a reason that is not about ordering: the plan
 * does not merely re-append the turn, it EXECUTES the calls in it that never
 * started. Those tools read the ledger this seeding builds, so a seed placed
 * after them would refuse the very write the resume exists to carry out — no
 * `hasRead` for a file the conversation had read three turns earlier.
 *
 * So the turn is folded in here instead, and only as far as it actually got.
 * A call `recoverCompletedCalls` found an outcome for is one that ran: its
 * receipt goes in beside it, and the walk reads it exactly as it reads any
 * other — a completed `write` restores the body it put there, and the
 * unknown-outcome result the recovery writes for an interrupted one withdraws
 * the path instead. A call ABSENT from that map is absent because a complete
 * scan proved it has no recorded start, so the file it names is untouched and
 * the claim history established for it still stands; leaving it out is what
 * lets it execute in a moment. Without any of this the seed never saw the
 * turn at all, and an executed write inside it left the pre-write body standing
 * as a claim until the next mutation's drift check happened to catch it.
 */
function withOwnedResumeOutcomes(
	messages: readonly Message[],
	assistant: AssistantMessage,
	recovered: ReadonlyMap<string, { result: string; isError: boolean }>,
): Message[] {
	const ran = (assistant.toolCalls ?? []).flatMap((call) => {
		const outcome = recovered.get(call.id)
		return outcome ? [{ call, outcome }] : []
	})
	if (ran.length === 0) return [...messages]
	return [
		...messages,
		{ ...assistant, toolCalls: ran.map(({ call }) => call) },
		...ran.map(
			({ call, outcome }): Message => ({
				role: 'tool',
				toolCallId: call.id,
				content: outcome.result,
				isError: outcome.isError,
			}),
		),
	]
}

export async function* query(params: QueryParams): AsyncGenerator<SessionEvent, Turn> {
	if (params.durableInbound && !params.sessionLog) {
		throw new Error('durableInbound requires an explicit sessionLog and its active writer.')
	}
	const prepared = await prepareTurn(params)
	const {
		turnConfig,
		budget,
		log,
		ctx,
		resilientProvider,
		serving,
		providerContextWindow,
		providerAutoCompactLimit,
		modelContextWindows,
		modelAutoCompactLimits,
		approvalPolicy,
		eventTranslator,
		executeUserInterruptHooks,
		executeTurnFailureHooks,
		pendingHistoryRepairs,
		initialMessages,
		historyIds,
		queuedForThisRun,
		selectedResumeState,
		attachmentResolutionCancelled,
		streamIdleTimeoutMs,
		sandboxTeardownTimeoutMs,
		promptCache,
		taskScheduler,
	} = prepared

	if (attachmentResolutionCancelled) {
		try {
			return yield* settlePreStartCancellation(params, prepared)
		} finally {
			await ctx.recorder.release()
		}
	}

	// Everything from here to the turn body can refuse (a capability the
	// provider lacks, a sandbox mode it does not offer); the lease the
	// prelude took is given back on the way out.
	let unsubscribeChildSessions: (() => void) | undefined
	let disposeToolManager: (() => void) | undefined
	try {
		const unsubscribeTaskStore = params.taskStore
			? eventTranslator.wireTaskStore(params.taskStore, ctx.sessionId)
			: undefined
		// The children this turn delegates to are recorded in this session's
		// log: `child_session_spawned` when one starts, `child_session_ended`
		// (read from the child's own log) when it goes idle. That is what lets
		// the parent list and replay its children once the process is gone.
		unsubscribeChildSessions = taskScheduler?.onChildSessionEvent?.((event) => {
			// Looked up now, while the manager still holds the child's spawn record.
			const childLog =
				event.type === 'child_session_idled' ? childSessionLog(event.childSessionId) : undefined
			void ctx.recorder.recordChildSessionEvent(event, childLog).catch((err: unknown) => {
				ctx.log.warn('A child session record could not be appended', {
					[NAMZU.TURN_ID]: ctx.turnId,
					'namzu.child_session.id': event.childSessionId,
					'exception.message': err instanceof Error ? err.message : String(err),
				})
			})
		})

		// ─── Advisors: constructed early because their agent-tool forms (if
		// any) join the runtime toolset below, before the ToolManager exists.
		// `setCallContextProvider` — which needs `workingStateManager`,
		// `effectiveAllowedTools` and `iterationOrchestrator`, none of which
		// exist yet — is configured later, in its historical spot; a closure
		// reading those is fine to define before they do, as long as nothing
		// CALLS it before they exist, and nothing does. ───
		let advisoryCtx: AdvisoryContext | undefined
		let advisoryToolDefs: ReturnType<typeof buildAdvisoryTools> = []
		if (params.advisory && params.advisory.advisors.length > 0) {
			// Advisors are model calls owned by this turn even when they use a
			// different provider. Sending the raw definitions into the registry
			// lets a triggered or model-requested consultation bypass both the
			// finite stream-silence bound and Stop. Bind every advisor provider at
			// the query boundary, where the effective timeout and run signal are
			// already known; standalone AdvisoryExecutor callers retain their
			// explicitly chosen provider/cancellation policy.
			const boundedAdvisors = params.advisory.advisors.map((advisor) => ({
				...advisor,
				provider: withTokenBudget(
					withStreamIdleTimeout(advisor.provider, {
						idleTimeoutMs: streamIdleTimeoutMs,
						log: ctx.log,
					}),
					budget,
				),
			}))
			const advisorRegistry = new AdvisorRegistry(boundedAdvisors, params.advisory.defaultAdvisorId)
			// A budget the runtime cannot measure is refused here rather than
			// silently ignored for the length of the turn.
			assertBudgetEnforceable(params.advisory)
			const advisoryExecutor = new AdvisoryExecutor(
				ctx.log,
				params.advisory.budget,
				ctx.abortController.signal,
			)
			const triggerEvaluator = new TriggerEvaluator(
				params.advisory.triggers ?? [],
				params.advisory.budget,
			)
			advisoryCtx = new AdvisoryContext(
				advisorRegistry,
				advisoryExecutor,
				triggerEvaluator,
				params.advisory.budget,
			)
			if (params.advisory.enableAgentTool) {
				advisoryToolDefs = buildAdvisoryTools({ advisoryCtx })
			}
		}

		// ─── query()'s own tools: never mutate the caller's toolsets. Task
		// tools, `search_tools`, the structured-output tool and any advisory
		// tools are gathered here and combined into one `runtime` toolset
		// (plan.md v3 §2), which the `ToolManager` below resolves alongside
		// `params.toolsets`. A name a caller's own toolset already contributes
		// is refused at construction — `ToolsetConflictError`, naming both
		// sources — the same mechanism any two colliding toolsets hit; this
		// generalises `SupervisorAgent`'s old hand-written coordinator-name
		// refusal, which is gone (its coordinator tools are just another
		// toolset in `params.toolsets` now). ───
		const runtimeToolOverrides = params.runtimeToolOverrides
		const runtimeActiveTools: ToolDefinition[] = []
		const runtimeDeferredTools: ToolDefinition[] = []
		const addRuntimeTool = (tool: ToolDefinition, defaultAvailability: 'active' | 'deferred') => {
			const override = runtimeToolOverrides?.[tool.name]
			if (override === 'disabled') return
			const availability = override ?? defaultAvailability
			;(availability === 'active' ? runtimeActiveTools : runtimeDeferredTools).push(tool)
		}

		if (params.taskStore) {
			const taskTools = buildTaskTools(params.taskStore, {
				sessionId: ctx.sessionId,
				turnId: ctx.turnId,
				...(params.taskMember !== undefined ? { member: params.taskMember } : {}),
				// A resumed turn began when its `turn_started` was recorded, maybe
				// in another process: tasks it closed before the pause are still
				// "closed in this turn".
				turnStartedAt:
					(params.resumeFromCheckpoint
						? await recordedTurnStart(ctx.recorder.log, ctx.turnId)
						: undefined) ?? ctx.recorder.getTurn().startedAt,
			})
			for (const tool of taskTools) addRuntimeTool(tool, 'deferred')
		}

		// The way out of a task that cannot be done as specified. Only when the host
		// turned it on; with it off the tool is absent and the prompt is as before.
		if (turnConfig.handBack === true) addRuntimeTool(buildHandBackTool(), 'active')

		// `search_tools` is added only when something could actually be
		// deferred — one of the runtime tools above, or a caller toolset that
		// declared itself `deferred(...)`. Nothing deferred means nothing for
		// a search to load, so it is never added at all. And only when the
		// caller does not already provide a tool under that name: a caller
		// that mounts its OWN discovery tool (a connector named `search_tools`,
		// deliberately) owns that name, and adding a second contributor here
		// would be a `ToolsetConflictError` naming both sources for a name
		// query() itself introduced, not the caller's honest collision.
		const callerHasDeferredToolset = params.toolsets.some(
			// A live toolset that has no tools yet still counts: the ones it gains
			// later (a server that connects after the turn began) arrive deferred.
			(ts) =>
				(ts.availability ?? 'active') === 'deferred' &&
				(ts.tools().length > 0 || ts.onChange !== undefined),
		)
		const callerSearchToolset = params.toolsets.find((ts) =>
			ts.tools().some((tool) => tool.name === SearchToolsTool.name),
		)
		const callerHasSearchTools = callerSearchToolset !== undefined
		if (
			(runtimeDeferredTools.length > 0 || callerHasDeferredToolset) &&
			callerSearchToolset &&
			(callerSearchToolset.availability === 'deferred' || !toolsetIsReady(callerSearchToolset))
		) {
			throw new Error(
				'A caller-provided search_tools must be active and ready when deferred tools are present.',
			)
		}
		if (
			(runtimeDeferredTools.length > 0 || callerHasDeferredToolset) &&
			!callerHasSearchTools &&
			['deferred', 'suspended'].includes(runtimeToolOverrides?.[SearchToolsTool.name] ?? '')
		) {
			throw new Error(
				'runtimeToolOverrides.search_tools must be active or disabled when deferred tools are present.',
			)
		}
		if ((runtimeDeferredTools.length > 0 || callerHasDeferredToolset) && !callerHasSearchTools) {
			addRuntimeTool(SearchToolsTool, 'active')
		}

		// Added HERE, before the first turn, not when the model is nearly
		// done. Tools render at prefix position 0, so injecting one late would
		// invalidate the whole prompt cache for the rest of the turn — the same
		// reason the forced-final turn keeps its tools array and uses
		// `toolChoice: 'none'` instead of dropping it.
		const structuredOutputTool =
			params.structuredOutput && params.structuredOutput.mode !== 'native'
				? createStructuredOutputTool(params.structuredOutput.schema)
				: undefined
		if (structuredOutputTool) addRuntimeTool(structuredOutputTool, 'active')

		for (const tool of advisoryToolDefs) addRuntimeTool(tool, 'active')

		// Two SEPARATE entries, not `combineToolsets`'d into one: `Toolset.availability`
		// is a single value for the whole toolset, and `ToolManager` derives each
		// name's default availability from whichever ARRAY ENTRY served it — a
		// merged toolset has no one availability to report, so every tool
		// inside it (both halves) would read back as the untyped default,
		// `'active'`, silently dropping every override this turn just computed.
		const toolManager = new ToolManager({
			toolsets: [
				...params.toolsets,
				toolset('runtime:active', runtimeActiveTools),
				deferred(toolset('runtime:deferred', runtimeDeferredTools)),
			],
			...(params.toolResultGuardrails !== undefined
				? { resultGuardrails: params.toolResultGuardrails }
				: {}),
			...(params.tierConfig !== undefined ? { tierConfig: params.tierConfig } : {}),
			// Read fresh on every `availability()` call, not captured once: see
			// `ToolManager.availability` — derived from the turn's own
			// post-compaction history, which grows as the turn proceeds.
			messages: () => ctx.recorder.messages,
		})
		disposeToolManager = () => toolManager.dispose()

		// ─── Provider capability negotiation (before tooling bootstrap) ────────
		// Compare what the request asks for with what the DRIVER declared it
		// does. Undeclared capabilities resolve permissively (today's behavior
		// for third-party providers); declared gaps degrade loudly instead of
		// silently.
		const capabilities = resolveProviderCapabilities(params.provider)
		const registeredToolCount = toolManager.listNames().length
		const stripToolSurfaces = !capabilities.supportsTools && registeredToolCount > 0
		// Counted separately because they are separate wire shapes: a driver can
		// map images and drop documents, and a vision warning would send the
		// reader looking at the wrong half.
		const carries = (m: (typeof params.messages)[number], kind: 'image' | 'document') =>
			m.role === 'user' && (m.attachments ?? []).some((a) => (a.type ?? 'image') === kind)

		// The warning is for the message this run answers: a picture sent three
		// replies ago was warned about then, and repeating it before every later
		// reply would say the same thing again about something the person did once.
		// Strict mode is a refusal, not a warning, so it keeps looking at the whole
		// history: a picture the driver would drop anywhere in it still throws.
		const latestUser = [...params.messages].reverse().find((m) => m.role === 'user')
		const countCarrying = (kind: 'image' | 'document'): number =>
			params.strictCapabilities
				? params.messages.filter((m) => carries(m, kind)).length
				: latestUser !== undefined && carries(latestUser, kind)
					? 1
					: 0
		// A driver that maps images can still serve a model its own catalogue lists
		// as text-only; that model's requests leave the picture out just the same,
		// so the person is told about it the same way, naming the model.
		const textOnlyModel =
			capabilities.supportsVision && !modelReadsImages(params.provider, turnConfig.model)
		const attachmentMessageCount =
			capabilities.supportsVision && !textOnlyModel ? 0 : countCarrying('image')
		const documentMessageCount = capabilities.supportsDocuments ? 0 : countCarrying('document')

		if (stripToolSurfaces) {
			const message = `Provider '${params.provider.id}' declares supportsTools: false but ${registeredToolCount} tool(s) are registered — stripping all tool surfaces from the prompt and request so the model is never told about tools it cannot call. Pass strictCapabilities: true to fail instead, or use a tools-capable provider.`
			if (params.strictCapabilities) {
				throw new NamzuError({
					code: 'capability_unavailable',
					message,
					details: {
						providerId: params.provider.id,
						capability: 'tools',
						registeredToolCount,
					},
				})
			}
			ctx.log.warn('Capability mismatch: the provider declares no tool support', {
				'namzu.capability.detail': message,
				[GENAI.SYSTEM]: params.provider.id,
				'namzu.runtime.registered_tool_count': registeredToolCount,
			})
		}

		// The person's own picture, on a model known to read text only, is refused
		// before anything is sent: leaving it out would answer a question about a
		// picture the model never saw, with nothing on screen to say so. Images a
		// tool returned are another matter (they are left out quietly beside the
		// text the tool gave), and so is a driver that declares no vision at all.
		// Only when that message is the last one: a run continuing after it (a
		// resume past an approval pause) answers with the picture already left
		// out, and refusing there would block a turn the person did not start.
		if (
			textOnlyModel &&
			latestUser !== undefined &&
			latestUser === params.messages[params.messages.length - 1] &&
			carries(latestUser, 'image')
		) {
			const alternative = params.provider.imageModelFor?.(turnConfig.model)
			throw new NamzuError({
				code: 'capability_unavailable',
				message: `Model '${turnConfig.model}' does not accept image input. ${
					alternative
						? `Select '${alternative}' or remove the images.`
						: 'Select a model that reads images or remove the images.'
				}`,
				details: {
					providerId: params.provider.id,
					capability: 'vision',
					model: turnConfig.model,
				},
			})
		}

		if (attachmentMessageCount > 0) {
			const message = textOnlyModel
				? `Model '${turnConfig.model}' on provider '${params.provider.id}' reads text only but ${attachmentMessageCount} user message(s) carry image attachments — they are left out of its requests, so the model never sees the images. Pass strictCapabilities: true to fail instead, or use a model that reads images.`
				: `Provider '${params.provider.id}' declares supportsVision: false but ${attachmentMessageCount} user message(s) carry image attachments — the driver will not map them, so the model never sees the images. Pass strictCapabilities: true to fail instead, or use a vision-capable provider.`
			if (params.strictCapabilities) {
				throw new NamzuError({
					code: 'capability_unavailable',
					message,
					details: {
						providerId: params.provider.id,
						capability: 'vision',
						attachmentMessageCount,
					},
				})
			}
			ctx.log.warn('Capability mismatch: the provider declares no vision support', {
				'namzu.capability.detail': message,
				[GENAI.SYSTEM]: params.provider.id,
				'namzu.runtime.attachment_message_count': attachmentMessageCount,
			})
		}

		if (documentMessageCount > 0) {
			const message = `Provider '${params.provider.id}' declares supportsDocuments: false but ${documentMessageCount} user message(s) carry document attachments — the driver will not map them, so the model never sees the documents. Pass strictCapabilities: true to fail instead, or use a document-capable provider.`
			if (params.strictCapabilities) {
				throw new NamzuError({
					code: 'capability_unavailable',
					message,
					details: {
						providerId: params.provider.id,
						capability: 'documents',
						documentMessageCount,
					},
				})
			}
			ctx.log.warn('Capability mismatch: the provider declares no document support', {
				'namzu.capability.detail': message,
				[GENAI.SYSTEM]: params.provider.id,
				'namzu.runtime.document_message_count': documentMessageCount,
			})
		}

		// Denied names are subtracted LAST, after the allow-list is resolved
		// against the registry — so a deny reaches a turn that named no
		// allow-list at all, which is the ordinary case for a delegated child.
		// Applied to `effectiveAllowedTools`, which `query()` binds to both the
		// request tool list AND the `ToolExecutor`: narrowing only the request
		// shows the model fewer tools and lets it call any of them by name.
		const allowedBeforeDenial = stripToolSurfaces
			? []
			: withDeferredDiscoveryTool(toolManager, params.allowedTools)
		const denied = new Set(params.deniedTools ?? [])
		const effectiveAllowedTools: string[] | undefined =
			denied.size === 0
				? allowedBeforeDenial
				: // An absent allow-list means "every registered tool", so a deny
					// with no allow-list has to be resolved against the registry
					// here — otherwise the subtraction would be from an empty list
					// and would deny nothing, which is the shape a delegated child
					// arrives in.
					[...(allowedBeforeDenial ?? toolManager.listNames())].filter((name) => !denied.has(name))

		// The two halves of a durable pause, owned by the TURN when the host
		// does not own them.
		//
		// `SupervisorAgent` builds both before the turn exists, because the
		// tools it builds close over them, and it passes them in. Nothing else
		// could: neither type is exported from `public-runtime.ts`, so a host
		// on `ReactiveAgent`, `drainQuery` or `resumeSession` had no way to supply
		// either — and `ToolContext.requestPause`, which every tool author is
		// handed, silently wrote no checkpoint and could receive no answer on
		// those surfaces. Which agent class the host happened to pick is not
		// visible at the call site, so the degradation was invisible too.
		//
		// A run-local pair is enough for the general seam because `query()`
		// builds its `createToolPause` itself, below, and can hand it the
		// run's own. Pinned by the "a pause is durable on any surface" cases
		// in `__tests__/tool-pause-resume.test.ts`.
		const questionParks = params.questionParks ?? new QuestionParkBinding()
		const pendingAnswers = params.pendingAnswers ?? new PendingAnswers()

		// One gate instance owns both model-issued calls and calls dispatched by
		// another tool. Constructing it only inside the iteration review left the
		// nested registry path outside the operator's policy entirely.
		const gateConfig = params.authorizationGate
		const verificationGate = gateConfig?.enabled
			? new AuthorizationGate(gateConfig, ctx.log)
			: undefined

		// Oversized tool output is spilled beside the session log
		// (`<session-id>/tool-results/`). An in-memory session has nowhere to
		// spill it, so the ordinary output budget applies.
		const toolOutputDir = () => ctx.toolResultsDir
		// The same invocation-owned capability serves tools and optional preparation.
		// Local cancellation cannot override the turn's cancellation or settled state.
		const captureSessionEvidence = async (maxReadBytes?: number, signal?: AbortSignal) => {
			const combined = signal
				? AbortSignal.any([ctx.abortController.signal, signal])
				: ctx.abortController.signal
			combined.throwIfAborted()
			const source = await eventTranslator.captureSessionEvidence(maxReadBytes, combined)
			combined.throwIfAborted()
			return source
		}

		// Whose jobs this turn speaks for: its own by default, the session's when
		// the host said so. Resolved before the tools are built, because the
		// wait-intent recorder below is bound into them.
		const jobOwner = params.backgroundJobOwner ?? ctx.turnId
		// What the model reads when a job ends. Built up here, ahead of the
		// subscription that fills it below, because the wait-intent recorder needs
		// to ask whether its text has been read yet.
		const jobNotices = params.backgroundJobs ? new SteeringBinding() : undefined
		// What this turn's monitors said, in the system-event envelope. Its own
		// channel because the exit notices above are plain text with a plain ack,
		// and a monitor's text is untrusted process output with an ack of its own.
		const monitorNotices = params.backgroundJobs ? new SteeringBinding() : undefined
		const pendingMonitorEventIds = new Set<string>()
		const pendingMonitorEndIds = new Set<string>()
		const acknowledgeMonitorNotices = () => {
			const eventIds = [...pendingMonitorEventIds]
			const endIds = [...pendingMonitorEndIds]
			pendingMonitorEventIds.clear()
			pendingMonitorEndIds.clear()
			try {
				if (eventIds.length > 0) params.onMonitorEventsDelivered?.(eventIds)
				if (endIds.length > 0) params.onJobNoticeDelivered?.(endIds)
			} catch (error) {
				// A host observer cannot retract model-visible context or fail the turn.
				ctx.log.warn('A monitor notice observer failed', {
					'exception.message': error instanceof Error ? error.message : String(error),
				})
			}
		}
		const pendingJobNoticeIds = new Set<string>()
		const acknowledgeJobNotices = () => {
			if (pendingJobNoticeIds.size === 0) return
			const ids = [...pendingJobNoticeIds]
			pendingJobNoticeIds.clear()
			try {
				params.onJobNoticeDelivered?.(ids)
			} catch (error) {
				// A host observer cannot retract model-visible context or fail the turn.
				ctx.log.warn('A background job notice observer failed', {
					'exception.message': error instanceof Error ? error.message : String(error),
				})
			}
		}
		// Jobs the model told `wait_for_job` it is waiting on, which is the only
		// thing that can hold this turn open for a job. Built only where there is a
		// registry, so a host with no background mode carries no recorder and the
		// bound ref has no `markAwaited` to offer.
		// A turn that owns its jobs itself has no host listening for a monitor, so
		// it holds open for the monitors it started; a session-owned monitor is the
		// host's to hear (`AwaitedJobs`' `MonitorHold`).
		const turnOwnsJobs = params.backgroundJobOwner === undefined
		const awaitedJobs = params.backgroundJobs
			? new AwaitedJobs(
					params.backgroundJobs,
					jobOwner,
					() => jobNotices?.pending ?? false,
					turnOwnsJobs ? { unreadNotice: () => monitorNotices?.pending ?? false } : undefined,
				)
			: undefined
		awaitedJobs?.attach()
		// A tool result has handed the model this job's exit: the notice that
		// would announce the same exit is taken back, and the host is told it was
		// delivered so the session does not wake the model for it either.
		const collectJob = (id: string): void => {
			const withdrawn = jobNotices?.withdraw(id) ?? false
			awaitedJobs?.collected(id)
			if (!pendingJobNoticeIds.delete(id) && !withdrawn) return
			try {
				params.onJobNoticeDelivered?.([id])
			} catch (error) {
				ctx.log.warn('A background job notice observer failed', {
					'exception.message': error instanceof Error ? error.message : String(error),
				})
			}
		}

		// Turn-scoped, like `toolGrants` below: what a skill loaded in this turn
		// pre-approves ends with the turn. Shared by the executor, where the
		// `skill` tool records a grant, and the review phase, which reads it.
		const skillGrants = new SkillGrantSet()
		// The session's own scratch folder: made now, owner-only, and a root of the
		// file tools from the first call. A host that keeps no session state on
		// disk names one itself (`scratchpadDirectory`). A delegated turn uses its
		// parent's, so the files a team of agents leaves are in one place. Not for
		// a sandboxed turn (it is not mounted there). A folder that cannot be made
		// or is not safe stays unused, and the turn goes on without it.
		let scratchpadDirectory: string | undefined
		if (!params.sandboxProvider) {
			try {
				scratchpadDirectory =
					params.scratchpadDirectory ??
					ctx.storage.paths?.scratchpadPath(params.parentSessionId ?? ctx.sessionId)
				if (scratchpadDirectory !== undefined) ensureScratchpadDirectory(scratchpadDirectory)
			} catch (error) {
				scratchpadDirectory = undefined
				ctx.log.warn('The session scratch folder could not be made, so the turn runs without it', {
					'exception.message': error instanceof Error ? error.message : String(error),
				})
			}
		}
		const toolExecutor = ToolingBootstrap.init(
			{
				skillGrants,
				// A host names its approval policy for the mode it implements, so the name is
				// the live mode; a name that is not a mode says nothing about nested calls.
				reviewMode: () => approvalPolicy.current.name,
				tools: toolManager,
				...(params.structuredOutput?.toolResultRetention === 'durable' && structuredOutputTool
					? { durableStructuredOutputTool: structuredOutputTool }
					: {}),
				sessionId: ctx.sessionId,
				turnId: ctx.turnId,
				workingDirectory: ctx.cwd,
				...(params.additionalDirectories?.length
					? { additionalDirectories: params.additionalDirectories }
					: {}),
				...(params.allowedFiles?.length ? { allowedFiles: params.allowedFiles } : {}),
				...(scratchpadDirectory ? { scratchpadDirectory } : {}),
				...(params.outsideRootAccess ? { outsideRootAccess: params.outsideRootAccess } : {}),
				...(params.outsideRootRefusal ? { outsideRootRefusal: params.outsideRootRefusal } : {}),
				...(params.sandboxEscape ? { sandboxEscape: params.sandboxEscape } : {}),
				permissionMode: () => ctx.permissionMode.current,
				env: {
					// A short path for the scratch folder, so a command need not type the long one.
					...(scratchpadDirectory
						? { [NAMZU_SCRATCH_ENV]: scratchpadAlias(scratchpadDirectory) }
						: {}),
					...(turnConfig.env ?? {}),
				},
				abortSignal: ctx.abortController.signal,
				allowedTools: effectiveAllowedTools,
				invocationState: params.invocationState,
				pluginManager: params.pluginManager,
				...(params.taskTeam !== undefined && params.taskMember !== undefined
					? { teammate: { name: params.taskMember, team: params.taskTeam } }
					: {}),
				...(params.backgroundJobs ? { backgroundJobs: params.backgroundJobs } : {}),
				...(params.backgroundJobOwner ? { backgroundJobOwner: params.backgroundJobOwner } : {}),
				...(params.backgroundJobAdoptOnTimeout === false
					? { backgroundJobAdoptOnTimeout: false }
					: {}),
				...(awaitedJobs ? { onJobAwaited: (id: string) => awaitedJobs.expect(id) } : {}),
				...(awaitedJobs ? { onJobCollected: collectJob } : {}),
				...(awaitedJobs ? { onMonitorStarted: (id: string) => awaitedJobs.expectMonitor(id) } : {}),
				...(params.monitorTimeoutCapMs !== undefined
					? { monitorTimeoutCapMs: params.monitorTimeoutCapMs }
					: {}),
				...(params.onWorkingDirectoryChange
					? { onWorkingDirectoryChange: params.onWorkingDirectoryChange }
					: {}),
				// The `skill` tool's registry. Threaded from the turn rather than
				// held by the tool, because a tool that reached for a module-level
				// registry would answer about whatever the last turn configured.
				...(params.skillRegistry ? { skills: params.skillRegistry } : {}),
				...(params.web ? { web: params.web } : {}),
				...(params.fileReadTracker ? { fileReadTracker: params.fileReadTracker } : {}),
				...(params.codeAnalysis ? { codeAnalysis: params.codeAnalysis } : {}),
				...(params.toolTimeoutMs !== undefined ? { toolTimeoutMs: params.toolTimeoutMs } : {}),
				...(params.toolRetryBackoff !== undefined
					? { toolRetryBackoff: params.toolRetryBackoff }
					: {}),
				...(params.maxToolCalls !== undefined
					? {
							maxToolCalls: params.maxToolCalls,
							readToolCallBudgetRecords: () => eventTranslator.readRecords({ mode: 'strict' }),
						}
					: {}),
				...(params.maxToolConcurrency !== undefined
					? { maxToolConcurrency: params.maxToolConcurrency }
					: {}),
				...(params.maxToolOutputChars !== undefined
					? { maxToolOutputChars: params.maxToolOutputChars }
					: {}),
				...(params.maxToolOutputCharsPerMessage !== undefined
					? {
							maxToolOutputCharsPerMessage: params.maxToolOutputCharsPerMessage,
						}
					: {}),
				...(params.toolResultGuardrails !== undefined
					? { toolResultGuardrails: params.toolResultGuardrails }
					: {}),
				...(params.retainedToolPreviewChars !== undefined
					? { retainedToolPreviewChars: params.retainedToolPreviewChars }
					: {}),
				...(params.maxToolContentBytes !== undefined
					? { maxToolContentBytes: params.maxToolContentBytes }
					: {}),
				// Overflow lands beside the turn's other artifacts, so it is
				// cleaned up with the turn and reachable by the model's own
				// `read`/`grep` without a new affordance.
				toolOutputDir,
				captureSessionEvidence,
				...(params.repairToolCall ? { repairToolCall: params.repairToolCall } : {}),
				...(verificationGate ? { authorizationGate: verificationGate } : {}),
				recordAudit: (input) => ctx.recorder.recordAudit(input),
				recordSkillHooks: async (fact) => {
					try {
						await ctx.recorder.appendRecord({
							type: 'skill_hooks_attached',
							turnId: ctx.turnId,
							ignorable: true,
							skill: fact.skill,
							directory: fact.directory,
							grantsWithheld: fact.grantsWithheld,
							...(fact.toolCallId !== undefined ? { toolCallId: fact.toolCallId } : {}),
						})
						return true
					} catch {
						return false
					}
				},
				// The durable pause, reachable from any tool rather than from the
				// four kernel-owned points that used to own it. Built here from
				// the machinery the turn already holds; the recorder binds a few
				// lines below, and until it does a pause is in-process only —
				// the same degradation the built-in question tool has.
				toolPause: (toolUseId) =>
					createToolPause({
						sessionId: ctx.sessionId,
						turnId: ctx.turnId,
						toolUseId,
						parkHandler: (request, context) => approvalPolicy.current.handler(request, context),
						recorder: questionParks,
						pendingAnswers,
					}),
			},
			ctx.activityStore,
			eventTranslator.emitEvent,
			ctx.log,
		)

		// A background job's exit reaches the model as a notice on its next tool
		// result, and the host as an event — without either polling. Subscribed
		// for the owner the turn's jobs are bound to, so a session-owned job that
		// ends during this turn is reported here too.
		const unsubscribeExits = params.backgroundJobs?.onExit((job) => {
			if (job.owner !== jobOwner) return
			if (job.kind === 'monitor' && params.backgroundJobs) {
				// A monitor's end is told in the monitor's own words (the same
				// `describeMonitorEnd` the transcript and a single-shot run use) and
				// in the same envelope as its events, rather than as a generic exit.
				monitorNotices?.steer(
					formatMonitorEnd(job, params.backgroundJobs.monitorStats(job.id)),
					job.id,
				)
				pendingMonitorEndIds.add(job.id)
				void eventTranslator
					.emitEvent({
						type: 'background_job_exited',
						turnId: ctx.turnId,
						jobId: job.id,
						command: job.command,
						status: job.status === 'killed' ? 'killed' : 'exited',
						...(job.exitCode !== undefined ? { exitCode: job.exitCode } : {}),
						...(job.signal ? { signal: job.signal } : {}),
						monitor: {
							description: job.description ?? '',
							...(job.stopReason ? { stopReason: job.stopReason } : {}),
						},
					})
					.catch(() => {})
				return
			}
			let inlineOutput: ReturnType<NonNullable<typeof params.backgroundJobs>['read']> | undefined
			try {
				inlineOutput = params.backgroundJobs?.read(job.id)
			} catch {
				// The record is gone; the notice still stands without its output.
			}
			jobNotices?.steer(formatJobExitNotice(job, inlineOutput), job.id)
			pendingJobNoticeIds.add(job.id)
			void eventTranslator
				.emitEvent({
					type: 'background_job_exited',
					turnId: ctx.turnId,
					jobId: job.id,
					command: job.command,
					status: job.status === 'killed' ? 'killed' : 'exited',
					...(job.exitCode !== undefined ? { exitCode: job.exitCode } : {}),
					...(job.signal ? { signal: job.signal } : {}),
				})
				.catch(() => {})
		})
		// What a monitor prints reaches the model as an event on its next tool
		// result, and the host as `monitor_event`. Subscribed for the owner the
		// turn's jobs are bound to, like the exits above.
		const unsubscribeMonitorEvents = params.backgroundJobs?.onMonitorEvent((event) => {
			if (event.owner !== jobOwner) return
			let command = ''
			try {
				command = params.backgroundJobs?.get(event.jobId).command ?? ''
			} catch {
				// The record is gone; the event still stands without its command.
			}
			monitorNotices?.steer(formatMonitorEvent(event, command), event.jobId)
			pendingMonitorEventIds.add(event.id)
			void eventTranslator
				.emitEvent({
					type: 'monitor_event',
					turnId: ctx.turnId,
					jobId: event.jobId,
					eventId: event.id,
					description: event.description,
					kind: event.kind,
					text: event.text,
				})
				.catch(() => {})
		})
		const unsubscribeJobExits =
			unsubscribeExits || unsubscribeMonitorEvents
				? () => {
						unsubscribeExits?.()
						unsubscribeMonitorEvents?.()
					}
				: undefined
		let workingStateManager: WorkingStateManager | undefined
		// Normalised once, defaults applied. A host that passes a partial
		// object — a strategy and a window, nothing else — used to reach the
		// phase with `triggerThreshold` undefined, and `usage < undefined` is
		// false: the pass ran on every iteration. An absent threshold now means
		// the derived trigger (`resolveTriggerThreshold`), resolved where it is
		// compared.
		const compactionConfig = params.compactionConfig
			? CompactionConfigSchema.parse(params.compactionConfig)
			: undefined
		// The live history, so a tool can ask whether an earlier receipt is still in it.
		toolExecutor.setHistoryView(() => ctx.recorder.messages)
		if (compactionConfig && compactionConfig.strategy !== 'disabled') {
			workingStateManager = new WorkingStateManager(compactionConfig)
			toolExecutor.setWorkingStateManager(workingStateManager)
		}

		// The turn's own registry when the host passed none, so a hook's
		// annotation has somewhere to land.
		const promptContributions = params.promptContributions ?? new PromptContributionRegistry()
		if (
			turnConfig.handBack === true &&
			runtimeToolOverrides?.[HAND_BACK_TOOL_NAME] !== 'disabled' &&
			(effectiveAllowedTools?.includes(HAND_BACK_TOOL_NAME) ?? true)
		) {
			promptContributions.replace({
				id: HAND_BACK_GUIDANCE_CONTRIBUTION_ID,
				placement: 'static',
				render: () => HAND_BACK_GUIDANCE,
			})
		} else {
			promptContributions.unregister(HAND_BACK_GUIDANCE_CONTRIBUTION_ID)
		}

		const promptBuilder = new PromptBuilder({
			systemPrompt: params.systemPrompt,
			persona: params.persona,
			skills: params.skills,
			basePrompt: params.basePrompt,
			tools: toolManager,
			allowedTools: effectiveAllowedTools,
			sandboxed: params.sandboxProvider !== undefined,
			runtimeContext: params.runtimeContext,
			contributions: promptContributions,
		})

		ctx.recorder.budget?.setCostLimit(turnConfig.costLimitUsd)
		const guard = new GuardCoordinator({
			tokenBudget: turnConfig.tokenBudget,
			timeoutMs: turnConfig.timeoutMs,
			costLimitUsd: turnConfig.costLimitUsd,
			maxIterations: turnConfig.maxIterations,
		})

		const checkpointMgr = new CheckpointManager(ctx.recorder, ctx.storage.checkpoints, {
			tenantId: ctx.tenantId,
			projectId: ctx.projectId,
			sessionId: ctx.sessionId,
			turnId: ctx.turnId,
		})

		// Every checkpoint carries compaction's accumulated state, so a turn that
		// comes back in a new process can adopt it (see the restore block).
		// Without it, compaction's own justification for dropping the prior
		// `[COMPACTED CONTEXT]` block — that `serializeState` is cumulative —
		// holds within one process and fails across a resume.
		if (workingStateManager) {
			const manager = workingStateManager
			checkpointMgr.setWorkingStateSource(() => snapshotWorkingState(manager))
		}

		const resultAssembler = new ResultAssembler({
			recorder: ctx.recorder,
			planManager: ctx.planManager,
			activityStore: ctx.activityStore,
			log: ctx.log,
			emitEvent: eventTranslator.emitEvent,
			drainPending: () => eventTranslator.drainPending(),
			// Read at settle time, not now: checkpoints are written per
			// iteration, so the answer changes as the turn proceeds. A turn
			// that fails before writing one (a 429 on its first request)
			// commits the state its loop began from, so it pauses like any
			// later failure rather than failing with nothing to resume.
			resumeCheckpointId: async () =>
				checkpointMgr.lastCheckpointId ?? (await checkpointMgr.createAtLoopStart(ctx.recorder))?.id,
			// Read only to recover WHY a cancellation happened. The turn loop
			// already knows THAT it was cancelled; the origin lives on the abort
			// reason and nothing else carries it this far.
			signal: ctx.abortController.signal,
		})

		// `advisoryCtx` itself was already built above, before the
		// `ToolManager`, so its agent-tool form (if any) could join the
		// `runtime` toolset. What's left is the callback that needs state this
		// early construction cannot see yet: `workingStateManager`,
		// `effectiveAllowedTools`, `iterationOrchestrator`.
		if (advisoryCtx && params.advisory) {
			// What the turn looks like when the MODEL consults an advisor, as
			// opposed to when a trigger does. The trigger path has always passed
			// this; the tool path passed an empty context, so an advisor the model
			// asked for help saw the question and nothing else.
			//
			// `includeToolCatalog` and `useCompactedContext` are read here and
			// nowhere else. Both were declared on `AdvisoryConfig` /
			// `AdvisorDefinition` and consulted by nothing, so a host who turned
			// the catalogue off still paid for it in every advisory prompt.
			const advisoryConfig = params.advisory
			const boundAdvisoryCtx = advisoryCtx
			boundAdvisoryCtx.setCallContextProvider(() => {
				const summary =
					workingStateManager && advisoryConfig.advisors.some((a) => a.useCompactedContext)
						? serializeWorkingState(workingStateManager.getState())
						: undefined
				return {
					messages: ctx.recorder.messages,
					turn: iterationOrchestrator.getAdvisoryTurnContext(),
					...(summary !== undefined ? { workingStateSummary: summary } : {}),
					...(advisoryConfig.includeToolCatalog
						? { toolCatalog: toolManager.toLLMTools(effectiveAllowedTools) }
						: {}),
					iteration: ctx.recorder.currentIteration,
				}
			})
		}

		const iterationOrchestrator = new IterationOrchestrator({
			captureSessionEvidence,
			provider: resilientProvider,
			providerCapabilities: capabilities,
			strictCapabilities: params.strictCapabilities === true,
			...(params.parentSessionId !== undefined ? { delegated: true } : {}),
			servingMember: () => serving.current,
			turnConfig,
			...(params.stopWhen ? { stopWhen: params.stopWhen } : {}),
			...(params.prepareStep ? { prepareStep: params.prepareStep } : {}),
			...(params.beforeStep ? { beforeStep: params.beforeStep } : {}),
			...(params.onStepFinish ? { onStepFinish: params.onStepFinish } : {}),
			...(params.reviewAnswer ? { reviewAnswer: params.reviewAnswer } : {}),
			...(params.maxAnswerReviews !== undefined
				? { maxAnswerReviews: params.maxAnswerReviews }
				: {}),
			...(params.structuredOutput ? { structuredOutput: params.structuredOutput } : {}),
			...(params.parkRecordDelayMs !== undefined
				? { parkRecordDelayMs: params.parkRecordDelayMs }
				: {}),
			tools: toolManager,
			allowedTools: effectiveAllowedTools,
			showDeferredToolContext: params.contextLevel !== 'minimal',
			recorder: ctx.recorder,
			toolExecutor,
			guard,
			activityStore: ctx.activityStore,
			emitEvent: eventTranslator.emitEvent,
			drainPending: () => eventTranslator.drainPending(),
			onPendingEvents: (listener) => eventTranslator.onPendingEvents(listener),
			abortController: ctx.abortController,
			log: ctx.log,
			// Read through the box on every call, so a swap lands on the next
			// question rather than the next turn.
			resumeHandler: (request, context) => approvalPolicy.current.handler(request, context),
			takeApprovalPolicyChange: () => {
				// Taken either way, so the change is not left pending for a later turn.
				const change = approvalPolicy.takeUnannouncedChange()
				return params.announceApprovalPolicyChange === false ? undefined : change
			},
			promptContributions,
			...(params.steering ? { steering: params.steering } : {}),
			...(jobNotices ? { jobNotices } : {}),
			...(jobNotices ? { onJobNoticeDelivered: acknowledgeJobNotices } : {}),
			...(monitorNotices ? { monitorNotices } : {}),
			...(monitorNotices ? { onMonitorNoticeDelivered: acknowledgeMonitorNotices } : {}),
			...(awaitedJobs ? { awaitedJobs } : {}),
			...(params.answerWhileCallsRun && params.waitForOperator
				? { detachedCalls: new DetachedCalls(params.waitForOperator) }
				: {}),
			checkpointMgr,
			planManager: ctx.planManager,
			taskGateway: taskScheduler,
			completionInbox: params.completionInbox,
			taskStore: params.taskStore,
			// Turn-scoped. An approval is a statement about this turn's work;
			// carrying one into a later turn would be reuse nobody agreed to.
			toolGrants: new ToolGrantSet(),
			skillGrants,
			...(params.reviewAllowedCalls ? { reviewAllowedCalls: params.reviewAllowedCalls } : {}),
			...(params.perCallReview ? { perCallReview: params.perCallReview } : {}),
			// Turn-scoped for the same reason. A repeat count carried into a later
			// run is a claim about work nobody repeated, and a module-level map
			// would leak exactly that way.
			...(params.repeatCallAdvisory === false ? {} : { repeatCalls: new RepeatCallTracker() }),
			compactionConfig,
			...(params.maxOutputContinuations !== undefined
				? { maxOutputContinuations: params.maxOutputContinuations }
				: {}),
			...(params.refusalFallback !== undefined ? { refusalFallback: params.refusalFallback } : {}),
			...(params.withholdOnRefusal && params.withholdOnRefusal.length > 0
				? { withholdOnRefusal: [...params.withholdOnRefusal] }
				: {}),
			withheldKeys: new Set(params.withheldKeys ?? []),
			...(params.inboundMessages ? { inboundMessages: params.inboundMessages } : {}),
			...(params.reminders ? { reminders: params.reminders } : {}),
			...(params.durableInbound ? { durableInbound: params.durableInbound } : {}),
			...(params.resumeFromCheckpoint ? { resumedInput: queuedForThisRun } : {}),
			...(params.waitForInbound ? { waitForInbound: params.waitForInbound } : {}),
			...(params.waitForOperator ? { waitForOperator: params.waitForOperator } : {}),
			...(params.projectInstructionContext
				? { projectInstructionContext: params.projectInstructionContext }
				: {}),
			...(ctx.storage.log instanceof DiskSessionLog ? { sessionFile: ctx.storage.log.file } : {}),
			...(params.postCompactionContext
				? { postCompactionContext: params.postCompactionContext }
				: {}),
			...(params.compactionSummaryRoute
				? { compactionSummaryRoute: params.compactionSummaryRoute }
				: {}),
			...(params.compactionAskWhenUnclear ? { compactionAskWhenUnclear: true } : {}),
			...(providerContextWindow !== undefined ? { providerContextWindow } : {}),
			...(providerAutoCompactLimit !== undefined ? { providerAutoCompactLimit } : {}),
			resolveModelAutoCompactLimit: async (model) => {
				if (!modelAutoCompactLimits.has(model)) {
					modelAutoCompactLimits.set(
						model,
						await resolveProviderContextWindow(
							resilientProvider,
							model,
							ctx.abortController.signal,
							turnConfig.timeoutMs,
							log,
							'resolveAutoCompactLimit',
						),
					)
				}
				return modelAutoCompactLimits.get(model)
			},
			resolveModelContextWindow: async (model) => {
				if (!modelContextWindows.has(model)) {
					modelContextWindows.set(
						model,
						await resolveProviderContextWindow(
							resilientProvider,
							model,
							ctx.abortController.signal,
							turnConfig.timeoutMs,
							log,
						),
					)
				}
				return modelContextWindows.get(model)
			},
			workingStateManager,
			taskRouter: params.taskRouter,
			contextReducer: params.contextReducer,
			workingMemoryProvider: params.workingMemoryProvider,
			advisoryCtx,
			agentBus: params.agentBus,
			verificationGate,
			pluginManager: params.pluginManager,
			...(params.parentSessionId !== undefined ? { parentSessionId: params.parentSessionId } : {}),
			...(params.parentTurnId !== undefined ? { parentTurnId: params.parentTurnId } : {}),
			agentType: params.agentType ?? params.agentName,
		})

		const tracer = getTracer()

		// Whether the turn reached its settle. Read by the `finally` below, and
		// the only thing that distinguishes a turn that finished from one whose
		// consumer walked away — see `settleAbandonedTurn`.
		let settled = false

		const runBody = (async function* (): AsyncGenerator<SessionEvent, Turn> {
			// Parent explicitly when a caller supplied one. Without this every
			// run starts its OWN root trace, so a supervisor delegating to three
			// children produced four disconnected traces instead of one tree —
			// the same defect that made a 20-turn run show up as 21 roots before
			// iterations were parented, except across the spawn boundary, where
			// it is worse: the delegation structure is the thing you most want
			// to see.
			const runStartedAt = Date.now()

			// Read before the span is minted, because a parent can only be set
			// at creation. A resumed turn used to start a brand-new trace with no
			// link to the one that crashed, so the failure and its recovery
			// could not be put on one timeline — the turn id correlated them well
			// enough to find both by query and not well enough to see a single
			// waterfall, and for a replay fork (which mints a new turn id) not
			// even that. An explicit caller-supplied parent still wins: it is
			// the more specific statement about where this turn belongs.
			const resumedTrace = selectedResumeState
				? selectedResumeState.traceContext
				: params.resumeFromCheckpoint
					? await checkpointMgr.readTraceContext(params.resumeFromCheckpoint)
					: undefined

			const rootSpan = tracer.startSpan(
				agentTurnSpanName(params.agentName),
				{},
				parentContext(params.parentSpan ?? resumedTrace),
			)
			// Hand the turn span to the loop so every iteration parents to it.
			iterationOrchestrator.setRootSpan(rootSpan)
			// Every checkpoint from here on records the trace it was taken
			// inside, so the next resume can join this one.
			checkpointMgr.setTraceSource(() => serializeSpan(rootSpan))
			// And every park it records carries an absolute deadline, so an
			// unanswered approval cannot outlive the worker that asked for it.
			checkpointMgr.setParkTtl(turnConfig.hitlParkTtlMs)
			// A question raised from inside a tool becomes a real checkpoint
			// here. It used to park under a synthetic id nothing ever wrote, so
			// the checkpoint did not exist: nothing on disk said a human owed
			// this turn an answer, and a remote host could not observe the
			// question at all.
			questionParks.bind({
				record: async (question) => {
					try {
						const checkpoint = await checkpointMgr.create(
							ctx.recorder,
							ctx.recorder.currentIteration,
						)
						await checkpointMgr.park(checkpoint, {
							type: 'user_question',
							sessionId: ctx.sessionId,
							turnId: ctx.turnId,
							checkpointId: checkpoint.id,
							question,
						})
						await eventTranslator.emitEvent({
							type: 'user_question_asked',
							checkpointId: checkpoint.id,
							questionId: question.questionId,
							question: question.question,
						})
						return checkpoint.id
					} catch (err) {
						// A store that cannot record the park must not take the
						// tool down with it: the in-process await is still valid
						// and only the cross-process handoff is lost. Loudly,
						// because a host building an approval queue from durable
						// state will not see this question.
						ctx.log.error('Failed to record a question park — it is not resumable', {
							[NAMZU.TURN_ID]: ctx.recorder.turnId,
							'namzu.runtime.question_id': question.questionId,
							'exception.message': err instanceof Error ? err.message : String(err),
						})
						return null
					}
				},
				resolve: async (checkpointId, decision) => {
					await checkpointMgr.unpark(checkpointId, decision).catch((err: unknown) => {
						ctx.log.error('Failed to clear a recorded question park', {
							[NAMZU.TURN_ID]: ctx.recorder.turnId,
							'namzu.checkpoint.id': checkpointId,
							'exception.message': err instanceof Error ? err.message : String(err),
						})
						return null
					})
					await eventTranslator.emitEvent({
						type: 'user_question_answered',
						checkpointId,
						...(decision.action === 'answer_question' && decision.questionId !== undefined
							? { questionId: decision.questionId }
							: {}),
						answered: decision.action === 'answer_question',
					})
				},
			})
			rootSpan.setAttributes({
				[GENAI.CONVERSATION_ID]: ctx.sessionId,
				[NAMZU.TURN_ID]: ctx.recorder.turnId,
				...(params.parentSessionId !== undefined && {
					[NAMZU.SESSION_PARENT_ID]: params.parentSessionId,
				}),
				[GENAI.AGENT_NAME]: params.agentName,
				[GENAI.AGENT_ID]: params.agentId,
				[GENAI.REQUEST_MODEL]: turnConfig.model,
				[GENAI.SYSTEM]: params.provider.id,
				...agentRunAttributes(params.provider.id),
			})

			let sandbox: Sandbox | undefined
			/** Set only for `sandbox.acquire: 'concurrent' | 'on-first-use'`. */
			let deferredSandbox: DeferredSandbox | undefined
			/** How a stopped acquisition settles the turn; set where the provider is known. */
			let applyAcquisitionStop: (acquisition: SandboxAcquisitionStop) => void = () => {}
			// Decided during checkpoint restore, executed after the sandbox
			// exists — the approved tools may well need it.
			let pendingResume: PendingResumePlan | null = null
			/** The record id of the parked assistant message the plan re-appends. */
			let pendingResumeAssistantId: MessageId | undefined
			/**
			 * The cadence park this resume answered, when the decision is one the
			 * ordinary continue path carries out. See the restore path below.
			 */
			let answeredParkId: CheckpointId | undefined
			/** Tool results recovered from the transcript; see the restore path. */
			let recoveredResults: ReadonlyMap<string, { result: string; isError: boolean }> = new Map()

			try {
				// A consumer coming back gets what it missed BEFORE the turn says
				// anything new, which is the only order that lets it fold one
				// stream into one state. It follows the prelude's `open()` — which
				// took the lease and read the log's head — and precedes every emit
				// below.
				if (params.eventCursor) {
					yield* catchUpFromCursor(
						ctx.recorder,
						params.eventCursor,
						params.onEventReplay,
						(error) => {
							ctx.log.warn('Replay observer failed', {
								'exception.message': toErrorMessage(error),
							})
						},
					)
				}

				ctx.log.info('Starting query', {
					[NAMZU.TURN_ID]: ctx.recorder.turnId,
					'namzu.runtime.agent': params.agentName,
					[GENAI.REQUEST_MODEL]: turnConfig.model,
					'namzu.runtime.token_budget': turnConfig.tokenBudget,
					'namzu.runtime.activity_tracking': ctx.activityStore.enabled,
					'namzu.runtime.permission_mode': ctx.permissionMode.current,
					'namzu.runtime.resume_from_checkpoint': params.resumeFromCheckpoint ?? null,
				})

				// A child session is starting: its hooks may add context for the
				// child's turn, before the child's first prompt is seen.
				if (params.pluginManager && params.parentSessionId !== undefined) {
					const startResults = await params.pluginManager.executeHooks(
						'subagent_start',
						{
							turnId: ctx.turnId,
							sessionId: params.sessionId,
							parentSessionId: params.parentSessionId,
							...(params.parentTurnId !== undefined ? { parentTurnId: params.parentTurnId } : {}),
							agentType: params.agentType ?? params.agentName,
							signal: ctx.abortController.signal,
						},
						eventTranslator.emitEvent,
					)
					const startAnnotations = applyLifecycleHookResults('subagent_start', startResults)
					if (startAnnotations.length > 0) {
						promptContributions.replace({
							id: 'hooks:subagent_start',
							placement: 'context',
							render: () => frameOperatorHookContext(startAnnotations),
						})
					}
					yield* eventTranslator.drainPending()
				}

				// The operator's prompt, before the model sees it. A hook may
				// refuse it — the turn ends here, before a prompt is built — or add
				// to what the model is told; the addition rides the prompt as a
				// dynamic contribution so every iteration of the turn carries it.
				if (params.pluginManager) {
					const hookResults = await params.pluginManager.executeHooks(
						'user_prompt_submit',
						{
							turnId: ctx.turnId,
							sessionId: params.sessionId,
							prompt: lastPromptText(initialMessages),
							signal: ctx.abortController.signal,
						},
						eventTranslator.emitEvent,
					)
					const annotations = applyLifecycleHookResults('user_prompt_submit', hookResults)
					if (annotations.length > 0) {
						promptContributions.replace({
							id: 'hooks:user_prompt_submit',
							placement: 'context',
							render: () => frameOperatorHookContext(annotations),
						})
					}
					yield* eventTranslator.drainPending()
				}

				const contextLevel = params.contextLevel ?? 'full'
				const cacheInput = {
					systemPrompt: params.systemPrompt,
					persona: params.persona,
					skills: params.skills,
					basePrompt: contextLevel === 'full' ? params.basePrompt : undefined,
					tools: toolManager,
					allowedTools: effectiveAllowedTools,
					sandboxed: params.sandboxProvider !== undefined,
					runtimeContext: params.runtimeContext,
					contributions: promptContributions,
				}

				const segments: PromptSegments = promptCache
					? promptCache.getSystemPromptSegmented(cacheInput, contextLevel, params.workingDirectory)
					: promptBuilder.buildSegmented(contextLevel, params.workingDirectory)

				ctx.log.info('Prompt segments assembled', {
					'namzu.runtime.static_length': segments.static.length,
					'namzu.runtime.dynamic_length': segments.dynamic.length,
				})

				// The prompt floor is rebuilt every turn and never recorded:
				// `turn_started.systemPrompt` carries it.
				const pushSystemMessages = (): void => {
					ctx.recorder.pushMessage(createSystemMessage(segments.static, 'cache'), {
						transient: true,
					})
					if (segments.dynamic.length > 0) {
						ctx.recorder.pushMessage(createSystemMessage(segments.dynamic, 'ephemeral'), {
							transient: true,
						})
					}
				}
				const pushRestored = (message: Message, ids: ReadonlyMap<Message, MessageId>): void => {
					const messageId = ids.get(message)
					ctx.recorder.pushMessage(message, {
						...(messageId ? { messageId } : {}),
						restored: true,
					})
				}

				if (params.resumeFromCheckpoint) {
					const checkpoint = await checkpointMgr.restore(params.resumeFromCheckpoint)
					const projectedCheckpoint = {
						...checkpoint,
						messages: projectStateBearingHistory(checkpoint.messages, {
							pinCompaction: false,
						}),
					}
					await eventTranslator.resumeTurn(checkpoint.id)
					yield* eventTranslator.drainPending()

					// Budgets are properties of the TURN, not of the process hosting
					// it. The checkpoint already carried all three; they were
					// written and then discarded on the way back in, so a turn
					// recalled at $4.80 of a $5 cap came back with a fresh $5 and
					// a fresh timeout clock. Restore before the first iteration so
					// a resumed turn that is already over budget stops immediately.
					ctx.recorder.restoreUsage(
						checkpoint.document.tokenUsage,
						checkpoint.document.costInfo,
						checkpoint.document.guards.iteration,
					)
					guard.restoreElapsed(checkpoint.document.guards.elapsedMs)

					// Adopt the working state the earlier summary was built from.
					// The `[COMPACTED CONTEXT]` block below is preserved precisely
					// because it is the only surviving record of the history the
					// first pass deleted — and without this, the NEXT compaction
					// would drop it and replace it with a summary covering only
					// what happened after the resume, silently losing the turn's
					// first hour.
					if (workingStateManager && checkpoint.document.workingState && compactionConfig) {
						const revived = restoreWorkingState(checkpoint.document.workingState, compactionConfig)
						workingStateManager.replaceState(revived.getState())
						ctx.log.info('Restored compaction working state from checkpoint', {
							[NAMZU.TURN_ID]: ctx.recorder.turnId,
							'namzu.checkpoint.id': checkpoint.id,
							'namzu.runtime.slots': workingStateManager.slotCount(),
						})
					}
					ctx.log.info('Restored budgets from checkpoint', {
						[NAMZU.TURN_ID]: ctx.recorder.turnId,
						'namzu.checkpoint.id': checkpoint.id,
						'namzu.usage.total_tokens': checkpoint.document.tokenUsage.totalTokens,
						'namzu.runtime.total_cost': checkpoint.document.costInfo.totalCost,
						[NAMZU.ITERATION]: checkpoint.document.guards.iteration,
						'namzu.runtime.elapsed_ms': checkpoint.document.guards.elapsedMs,
					})

					pushSystemMessages()

					// A human answered the park in a different process; apply that
					// answer to the tool calls they were actually shown. Without
					// this the repair below throws the approval away and the model
					// re-decides, so "yes, delete that row" degrades into "ask
					// again and hope it asks for the same thing".
					pendingResume =
						params.pendingDecision && projectedCheckpoint.pending
							? planPendingResume(projectedCheckpoint, params.pendingDecision, ctx.log)
							: null

					// The park this resume ANSWERS even though there is no plan to
					// carry the decision out through.
					//
					// `planPendingResume` covers the two arms whose decision has to
					// reach something — the calls a `tool_review` park is about, the
					// tool a `user_question` park is inside. An `iteration_checkpoint`
					// park has neither, so it returns no plan, and the unpark further
					// down — which ran only when there was one — never fired for it.
					// A turn that parked on the cadence, was resumed with
					// `{action: 'continue'}` and went on to finish its work therefore
					// kept reporting an OUTSTANDING park to `findPendingCheckpoint`,
					// so a second resume of the finished turn was refused with
					// `awaiting-decision` for a decision already taken, and because
					// `prune` skips an unresolved park the row could no longer be
					// collected by anything.
					//
					// The decision IS carried out here — continuing is exactly what
					// the loop below does, and a plan verdict is the answer to the
					// question the plan park asked — so the park is resolved at the
					// same point and with the same meaning "resolved" carries
					// everywhere else: the record stays, and only its pending state
					// ends. A `pause` is deliberately not resolved: it holds the
					// park rather than answering it, which is how the live path
					// treats it too. `answersParkOf` is the whole map, park type to
					// answering decision, so an arm cannot go missing by being
					// absent from a condition again — which is how the plan arm
					// leaked a finished turn's park.
					//
					// Resolving it does not depend on the resumed process being able
					// to act on it, and that is deliberate: the plan's own fate is a
					// separate defect (nothing restores a plan on the resume path at
					// all, so the new process has none to approve, execute or
					// reject) and making the resolution wait for it would leave the
					// row outstanding for exactly the turns that need it cleared.
					const parked = projectedCheckpoint.pending
					answeredParkId =
						params.pendingDecision &&
						parked !== undefined &&
						parked.resolvedAt === undefined &&
						answersParkOf(parked.request.type, params.pendingDecision)
							? projectedCheckpoint.id
							: undefined

					// Recover completed observations and explicitly unknown outcomes.
					// A recorded start is not proof that its external effect failed.
					const unanswered = interruptedToolCalls(projectedCheckpoint.messages)
					recoveredResults =
						unanswered.length > 0
							? await recoverCompletedCalls(ctx.recorder, unanswered, ctx.log, {
									answers: pendingResume?.answers,
									signal: ctx.abortController.signal,
								})
							: new Map()

					// Preserve both known and unknown outcomes before continuing calls
					// whose absence of a start was established by a complete scan.
					if (!pendingResume && recoveredResults.size > 0) {
						pendingResume = planCrashResume(projectedCheckpoint, recoveredResults, ctx.log)
					}

					// An incomplete turn with a durable owner is NOT abandoned. A
					// pending decision or crash-resume plan re-appends that exact
					// assistant with real/denied/recovered results below. Remove it
					// from the generic pass so no synthetic result competes with the
					// authority that still owns the call. Everything else is abandoned
					// history and is repaired conservatively rather than deleted.
					pendingResumeAssistantId = pendingResume
						? checkpoint.messageIds.get(pendingResume.assistant)
						: undefined
					const abandonedCheckpointMessages = pendingResume
						? withoutOwnedResumeTurn(projectedCheckpoint.messages, pendingResume.assistant)
						: projectedCheckpoint.messages
					const checkpointRepair = repairToolMessageHistory(abandonedCheckpointMessages)
					const restoredMessages = checkpointRepair.messages
					if (toolHistoryRepairChanged(checkpointRepair.report)) {
						pendingHistoryRepairs.push({
							source: 'abandoned-checkpoint',
							report: checkpointRepair.report,
						})
						ctx.log.warn('Repaired abandoned tool history while restoring a checkpoint', {
							[NAMZU.TURN_ID]: ctx.recorder.turnId,
							'namzu.checkpoint.id': checkpoint.id,
							'namzu.history.source': 'abandoned-checkpoint',
							'namzu.history.duplicate_tool_results_removed':
								checkpointRepair.report.duplicateToolResultsRemoved,
							'namzu.history.orphaned_tool_results_removed':
								checkpointRepair.report.orphanedToolResultsRemoved,
							'namzu.history.synthetic_tool_results_inserted':
								checkpointRepair.report.syntheticToolResultsInserted,
						})
					}

					// The ledger is process state and a resumed turn starts with an empty
					// one, so until something reads a file again this turn knows nothing
					// about files the conversation already wrote in full — and re-reads
					// them. Rebuilt from the REPAIRED history, which is what the model
					// is about to be shown, rather than from the checkpoint's own
					// messages — plus whatever of the owned resume turn actually ran,
					// which the repaired list does not carry; see
					// `withOwnedResumeOutcomes`. Reads no file's content: every
					// fingerprint recovered here is still checked against the real one
					// at mutation time.
					try {
						await toolExecutor.seedFileObservations(
							pendingResume
								? withOwnedResumeOutcomes(
										restoredMessages,
										pendingResume.assistant,
										recoveredResults,
									)
								: restoredMessages,
							params.sandboxProvider !== undefined,
						)
					} catch (err: unknown) {
						// A ledger that could not be rebuilt is the empty one every resume
						// used to get, so the turn continues without its witnesses and the
						// model reads what it needs. Failing the resume over it would trade
						// a conversation that works for one that does not, to protect an
						// optimisation. Said out loud all the same, because a seeding that
						// failed and one that found nothing are otherwise the same silence.
						ctx.log.debug('Could not rebuild the file observation ledger on resume', {
							[NAMZU.TURN_ID]: ctx.recorder.turnId,
							'namzu.checkpoint.id': checkpoint.id,
							'exception.message': err instanceof Error ? err.message : String(err),
						})
					}

					for (const msg of restoredMessages) {
						if (msg.role === 'system') {
							// Re-push the FRESH static/dynamic floor (done above) but PRESERVE
							// the two system messages that carry irreplaceable run state: the
							// `[COMPACTED CONTEXT]` summary is the only surviving record of the
							// older history a compaction pass deleted, and the working-memory
							// slot pins the produced-artifact ledger. Dropping every system
							// message on restore silently lost both on resume.
							if (isCompactionMessage(msg.content) || isWorkingMemoryMessage(msg.content)) {
								pushRestored(msg, checkpoint.messageIds)
							}
							continue
						}
						pushRestored(msg, checkpoint.messageIds)
					}

					// The queue, on the resume path too. It is drained
					// unconditionally above, so leaving this out would take a
					// host's "start with this" off the record and deliver it
					// nowhere — the one outcome a durable queue must not have.
					//
					// AFTER the restored history rather than before it: on a
					// resume the conversation already exists, and a message left
					// for "the next turn" is the newest thing said, not the oldest.
					for (const queued of queuedForThisRun) ctx.recorder.pushMessage(queued)
				} else if (params.continuationMode) {
					for (const msg of initialMessages) pushRestored(msg, historyIds)
				} else {
					pushSystemMessages()
					for (const msg of initialMessages) {
						if (msg.role === 'system') {
							// A fresh turn rebuilds its current static/dynamic prompt above,
							// so arbitrary historical system messages stay out. These two
							// are different: they are conversation STATE, and dropping them
							// deletes the only surviving record of compacted history or the
							// produced-artifact ledger. A compaction summary arriving from a
							// prior turn is pinned because this new WorkingStateManager cannot
							// prove it has reconstructed equivalent state yet.
							if (isCompactionMessage(msg.content)) {
								// Pinned by the prelude already; a copy would lose its record id.
								pushRestored(msg.retain ? msg : { ...msg, retain: true }, historyIds)
							} else if (isWorkingMemoryMessage(msg.content)) {
								pushRestored(msg, historyIds)
							}
							continue
						}
						pushRestored(msg, historyIds)
					}
				}
				// Fresh and continuation histories seed the same operator state.
				// A worker report or project-policy message may have role `user`,
				// but it must not become the task or an operator requirement.
				// Resume restores this state and adopts only its newer queue arrivals.
				if (!params.resumeFromCheckpoint && workingStateManager) {
					let isFirstUserMessage = true
					for (const message of initialMessages) {
						if (!isOperatorUserMessage(message) || !message.content.trim()) continue
						extractFromUserMessage(workingStateManager, message, isFirstUserMessage)
						isFirstUserMessage = false
					}
				}

				const assembledPrompt =
					segments.dynamic.length > 0
						? `${segments.static}\n\n---\n\n${segments.dynamic}`
						: segments.static

				toolExecutor.setSystemPromptView(() => assembledPrompt)
				ctx.recorder.markRunning()
				// A resumed turn already began; `turn_resuming` above continued it.
				if (!params.resumeFromCheckpoint) {
					await eventTranslator.beginTurn({
						systemPrompt: assembledPrompt,
						...(params.origin ? { origin: params.origin } : {}),
						...(params.abandonInterrupted ? { abandonInterrupted: true } : {}),
					})
				}
				yield* eventTranslator.drainPending()

				// Pre-run materialization can observe cancellation before TurnContext
				// exists. The exact input has now been seeded and the turn is writable;
				// hand the cancellation to the normal terminal path before invoking
				// any host callback, guardrail, plugin, sandbox, or provider. Those
				// boundaries are not all cooperative and must not regain withdrawn
				// authority merely because the turn record still had to be created.
				ctx.abortController.signal.throwIfAborted()
				// A restored assistant/tool pair cannot be split by a user-role arrival.
				// Its pending results are applied below, before the loop drains input.
				if (!pendingResume) await iterationOrchestrator.deliverInitialDurable()

				// Handed over here, and the position is load-bearing in three
				// directions. It has to follow `wirePlanManager`, or a host that
				// builds its plan in this callback does it into silence. It has to
				// follow `recorder.init()` and `turn_started`, because plan events append
				// to that durable turn. It also has to follow the pre-model abort fence:
				// a callback invoked after attachment resolution observed cancellation
				// would regain withdrawn authority and could replace the cancellation
				// with its own failure. This is still before the iteration loop, which
				// is the guarantee the callback makes.
				params.onContextCreated?.({ planManager: ctx.planManager })

				// The box is handed out HERE, after `turn_started`, and the position
				// is load-bearing rather than tidy. It moved twice:
				//
				//  1. Beside the box's construction — a host that called `set`
				//     synchronously reached `eventTranslator` inside its temporal
				//     dead zone and killed the turn before it started.
				//  2. Beside the translator's construction — the translator existed,
				//     but the turn directory did not, so the durable append hit
				//     ENOENT on `transcript.jsonl`.
				//
				// Both were found by the test that takes the box and immediately
				// swaps the policy, which is not an exotic host: it is the shape of
				// "start unattended" wiring. A policy change is durably recorded
				// before it takes effect, so the handout cannot precede the turn
				// being writable.
				params.onApprovalPolicy?.(approvalPolicy)

				// History repair happens before the turn manager sees the first model
				// request, but its durable event cannot precede turn_started: there is no
				// writable run log until that event initializes it. Emit the measured
				// counts here, still before any provider call, so hosts can tell that the
				// model received a repaired projection rather than the raw history.
				for (const repair of pendingHistoryRepairs) {
					await eventTranslator.emitEvent({
						type: 'message_history_repaired',
						turnId: ctx.recorder.turnId,
						source: repair.source,
						...repair.report,
					})
					yield* eventTranslator.drainPending()
				}

				// Surface capability degradation to the host as run events —
				// explicit, not silent (the log.warn above fires at setup time;
				// this is the machine-readable channel).
				if (stripToolSurfaces) {
					await eventTranslator.emitEvent({
						type: 'capability_warning',
						turnId: ctx.recorder.turnId,
						capability: 'tools',
						providerId: params.provider.id,
						message: `Provider '${params.provider.id}' does not support tools — ${registeredToolCount} registered tool(s) were stripped from the prompt and request.`,
					})
					yield* eventTranslator.drainPending()
				}
				if (attachmentMessageCount > 0) {
					await eventTranslator.emitEvent({
						type: 'capability_warning',
						turnId: ctx.recorder.turnId,
						capability: 'vision',
						providerId: params.provider.id,
						...(textOnlyModel ? { model: turnConfig.model } : {}),
						message: textOnlyModel
							? `Model '${turnConfig.model}' on provider '${params.provider.id}' reads text only — image attachments on ${attachmentMessageCount} user message(s) will not reach the model.`
							: `Provider '${params.provider.id}' does not support vision — image attachments on ${attachmentMessageCount} user message(s) will not reach the model.`,
					})
					yield* eventTranslator.drainPending()
				}
				if (documentMessageCount > 0) {
					await eventTranslator.emitEvent({
						type: 'capability_warning',
						turnId: ctx.recorder.turnId,
						capability: 'documents',
						providerId: params.provider.id,
						message: `Provider '${params.provider.id}' does not support documents — document attachments on ${documentMessageCount} user message(s) will not reach the model.`,
					})
					yield* eventTranslator.drainPending()
				}

				if (params.pluginManager) {
					const hookResults = await params.pluginManager.executeHooks(
						'turn_start',
						{
							sessionId: ctx.sessionId,
							turnId: ctx.turnId,
							signal: ctx.abortController.signal,
						},
						eventTranslator.emitEvent,
					)
					applyLifecycleHookResults('turn_start', hookResults)
					yield* eventTranslator.drainPending()
				}

				// Checked whether or not a provider is present: a host that mistypes the
				// option should hear about it before it wires a provider in, not after.
				const acquireMode: SandboxAcquireMode = turnConfig.sandbox?.acquire ?? 'eager'
				if (
					acquireMode !== 'eager' &&
					acquireMode !== 'concurrent' &&
					acquireMode !== 'on-first-use'
				) {
					throw new NamzuError({
						code: 'invalid_config',
						message: `sandbox.acquire must be 'eager', 'concurrent' or 'on-first-use'; received ${String(acquireMode)}`,
						details: { acquire: String(acquireMode) },
					})
				}
				// --- Sandbox lifecycle: create before iteration loop ---
				if (params.sandboxProvider) {
					const rootAtCwd = turnConfig.sandbox?.workspace === 'working-directory'
					// Checked against what the CALLER passed, not against `ctx.cwd`.
					// `ctx.cwd` falls back to `process.cwd()`, so reading it here
					// would silently root the sandbox at whatever directory the
					// host process happens to be in — which is not the directory
					// anybody asked to confine, and is worse than the temp dir the
					// caller declined. Refused before the sandbox exists, and not
					// downgraded to ephemeral: a caller who asked for confinement
					// of a specific tree and quietly got an empty one has been
					// told their files are protected by something that is not
					// looking at them.
					if (rootAtCwd && params.workingDirectory === undefined) {
						throw new NamzuError({
							code: 'invalid_config',
							message:
								"sandbox.workspace is 'working-directory' but this turn has no workingDirectory. Pass one, or use the default 'ephemeral' — the kernel will not fall back to a temp directory, because that would confine a directory you did not name.",
							details: { workspace: 'working-directory' },
						})
					}
					if (rootAtCwd && !params.sandboxProvider.workspaceModes?.includes('working-directory')) {
						throw new NamzuError({
							code: 'invalid_config',
							message: `Sandbox provider '${params.sandboxProvider.id}' does not advertise working-directory workspace support. Refusing instead of passing a project path the provider may ignore.`,
							details: {
								providerId: params.sandboxProvider.id,
								workspace: 'working-directory',
							},
						})
					}
					const sandboxProvider = params.sandboxProvider
					const startAcquisition = (signal: AbortSignal) =>
						acquireSandbox({
							provider: sandboxProvider,
							config: {
								...(rootAtCwd ? { workingDirectory: ctx.cwd } : {}),
								...(rootAtCwd && params.additionalDirectories?.length
									? { additionalDirectories: params.additionalDirectories }
									: {}),
								timeoutMs: turnConfig.sandbox?.timeoutMs,
								memoryLimitMb: turnConfig.sandbox?.memoryLimitMb,
								maxProcesses: turnConfig.sandbox?.maxProcesses,
							},
							signal,
							timeoutMs: guard.remainingUntilTimeoutMs(),
							teardownTimeoutMs: sandboxTeardownTimeoutMs,
							onLateTeardown: (result) => {
								if (result.kind === 'destroyed') {
									ctx.log.info('Late sandbox allocation was destroyed after the turn stopped', {
										[NAMZU.TURN_ID]: ctx.turnId,
									})
									return
								}
								ctx.log.error('Late sandbox allocation did not stop cleanly', {
									[NAMZU.TURN_ID]: ctx.turnId,
									...errorAttributes(result.error),
								})
							},
						})
					const publishSandbox = async (acquired: Sandbox): Promise<void> => {
						sandbox = acquired
						toolExecutor.setSandbox(acquired)

						await eventTranslator.emitEvent({
							type: 'sandbox_created',
							turnId: ctx.turnId,
							sandboxId: acquired.id,
							environment: acquired.environment,
						})
					}
					const logSandboxCreated = (acquired: Sandbox): void => {
						ctx.log.info('Sandbox created for run', {
							'namzu.sandbox.id': acquired.id,
							'namzu.execution.environment': acquired.environment,
							'namzu.runtime.root_dir': acquired.rootDir,
						})
					}
					applyAcquisitionStop = (acquisition) => {
						if (acquisition.createPending) {
							ctx.log.warn(
								'Sandbox creation was unsettled when the turn stopped; any returned handle will be released, but a remote allocation hidden behind a lost response requires provider-side reconciliation or a fleet reaper',
								{
									[NAMZU.TURN_ID]: ctx.turnId,
									'namzu.sandbox.provider_id': sandboxProvider.id,
								},
							)
						}
						if (acquisition.kind === 'cancelled') {
							ctx.recorder.markCancelled()
						} else {
							ctx.recorder.setStopReason('timeout')
							ctx.log.warn('Sandbox creation exhausted the turn timeout', {
								[NAMZU.TURN_ID]: ctx.turnId,
								'namzu.sandbox.provider_id': sandboxProvider.id,
								...errorAttributes(acquisition.error),
							})
						}
					}
					if (acquireMode === 'eager') {
						const acquisition = await startAcquisition(ctx.abortController.signal)
						if (acquisition.kind !== 'created') {
							applyAcquisitionStop(acquisition)
							yield* resultAssembler.completeTurn(rootSpan)
							// The turn HAS settled, so the outer `finally` must not read
							// this as an abandonment — it would persist a second time.
							settled = true
							return await resultAssembler.finalize()
						}
						await publishSandbox(acquisition.sandbox)
						yield* eventTranslator.drainPending()
						logSandboxCreated(acquisition.sandbox)
					} else {
						// The handle is published, and `sandbox_created` emitted, when
						// the provider answers. Until then the executor holds tool
						// admission on the gate, so nothing runs without it.
						const deferred = createDeferredSandbox({
							turnSignal: ctx.abortController.signal,
							acquire: startAcquisition,
							publish: async (acquired) => {
								await publishSandbox(acquired)
								logSandboxCreated(acquired)
							},
						})
						deferredSandbox = deferred
						toolExecutor.setSandboxGate(() => deferred.ensure())
						if (acquireMode === 'concurrent') deferred.start()
					}
				}

				// Before the first model call: the cheapest place to refuse, since
				// nothing has been spent. Previously unreachable — `turn_start`
				// fires with only `{ sessionId, turnId }` and `turn_started` carries only the
				// system prompt, so no hook could see the user's message.
				const inputVerdict = await runInputGuardrails(
					params.inputGuardrails,
					{
						sessionId: ctx.sessionId,
						turnId: ctx.turnId,
						messages: ctx.recorder.messages,
						...(segments?.static ? { systemPrompt: segments.static } : {}),
					},
					ctx.log,
				)
				if (inputVerdict.blocked) {
					await eventTranslator.emitEvent({
						type: 'guardrail_triggered',
						turnId: ctx.turnId,
						stage: 'input',
						action: 'block',
						...(inputVerdict.name ? { guardrail: inputVerdict.name } : {}),
						...(inputVerdict.reason ? { reason: inputVerdict.reason } : {}),
					})
					yield* eventTranslator.drainPending()
					// A guardrail block is a refusal — first-class in the audit trail
					// (LOG-14, design §5), not merely a SessionEvent a host happens to be
					// subscribed to when it fires.
					await ctx.recorder.recordAudit({
						what: { action: 'guardrail:input', resource: inputVerdict.name },
						outcome: 'refused',
						reason: inputVerdict.reason ?? 'blocked by an input guardrail',
						...(params.persona?.identity.role ? { persona: params.persona.identity.role } : {}),
					})
					ctx.recorder.setStopReason('input_guardrail')
					ctx.recorder.setLastError(inputVerdict.reason ?? 'blocked by an input guardrail')
					yield* resultAssembler.completeTurn(rootSpan)
					// Same two lines as the sandbox path above, and for the same
					// reasons — with one that path does not have. This return used to
					// hand back `getRun()` without persisting, so the terminal state
					// reached the disk only because the abandonment path found
					// `settled` false and settled it a second time. A branch that
					// exists for runs which did NOT settle must not be the reason a
					// settled one is written down.
					settled = true
					return await resultAssembler.finalize()
				}

				// Honor the approval a human already gave, before the loop's
				// first model call. The sandbox exists by now, so an approved
				// tool that needs one gets it.
				if (pendingResume) {
					ctx.log.info('Applying a pending HITL decision to the checkpointed tool calls', {
						[NAMZU.TURN_ID]: ctx.turnId,
						'namzu.tool.names': pendingResume.response.message.toolCalls?.map(
							(tc) => tc.function.name,
						),
						'namzu.runtime.denied': pendingResume.denials.size,
					})
					// Hand the recorded answer to the already-built tool. The tool
					// closed over its registry when the agent was constructed,
					// long before this turn existed, so the answers are copied in
					// rather than passed down.
					if (pendingResume.answers) {
						for (const [questionId, answer] of pendingResume.answers.entries()) {
							pendingAnswers.set(questionId, answer)
						}
					}

					// The parked batch runs here, outside the loop's own steps, so
					// the outcome record is told about it here.
					await iterationOrchestrator.outcomeBefore(pendingResume.response)
					const resumedBatch = await applyPendingResume(
						pendingResume,
						ctx.recorder,
						toolExecutor,
						recoveredResults,
						pendingResumeAssistantId,
					)
					iterationOrchestrator.setResumedToolResults(resumedBatch.results)
					await iterationOrchestrator.outcomeObserve(
						ctx.recorder.currentIteration,
						pendingResume.response,
						resumedBatch.results,
					)
					yield* eventTranslator.drainPending()
				}

				// The decision has now actually been carried out, so the park it
				// answered is no longer outstanding. Without this the checkpoint
				// keeps reporting `pending` with no `resolvedAt`, and an approval
				// queue re-serves a call that already ran — or a question already
				// answered — which defeats the entire point of recording the park.
				//
				// Two arms reach this point, and being outside `if (pendingResume)`
				// is what the second one needs. One is a plan whose decision was
				// applied to a batch above. The other is the cadence arm, for which
				// `planPendingResume` rightly produces no plan because the loop
				// resuming IS its decision being carried out (`answeredParkId`, set
				// on the restore path). Resolving only the first left a finished turn
				// reporting `awaiting-decision` forever.
				//
				// What is RECORDED depends on which of the two produced the plan. A
				// recovery plan means the batch was answered by the crash path
				// rather than by the decision — the calls the human was asked about
				// were closed with explicitly unknown outcomes — so the human's
				// answer must not be written down as what ended the park. The park is
				// still resolved: the question is moot, and leaving it outstanding
				// would have `findPendingCheckpoint` serve it as the newest
				// outstanding park, so a host resuming it would rewind this turn to
				// the checkpoint the crash happened on and re-execute a batch the turn
				// has long since moved past.
				const resolvedCheckpointId = pendingResume?.checkpointId ?? answeredParkId
				const recordedDecision =
					pendingResume?.source === 'recovery' && params.pendingDecision
						? supersededByRecovery(params.pendingDecision)
						: params.pendingDecision
				if (recordedDecision && resolvedCheckpointId) {
					await checkpointMgr
						.unpark(resolvedCheckpointId, recordedDecision)
						.catch((err: unknown) => {
							ctx.log.error('Applied a pending decision but failed to clear the park', {
								[NAMZU.TURN_ID]: ctx.turnId,
								'namzu.checkpoint.id': resolvedCheckpointId,
								'exception.message': err instanceof Error ? err.message : String(err),
							})
							return null
						})
					// A decision about one call of a batch answered the batch: the
					// batch's other open questions are moot.
					if (pendingResume?.partial && params.pendingDecision) {
						const batchIds = new Set(
							pendingResume.response.message.toolCalls?.map((call) => call.id) ?? [],
						)
						await checkpointMgr
							.supersedeBatchParks(
								batchIds,
								resolvedCheckpointId,
								supersededByRecovery(params.pendingDecision),
							)
							.catch((err: unknown) => {
								ctx.log.error('Applied a pending decision but failed to clear its sibling parks', {
									[NAMZU.TURN_ID]: ctx.turnId,
									'exception.message': err instanceof Error ? err.message : String(err),
								})
								return 0
							})
					}
				}

				yield* iterationOrchestrator.runLoop()

				// A turn that never needed the sandbox still settles it: a failure or
				// a timeout ends the turn the way an eager acquisition would have, and
				// a handle that arrives after that is released by the lifecycle.
				if (deferredSandbox) {
					await deferredSandbox.settle()
					yield* eventTranslator.drainPending()
				}

				yield* finalizeTurn({
					ctx,
					params,
					eventTranslator,
					takeSteps: () => iterationOrchestrator.getSteps(),
					takeOutcome: () => iterationOrchestrator.takeOutcome(),
					turnEndHooksFired: () => iterationOrchestrator.turnEndHooksFired,
					workingStateManager,
					resultAssembler,
					rootSpan,
				})
			} catch (err) {
				// A deferred acquisition stopped (cancelled, or out of time) and the
				// turn found out at its first tool call or at its end. Settled the
				// way the eager path settles it, with nothing else to report.
				if (err instanceof SandboxAcquisitionStopped) {
					applyAcquisitionStop(err.acquisition)
					yield* eventTranslator.drainPending()
					yield* resultAssembler.completeTurn(rootSpan)
					settled = true
					return await resultAssembler.finalize()
				}
				// Another turn is active in this session: nothing of this turn was
				// written, so there is nothing to settle. The caller gets the
				// refusal itself.
				if (isTurnInProgressError(err) && !ctx.recorder.isActive) throw err
				// A failed turn still spent its steps; report them.
				ctx.recorder.setSteps(iterationOrchestrator.getSteps())
				ctx.recorder.setOutcome(await iterationOrchestrator.takeOutcome())
				await executeUserInterruptHooks(err)
				yield* eventTranslator.drainPending()
				await executeTurnFailureHooks(err)
				yield* eventTranslator.drainPending()
				yield* resultAssembler.handleError(err, rootSpan)
			} finally {
				// A pending acquisition is withdrawn and awaited first, so a handle
				// that arrives now is either published (and released below) or
				// handed to the late-teardown path. Nothing is left allocated.
				await deferredSandbox?.cancel()
				yield* releaseTurnResources({
					ctx,
					eventTranslator,
					unsubscribeJobExits,
					unsubscribeTaskStore,
					awaitedJobs,
					backgroundJobs: params.backgroundJobs,
					backgroundJobOwner: params.backgroundJobOwner,
					questionParks,
					workingStateManager,
					promoteMemory: params.promoteMemory,
					sandbox,
					sandboxTeardownTimeoutMs,
					runStartedAt,
					rootSpan,
				})
			}

			// Reached only by a turn that settled on its own terms. `finalize()` is
			// the only thing in this body that writes the durable half of the turn,
			// and a `return` completion arriving from a consumer (`break` out of
			// `for await`, `gen.return()`) runs the `finally` above and stops short
			// of here. The flag is what tells the two apart, and this is one of
			// three sites that set it — the sandbox-acquisition and input-guardrail
			// returns settle early and set it there. Set before the await rather
			// than after, because a store that throws on the way out must not send
			// the abandonment path over the same broken ground.
			settled = true
			return await resultAssembler.finalize()
		})()

		try {
			return yield* runBody
		} finally {
			if (!settled) await settleAbandonedTurn(ctx.recorder, eventTranslator, ctx.log)
		}
	} finally {
		try {
			disposeToolManager?.()
		} finally {
			unsubscribeChildSessions?.()
			// The lease `open()` took in the prelude; a caller-supplied lease is the
			// caller's to give back.
			await ctx.recorder.release()
		}
	}
}

/**
 * Write a durable record for a turn whose consumer walked away.
 *
 * `for await (… ) break` and an explicit `gen.return()` both end the turn
 * body early. Everything the body's `finally` owns still happens — jobs are
 * killed, the sandbox is destroyed, the span ends — and then the generator
 * stops without settling. Without this the log would end mid-turn, and the
 * turn would read as `interrupted` for a process that is gone.
 *
 * - A turn that already settled, or already paused, is left as it stands.
 * - A turn parked on a decision (an open `decision_requested`) is PAUSED on
 *   that checkpoint: a park is a promise to a human that outlives the
 *   consumer, and `resumeSession` continues it once the answer arrives.
 * - Any other turn is settled `cancelled` (`turn_completed`): it did not
 *   complete and nothing failed; its consumer stopped reading.
 *
 * Never throws. It runs while an exception may already be unwinding, and a
 * log that cannot be written must not replace the turn's real failure.
 */
async function settleAbandonedTurn(
	recorder: TurnRecorder,
	eventTranslator: EventTranslator,
	log: Logger,
): Promise<void> {
	try {
		if (recorder.isClosed || recorder.isPaused || !recorder.isActive) return
		await recorder.flush()
		const parked = await findPendingCheckpoint(recorder.log, {
			turnId: recorder.turnId,
		})
		if (parked) {
			recorder.setStopReason('paused')
			await eventTranslator.emitEvent({
				type: 'turn_paused',
				checkpointId: parked.checkpointId,
				reason: 'The consumer stopped reading while the turn was awaiting a decision.',
			})
			await recorder.persist()
			log.info('Abandoned turn left paused for a human to answer', {
				[NAMZU.TURN_ID]: recorder.turnId,
				'namzu.checkpoint.id': parked.checkpointId,
				'namzu.runtime.park_type': parked.pending.request.type,
			})
			return
		}
		if (!isTerminalStatus(recorder.status)) recorder.markCancelled()
		await eventTranslator.emitEvent({
			type: 'turn_completed',
			result: recorder.getTurn().result ?? '',
			...(recorder.stopReason ? { stopReason: recorder.stopReason } : {}),
			settlement: recorder.settlement(recorder.status === 'cancelled' ? 'cancelled' : 'completed'),
		})
		await recorder.persist()
		log.info('Abandoned turn recorded as cancelled', {
			[NAMZU.TURN_ID]: recorder.turnId,
		})
	} catch (err) {
		log.error('Failed to record the end of an abandoned turn', {
			[NAMZU.TURN_ID]: recorder.turnId,
			'exception.message': err instanceof Error ? err.message : String(err),
		})
	}
}

type DrainQueryParams = Omit<QueryParams, 'resumeHandler'> & {
	resumeHandler?: ResumeHandler
}

async function drainPreparedQuery(
	fullParams: QueryParams,
	listener?: SessionEventListener,
): Promise<Turn> {
	const gen = query(fullParams)
	let result = await gen.next()

	while (!result.done) {
		if (listener) {
			await listener(result.value)
		}
		result = await gen.next()
	}

	return result.value
}

export async function drainQuery(
	params: Omit<QueryParams, 'resumeHandler'> & {
		resumeHandler?: ResumeHandler
	},
	listener?: SessionEventListener,
): Promise<Turn> {
	const fullParams: QueryParams = {
		...params,
		resumeHandler: params.resumeHandler ?? autoApproveHandler,
	}
	return await drainPreparedQuery(fullParams, listener)
}

/** @internal Canonical resume state already selected by `resumeSession`. */
export async function drainQueryWithSelectedResumeState(
	params: DrainQueryParams,
	state: SelectedResumeState,
	listener?: SessionEventListener,
): Promise<Turn> {
	const fullParams: QueryParams = {
		...params,
		resumeHandler: params.resumeHandler ?? autoApproveHandler,
	}
	if (fullParams.resumeFromCheckpoint !== state.checkpointId) {
		throw new Error('The selected resume state does not match the requested checkpoint.')
	}
	assertSelectedResumeAttribution(fullParams, state)
	selectedResumeStates.set(fullParams, state)
	return await drainPreparedQuery(fullParams, listener)
}

function assertSelectedResumeAttribution(params: QueryParams, state: SelectedResumeState): void {
	const mismatchedFields: string[] = []
	if (params.turnId !== state.turnId) mismatchedFields.push('turnId')
	if (params.sessionId !== state.sessionId) mismatchedFields.push('sessionId')
	if (params.topicId !== state.topicId) mismatchedFields.push('topicId')
	if (params.projectId !== state.projectId) mismatchedFields.push('projectId')
	if (params.tenantId !== state.tenantId) mismatchedFields.push('tenantId')
	if (params.parentSessionId !== state.parentSessionId) mismatchedFields.push('parentSessionId')
	if (mismatchedFields.length === 0) return

	throw new NamzuError({
		code: 'invalid_config',
		message: 'The selected resume state does not match the turn attribution supplied to the query.',
		details: { fields: mismatchedFields },
	})
}

function withDeferredDiscoveryTool(
	tools: ToolManager,
	allowedTools?: string[],
): string[] | undefined {
	if (!allowedTools) return undefined
	if (allowedTools.includes(SearchToolsTool.name)) return allowedTools

	const allowedHasDeferred = allowedTools.some(
		(name) => tools.has(name) && tools.availability(name) === 'deferred',
	)
	if (!allowedHasDeferred) return allowedTools

	if (!tools.has(SearchToolsTool.name)) return allowedTools
	if (tools.availability(SearchToolsTool.name) !== 'active') return allowedTools

	return [...allowedTools, SearchToolsTool.name]
}
