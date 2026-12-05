// Public runtime surface of `@namzu/sdk`.
//
// Every runtime value a consumer might need: classes (agents, managers,
// stores, registries), functions (helpers, ID generators, runtime entry
// points), zod schemas, constants, error classes. The three-bucket taxonomy
// was ratified in ses_011-sdk-public-surface §4.2.
//
// Rule: no type-only exports here (types live in public-types.ts). No tool
// definitions or builders (tools live in public-tools.ts).

// ─── version + config ────────────────────────────────────────────────────

export { VERSION } from './version.js'
export { createHarnessSession, HarnessSessionError } from './runtime/harness-session/index.js'
export { BackgroundJobOutputWaitLimitError } from './runtime/jobs/registry.js'

// The opt-in model-authored-code backend. `RunCodeToolOptions.runtime` has
// always accepted this contract; exporting the implementation and its refusal
// class makes that signature nameable from the package root.
export { HostCallDeniedError } from './execution/code-runtime/types.js'
export { WorkerCodeRuntime } from './execution/code-runtime/worker.js'

// The workflow runtime: runs a model-authored orchestration script on the
// interpreter above, with `agent()` as its only host call.
export {
	FileWorkflowJournal,
	formatWorkflowJournalLine,
	loadWorkflowResume,
	parseWorkflowMeta,
	readWorkflowJournalChecked,
	resolveWorkflowLimits,
	summarizeWorkflowPhases,
	WorkflowRuntime,
	WorkflowScriptError,
	workflowCallKey,
	workflowJournalLineHash,
	workflowJournalSeed,
} from './execution/workflow/index.js'

export {
	CompactionConfigSchema,
	PluginRuntimeConfigSchema,
	RUNTIME_DEFAULTS,
	RuntimeConfigSchema,
	SandboxConfigSchema,
	TaskRouterConfigSchema,
} from './config/runtime.js'

// ─── constants ───────────────────────────────────────────────────────────

export * from './constants/index.js'

export {
	ConfigNamespaceCollisionError,
	ConfigRegistry,
} from './config/registry.js'
export type { ConfigRegistryOptions, ConfigScope } from './config/registry.js'
export {
	DiskConfigOverrideStore,
	InMemoryConfigOverrideStore,
} from './store/config/index.js'
export type { ConfigOverrideStore } from './store/config/index.js'
export {
	MCPReconnectOptionsSchema,
	MCPReconnectSupervisor,
} from './connector/mcp/reconnect.js'
export type {
	MCPReconnectOptions,
	MCPReconnectPolicySource,
} from './connector/mcp/reconnect.js'

export type {
	AnalysisCallOptions,
	AnalysisCallSite,
	AnalysisCoverage,
	AnalysisEnclosingFunction,
	AnalysisEvidence,
	AnalysisFunction,
	AnalysisFunctionKind,
	AnalysisFunctionSource,
	AnalysisLiteralHit,
	AnalysisModuleEdge,
	AnalysisPage,
	AnalysisPaging,
	AnalysisSourceSlice,
	CallersOfRequest,
	CodeAnalysisProvider,
	CodeAnalysisResult,
	EnclosingFunctionRequest,
	FindLiteralRequest,
	FunctionSourceRequest,
	ImportsRequest,
	IndexRequest,
	IndexSummary,
} from './types/code-analysis/index.js'

export type {
	CodeNavigationProvider,
	CodeNavigationRequestOptions,
	CodeNavigationResult,
	HoverResult,
	SourceLocation,
	SymbolLocation,
	SymbolSearchResult,
} from './types/code-navigation/index.js'

// ─── wire schemas + a2a (contracts/) ─────────────────────────────────────

// Turn and session schemas (CreateTurnSchema, CreateEphemeralSessionSchema,
// TurnConfigSchema, TurnIdSchema, SessionIdSchema, …) come through
// `export * from './contracts/session/index.js'` at the end of this file.
export {
	CreateMessageSchema,
	MessageIdSchema,
	PaginationSchema,
	ProjectIdSchema,
	zodErrorToApiError,
} from './contracts/schemas.js'

export * from './contracts/a2a.js'

// ─── ID generators + parsers ─────────────────────────────────────────────

export * from './utils/id.js'

// ─── utility helpers ─────────────────────────────────────────────────────

export {
	accumulateCost,
	accumulateReportedCost,
	accumulateUnpricedCost,
	calculateCost,
	describeCost,
	formatCost,
	ZERO_COST,
} from './utils/cost.js'

// The price catalogue. Exported because a driver package has to be able to ask
// whether the models it offers an operator are ones the kernel can price —
// `sdk ← providers` means the SDK's own tests can never reach a real driver's
// model list, so that check lives in the driver and needs this.
export {
	normaliseModelId,
	resolveModelPricing,
	VENDOR_RATES,
} from './pricing/index.js'
export { toErrorMessage } from './utils/error.js'
export { getLogCounters, Logger } from './utils/logger.js'
/**
 * The process sink's own counter set, for a host that installs a sink and
 * then builds its own logger from it.
 *
 * Exported by LOG-20 out of necessity rather than design. Removing
 * `getRootLogger` removed `fromSink`, which was the only thing passing this
 * set into a `createLogger`. Without it every host-written record counts into
 * a private set, `getLogCounters()` reports a permanently zeroed one, and
 * `namzu doctor`'s `logging.pipeline` check reads health it never measured —
 * a check that cannot fail, introduced by the removal that was supposed to
 * end them.
 */
export { getProcessSinkCounters } from './utils/log/process-sink.js'

// The LogSink seam — additive. `Logger`/`getRootLogger`/`configureLogger`
// above are unchanged; this is the new seam that replaces them going
// forward once a host (the CLI) is migrated to call it.
export {
	createLogger,
	EVENT_NAME_ATTRIBUTE,
	installProcessSink,
	jsonLinesSink,
	LevelFilter,
	LogAttributes,
	LogRecord,
	LogSink,
	LogSinkCounters,
	NOOP_LOGGER,
	NOOP_SINK,
	prettySink,
	Resource,
	SCOPE_ATTRIBUTE,
	Severity,
} from './utils/log/index.js'

// A cancellation carries its origin; these are what a host reads it with.
// `cancelCauseOf` is exported alongside the class because a host
// implementing its own gateway holds an abort REASON, not a TurnCancelled.
export { cancelCauseOf, TurnCancelled } from './types/session/cancel-cause.js'

// A tool authors how it is shown; a host resolves through this rather than
// switching on a lowercased tool name, which is what left every MCP and
// plugin tool with a truncated string no matter what it did.
// Credential resolution as a seam. All provider credential discovery lived
// in the CLI, so a host embedding the SDK alone had no way to plug in an
// env- or file-backed source without reimplementing an interface that asks
// a different question.
// The collaboration mode, durable per Topic. It was resolved once per turn
// and copied into the executor, so leaving plan mode meant ending the turn
// and discarding the in-flight step to change one enum.
// The object a host holds between turns. There was none: no way to ask
// whether the agent is running, and nowhere to put "when you next run,
// start with this".
export { AgentNotRunningError, createAgentHandle } from './agents/handle.js'

export {
	DiskTopicStateStore,
	InMemoryTopicStateStore,
} from './store/topic/state.js'
export { StaleTopicStateError } from './types/topic/state.js'

// Work that outlives one turn. Named explicitly here rather than reached
// through the sub-barrels, because this file re-exports SELECTED names from
// `./manager/index.js` and friends rather than star-exporting them — so a
// name added to a sub-barrel alone never reaches the package entry at all.
// That is exactly what happened to this API when it landed: fully exported
// from its module, fully invisible to a consumer, and the public-surface
// gate said nothing because it reads the built entry point.
export {
	DiskTopicObjectiveStore,
	InMemoryTopicObjectiveStore,
	ObjectiveExhaustedError,
	ObjectiveExistsError,
} from './store/topic/objective.js'
export {
	ObjectiveNotProgressingError,
	advanceObjective,
	driveObjective,
} from './manager/topic/objective.js'
export { StaleObjectiveError } from './types/topic/objective.js'

// A completion goal belongs to one durable Session. The direct host command
// consumes this store; automatic continuation is a separate driver rather
// than a side effect hidden inside persistence.
export {
	DEFAULT_GOAL_CHECK_IN_ROUNDS,
	DEFAULT_GOAL_STALL_ROUNDS,
	DEFAULT_MAX_GOAL_ROUNDS,
	DiskSessionGoalStore,
	GoalBudgetLimitError,
	GoalCheckInError,
	GoalExistsError,
	GoalNotFoundError,
	GoalRoundLimitError,
	GoalSessionNotFoundError,
	GoalTransitionError,
	InMemorySessionGoalStore,
	MAX_GOAL_OBJECTIVE_CHARS,
	StaleGoalError,
	goalCostText,
	goalTokensText,
	goalUsageSentence,
} from './store/goal/index.js'

export {
	EnvCredentialProvider,
	ReadOnlyCredentialProviderError,
} from './vault/CredentialProvider.js'
// The key-name vocabulary itself, so a host with its own provider registry
// can assert its variables are ones the host-bash scrub will withhold —
// the check that stops the two tables drifting apart.
export { isCredentialEnvKey } from './constants/credential-env-keys.js'
// Names the host wrote on purpose (the user's settings `env` block): the host-bash scrub keeps them.
export { setDeliberateEnvKeys } from './tools/env-scrub.js'

export {
	createToolPresenter,
	genericLabel,
} from './registry/tool/presentation.js'
export type { ToolPresenter } from './registry/tool/presentation.js'

// A stalled stream trips no request timeout — the request succeeded and
// the bytes stopped. Composes with withProviderRetry/withProviderFallback:
// the failure is classified `network`, which both already act on.
// One header, so a vendor reading its own logs can tell a kernel's traffic
// from a browser's — and so an abuse or rate-limit investigation lands on
// the right party.
export {
	NAMZU_APP_IDENTITY,
	attributionHeaders,
} from './provider/attribution.js'
export type { AppIdentity } from './provider/attribution.js'

export {
	DEFAULT_STREAM_IDLE_TIMEOUT_MS,
	withStreamIdleTimeout,
} from './provider/idle-timeout.js'
export type { WithStreamIdleTimeoutOptions } from './provider/idle-timeout.js'
export { DEFAULT_MAX_REQUEST_RICH_CONTENT_BYTES } from './runtime/query/request-rich-content.js'
export { DEFAULT_SANDBOX_TEARDOWN_TIMEOUT_MS } from './runtime/query/sandbox-lifecycle.js'

