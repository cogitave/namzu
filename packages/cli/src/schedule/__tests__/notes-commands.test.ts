/**
 * `namzu schedule note ...`, `edit --pending` and `pending show|apply|drop`.
 * The waiting for a run to end is a held step: the test's own sleeper ends the
 * run, so no real time decides anything.
 */

import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetCliLoggerForTests } from '../../logging.js'
import { editCommand } from '../commands/add.js'
import { noteCommand } from '../commands/notes.js'
import { type EditRunner, applyPending, pendingCommand, stagedArgv } from '../commands/pending.js'
import { readHistory } from '../store/history.js'
import { findJob, updateJob } from '../store/jobs.js'
import { addNote, readNotes } from '../store/notes.js'
import { readPendingEdit, writePendingEdit } from '../store/pending-edit.js'
import { emptyState, readState, writeState } from '../store/state.js'
import type { ScheduleJob } from '../types.js'
import { type Sandbox, confirmedJob, recordingContext, sandbox } from './fixtures.js'

let sb: Sandbox
beforeEach(() => {
	sb = sandbox()
})
afterEach(() => {
	__resetCliLoggerForTests()
	sb.cleanup()
})

const actions = (jobId: string) =>
	readHistory(sb.paths, jobId).flatMap((r) => (r.kind === 'job' ? [r.action] : []))

function startRun(job: ScheduleJob): void {
	writeState(sb.paths, {
		...emptyState(job.id),
		activeRun: {
			runId: 'r1',
			key: '1',
			trigger: 'scheduled',
			startedAt: new Date().toISOString(),
			daemonEpoch: 'test',
			status: 'running',
		},
	})
}
const endRun = (job: ScheduleJob) => writeState(sb.paths, emptyState(job.id))

describe('namzu schedule note', () => {
	it('leaves a note with `note <job> <text>`, joins the words, and records note-added from the terminal', async () => {
		const job = confirmedJob(sb)
		const ctx = recordingContext()
		expect(
			await noteCommand(ctx, [job.name, 'Use', 'the', 'staging', 'bucket', '--home', sb.home]),
		).toBe(0)
		const [note] = readNotes(sb.paths, job.id)
		expect(note).toMatchObject({ text: 'Use the staging bucket', surface: 'cli', sticky: false })
		expect(JSON.stringify(ctx.out.printed)).toContain('Left note')
		const added = readHistory(sb.paths, job.id).find(
			(r) => r.kind === 'job' && r.action === 'note-added',
		)
		expect(added).toMatchObject({ by: 'cli' })
		// Not a change to the job.
		expect(findJob(sb.paths, job.name).revision).toBe(job.revision)
	})

	it('--sticky keeps it, and `note add` names a job called list', async () => {
		const job = confirmedJob(sb, { name: 'list' })
		await noteCommand(recordingContext(), ['add', 'list', 'text', '--sticky', '--home', sb.home])
		expect(readNotes(sb.paths, job.id)).toMatchObject([{ text: 'text', sticky: true }])
	})

	it('says when a run is in progress that the next run reads it', async () => {
		const job = confirmedJob(sb)
		startRun(job)
		const ctx = recordingContext()
		await noteCommand(ctx, [job.name, 'x', '--home', sb.home])
		expect(JSON.stringify(ctx.out.printed)).toContain('A run is in progress now')
	})

	it('lists with `note list <job>` and as JSON, and removes with `note remove <job> <id>`', async () => {
		const job = confirmedJob(sb)
		const note = addNote(sb.paths, job.id, 'keep this in mind', { surface: 'tui' })
		const listed = recordingContext()
		expect(await noteCommand(listed, ['list', job.name, '--home', sb.home])).toBe(0)
		expect(JSON.stringify(listed.out.printed)).toContain('keep this in mind')
		const json = recordingContext()
		await noteCommand(json, ['list', job.name, '--json', '--home', sb.home])
		expect(JSON.parse(String(json.out.printed[0])).notes[0].id).toBe(note.id)
		expect(
			await noteCommand(recordingContext(), ['remove', job.name, 'zzzz', '--home', sb.home]),
		).toBe(1)
		expect(
			await noteCommand(recordingContext(), ['remove', job.name, note.id, '--home', sb.home]),
		).toBe(0)
		expect(readNotes(sb.paths, job.id)).toEqual([])
		expect(actions(job.id)).toContain('note-removed')
	})

	it('refuses a ninth note, an oversized one, a job that will not run again and a missing text', async () => {
		const job = confirmedJob(sb)
		for (let i = 0; i < 8; i++) addNote(sb.paths, job.id, `n${i}`, { surface: 'cli' })
		const full = recordingContext()
		expect(await noteCommand(full, [job.name, 'ninth', '--home', sb.home])).toBe(64)
		expect(full.out.errors[0]).toContain('remove one first')
		const big = recordingContext()
		expect(await noteCommand(big, [job.name, 'x'.repeat(3000), '--home', sb.home])).toBe(64)
		const none = recordingContext()
		expect(await noteCommand(none, [job.name, '--home', sb.home])).toBe(64)
		expect(none.out.errors[0]).toContain('usage: namzu schedule note')
		updateJob(sb.paths, job.id, job.revision, (j) => ({ ...j, state: 'completed' }))
		const done = recordingContext()
		expect(await noteCommand(done, [job.name, 'late', '--home', sb.home])).toBe(64)
		expect(done.out.errors[0]).toContain('will not run again')
		expect(readNotes(sb.paths, job.id)).toHaveLength(8)
	})
})

