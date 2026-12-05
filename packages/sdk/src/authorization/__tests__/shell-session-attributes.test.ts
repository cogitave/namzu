import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { decomposeCommandLine } from '../command-line.js'
import { lexShellCommandLine } from '../shell-lexer.js'
import {
	forgetAllShellSessions,
	forgetShellSession,
	withShellSession,
} from '../shell-session-state.js'
import { recordShellCommand } from '../shell-session.js'

/**
 * A name given the integer attribute by one line evaluates every value stored
 * into it by a later line as arithmetic. The lexer reads one line, so the
 * session keeps the names between lines (and between tool calls).
 */

afterEach(() => forgetAllShellSessions())

/** What a later line reads as, in a session that already ran `earlier`. */
function opaqueAfter(earlier: readonly string[], later: string, session = 's1'): boolean {
	for (const line of earlier) recordShellCommand(session, line)
	return withShellSession(session, () => lexShellCommandLine(later).opaque)
}

const SUBSCRIPT = "'a[$(:>M)]'"

// The shell oracle includes namerefs, which Bash added in 4.3.
const hasShellOracle =
	spawnSync('bash', ['-c', 'declare -n ref=target'], {
		stdio: 'ignore',
	}).status === 0

/**
 * Cases where bash itself runs the command in the second line. Each is run in
 * one real shell (the two lines in a row, as a long-lived session would) and
 * must create the marker; the lexer must read the second line as opaque once
 * the first was recorded.
 */
const RUNS: ReadonlyArray<readonly [earlier: string, later: string]> = [
	['declare -i x', `x=${SUBSCRIPT}`],
	['declare -i x', `x+=${SUBSCRIPT}`],
	['declare -i x', `x[3]=${SUBSCRIPT}`],
	['declare -ia x', `x[3]=${SUBSCRIPT}`],
	['declare -ai x', `x[3]=${SUBSCRIPT}`],
	['declare -gi x', `x=${SUBSCRIPT}`],
	['typeset -i x', `x=${SUBSCRIPT}`],
	['declare -i x=1 y', `y=${SUBSCRIPT}`],
	['declare -i x', `declare x=${SUBSCRIPT}`],
	['declare -i x', `export x=${SUBSCRIPT}`],
	['declare -i x', `read x <<< ${SUBSCRIPT}`],
	['declare -i x', `read -r x <<< ${SUBSCRIPT}`],
	['declare -i x', `printf -v x %s ${SUBSCRIPT}`],
	['declare -i x', `printf -vx %s ${SUBSCRIPT}`],
	['declare -ia x', `mapfile x <<< ${SUBSCRIPT}`],
	['declare -ia x', `read -a x <<< ${SUBSCRIPT}`],
	['declare -i x', `for x in ${SUBSCRIPT}; do :; done`],
	['declare -i x', `: \${x:=${SUBSCRIPT}}`],
	['declare -i x', `v=${SUBSCRIPT}; x=$v`],
	['declare -i x y', `y=${SUBSCRIPT}`],
	// A plain name stored into an integer is read as a variable and evaluated.
	[`declare -i x; y=${SUBSCRIPT}`, 'x=y'],
	[`declare -i x; y=${SUBSCRIPT}`, 'x+=y'],
	[`declare -i x; y=${SUBSCRIPT}`, 'x=y+1'],
	[`declare -i x; y=${SUBSCRIPT}`, 'declare x=y'],
	[`declare -i x; read y <<< ${SUBSCRIPT}`, 'x=y'],
	['declare -i x; y=$(:>M)', 'x=y'],
	[`declare -i x; y=${SUBSCRIPT}`, 'for x in y; do :; done'],
	['declare -n r=x; declare -i x', `r=${SUBSCRIPT}`],
	// The set of names cannot be known.
	['v=y; declare -i "$v"', `y=${SUBSCRIPT}`],
	['v=y; declare -i $v', `y=${SUBSCRIPT}`],
	['declare -i $(echo y)', `y=${SUBSCRIPT}`],
	['v=y; eval "declare -i $v"', `y=${SUBSCRIPT}`],
	['eval "declare -i y"', `y=${SUBSCRIPT}`],
	['echo "declare -i y" > f.sh; source ./f.sh', `y=${SUBSCRIPT}`],
	['echo "declare -i y" > f.sh; . ./f.sh', `y=${SUBSCRIPT}`],
	// The command name is held in a variable.
	['c=declare; "$c" -i x', `x=${SUBSCRIPT}`],
	['DECL=declare; $DECL -i x', `x=${SUBSCRIPT}`],
	['cmd=declare; ${cmd} -i x', `x=${SUBSCRIPT}`],
	['c=declare; "$c" -ia x', `x[1]=${SUBSCRIPT}`],
]

