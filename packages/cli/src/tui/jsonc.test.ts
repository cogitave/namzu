import { describe, expect, it } from 'vitest'

import { parseJsonc, stripJsonc } from './jsonc.js'

describe('reading JSON with comments and trailing commas', () => {
	it('accepts line and block comments', () => {
		expect(parseJsonc('// a\n{ /* b */ "x": 1, // c\n "y": /* d\n e */ 2 }')).toEqual({
			x: 1,
			y: 2,
		})
	})

	it('accepts a trailing comma in an object and a list, with space or comments before the close', () => {
		expect(parseJsonc('{"a": [1, 2, ], "b": {"c": 3,\n // done\n},}')).toEqual({
			a: [1, 2],
			b: { c: 3 },
		})
	})

	it('leaves strings alone', () => {
		expect(parseJsonc('{"u": "http://x/*y*/", "q": "a\\"//b", "c": ",}"}')).toEqual({
			u: 'http://x/*y*/',
			q: 'a"//b',
			c: ',}',
		})
	})

	it('still refuses what is not JSON', () => {
		expect(() => parseJsonc('{ nope')).toThrow()
		expect(() => parseJsonc('{"a": 1 "b": 2}')).toThrow()
		expect(() => parseJsonc('{"a": ,}')).toThrow()
		expect(() => parseJsonc('{"a": 1} /* open')).toThrow()
	})

	it('strips to nothing for a file of only comments', () => {
		expect(stripJsonc('// one\n/* two */\n').trim()).toBe('')
	})
})
