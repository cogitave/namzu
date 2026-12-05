/**
 * `microvm:self-hosted` (Firecracker) backend.
 *
 * Sibling of `docker/` and `aci-standby-pool/`: same
 * {@link SandboxBackend} surface, same NDJSON exec-stream + base64
 * file-IO **wire contract**, different transport and shipping
 * mechanism.
 *
 *  - docker `docker run`s a container and reaches an HTTP worker on a
 *    host loopback port.
 *  - aci PUTs an ACI container group and reaches the same HTTP worker
 *    over the group's IP.
 *  - firecracker POSTs a self-hosted **orchestrator** to CoW-resume a
 *    microVM off the golden snapshot, then reaches a **custom vsock
 *    agent** baked into the golden rootfs over the **vsock transport**
 *    (`transport.ts`). The wire FORMAT is identical (see `protocol.ts`);
 *    only the transport differs — HTTP for docker/aci, framed-over-vsock
 *    for FC, because across an FC snapshot resume a TCP control channel
 *    is dead-on-arrival while the vsock LISTEN socket survives
 *    (FC `snapshot-support.md`).
 *
 * ## Why this is a remote-copy backend (no host bind-mounts)
 * A sibling process on the FC host cannot see the microVM's
 * filesystem, so — exactly like ACI — the workspace is seeded by
 * archive-sync over the control channel (tar.gz `writeFile` +
 * in-sandbox `tar -xzf` via `exec`), driven by the host's sandbox
 * lifecycle. This backend therefore exposes no
 * `layout` mount rendering; it only needs the `outputs` container path
 * as the workspace root, which the orchestrator returns as `rootDir`.
 *
 * ## Trust model
 * The microVM is a hardware-virtualization (KVM) trust boundary —
 * stronger than docker namespaces or ACI's managed isolation. The
 * vsock control channel never traverses the guest's egress netns; the
 * agent listens on a fixed AF_VSOCK port captured warm in the golden
 * snapshot. Auth to the orchestrator rides a caller-supplied
 * `getToken()` closure (the ACI `getArmToken` pattern) so
 * `@namzu/sandbox` keeps zero Azure-SDK dependencies.
 *
 * ## Auth / SDK-dependency boundary
 * `getToken()` mirrors ACI's `getArmToken`: the consumer's runtime
 * owns Managed-Identity / federated-credential picking; this package
 * only calls the closure on every orchestrator HTTP call so a
 * long-running sandbox survives token rotation.
 */

import https from 'node:https'

import type {
	OpenTerminalOptions,
	Sandbox,
	SandboxDestroyOptions,
	SandboxEnvironment,
	SandboxExecOptions,
	SandboxExecResult,
	SandboxFileEntry,
	SandboxId,
	SandboxReadFileOptions,
	SandboxStatus,
	SandboxTcpConnectOptions,
	SandboxTcpConnection,
	SandboxWalkFilesOptions,
	TerminalSession,
} from '@namzu/sdk'
import { walkFilesViaExec } from '@namzu/sdk'

import type { AgentSnapshotRef, SandboxBackend, SandboxBackendOptions } from '../../index.js'
import { OperationDeadline, resolveReadinessOptions, runFailureCleanup } from '../readiness.js'
import { RemoteCancellationUnknownError } from '../remote-execution-controller.js'
import type {
	MtlsClientMaterial,
	SandboxAgentHandle,
	VsockTransportOptions,
	WireSandboxAgentHandle,
} from './transport.js'
import { VsockAgentTransport, validateReceiveLimits } from './transport.js'

/**
 * Trim trailing slashes without a regex.
 *
 * `/\/+$/` backtracks quadratically on a long run of slashes, and this
 * value crosses a trust boundary — a host-supplied endpoint on a shared
 * event loop. The scan is linear and says the same thing.
 */
function stripTrailingSlashes(value: string): string {
	let end = value.length
	while (end > 0 && value[end - 1] === '/') {
		end--
	}
	return value.slice(0, end)
}

