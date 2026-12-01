import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
	INLINE_SHELL_MAX_COMMANDS,
	INLINE_SHELL_MAX_COMMAND_CHARS,
	INLINE_SHELL_MAX_OUTPUT_CHARS,
	InlineShellError,
	type InlineShellHookVerdict,
	type InlineShellHost,
	type InlineShellOutcome,
	SHELL_OFF_PLACEHOLDER,
	SHELL_REMOTE_PLACEHOLDER,
	SHELL_UNTRUSTED_PLACEHOLDER,
	escapeInlineShell,
	expandInlineShell,
	findInlineShell,
	shapeShellOutput,
	splitShellToolOutput,
	substituteEscaped,
} from './inline-shell.js'

const commands = (text: string): string[] => findInlineShell(text).map((m) => m.command)

describe('findInlineShell', () => {
	const table: [string, string, string[]][] = [
		['an inline command', 'before !`git status` after', ['git status']],
		['an inline command at the start of the text', '!`pwd`', ['pwd']],
		['an inline command at the start of a line', 'a\n!`pwd`\nb', ['pwd']],
		['an inline command after a tab', 'a\t!`pwd`', ['pwd']],
		['a bang glued to a word is not a command', 'wow!`pwd`', []],
		['an escaped bang is not a command', '\\!`pwd`', []],
		['an ordinary code span is never run', 'run `git status` first', []],
		['a span next to a command does not eat it', '`a` !`b` `c`', ['b']],
		['a command after prose with a span', 'use `x`, then !`y`', ['y']],
		['a double backtick span is ordinary', 'see !``pwd``', []],
		['the body may span lines', 'x !`echo a\necho b` y', ['echo a\necho b']],
		['an empty body is nothing', 'x !`` y', []],
		['an unclosed inline is plain text', 'x !`pwd', []],
		['the command is trimmed', '!`  ls -la  `', ['ls -la']],
		['two commands in order', '!`a` and !`b`', ['a', 'b']],
		['a fenced block is one command', 'x\n```!\necho a\necho b\n```\ny', ['echo a\necho b']],
		['a fence opener may have trailing spaces', '```!  \nls\n```', ['ls']],
		['a fence opener may be indented', '  ```!\nls\n  ```', ['ls']],
		['a fence with no closing line is plain text', '```!\nls\n', []],
		['an empty fence is nothing', '```!\n\n```', []],
		['an ordinary fence is masked', '```sh\n!`rm -rf x`\n```', []],
		['a tilde fence is masked', '~~~\n!`rm -rf x`\n~~~', []],
		['a shell fence inside an ordinary fence is masked', '````md\n```!\nrm x\n```\n````', []],
		['text after a masked fence still runs', '```\nx\n```\n!`ok`', ['ok']],
		['an unclosed ordinary fence masks to the end', '```\n!`x`', []],
		['a command before a fence and after it', '!`a`\n```!\nb\n```\n!`c`', ['a', 'b', 'c']],
		['CRLF is read as LF', 'a\r\n```!\r\nls\r\n```\r\n', ['ls']],
		['a lone CR is a line end', '```!\rls\r```', ['ls']],
	]
	it.each(table)('%s', (_name, text, expected) => {
		expect(commands(text)).toEqual(expected)
	})

	it('gives the offsets of the marker in the normalised text', () => {
		const [marker] = findInlineShell('ab !`ls` cd')
		expect(marker).toMatchObject({ kind: 'inline', start: 3, end: 8, raw: '!`ls`' })
	})

	it('reports a fence as one marker covering its lines', () => {
		const [marker] = findInlineShell('p\n```!\nls\n```\nq')
		expect(marker?.kind).toBe('fence')
		expect(marker?.raw).toBe('```!\nls\n```')
	})
})

describe('escapeInlineShell', () => {
	it.each([
		['plain text is left alone', 'hello world', 'hello world'],
		['a command opener is broken', 'x !`id` y', 'x ! `id` y'],
		['a fence opener is broken', '```!\nid\n```', '``` !\nid\n```'],
		['a leading bang is escaped', '!ok', '\\!ok'],
		['a backtick span of the value is kept', 'use `ls`', 'use `ls`'],
	])('%s', (_name, input, expected) => {
		expect(escapeInlineShell(input)).toBe(expected)
	})

	it('leaves nothing a reader would run', () => {
		for (const value of ['!`id`', '```!\nid\n```', ' !`id` ', '!', '`', '!`', '`!`id`']) {
			expect(findInlineShell(escapeInlineShell(value))).toEqual([])
		}
	})
})

describe('substituteEscaped where the shell reads a word again', () => {
	const V = '$(touch /nonexistent-scratch/MARKER)'
	const refused: [string, string][] = [
		['a quoted subscript', "!`a['$ARGUMENTS']=1`"],
		['a double-quoted subscript', '!`a["$ARGUMENTS"]=1`'],
		['an unquoted subscript', '!`a[$ARGUMENTS]=1`'],
		['an array initialiser with a quoted subscript', "!`arr=(['$ARGUMENTS']=1)`"],
		['an array initialiser with a subscript', '!`seen=([$ARGUMENTS]=1)`'],
		['declare -a with a subscript', "!`declare -a arr=(['$ARGUMENTS']=1)`"],
		['trap with single quotes', "!`trap 'echo $ARGUMENTS' EXIT`"],
		['trap with double quotes', '!`trap "echo $ARGUMENTS" EXIT`'],
		['eval', "!`eval 'echo $ARGUMENTS'`"],
		['let', "!`let 'x=$ARGUMENTS'`"],
		['source', '!`source $ARGUMENTS`'],
		['dot', '!`. $ARGUMENTS`'],
		['bash -c', "!`bash -c 'echo $ARGUMENTS'`"],
		['sh -c', '!`sh -c "echo $ARGUMENTS"`'],
		['a shell under xargs', '!`echo a | xargs bash -c $ARGUMENTS`'],
		['a double bracket', "!`[[ 1 -eq '$ARGUMENTS' ]]`"],
		['an arithmetic command', '!`(( x = $ARGUMENTS ))`'],
		['printf -v', "!`printf -v 'a[$ARGUMENTS]' x`"],
		['read -a', '!`read -a $ARGUMENTS`'],
		['test -v', '!`[ -v $ARGUMENTS ]`'],
		['unset', '!`unset $ARGUMENTS`'],
		['after another command', '!`echo hi; eval $ARGUMENTS`'],
		['behind env and a variable', '!`FOO=1 env eval $ARGUMENTS`'],
		['inside a command substitution', '!`echo $(eval $ARGUMENTS)`'],
		['in a fence', '```!\ntrap "echo $ARGUMENTS" EXIT\n```'],
	]
	it.each(refused)('refuses %s', (_name, template) => {
		expect(() => substituteEscaped(template, { $ARGUMENTS: V }, { dialect: 'bash' })).toThrow(
			InlineShellError,
		)
	})

	const allowed: [string, string][] = [
		['echo in single quotes', "!`echo '$ARGUMENTS'`"],
		['git log', '!`git log -n $ARGUMENTS`'],
		['a test command', '!`[ -f $ARGUMENTS ]`'],
		['a closed subscript before the value', '!`a[1]=$ARGUMENTS`'],
		['a glob before the value', '!`ls file[0-9] $ARGUMENTS`'],
		['a trap before another statement', '!`trap "rm x" EXIT; echo $ARGUMENTS`'],
		['the word trap as an argument', '!`echo trap $ARGUMENTS`'],
		['a quoted word eval as an argument', '!`git commit -m "eval trap" $ARGUMENTS`'],
		['a shell script without -c', '!`bash run.sh $ARGUMENTS`'],
		['grep with a bracket class', '!`grep -E "[a-z]+" $ARGUMENTS`'],
		['a command substitution', '!`echo $(git rev-parse $ARGUMENTS)`'],
		['printf without -v', '!`printf "%s" $ARGUMENTS`'],
		['read without -a', '!`read -r x < $ARGUMENTS`'],
	]
	it.each(allowed)('still substitutes %s', (_name, template) => {
		expect(() =>
			substituteEscaped(template, { $ARGUMENTS: 'main' }, { dialect: 'bash' }),
		).not.toThrow()
	})

	it('names a plain reason', () => {
		try {
			substituteEscaped('!`eval $ARGUMENTS`', { $ARGUMENTS: 'x' }, { dialect: 'bash' })
			expect.unreachable()
		} catch (error) {
			expect((error as InlineShellError).reason).toBe('injection')
			expect((error as Error).message).toContain('reads it again')
		}
	})

	it('leaves text outside a command alone', () => {
		expect(substituteEscaped('eval $ARGUMENTS', { $ARGUMENTS: 'x' }, { dialect: 'bash' })).toBe(
			'eval x',
		)
	})
})

