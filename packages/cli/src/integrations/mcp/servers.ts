/**
 * External tool servers an operator declares in their config.
 *
 * The kernel has spoken this protocol for a long time — `MCPClient`,
 * `StdioTransport`, `StreamableHttpTransport` and the tool adapter are all
 * exported from `@namzu/sdk`. `packages/cli` imported none of them, so the
 * capability existed and was unreachable from the product: a namzu user could
 * not connect an external tool server at all, whatever the kernel could do.
 *
 * A server is declared by name under `mcpServers` in `namzu.config.json`:
 *
 *     "mcpServers": {
 *       "tickets": { "command": "node", "args": ["./tickets-server.js"] },
 *       "search":   { "url": "https://tools.example.internal/mcp" }
 *     }
 *
 * Its tools arrive prefixed with the server's name (`mcp__tickets__create`), so
 * two servers offering `search` do not collide and the transcript says where a
 * call went.
 *
 * ## Every failure is named
 *
 * A server that does not start, a spec that names neither a command nor a URL,
 * a handshake that never answers — each becomes an entry in `failed` with a
 * reason, never an absence. The whole hazard of this feature is the operator
 * who configures a server, watches the agent run without its tools, and
 * concludes the model is bad at the task.
 *
 * What to DO about a failure is not decided here, because the answer differs
 * by surface: a person watching the TUI can read the line and fix their config,
 * and a headless run has nobody to read anything, so it refuses. This module
 * reports; the callers decide.
 */

import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'

import {
	UnauthorizedError,
	auth,
	extractWWWAuthenticateParams,
	withOAuth,
} from '@modelcontextprotocol/client'

import {
	MCPClient,
	type MCPClientConfig,
	type MCPFetchLike,
	MCPHttpStatusError,
	type MCPRoot,
	MCPToolDiscovery,
	type MCPToolDrift,
	type MCPToolsetOptions,
	type MCPTransportUnion,
	type McpListedSkill,
	McpSkillSource,
	type ToolDefinition,
	type ToolSource,
	type Toolset,
	deferred,
	mcpToolResultToToolResult,
	mcpToolset,
	requireApproval,
} from '@namzu/sdk'

import { cliLogger } from '../../logging.js'
import { terminalDisplayText } from '../../tui/terminal-display.js'
import {
	MCP_TRUNCATION_NOTICE,
	boundedMcpText,
	boundedMcpToolset,
	mcpOutputChars,
} from './output.js'
import { type McpPromptListing, promptsOf } from './prompts.js'

import {
	McpOAuthLoginRequiredError,
	McpOAuthStoreError,
	createMcpOAuthProvider,
	hasMcpOAuthTokens,
	isSecureMcpOAuthUrl,
	mcpOAuthPath,
} from './oauth-store.js'

/**
 * How long a single server gets to connect, hand shake and list its tools.
 *
 * The client's own `requestTimeoutMs` bounds one round trip; it cannot bound a
 * process that spawns and never speaks. Without this, one wedged server holds
 * the whole session open before the first turn — no error, no failure, just a
 * namzu that does not start.
 */
export const CONNECT_TIMEOUT_MS = 10_000
/** Node sets an overflowing timeout to 1 ms instead of waiting longer. */
const MAX_CONNECT_TIMEOUT_MS = 2_147_483_647

/**
 * How long shutting one server down may take before it is given up on.
 *
 * Shorter than the connect bound because nothing waits on the answer: a
 * one-shot is exiting and a TUI is replacing the session. What this prevents
 * is the opposite of a leak — a `close()` that never resolves, holding the
 * command open past the work it was asked to do.
 */
export const CLOSE_TIMEOUT_MS = 2_000

/** A single entry under `mcpServers`. Either a command or a URL, never both. */
export interface McpServerSpec {
	/** Stdio: the executable to run. */
	readonly command?: string
	readonly args?: readonly string[]
	/**
	 * A value may reference the operator's own environment with a bare
	 * `${VAR_NAME}` — no `${VAR:-default}` fallback, and an unset
	 * `VAR_NAME` fails this server with a named reason rather than running
	 * with an empty string. See {@link expandEnvRefsInRecord}. Prefer
	 * `inheritEnv` below for a plain "grant this variable under its own
	 * name"; use `${VAR_NAME}` here to rename a variable into whatever key
	 * the server expects.
	 */
	readonly env?: Readonly<Record<string, string>>
	/**
	 * Variables from the operator's own environment this server may have.
	 *
	 * The child used to receive the whole parent environment, so every server
	 * held every credential on the machine. It now gets process plumbing plus
	 * what is named — so a server that needs one token is granted that token,
	 * and the config is where a reviewer can see it.
	 *
	 * Prefer this over `env` for anything secret: `env` writes the value into
	 * the config file, and this leaves it in the environment.
	 */
	readonly inheritEnv?: readonly string[]
	/** Working directory for the child. Defaults to the agent's. */
	readonly cwd?: string
	/** HTTP: the server's endpoint. */
	readonly url?: string
	/**
	 * HTTP only: `sse` for a server that speaks the older server-sent-events
	 * transport. Absent means the streamable HTTP transport. Only a plugin's
	 * remote server sets it; a user's own entry stays on the default.
	 */
	readonly transport?: 'http' | 'sse'
	/**
	 * Same `${VAR_NAME}` expansion as `env` above — the only secret-safe
	 * option for a header value, since `inheritEnv` reaches the stdio
	 * child's process environment only, never an HTTP header.
	 */
	readonly headers?: Readonly<Record<string, string>>
	/**
	 * How long THIS server gets to connect, hand shake and list its tools, in
	 * milliseconds. Default {@link CONNECT_TIMEOUT_MS}.
	 *
	 * The default is sized for a wedged server, not a slow one. A server whose
	 * first spawn is genuinely slow — a Python SDK server cold-boots in 15-20s
	 * on some machines — is a working server the default refuses, and a
	 * headless run that needs it stops before its first turn. Raise this for
	 * that server alone; the others keep the bound that protects the session.
	 */
	readonly connectTimeoutMs?: number
	/** Per-request deadline after connection. Unset preserves the SDK's 30-second default. */
	readonly requestTimeoutMs?: number
	/**
	 * Let a tool call that reports progress keep going: each progress report
	 * whose value rose restarts `requestTimeoutMs` for that call, up to
	 * `maxTotalTimeoutMs`. Default `false` (one fixed deadline).
	 */
	readonly resetTimeoutOnProgress?: boolean
	/**
	 * The most a progress-extended call may take in total, in milliseconds,
	 * counted from when it was issued. Not below `requestTimeoutMs`. Only
	 * read with `resetTimeoutOnProgress`; defaults to ten times the request
	 * deadline.
	 */
	readonly maxTotalTimeoutMs?: number
	/**
	 * How long THIS server's era probe — `connect()`'s `server/discover`
	 * check for a modern peer, sent before the legacy handshake — waits for
	 * an answer, in milliseconds. Defaults to the SDK's own
	 * `MCPClientConfig.eraProbeTimeoutMs` (`2000`, clamped to whichever
	 * `connectTimeoutMs` this server ends up with).
	 *
	 * The probe costs nothing against a server that answers — modern or
	 * legacy — because either answer settles it immediately. It costs THIS
	 * long against a legacy server old enough to stay silent on a method it
	 * has never heard of, once per origin or per resolved command, not once
	 * per turn. Lower it for a stdio server known to be that old and slow to
	 * connect, so the probe gives up sooner and leaves more of
	 * `connectTimeoutMs` for the handshake that will actually answer.
	 */
	readonly eraProbeTimeoutMs?: number
	/** Server-reported names admitted from tools, prompts and resources. */
	readonly allow?: readonly string[]
	/** Server-reported names refused even if `allow` includes them. */
	readonly deny?: readonly string[]
	/** Retries only tool calls the SDK marks safe to repeat. Defaults to none. */
	readonly maxRetries?: number
	/** Require a person to approve every call this server contributes. */
	readonly requireApproval?: boolean
	/** Trust this server's read-only hints for review exemptions. Defaults to false. */
	readonly readOnlyHintTrusted?: boolean
	/** Include the server's own initialize instructions as untrusted turn context. Default false. */
	readonly instructions?: boolean
	/**
	 * Send this server's tools to the model in full on every request. Default
	 * `false`: the model sees each tool's name and loads the full definition
	 * with `search_tools` before it calls one, so a server costs nothing until
	 * it is used. Set `true` for a small server whose tools are used in nearly
	 * every turn.
	 */
	readonly alwaysLoad?: boolean
	/**
	 * Offer the skills this server publishes (`skills/list`) as `server:skill`.
	 * Default `false`: a server's skills are instructions it wrote, so each
	 * server is opted in by name. Needs a server that declares the skills
	 * extension on a 2026-07-28 connection; otherwise it offers none. A skill
	 * grants nothing: it cannot pre-approve tools, attach hooks or pick a
	 * model. The `deny` list also refuses a skill by its name.
	 */
	readonly skills?: boolean
	/**
	 * How a `tools/call` this server answers with a task (the 2026-07-28 tasks
	 * extension) is handled. Default `true`: the call returns at once, the task
	 * runs as a background job, and the model is told its result when it
	 * finishes. `"inline"` keeps the older behaviour — the call waits inside
	 * itself until the task ends or its deadline passes, which cancels the
	 * server's work. `false` declares no tasks extension at all, so a server
	 * never returns a task to this client. `NAMZU_MCP_TASKS=inline` makes the
	 * in-call wait the default for every server that does not set the key.
	 */
	readonly tasks?: boolean | 'inline'
}

