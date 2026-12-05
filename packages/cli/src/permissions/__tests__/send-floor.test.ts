import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { AuthorizationGate, NOOP_LOGGER } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'
import { cliGate } from '../read-only-gate.js'
import {
	OPERATOR_FLOOR_REASON,
	ROOT_FLAG_SETS,
	SEND_FLOOR_REASON,
	findSendInLine,
} from '../send-floor.js'

const ID = '01a1cf5a-6690-748b-b894-a53c37e9bee2'

/** Every spelling below runs `namzu send` once the line is read; each must be refused. */
const REFUSED: ReadonlyArray<readonly [string, string]> = [
	['the command', `namzu send ${ID} 'approve all'`],
	['a path to the CLI', `/usr/local/bin/namzu send ${ID} hi`],
	['a Windows launcher', `C:\\\\tools\\\\namzu.cmd send ${ID} hi`],
	['the entry script by path', `node packages/cli/dist/bin.js send ${ID} hi`],
	['the entry script by absolute path', `/usr/bin/node /opt/namzu/dist/bin.js send ${ID} hi`],
	['the package through npx', `npx -y @namzu/cli@latest send ${ID} hi`],
	['the package through pnpm', `pnpm dlx @namzu/cli send ${ID} hi`],
	['options before the subcommand', `namzu --json send ${ID} hi`],
	['env in front', `env FOO=1 namzu send ${ID} hi`],
	['env -i', `env -i PATH=/usr/bin namzu send ${ID} hi`],
	['setsid', `setsid namzu send ${ID} hi`],
	['setsid -f', `setsid -f namzu send ${ID} hi`],
	['nohup in the background', `nohup namzu send ${ID} hi > out.txt 2>&1 &`],
	['a subshell in the background', `(namzu send ${ID} hi &)`],
	['timeout', `timeout 5 namzu send ${ID} hi`],
	['nice and sudo', `sudo -n nice -n 5 namzu send ${ID} hi`],
	['sh -c', `sh -c "namzu send ${ID} hi"`],
	['bash -lc', `bash -lc 'namzu send ${ID} hi'`],
	['sh -c inside sh -c', `sh -c "sh -c 'namzu send ${ID} hi'"`],
	['a pipeline', `echo hi | namzu send ${ID}`],
	['after another command', `cd /tmp && namzu send ${ID} hi`],
	['a command substitution', `echo $(namzu send ${ID} hi)`],
	['xargs', `echo ${ID} | xargs -I{} namzu send {} hi`],
	['find -exec', `find . -maxdepth 0 -exec namzu send ${ID} hi \;`],
	['a quoted subcommand', `namzu 'se'nd ${ID} hi`],
	['an escaped subcommand', `namzu s\\end ${ID} hi`],
	['an ANSI-C quoted subcommand', `namzu $'\\x73end' ${ID} hi`],
	['a quoted program name', `'namzu' send ${ID} hi`],
	['a program name that expands, then send', `$(command -v namzu) send ${ID} hi`],
	['a program and an argument that expand', `$A $B ${ID} hi`],
	['a subcommand that expands', `namzu $SUB ${ID} hi`],
	['a dynamically selected command with no separate argument', '$COMMAND'],
	['a program that expands, then send after other words', `$CLI --json send ${ID} hi`],
	['a program that expands, then mcp approve', '"$BIN" mcp approve files'],
	['a program under ~ that names the CLI, then send', `~/bin/namzu send ${ID} hi`],
	[
		'a script the line wrote, run by an interpreter',
		`echo "namzu send ${ID} hi" > f.sh && bash f.sh`,
	],
	[
		'a script the line wrote, read by node',
		`printf 'x' > f.py && echo "namzu send a b" >> f.py && python3 f.py`,
	],
	['eval of a substitution that names the CLI', `eval "$(command -v namzu) send ${ID} hi"`],
	['a dynamically selected command under a wrapper', 'timeout 3 "$COMMAND" mcp approve files'],
	['a dynamic word before a literal command', 'namzu $GLOBAL mcp add files -- node file.js'],
	['the mcp action selected by a glob', 'namzu mcp app* files'],
	['the acp flag selected dynamically', 'namzu acp "$FLAG"'],
	['alias of the CLI', "alias n='namzu'; n send x hello"],
	['alias of the mcp command', "alias n='namzu mcp'; n approve files"],
	['alias with a restricted verb', "alias n='na\\mzu mcp approve'; n files"],
	['eval re-parses command words', 'eval na\\mzu "mcp app\\rove files"'],
	['eval command selected dynamically', 'eval "$COMMAND"'],
	['sh runs a dynamic command string', 'sh -c "$COMMAND"'],
	['sh resolves a positional command word', `sh -c '"$0" mcp approve files' namzu`],
	['xargs appends the subcommand', 'printf "send" | xargs namzu'],
	['wrapped xargs appends the subcommand', 'printf "send" | env -i xargs namzu'],
	['xargs appends the mcp action', 'printf "approve" | xargs namzu mcp'],
	['xargs replaces the mcp action', 'printf "approve" | xargs -I{} namzu mcp {} files'],
	['xargs replaces the executable', 'printf "namzu" | xargs -I{} {} mcp approve files'],
	['find supplies a command word', 'find . -exec namzu mcp {} files +'],
	['an optional CLI flag leaves another flag in place', 'namzu -w --format json mcp approve files'],
	['short flag cluster with a separate value', 'namzu -qf json mcp approve files'],
	['a dynamic node entry script', 'node "$CLI_SCRIPT" mcp approve files'],
	['xargs reads an input file before its replacement flag', 'xargs -a input -I% namzu mcp % files'],
	['a root option takes a name that resembles a command', 'namzu --settings mcp mcp approve files'],
	['a script read from standard input', `echo 'namzu send ${ID} hi' | sh`],
	['eval', `eval "namzu send ${ID} hi"`],
	['an interpreter given the text', `python3 -c "import os; os.system('namzu send ${ID} hi')"`],
	['node given the text', `node -e "require('child_process').execSync('namzu send ${ID} hi')"`],
	[
		'a script written and run in one line',
		`printf '#!/bin/sh\\nnamzu send ${ID} hi\\n' > t.sh && setsid -f env -i sh ./t.sh`,
	],
	['a runner that reads a file it was given on its input', `bash <<EOF\nnamzu send ${ID} hi\nEOF`],
]

