import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runCli } from '../cli.js'

let home: string
let file: string

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'namzu-cli-profiles-'))
	file = join(home, 'config.yaml')
	writeFileSync(file, profileFixture)
	const skill = join(home, 'skills', 'profile-skill')
	mkdirSync(skill, { recursive: true })
	writeFileSync(
		join(skill, 'SKILL.md'),
		'---\nname: profile-skill\ndescription: A test skill.\n---\nTest instructions.',
	)
	vi.stubEnv('NAMZU_HOME', home)
	vi.stubEnv('NAMZU_PROFILE', undefined)
	vi.stubEnv('NAMZU_EFFORT_LEVEL', undefined)
	vi.stubEnv('NAMZU_FORMAT', undefined)
	vi.stubEnv('NAMZU_QUIET', undefined)
})

afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllEnvs()
	rmSync(home, { recursive: true, force: true })
})

async function run(args: readonly string[]) {
	let stdout = ''
	let stderr = ''
	const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
		stdout += String(chunk)
		return true
	})
	const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
		stderr += String(chunk)
		return true
	})
	try {
		const status = await runCli({ argv: ['node', 'namzu', ...args] })
		return { status, stdout, stderr, userConfig: readFileSync(file, 'utf8') }
	} finally {
		out.mockRestore()
		err.mockRestore()
	}
}

const profileFixture = JSON.stringify({
	effort: 'high',
	mcpServers: { base: { command: 'base-program' } },
	profiles: {
		work: {
			effort: 'low',
			skills: { disabled: ['profile-skill'] },
			mcpServers: { prof: { command: 'profile-program' } },
			hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'profile-hook' }] }] },
		},
	},
})

describe('explicit profiles on utility commands', () => {
	it('refuses an empty explicit profile name', async () => {
		const result = await run(['--profile=', 'config', 'get', 'effort'])
		expect(result.status).toBe(78)
		expect(result.stderr).toContain('No profile named ""')
	})

	it('applies the selected skill settings to JSON discovery', async () => {
		const args = ['skills', 'list', '--json', '--trust']
		const base = await run(args)
		expect(base.status).toBe(0)
		expect(JSON.parse(base.stdout)).toContainEqual(
			expect.objectContaining({ name: 'profile-skill' }),
		)
		const selected = await run(['--profile', 'work', ...args])
		expect(selected.status).toBe(0)
		expect(JSON.parse(selected.stdout)).not.toContainEqual(
			expect.objectContaining({ name: 'profile-skill' }),
		)
	})

	it('validates a profile against the folder passed to hooks --cwd', async () => {
		const project = join(home, 'project')
		mkdirSync(project)
		writeFileSync(
			join(project, 'namzu.config.json'),
			JSON.stringify({
				profiles: {
					folder: {
						hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'folder-hook' }] }] },
					},
				},
			}),
		)
		const result = await run(['--profile', 'folder', 'hooks', '--cwd', project])
		expect(result.status).toBe(0)
		expect(result.stdout).toContain('folder-hook')
		expect(result.stdout).toContain('not loaded')
	})

	it.each(
		[
			['config', 'list'],
			['config', 'get', 'effort'],
			['config', 'set', 'effort', 'max'],
			['hooks'],
			['skills', 'list', '--json', '--trust'],
			['plugin', 'list'],
			['mcp', 'servers'],
			['mcp', 'list'],
			['completion', 'bash'],
		].map((args) => [args.join(' '), args] as const),
	)('refuses an unknown profile before %s', async (_, args) => {
		const result = await run(['--profile', 'nosuch', ...args])
		expect(result.status).toBe(78)
		expect(result.stdout).toBe('')
		expect(result.stderr).toContain('No profile named "nosuch"')
		expect(result.userConfig).toBe(profileFixture)
	})

	it.each([
		[['mcp', 'servers'], 'prof: your own settings'],
		[['hooks'], 'profile-hook'],
		[['config', 'get', 'effort', '--json'], '"effective":"low"'],
		[['config', 'list', '--section', 'models', '--json'], '"effective":"low"'],
	] as const)('applies the selected profile to %j', async (args, output) => {
		const result = await run(['--profile', 'work', ...args])
		expect(result.status).toBe(0)
		expect(result.stdout).toContain(output)
	})

	it.each(
		[
			['config', 'set', 'effort', 'max'],
			['config', 'unset', 'effort'],
			['mcp', 'list'],
			['mcp', 'get', 'base'],
			['plugin', 'list'],
		].map((args) => [args.join(' '), args] as const),
	)('refuses a profile for %s', async (_, args) => {
		const result = await run(['--profile', 'work', ...args])
		expect(result.status).toBe(64)
		expect(result.stdout).toBe('')
		expect(result.stderr).toContain('--profile')
		expect(result.userConfig).toBe(profileFixture)
	})
})
