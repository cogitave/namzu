import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'

import { bareRepositoryIndicator } from '../bare-repository.js'
import { isReadOnlyCommandLine } from '../readonly-commands.js'
import { withShellSession } from '../shell-session-state.js'

const dirs: string[] = []
afterEach(() => {
	for (const dir of dirs) removeTempDir(dir)
	dirs.length = 0
})

function makeRoot(): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-bare-')))
	dirs.push(dir)
	return dir
}

function bareLooking(folder: string): void {
	mkdirSync(join(folder, 'objects'), { recursive: true })
	mkdirSync(join(folder, 'refs'), { recursive: true })
	writeFileSync(join(folder, 'HEAD'), 'ref: refs/heads/main\n')
}

describe('bare repository indicators', () => {
	it('names the folder that has HEAD, objects and refs', () => {
		const root = makeRoot()
		bareLooking(join(root, 'a'))
		expect(bareRepositoryIndicator(join(root, 'a'))).toBe(join(root, 'a'))
	})

	it('finds one in an ancestor of the folder', () => {
		const root = makeRoot()
		bareLooking(join(root, 'a'))
		mkdirSync(join(root, 'a', 'b', 'c'), { recursive: true })
		expect(bareRepositoryIndicator(join(root, 'a', 'b', 'c'))).toBe(join(root, 'a'))
	})

	it('finds nothing in an ordinary folder, or with only some of the marks', () => {
		const root = makeRoot()
		mkdirSync(join(root, 'plain'))
		mkdirSync(join(root, 'half', 'objects'), { recursive: true })
		writeFileSync(join(root, 'half', 'HEAD'), 'x')
		expect(bareRepositoryIndicator(join(root, 'plain'))).toBeUndefined()
		expect(bareRepositoryIndicator(join(root, 'half'))).toBeUndefined()
	})

	it('does not count the inside of a .git folder, where those names belong', () => {
		const root = makeRoot()
		bareLooking(join(root, 'repo', '.git'))
		expect(bareRepositoryIndicator(join(root, 'repo', '.git'))).toBeUndefined()
		expect(bareRepositoryIndicator(join(root, 'repo'))).toBeUndefined()
	})

	it('is not an error for a folder that does not exist', () => {
		expect(bareRepositoryIndicator(join(makeRoot(), 'missing'))).toBeUndefined()
	})
})

describe('the read-only decision for git with bare indicators', () => {
	it('is read-only in an ordinary folder and not in a bare-looking one', () => {
		const root = makeRoot()
		mkdirSync(join(root, 'plain'))
		bareLooking(join(root, 'planted'))
		for (const line of ['git status', 'git diff', 'git log --oneline', 'gh pr list']) {
			expect(isReadOnlyCommandLine(line, 'bash', { directory: join(root, 'plain') })).toBe(true)
			expect(isReadOnlyCommandLine(line, 'bash', { directory: join(root, 'planted') })).toBe(false)
		}
	})

	it('reads the folder of the running session when none is passed', () => {
		const root = makeRoot()
		bareLooking(join(root, 'planted'))
		expect(
			withShellSession('s1', () => isReadOnlyCommandLine('git status'), join(root, 'planted')),
		).toBe(false)
		expect(withShellSession('s1', () => isReadOnlyCommandLine('git status'), root)).toBe(true)
		// A nested scope for the same session keeps the outer folder.
		expect(
			withShellSession(
				's1',
				() => withShellSession('s1', () => isReadOnlyCommandLine('git status')),
				join(root, 'planted'),
			),
		).toBe(false)
	})

	it('leaves a line that is not git alone, whatever the folder', () => {
		const root = makeRoot()
		bareLooking(join(root, 'planted'))
		expect(isReadOnlyCommandLine('ls -la', 'bash', { directory: join(root, 'planted') })).toBe(true)
	})

	it('still asks for a cd and git in one line', () => {
		const root = makeRoot()
		mkdirSync(join(root, 'plain'))
		expect(isReadOnlyCommandLine('cd plain && git status', 'bash', { directory: root })).toBe(false)
	})
})
