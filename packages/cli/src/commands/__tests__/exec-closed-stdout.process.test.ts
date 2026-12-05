import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { ANSWER, createExecFixture } from '../../__fixtures__/exec-output-run.js'

const model = fileURLToPath(
	new URL('../../__fixtures__/exec-closed-stdout-model.mjs', import.meta.url),
)

describe.runIf(process.platform !== 'win32')('exec with a closed stdout pipe', () => {
	// These cases launch the built CLI and wait on subprocess I/O.
	const slow = { timeout: 180_000 }

	it('cancels a streaming turn and releases the named session', slow, async () => {
		const exec = await createExecFixture(model)
		const args = ['--json', '--session', 'closed-output']
		const truncated = await exec(['-q'], args, 'line')
		const next = await exec(['-q'], args)

		expect(truncated.stdout).toContain('"kind":"init"')
		expect(truncated.stderr).not.toContain('EPIPE')
		expect(truncated.code).toBe(0)
		expect(next.code).toBe(0)
		expect(next.stdout).not.toContain('turn_in_progress')
		expect(next.stdout).toContain(ANSWER)
	})

	it('exits successfully when a text reader takes only the first byte', slow, async () => {
		const exec = await createExecFixture(model)
		const result = await exec(['-q'], [], 'byte')

		expect(result.stdout, result.stderr).toBe(ANSWER[0])
		expect(result.stderr).not.toContain('EPIPE')
		expect(result.code).toBe(0)
	})
})
