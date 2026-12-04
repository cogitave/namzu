/**
 * The {@link Sandbox} a kubernetes acquire hands back: the SDK contract,
 * served over the guest agent's TCP transport, with the lease that keeps the
 * cluster from deleting the pod out from under a long run.
 *
 * Split out of `index.ts` because that file is about the CONTROL plane —
 * claim, poll, address, release — and this one is about the DATA plane, and
 * the two are read for different reasons.
 *
 * ## What it implements, and what it deliberately does not
 *
 * Implemented: `exec` (through the shared {@link RemoteExecutionController},
 * so an `AbortSignal` terminates the guest process rather than abandoning
 * the wait), `writeFile`, `readFile`, `listFiles`, `walkFiles`,
 * `openTerminal`, `openStdio`, `openTcpConnection`, `destroy`.
 *
 * Conditionally present, on the same contract read the other way:
 *
 *  - `setNetworkPolicy` — present on a TASK handle exactly when the backend
 *    was configured with `egress.perSandbox`, which is what gives this host
 *    an object to write (one `CiliumNetworkPolicy` per sandbox, owned by the
 *    claim), an admission fence bounding what it may write, and the RBAC to
 *    write it. Without that configuration there is still no per-running-pod
 *    knob to turn, so the method is ABSENT rather than present and throwing —
 *    the same rule, applied to a capability that now sometimes exists.
 *    Presence follows configuration alone, never a probe of the cluster. See
 *    `per-sandbox-policy.ts`.
 *
 *    A WORKSPACE handle carries it on the same condition, built in
 *    `workspace.ts` rather than here: the `Sandbox` is the owner, the pod
 *    template carries the selector label, and a resume re-proves the fence —
 *    see `workspace-per-sandbox.ts`.
 *
 * Absent on purpose, because the SDK's contract says a backend that cannot
 * honour an optional method must omit it rather than accept and ignore:
 *
 *  - `spawnDetached` — the guest agent has no op that starts a process and
 *    returns it running. A host asking for background jobs must be told no.
 *
 * ## Terminals are owned
 *
 * `openTerminal` is only a compliant implementation if `destroy()` kills and
 * awaits every terminal it returned, so open terminals are tracked and
 * reaped before the object is released — the same thing the Firecracker
 * backend does, for the same contract.
 *
 * ## Two terminal states, one `SandboxStatus`
 *
 * `SandboxStatus` has exactly four members and this change does not widen
 * the SDK's union, so both ways a sandbox ends report `'destroyed'`. They
 * are told apart by the error a later call throws:
 * {@link KubernetesSandboxDestroyedError} (this host released it) and
 * {@link KubernetesSandboxGoneError} (the cluster deleted it — the lease
 * renewal found the object already gone).
 */

import type {
	OpenTerminalOptions,
	Sandbox,
	SandboxDestroyOptions,
	SandboxEnvironment,
	SandboxExecOptions,
	SandboxExecResult,
	SandboxFileEntry,
	SandboxId,
	SandboxNetworkPolicy,
	SandboxReadFileOptions,
	SandboxStatus,
	SandboxStdioChannel,
	SandboxStdioOptions,
	SandboxTcpConnectOptions,
	SandboxTcpConnection,
	SandboxWalkFilesOptions,
	TerminalSession,
} from '@namzu/sdk'
import { walkFilesViaExec } from '@namzu/sdk'

import { OperationDeadline } from '../readiness.js'
import {
	RemoteCancellationUnknownError,
	type SandboxRetirementObservation,
} from '../remote-execution-controller.js'
import { type KubernetesOwnedStdioChannel, openKubernetesGuestStdio } from './guest-stdio.js'
import { KubernetesLeaseRenewal } from './lease.js'
import type { KubernetesAgentTransport } from './transport.js'

/**
 * How long a retirement triggered by an unconfirmed cancellation may spend
 * deleting the object. Separate from every other clock on the path: the
 * caller's own deadline has usually already expired by the time this runs,
 * and reusing it would mean skipping teardown exactly when a command of
 * unknown state is still out there.
 */
const RETIREMENT_TIMEOUT_MS = 15_000

/** Thrown by any operation on a sandbox this host already destroyed. */
export class KubernetesSandboxDestroyedError extends Error {
	override readonly name = 'KubernetesSandboxDestroyedError'

