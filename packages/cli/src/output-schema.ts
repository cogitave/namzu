import { readFileSync } from 'node:fs'
import {
	type MCPJsonSchema,
	type StructuredOutputConfig,
	mcpJsonSchemaToZod,
	renderToolSchema,
} from '@namzu/sdk'

/** Resolve once at launch; the schema remains fixed for the session. */
export function loadOutputSchema(path: string): StructuredOutputConfig {
	const value: unknown = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
	if (!isObject(value)) throw new Error('Output schema must be a JSON Schema object.')
	const schema = mcpJsonSchemaToZod(mapSchema(value, keepRequiredFields) as MCPJsonSchema)
	const { $schema: _dialect, ...expected } = value
	const difference = firstDifference(
		normalizeSchema(expected),
		normalizeSchema(renderToolSchema(schema)),
	)
	if (difference !== undefined)
		throw new Error(
			`Output schema cannot be represented losslessly (first difference at ${JSON.stringify(difference)}). Use an explicit object schema with properties, required and additionalProperties.`,
		)
	return {
		mode: 'native',
		schema,
	}
}

const annotations = new Set(['title', 'description', 'default', 'examples', '$comment'])
const schemaMaps = new Set([
	'properties',
	'patternProperties',
	'$defs',
	'definitions',
	'dependentSchemas',
	'dependencies',
])
const schemaArrays = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems'])
const schemaValues = new Set([
	'additionalProperties',
	'additionalItems',
	'items',
	'contains',
	'propertyNames',
	'not',
	'if',
	'then',
	'else',
	'unevaluatedItems',
	'unevaluatedProperties',
	'contentSchema',
])

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

type SchemaTransform = (schema: Record<string, unknown>) => Record<string, unknown>

function mapSchema(value: unknown, transform: SchemaTransform): unknown {
	if (!isObject(value)) return value
	return Object.fromEntries(
		Object.entries(transform(value)).map(([key, child]) => [
			key,
			mapSubschemas(key, child, transform),
		]),
	)
}

function keepRequiredFields(schema: Record<string, unknown>): Record<string, unknown> {
	const { properties, required } = schema
	if (!isObject(properties) || !Array.isArray(required)) return schema
	const names = new Set(required)
	// The adapter turns a default into a fallback that makes the field optional.
	// Keep defaults on optional fields and preserve required fields as required.
	return {
		...schema,
		properties: Object.fromEntries(
			Object.entries(properties).map(([name, field]) => {
				if (!names.has(name) || !isObject(field)) return [name, field]
				const { default: _default, ...requiredField } = field
				return [name, requiredField]
			}),
		),
	}
}

function normalizeSchema(value: unknown): unknown {
	return mapSchema(value, normalizeKeywords)
}

function normalizeKeywords(value: Record<string, unknown>): Record<string, unknown> {
	// Only schema nodes have annotation keywords. Property names and enum
	// literals can have the same keys and must survive the comparison.
	const normalized = Object.fromEntries(
		Object.entries(value)
			.filter(([key]) => !annotations.has(key))
			.map(([key, child]) => [
				key,
				key === 'required' && isStringArray(child) ? [...child].sort() : child,
			]),
	)
	if (
		!Object.hasOwn(normalized, 'type') &&
		isStringArray(normalized.enum) &&
		normalized.enum.length > 0
	) {
		normalized.type = 'string'
	}
	return normalized
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((entry: unknown) => typeof entry === 'string')
}

function mapSubschemas(key: string, value: unknown, transform: SchemaTransform): unknown {
	if (isObject(value) && schemaMaps.has(key)) {
		return Object.fromEntries(
			Object.entries(value).map(([name, schema]) => [name, mapSchema(schema, transform)]),
		)
	}
	if (Array.isArray(value) && (key === 'items' || schemaArrays.has(key)))
		return value.map((schema) => mapSchema(schema, transform))
	return schemaValues.has(key) ? mapSchema(value, transform) : value
}

function firstDifference(expected: unknown, actual: unknown, path = ''): string | undefined {
	if (
		(isObject(expected) && isObject(actual)) ||
		(Array.isArray(expected) && Array.isArray(actual))
	) {
		const keys = new Set([...Object.keys(expected), ...Object.keys(actual)])
		for (const key of keys) {
			const childPath = `${path}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`
			if (!Object.hasOwn(expected, key) || !Object.hasOwn(actual, key)) return childPath
			const difference = firstDifference(
				(expected as Record<string, unknown>)[key],
				(actual as Record<string, unknown>)[key],
				childPath,
			)
			if (difference !== undefined) return difference
		}
		return undefined
	}
	return Object.is(expected, actual) ? undefined : path
}