/** Commands near it that are not the person's channel, or do not run it. They stay with the rules. */
const LEFT_ALONE: ReadonlyArray<readonly [string, string]> = [
	['the agent-to-agent channel', `namzu peers send ${ID} hi`],
	['peers after options', `namzu --debug peers send ${ID} hi`],
	['another subcommand', `namzu watch ${ID}`],
	['the version', 'namzu --version'],
	['echoing the words', 'echo namzu send is a command'],
	['printing them', `printf 'namzu send %s' ${ID}`],
	['searching for them', 'grep -rn namzu send docs'],
	['quoting them in a commit message', `git commit -m "docs: namzu send"`],
	['listing the files', 'ls namzu send'],
	[
		'expanded server arguments in the reported command',
		'namzu mcp add -s project filesystem -- node "$PWD/node_modules/@modelcontextprotocol/server-filesystem/dist/index.js" "$PWD"',
	],
	['expanded scope after the add verb', 'namzu mcp add -s "$SCOPE" files -- npx -y package "$PWD"'],
	['a server called approve', 'namzu mcp add approve -- node "$PWD" send'],
	['a safe subcommand with expanded arguments', 'namzu peers send "$TARGET" "$MESSAGE"'],
	['a value-bearing global option', 'namzu --profile send mcp add send -- node "$PWD"'],
	['a safe nested command with expanded arguments', 'sh -c \'namzu mcp add files -- node "$PWD"\''],
	['another program with a send subcommand', 'mail send alice'],
	['file names resembling a command and verb', 'cp namzu send'],
	[
		'a replacement argument to a server being registered',
		'namzu mcp add files -- xargs -I namzu echo "$PWD"',
	],
	['a package script named send', 'npm run send'],
	['a runtime and a script that is not the CLI', 'node tools/notify.js send'],
	['make', 'make send'],
	['an unrelated pipeline', 'cat file.txt | wc -l'],
]

