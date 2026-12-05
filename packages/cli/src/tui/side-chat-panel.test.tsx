import { renderToString } from 'ink'
import { describe, expect, it } from 'vitest'

import { SideChatTranscript, sideChatLines } from './SideChatPanel.js'
import { choiceDisplayWidth } from './terminal-choice-text.js'

describe('side chat transcript', () => {
	it.each([24, 80])('aligns the text column at %i cells', (columns) => {
		const output = renderToString(
			<SideChatTranscript
				rows={10}
				offset={0}
				lines={sideChatLines(
					[
						{ role: 'user', text: 'İğne 🙂 東京'.repeat(4) },
						{ role: 'assistant', text: 'Çözüm 👩🏽‍💻 漢字' },
					],
					columns,
				)}
			/>,
			{ columns },
		)
		const rows = output.trimEnd().split('\n')
		for (const row of rows) expect(choiceDisplayWidth(row)).toBeLessThanOrEqual(columns)
		expect(rows[0]).toMatch(/^You {3}İğne/u)
		expect(rows.at(-1)).toMatch(/^Namzu Çözüm/u)
		for (const row of rows.slice(1, -1)) expect(row).toMatch(/^ {6}\S/u)
		expect(output).toContain('🙂')
		expect(output).toContain('東京')
	})
})
