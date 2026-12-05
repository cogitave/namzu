import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixtureId } from '../../../test-support/ids.js'
import type { Sandbox } from '../../../types/sandbox/index.js'
import type { ToolContext } from '../../../types/tool/index.js'
import { createFileReadTracker } from '../../file-read-tracker.js'
import { EditTool } from '../edit.js'
import { NotebookEditTool } from '../notebook-edit.js'
import { ReadFileTool } from '../read-file.js'

describe.each(['host', 'sandbox'])('%s file encoding', (location) => {
	let dir: string
	let context: ToolContext
	const write = vi.fn(async (path: string, content: string | Buffer) => {
		await writeFile(path, content)
	})

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'file-edit-encoding-'))
		write.mockClear()
		const sandbox: Sandbox = {
			id: fixtureId.sandbox('file-edit-encoding'),
			status: 'ready',
			rootDir: dir,
			environment: 'basic',
			async readFile(path, { offset = 0, length } = {}) {
				const bytes = await readFile(path)
				return bytes.subarray(offset, length === undefined ? undefined : offset + length)
			},
			writeFile: write,
			async exec() {
				throw new Error('Sandbox commands are not used by these tools')
			},
			async listFiles() {
				return []
			},
			async destroy() {},
		}
		context = {
			sessionId: fixtureId.session('file-edit-encoding'),
			turnId: fixtureId.turn('file-edit-encoding'),
			workingDirectory: dir,
			abortSignal: new AbortController().signal,
			env: {},
			log: () => {},
			fileReadTracker: createFileReadTracker(),
			...(location === 'sandbox' ? { sandbox } : {}),
		}
	})

	afterEach(async () => {
		await rm(dir, { recursive: true, force: true })
	})

	const replacement = { old_string: 'second line', new_string: '2nd line' }

	it.each([
		replacement,
		{ edits: [replacement, { old_string: 'third line', new_string: '3rd line' }] },
	])('refuses an edit with %j without changing bytes', async (input) => {
		const path = join(dir, 'latin1.txt')
		const bytes = Buffer.from(`caf\xe9 ${'a'.repeat(5000)}\nsecond line\nthird line\n`, 'latin1')
		await writeFile(path, bytes)
		if ('edits' in input) {
			const read = await ReadFileTool.execute({ path }, context)
			expect(read).toMatchObject({
				success: false,
				output: expect.stringContaining('binary or non-UTF-8 data'),
			})
		}
		const result = await EditTool.execute({ path, ...input }, context)
		expect(await readFile(path)).toEqual(bytes)
		expect(result.success).toBe(false)
		expect(result.error ?? result.output).toContain('binary or non-UTF-8 data')
		expect(write).not.toHaveBeenCalled()
	})

	it.each(['', '\uFEFF'])('edits valid UTF-8 with prefix %j', async (prefix) => {
		const path = join(dir, 'unicode.txt')
		await writeFile(path, `${prefix}İstanbul 🙂 漢 �\nsecond line\n`)
		expect((await EditTool.execute({ path, ...replacement }, context)).success).toBe(true)
		expect(await readFile(path)).toEqual(Buffer.from(`${prefix}İstanbul 🙂 漢 �\n2nd line\n`))
	})

	const notebook = (text: string) =>
		JSON.stringify({
			cells: [{ cell_type: 'markdown', id: 'cell', metadata: {}, source: ['old'] }],
			metadata: { text },
			nbformat: 4,
			nbformat_minor: 5,
		})

	it('refuses a notebook with invalid UTF-8 even with an existing read record', async () => {
		const path = join(dir, 'invalid.ipynb')
		const bytes = Buffer.from(notebook('caf\xe9'), 'latin1')
		await writeFile(path, bytes)
		context.fileReadTracker?.recordRead(path, bytes.toString('utf8'))
		const result = await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'cell', new_source: 'new' },
			context,
		)
		expect(await readFile(path)).toEqual(bytes)
		expect(result.success).toBe(false)
		expect(result.error ?? result.output).toContain('binary or non-UTF-8 data')
		expect(write).not.toHaveBeenCalled()
		const read = await ReadFileTool.execute({ path }, context)
		expect(read).toMatchObject({
			success: false,
			output: expect.stringContaining('binary or non-UTF-8 data'),
		})
	})

	it('edits a UTF-8 notebook and retains its BOM', async () => {
		const path = join(dir, 'valid.ipynb')
		await writeFile(path, `\uFEFF${notebook('café')}`)
		expect((await ReadFileTool.execute({ path }, context)).success).toBe(true)
		const result = await NotebookEditTool.execute(
			{ notebook_path: path, cell_id: 'cell', new_source: 'new' },
			context,
		)
		expect(result.success).toBe(true)
		const content = await readFile(path, 'utf8')
		expect(content.startsWith('\uFEFF')).toBe(true)
		expect(JSON.parse(content.slice(1))).toMatchObject({
			cells: [{ source: ['new'] }],
			metadata: { text: 'café' },
		})
	})
})
