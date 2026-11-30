import { afterEach, describe, expect, it } from 'vitest'

import {
	MAX_PATTERN_LENGTH,
	isBlockedSource,
	matchesPolicyList,
	policyEntryProblem,
	sourceKey,
	sourceRefusal,
} from './policy.js'

const github = (repo: string) => ({ source: 'github', repo })
const git = (url: string) => ({ source: 'git', url })
const url = (address: string) => ({ source: 'url', url: address })
const folder = (path: string) => ({ source: 'directory', path })

describe('block list matching', () => {
	it('`*` names every source, a folder on this computer included', () => {
		expect(isBlockedSource(github('acme/x'), ['*'])).toBe(true)
		expect(isBlockedSource(git('https://evil.example/x.git'), ['*'])).toBe(true)
		expect(isBlockedSource(url('https://example.com/m.json'), ['*'])).toBe(true)
		expect(isBlockedSource(folder('/work/market'), ['*'])).toBe(true)
	})

	it('a bare host covers its subdomains, and `*.host` covers only the subdomains', () => {
		const sub = git('https://sub.example.com/a.git')
		expect(isBlockedSource(sub, ['example.com'])).toBe(true)
		expect(isBlockedSource(git('https://example.com/a.git'), ['example.com'])).toBe(true)
		expect(isBlockedSource(sub, ['*.example.com'])).toBe(true)
		expect(isBlockedSource(git('https://deep.sub.example.com/a.git'), ['*.example.com'])).toBe(true)
		expect(isBlockedSource(git('https://example.com/a.git'), ['*.example.com'])).toBe(false)
		// A host that only ends with the same letters is another host.
		expect(isBlockedSource(git('https://badexample.com/a.git'), ['example.com'])).toBe(false)
		expect(isBlockedSource(git('https://badexample.com/a.git'), ['*.example.com'])).toBe(false)
	})

	it('compares a host written in Unicode as the punycode the address parser makes of it', () => {
		const target = url('https://exämple.com/a.json')
		expect(isBlockedSource(target, ['exämple.com'])).toBe(true)
		expect(isBlockedSource(target, ['*.exämple.com'])).toBe(false)
		expect(isBlockedSource(url('https://sub.exämple.com/a.json'), ['*.exämple.com'])).toBe(true)
		expect(isBlockedSource(target, ['xn--exmple-cua.com'])).toBe(true)
		expect(isBlockedSource(url('https://xn--exmple-cua.com/a.json'), ['exämple.com'])).toBe(true)
		expect(isBlockedSource(git('git@exämple.com:a/b.git'), ['exämple.com'])).toBe(true)
	})

	it('keeps the entry forms it had: owner/repo, owner/*, host/path, host/*', () => {
		expect(isBlockedSource(github('acme/x'), ['acme/x'])).toBe(true)
		expect(isBlockedSource(github('Acme/X'), ['acme/x'])).toBe(true)
		expect(isBlockedSource(github('acme/y'), ['acme/x'])).toBe(false)
		expect(isBlockedSource(github('acme/y'), ['acme/*'])).toBe(true)
		expect(isBlockedSource(github('other/y'), ['acme/*'])).toBe(false)
		expect(isBlockedSource(github('acme/x'), ['github.com'])).toBe(true)
		expect(isBlockedSource(git('https://example.com/a/b.git'), ['example.com/a/b'])).toBe(true)
		expect(isBlockedSource(git('https://example.com/a/c.git'), ['example.com/a/*'])).toBe(true)
		expect(isBlockedSource(git('https://example.com/b/c.git'), ['example.com/a/*'])).toBe(false)
		expect(isBlockedSource(github('acme/x'), [])).toBe(false)
		expect(isBlockedSource(github('acme/x'), undefined)).toBe(false)
	})

	it('reads GitHub content hosts and pages inside a repository as the repository', () => {
		for (const address of [
			'https://codeload.github.com/acme/x/zip/refs/heads/main',
			'https://raw.githubusercontent.com/acme/x/main/marketplace.json',
			'https://api.github.com/repos/acme/x/zipball/main',
			'https://github.com/acme/x/archive/refs/heads/main.zip',
			'https://github.com/acme/x/releases/download/v1/p.zip',
			'https://www.github.com/acme/x.git',
			'ssh://git@ssh.github.com:443/acme/x.git',
		]) {
			expect(sourceKey(url(address)), address).toBe('github.com/acme/x')
			expect(isBlockedSource(url(address), ['acme/x']), address).toBe(true)
			expect(isBlockedSource(url(address), ['github.com/acme/*']), address).toBe(true)
			expect(isBlockedSource(url(address), ['github.com']), address).toBe(true)
			expect(isBlockedSource(url(address), ['acme/y']), address).toBe(false)
		}
		// An alias host is the host: a bare `codeload.github.com` entry is written as github.com.
		expect(isBlockedSource(github('acme/x'), ['codeload.github.com'])).toBe(true)
	})

	it('names a local source by its path: a folder, what is under it, and `/` for all', () => {
		expect(isBlockedSource(folder('/work/market'), ['/work/market'])).toBe(true)
		expect(isBlockedSource(folder('/work/market/sub'), ['/work/market'])).toBe(true)
		expect(isBlockedSource(folder('/work/market'), ['file:/work/market'])).toBe(true)
		expect(isBlockedSource(folder('/work/market2'), ['/work/market'])).toBe(false)
		expect(isBlockedSource(folder('/work/market'), ['/'])).toBe(true)
		expect(isBlockedSource({ source: 'file', path: '/w/m.json' }, ['/w'])).toBe(true)
		// An address entry does not name a folder, and a path entry does not name an address.
		expect(isBlockedSource(folder('/work/market'), ['acme/*', 'example.com'])).toBe(false)
		expect(isBlockedSource(github('acme/x'), ['/work'])).toBe(false)
	})

	it('keeps the letter case of a path entry where the file system has it', () => {
		const mixed = folder('/Work/Market')
		expect(isBlockedSource(mixed, ['/Work/Market'])).toBe(true)
		if (process.platform === 'linux') expect(isBlockedSource(mixed, ['/work/market'])).toBe(false)
	})

	it('ignores blank entries', () => {
		expect(matchesPolicyList(github('acme/x'), ['', '  '])).toBe(false)
	})
})

