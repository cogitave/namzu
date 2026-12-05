import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { ApprovalRuleFields } from './config-settings-lists.js'

it('prefills the rule editor with the reviewed tool and pattern', () => {
	const html = renderToStaticMarkup(
		createElement(ApprovalRuleFields, {
			draft: { tool: 'write', pattern: '//work/özet 文.txt', target: '/work/özet 文.txt' },
		}),
	)
	expect(html).toContain('Tool<input')
	expect(html).toContain('Input pattern<input')
	expect(html.match(/readOnly=""/g)).toHaveLength(2)
	expect(html).toContain('value="write"')
	expect(html).toContain('value="//work/özet 文.txt"')
})
