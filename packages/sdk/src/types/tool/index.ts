import type { ChildProcess } from 'node:child_process'
import type { z } from 'zod'
import type { CodeAnalysisProvider } from '../code-analysis/index.js'
import type { CodeNavigationProvider } from '../code-navigation/index.js'
// Type-only, and circular by design: a tool-result guardrail is described in
// terms of the tool that produced the result, and the registry that holds
// the guardrails is described here. Erased at compile time, so neither
// module exists at runtime to depend on the other.
import type { ToolResultGuardrailSpec } from '../guardrail/index.js'
import type { SessionId, TurnId } from '../ids/index.js'
import type { InvocationState } from '../invocation/index.js'
import type { BackgroundJobOutputWaitOptions, BackgroundJobOutputWaitResult } from '../job/index.js'
import type { PermissionMode } from '../permission/index.js'
import type { Sandbox } from '../sandbox/index.js'
import type { ToolPresentation } from './presentation.js'

/**
 * The read-only slice of a `ToolManager` (`toolsets/manager.ts`) a running
 * tool's own `execute()` body is given, through {@link ToolContext.toolRegistry}.
 *
 * Replaces the old `ToolRegistryRef`, which also carried `activate` (a
 * mutation) and an optional `searchActive`. Availability is derived, not
 * mutated (see `ToolManager.availability`), so there is nothing left for a
 * tool body to activate: a tool that wants to make more of the catalogue
 * callable returns `ToolResult.reveals` instead, and the manager derives the
 * effect from that result once it is persisted onto the tool message.
 */
export interface ToolsView {
	has(name: string): boolean
	availability(name: string): ToolAvailability
	searchDeferred(query: string, limit?: number): readonly ToolDefinition[]
	/**
	 * Resolve exact names for `search_tools`' `select:` form: the deferred tools
	 * they name (an MCP tool also by its short name), the names that are already
	 * loaded, and the ones nothing matched. Optional so a structural view written
	 * before it existed stays valid; `search_tools` falls back to a name search.
	 */
	select?(names: readonly string[]): {
		readonly found: readonly ToolDefinition[]
		readonly available: readonly string[]
		readonly missing: readonly string[]
	}
}

/**
 * The slice of the skills registry a tool is given.
 *
 * Structural for the reason `ToolsView` is: this file is imported by
 * everything, and naming `SkillRegistry` here would drag the skill loader's
 * filesystem imports into every consumer's type graph.
 */
export interface SkillRegistryRef {
	/**
	 * Enumerate the metadata the model may use to discover a skill.
	 *
	 * Optional so an older structural registry that only supports named loads
	 * remains a valid host. `SkillTool` refuses its list mode when this member is
	 * absent: `names()` cannot distinguish a model skill from an operator-only
	 * one, so treating it as a safe catalog would disclose an authority boundary.
	 */
	catalog?():
		| readonly {
				/** The name the registry accepts, which may be namespaced by its host. */
				registeredName: string
				description: string
				location: string
				/**
				 * The skill's directory as the host reads it. Optional so a registry
				 * written before it existed still satisfies this interface; what the
				 * `skill` tool hands a host's `resolveModelDirectory` to map.
				 */
				directory?: string
				allowedTools?: string
				invocation?: 'model' | 'operator' | 'both'
		  }[]
		| Promise<
				readonly {
					registeredName: string
					description: string
					location: string
					directory?: string
					allowedTools?: string
					invocation?: 'model' | 'operator' | 'both'
				}[]
		  >
	/**
	 * Load a skill's full body, or `undefined` for a name nobody registered.
	 *
	 * Full disclosure by design: a tool call asking for a skill is asking
	 * for its instructions, and returning metadata the model already has in
	 * its manifest would answer a question it did not ask.
	 */
	load(name: string): Promise<
		| {
				skill: {
					metadata: {
						name: string
						description: string
						allowedTools?: string
						/**
						 * The literal union, not `string`. Widening it here would
						 * let a ref satisfy this interface while carrying a value
						 * `isInvocableBy` cannot read, and the failure would be a
						 * silent `both` — the fail-open answer.
						 */
						invocation?: 'model' | 'operator' | 'both'
						/** `fork` hands the skill to a delegated agent; see `SkillMetadata.context`. */
						context?: 'inline' | 'fork'
						agent?: string
						model?: string
						effort?: import('../provider/chat.js').ReasoningEffort
						background?: boolean
						/** The `hooks` block as the file wrote it; see `SkillMetadata.hooksSource`. */
						hooksSource?: string
					}
					body?: string
					/** The skill's directory, which `${CLAUDE_SKILL_DIR}` in `allowed-tools` names. */
					dirPath?: string
				}
		  }
		| undefined
	>
	/** Every registered name, for a "did you mean" that names real options. */
	names(): readonly string[]
	/**
	 * Read the hooks a skill carries, without attaching anything.
	 *
	 * Called by the `skill` tool for a skill whose front matter has a `hooks`
	 * block. Hooks are not a thing the kernel reads: the host that runs them
	 * answers. The answer says what to tell the model, whether the skill's
	 * `allowed-tools` may still be pre-approved, and, as `attach`, the one
	 * call that makes the hooks live. `attach` is called only once the skill's
	 * instructions have been delivered, like the tool grant's `commit`, and
	 * returns a handle that removes exactly what it attached.
	 *
	 * Absent, a skill that carries hooks loads without them, and without its
	 * `allowed-tools` pre-approval: a skill written to run its commands under
	 * its own guard must not run them unguarded and pre-approved.
	 */
	prepareHooks?(
		skill: {
			readonly name: string
			readonly dirPath?: string
			readonly hooksSource: string
		},
		options: SkillHooksOptions,
	): SkillHooksPlan
}

/** What a conversation keeps of a skill whose hooks were attached to it; see {@link ToolContext.recordSkillHooks}. */
export interface SkillHooksRecordFact {
	/** The skill's name. */
	readonly skill: string
	/** The skill's own folder. */
	readonly directory: string
	/** The skill's `allowed-tools` were left unapproved (a hook that guards its work could not be loaded). */
	readonly grantsWithheld: boolean
	/** The `skill` call that loaded it. */
	readonly toolCallId?: string
}

/** What the `skill` tool tells a host's hook reader about the use it is making of a skill. */
export interface SkillHooksOptions {
	/** The skill runs in a delegated agent: its hooks belong to that agent's run only. */
	readonly forked: boolean
	/**
	 * For a forked skill: the prompt the delegated agent is given, so the host
	 * can tell that agent from any other that starts at the same time.
	 */
	readonly prompt?: string
	/** The session the `skill` tool was called in. */
	readonly sessionId?: string
}

/** What a host decided about the hooks a skill carries; see {@link SkillRegistryRef.prepareHooks}. */
export interface SkillHooksPlan {
	/** One line for the model, and for the person, about the hooks. Empty when there is nothing to say. */
	readonly notice?: string
	/**
	 * The skill's `allowed-tools` must not be pre-approved: some hook that
	 * guards its work could not be loaded, or hooks cannot be attached here.
	 */
	readonly withholdGrants: boolean
	/**
	 * The hooks (or the refusal) belong to the conversation and should come
	 * back when it is continued: the `skill` tool keeps a record of the use
	 * ({@link ToolContext.recordSkillHooks}) once the instructions were
	 * delivered. Absent or false: nothing is kept (a forked skill, whose hooks
	 * belong to one run; a skill whose hooks are switched off).
	 */
	readonly resumable?: boolean
	/**
	 * Make the hooks live. Idempotent for a skill already attached to the
	 * conversation. A forked skill's host may be told the delegated prompt here,
	 * when it was not known to {@link SkillRegistryRef.prepareHooks}.
	 */
	attach(late?: { readonly prompt?: string }): SkillHooksHandle
}

/** What {@link SkillHooksPlan.attach} gives back. */
export interface SkillHooksHandle {
	/**
	 * For a forked skill: bind the hooks to the delegated agent that is about
	 * to start, and end them when it ends. Absent for an inline skill, whose
	 * hooks last as long as the conversation.
	 */
	readonly remove: () => void
}

/**
 * Where a WebSocket monitor connects, already checked.
 *
 * `addresses` are what the caller verified are outside the host's own
 * network; the connection is pinned to them and never resolves the name
 * itself. A caller that did not check must not hand it a target: the registry
 * trusts it, as it trusts a spawn it is given.
 */
export interface MonitorWebSocketTarget {
	readonly url: string
	readonly protocols?: readonly string[]
	readonly addresses: readonly { readonly address: string; readonly family: 4 | 6 }[]
}

