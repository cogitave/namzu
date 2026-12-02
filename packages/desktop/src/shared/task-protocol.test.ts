import { describe, expect, it } from 'vitest'
import { readTask, readTaskUpdate, readTasks } from './task-protocol.js'

const row = { taskId: 't1', subject: 'Write it', status: 'pending', blockedBy: [] }

describe('readTask', () => {
	it('reads the public planning fields and ignores unknown keys', () => {
		expect(readTask({ ...row, owner: 'a', activeForm: 'Writing', secret: 'x', extra: 1 })).toEqual({
			...row,
			owner: 'a',
			activeForm: 'Writing',
		})
	})

	it('reads a status from a newer engine as unknown instead of refusing the task', () => {
		expect(readTask({ ...row, status: 'paused' })?.status).toBe('unknown')
	})

	it('refuses a row that has no usable id or subject', () => {
		expect(readTask({ ...row, taskId: '' })).toBeUndefined()
		expect(readTask({ ...row, subject: 3 })).toBeUndefined()
		expect(readTask(null)).toBeUndefined()
		expect(readTask({ ...row, blockedBy: [1] })).toBeUndefined()
	})

	it('bounds the active form', () => {
		expect(readTask({ ...row, activeForm: 'x'.repeat(500) })?.activeForm).toHaveLength(200)
	})
})

describe('readTasks', () => {
	it('keeps the good rows when one row is bad or repeated', () => {
		const tasks = readTasks({
			tasks: [row, { nonsense: true }, { ...row, taskId: 't2', status: 'future' }, row],
		})
		expect(tasks?.map((t) => [t.taskId, t.status])).toEqual([
			['t1', 'pending'],
			['t2', 'unknown'],
		])
	})

	it('refuses a reply that is not a list at all', () => {
		expect(readTasks({ tasks: 'none' })).toBeUndefined()
		expect(readTasks(undefined)).toBeUndefined()
	})
})

describe('readTaskUpdate', () => {
	it('reads an update and carries the deleted flag', () => {
		expect(readTaskUpdate({ sessionId: 's', task: row, deleted: true })).toEqual({
			sessionId: 's',
			task: row,
			deleted: true,
		})
	})

	it('refuses an update with no session, a bad task or a deleted flag that is not true', () => {
		expect(readTaskUpdate({ task: row })).toBeUndefined()
		expect(readTaskUpdate({ sessionId: 's', task: { nope: 1 } })).toBeUndefined()
		expect(readTaskUpdate({ sessionId: 's', task: row, deleted: false })).toBeUndefined()
	})
})
