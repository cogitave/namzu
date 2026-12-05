/**
 * `schedule pause | resume | remove | run | prune`.
 *
 * Resuming does not catch up what came due while the job was paused: the
 * resume is a definition change, and the evaluator counts from it.
 */

import { readdirSync, rmSync, statSync } from 'node:fs'
import { constants as osConstants } from 'node:os'
import { join } from 'node:path'
import {
	NOOP_LOGGER,
	SessionPaths,
	asSessionId,
	generateScheduleRunId,
	openSessionIndex,
	releaseHeldSessionLeases,
} from '@namzu/sdk'
import type { CommandContext } from '../../commands/types.js'
import { EXIT_OK, EXIT_UNAVAILABLE, EXIT_USAGE } from '../../exit-codes.js'
import { closeSessions, refreshIndex } from '../../integrations/sessions/store.js'
import { CLI_VERSION } from '../../version.js'
import {
	MANUAL_KEY_PREFIX,
	ScheduleDaemon,
	appendRunRecord,
	noSessionStartGraceMs,
} from '../daemon/daemon.js'
import { callEndpoint, readEndpoint } from '../daemon/endpoint.js'
import { abandonParkedTurn, sessionFacts, sessionLeaseLive } from '../daemon/sessions.js'
import { callsLine } from '../fire/calls.js'
import { type FireDependencies, runFire } from '../fire/fire.js'
import { isFinal, readRunResult } from '../fire/result.js'
import type { SchedulePaths } from '../paths.js'
import { resumeCommand } from '../resume-command.js'
import { removeSessionMarkers } from '../session-target.js'
import { claimOccurrence } from '../store/claims.js'
import { appendHistory, foldHistory, readHistory } from '../store/history.js'
import {
	confirmationHolds,
	deleteJob,
	findJob,
	listJobs,
	readJob,
	updateJob,
} from '../store/jobs.js'
import { readState, restartFailureStreak, withoutUndefined, writeState } from '../store/state.js'
import type {
	ActiveRun,
	ScheduleHistoryRecord,
	ScheduleJob,
	ScheduleJobState,
	ScheduleRunResult,
} from '../types.js'
import {
	flag,
	has,
	interactive,
	parseArgs,
	parseMs,
	pathsFor,
	rejectExtraArguments,
} from './args.js'
import { askYesNo } from './confirm-prompt.js'

/** What a lifecycle step answers: a line for the person, and whether the step was done. */
export type JobStepResult =
	| { ok: true; message: string; state?: string }
	| { ok: false; message: string }

/**
 * Pause or resume one job, named or already loaded (a loaded job is never looked up again, so a name that looks like another job's id cannot redirect the step). The rules live here, once: a job is paused only while it is active (or
 * waiting for its first confirmation), and resumed only while it is paused and its confirmation still
 * holds. The terminal command and the Desktop app both call it.
 */
export function pauseJob(
	paths: SchedulePaths,
	ref: string | ScheduleJob,
	resume = false,
): JobStepResult {
	try {
		const job = typeof ref === 'string' ? findJob(paths, ref) : ref
		if (resume) {
			if (job.state !== 'paused')
				return { ok: false, message: `${job.name} is ${job.state}, not paused` }
			if (!confirmationHolds(job)) {
				return {
					ok: false,
					message: `${job.name} ${job.confirmation ? 'changed since it was confirmed' : 'has never been confirmed'}; confirm it with \`namzu schedule confirm ${job.name}\``,
				}
			}
		} else if (job.state !== 'active' && job.state !== 'pending-confirmation') {
			return { ok: false, message: `${job.name} is ${job.state}` }
		}
		const now = new Date()
		const next = updateJob(paths, job.id, job.revision, (j) =>
			resume
				? { ...j, state: 'active', pausedAt: undefined, pausedBy: undefined }
				: { ...j, state: 'paused', pausedAt: now.toISOString(), pausedBy: 'operator' },
		)
		if (resume) {
			restartFailureStreak(paths, job.id)
			// Updates that waited while it was paused describe a moment long past.
			const kept = readState(paths, job.id)
			if (kept.watch?.pending) {
				writeState(
					paths,
					withoutUndefined({ ...kept, watch: { ...kept.watch, pending: undefined } }),
				)
			}
		}
		appendHistory(paths, job.id, {
			v: 1,
			kind: 'job',
			at: now.toISOString(),
			action: resume ? 'resumed' : 'paused',
			by: 'operator',
		})
		return {
			ok: true,
			message: `${next.name} ${resume ? 'resumed' : 'paused'}.`,
			state: next.state,
		}
	} catch (error) {
		return { ok: false, message: error instanceof Error ? error.message : String(error) }
	}
}

