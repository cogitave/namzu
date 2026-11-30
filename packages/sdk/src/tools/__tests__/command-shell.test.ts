import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { AuthorizationGate } from '../../authorization/gate.js'
import { BackgroundJobRegistry } from '../../runtime/jobs/registry.js'
import type { Sandbox, SandboxExecOptions } from '../../types/sandbox/index.js'
import type { ToolContext } from '../../types/tool/index.js'
import { NOOP_LOGGER } from '../../utils/log/create-logger.js'
import { BashTool } from '../builtins/bash.js'
import {
	type CommandShell,
	type CommandShellProbe,
	SANDBOX_SHELL_LAUNCHER,
	defaultScriptShellName,
	findCommandShell,
	findCommandShellForDialect,
	findScriptShell,
	hostCommandShell,
	hostShellSpawn,
	sandboxShellSpawn,
	setHostCommandShellForTesting,
	windowsShellOverrideProblem,
	withoutBashStartup,
} from '../command-shell.js'

/**
 * The `bash` tool runs bash, and the permission rules read its command line
 * in the dialect of the shell it actually spawns. These tests hold the two to
 * each other: resolution, the argv spawned, the environment, and the dialect
 * the gate and the tool report for the same host.
 */

function probe(executables: readonly string[], env: NodeJS.ProcessEnv = {}): CommandShellProbe {
	return {
		env: { PATH: '/opt/tools:/usr/local/bin:/usr/bin', ...env },
		platform: 'linux',
		isExecutable: (path) => executables.includes(path),
	}
}

const NO_BASH: CommandShell = { path: '/bin/sh', dialect: 'sh', source: 'sh' }
const hasBash = process.platform !== 'win32' && hostCommandShell().dialect === 'bash'

afterEach(() => {
	setHostCommandShellForTesting(undefined)
})

describe('resolution', () => {
	it('resolves the requested sh even when automatic host resolution chooses bash', () => {
		const shellProbe = probe(['/usr/bin/bash', '/bin/sh'])
		expect(findCommandShell(shellProbe).dialect).toBe('bash')
		expect(findCommandShellForDialect('sh', shellProbe)).toEqual({
			path: '/bin/sh',
			dialect: 'sh',
			source: 'sh',
		})
	})

	it('prefers a standard absolute interpreter over an earlier PATH entry for scheduled scripts', () => {
		const shellProbe = probe(['/opt/tools/bash', '/bin/bash', '/opt/tools/sh', '/bin/sh'])
		expect(findCommandShellForDialect('bash', shellProbe)?.path).toBe('/bin/bash')
		expect(findCommandShellForDialect('sh', shellProbe)?.path).toBe('/bin/sh')
		expect(findCommandShellForDialect('sh', probe(['/opt/tools/sh']))?.path).toBe('/opt/tools/sh')
	})

	it('refuses a missing requested interpreter or matching override instead of changing dialects', () => {
		expect(findCommandShellForDialect('bash', probe(['/bin/sh']))).toBeUndefined()
		expect(
			findCommandShellForDialect(
				'bash',
				probe(['/usr/bin/bash'], { NAMZU_BASH_SHELL: '/gone/bash' }),
			),
		).toBeUndefined()
		// A relative override could name one executable during confirmation
		// and a different one after the scheduled run changes cwd.
		expect(
			findCommandShellForDialect(
				'bash',
				probe(['bash', '/usr/bin/bash'], { NAMZU_BASH_SHELL: 'bash' }),
			),
		).toBeUndefined()
		expect(
			findCommandShellForDialect('sh', { ...probe(['/bin/sh']), platform: 'win32' }),
		).toBeUndefined()
	})

	it('takes the first bash on PATH', () => {
		expect(findCommandShell(probe(['/usr/local/bin/bash', '/usr/bin/bash']))).toEqual({
			path: '/usr/local/bin/bash',
			dialect: 'bash',
			source: 'bash',
		})
	})

	it('falls back to the well-known paths, then to /bin/sh read as sh', () => {
		expect(findCommandShell(probe(['/bin/bash'], { PATH: '/nowhere' })).path).toBe('/bin/bash')
		expect(findCommandShell(probe([], { PATH: '/nowhere' }))).toEqual(NO_BASH)
	})

	it('ignores a relative PATH entry, which would resolve against the cwd', () => {
		expect(findCommandShell(probe(['bin/bash'], { PATH: 'bin' }))).toEqual(NO_BASH)
	})

	it('honours NAMZU_BASH_SHELL and reads it as bash only when it is bash', () => {
		expect(findCommandShell(probe(['/usr/bin/bash'], { NAMZU_BASH_SHELL: '/bin/sh' }))).toEqual({
			path: '/bin/sh',
			dialect: 'sh',
			source: 'override',
		})
		expect(findCommandShell(probe([], { NAMZU_BASH_SHELL: '/opt/bash' })).dialect).toBe('bash')
	})

	it('recognizes explicit Windows POSIX interpreter paths without selecting WSL automatically', () => {
		expect(
			findCommandShell({
				...probe([]),
				platform: 'win32',
				env: { NAMZU_BASH_SHELL: 'C:\\Program Files\\Git\\bin\\bash.exe' },
			}).dialect,
		).toBe('bash')
		expect(
			findCommandShell({
				...probe([]),
				platform: 'win32',
				env: { NAMZU_BASH_SHELL: 'C:\\tools\\sh.exe' },
			}).dialect,
		).toBe('sh')
	})

	it('keeps the platform shell on Windows', () => {
		expect(findCommandShell({ ...probe(['/usr/bin/bash']), platform: 'win32' })).toEqual({
			path: undefined,
			dialect: 'cmd',
			source: 'platform',
		})
	})
})

