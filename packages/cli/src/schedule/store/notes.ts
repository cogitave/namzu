/**
 * `schedule/notes/<job-id>.json`: what a person left for a job's next run.
 *
 * A note is scheduler-owned state kept beside the job, not in it. It cannot
 * change the prompt, the permissions, the script or the limits, so it sits
 * outside the confirmation digest: adding one does not bump the job's
 * revision, does not hold the job for a new confirmation, and survives an
 * edit. The run that starts next reads the notes as quoted data (see
 * `notes-block.ts`) and a note that is not `sticky` is consumed by that read.
 *
 * The file has its own name so the daemon's whole-state writes never race
 * with a person adding a note; every change here is read, changed and
 * replaced under a short lock on the file itself. An older command line
 * never opens the folder.
 */

import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { FileLockError, lockPathFor, withFileLockSync } from '@namzu/sdk'
import { isWellFormedScriptState } from '../fire/script-report.js'
import type { SchedulePaths } from '../paths.js'
import { readVersioned, writeJsonAtomic } from './atomic.js'

/** The most notes a job keeps waiting. */
export const MAX_NOTES = 8
/**
 * The most notes left by runs a job keeps waiting, so a run cannot fill the shelf and leave no
 * room for the person's own.
 */
export const MAX_RUN_NOTES = 3
/** The most UTF-8 bytes one note may take. */
export const MAX_NOTE_BYTES = 2 * 1024

/**
 * Where a note was left from. A tool call is the person's assistant, at their request. `run` is
 * an earlier scheduled run of the job leaving words for the next one: its own, not the person's.
 */
export type NoteSurface = 'cli' | 'tui' | 'desktop' | 'tool' | 'run'

export interface ScheduleNote {
	readonly id: string
	readonly text: string
	readonly at: string
	readonly surface: NoteSurface
	/** Kept after a run reads it, until the person removes it. */
	readonly sticky: boolean
}

interface StoredNotes {
	readonly v: 1
	readonly kind: 'schedule-notes'
	readonly jobId: string
	readonly notes: readonly ScheduleNote[]
}

export class ScheduleNoteError extends Error {
	override readonly name = 'ScheduleNoteError'
}

const SURFACES: readonly NoteSurface[] = ['cli', 'tui', 'desktop', 'tool', 'run']

/** A private file under the scheduler root; resolving it does not create it. */
export function notesPath(paths: SchedulePaths, jobId: string): string {
	return join(paths.root, 'notes', `${jobId}.json`)
}

function valid(note: unknown): note is ScheduleNote {
	if (typeof note !== 'object' || note === null) return false
	const n = note as Partial<ScheduleNote>
	return (
		typeof n.id === 'string' &&
		typeof n.text === 'string' &&
		typeof n.at === 'string' &&
		typeof n.sticky === 'boolean' &&
		SURFACES.includes(n.surface as NoteSurface)
	)
}

/** The notes waiting for a job, oldest first. A file that cannot be read reads as none. */
export function readNotes(paths: SchedulePaths, jobId: string): ScheduleNote[] {
	try {
		const stored = readVersioned<StoredNotes>(notesPath(paths, jobId), 'schedule-notes', 1)
		return stored && Array.isArray(stored.notes) ? stored.notes.filter(valid) : []
	} catch {
		return []
	}
}

function locked<T>(paths: SchedulePaths, jobId: string, change: () => T): T {
	try {
		return withFileLockSync(lockPathFor(notesPath(paths, jobId)), change, {
			attempts: 100,
			wait: () => {
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
			},
		})
	} catch (error) {
		if (error instanceof FileLockError)
			throw new ScheduleNoteError(
				'the notes for this job are being saved by another namzu process right now; try again in a moment',
			)
		throw error
	}
}

function write(paths: SchedulePaths, jobId: string, notes: readonly ScheduleNote[]): void {
	writeJsonAtomic(notesPath(paths, jobId), {
		v: 1,
		kind: 'schedule-notes',
		jobId,
		notes,
	} satisfies StoredNotes)
}

/** Why a text cannot be a note, or undefined. */
export function noteProblem(text: string): string | undefined {
	if (text.trim() === '') return 'a note needs some text'
	if (text.includes('\0')) return 'a note cannot contain NUL (U+0000)'
	if (!isWellFormedScriptState(text)) return 'a note must be well-formed Unicode'
	const bytes = Buffer.byteLength(text, 'utf8')
	if (bytes > MAX_NOTE_BYTES)
		return `a note is at most ${MAX_NOTE_BYTES} bytes; this one is ${bytes}`
	return undefined
}

export interface AddNoteOptions {
	readonly surface: NoteSurface
	readonly sticky?: boolean
	readonly now?: Date
}

/** Leave a note. Refuses a bad text, and a ninth note while eight are waiting. */
export function addNote(
	paths: SchedulePaths,
	jobId: string,
	text: string,
	options: AddNoteOptions,
): ScheduleNote {
	const problem = noteProblem(text)
	if (problem) throw new ScheduleNoteError(problem)
	return locked(paths, jobId, () => {
		const current = readNotes(paths, jobId)
		if (current.length >= MAX_NOTES)
			throw new ScheduleNoteError(
				`this job already has ${MAX_NOTES} notes waiting; remove one first (namzu schedule note remove <job> <id>)`,
			)
		if (options.surface === 'run') {
			if (options.sticky === true)
				throw new ScheduleNoteError('a note from a run is read once; it cannot be sticky')
			if (current.filter((n) => n.surface === 'run').length >= MAX_RUN_NOTES)
				throw new ScheduleNoteError(
					`this job already has ${MAX_RUN_NOTES} notes from earlier runs waiting; the next run reads them first`,
				)
		}
		const note: ScheduleNote = {
			id: randomBytes(4).toString('hex'),
			text,
			at: (options.now ?? new Date()).toISOString(),
			surface: options.surface,
			sticky: options.sticky === true,
		}
		write(paths, jobId, [...current, note])
		return note
	})
}

/** Remove one note by id (or a unique prefix of it). Returns it, or undefined when none matches. */
export function removeNote(
	paths: SchedulePaths,
	jobId: string,
	ref: string,
): ScheduleNote | undefined {
	return locked(paths, jobId, () => {
		const current = readNotes(paths, jobId)
		const hits = current.filter((n) => ref !== '' && n.id.startsWith(ref))
		if (hits.length > 1)
			throw new ScheduleNoteError(`"${ref}" matches ${hits.length} notes; give more of the id`)
		const hit = hits[0]
		if (!hit) return undefined
		write(
			paths,
			jobId,
			current.filter((n) => n.id !== hit.id),
		)
		return hit
	})
}

/**
 * What a run that starts now reads: every waiting note. The ones that are not
 * sticky are consumed in the same locked step, so two runs never read the
 * same note.
 */
export function takeNotes(paths: SchedulePaths, jobId: string): ScheduleNote[] {
	return locked(paths, jobId, () => {
		const current = readNotes(paths, jobId)
		if (current.length === 0) return []
		const kept = current.filter((n) => n.sticky)
		if (kept.length !== current.length) write(paths, jobId, kept)
		return current
	})
}
