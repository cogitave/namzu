/**
 * The host side of the `schedule` and `session_loop` tools.
 *
 * The SDK holds the tool's contract with the model — its schema, its refusals
 * and its confirmation rule — and nothing about where jobs are stored or how
 * a confirmation is drawn. The host supplies both, and it computes every
 * field a person is asked to confirm: the model's own words are never what
 * the confirmation shows as fact.
 */

/** A rule effect, in the vocabulary of the CLI's `[permissions]` table. */
export type ScheduleRuleEffect = 'allow' | 'ask' | 'deny'

/**
 * What the model proposes. Validated by the tool's schema, then by the host.
 *
 * `runKind` absent means `'agent'`, unchanged from before this field
 * existed — every existing host keeps compiling and behaving the same.
 * `prompt` is optional ONLY because a pure `'script'` draft has none; a
 * `ScheduleToolHost` that read it as a bare `string` before this field
 * existed now needs a null check under `strictNullChecks` (see the SDK's
 * changeset for this release: this is a breaking change to the type, not a
 * free widening).
 */
export interface ScheduleJobDraft {
	readonly name: string
	/** Required unless `runKind` is `'script'`, whose prompt is unused. */
	readonly prompt?: string
	/** Absent: `'agent'`. */
	readonly runKind?: 'agent' | 'script' | 'script+agent'
	/** Required when `runKind` is `'script'` or `'script+agent'` (the wake-gate). */
	readonly script?: {
		readonly body: string
		readonly shell: 'bash' | 'sh' | 'powershell'
		readonly timeoutMs?: number
		/** Pure scripts only: one JSON v1 report line on stdout per run. */
		readonly report?: 'json-v1'
	}
	/** Schedule words: `every 30m`, `0 9 * * 1-5`, `at 09:00`, `in 2h`. */
	readonly when: string
	/** Project folder the job runs in. Absent: the session's folder, unless `workspace` is `'none'`. */
	readonly folder?: string
	/** A private scheduler workspace for a pure script; omit `folder` when set. */
	readonly workspace?: 'none'
	/** IANA zone for a cron expression or a local time. Absent: the host's. */
	readonly tz?: string
	/**
	 * A time box, as words (`in 7d`, `at 2026-12-31 17:00`): the job never runs
	 * at or after it and ends as expired. Must be after the first run. The host
	 * turns it into one absolute instant at creation and shows it.
	 */
	readonly expires?: string
	/**
	 * The name or ref of a live session in the job's folder that should receive each run's result
	 * instead of this conversation. The host resolves it when the job is made and shows it; a session
	 * that is gone or in another folder is refused.
	 */
	readonly deliverTo?: string
	/** Enable routine completion notices. Absent: the host's usual setting. */
	readonly notifyOnFinish?: boolean
	readonly permissions: {
		readonly preset?: 'read-only' | 'edit-in-folder'
		/**
		 * What happens to a call no rule covers. The model may choose `park`
		 * (wait for the operator) or `deny`; running uncovered calls without
		 * asking is an operator decision the tool cannot propose.
		 */
		readonly unmatched: 'park' | 'deny'
		readonly execution?: 'host' | 'sandbox'
		readonly rules?: Readonly<
			Record<string, ScheduleRuleEffect | Readonly<Record<string, ScheduleRuleEffect>>>
		>
		/**
		 * Browser access for the run. Absent: the `browser` and `browser_act`
		 * tools are denied. Present: only the listed sites are reachable, at
		 * the listed level, and every other site is denied — there is no
		 * catch-all key. The tool refuses this block unless the host sets
		 * {@link ScheduleToolHost.browserGrants}.
		 */
		readonly browser?: ScheduleBrowserGrant
	}
	readonly budget?: {
		readonly maxIterations?: number
		/** Total model tokens per agent phase; zero means no token limit. Omit to inherit the host default. */
		readonly tokenBudget?: number
		readonly timeoutMs?: number
	}
}

/**
 * How far a scheduled run may go on one site. `read`: open and read pages,
 * never change them. `ask`: open and change pages, each change parked for the
 * operator. `act`: open and change pages without asking.
 */
export type ScheduleBrowserSiteLevel = 'read' | 'ask' | 'act'

