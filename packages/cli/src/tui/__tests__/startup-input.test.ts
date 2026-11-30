import { describe, expect, it } from 'vitest'

import { createStartupInput, startupHandOff, startupHint } from '../startup-input.js'

describe('the footer while Namzu starts', () => {
	it('names provider discovery only while it runs', () => {
		expect(startupHint('discovering', false)).toBe('discovering providers…')
		expect(startupHint('starting', false)).toBe('starting…')
	})

	it('says a waiting message sends when ready, whichever step the start is in', () => {
		expect(startupHint('discovering', true)).toContain('sends when ready')
		expect(startupHint('starting', true)).toContain('sends when ready')
		expect(startupHint('starting', true)).toContain('esc')
	})
})

describe('the message that waits for the start', () => {
	it('holds one message, hands it over once, and refuses a second while one waits', () => {
		const held = createStartupInput<string>()
		expect(held.has()).toBe(false)
		expect(held.offer('first')).toBe(true)
		expect(held.offer('second')).toBe(false)
		expect(held.has()).toBe(true)
		expect(held.take()).toBe('first')
		expect(held.take()).toBeNull()
		expect(held.offer('third')).toBe(true)
	})
})

describe('where a waiting message goes', () => {
	it('waits while the start is probing or asking about trust, is sent at ready, and goes back otherwise', () => {
		expect(startupHandOff('probing')).toBe('wait')
		expect(startupHandOff('trust')).toBe('wait')
		expect(startupHandOff('ready')).toBe('send')
		expect(startupHandOff('picker')).toBe('return')
		expect(startupHandOff('unhealthy')).toBe('return')
	})
})
