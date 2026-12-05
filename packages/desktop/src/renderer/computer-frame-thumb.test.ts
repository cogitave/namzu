import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { ComputerFrameThumb, ToolImageAttachment, ToolImageThumb } from './computer-frame-thumb.js'

it('waits for a visible image placeholder before asking for its bytes', () => {
	const read = vi.fn(async () => 'data:image/png;base64,AA==')
	const html = renderToStaticMarkup(createElement(ToolImageAttachment, { read }))
	expect(read).not.toHaveBeenCalled()
	expect(html).toContain('Loading image')
	expect(html).not.toContain('<img')
})

it('uses the same thumbnail for a result image and a marked computer frame', () => {
	const image = renderToStaticMarkup(
		createElement(ToolImageThumb, {
			src: 'data:image/png;base64,AA==',
			description: 'Tool result image',
			caption: 'Tool result image',
		}),
	)
	expect(image).toContain('aria-label="Tool result image Open larger."')
	expect(image).not.toContain('computer-frame-point')

	const frame = renderToStaticMarkup(
		createElement(ComputerFrameThumb, {
			frame: {
				sessionId: 'session',
				frameId: 'one',
				action: 'Click',
				mimeType: 'image/png',
				data: 'AA==',
				width: 100,
				height: 50,
				point: { x: 0.5, y: 0.25 },
			},
		}),
	)
	expect(frame).toContain('computer-frame-thumb')
	expect(frame).toContain('computer-frame-point')
	expect(frame).toContain('left:50%;top:25%')
})
