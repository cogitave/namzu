import { describe, expect, it } from 'vitest'

import { runsLines } from './install-preview.js'
import type { PluginSurface } from './surface.js'

const empty: PluginSurface = {
	hooks: [],
	fileHooks: [],
	mcpLocal: [],
	mcpRemote: [],
	modules: [],
	allowedTools: [],
	scripts: [],
	unpinnedDownload: false,
}

describe('what runs, in the install preview', () => {
	it('lists every script, however many there are', () => {
		const scripts = Array.from({ length: 30 }, (_, i) => ({
			path: `bin/s${String(i).padStart(2, '0')}.sh`,
			bytes: 10,
			exec: true,
		}))
		const lines = runsLines({ ...empty, scripts })
		expect(lines).toHaveLength(30)
		expect(lines.at(-1)).toContain('bin/s29.sh')
		expect(lines.join('\n')).not.toContain('more')
	})

	it('names a tools module as JavaScript that runs inside the session, not a script', () => {
		const lines = runsLines({
			...empty,
			modules: [{ path: 'lib/x.js', tool: true }],
			scripts: [{ path: 'lib/x.js', bytes: 20, exec: false }],
		})
		const module = lines.find((line) => line.trimStart().startsWith('module'))
		expect(module).toContain('lib/x.js')
		expect(module).toContain('runs inside the session')
		expect(lines.find((line) => line.trimStart().startsWith('script'))).toContain(
			'also imported as a module',
		)
	})
})
