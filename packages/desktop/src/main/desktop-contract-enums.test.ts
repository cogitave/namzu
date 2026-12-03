import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readEngineBrowser } from '../shared/config-lists-protocol.js'
import { readExtensionRow } from '../shared/extensions-view.js'
import { readHooksReport } from '../shared/hooks-report.js'
import { readSavedMemories } from '../shared/memory-protocol.js'
import { readPalInbox } from '../shared/pal-communication-protocol.js'
import { readProviderConnections } from '../shared/provider-connections.js'
import { readScheduleJobs, readScheduleService } from '../shared/schedule-protocol.js'
import { readTaskUpdate, readTasks } from '../shared/task-protocol.js'
import { readUndoPreview, readUndoResult, readUndoStatus } from '../shared/undo-protocol.js'
import { readBackgroundJobStatus } from './background-work-status.js'
import { checkedProjectChanges, readLiveInputStatus } from './operator.js'

/**
 * The app's side of the closed sets recorded in packages/cli/desktop-contract/inventory.json
 * under `enums`. The engine's own test holds the recorded members to the engine's source; this one
 * holds the app's readers to the recorded members: each member is either read as itself, or it is
 * listed under `tolerated` with the reason, and then the reader is proven to fall back for it.
 * A reader that passed every string through would make the first half vacuous, so a value that
 * is in no list is also sent, and must not come back as itself.
 *
 * Every probe sends one member in an otherwise valid payload and returns what the reader made of
 * it, or `undefined` when the reader dropped the row.
 */

const here = dirname(fileURLToPath(import.meta.url))
const inventory = JSON.parse(
	readFileSync(join(here, '..', '..', '..', 'cli', 'desktop-contract', 'inventory.json'), 'utf8'),
) as {
	enums: { fields: Record<string, { members: string[]; tolerated?: Record<string, string> }> }
}

const preview = (over: Record<string, unknown> = {}) => ({
	turnId: 't',
	status: 'applied',
	planToken: 'p',
	files: [],
	skipped: [],
	uncoveredShell: false,
	laterTurnsOnSameFiles: [],
	...over,
})
const previewFile = (over: Record<string, unknown>) => ({
	turnId: 't',
	path: '/a',
	rel: 'a',
	action: 'restore',
	...over,
})
const undoTurn = (over: Record<string, unknown>) => ({
	turnId: 't',
	status: 'applied',
	files: 0,
	created: 0,
	deleted: 0,
	uncoveredShell: false,
	skipped: [],
	...over,
})
const task = (status: string) => ({ taskId: 't', subject: 's', status, blockedBy: [] })
const hook = (over: Record<string, unknown>) => ({
	id: 'h',
	event: 'pre_tool_use',
	runs: 'echo',
	type: 'command',
	state: 'runs',
	origin: { kind: 'config', label: 'settings' },
	...over,
})
const firstHook = (over: Record<string, unknown>) =>
	readHooksReport({ version: 1, hooks: [hook(over)] })?.hooks[0]
const connection = (over: Record<string, unknown>) => ({
	id: 'p',
	label: 'P',
	state: 'connected',
	canSaveKey: false,
	hasSavedKey: false,
	...over,
})
const memory = (over: Record<string, unknown>) => ({
	id: 'm',
	title: 't',
	revision: 'r',
	origin: 'you',
	state: 'active',
	...over,
})
const inbox = (over: Record<string, unknown>) =>
	readPalInbox(
		{ v: 1, palId: 'pal', messages: [{ id: 'm', status: 'pending', sourceKind: 'pal', ...over }] },
		'pal',
	)[0]

const scheduleJob = (over: Record<string, unknown>) =>
	readScheduleJobs({
		v: 1,
		jobs: [
			{
				id: '00000000-0000-0000-0000-000000000000',
				name: 'n',
				schedule: 'every day',
				tz: 'UTC',
				state: 'active',
				...over,
			},
		],
		problems: [],
	})?.jobs[0]