/** A scheduled job's browser grant. */
export interface ScheduleBrowserGrant {
	/** The browser profile the run uses; the operator's, signed in beforehand. */
	readonly profile: string
	/**
	 * Canonical site key (`https://github.com`, `https://*.example.com`,
	 * `http://localhost:*`) to level. The tool canonicalises the keys the
	 * model wrote (see `canonicalizeBrowserSitePattern`) before the host sees
	 * them. Unlisted sites are denied.
	 */
	readonly sites: Readonly<Record<string, ScheduleBrowserSiteLevel>>
	/** Show the browser window during the run. Default: no window. */
	readonly headed?: boolean
}

/** What the person confirming is shown. Every field is the host's own computation. */
export interface ScheduleJobPreview {
	readonly name: string
	/** The canonical working directory, including the private planned path for `workspace: 'none'`. */
	readonly folder: string
	/** The private scheduler workspace is used instead of a project folder. */
	readonly workspace?: 'none'
	/** Host-bound source conversation that receives results; absent for older hosts. */
	readonly delivery?:
		| {
				readonly kind: 'source-conversation'
				readonly sessionId: string
				readonly projectSlug: string
				readonly projectId: string
				readonly tenantId: string
		  }
		| {
				/** One live session in the job's folder that receives each run's result as a queued message. */
				readonly kind: 'session'
				readonly ref: string
				readonly title: string
		  }
	/** True when `folder` is outside the session's working directory and added directories. */
	readonly outsideSessionRoots: boolean
	/** Empty for a pure `'script'` job, whose prompt is unused. */
	readonly prompt: string
	/** Absent: `'agent'`. */
	readonly runKind?: 'agent' | 'script' | 'script+agent'
	/** Present for `runKind: 'script'`/`'script+agent'`: the exact confirmed text. */
	readonly script?: {
		readonly body: string
		readonly shell: 'bash' | 'sh' | 'powershell'
		readonly timeoutMs: number
		readonly report?: 'json-v1'
	}
	/**
	 * Present when the job has a gate: the exact command the operator wrote,
	 * run before every run, which decides whether the model is called. Shown so
	 * a change to the job is confirmed knowing it. The tool never sets one.
	 */
	readonly gate?: {
		readonly command: string
		readonly shell: 'bash' | 'sh'
		readonly timeoutMs: number
	}
	/** The schedule in words, with its zone. */
	readonly schedule: string
	/** When the job ends, ISO-8601 UTC; absent for a job with no time box. */
	readonly expiresAt?: string
	/** Whether a completed run sends a Namzu desktop notice; absent for older hosts. */
	readonly notifyOnFinish?: boolean
	/** The next fire times, ISO-8601 UTC. */
	readonly nextFireTimes: readonly string[]
	/** The permission set expanded to one line per rule, config denies included. */
	readonly rules: readonly string[]
	readonly unmatched: 'park' | 'deny' | 'allow'
	readonly execution: 'host' | 'sandbox'
	/** The run can reach the network, including through a fixed host script. */
	readonly networkAccess: boolean
	/** Web/browser permissions grant network access, separate from a script's own capability. */
	readonly networkGrantAccess?: boolean
	/** Effective run limits. A pure script has zero model iterations/tokens and its script timeout. */
	readonly budget: {
		readonly maxIterations: number
		/** Zero means no token limit for an agent phase, or no model use for a pure script. */
		readonly tokenBudget: number
		readonly timeoutMs: number
	}
	/** Runs per day at most, times a finite token budget. Absent for a one-shot, an unlimited agent phase, or a pure script. */
	readonly dailyTokenCeiling?: number
	/** Provider and model the agent phase is pinned to. Absent for a pure script job. */
	readonly model?: string
	/** Where the run's credential comes from, in words. */
	readonly credentialSource?: string
	/** Anything the host wants said in the warning colour. */
	readonly warnings: readonly string[]
}

