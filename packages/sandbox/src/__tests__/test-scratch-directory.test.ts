import { Buffer } from 'node:buffer'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'

it('gives Unix guest fixtures a short, canonical temporary directory', () => {
	const directory = tmpdir()
	expect(directory).toBe(realpathSync(directory))
	if (process.platform !== 'win32') {
		expect(Buffer.byteLength(directory)).toBeLessThanOrEqual(50)
	}
})
