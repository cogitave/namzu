/**
 * `session_cost`: the model's read of what this conversation has cost.
 *
 * The person has `/cost`, `namzu cost`, the status line and the Desktop ring;
 * this is the same record for the model, so a cost question is answered in one
 * step instead of a search of the disk for a file that is not there. It folds
 * the conversation's own session log with the fold the spend ledger uses, so
 * the two cannot disagree, and it prices nothing itself: every figure is the
 * one the kernel stamped on the call when it was made.
 */

import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { defineTool, describeCost, mcpJsonSchemaToZod } from '@namzu/sdk'
import type { CostInfo, ToolContext, ToolDefinition } from '@namzu/sdk'

import { type Cumulative, LogFolder, ModelTable } from './fold.js'
import { type LedgerSession, READ_CHUNK_BYTES } from './ledger.js'
import { conversationTotals } from './report.js'

/** The tool's name, as the model calls it. */
export const SESSION_COST_TOOL = 'session_cost'

/** What a conversation's log says it cost so far. */
export interface SessionCostReading {
	/** Tokens the calls used, as the drivers counted them. */
	readonly tokens: number
	readonly cachedTokens: number
	readonly outputTokens: number
	/** Money at the prices the kernel stamped, and the tokens it had no price for. */
	readonly cost: CostInfo
	/** The turn that settled last, or `undefined` while none has. */
	readonly lastTurn?: {
		readonly cost: CostInfo
		readonly tokens: number
		readonly outputTokens: number
	}
	/** Providers that answered in this conversation, by id, as its assistant messages name them. */
	readonly providers: readonly string[]
	/** Whether the log holds any model call at all. */
	readonly hasCalls: boolean
	/**
	 * What the sub-agents this conversation started cost, already inside the
	 * totals above. Present only when a sub-agent log was folded.
	 */
	readonly agents?: {
		readonly conversations: number
		readonly tokens: number
		readonly cost: CostInfo
	}
}

const costInfo = (
	totalCost: number,
	unpricedTokens: number,
	includedTokens?: number,
): CostInfo => ({
	...(includedTokens === undefined ? {} : { includedTokens }),
	totalCost,
	cacheDiscount: 0,
	unpricedTokens,
})

const cumulativeCost = (c: Cumulative): CostInfo => costInfo(c.cost, c.unpriced, c.included)

/** Only lines holding this word are parsed to find the provider that answered. */
const PROVIDER_WORD = '"providerId"'

/** A record line longer than this without an end is skipped rather than held. */
const MAX_LINE_CHARS = 4 * 1024 * 1024

/**
 * The provider an assistant message names as its source, or `undefined` for any
 * other record. The line is parsed as the record it is, so text a tool printed
 * or a person typed that looks like this shape inside a string is never read
 * as a provider.
 */
function providerOfLine(line: string): string | undefined {
	if (!line.includes(PROVIDER_WORD)) return undefined
	try {
		const record = JSON.parse(line) as {
			type?: unknown
			content?: { role?: unknown; source?: { type?: unknown; providerId?: unknown } }
		}
		const source = record.content?.source
		if (
			record.type === 'message' &&
			record.content?.role === 'assistant' &&
			source?.type === 'model' &&
			typeof source.providerId === 'string' &&
			/^[A-Za-z0-9._-]{1,64}$/.test(source.providerId)
		) {
			return source.providerId
		}
	} catch {
		// A line that is not a whole record names no provider.
	}
	return undefined
}

/** The bytes of one conversation's log, as the kernel wrote them. */
export type SessionLogBytes = AsyncIterable<Uint8Array>

/** A log file read in pieces; a file that does not exist yet reads as an empty log. */
export async function* fileLogBytes(path: string): SessionLogBytes {
	try {
		for await (const chunk of createReadStream(path, { highWaterMark: READ_CHUNK_BYTES })) {
			yield chunk as Buffer
		}
	} catch (cause) {
		if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause
	}
}

/** Fold one session log, whole. An empty log is a conversation with no calls yet. */
export async function readSessionCost(bytes: SessionLogBytes): Promise<SessionCostReading> {
	const models = new ModelTable()
	const folder = new LogFolder(models, 0)
	let size = 0
	// The fold keeps no provider for a turn still running, and the log names the
	// provider on each assistant message, so the same pass collects those names.
	const providers = new Set<string>()
	// Records end at a newline and may straddle chunks; the decoder keeps a
	// character split across two chunks whole, and `partial` the line so far.
	const decoder = new StringDecoder('utf8')
	let partial = ''
	let skipping = false
	const take = (line: string): void => {
		const provider = providerOfLine(line)
		if (provider !== undefined) providers.add(provider)
	}
	for await (const piece of bytes) {
		const chunk = Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength)
		size += chunk.length
		folder.feed(chunk)
		const lines = (partial + decoder.write(chunk)).split('\n')
		partial = lines.pop() as string
		for (const line of lines) {
			if (skipping) skipping = false
			else take(line)
		}
		if (partial.length > MAX_LINE_CHARS) {
			partial = ''
			skipping = true
		}
	}
	partial += decoder.end()
	if (!skipping) take(partial)
	const result = folder.finish()
	const session: LedgerSession = {
		slug: '',
		size,
		mtimeMs: 0,
		from: result.from,
		rows: result.settled,
		open: result.open,
	}
	const totals = conversationTotals(session)
	const last = folder.lastSettled
	return {
		tokens: totals.tokens,
		cachedTokens: totals.cacheReadTokens,
		outputTokens: totals.outputTokens,
		cost: costInfo(totals.estimatedCostUsd, totals.unpricedTokens, totals.includedTokens),
		...(last
			? {
					lastTurn: {
						cost: cumulativeCost(last),
						tokens: last.total,
						outputTokens: last.completion,
					},
				}
			: {}),
		providers: [...providers].sort(),
		hasCalls: totals.tokens > 0 || result.settled.length + result.open.length > 0,
	}
}

