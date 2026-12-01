import type { AcpSessionUpdate } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'

import { withPlainProgress } from './plain-progress.js'

const E = '\u001b'

const call = (message: string, fraction?: number): AcpSessionUpdate => ({
	kind: 'tool_call',
	toolCallId: 't1',
	title: 'bash',
	status: 'pending',
	view: { kind: 'generic', label: 'bash' },
	progress: { message, ...(fraction === undefined ? {} : { fraction }) },
})

describe('withPlainProgress', () => {
	it('removes colour and link codes from a progress message and keeps the fraction', () => {
		const update = withPlainProgress(
			call(`${E}[32mok${E}[0m ${E}]8;;https://example.com${E}\\docs${E}]8;;${E}\\`, 0.5),
		)
		expect(update).toMatchObject({ progress: { message: 'ok docs', fraction: 0.5 } })
	})

	it('shows a redrawn progress bar at its last frame', () => {
		const update = withPlainProgress(call(`\r  10%\r  55%\r100%${E}[K`))
		expect(update).toMatchObject({ progress: { message: '100%' } })
	})

	it('drops progress that is only codes, so the last real line stays', () => {
		for (const codes of [`${E}[2K`, `${E}[?25l`, `${E}[2K\r`]) {
			const update = withPlainProgress(call(codes, 0.5))
			expect(update).not.toHaveProperty('progress')
			expect(update).toMatchObject({ kind: 'tool_call', toolCallId: 't1' })
		}
	})

	it('returns plain progress and other updates untouched', () => {
		const plain = call('already plain')
		expect(withPlainProgress(plain)).toBe(plain)
		const end: AcpSessionUpdate = { kind: 'turn_ended', stopReason: 'end_turn' }
		expect(withPlainProgress(end)).toBe(end)
	})
})
