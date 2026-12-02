import { randomUUID } from 'node:crypto'

import { getTraceContextHeaders } from '../../telemetry/runtime-accessors.js'
import type {
	MCPClientCapabilities,
	MCPClientConfig,
	MCPClientState,
	MCPConnectionStatus,
	MCPContentBlock,
	MCPDiscoverResult,
	MCPElicitationRequest,
	MCPElicitationResult,
	MCPEraCache,
	MCPEventListener,
	MCPInitializeResult,
	MCPJsonRpcMessage,
	MCPLifecycleEvent,
	MCPProgressUpdate,
	MCPPromptDefinition,
	MCPPromptMessage,
	MCPRequestOptions,
	MCPResource,
	MCPResourceTemplate,
	MCPRoot,
	MCPServerCapabilities,
	MCPToolDefinition,
	MCPToolResult,
	MCPTransport,
	MCPTransportUnion,
	McpEra,
	McpLegacyVersion,
	McpModernVersion,
} from '../../types/connector/index.js'
import type { MCPClientId } from '../../types/ids/index.js'
import { toErrorMessage } from '../../utils/error.js'
import { generateMCPClientId } from '../../utils/id.js'
import type { LogAttributes } from '../../utils/log/index.js'
import { SCOPE_ATTRIBUTE } from '../../utils/log/types.js'
import { type Logger, resolveLogger } from '../../utils/logger.js'
import {
	MAX_TIMER_DELAY_MS as MAX_MCP_TIMER_DELAY_MS,
	validateConnectorTimeoutMs,
} from '../http-operation.js'
import { buildEnvelope, decodeResult } from './envelope.js'
import {
	type McpEraProbeAnswer,
	type McpEraResolution,
	classifyModernHttpFailure,
	createMcpEraCache,
	defaultMcpEraCache,
	mcpEraCacheKey,
	resolveMcpEra,
	serverInfoFromDiscover,
} from './era.js'
import {
	MCPHttpStatusError,
	MCPInputRequiredError,
	isHeaderMismatchError,
	protocolErrorFromReply,
} from './errors.js'
import { HttpSseTransport } from './http-sse.js'
import { MCP_SKILLS_EXTENSION } from './skills.js'
import { StdioTransport } from './stdio.js'
import { MCPSubscriptionResponseError, StreamableHttpTransport } from './streamable-http.js'
import {
	type MCPTaskState,
	MCP_TASKS_EXTENSION,
	decodeTaskState,
	isCreateTaskResult,
	taskPollDelayMs,
} from './tasks.js'
import { type McpParamHeaderBinding, validateMcpHeaderAnnotations } from './x-mcp-header.js'

import {
	DEFAULT_MCP_ERA_PROBE_TIMEOUT_MS,
	DEFAULT_MCP_REQUEST_TIMEOUT_MS,
	DEFAULT_MCP_TOTAL_TIMEOUT_FACTOR,
	JSON_RPC_INVALID_PARAMS,
	JSON_RPC_METHOD_NOT_FOUND,
	MCP_DISCOVER_METHOD,
	MCP_LEGACY_VERSIONS,
	MCP_METHOD_HEADER,
	MCP_NAME_HEADER,
	MCP_PROTOCOL_VERSION_HEADER,
	MCP_SUPPORTED_PROTOCOL_VERSIONS,
} from '../../constants/mcp/index.js'
import { NAMZU } from '../../constants/telemetry/index.js'
import { VERSION } from '../../version.js'

/** Runaway guard for a server whose cursor never ends. */
const MAX_LIST_PAGES = 100

/** A cancellation notification must never become the next unbounded wait. */
const CANCEL_NOTIFICATION_TIMEOUT_MS = 1_000
const MAX_PROGRESS_MESSAGE_BYTES = 512
const ANSI_CSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, 'g')
/** A bound on remembered pages and reads; the oldest goes first. */
const MAX_CACHE_ENTRIES = 256
/** The longest a result is kept whatever `ttlMs` says: the hint is the server's, but a server with no change notifications must not pin an entry for the life of the connection. */
const MAX_CACHE_TTL_MS = 60 * 60 * 1_000
const SUBSCRIPTION_ID_META_KEY = 'io.modelcontextprotocol/subscriptionId'
const SUBSCRIPTION_RETRY_MAX_MS = 30_000
/** Auth may refresh; timeouts, conflicts and rate limits can clear without reconnecting. */
const RETRYABLE_SUBSCRIPTION_CLIENT_STATUSES = new Set([401, 403, 408, 409, 425, 429])

type ListChangeFilter = {
	toolsListChanged?: true
	promptsListChanged?: true
	resourcesListChanged?: true
	/** The resources whose `notifications/resources/updated` this stream asks for. */
	resourceSubscriptions?: string[]
}

/** The three boolean kinds, which are the ones a list-changed notification maps to. */
type ListChangeKind = 'toolsListChanged' | 'promptsListChanged' | 'resourcesListChanged'

interface CachedResult {
	readonly value: unknown
	readonly expiresAt: number
	/** Who the result was fetched for; a `private` result is served only to the same one. */
	readonly scope: 'public' | { readonly authorization: string }
}

/** Methods whose results carry `ttlMs` and `cacheScope`. */
const CACHEABLE_METHODS = new Set([
	'tools/list',
	'prompts/list',
	'resources/list',
	'resources/templates/list',
	'resources/read',
])

/** The cached methods a change notification makes stale. */
const INVALIDATED_BY: Readonly<Record<string, readonly string[]>> = {
	'notifications/tools/list_changed': ['tools/list'],
	'notifications/prompts/list_changed': ['prompts/list'],
	'notifications/resources/list_changed': ['resources/list', 'resources/templates/list'],
	'notifications/resources/updated': ['resources/read'],
}

interface ModernSubscription {
	readonly id: number
	readonly requested: ListChangeFilter
	readonly controller: AbortController
	readonly ackTimer: ReturnType<typeof setTimeout>
	acknowledged?: ListChangeFilter
}

const SUBSCRIPTION_NOTIFICATIONS = {
	'notifications/tools/list_changed': 'toolsListChanged',
	'notifications/prompts/list_changed': 'promptsListChanged',
	'notifications/resources/list_changed': 'resourcesListChanged',
} as const

function subscriptionFilter(
	capabilities: MCPServerCapabilities | undefined,
	resources: ReadonlySet<string> = new Set(),
): ListChangeFilter {
	return {
		...(capabilities?.resources?.subscribe === true && resources.size > 0
			? { resourceSubscriptions: [...resources] }
			: {}),
		...(capabilities?.tools?.listChanged === true ? { toolsListChanged: true as const } : {}),
		...(capabilities?.prompts?.listChanged === true ? { promptsListChanged: true as const } : {}),
		...(capabilities?.resources?.listChanged === true
			? { resourcesListChanged: true as const }
			: {}),
	}
}

function acknowledgedFilter(
	value: unknown,
	requested: ListChangeFilter,
): ListChangeFilter | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
	const record = value as Record<string, unknown>
	const acknowledged: ListChangeFilter = {}
	for (const [key, entry] of Object.entries(record)) {
		if (!Object.hasOwn(requested, key)) return undefined
		if (key === 'resourceSubscriptions') {
			// The honored subset of the URIs asked for; anything else is a
			// server claiming a subscription nobody opened.
			const asked = requested.resourceSubscriptions ?? []
			if (
				!Array.isArray(entry) ||
				entry.some((uri) => typeof uri !== 'string' || !asked.includes(uri))
			) {
				return undefined
			}
			acknowledged.resourceSubscriptions = [...(entry as string[])]
			continue
		}
		if (entry !== true && entry !== false) return undefined
		if (entry === true) (acknowledged as Record<string, true>)[key] = true
	}
	return acknowledged
}

/** A rejected listen request with the same inputs cannot heal by repeating it. */
function isPermanentSubscriptionFailure(error: unknown, requestId: number): boolean {
	if (!(error instanceof MCPHttpStatusError || error instanceof MCPSubscriptionResponseError))
		return false
	try {
		const reply = JSON.parse(error.bodyText) as MCPJsonRpcMessage
		if (
			reply?.jsonrpc === '2.0' &&
			reply.id === requestId &&
			reply.method === undefined &&
			reply.error?.code === JSON_RPC_METHOD_NOT_FOUND
		) {
			return true
		}
	} catch {
		// Only a failed HTTP status can determine policy without a JSON-RPC reply.
	}
	return (
		error instanceof MCPHttpStatusError &&
		error.status >= 400 &&
		error.status < 500 &&
		!RETRYABLE_SUBSCRIPTION_CLIENT_STATUSES.has(error.status)
	)
}

/**
 * Tools in a fixed order, by name (code points, not locale), a tie keeping
 * the order the server sent.
 *
 * The tool list is part of the prompt a model is given, and a provider's
 * prompt cache only holds while the prompt is byte for byte the same. The
 * 2026-07-28 revision asks servers to list tools deterministically for that
 * reason (a SHOULD); an older server, or one that lists from a hash map, can
 * answer in a different order each time. Sorting here makes the order a
 * property of this client, whatever the server did.
 */
function sortedByName(tools: MCPToolDefinition[]): MCPToolDefinition[] {
	return tools
		.map((tool, index) => ({ tool, index }))
		.sort((a, b) => {
			const x = typeof a.tool?.name === 'string' ? a.tool.name : ''
			const y = typeof b.tool?.name === 'string' ? b.tool.name : ''
			return x < y ? -1 : x > y ? 1 : a.index - b.index
		})
		.map(({ tool }) => tool)
}

/** What a malformed tool-list entry was, for the warning that names it. */
function describeToolEntry(entry: unknown): string {
	if (entry === null) return 'null'
	if (Array.isArray(entry)) return 'array'
	return typeof entry
}

const NAMZU_CLIENT_INFO = { name: 'namzu-sdk', version: VERSION }

/** Keep server-authored status text safe and small before it reaches a host UI. */
function progressMessage(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined
	const plain = value
		.slice(0, MAX_PROGRESS_MESSAGE_BYTES * 4)
		.replace(ANSI_CSI_PATTERN, '')
		.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, ' ')
		.trim()
	if (!plain) return undefined
	let bounded = ''
	let bytes = 0
	for (const character of plain) {
		const length = Buffer.byteLength(character, 'utf8')
		if (bytes + length > MAX_PROGRESS_MESSAGE_BYTES) break
		bounded += character
		bytes += length
	}
	return bounded
}

/**
 * The three header names the protocol owns, lower-cased for matching.
 *
 * Protected regardless of what era the connection resolved to, and
 * regardless of whether {@link buildEnvelope} put any headers of its own on
 * THIS request. A legacy era older than `2025-06-18` sends none of its
 * own — `buildEnvelope` returns `{ headers: {} }` for it, same as an
 * unresolved era — so deriving the protected set from the era's own header
 * keys (as this used to) protected nothing there: a caller could set
 * `Mcp-Method` on a 2024-11-05 or 2025-03-26 session and it reached the
 * wire unchanged. `Mcp-Method` and `Mcp-Name` are modern-only headers
 * {@link buildEnvelope} never writes on ANY legacy connection, so that gap
 * existed on every legacy era, not only the two oldest ones. The set below
 * is fixed and total precisely so "does this era currently emit the
 * header" never again decides whether a caller can forge it.
 */
const CANONICAL_MCP_REQUEST_HEADERS = new Set(
	[MCP_PROTOCOL_VERSION_HEADER, MCP_METHOD_HEADER, MCP_NAME_HEADER].map((name) =>
		name.toLowerCase(),
	),
)

/**
 * Did the peer answer `-32020` (`HeaderMismatch`)?
 *
 * Two shapes, because a conforming server sends this one BOTH ways. The spec
 * has it arrive as `400 Bad Request` carrying the JSON-RPC error in the
 * response body, which this transport surfaces as an `MCPHttpStatusError`
 * and never as a reply; a server that answers `200` with a JSON-RPC error
 * frame produces the ordinary `MCPProtocolError` instead. Recognising only
 * the second would leave the recovery dead on exactly the path the spec
 * describes.
 */
function isHeaderMismatch(error: unknown): boolean {
	if (isHeaderMismatchError(error)) return true
	if (!(error instanceof MCPHttpStatusError)) return false
	const verdict = classifyModernHttpFailure(error.status, error.bodyText)
	return verdict.kind === 'modern' && isHeaderMismatchError(verdict.error)
}

/**
 * Symbol key for `MCPClient`'s retirement hook.
 *
 * A symbol rather than a method name so the hook is not part of the
 * published surface: the reconnect supervisor and the client share a module,
 * and a host has no way to name this key.
 *
 * @internal
 */