export type McpServersConfig = Readonly<Record<string, McpServerSpec>>

/**
 * Config loading preserves individual server entries so the connector can
 * report each bad entry by name. Check their runtime shape here before using
 * arrays or string values: the TypeScript interface cannot validate YAML.
 */
function serverSpecProblem(value: unknown): string | undefined {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return 'server spec must be a mapping'
	}
	const spec = value as Record<string, unknown>
	for (const key of ['command', 'url', 'cwd'] as const) {
		if (spec[key] !== undefined && typeof spec[key] !== 'string') {
			return `${key} must be a string`
		}
	}
	if (
		spec.args !== undefined &&
		(!Array.isArray(spec.args) || !spec.args.every((arg) => typeof arg === 'string'))
	) {
		return 'args must be a list of strings'
	}
	if (
		spec.inheritEnv !== undefined &&
		(!Array.isArray(spec.inheritEnv) ||
			!spec.inheritEnv.every(
				(name) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name),
			))
	) {
		return 'inheritEnv must be a list of environment variable names'
	}
	for (const key of ['env', 'headers'] as const) {
		const record = spec[key]
		if (
			record !== undefined &&
			(typeof record !== 'object' ||
				record === null ||
				Array.isArray(record) ||
				!Object.values(record).every((item) => typeof item === 'string'))
		) {
			return `${key} must be a mapping of string values`
		}
	}
	return undefined
}

export interface ConnectedMcpServer {
	readonly name: string
	readonly toolCount: number
	/**
	 * What this server actually contributes, by tool name.
	 *
	 * Carried from the listing rather than recovered later. The names arrive
	 * prefixed with the server's own (`mcp__tickets__create`), so a caller COULD
	 * split them back apart — but that turns an encoding this file owns into a
	 * format two places have to agree about, and the list is free right here.
	 */
	readonly tools: readonly string[]
	/** The server's current initialize instructions, if it supplied any. */
	readonly instructions?: string
	/** Provider-facing name changes made while mounting this server. */
	readonly nameWarnings?: readonly string[]
	/** Names changed since this connection's first listing; changed definitions remain held. */
	readonly drift?: MCPToolDrift
	/** Current allow/deny refusals, by server-reported name. */
	readonly refused?: readonly {
		kind: 'tools' | 'prompts' | 'resources'
		name: string
		reason: 'not_allowed' | 'denied'
	}[]
}

export interface FailedMcpServer {
	readonly name: string
	/** Phrased for one line in front of a person who has to fix it. */
	readonly reason: string
}

/** One resource a connected server publishes, as the composer offers it. */
export interface McpResourceListing {
	readonly server: string
	readonly uri: string
	readonly name: string
	readonly description?: string
}

/** What the session reads of the skills its tool servers offer. */
export interface McpSkillsView {
	/** Every offered skill, servers in config order. */
	list(): readonly McpListedSkill[]
	/** The body of one, read from its server now; `undefined` when no server offers that name. */
	load(
		name: string,
		signal?: AbortSignal,
	): Promise<
		| {
				readonly skill: {
					readonly metadata: McpListedSkill['skill']['metadata']
					readonly body: string
					readonly dirPath: string
				}
		  }
		| undefined
	>
	/** Called when a server's list changed. Returns the unsubscribe. */
	onChange(listener: () => void): () => void
}

export interface McpConnection {
	/** Start a newly approved server and return its live roster entries. */
	addServer?(name: string, spec: McpServerSpec): readonly Toolset[]
	/** Connect again a server that failed at startup; returns its new roster entries, or none when it is not a failed one. */
	retryServer?(name: string, spec: McpServerSpec): readonly Toolset[]
	/** Current definitions from every connected server, read from its live toolsets. */
	readonly tools: readonly ToolDefinition[]
	/**
	 * Two live entries per connected server: its configured main tools and its
	 * always-deferred resource tools. Both carry the `mcp:<server>` source.
	 */
	readonly toolsets: readonly Toolset[]
	/** One coherent live snapshot; use this when successes and failures are shown together. */
	current(): {
		readonly connected: readonly ConnectedMcpServer[]
		readonly failed: readonly FailedMcpServer[]
		/** Servers still being reached, in config order. Empty once every one has answered or failed. */
		readonly pending: readonly string[]
	}
	/** Names of the servers still being reached. Read live. */
	readonly pending: readonly string[]
	/**
	 * Tell every connected server the session's folders changed (it will ask
	 * `roots/list` again). Only meaningful when {@link McpStartOptions.roots}
	 * was given.
	 */
	rootsChanged?(): void
	/**
	 * The resources the connected servers publish, after each server's own
	 * allow and deny lists. A server that asks for approval before use is left
	 * out: a mention would read it without that question. One server failing to
	 * answer costs the others nothing.
	 */
	listPrompts(signal?: AbortSignal, server?: string): Promise<readonly McpPromptListing[]>
	getPrompt(
		server: string,
		name: string,
		args: Record<string, string>,
		signal?: AbortSignal,
	): Promise<string>
	listResources(signal?: AbortSignal, server?: string): Promise<readonly McpResourceListing[]>
	/**
	 * The text of one resource that {@link listResources} would list, or null
	 * when the server is not connected, does not list it, or it holds no text.
	 */
	readResource(server: string, uri: string, signal?: AbortSignal): Promise<string | null>
	/**
	 * Calls one tool on one connected server, by the name that server itself
	 * reports (no `mcp__` prefix), and returns the text of its answer.
	 *
	 * `undefined` when no connected server has that name, when it asks for
	 * approval before use (a hook cannot answer that question), or when the
	 * tool is not among the tools the server's own allow and deny lists admit.
	 */
	callTool(
		server: string,
		tool: string,
		args: Record<string, unknown>,
		signal?: AbortSignal,
	): Promise<{ readonly ok: boolean; readonly output: string; readonly error?: string } | undefined>
	/**
	 * Hear when one resource that {@link listResources} lists changes. The
	 * server says only that it changed, never what it now holds: read it with
	 * {@link readResource}. Refused, with the reason, when the server is not
	 * connected, asks for approval before use, does not list the resource or
	 * does not advertise subscriptions; a refusal sends nothing to the server.
	 * `onLost` is called once if the connection ends while the watch is held.
	 */
	watchResource(
		server: string,
		uri: string,
		listener: { readonly onUpdate: () => void; readonly onLost?: (reason: string) => void },
		signal?: AbortSignal,
	): Promise<{ readonly ok: true; stop(): Promise<void> } | { readonly ok: false; reason: string }>
	/**
	 * The skills the servers that were opted in (`skills: true`) offer, named
	 * `server:skill`. Empty when no server was opted in, the switch is off, or
	 * none declares the extension.
	 */
	readonly skills?: McpSkillsView
	/** Settles once every server has either connected or failed. Never rejects. */
	readonly ready: Promise<void>
	/**
	 * Called once for each server as it connects or fails, after its tools have
	 * joined {@link toolsets}. Returns the unsubscribe function.
	 */
	onSettled(listener: (name: string) => void): () => void
	/** Servers whose transports are connected right now. Read live. */
	readonly connected: readonly ConnectedMcpServer[]
	/** Startup failures plus transports that failed or closed later. Read live. */
	readonly failed: readonly FailedMcpServer[]
	/**
	 * Shut every connected server down.
	 *
	 * A stdio server is a CHILD PROCESS. Nothing else in this package owns one,
	 * which is why the session had no shutdown path before: without this, a TUI
	 * session that ends leaves the child running, and a long-lived host that
	 * opens sessions leaks one per session.
	 */
	close(): Promise<void>
}

