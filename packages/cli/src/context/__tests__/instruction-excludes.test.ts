/**
 * `instructionExcludes`: project instruction files left out by path or glob, and what it never reaches.
 */

import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { git } from '../../__fixtures__/git-repo.js'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { compileInstructionExcludes } from '../instruction-excludes.js'
import { loadProjectInstructions } from '../instruction-scope.js'
import { ProjectInstructionTracker } from '../project-tracker.js'

let root: string
let project: string
let home: string

function write(path: string, text: string): void {
	mkdirSync(join(path, '..'), { recursive: true })
	writeFileSync(path, text)
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'namzu-excludes-'))
	project = join(root, 'project')
	home = join(root, 'home')
	mkdirSync(project, { recursive: true })
	git(project, 'init', '-q')
	mkdirSync(home, { recursive: true })
	write(join(project, 'AGENTS.md'), 'root rules\n@notes/extra.md\n')
	write(join(project, 'notes', 'extra.md'), 'imported notes')
	write(join(project, 'legacy', 'AGENTS.md'), 'legacy rules')
	write(join(project, '.namzu', 'rules', 'style.md'), 'style rule')
	write(join(project, 'AGENTS.local.md'), 'my private notes')
	write(join(home, 'AGENTS.md'), 'my own rules')
})

afterEach(() => removeTempDir(root))

const names = (cwd: string, excludes?: readonly string[]): string[] =>
	loadProjectInstructions(cwd, { userHome: home, ...(excludes ? { excludes } : {}) }).files.map(
		(file) => file.path.slice(root.length + 1),
	)

describe('the pattern', () => {
	it('matches an absolute path, a glob over absolute paths, and a path relative to the project', () => {
		const test = compileInstructionExcludes(
			[
				join(project, 'a', 'AGENTS.md'),
				'**/legacy/*.md',
				'docs/AGENTS.md',
				'{x,y}/AGENTS.local.md',
			],
			project,
		)
		expect(test?.(join(project, 'a', 'AGENTS.md'))).toBe(true)
		expect(test?.(join(project, 'deep', 'legacy', 'AGENTS.md'))).toBe(true)
		expect(test?.(join(project, 'docs', 'AGENTS.md'))).toBe(true)
		expect(test?.(join(project, 'other', 'docs', 'AGENTS.md'))).toBe(false)
		expect(test?.(join(project, 'a', 'AGENTS.local.md'))).toBe(false)
		expect(test?.(join(project, 'x', 'AGENTS.local.md'))).toBe(true)
	})

	it('excludes nothing for an empty or absent list', () => {
		expect(compileInstructionExcludes(undefined, project)).toBeUndefined()
		expect(compileInstructionExcludes([], project)).toBeUndefined()
		expect(compileInstructionExcludes(['  '], project)).toBeUndefined()
	})

	it('also excludes a file reached through a link to an excluded one', () => {
		const target = join(project, 'legacy', 'AGENTS.md')
		const link = join(project, 'link.md')
		symlinkSync(target, link)
		expect(compileInstructionExcludes([target], project)?.(link)).toBe(true)
	})
})

describe('what is loaded', () => {
	it('loads everything when nothing is excluded', () => {
		expect(names(project)).toEqual([
			'home/AGENTS.md',
			'project/AGENTS.md',
			'project/notes/extra.md',
			'project/.namzu/rules/style.md',
			'project/AGENTS.local.md',
		])
	})

	it('leaves out a project file, a rule and the private file by path', () => {
		const loaded = names(project, [join(project, 'AGENTS.local.md'), '**/.namzu/rules/*.md'])
		expect(loaded).toEqual(['home/AGENTS.md', 'project/AGENTS.md', 'project/notes/extra.md'])
	})

	it('leaves out a file that another file includes, and the includes below it', () => {
		const loaded = names(project, ['**/notes/*.md'])
		expect(loaded).not.toContain('project/notes/extra.md')
		expect(loaded).toContain('project/AGENTS.md')
	})

	it('leaves out a nested folder’s file the walk would otherwise reach', () => {
		const nested = join(project, 'legacy')
		expect(names(nested)).toContain('project/legacy/AGENTS.md')
		expect(names(nested, ['**/legacy/AGENTS.md'])).not.toContain('project/legacy/AGENTS.md')
	})

	it('never leaves out the file in the Namzu home, whatever a pattern says', () => {
		const loaded = names(project, ['**/AGENTS.md', '**/*.md', join(home, 'AGENTS.md')])
		expect(loaded).toContain('home/AGENTS.md')
		expect(loaded).not.toContain('project/AGENTS.md')
	})

	it('reaches the live tracker a session holds', () => {
		const tracker = new ProjectInstructionTracker(project, {
			userHome: home,
			excludes: ['**/AGENTS.local.md', '**/notes/*.md'],
		})
		const snapshot = tracker.prepareSnapshot([])
		const text = JSON.stringify(snapshot)
		expect(text).toContain('root rules')
		expect(text).toContain('my own rules')
		expect(text).not.toContain('my private notes')
		expect(text).not.toContain('imported notes')
	})

	it('still excludes when the project folder name holds glob characters', () => {
		for (const name of ['p{a,b}', 'p*q', 'p?q', 'p,q']) {
			const dir = join(root, name)
			mkdirSync(dir, { recursive: true })
			git(dir, 'init', '-q')
			write(join(dir, 'AGENTS.md'), 'rules')
			const loaded = loadProjectInstructions(dir, { userHome: home, excludes: ['AGENTS.md'] })
			expect(loaded.files.map((f) => f.path)).not.toContain(join(dir, 'AGENTS.md'))
			expect(
				compileInstructionExcludes([join(dir, 'AGENTS.md')], dir)?.(join(dir, 'AGENTS.md')),
			).toBe(true)
			expect(compileInstructionExcludes(['**/AGENTS.md'], dir)?.(join(dir, 'AGENTS.md'))).toBe(true)
		}
	})
})
