import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

import { ANSWER, BIN, run } from '../../__fixtures__/exec-output-run.js'

/** --format yaml on a headless run carries the same result object --format json does, through the built namzu. */
describe.runIf(process.platform !== 'win32')(
	'--format yaml on a headless run carries the same result object --format json does, through the built namzu.',
	() => {
		// Real CLI processes, each booting the whole graph: slow on a busy runner, never a race.
		const slow = { timeout: 180_000 }

		it('has the built CLI to run', () => {
			expect(existsSync(BIN), `${BIN} is missing: run \`pnpm --filter @namzu/cli build\``).toBe(
				true,
			)
		})

		it('prints the structured result, as --format json does', slow, async () => {
			const asJson = await run(['--format', 'json'], [])
			const asYaml = await run(['--format', 'yaml'], [])
			expect(asJson.code).toBe(0)
			expect(asYaml.code).toBe(0)
			const fromJson = JSON.parse(asJson.stdout) as Record<string, unknown>
			const fromYaml = parseYaml(asYaml.stdout) as Record<string, unknown>
			expect(fromYaml.text).toBe(ANSWER)
			expect(fromYaml.subtype).toBe('success')
			expect(Object.keys(fromYaml).sort()).toEqual(Object.keys(fromJson).sort())
		})
	},
)