/** Every sub-agent log under a conversation's log, to any depth. */
async function subagentLogs(logPath: string): Promise<string[]> {
	const out: string[] = []
	const walk = async (dir: string): Promise<void> => {
		let entries: import('node:fs').Dirent[]
		try {
			entries = await readdir(dir, { withFileTypes: true })
		} catch {
			return
		}
		for (const entry of entries) {
			if (entry.isFile() && entry.name.endsWith('.jsonl')) out.push(join(dir, entry.name))
			else if (entry.isDirectory()) await walk(join(dir, entry.name, 'subagents'))
		}
	}
	await walk(join(dirname(logPath), basename(logPath, '.jsonl'), 'subagents'))
	return out
}

/**
 * Finished sub-agent logs do not change, so a reading is kept per file and
 * reused while its size and modification time stay the same. Only the log
 * still being written is read again after each reply.
 */
const childReadings = new Map<
	string,
	{ size: number; mtimeMs: number; reading: SessionCostReading }
>()
const CHILD_READINGS_KEPT = 256

async function readChildCost(path: string): Promise<SessionCostReading> {
	const before = await stat(path).catch(() => undefined)
	const hit = before ? childReadings.get(path) : undefined
	if (before && hit && hit.size === before.size && hit.mtimeMs === before.mtimeMs)
		return hit.reading
	const reading = await readSessionCost(fileLogBytes(path))
	const after = await stat(path).catch(() => undefined)
	if (before && after && before.size === after.size && before.mtimeMs === after.mtimeMs) {
		if (childReadings.size >= CHILD_READINGS_KEPT) {
			const oldest = childReadings.keys().next().value
			if (oldest !== undefined) childReadings.delete(oldest)
		}
		childReadings.set(path, { size: after.size, mtimeMs: after.mtimeMs, reading })
	}
	return reading
}

/**
 * A conversation's reading with the work of the sub-agents it started folded
 * in. Each sub-agent writes a log of its own under `<id>/subagents/`, so a
 * reading of the conversation's own log alone leaves a delegating run's spend
 * out of every total built on it.
 */
export async function readSessionTreeCost(logPath: string): Promise<SessionCostReading> {
	const own = await readSessionCost(fileLogBytes(logPath))
	const children = await subagentLogs(logPath)
	if (children.length === 0) return own
	let tokens = 0
	let cached = 0
	let output = 0
	let money = 0
	let unpriced = 0
	let included: number | undefined
	let counted = 0
	const providers = new Set(own.providers)
	for (const child of children) {
		const reading = await readChildCost(child)
		if (!reading.hasCalls) continue
		counted++
		tokens += reading.tokens
		cached += reading.cachedTokens
		output += reading.outputTokens
		money += reading.cost.totalCost
		unpriced += reading.cost.unpricedTokens
		if (reading.cost.includedTokens !== undefined)
			included = (included ?? 0) + reading.cost.includedTokens
		for (const provider of reading.providers) providers.add(provider)
	}
	if (counted === 0) return own
	return {
		...own,
		tokens: own.tokens + tokens,
		cachedTokens: own.cachedTokens + cached,
		outputTokens: own.outputTokens + output,
		cost: costInfo(
			own.cost.totalCost + money,
			own.cost.unpricedTokens + unpriced,
			included === undefined ? own.cost.includedTokens : included + (own.cost.includedTokens ?? 0),
		),
		providers: [...providers].sort(),
		hasCalls: true,
		agents: { conversations: counted, tokens, cost: costInfo(money, unpriced, included) },
	}
}

const fmt = (n: number): string => n.toLocaleString('en-US')

/**
 * Money to four decimals, so a small conversation keeps its precision (the
 * SDK's `describeCost` rounds to cents above one cent), with the same
 * unknown-price wording: a total that leaves tokens out is a floor, and a
 * total of nothing but unknown tokens is "unknown", never `$0`.
 */
function describeMoney(cost: CostInfo): string {
	if (cost.includedTokens !== undefined) return describeCost(cost)
	if (cost.unpricedTokens === 0) return `$${cost.totalCost.toFixed(4)}`
	if (cost.totalCost === 0) return `unknown (${fmt(cost.unpricedTokens)} tokens at no known rate)`
	return `at least $${cost.totalCost.toFixed(4)} (${fmt(cost.unpricedTokens)} tokens at no known rate)`
}

