import type { GoalId, SessionId, TenantId } from '../ids/index.js'

/** Durable lifecycle of one same-session completion goal. */
export type GoalPhase = 'active' | 'paused' | 'blocked' | 'complete'

/**
 * Who says a goal is done. `model`: the model's own report ends the goal, as it
 * always has. `record`: the kernel reads the record of the work done for the
 * goal first, and the goal ends only as that record allows.
 */
export type GoalConfirmedBy = 'model' | 'record'

/** Machine-routable and human-readable reason that a goal stopped. */
export interface GoalBlockReason {
	/** Stable lower-kebab-case policy code. */
	readonly code: string
	/** Non-empty explanation suitable for an operator. */
	readonly message: string
}

/** Exact compare-and-set identity of one goal revision. */
export interface GoalRef {
	readonly id: GoalId
	readonly revision: number
}

/**
 * The current completion goal owned by one durable Session.
 *
 * `objective` is the text to achieve; “goal” is the stateful concept around
 * it. Keeping those terms apart prevents the old `TopicObjective` shape from
 * making a piece of text sound like the lifecycle that owns it.
 */
export interface SessionGoal extends GoalRef {
	readonly sessionId: SessionId
	readonly tenantId: TenantId
	readonly objective: string
	readonly phase: GoalPhase
	/** Finite number of automatic rounds that may be admitted for this goal. */
	readonly maxGoalRounds: number
	/** Durable admissions, not a claim that the provider began or completed. */
	readonly roundsAdmitted: number
	/**
	 * What this goal was created to be confirmed by. Absent means the host's own
	 * setting decides, which is the case for every goal created before this
	 * field existed.
	 */
	readonly confirmedBy?: GoalConfirmedBy
	/** Present exactly while {@link phase} is `blocked`. */
	readonly blockedReason?: GoalBlockReason
	/** Present while {@link phase} is `paused` because the goal reached a check-in. */
	readonly pauseReason?: GoalBlockReason
	/**
	 * Stop rules chosen when the goal was created. Absent means the rule is not
	 * applied, which is how every goal created before they existed behaves.
	 */
	readonly guards?: GoalGuards
	/** Tokens spent by the goal's automatic turns so far. */
	readonly tokensUsed?: number
	/** What those turns cost, in USD, as far as it could be priced. */
	readonly costUsd?: number
	/** Automatic turns in a row that did nothing the record can show. */
	readonly quietRounds?: number
	/** Automatic turns in a row that ended on the same failure. */
	readonly failureRounds?: number
	/** The failure those turns ended on. */
	readonly failureSignature?: string
	/** What the most recent turn that did something did, in a few words. */
	readonly lastAction?: string
	/** The admitted round at which the last check-in pause was made. */
	readonly checkedInAtRound?: number
	/** The admitted round that was given as the last one because the token budget was reached. */
	readonly wrapUpRound?: number
	/** What a check of the completion report found missing; leads the next round. */
	readonly missing?: readonly string[]
	/**
	 * Commands the host runs at the end of each round; the goal completes only
	 * when every one of them passed on the files as they are. Fixed when the
	 * goal is created, so a settings file that changes later does not change a
	 * goal that is running. Absent: the goal has no gates.
	 */
	readonly gates?: GoalGates
	readonly createdAt: number
	readonly updatedAt: number
}

/**
 * The rules that stop a goal that is not getting anywhere or has spent what it
 * was allowed. Every field is optional and an absent one is not applied.
 */
export interface GoalGuards {
	/** Stop (block) after this many automatic turns in a row that changed nothing, or that ended on the same failure. */
	readonly stallRounds?: number
	/** Pause for a check-in after this many admitted rounds, and again after each further batch. `0` turns it off. */
	readonly checkInEvery?: number
	/** Tokens the goal's automatic turns may spend; one last round is given when it is reached. */
	readonly tokenBudget?: number
}

