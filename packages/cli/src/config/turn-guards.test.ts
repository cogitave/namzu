import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { removeTempDir } from '../__fixtures__/temp-dir.js'
import { loadConfig, takeConfigWarnings } from './load.js'
import { DEFAULT_MAX_HOOK_REFUSALS, resolveTurnGuards, turnConfigFields } from './turn-guards.js'

const roots: string[] = []

it('overlays the output and compact-window exports without erasing sibling file settings', () => {
	const options = fixture({ tokenBudget: 12000, maxIterations: 7, maxResponseTokens: 8192 })
	writeFileSync(
		join(options.cwd, 'namzu.config.json'),
		JSON.stringify({
			limits: { tokenBudget: 12000, maxIterations: 7, maxResponseTokens: 8192 },
			compaction: { strategy: 'structured', contextWindowTokens: 1_048_576 },
		}),
	)
	const config = loadConfig({
		...options,
		env: { NAMZU_MAX_OUTPUT_TOKENS: '32768', NAMZU_AUTO_COMPACT_WINDOW: '786432' },
	})
	expect(config.limits).toMatchObject({
		tokenBudget: 12000,
		maxIterations: 7,
		maxResponseTokens: 32768,
	})
	expect(config.compaction).toEqual({
		strategy: 'structured',
		contextWindowTokens: 1_048_576,
		autoCompactWindowTokens: 786432,
	})
})

it.each(['0', '-1', '1.5', 'no', '9007199254740992'])(
	'refuses an invalid exported output size: %j',
	(value) => {
		expect(() => loadConfig({ ...fixture({}), env: { NAMZU_MAX_OUTPUT_TOKENS: value } })).toThrow(
			'NAMZU_MAX_OUTPUT_TOKENS',
		)
	},
)

it.each([
	['786k', 786_000],
	['200000', 200_000],
	['1m', 1_000_000],
	['300K', 300_000],
])('reads the exported compact window %j as %i', (value, tokens) => {
	takeConfigWarnings()
	const config = loadConfig({ ...fixture({}), env: { NAMZU_AUTO_COMPACT_WINDOW: value } })
	expect(config.compaction?.autoCompactWindowTokens).toBe(tokens)
	expect(takeConfigWarnings()).toEqual([])
})

it.each([
	['50000', 100_000, '100k minimum'],
	['5m', 1_000_000, '1M maximum'],
	['9007199254740992', 1_000_000, '1M maximum'],
])('clamps the exported compact window %j to %i with one warning', (value, tokens, wording) => {
	takeConfigWarnings()
	const config = loadConfig({ ...fixture({}), env: { NAMZU_AUTO_COMPACT_WINDOW: value } })
	expect(config.compaction?.autoCompactWindowTokens).toBe(tokens)
	const warnings = takeConfigWarnings()
	expect(warnings).toHaveLength(1)
	expect(warnings[0]).toContain('NAMZU_AUTO_COMPACT_WINDOW')
	expect(warnings[0]).toContain(wording)
})

it.each(['no', '0', '-1', ''])(
	'ignores an exported compact window that is no size: %j',
	(value) => {
		takeConfigWarnings()
		const config = loadConfig({ ...fixture({}), env: { NAMZU_AUTO_COMPACT_WINDOW: value } })
		expect(config.compaction?.autoCompactWindowTokens).toBeUndefined()
		expect(takeConfigWarnings().join('\n')).toContain('ignores it')
	},
)

it('reads and clamps the configured compact window the same way', () => {
	takeConfigWarnings()
	const options = fixture({})
	writeFileSync(
		join(options.cwd, 'namzu.config.json'),
		JSON.stringify({ compaction: { autoCompactWindowTokens: '786k' } }),
	)
	expect(loadConfig(options).compaction?.autoCompactWindowTokens).toBe(786_000)
	writeFileSync(
		join(options.cwd, 'namzu.config.json'),
		JSON.stringify({ compaction: { autoCompactWindowTokens: 2_000_000 } }),
	)
	expect(loadConfig(options).compaction?.autoCompactWindowTokens).toBe(1_000_000)
	expect(takeConfigWarnings().join('\n')).toContain('compaction.autoCompactWindowTokens')
})

afterEach(() => {
	for (const root of roots.splice(0)) removeTempDir(root)
})

function fixture(limits: Record<string, unknown>) {
	const root = mkdtempSync(join(tmpdir(), 'namzu-config-limits-'))
	roots.push(root)
	const home = join(root, 'home')
	const cwd = join(root, 'workspace')
	mkdirSync(join(home, '.namzu'), { recursive: true })
	mkdirSync(cwd)
	writeFileSync(
		join(home, '.namzu/config.yaml'),
		'limits:\n  tokenBudget: 1000\n  maxIterations: 5\n  timeoutMs: 5000\n',
	)
	writeFileSync(join(cwd, 'namzu.config.json'), JSON.stringify({ limits }))
	return { home, cwd, env: {} }
}

