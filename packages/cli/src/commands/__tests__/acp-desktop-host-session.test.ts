import { withSessionChildMarker } from '@namzu/sdk'
import { afterEach, expect, it, vi } from 'vitest'

import { desktopHostRefusal, runAcpCommand } from '../acp.js'
import type { CommandContext } from '../types.js'

afterEach(() => {
	vi.restoreAllMocks()
})

it('does not refuse a desktop host the app started', () => {
	expect(desktopHostRefusal({}, () => false)).toBeUndefined()
	expect(desktopHostRefusal({ PATH: '/usr/bin' }, () => false)).toBeUndefined()
})

it('refuses a desktop host a running session started', () => {
	expect(desktopHostRefusal(withSessionChildMarker({}))).toMatch(/inside a session/)
})

it('refuses when an ancestor started by a session, though the environment was cleared', () => {
	expect(desktopHostRefusal({}, () => true)).toMatch(/inside a session/)
})

it('exits before it opens the transport when a session started `acp --desktop`', async () => {
	const written: string[] = []
	vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
		written.push(String(chunk))
		return true
	}) as typeof process.stderr.write)
	// The context is never read: the refusal comes first.
	const code = await runAcpCommand({} as CommandContext, true, withSessionChildMarker({}))
	expect(code).toBe(1)
	expect(written.join('')).toMatch(
		/cannot be started from inside a session\. Start it from the app or from your own terminal\./,
	)
})