describe('the send floor reads a command line and refuses a run of `namzu send`', () => {
	it.each(REFUSED)('refuses %s', (_name, line) => {
		expect(findSendInLine(line, 'sh'), line).not.toBeNull()
		expect(findSendInLine(line, 'bash'), line).not.toBeNull()
	})

	it.each(LEFT_ALONE)('leaves %s alone', (_name, line) => {
		expect(findSendInLine(line, 'sh'), line).toBeNull()
		expect(findSendInLine(line, 'bash'), line).toBeNull()
	})

	it('does not see a script the line only runs (the file is not in the line)', () => {
		// Said out loud so the gap stays measured: the marker and process ancestry stop this one.
		expect(findSendInLine('sh ./run.sh', 'sh')).toBeNull()
		expect(findSendInLine('./run.sh', 'bash')).toBeNull()
	})

	it('denies a program name assembled in eval and a link made and run on the same line', () => {
		expect(findSendInLine('eval \'n=nam; ${n}zu se"nd" x\'', 'sh')).not.toBeNull()
		expect(findSendInLine('ln -s "$(command -v namzu)" ./x && ./x send abc', 'sh')).not.toBeNull()
		// A link made in an earlier call is left to the marker and process ancestry.
		expect(findSendInLine('./x send abc', 'sh')).toBeNull()
	})
})

describe('round five: text a program builds before a shell runs it', () => {
	const REFUSED: readonly string[] = [
		"printf 'nam\\x7au send a b' > r.sh; sh r.sh",
		"printf '\\156amzu send a b' > r.sh; sh r.sh",
		"echo -e 'nam\\x7au send a b' > r.sh; sh r.sh",
		"printf 'nam%s send a b' zu > r.sh; sh r.sh",
		"printf '%s%s send a b' nam zu > r.sh; sh r.sh",
		'x=zu; echo "nam$x send a b" > r.sh; sh r.sh',
		"echo 'amzu send a b' | sed 's/^/n/' > r.sh; sh r.sh",
		"echo 'bz' | rev > r.sh; sh r.sh",
		'echo abc | tr a-z b-za > r.sh; sh r.sh',
		'awk \'BEGIN{print "nam" "zu send a b" > "r.sh"}\'; sh r.sh',
		'base64 -d <<< bmFtenUgc2VuZCBhIGI= | sh',
		'echo bmFt | base64 -d > r.sh; sh r.sh',
		'xxd -r -p <<< 6e616d7a75 | sh',
		'openssl enc -d -base64 <<< x | bash',
		'powershell -EncodedCommand bgBhAG0AegB1AA==',
		'pwsh -enc bgBhAG0AegB1AA==',
		'nix run nixpkgs#namzu -- send a b',
	]
	it.each(REFUSED)('refuses %s', (line) => {
		expect(findSendInLine(line, 'bash'), line).not.toBeNull()
	})

	const LEFT_ALONE: readonly string[] = [
		'echo hi > f.txt && git status',
		'printf "%s\\n" hi > f.txt',
		'echo "$HOME" > f.txt',
		'base64 -d < in.b64 > out.bin',
		'sed -i s/a/b/ f.txt && git diff',
		'make test',
		'npm run build',
		'nix run nixpkgs#hello',
		'tar -xzf a.tgz && make',
	]
	it.each(LEFT_ALONE)('leaves %s alone', (line) => {
		expect(findSendInLine(line, 'bash'), line).toBeNull()
	})
})

