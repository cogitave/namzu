import { describe, expect, it } from 'vitest'

import { createHostOutputDecoder, decodeHostOutput } from '../host-output.js'

const ESC = '\u001b'

describe('the host output decoder', () => {
	it('keeps terminal escapes: a host that draws colour needs them', () => {
		const raw = `${ESC}[31mred${ESC}[39m`
		expect(decodeHostOutput(Buffer.from(raw), { platform: 'linux' })).toBe(raw)
		const decoder = createHostOutputDecoder({ platform: 'linux' })
		expect(decoder.write(Buffer.from(raw)) + decoder.end()).toBe(raw)
	})
})
