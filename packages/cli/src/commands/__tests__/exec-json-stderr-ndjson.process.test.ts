import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { BIN, lines, run } from '../../__fixtures__/exec-output-run.js'

/** exec --json writes nothing but NDJSON on stderr, from the first record, through the built namzu. */
describe.runIf(process.platform !== 'win32')(
	'exec --json writes nothing but NDJSON on stderr, from the first record, through the built namzu.',
	() => {
		// Real CLI processes, each booting the whole graph: slow on a busy runner, never a race.
		const slow = { timeout: 180_000 }

		it('has the built CLI to run', () => {
			expect(existsSync(BIN), `${BIN} is missing: run \`pnpm --filter @namzu/cli build\``).toBe(
				true,
			)
		})

		it('writes only NDJSON on stderr, from the first record', slow, async () => {
			const ran = await run([], ['--json'])
			expect(ran.code).toBe(0)
			const written = lines(ran.stderr)
			expect(written.length).toBeGreaterThan(0)
			for (const line of written) expect(() => JSON.parse(line), line).not.toThrow()
			// The start-up records are among them, now as JSON.
			expect(ran.stderr).toContain('namzu starting')
			for (const line of lines(ran.stdout)) expect(() => JSON.parse(line), line).not.toThrow()
		})
	},
)
