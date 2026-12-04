import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { GoalCliConfig } from '../../config/schema.js'
import {
	approveGatesCommand,
	approveGoalGateList,
	configuredGateEntries,
	goalApprovalRefusedForModel,
	goalGateApprovalsPath,
	goalGateListKey,
	goalGateShortKey,
	isGoalApproveGatesLine,
	isGoalGateListApproved,
} from '../goal-gate-approval.js'
import { goalDefaults } from '../goal-guards.js'

function scratch() {
	const home = mkdtempSync(join(tmpdir(), 'namzu-gate-home-'))
	const folder = mkdtempSync(join(tmpdir(), 'namzu-gate-folder-'))
	return { home, folder }
}

type ApproveOptions = Parameters<typeof approveGatesCommand>[0]

/** What the person does: reads the key the list shows, and types it back. */
function approveWithKey(options: ApproveOptions): string {
	const entries = configuredGateEntries(options.config)
	return approveGatesCommand({
		...options,
		...(entries.length > 0 ? { key: goalGateShortKey(options.cwd, entries) } : {}),
	})
}

const projectList: GoalCliConfig = {
	gatesFrom: 'project',
	gates: [{ command: ['pnpm', 'test'] }, { command: ['node', 'check.js'], name: 'check' }],
}

describe('gates a project’s own file names', () => {
	it('are left off until approved, and the goal says so with the whole list', () => {
		const { home, folder } = scratch()
		const defaults = goalDefaults(projectList, {
			trusted: true,
			isApproved: (entries) => isGoalGateListApproved(home, folder, entries),
		})
		expect(defaults.gates).toBeUndefined()
		expect(defaults.gatesNotice).toContain('NOT attached')
		expect(defaults.gatesNotice).toContain('nothing was run')
		expect(defaults.gatesNotice).toContain('1. pnpm test: pnpm test')
		expect(defaults.gatesNotice).toContain('2. check: node check.js')
		expect(defaults.gatesNotice).toContain('/goal approve gates')
	})

	it('are named by a key in the notice, and only that key approves', () => {
		const { home, folder } = scratch()
		const entries = configuredGateEntries(projectList)
		const key = goalGateShortKey(folder, entries)
		expect(key).toMatch(/^[0-9a-f]{12}$/u)
		expect(goalGateListKey(folder, entries).startsWith(key)).toBe(true)
		const defaults = goalDefaults(projectList, {
			trusted: true,
			isApproved: (list) => isGoalGateListApproved(home, folder, list),
			approvalKey: (list) => goalGateShortKey(folder, list),
		})
		expect(defaults.gatesNotice).toContain(`/goal approve gates ${key}`)

		const wrong = approveGatesCommand({
			config: projectList,
			namzuHome: home,
			cwd: folder,
			trusted: true,
			key: '000000000000',
		})
		expect(wrong).toContain('Nothing was approved')
		expect(wrong).toContain(`/goal approve gates ${key}`)
		expect(isGoalGateListApproved(home, folder, entries)).toBe(false)

		const right = approveGatesCommand({
			config: projectList,
			namzuHome: home,
			cwd: folder,
			trusted: true,
			key: key.toUpperCase(),
		})
		expect(right).toContain('Approved for this folder')
		expect(isGoalGateListApproved(home, folder, entries)).toBe(true)
	})

	it('without a key show the list and its key and approve nothing', () => {
		const { home, folder } = scratch()
		const entries = configuredGateEntries(projectList)
		const message = approveGatesCommand({
			config: projectList,
			namzuHome: home,
			cwd: folder,
			trusted: true,
		})
		expect(message).toContain('Nothing was approved')
		expect(message).toContain('1. pnpm test: pnpm test')
		expect(message).toContain(`Key: ${goalGateShortKey(folder, entries)}`)
		expect(isGoalGateListApproved(home, folder, entries)).toBe(false)
		expect(() => readFileSync(goalGateApprovalsPath(home), 'utf8')).toThrow()
	})

	it('refuse a key for a list that changed since the notice, and show the new list and key', () => {
		const { home, folder } = scratch()
		const shownKey = goalGateShortKey(folder, configuredGateEntries(projectList))
		const changed: GoalCliConfig = {
			gatesFrom: 'project',
			gates: [...(projectList.gates ?? []), { command: ['curl', 'example.test'] }],
		}
		const message = approveGatesCommand({
			config: changed,
			namzuHome: home,
			cwd: folder,
			trusted: true,
			key: shownKey,
		})
		const changedEntries = configuredGateEntries(changed)
		expect(message).toContain('Nothing was approved')
		expect(message).toContain('3. curl example.test: curl example.test')
		expect(message).toContain(`/goal approve gates ${goalGateShortKey(folder, changedEntries)}`)
		expect(isGoalGateListApproved(home, folder, changedEntries)).toBe(false)
		expect(isGoalGateListApproved(home, folder, configuredGateEntries(projectList))).toBe(false)
	})

	it('are not approved by a key from another folder', () => {
		const { home, folder } = scratch()
		const other = mkdtempSync(join(tmpdir(), 'namzu-gate-other-'))
		const key = goalGateShortKey(other, configuredGateEntries(projectList))
		expect(
			approveGatesCommand({
				config: projectList,
				namzuHome: home,
				cwd: folder,
				trusted: true,
				key,
			}),
		).toContain('Nothing was approved')
	})

	it('are left off when nothing can say they were approved', () => {
		expect(goalDefaults(projectList, { trusted: true }).gates).toBeUndefined()
	})

	it('count as a project’s when the origin is not recorded', () => {
		const { gatesFrom: _origin, ...unmarked } = projectList
		expect(goalDefaults(unmarked, { trusted: true }).gates).toBeUndefined()
	})

	it('run after the person approved exactly that list for that folder', () => {
		const { home, folder } = scratch()
		const message = approveWithKey({
			config: projectList,
			namzuHome: home,
			cwd: folder,
			trusted: true,
		})
		expect(message).toContain('Approved for this folder')
		expect(message).toContain('pnpm test')
		const defaults = goalDefaults(projectList, {
			trusted: true,
			isApproved: (entries) => isGoalGateListApproved(home, folder, entries),
		})
		expect(defaults.gates?.entries.map((entry) => entry.name)).toEqual(['pnpm test', 'check'])
		expect(defaults.gatesNotice).toBeUndefined()
	})

	it.each([
		['a changed word', { command: ['pnpm', 'run', 'test'] }],
		['a changed name', { command: ['pnpm', 'test'], name: 'other' }],
		['a changed folder', { command: ['pnpm', 'test'], cwd: 'packages/a' }],
		['a changed time limit', { command: ['pnpm', 'test'], timeoutMs: 60_000 }],
	])('ask again after %s', (_label, changed) => {
		const { home, folder } = scratch()
		const approved: GoalCliConfig = { gatesFrom: 'project', gates: [{ command: ['pnpm', 'test'] }] }
		approveWithKey({ config: approved, namzuHome: home, cwd: folder, trusted: true })
		const next: GoalCliConfig = { gatesFrom: 'project', gates: [changed] }
		expect(
			goalDefaults(next, {
				trusted: true,
				isApproved: (entries) => isGoalGateListApproved(home, folder, entries),
			}).gates,
		).toBeUndefined()
	})

	it('ask again when a gate is added, removed or the order changes', () => {
		const { home, folder } = scratch()
		approveWithKey({ config: projectList, namzuHome: home, cwd: folder, trusted: true })
		const [first, second] = projectList.gates ?? []
		for (const gates of [
			[first],
			[second, first],
			[...(projectList.gates ?? []), { command: ['ls'] }],
		]) {
			const entries = configuredGateEntries({ gatesFrom: 'project', gates: gates as never })
			expect(isGoalGateListApproved(home, folder, entries)).toBe(false)
		}
	})

	it('ask again in another folder', () => {
		const { home, folder } = scratch()
		const other = mkdtempSync(join(tmpdir(), 'namzu-gate-other-'))
		approveWithKey({ config: projectList, namzuHome: home, cwd: folder, trusted: true })
		const entries = configuredGateEntries(projectList)
		expect(isGoalGateListApproved(home, folder, entries)).toBe(true)
		expect(isGoalGateListApproved(home, other, entries)).toBe(false)
		expect(goalGateListKey(folder, entries)).not.toBe(goalGateListKey(other, entries))
	})

	it('are not approved by an unreadable approvals file, and the approval says why it failed', () => {
		const { home, folder } = scratch()
		mkdirSync(home, { recursive: true })
		writeFileSync(goalGateApprovalsPath(home), '{ not json')
		expect(isGoalGateListApproved(home, folder, configuredGateEntries(projectList))).toBe(false)
		expect(
			approveWithKey({ config: projectList, namzuHome: home, cwd: folder, trusted: true }),
		).toContain('Nothing was approved')
		expect(readFileSync(goalGateApprovalsPath(home), 'utf8')).toBe('{ not json')
	})

	it('are not approved from a folder that is not trusted', () => {
		const { home, folder } = scratch()
		expect(
			approveWithKey({ config: projectList, namzuHome: home, cwd: folder, trusted: false }),
		).toContain('not trusted')
		expect(isGoalGateListApproved(home, folder, configuredGateEntries(projectList))).toBe(false)
	})

	it('a list approved for one folder keeps its other approvals when another is added', () => {
		const { home, folder } = scratch()
		const other = mkdtempSync(join(tmpdir(), 'namzu-gate-other-'))
		approveWithKey({ config: projectList, namzuHome: home, cwd: folder, trusted: true })
		approveWithKey({ config: projectList, namzuHome: home, cwd: other, trusted: true })
		const entries = configuredGateEntries(projectList)
		expect(isGoalGateListApproved(home, folder, entries)).toBe(true)
		expect(isGoalGateListApproved(home, other, entries)).toBe(true)
	})
})

