import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DesktopSettingsStore } from './desktop-settings.js'
import { tabMenuItems } from './tab-menu.js'

it('loads an older file, saves overrides and keeps the file readable by older settings readers', () => {
	const dir = mkdtempSync(join(tmpdir(), 'desktop-command-shortcuts-'))
	try {
		const file = join(dir, 'desktop-settings.json')
		const older = { version: 1, startup: 'home', lastSettingsSection: 'terminal' }
		writeFileSync(file, JSON.stringify(older))
		const store = new DesktopSettingsStore({ file })
		expect(store.get().commandShortcuts).toEqual({})
		const shortcuts = { 'toggle-files': 'Ctrl+F9', 'close-tab': '' }
		store.set({ commandShortcuts: { ...shortcuts, unknown: 'Ctrl+F8' } })
		expect(new DesktopSettingsStore({ file }).get().commandShortcuts).toEqual(shortcuts)
		// The previous reader projects known keys and validates each value independently.
		const raw = JSON.parse(readFileSync(file, 'utf8'))
		const legacy = Object.fromEntries(Object.keys(older).map((key) => [key, raw[key]]))
		expect(legacy).toEqual(older)
		expect(() =>
			store.set({
				commandShortcuts: { 'toggle-files': 'Ctrl+F9', 'toggle-browser': 'Ctrl+F9' },
			}),
		).toThrow(/Toggle (Browser|Files) pane/)
		expect(new DesktopSettingsStore({ file }).get().commandShortcuts).toEqual(shortcuts)
		store.set({ commandShortcuts: {} })
		expect(new DesktopSettingsStore({ file }).get().commandShortcuts).toEqual({})
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

it('updates menu accelerator hints without registering another handler for an override', () => {
	const [close, next] = tabMenuItems('linux', () => {}, { 'close-tab': 'Ctrl+F9', 'next-tab': '' })
	expect(close).toMatchObject({ accelerator: 'Ctrl+F9', registerAccelerator: false })
	expect(next?.accelerator).toBeUndefined()
})