/**
 * Async callback returning a fresh bearer token for
 * {@link FirecrackerBackendInternalConfig.orchestratorEndpoint}.
 * Invoked on every orchestrator HTTP call (mirrors ACI's
 * `ArmTokenProvider`).
 */
export type OrchestratorTokenProvider = () => Promise<string>

export interface FirecrackerBackendInternalConfig {
	/** Base URL of the self-hosted orchestrator's control plane. */
	readonly orchestratorEndpoint: string
	/** Bearer token provider for `orchestratorEndpoint`. */
	readonly getToken: OrchestratorTokenProvider
	/** Golden template / snapshot revision id to resume from. */
	readonly template?: string
	/**
	 * Per-agent captured snapshot to resume INSTEAD of a fresh golden boot
	 * (layered on its base golden). Optional + additive: absent ⇒ the
	 * orchestrator create body is byte-identical and the generic golden-resume
	 * path is unchanged. The orchestrator honors it (routing the claim to a
	 * per-agent resume) only when its own per-agent flag is on; it is the WIRE
	 * carrier the host's per-agent trigger path sets. See {@link AgentSnapshotRef}.
	 */
	readonly agentSnapshot?: AgentSnapshotRef
	/** Fixed guest AF_VSOCK port the agent listens on (contract port). */
	readonly agentVsockPort?: number
	readonly readyTimeoutMs?: number
	readonly readyPollIntervalMs?: number
	/** Transport tuning forwarded to {@link VsockAgentTransport}. */
	readonly transport?: VsockTransportOptions
	/**
	 * NETWORK-mode mTLS client material. When present AND the
	 * orchestrator returns an `mtls` agent handle, this CA/cert/key is MERGED
	 * onto the handle's `tls` block before the transport dials the per-host
	 * relay. The consumer's runtime injects it (mirrors `getToken`); this
	 * package never reads it from disk or fetches it, so it stays Azure-SDK
	 * free. Absent for the single-host VSOCK default (the live proofs).
	 */
	readonly mtls?: MtlsClientMaterial
	/**
	 * CONTROL-plane mTLS client material. When present, the orchestrator
	 * control-plane calls (`POST /sandboxes`, `DELETE /sandboxes/{id}:delete`,
	 * `GET /capacity`) dial over mTLS — presenting this client cert and
	 * verifying the orchestrator's server cert against this CA — INSTEAD of the
	 * plain `fetch`. This secures the control plane when `orchestratorEndpoint`
	 * is reached over the PUBLIC internet (the caller and the Firecracker host
	 * share no private network), where the shared-secret bearer alone would be
	 * exposed. The bearer is STILL sent (defense in depth on top of mTLS).
	 *
	 * Reuses the SAME `{ca,cert,key,servername}` shape as the relay's `mtls`
	 * material — one fleet CA secures both planes. The consumer's runtime
	 * injects the bytes (mirrors `getToken` / `mtls`); the package never reads
	 * them from disk. Absent → the control plane stays plain `fetch` (the
	 * single-host DEFAULT, byte-for-byte unchanged).
	 */
	readonly controlPlaneMtls?: MtlsClientMaterial
}

const DEFAULT_AGENT_VSOCK_PORT = 1024
const DEFAULT_READY_TIMEOUT_MS = 60_000
const DEFAULT_READY_POLL_MS = 250
const RETIREMENT_TIMEOUT_MS = 5_000

/**
 * Build a {@link SandboxBackend} backed by a self-hosted Firecracker
 * orchestrator. Construction is synchronous; the orchestrator POST happens
 * on the first `create()`.
 */
export function buildFirecrackerBackend(config: FirecrackerBackendInternalConfig): SandboxBackend {
	validateReceiveLimits(config.transport ?? {})
	const readiness = resolveReadinessOptions(
		'firecracker',
		config.readyTimeoutMs,
		config.readyPollIntervalMs,
		{
			timeoutMs: DEFAULT_READY_TIMEOUT_MS,
			pollIntervalMs: DEFAULT_READY_POLL_MS,
		},
	)
	return {
		tier: 'microvm',
		name: 'firecracker',
		async create(options: SandboxBackendOptions): Promise<Sandbox> {
			return await spawnFirecrackerSandbox(config, options, readiness)
		},
	}
}