describe('allow list', () => {
	it('refuses what it does not name, admits what it does, and an empty list admits nothing', () => {
		const policy = { allowed: ['acme/*', 'git.corp.example'] }
		expect(sourceRefusal(github('acme/x'), policy)).toBeUndefined()
		expect(sourceRefusal(git('https://git.corp.example/t.git'), policy)).toBeUndefined()
		expect(sourceRefusal(git('https://eu.git.corp.example/t.git'), policy)).toBeUndefined()
		expect(sourceRefusal(github('other/x'), policy)).toBe('not-allowed')
		expect(sourceRefusal(folder('/work/market'), policy)).toBe('not-allowed')
		expect(sourceRefusal(github('acme/x'), { allowed: [] })).toBe('not-allowed')
		expect(sourceRefusal(github('acme/x'), {})).toBeUndefined()
	})

	it('lets a local folder in only when an entry names it, and the block list still wins', () => {
		expect(sourceRefusal(folder('/opt/approved/m'), { allowed: ['/opt/approved'] })).toBeUndefined()
		expect(sourceRefusal(folder('/opt/other'), { allowed: ['/opt/approved'] })).toBe('not-allowed')
		expect(sourceRefusal(github('acme/x'), { allowed: ['*'], blocked: ['acme/x'] })).toBe('blocked')
	})
})

const SHA = 'a'.repeat(40)
const OTHER_SHA = 'b'.repeat(40)
const pinned = (repo: string, ref?: string, sha?: string) => ({
	source: 'github',
	repo,
	...(ref !== undefined ? { ref } : {}),
	...(sha !== undefined ? { sha } : {}),
})

