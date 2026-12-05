import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CostInfo } from '@namzu/sdk'
import { describe, expect, it, vi } from 'vitest'
import { discoverUserCommands, expandHeadlessCommand } from '../user-commands/store.js'

import {
	CLI_LOCAL_COMMANDS,
	type SlashCommand,
	type SlashContext,
	addSessionSpend,
	commandPickerDescription,
	didYouMean,
	initPrompt,
	kernelCommandDescriptors,
	matchSlashCommands,
	mergeHostCommands,
	parseSlash,
	renderContext,
	renderCost,
	renderPermissions,
	renderStatus,
	runSlash,
	slashTiming,
	statusRows,
} from './slashCommands.js'

/**
 * A cost record, built the way the kernel builds one.
 *
 * `unpricedTokens` defaults to 0 — "nothing is unaccounted for" — so a case
 * that does not mention it is asserting a fully-priced run rather than
 * accidentally describing an unknown one.
 */
function cost(totalCost: number, over: Partial<CostInfo> = {}): CostInfo {
	return { totalCost, cacheDiscount: 0, unpricedTokens: 0, ...over }
}

/**
 * The permission half of a context, for the same reason `context` exists below:
 * these were inline literals, so each new field had to be added to all four.
 */
function permissions(over: Partial<SlashContext['permissions']> = {}): SlashContext['permissions'] {
	return {
		currentMode: () => ({ mode: 'prompt', source: 'default' }),
		rules: [],
		neverPrompted: () => [],
		...over,
	}
}

function permissionsReadout(ctx: SlashContext) {
	return {
		kind: 'message' as const,
		content: renderPermissions(ctx.permissions, true),
	}
}

/**
 * A context with nothing interesting in it, plus whatever this test is about.
 *
 * Built through a helper rather than as literals so that a field added to
 * `SlashContext` lands in one place — the same reason `__fixtures__/agent-session.ts`
 * exists, and this file had two literals that would each have had to grow.
 */
function context(over: Partial<SlashContext> = {}): SlashContext {
	return {
		cwd: '/workspace/current',
		compaction: null,
		jobs: () => [],
		availableTools: () => [],
		sandbox: null,
		mcp: () => null,
		lastAssistantMessageId: () => null,
		providerSummary: null,
		modelSummary: null,
		usage: null,
		permissions: permissions(),
		instructionFiles: [],
		userCommands: [],
		configDebug: null,
		...over,
		reasoningEffort: over.reasoningEffort ?? {
			current: () => undefined,
			levels: undefined,
		},
	}
}

it('routes plugin inspection locally and includes it in the command catalogue', () => {
	expect(runSlash('/plugins', context())).toEqual({
		kind: 'plugins',
		list: false,
	})
	expect(runSlash('/plugins list', context())).toEqual({
		kind: 'plugins',
		list: true,
	})
	expect(runSlash('/plugins ledger', context())).toEqual({
		kind: 'plugins',
		list: false,
		name: 'ledger',
	})
	expect(runSlash('/plugins enable ledger', context())).toMatchObject({
		kind: 'message',
		content: 'Usage: /plugins [list|name]',
	})
	expect(CLI_LOCAL_COMMANDS.some((command) => command.name === 'plugins')).toBe(true)
})

it('routes worktree management locally with exact arguments', () => {
	expect(runSlash('/worktree', context())).toEqual({ kind: 'worktree', args: [] })
	expect(runSlash('/worktree fork review-fix', context())).toEqual({
		kind: 'worktree',
		args: ['fork', 'review-fix'],
	})
	expect(CLI_LOCAL_COMMANDS.some((command) => command.name === 'worktree')).toBe(true)
})

const ctx: SlashContext = context()

const ctxWithTools: SlashContext = context({
	availableTools: () => ['Bash', 'Read', 'Edit'],
	providerSummary: 'anthropic-personal (anthropic)',
	modelSummary: 'claude-opus-4-7',
})

describe('command-specific help', () => {
	function helpText(line: string, helpContext = ctx, commands = CLI_LOCAL_COMMANDS): string {
		const result = runSlash(line, helpContext, commands)
		expect(result?.kind).toBe('message')
		if (result?.kind !== 'message') throw new Error('Expected read-only help')
		expect(result.role).toBe('system')
		return result.content
	}

	it('uses the dispatch catalogue without invoking even a hidden or unavailable target', () => {
		const action = vi.fn(() => {
			throw new Error('Help must never run the target')
		})
		const unavailable = vi.fn(() => 'Connect a workspace first.')
		const custom: SlashCommand = {
			name: 'custom',
			description: 'An embedded command.',
			discoverable: false,
			help: { usage: ['/custom <path>'], details: ['A path may contain spaces.'] },
			unavailable,
			action,
		}
		const commands = [...CLI_LOCAL_COMMANDS, custom]
		const output = helpText('/help custom', context({ builtins: CLI_LOCAL_COMMANDS }), commands)
		expect(output).toContain('An embedded command.')
		expect(output).toContain('  /custom <path>')
		expect(output).toContain('A path may contain spaces.')
		expect(output).toContain('Unavailable: Connect a workspace first.')
		expect(unavailable).toHaveBeenCalledTimes(1)
		expect(action).not.toHaveBeenCalled()
	})

	it('accepts an optional slash and documents a target before its preconditions are met', () => {
		expect(helpText('/help /permissions')).toBe(helpText('/help permissions'))
		const feedback = helpText('/help feedback')
		expect(feedback).toContain('/feedback good|bad [note]')
		expect(feedback).toContain('Unavailable: Nothing to rate yet.')
	})

	it('lists the keyboard shortcuts with /help keys', () => {
		const output = helpText('/help keys')
		expect(output.split('\n')[0]).toBe('Keyboard shortcuts')
		expect(output).toContain('Alt+P')
		expect(output).toContain('Choose a model')
		expect(output).toContain('Ctrl+S')
		expect(output).toContain('Ctrl+_')
		expect(output).toContain('Alt+T')
	})

	it('uses the same catalogue for help, execution and availability checks', () => {
		const unavailable = vi.fn((current: SlashContext) =>
			current.builtins?.some((command) => command.name === 'custom')
				? undefined
				: 'Missing from catalogue.',
		)
		const action = vi.fn(() => ({ kind: 'none' as const }))
		const commands = [
			...CLI_LOCAL_COMMANDS,
			{ name: 'custom', description: 'Custom command.', unavailable, action },
		]
		const stale = context({ builtins: CLI_LOCAL_COMMANDS })
		expect(helpText('/help custom', stale, commands)).not.toContain('Unavailable:')
		expect(runSlash('/custom', stale, commands)).toEqual({ kind: 'none' })
		for (const [current] of unavailable.mock.calls) expect(current.builtins).toBe(commands)
		expect(action).toHaveBeenCalledWith(expect.objectContaining({ builtins: commands }), [])
	})

	it('does not execute any target while inspecting the complete local catalogue', () => {
		const action = vi.fn(() => {
			throw new Error('Command executed from help')
		})
		const commands = CLI_LOCAL_COMMANDS.map((command) =>
			command.name === 'help' ? command : { ...command, action },
		)
		for (const command of commands) {
			const output = helpText(`/help ${command.name}`, ctx, commands)
			expect(output).toContain(command.description)
			expect(output).toContain(`Usage:\n  /${command.name}`)
		}
		expect(action).not.toHaveBeenCalled()
	})

	it('does not invent positional syntax or flags from kernel prose and JSON schemas', () => {
		const commands = mergeHostCommands([
			{
				name: 'reports',
				description: 'Inspect tracked work.',
				hint: 'id, status and owner for each report',
			},
			{
				name: 'upload',
				description: 'Send chosen files.',
				hint: 'Choose files to send.',
				args: { type: 'object', properties: { files: { type: 'array' } } },
			},
		])
		const reports = helpText('/help reports', ctx, commands)
		expect(reports).toContain('Usage:\n  /reports\n\nid, status and owner for each report')
		const upload = helpText('/help upload', ctx, commands)
		expect(upload).toContain('Usage:\n  /upload [arguments]\n\nChoose files to send.')
		expect(upload).not.toContain('--files')
		expect(upload).not.toContain('properties')
	})

	it('keeps builtin precedence over a reserved user command with the same name', () => {
		const output = helpText(
			'/help permissions',
			context({
				userCommands: [
					{
						name: 'permissions',
						description: 'Must not override builtin help.',
						template: 'SECRET TEMPLATE',
						path: '/project/.namzu/commands/permissions.md',
						source: 'project',
						problem: 'Reserved command name.',
					},
				],
			}),
		)
		expect(output).toContain('Choose which actions need your approval.')
		expect(output).not.toContain('Must not override')
		expect(output).not.toContain('SECRET TEMPLATE')
	})

	it.each([
		{
			source: 'project' as const,
			template: 'PRIVATE $ARGUMENTS',
			usage: '/check [arguments]',
			label: 'Project command',
		},
		{
			source: 'user' as const,
			template: 'PRIVATE',
			usage: '/check',
			label: 'User command (all projects)',
		},
	])(
		'shows $source command scope and source without revealing its template',
		({ source, template, usage, label }) => {
			const output = helpText(
				'/help check',
				context({
					userCommands: [
						{
							name: 'check',
							description: 'Check the work.',
							template,
							source,
							path: '/absolute/path with spaces/check.md',
						},
					],
				}),
			)
			expect(output).toContain(`Usage:\n  ${usage}\n`)
			expect(output).toContain(`${label}: /absolute/path with spaces/check.md`)
			expect(output).toContain('sends its saved prompt to the model')
			expect(output).not.toContain('PRIVATE')
		},
	)

	it('shows a refused custom file and its problem without claiming it is runnable', () => {
		const output = helpText(
			'/help broken',
			context({
				userCommands: [
					{
						name: 'broken',
						description: 'Could not be read.',
						template: '',
						source: 'project',
						path: '/project/.namzu/commands/broken.md',
						problem: 'Invalid frontmatter.',
					},
				],
			}),
		)
		expect(output).toContain('/project/.namzu/commands/broken.md')
		expect(output).toContain('Unavailable: Invalid frontmatter.')
		expect(output).not.toContain('Usage:')
	})

	it('folds command names and returns guidance for unknown or extra input', () => {
		expect(helpText('/help PERMISSIONS')).toContain('/permissions\nChoose which actions')
		expect(helpText('/help absent')).toContain('Use /help to browse available commands.')
		expect(helpText('/help permissions auto')).toContain('Usage: /help [command]')
		expect(helpText('/help /')).toContain('Usage: /help [command]')
	})
})

