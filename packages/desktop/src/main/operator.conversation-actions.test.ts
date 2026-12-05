import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { DesktopEvent } from '../shared/protocol.js'
import {
	DesktopConversationStore,
	parseDesktopConversationSnapshot,
} from './desktop-conversation-store.js'
import { Operator } from './operator.js'
import { RuntimeClient } from './rpc-client.js'

const owners: Operator[] = []
const directories: string[] = []
afterEach(async () => {
	await Promise.all(owners.splice(0).map((owner) => owner.close()))
	await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})
async function setup(
	env: NodeJS.ProcessEnv = {},
	onEvent?: (event: DesktopEvent) => void,
	existingRoot?: string,
) {
	const root = existingRoot ?? (await mkdtemp(join(tmpdir(), 'namzu-desktop-actions-')))
	if (!existingRoot) directories.push(root)
	const log = join(root, 'requests.ndjson')
	const events: DesktopEvent[] = []
	const store = new DesktopConversationStore(root)
	if (!existingRoot)
		store.write({
			version: 1,
			projects: [{ id: 'project', path: process.cwd() }],
			conversations: [
				{
					view: {
						id: 'saved',
						projectId: 'project',
						title: 'Saved title',
						updatedAt: '2026-10-04T00:00:00.000Z',
					},
					runtimeSessionId: 'runtime-saved',
					hasPrompted: true,
					draft: '',
					draftSettings: { options: { effort: 'high' } },
					providerSelection: { provider: 'fixture', model: 'model' },
				},
			],
			projectDrafts: [],
			attachments: [],
		})
	const owner = new Operator(
		{
			program: process.execPath,
			args: [fileURLToPath(new URL('./__fixtures__/rpc-process.mjs', import.meta.url))],
			env: { ...process.env, FIXTURE_REQUEST_LOG: log, ...env },
		},
		(event) => {
			events.push(event)
			onEvent?.(event)
		},
		root,
	)
	owners.push(owner)
	const project = await owner.openProject(process.cwd())
	const requests = async () =>
		(await readFile(log, 'utf8'))
			.trim()
			.split('\n')
			.map(
				(line) =>
					JSON.parse(line) as {
						method: string
						params?: Record<string, unknown>
					},
			)
	return { owner, project, events, root, requests }
}

it('renames through the host, updates the catalogue and the saved store, and emits the new view', async () => {
	const { owner, project, events, root, requests } = await setup()
	await owner.listConversations(project.id)
	const view = await owner.renameConversation('saved', '  Release plan  ')
	expect(view).toMatchObject({ id: 'saved', title: 'Release plan' })
	expect(
		(await requests()).find((call) => call.method === 'namzu/conversations/rename')?.params,
	).toEqual({ sessionId: 'runtime-saved', title: 'Release plan' })
	expect(events).toContainEqual(
		expect.objectContaining({
			kind: 'conversation-updated',
			sessionId: 'saved',
			view,
		}),
	)
	expect(
		new DesktopConversationStore(root)
			.read()
			?.conversations.find((item) => item.view.id === 'saved')?.view.title,
	).toBe('Release plan')
	// An empty title asks the host to restore the derived one.
	expect((await owner.renameConversation('saved', '   ')).title).toBe('Derived title')
	await expect(owner.renameConversation('saved', 'x'.repeat(201))).rejects.toThrow('200')
	await expect(owner.renameConversation('missing', 'x')).rejects.toThrow()
})

it('pins and unpins desktop-locally, persists the flag and keeps it in the listing', async () => {
	const { owner, project, events, root, requests } = await setup()
	const pinned = await owner.setConversationPinned('saved', true)
	expect(pinned.pinned).toBe(true)
	expect(events).toContainEqual(
		expect.objectContaining({
			kind: 'conversation-updated',
			sessionId: 'saved',
			view: pinned,
		}),
	)
	expect(
		new DesktopConversationStore(root).read()?.conversations.find((i) => i.view.id === 'saved')
			?.view.pinned,
	).toBe(true)
	expect((await requests()).some((call) => call.method.includes('rename'))).toBe(false)
	await owner.listConversations(project.id)
	const unpinned = await owner.setConversationPinned('saved', false)
	expect('pinned' in unpinned).toBe(false)
	expect(
		new DesktopConversationStore(root).read()?.conversations.find((i) => i.view.id === 'saved')
			?.view,
	).not.toHaveProperty('pinned')
	await expect(owner.setConversationPinned('saved', 'yes' as never)).rejects.toThrow('Invalid')
})

