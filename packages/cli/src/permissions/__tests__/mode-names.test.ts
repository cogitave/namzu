import { describe, expect, it } from 'vitest'

import { PERMISSION_MODE_NAMES, PERMISSION_MODE_WORDS } from '../mode-names.js'
import { PERMISSION_MODES, permissionModeFromName, permissionModeName } from '../mode.js'
import { permissionSettingsProblem, splitPermissionsTable } from '../settings.js'

describe('the permission modes the root command lists', () => {
	it('are the modes a person can choose, in the same order, under the CLI’s words', () => {
		expect(PERMISSION_MODE_NAMES.map((name) => permissionModeFromName(name))).toEqual([
			...PERMISSION_MODES,
		])
	})

	it('give the CLI’s `auto` to the kernel’s classifier and keep the kernel’s own `auto` unnamed', () => {
		expect(permissionModeFromName('auto')).toBe('classify')
		expect(permissionModeFromName('bypass')).toBe('bypass')
		expect(permissionModeFromName('classify')).toBeUndefined()
		expect(permissionModeFromName('unattended')).toBeUndefined()
		expect(permissionModeName('classify')).toBe('auto')
		expect(permissionModeName('auto')).toBe('unattended')
		expect(permissionModeName('accept-edits')).toBe('accept-edits')
	})

	it('read only the words in the table, never an inherited property', () => {
		expect(permissionModeFromName('constructor')).toBeUndefined()
		expect(permissionModeFromName('__proto__')).toBeUndefined()
		expect(permissionModeFromName(undefined)).toBeUndefined()
	})
})

describe('the documented camel-case spellings', () => {
	it('mean the modes they are named for, and dontAsk means strict', () => {
		expect(permissionModeFromName('default')).toBe('prompt')
		expect(permissionModeFromName('acceptEdits')).toBe('accept-edits')
		expect(permissionModeFromName('bypassPermissions')).toBe('bypass')
		expect(permissionModeFromName('dontAsk')).toBe('strict')
		expect(permissionModeFromName('plan')).toBe('plan')
		expect(permissionModeFromName('auto')).toBe('classify')
	})

	it('are listed with the names the flag accepts, and nothing else is', () => {
		expect(PERMISSION_MODE_WORDS).toEqual(expect.arrayContaining(['dontAsk', 'acceptEdits']))
		expect(permissionModeFromName('DontAsk')).toBeUndefined()
		expect(permissionModeFromName('toString')).toBeUndefined()
	})

	it('are read in permissions.defaultMode, and the operator-only rule still sees the canonical name', () => {
		expect(permissionSettingsProblem({ defaultMode: 'dontAsk' })).toBeUndefined()
		expect(permissionSettingsProblem({ defaultMode: 'nope' })?.message).toContain('dontAsk')
		const { settings } = splitPermissionsTable(
			{ defaultMode: 'bypassPermissions' },
			'workspace',
			'the project file',
		)
		expect(settings.defaultMode).toBeUndefined()
		expect(settings.ignored?.join(' ')).toContain('"bypass"')
		expect(
			splitPermissionsTable({ defaultMode: 'acceptEdits' }, 'workspace', 'f').settings.defaultMode,
		).toBe('accept-edits')
	})
})