/**
 * The slice of the background job registry a tool is given.
 *
 * A structural reference rather than the class, for the reason
 * `ToolsView` exists: this type file is imported by everything, and
 * naming the implementation here would drag a `node:child_process` module
 * into every consumer's type graph. `owner` is not on this surface at all —
 * the executor binds it to the turn, so a tool cannot start a job that
 * outlives, or is billed to, somebody else's run.
 */
export interface BackgroundJobRegistryRef {
	start(params: { command: string; workingDirectory: string; description?: string }): {
		id: string
		status: string
		/** The file the job's output is also written to, when the host keeps one. */
		outputFile?: string
	}
	/**
	 * Register work this host runs itself — a remote server's task, not a
	 * command — as a job, so the model reads its result through the same id,
	 * output and exit notice as any other. `write` appends to that output and
	 * `settle` ends it; the returned `onStop` says when the job was killed or
	 * its owner tore it down, so the work can be cancelled at its source.
	 * Optional: a host that cannot hold work it did not spawn omits it.
	 */
	startExternal?(params: { command: string; description?: string }): {
		readonly id: string
		write(text: string, stream?: 'stdout' | 'stderr'): void
		settle(params?: { readonly exitCode?: number }): void
		onStop(listener: () => void): () => void
	}
	/**
	 * Start a command whose stdout lines reach the model as events while it
	 * runs, and which is stopped at `timeoutMs`. The host clamps the timeout to
	 * its own ceiling and the clamped value comes back, so the caller reports
	 * the deadline that will actually fire. Optional, like `adopt`: a host that
	 * cannot deliver events must omit it, and the `monitor` tool then refuses
	 * rather than start a watch nobody will hear from. Throws when the owner is
	 * at its job cap.
	 */
	startMonitor?(params: {
		command: string
		description: string
		timeoutMs: number
		workingDirectory?: string
	}): { job: { id: string; status: string }; timeoutMs: number }
	/**
	 * Start a monitor whose source is a WebSocket connection. Separate from
	 * {@link startMonitor} so a host that implements that one for commands is
	 * not handed an input it was not written for; a host without this method
	 * refuses a `ws` call with a plain message. The target's addresses are
	 * already checked; see {@link MonitorWebSocketTarget}.
	 */
	startWebSocketMonitor?(params: {
		description: string
		timeoutMs: number
		workingDirectory?: string
		webSocket: MonitorWebSocketTarget
	}): { job: { id: string; status: string }; timeoutMs: number }
	get(id: string): {
		id: string
		status: string
		exitCode?: number
		error?: string
		/** When it last wrote output (epoch ms); absent until it has. */
		lastOutputAt?: number
		/** The file the job's output is also written to, when the host keeps one. */
		outputFile?: string
	}
	/**
	 * Take over a process the caller already started and is waiting on, so a
	 * foreground command that outran its timeout can keep running as a job
	 * instead of being killed. Optional: a host without it (or a sandboxed
	 * turn) keeps the kill. Throws when the owner is at its job cap.
	 */
	adopt?(params: {
		command: string
		description?: string
		child: ChildProcess
		workingDirectory?: string
		initialOutput?: readonly { readonly stream: 'stdout' | 'stderr'; readonly text: string }[]
	}): { id: string; status: string; outputFile?: string }
	/**
	 * Offer a foreground command this call is waiting on for hand-over to the
	 * background, until the returned function is called. `background` is asked
	 * to take the command over (`user`: the person asked; `message`: a message
	 * from the person must reach the model) and says whether it did. Optional:
	 * a host without it never moves a running command, and the call keeps the
	 * kill.
	 */
	registerForeground?(entry: {
		command: string
		background(reason: 'user' | 'message'): boolean
	}): () => void
	/**
	 * Resolves once the process exists or failed to start (`error` says why).
	 * Optional: a host that cannot tell may omit it, and `bash` then replies
	 * without waiting.
	 */
	awaitStarted?(id: string): Promise<{ readonly error?: string }>
	read(
		id: string,
		opts?: { fromOffset?: number },
	): {
		chunk: string
		nextOffset: number
		droppedBytes: number
		status: string
		exitCode?: number
		error?: string
	}
	kill(id: string): Promise<{ id: string; status: string }>
	list(): readonly {
		id: string
		command: string
		status: string
		/** `monitor` for a job the `monitor` tool started. */
		kind?: 'monitor'
		/** What a monitor watches. */
		description?: string
		/** When the job started (epoch ms). Optional for hosts that do not keep it. */
		startedAt?: number
		/** When it last wrote output (epoch ms); absent until it has. */
		lastOutputAt?: number
		/** Its last non-empty output line, flattened and clipped. */
		lastOutputLine?: string
	}[]
	/**
	 * Whether the job's process is still there, asked of the system rather than
	 * taken from the record. Optional: a host that cannot probe omits it, and a
	 * running job is then reported as alive on the registry's word.
	 */
	isAlive?(id: string): boolean
	/**
	 * Await this job's exit instead of reading it in a loop; resolves at
	 * once for a job that has already stopped. Optional, and added after
	 * the rest of this surface: a host implementing this interface directly
	 * rather than through `bindOwner` may not have it yet, so `wait_for_job`
	 * checks for it and says so rather than assuming every host can wait.
	 */
	waitForExit?(
		id: string,
		opts?: { signal?: AbortSignal },
	): Promise<{
		id: string
		status: string
		exitCode?: number
		error?: string
	}>
	/** Observe a bounded literal output condition. Does not express exit-wait intent. */
	waitForOutput?(
		id: string,
		opts: BackgroundJobOutputWaitOptions,
	): Promise<BackgroundJobOutputWaitResult>
	/**
	 * Say that the model is waiting on this job, so the turn stays open for it
	 * when the model stops calling tools.
	 *
	 * Called only by the exit mode of `wait_for_job`. Output readiness does not
	 * mark a job here. The kernel holds a finishing
	 * run open — bounded, and for no model tokens — only for a job marked
	 * here; a job nobody marked never delays a turn, which is what a dev server
	 * or a watcher needs. Optional for the reason `waitForExit` is: a host
	 * implementing this interface directly may have nowhere to record the
	 * intent, and then there is simply no hold.
	 */
	markAwaited?(id: string): void
	/**
	 * Say that this job's exit and output have just been handed to the model by
	 * a tool result (`wait_for_job` returning the exit, `job` read of a stopped
	 * job), so the exit notice that would announce the same exit is withdrawn
	 * instead of repeating it. Optional for the reason `markAwaited` is.
	 */
	markCollected?(id: string): void
}

/**
 * Tracks which files the agent has read in the current turn.
 * Write tool consults this to enforce the "read before overwrite" invariant
 * an existing file must be read first or the write fails.
 * Keys are the resolved path used by the tool — sandbox-relative when a sandbox
 * is active, absolute (`workingDirectory`-resolved) otherwise.
 */
