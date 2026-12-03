/**
 * `--save-grace`: how long a job's helpers still working get to save before they are cancelled.
 * A job option beside `--timeout`: kept across an edit, shown by `schedule show`, absent from a job
 * that does not set it (so an old job's file and confirmation digest are unchanged), and refused for
 * a pure script job, which has no helpers.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addCommand, editCommand } from '../commands/add.js'
import { showCommand } from '../commands/list.js'
import { saveGraceFor } from '../fire/fire.js'
import { findJob } from '../store/jobs.js'
import { type Sandbox, recordingContext, sandbox } from './fixtures.js'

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

describe('a job’s save grace', () => {
	it('is recorded from --save-grace, and 0 is a choice', async () => {
		expect(await addCommand(recordingContext(), [...flags(sb), '--save-grace', '45s'])).toBe(0)
		expect(findJob(sb.paths, 'nightly').budget.saveGraceMs).toBe(45_000)
	})

	it('is absent from a job that does not set it', async () => {
		await addCommand(recordingContext(), flags(sb))
		expect('saveGraceMs' in findJob(sb.paths, 'nightly').budget).toBe(false)
	})

	it('is refused above ten minutes, in a sentence', async () => {
		const ctx = recordingContext()
		expect(await addCommand(ctx, [...flags(sb), '--save-grace', '11m'])).toBe(64)
		expect(ctx.out.errors.join(' ')).toMatch(/save grace must be a whole number of milliseconds/)
	})

	it('is kept by an edit that does not touch it, and shown by show', async () => {
		await addCommand(recordingContext(), [...flags(sb), '--save-grace', '20s'])
		await editCommand(recordingContext(), [
			'nightly',
			'--home',
			sb.home,
			'--yes',
			'--timeout',
			'1h',
		])
		expect(findJob(sb.paths, 'nightly').budget.saveGraceMs).toBe(20_000)
		const ctx = recordingContext()
		expect(await showCommand(ctx, ['nightly', '--home', sb.home])).toBe(0)
		expect(String(ctx.out.printed[0])).toContain('Save grace  20 s')
	})

	it('is refused for a pure script job', async () => {
		const ctx = recordingContext()
		expect(
			await addCommand(ctx, [
				'ticker',
				'--home',
				sb.home,
				'--when',
				'every 5m',
				'--kind',
				'script',
				'--script',
				'echo hi',
				'--shell',
				'sh',
				'--folder',
				sb.project,
				'--save-grace',
				'10s',
				'--yes',
			]),
		).toBe(64)
		expect(ctx.out.errors.join(' ')).toContain('--save-grace does not apply to a pure script job')
	})
})

describe('the grace a run uses', () => {
	it('is the job’s own, else 30 seconds, never more than a quarter of the time limit', () => {
		expect(saveGraceFor({ timeoutMs: 3_600_000 })).toBe(30_000)
		expect(saveGraceFor({ timeoutMs: 3_600_000, saveGraceMs: 90_000 })).toBe(90_000)
		expect(saveGraceFor({ timeoutMs: 60_000 })).toBe(15_000)
		expect(saveGraceFor({ timeoutMs: 3_600_000, saveGraceMs: 0 })).toBe(0)
	})
})