export async function pauseCommand(
	ctx: CommandContext,
	argv: readonly string[],
	resume = false,
): Promise<number> {
	const args = parseArgs(argv, ['home'])
	if (rejectExtraArguments(ctx, args, 1)) return EXIT_USAGE
	if (args.unknown.length > 0 || !args.positionals[0]) {
		ctx.formatter.error({ message: `usage: namzu schedule ${resume ? 'resume' : 'pause'} <job>` })
		return EXIT_USAGE
	}
	const answer = pauseJob(pathsFor(args), args.positionals[0], resume)
	if (!answer.ok) {
		ctx.formatter.error({ message: answer.message })
		return 1
	}
	ctx.formatter.print({ text: answer.message, state: answer.state })
	return EXIT_OK
}

export async function removeCommand(ctx: CommandContext, argv: readonly string[]): Promise<number> {
	const args = parseArgs(argv, ['home', 'yes!', 'force!'])
	if (rejectExtraArguments(ctx, args, 1)) return EXIT_USAGE
	if (args.unknown.length > 0 || !args.positionals[0]) {
		ctx.formatter.error({ message: 'usage: namzu schedule remove <job> [--yes] [--force]' })
		return EXIT_USAGE
	}
	const paths = pathsFor(args)
	try {
		const job = findJob(paths, args.positionals[0])
		const state = readState(paths, job.id)
		if ((state.activeRun || state.deliveryPending?.length) && !has(args, 'force')) {
			ctx.formatter.error({
				message: state.deliveryPending?.length
					? `${job.name} has a result waiting for source delivery or state commit; let the scheduler settle it, or pass --force to discard that delivery and remove the job`
					: state.activeRun?.status === 'awaiting-approval'
						? `${job.name} has a run waiting for approval; pass --force to remove the job anyway (the waiting turn is abandoned)`
						: `${job.name} has a run in progress; pass --force to remove the job anyway (the run is left to finish)`,
			})
			return 1
		}
		if (!has(args, 'yes')) {
			if (!interactive()) {
				ctx.formatter.error({ message: 'no terminal to confirm on; pass --yes' })
				return EXIT_USAGE
			}
			const pendingResult = Boolean(state.deliveryPending?.length || state.activeRun?.delivery)
			const question =
				pendingResult && has(args, 'force')
					? `Remove the scheduled job ${job.name}? Its history is kept, but its pending or running result will not be delivered to the source conversation.`
					: `Remove the scheduled job ${job.name}? Its history is kept.`
			if (!(await askYesNo(question))) return 1
		}
		const done = await performRemove(paths, job, state, has(args, 'force'))
		if (!done.ok) {
			ctx.formatter.error({ message: done.message })
			return 1
		}
		ctx.formatter.print({ text: done.message })
		return EXIT_OK
	} catch (error) {
		ctx.formatter.error({ message: error instanceof Error ? error.message : String(error) })
		return 1
	}
}

/**
 * The part of removing a job that comes after the checks and the question: close a park nobody can
 * answer any more, delete the definition, drop a delivery that was discarded on purpose, and record
 * that it happened. The terminal command (after its prompt) and the Desktop app (after its dialog)
 * both call it; neither starts a scheduler.
 */
