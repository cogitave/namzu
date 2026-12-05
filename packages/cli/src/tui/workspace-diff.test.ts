import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { removeTempDir } from '../__fixtures__/temp-dir.js'
import { parsePatch, renderWorkspaceDiff, workspaceDiff } from './workspace-diff.js'

/**
 * `/diff` answers "what is uncommitted here", and the thing it must never do is
 * answer a different question quietly.
 *
 * Two failures it is written against. A directory that is not a repository
 * produces an empty diff from every naive implementation, and an empty diff
 * reads as "nothing changed" — the opposite of "I cannot tell". And `git diff`
 * shows no untracked file at all, so a session whose entire output is new files
 * would report that it changed nothing.
 *
 * Run against real repositories rather than a mocked git: what is under test is
 * an agreement with a program, and a mock is an agreement with my belief about
 * it.
 */

const dirs: string[] = []

afterEach(() => {
	vi.unstubAllEnvs()
	for (const dir of dirs.splice(0)) removeTempDir(dir)
})

function git(dir: string, ...args: string[]): void {
	execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
}

function repo({ commit = true, globalConfig = '', objectFormat = 'sha1' } = {}): string {
	const home = mkdtempSync(join(tmpdir(), 'namzu-diff-'))
	dirs.push(home)
	const config = join(home, 'gitconfig')
	writeFileSync(config, globalConfig)
	vi.stubEnv('HOME', home)
	vi.stubEnv('GIT_CONFIG_GLOBAL', config)
	vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
	const dir = join(home, 'repo')
	mkdirSync(dir)
	git(dir, 'init', '-q', `--object-format=${objectFormat}`)
	git(dir, 'config', 'user.email', 'test@example.invalid')
	git(dir, 'config', 'user.name', 'test')
	if (commit) {
		writeFileSync(join(dir, 'kept.txt'), 'original\n')
		git(dir, 'add', '.')
		git(dir, 'commit', '-qm', 'first')
	}
	return dir
}

describe('workspaceDiff', () => {
	it('returns null outside a repository, so the caller can say "cannot tell"', async () => {
		// The load-bearing one. An empty result here would render as "working
		// tree clean", which is a claim about a repository that does not exist.
		const plain = mkdtempSync(join(tmpdir(), 'namzu-not-a-repo-'))
		dirs.push(plain)
		expect(await workspaceDiff(plain)).toBeNull()
	})

	it('reports a modified tracked file', async () => {
		const dir = repo()
		writeFileSync(join(dir, 'kept.txt'), 'changed\n')

		const diff = await workspaceDiff(dir)
		expect(diff).not.toBeNull()
		expect(diff?.stat).toContain('kept.txt')
		expect(diff?.patch).toContain('-original')
		expect(diff?.patch).toContain('+changed')
	})

	it('lists an untracked file, which no diff would show', async () => {
		const dir = repo()
		writeFileSync(join(dir, 'brand-new.txt'), 'hello\n')

		const diff = await workspaceDiff(dir)
		expect(diff?.untracked).toEqual(['brand-new.txt'])
		// And the patch genuinely does not mention it — which is the reason the
		// field exists rather than a quirk of this assertion.
		expect(diff?.patch).not.toContain('brand-new.txt')
	})

	it('renders non-ASCII names and keeps their hunks separate', async () => {
		const dir = repo()
		writeFileSync(join(dir, 'çalışma notları.md'), 'eski satır\n')
		git(dir, 'add', '.')
		git(dir, 'commit', '-qm', 'add notes')

		writeFileSync(join(dir, 'kept.txt'), 'changed\n')
		writeFileSync(join(dir, 'çalışma notları.md'), 'yeni satır\nikinci yeni\n')
		writeFileSync(join(dir, 'görev listesi.txt'), 'untracked\n')

		const { summary, diff } = renderWorkspaceDiff(await workspaceDiff(dir))
		expect(diff?.files?.map((file) => file.heading)).toEqual([
			'kept.txt +1 −1',
			'çalışma notları.md +2 −1',
		])
		expect(summary).toContain('çalışma notları.md')
		expect(summary).toContain('görev listesi.txt')
	})

	it.each([
		['diff.noprefix', '[diff]\nnoprefix = true\n'],
		['diff.mnemonicPrefix', '[diff]\nmnemonicPrefix = true\n'],
		['color.ui=always', '[color]\nui = always\n'],
	])('keeps the patch with %s', async (_setting, globalConfig) => {
		const dir = repo({ globalConfig })
		writeFileSync(join(dir, 'kept.txt'), 'changed\n')
		const { detail } = renderWorkspaceDiff(await workspaceDiff(dir))
		expect(detail).toEqual(['kept.txt +1 −1', ' 1 -original', ' 1 +changed'])
	})

	it.each(['sha1', 'sha256'])(
		'includes working-tree edits before the first %s commit',
		async (objectFormat) => {
			const dir = repo({ commit: false, objectFormat })
			writeFileSync(join(dir, 'a.txt'), 'staged\n')
			git(dir, 'add', 'a.txt')
			writeFileSync(join(dir, 'a.txt'), 'edited after staging\n')
			writeFileSync(join(dir, 'b.txt'), 'untracked\n')

			const diff = await workspaceDiff(dir)
			expect(diff?.stat).toContain('a.txt')
			expect(diff?.untracked).toEqual(['b.txt'])
			expect(renderWorkspaceDiff(diff).diff?.files).toMatchObject([
				{ heading: 'a.txt +1', hunks: [{ newStart: 1, lines: ['+edited after staging'] }] },
			])
		},
	)

	it.each(['', '[diff]\nrelative = true\n'])(
		'lists repository-wide paths from a subfolder (global config %j)',
		async (globalConfig) => {
			const dir = repo({ globalConfig })
			const sub = join(dir, 'sub')
			mkdirSync(sub)
			writeFileSync(join(dir, 'kept.txt'), 'changed\n')
			writeFileSync(join(dir, 'new-at-root.txt'), 'new\n')
			writeFileSync(join(sub, 'görev listesi.txt'), 'new\n')

			const diff = await workspaceDiff(sub)
			expect(diff?.stat).toContain('kept.txt')
			expect(diff?.untracked).toEqual(['new-at-root.txt', 'sub/görev listesi.txt'])
		},
	)

	it('is empty on both axes for a clean tree', async () => {
		const diff = await workspaceDiff(repo())
		expect(diff?.stat).toBe('')
		expect(diff?.untracked).toEqual([])
	})
})

