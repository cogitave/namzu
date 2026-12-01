import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDir } from '../../../__fixtures__/temp-dir.js'
import type { ToolContext } from '../../../types/tool/index.js'
import { BashTool } from '../bash.js'

/**
 * A command that colours its output through a pipe: the model reads the
 * command's raw output, codes included, and so does the live line; a host
 * decides what to draw.
 */

const dirs: string[] = []
afterEach(() => {
	for (const dir of dirs) removeTempDir(dir)
	dirs.length = 0
})

describe('a command that prints colour codes', () => {
	it('gives the model, the live line and the facts the raw output', async () => {
		const workingDirectory = mkdtempSync(join(tmpdir(), 'namzu-bash-escapes-'))
		dirs.push(workingDirectory)
		const reports: string[] = []
		const context = {
			workingDirectory,
			report: (message: string) => reports.push(message),
		} as unknown as ToolContext
		const parsed = BashTool.inputSchema.parse({
			command: "printf '\\033[32mgreen\\033[0m\\n'",
			timeout: 20_000,
		})
		const result = await BashTool.execute(parsed as never, context)
		expect(result.output).toBe('STDOUT:\n\u001b[32mgreen\u001b[0m\n')
		expect(result.facts).toMatchObject({ stdout: { head: '\u001b[32mgreen\u001b[0m' } })
		expect(reports).toContain('\u001b[32mgreen\u001b[0m')
	})
})