it('forks into a new registered conversation that carries the draft settings and model choice', async () => {
	const { owner, project, requests } = await setup()
	const fork = await owner.forkConversation('saved')
	expect(fork).toMatchObject({
		projectId: project.id,
		title: 'Forked conversation (fork)',
	})
	expect(fork.id).toMatch(/^fork-/)
	expect(
		(await requests()).find((call) => call.method === 'namzu/conversations/fork')?.params,
	).toEqual({ sessionId: 'runtime-saved' })
	expect(owner.draftSettings(fork.id)).toMatchObject({
		options: { effort: 'high' },
	})
	expect((await owner.openConversation(project.id, fork.id)).messages).toEqual([])
	await expect(owner.forkConversation('saved')).resolves.toMatchObject({
		projectId: project.id,
	})
})

it('forks at the owned journal position and saves the selected prompt as the new draft', async () => {
	const { owner, project, root, requests } = await setup({ FIXTURE_FORK_PROMPT: '1' })
	await owner.openConversation(project.id, 'saved')
	await expect(
		owner.forkConversation('saved', { userOrdinal: 0, messageId: 'stale-prompt' }),
	).rejects.toThrow('The selected prompt has changed.')
	expect(
		(await requests()).filter((request) => request.method === 'namzu/conversations/fork'),
	).toEqual([])

	const fork = await owner.forkConversation('saved', {
		userOrdinal: 0,
		messageId: 'journal-prompt',
	})
	expect(fork.composerText).toBe('Selected prompt')
	expect(owner.draft('saved')).toBe('')
	expect(owner.draft(fork.id)).toBe('Selected prompt')
	expect(
		new DesktopConversationStore(root)
			.read()
			?.conversations.find((item) => item.view.id === fork.id)?.draft,
	).toBe('Selected prompt')
	expect(
		(await requests()).find((request) => request.method === 'namzu/conversations/fork')?.params,
	).toEqual({ sessionId: 'runtime-saved', userOrdinal: 2, expectedText: 'Selected prompt' })
})

it('refuses a prompt fork while the source is waiting for approval', async () => {
	let approveRequested = () => {}
	const approval = new Promise<void>((resolve) => {
		approveRequested = resolve
	})
	const { owner, project, requests } = await setup({ FIXTURE_FORK_PROMPT: '1' }, (event) => {
		if (event.kind === 'permission') approveRequested()
	})
	await owner.openConversation(project.id, 'saved')
	await owner.send('saved', 'Start another turn')
	await approval
	await expect(
		owner.forkConversation('saved', { userOrdinal: 0, messageId: 'journal-prompt' }),
	).rejects.toThrow('Stop this conversation’s active work before forking it.')
	expect((await requests()).some((request) => request.method === 'namzu/conversations/fork')).toBe(
		false,
	)
})

it('refuses to fork a conversation that was never prompted', async () => {
	const { owner, project } = await setup()
	const fresh = await owner.newConversation(project.id)
	await expect(owner.forkConversation(fresh.id)).rejects.toThrow('Send a message')
})

const externalEngine = 'codex-cli'

it('refuses fork and export for external engines', async () => {
	const { owner } = await setup()
	await owner.selectHarness('saved', externalEngine)
	await expect(owner.forkConversation('saved')).rejects.toThrow('can’t be forked')
	await expect(
		owner.forkConversation('saved', { userOrdinal: 0, messageId: 'journal-prompt' }),
	).rejects.toThrow('can’t be forked')
	await expect(owner.conversationMarkdown('saved')).rejects.toThrow('can’t be exported')
	// Pinning is desktop-local, so every ordinary engine can do it.
	await expect(owner.setConversationPinned('saved', true)).resolves.toMatchObject({ pinned: true })
})

