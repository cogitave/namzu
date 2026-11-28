import { describe, expect, it } from 'vitest'

import { WORKFLOW_TOOL_DESCRIPTION } from '../offering.js'
import {
	guidelineAgents,
	isLargeRun,
	isWorkflowSizeGuideline,
	largeRunNotice,
	largeRunReason,
	parseTokenTarget,
	sessionWorkflowSizeAdvice,
	sizeGuidelineLabel,
	workflowSizeAdvice,
	workflowTokenCeiling,
} from '../size.js'

describe('workflowSizeAdvice', () => {
	it('says nothing when unrestricted', () => {
		expect(workflowSizeAdvice('unrestricted', true)).toBe('')
		expect(workflowSizeAdvice('unrestricted', false)).toBe('')
	})
	it('names the default guideline and how to change it', () => {
		const text = workflowSizeAdvice('medium', false)
		expect(text).toContain(
			'default workflow size guideline: medium, so keep workflows under 10 agents',
		)
		expect(text).toContain('not a hard limit')
		expect(text).toContain('workflow.sizeGuideline')
	})
	it('names a configured guideline without the how-to', () => {
		const text = workflowSizeAdvice('small', true)
		expect(text).toContain(
			'is configured for this session: small, so keep workflows under 5 agents',
		)
		expect(text).not.toContain('raise or remove')
	})
	it('knows each guideline limit', () => {
		expect(
			['small', 'medium', 'large', 'unrestricted'].map((g) => guidelineAgents(g as never)),
		).toEqual([5, 10, 50, undefined])
		expect(isWorkflowSizeGuideline('large')).toBe(true)
		expect(isWorkflowSizeGuideline('huge')).toBe(false)
	})
	it('is the same for the default and for a configured guideline, per session', () => {
		expect(sessionWorkflowSizeAdvice(undefined)).toBe(workflowSizeAdvice('medium', false))
		expect(sessionWorkflowSizeAdvice({})).toBe(workflowSizeAdvice('medium', false))
		expect(sessionWorkflowSizeAdvice({ sizeGuideline: 'large' })).toBe(
			workflowSizeAdvice('large', true),
		)
		expect(sessionWorkflowSizeAdvice({ sizeGuideline: 'unrestricted' })).toBe('')
	})
	it('stays out of the tool description, so a setting never rewrites the tool definitions', () => {
		expect(WORKFLOW_TOOL_DESCRIPTION).not.toMatch(/size guideline/i)
	})
})

describe('parseTokenTarget', () => {
	it.each([
		['do it +500k please', 500_000],
		['+1.5m', 1_500_000],
		['go +2B', 2_000_000_000],
		['first +100k then +200k', 200_000],
		['end of sentence +50k.', 50_000],
	])('reads %s', (text, expected) => {
		expect(parseTokenTarget(text)).toBe(expected)
	})
	it.each([
		'a+500k',
		'c++',
		'+k',
		'no target',
		'1+2',
		'+0k',
		'x +500kb',
		'+5 k',
		'+5000',
		'spend +300000 tokens',
	])('ignores %s', (text) => {
		expect(parseTokenTarget(text)).toBeUndefined()
	})
})

describe('workflowTokenCeiling', () => {
	it.each([
		[undefined, undefined, undefined],
		[0, undefined, undefined],
		[1_000_000, undefined, 1_000_000],
		[undefined, 500_000, 500_000],
		[1_000_000, 500_000, 500_000],
		[300_000, 500_000, 300_000],
		[0, 500_000, 500_000],
	])('turn budget %s with typed target %s gives %s', (budget, target, expected) => {
		expect(workflowTokenCeiling(budget, target)).toBe(expected)
	})
	it('carries a typed message through to the ceiling', () => {
		expect(workflowTokenCeiling(undefined, parseTokenTarget('audit it +250k'))).toBe(250_000)
		expect(workflowTokenCeiling(undefined, parseTokenTarget('line 5000 changed'))).toBeUndefined()
	})
})

