import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * A terminal closed or killed leaves no exit to write the compile cache at, so the terminal path
 * in `cli.ts` must ask for the write itself, once the screen module is loaded. The write is
 * unit-tested in `compile-cache.test.ts`; this pins that the terminal path calls it.
 */
describe('the terminal path writes the compile cache', () => {
	it('calls flushCompileCacheWhenIdle right after loading the terminal module', () => {
		const here = dirname(fileURLToPath(import.meta.url))
		const source = readFileSync(join(here, '..', 'cli.ts'), 'utf8')
		const load = source.indexOf("await import('./tui/index.js')")
		expect(load).toBeGreaterThan(-1)
		const call = source.indexOf('flushCompileCacheWhenIdle()', load)
		expect(call).toBeGreaterThan(load)
		// Close to the load: nothing between them may return or hand control to the session.
		expect(source.slice(load, call)).not.toMatch(/launchTui\(/)
	})
})
