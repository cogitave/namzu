import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'

import {
	installEnterSplit,
	installReplayGuard,
	markerTail,
	splitTypedKeys,
} from '../early-input.js'

/** A stream that hands out the chunks it was given, one per read, and then null. */
function fakeStream(chunks: string[]) {
	const queue = [...chunks]
	const unshifted: unknown[] = []
	const emitter = new EventEmitter()
	return {
		read: (): string | null => queue.shift() ?? null,
		unshift: (chunk: unknown): void => {
			unshifted.push(chunk)
		},
		emit: (event: 'readable') => emitter.emit(event),
		emitter,
		unshifted,
		push: (chunk: string) => queue.push(chunk),
	}
}

describe('the replay guard', () => {
	it('drops an unshift that is only the keys already read', () => {
		const stream = fakeStream(['h', 'e'])
		installReplayGuard(stream)
		stream.read()
		stream.read()
		// Ink's keyboard check puts back what its `data` listener saw: the same two keys.
		stream.unshift(new TextEncoder().encode('he'))
		expect(stream.unshifted).toEqual([])
	})

	it('does not count the terminal’s answer to the keyboard query as typed', () => {
		const stream = fakeStream(['h', '\u001b[?0u', 'e'])
		installReplayGuard(stream)
		stream.read()
		stream.read()
		stream.read()
		stream.unshift(new TextEncoder().encode('he'))
		expect(stream.unshifted).toEqual([])
	})

	it('lets an unshift through when it is anything else', () => {
		const stream = fakeStream(['h'])
		installReplayGuard(stream)
		stream.read()
		const other = new TextEncoder().encode('hx')
		stream.unshift(other)
		expect(stream.unshifted).toEqual([other])
	})

	it('stops watching after its window, and an unshift then goes through', () => {
		let at = 0
		const stream = fakeStream(['h', 'e'])
		installReplayGuard(stream, () => at)
		stream.read()
		at = 10_000
		stream.read()
		const later = new TextEncoder().encode('he')
		stream.unshift(later)
		expect(stream.unshifted).toEqual([later])
	})

	it('puts the stream back as it was when undone', () => {
		const stream = fakeStream(['h'])
		const read = stream.read
		const unshift = stream.unshift
		installReplayGuard(stream)()
		expect(stream.read).toBe(read)
		expect(stream.unshift).toBe(unshift)
	})
})

const ESC = '\u001b'

describe('splitting the keys of one read', () => {
	const keysOf = (chunk: string, inPaste = false) => splitTypedKeys(chunk, inPaste).keys

	it('splits text and the Enters typed with it into one key each', () => {
		expect(keysOf('hello\r')).toEqual(['hello', '\r'])
		expect(keysOf('héllo wörld\r')).toEqual(['héllo wörld', '\r'])
		expect(keysOf('hello\rsecond\r')).toEqual(['hello', '\r', 'second', '\r'])
		expect(keysOf('one\rtwo')).toEqual(['one', '\r', 'two'])
		expect(keysOf('\rtwo')).toEqual(['\r', 'two'])
		expect(keysOf('\r\rok')).toEqual(['\r', '\r', 'ok'])
		expect(keysOf('\r\r')).toEqual(['\r', '\r'])
	})

	it('hands an Enter and the escape sequences around it over as keys of their own', () => {
		expect(keysOf(`hello\r${ESC}[A`)).toEqual(['hello', '\r', `${ESC}[A`])
		expect(keysOf(`${ESC}[D\r${ESC}[1;5C`)).toEqual([`${ESC}[D`, '\r', `${ESC}[1;5C`])
		expect(keysOf(`a${ESC}OP\rb`)).toEqual(['a', `${ESC}OP`, '\r', 'b'])
		expect(keysOf(`x\r${ESC}[13;2u`)).toEqual(['x', '\r', `${ESC}[13;2u`])
		// Alt plus Enter is one key, not an Escape and an Enter: with no other Enter, nothing to split.
		expect(keysOf(`hello${ESC}\rmore`)).toBeNull()
		expect(keysOf(`hello${ESC}\rmore\r`)).toEqual(['hello', `${ESC}\r`, 'more', '\r'])
		// A sequence cut short by the end of the read stays whole as far as it goes.
		expect(keysOf(`go\r${ESC}[`)).toEqual(['go', '\r', `${ESC}[`])
	})

	it('keeps a bracketed paste whole, carriage returns inside it as text', () => {
		const paste = `${ESC}[200~line one\rline two\r${ESC}[201~`
		expect(keysOf(paste)).toBeNull()
		expect(keysOf(`before${paste}`)).toBeNull()
		expect(keysOf(`${paste}\r`)).toEqual([paste, '\r'])
		expect(keysOf(`go\r${paste}tail`)).toEqual(['go', '\r', paste, 'tail'])
	})

	it('follows a paste that arrives in several reads', () => {
		const first = splitTypedKeys(`${ESC}[200~one\r`)
		expect(first).toEqual({ keys: null, inPaste: true })
		// The middle of the paste is not typing, whatever it holds.
		expect(splitTypedKeys('two\rthree\r', true)).toEqual({ keys: null, inPaste: true })
		// The read that ends the paste hands the paste over whole and the Enter after it as a key.
		const last = splitTypedKeys(`four\r${ESC}[201~\rnext`, true)
		expect(last).toEqual({
			keys: [`four\r${ESC}[201~`, '\r', 'next'],
			inPaste: false,
		})
	})

	it('leaves a read that holds no Enter outside a paste as it was', () => {
		expect(keysOf('hello')).toBeNull()
		expect(keysOf('\r')).toBeNull()
		expect(keysOf(`${ESC}[A`)).toBeNull()
		expect(keysOf(`a${ESC}[A`)).toBeNull()
		expect(keysOf('line one\nline two')).toBeNull()
		expect(keysOf('a\tb')).toBeNull()
		expect(keysOf(ESC)).toBeNull()
	})
})

