import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { runCli } from '../../cli.js'
import { loadConfig } from '../../config/load.js'

const roots: string[] = []
const initialCwd = process.cwd()
const realStdin = Object.getOwnPropertyDescriptor(process, 'stdin')
const pipes: Readable[] = []

/** Run the next command with this text as standard input, ending the pipe so the read finishes. */
function piped(text: string): void {
	const pipe = Object.assign(new PassThrough(), { isTTY: false })
	pipes.push(pipe)
	Object.defineProperty(process, 'stdin', { configurable: true, get: () => pipe })
	pipe.end(text)
}

/** Run the next command with a standard input that fails, so the read itself is refused. */
function brokenStdin(): void {
	const pipe = Object.assign(
		new Readable({
			read() {
				this.destroy(new Error('the pipe broke'))
			},
		}),
		{ isTTY: false },
	)
	pipes.push(pipe)
	Object.defineProperty(process, 'stdin', { configurable: true, get: () => pipe })
}

afterEach(() => {
	process.chdir(initialCwd)
	vi.restoreAllMocks()
	vi.unstubAllEnvs()
	if (realStdin) Object.defineProperty(process, 'stdin', realStdin)
	for (const pipe of pipes.splice(0)) pipe.destroy()
	for (const root of roots.splice(0)) removeTempDir(root)
})

function setup(): {
	home: string
	project: string
	invoke: (...args: string[]) => Promise<{ code: number; stderr: string }>
} {
	const home = mkdtempSync(join(tmpdir(), 'namzu-mcp-forms-home-'))
	const project = mkdtempSync(join(tmpdir(), 'namzu-mcp-forms-project-'))
	roots.push(home, project)
	vi.stubEnv('NAMZU_HOME', home)
	process.chdir(project)
	let stderr = ''
	vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
	vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
		stderr += String(chunk)
		return true
	})
	const invoke = async (...args: string[]) => {
		stderr = ''
		const code = await runCli({ argv: ['node', 'namzu', 'mcp', ...args] })
		return { code, stderr }
	}
	return { home, project, invoke }
}

it('adds a server from one JSON object, checked like a config entry', async () => {
	const { home, invoke } = setup()
	const stdio = await invoke(
		'add',
		'json',
		'files',
		'{"command":"node","args":["server.js"],"env":{"A":"1"}}',
	)
	expect(stdio.code).toBe(0)
	const remote = await invoke(
		'add',
		'json',
		'search',
		'{"type":"http","url":"https://example.test/mcp","headers":{"Authorization":"Bearer ${TOKEN}"}}',
	)
	expect(remote.code).toBe(0)
	expect(loadConfig({ cwd: tmpdir(), env: { NAMZU_HOME: home } }).mcpServers).toMatchObject({
		files: { command: 'node', args: ['server.js'], env: { A: '1' } },
		search: { url: 'https://example.test/mcp', headers: { Authorization: 'Bearer ${TOKEN}' } },
	})
	// the type key is read and not saved
	expect(readFileSync(join(home, 'config.yaml'), 'utf8')).not.toContain('type:')
})

it('refuses a JSON entry a session would refuse to start', async () => {
	const { home, invoke } = setup()
	for (const json of [
		'{"command":"node","url":"https://example.test/mcp"}',
		'{}',
		'{"command":"node","args":"not-a-list"}',
		'{"command":"node","connectTimeoutMs":-1}',
		'{"type":"sse","url":"https://example.test/mcp"}',
		'{"url":"https://example.test/mcp","headers":{"Authorization":"literal-secret"}}',
		'{"url":"https://user:pass@example.test/mcp"}',
	]) {
		const result = await invoke('add', 'json', 'bad', json)
		expect(result.code, json).toBe(64)
	}
	expect(existsSync(join(home, 'config.yaml'))).toBe(false)
})

it('reads json as an ordinary server name unless exactly a JSON object follows', async () => {
	const { home, invoke } = setup()
	// two arguments follow, the second is not a JSON object: "json" is the name
	expect((await invoke('add', 'json', 'node', 'server.js')).code).toBe(0)
	// a command named after a name, with more words after: still the name
	expect((await invoke('add', 'json2', '--', 'node', '{"a":1}')).code).toBe(0)
	expect((await invoke('add', 'json', '--url', 'https://example.test/x')).code).toBe(64) // duplicate name
	expect(loadConfig({ cwd: tmpdir(), env: { NAMZU_HOME: home } }).mcpServers).toMatchObject({
		json: { command: 'node', args: ['server.js'] },
		json2: { command: 'node', args: ['{"a":1}'] },
	})
})