export { isTrustedReadOnly } from './tools/trusted-read-only.js'
export {
	GOAL_GATES_BLOCK_CODE,
	GOAL_GATE_DEFAULT_MAX_FAILING_ROUNDS,
	GOAL_GATE_DEFAULT_TIMEOUT_MS,
	GOAL_GATE_MAX_ARGS,
	GOAL_GATE_MAX_ARG_CHARS,
	GOAL_GATE_MAX_CWD_CHARS,
	GOAL_GATE_MAX_ENTRIES,
	GOAL_GATE_MAX_NAME_CHARS,
	GOAL_GATE_MAX_TAIL_CHARS,
	GOAL_GATE_MAX_TIMEOUT_MS,
	GOAL_GATE_MIN_TIMEOUT_MS,
	goalGateCommandText,
	goalGateFailedNames,
	goalGatePassed,
	goalGateTail,
	goalGatesBlockSentence,
	goalGatesFrom,
	parseGoalGateEntry,
} from './store/goal/gates.js'
export {
	GoalRoundAuthorityError,
	MIN_GOAL_BLOCK_ROUND,
	SESSION_GOAL_TOOL_NAMES,
	buildSessionGoalTools,
} from './tools/goal/index.js'
export {
	DEFAULT_GOAL_REFUSALS,
	GOAL_AUDIT_RUBRIC,
	GoalConfirmation,
	NO_CHECK_REASON_CODE,
	decideGoalConfirmation,
	describeGoalEnding,
	gateFailureNote,
	parseGoalEvidence,
	recordSentence,
} from './tools/goal/confirmation.js'
export { SessionGoalActivation } from './manager/goal/activation.js'
export { buildToolResultHashes, hashToolResult } from './utils/hash.js'
export {
	compressShellOutput,
	compressShellOutputFull,
} from './utils/shell-compress.js'
export { createChildAbortController } from './utils/abort.js'
export { memoizeAsync } from './utils/memoize.js'
export { plainTerminalText } from './utils/plain-terminal-text.js'
export {
	NAMZU_TMPDIR_ENV,
	type PrivateTempRootOptions,
	TempDirectoryError,
	type TempDirectoryFailure,
	createTempDir,
	createTempDirSync,
	ensureScratchpadDirectory,
	privateTempRoot,
	privateTempRootPath,
	resolveTempBase,
	tempFilePath,
} from './utils/temp.js'
export {
	HOOK_ENV_OWNER_FILE,
	TEMP_SWEEP_EVERY_MS,
	TEMP_SWEEP_MAX_AGE_MS,
	TEMP_SWEEP_STAMP,
	type TempSweepOptions,
	type TempSweepReport,
	sweepPrivateTempRoot,
} from './utils/temp-sweep.js'
export { extractFinalResponse } from './utils/conversation.js'
export {
	EMPTY_LOCK_GRACE_MS,
	FileLockError,
	inspectFileLock,
	lockPathFor,
	withFileLock,
	withFileLockSync,
} from './utils/file-lock.js'
export { temporaryPathFor } from './utils/atomic-write.js'
export {
	STATE_BACKUPS_DIR,
	STATE_BACKUP_KEEP,
	STATE_BACKUP_MIN_INTERVAL_MS,
	backupStateFile,
	listStateFileCopies,
	preserveUnreadableStateFile,
	rewriteStateFileBackups,
	stateBackupsDir,
	writeFileAtomicSync,
} from './utils/state-backup.js'

// ─── router, runtime, turn ───────────────────────────────────────────────

export { resolveTaskModel } from './model-router/task-router.js'
// Every driver accepts `thinking`; one that does not implement it must
// refuse rather than drop it. Shared so a new driver inherits the rule.
export { assertThinkingUnsupported } from './provider/thinking-support.js'
// One matcher for versioned model ids. Shared because three drivers had each
// written their own and all three read an 8-digit date suffix as the MINOR
// version, which inverted every capability decision keyed on it. The shape
// lives here; the vocabulary comes from the driver that knows it.
export {
	modelVersionAtLeast,
	parseVersionedModelId,
} from './provider/model-version.js'
// Strict tool input is a SUBSET of JSON Schema, and a keyword outside it makes
// the vendor reject the whole request rather than degrade one field.
export {
	acceptsStrictSchema,
	assertStrictSchema,
	findStrictSchemaViolations,
} from './provider/strict-schema.js'
// A tool has one schema; what changes per provider is the DIALECT the wire
// parses, which is the wire's property. Rendered once, converted at the driver.
export { findDraft07Only, toSchemaDialect } from './registry/tool/dialect.js'
export type { JsonSchemaDialect } from './registry/tool/dialect.js'
// Better than converting per wire: emit the INTERSECTION of the dialects, so
// there is nothing left for a driver to convert and an unmeasured wire is safe
// by construction. Exported so a driver or a CI gate can assert it.
export {
	findPortableSchemaViolations,
	findUndescribedProperties,
	toPortableToolSchema,
} from './registry/tool/portable.js'
export type {
	PortableSchemaViolation,
	UndescribedPropertyViolation,
} from './registry/tool/portable.js'
// The renderer itself, so a driver or a contract test can ask what a tool will
// actually put on the wire without reaching into the registry.
export { renderToolSchema, toolWireSchema } from './registry/tool/schema.js'
export type { StrictSchemaViolation } from './provider/strict-schema.js'
export type { ModelIdGrammar, ModelVersion } from './provider/model-version.js'
export { drainQuery, query } from './runtime/query/index.js'
export {
	collapseProjectInstructionSnapshots,
	isProjectInstructionMessage,
	projectInstructionBody,
	replaceProjectInstructionSnapshot,
} from './runtime/query/project-instructions.js'
// Mid-run guidance. A host holds the channel and the loop drains it at the
// tool-result boundary; see the module for why that is the only legal slot.
export {
	SteeringBinding,
	attachSteering,
	capMonitorNotifications,
	formatJobExitNotice,
	formatMonitorEnd,
	formatMonitorEvent,
	formatSteeringNote,
} from './runtime/query/steering.js'
export type { SteeringChannel } from './runtime/query/steering.js'
// Hidden mid-conversation reminders a host feeds per model request (opt-in).
export { isReminderMessage } from './runtime/query/reminders.js'
// Text a person pasted, set apart from their own words in the model request.
export {
	PASTED_FRAME_GUIDANCE,
	PASTED_MARKER,
	framePastedContent,
	newPasteNonce,
	typedTextOf,
	usablePastedSpans,
} from './runtime/query/pasted-frames.js'
export type {
	ReminderContext,
	ReminderSource,
} from './runtime/query/reminders.js'
export {
	BidiSessionCloseTimeoutError,
	createMockBidiProvider,
	startBidiTurn,
} from './runtime/bidi/index.js'
export { PromptCache } from './runtime/query/prompt-cache.js'
export {
	CheckpointManager,
	findPendingCheckpoint,
	isExpiredPark,
	listExpiredParks,
} from './runtime/query/checkpoint.js'
// Projecting what a turn records onto the domain `TurnStatus`.
export { deriveTurnStatus } from './types/session/derive-status.js'
// Scoped approval memory: the mechanism that lets an approver choose how
// wide their yes is, instead of choosing between 'this one call' and
// 'everything for the session'.
export { ToolGrantSet, toolGrantKeys } from './runtime/query/tool-grants.js'
// A skill's `allowed-tools` as a turn-scoped pre-approval: the parser, the
// compiler a host can run against its own registry, the per-turn set, and
// the one permission-glob dialect the CLI's `[permissions]` table shares.
export {
	SKILL_TOOL_NAME_ALIASES,
	SkillGrantSet,
	compileSkillGrant,
	permissionPatternToRegExpSource,
} from './authorization/skill-grant.js'
export type { ToolGrantKeys } from './runtime/query/tool-grants.js'
// `toWireTurnStatus` comes through `./contracts/session/index.js`.
// Durable turn state: the snapshot a different process picks a turn up from.
export {
	captureTurnState,
	loadSelectedTurnState,
	loadTurnState,
} from './runtime/query/turn-state.js'
export type { TurnStateScope } from './runtime/query/turn-state.js'
export {
	TURN_STATE_VERSION,
	TurnStateVersionError,
	parseTurnState,
} from './types/session/turn-state.js'
// …and the driver that joins the snapshot back to a running loop: the same
// session and the same turn.
export { resumeSession } from './runtime/query/resume-session.js'
export type {
	ResumeOutcome,
	ResumeSessionParams,
} from './runtime/query/resume-session.js'
// Closing a paused or interrupted turn without resuming it, and compacting a
// session between turns.
export { abandonTurn } from './runtime/query/abandon-turn.js'
export type { AbandonTurnOptions, SessionLocatorOptions } from './runtime/query/abandon-turn.js'
export { CacheClock } from './runtime/cache-clock.js'
export type { CacheClockState } from './runtime/cache-clock.js'
export { compactSession, compactSessionRange } from './runtime/query/compact-session.js'
export {
	type PreparedSpend,
	releasePreparedSummary,
} from './compaction/precompute.js'
export type {
	CompactSessionParams,
	CompactSessionRangeParams,
} from './runtime/query/compact-session.js'
export { prepareForkState } from './runtime/query/fork/prepare.js'
export { listCheckpoints } from './runtime/query/fork/list.js'
export { DecisionParser, FallbackResolver } from './runtime/decision/index.js'
export {
	buildLimitConfig,
	checkLimitsDetailed,
	createTurnReporter,
} from './turn/index.js'
// One bounded pass over the parked turns: list the pending decisions nobody
// holds, claim the session, resume the turn, release in a `finally`. Not a
// daemon: it makes one pass and returns.
export { DEFAULT_DRAIN_PAGE_SIZE, drainParkedTurns } from './turn/index.js'
export type {
	DrainFailure,
	DrainTurn,
	DrainTurnsParams,
	DrainTurnsResult,
} from './turn/index.js'
// A `ReviewAnswer` that runs shell commands, so "don't finish until the
// build passes" needs no TypeScript. `reviewAnswer` was the seam for this
// and nothing shipped supplied one. Skips re-running a command whose
// failure the workspace has not changed since — the difference between a
// bounded loop and one that spends its whole budget confirming a failure it
// already reported.
export {
	DEFAULT_GATE_MAX_RETRIES,
	DEFAULT_GATE_OUTPUT_CHARS,
	DEFAULT_GATE_TIMEOUT_MS,
	FINGERPRINT_MAX_BYTES,
	FINGERPRINT_TIMEOUT_MS,
	clipOutput,
	createCommandGate,
	createJsonClaimVerifier,
	fingerprintWorkspace,
} from './turn/index.js'
export type {
	CommandGateOptions,
	FingerprintExec,
	GateExec,
	WorkspaceFingerprintOptions,
} from './turn/index.js'
// The default `promoteMemory`: write what a turn learned into a MemoryStore,
// or write NOTHING. A turn that learned nothing leaves no record at all —
// the model reads this store, so noise here is context spent on a turn that
// did nothing.
export { SESSION_MEMORY_TAG, createMemoryPromoter } from './turn/index.js'
export type { MemoryPromoterOptions, SessionMemoryCategory } from './turn/index.js'
export { createMemoryRecallStep, recalledMemoryIds } from './turn/memory-recall.js'
export type {
	MemoryRecallOptions,
	MemorySelection,
	MemorySelector,
	MemorySelectorInput,
	RecallCandidate,
} from './turn/memory-recall.js'
export {
	createEvidenceRecallStep,
	refineEvidenceRecallTerms,
} from './turn/evidence-recall.js'
export { historyContentShed } from './turn/history-shed.js'
export type {
	EvidenceRecallOptions,
	EvidenceRecallRequest,
	EvidenceRecallBatch,
	EvidenceRecallCandidate,
	EvidenceRecallContinuation,
} from './turn/evidence-recall.js'

// ─── personas, skills, advisory ──────────────────────────────────────────