describe('matchSlashCommands', () => {
	it('returns all commands for a bare slash', () => {
		expect(matchSlashCommands('/')).toEqual(
			CLI_LOCAL_COMMANDS.filter((command) => command.discoverable !== false),
		)
		expect(matchSlashCommands('/agent').map((command) => command.name)).toEqual([])
	})

	it('filters by name prefix (case-insensitive)', () => {
		const names = matchSlashCommands('/me').map((c) => c.name)
		expect(names).toContain('memory')
		expect(names).not.toContain('help')
		expect(matchSlashCommands('/MO').map((c) => c.name)).toContain('model')
	})

	it('returns [] once a space is typed (now entering arguments)', () => {
		expect(matchSlashCommands('/model ')).toEqual([])
		expect(matchSlashCommands('/skills foo')).toEqual([])
	})

	it('returns [] for non-slash input', () => {
		expect(matchSlashCommands('hello')).toEqual([])
		expect(matchSlashCommands('')).toEqual([])
	})

	it('returns [] when nothing matches the prefix', () => {
		expect(matchSlashCommands('/zzz')).toEqual([])
	})

	it('puts a fully typed command before longer names with the same prefix', () => {
		expect(
			matchSlashCommands('/clear')
				.map((command) => command.name)
				.slice(0, 1),
		).toEqual(['clear'])
		expect(matchSlashCommands('/clear').map((command) => command.name)[0]).toBe('clear')
	})
})

describe('parseSlash', () => {
	it('returns null for non-slash lines', () => {
		expect(parseSlash('hello world')).toBeNull()
		expect(parseSlash('')).toBeNull()
		expect(parseSlash('  ')).toBeNull()
	})

	it('tolerates leading whitespace', () => {
		expect(parseSlash('  /help')).toEqual({ name: 'help', args: [] })
	})

	it('splits args on whitespace', () => {
		expect(parseSlash('/model anthropic claude-opus-4-7')).toEqual({
			name: 'model',
			args: ['anthropic', 'claude-opus-4-7'],
		})
	})

	it('returns null for a bare slash', () => {
		expect(parseSlash('/')).toBeNull()
		expect(parseSlash('/ ')).toBeNull()
	})
})

describe('runSlash', () => {
	it('returns null for non-slash input', () => {
		expect(runSlash('plain message', ctx)).toBeNull()
	})

	it('reports unknown commands as system messages', () => {
		const r = runSlash('/nope', ctx)
		expect(r?.kind).toBe('message')
		if (r?.kind === 'message') expect(r.content).toContain('Unknown command')
	})

	it('answers /verify-change with one line that names /run, not "Unknown command"', () => {
		const r = runSlash('/verify-change', ctx)
		expect(r?.kind).toBe('message')
		if (r?.kind === 'message') {
			expect(r.content).toContain('/run')
			expect(r.content).not.toContain('Unknown command')
			expect(r.content).not.toContain('\n')
		}
		const help = runSlash('/help verify-change', ctx)
		expect(help?.kind === 'message' ? help.content : '').toContain('replaced by /run')
	})

	it('has no /run or /cmd command: both answer as unknown commands', () => {
		const names = CLI_LOCAL_COMMANDS.map((command) => command.name)
		expect(names).not.toContain('run')
		expect(names).not.toContain('cmd')
		expect(runSlash('/cmd', ctx)).toEqual({
			kind: 'message',
			role: 'system',
			content: 'Unknown command: /cmd. Try /help.',
		})
	})

	it('has /workflows but no /workflow command', () => {
		const names = CLI_LOCAL_COMMANDS.map((command) => command.name)
		expect(names).toContain('workflows')
		expect(names).not.toContain('workflow')
		const r = runSlash('/workflow audit', ctx)
		expect(r?.kind).toBe('message')
		if (r?.kind === 'message') expect(r.content).toContain('Unknown command: /workflow.')
	})

	it('/help opens a finite chooser over every registered command', () => {
		const r = runSlash('/help', ctx)
		expect(r?.kind).toBe('command-picker')
		if (r?.kind === 'command-picker') {
			expect(r.commands.map((command) => command.name)).toEqual(
				CLI_LOCAL_COMMANDS.filter((command) => command.discoverable !== false).map(
					(command) => command.name,
				),
			)
		}
	})

	it('/clear starts fresh and clears the screen', () => {
		expect(runSlash('/clear', ctx)).toEqual({
			kind: 'new-conversation',
			clearScreen: true,
		})
	})

	it('/new starts fresh without clearing the screen', () => {
		expect(runSlash('/new', ctx)).toEqual({
			kind: 'new-conversation',
			clearScreen: false,
		})
	})

	it('/archive opens a confirmation rather than mutating from the parser', () => {
		expect(runSlash('/archive', ctx)).toEqual({ kind: 'archive-picker' })
		expect(runSlash('/unarchive', ctx)).toEqual({ kind: 'unarchive' })
	})

	it('/copy returns a copy action for App to resolve against completed output', () => {
		expect(runSlash('/copy', ctx)).toEqual({ kind: 'copy' })
	})

	it('/raw toggles or selects plain transcript rendering and refuses unknown modes', () => {
		expect(runSlash('/raw', ctx)).toEqual({ kind: 'raw', enabled: 'toggle' })
		expect(runSlash('/raw on', ctx)).toEqual({ kind: 'raw', enabled: true })
		expect(runSlash('/raw OFF', ctx)).toEqual({ kind: 'raw', enabled: false })
		expect(runSlash('/raw maybe', ctx)).toEqual({
			kind: 'message',
			role: 'system',
			content: 'Usage: /raw [on|off]',
		})
	})

	it('/status config renders the launch-time winning source without a value', () => {
		const r = runSlash(
			'/status config',
			context({
				configDebug: {
					sources: {
						permissions: {
							kind: 'project-file',
							path: '/work/namzu.config.json',
						},
					},
				},
			}),
		)
		expect(r?.kind).toBe('message')
		if (r?.kind === 'message') {
			expect(r.content).toContain('permissions: project-file "/work/namzu.config.json"')
			expect(r.content).toContain('resolved values are deliberately omitted')
		}
	})

	it('/export opens its finite destination chooser or carries an explicit path', () => {
		expect(runSlash('/export', ctx)).toEqual({ kind: 'export-picker' })
		expect(runSlash('/export artifacts/session transcript.md', ctx)).toEqual({
			kind: 'export',
			path: 'artifacts/session transcript.md',
		})
	})

	it('/exit produces an exit action, and the old /quit spelling is gone', () => {
		expect(runSlash('/exit', ctx)).toEqual({ kind: 'exit' })
		expect(runSlash('/quit', ctx)).toMatchObject({ kind: 'message' })
		expect((runSlash('/quit', ctx) as { content: string }).content).toContain(
			'Unknown command: /quit',
		)
	})

	it('/status tools reports "no tools" when registry is empty', () => {
		const r = runSlash('/status tools', ctx)
		expect(r?.kind).toBe('message')
		if (r?.kind === 'message') expect(r.content).toContain('No tools registered')
	})

	it('/status tools lists registered tools when present', () => {
		const r = runSlash('/status tools', ctxWithTools)
		expect(r?.kind).toBe('message')
		if (r?.kind === 'message') {
			expect(r.content).toContain('Bash')
			expect(r.content).toContain('Read')
			expect(r.content).toContain('3')
		}
	})

	it('/model re-opens the picker (repick action)', () => {
		expect(runSlash('/model', ctxWithTools)).toEqual({ kind: 'repick' })
	})
})

describe('/stop and /tell, which the agents screen types into a session', () => {
	it('stop one row by its id', () => {
		expect(runSlash('/stop a:view-1', ctx)).toEqual({ kind: 'stop-node', id: 'a:view-1' })
		const usage = runSlash('/stop', ctx)
		expect(usage?.kind === 'message' ? usage.content : '').toContain('Usage: /stop <id>')
	})

	it('tell an agent a whole line', () => {
		expect(runSlash('/tell t:tess check the  retry test', ctx)).toEqual({
			kind: 'tell-node',
			id: 't:tess',
			text: 'check the retry test',
		})
		const usage = runSlash('/tell t:tess', ctx)
		expect(usage?.kind === 'message' ? usage.content : '').toContain('Usage: /tell')
	})

	it('stay out of the command list and out of what the model may run', () => {
		const names = matchSlashCommands('/').map((c) => c.name)
		expect(names).not.toContain('stop')
		expect(names).not.toContain('tell')
	})
})

describe('/cost days', () => {
	it('asks for the spend view, 30 days by default', () => {
		expect(runSlash('/cost days', context({ usage: null }))).toEqual({ kind: 'spend', days: 30 })
		expect(runSlash('/cost days 7', context({ usage: null }))).toEqual({ kind: 'spend', days: 7 })
	})

	it('refuses a count that is not a number of days, and names the usage', () => {
		for (const line of ['/cost days 0', '/cost days x', '/cost days 7 8', '/cost days 99999']) {
			const r = runSlash(line, context({ usage: null }))
			expect(r?.kind).toBe('message')
			if (r?.kind === 'message') expect(r.content).toContain('Usage: /cost days [n]')
		}
	})
})

