/**
 * `Sandbox.openStdio` for a Kubernetes task sandbox: the host's
 * {@link SandboxStdioChannel} over the guest agent's `stdio` op.
 *
 * What it promises, and where each part is kept:
 *
 *  - **The process runs in the guest.** There is no host fallback: a guest
 *    that does not advertise `guest-stdio` refuses the open by name
 *    ({@link AgentGuestStdioUnsupportedError}) and nothing starts.
 *  - **One connection owns the process.** The agent kills the process group
 *    when that connection closes, and `exit` carries `groupConfirmed`, so
 *    {@link SandboxStdioChannel.closed} resolves only on a confirmed stop
 *    and rejects on a lost or unconfirmed one.
 *  - **The sandbox owns the channel.** `sandbox.ts` tracks every channel it
 *    returned and `destroy()` kills and awaits each one before the object is
 *    released, as it does for terminals.
 *  - **Bounded, backpressured output.** Output waits in a bounded queue for
 *    one consumer; past the bound the connection is paused, which stops the
 *    guest reading the process's pipes.
 *  - **An RPC owns an effect barrier.** {@link SandboxStdioChannel.beginOperation}
 *    keeps the sandbox `busy` until the exact reply is seen, and an unknown
 *    outcome fences the sandbox (`busy` until it is destroyed).
 */
import type {
	SandboxStdioChannel,
	SandboxStdioEvent,
	SandboxStdioOperation,
	SandboxStdioOptions,
} from '@namzu/sdk'

import {
	type AgentStdioOpenOptions,
	type AgentStdioStream,
	GUEST_STDIO_MAX_WRITE_BYTES,
} from '../firecracker/transport.js'

/** Output the consumer has not taken yet; past it the guest is paused. */
export const KUBERNETES_STDIO_MAX_QUEUED_BYTES = 4 * 1024 * 1024
/** How long `close()` waits for the guest to confirm before it drops the connection. */
export const KUBERNETES_STDIO_CLOSE_CONFIRM_MS = 5_000

export interface KubernetesGuestStdioHost {
	open(options: AgentStdioOpenOptions): Promise<AgentStdioStream>
	/** Admission plus busy accounting for one write or operation; returns the release. */
	acquire(signal?: AbortSignal): Promise<() => void>
	/** An effect's outcome is unknown: the sandbox may not be reused. */
	fence(): void
	/** The sandbox was destroyed or removed while this open was in flight. */
	assertStillAdmissible(): void
}

export interface KubernetesOwnedStdioChannel extends SandboxStdioChannel {
	/** For `destroy()`: end the process now and settle `closed`, never throwing. */
	terminate(): Promise<void>
}