describe('entries bound to a ref', () => {
	it('a block entry with a ref covers that ref, and an entry with none covers every ref', () => {
		const entry = [{ address: 'acme/x', ref: 'v1' }]
		expect(isBlockedSource(pinned('acme/x', 'v1'), entry)).toBe(true)
		expect(isBlockedSource(pinned('acme/x', 'v2'), entry)).toBe(false)
		expect(isBlockedSource(pinned('acme/y', 'v1'), entry)).toBe(false)
		expect(isBlockedSource(pinned('acme/x', 'v2'), [{ address: 'acme/x' }])).toBe(true)
		expect(isBlockedSource(pinned('acme/x', 'v2'), ['acme/x'])).toBe(true)
	})

	it('a source with no ref reads the default branch and is not covered by a ref entry', () => {
		expect(isBlockedSource(pinned('acme/x'), [{ address: 'acme/x', ref: 'main' }])).toBe(false)
	})

	it('a branch or tag entry also covers a source pinned to a commit id, a commit entry only that commit', () => {
		expect(isBlockedSource(pinned('acme/x', SHA), [{ address: 'acme/x', ref: 'main' }])).toBe(true)
		expect(
			isBlockedSource(pinned('acme/x', undefined, SHA), [{ address: 'acme/x', ref: 'v1' }]),
		).toBe(true)
		expect(isBlockedSource(pinned('acme/x', SHA), [{ address: 'acme/x', ref: SHA }])).toBe(true)
		expect(isBlockedSource(pinned('acme/x', OTHER_SHA), [{ address: 'acme/x', ref: SHA }])).toBe(
			false,
		)
		// A commit entry says nothing about a branch.
		expect(isBlockedSource(pinned('acme/x', 'main'), [{ address: 'acme/x', ref: SHA }])).toBe(false)
	})

	it('works for a git address and for an owner wildcard', () => {
		const entry = [{ address: 'example.com/a/b', ref: 'main' }]
		expect(
			isBlockedSource({ source: 'git', url: 'https://example.com/a/b.git', ref: 'main' }, entry),
		).toBe(true)
		expect(
			isBlockedSource({ source: 'git', url: 'https://example.com/a/b.git', ref: 'dev' }, entry),
		).toBe(false)
		expect(isBlockedSource(pinned('acme/z', 'main'), [{ address: 'acme/*', ref: 'main' }])).toBe(
			true,
		)
	})

	it('a host form admits a pinned source in both spellings, as no ref is looked at', () => {
		for (const address of ['*', 'github.com', '*.com']) {
			for (const entry of [address, { address }]) {
				expect(sourceRefusal(pinned('acme/x', 'v1'), { allowed: [entry] })).toBeUndefined()
				expect(
					sourceRefusal(pinned('acme/x', undefined, SHA), { allowed: [entry] }),
				).toBeUndefined()
			}
		}
	})

	it('an allow entry with a ref admits only that ref; one without admits only a source with no ref', () => {
		const allowed = [{ address: 'acme/x', ref: 'v1' }]
		expect(sourceRefusal(pinned('acme/x', 'v1'), { allowed })).toBeUndefined()
		expect(sourceRefusal(pinned('acme/x', 'v2'), { allowed })).toBe('not-allowed')
		expect(sourceRefusal(pinned('acme/x'), { allowed })).toBe('not-allowed')
		expect(sourceRefusal(pinned('acme/x', SHA), { allowed })).toBe('not-allowed')
		expect(sourceRefusal(pinned('acme/x'), { allowed: ['acme/x'] })).toBeUndefined()
		expect(sourceRefusal(pinned('acme/x'), { allowed: [{ address: 'acme/x' }] })).toBeUndefined()
		for (const entry of ['acme/x', { address: 'acme/x' }, 'acme/*', { address: 'acme/*' }]) {
			expect(sourceRefusal(pinned('acme/x', 'v2'), { allowed: [entry] })).toBe('not-allowed')
			expect(sourceRefusal(pinned('acme/x', undefined, SHA), { allowed: [entry] })).toBe(
				'not-allowed',
			)
		}
		// The block list still wins over an allow entry.
		expect(
			sourceRefusal(pinned('acme/x', 'v1'), {
				allowed,
				blocked: [{ address: 'acme/x', ref: 'v1' }],
			}),
		).toBe('blocked')
	})

	it('a catalog entry that pins a commit through `sha` is a pinned source', () => {
		expect(isBlockedSource(pinned('acme/x', 'main', SHA), [{ address: 'acme/x', ref: 'v1' }])).toBe(
			true,
		)
		expect(
			isBlockedSource(pinned('acme/x', 'main', SHA), [{ address: 'acme/x', ref: 'main' }]),
		).toBe(true)
	})
})

