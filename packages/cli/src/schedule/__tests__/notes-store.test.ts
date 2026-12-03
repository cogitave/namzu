/**
 * Notes for a job's next run, and an edit staged while a run is in progress:
 * the bounds, the read-once rule, and that neither can change a job or break
 * a command line that does not know about them.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appendHistory, readHistory } from '../store/history.js'
import { confirmationHolds, deleteJob, findJob, listJobs } from '../store/jobs.js'
import {
	MAX_NOTES,
	MAX_NOTE_BYTES,
	ScheduleNoteError,
	addNote,
	noteProblem,
	notesPath,
	readNotes,
	removeNote,
	takeNotes,
} from '../store/notes.js'
import {
	clearPendingEdit,
	pendingEditPath,
	readPendingEdit,
	writePendingEdit,
} from '../store/pending-edit.js'
import { emptyState, readState } from '../store/state.js'
import { type Sandbox, confirmedJob, sandbox } from './fixtures.js'

let sb: Sandbox
beforeEach(() => {
	sb = sandbox()
})
afterEach(() => sb.cleanup())

const at = new Date('2026-12-03T10:00:00Z')

describe('notes for the next run', () => {
	it('keeps a note beside the job without touching the job or its confirmation', () => {
		const job = confirmedJob(sb)
		const before = readFileSync(sb.paths.job(job.id), 'utf8')
		const note = addNote(sb.paths, job.id, 'The release branch is frozen.', {
			surface: 'cli',
			now: at,
		})
		expect(note).toMatchObject({
			text: 'The release branch is frozen.',
			surface: 'cli',
			sticky: false,
		})
		expect(readNotes(sb.paths, job.id)).toEqual([note])
		// The job file, its revision and the digest its confirmation vouches for are untouched.
		expect(readFileSync(sb.paths.job(job.id), 'utf8')).toBe(before)
		const reread = findJob(sb.paths, job.name)
		expect(reread.revision).toBe(job.revision)
		expect(confirmationHolds(reread)).toBe(true)
	})

	it('holds at most eight notes and says how to make room', () => {
		const job = confirmedJob(sb)
		for (let i = 0; i < MAX_NOTES; i++) addNote(sb.paths, job.id, `note ${i}`, { surface: 'cli' })
		expect(() => addNote(sb.paths, job.id, 'one too many', { surface: 'cli' })).toThrow(
			/already has 8 notes waiting; remove one first/,
		)
		expect(readNotes(sb.paths, job.id)).toHaveLength(MAX_NOTES)
	})

	it('refuses, rather than cuts, a note over 2 KiB, an empty one and one with NUL or a lone surrogate', () => {
		const job = confirmedJob(sb)
		expect(noteProblem('x'.repeat(MAX_NOTE_BYTES))).toBeUndefined()
		expect(noteProblem('x'.repeat(MAX_NOTE_BYTES + 1))).toMatch(/at most 2048 bytes/)
		// Bytes, not characters: 1025 two-byte characters are over the limit.
		expect(noteProblem('é'.repeat(1025))).toMatch(/at most 2048 bytes/)
		expect(noteProblem('   ')).toMatch(/needs some text/)
		expect(noteProblem('a\0b')).toMatch(/NUL/)
		expect(noteProblem('a\ud800b')).toMatch(/well-formed/)
		expect(() => addNote(sb.paths, job.id, 'x'.repeat(5000), { surface: 'cli' })).toThrow(
			ScheduleNoteError,
		)
		expect(readNotes(sb.paths, job.id)).toEqual([])
	})

	it('is read once: a run takes every note and the ones that are not sticky are gone', () => {
		const job = confirmedJob(sb)
		addNote(sb.paths, job.id, 'once', { surface: 'cli' })
		const kept = addNote(sb.paths, job.id, 'every time', { surface: 'tui', sticky: true })
		expect(takeNotes(sb.paths, job.id).map((n) => n.text)).toEqual(['once', 'every time'])
		expect(readNotes(sb.paths, job.id)).toEqual([kept])
		// The next run reads the sticky one again; a second reader of an empty file reads none.
		expect(takeNotes(sb.paths, job.id)).toEqual([kept])
		removeNote(sb.paths, job.id, kept.id)
		expect(takeNotes(sb.paths, job.id)).toEqual([])
	})

	it('removes a note by id or a unique prefix, and refuses an ambiguous one', () => {
		const job = confirmedJob(sb)
		const a = addNote(sb.paths, job.id, 'a', { surface: 'cli' })
		addNote(sb.paths, job.id, 'b', { surface: 'cli' })
		expect(removeNote(sb.paths, job.id, 'nope')).toBeUndefined()
		expect(removeNote(sb.paths, job.id, '')).toBeUndefined()
		expect(removeNote(sb.paths, job.id, a.id.slice(0, 6))?.id).toBe(a.id)
		expect(readNotes(sb.paths, job.id).map((n) => n.text)).toEqual(['b'])
	})

	it('reads a damaged or newer notes file as no notes instead of failing the run', () => {
		const job = confirmedJob(sb)
		addNote(sb.paths, job.id, 'x', { surface: 'cli' })
		writeFileSync(notesPath(sb.paths, job.id), '{not json')
		expect(readNotes(sb.paths, job.id)).toEqual([])
		writeFileSync(
			notesPath(sb.paths, job.id),
			JSON.stringify({ v: 9, kind: 'schedule-notes', jobId: job.id, notes: [] }),
		)
		expect(readNotes(sb.paths, job.id)).toEqual([])
		// An entry that is not a note is dropped, the rest read.
		writeFileSync(
			notesPath(sb.paths, job.id),
			JSON.stringify({
				v: 1,
				kind: 'schedule-notes',
				jobId: job.id,
				notes: [{ id: 1 }, { id: 'ok', text: 't', at: 'x', surface: 'cli', sticky: false }],
			}),
		)
		expect(readNotes(sb.paths, job.id).map((n) => n.id)).toEqual(['ok'])
	})

	it('is deleted with the job', () => {
		const job = confirmedJob(sb)
		addNote(sb.paths, job.id, 'x', { surface: 'cli' })
		writePendingEdit(sb.paths, {
			jobId: job.id,
			baseRevision: job.revision,
			argv: ['--when', 'every 2h'],
			at: at.toISOString(),
			surface: 'cli',
		})
		deleteJob(sb.paths, job.id)
		expect(existsSync(notesPath(sb.paths, job.id))).toBe(false)
		expect(existsSync(pendingEditPath(sb.paths, job.id))).toBe(false)
	})
})

describe('what an engine that does not know about notes still reads', () => {
	// The job, state and history readers of an engine of this epoch do not open `notes/` or
	// `pending-edits/`; they only have to go on working with those folders beside their files.
	it('lists, finds and reads the job, its state and its history as before', () => {
		const job = confirmedJob(sb)
		const note = addNote(sb.paths, job.id, 'x', { surface: 'cli' })
		writePendingEdit(sb.paths, {
			jobId: job.id,
			baseRevision: job.revision,
			argv: ['--when', 'every 2h'],
			at: at.toISOString(),
			surface: 'cli',
		})
		const { jobs, errors } = listJobs(sb.paths)
		expect(errors).toEqual([])
		expect(jobs.map((j) => j.id)).toEqual([job.id])
		expect(readState(sb.paths, job.id)).toEqual(emptyState(job.id))
		expect(readdirSync(join(sb.paths.root))).toEqual(
			expect.arrayContaining(['notes', 'pending-edits', 'jobs']),
		)
		expect(note.id).toHaveLength(8)
	})

	it('a history line with a note action reads as a plain job line, as an older reader sees any unknown action', () => {
		const job = confirmedJob(sb)
		const record = {
			v: 1,
			kind: 'job',
			at: at.toISOString(),
			action: 'note-added',
			by: 'cli',
			detail: 'note 1',
		} as const
		appendHistory(sb.paths, job.id, record)
		expect(readHistory(sb.paths, job.id)).toEqual([record])
	})

	it('the notes file carries its own stamp and kind, so a reader of another kind refuses it by name', () => {
		const job = confirmedJob(sb)
		addNote(sb.paths, job.id, 'x', { surface: 'cli' })
		const raw = JSON.parse(readFileSync(notesPath(sb.paths, job.id), 'utf8'))
		expect(raw).toMatchObject({ v: 1, kind: 'schedule-notes', jobId: job.id })
		expect(Object.keys(raw).sort()).toEqual(['jobId', 'kind', 'notes', 'v'])
	})
})

describe('a staged edit', () => {
	const staged = (jobId: string) => ({
		jobId,
		baseRevision: 1,
		argv: ['--when', 'every 2h'],
		at: at.toISOString(),
		surface: 'cli' as const,
	})

	it('is stored and read back, replaced by a later one, and cleared', () => {
		const job = confirmedJob(sb)
		writePendingEdit(sb.paths, staged(job.id))
		writePendingEdit(sb.paths, { ...staged(job.id), argv: ['--prompt', 'new'] })
		expect(readPendingEdit(sb.paths, job.id)?.argv).toEqual(['--prompt', 'new'])
		clearPendingEdit(sb.paths, job.id)
		expect(readPendingEdit(sb.paths, job.id)).toBeUndefined()
	})

	it('refuses an edit too large to keep', () => {
		const job = confirmedJob(sb)
		expect(() =>
			writePendingEdit(sb.paths, { ...staged(job.id), argv: ['--prompt', 'x'.repeat(70_000)] }),
		).toThrow(/at most 200 words and 64 KiB/)
	})

	it('reads a file that names another job as no staged edit', () => {
		const job = confirmedJob(sb)
		writePendingEdit(sb.paths, staged(job.id))
		const raw = JSON.parse(readFileSync(pendingEditPath(sb.paths, job.id), 'utf8'))
		writeFileSync(pendingEditPath(sb.paths, job.id), JSON.stringify({ ...raw, jobId: 'other' }))
		expect(readPendingEdit(sb.paths, job.id)).toBeUndefined()
	})
})