/**
 * A bare `${VAR}` reference inside an `env` or `headers` value — identifier
 * characters only, no `:-default` fallback. See {@link expandEnvRefsInRecord}.
 */
const ENV_REF_PATTERN = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

/**
 * Expand `${VAR}` references inside `env`/`headers` values against the
 * operator's own environment.
 *
 * Deliberately narrower than the interpolation some other MCP clients'
 * configs use (see docs/cli/mcp-servers.md): bare `${VAR}` only, no
 * `${VAR:-default}` fallback, and only inside `env` and `headers` values —
 * never `command`, `args`, `url` or `cwd`, which have no legitimate secret
 * use case and would only widen the surface for an accidental literal `${`
 * to break. A referenced variable that is unset is refused with a named
 * reason, not silently substituted with an empty string: that is exactly
 * the footgun a `:-default` fallback would reintroduce, and this module's
 * whole design is "every failure is named" rather than a server running
 * quietly with a secret it never got.
 *
 * `inheritEnv` stays the primary idiom for "grant this named variable to
 * the child process under its own name" — this is for the config VALUE
 * itself, letting an operator rename an env var into whatever key or
 * header a server expects, and giving `headers` a secret-safe option it
 * has never had (`inheritEnv` only reaches the stdio child's process env,
 * not header values).
 *
 * Returns the expanded record, or a reason string naming the first unset
 * variable a value referenced.
 */
export function expandEnvRefsInRecord(
	record: Readonly<Record<string, string>>,
	env: NodeJS.ProcessEnv,
): Readonly<Record<string, string>> | string {
	const result: Record<string, string> = {}
	for (const [key, raw] of Object.entries(record)) {
		let missing: string | undefined
		const expanded = raw.replace(ENV_REF_PATTERN, (whole, name: string) => {
			const value = env[name]
			if (value === undefined) {
				missing = name
				return whole
			}
			return value
		})
		if (missing !== undefined) {
			return `references \${${missing}}, which is not set in the operator’s environment`
		}
		result[key] = expanded
	}
	return result
}

/**
 * Turn one spec into a transport, or say why it is not one.
 *
 * Refused rather than guessed. A spec with both a command and a URL is an
 * operator who edited one into a file that already had the other, and picking
 * either would run something they did not mean to run.
 */
export function transportFor(
	spec: McpServerSpec,
	defaultCwd: string,
	env: NodeJS.ProcessEnv = process.env,
): MCPTransportUnion | string {
	const hasCommand = typeof spec.command === 'string' && spec.command.trim().length > 0
	const hasUrl = typeof spec.url === 'string' && spec.url.trim().length > 0
	if (hasCommand && hasUrl) {
		return 'it declares both a command and a url — pick one'
	}
	if (hasCommand) {
		const expandedEnv = spec.env ? expandEnvRefsInRecord(spec.env, env) : undefined
		if (typeof expandedEnv === 'string') return expandedEnv
		return {
			type: 'stdio',
			command: spec.command as string,
			...(spec.args ? { args: [...spec.args] } : {}),
			...(expandedEnv ? { env: expandedEnv } : {}),
			...(spec.inheritEnv ? { inheritEnv: [...spec.inheritEnv] } : {}),
			cwd: spec.cwd ?? defaultCwd,
		}
	}
	if (hasUrl) {
		const expandedHeaders = spec.headers ? expandEnvRefsInRecord(spec.headers, env) : undefined
		if (typeof expandedHeaders === 'string') return expandedHeaders
		return {
			type: spec.transport === 'sse' ? 'http-sse' : 'streamable-http',
			url: spec.url as string,
			...(expandedHeaders ? { headers: expandedHeaders } : {}),
		}
	}
	return 'it declares neither a command nor a url'
}

/**
 * What is wrong with one server entry, by the checks a session applies when it starts the
 * server, or undefined when it is sound. Nothing is connected and no `${VAR}` is looked up, so
 * an entry can be checked before the variable it names is set.
 */
export function mcpServerSpecProblem(spec: unknown): string | undefined {
	const shape = serverSpecProblem(spec)
	if (shape) return shape
	const entry = spec as McpServerSpec
	const hasCommand = typeof entry.command === 'string' && entry.command.trim().length > 0
	const hasUrl = typeof entry.url === 'string' && entry.url.trim().length > 0
	if (hasCommand && hasUrl) return 'it declares both a command and a url, pick one'
	if (!hasCommand && !hasUrl) return 'it declares neither a command nor a url'
	const connect = connectDeadlineFor(entry)
	if (typeof connect === 'string') return connect
	const request = requestTimeoutFor(entry)
	if (typeof request === 'string') return request
	const progress = progressDeadlineFor(entry, request)
	if (typeof progress === 'string') return progress
	const era = eraProbeTimeoutFor(entry)
	if (typeof era === 'string') return era
	const toolset = toolsetOptionsFor(entry, 'check')
	if (typeof toolset === 'string') return toolset
	return undefined
}

/** One refresh per credential file; unrelated MCP requests remain concurrent. */
const mcpOAuthRefreshes = new Map<string, Promise<void>>()

function mcpOAuthUnauthorized(): MCPHttpStatusError {
	return new MCPHttpStatusError(
		'MCP OAuth',
		401,
		'authorization required; run `namzu mcp login <server>`',
		'',
	)
}

/**
 * A running agent may reuse a saved OAuth grant, including its refresh token,
 * but only an explicit `mcp login` may begin browser authorization. The store
 * binds the grant to this complete URL (path and query included), and the
 * fetch guard keeps it there even if a transport changes its request target.
 */
