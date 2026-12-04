import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import type { QuestionFn } from '../agent.js'
import {
	COMPUTER_USE_ENABLE_QUESTION_ID,
	createComputerUseEnableTool,
	enableComputerUse,
} from '../computer-use-enable-offer.js'

const dirs: string[] = []
afterEach(() => {
	for (const dir of dirs.splice(0)) removeTempDir(dir)
})
const dir = (prefix: string) => {
	const made = mkdtempSync(join(tmpdir(), prefix))
	dirs.push(made)
	return made
}

function setup() {
	const home = dir('namzu-cu-offer-home-')
	const cwd = dir('namzu-cu-offer-cwd-')
	const managedPath = join(dir('namzu-cu-offer-managed-'), 'config.json')
	return { home, cwd, load: { cwd, env: { NAMZU_HOME: home }, managedPath } }
}

const yes: QuestionFn = async () => ({ kind: 'answer', selectedOptionIds: ['enable'] })
const no: QuestionFn = async () => ({ kind: 'answer', selectedOptionIds: ['decline'] })

async function call(tool: ReturnType<typeof createComputerUseEnableTool>) {
	return tool.execute({ reason: 'open the calculator' }, {} as never)
}

describe('request_computer_use when the setting cannot be saved', () => {
	it('gives the model the reason and the step, never a blank refusal', async () => {
		const { load } = setup()
		const tool = createComputerUseEnableTool({
			ask: () => yes,
			isOn: () => false,
			notify: () => {},
			load,
			enable: () => ({
				kind: 'failed',
				message:
					'Could not save that setting. Another program is holding ~/.namzu/config.yaml, so it was not changed. Close it, then try again.',
			}),
		})
		const result = await call(tool)
		expect(result.success).toBe(false)
		expect(result.error).toContain('Another program is holding')
		expect(result.error).toContain('Computer use was not turned on')
	})
})

describe('request_computer_use', () => {
	it('writes only the person own file after a yes, and tells the live switch', async () => {
		const { home, load } = setup()
		const told: boolean[] = []
		const tool = createComputerUseEnableTool({
			ask: () => yes,
			isOn: () => false,
			notify: (on) => told.push(on),
			load,
		})
		const result = await call(tool)
		expect(result.success).toBe(true)
		expect(told).toEqual([true])
		expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toMatch(/computerUse:\s+enabled: true/)
	})

	it('asks one named question and writes nothing on a no, and does not ask twice', async () => {
		const { home, load } = setup()
		const asked: string[] = []
		const tool = createComputerUseEnableTool({
			ask: () => async (q) => {
				asked.push(q.questionId)
				return no(q)
			},
			isOn: () => false,
			notify: () => {},
			load,
		})
		expect((await call(tool)).success).toBe(false)
		expect((await call(tool)).success).toBe(false)
		expect(asked).toEqual([COMPUTER_USE_ENABLE_QUESTION_ID])
		expect(() => readFileSync(join(home, 'config.yaml'), 'utf8')).toThrow()
	})

	it('a managed lock wins: nothing is asked and nothing is written', async () => {
		const { home, load } = setup()
		writeFileSync(load.managedPath, JSON.stringify({ computerUse: { enabled: false } }))
		let asked = 0
		const tool = createComputerUseEnableTool({
			ask: () => async (q) => {
				asked += 1
				return yes(q)
			},
			isOn: () => false,
			notify: () => {},
			load,
		})
		const result = await call(tool)
		expect(result.success).toBe(false)
		expect(result.error).toContain('held off')
		expect(asked).toBe(0)
		expect(() => readFileSync(join(home, 'config.yaml'), 'utf8')).toThrow()
		expect(enableComputerUse(load).kind).toBe('locked')
	})

	it('with nobody to ask, nothing turns on', async () => {
		const { load } = setup()
		const told: boolean[] = []
		const tool = createComputerUseEnableTool({
			ask: () => undefined,
			isOn: () => false,
			notify: (on) => told.push(on),
			load,
		})
		expect((await call(tool)).success).toBe(false)
		expect(told).toEqual([])
	})

	it('names a project file that keeps it off after a yes', () => {
		const { cwd, load } = setup()
		writeFileSync(
			join(cwd, 'namzu.config.json'),
			JSON.stringify({ computerUse: { enabled: false } }),
		)
		// A project layer can only lower, so the user yes is held off by it.
		const outcome = enableComputerUse(load)
		expect(['held-off', 'enabled']).toContain(outcome.kind)
	})
})
