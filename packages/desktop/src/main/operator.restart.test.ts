import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { DesktopEvent } from '../shared/protocol.js'
import { ExpectedRuntimeCloseError } from './expected-close.js'
import { Operator } from './operator.js'
import { RuntimeClient } from './rpc-client.js'

async function fixture() {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'namzu-restart-')))
	const listeners = new Set<(event: DesktopEvent) => void>()
	const closed = new Set<RuntimeClient>()
	const pending = new Map<
		RuntimeClient,
		{ resolve: (result: unknown) => void; reject: (error: Error) => void }
	>()
	vi.spyOn(RuntimeClient.prototype, 'start').mockResolvedValue(undefined)
	vi.spyOn(RuntimeClient.prototype, 'close').mockImplementation(async function (
		this: RuntimeClient,
	) {
		if (closed.has(this)) return
		closed.add(this)
		const error = new ExpectedRuntimeCloseError()
		pending.get(this)?.reject(error)
		this.emit('closed', error)
	})
	vi.spyOn(RuntimeClient.prototype, 'answer').mockImplementation(function (this: RuntimeClient) {
		pending.get(this)?.resolve({ stopReason: 'end_turn' })
	})
	vi.spyOn(RuntimeClient.prototype, 'request').mockImplementation(async function (
		this: RuntimeClient,
		method,
		params = {},
	) {
		if (closed.has(this)) throw new ExpectedRuntimeCloseError()
		switch (method) {
			case 'namzu/project/status':
				return { cwd: this.cwd, trusted: true }
			case 'session/new':
				return { sessionId: 'fixture-session' }
			case 'session/prompt': {
				const turn = new Promise((resolve, reject) => {
					pending.set(this, { resolve, reject })
				})
				if (params.prompt === 'Stop answering with fixture') {
					this.emit('frame', {
						method: 'session/update',
						params: {
							sessionId: params.sessionId,
							update: { kind: 'agent_message_chunk', text: 'Reply began.' },
						},
					})
				} else {
					this.emit('frame', {
						id: 'review',
						method: 'session/request_permission',
						params: {
							sessionId: params.sessionId,
							toolCalls: [{ id: 'tool', name: 'fixture-tool', input: {}, alwaysAsk: true }],
						},
					})
				}
				return turn
			}
			default:
				return {}
		}
	})
	const owner = new Operator({ program: process.execPath, args: [] }, (event) => {
		for (const listener of listeners) listener(event)
	})
	const wait = (predicate: (event: DesktopEvent) => boolean) =>
		new Promise<DesktopEvent>((resolve) => {
			const receive = (event: DesktopEvent) => {
				if (!predicate(event)) return
				listeners.delete(receive)
				resolve(event)
			}
			listeners.add(receive)
		})
	return {
		root,
		owner,
		wait,
		async dispose() {
			await owner.close()
			vi.restoreAllMocks()
			await rm(root, { recursive: true, force: true })
		},
	}
}

it('restarts only the hung project, joins a simultaneous restart and keeps its conversation', async () => {
	const { root, owner, wait, dispose } = await fixture()
	try {
		const project = await owner.openProject(root)
		const other = await owner.openProject(process.cwd())
		const oldClient = (await owner.terminalHost(project.id)).connection
		const otherClient = (await owner.terminalHost(other.id)).connection
		const session = await owner.newConversation(project.id)
		const asked = wait((event) => event.kind === 'permission')
		await owner.send(session.id, 'Earlier message')
		const question = await asked
		if (question.kind !== 'permission') throw new Error('Expected a permission request')
		const settled = wait((event) => event.kind === 'state' && !event.running)
		owner.respondPermission(session.id, question.request.id, { outcome: 'approve' })
		await settled
		const replyBegan = wait(
			(event) => event.kind === 'update' && event.update.kind === 'agent_message_chunk',
		)
		await owner.send(session.id, 'Stop answering with fixture')
		await replyBegan

		const result = await owner.restart(project.id)
		expect(result).toMatchObject({ replies: true, permissions: false, project })
		expect((await owner.terminalHost(project.id)).connection).toBe(oldClient)
		expect(owner.voiceActivity(session.id).running).toBe(true)
		if (!('confirm' in result)) throw new Error('Expected a restart confirmation')
		const [restarted, joined] = await Promise.all([result.confirm(), owner.restart(project.id)])
		expect(restarted).toMatchObject({ id: project.id, status: 'ready' })
		expect(joined).toEqual({ project: restarted })
		expect((await owner.terminalHost(project.id)).connection).not.toBe(oldClient)
		expect((await owner.terminalHost(other.id)).connection).toBe(otherClient)
		await expect(oldClient.request('namzu/project/status')).rejects.toThrow()
		await expect(otherClient.request('namzu/project/status')).resolves.toMatchObject({
			cwd: other.path,
		})
		expect((await owner.openConversation(project.id, session.id)).messages).toEqual(
			expect.arrayContaining([expect.objectContaining({ text: 'Earlier message' })]),
		)
		await owner.readyConversation(project.id, session.id)
	} finally {
		await dispose()
	}
})

it('restarts an idle project immediately and publishes its connection', async () => {
	const { root, owner, wait, dispose } = await fixture()
	try {
		const project = await owner.openProject(root)
		const before = (await owner.terminalHost(project.id)).connection
		const ready = wait(
			(event) =>
				event.kind === 'connection' &&
				event.project.id === project.id &&
				event.project.status === 'ready',
		)
		expect(await owner.restart(project.id)).toEqual({ project })
		await ready
		expect((await owner.terminalHost(project.id)).connection).not.toBe(before)
	} finally {
		await dispose()
	}
})

it('keeps a waiting permission and its host when the restart is cancelled', async () => {
	const { root, owner, wait, dispose } = await fixture()
	try {
		const project = await owner.openProject(root)
		const session = await owner.newConversation(project.id)
		const { connection } = await owner.terminalHost(project.id)
		const asked = wait((event) => event.kind === 'permission')
		await owner.send(session.id, 'Ask before continuing')
		const question = await asked
		if (question.kind !== 'permission') throw new Error('Expected a permission request')

		expect(await owner.restart(project.id)).toMatchObject({ replies: true, permissions: true })
		expect(owner.voiceActivity(session.id)).toEqual({ running: true, waitingOnPerson: true })
		expect((await owner.terminalHost(project.id)).connection).toBe(connection)
		const settled = wait((event) => event.kind === 'state' && !event.running)
		owner.respondPermission(session.id, question.request.id, { outcome: 'approve' })
		await settled
	} finally {
		await dispose()
	}
})
