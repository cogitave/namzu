import { spawn } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

import { BIN, lines } from '../../__fixtures__/exec-output-run.js'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'

it.each([
	{ flags: [], format: 'text', contents: '{bad json', diagnostic: 'is not valid JSON' },
	{
		flags: [],
		format: 'text',
		contents: '{"version":3,"providers":"x"}',
		diagnostic: 'has an unexpected shape',
	},
	{ flags: ['--json'], format: 'stream', contents: '{bad json', diagnostic: 'is not valid JSON' },
	{
		flags: ['--output-format', 'stream-json'],
		format: 'stream',
		contents: '{"version":3,"providers":"x"}',
		diagnostic: 'has an unexpected shape',
	},
	{
		flags: ['--output-format', 'json'],
		format: 'final JSON',
		contents: '{bad json',
		diagnostic: 'is not valid JSON',
	},
])('reports $diagnostic with $format output', async ({ flags, format, contents, diagnostic }) => {
	const home = mkdtempSync(join(tmpdir(), 'namzu-exec-preferences-'))
	const path = join(home, 'preferences.json')
	try {
		writeFileSync(path, contents)
		const stdoutPath = join(home, 'stdout')
		const stderrPath = join(home, 'stderr')
		const stdoutFd = openSync(stdoutPath, 'w')
		const stderrFd = openSync(stderrPath, 'w')
		let code: number | null
		try {
			const child = spawn(process.execPath, [BIN, 'exec', '--trust', ...flags, 'hello'], {
				cwd: home,
				env: {
					PATH: process.env.PATH,
					ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE,
					HOME: home,
					NAMZU_HOME: home,
					NAMZU_LOG_LEVEL: 'silent',
					NAMZU_NETWORK: 'off',
				},
				stdio: ['ignore', stdoutFd, stderrFd],
			})
			code = await new Promise<number | null>((resolve, reject) => {
				child.once('error', reject)
				child.once('close', resolve)
			})
		} finally {
			closeSync(stderrFd)
			closeSync(stdoutFd)
		}
		const stdout = readFileSync(stdoutPath, 'utf8')
		const stderr = readFileSync(stderrPath, 'utf8')
		expect(code, stderr).toBe(78)
		expect(stderr).not.toContain('crash-')
		const message = expect.stringContaining(`${path} ${diagnostic}`)
		if (contents === '{bad json') {
			expect(format === 'stream' ? stdout : stderr).toContain('line 1 column 2')
		}
		if (format === 'stream') {
			expect(lines(stdout).map((line) => JSON.parse(line))).toEqual([
				{ kind: 'error', message },
				{ kind: 'done' },
			])
		} else {
			expect(stdout).toBe('')
			if (format === 'final JSON') {
				expect(JSON.parse(stderr)).toEqual({ level: 'error', message })
			} else {
				expect(stderr).toEqual(message)
			}
		}
	} finally {
		removeTempDir(home)
	}
})
