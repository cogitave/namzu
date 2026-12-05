import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

import { BIN, lines } from '../../__fixtures__/exec-output-run.js'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'

// Boot the built CLI in a real process with an isolated account and configuration.
it(
	'fails without retrying when the Google sign-in cannot be renewed',
	// Allow the built CLI to finish even if the full retry schedule returns.
	{ timeout: 240_000 },
	async () => {
		const home = mkdtempSync(join(tmpdir(), 'namzu-google-sign-in-'))
		try {
			const namzuHome = join(home, '.namzu')
			mkdirSync(namzuHome)
			writeFileSync(join(namzuHome, 'config.yaml'), 'sandbox:\n  enabled: false\n')
			mkdirSync(join(home, '.gemini'))
			writeFileSync(
				join(home, '.gemini', 'oauth_creds.json'),
				JSON.stringify({
					access_token: 'synthetic',
					refresh_token: 'synthetic',
					expiry_date: 1_000_000_000_000,
					token_type: 'Bearer',
				}),
			)
			const stdoutPath = join(home, 'stdout.ndjson')
			const stderrPath = join(home, 'stderr.ndjson')
			const stdoutFd = openSync(stdoutPath, 'w')
			const stderrFd = openSync(stderrPath, 'w')
			let code: number | null
			try {
				const child = spawn(
					process.execPath,
					[BIN, 'exec', '--trust', '--provider', 'google', '--json', 'Say OK'],
					{
						cwd: home,
						env: {
							PATH: process.env.PATH,
							SystemRoot: process.env.SystemRoot,
							HOME: home,
							USERPROFILE: home,
							GEMINI_CLI_HOME: home,
							NAMZU_HOME: namzuHome,
							NAMZU_NETWORK: 'off',
							CI: '1',
						},
						stdio: ['ignore', stdoutFd, stderrFd],
					},
				)
				code = await new Promise<number | null>((resolve, reject) => {
					child.on('error', reject)
					child.on('close', resolve)
				})
			} finally {
				closeSync(stdoutFd)
				closeSync(stderrFd)
			}
			const stdout = readFileSync(stdoutPath, 'utf8')
			const stderr = readFileSync(stderrPath, 'utf8')
			expect(code, stdout + stderr).toBe(0)
			const events = lines(stdout).map((line) => JSON.parse(line))
			expect(events).not.toContainEqual(expect.objectContaining({ kind: 'provider-wait' }))
			expect(events).toContainEqual(
				expect.objectContaining({
					kind: 'error',
					explanation: expect.objectContaining({ id: 'provider.auth' }),
					message: expect.stringContaining('Refresh it in'),
				}),
			)
			expect(stdout).toContain('GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET')
		} finally {
			removeTempDir(home)
		}
	},
)