// ---------------------------------------------------------------------------
// Orchestrator wire (the create/destroy control plane)
// ---------------------------------------------------------------------------

interface OrchestratorCreateRequest {
	readonly template?: string
	readonly memoryLimitMb?: number
	readonly maxProcesses?: number
	readonly timeoutMs?: number
	/**
	 * Explicit guest-network intent. Omitted only when the caller supplied no
	 * egress policy, preserving the legacy no-NIC create body. The owner-run
	 * host either enforces this exact shape or rejects it.
	 */
	readonly networkPolicy?: OrchestratorNetworkPolicy
	/**
	 * Per-agent captured snapshot to resume (layered on the base golden).
	 * Optional + additive: omitted from the POST body when undefined (the
	 * spread below drops it), so a generic create is byte-identical to the
	 * pre-field wire shape. The orchestrator routes the claim to a per-agent
	 * resume only when present AND its own per-agent flag is on; otherwise it
	 * ignores it and runs the generic golden claim. See {@link AgentSnapshotRef}.
	 */
	readonly agentSnapshot?: AgentSnapshotRef
}

/** Network policy carried on the self-hosted orchestrator's create wire. */
export type OrchestratorNetworkPolicy =
	| { readonly mode: 'none' }
	| { readonly mode: 'open' }
	| { readonly mode: 'allowlist'; readonly allowedHosts: readonly string[] }

/**
 * Orchestrator `create` response. Carries the sandbox id, the
 * addressable vsock endpoint (see {@link SandboxAgentHandle}), and the
 * workspace root path the agent resolves against.
 */
interface OrchestratorCreateResponse {
	readonly sandboxId: string
	readonly agent: WireSandboxAgentHandle
	readonly rootDir: string
}

/** A transport-agnostic view of the orchestrator response the dispatch needs. */
interface OrchestratorRawResponse {
	readonly status: number
	readonly contentType: string
	readonly text: () => Promise<string>
}

async function orchestratorCall<T>(
	endpoint: string,
	pathSuffix: string,
	method: 'POST' | 'DELETE',
	getToken: OrchestratorTokenProvider,
	body?: unknown,
	mtls?: MtlsClientMaterial,
	signal?: AbortSignal,
	acceptedStatuses: readonly number[] = [],
): Promise<T | undefined> {
	signal?.throwIfAborted()
	const token = await getToken()
	signal?.throwIfAborted()
	const url = `${stripTrailingSlashes(endpoint)}${pathSuffix}`
	const payload = body !== undefined ? JSON.stringify(body) : undefined
	const headers: Record<string, string> = {
		Authorization: `Bearer ${token}`,
		'content-type': 'application/json',
	}

	let res: OrchestratorRawResponse
	try {
		// When CONTROL-plane mTLS material is injected the call dials over a
		// node:https request presenting the client cert + pinning the server CA
		// (the public-internet hop). Without it the EXISTING plain `fetch` path
		// runs unchanged (the single-host default). node:https is used rather
		// than fetch+undici-dispatcher because the package declares no undici
		// dependency — node:https is always importable and needs nothing added.
		res = mtls
			? await httpsOrchestratorRequest(url, method, headers, payload, mtls, signal)
			: await fetchOrchestratorRequest(url, method, headers, payload, signal)
	} catch (err) {
		const cause = err instanceof Error ? err.cause : undefined
		throw new Error(
			`firecracker orchestrator ${method} ${url} failed: ${
				err instanceof Error ? err.message : String(err)
			}${cause ? ` — cause: ${cause instanceof Error ? cause.message : String(cause)}` : ''}`,
			{ cause: err },
		)
	}
	if (res.status < 200 || res.status >= 300) {
		if (acceptedStatuses.includes(res.status)) {
			await res.text()
			signal?.throwIfAborted()
			return undefined
		}
		const text = await res.text()
		signal?.throwIfAborted()
		throw new Error(`firecracker orchestrator ${method} ${url} → ${res.status}: ${text}`)
	}
	if (res.status === 204) return undefined
	if (res.contentType.includes('application/json')) {
		const text = await res.text()
		signal?.throwIfAborted()
		return JSON.parse(text) as T
	}
	return undefined
}