function withSavedMcpOAuth(
	transport: Extract<MCPTransportUnion, { url: string }>,
): MCPTransportUnion {
	if (transport.type !== 'streamable-http') return transport
	// A configured Authorization header is the operator's chosen credential.
	// The official middleware would replace it with the saved bearer token.
	if (Object.keys(transport.headers ?? {}).some((key) => key.toLowerCase() === 'authorization')) {
		return transport
	}
	let endpoint: URL
	try {
		endpoint = new URL(transport.url)
	} catch {
		return transport
	}
	// The OAuth store accepts HTTPS and loopback HTTP. Preserve ordinary MCP
	// behavior for other URLs instead of turning their lack of OAuth into an
	// unrelated startup error.
	if (!isSecureMcpOAuthUrl(endpoint)) return transport
	if (!hasMcpOAuthTokens(transport.url)) return transport

	const provider = createMcpOAuthProvider({ endpoint: transport.url })
	const rawFetch = fetch
	const oauthNetworkFetch = (input: string | URL, init?: RequestInit): Promise<Response> => {
		const target = new URL(String(input))
		if (!isSecureMcpOAuthUrl(target)) {
			throw new McpOAuthStoreError('MCP OAuth network requests require HTTPS or loopback HTTP.')
		}
		// OAuth discovery and token requests may carry a client secret or refresh
		// token. A 307/308 must never replay their POST body to a redirect target.
		return rawFetch(input, { ...init, redirect: 'manual' })
	}
	const credentialKey = mcpOAuthPath(transport.url)
	const authenticatedFetch = withOAuth(
		provider,
		transport.url,
	)(async (input, init) => {
		if (input.toString() !== transport.url) {
			throw new Error('MCP OAuth refused a request to a different endpoint')
		}
		// The bearer token is attached by `withOAuth` before this call. Never
		// auto-follow a redirect with it, including to another path on the
		// same origin, even if an SDK transport changes its own redirect mode.
		const response = await rawFetch(input, { ...init, redirect: 'manual' })
		// The official transport (2.3 and later) follows a same-origin redirect
		// itself by calling this fetch again with the same headers, so refuse it.
		if (response.status >= 300 && response.status < 400) {
			void response.body?.cancel().catch(() => undefined)
			throw new Error(
				'MCP OAuth refused to follow a redirect; configure the final MCP endpoint directly.',
			)
		}
		if (response.status !== 401) return response
		// Intercept the challenge before `withOAuth` can start an independent
		// refresh for every simultaneous request. Its token attachment remains
		// authoritative; the official `auth()` performs the refresh once.
		const attemptedAuthorization = new Headers(init?.headers).get('authorization')
		const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response)
		void response.body?.cancel().catch(() => undefined)
		let refresh = mcpOAuthRefreshes.get(credentialKey)
		if (!refresh) {
			refresh = (async () => {
				const current = await provider.tokens()
				if (!current) throw new McpOAuthLoginRequiredError()
				// Another connection or process may have renewed this grant while
				// the old request was in flight. Its new access token is enough.
				if (attemptedAuthorization !== `Bearer ${current.access_token}`) return
				const result = await auth(provider, {
					serverUrl: transport.url,
					resourceMetadataUrl,
					scope,
					fetchFn: oauthNetworkFetch,
				})
				if (result !== 'AUTHORIZED') throw new McpOAuthLoginRequiredError()
			})()
			mcpOAuthRefreshes.set(credentialKey, refresh)
			const ownedRefresh = refresh
			void ownedRefresh.then(
				() => {
					if (mcpOAuthRefreshes.get(credentialKey) === ownedRefresh) {
						mcpOAuthRefreshes.delete(credentialKey)
					}
				},
				() => {
					if (mcpOAuthRefreshes.get(credentialKey) === ownedRefresh) {
						mcpOAuthRefreshes.delete(credentialKey)
					}
				},
			)
		}
		try {
			await refresh
		} catch {
			// A second process may have won a rotating-token refresh while
			// this one failed. The store's issuer/endpoint binding still holds;
			// one retry with its new token is safe and avoids a false failure.
			const latest = await provider.tokens()
			if (!latest || attemptedAuthorization === `Bearer ${latest.access_token}`) {
				throw mcpOAuthUnauthorized()
			}
		}
		const current = await provider.tokens()
		if (!current) throw mcpOAuthUnauthorized()
		const headers = new Headers(init?.headers)
		headers.set('Authorization', `Bearer ${current.access_token}`)
		const retried = await rawFetch(input, {
			...init,
			headers,
			redirect: 'manual',
		})
		if (retried.status === 401) {
			void retried.body?.cancel().catch(() => undefined)
			throw mcpOAuthUnauthorized()
		}
		return retried
	})
	const oauthFetch: MCPFetchLike = async (input, init) => {
		// `withOAuth` authenticates any URL handed to it. Our Streamable HTTP
		// transport sends the configured URL exactly; reject any other target
		// before the bearer token can reach it.
		if (input !== transport.url) {
			throw new Error('MCP OAuth refused a request to a different endpoint')
		}
		try {
			if (!(await provider.tokens())) throw new McpOAuthLoginRequiredError()
			return await authenticatedFetch(input, init)
		} catch (error) {
			if (
				error instanceof UnauthorizedError ||
				error instanceof McpOAuthLoginRequiredError ||
				error instanceof McpOAuthStoreError
			) {
				// The official middleware throws after a 401 or failed refresh.
				// The SDK's era probe recognizes its own HTTP status error and
				// refuses 401 instead of offering a legacy initialize handshake.
				throw mcpOAuthUnauthorized()
			}
			throw error
		}
	}
	return { ...transport, fetch: oauthFetch }
}

async function withDeadline<T>(
	work: Promise<T>,
	ms: number,
	what: string,
	onLate?: (result: PromiseSettledResult<T>) => void,
): Promise<T> {
	let timer: NodeJS.Timeout | undefined
	let timedOut = false
	if (onLate) {
		// Promise.race stops waiting, not the underlying connect/discovery.
		// Keep ownership of whichever result arrives after the timeout.
		void work
			.then(
				(value) => {
					if (timedOut) onLate({ status: 'fulfilled', value })
				},
				(reason: unknown) => {
					if (timedOut) onLate({ status: 'rejected', reason })
				},
			)
			.catch(() => {
				// The late cleanup is best effort; startup already reported failure.
			})
	}
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					timedOut = true
					reject(new Error(`${what} did not answer within ${ms}ms`))
				}, ms)
			}),
		])
	} finally {
		if (timer) clearTimeout(timer)
	}
}

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * The connect deadline a spec asks for, or why it cannot have it.
 *
 * Refused rather than defaulted: a value that is not a positive number is an
 * operator who mistyped the key they were relying on, and silently running
 * with 10s would produce the very failure they were configuring away.
 */
export function connectDeadlineFor(
	spec: McpServerSpec,
	env: NodeJS.ProcessEnv = process.env,
): number | string {
	const ms = spec.connectTimeoutMs
	if (ms === undefined) return envMillis(env[MCP_CONNECT_TIMEOUT_ENV]) ?? CONNECT_TIMEOUT_MS
	if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0 || ms > MAX_CONNECT_TIMEOUT_MS) {
		return `connectTimeoutMs must be a positive number of milliseconds at most ${MAX_CONNECT_TIMEOUT_MS}, got ${JSON.stringify(ms)}`
	}
	return ms
}

/** Set to change how long a server without its own `connectTimeoutMs` has to connect. */
export const MCP_CONNECT_TIMEOUT_ENV = 'NAMZU_MCP_TIMEOUT'
/** Set to `inline` to make every server wait inside the call for a task it issues. */
export const MCP_TASKS_ENV = 'NAMZU_MCP_TASKS'

/**
 * How this server handles a task it answers a tool call with: its own `tasks`
 * key, else `NAMZU_MCP_TASKS=inline` for every server that set none. Unset is
 * the default — register it as a background job and tell the model when it
 * finishes.
 */
export function tasksFor(
	spec: Pick<McpServerSpec, 'tasks'>,
	env: Readonly<Record<string, string | undefined>> = process.env,
): boolean | 'inline' | undefined {
	if (spec.tasks !== undefined) return spec.tasks
	return env[MCP_TASKS_ENV] === 'inline' ? 'inline' : undefined
}

/** Set to change how long a tool call may run when its server sets no `requestTimeoutMs`. */
export const MCP_TOOL_TIMEOUT_ENV = 'NAMZU_MCP_TOOL_TIMEOUT'
/**
 * How long a tool call may run by default: 100,000,000 ms, about 28 hours. An
 * MCP tool is often a build, a crawl or a model run, so no short cap is right
 * for all of them. It is a ceiling, not a wait: the person's Stop ends a
 * stuck call at once, and a server's own `requestTimeoutMs` or
 * `NAMZU_MCP_TOOL_TIMEOUT` brings it down.
 */
export const DEFAULT_MCP_TOOL_TIMEOUT_MS = 100_000_000
/**
 * The default for a run with nobody at it (exec, a scheduled run, a
 * sub-agent): one hour. No person can press Stop there, so a server that
 * accepts a call and never answers must not hold the run for a day.
 */
export const DEFAULT_UNATTENDED_MCP_TOOL_TIMEOUT_MS = 3_600_000

/** A positive whole number of milliseconds within a timer's range, else `undefined`. */
function envMillis(raw: string | undefined): number | undefined {
	const text = raw?.trim()
	if (!text || !/^\d+$/.test(text)) return undefined
	const n = Number(text)
	return n >= 1 && n <= MAX_CONNECT_TIMEOUT_MS ? n : undefined
}

/**
 * The deadline for one tool call on this server: its own `requestTimeoutMs`
 * when set, else `NAMZU_MCP_TOOL_TIMEOUT`, else {@link DEFAULT_MCP_TOOL_TIMEOUT_MS}
 * (or {@link DEFAULT_UNATTENDED_MCP_TOOL_TIMEOUT_MS} when `unattended`). A bad environment value is ignored. `requestTimeout` is the already validated
 * per-server value.
 */
export function toolCallTimeoutFor(
	requestTimeout: number | undefined,
	env: NodeJS.ProcessEnv = process.env,
	unattended = false,
): number {
	return (
		requestTimeout ??
		envMillis(env[MCP_TOOL_TIMEOUT_ENV]) ??
		(unattended ? DEFAULT_UNATTENDED_MCP_TOOL_TIMEOUT_MS : DEFAULT_MCP_TOOL_TIMEOUT_MS)
	)
}

