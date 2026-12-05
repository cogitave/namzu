import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import type { ToolContext, ToolResult } from '../../types/tool/index.js'
import type { ToolFacts } from '../../types/tool/presentation.js'
import { defineTool } from '../defineTool.js'
import { resolveWithinAnyReal, toolRoots } from '../paths.js'
import { atomicWriteFile } from './atomic-write-file.js'
import { clip } from './classifier-input.js'
import { CURRENT_ON_DISK, movedSinceRead, staleFileError } from './content-fingerprint.js'
import { withFileMutationLock } from './file-mutation-lock.js'
import { lineDiff } from './line-diff.js'
import { applyNotebookEdit } from './notebook-cells.js'
import { isNotebookPath, notebookRefusal } from './notebook-guard.js'
import { NOTEBOOK_MAX_BYTES } from './read-media.js'
import { decodeUtf8ForEdit } from './utf8-file.js'

const inputSchema = z
	.object({
		notebook_path: z
			.string()
			.min(1)
			.refine((value) => value.trim().length > 0, 'notebook_path must not be empty.')
			.describe('The path of the Jupyter notebook (.ipynb) to edit.'),
		cell_id: z
			.string()
			.optional()
			.describe(
				'The ID of the cell to edit. When inserting, the new cell goes after the cell with this ID, or at the beginning when it is not given.',
			),
		new_source: z
			.string()
			.optional()
			.describe('The new source for the cell. Not needed to delete.'),
		cell_type: z
			.enum(['code', 'markdown'])
			.optional()
			.describe(
				'The type of the cell (code or markdown). When left out, a replaced cell keeps its type. Required when inserting.',
			),
		edit_mode: z
			.enum(['replace', 'insert', 'delete'])
			.optional()
			.describe('The kind of edit (replace, insert or delete). Defaults to replace.'),
	})
	.strict()

type NotebookEditInput = z.infer<typeof inputSchema>

const modelInputSchema: Record<string, unknown> = {
	type: 'object',
	properties: {
		notebook_path: {
			type: 'string',
			description: 'The path of the Jupyter notebook (.ipynb) to edit.',
		},
		cell_id: {
			type: 'string',
			description:
				'The ID of the cell to edit. When inserting, the new cell goes after the cell with this ID, or at the beginning when it is not given.',
		},
		new_source: {
			type: 'string',
			description: 'The new source for the cell. Not needed to delete.',
		},
		cell_type: {
			type: 'string',
			enum: ['code', 'markdown'],
			description:
				'The type of the cell (code or markdown). When left out, a replaced cell keeps its type. Required when inserting.',
		},
		edit_mode: {
			type: 'string',
			enum: ['replace', 'insert', 'delete'],
			description: 'The kind of edit (replace, insert or delete). Defaults to replace.',
		},
	},
	required: ['notebook_path'],
	additionalProperties: false,
}

const SHAPES =
	'Replace: {"notebook_path":"a.ipynb","cell_id":"<id>","new_source":"print(1)"}. Insert after a cell: {"notebook_path":"a.ipynb","cell_id":"<id>","new_source":"# Title","cell_type":"markdown","edit_mode":"insert"} (leave out cell_id to insert at the top; cell_type is required). Delete: {"notebook_path":"a.ipynb","cell_id":"<id>","edit_mode":"delete"}.'

type Failure = { success: false; output: ''; error: string; facts?: ToolFacts }

function failure(error: string, facts?: ToolFacts): Failure {
	return { success: false, output: '', error, ...(facts ? { facts } : {}) }
}

/** Why the notebook cannot be edited from what the session has read, or `undefined` when it can. */
function freshnessProblem(context: ToolContext, key: string, current: string): Failure | undefined {
	const tracker = context.fileReadTracker
	if (!tracker) return undefined
	if (!tracker.hasRead(key)) {
		return failure(
			`${key} has not been read in this conversation, so no cell was changed. Read the notebook with the \`read\` tool (it shows each cell with its id), then call \`notebook_edit\` again.`,
			{ kind: 'failure', reason: 'not_read', subject: key },
		)
	}
	if (movedSinceRead(tracker, key, current)) {
		tracker.recordDriftObserved?.(key)
		return failure(staleFileError(key), {
			kind: 'failure',
			reason: 'changed_on_disk',
			subject: key,
		})
	}
	return undefined
}