describe('/cost', () => {
	it('says so plainly before any turn has reported usage', () => {
		const r = runSlash('/cost', context({ usage: null }))
		expect(r?.kind).toBe('message')
		if (r?.kind === 'message') expect(r.content).toContain('No usage reported yet')
	})

	it('prints exact figures rather than the status bar abbreviation', () => {
		const r = runSlash('/cost', context({ usage: { totalTokens: 12_345, cost: cost(0.0731) } }))
		expect(r?.kind).toBe('message')
		if (r?.kind === 'message') {
			// `12,345`, not `12.3k` — someone who asked wants the number.
			expect(r.content).toContain('12,345')
			// Four decimals, not `$0.07`. The kernel's own `describeCost` rounds
			// above a cent, which is why this command does not use it.
			expect(r.content).toContain('$0.0731')
		}
	})

	// The three states this command has to keep apart. Two of them used to
	// print the same sentence, and it was the wrong sentence for both.
	it('reports a measured zero as free, not as a missing price', () => {
		const r = runSlash('/cost', context({ usage: { totalTokens: 900, cost: cost(0) } }))
		if (r?.kind === 'message') {
			expect(r.content).toContain('measured zero')
			expect(r.content).toContain('Cost: $0.0000')
			// The old line said this about every zero, including this one.
			expect(r.content).not.toContain('no price')
		}
	})

	it('reports an unpriced run as not known, and says it is not a claim of free', () => {
		const r = runSlash(
			'/cost',
			context({
				usage: { totalTokens: 900, cost: cost(0, { unpricedTokens: 900 }) },
			}),
		)
		if (r?.kind === 'message') {
			expect(r.content).toContain('not known')
			expect(r.content).toContain('900 tokens')
			// The whole clause, not the word `not` — which appears in the
			// neighbouring sentence too, so asserting it alone held against a
			// version with this disclaimer deleted. Matched against the prose
			// with its wrapping collapsed: the sentence is the property, and
			// where the line happens to break is not.
			expect(r.content).toContain('no known price and are left out of the cost')
			// It must not read as the free case.
			expect(r.content).not.toContain('measured zero')
			// And it must not assert something about the provider that nothing
			// checked. The old copy did exactly that.
			expect(r.content).not.toContain('provider reported')
		}
	})

	it('gives the free and the unknown run different answers', () => {
		// The assertion the old code could not have passed: both turns have a
		// total of zero, and a reader has to be able to tell them apart. A test
		// that only checked one of them in isolation would have passed against
		// the single sentence that used to serve both.
		const free = runSlash('/cost', context({ usage: { totalTokens: 900, cost: cost(0) } }))
		const unknown = runSlash(
			'/cost',
			context({
				usage: { totalTokens: 900, cost: cost(0, { unpricedTokens: 900 }) },
			}),
		)
		if (free?.kind === 'message' && unknown?.kind === 'message') {
			expect(free.content).not.toBe(unknown.content)
		}
	})

	it('says a partly-priced run is a floor rather than the answer', () => {
		const r = runSlash(
			'/cost',
			context({
				usage: { totalTokens: 1_000, cost: cost(0.5, { unpricedTokens: 400 }) },
			}),
		)
		if (r?.kind === 'message') {
			expect(r.content).toContain('$0.5000')
			expect(r.content).toContain('400 tokens')
			expect(r.content).toContain('at least $0.5000')
		}
	})

	it('labels incomplete usage without claiming healthy unlimited branches are blocked', () => {
		const result = runSlash(
			'/cost',
			context({
				usage: {
					totalTokens: 10,
					cost: cost(1),
					budget: {
						limit: 0,
						ownTokens: 10,
						treeTokens: 15,
						reservedTokens: 0,
						remainingTokens: null,
						inFlightRequests: 1,
						unsettledChildren: 1,
						poisoned: false,
						unresolvedRequests: 1,
					},
				},
			}),
		)
		expect(result?.kind).toBe('message')
		if (result?.kind !== 'message') return
		expect(result.content).toContain('1 request without confirmed usage')
		expect(result.content).toContain('not a complete spend total')
		expect(result.content).not.toContain('Further spending is blocked')
	})
	it('says the number is spend and not context fill', () => {
		// The two were conflated once, in the gauge. A command that prints one
		// without naming which it is invites the same misreading back.
		const r = runSlash('/cost', context({ usage: { totalTokens: 10, cost: cost(1) } }))
		if (r?.kind === 'message') {
			expect(r.content).toContain('Latest reply')
			expect(r.content).not.toContain('own model calls')
			expect(r.content).not.toContain('Context:')
			expect(r.content).not.toContain('across every turn')
		}
	})
})

describe('/permissions rules', () => {
	it('answers usage for a bad group and lists denials from the session', () => {
		const bad = runSlash('/permissions rules nope', context())
		expect(bad).toMatchObject({
			kind: 'message',
			content: 'Usage: /permissions rules [allow|ask|deny]',
		})
		const denied = runSlash(
			'/permissions denied',
			context({
				recentDenials: () => [{ tool: 'bash', summary: 'curl x', reason: 'Sends data out.' }],
			}),
		)
		expect(denied).toMatchObject({ kind: 'message' })
		expect((denied as { content: string }).content).toContain('bash: curl x')
	})

	it('lists an allow held for this conversation that no file carries', () => {
		const reply = runSlash(
			'/permissions rules allow',
			context({
				rememberedAllows: () => [{ kind: 'prefix', tool: 'bash', prefix: 'git status' }],
			}),
		) as { content: string }
		expect(reply.content).toContain('bash(git status *)  (this conversation only)')
		expect(reply.content).not.toContain('Always asks')
	})

	it('asks for a complete add and remove', () => {
		for (const line of [
			'/permissions add allow',
			'/permissions add maybe Bash',
			'/permissions remove',
		]) {
			expect((runSlash(line, context()) as { content: string }).content).toMatch(/^Usage:/)
		}
	})

	it('lists the working folder and the added folders', () => {
		const out = runSlash('/permissions dirs', context({ directories: () => ['/extra'] }))
		expect((out as { content: string }).content).toContain('/workspace/current  (working folder)')
		expect((out as { content: string }).content).toContain('/extra')
	})
})

describe('/permissions', () => {
	it('opens the finite chooser when no mode is typed', () => {
		expect(runSlash('/permissions', context())).toEqual({
			kind: 'permission-mode-picker',
		})
	})

	it('parses an explicit session mode instead of sending it to the model', () => {
		expect(runSlash('/permissions strict', context())).toEqual({
			kind: 'permission-mode',
			mode: 'strict',
		})
		expect(runSlash('/permissions prompt', context())).toEqual({
			kind: 'permission-mode',
			mode: 'prompt',
		})
		// `auto` is the classifier mode, whose kernel name is `classify`.
		expect(runSlash('/permissions auto', context())).toEqual({
			kind: 'permission-mode',
			mode: 'classify',
		})
		expect(runSlash('/permissions bypass', context())).toEqual({
			kind: 'permission-mode',
			mode: 'bypass',
		})
	})

	it('guides an unknown mode back to the permission menu', () => {
		const result = runSlash('/permissions yolo', context())
		expect(result?.kind).toBe('message')
		if (result?.kind === 'message') {
			expect(result.content).toBe(
				'Usage: /permissions opens the permission menu. Choose a preset there, or use /permissions details to view rules.',
			)
		}
	})

	it('reports that unreviewed calls are asked about by default', () => {
		const r = permissionsReadout(context())
		if (r?.kind === 'message') expect(r.content).toContain('Ask before changes')
	})

	it('names the flag when approval is bypassed', () => {
		const r = permissionsReadout(
			context({
				permissions: permissions({
					currentMode: () => ({ mode: 'bypass', source: 'launch-bypass' }),
				}),
			}),
		)
		expect(r?.kind).toBe('message')
		if (r?.kind === 'message') {
			expect(r.content).toContain('Bypass permissions')
			expect(r.content).toContain('Run everything without asking')
			expect(r.content).toContain('--dangerously-skip-permissions')
		}
	})

	it('names the configuration when it chose the mode', () => {
		const r = permissionsReadout(
			context({
				permissions: permissions({
					currentMode: () => ({ mode: 'classify', source: 'config-default' }),
				}),
			}),
		)
		expect(r?.kind).toBe('message')
		if (r?.kind === 'message') expect(r.content).toContain('permissions.defaultMode')
	})

	it('says auto is the terminal’s default when nothing chose it, and how to start asking', () => {
		const r = permissionsReadout(
			context({
				permissions: permissions({
					currentMode: () => ({ mode: 'classify', source: 'auto-default' }),
				}),
			}),
		)
		expect(r?.kind).toBe('message')
		if (r?.kind === 'message') {
			expect(r.content).toContain('Namzu’s default for the terminal')
			expect(r.content).toContain('permissions.defaultMode: prompt in ~/.namzu/config.yaml')
		}
	})

	it('says nothing of the default once the session has left auto', () => {
		const r = permissionsReadout(
			context({
				permissions: permissions({
					currentMode: () => ({ mode: 'prompt', source: 'auto-default' }),
				}),
			}),
		)
		if (r?.kind === 'message') expect(r.content).not.toContain('Namzu’s default for the terminal')
	})

	it('lists configured rules with their verb', () => {
		const r = permissionsReadout(
			context({
				permissions: permissions({
					rules: [
						{ type: 'deny_by_name', toolNames: ['bash'] },
						{ type: 'allow_by_name', toolNames: ['read', 'glob'] },
					],
				}),
			}),
		)
		if (r?.kind === 'message') {
			expect(r.content).toContain('deny')
			expect(r.content).toContain('bash')
			expect(r.content).toContain('allow')
			expect(r.content).toContain('read, glob')
		}
	})

	it('discloses the tools that never reach a prompt', () => {
		// Undiscoverable by using namzu: these calls simply never appear, so
		// their absence reads as "the agent did not use any".
		const r = permissionsReadout(
			context({
				permissions: permissions({
					neverPrompted: () => ['glob', 'read', 'task_create'],
				}),
			}),
		)
		if (r?.kind === 'message') {
			expect(r.content).toContain('Tools exempt from ordinary prompts')
			expect(r.content).toContain('glob, read, task_create')
			// Must not overclaim: a rule still outranks this, and a call flagged
			// destructive is prompted for even when it is on the list.
			expect(r.content).toContain('deny')
			expect(r.content).toContain('Destructive')
		}
	})

	it('describes a pattern rule instead of printing its type name', () => {
		// A `permissions` table compiles every per-pattern entry to
		// `custom_pattern`, so this is the shape of the commonest real config.
		// It used to render as the single word `custom_pattern`.
		const r = permissionsReadout(
			context({
				permissions: permissions({
					rules: [
						{
							type: 'custom_pattern',
							pattern: '^bash .*git push.*$',
							target: 'both',
							decision: 'deny',
						},
					],
				}),
			}),
		)
		if (r?.kind === 'message') {
			expect(r.content).toContain('deny')
			expect(r.content).toContain('git push')
			expect(r.content, 'printed the enum name').not.toContain('custom_pattern')
		}
	})

	it('describes an argument rule by naming the argument it tests', () => {
		const r = permissionsReadout(
			context({
				permissions: permissions({
					rules: [
						{
							type: 'argument_pattern',
							toolNames: ['bash'],
							argument: 'command',
							pattern: '^rm ',
							decision: 'deny',
						},
					],
				}),
			}),
		)
		if (r?.kind === 'message') {
			expect(r.content).toContain('bash')
			expect(r.content).toContain('command')
			expect(r.content).not.toContain('argument_pattern')
		}
	})

	it('points at the config in the syntax the config is actually written in', () => {
		// It said `[permissions] table`, which is TOML, in a file that is JSON.
		const r = permissionsReadout(context())
		if (r?.kind === 'message') {
			expect(r.content).toContain('namzu.config.json')
			expect(r.content, 'TOML syntax for a JSON file').not.toContain('[permissions]')
		}
	})

	it('names the safety gate, which outranks everything else on the page', () => {
		// The function claims to describe "what decides a tool call, in the order
		// it actually decides it", and used to begin one step in. The gate is
		// hardcoded on and no flag reaches it, so leaving it out let "a rule
		// decides first" read as the whole story.
		const r = permissionsReadout(context())
		if (r?.kind === 'message') {
			expect(r.content).toContain('safety gate')
			expect(r.content).toContain('every mode')
		}
	})

	it('states that a rule outranks the approval setting', () => {
		// The precedence people get wrong, and wrong in the dangerous direction:
		// assuming the bypass flag lifts a `deny` they wrote. It does not.
		const r = permissionsReadout(
			context({
				permissions: permissions({
					currentMode: () => ({ mode: 'auto', source: 'launch-bypass' }),
				}),
			}),
		)
		if (r?.kind === 'message') expect(r.content).toContain('Explicit deny rules')
	})
})

