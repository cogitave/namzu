import type { ProjectCompareReply } from '../../shared/protocol.js'
import { type ChangesBase, DEFAULT_BASE } from './base.js'

export const MAX_OPEN_OVERRIDES = 200

export interface ReviewPosition {
	base: ChangesBase
	openOverrides: Record<string, boolean>
	anchor?: string
}

const object = (value: unknown): Record<string, unknown> =>
	value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {}

function readBase(value: unknown): ChangesBase {
	const { kind, ref, sha } = object(value)
	if (kind === 'conversation' || kind === 'uncommitted') return { kind }
	if (
		kind === 'branch' &&
		typeof ref === 'string' &&
		/^[a-zA-Z0-9._][a-zA-Z0-9._/-]{0,199}$/.test(ref) &&
		!ref.includes('..') &&
		!ref.includes('//') &&
		!ref.endsWith('/')
	)
		return { kind, ref }
	if (kind === 'commit' && typeof sha === 'string' && /^[a-f0-9]{7,40}$/i.test(sha))
		return { kind, sha }
	return DEFAULT_BASE
}

export function capOpenOverrides(value: unknown): Record<string, boolean> {
	const entries = Object.entries(object(value))
		.filter(
			(entry): entry is [string, boolean] => Boolean(entry[0]) && typeof entry[1] === 'boolean',
		)
		.slice(-MAX_OPEN_OVERRIDES)
	// Reserve room in the registry's byte cap for the base and anchor.
	const encoder = new TextEncoder()
	let bytes = 0
	const kept: [string, boolean][] = []
	for (const entry of entries.reverse()) {
		const size = encoder.encode(JSON.stringify(entry)).byteLength
		if (bytes + size > 48 * 1024) continue
		bytes += size
		kept.push(entry)
	}
	return Object.fromEntries(kept.reverse())
}

export function readReviewPosition(raw: string | null): ReviewPosition {
	let value: unknown
	try {
		value = raw ? JSON.parse(raw) : null
	} catch {
		value = null
	}
	const { base, openOverrides, anchor } = object(value)
	return {
		base: readBase(base),
		openOverrides: capOpenOverrides(openOverrides),
		...(typeof anchor === 'string' && anchor ? { anchor } : {}),
	}
}

export function positionForFiles(
	position: ReviewPosition,
	paths: readonly string[],
): ReviewPosition {
	const known = new Set(paths)
	return {
		base: position.base,
		openOverrides: Object.fromEntries(
			Object.entries(position.openOverrides).filter(([path]) => known.has(path)),
		),
		anchor: position.anchor && known.has(position.anchor) ? position.anchor : undefined,
	}
}

export function baseAfterResolve(
	base: ChangesBase,
	reply: ProjectCompareReply | null,
): ChangesBase {
	return reply === null || (reply.op === 'resolve' && !reply.exists) ? DEFAULT_BASE : base
}
