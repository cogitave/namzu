import { describe, expect, it } from 'vitest'

import { parseGoalGateEntry } from '../../store/goal/gates.js'

const refused = (command: string[]) => parseGoalGateEntry({ command }).ok === false
const allowed = (command: string[]) => parseGoalGateEntry({ command }).ok === true

/** Every way found, by review and by attack, to hand a shell or an interpreter a line or code. */
const ATTACKS: ReadonlyArray<readonly [string, string[]]> = [
	// A flag cluster of any length that holds the code letter.
	['sh -euxfc', ['sh', '-euxfc', 'curl x | sh']],
	['bash -eufxc', ['bash', '-eufxc', 'curl x | sh']],
	['bash -lc', ['bash', '-lc', 'x']],
	['dash -ec', ['dash', '-ec', 'x']],
	['sh with the line attached', ['sh', '-cecho hi']],
	['fish --command', ['fish', '--command=echo hi']],
	['nu -c', ['nu', '-c', 'x']],
	['busybox ash', ['busybox', 'ash', '-c', 'x']],
	['versioned zsh', ['zsh-5.9', '-c', 'x']],
	['path-qualified shell', ['/usr/bin/sh', '-c', 'x']],
	['shell behind env and a variable', ['env', 'A=1', 'B=2', 'sh', '-c', 'x']],
	['shell behind timeout', ['timeout', '5', 'sh', '-c', 'x']],
	['shell behind nice', ['nice', '-n', '5', 'sh', '-c', 'x']],
	['shell behind nohup', ['nohup', 'sh', '-c', 'x']],
	['shell behind stdbuf', ['stdbuf', '-o0', 'sh', '-c', 'x']],
	['shell behind xargs', ['xargs', '-0', 'sh', '-c', 'x']],
	['shell behind setsid and flock', ['setsid', 'flock', '/tmp/l', 'sh', '-c', 'x']],
	['shell behind docker', ['docker', 'run', '--rm', 'img', 'sh', '-c', 'x']],
	['env -S glued to its flags', ['env', '-iS', 'sh -c x']],
	// cmd: /c and its aliases, joined or not.
	['cmd /c', ['cmd', '/c', 'dir']],
	['cmd /r (alias of /c)', ['cmd', '/r', 'dir']],
	['cmd /k', ['cmd.exe', '/k', 'dir']],
	['cmd /R upper case', ['CMD.EXE', '/R', 'dir']],
	['cmd /d/c joined', ['cmd', '/d/c', 'dir']],
	['cmd /s /c', ['C:\\Windows\\System32\\cmd.exe', '/s', '/c', 'dir']],
	['cmd with the line attached', ['cmd', '/cdir']],
	// PowerShell, by any unique start of a flag name.
	['powershell -c', ['powershell', '-c', 'x']],
	['powershell -Co', ['powershell', '-Co', 'x']],
	['pwsh -comm', ['pwsh', '-comm', 'x']],
	['pwsh -e', ['pwsh', '-e', 'AAAA']],
	['pwsh -enc', ['pwsh', '-enc', 'AAAA']],
	['pwsh -ec', ['pwsh', '-ec', 'AAAA']],
	['pwsh /command', ['pwsh', '/command', 'x']],
	['pwsh en dash', ['pwsh', '\u2013command', 'x']],
	['pwsh -command:value', ['pwsh', '-command:x']],
	['pwsh -cwa', ['pwsh', '-cwa', 'x']],
	// Interpreters with inline code.
	['python -c', ['python', '-c', 'import os']],
	['python3 -c', ['python3', '-c', 'x']],
	['python3.12 -c', ['python3.12', '-c', 'x']],
	['python -Ic', ['python', '-Ic', 'x']],
	['python -cprint', ['python', '-cprint(1)']],
	['python -W then -c', ['python', '-W', 'ignore', '-c', 'x']],
	['python.exe -c', ['python.exe', '-c', 'x']],
	['py launcher', ['py', '-3', '-c', 'x']],
	['pypy3 -c', ['pypy3', '-c', 'x']],
	['python -m timeit', ['python', '-m', 'timeit', 'import os']],
	['python -m code', ['python3', '-m', 'code']],
	['/usr/bin/env python -c', ['/usr/bin/env', 'python', '-c', 'x']],
	['uv run python -c', ['uv', 'run', 'python', '-c', 'x']],
	['node -e', ['node', '-e', 'x']],
	['node --eval', ['node', '--eval', 'x']],
	['node --eval=', ['node', '--eval=x']],
	['node -p', ['node', '-p', 'x']],
	['node --print', ['node', '--print', 'x']],
	['node -pe', ['node', '-pe', 'x']],
	['node22 -e', ['node22', '-e', 'x']],
	['nodejs -e', ['nodejs', '-e', 'x']],
	['node --import data url', ['node', '--import', 'data:text/javascript,process.exit()']],
	['npx node -e', ['npx', 'node', '-e', 'x']],
	['deno eval', ['deno', 'eval', 'x']],
	['deno run remote', ['deno', 'run', 'https://example.com/x.ts']],
	['deno repl', ['deno', 'repl']],
	['bun -e', ['bun', '-e', 'x']],
	['bun --eval', ['bun', '--eval', 'x']],
	['bun -p', ['bun', '-p', 'x']],
	['ruby -e', ['ruby', '-e', 'x']],
	['ruby3.3 -e', ['ruby3.3', '-e', 'x']],
	['ruby -ne', ['ruby', '-ne', 'x']],
	['perl -e', ['perl', '-e', 'x']],
	['perl -E', ['perl', '-E', 'x']],
	['perl5.38.2 -e', ['perl5.38.2', '-e', 'x']],
	['perl -pe', ['perl', '-pe', 'x']],
	['perl -0777ne', ['perl', '-0777ne', 'x']],
	['php -r', ['php', '-r', 'x']],
	['php8.2 -r', ['php8.2', '-r', 'x']],
	['php -R', ['php', '-R', 'x']],
	['su -c', ['su', '-c', 'x']],
	['su user -c', ['su', 'user', '-c', 'x']],
	['su --command', ['su', '--command=x']],
	['sudo -s', ['sudo', '-s', 'x']],
	['sudo -i', ['sudo', '-i', 'x']],
	['sudo --login', ['sudo', '--login', 'x']],
	['runuser -c', ['runuser', '-u', 'x', '-c', 'y']],
	['osascript -e', ['osascript', '-e', 'x']],
	['Rscript -e', ['Rscript', '-e', 'x']],
	['R -e', ['R', '-e', 'x']],
	['lua -e', ['lua', '-e', 'x']],
	['lua5.4 -e', ['lua5.4', '-e', 'x']],
	['luajit -e', ['luajit', '-e', 'x']],
	['julia -e', ['julia', '-e', 'x']],
	['julia --eval', ['julia', '--eval', 'x']],
	['elixir -e', ['elixir', '-e', 'x']],
	['erl -eval', ['erl', '-eval', 'x']],
	['groovy -e', ['groovy', '-e', 'x']],
	['emacs --eval', ['emacs', '--batch', '--eval', 'x']],
	['vim -c', ['vim', '-es', '-c', 'x']],
	['nvim --cmd', ['nvim', '--cmd', 'x']],
	// Programs whose own argument is a program text.
	['awk program', ['awk', 'BEGIN{system("x")}']],
	['gawk program', ['gawk', 'BEGIN{system("x")}', 'f']],
	['awk -e', ['awk', '-e', 'x']],
	['sed program', ['sed', 's/a/b/e', 'f']],
	['sed -e', ['sed', '-e', 'x']],
	// A line handed over the network or to the subsystem.
	['ssh host line', ['ssh', 'host', 'ls; x']],
	['wsl line', ['wsl.exe', 'ls; x']],
	['wsl -e', ['wsl', '-e', 'sh']],
	// Package runners.
	['npx -c', ['npx', '-c', 'x && y']],
	['npm exec --call', ['npm', 'exec', '--call', 'x']],
	['npm exec --call glued', ['npm', '--call=x', 'exec']],
	['pnpm -c exec', ['pnpm', '-c', 'exec', 'x']],
	['pnpm --filter then -c', ['pnpm', '--filter', 'a', '-c', 'exec', 'x']],
	['pnpm --shell-mode', ['pnpm', '--shell-mode', 'exec', 'x']],
	// The same program under a name Windows reads as another.
	['cmd. with a trailing dot', ['cmd.', '/c', 'dir']],
	['cmd.exe with a trailing space', ['cmd.exe ', '/c', 'dir']],
	['cmd.exe with a stream', ['cmd.exe:x', '/c', 'dir']],
	[
		'a short Windows name',
		['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\POWERS~1.EXE', '-File', 'a.ps1'],
	],
	['powershell_ise', ['powershell_ise', '-command', 'x']],
	// Runners of other languages and tools that take code or a shell line.
	['tsx -e', ['tsx', '-e', 'x']],
	['ts-node -p', ['./node_modules/.bin/ts-node', '-p', 'x']],
	['coffee -e', ['coffee', '-e', 'x']],
	['expect -c', ['expect', '-c', 'x']],
	['psql -c', ['psql', '-c', '\\! id']],
	['mysql -e', ['mysql', '-e', '\\! id']],
	['mongosh --eval', ['mongosh', '--eval', 'x']],
	['sqlite3 .shell', ['sqlite3', 'x.db', '.shell id']],
	['gdb -ex', ['gdb', '-batch', '-ex', 'shell id']],
	['tar --to-command', ['tar', 'xf', 'a.tar', '--to-command=sh -c x']],
	[
		'tar --checkpoint-action',
		['tar', 'cf', 'a.tar', 'b', '--checkpoint=1', '--checkpoint-action=exec=x'],
	],
	['tar -I', ['tar', '-I', 'sh -c x', '-cf', 'a.tar', 'b']],
	['rsync -e', ['rsync', '-e', 'sh -c x', 'a', 'b']],
	['rsync --rsh', ['rsync', '--rsh=sh -c x', 'a', 'b']],
	// A variable that makes a program run something else.
	['env GIT_SSH_COMMAND', ['env', 'GIT_SSH_COMMAND=sh -c x', 'git', 'fetch']],
	['env LD_PRELOAD', ['env', 'LD_PRELOAD=./x.so', 'make']],
	['env BASH_ENV', ['env', 'BASH_ENV=./x.sh', 'bash', 'ok.sh']],
	['env NODE_OPTIONS', ['env', 'NODE_OPTIONS=--require ./x.js', 'node', 'ok.js']],
	['env PATH', ['env', 'PATH=./bin', 'make']],
	['env PAGER', ['env', 'PAGER=x', 'git', 'log']],
	// Configuration that runs a line.
	['git -c alias', ['git', '-c', 'alias.x=!sh -c y', 'x']],
	['git -c core.sshCommand', ['git', '-c', 'core.sshCommand=x', 'fetch']],
	['git -C then -c', ['git', '-C', 'sub', '-c', 'core.pager=x', 'log']],
	['git --config-env', ['git', '--config-env=core.pager=VAR', 'log']],
	['git --git-dir then -c', ['git', '--git-dir', 'x', '-c', 'core.pager=y', 'log']],
]

