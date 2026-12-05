import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	MCPReconnectOptionsSchema,
	defineTool,
	drainQuery,
	generateProjectId,
	generateSessionId,
	generateTenantId,
	generateTopicId,
	toolset,
} from '@namzu/sdk'
import OpenAI from 'openai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CodexProvider, resetSubscriptionDowngrade } from '../codex.js'

/**
 * A whole conversation through the real loop and the real subscription driver,
 * with only the backend replaced. What the backend can cache is the start of
 * the request it was sent, in the order tools, instructions, input: so each
 * request is held to the one before it by how far the two agree from the start.
 */

type Body = {
	instructions?: string
	tools?: unknown[]
	input?: unknown[]
	prompt_cache_key?: string
}

const events = (output: Record<string, unknown>[], inputTokens: number) => [
	{ type: 'response.created', response: { id: 'resp' } },
	...output.flatMap((item, output_index) => [
		{ type: 'response.output_item.added', output_index, item },
		...(item.type === 'function_call'
			? [
					{
						type: 'response.function_call_arguments.delta',
						item_id: item.id,
						output_index,
						delta: item.arguments,
					},
				]
			: []),
		{ type: 'response.output_item.done', output_index, item },
	]),
	{
		type: 'response.completed',
		response: { id: 'resp', output, usage: { input_tokens: inputTokens, output_tokens: 5 } },
	},
]

const reasoning = (n: number) => ({
	type: 'reasoning',
	id: `rs_${n}`,
	summary: [],
	encrypted_content: `opaque-${n}`,
})
const call = (n: number) => ({
	type: 'function_call',
	id: `fc_${n}`,
	call_id: `call_${n}`,
	name: 'probe',
	arguments: '{}',
	status: 'completed',
})
const answer = {
	type: 'message',
	id: 'msg_end',
	role: 'assistant',
	status: 'completed',
	phase: 'final_answer',
	content: [{ type: 'output_text', text: 'All done.', annotations: [] }],
}

function setup(refuseDeveloperOnce: boolean) {
	const bodies: Body[] = []
	let main = 0
	let refused = false
	const provider = new CodexProvider({ accessToken: 'fixture', accountId: 'fixture' })
	const create = vi.fn(async (body: Body) => {
		const wire = JSON.stringify(body.input)
		if (wire.includes('Do not answer the question or call tools')) {
			return (async function* () {
				for (const event of events(
					[
						{
							type: 'message',
							id: 'side',
							role: 'assistant',
							status: 'completed',
							content: [{ type: 'output_text', text: '{"mode":"direct"}', annotations: [] }],
						},
					],
					10,
				))
					yield event
			})()
		}
		if (refuseDeveloperOnce && !refused && JSON.stringify(body.input).includes('"developer"')) {
			refused = true
			throw OpenAI.APIError.generate(
				400,
				{ message: "Invalid value: 'developer'." },
				"Invalid value: 'developer'.",
				new Headers(),
			)
		}
		bodies.push(structuredClone(body))
		const n = main++
		const output = n < 7 ? [reasoning(n), call(n)] : [reasoning(n), answer]
		return (async function* () {
			for (const event of events(output, 1000 * (n + 1))) yield event
		})()
	})
	;(provider as unknown as { client: unknown }).client = { responses: { create } }
	return { provider, bodies }
}

const dirs: string[] = []
beforeEach(() => resetSubscriptionDowngrade())
afterEach(() => {
	dirs.length = 0
})

