import {
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	symlink,
	truncate,
	unlink,
	writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolContext, ToolDefinition } from '@namzu/sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { git } from '../../__fixtures__/git-repo.js'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { readManifests } from '../manifest.js'
import { FileCheckpointStore } from '../store.js'
import { scanWorkspace, workspaceFileRef } from '../workspace.js'
import { withWorkspaceCheckpoints } from '../wrap.js'

let root: string
let cwd: string
let history: string
let store: FileCheckpointStore
const turnId = 'workspace-turn'
const context = { turnId, toolUseId: 'call-1' } as unknown as ToolContext

beforeEach(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), 'namzu-workspace-undo-')))
	cwd = join(root, 'project')
	history = join(root, 'history')
	await mkdir(cwd)
	git(cwd, 'init', '-q')
	store = new FileCheckpointStore(history, cwd)
	store.beginTurn('Change files', turnId)
})

afterEach(() => {
	vi.unstubAllEnvs()
	removeTempDir(root)
})

function tool(name: string, change: () => Promise<unknown>, source: 'shell' | 'child' = 'shell') {
	return withWorkspaceCheckpoints(
		{
			name,
			execute: async () => {
				await change()
				return { success: true, output: '' }
			},
		} as unknown as ToolDefinition,
		store,
		source,
	)
}

it('undoes a command’s tracked modification, untracked creation, and deletion from durable history', async () => {
	await writeFile(join(cwd, 'changed'), 'before')
	await writeFile(join(cwd, 'deleted'), 'old')
	await writeFile(join(cwd, '.gitignore'), 'ignored\n')
	git(cwd, 'add', '--', 'changed', 'deleted', '.gitignore')
	await tool('bash', async () => {
		await writeFile(join(cwd, 'changed'), 'after')
		await writeFile(join(cwd, 'created'), 'new')
		await unlink(join(cwd, 'deleted'))
		await writeFile(join(cwd, 'ignored'), 'untouched by undo')
	}).execute({}, context)
	expect((await readManifests(history)).manifests[0]?.entries.map((e) => e.source)).toEqual([
		'shell',
		'shell',
		'shell',
	])
	await store.release()
	const reopened = new FileCheckpointStore(history, cwd)
	const preview = await reopened.previewUndo(turnId)
	expect(preview.files.map(({ rel, action, source }) => [rel, action, source]).sort()).toEqual([
		['changed', 'restore', 'shell'],
		['created', 'delete', 'shell'],
		['deleted', 'restore', 'shell'],
	])
	expect(preview.uncoveredShell).toBe(false)
	expect(await reopened.undo(turnId, { planToken: preview.planToken })).toMatchObject({
		kind: 'applied',
		status: 'undone',
	})
	await expect(readFile(join(cwd, 'changed'), 'utf8')).resolves.toBe('before')
	await expect(readFile(join(cwd, 'deleted'), 'utf8')).resolves.toBe('old')
	await expect(readFile(join(cwd, 'created'))).rejects.toMatchObject({ code: 'ENOENT' })
	await expect(readFile(join(cwd, 'ignored'), 'utf8')).resolves.toBe('untouched by undo')
})

it('records a child’s host edit and replans when the file changes since preview', async () => {
	const child = join(cwd, 'child.txt')
	await writeFile(child, 'before')
	await tool('Agent', () => writeFile(child, 'child edit'), 'child').execute({}, context)
	const preview = await store.previewUndo(turnId)
	expect(preview.files).toMatchObject([{ rel: 'child.txt', action: 'restore', source: 'child' }])
	await writeFile(child, 'operator edit')
	const undo = await store.undo(turnId, { planToken: preview.planToken })
	expect(undo).toMatchObject({
		kind: 'plan-changed',
		plan: { files: [{ rel: 'child.txt', action: 'conflict', reason: 'drifted', source: 'child' }] },
	})
	await expect(readFile(child, 'utf8')).resolves.toBe('operator edit')
})

