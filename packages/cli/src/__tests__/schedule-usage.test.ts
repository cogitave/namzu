import { spawn } from 'node:child_process'
import {
	closeSync,
	existsSync,
	mkdtempSync,
	openSync,
	readFileSync,
	readdirSync,
	rmSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { schedulePaths } from '../schedule/paths.js'

const CLI_ENTRY = fileURLToPath(new URL('../bin.ts', import.meta.url))
const TSX_IMPORT = createRequire(import.meta.url).resolve('tsx')

async function runSchedule(args: string[]) {
	const home = mkdtempSync(join(tmpdir(), 'namzu-schedule-usage-'))
	try {
		const stdoutPath = join(home, 'stdout')
		const stderrPath = join(home, 'stderr')
		const stdout = openSync(stdoutPath, 'w')
		const stderr = openSync(stderrPath, 'w')
		let code: number | null
		try {
			const child = spawn(
				process.execPath,
				['--import', TSX_IMPORT, CLI_ENTRY, '--format', 'text', 'schedule', ...args],
				{
					cwd: home,
					env: { ...process.env, NAMZU_HOME: home, NAMZU_QUIET: '0' },
					stdio: ['ignore', stdout, stderr],
				},
			)
			code = await new Promise<number | null>((resolve, reject) => {
				child.once('error', reject)
				child.once('close', resolve)
			})
		} finally {
			closeSync(stdout)
			closeSync(stderr)
		}
		const files = readdirSync(home, { recursive: true, encoding: 'utf8' })
		return {
			code,
			stdout: readFileSync(stdoutPath, 'utf8'),
			stderr: readFileSync(stderrPath, 'utf8'),
			stopRequested: existsSync(join(schedulePaths(home).daemon, 'stop.json')),
			crashLogs: files.filter((path) => /crash-.*\.log$/.test(path)),
		}
	} finally {
		rmSync(home, { recursive: true, force: true })
	}
}

// Each integration case starts a real CLI subprocess and waits for it to close.
it.each([
	{
		args: ['prune', '--older-than', 'banana'],
		message: '--older-than: "banana" is not a duration',
	},
	{ args: ['prune', '--older-than', '-1d'], message: '--older-than: "-1d" is not a duration' },
	{ args: ['add', 'job', '--timeout', 'banana'], message: '--timeout: "banana" is not a duration' },
	{
		args: ['add', 'job', '--token-budget', '-1'],
		message: '--token-budget: "-1" is not a whole number',
	},
	{
		args: ['prune', '--older-than', 'çığ🙂漢字\n1d'],
		message: '--older-than: "çığ🙂漢字\\n1d" is not a duration',
	},
	{
		args: ['service', 'uninstall', '--wait', 'banana'],
		message: '--wait: "banana" is not a duration',
	},
])(
	'rejects invalid schedule arguments $args',
	async ({ args, message }) => {
		const result = await runSchedule(args)
		expect(result).toMatchObject({ code: 64, stdout: '', crashLogs: [], stopRequested: false })
		expect(result.stderr.trimEnd().split('\n')).toEqual([expect.stringContaining(message)])
	},
	30_000,
)

it('still previews pruning with a valid duration', async () => {
	expect(await runSchedule(['prune', '--older-than', '1d'])).toEqual({
		code: 0,
		stdout: 'Nothing older than the cutoff.\n',
		stderr: '',
		crashLogs: [],
		stopRequested: false,
	})
}, 30_000)