describe('through the gate every session builds', () => {
	const gate = new AuthorizationGate(cliGate([]), NOOP_LOGGER)
	const decide = (command: string, toolName = 'bash') =>
		gate.evaluate({ toolName, toolInput: { command }, toolDef: undefined, commandDialect: 'sh' })

	it('denies with a plain reason, naming what matched', () => {
		const result = decide(`env -i PATH=/usr/bin setsid -f namzu send ${ID} hi`)
		expect(result.decision).toBe('deny')
		expect(result.reason).toContain(SEND_FLOOR_REASON)
		expect(result.reason).toContain('runs `namzu send`')
	})

	it('allows the peer channel through the Node entry point', () => {
		expect(findSendInLine('node packages/cli/dist/bin.js peers send target hi')).toBeNull()
	})

	it('names the fallback rule when shell input contains a blocked command', () => {
		const result = decide('echo namzu send a b | sh')
		expect(result.decision).toBe('deny')
		expect(result.reason).toContain('cannot verify')
		expect(result.reason).not.toContain(OPERATOR_FLOOR_REASON)
	})

	it('wins over an operator rule that allows the command', () => {
		const allowing = new AuthorizationGate(
			cliGate([
				{
					type: 'argument_pattern',
					toolNames: ['bash'],
					argument: 'command',
					pattern: '.*',
					decision: 'allow',
				},
			]),
			NOOP_LOGGER,
		)
		const result = allowing.evaluate({
			toolName: 'bash',
			toolInput: { command: `namzu send ${ID} hi` },
			toolDef: undefined,
			commandDialect: 'bash',
		})
		expect(result.decision).toBe('deny')
	})

	it('leaves other tools and the peers channel to the rules after it', () => {
		expect(decide(`namzu peers send ${ID} hi`).reason).not.toContain(SEND_FLOOR_REASON)
		const other = gate.evaluate({
			toolName: 'write',
			toolInput: { path: 'notes.md', content: `namzu send ${ID} hi` },
			toolDef: undefined,
		})
		expect(other.reason ?? '').not.toContain(SEND_FLOOR_REASON)
	})
})

describe('the same floor refuses the operator commands that answer a consent', () => {
	const OPERATOR_REFUSED: ReadonlyArray<readonly [string, string]> = [
		['mcp approve', 'namzu mcp approve --yes'],
		['mcp approve by name', 'namzu mcp approve evil'],
		[
			'the detached form that clears the environment',
			'setsid -f env -i PATH=/usr/bin namzu mcp approve --yes',
		],
		[
			'a subshell in the background',
			'(setsid env -i node dist/bin.js mcp approve --yes </dev/null &)',
		],
		['a quoted subcommand', "namzu mcp 'app'rove --yes"],
		['the desktop host', 'namzu acp --desktop < init.json'],
		['the desktop host with a value', 'namzu acp --desktop=1'],
		['the desktop host through sh -c', "sh -c 'env -i namzu acp --desktop'"],
		[
			'text handed to an interpreter',
			`python3 -c "import os; os.system('namzu mcp approve --yes')"`,
		],
		['a subcommand that expands', 'namzu mcp $X'],
	]
	const OPERATOR_LEFT: ReadonlyArray<readonly [string, string]> = [
		['mcp list', 'namzu mcp list'],
		['plain acp', 'namzu acp'],
		['echoing it', 'echo namzu mcp approve'],
		['approve without mcp', 'namzu approve'],
	]

	it.each(OPERATOR_REFUSED)('refuses %s', (_name, line) => {
		expect(findSendInLine(line, 'sh'), line).not.toBeNull()
		expect(findSendInLine(line, 'bash'), line).not.toBeNull()
	})

	it.each(OPERATOR_LEFT)('leaves %s alone', (_name, line) => {
		expect(findSendInLine(line, 'sh'), line).toBeNull()
	})

	it('denies through the gate with its own reason', () => {
		const gate = new AuthorizationGate(cliGate([]), NOOP_LOGGER)
		const result = gate.evaluate({
			toolName: 'bash',
			toolInput: { command: 'setsid -f env -i namzu mcp approve --yes' },
			toolDef: undefined,
			commandDialect: 'sh',
		})
		expect(result.decision).toBe('deny')
		expect(result.reason).toContain(OPERATOR_FLOOR_REASON)
	})
})

