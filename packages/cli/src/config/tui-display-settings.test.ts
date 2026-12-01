import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { ConfigValueError, loadConfig } from './load.js'
import { findSetting } from './setting-cli.js'

function load(user?: string, project?: string) {
	const home = mkdtempSync(join(tmpdir(), 'namzu-home-'))
	mkdirSync(join(home, '.namzu'), { recursive: true })
	if (user !== undefined) writeFileSync(join(home, '.namzu', 'config.yaml'), user)
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-cwd-'))
	if (project !== undefined) {
		mkdirSync(join(cwd, '.namzu'), { recursive: true })
		writeFileSync(join(cwd, '.namzu', 'config.yaml'), project)
	}
	return loadConfig({ home, cwd, env: {}, managedPath: join(cwd, 'managed.json') })
}

describe('tui.maxProseWidth and tui.terminalProgressBar', () => {
	it('are absent by default', () => {
		expect(load().tui?.maxProseWidth).toBeUndefined()
		expect(load().tui?.terminalProgressBar).toBeUndefined()
	})
	it('read valid values', () => {
		const tui = load('tui:\n  maxProseWidth: 80\n  terminalProgressBar: true\n').tui
		expect(tui?.maxProseWidth).toBe(80)
		expect(tui?.terminalProgressBar).toBe(true)
	})
	it('refuse a width under 40 and a non-boolean, naming the key', () => {
		expect(() => load('tui:\n  maxProseWidth: 39\n')).toThrow(ConfigValueError)
		expect(() => load('tui:\n  maxProseWidth: 80.5\n')).toThrow(/maxProseWidth/u)
		expect(() => load('tui:\n  terminalProgressBar: "yes"\n')).toThrow(/terminalProgressBar/u)
	})
	it('are the operator taste: a project file cannot set them', () => {
		const tui = load(undefined, 'tui:\n  maxProseWidth: 50\n  terminalProgressBar: true\n').tui
		expect(tui?.maxProseWidth).toBeUndefined()
		expect(tui?.terminalProgressBar).toBeUndefined()
	})
	it('are described settings', () => {
		expect(findSetting('tui.maxProseWidth')?.label).toBe('Maximum prose width')
		expect(findSetting('tui.terminalProgressBar')?.label).toBe('Terminal progress bar')
	})
})