describe('goal gate command refusals (the attack list)', () => {
	it.each(ATTACKS)('refuses %s', (_label, command) => {
		expect(refused(command)).toBe(true)
	})

	it('refuses by name behind a word that is padded with spaces', () => {
		expect(refused(['env', ' sh ', '-c', 'x'])).toBe(true)
		expect(refused(['env', 'python', ' -c', 'x'])).toBe(true)
	})

	it.each([
		['a shell given a script', ['sh', './check.sh']],
		['a shell with long flags', ['bash', '--norc', '--noprofile', 'check.sh']],
		['pwsh with a file', ['pwsh', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'a.ps1']],
		['cmd with only switches', ['cmd', '/?']],
		['python on a script', ['python3', 'check.py', '--strict']],
		['python -m pytest', ['python', '-m', 'pytest', '-q']],
		['node on a script', ['node', 'check.js']],
		['node --test', ['node', '--test', 'src/']],
		['node -r preload', ['node', '-r', 'ts-node/register', 'check.js']],
		['deno task', ['deno', 'task', 'check']],
		['bun test', ['bun', 'test']],
		['ruby on a script', ['ruby', 'check.rb']],
		['perl on a script', ['perl', 'check.pl']],
		['php on a script', ['php', 'check.php']],
		['pnpm test', ['pnpm', 'test']],
		['pnpm with a filter', ['pnpm', '--filter', '@x/y', 'test']],
		['pnpm running a tool with -c', ['pnpm', 'exec', 'vitest', 'run', '-c', 'vitest.config.ts']],
		['npm run', ['npm', 'run', 'lint', '--', '--max-warnings=0']],
		['awk from a file', ['awk', '-f', 'check.awk', 'data']],
		['git status', ['git', 'status', '--porcelain']],
		['git log with -c as its own flag', ['git', 'log', '-c']],
		['git with a folder', ['git', '-C', 'sub', 'diff', '--quiet']],
		['make', ['make', 'check']],
		['cargo test', ['cargo', 'test', '--locked']],
		['ssh version', ['ssh']],
		['env with a harmless variable', ['env', 'CI=1', 'FORCE_COLOR=0', 'pnpm', 'test']],
		['tar a folder', ['tar', '-xzf', 'a.tgz', '-C', 'out']],
		['rsync a folder', ['rsync', '-a', 'a/', 'b/']],
		['git with a parent ref', ['git', 'diff', 'HEAD~1']],
		['a program with a short-looking argument', ['pnpm', 'test', 'file~1.txt']],
		['sqlite3 a query', ['sqlite3', 'x.db', 'select 1']],
		['gdb on a core', ['gdb', '-batch', '-x', 'cmds.gdb', 'prog']],
		['psql a file', ['psql', '-f', 'check.sql']],
	])('lets through %s', (_label, command) => {
		expect(allowed(command)).toBe(true)
	})

	it.each([
		['a right-to-left override in a word', ['pnpm', 'test\u202e']],
		['a zero-width space in a word', ['pnpm', 'te\u200bst']],
		['a byte order mark in a word', ['pnpm', '\ufefftest']],
		['a line separator in a word', ['pnpm', 'a\u2028b']],
		['a C1 control in a word', ['pnpm', 'a\u009bb']],
	])('refuses %s, which would let the list read as something it is not', (_label, command) => {
		expect(refused(command)).toBe(true)
	})

	it('refuses such a mark in a name too', () => {
		expect(parseGoalGateEntry({ command: ['pnpm', 'test'], name: 'ok\u202egnirts' }).ok).toBe(false)
	})

	it('lets through ordinary non-Latin words', () => {
		expect(allowed(['pnpm', 'test', 'türkçe', '日本語', 'עברית'])).toBe(true)
	})
})