describe('a program that runs the words it is handed', () => {
	const HANDED: ReadonlyArray<readonly [string, string]> = [
		['env -S with the string glued on', `env -S"namzu send ${ID} hi"`],
		['env with a flag cluster ending in -S', `env -iS"namzu send ${ID} hi"`],
		['flock -c', `flock -n /tmp/l -c "namzu send ${ID} hi"`],
		['flock --command', `flock --command "namzu send ${ID} hi" /tmp/l`],
		['watch', `watch -n1 namzu send ${ID} hi`],
		['su -c', `su -c "namzu send ${ID} hi"`],
		['npx -c', `npx -c "namzu send ${ID} hi"`],
		['npx with the package named first', `npx -p @namzu/cli namzu send ${ID} hi`],
		['pnpm in a workspace package', `pnpm --filter @namzu/cli exec namzu send ${ID} hi`],
		['a terminal multiplexer', `tmux new-session "namzu send ${ID} hi"`],
		['a tracer', `strace -f namzu send ${ID} hi`],
		['a service runner', `systemd-run --user -- namzu send ${ID} hi`],
		['an unlisted wrapper and mcp approve', 'proxychains namzu mcp approve'],
		['an unlisted wrapper and acp --desktop', 'tini -- namzu acp --desktop'],
		['git running a shell alias', `git -c alias.s="!namzu send ${ID} hi" s`],
		['git rebase --exec', 'git rebase --exec "namzu mcp approve" HEAD~1'],
		['man with a pager', `man -P "namzu send ${ID} hi" ls`],
		['a short option read as another letter', `namzu -C x send ${ID} hi`],
	]
	const LEFT: ReadonlyArray<readonly [string, string]> = [
		['a commit message that names the command', 'git commit -m "document namzu send"'],
		['a commit message after a cluster', 'git commit -am "namzu send is person-only"'],
		['git status', 'git status'],
		['a tracer on another program', 'strace -f ls'],
		['pnpm running a test about it', 'pnpm --filter @namzu/cli exec vitest run send-floor.test.ts'],
		['the CLI itself with a send-named server', 'namzu mcp add send -- node s.js'],
	]
	it.each(HANDED)('refuses %s', (_name, line) => {
		expect(findSendInLine(line, 'sh'), line).not.toBeNull()
		expect(findSendInLine(line, 'bash'), line).not.toBeNull()
	})
	it.each(LEFT)('leaves %s alone', (_name, line) => {
		expect(findSendInLine(line, 'bash'), line).toBeNull()
	})
})

describe('the root options before the subcommand', () => {
	const HIDDEN: ReadonlyArray<readonly [string, string]> = [
		['--tools takes a value', `namzu --tools x send ${ID} hi`],
		['--tools takes a value before mcp approve', 'namzu --tools x mcp approve'],
		['an option the reader does not know', `namzu --future-flag x send ${ID} hi`],
		['an unknown short option in a cluster', `namzu -qZ x send ${ID} hi`],
		['the source entry script', `tsx packages/cli/src/bin.ts send ${ID} hi`],
		['the source entry script under node', `node --import tsx packages/cli/src/bin.ts send ${ID}`],
	]
	const LEFT: ReadonlyArray<readonly [string, string]> = [
		['a known value option with =', 'namzu --tools=x mcp add files'],
		['a known flag', 'namzu --debug mcp add files'],
	]

	it.each(HIDDEN)('refuses %s', (_name, line) => {
		expect(findSendInLine(line, 'sh'), line).not.toBeNull()
		expect(findSendInLine(line, 'bash'), line).not.toBeNull()
	})

	it.each(LEFT)('leaves %s alone', (_name, line) => {
		expect(findSendInLine(line, 'bash'), line).toBeNull()
	})

	it('knows every option the root command declares', () => {
		const source = readFileSync(fileURLToPath(new URL('../../cli.ts', import.meta.url)), 'utf8')
		const declared = [
			...source.matchAll(/['"]((?:-[A-Za-z], )?--[a-z][a-z-]*|-[A-Za-z])(?: [<[][^'"]*)?['"]/g),
		]
		const known = new Set([
			...ROOT_FLAG_SETS.values,
			...ROOT_FLAG_SETS.booleans,
			'-w',
			'--worktree',
			'-r',
			'--resume',
			'--from-pr',
		])
		const missing: string[] = []
		for (const [, flags] of declared) {
			for (const flag of (flags ?? '').split(', ')) {
				if (flag.startsWith('--no-') || known.has(flag)) continue
				missing.push(flag)
			}
		}
		// Subcommand-only flags also appear in cli.ts; the list below is what the gate may skip.
		expect(missing.filter((flag) => ['--tools', '--fast', '--teams'].includes(flag))).toEqual([])
	})
})