	constructor(
		readonly operation: string,
		readonly sandboxName: string,
	) {
		super(
			`kubernetes sandbox ${sandboxName} has been destroyed; ${operation}() cannot be admitted. Acquire a new sandbox — a destroyed one's pod, Service and claim are deleted and its agent address no longer resolves.`,
		)
	}
}

/**
 * Thrown by any operation on a sandbox the CLUSTER removed while this
 * handle still held it — the lease renewal PATCH came back 404/410. Distinct
 * from {@link KubernetesSandboxDestroyedError} because nothing this host did
 * caused it: the object expired, an operator deleted it, or the controller
 * reaped it, and the actionable advice is different.
 */
export class KubernetesSandboxGoneError extends Error {
	override readonly name = 'KubernetesSandboxGoneError'

	constructor(
		readonly operation: string,
		readonly sandboxName: string,
	) {
		super(
			`kubernetes sandbox ${sandboxName} no longer exists on the cluster; ${operation}() cannot be admitted. Its lease renewal found the object already deleted — it expired (spec.lifecycle.shutdownTime), an operator deleted it, or the controller reaped it. Nothing this handle can do brings it back; acquire a new sandbox.`,
		)
	}
}

interface KubernetesSandboxBaseOptions {
	/** The cluster's own name for the bound sandbox — also the sandbox id. */
	readonly name: string
	readonly rootDir: string
	readonly transport: KubernetesAgentTransport
	/** DELETE the object this backend created. Already-gone counts as done. */
	readonly release: (signal?: AbortSignal) => Promise<void>
	/**
	 * Decide what an execution whose cancellation could not be CONFIRMED
	 * does to this sandbox — called instead of retiring it, and answering
	 * the {@link SandboxRetirementObservation} that goes onto the error the
	 * caller is about to receive.
	 *
	 * Unset (the task path, and the Firecracker tier through its own
	 * transport) keeps the shared controller's rule verbatim: a command of
	 * unknown state is still in that pod, the pod stops being reusable, and
	 * the handle retires it through {@link release}. That is right for a
	 * disposable object whose disk is scratch.
	 *
	 * It is wrong for an object that is not disposable. On a workspace
	 * `release` is an `operatingMode: Suspended` patch, which makes the
	 * controller delete the pod — so eight seconds of network loss under one
	 * `exec()` would take every other holder's terminals, dev servers and
	 * running commands with it, and no host-side lock can prevent it because
	 * no caller issued it. The workspace passes a hook that keeps the pod,
	 * diagnoses the agent and says `accepted: false` with a `reason` rather
	 * than letting a decision that large be made from inside a failing call.
	 *
	 * It must not reject; one that does is reported as an unaccepted
	 * retirement carrying its own error, so a broken hook cannot replace the
	 * error the caller asked about.
	 */
	readonly onUnconfirmedCancellation?: (
		error: RemoteCancellationUnknownError,
	) => Promise<SandboxRetirementObservation>
	/**
	 * Narrow this sandbox's egress while it runs — present on the handle
	 * EXACTLY when this is passed, and passed by the TASK acquire exactly when
	 * `config.egress.perSandbox` is configured.
	 *
	 * That conditional presence is what the SDK's omit-or-throw contract
	 * licenses and what makes it honest here: without the configuration there
	 * is no policy object to write, no admission fence bounding what this
	 * host may write, and no RBAC grant to write it with, so the method is
	 * ABSENT rather than present and throwing. With it, `per-sandbox-policy.ts`
	 * writes one `CiliumNetworkPolicy` per sandbox, owned by the object the
	 * acquire created.
	 *
	 * The workspace passes NO such option whatever the config says — its
	 * create path composes no per-sandbox pod label and tracks no owner uid
	 * for one — and `createKubernetesWorkspace` refuses
	 * `config.egress.perSandbox` rather than silently omitting the method the
	 * option asks for.
	 *
	 * Presence depends only on configuration — never on a runtime probe of
	 * the cluster — so a caller's capability detection cannot come out
	 * differently depending on when it asked.
	 */
	readonly setNetworkPolicy?: (policy: SandboxNetworkPolicy) => Promise<void>
}

/**
 * The lease half of the options: a way to move the expiry, and the expiry it
 * is moving. Required TOGETHER, because `renew` without `ttlSeconds` is a
 * renewal loop with nothing to stamp — it would re-stamp `now + 0`, an
 * expiry already in the past, and hand the object straight to the
 * controller's reaper while reporting every tick a success. A pair is the
 * only shape that cannot be half-configured.
 */
