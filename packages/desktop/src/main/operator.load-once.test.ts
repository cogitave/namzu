import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { DesktopConversationStore } from './desktop-conversation-store.js'
import { Operator } from './operator.js'
import type { FolderTrustGuard } from './trusted-folders.js'

const owners: Operator[] = []
const directories: string[] = []
afterEach(async () => {
	vi.restoreAllMocks()
	await Promise.all(owners.splice(0).map((owner) => owner.close()))
	await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function saved(refuse: 'once' | 'always', guard?: FolderTrustGuard) {
	const root = await mkdtemp(join(tmpdir(), 'namzu-desktop-load-once-'))
	directories.push(root)
	const log = join(root, 'requests.ndjson')
	const projectId = 'load-once-project'
	const view = {
		id: 'saved-session',
		projectId,
		title: 'Saved conversation',
		updatedAt: '2026-10-04T00:00:00.000Z',
	}
	new DesktopConversationStore(root).write({
		version: 1,
		projects: [{ id: projectId, path: process.cwd() }],
		conversations: [{ view, runtimeSessionId: 'saved-runtime', hasPrompted: true, draft: '' }],
		projectDrafts: [],
		attachments: [],
	})
	const owner = new Operator(
		{
			program: process.execPath,
			args: [fileURLToPath(new URL('./__fixtures__/rpc-process.mjs', import.meta.url))],
			env: {
				...process.env,
				FIXTURE_REFUSE_REOPEN: refuse === 'always' ? 'always' : '1',
				FIXTURE_REQUEST_LOG: log,
			},
		},
		() => {},
		root,
		undefined,
		undefined,
		undefined,
		guard,
	)
	owners.push(owner)
	await owner.openProject(process.cwd())
	await owner.openConversation(projectId, view.id)
	return { owner, projectId, id: view.id, log }
}
async function loads(log: string) {
	return (await readFile(log, 'utf8'))
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line) as { method: string })
		.filter((item) => item.method === 'session/load').length
}

it('joins a load that finished while the second caller was still reading the folder', async () => {
	const waiting: (() => void)[] = []
	let armed = false
	const guard: FolderTrustGuard = {
		check: () =>
			armed
				? new Promise<string[]>((resolve) => waiting.push(() => resolve([])))
				: Promise.resolve([]),
		record: async () => {},
		forget: () => {},
	}
	const { owner, projectId, id, log } = await saved('once', guard)
	armed = true
	// Two callers both see an unloaded conversation and both wait on the folder read.
	const first = owner.readyConversation(projectId, id)
	const second = owner.readyConversation(projectId, id)
	await vi.waitFor(() => expect(waiting.length).toBe(2))
	waiting[0]?.()
	await first
	// The folder read of the second caller ends after the first load completed.
	waiting[1]?.()
	await second
	expect(await loads(log)).toBe(1)
})

it('treats an engine that already holds the conversation as open', async () => {
	const { owner, projectId, id, log } = await saved('always')
	await owner.readyConversation(projectId, id)
	await owner.readyConversation(projectId, id)
	expect(await loads(log)).toBe(1)
})
