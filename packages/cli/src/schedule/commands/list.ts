/**
 * `schedule list`, `schedule show` and `schedule history`: read-only views.
 * `--json` prints the documented shapes (docs/cli/scheduled-tasks.md).
 */

import { describeSchedule, hostTimeZone } from '@namzu/sdk'
import type { CommandContext } from '../../commands/types.js'
import { readPermissionLayers } from '../../config/load.js'
import { EXIT_OK, EXIT_USAGE } from '../../exit-codes.js'
import { sanitizeLine } from '../../integrations/notifications/desktop/sanitize.js'
import { JobRequestError } from '../build.js'
import { callEndpoint, readEndpoint } from '../daemon/endpoint.js'
import { callsCount, callsLine } from '../fire/calls.js'
import { gateLines } from '../gate.js'
import type { SchedulePaths } from '../paths.js'
import { pendingLines } from '../pending-view.js'
import { compileJobPolicy } from '../policy.js'
import { parkedRunWords, resumeCommand } from '../resume-command.js'
import { scheduleHomes } from '../service/homes.js'
import { foldHistory, readHistory } from '../store/history.js'
import { confirmationHolds, findJob, listJobs } from '../store/jobs.js'
import { readNotes } from '../store/notes.js'
import { readPendingEdit } from '../store/pending-edit.js'
import { isOpen, readProposals } from '../store/proposals.js'
import { nextFireOf, readState } from '../store/state.js'
import { storedScheduleTimeZone } from '../time-zone.js'
import type { ScheduleHistoryRecord, ScheduleJob, ScheduleJobState } from '../types.js'
import { visibleScheduleMessage } from '../visible-source.js'
import {
	ScheduleUsageError,
	flag,
	has,
	parseArgs,
	parseCount,
	pathsFor,
	rejectExtraArguments,
} from './args.js'

function tzOf(job: ScheduleJob): string {
	return storedScheduleTimeZone(job.schedule) ?? hostTimeZone()
}

function when(iso: string | undefined, tz: string): string {
	if (!iso) return '—'
	return new Intl.DateTimeFormat('en-GB', {
		dateStyle: 'medium',
		timeStyle: 'short',
		timeZone: tz,
	}).format(new Date(iso))
}

/** The state a person sees: pending jobs and held ones read differently. */
export function displayState(job: ScheduleJob): string {
	if (job.state === 'active' && !confirmationHolds(job)) return 'held (changed outside namzu)'
	if (job.state === 'pending-confirmation') return 'awaiting confirmation'
	if (job.state === 'paused' && job.pausedBy === 'auto-failure-streak') return 'paused (failing)'
	if (job.state === 'paused' && job.pausedBy === 'auto-event-rate')
		return 'paused (too many updates)'
	return job.state
}

/** How a watch job's subscription stands, in words, or undefined for a timed job. */
export function watchStatusWords(job: ScheduleJob, state: ScheduleJobState): string | undefined {
	if (job.schedule.kind !== 'watch') return undefined
	const status = state.watch?.status
	if (job.state !== 'active') return `not listening (the job is ${job.state})`
	if (!status) return 'not yet listening (the scheduler has not opened it)'
	if (status.kind === 'held') return `ON HOLD: ${status.reason ?? 'the tool server is unavailable'}`
	return state.watch?.pending
		? `listening; ${state.watch.pending.count} update${state.watch.pending.count === 1 ? '' : 's'} waiting for the next run`
		: 'listening'
}

export interface JobListing {
	readonly id: string
	readonly name: string
	readonly state: string
	readonly schedule: string
	readonly tz: string
	/** Absent for a no-project job, whose scratch cwd is an internal detail. */
	readonly folder?: string
	readonly workspace?: 'none'
	/** Absent: `'agent'`, unchanged from before this field existed. */
	readonly kind?: 'script' | 'script+agent'
	/** True when an agent job carries a gate. */
	readonly gated?: true
	readonly nextFireAt?: string
	/** A watch job: how its subscription stands. */
	readonly watch?: string
	/** The job's time box, ISO-8601 UTC. */
	readonly expiresAt?: string
	readonly lastRun?: ScheduleJobState['lastRun']
	readonly activeRun?: {
		readonly status: string
		readonly sessionId?: string
		/** For a run waiting for approval: the command that opens it, folder included. */
		readonly resumeCommand?: string
		/** For a run a tool paused for a person: what the person has to do. */
		readonly handoff?: { readonly reason: string }
	}
}

