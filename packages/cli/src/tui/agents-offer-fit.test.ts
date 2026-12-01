import { describe, expect, it } from 'vitest'
import { fitStatusLine } from './StatusBar.js'

const base = {
	provider: 'openai',
	model: 'claude-resize-1',
	modeLabel: 'shift+tab to cycle',
	agents: '← for agents',
}

describe('the agents offer on the status line', () => {
	it('is shown beside the model when the row has room', () => {
		const layout = fitStatusLine({ ...base, columns: 100 })
		expect(layout.agents).toBe('← for agents')
		expect(layout.right).toMatchObject({ kind: 'model', model: 'claude-resize-1' })
	})

	it('gives way before the model and the cycle reminder on a narrow row', () => {
		const layout = fitStatusLine({ ...base, columns: 45 })
		expect(layout.agents).toBeNull()
		expect(layout.mode).toBe('shift+tab to cycle')
		expect(layout.right).toMatchObject({ kind: 'model', model: 'claude-resize-1' })
	})

	it('a running count is not an offer and still outlasts the model', () => {
		const layout = fitStatusLine({ ...base, agents: '← 2 agents', columns: 45 })
		expect(layout.right).toMatchObject({ kind: 'model', model: null })
	})
})
