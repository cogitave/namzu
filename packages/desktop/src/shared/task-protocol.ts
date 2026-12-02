import type { AcpTask, AcpTaskUpdate } from '@namzu/sdk'

function object(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function id(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= 200
}

const KNOWN_STATUSES = ['pending', 'in_progress', 'completed', 'failed']

/** Admit only the public planning fields; raw task metadata never reaches a renderer. */
export function readTask(value: unknown): AcpTask | undefined {
	if (
		!object(value) ||
		!id(value.taskId) ||
		typeof value.subject !== 'string' ||
		typeof value.status !== 'string' ||
		!Array.isArray(value.blockedBy) ||
		!value.blockedBy.every(id) ||
		(value.owner !== undefined && typeof value.owner !== 'string') ||
		(value.activeForm !== undefined && typeof value.activeForm !== 'string')
	)
		return undefined
	return {
		taskId: value.taskId,
		subject: value.subject,
		// A status from a newer engine is kept as the explicit `unknown`, which every view draws
		// as a step that has not started; it is never guessed to be done or failed.
		status: (KNOWN_STATUSES.includes(value.status) ? value.status : 'unknown') as AcpTask['status'],
		blockedBy: [...value.blockedBy],
		...(value.owner === undefined ? {} : { owner: value.owner }),
		// Bounded: it becomes one line of status text.
		...(value.activeForm ? { activeForm: value.activeForm.slice(0, 200) } : {}),
	}
}
export function readTaskUpdate(value: unknown): AcpTaskUpdate | undefined {
	if (
		!object(value) ||
		!id(value.sessionId) ||
		(value.deleted !== undefined && value.deleted !== true)
	)
		return undefined
	const task = readTask(value.task)
	return task
		? { sessionId: value.sessionId, task, ...(value.deleted === true ? { deleted: true } : {}) }
		: undefined
}
export function readTasks(value: unknown): AcpTask[] | undefined {
	if (!object(value) || !Array.isArray(value.tasks)) return undefined
	const tasks: AcpTask[] = []
	const ids = new Set<string>()
	for (const entry of value.tasks) {
		// One row this reader cannot use is dropped; the rest of the list still shows.
		const task = readTask(entry)
		if (!task || ids.has(task.taskId)) continue
		ids.add(task.taskId)
		tasks.push(task)
	}
	return tasks
}
