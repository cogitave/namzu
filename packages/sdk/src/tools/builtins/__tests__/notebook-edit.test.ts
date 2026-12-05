import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ACCEPT_EDITS_TOOLS } from '../../../runtime/query/review-policy.js'
import type { Sandbox } from '../../../types/sandbox/index.js'
import type { ToolContext } from '../../../types/tool/index.js'
import { createFileReadTracker } from '../../file-read-tracker.js'
import { getNotebookTools } from '../index.js'
import { applyNotebookEdit } from '../notebook-cells.js'
import { NotebookEditTool } from '../notebook-edit.js'
import { notebookRefusal } from '../notebook-guard.js'
import { ReadFileTool } from '../read-file.js'

function ctx(workingDirectory: string, withTracker = true, sandbox?: Sandbox): ToolContext {
	return {
		sessionId: '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b' as ToolContext['sessionId'],
		turnId: '4adf3fdd-2823-4640-be0a-5d21fe28b6d2' as ToolContext['turnId'],
		workingDirectory,
		abortSignal: new AbortController().signal,
		env: {},
		log: () => {},
		...(withTracker ? { fileReadTracker: createFileReadTracker() } : {}),
		...(sandbox ? { sandbox } : {}),
	}
}

function nb(extra: Record<string, unknown> = {}) {
	return {
		cells: [
			{
				cell_type: 'markdown',
				id: 'intro',
				metadata: { tags: ['keep'] },
				source: ['# Title\n', 'text'],
			},
			{
				cell_type: 'code',
				id: 'calc',
				metadata: {},
				execution_count: 3,
				outputs: [{ output_type: 'stream', name: 'stdout', text: ['2\n'] }],
				source: ['print(1 + 1)'],
			},
			{
				cell_type: 'code',
				id: 'last',
				metadata: {},
				execution_count: null,
				outputs: [],
				source: [],
			},
		],
		metadata: { kernelspec: { name: 'python3' } },
		nbformat: 4,
		nbformat_minor: 5,
		...extra,
	}
}

function scratch(body: string): { dir: string; path: string } {
	const dir = mkdtempSync(join(tmpdir(), 'nb-edit-'))
	const path = join(dir, 'a.ipynb')
	writeFileSync(path, body)
	return { dir, path }
}

const BODY = `${JSON.stringify(nb(), null, 1)}\n`

async function read(path: string, context: ToolContext) {
	const result = await ReadFileTool.execute({ path }, context)
	expect(result.success).toBe(true)
}

const parse = (path: string) => JSON.parse(readFileSync(path, 'utf-8'))

