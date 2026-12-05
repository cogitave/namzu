/**
 * The person's answer for a list of completion gates a project's own file names.
 *
 * Gates run without asking each time, so a list that arrives with a folder (a
 * checked-in `.namzu/settings.json`, which a pull can change) is not run on the
 * strength of the folder being trusted. It runs only after the person saw the
 * whole list and approved it for that folder, and the approval is for exactly
 * that list: any change to a command, a word, a name, a folder or a time limit
 * is a different list and asks again. A list from the person's own settings, the
 * managed file or a launch flag needs no approval.
 *
 * The approval names the list it is for: the notice shown when a goal starts
 * carries a short key (the first characters of the list's hash), and only
 * `/goal approve gates <key>` approves, and only while the list now loaded
 * still hashes to that key. A list that changed between the notice and the
 * command is refused with the new list and its new key; the command without a
 * key shows the list and its key and approves nothing.
 *
 * Kept in `<namzu home>/goal-gate-approvals.json`, beside the other approval
 * lists: `{ "version": 1, "approved": { "<sha256 of folder and list>": { "folder", "at", "gates" } } }`.
 * The key is the hash, so a lookup never trusts a name; `folder` and `gates` are
 * there for a person reading the file. An unreadable file approves nothing.
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { type GoalGateEntry, goalGateCommandText, parseGoalGateEntry } from '@namzu/sdk'

import type { GoalCliConfig } from '../config/schema.js'
import {
	readFailureReason,
	saveStateFile,
	unreadableStateFile,
	withStateFileLock,
} from '../integrations/state/state-file.js'
import { canonicalProjectPath } from '../permissions/canonical-project.js'

const FILE_VERSION = 1

export function goalGateApprovalsPath(namzuHome: string): string {
	return join(namzuHome, 'goal-gate-approvals.json')
}

function folderKey(cwd: string): string {
	try {
		return canonicalProjectPath(cwd)
	} catch {
		return resolve(cwd)
	}
}

/** The gates a configuration names, each read again as a gate; one that does not read is left out. */
export function configuredGateEntries(config: GoalCliConfig | undefined): GoalGateEntry[] {
	const entries: GoalGateEntry[] = []
	for (const raw of config?.gates ?? []) {
		const parsed = parseGoalGateEntry(raw)
		if (parsed.ok) entries.push(parsed.entry)
	}
	return entries
}

/** The list as the approval sees it: every field that changes what runs, in order. */
function canonicalList(entries: readonly GoalGateEntry[]): string {
	return JSON.stringify(
		entries.map((entry) => [
			entry.name,
			[...entry.command],
			entry.cwd ?? null,
			entry.timeoutMs ?? null,
		]),
	)
}

/** What an approval is bound to: this folder and exactly this list, in this order. */
export function goalGateListKey(cwd: string, entries: readonly GoalGateEntry[]): string {
	return createHash('sha256')
		.update(JSON.stringify([folderKey(cwd), canonicalList(entries)]))
		.digest('hex')
}

/** Characters of the list's hash the person types back. */
export const GOAL_GATE_KEY_CHARS = 12

/** The short key of a list for this folder: what the notice shows and `/goal approve gates <key>` names. */
export function goalGateShortKey(cwd: string, entries: readonly GoalGateEntry[]): string {
	return goalGateListKey(cwd, entries).slice(0, GOAL_GATE_KEY_CHARS)
}

/** The whole list for a person to read, one gate to a line, nothing left out. */
export function goalGateListLines(entries: readonly GoalGateEntry[]): string[] {
	return entries.map((entry, index) => {
		const where = entry.cwd !== undefined ? ` in ${entry.cwd}` : ''
		const limit =
			entry.timeoutMs !== undefined ? `, limit ${Math.round(entry.timeoutMs / 1000)} s` : ''
		return `  ${index + 1}. ${entry.name}: ${goalGateCommandText(entry.command)}${where}${limit}`
	})
}

type Read =
	| {
			readonly state: 'ok'
			readonly raw: Record<string, unknown>
			readonly keys: ReadonlySet<string>
	  }
	| { readonly state: 'missing' }
	| { readonly state: 'unreadable'; readonly reason: string }

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readApprovals(namzuHome: string): Read {
	let text: string
	try {
		text = readFileSync(goalGateApprovalsPath(namzuHome), 'utf8')
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'missing' }
		return { state: 'unreadable', reason: readFailureReason(error) }
	}
	if (text.trim() === '') return { state: 'missing' }
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch (error) {
		return { state: 'unreadable', reason: readFailureReason(error) }
	}
	if (!isRecord(parsed)) return { state: 'unreadable', reason: 'not a list of approvals' }
	if (
		parsed.version !== undefined &&
		(typeof parsed.version !== 'number' || parsed.version > FILE_VERSION)
	) {
		return {
			state: 'unreadable',
			reason: `version ${String(parsed.version)} is newer than this Namzu`,
		}
	}
	if (parsed.approved !== undefined && !isRecord(parsed.approved)) {
		return { state: 'unreadable', reason: 'its "approved" entry is not a mapping' }
	}
	return { state: 'ok', raw: parsed, keys: new Set(Object.keys(parsed.approved ?? {})) }
}

/** Whether the person approved exactly this list for this folder. An unreadable file approves nothing. */
export function isGoalGateListApproved(
	namzuHome: string,
	cwd: string,
	entries: readonly GoalGateEntry[],
): boolean {
	if (entries.length === 0) return false
	const read = readApprovals(namzuHome)
	return read.state === 'ok' && read.keys.has(goalGateListKey(cwd, entries))
}

