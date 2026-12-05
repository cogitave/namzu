import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { loadOutputSchema } from './output-schema.js'
it('loads a native schema and validates output locally', () => {
	const dir = mkdtempSync(join(tmpdir(), 'namzu-schema-'))
	try {
		const path = join(dir, 'schema.json')
		writeFileSync(
			path,
			JSON.stringify({
				type: 'object',
				properties: { score: { type: 'number' } },
				required: ['score'],
				additionalProperties: false,
			}),
		)
		const output = loadOutputSchema(path)
		expect(output.mode).toBe('native')
		expect(output.schema.safeParse({ score: 1 }).success).toBe(true)
		expect(output.schema.safeParse({ score: 'wrong' }).success).toBe(false)
		writeFileSync(
			path,
			JSON.stringify({
				type: 'object',
				properties: {},
				required: [],
				additionalProperties: false,
				patternProperties: { '^x': { type: 'string' } },
			}),
		)
		expect(() => loadOutputSchema(path)).toThrow('losslessly')
		writeFileSync(path, 'null')
		expect(() => loadOutputSchema(path)).toThrow('JSON Schema object')
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

const objectSchema = {
	type: 'object',
	properties: { a: { type: 'string' }, b: { type: 'string' } },
	required: ['a', 'b'],
	additionalProperties: false,
}

function loadFixture(value: unknown, prefix = '') {
	const dir = mkdtempSync(join(tmpdir(), 'namzu-schema-'))
	try {
		const path = join(dir, 'schema.json')
		writeFileSync(path, prefix + JSON.stringify(value))
		return loadOutputSchema(path)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

it('accepts a UTF-8 BOM', () => {
	expect(loadFixture(objectSchema, '\uFEFF').mode).toBe('native')
})

it('accepts required names out of property order', () => {
	expect(loadFixture({ ...objectSchema, required: ['b', 'a'] }).mode).toBe('native')
})

it.each([
	['title', 'Output'],
	['description', 'An answer'],
	['default', { a: 'x', b: 'y' }],
	['examples', [{ a: 'x', b: 'y' }]],
	['$comment', 'A comment'],
])('accepts %s annotations at the root and in array items', (key, annotation) => {
	const output = loadFixture({
		...objectSchema,
		[key]: annotation,
		properties: {
			...objectSchema.properties,
			a: { type: 'array', items: { type: 'string', [key]: annotation } },
		},
	})
	expect(output.schema.safeParse({ a: ['x'], b: 'y' }).success).toBe(true)
})

it('accepts an untyped string enum and enforces its values', () => {
	const output = loadFixture({
		...objectSchema,
		properties: { ...objectSchema.properties, a: { enum: ['x', 'y'] } },
	})
	expect(output.schema.safeParse({ a: 'x', b: 'y' }).success).toBe(true)
	expect(output.schema.safeParse({ a: 'z', b: 'y' }).success).toBe(false)
})

it('keeps required fields required when they have a default', () => {
	const output = loadFixture({
		...objectSchema,
		properties: {
			a: { type: 'string', default: 'x' },
			b: { type: 'string', default: 'y' },
		},
		required: ['a'],
	})
	expect(output.schema.safeParse({}).success).toBe(false)
	expect(output.schema.parse({ a: 'x' })).toEqual({ a: 'x', b: 'y' })
})

it('preserves representable string constraints', () => {
	const output = loadFixture({
		...objectSchema,
		properties: { ...objectSchema.properties, a: { type: 'string', pattern: '^x', minLength: 2 } },
	})
	expect(output.schema.safeParse({ a: 'xx', b: 'y' }).success).toBe(true)
	expect(output.schema.safeParse({ a: 'yy', b: 'y' }).success).toBe(false)
	expect(output.schema.safeParse({ a: 'x', b: 'y' }).success).toBe(false)
})

it.each([
	['pattern', '^x'],
	['minLength', 2],
])('reports a dropped %s constraint on a property named like an annotation', (key, value) => {
	expect(() =>
		loadFixture({
			...objectSchema,
			properties: {
				title: { type: 'array', items: { enum: ['x', 'y'], [key]: value } },
			},
			required: ['title'],
		}),
	).toThrow(`/properties/title/items/${key}`)
})
