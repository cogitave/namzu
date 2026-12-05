# SDK

* [External harness sessions](harness-sessions.md) - Immutable native engine bindings, durable prompts, current admission and confirmed review/cancellation/recovery.

* [Shared Pal input ledger](pal-ingress.md) - One durable recipient queue and exact receipts for Pal, host-observation and channel inputs.
* [Persistent Pals and computer admission](pals.md) - SDK identity, immutable profile revisions and required local-computer admission.
* [Pal application work and visual evidence](pal-work.md) - General application work guidance, reviewed original-reference import and explicit saved-image inspection.
* [Authenticated Pal channel ingress](pal-channels.md) - Per-event actor authentication, immutable native targets and exact recorded response/action routes.
* [Pal lifecycle and activity observations](pal-activity.md) - Live computer facts and authorized bounded pages from an owned original session journal.
* [Durable Pal activity subscriptions](pal-subscriptions.md) - Independent current consent, verified observation causality and shared-inbox acceptance before progress.

The kernel.

* [Workflows](workflows.md) - Run a model-authored orchestration script in the code interpreter with `agent()` as its only capability, bounded scheduling, phases, events and a journal.
* [Task tracking and execution](task-tracking.md) - Existing planning tasks, delegated invocation handles and the host wiring that exposes their state.

* [Query input and durable delivery](query.md) - Optional host input recorded and acknowledged before inference, complete tool boundaries and cancellable settle waits.

* [Schedules](schedules.md) - The schedule time engine and evaluator (cron, DST, catch-up) and the schedule and session_loop tools over host callbacks.
* [Compaction trigger, circuit breaker and output limits](context-limits.md) - The derived summary trigger, the opt-in breaker on failing or refilling compaction, the output-limit continuation cap and the smaller-output retry.
* [Manual compaction](manual-compaction.md) - Retain removed originals before publishing a host-requested history replacement.
* [Host contracts of a turn](host-contracts.md) - Carried-history repair, attachment cancellation, project instructions, session storage paths and topic lifecycle.

* [Automatic conversation evidence recall](evidence-recall.md) - Scoped historical passages ranked within a bounded candidate pool and added only to the current request.
* [Pasted text](pasted-text.md) - How text a person pasted is kept apart from their own words in the model request, stored beside the message, and left out of what is filed as theirs.
* [Hidden reminders](reminders.md) - The opt-in channel a host feeds with text the model reads before each request, recorded in the conversation, with the history a source reads to set its own cadence.
* [Request-only step context](step-context.md) - Changing observations after history (step context, working memory, `context` contributions), separate from system policy and operator intent.
* [Recorded turn context](recorded-context.md) - Repository state, recalled memory, conversation evidence, file evidence and finished delegated work kept as entries that are only added, so each request begins with the whole of the one before it.

* [Native structured output](native-structured-output.md) - Query response schemas, local validation and bounded correction.
* [Native provider admission](native-provider-capabilities.md) - Explicit driver support and fallback route checks.
* [Prompt cache routing and prefix stability](prompt-cache-routing.md) - The conversation cache key, what every request keeps from the one before, the subscription shape fallback and the per-request prefix digest.

* [Structured output review](structured-output-review.md) - Parsed-result validation, bounded corrections and checkpoint recovery.
* [Tool call budgets](tool-call-budget.md) - Durable per-turn admissions, batch limits and recovery accounting.
* [Environment exploration before learning](learning-exploration.md) - Active tool experiments and retained observations before independent skill evaluation.
* [Evaluating exploration policies](exploration-policies.md) - Purpose-bound learning instructions and independent measurement of evidence acquisition.

