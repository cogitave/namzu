import { expect, it } from 'vitest'
import { PROVIDER_REGISTRY } from '../integrations/providers/index.js'
import {
	autoModelLabel,
	autoRefusal,
	isAutoQuery,
	parseModelSelectionIntent,
	resolveModelSelectionIntent,
} from './model-selection-intent.js'

it('recognizes only standalone selection commands and requests', () => {
	for (const text of [
		'modeli opus-5 yapar mısın',
		'/model opus-5',
		'change model to opus-5',
		'Could you switch the model to opus-5?',
	]) {
		expect(parseModelSelectionIntent(text)).toEqual({ query: 'opus-5' })
	}
	for (const text of [
		'/model',
		'modeli opus-5 yapar mısın ve testleri çalıştır',
		'switch model to opus-5 and fix the bug',
		'Explain how to change model to opus-5',
		'modeli opus-5 yapar mısın\nthen fix it',
	]) {
		expect(parseModelSelectionIntent(text)).toBeUndefined()
	}
})

it('resolves only authenticated exact IDs or unique complete version suffixes', async () => {
	const options = {
		currentProvider: 'anthropic' as const,
		detected: [
			{
				entry: PROVIDER_REGISTRY.anthropic,
				apiKey: 'fixture',
				source: { kind: 'env' as const, envName: 'KEY' },
				alternatives: [],
			},
		],
		describeModels: async () => ({
			kind: 'ok' as const,
			models: [{ id: 'claude-opus-5', name: 'Opus' }],
		}),
	}
	expect(await resolveModelSelectionIntent('opus-5', options)).toMatchObject({
		kind: 'resolved',
		selection: { id: 'anthropic', model: 'claude-opus-5' },
	})
	expect(await resolveModelSelectionIntent('CLAUDE-OPUS-5', options)).toMatchObject({
		kind: 'resolved',
	})
	expect(await resolveModelSelectionIntent('opus', options)).toMatchObject({ kind: 'rejected' })
	expect(
		await resolveModelSelectionIntent('opus-5', {
			...options,
			detected: options.detected.map((provider) => ({ ...provider, apiKey: undefined })),
		}),
	).toMatchObject({ kind: 'rejected' })
	expect(
		await resolveModelSelectionIntent('opus-5', {
			...options,
			describeModels: async () => ({
				kind: 'ok',
				models: [
					{ id: 'claude-opus-5', name: 'One' },
					{ id: 'other-opus-5', name: 'Two' },
				],
			}),
		}),
	).toMatchObject({
		kind: 'rejected',
		reason: expect.stringContaining('matches more than one model'),
	})
})

it('recognizes Turkish dative requests and resolves catalogue IDs before suffix removal', async () => {
	for (const text of [
		'gpt-5.6 lunaya geçer misin',
		'gpt-5.6-luna’ya geç',
		'gpt-5.6-luna’ya geçer misin',
	])
		expect(parseModelSelectionIntent(text)).toBeDefined()
	expect(parseModelSelectionIntent('gpt-5.6 lunaya geçer misin ve kodu düzelt')).toBeUndefined()
	const options = {
		currentProvider: 'codex' as const,
		detected: [
			{
				entry: PROVIDER_REGISTRY.codex,
				apiKey: 'fixture',
				source: { kind: 'env' as const, envName: 'KEY' },
				alternatives: [],
			},
		],
		describeModels: async () => ({
			kind: 'ok' as const,
			models: [{ id: 'gpt-5.6-luna', name: 'Luna' }],
		}),
	}
	for (const query of ['gpt-5.6 lunaya', 'gpt-5.6-luna’ya', 'codex/gpt-5.6-luna'])
		expect(await resolveModelSelectionIntent(query, options)).toMatchObject({
			kind: 'resolved',
			selection: { model: 'gpt-5.6-luna' },
		})
	expect(
		await resolveModelSelectionIntent('gpt-5.6-lunaya', {
			...options,
			describeModels: async () => ({
				kind: 'ok',
				models: [
					{ id: 'gpt-5.6-luna', name: 'A' },
					{ id: 'gpt-5.6-lunaya', name: 'B' },
				],
			}),
		}),
	).toMatchObject({ kind: 'resolved', selection: { model: 'gpt-5.6-lunaya' } })
})

it('prefers exact current-provider IDs and accepts explicit provider selection', async () => {
	const options = {
		currentProvider: 'anthropic' as const,
		detected: [PROVIDER_REGISTRY.anthropic, PROVIDER_REGISTRY.codex].map((entry) => ({
			entry,
			apiKey: 'fixture',
			source: { kind: 'env' as const, envName: 'KEY' },
			alternatives: [],
		})),
		describeModels: async () => ({
			kind: 'ok' as const,
			models: [{ id: 'claude-opus-5', name: 'Opus' }],
		}),
	}
	expect(await resolveModelSelectionIntent('claude-opus-5', options)).toMatchObject({
		kind: 'resolved',
		selection: { id: 'anthropic' },
	})
	expect(await resolveModelSelectionIntent('codex/opus-5', options)).toMatchObject({
		kind: 'resolved',
		selection: { id: 'codex' },
	})
	expect(await resolveModelSelectionIntent('opus-5', options)).toMatchObject({ kind: 'rejected' })
})