export {
	assembleSystemPrompt,
	mergePersonas,
	withSessionContext,
} from './persona/index.js'
export {
	discoverSkills,
	loadSkill,
	parseSkillMarkdown,
	resolveSkillChain,
	SKILL_FRONTMATTER_KEYS,
	SKILL_FRONTMATTER_RAW_KEYS,
	SKILL_FRONTMATTER_HOOK_EVENT_KEYS,
	skillHooksSource,
	SKILL_FRONTMATTER_TOLERATED_KEYS,
	SkillCollisionError,
	SkillRegistry,
	INLINE_SHELL_COMMAND_SHOWN_CHARS,
	INLINE_SHELL_MAX_COMMANDS,
	INLINE_SHELL_MAX_COMMAND_CHARS,
	INLINE_SHELL_MAX_OUTPUT_CHARS,
	INLINE_SHELL_REASON_CHARS,
	InlineShellError,
	SHELL_OFF_PLACEHOLDER,
	SHELL_PRELOAD_PLACEHOLDER,
	SHELL_REMOTE_PLACEHOLDER,
	SHELL_UNTRUSTED_PLACEHOLDER,
	escapeInlineShell,
	expandInlineShell,
	findInlineShell,
	normalizeInlineShellText,
	shapeShellOutput,
	splitShellToolOutput,
	substituteEscaped,
	SKILL_ARGUMENTS_LINE_LABEL,
	SKILL_ARGUMENTS_SHELL_READ_MAX_CHARS,
	fillArguments,
	splitSkillArguments,
	takesSkillArguments,
	PRE_SKILL_SHELL_COMMAND_EVENT,
	SKILL_SHELL_TOOL_NAME,
	createPreToolUseShellHook,
	createSkillShellHook,
	createToolSkillShellHost,
	skillShellOutcomeOf,
	skillShellAllow,
	skillShellHookVerdict,
} from './skills/index.js'
export type {
	InlineShellBlock,
	InlineShellHookVerdict,
	InlineShellHost,
	InlineShellKind,
	InlineShellMarker,
	InlineShellOptions,
	InlineShellOutcome,
	FillArgumentsOptions,
	PlaceholderRead,
	PlaceholderReader,
	PreToolUseShellHookOptions,
	SkillShellHookOptions,
	ToolSkillShellHostOptions,
} from './skills/index.js'
// The one frontmatter reader. `loadSkill` is built on it, and a host reading
// its own markdown — a command file, a prompt template — uses the same one
// rather than hand-rolling a second that disagrees about CRLF or about whether
// a malformed file throws or quietly returns nothing.
export { parseFrontmatter } from './utils/frontmatter.js'

// ─── the agent directory ─────────────────────────────────────────────────
//
// Reading a conventional `agent/` directory — its instructions, tools, skills
// and delegates — into the same options `runAgent` and `SupervisorAgent`
// already take. A loader, not a second engine: everything it produces is an
// ordinary option, so a caller who outgrows the convention passes overrides
// or stops calling it and keeps everything else.
//
// It shipped briefly as its own package. The name was the tell — nothing fit,
// because a directory reader that needs the kernel to be useful is a function
// of the kernel, not a product beside it.
export {
	ALL_SLOTS,
	deriveSupervisorOptions,
	deriveTurnOptions,
	loadDirectory,
} from './directory/index.js'
export {
	AdvisorCollisionError,
	AdvisorRegistry,
	AdvisoryContext,
	AdvisoryExecutor,
	TriggerEvaluator,
} from './advisory/index.js'

// ─── agents ──────────────────────────────────────────────────────────────

export {
	AbstractAgent,
	ConcurrentInvocationError,
	defineAgent,
	InvocationLock,
	PipelineAgent,
	QueryAgent,
	ReactiveAgent,
	RouterAgent,
	// The short path: provider + model + prompt. Assembles the identity and
	// budgets `drainQuery` requires and hands the generated identity back.
	runAgent,
	DEFAULT_MAX_ITERATIONS,
	DEFAULT_TIMEOUT_MS,
	DEFAULT_TOKEN_BUDGET,
	SupervisorAgent,
	DEFAULT_RESERVED_AGENT_NAMES,
	discoverAgentDefinitions,
	EXPLORE_AGENT_DESCRIPTION,
	EXPLORE_AGENT_ID,
	EXPLORE_AGENT_PROMPT,
	AGENT_FILE_KEYS,
	MAX_AGENT_FILE_CHARS,
	PLAN_AGENT_DESCRIPTION,
	PLAN_AGENT_ID,
	PLAN_AGENT_PROMPT,
	parseAgentFile,
	parseAgentMarkdown,
} from './agents/index.js'

// ─── registries, stores, managers, plugin, gateway ───────────────────────

export {
	ActivityStore,
	DiskMemoryStore,
	DiskTaskStore,
	InMemoryMemoryIndex,
	InMemoryMemoryStore,
	InMemoryStore,
	InMemoryTaskStore,
	MEMORY_INDEX_LINE_MAX_CHARS,
	MEMORY_INDEX_MAX_LINES,
	MarkdownMemoryStore,
	MEMORY_VERIFY_NOTICE,
	MemoryContentRejectedError,
	MemoryNameConflictError,
	MemoryRevisionConflictError,
	describeMemoryAge,
	isMemoryName,
	memoryIndexLine,
	memoryLinkNames,
	memoryOrigin,
	findSecretShape,
	renderMemoryIndex,
	slugifyMemoryName,
} from './store/index.js'
// The task-context rule (open tasks from any turn, plus the ones this turn
// closed), and the refusal of a task store bound to another session.
export { selectTaskContext } from './store/task/context.js'
export { TaskSessionMismatchError } from './store/task/disk.js'
// The task list several sessions share (teams): lock files, claim result codes, both-way dependencies.
export { FileTaskStore, TaskListError, isClaimableTaskStore } from './store/task/file.js'
// Cross-process possession of a session: its `lease.json`. Listing what is
// waiting (pending decisions, turns, children) is `SessionIndex`'s job, which
// comes through `./store/session-index/index.js` at the end of this file.
export {
	claimSession,
	fencedOut,
	releaseSession,
	toClaimSummary,
} from './store/session-claim.js'
// Walking the actor chain — exported so the next cross-tree concern (an
// audit over a subtree, a host asking whether one turn is contained by
// another) composes with the chain that is already persisted, rather than
// building a second parent registry beside it.
export {
	actorChain,
	isDescendantOfActor,
	MAX_ACTOR_CHAIN_DEPTH,
} from './session/actor-scope.js'
export {
	DiskMessageFeedbackStore,
	InMemoryMessageFeedbackStore,
	StaleFeedbackError,
	UnknownMessageError,
} from './store/feedback/index.js'
// Deciding what a reconnecting consumer's cursor is owed.
export { resolveSessionLogReplay } from './types/session/log-cursor.js'

// Commands a HOST offers its operator. Deliberately NOT tools: no
// descriptor reaches a provider and no dispatch path reaches the model — a
// `/skills` readout is a question the operator asked, and making it callable
// would let the model spend a turn on it and record the output as a finding.
export {
	HostCommandNameCollisionError,
	HostCommandRegistry,
	kernelHostCommands,
} from './registry/command/index-exports.js'

export {
	AgentRegistry,
	BaseRegistry,
	ManagedRegistry,
	PluginRegistry,
	RegistryCollisionError,
	ToolNameCollisionError,
} from './registry/index.js'
export type {
	ManagedRegistryConfig,
	RegistryCollisionPolicy,
} from './registry/index.js'

// Toolsets (plan.md v3 §1-2): the unit every tool comes from, and the
// runtime-owned resolver of them. `toolset()` builds a plain static one;
// `combineToolsets` merges several under one umbrella source, atomically
// (throwing `ToolsetConflictError` on a name collision instead of silently
// picking a winner); the rest are composable wrappers over any `Toolset`.
// `ToolManager` is an advanced API: `query()` builds one per turn from
// `toolsets`, and a host embedding the execution pipeline directly (rather
// than through `query()`/the agent classes) builds its own.
export { combineToolsets, ToolsetConflictError } from './toolsets/combine.js'
export { defineCapability, dynamicCapability } from './capabilities/index.js'
export { ToolManager } from './toolsets/manager.js'
export type {
	ToolManagerConfig,
	ToolsetChangeReport,
} from './toolsets/manager.js'
export { matchesSourceIdGlob } from './toolsets/source-glob.js'
export { toolset } from './toolsets/toolset.js'
export { toToolSourceRef } from './toolsets/types.js'
export {
	deferred,
	filtered,
	mapTools,
	prefixed,
	renamed,
	readyWhen,
	requireApproval,
	withMetadata,
} from './toolsets/wrappers.js'

export {
	attachShellHooks,
	boundCompactionSummary,
	boundHookContext,
	boundHookReplacement,
	boundLastAssistantMessage,
	compactionHookInstructions,
	MAX_COMPACTION_SUMMARY_HOOK_CHARS,
	MAX_LAST_MESSAGE_HOOK_CHARS,
	createShellHook,
	shellHookEntryLimitProblem,
	DEFAULT_SHELL_HOOK_TIMEOUT_MS,
	definePlugin,
	frameOperatorHookContext,
	MAX_HOOK_CONTEXT_CHARS,
	MAX_HOOK_REPLACEMENT_CHARS,
	sessionStartHookContext,
	discoverAllPluginDirs,
	discoverPlugins,
	assertEnableable,
	loadPluginManifest,
	parsePluginManifestText,
	MAX_SHELL_HOOK_TIMEOUT_MS,
	isHookEntriesPath,
	assignedWithin,
	isPluginFolderVariable,
	isShellOwnVariable,
	MOVED_FOLDER_ENDINGS,
	referencedVariables,
	SHELL_HOOK_RESERVED_ENV,
	shellHookEnvNameProblem,
	shellHookEnvProblems,
	substitutePluginFolders,
	PluginLifecycleManager,
	PluginResolver,
	runShellHook,
	SHELL_HOOK_EVENTS,
	SHELL_HOOK_PASCAL_EVENT_NAMES,
	SHELL_HOOK_WRITTEN_TOOL_NAMES,
	SHELL_HOOKS_PLUGIN_ID,
	shellHookToolName,
	shellHookIfMatches,
	shellHookIfProblem,
	shellHookMatcherProblem,
	shellHookMatches,
	shellHookVerdict,
	fileChangedMatcherNote,
	fileChangedMatcherPaths,
	fileChangedMatches,
	HOOK_ENV_EVENTS,
	MAX_HOOK_ENV_FILE_BYTES,
	MAX_HOOK_ENV_VALUE_CHARS,
	MAX_HOOK_ENV_VARIABLES,
	refusedHookEnvName,
	SessionHookEnv,
	FILE_SETTLE_MS,
	FileChangeWatcher,
	MAX_WATCHED_PATHS,
	FileChangeHooks,
	worktreeHookVerdict,
	worktreeHookPrinted,
	WORKTREE_HOOK_SHOWN_CHARS,
	expandPluginPaths,
	expandPluginRootText,
	COMMON_MARKETPLACE_DIR,
	COMMON_MARKETPLACE_FILE,
	findCommonLayoutRoot,
	isOfficialLookingMarketplaceName,
	loadPluginManifestWithFindings,
	readCommonLayout,
	hookModuleConsentEntry,
	hookModuleConsentLines,
	hookModuleRecovery,
	withHookModuleRecovery,
	locateHookModule,
	scanHookModule,
	startHookModule,
	summarizeHookModule,
	HOOK_WORKER_SOURCE,
	HOST_REACHING_CAPABILITIES,
	createCapabilityBridge,
	workerTransport,
	restrictHookVerdict,
} from './plugin/index.js'
export type {
	CommonLayoutOptions,
	CommonLayoutRead,
	CommonLayoutSource,
	ExpandedPaths,
	LayoutFinding,
	LayoutFindingLevel,
	HookModuleConsentEntry,
	HookModuleHandle,
	HookModuleLocation,
	HookModuleScan,
	HookModuleSummary,
	LayoutSetupServer,
	LoadedPluginManifest,
	PluginPathValues,
	ScanRefusal,
	ScannedCall,
	ScannedHook,
	StartHookModuleOptions,
} from './plugin/index.js'
export type { DefinedPlugin, DefinePluginOptions } from './plugin/define.js'