it('zero removes inherited run caps without disabling accounting', () => {
	expect(loadConfig(fixture({ tokenBudget: 0, maxIterations: 0, timeoutMs: 0 })).limits).toEqual({
		tokenBudget: 0,
		maxIterations: 0,
		timeoutMs: 0,
	})
})

it('loads a per-call output allowance without changing aggregate turn budgets', () => {
	const limits = loadConfig(fixture({ maxResponseTokens: 32_768 })).limits
	expect(limits?.maxResponseTokens).toBe(32_768)
	expect(resolveTurnGuards({ tokenBudget: 1000, maxIterations: 5 }, limits)).toMatchObject({
		maxResponseTokens: 32_768,
		tokenBudget: 1000,
		maxIterations: 5,
	})
	expect(
		resolveTurnGuards({ maxResponseTokens: 32_768 }, { maxResponseTokens: 65_536 }),
	).toHaveProperty('maxResponseTokens', 65_536)
	expect(resolveTurnGuards()).not.toHaveProperty('maxResponseTokens')
})

it.each([0, -1, 1.5, null, '32768', Number.MAX_SAFE_INTEGER + 1])(
	'refuses an invalid per-call output allowance: %j',
	(value) => {
		expect(() => loadConfig(fixture({ maxResponseTokens: value }))).toThrow(
			'limits.maxResponseTokens',
		)
		expect(() => resolveTurnGuards({ maxResponseTokens: value as number })).toThrow(
			'maxResponseTokens',
		)
	},
)

it.each([-1, 1.5, null, 'unlimited', Number.MAX_SAFE_INTEGER + 1])(
	'rejects invalid configured run limits: %j',
	(value) => {
		for (const key of ['tokenBudget', 'maxIterations', 'timeoutMs']) {
			expect(() => loadConfig(fixture({ [key]: value }))).toThrow(`limits.${key}`)
		}
	},
)

it('rejects turn deadlines that overflow platform timers instead of timing out immediately', () => {
	expect(() => loadConfig(fixture({ timeoutMs: 2_147_483_648 }))).toThrow('limits.timeoutMs')
})

it('accepts a spend limit in dollars, and zero removes an inherited one', () => {
	expect(loadConfig(fixture({ costLimitUsd: 2.5 })).limits).toMatchObject({ costLimitUsd: 2.5 })
	expect(loadConfig(fixture({ costLimitUsd: 0 })).limits).toMatchObject({ costLimitUsd: 0 })
})

it.each([-1, null, 'cheap', Number.POSITIVE_INFINITY])(
	'rejects an invalid spend limit: %j',
	(value) => {
		expect(() => loadConfig(fixture({ costLimitUsd: value }))).toThrow('limits.costLimitUsd')
	},
)

it('lets a later layer set, change or lift the spend limit a turn runs under', () => {
	expect(resolveTurnGuards({ costLimitUsd: 2 }).costLimitUsd).toBe(2)
	expect(resolveTurnGuards({ costLimitUsd: 2 }, { costLimitUsd: 0.5 }).costLimitUsd).toBe(0.5)
	expect(resolveTurnGuards({ costLimitUsd: 2 }, { costLimitUsd: 0 })).not.toHaveProperty(
		'costLimitUsd',
	)
	expect(resolveTurnGuards({ tokenBudget: 10 })).not.toHaveProperty('costLimitUsd')
	expect(() => resolveTurnGuards({ costLimitUsd: -1 })).toThrow('costLimitUsd')
})

it('carries the reasoning cap and the done-gate from the resolved limits into the turn', () => {
	const guards = resolveTurnGuards({ maxReasoningTokens: 9000 }, { doneGate: true })
	expect(turnConfigFields(guards, { completionAudit: true })).toMatchObject({
		reasoning: { maxTokens: 9000 },
		completionAudit: true,
	})
	// Delegated children are not audited, but they keep the cap.
	expect(turnConfigFields(guards)).toEqual(
		expect.not.objectContaining({ completionAudit: expect.anything() }),
	)
	expect(turnConfigFields(guards).reasoning).toEqual({ maxTokens: 9000 })
})

it('leaves both at the kernel default when nothing sets them, and lets a later layer lift the cap', () => {
	expect(turnConfigFields(resolveTurnGuards({}), { completionAudit: true })).toEqual({
		tokenBudget: 0,
		maxIterations: 0,
		timeoutMs: 0,
		maxHookRefusals: DEFAULT_MAX_HOOK_REFUSALS,
	})
	expect(
		turnConfigFields(resolveTurnGuards({ maxReasoningTokens: 9000 }, { maxReasoningTokens: 0 }))
			.reasoning,
	).toEqual({ maxTokens: 0 })
})

