import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it, vi } from 'vitest'

import { PROTECTED_DIRECTORIES, PROTECTED_FILE_NAMES, isProtectedPath } from '../index.js'
import { declaredWriteEscalation } from '../runtime/query/path-escalation.js'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-protected-agree-')))
const root = join(base, 'work')
mkdirSync(root, { recursive: true })
vi.stubEnv('HOME', base)
vi.stubEnv('NAMZU_HOME', '')
afterAll(() => {
	vi.unstubAllEnvs()
	rmSync(base, { recursive: true, force: true })
})

// Each spelling is judged by the public export and by the kernel's own check
// of a file tool's declared path; the two must give the same answer.
const spellings: readonly string[] = [
	'src/a.ts',
	'README.md',
	'.git/hooks/pre-commit',
	'.GIT/config',
	'.gıt/config',
	'.ſsh/id_rsa',
	'.git:$INDEX_ALLOCATION/x',
	'.git./x',
	'.git /x',
	'GIT~1/hooks/pre-commit',
	'a/.vscode/tasks.json',
	'.config/git/config',
	'.config/other/x',
	'.agents/skills/x/SKILL.md',
	'skills/x/SKILL.md',
	'src/skills/x.ts',
	'docs/SKILL.md',
	'.bashrc',
	'.BASHRC',
	'.bashrc.',
	'BASHRC~1',
	'a/.envrc',
	'namzu.config.json',
	'.namzu/settings.json',
	'.namzu/skills/x/SKILL.md',
	'a\\.git\\x',
	...PROTECTED_DIRECTORIES.map((name) => `${name}/x`),
	...PROTECTED_FILE_NAMES.map((name) => `sub/${name}`),
]

describe('the exported protected-path check and the kernel agree', () => {
	it.each(spellings)('relative spelling: %s', async (path) => {
		const kernel = (await declaredWriteEscalation([root], path)) !== undefined
		expect(isProtectedPath(path)).toBe(kernel)
	})

	it.each(spellings.filter((path) => !path.includes('\\')))(
		'the same spelling below the root: %s',
		async (path) => {
			const absolute = join(root, path)
			const kernel = (await declaredWriteEscalation([root], absolute)) !== undefined
			expect(isProtectedPath(path)).toBe(kernel)
		},
	)

	it('does not resolve links: it judges the spelling it is given', () => {
		expect(isProtectedPath('/work/innocent-link/file')).toBe(false)
	})
})
