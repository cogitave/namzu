import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { MockLLMProvider, ProviderRegistry } from '@namzu/sdk'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import { removeTempDir } from '../__fixtures__/temp-dir.js'
import { runCli } from '../cli.js'

// Keep the real directory switch while supplying a checkout without launching Git.
vi.mock('../integrations/worktrees/launch.js', () => ({
	prepareLaunchWorktree: async (_cwd: string, name: string) => ({
		label: name,
		path: worktree,
		branch: `namzu/${name}`,
		created: true,
	}),
}))

let root: string
let checkout: string
let shared: string
let worktree: string
const originalCwd = process.cwd()

beforeAll(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-worktree-paths-')))
	checkout = join(root, 'checkout')
	shared = join(root, 'shared')
	worktree = join(root, 'managed', 'worktree')
	mkdirSync(worktree, { recursive: true })
	mkdirSync(checkout)
	mkdirSync(shared)
	mkdirSync(join(root, 'home'))
	writeFileSync(join(checkout, 'notes.md'), 'Read these launch instructions')
	writeFileSync(join(checkout, 'tools.json'), '{"mcpServers":{}}')
	writeFileSync(
		join(checkout, 'schema.json'),
		JSON.stringify({
			type: 'object',
			properties: { launchSchema: { type: 'boolean' } },
			required: ['launchSchema'],
			additionalProperties: false,
		}),
	)
})

afterEach(() => {
	process.chdir(originalCwd)
	vi.restoreAllMocks()
	vi.unstubAllEnvs()
})

afterAll(() => removeTempDir(root))

it.each([
	{ name: 'add-dir', args: ['exec', '--add-dir', '../shared'], expected: () => shared },
	{ name: 'root-add-dir', args: ['--add-dir=../shared', 'exec'], expected: () => shared },
	{
		name: 'append-prompt',
		args: ['exec', '--append-system-prompt', '@notes.md'],
		expected: () => 'Read these launch instructions',
	},
	{
		name: 'replace-prompt',
		args: ['-p', '--system-prompt=@notes.md'],
		expected: () => 'Read these launch instructions',
	},
	{
		name: 'schema',
		args: ['exec', '--output-schema', 'schema.json'],
		expected: () => '"launchSchema":{"type":"boolean"}',
	},
	{
		name: 'mcp-config',
		args: ['exec', '--json', '--mcp-config', 'tools.json'],
		expected: () => 'go',
	},
])('reads $name from the launch directory with -w', async ({ name, args, expected }) => {
	process.chdir(checkout)
	vi.stubEnv('NAMZU_HOME', join(root, 'home'))
	vi.stubEnv('NAMZU_NETWORK', 'off')
	vi.stubEnv('ANTHROPIC_API_KEY', 'fixture')
	vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([]) as typeof process.stdin)
	const requestDirectories: string[] = []
	const provider = new MockLLMProvider({
		responseText: '{"launchSchema":true}',
		capabilities: {
			supportsTools: true,
			supportsStreaming: true,
			supportsFunctionCalling: true,
			supportsNativeStructuredOutput: true,
		},
		onRequest: () => requestDirectories.push(process.cwd()),
	})
	vi.spyOn(ProviderRegistry, 'create').mockReturnValue({ provider } as never)
	const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
	const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
	const code = await runCli({
		argv: [
			'node',
			'namzu',
			...args,
			'-w',
			name,
			'--trust',
			'--no-session-persistence',
			'--provider',
			'anthropic',
			'--model',
			'claude-haiku-5-5',
			'--',
			'go',
		],
	})
	expect(
		code,
		[...stderr.mock.calls, ...stdout.mock.calls].map(([chunk]) => String(chunk)).join(''),
	).toBe(0)
	expect(stderr.mock.calls.map(([chunk]) => String(chunk)).join('')).toContain(`worktree ${name}`)
	expect(
		provider.requests,
		stdout.mock.calls.map(([chunk]) => String(chunk)).join(''),
	).toHaveLength(1)
	expect(JSON.stringify(provider.requests[0])).toContain(expected())
	expect(requestDirectories).toEqual([worktree])
	expect(process.cwd()).toBe(checkout)
})
