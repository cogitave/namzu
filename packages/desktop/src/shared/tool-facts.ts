import type { ToolFacts, ToolFailureReason } from '@namzu/sdk'

/**
 * The closed shape of what a tool reported about a call, read back from a saved conversation.
 *
 * The same rules as the SDK's `admitToolFacts`, kept here because the renderer must not pull the
 * whole SDK in at runtime for one function. A command's streams are never kept in a saved
 * conversation, so a restored row is headlined by its exit code and never shows output.
 */

const FAILURE_REASONS: readonly ToolFailureReason[] = [
	'not_found',
	'permission_denied',
	'not_a_file',
	'already_exists',
	'blocked',
	'needs_administrator',
	'unknown_tool',
	'timed_out',
	'invalid_input',
	'not_read',
	'changed_on_disk',
	'text_not_found',
	'not_unique',
	'invalid_arguments',
]
const WRITE_OPERATIONS = ['created', 'updated', 'unchanged', 'wrote'] as const
const MAX_TEXT = 2_000

const record = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined =>
	typeof value === 'string' && value.length <= MAX_TEXT ? value : undefined
const count = (value: unknown): number | undefined =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
const flag = (value: unknown): true | undefined => (value === true ? true : undefined)

function compact<T extends object>(entries: Record<string, unknown>): T {
	const out: Record<string, unknown> = {}
	for (const [key, value] of Object.entries(entries)) if (value !== undefined) out[key] = value
	return out as T
}

export function publicFacts(value: unknown): ToolFacts | undefined {
	if (!record(value)) return undefined
	switch (value.kind) {
		case 'delegate': {
			const id = value.childSessionId
			const status = value.childStatus
			return compact<ToolFacts>({
				kind: 'delegate',
				description: text(value.description)?.slice(0, 240),
				childSessionId: typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id) ? id : undefined,
				childStatus:
					typeof status === 'string' &&
					[
						'pending',
						'running',
						'completed',
						'failed',
						'canceled',
						'rejected',
						'input-required',
					].includes(status)
						? status
						: undefined,
			})
		}
		case 'command':
			return compact<ToolFacts>({
				kind: 'command',
				command: text(value.command),
				exitCode:
					typeof value.exitCode === 'number' && Number.isSafeInteger(value.exitCode)
						? value.exitCode
						: undefined,
				timedOut: flag(value.timedOut),
				signal: text(value.signal),
				binary:
					record(value.binary) && count(value.binary.bytes) !== undefined
						? { bytes: count(value.binary.bytes) }
						: undefined,
				background: flag(value.background),
				continued: flag(value.continued),
				jobId: text(value.jobId),
				timeLimitMs: count(value.timeLimitMs),
			})
		case 'read': {
			const path = text(value.path)
			if (path === undefined) return undefined
			return compact<ToolFacts>({
				kind: 'read',
				path,
				binary: flag(value.binary),
				bytes: count(value.bytes),
				totalLines: count(value.totalLines),
				returnedLines: count(value.returnedLines),
				partial: flag(value.partial),
			})
		}
		case 'search': {
			const pattern = text(value.pattern)
			if (pattern === undefined) return undefined
			return compact<ToolFacts>({
				kind: 'search',
				pattern,
				path: text(value.path),
				matches: count(value.matches),
				filesMatched: count(value.filesMatched),
				filesSearched: count(value.filesSearched),
				sample: publicSample(value.sample),
				truncated: flag(value.truncated),
			})
		}
		case 'list': {
			const pattern = text(value.pattern)
			if (pattern === undefined) return undefined
			return compact<ToolFacts>({
				kind: 'list',
				pattern,
				path: text(value.path),
				count: count(value.count),
				sample: publicSample(value.sample),
				truncated: flag(value.truncated),
			})
		}
		case 'edit':
			return compact<ToolFacts>({
				kind: 'edit',
				path: text(value.path),
				replacements: count(value.replacements),
				added: count(value.added),
				removed: count(value.removed),
				hunksTruncated: flag(value.hunksTruncated),
			})
		case 'write': {
			const path = text(value.path)
			const operation = WRITE_OPERATIONS.find((candidate) => candidate === value.operation)
			if (path === undefined || operation === undefined) return undefined
			return compact<ToolFacts>({
				kind: 'write',
				path,
				operation,
				bytes: count(value.bytes),
				added: count(value.added),
				removed: count(value.removed),
				hunksTruncated: flag(value.hunksTruncated),
			})
		}
		case 'shared': {
			if (!Array.isArray(value.files) || value.files.length === 0 || value.files.length > 50)
				return undefined
			const files: { path: string; real?: string; bytes?: number }[] = []
			for (const file of value.files) {
				if (!record(file)) return undefined
				const path = text(file.path)
				if (path === undefined) return undefined
				const bytes = count(file.bytes)
				const real = text(file.real)
				files.push({
					path,
					...(real === undefined ? {} : { real }),
					...(bytes === undefined ? {} : { bytes }),
				})
			}
			const generated = record(value.generatedImage) ? text(value.generatedImage.prompt) : undefined
			return compact<ToolFacts>({
				kind: 'shared',
				files,
				caption: text(value.caption),
				generatedImage: generated === undefined ? undefined : { prompt: generated },
			})
		}
		case 'failure': {
			const reason = FAILURE_REASONS.find((candidate) => candidate === value.reason)
			if (reason === undefined) return undefined
			return compact<ToolFacts>({
				kind: 'failure',
				reason,
				subject: text(value.subject),
				note: text(value.note),
			})
		}
		default:
			return undefined
	}
}

function publicSample(value: unknown) {
	if (!Array.isArray(value)) return undefined
	const entries = value.slice(0, 20).flatMap((entry) => {
		if (!entry || typeof entry.path !== 'string' || entry.path.length > 960) return []
		const line = count(entry.line)
		return [
			{
				path: entry.path,
				...(line ? { line } : {}),
				...(typeof entry.text === 'string'
					? {
							text: Array.from(entry.text.slice(0, 320)).slice(0, 160).join(''),
						}
					: {}),
			},
		]
	})
	return entries.length ? entries : undefined
}