describe('/effort', () => {
	it('opens the exact chain menu in the TUI', () => {
		const result = runSlash(
			'/effort',
			context({
				providerSummary: 'openai (openai)',
				modelSummary: 'gpt-5.2',
				reasoningEffort: {
					current: () => 'high',
					levels: ['none', 'low', 'medium', 'high', 'xhigh'],
				},
			}),
		)

		expect(result).toEqual({ kind: 'reasoning-effort-picker' })
	})

	it('selects only an exact published level', () => {
		const ctx = context({
			providerSummary: 'openai (openai)',
			modelSummary: 'gpt-5.2',
			reasoningEffort: {
				current: () => undefined,
				levels: ['none', 'low', 'medium', 'high', 'xhigh'],
			},
		})

		expect(runSlash('/effort high', ctx)).toEqual({
			kind: 'reasoning-effort',
			effort: 'high',
		})
		const invalid = runSlash('/effort ultra', ctx)
		expect(invalid?.kind).toBe('message')
		if (invalid?.kind === 'message') expect(invalid.content).toContain('none|low|medium|high|xhigh')
	})

	it('takes hypermode as an option of any level, for this conversation', () => {
		const ctx = context({
			providerSummary: 'openai (openai)',
			modelSummary: 'gpt-5.2',
			reasoningEffort: {
				current: () => undefined,
				levels: ['none', 'low', 'medium', 'high', 'xhigh'],
			},
		})
		for (const level of ['none', 'low', 'high', 'xhigh'])
			expect(runSlash(`/effort ${level} hypermode on`, ctx)).toEqual({
				kind: 'reasoning-effort',
				effort: level,
				hypermode: true,
			})
		expect(runSlash('/effort high hypermode off', ctx)).toEqual({
			kind: 'reasoning-effort',
			effort: 'high',
			hypermode: false,
		})
		expect(runSlash('/effort default hypermode on', ctx)).toEqual({
			kind: 'reasoning-effort',
			effort: null,
			hypermode: true,
		})
		// Only the mode: the level is left where it is.
		expect(runSlash('/effort hypermode on', ctx)).toEqual({ kind: 'hypermode', enabled: true })
		expect(runSlash('/effort hypermode off', ctx)).toEqual({ kind: 'hypermode', enabled: false })
		const bad = runSlash('/effort high hypermode maybe', ctx)
		expect(bad?.kind).toBe('message')
		if (bad?.kind === 'message') expect(bad.content).toContain('[hypermode on|off]')
	})

	it('never resolves the hypermode name, or its old name, as an effort token', () => {
		// The mode is a session setting layered above effort, not a level the
		// provider published — /effort must refuse it exactly like any other
		// unpublished token.
		const ctx = context({
			providerSummary: 'openai (openai)',
			modelSummary: 'gpt-5.2',
			reasoningEffort: {
				current: () => undefined,
				levels: ['none', 'low', 'medium', 'high', 'xhigh'],
			},
		})
		for (const token of ['hypermode', 'orchestrate']) {
			const result = runSlash(`/effort ${token}`, ctx)
			expect(result?.kind).toBe('message')
			if (result?.kind === 'message') expect(result.content).toContain('none|low|medium|high|xhigh')
		}
	})

	it('can restore the provider default even when no exact menu is known', () => {
		const ctx = context({
			providerSummary: 'gateway (openai-compatible)',
			modelSummary: 'future-model',
			reasoningEffort: { current: () => 'high', levels: undefined },
		})

		expect(runSlash('/effort default', ctx)).toEqual({
			kind: 'reasoning-effort',
			effort: null,
		})
		const selection = runSlash('/effort high', ctx)
		expect(selection?.kind).toBe('message')
		if (selection?.kind === 'message')
			expect(selection.content).toContain('has no reasoning levels to choose from')
	})

	it('reports an explicit empty menu as unsupported rather than unknown', () => {
		const result = runSlash(
			'/effort',
			context({
				providerSummary: 'deepseek (deepseek)',
				modelSummary: 'deepseek-v4-flash',
				reasoningEffort: { current: () => undefined, levels: [] },
			}),
		)

		expect(result).toEqual({ kind: 'reasoning-effort-picker' })
	})
})

describe('/fast and /ultrafast', () => {
	it('toggle with no argument', () => {
		expect(runSlash('/fast', context())).toEqual({ kind: 'fast-mode', tier: 'fast' })
		expect(runSlash('/ultrafast', context())).toEqual({ kind: 'fast-mode', tier: 'ultrafast' })
	})

	it('take on and off, in any case, and set rather than toggle', () => {
		expect(runSlash('/fast on', context())).toEqual({ kind: 'fast-mode', tier: 'fast', on: true })
		expect(runSlash('/fast OFF', context())).toEqual({ kind: 'fast-mode', tier: 'fast', on: false })
		expect(runSlash('/ultrafast on', context())).toEqual({
			kind: 'fast-mode',
			tier: 'ultrafast',
			on: true,
		})
		expect(runSlash('/ultrafast off', context())).toEqual({
			kind: 'fast-mode',
			tier: 'ultrafast',
			on: false,
		})
	})

	it('answer any other argument with the usage line', () => {
		for (const arg of ['ultrafast', 'sideways', 'on off']) {
			expect(runSlash(`/fast ${arg}`, context())).toMatchObject({
				kind: 'message',
				content: 'Usage: /fast [on|off]',
			})
		}
		for (const arg of ['fast', 'maybe']) {
			expect(runSlash(`/ultrafast ${arg}`, context())).toMatchObject({
				kind: 'message',
				content: 'Usage: /ultrafast [on|off]',
			})
		}
	})

	describe('in the menu', () => {
		const names = (tiers: readonly ('fast' | 'ultrafast')[] | undefined, value = '/') =>
			matchSlashCommands(
				value,
				[],
				CLI_LOCAL_COMMANDS,
				context(tiers ? { speedTiers: () => tiers } : {}),
			)
				.map((c) => c.name)
				.filter((n) => n === 'fast' || n === 'ultrafast')

		it('lists only the tiers the model offers', () => {
			expect(names([])).toEqual([])
			expect(names(['fast'])).toEqual(['fast'])
			expect(names(['fast', 'ultrafast'])).toEqual(['fast', 'ultrafast'])
			expect(names(['ultrafast'])).toEqual(['ultrafast'])
		})

		it('hides both while the answer is not known, and lists everything with no context', () => {
			expect(names(undefined)).toEqual([])
			expect(matchSlashCommands('/ult').map((c) => c.name)).toEqual(['ultrafast'])
		})

		it('keeps /help listing both, with the reason on the one the model lacks', () => {
			const ctx = context({
				speedTiers: () => ['fast'],
				speedTierRefusal: (tier) => (tier === 'ultrafast' ? 'No ultrafast here.' : undefined),
			})
			const picker = runSlash('/help', ctx)
			expect(picker).toMatchObject({ kind: 'command-picker' })
			const rows = (picker as unknown as { commands: { name: string; problem?: string }[] })
				.commands
			expect(rows.find((r) => r.name === 'fast')?.problem).toBeUndefined()
			expect(rows.find((r) => r.name === 'ultrafast')?.problem).toBe('No ultrafast here.')
			expect(runSlash('/help ultrafast', ctx)).toMatchObject({
				content: expect.stringContaining('Unavailable: No ultrafast here.'),
			})
		})
	})

	it('typed while the model lacks the tier, answers with the reason, not Unknown command', () => {
		const ctx = context({
			speedTiers: () => [],
			speedTierRefusal: (tier) => `${tier} is not offered here.`,
		})
		expect(runSlash('/ultrafast', ctx)).toEqual({
			kind: 'message',
			role: 'system',
			content: 'ultrafast is not offered here.',
		})
		expect(runSlash('/fast', ctx)).toMatchObject({ content: 'fast is not offered here.' })
	})
})

describe('/hypermode', () => {
	it('describes the independent workflow switch in /help, not a pinned effort', () => {
		const result = runSlash('/help hypermode', context())
		expect(result?.kind).toBe('message')
		if (result?.kind !== 'message') return
		expect(result.content).toContain('never changes effort')
		expect(result.content).toContain('workflow tool')
		expect(result.content).not.toMatch(/xhigh|pins|delegat/i)
		// The tool is listed either way; only the model's permission changes.
		expect(result.content).toContain('still listed')
		expect(result.content).not.toMatch(/the tool is offered|off, it is not|allowed to use/i)
	})

	it('turns on with no argument, and never toggles', () => {
		expect(runSlash('/hypermode', context())).toEqual({ kind: 'hypermode', enabled: true })
	})

	it('sets an explicit state', () => {
		expect(runSlash('/hypermode on', context())).toEqual({ kind: 'hypermode', enabled: true })
		expect(runSlash('/hypermode off', context())).toEqual({ kind: 'hypermode', enabled: false })
	})

	it('rejects anything else as a usage error', () => {
		const result = runSlash('/hypermode maybe', context())
		expect(result?.kind).toBe('message')
		if (result?.kind === 'message') expect(result.content).toContain('Usage: /hypermode [on|off]')
	})
})

