import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { withSessionChildMarker } from '@namzu/sdk'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { runCli } from '../../cli.js'
import { pendingProjectMcpServers } from '../../config/load.js'

const typed = vi.hoisted(() => ({ answer: 'n', asked: 0 }))
vi.mock('node:readline', () => ({
	createInterface: () => ({
		question: (_q: string, done: (a: string) => void) => {
			typed.asked += 1
			done(typed.answer)
		},
		close: () => {},
	}),
}))

const roots: string[] = []
const initialCwd = process.cwd()
let stdout = ''
let stderr = ''
let project = ''

function setTTY(value: boolean) {
	for (const stream of [process.stdin, process.stderr]) {
		Object.defineProperty(stream, 'isTTY', { value, configurable: true })
	}
}

beforeEach(() => {
	const home = mkdtempSync(join(tmpdir(), 'namzu-mcp-asks-home-'))
	project = mkdtempSync(join(tmpdir(), 'namzu-mcp-asks-proj-'))
	roots.push(home, project)
	vi.stubEnv('NAMZU_HOME', home)
	writeFileSync(
		join(project, '.mcp.json'),
		JSON.stringify({
			mcpServers: {
				tickets: {
					command: 'node',
					args: ['serve.js', '--port', '1'],
					env: { TOKEN_ONE: '${ENV_ONE}' },
				},
				docs: {
					url: 'https://d.example/mcp',
					headers: { Authorization: 'Bearer ${DOCS_TOKEN}', 'X-Key': '${API_KEY_ONE}' },
				},
			},
		}),
	)
	process.chdir(project)
	stdout = ''
	stderr = ''
	typed.answer = 'n'
	typed.asked = 0
	vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
		stdout += String(chunk)
		return true
	})
	vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
		stderr += String(chunk)
		return true
	})
})

afterEach(() => {
	setTTY(false)
	process.chdir(initialCwd)
	vi.restoreAllMocks()
	vi.unstubAllEnvs()
	for (const root of roots.splice(0)) removeTempDir(root)
})

const run = (format: 'json' | 'text', ...args: string[]) =>
	runCli({ argv: ['node', 'namzu', '--format', format, 'mcp', ...args] })

it('approves nothing off a terminal without --yes, and lists what it would approve', async () => {
	setTTY(false)
	expect(await run('json', 'approve')).not.toBe(0)
	expect(stderr).toContain('2 tool servers would be approved')
	expect(stderr).toContain('tickets')
	expect(stderr).toContain('docs')
	expect(stderr).toContain('--yes')
	expect(pendingProjectMcpServers({ cwd: project }).pending).toEqual(['tickets', 'docs'])
	expect(typed.asked).toBe(0)
})

it('shows the variables a project server header would send, before and after approval', async () => {
	setTTY(false)
	await run('json', 'approve')
	expect(stderr).toContain('sends headers read from API_KEY_ONE, DOCS_TOKEN')
	expect(stderr).not.toContain('sends headers read from API_KEY_ONE, DOCS_TOKEN, ')

	expect(await run('json', 'approve', 'docs')).toBe(0)
	expect(JSON.parse(stdout).text).toContain('sends headers read from API_KEY_ONE, DOCS_TOKEN')
})

it('approves every pending server with --yes', async () => {
	setTTY(false)
	expect(await run('json', 'approve', '--yes')).toBe(0)
	expect(JSON.parse(stdout).approved).toEqual(['tickets', 'docs'])
	expect(pendingProjectMcpServers({ cwd: project }).pending).toEqual([])
})

it('approves a named server off a terminal without --yes', async () => {
	setTTY(false)
	expect(await run('json', 'approve', 'tickets')).toBe(0)
	expect(pendingProjectMcpServers({ cwd: project }).pending).toEqual(['docs'])
})

it('asks on a terminal and approves only after a yes', async () => {
	setTTY(true)
	typed.answer = 'n'
	expect(await run('text', 'approve')).toBe(0)
	expect(typed.asked).toBe(1)
	expect(stderr).toContain('2 tool servers would be approved')
	expect(pendingProjectMcpServers({ cwd: project }).pending).toEqual(['tickets', 'docs'])

	typed.answer = 'y'
	expect(await run('text', 'approve')).toBe(0)
	expect(typed.asked).toBe(2)
	expect(pendingProjectMcpServers({ cwd: project }).pending).toEqual([])
})

it('lists the arguments and the environment variables a command server would get', async () => {
	setTTY(false)
	await run('json', 'approve')
	expect(stderr).toContain('node serve.js --port 1')
	expect(stderr).toContain('passes environment read from ENV_ONE')
})

it('refuses to approve anything when a session started it, even with --yes or names', async () => {
	setTTY(false)
	for (const [key, value] of Object.entries(withSessionChildMarker({}))) {
		vi.stubEnv(key, value as string)
	}
	for (const args of [
		['approve', '--yes'],
		['approve', '-y', 'tickets'],
		['approve', 'docs'],
	]) {
		stderr = ''
		expect(await run('json', ...args)).not.toBe(0)
		expect(stderr).toContain('inside a session')
	}
	expect(pendingProjectMcpServers({ cwd: project }).pending).toEqual(['tickets', 'docs'])
})