export interface FileReadTracker {
	/**
	 * `content` lets the tracker fingerprint what was read, which is what
	 * makes drift detectable later. Optional so a host that only needs the
	 * read-before-overwrite guard can keep its existing implementation.
	 * `fullWriteCallId` links a successfully written complete body to its
	 * execution; pass ToolContext.toolUseId only after the write succeeds.
	 */
	recordRead(key: string, content?: string, fullWriteCallId?: string): void
	hasRead(key: string): boolean
	/**
	 * Optional witness of a successful full-body write, supplied by the executing
	 * tool through recordRead's third argument. An unchanged later observation
	 * preserves it; different or unknown content clears it. Never infer from a name.
	 */
	writeCallId?(key: string): string | undefined
	/**
	 * Optional chain of calls whose bodies compose the current content: the
	 * full-body write that started it, then the successful edits applied on
	 * top of it, in order.
	 *
	 * Defined only while at least one edit sits on a witnessed write — exactly
	 * when `writeCallId` is not. An edited file's body is no longer the write
	 * call's body, and a consumer that knows only `writeCallId` has to keep
	 * seeing nothing there rather than a claim that has quietly stopped being
	 * true. The chain names INPUTS: reconstructing the body means replaying
	 * those calls' visible arguments and checking the result against
	 * `fingerprint(key)`, never asserting it.
	 */
	editChain?(key: string): { rootWriteCallId: string; editCallIds: readonly string[] } | undefined
	/**
	 * Optional record of a successful edit's resulting content, with the call
	 * that produced it.
	 *
	 * Does everything `recordRead(key, content)` does, and additionally extends
	 * the chain when this edit ran against content the ledger already had a
	 * fingerprint for and a witnessed write underneath it — the two facts that
	 * make the replay reproducible. Missing either, it is an ordinary
	 * observation of a body nobody can replay: the fingerprint advances and the
	 * chain is cleared. Pass ToolContext.toolUseId only after the edit succeeded.
	 */
	recordEdit?(key: string, content: string, callId: string): void
	/**
	 * Optional: the fingerprint of the content the agent itself last put in
	 * the file at `key` through a full write or an edit, if it did. A file the
	 * agent only read, or never touched, has none. Shell redirection is not
	 * seen here: such a file is of unknown authorship. Used by the auto-mode
	 * classifier to tell a script the agent wrote from one it did not.
	 */
	authoredFingerprint?(key: string): string | undefined
	/** Optional: when this ledger began, in milliseconds since the epoch. */
	readonly startedAt?: number
	/**
	 * Optional: the ledger a delegated child starts with. Its own read record,
	 * empty, because what a child has read is not what its parent or a sibling
	 * has, and the stale-write refusal compares the disk to the reader's own
	 * reads. What the family authored ({@link authoredFingerprint},
	 * {@link startedAt}) is shared with it. A tracker without this is not
	 * handed to a child.
	 */
	forChild?(): FileReadTracker
	/**
	 * Optional witness of a read that returned the file WHOLE, with the
	 * fingerprint of the rendering it returned.
	 *
	 * Does everything `recordRead(key, content)` does, and additionally records
	 * that the body is visible in `callId`'s receipt — not as text this ledger
	 * holds, but as the exact rendering `callId` emitted, so a consumer can
	 * check the receipt it can see against `renderedFingerprint` before
	 * referencing it. A partial read never calls this: a window proves nothing
	 * about the rest of the file. Pass `ToolContext.toolUseId` and the
	 * fingerprint of the tool's own output string.
	 *
	 * The witness is recorded only where no write witness or chain survives the
	 * observation, because a write-rooted body is one the model composed and
	 * can be replayed through. It is cleared by exactly what clears a write
	 * witness — different or unknown content — and additionally by any
	 * `recordEdit`, because a read roots no chain: the body it witnesses exists
	 * only as a rendering, and nothing may be replayed on top of it.
	 */
	recordFullRead?(key: string, content: string, callId: string, renderedFingerprint: string): void
	/**
	 * Optional body of a file whose latest observation was the whole file (a
	 * full read, a full write, or an edit's result), for a host that wants to
	 * show what changed under it. Absent after a windowed read, for a file too
	 * large to keep, and once the ledger has dropped the oldest bodies.
	 */
	fullBody?(key: string): string | undefined
	/** Optional: the keys {@link fullBody} holds a body for, oldest first. */
	fullBodyPaths?(): readonly string[]
	/**
	 * Optional: record that the whole file now reads `content`, as an
	 * observation with no witness (the host has told the model about it, or
	 * read it itself). Advances the fingerprint and the kept body, so the next
	 * mutation compares against this body and not the one before it.
	 */
	recordFullBody?(key: string, content: string): void
	/**
	 * Optional witness of the full read above: the call whose receipt holds the
	 * body, and the fingerprint of what that call emitted.
	 *
	 * `renderedFingerprint` is deliberately not the body's fingerprint —
	 * `fingerprint(key)` is that. It describes the RECEIPT, so a consumer
	 * admits the reference only while the receipt it can see is byte-for-byte
	 * what the tool returned; an elided, spilled or cleared one is not.
	 *
	 * The derived work context asks a tracker for `writeCallId` and
	 * `fingerprint` before it reads any witness at all — a name alone does not
	 * say the ledger is the one execution wrote — so a tracker implementing
	 * this pair and neither of those still establishes nothing.
	 */
	readWitness?(key: string): { callId: string; renderedFingerprint: string } | undefined
	/**
	 * Optional note that a built-in mutation has just refused this path because
	 * the body on disk differs from the fingerprint above.
	 *
	 * Not an observation. The refusing tool read the disk, but all it reports
	 * here is the disagreement — recording the body it found would re-baseline
	 * the drift check and admit the very mutation that was refused. An
	 * implementation must therefore leave `fingerprint`, `hasRead`,
	 * `writeCallId`, `editChain` and `readWitness` exactly as they were, and any
	 * later content observation clears the flag. It exists so a consumer that
	 * cannot read the filesystem — the derived work context — can stop
	 * referencing a body it has been told is stale, without a check of its own.
	 */
	recordDriftObserved?(key: string): void
	/**
	 * Optional note of the last read of one window of a file: the call whose
	 * receipt shows it, the fingerprint of that receipt, and the fingerprint of
	 * the whole body at the time.
	 *
	 * Lets a repeat read of the same window answer "unchanged" instead of
	 * returning the lines again. Only the read tool writes it, and it is only
	 * trusted together with {@link ToolContext.receiptVisible}: a receipt that
	 * has since been cleared, summarised away or edited is no answer.
	 */
	recordReadWindow?(key: string, window: string, entry: ReadWindowEntry): void
	/** What {@link recordReadWindow} last noted for this window of this file. */
	readWindow?(key: string, window: string): ReadWindowEntry | undefined
	/** Whether a refused mutation has reported this path stale since the last observation. */
	driftObserved?(key: string): boolean
	/**
	 * Fingerprint of the body captured at the last read, when one was.
	 *
	 * A file mutation is computed against what the agent READ, and between
	 * that read and the write the file may have moved under it — a person
	 * editing in an editor, another process, a second agent. The in-process
	 * lock cannot see any of those. Comparing this against the body actually
	 * on disk at mutation time is what turns a silent lost update into a
	 * refusal the agent can act on by re-reading.
	 */
	fingerprint?(key: string): string | undefined
}

/** The last read of one window of a file; see {@link FileReadTracker.recordReadWindow}. */
export interface ReadWindowEntry {
	readonly callId: string
	/** Fingerprint of the exact text the read returned. */
	readonly renderedFingerprint: string
	/** Fingerprint of the whole file body at that read. */
	readonly contentFingerprint: string
}

export interface ToolPauseOption {
	readonly id: string
	readonly label: string
	readonly description?: string
}

export interface ToolPauseRequest {
	/**
	 * Names this pause within the call.
	 *
	 * A tool call may pause more than once — "which environment", then
	 * "are you sure" — and the answers have to be told apart. The name is
	 * what a resume payload is routed by, so it is the author's to choose
	 * and should describe the decision, not the tool.
	 */
	readonly name: string
	/** The question, in the words the human will read. */
	readonly prompt: string
	/** Short topic label, when the surface showing this has room for one. */
	readonly header?: string
	readonly options?: readonly ToolPauseOption[]
	readonly multiSelect?: boolean
	/** Defaults to true: a human who disagrees with every option can say so. */
	readonly allowFreeText?: boolean
}

/**
 * How a pause ended.
 *
 * `unanswered` is deliberately not a variant of `answered` with an empty
 * selection. A tool that pauses to ask "may I charge this card" and reads
 * silence as yes is worse than one that never asked, so the absence of an
 * answer has its own shape and cannot be destructured into consent by
 * accident.
 */
export type ToolPauseOutcome =
	| {
			readonly status: 'answered'
			readonly selectedOptionIds: readonly string[]
			readonly text?: string
	  }
	| { readonly status: 'unanswered'; readonly reason: string }
	| { readonly status: 'aborted' }

export type RequestToolPause = (request: ToolPauseRequest) => Promise<ToolPauseOutcome>

/**
 * Where one tool execution entered the runtime from.
 *
 * The executor owns this value. A nested caller supplies only its private
 * operation context to {@link ToolContext.dispatchTool}; the executor derives
 * the parent id from the context it already issued, so a tool cannot relabel
 * itself as somebody else's child.
 */
export type ToolCallSource =
	| { readonly kind: 'direct' }
	| { readonly kind: 'nested'; readonly parentToolUseId: string }
	| {
			readonly kind: 'code'
			readonly parentToolUseId: string
			/** The code runtime's id, unique within the parent program. */
			readonly runtimeToolCallId: string
	  }

/**
 * Operation authority a trusted tool may narrow when it dispatches another
 * tool.
 *
 * `signal` is fused with the parent call's signal; it can revoke authority
 * earlier but can never extend the parent's lifetime. `runtimeToolCallId`
 * identifies one request inside a model-authored program. The executor still
 * chooses the child's event identity and the parent lineage; durable pause
 * ownership stays with the model-issued ancestor present in the checkpoint.
 */
