import {
	DiskSessionCheckpointStore,
	DiskSessionLog,
	DiskSessionTokenBudgetStore,
	SessionTokenBudget,
	abandonTurn,
	asCheckpointId,
	asSessionId,
	asTurnId,
	currentPlace,
	parseTurnHolder,
	turnHolder,
} from '@namzu/sdk'
import { sessionLogCheckpointView } from '../integrations/sessions/checkpoint-view.js'
import { type CliSessionScope, readConversationFacts } from '../integrations/sessions/store.js'

export interface TurnHandoff {
	turnId: string
	checkpointId: string
	/** What the tool said the person has to do. */
	reason: string
	/** The tool that asked (`browser`), and why, where it said. */
	tool?: string
	cause?: string
	origin?: string
	profile?: string
	/** What opens a window to do it when the browser has none. */
	loginCommand?: string
	/** `pane`: a tab of the app's Browser pane, where the person signs in and chooses Continue. */
	window?: 'visible' | 'none' | 'pane'
}

const HANDOFF_FIELD_MAX = 400
const handoffField = (value: unknown, max = HANDOFF_FIELD_MAX): string | undefined => {
	if (typeof value !== 'string') return undefined
	const flat = value.replace(/\s+/g, ' ').trim()
	return flat ? flat.slice(0, max) : undefined
}

export interface ProviderRetryStatus {
	/**
	 * The paused turn a Retry would repeat. `original` is the provider and model that failed; Retry
	 * runs on whichever model the conversation has selected now, which may be another one.
	 */
	retry?: {
		turnId: string
		checkpointId: string
		original?: { provider: string; model: string }
	}
	notice?: string
	/**
	 * The turn paused because a tool needs a person (a sign-in, a check on a page, a second factor)
	 * and waits for nothing else. Continuing runs it from its checkpoint, as the terminal's Enter
	 * does; stopping closes it. `window` says whether the browser the agent drives has a window the
	 * person can use ('none' when it runs without one, so the login command is the way in).
	 */
	handoff?: TurnHandoff
	/**
	 * The turn stopped on a provider failure and waits for no human decision, so sending a new message
	 * may close it first (the same durable close as "Continue without this reply"). Also set on a
	 * tool handoff, where a message moves on without it. Absent when the turn is waiting for an
	 * approval: that is the person's to answer, not to skip.
	 */
	closable?: true
	/** How many earlier requests have a cost nobody reported; a retry is a new request. */
	unknownUsage?: number
}

/**
 * Why a turn is closed when the host that ran it is gone. It reads in the journal; the person is
 * told by the transcript ("Stopped because Namzu was closed"), not by this sentence.
 */
export const HOST_GONE_REASON = 'The host that was running this reply went away before it finished.'

/**
 * Whether the host named by a writer lease's holder is provably not running. A turn's lease is
 * held as `namzu:<pid>:<turnId>@<place>`; a process id means something only in the place that
 * issued it, so the holder is gone only when all of these hold: it parses, it is the active
 * turn's, it carries a place, that place is this process's own, the pid is not this process, and
 * no process has that pid. A holder with no place (written by an older version) and a holder from
 * another place (a container or a second system sharing the folder) are never proof, and read as
 * alive until the lease lapses. A pid that exists, or one this process may not signal, reads as
 * alive. Exported for tests, which inject the probe and the place.
 */
export function holderIsGone(
	holder: string,
	turnId: string,
	probe: (pid: number) => boolean = pidIsAlive,
	place: string = currentPlace(),
): boolean {
	const parsed = parseTurnHolder(holder)
	if (!parsed || parsed.turnId !== turnId) return false
	if (parsed.place === undefined || parsed.place !== place) return false
	if (parsed.pid <= 0 || parsed.pid === process.pid) return false
	return !probe(parsed.pid)
}

function pidIsAlive(pid: number): boolean {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		// Only "no such process" is proof. EPERM means it exists and is not ours.
		return (error as NodeJS.ErrnoException).code !== 'ESRCH'
	}
}

/**
 * Settle the active turn of a host that no longer exists: one that is not paused and never was (a
 * host that went away after writing the turn's start and the person's message, and before anything
 * that settles it). Closing it is one durable append, `turn_failed`, and the person's message
 * stays. A turn another host still runs is left alone, as is a paused one, which waits for a
 * person. Returns whether a turn was closed.
 *
 * Two proofs that nobody runs the turn. The writer lease is gone (given back, or expired): a live
 * host renews it while it runs and gives it back only when the turn ends or the process is told to
 * stop. Or the lease is still held but by a process, in this same place, that no longer exists (the
 * host was killed, so it gave nothing back and its lease would otherwise read as live for its whole
 * term). Nothing waits for a lease to run out and nothing is guessed from a clock.
 */
