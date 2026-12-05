/**
 * The file tools, with a checkpoint taken before each write.
 *
 * Wrapping `execute` rather than hooking `pre_tool_use`: a hook needs the
 * plugin lifecycle manager, which a session without plugins or hooks does
 * not build, and a checkpoint must not depend on which other features are
 * on. The wrapper reads the file the tool is about to change, records it,
 * and then runs the tool untouched.
 */

import type { ToolContext, ToolDefinition, ToolResult } from '@namzu/sdk'

import type { WorkspaceSource } from './manifest.js'
import type { FileCheckpointStore } from './store.js'

/** Tools whose `path` names a file they will change. */
export const CHECKPOINTED_TOOLS: readonly string[] = ['edit', 'write', 'notebook_edit']

function pathOf(input: unknown): string | undefined {
	if (input === null || typeof input !== 'object') return undefined
	const { path, notebook_path: notebookPath } = input as { path?: unknown; notebook_path?: unknown }
	const named = typeof path === 'string' && path.length > 0 ? path : notebookPath
	return typeof named === 'string' && named.length > 0 ? named : undefined
}

export function withCheckpoints(tool: ToolDefinition, store: FileCheckpointStore): ToolDefinition {
	return {
		...tool,
		execute: async (input: unknown, context: ToolContext): Promise<ToolResult> => {
			const writer = await workspaceWriter(store)
			try {
				return await executeFileTool(tool, store, input, context)
			} finally {
				writer.finish()
			}
		},
	}
}

async function executeFileTool(
	tool: ToolDefinition,
	store: FileCheckpointStore,
	input: unknown,
	context: ToolContext,
): Promise<ToolResult> {
	const path = pathOf(input)
	// The journal's turn, so an edit from a resumed stream lands in its own
	// turn rather than whichever prompt began last.
	const turnId = context.turnId as string | undefined
	let covered = false
	let recorded = false
	if (path !== undefined) {
		if (context.sandbox) {
			// The tool acts on the sandbox's filesystem, where `path` is not the
			// host path of the same name. Snapshotting it would capture the host
			// file, and a restore would then write that over, or unlink, a host
			// file this turn never touched.
			await store.recordSkip(path, 'sandbox', turnId).catch(() => undefined)
			context.log('warn', `checkpoint skipped for ${path}: the edit runs in the sandbox`)
		} else {
			try {
				const result = await store.snapshot(path, {
					turnId,
					tool: tool.name,
					toolUseId: context.toolUseId,
				})
				recorded = result === 'recorded'
				covered = recorded || result === 'already'
				if (result === 'too-large' || result === 'outside') {
					context.log('warn', `checkpoint skipped for ${path}: ${result}`)
				}
			} catch (err) {
				// A checkpoint that cannot be taken must not stop the edit;
				// it is a safety net under the work, not a gate on it.
				await store.recordSkip(path, 'snapshot-failed', turnId).catch(() => undefined)
				context.log(
					'warn',
					`checkpoint skipped for ${path}: ${err instanceof Error ? err.message : String(err)}`,
				)
			}
		}
	}
	// Where the file ended up is recorded whatever the call did: a refused
	// edit that changed nothing takes its entry back, a half-done one keeps it.
	const settle = async (ok: boolean) => {
		if (!covered || path === undefined) return
		await store.settle(path, { ok, first: recorded, turnId }).catch(() => undefined)
	}
	let result: ToolResult
	try {
		result = await tool.execute(input, context)
	} catch (err) {
		await settle(false)
		throw err
	}
	await settle(result.success)
	return result
}

/** Tools that may change more than one path on the host. */
export const SHELL_TOOLS: readonly string[] = ['bash', 'job', 'run_code']

interface Writer {
	overlapped: boolean
}

const writers = new Map<string, Set<Writer>>()

async function workspaceWriter(store: FileCheckpointStore) {
	const cwd = await store.workspaceRoot()
	const active = writers.get(cwd) ?? new Set<Writer>()
	const writer = { overlapped: active.size > 0 }
	for (const other of active) other.overlapped = true
	active.add(writer)
	writers.set(cwd, active)
	return {
		overlapped: () => writer.overlapped,
		finish() {
			active.delete(writer)
			if (active.size === 0) writers.delete(cwd)
		},
	}
}

export function withWorkspaceCheckpoints(
	tool: ToolDefinition,
	store: FileCheckpointStore,
	source: WorkspaceSource = 'shell',
	hasActiveChild?: () => boolean,
): ToolDefinition {
	return {
		...tool,
		execute: async (input: unknown, context: ToolContext): Promise<ToolResult> => {
			const fields = input as { action?: string; workspace?: string } | undefined
			if (tool.name === 'job' && fields?.action !== 'kill') return tool.execute(input, context)
			const turnId = context.turnId as string | undefined
			const writer = await workspaceWriter(store)
			const note = () => store.noteShell(turnId).catch(() => undefined)
			const uncovered = async () => {
				if (context.sandbox) {
					await store.recordSkip('.', 'sandbox', turnId).catch(() => undefined)
				}
				await note()
			}
			const runningJob = () =>
				context.backgroundJobs?.list().some((job) => job.status === 'running')
			let result: ToolResult | undefined
			try {
				const before =
					context.sandbox ||
					runningJob() ||
					hasActiveChild?.() ||
					fields?.workspace === 'worktree' ||
					writer.overlapped()
						? undefined
						: await store.snapshotWorkspace(turnId).catch(() => undefined)
				try {
					result = await tool.execute(input, context)
					return result
				} finally {
					const data = result?.data as { background?: boolean } | undefined
					if (
						!before ||
						result?.launched ||
						data?.background ||
						runningJob() ||
						!(await store
							.settleWorkspace(
								before,
								source,
								{ tool: tool.name, toolUseId: context.toolUseId, turnId },
								writer.overlapped,
							)
							.catch(() => false))
					)
						await uncovered()
				}
			} finally {
				writer.finish()
			}
		},
	}
}
