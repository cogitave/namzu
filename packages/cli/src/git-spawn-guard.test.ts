import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Every place a package starts `git` itself must give it the safe git
 * settings (`hostGitEnv`, `withSafeGitConfig` or `withHostGitConfig`), or a
 * folder that only looks like a bare repository can make git run a program
 * named in its `config`. This scans the sources so a new site cannot be added
 * without them.
 */
const PACKAGES = resolve(__dirname, '../..')

// Files that start git without the settings, each with the reason.
const EXEMPT: Readonly<Record<string, string>> = {
	'cli/src/__fixtures__/git-repo.ts': 'builds a throw-away test repository',
	'desktop/src/main/new-project.ts': '`git init` in a folder the person just created',
	'sdk/src/tools/git-config-env.ts': 'defines the helpers',
	'sdk/src/tools/command-shell.ts': 'a shell the caller already gave the settings',
	'sdk/src/plugin/shell-hook-command.ts': 'reads hook command text, starts nothing',
	'sdk/src/authorization/readonly-commands.ts': 'a table of command names, starts nothing',
}

const SAFE = /hostGitEnv|withSafeGitConfig|withHostGitConfig/
// A spawn call whose first argument is the literal program `git`.
const STARTS_GIT =
	/\b(?:execFile|execFileSync|spawn|spawnSync|execa|execaSync|nodeSpawn)\s*(?:<[^>]*>)?\(\s*['"`]git['"`]/

// The text of the call that starts at `from` (up to its matching paren).
function callText(text: string, from: number): string {
	const open = text.indexOf('(', from)
	let depth = 0
	for (let i = open; i < text.length; i++) {
		if (text[i] === '(') depth++
		else if (text[i] === ')' && --depth === 0) return text.slice(from, i + 1)
	}
	return text.slice(from)
}

function* sources(dir: string): Generator<string> {
	for (const name of readdirSync(dir)) {
		if (name === 'node_modules' || name === 'dist') continue
		const path = join(dir, name)
		if (statSync(path).isDirectory()) yield* sources(path)
		else if (/\.(ts|tsx|mts)$/.test(name) && !/\.test\.|\.d\.ts$|__tests__/.test(path)) yield path
	}
}

describe('git started by the host', () => {
	it('always carries the safe git settings', () => {
		const offenders: string[] = []
		for (const pkg of readdirSync(PACKAGES)) {
			const src = join(PACKAGES, pkg, 'src')
			try {
				if (!statSync(src).isDirectory()) continue
			} catch {
				continue
			}
			for (const file of sources(src)) {
				const key = relative(PACKAGES, file).split('\\').join('/')
				if (EXEMPT[key] !== undefined) continue
				const text = readFileSync(file, 'utf8')
				const global = new RegExp(STARTS_GIT.source, 'g')
				for (const m of text.matchAll(global)) {
					if (!SAFE.test(callText(text, m.index ?? 0))) {
						offenders.push(`${key}:${text.slice(0, m.index).split('\n').length}`)
					}
				}
			}
		}
		expect(offenders).toEqual([])
	})
})
