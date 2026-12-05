import { describe, expect, it, vi } from 'vitest'

import type {
	Sandbox,
	SandboxExecOptions,
	SandboxExecResult,
} from '../../../types/sandbox/index.js'
import type { ToolContext } from '../../../types/tool/index.js'
import { BashTool } from '../bash.js'

/**
 * Every container worker streams its output a chunk at a time, and every
 * backend concatenated those chunks and returned the string when the
 * process exited. `ToolContext.report` — the channel that exists precisely
 * to answer "is it still working?" — had no caller anywhere in the tree.
 *
 * So a command that ran for eight minutes said nothing for eight minutes,
 * over a transport that had been reporting the whole time.
 *
 * These tests are about the wire between those two halves. They assert
 * that output reaches `report` BEFORE the command settles, because
 * reporting it afterwards is indistinguishable from not reporting it.
 */

/** A sandbox that emits the given chunks, then finishes. */
function streamingSandbox(chunks: Array<{ stream: 'stdout' | 'stderr'; data: string }>): {
	sandbox: Sandbox
	settle: () => void
} {
	let release: (() => void) | undefined
	const gate = new Promise<void>((resolve) => {
		release = resolve
	})

	const sandbox = {
		async exec(_cmd: string, _args: string[], options?: SandboxExecOptions) {
			for (const chunk of chunks) options?.onOutput?.(chunk)
			// Nothing has settled yet: anything asserted after this await
			// would prove only that the output arrived eventually.
			await gate
			return {
				stdout: chunks
					.filter((c) => c.stream === 'stdout')
					.map((c) => c.data)
					.join(''),
				stderr: '',
				exitCode: 0,
				timedOut: false,
				durationMs: 1,
			}
		},
	} as unknown as Sandbox

	return { sandbox, settle: () => release?.() }
}

function contextWith(sandbox: Sandbox, report?: ToolContext['report']): ToolContext {
	return {
		sessionId: '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b',
		turnId: '37ddff8e-e13f-4e57-937f-d048fa323f5e',
		workingDirectory: '/workspace',
		abortSignal: new AbortController().signal,
		env: {},
		log: () => {},
		sandbox,
		...(report ? { report } : {}),
	} as unknown as ToolContext
}