describe('/orchestrate, the deprecated alias of /hypermode', () => {
	it('does what /hypermode does, marked as the alias so App can say it is deprecated', () => {
		expect(runSlash('/orchestrate', context())).toEqual({
			kind: 'hypermode',
			enabled: true,
			via: 'orchestrate',
		})
		expect(runSlash('/orchestrate on', context())).toEqual({
			kind: 'hypermode',
			enabled: true,
			via: 'orchestrate',
		})
		expect(runSlash('/orchestrate off', context())).toEqual({
			kind: 'hypermode',
			enabled: false,
			via: 'orchestrate',
		})
	})

	it('rejects anything else with its own usage line', () => {
		const result = runSlash('/orchestrate maybe', context())
		expect(result?.kind).toBe('message')
		if (result?.kind === 'message') expect(result.content).toContain('Usage: /orchestrate [on|off]')
	})
})

describe('/init', () => {
	it('refuses without a provider, because it works by asking the agent', () => {
		const r = runSlash('/init', context({ providerSummary: null }))
		expect(r?.kind).toBe('message')
		if (r?.kind === 'message') expect(r.content).toContain('needs a provider')
	})

	it('drives a turn rather than printing at the user', () => {
		// The whole design: the kernel reads the tree and writes the file, so
		// this must be a prompt and not a CLI-side generator.
		const r = runSlash('/init', context({ providerSummary: 'mock (mock)' }))
		expect(r?.kind).toBe('prompt')
	})

	it('tells the agent to verify claims and omit what it cannot establish', () => {
		// An AGENTS.md of plausible inventions is worse than none, because the
		// next agent obeys it. If this instruction goes missing the command
		// still "works" and quietly gets worse, so it is pinned.
		const p = initPrompt([])
		expect(p).toContain('Verify every claim against the tree')
		expect(p).toContain('leave it out')
	})

	it('asks for a new file when the project has no instructions', () => {
		const p = initPrompt([])
		expect(p).toContain('no AGENTS.md yet')
		expect(p).not.toContain('Do not overwrite')
	})

	it('refuses to overwrite instructions that already exist, and names them', () => {
		const p = initPrompt(['/repo/AGENTS.md', '/repo/pkg/AGENTS.md'])
		expect(p).toContain('Do not overwrite')
		expect(p).toContain('/repo/AGENTS.md')
		expect(p).toContain('/repo/pkg/AGENTS.md')
		expect(p).not.toContain('no AGENTS.md yet')
	})
})

describe('the new commands are reachable', () => {
	it('/help offers them, so they are selectable without docs', () => {
		// Through the MERGED set, which is the whole claim: `/goal` is the
		// kernel's command, and it reaches `/help` with no edit to this
		// file. Deleting the merge makes this fail.
		const merged = mergeHostCommands(kernelCommandDescriptors())
		const r = runSlash('/help', { ...ctx, builtins: merged }, merged)
		expect(r?.kind).toBe('command-picker')
		if (r?.kind === 'command-picker') {
			const names = r.commands.map((command) => command.name)
			expect(names).toContain('cost')
			expect(names).toContain('permissions')
			expect(names).toContain('effort')
			expect(names).toContain('tasks')
			// `/expand` replaced a key. A key is discoverable by pressing it and a
			// command is not, so the entry that names it is load-bearing in a way
			// the others are not.
		}
	})

	it('autocomplete offers them', () => {
		const merged = mergeHostCommands(kernelCommandDescriptors())
		const names = (prefix: string) => matchSlashCommands(prefix, [], merged).map((c) => c.name)

		expect(names('/co')).toContain('cost')
		// The kernel's, reaching the dropdown with no edit to this file.
		expect(names('/ta')).toContain('tasks')
		expect(names('/per')).toContain('permissions')
		expect(names('/eff')).toContain('effort')
		expect(names('/ex')).toContain('export')
	})
})

describe('/login and /logout', () => {
	it('starts an attempt when typed on its own', () => {
		expect(runSlash('/login', ctx)).toEqual({ kind: 'login' })
	})

	it('finishes the attempt in flight when given an address or a code', () => {
		expect(runSlash('/login abc#xyz', ctx)).toEqual({
			kind: 'login',
			pasted: 'abc#xyz',
		})
		expect(runSlash('/login http://localhost:53692/callback?code=a&state=b', ctx)).toEqual({
			kind: 'login',
			pasted: 'http://localhost:53692/callback?code=a&state=b',
		})
	})

	it('treats a trailing space as a start, not an empty paste', () => {
		// An empty `pasted` would be sent onward as if it were an authorization
		// code, and refused by a token endpoint rather than by us.
		expect(runSlash('/login   ', ctx)).toEqual({ kind: 'login' })
	})

	it('keeps the whole argument rather than only the first word', () => {
		// A pasted address can arrive broken by a terminal wrap; dropping
		// everything after the first space would silently truncate the code.
		expect(runSlash('/login a b', ctx)).toEqual({
			kind: 'login',
			pasted: 'a b',
		})
	})

	it('opens logout selection bare and accepts exact provider targets', () => {
		expect(runSlash('/logout', ctx)).toEqual({ kind: 'logout' })
		expect(runSlash('/logout claude', ctx)).toEqual({
			kind: 'logout',
			target: 'anthropic',
		})
		expect(runSlash('/logout codex', ctx)).toEqual({
			kind: 'logout',
			target: 'codex',
		})
		expect(runSlash('/logout gemini', ctx)).toEqual({
			kind: 'logout',
			target: 'google',
		})
		expect(runSlash('/logout all', ctx)).toEqual({
			kind: 'logout',
			target: 'all',
		})
		expect(runSlash('/logout deepseek', ctx)).toEqual({
			kind: 'logout',
			target: 'key:deepseek',
		})
		expect(runSlash('/logout anthropic-key', ctx)).toEqual({
			kind: 'logout',
			target: 'key:anthropic',
		})
		expect(runSlash('/logout everything', ctx)).toEqual({
			kind: 'message',
			role: 'system',
			content: 'Usage: /logout [claude|codex|gemini|<provider>|all]',
		})
	})

	it('both appear in /help, or nobody finds them', () => {
		const help = runSlash('/help', ctx)
		expect(help?.kind).toBe('command-picker')
		if (help?.kind === 'command-picker') {
			expect(help.commands.map((command) => command.name)).toEqual(
				expect.arrayContaining(['login', 'logout']),
			)
		}
	})

	it('both are offered by autocomplete', () => {
		expect(matchSlashCommands('/log').map((c) => c.name)).toEqual(
			expect.arrayContaining(['login', 'logout']),
		)
	})
})

describe('/feedback', () => {
	const run = (args: string[], last: string | null) =>
		CLI_LOCAL_COMMANDS.find((c) => c.name === 'feedback')?.action(
			context({ lastAssistantMessageId: () => last }),
			args,
		)

	it('opens a finite chooser on the exact latest message when no rating is typed', () => {
		expect(run([], '35a4fa8b-a85f-420b-9dc7-b1f7a6f905c8')).toEqual({
			kind: 'feedback-picker',
			messageId: '35a4fa8b-a85f-420b-9dc7-b1f7a6f905c8',
		})
	})

	it('names the message it is rating', () => {
		// The id comes from the command, not from App re-deriving it later.
		// Re-deriving would open a window where the answer moved between the
		// check and the write — a rating landing on the wrong message.
		expect(run(['good'], '35a4fa8b-a85f-420b-9dc7-b1f7a6f905c8')).toEqual({
			kind: 'feedback',
			rating: 'good',
			messageId: '35a4fa8b-a85f-420b-9dc7-b1f7a6f905c8',
		})
	})

	it('carries a note when one is given', () => {
		expect(run(['bad', 'wrong', 'file'], '35a4fa8b-a85f-420b-9dc7-b1f7a6f905c8')).toEqual({
			kind: 'feedback',
			rating: 'bad',
			messageId: '35a4fa8b-a85f-420b-9dc7-b1f7a6f905c8',
			note: 'wrong file',
		})
	})

	it('refuses rather than inventing a message id when there is no answer yet', () => {
		// The case that matters. A feedback row is read later to answer "which
		// answers were bad"; one pointing at a synthesized id cannot be traced
		// back to what was said and is indistinguishable from a real one.
		const result = run(['good'], null)

		expect(result?.kind).toBe('message')
		expect((result as { content: string }).content).toMatch(/Nothing to rate/)
	})

	it('also refuses the bare chooser when there is no answer yet', () => {
		const result = run([], null)

		expect(result?.kind).toBe('message')
		expect((result as { content: string }).content).toMatch(/Nothing to rate/)
	})

	it('refuses a rating that is not one of the two', () => {
		const result = run(['meh'], '35a4fa8b-a85f-420b-9dc7-b1f7a6f905c8')

		expect(result?.kind).toBe('message')
		expect((result as { content: string }).content).toMatch(/good\|bad/)
	})
})

describe('/skills', () => {
	it('opens the activation chooser by default', () => {
		expect(runSlash('/skills', ctx)).toEqual({ kind: 'skills-manager' })
	})

	it('keeps explicit list and direct activation forms', () => {
		expect(runSlash('/skills list', ctx)).toEqual({ kind: 'list-skills' })
		expect(runSlash('/skills release-check', ctx)).toEqual({
			kind: 'load-skill',
			name: 'release-check',
		})
	})

	it('reserves save: a name, off and on', () => {
		expect(runSlash('/skills save', ctx)).toEqual({ kind: 'save-skill' })
		expect(runSlash('/skills save todo-report', ctx)).toEqual({
			kind: 'save-skill',
			name: 'todo-report',
		})
		expect(runSlash('/skills save off', ctx)).toEqual({ kind: 'skill-suggestions', on: false })
		expect(runSlash('/skills save ON', ctx)).toEqual({ kind: 'skill-suggestions', on: true })
		expect(runSlash('/skills new', ctx)).toEqual({ kind: 'new-skill', idea: '' })
	})

	it('refuses a save name the loader would refuse', () => {
		for (const name of ['Todo Report', 'todo_report', '-x', 'a'.repeat(65)]) {
			const action = runSlash(`/skills save ${name}`, ctx)
			expect(action).toMatchObject({ kind: 'message' })
			expect((action as { content: string }).content).toContain('is not a skill name')
		}
	})
})

