/**
 * Staged edits: `namzu schedule edit <job> ... --pending` while a run is in
 * progress, and `namzu schedule pending show|apply|drop <job>`.
 *
 * Staging only stores what the person typed (see `store/pending-edit.ts`).
 * Applying hands it to the ordinary edit path, which builds the job again and
 * asks for the ordinary confirmation on the terminal, so nothing here is a
 * second way to change a job. An edit that no longer applies cleanly is
 * dropped with a message.
 */

import { resolve } from 'node:path'
import type { CommandContext } from '../../commands/types.js'
import { EXIT_OK, EXIT_USAGE } from '../../exit-codes.js'
import type { SchedulePaths } from '../paths.js'
import { appendHistory } from '../store/history.js'
import { findJob } from '../store/jobs.js'
import {
	type PendingEdit,
	clearPendingEdit,
	readPendingEdit,
	writePendingEdit,
} from '../store/pending-edit.js'
import { readState } from '../store/state.js'
import type { ScheduleJob } from '../types.js'
import { visibleScheduleMessage } from '../visible-source.js'
import { type ParsedArgs, interactive, parseArgs, pathsFor, rejectExtraArguments } from './args.js'

/** Flags whose value is a file or folder: made absolute when staged, so they mean the same later. */
const PATH_FLAGS = new Set(['prompt-file', 'script-file', 'gate-file', 'folder', 'add-dir'])
const PERMISSION_PRESETS = new Set(['read-only', 'edit-in-folder'])
/** Flags that say where the scheduler lives, not what to change. */
const NOT_STAGED = new Set(['home', 'pending', 'yes'])

/** How often the wait for a run to end looks again. */
const WAIT_POLL_MS = 2_000

export type EditRunner = (ctx: CommandContext, argv: readonly string[]) => Promise<number>

export interface PendingDeps {
	readonly sleep?: (ms: number) => Promise<void>
}

/** The edit's flags as `namzu schedule edit` takes them again, paths made absolute. */
export function stagedArgv(args: ParsedArgs, booleans: ReadonlySet<string>): string[] {
	const out: string[] = []
	for (const [name, values] of args.flags) {
		if (NOT_STAGED.has(name)) continue
		if (booleans.has(name)) {
			out.push(`--${name}`)
			continue
		}
		for (const value of values) {
			const absolute =
				PATH_FLAGS.has(name) || (name === 'permissions' && !PERMISSION_PRESETS.has(value))
					? resolve(value)
					: value
			out.push(`--${name}`, absolute)
		}
	}
	return out
}

/** Store the edit typed with `--pending`, then (on a terminal) wait for the run and ask. */
export async function stageEdit(
	ctx: CommandContext,
	paths: SchedulePaths,
	job: ScheduleJob,
	args: ParsedArgs,
	now: Date,
	edit: EditRunner,
	booleans: ReadonlySet<string>,
	deps: PendingDeps = {},
): Promise<number> {
	const argv = stagedArgv(args, booleans)
	if (argv.length === 0) {
		ctx.formatter.error({ message: 'nothing to stage: give the changes, e.g. --when "every 2h"' })
		return EXIT_USAGE
	}
	const staged = writePendingEdit(paths, {
		jobId: job.id,
		baseRevision: job.revision,
		argv,
		at: now.toISOString(),
		surface: 'cli',
	})
	appendHistory(paths, job.id, {
		v: 1,
		kind: 'job',
		at: now.toISOString(),
		action: 'edit-staged',
		by: 'cli',
		detail: `staged on revision ${job.revision} while a run was in progress`,
	})
	if (!interactive()) {
		ctx.formatter.print({
			text: `Staged the edit to ${job.name}. When the run ends, confirm it with: namzu schedule pending apply ${job.name}`,
			id: job.id,
			staged: true,
		})
		return EXIT_OK
	}
	ctx.formatter.info(
		`Staged the edit to ${job.name}. Waiting for the run to end, then asking you to confirm it (Ctrl-C leaves it staged; apply it later with namzu schedule pending apply ${job.name}).`,
	)
	return applyPending(ctx, paths, job.id, staged, edit, { wait: true }, deps)
}

