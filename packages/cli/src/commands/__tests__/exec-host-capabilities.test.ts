/**
 * What the person's settings turn on reaches `namzu exec`, `namzu -p` and `exec --json` the same
 * way it reaches the terminal app: computer use when they turned it on (a run with nobody to ask
 * refuses whatever needs a person), the browser tools only when `--browser` asks for them.
 * These read the options the command hands the session builder; no session is real.
 */

import { describe, expect, it, vi } from 'vitest'

import { fakeAgentSession } from '../../tui/__fixtures__/agent-session.js'
import type { CommandContext } from '../types.js'

let sessionOptions: Record<string, unknown> | undefined
const sessionStub = fakeAgentSession({
	send: () =>
		(async function* () {
			yield { kind: 'done', text: 'ok', stopReason: 'end_turn' } as never
		})(),
})

vi.mock('../../integrations/trust/store.js', () => ({
	isTrusted: () => true,
	trustDir: () => {},
}))

vi.mock('../../tui/agent.js', () => ({
	probeAgentSession: vi.fn(async () => ({
		preferences: { version: 3, providers: [{ id: 'mock' }], subagents: { active: [] } },
		detected: [],
	})),
	createAgentSession: vi.fn(async (_prefs: unknown, _detected: unknown, options: never) => {
		sessionOptions = options
		return sessionStub
	}),
}))

const { execCommand } = await import('../exec.js')

function context(config: object = {}, bare = false): CommandContext {
	return {
		formatter: { name: 'json' as const, print: () => {}, info: () => {}, error: () => {} },
		config,
		...(bare ? { bare: true } : {}),
	} as unknown as CommandContext
}

async function run(
	config: object,
	rawArgs: string[] = [],
	bare = false,
): Promise<Record<string, unknown>> {
	sessionOptions = undefined
	const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
	try {
		await execCommand.handler({ ctx: context(config, bare), rawArgs: [...rawArgs, 'hi'] })
	} finally {
		stdout.mockRestore()
	}
	return sessionOptions ?? {}
}

describe.each([
	['exec', [] as string[]],
	['exec --json', ['--json']],
])('%s and computer use', (_name, args) => {
	it('mounts the tool as the terminal does when the person turned it on, with nobody to ask', async () => {
		const seen = await run({ computerUse: { enabled: true, deniedApps: ['Banking'] } }, args)
		expect(seen.enableComputerUse).toBe(true)
		expect((seen.computerUseSwitch as () => boolean)()).toBe(true)
		expect(seen.computerUseUnattended).toBe(true)
		expect(seen.deniedComputerApps).toEqual(['Banking'])
		// Nobody can answer a question about a window, so it stays look-only.
		expect(seen.browserWindows).toBe('look')
	})

	it('has the switch off by default, which mounts no tool and costs no tokens', async () => {
		const seen = await run({}, args)
		expect((seen.computerUseSwitch as () => boolean)()).toBe(false)
		const off = await run({ computerUse: { enabled: false } }, args)
		expect((off.computerUseSwitch as () => boolean)()).toBe(false)
	})

	it('takes none of it under --bare, the minimal run', async () => {
		const seen = await run({ computerUse: { enabled: true } }, args, true)
		expect(seen).not.toHaveProperty('enableComputerUse')
	})
})

describe('the browser tools in a headless run', () => {
	const config = { browser: { defaultProfile: 'work', sites: { 'https://example.com': 'act' } } }

	it('are off unless --browser asks, whatever the saved setting says', async () => {
		expect(await run(config)).not.toHaveProperty('browser')
		expect(await run(config, ['--json'])).not.toHaveProperty('browser')
	})

	it('are left out by --bare even when --browser asks, as every extra is', async () => {
		for (const args of [['--browser'], ['--json', '--browser']]) {
			expect(await run(config, args, true)).not.toHaveProperty('browser')
		}
	})

	it('are mounted for one run by --browser, unattended, behind the same site rules', async () => {
		for (const args of [['--browser'], ['--json', '--browser']]) {
			const seen = await run(config, args)
			expect(seen.browser).toMatchObject({
				profile: 'work',
				mode: 'unattended',
				sites: { 'https://example.com': 'act', '*': 'ask' },
			})
			// A person would be asked about the sign-in page: nobody is, so it is not offered.
			expect(seen.browser).not.toHaveProperty('askPersonToSignIn')
			expect((seen.rules as unknown[]).length).toBeGreaterThan(0)
		}
	})
})
