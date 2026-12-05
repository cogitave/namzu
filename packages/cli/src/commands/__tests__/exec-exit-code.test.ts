import { describe, expect, it, vi } from 'vitest'
import { parse as parseYaml } from 'yaml'

import { type FormatName, createFormatter } from '../../output/index.js'
import { fakeAgentSession } from '../../tui/__fixtures__/agent-session.js'
import type { AgentSession } from '../../tui/agent.js'
import { execCommand } from '../exec.js'
import type { CommandContext } from '../types.js'

/**
 * `namzu exec` exited 0 for six ways of not finishing.
 *
 * `turn_failed` is emitted only from the kernel's throw path, so a turn stopped
 * by its token budget, its timeout, its iteration cap, a cancellation, or a
 * guardrail arrived as `turn_completed` — which this command mapped to "print
 * the text and return 0". The sharp case is the output guardrail: an answer
 * that was REFUSED exited 0 with empty text, so `namzu exec … > out.txt &&
 * deploy` went ahead on the empty file.
 */

// Typed as the real interface via the shared fixture, so a field added to
// `AgentSession` fails in the fixture rather than silently leaving this stub
// missing something production always sets.
const sessionStub = fakeAgentSession()

// These tests are about exit codes for a turn that STARTED. Standing in a
// trusted folder is the ordinary production state and is what they need; the
// gate that refuses an untrusted one is tested in
// `__tests__/headless-trust-gate.test.ts`.
vi.mock('../../integrations/trust/store.js', () => ({
	isTrusted: () => true,
	trustDir: () => {},
}))

vi.mock('../../tui/agent.js', () => ({
	probeAgentSession: vi.fn(async () => ({
		preferences: { version: 2, provider: 'mock', subagents: { active: [] } },
		detected: [],
	})),
	createAgentSession: vi.fn(async () => sessionStub),
}))

function contextCapturing(): {
	ctx: CommandContext
	printed: string[]
	errors: string[]
} {
	const printed: string[] = []
	const errors: string[] = []
	const ctx = {
		formatter: {
			name: 'text' as const,
			print: (d: unknown) => printed.push(String((d as { text?: string })?.text ?? d)),
			info: () => {},
			error: (e: unknown) => errors.push(String((e as { message?: string })?.message ?? e)),
		},
		config: {},
	} as unknown as CommandContext
	return { ctx, printed, errors }
}

function streaming(events: unknown[]): void {
	// Cast at the seam on purpose: these tests feed event shapes the union does
	// not admit, because the defect under test is how the command reacts to a
	// stream it did not expect.
	sessionStub.send = (() =>
		(async function* () {
			for (const e of events) yield e
		})()) as AgentSession['send']
}

async function runWith(events: unknown[]): Promise<{
	code: number
	printed: string[]
	errors: string[]
}> {
	streaming(events)
	const { ctx, printed, errors } = contextCapturing()
	const code = (await execCommand.handler({
		rawArgs: ['hello'],
		ctx,
	} as never)) as number
	return { code, printed, errors }
}

async function runEmptyInterruption(
	event: unknown,
	format: FormatName,
): Promise<{ code: unknown; stdout: string; stderr: string }> {
	streaming([event])
	const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
	const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
	try {
		const code = await execCommand.handler({
			rawArgs: format === 'json' ? ['--output-format', 'json', 'hello'] : ['hello'],
			ctx: {
				config: { quiet: true },
				formatter: createFormatter(format === 'yaml' ? 'yaml' : 'text', { quiet: true }),
			},
		} as never)
		return {
			code,
			stdout: stdout.mock.calls.map(([chunk]) => String(chunk)).join(''),
			stderr: stderr.mock.calls.map(([chunk]) => String(chunk)).join(''),
		}
	} finally {
		stdout.mockRestore()
		stderr.mockRestore()
	}
}

describe('namzu exec output for an interruption before any text', () => {
	const providerError = {
		kind: 'error',
		message: 'Request rejected',
		providerError: { providerId: 'mock', status: 400 },
	}
	it.each([
		{ subtype: 'provider_error', event: providerError, exit: 1 },
		{ subtype: 'error', event: { kind: 'error', message: 'Authentication failed' }, exit: 1 },
		{
			subtype: 'paused',
			event: {
				kind: 'paused',
				turnId: 'test-turn',
				checkpointId: '227436b6-3082-4bdc-a441-7e828e479876',
				reason: 'Provider overloaded',
			},
			exit: 75,
		},
	])('writes a final JSON result for $subtype', async ({ event, exit, subtype }) => {
		const { code, stdout, stderr } = await runEmptyInterruption(event, 'json')
		expect(code).toBe(exit)
		expect(stderr).not.toBe('')
		expect(stdout).not.toBe('')
		expect(JSON.parse(stdout)).toMatchObject({
			text: '',
			sessionId: expect.stringMatching(/\S/),
			subtype,
		})
	})

	it('writes a final YAML result for a provider error', async () => {
		const { code, stdout, stderr } = await runEmptyInterruption(providerError, 'yaml')
		expect(code).toBe(1)
		expect(stderr).not.toBe('')
		expect(parseYaml(stdout)).toMatchObject({
			text: '',
			sessionId: expect.stringMatching(/\S/),
			subtype: 'provider_error',
		})
	})

	it('leaves stdout empty in text mode for a provider error', async () => {
		const { code, stdout, stderr } = await runEmptyInterruption(providerError, 'text')
		expect(code).toBe(1)
		expect(stdout).toBe('')
		expect(stderr).toContain('Request rejected')
	})
})