it('lists over-cap and newly visible ignored paths without offering to restore or remove them', async () => {
	const big = join(cwd, 'large')
	await writeFile(big, '')
	await truncate(big, 8 * 1024 * 1024 + 1)
	await writeFile(join(cwd, '.gitignore'), 'private/\n')
	await mkdir(join(cwd, 'private'))
	await writeFile(join(cwd, 'private', 'local'), 'pre-existing')
	await tool('run_code', async () => {
		await unlink(big)
		await writeFile(join(cwd, '.gitignore'), '')
	}).execute({}, context)
	const preview = await store.previewUndo(turnId)
	expect(preview.files).toMatchObject([{ rel: '.gitignore' }])
	expect(preview.skipped).toEqual(
		expect.arrayContaining([
			{ path: big, reason: 'too-large' },
			{ path: join(cwd, 'private', 'local'), reason: 'snapshot-failed' },
		]),
	)
})

it('leaves an external symlink target and sandbox writes outside the plan', async () => {
	const outside = join(root, 'outside')
	await writeFile(outside, 'original')
	if (process.platform !== 'win32') {
		await symlink(outside, join(cwd, 'link'))
		await tool('bash', () => writeFile(join(cwd, 'link'), 'through link')).execute({}, context)
	}
	await tool('bash', () => writeFile(join(cwd, 'sandbox'), 'simulated sandbox output')).execute(
		{},
		{ ...context, sandbox: {} as ToolContext['sandbox'] },
	)
	const preview = await store.previewUndo(turnId)
	expect(preview.files).toEqual([])
	expect(preview.skipped).toContainEqual({ path: cwd, reason: 'sandbox' })
	expect(preview.uncoveredShell).toBe(true)
})

it('makes the opt-out visible even in a command-only reply', async () => {
	vi.stubEnv('NAMZU_CHECKPOINT_WORKSPACE', '0')
	await tool('bash', () => writeFile(join(cwd, 'new'), 'new')).execute({}, context)
	expect(await store.previewUndo(turnId)).toMatchObject({ files: [], uncoveredShell: true })
})

it('keeps the first saved version when a later call in the same turn edits the same file', async () => {
	const path = join(cwd, 'file')
	await writeFile(path, 'before')
	await tool('bash', () => writeFile(path, 'after shell')).execute({}, context)
	await tool('Agent', () => writeFile(path, 'after child'), 'child').execute({}, context)
	const preview = await store.previewUndo(turnId)
	expect(preview.files).toMatchObject([{ rel: 'file', source: 'child', action: 'restore' }])
	await store.undo(turnId, { planToken: preview.planToken })
	await expect(readFile(path, 'utf8')).resolves.toBe('before')
})

it('leaves overlapping command and child edits out of the plan when ownership is ambiguous', async () => {
	let signalEntered!: () => void
	const entered = new Promise<void>((resolve) => {
		signalEntered = resolve
	})
	let signalRelease!: () => void
	const release = new Promise<void>((resolve) => {
		signalRelease = resolve
	})
	const first = tool('bash', async () => {
		signalEntered()
		await release
		await writeFile(join(cwd, 'shell'), 'shell')
	}).execute({}, context)
	await entered
	try {
		await tool('Agent', () => writeFile(join(cwd, 'child'), 'child'), 'child').execute({}, context)
	} finally {
		signalRelease()
		await first
	}
	expect(await store.previewUndo(turnId)).toMatchObject({ files: [], uncoveredShell: true })
})

it('bounds the bytes collected in a 5,000-file workspace', async () => {
	await Promise.all(Array.from({ length: 50 }, (_, dir) => mkdir(join(cwd, String(dir)))))
	for (let dir = 0; dir < 50; dir++) {
		await Promise.all(
			Array.from({ length: 100 }, (_, file) =>
				writeFile(join(cwd, String(dir), `${file}.txt`), 'body'),
			),
		)
	}
	const snapshot = await scanWorkspace(cwd, history, { bytes: 400, ms: 2_000_000_000 })
	expect(snapshot.files.size).toBe(5_000)
	expect(
		[...snapshot.files.values()].reduce(
			(sum, file) => sum + (workspaceFileRef(file)?.size ?? 0),
			0,
		),
	).toBe(400)
}, 30_000)