it('passes the Markdown export and the repository facts through after validation', async () => {
	const { owner, project, requests } = await setup()
	expect(await owner.conversationMarkdown('saved')).toEqual({
		markdown: '# Exported',
		truncated: false,
	})
	expect(
		(await requests()).find((call) => call.method === 'namzu/conversations/markdown')?.params,
	).toEqual({ sessionId: 'runtime-saved' })
	expect(await owner.projectGit(project.id)).toEqual({
		branch: 'main',
		subject: 'Initial commit',
	})
	await expect(owner.projectGit('unknown')).rejects.toThrow()
})

it('answers null when the host reports no repository', async () => {
	const { owner, project } = await setup({ FIXTURE_NO_GIT: '1' })
	expect(await owner.projectGit(project.id)).toBeNull()
})

it('passes working-tree changes and one diff through, naming the path the host was asked for', async () => {
	const { owner, project, requests } = await setup()
	expect(await owner.projectChanges(project.id)).toEqual({
		files: [{ path: 'a.ts', status: 'modified', added: 2, removed: 1 }],
		truncated: false,
	})
	expect(await owner.projectDiff(project.id, 'a.ts')).toEqual({
		before: 'old\n',
		after: 'new\n',
		binary: false,
		truncated: false,
	})
	expect((await requests()).find((call) => call.method === 'namzu/project/diff')?.params).toEqual({
		path: 'a.ts',
	})
	await expect(owner.projectChanges('unknown')).rejects.toThrow()
	await expect(owner.projectDiff(project.id, '')).rejects.toThrow('not inside')
	await expect(owner.projectDiff(project.id, 5 as never)).rejects.toThrow('not inside')
})

it('answers null for a non-repository and refuses a host that cannot show changes', async () => {
	const none = await setup({ FIXTURE_CHANGES: 'null' })
	expect(await none.owner.projectChanges(none.project.id)).toBeNull()
	const old = await setup({ FIXTURE_NO_CHANGES: '1' })
	expect(await old.owner.projectChanges(old.project.id)).toBeNull()
	await expect(old.owner.projectDiff(old.project.id, 'a.ts')).rejects.toThrow('Update Namzu')
})

it('rejects a malformed answer from the host instead of passing it on', async () => {
	const badFiles = [
		{
			files: [{ path: 'a.ts', status: 'weird', added: 0, removed: 0 }],
			truncated: false,
		},
		{
			files: [{ path: 'a\u0000b', status: 'added', added: 0, removed: 0 }],
			truncated: false,
		},
		{
			files: [{ path: 'a.ts', status: 'added', added: -1, removed: 0 }],
			truncated: false,
		},
		{
			files: [{ path: 'a.ts', status: 'added', added: 1, removed: 0, oldPath: 7 }],
			truncated: false,
		},
		{ files: [], truncated: 'no' },
		{ files: 'x', truncated: false },
	]
	for (const reply of badFiles) {
		const { owner, project } = await setup({
			FIXTURE_CHANGES: JSON.stringify(reply),
		})
		await expect(owner.projectChanges(project.id)).rejects.toThrow('invalid')
	}
	const bad = await setup({
		FIXTURE_DIFF: JSON.stringify({
			before: 1,
			after: null,
			binary: false,
			truncated: false,
		}),
	})
	await expect(bad.owner.projectDiff(bad.project.id, 'a.ts')).rejects.toThrow('invalid')
})

it('keeps a saved pin through the strict validator and rejects a malformed one', () => {
	const base = {
		version: 1,
		projects: [{ id: 'p', path: '/p' }],
		conversations: [
			{
				view: {
					id: 's',
					projectId: 'p',
					title: 'T',
					updatedAt: '2026-10-04T00:00:00.000Z',
					pinned: true,
				},
				runtimeSessionId: 'r',
				hasPrompted: false,
				draft: '',
			},
		],
		projectDrafts: [],
		attachments: [],
	}
	expect(parseDesktopConversationSnapshot(base)?.conversations[0]?.view.pinned).toBe(true)
	const bad = structuredClone(base)
	;(bad.conversations[0]?.view as Record<string, unknown>).pinned = false
	expect(parseDesktopConversationSnapshot(bad)).toBeNull()
})