* [Tool discovery](tool-discovery.md) - Deferred tool search, host readiness, source-bound receipts and allowed-tool filtering.
* [Toolsets](toolsets.md) - The unit every tool comes from, its composable wrappers, and combineToolsets's atomic conflict detection.
* [Host capabilities](host-capabilities.md) - Reusable per-run instructions, toolsets, guardrails, prompt contributions and model settings for runAgent.
* [The common plugin layout](common-plugin-layout.md) - How a plugin folder written in the layout other tools share is read: which file speaks, every field, the findings and the refusals.
* [Plugin toolsets and lifecycle](plugins.md) - File and in-code plugins, source ownership, MCP servers, request context and revocation.
* [Tool metadata and selectors](tool-metadata-and-selectors.md) - ToolDefinition.metadata as a host-only, never-on-the-wire data bag, matchesToolSelector's three selector shapes, and how an MCP server's annotations land in it.
* [Portable tool schemas](tool-schema-portability.md) - One rendering valid in draft-07 and 2020-12, the profile that defines it, the normaliser that enforces it, and the sibling sweep for an undescribed field.
* [Strict tool input schemas](strict-tool-schemas.md) - The strict-decoding subset, the two different questions a schema can be asked, and why a driver stops vouching for a guarantee the wire cannot carry.
* [Registry collisions](registries.md) - One collision policy, one base error class, and which registry chose which policy and why.

* [The computer_use tool](computer-actions.md) - Fitted, numbered screenshots and the coordinate contract, a screenshot after every action, batches, zoom, wait, windows, provider gating and exact per-host action declarations.
* [The computer-use host contract](computer-use-host.md) - Physical pixels at the host boundary, the display a capture shows, and the optional window, region-capture and accessibility-tree methods behind their capability flags.
* [The native helper](native-helper.md) - namzu-native, the compiled helper that replaces the PowerShell scripts behind Windows computer use: its namzu-native/1 line protocol, refs, fingerprints, key names, DPI math, conformance vectors and CI.
* [The foreground ladder](foreground-ladder.md) - How computer use takes the user's screen when background delivery is impossible: idle gate, screen lease, watched burst, conditional restore, the one question, the Escape stop and security refusals, with every threshold.
* [Local Pal computers](local-pal-computer.md) - Persistent local container desktops with Pal-owned volumes, authenticated guest control, explicit installation and shared SDK admission.
* [Code analysis](code-analysis.md) - The code_analysis tool and CodeAnalysisProvider: a paged, cited index of JavaScript and TypeScript that finds a string, the function around it, its source and its callers, with observed, inferred and coverage evidence.
* [Browser tools](browser-tools.md) - The browser and browser_act tools over a BrowserHost, canonical URLs and origins for site rules, snapshot framing and structural host errors.
* [The browser host](browser-host.md) - @namzu/browser's PlaywrightBrowserHost: engine detection, profiles and leases, the site policy after every navigation, the human-handoff classifier and snapshot refs.

* [Framework and computer-use gap audit](framework-gap-audit.md) - Verified boundaries against Pydantic AI, AG-UI and OpenBot, with next acceptance checks.

* [Model-owned reasoning capabilities](model-reasoning.md) - Provider-neutral catalogue metadata and exact session effort menus.
* [Fast mode on OpenAI models](fast-mode.md) - The fast and ultrafast tiers on the API key and the Codex subscription, which models admit them, what is refused before any request, how the served tier is read back and what each costs.
* [Model prices, and what an absent one means](model-prices.md) - Optional per-million rates on ModelInfo, why a driver omits a rate it never learned, and how a reader renders the absence.
* [Model lists show chat models only](model-lists.md) - The rule each provider driver uses to leave speech, image, embedding and other non-chat models out of a picker, and how to still use one by id.

* [Tool execution barriers](tool-execution.md) - Explicit batch ordering while independent read segments remain parallel.
* [Unreadable tool input](unreadable-tool-input.md) - Streamed tool arguments that do not parse: truncated or malformed by finish reason, what the model and host are told, and how tool-call fragments are grouped.
* [OpenAI reasoning menus](openai-reasoning.md) - Model-specific API and subscription effort levels and validation.
* [Turn outcome](turn-outcome.md) - What a turn changed and what checked it, from the kernel's own record of its calls: the verdicts, what `checked` does not mean, and where the record is kept.
* [Handing a task back](hand-back.md) - The model's legitimate exit from a task that cannot be done as specified: the `hand_back_task` tool, what ends the turn, the record and what a reopened conversation shows, what a person sees, the guidance and its size, the setting (off by default) and what must be measured before it could be the default.
* [Goal confirmation](goal-confirmation.md) - Ending a goal by the record: the decision over the model's report, the turn's record and the refusal count, the controller, the `beforeEnd` hook and the exports.
* [Completion audit](completion-audit.md) - The one reminder a turn gets when it ends after changing files without a check, what counts as a check, and how to switch it on or off.
* [Reasoning pace](reasoning-pace.md) - The per-step reasoning cap, the stall monitor's nudge and forced action step, and the retry for a reply of thinking only.