function record(context: ToolContext, key: string, content: string): void {
	const tracker = context.fileReadTracker
	if (!tracker) return
	if (tracker.recordEdit && context.toolUseId) {
		tracker.recordEdit(key, content, context.toolUseId)
		return
	}
	tracker.recordRead(key, content)
}

type HostRead =
	| { readonly ok: true; readonly text: string | undefined }
	| { readonly ok: false; readonly error: string }

async function readHost(path: string): Promise<HostRead> {
	let bytes: Buffer
	try {
		bytes = await readFile(path)
	} catch (error) {
		const code = (error as { code?: unknown } | null)?.code
		if (code === 'ENOENT') return { ok: true, text: undefined }
		throw error
	}
	const decoded = decodeUtf8ForEdit(bytes, path)
	if (!decoded.ok) return { ok: false, error: decoded.error }
	return { ok: true, text: decoded.text }
}

/**
 * What can be refused before a person is asked: arguments that cannot work, a
 * notebook the session never read, one that moved since it was read. The text
 * is the one `execute` gives.
 */
async function refuseBeforeReview(
	input: NotebookEditInput,
	context: ToolContext,
): Promise<{ readonly error: string; readonly facts?: ToolFacts } | undefined> {
	const parsed = inputSchema.safeParse(input)
	if (!parsed.success) return undefined
	const path = parsed.data.notebook_path
	if (!isNotebookPath(path)) return { error: NOT_A_NOTEBOOK }
	if (context.sandbox) return undefined
	let key: string
	let current: string | undefined
	try {
		key = await resolveWithinAnyReal(toolRoots(context), path)
		const read = await readHost(key)
		if (!read.ok) return { error: read.error }
		current = read.text
	} catch {
		return undefined
	}
	if (current === undefined) return undefined
	const problem = freshnessProblem(context, key, current)
	return problem
		? { error: problem.error, ...(problem.facts ? { facts: problem.facts } : {}) }
		: undefined
}

const NOT_A_NOTEBOOK =
	'notebook_path must name a Jupyter notebook (a .ipynb file). To change any other file use `edit`.'