it('renames and pins a catalogue-only conversation by adopting it, and the pin survives a relist', async () => {
	const rows = [
		{
			id: 'sidebar',
			title: 'Sidebar only',
			updatedAt: '2026-10-05T00:00:00.000Z',
		},
	]
	const { owner, project, root, requests } = await setup({
		FIXTURE_LIST_ROWS: JSON.stringify(rows),
	})
	await owner.listConversations(project.id)
	const renamed = await owner.renameConversation('sidebar', 'Renamed from sidebar')
	expect(renamed).toMatchObject({
		id: 'sidebar',
		title: 'Renamed from sidebar',
	})
	expect(
		(await requests()).find((call) => call.method === 'namzu/conversations/rename')?.params,
	).toEqual({ sessionId: 'sidebar', title: 'Renamed from sidebar' })
	const pinned = await owner.setConversationPinned('sidebar', true)
	expect(pinned.pinned).toBe(true)
	const listed = await owner.listConversations(project.id)
	expect(listed.find((row) => row.id === 'sidebar')?.pinned).toBe(true)
	expect(
		new DesktopConversationStore(root).read()?.conversations.find((i) => i.view.id === 'sidebar')
			?.view,
	).toMatchObject({ title: 'Renamed from sidebar', pinned: true })
})

it('lists archived conversations and restores one into the catalogue, store and events', async () => {
	const archived = [{ id: 'old', title: 'Old chat', updatedAt: '2026-10-01T00:00:00.000Z' }]
	const { owner, project, events, root, requests } = await setup({
		FIXTURE_ARCHIVED_ROWS: JSON.stringify(archived),
	})
	const listed = await owner.archivedConversations(project.id)
	expect(listed).toEqual([{ ...archived[0], projectId: project.id }])
	await expect(owner.restoreConversation('never-listed')).rejects.toThrow('archived list')
	const restored = await owner.restoreConversation('old')
	expect(restored).toMatchObject({
		id: 'old',
		title: 'Restored title',
		projectId: project.id,
	})
	expect(
		(await requests()).find((call) => call.method === 'namzu/conversations/unarchive')?.params,
	).toEqual({ sessionId: 'old' })
	expect(events).toContainEqual(
		expect.objectContaining({
			kind: 'conversation-updated',
			sessionId: 'old',
			view: restored,
		}),
	)
	expect(
		new DesktopConversationStore(root).read()?.conversations.find((i) => i.view.id === 'old')?.view
			.title,
	).toBe('Restored title')
	// Restoring twice needs a fresh listing.
	await expect(owner.restoreConversation('old')).rejects.toThrow('archived list')
})

it('restores a conversation archived a moment ago, without the archived list being opened first', async () => {
	const rows = [
		{ id: 'just-archived', title: 'Just archived', updatedAt: '2026-10-05T00:00:00.000Z' },
	]
	const { owner, project } = await setup({
		FIXTURE_LIST_ROWS: JSON.stringify(rows),
		FIXTURE_ARCHIVE: '1',
	})
	await owner.listConversations(project.id)
	expect(await owner.removeConversation('just-archived')).toMatchObject({ archived: true })
	const restored = await owner.restoreConversation('just-archived')
	expect(restored).toMatchObject({ id: 'just-archived', projectId: project.id })
})

it('drops a row the engine archived for being idle, with the conversation events a person archive sends', async () => {
	const first = [
		{ id: 'idle', title: 'Idle chat', updatedAt: '2026-10-01T00:00:00.000Z' },
		{ id: 'busy', title: 'Recent chat', updatedAt: '2026-10-05T00:00:00.000Z' },
	]
	// The next listing names the idle one as archived and no longer lists it as a row.
	const later = [
		{ id: 'busy', title: 'Recent chat', updatedAt: '2026-10-05T00:00:00.000Z' },
		{ id: 'idle', idleArchived: true },
	]
	const { owner, project, events } = await setup({
		FIXTURE_LIST_ROWS: JSON.stringify(first),
		FIXTURE_LIST_ROWS_LATER: JSON.stringify(later),
		FIXTURE_ARCHIVE: '1',
	})
	expect((await owner.listConversations(project.id)).map((row) => row.id)).toEqual(
		expect.arrayContaining(['busy', 'idle']),
	)
	const second = (await owner.listConversations(project.id)).map((row) => row.id)
	expect(second).toContain('busy')
	expect(second).not.toContain('idle')
	expect(events).toContainEqual(
		expect.objectContaining({ kind: 'conversation-removed', sessionId: 'idle', archived: true }),
	)
	// A swept conversation the window never drew is simply left out.
	expect((await owner.listConversations(project.id)).map((row) => row.id)).not.toContain('idle')
})

