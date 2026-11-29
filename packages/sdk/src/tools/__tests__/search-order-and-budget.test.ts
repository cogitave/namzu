import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import type { ToolContext } from '../../types/tool/index.js'
import { GlobTool } from '../builtins/glob.js'
import { GrepTool } from '../builtins/grep.js'

const dirs: string[] = []
afterEach(() => {
	for (const dir of dirs.splice(0)) removeTempDir(dir)
	vi.unstubAllEnvs()
	vi.resetModules()
})

function workspace(files: Record<string, { body?: string; mtime?: number }>) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-search-order-')))
	dirs.push(dir)
	for (const [name, { body = 'needle\n', mtime }] of Object.entries(files)) {
		mkdirSync(join(dir, name, '..'), { recursive: true })
		writeFileSync(join(dir, name), body)
		if (mtime !== undefined) utimesSync(join(dir, name), mtime, mtime)
	}
	return { dir, context: { workingDirectory: dir, env: {} } as unknown as ToolContext }
}

describe('glob lists the newest files first', () => {
	it('orders matches by modification time, ties by path', async () => {
		const { context } = workspace({
			'a-old.ts': { mtime: 1_000 },
			'b-new.ts': { mtime: 3_000 },
			'c-mid.ts': { mtime: 2_000 },
			'd-mid.ts': { mtime: 2_000 },
		})
		const result = await GlobTool.execute({ pattern: '*.ts' }, context)
		expect(result.output.split('\n')).toEqual(['b-new.ts', 'c-mid.ts', 'd-mid.ts', 'a-old.ts'])
		expect(result.data).toMatchObject({ count: 4, total: 4, truncated: false })
	})

	it('keeps the newest 500 of a larger set and says how many matched', async () => {
		const files: Record<string, { mtime: number }> = {}
		// The file with the highest name is the oldest, so a walk-order cap would drop the new ones.
		for (let i = 0; i < 520; i++) files[`f${String(i).padStart(3, '0')}.ts`] = { mtime: 10_000 - i }
		const { context } = workspace(files)
		const result = await GlobTool.execute({ pattern: '*.ts' }, context)
		const lines = result.output.split('\n')
		expect(lines[0]).toBe('f000.ts')
		expect(lines[499]).toBe('f499.ts')
		expect(lines).not.toContain('f519.ts')
		expect(lines[500]).toContain('Showing the 500 newest matching files of 520 that matched')
		expect(result.data).toMatchObject({ count: 500, total: 520, truncated: true })
		expect(result.facts).toMatchObject({ limited: true })
	})

	it('says the order in its description', () => {
		expect(GlobTool.description).toContain('newest modification first')
	})
})

describe('grep content and count rows are ordered by path', () => {
	const files = {
		'z.txt': { mtime: 3_000 },
		'a/b.txt': { mtime: 1_000 },
		'm.txt': { mtime: 2_000 },
	}
	it('content mode', async () => {
		const { context } = workspace(files)
		const parsed = GrepTool.inputSchema.parse({ pattern: 'needle', output_mode: 'content' })
		const result = await GrepTool.execute(parsed, context)
		expect(result.output.split('\n').slice(0, 3)).toEqual([
			'a/b.txt:1:needle',
			'm.txt:1:needle',
			'z.txt:1:needle',
		])
	})
	it('count mode', async () => {
		const { context } = workspace(files)
		const parsed = GrepTool.inputSchema.parse({ pattern: 'needle', output_mode: 'count' })
		const result = await GrepTool.execute(parsed, context)
		expect(result.output.split('\n').slice(0, 3)).toEqual(['a/b.txt:1', 'm.txt:1', 'z.txt:1'])
	})
	it('a later page continues the same order', async () => {
		const { context } = workspace(files)
		const parsed = GrepTool.inputSchema.parse({
			pattern: 'needle',
			output_mode: 'content',
			head_limit: 1,
			offset: 1,
		})
		const result = await GrepTool.execute(parsed, context)
		expect(result.output.split('\n')[0]).toBe('m.txt:1:needle')
	})
})

describe('the search timeout knob', () => {
	it('defaults to a 12 s budget and a 15 s tool deadline', async () => {
		const support = await import('../builtins/search-support.js')
		expect(support.SEARCH_BUDGET_MS).toBe(12_000)
		expect(support.SEARCH_TOOL_TIMEOUT_MS).toBe(15_000)
	})
	it('NAMZU_SEARCH_TIMEOUT_SECONDS sets both, and a bad value falls back', async () => {
		vi.stubEnv('NAMZU_SEARCH_TIMEOUT_SECONDS', '40')
		vi.resetModules()
		const glob = await import('../builtins/glob.js')
		const grep = await import('../builtins/grep.js')
		const support = await import('../builtins/search-support.js')
		expect(support.SEARCH_BUDGET_MS).toBe(40_000)
		expect(glob.GlobTool.timeoutMs).toBe(43_000)
		expect(grep.GrepTool.timeoutMs).toBe(43_000)
		vi.stubEnv('NAMZU_SEARCH_TIMEOUT_SECONDS', 'soon')
		vi.resetModules()
		expect((await import('../builtins/search-support.js')).SEARCH_BUDGET_MS).toBe(12_000)
	})
	it('a value past the timer limit falls back instead of overflowing', async () => {
		vi.stubEnv('NAMZU_SEARCH_TIMEOUT_SECONDS', '3000000')
		vi.resetModules()
		const support = await import('../builtins/search-support.js')
		expect(support.SEARCH_BUDGET_MS).toBe(12_000)
		expect(support.SEARCH_TOOL_TIMEOUT_MS).toBe(15_000)
		vi.stubEnv('NAMZU_SEARCH_TIMEOUT_SECONDS', '600')
		vi.resetModules()
		expect((await import('../builtins/search-support.js')).SEARCH_BUDGET_MS).toBe(600_000)
	})
	it('a spent budget ends a search on the fake clock', async () => {
		vi.useFakeTimers()
		try {
			const { openSearchBudget } = await import('../builtins/search-support.js')
			const budget = openSearchBudget(undefined, 5_000)
			vi.advanceTimersByTime(4_999)
			expect(budget.signal.aborted).toBe(false)
			vi.advanceTimersByTime(1)
			expect(budget.signal.aborted).toBe(true)
			expect(budget.expired()).toBe(true)
		} finally {
			vi.useRealTimers()
		}
	})
})
