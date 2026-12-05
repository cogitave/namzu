import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createUserMessage } from '@namzu/sdk'
import { Box } from 'ink'
import { render } from 'ink-testing-library'
import { describe, expect, it } from 'vitest'

import { FileCheckpointStore } from '../../checkpoints/store.js'
import { RewindPicker } from '../RewindPicker.js'
import { buildRewindRows, openRewind, optionsFor, rewindKey, rewindOptions } from '../rewind.js'
import { choiceDisplayWidth } from '../terminal-choice-text.js'
import { renderToScreen } from './support/screen.js'

const prompt = (userOrdinal: number, text: string) => ({
	userOrdinal,
	displayText: text,
	message: createUserMessage(text),
})

describe('the rewind picker', () => {
	it.each([40, 100])('names sandboxed files and aligns the picker at %i columns', async (cols) => {
		const historyDir = await mkdtemp(join(tmpdir(), 'namzu-rewind-'))
		try {
			const store = new FileCheckpointStore(historyDir, '/workspace')
			const message = prompt(0, 'Yaz şı 📁 文件')
			const turnId = store.beginTurn(message.displayText, 'sandboxed', { promptOrdinal: 0 })
			const filename = 'şı📁文件.txt'
			await store.recordSkip(filename, 'sandbox', turnId)
			const rows = buildRewindRows([message], store.list({ includeSkipped: true }), [
				message.message,
			])
			const env = { rows, canSummarize: true }
			const list = { ...openRewind(rows.length), selected: 0 }
			const picker = (state: typeof list) => (
				<Box paddingX={1}>
					<RewindPicker
						rows={rows}
						state={state}
						options={optionsFor(state, env)}
						checkpointing
						now={0}
					/>
				</Box>
			)
			const screen = await renderToScreen(picker(list), { cols, rows: 32 })
			try {
				await screen.waitForRender()
				const listLines = screen.viewport()
				expect(listLines.join('\n')).toContain('1 file cannot be restored')
				expect(listLines.join('\n')).not.toContain('No code changes')
				expect(listLines.find((line) => line.includes(message.displayText))).toMatch(/^ │ › /)
				expect(listLines.find((line) => line.includes('1 file cannot'))).toMatch(/^ │ {3}/)

				screen.rerender(picker(rewindKey(list, '', { return: true }, env).state))
				await screen.waitForRender()
				const confirmLines = screen.viewport()
				const confirmation = confirmLines.join('\n')
				expect(confirmation).toContain(`/workspace/${filename}`)
				expect(confirmLines.map((line) => line.slice(2, -1).trim()).join(' ')).toMatch(
					/edited\s+in\s+the\s+sandbox/,
				)
				expect(confirmation).not.toContain('The code will be unchanged.')
				expect(confirmation).not.toContain('Restore code')
				expect(confirmLines.find((line) => line.includes('Restore conversation'))).toMatch(/^ │ › /)
				for (const lines of [listLines, confirmLines]) {
					const border = lines.find((line) => line.startsWith(' ╭')) ?? ''
					const width = choiceDisplayWidth(border)
					expect(width).toBeGreaterThan(0)
					expect(width).toBeLessThan(cols)
					for (const line of lines.filter((line) => line.startsWith(' │'))) {
						expect(line.endsWith('│'), line).toBe(true)
						expect(choiceDisplayWidth(line), line).toBe(width)
					}
				}
			} finally {
				await screen.unmount()
			}
		} finally {
			await rm(historyDir, { recursive: true, force: true })
		}
	})

	it('says there is nothing to rewind to when no prompt qualifies', () => {
		const rows = buildRewindRows([], undefined, [])
		const harness = render(
			<RewindPicker
				rows={rows}
				state={openRewind(rows.length)}
				options={[]}
				checkpointing={false}
				now={0}
			/>,
		)
		expect(harness.lastFrame()).toContain('Nothing to rewind to yet.')
		harness.unmount()
	})

	it('asks to restore and fork when no file history is kept, and draws no file lines', () => {
		const rows = buildRewindRows([prompt(0, 'first\nsecond line')], undefined, [])
		const harness = render(
			<RewindPicker
				rows={rows}
				state={openRewind(rows.length)}
				options={[]}
				checkpointing={false}
				now={0}
			/>,
		)
		const frame = harness.lastFrame() ?? ''
		expect(frame).toContain('Restore and fork the conversation to the point before…')
		expect(frame).toContain('first second line')
		expect(frame).toContain('(current)')
		expect(frame).not.toContain('No code changes')
		harness.unmount()
	})

	it('draws a prompt with no text as an empty message, and an unrestorable one with a warning', () => {
		const history = [createUserMessage('x')]
		const rows = buildRewindRows(
			[prompt(0, '  ')],
			[
				{
					index: 1,
					turnId: 't',
					label: 'other',
					startedAt: 0,
					status: 'applied',
					files: ['/w/a'],
				},
			],
			history,
		)
		const harness = render(
			<RewindPicker
				rows={rows}
				state={openRewind(rows.length)}
				options={[]}
				checkpointing
				now={0}
			/>,
		)
		const frame = harness.lastFrame() ?? ''
		expect(frame).toContain('((empty message))')
		expect(frame).toContain('⚠ No code restore')
		harness.unmount()
	})

	it('shows an error in the dialog and the busy words instead of the keys', () => {
		const rows = buildRewindRows([prompt(0, 'x')], undefined, [])
		const state = {
			...openRewind(rows.length),
			error: 'Failed to restore the code:\nboom',
			busy: 'code' as const,
		}
		const harness = render(
			<RewindPicker
				rows={rows}
				state={state}
				options={rewindOptions(false, false)}
				checkpointing
				now={0}
				working="Restoring…"
			/>,
		)
		const frame = harness.lastFrame() ?? ''
		expect(frame).toContain('Failed to restore the code:')
		expect(frame).toContain('boom')
		expect(frame).toContain('Restoring…')
		harness.unmount()
	})
})