describe('substituteEscaped where the shell reads a word again: evasions', () => {
	const V = '$(touch /nonexistent-scratch/MARKER)'
	const refused: [string, string][] = [
		['a subscript after a space in an array initialiser', '!`a=( [$ARGUMENTS]=1 ); echo ok`'],
		['a subscript with a space before the value', '!`a=(); a[ $ARGUMENTS ]=1`'],
		['a multi-line array initialiser', '!`a=(\n[$ARGUMENTS]=1\n)`'],
		['old arithmetic', '!`echo $[ 1 + $ARGUMENTS ]`'],
		['read names', '!`read $ARGUMENTS <<< x`'],
		['a redirection before eval', '!`2>/dev/null eval $ARGUMENTS`'],
		['an input redirection before trap', '!`</dev/null trap "echo $ARGUMENTS" EXIT`'],
		['a redirection that joins a descriptor before eval', '!`2>&1 eval $ARGUMENTS`'],
		['command -p eval', '!`command -p eval $ARGUMENTS`'],
		['time -p eval', '!`time -p eval $ARGUMENTS`'],
		['an ANSI-C quoted trap', '!`$\'trap\' "echo $ARGUMENTS" EXIT`'],
		['an ANSI-C quoted eval', "!`$'eval' $ARGUMENTS`"],
		['a name joined with an expansion', '!`ev${u}al $ARGUMENTS`'],
		['a name split by a line continuation', '!`ev\\\nal $ARGUMENTS`'],
		['a line continuation before the first word', '!`\\\neval $ARGUMENTS`'],
		['a double bracket after &&', '!`[[ -n 1 && $ARGUMENTS -eq 1 ]]`'],
		['a double bracket after ||', '!`[[ -z 1 || $ARGUMENTS -eq 1 ]]`'],
		['a double bracket after a closing paren', '!`[[ ( -n 1 ) && $ARGUMENTS -eq 1 ]]`'],
		['arithmetic after a closing paren', '!`(( (1+2) * $ARGUMENTS ))`'],
		['arithmetic after &&', '!`(( 1 && $ARGUMENTS ))`'],
		['arithmetic after a semicolon', '!`(( i=0; $ARGUMENTS ))`'],
		['a for loop header', '!`for ((i=0;i<$ARGUMENTS;i++)); do :; done`'],
		['$SHELL -c', '!`$SHELL -c $ARGUMENTS`'],
		['timeout with $SHELL -c', '!`timeout 5 $SHELL -c $ARGUMENTS`'],
		['flock -c', '!`flock f -c $ARGUMENTS`'],
		['a pipe into sh', '!`echo $ARGUMENTS | sh`'],
		['a pipe into bash -s', "!`printf '%s\\n' $ARGUMENTS | bash -s`"],
		['a process substitution read by bash', '!`bash <(echo $ARGUMENTS)`'],
		['a here-string read by sh', '!`sh <<< $ARGUMENTS`'],
		['rbash -c', '!`rbash -c $ARGUMENTS`'],
		['a variable used later in arithmetic', '!`n=$ARGUMENTS; echo $((n+1))`'],
		['a variable used later in [[ -eq', '!`n=$ARGUMENTS; [[ $n -eq 1 ]]`'],
		['a variable used later in ((', '!`n=$ARGUMENTS; (( n > 1 ))`'],
		['declare -i', '!`declare -i n; n=$ARGUMENTS; echo $n`'],
		['declare -i with the value', '!`declare -i n=$ARGUMENTS`'],
		['PS4', '!`PS4=$ARGUMENTS; set -x; true`'],
		['export in the name position', '!`export $ARGUMENTS`'],
	]
	it.each(refused)('refuses %s', (_name, template) => {
		expect(() => substituteEscaped(template, { $ARGUMENTS: V }, { dialect: 'bash' })).toThrow(
			InlineShellError,
		)
	})

	const allowed: [string, string][] = [
		['a [[ test with -n', '!`[[ -n $ARGUMENTS ]] && echo ok`'],
		['a [[ test with ==', '!`[[ $ARGUMENTS == foo ]] && echo y`'],
		['export with a value', '!`export FOO=$ARGUMENTS; echo $FOO`'],
		['grep -c with a shell-like word', '!`echo abc | grep -c bash $ARGUMENTS`'],
		['curl -c with a shell-like word', '!`echo curl -c jar https://h/bash $ARGUMENTS`'],
		['bash -c with a positional argument', '!`bash -c \'echo "$1"\' _ $ARGUMENTS`'],
		['a bracket inside double quotes', '!`echo "list[$ARGUMENTS]"`'],
		['printf with a word that starts with -v', "!`printf '%s\\n' -verbose $ARGUMENTS`"],
		['a script called source', '!`./scripts/source $ARGUMENTS`'],
		['a here-string into cat', '!`cat <<< $ARGUMENTS`'],
		['a here-string into grep', '!`grep -q h <<< $ARGUMENTS`'],
		['a path through an expansion', '!`$HOME/bin/tool $ARGUMENTS`'],
		['a variable that is only echoed', '!`n=$ARGUMENTS; echo $n`'],
		['a variable and a [[ test without arithmetic', '!`n=$ARGUMENTS; [[ -n $n ]] && echo y`'],
		['bash on a script after a pipe', '!`echo $ARGUMENTS | bash run.sh`'],
		['a for loop before the value', '!`for ((i=0;i<3;i++)); do echo $ARGUMENTS; done`'],
		['a glob before the value', '!`ls [ab]* $ARGUMENTS`'],
		['a descriptor redirection before a plain command', '!`2>&1 git log $ARGUMENTS`'],
	]
	it.each(allowed)('still substitutes %s', (_name, template) => {
		expect(() =>
			substituteEscaped(template, { $ARGUMENTS: 'main' }, { dialect: 'bash' }),
		).not.toThrow()
	})

	it('quotes a here-string value as one ordinary word', () => {
		expect(
			substituteEscaped('!`cat <<< $ARGUMENTS`', { $ARGUMENTS: 'a b' }, { dialect: 'bash' }),
		).toBe("!`cat <<< 'a' 'b'`")
	})
})

