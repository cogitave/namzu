/**
 * Read-only queries a host UI polls alongside `namzu exec --json`: a
 * conversation's persisted messages (`history`), the skills a working
 * directory offers (`skills list --json`) and the providers with their models
 * (`providers list --json`). Each prints one JSON value on stdout and an empty
 * array on failure when stdout is redirected.
 */

import { jsonLinesSink } from '@namzu/sdk'

import { isModelOnlyContext } from '../context/runtime-message.js'
import type { DetectedProvider, ProviderId } from '../integrations/providers/index.js'
import type {
	CachedModelListing,
	ModelListingCache,
} from '../integrations/providers/model-listing-cache.js'
import { EXIT_USAGE } from '../exit-codes.js'
import {
	closeSessions,
	findMappedConversation,
	listRecent,
	loadConversation,
	openSessions,
} from '../integrations/sessions/store.js'
import { contextLogging, installCliLogging } from '../logging.js'
import type { DescribeModelsOptions, ModelListing } from '../tui/agent.js'
import { terminalDisplayText } from '../tui/terminal-display.js'
import { parseConversationId } from './conversation-id.js'
import { parseExecFlags, resolveWorkingDirectory } from './exec-flags.js'
import type { CommandContext, CommandDef } from './types.js'

function parseHostQueryFlags(ctx: CommandContext, rawArgs: readonly string[]) {
	try {
		return parseExecFlags(rawArgs)
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		ctx.formatter.error({ message })
		return null
	}
}

function parseHistoryFlags(
	rawArgs: readonly string[],
): { session: string | null; cwd: string | null } | { error: string } {
	const flags = { session: null as string | null, cwd: null as string | null }
	for (let i = 0; i < rawArgs.length; i++) {
		const arg = rawArgs[i]
		const [option] = arg.split('=', 1)
		if (option !== '--session' && option !== '--cwd') {
			return { error: `unknown option: ${arg}` }
		}
		const value = arg === option ? rawArgs[++i] : arg.slice(option.length + 1)
		if (value === undefined || (arg === option && (value === '--session' || value === '--cwd'))) {
			return { error: `${option} takes a value` }
		}
		if (arg === option && value.startsWith('-')) {
			return { error: `unknown option: ${value}` }
		}
		flags[option === '--session' ? 'session' : 'cwd'] = value.trim() || null
	}
	return flags
}

export const historyCommand: CommandDef = {
	name: 'history',
	description: "Print a session's persisted messages as JSON (for host UIs)",
	passThrough: true,
	help: [
		'Usage: namzu history [--session <id>] [--cwd <path>]',
		'',
		"Print a session's persisted messages as JSON. With no session id the",
		'most recent session for the working directory is used.',
		'',
		'At a terminal, lookup failures are reported on stderr with a nonzero',
		'exit status. With redirected stdout, lookup failures print [] and exit 0.',
		'--session accepts a conversation UUID or a host session key; anything',
		'else prints [], explains itself on stderr and exits 64.',
	].join('\n'),
	handler: async ({ ctx, rawArgs }) => {
		const flags = parseHistoryFlags(rawArgs)
		if ('error' in flags) {
			ctx.formatter.error({ message: flags.error })
			return EXIT_USAGE
		}
		const fail = (message: string): number => {
			if (process.stdout.isTTY) {
				ctx.formatter.error({ message: terminalDisplayText(message) })
				return 1
			}
			process.stdout.write('[]\n')
			return 0
		}

		let cli: Awaited<ReturnType<typeof openSessions>> | undefined
		try {
			const key = flags.session
			const resolved = resolveWorkingDirectory(flags.cwd)
			if ('error' in resolved) return fail(resolved.error)
			cli = await openSessions(resolved.cwd)
			// Host keys and CLI conversation UUIDs are distinct entry points. Both
			// must pass the same workspace membership check before reading content.
			let existing = key
				? await findMappedConversation(cli, key)
				: (await listRecent(cli, 1))[0]?.id
			let code = 0
			if (key && !existing) {
				try {
					existing = parseConversationId(key)
				} catch (error) {
					ctx.formatter.error({ message: (error as Error).message })
					code = EXIT_USAGE
				}
			}
			if (!existing) {
				if (key && code === EXIT_USAGE) {
					process.stdout.write('[]\n')
					return code
				}
				return fail(
					key
						? `No conversation with id ${JSON.stringify(key)}`
						: 'No conversation in this directory',
				)
			}
			// The fold of the conversation's log: an answer the runtime replaced
			// (a guardrail rewrite) reads as replaced, never as the raw text.
			const messages = await loadConversation(cli, existing)
			const out = messages
				.filter(
					(m) =>
						(m.role === 'user' || m.role === 'assistant') && m.content && !isModelOnlyContext(m),
				)
				.map((m) => ({ role: m.role, content: m.content }))
			process.stdout.write(`${JSON.stringify(out)}\n`)
			return 0
		} catch (error) {
			return fail(error instanceof Error ? error.message : String(error))
		} finally {
			if (cli) closeSessions(cli)
		}
	},
}

