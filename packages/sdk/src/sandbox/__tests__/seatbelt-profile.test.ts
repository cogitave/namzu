import { describe, expect, it } from 'vitest'

import { buildSeatbeltProfile } from '../provider/local.js'

const lines = buildSeatbeltProfile().split('\n')
const allowRules = lines.filter((line) => line.startsWith('(allow file-'))

describe('the seatbelt profile and the Apple developer-tool shims', () => {
	it('reads the active developer directories so /usr/bin/python3 can load libxcrun', () => {
		expect(lines).toContain('(allow file-read* (subpath "/Library/Developer/CommandLineTools"))')
		expect(lines).toContain(
			'(allow file-read* (subpath "/Applications/Xcode.app/Contents/Developer"))',
		)
	})

	it('reads, and never writes, anything outside the sandbox root and the temp folders', () => {
		const developer = allowRules.filter((line) => /Developer|xcrun_db/.test(line))
		expect(developer.length).toBe(3)
		for (const rule of developer) expect(rule.startsWith('(allow file-read* ')).toBe(true)
		expect(
			allowRules.filter((line) => line.startsWith('(allow file-write*')).join('\n'),
		).not.toMatch(/Developer|xcrun|\/Library|\/Applications|\/private\/var\/folders/)
	})

	it('allows only the xcrun cache file in the per-user cache folder, not the folder', () => {
		const rule = lines.find((line) => line.includes('xcrun_db'))
		expect(rule).toBeDefined()
		const source = /#"(.*)"/.exec(rule ?? '')?.[1] ?? ''
		const re = new RegExp(source)
		expect(re.test('/private/var/folders/ab/cdef123/C/xcrun_db')).toBe(true)
		expect(re.test('/private/var/folders/ab/cdef123/C/xcrun_db-abc')).toBe(true)
		expect(re.test('/private/var/folders/ab/cdef123/C/other')).toBe(false)
		expect(re.test('/private/var/folders/ab/cdef123/T/xcrun_db')).toBe(false)
		expect(re.test('/private/var/folders/ab/cdef123/C/x/xcrun_db')).toBe(false)
		expect(re.test('/private/var/folders/ab/cdef123/C/xcrun_db/../../secret')).toBe(false)
	})

	it('keeps the network denied', () => {
		expect(lines).toContain('(deny network*)')
	})
})
