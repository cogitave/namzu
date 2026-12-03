/**
 * `namzu schedule say <job> <text>`: tell a job what you want it to know now.
 *
 * While a run of the job works and its job takes messages, the words go to that run, which reads them at its
 * next step (see `fire/run-endpoint.ts`). With no run in progress, or a run that reads no messages, they are
 * left as a note for the next run (see `store/notes.ts`), and the answer says which happened. Neither can
 * change the job: a message steers one run, a note informs the next, and an edit stays the person's own.
 */

import type { CommandContext } from '../../commands/types.js'
import { EXIT_OK, EXIT_USAGE } from '../../exit-codes.js'
import { runsInsideSession } from '../../integrations/peers/process-ancestry.js'
import {
	type SessionSendReceipt,
	liveRunRecords,
	sendToSession,
} from '../../integrations/peers/send-person.js'
import { readIdentity } from '../../integrations/state/identity.js'
import { CLI_VERSION } from '../../version.js'
import { appendHistory } from '../store/history.js'
import { findJob } from '../store/jobs.js'
import { ScheduleNoteError, addNote } from '../store/notes.js'
import { readState } from '../store/state.js'
import { visibleScheduleMessage } from '../visible-source.js'
import { parseArgs, pathsFor } from './args.js'

const USAGE = 'usage: namzu schedule say <job> <text>'
/** How long the command waits for the run to take the message into a step. */
const SAY_WAIT_SECONDS = 10

export interface SayDependencies {
	readonly send?: typeof sendToSession
	readonly env?: NodeJS.ProcessEnv
	/** Test seam: how long to wait for "taken". Absent: a real timer of {@link SAY_WAIT_SECONDS}. */
	readonly window?: Promise<void>
	readonly parentPid?: (pid: number) => number | undefined
	/** Test seam: whether this command runs inside a Namzu session. */
	readonly inside?: () => boolean
}

export async function sayCommand(
	ctx: CommandContext,
	argv: readonly string[],
	deps: SayDependencies = {},
): Promise<number> {
	const args = parseArgs(argv, ['home'])
	if (args.unknown.length > 0) {
		ctx.formatter.error({ message: `unknown option: ${args.unknown.join(', ')}\n${USAGE}` })
		return EXIT_USAGE
	}
	const [ref, ...words] = args.positionals
	const text = words.join(' ')
	if (!ref || text.trim() === '') {
		ctx.formatter.error({ message: USAGE })
		return EXIT_USAGE
	}
	// The words are the person's. A command a session started (a tool, a hook, an agent) is not the person,
	// even when it cleared its own environment: the processes above it are looked at too.
	if ((deps.inside ?? (() => runsInsideSession(deps.env ?? process.env)))()) {
		ctx.formatter.error({
			message:
				'This command was started by a Namzu session. A message to a job comes from a person at their own terminal. Nothing was sent.',
		})
		return 1
	}
	const paths = pathsFor(args)
	try {
		const job = findJob(paths, ref)
		const active = readState(paths, job.id).activeRun
		const reads = job.steering !== undefined && job.steering !== 'off'
		const live = active ? liveRunRecords({ home: paths.home }, { by: 'job', value: job.name }) : []
		if (active && reads && live.length > 0) {
			const identity = readIdentity(paths.home)
			if (!identity) throw new ScheduleNoteError('this home has no identity yet')
			let timer: NodeJS.Timeout | undefined
			const window =
				deps.window ??
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, SAY_WAIT_SECONDS * 1000)
				})
			let receipt: SessionSendReceipt
			try {
				receipt = await (deps.send ?? sendToSession)({
					home: paths.home,
					tenantId: identity.tenantId,
					cwd: process.cwd(),
					version: CLI_VERSION,
					session: `run:${active.runId}`,
					message: text,
					window,
					...(deps.env ? { env: deps.env } : {}),
					...(deps.parentPid ? { parentPid: deps.parentPid } : {}),
				})
			} finally {
				if (timer) clearTimeout(timer)
			}
			if (receipt.status === 'delivered' || receipt.status === 'accepted') {
				ctx.formatter.print({
					text: visibleScheduleMessage(
						receipt.status === 'delivered'
							? `${job.name}: the run took your message into its next step.`
							: `${job.name}: queued; the run reads it at its next step.`,
					),
					name: job.name,
					status: receipt.status,
				})
				return EXIT_OK
			}
			// The run answered, but not with a yes. If it is the finishing case it already kept a note.
			ctx.formatter.error({ message: visibleScheduleMessage(`${job.name}: ${receipt.reason}`) })
			return 1
		}
		// No run to tell: leave it for the next one.
		if (job.state === 'completed' || job.state === 'expired')
			throw new ScheduleNoteError(`${job.name} is ${job.state} and will not run again`)
		const note = addNote(paths, job.id, text, { surface: 'cli' })
		appendHistory(paths, job.id, {
			v: 1,
			kind: 'job',
			at: note.at,
			action: 'note-added',
			by: 'cli',
			detail: `note ${note.id}, ${Buffer.byteLength(note.text, 'utf8')} bytes, from say`,
		})
		const why = !active
			? 'No run is in progress'
			: !reads
				? `The run in progress reads no messages (turn it on with namzu schedule edit ${job.name} --messages person)`
				: 'The run in progress is not reading messages'
		ctx.formatter.print({
			text: visibleScheduleMessage(
				`${why}; saved as note ${note.id} for the next run of ${job.name}.`,
			),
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
