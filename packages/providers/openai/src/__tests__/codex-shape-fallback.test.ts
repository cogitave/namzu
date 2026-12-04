import type { ChatCompletionParams } from '@namzu/sdk'
import OpenAI from 'openai'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { resetSubscriptionDowngrade } from '../codex.js'
import { CodexProvider } from '../index.js'

const finishedStream = () =>
	(async function* () {
		yield { type: 'response.completed', response: { id: 'resp_fixture', output: [], usage: {} } }
	})()

function badRequest(message: string): Error {
	return OpenAI.APIError.generate(400, { message }, message, new Headers()) as Error
}

type Call = [Record<string, unknown>, { headers?: Record<string, string> }]

function setup(create: (...args: unknown[]) => Promise<unknown>) {
	const provider = new CodexProvider({
		accessToken: 'access',
		accountId: 'account',
		model: 'gpt-fixture',
	})
	const fn = vi.fn(create)
	;(provider as unknown as { client: { responses: { create: unknown } } }).client.responses = {
		create: fn,
	}
	const shapes: unknown[] = []
	const run = async (params: ChatCompletionParams = PARAMS) => {
		for await (const chunk of provider.chatStream(params)) {
			if (chunk.usage) shapes.push(chunk.usage.requestShape)
		}
	}
	return { fn, run, shapes, calls: () => fn.mock.calls as unknown as Call[] }
}

const PARAMS: ChatCompletionParams = {
	model: 'gpt-fixture',
	cacheKey: 'conv-1',
	messages: [
		{ role: 'system', content: 'Standing.' },
		{ role: 'user', content: 'hello' },
		{ role: 'system', content: 'Step note.' },
	],
}

const hasDeveloper = (body: Record<string, unknown>) =>
	(body.input as Array<{ role?: string }>).some((item) => item.role === 'developer')

