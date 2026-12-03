import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import {
	ExpectedHostAnswer,
	answerExpected,
	fromExpectedEnvelope,
	isExpectedEnvelope,
	toExpectedEnvelope,
} from './expected-host-answer.js'

describe('an expected host answer', () => {
	it('crosses as a value with the same words', async () => {
		const answer = await answerExpected(
			Promise.reject(new ExpectedHostAnswer('Open this conversation first.')),
		)
		expect(isExpectedEnvelope(answer)).toBe(true)
		expect(fromExpectedEnvelope(answer as never).message).toBe('Open this conversation first.')
		expect(fromExpectedEnvelope(answer as never)).not.toBeInstanceOf(ExpectedHostAnswer)
	})
	it('lets a value through and still rejects a real fault', async () => {
		await expect(answerExpected(Promise.resolve({ ok: 1 }))).resolves.toEqual({ ok: 1 })
		const fault = new Error('disk is on fire')
		await expect(answerExpected(Promise.reject(fault))).rejects.toBe(fault)
		// Naming the class is not enough: only the class itself is an expected answer.
		const lookalike = Object.assign(new Error('x'), { name: 'ExpectedHostAnswer' })
		await expect(answerExpected(Promise.reject(lookalike))).rejects.toBe(lookalike)
	})
	it('does not take an ordinary reply for an envelope', () => {
		for (const value of [
			undefined,
			null,
			'x',
			{ message: 'x' },
			{ __namzuExpectedHostAnswer: false, message: 'x' },
		])
			expect(isExpectedEnvelope(value)).toBe(false)
	})
})

describe('the preload turns the envelope back into an Error', () => {
	const source = readFileSync(new URL('../preload.cts', import.meta.url), 'utf8')
	const load = (outcome: () => Promise<unknown>) => {
		const js = ts.transpileModule(source, {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
		}).outputText
		let api: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
		const electron = {
			contextBridge: {
				exposeInMainWorld: (_name: string, value: typeof api) => {
					api = value
				},
			},
			ipcRenderer: {
				invoke: () => outcome(),
				sendSync: () => null,
				send: () => undefined,
				on: () => undefined,
				removeListener: () => undefined,
			},
			webUtils: {},
		}
		runInNewContext(js, {
			require: () => electron,
			exports: {},
			location: { protocol: 'file:' },
			window: { addEventListener: () => undefined },
			Error,
			Array,
			Object,
			JSON,
			Promise,
			String,
		})
		return api
	}
	it('answers the renderer with the same message as a rejection would', async () => {
		const envelope = toExpectedEnvelope(new ExpectedHostAnswer('This Pal conversation changed.'))
		const viaEnvelope = await load(async () => envelope)
			.workspace()
			.catch((error: unknown) => error)
		const viaRejection = await load(async () => {
			throw new Error(
				"Error invoking remote method 'namzu:workspace': Error: This Pal conversation changed.",
			)
		})
			.workspace()
			.catch((error: unknown) => error)
		expect(viaEnvelope).toBeInstanceOf(Error)
		expect((viaEnvelope as Error).message).toBe('This Pal conversation changed.')
		expect((viaEnvelope as Error).message).toBe((viaRejection as Error).message)
	})
	it('passes an ordinary value through', async () => {
		await expect(load(async () => ({ windows: [] })).workspace()).resolves.toEqual({ windows: [] })
	})
	it('reads the same marker the main process writes', () => {
		const marker = Object.keys(toExpectedEnvelope(new ExpectedHostAnswer('x')))[0]
		expect(source).toContain(`record.${marker} === true`)
	})
})