export function listing(job: ScheduleJob, state: ScheduleJobState): JobListing {
	return {
		id: job.id,
		name: job.name,
		state: displayState(job),
		schedule: describeSchedule(job.schedule, { tz: tzOf(job) }),
		tz: tzOf(job),
		...(job.workspace === 'none'
			? { workspace: 'none' as const }
			: { folder: job.folder.canonical }),
		...(job.runKind && job.runKind !== 'agent' ? { kind: job.runKind } : {}),
		...(job.gate ? { gated: true as const } : {}),
		...(nextFireOf(job, state) ? { nextFireAt: nextFireOf(job, state) } : {}),
		...(watchStatusWords(job, state) ? { watch: watchStatusWords(job, state) } : {}),
		...(job.expiresAt ? { expiresAt: job.expiresAt } : {}),
		...(state.lastRun ? { lastRun: state.lastRun } : {}),
		...(state.activeRun
			? {
					activeRun: {
						status: state.activeRun.status,
						...(state.activeRun.sessionId ? { sessionId: state.activeRun.sessionId } : {}),
						...(state.activeRun.status === 'awaiting-approval' && state.activeRun.sessionId
							? { resumeCommand: resumeCommand(job, state.activeRun.sessionId) }
							: {}),
						...(state.activeRun.status === 'awaiting-approval' && state.activeRun.handoff
							? { handoff: { reason: state.activeRun.handoff.reason } }
							: {}),
					},
				}
			: {}),
	}
}

/** The text a list of rows is shown as: three lines per job. */
function rowLines(rows: readonly JobListing[]): string {
	const host = hostTimeZone()
	const lines = rows.map((r) => {
		const next = r.nextFireAt
			? `next ${when(r.nextFireAt, r.tz)}`
			: r.watch?.startsWith('ON HOLD')
				? 'watch ON HOLD'
				: r.watch
					? 'on update'
					: ''
		const expires = r.expiresAt
			? `${r.state === 'expired' ? 'expired' : 'expires'} ${when(r.expiresAt, r.tz)}`
			: ''
		const calls = r.lastRun ? callsCount(r.lastRun) : ''
		const last = r.lastRun
			? `last ${r.lastRun.status}${calls ? ` (${calls})` : ''} ${when(r.lastRun.endedAt, r.tz)}`
			: ''
		const active = r.activeRun
			? r.activeRun.status === 'awaiting-approval'
				? r.activeRun.handoff
					? parkedRunWords(r.activeRun)
					: 'WAITING FOR APPROVAL'
				: 'running'
			: ''
		const tzWarning = r.tz !== host ? ` (host is ${host})` : ''
		// `agent` (absent) is the common case and stays unmarked, as before;
		// `script` costs no tokens at all — worth marking, since it is the
		// reason to pick it over an agent job that would otherwise wake for a
		// fixed, deterministic check every run.
		const kind =
			r.kind === 'script'
				? '  [script, 0 tokens]'
				: r.kind
					? `  [${r.kind}]`
					: r.gated
						? '  [gate]'
						: ''
		return [
			`${r.name}  [${r.state}]  ${r.schedule}${tzWarning}${kind}`,
			// A job that has never run and has no next fire yet has nothing to say here.
			...([active, next, expires, last].some(Boolean)
				? [`  ${[active, next, expires, last].filter(Boolean).join(' · ')}`]
				: []),
			`  ${r.workspace === 'none' ? 'workspace: none (private scratch directory)' : r.folder}`,
			...(r.activeRun?.resumeCommand
				? [
						r.activeRun.handoff
							? `  when that is done, continue it: ${r.activeRun.resumeCommand}`
							: `  answer it: ${r.activeRun.resumeCommand}`,
					]
				: []),
		].join('\n')
	})
	return lines.join('\n')
}

function rowsOf(paths: SchedulePaths): {
	rows: JobListing[]
	errors: ReturnType<typeof listJobs>['errors']
} {
	const { jobs, errors } = listJobs(paths)
	return { rows: jobs.map((job) => listing(job, readState(paths, job.id))), errors }
}

