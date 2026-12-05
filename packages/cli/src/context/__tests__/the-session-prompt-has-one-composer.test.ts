import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { CONVERSATION_EVIDENCE_GUIDANCE } from '../../integrations/sessions/conversation-search.js'
import {
	NAMZU_DELEGATION_DOCTRINE,
	NAMZU_PLAN_FILE_DOCTRINE,
	NAMZU_PLAN_MODE_DOCTRINE,
} from '../doctrine.js'
import { composeEnvironmentPrompt } from '../environment.js'
import { AGENT_LAUNCH_TOOL } from '../identity.js'
import {
	ASK_USER_QUESTION_GUIDANCE,
	BROWSER_WEB_TASK_GUIDANCE,
	DEFERRED_TOOL_GUIDANCE,
	SHELL_ESCAPE_GUIDANCE,
	type SessionPromptFacts,
	type SessionPromptInput,
	type SessionPromptTurn,
	composeSessionSystemPrompt,
	sessionPromptInput,
} from '../system-prompt.js'

const state: SessionPromptInput = {
	browserDesktopRouting: 'ROUTING',
	palBlock: 'PALS',
	environment: 'ENVIRONMENT',
	delegationAvailable: true,
	conversationEvidence: 'EVIDENCE',
	toolsDeferred: true,
	permissionMode: 'auto',
	systemNote: 'NOTE',
	skillsOverflowNote: 'OVERFLOW',
}

const compose = (over: Partial<SessionPromptInput> = {}) =>
	composeSessionSystemPrompt({ ...state, ...over }) ?? ''

