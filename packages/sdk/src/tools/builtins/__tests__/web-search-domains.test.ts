import { describe, expect, it } from 'vitest'

import type { WebSearchRequest } from '../../../connector/web/types.js'
import type { SessionId, TurnId } from '../../../types/ids/index.js'
import type { ToolContext } from '../../../types/tool/index.js'
import { WebSearchTool } from '../web.js'

const hit = (url: string) => ({ title: 'result', url })

function run(
	input: Record<string, unknown>,
	urls: string[],
): Promise<{
	result: Awaited<ReturnType<typeof WebSearchTool.execute>>
	seen: WebSearchRequest[]
}> {
	const seen: WebSearchRequest[] = []
	const context = {
		sessionId: '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b' as SessionId,
		turnId: 'b9dc517e-37ed-4289-afcd-b0d081254384' as TurnId,
		workingDirectory: '/tmp',
		abortSignal: new AbortController().signal,
		env: {},
		log: () => {},
		web: {
			search: {
				search: async (req: WebSearchRequest) => {
					seen.push(req)
					return { query: req.query, hits: urls.map(hit) }
				},
			},
		},
	} as unknown as ToolContext
	return WebSearchTool.execute(WebSearchTool.inputSchema.parse(input), context).then((result) => ({
		result,
		seen,
	}))
}

const urlsOf = (r: { output: string }) => r.output.match(/https?:\/\/\S+/g) ?? []

describe('web_search domain filters', () => {
	const urls = [
		'https://www.example.com/a',
		'https://docs.example.com/b',
		'https://notexample.com/c',
		'https://other.org/d',
	]

	it('allowed_domains keeps the host, its subdomains and www, case-insensitively, not look-alikes', async () => {
		const { result, seen } = await run({ query: 'q', allowed_domains: ['WWW.Example.com'] }, urls)
		expect(urlsOf(result)).toEqual(['https://www.example.com/a', 'https://docs.example.com/b'])
		expect(seen[0]?.allowedDomains).toEqual(['example.com'])
	})

	it('blocked_domains drops matching hosts', async () => {
		const { result } = await run({ query: 'q', blocked_domains: ['https://example.com/x'] }, urls)
		expect(urlsOf(result)).toEqual(['https://notexample.com/c', 'https://other.org/d'])
	})

	it('refuses both lists in one call, before any search', async () => {
		const { result, seen } = await run(
			{ query: 'q', allowed_domains: ['example.com'], blocked_domains: ['docs.example.com'] },
			urls,
		)
		expect(result.success).toBe(false)
		expect(result.error).toBe(
			'Error: Cannot specify both allowed_domains and blocked_domains in the same request',
		)
		expect(seen).toHaveLength(0)
	})

	it('accepts one list with the other empty', async () => {
		const { result } = await run(
			{ query: 'q', allowed_domains: ['example.com'], blocked_domains: [] },
			urls,
		)
		expect(result.success).toBe(true)
	})

	it('over-fetches when filtering and still returns limit results', async () => {
		const many = Array.from({ length: 9 }, (_, i) =>
			i % 2 === 0 ? `https://bad.com/${i}` : `https://ok.com/${i}`,
		)
		const { result, seen } = await run({ query: 'q', limit: 3, blocked_domains: ['bad.com'] }, many)
		expect(seen[0]?.limit).toBe(9)
		expect(urlsOf(result)).toHaveLength(3)
	})

	it('without filters the request and results are unchanged', async () => {
		const { result, seen } = await run({ query: 'q', limit: 2 }, urls)
		expect(seen[0]?.limit).toBe(2)
		expect(seen[0]?.allowedDomains).toBeUndefined()
		expect(urlsOf(result)).toHaveLength(2)
	})

	it('blocks a Unicode domain by its punycode host', async () => {
		const { result } = await run({ query: 'q', blocked_domains: ['bücher.de'] }, [
			'https://xn--bcher-kva.de/b',
			'https://example.com/c',
		])
		expect(urlsOf(result)).toEqual(['https://example.com/c'])
	})

	it('allows a Unicode domain by its punycode host', async () => {
		const { result } = await run({ query: 'q', allowed_domains: ['bücher.de'] }, [
			'https://xn--bcher-kva.de/b',
			'https://example.com/c',
		])
		expect(urlsOf(result)).toEqual(['https://xn--bcher-kva.de/b'])
	})

	it('drops a hit that has no host under a blocked-only filter', async () => {
		const { result } = await run({ query: 'q', blocked_domains: ['example.com'] }, [
			'mailto:a@example.com',
			'file:///x',
			'https://other.org/y',
		])
		expect(urlsOf(result)).toEqual(['https://other.org/y'])
	})
})