export async function listCommand(ctx: CommandContext, argv: readonly string[]): Promise<number> {
	const args = parseArgs(argv, ['home', 'json!'])
	if (rejectExtraArguments(ctx, args, 0)) return EXIT_USAGE
	if (args.unknown.length > 0) {
		ctx.formatter.error({
			message: `unknown option: ${args.unknown.join(', ')}`,
		})
		return EXIT_USAGE
	}
	const paths = pathsFor(args)
	const { rows, errors } = rowsOf(paths)
	for (const error of errors)
		ctx.formatter.error({ message: visibleScheduleMessage(error.message) })
	// Without --home (and so without --service, which sets it) the installed
	// services' jobs follow the current home's, each under the service name.
	const others = has(args, 'home') ? [] : scheduleHomes(paths.home).homes.slice(1)
	const services = others.map((at) => {
		if (at.unreadable) return { at, unreadable: at.unreadable, rows: [] as JobListing[] }
		const read = rowsOf(at.paths)
		return { at, rows: read.rows, problems: read.errors.length }
	})
	if (has(args, 'json') || ctx.formatter.name !== 'text') {
		const payload = {
			v: 1,
			jobs: rows,
			...(services.length > 0
				? {
						services: services.map((s) => ({
							name: s.at.service,
							home: s.at.home,
							...('unreadable' in s ? { unreadable: s.unreadable } : { jobs: s.rows }),
						})),
					}
				: {}),
		}
		ctx.formatter.print(ctx.formatter.name === 'text' ? JSON.stringify(payload, null, 2) : payload)
		return EXIT_OK
	}
	const currentText =
		rows.length === 0
			? // "No scheduled jobs" is only true when there is nothing at all;
				// `errors` above already said why each such file could not be read,
				// so this line says there is something, not nothing, to look at.
				errors.length > 0
				? `${errors.length} job file${errors.length === 1 ? '' : 's'} could not be read; see above.`
				: 'No scheduled jobs. Create one with `namzu schedule add`, or /schedule in the TUI.'
			: await listText(paths, rows)
	if (services.length === 0) {
		ctx.formatter.print(visibleScheduleMessage(currentText))
		return EXIT_OK
	}
	const sections = [
		`This home (${paths.home})\n${indent(currentText)}`,
		...(await Promise.all(
			services.map(async (s) => {
				const heading = `Service ${s.at.service} (${s.at.home})`
				if ('unreadable' in s) return `${heading}\n  cannot read: ${s.unreadable}`
				const note = s.problems
					? `\n  ${s.problems} job file${s.problems === 1 ? '' : 's'} could not be read.`
					: ''
				return `${heading}\n${indent(s.rows.length === 0 ? 'No scheduled jobs.' : await listText(s.at.paths, s.rows))}${note}`
			}),
		)),
	]
	ctx.formatter.print(visibleScheduleMessage(sections.join('\n\n')))
	return EXIT_OK
}

async function listText(paths: SchedulePaths, rows: readonly JobListing[]): Promise<string> {
	if (rows.some((row) => row.state === 'active')) {
		const endpoint = readEndpoint(paths.endpoint)
		const status = endpoint ? await callEndpoint(endpoint, 'status') : undefined
		if (!status?.ok) {
			return `${rowLines(rows)}\nThe scheduler is not running. Start it for this home with \`namzu schedule service daemon\`.`
		}
	}
	return rowLines(rows)
}

function indent(text: string): string {
	return text
		.split('\n')
		.map((l) => `  ${l}`)
		.join('\n')
}

function describeRecord(r: ScheduleHistoryRecord, tz: string): string {
	switch (r.kind) {
		case 'run': {
			// `reason`/`summary` can carry a script's or a wake-gate's own
			// (untrusted) output; made safe for this text view the same way a
			// desktop notification already is, even though the producers of
			// both fields should already have.
			const reason = r.reason ? sanitizeLine(r.reason, 1_000) : undefined
			const summary = r.summary ? sanitizeLine(r.summary, 1_000) : undefined
			return `${when(r.startedAt, tz)}  run ${r.status}${r.trigger !== 'scheduled' ? ` (${r.trigger})` : ''}${r.delayedMs ? `, waited ${Math.round(r.delayedMs / 1000)} s for ${r.delayReason === 'folder-busy' ? 'the folder' : 'a slot'}` : ''}${reason ? `: ${reason}` : ''}${summary ? ` — ${summary}` : ''}${callsLine(r) ? `\n      ${callsLine(r)}` : ''}${r.sessionId ? `\n      session ${r.sessionId}` : ''}`
		}
		case 'skip':
			return `${when(r.at, tz)}  skipped ${r.count > 1 ? `${r.count} occurrences` : when(r.scheduledFor, tz)}: ${r.reason}`
		case 'missed':
			return `${when(r.at, tz)}  missed ${r.count}${r.capped ? '+' : ''} occurrence${r.count === 1 ? '' : 's'} (${when(r.from, tz)} to ${when(r.to, tz)}): ${r.reason}`
		case 'job':
			return `${when(r.at, tz)}  job ${r.action} by ${r.by}${r.detail ? `: ${r.detail}` : ''}`
	}
}

