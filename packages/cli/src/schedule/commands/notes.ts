/**
 * `namzu schedule note <job> <text>` and its list and remove forms: leave
 * information for a job's next run. A note is scheduler-owned state beside the
 * job (see `store/notes.ts`): it needs no confirmation because it cannot
 * change the prompt, the permissions, the script or the limits, and the run
 * that reads it is told so.
 */

import type { CommandContext } from '../../commands/types.js'
import { EXIT_OK, EXIT_USAGE } from '../../exit-codes.js'
import { sanitizeLine } from '../../integrations/notifications/desktop/sanitize.js'
import { appendHistory } from '../store/history.js'
import { findJob } from '../store/jobs.js'
import {
	MAX_NOTES,
	MAX_NOTE_BYTES,
	ScheduleNoteError,
	addNote,
	readNotes,
	removeNote,
} from '../store/notes.js'
import { readState } from '../store/state.js'
import { visibleScheduleMessage } from '../visible-source.js'
import { has, parseArgs, pathsFor, rejectExtraArguments } from './args.js'

const USAGE = [
	'usage: namzu schedule note <job> <text> [--sticky]',
	'       namzu schedule note list <job> [--json]',
	'       namzu schedule note remove <job> <id>',
].join('\n')

export async function noteCommand(ctx: CommandContext, argv: readonly string[]): Promise<number> {
	const args = parseArgs(argv, ['home', 'sticky!', 'json!'])
	if (args.unknown.length > 0) {
		ctx.formatter.error({ message: `unknown option: ${args.unknown.join(', ')}\n${USAGE}` })
		return EXIT_USAGE
	}
	const [first, ...rest] = args.positionals
	if (
		(first === 'list' || first === 'remove') &&
		rejectExtraArguments(ctx, args, first === 'list' ? 2 : 3)
	)
		return EXIT_USAGE
	// `note list <job>` and `note remove <job> <id>` are the keyword forms; a job that is itself
	// named `list` or `remove` is noted with `note add <job> <text>`.
	let verb: 'add' | 'list' | 'remove' = 'add'
	let words = args.positionals
	if (first === 'list') {
		verb = 'list'
		words = rest
	} else if (first === 'remove') {
		verb = 'remove'
		words = rest
	} else if (first === 'add') {
		words = rest
	}
	const [ref, ...tail] = words
	if (!ref || (verb !== 'list' && tail.length === 0)) {
		ctx.formatter.error({ message: USAGE })
		return EXIT_USAGE
	}
	const paths = pathsFor(args)
	try {
		const job = findJob(paths, ref)
		if (verb === 'list') {
			const notes = readNotes(paths, job.id)
			if (has(args, 'json') || ctx.formatter.name !== 'text') {
				const payload = { v: 1, job: { id: job.id, name: job.name }, notes }
				ctx.formatter.print(
					ctx.formatter.name === 'text' ? JSON.stringify(payload, null, 2) : payload,
				)
				return EXIT_OK
			}
			ctx.formatter.print(
				visibleScheduleMessage(
					notes.length === 0
						? `${job.name} has no notes waiting.`
						: [
								`${job.name}: ${notes.length} note${notes.length === 1 ? '' : 's'} for the next run`,
								...notes.map(
									(n) =>
										`  ${n.id}  ${n.at}  from ${n.surface}${n.sticky ? '  sticky' : ''}\n      ${sanitizeLine(n.text, 400)}`,
								),
							].join('\n'),
				),
			)
			return EXIT_OK
		}
		if (verb === 'remove') {
			const removed = removeNote(paths, job.id, tail[0] as string)
			if (!removed) {
				ctx.formatter.error({ message: `${job.name} has no note "${tail[0]}"` })
				return 1
			}
			appendHistory(paths, job.id, {
				v: 1,
				kind: 'job',
				at: new Date().toISOString(),
				action: 'note-removed',
				by: 'cli',
				detail: `note ${removed.id}`,
			})
			ctx.formatter.print({ text: `Removed note ${removed.id} from ${job.name}.`, id: removed.id })
			return EXIT_OK
		}
		if (job.state === 'completed' || job.state === 'expired')
			throw new ScheduleNoteError(`${job.name} is ${job.state} and will not run again`)
		const note = addNote(paths, job.id, tail.join(' '), {
			surface: 'cli',
			sticky: has(args, 'sticky'),
		})
		appendHistory(paths, job.id, {
			v: 1,
			kind: 'job',
			at: note.at,
			action: 'note-added',
			by: 'cli',
			detail: `note ${note.id}, ${Buffer.byteLength(note.text, 'utf8')} bytes${note.sticky ? ', sticky' : ''}`,
		})
		const running = readState(paths, job.id).activeRun !== undefined
		ctx.formatter.print({
			text: `Left note ${note.id} for the next run of ${job.name}${note.sticky ? ' (kept for every run until removed)' : ''}.${running ? ' A run is in progress now; it started before this note, so the next one reads it.' : ''}`,
			id: note.id,
			name: job.name,
		})
		return EXIT_OK
	} catch (error) {
		ctx.formatter.error({
			message: visibleScheduleMessage(error instanceof Error ? error.message : String(error)),
		})
		return error instanceof ScheduleNoteError ? EXIT_USAGE : 1
	}
}

/** For help text: the bounds, said once. */
export const NOTE_LIMITS = `${MAX_NOTES} notes of at most ${MAX_NOTE_BYTES / 1024} KiB each`
