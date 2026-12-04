/**
 * What waits for a job's next run, in words: the notes a person left and an
 * edit staged while a run was in progress, and the changes its own runs proposed. One place, so `namzu schedule show`
 * and the TUI say the same thing.
 */

import { sanitizeLine } from '../integrations/notifications/desktop/sanitize.js'
import type { SchedulePaths } from './paths.js'
import { readJob } from './store/jobs.js'
import { readNotes } from './store/notes.js'
import { readPendingEdit } from './store/pending-edit.js'
import { isOpen, readProposals } from './store/proposals.js'

const SURFACE_WORDS = {
	cli: 'terminal',
	tui: 'terminal app',
	desktop: 'desktop app',
	tool: 'assistant',
	run: 'a scheduled run',
}

export function pendingLines(paths: SchedulePaths, jobId: string, jobName: string): string[] {
	const notes = readNotes(paths, jobId)
	const edit = readPendingEdit(paths, jobId)
	const revision = readJob(paths, jobId)?.revision
	const proposals =
		revision === undefined ? [] : readProposals(paths, jobId).filter((p) => isOpen(p, revision))
	return [
		...(proposals.length > 0
			? [
					`Proposals   ${proposals.length} from its own runs, waiting for you (nothing has changed): namzu schedule proposal show ${jobName}`,
				]
			: []),
		...(notes.length > 0
			? [
					`Notes       ${notes.length} waiting for the next run (shown to it as information; they grant nothing)`,
					...notes.map(
						(n) =>
							`  ${n.id}${n.sticky ? ' (sticky)' : ''} from the ${SURFACE_WORDS[n.surface]}: ${sanitizeLine(n.text, 160)}`,
					),
				]
			: []),
		...(edit
			? [
					`Staged edit ${edit.argv.length} word${edit.argv.length === 1 ? '' : 's'} saved while a run was in progress; it asks for your confirmation once the run ends: namzu schedule pending apply ${jobName}`,
				]
			: []),
	]
}
