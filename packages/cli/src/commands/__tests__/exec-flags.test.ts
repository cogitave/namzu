/**
 * `namzu exec` accepts what `namzu exec --json` accepts.
 *
 * The two are the same headless one-shot and differ only in how they print, so
 * an option one takes and the other reads aloud to the model is a defect, not a
 * design. `exec` joined every argument into the prompt, which is the exact shape
 * already fixed once in the streaming sibling — `--cwd` was documented there,
 * unparsed, and silently ran in the process's own directory.
 */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { isEntityId } from '@namzu/sdk'
import { describe, expect, it, vi } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'

import { EXIT_USAGE } from '../../exit-codes.js'
import { fakeAgentSession } from '../../tui/__fixtures__/agent-session.js'
import { type AgentEvent, createAgentSession } from '../../tui/agent.js'
import { parseExecFlags } from '../exec-flags.js'
import { composePrompt, execCommand } from '../exec.js'
import type { CommandContext } from '../types.js'

const seen: {
	prompt: string | null
	cwd: string | undefined
	stateRoot: string | undefined
	scope: Record<string, unknown> | undefined
	provider: string | undefined
	model: string | undefined
	effort: string | undefined
} = {
	prompt: null,
	cwd: undefined,
	stateRoot: undefined,
	scope: undefined,
	provider: undefined,
	model: undefined,
	effort: undefined,
}

/**
 * What the stubbed session reports about project instructions.
 *
 * Mutable so a test can produce the case that matters — a file that is PRESENT
 * and was refused. Left empty, the reader below is a branch no test ever
 * enters, which is the state this whole file exists to catch elsewhere.
 */
const instructions: {
	loaded: readonly string[]
	skipped: readonly { path: string; reason: string }[]
} = { loaded: [], skipped: [] }

// The folder-trust gate is not what these tests are about: they exercise
// argument handling, and each runs in a fresh temp directory no operator has
// ever trusted. Standing in a trusted folder is the ordinary production state,
// so that is where they stand. The gate itself is tested in
// `__tests__/headless-trust-gate.test.ts`.
vi.mock('../../integrations/trust/store.js', () => ({
	isTrusted: () => true,
	trustDir: () => {},
}))

vi.mock('../../tui/agent.js', () => ({
	probeAgentSession: vi.fn(async () => ({
		preferences: {
			version: 3,
			providers: [{ id: 'mock' }],
			subagents: { active: [] },
		},
		needsRepickReason: null,
		detected: [],
	})),
	createAgentSession: vi.fn(
		async (
			prefs: { providers?: readonly { id?: string; model?: string }[] },
			_detected: unknown,
			opts?: { cwd?: string; stateRoot?: string; scope?: Record<string, unknown> },
		) => {
			seen.cwd = opts?.cwd
			seen.stateRoot = opts?.stateRoot
			seen.scope = opts?.scope
			// The head of the chain is what runs, so it is what this file asserts
			// on. Reading a flat `prefs.provider` here is how this fixture went
			// stale against production once already.
			seen.provider = prefs.providers?.[0]?.id
			seen.model = prefs.providers?.[0]?.model
			// Only what this file is about is spelled out: the instruction files
			// it drives assertions from, and a `send` that records the prompt.
			return fakeAgentSession({
				instructionFiles: instructions.loaded,
				skippedInstructionFiles: instructions.skipped,
				send: (messages, options) => {
					seen.effort = options?.effort
					// `Message.content` is a union, not a string: a tool result carries
					// blocks. The hand-written stub this replaced declared it as
					// `{ content: string }`, which type-checked only because it was
					// describing a message shape that does not exist. The prompt this
					// file asserts on is a user message, so anything else is `null`
					// rather than coerced into a string nobody sent.
					const first = messages[0]?.content
					seen.prompt = typeof first === 'string' ? first : null
					return (async function* () {
						yield { kind: 'done', stopReason: 'end_turn' } as AgentEvent
					})()
				},
			})
		},
	),
}))