describe('the spawn', () => {
	it('runs bash -c without the variables that change what the line means', () => {
		const shell: CommandShell = { path: '/usr/bin/bash', dialect: 'bash', source: 'bash' }
		const spawned = hostShellSpawn(
			'git status',
			{
				PATH: '/usr/bin',
				BASH_ENV: '/tmp/x',
				ENV: '/tmp/y',
				SHELLOPTS: 'posix',
				BASHOPTS: 'extglob',
				'BASH_FUNC_git%%': '() { :; }',
				KEEP: '1',
			},
			shell,
		)
		expect(spawned.file).toBe('/usr/bin/bash')
		expect(spawned.args).toEqual(['-c', 'git status'])
		expect(spawned.env).toEqual({ PATH: '/usr/bin', KEEP: '1' })
	})

	it('runs /bin/sh -c with the environment untouched where there is no bash', () => {
		const spawned = hostShellSpawn('git status', { BASH_ENV: '/tmp/x' }, NO_BASH)
		expect(spawned).toEqual({
			file: '/bin/sh',
			args: ['-c', 'git status'],
			env: { BASH_ENV: '/tmp/x' },
		})
	})

	it('passes a sandboxed command as an argument to the launcher, never inside its text', () => {
		expect(sandboxShellSpawn("echo '; rm -rf ~'")).toEqual({
			file: '/bin/sh',
			args: ['-c', SANDBOX_SHELL_LAUNCHER, 'sh', "echo '; rm -rf ~'"],
		})
		expect(withoutBashStartup({ BASH_ENV: 'x', A: 'b' })).toEqual({ A: 'b' })
	})

	it.skipIf(!existsSync('/bin/sh') || process.platform === 'win32')(
		'the launcher runs bash when the guest has it, and /bin/sh when it does not',
		() => {
			const { file, args } = sandboxShellSpawn('echo "$0"')
			const run = (path: string): string =>
				execFileSync(file, args, { env: { PATH: path }, encoding: 'utf8' }).trim()
			const empty = mkdtempSync(join(tmpdir(), 'namzu-no-bash-'))
			try {
				expect(run(empty)).toBe('/bin/sh')
				if (hasBash) expect(run(process.env.PATH ?? '')).toBe('bash')
			} finally {
				rmSync(empty, { recursive: true, force: true })
			}
		},
	)
})

function hostContext(env: Record<string, string> = {}): ToolContext {
	return {
		sessionId: '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b',
		turnId: '37ddff8e-e13f-4e57-937f-d048fa323f5e',
		workingDirectory: tmpdir(),
		abortSignal: new AbortController().signal,
		env,
		log: () => {},
	} as unknown as ToolContext
}

