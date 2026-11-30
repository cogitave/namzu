import { spawn } from 'node:child_process'

import type { LLMProvider } from '@namzu/sdk'

/**
 * A command that prints a provider's API key, run on demand and remembered for a while.
 *
 * The command is the person's own: it comes from their config file or the managed one, never
 * from a project (see `PROJECT_DROPPED_KEYS` in `config/load.ts`). What it prints is a secret:
 * it is held in memory, handed to the provider and nowhere else. No message, log line or error
 * here contains it, and none contains the command's error output either, which a helper that
 * fails half-way may fill with the same secret.
 */

/** One command: a string runs through the shell, a list runs as the program and its arguments. */
export type ApiKeyHelperCommand = string | readonly string[]

/** Five minutes. `NAMZU_API_KEY_HELPER_TTL_MS` replaces it. */
export const DEFAULT_API_KEY_HELPER_TTL_MS = 300_000
/** A helper that has not answered by now is stopped. */
export const API_KEY_HELPER_TIMEOUT_MS = 30_000
/** More output than this is not a key. */
const MAX_OUTPUT_BYTES = 64 * 1024

export function apiKeyHelperTtlMs(env: NodeJS.ProcessEnv = process.env): number {
	const raw = env.NAMZU_API_KEY_HELPER_TTL_MS?.trim()
	if (!raw) return DEFAULT_API_KEY_HELPER_TTL_MS
	const value = Number(raw)
	return Number.isFinite(value) && value >= 0 ? value : DEFAULT_API_KEY_HELPER_TTL_MS
}

/** Why a helper gave no key. The text never holds what the helper printed. */
export class ApiKeyHelperError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'ApiKeyHelperError'
	}
}

/** Runs one command and returns what it printed on stdout. */
export type ApiKeyHelperRunner = (
	command: ApiKeyHelperCommand,
	context: { readonly env: NodeJS.ProcessEnv; readonly signal: AbortSignal },
) => Promise<string>

/** The real runner: the helper's stdin is closed, its stderr is read and thrown away. */
export const runApiKeyHelperProcess: ApiKeyHelperRunner = (command, { env, signal }) =>
	new Promise<string>((resolve, reject) => {
		const child =
			typeof command === 'string'
				? spawn(command, { shell: true, env, stdio: ['ignore', 'pipe', 'pipe'], signal })
				: spawn(command[0] as string, command.slice(1), {
						env,
						stdio: ['ignore', 'pipe', 'pipe'],
						signal,
					})
		const chunks: Buffer[] = []
		let size = 0
		let tooLarge = false
		child.stdout?.on('data', (chunk: Buffer) => {
			size += chunk.length
			if (size > MAX_OUTPUT_BYTES) {
				if (!tooLarge) {
					tooLarge = true
					child.kill('SIGKILL')
				}
				return
			}
			chunks.push(chunk)
		})
		child.stderr?.on('data', () => {})
		child.on('error', (error) => {
			if (signal.aborted) reject(new ApiKeyHelperError('did not answer in time'))
			else {
				const code = (error as NodeJS.ErrnoException).code ?? 'error'
				reject(new ApiKeyHelperError(`could not start (${code})`))
			}
		})
		child.on('close', (code, killedBy) => {
			if (tooLarge) return reject(new ApiKeyHelperError('printed more than 64 KB'))
			if (signal.aborted) return reject(new ApiKeyHelperError('did not answer in time'))
			if (code !== 0) {
				return reject(
					new ApiKeyHelperError(
						killedBy ? `was stopped by ${killedBy}` : `exited with status ${code}`,
					),
				)
			}
			resolve(Buffer.concat(chunks).toString('utf8'))
		})
	})

/** The key a helper's output holds: one line, trimmed, with no control characters. */
export function keyFromHelperOutput(output: string): string {
	const key = output.trim()
	if (key === '') throw new ApiKeyHelperError('printed nothing')
	// A key goes into a request header: a line break or a control character in it would let the
	// helper's output add headers of its own.
	for (const char of key) {
		const code = char.charCodeAt(0)
		if (code < 0x20 || code === 0x7f) {
			throw new ApiKeyHelperError('printed more than one line or a control character')
		}
	}
	return key
}

export interface ApiKeyHelperOptions {
	readonly command: ApiKeyHelperCommand
	readonly env?: NodeJS.ProcessEnv
	/** The environment for each run, read when it starts; replaces `env` for the command. */
	readonly resolveEnv?: () => NodeJS.ProcessEnv
	/** How long a key is kept. Absent: `NAMZU_API_KEY_HELPER_TTL_MS`, else five minutes. */
	readonly ttlMs?: number
	readonly timeoutMs?: number
	readonly now?: () => number
	readonly run?: ApiKeyHelperRunner
	/** Told, with text that holds no secret, when a failed run left the kept key in use. */
	readonly onStale?: (message: string) => void
}