export {
	AgentManager,
	PlanManager,
	ProjectManager,
	// The gate itself, not only the manager that wraps it. A host writing its
	// own ingress path — a custom handoff, a queue consumer that creates
	// sessions — needs to refuse a closed workspace without constructing a
	// manager, which is the reason it is a function over a store.
	requireOpenProject,
	TopicManager,
	/**
	 * @deprecated Use {@link TopicManager}. A literal identity re-export, not a
	 * wrapper, so `instanceof` and `===` still hold for callers who have not
	 * migrated. Removal is NZ-TOPIC-05 -- NZ-TOPIC-01 marked it deprecated but
	 * that release never reached npm, so this major is the first one a consumer
	 * can actually see the warning in.
	 */
} from './manager/index.js'

// Records one turn into its session log.
export { TurnRecorder } from './manager/session/turn-recorder.js'

export {
	InMemoryTopicStore,
	/** @deprecated Use {@link InMemoryTopicStore}. Removal is NZ-TOPIC-05. */
} from './store/topic/memory.js'

export { LocalTaskScheduler } from './scheduler/local.js'

// A delegate need not be an in-process Namzu agent. `DelegatingTaskScheduler`
// presents any set of `Delegate`s as the `TaskScheduler` the delegation
// tools already speak, so a specialist can move out of process without a
// caller learning that it did.
export {
	DelegateCapabilityError,
	DelegateCapabilityMismatchError,
	DelegateIdCollisionError,
	DelegatingTaskScheduler,
	NoDelegateError,
} from './scheduler/delegating.js'
export type { DelegatingTaskSchedulerConfig } from './scheduler/delegating.js'
export type {
	Delegate,
	DelegateCapabilities,
	DelegateRequest,
	DelegateResult,
} from './types/agent/delegate.js'
// Exported because `buildCoordinatorTools` is: a host that builds the
// coordinator surface itself needs the same inbox the loop drains, or its
// abandoned completions go unheard exactly as they did before.
export {
	CompletionInbox,
	formatCompletionNotification,
} from './scheduler/completion-inbox.js'
export type { CompletionInboxOptions } from './scheduler/completion-inbox.js'

// Scheduled jobs: WHEN something is due, and nothing about how a host stores
// or runs a job. The time engine and the evaluator are pure (`Intl` for time
// zones, no clock, no I/O); the CLI keeps its job files and history to itself.
export {
	countOccurrences,
	describeSchedule,
	evaluateJob,
	hostTimeZone,
	nextFireTime,
	parseCronExpression,
	parseDuration,
	parseScheduleExpiry,
	parseScheduleSpec,
	parseWatchSpec,
	previousFireTime,
	SCHEDULE_CATCH_UP_WINDOW_MS,
	SCHEDULE_LATE_GRACE_MS,
	SCHEDULE_WATCH_DEFAULT_INTERVAL_MS,
	SCHEDULE_WATCH_DEFAULT_MAX_EVENTS_PER_HOUR,
	SCHEDULE_WATCH_MAX_EVENTS_PER_HOUR,
	SCHEDULE_WATCH_MIN_INTERVAL_MS,
	ScheduleValidationError,
	upcomingFireTimes,
	validateTimeZone,
} from './schedules/index.js'

// ─── providers, sandbox, vault ───────────────────────────────────────────

export { createStreamRequestTimeout } from './provider/stream-request-timeout.js'
export {
	classifyProviderError,
	DEFAULT_PROVIDER_RETRY,
	DuplicateProviderError,
	isAbortError,
	isProviderError,
	LazyProviderLoadError,
	LazyProviderSyncCreateError,
	isImageInputRefusal,
	isImageInputRefusalMessage,
	MOCK_CAPABILITIES,
	MockLLMProvider,
	modelReadsImages,
	parseRetryAfterMs,
	PERMISSIVE_PROVIDER_CAPABILITIES,
	ProviderError,
	ProviderRegistry,
	ProviderRequestError,
	registerMock,
	resolveProviderCapabilities,
	UnknownProviderError,
	withProviderFallback,
	withProviderRetry,
} from './provider/index.js'
export type {
	ProviderChainMember,
	ProviderRetryConfig,
	WithProviderFallbackOptions,
	WithProviderRetryOptions,
} from './provider/index.js'
// Which part of the network path a failed request tripped on (a proxy that
// wants a sign-in, an untrusted certificate), read off the failure's causes.
export { readTransportCause } from './types/provider/errors.js'
export type { TransportCause } from './types/provider/errors.js'
// The curve `ProviderRetryConfig` extends and `query({ toolRetryBackoff })`
// takes a partial of. Both public surfaces name it, so a consumer has to be
// able to name it too — a type reachable only through an inline `import(...)`
// in a `.d.ts` is not a type anyone writes down.
export type { BackoffPolicy } from './utils/backoff.js'

export {
	assertIsolation,
	describeIsolation,
	isolationOf,
	LocalSandboxProvider,
	execStdinOf,
	missingIsolation,
	refuseExecStdin,
	SANDBOX_EXEC_STDIN_MAX_BYTES,
	SandboxExecStdinError,
	SandboxProviderFactory,
	walkFilesLocally,
	walkFilesViaExec,
} from './sandbox/index.js'
export type {
	LocalFileWalkOptions,
	LocalSandboxProviderOptions,
	SandboxFileWalkExec,
} from './sandbox/index.js'
export { SandboxLimitError } from './sandbox/limit-error.js'

// The classified provider-failure surface: a driver states what went wrong
// first-hand, and the turn boundary reads it to choose between a pause and a
// failure.
// `classifyProviderHttpStatus` and `bodySaysContextOverflow` are here
// because a driver outside this repo needs the same classification the
// first-party ones use — a status code alone does not separate a context
// overflow from an ordinary bad request, and re-deriving that per driver
// is how the classifications drift apart.
export {
	bodySaysContextOverflow,
	classifyProviderHttpStatus,
	isCallerAbortError,
	isProviderRequestError,
	providerHttpError,
	providerVendorError,
} from './provider/errors.js'

export { InMemoryCredentialVault } from './vault/index.js'

// ─── RAG runtime (generic; createRAGTool is in public-tools.ts) ──────────

export {
	assembleRAGContext,
	cosineSimilarity,
	DEFAULT_CHUNKING_CONFIG,
	DEFAULT_EMBEDDING_REQUEST_TIMEOUT_MS,
	DEFAULT_RAG_CONTEXT_CONFIG,
	DEFAULT_RETRIEVAL_CONFIG,
	DefaultIngestionPipeline,
	DefaultKnowledgeBase,
	DefaultRetriever,
	InMemoryVectorStore,
	HttpEmbeddingProvider,
	TextChunker,
} from './rag/index.js'

// ─── connectors ──────────────────────────────────────────────────────────

export {
	BaseConnector,
	BaseExecutionContext,
	CommandCancellationUnsupportedError,
	ConnectorManager,
	ConnectorRegistry,
	EnvironmentCollisionError,
	EnvironmentConnectorManager,
	ExecutionContextFactory,
	HttpConnector,
	applyNamePolicy,
	applyToolPolicy,
	diffTools,
	hasDrift,
	HttpSseTransport,
	HybridExecutionContext,
	buildEnvelope,
	classifyModernHttpFailure,
	createMcpEraCache,
	decodeResult,
	defaultMcpEraCache,
	encodeMcpHeaderValue,
	isHeaderMismatchError,
	isMissingRequiredClientCapabilityError,
	isRecognizedModernError,
	isResourceNotFoundError,
	isUnsupportedProtocolVersionError,
	MCP_TASKS_EXTENSION,
	MCP_SKILLS_EXTENSION,
	MCP_SKILL_FILE,
	MCP_SKILL_LIMITS,
	MCP_SKILL_STRIPPED_KEYS,
	McpSkillLoadError,
	McpSkillSource,
	admitMcpSkillEntries,
	isMethodNotFoundError,
	loadMcpSkillBody,
	mcpSkillMetadata,
	mcpSkillServerNameProblem,
	mcpSkillStrippedKeys,
	nameMcpSkills,
	summarizeMcpSkillRefusals,
	validateMcpSkillEntry,
	LocalExecutionContext,
	mcpEraCacheKey,
	MCPHttpStatusError,
	MCPInputRequiredError,
	MCPInvalidResultTypeError,
	MCPClient,
	MCPMethodNotFound,
	MCPConnectorBridge,
	MCPProtocolError,
	MCPServer,
	MCPToolDiscovery,
	resolveMcpEra,
	mcpPromptToToolDefinition,
	renderPromptMessages,
	mcpJsonSchemaToZod,
	mcpToolResultToToolResult,
	mcpToolset,
	mcpToolsetName,
	mcpToolToToolDefinition,
	RemoteExecutionContext,
	RemoteExecutionBusyError,
	ScopedConnectorRegistry,
	// The only transport in the tree that can RUN an `MCPServer`. It reached
	// `connector/mcp/index.ts` and stopped there, so the server was public
	// with no public way to serve it.
	SandboxStdioTransport,
	ServerStdioTransport,
	StdioTransport,
	StreamableHttpTransport,
	TenantCollisionError,
	TenantConnectorManager,
	toolDefinitionToMCPTool,
	toolResultToMCPToolResult,
	toolsHash,
	validateMcpHeaderAnnotations,
	WebhookConnector,
	zodToMCPJsonSchema,
} from './connector/index.js'
export type {
	McpListedSkill,
	McpNamedSkill,
	McpSkillAdmission,
	McpSkillEntry,
	McpSkillEntryVerdict,
	McpSkillFile,
	McpSkillLoadFailure,
	McpSkillRefusal,
	McpSkillSourceOptions,
	McpSkillsClient,
	McpSkillsRefresh,
	McpSkillsRefreshStatus,
	SandboxStdioReplyVerdict,
	SandboxStdioTransportOptions,
	McpEnvelope,
	McpEnvelopeInput,
	McpEraProbe,
	McpEraProbeAnswer,
	McpEraResolution,
	McpEraResolutionInput,
	McpHeaderAnnotationVerdict,
	McpParamHeaderBinding,
	MCPDecodedResult,
	MCPToolDiscoveryOptions,
	MCPToolDrift,
	MCPToolPolicy,
	MCPToolPolicyDecision,
	MCPToolsetOptions,
	MCPToolsets,
} from './connector/index.js'

// ─── bridges (a2a + sse) ─────────────────────────────────────────────────

export {
	a2aMessageToCreateTurn,
	a2aMessageToInput,
	buildAgentCard,
	extractTextFromA2AMessage,
	isTerminalState,
	mapSessionToA2AEvent,
	mapTurnToA2AEvent,
	mapTurnToA2ATask,
	messageToA2A,
	resolveA2AContext,
	turnStatusToA2AState,
} from './bridge/a2a/index.js'
export { resolveExternalSession } from './bridge/external-session.js'

