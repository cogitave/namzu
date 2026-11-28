import { describe, expect, it } from 'vitest'

import { isBlockedSource, matchesPolicyList, sourceKey, sourceRefusal } from './policy.js'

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
