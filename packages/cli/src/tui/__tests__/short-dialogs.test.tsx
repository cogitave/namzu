import { Box, Text } from 'ink'
import { expect, it, vi } from 'vitest'

import { PROVIDER_REGISTRY } from '../../integrations/providers/index.js'
import { Picker } from '../Picker.js'
import { QuestionDialog } from '../QuestionDialog.js'
import { ViewportBound } from '../ViewportBound.js'
import { choiceDisplayWidth } from '../terminal-choice-text.js'
import { renderToScreen } from './support/screen.js'

it.each([
	[40, 8],
	[80, 8],
	[80, 0],
])(
	'keeps the focused question option visible after resizing at %i columns with %i extra options',
	async (cols, extraOptions) => {
		const onAnswer = vi.fn()
		const frame = (rows: number) => (
			<ViewportBound rows={rows}>
				<Box paddingRight={2} flexDirection="column">
					<Text>Waiting for you</Text>
					<QuestionDialog
						columns={cols - 2}
						question={{
							questionId: 'question',
							question: 'Hangi İşlem?',
							options: [
								{ id: 'now', label: 'Şimdi 🌱', description: 'hemen' },
								{ id: 'later', label: 'Sonra 東京', description: 'yarın' },
								...Array.from({ length: extraOptions }, (_, i) => ({
									id: `opt-${i}`,
									label: `Option ${i}`,
								})),
							],
							multiSelect: false,
							allowFreeText: true,
							discussable: true,
						}}
						onAnswer={onAnswer}
					/>
					<Text>Project folder</Text>
				</Box>
			</ViewportBound>
		)
		const screen = await renderToScreen(frame(30), { cols, rows: 30 })
		try {
			await screen.waitForRender()
			expect(screen.viewport().join('\n')).toContain('›1. Şimdi 🌱')
			for (const rows of [12, 10]) {
				screen.rerender(frame(rows))
				await screen.resize(cols, rows)
				const lines = screen.viewport()
				expect(lines.join('\n')).toContain('Hangi İşlem?')
				const later = lines.find((line) => line.includes('2. Sonra 東京'))
				expect(later).toContain('Sonra 東京  yarın')
				expect(choiceDisplayWidth(later ?? '')).toBe(cols - 2)
				if (extraOptions) expect(lines.join('\n')).toMatch(/↓\d+ more/)
				else expect(lines.some((line) => line.includes('4. Chat about this'))).toBe(true)
			}
			screen.press('\u001b[B')
			await screen.waitForRender()
			expect(screen.viewport().join('\n')).toContain('›2. Sonra 東京')
			if (extraOptions) {
				for (let index = 0; index < 5; index += 1) {
					screen.press('\u001b[B')
					await screen.waitForRender()
				}
				expect(screen.viewport().join('\n')).toContain('›7. Option 4')
				expect(screen.viewport().join('\n')).toMatch(/↑\d+ more/)
				for (let index = 0; index < 5; index += 1) {
					screen.press('\u001b[A')
					await screen.waitForRender()
				}
				expect(screen.viewport().join('\n')).toContain('›2. Sonra 東京')
			}
			screen.press('\r')
			await screen.waitForRender()
			expect(onAnswer).toHaveBeenCalledWith(
				expect.objectContaining({ selectedOptionIds: ['later'] }),
			)
		} finally {
			await screen.unmount()
		}
	},
)

it.each([40, 80])(
	'keeps model controls on separate rows at %i columns and 12 rows',
	async (cols) => {
		const screen = await renderToScreen(
			<ViewportBound rows={12}>
				<Box paddingRight={2} flexDirection="column">
					<Picker
						detected={[
							{
								entry: PROVIDER_REGISTRY.ollama,
								source: { kind: 'probe', url: 'http://localhost:11434' },
								alternatives: [],
							},
							{ entry: PROVIDER_REGISTRY.zen, source: { kind: 'public' }, alternatives: [] },
						]}
						onSubmit={vi.fn()}
						onCancel={vi.fn()}
						onCredential={vi.fn()}
						initialView="models"
						currentProvider="ollama"
						notice="Choose a model for this conversation. Use the arrow keys to browse available models."
						describeModels={async () => ({
							kind: 'ok',
							models: Array.from({ length: 12 }, (_, i) => ({
								id: `model-${i}`,
								name: `İş 🌱 東京 ${i}`,
							})),
						})}
					/>
					<Text>Project folder</Text>
				</Box>
			</ViewportBound>,
			{ cols, rows: 12 },
		)
		try {
			await screen.waitForRender()
			const lines = screen.viewport()
			expect(lines.find((line) => line.includes('Choose a model')) ?? lines.join('\n')).toMatch(
				/Choose a model.*1\/1\d/,
			)
			expect(lines.find((line) => line.includes('change provider'))).toContain('Zen')
			expect(lines.find((line) => line.includes('Search:'))).toMatch(
				/Search: type or \/ to filter\s+│/,
			)
			screen.press('\u001b[B')
			await screen.waitForRender()
			const focused = screen.viewport().find((line) => line.includes('❯'))
			expect(focused).toContain('İş 🌱 東京')
			expect(choiceDisplayWidth(focused ?? '')).toBe(cols - 2)
		} finally {
			await screen.unmount()
		}
	},
)