it('refuses an invalid archived row from the host', async () => {
	const { owner, project } = await setup({
		FIXTURE_ARCHIVED_ROWS: JSON.stringify([{ id: 'x', title: 3 }]),
	})
	await expect(owner.archivedConversations(project.id)).rejects.toThrow('invalid')
})

for (const restart of [false, true]) {
	it(`restores draft text, message settings and attachment bytes ${restart ? 'after restarting' : 'on Undo'}`, async () => {
		const env = {
			FIXTURE_ARCHIVE: '1',
			FIXTURE_ARCHIVED_ROWS: JSON.stringify([
				{ id: 'saved', title: 'Saved title', updatedAt: '2026-10-04T00:00:00.000Z' },
			]),
		}
		const original = await setup(env)
		const { owner, project, root } = original
		const settings = {
			choice: { provider: 'fixture', model: 'model' },
			options: { effort: 'high', hypermode: true, permissionMode: 'prompt' },
		} as const
		await owner.openConversation(project.id, 'saved')
		owner.saveDraft('saved', 'Çalışma taslağı 📝 東京')
		await owner.saveDraftSettings('saved', settings)
		const [file] = owner.addAttachments('saved', [
			{ name: 'notlar.txt', bytes: new TextEncoder().encode('unsent notes') },
		])

		expect(await owner.removeConversation('saved')).toMatchObject({ archived: true })
		const store = new DesktopConversationStore(root)
		expect(store.read()).toMatchObject({
			archivedDrafts: [
				{ sessionId: 'saved', draft: 'Çalışma taslağı 📝 東京', draftSettings: settings },
			],
			attachments: [{ ownerId: 'saved', view: file, text: 'unsent notes' }],
		})
		expect(store.read()?.conversations.some((item) => item.view.id === 'saved')).toBe(false)

		let restored = owner
		if (restart) {
			await owner.close()
			owners.splice(owners.indexOf(owner), 1)
			const reopened = await setup(env, undefined, root)
			restored = reopened.owner
			await restored.archivedConversations(reopened.project.id)
		}
		await restored.restoreConversation('saved')
		expect(restored.draft('saved')).toBe('Çalışma taslağı 📝 東京')
		expect(restored.draftSettings('saved')).toEqual(settings)
		expect(restored.attachments('saved')).toEqual([file])
		expect(store.read()?.archivedDrafts ?? []).toEqual([])
	})
}

it('drops draft bytes when a conversation is permanently removed without an archive', async () => {
	const { owner, project, root } = await setup({ FIXTURE_ARCHIVE: 'missing' })
	const view = await owner.newConversation(project.id)
	owner.saveDraft(view.id, 'unsent')
	owner.addAttachments(view.id, [{ name: 'draft.txt', bytes: new Uint8Array([65]) }])
	expect(await owner.removeConversation(view.id)).toMatchObject({ archived: false })
	const saved = new DesktopConversationStore(root).read()
	expect(saved?.archivedDrafts ?? []).toEqual([])
	expect(saved?.attachments).toEqual([])
})

it('opens an older search hit through its scoped history without consulting the capped list', async () => {
	const { owner, project, requests, events } = await setup({
		FIXTURE_DELETE: 'yes',
		FIXTURE_SEARCH: JSON.stringify({
			hits: [{ sessionId: 'older', excerpt: 'Older reply', archived: false }],
		}),
	})
	await owner.searchConversations('older')
	const answer = await owner.openConversation(project.id, 'older')
	expect(answer.messages).toContainEqual(expect.objectContaining({ text: 'Older reply' }))
	expect(events).toContainEqual(
		expect.objectContaining({
			kind: 'conversation-updated',
			sessionId: 'older',
			view: expect.objectContaining({ title: 'Older conversation' }),
		}),
	)
	const calls = await requests()
	expect(calls.find((call) => call.method === 'namzu/conversations/history')?.params).toEqual({
		sessionId: 'older',
		archived: false,
	})
	expect(calls.some((call) => call.method === 'namzu/conversations/list')).toBe(false)
})

