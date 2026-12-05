import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from '@namzu/sdk'
import { afterEach, expect, it, vi } from 'vitest'

import { recordTurn } from '../../__fixtures__/session-log.js'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { runCli } from '../../cli.js'
import {
	closeSessions,
	listRecent,
	openSessions,
	setTitle,
	startConversation,
} from '../../integrations/sessions/store.js'

const originalCwd = process.cwd()
const roots: string[] = []

afterEach(() => {
	process.chdir(originalCwd)
	vi.restoreAllMocks()
	vi.unstubAllEnvs()
	for (const root of roots.splice(0)) removeTempDir(root)
})

it('lists, archives and restores only this project through the real CLI', async () => {
	const root = mkdtempSync(join(tmpdir(), 'namzu-archive-command-'))
	roots.push(root)
	const cwd = join(root, 'here')
	const otherCwd = join(root, 'other')
	const stateRoot = join(root, 'state')
	// Give each fixture its own project boundary even under a checkout.
	mkdirSync(join(cwd, '.git'), { recursive: true })
	mkdirSync(join(otherCwd, '.git'), { recursive: true })
	mkdirSync(stateRoot)
	vi.stubEnv('NAMZU_HOME', stateRoot)
	const sessions = await openSessions(cwd, { stateRoot })
	const id = await startConversation(sessions)
	await recordTurn(sessions, id, [createUserMessage('resume this work')])
	await setTitle(sessions, id, '⏲ nightly-report · 27 Sept 2026, 11:32')
	closeSessions(sessions)

	let stdout = ''
	let stderr = ''
	vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
		stdout += String(chunk)
		return true
	})
	vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
		stderr += String(chunk)
		return true
	})
	const invoke = async (...args: string[]) => {
		stdout = ''
		stderr = ''
		const code = await runCli({ argv: ['node', 'namzu', '--format', 'json', 'archive', ...args] })
		return { code, output: stdout ? (JSON.parse(stdout) as Record<string, unknown>) : null, stderr }
	}

	process.chdir(otherCwd)
	expect(await invoke('active')).toMatchObject({ code: 0, output: { conversations: [] } })
	const otherAdd = await invoke('add', id)
	expect(otherAdd.code).toBe(64)
	expect(otherAdd.stderr).toContain('was not found')
	const otherList = await invoke('list')
	expect(otherList).toMatchObject({ code: 0, output: { conversations: [] } })
	const otherRestore = await invoke('restore', id)
	expect(otherRestore.code).toBe(64)
	expect(otherRestore.stderr).toContain('was not found')

	process.chdir(cwd)
	expect(await invoke('active')).toMatchObject({
		code: 0,
		output: { page: 1, conversations: [{ id, title: '⏲ nightly-report · 27 Sept 2026, 11:32' }] },
	})
	expect(await invoke('active', '--page', '2')).toMatchObject({
		code: 0,
		output: { page: 2, conversations: [] },
	})
	expect(await invoke('list')).toMatchObject({ code: 0, output: { conversations: [] } })
	expect(await invoke('add', id.toUpperCase())).toMatchObject({ code: 0, output: { id } })
	expect(await invoke('active')).toMatchObject({ code: 0, output: { conversations: [] } })
	const listed = await invoke('list')
	expect(listed.code).toBe(0)
	expect(listed.output?.conversations).toMatchObject([
		{ id, title: '⏲ nightly-report · 27 Sept 2026, 11:32' },
	])
	expect(listed.output?.text).toContain('Scheduled: nightly-report · 27 Sept 2026, 11:32')
	const nextPage = await invoke('list', '--page', '2')
	expect(nextPage).toMatchObject({ code: 0, output: { page: 2, conversations: [] } })
	const restored = await invoke('restore', id.toUpperCase())
	expect(restored).toMatchObject({ code: 0, output: { id } })
	const reopened = await openSessions(cwd, { stateRoot })
	expect((await listRecent(reopened)).map((row) => row.id)).toEqual([id])
	closeSessions(reopened)
	const again = await invoke('restore', id)
	expect(again.code).toBe(64)
	expect(again.stderr).toContain('already active')
	const invalid = await invoke('restore', '../escape')
	expect(invalid.code).toBe(64)
	expect(invalid.stderr).toContain('is not a conversation ID')

	const more = await openSessions(cwd, { stateRoot })
	const emptyId = await startConversation(more)
	await setTitle(more, emptyId, 'İş 🌿 東京')
	closeSessions(more)
	const active = await invoke('active')
	expect(active.output?.conversations).toContainEqual({ id: emptyId, title: 'İş 🌿 東京' })
	expect(active.output?.text).toContain(`İş 🌿 東京 (${emptyId})`)

	const pending = await openSessions(cwd, { stateRoot })
	await recordTurn(pending, emptyId, [createUserMessage('wait for a decision')], {
		status: 'paused',
	})
	closeSessions(pending)
	const refused = await invoke('add', emptyId)
	expect(refused.code).toBe(64)
	expect(refused.stderr).toContain('has an open turn')
	expect((await invoke('list')).output?.conversations).toEqual([])
})

it.each([
	[['list', '--page', 'nope'], '"nope"'],
	[['list', '--json'], '"--json"'],
])('prints a one-line error and usage hint for %j', async (args, bad) => {
	const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
	const code = await runCli({ argv: ['node', 'namzu', 'archive', ...args] })
	expect(code).toBe(64)
	const output = stderr.mock.calls
		.map(([chunk]) => String(chunk))
		.join('')
		.trim()
	expect(output).toContain(bad)
	expect(output).toContain('namzu archive --help')
	expect(output.split('\n')).toHaveLength(1)
})
