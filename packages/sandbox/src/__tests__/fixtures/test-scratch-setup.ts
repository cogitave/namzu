import { rmSync } from 'node:fs'
import { createTestScratchRoot } from '../../../../../scripts/test-scratch-root.mjs'

const TEMP_VARIABLES = ['TMPDIR', 'TMP', 'TEMP'] as const

export default function setup() {
	const { root, temporaryFiles } = createTestScratchRoot()
	const previous = TEMP_VARIABLES.map((key) => process.env[key])
	for (const key of TEMP_VARIABLES) process.env[key] = temporaryFiles

	return () => {
		for (const [index, key] of TEMP_VARIABLES.entries()) {
			const value = previous[index]
			if (value === undefined) delete process.env[key]
			else process.env[key] = value
		}
		rmSync(root, { recursive: true, force: true })
	}
}
