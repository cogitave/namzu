import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ToolContext } from '../../../types/tool/index.js'
import { EditTool } from '../edit.js'
import { GlobTool } from '../glob.js'
import { GrepTool } from '../grep.js'
import { LsTool } from '../ls.js'
import { WriteFileTool } from '../write-file.js'

const { attemptedFifoRead } = vi.hoisted(() => ({ attemptedFifoRead: vi.fn() }))

vi.mock('node:fs/promises', async (importOriginal) => {
	const fs = await importOriginal<typeof import('node:fs/promises')>()
	return {
		...fs,
		readFile: (path: Parameters<typeof fs.readFile>[0], options: 'utf-8') => {
			// Keep regressions deterministic even when nobody has opened the FIFO's write end.
			if (typeof path === 'string' && basename(path) === 'fixture.fifo') {
				attemptedFifoRead()
				throw new Error('Attempted to read the FIFO')
			}
			return fs.readFile(path, options)
		},
	}
})

let cwd: string
let context: ToolContext

beforeEach(async () => {
	cwd = await mkdtemp(join(tmpdir(), 'namzu-file-tool-paths-'))
	context = {
		sessionId: '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b' as ToolContext['sessionId'],
		turnId: '4adf3fdd-2823-4640-be0a-5d21fe28b6d2' as ToolContext['turnId'],
		workingDirectory: cwd,
		abortSignal: new AbortController().signal,
		env: {},
		log: () => {},
		fileReadTracker: { hasRead: () => true, recordRead: () => {} },
	}
})

afterEach(async () => {
	vi.unstubAllEnvs()
	await rm(cwd, { recursive: true, force: true })
})

it.skipIf(process.platform === 'win32')(
	'write and edit refuse a FIFO before reading it',
	async () => {
		const path = 'fixture.fifo'
		await promisify(execFile)('mkfifo', [join(cwd, path)])
		const write = { path, content: 'a' }
		const edit = { path, old_string: 'a', new_string: 'b' }
		expect(await WriteFileTool.execute(write, context)).toMatchObject({
			success: false,
			error: expect.stringContaining('Write requires a regular file'),
		})
		expect(await EditTool.execute(edit, context)).toMatchObject({
			success: false,
			error: expect.stringContaining('Edit requires a regular file'),
		})
		expect(await WriteFileTool.refuseBeforeReview?.(write, context)).toBeUndefined()
		expect(await EditTool.refuseBeforeReview?.(edit, context)).toBeUndefined()
		expect(attemptedFifoRead).not.toHaveBeenCalled()
	},
)

it.each([GrepTool, GlobTool])('$name reports missing search roots', async (tool) => {
	await writeFile(join(cwd, 'file.txt'), 'x')
	for (const path of ['missing', 'file.txt/child']) {
		expect(await tool.execute({ path, pattern: 'x' }, context)).toMatchObject({
			success: false,
			error: `search path does not exist: ${join(cwd, path)}`,
		})
	}
})

it('expands bare ~ and applies the host boundary before writing under ~/', async () => {
	const home = join(cwd, 'home')
	const project = join(cwd, 'project')
	await Promise.all([mkdir(home), mkdir(project)])
	vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', home)
	vi.stubEnv('NAMZU_GUARD_TEMP_DIR', '1')
	const localContext = { ...context, workingDirectory: project }
	const input = { path: '~/note.txt', content: 'x' }

	expect(await WriteFileTool.execute(input, localContext)).toMatchObject({
		success: false,
		error: expect.stringContaining('Path escapes the working directory'),
	})
	const addedContext = { ...localContext, additionalDirectories: [home] }
	expect(await WriteFileTool.execute(input, addedContext)).toMatchObject({ success: true })
	expect(await readFile(join(home, 'note.txt'), 'utf-8')).toBe('x')
	await expect(lstat(join(project, '~'))).rejects.toMatchObject({ code: 'ENOENT' })
	expect(await LsTool.execute(LsTool.inputSchema.parse({ path: '~' }), addedContext)).toMatchObject(
		{
			success: true,
			output: expect.stringContaining('note.txt'),
		},
	)
})

it('requires an explicit guest path before calling the sandbox adapter', async () => {
	const writeFile = vi.fn()
	const result = await WriteFileTool.execute(
		{ path: '~/note.txt', content: 'x' },
		{ ...context, sandbox: { writeFile } as unknown as NonNullable<ToolContext['sandbox']> },
	)
	expect(result).toMatchObject({
		success: false,
		error: expect.stringContaining('Use an explicit sandbox path'),
	})
	expect(writeFile).not.toHaveBeenCalled()
})