export interface ToolDispatchOptions {
	readonly signal?: AbortSignal
	readonly runtimeToolCallId?: string
	/**
	 * A pre-approval that holds for this one dispatch only. It answers a call no
	 * rule decided (the gate said "review" with no rule matched); it never
	 * reopens a call a rule denied or sent to review, or the dangerous-command
	 * floor stopped, and never covers a call the tool declares needs approval.
	 */
	readonly allow?: (call: { readonly name: string; readonly input: unknown }) => boolean
	/**
	 * For a tool that is loading text for a model: a call that the turn's auto mode
	 * would send to its reviewer (and that no rule denies) is not run and not treated
	 * as a failure. It comes back unsuccessful with `data.handedOff === true`, so the
	 * caller can ask the model to make the call itself, where the reviewer sees it.
	 */
	readonly handOff?: boolean
	/**
	 * Asked after the call is allowed and before it starts. Returns `undefined`
	 * to let it run, or the reason it is not to run, which comes back as the
	 * dispatch's failure with nothing started and no tool event written.
	 */
	readonly beforeRun?: (call: {
		readonly name: string
		readonly input: unknown
		readonly toolUseId: string
	}) => Promise<string | undefined>
}

export interface ToolContext {
	/**
	 * Host-owned read snapshot. Bound to this tool call's lifetime, including its
	 * deadline; an optional signal can cancel capture earlier. Never replays
	 * effects. Unsupported stores return undefined.
	 */
	captureSessionEvidence?: (
		maxReadBytes?: number,
		signal?: AbortSignal,
	) => Promise<import('../../store/evidence/types.js').SessionTextEvidenceSource | undefined>

	/** The session this call belongs to. */
	sessionId: SessionId
	/** The turn this call belongs to. */
	turnId: TurnId
	workingDirectory: string
	/**
	 * Called by the shell tool, after a command has finished, when the folder the
	 * session's next shell command starts in is a different folder from the one
	 * this command started in (it ran `cd`, or was put back at the working
	 * directory for leaving the allowed folders). Awaited before the result is
	 * returned, so what a host does here is done before the next command. Never
	 * called with the same folder twice in a row, and not at all for a command
	 * that did not move.
	 */
	workingDirectoryChanged?: (change: {
		readonly from: string
		readonly to: string
	}) => Promise<void> | void
	/**
	 * Directories besides the working directory the file tools may reach,
	 * absolute. A host adds one for a session (`/add-dir`); a sandboxed turn
	 * binds each. Relative paths still resolve against the working
	 * directory; an absolute path inside any of these is accepted.
	 */
	additionalDirectories?: readonly string[]
	/** Host-owned absolute file paths available to read, write and edit, including in a sandbox. */
	allowedFiles?: readonly string[]
	/**
	 * Whether the session's read rules deny an absolute path. The search tools
	 * (`grep`, `glob`) call it for every file they would list or open and skip
	 * a denied one, so a search over a folder holding a denied file succeeds
	 * without showing or reading it. The executor supplies it from the turn's
	 * authorization gate (what the `read` tool would be told for that path);
	 * absent, no rules apply.
	 */
	readDenied?: (absolutePath: string) => boolean
	/**
	 * Absolute path of the directory holding THIS session's retained tool
	 * output (the files an oversized result was saved to). The `read` tool may
	 * open a regular file in it, and only that, without the path being a
	 * reviewed or added directory: the model was already shown the path in the
	 * result it came from. Set by the executor whenever the turn retains output.
	 */
	retainedOutputDirectory?: string
	/**
	 * Absolute paths outside the working directory and the added directories
	 * that THIS call was approved to reach.
	 *
	 * Set by the executor only for a call a review approved after the
	 * kernel named these paths in it (`ToolCallSummary.escalation`), and only
	 * when the turn asked for that (`QueryParams.outsideRootAccess:
	 * 'review'`). The file tools treat each as one more root for this call
	 * alone; nothing here widens the next call. Absent is the ordinary case:
	 * a path outside the roots is refused.
	 */
	approvedPaths?: readonly string[]
	/**
	 * This call was approved to run outside the turn's sandbox.
	 *
	 * Set by the executor only when a reviewer CONFIRMED the escape for this
	 * call by id (`HITLResumeDecision.confirmedEscalations`) and the turn
	 * allows escapes at all (`QueryParams.sandboxEscape: 'review'`). A tool
	 * that offers an escape honours it only when this is `true`, and refuses
	 * the request otherwise.
	 */
	sandboxEscapeApproved?: boolean
	abortSignal: AbortSignal
	env: Record<string, string>
	/**
	 * Folders added to the END of a host shell command's PATH: the `bin/`
	 * folders of the plugins enabled right now. Read per command. A sandboxed
	 * command does not get them (the folders are not inside the sandbox).
	 */
	pluginBinDirs?: () => readonly string[]
	log: (level: 'info' | 'warn' | 'error', message: string) => void
	permissionContext?: {
		mode: PermissionMode
		sessionId: string
		turnId: string
		workingDirectory: string
	}

	invocationState?: InvocationState

	toolRegistry?: ToolsView
	/**
	 * The names this turn may call, if the turn was narrowed.
	 *
	 * Enforced at dispatch, not only used to decide which schemas the model is
	 * shown. It was the latter alone for a while, which made the narrowing
	 * presentational: a step could withhold a tool from the request and the
	 * executor would still run it when the model named it anyway — from
	 * repeated context, from a gateway with its own tool memory, or from a
	 * replayed prefix.
	 *
	 * Absent means no narrowing, which is not the same as an empty list: an
	 * empty list is a turn that may call nothing.
	 */
	allowedTools?: readonly string[]
	sandbox?: Sandbox
	/**
	 * Symbol resolution for this turn, when a host wired one up.
	 *
	 * Absent means the `lsp` tool is not registered at all — see
	 * `tools/builtins/lsp.ts` for why a tool that is always present and
	 * always says "unavailable" is worse than one that is not there.
	 */
	codeNavigation?: CodeNavigationProvider
	/**
	 * A semantic index of JavaScript/TypeScript, for the `code_analysis` tool.
	 *
	 * Same rule as `codeNavigation`: absent means the tool is not registered,
	 * so a tool that is always present and always says "unavailable" never
	 * exists. See `tools/builtins/code-analysis.ts`.
	 */
	codeAnalysis?: CodeAnalysisProvider
	fileReadTracker?: FileReadTracker
	/**
	 * Whether the receipt of an earlier call is still, byte for byte, in the
	 * conversation the model is shown. Absent when the host cannot say; a tool
	 * must then treat the answer as no.
	 */
	receiptVisible?: (callId: string, renderedFingerprint: string) => boolean

	/**
	 * The conversation this call belongs to, read live: the messages the model
	 * is shown right now, including the assistant message that issued this
	 * call, and the system prompt assembled for the current iteration.
	 *
	 * Absent when the host cannot say. A tool that needs it (one that starts a
	 * delegate which continues this conversation) must then refuse rather than
	 * start the delegate without the context it was asked to inherit. Read
	 * only: the arrays are the turn's own and a tool must copy before it
	 * changes anything.
	 */
	conversation?: {
		messages(): readonly import('../message/index.js').Message[]
		systemPrompt(): string | undefined
	}

	/**
	 * Where work that outlives this call is held.
	 *
	 * Absent means the host has provided nowhere to put a background job, and
	 * a tool asked for one must REFUSE rather than fall back to `cmd &`. The
	 * fallback is not a lesser version of this — under the local sandbox's
	 * `linux-namespace` tier the wrapping `sh` is PID 1 of a fresh PID
	 * namespace, so a backgrounded grandchild dies the moment that shell
	 * exits, on the successful path. It returns in milliseconds looking like
	 * it worked, with the work already dead. It is also absent from sandboxed
	 * query-built contexts: the shipped registry owns host processes and
	 * cannot preserve a sandbox boundary.
	 */
	backgroundJobs?: BackgroundJobRegistryRef

	/**
	 * Where the `skill` tool reads from.
	 *
	 * Absent means the turn has no skills, and the tool says so rather than
	 * reporting an empty list — "no skills here" and "no registry" are
	 * different answers.
	 */
	skills?: SkillRegistryRef

	/**
	 * How this turn reaches the web.
	 *
	 * Two independent halves, and either may be absent. This kernel ships a
	 * guarded fetch provider and NO search backend, so `search` missing is
	 * the ordinary case rather than a failure — the tools say which piece is
	 * missing so an operator can tell a wiring decision from a fault.
	 */
	web?: {
		readonly fetch?: {
			fetch(request: {
				url: string
				signal?: AbortSignal
				/** `same-host` asks for a redirect to another site to be handed back, not followed. */
				redirects?: 'follow' | 'same-host'
				headers?: Readonly<Record<string, string>>
			}): Promise<{
				url: string
				status: number
				contentType?: string
				body: string
				truncated: boolean
				redirects: readonly string[]
				/** A redirect that was not followed; `body` is then empty. */
				redirect?: { url: string; status: number }
			}>
		}
		/**
		 * Answers a prompt from a page with a small model. Optional: without
		 * it `web_fetch` returns the page as markdown instead of an answer.
		 */
		readonly extract?: {
			extract(request: {
				url: string
				prompt: string
				content: string
				instruction: string
				body: string
				signal?: AbortSignal
				sessionId: string
				turnId: string
			}): Promise<string | undefined>
		}
		readonly search?: {
			search(request: {
				query: string
				limit?: number
				signal?: AbortSignal
			}): Promise<{
				query: string
				hits: readonly { title: string; url: string; snippet?: string }[]
			}>
		}
	}

