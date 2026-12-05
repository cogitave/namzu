/**
 * A `SKILL.md` on disk reaches the model: listed in the prompt's manifest,
 * loaded through the `skill` tool, and visible as such in `exec --json`.
 *
 * Driven through the real `exec --json` handler and the real session; only the
 * provider is scripted. The script answers like a model that matched the
 * request to a description: it calls `skill` with the name it found in the
 * manifest, and only if it found it there — so the assertion covers the
 * manifest, the tool and the event stream in one road rather than three units.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { type ChatCompletionParams, MockLLMProvider, ProviderRegistry } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDir } from '../__fixtures__/temp-dir.js'

import type { CommandContext } from '../commands/types.js'
import { type DetectedProvider, PROVIDER_REGISTRY } from '../integrations/providers/index.js'
import { TextFormatter } from '../output/text.js'

vi.mock('../tui/agent.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../tui/agent.js')>()
	const providerId = 'anthropic' as const
	return {
		...actual,
		probeAgentSession: vi.fn(async () => ({
			preferences: {
				version: 3 as const,
				providers: [{ id: providerId, model: 'claude-sonnet-4-5' }],
				subagents: { active: [] as string[] },
			},
			needsRepickReason: null,
			credentialGap: null,
			detected: [
				{
					entry: PROVIDER_REGISTRY[providerId],
					source: { kind: 'env', envName: 'ANTHROPIC_API_KEY' },
					apiKey: 'not-a-real-key',
					alternatives: [],
				},
			] as DetectedProvider[],
		})),
	}
})

let cwd: string
let realStdin: PropertyDescriptor | undefined

beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), 'namzu-skill-reach-'))
	mkdirSync(join(cwd, '.git'))
	const dir = join(cwd, '.agents', 'skills', 'release-notes')
	mkdirSync(dir, { recursive: true })
	writeFileSync(
		join(dir, 'SKILL.md'),
		[
			'---',
			'name: release-notes',
			'description: Write release notes for this project. Use when asked for release notes or a changelog entry.',
			'argument-hint: [version]',
			'---',
			'Start every release note with the line RELEASE-NOTES-SKILL-WAS-HERE.',
		].join('\n'),
	)
	realStdin ??= Object.getOwnPropertyDescriptor(process, 'stdin')
	Object.defineProperty(process, 'stdin', {
		configurable: true,
		get: () => Object.assign(Readable.from([]), { isTTY: false }),
	})
})

afterEach(() => {
	vi.restoreAllMocks()
	if (realStdin) Object.defineProperty(process, 'stdin', realStdin)
	removeTempDir(cwd)
})

function systemText(params: ChatCompletionParams): string {
	return params.messages
		.filter((message) => message.role === 'system')
		.map((message) => (typeof message.content === 'string' ? message.content : ''))
		.join('\n')
}

/** Every message of a request, the hidden reminders included. */
function requestText(params: ChatCompletionParams): string {
	return params.messages
		.map((message) => (typeof message.content === 'string' ? message.content : ''))
		.join('\n')
}

async function execJson(
	prompt: string,
	config: Record<string, unknown> = {},
	load: readonly string[] = ['release-notes'],
	flags: readonly string[] = [],
) {
	const provider = new MockLLMProvider({
		nextTurn: (params, index) => {
			if (index === 0) {
				return requestText(params).includes('- release-notes: Write release notes')
					? {
							toolCalls: load.map((name) => ({
								id: `load-${name}`,
								name: 'skill',
								args: { name },
							})),
						}
					: { text: 'No skill matched.' }
			}
			return { text: 'RELEASE-NOTES-SKILL-WAS-HERE\n- fixed things' }
		},
	})
	vi.spyOn(ProviderRegistry, 'create').mockReturnValue({ provider } as never)
	const lines: string[] = []
	vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
		lines.push(String(chunk))
		return true
	})
	const { execCommand } = await import('../commands/exec.js')
	const ctx = {
		formatter: { name: 'text', print: () => {}, info: () => {}, error: () => {} },
		config,
	} as unknown as CommandContext
	await execCommand.handler({
		rawArgs: ['--json', '--trust', '--cwd', cwd, ...flags, prompt],
		ctx,
	} as never)
	vi.mocked(process.stdout.write).mockRestore()
	const events = lines
		.flatMap((chunk) => chunk.split('\n'))
		.filter((line) => line.trim().startsWith('{'))
		.map((line) => JSON.parse(line) as Record<string, unknown>)
	return { events, provider }
}