describe('pattern entries', () => {
	const host = (pattern: string) => [{ hostPattern: pattern }]

	it('a host pattern in the block list matches anywhere in the host, so an unanchored one blocks more', () => {
		expect(isBlockedSource(git('https://git.corp.example/a.git'), host('corp\\.example'))).toBe(
			true,
		)
		expect(isBlockedSource(git('https://git.corp.example/a.git'), host('^corp\\.example$'))).toBe(
			false,
		)
		expect(isBlockedSource(git('https://other.example/a.git'), host('corp\\.example'))).toBe(false)
		expect(isBlockedSource(github('acme/x'), host('^github\\.com$'))).toBe(true)
		expect(
			isBlockedSource(git('https://GIT.Corp.Example/a.git'), host('^git\\.corp\\.example$')),
		).toBe(true)
	})

	it('a host pattern in the allow list must match the whole host', () => {
		const allowed = host('git\\.corp\\.example')
		expect(sourceRefusal(git('https://git.corp.example/a.git'), { allowed })).toBeUndefined()
		expect(sourceRefusal(git('https://git.corp.example.evil.net/a.git'), { allowed })).toBe(
			'not-allowed',
		)
		expect(sourceRefusal(git('https://xgit.corp.example/a.git'), { allowed })).toBe('not-allowed')
		const either = host('github\\.com|gitlab\\.com')
		expect(sourceRefusal(github('acme/x'), { allowed: either })).toBeUndefined()
		expect(sourceRefusal(git('https://gitlab.com.evil.net/x.git'), { allowed: either })).toBe(
			'not-allowed',
		)
	})

	it('a host pattern also judges the host a download contacts, not only the repository it folds into', () => {
		const raw = git('https://raw.githubusercontent.com/o/r/main/m.json')
		const content = '^raw\\.githubusercontent\\.com$'
		expect(isBlockedSource(raw, host(content))).toBe(true)
		expect(isBlockedSource(raw, host('^github\\.com$'))).toBe(true)
		expect(sourceRefusal(raw, { allowed: host('github\\.com') })).toBe('not-allowed')
		expect(sourceRefusal(raw, { allowed: host('raw\\.githubusercontent\\.com') })).toBeUndefined()
		const scp = git('git@git.corp.example:team/r.git')
		expect(isBlockedSource(scp, host('^git\\.corp\\.example$'))).toBe(true)
		expect(isBlockedSource(git('https://other.example/a.git'), host(content))).toBe(false)
	})

	it('an allow entry with no ref admits only an unpinned source; a ref on the entry admits only that ref', () => {
		const at = (ref: string) => ({ source: 'github', repo: 'corp/plugins', ref })
		expect(sourceRefusal(at('any-branch'), { allowed: ['corp/plugins'] })).toBe('not-allowed')
		expect(sourceRefusal(at('any-branch'), { allowed: [{ address: 'corp/plugins' }] })).toBe(
			'not-allowed',
		)
		expect(sourceRefusal(github('corp/plugins'), { allowed: ['corp/plugins'] })).toBeUndefined()
		expect(
			sourceRefusal(at('v1'), { allowed: [{ address: 'corp/plugins', ref: 'v1' }] }),
		).toBeUndefined()
		// Entries that name no repository look at no ref.
		expect(sourceRefusal(at('v1'), { allowed: ['*'] })).toBeUndefined()
		expect(sourceRefusal(at('v1'), { allowed: ['github.com'] })).toBeUndefined()
		expect(sourceRefusal(at('v1'), { allowed: ['*.github.com'] })).toBe('not-allowed')
		expect(sourceRefusal(at('v1'), { allowed: [{ hostPattern: 'github\\.com' }] })).toBeUndefined()
		expect(
			sourceRefusal(at('any-branch'), { allowed: [{ address: 'corp/plugins', ref: 'v1' }] }),
		).toBe('not-allowed')
	})

	it('a host pattern names no folder, and a path pattern names no remote source', () => {
		expect(isBlockedSource(folder('/work/market'), host('.*'))).toBe(false)
		expect(sourceRefusal(folder('/work/market'), { allowed: host('.*') })).toBe('not-allowed')
		expect(isBlockedSource(github('acme/x'), [{ pathPattern: '.*' }])).toBe(false)
	})

	it('a path pattern matches a folder or file source: anywhere in the block list, whole in the allow list', () => {
		expect(isBlockedSource(folder('/work/market'), [{ pathPattern: '^/work/' }])).toBe(true)
		expect(isBlockedSource(folder('/work/market'), [{ pathPattern: 'mark' }])).toBe(true)
		expect(isBlockedSource(folder('/home/x'), [{ pathPattern: '^/work/' }])).toBe(false)
		const allowed = [{ pathPattern: '/work/.*' }]
		expect(sourceRefusal(folder('/work/market'), { allowed })).toBeUndefined()
		expect(sourceRefusal(folder('/elsewhere/work/market'), { allowed })).toBe('not-allowed')
		expect(sourceRefusal({ source: 'file', path: '/work/m.json' }, { allowed })).toBeUndefined()
	})

	it('a pattern that cannot be used blocks everything it is asked about and admits nothing', () => {
		const broken = [{ hostPattern: '(' }]
		expect(isBlockedSource(github('acme/x'), broken)).toBe(true)
		expect(sourceRefusal(github('acme/x'), { allowed: broken })).toBe('not-allowed')
		const long = [{ hostPattern: 'a'.repeat(MAX_PATTERN_LENGTH + 1) }]
		expect(isBlockedSource(github('acme/x'), long)).toBe(true)
	})

	it('accepts the usual subdomain pattern at load', () => {
		for (const pattern of [
			'^([a-z0-9-]+\\.)*corp\\.example$',
			'^(\\w+\\.)+corp\\.example$',
			'^(?:[^.]+\\.)*corp\\.example$',
		])
			expect(policyEntryProblem({ hostPattern: pattern }), pattern).toBeUndefined()
	})

	it('a pattern that backtracks without end is cut off and counts as unusable: it blocks, and admits nothing', () => {
		const label = 'a'.repeat(60)
		const victim = git(`https://${label}b.example.com/x/y`)
		for (const pattern of ['(a|a)+$', '(a|aa)+$', '(?:a|a)*$', 'a*a*a*a*a*a*a*a*c', '(.|.)*x'])
			expect(policyEntryProblem({ hostPattern: pattern }), pattern).toBeUndefined()
		// The label is 60 characters: each of these would take longer than the life of the process.
		const blockPattern = [{ hostPattern: '(a|a)+$' }]
		expect(isBlockedSource(victim, blockPattern)).toBe(true)
		expect(sourceRefusal(victim, { allowed: [{ hostPattern: '(a|a)+c' }] })).toBe('not-allowed')
	})

	it('does not run a pattern against a very long host or path: the block list refuses, the allow list does not admit', () => {
		const longPath = folder(`/${'a'.repeat(5000)}`)
		expect(isBlockedSource(longPath, [{ pathPattern: '^$' }])).toBe(true)
		expect(sourceRefusal(longPath, { allowed: [{ pathPattern: '.*' }] })).toBe('not-allowed')
	})
})

