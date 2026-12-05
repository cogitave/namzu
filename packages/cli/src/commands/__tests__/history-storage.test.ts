import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from '@namzu/sdk'
import { Command } from 'commander'
import { afterEach, expect, it, vi } from 'vitest'
import { recordTurn } from '../../__fixtures__/session-log.js'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import {
	openConversationLog,
	openSessions,
	readConversationRecords,
	refreshIndex,
	resolveConversation,
	startConversation,
} from '../../integrations/sessions/store.js'
import { createFormatter } from '../../output/index.js'
import { historyCommand } from '../host-queries.js'
import { registerCommand } from '../registry.js'
import type { CommandContext } from '../types.js'

const roots: string[] = []
const ctx = { formatter: createFormatter('text', { quiet: true }) } as CommandContext
afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllEnvs()
	for (const root of roots.splice(0)) removeTempDir(root)
})

it.each([
	{ args: ['--sesion', 'other-id'], error: 'unknown option: --sesion' },
	{ args: ['--bogus'], error: 'unknown option: --bogus' },
	{ args: ['--model=anything'], error: 'unknown option: --model=anything' },
	{ args: ['other-id'], error: 'unknown option: other-id' },
	{ args: ['--session', '--bogus'], error: 'unknown option: --bogus' },
	{ args: ['--cwd'], error: '--cwd takes a value' },
])('rejects $args without printing history', async ({ args, error }) => {
	const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
	const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)

	const program = new Command().enablePositionalOptions()
	const setExitCode = vi.fn()
	registerCommand(program, historyCommand, {
		getContext: () => ({ config: {}, formatter: createFormatter('text', { quiet: true }) }),
		setExitCode,
	})
	await program.parseAsync(['history', ...args], { from: 'user' })

	expect(setExitCode).toHaveBeenCalledWith(64)
	expect(stdout).not.toHaveBeenCalled()
	expect(stderr).toHaveBeenCalledWith(`Error: ${error}\n`)
})

it('reads a conversation UUID, the latest conversation, and a host key through the real session logs', async () => {
	const root = mkdtempSync(join(tmpdir(), 'namzu-history-database-'))
	roots.push(root)
	const cwd = join(root, 'work')
	const home = join(root, 'home')
	mkdirSync(join(cwd, '.git'), { recursive: true })
	mkdirSync(home)
	vi.stubEnv('NAMZU_HOME', home)
	const sessions = await openSessions(cwd)
	const id = await startConversation(sessions)
	await recordTurn(sessions, id, [createUserMessage('UUID history')])
	const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
	const invoke = async (args: string[], cwdArgs = ['--cwd', cwd]) => {
		write.mockClear()
		expect(await historyCommand.handler({ rawArgs: [...cwdArgs, ...args], ctx })).toBe(0)
		return JSON.parse(write.mock.calls.map(([text]) => String(text)).join(''))
	}
	expect(await invoke(['--session', id.toUpperCase()])).toEqual([
		{ role: 'user', content: 'UUID history' },
	])
	expect(await invoke([`--session=${id}`], [`--cwd=${cwd}`])).toEqual([
		{ role: 'user', content: 'UUID history' },
	])
	expect(await invoke([])).toEqual([{ role: 'user', content: 'UUID history' }])
	const mapped = await resolveConversation(sessions, 'desktop-window')
	await recordTurn(sessions, mapped, [createUserMessage('host history')])
	expect(await invoke(['--session', 'desktop-window'])).toEqual([
		{ role: 'user', content: 'host history' },
	])
	expect(await invoke(['--session', id.toUpperCase()])).toEqual([
		{ role: 'user', content: 'UUID history' },
	])

	const stdoutTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
	const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
	Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true })
	try {
		const empty = await startConversation(sessions)
		expect(await invoke(['--session', empty])).toEqual([])
		expect(stderr).not.toHaveBeenCalled()
		// A value that is no conversation id at all is a usage error: 64 wins over the lookup path.
		for (const args of [
			['--session', 'missing'],
			['--session', '00000000-0000-0000-0000-000000000000'],
		]) {
			write.mockClear()
			stderr.mockClear()
			expect(await historyCommand.handler({ rawArgs: ['--cwd', cwd, ...args], ctx })).toBe(64)
			expect(write).toHaveBeenCalledWith('[]\n')
			expect(stderr).toHaveBeenCalled()
		}
		for (const args of [
			['--session', randomUUID()],
			['--session', '00000000-0000-4000-8000-000000000000'],
			['--cwd', join(root, 'missing')],
		]) {
			write.mockClear()
			stderr.mockClear()
			expect(
				await historyCommand.handler({
					rawArgs: ['--cwd', cwd, ...args],
					ctx,
				}),
			).toBe(1)
			expect(write).not.toHaveBeenCalled()
			expect(stderr).toHaveBeenCalledWith(expect.stringContaining('Error: '))
		}
	} finally {
		if (stdoutTty) Object.defineProperty(process.stdout, 'isTTY', stdoutTty)
		else Reflect.deleteProperty(process.stdout, 'isTTY')
	}
	const other = join(root, 'other-workspace')
	mkdirSync(join(other, '.git'), { recursive: true })
	write.mockClear()
	await historyCommand.handler({
		rawArgs: ['--cwd', other, '--session', id],
		ctx,
	})
	expect(JSON.parse(write.mock.calls.map(([text]) => String(text)).join(''))).toEqual([])
})

it('shows an answer the runtime replaced, never the raw one', async () => {
	const root = mkdtempSync(join(tmpdir(), 'namzu-history-replaced-'))
	roots.push(root)
	const cwd = join(root, 'work')
	const home = join(root, 'home')
	mkdirSync(cwd)
	mkdirSync(home)
	vi.stubEnv('NAMZU_HOME', home)
	const sessions = await openSessions(cwd)
	const id = await startConversation(sessions)
	await recordTurn(sessions, id, [
		createUserMessage('what is the key'),
		{ role: 'assistant', content: 'the key is SECRET' } as never,
	])
	const answer = (await readConversationRecords(sessions, id))?.records.find(
		(record) => record.type === 'message' && record.role === 'assistant',
	)
	if (answer?.type !== 'message') throw new Error('fixture expected the assistant record')
	const log = openConversationLog(sessions, id)
	const lease = await log.claim({ holder: 'test-history', ttlMs: 10_000 })
	if (!lease) throw new Error('fixture could not lease the log')
	await log.append(lease, {
		type: 'message_replaced',
		targetMessageId: answer.messageId,
		content: { role: 'assistant', content: 'the key is [redacted]' } as never,
		reason: 'guardrail_rewritten',
	})
	await log.release(lease)
	await refreshIndex(sessions, id)
	const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)

	expect(
		await historyCommand.handler({
			rawArgs: ['--cwd', cwd, '--session', id],
			ctx,
		}),
	).toBe(0)

	const printed = write.mock.calls.map(([text]) => String(text)).join('')
	expect(JSON.parse(printed)).toEqual([
		{ role: 'user', content: 'what is the key' },
		{ role: 'assistant', content: 'the key is [redacted]' },
	])
	expect(printed).not.toContain('SECRET')
})
