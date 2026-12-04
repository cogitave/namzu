import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { ANSWER, BIN, infoLines, run } from '../../__fixtures__/exec-output-run.js'

/** -q on a headless run: what it keeps off stderr under each output format, through the built namzu. */
describe.runIf(process.platform !== 'win32')('-q on a headless run', () => {
	// Real CLI processes, each booting the whole graph: slow on a busy runner, never a race.
	const slow = { timeout: 180_000 }

	it('has the built CLI to run', () => {
		expect(existsSync(BIN), `${BIN} is missing: run \`pnpm --filter @namzu/cli build\``).toBe(true)
	})

	it.each(['text', 'json'])(
		'-q keeps info lines off stderr with --output-format %s',
		slow,
		async (kind) => {
			const loud = await run([], ['--output-format', kind])
			expect(loud.code).toBe(0)
			// The control: without -q the status lines are there.
			expect(infoLines(loud.stderr).length).toBeGreaterThan(0)
			const quiet = await run(['-q'], ['--output-format', kind])
			expect(quiet.code).toBe(0)
			expect(infoLines(quiet.stderr)).toEqual([])
			expect(quiet.stdout).toContain(ANSWER)
		},
	)

	it('-q keeps info lines off stderr with the default output', slow, async () => {
		const quiet = await run(['-q'], [])
		expect(infoLines(quiet.stderr)).toEqual([])
		expect(quiet.stdout).toContain(ANSWER)
	})
})