// The client half. Until this landed the bridge was a one-way door: this
// kernel served a card and could read nobody else's, so the delegate seam
// had no driven consumer.
export {
	A2ADelegate,
	A2AProtocolMismatchError,
	A2ARequestError,
	InvalidAgentCardError,
	fetchAgentCard,
} from './bridge/a2a/client.js'
export type {
	A2ADelegateConfig,
	FetchAgentCardOptions,
	FetchLike,
} from './bridge/a2a/client.js'

export {
	mapSessionEventToStreamEvent,
	mapSessionToStreamEvent,
} from './bridge/sse/index.js'

export {
	ACP_DEFAULT_REJECTION,
	ACPServer,
	clientBackedSandbox,
	toAcpSessionUpdate,
	toAcpStopReason,
	toResumeDecision,
} from './bridge/acp/index.js'
export type {
	AcpAgentGateway,
	AcpClientFilesystem,
	AcpPermissionAsker,
	AcpPermissionOutcome,
	AcpPermissionRequest,
	AcpServerOptions,
} from './bridge/acp/index.js'
export type {
	AcpFileChangePreview,
	AcpFsReadParams,
	AcpFsReadResult,
	AcpFsWriteParams,
	AcpRequestPermissionParams,
	AcpRequestPermissionResult,
	AcpSessionLoadParams,
	AcpClientCapabilities,
	AcpInitializeParams,
	AcpInitializeResult,
	AcpKernelFacts,
	AcpHostKernelFacts,
	AcpSessionCancelParams,
	AcpSessionNewParams,
	AcpSessionNewResult,
	AcpSessionPromptParams,
	AcpSessionPromptResult,
	AcpSessionUpdate,
	AcpSessionUpdateNotification,
	AcpStopReason,
} from './types/acp/index.js'

// ─── bus, verification ───────────────────────────────────────────────────

export {
	AgentBus,
	CircuitBreaker,
	EditOwnershipTracker,
	FileLockManager,
} from './bus/index.js'

// `describeRule` travels with `evaluateRule` deliberately. `evaluateRule`
// answers WHETHER a rule matched; on its own it leaves a caller holding a
// decision with no words for it, and the only way to say anything about the
// refusal is to switch on the rule's TYPE — which names the kind of rule and
// nothing about what it said. That is precisely the defect the gate itself
// carried until its reason stopped being `Matched rule: <type>`, and shipping
// the verdict without the sentence would have left the same hole one layer up
// for anyone driving the rules directly instead of through the gate.
export {
	PERMISSION_PRESETS,
	SANDBOXED_PRESET,
	SANDBOXED_SHELL_PRESET,
	SUPERVISED_PRESET,
	UNATTENDED_PRESET,
	UnsupportedPermissionPresetError,
	availablePermissionPresets,
	defaultSandboxedGateConfig,
	permissionPreset,
	resolvePermissionPreset,
	defaultSandboxedShellGateConfig,
	describeRule,
	evaluateRule,
	AuthorizationGate,
} from './authorization/index.js'

// The one reader of a bash command line the gate itself uses. A host that
// writes a `predicate` rule about what a line runs decides on this reading,
// so its rule and the SDK's own never disagree about where a quote ends.
// `nestedShellCommand` says which `-c` payloads that reading already
// includes, so a host treats every other text a program runs as unread.
export {
	NESTED_SHELLS,
	lexShellCommandLine,
	nestedShellCommand,
} from './authorization/shell-lexer.js'
// Whether a command line only reads, and whether it writes a file through a
// redirection: a host that offers "don't ask again" leaves a read-only filter
// (`tail`, `grep`) out of the rule it remembers and declines a line that writes.
export { writesThroughRedirection } from './authorization/command-line.js'
export { isReadOnlyCommandLine } from './authorization/readonly-commands.js'

// The question the kernel asks before it lets a write through in any mode: is
// this path one of the protected kinds (hooks, shell rc files, credential
// homes, skill folders)? A host that runs a command in its own isolated
// environment and copies the file changes back asks it here, with the same
// name lists and the same path folding the kernel uses.
export {
	isProtectedPath,
	PROJECT_DIRECTORY_AUTHORED_FOLDERS,
	PROTECTED_DIRECTORIES,
	PROTECTED_FILE_NAMES,
	PROTECTED_NESTED_DIRECTORIES,
	PROTECTED_ROOT_DIRECTORIES,
} from './authorization/protected-paths.js'
export type { ProtectedPathOptions } from './authorization/protected-paths.js'

// Where a command line actually execs a program — unwrapping `sudo`, `env`,
// `nice`, `timeout` and the rest of a re-exec chain with their own real
// option grammars, rather than assuming the program sits right after the
// wrapper's name. The live `bash` tool's escalation, the CLI's
// scheduled-run floor and its script check all read this the same way, so
// `env $(echo git) push` and `timeout 5 $(echo systemctl) stop …` cannot be
// verified by one and missed by another.
export {
	DYNAMIC_RESOLUTION_VARIABLES,
	hasPoisoningPrefix,
	poisonedProgramPosition,
	poisonsLaterCommands,
	programPositions,
	resolveScriptPrograms,
	unknownProgramInLine,
} from './authorization/program.js'
export type {
	CommandProgramPositions,
	ProgramPosition,
} from './authorization/program.js'

// NZ-BOOT-03: the module-attributed invariant registry. `compaction.ts` and
// `claim-disk.ts` register themselves against the shared `invariants`
// instance at import time (see each file); `namzu doctor` and any host can
// read `invariants.listIds()` to see what this build claims about its own
// live state, which is the whole point — a registry with nothing on it
// would be exactly the kind of declaration this task exists to close.
export {
	createInvariantRegistry,
	InvariantNameCollisionError,
	invariants,
	InvariantRegistry,
	ModuleInvariantError,
} from './invariants/index.js'
export type { InvariantCheck, InvariantOutcome } from './invariants/index.js'

// ─── probe (typed observation AND enforcement over AgentBus + SessionEvent)
//
// This said "typed observation", which was true of `on`/`onAny`/`dispatch`
// and false of `veto`/`queryVeto`: a registered veto handler can deny a
// tool call, and `runtime/query/executor.ts` turns that denial into a
// failed `tool_result` — the third of the three gates on a tool call.
// `ProbeObservation` and `ProbeEnforcement` let a signature say which half
// it needs; `ProbeRegistry` implements both.

export {
	buildProbeContext,
	createProbeRegistry,
	probe,
	ProbeNameCollisionError,
	ProbeRegistry,
	ProbeVetoError,
} from './probe/index.js'
export type { ProbeEnforcement, ProbeObservation } from './probe/index.js'

export { wrapProviderWithProbes } from './provider/instrumentation.js'
export type { ProviderInstrumentationOptions } from './provider/instrumentation.js'
export type { ResolvedProviderCapabilities } from './provider/capabilities.js'
export { collectChatCompletion } from './provider/collect-chat-completion.js'
export {
	chatStreamForSideRequest,
	sideRequestReasoning,
	SIDE_REQUEST_REASONING_HEADROOM,
} from './provider/side-request-reasoning.js'
export type { SideReasoningFields } from './provider/side-request-reasoning.js'
export { withModelWindowSuffixStripped } from './provider/model-window-suffix.js'

// Old spellings of renamed exports, still live for one deprecation window.
// The file explains why each is a `const`+`type` pair rather than a
// re-export alias; the short version is that a re-export cannot carry the
// `@deprecated` tag, and the tag is what the public-surface gate reads.

export {
	wrapCredentialProviderWithProbes,
	wrapVaultWithProbes,
} from './vault/instrumentation.js'
export type { VaultInstrumentationOptions } from './vault/instrumentation.js'

// Doctor runtime moved to @namzu/cli in 0.5.0. SDK keeps only the
// protocol types under `types/doctor/` (re-exported via public-types.ts)
// + `LLMProvider.doctorCheck?()` hook on the provider interface.
// Operators run `npx @namzu/cli doctor`; embedded usage lives there too.

// ─── session runtime — explicit named lists, no `export *` ───────────────
// See §1.5 + §4.2 of design.md. Types flow through public-types.ts.

export {
	GitWorktreeDriver,
	DiskWorkspaceHoldStore,
	WorkspaceInUseError,
	LinkedCheckoutError,
	defaultWorkspaceHoldsDir,
	defaultWorktreesDir,
	HookedWorkspaceDriver,
	WorktreeHookError,
	worktreeHookHost,
	parseWorktreeList,
	SharedSessionWorkspace,
	WorkspaceBackendRegistry,
} from './session/workspace/index.js'

export {
	DefaultCapacityValidator,
	DelegationCapacityExceeded,
	executeBroadcastHandoff,
	executeSingleHandoff,
	HandoffLockRejected,
	HandoffVersionConflict,
	NOOP_HANDOFF_SINK,
} from './session/handoff/index.js'

export {
	AGENT_SUMMARY_MAX_CHARS,
	AgentSummaryTooLongError,
	SessionAlreadySummarizedError,
	SessionSummaryMaterializer,
} from './session/summary/index.js'

export {
	ArtifactRefCycleError,
	InterventionDepthExceeded,
	validatePrevArtifactChain,
} from './session/intervention/index.js'

// A session's conversation as SessionMessages, read from its log: what an
// `ArchivalManager` archives for a child session.
export { readSessionMessages } from './session/messages.js'

export {
	ArchivalManager,
	ArchiveNotConfiguredError,
	ArchiveNotFoundError,
	DiskArchiveBackend,
	RETENTION_POLICY_DISABLED,
	SubSessionNotArchivableError,
	SubSessionNotArchivedError,
} from './session/retention/index.js'

// NOTE: `deriveStatus` intentionally NOT re-exported here — it was not part
// of the pre-ses_011 public surface. Consumers needing it import from the
// internal path. Promoting it to public surface requires an explicit
// follow-up session.

export {
	AncestryCycleError,
	ProjectClosedError,
	ProjectNotEmptyError,
	ProjectRootPathTakenError,
	StaleProjectError,
	StaleSessionError,
	StaleTopicError,
	TenantIsolationError,
	TopicArchivedError,
	TopicNotEmptyError,
	WorkspaceBackendError,
} from './session/errors.js'

// ─── store/session runtime — explicit named (types live in public-types.ts)

export {
	DiskSessionStore,
	getAncestry,
	getChildren,
	InMemorySessionStore,
	orderChildren,
} from './store/session/index.js'

// ─── runtime helpers colocated with shapes under `types/` (§1.5) ─────────