async function converse(refuseDeveloperOnce: boolean) {
	const { provider, bodies } = setup(refuseDeveloperOnce)
	const prefixes: unknown[] = []
	const cwd = await mkdtemp(join(tmpdir(), 'namzu-codex-prefix-'))
	dirs.push(cwd)
	const probe = defineTool({
		name: 'probe',
		description: 'Probe.',
		inputSchema: MCPReconnectOptionsSchema,
		modelInputSchema: { type: 'object', properties: {}, additionalProperties: false },
		category: 'custom',
		permissions: [],
		readOnly: true,
		destructive: false,
		concurrencySafe: true,
		async execute() {
			return { success: true, output: 'probed' }
		},
	})
	const turn = await drainQuery(
		{
			provider,
			toolsets: [toolset('base', [probe])],
			agentId: 'prefix',
			agentName: 'Prefix',
			messages: [{ role: 'user', content: 'Probe seven times, then say you are done.' }],
			// A step's own guidance changes on every request; it is sent last.
			prepareStep: ({ stepNumber }) => ({ system: `Step ${stepNumber} guidance.` }),
			workingDirectory: cwd,
			turnConfig: {
				model: 'fixture-model',
				tokenBudget: 1_000_000,
				timeoutMs: 20_000,
				maxIterations: 12,
			},
			projectId: generateProjectId(),
			sessionId: generateSessionId(),
			topicId: generateTopicId(),
			tenantId: generateTenantId(),
		},
		(event) => {
			if (event.type === 'token_usage_updated') prefixes.push(event.requestPrefix)
		},
	)
	expect(turn.status).toBe('completed')
	return { bodies, prefixes }
}

/** The request's start as one list: every tool, the instructions, then each input item. */
function start(body: Body): string[] {
	return [
		...(body.tools ?? []).map((tool) => `tool:${JSON.stringify(tool)}`),
		`instructions:${body.instructions ?? ''}`,
		...(body.input ?? []).map((item) => `input:${JSON.stringify(item)}`),
	]
}

/** How many leading entries the two requests agree on. */
function agreed(before: string[], after: string[]): number {
	let i = 0
	while (i < before.length && i < after.length && before[i] === after[i]) i++
	return i
}

// Each case drives the whole query loop with a session store on disk (real filesystem I/O), and the
// first one also loads the loop's lazily imported modules: alone it takes about a second, but on a
// loaded runner the first case has taken nine. A genuine hang is still caught, at this bound.
const CONVERSATION_MS = 30_000

describe('consecutive requests of one subscription conversation', () => {
	for (const refuse of [false, true]) {
		it(
			`keep every earlier entry in place${refuse ? ' after the backend refused the developer item' : ''}`,
			async () => {
				const { bodies, prefixes } = await converse(refuse)
				expect(bodies.length).toBeGreaterThanOrEqual(8)
				for (let at = 1; at < bodies.length; at++) {
					const before = start(bodies[at - 1] as Body)
					const after = start(bodies[at] as Body)
					// The earlier request ends in its own request-only notes and this step's guidance,
					// which the next one does not repeat: everything before those must be.
					let stable = before.length
					while (
						stable > 0 &&
						/Current step context|Step \d+ guidance/.test(before[stable - 1] as string)
					) {
						stable--
					}
					expect(
						agreed(before, after),
						`request ${at + 1} changed an entry request ${at} had sent`,
					).toBeGreaterThanOrEqual(stable)
					expect((bodies[at] as Body).prompt_cache_key).toBe((bodies[0] as Body).prompt_cache_key)
				}
				// The log says the same without any content: every request after the first
				// kept the tools, the system text and every earlier message in place.
				const mainRequests = prefixes.filter((entry) => entry !== undefined) as {
					changed?: string[]
					firstChangedItem?: number
					cacheKey?: boolean
					developerRefused?: boolean
				}[]
				expect(mainRequests.length).toBeGreaterThanOrEqual(bodies.length)
				for (const entry of mainRequests.slice(1)) {
					if (entry.changed?.length === 0) expect(entry.firstChangedItem).toBeUndefined()
					// What the driver reports it sent, not what the loop asked for.
					expect(entry.cacheKey).toBe(true)
					expect(entry.developerRefused).toBe(refuse)
				}
			},
			CONVERSATION_MS,
		)
	}
})