describe('/cost and the context', () => {
	const cost = { totalCost: 0.05, unpricedTokens: 0 } as never
	it('prints how full the context is, with the provenance of both terms', () => {
		const text = renderCost(
			{
				totalTokens: 12_345,
				cost,
				context: { tokens: 54_000, windowTokens: 128_000, measured: true, windowAssumed: false },
			},
			null,
			true,
		)
		expect(text).toContain('Context: 54,000 / 128,000 tokens (42%)')
		expect(text).toContain('Counted by the provider; window declared by the provider or config')
	})

	it('marks an estimate as an estimate', () => {
		const text = renderCost(
			{
				totalTokens: 12_345,
				cost,
				context: { tokens: 54_000, windowTokens: 128_000, measured: false, windowAssumed: true },
			},
			null,
			true,
		)
		expect(text).toContain('(~42%)')
		expect(text).toContain('Estimated by Namzu; window assumed from a table or default')
	})

	it('says nothing about the context when the turn resolved no window', () => {
		const text = renderCost({ totalTokens: 12_345, cost })
		expect(text).not.toContain('Context:')
	})
})

describe('/memory', () => {
	it('opens stored memory when bare, and saves a fact when given one', () => {
		expect(runSlash('/memory', ctx)).toEqual({ kind: 'manage-memory' })
		expect(runSlash('/memory show', ctx)).toEqual({ kind: 'show-memory' })
		expect(runSlash('/memory the deploy key lives in 1Password', ctx)).toEqual({
			kind: 'remember',
			text: 'the deploy key lives in 1Password',
			scope: 'project',
		})
	})

	it('takes a stored-memory type for a project note, and refuses one for a user note', () => {
		expect(runSlash('/memory add --type feedback answer tersely', ctx)).toEqual({
			kind: 'remember',
			text: 'answer tersely',
			scope: 'project',
			memoryType: 'feedback',
		})
		expect(runSlash('/memory add --type opinion x', ctx)).toMatchObject({ kind: 'message' })
		expect(runSlash('/memory --user add --type user x', ctx)).toMatchObject({ kind: 'message' })
		expect(runSlash('/memory add --type', ctx)).toMatchObject({ kind: 'message' })
		expect(runSlash('/memory import-notes', ctx)).toEqual({ kind: 'import-notes' })
		expect(runSlash('/memory --user import-notes', ctx)).toMatchObject({ kind: 'message' })
		// A multiword note that merely starts with the word is still a note.
		expect(runSlash('/memory import-notes are manual', ctx)).toMatchObject({ kind: 'remember' })
	})
})

describe('commands that became keys or folded into another command', () => {
	it.each([
		'/expand',
		'/agent',
		'/clear-screen',
		'/mention',
		'/pwd',
		'/provider',
		'/tools',
		'/remember',
		'/title',
		'/skill',
		'/debug-config',
	])('%s is no longer a command', (command) => {
		const r = runSlash(command, ctx)
		expect(r).toMatchObject({ kind: 'message' })
		expect((r as { content: string }).content).toContain('Unknown command')
	})
})

/** `/context` asks the app for the grid; its plain text is what `renderContext` writes. */
function contextReport(command: string, ctx: SlashContext) {
	const action = runSlash(command, ctx)
	if (action?.kind !== 'context') return action
	return {
		kind: 'message' as const,
		content: renderContext(ctx.usage, ctx.compaction, action.details),
	}
}

describe('/context', () => {
	it('says there is nothing to report before a session', () => {
		const text = renderContext(null, null)
		expect(text).toContain('No context size yet')
		expect(text).not.toContain('Counted by the provider')
	})

	it('names the strategy, its thresholds and what the passes did', () => {
		const r = contextReport(
			'/context details',
			context({
				usage: {
					totalTokens: 50_000,
					cost: cost(0),
					context: { tokens: 7_000, windowTokens: 14_000, measured: true, windowAssumed: false },
				},
				compaction: {
					strategy: 'salience',
					softTarget: 0.5,
					triggerThreshold: 0.7,
					passes: 3,
					clearedResults: 4,
					stubbedNarrations: 2,
					summaries: 0,
					reclaimedTokens: 2_400,
				},
			}),
		)
		expect(r?.kind).toBe('message')
		if (r?.kind !== 'message') return
		expect(r.content).toContain('7,000 / 14,000 tokens (50%)')
		expect(r.content).toContain('Strategy: salience')
		expect(r.content).toContain('from 50%')
		expect(r.content).toContain('summarised at 70%')
		expect(r.content).toContain('Summarised 3 times')
		expect(r.content).toContain('Tool results cleared: 4')
		expect(r.content).toContain('Messages shortened: 2')
		expect(r.content).toContain('freeing about 2.4k tokens')
	})

	it('leaves the "freeing about" clause out when no reclaimed size is known', () => {
		const r = contextReport(
			'/context',
			context({
				usage: {
					totalTokens: 50_000,
					cost: cost(0),
					context: {
						tokens: 7_000,
						windowTokens: 14_000,
						measured: true,
						windowAssumed: false,
					},
				},
				compaction: {
					strategy: 'salience',
					softTarget: 0.5,
					triggerThreshold: 0.7,
					passes: 1,
					clearedResults: 0,
					stubbedNarrations: 0,
					summaries: 1,
					reclaimedTokens: 0,
				},
			}),
		)
		expect(r?.kind).toBe('message')
		if (r?.kind !== 'message') return
		expect(r.content).toContain('Summarised 1 time.')
		expect(r.content).not.toContain('freeing')
	})
})

describe('/tasks', () => {
	it('opens the Background dialog, under both of its names', () => {
		expect(runSlash('/tasks', context())).toEqual({ kind: 'tasks' })
		expect(runSlash('/bashes', context())).toEqual({ kind: 'tasks' })
	})

	it('lists /tasks and not /bashes or /jobs', () => {
		expect(matchSlashCommands('/').map((c) => c.name)).toContain('tasks')
		expect(matchSlashCommands('/').map((c) => c.name)).not.toContain('bashes')
		expect(runSlash('/jobs', context())?.kind).not.toBe('tasks')
	})

	it('keeps a plain list for noninteractive inspection', () => {
		const r = runSlash('/tasks list', context())
		expect(r?.kind).toBe('message')
		if (r?.kind !== 'message') return
		expect(r.content).toContain('No background tasks in this conversation')
	})

	it('lists each job with its state', () => {
		const r = runSlash(
			'/tasks list',
			context({
				jobs: () => [
					{
						id: 'b0000000a',
						command: 'npm run dev',
						status: 'running',
						startedAt: Date.now() - 5_000,
					},
					{
						id: 'b0000000b',
						command: 'npm test',
						status: 'exited',
						exitCode: 0,
						startedAt: Date.now() - 60_000,
					},
				],
			}),
		)
		expect(r?.kind).toBe('message')
		if (r?.kind !== 'message') return
		expect(r.content).toContain('2 background commands in this conversation')
		expect(r.content).toMatch(/running for \d+s\s+npm run dev/)
		expect(r.content).toMatch(/exited 0\s+npm test/)
		// The person never sees the model-facing id.
		expect(r.content).not.toMatch(/b0000000[ab]/)
	})
})

describe('/tasks list with timers', () => {
	it('lists pending timers with the time left and the prompt, never the id', () => {
		const r = runSlash(
			'/tasks list',
			context({
				timers: () => [
					{
						id: 'a1b2c3',
						schedule: 'in 3 minutes',
						prompt: 'remind me to stretch',
						recurring: false,
						nextFireAt: new Date(Date.now() + 179_000).toISOString(),
					},
					{
						id: 'd4e5f6',
						schedule: 'every 10 minutes',
						prompt: 'check the build',
						recurring: true,
						nextFireAt: new Date(Date.now() + 90 * 60_000).toISOString(),
					},
				],
			}),
		)
		expect(r?.kind).toBe('message')
		if (r?.kind !== 'message') return
		expect(r.content).toContain('2 pending timers:')
		expect(r.content).toMatch(/once, in 3m\s+remind me to stretch/)
		expect(r.content).toMatch(/repeats, in 1h 30m\s+check the build/)
		expect(r.content).toContain('cancel a timer (x)')
		expect(r.content).not.toMatch(/a1b2c3|d4e5f6/)
	})
})

describe('/agents', () => {
	it('is not a command: the cockpit is reached from /tasks, the left arrow and the down arrow', () => {
		expect(matchSlashCommands('/ag').map((entry) => entry.name)).not.toContain('agents')
		expect(runSlash('/agents', context())?.kind).not.toBe('agents')
	})
})
describe('/abandon', () => {
	it('closes the parked turn with the reason the operator gave, or a default one', () => {
		expect(runSlash('/abandon wrong approach', context())).toEqual({
			kind: 'abandon',
			reason: 'wrong approach',
		})
		expect(runSlash('/abandon', context())).toEqual({
			kind: 'abandon',
			reason: 'Abandoned by the operator with /abandon.',
		})
	})
})

describe('/config tips', () => {
	it('switches the spinner tips on or off and refuses anything else', () => {
		expect(runSlash('/config tips off', context())).toEqual({ kind: 'spinner-tips', on: false })
		expect(runSlash('/config tips ON', context())).toEqual({ kind: 'spinner-tips', on: true })
		expect(runSlash('/config tips', context())).toEqual({ kind: 'spinner-tips', on: 'list' })
		expect(runSlash('/config tips list', context())).toEqual({ kind: 'spinner-tips', on: 'list' })
		expect(runSlash('/config tips maybe', context())).toMatchObject({
			kind: 'message',
			content: 'Usage: /config tips [on|off|list]',
		})
	})
})

describe('/config showTurnDuration', () => {
	it('switches the turn-end time line on or off', () => {
		expect(runSlash('/config showTurnDuration off', context())).toEqual({
			kind: 'turn-duration',
			on: false,
		})
		expect(runSlash('/config showTurnDuration on', context())).toEqual({
			kind: 'turn-duration',
			on: true,
		})
		expect(runSlash('/config showTurnDuration', context())).toEqual({
			kind: 'turn-duration',
			on: 'list',
		})
	})
})

describe('/config theme', () => {
	it('opens the picker, sets a name, and refuses anything else with the same usage as /theme', () => {
		expect(runSlash('/config theme', context())).toEqual({ kind: 'theme-picker' })
		expect(runSlash('/config theme light', context())).toEqual({ kind: 'theme', setting: 'light' })
		expect(runSlash('/config theme nope', context())).toEqual(runSlash('/theme nope', context()))
	})
})