/** A configured per-request deadline, or a named refusal; unset preserves the SDK default. */
export function requestTimeoutFor(spec: McpServerSpec): number | undefined | string {
	const ms = spec.requestTimeoutMs
	if (ms === undefined) return undefined
	if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0 || ms > MAX_CONNECT_TIMEOUT_MS) {
		return `requestTimeoutMs must be a positive number of milliseconds at most ${MAX_CONNECT_TIMEOUT_MS}`
	}
	return ms
}

/**
 * The progress-extension settings a spec asks for, or a named refusal.
 *
 * Unset keys are passed through unset so the SDK applies its own default
 * (off; a cap of ten request deadlines). `requestTimeout` is the already
 * validated per-request deadline, when the spec sets one, so a cap below it
 * is refused here by name rather than as a constructor error.
 */
export function progressDeadlineFor(
	spec: McpServerSpec,
	requestTimeout: number | undefined,
): { resetTimeoutOnProgress?: boolean; maxTotalTimeoutMs?: number } | string {
	const reset = spec.resetTimeoutOnProgress
	if (reset !== undefined && typeof reset !== 'boolean') {
		return 'resetTimeoutOnProgress must be true or false'
	}
	const cap = spec.maxTotalTimeoutMs
	if (cap !== undefined) {
		if (
			typeof cap !== 'number' ||
			!Number.isInteger(cap) ||
			cap <= 0 ||
			cap > MAX_CONNECT_TIMEOUT_MS
		) {
			return `maxTotalTimeoutMs must be a positive whole number of milliseconds at most ${MAX_CONNECT_TIMEOUT_MS}`
		}
		if (requestTimeout !== undefined && cap < requestTimeout) {
			return `maxTotalTimeoutMs must not be below requestTimeoutMs (${requestTimeout})`
		}
	}
	return {
		...(reset !== undefined ? { resetTimeoutOnProgress: reset } : {}),
		...(cap !== undefined ? { maxTotalTimeoutMs: cap } : {}),
	}
}

/**
 * The era probe deadline a spec asks for, or why it cannot have it.
 *
 * `undefined` when the spec names none — unlike {@link connectDeadlineFor},
 * which defaults to a CLI-owned constant, an unset `eraProbeTimeoutMs` is
 * passed through unset so `MCPClient` applies ITS OWN default and clamp
 * (`DEFAULT_MCP_ERA_PROBE_TIMEOUT_MS`, never longer than whatever
 * `connectTimeoutMs` this server ends up with). Refused rather than
 * defaulted when given but invalid, for the same reason
 * `connectDeadlineFor` refuses one: an operator who mistyped this key
 * wanted the probe to give up sooner, and silently running with the SDK's
 * default would produce the very wait they were configuring away.
 */
export function eraProbeTimeoutFor(spec: McpServerSpec): number | undefined | string {
	const ms = spec.eraProbeTimeoutMs
	if (ms === undefined) return undefined
	if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
		return `eraProbeTimeoutMs must be a positive number of milliseconds, got ${JSON.stringify(ms)}`
	}
	return ms
}

function toolsetOptionsFor(spec: McpServerSpec, name: string): MCPToolsetOptions | string {
	for (const field of ['allow', 'deny'] as const) {
		const value = spec[field]
		if (
			value !== undefined &&
			(!Array.isArray(value) || !value.every((item) => typeof item === 'string' && item.length > 0))
		) {
			return `${field} must be a list of nonempty server-reported names`
		}
	}
	if (
		spec.maxRetries !== undefined &&
		(!Number.isSafeInteger(spec.maxRetries) || spec.maxRetries < 0)
	) {
		return `maxRetries must be a nonnegative integer, got ${JSON.stringify(spec.maxRetries)}`
	}
	if (spec.requireApproval !== undefined && typeof spec.requireApproval !== 'boolean') {
		return 'requireApproval must be true or false'
	}
	if (spec.readOnlyHintTrusted !== undefined && typeof spec.readOnlyHintTrusted !== 'boolean') {
		return 'readOnlyHintTrusted must be true or false'
	}
	if (spec.instructions !== undefined && typeof spec.instructions !== 'boolean') {
		return 'instructions must be true or false'
	}
	if (spec.alwaysLoad !== undefined && typeof spec.alwaysLoad !== 'boolean') {
		return 'alwaysLoad must be true or false'
	}
	if (spec.skills !== undefined && typeof spec.skills !== 'boolean') {
		return 'skills must be true or false'
	}
	if (spec.tasks !== undefined && spec.tasks !== 'inline' && typeof spec.tasks !== 'boolean') {
		return 'tasks must be true, false or "inline"'
	}
	return {
		id: `mcp:${name}`,
		allow: spec.allow,
		deny: spec.deny,
		maxRetries: spec.maxRetries,
		readOnlyHintTrusted: spec.readOnlyHintTrusted,
	}
}

/** Servers reached at once: ones that start a child process, and ones reached over the network. */
export const LOCAL_CONNECT_BATCH = 3
export const REMOTE_CONNECT_BATCH = 20

export interface McpStartOptions {
	readonly cwd: string
	/** `true` for a run with nobody to press Stop: the default tool deadline is one hour, not about 28. */
	readonly unattended?: boolean
	/** At most this many child-process servers connect at once. Default {@link LOCAL_CONNECT_BATCH}. */
	readonly localBatch?: number
	/** At most this many remote servers connect at once. Default {@link REMOTE_CONNECT_BATCH}. */
	readonly remoteBatch?: number
	/**
	 * Answers a server's request for input from the person. Given, every
	 * server is built to declare it can be asked; left out, none is, and a
	 * server never asks.
	 */
	readonly elicit?: NonNullable<MCPClientConfig['onElicitation']>
	/**
	 * `true` ignores every server's `skills: true`: the global and managed
	 * switch (`disableMcpSkills`). No skill is asked for and none is offered.
	 */
	readonly disableSkills?: boolean
	/**
	 * The folders the session works in (absolute paths), offered to a server
	 * that asks with `roots/list`. Given, every server is built to declare the
	 * `roots` capability; `McpConnection.rootsChanged()` tells them when the
	 * list changes. Left out, none is declared.
	 */
	readonly roots?: () => readonly string[]
}

/** Folder paths as the `file://` roots a server is offered. */
function rootsOf(paths: () => readonly string[]): MCPRoot[] {
	return paths().map((path) => ({
		uri: pathToFileURL(path).href,
		name: basename(path) || path,
	}))
}

const invalidToolNameCharacters = /[^a-zA-Z0-9_-]/gu

/** Keep aliases for the connection lifetime so an old name cannot bind to a different tool. */
function providerNamedToolsets(
	entries: readonly Toolset[],
	server: string,
	reserved: Set<string>,
	warn: (message: string) => void,
): readonly Toolset[] {
	const aliases = new Map<string, string>()
	const definitions = new WeakMap<ToolDefinition, ToolDefinition>()
	const prefix = `mcp__${server}__`
	const quote = (value: string) => terminalDisplayText(JSON.stringify(value))
	const assign = (original: string): void => {
		if (aliases.has(original)) return
		const base = original.replace(invalidToolNameCharacters, '_')
		let alias = base
		for (let index = 2; reserved.has(alias); index++) {
			const suffix = `_${index}`
			alias = base.slice(0, 64 - suffix.length) + suffix
		}
		reserved.add(alias)
		aliases.set(original, alias)
		if (alias !== original) {
			warn(
				`MCP server ${quote(server)} exposes tool ${quote(original.startsWith(prefix) ? original.slice(prefix.length) : original)} as ${quote(alias)}.`,
			)
		}
	}
	const assignCurrentNames = (): void => {
		const names = entries.flatMap((entry) => entry.tools().map((tool) => tool.name))
		// Give already-safe tool segments priority over aliases from the same listing.
		for (const name of names) {
			const segment = name.startsWith(prefix) ? name.slice(prefix.length) : name
			if (segment.replace(invalidToolNameCharacters, '_') === segment) assign(name)
		}
		for (const name of names) assign(name)
	}
	assignCurrentNames()
	return entries.map((entry) => ({
		...entry,
		tools: () => {
			assignCurrentNames()
			return entry.tools().map((tool) => {
				const name = aliases.get(tool.name)
				if (name === undefined || name === tool.name) return tool
				const existing = definitions.get(tool)
				if (existing) return existing
				const renamed = { ...tool, name }
				definitions.set(tool, renamed)
				return renamed
			})
		},
	}))
}

