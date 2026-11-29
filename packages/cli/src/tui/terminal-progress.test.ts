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
	it('is off unless asked for, and never on a stream that is not a terminal', () => {
		expect(terminalProgressEnabled(undefined, true)).toBe(false)
		expect(terminalProgressEnabled(undefined, true, { WT_SESSION: 'x' })).toBe(true)
		expect(terminalProgressEnabled(undefined, true, { WT_SESSION: 'x', TMUX: '1' })).toBe(false)
		expect(terminalProgressEnabled(false, true, { WT_SESSION: 'x' })).toBe(false)
		expect(terminalProgressEnabled(undefined, false, { WT_SESSION: 'x' })).toBe(false)
		expect(terminalProgressEnabled(false, true)).toBe(false)
		expect(terminalProgressEnabled(true, false)).toBe(false)
		expect(terminalProgressEnabled(true, true)).toBe(true)
	})
})