export const NotebookEditTool = defineTool({
	name: 'notebook_edit',
	description:
		'Replaces, inserts or deletes a single cell in a Jupyter notebook (.ipynb file). Everything else in the notebook (other cells, metadata, format) is kept as it was (the file is saved as JSON with the indent it had, so number spellings such as `1.0` may become `1`; a notebook that cannot be rewritten exactly is refused).\n\nUsage:\n- You must use the `read` tool on the notebook in this conversation before editing; this tool fails otherwise, and also when the notebook changed on disk since you read it.\n- `cell_id` is the `id` shown in the `<cell id="...">` rows of the `read` output. It is required for `replace` and `delete`.\n- `edit_mode` defaults to `replace`, which sets the cell\'s source (and clears the output and run count of a code cell, which belonged to the old code). `insert` adds a new cell after the cell with the given `cell_id`, or at the beginning of the notebook when `cell_id` is left out; `cell_type` is required when inserting. `delete` removes the cell.\n- A notebook change that is not a single cell (the notebook\'s metadata, several cells at once) is a job for `edit`; use this tool for cell text.',
	inputSchema,
	modelInputSchema,
	enforceModelInput: true,
	validationErrorHint: SHAPES,
	malformedInputHint: `${SHAPES} Inside new_source, a newline is \\n and a quote is \\".`,
	category: 'filesystem',
	// Declared so a path outside the turn's roots is reviewed before the call
	// runs. See `ToolDefinition.pathArgument`.
	pathArgument: 'notebook_path',
	refuseBeforeReview,
	classifierInput: (input: NotebookEditInput) =>
		clip(
			`${input.notebook_path}: ${input.edit_mode ?? 'replace'} cell ${input.cell_id ?? '(start)'}${input.new_source !== undefined ? `, ${input.new_source.length} characters` : ''}`,
			500,
		),
	permissions: ['file_write'],
	readOnly: false,
	destructive: false,
	concurrencySafe: false,

	presentCall(input: NotebookEditInput) {
		return { kind: 'generic' as const, label: input.notebook_path }
	},

	presentResult(_input: NotebookEditInput, result: ToolResult) {
		return { kind: 'generic' as const, label: result.output?.split('\n')[0] ?? '' }
	},

	async execute(input: NotebookEditInput, context) {
		const parsed = inputSchema.safeParse(input)
		if (!parsed.success) {
			return failure(
				`Invalid notebook_edit input: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
			)
		}
		const valid = parsed.data
		if (!isNotebookPath(valid.notebook_path)) return failure(NOT_A_NOTEBOOK)
		const edit = {
			cellId: valid.cell_id,
			newSource: valid.new_source,
			cellType: valid.cell_type,
			editMode: valid.edit_mode ?? 'replace',
		} as const

		const hostPath = context.sandbox
			? undefined
			: await resolveWithinAnyReal(toolRoots(context), valid.notebook_path)
		const key = hostPath ?? valid.notebook_path
		const lockKey = context.sandbox ? `sandbox:${key}` : `local:${key}`

		return withFileMutationLock(lockKey, async () => {
			let before: string | undefined
			if (context.sandbox) {
				let buffer: Buffer | undefined
				try {
					buffer = await context.sandbox.readFile(key)
				} catch {
					buffer = undefined
				}
				if (buffer !== undefined) {
					const decoded = decodeUtf8ForEdit(buffer, key)
					if (!decoded.ok) return failure(decoded.error)
					before = decoded.text
				}
			} else {
				const read = await readHost(key)
				if (!read.ok) return failure(read.error)
				before = read.text
			}
			if (before === undefined) return failure(`Notebook file does not exist: ${key}.`)
			if (Buffer.byteLength(before) > NOTEBOOK_MAX_BYTES) {
				return failure(
					`${key} is larger than this tool reads. Change it with \`edit\` or a shell command. The file was not changed.`,
				)
			}
			const stale = freshnessProblem(context, key, before)
			if (stale) return stale

			const outcome = applyNotebookEdit(before, edit)
			if (!outcome.ok) return failure(outcome.error)
			// The same check `edit` and `write` make: whatever was done, the file must still open.
			const refusal = notebookRefusal(key, outcome.content, before)
			if (refusal) return failure(refusal)
			if (Buffer.byteLength(outcome.content) > NOTEBOOK_MAX_BYTES) {
				return failure(
					'The updated notebook would be larger than this tool can read. The file was not changed.',
				)
			}

			if (context.sandbox) await context.sandbox.writeFile(key, outcome.content)
			else await atomicWriteFile(key, outcome.content)
			record(context, key, outcome.content)

			const diff = lineDiff(before, outcome.content)
			const named = outcome.cellId ? `cell ${outcome.cellId}` : 'a new cell'
			const done =
				outcome.editMode === 'replace'
					? `Updated cell ${outcome.cellId}`
					: outcome.editMode === 'insert'
						? `Inserted ${named}`
						: `Deleted cell ${outcome.cellId}`
			return {
				success: true as const,
				output: `${done} in ${key} (+${diff.added} -${diff.removed})${context.sandbox ? ' [sandboxed]' : ''}. ${CURRENT_ON_DISK}`,
				data: {
					notebook_path: key,
					edit_mode: outcome.editMode,
					cell_type: outcome.cellType,
					...(outcome.cellId ? { cell_id: outcome.cellId } : {}),
					...(outcome.oldSource !== undefined ? { old_source: outcome.oldSource } : {}),
				},
				facts: {
					kind: 'edit' as const,
					path: key,
					replacements: 1,
					added: diff.added,
					removed: diff.removed,
					...(diff.hunks.length > 0 ? { hunks: diff.hunks } : {}),
					...(diff.truncated ? { hunksTruncated: true as const } : {}),
				},
			}
		})
	},
})