export interface ApiKeyHelper {
	/**
	 * The key. A kept one younger than the TTL is returned without running anything; otherwise the
	 * command runs (one run at a time, however many ask). `force` runs it whatever the age, for a
	 * key the service just refused. A run that fails keeps serving the last key (and starts its age
	 * over, so a broken helper is not run on every call); with no key to fall back on, or on
	 * `force`, it throws an `ApiKeyHelperError`.
	 */
	get(options?: { readonly force?: boolean }): Promise<string>
	/** Forget the kept key. */
	reset(): void
}

export function createApiKeyHelper(options: ApiKeyHelperOptions): ApiKeyHelper {
	const env = options.env ?? process.env
	const ttlMs = options.ttlMs ?? apiKeyHelperTtlMs(env)
	const timeoutMs = options.timeoutMs ?? API_KEY_HELPER_TIMEOUT_MS
	const now = options.now ?? Date.now
	const run = options.run ?? runApiKeyHelperProcess
	let kept: { value: string; at: number } | undefined
	let inflight: Promise<string> | undefined
	let epoch = 0
	let runs = 0
	let storedRun = 0

	const execute = async (): Promise<string> => {
		const controller = new AbortController()
		const timer = setTimeout(() => controller.abort(), timeoutMs)
		try {
			return keyFromHelperOutput(
				await run(options.command, {
					env: options.resolveEnv?.() ?? env,
					signal: controller.signal,
				}),
			)
		} catch (error) {
			if (error instanceof ApiKeyHelperError) throw error
			throw new ApiKeyHelperError(
				controller.signal.aborted ? 'did not answer in time' : 'could not be run',
			)
		} finally {
			clearTimeout(timer)
		}
	}

	return {
		async get({ force = false } = {}) {
			if (!force && kept && now() - kept.at < ttlMs) return kept.value
			if (inflight && !force) return inflight
			const started = epoch
			const seq = ++runs
			const attempt = execute().then(
				(value) => {
					// A slow older run must not replace the key a newer (forced) run stored.
					if (started === epoch && seq > storedRun) {
						storedRun = seq
						kept = { value, at: now() }
					}
					return value
				},
				(error: unknown) => {
					const reason = error instanceof ApiKeyHelperError ? error.message : 'failed'
					if (!force && kept && started === epoch) {
						// A run older than the stored key must not make that key look fresher.
						if (seq > storedRun) kept = { value: kept.value, at: now() }
						options.onStale?.(
							`The API key helper ${reason}; the key from its last run stays in use.`,
						)
						return kept.value
					}
					throw new ApiKeyHelperError(`The API key helper ${reason}.`)
				},
			)
			inflight = attempt
			const clear = () => {
				if (inflight === attempt) inflight = undefined
			}
			attempt.then(clear, clear)
			return attempt
		},
		reset() {
			epoch += 1
			kept = undefined
			inflight = undefined
		},
	}
}

/** Whether `error` is a service refusing the key (a 401 or 403 answer). */
export function isKeyRefusal(error: unknown): boolean {
	const status =
		(error as { status?: unknown; statusCode?: unknown } | null)?.status ??
		(error as { statusCode?: unknown } | null)?.statusCode
	return status === 401 || status === 403
}

/**
 * A provider whose key comes from a helper. It is built from the key as it stands; `sync` (before a
 * turn) asks the helper again, which answers from its memory until the TTL has passed, and builds
 * the provider anew when the key changed. A call the service refuses with 401 or 403 before it has
 * sent anything back runs the helper once more, and when that gives a different key the call is
 * made again with it.
 */
export interface HelperProvider extends LLMProvider {
	/** The key the provider is built with now. */
	readonly currentKey: string
	sync(): Promise<void>
}

export function createHelperProvider(options: {
	readonly helper: ApiKeyHelper
	readonly initialKey: string
	readonly build: (key: string) => LLMProvider
}): HelperProvider {
	let key = options.initialKey
	let inner = options.build(key)
	const adopt = (next: string): boolean => {
		if (next === key) return false
		inner = options.build(next)
		key = next
		return true
	}
	const wrapped = {
		get currentKey() {
			return key
		},
		async sync() {
			adopt(await options.helper.get())
		},
		chatStream(params: Parameters<LLMProvider['chatStream']>[0]) {
			return (async function* () {
				const used = key
				let sent = false
				try {
					for await (const chunk of inner.chatStream(params)) {
						sent = true
						yield chunk
					}
					return
				} catch (error) {
					if (sent || !isKeyRefusal(error) || key !== used) throw error
					let next: string
					try {
						next = await options.helper.get({ force: true })
					} catch {
						throw error
					}
					if (!adopt(next)) throw error
				}
				yield* inner.chatStream(params)
			})()
		},
	}
	return new Proxy(wrapped as unknown as HelperProvider, {
		get(target, property, receiver) {
			if (property in target) return Reflect.get(target, property, receiver)
			const value = Reflect.get(inner, property)
			return typeof value === 'function' ? value.bind(inner) : value
		},
		has(target, property) {
			return property in target || property in inner
		},
	})
}