describe('notebook_edit', () => {
	it('is one of the built-in tools, in the edit family', () => {
		const tool = getNotebookTools().find((t) => t.name === 'notebook_edit')
		expect(tool?.pathArgument).toBe('notebook_path')
		expect(ACCEPT_EDITS_TOOLS.has('notebook_edit')).toBe(true)
	})

	it('reads and guards a notebook saved with a byte-order mark', async () => {
		const { dir, path } = scratch(`\uFEFF${BODY}`)
		const result = await ReadFileTool.execute({ path }, ctx(dir))
		expect(result.success).toBe(true)
		expect(result.output).toContain('<cell id="calc">')
		expect(notebookRefusal(path, `\uFEFF${BODY}`)).toBeUndefined()
	})

	it('replaces a cell, clears what a code cell printed, and leaves the rest byte for byte', async () => {
		const { dir, path } = scratch(BODY)
		const context = ctx(dir)
		await read(path, context)
		const result = await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'calc', new_source: 'x = 2\nprint(x)' },
			context,
		)
		expect(result.success).toBe(true)
		expect(result.output).toContain('Updated cell calc')
		const after = parse(path)
		expect(after.cells[1]).toEqual({
			cell_type: 'code',
			id: 'calc',
			metadata: {},
			execution_count: null,
			outputs: [],
			source: ['x = 2\n', 'print(x)'],
		})
		// every other cell, the metadata and the format are untouched
		expect(after.cells[0]).toEqual(nb().cells[0])
		expect(after.cells[2]).toEqual(nb().cells[2])
		expect(after.metadata).toEqual(nb().metadata)
		expect(after.nbformat_minor).toBe(5)
		// same indentation and final newline as the file had
		expect(readFileSync(path, 'utf-8')).toBe(`${JSON.stringify(after, null, 1)}\n`)
	})

	it('keeps a byte-order mark, a missing final newline, two-space indent and CRLF', async () => {
		const original = `﻿${JSON.stringify(nb(), null, 2).replace(/\n/g, '\r\n')}`
		const { dir, path } = scratch(original)
		const context = ctx(dir)
		await read(path, context)
		const result = await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'intro', new_source: 'changed' },
			context,
		)
		expect(result.success).toBe(true)
		const text = readFileSync(path, 'utf-8')
		expect(text.startsWith('﻿{\r\n  "cells"')).toBe(true)
		expect(text.endsWith('\n')).toBe(false)
		expect(text.replace(/\r\n/g, '')).not.toContain('\n')
	})

	it('changes a replaced cell to another type and drops what only a code cell has', async () => {
		const { dir, path } = scratch(BODY)
		const context = ctx(dir)
		await read(path, context)
		await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'calc', new_source: '## now text', cell_type: 'markdown' },
			context,
		)
		const cell = parse(path).cells[1]
		expect(cell.cell_type).toBe('markdown')
		expect(cell).not.toHaveProperty('outputs')
		expect(cell).not.toHaveProperty('execution_count')
	})

	it('refuses to turn a cell with attachments into code', async () => {
		const body = nb()
		;(body.cells[0] as Record<string, unknown>).attachments = { 'a.png': { 'image/png': 'AAAA' } }
		const { dir, path } = scratch(`${JSON.stringify(body, null, 1)}\n`)
		const context = ctx(dir)
		await read(path, context)
		const result = await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'intro', new_source: 'x', cell_type: 'code' },
			context,
		)
		expect(result.success).toBe(false)
		expect(result.error).toContain('attachments')
		expect(readFileSync(path, 'utf-8')).toBe(`${JSON.stringify(body, null, 1)}\n`)
	})

	it('inserts a cell after the named one, with a new id that no cell has', async () => {
		const { dir, path } = scratch(BODY)
		const context = ctx(dir)
		await read(path, context)
		const result = await NotebookEditTool.execute(
			{
				notebook_path: path,
				cell_id: 'intro',
				new_source: 'import os',
				cell_type: 'code',
				edit_mode: 'insert',
			},
			context,
		)
		expect(result.success).toBe(true)
		const after = parse(path)
		expect(after.cells.map((c: { id: string }) => c.id).slice(0, 1)).toEqual(['intro'])
		const added = after.cells[1]
		expect(added.id).toMatch(/^[0-9a-f]{8}$/)
		expect(['intro', 'calc', 'last']).not.toContain(added.id)
		expect(added).toMatchObject({
			cell_type: 'code',
			source: ['import os'],
			execution_count: null,
			outputs: [],
			metadata: {},
		})
		expect(result.output).toContain(added.id)
		expect(after.cells).toHaveLength(4)
	})

	it('inserts at the top when no cell is named, and gives an older format no id', async () => {
		const { dir, path } = scratch(`${JSON.stringify(nb({ nbformat_minor: 2 }), null, 1)}\n`)
		const context = ctx(dir)
		await read(path, context)
		const result = await NotebookEditTool.execute(
			{ notebook_path: path, new_source: '# first', cell_type: 'markdown', edit_mode: 'insert' },
			context,
		)
		expect(result.success).toBe(true)
		const first = parse(path).cells[0]
		expect(first.cell_type).toBe('markdown')
		expect(first).not.toHaveProperty('id')
		expect(first).not.toHaveProperty('outputs')
	})

	it('deletes a cell and says which', async () => {
		const { dir, path } = scratch(BODY)
		const context = ctx(dir)
		await read(path, context)
		const result = await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'calc', edit_mode: 'delete' },
			context,
		)
		expect(result.success).toBe(true)
		expect(result.output).toContain('Deleted cell calc')
		expect(parse(path).cells.map((c: { id: string }) => c.id)).toEqual(['intro', 'last'])
	})

	it('finds a cell with no id by the cell-N name a read gives it', async () => {
		const body = nb()
		for (const cell of body.cells as Record<string, unknown>[]) cell.id = undefined
		const { dir, path } = scratch(`${JSON.stringify({ ...body, nbformat_minor: 2 }, null, 1)}\n`)
		const context = ctx(dir)
		await read(path, context)
		const result = await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'cell-1', new_source: 'y = 1' },
			context,
		)
		expect(result.success).toBe(true)
		expect(parse(path).cells[1].source).toEqual(['y = 1'])
	})

	it('refuses a cell id the notebook does not have, and changes nothing', async () => {
		const { dir, path } = scratch(BODY)
		const context = ctx(dir)
		await read(path, context)
		const result = await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'nope', new_source: 'x' },
			context,
		)
		expect(result.success).toBe(false)
		expect(result.error).toContain('Cell with ID "nope" not found')
		expect(readFileSync(path, 'utf-8')).toBe(BODY)
	})

	it('refuses a bad cell type, a missing cell type on insert and a missing id on replace', async () => {
		const { dir, path } = scratch(BODY)
		const context = ctx(dir)
		await read(path, context)
		const bad = await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'calc', new_source: 'x', cell_type: 'html' } as never,
			context,
		)
		expect(bad.success).toBe(false)
		const noType = await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'calc', new_source: 'x', edit_mode: 'insert' },
			context,
		)
		expect(noType.error).toContain('Cell type is required')
		const noId = await NotebookEditTool.execute({ notebook_path: path, new_source: 'x' }, context)
		expect(noId.error).toContain('Cell ID must be specified')
		expect(readFileSync(path, 'utf-8')).toBe(BODY)
	})

	it('refuses a notebook the conversation never read', async () => {
		const { dir, path } = scratch(BODY)
		const result = await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'calc', new_source: 'x' },
			ctx(dir),
		)
		expect(result.success).toBe(false)
		expect(result.error).toContain('has not been read')
		expect(readFileSync(path, 'utf-8')).toBe(BODY)
	})

	it('refuses a notebook that moved since it was read', async () => {
		const { dir, path } = scratch(BODY)
		const context = ctx(dir)
		await read(path, context)
		writeFileSync(path, `${JSON.stringify(nb({ metadata: { changed: true } }), null, 1)}\n`)
		const result = await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'calc', new_source: 'x' },
			context,
		)
		expect(result.success).toBe(false)
		expect(result.error).toContain('changed on disk after you read it')
		expect(parse(path).metadata).toEqual({ changed: true })
	})

	it('asks the same of a person before the dialog as it does when it runs', async () => {
		const { dir, path } = scratch(BODY)
		const context = ctx(dir)
		const early = await NotebookEditTool.refuseBeforeReview?.(
			{ notebook_path: path, cell_id: 'calc', new_source: 'x' },
			context,
		)
		expect(early?.error).toContain('has not been read')
		await read(path, context)
		expect(
			await NotebookEditTool.refuseBeforeReview?.(
				{ notebook_path: path, cell_id: 'calc', new_source: 'x' },
				context,
			),
		).toBeUndefined()
	})

	it('allows two edits in a row without a read between them', async () => {
		const { dir, path } = scratch(BODY)
		const context = ctx(dir)
		await read(path, context)
		for (const source of ['a', 'b']) {
			const result = await NotebookEditTool.execute(
				{ notebook_path: path, cell_id: 'calc', new_source: source },
				context,
			)
			expect(result.success).toBe(true)
		}
		expect(parse(path).cells[1].source).toEqual(['b'])
	})

	it('refuses a file that is not a notebook, and a broken or old-format notebook', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'nb-edit-'))
		writeFileSync(join(dir, 'a.txt'), 'x')
		const other = await NotebookEditTool.execute(
			{ notebook_path: join(dir, 'a.txt'), cell_id: 'a', new_source: 'x' },
			ctx(dir, false),
		)
		expect(other.error).toContain('.ipynb')
		const broken = scratch('{ not json')
		const bad = await NotebookEditTool.execute(
			{ notebook_path: broken.path, cell_id: 'a', new_source: 'x' },
			ctx(broken.dir, false),
		)
		expect(bad.error).toContain('not valid JSON')
		const old = scratch(JSON.stringify({ nbformat: 3, metadata: {}, worksheets: [] }))
		const third = await NotebookEditTool.execute(
			{ notebook_path: old.path, cell_id: 'a', new_source: 'x' },
			ctx(old.dir, false),
		)
		expect(third.error).toContain('format 4')
	})

	it('refuses a path outside the working folder', async () => {
		const { dir } = scratch(BODY)
		const elsewhere = scratch(BODY)
		const result = await NotebookEditTool.execute(
			{ notebook_path: elsewhere.path, cell_id: 'calc', new_source: 'x' },
			ctx(dir, false),
		)
		expect(result.success).toBe(false)
		expect(result.error).toContain('escapes the working directory')
		expect(readFileSync(elsewhere.path, 'utf-8')).toBe(BODY)
	})

	it('edits a notebook inside a sandbox through the sandbox, not the host', async () => {
		let body = Buffer.from(BODY)
		const sandbox = {
			readFile: async () => body,
			writeFile: async (_p: string, c: string) => {
				body = Buffer.from(c)
			},
		} as unknown as Sandbox
		const context = ctx('/work', true, sandbox)
		context.fileReadTracker?.recordRead('a.ipynb', BODY)
		const result = await NotebookEditTool.execute(
			{ notebook_path: 'a.ipynb', cell_id: 'calc', new_source: 'z' },
			context,
		)
		expect(result.success).toBe(true)
		expect(JSON.parse(body.toString()).cells[1].source).toEqual(['z'])
	})

	it('refuses a notebook that is not UTF-8 text and leaves its bytes as they were', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'nb-edit-'))
		const path = join(dir, 'a.ipynb')
		const original = Buffer.from(`\uFEFF${BODY}`, 'utf16le')
		writeFileSync(path, original)

		const result = await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'calc', new_source: 'z' },
			ctx(dir),
		)

		expect(result.success).toBe(false)
		expect(result.error).toContain(path)
		expect(result.error).toContain('not UTF-8')
		expect(result.error).toContain('`bash`')
		expect(readFileSync(path).equals(original)).toBe(true)
	})
})

