import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'

import { createTestScratchRoot } from '../../../../scripts/test-scratch-root.mjs'

it.skipIf(process.platform === 'win32')(
	'falls back from a long temporary base and reports when none fits',
	() => {
		const fixture = mkdtempSync(join(tmpdir(), 'base-'))
		const longBase = join(fixture, 'ç界'.repeat(20))
		mkdirSync(longBase)
		try {
			expect(() => createTestScratchRoot([longBase])).toThrow(
				/Set TMPDIR to a short writable directory.*over the 50-byte budget/,
			)
			expect(readdirSync(longBase)).toEqual([])

			const shortBase = dirname(dirname(tmpdir()))
			const { root, parent, temporaryFiles } = createTestScratchRoot([longBase, shortBase])
			try {
				expect(parent).toBe(shortBase)
				expect(temporaryFiles).toBe(join(root, 't'))
				expect(Buffer.byteLength(temporaryFiles)).toBeLessThanOrEqual(50)
			} finally {
				rmSync(root, { recursive: true })
			}
		} finally {
			rmSync(fixture, { recursive: true })
		}
	},
)
