import { ZERO_COST } from '../constants/limits.js'
import type { CostInfo, TokenUsage } from '../types/common/index.js'

/**
 * What a driver's cache tokens cost, and what they mean.
 *
 * `promptIncludesCacheReads` is a property of the DRIVER, not of the model, and
 * it is why this is a nested object rather than two more rate fields. The
 * drivers in this repository disagree about it: two report `promptTokens`
 * excluding cache reads and charge them on top, one reports `promptTokens`
 * already containing them. Applying a read rate without knowing which one you
 * have is wrong by the entire cache volume, in a direction that changes with
 * whoever served the turn — so the fact travels with the rates and is never
 * inferred.
 */
export interface CacheRates {
	/**
	 * `true`: `usage.cachedTokens` is a SUBSET of `usage.promptTokens`, so the
	 * billable input is the difference.
	 * `false`: they are additional to it.
	 */
	readonly promptIncludesCacheReads: boolean
	readonly readCostPer1M: number
	/**
	 * Absent when the driver never reports a cache write. Tokens that arrive
	 * anyway are counted as unpriced rather than charged at some neighbouring
	 * rate, so a driver that starts reporting them surfaces as a gap instead of
	 * a quietly wrong total.
	 */
	readonly writeCostPer1M?: number
	/**
	 * What a write costs when the entry was asked to live for one hour
	 * (`TokenUsage.cacheWriteTtlTokens.oneHour`, or `cacheTtlMs` of one hour
	 * when the vendor gives no split). Absent means the vendor has no separate
	 * price and every write is charged at {@link CacheRates.writeCostPer1M}.
	 */
	readonly writeCostPer1MOneHour?: number
}

export interface LongContextRates {
	/** A prompt of more than this many tokens is priced at the rates below. */
	readonly aboveInputTokens: number
	readonly inputCostPer1M: number
	readonly outputCostPer1M: number
	readonly cacheReadCostPer1M: number
	/** Falls back to the base cache-write rate when omitted. */
	readonly cacheWriteCostPer1M?: number
	/** Falls back to the base one-hour cache-write rate when omitted. */
	readonly cacheWriteCostPer1MOneHour?: number
	/** Published fast-mode multiplier for this tier. */
	readonly fastMultiplier?: number
}

export interface ModelPricing {
	inputCostPer1M: number
	outputCostPer1M: number
	/**
	 * Absent means the caller declared a two-rate card and gets a two-rate
	 * answer: prompt and completion tokens are priced, and cache tokens are
	 * left inside whichever of those the driver already counted them in. That
	 * is the host-supplied case and it is a declaration, not a guess on our
	 * part. The catalogue always supplies this.
	 */
	cache?: CacheRates
	/**
	 * The vendor's published multiple of every rate on this card for a request
	 * served in fast mode (`TokenUsage.speed === 'fast'`; it does not apply to `'ultrafast'`). Absent means there is
	 * no published fast price: fast usage is then counted as unpriced, never
	 * charged at the standard rate, which would under-report it.
	 */
	fastMultiplier?: number
	/**
	 * A higher rate card the vendor applies to the whole of any request whose
	 * prompt is longer than `aboveInputTokens`, including cache reads and
	 * writes. Absent means one rate card at every length.
	 */
	longContext?: LongContextRates
	/**
	 * The vendor's multiple of every rate on this card when the call ran with
	 * US-only inference (`TokenUsage.inferenceGeo === 'us'`). Absent means no
	 * published surcharge for this model.
	 */
	usMultiplier?: number
	/**
	 * What the vendor charges per 1,000 hosted web searches
	 * (`TokenUsage.webSearchRequests`). Absent means no published search price:
	 * searches are then not part of the total, as before this field existed.
	 */
	webSearchCostPer1000?: number
}

export { ZERO_COST }

interface Priced {
	readonly cost: number
	/** What the cache reads saved against paying the full input rate. */
	readonly cacheDiscount: number
	/** Tokens this rate card had no rate for. */
	readonly unpriced: number
}

function priceUsage(usage: TokenUsage, pricing: ModelPricing): Priced {
	const tokens = priceTokens(usage, pricing)
	const searches = usage.webSearchRequests ?? 0
	if (searches === 0 || pricing.webSearchCostPer1000 === undefined) return tokens
	// Per request, so no speed or tier multiple applies to it.
	return {
		...tokens,
		cost: tokens.cost + (searches / 1000) * pricing.webSearchCostPer1000,
	}
}

