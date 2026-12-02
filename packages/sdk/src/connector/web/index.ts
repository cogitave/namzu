// Reaching the web, as a seam. Fetching is implemented here because its
// rules are about the network and the same everywhere; searching is not,
// and ships with no vendor. See `types.ts` for why that asymmetry is the
// design rather than an omission.
export {
	GuardedFetchProvider,
	checkedAddresses,
	isPrivateAddress,
	pinnedFetch,
	pinnedLookup,
	privateAddressProblem,
	proxyConfigured,
} from './guarded-fetch.js'
export type { AddressCheckOptions, GuardedFetchConfig, PinnedRequest } from './guarded-fetch.js'
export { WebFetchRefusedError } from './types.js'
export type {
	WebContentExtractor,
	WebExtractRequest,
	WebFetchProvider,
	WebFetchRedirectPolicy,
	WebFetchRefusalReason,
	WebFetchRequest,
	WebFetchResult,
	WebSearchHit,
	WebSearchProvider,
	WebSearchRequest,
	WebSearchResult,
} from './types.js'