describe('explicitly requested skills', () => {
	const run = async (names: string, config: CommandContext['config'] = {}, json = false) => {
		const provider = new MockLLMProvider({ nextTurn: () => ({ text: 'Answer' }) })
		vi.spyOn(ProviderRegistry, 'create').mockReturnValue({ provider } as never)
		const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
		const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
		const { execCommand } = await import('../commands/exec.js')
		const code = await execCommand.handler({
			rawArgs: [
				...(json ? ['--json'] : ['--no-session-persistence']),
				'--trust',
				'--cwd',
				cwd,
				'--skills',
				names,
				'hi',
			],
			ctx: { config, formatter: new TextFormatter({ quiet: true }) },
		} as never)
		return { code, provider, stdout: stdout.mock.calls, stderr: stderr.mock.calls }
	}

	it.each(['nope', 'release-notes,nope'])(
		'rejects %s before making a model request',
		async (names) => {
			const { code, provider, stderr } = await run(names)
			expect(provider.requests).toHaveLength(0)
			expect(code).toBe(64)
			expect(stderr).toContainEqual(['Error: skill nope unknown\n'])
		},
	)

	it('reports a disabled skill', async () => {
		const { code, provider, stderr } = await run('release-notes', {
			skills: { disabled: ['release-notes'] },
		})
		expect(provider.requests).toHaveLength(0)
		expect(code).toBe(64)
		expect(stderr).toContainEqual([
			'Error: skill release-notes disabled by skills.disabled in the config\n',
		])
	})

	it('reports a file read failure', async () => {
		const dir = join(cwd, '.agents', 'skills', 'broken')
		mkdirSync(join(dir, 'SKILL.md'), { recursive: true })
		const { code, provider, stderr } = await run('broken')
		expect(provider.requests).toHaveLength(0)
		expect(code).toBe(64)
		expect(stderr).toContainEqual([
			expect.stringMatching(/^Error: skill broken unreadable: .*EISDIR/),
		])
	})

	it('reports missing skills in the JSON event stream', async () => {
		const { code, provider, stdout } = await run('release-notes,nope', {}, true)
		expect(provider.requests).toHaveLength(0)
		expect(code).toBe(64)
		expect(stdout.map(([line]) => JSON.parse(String(line)))).toEqual([
			{ kind: 'error', message: 'skill nope unknown' },
			{ kind: 'done' },
		])
	})

	it('injects the body of an available skill', async () => {
		const { code, provider } = await run('release-notes')
		expect(code).toBe(0)
		expect(systemText(provider.requests[0]!)).toContain('### Skill: release-notes')
		expect(systemText(provider.requests[0]!)).toContain('RELEASE-NOTES-SKILL-WAS-HERE')
	})
})