/**
 * Tiers with a published per-token price (anything but `priority`, `batch`,
 * `flex` and `scale`; a compatible endpoint may report `default` or `auto`).
 * The vendor lists none for `priority` (a capacity commitment), `batch` (a
 * different endpoint), `flex` or `scale`, so tokens served on one are
 * unpriced rather than charged at the standard rate.
 */
function isStandardTier(tier: string | undefined): boolean {
	return tier !== 'priority' && tier !== 'batch' && tier !== 'flex' && tier !== 'scale'
}

function priceTokens(usage: TokenUsage, pricing: ModelPricing): Priced {
	if (!isStandardTier(usage.serviceTier)) {
		return { cost: 0, cacheDiscount: 0, unpriced: usage.totalTokens }
	}
	if (usage.speed === 'ultrafast') {
		// No published per-token price: counted as unpriced, never at the standard rate.
		return { cost: 0, cacheDiscount: 0, unpriced: usage.totalTokens }
	}
	if (usage.speed === 'fast') {
		const multiplier = usesLongContext(usage, pricing)
			? pricing.longContext?.fastMultiplier
			: pricing.fastMultiplier
		if (multiplier === undefined) {
			return { cost: 0, cacheDiscount: 0, unpriced: usage.totalTokens }
		}
		const standard = priceStandard({ ...usage, speed: undefined }, pricing)
		return {
			cost: standard.cost * multiplier,
			cacheDiscount: standard.cacheDiscount * multiplier,
			unpriced: standard.unpriced,
		}
	}
	return priceStandard(usage, pricing)
}

function countPromptTokens(usage: TokenUsage, cache: CacheRates | undefined): number {
	if (usage.cacheTokensInPrompt !== undefined) return usage.promptTokens
	return (
		usage.fullPromptTokens ??
		usage.promptTokens +
			(cache?.promptIncludesCacheReads === false ? usage.cachedTokens : 0) +
			usage.cacheWriteTokens
	)
}

/** Cache-write tokens split into the one-hour entry and the rest. */
function splitWrites(usage: TokenUsage): { oneHour: number; rest: number } {
	const total = usage.cacheWriteTokens
	const split = usage.cacheWriteTtlTokens
	if (split !== undefined) {
		const oneHour = Math.min(Math.max(split.oneHour ?? 0, 0), total)
		return { oneHour, rest: total - oneHour }
	}
	return usage.cacheTtlMs === 3_600_000 ? { oneHour: total, rest: 0 } : { oneHour: 0, rest: total }
}

function priceStandard(usage: TokenUsage, basePricing: ModelPricing): Priced {
	const priced = priceStandardTokens(usage, basePricing)
	const us = basePricing.usMultiplier
	if (us === undefined || usage.inferenceGeo !== 'us') return priced
	return {
		cost: priced.cost * us,
		cacheDiscount: priced.cacheDiscount * us,
		unpriced: priced.unpriced,
	}
}

function usesLongContext(usage: TokenUsage, pricing: ModelPricing): boolean {
	return (
		pricing.longContext !== undefined &&
		countPromptTokens(usage, pricing.cache) > pricing.longContext.aboveInputTokens
	)
}

