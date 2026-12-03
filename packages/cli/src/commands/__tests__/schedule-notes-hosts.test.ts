/**
 * Notes for a job's next run in the two conversation hosts: the terminal app's
 * and the desktop app's `schedule` tool leaves, lists and removes them with no
 * confirmation (a note cannot change what the job may do), and the desktop
 * host's job answer carries the waiting notes and a staged edit, read-only.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Sandbox, confirmedJob, sandbox } from '../../schedule/__tests__/fixtures.js'
import { readHistory } from '../../schedule/store/history.js'
import { findJob } from '../../schedule/store/jobs.js'
import { MAX_NOTE_BYTES, readNotes } from '../../schedule/store/notes.js'
import { writePendingEdit } from '../../schedule/store/pending-edit.js'
import { createScheduleToolHost } from '../../tui/schedule/tool-host.js'
import { createQuestionRelay } from '../acp-desktop-question.js'
import { desktopScheduleToolHost } from '../desktop-host-schedule-tool.js'
import { createDesktopScheduleMethods } from '../desktop-host-schedule.js'

let sb: Sandbox
beforeEach(() => {
	sb = sandbox()
	vi.stubEnv('NAMZU_HOME', sb.home)
})
afterEach(() => {
	vi.unstubAllEnvs()
	sb.cleanup()
})

const ask = vi.fn(async () => {
	throw new Error('a note must never ask the person')
})
const terminalHost = () =>
	createScheduleToolHost({
		home: () => sb.home,
		cwd: () => sb.project,
		extraRoots: () => [],
		model: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
		config: () => ({}),
		sessionId: () => 'session-a',
		say: () => {},
		ask: ask as never,
	})
const desktopHost = () =>
	desktopScheduleToolHost({
		relay: createQuestionRelay(() => {}),
		sessionId: 'session-a',
		home: () => sb.home,
		cwd: () => sb.project,
		model: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
		config: () => ({}),
		sourceConversation: () => undefined,
	})

describe.each([
	['the terminal app', terminalHost, 'tui'],
	['the desktop app', desktopHost, 'desktop'],
] as const)('a note from %s', (_name, makeHost, surface) => {
	it('is left, listed and removed without asking, and recorded with where it came from', async () => {
		const job = confirmedJob(sb)
		const host = makeHost()
		const added = await host.addNote?.(job.name, 'The release branch is frozen.', { sticky: false })
		expect(added).toMatchObject({ job: job.name, text: 'The release branch is frozen.' })
		expect(readNotes(sb.paths, job.id)).toMatchObject([{ surface: 'tool' }])
		expect((await host.listNotes?.(job.name))?.map((n) => n.id)).toEqual([added?.id])
		const history = readHistory(sb.paths, job.id).filter(
			(r) => r.kind === 'job' && r.action === 'note-added',
		)
		expect(history).toMatchObject([
			{ by: 'tool', detail: expect.stringContaining(`from a ${surface} conversation`) },
		])
		expect(ask).not.toHaveBeenCalled()
		expect((await host.removeNote?.(job.name, added?.id ?? ''))?.id).toBe(added?.id)
		expect(readNotes(sb.paths, job.id)).toEqual([])
		expect(await host.removeNote?.(job.name, 'nope')).toBeUndefined()
		// The job is as it was.
		expect(findJob(sb.paths, job.name)).toEqual(job)
	})

	it('refuses a text over the limit and a job that will not run again', async () => {
		const job = confirmedJob(sb)
		const host = makeHost()
		await expect(
			host.addNote?.(job.name, 'x'.repeat(MAX_NOTE_BYTES + 1), { sticky: false }),
		).rejects.toThrow(/at most 2048 bytes/)
		await expect(host.addNote?.('no-such-job', 'x', { sticky: false })).rejects.toThrow()
	})
})

describe('the desktop host job answer', () => {
	const methods = () =>
		createDesktopScheduleMethods({ pal: () => false, now: () => Date.now() }).methods

	it('carries the waiting notes and a staged edit, and nothing when there are none', async () => {
		const job = confirmedJob(sb)
		const bare = (await methods()['namzu/schedule/job']({ id: job.id })) as unknown as {
			job: Record<string, unknown>
		}
		expect(bare.job.notes).toBeUndefined()
		expect(bare.job.pendingEdit).toBeUndefined()
		await terminalHost().addNote?.(job.name, 'one \u001b[31mred\u001b[0m', { sticky: true })
		writePendingEdit(sb.paths, {
			jobId: job.id,
			baseRevision: job.revision,
			argv: ['--when', 'every 2h'],
			at: '2026-12-03T10:00:00.000Z',
			surface: 'cli',
		})
		const answer = (await methods()['namzu/schedule/job']({ id: job.id })) as unknown as {
			job: { notes: { text: string; sticky: boolean; surface: string }[]; pendingEdit: unknown }
		}
		expect(answer.job.notes).toHaveLength(1)
		expect(answer.job.notes[0]).toMatchObject({ sticky: true, surface: 'tool' })
		expect(answer.job.notes[0]?.text).not.toContain('\u001b')
		expect(answer.job.pendingEdit).toEqual({
			stagedAt: '2026-12-03T10:00:00.000Z',
			baseRevision: job.revision,
			words: 2,
		})
	})
})