describe('the session system prompt', () => {
	// What both assembly sites in `tui/agent.ts` hand over: the same facts, and
	// the few things that belong to the turn.
	const facts: SessionPromptFacts = {
		browserDesktopRouting: 'ROUTING',
		palBlock: 'PALS',
		environment: 'ENVIRONMENT',
		conversationSessions: {},
		anyToolDeferred: true,
		skillsOverflowNote: 'OVERFLOW',
	}
	const newTurn: SessionPromptTurn = {
		permissionMode: 'auto',
		extraSystem: 'SKILLS',
		systemNote: 'NOTE',
	}
	const fromFacts = (f: Partial<SessionPromptFacts> = {}, t: Partial<SessionPromptTurn> = {}) =>
		composeSessionSystemPrompt(sessionPromptInput({ ...facts, ...f }, { ...newTurn, ...t })) ?? ''

	it('is the same text for a new turn and a resumed turn that hold the same facts', () => {
		const resumed = fromFacts()
		expect(fromFacts({}, {})).toBe(resumed)
		expect(resumed).toContain('SKILLS')
		expect(resumed).toContain('NOTE')
	})

	it('carries no workflow section: the workflow tool says its own rules in its description', () => {
		expect(fromFacts()).not.toContain('`workflow` tool')
		expect(fromFacts()).not.toContain('agent_task_list')
	})

	it('omits both delegation doctrine and identity guidance when Agent is withheld', () => {
		const restricted = fromFacts({ withheldTools: [AGENT_LAUNCH_TOOL] })
		expect(restricted).not.toContain(NAMZU_DELEGATION_DOCTRINE)
		expect(restricted).not.toContain(`\`${AGENT_LAUNCH_TOOL}\``)
	})

	// A section that names a tool a deferring session does not send ends with
	// one line saying how to load it; that line goes with the deferral.
	const withoutLoadNotes = (text: string) =>
		text.replace(/\n[^\n]*are deferred: load [^\n]*before the first call\./g, '')

	it.each([
		['nothing is deferred', { anyToolDeferred: false }, DEFERRED_TOOL_GUIDANCE],
		[
			'there are no conversation sessions',
			{ conversationSessions: undefined },
			CONVERSATION_EVIDENCE_GUIDANCE,
		],
	] as const)('drops one section when %s, and only that section', (_name, change, gone) => {
		const full = fromFacts()
		const less = fromFacts(change)
		expect(full).toContain(gone)
		expect(less).not.toContain(gone)
		expect(less.length).toBeLessThan(full.length)
		expect(
			withoutLoadNotes(full)
				.replace(gone, '')
				.replace(/\n{3,}/g, '\n\n'),
		).toBe(withoutLoadNotes(less))
	})

	it('says how to go about a web task only when the browser tools were mounted, and the same on a resumed turn', () => {
		const withTask = fromFacts({ browserWebTask: BROWSER_WEB_TASK_GUIDANCE })
		expect(withTask).toContain(BROWSER_WEB_TASK_GUIDANCE)
		expect(fromFacts({ browserWebTask: undefined })).not.toContain('Working on a website')
		expect(withoutLoadNotes(withTask).replace(`${BROWSER_WEB_TASK_GUIDANCE}\n\n`, '')).toBe(
			withoutLoadNotes(fromFacts()),
		)
		expect(fromFacts({ browserWebTask: BROWSER_WEB_TASK_GUIDANCE })).toBe(withTask)
	})

	it('tells the web-task paragraph what a small model needs: search, one action then read, change approach, web_fetch first then the browser, no shell fetch, page values, no credentials, confirm', () => {
		for (const part of [
			"site's own search",
			'one action',
			'Say a page is open only when the browser result for this step confirms the requested page loaded',
			'If the call failed or the page is unconfirmed, report that, give the error if available, and do not ask the person to sign in',
			'changed nothing twice',
			'use web_fetch first',
			'If web_fetch returns 403, an empty page or only script, use the browser instead',
			'do not fetch a public page with curl or wget',
			'Do not repeat a search query or reopen a page',
			'a code displayed in another tab',
			'Passwords and one-time codes are never typed',
			'cannot be done or confirmed',
			'carry on with every other step the page lets you do',
			'report which step was left and why',
			'say so in your report instead of looking for it',
			'report what the page showed',
		]) {
			expect(BROWSER_WEB_TASK_GUIDANCE).toContain(part)
		}
	})

	it('tells a deferring session to load the tools a section names, and an eager one nothing', () => {
		const sections = { browserWebTask: BROWSER_WEB_TASK_GUIDANCE, memoryGuidance: 'MEMORY' }
		const deferring = fromFacts(sections)
		expect(deferring).toContain(
			'The browser tools (browser, browser_act) are deferred: load them with search_tools',
		)
		expect(deferring).toContain(
			'The memory tools (save_memory, update_memory, search_memory, read_memory, delete_memory) are deferred',
		)
		expect(deferring).toContain('search_conversation and read_conversation are deferred')
		const eager = fromFacts({ ...sections, anyToolDeferred: false, toolLoading: 'eager' })
		expect(eager).not.toContain('search_tools')
	})

	it('treats deferred tool loading as deferred even when no tool is marked', () => {
		expect(fromFacts({ toolLoading: 'deferred', anyToolDeferred: false })).toContain(
			DEFERRED_TOOL_GUIDANCE,
		)
	})

	it('keeps the prefix before the first per-turn section identical across turns that differ in them', () => {
		const one = fromFacts(
			{ environment: 'ENVIRONMENT one' },
			{ extraSystem: 'SKILLS one', systemNote: 'NOTE one' },
		)
		const two = fromFacts(
			{ environment: 'ENVIRONMENT two' },
			{ extraSystem: 'SKILLS two', systemNote: undefined },
		)
		const stable = fromFacts(
			{ environment: undefined, skillsOverflowNote: undefined },
			{
				extraSystem: undefined,
				systemNote: undefined,
			},
		)
		expect(one).not.toBe(two)
		expect(one.startsWith(stable)).toBe(true)
		expect(two.startsWith(stable)).toBe(true)
		expect(one.slice(0, one.indexOf('ENVIRONMENT'))).toBe(two.slice(0, two.indexOf('ENVIRONMENT')))
	})

	it('states no approval stance whatever mode the session runs in: the mode notice carries it', () => {
		const prompts = ['strict', 'classify', 'auto', 'prompt', 'bypass'].map((permissionMode) =>
			fromFacts({}, { permissionMode }),
		)
		for (const prompt of prompts) expect(prompt).toBe(prompts[0])
	})

	it('adds the plan doctrine to the prefix as one section when plan mode starts, and moves nothing else', () => {
		// The doctrine sits in the cached prefix, so a mode switch re-keys it
		// once; this pins that it is the only thing that switch changes.
		const auto = fromFacts()
		const plan = fromFacts({}, { permissionMode: 'plan' })
		expect(plan.replace(`${NAMZU_PLAN_MODE_DOCTRINE}\n\n`, '')).toBe(auto)
	})

	it('leaves the whole system prompt byte-identical across a new day and a checkout', () => {
		const environmentOn = (today: string, branch: string) =>
			composeEnvironmentPrompt(
				{ today, branch, isRepository: true, boundary: { escape: 'ask', interactive: true } },
				{ stable: true },
			)
		const monday = fromFacts({ environment: environmentOn('2026-10-26', 'main') })
		expect(fromFacts({ environment: environmentOn('2026-10-27', 'main') })).toBe(monday)
		expect(fromFacts({ environment: environmentOn('2026-10-26', 'fix/x') })).toBe(monday)
	})

	it('leaves the prefix byte-identical when plan mode toggles and the plan-mode reminder carries the file doctrine', () => {
		const planFacts = { planPath: '/tmp/plan.md' }
		const auto = fromFacts(planFacts, { permissionMode: 'auto', planInReminders: true })
		const plan = fromFacts(planFacts, { permissionMode: 'plan', planInReminders: true })
		expect(plan).toBe(auto)
		expect(plan).not.toContain(NAMZU_PLAN_FILE_DOCTRINE)
	})

	it('gives a resumed turn the deferred-tool guidance, plan doctrine and note', () => {
		const text = compose({ permissionMode: 'plan', planPath: '/tmp/plan.md' })
		expect(text).toContain(DEFERRED_TOOL_GUIDANCE)
		expect(text).toContain(NAMZU_PLAN_FILE_DOCTRINE)
		expect(text).toContain('NOTE')
		expect(text).not.toContain(NAMZU_PLAN_MODE_DOCTRINE)
	})

	it('uses the plan-mode doctrine when the session has no plan file', () => {
		expect(compose({ permissionMode: 'plan' })).toContain(NAMZU_PLAN_MODE_DOCTRINE)
	})

	it('names the conversation host in the identity', () => {
		expect(fromFacts({ hostName: 'Namzu Desktop' })).toContain('assistant in Namzu Desktop.')
		expect(compose()).toContain('assistant in the Namzu CLI.')
	})

	it('offers delegation only with the Agent tool', () => {
		expect(compose()).toContain(NAMZU_DELEGATION_DOCTRINE)
		expect(compose({ delegationAvailable: false })).not.toContain(NAMZU_DELEGATION_DOCTRINE)
	})

	it('leaves out the deferred-tool guidance when nothing is deferred', () => {
		expect(compose({ toolsDeferred: false })).not.toContain(DEFERRED_TOOL_GUIDANCE)
	})

	it('is the only place that lists the sections: the agent file names none of the doctrines', () => {
		const source = readFileSync(
			fileURLToPath(new URL('../../tui/agent.ts', import.meta.url)),
			'utf8',
		)
		for (const name of [
			'NAMZU_IDENTITY',
			'NAMZU_WORKING_DOCTRINE',
			'NAMZU_DELEGATION_DOCTRINE',
			'NAMZU_PLAN_MODE_DOCTRINE',
			'NAMZU_PLAN_FILE_DOCTRINE',
		]) {
			expect(source, name).not.toContain(name)
		}
		expect(source.match(/composeSessionSystemPrompt\(/g)).toHaveLength(2)
	})
})

describe('the shell-escape guidance', () => {
	const base = {
		delegationAvailable: false,
		toolsDeferred: false,
	}

	it('is in the prompt of a session with a person typing at it, once', () => {
		const prompt = composeSessionSystemPrompt({
			...base,
			shellEscapeGuidance: SHELL_ESCAPE_GUIDANCE,
		})
		expect(prompt?.split(SHELL_ESCAPE_GUIDANCE)).toHaveLength(2)
	})

	it('is left out where nobody types', () => {
		expect(composeSessionSystemPrompt({ ...base })).not.toContain('`!`')
	})

	it('warns that a prompt cannot be answered', () => {
		expect(SHELL_ESCAPE_GUIDANCE).toContain('cannot answer a prompt')
	})
})

describe('the question guidance', () => {
	const base = {
		delegationAvailable: false,
		toolsDeferred: false,
	}

	it('is in the prompt once when the question tool is mounted for a card host', () => {
		const prompt = composeSessionSystemPrompt({
			...base,
			questionGuidance: ASK_USER_QUESTION_GUIDANCE,
		})
		expect(prompt?.split(ASK_USER_QUESTION_GUIDANCE)).toHaveLength(2)
	})

	it('is left out where the tool is not mounted, so no prompt names a tool the model lacks', () => {
		expect(composeSessionSystemPrompt({ ...base })).not.toContain('ask_user_question')
	})

	it('sends the model to the tool, never the shell, and never for a secret', () => {
		expect(ASK_USER_QUESTION_GUIDANCE).toContain('`ask_user_question`')
		expect(ASK_USER_QUESTION_GUIDANCE).toContain('the shell has no keyboard')
		expect(ASK_USER_QUESTION_GUIDANCE).toContain('never ask for a password')
	})
})

it('teaches the package runner and leaves project approval to the person', () => {
	const prompt = compose({ delegationAvailable: false, toolsDeferred: false })
	expect(prompt).toContain('namzu mcp add <name> -- npx -y <package> <args>')
	expect(prompt).toContain('Prefer `-s local`')
	expect(prompt).toContain('Use `-s project` only when they want to share it')
	expect(prompt).toContain('The person answers project server approvals')
})