describe('namzu schedule edit --pending', () => {
	it('stores the edit while a run is in progress and leaves the job as it was', async () => {
		const job = confirmedJob(sb)
		startRun(job)
		const ctx = recordingContext()
		const code = await editCommand(ctx, [
			job.name,
			'--when',
			'every 2h',
			'--pending',
			'--home',
			sb.home,
		])
		expect(code).toBe(0)
		expect(readPendingEdit(sb.paths, job.id)).toMatchObject({
			baseRevision: job.revision,
			argv: ['--when', 'every 2h'],
		})
		expect(findJob(sb.paths, job.name)).toEqual(job)
		expect(actions(job.id)).toContain('edit-staged')
		expect(JSON.stringify(ctx.out.printed)).toContain('namzu schedule pending apply')
	})

	it('refuses when no run is in progress: edit it now', async () => {
		const job = confirmedJob(sb)
		const ctx = recordingContext()
		expect(
			await editCommand(ctx, [job.name, '--when', 'every 2h', '--pending', '--home', sb.home]),
		).toBe(64)
		expect(ctx.out.errors[0]).toContain('no run in progress')
		expect(readPendingEdit(sb.paths, job.id)).toBeUndefined()
	})

	it('refuses a request that would not build, and a staged edit with nothing in it', async () => {
		const job = confirmedJob(sb)
		startRun(job)
		const bad = recordingContext()
		expect(
			await editCommand(bad, [job.name, '--when', 'not a time', '--pending', '--home', sb.home]),
		).not.toBe(0)
		expect(readPendingEdit(sb.paths, job.id)).toBeUndefined()
		const empty = recordingContext()
		expect(await editCommand(empty, [job.name, '--pending', '--home', sb.home])).toBe(64)
		expect(empty.out.errors[0]).toContain('nothing to stage')
	})

	it('keeps what was typed but makes file paths absolute and leaves out where the scheduler lives', () => {
		const argv = stagedArgv(
			{
				positionals: ['nightly'],
				flags: new Map([
					['prompt-file', ['p.md']],
					['permissions', ['read-only']],
					['home', ['/h']],
					['pending', ['true']],
					['yes', ['true']],
					['no-gate', ['true']],
					['notify-finished', ['true']],
				]),
				unknown: [],
			},
			new Set(['pending', 'yes', 'no-gate']),
		)
		expect(argv).toEqual([
			'--prompt-file',
			resolve('p.md'),
			'--permissions',
			'read-only',
			'--no-gate',
			'--notify-finished',
			'true',
		])
	})
})

