/**
 * `schedule/pending-edits/<job-id>.json`: an edit a person staged while the
 * job had a run in progress (`namzu schedule edit <job> ... --pending`).
 *
 * Staging stores only what the person typed, with every path made absolute so
 * it means the same thing later. Nothing here changes the job: when the run is
 * over the edit goes through the ordinary edit path, with its ordinary
 * confirmation, against the revision it was staged on. An edit that no longer
 * applies cleanly (the job moved on, or the request no longer builds) is
 * dropped with a message, never applied on a guess. An older command line
 * never opens the folder.
 */

import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { SchedulePaths } from '../paths.js'
import { readVersioned, writeJsonAtomic } from './atomic.js'

/** The most flags and words one staged edit keeps. */
export const MAX_PENDING_ARGV = 200
/** The most UTF-8 bytes of staged text. */
export const MAX_PENDING_BYTES = 64 * 1024

export type PendingEditSurface = 'cli'

export interface PendingEdit {
	readonly v: 1
	readonly kind: 'schedule-pending-edit'
	readonly jobId: string
	/** The job revision the edit was typed against. */
	readonly baseRevision: number
	/** The edit's arguments after the job name, as `namzu schedule edit` takes them. */
	readonly argv: readonly string[]
	readonly at: string
	readonly surface: PendingEditSurface
}

export function pendingEditPath(paths: SchedulePaths, jobId: string): string {
	return join(paths.root, 'pending-edits', `${jobId}.json`)
}

function valid(edit: Partial<PendingEdit>): edit is PendingEdit {
	return (
		typeof edit.jobId === 'string' &&
		Number.isSafeInteger(edit.baseRevision) &&
		Array.isArray(edit.argv) &&
		edit.argv.length <= MAX_PENDING_ARGV &&
		edit.argv.every((a) => typeof a === 'string') &&
		typeof edit.at === 'string' &&
		edit.surface === 'cli'
	)
}

/** The staged edit, or undefined when there is none or the file cannot be read. */
export function readPendingEdit(paths: SchedulePaths, jobId: string): PendingEdit | undefined {
	try {
		const stored = readVersioned<PendingEdit>(
			pendingEditPath(paths, jobId),
			'schedule-pending-edit',
			1,
		)
		return stored && valid(stored) && stored.jobId === jobId ? stored : undefined
	} catch {
		return undefined
	}
}

/** Stage an edit, replacing any staged before it. Refuses one too large to keep. */
export function writePendingEdit(
	paths: SchedulePaths,
	edit: Omit<PendingEdit, 'v' | 'kind'>,
): PendingEdit {
	const bytes = edit.argv.reduce((sum, a) => sum + Buffer.byteLength(a, 'utf8'), 0)
	if (edit.argv.length > MAX_PENDING_ARGV || bytes > MAX_PENDING_BYTES)
		throw new Error(
			`a staged edit holds at most ${MAX_PENDING_ARGV} words and ${MAX_PENDING_BYTES / 1024} KiB; this one is larger`,
		)
	const stored: PendingEdit = { v: 1, kind: 'schedule-pending-edit', ...edit }
	writeJsonAtomic(pendingEditPath(paths, edit.jobId), stored)
	return stored
}

export function clearPendingEdit(paths: SchedulePaths, jobId: string): void {
	rmSync(pendingEditPath(paths, jobId), { force: true })
}