	/**
	 * Formerly: narrow the turn's tools to what a skill's `allowed-tools`
	 * named. That reading was backwards — the field pre-approves, it never
	 * restricts — and the kernel no longer supplies this member, so a tool
	 * that calls it through `?.` does nothing.
	 *
	 * @deprecated Never supplied by the kernel since `allowed-tools` became a
	 * pre-approval. Use {@link ToolContext.grantSkillTools}. Removed in the
	 * next major.
	 */
	adoptSkillScope?: (scope: {
		skill: string
		allowedTools: readonly string[]
	}) => void

	/**
	 * Pre-approve what a loaded skill's `allowed-tools` names, for the rest of
	 * this turn.
	 *
	 * Called by the `skill` tool. It never narrows anything: every tool the
	 * turn had stays callable, and a call the grant does not cover is reviewed
	 * exactly as before. A covered call skips the approval prompt, but not an
	 * operator `deny` or `ask` rule, plan mode, `strict` mode, a destructive
	 * call or one that reaches outside the turn's roots or sandbox. Each call
	 * approved this way is written to the session's audit trail naming the
	 * skill.
	 *
	 * Returns what would be granted and what was ignored (an unknown tool
	 * name, a pattern on a tool without a command line, a tool every call of
	 * which is destructive), so the tool can tell the model. Nothing is
	 * recorded until `commit()` is called: the caller commits only once the
	 * skill's instructions have actually been delivered, so a load that fails
	 * afterwards leaves no approval behind. Absent outside a turn, where
	 * there is nothing to grant into.
	 */
	grantSkillTools?: (grant: {
		readonly skill: string
		/** The parsed entries, as `parseAllowedTools` returns them. */
		readonly allowedTools: readonly string[]
		/** The skill's directory, for `${CLAUDE_SKILL_DIR}` / `${NAMZU_SKILL_DIR}`. */
		readonly skillDirectory?: string
	}) => {
		readonly granted: readonly string[]
		readonly ignored: readonly {
			readonly entry: string
			readonly reason: string
		}[]
		/** Record the grant in the turn. Idempotent. */
		readonly commit: () => void
	}

	/**
	 * Keep, in the conversation's own record, that a skill's hooks were attached
	 * (or refused) for it, so a host that continues the conversation later can
	 * attach them again. Called by the `skill` tool once the instructions were
	 * delivered, only for a skill the host's {@link SkillHooksPlan.resumable}
	 * names. Resolves `true` when the record was written; `false` (it does not
	 * throw) when it could not be, and the tool then says so in its result.
	 * Absent outside a turn that has a session log.
	 */
	recordSkillHooks?: (fact: SkillHooksRecordFact) => Promise<boolean>

	/**
	 * Effective model-visible character cap for this tool result.
	 *
	 * Present on executor-owned calls so a tool that can paginate does so
	 * before the generic head+tail fallback loses its middle. `0` means the
	 * host disabled the cap; absent means a direct host invocation did not
	 * declare one.
	 */
	maxToolOutputChars?: number

	/**
	 * Screens the TURN asked for, applied to results this call produces.
	 *
	 * Worth having because a turn usually does not build its registry: a host
	 * assembles one and hands it to `runAgent`, so a registry-construction
	 * option alone is the host's to write and the kernel's default reaches
	 * nobody.
	 *
	 * The registry's own {@link ToolManagerConfig.resultGuardrails} (`toolsets/manager.ts`) WIN when
	 * the registry was built with them — including an empty array, which means
	 * none — because a registry that stated its policy has stated it. These
	 * apply to a registry that declared none, which is the ordinary case: a
	 * host assembles a registry and hands it to a turn it does not own.
	 *
	 * `undefined` means the turn declared none; an empty array means the turn
	 * declared none ON PURPOSE, which is how a caller turns off a screen the
	 * executor would otherwise install by default.
	 */
	toolResultGuardrails?: readonly ToolResultGuardrailSpec[]

	/**
	 * Run another tool through the same dispatch this call came through.
	 *
	 * For `run_code`, whose whole purpose is calling tools in a loop. NOT
	 * added to {@link ToolsView}: that ref is about discovering and
	 * activating tools, and putting `execute` on it would make "can dispatch"
	 * a property of holding a registry reference rather than a capability a
	 * host wired deliberately.
	 *
	 * Available only for this invocation. The executor closes it when the
	 * visible call settles or is abandoned, aborts calls already started by
	 * it, and waits for their executor-owned terminal records before reporting
	 * the parent complete. Retaining the function does not retain authority.
	 *
	 * Tools are host-installed code — the model cannot add one — so the trust
	 * boundary this protects is the MODEL's reach. `allowedTools` is enforced
	 * again at dispatch. When the turn has an operator authorization gate, a
	 * nested call must be explicitly allowed by that gate; a deny or an
	 * undecided call fails closed because another durable human review cannot
	 * be opened from inside the already-executing parent.
	 */
	dispatchTool?: (
		name: string,
		input: unknown,
		options?: ToolDispatchOptions,
	) => Promise<ToolResult>

	/**
	 * The `tool_use_id` of the assistant block that triggered this
	 * execution. Tools that spawn background work (e.g. coordinator
	 * `create_task`) thread this id into their tracking metadata so
	 * a later, asynchronous completion can be replied back as a
	 * canonical `tool_result` content block bound to the same id.
	 * Optional because not every executor path provides it yet.
	 */
	toolUseId?: string

	/**
	 * Stable, turn-scoped identity shared by every direct tool call the model
	 * issued in the same response batch.
	 *
	 * `toolUseId` answers "which call is this?"; this answers "which sibling
	 * calls were launched together?". Hosts use it to keep a concurrent group
	 * visible while one sibling is still running without accidentally reviving
	 * terminal work from an older batch or another turn whose provider reused a
	 * call id. Optional because a host may invoke a tool directly, outside the
	 * query executor.
	 */
	toolBatchId?: string

	/**
	 * How this execution entered the tool registry.
	 *
	 * Present on executor-owned calls. Optional because a host may invoke a
	 * tool directly outside a turn and construct its own minimal context.
	 */
	source?: ToolCallSource

	/**
	 * Raise a durable pause and wait for a human to resolve it.
	 *
	 * The pause machinery is excellent and was reachable from exactly four
	 * kernel-owned points — the plan gate, the tool-review gate, the
	 * iteration cadence, and one built-in question tool. A host-authored
	 * tool had no seam to it, so the operations that most want their own
	 * confirmation with their own wording (a spend, an outbound post, a
	 * destructive migration) had to settle for the generic tool-review
	 * gate or hand-thread a recorder and a resume callback into a private
	 * builder, which nothing in this type suggested was possible.
	 *
	 * The park is a real checkpoint, so a host can see the pause on every
	 * surface a tool-review park appears on, and the answer routes back by
	 * name on resume — several tools pausing in one batch each get their
	 * own, and one tool may pause more than once.
	 *
	 * Absent when whatever is driving the tool provides no route to a
	 * human — a host calling a tool directly, outside a turn. A tool must
	 * treat it as optional and decide what to do without one, and must
	 * never read an unanswered pause as consent; the outcome says which it
	 * was, in its own shape, so silence cannot be destructured into a yes.
	 */
	requestPause?: RequestToolPause

	/**
	 * Span to parent this tool's `execute_tool` span to.
	 *
	 * OTel's GenAI conventions define a strict hierarchy —
	 * `invoke_agent` → `chat {model}` → `execute_tool` — and vendor
	 * dashboards rely on it. `startActiveSpan` cannot supply the parent
	 * here: the span-owning bodies upstream are async GENERATORS, and a
	 * generator resumes on its consumer's async context, so the ambient
	 * context is already gone by the time a tool runs. Passing the parent
	 * explicitly is the only approach that actually works, and
	 * `ToolContext` is already threaded to exactly the right place.
	 */
	parentSpan?: import('@opentelemetry/api').Span

