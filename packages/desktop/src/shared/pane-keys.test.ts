import { describe, expect, it } from 'vitest'
import { isTerminalAppChord } from '../renderer/terminal-keys.js'
import { paneChord, paneFocusChord } from './pane-keys.js'

const key = (over: Partial<Parameters<typeof paneChord>[0]>) => ({
	key: '',
	code: '',
	ctrlKey: false,
	metaKey: false,
	shiftKey: false,
	altKey: false,
	...over,
})

describe('the pane chords', () => {
	it('maps the three keys and leaves Changes and Session without one', () => {
		expect(paneChord(key({ ctrlKey: true, key: "'", code: 'Quote' }), false)).toBe('terminal')
		expect(paneChord(key({ ctrlKey: true, shiftKey: true, key: 'B', code: 'KeyB' }), false)).toBe(
			'browser',
		)
		expect(paneChord(key({ ctrlKey: true, shiftKey: true, key: 'F', code: 'KeyF' }), false)).toBe(
			'files',
		)
		expect(paneChord(key({ metaKey: true, key: "'", code: 'Quote' }), true)).toBe('terminal')
	})

	it('does not take the keys the window already has', () => {
		// Ctrl+B is the sidebar, Ctrl+F is find in a terminal, Ctrl+Shift+A archives.
		expect(paneChord(key({ ctrlKey: true, key: 'b', code: 'KeyB' }), false)).toBeUndefined()
		expect(paneChord(key({ ctrlKey: true, key: 'f', code: 'KeyF' }), false)).toBeUndefined()
		expect(
			paneChord(key({ ctrlKey: true, shiftKey: true, key: 'A', code: 'KeyA' }), false),
		).toBeUndefined()
		expect(
			paneChord(key({ ctrlKey: true, altKey: true, key: "'", code: 'Quote' }), false),
		).toBeUndefined()
		expect(paneChord(key({ metaKey: true, key: "'", code: 'Quote' }), false)).toBeUndefined()
	})

	it('travels on from inside a terminal instead of reaching the program', () => {
		const quote = key({ ctrlKey: true, key: "'", code: 'Quote' })
		expect(isTerminalAppChord(quote, false)).toBe(true)
		expect(
			isTerminalAppChord(key({ ctrlKey: true, shiftKey: true, key: 'F', code: 'KeyF' }), false),
		).toBe(true)
		expect(isTerminalAppChord(key({ ctrlKey: true, key: 'c', code: 'KeyC' }), false)).toBe(false)
	})
})

describe('pane focus chords', () => {
	it.each([false, true])(
		'maps all three chords and passes them through the terminal (mac=%s)',
		(mac) => {
			for (const [code, action] of [
				['KeyJ', 'next-pane'],
				['KeyH', 'previous-pane'],
				['KeyM', 'focus-conversation'],
			]) {
				const chord = key({ code, ctrlKey: !mac, metaKey: mac, shiftKey: true })
				expect(paneFocusChord(chord, mac)).toBe(action)
				expect(isTerminalAppChord(chord, mac)).toBe(true)
				expect(paneFocusChord(chord, !mac)).toBeUndefined()
			}
		},
	)

	it('leaves AltGr text and ordinary typing alone', () => {
		const chord = key({ code: 'KeyJ', ctrlKey: true, shiftKey: true })
		expect(paneFocusChord({ ...chord, altKey: true }, false)).toBeUndefined()
		expect(
			paneFocusChord({ ...chord, getModifierState: (name) => name === 'AltGraph' }, false),
		).toBeUndefined()
		expect(paneFocusChord(key({ code: 'KeyJ' }), false)).toBeUndefined()
	})
})