export async function settleTurnOfGoneHost(
	state: CliSessionScope,
	sessionId: string,
	close?: (turnId: string, reason: string) => Promise<void>,
	isGone: (holder: string, turnId: string) => boolean = holderIsGone,
): Promise<boolean> {
	const id = asSessionId(sessionId)
	const facts = await readConversationFacts(state, id)
	const active = facts?.activeTurn
	if (facts && !active) {
		await freeLeaseOfGoneHost(state, id, isGone)
		return false
	}
	if (!active || active.paused) return false
	// A turn that was paused or resumed once has a checkpoint and a person's choice behind it; it is
	// closed by that choice, never from here.
	if (facts.latestPause(active.turnId) || facts.wasResumed(active.turnId)) return false
	const log = DiskSessionLog.at(state.paths, { sessionId: id })
	const held = await log.lease()
	// A lease that still reads as live, held by a process that is gone, is judged as of its expiry.
	const killed =
		held !== null && held.holder !== '' && isGone(held.holder, active.turnId) ? held : null
	const current = await log.activeTurn(killed ? { now: killed.expiresAt } : {})
	if (!current || current.turnId !== active.turnId || current.state !== 'interrupted') return false
	try {
		if (killed) {
			const lease = await log.claim({
				holder: turnHolder(id),
				ttlMs: 30_000,
				now: killed.expiresAt,
			})
			if (!lease) return false
			try {
				await log.abandonTurn(lease, asTurnId(active.turnId), HOST_GONE_REASON)
			} finally {
				await log.release(lease).catch(() => undefined)
			}
		} else if (close) await close(active.turnId, HOST_GONE_REASON)
		else await abandonTurn(id, asTurnId(active.turnId), HOST_GONE_REASON, { log })
	} catch {
		// A host took the conversation between the read and the append: it is running the turn, or
		// has settled it. The status below says which.
		return false
	}
	return true
}

/**
 * A host killed in the instant after it wrote its turn's last record and before it gave the writer
 * lease back leaves a conversation with no active turn and a lease that still reads as live for
 * its whole term, so the next message is refused as "leased by another writer" for minutes. The
 * same proof as above (a turn-shaped holder, this place, no process behind the id) says nobody
 * holds it: it is taken as of its own expiry and given straight back. A lease held by a live
 * process, by another place, or under another kind of name is left to run out.
 */
async function freeLeaseOfGoneHost(
	state: CliSessionScope,
	id: ReturnType<typeof asSessionId>,
	isGone: (holder: string, turnId: string) => boolean,
): Promise<void> {
	const log = DiskSessionLog.at(state.paths, { sessionId: id })
	const held = await log.lease()
	if (!held || held.holder === '' || held.expiresAt <= Date.now()) return
	const parsed = parseTurnHolder(held.holder)
	if (!parsed || !isGone(held.holder, parsed.turnId)) return
	try {
		const lease = await log.claim({
			holder: turnHolder(id),
			ttlMs: 30_000,
			now: held.expiresAt,
		})
		if (lease) await log.release(lease).catch(() => undefined)
	} catch {
		// Another host took the conversation between the read and the claim: it is theirs now.
	}
}