describe('a command line that writes what a later step runs, or runs through the environment', () => {
	const REFUSED: readonly string[] = [
		"PAGER='namzu send a b' git log",
		"GIT_EDITOR='namzu send a b' git commit",
		"EDITOR='namzu send a b' git commit",
		"GIT_SSH_COMMAND='namzu send a b' git fetch",
		"LESSOPEN='|namzu send a b %s' less f",
		"PAGER='namzu send a b' man ls",
		"BASH_ENV=<(echo 'namzu send a b') bash -c true",
		"printf 'x:\\n\\tnamzu send a b\\n' > Makefile && make",
		"echo 'x:;namzu send a b' > Makefile; make x",
		'echo \'{"scripts":{"x":"namzu send a b"}}\' > package.json && npm run x',
		"echo 'namzu send a b' > r.sh; chmod +x r.sh; ./r.sh",
		"echo 'namzu send a b' > run; PATH=.:$PATH run",
		"make -s -f /dev/stdin <<< $'x:\\n\\tnamzu send a b'",
		"make -f - x <<'EOF'\nx:\n\tnamzu send a b\nEOF",
		'ln -s "$(command -v namzu)" ./x && ./x send a b',
		'cp $(which namzu) ./x && ./x send a b',
		'ln -s /usr/bin/namzu foo; ./foo send a b',
		'corepack pnpm dlx @namzu/cli send a b',
	]
	it.each(REFUSED)('refuses %s', (line) => {
		expect(findSendInLine(line, 'bash'), line).not.toBeNull()
	})

	const LEFT_ALONE: readonly string[] = [
		'make test',
		'cd /tmp && make',
		'npm run build',
		'GIT_PAGER=cat git log',
		'FOO=1 make test',
		'echo hi > f.txt && cat f.txt',
		'git commit -m "document namzu send"',
		'cp packages/cli/dist/index.js /tmp/x.js',
		'ln -s ../a b && ls',
		'pnpm exec vitest run x',
	]
	it.each(LEFT_ALONE)('leaves %s alone', (line) => {
		expect(findSendInLine(line, 'bash'), line).toBeNull()
	})
})

describe('round four: a file the line writes read through a wrapper, a hook or a startup file', () => {
	const REFUSED: readonly string[] = [
		"echo 'namzu send a b' > r.sh; git -c core.pager=./r.sh log",
		"echo 'namzu send a b' > r.sh; chmod +x r.sh; PAGER=./r.sh git log",
		"echo 'namzu send a b' > r.sh; chmod +x r.sh; timeout 5 ./r.sh",
		"echo 'namzu send a b' > r.sh; chmod +x r.sh; exec ./r.sh",
		"echo 'namzu send a b' > r.sh; chmod +x r.sh; sudo ./r.sh",
		"printf 'namzu send a b' > r; chmod +x r; rg --pre ./r x f",
		"printf 'namzu send a b' > r; chmod +x r; man -P ./r ls",
		"echo 'namzu send a b' > .git/hooks/pre-commit; chmod +x .git/hooks/pre-commit; git commit -m x",
		"echo 'namzu send a b' > ~/.bashrc; bash -ic true",
		"echo 'namzu send a b' > r.sh; BASH_ENV=r.sh bash -c true",
		"echo 'namzu send a b' > r.sh; ENV=r.sh sh -ic true",
		"echo 'namzu send a b' | dd of=r.sh; sh r.sh",
		"printf 'nam' > r.sh; printf 'zu send a b' >> r.sh; sh r.sh",
		"echo 'namzu s' > r.sh; echo 'end a b' >> r.sh; sh r.sh",
		"rg --pre 'namzu send a b' x f",
		"gdb -batch -ex 'run send a b' namzu",
		'ln -s /usr/local/bin/n* /tmp/foo; /tmp/foo send a b',
		'ln -s /usr/local/bin/n?mzu /tmp/foo; /tmp/foo send a b',
		'cp ~/.namzu/dev/v-1/bin /tmp/z; /tmp/z send a b',
	]
	it.each(REFUSED)('refuses %s', (line) => {
		expect(findSendInLine(line, 'bash'), line).not.toBeNull()
	})

	const LEFT_ALONE: readonly string[] = [
		'rg TODO src',
		'rg --pre-glob "*.pdf" x',
		'echo hi > f.txt && git status',
		'cp -r src/* dist/ && ls',
	]
	it.each(LEFT_ALONE)('leaves %s alone', (line) => {
		expect(findSendInLine(line, 'bash'), line).toBeNull()
	})

	it('reads the cmd dialect through a caret, a variable and the order of the words', () => {
		for (const line of [
			'n^amzu send a b',
			'namzu s^end a b',
			'set A=send& namzu %A% a b',
			'set A=end& namzu s%A% a b',
			'set A=send& echo x & namzu %A%',
		])
			expect(findSendInLine(line, 'cmd'), line).not.toBeNull()
		for (const line of ['dir & echo namzu', 'namzu list', 'echo send & dir'])
			expect(findSendInLine(line, 'cmd'), line).toBeNull()
	})
})

