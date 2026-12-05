import { describe, expect, it } from 'vitest'

import { formatRefusal } from './format-support.js'

describe('formatRefusal', () => {
	it.each([
		'acp',
		'computer',
		'config',
		'doctor',
		'drain',
		'eval',
		'exec',
		'extension',
		'github',
		'learn',
		'send',
		'serve',
		'state',
	])('lets %s through with json and yaml', (command) => {
		expect(formatRefusal(command, 'json')).toBeUndefined()
		expect(formatRefusal(command, 'yaml')).toBeUndefined()
	})

	it.each(['agents', 'resume', 'watch', 'workspaces'])(
		'refuses structured formats for %s and accepts text or an absent format',
		(command) => {
			expect(formatRefusal(command, 'json')).toContain(
				`namzu ${command} does not support --format json`,
			)
			expect(formatRefusal(command, 'yaml')).toContain(
				`namzu ${command} does not support --format yaml`,
			)
			expect(formatRefusal(command, 'text')).toBeUndefined()
			expect(formatRefusal(command, undefined)).toBeUndefined()
		},
	)
})