export async function showCommand(ctx: CommandContext, argv: readonly string[]): Promise<number> {
	const args = parseArgs(argv, ['home', 'json!'])
	if (rejectExtraArguments(ctx, args, 1)) return EXIT_USAGE
	if (args.unknown.length > 0 || !args.positionals[0]) {
		ctx.formatter.error({
			message: 'usage: namzu schedule show <job> [--json]',
		})
		return EXIT_USAGE
	}
	const paths = pathsFor(args)
	try {
		const job = findJob(paths, args.positionals[0])
		const state = readState(paths, job.id)
		const history = foldHistory(readHistory(paths, job.id)).slice(0, 5)
		if (has(args, 'json') || ctx.formatter.name !== 'text') {
			const notes = readNotes(paths, job.id)
			const pendingEdit = readPendingEdit(paths, job.id)
			const proposals = readProposals(paths, job.id).map((p) => ({
				...p,
				open: isOpen(p, job.revision),
			}))
			const payload = {
				v: 1,
				job,
				state,
				history,
				...(notes.length > 0 ? { notes } : {}),
				...(pendingEdit ? { pendingEdit } : {}),
				...(proposals.length > 0 ? { proposals } : {}),
			}
			ctx.formatter.print(
				ctx.formatter.name === 'text' ? JSON.stringify(payload, null, 2) : payload,
			)
			return EXIT_OK
		}
		const policy = compileJobPolicy(job.permissions, {
			layers: readPermissionLayers({
				cwd: job.folder.canonical,
				env: { ...process.env, NAMZU_HOME: paths.home },
				...(job.workspace === 'none' ? { includeProject: false } : {}),
			}),
			namzuHome: paths.home,
			folder: job.folder,
		})
		const tz = tzOf(job)
		ctx.formatter.print(
			visibleScheduleMessage(
				[
					`${job.name}  [${displayState(job)}]  id ${job.id}`,
					`When        ${describeSchedule(job.schedule, { tz })}`,
					...(job.schedule.kind === 'watch'
						? [
								`Watch       ${watchStatusWords(job, state)}`,
								`Server      "${job.schedule.server}": ${job.watch?.serverSummary ?? 'unknown'}`,
								`Resource    ${job.schedule.uri}`,
							]
						: [`Next        ${when(state.nextFireAt, tz)}`]),
					...(job.expiresAt
						? [
								`${job.state === 'expired' ? 'Expired     ' : 'Expires     '}${when(job.expiresAt, tz)} (${job.expiresAt})`,
							]
						: []),
					...(job.workspace === 'none'
						? ['Workspace   none (private scratch directory for this job)']
						: [`Folder      ${job.folder.canonical}`]),
					...(job.runKind === 'script'
						? [
								job.workspace === 'none'
									? 'Scope       private scratch directory is the script’s working directory, not a write boundary'
									: 'Scope       this folder is the script’s working directory, not a write boundary',
							]
						: []),
					`Notify      ${job.notify.finished ? 'routine completion notices enabled (rate limited)' : 'no routine completed-run notice; failures still notify'}`,
					...(job.delivery?.kind === 'source-conversation'
						? ['Results     post back to the source conversation']
						: []),
					...(job.delivery?.kind === 'session'
						? [
								`Results     handed to the live session "${job.delivery.title}" (${job.delivery.ref})`,
							]
						: []),
					...(state.activeRun?.status === 'awaiting-approval' && state.activeRun.sessionId
						? [
								state.activeRun.handoff
									? `Waiting     ${parkedRunWords(state.activeRun)}; when that is done, continue it: ${resumeCommand(job, state.activeRun.sessionId)}`
									: `Waiting     for approval; answer it: ${resumeCommand(job, state.activeRun.sessionId)}`,
							]
						: []),
					...pendingLines(paths, job.id, job.name),
					...(job.runKind === 'script'
						? ['Model       none (script only)']
						: [
								`Model       ${job.model?.provider ?? '(missing)'}${job.model?.model ? `/${job.model.model}` : ''}`,
							]),
					...(job.runKind === 'script'
						? [
								`Budget      0 tokens; script timeout ${job.script?.timeoutMs ?? 'unknown'} ms per run`,
								...(job.script?.report === 'json-v1'
									? ['Report      json-v1 (structured status and scheduler-owned state)']
									: []),
							]
						: [
								`Budget      ${job.budget.tokenBudget === 0 ? 'no token limit' : `${job.budget.tokenBudget} tokens`}, ${job.budget.maxIterations} iterations, ${Math.round(job.budget.timeoutMs / 60_000)} min`,
								...(job.budget.saveGraceMs !== undefined
									? [
											`Save grace  ${job.budget.saveGraceMs / 1000} s for helpers to save before they are stopped`,
										]
									: []),
							]),
					`Confirmed   ${job.confirmation ? `${when(job.confirmation.at, tz)} (${job.confirmation.surface})` : 'not yet'}`,
					...(state.deliveryPending?.length
						? [
								`Pending     result delivery or state update; scheduler will retry${state.lastDeliveryIssue ? ` (${sanitizeLine(state.lastDeliveryIssue.reason, 200)})` : ''}`,
							]
						: []),
					...(job.runKind === 'script'
						? [
								'Script check  shell commands meet the floor and deny rules; review interpreter code yourself',
								'Permissions   allow, ask and unmatched rules below do not constrain this script',
							]
						: ['Permissions']),
					...policy.lines.map((l) => `  ${l}`),
					...(job.runKind && job.runKind !== 'agent' && job.script
						? [
								job.runKind === 'script' ? 'Script' : 'Wake-gate script',
								...job.script.body.split('\n').map((l) => `  ${l}`),
							]
						: []),
					...(job.childProviders?.length
						? [`Helpers     may also use ${job.childProviders.join(', ')}`]
						: []),
					...(job.gate
						? [
								...gateLines(job.gate),
								...(state.counters.skips
									? [
											`Skipped     ${state.counters.skips} run${state.counters.skips === 1 ? '' : 's'} so far; the gate said not to run${state.counters.gateStartFailures ? `, and it could not start the last ${state.counters.gateStartFailures} in a row` : ''}`,
										]
									: []),
							]
						: []),
					...(job.prompt.trim() ? ['Prompt', ...job.prompt.split('\n').map((l) => `  ${l}`)] : []),
					'Recent',
					...(history.length === 0
						? ['  nothing yet']
						: history.map((r) => `  ${describeRecord(r, tz)}`)),
				].join('\n'),
			),
		)
		return EXIT_OK
	} catch (error) {
		ctx.formatter.error({
			message: visibleScheduleMessage(error instanceof Error ? error.message : String(error)),
		})
		return 1
	}
}

