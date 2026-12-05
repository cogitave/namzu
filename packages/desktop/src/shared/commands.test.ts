import { describe, expect, it } from 'vitest'
import {
	COMMANDS,
	COMMAND_IDS,
	type CommandId,
	commandBindings,
	commandPressed,
	readCommandShortcuts,
	shortcutConflict,
} from './commands.js'

const key = { key: 'F9', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }
const platforms = [false, true]
const pairs = COMMAND_IDS.flatMap((left, index) =>
	COMMAND_IDS.slice(index + 1).map((right) => [left, right] as const),
)

describe('command shortcut registry', () => {
	it('reads fields that live on the prototype, as a real KeyboardEvent keeps them', () => {
		class FakeKeyboardEvent {
			get key() {
				return 'k'
			}
			get ctrlKey() {
				return true
			}
			get altKey() {
				return false
			}
			get shiftKey() {
				return false
			}
			get metaKey() {
				return false
			}
			get code() {
				return 'KeyK'
			}
		}
		expect(commandPressed('command-palette', new FakeKeyboardEvent(), false)).toBe(true)
		expect(commandPressed('toggle-sidebar', new FakeKeyboardEvent(), false)).toBe(false)
	})

	for (const mac of platforms) {
		it(`validates and dispatches every default (${mac ? 'Mac' : 'other platforms'})`, () => {
			for (const id of COMMAND_IDS) {
				expect(shortcutConflict(id, {}, mac), id).toBeUndefined()
				for (const binding of commandBindings(id, mac)) {
					const parts = binding.split('+')
					const event = {
						key: parts.pop(),
						ctrlKey: parts.includes('Ctrl'),
						altKey: parts.includes('Alt'),
						shiftKey: parts.includes('Shift'),
						metaKey: parts.includes('Super'),
					}
					expect(readCommandShortcuts({ [id]: binding }), id).toEqual({ [id]: binding })
					expect(commandPressed(id, event, mac), id).toBe(true)
					expect(commandPressed(id, event, mac, { [id]: '' }), id).toBe(false)
				}
			}
		})
	}

	it('checks both directions for every pair of commands', () => {
		const forwarded = new Set<CommandId>([
			'new-terminal',
			'terminal-right',
			'open-settings',
			'open-support-logs',
			'toggle-terminal',
			'toggle-browser',
			'toggle-files',
			'close-tab',
			'reopen-closed-tab',
			'next-tab',
			'previous-tab',
			'move-tab-left',
			'move-tab-right',
			'select-tab-1',
			'select-tab-2',
			'select-tab-3',
			'select-tab-4',
			'select-tab-5',
			'select-tab-6',
			'select-tab-7',
			'select-tab-8',
			'select-tab-9',
		])
		for (const [left, right] of pairs) {
			const a = COMMANDS[left].scope
			const b = COMMANDS[right].scope
			const conflict =
				a === b ||
				(a === 'Terminal' && forwarded.has(right)) ||
				(b === 'Terminal' && forwarded.has(left))
			const overrides = { [left]: 'Ctrl+F24', [right]: 'Ctrl+F24' }
			expect(shortcutConflict(left, overrides, false), `${left} and ${right}`).toBe(
				conflict ? right : undefined,
			)
			expect(shortcutConflict(right, overrides, true), `${right} and ${left}`).toBe(
				conflict ? left : undefined,
			)
		}
	})

	it('ignores AltGr and IME even when the underlying press is bound', () => {
		const override = { 'toggle-files': 'Ctrl+Alt+F9' }
		const press = { ...key, ctrlKey: true, altKey: true }
		expect(commandPressed('toggle-files', press, false, override)).toBe(true)
		expect(
			commandPressed(
				'toggle-files',
				{ ...press, getModifierState: (name) => name === 'AltGraph' },
				false,
				override,
			),
		).toBe(false)
		expect(commandPressed('toggle-files', { ...press, isComposing: true }, false, override)).toBe(
			false,
		)
		expect(commandPressed('toggle-files', { ...press, keyCode: 229 }, false, override)).toBe(false)
	})

	it('drops unknown ids and malformed bindings', () => {
		expect(
			readCommandShortcuts({
				'toggle-browser': 'Ctrl+F9',
				'toggle-files': '',
				'close-tab': 'Ctrl+Ctrl+W',
				'next-tab': [],
				unknown: 'Ctrl+S',
			}),
		).toEqual({ 'toggle-browser': 'Ctrl+F9', 'toggle-files': '' })
	})
})