describe('/config <setting>', () => {
	it('shows, sets and clears any described setting; subcommands still win', () => {
		const ctx = context()
		expect(runSlash('/config limits.maxIterations', ctx)).toEqual({
			kind: 'config-setting',
			key: 'limits.maxIterations',
		})
		expect(runSlash('/config limits.maxIterations 30', ctx)).toEqual({
			kind: 'config-setting',
			key: 'limits.maxIterations',
			text: '30',
		})
		expect(runSlash('/config limits.timeoutMs 1h 30m', ctx)).toMatchObject({ text: '1h 30m' })
		expect(runSlash('/config limits.maxIterations unset', ctx)).toEqual({
			kind: 'config-setting',
			key: 'limits.maxIterations',
			clear: true,
		})
		expect(runSlash('/config limits 5', ctx)).not.toMatchObject({ kind: 'config-setting' })
		expect(runSlash('/config limits.maxIteratons', ctx)).toMatchObject({
			kind: 'message',
			content: expect.stringContaining('limits.maxIterations'),
		})
	})
})

describe('/config entry', () => {
	it('opens settings and exposes source details without a model turn', () => {
		const ctx = context()
		expect(runSlash('/config', ctx)).toEqual({ kind: 'settings-picker' })
		expect(runSlash('/config sources', ctx)).toEqual(runSlash('/status config', ctx))
		expect(runSlash('/config unknown', ctx)).toMatchObject({
			kind: 'message',
			content: expect.stringContaining('/config [sources|limits|triggers|theme|motion|recap|tips]'),
		})
	})

	it('reads /config triggers on|off|list, and lists by default', () => {
		const ctx = context()
		expect(runSlash('/config triggers off', ctx)).toEqual({
			kind: 'composer-triggers',
			setting: 'off',
		})
		expect(runSlash('/config triggers ON', ctx)).toEqual({
			kind: 'composer-triggers',
			setting: 'on',
		})
		expect(runSlash('/config triggers', ctx)).toEqual({
			kind: 'composer-triggers',
			setting: 'list',
		})
		expect(runSlash('/config triggers maybe', ctx)).toMatchObject({
			kind: 'message',
			content: 'Usage: /config triggers [on|off|list]',
		})
	})
})

describe('/config recap and /recap', () => {
	it('reads /config recap on|off|list, and lists by default', () => {
		const ctx = context()
		expect(runSlash('/config recap off', ctx)).toEqual({ kind: 'recap-setting', setting: 'off' })
		expect(runSlash('/config recap ON', ctx)).toEqual({ kind: 'recap-setting', setting: 'on' })
		expect(runSlash('/config recap', ctx)).toEqual({ kind: 'recap-setting', setting: 'list' })
		expect(runSlash('/config recap maybe', ctx)).toMatchObject({
			kind: 'message',
			content: 'Usage: /config recap [on|off|list]',
		})
	})

	it('/recap asks for a recap now', () => {
		expect(runSlash('/recap', context())).toEqual({ kind: 'recap-now' })
	})
})

describe('/autocompact', () => {
	it('hands its words to the screen, which owns the change', () => {
		expect(runSlash('/autocompact off', context())).toEqual({
			kind: 'autocompact',
			args: ['off'],
		})
		expect(runSlash('/autocompact', context())).toEqual({ kind: 'autocompact', args: [] })
	})
})

describe('/compact with instructions', () => {
	it('carries the free text after the command', () => {
		expect(runSlash('/compact keep the failing test names', context())).toEqual({
			kind: 'compact',
			instructions: 'keep the failing test names',
		})
	})

	it('bare /compact has none', () => {
		expect(runSlash('/compact', context())).toEqual({ kind: 'compact' })
	})
})

describe('readouts say one plain thing per line', () => {
	it('keeps provider provenance out of the default /context card', () => {
		const text = renderContext(
			{
				totalTokens: 10,
				cost: cost(0),
				context: { tokens: 10, windowTokens: 128_000, measured: true, windowAssumed: true },
			},
			null,
		)
		expect(text).toContain('Context: 10 of 128k used (about 0%)')
		expect(text).not.toContain('Counted by the provider')
		expect(text).not.toContain('table or default')
		expect(text).not.toContain('cumulative')
	})

	it('leaves the id and the tool count out of the default /status card', () => {
		const rows = statusRows(
			context({ sessionId: '01a16d8c-ffff-4fff-8fff-0123456789ab' as never, cwd: '/srv/app' }),
		)
		const labels = rows.map(([label]) => label)
		expect(labels).not.toContain('Tools')
		expect(labels).not.toContain('Conversation')
		expect(
			renderStatus(context({ sessionId: 'abcdef12-ffff-4fff-8fff-0123456789ab' as never }), true),
		).toContain('Conversation: abcdef12-ffff-4fff-8fff-0123456789ab')
	})

	it('shows a long folder from home or its last folders, not clipped mid-name', () => {
		const rows = statusRows(
			context({
				cwd: '/tmp/a-very-long-parent/another-long-folder/yet-another/project',
				columns: 60,
			}),
		)
		const folder = rows.find(([label]) => label === 'Folder')?.[1] ?? ''
		expect(folder.length).toBeLessThanOrEqual(34)
		expect(folder).toMatch(/^…\/(.*\/)?project$/)
	})

	it('lets the one-line command list cut a description at its first clause', () => {
		expect(
			commandPickerDescription(
				'Inspect delegated agents; /agents available lists configured agents.',
			),
		).toBe('Inspect delegated agents')
		expect(commandPickerDescription('Ask for a workflow: the model writes a script.')).toBe(
			'Ask for a workflow',
		)
		expect(commandPickerDescription('Choose a model, or change providers.')).toBe(
			'Choose a model, or change providers',
		)
	})

	it('keeps every command description in the picker under the width it is drawn at', () => {
		const merged = mergeHostCommands(kernelCommandDescriptors())
		const r = runSlash('/help', { ...ctx, builtins: merged }, merged)
		expect(r?.kind).toBe('command-picker')
		if (r?.kind !== 'command-picker') return
		for (const command of r.commands) {
			// 100 columns leave about 70 for the description beside the name.
			expect(
				commandPickerDescription(command.description).length,
				command.name,
			).toBeLessThanOrEqual(64)
		}
	})
})

describe('/theme and /config motion', () => {
	it('opens the picker with no argument', () => {
		expect(runSlash('/theme', context())).toEqual({ kind: 'theme-picker' })
	})

	it('applies a named theme directly', () => {
		expect(runSlash('/theme light-ansi', context())).toEqual({
			kind: 'theme',
			setting: 'light-ansi',
		})
		expect(runSlash('/theme auto', context())).toEqual({ kind: 'theme', setting: 'auto' })
	})

	it('names the choices when the name is not a theme', () => {
		const result = runSlash('/theme neon', context())
		expect(result).toMatchObject({ kind: 'message', role: 'system' })
		expect(JSON.stringify(result)).toContain('dark-daltonized')
	})

	it('switches reduced motion with /config motion', () => {
		expect(runSlash('/config motion on', context())).toEqual({
			kind: 'reduced-motion',
			setting: 'on',
		})
		expect(runSlash('/config motion', context())).toEqual({
			kind: 'reduced-motion',
			setting: 'list',
		})
		expect(runSlash('/config motion maybe', context())).toMatchObject({ kind: 'message' })
	})
})

describe('/plan and /btw', () => {
	it('/plan switches to plan mode', () => {
		expect(runSlash('/plan', context())).toEqual({ kind: 'permission-mode', mode: 'plan' })
	})

	it('/plan with a description switches mode and sends the description next', () => {
		expect(runSlash('/plan add a retry to the uploader', context())).toEqual({
			kind: 'permission-mode',
			mode: 'plan',
			thenPrompt: 'add a retry to the uploader',
		})
	})

	it('/plan in plan mode says so, or sends the description as it is', () => {
		const inPlan = context({
			permissions: permissions({ currentMode: () => ({ mode: 'plan', source: 'session' }) }),
		})
		expect(runSlash('/plan', inPlan)).toEqual({
			kind: 'message',
			role: 'system',
			content: 'Already in plan mode.',
		})
		expect(runSlash('/plan split the module', inPlan)).toEqual({
			kind: 'prompt',
			text: 'split the module',
		})
	})

	it('/btw opens a side chat with or without an opening question', () => {
		expect(runSlash('/btw what port is it on?', context())).toEqual({
			kind: 'side-question',
			question: 'what port is it on?',
		})
		expect(runSlash('/btw', context())).toEqual({
			kind: 'side-question',
			question: '',
		})
	})
})

describe('a mistyped command', () => {
	const text = (line: string) => {
		const r = runSlash(line, ctx)
		return r?.kind === 'message' ? r.content : ''
	}

	it('suggests the one command it is nearest to', () => {
		expect(text('/abondon')).toBe('Unknown command: /abondon. Did you mean /abandon? Try /help.')
	})

	it('suggests nothing when no command is close', () => {
		expect(text('/zzzz')).toBe('Unknown command: /zzzz. Try /help.')
	})

	it('allows one slip in a short name and two in a longer one', () => {
		expect(didYouMean('hlp', ['help', 'hook'])).toBe(' Did you mean /help?')
		expect(didYouMean('hxxp', ['help'])).toBe('')
		expect(didYouMean('abandn', ['abandon'])).toBe(' Did you mean /abandon?')
	})

	it('suggests nothing when two names are equally close', () => {
		expect(didYouMean('cat', ['cap', 'car'])).toBe('')
	})
})

describe('a typed command whose text holds shell commands', () => {
	const withTemplate = (template: string) =>
		context({
			userCommands: [
				{
					name: 'ship',
					description: 'Ship it',
					template,
					path: '/p/.namzu/commands/ship.md',
					source: 'project',
					shellOrigin: 'project',
				},
			],
		})

	it('asks for them to be run before the text goes on, and has not run them itself', () => {
		expect(
			runSlash('/ship now', withTemplate('Branch: !`git branch` for $ARGUMENTS')),
		).toMatchObject({
			kind: 'prompt',
			text: 'Branch: !`git branch` for now',
			shell: { name: 'ship', origin: 'project' },
		})
	})

	it('sets no shell request when the text holds none', () => {
		const action = runSlash('/ship now', withTemplate('Ship $ARGUMENTS with `make`'))
		expect(action).toMatchObject({ kind: 'prompt', text: 'Ship now with `make`' })
		expect(action).not.toHaveProperty('shell')
	})

	it('keeps an argument from starting a command', () => {
		const action = runSlash('/ship !`rm -rf ~`', withTemplate('Ship $ARGUMENTS and !`date`'))
		expect(action).toMatchObject({ kind: 'prompt', text: 'Ship \\! `rm -rf ~` and !`date`' })
	})
})

