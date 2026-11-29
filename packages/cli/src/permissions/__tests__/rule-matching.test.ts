/**
 * What a written rule decides: the tool name it resolves to, the sub-agent
 * type an `Agent(...)` rule reads, and the host a `WebFetch(domain:...)` rule
 * compares. Each case runs the real gate over the rules the loader folds from
 * the written lists, with the real tool definitions.
 */

import { AuthorizationGate, NOOP_LOGGER, WebFetchTool, buildAgentTool } from '@namzu/sdk'
import type { ToolDefinition } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'

import { foldRuleLists, parseRuleString } from '../rule-strings.js'
import { compilePermissions, currentToolName, mergePermissionTables } from '../rules.js'
import { toolKey } from '../tool-flags.js'

const agentTool: ToolDefinition = buildAgentTool({
	gateway: {} as never,
	workingDirectory: '/tmp/x',
	allowedAgentIds: ['explore', 'plan', 'reviewer'],
})

function gateOf(lists: { allow?: string[]; ask?: string[]; deny?: string[] }) {
	const folded = foldRuleLists(lists)
	expect(folded.problem).toBeUndefined()
	const { rules } = compilePermissions(folded.table as never)
	return new AuthorizationGate(
		{
			enabled: true,
			rules: [...rules],
			allowReadOnlyTools: false,
			denyDangerousPatterns: false,
			logDecisions: false,
		},
		NOOP_LOGGER,
	)
}

const agentCall = (gate: AuthorizationGate, input: Record<string, unknown>) =>
	gate.evaluate({ toolName: 'Agent', toolInput: input, toolDef: agentTool, commandDialect: 'sh' })
		.decision

const fetchCall = (gate: AuthorizationGate, url: string, prompt = 'summarise') =>
	gate.evaluate({
		toolName: 'web_fetch',
		toolInput: { url, prompt },
		toolDef: WebFetchTool,
		commandDialect: 'sh',
	}).decision

describe('rule names resolve to the registered tool name', () => {
	it('keeps the registered case of Agent, in either case, in lists, tables and flags', () => {
		expect(parseRuleString('Agent')?.tool).toBe('Agent')
		expect(parseRuleString('agent')?.tool).toBe('Agent')
		expect(currentToolName('AGENT')).toBe('Agent')
		expect(toolKey('Agent')).toBe('Agent')
		expect(toolKey('agent')).toBe('Agent')
	})

	it('reads any spelling of a snake_case tool as that tool', () => {
		expect(parseRuleString('WebFetch')?.tool).toBe('web_fetch')
		expect(parseRuleString('webFetch')?.tool).toBe('web_fetch')
		expect(currentToolName('Bash')).toBe('bash')
		expect(currentToolName('WEB_FETCH')).toBe('web_fetch')
	})

	it('leaves server tool names exactly as written', () => {
		expect(parseRuleString('mcp__Files__Delete')?.tool).toBe('mcp__Files__Delete')
	})

	it('a deny written as the list entry Agent refuses an Agent call', () => {
		const gate = gateOf({ deny: ['Agent'] })
		expect(agentCall(gate, { description: 'd', prompt: 'p', subagent_type: 'explore' })).toBe(
			'deny',
		)
	})

	it('a deny written in lower case refuses it too', () => {
		const gate = gateOf({ deny: ['agent'] })
		expect(agentCall(gate, { description: 'd', prompt: 'p', subagent_type: 'plan' })).toBe('deny')
	})
})