describe('a command running in a sandbox', () => {
	it('joins fragmented lines without mixing stdout and stderr', async () => {
		const report = vi.fn()
		const { sandbox, settle } = streamingSandbox([
			{ stream: 'stdout', data: 'compil' },
			{ stream: 'stderr', data: 'warning\n' },
			{ stream: 'stdout', data: 'ing module one\r' },
			{ stream: 'stdout', data: '\ncompleted\n' },
		])
		const pending = BashTool.execute(
			{ command: 'build', timeout: 1000 },
			contextWith(sandbox, report),
		)
		try {
			expect(report.mock.calls.map(([message]) => message)).toEqual([
				'compil',
				'warning',
				'compiling module one',
				'completed',
			])
		} finally {
			settle()
			await pending
		}
	})

	it('reports output while it is still running, not after it ends', async () => {
		const report = vi.fn()
		const { sandbox, settle } = streamingSandbox([
			{ stream: 'stdout', data: 'compiling module one\n' },
			{ stream: 'stdout', data: 'compiling module two\n' },
		])

		const pending = BashTool.execute(
			{ command: 'build', timeout: 1000 },
			contextWith(sandbox, report),
		)
		await Promise.resolve()

		// The assertion that matters. The command has NOT finished here.
		expect(report).toHaveBeenCalledWith(
			'compiling module one',
			undefined,
			expect.objectContaining({ outputLines: 1 }),
		)
		expect(report).toHaveBeenCalledWith(
			'compiling module two',
			undefined,
			expect.objectContaining({ outputLines: 2 }),
		)

		settle()
		await pending
	})

	it('sends one line rather than the whole chunk', async () => {
		// A progress slot renders one line and replaces it. Sending a chunk
		// sends a wall of text into a space that shows the first line of it.
		const report = vi.fn()
		const { sandbox, settle } = streamingSandbox([
			{ stream: 'stdout', data: 'first\nsecond\nthird\n' },
		])

		const pending = BashTool.execute(
			{ command: 'build', timeout: 1000 },
			contextWith(sandbox, report),
		)
		await Promise.resolve()

		expect(report).toHaveBeenCalledTimes(1)
		expect(report).toHaveBeenCalledWith(
			'third',
			undefined,
			expect.objectContaining({ outputLines: 3 }),
		)

		settle()
		await pending
	})

	it('does not cut a long coloured line inside an escape sequence', async () => {
		const report = vi.fn()
		const words = Array.from(
			{ length: 40 },
			(_, n) => `\u001b[38;2;255;106;0mword${n}\u001b[0m`,
		).join(' ')
		expect(words.length).toBeGreaterThan(300)
		const { sandbox, settle } = streamingSandbox([{ stream: 'stdout', data: words }])

		const pending = BashTool.execute(
			{ command: 'ls --color', timeout: 1000 },
			contextWith(sandbox, report),
		)
		await Promise.resolve()

		const message = report.mock.calls[0]?.[0] as string
		// What is left starts at a whole sequence or at plain text, never at the
		// tail of a colour code (";2;255;106;0m").
		expect(message.startsWith('\u001b[') || /^[A-Za-z]/.test(message)).toBe(true)
		expect(message.endsWith('word39\u001b[0m')).toBe(true)

		settle()
		await pending
	})

	it('says nothing for a chunk that is only whitespace', async () => {
		// Progress that says nothing still repaints the slot, so a build
		// emitting blank lines would flicker while conveying nothing.
		const report = vi.fn()
		const { sandbox, settle } = streamingSandbox([{ stream: 'stdout', data: '\n\n   \n' }])

		const pending = BashTool.execute(
			{ command: 'build', timeout: 1000 },
			contextWith(sandbox, report),
		)
		await Promise.resolve()

		expect(report).not.toHaveBeenCalled()

		settle()
		await pending
	})

	it('still returns the complete output, which is what the model is given', async () => {
		// Progress is ephemeral and excluded from the durable transcript.
		// If it ever became the tool's answer, the model would be handed a
		// status line instead of the command's output.
		const { sandbox, settle } = streamingSandbox([
			{ stream: 'stdout', data: 'first\n' },
			{ stream: 'stdout', data: 'second\n' },
		])

		const pending = BashTool.execute(
			{ command: 'build', timeout: 1000 },
			contextWith(sandbox, vi.fn()),
		)
		settle()
		const result = await pending

		expect(result.output).toContain('first')
		expect(result.output).toContain('second')
	})

	it('runs unchanged when the host supplies no progress channel', async () => {
		// `report` is optional on `ToolContext`. A host that never wired it
		// must not get a crash out of a tool trying to use it.
		const { sandbox, settle } = streamingSandbox([{ stream: 'stdout', data: 'output\n' }])

		const pending = BashTool.execute({ command: 'build', timeout: 1000 }, contextWith(sandbox))
		settle()
		const result = await pending

		expect(result.success).toBe(true)
		expect(result.output).toContain('output')
	})
})

describe('sandbox command evidence survives a failure', () => {
	it.each([
		{ timedOut: true, exitCode: 0, reason: 'timed out after 1000ms' },
		{ timedOut: false, exitCode: 2, reason: 'exited with code 2' },
	])('keeps both streams when $reason', async ({ timedOut, exitCode, reason }) => {
		const evidence: SandboxExecResult = {
			stdout: '3 tests failed\n',
			stderr: 'compiler diagnostics\n',
			exitCode,
			timedOut,
			durationMs: 1000,
			stdoutTruncated: true,
		}
		const sandbox = { exec: vi.fn(async () => evidence) } as unknown as Sandbox
		const result = await BashTool.execute({ command: 'build', timeout: 1000 }, contextWith(sandbox))

		expect(result.success).toBe(false)
		expect(result.error).toContain(reason)
		expect(result.output).toContain('STDOUT:\n3 tests failed')
		expect(result.output).toContain('STDERR:\ncompiler diagnostics')
		expect(result.output).toContain('truncated by the sandbox output cap')
		expect(result.output).not.toContain('re-run with a filter')
		expect(result.output).toContain('saved artifact or a read-only observation')
		expect(result.data).toMatchObject({
			exitCode,
			timedOut,
			sandboxed: true,
			stdoutTruncated: true,
		})
	})
})