describe('namzu exec exit code reflects whether the turn finished', () => {
	it('prints the settled answer without rejected answers or intermediate narration', async () => {
		const { code, printed } = await runWith([
			{ kind: 'delta', text: 'Inspecting files. ' },
			{ kind: 'delta', text: 'Everything is verified.' },
			{ kind: 'delta', text: 'Fixing the rejected candidate. ' },
			{ kind: 'delta', text: 'Verified the corrected behavior.' },
			{ kind: 'done', stopReason: 'end_turn', text: 'Verified the corrected behavior.' },
		])
		expect(code).toBe(0)
		expect(printed).toEqual(['Verified the corrected behavior.'])
	})

	it('respects an explicitly empty settled result after an output guardrail', async () => {
		const { code, printed } = await runWith([
			{ kind: 'delta', text: 'content the guardrail will block' },
			{ kind: 'done', stopReason: 'output_guardrail', text: '' },
		])
		expect(code).toBe(1)
		expect(printed).toEqual([''])
	})

	it('exits 0 when the model answered', async () => {
		const { code, printed } = await runWith([
			{ kind: 'delta', text: 'the answer' },
			{ kind: 'done', stopReason: 'end_turn' },
		])

		expect(code).toBe(0)
		expect(printed.join('')).toContain('the answer')
	})

	it('exits 1 when an output guardrail refused the answer', async () => {
		// The empty-output case. Exiting 0 here told a shell script the turn had
		// succeeded and handed it nothing.
		const { code, errors } = await runWith([{ kind: 'done', stopReason: 'output_guardrail' }])

		expect(code).toBe(1)
		expect(errors.join('')).toContain('output_guardrail')
	})

	it('exits 1 but still prints what it got when the iteration cap cut it short', async () => {
		// Partial output is real output — a caller who piped it wants what
		// there is. What they also need is for `$?` to say it is partial.
		const { code, printed, errors } = await runWith([
			{ kind: 'delta', text: 'half an ans' },
			{ kind: 'done', stopReason: 'max_iterations' },
		])

		expect(code).toBe(1)
		expect(printed.join('')).toContain('half an ans')
		expect(errors.join('')).toContain('partial')
	})

	it('still exits 1 on an explicit error event', async () => {
		const { code } = await runWith([{ kind: 'error', message: 'provider exploded' }])

		expect(code).toBe(1)
	})

	it('exits 75 on a pause, keeps partial output and names a resumable checkpoint', async () => {
		// 75 is EX_TEMPFAIL: a wrapper can tell "the provider said not now" from
		// a turn that failed, and wait instead of re-running into the same limit.
		const { code, printed, errors } = await runWith([
			{ kind: 'delta', text: 'useful partial answer' },
			{
				kind: 'paused',
				checkpointId: '227436b6-3082-4bdc-a441-7e828e479876',
				reason: 'slow down',
				explanation: {
					id: 'provider.rate_limit',
					message: 'The provider is rate limiting this turn.',
					hint: 'Wait before continuing.',
				},
			},
		])

		expect(code).toBe(75)
		expect(printed.join('')).toContain('useful partial answer')
		expect(errors.join('')).toContain('Reply paused [provider.rate_limit]')
		expect(errors.join('')).toContain('Checkpoint preserved: 227436b6-3082-4bdc-a441-7e828e479876')
		expect(errors.join('')).toContain('output above is partial')
	})
})

describe('namzu exec when auto mode could not get a verdict', () => {
	it('says why the turn stopped and exits 1', async () => {
		sessionStub.send = ((_messages: unknown, opts?: Parameters<AgentSession['send']>[1]) =>
			(async function* () {
				opts?.onAutoModeLimit?.({ limit: 'unavailable', reason: 'the check could not run' })
				yield { kind: 'done', stopReason: 'cancelled' }
			})()) as AgentSession['send']
		const { ctx, errors } = contextCapturing()
		const code = (await execCommand.handler({ rawArgs: ['hello'], ctx } as never)) as number
		expect(code).toBe(1)
		expect(errors.join('')).toContain('auto mode could not get a safety decision three times')
	})

	it('reads a cancelled turn as before when auto mode did not stop it', async () => {
		const { code, errors } = await runWith([{ kind: 'done', stopReason: 'cancelled' }])
		expect(code).toBe(1)
		expect(errors.join('')).toContain('turn did not finish normally: cancelled')
	})
})