/** A job as the `list` action reports it. */
export interface ScheduleJobSummary {
	readonly name: string
	/** Canonical project path, or a host-provided label for a private workspace. */
	readonly folder: string
	readonly state: string
	readonly schedule: string
	readonly nextFireAt?: string
	/** The job's time box, ISO-8601 UTC; absent when it has none. */
	readonly expiresAt?: string
	readonly lastStatus?: string
	/** When the latest run ended, ISO-8601 UTC. Absent before the first run. */
	readonly lastRunAt?: string
	/** How many runs the job has had, skipped ones included. Absent when the host does not count. */
	readonly runCount?: number
	/**
	 * One line of what the latest run said. The host caps it; the tool
	 * strips and caps it again, and shows it quoted as the run's own words,
	 * never as an instruction.
	 */
	readonly lastOutputPreview?: string
	/** Present only for jobs in the session's own folder. */
	readonly prompt?: string
	/**
	 * True for a job whose folder is the session's own. A host that lists
	 * other folders' jobs sets it so the model can tell them apart; the tool
	 * marks such a job `(this folder)`.
	 */
	readonly inSessionFolder?: boolean
}

/**
 * What the model proposes to change in an existing job. Every field left
 * out keeps the job's current value. `permissions`, when given, is the whole
 * new set, with the same limits as a new job's; the host keeps the job's
 * `execution` when it is not given, and its additional directories.
 */
export interface ScheduleJobChanges {
	readonly prompt?: string
	readonly when?: string
	readonly folder?: string
	/** Switch a pure script to a private scheduler workspace; omit `folder` when set. */
	readonly workspace?: 'none'
	readonly tz?: string
	/**
	 * A new time box in words, or `'never'` to remove the one the job has.
	 * Absent: keeps the job's current one.
	 */
	readonly expires?: string
	/** Whether routine Namzu desktop completion notices are enabled. */
	readonly notifyOnFinish?: boolean
	readonly permissions?: ScheduleJobDraft['permissions']
	readonly budget?: ScheduleJobDraft['budget']
	/**
	 * Changes what kind of run this is. Absent: keeps the job's current kind.
	 * Moving to `'script'`/`'script+agent'` needs `script`; moving to
	 * `'agent'` drops whatever script the job had, whether or not one is
	 * given here — an agent job cannot carry one.
	 */
	readonly runKind?: 'agent' | 'script' | 'script+agent'
	/**
	 * Replaces the whole script (or, for `'script+agent'`, wake-gate) body,
	 * shell and timeout — never a partial edit of just one of them. Absent:
	 * keeps the job's current script. Re-verified fresh against the
	 * scheduled-run floor and every `deny` rule, the same as a new job's.
	 */
	readonly script?: ScheduleJobDraft['script']
}

/** A proposed change to a job, as the host computed it. */
export interface ScheduleJobUpdateProposal {
	/** The job as it would be once changed. Every field is the host's own computation. */
	readonly preview: ScheduleJobPreview
	/**
	 * What differs from the job as it stands (and from edits saved since it
	 * was last confirmed), one line each: `- ` what goes, `+ ` what comes.
	 */
	readonly changes: readonly string[]
	/** The change touches what a run may do: its rules, `unmatched`, where it runs, its browser grant. */
	readonly permissionsChange: boolean
}

/** What the person confirming a change is shown. */
export interface ScheduleUpdateRequest extends ScheduleJobUpdateProposal {
	/** The prompt tripwire's findings over `preview.prompt`. */
	readonly promptFindings: readonly string[]
	/** Always `model` from this tool. */
	readonly proposedBy: 'model'
}

/** What the person answered to a proposed job. */
export type ScheduleConfirmAnswer = 'create' | 'create-paused' | 'cancel'

export interface ScheduleConfirmRequest {
	readonly preview: ScheduleJobPreview
	/** The prompt tripwire's findings over `preview.prompt`. */
	readonly promptFindings: readonly string[]
	/** Always `model` from this tool: the banner says it was not the operator. */
	readonly proposedBy: 'model'
}