it('leaves the done-gate off unless doneGate: true, and refuses a bad cap', () => {
	for (const layers of [[], [{ doneGate: false }]] as const) {
		const off = resolveTurnGuards(...layers)
		expect(turnConfigFields(off, { completionAudit: true }).completionAudit).toBeUndefined()
	}
	expect(() => resolveTurnGuards({ maxReasoningTokens: -1 })).toThrow('maxReasoningTokens')
})

it('carries the hook refusal limit into the turn, and refuses a bad one', () => {
	expect(turnConfigFields(resolveTurnGuards({})).maxHookRefusals).toBe(DEFAULT_MAX_HOOK_REFUSALS)
	expect(DEFAULT_MAX_HOOK_REFUSALS).toBe(8)
	expect(turnConfigFields(resolveTurnGuards({ maxHookRefusals: 3 })).maxHookRefusals).toBe(3)
	expect(
		turnConfigFields(resolveTurnGuards({ maxHookRefusals: 3 }, { maxHookRefusals: 0 })),
	).toMatchObject({ maxHookRefusals: 0 })
	expect(() => resolveTurnGuards({ maxHookRefusals: -1 })).toThrow('maxHookRefusals')
})

it('hands the turn a change detector only when the caller has one for the directory its tools change', () => {
	const guards = resolveTurnGuards({ tokenBudget: 10, maxIterations: 2, timeoutMs: 1000 })
	const detect = async () => 'fingerprint'
	expect(turnConfigFields(guards, { detectChanges: detect }).outcome).toEqual({
		detectChanges: detect,
	})
	expect('outcome' in turnConfigFields(guards)).toBe(false)
	expect('outcome' in turnConfigFields(guards, { detectChanges: undefined })).toBe(false)
})

it('reads the automatic-compaction switch and percent from the file', () => {
	const options = fixture({})
	writeFileSync(
		join(options.cwd, 'namzu.config.json'),
		JSON.stringify({ compaction: { autoCompact: false, autoCompactPercent: 60 } }),
	)
	expect(loadConfig(options).compaction).toEqual({ autoCompact: false, autoCompactPercent: 60 })
})

it.each([
	[{ autoCompact: 'no' }, 'must be true or false'],
	[{ autoCompactPercent: 0 }, 'from 1 to 100'],
	[{ autoCompactPercent: 150 }, 'from 1 to 100'],
	[{ autoCompactPercent: '70' }, 'from 1 to 100'],
])('refuses a bad automatic-compaction setting %j', (compaction, wording) => {
	const options = fixture({})
	writeFileSync(join(options.cwd, 'namzu.config.json'), JSON.stringify({ compaction }))
	expect(() => loadConfig(options)).toThrow(wording)
})

it('lets the environment turn automatic compaction off and set the percent, beside the file', () => {
	takeConfigWarnings()
	const options = fixture({})
	writeFileSync(
		join(options.cwd, 'namzu.config.json'),
		JSON.stringify({ compaction: { strategy: 'structured', autoCompactPercent: 60 } }),
	)
	const config = loadConfig({
		...options,
		env: {
			NAMZU_DISABLE_AUTO_COMPACT: '1',
			NAMZU_AUTOCOMPACT_PCT: '80',
			NAMZU_AUTO_COMPACT_WINDOW: '300k',
		},
	})
	expect(config.compaction).toEqual({
		strategy: 'structured',
		autoCompact: false,
		autoCompactPercent: 80,
		autoCompactWindowTokens: 300_000,
	})
	expect(takeConfigWarnings()).toEqual([])
})

it('ignores the disable variable unless it says yes, and a percent that is no percent, with a warning', () => {
	takeConfigWarnings()
	const config = loadConfig({
		...fixture({}),
		env: { NAMZU_DISABLE_AUTO_COMPACT: '0', NAMZU_AUTOCOMPACT_PCT: '250' },
	})
	expect(config.compaction).toBeUndefined()
	expect(takeConfigWarnings().join('\n')).toContain('NAMZU_AUTOCOMPACT_PCT')
})

it('reads the disable variable as a switch in any case, and warns on a word that is no switch', () => {
	takeConfigWarnings()
	for (const written of ['TRUE', 'Yes', 'on']) {
		const config = loadConfig({ ...fixture({}), env: { NAMZU_DISABLE_AUTO_COMPACT: written } })
		expect(config.compaction?.autoCompact).toBe(false)
	}
	expect(takeConfigWarnings()).toEqual([])
	const ignored = loadConfig({ ...fixture({}), env: { NAMZU_DISABLE_AUTO_COMPACT: 'maybe' } })
	expect(ignored.compaction).toBeUndefined()
	expect(takeConfigWarnings().join('\n')).toContain('NAMZU_DISABLE_AUTO_COMPACT')
})