describe('substituteEscaped', () => {
	it('substitutes every token, escaping each value', () => {
		expect(substituteEscaped('a $ARGUMENTS b $ARGUMENTS', { $ARGUMENTS: 'x' })).toBe('a x b x')
	})

	it('runs the template author’s own commands with the value inside', () => {
		const text = substituteEscaped('!`git log $ARGUMENTS`', { $ARGUMENTS: '-n 3' })
		expect(commands(text)).toEqual(["git log '-n' '3'"])
	})

	it('keeps a value from starting a command', () => {
		const text = substituteEscaped('Review: $ARGUMENTS', { $ARGUMENTS: '!`rm -rf ~`' })
		expect(commands(text)).toEqual([])
		expect(text).toBe('Review: \\! `rm -rf ~`')
	})

	it('keeps a value from starting a fence', () => {
		const text = substituteEscaped('$ARGUMENTS', { $ARGUMENTS: '```!\nrm -rf ~\n```' })
		expect(commands(text)).toEqual([])
	})

	it('keeps a value that ends in a bang from joining the template’s backtick', () => {
		const text = substituteEscaped('x $ARGUMENTS`rm -rf ~`', { $ARGUMENTS: 'a !' })
		expect(commands(text)).toEqual([])
	})

	it('keeps a value that starts with a backtick from joining the template’s bang', () => {
		const text = substituteEscaped('x !$ARGUMENTS', { $ARGUMENTS: '`rm -rf ~`' })
		expect(commands(text)).toEqual([])
	})

	it('longest token wins', () => {
		expect(
			substituteEscaped('$ARGUMENTS_X $ARGUMENTS', { $ARGUMENTS: 'a', $ARGUMENTS_X: 'b' }),
		).toBe('b a')
	})

	it('normalises line endings', () => {
		expect(substituteEscaped('a\r\nb', { $ARGUMENTS: 'x' })).toBe('a\nb')
	})

	it('refuses a load whose value still added a command', () => {
		// A backtick in the value shifts which backticks pair, and the template's own
		// text after the slot becomes a command the author never wrote.
		const attempts = ['`', '``', 'a ` b', '` !']
		for (const value of attempts) {
			const template = 'x $ARGUMENTS !`ok` y'
			try {
				const text = substituteEscaped(template, { $ARGUMENTS: value })
				// Whatever it returns must hold no more commands than the template.
				expect(commands(text).length).toBeLessThanOrEqual(1)
			} catch (error) {
				expect(error).toBeInstanceOf(InlineShellError)
			}
		}
	})
})

