/**
 * `schedule/proposals/<job-id>.json`: changes a scheduled run suggested for
 * its own job.
 *
 * A proposal is a record beside the job, not a change to it. It names the job
 * revision it was made against, the run that made it and the reason, and
 * carries only the three things a run may suggest: its prompt, its schedule
 * and its limits. Nothing here touches the job file, so a proposal never bumps
 * the revision and never enters the confirmation digest. A person accepts one
 * from their own terminal, through the ordinary edit and its ordinary
 * confirmation (`commands/proposals.ts`), against the revision it was made on.
 *
 * Whatever is read is rebuilt field by field: a field this reader does not know
 * (a permission, a gate, a folder) is dropped, so a file written by hand
 * cannot carry one through. An older command line never opens the folder.
 */

import { randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { FileLockError, lockPathFor, withFileLockSync } from '@namzu/sdk'
import { isWellFormedScriptState } from '../fire/script-report.js'
import type { SchedulePaths } from '../paths.js'
import { readVersioned, writeJsonAtomic } from './atomic.js'

/** The most proposals a job keeps waiting for a person. */
export const MAX_PROPOSALS = 3
/** How long a proposal waits before it is dropped, in milliseconds. */
export const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_PROPOSAL_PROMPT_CHARS = 20_000
export const MAX_PROPOSAL_REASON_CHARS = 500

export interface ProposalChanges {
	readonly prompt?: string
	readonly when?: string
	readonly budget?: {
		readonly maxIterations?: number
		readonly tokenBudget?: number
		readonly timeoutMs?: number
	}
}

export interface ScheduleProposal {
	readonly id: string
	/** Who filed it. Only a scheduled run files one. */
	readonly origin: 'run'
	readonly runId: string
	readonly at: string
	/** The job revision the proposal was made against. */
	readonly baseRevision: number
	readonly reason: string
	readonly changes: ProposalChanges
}

interface StoredProposals {
	readonly v: 1
	readonly kind: 'schedule-proposals'
	readonly jobId: string
	readonly proposals: readonly ScheduleProposal[]
}

export class ScheduleProposalError extends Error {
	override readonly name = 'ScheduleProposalError'
}

export function proposalsPath(paths: SchedulePaths, jobId: string): string {
	return join(paths.root, 'proposals', `${jobId}.json`)
}

export function clearProposals(paths: SchedulePaths, jobId: string): void {
	rmSync(proposalsPath(paths, jobId), { force: true })
}

function text(value: unknown, max: number): string | undefined {
	return typeof value === 'string' &&
		value.trim() !== '' &&
		[...value].length <= max &&
		!value.includes('\0') &&
		isWellFormedScriptState(value)
		? value
		: undefined
}

function count(value: unknown, zero: boolean): number | undefined {
	return typeof value === 'number' && Number.isSafeInteger(value) && (zero ? value >= 0 : value > 0)
		? value
		: undefined
}

/** Only the three suggestible fields, each checked; anything else is dropped. */
export function cleanChanges(raw: unknown): ProposalChanges | undefined {
	if (typeof raw !== 'object' || raw === null) return undefined
	const r = raw as Record<string, unknown>
	const prompt = r.prompt === undefined ? undefined : text(r.prompt, MAX_PROPOSAL_PROMPT_CHARS)
	const when = r.when === undefined ? undefined : text(r.when, 200)
	if (
		(r.prompt !== undefined && prompt === undefined) ||
		(r.when !== undefined && when === undefined)
	)
		return undefined
	let budget: ProposalChanges['budget']
	if (r.budget !== undefined) {
		if (typeof r.budget !== 'object' || r.budget === null) return undefined
		const b = r.budget as Record<string, unknown>
		const maxIterations = b.maxIterations === undefined ? undefined : count(b.maxIterations, false)
		const tokenBudget = b.tokenBudget === undefined ? undefined : count(b.tokenBudget, true)
		const timeoutMs = b.timeoutMs === undefined ? undefined : count(b.timeoutMs, false)
		if (
			(b.maxIterations !== undefined && maxIterations === undefined) ||
			(b.tokenBudget !== undefined && tokenBudget === undefined) ||
			(b.timeoutMs !== undefined && timeoutMs === undefined)
		)
			return undefined
		const built = {
			...(maxIterations !== undefined ? { maxIterations } : {}),
			...(tokenBudget !== undefined ? { tokenBudget } : {}),
			...(timeoutMs !== undefined ? { timeoutMs } : {}),
		}
		if (Object.keys(built).length > 0) budget = built
	}
	const out: ProposalChanges = {
		...(prompt !== undefined ? { prompt } : {}),
		...(when !== undefined ? { when } : {}),
		...(budget ? { budget } : {}),
	}
	return Object.keys(out).length > 0 ? out : undefined
}

function clean(raw: unknown): ScheduleProposal | undefined {
	if (typeof raw !== 'object' || raw === null) return undefined
	const p = raw as Record<string, unknown>
	const reason = text(p.reason, MAX_PROPOSAL_REASON_CHARS)
	const changes = cleanChanges(p.changes)
	if (
		typeof p.id !== 'string' ||
		!/^[0-9a-f]{8}$/.test(p.id) ||
		p.origin !== 'run' ||
		typeof p.runId !== 'string' ||
		typeof p.at !== 'string' ||
		Number.isNaN(Date.parse(p.at)) ||
		!Number.isSafeInteger(p.baseRevision) ||
		reason === undefined ||
		changes === undefined
	)
		return undefined
	return {
		id: p.id,
		origin: 'run',
		runId: p.runId,
		at: p.at,
		baseRevision: p.baseRevision as number,
		reason,
		changes,
	}
}

function alive(proposal: ScheduleProposal, now: Date): boolean {
	return now.getTime() - Date.parse(proposal.at) < PROPOSAL_TTL_MS
}

/** The proposals waiting for a job, oldest first, the expired ones left out. An unreadable file reads as none. */
export function readProposals(
	paths: SchedulePaths,
	jobId: string,
	now: Date = new Date(),
): ScheduleProposal[] {
	try {
		const stored = readVersioned<StoredProposals>(
			proposalsPath(paths, jobId),
			'schedule-proposals',
			1,
		)
		if (!stored || !Array.isArray(stored.proposals)) return []
		return stored.proposals
			.map(clean)
			.filter((p): p is ScheduleProposal => p !== undefined && alive(p, now))
	} catch {
		return []
	}
}

/** A proposal is open while the job is still at the revision it was made on. */
export function isOpen(proposal: ScheduleProposal, revision: number): boolean {
	return proposal.baseRevision === revision
}

function locked<T>(paths: SchedulePaths, jobId: string, change: () => T): T {
	try {
		return withFileLockSync(lockPathFor(proposalsPath(paths, jobId)), change, {
			attempts: 100,
			wait: () => {
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
			},
		})
	} catch (error) {
		if (error instanceof FileLockError)
			throw new ScheduleProposalError(
				'the proposals for this job are being saved by another namzu process right now; try again in a moment',
			)
		throw error
	}
}

function write(paths: SchedulePaths, jobId: string, proposals: readonly ScheduleProposal[]): void {
	if (proposals.length === 0) {
		clearProposals(paths, jobId)
		return
	}
	writeJsonAtomic(proposalsPath(paths, jobId), {
		v: 1,
		kind: 'schedule-proposals',
		jobId,
		proposals,
	} satisfies StoredProposals)
}

export interface AddProposalInput {
	readonly runId: string
	readonly baseRevision: number
	readonly reason: string
	readonly changes: ProposalChanges
	readonly now?: Date
}

/**
 * File a proposal. One per run, and at most {@link MAX_PROPOSALS} open ones for
 * the job (one a person has not answered is never pushed out by a newer one),
 * so a run, or a loop of runs, cannot flood the person with them.
 */
export function addProposal(
	paths: SchedulePaths,
	jobId: string,
	input: AddProposalInput,
): ScheduleProposal {
	const now = input.now ?? new Date()
	const changes = cleanChanges(input.changes)
	if (!changes)
		throw new ScheduleProposalError('a proposal needs a prompt, a schedule or limits to change')
	const reason = text(input.reason, MAX_PROPOSAL_REASON_CHARS)
	if (!reason)
		throw new ScheduleProposalError(
			`a proposal needs a reason of at most ${MAX_PROPOSAL_REASON_CHARS} characters`,
		)
	return locked(paths, jobId, () => {
		const current = readProposals(paths, jobId, now)
		if (current.some((p) => p.runId === input.runId))
			throw new ScheduleProposalError('this run has already filed a proposal; one per run')
		const open = current.filter((p) => isOpen(p, input.baseRevision))
		if (open.length >= MAX_PROPOSALS)
			throw new ScheduleProposalError(
				`this job already has ${MAX_PROPOSALS} proposals waiting for the person; they have not answered them yet`,
			)
		const proposal: ScheduleProposal = {
			id: randomBytes(4).toString('hex'),
			origin: 'run',
			runId: input.runId,
			at: now.toISOString(),
			baseRevision: input.baseRevision,
			reason,
			changes,
		}
		write(paths, jobId, [...current, proposal])
		return proposal
	})
}

/** Remove one proposal by id (or a unique prefix). Returns it, or undefined when none matches. */
export function removeProposal(
	paths: SchedulePaths,
	jobId: string,
	ref: string,
): ScheduleProposal | undefined {
	return locked(paths, jobId, () => {
		const current = readProposals(paths, jobId)
		const hits = current.filter((p) => ref !== '' && p.id.startsWith(ref))
		if (hits.length > 1)
			throw new ScheduleProposalError(
				`"${ref}" matches ${hits.length} proposals; give more of the id`,
			)
		const hit = hits[0]
		if (!hit) return undefined
		write(
			paths,
			jobId,
			current.filter((p) => p.id !== hit.id),
		)
		return hit
	})
}

/**
 * After a change that cannot alter what the job does (a run pausing its own
 * job), the proposals made on the revision before it are made on the one
 * after. Proposals on any other revision keep theirs, so an edit by a person
 * still makes them stale.
 */
export function carryProposals(
	paths: SchedulePaths,
	jobId: string,
	fromRevision: number,
	toRevision: number,
): void {
	locked(paths, jobId, () => {
		const current = readProposals(paths, jobId)
		if (!current.some((p) => p.baseRevision === fromRevision)) return
		write(
			paths,
			jobId,
			current.map((p) =>
				p.baseRevision === fromRevision ? { ...p, baseRevision: toRevision } : p,
			),
		)
	})
}
