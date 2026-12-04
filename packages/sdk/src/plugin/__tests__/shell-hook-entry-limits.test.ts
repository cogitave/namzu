/**
 * A host can limit hook entries to some handler types and to name-list
 * matchers. A refusal happens at registration, names what was refused, and
 * leaves nothing attached. Nothing here waits on the clock.
 */

import { describe, expect, it, vi } from 'vitest'

import {
	type ShellHookHandler,
	type ShellHooksConfig,
	attachShellHooks,
	createShellHook,
	shellHookEntryLimitProblem,
} from '../shell-hook.js'

const cwd = '/work'
const http: ShellHookHandler = { type: 'http', url: 'https://example.invalid/hook' }
const command: ShellHookHandler = { type: 'command', command: 'true' }

function manager() {
	return { registerHook: vi.fn() }
}

describe('handlerTypes', () => {
	it('refuses an http entry before anything is attached and sends no request', () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch')
		const m = manager()
		const hooks = { pre_tool_use: [command, http] } as unknown as ShellHooksConfig
		expect(() => attachShellHooks(m, hooks, { cwd, handlerTypes: ['command'] })).toThrow(
			/http hook is refused.*only command hooks \(handlerTypes\)/,
		)
		expect(m.registerHook).not.toHaveBeenCalled()
		expect(fetchSpy).not.toHaveBeenCalled()
		fetchSpy.mockRestore()
	})

	it('refuses prompt and mcp_tool entries, and createShellHook throws the same refusal', () => {
		const options = { cwd, handlerTypes: ['command', 'http'] as const }
		expect(() =>
			createShellHook(
				'pre_tool_use',
				{ type: 'prompt', prompt: 'ok?' } as ShellHookHandler,
				options,
			),
		).toThrow(/prompt hook is refused/)
		expect(() =>
			createShellHook(
				'pre_tool_use',
				{ type: 'mcp_tool', server: 's', tool: 't' } as ShellHookHandler,
				options,
			),
		).toThrow(/mcp_tool hook is refused/)
	})

	it('reads an entry with no type as a command, and an empty list refuses everything', () => {
		expect(shellHookEntryLimitProblem({}, { handlerTypes: ['command'] })).toBeUndefined()
		expect(shellHookEntryLimitProblem({}, { handlerTypes: [] })).toMatch(
			/only none hooks|accepts only none/,
		)
	})

	it('accepts every type when the option is absent', () => {
		const m = manager()
		const hooks = { pre_tool_use: [command, http] } as unknown as ShellHooksConfig
		expect(attachShellHooks(m, hooks, { cwd })).toBe(2)
	})
})

describe('matcherForms: names', () => {
	const names = { cwd, matcherForms: 'names' as const }

	it('refuses (a+)+$ at registration', () => {
		const m = manager()
		const hooks = {
			pre_tool_use: [{ ...command, matcher: '(a+)+$' }],
		} as unknown as ShellHooksConfig
		expect(() => attachShellHooks(m, hooks, names)).toThrow(/matcher "\(a\+\)\+\$" is refused/)
		expect(m.registerHook).not.toHaveBeenCalled()
	})

	it.each(['Bash', 'Edit|Write', 'Edit, Write', 'mcp__server__*', 'Web*', '', '*', undefined])(
		'accepts the name-list form %j',
		(matcher) => {
			expect(shellHookEntryLimitProblem({ matcher }, { matcherForms: 'names' })).toBeUndefined()
			const m = manager()
			const entry = matcher === undefined ? command : { ...command, matcher }
			expect(
				attachShellHooks(m, { pre_tool_use: [entry] } as unknown as ShellHooksConfig, names),
			).toBe(1)
		},
	)

	it.each(['Bash.*', '^Bash$', 'a|(b)', 'Bash(git push *)', '[ab]', 'a+'])(
		'refuses the regular expression form %j',
		(matcher) => {
			expect(shellHookEntryLimitProblem({ matcher }, { matcherForms: 'names' })).toMatch(
				/is refused/,
			)
		},
	)

	it.each(['*Bash', 'a*b', 'a**', 'a*a*a*a*a*a*a*a*a*a*a*a*b', 'mcp__*__search'])(
		'refuses a star that is not one at the end: %j',
		(matcher) => {
			expect(shellHookEntryLimitProblem({ matcher }, { matcherForms: 'names' })).toMatch(
				/is refused/,
			)
		},
	)

	it.each(['a*', 'Edit|mcp__x__*', '*'])('allows a trailing star: %j', (matcher) => {
		expect(shellHookEntryLimitProblem({ matcher }, { matcherForms: 'names' })).toBeUndefined()
	})

	it('reads a matcher as before when the option is absent', () => {
		expect(shellHookEntryLimitProblem({ matcher: '(a+)+$' }, {})).toBeUndefined()
	})
})
