import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { removeTempDirs } from '../../../__fixtures__/temp-dir.js'
import { InMemorySessionLog } from '../../../store/session-log/index.js'
import { fixtureId } from '../../../test-support/ids.js'
import { toolset } from '../../../toolsets/toolset.js'
import { deferred } from '../../../toolsets/wrappers.js'
import { type Message, createUserMessage } from '../../../types/message/index.js'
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
	projectId: fixtureId.project('prefix'),
	sessionId: fixtureId.session('prefix'),
	topicId: fixtureId.topic('prefix'),
	tenantId: fixtureId.tenant('prefix'),
}

const usage = {
	promptTokens: 1,
	completionTokens: 1,
	totalTokens: 2,
	cachedTokens: 0,
	cacheWriteTokens: 0,
}

function makeTool(name: string): ToolDefinition {
	return {
		name,
		description: `${name} does one thing.`,
		inputSchema: z.object({}),
		async execute() {
			return { success: true, output: `${name} output` }
		},
	}
}

type Step = { toolCall: string; arguments?: string } | { text: string }

/** Plays one script across the whole session; answers the kernel's own side requests apart. */
function scripted(steps: readonly Step[]) {
	const requests: ChatCompletionParams[] = []
	let index = 0
	const provider = {
		id: 'scripted',
		name: 'Scripted',
		requests,
		async *chatStream(params: ChatCompletionParams): AsyncIterable<StreamChunk> {
			const wire = JSON.stringify(params.messages)
			if (wire.includes('Do not answer the question or call tools')) {
				yield { id: 'l', delta: { content: '{"mode":"direct"}' } }
				yield { id: 'l', delta: {}, finishReason: 'stop', usage }
				return
			}
			requests.push(params)
			const step = steps[Math.min(index++, steps.length - 1)] ?? { text: 'done' }
			if ('toolCall' in step) {
				yield {
					id: 's',
					delta: {
						toolCalls: [
							{
								index: 0,
								id: `c${index}`,
								function: { name: step.toolCall, arguments: step.arguments ?? '{}' },
							},
						],
					},
				}
				yield { id: 's', delta: {}, finishReason: 'tool_calls', usage }
				return
			}
			yield { id: 's', delta: { content: step.text } }
			yield { id: 's', delta: {}, finishReason: 'stop', usage }
		},
	}
	return provider as unknown as LLMProvider & { requests: ChatCompletionParams[] }
}

/** The tools, each as sent. */
const toolList = (request: ChatCompletionParams) =>
	(request.tools ?? []).map((tool) => JSON.stringify(tool))

/** What a request says before its own request-only notes: those sit last and are new on every call. */
function stablePart(request: ChatCompletionParams): string[] {
	const messages = [...request.messages]
	while (messages.length > 0) {
		const last = messages[messages.length - 1] as { source?: { type?: string; kind?: string } }
		if (last.source?.type === 'runtime-context' && last.source.kind === 'step-context') {
			messages.pop()
			continue
		}
		break
	}
	// A timestamp is bookkeeping: no driver puts it on the wire.
	return messages.map((message) =>
		JSON.stringify(message, (key, value) => (key === 'timestamp' ? undefined : value)),
	)
}

/** The index of the first entry of `before` that `after` does not repeat in place, or -1. */
const firstRewrite = (before: readonly string[], after: readonly string[]) =>
	before.findIndex((entry, i) => after[i] !== entry)

describe('consecutive requests of one conversation', () => {
	it('keep everything before the newest turn byte for byte, whatever the turns did', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'namzu-prefix-'))
		dirs.push(dir)
		const host = deferred(toolset('host', [makeTool('aaa_first'), makeTool('mmm_second')]))
		const provider = scripted([
			// Turn 1: a plain answer.
			{ text: 'First answer.' },
			// Turn 2: a tool, then an answer.
			{ toolCall: 'read' },
			{ text: 'Read it.' },
			// Turn 3: load a deferred tool, use it, answer.
			{ toolCall: 'search_tools', arguments: '{"query":"select:mmm_second"}' },
			{ toolCall: 'mmm_second' },
			{ text: 'Used the loaded tool.' },
			// Turn 4 and 5: more tools after the load, then a plain turn.
			{ toolCall: 'read' },
			{ text: 'Read again.' },
			{ text: 'Last answer.' },
		])
		const turns = [2, 3, 4, 5, 6]
		const sessionLog = new InMemorySessionLog({ sessionId: scope.sessionId })
		let history: Message[] = []
		for (const turn of turns) {
			history = [...history, createUserMessage(`Request number ${turn}`)]
			const result = await drainQuery(
				{
					...scope,
					provider,
					toolsets: [toolset('base', [makeTool('read')]), host],
					sessionLog,
					agentId: 'prefix',
					agentName: 'Prefix',
					workingDirectory: dir,
					turnConfig: { model: 'mock', timeoutMs: 20_000, tokenBudget: 100_000, maxIterations: 6 },
					messages: history,
				},
				() => {},
			)
			history = [...result.messages]
		}
		expect(provider.requests.length).toBeGreaterThanOrEqual(9)

		for (let at = 1; at < provider.requests.length; at++) {
			const earlier = provider.requests[at - 1] as ChatCompletionParams
			const later = provider.requests[at] as ChatCompletionParams
			// Tools only ever grow at their end.
			expect(
				firstRewrite(toolList(earlier), toolList(later)),
				`request ${at + 1} reordered or changed the tools of request ${at}`,
			).toBe(-1)
			expect(
				firstRewrite(stablePart(earlier), stablePart(later)),
				`request ${at + 1} rewrote a message request ${at} had already sent`,
			).toBe(-1)
		}
	})
})