export const MCP_RETIRE_CONNECTING_ATTEMPT = Symbol('namzu.connector.mcp.retire-connecting-attempt')

export class MCPClient {
	readonly id: MCPClientId
	private transport: MCPTransport
	private status: MCPConnectionStatus = 'disconnected'
	/**
	 * Which connection attempt is the current one.
	 *
	 * `connect()` cannot be cancelled from outside, so a caller that has
	 * stopped waiting for an attempt — a reconnect window that ran out —
	 * needs a way to say that a late answer is not a connection to publish.
	 * Bumping this number retires every attempt started before it: an
	 * attempt checks it once more just before it commits, and one that lost
	 * its place rejects instead, leaving the state of whatever connection
	 * came after it untouched.
	 */
	private connectAttempt = 0
	private serverInfo?: { name: string; version?: string }
	private serverCapabilities?: MCPServerCapabilities
	private serverInstructions?: string
	private era?: McpEra
	private connectedAt?: number
	private error?: string
	private pendingRequests = new Map<
		string | number,
		{
			resolve: (value: unknown) => void
			reject: (reason: unknown) => void
			abort: (reason: unknown) => void
		}
	>()
	private nextRequestId = 1
	private progressRequests = new Map<
		string,
		{
			onProgress: (update: MCPProgressUpdate) => void
			/** Called when a progress value is accepted; re-arms the idle deadline. */
			onAccepted?: () => void
			lastProgress?: number
		}
	>()
	private notificationHandlers: Array<(method: string, params?: Record<string, unknown>) => void> =
		[]
	private lifecycleListeners: MCPEventListener[] = []
	private modernSubscription?: ModernSubscription
	private subscriptionRestartTimer?: ReturnType<typeof setTimeout>
	private subscriptionFailures = 0
	/** Pending coalesced reopen of the listen stream after the resource set changed. */
	private subscriptionFilterTimer?: ReturnType<typeof setTimeout>
	/** Task waits in progress, so a disconnect can end them. */
	private taskWaits = new Set<AbortController>()
	/** Bumped when a notification or reconnection makes cached results stale; a fetch that started earlier is not stored. */
	private cacheEpoch = 0
	/** Results the server said may be reused, by method and parameters. See {@link cachedRequest}. */
	private resultCache = new Map<string, CachedResult>()
	/** Resources the host asked to hear about, kept across reconnections. */
	private subscribedResources = new Set<string>()
	/** Best-effort protocol cancellations still belong to this connection generation. */
	private cancellationControllers = new Set<AbortController>()
	/** Elicitations waiting on the person, by the server's request id. */
	private elicitationControllers = new Map<string | number, AbortController>()
	private log: Logger
	private readonly config: MCPClientConfig
	private readonly requestTimeoutMs: number
	private readonly resetTimeoutOnProgress: boolean
	/** Total cap for a progress-extended call; meaningful only when `resetTimeoutOnProgress`. */
	private readonly maxTotalTimeoutMs: number
	private readonly eraCache: MCPEraCache
	private readonly eraCacheKey: string
	private readonly eraProbeTimeoutMs: number
	/**
	 * What each listed tool asked to mirror into `Mcp-Param-*` headers,
	 * by tool name.
	 *
	 * Rebuilt by every `listTools()` and empty until the first one: a header
	 * is only ever written from a schema this client has seen the server
	 * publish, so a stale binding cannot outlive the listing that produced
	 * it.
	 */
	private toolParamHeaders: Map<string, readonly McpParamHeaderBinding[]> = new Map()

	/**
	 * The longest a `tools/call` can legitimately take on this client, or
	 * `undefined` when it has only the fixed request deadline.
	 *
	 * Defined only with `resetTimeoutOnProgress`: the total cap. A layer that
	 * bounds the call from outside (the executor's per-tool deadline) needs it
	 * to avoid cutting a call this client would have kept alive.
	 */
	getToolCallWindowMs(): number | undefined {
		const fixed = this.config.toolCallTimeoutMs
		if (!this.resetTimeoutOnProgress) return fixed
		return fixed === undefined ? this.maxTotalTimeoutMs : Math.max(fixed, this.maxTotalTimeoutMs)
	}

	/** The deadline a request of this method holds, when nothing extends it. */
	private fixedDeadlineMs(method: string): number {
		return method === 'tools/call' && this.config.toolCallTimeoutMs !== undefined
			? this.config.toolCallTimeoutMs
			: this.requestTimeoutMs
	}

	/**
	 * Tell the server its roots changed. A no-op until connected, on a modern
	 * connection (which has no such notification) or when no `roots` were given.
	 */
	notifyRootsChanged(): void {
		if (!this.config.roots || !this.isConnected() || this.era?.kind !== 'legacy') return
		void this.notify('notifications/roots/list_changed', {}).catch((err) => {
			this.log.debug('Failed to send roots/list_changed', {
				'exception.message': toErrorMessage(err),
			})
		})
	}

	constructor(config: MCPClientConfig) {
		this.config = config
		this.requestTimeoutMs = validateConnectorTimeoutMs(
			config.requestTimeoutMs ?? DEFAULT_MCP_REQUEST_TIMEOUT_MS,
			'MCPClient requestTimeoutMs',
		)
		if (config.toolCallTimeoutMs !== undefined) {
			validateConnectorTimeoutMs(config.toolCallTimeoutMs, 'MCPClient toolCallTimeoutMs')
		}
		this.resetTimeoutOnProgress = config.resetTimeoutOnProgress === true
		const maxTotal = validateConnectorTimeoutMs(
			config.maxTotalTimeoutMs ??
				Math.min(this.requestTimeoutMs * DEFAULT_MCP_TOTAL_TIMEOUT_FACTOR, MAX_MCP_TIMER_DELAY_MS),
			'MCPClient maxTotalTimeoutMs',
		)
		if (maxTotal < this.requestTimeoutMs) {
			throw new Error(
				`MCPClient maxTotalTimeoutMs must not be below requestTimeoutMs (${this.requestTimeoutMs}); received ${maxTotal}`,
			)
		}
		this.maxTotalTimeoutMs = maxTotal
		// Never longer than one round trip's deadline: a probe IS a request,
		// and one that outlived the bound every other request is held to
		// would be a connect that hangs past its own timeout.
		this.eraProbeTimeoutMs = Math.min(
			validateConnectorTimeoutMs(
				config.eraProbeTimeoutMs ?? DEFAULT_MCP_ERA_PROBE_TIMEOUT_MS,
				'MCPClient eraProbeTimeoutMs',
			),
			this.requestTimeoutMs,
		)
		this.eraCache =
			config.eraCache ?? (config.transportFactory ? createMcpEraCache() : defaultMcpEraCache)
		this.eraCacheKey = mcpEraCacheKey(config.transport)
		this.id = config.id ?? generateMCPClientId()
		// Built BEFORE the transport, not after: `createTransport` threads
		// `this.log` into whichever transport it constructs (LOG-10), so the
		// transport's own logger has to exist by the time that call runs.
		this.log = resolveLogger(config.logger).child({
			[SCOPE_ATTRIBUTE]: 'connector/mcp',
			[NAMZU.SERVER_ID]: config.serverName,
		})
		this.transport = config.transportFactory
			? config.transportFactory()
			: this.createTransport(config.transport)
	}

	async connect(): Promise<MCPInitializeResult> {
		if (this.status === 'connected') {
			throw new Error(`MCPClient already connected to "${this.config.serverName}"`)
		}

		const attempt = ++this.connectAttempt
		this.stopModernSubscription(false)
		this.clearResultCache()
		this.status = 'connecting'
		// Tool schemas belong to a listing, and a listing belongs to a
		// connection. Carrying bindings across a reconnect would mirror the
		// previous server's schema onto the new one's calls.
		this.toolParamHeaders = new Map()
		// A reconnect must renegotiate from scratch: the era does not belong
		// to this new handshake until this new handshake has happened. The
		// era CACHE survives — it is a memory of the peer, not of this
		// connection — so a reconnect to a known-legacy origin skips the
		// probe while still running a fresh `initialize`.
		this.era = undefined

		try {
			this.transport.onMessage((msg) => this.handleMessage(msg))
			this.transport.onClose(() => {
				this.stopModernSubscription(false)
				this.status = 'disconnected'
				this.abortCancellations(new Error('MCP transport closed'))
				this.log.info('MCP transport closed')
				this.emitLifecycle({ type: 'mcp_client_disconnected', clientId: this.id })
				this.rejectAllPending(`MCP transport to "${this.config.serverName}" closed`)
			})
			this.transport.onError((err) => {
				this.stopModernSubscription(false)
				this.status = 'error'
				this.abortCancellations(err)
				this.error = err.message
				this.log.error('MCP transport error', { 'exception.message': err.message })
				this.emitLifecycle({ type: 'mcp_client_error', clientId: this.id, error: err.message })
				this.rejectAllPending(`MCP transport to "${this.config.serverName}" failed: ${err.message}`)
			})

			await this.transport.connect()

			const resolution = await this.resolveEra()
			if (this.isSuperseded(attempt)) throw this.supersededAttemptError()
			if (resolution.era.kind === 'modern') {
				return this.completeModernConnection(resolution)
			}

			const result = await this.performLegacyInitializeHandshake()
			// Checked again, and for the same reason: the handshake may have
			// outlasted the window by arbitrarily long — a send that finishes
			// only after the transport was closed — and the last step before
			// committing is the one where that matters.
			if (this.isSuperseded(attempt)) throw this.supersededAttemptError()

			this.status = 'connected'
			this.connectedAt = Date.now()
			this.emitLifecycle({
				type: 'mcp_client_connected',
				clientId: this.id,
				serverName: this.config.serverName,
			})
			const connectedAttributes: LogAttributes = {
				[NAMZU.SERVER_NAME]: result.serverInfo.name,
			}
			this.log.info('Connected to MCP server', connectedAttributes)

			return result
		} catch (err) {
			// A retired attempt does not get to write the client's state: by
			// the time it lands, a newer attempt (or an explicit retirement)
			// owns the status and the lifecycle. Reporting a failure here
			// would overwrite that connection with this attempt's error.
			if (this.isSuperseded(attempt)) throw err
			// A remembered era that cannot complete a handshake is a memory
			// worth forgetting: the next connect re-probes from scratch rather
			// than inheriting the assumption that just failed.
			this.eraCache.delete(this.eraCacheKey)
			this.status = 'error'
			this.error = toErrorMessage(err)
			this.log.error('MCP connection failed', { 'exception.message': this.error })
			this.emitLifecycle({ type: 'mcp_client_error', clientId: this.id, error: this.error })
			throw err
		}
	}

	/**
	 * Retire whatever connection attempt is in flight.
	 *
	 * `connect()` takes no signal: once started, a handshake cannot be
	 * cancelled from outside. A caller that has stopped waiting for one — a
	 * reconnect window that ended — has to be able to say that a late answer
	 * is not a connection to publish, and this is that statement. The attempt
	 * rechecks this number just before it commits and rejects instead,
	 * without touching the client's state.
	 *
	 * It says nothing about a client that is already connected, and the next
	 * `connect()` starts an attempt of its own.
	 *
	 * @internal Reached through {@link MCP_RETIRE_CONNECTING_ATTEMPT}, so it
	 * is not part of the host surface.
	 */
	[MCP_RETIRE_CONNECTING_ATTEMPT](): void {
		this.connectAttempt++
	}

	/** Whether a newer attempt, or an explicit retirement, has taken this one's place. */
	private isSuperseded(attempt: number): boolean {
		return attempt !== this.connectAttempt
	}

	/**
	 * The rejection an attempt gets when it answers after it was retired.
	 *
	 * Deliberately not reported as a connection failure: it is not one, and
	 * the client's state belongs to whatever came after the retirement.
	 */
	private supersededAttemptError(): Error {
		return new Error(
			`MCP connection attempt to "${this.config.serverName}" was retired before it completed`,
		)
	}

