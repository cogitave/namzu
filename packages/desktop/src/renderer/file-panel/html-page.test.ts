import { expect, it } from 'vitest'
import { isHtmlPage } from '../outputs-model.js'

it.each([
	['index.html', true],
	['docs/INDEX.HTM', true],
	['index.html.txt', false],
	['index.xhtml', false],
	['diagram.svg', false],
])('recognizes HTML page paths: %s', (path, expected) => {
	expect(isHtmlPage(path)).toBe(expected)
})