/** Strict durable eligibility; no provider call, writer claim or budget mutation. */
export async function readProviderRetryStatus(
	state: CliSessionScope,
	sessionId: string,
): Promise<ProviderRetryStatus> {
	const id = asSessionId(sessionId)
	const facts = await readConversationFacts(state, id)
	if (!facts) return {}
	if (
		facts.started.tenantId !== state.tenantId ||
		facts.started.projectId !== state.projectId ||
		facts.started.sessionId !== id ||
		facts.archived
	)
		throw new Error('This conversation does not belong to this active project.')
	const active = facts.activeTurn
	if (!active) return {}
	if (!active.paused) return { notice: 'Wait for this conversation’s active turn to settle.' }
	const pause = facts.latestPause(active.turnId)
	if (!pause) throw new Error('This paused turn has no durable pause record.')
	// Human decisions are not provider retries, even if another failure was recorded later.
	const pending = facts.pendingDecisions(active.turnId)
	const closable: Pick<ProviderRetryStatus, 'closable'> =
		!pause.handoff && pause.providerError && pending.size === 0 ? { closable: true } : {}
	const blocked = (notice: string): ProviderRetryStatus => ({ notice, ...closable })
	if (pause.handoff && pending.size === 0) {
		// Nothing needs approving: the person does a thing outside the window, then goes on or stops.
		// A new message also closes it, as it does a provider failure, so nothing here is a dead end.
		const checkpoint = await new DiskSessionCheckpointStore({
			paths: state.paths,
			log: sessionLogCheckpointView(DiskSessionLog.at(state.paths, { sessionId: id })),
		}).restore(
			{
				tenantId: state.tenantId,
				projectId: state.projectId,
				sessionId: id,
				turnId: asTurnId(active.turnId),
			},
			asCheckpointId(pause.checkpointId),
		)
		if (!checkpoint)
			return {
				notice: 'The paused turn’s checkpoint is unavailable. Its conversation is retained.',
				closable: true,
			}
		const detail = pause.handoff.detail ?? {}
		const tool = handoffField(detail.tool, 64)
		const cause = handoffField(detail.cause, 64)
		const origin = handoffField(detail.origin, 200)
		const profile = handoffField(detail.profile, 64)
		const loginCommand = handoffField(detail.loginCommand)
		return {
			handoff: {
				turnId: active.turnId,
				checkpointId: pause.checkpointId,
				reason: handoffField(pause.handoff.reason) ?? 'This needs you.',
				...(tool ? { tool } : {}),
				...(cause ? { cause } : {}),
				...(origin ? { origin } : {}),
				...(profile ? { profile } : {}),
				...(loginCommand ? { loginCommand } : {}),
			},
			closable: true,
		}
	}
	if (
		pause.handoff ||
		pause.failure?.retryable !== true ||
		!pause.providerError ||
		!['network', 'server', 'throttle'].includes(pause.providerError.kind)
	)
		return blocked(
			'This turn is paused. Resolve its recorded decision or failure before sending another message.',
		)
	const scope = {
		tenantId: state.tenantId,
		projectId: state.projectId,
		sessionId: id,
		turnId: asTurnId(active.turnId),
	}
	const log = DiskSessionLog.at(state.paths, { sessionId: id })
	const checkpoints = new DiskSessionCheckpointStore({
		paths: state.paths,
		log: sessionLogCheckpointView(log),
	})
	const checkpoint = await checkpoints.restore(scope, asCheckpointId(pause.checkpointId))
	if (!checkpoint)
		return blocked('The paused turn’s checkpoint is unavailable. Its conversation is retained.')
	if (pending.size)
		return blocked('This turn is waiting for a recorded human decision; Retry cannot approve it.')
	const binding = checkpoint.budget?.binding
	if (!binding || binding.rootSessionId !== id || binding.rootTurnId !== active.turnId)
		return blocked(
			'This turn’s original token accounting cannot be verified. Its checkpoint is retained.',
		)
	const budget = await new DiskSessionTokenBudgetStore({ paths: state.paths }).load(binding)
	const account = budget?.accounts.find((account) => account.id === binding.accountId)
	if (!budget || !account)
		return blocked(
			'This turn’s original token accounting is unavailable. Its checkpoint is retained.',
		)
	// Unknown spend stops a retry only where a finite limit could already be exceeded by it.
	// Without a limit it stays recorded (never as zero) and the retry is a new request.
	const live = SessionTokenBudget.restore(budget).account(binding.accountId)
	// A request still in flight under a finite limit was never settled either way.
	if (live.summary().poisoned || live.summary().inFlightRequests > 0)
		return blocked(
			'This provider request has unresolved token usage. Retry requires its actual provider usage receipt; the original turn is retained.',
		)
	if (account.turn?.sessionId !== id || account.turn.turnId !== active.turnId || account.settled)
		return blocked(
			'This paused turn’s original token account is not active. Its checkpoint is retained.',
		)
	if (live.remaining <= 0)
		return blocked(
			'This turn’s original token allowance is exhausted. Retry cannot change that allowance.',
		)
	const started = facts.startedTurn(active.turnId)
	// `turn_started` names the model of the first attempt only. Once the turn was resumed, the pause
	// that stopped it belongs to a later attempt whose model no record carries, so none is claimed.
	const resumed = facts.wasResumed(active.turnId)
	const original =
		!resumed && started?.model && pause.providerError
			? { provider: pause.providerError.providerId, model: started.model }
			: undefined
	return {
		retry: {
			turnId: active.turnId,
			checkpointId: pause.checkpointId,
			...(original ? { original } : {}),
		},
		...closable,
		...(live.summary().unresolvedRequests > 0
			? { unknownUsage: live.summary().unresolvedRequests }
			: {}),
	}
}