	/**
	 * Say how far along you are, for a host rendering a live view.
	 *
	 * A tool may run for the full per-tool deadline — two minutes by
	 * default — and before this it was silent for all of it: a host could
	 * show that a build had started and then nothing until it finished or
	 * timed out.
	 *
	 * Fire-and-forget and never throws, so a tool can call it freely
	 * without wrapping it. This is latest state, not a log: while a host is
	 * consuming one update, later calls replace the single pending update.
	 * Each published message is capped at 8 KiB of UTF-8 with a visible
	 * omission marker, and every accepted update settles before that call's
	 * terminal event. Put complete output in `ToolResult`, not here.
	 *
	 * The model never sees these: progress answers "is it still working?",
	 * which is a question only a human asks, and putting it in the
	 * conversation would spend tokens telling the model something it cannot
	 * act on.
	 *
	 * Absent when the executing surface has no event stream to write to.
	 */
	report?: (message: string, fraction?: number, details?: ToolProgressDetails) => void
}

/** A bounded snapshot of a running command's recent plain-text output. */
export interface ToolOutputWindow {
	readonly sequence: number
	readonly stdout: { readonly lines: readonly string[]; readonly omitted: number }
	readonly stderr: { readonly lines: readonly string[]; readonly omitted: number }
}

/** Facts a tool can attach to a progress report besides its words. */
export interface ToolProgressDetails {
	readonly childSessionId?: string
	readonly childStatus?: import('../agent/task.js').AgentTaskState
	/** Lines of output the call has produced so far, counted by the tool itself (never by a renderer from what it was shown). */
	readonly outputLines?: number
	readonly output?: ToolOutputWindow
}

export interface ToolResult {
	success: boolean
	output: string
	data?: unknown
	error?: string
	/**
	 * Rich content for the MODEL, when a string cannot carry it — a
	 * screenshot, a chart, a PDF. `output` stays the text the host and the
	 * transcript see; when this is set it is what reaches the provider.
	 *
	 * Keeping the two separate is deliberate: a host UI wants "screenshot
	 * (1280x800)", the model wants the pixels, and forcing one channel to
	 * serve both is what made `computer-use` send megabytes of base64 as
	 * text.
	 */
	content?: import('../message/index.js').ToolResultContent

	/**
	 * This failure might succeed if tried again — a network blip, a lock
	 * contention, a rate limit — as opposed to one that never will, like a
	 * missing file or a rejected argument.
	 *
	 * Nothing distinguished the two before, so a transient failure cost a
	 * full model round trip to retry: the error went back as a
	 * `tool_result`, the model read it, and decided (or didn't) to call
	 * again. Only meaningful alongside {@link ToolDefinition.maxRetries};
	 * a tool that has not opted into retries is never retried no matter
	 * what it sets here.
	 */
	retryable?: boolean
	/**
	 * Facts this result pins into the turn's working memory, by key. The
	 * kernel keeps them in the working-memory slot — in front of the model
	 * every iteration, across compaction — and a later pin under the same
	 * key replaces the earlier one. For what a tool knows and the model
	 * must not lose: what its controls do, where things are, what failed.
	 */
	workingState?: readonly import('../../compaction/types.js').WorkingStatePin[]
	/**
	 * Names of deferred tool schemas this successful result loads, like
	 * `search_tools`. This is a discovery receipt, not proof that an external
	 * connection or capability is ready. Use `readyWhen(toolset, check)` for
	 * a host-owned prerequisite; search cannot satisfy that check.
	 *
	 * Only a name currently `'deferred'` in the manager is loaded, and
	 * only when it is also inside `ToolContext.allowedTools` when that turn
	 * is narrowed to an allow-list. Every other name — unknown, already
	 * active, suspended, or outside the allow-list — is silently ignored:
	 * this can never throw, resurrect a tool a host marked unready, or
	 * widen what a narrowed turn may call.
	 */
	reveals?: readonly string[]
	/**
	 * This result needs a person before the turn can go on — a sign-in page,
	 * a CAPTCHA, a second factor, anything the model must not try to answer
	 * itself.
	 *
	 * The result is committed like any other: it reaches the transcript and
	 * the session log with the rest of its batch. Then, instead of calling
	 * the model again, the kernel writes a checkpoint and ends the segment
	 * with `turn_paused` carrying this value. Resuming the turn continues
	 * from that checkpoint, and the next step is a model call that sees the
	 * results. Inside a delegated child there is no person to hand to, so
	 * the child's turn fails with {@link ToolHandoff.reason} instead.
	 */
	handoff?: ToolHandoff
	/**
	 * This call only started work that goes on after it returned (a sub-agent
	 * launched in the background, or one whose wait was released): the call itself
	 * changed nothing. The turn's outcome record does not count it as a call that
	 * may have changed files; what the started work does is its own record.
	 */
	launched?: true
	/**
	 * What this call did, as typed fields for the PERSON's view: the exit code
	 * and the two streams of a command, the path and size of a read, whether a
	 * write created the file. `output` stays the model's text and is not
	 * derived from these; a host that headlines a row reads these and never
	 * the prose. A host-side override of the output (a redaction) drops them.
	 */
	facts?: import('./presentation.js').ToolFacts
}

/**
 * A tool's request to stop the turn for a person. See {@link ToolResult.handoff}.
 */
export interface ToolHandoff {
	readonly kind: 'human-required'
	/** Operator-facing text: what the person has to do before the turn resumes. */
	readonly reason: string
	/** Structured facts a host can render or act on, such as an origin or a command. */
	readonly detail?: Readonly<Record<string, string>>
}

/**
 * The shell a command line will run in, as the permission rules read it.
 * `bash` reads it as bash does. `sh` reads it for a shell that may be bash or
 * a POSIX shell such as `dash`: every construct the two read differently
 * makes the line opaque, so a line that is not opaque means the same in both.
 * `cmd` identifies native Windows CMD; its commands are conservatively opaque
 * until a matching parser is available. It is never read as POSIX shell text.
 */
export type ShellDialect = 'bash' | 'sh' | 'cmd'

export interface ToolDefinition<TInput = unknown> extends ToolPresentation<TInput> {
	name: string
	description: string
	inputSchema: z.ZodType<TInput, unknown>
	/**
	 * Optional canonical JSON Schema shown to models instead of the runtime
	 * Zod schema. Use this when runtime compatibility accepts aliases or
	 * constraints that should not be advertised to a model.
	 *
	 * This is intentionally independent of TInput: the model-facing contract
	 * may be narrower than the execution decoder.
	 */
	modelInputSchema?: Record<string, unknown>
	/**
	 * Ask capable providers to constrain generated input to modelInputSchema.
	 * ToolRegistry rejects this flag unless modelInputSchema is also present.
	 */
	enforceModelInput?: boolean
	/**
	 * Concise, model-readable recovery guidance appended when inputSchema
	 * rejects a call. Use for conditional schemas whose required shapes
	 * cannot be reconstructed from JSON Schema's top-level `required` list.
	 *
	 * Also appended when a call's arguments were malformed, not valid JSON,
	 * and the tool declares no {@link malformedInputHint}: a model that could
	 * not write this tool's arguments as JSON needs the same shape.
	 */
	validationErrorHint?: string
	/**
	 * Concise, model-readable advice appended when a call to this tool was cut
	 * off before its arguments closed and the call itself has to carry less:
	 * how this tool takes long input in parts. It follows the size budget the
	 * model is given (see {@link largeStringArguments}).
	 *
	 * That is a cut-off by the stream ending, or by the output limit when the
	 * call was at least half of the response. When most of the response went
	 * to what came before the call, the model is told to send less before it
	 * instead, and this is not appended. Nor after a content filter's stop,
	 * which sending less does not get past, nor for a malformed call, since
	 * size does not fix JSON: that is {@link malformedInputHint}.
	 */
	truncatedInputHint?: string
	/**
	 * Concise, model-readable advice appended when a call to this tool is
	 * answered as malformed: its arguments were not valid JSON, so the call
	 * never reached {@link inputSchema}. For example, how to escape a file
	 * body inside a JSON string. When it is absent,
	 * {@link validationErrorHint} is appended instead, so a tool that states
	 * its required shape there need not state it twice; one that declares
	 * both and wants the shape shown includes it here.
	 *
	 * Every unreadable call is malformed except the one the response stopped
	 * on, when it stopped early: at the output limit (`finishReason:
	 * 'length'`), at a content filter, or with no finish reason at all. That
	 * call was cut off, and gets {@link truncatedInputHint} instead. A call
	 * the model followed with more text, reasoning or another call is
	 * malformed whatever the finish reason, the output limit included. See
	 * `ToolInputError`.
	 */
	malformedInputHint?: string
	/**
	 * The arguments that carry long free-form text — a file body, a
	 * replacement, a delegated assignment — each with the number of characters
	 * one call should keep it under, e.g. `{ content: 12_000 }`.
	 *
	 * Read only when a call to this tool is cut off before its arguments
	 * close and the call itself has to carry less (see
	 * {@link truncatedInputHint} for when that is): the model is told to keep
	 * these arguments under their budgets, each lowered to half of what
	 * arrived after an output limit. A tool that declares none is still told,
	 * after an output limit, to keep its arguments as a whole under half of
	 * what arrived. Declaring them names the arguments the model should
	 * shorten, and gives a budget after a stream that ended as well.
	 */
	largeStringArguments?: Readonly<Record<string, number>>

