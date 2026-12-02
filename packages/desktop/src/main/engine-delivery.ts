import { dirname, join } from 'node:path'
import type { AcpKernelFacts } from '@namzu/sdk'
import type { EngineVersions } from '../shared/engine-delivery-protocol.js'
import { bundledCliEntry } from './bundled-runtime.js'
import type { SpawnSpec } from './host-launcher.js'
import { type DeliveryClock, EngineDelivery } from './kernel/delivery.js'
import { bundledFactsReader, kernelFromInitialize } from './kernel/facts.js'
import { type FetchLike, createFeedFetch } from './kernel/feed-fetch.js'
import { nodeFs } from './kernel/fs.js'
import {
	KERNEL_CHANNEL,
	KERNEL_CONTRACT_RANGE,
	feedBase,
	isAllowedFeedUrl,
	parseTestKey,
	trustedKeys,
} from './kernel/keys.js'
import { createKernelLog } from './kernel/log.js'
import { KernelManager } from './kernel/manager.js'
import { type ProbeResult, createProbe, createSelfCheck } from './kernel/self-check.js'
import { KernelStore } from './kernel/store.js'
import { isKernelVersion } from './kernel/version.js'
import { REQUIRED_EXTENSIONS } from './required-extensions.js'
import { readRuntimeVersions } from './runtime-versions.js'

/**
 * Builds the engine delivery from what the app knows (section 5). Returns undefined when the
 * feature is off: no signing key is trusted, there is no bundled engine to compare with, or the app
 * is not packaged and was not handed a feed address (`engineDeliveryAllowed`). With nothing returned
 * the app does exactly what it did before engines could be fetched: no request, no folder, no
 * screen, no timer.
 */

export interface EngineDeliveryOptions {
	isPackaged: boolean
	resourcesPath: string | undefined
	/** `<userData>`: the engines live in `<userData>/kernel`. */
	userData: string
	env: NodeJS.ProcessEnv
	platform: string
	arch: string
	/** The app's own executable: it runs an engine as node. */
	execPath: string
	clientVersion: string
	fetch: FetchLike
	clock: DeliveryClock
	/** The setting "Keep the engine up to date". */
	enabled: () => boolean
	publish: ConstructorParameters<typeof EngineDelivery>[0]['publish']
	/** Node flags that must precede the engine's entry file. */
	nodeFlags: () => string[]
	/** For tests: replaces the compiled keys. */
	compiledKeys?: Parameters<typeof trustedKeys>[0]['compiled']
	firstCheckDelayMs?: number
	/** For tests: replaces the real feed address. */
	compiledFeed?: string
}

/** Where a development run (never a packaged app) gets a stand-in for the bundled engine. */
export function developmentBundledEntry(
	options: Pick<EngineDeliveryOptions, 'isPackaged' | 'env'>,
	hasTestKey: boolean,
): string | undefined {
	if (options.isPackaged || !hasTestKey) return undefined
	const folder = options.env.NAMZU_KERNEL_TEST_BUNDLED_DIR
	return folder ? join(folder, 'dist', 'bin.js') : undefined
}

/**
 * Asks an engine what it is, once: its `--version` and the `kernel` object of its `initialize`
 * answer. The fallback for a bundled folder that has no kernel.json (an older installer).
 */
export async function askBundledEngine(
	probe: (entry: string) => Promise<ProbeResult>,
	entry: string,
): Promise<AcpKernelFacts & { commandLine: string }> {
	const seen = await probe(entry)
	if (!seen.ok) throw new Error(seen.problem)
	const kernel = kernelFromInitialize(seen.initialize)
	const word = seen.versionOutput.trim().split(/\s+/u).at(-1)
	const commandLine = kernel?.commandLine ?? (isKernelVersion(word) ? word : undefined)
	if (!kernel || !commandLine) throw new Error('the engine did not say what it is')
	return { ...kernel, commandLine }
}

/**
 * Whether this run may talk to a feed at all. "Packaged" is `app.isPackaged` (Electron: true only
 * for an installed build, false for a development run, an end-to-end run and a preview). A packaged
 * app uses the compiled feed address. An unpackaged run never reaches the compiled address: it
 * contacts a feed only when `NAMZU_KERNEL_FEED_URL` names an allowed address (HTTPS, or HTTP to this
 * machine), which is the input the engine end-to-end files give.
 */
export function engineDeliveryAllowed(
	options: Pick<EngineDeliveryOptions, 'isPackaged' | 'env'>,
): boolean {
	if (options.isPackaged) return true
	const override = options.env.NAMZU_KERNEL_FEED_URL
	return Boolean(override) && isAllowedFeedUrl(override as string)
}

export function createEngineDelivery(options: EngineDeliveryOptions): EngineDelivery | undefined {
	try {
		return buildEngineDelivery(options)
	} catch {
		// Setting the feature up must never keep the app from starting: without it the app runs as it
		// did before engines could be fetched.
		return undefined
	}
}