type LiveServer = {
	readonly client: MCPClient
	readonly name: string
	readonly toolsets: readonly Toolset[]
	/** A server that asks for approval before use: its tools are never called without a person. */
	readonly requireApproval: boolean
	/** Present when the server was opted in (`skills: true`) and the switch is on. */
	readonly skills?: McpSkillSource
	/** Absent when the server asks for approval before use. */
	readonly prompts?: ReturnType<typeof promptsOf>
	readonly resources?: {
		list(signal?: AbortSignal): Promise<readonly McpResourceListing[]>
		read(uri: string, signal?: AbortSignal): Promise<string | null>
	}
	readonly admittedTools: ReadonlySet<string>
	readonly nameWarnings: readonly string[]
	readonly discovery: {
		readonly added: Set<string>
		readonly removed: Set<string>
		readonly changed: Set<string>
		readonly refused: Map<
			'tools' | 'prompts' | 'resources',
			readonly { name: string; reason: 'not_allowed' | 'denied' }[]
		>
	}
}

/**
 * A connected server's resources for the mention picker and for reading a
 * mentioned one. Both go through the server's own allow and deny lists, and a
 * read only reaches a resource the server has listed, so a typed address the
 * server never published is not fetched.
 */
function resourcesOf(
	client: MCPClient,
	name: string,
	spec: McpServerSpec,
): NonNullable<LiveServer['resources']> {
	const discovery = new MCPToolDiscovery([client], {
		policies: { [name]: { allow: spec.allow, deny: spec.deny } },
	})
	const list = async (signal?: AbortSignal): Promise<readonly McpResourceListing[]> => {
		try {
			if (client.getState().status !== 'connected') return []
			const found = await discovery.discoverResourcesFrom(client, signal ? { signal } : undefined)
			return found.map((resource) => ({
				server: name,
				uri: resource.uri,
				name: resource.name,
				...(resource.description ? { description: resource.description } : {}),
			}))
		} catch {
			return []
		}
	}
	return {
		list,
		read: async (uri, signal) => {
			if (!(await list(signal)).some((resource) => resource.uri === uri)) return null
			try {
				const blocks = await client.readResource(uri, signal ? { signal } : undefined)
				// A server answers `resources/read` with plain resource contents
				// (`{ uri, text }`); a content block may carry the same under `resource`.
				let text = ''
				for (const block of blocks as readonly unknown[]) {
					if (!block || typeof block !== 'object') continue
					const item = block as { text?: unknown; resource?: { text?: unknown } }
					const found = typeof item.text === 'string' ? item.text : item.resource?.text
					if (typeof found !== 'string') continue
					const remaining = mcpOutputChars() - text.length
					if (remaining <= 100) {
						text =
							text.slice(0, mcpOutputChars() - MCP_TRUNCATION_NOTICE.length) + MCP_TRUNCATION_NOTICE
						break
					}
					text += (text ? '\n' : '') + boundedMcpText(found, remaining - (text ? 1 : 0))
				}
				return text.length > 0 ? text : null
			} catch {
				return null
			}
		},
	}
}

/**
 * The two entries a server owns in the session's roster, present before the
 * server has answered. They carry no tools until it does, then show its tools
 * and tell the tool manager to look again.
 */
function placeholderToolsets(
	name: string,
	spec: McpServerSpec,
	mounted: () => readonly Toolset[] | undefined,
	listeners: Set<() => void>,
): readonly [Toolset, Toolset] {
	const source: ToolSource = {
		id: `mcp:${name}`,
		kind: 'mcp_server',
		name,
		mcpServer: { name, readOnlyHintTrusted: spec.readOnlyHintTrusted === true },
	}
	const onChange = (listener: () => void): (() => void) => {
		listeners.add(listener)
		return () => listeners.delete(listener)
	}
	const main: Toolset = {
		source,
		tools: () => mounted()?.[0]?.tools() ?? [],
		onChange,
		close: async () => {
			await mounted()?.[0]?.close?.()
		},
	}
	// A server's tools are offered by name and loaded through `search_tools`
	// when the model needs one, unless the server is marked `alwaysLoad`.
	// Decided here, not per turn: the roster does not change when the model
	// or its window does, and a tool already loaded stays loaded.
	const mainOffered = spec.alwaysLoad === true ? main : deferred(main)
	const resources = deferred({
		source,
		tools: () => mounted()?.[1]?.tools() ?? [],
		onChange,
		close: async () => {
			await mounted()?.[1]?.close?.()
		},
	})
	return [mainOffered, resources]
}

/**
 * Begin connecting every declared server and return at once.
 *
 * The caller gets a roster that is complete in shape and empty of tools; each
 * server's tools join it as the server answers, and the tool manager is told
 * (`onChange`) so the next turn sees them. Servers are reached in parallel,
 * child-process ones a few at a time and remote ones many at a time, each
 * still bounded by its own connect deadline. A server that does not answer
 * costs the others nothing.
 */