describe('Agent(name) reads the sub-agent type', () => {
	it('denies that sub-agent and no other', () => {
		const gate = gateOf({ deny: ['Agent(Explore)'] })
		expect(agentCall(gate, { description: 'd', prompt: 'p', subagent_type: 'explore' })).toBe(
			'deny',
		)
		expect(agentCall(gate, { description: 'd', prompt: 'p', subagent_type: 'plan' })).not.toBe(
			'deny',
		)
	})

	it('is not tripped by the word in the prompt or the label', () => {
		const gate = gateOf({ deny: ['Agent(Explore)'] })
		expect(
			agentCall(gate, {
				description: 'Explore the repo',
				prompt: 'Explore src and report',
				subagent_type: 'plan',
			}),
		).not.toBe('deny')
	})

	it('allows only the named sub-agent', () => {
		const gate = gateOf({ allow: ['Agent(reviewer)'] })
		expect(agentCall(gate, { description: 'd', prompt: 'p', subagent_type: 'reviewer' })).toBe(
			'allow',
		)
		expect(
			agentCall(gate, { description: 'reviewer', prompt: 'reviewer', subagent_type: 'plan' }),
		).not.toBe('allow')
	})

	it('asks for the named sub-agent', () => {
		const gate = gateOf({ ask: ['Agent(plan)'] })
		expect(agentCall(gate, { description: 'd', prompt: 'p', subagent_type: 'plan' })).toBe('review')
	})

	it('a deny or ask still fires when a one-agent roster leaves the type out', () => {
		const one: ToolDefinition = buildAgentTool({
			gateway: {} as never,
			workingDirectory: '/tmp/x',
			allowedAgentIds: ['reviewer'],
		})
		const call = (gate: AuthorizationGate, input: Record<string, unknown>) =>
			gate.evaluate({ toolName: 'Agent', toolInput: input, toolDef: one, commandDialect: 'sh' })
				.decision
		const bare = { description: 'd', prompt: 'p' }
		expect(call(gateOf({ deny: ['Agent(reviewer)'] }), bare)).toBe('deny')
		expect(call(gateOf({ ask: ['Agent(reviewer)'] }), bare)).toBe('review')
		expect(call(gateOf({ allow: ['Agent(reviewer)'] }), bare)).not.toBe('allow')
	})
})

describe('WebFetch(domain:...) compares the host', () => {
	const allowed = () => gateOf({ allow: ['WebFetch(domain:example.com)'] })

	it('allows the host, any scheme, path and query', () => {
		const gate = allowed()
		expect(fetchCall(gate, 'https://example.com/a?x=1')).toBe('allow')
		expect(fetchCall(gate, 'http://example.com')).toBe('allow')
		expect(fetchCall(gate, 'https://EXAMPLE.com:8443/x')).toBe('allow')
	})

	it('does not allow another host named in the query string', () => {
		const gate = allowed()
		expect(fetchCall(gate, 'https://evil.com/?r=https://example.com/x')).not.toBe('allow')
		expect(fetchCall(gate, 'https://evil.com/#://example.com/')).not.toBe('allow')
	})

	it('does not allow another host named in the prompt', () => {
		const gate = allowed()
		expect(fetchCall(gate, 'https://evil.com/', 'compare with https://example.com/x')).not.toBe(
			'allow',
		)
	})

	it('does not allow a look-alike host', () => {
		const gate = allowed()
		expect(fetchCall(gate, 'https://example.com.evil.com/')).not.toBe('allow')
		expect(fetchCall(gate, 'https://example.com@evil.com/')).not.toBe('allow')
		expect(fetchCall(gate, 'https://notexample.com/')).not.toBe('allow')
		expect(fetchCall(gate, 'https://sub.example.com/')).not.toBe('allow')
	})

	it('allows subdomains only for a wildcard, which is bounded by dots', () => {
		const gate = gateOf({ allow: ['WebFetch(domain:*.example.com)'] })
		expect(fetchCall(gate, 'https://sub.example.com/')).toBe('allow')
		expect(fetchCall(gate, 'https://a.b.example.com/')).toBe('allow')
		expect(fetchCall(gate, 'https://example.com/')).not.toBe('allow')
		expect(fetchCall(gate, 'https://evilexample.com/')).not.toBe('allow')
		expect(fetchCall(gate, 'https://evil.com/?q=sub.example.com')).not.toBe('allow')
	})

	it('a deny for the host still refuses look-alike spellings of it', () => {
		const gate = gateOf({ deny: ['WebFetch(domain:example.com)'] })
		expect(fetchCall(gate, 'https://example.com/a')).toBe('deny')
		expect(fetchCall(gate, 'https://EXAMPLE.COM./a')).toBe('deny')
		expect(fetchCall(gate, 'https://other.com/')).not.toBe('deny')
	})

	it('an ask for the host asks', () => {
		const gate = gateOf({ ask: ['WebFetch(domain:example.com)'] })
		expect(fetchCall(gate, 'https://example.com/a')).toBe('review')
	})

	it('a URL pattern tests the URL, not the prompt', () => {
		const gate = gateOf({ allow: ['WebFetch(https://docs.example.com/*)'] })
		expect(fetchCall(gate, 'https://docs.example.com/a?b=1&c=2')).toBe('allow')
		expect(fetchCall(gate, 'https://evil.com/', 'https://docs.example.com/x')).not.toBe('allow')
	})
})