describe('applying a staged edit', () => {
	const confirmingEdit: EditRunner = (ctx, argv) => editCommand(ctx, [...argv, '--yes'])

	function stage(job: ScheduleJob, argv: string[] = ['--when', 'every 2h']) {
		return writePendingEdit(sb.paths, {
			jobId: job.id,
			baseRevision: job.revision,
			argv,
			at: new Date().toISOString(),
			surface: 'cli',
		})
	}

	it('waits for the run to end, then runs the ordinary edit once and clears the staged copy', async () => {
		const job = confirmedJob(sb)
		startRun(job)
		const staged = stage(job)
		const sleep = vi.fn(async () => endRun(job))
		const edit = vi.fn(confirmingEdit)
		const ctx = recordingContext()
		const code = await applyPending(ctx, sb.paths, job.id, staged, edit, { wait: true }, { sleep })
		expect(code).toBe(0)
		expect(sleep).toHaveBeenCalledTimes(1)
		expect(edit).toHaveBeenCalledTimes(1)
		expect(edit.mock.calls[0]?.[1]).toEqual([job.name, '--when', 'every 2h', '--home', sb.home])
		const after = findJob(sb.paths, job.name)
		expect(after.revision).toBe(job.revision + 1)
		expect(after.schedule).not.toEqual(job.schedule)
		expect(readPendingEdit(sb.paths, job.id)).toBeUndefined()
		expect(actions(job.id)).toEqual(expect.arrayContaining(['edited', 'edit-staged-applied']))
	})

	it('is dropped with a message, and never applied, when the job was edited in the meantime', async () => {
		const job = confirmedJob(sb)
		const staged = stage(job)
		updateJob(sb.paths, job.id, job.revision, (j) => ({ ...j, prompt: 'Someone else changed it.' }))
		const edit = vi.fn(confirmingEdit)
		const ctx = recordingContext()
		expect(await applyPending(ctx, sb.paths, job.id, staged, edit, { wait: false })).toBe(1)
		expect(edit).not.toHaveBeenCalled()
		expect(ctx.out.errors[0]).toContain('was dropped')
		expect(ctx.out.errors[0]).toContain('no longer applies')
		expect(readPendingEdit(sb.paths, job.id)).toBeUndefined()
		expect(findJob(sb.paths, job.name).prompt).toBe('Someone else changed it.')
		expect(actions(job.id)).toContain('edit-staged-dropped')
	})

	it('is dropped when the ordinary edit refuses it or the person says no', async () => {
		const job = confirmedJob(sb)
		const staged = stage(job, ['--when', 'not a time'])
		const ctx = recordingContext()
		const code = await applyPending(ctx, sb.paths, job.id, staged, confirmingEdit, { wait: false })
		expect(code).not.toBe(0)
		expect(ctx.out.errors.join('\n')).toContain('was dropped')
		expect(readPendingEdit(sb.paths, job.id)).toBeUndefined()
		expect(findJob(sb.paths, job.name)).toEqual(job)
	})

	it('without --wait, a run still in progress leaves the staged edit where it is', async () => {
		const job = confirmedJob(sb)
		startRun(job)
		const staged = stage(job)
		const edit = vi.fn(confirmingEdit)
		const ctx = recordingContext()
		expect(await applyPending(ctx, sb.paths, job.id, staged, edit, { wait: false })).toBe(1)
		expect(edit).not.toHaveBeenCalled()
		expect(readPendingEdit(sb.paths, job.id)).toEqual(staged)
		expect(readState(sb.paths, job.id).activeRun).toBeDefined()
	})

	it('pending show prints it, pending drop throws it away, anything else is a usage error', async () => {
		const job = confirmedJob(sb)
		stage(job)
		const shown = recordingContext()
		expect(await pendingCommand(shown, ['show', job.name, '--home', sb.home], confirmingEdit)).toBe(
			0,
		)
		expect(JSON.stringify(shown.out.printed)).toContain(
			`namzu schedule edit ${job.name} --when every 2h`,
		)
		expect(
			await pendingCommand(
				recordingContext(),
				['drop', job.name, '--home', sb.home],
				confirmingEdit,
			),
		).toBe(0)
		expect(readPendingEdit(sb.paths, job.id)).toBeUndefined()
		const none = recordingContext()
		expect(await pendingCommand(none, ['apply', job.name, '--home', sb.home], confirmingEdit)).toBe(
			1,
		)
		expect(none.out.info.join('\n')).toContain('has no staged edit')
		expect(await pendingCommand(recordingContext(), ['frobnicate', job.name], confirmingEdit)).toBe(
			64,
		)
	})
})