export { A2AProtocolError } from './types/a2a/index.js'
export {
	isTerminalActivityStatus,
	resolveActivityTracking,
} from './types/activity/index.js'
export { isTerminalAgentTaskState } from './types/agent/task.js'
export {
	accumulateTokenUsage,
	promptSizeOf,
	isTerminalStatus,
} from './types/common/index.js'
export {
	assertComputerUseActionType,
	assertDisplayServer,
} from './types/computer-use/index.js'
export { isConnectorActive } from './types/connector/core.js'
export { CONNECTOR_SCOPE_ORDER } from './types/connector/scope.js'
export { RoutingResponseSchema } from './types/decision/index.js'
export { autoApproveHandler } from './types/hitl/index.js'
export { deriveChildState } from './types/invocation/index.js'
export {
	MEMORY_TYPES,
	assertMemoryStatus,
	assertMemoryType,
	hasConditionalMemoryWrites,
	isMemoryType,
} from './types/memory/index.js'
export {
	createAssistantMessage,
	selectAssistantText,
	createProjectInstructionMessage,
	createRuntimeContextMessage,
	createTurnContextEntry,
	isTurnContextEntry,
	lastPromptText,
	turnContextEntries,
	isTurnContextKey,
	turnContextKey,
	MAX_TURN_CONTEXT_KEY_LENGTH,
	createSystemMessage,
	createToolMessage,
	hasNonTextBlocks,
	toToolResultBlocks,
	toolResultToText,
	createUserMessage,
	isProjectInstructionMessageSource,
	isRuntimeContextMessageSource,
	isRuntimeContextOrigin,
	RUNTIME_CONTEXT_ORIGIN_KINDS,
	isModelContentOmission,
	MAX_PROJECT_INSTRUCTION_SOURCE_FILES,
	RUNTIME_CONTEXT_MESSAGE_KINDS,
} from './types/message/index.js'
export { isTerminalPlanStatus } from './types/plan/index.js'
export {
	assertPluginContributionType,
	assertPluginHookEvent,
	assertPluginHookResult,
	assertPluginScope,
	assertPluginStatus,
	PluginManifestSchema,
	PluginMCPServerConfigSchema,
	PluginRemoteMCPServerConfigSchema,
	RENAMED_PLUGIN_HOOK_EVENTS,
} from './types/plugin/index.js'
export { toMemoryCandidate } from './types/session/memory-promotion.js'
export { MutationNotApplicableError } from './types/session/fork.js'
export { replayAudit } from './types/session/audit.js'
export {
	assertSandboxEnvironment,
	assertSandboxStatus,
	// A VALUE, not a type: the control list is iterated at runtime by
	// anything reporting which controls a host enforces. `export type *`
	// carried it far enough to type-check and left the import to fail on
	// the first line of the built binary.
	SANDBOX_ENVIRONMENTS,
	SANDBOX_ISOLATION_CONTROLS,
} from './types/sandbox/index.js'
// `SandboxConfigSchema` is already re-exported above from `./config/runtime.js`
// (the project-wide config barrel surfaces it first). types/sandbox also exports
// one under the same name; `@namzu/sdk` root barrel exposes one symbol — the
// config/runtime version is the canonical path. Keep it out of this block.
export { assertTaskStatus, isTerminalTaskStatus } from './types/task/index.js'
// NOTE: `AuthorizationRuleSchema` and `AuthorizationGateConfigSchema` are NOT
// re-exported — they were not part of the pre-ses_011 public surface.

// ─── compaction runtime ──────────────────────────────────────────────────

// Compaction a host can ASK for. `runCompactionCheck` was the only entry
// point in the kernel and was exported from nowhere, so a host could not
// offer "compact this conversation", could not shrink an idle session
// between turns, and could not collapse a span it had chosen.
export { compactNow, compactRegion } from './compaction/manual.js'
export { CompactionRefusedError } from './compaction/hooks.js'
// A host persisting manual compaction has to recognise the system message on
// resume. Export the identity predicate rather than making every host copy the
// marker string and eventually disagree with the writer.
export {
	COMPACTION_HEADER,
	COMPACTION_RECOVERY_NOTE,
	COMPACTION_RESUME_NOTE,
	COMPACTION_RESUME_NOTE_MAY_ASK,
	isCompactionMessage,
} from './compaction/summary.js'
export {
	DEFAULT_SALIENCE_CONFIG,
	DEFAULT_SALIENCE_WEIGHTS,
	buildGoal,
	isStubbedNarration,
	messageText,
	planWorkingSet,
	scoreMessages,
} from './compaction/salience/index.js'
export {
	DEFAULT_SOFT_TARGET,
	planSalienceWorkingSet,
} from './compaction/plan.js'
export {
	CONSOLIDATION_TAG,
	consolidationEntry,
	isConsolidated,
} from './compaction/consolidation.js'
export type { ConsolidationScreen } from './compaction/consolidation.js'
// The sibling state-bearing system message. A host that carries a turn's
// conversation into a fresh query must distinguish this ledger from the fresh
// identity/environment prompt floor without copying its private header string.
export { isWorkingMemoryMessage } from './runtime/query/iteration/phases/working-memory.js'
// Their input and result types, because a function on the public surface whose
// return type is not on it forces every caller to inline the shape or reach for
// `any` — and the first host to try (`@namzu/cli`'s `/compact`) did exactly
// that before this line existed.
export type { CompactNowInput, CompactionResult } from './compaction/manual.js'
export type { CompactionHookHost, ManualCompactionHooks } from './compaction/hooks.js'
export type {
	CompactionSummaryRoute,
	CompactionSummaryRouter,
} from './compaction/model-summary.js'

export {
	buildVerifiedSummary,
	DEFAULT_ASSUMED_CONTEXT_WINDOW,
	lookupContextWindow,
	resolveContextWindow,
	createConversationManager,
	createSlidingWindowReducer,
	extractFromAssistantMessage,
	extractFromToolCall,
	extractFromToolResult,
	extractFromUserMessage,
	findDanglingMessages,
	findSafeTrimIndex,
	findRetainedIndices,
	NullManager,
	removeDanglingMessages,
	repairToolMessageHistory,
	serializeState,
	SlidingWindowManager,
	StructuredCompactionManager,
	WorkingStateManager,
} from './compaction/index.js'
export type {
	ToolHistoryRepairOptions,
	ToolHistoryRepairReport,
	ToolHistoryRepairResult,
} from './compaction/index.js'

// ─── loop control ────────────────────────────────────────────────────────

export { anyOf, hasToolCall, stepCountIs } from './types/session/step.js'

// ─── evaluation harness ──────────────────────────────────────────────────

export {
	BOOTSTRAP_RESAMPLES,
	DEFAULT_EVAL_SEED,
	EvalUsageError,
	MIN_CASES_FOR_INTERVAL,
	bootstrapCases,
	bootstrapPairedDifference,
	compareEvalReports,
	exactSignTestP,
	formatEvalComparison,
	formatRunSummary,
	isEvalUsageError,
	loadEvalReportFile,
	summarizeRun,
	withEvalRunOptions,
	currentEvalSettings,
	evalSetting,
	DEFAULT_SETTINGS_NAME,
	buildSettingsSnapshot,
	defaultSettingsSnapshot,
	diffSettings,
	validateSettingsName,
	HELD_OUT_FRACTION,
	SPLIT_FILTERS,
	TASK_SPLIT_SEED,
	assignSplit,
	hashedSplit,
	taskId,
	validateSplitFilter,
	compareHarnessTrials,
	reviewHarnessCandidate,
	claimMismatchScorer,
	handedBackScorer,
	completionScorer,
	containsScorer,
	customScorer,
	outcomeScorer,
	evalTurnFromQuery,
	evalTurnFromTurn,
	formatReport,
	judgeScorer,
	runExperiment,
	stepBudgetScorer,
	trajectoryScorer,
} from './eval/index.js'

// ─── answer against record ───────────────────────────────────────────────

export {
	ANSWER_CLAIM_MAX_CHARS,
	ANSWER_CLAIM_MAX_QUOTE_CHARS,
	compareAnswerToOutcome,
	describeAnswerClaimMismatch,
} from './runtime/query/turn/answer-claims.js'

// ─── handing the task back ───────────────────────────────────────────────

export {
	HAND_BACK_GUIDANCE,
	HAND_BACK_GUIDANCE_CONTRIBUTION_ID,
	HAND_BACK_MAX_CHARS,
	HAND_BACK_RECEIPT,
	HAND_BACK_SIBLING_REFUSAL,
	HAND_BACK_TOOL_NAME,
	HandBackInputSchema,
	buildHandBackTool,
	describeHandBack,
	handBackKindSentence,
	handBackModelLines,
	handBackReason,
	parseHandBack,
} from './tools/hand-back/index.js'

// ─── metrics ─────────────────────────────────────────────────────────────
//
// Exported so a host can record its own measurements onto the same series
// the runtime uses, rather than defining a parallel set under different
// names that never aggregate.

export {
	recordModelDuration,
	recordTokenUsage,
	recordTurnDuration,
	recordToolCall,
	resetRuntimeMetrics,
} from './telemetry/metrics.js'
export type { TokenUsageSample } from './telemetry/metrics.js'

// The GenAI convention names on spans: the pinned version, the switch, the
// list a test holds emitted names against. See docs/sdk/telemetry-genai.md.
export {
	GENAI_NON_CONVENTION_NAMES,
	GENAI_SEMCONV_ATTRIBUTES,
	GENAI_SEMCONV_SCHEMA_URL,
	GENAI_SEMCONV_VERSION,
	genAiConventionsEnabled,
	setGenAiConventions,
} from './telemetry/genai.js'

// ─── guardrails ──────────────────────────────────────────────────────────

export {
	promptInjectionGuardrail,
	secretRedactionGuardrail,
	toolResultCorrespondenceGuardrail,
	toolResultInjectionGuardrail,
} from './runtime/query/guardrail-presets.js'
// Which names a `passthroughTools` list has to contain for a given tool. A
// caller that REPORTS on such a list — the CLI checks an operator's names
// against the tools its registry actually holds, so a name that matches
// nothing is said out loud rather than silently ignored — has to derive them
// the way the screen does rather than keep a second copy of the rule: a name
// the reporter accepts and the screen does not is an exemption the operator
// believes is in force.
export { passthroughToolNames } from './runtime/query/guardrail-presets.js'
// What a turn installs when its host configured no screens. Exported because a
// caller who wants to keep the default AND add to it has to be able to name
// it: `[...DEFAULT_TOOL_RESULT_GUARDRAILS, myScreen()]`.
export { DEFAULT_TOOL_RESULT_GUARDRAILS } from './runtime/query/guardrail-presets.js'
// Thrown by a tool-result screen that returned `halt`. Exported because a
// host has to be able to tell it from an ordinary failure — that is the
// entire difference between the two refusal outcomes.
// Nothing in the kernel calls this: the consumer is a host's own HTTP
// route, and a kernel with no UI and no hosted service has no in-process
// caller to offer. Exported rather than deleted because the reader it was
// written for is out of process by construction.
export { coalesce } from './streaming/coalesce.js'

export { ToolResultHalted } from './registry/tool/screen.js'

// Error taxonomy. `toPlatformError` is the load-bearing one: it normalizes
// ANYTHING thrown into the declared `PlatformError` shape, so a host writes
// one handler instead of an `instanceof` ladder per call site.
export {
	NamzuError,
	isNamzuError,
	toPlatformError,
} from './types/errors/index.js'
// The remediation layer above it: classification says what KIND of failure
// it is, the catalog says what a person should do about it. Separate on
// purpose — the first is structural and belongs at the boundary, the second
// is editorial and belongs in a list a human appends to.
export {
	DEFAULT_ERROR_RULES,
	explainError,
	factsOf,
	readHint,
	withHint,
} from './types/errors/catalog.js'
export type {
	ErrorCatalogRule,
	ErrorExplanation,
	ErrorFacts,
} from './types/errors/catalog.js'

