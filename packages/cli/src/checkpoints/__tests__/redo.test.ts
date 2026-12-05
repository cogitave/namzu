import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	stat,
	unlink,
	writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { FileCheckpointStore, type StoreTestHooks } from '../store.js'

let root: string
let cwd: string
let history: string
let now: number
let store: FileCheckpointStore
const turnId = 'redo-turn'
const bytes = Buffer.from([0, 255, 3, 128])

beforeEach(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), 'namzu-redo-')))
	cwd = join(root, 'project')
	history = join(root, 'history')
	await mkdir(cwd)
	now = 0
	store = openStore()
	store.beginTurn('Edit three paths', turnId)
})

afterEach(async () => {
	await store.release()
	removeTempDir(root)
})

function openStore(hooks?: StoreTestHooks) {
	return new FileCheckpointStore(history, cwd, { now: () => now, maxAgeMs: 100, hooks })
}

async function edit(name: string, before: Buffer | null, after: Buffer | null) {
	const path = join(cwd, name)
	if (before) await writeFile(path, before)
	await store.snapshot(path, { turnId, tool: 'write', toolUseId: name })
	if (after) {
		await writeFile(path, after)
		await chmod(path, 0o755)
	} else await unlink(path)
	await store.settle(path, { turnId, ok: true, first: true })
	return path
}

async function undo() {
	const { planToken } = await store.previewUndo(turnId)
	expect(await store.undo(turnId, { planToken })).toMatchObject({ status: 'undone' })
}

it('replays saved bytes, creations, deletions and modes after a reopen', async () => {
	const changed = await edit('changed', Buffer.from('before'), bytes)
	const created = await edit('created', null, bytes)
	const deleted = await edit('deleted', bytes, null)
	await undo()
	await store.release()
	store = openStore()
	const { planToken } = await store.previewRedo(turnId)
	expect(await store.redo(turnId, planToken)).toMatchObject({ status: 'applied' })
	expect(await readFile(changed)).toEqual(bytes)
	expect(await readFile(created)).toEqual(bytes)
	if (process.platform !== 'win32') expect((await stat(changed)).mode & 0o777).toBe(0o755)
	await expect(stat(deleted)).rejects.toMatchObject({ code: 'ENOENT' })
	await undo()
})

it('reports a fresh plan and keeps every file when just one drifts after preview', async () => {
	const changed = await edit('changed', Buffer.from('before'), bytes)
	const clean = await edit('clean', Buffer.from('unchanged'), bytes)
	await undo()
	const { planToken } = await store.previewRedo(turnId)
	await writeFile(changed, 'my own work')
	const result = await store.redo(turnId, planToken)
	expect(result).toMatchObject({
		kind: 'plan-changed',
		plan: {
			files: expect.arrayContaining([
				expect.objectContaining({
					path: changed,
					action: 'conflict',
					reason: 'drifted',
				}),
			]),
		},
	})
	if (result.kind !== 'plan-changed') throw new Error('Expected a fresh plan.')
	expect(await store.redo(turnId, result.plan.planToken)).toMatchObject({ kind: 'plan-changed' })
	expect(await readFile(changed, 'utf8')).toBe('my own work')
	expect(await readFile(clean, 'utf8')).toBe('unchanged')
})

it('keeps a partial replay retryable after a write fails', async () => {
	const first = await edit('first', Buffer.from('before'), bytes)
	const second = await edit('second', Buffer.from('before'), bytes)
	await undo()
	await store.release()
	let fail = true
	store = openStore({
		beforeWrite: (path) => {
			if (path === second && fail) throw new Error('Fixture write failure')
		},
	})
	const preview = await store.previewRedo(turnId)
	expect(await store.redo(turnId, preview.planToken)).toMatchObject({
		status: 'partially_undone',
		files: { [first]: 'restored', [second]: 'failed' },
	})
	expect(await readFile(first)).toEqual(bytes)
	expect(await readFile(second, 'utf8')).toBe('before')
	fail = false
	const retry = await store.previewRedo(turnId)
	expect(retry.files.map((file) => file.path)).toEqual([second])
	expect(await store.redo(turnId, retry.planToken)).toMatchObject({ status: 'applied' })
	expect(await readFile(second)).toEqual(bytes)
})

it('expires the saved changes using the store clock while it is still open', async () => {
	const path = await edit('changed', Buffer.from('before'), bytes)
	await undo()
	const { planToken } = await store.previewRedo(turnId)
	now = 101
	await expect(store.redo(turnId, planToken)).rejects.toThrow('expired')
	await expect(store.previewRedo(turnId)).rejects.toThrow('expired')
	expect(await readFile(path, 'utf8')).toBe('before')
})
