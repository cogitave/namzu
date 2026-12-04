import { EditTool } from '@namzu/sdk'
import type { ChatCompletionParams } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'

import { toOpenAITools } from '../client.js'

/**
 * `enforceToolInputSchema` names the tools whose model-facing schema should
 * be enforced by constrained generation rather than merely suggested.
 *
 * Both sibling drivers consumed it. This one dropped it on the floor, so a
 * caller who had asked for a guaranteed-valid tool input silently got a
 * best-effort one, and learned about it from a repair attempt rather than
 * from an error. This is the wire the flag maps onto most directly — it
 * takes the flag on the function itself.
 */

const TOOLS = [
	{
		type: 'function' as const,
		function: {
			name: 'read',
			description: 'read a file',
			parameters: {
				type: 'object',
				properties: { path: { type: 'string' } },
				required: ['path'],
				additionalProperties: false,
			},
		},
	},
	{
		type: 'function' as const,
		function: { name: 'write', description: 'write a file', parameters: { type: 'object' } },
	},
]

type FunctionTool = {
	function: { name: string; description?: string; parameters?: unknown; strict?: boolean }
}

function toolsFor(enforceToolInputSchema?: readonly string[]): FunctionTool[] | undefined {
	return toOpenAITools({
		model: 'm',
		messages: [],
		tools: TOOLS,
		...(enforceToolInputSchema ? { enforceToolInputSchema } : {}),
	} as ChatCompletionParams) as unknown as FunctionTool[] | undefined
}

describe('the schema of a named tool is enforced, not suggested', () => {
	it('marks the tool the caller named', () => {
		const tools = toolsFor(['read'])

		expect(tools?.find((t) => t.function.name === 'read')?.function.strict).toBe(true)
	})

	it('leaves every other tool alone', () => {
		const tools = toolsFor(['read'])

		// Enforcement is not free and not always possible; marking a tool
		// nobody asked about changes behaviour the caller did not ask to
		// change.
		expect(tools?.find((t) => t.function.name === 'write')?.function).not.toHaveProperty('strict')
	})

	it('marks several when several were named', () => {
		const tools = toolsFor(['read', 'write'])

		expect(tools?.every((t) => t.function.strict === true)).toBe(true)
	})

	it('marks nothing when the hint is absent', () => {
		expect(toolsFor()?.some((t) => 'strict' in t.function)).toBe(false)
	})

	it('marks nothing when the hint names no tool', () => {
		expect(toolsFor([])?.some((t) => 'strict' in t.function)).toBe(false)
	})

	it('ignores a name that matches no registered tool', () => {
		const tools = toolsFor(['nonexistent'])

		expect(tools).toHaveLength(2)
		expect(tools?.some((t) => 'strict' in t.function)).toBe(false)
	})
})

describe('the rest of the tool schema is untouched', () => {
	it('keeps the name, description and parameters', () => {
		const read = toolsFor(['read'])?.find((t) => t.function.name === 'read')

		expect(read?.function.description).toBe('read a file')
		expect(read?.function.parameters).toMatchObject({
			type: 'object',
			properties: { path: { type: 'string' } },
		})
	})

	it('substitutes an empty object for missing parameters', () => {
		const tools = toOpenAITools({
			model: 'm',
			messages: [],
			tools: [{ type: 'function', function: { name: 'ping' } }],
		} as unknown as ChatCompletionParams) as unknown as FunctionTool[]

		expect(tools?.[0]?.function.parameters).toEqual({})
	})

	it('sends no tools at all when there are none', () => {
		expect(toOpenAITools({ model: 'm', messages: [] } as ChatCompletionParams)).toBeUndefined()
		expect(
			toOpenAITools({ model: 'm', messages: [], tools: [] } as ChatCompletionParams),
		).toBeUndefined()
	})
})

describe('strict is claimed only where this wire would take the schema', () => {
	const edit = {
		type: 'function' as const,
		function: {
			name: 'edit',
			description: 'edit a file',
			parameters: {
				type: 'object',
				properties: {
					edits: {
						type: 'array',
						items: {
							type: 'object',
							properties: {
								old_string: { type: 'string' },
								new_string: { type: 'string' },
								replace_all: { type: 'boolean' },
							},
							required: ['old_string', 'new_string'],
							additionalProperties: false,
						},
					},
				},
				required: ['edits'],
				additionalProperties: false,
			},
		},
	}

	function strictOf(tool: typeof edit): boolean | undefined {
		const out = toOpenAITools({
			model: 'm',
			messages: [],
			tools: [tool],
			enforceToolInputSchema: ['edit'],
		} as unknown as ChatCompletionParams) as unknown as FunctionTool[]
		return out[0]?.function.strict
	}

	it('sends no strict for a nested object with an optional field', () => {
		expect(strictOf(edit)).toBeUndefined()
	})

	it('keeps strict once every nested property is required', () => {
		const full = structuredClone(edit)
		const items = (full.function.parameters.properties.edits as { items: { required: string[] } })
			.items
		items.required = ['old_string', 'new_string', 'replace_all']
		expect(strictOf(full)).toBe(true)
	})

	it('sends no strict for the real edit tool schema from the SDK', () => {
		const out = toOpenAITools({
			model: 'm',
			messages: [],
			tools: [
				{
					type: 'function',
					function: {
						name: 'edit',
						description: 'edit',
						parameters: EditTool.modelInputSchema,
					},
				},
			],
			enforceToolInputSchema: ['edit'],
		} as unknown as ChatCompletionParams) as unknown as FunctionTool[]
		expect(out[0]?.function).not.toHaveProperty('strict')
	})
})