// `skills list --json` — read-only skill discovery for a host UI (the Namzu
// tab's skill chips). Prints the cwd-resolved skills as a JSON array of
// {name, description, source}. Empty array if discovery fails.
export async function printSkillsJson(
	ctx: CommandContext,
	rawArgs: readonly string[],
): Promise<number> {
	// Project skills live under the working directory, so a host listing the
	// skills for one checkout while the process sits in another was shown
	// the wrong project's chips — and then `exec --json --cwd <that
	// checkout> --skills <name>` could not find the skill it had just
	// offered. Same flag, same directory, both ends.
	const flags = parseHostQueryFlags(ctx, rawArgs)
	if (flags === null) return EXIT_USAGE
	const resolved = resolveWorkingDirectory(flags.cwd)
	if ('error' in resolved) {
		process.stdout.write('[]\n')
		return 0
	}
	try {
		const { discoverSkills } = await import('../skills/store.js')
		const skills = discoverSkills({
			cwd: resolved.cwd,
			...(ctx.config.skills ? { config: ctx.config.skills } : {}),
		})
			// A disabled skill is not offered: `exec --skills` would refuse the turn.
			.filter((s) => s.disabled !== true)
			.map((s) => ({
				name: s.name,
				description: s.description,
				source: s.source,
			}))
		process.stdout.write(`${JSON.stringify(skills)}\n`)
	} catch {
		process.stdout.write('[]\n')
	}
	return 0
}

export interface ProviderRow {
	provider: string
	label: string
	detected: boolean
	default: string
	models: Array<{ id: string; name: string }>
	/**
	 * Where `models` came from: `live` (the provider answered now), `cached` (it did not answer
	 * in time or errored, so this is the last good list) or `none` (no list is known).
	 */
	modelsSource: 'live' | 'cached' | 'none'
	/** When a `cached` list was fetched, ISO 8601, and how long ago that was. */
	modelsCachedAt?: string
	modelsAgeSeconds?: number
}

/** How long `providers list` waits for a live list when it has a saved one to fall back on. */
const LIST_WITH_CACHE_DEADLINE_MS = 3_000

export interface ProviderRowDeps {
	readonly describe: (
		id: ProviderId,
		det: DetectedProvider,
		signal: undefined,
		options: DescribeModelsOptions,
	) => Promise<ModelListing>
	readonly readCached: (
		id: ProviderId,
		det: DetectedProvider,
	) => Promise<CachedModelListing | undefined>
	readonly now: () => number
	/** The wait when nothing is saved: the picker's own, since there is nothing else to show. */
	readonly deadlineMs: number
	readonly cache?: ModelListingCache | null
}

/**
 * One row of `providers list` for a detected provider. The live list wins; when it does not
 * arrive (a slow subscription route, an error) the last good list is reported, marked as cached
 * with its age, rather than an empty one for a provider that answered before.
 */
export async function providerModels(
	id: ProviderId,
	det: DetectedProvider,
	deps: ProviderRowDeps,
): Promise<Pick<ProviderRow, 'models' | 'modelsSource' | 'modelsCachedAt' | 'modelsAgeSeconds'>> {
	const cached = await deps.readCached(id, det).catch(() => undefined)
	const listing = await deps
		.describe(id, det, undefined, {
			deadlineMs: cached ? LIST_WITH_CACHE_DEADLINE_MS : deps.deadlineMs,
			awaitCacheWrite: true,
			...(deps.cache !== undefined ? { cache: deps.cache } : {}),
			now: deps.now,
		})
		.catch((): ModelListing => ({ kind: 'failed', reason: 'unknown' }))
	if (listing.kind === 'ok') {
		return {
			models: listing.models.map((m) => ({ id: m.id, name: m.name })),
			modelsSource: 'live',
		}
	}
	if (cached && cached.models.length > 0) {
		return {
			models: cached.models.map((m) => ({ id: m.id, name: m.name })),
			modelsSource: 'cached',
			modelsCachedAt: new Date(cached.at).toISOString(),
			modelsAgeSeconds: Math.max(0, Math.round((deps.now() - cached.at) / 1000)),
		}
	}
	return { models: [], modelsSource: 'none' }
}

// Provider+model discovery for a host UI (the Namzu tab's provider/model
// pickers) and for `providers list`. Every PROVIDER_REGISTRY entry with
// detection state + a best-effort live model list. Empty models[] → the host
// falls back to a free-text model field seeded with `default`. Never throws;
// returns [] on failure.
export async function collectProviders(ctx: CommandContext): Promise<ProviderRow[]> {
	try {
		// Always NDJSON on stderr — the same reasoning as `exec --json`'s own
		// sink: this command answers a host UI polling for a picker list,
		// not a person reading a terminal.
		const logging = contextLogging(ctx)
		installCliLogging(jsonLinesSink(process.stderr), logging.level)
		const { PROVIDER_REGISTRY, ALL_PROVIDER_IDS, findDetected } = await import(
			'../integrations/providers/index.js'
		)
		const { probeAgentSession, describeProviderModels, readCachedModelListing } = await import(
			'../tui/agent.js'
		)
		const { PICKER_LISTING_DEADLINE_MS } = await import(
			'../integrations/providers/picker-operation.js'
		)
		const probe = await probeAgentSession()
		const deps: ProviderRowDeps = {
			describe: describeProviderModels,
			readCached: (id, det) => readCachedModelListing(id, det),
			now: Date.now,
			deadlineMs: PICKER_LISTING_DEADLINE_MS,
		}
		// Every provider is asked at once: one slow route must not hold the others back.
		const out: ProviderRow[] = await Promise.all(
			ALL_PROVIDER_IDS.map(async (id): Promise<ProviderRow> => {
				const entry = PROVIDER_REGISTRY[id]
				const det = findDetected(probe.detected, id) ?? null
				return {
					provider: id,
					label: entry.label,
					detected: Boolean(det),
					default: entry.defaultModel,
					...(det
						? await providerModels(id, det, deps)
						: { models: [], modelsSource: 'none' as const }),
				}
			}),
		)
		// Detected providers first, so the picker defaults to a usable one.
		out.sort((a, b) => Number(b.detected) - Number(a.detected))
		return out
	} catch {
		return []
	}
}