// The box itself is built by `query` — a host receives it through
// `onApprovalPolicy` rather than constructing one, because changing the
// policy appends a durable record and only the turn holds the log. The name
// constant is exported so a host can recognise the unattended default.
export { AUTO_APPROVE_POLICY_NAME } from './runtime/query/approval-policy.js'
// The modes a host resolves the undecided under — prompt, auto,
// accept-edits, plan, strict — as an `ApprovalPolicy`. See
// `runtime/query/review-policy.ts`.
export {
	ACCEPT_EDITS_SHELL_COMMANDS,
	ACCEPT_EDITS_TOOLS,
	ASK_RULE_UNATTENDED_REFUSAL,
	CLASSIFIER_SAFE_TOOLS,
	CLASSIFIER_TRANSCRIPT_TOO_LONG_FEEDBACK,
	CLASSIFY_NESTED_REFUSAL,
	OUTSIDE_ROOTS_UNATTENDED_REFUSAL,
	PLAN_MODE_REFUSAL,
	PLAN_MODE_REFUSAL_WITH_PLAN_FILE,
	REVIEW_EXEMPT_WRITES,
	REVIEW_MODES,
	SANDBOX_ESCAPE_UNATTENDED_REFUSAL,
	SCREEN_CONSENT_DECLINED_FEEDBACK,
	SCREEN_CONSENT_UNATTENDED_REFUSAL,
	STRICT_MODE_REFUSAL,
	UNFINISHED_CHECK_UNATTENDED_REFUSAL,
	allowedCallTooWide,
	batchNeedsReview,
	createReviewHandler,
	createReviewPolicy,
	isReviewExempt,
	isReviewMode,
	modeReviewsAllowedCalls,
	mustAskPerson,
	nestedCallModeRefusal,
} from './runtime/query/review-policy.js'
// The model that decides, in the `classify` review mode, what a person would
// otherwise be asked. See `runtime/query/auto-review/`.
export {
	AUTO_REVIEW_BLOCKED_PREFIX,
	AUTO_REVIEW_DEFAULTS_MARKER,
	AUTO_REVIEW_UNAVAILABLE_PREFIX,
	DEFAULT_ALLOW as DEFAULT_AUTO_REVIEW_ALLOW,
	DEFAULT_AUTO_REVIEW_LIMITS,
	DEFAULT_HARD_DENY as DEFAULT_AUTO_REVIEW_HARD_DENY,
	DEFAULT_SOFT_DENY as DEFAULT_AUTO_REVIEW_SOFT_DENY,
	autoReviewBlockedFeedback,
	autoReviewOversizedFeedback,
	autoReviewStoppedFeedback,
	autoReviewUnavailableFeedback,
	createAutoReviewClassifier,
	describeCheckFailure,
	resolveAutoReviewRules,
} from './runtime/query/auto-review/index.js'
// What the model is told when a person declines a call without words of their own.
export { DECLINED_TOOL_CALL_FEEDBACK } from './runtime/query/declined.js'
// Whether a tool result answers a call the review did not let run, so a host counting failures can leave it out.
export { isReviewRefusalResult } from './runtime/query/iteration/phases/per-call-review.js'

// The system prompt is open: a contribution registry the assembler
// consumes, with skills as its first contributor. See `prompt/contributions.ts`.
export {
	CODING_AGENT_DELEGATION_DOCTRINE,
	CODING_AGENT_DOCTRINE_CONTRIBUTION_ID,
	CODING_AGENT_HYPERMODE_DOCTRINE,
	CODING_AGENT_ORCHESTRATE_DOCTRINE,
	CODING_AGENT_WORKING_DOCTRINE,
	PLAN_MODE_DOCTRINE,
	PromptContributionCollisionError,
	PromptContributionRegistry,
	SKILLS_CONTRIBUTION_ID,
	codingAgentDoctrineContribution,
	skillsContribution,
} from './prompt/index.js'

// Who may reach for a skill. Runtime, not types: `public-types.ts` does
// `export type *` from the same module, which carries the union and leaves
// the resolver and the predicate behind — a consumer could name the policy
// and not ask about it.
export {
	SKILL_INVOCATION_DEFAULT,
	isInvocableBy,
	skillInvocation,
	skillModelDescription,
} from './types/skills/index.js'

// Reaching the web. Fetching ships guarded because its rules are about the
// network and the same everywhere; searching ships with no vendor, because
// choosing one here would choose it for every consumer.
export {
	GuardedFetchProvider,
	WebFetchRefusedError,
	checkedAddresses,
	isPrivateAddress,
	pinnedFetch,
	pinnedLookup,
	privateAddressProblem,
	proxyConfigured,
} from './connector/web/index.js'
export type { AddressCheckOptions, PinnedRequest } from './connector/web/index.js'

// Where an attachment's bytes live when the message does not carry them.
// Inline base64 lands in the transcript, in every checkpoint, and on the
// wire once per turn; a reference does not.
export {
	DEFAULT_ATTACHMENT_RESOLVE_TIMEOUT_MS,
	AttachmentMediaTypeMismatchError,
	AttachmentNotFoundError,
	AttachmentResolutionTimeoutError,
	NoAttachmentStoreError,
	isStoredAttachment,
	resolveAttachment,
	resolveAttachments,
} from './store/attachment/index.js'

// Derived values, maintained from the session's own log rather than
// recomputed by whoever asks. See `read-model/registry.ts`.
export {
	DuplicateEventError,
	EventGapError,
	ReadModelCollisionError,
	ReadModelRegistry,
	SESSION_STATUS_READ_MODEL_ID,
	UnknownReadModelError,
	createSessionStatusReadModel,
} from './read-model/index.js'

// Asking a session what happened, including what compaction removed.
export {
	SessionQuery,
	SessionTranscriptUnavailableError,
} from './session-query/index.js'

// A host-scoped pseudo-terminal primitive, or a refusal that names the
// binding to install. It neither creates a sandbox nor owns a descendant
// process tree; a terminal backend supplies those guarantees. A pipe is not
// a terminal, and substituting one is the failure this refuses — see
// `sandbox/terminal.ts`.
export {
	PTY_SPECIFIER,
	TerminalUnavailableError,
	loadPty,
	openTerminalWith,
} from './sandbox/terminal.js'

// ─── types named by exported signatures ──────────────────────────────────
//
// Completing a surface that was already half-exposed. Each of these is the
// parameter or the result of a function exported above, and none of them was
// reachable — so a consumer could CALL the function and could not name what
// they passed or what came back. They inlined the shape or reached for `any`,
// and the package's vocabulary stopped at the function name.
//
// Found by `check-signature-types-exported.mjs`, which exists because the same
// defect was hit three times in two days by whoever happened to write the first
// consumer (`SpanProcessorLike`, then `CompactNowInput` and `CompactionResult`).
// The gate is the reason this is a list rather than a fourth accident.
export type { ResolvedContextWindow } from './compaction/context-window.js'
export {
	AUTO_COMPACT_WINDOW_MAX_TOKENS,
	AUTO_COMPACT_WINDOW_MIN_TOKENS,
	ONE_MILLION_WINDOW_TOKENS,
	oneMillionWindowDisabled,
	parseAutoCompactWindow,
	resolveAutoCompactWindowSetting,
	resolveTriggerThreshold,
	splitModelWindowSuffix,
	stripModelWindowSuffix,
} from './compaction/context-window.js'
export type { AutoCompactWindowParse } from './compaction/context-window.js'
// What the context window is made of, for a host that draws the answer to
// "where did my context go".
export {
	analyzeContextUsage,
	describeToolCatalogTokens,
	CONTEXT_CATEGORY_ORDER,
	DEFERRED_CATEGORY_ORDER,
} from './compaction/context-breakdown.js'
export type {
	ContextBreakdown,
	ContextCategory,
	ContextCategoryId,
	ContextCategoryKind,
	ContextMessageBreakdown,
	ContextUsageInput,
} from './compaction/context-breakdown.js'
export { estimateMessagesTokens, estimateTextTokens } from './compaction/token-estimate.js'
export type { CompactRegionInput } from './compaction/manual.js'
export type {
	CompactionVerificationOptions,
	UsageSink,
} from './compaction/verifier.js'
export type {
	PluginDiscoveryOptions,
	PluginEnablementCapabilities,
} from './plugin/loader.js'
export type { ProbeContextInput } from './probe/context.js'
export type {
	GoalCommandScope,
	KernelCommandOptions,
} from './registry/command/kernel-commands.js'
export type { MockBidiScript, MockBidiSession } from './runtime/bidi/mock.js'
export type { BidiTurn, BidiTurnParams } from './runtime/bidi/session.js'
export type { SecretRedactionOptions } from './runtime/query/guardrail-presets.js'
export type { ToolResultCorrespondenceOptions } from './runtime/query/guardrail-presets.js'
export type { ListCheckpointsInput } from './runtime/query/fork/list.js'
export type {
	PrepareForkInput,
	PreparedForkState,
} from './runtime/query/fork/prepare.js'
export type {
	HandoffAssignment,
	HandoffOutcome,
} from './session/handoff/assignment.js'
export type { BroadcastHandoffDeps } from './session/handoff/broadcast.js'
export type { SingleHandoffDeps } from './session/handoff/single.js'
export type { InterventionChainLoader } from './session/intervention/prev-artifact.js'
export type {
	ActionInput,
	BrowserWindowAnswer,
	BrowserWindowQuestion,
	BrowserWindowsSetting,
	ComputerUseAdvice,
	ComputerUseAdvisor,
	ComputerUseAdvisorCandidate,
	ComputerUseAdvisorRequest,
	ComputerUseObservation,
	ComputerUseTool,
	ComputerUseToolOptions,
	ComputerUseTimingRecord,
	ImageSize,
	ScreenshotLimits,
} from './tools/builtins/computer-use.js'
export type { Project } from './types/project/entity.js'
export type { CreatedLogger } from './utils/log/create-logger.js'
export type {
	LoggerOptions,
	MutableLogSinkCounters,
} from './utils/log/types.js'
export type { JobChild, JobHost, JobPipe, JobProcess, JobSource } from './runtime/jobs/registry.js'
export { WORKING_STATE_MIME } from './connector/mcp/adapter.js'

export {
	snapshotRequestContext,
	diffRequestContext,
} from './runtime/query/request-context.js'

export { hashLearningSkill, projectLearning } from './learning/skill.js'
export { runLearningCycle } from './learning/cycle.js'
export {
	DiskLearningGuidance,
	LearningGuidanceConflictError,
	earlierGuidanceDirectory,
} from './learning/guidance.js'
export {
	LEARNING_FLOOR_COMPONENTS,
	LEARNING_SURFACE_KINDS,
	learningExperienceFromCycle,
	proposeLearningCandidate,
	resolveLearningSurface,
} from './learning/generator.js'
export {
	LEARNING_CONFIDENCE_LEVELS,
	LEARNING_EDIT_VERDICTS,
	normalizeLearningExperience,
	selectLearningExperience,
} from './learning/experience.js'
export {
	LEARNING_EXPERIENCE_STORE_VERSION,
	SqliteLearningExperienceStore,
} from './learning/experience-store.js'
export {
	LearningLeakError,
	assertNoLearningLeak,
	createLearningCanary,
	scanForLearningLeak,
} from './learning/leak-tripwire.js'

