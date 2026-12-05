import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { NamzuCliConfig } from './schema.js'
import {
	CAPABILITY_DEFAULTS_NOT_UNIFIED,
	DRAIN_EXCLUSIONS,
	HOSTS,
	HOST_TOOL_OFFERS,
	HYPERMODE_NEEDS_WORKFLOWS,
	SCHEDULED_EXCLUSIONS,
	SESSION_KEY_MAP,
	advertisedPromptModes,
	capabilityOptionsFromConfig,
	computerUseEnabled,
	hypermodeRefusal,
	oneTurnSessionOptions,
	sessionOptionsFromConfig,
	toolOptionsFromConfig,
	turnOptionsFromConfig,
} from './session-options.js'

const here = import.meta.dirname
const read = (relative: string): string => readFileSync(join(here, relative), 'utf8')

/** The top-level keys of `NamzuCliConfig`, read from the schema source so a new one cannot hide. */
function schemaKeys(): string[] {
	const lines = read('schema.ts').split('\n')
	const start = lines.findIndex((line) => line.startsWith('export interface NamzuCliConfig {'))
	const keys: string[] = []
	for (const line of lines.slice(start + 1)) {
		if (line.startsWith('}')) break
		const match = /^\treadonly ([A-Za-z]+)\??:/.exec(line)
		if (match?.[1]) keys.push(match[1])
	}
	return keys
}

/** Every session-affecting key set to a value that is not its default. */
const FULL = {
	learningObservations: false,
	permissionSettings: { disableAutoMode: true },
	mcpServers: { local: { command: 'x' } },
	plugins: { allow: ['p'] },
	skills: { builtin: false },
	web: { enabled: true },
	smallModel: 'small',
	hooks: { turn_end: [] },
	disableHooks: true,
	disableSkillShellExecution: true,
	compaction: { clearStaleResultsAfterIdle: false },
	memory: { recall: false },
	limits: {
		maxResponseTokens: 512,
		maxReasoningTokens: 2000,
		doneGate: false,
		maxHookRefusals: 2,
		tokenBudget: 100,
		costLimitUsd: 0.5,
	},
	workflow: { maxAgents: 2 },
	handBack: { enabled: true },
	effort: 'low',
	closingSummary: false,
	outputStyle: 'plain sentences',
	attribution: 'Signed-off-by: A Person',
	instructionExcludes: ['**/legacy/AGENTS.md'],
	includeGitInstructions: false,
	language: 'Turkish',
	timeZone: 'Europe/Istanbul',
	timeFormat: '24-hour',
	sandbox: { enabled: true },
	decision: { enabled: true },
	codeAnalysis: { enabled: true },
	imageGeneration: { enabled: true },
	computerUse: { enabled: true, deniedApps: ['Banking'] },
	additionalDirectories: ['extra'],
	toolResultScreens: [],
	disableMcpSkills: true,
} as unknown as NamzuCliConfig

describe('every configuration key reaches a session, or says why not', () => {
	it('names every key of the schema, and only those', () => {
		expect(Object.keys(SESSION_KEY_MAP).sort()).toEqual(schemaKeys().sort())
	})

	it('maps each key to an option the builder produces, or excludes it with a reason', () => {
		const built = Object.keys(sessionOptionsFromConfig(FULL, { cwd: '/work' }))
		for (const [key, target] of Object.entries(SESSION_KEY_MAP)) {
			if (target.startsWith('excluded: ')) {
				expect(target.length, `${key} needs a reason`).toBeGreaterThan('excluded: '.length + 10)
			} else {
				expect(built, `${key} maps to ${target}, which the builder did not produce`).toContain(
					target,
				)
			}
		}
	})

	it('produces every mapped option for a configuration that sets them all', () => {
		const options = sessionOptionsFromConfig(FULL, { cwd: '/work' })
		const mapped = new Set(
			Object.values(SESSION_KEY_MAP).filter((target) => !target.startsWith('excluded: ')),
		)
		for (const target of mapped) expect(options).toHaveProperty(target)
		expect(options.limits).toMatchObject({
			maxResponseTokens: 512,
			costLimitUsd: 0.5,
			doneGate: false,
		})
		expect(options.hooksSwitch).toBe('disabled')
		expect(options.handBack).toBe(true)
		expect(options.additionalDirectories).toEqual(['/work/extra'])
		expect(options).toMatchObject({
			instructionExcludes: ['**/legacy/AGENTS.md'],
			includeGitInstructions: false,
			language: 'Turkish',
			timeZone: 'Europe/Istanbul',
			timeFormat: '24-hour',
		})
	})

	it('joins the configured folders and the --add-dir ones, configured first, without repeats', () => {
		const options = sessionOptionsFromConfig(FULL, {
			cwd: '/work',
			additionalDirectories: ['/other', '/work/extra', 'rel'],
		})
		expect(options.additionalDirectories).toEqual(['/work/extra', '/other', '/work/rel'])
	})

	it('hands a turn the keys that are decided per turn', () => {
		expect(turnOptionsFromConfig({ hypermode: true, refusalFallback: 'off' })).toEqual({
			hypermode: true,
			refusalFallback: 'off',
		})
		expect(turnOptionsFromConfig({})).toEqual({})
		expect(turnOptionsFromConfig({ hypermode: false })).toEqual({})
	})

	it('does not start the standing hypermode while dynamic workflows are off', () => {
		expect(turnOptionsFromConfig({ hypermode: true, workflow: { enabled: false } })).toEqual({})
		expect(turnOptionsFromConfig({ hypermode: true, workflow: { enabled: true } })).toEqual({
			hypermode: true,
		})
		expect(hypermodeRefusal({ workflow: { enabled: false } })).toBe(HYPERMODE_NEEDS_WORKFLOWS)
		expect(hypermodeRefusal({ workflow: { keywordTrigger: false } })).toBeUndefined()
		expect(hypermodeRefusal({})).toBeUndefined()
		expect(HYPERMODE_NEEDS_WORKFLOWS).toBe(
			'Hypermode needs dynamic workflows, and they are off. Turn them on in Settings (Dynamic workflows) first.',
		)
	})
})