function buildEngineDelivery(options: EngineDeliveryOptions): EngineDelivery | undefined {
	if (!engineDeliveryAllowed(options)) return undefined
	const keys = trustedKeys({
		isPackaged: options.isPackaged,
		env: options.env,
		...(options.compiledKeys ? { compiled: options.compiledKeys } : {}),
	})
	if (keys.length === 0) return undefined
	const bundledEntry =
		bundledCliEntry({ isPackaged: options.isPackaged, resourcesPath: options.resourcesPath }) ??
		developmentBundledEntry(
			options,
			parseTestKey(options.env.NAMZU_KERNEL_TEST_PUBLIC_KEY) !== undefined,
		)
	if (!bundledEntry) return undefined

	const log = createKernelLog({
		fs: nodeFs,
		path: join(options.userData, 'kernel', 'updates.log'),
		now: options.clock.now,
		hide: [options.userData],
	})
	const store = new KernelStore({
		root: join(options.userData, 'kernel'),
		fs: nodeFs,
		now: options.clock.now,
		log,
	})
	const probe = createProbe({
		program: options.execPath,
		env: options.env,
		requiredExtensions: REQUIRED_EXTENSIONS,
		after: options.clock.after,
		clientVersion: options.clientVersion,
		log,
	})
	const manager = new KernelManager({
		store,
		keys,
		bundledEntry,
		bundledFacts: bundledFactsReader({
			fs: nodeFs,
			cliFolder: dirname(dirname(bundledEntry)),
			// An engine folder without kernel.json says what it is when it is asked once.
			ask: () => askBundledEngine(probe, bundledEntry),
		}),
		platform: options.platform,
		arch: options.arch,
		contractRange: KERNEL_CONTRACT_RANGE,
		enabled: options.enabled,
		override: () => options.env.NAMZU_DESKTOP_CLI || undefined,
	})
	const feed = feedBase({
		isPackaged: options.isPackaged,
		override: options.env.NAMZU_KERNEL_FEED_URL,
		...(options.compiledFeed ? { compiled: options.compiledFeed } : {}),
	})
	const versionsOf = (entry: string): EngineVersions => {
		const read = readRuntimeVersions(entry)
		return {
			...(read.cliVersion ? { commandLine: read.cliVersion } : {}),
			...(read.sdkVersion ? { engine: read.sdkVersion } : {}),
		}
	}
	const ready = (async () => {
		await store.open()
		await manager.cleanup()
	})().catch((error: unknown) => {
		log('open-failed', { message: error instanceof Error ? error.message : String(error) })
	})
	return new EngineDelivery({
		manager,
		ready,
		channel: KERNEL_CHANNEL,
		feedBase: feed,
		fetch: createFeedFetch({ fetch: options.fetch, after: options.clock.after }),
		selfCheck: createSelfCheck({
			program: options.execPath,
			env: options.env,
			requiredExtensions: REQUIRED_EXTENSIONS,
			after: options.clock.after,
			clientVersion: options.clientVersion,
			log,
		}),
		clock: options.clock,
		...(options.firstCheckDelayMs !== undefined
			? { firstCheckDelayMs: options.firstCheckDelayMs }
			: {}),
		bundledVersions: () => versionsOf(bundledEntry),
		versionsOf,
		spec: (entry): SpawnSpec => ({
			program: options.execPath,
			args: [...options.nodeFlags(), entry, 'acp', '--desktop'],
			env: { ...options.env, ELECTRON_RUN_AS_NODE: '1' },
		}),
		publish: options.publish,
		log,
		flushLog: () => log.flush(),
	})
}

/**
 * Adapts a platform `fetch` (the app's network stack) to what the check reads: the body is read
 * through its reader, so no particular stream flavour is needed.
 */
export function webFetch(
	call: (
		url: string,
		init: {
			headers: Record<string, string>
			redirect: 'manual'
			credentials: 'omit'
			signal: AbortSignal
		},
	) => Promise<Response>,
): FetchLike {
	return async (url, init) => {
		const response = await call(url, init)
		// A redirect has no body worth reading; releasing it frees the connection.
		if (response.status >= 300 && response.status < 400)
			await response.body?.cancel().catch(() => undefined)
		const stream = response.status >= 300 && response.status < 400 ? null : response.body
		return {
			status: response.status,
			...(response.url ? { url: response.url } : {}),
			location: response.headers.get('location'),
			body: stream
				? (async function* () {
						const reader = stream.getReader()
						try {
							for (;;) {
								const { done, value } = await reader.read()
								if (done) return
								yield value as Uint8Array
							}
						} finally {
							await reader.cancel().catch(() => undefined)
						}
					})()
				: null,
		}
	}
}