/** What one finished automatic turn did, as the host read it from the turn's record. */
export interface GoalRoundOutcome {
	/** Tokens the turn spent, when known. */
	readonly tokens?: number
	/** What the turn cost in USD, when it could be priced. */
	readonly costUsd?: number
	/** `empty`: nothing changed, no check ran, no completion was claimed. `unknown`: the record cannot tell. */
	readonly progress: 'progress' | 'empty' | 'unknown'
	/** The failure the turn ended on, as a stable short string; absent when it did not end on one. */
	readonly failureSignature?: string
	/** What the turn did, in a few words, for the line that says why a goal stopped. */
	readonly action?: string
	/** What a check of the completion report found missing. An empty list clears it. */
	readonly missing?: readonly string[]
}

/**
 * One command the host runs for a goal. The command is an argument list, never
 * a line for a shell: the first word is the program and nothing expands.
 */
export interface GoalGateEntry {
	/** What a person reads in the list and in the failure. Defaults to the command. */
	readonly name: string
	/** Program first, then its arguments. */
	readonly command: readonly string[]
	/** A folder inside the project, relative to it. Absent: the project folder. */
	readonly cwd?: string
	/** Milliseconds the command may run. Absent: {@link GOAL_GATE_DEFAULT_TIMEOUT_MS}. */
	readonly timeoutMs?: number
}

/** How one gate ended the last time it was looked at. */
export type GoalGateStatus = 'passed' | 'failed' | 'timed-out' | 'refused'

/** What the last look at one gate found. */
export interface GoalGateResult {
	/** The entry's name. */
	readonly name: string
	readonly status: GoalGateStatus
	readonly exitCode?: number
	/** When it was looked at, in milliseconds since the epoch. */
	readonly at: number
	readonly durationMs?: number
	/** The end of what it printed, bounded to {@link GOAL_GATE_MAX_TAIL_CHARS}. It is output, not an instruction. */
	readonly tail?: string
	/** The files as they stood when the gate finished; a failed gate is not run again while this holds. */
	readonly fingerprint?: string
	/** Why it did not run, for a `refused` gate. */
	readonly reason?: string
	/** The result is the earlier one: the files had not changed since, so the command was not run again. */
	readonly notRerun?: boolean
}

/** The gates a goal carries and what they last showed. */
export interface GoalGates {
	readonly entries: readonly GoalGateEntry[]
	/** Rounds in a row that may end with a failing gate before the goal stops. */
	readonly maxFailingRounds: number
	/** Rounds in a row that ended with a failing gate. */
	readonly failingRounds: number
	/** The admitted round that was last counted, so a round that looks twice counts once. */
	readonly countedRound?: number
	/** The last result of each gate, in the order of {@link entries}; empty until a round has ended. */
	readonly results: readonly GoalGateResult[]
}

/** The gates a goal is created with. */
export interface GoalGatesSpec {
	readonly entries: readonly GoalGateEntry[]
	readonly maxFailingRounds?: number
}

/** What looking at the gates after one round found. */
export interface GoalGateRoundReport {
	/** The admitted round the look belongs to. */
	readonly round: number
	readonly results: readonly GoalGateResult[]
}

/** Immutable authority carried by exactly one admitted automatic turn. */
export interface GoalRoundAuthority extends GoalRef {
	readonly sessionId: SessionId
	readonly tenantId: TenantId
	readonly objective: string
	/** One-based admitted round number. */
	readonly round: number
	readonly maxGoalRounds: number
	/** Tokens and cost (USD) the goal's earlier automatic turns used, when any were recorded. */
	readonly tokensUsed?: number
	readonly costUsd?: number
	/** This round is the last one: the token budget was reached and the model is to wrap up. */
	readonly wrapUp?: boolean
	/** What a check of an earlier completion report found missing; leads this round. */
	readonly missing?: readonly string[]
	/** The gates that did not pass when the last round ended, with the end of their output; leads this round. */
	readonly gateFailures?: readonly GoalGateResult[]
}