	/**
	 * The shape this tool returns, as JSON Schema, appended to the
	 * description the model sees.
	 *
	 * JSON Schema rather than Zod because it is **shown, never validated**:
	 * namzu does not check a tool's return value against it, so converting
	 * through Zod would only cost fidelity. Native tools that want one can
	 * render their Zod type with `renderToolSchema`.
	 *
	 * Optional and omitted by default — a tool whose return shape is
	 * obvious from its description gains nothing from spending prompt on
	 * it, and every tool schema rides in the cached prefix of every
	 * request.
	 */
	outputSchema?: Record<string, unknown>
	/**
	 * The argument that holds a shell command line, when one does.
	 *
	 * Declared on the tool because only the tool knows. An operator writing
	 * `bash = { "git status*" = "allow" }` means the `command` argument, and
	 * every other way of learning that is a list somewhere else that drifts:
	 * a host compiling permissions has the tool's NAME and no reason to know
	 * which of its arguments is the interesting one.
	 *
	 * What it buys is the difference between a permission about text and a
	 * permission about commands. A rule routed through this argument reads
	 * `git status && rm -rf ~` as the two commands it is, so an `allow`
	 * written for `git status*` declines it instead of approving it on the
	 * strength of the first few words. See `decomposeCommandLine`.
	 *
	 * Omit it on every tool that takes no command line. A tool that runs
	 * something but takes an argument list rather than a line — no shell, no
	 * chaining — has nothing to decompose and must not claim otherwise.
	 */
	commandArgument?: string
	/**
	 * The shell {@link commandArgument} runs in, as the dialect the permission
	 * rules must read it in.
	 *
	 * A rule reads a command line before it runs, and the reading is only
	 * right for the shell that runs it: `$'\x3b'`, `|&` and `&>` mean one
	 * thing to bash and another to `dash`. `bash` reads the line as bash
	 * does. `sh`, the default when this is absent, reads it for a shell that
	 * may be bash or a POSIX shell, and every construct the two read
	 * differently makes the line opaque, so no allow rule approves it. The
	 * shipped `bash` tool answers `bash` when it will spawn bash on the host
	 * and `sh` inside a sandbox, whose guest may not have bash. Native Windows
	 * CMD reports `cmd`, whose command-specific permission reading is opaque.
	 */
	commandDialect?: (context: { readonly sandboxed: boolean }) => ShellDialect
	/**
	 * The argument that holds a filesystem path the tool resolves against the
	 * turn's roots (the working directory and the added directories).
	 *
	 * Declared so the kernel can see, BEFORE the call runs, that it names a
	 * path outside those roots and turn it into an approval request instead
	 * of a refusal (`QueryParams.outsideRootAccess: 'review'`). A tool that
	 * does not declare it keeps refusing such a path at execution, which is
	 * the safe direction to be wrong in.
	 */
	pathArgument?: string
	/**
	 * Names of tools that are needed right after this one in ordinary use, so
	 * `search_tools` loads them in the same call when it loads this one.
	 *
	 * Declared for a pair that is only useful together (a tool that looks and
	 * a tool that acts on what it saw), so a deferred session pays one search
	 * and one extra model request, not two. A name that is not deferred, not
	 * permitted this turn or not served at all is skipped; a companion's own
	 * `loadsWith` is not followed. Keep it to a tool the next step would
	 * otherwise have to search for: a loaded schema rides every later request.
	 */
	loadsWith?: readonly string[]
	/**
	 * One line, at most 100 characters, that says what a deferred tool is for
	 * and when to use it. The catalogue of deferred tools shows it in place of
	 * the first sentence of `description`, which can be cut before the part
	 * that says when to use the tool. Longer text is cut at 100 characters.
	 */
	discoveryHint?: string
	/**
	 * A refusal that needs no person's answer: the call cannot run as it stands,
	 * and the tool can already tell.
	 *
	 * Asked once the arguments are valid and BEFORE the call is put to a
	 * reviewer, so a person is never asked to approve a change that would be
	 * refused the moment they said yes. A file tool answers here when the file
	 * moved on disk after the session read it. Returning `undefined` means no
	 * objection; the call goes on to review and `execute`, which keep their own
	 * checks, since the state may move again in between. A hook that throws is
	 * read as no objection too.
	 */
	refuseBeforeReview?(
		input: TInput,
		context: ToolContext,
	): Promise<
		{ readonly error: string; readonly facts?: import('./presentation.js').ToolFacts } | undefined
	>
	/**
	 * The argument that holds an absolute URL the tool has already
	 * canonicalised in its input schema — one spelling, no whitespace.
	 *
	 * Declared so an `argument_pattern` rule tests the URL whole. Without it
	 * the rule reads every argument as a possible command line, and a URL's
	 * query separators (`&`, `;`, `|`) cut it into "segments": an `allow` for
	 * `^https://github\.com(?:[/?#]|$)` then declined
	 * `https://github.com/search?q=a&type=code`, because `type=code` is not
	 * GitHub. A `deny` or `review` is unaffected either way; only an `allow`
	 * needed every segment to match.
	 *
	 * Declare it only for an argument the input schema itself canonicalises
	 * to a URL. A free-text argument that happens to hold one keeps the
	 * command-line reading, which is the safe direction to be wrong in.
	 */
	urlArgument?: string
	/**
	 * The boolean argument by which a call asks to run outside the turn's
	 * sandbox, when the tool offers that at all (the shipped `bash` does).
	 *
	 * A call that sets it under a sandbox is always reviewed, is never
	 * approved by a mode, a remembered grant or an `allow` rule, and runs
	 * unconfined only when a reviewer confirmed it by id. See
	 * `ToolContext.sandboxEscapeApproved`.
	 */
	sandboxEscapeArgument?: string
	execute(input: TInput, context: ToolContext): Promise<ToolResult>
	tier?: string
	permissions?: ToolPermission[]
	category?: 'filesystem' | 'shell' | 'network' | 'analysis' | 'custom'

	/**
	 * Deadline for a single execution, overriding the turn-level default.
	 *
	 * On expiry the executor stops waiting and returns a model-visible
	 * error result, so a slow dependency becomes something the agent can
	 * route around instead of a turn that never comes back. The tool's
	 * `context.abortSignal` fires at the same moment; a tool that honours
	 * it also stops doing work, and one that ignores it merely becomes
	 * detached.
	 *
	 * Omit to inherit the executor's default.
	 */
	timeoutMs?: number

	/**
	 * How many times a FAILED execution may be retried in-loop before the
	 * error is handed to the model.
	 *
	 * **Defaults to 0, and that default is load-bearing.** Retrying is only
	 * safe if the tool is idempotent, and the SDK cannot know that: silently
	 * re-running a `write_file`, a `git push` or a payment call is worse
	 * than never retrying at all. The tool author opts in, per tool.
	 *
	 * Even then, only failures the tool marked
	 * {@link ToolResult.retryable} are retried — a missing file is not
	 * going to appear on the second attempt, and burning the budget on it
	 * just delays the error the model needs to see.
	 */
	maxRetries?: number

	/**
	 * This tool's output IS the turn's answer: settle with it instead of
	 * asking the model to restate it.
	 *
	 * Every delegation path is blocking and returns the worker's final
	 * text as the dispatching call's result, after which the loop went
	 * round again — so a router agent, whose entire job is to pick a
	 * specialist, paid one extra model call per request at the parent's
	 * full context size, the most expensive call in the turn. The relay is
	 * also LOSSY: the parent paraphrases the worker's answer through its
	 * own (compacted) context, so what the caller receives is not what the
	 * worker produced.
	 *
	 * Honoured only when the terminal call is the ONLY call in the turn
	 * and it did not fail. A model that asked for other work in the same
	 * turn meant to see those results, and ending the turn would discard
	 * answers it requested; that turn takes the ordinary path and the
	 * reason is logged. A failed terminal call is not an answer either —
	 * the error goes back to the model, which is the point of returning
	 * errors to it at all.
	 *
	 * Off by default. The generic case is `structured_output`, which the
	 * runtime has always settled on; this is that rule made available to
	 * any tool.
	 */
	terminal?: boolean