it('writes a project server to .mcp.json, waiting for approval, and removes it', async () => {
	const { project, invoke } = setup()
	writeFileSync(join(project, '.mcp.json'), '{"other":1,"mcpServers":{"kept":{"command":"x"}}}')
	expect((await invoke('add', '-s', 'project', 'shared', '--', 'node', 'a.js')).code).toBe(0)
	expect((await invoke('add', '--scope', 'project', 'shared', '--', 'node', 'b.js')).code).toBe(64)
	const written = JSON.parse(readFileSync(join(project, '.mcp.json'), 'utf8')) as Record<
		string,
		unknown
	>
	expect(written).toEqual({
		other: 1,
		mcpServers: { kept: { command: 'x' }, shared: { command: 'node', args: ['a.js'] } },
	})
	expect((await invoke('remove', '-s', 'project', 'shared')).code).toBe(0)
	expect(JSON.parse(readFileSync(join(project, '.mcp.json'), 'utf8'))).toEqual({
		other: 1,
		mcpServers: { kept: { command: 'x' } },
	})
})

it('saves positional HTTP URLs and keeps bare and delimited commands as stdio', async () => {
	const { home, invoke } = setup()
	const url = 'http://127.0.0.1:1/mcp'
	expect((await invoke('add', 'h2', url)).code).toBe(0)
	expect((await invoke('add', 'delimited', '--', 'node', 'server.js')).code).toBe(0)
	expect((await invoke('add', 'bare', 'node', 'server.js')).code).toBe(0)
	expect((await invoke('add', 'explicit', '-t', 'stdio', url)).code).toBe(0)
	expect((await invoke('add', 'afterDelimiter', '--', url)).code).toBe(0)
	expect(loadConfig({ cwd: tmpdir(), env: { NAMZU_HOME: home } }).mcpServers).toEqual({
		h2: { url },
		delimited: { command: 'node', args: ['server.js'] },
		bare: { command: 'node', args: ['server.js'] },
		explicit: { command: url },
		afterDelimiter: { command: url },
	})
})

it('takes the transport, scope, env and header flags in either place', async () => {
	const { home, invoke } = setup()
	expect(
		(
			await invoke(
				'add',
				'-t',
				'http',
				'remote',
				'https://example.test/mcp',
				'-H',
				'X-Api-Key: ${KEY}',
			)
		).code,
	).toBe(0)
	expect(
		(await invoke('add', '-t', 'stdio', '-e', 'MODE=fast', 'local', '--', 'node', 'run.js')).code,
	).toBe(0)
	expect((await invoke('add', '-t', 'sse', 'old', 'https://example.test/sse')).code).toBe(64)
	expect(loadConfig({ cwd: tmpdir(), env: { NAMZU_HOME: home } }).mcpServers).toMatchObject({
		remote: { url: 'https://example.test/mcp', headers: { 'X-Api-Key': '${KEY}' } },
		local: { command: 'node', args: ['run.js'], env: { MODE: 'fast' } },
	})
})

it('applies HTTP validation and header options to a positional URL', async () => {
	const { home, invoke } = setup()
	const credential = await invoke('add', 'bad', 'https://user:pass@example.test/mcp')
	expect(credential.code).toBe(64)
	expect(credential.stderr).toContain('without embedded credentials')
	const insecure = await invoke('add', 'bad', 'http://example.test/mcp', '-H', 'X-Key: ${KEY}')
	expect(insecure.code).toBe(64)
	expect(insecure.stderr).toContain('Credential headers require HTTPS or a loopback endpoint')
	expect(existsSync(join(home, 'config.yaml'))).toBe(false)

	const url = 'https://example.test/mcp'
	expect((await invoke('add', 'secure', url, '-H', 'X-Key: ${KEY}')).code).toBe(0)
	expect(loadConfig({ cwd: tmpdir(), env: { NAMZU_HOME: home } }).mcpServers).toEqual({
		secure: { url, headers: { 'X-Key': '${KEY}' } },
	})
})

it('prints one line for a retired --env or --header spelling and changes nothing', async () => {
	const { home, invoke } = setup()
	const env = await invoke('add', 'files', '--env', 'FILE_TOKEN', '--', 'node')
	expect(env.code).toBe(64)
	expect(env.stderr.trim().split('\n')).toHaveLength(1)
	expect(env.stderr).toContain('--env NAME=')
	const header = await invoke(
		'add',
		'search',
		'--url',
		'https://example.test/mcp',
		'--header',
		'Authorization=Bearer ${T}',
	)
	expect(header.code).toBe(64)
	expect(header.stderr.trim().split('\n')).toHaveLength(1)
	expect(header.stderr).toContain("--header 'NAME: VALUE'")
	expect(existsSync(join(home, 'config.yaml'))).toBe(false)
})