async function untilRunEnds(
	paths: SchedulePaths,
	jobId: string,
	sleep: (ms: number) => Promise<void>,
): Promise<void> {
	while (readState(paths, jobId).activeRun) await sleep(WAIT_POLL_MS)
}

function drop(
	paths: SchedulePaths,
	job: { id: string; name: string },
	why: string,
	action: 'edit-staged-dropped' | 'edit-staged-applied' = 'edit-staged-dropped',
): void {
	clearPendingEdit(paths, job.id)
	appendHistory(paths, job.id, {
		v: 1,
		kind: 'job',
		at: new Date().toISOString(),
		action,
		by: 'cli',
		detail: why,
	})
}

/**
 * Apply a staged edit now: wait for the run when asked, check the job is as it
 * was when the edit was typed, then run the ordinary edit with its ordinary
 * confirmation. Whatever the answer, the staged copy is gone afterwards.
 */
export async function applyPending(
	ctx: CommandContext,
	paths: SchedulePaths,
	jobId: string,
	staged: PendingEdit,
	edit: EditRunner,
	options: { readonly wait: boolean },
	deps: PendingDeps = {},
): Promise<number> {
	if (options.wait)
		await untilRunEnds(paths, jobId, deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))
	const job = findJob(paths, jobId)
	if (readState(paths, jobId).activeRun) {
		ctx.formatter.error({
			message: `${job.name} still has a run in progress; apply the staged edit when it ends`,
		})
		return 1
	}
	if (job.revision !== staged.baseRevision) {
		const why = `the job was edited since (revision ${staged.baseRevision} to ${job.revision}), so the staged edit no longer applies`
		drop(paths, job, why)
		ctx.formatter.error({ message: `The staged edit to ${job.name} was dropped: ${why}.` })
		return 1
	}
	const code = await edit(ctx, [job.name, ...staged.argv, '--home', paths.home])
	if (code === EXIT_OK) {
		drop(paths, job, 'confirmed and applied after the run ended', 'edit-staged-applied')
		return EXIT_OK
	}
	drop(paths, job, 'did not apply cleanly or was not confirmed')
	ctx.formatter.error({
		message: `The staged edit to ${job.name} was dropped. Type the edit again when you want it.`,
	})
	return code
}

export async function pendingCommand(
	ctx: CommandContext,
	argv: readonly string[],
	edit: EditRunner,
	deps: PendingDeps = {},
): Promise<number> {
	const args = parseArgs(argv, ['home', 'wait!'])
	if (rejectExtraArguments(ctx, args, 2)) return EXIT_USAGE
	const [verb, ref] = args.positionals
	if (args.unknown.length > 0 || !ref || !['show', 'apply', 'drop'].includes(verb ?? '')) {
		ctx.formatter.error({
			message: 'usage: namzu schedule pending show|apply|drop <job> [--wait]',
		})
		return EXIT_USAGE
	}
	const paths = pathsFor(args)
	try {
		const job = findJob(paths, ref)
		const staged = readPendingEdit(paths, job.id)
		if (!staged) {
			ctx.formatter.info(`${job.name} has no staged edit.`)
			return verb === 'show' ? EXIT_OK : 1
		}
		if (verb === 'show') {
			ctx.formatter.print(
				visibleScheduleMessage(
					[
						`Staged edit to ${job.name}, typed ${staged.at} on revision ${staged.baseRevision}${staged.baseRevision === job.revision ? '' : ` (the job is now at ${job.revision}, so it no longer applies)`}:`,
						`  namzu schedule edit ${job.name} ${staged.argv.join(' ')}`,
					].join('\n'),
				),
			)
			return EXIT_OK
		}
		if (verb === 'drop') {
			drop(paths, job, 'dropped by the person')
			ctx.formatter.print({ text: `Dropped the staged edit to ${job.name}.` })
			return EXIT_OK
		}
		return await applyPending(
			ctx,
			paths,
			job.id,
			staged,
			edit,
			{ wait: args.flags.has('wait') },
			deps,
		)
	} catch (error) {
		ctx.formatter.error({
			message: visibleScheduleMessage(error instanceof Error ? error.message : String(error)),
		})
		return 1
	}
}