it('opens an archived hit for display without admitting it as a live session', async () => {
	const { owner, project, requests } = await setup({
		FIXTURE_DELETE: 'yes',
		FIXTURE_SEARCH: JSON.stringify({
			hits: [{ sessionId: 'archived', excerpt: 'Archived reply', archived: true }],
		}),
	})
	expect(await owner.searchConversations('archived')).toEqual([
		{
			conversationId: 'archived',
			excerpt: 'Archived reply',
			archived: true,
			projectId: project.id,
		},
	])
	const { thread } = await owner.openArchivedConversation('archived')
	expect(thread.messages).toContainEqual(expect.objectContaining({ text: 'Archived reply' }))
	expect(
		(await requests()).filter((call) => call.method === 'namzu/conversations/history'),
	).toEqual([
		{ method: 'namzu/conversations/history', params: { sessionId: 'archived', archived: true } },
	])
	expect((await requests()).some((call) => call.method === 'session/load')).toBe(false)
})

it.each(['yes', 'refuse'])(
	'forgets the archived draft and attachment only after deletion is confirmed (%s)',
	async (confirmation) => {
		const { owner, project, root, events, requests } = await setup({
			FIXTURE_DELETE: confirmation,
			FIXTURE_ARCHIVE: 'archived',
		})
		await owner.openConversation(project.id, 'saved')
		owner.saveDraft('saved', 'unsent draft')
		owner.addAttachments('saved', [{ name: 'draft.txt', bytes: new Uint8Array([65]) }])
		await owner.removeConversation('saved')
		const store = new DesktopConversationStore(root)
		expect(store.read()?.archivedDrafts).toHaveLength(1)
		const deleting = owner.deleteConversation('saved')
		if (confirmation === 'yes') {
			await deleting
			expect(store.read()?.archivedDrafts ?? []).toEqual([])
			expect(store.read()?.attachments ?? []).toEqual([])
			expect(events.at(-1)).toMatchObject({
				kind: 'conversation-removed',
				sessionId: 'saved',
				archived: false,
			})
		} else {
			await expect(deleting).rejects.toThrow('not confirmed')
			expect(store.read()?.archivedDrafts).toHaveLength(1)
			expect(store.read()?.attachments).toHaveLength(1)
		}
		expect(
			(await requests()).find((call) => call.method === 'namzu/conversations/delete')?.params,
		).toEqual({ sessionId: 'saved', confirmed: true })
	},
)

it('keeps a local title through catalogue refresh and restart, and clears it back to the current automatic title', async () => {
	let row = {
		id: 'external-session',
		harness: externalEngine,
		title: 'Automatic title',
		updatedAt: '2026-10-04T00:00:00.000Z',
	}
	const start = vi.spyOn(RuntimeClient.prototype, 'start').mockResolvedValue()
	const request = vi
		.spyOn(RuntimeClient.prototype, 'request')
		.mockImplementation(async (method) => {
			if (method === 'namzu/project/status') return { trusted: true }
			if (method === 'namzu/conversations/list') return [row]
			throw new Error(`Unexpected request: ${method}`)
		})
	onTestFinished(() => {
		start.mockRestore()
		request.mockRestore()
	})
	const { owner, project, root } = await setup()
	await owner.listConversations(project.id)
	await expect(owner.renameConversation(row.id, '  Local name  ')).resolves.toMatchObject({
		title: 'Local name',
	})
	row = { ...row, title: 'Updated automatic title' }
	expect(await owner.listConversations(project.id)).toContainEqual(
		expect.objectContaining({ id: row.id, title: 'Local name' }),
	)
	await owner.close()
	const resumed = await setup({}, undefined, root)
	expect(resumed.owner.savedConversationViews([row.id])[0]?.title).toBe('Local name')
	expect(await resumed.owner.listConversations(resumed.project.id)).toContainEqual(
		expect.objectContaining({ id: row.id, title: 'Local name' }),
	)
	await expect(resumed.owner.renameConversation(row.id, ' ')).resolves.toMatchObject({
		title: 'Updated automatic title',
	})
	expect(request.mock.calls.some(([method]) => method === 'namzu/conversations/rename')).toBe(false)
})