describe('flag precedence', () => {
	it('lets a flag beat the same limit in the file and leaves the others', () => {
		const options = sessionOptionsFromConfig(FULL, {
			cwd: '/work',
			limitsFromFlags: { maxResponseTokens: 900 },
		})
		expect(options.limits).toMatchObject({
			maxResponseTokens: 900,
			tokenBudget: 100,
		})
	})

	it('turns hand-back on from the flag alone, and prefers the resolved tool servers', () => {
		const options = sessionOptionsFromConfig(
			{
				handBack: { enabled: false },
				mcpServers: { a: { command: 'a' } },
			} as never,
			{
				cwd: '/work',
				handBackFlag: true,
				mcpServers: { b: { command: 'b' } } as never,
			},
		)
		expect(options.handBack).toBe(true)
		expect(options.mcpServers).toEqual({ b: { command: 'b' } })
	})

	it('keeps an empty screens list, which is the operator turning the default off', () => {
		expect(sessionOptionsFromConfig({ toolResultScreens: [] }, { cwd: '/w' })).toHaveProperty(
			'toolResultScreens',
			[],
		)
		expect(sessionOptionsFromConfig({}, { cwd: '/w' })).not.toHaveProperty('toolResultScreens')
	})

	it('builds nothing but the learning default for an empty configuration', () => {
		expect(sessionOptionsFromConfig({}, { cwd: '/w' })).toEqual({
			learningObservations: true,
			handBack: true,
		})
	})
})

describe('the hosts read the configuration through the one builder', () => {
	const mapped = Object.entries(SESSION_KEY_MAP)
		.filter(([, target]) => !target.startsWith('excluded: '))
		.map(([key]) => key)
		// `hypermode` and `refusalFallback` are per-turn and read by name in the hosts' turn options.
		.filter((key) => key !== 'hypermode' && key !== 'refusalFallback')
	for (const file of ['../commands/exec.ts', '../commands/exec-json.ts', '../commands/acp.ts']) {
		it(`${file} calls it and reads no mapped key itself`, () => {
			const source = read(file)
			expect(source).toContain('sessionOptionsFromConfig(')
			for (const key of mapped) {
				// `{ key: ctx.config.key }` is a session option passed on by hand, which is what
				// this forbids. Reading a key to decide something else (a message, a gate) is fine,
				// and so is the ACP host's own `permissionSettings` field on its record, which
				// `assertModeAllowed` reads and which is not a session option.
				if (file.endsWith('acp.ts') && key === 'permissionSettings') continue
				// `exec` reads `skills` again, apart from the session, to expand a `/skill` command.
				if (!file.endsWith('acp.ts') && key === 'skills') continue
				const byHand = new RegExp(`\\{\\s*${key}:\\s*(?:ctx|projectCtx)\\.config\\.${key}\\b`)
				expect(
					source.split('\n').filter((line) => byHand.test(line)),
					`${file} passes ${key} by hand`,
				).toEqual([])
			}
		})
	}
})

describe('computer use in a configuration', () => {
	it('is off unless the loaded configuration turned it on', () => {
		expect(computerUseEnabled({})).toBe(false)
		expect(computerUseEnabled({ computerUse: { deniedApps: ['A'] } })).toBe(false)
		expect(computerUseEnabled({ computerUse: { enabled: false } })).toBe(false)
		expect(computerUseEnabled({ computerUse: { enabled: true } })).toBe(true)
	})

	it('hands the denied apps to every session, and nothing when there are none', () => {
		expect(
			sessionOptionsFromConfig(
				{ computerUse: { enabled: true, deniedApps: ['A'] } },
				{ cwd: '/w' },
			),
		).toHaveProperty('deniedComputerApps', ['A'])
		expect(
			sessionOptionsFromConfig({ computerUse: { enabled: true } }, { cwd: '/w' }),
		).not.toHaveProperty('deniedComputerApps')
	})
})

