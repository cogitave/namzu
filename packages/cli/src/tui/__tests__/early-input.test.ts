import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'

import { installEnterSplit, installReplayGuard, splitTextAndEnter } from '../early-input.js'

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

describe('splitting typed text from its Enter', () => {
	it('splits printable text and Enters read together into one key each, and nothing else', () => {
		expect(splitTextAndEnter('hello\r')).toEqual(['hello', '\r'])
		expect(splitTextAndEnter('héllo wörld\r')).toEqual(['héllo wörld', '\r'])
		expect(splitTextAndEnter('hello\rsecond\r')).toEqual(['hello', '\r', 'second', '\r'])
		expect(splitTextAndEnter('\r\rok')).toEqual(['\r', '\r', 'ok'])
		// A single key is already a key; text with no Enter is typing as it was.
		expect(splitTextAndEnter('\r')).toBeNull()
		expect(splitTextAndEnter('hello')).toBeNull()
		// Anything with another control byte is left alone, a paste marker and an Escape included.
		expect(splitTextAndEnter('line one\nline two\r')).toBeNull()
		expect(splitTextAndEnter('\u001b[200~pasted\u001b[201~\r')).toBeNull()
		expect(splitTextAndEnter('lo there\r\u001b')).toBeNull()
		expect(splitTextAndEnter('a\tb\r')).toBeNull()
	})
})

describe('the Enter split', () => {
	it('hands text and Enter over as two reads while the start is open', () => {
		const stream = fakeStream(['hello\r'])
		installEnterSplit(stream, () => true)
		expect(stream.read()).toBe('hello')
		expect(stream.read()).toBe('\r')
		expect(stream.read()).toBeNull()
	})

	it('hands over every key of a chunk with two messages in it', () => {
		const stream = fakeStream(['one\rtwo\r'])
		installEnterSplit(stream, () => true)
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
		installEnterSplit(stream, () => true)
		let announced = 0
		stream.emitter.on('readable', () => {
			announced += 1
		})
		stream.read()
		await Promise.resolve()
		expect(announced).toBe(1)
	})

	it('leaves everything as it was once the start is over', () => {
		let open = true
		const stream = fakeStream(['hello\r', 'again\r'])
		installEnterSplit(stream, () => open)
		expect(stream.read()).toBe('hello')
		open = false
		expect(stream.read()).toBe('\r')
		expect(stream.read()).toBe('again\r')
	})

	it('does not touch a chunk that is not text and an Enter', () => {
		const stream = fakeStream(['\u001b[A', 'plain', '\r'])
		installEnterSplit(stream, () => true)
		expect(stream.read()).toBe('\u001b[A')
		expect(stream.read()).toBe('plain')
		expect(stream.read()).toBe('\r')
	})
})
