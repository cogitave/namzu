import { describe, expect, it } from 'vitest'

import { formatRefusal } from './format-support.js'

describe('formatRefusal', () => {
	it('lets text, an absent format and the commands that print data through', () => {
		expect(formatRefusal('exec', 'text')).toBeUndefined()
		expect(formatRefusal('exec', undefined)).toBeUndefined()
		expect(formatRefusal('doctor', 'json')).toBeUndefined()
		expect(formatRefusal('config', 'yaml')).toBeUndefined()
		expect(formatRefusal('state', 'json')).toBeUndefined()
	})

	it('refuses a text-only command under json and yaml, naming the command and the format', () => {
		expect(formatRefusal('watch', 'json')).toContain('namzu watch does not support --format json')
		expect(formatRefusal('exec', 'yaml')).toContain('--format yaml')
		expect(formatRefusal('exec', 'json')).toContain('namzu exec --json')
	})
})