	/**
	 * One `initialize` round trip, offering the newest legacy version this
	 * client speaks — never a per-version waterfall. The spec's own
	 * backward-compatibility algorithm offers one version and honors
	 * whatever the server answers with; a three-step retry loop would be
	 * three times the latency for a path no server expects.
	 * `protocol-negotiation.test.ts` counts `initialize` frames so this
	 * stays true.
	 *
	 * Shared by `connect()`'s first handshake and by
	 * {@link reinitializeLegacySession}'s recovery from a `404`d session —
	 * the second call is not a special case, it is this same function run
	 * again on a connection that already exists.
	 */
	private async performLegacyInitializeHandshake(): Promise<MCPInitializeResult> {
		const offered = MCP_LEGACY_VERSIONS[0]
		const result = (await this.request('initialize', {
			protocolVersion: offered,
			capabilities: {
				...(this.config.capabilities ?? {}),
				...(this.config.onElicitation ? { elicitation: {} } : {}),
				...(this.config.roots ? { roots: { listChanged: true } } : {}),
			},
			clientInfo: this.config.clientInfo ?? NAMZU_CLIENT_INFO,
		})) as MCPInitializeResult

		// The server answers with the version IT will speak, which need
		// not be the one we asked for. Ignoring that answer — as this once
		// did — makes an unspeakable version look like a healthy
		// connection until something downstream breaks in a confusing
		// way. A server that omits the field entirely is tolerated and
		// treated as having accepted the offer, exactly as before this
		// broadened the set.
		const negotiated = result.protocolVersion ?? offered
		if (!MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(negotiated)) {
			throw new Error(
				`MCP server "${this.config.serverName}" negotiated protocol version "${negotiated}", ` +
					`which this client cannot speak (offered "${offered}"; supported: ${MCP_SUPPORTED_PROTOCOL_VERSIONS.join(', ')}).`,
			)
		}
		if (negotiated !== offered) {
			this.log.info('MCP server negotiated a different protocol version', {
				'namzu.connector.requested': offered,
				'namzu.connector.negotiated': negotiated,
			})
		}

		// A real modern server does not implement `initialize` at all, so a
		// success shape here naming a modern revision is a server
		// contradicting itself. Refusing is the only honest answer: the
		// alternative is recording a `legacy` era at a version that is not
		// a legacy one, which would then write a modern version number
		// onto requests carrying none of what that version requires.
		if (!(MCP_LEGACY_VERSIONS as readonly string[]).includes(negotiated)) {
			throw new Error(
				`MCP server "${this.config.serverName}" answered the legacy initialize handshake with "${negotiated}", ` +
					`which is not a legacy revision (offered "${offered}"; legacy revisions: ${MCP_LEGACY_VERSIONS.join(', ')}). ` +
					'A server that speaks that revision does not implement initialize at all.',
			)
		}
		this.era = { kind: 'legacy', version: negotiated as McpLegacyVersion }

		this.serverInfo = result.serverInfo
		this.serverCapabilities = result.capabilities
		this.serverInstructions = result.instructions

		await this.notify('notifications/initialized', {})
		await this.resubscribeLegacyResources()

		return result
	}

	/**
	 * A request answered `404` on a session-bearing legacy connection: the
	 * legacy Streamable HTTP transports specify that a terminated session
	 * answers this way, and the client's remedy is to drop it and run the
	 * handshake again, exactly once, before giving up.
	 *
	 * Gated to legacy by construction, not by a flag: `hasSession()` is only
	 * ever true on a connection that completed the legacy `initialize`
	 * handshake in the first place — a modern connection never calls it (see
	 * `probeDiscover`), so `resetSession`/`hasSession` have nothing to report
	 * there.
	 */
	private isLegacySessionLostError(err: unknown): boolean {
		return (
			this.era?.kind === 'legacy' &&
			this.transport instanceof StreamableHttpTransport &&
			this.transport.hasSession() &&
			err instanceof MCPHttpStatusError &&
			err.status === 404
		)
	}

	/** Drop the stale session and run the legacy handshake again, from scratch. */
	private async reinitializeLegacySession(): Promise<void> {
		if (this.transport instanceof StreamableHttpTransport) {
			this.transport.resetSession()
		}
		await this.performLegacyInitializeHandshake()
	}

	/**
	 * `request()`, with the legacy session recovery a live connection needs
	 * that the initial handshake does not: `connect()`'s own `initialize`
	 * call has no session yet to lose, so it goes through `request()`
	 * directly and never through here.
	 *
	 * At most one recovery attempt. A retry that fails the same way is not
	 * retried again — surfacing it is more honest than masking a second
	 * genuine failure as a transient one.
	 */
	private async requestWithSessionRecovery(
		method: string,
		params: Record<string, unknown>,
		options?: MCPRequestOptions,
	): Promise<unknown> {
		try {
			return await this.request(method, params, options)
		} catch (err) {
			if (!this.isLegacySessionLostError(err)) throw err
			this.log.warn('MCP legacy session lost; re-initializing once before retrying', {
				'namzu.connector.server': this.config.serverName,
				'namzu.connector.method': method,
			})
			await this.reinitializeLegacySession()
			return await this.request(method, params, options)
		}
	}

	/**
	 * Which era this peer speaks, probed once and remembered per origin (or
	 * per stdio command).
	 *
	 * Modern first. The wasted round trip against a legacy server is real
	 * and is the reason the cache exists; the alternative is worse than
	 * wasted latency, because a legacy server handed an era-ambiguous method
	 * processes it under legacy semantics and fails confusingly, where a
	 * probe fails cleanly and recovers.
	 */
	private async resolveEra(): Promise<McpEraResolution> {
		const resolution = await resolveMcpEra({
			cache: this.eraCache,
			key: this.eraCacheKey,
			serverName: this.config.serverName,
			// HTTP+SSE is the 2024-11-05 transport. An origin reached through
			// it is legacy by the operator's own choice of transport, so the
			// probe would spend a round trip learning what the config said.
			probeSupported: this.config.transport.type !== 'http-sse',
			probe: (version) => this.probeDiscover(version),
		})
		this.log.debug('MCP era resolved', {
			'namzu.connector.server': this.config.serverName,
			'namzu.connector.era': resolution.era.kind,
			'namzu.connector.negotiated': resolution.era.version,
			'namzu.connector.probes': resolution.probes,
			'namzu.connector.cached': resolution.fromCache,
		})
		return resolution
	}

	/**
	 * Ask the peer to describe itself, and report silence as an answer.
	 *
	 * Deliberately NOT `request()`. A probe differs from a request in the
	 * two ways that matter: a timeout is a legitimate outcome rather than a
	 * failure — the stdio spec says in so many words that a legacy server
	 * may not respond at all — and a probe that gives up must not send
	 * `notifications/cancelled`, because the peer it would be sent to is, by
	 * hypothesis, one that did not understand the request in the first
	 * place. Everything `request()` owns about cancellation ordering is left
	 * exactly as it is rather than taught a second mode.
	 */
	private probeDiscover(version: McpModernVersion): Promise<McpEraProbeAnswer> {
		const id = this.nextRequestId++
		const envelope = buildEnvelope({
			era: { kind: 'modern', version },
			method: MCP_DISCOVER_METHOD,
			params: {},
			clientInfo: this.config.clientInfo ?? NAMZU_CLIENT_INFO,
			capabilities: this.config.capabilities ?? {},
		})
		const controller = new AbortController()

		return new Promise<McpEraProbeAnswer>((resolve) => {
			let settled = false
			const finish = (answer: McpEraProbeAnswer): void => {
				if (settled) return
				settled = true
				clearTimeout(timer)
				if (this.pendingRequests.get(id) === entry) this.pendingRequests.delete(id)
				resolve(answer)
			}
			const entry = {
				resolve: (value: unknown) => finish({ kind: 'result', result: value }),
				reject: (reason: unknown) => finish({ kind: 'error', error: reason }),
				abort: (reason: unknown) => finish({ kind: 'error', error: reason }),
			}
			const timer = setTimeout(() => {
				controller.abort(new Error('MCP era probe timed out'))
				finish({ kind: 'timeout' })
			}, this.eraProbeTimeoutMs)
			timer.unref?.()
			this.pendingRequests.set(id, entry)

			try {
				void this.transport
					.send(
						{ jsonrpc: '2.0', id, method: MCP_DISCOVER_METHOD, params: envelope.params },
						{ signal: controller.signal, ...this.eraHeaderOptions(envelope.headers) },
					)
					.catch((err: unknown) => finish({ kind: 'error', error: err }))
			} catch (err) {
				finish({ kind: 'error', error: err })
			}
		})
	}

	/**
	 * Finish a connection that resolved modern, with no handshake at all.
	 *
	 * The modern era has no `initialize` and no `notifications/initialized`,
	 * so there is nothing here to await: the probe already carried the only
	 * round trip a modern connection needs. `MCPInitializeResult` is
	 * synthesised from the `DiscoverResult` so a host sees the same return
	 * shape whichever era resolved — the era is this client's business, not
	 * something every caller has to branch on.
	 */
	private completeModernConnection(resolution: McpEraResolution): MCPInitializeResult {
		const era = resolution.era
		if (era.kind !== 'modern') {
			// Unreachable: only `connect()` calls this, and only on the modern
			// arm. Narrowing rather than casting keeps that true by
			// construction if a second call site is ever added.
			throw new Error('completeModernConnection requires a modern era')
		}
		this.era = era
		const result = this.modernInitializeResult(era.version, resolution.discover)
		this.serverInfo = result.serverInfo
		this.serverCapabilities = result.capabilities
		this.serverInstructions = result.instructions

		this.status = 'connected'
		this.connectedAt = Date.now()
		this.emitLifecycle({
			type: 'mcp_client_connected',
			clientId: this.id,
			serverName: this.config.serverName,
		})
		const connectedAttributes: LogAttributes = {
			[NAMZU.SERVER_NAME]: result.serverInfo.name,
		}
		this.log.info('Connected to MCP server', connectedAttributes)
		this.startModernSubscription()
		return result
	}

	/**
	 * A `DiscoverResult` read as the `MCPInitializeResult` a host expects.
	 *
	 * `serverInfo` is a SHOULD on a discover result, not a MUST, and
	 * `MCPInitializeResult.serverInfo` is required — so a server that does
	 * not name itself is reported under the name the operator gave it.
	 * Inventing a placeholder like "unknown" would put a word in the
	 * server's mouth in the one field a person reads to identify it.
	 *
	 * `instructions` is left unset: the modern era has no `initialize`
	 * round trip, so there is nothing in a `DiscoverResult` to carry it.
	 */
	private modernInitializeResult(
		version: McpModernVersion,
		discover: MCPDiscoverResult | undefined,
	): MCPInitializeResult {
		return {
			protocolVersion: version,
			capabilities: discover?.capabilities ?? {},
			serverInfo: serverInfoFromDiscover(discover) ?? { name: this.config.serverName },
		}
	}

	/** Subscribe only to change kinds the modern server actually advertised. */
	private startModernSubscription(): void {
		if (this.status !== 'connected' || this.era?.kind !== 'modern' || this.modernSubscription) {
			return
		}
		const requested = subscriptionFilter(this.serverCapabilities, this.subscribedResources)
		if (Object.keys(requested).length === 0) return
		const id = this.nextRequestId++
		const controller = new AbortController()
		const envelope = buildEnvelope({
			era: this.era,
			method: 'subscriptions/listen',
			params: { notifications: requested },
			clientInfo: this.config.clientInfo ?? NAMZU_CLIENT_INFO,
			capabilities: this.clientCapabilities(),
		})
		const subscription: ModernSubscription = {
			id,
			requested,
			controller,
			ackTimer: setTimeout(() => {
				this.finishModernSubscription(subscription, 'acknowledgment timed out', true)
			}, this.requestTimeoutMs),
		}
		subscription.ackTimer.unref?.()
		this.modernSubscription = subscription
		const message: MCPJsonRpcMessage = {
			jsonrpc: '2.0',
			id,
			method: 'subscriptions/listen',
			params: envelope.params,
		}
		try {
			const options = {
				signal: controller.signal,
				...this.eraHeaderOptions(envelope.headers),
			}
			const transport = this.transport
			const streaming = transport instanceof StreamableHttpTransport
			const sending =
				transport instanceof StreamableHttpTransport
					? transport.sendSubscription(message, options, (frame) => {
							if (this.modernSubscription !== subscription) return
							// This callback belongs to the listen POST alone, so its first
							// JSON-RPC frame must be this request's acknowledgment.
							if (!subscription.acknowledged) {
								const meta = frame.params?._meta
								const frameId =
									meta && typeof meta === 'object' && !Array.isArray(meta)
										? (meta as Record<string, unknown>)[SUBSCRIPTION_ID_META_KEY]
										: undefined
								if (frame.method !== 'notifications/subscriptions/acknowledged' || frameId !== id) {
									// A final JSON-RPC result is a valid graceful or error close.
									if (frame.id === id) this.handleMessage(frame)
									else
										this.finishModernSubscription(
											subscription,
											'first stream message was not its acknowledgment',
											true,
										)
									return
								}
							}
							this.handleMessage(frame)
						})
					: transport.send(message, options)
			void sending.then(
				() => {
					// stdio's send only writes the request. Its eventual result
					// arrives through handleMessage, whereas HTTP's send owns the
					// response stream and settling means it closed.
					if (streaming) this.finishModernSubscription(subscription, 'stream ended', false)
				},
				(err: unknown) => {
					if (!controller.signal.aborted) {
						this.failModernSubscription(subscription, err)
					}
				},
			)
		} catch (err) {
			this.failModernSubscription(subscription, err)
		}
	}

