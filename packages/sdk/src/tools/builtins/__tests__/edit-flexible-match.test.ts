import { describe, expect, it } from 'vitest'
import { type NormalizedEditInput, applyEdit, replayOperationsWithin } from '../edit-apply.js'

/** One replace operation, the shape `normalizeEditInput` produces. */
function replace(oldString: string, newString: string, replace_all = false): NormalizedEditInput {
	return { operation: 'replace', oldString, newString, replace_all }
}

function run(content: string, ...ops: NormalizedEditInput[]) {
	return applyEdit(content, ops)
}

describe('edit flexible matching', () => {
	it('still matches and replaces exactly, and still refuses a genuine miss', () => {
		expect(run('const a = 1', replace('a = 1', 'a = 2'))).toMatchObject({
			success: true,
			content: 'const a = 2',
		})
		expect(run('hello world', replace('xyz', 'abc'))).toMatchObject({ success: false })
	})

	it('matches a straight quote in the file against a curly quote in old_string', () => {
		const content = 'const label = "Ready"'
		// old_string carries curly double quotes; the file has straight ones.
		// new_string keeps the quotes the model wrote, since the matched span is
		// straight (nothing to carry over).
		const out = run(content, replace('“Ready”', '"Done"'))
		expect(out).toMatchObject({ success: true, content: 'const label = "Done"' })
	})

	it("matches a curly quote in the file and keeps the file's curly style in new_string", () => {
		const content = 'title = “Hello”'
		const out = run(content, replace('"Hello"', '"Goodbye"'))
		expect(out).toMatchObject({ success: true, content: 'title = “Goodbye”' })
	})

	it('matches a \\uXXXX escape in old_string against the character in the file', () => {
		const content = 'let s = "café"'
		const out = run(content, replace('caf\\u00e9', 'caf\\u00e9X'))
		expect(out).toMatchObject({ success: true, content: 'let s = "caféX"' })
	})

	it('matches a character in old_string against a \\uXXXX escape in the file', () => {
		// The file literally contains backslash-u-0-0-e-9.
		const content = 'path = "caf\\u00e9"'
		const out = run(content, replace('café', 'cafébar'))
		expect(out.success).toBe(true)
		if (out.success) expect(out.content).toBe('path = "caf\\u00e9bar"')
	})

	it('a deletion takes the trailing newline with it, leaving no blank line', () => {
		expect(run('a\nb\nc\n', replace('b', ''))).toMatchObject({
			success: true,
			content: 'a\nc\n',
		})
	})

	it.each([
		['X\nX', ''],
		['X\r\nkeep X\r\n', 'keep \r\n'],
	])('deletes each occurrence in %j using its own line boundaries', (content, expected) => {
		const operation = replace('X', '', true)
		expect(run(content, operation)).toMatchObject({
			success: true,
			content: expected,
			replacements: 2,
		})
		expect(replayOperationsWithin(content, [operation], expected.length)).toMatchObject({
			outcome: 'replayed',
			content: expected,
		})
	})

	it.each(['', 'Y'])('refuses an ambiguous match with replacement %j', (replacement) => {
		expect(run('const a = getX\nif (getX === 1) {}\n', replace('getX', replacement))).toMatchObject(
			{
				success: false,
				reason: 'not_unique',
				error: expect.stringContaining('lines 1 and 2'),
			},
		)
	})

	it('resolves a pure indentation difference only through the indentation road, and says so', () => {
		const content = '\tif (x) {\n\t\treturn 1\n\t}'
		// old_string uses spaces where the file uses tabs: same lines, shifted alike.
		const out = run(content, replace('  if (x) {', '  if (y) {'))
		expect(out).toMatchObject({ success: true, content: '\tif (y) {\n\t\treturn 1\n\t}' })
		// A change inside a line is never made by that road.
		expect(run(content, replace('  if (z) {', '  if (y) {'))).toMatchObject({ success: false })
	})

	it('still enforces uniqueness after a flexible match', () => {
		const content = 'x = “a”; y = “a”'
		const out = run(content, replace('"a"', '"b"'))
		expect(out).toMatchObject({ success: false })
		if (!out.success) expect(out.error).toContain('not unique')
	})
})