interface KubernetesSandboxLeaseOptions {
	/** PATCH the object's `shutdownTime` forward. See `lease.ts`. */
	readonly renew: (shutdownTime: string, signal?: AbortSignal) => Promise<void>
	/** The TTL acquire stamped; each renewal re-stamps exactly this much. */
	readonly ttlSeconds: number
	readonly onRenewalError?: (error: unknown) => void
	/** Test seam: the renewal loop's base interval. Default: half the TTL. */
	readonly leaseIntervalMs?: number
}

/**
 * The other arm: an object that carries no expiry, so this handle runs no
 * renewal loop at all — the persistent workspace (`workspace.ts`), which is
 * explicitly managed and must outlive a host that stopped renewing. A no-op
 * `renew` would be the wrong way to say that: it would leave a timer ticking
 * forever to do nothing. The lease fields are typed `undefined` rather than
 * omitted so that passing one of them here is a type error and not an
 * excess-property check a spread would slip past.
 */
interface KubernetesSandboxUnleasedOptions {
	readonly renew?: undefined
	readonly ttlSeconds?: undefined
	readonly onRenewalError?: undefined
	readonly leaseIntervalMs?: undefined
}

export type KubernetesSandboxOptions = KubernetesSandboxBaseOptions &
	(KubernetesSandboxLeaseOptions | KubernetesSandboxUnleasedOptions)

function detectEnvironment(): SandboxEnvironment {
	// The guest runs Linux; the enum describes the host-facing shape of the
	// worker, not the isolation technology under it. Firecracker's guest
	// reports the same for the same reason.
	return 'linux-namespace'
}

/**
 * What this backend hands back: the SDK contract, with the optional members
 * it DOES implement narrowed to present, so a caller that composes one —
 * `workspace.ts` wraps this handle — does not have to re-check for a method
 * this file always defines.
 */
export type KubernetesSandboxHandle = Sandbox &
	Required<
		Pick<
			Sandbox,
			'openTerminal' | 'openTcpConnection' | 'openStdio' | 'walkFiles' | 'readFileStream'
		>
	>

/**
 * Build the handle. It does NOT run the acquire-time privilege probe — that
 * is `create()`'s job in `index.ts`, so that a refusal can destroy this
 * object before any caller has a reference to it, and so this function stays
 * usable by the workspace path that runs its own probe.
 */
