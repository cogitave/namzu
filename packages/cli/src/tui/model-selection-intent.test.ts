import { describe, expect, it } from 'vitest'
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

it('resolves only authenticated exact IDs, family aliases or unique complete version suffixes', async () => {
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
	// A family alias is the newest model of the family; a family the provider does not list is not guessed.
	expect(await resolveModelSelectionIntent('opus', options)).toMatchObject({
		kind: 'resolved',
		selection: { id: 'anthropic', model: 'claude-opus-5' },
	})
	expect(await resolveModelSelectionIntent('sonnet', options)).toMatchObject({ kind: 'rejected' })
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

const codexEntry = {
	entry: PROVIDER_REGISTRY.codex,
	apiKey: 'fixture',
	source: { kind: 'codex-file' as const, path: '/fixture/auth.json' },
	codex: { accountId: 'fixture', origin: 'codex-file' as const },
	alternatives: [],
}
const anthropicEntry = {
	entry: PROVIDER_REGISTRY.anthropic,
	apiKey: 'fixture',
	source: { kind: 'env' as const, envName: 'KEY' },
	alternatives: [],
}

it('refuses a name when the live list cannot be read, even one the built-in catalogue knows', async () => {
	const options = {
		currentProvider: 'codex' as const,
		detected: [codexEntry],
		describeModels: async () => ({ kind: 'timeout' as const }),
	}
	for (const query of ['gpt-5.6-sol', 'gpt-9.9']) {
		const result = await resolveModelSelectionIntent(query, options)
		expect(result).toMatchObject({
			kind: 'rejected',
			reason: expect.stringContaining('Couldn’t check'),
		})
	}
})

describe('a model list that cannot be read for an unrelated provider', () => {
	const options = {
		currentProvider: 'codex' as const,
		detected: [anthropicEntry, codexEntry],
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

	it('does not turn a miss on the current provider into "couldn’t check", and names what it could not read', async () => {
		expect(await resolveModelSelectionIntent('gpt-9.9', options)).toMatchObject({
			kind: 'rejected',
			reason: expect.stringContaining('could not read: anthropic'),
		})
	})

	it('still takes an exact name from the provider in use', async () => {
		expect(await resolveModelSelectionIntent('gpt-6.2-sol', options)).toMatchObject({
			kind: 'resolved',
			selection: { id: 'codex', model: 'gpt-6.2-sol' },
		})
	})
})

describe('a name that is only the start of a model', () => {
	const options = {
		currentProvider: 'codex' as const,
		detected: [codexEntry],
		describeModels: async () => ({
			kind: 'ok' as const,
			models: [
				{ id: 'gpt-6.2-sol', name: 'Sol' },
				{ id: 'gpt-6.1-sol', name: 'Old' },
			],
		}),
	}

	it('is not taken: the model is left as it was and the one close model is suggested', async () => {
		const result = await resolveModelSelectionIntent('gpt-6.2', options)
		expect(result).toMatchObject({
			kind: 'rejected',
			reason: expect.stringContaining('Did you mean gpt-6.2-sol?'),
		})
		expect(result).not.toHaveProperty('selection')
	})

	it('suggests a name one edit away, and says so only once', async () => {
		const result = await resolveModelSelectionIntent('gpt-6.2-sool', options)
		expect(result).toMatchObject({ reason: expect.stringContaining('Did you mean gpt-6.2-sol?') })
		expect((result as { reason: string }).reason.match(/Did you mean/g)).toHaveLength(1)
	})

	it('says nothing of a model when nothing is close', async () => {
		const result = await resolveModelSelectionIntent('llama-9', options)
		expect((result as { reason: string }).reason).not.toContain('Did you mean')
		expect((result as { reason: string }).reason).toContain('Use /model')
	})

	it('suggests nothing when two models start with the name', async () => {
		const result = await resolveModelSelectionIntent('gpt-6', options)
		expect((result as { reason: string }).reason).not.toContain('Did you mean')
	})
})

describe('model aliases', () => {
	const listing = (ids: string[]) => ({
		currentProvider: 'anthropic' as const,
		detected: [anthropicEntry],
		describeModels: async () => ({
			kind: 'ok' as const,
			models: ids.map((id) => ({ id, name: id })),
		}),
	})
	const ids = [
		'claude-opus-4-1-20250805',
		'claude-opus-5',
		'claude-sonnet-4-5-20250929',
		'claude-sonnet-4-5',
		'claude-sonnet-4-20250514',
		'claude-3-5-haiku-20241022',
		'claude-haiku-4-5',
	]

	it('sonnet, opus and haiku resolve to the newest model of the family on the provider in use', async () => {
		for (const [alias, model] of [
			['sonnet', 'claude-sonnet-4-5'],
			['opus', 'claude-opus-5'],
			['Haiku', 'claude-haiku-4-5'],
		] as const) {
			expect(await resolveModelSelectionIntent(alias, listing(ids))).toMatchObject({
				kind: 'resolved',
				selection: { id: 'anthropic', model },
			})
		}
	})

	it('does not resolve a family the provider does not list', async () => {
		expect(await resolveModelSelectionIntent('sonnet', listing(['claude-opus-5']))).toMatchObject({
			kind: 'rejected',
		})
	})

	it('takes a family only from the provider in use', async () => {
		const options = {
			currentProvider: 'codex' as const,
			detected: [anthropicEntry, codexEntry],
			describeModels: async (id: string) =>
				id === 'anthropic'
					? { kind: 'ok' as const, models: [{ id: 'claude-opus-5', name: 'Opus' }] }
					: { kind: 'ok' as const, models: [{ id: 'gpt-6.2-sol', name: 'Sol' }] },
		}
		expect(await resolveModelSelectionIntent('opus', options)).toMatchObject({ kind: 'rejected' })
		expect(await resolveModelSelectionIntent('anthropic/opus', options)).toMatchObject({
			kind: 'resolved',
			selection: { id: 'anthropic', model: 'claude-opus-5' },
		})
	})

	it('default is the provider’s own default model, when it is listed', async () => {
		const fallback = PROVIDER_REGISTRY.anthropic.defaultModel
		expect(
			await resolveModelSelectionIntent('default', listing([fallback, 'claude-sonnet-4-5'])),
		).toMatchObject({ kind: 'resolved', selection: { id: 'anthropic', model: fallback } })
		expect(
			await resolveModelSelectionIntent('default', listing(['claude-sonnet-4-5'])),
		).toMatchObject({ kind: 'rejected' })
	})

	it('a family alias is refused when the list cannot be read', async () => {
		const options = {
			currentProvider: 'anthropic' as const,
			detected: [anthropicEntry],
			describeModels: async () => ({ kind: 'timeout' as const }),
		}
		expect(await resolveModelSelectionIntent('opus', options)).toMatchObject({
			kind: 'rejected',
			reason: expect.stringContaining('Couldn’t check'),
		})
	})
})