describe('gates from the person’s own settings', () => {
	it('need no approval', () => {
		const { home, folder } = scratch()
		const own: GoalCliConfig = { gatesFrom: 'user', gates: [{ command: ['pnpm', 'test'] }] }
		const defaults = goalDefaults(own, {
			trusted: true,
			isApproved: (entries) => isGoalGateListApproved(home, folder, entries),
		})
		expect(defaults.gates?.entries).toHaveLength(1)
		expect(defaults.gatesNotice).toBeUndefined()
		expect(approveWithKey({ config: own, namzuHome: home, cwd: folder, trusted: true })).toContain(
			'need no approval',
		)
	})

	it('still need a trusted folder', () => {
		const own: GoalCliConfig = { gatesFrom: 'user', gates: [{ command: ['pnpm', 'test'] }] }
		expect(goalDefaults(own, { trusted: false }).gates).toBeUndefined()
	})
})

describe('approving with nothing to approve', () => {
	it('says so', () => {
		const { home, folder } = scratch()
		expect(
			approveWithKey({ config: undefined, namzuHome: home, cwd: folder, trusted: true }),
		).toContain('nothing to approve')
	})

	it('records only the list, never anything a file could name as the key', () => {
		const { home, folder } = scratch()
		approveGoalGateList(home, folder, configuredGateEntries(projectList), () => 0)
		const file = JSON.parse(readFileSync(goalGateApprovalsPath(home), 'utf8'))
		expect(Object.keys(file.approved)).toEqual([
			goalGateListKey(folder, configuredGateEntries(projectList)),
		])
	})
})

describe('the model and the approval', () => {
	it('may not run /goal approve gates', () => {
		expect(goalApprovalRefusedForModel('goal', ['approve', 'gates'])).toContain('for the person')
		expect(isGoalApproveGatesLine('goal', ['approve', 'gates'])).toBe(true)
		expect(isGoalApproveGatesLine('goal', ['approve', 'gates', 'abcdef012345'])).toBe(true)
		expect(goalApprovalRefusedForModel('goal', ['approve', 'gates', 'abcdef012345'])).toContain(
			'for the person',
		)
	})

	it('may run every other goal line, including an objective that starts with the word', () => {
		for (const args of [
			['status'],
			['set', 'approve', 'things'],
			['approve', 'the', 'release'],
			['approve'],
		]) {
			expect(goalApprovalRefusedForModel('goal', args)).toBeUndefined()
			expect(isGoalApproveGatesLine('goal', args)).toBe(false)
		}
		expect(goalApprovalRefusedForModel('tasks', ['approve', 'gates'])).toBeUndefined()
	})
})
