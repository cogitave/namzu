/**
 * The four settings that shape what the model is told: `includeGitInstructions`, `language`,
 * `timeZone` and `timeFormat`.
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { environmentReminders } from '../../reminders/environment.js'
import { doneClock } from '../../tui/agent-transcript-rows.js'
import {
	composeEnvironmentPrompt,
	environmentFactLines,
	localIsoDate,
	readEnvironmentFacts,
} from '../environment.js'
import { displayZone, messageTimeNote, namedZone } from '../message-time.js'
import {
	applyPromptSettings,
	applyPromptSettingsFromOptions,
	promptSettings,
	promptSettingsFromOptions,
} from '../prompt-settings.js'

let root: string

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'namzu-ctx-settings-'))
	applyPromptSettings({})
})

afterEach(() => {
	applyPromptSettings({})
	removeTempDir(root)
})

function initRepo(dir: string, branch: string): void {
	mkdirSync(dir, { recursive: true })
	execFileSync('git', ['init', '--quiet'], { cwd: dir })
	execFileSync('git', ['checkout', '-q', '-b', branch], { cwd: dir })
}

// 2026-11-16 22:30 UTC: already the 17th in Istanbul (UTC+3), still the 16th in New York (UTC-5).
const LATE = new Date(Date.UTC(2026, 10, 16, 22, 30))

describe('includeGitInstructions', () => {
	it('keeps saying the branch while it is on, and says nothing about git once it is off', async () => {
		const repo = join(root, 'repo')
		initRepo(repo, 'feature-x')
		const on = await readEnvironmentFacts(repo)
		expect(environmentFactLines(on).join(' ')).toContain('on branch `feature-x`')

		applyPromptSettings({ includeGitInstructions: false })
		const off = await readEnvironmentFacts(repo)
		const lines = environmentFactLines(off).join(' ')
		expect(lines).toContain("Today's date is")
		expect(lines).not.toMatch(/git|branch|worktree/iu)
		// A directory that is not a repository is not described as one that is "not a repository" either.
		const plain = join(root, 'plain')
		mkdirSync(plain)
		expect(environmentFactLines(await readEnvironmentFacts(plain)).join(' ')).not.toMatch(/git/iu)
	})

	it('also leaves the repository out of the reminder that carries the facts turn by turn', async () => {
		const repo = join(root, 'repo')
		initRepo(repo, 'feature-x')
		applyPromptSettings({ includeGitInstructions: false })
		const [reminder] = environmentReminders({
			messages: [],
			facts: await readEnvironmentFacts(repo),
		})
		expect(reminder).toBeDefined()
		expect(reminder).not.toMatch(/feature-x|on branch|git repository/iu)
	})

	it('is not reset by a session that carries no prompt settings', () => {
		applyPromptSettingsFromOptions({
			language: 'Turkish',
			timeZone: 'Europe/Istanbul',
			timeFormat: '24-hour',
		})
		applyPromptSettingsFromOptions({})
		expect(promptSettings()).toEqual({
			language: 'Turkish',
			timeZone: 'Europe/Istanbul',
			timeFormat: '24-hour',
		})
	})

	it('is carried by the session option only when it is false', () => {
		expect(promptSettingsFromOptions({ includeGitInstructions: false })).toEqual({
			includeGitInstructions: false,
		})
		expect(promptSettingsFromOptions({})).toEqual({})
	})
})

describe('language', () => {
	it('adds one sentence to the stable environment block, and none when unset', async () => {
		const facts = await readEnvironmentFacts(root)
		expect(composeEnvironmentPrompt(facts, { stable: true })).not.toMatch(/Write your replies/u)

		applyPromptSettings({ language: 'Turkish' })
		const told = composeEnvironmentPrompt(await readEnvironmentFacts(root), { stable: true })
		expect(told).toContain(
			'Write your replies, explanations and questions to the person in Turkish',
		)
		// Code and commands are not translated.
		expect(told).toContain('Code, commands, file names and quoted tool output stay as they are.')
	})
})

describe('timeZone', () => {
	it('reads the offset of a named zone at the moment, daylight saving included', () => {
		expect(namedZone(LATE, 'Europe/Istanbul')).toEqual({
			offsetMinutes: 180,
			name: 'Europe/Istanbul',
		})
		expect(namedZone(LATE, 'America/New_York')?.offsetMinutes).toBe(-300)
		// New York in July is on summer time.
		expect(namedZone(new Date(Date.UTC(2026, 6, 1, 12)), 'America/New_York')?.offsetMinutes).toBe(
			-240,
		)
		expect(namedZone(LATE, 'Not/AZone')).toBeUndefined()
	})

	it('puts the date and the message time on that zone’s wall', () => {
		expect(localIsoDate(LATE, 'Europe/Istanbul')).toBe('2026-11-17')
		expect(localIsoDate(LATE, 'America/New_York')).toBe('2026-11-16')
		applyPromptSettings({ timeZone: 'Europe/Istanbul' })
		expect(messageTimeNote({ now: LATE.getTime() })).toBe(
			'[Sent at 01:30, UTC+03:00 Europe/Istanbul]',
		)
	})

	it('falls back to the system zone for a name the platform does not know', () => {
		applyPromptSettings({ timeZone: 'Not/AZone' })
		expect(displayZone(LATE)).toEqual(displayZone(LATE, {}))
		expect(localIsoDate(LATE, undefined)).toBe(localIsoDate(LATE))
	})

	it('reaches the date the model is told', async () => {
		applyPromptSettings({ timeZone: 'Pacific/Kiritimati' })
		const facts = await readEnvironmentFacts(root, LATE)
		// UTC+14: well into the 17th.
		expect(facts.today).toBe('2026-11-17')
	})
})

describe('timeFormat', () => {
	it('tells the model 24-hour time unless the person asked for the 12-hour clock', () => {
		const zone = { offsetMinutes: 180, name: 'Europe/Istanbul' }
		const at = Date.UTC(2026, 10, 16, 19, 41)
		expect(messageTimeNote({ now: at, zone })).toBe('[Sent at 22:41, UTC+03:00 Europe/Istanbul]')
		expect(messageTimeNote({ now: at, zone, settings: { timeFormat: '24-hour' } })).toBe(
			'[Sent at 22:41, UTC+03:00 Europe/Istanbul]',
		)
		expect(messageTimeNote({ now: at, zone, settings: { timeFormat: '12-hour' } })).toBe(
			'[Sent at 10:41 PM, UTC+03:00 Europe/Istanbul]',
		)
		const midnight = Date.UTC(2026, 10, 16, 21, 5)
		expect(messageTimeNote({ now: midnight, zone, settings: { timeFormat: '12-hour' } })).toBe(
			'[Sent at 12:05 AM, UTC+03:00 Europe/Istanbul]',
		)
	})

	it('and the zone shape the clock a reply closes with', () => {
		applyPromptSettings({ timeZone: 'Europe/Istanbul', timeFormat: '24-hour' })
		expect(doneClock(LATE)).toBe('01:30')
		applyPromptSettings({ timeZone: 'Europe/Istanbul', timeFormat: '12-hour' })
		expect(doneClock(LATE)).toMatch(/^1:30\s?AM$/iu)
	})
})
