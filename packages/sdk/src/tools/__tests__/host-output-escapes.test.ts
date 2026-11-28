import { describe, expect, it } from 'vitest'

import { createHostOutputDecoder, decodeHostOutput } from '../host-output.js'

const ESC = '\u001b'

describe('command output with terminal colour in it', () => {
	it('comes out as the text that was printed', () => {
		const raw = `${ESC}[32m✓${ESC}[39m host.test.ts ${ESC}[2m(${ESC}[22m56 tests${ESC}[2m)${ESC}[22m\n`
		expect(decodeHostOutput(Buffer.from(raw), { platform: 'linux' })).toBe(
			'✓ host.test.ts (56 tests)\n',
		)
	})

	it('holds back a sequence a chunk ends in the middle of', () => {
		const decoder = createHostOutputDecoder({ platform: 'linux' })
		const parts = [`ok ${ESC}`, '[3', '2mgreen', `${ESC}[39m done`]
		const text = parts.map((part) => decoder.write(Buffer.from(part))).join('') + decoder.end()
		expect(text).toBe('ok green done')
	})

	it('drops a lone escape that never became a sequence', () => {
		const decoder = createHostOutputDecoder({ platform: 'linux' })
		expect(decoder.write(Buffer.from(`end${ESC}`)) + decoder.end()).toBe('end')
	})

	it('keeps the escapes when asked to', () => {
		const raw = `${ESC}[31mred${ESC}[39m`
		expect(decodeHostOutput(Buffer.from(raw), { platform: 'linux', keepEscapes: true })).toBe(raw)
	})
})