export async function historyCommand(
	ctx: CommandContext,
	argv: readonly string[],
): Promise<number> {
	const args = parseArgs(argv, ['home', 'json!', 'limit'])
	if (rejectExtraArguments(ctx, args, 1)) return EXIT_USAGE
	if (args.unknown.length > 0 || !args.positionals[0]) {
		ctx.formatter.error({
			message: 'usage: namzu schedule history <job> [--limit 20] [--json]',
		})
		return EXIT_USAGE
	}
	const paths = pathsFor(args)
	try {
		const limit = parseCount('--limit', flag(args, 'limit')) ?? 20
		const job = findJob(paths, args.positionals[0])
		const records = foldHistory(readHistory(paths, job.id)).slice(0, limit)
		if (has(args, 'json') || ctx.formatter.name !== 'text') {
			const payload = { v: 1, job: { id: job.id, name: job.name }, records }
			ctx.formatter.print(
				ctx.formatter.name === 'text' ? JSON.stringify(payload, null, 2) : payload,
			)
			return EXIT_OK
		}
		const tz = tzOf(job)
		ctx.formatter.print(
			visibleScheduleMessage(
				records.length === 0
					? `${job.name} has no history yet.`
					: records.map((r) => describeRecord(r, tz)).join('\n'),
			),
		)
		return EXIT_OK
	} catch (error) {
		if (error instanceof ScheduleUsageError) throw error
		ctx.formatter.error({
			message: visibleScheduleMessage(error instanceof Error ? error.message : String(error)),
		})
		return error instanceof JobRequestError ? EXIT_USAGE : 1
	}
}