describe('reading a notebook counts as reading it', () => {
	it('lets edit and write see the notebook as read', async () => {
		const { dir, path } = scratch(BODY)
		const context = ctx(dir)
		expect(context.fileReadTracker?.hasRead(path)).toBe(false)
		await read(path, context)
		expect(context.fileReadTracker?.hasRead(path)).toBe(true)
	})
})

describe('a notebook that cannot be rewritten exactly', () => {
	const edit = { cellId: 'intro', newSource: 'x', editMode: 'replace' } as const
	it('is refused when its indent is wider than JSON.stringify keeps', () => {
		const body = JSON.stringify(nb(), null, 10).replace(/^( +)/gmu, '$1  ')
		const outcome = applyNotebookEdit(body, edit)
		expect(outcome.ok).toBe(false)
	})
	it('is refused when it holds an integer beyond 2^53', () => {
		const body = JSON.stringify(nb(), null, 1).replace(
			'"python3"',
			'"python3", "n": 12345678901234567890',
		)
		expect(applyNotebookEdit(body, edit).ok).toBe(false)
	})
	it('keeps a three-space indent', () => {
		const body = JSON.stringify(nb(), null, 3)
		const outcome = applyNotebookEdit(body, edit)
		expect(outcome.ok).toBe(true)
		if (outcome.ok) expect(outcome.content.split('\n')[1]?.startsWith('   "')).toBe(true)
	})
})
