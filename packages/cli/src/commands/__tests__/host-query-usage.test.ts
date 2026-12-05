import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runCli } from '../../cli.js'

it.each([
	{ command: ['history'], flag: '--session' },
	{ command: ['history'], flag: '--cwd' },
	{ command: ['skills', 'list', '--json'], flag: '--cwd' },
])('reports a missing $flag value for $command as a usage error', async ({ command, flag }) => {
	const home = mkdtempSync(join(tmpdir(), 'namzu-host-query-'))
	vi.stubEnv('NAMZU_HOME', home)
	const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
	const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
	try {
		const code = await runCli({ argv: ['node', 'namzu', ...command, flag] })
		const logs = join(home, 'logs')
		const crashLogs = existsSync(logs)
			? readdirSync(logs).filter((name) => /^crash-.*\.log$/.test(name))
			: []
		expect({ code, crashLogs }).toEqual({ code: 64, crashLogs: [] })
		expect(stdout).not.toHaveBeenCalled()
		expect(stderr).toHaveBeenCalledExactlyOnceWith(`Error: ${flag} takes a value\n`)
	} finally {
		vi.restoreAllMocks()
		vi.unstubAllEnvs()
		rmSync(home, { recursive: true, force: true })
	}
})
