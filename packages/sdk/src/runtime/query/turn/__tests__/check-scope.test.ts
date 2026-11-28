import { describe, expect, it } from 'vitest'

import type { ToolFacts } from '../../../../types/tool/index.js'
import { laterRunCovers } from '../check-scope.js'
import { type OutcomeCall, OutcomeLedger } from '../outcome-ledger.js'

function bash(command: string, facts: Partial<Extract<ToolFacts, { kind: 'command' }>> = {}) {
	return {
		toolName: 'bash',
		input: { command },
		facts: { kind: 'command', command, exitCode: 0, ...facts },
	} satisfies OutcomeCall
}

const failed = (command: string): OutcomeCall => ({
	...bash(command, { exitCode: 1 }),
	isError: true,
})

async function turn(steps: readonly (readonly OutcomeCall[])[]) {
	const ledger = new OutcomeLedger()
	let step = 0
	for (const calls of steps) {
		step += 1
		await ledger.before(calls)
		await ledger.observe(step, calls)
	}
	return ledger.finish()
}

const edit: OutcomeCall = {
	toolName: 'edit',
	input: { path: 'a.ts' },
	facts: { kind: 'edit', path: 'a.ts', replacements: 1 },
}

const T = 'pnpm --filter @namzu/cli test'

describe('a later pass that includes what a failed run ran', () => {
	it('covers a file under the folder, a narrower filter, an env prefix and a reporter flag', () => {
		expect(
			laterRunCovers(
				`NO_COLOR=1 ${T} src/permissions/__tests__ src/a.test.ts`,
				`${T} -- src/permissions/__tests__/rules.test.ts -t 'rather than its regex'`,
			),
		).toBe(true)
		expect(
			laterRunCovers(`${T} src/a.test.ts src/b.test.ts`, `${T} src/b.test.ts --reporter=dot`),
		).toBe(true)
	})

	it('does not cover another program, a path it does not hold, or a run it narrows', () => {
		expect(laterRunCovers(`${T} src/a.test.ts`, `${T} src/b.test.ts`)).toBe(false)
		expect(
			laterRunCovers('pnpm --filter @namzu/sdk test src/a.test.ts', `${T} src/a.test.ts`),
		).toBe(false)
		expect(laterRunCovers(`${T} src/a.test.ts -t 'one case'`, `${T} src/a.test.ts`)).toBe(false)
		expect(laterRunCovers('pnpm typecheck', 'pnpm typecheck')).toBe(true)
		expect(laterRunCovers('pnpm typecheck', 'pnpm test src/a.test.ts')).toBe(false)
		expect(laterRunCovers('pnpm test src/a.test.ts', 'pnpm test')).toBe(false)
		expect(laterRunCovers('pnpm test', 'pnpm test src/a.test.ts')).toBe(true)
	})

	it('settles the failure in the turn record', async () => {
		const outcome = await turn([
			[edit],
			[failed(`${T} src/p/rules.test.ts -t 'x'`)],
			[failed(`${T} src/p/rules.test.ts src/c/lists.test.ts --reporter=dot`)],
			[bash(`NO_COLOR=1 ${T} src/p src/c/lists.test.ts`)],
		])
		expect(outcome?.verdict).toBe('checked')
		expect(outcome?.checks.map((c) => c.result)).toEqual(['passed'])
	})

	it('settles a failed path-less check by a later passing run of it', async () => {
		const outcome = await turn([[edit], [failed('pnpm typecheck')], [bash('pnpm typecheck')]])
		expect(outcome?.verdict).toBe('checked')
		expect(outcome?.checks.map((c) => c.result)).toEqual(['passed'])
	})

	it('leaves a failure of something the later pass did not run', async () => {
		const outcome = await turn([[edit], [failed(`${T} src/q/other.test.ts`)], [bash(`${T} src/p`)]])
		expect(outcome?.verdict).toBe('failing')
	})
})

describe('a check that was killed', () => {
	it('is unsettled, not failed, even when it was marked an error', async () => {
		const outcome = await turn([
			[edit],
			[{ ...bash(T, { exitCode: undefined, signal: 'SIGTERM' }), isError: true }],
		])
		expect(outcome?.checks.map((c) => c.result)).toEqual(['unsettled'])
		expect(outcome?.verdict).not.toBe('failing')
	})
})