it('captures Auto from the same phrasings and reads it as the reserved choice', () => {
	for (const text of [
		'/model auto',
		'/model AUTO',
		"auto'ya geç",
		'modeli auto yap',
		'switch model to auto',
		'/model otomatik',
	]) {
		const intent = parseModelSelectionIntent(text)
		expect(intent, text).toBeDefined()
		expect(isAutoQuery(intent?.query ?? ''), text).toBe(true)
	}
	expect(isAutoQuery('opus-5')).toBe(false)
	expect(isAutoQuery('auto-pilot-1')).toBe(false)
})

it('refuses Auto in plain words when it is not set up or in a Pal', () => {
	expect(autoRefusal(true, false)).toBeUndefined()
	const missing = autoRefusal(false, false) ?? ''
	expect(missing).toContain('routing block')
	expect(missing).toContain('docs/cli/auto-model-routing.md')
	expect(autoRefusal(true, true)).toContain('Pal')
})

it('labels the status line Auto, then the tier and model the last turn went to', () => {
	expect(autoModelLabel(undefined)).toBe('Auto')
	expect(autoModelLabel({ tier: 'fast', model: 'nemotron-3.5-lightning-free' })).toBe(
		'Auto · fast · nemotron-3.5-lightning-free',
	)
})

it('takes a catalogue name when the live list cannot be read, and refuses an unknown one', async () => {
	const options = {
		currentProvider: 'codex' as const,
		detected: [
			{
				entry: PROVIDER_REGISTRY.codex,
				apiKey: 'fixture',
				source: { kind: 'codex-file' as const, path: '/fixture/auth.json' },
				codex: { accountId: 'fixture', origin: 'codex-file' as const },
				alternatives: [],
			},
		],
		describeModels: async () => ({ kind: 'timeout' as const }),
	}
	// A complete catalogue name, spelled loosely.
	for (const query of ['gpt-5.6-sol', 'GPT_5.6_sol']) {
		expect(await resolveModelSelectionIntent(query, options)).toMatchObject({
			kind: 'resolved',
			selection: { id: 'codex', model: 'gpt-5.6-sol' },
			note: expect.stringContaining('built-in model catalogue'),
		})
	}
	// `gpt-5.6` starts three catalogue names, so it is ambiguous and refused.
	expect(await resolveModelSelectionIntent('gpt-5.6', options)).toMatchObject({
		kind: 'rejected',
	})
	// A name nobody knows is refused, not guessed.
	expect(await resolveModelSelectionIntent('gpt-9.9', options)).toMatchObject({
		kind: 'rejected',
	})
})

it('takes a name that starts one live model at a dash, even when an unrelated provider cannot be listed', async () => {
	const codex = {
		entry: PROVIDER_REGISTRY.codex,
		apiKey: 'fixture',
		source: { kind: 'codex-file' as const, path: '/fixture/auth.json' },
		codex: { accountId: 'fixture', origin: 'codex-file' as const },
		alternatives: [],
	}
	const anthropic = {
		entry: PROVIDER_REGISTRY.anthropic,
		apiKey: 'fixture',
		source: { kind: 'env' as const, envName: 'KEY' },
		alternatives: [],
	}
	const options = {
		currentProvider: 'codex' as const,
		detected: [anthropic, codex],
		describeModels: async (id: string) =>
			id === 'codex'
				? {
						kind: 'ok' as const,
						models: [
							{ id: 'gpt-6.2-sol', name: 'Sol' },
							{ id: 'gpt-6.1-sol', name: 'Old' },
						],
					}
				: { kind: 'timeout' as const },
	}
	expect(await resolveModelSelectionIntent('gpt-6.2', options)).toMatchObject({
		kind: 'resolved',
		selection: { id: 'codex', model: 'gpt-6.2-sol' },
		note: expect.stringContaining('gpt-6.2-sol'),
	})
	// An unknown name names the provider that could not be read, not a blanket failure.
	expect(await resolveModelSelectionIntent('gpt-9.9', options)).toMatchObject({
		kind: 'rejected',
		reason: expect.stringContaining('could not read: anthropic'),
	})
	// Two models start with the name: refused.
	expect(
		await resolveModelSelectionIntent('gpt-6', {
			...options,
			describeModels: async () => ({
				kind: 'ok' as const,
				models: [
					{ id: 'gpt-6-a', name: 'A' },
					{ id: 'gpt-6-b', name: 'B' },
				],
			}),
		}),
	).toMatchObject({ kind: 'rejected' })
})