describe('path patterns on a file system that folds case', () => {
	const real = process.platform
	const setPlatform = (value: string) =>
		Object.defineProperty(process, 'platform', { value, configurable: true })
	afterEach(() => setPlatform(real))

	for (const platform of ['darwin', 'win32'])
		it(`${platform}: a pattern written in capitals matches a path in any case, in both lists`, () => {
			setPlatform(platform)
			const block = [{ pathPattern: '^/Users/Shared/Evil/' }]
			expect(isBlockedSource(folder('/users/shared/evil/mk'), block)).toBe(true)
			const allowed = [{ pathPattern: '/Users/Shared/Approved/.*' }]
			expect(sourceRefusal(folder('/Users/Shared/Approved/mk'), { allowed })).toBeUndefined()
		})

	it('linux: a path pattern keeps its letter case', () => {
		setPlatform('linux')
		expect(isBlockedSource(folder('/users/shared/evil/mk'), [{ pathPattern: '^/Users/' }])).toBe(
			false,
		)
	})
})

describe('policyEntryProblem', () => {
	it('accepts every form', () => {
		for (const entry of [
			'acme/x',
			'*',
			{ address: 'acme/x' },
			{ address: 'acme/x', ref: 'v1.2' },
			{ address: 'acme/*', ref: 'main' },
			{ address: 'example.com/a/b', ref: SHA },
			{ hostPattern: '^git\\.corp\\.example$' },
			{ pathPattern: '^/work/' },
		])
			expect(policyEntryProblem(entry), JSON.stringify(entry)).toBeUndefined()
	})

	it('refuses a malformed entry, with a sentence', () => {
		const bad: unknown[] = [
			'',
			7,
			null,
			[],
			{},
			{ address: '' },
			{ address: 'acme/x', hostPattern: 'x' },
			{ address: 'acme/x', extra: 1 },
			{ hostPattern: 'x', ref: 'main' },
			{ address: 'acme/x', ref: '-x' },
			{ address: 'acme/x', ref: 5 },
			{ address: '*', ref: 'main' },
			{ address: 'example.com', ref: 'main' },
			{ address: '/work/market', ref: 'main' },
			{ hostPattern: '' },
			{ hostPattern: '(' },
			{ hostPattern: '[a-' },
			{ hostPattern: 'a'.repeat(MAX_PATTERN_LENGTH + 1) },
			{ pathPattern: 5 },
			{ pathPattern: '(' },
		]
		for (const entry of bad) {
			const problem = policyEntryProblem(entry)
			expect(problem, JSON.stringify(entry)).toEqual(expect.any(String))
		}
		expect(policyEntryProblem({ hostPattern: 'a'.repeat(MAX_PATTERN_LENGTH) })).toBeUndefined()
	})
})
