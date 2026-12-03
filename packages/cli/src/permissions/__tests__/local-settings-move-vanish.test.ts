/**
 * The earlier local file can be moved away by another Namzu between the moment
 * a second one sees it and the moment it reads it. That is "nothing to move",
 * not "could not be read".
 */

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'

const gone = vi.hoisted(() => ({ path: undefined as string | undefined }))

vi.mock('node:fs', async (importOriginal) => {
	const real = await importOriginal<typeof import('node:fs')>()
	return {
		...real,
		// The other writer's rename lands right after this one looked and before it reads.
		readFileSync: ((path: Parameters<typeof real.readFileSync>[0], ...rest: unknown[]) => {
			if (gone.path !== undefined && path === gone.path) {
				real.unlinkSync(gone.path)
				gone.path = undefined
			}
			return (real.readFileSync as (...args: unknown[]) => unknown)(path, ...rest)
		}) as typeof real.readFileSync,
	}
})

import { legacyLocalConfigPath, moveLegacyLocalConfig } from '../local-settings.js'

const roots: string[] = []
afterEach(() => {
	gone.path = undefined
	for (const root of roots.splice(0)) removeTempDir(root)
})

describe('the earlier local file moved away while another Namzu was looking at it', () => {
	it('says there was nothing to move', () => {
		const cwd = mkdtempSync(join(tmpdir(), 'namzu-local-vanish-'))
		roots.push(cwd)
		mkdirSync(join(cwd, 'work'))
		const work = join(cwd, 'work')
		writeFileSync(legacyLocalConfigPath(work), '{"permissions":{}}\n')
		gone.path = legacyLocalConfigPath(work)

		const move = moveLegacyLocalConfig(work)

		expect(move).toEqual({ state: 'nothing' })
		expect(() => readFileSync(legacyLocalConfigPath(work))).toThrow(/ENOENT/)
	})
})