export async function performRemove(
	paths: SchedulePaths,
	job: ScheduleJob,
	state: ScheduleJobState,
	force: boolean,
): Promise<JobStepResult> {
	try {
		// A park nobody can answer once the job is gone: its turn is closed and
		// the run recorded now. A run still going records its own end.
		const parked = state.activeRun?.status === 'awaiting-approval' ? state.activeRun : undefined
		if (parked) {
			const abandoned = await abandonRemovedPark(paths, parked)
			if (!abandoned.ok) {
				return { ok: false, message: `${job.name}: ${abandoned.reason}; not removed` }
			}
		}
		deleteJob(paths, job.id)
		if (force && state.deliveryPending?.length) {
			writeState(paths, {
				...readState(paths, job.id),
				deliveryPending: undefined,
				lastDeliveryIssue: undefined,
			})
		}
		if (parked) {
			appendRunRecord(
				paths,
				job.id,
				parked,
				{
					v: 1,
					kind: 'schedule-run-result',
					runId: parked.runId,
					jobId: job.id,
					startedAt: parked.startedAt,
					...(parked.sessionId ? { sessionId: parked.sessionId } : {}),
					status: 'cancelled',
					exitCode: 1,
					reason: 'the job was removed while the run waited for approval',
				},
				new Date().toISOString(),
			)
		}
		appendHistory(paths, job.id, {
			v: 1,
			kind: 'job',
			at: new Date().toISOString(),
			action: 'removed',
			by: 'operator',
		})
		const undelivered = force && Boolean(state.deliveryPending?.length || state.activeRun?.delivery)
		return {
			ok: true,
			message: undelivered
				? `Removed ${job.name}; its pending or running source result will not be delivered.`
				: `Removed ${job.name}.`,
		}
	} catch (error) {
		return { ok: false, message: error instanceof Error ? error.message : String(error) }
	}
}

const REMOVED_PARK_REASON = 'Scheduled run: the job was removed'

/** Close the parked turn of a job being removed, unless someone is answering it right now. */
async function abandonRemovedPark(
	paths: SchedulePaths,
	run: ActiveRun,
): Promise<{ ok: true } | { ok: false; reason: string }> {
	if (!run.sessionId || !run.projectSlug || !run.turnId) return { ok: true }
	const ref = { home: paths.home, projectSlug: run.projectSlug, sessionId: run.sessionId }
	if (await sessionLeaseLive(ref)) {
		return { ok: false, reason: 'its waiting run is open in a session right now' }
	}
	const facts = await sessionFacts(ref)
	if (facts?.activeTurn?.turnId !== run.turnId || !facts.activeTurn.paused) return { ok: true }
	try {
		await abandonParkedTurn(ref, run.turnId, REMOVED_PARK_REASON)
		return { ok: true }
	} catch (error) {
		return {
			ok: false,
			reason: `its waiting turn could not be closed: ${error instanceof Error ? error.message : String(error)}`,
		}
	}
}

/**
 * Ask a running scheduler to start a job now. Unlike `schedule run`, this never runs the job in the
 * calling process and never starts a scheduler: with none answering it says so and does nothing.
 * The job must be active and its confirmation must still hold, so an unconfirmed or changed job
 * cannot be started this way.
 */
export async function queueRunNow(
	paths: SchedulePaths,
	ref: string | ScheduleJob,
): Promise<JobStepResult> {
	try {
		const job = typeof ref === 'string' ? findJob(paths, ref) : ref
		if (job.state !== 'active' || !confirmationHolds(job)) {
			return {
				ok: false,
				message:
					job.state === 'paused'
						? `${job.name} is paused; resume it first`
						: `${job.name} is not active and confirmed; confirm it with \`namzu schedule confirm ${job.name}\``,
			}
		}
		const state = readState(paths, job.id)
		if (state.activeRun) {
			return {
				ok: false,
				message: `${job.name} already has a run ${state.activeRun.status === 'awaiting-approval' ? 'waiting for approval' : 'in progress'}`,
			}
		}
		const endpoint = readEndpoint(paths.endpoint)
		const answer = endpoint ? await callEndpoint(endpoint, 'run-now', { jobId: job.id }) : undefined
		if (!answer) {
			return {
				ok: false,
				message: `No schedule service is answering. Run it from a terminal: namzu schedule run ${job.name}`,
			}
		}
		if (!answer.ok) return { ok: false, message: String(answer.message ?? 'refused') }
		return { ok: true, message: `${job.name} queued with the scheduler.` }
	} catch (error) {
		return { ok: false, message: error instanceof Error ? error.message : String(error) }
	}
}