describe('the bash tool', () => {
	it.skipIf(!hasBash)('spawns bash on a host that has it', async () => {
		const result = await BashTool.execute(
			{ command: 'echo "$0:${BASH_VERSION:+bash}"', timeout: 10_000 },
			hostContext(),
		)
		expect(result.output).toContain(`${hostCommandShell().path}:bash`)
	})

	it.skipIf(!hasBash)('does not source BASH_ENV or import functions', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'namzu-bash-env-'))
		try {
			const startup = join(dir, 'startup.sh')
			writeFileSync(startup, 'echo SOURCED\n')
			const result = await BashTool.execute(
				{ command: 'git 2>/dev/null; echo done', timeout: 10_000 },
				hostContext({ BASH_ENV: startup, 'BASH_FUNC_git%%': '() { echo FUNCTION; }' }),
			)
			expect(result.output).toContain('done')
			expect(result.output).not.toContain('SOURCED')
			expect(result.output).not.toContain('FUNCTION')
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})

	it.skipIf(!existsSync('/bin/sh') || process.platform === 'win32')(
		'spawns /bin/sh where the host has no bash',
		async () => {
			setHostCommandShellForTesting(NO_BASH)
			const result = await BashTool.execute(
				{ command: 'echo "$0"', timeout: 10_000 },
				hostContext(),
			)
			expect(result.output).toContain('/bin/sh')
		},
	)

	it('runs a sandboxed command through the launcher', async () => {
		const exec = vi.fn(
			async (_command: string, _args?: string[], _options?: SandboxExecOptions) => ({
				stdout: 'ok',
				stderr: '',
				exitCode: 0,
				timedOut: false,
				durationMs: 1,
			}),
		)
		const sandbox = { exec } as unknown as Sandbox
		await BashTool.execute(
			{ command: 'git status', timeout: 1000 },
			{ ...hostContext({ BASH_ENV: '/x', KEEP: '1' }), sandbox },
		)
		const launch = sandboxShellSpawn('git status')
		expect(exec).toHaveBeenCalledWith(
			launch.file,
			launch.args,
			expect.objectContaining({ env: { KEEP: '1' } }),
		)
	})

	it('reports the dialect of the shell it will spawn', () => {
		setHostCommandShellForTesting({ path: '/usr/bin/bash', dialect: 'bash', source: 'bash' })
		expect(BashTool.commandDialect?.({ sandboxed: false })).toBe('bash')
		// A guest may lack bash, so a sandboxed line is read for either shell.
		expect(BashTool.commandDialect?.({ sandboxed: true })).toBe('sh')
		setHostCommandShellForTesting(NO_BASH)
		expect(BashTool.commandDialect?.({ sandboxed: false })).toBe('sh')
		setHostCommandShellForTesting({ path: undefined, dialect: 'cmd', source: 'platform' })
		expect(BashTool.commandDialect?.({ sandboxed: false })).toBe('cmd')
		expect(BashTool.commandDialect?.({ sandboxed: true })).toBe('sh')
	})
})

describe('the rules read the line for the shell that runs it', () => {
	const gate = new AuthorizationGate(
		{
			enabled: true,
			rules: [
				{
					type: 'argument_pattern',
					toolNames: ['bash'],
					argument: 'command',
					pattern: '^git status',
					decision: 'allow',
				},
			],
			allowReadOnlyTools: false,
			denyDangerousPatterns: false,
			logDecisions: false,
		} as ConstructorParameters<typeof AuthorizationGate>[0],
		NOOP_LOGGER,
	)
	const evaluate = (command: string, sandboxed: boolean) =>
		gate.evaluate({
			toolName: 'bash',
			toolInput: { command },
			toolDef: BashTool,
			...(BashTool.commandDialect
				? { commandDialect: BashTool.commandDialect({ sandboxed }) }
				: {}),
		}).decision

	it('allows `&>` on a host that runs bash, and not where /bin/sh may be dash', () => {
		// dash reads `git status &>/dev/null` as `git status &` then `>/dev/null`.
		setHostCommandShellForTesting({ path: '/usr/bin/bash', dialect: 'bash', source: 'bash' })
		expect(evaluate('git status &>/dev/null', false)).toBe('allow')
		expect(evaluate('git status &>/dev/null', true)).not.toBe('allow')
		setHostCommandShellForTesting(NO_BASH)
		expect(evaluate('git status &>/dev/null', false)).not.toBe('allow')
		expect(evaluate('git status 2>/dev/null', false)).toBe('allow')
	})

	it('reads a line for any POSIX shell when the caller does not say which', () => {
		expect(
			gate.evaluate({
				toolName: 'bash',
				toolInput: { command: "git status $'-s'" },
				toolDef: undefined,
			}).decision,
		).not.toBe('allow')
	})
})

describe('background jobs', () => {
	it.skipIf(!existsSync('/bin/sh') || process.platform === 'win32')(
		'run on the host in the same shell as a foreground call',
		async () => {
			setHostCommandShellForTesting(NO_BASH)
			const registry = new BackgroundJobRegistry()
			const job = registry.start({ owner: 'o', command: 'echo "$0"', workingDirectory: tmpdir() })
			await registry.waitForExit(job.id)
			expect(registry.read(job.id).chunk).toContain('/bin/sh')
		},
	)
})

