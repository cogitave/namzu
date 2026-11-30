import { randomBytes } from 'node:crypto'

/**
 * Cell-level changes to the text of a notebook, kept apart from the tool so
 * they are plain input to output: a body in, a body out, or a plain refusal.
 *
 * What a change leaves alone is the point. Every key it does not name keeps its
 * place and value, the notebook's indentation, line endings, byte-order mark
 * and final newline come back as they were, and the ids of the other cells do
 * not change. A cell is touched only where the change says so.
 */

export type NotebookEditMode = 'replace' | 'insert' | 'delete'
export type NotebookCellType = 'code' | 'markdown'

export interface NotebookCellEdit {
	readonly cellId?: string | undefined
	readonly newSource?: string | undefined
	readonly cellType?: NotebookCellType | undefined
	readonly editMode: NotebookEditMode
}

export type NotebookEditOutcome =
	| {
			readonly ok: true
			readonly content: string
			/** The id the cell has, when it has one: a new cell's fresh id, or the id that was named. */
			readonly cellId: string | undefined
			readonly cellType: string
			readonly oldSource: string | undefined
			readonly editMode: NotebookEditMode
	  }
	| { readonly ok: false; readonly error: string }

type Json = Record<string, unknown>

function isRecord(value: unknown): value is Json {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sourceText(source: unknown): string {
	if (typeof source === 'string') return source
	if (Array.isArray(source)) return source.filter((s) => typeof s === 'string').join('')
	return ''
}

/** The lines a notebook stores for a body: each keeps its newline, and an empty body is no lines. */
function sourceLines(text: string): string[] {
	if (text === '') return []
	return text.split(/(?<=\n)/u)
}

function indentOf(body: string): string {
	return /^\{\r?\n([ \t]+)"/u.exec(body)?.[1] ?? ' '
}

/** A fresh cell id: eight lower-case hex digits, never one already in the notebook. */
function freshId(taken: ReadonlySet<string>): string {
	for (;;) {
		const id = randomBytes(4).toString('hex')
		if (!taken.has(id)) return id
	}
}

/** Where a cell is, by its id or by the `cell-N` name a read gives a cell that has no id. */
function locate(cells: readonly Json[], cellId: string): number | string {
	const byId = cells.findIndex((cell) => cell.id === cellId)
	if (byId >= 0) return byId
	const named = /^cell-(\d+)$/u.exec(cellId)?.[1]
	if (named === undefined) return `Cell with ID "${cellId}" not found in notebook.`
	const index = Number.parseInt(named, 10)
	if (cells[index] === undefined) return `Cell with index ${index} does not exist in notebook.`
	return index
}

const HAS_ATTACHMENTS_TO_CODE =
	'The notebook was not changed: this cell has attachments (such as pasted images), and a code cell cannot hold attachments. To add code after this cell, use edit_mode "insert" with cell_type "code" and the same cell_id. To edit this cell\'s text, leave out cell_type and keep any `attachment:` links in new_source. Deleting this cell loses the attachments, so do that only if the user agrees.'

export function applyNotebookEdit(body: string, edit: NotebookCellEdit): NotebookEditOutcome {
	const bom = body.startsWith('\uFEFF') ? '\uFEFF' : ''
	const text = bom ? body.slice(1) : body
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch (error) {
		return {
			ok: false,
			error: `The notebook is not valid JSON (${error instanceof Error ? error.message : String(error)}). It was not changed.`,
		}
	}
	// A rewrite goes through JSON.parse and JSON.stringify. Two things it cannot
	// give back as they were: an indent over ten characters (cut to ten, so every
	// line changes) and an integer beyond 2^53 (rounded, so a value changes).
	// Refuse and leave the file alone rather than damage cells the call did not name.
	if ((indentOf(text) ?? '').length > 10 || /[:[,]\s*-?\d{16,}(?![\d.eE])/u.test(text)) {
		return {
			ok: false,
			error:
				'The notebook was not changed: it uses an indent wider than ten characters or holds an integer too large to rewrite exactly, so saving it would alter parts the edit does not name. Use `edit` for this file.',
		}
	}
	if (!isRecord(parsed)) {
		return { ok: false, error: 'The notebook is not a valid Jupyter notebook. It was not changed.' }
	}
	const nbformat = parsed.nbformat
	if (typeof nbformat !== 'number' || nbformat < 4) {
		return {
			ok: false,
			error:
				'Only notebooks in format 4 or later have a top-level "cells" list that this tool changes. It was not changed.',
		}
	}
	if (!Array.isArray(parsed.cells) || !parsed.cells.every(isRecord)) {
		return {
			ok: false,
			error:
				'The notebook is not a valid Jupyter notebook (top-level "cells" must be a list of cell objects). It was not changed.',
		}
	}
	const cells = parsed.cells as Json[]
	const { editMode } = edit

	if (editMode !== 'insert' && edit.cellId === undefined) {
		return { ok: false, error: 'Cell ID must be specified when not inserting a new cell.' }
	}
	if (editMode === 'insert' && edit.cellType === undefined) {
		return { ok: false, error: 'Cell type is required when using edit_mode "insert".' }
	}
	if (editMode !== 'delete' && edit.newSource === undefined) {
		return { ok: false, error: `new_source is required when edit_mode is "${editMode}".` }
	}

	let at = 0
	if (edit.cellId !== undefined) {
		const found = locate(cells, edit.cellId)
		if (typeof found === 'string') return { ok: false, error: found }
		at = found
	}

	const minor = typeof parsed.nbformat_minor === 'number' ? parsed.nbformat_minor : 0
	const givesIds = nbformat > 4 || minor >= 5
	let cellId: string | undefined = edit.cellId
	let cellType: string
	let oldSource: string | undefined

	if (editMode === 'delete') {
		const cell = cells[at] as Json
		cellType = typeof cell.cell_type === 'string' ? cell.cell_type : 'code'
		oldSource = sourceText(cell.source)
		cells.splice(at, 1)
	} else if (editMode === 'insert') {
		const type = edit.cellType as NotebookCellType
		cellType = type
		cellId = undefined
		const cell: Json = { cell_type: type }
		if (givesIds) {
			cellId = freshId(new Set(cells.flatMap((c) => (typeof c.id === 'string' ? [c.id] : []))))
			cell.id = cellId
		}
		cell.metadata = {}
		if (type === 'code') {
			cell.execution_count = null
			cell.outputs = []
		}
		cell.source = sourceLines(edit.newSource as string)
		cells.splice(edit.cellId === undefined ? 0 : at + 1, 0, cell)
	} else {
		const cell = cells[at] as Json
		const had = typeof cell.cell_type === 'string' ? cell.cell_type : 'code'
		const next = edit.cellType ?? had
		if (next === 'code' && had !== 'code' && isRecord(cell.attachments)) {
			if (Object.keys(cell.attachments).length > 0) {
				return { ok: false, error: HAS_ATTACHMENTS_TO_CODE }
			}
		}
		oldSource = sourceText(cell.source)
		cell.source = sourceLines(edit.newSource as string)
		cell.cell_type = next
		cellType = next
		if (next === 'code') {
			// What the cell printed belongs to the code it ran, which is gone.
			cell.execution_count = null
			cell.outputs = []
			cell.attachments = undefined
		} else {
			cell.execution_count = undefined
			cell.outputs = undefined
		}
	}

	const eol = text.includes('\r\n') ? '\r\n' : '\n'
	let out = JSON.stringify(parsed, null, indentOf(text))
	if (text.endsWith('\n')) out += '\n'
	if (eol === '\r\n') out = out.replace(/\r?\n/gu, '\r\n')
	return { ok: true, content: bom + out, cellId, cellType, oldSource, editMode }
}
