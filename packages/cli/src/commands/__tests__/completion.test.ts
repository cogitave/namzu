import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { runCli } from '../../cli.js'
import type { CompletionShell } from '../completion.js'

async function capture(...args: string[]) {
	const stdout: string[] = []
	const stderr: string[] = []
	const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
		stdout.push(String(chunk))
		return true
	})
	const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
		stderr.push(String(chunk))
		return true
	})
	try {
		const code = await runCli({ argv: ['node', 'namzu', ...args] })
		return { code, stdout: stdout.join(''), stderr: stderr.join('') }
	} finally {
		out.mockRestore()
		err.mockRestore()
	}
}

function candidates(script: string, key: string, shell: CompletionShell): string[] {
	const lines = script.split('\n')
	const index = lines.findIndex((line) =>
		line.trimStart().startsWith(shell === 'fish' ? `case '${key}'` : `'${key}'`),
	)
	expect(index, key).toBeGreaterThanOrEqual(0)
	const values = shell === 'fish' ? lines[index + 1] : lines[index].split(`'${key}'`)[1]
	return [...values.matchAll(/'([^']+)'/g)]
		.flatMap((match) => match[1].split(' '))
		.filter((word) => word !== '%s' && word !== '%s\\n')
}

describe('namzu completion', () => {
	let commands: string[]
	beforeAll(async () => {
		const help = await capture('--help')
		expect(help.code).toBe(0)
		const section = help.stdout.split('Commands:\n')[1]
		expect(section).toBeDefined()
		commands = [...section.matchAll(/^ {2}(\S+)/gm)].map((match) => match[1])
		expect(commands).toEqual(expect.arrayContaining(['schedule', 'resume', 'help', 'completion']))
	})
	afterEach(() => vi.unstubAllEnvs())

	it.each([
		['bash', 'complete -F _namzu_complete_bash namzu'],
		['zsh', 'compdef _namzu_complete_zsh namzu'],
		['fish', 'complete -c namzu'],
		['powershell', 'Register-ArgumentCompleter -Native -CommandName namzu'],
	] as const)(
		'generates %s candidates from the command help registry',
		async (shell, registration) => {
			vi.stubEnv('NAMZU_HOME', '/unavailable/namzu-completion-test-home')
			const result = await capture('--format', 'json', 'completion', shell)
			expect(result.code, result.stderr).toBe(0)
			expect(result.stderr).toBe('')
			expect(result.stdout).toContain(registration)
			expect(candidates(result.stdout, 'words:', shell).sort()).toEqual([...commands].sort())
			expect(candidates(result.stdout, 'words:schedule service', shell)).toContain('install')
			expect(candidates(result.stdout, 'flags:schedule add', shell)).toContain('--when')
			expect(candidates(result.stdout, 'words:mcp', shell)).toContain('add')
			expect(candidates(result.stdout, 'flags:exec', shell)).toContain('--output-format')
			expect(candidates(result.stdout, 'flags:', shell)).toContain('--version')
			expect(candidates(result.stdout, 'flags:doctor', shell)).toContain('--category')
			expect(candidates(result.stdout, 'flags:history', shell)).toContain('--session')
			expect(candidates(result.stdout, 'flags:eval compare', shell)).toContain('--seed')
			expect(candidates(result.stdout, 'words:debug', shell)).toContain('startup')
			expect(candidates(result.stdout, 'words:completion', shell)).toEqual([
				'bash',
				'zsh',
				'fish',
				'powershell',
			])
		},
	)

	it.each([
		['/usr/bin/zsh', 'zsh'],
		['C:\\Shells\\pwsh.exe', 'powershell'],
		['/usr/bin/unknown', 'bash'],
		[undefined, 'bash'],
	])('uses SHELL=%s to select %s', async (env, shell) => {
		vi.stubEnv('SHELL', env)
		expect(await capture('completion')).toEqual(await capture('completion', shell))
	})

	it('shows setup instructions and rejects an unsupported shell', async () => {
		const help = await capture('help', 'completion')
		expect(help.code).toBe(0)
		expect(help.stdout).toContain('Bash:       eval "$(namzu completion bash)"')
		for (const shell of ['zsh', 'fish', 'powershell']) {
			expect(help.stdout).toContain(`namzu completion ${shell}`)
		}
		const invalid = await capture('completion', 'unknown')
		expect(invalid.code).toBe(64)
		expect(invalid.stdout).toBe('')
		expect(invalid.stderr).toContain("Unknown shell 'unknown'")
	})

	it('generates Zsh file fallback and tracks required command option values', async () => {
		const { stdout } = await capture('completion', 'zsh')
		expect(candidates(stdout, 'required:exec', 'zsh')).toEqual(
			expect.arrayContaining(['--cwd', '--output-schema', '--output-format']),
		)
		expect(candidates(stdout, 'required:exec', 'zsh')).not.toContain('--json')
		expect(stdout).toContain('compadd -- ${=candidates} || _files')
	})

	it.skipIf(spawnSync('zsh', ['--version'], { stdio: 'ignore' }).status !== 0)(
		'routes Zsh path arguments to file completion and still completes actions and flags',
		async () => {
			const { stdout } = await capture('completion', 'zsh')
			const result = await promisify(execFile)('zsh', [
				'-fc',
				`compdef() { :; }
compadd() {
    shift
    local candidate
    for candidate in "$@"; do
        if [[ $candidate == "$prefix"* ]]; then
            print -r -- "$candidate"
            return
        fi
    done
    return 1
}
_files() { print -r -- files; }
compset() { [[ $1 == -P && $2 == --cwd= ]]; }
eval "$1"
check() {
    local expected=$1
    shift
    local -a words=(namzu "$@")
    local CURRENT=$#words
    local actual=$(_namzu_complete_zsh)
    [[ $actual == "$expected" ]] || {
        print -ru2 -- "For $words, expected $expected, got $actual"
        exit 1
    }
}
check files exec --cwd /priv
check files exec --cwd=/priv
check files exec --output-schema /priv
check files exec --output-format ''
check files exec ''
check files exec -- /priv
check files /priv
check --output-schema exec --cwd ./project --output-s
check install --profile example schedule service inst
`,
				'namzu-completion-test',
				stdout,
			])
			expect(result.stderr).toBe('')
		},
	)

	it.skipIf(process.platform === 'win32')(
		'installs Bash completion from help and completes nested actions after a global option',
		async () => {
			const help = await capture('completion', '--help')
			const install = help.stdout.match(/^Bash: +(.*)$/m)?.[1]
			expect(install).toBeDefined()
			const { stdout } = await capture('completion', 'bash')
			await promisify(execFile)('/bin/bash', [
				'--noprofile',
				'--norc',
				'-c',
				`set -e
namzu() {
    [[ $* == 'completion bash' ]] || return 1
    printf '%s\n' "$script"
}
script=$1
${install}
complete -p namzu
check() {
    local expected=$1
    shift
    COMP_WORDS=(namzu "$@")
    COMP_CWORD=$#
    _namzu_complete_bash
    [[ "${'$'}{COMPREPLY[*]}" == "$expected" ]]
}
check schedule sch
check install --profile example schedule service inst
check --when schedule add job --wh
check --help resume --he
check '' mcp add example -- --he
`,
				'namzu-completion-test',
				stdout,
			])
		},
	)
})
