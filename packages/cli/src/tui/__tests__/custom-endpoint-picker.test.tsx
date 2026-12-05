import { expect, it, vi } from 'vitest'
import { detectCustomEndpoint } from '../../integrations/providers/custom-endpoints.js'
import { Picker } from '../Picker.js'
import { describeProviderModels } from '../agent.js'
import { choiceDisplayWidth } from '../terminal-choice-text.js'
import { renderToScreen } from './support/screen.js'

const custom = (name: string, model: string) =>
	detectCustomEndpoint({
		name,
		baseUrl: 'http://localhost:12345/v1',
		wireKind: 'chat-completions',
		models: [model],
	})

it.each([40, 120])('aligns named endpoint rows at %i columns', async (cols) => {
	const name = 'Özel 模型 🐈'
	const screen = await renderToScreen(
		<Picker
			detected={[custom(name, 'one'), custom('Second server', 'two')]}
			onSubmit={vi.fn()}
			onCancel={vi.fn()}
			onCredential={vi.fn()}
		/>,
		{ cols, rows: 30 },
	)
	try {
		await screen.waitForRender()
		const lines = screen.viewport()
		const label = lines.findIndex((line) => line.includes(name))
		expect(label).toBeGreaterThanOrEqual(0)
		const start = (line: string, text: string) =>
			choiceDisplayWidth(line.slice(0, line.indexOf(text)))
		const nameLine = lines[label] ?? ''
		if (cols === 40) {
			const detail = lines[label + 1] ?? ''
			expect(detail).toContain('custom endpoint')
			expect(start(detail, 'custom endpoint')).toBe(start(nameLine, name))
		} else {
			const second = lines.find((line) => line.includes('Second server')) ?? ''
			expect(nameLine).toContain('custom endpoint')
			expect(second).toContain('custom endpoint')
			expect(start(nameLine, 'custom endpoint')).toBe(start(second, 'custom endpoint'))
		}
	} finally {
		await screen.unmount()
	}
})

it('lists only the configured models under each endpoint without a network lookup', async () => {
	const local = custom('Local', 'one')
	const remote = custom('Remote', 'two')
	expect(local.entry.id).not.toBe(remote.entry.id)
	await expect(describeProviderModels(local.entry.id, local)).resolves.toEqual({
		kind: 'ok',
		models: [{ id: 'one', name: 'one' }],
	})
	await expect(describeProviderModels(remote.entry.id, remote)).resolves.toEqual({
		kind: 'ok',
		models: [{ id: 'two', name: 'two' }],
	})
})
