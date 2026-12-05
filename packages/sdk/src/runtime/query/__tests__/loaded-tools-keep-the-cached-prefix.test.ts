import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { removeTempDirs } from '../../../__fixtures__/temp-dir.js'
import { CompactionConfigSchema } from '../../../config/runtime.js'
import { InMemorySessionLog } from '../../../store/session-log/index.js'
import { fixtureId } from '../../../test-support/ids.js'
import { toolset } from '../../../toolsets/toolset.js'
import type { Toolset } from '../../../toolsets/types.js'
import { deferred } from '../../../toolsets/wrappers.js'
import {
	type Message,
	createAssistantMessage,
	createToolMessage,
	createUserMessage,
} from '../../../types/message/index.js'
import type {
	ChatCompletionParams,
	LLMProvider,
	StreamChunk,
} from '../../../types/provider/index.js'
import type { ToolDefinition } from '../../../types/tool/index.js'
import { drainQuery } from '../index.js'

const dirs: string[] = []
afterEach(async () => {
	await removeTempDirs(dirs)
	dirs.length = 0
})

const scope = {
	projectId: fixtureId.project('load-order'),
	sessionId: fixtureId.session('load-order'),
	topicId: fixtureId.topic('load-order'),
	tenantId: fixtureId.tenant('load-order'),
}

const usage = {
	promptTokens: 1,
	completionTokens: 1,
	totalTokens: 2,
	cachedTokens: 0,
	cacheWriteTokens: 0,
}

function makeTool(name: string, run?: () => void): ToolDefinition {
	return {
		name,
		description: `${name} does one thing.`,
		inputSchema: z.object({}),
		async execute() {
			run?.()
			return { success: true, output: 'ok' }
		},
	}
}

/**
 * A provider that answers each kind of request on its own: the history lookup
 * the kernel makes at the start of a turn with history, a summary request, and
 * the main steps, which play a script and are the only ones kept in `requests`.
 */
function scripted(steps: readonly ({ toolCall?: string } | { text: string })[]) {
	const requests: ChatCompletionParams[] = []
	const side: ChatCompletionParams[] = []
	let index = 0
	const provider = {
		id: 'scripted',
		name: 'Scripted',
		requests,
		side,
		async *chatStream(params: ChatCompletionParams): AsyncIterable<StreamChunk> {
			const wire = JSON.stringify(params.messages)
			if (wire.includes('Do not answer the question or call tools')) {
				side.push(params)
				yield { id: 'l', delta: { content: '{"mode":"direct"}' } }
				yield { id: 'l', delta: {}, finishReason: 'stop', usage }
				return
			}
			if (wire.includes('structured summary') && !params.tools?.length) {
				side.push(params)
				yield { id: 'sm', delta: { content: 'A summary of the work.' } }
				yield { id: 'sm', delta: {}, finishReason: 'stop', usage }
				return
			}
			requests.push(params)
			const step = steps[Math.min(index++, steps.length - 1)] ?? { text: 'done' }
			if ('toolCall' in step && step.toolCall) {
				yield {
					id: 's',
					delta: {
						toolCalls: [
							{ index: 0, id: `c${index}`, function: { name: step.toolCall, arguments: '{}' } },
						],
					},
				}
				yield { id: 's', delta: {}, finishReason: 'tool_calls', usage }
				return
			}
			yield { id: 's', delta: { content: 'text' in step ? step.text : 'done' } }
			yield { id: 's', delta: {}, finishReason: 'stop', usage }
		},
	}
	return provider as unknown as LLMProvider & {
		requests: ChatCompletionParams[]
		side: ChatCompletionParams[]
	}
}

async function run(
	provider: LLMProvider,
	toolsets: readonly Toolset[],
	messages: Message[],
	compact: boolean,
) {
	const dir = await mkdtemp(join(tmpdir(), 'namzu-load-order-'))
	dirs.push(dir)
	return drainQuery(
		{
			...scope,
			provider,
			toolsets,
			sessionLog: new InMemorySessionLog({ sessionId: scope.sessionId }),
			agentId: 'load-order',
			agentName: 'Loaded tools',
			workingDirectory: dir,
			turnConfig: { model: 'mock', timeoutMs: 20_000, tokenBudget: 100_000, maxIterations: 4 },
			...(compact
				? {
						compactionConfig: CompactionConfigSchema.parse({
							strategy: 'structured',
							contextWindowTokens: 1_000,
							llmVerification: false,
							clearToolResults: false,
							keepRecentMessages: 2,
						}),
					}
				: {}),
			messages,
		},
		() => {},
	)
}

const names = (request: ChatCompletionParams | undefined) =>
	(request?.tools ?? []).map((tool) => tool.function.name)

describe('tools loaded on request', () => {
	const host = () =>
		deferred(
			toolset('host', [makeTool('aaa_first'), makeTool('mmm_second'), makeTool('zzz_third')]),
		)
	const early = () => toolset('early', [makeTool('read')])
	const late = () => toolset('late', [makeTool('write')])

	function history(loaded: readonly string[], summarised = false): Message[] {
		const source = host().source
		const receipt = (name: string) => ({ name, sourceId: source.id, sourceKind: source.kind })
		const messages: Message[] = [createUserMessage('FIRST_REQUEST')]
		loaded.forEach((name, index) => {
			messages.push(
				createAssistantMessage(null, [
					{
						id: `load-${index}`,
						type: 'function',
						function: { name: 'search_tools', arguments: `{"query":"select:${name}"}` },
					},
				]),
				createToolMessage('Activated 1 tool(s)', `load-${index}`, false, [receipt(name)]),
			)
		})
		if (summarised) {
			messages.push(
				createAssistantMessage(`Earlier work. ${'background '.repeat(800)}`),
				createUserMessage('SECOND_REQUEST'),
				createAssistantMessage(`More work. ${'context '.repeat(800)}`),
			)
		}
		messages.push(createUserMessage('LAST_REQUEST'))
		return messages
	}

	it('are appended after the tools loaded from the start, in the order they were loaded', async () => {
		const provider = scripted([{ text: 'done' }])
		await run(provider, [early(), host(), late()], history(['zzz_third', 'aaa_first']), false)
		const sent = names(provider.requests[0])
		expect(sent.slice(-2)).toEqual(['zzz_third', 'aaa_first'])
		expect(sent).not.toContain('mmm_second')
		expect(sent.indexOf('read')).toBeLessThan(sent.indexOf('zzz_third'))
		expect(sent.indexOf('write')).toBeLessThan(sent.indexOf('zzz_third'))
	})

	it('extend the previous request instead of reshaping it', async () => {
		const before = scripted([{ text: 'done' }])
		await run(before, [early(), host(), late()], history(['zzz_third']), false)
		const after = scripted([{ text: 'done' }])
		await run(after, [early(), host(), late()], history(['zzz_third', 'aaa_first']), false)
		const one = names(before.requests[0])
		const two = names(after.requests[0])
		expect(two.slice(0, one.length)).toEqual(one)
		expect(two).toHaveLength(one.length + 1)
	})

	it('keep their order across a compaction', async () => {
		const plain = scripted([{ text: 'done' }])
		await run(plain, [early(), host(), late()], history(['zzz_third', 'aaa_first']), false)
		const compacted = scripted([{ text: 'done' }])
		await run(compacted, [early(), host(), late()], history(['zzz_third', 'aaa_first'], true), true)
		expect(names(compacted.requests[0])).toEqual(names(plain.requests[0]))
	})
})
