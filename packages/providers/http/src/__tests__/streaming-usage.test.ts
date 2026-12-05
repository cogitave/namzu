import { InMemorySessionLog, generateSessionId, runAgent } from '@namzu/sdk'
import { afterEach, expect, it, vi } from 'vitest'
import { HttpProvider } from '../client.js'

afterEach(() => vi.unstubAllGlobals())

it.each([
	{ placement: 'trailing frame', tokenBudget: undefined },
	{ placement: 'trailing frame', tokenBudget: 0 },
	{ placement: 'finish frame', tokenBudget: undefined },
])(
	'records usage from the $placement with token budget $tokenBudget',
	async ({ placement, tokenBudget }) => {
		const usage = { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }
		const frames = [
			{ id: 'c1', choices: [{ delta: { content: 'Hello' } }], usage: null },
			{
				id: 'c1',
				choices: [{ delta: {}, finish_reason: 'stop' }],
				usage: placement === 'finish frame' ? usage : null,
			},
		]
		if (placement === 'trailing frame') frames.push({ id: 'c1', choices: [], usage })
		const sse = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('')
		const fetchMock = vi.fn<typeof fetch>(async () => {
			return new Response(`${sse}data: [DONE]\n\n`, {
				headers: { 'Content-Type': 'text/event-stream' },
			})
		})
		vi.stubGlobal('fetch', fetchMock)

		const provider = new HttpProvider({ baseURL: 'https://example.com/v1', apiKey: 'fixture' })
		const sessionId = generateSessionId()
		const { output, turn } = await runAgent({
			provider,
			model: 'fixture',
			prompt: 'hi',
			tokenBudget,
			sessionId,
			sessionLog: new InMemorySessionLog({ sessionId }),
		})

		expect(turn.status).toBe('completed')
		expect(output).toBe('Hello')
		expect(turn.tokenUsage).toMatchObject({ promptTokens: 5, completionTokens: 2, totalTokens: 7 })
		expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
			stream: true,
			stream_options: { include_usage: true },
		})
	},
)
