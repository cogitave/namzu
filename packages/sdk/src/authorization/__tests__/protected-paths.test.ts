import { describe, expect, it } from 'vitest'

import { PROTECTED_DIRECTORIES, PROTECTED_FILE_NAMES, isProtectedPath } from '../protected-paths.js'

describe('isProtectedPath', () => {
	// The person's approval of a project's completion gates: a model that could
	// write it would approve its own list, in a Namzu home of any name.
	it.each([
		'/home/u/.namzu/goal-gate-approvals.json',
		'/srv/namzu-data/goal-gate-approvals.json',
		'goal-gate-approvals.json',
		'/srv/namzu-data/GOAL-GATE-APPROVALS.JSON',
	])('asks about the gate approvals file: %s', (path) => {
		expect(isProtectedPath(path)).toBe(true)
	})

	// A skill written here is loaded by a later session, which attaches its
	// hooks and honours the tools it allows: a local session asks first.
	it.each([
		'/repo/.namzu/skills/review/SKILL.md',
		'/repo/.namzu/skills/review/helper.sh',
		'/repo/.namzu/agents/reviewer.md',
		'/repo/.namzu/commands/ship.md',
		'/repo/.NAMZU/Skills/x.md',
		'/repo/.agents/skills/x/SKILL.md',
		'/repo/.agents/skills/x/run.sh',
		'/repo/packages/app/.AGENTS/Skills/x/SKILL.md',
		'/repo/skills/x/SKILL.md',
		'/repo/src/skills/x/SKILL.md',
		'/home/u/.agents/skills/x/SKILL.md',
	])('asks about the folders skills, agents and commands load from: %s', (path) => {
		expect(isProtectedPath(path)).toBe(true)
	})

	it('protects a legacy skills folder spelled relative to the working root', () => {
		expect(isProtectedPath('skills/x/SKILL.md')).toBe(true)
		expect(isProtectedPath('skills/x/run.sh')).toBe(true)
	})

	it('leaves a nested folder that is not a skills folder alone', () => {
		expect(isProtectedPath('src/skills/index.ts')).toBe(false)
		expect(isProtectedPath('/repo/src/skills/index.ts')).toBe(false)
		expect(isProtectedPath('/repo/.agents/notes.md')).toBe(false)
		expect(isProtectedPath('skills')).toBe(false)
	})

	it.each([
		'/repo/.namzu/skills/review/SKILL.md',
		'/repo/.namzu/agents/reviewer.md',
		'/repo/.namzu/commands/ship.md',
		'/repo/.NAMZU/Skills/x.md',
	])('excuses the authored folders under .namzu only for a remote session: %s', (path) => {
		expect(isProtectedPath(path, { remoteSession: true })).toBe(false)
		expect(isProtectedPath(path, { remoteSession: false })).toBe(true)
	})

	it.each([
		'/repo/.namzu/settings.json',
		'/repo/.namzu/skills/.git/config',
		'/repo/.namzu/skills/x/.namzu/agents/a.md',
	])('keeps protecting the rest of .namzu in a remote session: %s', (path) => {
		expect(isProtectedPath(path, { remoteSession: true })).toBe(true)
	})

	it.each([
		'/repo/.git/hooks/pre-commit',
		'.git/config',
		'/repo/.vscode/tasks.json',
		'/repo/.idea/workspace.xml',
		'/repo/.husky/pre-push',
		'/repo/.cargo/config.toml',
		'/repo/.devcontainer/devcontainer.json',
		'/repo/.yarn/releases/yarn.cjs',
		'/repo/.mvn/wrapper/maven-wrapper.properties',
		'/repo/.namzu/MEMORY.md',
		'/repo/.namzu/settings.json',
		// An earlier version's worktree folder; managed worktrees live in the Namzu home.
		'/repo/.namzu/worktrees/job/src/a.ts',
		'/repo/.namzu/skills/.git/config',
		'/repo/.namzu/skills/x/.namzu/agents/a.md',
		'/repo/.namzu/agents/.NAMZU/y.md',
		'/home/u/.config/git/config',
		'/home/u/.config/gh/hosts.yml',
		'/home/u/.config/glab-cli/config.yml',
		'/home/u/.config/gcloud/credentials.db',
		'/home/u/.ssh/authorized_keys',
		'/home/u/.aws/credentials',
		'/home/u/.kube/config',
	])('protects %s', (path) => {
		expect(isProtectedPath(path)).toBe(true)
	})

	it.each(PROTECTED_FILE_NAMES)('protects the file %s wherever it is', (name) => {
		expect(isProtectedPath(`/home/u/project/${name}`)).toBe(true)
	})

	it.each(PROTECTED_DIRECTORIES)('protects anything under %s', (name) => {
		expect(isProtectedPath(`/p/${name}/x/y.txt`)).toBe(true)
	})

	it('matches names case-folded, including the dotless i and the long s', () => {
		expect(isProtectedPath('/repo/.GIT/hooks/post-commit')).toBe(true)
		expect(isProtectedPath('/repo/.g\u0131t/hooks/post-commit')).toBe(true)
		expect(isProtectedPath('/home/u/.BashRC')).toBe(true)
		expect(isProtectedPath('/home/u/.Z\u017fhrc')).toBe(true)
		expect(isProtectedPath('/home/u/.\u017fhrc')).toBe(false)
	})

	it('reads backslash separators, so a Windows spelling is the same path', () => {
		expect(isProtectedPath('C:\\repo\\.git\\hooks\\pre-commit')).toBe(true)
		expect(isProtectedPath('C:\\Users\\u\\.bashrc')).toBe(true)
	})

	it('needs .config and git to be adjacent', () => {
		expect(isProtectedPath('/home/u/.config/gitui/theme.ron')).toBe(false)
		expect(isProtectedPath('/home/u/.config/other/git/x')).toBe(false)
	})

	it('leaves ordinary project files alone', () => {
		for (const path of [
			'/repo/src/index.ts',
			'/repo/README.md',
			'/repo/.github/workflows/ci.yml',
			'/repo/.gitignore',
			'/repo/.gitattributes',
			'/repo/package.json',
			'/repo/.env',
			'/repo/namzu.config.jsonc',
		]) {
			expect(isProtectedPath(path)).toBe(false)
		}
	})

	it('protects the project config file under its own name', () => {
		expect(isProtectedPath('/repo/namzu.config.json')).toBe(true)
		expect(isProtectedPath('/repo/namzu.config.local.json')).toBe(true)
	})

	it('protects the settings files inside the project directory', () => {
		expect(isProtectedPath('/repo/.namzu/settings.json')).toBe(true)
		expect(isProtectedPath('/repo/.namzu/settings.local.json')).toBe(true)
		expect(isProtectedPath('/repo/sub/.namzu/settings.local.json')).toBe(true)
	})

	it('sees the Windows spellings of .git', () => {
		for (const path of [
			'a/.git./config',
			'a/.git /config',
			'a/GIT~1/config',
			'a/.git::$INDEX_ALLOCATION/config',
		]) {
			expect(isProtectedPath(path), path).toBe(true)
		}
		expect(isProtectedPath('a/gitignore.txt')).toBe(false)
		expect(isProtectedPath('a/src/./b')).toBe(false)
	})
})