describe('renderWorkspaceDiff', () => {
	it('says it cannot tell, rather than showing an empty diff', async () => {
		const plain = mkdtempSync(join(tmpdir(), 'namzu-not-a-repo-'))
		dirs.push(plain)
		const { summary } = renderWorkspaceDiff(await workspaceDiff(plain))
		expect(summary).toMatch(/Cannot read a diff/)
		expect(summary).not.toMatch(/clean/)
	})

	it('says the tree is clean when it is', async () => {
		const { summary, detail } = renderWorkspaceDiff(await workspaceDiff(repo()))
		expect(summary).toMatch(/clean/)
		expect(detail).toEqual([])
	})

	it('states that the answer covers the whole tree, not only the agent', async () => {
		// Printed on every non-empty answer. Without it an operator reads their
		// own uncommitted work as the agent's, which is the one misreading this
		// command can cause and cannot detect.
		const dir = repo()
		writeFileSync(join(dir, 'kept.txt'), 'changed\n')
		const { summary } = renderWorkspaceDiff(await workspaceDiff(dir))
		expect(summary).toMatch(/not only what the agent changed/)
	})

	it('puts the patch in the collapsible body, not the summary line', async () => {
		const dir = repo()
		writeFileSync(join(dir, 'kept.txt'), 'changed\n')
		const { summary, detail } = renderWorkspaceDiff(await workspaceDiff(dir))
		expect(detail.join('\n')).toContain('+changed')
		expect(summary).not.toContain('+ changed')
	})

	it('names untracked files in the summary, where they cannot be missed', async () => {
		const dir = repo()
		writeFileSync(join(dir, 'brand-new.txt'), 'hello\n')
		const { summary } = renderWorkspaceDiff(await workspaceDiff(dir))
		expect(summary).toContain('brand-new.txt')
		expect(summary).toMatch(/Untracked/)
	})

	it('says when the patch was truncated rather than ending mid-hunk', async () => {
		const diff = {
			stat: ' f | 1 +',
			patch: 'a'.repeat(100),
			truncated: true,
			untracked: [],
		}
		const { detail } = renderWorkspaceDiff(diff)
		expect(detail.join('\n')).toMatch(/truncated/)
	})
})

describe('the patch as rows', () => {
	it('decodes quoted Git paths and starts a new file at each header', () => {
		const patch = [
			'diff --git a/kept.txt b/kept.txt',
			'@@ -1 +1 @@',
			'-old',
			'+new',
			String.raw`diff --git "a/\303\247\t\".txt" "b/\303\247\t\".txt"`,
			'@@ -1 +1,2 @@',
			'-before',
			'+after',
			'+more',
		].join('\n')
		expect(parsePatch(patch)).toMatchObject([
			{ path: 'kept.txt', added: 1, removed: 1 },
			{ path: 'ç\t".txt', added: 2, removed: 1 },
		])
	})

	it('shows the raw patch when the file headers cannot be parsed', () => {
		const patch = 'diff --git file.txt file.txt\n@@ -1 +1 @@\n-old\n+new\n'
		const { detail } = renderWorkspaceDiff({
			stat: 'file.txt | 2 +-',
			patch,
			truncated: false,
			untracked: [],
		})
		expect(detail).toEqual(patch.trimEnd().split('\n'))
	})

	it('groups the body per file under a plain header with its counts', async () => {
		const dir = repo()
		writeFileSync(join(dir, 'kept.txt'), 'changed\nmore\n')
		const { detail, diff } = renderWorkspaceDiff(await workspaceDiff(dir))
		expect(detail).toEqual(['kept.txt +2 −1', ' 1 -original', ' 1 +changed', ' 2 +more'])
		expect(detail.join('\n')).not.toMatch(/diff --git|^@@|^---|^\+\+\+/mu)
		expect(diff).toMatchObject({ mode: 'hunks', preview: 40 })
		expect(diff?.files?.map((file) => file.heading)).toEqual(['kept.txt +2 −1'])
	})

	it('keeps files apart with a blank row and puts a gap between hunks', () => {
		const patch = [
			'diff --git a/a.txt b/a.txt',
			'index 1..2 100644',
			'--- a/a.txt',
			'+++ b/a.txt',
			'@@ -1,2 +1,2 @@',
			' keep',
			'-old',
			'+new',
			'@@ -40,2 +40,2 @@',
			' keep',
			'-old2',
			'+new2',
			'diff --git a/b.png b/b.png',
			'Binary files a/b.png and b/b.png differ',
		].join('\n')
		const { detail } = renderWorkspaceDiff({ stat: ' x', patch, truncated: false, untracked: [] })
		expect(detail).toEqual([
			'a.txt +2 −2',
			' 1  keep',
			' 2 -old',
			' 2 +new',
			'...',
			' 40  keep',
			' 41 -old2',
			' 41 +new2',
			'',
			'b.png · binary file',
		])
	})
})