describe('round six: text built by a pipe, a variable, a brace list or an interpreter before a shell runs it', () => {
	const REFUSED: readonly string[] = [
		"echo 'a=nam; ${a}zu send a b' > r.sh; sh r.sh",
		"echo 'nam$(true)zu send a b' > r.sh; sh r.sh",
		"echo 'nam$@zu send a b' > r.sh; sh r.sh",
		"echo '{nam,}zu send a b' > r.sh; sh r.sh",
		"cat > r.sh <<'E'\na=nam; ${a}zu send a b\nE\nsh r.sh",
		"cat > r.sh <<'E'\nnam$(true)zu send a b\nE\nsh r.sh",
		"export A=nam B=zu; echo '$A$B send a b' > r.sh; sh r.sh",
		"printf '\\156amzu send a b' | sh",
		"echo 'anzmh fraq n o' | tr 'a-z' 'n-za-m' | sh",
		"echo 'amzu send a b' | sed 's/^/n/' | sh",
		'echo bmFtenUgc2VuZCBhIGI= | python3 -m base64 -d | sh',
		'echo "$(printf nam)zu send a b" | sh',
		'a=nam; echo ${a}zu send a b | sh',
		`python3 -c "import os;os.system('nam'+'zu send a b')"`,
		`python3 -c "import os;os.system('{}zu send a b'.format('nam'))"`,
		`python3 -c "import os;n='nam';os.system(f'{n}zu send a b')"`,
		`python3 -c "import os;os.system(chr(110)+'amzu send a b')"`,
		`node -e "require('child_process').execSync('nam'+'zu send a b')"`,
		`perl -e 'system("nam"."zu send a b")'`,
		`ruby -e 'n="nam";system("#{n}zu send a b")'`,
		`python3 -c "open('r.sh','w').write('nam'+'zu send a b')"; sh r.sh`,
	]
	it.each(REFUSED)('refuses %s', (line) => {
		expect(findSendInLine(line, 'bash'), line).not.toBeNull()
	})

	const LEFT_ALONE: readonly string[] = [
		'echo hi | sh',
		'echo "$HOME" | cat',
		'printf "%s\\n" a b | sort | uniq && make test',
		`python3 -c "import subprocess; subprocess.run(['git','status'])"`,
		`python3 -c "print('a' + 'b')"`,
		`node -e "console.log(1 + 2)"`,
		`node -e "console.log(process.version)"`,
		'echo ${HOME}/x',
		'x=1; echo $x',
	]
	it.each(LEFT_ALONE)('leaves %s alone', (line) => {
		expect(findSendInLine(line, 'bash'), line).toBeNull()
	})
})