export function buildKubernetesSandbox(options: KubernetesSandboxOptions): KubernetesSandboxHandle {
	// The cluster owns this name. Preserving it verbatim as the sandbox id —
	// as the Firecracker backend preserves its orchestrator's — means a log
	// line carrying an id is also a `kubectl get sandbox` argument.
	const id = options.name as SandboxId
	const transport = options.transport
	// Captured as a const so the conditional member below narrows: the method
	// is on the handle if and only if this is defined, decided once, here.
	const setNetworkPolicy = options.setNetworkPolicy

	type Lifecycle = 'active' | 'retiring' | 'destroyed' | 'gone'
	let lifecycle: Lifecycle = 'active'
	let activeExecutions = 0
	let teardownPromise: Promise<void> | undefined
	let teardownComplete = false
	let retirementPromise: Promise<SandboxRetirementObservation> | undefined
	const terminals = new Set<TerminalSession>()
	const stdioChannels = new Set<KubernetesOwnedStdioChannel>()
	// An effect whose outcome is unknown: busy until this handle is destroyed.
	let fenced = false

	// No `renew` ⇒ no expiry to move ⇒ no loop. `stop()` on the undefined
	// case is the caller's problem to not have, which is why every use below
	// goes through `lease?.stop()`.
	const renew = options.renew
	const ttlSeconds = options.ttlSeconds
	// The type above already pairs the two. This is the runtime half of the
	// same rule, for a caller that reached here through a cast or from
	// JavaScript: a lease stamping `now + 0` expires the moment it is written,
	// and every tick would report success while the controller deleted the
	// object underneath it.
	if (renew !== undefined && (typeof ttlSeconds !== 'number' || ttlSeconds <= 0)) {
		throw new Error(
			`kubernetes: sandbox ${options.name} was given a lease renewal with ttlSeconds ${String(ttlSeconds)}. A renewal re-stamps shutdownTime as now + ttlSeconds, so a zero or absent TTL stamps an expiry that has already passed and the object is reaped while the loop reports every tick a success. Pass renew and a positive ttlSeconds together, or neither — an object with no expiry (a persistent workspace) runs no renewal loop.`,
		)
	}
	// `ttlSeconds === undefined` is unreachable once `renew` is defined — the
	// throw above saw to that — and is written out anyway because it is what
	// narrows the field to a number for the constructor below.
	const lease =
		renew === undefined || ttlSeconds === undefined
			? undefined
			: new KubernetesLeaseRenewal({
					ttlSeconds,
					renew,
					onGone: () => {
						// The object is gone; the pod behind the address went with it.
						// Refuse every later call by name rather than let it dial into a
						// connect timeout with nothing to explain it.
						if (lifecycle === 'active') lifecycle = 'gone'
					},
					...(options.onRenewalError !== undefined
						? { onRenewalError: options.onRenewalError }
						: {}),
					...(options.leaseIntervalMs !== undefined ? { intervalMs: options.leaseIntervalMs } : {}),
				})
	lease?.start()

	const assertAdmissible = (operation: string): void => {
		if (lifecycle === 'active') return
		if (lifecycle === 'gone') throw new KubernetesSandboxGoneError(operation, options.name)
		throw new KubernetesSandboxDestroyedError(operation, options.name)
	}

	const teardown = (signal?: AbortSignal): Promise<void> => {
		if (lifecycle === 'active') lifecycle = 'retiring'
		lease?.stop()
		if (teardownComplete) return Promise.resolve()
		if (teardownPromise) return teardownPromise
		const shared = options.release(signal).then(
			() => {
				teardownComplete = true
				lifecycle = 'destroyed'
			},
			(error: unknown) => {
				// A failed teardown must stay retryable; keeping the rejected
				// promise would answer every later destroy() with the same
				// stale failure.
				if (teardownPromise === shared) teardownPromise = undefined
				throw error
			},
		)
		teardownPromise = shared
		return shared
	}

	/**
	 * A command whose cancellation the guest could not confirm may still be
	 * running in that pod, so the pod stops being reusable. Retire it and
	 * report whether the retirement landed, on the error the caller is about
	 * to receive.
	 */
	const retire = (): Promise<SandboxRetirementObservation> => {
		if (lifecycle === 'active') lifecycle = 'retiring'
		retirementPromise ??= new OperationDeadline(
			RETIREMENT_TIMEOUT_MS,
			`kubernetes sandbox ${options.name} retirement`,
		)
			.run(async (signal) => await teardown(signal))
			.then(() => ({ accepted: true as const }))
			.catch((error: unknown) => ({
				accepted: false as const,
				error: error instanceof Error ? error : new Error(String(error)),
			}))
		return retirementPromise
	}

	/**
	 * What an unconfirmed cancellation does to THIS sandbox: retire it, or
	 * whatever the owner's hook decided instead — see
	 * {@link KubernetesSandboxBaseOptions.onUnconfirmedCancellation}.
	 */
	const observeUnconfirmedCancellation = async (
		error: RemoteCancellationUnknownError,
	): Promise<SandboxRetirementObservation> => {
		const decide = options.onUnconfirmedCancellation
		if (decide === undefined) return await retire()
		try {
			return await decide(error)
		} catch (hookError: unknown) {
			// The caller is already receiving `error`; a hook that threw must
			// not replace it, and must not be reported as a teardown that was
			// attempted either.
			return {
				accepted: false,
				error: hookError instanceof Error ? hookError : new Error(String(hookError)),
			}
		}
	}

	const runExecution = async <T>(operation: string, run: () => Promise<T>): Promise<T> => {
		assertAdmissible(operation)
		activeExecutions += 1
		try {
			return await run()
		} catch (error) {
			if (error instanceof RemoteCancellationUnknownError) {
				error.retirement = await observeUnconfirmedCancellation(error)
			}
			throw error
		} finally {
			activeExecutions = Math.max(0, activeExecutions - 1)
		}
	}

	return {
		id,
		get status(): SandboxStatus {
			// Four members, and no new one: a cluster-side disappearance and a
			// host-side destroy both read as 'destroyed' here and are told
			// apart by the error a later call throws.
			if (lifecycle !== 'active') return 'destroyed'
			return fenced || activeExecutions > 0 ? 'busy' : 'ready'
		},
		rootDir: options.rootDir,
		environment: detectEnvironment(),

		async exec(
			command: string,
			argv?: string[],
			opts?: SandboxExecOptions,
		): Promise<SandboxExecResult> {
			return await runExecution('exec', async () => await transport.exec(command, argv, opts))
		},

		/**
		 * Every `tcp` request dials a fresh connection, so its envelope is
		 * also that connection's first, not-yet-authenticated frame and is
		 * bounded by the guest's pre-auth frame ceiling (8 MiB by default).
		 * A body above it is no longer a refusal: the transport splits it
		 * into parts that each fit, writes them to a temporary sibling of
		 * the target and finishes with an atomic rename, so this method
		 * takes a body of any size the transport's `maxWriteFileBytes`
		 * admits (1 GiB by default). The named refusals that remain are
		 * passed through unwrapped so a caller can catch them BY CLASS:
		 * `AgentWriteFileTooLargeError` for a body above that bound, and
		 * `AgentPreauthFrameTooLargeError` for an oversized body against a
		 * guest too old to advertise the part protocol.
		 */
		async writeFile(path: string, content: string | Buffer): Promise<void> {
			assertAdmissible('writeFile')
			const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
			await transport.writeFile(path, buf)
		},

		/**
		 * A whole-file read is served by the guest's streamed op when the
		 * guest advertises it, so neither side holds the file's base64 form
		 * or its JSON envelope in one piece and a file of any size this
		 * workspace's disk holds can be read. `offset`/`length` ask for one
		 * slice instead; a guest too old to honour them is refused with
		 * `AgentReadFileStreamUnsupportedError` rather than answering with
		 * the whole file.
		 */
		async readFile(path: string, readOptions?: SandboxReadFileOptions): Promise<Buffer> {
			assertAdmissible('readFile')
			return await transport.readFile(path, readOptions)
		},

		/**
		 * Chunks, in order, with nothing whole at either end — what a host
		 * draining a large output file before `destroy()` needs. The
		 * admissibility check runs at the call, not per chunk: a workspace
		 * suspended mid-stream takes its pod's connection with it, which is
		 * what ends the iteration.
		 */
		readFileStream(path: string, readOptions?: SandboxReadFileOptions): AsyncIterable<Buffer> {
			assertAdmissible('readFileStream')
			return transport.readFileStream(path, readOptions)
		},

		// Present only when the backend was configured for per-sandbox egress
		// — see {@link KubernetesSandboxBaseOptions.setNetworkPolicy}. The
		// admissibility gate is this file's, not the writer's, so a destroyed
		// or cluster-removed sandbox refuses BY NAME here, exactly as every
		// other method does, rather than failing at the API server one round
		// trip later.
		...(setNetworkPolicy !== undefined
			? {
					setNetworkPolicy: async (policy: SandboxNetworkPolicy): Promise<void> => {
						assertAdmissible('setNetworkPolicy')
						await setNetworkPolicy(policy)
					},
				}
			: {}),

		async openTerminal(terminalOptions: OpenTerminalOptions): Promise<TerminalSession> {
			assertAdmissible('openTerminal')
			const terminal = await transport.openTerminal(terminalOptions)
			terminals.add(terminal)
			void terminal.exited.finally(() => terminals.delete(terminal))
			return terminal
		},

		/**
		 * A process in the guest with interactive stdin and stdout and no PTY,
		 * over the guest agent's `stdio` op. Never a host subprocess: a guest
		 * that predates the op refuses by name. Owned like a terminal, so
		 * `destroy()` kills and awaits every channel it returned.
		 */
		async openStdio(
			command: string,
			args: readonly string[] = [],
			stdioOptions?: SandboxStdioOptions,
		): Promise<SandboxStdioChannel> {
			assertAdmissible('openStdio')
			const channel = await openKubernetesGuestStdio(
				{
					open: async (openOptions) => await transport.openGuestStdio(openOptions),
					acquire: async (signal) => {
						signal?.throwIfAborted()
						assertAdmissible('openStdio')
						activeExecutions += 1
						let released = false
						return () => {
							if (released) return
							released = true
							activeExecutions = Math.max(0, activeExecutions - 1)
						}
					},
					fence: () => {
						fenced = true
					},
					assertStillAdmissible: () => assertAdmissible('openStdio'),
				},
				command,
				args,
				stdioOptions,
			)
			stdioChannels.add(channel)
			// A destroy that began in the gap since the channel was built has
			// already taken its snapshot of the set.
			if (lifecycle !== 'active') {
				await channel.terminate()
				assertAdmissible('openStdio')
			}
			const forget = () => {
				stdioChannels.delete(channel)
			}
			void channel.closed.then(forget, forget)
			return channel
		},

		async openTcpConnection(
			connectOptions: SandboxTcpConnectOptions,
		): Promise<SandboxTcpConnection> {
			assertAdmissible('openTcpConnection')
			return await transport.openTcpConnection(connectOptions)
		},

		async listFiles(rootPath: string): Promise<readonly SandboxFileEntry[]> {
			return await runExecution('listFiles', async () => {
				// Same wire as docker/aci/firecracker: `find -printf '%p\t%s\n'`,
				// parsed line by line, with a non-zero exit (a root that does
				// not exist yet) mapped to "empty" as the SDK contract asks.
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

		/**
		 * Bounded, lazy file discovery — the method the SDK's `glob` and
		 * `grep` builtins refuse a sandbox for not having.
		 *
		 * Built on {@link walkFilesViaExec}, the same host-side enumerator the
		 * Firecracker and docker backends use, over this transport's `exec`:
		 * the guest needs no new agent op, because the walk IS an execution —
		 * `node -e` running the SDK's own walk program and streaming one JSONL
		 * record per match. The guest image is `node:22-bookworm-slim` (see
		 * `k8s/Dockerfile`) and the agent is itself node, so node on the
		 * guest's PATH is a precondition of the agent existing rather than a
		 * new requirement this method introduces.
		 *
		 * Ownership is the same as `exec`'s, and deliberately NOT
		 * `runExecution`'s: that helper wraps one awaited call, and a walk is a
		 * sequence of them. `activeExecutions` is therefore held for the whole
		 * walk rather than per entry — `status` reads `busy` from the first
		 * `next()` to the last, never flapping between yields — and an
		 * unconfirmed cancellation retires this handle exactly as a failed
		 * `exec` cancel does, on the same error class and through the same
		 * `retire()`.
		 *
		 * Cancellation: `options.signal` and the consumer's own
		 * `iterator.return()` both abort the underlying `exec`, which sends
		 * the guest a `cancel-execution` and kills the walk's process group —
		 * so breaking out of the loop after five entries leaves nothing
		 * running in the pod.
		 */
		async *walkFiles(
			rootPath: string,
			walkOptions: SandboxWalkFilesOptions,
		): AsyncIterable<SandboxFileEntry> {
			assertAdmissible('walkFiles')
			activeExecutions += 1
			try {
				yield* walkFilesViaExec(
					async (command, argv, execOpts) => await transport.exec(command, argv, execOpts),
					rootPath,
					walkOptions,
				)
			} catch (error) {
				// The same rule `runExecution` applies, inlined because a
				// generator cannot be wrapped by it: a command whose
				// cancellation the guest could not confirm may still be running
				// in that pod, so the pod stops being reusable.
				//
				// TWO SITES, ONE RULE. This block and `runExecution`'s must
				// change together — #480, which owns the unconfirmed-cancel
				// rule for this backend, is the next change to both, and a
				// change that lands in one of them is a bug in the other.
				if (error instanceof RemoteCancellationUnknownError) {
					error.retirement = await retire()
				}
				throw error
			} finally {
				activeExecutions = Math.max(0, activeExecutions - 1)
			}
		},

		async destroy(destroyOptions?: SandboxDestroyOptions): Promise<void> {
			if (retirementPromise) {
				const observation = await retirementPromise
				if (observation.accepted) return
				retirementPromise = undefined
			}
			// A terminal owns an interactive process tree in this pod. Stop and
			// await every one before releasing the object, so the SDK's
			// ownership contract is real rather than best-effort bookkeeping.
			lifecycle = lifecycle === 'active' ? 'retiring' : lifecycle
			lease?.stop()
			const activeTerminals = [...terminals]
			for (const terminal of activeTerminals) terminal.kill('SIGKILL')
			await Promise.allSettled(activeTerminals.map((terminal) => terminal.exited))
			terminals.clear()
			// A guest stdio channel owns a process group in this pod, so it is
			// stopped and awaited here for the same reason a terminal is.
			const activeChannels = [...stdioChannels]
			await Promise.allSettled(activeChannels.map((channel) => channel.terminate()))
			stdioChannels.clear()
			// Deleting the claim cascades to the sandbox it adopted through the
			// ownerReferences the controller re-parents on bind, so one DELETE
			// retires the pod, the Service and the object. An object that is
			// already gone counts as released — that is the state DELETE was
			// asking for.
			await teardown(destroyOptions?.signal)
		},
	}
}
