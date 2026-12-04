import { parseWorkflowMeta } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { WORKFLOW_AUTHORING_GUIDANCE, WORKFLOW_AUTHORING_SKILL } from '../guidance.js'
import {
	WORKFLOW_GUIDANCE_POINTER,
	WORKFLOW_TOOL_DESCRIPTION,
	workflowRefusal,
	workflowToolDescription,
} from '../offering.js'

describe('who may start one', () => {
	it('lets a turn with someone to review it start one', () => {
		expect(workflowRefusal({ interactive: true, mode: 'prompt' })).toBeUndefined()
		expect(workflowRefusal({ interactive: true, mode: 'accept-edits' })).toBeUndefined()
	})

	it('lets a session set to run without asking start one, with nobody there', () => {
		expect(workflowRefusal({ interactive: false, mode: 'auto' })).toBeUndefined()
		expect(workflowRefusal({ interactive: false, mode: 'bypass' })).toBeUndefined()
	})

	it('refuses, in plain words, when nobody can review it and the session still asks', () => {
		for (const mode of ['prompt', 'accept-edits', 'strict', 'plan', 'classify']) {
			const reason = workflowRefusal({ interactive: false, mode })
			expect(reason).toContain('nobody to ask')
			expect(reason).toContain('--permission-mode bypass')
		}
	})
})

describe('the description the model reads', () => {
	it('covers the language and its limits', () => {
		for (const needle of [
			'export const meta',
			'agent(prompt',
			'parallel(',
			'pipeline(',
			'phase(title)',
			'log(message)',
			'args',
			'budget',
			'null',
			'8000',
			'Agent tool',
			'approves or declines',
		]) {
			expect(WORKFLOW_TOOL_DESCRIPTION).toContain(needle)
		}
	})
})

describe('what the tool description says about failures', () => {
	it('tells the model a failed thunk becomes null but a script mistake fails the run', () => {
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain(
			'A thunk that throws, or whose agent failed, becomes null',
		)
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain('A stage that throws drops its item to null')
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain('fails the whole run with an error')
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain('filter the nulls')
	})
})

describe('the opt-in rule the model reads', () => {
	it('names the opt-ins and refuses everything else in the tool text only', () => {
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain('"hypermode"')
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain('hypermode is on')
		expect(WORKFLOW_TOOL_DESCRIPTION).not.toContain('/workflow')
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain('do not call')
	})

	it('says the opt-in list once, in the description, with the standing hypermode opt-in', () => {
		expect(WORKFLOW_TOOL_DESCRIPTION.match(/Call it only after an explicit opt-in/g)).toHaveLength(
			1,
		)
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain(
			'When hypermode is on, that is a standing opt-in: author and run a workflow for every substantive task',
		)
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain(
			'work alone only on a conversational or trivial turn',
		)
		expect(WORKFLOW_TOOL_DESCRIPTION).not.toContain('you ask one question first')
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain('saved workflow')
	})

	it('offers a third path for a task that did not opt in: say what a workflow would cost and ask', () => {
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain(
			'roughly what it would cost, and ask whether to run one',
		)
	})

	it('has a Hypermode section in the guidance that names the keyword turn and the standing mode', () => {
		expect(WORKFLOW_AUTHORING_GUIDANCE).toContain('## Hypermode')
		for (const needle of [
			'keyword "hypermode"',
			'author and run a workflow for every substantive task by default',
			'token cost is not a constraint',
			'one per phase',
			'Work alone only on a conversational turn or a trivial mechanical edit',
			'hypermode is off, the opt-in rule in the tool description applies again',
		])
			expect(WORKFLOW_AUTHORING_GUIDANCE.replace(/\n\s+/g, ' ')).toContain(needle)
	})

	it('sends a status question to the run’s state, not to the launch receipt', () => {
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain('When asked how it is going')
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain('`agent_task_list`')
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain('which is only a receipt')
		expect(WORKFLOW_TOOL_DESCRIPTION).toContain(
			'still running until its completion message has arrived',
		)
	})

	it('carries the quality patterns without a skill tool, through the inlined guidance', () => {
		for (const pattern of [
			'Adversarial verify',
			'Judge panel',
			'Loop until dry',
			'Completeness critic',
		])
			expect(WORKFLOW_TOOL_DESCRIPTION).toContain(pattern)
	})
})

describe('the description carries a sample call', () => {
	it('shows one call whose script parses as JSON with a literal meta first', () => {
		const at = WORKFLOW_TOOL_DESCRIPTION.indexOf('Example call')
		expect(at).toBeGreaterThan(-1)
		const line = WORKFLOW_TOOL_DESCRIPTION.slice(at).split('\n')[0] ?? ''
		const json = line.slice(line.indexOf('{'), line.lastIndexOf('}') + 1)
		const call = JSON.parse(json) as { script: string; args: unknown }
		expect(call.script.startsWith('export const meta = {')).toBe(true)
		expect(call.script).toContain('parallel(')
		expect(call.args).toEqual({ packages: ['core', 'web'] })
	})
})