export interface ScheduleToolHost {
	/**
	 * The host can store and enforce {@link ScheduleJobDraft.permissions}
	 * `.browser`. Absent or false: the tool refuses a draft carrying one,
	 * rather than let the host drop it and confirm a job the model believes
	 * can use the browser.
	 */
	readonly browserGrants?: boolean
	/** Validate the draft and compute what the person will be shown. Throws with a message on a refusal. */
	preview(draft: ScheduleJobDraft): Promise<ScheduleJobPreview>
	/**
	 * Ask the person. Anything but `create` or `create-paused` — `cancel`, a
	 * thrown error, a closed screen — means no job.
	 *
	 * `signal` fires when the tool's own confirmation deadline elapses or the
	 * turn is aborted; a host that draws a screen closes it then rather than
	 * leaving it live after the tool has given up on the answer.
	 */
	confirm(request: ScheduleConfirmRequest, signal?: AbortSignal): Promise<ScheduleConfirmAnswer>
	/**
	 * Create the job the person confirmed. `note`, when given, is appended to
	 * what the model is told, for what the person must still do before the
	 * job runs (install a scheduler, say): the model reports the job as set
	 * up otherwise.
	 */
	create(
		draft: ScheduleJobDraft,
		preview: ScheduleJobPreview,
		options: { readonly paused: boolean },
	): Promise<{ readonly name: string; readonly note?: string }>
	/**
	 * Jobs, the session folder's in full, other folders' without their
	 * prompts. `allFolders: false` lets a host list only the session
	 * folder's; a host may list every job regardless, marking the session
	 * folder's with {@link ScheduleJobSummary.inSessionFolder}. The tool says
	 * "No scheduled jobs." when this returns none, so a host that filters
	 * says so only for its folder. Throw on an unreadable job store: the tool
	 * reports the error rather than claiming there are no jobs.
	 */
	list(options: { readonly allFolders: boolean }): Promise<readonly ScheduleJobSummary[]>
	/** A job by name or id prefix, or undefined. */
	find(job: string): Promise<ScheduleJobSummary | undefined>
	/** Ask the person to confirm resuming or deleting a job. See `confirm` on `signal`. */
	confirmAction(
		job: ScheduleJobSummary,
		action: 'resume' | 'delete',
		signal?: AbortSignal,
	): Promise<boolean>
	pause(job: string): Promise<void>
	resume(job: string): Promise<void>
	delete(job: string): Promise<void>
	/**
	 * Validate a change to `job` (a name or id prefix) and compute what the
	 * person will be shown. Throws with a message on a refusal. The tool
	 * offers `update` only when a host has all three of `previewUpdate`,
	 * `confirmUpdate` and `update`.
	 */
	previewUpdate?(job: string, changes: ScheduleJobChanges): Promise<ScheduleJobUpdateProposal>
	/**
	 * Ask the person whether to save the change. Anything but `true` — a
	 * thrown error, a closed screen — changes nothing. See `confirm` on
	 * `signal`.
	 */
	confirmUpdate?(request: ScheduleUpdateRequest, signal?: AbortSignal): Promise<boolean>
	/**
	 * Save the change the person confirmed, to the same job: its id and its
	 * history are kept, and the confirmation is the person's. `note` as for
	 * `create`.
	 */
	update?(preview: ScheduleJobPreview): Promise<{ readonly name: string; readonly note?: string }>
	/**
	 * Leave a note for the job's next run: information from the person, kept
	 * beside the job and read as quoted data by the run that starts next. A
	 * note cannot change the prompt, the permissions, the script or the
	 * limits, so it needs no confirmation. Throws with a message when the
	 * text is refused or the job already holds its most notes. The tool
	 * offers the `note` action only when a host has all three of `addNote`,
	 * `listNotes` and `removeNote`.
	 */
	addNote?(
		job: string,
		text: string,
		options: { readonly sticky: boolean },
	): Promise<ScheduleNoteSummary>
	/** The notes waiting for a job's next run, oldest first. */
	listNotes?(job: string): Promise<readonly ScheduleNoteSummary[]>
	/** Take one note back by id (or a unique prefix). Returns it, or undefined when none matches. */
	removeNote?(job: string, noteId: string): Promise<ScheduleNoteSummary | undefined>
}

/** A note waiting for a job's next run. */
export interface ScheduleNoteSummary {
	readonly id: string
	/** The job's name. */
	readonly job: string
	readonly text: string
	readonly at: string
	/** Kept after a run reads it, until the person removes it. */
	readonly sticky: boolean
}

/**
 * Where a self-paced loop stands: no fixed interval, the model picks each
 * next wake-up after every tick.
 */