/** Where the money figure comes from, said in words, or `undefined` when no money is counted. */
function sourceOf(reading: SessionCostReading): string | undefined {
	if (reading.cost.totalCost <= 0) return undefined
	const providers = reading.providers
	if (providers.length === 0) return undefined
	if (providers.length === 1 && providers[0] === 'openrouter') {
		return 'Source: the charge OpenRouter reported for each call.'
	}
	if (providers.includes('openrouter')) {
		return 'Source: the charge OpenRouter reported for its calls, and list prices for the others.'
	}
	return 'Source: an estimate from list prices (the provider reports no charge).'
}

/**
 * Every money figure here is in US dollars. A person who asks in another
 * currency gets one converted with a rate the model looks up now (never a
 * remembered one), said with its source; with no rate to be had the dollar
 * figure stands, named as dollars. Nothing here knows a rate offline.
 */
export const CURRENCY_LINE =
	'Money above is in US dollars. If another currency was asked for, look up a current rate with the web tools, multiply, and say the rate and its source; for a smaller unit (such as kuruş) multiply by a further 100. With no rate to be had, give the dollars and say they are dollars. Never guess a rate.'

/** The text the model reads. Plain lines, money first, never a bare 0 for an unknown price. */
export function renderSessionCost(reading: SessionCostReading): string {
	if (!reading.hasCalls) {
		return 'No usage is available in the saved conversation record yet.'
	}
	const lines: string[] = []
	const { cost } = reading
	if (cost.unpricedTokens > 0 && cost.totalCost === 0 && cost.includedTokens === undefined) {
		lines.push(
			`This conversation so far: price not known. ${describeMoney(cost)}. Do not report this as free or as 0; say the price for this model is not known and give the token counts instead.`,
		)
	} else {
		lines.push(`This conversation so far: ${describeMoney(cost)}.`)
		if (cost.unpricedTokens > 0) {
			lines.push(
				`${fmt(cost.unpricedTokens)} tokens have no known rate, so the real cost is higher than this.`,
			)
		}
	}
	const source = sourceOf(reading)
	if (source) lines.push(source)
	if (reading.lastTurn) {
		const { cost: last } = reading.lastTurn
		lines.push(
			last.unpricedTokens > 0 && last.totalCost === 0 && last.includedTokens === undefined
				? `Last completed turn: price not known (${fmt(last.unpricedTokens)} tokens at no known rate).`
				: `Last completed turn: ${describeMoney(last)}.`,
		)
	}
	lines.push(
		`Tokens: ${fmt(reading.tokens)} in total, of which ${fmt(reading.cachedTokens)} read from the cache and ${fmt(reading.outputTokens)} generated.`,
	)
	lines.push(CURRENCY_LINE)
	lines.push(
		'Calls still to come in this turn, including the reply that quotes these figures, are not counted yet: give the figure as the cost so far, not as the final total.',
	)
	if (reading.agents) {
		lines.push(
			`Included: ${fmt(reading.agents.conversations)} sub-agent conversation${reading.agents.conversations === 1 ? '' : 's'}, ${fmt(reading.agents.tokens)} tokens, ${describeMoney(reading.agents.cost)}.`,
		)
	}
	lines.push(
		reading.agents
			? 'Not included: side requests such as the conversation title. The provider’s dashboard has the account total.'
			: 'Not included: side requests such as the conversation title, and the work of sub-agents (none has logged a call here). The provider’s dashboard has the account total.',
	)
	return lines.join('\n')
}

/**
 * The tool. `resolveLog` names the conversation of the turn that called it,
 * as the conversation-search tools do, so a tool call can only read its own.
 */
export function buildSessionCostTool(
	resolveLog: (context: ToolContext) => SessionLogBytes | string,
): ToolDefinition {
	return defineTool({
		name: SESSION_COST_TOOL,
		discoveryHint: 'Answers what this conversation has cost: money spent, last turn, token totals',
		description:
			'Answers questions about what this conversation has cost: money spent so far and in the last completed turn, with where the figure comes from, plus token totals. Money is in US dollars; for another currency convert with a current rate looked up on the web, and say the rate. Use it for any question about cost, price, spend or usage of this conversation. Takes no arguments.',
		inputSchema: mcpJsonSchemaToZod({
			type: 'object',
			properties: {},
			additionalProperties: false,
		}),
		category: 'custom',
		permissions: [],
		readOnly: true,
		destructive: false,
		concurrencySafe: true,
		async execute(_input, context) {
			try {
				const target = resolveLog(context)
				const reading =
					typeof target === 'string'
						? await readSessionTreeCost(target)
						: await readSessionCost(target)
				return { success: true, output: renderSessionCost(reading) }
			} catch {
				return {
					success: false,
					output: '',
					error: 'The cost of this conversation could not be read just now.',
				}
			}
		},
	})
}
