import { resolveTrustedProjectContext } from '../config/trusted-project-context.js'
import { EXIT_UNTRUSTED } from '../exit-codes.js'
import { decideHeadlessTrust } from '../permissions/headless-trust.js'
/**
 * Read-only queries a host UI polls alongside `namzu exec --json`: a
 * conversation's persisted messages (`history`), the skills a working
 * directory offers (`skills list --json`) and the providers with their models
 * (`providers list --json`). Each prints one JSON value on stdout on success.
 */

import { asSessionId, isEntityId, jsonLinesSink } from '@namzu/sdk'

import { isModelOnlyContext } from '../context/runtime-message.js'
import type { DetectedProvider, ProviderId } from '../integrations/providers/index.js'
import type {
	CachedModelListing,
	ModelListingCache,
} from '../integrations/providers/model-listing-cache.js'
import {
	closeSessions,
	findMappedConversation,
	listRecent,
	loadConversation,
	openSessions,
} from '../integrations/sessions/store.js'
import { contextLogging, installCliLogging } from '../logging.js'
import type { DescribeModelsOptions, ModelListing } from '../tui/agent.js'
import { parseExecFlags, resolveWorkingDirectory } from './exec-flags.js'
import type { CommandContext, CommandDef } from './types.js'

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
		'An empty array means the session exists and has no messages yet — it',
		'is not an error.',
	].join('\n'),
	handler: async ({ rawArgs }) => {
		const flags = parseExecFlags(rawArgs)
		const key = flags.session

		try {
			// `--cwd` is in this command's help too, and picks the central Project
			// the session is read from. Reading the process's own directory
			// instead means a host asking about a session in another checkout is
			// told `[]` — indistinguishable from a session with no messages.
			const resolved = resolveWorkingDirectory(flags.cwd)
			if ('error' in resolved) {
				process.stdout.write('[]\n')
				return 0
			}
			const cli = await openSessions(resolved.cwd)
			// Host keys and CLI conversation UUIDs are distinct entry points. Both
			// must pass the same workspace membership check before reading content.
			const existing = key
				? ((await findMappedConversation(cli, key)) ??
					(isEntityId(key, 'session') ? asSessionId(key) : null))
				: (await listRecent(cli, 1))[0]?.id
			if (!existing) {
				process.stdout.write('[]\n')
				return 0
			}
			// The fold of the conversation's log: an answer the runtime replaced
			// (a guardrail rewrite) reads as replaced, never as the raw text.
			const messages = await loadConversation(cli, existing).finally(() => closeSessions(cli))
			const out = messages
				.filter(
					(m) =>
						(m.role === 'user' || m.role === 'assistant') && m.content && !isModelOnlyContext(m),
				)
				.map((m) => ({ role: m.role, content: m.content }))
			process.stdout.write(`${JSON.stringify(out)}\n`)
			return 0
		} catch {
			process.stdout.write('[]\n')
			return 0
		}
	},
}

// `skills list --json` — read-only skill discovery for a host UI (the Namzu
// tab's skill chips). Prints the cwd-resolved skills as a JSON array of
// {name, description, source}. Empty array if discovery fails.
export async function printSkillsJson(
	ctx: CommandContext,
	resolvedCwd: string,
	trustFlag = false,
): Promise<number> {
	let { config } = ctx
	let cwd = resolvedCwd
	if (ctx.selectedProfile !== undefined) {
		const trust = decideHeadlessTrust({ cwd: resolvedCwd, trustFlag })
		if (!trust.allowed) {
			ctx.formatter.error({ message: trust.message })
			return EXIT_UNTRUSTED
		}
		cwd = trust.cwd
		config = resolveTrustedProjectContext(ctx, cwd).config
	}
	try {
		const { discoverSkills } = await import('../skills/store.js')
		const skills = discoverSkills({
			cwd,
			...(config.skills ? { config: config.skills } : {}),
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
