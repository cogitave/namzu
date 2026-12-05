import type { Message } from '@namzu/sdk'
import { beforeEach, expect, it, vi } from 'vitest'

import { runCli } from '../../cli.js'
import { fakeAgentSession } from '../../tui/__fixtures__/agent-session.js'
import { createAgentSession } from '../../tui/agent.js'

const submitted: Message[] = []

vi.mock('../../tui/agent.js', () => ({
	probeAgentSession: vi.fn(async () => ({
		preferences: { version: 2, provider: 'anthropic', subagents: { active: [] } },
		needsRepickReason: null,
		detected: [],
	})),
	createAgentSession: vi.fn(async () =>
		fakeAgentSession({
			send: async function* (messages) {
				submitted.push(...messages)
				yield { kind: 'done', stopReason: 'end_turn' }
			},
		}),
	),
}))

beforeEach(() => {
	vi.mocked(createAgentSession).mockClear()
	submitted.length = 0
})

async function run(command: string, args: readonly string[]) {
	const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
	const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
	try {
		const code = await runCli({
			argv: ['node', 'namzu', command, '--trust', '--no-session-persistence', ...args],
		})
		return {
			code,
			stderr: stderr.mock.calls.map(([chunk]) => String(chunk)).join(''),
			stdout: stdout.mock.calls.map(([chunk]) => String(chunk)).join(''),
		}
	} finally {
		stderr.mockRestore()
		stdout.mockRestore()
	}
}

it.each([
	{ command: 'exec', args: ['-z'], message: 'unknown option(s): -z' },
	{ command: 'exec', args: ['-m', 'x'], message: 'unknown option(s): -m' },
	{ command: 'exec', args: ['-x'], message: 'unknown option(s): -x' },
	{ command: '-p', args: ['-x'], message: 'unknown option(s): -x' },
	...['-f', '-q', '-v', '-V'].map((flag) => ({
		command: 'exec',
		args: flag === '-f' ? [flag, 'json'] : [flag],
		message: `${flag} is a global option, accepted before the command`,
	})),
])('$command refuses $args before creating a model session', async ({ command, args, message }) => {
	const result = await run(command, [...args, 'hello'])
	expect(createAgentSession).not.toHaveBeenCalled()
	expect(result.code).toBe(64)
	expect(result.stderr).toContain(message)
})

it.each([
	...['--permission-mode', '--output-schema', '--resume', '--model', '--provider', '--cwd'].flatMap(
		(flag) => [
			{ command: 'exec', args: ['--json', flag, ''], flag, json: true },
			{ command: 'exec', args: [`${flag}=`], flag, json: false },
			{ command: 'exec', args: ['--output-format=stream-json', flag, ' \t'], flag, json: true },
		],
	),
	{ command: 'exec', args: ['-r='], flag: '--resume', json: false },
	{ command: '-p', args: ['-r', ''], flag: '--resume', json: false },
])('$command refuses blank values in $args', async ({ command, args, flag, json }) => {
	const result = await run(command, ['hello', ...args])
	expect(result.code).toBe(64)
	expect(createAgentSession).not.toHaveBeenCalled()
	const message = `${flag} takes a non-empty value`
	if (json) {
		const events = result.stdout.trim().split('\n')
		expect(events.map((line) => JSON.parse(line))).toEqual([
			{ kind: 'error', message },
			{ kind: 'done' },
		])
	} else {
		expect(result.stderr).toContain(message)
	}
})

it.each([
	{ command: 'exec', args: ['--', '-z', 'hello'], text: '-z hello' },
	{ command: '-p', args: ['--', '-z', 'hello'], text: '-z hello' },
	{ command: 'exec', args: ['-5', 'degrees'], text: '-5 degrees' },
	{ command: 'exec', args: ['-', 'hello'], text: '- hello' },
])('$command sends $text as prompt text', async ({ command, args, text }) => {
	const result = await run(command, args)
	expect(result.code, result.stderr).toBe(0)
	expect(submitted).toEqual([expect.objectContaining({ role: 'user', content: text })])
})