	isReadOnly?(input: TInput): boolean
	isDestructive?(input: TInput): boolean
	isConcurrencySafe?(input: TInput): boolean
	/**
	 * This call sends what is on the operator's screen to the model provider:
	 * a screenshot, the titles of the open windows, a window's accessibility
	 * tree.
	 *
	 * Orthogonal to {@link isReadOnly}: a screenshot changes nothing and is
	 * still the one read a person may want to allow before it happens. A
	 * review policy given a consent record (`createReviewHandler`'s
	 * `screenConsent`) asks once per session before the first such call.
	 * Absent means the tool never does.
	 */
	capturesScreen?(input: TInput): boolean

	/**
	 * This call always needs a person's approval, whatever the host's rules
	 * say and whatever mode the turn is running in.
	 *
	 * Distinct from {@link isDestructive}, and stronger. A destructive call
	 * is still let through by a gate `allow` rule (`allow_by_name`,
	 * `allow_by_category`, …) and by `auto` mode or an unattended turn — the
	 * rule and the mode both outrank it. This flag cannot be outranked either
	 * way: it survives an `allow` rule the same way an escalation does (the
	 * decision is forced back to review before the rule's `allow` ever
	 * settles anything), and it is asked about, or refused when nobody can
	 * be asked, in every mode — `auto` and a remembered "approve all"
	 * included — the same way a sandbox escape or a path outside the turn's
	 * roots is. No grant, skill grant or `accept-edits` exemption covers it.
	 * A `deny` rule still wins: this flag can only ADD a review, never open
	 * one a rule closed.
	 *
	 * For a call that is sensitive for a reason other than being
	 * destructive — it costs money, it leaves an audit trail somewhere else,
	 * it is policy-sensitive — rather than a tool author reaching for
	 * `isDestructive` on a call that does not destroy anything, just to get
	 * the review a host might not otherwise configure. See
	 * `docs/sdk/review-policy.md`.
	 *
	 * Never populated from a connected server's own wire annotations
	 * (`mcpToolToToolDefinition` does not set it): a server cannot demand,
	 * or waive, its own review requirement. It is host/plugin-trust-boundary
	 * metadata, like {@link capturesScreen}.
	 */
	requiresApproval?(input: TInput): boolean

	/**
	 * What the auto-mode safety classifier is shown of this call.
	 *
	 * The classifier (`createAutoReviewClassifier`, review mode `classify`)
	 * reads a compact transcript, not raw tool arguments: a tool knows which
	 * part of its own input says what the call DOES. A shell tool returns the
	 * command, a file tool the path and a short summary of the change, a fetch
	 * the address. The string should be short and carry no content the model
	 * could not already be trusted with; the runtime caps its length.
	 *
	 * Absent, the classifier is shown the input as compact JSON. A tool whose
	 * input is large or opaque (a file body, a binary payload) should declare
	 * this so the classifier judges the action rather than the bulk. Never
	 * called with a tool RESULT: results are untrusted and are not shown.
	 */
	classifierInput?(input: TInput): string

	/**
	 * Free-form, tool-author-declared data for filtering and behaviour
	 * customization — never a classification the runtime itself reads.
	 *
	 * Not sent to the model: unlike {@link outputSchema}, which is shown in
	 * the description precisely so the model can act on it, this is for a
	 * host, a capability or a toolset wrapper to read back, with
	 * `matchesToolSelector` (`tools/roster.ts`) or by hand. A connected
	 * server's own annotations that have nowhere else to land — its
	 * `title`, `idempotentHint`, `openWorldHint`, and any `_meta` it
	 * attached — arrive here (`mcpToolToToolDefinition`); `isReadOnly` and
	 * `isDestructive` keep the two hints that already have a typed home.
	 */
	metadata?: Readonly<Record<string, unknown>>

	/**
	 * Opt-in ordering boundary in a direct model tool-call batch. Earlier
	 * calls settle before this call starts; later calls wait for this call
	 * to settle (including failed results). Defaults to false. Independent
	 * calls between barriers retain their existing concurrency-safe behavior.
	 * Nested dispatch is owned by its enclosing call, not separately queued;
	 * mark the enclosing tool as a barrier to isolate its nested operations.
	 * Deadlines still abandon uncooperative tools: settlement does not prove
	 * their external effects have stopped, and does not imply success.
	 */
	executionBarrier?: boolean
	/**
	 * The tool bounds its own output (a paged read, say), so the turn's default
	 * per-result cap does not apply to it and its result is never replaced to
	 * fit the per-message budget.
	 *
	 * Only the DEFAULT is lifted. A host that sets `maxToolOutputChars`
	 * explicitly still bounds this tool's result by it.
	 */
	selfLimitingOutput?: boolean
	/**
	 * A tighter model-visible cap, in characters, for THIS tool's result.
	 *
	 * The turn's cap (`maxToolOutputChars`, 40,000 by default) still applies;
	 * the smaller of the two wins, including when a host turned the turn cap
	 * off with `0`. A result over it is kept in the session's tool-results
	 * folder and shown as a head-and-tail preview that names the file, the same
	 * way any other oversized result is. Use it for a tool whose results are
	 * foreign text that should cost less of the window than a file read does.
	 */
	maxOutputChars?: number
}

/**
 * A tool's owning source's read-only trust decision, as `screenToolResult`
 * reads it off a call's `ToolContext`/result plumbing.
 *
 * Where a tool once carried this on itself (`ToolDefinition.provenance`,
 * removed — plan.md v3 §3), it now comes from the `ToolManager`'s
 * `sourceOf(name)` for the call in progress: a definition cannot claim its
 * own source, only the toolset that contributed it can. See
 * `toolsets/types.ts`'s `ToolSourceRef` and `tools/trusted-read-only.ts`.
 */
export interface ToolProvenance {
	/** The connected server this tool came from, named as configured. */
	readonly server: string
	/**
	 * The operator marked this server's read-only claims as trustworthy.
	 *
	 * Per server, never global: one switch meaning "trust annotations"
	 * hands every connected server the same reach, which is the hole it
	 * would be closing. Default false — an unmarked server's claim raises
	 * the requirement and never lowers it.
	 */
	readonly readOnlyHintTrusted: boolean
}

export type ToolPermission =
	| 'file_read'
	| 'file_write'
	| 'shell_execute'
	| 'network_access'
	| 'env_access'

export interface LLMToolSchema {
	type: 'function'
	function: {
		name: string
		description: string
		parameters: Record<string, unknown>
	}
}

/**
 * `'suspended'` means the owning toolset's host-owned readiness check is
 * false. Such tools are excluded from discovery and execution even if a
 * deferred-schema receipt exists. `RuntimeToolOverrides` still does not
 * implement session-level suspension.
 */
export type ToolAvailability = 'deferred' | 'active' | 'suspended'

export type ZodToJsonSchema = (schema: z.ZodType) => Record<string, unknown>

export interface ToolTierDefinition {
	id: string
	label: string
	priority: number
	description?: string
}

export interface ToolTierConfig {
	tiers: ToolTierDefinition[]
	guidanceTemplate?: (tiers: ToolTierDefinition[]) => string
	labelInDescription?: boolean
}

export interface ToolExecutionResult extends ToolResult {
	permissionDenied?: boolean
	permissionMessage?: string
}

/**
 * An input decoded exactly once by its owning `ToolManager`.
 *
 * `input` is the detached, deeply frozen JSON review projection:
 * authorization, approval UI, probes and audit all inspect this value. The
 * manager privately retains a separate detached copy that
 * `ToolManager.executePrepared` (`toolsets/manager.ts`) gives the tool.
 * Caller-owned aliases therefore cannot change either side after
 * preparation. A preparation is owned by the manager that made it and
 * cannot be executed by a different one, or after its tool's definition
 * changed identity (a live toolset's own update).
 */
export interface PreparedToolExecution {
	readonly toolName: string
	readonly input: unknown
}

/** Result of decoding a tool input at the execution boundary. */
export type ToolPreparationResult =
	| { readonly success: true; readonly prepared: PreparedToolExecution }
	| {
			readonly success: false
			readonly result: ToolExecutionResult
			/** Zod rejected the input; other preparation failures leave this absent. */
			readonly inputFailure?: 'schema_validation'
	  }

export * from './repair.js'

export type {
	ToolCallView,
	ToolDiffHunk,
	ToolFacts,
	ToolFailureReason,
	ToolPresentation,
	ToolResultView,
	ToolTextWindow,
	SearchMatch,
} from './presentation.js'