/** The epoch a foreground `run-now` records its run under. */
const FOREGROUND_EPOCH = 'foreground'

/** A daemon that starts nothing: it records and settles a foreground run as a scheduler would. */
function foregroundRecorder(paths: SchedulePaths): ScheduleDaemon {
	return new ScheduleDaemon({
		paths,
		log: NOOP_LOGGER,
		version: CLI_VERSION,
		epoch: FOREGROUND_EPOCH,
		maxConcurrentRuns: 1,
		// The operator is at this terminal.
		notifications: false,
		spawnFire: () => {
			throw new Error('a foreground recorder starts no runs')
		},
		notify: async () => {},
		fingerprint: () => '',
	})
}

/**
 * Record the end of a job's parked run that was answered elsewhere (the TUI)
 * and has since finished, as a scheduler's tick would. A scheduler that
 * answers is asked to look now instead; with none, it is settled here.
 * Idempotent: a run is settled only while the job's state still names it as
 * parked and its turn is over, so a scheduler settling it too finds nothing
 * left. Returns the job's state afterwards, or `undefined` for no such job.
 */
export async function settleAnsweredPark(
	paths: SchedulePaths,
	jobId: string,
): Promise<ScheduleJobState | undefined> {
	const endpoint = readEndpoint(paths.endpoint)
	if (endpoint && (await callEndpoint(endpoint, 'reload'))) return readState(paths, jobId)
	const recorder = foregroundRecorder(paths)
	if (!(await recorder.claimOwnership())) return readState(paths, jobId)
	try {
		return await recorder.reconcileJob(jobId)
	} finally {
		await recorder.releaseOwnership()
	}
}