it('adds a server from one JSON object read from standard input', async () => {
	const { home, project, invoke } = setup()
	piped('{"command":"node","args":["stdin.js"],"env":{"A":"1"}}')
	expect((await invoke('add', 'json', 'piped', '-')).code).toBe(0)
	piped(
		'{"type":"http","url":"https://example.test/mcp","headers":{"Authorization":"Bearer ${T}"}}',
	)
	expect((await invoke('add', 'json', 'search', '-')).code).toBe(0)
	// the same object with a project scope goes to .mcp.json, waiting for approval
	piped('{"command":"node","args":["shared.js"]}')
	expect((await invoke('add', 'json', 'shared', '-', '-s', 'project')).code).toBe(0)
	expect(loadConfig({ cwd: tmpdir(), env: { NAMZU_HOME: home } }).mcpServers).toMatchObject({
		piped: { command: 'node', args: ['stdin.js'], env: { A: '1' } },
		search: { url: 'https://example.test/mcp', headers: { Authorization: 'Bearer ${T}' } },
	})
	expect(readFileSync(join(home, 'config.yaml'), 'utf8')).not.toContain('type:')
	expect(JSON.parse(readFileSync(join(project, '.mcp.json'), 'utf8'))).toEqual({
		mcpServers: { shared: { command: 'node', args: ['shared.js'] } },
	})
})

it('refuses standard input that is not one JSON object, changing nothing', async () => {
	const { home, invoke } = setup()
	for (const text of ['', '   ', '{', '{"command":"node"} trailing', '[{"command":"node"}]']) {
		piped(text)
		const result = await invoke('add', 'json', 'bad', '-')
		expect(result.code, JSON.stringify(text)).toBe(64)
		expect(result.stderr, JSON.stringify(text)).toContain('one JSON object')
	}
	piped('{}')
	expect((await invoke('add', 'json', 'bad', '-')).code).toBe(64)
	expect(existsSync(join(home, 'config.yaml'))).toBe(false)
})

it('checks JSON from standard input with the messages the inline form gives', async () => {
	const { invoke } = setup()
	const json = '{"command":"node","url":"https://example.test/mcp"}'
	const inline = await invoke('add', 'json', 'bad', json)
	piped(json)
	const streamed = await invoke('add', 'json', 'bad', '-')
	expect(inline.code).toBe(64)
	expect(streamed.code).toBe(64)
	expect(inline.stderr).toContain('declares both a command and a url')
	expect(streamed.stderr.trim()).toBe(inline.stderr.trim())
})

it('refuses an unreadable standard input', async () => {
	const { home, invoke } = setup()
	brokenStdin()
	const result = await invoke('add', 'json', 'bad', '-')
	expect(result.code).toBe(66)
	expect(result.stderr).toContain('Could not read standard input')
	expect(existsSync(join(home, 'config.yaml'))).toBe(false)
})

it('keeps a server called json reachable with -- when its command ends in -', async () => {
	const { home, invoke } = setup()
	// the command after -- belongs to a server named json, and its last argument is a literal -
	expect((await invoke('add', 'json', '--', 'node', '-')).code).toBe(0)
	// the same words in the JSON slot read the object from standard input for a server named node
	piped('{"command":"node","args":["stdin.js"]}')
	expect((await invoke('add', 'json', 'node', '-')).code).toBe(0)
	expect(loadConfig({ cwd: tmpdir(), env: { NAMZU_HOME: home } }).mcpServers).toMatchObject({
		json: { command: 'node', args: ['-'] },
		node: { command: 'node', args: ['stdin.js'] },
	})
})

it('treats an explicit -- as the delimiter before the stdin marker', async () => {
	const { home, invoke } = setup()
	// `-` after -- is a command for a server called json, not the standard-input marker
	expect((await invoke('add', 'json', '--', '-')).code).toBe(0)
	expect(loadConfig({ cwd: tmpdir(), env: { NAMZU_HOME: home } }).mcpServers).toMatchObject({
		json: { command: '-' },
	})
})

it('keeps a local server private to this project and uses it without approval', async () => {
	const { home, project, invoke } = setup()
	expect((await invoke('add', 'files', '--', 'node', 'global.js')).code).toBe(0)
	expect(
		(await invoke('add', '-s', 'local', 'files', '--', 'npx', '-y', 'files-server', project)).code,
	).toBe(0)
	expect((await invoke('add', '-s', 'local', 'files', '--', 'node')).code).toBe(64)
	expect(existsSync(join(project, '.mcp.json'))).toBe(false)
	expect(existsSync(join(home, 'mcp-approvals.json'))).toBe(false)
	expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toContain('localMcpServers:')
	expect(loadConfig({ cwd: project }).mcpServers?.files).toEqual({
		command: 'npx',
		args: ['-y', 'files-server', project],
	})
	expect(loadConfig({ cwd: tmpdir() }).mcpServers?.files).toEqual({
		command: 'node',
		args: ['global.js'],
	})
	writeFileSync(
		join(project, 'namzu.config.json'),
		JSON.stringify({
			mcpServers: { other: { command: 'node' } },
			localMcpServers: { [project]: { injected: { command: 'node' } } },
		}),
	)
	expect(Object.keys(loadConfig({ cwd: project }).mcpServers ?? {}).sort()).toEqual([
		'files',
		'other',
	])
	expect((await invoke('remove', '-s', 'local', 'files')).code).toBe(0)
	expect(loadConfig({ cwd: project }).mcpServers).toEqual({ other: { command: 'node' } })
})