describe('scheduled script shells on Windows', () => {
	const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
	const GIT_SH = 'C:\\Program Files\\Git\\bin\\sh.exe'
	const PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
	const WINPS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

	function win(
		executables: readonly string[],
		env: NodeJS.ProcessEnv = {},
		powershell: readonly string[] = [PWSH, WINPS],
	): CommandShellProbe {
		return {
			env: { ProgramFiles: 'C:\\Program Files', ...env },
			platform: 'win32',
			isExecutable: (path) => executables.includes(path),
			cwd: 'C:\\work',
			windowsPowerShell: () => powershell,
		}
	}

	it('finds Git Bash for bash and its sh.exe for sh, never WSL bash from PATH', () => {
		const p = win([GIT_BASH, GIT_SH])
		expect(findScriptShell('bash', p)).toMatchObject({
			path: GIT_BASH,
			dialect: 'bash',
			windows: true,
		})
		expect(findScriptShell('sh', p)).toMatchObject({ path: GIT_SH, dialect: 'sh', windows: true })
		expect(findScriptShell('bash', win([]))).toBeUndefined()
	})

	it('takes NAMZU_BASH_SHELL when it names bash.exe or sh.exe by absolute path', () => {
		const custom = 'D:\\tools\\bash.exe'
		const p = win([custom, GIT_BASH], { NAMZU_BASH_SHELL: custom })
		expect(findScriptShell('bash', p)).toMatchObject({ path: custom, source: 'override' })
		// A missing override stops the job; it does not fall back to Git's bash.
		expect(findScriptShell('bash', win([GIT_BASH], { NAMZU_BASH_SHELL: custom }))).toBeUndefined()
		// A relative override can name different programs from different folders.
		expect(
			findScriptShell('bash', win(['bash.exe'], { NAMZU_BASH_SHELL: 'bash.exe' })),
		).toBeUndefined()
	})

	it('refuses an override that is not bash or sh instead of ignoring it', () => {
		const p = win([GIT_BASH, GIT_SH, 'C:\\Windows\\System32\\cmd.exe'], {
			NAMZU_BASH_SHELL: 'C:\\Windows\\System32\\cmd.exe',
		})
		expect(findScriptShell('bash', p)).toBeUndefined()
		expect(findScriptShell('sh', p)).toBeUndefined()
		expect(windowsShellOverrideProblem(p.env)).toBe('cmd')
		expect(windowsShellOverrideProblem({ NAMZU_BASH_SHELL: 'C:\\x\\bash.exe' })).toBeUndefined()
	})

	it('picks pwsh first, then Windows PowerShell, and never a program in the working directory', () => {
		expect(findScriptShell('powershell', win([PWSH, WINPS]))?.path).toBe(PWSH)
		expect(findScriptShell('powershell', win([WINPS]))?.path).toBe(WINPS)
		const planted = 'C:\\work\\pwsh.exe'
		expect(findScriptShell('powershell', win([planted], {}, [planted]))).toBeUndefined()
		expect(
			findScriptShell('powershell', win([PWSH], {}, ['pwsh.exe', 'C:\\x\\evil.exe'])),
		).toBeUndefined()
		expect(findScriptShell('powershell', win([]))).toBeUndefined()
		expect(findScriptShell('powershell', probe(['/usr/bin/pwsh']))).toBeUndefined()
	})

	it('defaults to bash, and to PowerShell on Windows without Git Bash', () => {
		expect(defaultScriptShellName(win([GIT_BASH]))).toBe('bash')
		expect(defaultScriptShellName(win([WINPS]))).toBe('powershell')
		expect(defaultScriptShellName(probe([]))).toBe('bash')
	})

	it('passes a PowerShell script as one encoded argument', () => {
		const shell = findScriptShell('powershell', win([PWSH])) as CommandShell
		const script = `Write-Output "a'b" ; "$env:X" # ünï`
		const spawn = hostShellSpawn(script, {}, shell)
		expect(spawn.file).toBe(PWSH)
		const encoded = spawn.args.at(-1) as string
		expect(spawn.args.at(-2)).toBe('-EncodedCommand')
		expect(spawn.args.join(' ')).not.toContain('Write-Output')
		expect(Buffer.from(encoded, 'base64').toString('utf16le')).toContain(script)
	})
})
