import { afterEach, describe, expect, it } from 'vitest'

import { Tree, ok, provider } from './helpers.js'

const trees: Tree[] = []
const make = (files: Record<string, string>) => {
	const t = new Tree(files)
	trees.push(t)
	return t
}
afterEach(() => {
	for (const t of trees.splice(0)) t.dispose()
})

describe.each(['auto', 'off'] as const)(
	'case-insensitive literals (substring index %s)',
	(substringIndex) => {
		it('finds Unicode case variants with complete coverage', async () => {
			const tree = make({
				'q/x.js':
					'const a = "Örnek Ödeme Şifresi"; const b = "Hello World"; const c = "Key ſearch Σ";',
			})
			const p = provider({ substringIndex })
			try {
				for (const text of ['örnek', 'ödeme', 'şifresi', 'hello world', 'key', 'search', 'ς']) {
					const result = ok(await p.findLiteral({ root: tree.root, text, caseSensitive: false }))
					expect(result.value.total, text).toBe(1)
					expect(result.evidence.coverage.status).toBe('complete')
				}
				expect(ok(await p.findLiteral({ root: tree.root, text: 'örnek' })).value.total).toBe(0)
				expect(
					ok(await p.findLiteral({ root: tree.root, text: 'ı', caseSensitive: false })).value.total,
				).toBe(0)
			} finally {
				await p.dispose()
			}
		})

		it('shows the folded match in a long preview, including literal punctuation and NUL', async () => {
			const tree = make({ 'a.js': `const a = "${'x'.repeat(500)}Key.[\\u0000]";` })
			const p = provider({ substringIndex })
			try {
				const result = ok(
					await p.findLiteral({ root: tree.root, text: 'key.[\u0000]', caseSensitive: false }),
				)
				expect(result.value.total).toBe(1)
				expect(result.value.items[0]?.value).toContain('Key.[\u0000]')
			} finally {
				await p.dispose()
			}
		})
	},
)

describe('find_literal with the substring index', () => {
	it('finds a two-code-point needle that is four UTF-16 units long', async () => {
		const tree = make({ 'a.js': 'function a(){ return "x😀😀y" }\n' })
		const p = provider()
		const r = ok(await p.findLiteral({ root: tree.root, text: '😀😀' }))
		expect(r.value.total).toBe(1)
		expect(r.evidence.coverage.status).toBe('complete')
		await p.dispose()
	})

	it('finds one- and three-code-point needles of astral characters', async () => {
		const tree = make({ 'a.js': 'function a(){ return "😀😀😀 z" }\n' })
		const p = provider()
		expect(ok(await p.findLiteral({ root: tree.root, text: '😀' })).value.total).toBe(1)
		expect(ok(await p.findLiteral({ root: tree.root, text: '😀😀😀' })).value.total).toBe(1)
		await p.dispose()
	})
})