/** The plain-`fetch` control-plane path — the single-host DEFAULT, unchanged. */
async function fetchOrchestratorRequest(
	url: string,
	method: 'POST' | 'DELETE',
	headers: Record<string, string>,
	payload: string | undefined,
	signal?: AbortSignal,
): Promise<OrchestratorRawResponse> {
	const init: RequestInit = { method, headers }
	if (payload !== undefined) init.body = payload
	if (signal !== undefined) init.signal = signal
	const res = await fetch(url, init)
	return {
		status: res.status,
		contentType: res.headers.get('content-type') ?? '',
		text: () => res.text(),
	}
}

/**
 * The mTLS control-plane path: a node:https request presenting the injected
 * client cert and verifying the orchestrator's server cert against the injected
 * CA (`rejectUnauthorized: true`). Used only when `controlPlaneMtls` is present;
 * the plain-`fetch` path above stays the default for single-host.
 */
function httpsOrchestratorRequest(
	url: string,
	method: 'POST' | 'DELETE',
	headers: Record<string, string>,
	payload: string | undefined,
	mtls: MtlsClientMaterial,
	signal?: AbortSignal,
): Promise<OrchestratorRawResponse> {
	const target = new URL(url)
	return new Promise<OrchestratorRawResponse>((resolve, reject) => {
		const req = https.request(
			{
				protocol: target.protocol,
				hostname: target.hostname,
				port: target.port !== '' ? Number(target.port) : 443,
				path: `${target.pathname}${target.search}`,
				method,
				headers,
				ca: mtls.ca,
				cert: mtls.cert,
				key: mtls.key,
				rejectUnauthorized: true,
				minVersion: 'TLSv1.3',
				...(mtls.servername !== undefined ? { servername: mtls.servername } : {}),
				...(signal !== undefined ? { signal } : {}),
			},
			(res) => {
				const chunks: Buffer[] = []
				res.on('data', (chunk: Buffer) => chunks.push(chunk))
				res.on('end', () => {
					const ct = res.headers['content-type']
					resolve({
						status: res.statusCode ?? 0,
						contentType: Array.isArray(ct) ? (ct[0] ?? '') : (ct ?? ''),
						text: async () => Buffer.concat(chunks).toString('utf8'),
					})
				})
				res.on('error', reject)
			},
		)
		req.on('error', reject)
		if (payload !== undefined) req.write(payload)
		req.end()
	})
}

// ---------------------------------------------------------------------------
// create()
// ---------------------------------------------------------------------------

