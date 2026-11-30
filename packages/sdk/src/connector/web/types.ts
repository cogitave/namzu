/**
 * Reaching the web, as a seam rather than as a bundled vendor.
 *
 * Two providers, and they are separated on purpose. **Fetching a URL is a
 * capability this kernel can implement**: the rules are about the network
 * and the same everywhere, so a wrong answer is a defect rather than a
 * preference. **Searching is not.** Every search backend has its own
 * account, its own terms, its own result shape and its own opinion about
 * what a result even is, and picking one here would make that choice for
 * every consumer while adding a dependency nobody asked for.
 *
 * So `WebFetchProvider` ships with a guarded implementation and
 * `WebSearchProvider` ships with none. A host that wants search brings one.
 * That asymmetry is the design, not an omission — see
 * `GuardedFetchProvider` for what "guarded" is doing the work of.
 */

/**
 * What a fetch does with a redirect.
 *
 * `follow` (the default) follows each hop after checking it. `same-host`
 * follows only a hop that stays on the same site (same scheme and port,
 * same host up to a leading `www.`, no credentials) and hands any other back
 * unfollowed in {@link WebFetchResult.redirect}, so the caller decides whether
 * to go there: a page that moved to another host is not the page that was
 * asked for.
 */
export type WebFetchRedirectPolicy = 'follow' | 'same-host'

export interface WebFetchRequest {
	readonly url: string
	/** Extra headers. The provider may refuse or strip some; see the guard. */
	readonly headers?: Readonly<Record<string, string>>
	readonly signal?: AbortSignal
	/** Defaults to `follow`. A provider that does not know `same-host` follows. */
	readonly redirects?: WebFetchRedirectPolicy
}

export interface WebFetchResult {
	readonly url: string
	readonly status: number
	readonly contentType?: string
	readonly body: string
	/**
	 * Whether the body was cut off at the size cap.
	 *
	 * Reported, never silent. A truncated page that reads as complete is a
	 * model concluding something from a document whose second half it never
	 * saw — the same rule the tool-output cap and the background job buffer
	 * already follow.
	 */
	readonly truncated: boolean
	/** Every URL in the redirect chain, in order, including the final one. */
	readonly redirects: readonly string[]
	/**
	 * A redirect that was not followed (see {@link WebFetchRedirectPolicy}).
	 * `url` is where the server pointed, already checked against the same
	 * rules as any fetch, and `body` is empty.
	 */
	readonly redirect?: { readonly url: string; readonly status: number }
}

/** Why a fetch was refused before it left the process. */
export type WebFetchRefusalReason =
	| 'scheme'
	| 'private-address'
	| 'redirect-limit'
	| 'redirect-target'
	| 'blocked-host'

export class WebFetchRefusedError extends Error {
	readonly details: { url: string; reason: WebFetchRefusalReason }

	constructor(message: string, details: { url: string; reason: WebFetchRefusalReason }) {
		super(message)
		this.name = 'WebFetchRefusedError'
		this.details = details
	}
}

export interface WebFetchProvider {
	fetch(request: WebFetchRequest): Promise<WebFetchResult>
}

/** One question about one page, for a model to answer. */
export interface WebExtractRequest {
	readonly url: string
	/** What the caller wants from the page. */
	readonly prompt: string
	/** The page as markdown (or its raw text), already cut to the size a model should read. */
	readonly content: string
	/** The system instruction to run `body` under. */
	readonly instruction: string
	/** The user message: the page and the question, built by the tool. */
	readonly body: string
	readonly signal?: AbortSignal
	readonly sessionId: string
	readonly turnId: string
}

/**
 * Answers a prompt from a page with a small model.
 *
 * Supplied by the host: this kernel runs no model of its own here. Resolves
 * the answer, or `undefined` / rejects when it cannot; `web_fetch` then
 * returns the page itself, as it did before there was an extractor.
 */
export interface WebContentExtractor {
	extract(request: WebExtractRequest): Promise<string | undefined>
}

export interface WebSearchRequest {
	readonly query: string
	readonly limit?: number
	/**
	 * Only results from these domains (a domain also covers its subdomains).
	 * `web_search` filters the hits itself as well, so a backend that cannot
	 * filter may ignore this; one that can saves a round of over-fetching.
	 */
	readonly allowedDomains?: readonly string[]
	/** Never results from these domains (a domain also covers its subdomains). Same contract as `allowedDomains`. */
	readonly blockedDomains?: readonly string[]
	readonly signal?: AbortSignal
}

export interface WebSearchHit {
	readonly title: string
	readonly url: string
	/**
	 * The backend's own excerpt, when it has one.
	 *
	 * Not synthesised here. A snippet this kernel wrote would be a claim
	 * about a page nobody fetched, and a model citing it would be citing us.
	 */
	readonly snippet?: string
}

export interface WebSearchResult {
	readonly query: string
	readonly hits: readonly WebSearchHit[]
}

/**
 * Search, which this kernel does NOT implement.
 *
 * Declared so the tool surface and the wiring can exist without a vendor,
 * and so a host's backend has a shape to satisfy rather than a convention
 * to guess at. There is deliberately no default: a search provider means an
 * account, terms of service, and a result shape, and choosing one here
 * would choose it for every consumer.
 */
export interface WebSearchProvider {
	search(request: WebSearchRequest): Promise<WebSearchResult>
}