describe('the integer attribute is kept for the session', () => {
	it.each(RUNS)('reads %j then %j as opaque', (earlier, later) => {
		expect(opaqueAfter([earlier], later)).toBe(true)
	})

	it.skipIf(!hasShellOracle).each(RUNS)('bash runs the command in %j then %j', (earlier, later) => {
		const dir = mkdtempSync(join(tmpdir(), 'namzu-int-attr-'))
		try {
			const ran = spawnSync('bash', ['-c', `${earlier}\n${later}`], { cwd: dir, stdio: 'ignore' })
			expect(ran.error).toBeUndefined()
			expect(existsSync(join(dir, 'M'))).toBe(true)
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})

	it('reads a variable-held declare and the assignment in one line as opaque', () => {
		const line = `c=declare; "$c" -i x; x=${SUBSCRIPT}`
		const dir = mkdtempSync(join(tmpdir(), 'namzu-int-attr-'))
		try {
			spawnSync('bash', ['-c', line], { cwd: dir, stdio: 'ignore' })
			expect(existsSync(join(dir, 'M'))).toBe(true)
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
		expect(lexShellCommandLine(line).opaque).toBe(true)
	})

	it('does not see the second line as opaque without the first', () => {
		for (const [, later] of RUNS) expect(opaqueAfter([], later)).toBe(false)
	})

	it('reads the same text as plain in a session that never declared the name', () => {
		recordShellCommand('other', 'declare -i x')
		expect(opaqueAfter([], `x=${SUBSCRIPT}`, 'unrelated')).toBe(false)
	})

	it.each([
		['declare -i x', 'x=5'],
		['declare -i x', 'x+=1'],
		['declare -i x', 'x=-3'],
		['declare -i x', 'x[1]=2'],
		['declare -i x', 'read -r line < /dev/null'],
		['declare -i x', 'printf -v out %s hi'],
		['declare -i x', 'for i in a b; do echo $i; done'],
		['declare -i x', `y=${SUBSCRIPT}`],
		['declare -i x', 'y=$(date)'],
		['declare -i x', 'z=y'],
		['declare -i x', 'x=12'],
		['declare -ia x', 'mapfile arr < /dev/null'],
		['echo hi', `x=${SUBSCRIPT}`],
		['declare -a x', `x=${SUBSCRIPT}`],
		['declare -i x', 'echo hi'],
	])('keeps %j then %j plain', (earlier, later) => {
		expect(opaqueAfter([earlier], later)).toBe(false)
	})

	it('treats a later plain value as plain even when the names are unknown', () => {
		expect(opaqueAfter(['declare -i "$v"'], 'x=5')).toBe(false)
		expect(opaqueAfter(['declare -i "$v"'], 'x=007')).toBe(false)
		expect(opaqueAfter(['declare -i "$v"'], 'echo hi')).toBe(false)
	})

	it('reads a later stored name as opaque when the names are unknown', () => {
		expect(opaqueAfter(['declare -i "$v"'], 'x=hello')).toBe(true)
	})

	it('makes a later stored expansion opaque when the names are unknown', () => {
		expect(opaqueAfter(['declare -i "$v"'], 'x=$(date)')).toBe(true)
		expect(opaqueAfter(['declare -i "$v"'], 'x=$y')).toBe(true)
	})

	it('does not carry the attribute to another session', () => {
		recordShellCommand('one', 'declare -i x')
		expect(withShellSession('two', () => lexShellCommandLine(`x=${SUBSCRIPT}`).opaque)).toBe(false)
		expect(withShellSession('one', () => lexShellCommandLine(`x=${SUBSCRIPT}`).opaque)).toBe(true)
	})

	it('forgets the attributes when the shell session restarts', () => {
		recordShellCommand('one', 'declare -i x')
		recordShellCommand('one', 'declare -i "$v"')
		forgetShellSession('one')
		expect(withShellSession('one', () => lexShellCommandLine(`x=${SUBSCRIPT}`).opaque)).toBe(false)
		expect(withShellSession('one', () => lexShellCommandLine('y=$(date)').opaque)).toBe(false)
	})

	it('reaches the permission reading, which caches a line per session state', () => {
		const line = `x=${SUBSCRIPT}`
		expect(withShellSession('one', () => decomposeCommandLine(line).opaque)).toBe(false)
		recordShellCommand('one', 'declare -i x')
		expect(withShellSession('one', () => decomposeCommandLine(line).opaque)).toBe(true)
		// Another session reads the same text with the cache of the first around it.
		expect(withShellSession('two', () => decomposeCommandLine(line).opaque)).toBe(false)
	})

	it('reads a line that cannot be parsed as one that may declare anything', () => {
		recordShellCommand('one', 'declare -i x; if')
		expect(withShellSession('one', () => lexShellCommandLine('y=$(date)').opaque)).toBe(true)
	})

	it('reports the names a line declares', () => {
		const result = lexShellCommandLine('declare -i a b=2; typeset -gi c; local -n d; declare e')
		expect([...result.integerNames].sort()).toEqual(['a', 'b', 'c', 'd'])
		expect(result.integerNamesUnknown).toBe(false)
		expect(lexShellCommandLine('declare -i "$v"').integerNamesUnknown).toBe(true)
	})
})