const probes: Record<string, (member: string) => unknown> = {
	'namzu/tasks/list.tasks[].status': (m) => readTasks({ tasks: [task(m)] })?.[0]?.status,
	'namzu/tasks/update.task.status': (m) =>
		readTaskUpdate({ sessionId: 's', task: task(m) })?.task.status,
	'namzu/turns/undo-status.turns[].status': (m) =>
		readUndoStatus({ turns: [undoTurn({ status: m })] })?.[0]?.status,
	'namzu/turns/undo-status.turns[].skipped[].reason': (m) =>
		readUndoStatus({ turns: [undoTurn({ skipped: [{ path: '/a', reason: m }] })] })?.[0]?.skipped[0]
			?.reason,
	'namzu/turns/undo-preview.status': (m) => readUndoPreview(preview({ status: m }))?.status,
	'namzu/turns/undo-preview.files[].action': (m) =>
		readUndoPreview(preview({ files: [previewFile({ action: m })] }))?.files[0]?.action,
	'namzu/turns/undo-preview.files[].reason': (m) =>
		readUndoPreview(preview({ files: [previewFile({ action: 'conflict', reason: m })] }))?.files[0]
			?.reason,
	'namzu/turns/undo.status': (m) =>
		readUndoResult({ turnId: 't', status: m, files: {}, replan: preview() })?.status,
	'namzu/turns/undo.files{}': (m) =>
		readUndoResult({ turnId: 't', status: 'applied', files: { '/a': m } })?.files['/a'],
	'namzu/providers/connections.providers[].state': (m) =>
		readProviderConnections({ providers: [connection({ state: m })] })[0]?.state,
	'namzu/providers/connections.providers[].how': (m) =>
		readProviderConnections({ providers: [connection({ how: m })] })[0]?.how,
	'namzu/pals/communication/inbox.messages[].status': (m) => inbox({ status: m })?.status,
	'namzu/pals/communication/inbox.messages[].sourceKind': (m) =>
		inbox({ sourceKind: m })?.sourceKind,
	'namzu/conversations/input/status.inputs[].status': (m) =>
		readLiveInputStatus({ available: true, inputs: [{ id: 'a', status: m }] }).inputs[0]?.status,
	'namzu/memory/list.memories[].origin': (m) =>
		readSavedMemories({ memories: [memory({ origin: m })] }).memories[0]?.origin,
	'namzu/memory/list.memories[].state': (m) =>
		readSavedMemories({ memories: [memory({ state: m })] }).memories[0]?.state,
	'namzu/extensions/list.extensions[].state': (m) =>
		readExtensionRow({ id: 'e', name: 'E', version: '1', state: m })?.state,
	'namzu/hooks/list.hooks[].state': (m) => firstHook({ state: m })?.state,
	'namzu/hooks/list.hooks[].origin.kind': (m) =>
		firstHook({ origin: { kind: m, label: 'l' } })?.origin.kind,
	'namzu/hooks/list.hooks[].type': (m) => firstHook({ type: m })?.type,
	'namzu/browser/status.state': (m) => readEngineBrowser({ state: m, text: 't' })?.state,
	'namzu/schedule/jobs.jobs[].state': (m) => scheduleJob({ state: m })?.state,
	'namzu/schedule/jobs.jobs[].pausedBy': (m) =>
		scheduleJob({ state: 'paused', pausedBy: m })?.pausedBy,
	'namzu/schedule/service.status': (m) =>
		readScheduleService({ v: 1, status: m, installed: false })?.status,
	'namzu/project/changes.files[].status': (m) =>
		checkedProjectChanges({
			files: [{ path: 'a', status: m, added: 0, removed: 0 }],
			truncated: false,
		})?.files[0]?.status,
	'namzu/jobs/list[].status': (m) => readBackgroundJobStatus(m),
}

const NOT_A_MEMBER = 'a-value-no-engine-sends'

describe('the closed sets the engine sends are read by the app', () => {
	const fields = Object.entries(inventory.enums.fields)

	it('has a probe for every recorded field and records every probed field', () => {
		expect(Object.keys(probes).sort()).toEqual(fields.map(([name]) => name).sort())
	})

	for (const [field, record] of fields) {
		const probe = probes[field]
		if (!probe) continue
		describe(field, () => {
			it('does not pass an unrecorded value through as itself', () => {
				expect(probe(NOT_A_MEMBER)).not.toBe(NOT_A_MEMBER)
			})
			for (const member of record.members) {
				const reason = record.tolerated?.[member]
				if (reason === undefined)
					it(`reads ${member} as itself`, () => {
						expect(
							probe(member),
							`${field}: the app's reader does not handle the member "${member}". Teach the reader (packages/desktop/src) to handle it, or list it under "tolerated" in packages/cli/desktop-contract/inventory.json with the reason its fallback is right.`,
						).toBe(member)
					})
				else
					it(`falls back for ${member}, which is tolerated`, () => {
						expect(
							reason.length,
							`${field}: the reason for tolerating ${member} is empty`,
						).toBeGreaterThan(20)
						expect(
							probe(member),
							`${field}: "${member}" is listed as tolerated, but the reader handles it now. Remove it from "tolerated".`,
						).not.toBe(member)
					})
			}
		})
	}
})