describe('the prompt modes a host advertises', () => {
	const safe = { root: false, sandboxed: false } as never
	it('offers bypass only after the opt-in, and auto unless the settings close it', () => {
		expect(advertisedPromptModes({}, safe)).toEqual(['classify'])
		expect(advertisedPromptModes({ permissionSettings: { allowBypassMode: true } }, safe)).toEqual([
			'bypass',
			'classify',
		])
		expect(advertisedPromptModes({ permissionSettings: { defaultMode: 'bypass' } }, safe)).toEqual([
			'bypass',
			'classify',
		])
		expect(
			advertisedPromptModes(
				{ permissionSettings: { allowBypassMode: true, disableAutoMode: true } },
				safe,
			),
		).toEqual(['bypass'])
	})

	it('keeps the forbid key stronger than the opt-in', () => {
		expect(
			advertisedPromptModes(
				{ permissionSettings: { allowBypassMode: true, disableBypassMode: true } },
				safe,
			),
		).toEqual(['classify'])
		expect(
			advertisedPromptModes(
				{
					permissionSettings: {
						allowBypassMode: true,
						disableAutoMode: true,
						disableBypassMode: true,
					},
				},
				safe,
			),
		).toEqual([])
	})
})

describe("what each entry point gets from the person's settings", () => {
	const on = { computerUse: { enabled: true, deniedApps: ['Banking'], browserWindows: 'act' } }
	const reads = (options: ReturnType<typeof capabilityOptionsFromConfig>) => ({
		mounted: options.enableComputerUse === true,
		switchOn: options.computerUseSwitch?.() ?? null,
		unattended: options.computerUseUnattended === true,
		denied: options.deniedComputerApps ?? null,
		windows: options.browserWindows ?? null,
		liveWindows: options.readBrowserWindows !== undefined,
		liveImages: options.readImageGenerationEnabled !== undefined,
	})

	it.each([
		// host, mounted, unattended, windows, live windows, live image switch
		['terminal', true, false, 'act', true, true],
		['acpDesktop', true, false, 'act', true, true],
		['acpBare', true, true, 'look', false, true],
		['exec', true, true, 'look', false, false],
		['execJson', true, true, 'look', false, false],
		['drain', true, true, 'look', false, false],
		['scheduled', true, true, 'look', false, false],
		['pal', false, false, null, false, false],
	] as const)('%s', (name, mounted, unattended, windows, liveWindows, liveImages) => {
		const seen = reads(capabilityOptionsFromConfig(on as never, HOSTS[name]))
		expect(seen).toEqual({
			mounted,
			switchOn: mounted ? true : null,
			unattended,
			denied: mounted ? ['Banking'] : null,
			windows,
			liveWindows,
			liveImages,
		})
	})

	it('is off for every host that mounts it when the setting is off or absent', () => {
		for (const [name, host] of Object.entries(HOSTS)) {
			if (host.isPal) continue
			for (const config of [{}, { computerUse: { enabled: false } }]) {
				const options = capabilityOptionsFromConfig(config as never, host)
				expect(options.computerUseSwitch?.(), name).toBe(false)
			}
		}
	})

	it("reads a long-lived host's settings again each time, and a one-turn host never does", () => {
		let live = {
			computerUse: { enabled: false, browserWindows: 'ask' },
			imageGeneration: { enabled: true },
		}
		const options = capabilityOptionsFromConfig(live as never, HOSTS.terminal, () => live as never)
		expect(options.computerUseSwitch?.()).toBe(false)
		live = {
			computerUse: { enabled: true, browserWindows: 'look' },
			imageGeneration: { enabled: false },
		}
		expect(options.computerUseSwitch?.()).toBe(true)
		expect(options.readBrowserWindows?.()).toBe('look')
		expect(options.readImageGenerationEnabled?.()).toBe(false)
	})

	it('says why the code index default is not one of them', () => {
		expect(CAPABILITY_DEFAULTS_NOT_UNIFIED.codeAnalysis).toMatch(/terminal/)
	})
})

