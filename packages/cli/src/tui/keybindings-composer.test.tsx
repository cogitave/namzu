/** A key the person rebound acts in the message box; the key it left stops acting. */

import { render } from 'ink-testing-library'
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { Composer } from './Composer.js'
import { parseKeybindings } from './keybindings.js'
import { setKeyOverrides } from './keymap.js'

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

afterEach(() => setKeyOverrides(new Map()))

it('Ctrl+Q switches thinking once chat:thinkingToggle is bound to it, and Alt+T no longer does', async () => {
	setKeyOverrides(parseKeybindings('{"Chat":{"chat:thinkingToggle":"ctrl+q"}}').overrides)
	const toggled = vi.fn()
	const app = render(
		React.createElement(Composer, { onSubmit: () => {}, history: [], onToggleThinking: toggled }),
	)
	await tick()
	app.stdin.write('\x11')
	await tick()
	expect(toggled).toHaveBeenCalledTimes(1)
	app.stdin.write('\x1bt')
	await tick()
	expect(toggled).toHaveBeenCalledTimes(1)
	app.unmount()
})