/** Record the approval of exactly this list for this folder. Throws when the file cannot be read or written. */
export function approveGoalGateList(
	namzuHome: string,
	cwd: string,
	entries: readonly GoalGateEntry[],
	now: () => number = Date.now,
): void {
	if (entries.length === 0) return
	const path = goalGateApprovalsPath(namzuHome)
	withStateFileLock(path, () => {
		const read = readApprovals(namzuHome)
		if (read.state === 'unreadable') {
			throw unreadableStateFile(
				path,
				read.reason,
				namzuHome,
				'Fix or remove the file and try again.',
			)
		}
		const raw = read.state === 'ok' ? read.raw : {}
		const approved = isRecord(raw.approved) ? raw.approved : {}
		const next = {
			...raw,
			version: FILE_VERSION,
			approved: {
				...approved,
				[goalGateListKey(cwd, entries)]: {
					folder: folderKey(cwd),
					at: new Date(now()).toISOString(),
					gates: entries.map((entry) => goalGateCommandText(entry.command)),
				},
			},
		}
		saveStateFile(path, `${JSON.stringify(next, null, 2)}\n`, { home: namzuHome })
	})
}

/** Where a list of gates stands for this folder. */
export type GoalGateStanding =
	| { readonly kind: 'none' }
	| { readonly kind: 'own'; readonly entries: GoalGateEntry[] }
	| { readonly kind: 'approved'; readonly entries: GoalGateEntry[] }
	| { readonly kind: 'pending'; readonly entries: GoalGateEntry[] }

/**
 * The gates a new goal may carry. The person's own list always may; a list from a
 * project's file only when approved. A list whose origin is not recorded counts
 * as the project's.
 */
export function goalGateStanding(
	config: GoalCliConfig | undefined,
	isApproved: ((entries: readonly GoalGateEntry[]) => boolean) | undefined,
): GoalGateStanding {
	const entries = configuredGateEntries(config)
	if (entries.length === 0) return { kind: 'none' }
	if (config?.gatesFrom === 'user') return { kind: 'own', entries }
	return isApproved?.(entries) === true
		? { kind: 'approved', entries }
		: { kind: 'pending', entries }
}

/** What the answer says when a project's list was left off: the whole list, and how to allow it. */
export function pendingGatesNotice(entries: readonly GoalGateEntry[], key?: string): string {
	const many = entries.length !== 1
	const how =
		key !== undefined
			? `Read the list. To allow exactly this list for this folder, type /goal approve gates ${key}, then set the goal again. If the file changes, the key changes and you are asked again.`
			: 'Read the list. To allow exactly this list for this folder, type /goal approve gates and follow what it shows, then set the goal again. If the file changes, you are asked again.'
	return [
		`This folder's own settings file lists ${many ? `${entries.length} completion gates` : 'a completion gate'}, commands Namzu would run by itself. ${many ? 'They were' : 'It was'} NOT attached to this goal and nothing was run.`,
		...goalGateListLines(entries),
		`${how} Gates in your own settings need no approval.`,
	].join('\n')
}

/** The answer to `/goal approve gates`, and the approval itself when there is something to approve. */
export function approveGatesCommand(options: {
	readonly config: GoalCliConfig | undefined
	readonly namzuHome: string
	readonly cwd: string
	readonly trusted: boolean
	/** What the person typed after `approve gates`: the key the notice showed. */
	readonly key?: string
}): string {
	const entries = configuredGateEntries(options.config)
	if (entries.length === 0) return 'No completion gates are set, so there is nothing to approve.'
	if (options.config?.gatesFrom === 'user') {
		return 'These gates are in your own settings and need no approval.'
	}
	if (!options.trusted) {
		return 'This folder is not trusted, so no gates are run in it. Trust the folder first.'
	}
	const current = goalGateShortKey(options.cwd, entries)
	const shown = [...goalGateListLines(entries), `Key: ${current}`]
	if (options.key === undefined) {
		return [
			`This folder's own settings file lists ${entries.length === 1 ? 'a completion gate' : `${entries.length} completion gates`}. Nothing was approved.`,
			...shown,
			`Read the list. To allow exactly this list for this folder, type /goal approve gates ${current}.`,
		].join('\n')
	}
	if (options.key.trim().toLowerCase() !== current) {
		return [
			'That key is not for the list loaded now (the file changed since the notice, or the key was mistyped). Nothing was approved.',
			...shown,
			`Read the list. To allow exactly this list for this folder, type /goal approve gates ${current}.`,
		].join('\n')
	}
	try {
		approveGoalGateList(options.namzuHome, options.cwd, entries)
	} catch (error) {
		return `The approval could not be saved: ${error instanceof Error ? error.message : 'unknown error'}. Nothing was approved.`
	}
	return [
		`Approved for this folder, exactly this list (${entries.length}):`,
		...goalGateListLines(entries),
		'Set the goal again to attach it. If the file changes, you are asked again.',
	].join('\n')
}

/**
 * Whether a command line is `/goal approve gates`, with or without a key after it;
 * any other `/goal …` is a goal or one of its commands.
 */
export function isGoalApproveGatesLine(name: string, args: readonly string[]): boolean {
	return (
		name === 'goal' &&
		(args.length === 2 || args.length === 3) &&
		args[0] === 'approve' &&
		args[1] === 'gates'
	)
}

/**
 * Why the model may not run `/goal approve gates`, or `undefined` for any other
 * command. The approval is the person's, given after reading the list.
 */
export function goalApprovalRefusedForModel(
	name: string,
	args: readonly string[],
): string | undefined {
	if (isGoalApproveGatesLine(name, args)) {
		return 'Approving completion gates is for the person to do after reading the list: ask them to type /goal approve gates with the key the notice shows.'
	}
	return undefined
}
