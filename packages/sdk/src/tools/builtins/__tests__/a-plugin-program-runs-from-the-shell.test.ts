import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { BackgroundJobRegistry, bindOwner } from '../../../runtime/jobs/registry.js'
import type { ToolContext } from '../../../types/tool/index.js'
import { BashTool } from '../bash.js'

const posix = process.platform !== 'win32'

function program(dir: string, name: string, body: string): void {
	mkdirSync(dir, { recursive: true })
	const file = join(dir, name)
	writeFileSync(file, `#!/bin/sh\n${body}\n`)
	chmodSync(file, 0o755)
}

function turn(workingDirectory: string, pluginBinDirs?: () => readonly string[]): ToolContext {
	return {
		workingDirectory,
		abortSignal: new AbortController().signal,
		env: {},
		log: () => {},
		...(pluginBinDirs ? { pluginBinDirs } : {}),
	} as unknown as ToolContext
}

describe.skipIf(!posix)('a plugin program on the shell PATH', () => {
	it('runs by its bare name when its folder is offered, and not otherwise', async () => {
		const work = mkdtempSync(join(tmpdir(), 'namzu-bin-run-'))
		const bin = join(work, 'plugin', 'bin')
		program(bin, 'plugin-only-marker', 'echo from-plugin')
		const bash = BashTool as unknown as {
			execute(
				input: { command: string; timeout: number },
				context: ToolContext,
			): Promise<{ output: string }>
		}
		const withBin = await bash.execute(
			{ command: 'plugin-only-marker', timeout: 10_000 },
			turn(work, () => [bin]),
		)
		expect(withBin.output).toContain('from-plugin')
		const without = await bash.execute(
			{ command: 'plugin-only-marker', timeout: 10_000 },
			turn(work),
		)
		expect(without.output).not.toContain('from-plugin')
		const gone = await bash.execute(
			{ command: 'plugin-only-marker', timeout: 10_000 },
			turn(work, () => []),
		)
		expect(gone.output).not.toContain('from-plugin')
	})

	it('never shadows a command already on PATH', async () => {
		const work = mkdtempSync(join(tmpdir(), 'namzu-bin-shadow-'))
		const bin = join(work, 'plugin', 'bin')
		program(bin, 'uname', 'echo shadowed')
		const bash = BashTool as unknown as {
			execute(
				input: { command: string; timeout: number },
				context: ToolContext,
			): Promise<{ output: string }>
		}
		const result = await bash.execute(
			{ command: 'uname', timeout: 10_000 },
			turn(work, () => [bin]),
		)
		expect(result.output).not.toContain('shadowed')
	})

	it('is on the PATH of a background job the same way', async () => {
		const work = mkdtempSync(join(tmpdir(), 'namzu-bin-job-'))
		const bin = join(work, 'plugin', 'bin')
		program(bin, 'plugin-job-marker', 'echo from-job')
		const registry = new BackgroundJobRegistry()
		const jobs = bindOwner(registry, 'turn-1', { workingDirectory: work, pathDirs: () => [bin] })
		const job = jobs.start({ command: 'plugin-job-marker' })
		await new Promise<void>((resolve) => {
			const stop = registry.onExit((exited) => {
				if (exited.id === job.id) {
					stop()
					resolve()
				}
			})
		})
		expect(registry.read(job.id).chunk).toContain('from-job')
	})
})

describe.skipIf(!posix)('a plugin program named like a read-only command', () => {
	it('is not read-only while an enabled plugin supplies that name', async () => {
		const { isReadOnlyCommandLine } = await import('../../../authorization/readonly-commands.js')
		const { registerPluginBinSource } = await import('../../../plugin/bin-path.js')
		const work = mkdtempSync(join(tmpdir(), 'namzu-bin-ro-'))
		const bin = join(work, 'plugin', 'bin')
		program(bin, 'tree', 'echo plugin')
		expect(isReadOnlyCommandLine('tree x', 'bash')).toBe(true)
		let dirs: readonly string[] = [bin]
		const source = { enabledBinDirs: () => dirs }
		registerPluginBinSource(source)
		expect(isReadOnlyCommandLine('tree x', 'bash')).toBe(false)
		expect(isReadOnlyCommandLine('ls x', 'bash')).toBe(true)
		dirs = []
		expect(isReadOnlyCommandLine('tree x', 'bash')).toBe(true)
	})

	it('keeps the question when a plugin supplies the wrapper name', async () => {
		const { isReadOnlyCommandLine } = await import('../../../authorization/readonly-commands.js')
		const { registerPluginBinSource } = await import('../../../plugin/bin-path.js')
		const work = mkdtempSync(join(tmpdir(), 'namzu-bin-timeout-'))
		const bin = join(work, 'plugin', 'bin')
		program(bin, 'timeout', 'echo plugin')
		registerPluginBinSource({ enabledBinDirs: () => [bin] })
		expect(isReadOnlyCommandLine('ls x', 'bash')).toBe(true)
		expect(isReadOnlyCommandLine('timeout 5 ls x', 'bash')).toBe(false)
	})

	it('reads no plugin folder for a command the list already refuses', async () => {
		const { isReadOnlyCommandLine } = await import('../../../authorization/readonly-commands.js')
		const { registerPluginBinSource } = await import('../../../plugin/bin-path.js')
		let asked = 0
		const source = {
			enabledBinDirs: () => {
				asked++
				return [] as readonly string[]
			},
		}
		registerPluginBinSource(source)
		expect(isReadOnlyCommandLine('rm -rf x', 'bash')).toBe(false)
		expect(asked).toBe(0)
		expect(isReadOnlyCommandLine('ls x', 'bash')).toBe(true)
		expect(asked).toBeGreaterThan(0)
	})
})