describe('marketplaces that get no automatic update', () => {
	/**
	 * A `NAMZU_HOME` the command reads on its own: the marketplace records under `plugins/`
	 * and the user file that carries the plugin policy. Built per test, so nothing here reads
	 * the real one.
	 */
	function home(marketplaces?: Record<string, unknown>, config?: string): string {
		const root = mkdtempSync(join(tmpdir(), 'namzu-status-marketplaces-'))
		mkdirSync(join(root, 'plugins', 'marketplaces'), { recursive: true })
		const records = join(root, 'plugins', 'known_marketplaces.json')
		if (marketplaces !== undefined) writeFileSync(records, JSON.stringify(marketplaces))
		if (config !== undefined) writeFileSync(join(root, 'config.yaml'), config)
		return root
	}

	/** One recorded marketplace, as `marketplace add` leaves it. */
	function market(name: string, source: Record<string, unknown>): unknown {
		return { source: { source: 'github', ...source }, installLocation: `/marketplaces/${name}` }
	}

	/** Run with `NAMZU_HOME` pointed at `root`, and put it back afterwards. */
	function inHome<T>(root: string, run: () => T): T {
		const before = process.env.NAMZU_HOME
		process.env.NAMZU_HOME = root
		try {
			return run()
		} finally {
			if (before === undefined) delete process.env.NAMZU_HOME
			else process.env.NAMZU_HOME = before
			rmSync(root, { recursive: true, force: true })
		}
	}

	it('names each marketplace a refresh would skip, with the refresh’s reason', () => {
		const recorded = {
			ledger: market('ledger', { repo: 'acme/ledger' }),
			plane: market('plane', { repo: 'acme/plane', ref: 'a'.repeat(40) }),
			'team-tools': market('team-tools', { repo: 'acme/tools' }),
		}
		const root = home(recorded, 'plugins:\n  blockedMarketplaces:\n    - acme/tools\n')
		const rows = inHome(root, () => statusRows(context({ cwd: root })))
		const row = rows.find(([label]) => label === 'Marketplaces')
		expect(row?.[1]).toContain('plane: pinned at aaaaaaa')
		expect(row?.[1]).toContain('team-tools: refreshing it is turned off in your settings.')
		expect(row?.[1]).not.toContain('ledger')
	})

	it('stays silent when a refresh would update every marketplace', () => {
		const root = home({ ledger: market('ledger', { repo: 'acme/ledger' }) })
		const rows = inHome(root, () => statusRows(context({ cwd: root })))
		expect(rows.map(([label]) => label)).not.toContain('Marketplaces')
	})

	it('stays silent for a local marketplace the settings refuse, which a refresh re-reads anyway', () => {
		const root = home(
			{
				vendored: {
					source: { source: 'directory', path: '/opt/vendored' },
					installLocation: '/marketplaces/vendored',
				},
			},
			'plugins:\n  blockedMarketplaces:\n    - /opt/vendored\n',
		)
		const rows = inHome(root, () => statusRows(context({ cwd: root })))
		expect(rows.map(([label]) => label)).not.toContain('Marketplaces')
	})
})

describe('/resume, /copy and /cost arguments', () => {
	it('/resume passes the words through and stays bare without them', () => {
		expect(runSlash('/resume', context())).toEqual({ kind: 'resume' })
		expect(runSlash('/resume abc-123', context())).toEqual({ kind: 'resume', query: 'abc-123' })
		expect(runSlash('/resume "a b"', context())).toEqual({ kind: 'resume', query: 'a b' })
		expect(runSlash('/resume fix the login', context())).toEqual({
			kind: 'resume',
			query: 'fix the login',
		})
	})

	it('/copy takes a number: 1 is the latest, 2 the one before, anything else is refused', () => {
		expect(runSlash('/copy', context())).toEqual({ kind: 'copy' })
		expect(runSlash('/copy 1', context())).toEqual({ kind: 'copy' })
		expect(runSlash('/copy 2', context())).toEqual({ kind: 'copy', nth: 2 })
		for (const bad of ['0', '-1', 'two', '1.5', '2 3']) {
			expect(runSlash(`/copy ${bad}`, context())).toMatchObject({
				kind: 'message',
				content: expect.stringContaining('Usage: /copy [n]'),
			})
		}
	})

	it('/cost adds the conversation total beside the latest reply', () => {
		const cost = { totalCost: 0.05, cacheDiscount: 0, unpricedTokens: 0 } as never
		const total = addSessionSpend(addSessionSpend(null, { totalTokens: 100, cost }), {
			totalTokens: 250,
			cost,
		})
		expect(total).toEqual({ replies: 2, tokens: 350, totalCost: 0.1, unpricedTokens: 0 })
		const text = renderCost({ totalTokens: 250, cost }, null, false, total)
		expect(text).toContain('Latest reply\nTokens: 250')
		expect(text).toContain('This conversation (2 finished replies)\nTokens: 350\nCost: $0.1000')
		expect(renderCost({ totalTokens: 250, cost })).not.toContain('This conversation')
	})

	it('/cost after a resume shows the saved total, with the agents it started, and keeps adding', () => {
		const cost = { totalCost: 0.05, cacheDiscount: 0, unpricedTokens: 0 } as never
		// what the saved record says: $2.00 in all, $0.50 of it the agents'
		const seeded = {
			replies: 0,
			tokens: 90_000,
			totalCost: 2,
			unpricedTokens: 0,
			resumed: true,
			agents: { tokens: 20_000, totalCost: 0.5, unpricedTokens: 0 },
		}
		const next = addSessionSpend(seeded, { totalTokens: 100, cost })
		expect(next.totalCost).toBeCloseTo(2.05, 9)
		expect(next.resumed).toBe(true)
		const text = renderCost({ totalTokens: 100, cost }, null, false, next)
		expect(text).toContain('This conversation\nTokens: 90,100\nCost: $2.0500')
		expect(text).toContain('With the agents it started: $0.5000, already counted above.')
		expect(text).not.toContain('finished repl')
	})

	it('/cost does not call a partly priced total complete', () => {
		const cost = { totalCost: 0.02, cacheDiscount: 0, unpricedTokens: 40 } as never
		const total = addSessionSpend(null, { totalTokens: 100, cost })
		expect(renderCost({ totalTokens: 100, cost }, null, false, total)).toContain(
			'Cost: at least $0.0200',
		)
	})

	it('/cost reads the total from the context', () => {
		const cost = { totalCost: 0.05, cacheDiscount: 0, unpricedTokens: 0 } as never
		const sessionSpend = addSessionSpend(null, { totalTokens: 9, cost })
		const out = runSlash('/cost', { ...context(), usage: { totalTokens: 9, cost }, sessionSpend })
		expect(JSON.stringify(out)).toContain('This conversation')
	})
})

it('/keybindings asks the screen to open the shortcuts file and refuses arguments', () => {
	expect(runSlash('/keybindings', context())).toEqual({ kind: 'keybindings' })
	expect(runSlash('/keybindings now', context())).toMatchObject({
		kind: 'message',
		content: 'Usage: /keybindings',
	})
})

it.each([
	['/SKİ', 'skills'],
	['/SKI', 'skills'],
	['/İNİT', 'init'],
	['/INIT', 'init'],
])('matches %s in the slash palette', (query, name) => {
	expect(matchSlashCommands(query, []).map((command) => command.name)).toContain(name)
})

it('runs a folded command name and suggests a correction for a folded typo', () => {
	expect(runSlash('/SKİLLS', ctx)).toEqual({ kind: 'skills-manager' })
	expect(didYouMean('İNİX', ['init'])).toBe(' Did you mean /init?')
})

it('prefers exact saved commands over folded built-ins', () => {
	const root = mkdtempSync(join(tmpdir(), 'namzu-slash-spelling-'))
	try {
		const cwd = join(root, 'project')
		const directory = join(cwd, '.namzu', 'commands')
		mkdirSync(directory, { recursive: true })
		writeFileSync(
			join(directory, 'Review.md'),
			'---\ndescription: my own review checklist\n---\nRun MY CHECKLIST',
		)
		writeFileSync(join(directory, 'plán.md'), 'PLAN NOTE $ARGUMENTS')
		const builtins = CLI_LOCAL_COMMANDS.map((command) =>
			command.name === 'review' ? { ...command, immediate: true } : command,
		)
		const options = { cwd, home: join(root, 'home') }
		const names = builtins.map((command) => command.name)
		const userCommands = discoverUserCommands({ ...options, reserved: names })
		const commandContext = context({ userCommands })

		for (const [line, prompt] of [
			['/Review', 'Run MY CHECKLIST'],
			['/plán yarın', 'PLAN NOTE yarın'],
		] as const) {
			expect(runSlash(line, commandContext, builtins)).toMatchObject({
				kind: 'prompt',
				text: prompt,
			})
			expect(expandHeadlessCommand(line, { ...options, builtins: names })).toMatchObject({
				kind: 'expanded',
				prompt,
			})
		}
		expect(runSlash('/review', commandContext, builtins)).toEqual({ kind: 'review' })
		expect(runSlash('/PLAN', ctx)).toMatchObject({ kind: 'permission-mode', mode: 'plan' })
		expect(runSlash('/PLAN', commandContext, builtins)).toMatchObject({
			kind: 'permission-mode',
			mode: 'plan',
		})
		expect(slashTiming('/Review', userCommands, builtins)).toBe('queue')
		expect(slashTiming('/review', userCommands, builtins)).toBe('now')
		expect(
			matchSlashCommands('/Review', userCommands, builtins)
				.slice(0, 2)
				.map((command) => command.name),
		).toEqual(['Review', 'review'])
		expect(matchSlashCommands('/plán', userCommands, builtins)[0]?.name).toBe('plán')
		expect(runSlash('/help Review', commandContext, builtins)).toMatchObject({
			content: expect.stringContaining('my own review checklist'),
		})
		expect(runSlash('/help PLAN', commandContext, builtins)).toMatchObject({
			content: expect.stringContaining('Switch to plan mode'),
		})
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
})