export {
	createSessionEvidenceSource,
	createSessionTextEvidenceSource,
} from './store/evidence/disk.js'
export { SessionEvidenceOffsetError } from './store/evidence/source-text.js'
export {
	classifyEvidenceSource,
	EVIDENCE_RECORD_GUIDANCE,
} from './store/evidence/source-kind.js'

export {
	SqliteLearningStore,
	runStoredLearningCycle,
	runStoredLearningFromObservations,
} from './learning/store.js'

// ─── sessions, turns and the session log ─────────────────────────────────
//
// The session → turn → message model. The record schema is described in
// docs/sdk/session-log.md.

export {
	TurnInProgressError,
	isTurnInProgressError,
} from './types/session/turn.js'
export {
	EPHEMERAL_EVENT_TYPES as EPHEMERAL_SESSION_EVENT_TYPES,
	isEphemeralEvent,
} from './types/session/events.js'
export {
	ChildOutcomeRecordedRecordSchema,
	ChildSessionMetaSchema,
	CompactionMeasuredRecordSchema,
	CompactionRecordSchema,
	ExternalRefSchema,
	IgnorableRecordSchema,
	MessageRecordSchema,
	MessageEditedRecordSchema,
	MessageReplacedRecordSchema,
	OriginSchema,
	OutcomeProgressWrittenRecordSchema,
	PERSISTED_SESSION_EVENT_TYPES,
	ProjectDocumentSchema,
	RecordPointerSchema,
	SESSION_EVENT_TYPES,
	SESSION_RECORD_MAX_BYTES,
	SESSION_RECORD_SCHEMA_VERSION,
	SESSION_RECORD_TYPES,
	SessionLeaseDocumentSchema,
	SessionRecordSchema,
	SessionStartedRecordSchema,
	SkillHooksAttachedRecordSchema,
	TurnCompletedRecordSchema,
	TurnFailedRecordSchema,
	TurnOutcomeRecordedRecordSchema,
	TurnSettlementSchema,
	TurnStartedRecordSchema,
	parseSessionRecord,
} from './types/session/records.js'
export {
	CHECKPOINT_DOCUMENT_VERSION,
	CheckpointDocumentError,
	CheckpointSchema,
	parseCheckpoint,
} from './types/session/checkpoint.js'
export { NamzuHomeError, resolveNamzuHome } from './session/home.js'
export {
	ProjectDocumentError,
	SessionPathError,
	SessionPaths,
	ensureProject,
	hashedSlugForCwd,
	slugForCwd,
	tempRoot,
} from './session/paths.js'
export {
	SessionLogLineError,
	formatSessionLogLine,
	parseSessionLogLine,
	recordSha256,
} from './session/log-hash.js'
export {
	asRecordId,
	asTurnId,
	generateRecordId,
	generateTurnId,
} from './utils/id.js'
export * from './store/session-log/index.js'
export * from './store/session-index/index.js'
export * from './store/checkpoint/index.js'
export * from './store/budget/index.js'
export * from './contracts/session/index.js'

// ─── system events (@experimental) ──────────────────────────────────────
//
// One envelope for every asynchronous event a running turn reads as
// provider-required user-role context. See `runtime/system-events.ts`.

export {
	SYSTEM_EVENT_HEADER,
	SYSTEM_EVENT_KINDS,
	SYSTEM_EVENT_STATUSES,
	formatSystemEvent,
} from './runtime/system-events.js'

// ─── peer messaging (@experimental) ─────────────────────────────────────
//
// Cross-session messaging's SDK half: the live-session registry, the
// `namzu-peer/1` transport (server + client), and the runtime-context
// rendering of a delivered message or notice. CLI wiring (registry
// lifecycle, inbox policy, `/peers`) is a separate workstream. See
// `peers/index.ts`.

export {
	DEFAULT_PEER_READ_DEADLINE_MS,
	DeliverRequestSchema,
	DeliverResponseSchema,
	DeliverStatusSchema,
	LONGEST_PEER_SOCKET_FILE_NAME_LENGTH,
	MAX_OUTSTANDING_PEERS,
	MAX_OUTSTANDING_PER_PEER,
	MAX_PEER_CONNECTIONS,
	MAX_PEER_MESSAGE_TEXT_BYTES,
	MAX_PEER_REQUEST_BYTES,
	NoticeOutcomeSchema,
	NoticeRequestSchema,
	NoticeResponseSchema,
	OUTSTANDING_EXPIRY_MS,
	PEER_PROTOCOL_VERSION,
	PEER_RECORD_VERSION,
	PEER_AGENTS_MAX,
	PEER_TRAIL_MAX,
	PeerAddressError,
	PeerClient,
	PeerClientError,
	PeerDirectoryError,
	PeerEndpointError,
	PeerFromSchema,
	PeerNoticeAboutSchema,
	PeerNoticePayloadSchema,
	PeerRecordSchema,
	PeerRefSchema,
	PeerRegistryError,
	PeerRequestSchema,
	PeerSessionKindSchema,
	PeerSessionStateSchema,
	PingRequestSchema,
	PingResponseSchema,
	RemoteOriginSchema,
	SubscribeIdleRequestSchema,
	SubscribeIdleResponseSchema,
	createPeerEndpoint,
	derivePeerRef,
	formatPeerMessage,
	formatPersonMessage,
	permissionModeWord,
	formatPeerNotice,
	formatRoleContext,
	hardenPeerRuntimeDir,
	isPeerRecordLive,
	listLivePeers,
	parsePeerAddress,
	peerSocketFileName,
	pingPeer,
	pipePeerAddress,
	readPeerRecord,
	readPeerRecords,
	removePeerRecord,
	resolvePeerRuntimeDir,
	udsPeerAddress,
	writePeerRecord,
} from './peers/index.js'
// ─── teams (@experimental) ──────────────────────────────────────────────
//
// Named helpers beside the main conversation: the membership file with its lock, a mailbox each, and
// the seam a teammate runner plugs into. See `teams/index.ts`.

export {
	MAIL_KINDS,
	MAX_MAIL_ENTRIES,
	MAX_MAIL_TEXT_BYTES,
	MailEntrySchema,
	MailKindSchema,
	normalizeTeamName,
	TEAM_COLORS,
	TEAM_CONFIG_VERSION,
	TEAM_CREATE_GRACE_MS,
	TEAM_LEAD_NAME,
	TeamBackendKindSchema,
	TeamConfigSchema,
	TeamMemberSchema,
	TeamStore,
	TeamStoreError,
	teamNameProblem,
	teammateNameProblem,
} from './teams/index.js'
// ─── your Namzu network (@experimental) ───────────────────────────────────
//
// Machines of one person find each other, share a roster of sessions and
// roles, and message each other under the same safety rules as local peers.
// See `network/index.ts`.

export {
	AUDIT_EVENTS,
	BROWSE_WINDOW_MS,
	COMPUTER_SECRET_FILE,
	DEFAULT_LISTEN_PORT,
	HOLD_EXPIRY_MS,
	HoldQueue,
	MAX_HELD_PER_TERMINAL,
	MAX_NET_LINE_BYTES,
	MAX_PREAUTH_LINE_BYTES,
	MAX_ROLE_BYTES,
	MDNS_GROUP,
	MDNS_PORT,
	NET_PROTOCOL,
	NetworkError,
	createDiscoveryHub,
	createFakeDiscovery,
	createFileAuditSink,
	createFounding,
	createManualClock,
	createMdnsDiscovery,
	createMemoryAuditSink,
	createNamzuNetwork,
	createNetworkIdentity,
	createNetworkStore,
	createSystemGatewayReader,
	decideMail,
	ensureComputerSecret,
	evaluateMembership,
	formatJoinCode,
	generateMachineKey,
	generateSessionName,
	homeQualifies,
	isPrivateNetworkAddress,
	joinCode,
	machineLabel,
	mergeMembership,
	networkFingerprint,
	parseHostPort,
	privateInterfaces,
	readComputerSecret,
	resolveComputerSecret,
	resolveSessionTarget,
	sanitizeName,
	sanitizeRole,
	sessionDisplayName,
	sessionLabel,
	SlidingCounter,
	systemClock,
	textHash,
} from './network/index.js'
export {
	SESSION_CHILD_ENV,
	startedBySession,
	withSessionChildMarker,
} from './process/session-child.js'
export {
	ACCOUNTS_FILE_NAME,
	ACCOUNTS_FILE_VERSION,
	AccountLockError,
	AccountRegistryError,
	CredentialWithdrawnError,
	DEFAULT_ACCOUNT_LABEL,
	accountBoundPayload,
	accountId,
	codexRefreshLockPath,
	createAccountRegistry,
	parseAccountId,
	resolveBoundAccount,
	withAccountLock,
	withAccountLockSync,
	withAccountRefreshLock,
} from './account/index.js'
export { DiskPalStore, PalConflictError } from './pals/store.js'
export { PalRuntime, PalUnavailableError } from './pals/runtime.js'
export { buildPalSystemPrompt, palConversationGreeting } from './pals/prompt.js'
export {
	preparePalReferenceImages,
	importPalReferenceImages,
} from './pals/reference-images.js'

export { isInboundDeliveryRef } from './types/message/inbound-delivery.js'

export {
	DiskPalCommunicationStore,
	PalCommunicationConflictError,
} from './pals/communication/store.js'
export { PalMessageBroker } from './pals/communication/broker.js'
export { PalOperatorMessageBroker } from './pals/communication/operator.js'
export { createPalInboxSource } from './pals/communication/inbound.js'
export { dispatchPalMessagesOnce } from './pals/communication/dispatch.js'
export {
	DiskPalMessagePolicy,
	PalMessagePermissionConflictError,
} from './pals/communication/policy.js'
export {
	createPalActivitySource,
	PalActivityAccessDeniedError,
	PalActivityIntegrityError,
	PalActivityReadLimitError,
} from './pals/activity/source.js'

export { PalIngressBlockedError } from './pals/communication/store.js'
export {
	createPalIngressInboxSource,
	reconcilePalIngressDelivery,
} from './pals/communication/ingress-inbound.js'
export { dispatchPalIngressOnce } from './pals/communication/ingress-dispatch.js'
export { verifyIngressRecorded } from './pals/communication/verify.js'
export {
	PAL_OBSERVATION_NAMESPACE,
	PAL_CHANNEL_NAMESPACE,
	PAL_OPERATOR_NAMESPACE,
	ingressMessageRef,
} from './pals/communication/ingress-types.js'
export { DiskPalChannelRoutes, PalChannelRouteConflictError } from './pals/channels/routes.js'
export { PalChannelIngress } from './pals/channels/ingress.js'
export { PalChannelRouter } from './pals/channels/routing.js'
export {
	DiskPalActivitySubscriptionStore,
	PalActivitySubscriptionConflictError,
} from './pals/activity/subscription-store.js'
export {
	DiskPalActivitySubscriptionPolicy,
	PalActivitySubscriptionPermissionConflictError,
} from './pals/activity/subscription-policy.js'
export {
	publishPalActivityOnce,
	PalActivitySubscriptionDeniedError,
} from './pals/activity/subscriptions.js'
export {
	createPalActivityCausalityResolver,
	PalActivityCausalityUnavailableError,
} from './pals/activity/causality.js'

export {
	ingressIntentId,
	ingressIntentDigest,
	ingressRouteId,
} from './pals/communication/ingress-schema.js'

export { ingressAuthorizationRequest } from './pals/communication/ingress-types.js'
