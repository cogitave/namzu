import { describe, expect, it } from 'vitest'
import { InputRouter } from '../input.js'
import { DEFAULT_PREFIX, parsePrefix } from '../prefix.js'

describe('parsePrefix', () => {
	it('reads ctrl+letter and ctrl+space, in any case', () => {
		expect(parsePrefix('ctrl+b')).toEqual({ name: 'ctrl+b', byte: '\x02' })
		expect(parsePrefix('Ctrl+A')).toEqual({ name: 'ctrl+a', byte: '\x01' })
		expect(parsePrefix('ctrl + space')).toEqual({
			name: 'ctrl+space',
			byte: '\x00',
		})
	})

	it('refuses keys the session needs or that are other keys', () => {
		for (const bad of [
			'ctrl+c',
			'ctrl+d',
			'ctrl+z',
			'ctrl+i',
			'ctrl+m',
			'ctrl+[',
			'b',
			'alt+b',
			'',
		])
			expect(parsePrefix(bad)).toBeUndefined()
	})
})

describe('InputRouter', () => {
	const router = () => new InputRouter(DEFAULT_PREFIX)

	it('passes typed bytes through untouched, escape sequences included', () => {
		expect(router().feed('hi\x1b[A\r')).toEqual([{ type: 'write', data: 'hi\x1b[A\r' }])
	})

	it('waits for one key after the prefix, keeping what came before it', () => {
		const r = router()
		expect(r.feed('ab\x02')).toEqual([
			{ type: 'write', data: 'ab' },
			{ type: 'mode', mode: 'prefix' },
		])
		expect(r.current).toBe('prefix')
	})

	it('runs the key after the prefix as a command and goes back to the session', () => {
		const r = router()
		expect(r.feed('\x02v')).toEqual([
			{ type: 'mode', mode: 'prefix' },
			{ type: 'mode', mode: 'terminal' },
			{ type: 'nav', key: { kind: 'char', char: 'v' }, from: 'prefix' },
		])
		expect(r.current).toBe('terminal')
		expect(r.feed('x')).toEqual([{ type: 'write', data: 'x' }])
	})

	it('reads shift+tab and tab after the prefix', () => {
		const r = router()
		expect(r.feed('\x02\x1b[Z')[2]).toEqual({
			type: 'nav',
			key: { kind: 'backtab' },
			from: 'prefix',
		})
		expect(r.feed('\x02\t')[2]).toEqual({
			type: 'nav',
			key: { kind: 'tab' },
			from: 'prefix',
		})
	})

	it('sends a literal prefix when it is pressed twice in a row', () => {
		const r = router()
		expect(r.feed('\x02\x02')).toEqual([
			{ type: 'mode', mode: 'prefix' },
			{ type: 'mode', mode: 'terminal' },
			{ type: 'write', data: '\x02' },
		])
	})

	it('cancels the prefix on escape without sending anything', () => {
		const r = router()
		r.feed('\x02')
		expect(r.feed('\x1b')).toEqual([{ type: 'mode', mode: 'terminal' }])
	})

	it('starts the resize and navigate modes, which last until escape or enter', () => {
		const r = router()
		expect(r.feed('\x02r')).toEqual([
			{ type: 'mode', mode: 'prefix' },
			{ type: 'mode', mode: 'resize' },
			{ type: 'nav', key: { kind: 'char', char: 'r' }, from: 'prefix' },
		])
		expect(r.feed('hl\x1b[A')).toEqual([
			{ type: 'nav', key: { kind: 'char', char: 'h' }, from: 'resize' },
			{ type: 'nav', key: { kind: 'char', char: 'l' }, from: 'resize' },
			{ type: 'nav', key: { kind: 'up' }, from: 'resize' },
		])
		expect(r.feed('\x1b')).toEqual([{ type: 'mode', mode: 'terminal' }])
		r.feed('\x02w')
		expect(r.current).toBe('navigate')
		expect(r.feed('j\r')).toEqual([
			{ type: 'nav', key: { kind: 'char', char: 'j' }, from: 'navigate' },
			{ type: 'mode', mode: 'terminal' },
		])
	})

	it('reads the prefix as a prefix while the sidebar is focused, and does not send a literal one', () => {
		const r = router()
		r.enterNavigate()
		expect(r.feed('\x02q')).toEqual([
			{ type: 'mode', mode: 'prefix' },
			{ type: 'mode', mode: 'terminal' },
			{ type: 'nav', key: { kind: 'char', char: 'q' }, from: 'prefix' },
		])
		r.enterNavigate()
		expect(r.feed('\x02\x02')).toEqual([
			{ type: 'mode', mode: 'prefix' },
			{ type: 'mode', mode: 'terminal' },
			{ type: 'write', data: '\x02' },
		])
	})

	it('swallows unknown escape sequences whole in a mode', () => {
		const r = router()
		r.feed('\x02r')
		expect(r.feed('\x1b[1;5C')).toEqual([
			{ type: 'nav', key: { kind: 'char', char: '' }, from: 'resize' },
		])
	})

	it('does not read the prefix inside a bracketed paste, even across chunks', () => {
		const r = router()
		expect(r.feed('\x1b[200~a\x02')).toEqual([{ type: 'write', data: '\x1b[200~a\x02' }])
		expect(r.feed('b\x1b[201~')).toEqual([{ type: 'write', data: 'b\x1b[201~' }])
		expect(r.feed('\x02')).toEqual([{ type: 'mode', mode: 'prefix' }])
	})

	it('follows a changed prefix', () => {
		const r = new InputRouter(parsePrefix('ctrl+space') as never)
		expect(r.feed('\x02')).toEqual([{ type: 'write', data: '\x02' }])
		expect(r.feed('\x00')).toEqual([{ type: 'mode', mode: 'prefix' }])
	})

	it('reads pointer reports in every mode and keeps them out of the session', () => {
		const r = router()
		expect(r.feed('a\x1b[<0;12;3Mb')).toEqual([
			{ type: 'write', data: 'a' },
			{ type: 'mouse', mouse: { kind: 'press', x: 11, y: 2 } },
			{ type: 'write', data: 'b' },
		])
		expect(r.feed('\x1b[<0;12;3m')).toEqual([
			{ type: 'mouse', mouse: { kind: 'release', x: 11, y: 2 } },
		])
		expect(r.feed('\x1b[<32;13;3M')).toEqual([
			{ type: 'mouse', mouse: { kind: 'drag', x: 12, y: 2 } },
		])
		expect(r.feed('\x1b[<64;1;1M\x1b[<65;1;1M')).toEqual([
			{ type: 'mouse', mouse: { kind: 'wheel-up', x: 0, y: 0 } },
			{ type: 'mouse', mouse: { kind: 'wheel-down', x: 0, y: 0 } },
		])
		r.feed('\x02r')
		expect(r.feed('\x1b[<0;2;2M')).toEqual([
			{ type: 'mouse', mouse: { kind: 'press', x: 1, y: 1 } },
		])
		expect(r.current).toBe('resize')
	})

	it('waits for the rest of a pointer report that arrived in two pieces', () => {
		const r = router()
		expect(r.feed('x\x1b[<0;1')).toEqual([{ type: 'write', data: 'x' }])
		expect(r.feed('2;3M')).toEqual([{ type: 'mouse', mouse: { kind: 'press', x: 11, y: 2 } }])
	})

	it('hands every key to the host while capturing, in any mode', () => {
		const r = router()
		r.capture(true)
		expect(r.feed('a\x7f\r\x1b\x02')).toEqual([
			{ type: 'nav', key: { kind: 'char', char: 'a' }, from: 'text' },
			{ type: 'nav', key: { kind: 'backspace' }, from: 'text' },
			{ type: 'nav', key: { kind: 'enter' }, from: 'text' },
			{ type: 'nav', key: { kind: 'escape' }, from: 'text' },
		])
		expect(r.current).toBe('terminal')
		r.capture(false)
		expect(r.feed('x')).toEqual([{ type: 'write', data: 'x' }])
	})

	it('reads the right button as a context request and ignores its motion and release', () => {
		const r = router()
		expect(r.feed('\x1b[<2;5;6M')).toEqual([
			{ type: 'mouse', mouse: { kind: 'context', x: 4, y: 5 } },
		])
		expect(r.feed('\x1b[<2;5;6m')).toEqual([
			{ type: 'mouse', mouse: { kind: 'other', x: 4, y: 5 } },
		])
		expect(r.feed('\x1b[<34;5;6M')).toEqual([
			{ type: 'mouse', mouse: { kind: 'other', x: 4, y: 5 } },
		])
	})

	it('lets control-c through while capturing, as the key that clears a field', () => {
		const r = router()
		r.capture(true)
		expect(r.feed('\x03\x01')).toEqual([
			{ type: 'nav', key: { kind: 'char', char: '\x03' }, from: 'text' },
		])
	})

	describe('with the agents screen up', () => {
		const screen = () => {
			const r = router()
			r.setScreenKeys(true)
			return r
		}

		it('takes the keyboard off the session: it rests on the screen, and every byte is a key', () => {
			const r = screen()
			expect(r.current).toBe('navigate')
			expect(r.feed('ab')).toEqual([
				{ type: 'nav', key: { kind: 'char', char: 'a' }, from: 'navigate' },
				{ type: 'nav', key: { kind: 'char', char: 'b' }, from: 'navigate' },
			])
		})

		it('delivers escape and enter as keys instead of handing the keyboard to a session', () => {
			const r = screen()
			expect(r.feed('\x1b\r')).toEqual([
				{ type: 'nav', key: { kind: 'escape' }, from: 'navigate' },
				{ type: 'nav', key: { kind: 'enter' }, from: 'navigate' },
			])
			expect(r.current).toBe('navigate')
		})

		it('runs the key after the prefix and returns to the screen, never to a session', () => {
			const r = screen()
			expect(r.feed('\x02p')).toEqual([
				{ type: 'mode', mode: 'prefix' },
				{ type: 'mode', mode: 'navigate' },
				{ type: 'nav', key: { kind: 'char', char: 'p' }, from: 'prefix' },
			])
			expect(r.current).toBe('navigate')
			// The prefix twice writes nothing to a session.
			expect(r.feed('\x02\x02')).toEqual([
				{ type: 'mode', mode: 'prefix' },
				{ type: 'mode', mode: 'navigate' },
			])
			// An escape after the prefix cancels it.
			r.feed('\x02')
			r.feed('\x1b')
			expect(r.current).toBe('navigate')
		})

		it('hands a bracketed paste over as one block, even across chunks and with Enter or Esc inside', () => {
			const r = screen()
			expect(r.feed('\x1b[200~line one\r')).toEqual([])
			expect(r.feed('line\x1btwo\x1b[201~x')).toEqual([
				{ type: 'paste', text: 'line one\rline\x1btwo' },
				{ type: 'nav', key: { kind: 'char', char: 'x' }, from: 'navigate' },
			])
		})

		it('gives the old behaviour back once the screen is off', () => {
			const r = screen()
			r.setScreenKeys(false)
			r.focus()
			expect(r.feed('x')).toEqual([{ type: 'write', data: 'x' }])
		})
	})
})