describe('isLargeRun', () => {
	const base = {
		scheduledAgents: 5,
		startedAgents: 5,
		totalTokens: 10_000,
		hypermode: false,
	}
	it('stays quiet for a small run', () => {
		expect(isLargeRun(base)).toBe(false)
	})
	it('warns above 25 agents', () => {
		expect(isLargeRun({ ...base, scheduledAgents: 26, startedAgents: 26 })).toBe(true)
		expect(
			isLargeRun({
				...base,
				scheduledAgents: 25,
				startedAgents: 25,
				totalTokens: 100_000,
			}),
		).toBe(false)
	})
	it('warns above 1.5M tokens spent', () => {
		expect(isLargeRun({ ...base, totalTokens: 1_500_001 })).toBe(true)
	})
	it('projects tokens from the average of the agents that started', () => {
		expect(
			isLargeRun({
				scheduledAgents: 20,
				startedAgents: 2,
				totalTokens: 200_000,
				hypermode: false,
			}),
		).toBe(true)
		expect(
			isLargeRun({
				scheduledAgents: 20,
				startedAgents: 0,
				totalTokens: 0,
				hypermode: false,
			}),
		).toBe(false)
		expect(
			isLargeRun({
				scheduledAgents: 22,
				startedAgents: 0,
				totalTokens: 0,
				hypermode: false,
			}),
		).toBe(true)
	})
	it('is suppressed by hypermode', () => {
		expect(isLargeRun({ ...base, scheduledAgents: 99, hypermode: true })).toBe(false)
	})
	it('keeps the default cap at 25 when no guideline was configured, and moves it for an explicit medium', () => {
		const eleven = { ...base, scheduledAgents: 11, startedAgents: 11 }
		expect(isLargeRun(eleven)).toBe(false)
		expect(isLargeRun({ ...eleven, guideline: 'medium' })).toBe(true)
	})
	it('uses a configured guideline as the agent cap', () => {
		expect(
			isLargeRun({
				...base,
				scheduledAgents: 6,
				startedAgents: 6,
				guideline: 'small',
			}),
		).toBe(true)
		expect(
			isLargeRun({
				...base,
				scheduledAgents: 6,
				startedAgents: 6,
				guideline: 'large',
			}),
		).toBe(false)
		expect(
			isLargeRun({
				...base,
				scheduledAgents: 30,
				startedAgents: 30,
				guideline: 'unrestricted',
			}),
		).toBe(true)
	})
	it('reads the token threshold from the configuration, the environment winning', () => {
		const run = { scheduledAgents: 1, startedAgents: 1, totalTokens: 6000, hypermode: false }
		expect(isLargeRun({ ...run, sizeWarningTokens: 5000 })).toBe(true)
		expect(isLargeRun({ ...run, sizeWarningTokens: 7000 })).toBe(false)
		expect(
			isLargeRun({
				...run,
				sizeWarningTokens: 5000,
				env: { NAMZU_WORKFLOW_SIZE_WARNING_TOKENS: '9000' },
			}),
		).toBe(false)
	})
	it('warns at 1.5M total, 1.5M projected, 70k per agent before any starts, and 25 agents', () => {
		const b = { hypermode: false, guideline: 'unrestricted' as const }
		expect(isLargeRun({ ...b, scheduledAgents: 25, startedAgents: 25, totalTokens: 25 })).toBe(
			false,
		)
		expect(isLargeRun({ ...b, scheduledAgents: 26, startedAgents: 26, totalTokens: 26 })).toBe(true)
		expect(isLargeRun({ ...b, scheduledAgents: 2, startedAgents: 2, totalTokens: 1_500_001 })).toBe(
			true,
		)
		expect(isLargeRun({ ...b, scheduledAgents: 2, startedAgents: 2, totalTokens: 1_500_000 })).toBe(
			false,
		)
		// projected: 400k average x 4 scheduled
		expect(isLargeRun({ ...b, scheduledAgents: 4, startedAgents: 2, totalTokens: 800_000 })).toBe(
			true,
		)
		// nothing started: 70k assumed per agent, 22 agents is 1.54M
		expect(isLargeRun({ ...b, scheduledAgents: 22, startedAgents: 0, totalTokens: 0 })).toBe(true)
		expect(isLargeRun({ ...b, scheduledAgents: 21, startedAgents: 0, totalTokens: 0 })).toBe(false)
		expect(
			isLargeRun({
				...b,
				hypermode: true,
				scheduledAgents: 99,
				startedAgents: 0,
				totalTokens: 9e6,
			}),
		).toBe(false)
	})
	it('lets the environment override both caps', () => {
		const env = {
			NAMZU_WORKFLOW_SIZE_WARNING_AGENTS: '3',
			NAMZU_WORKFLOW_SIZE_WARNING_TOKENS: '5000',
		}
		expect(
			isLargeRun({
				...base,
				scheduledAgents: 4,
				startedAgents: 4,
				totalTokens: 1,
				env,
			}),
		).toBe(true)
		expect(
			isLargeRun({
				...base,
				scheduledAgents: 1,
				startedAgents: 1,
				totalTokens: 6000,
				env,
			}),
		).toBe(true)
		expect(
			isLargeRun({
				...base,
				scheduledAgents: 1,
				startedAgents: 1,
				totalTokens: 1000,
				env,
			}),
		).toBe(false)
	})
})

describe('largeRunReason', () => {
	const base = {
		scheduledAgents: 11,
		startedAgents: 11,
		totalTokens: 10_000,
		hypermode: false,
	}
	it('says an agent count over the session guideline is why, with both numbers', () => {
		expect(largeRunReason({ ...base, guideline: 'medium' })).toEqual({
			by: 'agents',
			asked: 11,
			limit: 10,
		})
		expect(largeRunReason({ ...base, scheduledAgents: 10, guideline: 'medium' })).toBeUndefined()
	})
	it('says tokens when the count is within the guideline', () => {
		expect(
			largeRunReason({
				...base,
				scheduledAgents: 3,
				startedAgents: 3,
				totalTokens: 2_000_000,
				guideline: 'medium',
			}),
		).toEqual({ by: 'tokens' })
	})
	it('is quiet in hypermode', () => {
		expect(largeRunReason({ ...base, guideline: 'small', hypermode: true })).toBeUndefined()
	})
})

describe('largeRunNotice', () => {
	it('names the run, the numbers, that nothing stops, and how to stop it', () => {
		const text = largeRunNotice('big-sweep', {
			by: 'agents',
			asked: 14,
			limit: 10,
		})
		expect(text).toBe(
			'Workflow big-sweep has asked for 14 agents, more than the 10 this session advises. It keeps running; press ↓ then x on its row, or open /workflows, to stop it. The model may also stop it with stop_task when it no longer serves the task.',
		)
	})
	it('has its own words for a token cause', () => {
		expect(largeRunNotice('big-sweep', { by: 'tokens' })).toContain('a lot of tokens')
	})
})

describe('sizeGuidelineLabel', () => {
	it('names a configured guideline, and nothing for none or unrestricted', () => {
		expect(sizeGuidelineLabel('medium')).toBe('medium size')
		expect(sizeGuidelineLabel('large')).toBe('large size')
		expect(sizeGuidelineLabel('unrestricted')).toBeUndefined()
		expect(sizeGuidelineLabel(undefined)).toBeUndefined()
	})
})