export interface SessionLoopPace {
	/** When the next tick is due; absent until the first tick has been answered. */
	readonly dueAt?: string
	/** The model's one-sentence reason for the delay it chose. */
	readonly reason?: string
	/** Consecutive ticks the model reported as quiet (nothing changed). */
	readonly quietTicks: number
	/** A tick was sent and the model has not yet said when to wake next. */
	readonly awaitingWakeUp?: boolean
}

/** A prompt the session re-sends to itself on an interval, or at a pace the model picks. */
export interface SessionLoop {
	readonly id: string
	/** The interval in words. */
	readonly schedule: string
	readonly prompt: string
	readonly createdAt: string
	readonly expiresAt?: string
	readonly lastFiredAt?: string
	readonly createdBy: 'operator' | 'model'
	/** Present on a self-paced loop. */
	readonly paced?: SessionLoopPace
}

export interface SessionLoopHost {
	/**
	 * Throws with a message when the interval is not usable or the loop limit is reached.
	 * Without an `interval` the loop is self-paced: the model chooses each next wake-up
	 * with `wake_up`.
	 */
	create(request: {
		readonly interval?: string
		readonly prompt: string
		readonly createdBy: 'model'
	}): Promise<SessionLoop>
	list(): readonly SessionLoop[]
	/** Stop one loop by id, or every loop with `all`. Returns how many stopped. */
	delete(id: string): Promise<number>
}

/** A prompt the model set to fire into this conversation once, or on a schedule, while the session is open. */
export interface SessionTimer {
	readonly id: string
	/** When it fires, in words. */
	readonly schedule: string
	readonly prompt: string
	readonly recurring: boolean
	readonly createdAt: string
	/** Recurring timers end seven days after they were made. */
	readonly expiresAt?: string
	readonly nextFireAt?: string
	readonly lastFiredAt?: string
}

export interface SessionTimerHost {
	/** Throws with a message when `when` is not usable or the timer limit is reached. */
	create(request: {
		readonly when: string
		readonly prompt: string
		readonly recurring: boolean
	}): Promise<SessionTimer>
	list(): readonly SessionTimer[]
	/** Cancel one timer by id. Returns false when no timer has that id. */
	cancel(id: string): Promise<boolean>
}

/** What a self-paced loop's host does with a wake-up the model asked for. */
export interface SelfPacedHost {
	/**
	 * Schedule the next tick of the loop that is waiting for one. Throws with a
	 * message when no self-paced loop is waiting or the loop has reached its
	 * maximum duration.
	 */
	wakeUp(request: {
		readonly delaySeconds: number
		readonly reason: string
		/** Nothing changed this tick. */
		readonly quiet: boolean
	}): {
		/** ISO time of the next tick. */
		readonly dueAt: string
		readonly delaySeconds: number
		readonly clamped: boolean
	}
	/** End the self-paced loop that is waiting for a wake-up. Returns how many ended. */
	stop(): number
}

/** What a scheduled run may ask to change about its own job. Every field left out stays as it is. */
export interface ScheduleSelfChanges {
	readonly prompt?: string
	/** Schedule words: `every 30m`, `0 9 * * 1-5`, `at 09:00`. */
	readonly when?: string
	readonly budget?: {
		readonly maxIterations?: number
		readonly tokenBudget?: number
		readonly timeoutMs?: number
	}
}

/**
 * The host side of `schedule_self`, bound to one scheduled run and its own
 * job. There is no job argument anywhere: the run cannot name another job.
 * None of these writes the job's confirmed fields.
 */
export interface ScheduleSelfHost {
	/** Leave a note for the job's next run. Throws with a message when it is refused. */
	note(text: string): Promise<{ readonly id: string }>
	/** Pause the job, recorded as done by the run. */
	pause(reason: string): Promise<{ readonly alreadyPaused: boolean }>
	/**
	 * File a proposed edit beside the job, with the run's id and the reason.
	 * It changes nothing until a person accepts it. Throws with a message when
	 * the proposal is refused.
	 */
	propose(request: {
		readonly changes: ScheduleSelfChanges
		readonly reason: string
	}): Promise<{ readonly id: string }>
}