async function spawnFirecrackerSandbox(
	config: FirecrackerBackendInternalConfig,
	options: SandboxBackendOptions,
	readiness: { readonly timeoutMs: number; readonly pollIntervalMs: number },
): Promise<Sandbox> {
	options.signal?.throwIfAborted()
	const endpoint = config.orchestratorEndpoint
	const networkPolicy = await resolveNetworkPolicy(options)
	options.signal?.throwIfAborted()
	const createBody: OrchestratorCreateRequest = {
		...(config.template !== undefined ? { template: config.template } : {}),
		...(config.agentSnapshot !== undefined ? { agentSnapshot: config.agentSnapshot } : {}),
		...(options.memoryLimitMb !== undefined ? { memoryLimitMb: options.memoryLimitMb } : {}),
		...(options.maxProcesses !== undefined ? { maxProcesses: options.maxProcesses } : {}),
		...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
		// Resolved once. The explicit discriminator keeps a caller that supplied
		// `allow-all` distinct from a legacy caller that supplied no policy.
		...(networkPolicy !== undefined ? { networkPolicy } : {}),
	}

	let created: OrchestratorCreateResponse | undefined
	try {
		created = await orchestratorCall<OrchestratorCreateResponse>(
			endpoint,
			'/sandboxes',
			'POST',
			config.getToken,
			createBody,
			config.controlPlaneMtls,
			options.signal,
		)
	} catch (err) {
		const interrupted = options.signal?.aborted
		throw new Error(
			`firecracker: failed to create microVM sandbox — ${
				err instanceof Error ? err.message : String(err)
			}${
				interrupted
					? '; allocation outcome is unresolved because the orchestrator did not return a sandboxId — the deployment fleet reaper must reconcile it'
					: ''
			}`,
			{ cause: err },
		)
	}
	if (!created || !created.sandboxId || !created.agent) {
		throw new Error('firecracker: orchestrator create returned no sandboxId / agent handle')
	}

	// This identifier belongs to the external orchestrator. Preserve its
	// contract verbatim; Namzu's ID factories govern only IDs minted here.
	const id = created.sandboxId as SandboxId
	const rootDir = created.rootDir
	// Normalise the orchestrator handle: fill the contract vsock port when a
	// vsock handle omits it, and MERGE the consumer-injected mTLS material onto
	// a network (`mtls`) handle so the transport can dial the relay. The
	// orchestrator returns an `mtls` handle WITHOUT cert material (host/port/
	// sandboxId only); the certs are injected here from `config.mtls`, never
	// shipped by the control plane.
	const handle = normalizeHandle(
		created.agent,
		config.agentVsockPort ?? DEFAULT_AGENT_VSOCK_PORT,
		config.mtls,
	)
	const transport = new VsockAgentTransport(handle, config.transport ?? {})

	const destroy = async (
		signal?: AbortSignal,
		acceptedStatuses: readonly number[] = [],
	): Promise<void> => {
		await orchestratorCall(
			endpoint,
			`/sandboxes/${encodeURIComponent(id)}:delete`,
			'DELETE',
			config.getToken,
			undefined,
			config.controlPlaneMtls,
			signal,
			acceptedStatuses,
		)
	}

	try {
		options.signal?.throwIfAborted()
		// Readiness fence: the orchestrator's resume returns BEFORE the
		// guest agent has reseeded entropy and re-listened on vsock. Stop
		// the clock on the agent's healthz, exactly as the HTTP backends
		// wait on `/healthz` — never on the orchestrator's 2xx, which
		// fires before the guest runs (§5 clock semantics).
		await transport.waitForReady(readiness.timeoutMs, readiness.pollIntervalMs, options.signal)
	} catch (err) {
		// Best-effort orchestrator teardown so a readiness failure does not
		// orphan a microVM/netns/UFFD handler. The fleet reaper backstops a
		// failed delete; this call gets a separate short grace so cleanup
		// cannot turn the captured readiness error back into an unbounded
		// create operation.
		await runFailureCleanup(async (signal) => destroy(signal))
		throw err
	}

	type Lifecycle = 'active' | 'retiring' | 'destroyed'
	let activeExecutions = 0
	let lifecycle: Lifecycle = 'active'
	let retirementPromise: Promise<{ readonly accepted: boolean; readonly error?: Error }> | undefined
	let teardownPromise: Promise<void> | undefined
	let teardownComplete = false
	const terminals = new Set<TerminalSession>()

	const assertActive = (): void => {
		if (lifecycle !== 'active') {
			throw new Error(`Sandbox ${id} is ${lifecycle}; no new guest operation can be admitted`)
		}
	}

	const teardownSandbox = (signal?: AbortSignal): Promise<void> => {
		lifecycle = 'retiring'
		if (teardownComplete) return Promise.resolve()
		if (teardownPromise) return teardownPromise
		const attempt = destroy(signal, [404, 410])
		const shared = attempt.then(
			() => {
				teardownComplete = true
				lifecycle = 'destroyed'
			},
			(error: unknown) => {
				if (teardownPromise === shared) teardownPromise = undefined
				throw error
			},
		)
		teardownPromise = shared
		return shared
	}
	const retire = (): Promise<{ readonly accepted: boolean; readonly error?: Error }> => {
		lifecycle = 'retiring'
		if (retirementPromise) return retirementPromise
		const deadline = new OperationDeadline(
			RETIREMENT_TIMEOUT_MS,
			`firecracker sandbox ${id} retirement`,
		)
		retirementPromise = deadline
			.run(async (signal) => {
				const joinedExistingAttempt = teardownPromise !== undefined
				try {
					await teardownSandbox(signal)
				} catch (error) {
					if (!joinedExistingAttempt || signal.aborted) throw error
					await teardownSandbox(signal)
				}
			})
			.then(() => {
				return { accepted: true as const }
			})
			.catch((error: unknown) => {
				const normalized = error instanceof Error ? error : new Error(String(error))
				return { accepted: false as const, error: normalized }
			})
		return retirementPromise
	}

	const classifyExecutionFailure = async (error: unknown): Promise<never> => {
		if (error instanceof RemoteCancellationUnknownError) {
			error.retirement = await retire()
		}
		throw error
	}

	const runExecution = async <T>(operation: () => Promise<T>): Promise<T> => {
		assertActive()
		activeExecutions += 1
		try {
			return await operation()
		} catch (error) {
			return await classifyExecutionFailure(error)
		} finally {
			activeExecutions = Math.max(0, activeExecutions - 1)
		}
	}
	return {
		id,
		get status(): SandboxStatus {
			if (lifecycle !== 'active') return 'destroyed'
			return activeExecutions > 0 ? 'busy' : 'ready'
		},
		rootDir,
		environment: detectEnvironment(),

		async exec(
			command: string,
			argv?: string[],
			opts?: SandboxExecOptions,
		): Promise<SandboxExecResult> {
			return await runExecution(async () => await transport.exec(command, argv, opts))
		},

		async writeFile(path: string, content: string | Buffer): Promise<void> {
			assertActive()
			const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
			await transport.writeFile(path, buf)
		},

		async readFile(path: string, readOptions?: SandboxReadFileOptions): Promise<Buffer> {
			assertActive()
			return await transport.readFile(path, readOptions)
		},

		/**
		 * Chunks, in order, with nothing whole at either end. The guest must
		 * advertise the capability; a golden image built before it refuses
		 * with `AgentReadFileStreamUnsupportedError` rather than reading the
		 * file whole and pretending to have streamed it.
		 */
		readFileStream(path: string, readOptions?: SandboxReadFileOptions): AsyncIterable<Buffer> {
			assertActive()
			return transport.readFileStream(path, readOptions)
		},

		async openTerminal(options: OpenTerminalOptions): Promise<TerminalSession> {
			assertActive()
			const terminal = await transport.openTerminal(options)
			terminals.add(terminal)
			void terminal.exited.finally(() => terminals.delete(terminal))
			return terminal
		},

		async openTcpConnection(options: SandboxTcpConnectOptions): Promise<SandboxTcpConnection> {
			assertActive()
			return await transport.openTcpConnection(options)
		},

		async listFiles(rootPath: string): Promise<readonly SandboxFileEntry[]> {
			return await runExecution(async () => {
				// Same wire as docker/aci: `find -printf '%p\t%s\n'`, parse
				// line-by-line, map a non-zero exit (missing root) to "empty".
				const result = await transport.exec('find', [rootPath, '-type', 'f', '-printf', '%p\t%s\n'])
				if (result.exitCode !== 0) return []
				const entries: SandboxFileEntry[] = []
				for (const rawLine of result.stdout.split('\n')) {
					if (!rawLine) continue
					const tab = rawLine.indexOf('\t')
					if (tab < 0) continue
					const filePath = rawLine.slice(0, tab)
					const size = Number.parseInt(rawLine.slice(tab + 1), 10)
					if (!filePath || !Number.isFinite(size)) continue
					entries.push({ path: filePath, size })
				}
				return entries
			})
		},

		async *walkFiles(
			rootPath: string,
			options: SandboxWalkFilesOptions,
		): AsyncIterable<SandboxFileEntry> {
			assertActive()
			activeExecutions += 1
			try {
				// Keep ownership through iterator.return(), including worker cancellation.
				yield* walkFilesViaExec(
					(command, argv, opts) => transport.exec(command, argv, opts),
					rootPath,
					options,
				)
			} catch (error) {
				await classifyExecutionFailure(error)
			} finally {
				activeExecutions = Math.max(0, activeExecutions - 1)
			}
		},

		async destroy(options?: SandboxDestroyOptions): Promise<void> {
			if (retirementPromise) {
				const observation = await retirementPromise
				if (observation.accepted) return
				retirementPromise = undefined
			}
			// A terminal owns an interactive process tree in this microVM. Stop and
			// await every one before releasing the VM so the SDK's ownership
			// contract is real rather than best-effort bookkeeping.
			const activeTerminals = [...terminals]
			for (const terminal of activeTerminals) terminal.kill('SIGKILL')
			await Promise.allSettled(activeTerminals.map((terminal) => terminal.exited))
			terminals.clear()
			// Let the orchestrator DELETE failure propagate — the
			// host's lifecycle wraps this with logging, and a
			// swallowed error here means orphaned microVMs (and their
			// netns / UFFD handlers) pile up with no observability handle.
			await teardownSandbox(options?.signal)
		},
	}
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Materialise a caller-supplied egress policy into an explicit orchestrator
 * network policy. Omission means exactly one thing: the caller supplied no
 * policy, so an older owner-run host keeps its historical no-NIC behaviour.
 * `allow-all` therefore travels as `{mode:'open'}` rather than sharing the
 * omitted encoding with legacy callers.
 *
 * The switch is exhaustive on purpose: a new variant should fail to
 * compile here rather than fall through to "unrestricted".
 */
export async function resolveNetworkPolicy(
	options: SandboxBackendOptions,
): Promise<OrchestratorNetworkPolicy | undefined> {
	const egress = options.egress
	if (!egress) return undefined

	switch (egress.kind) {
		case 'allow-all':
			return { mode: 'open' }
		case 'deny-all':
			return { mode: 'none' }
		case 'static':
			return { mode: 'allowlist', allowedHosts: egress.allowedHosts }
		case 'resolver': {
			// The callback exists to produce this list. An empty result remains
			// an explicit allowlist and can be enforced as deny-all by the host.
			const resolved = await egress.resolve()
			return { mode: 'allowlist', allowedHosts: resolved }
		}
		default: {
			const exhaustive: never = egress
			throw new Error(
				`Unhandled egress policy kind: ${JSON.stringify(exhaustive)}. Refusing rather than defaulting to unrestricted network access.`,
			)
		}
	}
}

/**
 * Turn the orchestrator's WIRE handle into the transport handle the dialer
 * uses. Two transforms:
 *
 *  - `vsock` with a missing/<=0 port → fill the contract port.
 *  - `mtls` → MERGE the consumer-injected `mtls` cert material onto the
 *    wire handle (which carries only host/port/sandboxId). The orchestrator
 *    never ships cert material; without an injected `mtls` block a network
 *    handle cannot dial, so this throws loud rather than constructing a
 *    transport that would fail at connect time.
 *
 * `unix` + already-correct `vsock` handles pass through untouched.
 */
export function normalizeHandle(
	handle: WireSandboxAgentHandle,
	contractPort: number,
	mtls: MtlsClientMaterial | undefined,
): SandboxAgentHandle {
	if (handle.kind === 'mtls') {
		if (!mtls) {
			throw new Error(
				'firecracker: orchestrator returned an mtls agent handle but no client cert material was injected ' +
					'(pass `mtls: { ca, cert, key }` in the backend config to reach a network-mode sandbox)',
			)
		}
		return {
			kind: 'mtls',
			host: handle.host,
			port: handle.port,
			sandboxId: handle.sandboxId,
			tls: {
				ca: mtls.ca,
				cert: mtls.cert,
				key: mtls.key,
				...(mtls.servername !== undefined ? { servername: mtls.servername } : {}),
			},
		}
	}
	if (handle.kind === 'vsock' && (!handle.port || handle.port <= 0)) {
		return { kind: 'vsock', udsPath: handle.udsPath, port: contractPort }
	}
	return handle
}

function detectEnvironment(): SandboxEnvironment {
	// Firecracker guests run Linux; the agent is a Linux-namespace-style
	// worker from the SDK's perspective (the enum is host-shape, not
	// guest internals).
	return 'linux-namespace'
}
