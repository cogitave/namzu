import { describe, expect, it } from 'vitest'
import {
	PROGRESS_CLEAR_SEQUENCE,
	PROGRESS_RUNNING_SEQUENCE,
	terminalProgressEnabled,
	terminalProgressSequence,
} from './terminal-progress.js'

describe('terminal progress bar', () => {
	it('is indeterminate while working and cleared otherwise', () => {
		expect(terminalProgressSequence(true)).toBe(PROGRESS_RUNNING_SEQUENCE)
		expect(PROGRESS_RUNNING_SEQUENCE).toBe('\u001b]9;4;3;\u0007')
		expect(terminalProgressSequence(false)).toBe(PROGRESS_CLEAR_SEQUENCE)
		expect(PROGRESS_CLEAR_SEQUENCE).toBe('\u001b]9;4;0;\u0007')
	})
	it('is on in every interactive terminal unless set false', () => {
		expect(terminalProgressEnabled(undefined, true)).toBe(true)
		expect(terminalProgressEnabled(undefined, true, { TERM: 'xterm-256color' })).toBe(true)
		expect(terminalProgressEnabled(undefined, true, { WT_SESSION: 'x' })).toBe(true)
		expect(terminalProgressEnabled(false, true, { WT_SESSION: 'x' })).toBe(false)
		expect(terminalProgressEnabled(false, true)).toBe(false)
	})
	it('stays off under tmux, screen and a dumb terminal unless set true', () => {
		expect(terminalProgressEnabled(undefined, true, { WT_SESSION: 'x', TMUX: '1' })).toBe(false)
		expect(terminalProgressEnabled(undefined, true, { STY: '1' })).toBe(false)
		expect(terminalProgressEnabled(undefined, true, { TERM: 'dumb' })).toBe(false)
		expect(terminalProgressEnabled(true, true, { TERM: 'dumb' })).toBe(true)
	})
	it('never writes to a stream that is not a terminal', () => {
		expect(terminalProgressEnabled(undefined, false, { WT_SESSION: 'x' })).toBe(false)
		expect(terminalProgressEnabled(true, false)).toBe(false)
		expect(terminalProgressEnabled(true, true)).toBe(true)
	})
})