describe('a paste marker cut between two reads', () => {
	it('finds the start of a marker at the end of a read', () => {
		expect(markerTail(`abc${ESC}[20`, `${ESC}[200~`)).toBe(`${ESC}[20`)
		expect(markerTail(`abc${ESC}`, `${ESC}[201~`)).toBe(ESC)
		expect(markerTail(`abc${ESC}[200~`, `${ESC}[200~`)).toBe('')
		expect(markerTail('abc', `${ESC}[200~`)).toBe('')
	})
})

describe('the Enter split', () => {
	it('hands text and Enter over as two reads', () => {
		const stream = fakeStream(['hello\r'])
		installEnterSplit(stream)
		expect(stream.read()).toBe('hello')
		expect(stream.read()).toBe('\r')
		expect(stream.read()).toBeNull()
	})

	it('hands over every key of a chunk with two messages in it', () => {
		const stream = fakeStream(['one\rtwo\r'])
		installEnterSplit(stream)
		expect([stream.read(), stream.read(), stream.read(), stream.read(), stream.read()]).toEqual([
			'one',
			'\r',
			'two',
			'\r',
			null,
		])
	})

	it('tells the reader there is more, in case it stops after the first read', async () => {
		const stream = fakeStream(['hello\r'])
		installEnterSplit(stream)
		let announced = 0
		stream.emitter.on('readable', () => {
			announced += 1
		})
		stream.read()
		await Promise.resolve()
		expect(announced).toBe(1)
	})

	it('can be switched off, and then leaves a chunk as it was', () => {
		let on = true
		const stream = fakeStream(['hello\r', 'again\r'])
		installEnterSplit(stream, () => on)
		expect(stream.read()).toBe('hello')
		on = false
		expect(stream.read()).toBe('\r')
		expect(stream.read()).toBe('again\r')
	})

	it('does not touch a chunk that is a key or plain typing', () => {
		const stream = fakeStream([`${ESC}[A`, 'plain', '\r'])
		installEnterSplit(stream)
		expect(stream.read()).toBe(`${ESC}[A`)
		expect(stream.read()).toBe('plain')
		expect(stream.read()).toBe('\r')
	})

	it('keeps a paste whole when the boundary between two reads cuts its start marker', () => {
		const stream = fakeStream([`hi${ESC}[20`, `0~a\rb\rc${ESC}[201~`, 'x\r'])
		installEnterSplit(stream)
		expect(stream.read()).toBe(`hi${ESC}[20`)
		// The paste's carriage returns are text, not Enters.
		expect(stream.read()).toBe(`0~a\rb\rc${ESC}[201~`)
		expect(stream.read()).toBe('x')
		expect(stream.read()).toBe('\r')
	})

	it('knows a paste has ended when the boundary between two reads cuts its end marker', () => {
		const stream = fakeStream([`${ESC}[200~a\rb${ESC}[20`, '1~hello\r', 'again\r'])
		installEnterSplit(stream)
		expect(stream.read()).toBe(`${ESC}[200~a\rb${ESC}[20`)
		// The rest of the marker, then the typing after the paste, split as typing again.
		expect(stream.read()).toBe('1~')
		expect(stream.read()).toBe('hello')
		expect(stream.read()).toBe('\r')
		expect(stream.read()).toBe('again')
		expect(stream.read()).toBe('\r')
	})

	it('keeps a lone Escape a key and does not wait on it', () => {
		const stream = fakeStream([ESC, 'hello\r'])
		installEnterSplit(stream)
		expect(stream.read()).toBe(ESC)
		expect(stream.read()).toBe('hello')
		expect(stream.read()).toBe('\r')
	})

	it('keeps a paste that arrives in two reads whole, carriage returns and all', () => {
		const stream = fakeStream([`${ESC}[200~a\rb`, `c\r${ESC}[201~`, 'x\r'])
		installEnterSplit(stream)
		expect(stream.read()).toBe(`${ESC}[200~a\rb`)
		expect(stream.read()).toBe(`c\r${ESC}[201~`)
		expect(stream.read()).toBe('x')
		expect(stream.read()).toBe('\r')
	})
})