describe('web_fetch declares its URL argument', () => {
	it('so a rule on it tests the URL whole', () => {
		expect(WebFetchTool.urlArgument).toBe('url')
	})
})

describe('a fetch allow that is not a plain host allows nothing', () => {
	it.each([
		['domain:example.com:8443', 'https://evil.com/?r=https://example.com:8443/x'],
		['domain:*example.com', 'https://evil.com/?r=http://example.com/x'],
		['domain:ex*.com', 'https://evil.com/?r=http://example.com/x'],
	])('%s does not admit %s', (spec, url) => {
		const gate = gateOf({ allow: [`WebFetch(${spec})`] })
		expect(fetchCall(gate, url)).not.toBe('allow')
	})

	it('reports it, and a deny written that way still refuses', () => {
		const compiled = compilePermissions({ web_fetch: { '*://example.com:8443/*': 'allow' } })
		expect(compiled.diagnostics.some((d) => d.pattern === '*://example.com:8443/*')).toBe(true)
		const gate = gateOf({ deny: ['WebFetch(domain:example.com:8443)'] })
		expect(fetchCall(gate, 'https://example.com:8443/x')).toBe('deny')
	})

	it('a wildcard inside a label stays inside the label', () => {
		const gate = gateOf({ allow: ['WebFetch(domain:ex*.com)'] })
		expect(fetchCall(gate, 'https://example.com/')).toBe('allow')
		expect(fetchCall(gate, 'https://ex.evil.com/')).not.toBe('allow')
	})
})

describe('two spellings of one tool in a table', () => {
	const decide = (table: Record<string, 'allow' | 'deny'>) =>
		agentCall(
			new AuthorizationGate(
				{
					enabled: true,
					rules: [...compilePermissions(table).rules],
					allowReadOnlyTools: false,
					denyDangerousPatterns: false,
					logDecisions: false,
				},
				NOOP_LOGGER,
			),
			{ description: 'd', prompt: 'p', subagent_type: 'plan' },
		)

	it('the deny stands in either key order', () => {
		expect(decide({ agent: 'allow', Agent: 'deny' })).toBe('deny')
		expect(decide({ Agent: 'deny', agent: 'allow' })).toBe('deny')
	})

	it('a merged table keeps one entry with the stricter effect', () => {
		const merged = mergePermissionTables([{ agent: 'allow' }, { Agent: 'deny' }])
		expect(merged).toEqual({ Agent: 'deny' })
		expect(decide(merged as Record<string, 'deny'>)).toBe('deny')
	})
})

describe('Agent(name) allow compares the type exactly', () => {
	it('does not admit a type that differs only by case; a deny still does', () => {
		const call = { description: 'd', prompt: 'p', subagent_type: 'Reviewer' }
		expect(agentCall(gateOf({ allow: ['Agent(reviewer)'] }), call)).not.toBe('allow')
		expect(agentCall(gateOf({ deny: ['Agent(reviewer)'] }), call)).toBe('deny')
	})
})
