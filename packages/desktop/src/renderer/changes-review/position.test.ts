import { expect, it } from 'vitest'
import { DEFAULT_BASE } from './base.js'
import {
	MAX_OPEN_OVERRIDES,
	baseAfterResolve,
	positionForFiles,
	readReviewPosition,
} from './position.js'

it('restores a selected base, a collapsed file and its anchor, dropping paths no longer listed', () => {
	const base = { kind: 'branch', ref: 'topic' } as const
	const saved = readReviewPosition(
		JSON.stringify({
			base: { ...base, subject: 'discarded' },
			openOverrides: { 'known.txt': false, 'gone.txt': true, 'bad.txt': 'false' },
			anchor: 'known.txt',
		}),
	)
	expect(positionForFiles(saved, ['known.txt'])).toEqual({
		base,
		openOverrides: { 'known.txt': false },
		anchor: 'known.txt',
	})
	expect(positionForFiles(saved, []).anchor).toBeUndefined()
})

it('ignores damaged data and caps the saved open choices', () => {
	expect(readReviewPosition('broken')).toEqual({ base: DEFAULT_BASE, openOverrides: {} })
	const openOverrides = Object.fromEntries(
		Array.from({ length: MAX_OPEN_OVERRIDES + 1 }, (_, index) => [`file-${index}`, false]),
	)
	const saved = readReviewPosition(
		JSON.stringify({ base: { kind: 'branch', ref: '--flag' }, openOverrides, anchor: 1 }),
	)
	expect(saved.base).toEqual(DEFAULT_BASE)
	expect(saved.anchor).toBeUndefined()
	expect(Object.keys(saved.openOverrides)).toHaveLength(MAX_OPEN_OVERRIDES)
	expect(saved.openOverrides['file-0']).toBeUndefined()
})

it.each([
	{ kind: 'branch', ref: 'topic' },
	{ kind: 'commit', sha: 'a'.repeat(40) },
] as const)('restores the default for a vanished $kind', (base) => {
	expect(baseAfterResolve(base, { op: 'resolve', exists: false })).toEqual(DEFAULT_BASE)
	expect(baseAfterResolve(base, { op: 'resolve', exists: true })).toEqual(base)
	expect(baseAfterResolve(base, { op: 'slow' })).toEqual(base)
})