export async function openKubernetesGuestStdio(
	host: KubernetesGuestStdioHost,
	command: string,
	args: readonly string[],
	options?: SandboxStdioOptions,
): Promise<KubernetesOwnedStdioChannel> {
	if (!command || typeof command !== 'string' || args.some((arg) => typeof arg !== 'string'))
		throw new Error('Guest stdio requires a command and literal argv')
	options?.signal?.throwIfAborted()
	await options?.assertExecutionAllowed?.()
	options?.signal?.throwIfAborted()
	host.assertStillAdmissible()

	const queue: SandboxStdioEvent[] = []
	let queuedBytes = 0
	let paused = false
	// Once closing, output is dropped: nobody is owed it, and the guest must
	// be read again so its exit frame can arrive.
	let discarding = false
	let consumerWake: (() => void) | undefined
	let claimed = false
	let terminal = false
	let failure: Error | undefined
	let closing: Promise<void> | undefined
	// Assigned once the open resolves; output may arrive in that same read.
	const live: { stream?: AgentStdioStream } = {}
	let resolveClosed!: () => void
	let rejectClosed!: (error: Error) => void
	const closed = new Promise<void>((resolve, reject) => {
		resolveClosed = resolve
		rejectClosed = reject
	})
	// An embedding transport may attach only after connect resolves.
	void closed.catch(() => {})
	const operations = new Set<{ unknown(): void }>()
	const unknown = () => {
		host.fence()
		for (const operation of operations) operation.unknown()
	}
	const finish = (error?: Error) => {
		if (terminal) return
		terminal = true
		failure = error
		options?.signal?.removeEventListener('abort', onAbort)
		consumerWake?.()
		if (error) rejectClosed(error)
		else resolveClosed()
	}
	const onOutput = (name: 'stdout' | 'stderr', data: Uint8Array) => {
		if (terminal || discarding) return
		queue.push({ stream: name, data })
		queuedBytes += data.length
		consumerWake?.()
		if (queuedBytes >= KUBERNETES_STDIO_MAX_QUEUED_BYTES && !paused) {
			paused = true
			live.stream?.pause()
		}
	}
	const opened = await host.open({
		command,
		args,
		...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
		...(options?.env !== undefined ? { env: options.env } : {}),
		...(options?.signal !== undefined ? { signal: options.signal } : {}),
		onOutput,
	})
	live.stream = opened
	if (paused) opened.pause()
	void opened.exited.then(
		(exit) => {
			if (!exit.groupConfirmed) {
				if (operations.size) unknown()
				finish(new Error('Guest stdio process-group termination was not confirmed'))
				return
			}
			finish()
		},
		(error: unknown) => {
			// A lost stream: the guest kills the group on connection close, but
			// this host saw no confirmation, so an in-flight request is unknown.
			if (operations.size) unknown()
			finish(error instanceof Error ? error : new Error('Guest stdio stream failed'))
		},
	)
	try {
		host.assertStillAdmissible()
	} catch (error) {
		opened.kill('SIGKILL')
		opened.destroy()
		throw error
	}

	/**
	 * Admission for one write or operation: the sandbox's own gate, then the
	 * caller's `assertExecutionAllowed`, which the contract says is rechecked
	 * before every write and operation and not only when the channel opens.
	 */
	const admit = async (signal?: AbortSignal): Promise<() => void> => {
		signal?.throwIfAborted()
		const release = await host.acquire(signal)
		try {
			await options?.assertExecutionAllowed?.()
			signal?.throwIfAborted()
		} catch (error) {
			release()
			throw error
		}
		return release
	}

	const close = (): Promise<void> => {
		if (closing) return closing
		// Closing MCP does not prove an external application stopped.
		if (operations.size) unknown()
		closing = (async () => {
			discarding = true
			queue.length = 0
			queuedBytes = 0
			paused = false
			opened.resume()
			opened.kill('SIGKILL')
			let timer: ReturnType<typeof setTimeout> | undefined
			const unconfirmed = new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					// No confirmation: drop the connection so the guest kills the group
					// on close, and report that this host could not see it happen.
					opened.destroy()
					reject(new Error('Guest stdio process-group termination was not confirmed'))
				}, KUBERNETES_STDIO_CLOSE_CONFIRM_MS)
			})
			try {
				await Promise.race([closed, unconfirmed])
			} finally {
				if (timer) clearTimeout(timer)
			}
		})().catch((error: unknown) => {
			unknown()
			throw error
		})
		// Rejections here are reported through the returned promise only.
		void closing.catch(() => {})
		return closing
	}
	const onAbort = () => {
		void close().catch(() => {})
	}
	options?.signal?.addEventListener('abort', onAbort, { once: true })
	if (options?.signal?.aborted) onAbort()

	return {
		closed,
		close,
		async terminate() {
			try {
				await close()
			} catch {
				opened.destroy()
			}
			await closed.catch(() => {})
		},
		events: {
			async *[Symbol.asyncIterator]() {
				if (claimed) throw new Error('Guest stdio supports one stream consumer')
				claimed = true
				while (true) {
					const event = queue.shift()
					if (event) {
						queuedBytes -= event.data.length
						if (paused && queuedBytes < KUBERNETES_STDIO_MAX_QUEUED_BYTES / 2) {
							paused = false
							opened.resume()
						}
						yield event
					} else if (terminal) {
						if (failure) throw failure
						return
					} else
						await new Promise<void>((resolve) => {
							consumerWake = resolve
						})
				}
			},
		},
		async beginOperation(signal): Promise<SandboxStdioOperation> {
			if (terminal || closing) throw new Error('Guest stdio channel has ended')
			const release = await admit(signal)
			if (terminal || closing) {
				release()
				throw new Error('Guest stdio channel has ended')
			}
			let ended = false
			const operation = {
				unknown: () => {
					if (ended) return
					ended = true
					host.fence()
					operations.delete(operation)
				},
			}
			operations.add(operation)
			return {
				complete() {
					if (ended) return
					ended = true
					operations.delete(operation)
					release()
				},
				outcomeUnknown: operation.unknown,
			}
		},
		async write(data, signal) {
			if (terminal || closing) throw new Error('Guest stdio channel has ended')
			const bytes = typeof data === 'string' ? Buffer.from(data) : data
			if (bytes.length > GUEST_STDIO_MAX_WRITE_BYTES)
				throw new Error('Guest stdio write exceeds 1 MiB; split the byte stream')
			const release = await admit(signal)
			let issued = false
			try {
				if (terminal || closing) throw new Error('Guest stdio channel has ended')
				signal?.throwIfAborted()
				issued = true
				await opened.write(bytes, signal)
			} catch (error) {
				// A failed acknowledgement cannot prove the process did not receive it.
				if (issued) unknown()
				throw error
			} finally {
				release()
			}
		},
	}
}
