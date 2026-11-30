import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMonitorInbox } from '../../integrations/monitors/inbox.js'
import { fakeAgentSession } from '../../tui/__fixtures__/agent-session.js'
import type { AgentEvent, SessionMonitors } from '../../tui/agent.js'
import { execCommand } from '../exec.js'
import type { CommandContext } from '../types.js'

/**
 * `namzu exec` and a background command still running when the last turn ends.
 * The session here is a stub, so there is no provider and no per-turn history
 * lookup request to answer: the turns are scripted events.
 */

const sessionStub = fakeAgentSession()
const sends: unknown[][] = []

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

const done = (text: string) =>
	[{ kind: 'done', text, stopReason: 'end_turn' }] as unknown as AgentEvent[]

function turn(events: AgentEvent[]): AsyncIterable<AgentEvent> {
	return (async function* () {
		for (const e of events) yield e
	})()
}

/** A session whose one command stays running until the test ends it. */
function install(answers: AgentEvent[][]) {
	const inbox = createMonitorInbox()
	const state = { commands: 1, stopped: 0 }
	let subscribed: () => void = () => {}
	const waiting = new Promise<void>((resolve) => {
		subscribed = resolve
	})
	const monitors: SessionMonitors = {
		addEvent: (e) => inbox.addEvent(e),
		addEnd: (j, s) => inbox.addEnd(j, s),
		addExit: (j, o) => inbox.addExit(j, o),
		acknowledge: (ids) => inbox.acknowledge(ids),
		peek: () => inbox.peek(),
		take: () => inbox.take(),
		wakes: () => inbox.wakes(),
		get size() {
			return inbox.size
		},
		onChange: (l) => {
			subscribed()
			return inbox.onChange(l)
		},
		jobs: () => ({ commands: state.commands, monitors: 0 }),
		stopRunning: async () => {
			state.commands = 0
			state.stopped += 1
		},
		stats: () => ({ stdoutChars: 0 }),
	}
	const mutable = sessionStub as unknown as {
		monitors?: SessionMonitors
		send: (messages: unknown[]) => AsyncIterable<AgentEvent>
	}
	mutable.monitors = monitors
	mutable.send = (messages) => {
		sends.push(messages)
		return turn(answers.shift() ?? done(''))
	}
	return { inbox, state, waiting }
}

/** What the run wrote to stdout while `work` ran. */
async function stdoutOf<T>(
	work: () => Promise<T>,
): Promise<{ result: T; out: string; err: string }> {
	const chunks: string[] = []
	const errs: string[] = []
	const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
		chunks.push(String(chunk))
		return true
	})
	const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
		errs.push(String(chunk))
		return true
	})
	try {
		const result = await work()
		return { result, out: chunks.join(''), err: errs.join('') }
	} finally {
		spy.mockRestore()
		errSpy.mockRestore()
	}
}

function context(name: 'text' | 'json' = 'text') {
	const ctx = {
		formatter: {
			name,
			print: () => {},
			info: () => {},
			error: () => {},
		},
		config: {},
		logging: { level: 'info', format: 'text' },
	}
	return { ctx: ctx as unknown as CommandContext }
}

const exited = {
	id: 'b2',
	owner: 's',
	command: 'sh ./build.sh',
	status: 'exited' as const,
	exitCode: 0,
	startedAt: 0,
	exitedAt: 3000,
}

describe('exec and a background command still running after the last turn', () => {
	beforeEach(() => {
		sends.length = 0
	})
	afterEach(() => {
		vi.restoreAllMocks()
		vi.unstubAllEnvs()
	})

	it('stays open, starts one more turn when the command exits, and prints that answer', async () => {
		const { inbox, state, waiting } = install([done('started it'), done('build passed')])
		const { ctx } = context('json')
		const finished = stdoutOf(() =>
			execCommand.handler({ ctx, rawArgs: ['--output-format', 'json', 'build it'] } as never),
		)
		await waiting
		state.commands = 0
		inbox.addExit(exited)
		const { result, out } = await finished
		expect(result).toBe(0)
		expect(sends).toHaveLength(2)
		expect(JSON.parse(out)).toMatchObject({ text: 'build passed', backgroundWait: 'finished' })
	})

	it('stops the jobs at the ceiling, prints the line, and reports it in the result', async () => {
		// Only the ceiling's own timer is held back, so the run's other timers
		// (startup, flushing) keep working and the test fires the ceiling by hand.
		const ceiling: { fire?: () => void } = {}
		const realSetTimeout = globalThis.setTimeout
		vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
			fn: () => void,
			ms?: number,
			...rest: unknown[]
		) => {
			if (ms === 2000) {
				ceiling.fire = fn
				return 0 as unknown as ReturnType<typeof setTimeout>
			}
			return realSetTimeout(fn, ms, ...rest)
		}) as typeof setTimeout)
		vi.stubEnv('NAMZU_PRINT_BG_WAIT_CEILING_MS', '2000')
		const { state, waiting } = install([done('started it')])
		const { ctx } = context('json')
		const finished = stdoutOf(() =>
			execCommand.handler({ ctx, rawArgs: ['--output-format', 'json', 'build it'] } as never),
		)
		await waiting
		ceiling.fire?.()
		const { result, out, err } = await finished
		expect(result).toBe(0)
		expect(state.stopped).toBe(1)
		expect(err).toContain(
			'Background work still running 2s after the last turn (1 commands, 0 monitors); stopping it. Set NAMZU_PRINT_BG_WAIT_CEILING_MS=0 to wait with no limit.',
		)
		expect(sends).toHaveLength(1)
		expect(JSON.parse(out)).toMatchObject({ text: 'started it', backgroundWait: 'ceiling' })
	})

	it('leaves the field out of a run that had nothing to wait for', async () => {
		const { state } = install([done('plain')])
		state.commands = 0
		const { ctx } = context('json')
		const { out } = await stdoutOf(() =>
			execCommand.handler({ ctx, rawArgs: ['--output-format', 'json', 'hi'] } as never),
		)
		expect(JSON.parse(out)).not.toHaveProperty('backgroundWait')
	})

	it('puts the field on the last line of the --json stream', async () => {
		const { inbox, state, waiting } = install([done('started it'), done('build passed')])
		const { ctx } = context('json')
		const finished = stdoutOf(() =>
			execCommand.handler({ ctx, rawArgs: ['--json', 'build it'] } as never),
		)
		await waiting
		state.commands = 0
		inbox.addExit(exited)
		const { result, out } = await finished
		expect(result).toBe(0)
		const lines = out
			.split('\n')
			.filter((line) => line.startsWith('{'))
			.map((line) => JSON.parse(line) as Record<string, unknown>)
		expect(lines.at(-1)).toMatchObject({ kind: 'done', backgroundWait: 'finished' })
		expect(sends).toHaveLength(2)
	})
})