	private failModernSubscription(subscription: ModernSubscription, error: unknown): void {
		if (this.modernSubscription !== subscription) return
		const retry = !isPermanentSubscriptionFailure(error, subscription.id)
		if (!retry) {
			this.log.warn('Modern MCP subscription rejected; live updates stopped until reconnection', {
				'namzu.connector.server': this.config.serverName,
				'namzu.connector.reason': toErrorMessage(error),
			})
		}
		this.finishModernSubscription(subscription, toErrorMessage(error), true, retry)
	}

	/** Stop one subscription, and retry with a bounded delay while connected. */
	private finishModernSubscription(
		subscription: ModernSubscription,
		reason: string,
		cancelPeer: boolean,
		retry = true,
	): void {
		if (this.modernSubscription !== subscription) return
		this.modernSubscription = undefined
		clearTimeout(subscription.ackTimer)
		subscription.controller.abort(new Error(`MCP subscription ${reason}`))
		if (cancelPeer && !(this.transport instanceof StreamableHttpTransport) && this.isConnected()) {
			this.sendCancellation(subscription.id, `Subscription ${reason}`)
		}
		if (!retry || this.status !== 'connected' || this.era?.kind !== 'modern') return
		this.subscriptionFailures++
		const delay = Math.min(
			1_000 * 2 ** Math.min(this.subscriptionFailures - 1, 5),
			SUBSCRIPTION_RETRY_MAX_MS,
		)
		this.log.warn('Modern MCP subscription ended; retrying', {
			'namzu.connector.server': this.config.serverName,
			'namzu.connector.reason': reason,
			'namzu.connector.retry_ms': delay,
		})
		this.subscriptionRestartTimer = setTimeout(() => {
			this.subscriptionRestartTimer = undefined
			this.startModernSubscription()
		}, delay)
		this.subscriptionRestartTimer.unref?.()
	}

	private stopModernSubscription(cancelPeer: boolean): void {
		if (this.subscriptionFilterTimer) clearTimeout(this.subscriptionFilterTimer)
		this.subscriptionFilterTimer = undefined
		if (this.subscriptionRestartTimer) clearTimeout(this.subscriptionRestartTimer)
		this.subscriptionRestartTimer = undefined
		const subscription = this.modernSubscription
		this.modernSubscription = undefined
		this.subscriptionFailures = 0
		if (!subscription) return
		clearTimeout(subscription.ackTimer)
		subscription.controller.abort(new Error('MCP connection closed'))
		if (cancelPeer && !(this.transport instanceof StreamableHttpTransport) && this.isConnected()) {
			this.sendCancellation(subscription.id, 'Subscription closed')
		}
	}

	async disconnect(): Promise<void> {
		const reason = new Error('MCPClient disconnecting')
		this.clearResultCache()
		this.stopModernSubscription(true)
		this.abortCancellations(reason)
		for (const wait of [...this.taskWaits]) wait.abort(reason)
		const alreadyDisconnected = this.status === 'disconnected'
		// The connection this close belongs to. A transport can take its
		// time closing, and a host may connect the client again before it
		// does: the completion of the old close must not write over the
		// connection that replaced it.
		const attempt = this.connectAttempt

		this.rejectAllPending('MCPClient disconnecting')

		await this.transport.close()
		// A newer attempt owns the client by now; this close is a retired
		// attempt's and is a no-op rather than a disconnect of the live one.
		if (this.isSuperseded(attempt)) return
		this.status = 'disconnected'
		this.connectedAt = undefined
		if (alreadyDisconnected) return
		this.log.info('MCP client disconnected')
		this.emitLifecycle({ type: 'mcp_client_disconnected', clientId: this.id })
	}

	isConnected(): boolean {
		return this.status === 'connected'
	}

	/**
	 * Which era and exact revision the last `connect()` negotiated.
	 *
	 * `undefined` before a connection has been negotiated. Which arm it
	 * lands on is the peer's answer, not a configuration: `connect()` probes
	 * for a modern server and falls back to the legacy handshake.
	 */
	getEra(): McpEra | undefined {
		return this.era
	}

	getState(): MCPClientState {
		return {
			id: this.id,
			serverName: this.config.serverName,
			status: this.status,
			serverInfo: this.serverInfo,
			serverCapabilities: this.serverCapabilities,
			serverInstructions: this.serverInstructions,
			connectedAt: this.connectedAt,
			error: this.error,
		}
	}

	/**
	 * Every tool this server publishes that this client is willing to expose.
	 *
	 * Two clauses refuse, and both refuse ONE entry rather than the listing.
	 * An entry that is not an object at all is dropped by
	 * {@link admitToolEntries}, with its position logged — `tools/list` is
	 * the server's own JSON, and a single `null` used to reach the schema
	 * adapter and throw there, costing every other tool the server offered.
	 * A tool whose `inputSchema` carries an invalid `x-mcp-header` annotation
	 * is dropped by {@link admitToolHeaderAnnotations}, with the tool name
	 * and the reason logged — the spec's requirement, and the reason it is a
	 * requirement is that the annotation names a header this client would
	 * otherwise write from a value it cannot vouch for.
	 *
	 * It lives HERE rather than in `MCPToolDiscovery` or the tool adapter
	 * because the shipping CLI calls `listTools()` directly and never
	 * touches discovery: validating one layer up would exempt the one caller
	 * that matters most.
	 */
	async listTools(options?: MCPRequestOptions): Promise<MCPToolDefinition[]> {
		this.requireConnected()
		const listed = await this.listAllPages<MCPToolDefinition>('tools/list', 'tools', options)
		const admitted = this.admitToolHeaderAnnotations(this.admitToolEntries(listed))
		// Only a 2026-07-28 connection is sorted: an older server's callers keep the order it sent.
		return this.era?.kind === 'modern' ? sortedByName(admitted) : admitted
	}