describe('subscription route shape fallback', () => {
	beforeEach(() => resetSubscriptionDowngrade())

	it('sends the new shape on success', async () => {
		const { run, calls } = setup(async () => finishedStream())
		await run()
		expect(calls()).toHaveLength(1)
		const [body, opts] = calls()[0] as Call
		expect(body.instructions).toBe('Standing.')
		expect(hasDeveloper(body)).toBe(true)
		expect(body.prompt_cache_key).toBe('conv-1')
		expect(opts.headers?.session_id).toBe('conv-1')
	})

	it('resends once without the developer item after a 400 naming it, and remembers it', async () => {
		let n = 0
		const { run, calls } = setup(async () => {
			if (n++ === 0) throw badRequest("Invalid value: 'developer'. Unknown input[1].role")
			return finishedStream()
		})
		await run()
		expect(calls()).toHaveLength(2)
		const [body, opts] = calls()[1] as Call
		// The standing instructions stay alone in `instructions`; the step note keeps its
		// place in the input, as a user item, so the request still starts like the one before.
		expect(body.instructions).toBe('Standing.')
		expect(hasDeveloper(body)).toBe(false)
		expect(body.input).toEqual([
			{ type: 'message', role: 'user', content: 'hello' },
			{ type: 'message', role: 'user', content: 'Step note.' },
		])
		// The refusal named neither the header nor the key, so both stay.
		expect(opts.headers?.session_id).toBe('conv-1')
		expect(body.prompt_cache_key).toBe('conv-1')

		await run()
		expect(calls()).toHaveLength(3)
		const [later, laterOpts] = calls()[2] as Call
		expect(later.instructions).toBe('Standing.')
		expect(hasDeveloper(later)).toBe(false)
		expect(laterOpts.headers?.session_id).toBe('conv-1')
	})

	it('keeps instructions and the order of the input the same across a step that rewrites its note', async () => {
		let n = 0
		const { fn, calls } = setup(async () => {
			if (n++ === 0) throw badRequest("Invalid value: 'developer'.")
			return finishedStream()
		})
		const provider = new CodexProvider({ accessToken: 'a', accountId: 'b', model: 'gpt-fixture' })
		;(provider as unknown as { client: { responses: { create: unknown } } }).client.responses = {
			create: fn,
		}
		const step = (note: string): ChatCompletionParams => ({
			...PARAMS,
			messages: [
				{ role: 'system', content: 'Standing.' },
				{ role: 'user', content: 'hello' },
				{ role: 'assistant', content: 'working' },
				{ role: 'system', content: note },
			],
		})
		for (const note of ['note one', 'note two']) {
			for await (const _ of provider.chatStream(step(note))) {
				// drain
			}
		}
		const [first, second] = [calls()[1] as Call, calls()[2] as Call]
		expect(first[0].instructions).toBe(second[0].instructions)
		expect(JSON.stringify(first[0].input).split('note one')[0]).toBe(
			JSON.stringify(second[0].input).split('note two')[0],
		)
	})

	it('drops only the header when the error names only the header', async () => {
		let n = 0
		const { run, calls } = setup(async () => {
			if (n++ === 0) throw badRequest('Unsupported header: session_id')
			return finishedStream()
		})
		await run()
		const [body, opts] = calls()[1] as Call
		expect(opts.headers?.session_id).toBeUndefined()
		expect(body.prompt_cache_key).toBe('conv-1')
		expect(hasDeveloper(body)).toBe(true)
	})

	it('does not take a bad input item for a refused shape', async () => {
		const { run, calls } = setup(async () => {
			throw badRequest("Invalid 'input[7].content[0].image_url': unsupported image")
		})
		await expect(run()).rejects.toThrow()
		expect(calls()).toHaveLength(1)
		await expect(run()).rejects.toThrow()
		const [body, opts] = calls()[1] as Call
		expect(hasDeveloper(body)).toBe(true)
		expect(body.prompt_cache_key).toBe('conv-1')
		expect(opts.headers?.session_id).toBe('conv-1')
	})

	it('drops prompt_cache_key too when the error names it', async () => {
		let n = 0
		const { run, calls } = setup(async () => {
			if (n++ === 0) throw badRequest('Unknown parameter: prompt_cache_key')
			return finishedStream()
		})
		await run()
		expect((calls()[1] as Call)[0].prompt_cache_key).toBeUndefined()
	})

	it('does not retry an unrelated 400', async () => {
		const { run, calls } = setup(async () => {
			throw badRequest('context window exceeded')
		})
		await expect(run()).rejects.toThrow()
		expect(calls()).toHaveLength(1)
		await expect(run()).rejects.toThrow()
		expect(calls()).toHaveLength(2)
		expect(hasDeveloper((calls()[1] as Call)[0])).toBe(true)
	})

	it('does not retry when the refused shape fails twice, or on another status', async () => {
		const { run, calls } = setup(async () => {
			throw badRequest('bad developer role')
		})
		await expect(run()).rejects.toThrow()
		expect(calls()).toHaveLength(2)
		await expect(run()).rejects.toThrow()
		expect(calls()).toHaveLength(3)
	})

	it('does not retry a 500 that mentions the role', async () => {
		const { run, calls } = setup(async () => {
			throw OpenAI.APIError.generate(500, { message: 'role' }, 'role', new Headers())
		})
		await expect(run()).rejects.toThrow()
		expect(calls()).toHaveLength(1)
	})

	it('reports the shape it sent with the usage, after the refusal as before it', async () => {
		const sent = setup(async () => finishedStream())
		await sent.run()
		expect(sent.shapes).toEqual([{ cacheKey: true, sessionHeader: true }])

		resetSubscriptionDowngrade()
		let n = 0
		const dropped = setup(async () => {
			if (n++ === 0) throw badRequest('Unknown parameter: prompt_cache_key')
			return finishedStream()
		})
		await dropped.run()
		expect(dropped.shapes).toEqual([{ cacheKey: false, sessionHeader: true }])

		resetSubscriptionDowngrade()
		n = 0
		const noRole = setup(async () => {
			if (n++ === 0) throw badRequest("Invalid value: 'developer'. Supported roles are 'user'")
			return finishedStream()
		})
		await noRole.run()
		expect(noRole.shapes).toEqual([{ cacheKey: true, sessionHeader: true, developerRefused: true }])
	})

	it('reports the same shape when a healthy request first carries a developer item', async () => {
		const { run, calls, shapes } = setup(async () => finishedStream())
		await run({
			model: 'gpt-fixture',
			cacheKey: 'conv-1',
			messages: [
				{ role: 'system', content: 'Standing.' },
				{ role: 'user', content: 'hello' },
			],
		})
		await run()
		expect(hasDeveloper(calls()[0]?.[0] as Record<string, unknown>)).toBe(false)
		expect(hasDeveloper(calls()[1]?.[0] as Record<string, unknown>)).toBe(true)
		expect(shapes).toEqual([
			{ cacheKey: true, sessionHeader: true },
			{ cacheKey: true, sessionHeader: true },
		])
	})
})
