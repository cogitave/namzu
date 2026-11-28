import { describe, expect, it } from 'vitest'

import {
	createEscapeStripper,
	createHostOutputDecoder,
	decodeHostOutput,
	stripTerminalEscapes,
} from '../host-output.js'

const ESC = '\u001b'

describe('the host output decoder', () => {
	it('keeps terminal escapes: a host that draws colour needs them', () => {
		const raw = `${ESC}[31mred${ESC}[39m`
		expect(decodeHostOutput(Buffer.from(raw), { platform: 'linux' })).toBe(raw)
		const decoder = createHostOutputDecoder({ platform: 'linux' })
		expect(decoder.write(Buffer.from(raw)) + decoder.end()).toBe(raw)
	})
})

describe('text read by the model or drawn as plain lines', () => {
	it('comes out as the text that was printed', () => {
		const raw = `${ESC}[32m✓${ESC}[39m host.test.ts ${ESC}[2m(${ESC}[22m56 tests${ESC}[2m)${ESC}[22m\n`
		expect(stripTerminalEscapes(raw)).toBe('✓ host.test.ts (56 tests)\n')
	})

	it('holds back a sequence a piece ends in the middle of', () => {
		const stripper = createEscapeStripper()
		const parts = [`ok ${ESC}`, '[3', '2mgreen', `${ESC}[39m done`]
		expect(parts.map((part) => stripper.write(part)).join('') + stripper.end()).toBe(
			'ok green done',
		)
	})

	it('drops a lone escape that never became a sequence', () => {
		const stripper = createEscapeStripper()
		expect(stripper.write(`end${ESC}`) + stripper.end()).toBe('end')
	})

	it('leaves plain text alone', () => {
		expect(stripTerminalEscapes('a\tb\n')).toBe('a\tb\n')
	})
})