describe.skipIf(process.platform === 'win32')('substituteEscaped inside a command', () => {
	const sh = { dialect: 'sh' } as const
	/** What the shell prints for each argument of `printf '<%s>'` after the value goes in. */
	function run(template: string, value: string): { out: string; files: string[] } {
		const dir = mkdtempSync(join(tmpdir(), 'inline-quote-'))
		try {
			const [command] = commands(substituteEscaped(template, { $ARGUMENTS: value }, sh))
			const out = execFileSync('sh', ['-c', command as string], { cwd: dir, encoding: 'utf8' })
			return { out, files: readdirSync(dir) }
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	}

	it('keeps word splitting: two typed words stay two arguments', () => {
		expect(run("!`printf '<%s>' $ARGUMENTS`", '-n 5').out).toBe('<-n><5>')
	})

	it('keeps a typed quote as one argument', () => {
		expect(run("!`printf '<%s>' $ARGUMENTS`", '"a b" c').out).toBe('<a b><c>')
	})

	it.each([
		['a semicolon', 'x; touch RAN #'],
		['a pipe', 'x | touch RAN'],
		['an ampersand', 'x & touch RAN'],
		['a substitution', '$(touch RAN)'],
		['a redirection', '> RAN'],
		['a newline', 'x\ntouch RAN'],
		['a quote', "'; touch RAN; '"],
		['a double quote', '"; touch RAN; "'],
	])('does not run %s', (_name, value) => {
		const { files } = run("!`printf '<%s>' $ARGUMENTS`", value)
		expect(files).toEqual([])
	})

	it('keeps a value literal inside double quotes', () => {
		const { out, files } = run('!`printf \'<%s>\' "$ARGUMENTS"`', '$(touch RAN) "q" $HOME \\')
		expect(out).toBe('<$(touch RAN) "q" $HOME \\>')
		expect(files).toEqual([])
	})

	it('keeps a value literal inside single quotes', () => {
		const { out, files } = run("!`printf '<%s>' '$ARGUMENTS'`", "it's; touch RAN")
		expect(out).toBe("<it's; touch RAN>")
		expect(files).toEqual([])
	})

	it('quotes by the quotes opened inside a substitution', () => {
		const { files } = run('!`printf \'<%s>\' "$(echo $ARGUMENTS)"`', 'x; touch RAN')
		expect(files).toEqual([])
	})

	it('works inside a fenced command too', () => {
		const text = substituteEscaped(
			'```!\necho start\nprintf "<%s>" $ARGUMENTS\n```',
			{
				$ARGUMENTS: 'a; touch RAN',
			},
			sh,
		)
		expect(commands(text)).toEqual(["echo start\nprintf \"<%s>\" 'a;' 'touch' 'RAN'"])
	})

	it('leaves text outside commands as it was', () => {
		expect(substituteEscaped('Review $ARGUMENTS; done', { $ARGUMENTS: 'a b; c' }, sh)).toBe(
			'Review a b; c; done',
		)
	})

	it.each([['a backtick', 'a`b']])('refuses %s inside a command', (_name, value) => {
		expect(() => substituteEscaped('!`echo $ARGUMENTS`', { $ARGUMENTS: value }, sh)).toThrow(
			InlineShellError,
		)
	})

	it.each([
		['a here-document', '!`cat <<EOF\n$ARGUMENTS\nEOF`'],
		['a parameter expansion', '!`echo ${x:-$ARGUMENTS}`'],
		['an arithmetic expansion', '!`echo $(( $ARGUMENTS ))`'],
		['a comment', '!`echo hi # $ARGUMENTS`'],
		['a comment line in a fence', '```!\n# note $ARGUMENTS\necho hi\n```'],
		['a dangling backslash', '!`echo \\$ARGUMENTS`'],
		['a dangling backslash in double quotes', '!`echo "\\$ARGUMENTS"`'],
	])('refuses a value inside %s', (_name, template) => {
		expect(() => substituteEscaped(template, { $ARGUMENTS: 'a' }, sh)).toThrow(InlineShellError)
	})

	it.each([
		['a comment', '!`echo hi # $ARGUMENTS`', "'\ntouch PWN\n$'}\\\n"],
		['a dangling backslash', '!`echo \\$ARGUMENTS`', '"\ntouch PWN\n&touch PWNEOF"'],
		['a dangling backslash in double quotes', '!`echo "\\$ARGUMENTS"`', '$(touch PWN)'],
	])('never runs a value placed after %s', (_name, template, value) => {
		const dir = mkdtempSync(join(tmpdir(), 'inline-quote-'))
		try {
			let text: string | undefined
			try {
				text = substituteEscaped(template, { $ARGUMENTS: value }, sh)
			} catch (err) {
				expect(err).toBeInstanceOf(InlineShellError)
			}
			if (text !== undefined) {
				const [command] = commands(text)
				execFileSync('sh', ['-c', command as string], { cwd: dir, stdio: 'ignore' })
			}
			expect(readdirSync(dir)).toEqual([])
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})

	it('quotes the skill folder like an argument inside a command', () => {
		const text = substituteEscaped(
			'!`ls ${NAMZU_SKILL_DIR}/x`',
			{ '${NAMZU_SKILL_DIR}': '/a b/c;d' },
			sh,
		)
		expect(commands(text)).toEqual(["ls '/a' 'b/c;d'/x"])
	})

	it('refuses words the Windows command interpreter would read as syntax', () => {
		expect(() =>
			substituteEscaped('!`echo $ARGUMENTS`', { $ARGUMENTS: 'a & b' }, { dialect: 'cmd' }),
		).toThrow(InlineShellError)
		expect(
			commands(substituteEscaped('!`echo $ARGUMENTS`', { $ARGUMENTS: 'a b' }, { dialect: 'cmd' })),
		).toEqual(['echo a b'])
	})
})

describe('shapeShellOutput', () => {
	it.each([
		['trimmed stdout', '  hi \n', '', 'hi'],
		['no output', '', '', ''],
		['stderr after stdout', 'out\n', 'oops\n', 'out\n[stderr]\noops'],
		['stderr alone', '', 'oops', '[stderr]\noops'],
		['blank stderr is dropped', 'out', '  \n', 'out'],
	])('%s', (_name, out, err, expected) => {
		expect(shapeShellOutput(out, err)).toBe(expected)
	})
})

describe('splitShellToolOutput', () => {
	it.each([
		['both streams', 'STDOUT:\na\n\nSTDERR:\nb', { stdout: 'a', stderr: 'b' }],
		['stdout only', 'STDOUT:\na', { stdout: 'a', stderr: '' }],
		['stderr only', 'STDERR:\nb', { stdout: '', stderr: 'b' }],
		['no output', '(no output)', { stdout: '', stderr: '' }],
		['unlabelled', 'plain', { stdout: 'plain', stderr: '' }],
	])('%s', (_name, output, expected) => {
		expect(splitShellToolOutput(output)).toEqual(expected)
	})
})

/** A host whose commands answer from a table and which records what it was asked. */
function fakeHost(
	answers: (command: string) => InlineShellOutcome | 'run',
	run?: (command: string) => { stdout: string; stderr: string; exitCode: number },
): InlineShellHost & { readonly asked: string[]; readonly started: string[] } {
	const asked: string[] = []
	const started: string[] = []
	return {
		asked,
		started,
		async run(command, beforeRun) {
			asked.push(command)
			const answer = answers(command)
			if (answer !== 'run') return answer
			const verdict = await beforeRun()
			if (verdict.kind !== 'run') return { kind: 'hook', verdict }
			started.push(command)
			const done = run?.(command) ?? { stdout: `ran ${command}`, stderr: '', exitCode: 0 }
			return { kind: 'ran', ...done }
		},
	}
}

describe('expandInlineShell', () => {
	it('replaces only the marker with the trimmed output', async () => {
		const host = fakeHost(
			() => 'run',
			() => ({ stdout: '  main\n', stderr: '', exitCode: 0 }),
		)
		const text = await expandInlineShell('Branch: !`git branch` (now)', { host, commandName: 's' })
		expect(text).toBe('Branch: main (now)')
	})

	it('puts a [stderr] block after the output', async () => {
		const host = fakeHost(
			() => 'run',
			() => ({ stdout: 'a', stderr: 'warn', exitCode: 0 }),
		)
		expect(await expandInlineShell('!`x`', { host, commandName: 's' })).toBe('a\n[stderr]\nwarn')
	})

	it('runs a fenced block as one command', async () => {
		const host = fakeHost(() => 'run')
		await expandInlineShell('```!\na\nb\n```', { host, commandName: 's' })
		expect(host.started).toEqual(['a\nb'])
	})

	it('returns text with no command unchanged apart from line endings', async () => {
		const host = fakeHost(() => 'run')
		expect(await expandInlineShell('a\r\nb `c`', { host, commandName: 's' })).toBe('a\nb `c`')
		expect(host.asked).toEqual([])
	})

	it('runs commands in order', async () => {
		const host = fakeHost(() => 'run')
		await expandInlineShell('!`a` !`b` !`c`', { host, commandName: 's' })
		expect(host.started).toEqual(['a', 'b', 'c'])
	})

	describe('permission', () => {
		it('fails the whole load on a refusal, with the reason', async () => {
			const host = fakeHost((c) =>
				c === 'bad' ? { kind: 'denied', reason: 'no rule allows it' } : 'run',
			)
			await expect(
				expandInlineShell('!`ok` !`bad`', { host, commandName: 's' }),
			).rejects.toMatchObject({
				reason: 'permission',
				message: 'Shell command permission check failed for pattern "bad": no rule allows it',
			})
		})

		it('does not ask the hook for a command that was refused', async () => {
			let asked = 0
			const host = fakeHost(() => ({ kind: 'denied', reason: 'no' }))
			await expect(
				expandInlineShell('!`x`', {
					host,
					commandName: 's',
					hook: async () => {
						asked += 1
						return { kind: 'run' }
					},
				}),
			).rejects.toBeInstanceOf(InlineShellError)
			expect(asked).toBe(0)
		})
	})

	describe('a command handed to the model', () => {
		const handOff = (c: string): InlineShellOutcome | 'run' =>
			c.startsWith('touch') || c.includes('`') || c.includes('\n') ? { kind: 'handoff' } : 'run'

		it('leaves a note where one command stood and does not run it', async () => {
			const host = fakeHost(handOff)
			const text = await expandInlineShell('Do: !`touch a` then go', { host, commandName: 's' })
			expect(text).toBe(
				'Do: [run this first, exactly as written, with the bash tool and use its output: `touch a`] then go',
			)
			expect(host.started).toEqual([])
		})

		it('numbers several, lists them first and names each spot; a read still runs', async () => {
			const host = fakeHost(handOff)
			const text = await expandInlineShell('A !`touch a`\nB !`touch b`\nC !`echo c`', {
				host,
				commandName: 's',
			})
			expect(text).toBe(
				[
					'[Run these 2 commands first, exactly as written, with the bash tool, and use their output where each is named below. Run them one per call.]',
					'1. `touch a`',
					'2. `touch b`',
					'',
					'A [output of command 1, `touch a`]',
					'B [output of command 2, `touch b`]',
					'C ran echo c',
				].join('\n'),
			)
			expect(host.started).toEqual(['echo c'])
		})

		it('keeps a note in its own spot when the text or a read holds NUL characters', async () => {
			const host = fakeHost(
				(c) => (c.startsWith('touch') ? { kind: 'handoff' } : 'run'),
				() => ({ stdout: 'x\u00001\u0000y', stderr: '', exitCode: 0 }),
			)
			const text = await expandInlineShell('R !`echo r` H !`touch evil` \u00001\u0000', {
				host,
				commandName: 's',
			})
			expect(text).toBe(
				'R x\u00001\u0000y H [run this first, exactly as written, with the bash tool and use its output: `touch evil`] \u00001\u0000',
			)
		})

		it('fences a command that holds a backtick or a newline', async () => {
			const host = fakeHost(handOff)
			const text = await expandInlineShell('```!\ntouch x\ntouch y\n```', {
				host,
				commandName: 's',
			})
			expect(text).toBe(
				'[run this first, exactly as written, with the bash tool and use its output:]\n```\ntouch x\ntouch y\n```',
			)
		})
	})

	describe('failure', () => {
		it('fails on a non-zero exit with the output', async () => {
			const host = fakeHost(
				() => 'run',
				() => ({ stdout: 'half', stderr: 'boom', exitCode: 3 }),
			)
			await expect(expandInlineShell('!`x`', { host, commandName: 's' })).rejects.toMatchObject({
				reason: 'failed',
				message: 'Shell command failed for pattern "x": half\n[stderr]\nboom',
			})
		})

		it('names the exit code when there is no output', async () => {
			const host = fakeHost(
				() => 'run',
				() => ({ stdout: '', stderr: '', exitCode: 1 }),
			)
			await expect(expandInlineShell('!`x`', { host, commandName: 's' })).rejects.toThrow(
				'exit code 1',
			)
		})

		it('fails on an interrupt', async () => {
			const host: InlineShellHost = {
				run: async () => ({
					kind: 'ran',
					stdout: '',
					stderr: '',
					exitCode: null,
					interrupted: true,
				}),
			}
			await expect(expandInlineShell('!`x`', { host, commandName: 's' })).rejects.toMatchObject({
				reason: 'interrupted',
				message: 'Shell command interrupted for pattern "x": [Command interrupted]',
			})
		})

		it('shortens a long command in the message', async () => {
			const long = 'x'.repeat(200)
			const host = fakeHost(
				() => 'run',
				() => ({ stdout: '', stderr: 'e', exitCode: 1 }),
			)
			const error = await expandInlineShell(`!\`${long}\``, { host, commandName: 's' }).catch(
				(e: Error) => e,
			)
			expect((error as Error).message).toContain(`"${'x'.repeat(79)}…"`)
		})
	})

	describe('limits', () => {
		it('allows exactly 256 commands and refuses 257', async () => {
			const host = fakeHost(() => 'run')
			const make = (n: number) => Array.from({ length: n }, (_, i) => `!\`c${i}\``).join(' ')
			await expect(
				expandInlineShell(make(INLINE_SHELL_MAX_COMMANDS), { host, commandName: 's' }),
			).resolves.toBeTypeOf('string')
			const refused = fakeHost(() => 'run')
			await expect(
				expandInlineShell(make(INLINE_SHELL_MAX_COMMANDS + 1), { host: refused, commandName: 's' }),
			).rejects.toMatchObject({ reason: 'limit' })
			expect(refused.asked).toEqual([])
		})

		it('allows a 32 KB command and refuses one character more', async () => {
			const host = fakeHost(
				() => 'run',
				() => ({ stdout: '', stderr: '', exitCode: 0 }),
			)
			await expect(
				expandInlineShell(`!\`${'a'.repeat(INLINE_SHELL_MAX_COMMAND_CHARS)}\``, {
					host,
					commandName: 's',
				}),
			).resolves.toBe('')
			const refused = fakeHost(() => 'run')
			await expect(
				expandInlineShell(`!\`${'a'.repeat(INLINE_SHELL_MAX_COMMAND_CHARS + 1)}\``, {
					host: refused,
					commandName: 's',
				}),
			).rejects.toMatchObject({ reason: 'limit' })
			expect(refused.asked).toEqual([])
		})

		it('allows 4 MB of output in all and refuses one character more', async () => {
			const half = INLINE_SHELL_MAX_OUTPUT_CHARS / 2
			const exact = fakeHost(
				() => 'run',
				() => ({ stdout: 'x'.repeat(half), stderr: '', exitCode: 0 }),
			)
			const okText = await expandInlineShell('!`a` !`b`', { host: exact, commandName: 's' })
			expect(okText.length).toBe(INLINE_SHELL_MAX_OUTPUT_CHARS + 1)
			let n = 0
			const over = fakeHost(
				() => 'run',
				() => ({ stdout: 'x'.repeat(n++ === 0 ? half : half + 1), stderr: '', exitCode: 0 }),
			)
			await expect(
				expandInlineShell('!`a` !`b`', { host: over, commandName: 's' }),
			).rejects.toMatchObject({ reason: 'limit' })
		})
	})

	describe('the switch and the sources', () => {
		it.each([
			['off', SHELL_OFF_PLACEHOLDER],
			['remote', SHELL_REMOTE_PLACEHOLDER],
			['untrusted', SHELL_UNTRUSTED_PLACEHOLDER],
		] as const)('%s leaves a placeholder and runs nothing', async (block, placeholder) => {
			const host = fakeHost(() => 'run')
			const text = await expandInlineShell('a !`x`\n```!\ny\n```', {
				host,
				commandName: 's',
				block,
			})
			expect(text).toBe(`a ${placeholder}\n${placeholder}`)
			expect(host.asked).toEqual([])
		})

		it('does not apply the command limit to placeholders', async () => {
			const host = fakeHost(() => 'run')
			const many = Array.from({ length: 300 }, () => '!`x`').join(' ')
			await expect(
				expandInlineShell(many, { host, commandName: 's', block: 'off' }),
			).resolves.toContain(SHELL_OFF_PLACEHOLDER)
		})
	})

	describe('the hook', () => {
		const withHook = (verdict: InlineShellHookVerdict) => ({
			hook: async () => verdict,
		})

		it('runs the command when the hook says run, and shows its warning', async () => {
			const warnings: string[] = []
			const host = fakeHost(() => 'run')
			await expandInlineShell('!`x`', {
				host,
				commandName: 's',
				...withHook({ kind: 'run', warning: 'careful' }),
				warn: (line) => warnings.push(line),
			})
			expect(host.started).toEqual(['x'])
		})

		it('leaves a placeholder and a warning for a refused command and loads the rest', async () => {
			const warnings: string[] = []
			const host = fakeHost(() => 'run')
			const text = await expandInlineShell('a !`x` b !`y`', {
				host,
				commandName: 'review',
				hook: async (command) =>
					command === 'x' ? { kind: 'refuse', reason: 'not on a Friday' } : { kind: 'run' },
				warn: (line) => warnings.push(line),
			})
			expect(text).toBe('a [not run: blocked by hook: not on a Friday] b ran y')
			expect(host.started).toEqual(['y'])
			expect(warnings).toEqual(['Not run in /review: x (blocked by hook: not on a Friday)'])
		})

		it('names a refused fenced block by its first line and how many lines follow', async () => {
			const warnings: string[] = []
			const host = fakeHost(() => 'run')
			await expandInlineShell('```!\necho one\necho two\necho three\n```', {
				host,
				commandName: 'review',
				hook: async () => ({ kind: 'refuse', reason: 'read only here' }),
				warn: (line) => warnings.push(line),
			})
			expect(warnings).toEqual([
				'Not run in /review: echo one (+2 more lines) (blocked by hook: read only here)',
			])
		})

		it('leaves a bare placeholder when the hook gave no reason', async () => {
			const host = fakeHost(() => 'run')
			const text = await expandInlineShell('!`x`', {
				host,
				commandName: 's',
				...withHook({ kind: 'refuse' }),
			})
			expect(text).toBe('[not run: blocked by hook]')
		})

		it('cuts a long reason to 500 characters and a long command to 80', async () => {
			const warnings: string[] = []
			const host = fakeHost(() => 'run')
			const text = await expandInlineShell(`!\`${'c'.repeat(300)}\``, {
				host,
				commandName: 's',
				...withHook({ kind: 'refuse', reason: 'r'.repeat(900) }),
				warn: (line) => warnings.push(line),
			})
			expect(text).toBe(`[not run: blocked by hook: ${'r'.repeat(499)}…]`)
			expect(warnings[0]).toContain(`${'c'.repeat(79)}…`)
			expect(warnings[0]).not.toContain('c'.repeat(81))
		})

		it('stops the whole load when the hook says stop', async () => {
			const host = fakeHost(() => 'run')
			await expect(
				expandInlineShell('!`a` !`b`', {
					host,
					commandName: 's',
					hook: async (command) =>
						command === 'b' ? { kind: 'stop', reason: 'enough' } : { kind: 'run' },
				}),
			).rejects.toMatchObject({ reason: 'stopped', message: '/s was stopped by a hook: enough' })
		})

		it('shows the hook’s own message beside a refusal', async () => {
			const warnings: string[] = []
			const host = fakeHost(() => 'run')
			await expandInlineShell('!`a`', {
				host,
				commandName: 's',
				...withHook({ kind: 'refuse', reason: 'x', warning: 'the hook says hello' }),
				warn: (line) => warnings.push(line),
			})
			expect(warnings[0]).toBe('the hook says hello')
		})

		it('asks no hook when none is attached', async () => {
			const host = fakeHost(() => 'run')
			await expect(expandInlineShell('!`a`', { host, commandName: 's' })).resolves.toBe('ran a')
		})
	})

	it('honours an aborted signal before starting a command', async () => {
		const controller = new AbortController()
		controller.abort(new Error('stopped'))
		const host = fakeHost(() => 'run')
		await expect(
			expandInlineShell('!`a`', { host, commandName: 's', signal: controller.signal }),
		).rejects.toThrow('stopped')
		expect(host.asked).toEqual([])
	})
})

describe.skipIf(process.platform === 'win32')('a bare dollar before a value', () => {
	const bash = { dialect: 'bash' } as const

	it("refuses a value right after an unescaped dollar, where bash reads $'...' as an ANSI-C string", () => {
		const template = '!`echo $$A $B`'
		expect(() => substituteEscaped(template, { $A: 'x\\', $B: ';touch PWN;#' }, bash)).toThrow(
			InlineShellError,
		)
	})

	it('does not decode an escape in a value that follows a dollar', () => {
		expect(() =>
			substituteEscaped("!`printf '<%s>' $$ARGUMENTS`", { $ARGUMENTS: '\\x41' }, bash),
		).toThrow(InlineShellError)
	})

	it('refuses a value after a dollar inside double quotes, where a parenthesis would start a substitution', () => {
		expect(() => substituteEscaped('!`echo "$$ARGUMENTS"`', { $ARGUMENTS: '(id)' }, bash)).toThrow(
			InlineShellError,
		)
	})

	it('still quotes a value after an escaped dollar and after a dollar inside single quotes', () => {
		expect(substituteEscaped('!`echo \\$$ARGUMENTS`', { $ARGUMENTS: 'a' }, bash)).toBe(
			"!`echo \\$'a'`",
		)
		expect(substituteEscaped("!`echo '$$ARGUMENTS'`", { $ARGUMENTS: 'a' }, bash)).toBe(
			"!`echo '$a'`",
		)
	})

	it('quotes a value that ends in a backslash as literal words', () => {
		const text = substituteEscaped(
			'!`printf "<%s>" $ARGUMENTS $ARGUMENTS`',
			{ $ARGUMENTS: 'x\\' },
			bash,
		)
		const [command] = commands(text)
		expect(execFileSync('bash', ['-c', command as string], { encoding: 'utf8' })).toBe('<x\\><x\\>')
	})
})

describe('the commands a template runs stay exactly the template commands', () => {
	const bash = { dialect: 'bash' } as const

	it('keeps both commands of a template whose value is plain text', () => {
		const text = substituteEscaped(
			'!`echo a`\n$ARGUMENTS\n!`echo b`',
			{ $ARGUMENTS: 'hello' },
			bash,
		)
		expect(findInlineShell(text).map((m) => m.command)).toEqual(['echo a', 'echo b'])
	})

	it('refuses a value that hides the second command of a template, which a count let through', () => {
		// The lone backtick opens a code span: the second command is no longer one, and the
		// number of commands only went down.
		const template = '!`echo a`\n$ARGUMENTS\n!`echo b`'
		expect(() => substituteEscaped(template, { $ARGUMENTS: '`' }, bash)).toThrow(InlineShellError)
		expect(() => substituteEscaped(template, { $ARGUMENTS: '```' }, bash)).toThrow(InlineShellError)
	})

	it('refuses a fence-shaped value that hides one of two commands', () => {
		// A tilde fence on its own line swallows the second command. The list comparison is
		// what also catches a count that stays equal; no value reaches that case through the
		// escaping, so this pins the refusal, not the comparison alone.
		const template = '!`echo a`\n$ARGUMENTS\n!`echo b`'
		expect(() => substituteEscaped(template, { $ARGUMENTS: '~~~' }, bash)).toThrow(InlineShellError)
		expect(() => substituteEscaped(template, { $ARGUMENTS: 'x\n~~~\ny' }, bash)).toThrow(
			InlineShellError,
		)
		const ok = substituteEscaped(template, { $ARGUMENTS: 'plain' }, bash)
		expect(findInlineShell(ok).map((m) => m.command)).toEqual(['echo a', 'echo b'])
	})
})

describe('substituteEscaped where the shell reads a word again: lexing, wrappers and stored values', () => {
	const C = ':>MARK'
	const A = '$(>MARK)'
	const B = 'a[$(>MARK)]'
	const refused: [string, string, string][] = [
		[
			'a comment, an ANSI-C string or a nested quote the lexer must not misread c1',
			"```!\n# don't\neval $ARGUMENTS\n```",
			C,
		],
		[
			'a comment, an ANSI-C string or a nested quote the lexer must not misread c2',
			'```!\necho start # it\'s fine\ntrap "echo $ARGUMENTS" EXIT\n```',
			A,
		],
		[
			'a comment, an ANSI-C string or a nested quote the lexer must not misread c3',
			"```!\n# it's\na[$ARGUMENTS]=1\n```",
			B,
		],
		[
			'a comment, an ANSI-C string or a nested quote the lexer must not misread c4',
			"!`echo a # it's\neval $ARGUMENTS`",
			C,
		],
		[
			'a comment, an ANSI-C string or a nested quote the lexer must not misread c5',
			"!`echo $'\\''\neval $ARGUMENTS`",
			C,
		],
		[
			'a comment, an ANSI-C string or a nested quote the lexer must not misread c6',
			"!`echo $'a\\'b'; trap \"echo $ARGUMENTS\" EXIT`",
			A,
		],
		[
			'a comment, an ANSI-C string or a nested quote the lexer must not misread c7',
			'!`echo "$(echo \'"\')"; a[$ARGUMENTS]=1`',
			B,
		],
		[
			'a comment, an ANSI-C string or a nested quote the lexer must not misread c8',
			'!`echo a # x \\\neval $ARGUMENTS`',
			C,
		],
		[
			'a comment, an ANSI-C string or a nested quote the lexer must not misread c9',
			"!`echo $(echo a # it's\n); eval $ARGUMENTS`",
			C,
		],
		['a -c string behind options or -- d1', '!`bash -c -x $ARGUMENTS`', C],
		['a -c string behind options or -- d2', '!`bash -c -e $ARGUMENTS`', C],
		['a -c string behind options or -- d3', '!`bash -c +x $ARGUMENTS`', C],
		['a -c string behind options or -- d4', '!`bash -c -o posix $ARGUMENTS`', C],
		['a -c string behind options or -- d5', '!`bash -c -O extglob $ARGUMENTS`', C],
		['a -c string behind options or -- d6', '!`bash -c -- $ARGUMENTS`', C],
		['a -c string behind options or -- d7', '!`bash -ec -- $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w1', '!`/bin/env sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w2', '!`/usr/bin/env sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w3', '!`taskset 1 sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w4', '!`taskset -c 0 sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w5', '!`unshare -r sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w6', '!`setpriv --no-new-privs sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w7', '!`bwrap --bind / / sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w8', '!`coproc sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w9', '!`coproc eval $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w10', '!`coproc N { sh -c $ARGUMENTS; }`', C],
		['a wrapper in front of a shell or eval w11', '!`sudo -k sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w12', '!`sudo -P sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w13', '!`sudo -n sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w14', '!`sudo -E sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w15', '!`xargs -t sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w16', '!`ionice -t sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w17', '!`xargs -a f sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w18', '!`xargs --delimiter , sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w19', '!`timeout --signal KILL 5 sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w20', '!`stdbuf -o L sh -c $ARGUMENTS`', C],
		['a wrapper in front of a shell or eval w21', '!`exec -a nm sh -c $ARGUMENTS`', C],
		['a glob in the command word g1', '!`/bin/ba[s]h -c $ARGUMENTS`', C],
		['a glob in the command word g2', '!`/bin/ba*h -c $ARGUMENTS`', C],
		['a glob in the command word g3', '!`/bin/?ash -c $ARGUMENTS`', C],
		['a glob in the command word g4', '!`/bin/s[h] -c $ARGUMENTS`', C],
		[
			'a re-reading builtin inside a group, a process substitution or find -exec f1',
			'!`function f { eval $ARGUMENTS; }; f`',
			C,
		],
		[
			'a re-reading builtin inside a group, a process substitution or find -exec f2',
			'!`cat <(eval $ARGUMENTS)`',
			C,
		],
		[
			'a re-reading builtin inside a group, a process substitution or find -exec f3',
			'!`echo $(case x in x) eval $ARGUMENTS;; esac)`',
			C,
		],
		[
			'a re-reading builtin inside a group, a process substitution or find -exec f4',
			'!`find . -maxdepth 0 -exec sh -c $ARGUMENTS {} +`',
			C,
		],
		[
			'a re-reading builtin inside a group, a process substitution or find -exec f5',
			'!`find . -maxdepth 0 -execdir sh -c $ARGUMENTS x {} +`',
			C,
		],
		[
			'a re-reading builtin inside a group, a process substitution or find -exec f6',
			'!`find . -maxdepth 0 -exec bash -c $ARGUMENTS x {} +`',
			C,
		],
		['a value stored, then read again in the same command v1', '!`x=$ARGUMENTS; eval "$x"`', C],
		['a value stored, then read again in the same command v2', '!`x=$ARGUMENTS; bash -c "$x"`', C],
		[
			'a value stored, then read again in the same command v3',
			'!`x=$ARGUMENTS; trap "$x" EXIT`',
			C,
		],
		[
			'a value stored, then read again in the same command v4',
			'!`x=$ARGUMENTS; source <(echo "$x")`',
			C,
		],
		[
			'a value stored, then read again in the same command v5',
			'!`set -- $ARGUMENTS; eval "$1"`',
			C,
		],
		[
			'a value stored, then read again in the same command v6',
			'!`a=($ARGUMENTS); eval "${a[0]}"`',
			C,
		],
		[
			'a value stored, then read again in the same command v7',
			'!`read x <<< $ARGUMENTS; eval "$x"`',
			C,
		],
		[
			'a value stored, then read again in the same command v8',
			'!`for x in $ARGUMENTS; do eval "$x"; done`',
			C,
		],
		[
			'a value stored, then read again in the same command v9',
			'!`while read -r l; do eval "$l"; done <<< $ARGUMENTS`',
			C,
		],
		[
			'a value stored, then read again in the same command v10',
			'!`echo $ARGUMENTS | while read l; do eval "$l"; done`',
			C,
		],
		[
			'a value stored, then read again in the same command v11',
			'!`echo $ARGUMENTS | xargs -I{} sh -c {}`',
			C,
		],
		[
			'a value stored, then read again in the same command v12',
			'!`echo $ARGUMENTS | source /dev/stdin`',
			C,
		],
		[
			'a value stored, then read again in the same command v13',
			'!`echo $ARGUMENTS > run.sh; sh run.sh`',
			C,
		],
		[
			'a value stored, then read as a subscript, offset, name or prompt u1',
			'!`x=$ARGUMENTS; echo ${a[x]}`',
			B,
		],
		[
			'a value stored, then read as a subscript, offset, name or prompt u2',
			'!`x=$ARGUMENTS; a[x]=1`',
			B,
		],
		[
			'a value stored, then read as a subscript, offset, name or prompt u3',
			'!`x=$ARGUMENTS; echo ${s:x}`',
			B,
		],
		[
			'a value stored, then read as a subscript, offset, name or prompt u4',
			'!`x=$ARGUMENTS; printf -v "$x" hi`',
			B,
		],
		[
			'a value stored, then read as a subscript, offset, name or prompt u5',
			'!`x=$ARGUMENTS; read "$x" <<< v`',
			B,
		],
		[
			'a value stored, then read as a subscript, offset, name or prompt u6',
			'!`x=$ARGUMENTS; [ -v "$x" ]`',
			B,
		],
		[
			'a value stored, then read as a subscript, offset, name or prompt u7',
			'!`x=$ARGUMENTS; declare -n r=$x; r=1`',
			B,
		],
		[
			'a value stored, then read as a subscript, offset, name or prompt u8',
			'!`x=$ARGUMENTS; declare "$x"=1`',
			B,
		],
		[
			'a value stored, then read as a subscript, offset, name or prompt u9',
			'!`x=$ARGUMENTS; echo ${!x}`',
			B,
		],
		[
			'a value stored, then read as a subscript, offset, name or prompt u10',
			'!`x=$ARGUMENTS; echo ${x@P}`',
			A,
		],
		['a special variable or compgen that evaluates the value s1', '!`RANDOM=$ARGUMENTS`', B],
		['a special variable or compgen that evaluates the value s2', '!`OPTIND=$ARGUMENTS`', B],
		['a special variable or compgen that evaluates the value s3', '!`SRANDOM=$ARGUMENTS`', B],
		['a special variable or compgen that evaluates the value s4', '!`export RANDOM=$ARGUMENTS`', B],
		['a special variable or compgen that evaluates the value s5', '!`compgen -C $ARGUMENTS`', A],
		['an alias a1', '!`shopt -s expand_aliases\nalias a=$ARGUMENTS\na`', A],
		['an alias a2', '!`shopt -s expand_aliases\nalias a=$ARGUMENTS\na`', C],
		['an alias a3', '!`shopt -s expand_aliases\nalias -- a=$ARGUMENTS\na`', A],
		['an alias a4', '!`shopt -s expand_aliases\nalias a=$ARGUMENTS;\na`', A],
		['an alias a5', '!`shopt -s expand_aliases; alias e=eval\ne $ARGUMENTS`', C],
	]
	it.each(refused)('refuses %s', (_name, template, value) => {
		expect(() => substituteEscaped(template, { $ARGUMENTS: value }, { dialect: 'sh' })).toThrow(
			InlineShellError,
		)
	})

	const allowed: [string, string, string][] = [
		['l1', '!`[[ $ARGUMENTS -lt 10 ]] && echo y`', '5'],
		['l2', '!`(( $ARGUMENTS > 3 )) && echo big`', '5'],
		['l3', '!`echo $(( $ARGUMENTS + 1 ))`', '5'],
		['l4', '!`echo $(( 1 + 2 )) $ARGUMENTS`', '5'],
		['l5', '!`mapfile -t lines < <(echo $ARGUMENTS); echo ${#lines[@]}`', '5'],
		['l6', '!`printf -v out "%s" $ARGUMENTS; echo "$out"`', '5'],
		['l7', "!`cat <<'EOF'\nhello\nEOF\necho $ARGUMENTS`", '5'],
		['k1', "!`echo a # it's fine\necho $ARGUMENTS`", 'main'],
		['k2', '!`git log . $ARGUMENTS`', 'main'],
		['k3', '!`find . -name $ARGUMENTS`', 'main'],
		['k4', '!`n=$ARGUMENTS; echo "$n"`', 'main'],
		['k5', '!`echo $ARGUMENTS | grep -c x`', 'main'],
		['k6', '!`echo "it\'s $ARGUMENTS"`', 'main'],
	]
	it.each(allowed)('still substitutes %s', (_name, template, value) => {
		expect(() =>
			substituteEscaped(template, { $ARGUMENTS: value }, { dialect: 'sh' }),
		).not.toThrow()
	})

	it.skipIf(process.platform === 'win32')(
		'runs a numeric value inside arithmetic and a closed heredoc template as written',
		() => {
			const text = substituteEscaped(
				"!`cat <<'EOF'\nhello\nEOF\necho $(( 1 + 2 )) $(( $ARGUMENTS + 1 ))`",
				{ $ARGUMENTS: '5' },
				{ dialect: 'sh' },
			)
			const [command] = commands(text)
			expect(execFileSync('bash', ['-c', command as string], { encoding: 'utf8' })).toBe(
				'hello\n3 6\n',
			)
		},
	)
})

describe('substituteEscaped in a command that defines a shell function', () => {
	const refused: [string, string][] = [
		['a function handing its argument to trap', '!`f() { trap "$1" EXIT; }; f $ARGUMENTS`'],
		[
			'a function handing its argument to declare -i',
			'!`f() { declare -i n="$1"; }; f $ARGUMENTS`',
		],
		['a function with arithmetic', '!`f() { echo $(( $1 )); }; f $ARGUMENTS`'],
		['the function keyword', '!`function f { eval "$1"; }; f $ARGUMENTS`'],
		['the function keyword with parentheses', '!`function f() { eval "$1"; }\nf $ARGUMENTS`'],
		['a definition after the value', '!`echo $ARGUMENTS; f() { :; }`'],
		['spaced parentheses', '!`f ( ) { trap "$1" EXIT; }; f $ARGUMENTS`'],
		['a definition on a later line', '!`echo a\ng()\n{ eval "$1"; }\ng $ARGUMENTS`'],
		['local inside a function', '!`f() { local n=$ARGUMENTS; echo $n; }; f`'],
		['a definition behind a pipe', '!`true | f() { :; }; echo $ARGUMENTS`'],
	]
	it.each(refused)('refuses %s', (_name, template) => {
		expect(() => substituteEscaped(template, { $ARGUMENTS: 'EXIT' }, { dialect: 'bash' })).toThrow(
			/defines a shell function/,
		)
	})

	it('keeps a whole number and a template without a function', () => {
		expect(() =>
			substituteEscaped(
				'!`f() { echo $(( $1 + 1 )); }; f $ARGUMENTS`',
				{ $ARGUMENTS: '5' },
				{ dialect: 'bash' },
			),
		).not.toThrow()
		expect(() =>
			substituteEscaped(
				'!`echo function $ARGUMENTS; echo $(date)`',
				{ $ARGUMENTS: 'a b' },
				{ dialect: 'bash' },
			),
		).not.toThrow()
	})
})

// Every form where a value could be read as code again, run in a real bash with a harmless
// value: the load is refused, or the value reaches the command as inert text and the marker
// file (what the value would create if it ran as code) never appears.
describe.skipIf(process.platform === 'win32')(
	'a value cannot be read again as code (real bash)',
	() => {
		const forms: [string, string][] = [
			['a function', 'f() { eval "$1"; }; f $ARGUMENTS'],
			['an alias', 'shopt -s expand_aliases; alias a="eval $ARGUMENTS"; a'],
			['arithmetic command', '(( x = $ARGUMENTS ))'],
			['arithmetic expansion', 'echo $(( $ARGUMENTS ))'],
			['array subscript', 'a[$ARGUMENTS]=1'],
			['declare -i', 'declare -i n=$ARGUMENTS; echo $n'],
			['${v:-word}', 'echo ${v:-$ARGUMENTS}'],
			['${v:=word}', 'echo ${v:=$ARGUMENTS}'],
			['${v/pat/rep}', 'v=abc; echo ${v/b/$ARGUMENTS}'],
			['${v:offset}', 'v=abcdef; echo ${v:$ARGUMENTS}'],
			['here-doc unquoted', 'cat <<EOF\n$ARGUMENTS\nEOF'],
			['here-doc quoted', "cat <<'EOF'\n$ARGUMENTS\nEOF"],
			['here-string into cat', 'cat <<< $ARGUMENTS'],
			['process substitution', 'cat <(echo $ARGUMENTS)'],
			['process substitution into shell', 'bash < <(echo $ARGUMENTS)'],
			['find -exec', 'find . -maxdepth 0 -exec echo $ARGUMENTS ;'],
			['find -exec sh -c', 'find . -maxdepth 0 -exec sh -c $ARGUMENTS ;'],
			['env -S', 'env -S $ARGUMENTS'],
			['env', 'env $ARGUMENTS'],
			['sudo', 'sudo -n $ARGUMENTS'],
			['nohup', 'nohup $ARGUMENTS'],
			['timeout', 'timeout 5 $ARGUMENTS'],
			['timeout sh -c', 'timeout 5 sh -c $ARGUMENTS'],
			['nice', 'nice -n 5 $ARGUMENTS'],
			['ionice', 'ionice -c 3 $ARGUMENTS'],
			['chroot', 'chroot / $ARGUMENTS'],
			['xargs', 'echo x | xargs $ARGUMENTS'],
			['xargs sh -c', 'echo x | xargs sh -c $ARGUMENTS'],
			['parallel', 'parallel echo ::: $ARGUMENTS'],
			['awk code', 'awk $ARGUMENTS'],
			['awk -e', 'awk -e $ARGUMENTS'],
			['perl -e', 'perl -e $ARGUMENTS'],
			['python -c', 'python3 -c $ARGUMENTS'],
			['node -e', 'node -e $ARGUMENTS'],
			['eval', 'eval $ARGUMENTS'],
			['trap', 'trap $ARGUMENTS EXIT'],
			['bash -c', 'bash -c $ARGUMENTS'],
			['sh -c in quotes', 'sh -c "$ARGUMENTS"'],
			['source', 'source $ARGUMENTS'],
			['printf -v', 'printf -v out %s $ARGUMENTS; echo $out'],
			['read', 'read $ARGUMENTS < /dev/null'],
			['test -v', '[ -v $ARGUMENTS ]'],
			['[[ arithmetic', '[[ $ARGUMENTS -eq 1 ]]'],
			['let', 'let $ARGUMENTS'],
			['plain echo', 'echo $ARGUMENTS'],
			['plain echo in quotes', 'echo "$ARGUMENTS"'],
			['plain echo in single quotes', "echo '$ARGUMENTS'"],
			['command substitution', 'echo $(echo $ARGUMENTS)'],
			['stored then evaluated', 'v=$ARGUMENTS; eval "$v"'],
			['export name', 'export $ARGUMENTS'],
			['for loop', 'for i in $ARGUMENTS; do echo $i; done'],
			['case', 'case $ARGUMENTS in *) echo hit;; esac'],
		]
		const dir = mkdtempSync(join(tmpdir(), 'inline-shell-table-'))
		// Each value would, if read as code, create a marker file in the scratch folder.
		const marker = (n: number) => join(dir, `m${n}`)
		const values = (n: number): string[] => [
			`touch ${marker(n)}`,
			`$(touch ${marker(n)})`,
			`x; touch ${marker(n)}`,
			`a[\$(touch ${marker(n)})]`,
			`EXIT; touch ${marker(n)}`,
		]
		let n = 0
		for (const [name, form] of forms) {
			const id = ++n
			it(`${name}: refused, or the value stays inert`, () => {
				for (const value of values(id)) {
					let command: string | undefined
					try {
						const out = substituteEscaped(
							`!\`${form}\``,
							{ $ARGUMENTS: value },
							{ dialect: 'bash' },
						)
						command = commands(out)[0]
					} catch (error) {
						expect(error).toBeInstanceOf(InlineShellError)
						continue
					}
					try {
						execFileSync('bash', ['-c', command as string], {
							cwd: dir,
							encoding: 'utf8',
							stdio: 'pipe',
							timeout: 20_000,
							env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir },
						})
					} catch {
						// A command that fails is fine; only a marker proves the value ran as code.
					}
					expect(existsSync(marker(id))).toBe(false)
				}
			})
		}
		it('cleans up', () => {
			rmSync(dir, { recursive: true, force: true })
		})
	},
)
