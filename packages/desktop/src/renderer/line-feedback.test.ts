import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { LineFeedback, LineSelectionAction } from './line-feedback.js'
import { lineReference } from './line-reference.js'

it('offers the action only in the view that owns the selection', () => {
	const reference = lineReference('a.txt', 'one\ntwo', { start: 1, end: 2 })
	if (!reference) throw new Error('Expected a line selection')
	const selection = { id: 'files', reference }
	const render = (source: string, active: typeof selection | undefined) =>
		renderToStaticMarkup(
			createElement(
				LineFeedback.Provider,
				{ value: { selection: active, select: vi.fn(), add: vi.fn() } },
				createElement(LineSelectionAction, { source }),
			),
		)
	expect(render('files', undefined)).toBe('')
	expect(render('changes', selection)).toBe('')
	expect(render('files', selection)).toContain('Add to message')
})
