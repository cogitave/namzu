/**
 * The `imageGeneration.enabled: false` switch only holds where the setting
 * reaches the session, so every host that builds its own options carries it.
 * drain and the scheduled run take it through the shared resolver, so for them
 * the resolver must map it and their exclusion lists must not drop it.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
	DRAIN_EXCLUSIONS,
	SCHEDULED_EXCLUSIONS,
	sessionOptionsFromConfig,
} from '../../config/session-options.js'

const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('imageGeneration reaches every session host', () => {
	for (const file of ['commands/learn-builtin.ts', 'pals/dispatch.ts']) {
		it(`${file} passes the setting`, () => {
			expect(readFileSync(join(src, file), 'utf8')).toMatch(
				/imageGeneration: \w+(\.config)?\.imageGeneration/,
			)
		})
	}

	it('the shared resolver maps the setting', () => {
		const options = sessionOptionsFromConfig({ imageGeneration: { enabled: false } } as never, {
			cwd: '/w',
		})
		expect(options).toMatchObject({ imageGeneration: { enabled: false } })
	})

	for (const [file, exclusions] of [
		['commands/drain.ts', DRAIN_EXCLUSIONS],
		['schedule/fire/fire.ts', SCHEDULED_EXCLUSIONS],
	] as const) {
		it(`${file} takes it through the resolver and does not exclude it`, () => {
			expect(readFileSync(join(src, file), 'utf8')).toMatch(/\.\.\.oneTurnSessionOptions\(/)
			expect(Object.keys(exclusions)).not.toContain('imageGeneration')
		})
	}
})