function context(): { ctx: CommandContext; printed: string[]; errors: string[] } {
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

async function run(
	rawArgs: string[],
	setup?: () => void,
): Promise<{ code: number; errors: string[] }> {
	seen.prompt = null
	seen.cwd = undefined
	seen.stateRoot = undefined
	seen.scope = undefined
	seen.provider = undefined
	seen.model = undefined
	seen.effort = undefined
	instructions.loaded = []
	instructions.skipped = []
	setup?.()
	const { ctx, errors } = context()
	const code = (await execCommand.handler({ rawArgs, ctx } as never)) as number
	return { code, errors }
}

describe('headless reasoning effort', () => {
	it('parses the per-call output flag in both spellings and keeps it out of the prompt', () => {
		for (const args of [
			['--max-output-tokens', '32768', 'hello'],
			['--max-output-tokens=32768', 'hello'],
		]) {
			const flags = parseExecFlags(args)
			expect(flags.maxOutputTokens).toBe(32768)
			expect(flags.rest).toEqual(['hello'])
		}
	})
	it('uses exported model/effort defaults, with explicit flags winning', async () => {
		vi.stubEnv('NAMZU_PROVIDER', 'openai')
		vi.stubEnv('NAMZU_MODEL', 'env-model')
		vi.stubEnv('NAMZU_EFFORT_LEVEL', 'max')
		try {
			expect((await run(['--model', 'flag-model', '--effort', 'low', 'hello'])).code).toBe(0)
			expect(seen).toMatchObject({
				provider: 'openai',
				model: 'flag-model',
				effort: 'low',
				prompt: 'hello',
			})
		} finally {
			vi.unstubAllEnvs()
		}
	})
	it('forwards low to the turn instead of adding it to the prompt', async () => {
		const { code } = await run(['--effort', 'low', 'hello'])
		expect(code).toBe(0)
		expect(seen.effort).toBe('low')
		expect(seen.prompt).toBe('hello')
	})
})

describe('namzu exec reads its options instead of reciting them', () => {
	it.each([
		'model',
		'system-prompt',
		'append-system-prompt',
		'tools',
		'name',
		'skills',
		'allowed-tools',
	])('requires a value before the next option for --%s', (name) => {
		expect(() => parseExecFlags([`--${name}`, '--json', 'hi'])).toThrow(`--${name} takes a value`)
	})

	it('accepts a flag-shaped value with equals and a single dash with a space', () => {
		expect(parseExecFlags(['--model=--special', '--name', '-', 'hi'])).toMatchObject({
			model: '--special',
			name: '-',
			rest: ['hi'],
		})
	})

	it('works in --cwd and keeps it out of the prompt', async () => {
		const elsewhere = mkdtempSync(join(tmpdir(), 'namzu-run-cwd-'))
		try {
			const { code } = await run(['--cwd', elsewhere, 'fix', 'the', 'test'])

			expect(code).toBe(0)
			expect(seen.cwd).toBe(elsewhere)
			expect(seen.stateRoot).toBe(process.env.NAMZU_HOME)
			expect(isEntityId(seen.scope?.topicId, 'topic')).toBe(true)
			expect(isEntityId(seen.scope?.projectId, 'project')).toBe(true)
			expect(isEntityId(seen.scope?.tenantId, 'tenant')).toBe(true)
			expect(isEntityId(seen.scope?.sessionId, 'session')).toBe(true)
			// The whole point: the flag was previously the first two words the
			// model was asked to act on.
			expect(seen.prompt).toBe('fix the test')
		} finally {
			removeTempDir(elsewhere)
		}
	})

	it('takes --provider and --model over the stored preference', async () => {
		const { code } = await run(['--provider', 'openai', '--model', 'some-model', 'hello'])

		expect(code).toBe(0)
		expect(seen.provider).toBe('openai')
		expect(seen.model).toBe('some-model')
		expect(seen.prompt).toBe('hello')
	})

	it('refuses an option it does not know, with a usage exit code', async () => {
		// A shell caller reads `$?`; saying "--temperature 0.5" to the model and
		// exiting 0 is the failure this replaces.
		const { code, errors } = await run(['--temperature', '0.5', 'hello'])

		expect(code).toBe(EXIT_USAGE)
		expect(errors.join('')).toContain('--temperature')
		expect(seen.prompt).toBeNull()
	})

	it('refuses a --cwd that is not there rather than running in this one', async () => {
		const { code, errors } = await run(['--cwd', join(tmpdir(), 'namzu-run-no-such'), 'hello'])

		expect(code).toBe(EXIT_USAGE)
		expect(errors.join('')).toContain('--cwd does not exist')
		expect(seen.prompt).toBeNull()
	})

	it('lets `--` carry a prompt that begins with a dash', async () => {
		const { code } = await run(['--', '--force', 'is', 'part', 'of', 'the', 'question'])

		expect(code).toBe(0)
		expect(seen.prompt).toBe('--force is part of the question')
	})
})

describe('a pipe and a question are both the prompt', () => {
	// `cat notes.txt | namzu exec "summarise this"` read the three words and
	// silently dropped the file: piped input was consulted only when there was
	// no argument prompt. The turn succeeded and answered about nothing.
	it('keeps piped material alongside the question', () => {
		const prompt = composePrompt('summarise this', 'line one\nline two\n')

		expect(prompt).toContain('summarise this')
		expect(prompt).toContain('line one')
		expect(prompt).toContain('line two')
	})

	it('fences the piped material so it cannot read as part of the question', () => {
		// Without a boundary the last line of a long paste runs into the
		// instruction, and the model cannot tell the request from the material.
		const prompt = composePrompt('what is wrong here?', 'const x = 1')

		expect(prompt).toBe('what is wrong here?\n\n<stdin>\nconst x = 1\n</stdin>')
	})

	it('is just the pipe when no question was given', () => {
		expect(composePrompt('', 'do the thing')).toBe('do the thing')
	})

	it('is just the question when nothing was piped', () => {
		expect(composePrompt('do the thing', '')).toBe('do the thing')
		// No empty tag block either — a model shown `<stdin></stdin>` is being
		// told something was attached when nothing was.
		expect(composePrompt('do the thing', '   \n  ')).toBe('do the thing')
	})

	it('is empty when neither was given, so the caller can report it', () => {
		expect(composePrompt('', '')).toBe('')
	})
})

describe('the pipe reaches the model, not just the composer', () => {
	// composePrompt is pure and proves the shape. This proves the plumbing:
	// that piped bytes are actually READ when a prompt argument is present.
	// They were not — stdin was consulted only when the argument was absent —
	// and a unit test of the composer alone would pass with that defect intact.
	function withStdin(text: string | null, fn: () => Promise<void>): Promise<void> {
		const real = Object.getOwnPropertyDescriptor(process, 'stdin')
		const fake = text === null ? Readable.from([]) : Readable.from([Buffer.from(text)])
		Object.defineProperty(process, 'stdin', {
			configurable: true,
			get: () => Object.assign(fake, { isTTY: text === null }),
		})
		return fn().finally(() => {
			if (real) Object.defineProperty(process, 'stdin', real)
		})
	}

	it('sends the piped file alongside the question', async () => {
		await withStdin('the contents of notes.txt', async () => {
			const { code } = await run(['summarise this'])

			expect(code).toBe(0)
			expect(seen.prompt).toContain('summarise this')
			expect(seen.prompt).toContain('the contents of notes.txt')
		})
	})

	it('reads the pipe as the whole prompt for the `-` sentinel', async () => {
		await withStdin('the question is in here', async () => {
			const { code } = await run(['-'])

			expect(code).toBe(0)
			expect(seen.prompt).toBe('the question is in here')
		})
	})

	it('releases first-byte observers when an open pipe stays silent', async () => {
		const real = Object.getOwnPropertyDescriptor(process, 'stdin')
		const input = Object.assign(new PassThrough(), { isTTY: false })
		const readableBefore = input.rawListeners('readable')
		const endBefore = input.rawListeners('end')
		Object.defineProperty(process, 'stdin', {
			configurable: true,
			get: () => input,
		})
		try {
			const { code } = await run(['summarise this'])

			expect(code).toBe(0)
			expect(seen.prompt).toBe('summarise this')
			expect(input.rawListeners('readable')).toEqual(readableBefore)
			expect(input.rawListeners('end')).toEqual(endBefore)
		} finally {
			input.destroy()
			if (real) Object.defineProperty(process, 'stdin', real)
		}
	})
})

describe('an instruction file that was refused is named, not omitted', () => {
	// The session reports a refusal and `exec` has to print it. An empty loaded
	// list cannot distinguish "this project declares none" from "yours is a
	// symlink out of the tree and namzu would not read it", and those two want
	// opposite responses from whoever is reading the output.
	it('reports a skipped file and why, on stderr', async () => {
		const { code, errors } = await run(['hello'], () => {
			instructions.skipped = [
				{ path: '/repo/AGENTS.md', reason: 'it is a symlink to /etc/shadow, outside the project' },
			]
		})

		expect(code).toBe(0)
		const said = errors.join('\n')
		expect(said).toContain('AGENTS.md')
		expect(said, 'a refusal that does not say why sends the reader nowhere').toContain(
			'outside the project',
		)
	})

	it('says nothing when nothing was refused', async () => {
		const { errors } = await run(['hello'])

		expect(errors.join('\n')).not.toContain('skipped')
	})
})

describe('a flag that was never read is refused, not swallowed', () => {
	// `--instance` was parsed into a field nothing anywhere in the repo read.
	// A host passing it got the persona selection it asked for exactly never,
	// and was told exactly nothing — which is worse than an absent flag,
	// because an absent flag says so immediately.
	it('refuses --instance now that it means nothing', async () => {
		const { code, errors } = await run(['--instance', 'namzu-2', 'hello'])

		expect(code).toBe(EXIT_USAGE)
		expect(errors.join('')).toContain('--instance')
		expect(seen.prompt).toBeNull()
	})
})

it('forwards the automatic memory recall opt-out into the headless session', async () => {
	const { ctx } = context()
	const code = await execCommand.handler({
		rawArgs: ['hello'],
		ctx: { ...ctx, config: { memory: { recall: false } } },
	} as never)
	expect(code).toBe(0)
	expect(vi.mocked(createAgentSession).mock.lastCall?.[2]).toMatchObject({
		memory: { recall: false },
	})
})