export async function runNowCommand(
	ctx: CommandContext,
	argv: readonly string[],
	/** Test seam: what the foreground run is given. */
	fireDeps: Omit<FireDependencies, 'keepLogging'> = {},
): Promise<number> {
	const args = parseArgs(argv, ['home'])
	if (rejectExtraArguments(ctx, args, 1)) return EXIT_USAGE
	if (args.unknown.length > 0 || !args.positionals[0]) {
		ctx.formatter.error({ message: 'usage: namzu schedule run <job>' })
		return EXIT_USAGE
	}
	const paths = pathsFor(args)
	try {
		const job = findJob(paths, args.positionals[0])
		const endpoint = readEndpoint(paths.endpoint)
		if (endpoint) {
			const answer = await callEndpoint(endpoint, 'run-now', { jobId: job.id })
			if (answer) {
				if (answer.ok) {
					ctx.formatter.print({
						text: `${job.name} queued with the scheduler; follow it with \`namzu schedule history ${job.name}\`.`,
					})
					return EXIT_OK
				}
				ctx.formatter.error({ message: String(answer.message ?? 'refused') })
				return 1
			}
		}
		// The endpoint may be absent while the daemon still owns this home.
		// Hold its fenced lease through admission so it cannot dispatch between
		// our active-run check and state write. Release before running the child:
		// a daemon starting afterwards adopts this recorded foreground run.
		const recorder = foregroundRecorder(paths)
		if (!(await recorder.claimOwnership())) {
			ctx.formatter.error({
				message:
					'The scheduler owns this home but its command endpoint is unavailable; retry `schedule run` when the scheduler responds.',
			})
			return 1
		}
		let run: ActiveRun
		try {
			const current = readJob(paths, job.id)
			if (!current || current.revision !== job.revision) {
				ctx.formatter.error({ message: `${job.name} changed; read it again before running` })
				return 1
			}
			if (current.state !== 'active' || !confirmationHolds(current)) {
				ctx.formatter.error({ message: `${job.name} is not active and confirmed` })
				return 1
			}
			let state = readState(paths, job.id)
			// An earlier foreground run whose process is gone (killed, the terminal
			// closed) is settled first, as a scheduler would settle it.
			if (state.activeRun?.daemonEpoch === FOREGROUND_EPOCH)
				state = (await recorder.reconcileJob(job.id)) ?? state
			if (state.activeRun) {
				ctx.formatter.error({
					message: `${job.name} already has a run ${state.activeRun.status === 'awaiting-approval' ? 'waiting for approval' : 'in progress'}`,
				})
				return 1
			}
			if (state.deliveryPending?.length) {
				ctx.formatter.error({
					message: `${job.name} has a result still waiting for delivery or state commit; let the scheduler settle it before running again`,
				})
				return 1
			}
			const runId = generateScheduleRunId()
			const key = `${MANUAL_KEY_PREFIX}${runId}`
			const startedAt = new Date().toISOString()
			if (
				!claimOccurrence(paths, {
					jobId: job.id,
					key,
					runId,
					daemonEpoch: FOREGROUND_EPOCH,
					at: startedAt,
				})
			)
				return 1
			// Recorded as the job's run in progress, as a daemon's run is: a
			// scheduler that starts afterwards adopts it instead of starting the
			// next occurrence beside it.
			run = {
				runId,
				key,
				trigger: 'manual',
				startedAt,
				daemonEpoch: FOREGROUND_EPOCH,
				status: 'running',
				noSessionGraceMs: noSessionStartGraceMs(current),
				...(current.delivery ? { delivery: current.delivery } : {}),
			}
			writeState(paths, { ...readState(paths, job.id), activeRun: run })
			appendHistory(paths, job.id, {
				v: 1,
				kind: 'run',
				at: startedAt,
				runId,
				key,
				trigger: 'manual',
				startedAt,
				status: 'running',
			})
		} finally {
			await recorder.releaseOwnership()
		}
		ctx.formatter.info(`The scheduler is not running; running ${job.name} here.`)
		const { runId, key, startedAt } = run
		// How the run ended is recorded once, whichever way it ends: runFire
		// returning, its watchdog stopping the process, or a signal.
		let recorded: Promise<ScheduleRunResult> | undefined
		const record = (code: number, reason: string): Promise<ScheduleRunResult> => {
			recorded ??= (async () => {
				const written = readRunResult(paths, job.id, runId)
				const result: ScheduleRunResult = isFinal(written)
					? (written as ScheduleRunResult)
					: {
							v: 1,
							kind: 'schedule-run-result',
							runId,
							jobId: job.id,
							startedAt,
							...(written ?? {}),
							status: 'interrupted',
							exitCode: code || 1,
							reason,
						}
				if (!(await recorder.claimOwnership())) {
					// The daemon owns the state now. Its next tick adopts this run's
					// result; writing from here would race that reconciliation.
					// A removed job is no longer visited by the daemon at all.
					if (!readJob(paths, job.id))
						appendRunRecord(paths, job.id, run, result, new Date().toISOString())
					else {
						const currentEndpoint = readEndpoint(paths.endpoint)
						if (currentEndpoint) await callEndpoint(currentEndpoint, 'reload')
					}
					return result
				}
				try {
					if (!(await recorder.finalizeRun(job.id, runId, result)) && !readJob(paths, job.id)) {
						// Removed with --force meanwhile: nothing else will record it.
						appendRunRecord(paths, job.id, run, result, new Date().toISOString())
					}
				} finally {
					await recorder.releaseOwnership()
				}
				return result
			})()
			return recorded
		}
		const exit = fireDeps.exit ?? ((c: number) => process.exit(c))
		const onSignal = (signal: NodeJS.Signals): void => {
			const code = 128 + (osConstants.signals[signal] ?? 1)
			void record(code, `the run was interrupted (${signal})`)
				.catch(() => undefined)
				.then(() => releaseHeldSessionLeases().catch(() => undefined))
				.finally(() => exit(code))
		}
		const handlers = (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map(
			(signal) => [signal, () => onSignal(signal)] as const,
		)
		for (const [signal, handler] of handlers) process.on(signal, handler)
		let code: number
		try {
			// This terminal's logging stays as the operator set it; a run started by
			// the daemon writes JSON lines into its log file instead.
			code = await runFire(
				ctx,
				paths,
				{ jobId: job.id, runId, key, revision: job.revision, trigger: 'manual' },
				{
					...fireDeps,
					keepLogging: true,
					// The watchdog has written `timed-out`; record it before the process goes.
					exit: (c) => {
						void record(c, 'the run ended without recording a result')
							.catch(() => undefined)
							.finally(() => exit(c))
					},
				},
			)
		} finally {
			for (const [signal, handler] of handlers) process.off(signal, handler)
		}
		const result = await record(code, 'the run ended without recording a result')
		ctx.formatter.print({
			text: `${job.name}: ${result?.status ?? 'interrupted'}${result?.reason ? ` — ${result.reason}` : ''}${result && callsLine(result) ? `\n${callsLine(result)}` : ''}${result?.sessionId ? `\nsession ${result.sessionId}` : ''}${result?.status === 'awaiting-approval' && result.sessionId ? `\nanswer it: ${resumeCommand(job, result.sessionId)}` : ''}`,
			status: result?.status,
		})
		return code === 0 ? EXIT_OK : 1
	} catch (error) {
		ctx.formatter.error({ message: error instanceof Error ? error.message : String(error) })
		return 1
	}
}

/**
 * `schedule prune`: list — and with `--delete`, remove — run files and the
 * sessions of runs that ended before `--older-than` (default 30 days).
 * Sessions of runs still parked are never touched.
 *
 * A removed job's runs are included (without `--job`): `remove` keeps its
 * history and run files, and nothing else would ever reach them. Once none
 * of its runs is left, its history goes too.
 */
export async function pruneCommand(ctx: CommandContext, argv: readonly string[]): Promise<number> {
	const args = parseArgs(argv, ['home', 'job', 'older-than', 'delete!', 'yes!'])
	if (rejectExtraArguments(ctx, args, 0)) return EXIT_USAGE
	if (args.unknown.length > 0) {
		ctx.formatter.error({ message: `unknown option: ${args.unknown.join(', ')}` })
		return EXIT_USAGE
	}
	const paths = pathsFor(args)
	const olderThan = parseMs('--older-than', flag(args, 'older-than')) ?? 30 * 86_400_000
	const cutoff = Date.now() - olderThan
	const live = flag(args, 'job')
		? [findJob(paths, flag(args, 'job') as string)]
		: listJobs(paths).jobs
	const subjects: { id: string; name: string; removed: boolean; active?: string }[] = live.map(
		(job) => {
			const active = readState(paths, job.id).activeRun?.runId
			return { id: job.id, name: job.name, removed: false, ...(active ? { active } : {}) }
		},
	)
	if (!flag(args, 'job')) {
		const known = new Set(listJobIds(paths))
		for (const id of removedJobIds(paths, known))
			subjects.push({ id, name: `removed job ${id}`, removed: true })
	}
	interface Doomed {
		readonly subject: (typeof subjects)[number]
		readonly runId: string
		readonly sessionId?: string
		readonly slug?: string
	}
	const doomed: Doomed[] = []
	/** Removed jobs every one of whose runs is doomed: their history goes too. */
	const emptied: (typeof subjects)[number][] = []
	for (const subject of subjects) {
		const kept = new Set<string>()
		const seen = new Set<string>()
		for (const folded of foldHistory(readHistory(paths, subject.id))) {
			if (folded.kind !== 'run') continue
			seen.add(folded.runId)
			// A removed job's run the history still shows open had nobody left to
			// record its end: its own result, or its session, says whether it did.
			const r = subject.removed ? await settleRemovedRun(paths, subject.id, folded) : folded
			if (
				r.runId === subject.active ||
				r.status === 'awaiting-approval' ||
				r.status === 'running' ||
				!(Date.parse(r.endedAt ?? r.at) < cutoff)
			) {
				kept.add(r.runId)
				continue
			}
			const result = readRunResult(paths, subject.id, r.runId)
			doomed.push({
				subject,
				runId: r.runId,
				...(r.sessionId ? { sessionId: r.sessionId } : {}),
				...(result?.projectSlug ? { slug: result.projectSlug } : {}),
			})
		}
		// Run files history does not name (a removed job's, or a run that never
		// got a record): by the result's end time, else the file's.
		if (subject.removed) {
			for (const runId of runIdsOnDisk(paths, subject.id)) {
				if (seen.has(runId)) continue
				const result = readRunResult(paths, subject.id, runId)
				const ended = result?.endedAt
					? Date.parse(result.endedAt)
					: mtimeOf(paths, subject.id, runId)
				if (
					result?.status === 'running' ||
					result?.status === 'awaiting-approval' ||
					!(ended < cutoff)
				) {
					kept.add(runId)
					continue
				}
				doomed.push({
					subject,
					runId,
					...(result?.sessionId ? { sessionId: result.sessionId } : {}),
					...(result?.projectSlug ? { slug: result.projectSlug } : {}),
				})
			}
			if (kept.size === 0) emptied.push(subject)
		}
	}
	const lines = [
		...doomed.map(
			(d) => `${d.subject.name}  run ${d.runId}${d.sessionId ? `  session ${d.sessionId}` : ''}`,
		),
		...emptied.map((subject) => `${subject.name}  history`),
	]
	if (!has(args, 'delete')) {
		ctx.formatter.print(
			lines.length === 0
				? 'Nothing older than the cutoff.'
				: `Would delete ${doomed.length} runs${emptied.length > 0 ? ` and the history of ${emptied.length} removed jobs` : ''} (pass --delete):\n${lines.join('\n')}`,
		)
		return EXIT_OK
	}
	if (lines.length === 0) {
		ctx.formatter.print('Nothing older than the cutoff.')
		return EXIT_OK
	}
	ctx.formatter.info(`Deleting:\n${lines.join('\n')}`)
	if (!has(args, 'yes')) {
		if (!interactive()) {
			ctx.formatter.error({ message: 'no terminal to confirm on; pass --yes' })
			return EXIT_USAGE
		}
		if (!(await askYesNo('Delete these runs and their sessions?'))) return 1
	}
	const touched: { slug: string; sessionId: string }[] = []
	for (const d of doomed) {
		rmSync(paths.runResult(d.subject.id, d.runId), { force: true })
		rmSync(paths.runLog(d.subject.id, d.runId), { force: true })
		removeSessionMarkers(paths, d.subject.id, d.runId)
		if (d.sessionId && d.slug) {
			const sp = new SessionPaths({ home: paths.home, slug: d.slug })
			const locator = { sessionId: asSessionId(d.sessionId) }
			rmSync(sp.sessionLog(locator), { force: true })
			rmSync(sp.sessionDir(locator), { recursive: true, force: true })
			touched.push({ slug: d.slug, sessionId: d.sessionId })
		}
	}
	for (const subject of emptied) {
		rmSync(paths.historyOf(subject.id), { force: true })
		rmSync(paths.runsOf(subject.id), { recursive: true, force: true })
	}
	// The session index learns each deleted session is gone. By slug, so a
	// removed job's folder need not be known.
	if (touched.length > 0) {
		try {
			const index = await openSessionIndex({ home: paths.home })
			try {
				for (const t of touched) {
					await refreshIndex(
						{ paths: new SessionPaths({ home: paths.home, slug: t.slug }), slug: t.slug, index },
						asSessionId(t.sessionId),
					).catch(() => undefined)
				}
			} finally {
				closeSessions({ index })
			}
		} catch {}
	}
	ctx.formatter.print({
		text: `Deleted ${doomed.length} runs${emptied.length > 0 ? ` and the history of ${emptied.length} removed jobs` : ''}.`,
	})
	return EXIT_OK
}

type RunRecord = Extract<ScheduleHistoryRecord, { kind: 'run' }>

/**
 * A removed job's run as it stands, when its history still shows it open:
 * ended as its result file says, or `interrupted` once no process holds its
 * session. A park is over: nobody can answer the park of a job that is gone.
 */
async function settleRemovedRun(
	paths: SchedulePaths,
	jobId: string,
	r: RunRecord,
): Promise<RunRecord> {
	if (r.status !== 'running' && r.status !== 'awaiting-approval') return r
	const result = readRunResult(paths, jobId, r.runId)
	if (isFinal(result) && result?.status !== 'awaiting-approval') {
		return {
			...r,
			status: result?.status as RunRecord['status'],
			endedAt: result?.endedAt ?? r.at,
			...(result?.sessionId ? { sessionId: result.sessionId } : {}),
		}
	}
	const sessionId = result?.sessionId ?? r.sessionId
	if (sessionId && result?.projectSlug) {
		const ref = { home: paths.home, projectSlug: result.projectSlug, sessionId }
		if (await sessionLeaseLive(ref)) return r
	} else if (r.status === 'running' && Date.now() - Date.parse(r.startedAt) < 60_000) {
		return r
	}
	const ended = mtimeOf(paths, jobId, r.runId)
	return {
		...r,
		status: r.status === 'awaiting-approval' ? 'cancelled' : 'interrupted',
		endedAt: new Date(Number.isFinite(ended) ? ended : Date.parse(r.at)).toISOString(),
	}
}

/** Job ids with a definition file. */
function listJobIds(paths: SchedulePaths): string[] {
	return namesIn(paths.jobs)
		.filter((n) => n.endsWith('.json'))
		.map((n) => n.slice(0, -'.json'.length))
}

/** Ids that have run files or history but no definition any more. */
function removedJobIds(paths: SchedulePaths, known: ReadonlySet<string>): string[] {
	const ids = new Set<string>([
		...namesIn(paths.runs),
		...namesIn(paths.history)
			.filter((n) => n.endsWith('.jsonl'))
			.map((n) => n.slice(0, -'.jsonl'.length)),
	])
	return [...ids].filter((id) => !known.has(id)).sort()
}

function runIdsOnDisk(paths: SchedulePaths, jobId: string): string[] {
	return [
		...new Set(
			namesIn(paths.runsOf(jobId))
				.filter((n) => n.endsWith('.json') || n.endsWith('.log'))
				.map((n) => n.replace(/\.(json|log)$/, '')),
		),
	]
}

function mtimeOf(paths: SchedulePaths, jobId: string, runId: string): number {
	for (const path of [paths.runResult(jobId, runId), paths.runLog(jobId, runId)]) {
		try {
			return statSync(path).mtimeMs
		} catch {}
	}
	return Number.NaN
}

function namesIn(dir: string): string[] {
	try {
		return readdirSync(dir)
	} catch {
		return []
	}
}

/** The size of what the scheduler keeps, for `status`. */
export function scheduleDiskUsage(root: string): number {
	let total = 0
	const visit = (dir: string) => {
		let names: string[]
		try {
			names = readdirSync(dir)
		} catch {
			return
		}
		for (const name of names) {
			const path = join(dir, name)
			try {
				const st = statSync(path)
				if (st.isDirectory()) visit(path)
				else total += st.size
			} catch {}
		}
	}
	visit(root)
	return total
}

export { EXIT_UNAVAILABLE }