* [Run the kernel](quick-start.md) - An offline SDK turn, real tool execution, conversation identity and where the session is recorded.
* [Agent ownership](agent-ownership.md) - The SDK agent contract, the CLI's agent and example orchestration patterns.
* [AG-UI clients](ag-ui.md) - Explicit host admission, backend and frontend tools, interrupts and resume, shared UI state and CopilotKit connection.
* [Language server code navigation](lsp.md) - Source document synchronization for navigation and symbol requests.
* [Kubernetes sandboxes](kubernetes-sandbox.md) - Warm-pool claims on an agent-sandbox cluster, the pristine-claim rule, the per-instance agent credential, persistent block-disk workspaces and what is not built yet.
* [Firecracker sandboxes](firecracker-sandbox.md) - The Firecracker microvm tier against a self-hosted orchestrator, the reserve-then-execute path over the framed guest-agent wire, per-phase exec timing and the half-close contract a relay has to honour.
* [Standard input for a sandbox exec](sandbox-exec-stdin.md) - `SandboxExecOptions.stdin`, its 1 MiB bound, the agent-backed backends that carry it and the ones that refuse it.
* [The container sandbox worker's credential](container-sandbox-worker.md) - The per-instance bearer token the container backend mints and the worker requires on every route but /healthz, the refusal that makes a routable bind without one impossible, the named escape and what it gives up, and the workers nobody can authenticate against.
* [Sandbox egress profiles](sandbox-egress-profiles.md) - One named, validated host allowlist with optional ports for the docker, runsc, firecracker and kubernetes backends, the port union rule, and what each backend refuses at construction.
* [When a turn acquires its sandbox](sandbox-acquisition.md) - `turnConfig.sandbox.acquire`: `'eager'` (default), `'concurrent'` to take allocation off the first-token path and `'on-first-use'`; what tools, failures, timeouts, aborts and `sandbox_created` see.
* [Sandbox seeds](sandbox-seeds.md) - Git repositories prepared once by an idempotent ensureSandboxSeed step on storage that outlives the sandbox, where the root goes per backend, the untrusted marker, and the URL rules that keep credentials out of the guest.
* [Container-tier egress](sandbox-egress.md) - The internal-network topology that makes the docker tier's allowlist a kernel boundary rather than a proxy environment variable, the two images to build, the reach a sandbox keeps, and what is stated rather than measured.
* [Zen and Zen Go](zen.md) - Native model protocol routing, conversation attribution, validated reasoning replay and catalogue limits.
* [Bounded file discovery](file-discovery.md) - Explicit glob scope, incremental sandbox enumeration and recoverable incomplete results.
* [File tools - reads, edits and searches](file-tool-limits.md) - The read size and token caps, the read-before-edit rule, grep output modes and paging, and the combined result budget for one assistant message.
* [Handing a file to the person](present-file.md) - The present_file tool: the roots and file checks, the refusals, the shared fact, and the terminal row and desktop card.
* [The notification tool](push-notification.md) - The push_notification tool: when it is offered, the one-line message, the one-a-minute pace, and the tui.notifications setting that allows it.
* [Bounded code execution](code-execution.md) - Opt-in tool batching, structured results and interpreter resource limits.
* [Advisory context](advisory-context.md) - Public trajectory records, source attribution, bounded text and consultation limits.
* [Answer verification](verification.md) - Command-backed review, cancellation, interrupted checks and honest completion boundaries.
* [Asking the user a question](user-questions.md) - The `ask_user_question` tool: its input (one to four related questions per call), the `recommended` flag and `preview` on an option, how a recommendation marker written into a label is taken out in any language, what the host is handed and the answer the model reads back.
* [Tool handoff](tool-handoff.md) - How a tool stops the turn for a person: `ToolResult.handoff`, the checkpoint and `turn_paused` after the batch is committed, resuming, and why a delegated child fails instead.
* [Pinned facts](pinned-facts.md) - How a tool puts a fact into the turn's working memory by key, so it stays in front of the model across compaction.
* [Structured memory](memory.md) - Typed records, one Markdown file per memory with a generated index, store isolation, cross-process coordination, lexical search, lifecycle tools and bounded optional recall.
* [Cognitive architecture research](cognitive-architecture.md) - Draft process architecture, neuroscience motivation and bounded experiments for state, recall, action and evidence.
* [Cognitive storage research](cognitive-storage.md) - Pydantic AI source comparison and proposed boundaries for RAM, durable records, retrieval indexes and recovery.
* [Ids](ids.md) - Opaque UUIDs, nominal entity types and strict storage admission.
* [Delegation events](delegation-events.md) - What the kernel says when a turn delegates to a child session, which fields a host may act on, which are captions for a screen, and what the logs keep.
* [Cross-session peer messaging (SDK)](peer-messaging.md) - The live-session registry, the namzu-peer/1 transport and the runtime-context rendering a delivered message or notice.
* [Teams (SDK)](teams.md) - The membership file, member names, mailboxes and orphan sweep that teammates stand on, with the locking rules, the files and the limits.
* [Your Namzu network (SDK)](namzu-network.md) - How machines of one person find each other, join with one Allow, share a roster and roles, and exchange held-or-delivered messages, with the files, wire protocol and limits.
* [Hook events](hooks.md) - The events the kernel fires for extensions and shell hooks (`turn_start`, `turn_end`, `session_start`, …), what each carries, which can answer with a verdict, the exit codes and JSON a shell hook answers with, and the limits on what a hook may decide.
* [Skills and allowed-tools](skills.md) - Loading a SKILL.md through the skill tool, the directory a host tells the model a skill's files are in, and allowed-tools as a turn-scoped pre-approval that never narrows the tool set.
* [The bash tool](bash-tool.md) - Which shell the bash tool runs a command in, on the host and in a sandbox, and how the permission rules follow that choice.
* [The monitor tool](monitor-tool.md) - The opt-in monitor tool: each stdout line of a long-running command, or each frame of a WebSocket, becomes an event the model reads while it works, batched and rationed, with an expiry, events steered onto tool results, and a turn that stays open for a monitor it owns.
* [Liveness of running work](liveness.md) - Where a background job is, when it last wrote and whether its process is still there; the progressing, waiting, stalled, dead and finished verdict and its thresholds; the line every status read prints; the time on job and monitor notices.
* [How command lines are read](command-lines.md) - The one bash lexer behind command-line permission rules and skill Bash(<pattern>) grants, and when it calls a line opaque.
* [The review policy](review-policy.md) - The seven modes a turn resolves undecided tool calls under (including `bypass` and `classify`), which calls skip review, and how a host supplies the person to ask.
* [The auto-review classifier](auto-review.md) - The model behind the `classify` review mode: two passes, what it is shown, the rule lists, failing closed, block limits.
* [Crossing the tool boundary](escalations.md) - A file tool's path outside the turn's roots, or a command outside its sandbox, as a reviewed question: `outsideRootAccess`, `sandboxEscape`, `confirmedEscalations` and the audit records.
* [Protected paths](protected-paths.md) - `isProtectedPath` and the name lists exported from `@namzu/sdk`, how a path is folded, what is not resolved, and what a list change costs a host.
* [Git in a folder that only looks like a repository](git-in-planted-folders.md) - A planted bare-looking folder cannot make git run a program: the read-only decision on a git line, the settings every shell command and host git call carries, and naming a real bare repository.
* [The salience-scored working set](salience-working-set.md) - Context scoring, multimodal token estimates, retention and recovery limits.

* [Accounts](accounts.md) - More than one credential per provider: the account registry, its additive accounts.json store, the account_bound session record and the usage_limit error code.
* [State file locks and recovery copies](state-files.md) - The lock-file protocol for small files several processes change, and the recovery copies kept in the Namzu home before such a file is replaced or when it cannot be read.

* [Session log](session-log.md) - The one append-only, hash-chained JSONL file per session: record schema, turn rules, the fold, and the layout under NAMZU_HOME.

* [Harness invariants](harness-invariants.md) - Ownership, budget conservation, result recovery and bounded live execution evidence.

* [Token budgets](token-budgets.md) - One ledger per root turn, shared with its child sessions: accounting, durable reservations and explicit recovery boundaries.
* [Prompt cache lifetime](prompt-cache-lifetime.md) - How a call reports the prompt cache's lifetime, the CacheClock that tracks when it lapses, and the provider option that picks it.

* [Paired harness verification](harness-verification.md) - Trace-attributed comparison and fresh confirmation of harness candidates.
* [Memory retrieval research](memory-research.md) - Source-backed retrieval gaps, admission fix and evaluation priorities.
* [Measured automatic memory recall](memory-recall-scores.md) - Live paired Luna low correctness and consumption results.



* [Learning guidance](learning-guidance.md) - The revisioned guidance store, evaluated promotion, rollback, source-bound skills, bounded projection and the carry-over of earlier stores.
* [Learning](learning.md) - The learning module every host shares: observations, the cycle, its store, the leak tripwire, the experience library, and the built-in generator.
* [Learning your work, one work profile at a time](work-profiles.md) - Draft direction: work profiles, consent defaults, readiness states, status surfaces, hand-off to a Pal and optional model training.
* [Durable learning records](learning-storage.md) - Scoped SQLite journals, immutable artifacts and explicit host execution.
* [Learning cycle](learning-cycle.md) - Generated guidance, independent evaluation, fresh confirmation and exact-revision activation.
* [Learning discovery](learning-discovery.md) - Select retained failures and atomically admit one experiment per task, evaluator and baseline.

* [The session index](sqlite-sessions.md) - The rebuildable index over every session log: sessions, turns, children, pending decisions, external ids and full-text search, in SQLite or scanned in memory.

* [Retained tool evidence](retained-tool-evidence.md) - Bounded indexed retrieval of original tool and conversation text from authorized session logs.
* [Assistant text phases](assistant-text.md) - Preserve public progress items while selecting settled answers and native replay.


* [Cancellation and timeouts](cancellation-and-timeouts.md) - Findings and open composition options for provider-request cancellation, the whole-turn timeout gap, and the two idle-timeout mechanisms.

* [Provider retry](provider-retry.md) - How a failed model call is retried, the options that shape the wait, and the policy the terminal chooses.

* [When a model declines to answer](model-refusal.md) - What the kernel does when a provider finishes a reply as a refusal: drop the refused reply, re-run once on another model, and settle refused instead of end_turn.

* [MCP protocol eras](mcp-protocol-eras.md) - The era model behind MCP negotiation, the single-round-trip legacy handshake across four versions, and why there is no waterfall.
* [MCP content blocks](mcp-content-blocks.md) - Which tool-result content types reach the model, which protocol revision introduced each, and how audio, resource_link and embedded resources are represented.
* [The MCP toolset](mcp-toolset.md) - mcpToolset(client, options): two live toolsets from a connected MCP server, with mcp__<server>__<rest> naming, deferred resource tools, and list_changed and reconnect updates.
* [MCP over sandbox stdio](sandbox-stdio-mcp.md) - SandboxStdioTransport: an MCP server run inside a sandbox over Sandbox.openStdio, never on the host, with the framing, the bounds and the per-request effect barrier.

* [Tool-result screening](tool-result-screening.md) - The registry boundary that judges a result before anything reads it, the four verdicts, what the two shipped screens decide and refuse to decide, and how a turn, a registry and the CLI each choose which ones apply.
* [The web tools](web-tools.md) - web_fetch (url, prompt, offset), pages as markdown, the content extractor seam, the fifteen-minute page cache, redirects to another host handed back, and web_search's missing backend.

* [Agent client protocol](agent-client-protocol.md) - Stdio prompt, permission, cancellation, scoped history and explicit host extensions.
* [Span attributes from the OpenTelemetry GenAI convention](telemetry-genai.md) - The convention names the kernel's spans carry beside its own, the version they are pinned to (1.41.1), where each value comes from, what is left out, the setting that turns them off and what to do when the convention moves.
* [Kernel facts](kernel-facts.md) - The data epoch and the desktop contract a host states in initialize, the inventory of on-disk formats and of what an installed desktop app relies on, the guard tests, and when to raise each number.
* [Decision models](decision.md) - Provider-agnostic System-1 decision models (yes/no, choice, score) and the Azure AI Foundry driver.
* [Text-only models and images](text-only-models-and-images.md) - How a conversation that holds an image keeps working on a model that cannot read one.
* [Repairing a request the provider rejects](request-repair.md) - How the runtime repairs and resends a request a provider rejects as invalid, so a conversation does not dead-end on a 400.