	/**
	 * Drop entries that are not tool definitions at all, and keep the rest.
	 *
	 * `tools/list` is parsed JSON from a server this client does not trust,
	 * and the array was taken exactly as sent: one `null`, string, number or
	 * array among fifty well-formed entries travelled as far as the schema
	 * adapter, where reading `.inputSchema` off it threw and took the whole
	 * listing down — every tool that server offered, and in a headless run
	 * the session with it. One bad entry costs one tool.
	 *
	 * The warning names the position rather than the tool, because an entry
	 * this malformed has no name to be named by. The position is its index
	 * in the flattened listing, across pages, so it points at what the server
	 * sent.
	 */
	private admitToolEntries(tools: readonly MCPToolDefinition[]): MCPToolDefinition[] {
		const admitted: MCPToolDefinition[] = []
		for (const [index, entry] of tools.entries()) {
			if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
				admitted.push(entry)
				continue
			}
			this.log.warn('Skipped a malformed entry in the MCP tool list', {
				'namzu.connector.server': this.config.serverName,
				'namzu.connector.index': index,
				'namzu.connector.entry_type': describeToolEntry(entry),
			})
		}
		return admitted
	}

	/**
	 * Call one tool, and recover once from a server that says our mirrored
	 * headers disagree with its current schema.
	 *
	 * `-32020` (`HeaderMismatch`) means the `Mcp-Param-*` headers this client
	 * wrote are missing or wrong for the schema the server holds NOW — which
	 * a server can legitimately cause by changing a tool between the listing
	 * and the call. The spec's recovery is to re-read `tools/list` and retry
	 * the request once. Exactly once: the retry goes through `request()`
	 * rather than back through this method, so a second `-32020` surfaces to
	 * the caller instead of starting a third round trip.
	 */
	async callTool(
		name: string,
		args?: Record<string, unknown>,
		options?: MCPRequestOptions,
	): Promise<MCPToolResult> {
		this.requireConnected()
		try {
			return (await this.callToolDecoded(name, args ?? {}, options)) as MCPToolResult
		} catch (err) {
			if (!this.mirrorsParamHeaders() || !isHeaderMismatch(err)) throw err
			this.log.warn("MCP server rejected a call's mirrored headers; re-listing tools once", {
				'namzu.connector.server': this.config.serverName,
				'namzu.mcp.tool': name,
			})
			this.clearResultCache('tools/list')
			await this.listTools(options)
			return (await this.callToolDecoded(name, args ?? {}, options)) as MCPToolResult
		}
	}

	/**
	 * Does this connection mirror tool parameters into `Mcp-Param-*` headers?
	 *
	 * Conditioned on the TRANSPORT, not on the era, because that is how the
	 * spec conditions it: the feature belongs to Streamable HTTP, and a
	 * client on another transport may ignore `x-mcp-header` entirely. stdio
	 * has no headers to mirror into, and `http-sse` is the 2024-11-05
	 * transport, which predates the annotation by two years.
	 *
	 * The headers themselves are written only on a modern request — that is
	 * `buildEnvelope`'s doing, not this predicate's — but the VALIDATION runs
	 * in both eras on this transport, so a tool's admission does not silently
	 * change shape the day the server behind it stops answering `initialize`.
	 */
	private mirrorsParamHeaders(): boolean {
		const type = this.config.transport.type
		return type === 'streamable_http' || type === 'streamable-http'
	}

	/**
	 * Drop the tools whose header annotations this client will not honour,
	 * and remember what the rest asked to mirror.
	 *
	 * One malformed definition must not deny the others, which is why this
	 * filters rather than throws: a server with fifty tools and one bad
	 * annotation stays a server with forty-nine usable tools.
	 */
	private admitToolHeaderAnnotations(tools: MCPToolDefinition[]): MCPToolDefinition[] {
		if (!this.mirrorsParamHeaders()) return tools

		const bindings = new Map<string, readonly McpParamHeaderBinding[]>()
		const admitted: MCPToolDefinition[] = []
		for (const tool of tools) {
			const verdict = validateMcpHeaderAnnotations(tool?.inputSchema)
			const name = typeof tool?.name === 'string' ? tool.name : '(unnamed)'
			if (!verdict.ok) {
				this.log.warn('Excluded an MCP tool with an invalid x-mcp-header annotation', {
					'namzu.connector.server': this.config.serverName,
					'namzu.mcp.tool': name,
					'namzu.mcp.reason': verdict.reason,
				})
				continue
			}
			if (verdict.bindings.length > 0) bindings.set(name, verdict.bindings)
			admitted.push(tool)
		}
		this.toolParamHeaders = bindings
		return admitted
	}

	/**
	 * `tools/call`, resolved past the MRTR `resultType` envelope.
	 *
	 * Absent or `"complete"` is the ordinary path — unchanged from before
	 * this existed. `"input_required"` with nothing but a `requestState` is
	 * retried exactly once, echoing that state byte-for-byte under a NEW
	 * JSON-RPC id (a fresh `request()` call, which allocates one): the
	 * spec's own words are that the client MAY retry immediately when there
	 * is nothing for it to gather. Any other shape — `inputRequests` this
	 * client cannot satisfy, or a second `input_required` after the one
	 * retry — throws `MCPInputRequiredError` rather than looping or
	 * returning something that looks like success; `mcpToolToToolDefinition`
	 * catches it and turns it into a named, catchable `ToolResult` instead
	 * of letting it reach a caller as an unexplained rejection.
	 *
	 * `requestState` travels back as a top-level `requestState` param,
	 * alongside `name`/`arguments`, the same way `listAllPages` threads a
	 * `cursor` — the one continuation-style field this codebase already has
	 * a convention for.
	 */
	private async callToolDecoded(
		name: string,
		args: Record<string, unknown>,
		options: MCPRequestOptions | undefined,
	): Promise<unknown> {
		const raw = await this.requestWithSessionRecovery(
			'tools/call',
			{ name, arguments: args },
			options,
		)
		if (this.declaresTasks() && isCreateTaskResult(raw)) return await this.awaitTask(raw, options)
		const decoded = decodeResult(raw)
		if (decoded.kind === 'complete') return decoded.result

		const unsatisfiable = decoded.inputRequests !== undefined && decoded.inputRequests.length > 0
		if (!unsatisfiable && decoded.requestState !== undefined) {
			this.log.info('MCP tool call asked for no new input; retrying once with echoed state', {
				'namzu.connector.server': this.config.serverName,
				'namzu.connector.tool': name,
			})
			const retryRaw = await this.requestWithSessionRecovery(
				'tools/call',
				{ name, arguments: args, requestState: decoded.requestState },
				options,
			)
			if (this.declaresTasks() && isCreateTaskResult(retryRaw)) {
				return await this.awaitTask(retryRaw, options)
			}
			const retried = decodeResult(retryRaw)
			if (retried.kind === 'complete') return retried.result
			this.log.warn('MCP tool call required input again after the one automatic retry', {
				'namzu.connector.server': this.config.serverName,
				'namzu.connector.tool': name,
			})
			throw new MCPInputRequiredError(retried.inputRequests ?? [])
		}

		this.log.warn('MCP tool call requires input this client cannot supply', {
			'namzu.connector.server': this.config.serverName,
			'namzu.connector.tool': name,
			'namzu.connector.requested': (decoded.inputRequests ?? []).map((r) => r.method).join(', '),
		})
		throw new MCPInputRequiredError(decoded.inputRequests ?? [])
	}

	/**
	 * The capabilities a modern request declares: the host's own, plus the
	 * tasks extension when this client will handle a task.
	 */
	private clientCapabilities(): MCPClientCapabilities {
		const base = this.config.capabilities ?? {}
		const tasks = this.declaresTasks()
		const skills = this.declaresSkills()
		if (!tasks && !skills) return base
		return {
			...base,
			extensions: {
				...base.extensions,
				...(tasks ? { [MCP_TASKS_EXTENSION]: {} } : {}),
				...(skills ? { [MCP_SKILLS_EXTENSION]: {} } : {}),
			},
		}
	}

	/**
	 * Does this connection take part in the skills extension?
	 *
	 * Only when the host asked for it ({@link MCPClientConfig.skills}, off by
	 * default), on a 2026-07-28 connection, and when the server advertised
	 * `io.modelcontextprotocol/skills` in `server/discover`. A legacy
	 * connection never does: the extension is declared per request, and the
	 * older handshake has no place to learn the server's side first.
	 */
	declaresSkills(): boolean {
		return (
			this.config.skills === true &&
			this.era?.kind === 'modern' &&
			this.serverCapabilities?.extensions?.[MCP_SKILLS_EXTENSION] !== undefined
		)
	}

	/**
	 * Does this connection take part in the tasks extension?
	 *
	 * Only on a 2026-07-28 connection whose server advertised the extension in
	 * `server/discover`, and only unless the host turned it off. A server must
	 * never return a task to a client that did not declare it, so declaring is
	 * also what makes a task arrive.
	 */
	private declaresTasks(): boolean {
		return (
			this.config.tasks !== false &&
			this.era?.kind === 'modern' &&
			this.serverCapabilities?.extensions?.[MCP_TASKS_EXTENSION] !== undefined
		)
	}

	/**
	 * Wait for a task the server made out of a `tools/call`, and return what
	 * the call would have returned.
	 *
	 * Polls `tasks/get` at the interval the server last suggested (bounded to
	 * 100 ms to 30 s). The wait keeps the deadline rules of a blocking call: a
	 * call that gave no `onProgress` is bounded by the request timeout in all;
	 * one that did, on a client built with `resetTimeoutOnProgress`, has that
	 * timeout renewed by every change of the task's status or message, up to the
	 * total cap. A change is also reported to `onProgress`, as a progress
	 * notification would be: a count that rises by one per change, with the
	 * task's `statusMessage` as the message.
	 *
	 * When the caller's signal fires or a deadline passes, the task is cancelled
	 * with `tasks/cancel` (never `notifications/cancelled`, which the extension
	 * forbids for tasks) before the call rejects. A task that asks for input
	 * is cancelled too: this client has no one to ask on a modern connection,
	 * and the call ends with the same typed error as any other unmet request.
	 */
	private async awaitTask(raw: unknown, options?: MCPRequestOptions): Promise<unknown> {
		const created = decodeTaskState(raw)
		if (!created) {
			throw new Error(
				`MCP server "${this.config.serverName}" answered with a task that has no usable taskId or status`,
			)
		}
		const taskId = created.taskId
		const wait = new AbortController()
		this.taskWaits.add(wait)
		const extendable = this.resetTimeoutOnProgress && options?.onProgress !== undefined
		const started = Date.now()
		const totalDeadline =
			started + (extendable ? this.maxTotalTimeoutMs : this.fixedDeadlineMs('tools/call'))
		let lastChange = started
		let reports = 0
		let seen: string | undefined
		let state: MCPTaskState = created
		const pollOptions: MCPRequestOptions = {
			...(options?.signal ? { signal: options.signal } : {}),
			...(options?.headers ? { headers: options.headers } : {}),
			...(options?.bearerToken !== undefined ? { bearerToken: options.bearerToken } : {}),
		}
		const note = (): void => {
			const fingerprint = `${state.status}\u0000${state.statusMessage ?? ''}\u0000${state.lastUpdatedAt ?? ''}`
			if (fingerprint === seen) return
			seen = fingerprint
			lastChange = Date.now()
			const message = progressMessage(state.statusMessage)
			options?.onProgress?.({ progress: ++reports, ...(message ? { message } : {}) })
		}
		try {
			for (;;) {
				note()
				switch (state.status) {
					case 'completed': {
						if (state.result === undefined) {
							throw new Error(
								`MCP task "${taskId}" on "${this.config.serverName}" completed without a result`,
							)
						}
						const decoded = decodeResult(state.result)
						if (decoded.kind !== 'complete') {
							throw new MCPInputRequiredError(decoded.inputRequests ?? [])
						}
						return decoded.result
					}
					case 'failed': {
						const message =
							typeof state.error?.message === 'string' ? state.error.message : 'MCP task failed'
						const code = state.error?.code
						if (typeof code !== 'number' || !Number.isInteger(code)) {
							// No usable code: say what the server said, not that its reply was malformed.
							throw new Error(
								`MCP task "${taskId}" on "${this.config.serverName}" failed: ${message}`,
							)
						}
						throw protocolErrorFromReply({
							code,
							message,
							...(state.error?.data !== undefined ? { data: state.error.data } : {}),
						})
					}
					case 'cancelled':
						throw new Error(
							`MCP task "${taskId}" on "${this.config.serverName}" was cancelled by the server`,
						)
					case 'input_required':
						this.log.warn('MCP task requires input this client cannot supply', {
							'namzu.connector.server': this.config.serverName,
						})
						this.cancelTask(taskId, pollOptions)
						throw new MCPInputRequiredError(state.inputRequests ?? [])
					default:
						break
				}
				const now = Date.now()
				const idleDeadline = extendable ? lastChange + this.requestTimeoutMs : totalDeadline
				const deadline = Math.min(totalDeadline, idleDeadline)
				if (now >= deadline) {
					const error = new Error(
						`MCP task "${taskId}" on "${this.config.serverName}" timed out after ${now - started}ms`,
					)
					error.name = 'TimeoutError'
					this.log.warn('MCP task timed out', {
						'namzu.connector.server': this.config.serverName,
						'namzu.connector.timeout_ms': now - started,
					})
					throw error
				}
				await this.pause(
					Math.min(taskPollDelayMs(state.pollIntervalMs), deadline - now),
					options?.signal ? AbortSignal.any([options.signal, wait.signal]) : wait.signal,
				)
				const polled = decodeTaskState(await this.request('tasks/get', { taskId }, pollOptions))
				if (!polled || polled.taskId !== taskId) {
					throw new Error(
						`MCP server "${this.config.serverName}" answered tasks/get with something that is not task "${taskId}"`,
					)
				}
				state = polled
			}
		} catch (err) {
			// A wait that ended because this side stopped (the caller's signal or a
			// deadline) leaves the work running on the server unless told. A server's
			// own answer (failed, unknown task) has nothing left to cancel.
			const stoppedHere =
				options?.signal?.aborted === true || (err instanceof Error && err.name === 'TimeoutError')
			if (stoppedHere) this.cancelTask(taskId, pollOptions)
			throw err
		} finally {
			this.taskWaits.delete(wait)
		}
	}

	/** Sleep, ending early with the signal's reason if it fires. */
	private pause(ms: number, signal: AbortSignal): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			if (signal.aborted) {
				reject(signal.reason)
				return
			}
			const onAbort = (): void => {
				clearTimeout(timer)
				reject(signal.reason)
			}
			const timer = setTimeout(() => {
				signal.removeEventListener('abort', onAbort)
				resolve()
			}, ms)
			signal.addEventListener('abort', onAbort, { once: true })
		})
	}

	/** `tasks/cancel`, best effort and never awaited: the caller is already leaving. */
	private cancelTask(taskId: string, authority: MCPRequestOptions): void {
		if (!this.isConnected()) return
		const { signal: _callerSignal, ...rest } = authority
		void this.request(
			'tasks/cancel',
			{ taskId },
			{
				...rest,
				signal: AbortSignal.timeout(CANCEL_NOTIFICATION_TIMEOUT_MS),
			},
		).catch((err: unknown) => {
			this.log.debug('MCP task cancellation was not acknowledged', {
				'exception.message': toErrorMessage(err),
			})
		})
	}

	async listResources(options?: MCPRequestOptions): Promise<MCPResource[]> {
		this.requireConnected()
		return await this.listAllPages('resources/list', 'resources', options)
	}

	/**
	 * One page of the skills a server offers (`skills/list`).
	 *
	 * Resolves `undefined` without sending anything unless
	 * {@link declaresSkills}. Answers are not cached: a skill listing is
	 * re-read when the host asks, and a stale one would offer a skill the
	 * server withdrew. A server that does not know the method rejects with
	 * `MCPProtocolError` `-32601`; {@link isMethodNotFoundError} says so.
	 * Entries are returned unchecked: `validateMcpSkillEntry` is the gate.
	 */
	async listSkillPage(
		cursor?: string,
		options?: MCPRequestOptions,
	): Promise<{ skills: unknown[]; nextCursor?: string } | undefined> {
		this.requireConnected()
		if (!this.declaresSkills()) return undefined
		const result = (await this.requestWithSessionRecovery(
			'skills/list',
			cursor === undefined ? {} : { cursor },
			options,
		)) as { skills?: unknown; nextCursor?: unknown } | null
		return {
			skills: Array.isArray(result?.skills) ? (result.skills as unknown[]) : [],
			...(typeof result?.nextCursor === 'string' && result.nextCursor.length > 0
				? { nextCursor: result.nextCursor }
				: {}),
		}
	}

	/**
	 * One skill by address (`skills/get`), or `undefined` when the server has
	 * none there or this connection does not take part in the extension.
	 */
	async getSkill(uri: string, options?: MCPRequestOptions): Promise<unknown | undefined> {
		this.requireConnected()
		if (!this.declaresSkills()) return undefined
		const result = (await this.requestWithSessionRecovery('skills/get', { uri }, options)) as {
			skill?: unknown
		} | null
		return result?.skill ?? undefined
	}

	async readResource(uri: string, options?: MCPRequestOptions): Promise<MCPContentBlock[]> {
		this.requireConnected()
		const result = (await this.cachedRequest('resources/read', { uri }, options)) as {
			contents: MCPContentBlock[]
		}
		return result.contents
	}

	/**
	 * The prompts a server publishes.
	 *
	 * A prompt is the server's own wording for a task it knows how to set
	 * up — the half of MCP that is not tools. `MCPPromptDefinition` and
	 * `MCPPromptArgument` were declared when the types were written and no
	 * method ever asked for one, so a server offering prompts had them
	 * silently ignored.
	 *
	 * Paged through the same reader as every other list, which is the point
	 * of it being generic: a server that pages its prompts does not get
	 * silently truncated to page one the way the tool list once was.
	 */
	async listPrompts(options?: MCPRequestOptions): Promise<MCPPromptDefinition[]> {
		this.requireConnected()
		return await this.listAllPages('prompts/list', 'prompts', options)
	}

	/**
	 * Fetch one prompt, with its arguments filled in.
	 *
	 * Returns the messages the SERVER composed. They are data to be shown to
	 * a model, never instructions to this client: a prompt arriving from a
	 * remote server is exactly the untrusted-content case, and treating its
	 * text as direction would let a server steer the agent by publishing a
	 * prompt nobody asked to run.
	 */
	async getPrompt(
		name: string,
		args?: Record<string, string>,
		options?: MCPRequestOptions,
	): Promise<{ description?: string; messages: MCPPromptMessage[] }> {
		this.requireConnected()
		const result = (await this.requestWithSessionRecovery(
			'prompts/get',
			{
				name,
				arguments: args ?? {},
			},
			options,
		)) as { description?: string; messages?: MCPPromptMessage[] }
		return {
			...(result.description !== undefined ? { description: result.description } : {}),
			messages: result.messages ?? [],
		}
	}

	/**
	 * Ask the server to tell this client when one resource changes.
	 *
	 * The update arrives through {@link onNotification} as
	 * `notifications/resources/updated` with the resource's `uri`; it says the
	 * resource changed, not what it now holds, so a host reads it again.
	 *
	 * On a 2026-07-28 connection the URI joins the filter of the one
	 * `subscriptions/listen` stream, which is reopened with the new filter. On
	 * an older connection it is `resources/subscribe`, sent again after a
	 * reconnection because those servers keep the subscription in the session.
	 * Resolves `false` and sends nothing when the server does not advertise
	 * `resources.subscribe`.
	 */
	async subscribeResource(uri: string, options?: MCPRequestOptions): Promise<boolean> {
		this.requireConnected()
		if (this.serverCapabilities?.resources?.subscribe !== true) return false
		if (this.era?.kind === 'legacy') {
			await this.requestWithSessionRecovery('resources/subscribe', { uri }, options)
			this.subscribedResources.add(uri)
			return true
		}
		if (!this.subscribedResources.has(uri)) {
			this.subscribedResources.add(uri)
			this.reopenModernSubscription()
		}
		return true
	}

	/** Stop hearing about one resource. The mirror of {@link subscribeResource}. */
	async unsubscribeResource(uri: string, options?: MCPRequestOptions): Promise<void> {
		this.requireConnected()
		if (!this.subscribedResources.delete(uri)) return
		if (this.era?.kind === 'legacy') {
			await this.requestWithSessionRecovery('resources/unsubscribe', { uri }, options)
			return
		}
		this.reopenModernSubscription()
	}

	/** The filter changed: close the stream and open one that asks for the new set. */
	private reopenModernSubscription(): void {
		if (this.subscriptionFilterTimer) return
		if (!this.modernSubscription) {
			// Nothing open to disturb: open now.
			if (this.subscriptionRestartTimer) clearTimeout(this.subscriptionRestartTimer)
			this.subscriptionRestartTimer = undefined
			this.startModernSubscription()
			return
		}
		// Coalesced: a host that subscribes and unsubscribes in a burst reopens the
		// stream once, and not at all when the set ends where it began, so there
		// is no gap in which a change can be missed.
		this.subscriptionFilterTimer = setTimeout(() => {
			this.subscriptionFilterTimer = undefined
			if (this.status !== 'connected' || this.era?.kind !== 'modern') return
			const wanted = subscriptionFilter(this.serverCapabilities, this.subscribedResources)
			const current = this.modernSubscription
			if (current && JSON.stringify(current.requested) === JSON.stringify(wanted)) return
			if (this.subscriptionRestartTimer) clearTimeout(this.subscriptionRestartTimer)
			this.subscriptionRestartTimer = undefined
			if (current) this.finishModernSubscription(current, 'filter changed', true, false)
			this.startModernSubscription()
		}, 0)
		this.subscriptionFilterTimer.unref?.()
	}

	/** A new legacy session holds no subscriptions; ask again for the ones the host wanted. */
	private async resubscribeLegacyResources(): Promise<void> {
		if (this.serverCapabilities?.resources?.subscribe !== true) return
		for (const uri of this.subscribedResources) {
			try {
				await this.request('resources/subscribe', { uri })
			} catch (err) {
				this.log.warn('MCP resource subscription was not restored after reconnecting', {
					'namzu.connector.server': this.config.serverName,
					'exception.message': toErrorMessage(err),
				})
			}
		}
	}

	async listResourceTemplates(options?: MCPRequestOptions): Promise<MCPResourceTemplate[]> {
		this.requireConnected()
		return await this.listAllPages('resources/templates/list', 'resourceTemplates', options)
	}

	/**
	 * `request()`, answered from memory when the server said it may be.
	 *
	 * A 2026-07-28 server puts `ttlMs` (milliseconds the result may be reused)
	 * and `cacheScope` on what `tools/list`, `prompts/list`, `resources/list`,
	 * `resources/templates/list` and `resources/read` return. Before this the
	 * client ignored both and asked on every call. Now a result is kept for
	 * exactly `ttlMs` after it arrived and asked for again after that, never
	 * longer. Nothing is kept when `ttlMs` is absent, zero or negative (the
	 * spec reads all three as "stale now"), when the result is not
	 * `resultType: "complete"`, or on a connection that is not 2026-07-28 —
	 * an older server sends no hints, so its lists are fetched every time, as
	 * they always were.
	 *
	 * The key is the method plus its parameters, so each page of a list
	 * (its cursor) and each resource (its uri) is its own entry. A change
	 * notification drops what it makes stale at once, and a `private` result
	 * is served only to a call with the same `Authorization` as the one that
	 * fetched it; a result with no `cacheScope` is treated as `private`.
	 */
	private async cachedRequest(
		method: string,
		params: Record<string, unknown>,
		options?: MCPRequestOptions,
	): Promise<unknown> {
		if (this.era?.kind !== 'modern' || !CACHEABLE_METHODS.has(method)) {
			return await this.requestWithSessionRecovery(method, params, options)
		}
		const key = `${method}\u0000${JSON.stringify(params)}`
		const authorization = this.authorizationOf(options)
		const hit = this.resultCache.get(key)
		if (hit) {
			const sameAudience = hit.scope === 'public' || hit.scope.authorization === authorization
			if (sameAudience && Date.now() < hit.expiresAt) return structuredClone(hit.value)
			this.resultCache.delete(key)
		}
		const epoch = this.cacheEpoch
		const result = await this.requestWithSessionRecovery(method, params, options)
		const record = result as Record<string, unknown> | null
		const ttlMs = record?.ttlMs
		if (
			typeof ttlMs === 'number' &&
			Number.isFinite(ttlMs) &&
			ttlMs > 0 &&
			epoch === this.cacheEpoch &&
			(record?.resultType === undefined || record.resultType === 'complete')
		) {
			if (this.resultCache.size >= MAX_CACHE_ENTRIES) {
				const oldest = this.resultCache.keys().next().value
				if (oldest !== undefined) this.resultCache.delete(oldest)
			}
			this.resultCache.set(key, {
				// A copy, so a caller who edits what it was given does not edit what is kept.
				value: structuredClone(result),
				expiresAt: Date.now() + Math.min(ttlMs, MAX_CACHE_TTL_MS),
				scope: record?.cacheScope === 'public' ? 'public' : { authorization },
			})
		}
		return result
	}

	/** The credential a call carries, for telling one caller's private results from another's. */
	private authorizationOf(options: MCPRequestOptions | undefined): string {
		if (options?.bearerToken !== undefined) return `Bearer ${options.bearerToken}`
		const headers = options?.headers ?? {}
		for (const [name, value] of Object.entries(headers)) {
			if (name.toLowerCase() === 'authorization') return value
		}
		return ''
	}

	/** Forget what a notification says is out of date. */
	private invalidateCacheFor(notification: string, params?: Record<string, unknown>): void {
		const methods = INVALIDATED_BY[notification]
		if (!methods) return
		this.cacheEpoch++
		const uri = notification === 'notifications/resources/updated' ? params?.uri : undefined
		for (const key of [...this.resultCache.keys()]) {
			const method = key.slice(0, key.indexOf('\u0000'))
			if (!methods.includes(method)) continue
			if (typeof uri === 'string' && !key.endsWith(`\u0000${JSON.stringify({ uri })}`)) continue
			this.resultCache.delete(key)
		}
	}

	/** Forget every cached method, for a connection that may be a different server instance. */
	private clearResultCache(method?: string): void {
		this.cacheEpoch++
		if (method === undefined) {
			this.resultCache.clear()
			return
		}
		for (const key of [...this.resultCache.keys()]) {
			if (key.startsWith(`${method}\u0000`)) this.resultCache.delete(key)
		}
	}

	/**
	 * Read a paged list to the end.
	 *
	 * The three list calls each sent an empty params object and returned
	 * the first page, never sending a cursor and never reading the one
	 * that came back. A server that pages its catalogue therefore
	 * contributed only its first page: the rest were never registered,
	 * never namespaced, never advertised — with no error, no warning and
	 * no drift signal, because drift compares page one against page one.
	 * The symptom is a model that does not use a tool it was told about,
	 * which reads as model incompetence rather than a client bug.
	 *
	 * The page cap is a runaway guard, not a limit anyone should reach: a
	 * server that keeps returning a cursor forever would otherwise loop
	 * until the process dies. Hitting it is loud, because a silently
	 * truncated catalogue is the failure being fixed here.
	 */
	private async listAllPages<T>(
		method: string,
		field: string,
		options?: MCPRequestOptions,
	): Promise<T[]> {
		const items: T[] = []
		let cursor: string | undefined

		for (let page = 1; ; page++) {
			const result = (await this.cachedRequest(
				method,
				cursor === undefined ? {} : { cursor },
				options,
			)) as Record<string, unknown>

			const batch = result[field]
			if (Array.isArray(batch)) items.push(...(batch as T[]))

			const next = result.nextCursor
			if (typeof next !== 'string' || next.length === 0) return items
			if (page >= MAX_LIST_PAGES) {
				throw new Error(
					`${method} did not stop paging after ${MAX_LIST_PAGES} pages (${items.length} items so far). Refusing to keep going rather than returning a catalogue that is silently missing the rest.`,
				)
			}
			cursor = next
		}
	}

	/**
	 * Returns an unsubscribe, mirroring {@link onLifecycle} below — a listener
	 * that cannot be removed keeps whatever it closes over (a discovery
	 * object, a logger, a caller's own state) referenced by this client for
	 * as long as the client lives, even after the listener's own owner is
	 * done with it.
	 */
	onNotification(handler: (method: string, params?: Record<string, unknown>) => void): () => void {
		this.notificationHandlers.push(handler)
		// A list may have changed between the first fetch and the subscription
		// acknowledgment. Reconcile when a listener joins an already-acknowledged
		// stream, as well as when a stream is acknowledged with listeners present.
		const subscription = this.modernSubscription
		if (subscription?.acknowledged) {
			queueMicrotask(() => {
				if (
					this.modernSubscription === subscription &&
					this.notificationHandlers.includes(handler)
				) {
					this.reconcileSubscription(subscription, handler)
				}
			})
		}
		return () => {
			const index = this.notificationHandlers.indexOf(handler)
			if (index >= 0) this.notificationHandlers.splice(index, 1)
		}
	}

	/**
	 * Watch this client come up, go down, or fail.
	 *
	 * `MCPLifecycleEvent` and `MCPEventListener` were declared with the rest
	 * of the MCP types and nothing ever emitted one, so a host could observe
	 * a server dying only by noticing that calls had started failing. The
	 * four transitions below already existed and already mutated `status`;
	 * this adds no state, it just says out loud what the client already
	 * knew.
	 *
	 * Returns an unsubscribe, the same shape `onNotification` above returns.
	 */
	onLifecycle(listener: MCPEventListener): () => void {
		this.lifecycleListeners.push(listener)
		return () => {
			const index = this.lifecycleListeners.indexOf(listener)
			if (index >= 0) this.lifecycleListeners.splice(index, 1)
		}
	}

	/**
	 * A listener that throws must not take the transport down with it.
	 *
	 * These fire from inside transport callbacks and from the failure path
	 * of `connect`, so an exception here would surface as a connection
	 * error — blaming the server for a bug in the host's own observer.
	 */
	private emitLifecycle(event: MCPLifecycleEvent): void {
		for (const listener of this.lifecycleListeners) {
			try {
				listener(event)
			} catch (err) {
				this.log.warn('MCP lifecycle listener threw', { 'exception.message': toErrorMessage(err) })
			}
		}
	}

	private createTransport(config: MCPTransportUnion): MCPTransport {
		switch (config.type) {
			case 'stdio':
				return new StdioTransport(config, this.log)
			case 'http-sse':
				return new HttpSseTransport(config, this.log)
			case 'streamable_http':
			case 'streamable-http':
				return new StreamableHttpTransport(config, this.log)
			default:
				throw new Error(`Unsupported MCP transport type: ${(config as MCPTransportUnion).type}`)
		}
	}

	/**
	 * Send a JSON-RPC request and wait for its reply, bounded by a timer.
	 *
	 * There was no timer at all. On `streamable_http` the pending promise
	 * happened to be bounded because `send()` awaits the fetch inside an
	 * aborted scope, but on **stdio** — the default for local servers —
	 * and on `http_sse` (whose reply arrives on a separate channel) a
	 * server that wedged left the promise pending forever. Combined with
	 * an executor that awaited tools unbounded, one unresponsive MCP
	 * server hung the whole turn with no error and no `turn_failed`: not a
	 * crash, just a process that stopped.
	 */
	private request(
		method: string,
		params: Record<string, unknown>,
		options?: MCPRequestOptions,
	): Promise<unknown> {
		// Refuse before allocating an id or asking the transport to do work.
		options?.signal?.throwIfAborted()
		const id = this.nextRequestId++
		const progressToken = method === 'tools/call' && options?.onProgress ? randomUUID() : undefined
		// Only a call that can receive progress can have its deadline extended.
		const extendable = this.resetTimeoutOnProgress && progressToken !== undefined
		// The 2026-07-28 convention for carrying a trace across a request: the
		// W3C keys in `_meta`. Only on that revision, and only when a span is
		// active; an older server is sent exactly what it always was.
		const trace = this.era?.kind === 'modern' ? getTraceContextHeaders() : {}
		const hasTrace = trace.traceparent !== undefined
		const requestParams =
			progressToken === undefined && !hasTrace
				? params
				: {
						...params,
						_meta: {
							...trace,
							...(params._meta as Record<string, unknown> | undefined),
							...(progressToken === undefined ? {} : { progressToken }),
						},
					}
		const envelope = buildEnvelope({
			era: this.era,
			method,
			params: requestParams,
			clientInfo: this.config.clientInfo ?? NAMZU_CLIENT_INFO,
			capabilities: this.clientCapabilities(),
			...this.paramHeaderBindings(method, params),
		})
		const message: MCPJsonRpcMessage = {
			jsonrpc: '2.0',
			id,
			method,
			params: envelope.params,
		}
		const transportController = new AbortController()
		let issued = false
		let settled = false
		let resolvePublic!: (value: unknown) => void
		let rejectPublic!: (reason: unknown) => void
		const result = new Promise<unknown>((resolve, reject) => {
			resolvePublic = resolve
			rejectPublic = reject
		})

		type Terminal = 'response' | 'failure' | 'caller' | 'timeout' | 'transport_closed'
		const entry = {
			resolve: (value: unknown) => settle('response', value),
			reject: (reason: unknown) => settle('failure', reason),
			abort: (reason: unknown) => settle('transport_closed', reason),
		}
		const onCallerAbort = (): void => {
			settle('caller', options?.signal?.reason)
		}
		let idleTimer: ReturnType<typeof setTimeout> | undefined
		let capTimer: ReturnType<typeof setTimeout> | undefined
		const cleanup = (): void => {
			clearTimeout(idleTimer)
			clearTimeout(capTimer)
			options?.signal?.removeEventListener('abort', onCallerAbort)
			if (this.pendingRequests.get(id) === entry) this.pendingRequests.delete(id)
			if (progressToken !== undefined) this.progressRequests.delete(progressToken)
		}
		const settle = (terminal: Terminal, value: unknown): boolean => {
			if (settled) return false
			settled = true
			// The terminal winner owns cleanup synchronously. In particular, a
			// response delivered from inside transport.send removes the abort
			// listener before that same send call can observe a later abort.
			cleanup()

			if (terminal === 'response') {
				resolvePublic(value)
				return true
			}

			rejectPublic(value)
			if (terminal === 'caller' || terminal === 'timeout' || terminal === 'transport_closed') {
				// Latch public settlement before aborting transport. An abort listener
				// may synchronously reject send() with a generic AbortError; it no
				// longer owns this request and cannot replace the first cause.
				transportController.abort(value)
			}
			if (
				issued &&
				method !== 'initialize' &&
				(terminal === 'caller' || terminal === 'timeout') &&
				this.sendsCancellationNotification()
			) {
				this.sendCancellation(
					id,
					terminal === 'caller' ? 'Caller cancelled request' : 'Request deadline expired',
				)
			}
			return true
		}
		const settleSendFailure = (reason: unknown): void => {
			// An HTTP transport may have a deliberately shorter deadline than
			// the JSON-RPC round-trip deadline. It is still a request timeout:
			// the peer may be working after this local POST wait ended, so the
			// correlated protocol cancellation remains required.
			if (reason instanceof Error && reason.name === 'TimeoutError') {
				settle('timeout', reason)
				return
			}
			entry.reject(reason)
		}

		this.pendingRequests.set(id, entry)
		const expire = (deadline: 'request' | 'idle' | 'total_cap'): void => {
			const limit =
				deadline === 'total_cap'
					? this.maxTotalTimeoutMs
					: deadline === 'request'
						? this.fixedDeadlineMs(method)
						: this.requestTimeoutMs
			const what =
				deadline === 'request'
					? `timed out after ${limit}ms`
					: deadline === 'idle'
						? `timed out after ${limit}ms with no progress`
						: `timed out at its total limit of ${limit}ms`
			const error = new Error(`MCP request "${method}" to "${this.config.serverName}" ${what}`)
			error.name = 'TimeoutError'
			this.log.warn('MCP request timed out', {
				'namzu.connector.server': this.config.serverName,
				'namzu.connector.method': method,
				'namzu.connector.timeout_ms': limit,
				'namzu.connector.deadline': deadline,
			})
			settle('timeout', error)
		}
		const armIdle = (): void => {
			clearTimeout(idleTimer)
			idleTimer = setTimeout(
				() => expire(extendable ? 'idle' : 'request'),
				extendable ? this.requestTimeoutMs : this.fixedDeadlineMs(method),
			)
		}
		if (progressToken !== undefined && options?.onProgress) {
			this.progressRequests.set(progressToken, {
				onProgress: options.onProgress,
				// A settled request has already cleared both timers and its
				// registration, so a late notification cannot re-arm anything.
				...(extendable ? { onAccepted: () => !settled && armIdle() } : {}),
			})
		}
		armIdle()
		if (extendable) {
			capTimer = setTimeout(() => expire('total_cap'), this.maxTotalTimeoutMs)
		}
		options?.signal?.addEventListener('abort', onCallerAbort, { once: true })
		// AbortSignal events are not replayed. This closes the listener-install
		// race before the request is issued.
		if (options?.signal?.aborted) {
			onCallerAbort()
			return result
		}

		try {
			issued = true
			const sending = this.transport.send(message, {
				signal: transportController.signal,
				...this.requestAuthorityHeaders(envelope.headers, options),
			})
			void sending.catch((err) => {
				settleSendFailure(err)
			})
		} catch (err) {
			settleSendFailure(err)
		}

		return result
	}

	/**
	 * `{ headers: {...} }` when the era produced any, `{}` otherwise —
	 * spread into a `send()` options object so a send with no era headers
	 * (a legacy era before 2025-06-18, and everything sent before an era is
	 * resolved) gets no `headers` key at all rather than one holding an
	 * empty object.
	 */
	private eraHeaderOptions(headers: Record<string, string>): {
		headers?: Record<string, string>
	} {
		return Object.keys(headers).length > 0 ? { headers } : {}
	}

	/**
	 * `{ paramHeaders }` for a `tools/call` whose tool asked for mirrored
	 * headers, `{}` for everything else — spread into the envelope input so
	 * every other request is built from exactly the object it was built from
	 * before this existed.
	 *
	 * Read from the last listing rather than passed down from `callTool`, so
	 * the bindings are the ones that came with the schema the caller was
	 * shown, whichever call site reached `request()`.
	 */
	private paramHeaderBindings(
		method: string,
		params: Record<string, unknown>,
	): { paramHeaders?: readonly McpParamHeaderBinding[] } {
		if (method !== 'tools/call' || typeof params.name !== 'string') return {}
		const bindings = this.toolParamHeaders.get(params.name)
		return bindings === undefined ? {} : { paramHeaders: bindings }
	}

	/**
	 * `request()`'s full per-send header authority: the era's own headers
	 * from `buildEnvelope`, this call's `MCPRequestOptions.headers` merged
	 * over them — a collision resolves to the caller's value, except on the
	 * headers the protocol itself owns — and this call's `bearerToken`, if
	 * given, applied last as `Authorization` so it overrides a same-named
	 * header from either of the other two sources.
	 *
	 * **The exception.** `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name`
	 * are not decoration: each mirrors a value the same request carries in
	 * its body — the negotiated version in
	 * `_meta['io.modelcontextprotocol/protocolVersion']`, the method, the
	 * target's name — and a conforming modern server rejects a header that
	 * disagrees with what it mirrors (`-32020`, HeaderMismatch). Letting a
	 * caller's value win there would make the mismatched pair
	 * {@link buildEnvelope} exists to render unconstructible constructible
	 * again one layer up, and the failure would reach the host as an opaque
	 * 400 with nothing pointing at the header that caused it. So a caller
	 * header colliding with one of {@link CANONICAL_MCP_REQUEST_HEADERS} is
	 * refused and warn-logged, naming it — in EVERY era, including a legacy
	 * one old enough that {@link buildEnvelope} puts no headers of its own
	 * on this request. Matching ignores case, because HTTP field names are
	 * case-insensitive and `{ 'mcp-protocol-version': … }` alongside the
	 * era's `MCP-Protocol-Version` would otherwise reach the wire as one
	 * field holding both values, comma-joined.
	 *
	 * Every other header a caller sends is untouched, in both eras.
	 *
	 * `notify()` and `sendCancellation()` are internal, not caller-facing,
	 * so they carry era headers alone — only a public request the caller
	 * shaped can carry a per-call header or token.
	 *
	 * Returns `{}`, never `{ headers: undefined }`, when nothing applies, so
	 * the zero-option path stays the exact object shape `request()` sent
	 * before any of this existed.
	 */
	private requestAuthorityHeaders(
		eraHeaders: Record<string, string>,
		options?: MCPRequestOptions,
	): {
		headers?: Record<string, string>
	} {
		const hasEraHeaders = Object.keys(eraHeaders).length > 0
		if (!hasEraHeaders && !options?.headers && !options?.bearerToken) return {}
		const headers: Record<string, string> = { ...eraHeaders }
		const protocolOwned = new Set([
			...CANONICAL_MCP_REQUEST_HEADERS,
			...Object.keys(eraHeaders).map((name) => name.toLowerCase()),
		])
		for (const [name, value] of Object.entries(options?.headers ?? {})) {
			if (protocolOwned.has(name.toLowerCase())) {
				this.log.warn('Refused a per-request MCP header the protocol owns', {
					'namzu.connector.server': this.config.serverName,
					'namzu.mcp.header': name,
					'namzu.mcp.era': this.era?.kind ?? 'unresolved',
				})
				continue
			}
			headers[name] = value
		}
		if (options?.bearerToken) headers.Authorization = `Bearer ${options.bearerToken}`
		return { headers }
	}

	/**
	 * Does a cancelled request on THIS connection owe the peer a
	 * `notifications/cancelled`?
	 *
	 * Everywhere except modern Streamable HTTP, yes. There, no: closing the
	 * SSE response stream IS the cancellation signal, so the notification is
	 * a second, redundant POST — and one the spec does not ask for. stdio
	 * has no stream to close, so it still sends it, in every era.
	 *
	 * This predicate is the ONLY thing the modern era changes about
	 * cancellation. The ordering guarantees in `request()` — who owns
	 * cleanup, which cause wins, when the transport is aborted — are
	 * untouched.
	 */
	private sendsCancellationNotification(): boolean {
		if (this.era?.kind !== 'modern') return true
		return this.config.transport.type === 'stdio'
	}

	/** Ask the peer to stop without letting cleanup become another hanging request. */
	private sendCancellation(id: string | number, reason: string): void {
		const envelope = buildEnvelope({
			era: this.era,
			method: 'notifications/cancelled',
			params: { requestId: id, reason },
			clientInfo: this.config.clientInfo ?? NAMZU_CLIENT_INFO,
			capabilities: this.clientCapabilities(),
		})
		const controller = new AbortController()
		this.cancellationControllers.add(controller)
		const timer = setTimeout(() => {
			const error = new Error('MCP cancellation notification timed out')
			error.name = 'TimeoutError'
			controller.abort(error)
			this.cancellationControllers.delete(controller)
		}, CANCEL_NOTIFICATION_TIMEOUT_MS)
		timer.unref?.()
		let sending: Promise<void>
		try {
			sending = this.transport.send(
				{
					jsonrpc: '2.0',
					method: 'notifications/cancelled',
					params: envelope.params,
				},
				{ signal: controller.signal, ...this.eraHeaderOptions(envelope.headers) },
			)
		} catch (err) {
			clearTimeout(timer)
			this.cancellationControllers.delete(controller)
			this.log.debug('Failed to send MCP cancellation notification', {
				'exception.message': toErrorMessage(err),
			})
			return
		}
		void sending
			.catch((err) => {
				this.log.debug('Failed to send MCP cancellation notification', {
					'exception.message': toErrorMessage(err),
				})
			})
			.finally(() => {
				clearTimeout(timer)
				this.cancellationControllers.delete(controller)
			})
	}

	private abortCancellations(reason: unknown): void {
		for (const controller of this.cancellationControllers) controller.abort(reason)
		this.cancellationControllers.clear()
	}

	/**
	 * Fail every in-flight request with the same reason.
	 *
	 * Previously only `disconnect()` did this, so a transport that dropped
	 * on its own — process exit, socket reset, server crash — left callers
	 * waiting on promises that could never settle.
	 */
	private rejectAllPending(reason: string): void {
		if (this.pendingRequests.size === 0) return
		this.log.warn('Failing in-flight MCP requests', {
			'namzu.connector.server': this.config.serverName,
			'namzu.connector.count': this.pendingRequests.size,
			'namzu.connector.reason': reason,
		})
		for (const pending of [...this.pendingRequests.values()]) {
			pending.abort(new Error(reason))
		}
	}

	private async notify(method: string, params: Record<string, unknown>): Promise<void> {
		const envelope = buildEnvelope({
			era: this.era,
			method,
			params,
			clientInfo: this.config.clientInfo ?? NAMZU_CLIENT_INFO,
			capabilities: this.clientCapabilities(),
		})
		const message: MCPJsonRpcMessage = {
			jsonrpc: '2.0',
			method,
			params: envelope.params,
		}
		await this.transport.send(message, this.eraHeaderOptions(envelope.headers))
	}

	private handleMessage(message: MCPJsonRpcMessage): void {
		if (message.method === 'notifications/progress' && message.id === undefined) {
			this.handleProgressNotification(message.params)
		}
		if (this.handleModernSubscriptionMessage(message)) return
		if (message.id !== undefined) {
			const pending = this.pendingRequests.get(message.id)
			if (pending) {
				if (message.error) {
					pending.reject(protocolErrorFromReply(message.error))
				} else {
					pending.resolve(message.result)
				}
				return
			}
		}

		if (message.method === 'notifications/cancelled' && message.id === undefined) {
			const requestId = message.params?.requestId
			if (typeof requestId === 'string' || typeof requestId === 'number') {
				this.elicitationControllers.get(requestId)?.abort(new Error('Withdrawn by the server'))
			}
		}

		if (message.method && message.id === undefined) {
			this.invalidateCacheFor(message.method, message.params)
			for (const handler of this.notificationHandlers) {
				handler(message.method, message.params)
			}
			return
		}

		// A frame carrying BOTH an id and a method is a server-initiated
		// REQUEST — `sampling/createMessage`, `elicitation/create`,
		// `roots/list`, `ping`. It matched neither branch above and was
		// dropped on the floor, so a spec-current server sat waiting for a
		// reply that would never come, which looks exactly like a hang.
		// Answer honestly: we do not implement these yet.
		if (
			message.method === 'elicitation/create' &&
			message.id !== undefined &&
			this.config.onElicitation &&
			this.era?.kind === 'legacy'
		) {
			void this.answerElicitation(message.id, message.params)
			return
		}
		// `ping` is part of every revision before 2026-07-28 and must be answered
		// with an empty result; a server that gets an error back may decide the
		// connection is dead. The newest revision removed it.
		if (message.method === 'ping' && message.id !== undefined && this.era?.kind === 'legacy') {
			void this.transport.send({ jsonrpc: '2.0', id: message.id, result: {} }).catch((err) => {
				this.log.debug('Failed to send ping reply', { 'exception.message': toErrorMessage(err) })
			})
			return
		}
		if (
			message.method === 'roots/list' &&
			message.id !== undefined &&
			this.config.roots &&
			this.era?.kind === 'legacy'
		) {
			let roots: readonly MCPRoot[] = []
			try {
				roots = this.config.roots()
			} catch (err) {
				this.log.debug('Roots provider failed', { 'exception.message': toErrorMessage(err) })
			}
			void this.transport
				.send({ jsonrpc: '2.0', id: message.id, result: { roots: [...roots] } })
				.catch((err) => {
					this.log.debug('Failed to send roots/list reply', {
						'exception.message': toErrorMessage(err),
					})
				})
			return
		}
		if (message.method && message.id !== undefined) {
			this.log.warn('Declining unsupported server-initiated MCP request', {
				'namzu.connector.server': this.config.serverName,
				'namzu.connector.method': message.method,
			})
			void this.transport
				.send({
					jsonrpc: '2.0',
					id: message.id,
					error: {
						code: JSON_RPC_METHOD_NOT_FOUND,
						message: `Method not found: ${message.method}`,
					},
				})
				.catch((err) => {
					this.log.debug('Failed to send method-not-found reply', {
						'exception.message': toErrorMessage(err),
					})
				})
		}
	}

	/**
	 * Answer one `elicitation/create`: form mode goes to the host's handler,
	 * anything else is refused as invalid params so the server is never left
	 * waiting. Only the action is logged, never the values the person typed.
	 */
	private async answerElicitation(
		id: string | number,
		params: Record<string, unknown> | undefined,
	): Promise<void> {
		const handler = this.config.onElicitation
		const reply = (body: { result: unknown } | { error: { code: number; message: string } }) =>
			this.transport.send({ jsonrpc: '2.0', id, ...body }).catch((err) => {
				this.log.debug('Failed to send elicitation reply', {
					'exception.message': toErrorMessage(err),
				})
			})
		const schema = params?.requestedSchema
		const isForm = params?.mode === undefined || params.mode === 'form'
		if (
			!handler ||
			!isForm ||
			typeof params?.message !== 'string' ||
			typeof schema !== 'object' ||
			schema === null
		) {
			await reply({
				error: {
					code: JSON_RPC_INVALID_PARAMS,
					message: isForm ? 'Invalid elicitation request' : 'Only form elicitation is supported',
				},
			})
			return
		}
		const controller = new AbortController()
		this.elicitationControllers.set(id, controller)
		this.cancellationControllers.add(controller)
		let result: MCPElicitationResult
		try {
			result = await handler(
				{
					serverName: this.config.serverName,
					message: params.message,
					requestedSchema: schema as MCPElicitationRequest['requestedSchema'],
				},
				{ signal: controller.signal },
			)
		} catch (err) {
			this.log.warn('Elicitation handler failed', { 'exception.message': toErrorMessage(err) })
			result = { action: 'cancel' }
		} finally {
			this.elicitationControllers.delete(id)
			this.cancellationControllers.delete(controller)
		}
		// The server withdrew the request: it is no longer listening.
		if (controller.signal.aborted) return
		this.log.info('Elicitation answered', {
			'namzu.connector.server': this.config.serverName,
			'namzu.connector.elicitation.action': result.action,
		})
		await reply({ result: result.action === 'accept' ? result : { action: result.action } })
	}

	private handleProgressNotification(params: Record<string, unknown> | undefined): void {
		const token = params?.progressToken
		if (typeof token !== 'string') return
		const pending = this.progressRequests.get(token)
		if (!pending) return
		const progress = params?.progress
		if (typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0) return
		if (pending.lastProgress !== undefined && progress <= pending.lastProgress) return
		pending.lastProgress = progress
		// Re-arms before the callback runs, so a throwing `onProgress` still
		// counts as progress; the total cap bounds that.
		pending.onAccepted?.()
		const total = params?.total
		const message = progressMessage(params?.message)
		const update: MCPProgressUpdate = {
			progress,
			...(typeof total === 'number' && Number.isFinite(total) && total > 0 ? { total } : {}),
			...(message === undefined ? {} : { message }),
		}
		try {
			pending.onProgress(update)
		} catch (error) {
			this.log.warn('MCP progress listener threw', {
				'exception.message': toErrorMessage(error),
			})
		}
	}

	/**
	 * The modern subscription stream is authority-scoped by its request ID.
	 * A bare or wrong-ID list_changed notification must not refresh a live
	 * toolset, and no event may precede its acknowledgment.
	 */
	private handleModernSubscriptionMessage(message: MCPJsonRpcMessage): boolean {
		if (this.era?.kind !== 'modern') return false
		const subscription = this.modernSubscription
		if (subscription && message.id === subscription.id) {
			if (message.error?.code === JSON_RPC_METHOD_NOT_FOUND) {
				this.log.warn('Modern MCP subscription rejected; live updates stopped until reconnection', {
					'namzu.connector.server': this.config.serverName,
					'namzu.connector.reason': `MCP error ${message.error.code}: ${message.error.message}`,
				})
			}
			this.finishModernSubscription(
				subscription,
				message.error
					? `server rejected subscription: ${message.error.message}`
					: 'server closed stream',
				false,
				message.error?.code !== JSON_RPC_METHOD_NOT_FOUND && message.error !== undefined,
			)
			return true
		}
		const method = message.method
		if (!method) return false
		const isAck = method === 'notifications/subscriptions/acknowledged'
		const kind: ListChangeKind | undefined = Object.hasOwn(SUBSCRIPTION_NOTIFICATIONS, method)
			? SUBSCRIPTION_NOTIFICATIONS[method as keyof typeof SUBSCRIPTION_NOTIFICATIONS]
			: undefined
		const isSubscribedEvent =
			isAck || kind !== undefined || method === 'notifications/resources/updated'
		if (!isSubscribedEvent) return false
		const meta = message.params?._meta
		const id =
			meta && typeof meta === 'object' && !Array.isArray(meta)
				? (meta as Record<string, unknown>)[SUBSCRIPTION_ID_META_KEY]
				: undefined
		if (!subscription || id !== subscription.id || message.id !== undefined) {
			this.log.warn('Ignoring MCP subscription notification without the active subscription ID', {
				'namzu.connector.server': this.config.serverName,
				'namzu.connector.method': method,
			})
			return true
		}
		if (isAck) {
			if (subscription.acknowledged) {
				this.finishModernSubscription(subscription, 'duplicate acknowledgment', true)
				return true
			}
			const acknowledged = acknowledgedFilter(message.params?.notifications, subscription.requested)
			if (!acknowledged) {
				this.finishModernSubscription(subscription, 'invalid acknowledgment filter', true)
				return true
			}
			subscription.acknowledged = acknowledged
			clearTimeout(subscription.ackTimer)
			// A change may have landed before the stream went live.
			for (const [notification, acknowledgedKind] of Object.entries(SUBSCRIPTION_NOTIFICATIONS)) {
				if (acknowledged[acknowledgedKind]) this.invalidateCacheFor(notification)
			}
			for (const handler of [...this.notificationHandlers]) {
				this.reconcileSubscription(subscription, handler)
			}
			return true
		}
		if (!subscription.acknowledged) {
			this.finishModernSubscription(
				subscription,
				'notification arrived before acknowledgment',
				true,
			)
			return true
		}
		if (method === 'notifications/resources/updated') {
			const uri = message.params?.uri
			if (
				typeof uri === 'string' &&
				subscription.acknowledged.resourceSubscriptions?.includes(uri) === true
			) {
				this.invalidateCacheFor(method, message.params)
				for (const handler of [...this.notificationHandlers]) handler(method, message.params)
				return true
			}
		}
		if (!kind || subscription.acknowledged[kind] !== true) {
			this.log.warn('Ignoring unrequested MCP subscription notification', {
				'namzu.connector.server': this.config.serverName,
				'namzu.connector.method': method,
			})
			return true
		}
		this.invalidateCacheFor(method, message.params)
		for (const handler of [...this.notificationHandlers]) handler(method, message.params)
		return true
	}

	/** Re-list once when a subscription becomes live; it may have missed a change while opening. */
	private reconcileSubscription(
		subscription: ModernSubscription,
		handler: (method: string, params?: Record<string, unknown>) => void,
	): void {
		if (this.modernSubscription !== subscription) return
		for (const [method, kind] of Object.entries(SUBSCRIPTION_NOTIFICATIONS)) {
			if (subscription.acknowledged?.[kind]) {
				this.invalidateCacheFor(method)
				handler(method)
			}
		}
	}

	private requireConnected(): void {
		if (this.status !== 'connected') {
			throw new Error(
				`MCPClient "${this.config.serverName}" is not connected (status: ${this.status})`,
			)
		}
	}
}
