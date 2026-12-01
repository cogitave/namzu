import { describe, expect, it, vi } from 'vitest'

const asked = vi.hoisted(() => ({ calls: 0, answer: 'C:\\Users\\Arda' as string | null }))

vi.mock('../providers/windows-home.js', () => ({
	freshWindowsProfile: async () => {
		asked.calls += 1
		return asked.answer
	},
}))

import { systemSecretDeps } from './computer-secret.js'

describe('the roster secret asks for the Windows profile through the shared lookup', () => {
	it('answers the profile question from the one shared ask, never by a spawn of its own', async () => {
		const deps = systemSecretDeps(() => undefined)
		expect(await deps.exec('cmd.exe', ['/c', 'echo %USERPROFILE%'])).toBe('C:\\Users\\Arda')
		expect(asked.calls).toBe(1)
	})

	it('answers nothing when the lookup has no home, so the native copy is used', async () => {
		asked.answer = null
		const deps = systemSecretDeps(() => undefined)
		expect(await deps.exec('cmd.exe', ['/c', 'echo %USERPROFILE%'])).toBeUndefined()
	})
})
