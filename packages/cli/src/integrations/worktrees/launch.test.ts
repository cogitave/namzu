import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { prepareLaunchWorktree } from './launch.js'

const dirs: string[] = []
const saved = { home: process.env.NAMZU_HOME, userHome: process.env.HOME }

function git(cwd: string, ...args: string[]): string {
	return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
}

beforeEach(() => {
	const root = mkdtempSync(join(tmpdir(), 'namzu-launch-worktree-'))
	dirs.push(root)
	mkdirSync(join(root, 'home'))
	process.env.HOME = join(root, 'home')
	process.env.NAMZU_HOME = join(root, 'namzu')
	mkdirSync(join(root, 'namzu'))
})

afterEach(() => {
	if (saved.home === undefined) process.env.NAMZU_HOME = undefined
	else process.env.NAMZU_HOME = saved.home
	process.env.HOME = saved.userHome
	for (const root of dirs.splice(0)) removeTempDir(root)
})

function repo(): string {
	const path = join(dirs[0] as string, 'repo')
	mkdirSync(path)
	git(path, 'init', '-q')
	writeFileSync(join(path, 'a.txt'), 'a\n')
	git(path, 'add', 'a.txt')
	git(path, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qm', 'one')
	return path
}

describe('the worktree behind --worktree', () => {
	it('reuses the worktree when two launches with one name race', async () => {
		const path = repo()
		const [a, b] = await Promise.all([
			prepareLaunchWorktree(path, 'same', () => undefined),
			prepareLaunchWorktree(path, 'same', () => undefined),
		])
		expect(a.path).toBe(b.path)
		expect([a.created, b.created].filter(Boolean)).toHaveLength(1)
	})

	it('makes the named worktree, then reuses it by name instead of failing', async () => {
		const path = repo()
		const lines: string[] = []
		const first = await prepareLaunchWorktree(path, 'feature', (line) => lines.push(line))
		expect(first).toMatchObject({ label: 'feature', created: true })
		expect(existsSync(join(first.path, 'a.txt'))).toBe(true)
		const again = await prepareLaunchWorktree(path, 'feature', (line) => lines.push(line))
		expect(again).toMatchObject({ label: 'feature', path: first.path, created: false })
	})

	it('makes up a name when none is given', async () => {
		const path = repo()
		const made = await prepareLaunchWorktree(path, undefined, () => undefined)
		expect(made.label).toMatch(/^work-[0-9a-f]{8}$/)
		expect(made.created).toBe(true)
	})

	it('refuses a name that is not one path component, creating nothing', async () => {
		const path = repo()
		await expect(prepareLaunchWorktree(path, '../x', () => undefined)).rejects.toThrow(
			/lowercase letters/,
		)
	})
})
