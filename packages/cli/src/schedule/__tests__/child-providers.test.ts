/**
 * `--child-provider`: the providers a job's helpers may use beside the job's own. It is a job
 * option like the model: bound by the confirmation digest, shown by `schedule show` and on the
 * confirm screen, kept across an edit, and refused for a pure script job.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildJob } from '../build.js'
import { addCommand, editCommand } from '../commands/add.js'
import { listCommand, showCommand } from '../commands/list.js'
import { readHistory } from '../store/history.js'
import { confirmationHolds, findJob } from '../store/jobs.js'
import { type Sandbox, confirmedJob, recordingContext, sandbox } from './fixtures.js'
import { jobRequest } from './fixtures.js'

let sb: Sandbox
beforeEach(() => {
	sb = sandbox()
})
afterEach(() => sb.cleanup())

const flags = (sb: Sandbox) => [
	'nightly',
	'--home',
	sb.home,
	'--prompt',
	'Check deps',
	'--when',
	'0 3 * * *',
	'--tz',
	'UTC',
	'--folder',
	sb.project,
	'--model',
	'deepseek/deepseek-chat',
	'--permissions',
	'read-only',
	'--yes',
]

describe('a job’s helper providers', () => {
	it('are recorded from --child-provider, once each, without the job’s own provider', async () => {
		const ctx = recordingContext()
		expect(
			await addCommand(ctx, [
				...flags(sb),
				'--child-provider',
				'codex',
				'--child-provider',
				'openrouter',
				'--child-provider',
				'codex',
				'--child-provider',
				'deepseek',
			]),
		).toBe(0)
		expect(findJob(sb.paths, 'nightly').childProviders).toEqual(['codex', 'openrouter'])
	})

	it('are absent from a job that names none, so an old job’s file and digest are unchanged', async () => {
		await addCommand(recordingContext(), flags(sb))
		expect('childProviders' in findJob(sb.paths, 'nightly')).toBe(false)
	})

	it('refuse an id that is not a provider, with the known ones', async () => {
		const ctx = recordingContext()
		expect(await addCommand(ctx, [...flags(sb), '--child-provider', 'nonesuch'])).toBe(64)
		expect(ctx.out.errors.join(' ')).toMatch(
			/unknown provider "nonesuch" for --child-provider \(known: /,
		)
	})

	it('refuse a pure script job', async () => {
		const ctx = recordingContext()
		expect(
			await addCommand(ctx, [
				'ticker',
				'--home',
				sb.home,
				'--when',
				'0 3 * * *',
				'--folder',
				sb.project,
				'--kind',
				'script',
				'--script',
				'echo hi',
				'--permissions',
				'read-only',
				'--child-provider',
				'codex',
				'--yes',
			]),
		).toBe(64)
		expect(ctx.out.errors.join(' ')).toMatch(/no helpers/)
	})

	it('are part of what a confirmation vouches for', () => {
		const before = confirmedJob(sb)
		expect(confirmationHolds(before)).toBe(true)
		const named = { ...before, childProviders: ['codex'] }
		expect(confirmationHolds(named)).toBe(false)
	})

	it('are listed by `schedule show` and the confirm screen, and not by `schedule list`', async () => {
		confirmedJob(sb, { childProviders: ['codex'] })
		const ctx = recordingContext()
		expect(await showCommand(ctx, ['nightly', '--home', sb.home])).toBe(0)
		expect(String(ctx.out.printed[0])).toContain('Helpers     may also use codex')
		const built = buildJob(jobRequest(sb, { childProviders: ['codex'] }), {
			paths: sb.paths,
			config: {},
			now: new Date(),
			osHome: sb.osHome,
		})
		expect(built.childProviders).toEqual(['codex'])
		const list = recordingContext()
		await listCommand(list, ['--home', sb.home])
		expect(String(list.out.printed[0])).not.toContain('codex')
	})

	it('an edit that names one shows it as a change and needs a confirmation again', async () => {
		await addCommand(recordingContext(), flags(sb))
		const first = findJob(sb.paths, 'nightly')
		const ctx = recordingContext()
		expect(
			await editCommand(ctx, ['nightly', '--home', sb.home, '--child-provider', 'codex', '--yes']),
		).toBe(0)
		const edited = findJob(sb.paths, 'nightly')
		expect(edited.childProviders).toEqual(['codex'])
		expect(edited.confirmation).toBeNull()
		expect(edited.revision).toBeGreaterThan(first.revision)
		const changes = readHistory(sb.paths, edited.id).flatMap((r) =>
			r.kind === 'job' && r.changes ? r.changes : [],
		)
		expect(changes.join('\n')).toMatch(/\+ Helpers {5}the run's helpers may also use codex/)
	})

	it('an edit keeps them, adds to them, and `none` clears them', async () => {
		await addCommand(recordingContext(), [...flags(sb), '--child-provider', 'codex'])
		await editCommand(recordingContext(), [
			'nightly',
			'--home',
			sb.home,
			'--effort',
			'low',
			'--yes',
		])
		expect(findJob(sb.paths, 'nightly').childProviders).toEqual(['codex'])
		await editCommand(recordingContext(), [
			'nightly',
			'--home',
			sb.home,
			'--child-provider',
			'openrouter',
			'--yes',
		])
		expect(findJob(sb.paths, 'nightly').childProviders).toEqual(['codex', 'openrouter'])
		const ctx = recordingContext()
		await editCommand(ctx, ['nightly', '--home', sb.home, '--child-provider', 'none', '--yes'])
		expect(findJob(sb.paths, 'nightly').childProviders).toBeUndefined()
	})
})
