import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { ActivityActionsContext } from './activity-actions.js'
import { ShellCell } from './shell-cell-view.js'
import {
	type ShellCellData,
	liveShellRows,
	shellCellRows,
	shellOutputClipped,
} from './shell-cell.js'

const lines = (count: number, prefix = 'l') =>
	Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`).join('\n')
const stream = (count: number, prefix = 'l') => ({
	head: lines(count, prefix),
	omitted: 0,
	total: count,
})

it('shows the first three lines of what a command printed, then how many more', () => {
	const rows = shellCellRows({ failed: false, stdout: stream(40) }, false)
	expect(rows.lines.map((line) => line.text)).toEqual(['l1', 'l2', 'l3'])
	expect(rows.hidden).toBe(37)
	expect(rows.note).toBeUndefined()
	expect(shellCellRows({ failed: false, stdout: stream(40) }, true).lines).toHaveLength(40)
})

it('shows a single hidden line instead of saying it is hidden', () => {
	const rows = shellCellRows({ failed: false, stdout: stream(4) }, false)
	expect(rows.lines).toHaveLength(4)
	expect(rows.hidden).toBe(0)
})

it('puts stderr after stdout in the error tone, and gives a failed command the longer preview', () => {
	const cell: ShellCellData = {
		failed: true,
		status: 'Exit code 3',
		stdout: stream(2, 'o'),
		stderr: stream(12, 'e'),
	}
	const rows = shellCellRows(cell, false)
	expect(rows.lines.slice(0, 2).map((line) => line.tone)).toEqual(['out', 'out'])
	expect(rows.lines.filter((line) => line.tone === 'err')).toHaveLength(10)
	expect(rows.hidden).toBe(2)
	expect(rows.note).toBe('Exit code 3')
	expect(rows.noteTone).toBe('err')
})

it('says how a command ended once, and says so when it printed nothing', () => {
	expect(shellCellRows({ failed: true, status: 'Exit code 3' }, false)).toMatchObject({
		lines: [],
		note: 'Exit code 3',
	})
	expect(shellCellRows({ failed: false }, false).note).toBe('(No output)')
	expect(shellCellRows({ failed: false, background: true }, false).note).toBe(
		'Started in background',
	)
	expect(shellCellRows({ failed: false, notice: 'Binary output, 3 KB' }, false).note).toBe(
		'Binary output, 3 KB',
	)
})

it('keeps the gap the runtime left in a long stream when expanded', () => {
	const rows = shellCellRows(
		{ failed: false, stdout: { head: 'a\nb\nc', tail: 'y\nz', omitted: 500, total: 505 } },
		true,
	)
	expect(rows.lines.map((line) => line.text)).toEqual([
		'a',
		'b',
		'c',
		'… 500 lines not shown',
		'y',
		'z',
	])
})

it('draws a cell with a fold button that names the hidden count', () => {
	const html = renderToStaticMarkup(
		createElement(ShellCell, { cell: { failed: false, stdout: stream(10) } }),
	)
	expect(html).toContain('+7 lines')
	expect(html).toContain('aria-expanded="false"')
	expect(renderToStaticMarkup(createElement(ShellCell, { cell: { failed: false } }))).toContain(
		'(No output)',
	)
})

it('says what a background command is doing by reading its job, and why it moved', () => {
	const cell = { failed: false, background: true as const, jobId: 'b1' }
	const job = { id: 'b1', command: 'make', status: 'running', startedAt: 1 }
	expect(shellCellRows(cell, false, job).note).toBe('Running in background')
	expect(shellCellRows(cell, false, { ...job, status: 'exited', exitCode: 0 }).note).toBe(
		'Finished in background',
	)
	expect(shellCellRows(cell, false, { ...job, status: 'exited', exitCode: 2 })).toMatchObject({
		note: 'Failed in background',
		noteTone: 'err',
	})
	expect(shellCellRows(cell, false, { ...job, status: 'killed' }).note).toBe(
		'Stopped in background',
	)
	expect(shellCellRows({ ...cell, timeLimitMs: 120_000 }, false, job).extraNote).toBe(
		'Moved to the background after its time limit of 2m 0s',
	)
	// Output the command printed before it moved stays above the note.
	const printed = shellCellRows(
		{ ...cell, stdout: { head: 'compiling a', omitted: 0, total: 1 } },
		false,
		job,
	)
	expect(printed.lines).toHaveLength(1)
	expect(printed.note).toBe('Running in background')
})

it('renders live streams with their own omitted counts and tones', () => {
	expect(
		liveShellRows({
			sequence: 5,
			stdout: { lines: ['İş tamam 😀'], omitted: 0 },
			stderr: { lines: ['警告'], omitted: 4 },
		}).lines,
	).toEqual([
		{ text: 'İş tamam 😀', tone: 'out' },
		{ text: '… 4 earlier lines not shown', tone: 'gap' },
		{ text: '警告', tone: 'err' },
	])
})

it('offers recovery only for clipped output when the engine offers a reader', () => {
	const full = { failed: false, stdout: { head: 'İş 😀 中', omitted: 0, total: 1 } }
	const clipped = { failed: false, stdout: { head: 'İş 😀 中', omitted: 3, total: 4 } }
	const notice = { failed: true, clipped: true }
	const render = (cell: ShellCellData, supported: boolean) =>
		renderToStaticMarkup(
			createElement(
				ActivityActionsContext.Provider,
				{
					value: supported
						? {
								readSavedOutput: async () => ({
									text: '',
									totalBytes: 0,
									nextByteOffset: null,
									completeness: 'expired' as const,
								}),
							}
						: {},
				},
				createElement(ShellCell, { cell, turnId: 'turn', callId: 'call' }),
			),
		)
	expect(shellOutputClipped(full)).toBe(false)
	expect(render(full, true)).not.toContain('Open saved output')
	expect(render(clipped, false)).not.toContain('Open saved output')
	expect(render(clipped, true)).toContain('Open saved output')
	expect(render(notice, true)).toContain('Open saved output')
})

it('shows copy actions for the output held in each shell state', () => {
	const running = renderToStaticMarkup(
		createElement(ShellCell, {
			cell: { failed: false, command: 'printf İstanbul' },
			output: {
				sequence: 1,
				stdout: { lines: ['İstanbul 😀 東京'], omitted: 0 },
				stderr: { lines: [], omitted: 0 },
			},
		}),
	)
	expect(running).toContain('aria-label="Copy command"')
	expect(running).toContain('aria-label="Copy output"')
	expect(running).not.toContain('aria-label="Copy error"')

	const failed = renderToStaticMarkup(
		createElement(ShellCell, {
			cell: { failed: true, command: 'exit 3', status: 'Didn’t finish (code 3)' },
		}),
	)
	expect(failed).toContain('aria-label="Copy command"')
	expect(failed).toContain('aria-label="Copy error"')
	expect(failed).not.toContain('aria-label="Copy output"')
})