function priceStandardTokens(usage: TokenUsage, basePricing: ModelPricing): Priced {
	const tier = basePricing.longContext
	const pricing: ModelPricing =
		tier && usesLongContext(usage, basePricing)
			? {
					...basePricing,
					inputCostPer1M: tier.inputCostPer1M,
					outputCostPer1M: tier.outputCostPer1M,
					...(basePricing.cache
						? {
								cache: {
									...basePricing.cache,
									readCostPer1M: tier.cacheReadCostPer1M,
									writeCostPer1M: tier.cacheWriteCostPer1M ?? basePricing.cache.writeCostPer1M,
									writeCostPer1MOneHour:
										tier.cacheWriteCostPer1MOneHour ?? basePricing.cache.writeCostPer1MOneHour,
								},
							}
						: {}),
				}
			: basePricing
	const perMillion = (tokens: number, rate: number) => (tokens / 1_000_000) * rate

	const cache = pricing.cache
	if (cache === undefined) {
		return {
			cost:
				perMillion(usage.promptTokens, pricing.inputCostPer1M) +
				perMillion(usage.completionTokens, pricing.outputCostPer1M),
			cacheDiscount: 0,
			unpriced: 0,
		}
	}

	// Never negative: a driver that reports more cached tokens than prompt
	// tokens is contradicting itself, and clamping keeps that from turning into
	// a credit on the bill.
	const cacheInPrompt =
		usage.cacheTokensInPrompt ?? (cache.promptIncludesCacheReads ? usage.cachedTokens : 0)
	const billableInput = Math.max(0, usage.promptTokens - cacheInPrompt)

	const writesRated = cache.writeCostPer1M !== undefined
	const writes = splitWrites(usage)
	const writeCost = writesRated
		? perMillion(writes.rest, cache.writeCostPer1M as number) +
			perMillion(writes.oneHour, cache.writeCostPer1MOneHour ?? (cache.writeCostPer1M as number))
		: 0

	return {
		cost:
			perMillion(billableInput, pricing.inputCostPer1M) +
			perMillion(usage.completionTokens, pricing.outputCostPer1M) +
			perMillion(usage.cachedTokens, cache.readCostPer1M) +
			writeCost,
		// Reported, not subtracted. The saving is already inside `cost` — the
		// reads were charged at the read rate rather than the input rate — so
		// taking it off again would double-count it. This field was previously
		// declared, defaulted to zero at both call sites, and passed by nobody;
		// it now carries the one quantity it was always named for.
		cacheDiscount: perMillion(usage.cachedTokens, pricing.inputCostPer1M - cache.readCostPer1M),
		unpriced: writesRated ? 0 : usage.cacheWriteTokens,
	}
}

export function calculateCost(usage: TokenUsage, pricing: ModelPricing): CostInfo {
	if (usage.billingRoute === 'subscription')
		return { ...ZERO_COST, includedTokens: usage.totalTokens }
	const priced = priceUsage(usage, pricing)
	return {
		inputCostPer1M: pricing.inputCostPer1M,
		outputCostPer1M: pricing.outputCostPer1M,
		totalCost: priced.cost,
		cacheDiscount: priced.cacheDiscount,
		unpricedTokens: priced.unpriced,
	}
}

/**
 * Whether `current` is a total nothing has been added to yet.
 *
 * All three conditions, not one. A turn whose only turn so far was unpriced has
 * a zero total and no rate fields too, and adopting the next turn's rate card
 * as though it described the whole total would be exactly the wrong claim.
 *
 * This predicate is only sound while every writer of a `CostInfo` goes through
 * this module or states the truth in its vocabulary. A writer that put
 * `ZERO_COST` beside a real, non-zero `tokenUsage` would be byte-identical to a
 * fresh total, and a resumed turn would adopt its next rate card as covering
 * spend that happened before the resume. Spend whose price is unknown is
 * recorded as unpriced instead, which is both true and, usefully, not
 * fresh-shaped.
 */
function isFresh(current: CostInfo): boolean {
	return (
		current.totalCost === 0 &&
		current.unpricedTokens === 0 &&
		current.includedTokens === undefined &&
		current.inputCostPer1M === undefined &&
		current.outputCostPer1M === undefined
	)
}

/**
 * The rate fields that honestly describe `current + pricing`.
 *
 * Kept when one card still covers the whole total; dropped when it does not.
 * Dropping rather than overwriting is the change: the previous version wrote
 * the incoming card over whatever was there, so a turn that swapped models
 * reported the last card applied as though it had priced every token.
 *
 * Equal-but-distinct cards are treated as one, deliberately. Two models at the
 * same published rate produce a total that a single rate card DOES describe,
 * which is the only claim these two fields make — they name a rate, not a
 * model, and `Turn.steps[].servedBy` carries which model served each turn.
 */
function ratesFor(
	current: CostInfo,
	pricing: ModelPricing,
): Pick<CostInfo, 'inputCostPer1M' | 'outputCostPer1M'> {
	const incoming = {
		inputCostPer1M: pricing.inputCostPer1M,
		outputCostPer1M: pricing.outputCostPer1M,
	}
	if (isFresh(current)) return incoming
	if (
		current.inputCostPer1M === pricing.inputCostPer1M &&
		current.outputCostPer1M === pricing.outputCostPer1M
	) {
		return incoming
	}
	return {}
}