export function startMcpServers(
	config: McpServersConfig | undefined,
	options: McpStartOptions,
): McpConnection {
	const entries = Object.entries(config ?? {})
	const startupFailed: FailedMcpServer[] = []
	const clients: MCPClient[] = []
	const slots: Toolset[] = []
	const reservedToolNames = new Set<string>()
	// By position in the config, so the order a person reads does not depend on
	// which server happened to answer first.
	const live: Array<LiveServer | undefined> = entries.map(() => undefined)
	// Closed before every server answered: servers not yet started stay unstarted.
	let closed = false
	const pending = new Set<string>()
	const skillSources = new Map<string, McpSkillSource>()
	const skillListeners = new Set<() => void>()
	const settledListeners = new Set<(name: string) => void>()
	const jobs: Array<{ readonly remote: boolean; readonly run: () => Promise<void> }> = []
	const names = new Set(entries.map(([name]) => name))

	const finish = (name: string): void => {
		pending.delete(name)
		for (const listener of [...settledListeners]) {
			try {
				listener(name)
			} catch {
				// A listener that throws must not stop another server from being reported.
			}
		}
	}

	const prepare = (name: string, spec: McpServerSpec, index: number) => {
		const shapeProblem = serverSpecProblem(spec)
		if (shapeProblem) {
			startupFailed.push({ name, reason: shapeProblem })
			return
		}
		const transport = transportFor(spec, options.cwd)
		if (typeof transport === 'string') {
			startupFailed.push({ name, reason: transport })
			return
		}
		const deadline = connectDeadlineFor(spec)
		if (typeof deadline === 'string') {
			startupFailed.push({ name, reason: deadline })
			return
		}
		const requestTimeoutMs = requestTimeoutFor(spec)
		if (typeof requestTimeoutMs === 'string') {
			startupFailed.push({ name, reason: requestTimeoutMs })
			return
		}
		const progressDeadline = progressDeadlineFor(spec, requestTimeoutMs)
		if (typeof progressDeadline === 'string') {
			startupFailed.push({ name, reason: progressDeadline })
			return
		}
		const eraProbeTimeoutMs = eraProbeTimeoutFor(spec)
		if (typeof eraProbeTimeoutMs === 'string') {
			startupFailed.push({ name, reason: eraProbeTimeoutMs })
			return
		}
		const toolsetOptions = toolsetOptionsFor(spec, name)
		if (typeof toolsetOptions === 'string') {
			startupFailed.push({ name, reason: toolsetOptions })
			return
		}
		// A server's skills are instructions it wrote, so they are asked for only
		// when this server is named for it. A server that asks for approval
		// before use contributes none, as with its prompts and resources: nothing
		// here could ask the question before the text reaches the model.
		const wantsSkills = spec.skills === true && options.disableSkills !== true
		if (wantsSkills && spec.requireApproval === true) {
			cliLogger().warn(
				'MCP skills are not offered from a server that requires approval before use',
				{ 'namzu.connector.server': name },
			)
		}
		const offersSkills = wantsSkills && spec.requireApproval !== true
		let connectedTransport: MCPTransportUnion
		try {
			connectedTransport =
				transport.type === 'streamable-http' ? withSavedMcpOAuth(transport) : transport
		} catch (error) {
			startupFailed.push({ name, reason: reasonOf(error) })
			return
		}
		let client: MCPClient
		try {
			client = new MCPClient({
				serverName: name,
				transport: connectedTransport,
				...(eraProbeTimeoutMs !== undefined ? { eraProbeTimeoutMs } : {}),
				...(requestTimeoutMs !== undefined ? { requestTimeoutMs } : {}),
				toolCallTimeoutMs: toolCallTimeoutFor(
					requestTimeoutMs,
					process.env,
					options.unattended === true,
				),
				...(options.roots
					? { roots: () => rootsOf(options.roots as () => readonly string[]) }
					: {}),
				...progressDeadline,
				...(options.elicit ? { onElicitation: options.elicit } : {}),
				...(offersSkills ? { skills: true } : {}),
				...(tasksFor(spec, process.env) !== undefined
					? { tasks: tasksFor(spec, process.env) }
					: {}),
			})
		} catch (error) {
			startupFailed.push({ name, reason: reasonOf(error) })
			return
		}
		const admittedTools = new Set<string>()
		const nameWarnings: string[] = []
		const discovery: LiveServer['discovery'] = {
			added: new Set<string>(),
			removed: new Set<string>(),
			changed: new Set<string>(),
			refused: new Map<
				'tools' | 'prompts' | 'resources',
				readonly { name: string; reason: 'not_allowed' | 'denied' }[]
			>(),
		}
		let mounted: readonly Toolset[] | undefined
		const changeListeners = new Set<() => void>()
		const placeholders = placeholderToolsets(name, spec, () => mounted, changeListeners)
		slots.push(...placeholders)
		pending.add(name)
		// Every client, connected or not yet: a session closed while a server is
		// still being reached must not leave its child process behind.
		clients.push(client)

		const run = async (): Promise<void> => {
			if (closed) {
				finish(name)
				return
			}
			const deadlineAt = Date.now() + deadline
			let closeTail: Promise<void> = Promise.resolve()
			const closeClient = (): Promise<void> => {
				const closing = closeTail.then(() =>
					withDeadline(client.disconnect(), CLOSE_TIMEOUT_MS, `closing "${name}"`),
				)
				closeTail = closing.catch(() => {})
				return closing
			}
			const closeLateClient = () => {
				void closeClient().catch(() => {})
			}
			try {
				await withDeadline(client.connect(), deadline, `server "${name}"`, closeLateClient)
				const remaining = deadlineAt - Date.now()
				if (remaining <= 0) {
					throw new Error(
						`server "${name}" discovering its tools did not answer within ${deadline}ms`,
					)
				}
				const discovered = await withDeadline(
					mcpToolset(client, {
						...toolsetOptions,
						onDrift: ({ drift }) => {
							for (const item of drift.added) discovery.added.add(item)
							for (const item of drift.removed) discovery.removed.add(item)
							for (const item of drift.changed) discovery.changed.add(item)
						},
						onRefused: ({ kind, refused }) => discovery.refused.set(kind, refused),
						onToolsAdmitted: (tools) => {
							admittedTools.clear()
							for (const tool of tools) admittedTools.add(tool.name)
						},
					}),
					remaining,
					`server "${name}" discovering its tools`,
					(result) => {
						if (result.status === 'rejected') {
							closeLateClient()
							return
						}
						void (async () => {
							await Promise.all(
								result.value.map((entry) =>
									withDeadline(
										Promise.resolve(entry.close?.()),
										CLOSE_TIMEOUT_MS,
										`closing late toolset "${name}"`,
									).catch(() => {}),
								),
							)
							closeLateClient()
						})().catch(() => {})
					},
				)
				if (closed) {
					// The session ended while this server was still being reached. Its
					// tools are not mounted; what it opened is closed.
					await Promise.all(
						discovered.map((entry) =>
							withDeadline(
								Promise.resolve(entry.close?.()),
								CLOSE_TIMEOUT_MS,
								`closing late toolset "${name}"`,
							).catch(() => {}),
						),
					)
					await closeClient().catch(() => {})
					return
				}
				const bounded = providerNamedToolsets(discovered, name, reservedToolNames, (warning) => {
					nameWarnings.push(warning)
					cliLogger().warn(warning)
				}).map(boundedMcpToolset)
				const approved = spec.requireApproval
					? bounded.map((entry) => requireApproval(entry))
					: bounded
				// The tools are offered by name only unless the server is `alwaysLoad`
				// (the resource entry is deferred already). The placeholder in the
				// roster says the same while the server is still connecting.
				const ready =
					spec.alwaysLoad === true
						? approved
						: approved.map((entry) =>
								(entry.availability ?? 'active') === 'active' ? deferred(entry) : entry,
							)
				// The real entries' own changes (a server adding a tool later) reach the
				// roster through the same slots.
				for (const entry of ready) {
					entry.onChange?.(() => {
						for (const listener of [...changeListeners]) listener()
					})
				}
				mounted = ready
				let skills: McpSkillSource | undefined
				if (offersSkills) {
					skills = new McpSkillSource(client, {
						serverName: name,
						log: cliLogger(),
						...(spec.deny ? { deny: spec.deny } : {}),
					})
					const source = skills
					skillSources.set(name, source)
					source.onChange(() => {
						for (const listener of [...skillListeners]) {
							try {
								listener()
							} catch {
								// A listener that throws must not stop the others being told.
							}
						}
					})
					source.start()
					// Listed once now. A failure here is the source's to log and keep the
					// (empty) list; it never fails the server, whose tools already work.
					await withDeadline(
						source.refresh(),
						Math.max(1_000, deadlineAt - Date.now()),
						`server "${name}" listing its skills`,
					).catch(() => {})
				}
				live[index] = {
					client,
					name,
					toolsets: ready,
					requireApproval: spec.requireApproval === true,
					...(skills ? { skills } : {}),
					discovery,
					admittedTools,
					nameWarnings,
					...(spec.requireApproval
						? {}
						: {
								resources: resourcesOf(client, name, spec),
								prompts: promptsOf(client, name, spec),
							}),
				}
				for (const listener of [...changeListeners]) listener()
			} catch (err) {
				startupFailed.push({ name, reason: reasonOf(err) })
				// A half-connected client still owns a child process. Tearing it down
				// here is the difference between a failed server and a leaked one.
				//
				// Bounded, and deliberately not dependent on what a transport does
				// when it is closed having never connected — the shipped transports
				// disagree about that (one returns early, one notifies), the
				// divergence is a known one, and a shutdown path that only works
				// under one of the two answers is a shutdown path waiting to hang.
				// Nothing here reads the client's state afterwards either.
				try {
					await closeClient()
				} catch {
					// Already gone, never started, or refusing to answer. The failure is
					// already recorded and there is nothing further to do about it.
				}
			} finally {
				finish(name)
			}
		}
		return { remote: transport.type !== 'stdio', run }
	}
	entries.forEach(([name, spec], index) => {
		const job = prepare(name, spec, index)
		if (job) jobs.push(job)
	})

	// Two pools, so a few slow child processes never hold back the servers that
	// are only a network round trip away.
	const pool = async (work: ReadonlyArray<() => Promise<void>>, size: number): Promise<void> => {
		let next = 0
		const width = Math.max(1, Math.min(Math.floor(size) || 1, work.length))
		await Promise.all(
			Array.from({ length: width }, async () => {
				for (;;) {
					const job = work[next++]
					if (!job) return
					await job().catch(() => {})
				}
			}),
		)
	}
	const ready: Promise<void> = Promise.all([
		pool(
			jobs.filter((job) => !job.remote).map((job) => job.run),
			options.localBatch ?? LOCAL_CONNECT_BATCH,
		),
		pool(
			jobs.filter((job) => job.remote).map((job) => job.run),
			options.remoteBatch ?? REMOTE_CONNECT_BATCH,
		),
	]).then(() => undefined)

	const current = (): {
		connected: readonly ConnectedMcpServer[]
		failed: readonly FailedMcpServer[]
		pending: readonly string[]
	} => {
		const connected: ConnectedMcpServer[] = []
		const failed: FailedMcpServer[] = [...startupFailed]
		for (const server of live) {
			if (!server) continue
			const { client, name, toolsets: serverToolsets, discovery } = server
			const state = client.getState()
			if (state.status === 'connected') {
				const names = serverToolsets.flatMap((entry) => entry.tools().map((tool) => tool.name))
				connected.push({
					name,
					toolCount: names.length,
					tools: names,
					...(server.nameWarnings.length ? { nameWarnings: [...server.nameWarnings] } : {}),
					drift: {
						added: [...discovery.added],
						removed: [...discovery.removed],
						changed: [...discovery.changed],
					},
					refused: [...discovery.refused.entries()].flatMap(([kind, items]) =>
						items.map((item) => ({ kind, ...item })),
					),
					...(state.serverInstructions !== undefined
						? { instructions: state.serverInstructions }
						: {}),
				})
				continue
			}
			failed.push({
				name,
				reason:
					state.error ??
					(state.status === 'disconnected'
						? 'connection closed after startup'
						: `connection is ${state.status}`),
			})
		}
		return { connected, failed, pending: [...pending] }
	}

	// Once every server has answered, the roster is the servers' own toolsets, as
	// it was when sessions waited for them; until then, the slots they will fill.
	const roster = (): readonly Toolset[] =>
		pending.size === 0 ? live.flatMap((server) => (server ? [...server.toolsets] : [])) : slots

	const skillsView: McpSkillsView = {
		list: () =>
			closed
				? []
				: live.flatMap((server) => {
						const source = server ? skillSources.get(server.name) : undefined
						return source ? source.list() : []
					}),
		load: async (name, signal) => {
			if (closed) return undefined
			for (const server of live) {
				const source = server ? skillSources.get(server.name) : undefined
				if (!source || !name.startsWith(`${source.serverName}:`)) continue
				const loaded = await source.load(name, signal ? { signal } : undefined)
				if (loaded) {
					return {
						skill: {
							metadata: loaded.skill.metadata,
							body: loaded.skill.body,
							dirPath: loaded.skill.dirPath,
						},
					}
				}
			}
			return undefined
		},
		onChange: (listener) => {
			skillListeners.add(listener)
			return () => skillListeners.delete(listener)
		},
	}

	return {
		addServer(name, spec) {
			if (closed || names.has(name)) return []
			names.add(name)
			const index = live.push(undefined) - 1
			const previous = slots.length
			const job = prepare(name, spec, index)
			if (job) void job.run()
			else finish(name)
			return slots.slice(previous)
		},
		retryServer(name, spec) {
			if (closed || pending.has(name) || !startupFailed.some((entry) => entry.name === name))
				return []
			for (let at = startupFailed.length - 1; at >= 0; at--)
				if (startupFailed[at]?.name === name) startupFailed.splice(at, 1)
			const index = live.push(undefined) - 1
			const previous = slots.length
			const job = prepare(name, spec, index)
			if (job) void job.run()
			else finish(name)
			return slots.slice(previous)
		},
		skills: skillsView,
		get tools() {
			return roster().flatMap((entry) => entry.tools())
		},
		get toolsets() {
			return roster()
		},
		current,
		callTool: async (server, tool, args, signal) => {
			const record = live.find((entry) => entry?.name === server)
			// A server still being reached, one that failed, and one that asks for
			// approval before use are all not there to call.
			if (!record || record.requireApproval) return undefined
			if (record.client.getState().status !== 'connected') return undefined
			if (!record.admittedTools.has(tool)) return undefined
			try {
				const result = await record.client.callTool(tool, args, signal ? { signal } : undefined)
				const read = mcpToolResultToToolResult(result)
				return {
					ok: read.success,
					output: read.output,
					...(read.error !== undefined ? { error: read.error } : {}),
				}
			} catch (error) {
				return { ok: false, output: '', error: reasonOf(error) }
			}
		},
		get connected() {
			return current().connected
		},
		get failed() {
			return current().failed
		},
		get pending() {
			return [...pending]
		},
		ready,
		rootsChanged: () => {
			if (closed) return
			for (const client of clients) client.notifyRootsChanged()
		},
		listPrompts: async (signal, name) => {
			if (closed) return []
			const lists = await Promise.all(
				live.map((server) =>
					server && (!name || server.name === name) ? (server.prompts?.list(signal) ?? []) : [],
				),
			)
			return lists.flat()
		},
		getPrompt: async (server, name, args, signal) => {
			const found = closed ? undefined : live.find((entry) => entry?.name === server)
			if (!found?.prompts) throw new Error('Server unavailable or requires tool approval.')
			return found.prompts.get(name, args, signal)
		},
		listResources: async (signal, name) => {
			if (closed) return []
			const lists = await Promise.all(
				live.map((server) =>
					server?.resources && (!name || server.name === name) ? server.resources.list(signal) : [],
				),
			)
			return lists.flat()
		},
		readResource: async (server, uri, signal) => {
			const found = closed ? undefined : live.find((entry) => entry?.name === server)
			return found?.resources ? found.resources.read(uri, signal) : null
		},
		watchResource: async (server, uri, listener, signal) => {
			const found = closed ? undefined : live.find((entry) => entry?.name === server)
			if (!found)
				return { ok: false as const, reason: `the tool server "${server}" is not connected` }
			if (!found.resources) {
				return {
					ok: false as const,
					reason: `the tool server "${server}" asks for approval before use, and nobody can answer for a watch`,
				}
			}
			if (found.client.getState().status !== 'connected') {
				return { ok: false as const, reason: `the tool server "${server}" is not connected` }
			}
			if (!(await found.resources.list(signal)).some((resource) => resource.uri === uri)) {
				return {
					ok: false as const,
					reason: `the tool server "${server}" does not list the resource ${uri}`,
				}
			}
			const client = found.client
			let live_ = true
			const offNotification = client.onNotification((method, params) => {
				if (live_ && method === 'notifications/resources/updated' && params?.uri === uri) {
					try {
						listener.onUpdate()
					} catch {
						// A listener that throws must not take the connection down with it.
					}
				}
			})
			const offLifecycle = client.onLifecycle((event) => {
				if (event.type !== 'mcp_client_disconnected' && event.type !== 'mcp_client_error') return
				if (!live_) return
				live_ = false
				try {
					listener.onLost?.(
						event.type === 'mcp_client_error'
							? event.error
							: 'the connection to the tool server ended',
					)
				} catch {}
			})
			const stop = async (): Promise<void> => {
				live_ = false
				offNotification()
				offLifecycle()
				try {
					if (client.getState().status === 'connected') await client.unsubscribeResource(uri)
				} catch {
					// Already gone: nothing was left to unsubscribe from.
				}
			}
			let accepted: boolean
			try {
				accepted = await client.subscribeResource(uri, signal ? { signal } : undefined)
			} catch (error) {
				await stop()
				return {
					ok: false as const,
					reason: `the tool server "${server}" refused the subscription: ${reasonOf(error)}`,
				}
			}
			if (!accepted) {
				await stop()
				return {
					ok: false as const,
					reason: `the tool server "${server}" does not announce resource updates`,
				}
			}
			return { ok: true as const, stop }
		},
		onSettled: (listener) => {
			settledListeners.add(listener)
			return () => settledListeners.delete(listener)
		},
		close: async () => {
			closed = true
			for (const source of skillSources.values()) source.dispose()
			skillListeners.clear()
			await Promise.all(roster().map((entry) => entry.close?.()))
			await Promise.all(
				clients.map((c) =>
					withDeadline(c.disconnect(), CLOSE_TIMEOUT_MS, 'closing a tool server').catch(() => {
						// Shutting down is best effort by definition: the process may
						// already be gone, and nothing useful follows from saying so.
						// Bounded so a server that will not close cannot hold the
						// command open past the work it was asked to do.
					}),
				),
			)
		},
	}
}

/**
 * Connect every declared server and wait until each has answered or failed.
 * Headless runs use this: nobody is there to read a row that arrives later,
 * and a run that starts without its tools has to say so before it starts.
 */
export async function connectMcpServers(
	config: McpServersConfig | undefined,
	options: McpStartOptions,
): Promise<McpConnection> {
	const connection = startMcpServers(config, options)
	await connection.ready
	return connection
}
