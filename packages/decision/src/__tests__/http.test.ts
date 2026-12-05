import { describe, expect, it } from 'vitest'
import { DecisionError, HttpDecisionModel, createDecisionTool } from '../index.js'

interface Call {
	url: string
	init: RequestInit
	body: any
}

function fake(status: number, payload: unknown) {
	const calls: Call[] = []
	const f = (async (url: string, init: RequestInit) => {
		calls.push({ url: String(url), init, body: JSON.parse(String(init.body)) })
		return new Response(JSON.stringify(payload), { status })
	}) as unknown as typeof fetch
	return { calls, f }
}

describe('HttpDecisionModel', () => {
	it('yesno posts the systemone shape to the configured url and returns p', async () => {
		const { calls, f } = fake(200, { answers: { q: { noul: 0.42, type: 'noul' } } })
		const model = new HttpDecisionModel({ url: 'http://localhost:8080/decisions', fetch: f })
		const r = await model.yesno('state', 'is it?')
		expect(r).toEqual({ p: 0.42 })
		const c = calls[0]!
		expect(c.url).toBe('http://localhost:8080/decisions')
		expect(c.body.state).toBe('state')
		expect(c.body.questions.q).toEqual({ type: 'noul', instructions: 'is it?' })
		// Keyless by default: no Authorization header.
		expect((c.init.headers as Record<string, string>).Authorization).toBeUndefined()
	})

	it('yesno adds criteria when given, and leaves the field out when not', async () => {
		const withIt = fake(200, { answers: { q: { noul: 0.5, type: 'noul' } } })
		await new HttpDecisionModel({ url: 'http://h/d', fetch: withIt.f }).yesno('s', 'is it?', {
			criteria: 'Yes when it is.',
		})
		expect(withIt.calls[0]?.body.questions.q).toEqual({
			type: 'noul',
			instructions: 'is it?',
			criteria: { true: 'Yes when it is.' },
		})
		const without = fake(200, { answers: { q: { noul: 0.5, type: 'noul' } } })
		const model = new HttpDecisionModel({ url: 'http://h/d', fetch: without.f })
		await model.yesno('s', 'is it?')
		await model.yesno('s', 'is it?', { criteria: '' })
		expect(without.calls[0]?.body.questions.q).toEqual({ type: 'noul', instructions: 'is it?' })
		expect(without.calls[1]?.body.questions.q).toEqual({ type: 'noul', instructions: 'is it?' })
	})

	it('choice and score never carry the yes/no criteria text', async () => {
		const c = fake(200, { answers: { q: { choice: 'a', probabilities: { a: 1 } } } })
		await new HttpDecisionModel({ url: 'http://h/d', fetch: c.f }).choice('s', 'i', ['a', 'b'])
		expect(c.calls[0]?.body.questions.q.criteria).toEqual({ a: null, b: null })
	})

	it('sends the model field and a bearer token when configured', async () => {
		const { calls, f } = fake(200, { answers: { q: { noul: 0.5, type: 'noul' } } })
		const model = new HttpDecisionModel({
			url: 'http://host/decisions',
			model: 'laya-1',
			apiKey: 'k-1',
			headers: { 'x-trace': 't' },
			fetch: f,
		})
		await model.yesno('s', 'q')
		const c = calls[0]!
		expect(c.body.model).toBe('laya-1')
		expect((c.init.headers as Record<string, string>).Authorization).toBe('Bearer k-1')
		expect((c.init.headers as Record<string, string>)['x-trace']).toBe('t')
	})

	it('choice and score map their answers in the live shape', async () => {
		const choice = fake(200, {
			answers: { q: { choice: 'b', probabilities: { a: 0.3, b: 0.7 }, type: 'choice' } },
		})
		const cModel = new HttpDecisionModel({ url: 'http://h/d', fetch: choice.f })
		expect(await cModel.choice('s', 'pick', ['a', 'b'])).toEqual({
			option: 'b',
			probabilities: { a: 0.3, b: 0.7 },
		})
		expect(choice.calls[0]?.body.questions.q.criteria).toEqual({ a: null, b: null })

		const score = fake(200, {
			answers: { q: { score: 0.1, probabilities: { '0': 0.9, '1': 0.1 }, type: 'score' } },
		})
		const sModel = new HttpDecisionModel({ url: 'http://h/d', fetch: score.f })
		expect(await sModel.score('s', 'rate', ['lo', 'hi'])).toEqual({
			level: 0,
			probabilities: [0.9, 0.1],
			score: 0.1,
		})
		expect(score.calls[0]?.body.questions.q.criteria).toEqual(['lo', 'hi'])
	})

	it.each([
		{ kind: 'yesno', answer: { noul: 7 } },
		{ kind: 'yesno', answer: { noul: -1 } },
		{ kind: 'choice', answer: { choice: 'c' } },
		{ kind: 'choice', answer: { choice: 'a', probabilities: { a: 2 } } },
		{ kind: 'score', answer: { score: 99, probabilities: {} } },
		{ kind: 'score', answer: { score: 0, probabilities: { '99': 1 } } },
	] as const)('fails open on invalid $kind answers ($answer)', async ({ kind, answer }) => {
		const { f } = fake(200, { answers: { q: answer } })
		const tool = createDecisionTool(new HttpDecisionModel({ url: 'http://h/d', fetch: f }))
		await expect(
			tool.execute(
				{ kind, context: 's', question: 'q', options: ['a', 'b'], levels: ['lo', 'hi'] },
				{} as Parameters<typeof tool.execute>[1],
			),
		).resolves.toMatchObject({ success: true, data: { kind: 'unavailable' } })
	})

	it('throws DecisionError with status and code on a non-2xx', async () => {
		const { f } = fake(503, { error: { code: 'unavailable', message: 'server down' } })
		const model = new HttpDecisionModel({ url: 'http://h/d', fetch: f })
		const err = await model.yesno('s', 'q').catch((e: unknown) => e)
		expect(err).toBeInstanceOf(DecisionError)
		expect(err).toMatchObject({ status: 503, code: 'unavailable', message: 'server down' })
	})

	it('threads the abort signal into fetch', async () => {
		const { calls, f } = fake(200, { answers: { q: { noul: 0.5, type: 'noul' } } })
		const ac = new AbortController()
		await new HttpDecisionModel({ url: 'http://h/d', fetch: f }).yesno('s', 'q', {
			signal: ac.signal,
		})
		expect(calls[0]!.init.signal).toBe(ac.signal)
	})
})
