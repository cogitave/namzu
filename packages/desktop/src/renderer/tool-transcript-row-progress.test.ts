import { type ReactNode, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { applyEvent, emptyThread } from '../shared/projection.js'

// A row's panel is closed until opened, and a static render never opens it.
// The panel is what shows the progress text, so it is drawn open here.
vi.mock('./ui/collapsible.js', () => {
	const Box = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
	return { Collapsible: Box, CollapsibleTrigger: Box, CollapsiblePanel: Box }
})

const { ToolTranscriptRow } = await import('./tool-transcript-row.js')

it('shows a running command’s progress as plain text, never as escape codes', () => {
	let thread = applyEvent(emptyThread(), { kind: 'prompt', sessionId: 's', prompt: 'Go' })
	thread = applyEvent(thread, {
		kind: 'update',
		sessionId: 's',
		projectId: 'p',
		update: {
			kind: 'tool_call',
			toolCallId: 'c',
			title: 'bash',
			status: 'pending',
			view: { kind: 'generic', label: 'Running bash' },
			progress: {
				message:
					'\u001b[32mbuilding\u001b[0m \u001b]8;;https://example.com\u0007log\u001b]8;;\u0007\r 40%\r\u001b[K100%',
			},
		},
	})
	const html = renderToStaticMarkup(createElement(ToolTranscriptRow, { thread, id: '1:c' }))
	expect(html).toContain('<output class="tool-progress">100%</output>')
	expect(html).not.toContain('\u001b')
	expect(html).not.toContain('example.com')
})