describe('a file skill', () => {
	it('is listed to the model and loaded through the skill tool, visibly in exec --json', async () => {
		const { events, provider } = await execJson('Write the release notes for 1.2.0')

		expect(events.filter((event) => event.kind === 'error')).toEqual([])
		const first = provider.requests[0]
		expect(first, 'the turn never reached the provider').toBeDefined()
		// Listed in a hidden reminder, not in the cached system prompt.
		expect(requestText(first!)).toContain('- release-notes: Write release notes')
		expect(systemText(first!)).not.toContain('release-notes')
		expect(first!.tools?.map((tool) => tool.function.name)).toContain('skill')

		expect(events).toContainEqual(
			expect.objectContaining({
				kind: 'tool-start',
				toolName: 'skill',
				summary: 'Read skill release-notes',
			}),
		)
		expect(events).toContainEqual(
			expect.objectContaining({
				kind: 'tool-end',
				toolName: 'skill',
				isError: false,
				output: expect.stringContaining('RELEASE-NOTES-SKILL-WAS-HERE'),
			}),
		)
		// The tool result carried the body back to the model.
		const results = provider.requests[1]?.messages.filter((message) => message.role === 'tool')
		expect(JSON.stringify(results)).toContain('RELEASE-NOTES-SKILL-WAS-HERE')
		expect(events.at(-1)).toMatchObject({ kind: 'done' })
	})

	it.each(['', 'read'])('omits guidance for tools excluded by --tools "%s"', async (only) => {
		const { provider } = await execJson('Hi', {}, [], ['--hand-back', '--tools', only])
		const first = provider.requests[0]!
		const tools = first.tools?.map((tool) => tool.function.name) ?? []
		if (only) expect(tools).toContain('read')
		else expect(tools).toEqual([])
		for (const tool of [
			'bash',
			'edit',
			'glob',
			'grep',
			'write',
			'Agent',
			'hand_back_task',
			'skill',
		]) {
			expect(tools).not.toContain(tool)
			expect(systemText(first)).not.toContain(`\`${tool}\``)
		}
		expect(systemText(first)).not.toContain('Handing a task back')
		expect(systemText(first)).not.toContain('Skills:')
		expect(systemText(first)).not.toContain('`wait_for_job`')
		expect(requestText(first)).not.toContain('available through the skill tool')
		expect(requestText(first)).not.toContain('- release-notes: Write release notes')
	})

	it('keeps guidance for tools offered by default', async () => {
		const { provider } = await execJson('Hi', {}, [], ['--hand-back'])
		const first = provider.requests[0]!
		for (const tool of ['bash', 'edit', 'glob', 'grep', 'write', 'Agent']) {
			expect(systemText(first)).toContain(`\`${tool}\``)
		}
		expect(systemText(first)).toContain('Handing a task back')
		expect(requestText(first)).toContain('available through the skill tool')
	})

	it('keeps skill and hand-back guidance when explicitly offered', async () => {
		const { provider } = await execJson(
			'Hi',
			{},
			['release-notes'],
			['--hand-back', '--tools', 'skill,hand_back_task'],
		)
		const first = provider.requests[0]!
		expect(systemText(first)).toContain('Handing a task back')
		expect(requestText(first)).toContain('available through the skill tool')
		expect(systemText(first)).not.toContain('`bash`')
	})

	it('is not offered when the config disables it', async () => {
		const { provider } = await execJson('Write the release notes for 1.2.0', {
			// Built-ins off too: they would bring the skill tool on their own.
			skills: { disabled: ['release-notes'], builtin: false },
		})

		const first = provider.requests[0]
		expect(systemText(first!)).not.toContain('release-notes')
		expect(first!.tools?.map((tool) => tool.function.name) ?? []).not.toContain('skill')
	})
})

/** What each `skill` call returned to the model, by the skill it loaded. */
function skillResults(provider: MockLLMProvider): Record<string, string> {
	const out: Record<string, string> = {}
	for (const message of provider.requests[1]?.messages ?? []) {
		if (message.role !== 'tool') continue
		const id = (message as { toolCallId?: string }).toolCallId ?? ''
		const content = (message as { content?: unknown }).content
		out[id.replace(/^load-/, '')] = typeof content === 'string' ? content : JSON.stringify(content)
	}
	return out
}

describe('the directory a loaded skill names (#536)', () => {
	const projectSkill = () => join(cwd, '.agents', 'skills', 'release-notes')
	// The suite's own application home (test-setup), never the operator's.
	const userSkillDir = () => join(process.env.NAMZU_HOME as string, 'skills', 'house-style')

	beforeEach(() => {
		mkdirSync(userSkillDir(), { recursive: true })
		writeFileSync(
			join(userSkillDir(), 'SKILL.md'),
			[
				'---',
				'name: house-style',
				'description: The house style. Use when writing anything user-facing.',
				'---',
				'Read references/style.md before writing.',
			].join('\n'),
		)
	})

	afterEach(() => {
		rmSync(userSkillDir(), { recursive: true, force: true })
	})

	it('is the directory the skill was read from, on the host', async () => {
		const { provider } = await execJson('Write the release notes for 1.2.0', {}, [
			'release-notes',
			'house-style',
		])

		const results = skillResults(provider)
		expect(results['release-notes']).toContain(`[Skill directory: ${projectSkill()}.`)
		expect(results['house-style']).toContain(`[Skill directory: ${userSkillDir()}.`)
	})

	it('is the mounted path inside the sandbox, and none for a skill the sandbox does not mount', async () => {
		const { events, provider } = await execJson(
			'Write the release notes for 1.2.0',
			{ sandbox: { enabled: true } },
			['release-notes', 'house-style'],
		)

		expect(events.filter((event) => event.kind === 'error')).toEqual([])
		const results = skillResults(provider)
		// The working directory is the sandbox's root, mounted at its own path.
		expect(results['release-notes']).toContain(`[Skill directory: ${projectSkill()}.`)
		// The user tier is not mounted: no host path the sandbox would refuse.
		expect(results['house-style']).toContain(
			"[This skill's directory is not reachable from your tools in this session",
		)
		expect(results['house-style']).not.toContain(userSkillDir())
		expect(results['house-style']).toContain('Read references/style.md before writing.')
	})
})