describe('the wording rules the model reads', () => {
	const lines = WORKFLOW_TOOL_DESCRIPTION.split('\n')
	const metaLine = lines.find((line) => line.startsWith('export const meta')) ?? ''
	const exampleCall = lines.find((line) => line.startsWith('Example call')) ?? ''
	const exampleScript = JSON.parse(
		exampleCall.slice(exampleCall.indexOf('{"script"')).replace(/\.$/, ''),
	).script as string

	it('states each convention and the limits that go with it, in a short paragraph', () => {
		const rules = lines.find((line) => line.startsWith('The operator reads these words')) ?? ''
		for (const needle of [
			'lower-case words joined by hyphens, a verb first',
			'at most 80 characters',
			'one plain line',
			'no method words',
			'at most 500',
			'one entry per stage',
			'one or two capitalised words',
			'letter for letter in phase() and opts.phase',
			'case is ignored when matching',
			'at most 300',
			'kind:target under 40 characters',
			'first 60 characters of the prompt',
			'short facts with counts',
			'left out whenever the script capped something',
		]) {
			expect(rules).toContain(needle)
		}
		expect(rules.length).toBeLessThan(900)
	})

	it('follows its own rules in both examples', () => {
		for (const source of [metaLine, exampleScript]) {
			const meta = parseWorkflowMeta(source)
			expect(meta.name).toMatch(/^[a-z]+(-[a-z]+)*$/)
			expect(meta.description.length).toBeLessThan(120)
			expect(meta.phases.length).toBeGreaterThan(0)
			for (const phase of meta.phases) {
				expect(phase.title).toMatch(/^[A-Z][a-z]*( [A-Z]?[a-z]+)?$/)
				expect(phase.detail).toBeDefined()
			}
		}
		const used = exampleScript.match(/label: "([^"]*)"/)
		expect(used?.[1]).toMatch(/^[a-z]+:$/)
		expect(exampleScript).toContain('phase: "Scan"')
	})
})

describe('how the model is handed the authoring guidance', () => {
	const withSkill = workflowToolDescription({ skillAvailable: true })
	const without = workflowToolDescription({ skillAvailable: false })

	it('points at the skill when the model can load it, and does not inline the reference', () => {
		expect(withSkill).toContain(WORKFLOW_GUIDANCE_POINTER)
		expect(withSkill).toContain('Before writing a script, load the `workflow-authoring` skill')
		expect(withSkill).not.toContain(WORKFLOW_AUTHORING_GUIDANCE)
		expect(withSkill).not.toContain('Adversarial verify')
		expect(withSkill.length).toBeLessThan(without.length - 3_000)
	})

	it('inlines the whole reference, and no pointer, when there is no skill tool', () => {
		expect(without).toContain(WORKFLOW_AUTHORING_GUIDANCE)
		expect(without).not.toContain(WORKFLOW_GUIDANCE_POINTER)
		expect(WORKFLOW_TOOL_DESCRIPTION).toBe(without)
	})

	it('keeps what the description itself says either way', () => {
		for (const text of [withSkill, without]) {
			for (const needle of [
				'Return the full merged records',
				'stop_task',
				'label of the form kind:target',
				'do the work yourself',
				'fewer than two independent units',
			])
				expect(text).toContain(needle)
		}
	})

	it('has no refusal for a one-agent script', () => {
		expect(withSkill).not.toContain('is refused')
		expect(without).not.toContain('is refused')
	})

	it('is the same text as the built-in skill body', () => {
		const file = readFileSync(
			fileURLToPath(
				new URL(`../../../../skills/${WORKFLOW_AUTHORING_SKILL}/SKILL.md`, import.meta.url),
			),
			'utf8',
		)
		expect(file.endsWith(`${WORKFLOW_AUTHORING_GUIDANCE}\n`)).toBe(true)
	})

	it('covers every authoring point', () => {
		for (const needle of [
			'Hybrid: scout inline first',
			'Understand',
			'Migrate',
			'Several in sequence',
			'Pipeline by default',
			'Compare items to each other',
			'Smell test',
			'opts.schema',
			'dedupe, sort and',
			'Adversarial verify',
			'refuted',
			'majority decides',
			'Perspective-diverse verify',
			'Judge panel',
			'graft the best ideas',
			'Loop until dry',
			'K rounds in a row',
			'not only',
			'Multi-modal sweep',
			'Completeness critic',
			'next round of work',
			'No silent caps',
			'Model and effort per agent',
			'effort: "low"',
			'1000',
			'resumeFromRunId',
			'Plain JavaScript, not TypeScript',
			'Deterministic',
			'Scale to what was asked',
		])
			expect(WORKFLOW_AUTHORING_GUIDANCE.replace(/\n\s+/g, ' ')).toContain(
				needle.replace(/\n/g, ' '),
			)
	})
})
