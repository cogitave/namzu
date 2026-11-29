import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ToolContext, ToolDefinition } from '@namzu/sdk'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { FileCheckpointStore } from '../store.js'
import { withCheckpoints } from '../wrap.js'

let cwd: string
let store: FileCheckpointStore

beforeEach(async () => {
	cwd = await mkdtemp(join(tmpdir(), 'namzu-ckpt-nb-'))
	store = new FileCheckpointStore(
		join(cwd, '.namzu', 'checkpoints', '6c1d4a1f-6a0d-4a2f-9f2a-7c1f1b0c2f35'),
		cwd,
	)
	store.beginTurn('edit a cell')
})

afterEach(async () => {
	await store.release()
	await rm(cwd, { recursive: true, force: true })
})

it('snapshots the notebook a notebook_edit call names, so a restore puts it back', async () => {
	const path = join(cwd, 'a.ipynb')
	await writeFile(path, 'before')
	const tool = {
		name: 'notebook_edit',
		execute: async () => {
			await writeFile(path, 'after')
			return { success: true, output: 'ok' }
		},
	} as unknown as ToolDefinition
	const wrapped = withCheckpoints(tool, store)
	const context = {
		sessionId: '019a0000-0000-7000-8000-0000000000c2',
		turnId: '2a4d6e08-0f2b-4a1a-8a9c-1f6b3d5e7a91',
		workingDirectory: cwd,
		abortSignal: new AbortController().signal,
		env: {},
		log: () => {},
	} as unknown as ToolContext
	await wrapped.execute({ notebook_path: path, cell_id: 'a', new_source: 'x' }, context)
	expect(await readFile(path, 'utf8')).toBe('after')
	await store.restore(1)
	expect(await readFile(path, 'utf8')).toBe('before')
})
