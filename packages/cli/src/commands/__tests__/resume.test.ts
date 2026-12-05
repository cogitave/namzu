/**
 * Resuming a conversation, and — mostly — refusing to.
 *
 * The rule under test: when the named conversation cannot be resumed, this
 * REFUSES and names the cause. It never falls back to a fresh session, and it
 * never resumes with a partial history.
 *
 * Both fallbacks would be invisible from outside. The user asked for a specific
 * conversation, would get something that looks like one, and would find out
 * several turns later having already acted on it. A half-context is the worse
 * of the two: it is not a degraded context, it is a different context that lies
 * about being complete.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { CliSessions } from '../../integrations/sessions/store.js'
import { listRecent, loadResumableConversation } from '../../integrations/sessions/store.js'
import { resolveResume, resolveTuiResume } from '../resume.js'

vi.mock('../../integrations/sessions/store.js', () => ({
	listRecent: vi.fn(),
	loadResumableConversation: vi.fn(),
}))

const sessions = {} as CliSessions
const CWD = '/projects/foo'

function recent(...ids: string[]) {
	vi.mocked(listRecent).mockResolvedValue(
		ids.map((id, i) => ({
			id: id as never,
			title: id,
			// These fixtures predate `/title`, so none of them is named — which
			// is also the state this command has to keep working in.
			named: false,
			updatedAt: `2026-08-0${i + 1}T00:00:00Z`,
			count: 2,
		})),
	)
}

beforeEach(() => {
	vi.clearAllMocks()
})

describe('asking for nothing', () => {
	it('is a fresh turn, not an error', async () => {
		const out = await resolveResume(sessions, { continueLast: false, sessionId: null }, CWD)

		expect(out.kind).toBe('fresh')
	})
})

describe('--continue', () => {
	it('takes the most recent conversation', async () => {
		recent('11de68ce-02f2-49e4-a7e4-7f29355d7aaf', '16209b19-849b-4d93-a8f9-eca83fa41092')
		vi.mocked(loadResumableConversation).mockResolvedValue([
			{ role: 'user', content: 'hi', timestamp: 0 },
		] as never)

		const out = await resolveResume(sessions, { continueLast: true, sessionId: null }, CWD)

		expect(out).toMatchObject({
			kind: 'resumed',
			sessionId: '11de68ce-02f2-49e4-a7e4-7f29355d7aaf',
		})
	})

	it('refuses with its OWN sentence when there is nothing here', async () => {
		// Not "cannot resume" — the cause is different and so is the fix. Someone
		// with no conversation here is usually standing in the wrong directory,
		// so the message has to point at --cwd rather than at a broken store.
		recent()

		const out = await resolveResume(sessions, { continueLast: true, sessionId: null }, CWD)

		expect(out.kind).toBe('error')
		expect(out).toMatchObject({ message: expect.stringContaining('no previous conversation') })
		expect(out).toMatchObject({ message: expect.stringContaining(CWD) })
		expect(out).toMatchObject({ message: expect.stringContaining('--cwd') })
	})

	it('surfaces a workspace admission refusal instead of treating it as empty', async () => {
		vi.mocked(listRecent).mockRejectedValue(new Error('Project prj_closed is archived'))

		const out = await resolveResume(sessions, { continueLast: true, sessionId: null }, CWD)

		expect(out).toEqual({
			kind: 'error',
			message: expect.stringContaining('Project prj_closed is archived'),
		})
	})
})

describe('--resume <id>', () => {
	it('reports an invalid id without calling the session store', async () => {
		expect(
			await resolveResume(sessions, { continueLast: false, sessionId: 'nonexist' }, CWD),
		).toEqual({
			kind: 'error',
			message: `No conversation with id "nonexist" in ${CWD}`,
		})
		expect(loadResumableConversation).not.toHaveBeenCalled()
	})

	it('takes the conversation it was given, not the most recent', async () => {
		recent('11de68ce-02f2-49e4-a7e4-7f29355d7aaf')
		vi.mocked(loadResumableConversation).mockResolvedValue([
			{ role: 'user', content: 'hi', timestamp: 0 },
		] as never)

		const out = await resolveResume(
			sessions,
			{ continueLast: false, sessionId: '5064e985-7567-4b67-8229-ca50b5b99e32' },
			CWD,
		)

		expect(out).toMatchObject({
			kind: 'resumed',
			sessionId: '5064e985-7567-4b67-8229-ca50b5b99e32',
		})
		expect(listRecent).not.toHaveBeenCalled()
		expect(loadResumableConversation).toHaveBeenCalledWith(
			sessions,
			'5064e985-7567-4b67-8229-ca50b5b99e32',
		)
	})

	it('refuses an exact id the store cannot admit, and names the cause', async () => {
		// THE case. Starting fresh would hand back something indistinguishable
		// from what was asked for.
		vi.mocked(loadResumableConversation).mockRejectedValue(
			new Error(
				'Conversation 44506c4e-e950-400d-89c4-f0e733e1c764 was not found — resume conversation rejected',
			),
		)

		const out = await resolveResume(
			sessions,
			{ continueLast: false, sessionId: '44506c4e-e950-400d-89c4-f0e733e1c764' },
			CWD,
		)

		expect(out.kind).toBe('error')
		expect(out).toMatchObject({
			message: expect.stringContaining('44506c4e-e950-400d-89c4-f0e733e1c764'),
		})
		expect(out).toMatchObject({ message: expect.stringContaining('was not found') })
	})

	it('names the cwd searched by an exact-id refusal', async () => {
		vi.mocked(loadResumableConversation).mockRejectedValue(new Error('not found'))

		const out = await resolveResume(
			sessions,
			{ continueLast: false, sessionId: '44506c4e-e950-400d-89c4-f0e733e1c764' },
			CWD,
		)

		expect(out).toMatchObject({ message: expect.stringContaining(CWD) })
	})

	it('refuses rather than resuming with a partial history', async () => {
		// The half-context case. Carrying on with an empty transcript would look
		// exactly like a resumed session to the user and to the model.
		vi.mocked(loadResumableConversation).mockRejectedValue(new Error('transcript is corrupt'))

		const out = await resolveResume(
			sessions,
			{ continueLast: false, sessionId: '1aa5bf90-15f2-4704-97fc-8df4943e1e3d' },
			CWD,
		)

		expect(out.kind).toBe('error')
		expect(out).toMatchObject({ message: expect.stringContaining('transcript is corrupt') })
	})

	it('refuses an empty transcript rather than calling it resumed', async () => {
		vi.mocked(loadResumableConversation).mockResolvedValue([])

		const out = await resolveResume(
			sessions,
			{ continueLast: false, sessionId: '1aa5bf90-15f2-4704-97fc-8df4943e1e3d' },
			CWD,
		)

		expect(out.kind).toBe('error')
		expect(out).toMatchObject({ message: expect.stringContaining('no messages') })
	})
})

describe('the two flags together', () => {
	it('refuses, because they name different conversations', async () => {
		const out = await resolveResume(
			sessions,
			{ continueLast: true, sessionId: '1aa5bf90-15f2-4704-97fc-8df4943e1e3d' },
			CWD,
		)

		expect(out.kind).toBe('error')
		expect(out).toMatchObject({ message: expect.stringContaining('Pass one') })
	})
})

describe('no store at all', () => {
	it('refuses instead of quietly starting fresh', async () => {
		const out = await resolveResume(null, { continueLast: true, sessionId: null }, CWD)

		expect(out.kind).toBe('error')
		expect(out).toMatchObject({ message: expect.stringContaining('nothing to resume') })
	})

	it('still runs fresh when nothing was asked for', async () => {
		const out = await resolveResume(null, { continueLast: false, sessionId: null }, CWD)

		expect(out.kind).toBe('fresh')
	})
})

describe('interactive --continue / --resume', () => {
	const ID = '11de68ce-02f2-49e4-a7e4-7f29355d7aaf'
	const messages = [{ role: 'user', content: 'hi', timestamp: 0 }] as never

	function titled(...rows: readonly [string, string][]) {
		vi.mocked(listRecent).mockResolvedValue(
			rows.map(([id, title], i) => ({
				id: id as never,
				title,
				named: true,
				updatedAt: `2026-08-0${i + 1}T00:00:00Z`,
				count: 2,
			})),
		)
	}

	it('starts fresh when neither flag is given', async () => {
		expect(await resolveTuiResume(sessions, { continueLast: false, resume: null }, CWD)).toEqual({
			kind: 'fresh',
		})
	})

	it('--continue opens the most recent conversation here', async () => {
		recent(ID, '16209b19-849b-4d93-a8f9-eca83fa41092')
		vi.mocked(loadResumableConversation).mockResolvedValue(messages)
		expect(await resolveTuiResume(sessions, { continueLast: true, resume: null }, CWD)).toEqual({
			kind: 'open',
			sessionId: ID,
		})
	})

	it('--continue refuses when there is nothing to continue', async () => {
		recent()
		const out = await resolveTuiResume(sessions, { continueLast: true, resume: null }, CWD)
		expect(out.kind).toBe('error')
	})

	it('--resume with no value opens the picker, unfiltered', async () => {
		expect(await resolveTuiResume(sessions, { continueLast: false, resume: true }, CWD)).toEqual({
			kind: 'picker',
		})
	})

	it('--resume with an id resumes that conversation, or refuses', async () => {
		vi.mocked(loadResumableConversation).mockResolvedValueOnce(messages)
		expect(await resolveTuiResume(sessions, { continueLast: false, resume: ID }, CWD)).toEqual({
			kind: 'open',
			sessionId: ID,
		})
		vi.mocked(loadResumableConversation).mockRejectedValueOnce(new Error('not found'))
		const out = await resolveTuiResume(sessions, { continueLast: false, resume: ID }, CWD)
		expect(out.kind).toBe('error')
	})

	it('--resume with a title that names exactly one conversation resumes it', async () => {
		titled([ID, 'billing fix'], ['16209b19-849b-4d93-a8f9-eca83fa41092', 'other'])
		expect(
			await resolveTuiResume(sessions, { continueLast: false, resume: 'billing fix' }, CWD),
		).toEqual({ kind: 'open', sessionId: ID })
	})

	it('--resume with an ambiguous or unknown title opens the picker with that search', async () => {
		titled([ID, 'dup'], ['16209b19-849b-4d93-a8f9-eca83fa41092', 'dup'])
		expect(await resolveTuiResume(sessions, { continueLast: false, resume: 'dup' }, CWD)).toEqual({
			kind: 'picker',
			query: 'dup',
		})
		expect(await resolveTuiResume(sessions, { continueLast: false, resume: 'nope' }, CWD)).toEqual({
			kind: 'picker',
			query: 'nope',
		})
	})

	it('refuses both flags together', async () => {
		const out = await resolveTuiResume(sessions, { continueLast: true, resume: ID }, CWD)
		expect(out.kind).toBe('error')
	})
})

describe('--from-pr', () => {
	it('opens the picker narrowed to every conversation linked to a pull request', async () => {
		const out = await resolveTuiResume(
			sessions,
			{ continueLast: false, resume: null, fromPr: true },
			CWD,
		)

		expect(out).toEqual({ kind: 'picker', pr: { kind: 'any' } })
		expect(listRecent).not.toHaveBeenCalled()
	})

	it('narrows to one pull request by number or by address', async () => {
		const byNumber = await resolveTuiResume(
			sessions,
			{ continueLast: false, resume: null, fromPr: '42' },
			CWD,
		)
		const byAddress = await resolveTuiResume(
			sessions,
			{ continueLast: false, resume: null, fromPr: 'https://github.com/acme/widgets/pull/42' },
			CWD,
		)

		expect(byNumber).toEqual({ kind: 'picker', pr: { kind: 'number', number: 42 } })
		expect(byAddress).toEqual(byNumber)
	})

	it('refuses a value that is not a pull request, naming the flag', async () => {
		const out = await resolveTuiResume(
			sessions,
			{ continueLast: false, resume: null, fromPr: 'soon' },
			CWD,
		)

		expect(out).toMatchObject({ kind: 'error', message: expect.stringContaining('--from-pr') })
	})

	it('cannot be combined with --continue or --resume', async () => {
		for (const request of [
			{ continueLast: true, resume: null, fromPr: true as const },
			{ continueLast: false, resume: 'x', fromPr: true as const },
		]) {
			const out = await resolveTuiResume(sessions, request, CWD)
			expect(out).toMatchObject({ kind: 'error', message: expect.stringContaining('--from-pr') })
		}
	})
})