export function accumulateCost(
	current: CostInfo,
	additionalUsage: TokenUsage,
	pricing: ModelPricing,
): CostInfo {
	if (additionalUsage.billingRoute === 'subscription') {
		return {
			totalCost: current.totalCost,
			cacheDiscount: current.cacheDiscount,
			unpricedTokens: current.unpricedTokens,
			includedTokens: (current.includedTokens ?? 0) + additionalUsage.totalTokens,
		}
	}
	const priced = priceUsage(additionalUsage, pricing)
	const rates = priced.unpriced > 0 ? {} : ratesFor(current, pricing)
	return {
		...rates,
		totalCost: current.totalCost + priced.cost,
		...includedUsage(current),
		cacheDiscount: current.cacheDiscount + priced.cacheDiscount,
		unpricedTokens: current.unpricedTokens + priced.unpriced,
	}
}

/**
 * Record tokens that were consumed at a rate nobody has.
 *
 * The alternative was to add nothing and leave the total alone, which is how
 * every turn came to report `$0.00` for work that cost real money. Counting the
 * tokens instead makes the gap a fact the caller can read and the budget guard
 * can refuse on, rather than an absence that looks like an answer.
 *
 * The rate fields go, if they were there: a total that omits part of a turn is
 * not described by any single card.
 */
export function accumulateUnpricedCost(current: CostInfo, additionalUsage: TokenUsage): CostInfo {
	return {
		totalCost: current.totalCost,
		cacheDiscount: current.cacheDiscount,
		unpricedTokens: current.unpricedTokens + additionalUsage.totalTokens,
		...includedUsage(current),
	}
}

/**
 * Record a call whose cost the provider reported.
 *
 * The vendor's figure is what the account was charged, so it wins over a rate
 * card: a card is an estimate of one model at one list price, while the report
 * already includes the route that served the call, the cache discount and any
 * tier. The rate fields go, as for unpriced tokens: no single card describes
 * a total that holds a reported figure.
 */
export function accumulateReportedCost(current: CostInfo, reportedCostUsd: number): CostInfo {
	return {
		totalCost: current.totalCost + reportedCostUsd,
		...includedUsage(current),
		cacheDiscount: current.cacheDiscount,
		unpricedTokens: current.unpricedTokens,
	}
}

function includedUsage(cost: CostInfo): Pick<CostInfo, 'includedTokens'> {
	return cost.includedTokens === undefined ? {} : { includedTokens: cost.includedTokens }
}

/** Whether a usage frame carries a usable vendor-reported cost. */
export function hasReportedCost(
	usage: TokenUsage,
): usage is TokenUsage & { reportedCostUsd: number } {
	return Number.isFinite(usage.reportedCostUsd) && (usage.reportedCostUsd as number) >= 0
}

/**
 * Round half up on the decimal digits, not on the binary float:
 * `(0.995).toFixed(2)` is `'0.99'` because 0.995 is stored as 0.99499999...
 * The tiny relative nudge brings a value that is a decimal tie in the vendor's
 * rate card back onto it.
 */
function roundDecimal(usd: number, digits: number): string {
	const scale = 10 ** digits
	return (Math.round(usd * scale * (1 + Number.EPSILON * 8)) / scale).toFixed(digits)
}

export function formatCost(usd: number): string {
	if (usd === 0) return '$0.00'
	if (usd > 0 && usd < 0.0001) return '<$0.0001'
	if (usd < 0.01) return `$${roundDecimal(usd, 4)}`
	return `$${roundDecimal(usd, 2)}`
}

/**
 * How a total should be shown, given what is and is not known about it.
 *
 * Exists so that no surface has to re-derive the free/unknown distinction from
 * two fields and get it subtly wrong. `@namzu/cli` printed
 * `'$0.0000 (this provider reported no price)'` for every turn, because every
 * run was unpriced; now the two cases really are different and the string has
 * to follow.
 */
export function describeCost(cost: CostInfo): string {
	if (cost.includedTokens !== undefined) {
		const plan = `included in your plan (${cost.includedTokens.toLocaleString('en-US')} tokens)`
		const { includedTokens: _included, ...metered } = cost
		return cost.totalCost === 0 && cost.unpricedTokens === 0
			? plan
			: `${describeCost(metered)} + ${plan}`
	}
	if (cost.unpricedTokens === 0) return formatCost(cost.totalCost)
	if (cost.totalCost === 0) {
		return `unknown (${cost.unpricedTokens} tokens at no known rate)`
	}
	return `at least ${formatCost(cost.totalCost)} (${cost.unpricedTokens} tokens at no known rate)`
}