describe('a one-turn unattended host cannot drop a key silently', () => {
	const everyKey = Object.keys(sessionOptionsFromConfig(FULL, { cwd: '/work' })).sort()

	it.each([
		['drain', DRAIN_EXCLUSIONS],
		['a scheduled run', SCHEDULED_EXCLUSIONS],
	])('%s takes every resolver key or lists it with a reason', (_name, exclusions) => {
		const taken = Object.keys(oneTurnSessionOptions(FULL, { cwd: '/work' }, exclusions))
		const listed = Object.keys(exclusions)
		for (const key of listed) {
			expect(everyKey, `${key} is not a key the resolver produces`).toContain(key)
			expect(
				exclusions[key as keyof typeof exclusions]?.length,
				`${key} needs a reason`,
			).toBeGreaterThan(20)
		}
		expect([...taken, ...listed].sort()).toEqual(everyKey)
		expect(taken.filter((key) => listed.includes(key))).toEqual([])
	})

	it("runs the person's saved hooks in both, with disableAllHooks as the way to keep the old behaviour", () => {
		for (const exclusions of [DRAIN_EXCLUSIONS, SCHEDULED_EXCLUSIONS]) {
			const taken = oneTurnSessionOptions(FULL, { cwd: '/work' }, exclusions)
			expect(taken).toHaveProperty('hooks')
			expect(taken.hooksSwitch).toBe('disabled')
			const plain = oneTurnSessionOptions(
				{ hooks: { turn_end: [] } } as never,
				{ cwd: '/work' },
				exclusions,
			)
			expect(plain).toHaveProperty('hooks')
			expect(plain).not.toHaveProperty('hooksSwitch')
		}
	})

	it('has drain and the scheduled run build their options through it, not by hand', () => {
		for (const file of ['../commands/drain.ts', '../schedule/fire/fire.ts']) {
			const source = read(file)
			expect(source, file).toContain('oneTurnSessionOptions(')
			expect(source, file).toContain('capabilityOptionsFromConfig(')
			expect(source, file).not.toMatch(
				/\.\.\.\((?:ctx\.)?config\.(?:hooks|plugins|skills|memory)\b/,
			)
		}
	})
})

describe('the tools each host offers, listed once', () => {
	const toolNames = [
		'code_analysis',
		'schedule',
		'skill',
		'goals',
		'model_switch',
		'command',
		'open_url',
		'plan_mode',
	]

	it('lists every tool for every host, each either offered or with a reason', () => {
		for (const name of Object.keys(HOSTS)) {
			const offers = HOST_TOOL_OFFERS[name as keyof typeof HOSTS]
			expect(Object.keys(offers).sort(), name).toEqual([...toolNames].sort())
			for (const [tool, value] of Object.entries(offers))
				expect(value === true || value.length > 5, `${name} ${tool}`).toBe(true)
		}
	})

	it.each([
		// host, code index with no setting, open_url
		['terminal', true, true],
		['acpDesktop', true, true],
		['acpBare', true, false],
		['pal', false, false],
		['exec', false, false],
		['execJson', false, false],
		['drain', false, false],
		['scheduled', false, false],
	] as const)('%s offers what the table says', (name, index, opens) => {
		const options = toolOptionsFromConfig({}, HOSTS[name])
		expect('codeAnalysis' in options, 'code index').toBe(index)
		expect(options.openUrl === true, 'open_url').toBe(opens)
		const offers = HOST_TOOL_OFFERS[name]
		expect(offers.code_analysis === true).toBe(index)
		// exec opens pages through its own option, which the table names.
		expect(offers.open_url === true).toBe(opens)
	})

	it('lets the setting switch the index off in every host, and a configured one reach the same', () => {
		for (const host of Object.values(HOSTS))
			expect(toolOptionsFromConfig({ codeAnalysis: { enabled: false } }, host)).not.toHaveProperty(
				'codeAnalysis',
			)
		expect(toolOptionsFromConfig({ codeAnalysis: { enabled: true } }, HOSTS.acpDesktop)).toEqual({
			codeAnalysis: { enabled: true },
			openUrl: true,
		})
	})

	it('gives open_url no setting: only the host decides', () => {
		expect(toolOptionsFromConfig({ codeAnalysis: { enabled: false } }, HOSTS.acpDesktop)).toEqual({
			openUrl: true,
		})
	})

	it('keeps the desktop table tied to what the ACP host mounts', () => {
		const acp = read('../commands/acp.ts')
		// offered: the save-skill tool is mounted by the host itself
		expect(HOST_TOOL_OFFERS.acpDesktop.skill).toEqual(expect.any(String))
		expect(acp).toContain('buildSaveSkillTool')
		expect(HOST_TOOL_OFFERS.acpDesktop.plan_mode).toBe(true)
		expect(acp).toContain('PLAN_APPROVAL_CAPABILITY')
		// These tools are still withheld.
		for (const withheld of ['scheduleTool', 'model_switch'])
			expect(acp, withheld).not.toContain(withheld)
	})

	it('has the desktop host and the terminal read the resolver, not their own spelling', () => {
		for (const file of ['../commands/acp.ts', '../tui/App.tsx'])
			expect(read(file), file).toContain('toolOptionsFromConfig(')
	})
})
