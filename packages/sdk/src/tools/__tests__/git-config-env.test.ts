import { describe, expect, it } from 'vitest'

import {
	hostGitConfig,
	hostGitEnv,
	isGitProgram,
	nullHooksPath,
	withGitConfig,
	withHostGitConfig,
	withSafeGitConfig,
} from '../git-config-env.js'

/** The pairs git would read from the environment, in order. */
function pairs(env: object): [string, string][] {
	const e = env as Record<string, string | undefined>
	const count = Number(e.GIT_CONFIG_COUNT)
	const out: [string, string][] = []
	for (let i = 0; i < count; i++) {
		out.push([e[`GIT_CONFIG_KEY_${i}`] as string, e[`GIT_CONFIG_VALUE_${i}`] as string])
	}
	return out
}

describe('the git settings every command a session starts carries', () => {
	it('adds the bare-repository rule and an empty file system monitor to an empty environment', () => {
		const env: Record<string, string | undefined> = withSafeGitConfig({})
		expect(env.GIT_CONFIG_COUNT).toBe('2')
		expect(pairs(env)).toEqual([
			['safe.bareRepository', 'explicit'],
			['core.fsmonitor', ''],
		])
	})

	it('appends after the count the caller already set and keeps the caller entries', () => {
		const env = withSafeGitConfig({
			GIT_CONFIG_COUNT: '1',
			GIT_CONFIG_KEY_0: 'alias.zz',
			GIT_CONFIG_VALUE_0: 'status',
			PATH: '/bin',
		})
		expect(pairs(env)).toEqual([
			['alias.zz', 'status'],
			['safe.bareRepository', 'explicit'],
			['core.fsmonitor', ''],
		])
		expect(env.PATH).toBe('/bin')
	})

	it('wins a key the caller set differently, by coming later', () => {
		const env = withSafeGitConfig({
			GIT_CONFIG_COUNT: '1',
			GIT_CONFIG_KEY_0: 'core.fsmonitor',
			GIT_CONFIG_VALUE_0: 'touch x',
		})
		const list = pairs(env)
		expect(list[list.length - 1]).toEqual(['core.fsmonitor', ''])
		expect(list.filter(([k]) => k === 'core.fsmonitor').pop()).toEqual(['core.fsmonitor', ''])
	})

	it('changes nothing when applied twice', () => {
		const once = withSafeGitConfig({
			GIT_CONFIG_COUNT: '1',
			GIT_CONFIG_KEY_0: 'a.b',
			GIT_CONFIG_VALUE_0: 'c',
		})
		expect(withSafeGitConfig(once)).toEqual(once)
		const host = withHostGitConfig({})
		expect(withHostGitConfig(host)).toEqual(host)
	})

	it('adds the missing entry when the caller already set one of the two', () => {
		const env = withSafeGitConfig({
			GIT_CONFIG_COUNT: '1',
			GIT_CONFIG_KEY_0: 'safe.bareRepository',
			GIT_CONFIG_VALUE_0: 'explicit',
		})
		expect(pairs(env)).toEqual([
			['safe.bareRepository', 'explicit'],
			['core.fsmonitor', ''],
		])
	})

	it.each([['abc'], ['-1'], ['1.5'], ['1e3'], ['99999999999999999999'], ['  '], ['']])(
		'reads a count of %j as zero rather than producing NaN',
		(count) => {
			const env = withSafeGitConfig({ GIT_CONFIG_COUNT: count })
			expect(env.GIT_CONFIG_COUNT).toBe('2')
			expect(pairs(env)).toEqual([
				['safe.bareRepository', 'explicit'],
				['core.fsmonitor', ''],
			])
		},
	)

	it('finds the count under another letter case and writes it once', () => {
		const env = withSafeGitConfig({
			git_config_count: '1',
			GIT_CONFIG_KEY_0: 'a.b',
			GIT_CONFIG_VALUE_0: 'c',
		})
		expect(Object.keys(env).filter((k) => k.toUpperCase() === 'GIT_CONFIG_COUNT')).toEqual([
			'GIT_CONFIG_COUNT',
		])
		expect((env as Record<string, string | undefined>).GIT_CONFIG_COUNT).toBe('3')
	})

	it('does not change the environment it was given', () => {
		const input = { GIT_CONFIG_COUNT: '0' }
		withSafeGitConfig(input)
		expect(input).toEqual({ GIT_CONFIG_COUNT: '0' })
	})

	it('adds the hooks folder for git the host runs itself, and not for a model command', () => {
		expect(pairs(withHostGitConfig({}))).toContainEqual(['core.hooksPath', nullHooksPath()])
		expect(pairs(withSafeGitConfig({})).map(([k]) => k)).not.toContain('core.hooksPath')
		expect(hostGitConfig('win32')).toContainEqual(['core.hooksPath', '\\\\.\\NUL'])
		expect(hostGitConfig('linux')).toContainEqual(['core.hooksPath', '/dev/null'])
	})

	it('builds the host environment from the process one by default', () => {
		const env = hostGitEnv({ PATH: '/bin' })
		expect(env.PATH).toBe('/bin')
		expect(pairs(env).map(([k]) => k)).toEqual([
			'safe.bareRepository',
			'core.fsmonitor',
			'core.hooksPath',
		])
	})

	it('names git by its program, with any folder or Windows extension', () => {
		expect(isGitProgram('git')).toBe(true)
		expect(isGitProgram('/usr/bin/git')).toBe(true)
		expect(isGitProgram('C:\\Program Files\\Git\\cmd\\GIT.EXE')).toBe(true)
		expect(isGitProgram('github')).toBe(false)
		expect(isGitProgram('sh')).toBe(false)
	})

	it('keeps a caller entry when the count has a sign git accepts', () => {
		const out = withSafeGitConfig({
			GIT_CONFIG_COUNT: '+1',
			GIT_CONFIG_KEY_0: 'credential.helper',
			GIT_CONFIG_VALUE_0: 'store',
		})
		expect(pairs(out)[0]).toEqual(['credential.helper', 'store'])
		expect(out.GIT_CONFIG_COUNT).toBe('3')
	})

	it('starts after the highest entry when the count is unreadable', () => {
		const out = withSafeGitConfig({
			GIT_CONFIG_COUNT: '99999',
			GIT_CONFIG_KEY_0: 'credential.helper',
			GIT_CONFIG_VALUE_0: 'store',
		})
		expect(pairs(out)[0]).toEqual(['credential.helper', 'store'])
		expect(pairs(out).map((p) => p[0])).toContain('safe.bareRepository')
	})

	it('is generic over its entries', () => {
		expect(pairs(withGitConfig({}, [['a.b', 'c']]))).toEqual([['a.b', 'c']])
	})
})
