import { Worker } from 'node:worker_threads'

import type {
	PluginHookContext,
	PluginHookDefinition,
	PluginHookResult,
} from '../../types/plugin/index.js'
import { toErrorMessage } from '../../utils/error.js'
import type { Logger } from '../../utils/logger.js'
import { restrictHookVerdict } from '../shell-hook-restrict.js'
import {
	type ShellHookCall,
	type ShellHookEvent,
	type ShellHookOptions,
	shellHookInputFor,
	shellHookPayload,
	shellHookVerdict,
} from '../shell-hook.js'
import { type CapabilityBridge, createCapabilityBridge } from './capabilities.js'
import {
	endedSentence,
	hookFailureRecovery,
	hookModuleRecovery,
	withHookModuleRecovery,
} from './consent.js'
import {
	MODULE_HOOK_EVENTS,
	classicEventName,
	classicWrittenName,
	resolvePattern,
} from './events.js'
import { type HookModuleScan, SUPPORTED_CAPABILITY_CALLS, scanHookModule } from './scan.js'
import { HOOK_WORKER_SOURCE } from './worker-source.js'

/** What a hook has to answer in, as the module is told by `next.budget`. */
export const HOOK_MODULE_BUDGET_MS = 10_000
/**
 * The most time one dispatch may take in all, calls on `$` included, as a
 * multiple of the budget. The budget itself stands still while a call is
 * outstanding; this is what keeps a chain of calls from holding a hook open.
 */
export const HOOK_MODULE_CEILING_FACTOR = 6
/** How long a `.catch` has to answer once its hook overran. */
export const HOOK_MODULE_CATCH_MS = 1_000

/** The worker as the host sees it, so a test can stand in for it. */
export interface HookModuleTransport {
	post(message: unknown): void
	onMessage(listener: (message: any) => void): void
	/** Called once when the worker is gone, with why. */
	onExit(listener: (reason: string) => void): void
	terminate(): Promise<void>
}

export type HookModuleTransportFactory = () => HookModuleTransport

/** The clock the budgets run on. A test drives its own. */
export interface HookModuleClock {
	now(): number
	setTimeout(callback: () => void, ms: number): unknown
	clearTimeout(handle: unknown): void
}

const realClock: HookModuleClock = {
	now: () => performance.now(),
	setTimeout: (callback, ms) => setTimeout(callback, ms),
	clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/** A worker thread running {@link HOOK_WORKER_SOURCE}. It never keeps the process alive. */
export const workerTransport: HookModuleTransportFactory = () => {
	const worker = new Worker(HOOK_WORKER_SOURCE, {
		eval: true,
		env: {},
		stdout: true,
		stderr: true,
		resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
	})
	worker.unref()
	let exited = false
	return {
		post: (message) => worker.postMessage(message),
		onMessage: (listener) => {
			worker.on('message', listener)
		},
		onExit: (listener) => {
			const once = (reason: string): void => {
				if (exited) return
				exited = true
				listener(reason)
			}
			worker.on('error', (error) => once(toErrorMessage(error)))
			worker.on('exit', (code) => once(`it exited with code ${code}`))
		},
		terminate: async () => {
			await worker.terminate()
		},
	}
}

/**
 * The nouns a module reaches the host through on `$`. A host that does not
 * want a module to touch its files, processes or network names them in
 * {@link StartHookModuleOptions.refuseCapabilities}.
 */
export type HookModuleCapability = 'process' | 'fs' | 'http' | 'store' | 'env'

/**
 * Every capability that reaches the machine the host runs on: programs
 * (`process`), files (`fs`, and `store`, which is a file in the plugin's data
 * folder), the network (`http`) and the host's variables (`env`). Leaves a
 * module that computes and logs.
 */
export const HOST_REACHING_CAPABILITIES: readonly HookModuleCapability[] = Object.freeze([
	'process',
	'fs',
	'http',
	'store',
	'env',
])

export interface StartHookModuleOptions {
	readonly plugin: {
		readonly name: string
		/** The plugin's folder. */
		readonly root: string
		/** The folder kept for the plugin's data (`NAMZU_PLUGIN_DATA`). */
		readonly dataDir?: string
	}
	/** The module, relative to the plugin. */
	readonly entry: string
	readonly projectDir: string
	/** How an event becomes the input a hook reads; the same options a command hook gets. */
	readonly shell: ShellHookOptions
	readonly log: Logger
	/** The scan, when the caller has just made one. Read again otherwise. */
	readonly scan?: HookModuleScan
	/** The plugin's options. Empty until a plugin can ask for some. */
	readonly options?: Readonly<Record<string, unknown>>
	readonly budgetMs?: number
	readonly catchMs?: number
	readonly clock?: HookModuleClock
	readonly transport?: HookModuleTransportFactory
	/**
	 * Refuse a module whose scan declares a call on any of these nouns of `$`
	 * (`$.process.run`, `$.fs.read`, `$.http.fetch`, ...). The module is not
	 * loaded, its guards answer as a failed guard does, and `message` says which
	 * call and where. The bridge also refuses a call on these nouns whatever a
	 * worker sends, so a call the scan did not see still goes nowhere. Absent,
	 * nothing is refused. When `shell.execute` is set and no `bridge` is given,
	 * `process` is refused too, since the bridge would start the program on the host.
	 */
	readonly refuseCapabilities?: readonly HookModuleCapability[]
	/**
	 * Answers the calls on `$` instead of the bridge made on this host, so a
	 * host that runs the worker (see {@link HOOK_WORKER_SOURCE} and
	 * `transport`) and its calls elsewhere owns both. Only the calls the
	 * module's scan declared, and `refuseCapabilities` does not name, reach it.
	 */
	readonly bridge?: CapabilityBridge
	readonly environment?: Readonly<Record<string, string | undefined>>
	readonly fetch?: typeof fetch
	/** Called once, with the reason, when the module stops running for any cause but being disposed. */
	readonly onUnload?: (message: string) => void
}

export interface HookModuleHandle {
	readonly scan: HookModuleScan
	readonly status: 'running' | 'unloaded'
	/** Why the module is not running, when it is not. */
	readonly message?: string
	/** The hooks to attach to the plugin manager. */
	readonly hooks: readonly PluginHookDefinition[]
	/** End the worker. Safe to call again. */
	dispose(): Promise<void>
}

interface Pending {
	readonly resolve: (outcome: DispatchOutcome) => void
	remaining: number
	startedAt: number
	timer: unknown
	/** Fires when the dispatch has taken too long in all, whatever the hook is waiting on. */
	ceiling: unknown
	phase: 'budget' | 'grace'
	paused: boolean
}

type DispatchOutcome =
	| { readonly kind: 'value'; readonly value: unknown; readonly failures: readonly string[] }
	| { readonly kind: 'failed'; readonly message: string }

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The first refusal of a scan, as one line. */
function refusalLine(scan: HookModuleScan): string {
	const first = scan.refusals[0]
	if (first === undefined) return 'the module was refused'
	const more = scan.refusals.length > 1 ? ` (and ${scan.refusals.length - 1} more)` : ''
	return `${first.file}:${first.line}: ${first.message}${more}`
}

/**
 * What a module is shown for a tool call: the tool, the id of the call and the
 * tool's own arguments beside them. `tool` and `tool_use_id` are the engine's,
 * so no argument can stand over them.
 */
function toolEnvelope(payload: Record<string, unknown>): Record<string, unknown> {
	const input = isRecord(payload.tool_input) ? payload.tool_input : {}
	return { ...input, tool: payload.tool_name, tool_use_id: payload.tool_use_id }
}

/**
 * The module's answer for a classic event as the JSON a command hook prints.
 * Both kinds of hook then go through the same reading, so the same answer has
 * the same effect whichever wrote it.
 */
function answerAsJson(
	event: ShellHookEvent,
	value: unknown,
): { readonly json: Record<string, unknown> } | { readonly problem: string } {
	if (!isRecord(value)) return { problem: 'its answer is not an object' }
	const top: Record<string, unknown> = {}
	const specific: Record<string, unknown> = {}
	const strings = (key: string): string[] | undefined | 'bad' => {
		const list = value[key]
		if (list === undefined) return undefined
		return Array.isArray(list) && list.every((item) => typeof item === 'string')
			? (list as string[])
			: 'bad'
	}
	const context = strings('additionalContext')
	if (context === 'bad') return { problem: '`additionalContext` is a list of strings' }
	if (context !== undefined && context.length > 0) specific.additionalContext = context.join('\n')

	if (event === 'pre_tool_use') {
		const { allow, ask, deny, updatedInput } = value
		if (allow !== undefined && allow !== true) return { problem: 'an allow that is not true' }
		if (ask !== undefined && typeof ask !== 'string')
			return { problem: 'an ask that is not a string' }
		if (deny !== undefined && typeof deny !== 'string')
			return { problem: 'a deny that is not a string' }
		const given = [allow, ask, deny].filter((item) => item !== undefined).length
		if (given > 1) return { problem: 'allow, ask and deny are one answer: only one is given' }
		if (allow === true) specific.permissionDecision = 'allow'
		if (typeof ask === 'string') {
			specific.permissionDecision = 'ask'
			specific.permissionDecisionReason = ask
		}
		if (typeof deny === 'string') {
			specific.permissionDecision = 'deny'
			specific.permissionDecisionReason = deny
		}
		if (updatedInput !== undefined) {
			if (!isRecord(updatedInput)) return { problem: '`updatedInput` is an object' }
			specific.updatedInput = updatedInput
		}
	} else {
		if (value.block !== undefined) {
			if (typeof value.block !== 'string') return { problem: '`block` is a string' }
			top.decision = 'block'
			top.reason = value.block
		}
		if (value.preventContinuation !== undefined) {
			if (value.preventContinuation !== true) return { problem: '`preventContinuation` is true' }
			top.continue = false
		}
		if (value.stopReason !== undefined) {
			if (typeof value.stopReason !== 'string') return { problem: '`stopReason` is a string' }
			top.stopReason = value.stopReason
		}
		const watch = strings('watchPaths')
		if (watch === 'bad') return { problem: '`watchPaths` is a list of strings' }
		if (watch !== undefined) specific.watchPaths = watch
		if (value.updatedToolOutput !== undefined) specific.updatedToolOutput = value.updatedToolOutput
		if (value.updatedMCPToolOutput !== undefined) {
			specific.updatedMCPToolOutput = value.updatedMCPToolOutput
		}
		if (value.decision !== undefined) {
			if (!isRecord(value.decision))
				return { problem: '`decision` is {behavior: "allow"} or {behavior: "deny"}' }
			specific.decision = value.decision
		}
		if (value.permissionDecision !== undefined) {
			if (!['allow', 'deny', 'ask'].includes(String(value.permissionDecision))) {
				return { problem: '`permissionDecision` is "allow", "deny" or "ask"' }
			}
			specific.permissionDecision = value.permissionDecision
			if (typeof value.permissionDecisionReason === 'string') {
				specific.permissionDecisionReason = value.permissionDecisionReason
			}
		}
	}
	if (Object.keys(specific).length > 0) {
		top.hookSpecificOutput = { hookEventName: classicWrittenName(event), ...specific }
	}
	return { json: top }
}

/**
 * Start the hooks module of one plugin: read it, and run it in a worker of its
 * own. The result lists the hooks to attach. A module that is refused, throws
 * where it loads or registers nothing that runs here is reported in `message`
 * and runs nothing; the plugin's other hooks are not touched.
 *
 * The worker is started when the first event it hooks arrives, not before, so a
 * plugin that is enabled and never reaches one of its events costs nothing.
 */
export async function startHookModule(options: StartHookModuleOptions): Promise<HookModuleHandle> {
	const { plugin, log } = options
	const clock = options.clock ?? realClock
	const budgetMs = options.budgetMs ?? HOOK_MODULE_BUDGET_MS
	const catchMs = options.catchMs ?? HOOK_MODULE_CATCH_MS
	const scan = options.scan ?? scanHookModule(plugin.root, options.entry)
	const label = `${plugin.name}/${options.entry}`
	const attrs = { 'namzu.plugin.name': plugin.name, 'namzu.hook_module.entry': options.entry }

	let status: 'running' | 'unloaded' = 'running'
	let message: string | undefined
	const unload = (why: string): void => {
		if (status === 'unloaded') return
		status = 'unloaded'
		message = why
		log.warn('Hooks module not loaded', { ...attrs, 'namzu.hook_module.reason': why })
		options.onUnload?.(why)
	}
	let disposed = false
	const recovery = hookModuleRecovery(plugin.name)
	/** A refusal says how to get past it; a message that already says so is not told twice. */
	const withRecovery = (text: string): string => withHookModuleRecovery(text, plugin.name)
	const commandLabel = `module ${label}`
	const failurePolicy = (event: ShellHookEvent, why: string): PluginHookResult => {
		log.warn('Hooks module hook failed', {
			...attrs,
			'namzu.hook.event': event,
			'namzu.hook_module.reason': why,
		})
		// A hook that failed leaves the module loaded, so its way out is not a new session; a message that
		// is already an unload or refusal text carries its own recovery.
		const closed = why.includes(recovery)
			? why
			: `${endedSentence(why)} ${hookFailureRecovery(plugin.name)}`
		const line = `${commandLabel}: ${closed}`
		// A guard that failed does not wave the call through: the call is refused and the model is told why.
		if (event === 'pre_tool_use') return { action: 'error', message: line }
		if (event === 'pre_skill_shell_command') return { action: 'skip', reason: line }
		// A permission request that gets no decision stays with the person: the prompt is still asked.
		return { action: 'continue', notice: line }
	}
	/** The events whose hooks gate a call: a gate that did not load must not read as a gate that passed. */
	const guards = new Set<ShellHookEvent>([
		'pre_tool_use',
		'pre_skill_shell_command',
		'permission_request',
	])

	const unloaded = (why: string, refusedGuards?: ReadonlySet<ShellHookEvent>): HookModuleHandle => {
		unload(why)
		// A refused module's guards never attached, which reads as a guard that passed. The events its
		// scan saw it hook are still answered as a failed guard is, so a refusal does not wave calls through.
		const hooks: PluginHookDefinition[] = []
		for (const event of MODULE_HOOK_EVENTS) {
			if (!refusedGuards?.has(event)) continue
			hooks.push({
				event,
				handler: async (): Promise<PluginHookResult> =>
					disposed ? { action: 'continue' } : failurePolicy(event, why),
			} as PluginHookDefinition)
		}
		return {
			scan,
			status,
			message: why,
			hooks,
			dispose: async () => {
				disposed = true
			},
		}
	}

	if (scan.refusals.length > 0 || scan.program === undefined) {
		// A refusal can come from a name the scan does not follow, so which events the module hooks is
		// unknown, and unknown reads as guarding: every guarding event is answered as a failed guard.
		const seen = guards
		return unloaded(withRecovery(`hooks module ${label} not loaded: ${refusalLine(scan)}`), seen)
	}
	const program = scan.program
	const runnable = new Set<ShellHookEvent>()
	for (const hook of scan.hooks) for (const event of hook.runs) runnable.add(event)
	if (runnable.size === 0) {
		return unloaded(
			scan.hooks.length === 0
				? `hooks module ${label} registers no hook, so it is not loaded.`
				: `hooks module ${label} registers hooks that Namzu has no event for, so it is not loaded.`,
		)
	}

	// What the host will not let a module reach: named by the host, and a program on the host when
	// the host's own hooks are run elsewhere and no bridge of its own was given.
	const refused = new Set<string>(options.refuseCapabilities ?? [])
	if (options.shell.execute !== undefined && options.bridge === undefined) refused.add('process')
	const refusedCalls = scan.calls.filter((call) => refused.has(call.call.split('.')[1] ?? ''))
	if (refusedCalls.length > 0) {
		const first = refusedCalls[0]
		const more = refusedCalls.length > 1 ? ` (and ${refusedCalls.length - 1} more)` : ''
		return unloaded(
			withRecovery(
				`hooks module ${label} not loaded: ${first?.file}:${first?.line}: ${first?.call} is a call this host does not allow a module${more}`,
			),
			guards,
		)
	}
	const declaredCalls = scan.calls
		.filter((call) => call.supported && !refused.has(call.call.split('.')[1] ?? ''))
		.map((call) => call.call)
	const own: CapabilityBridge | undefined = options.bridge
	const bridge: CapabilityBridge =
		own !== undefined
			? {
					call: async (noun, method, args) => {
						// What the module's own scan declared is all its calls reach, whatever the worker sends.
						if (!declaredCalls.includes(`$.${noun}.${method}`)) {
							throw new Error(`$.${noun}.${method} is not among the calls this module declares`)
						}
						return own.call(noun, method, args)
					},
					endProcesses: () => own.endProcesses(),
				}
			: createCapabilityBridge({
					root: plugin.root,
					...(plugin.dataDir !== undefined ? { dataDir: plugin.dataDir } : {}),
					projectDir: options.projectDir,
					envNames: scan.envNames,
					// What the module's own scan declared is all its calls reach, whatever the worker sends.
					allowedCalls: declaredCalls,
					...(options.environment !== undefined ? { environment: options.environment } : {}),
					...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
					log,
					pluginName: plugin.name,
				})

	// --- the worker --------------------------------------------------------
	let transport: HookModuleTransport | undefined
	let ready: Promise<void> | undefined
	/** For each registration, in order: the Namzu events it runs on. */
	let registrationEvents: ReadonlySet<ShellHookEvent>[] = []
	const pending = new Map<number, Pending>()
	let nextId = 1
	let outstandingCalls = 0
	let loaded:
		| ((registrations: { pattern: string; hasMatcher: boolean }[] | string) => void)
		| undefined

	const settle = (id: number, outcome: DispatchOutcome): void => {
		const entry = pending.get(id)
		if (entry === undefined) return
		pending.delete(id)
		clock.clearTimeout(entry.timer)
		clock.clearTimeout(entry.ceiling)
		entry.resolve(outcome)
		// Nothing is waiting on a program the module started any more.
		if (pending.size === 0) bridge.endProcesses()
	}
	/** A cancelled dispatch whose worker has not answered yet: it is ended if it stays silent. */
	const abandoned = new Map<number, unknown>()
	const forgetAbandoned = (id: number): void => {
		const timer = abandoned.get(id)
		if (timer === undefined) return
		abandoned.delete(id)
		clock.clearTimeout(timer)
	}

	const armTimer = (id: number): void => {
		const entry = pending.get(id)
		if (entry === undefined) return
		entry.startedAt = clock.now()
		entry.paused = false
		entry.timer = clock.setTimeout(() => onTimer(id), entry.remaining)
	}
	const onTimer = (id: number): void => {
		const entry = pending.get(id)
		if (entry === undefined) return
		if (entry.phase === 'budget') {
			// The hook overran: tell it, and give its `.catch` the grace to answer.
			entry.phase = 'grace'
			entry.remaining = catchMs
			transport?.post({ t: 'overrun', id })
			armTimer(id)
			return
		}
		transport?.post({ t: 'grace-over', id })
		settle(id, { kind: 'failed', message: `exceeded ${budgetMs}ms budget` })
		// A worker that did not answer in the grace may be stuck in a loop: end it, and load afresh next time.
		void endWorker('the hooks worker was ended after a hook overran')
	}
	const pauseAll = (): void => {
		for (const entry of pending.values()) {
			if (entry.paused) continue
			entry.remaining = Math.max(0, entry.remaining - (clock.now() - entry.startedAt))
			clock.clearTimeout(entry.timer)
			entry.paused = true
		}
	}
	const resumeAll = (): void => {
		for (const id of pending.keys()) {
			const entry = pending.get(id)
			if (entry?.paused) armTimer(id)
		}
	}

	const endWorker = async (reason: string): Promise<void> => {
		const current = transport
		transport = undefined
		ready = undefined
		if (current === undefined) return
		for (const id of [...pending.keys()]) settle(id, { kind: 'failed', message: reason })
		for (const id of [...abandoned.keys()]) forgetAbandoned(id)
		outstandingCalls = 0
		bridge.endProcesses()
		try {
			await current.terminate()
		} catch {
			// A worker that is already gone cannot be ended again.
		}
	}

	const onMessage =
		(worker: HookModuleTransport) =>
		(incoming: any): void => {
			if (transport !== worker) return
			switch (incoming?.t) {
				case 'loaded':
					loaded?.(incoming.error !== undefined ? String(incoming.error) : incoming.registrations)
					return
				case 'result':
					forgetAbandoned(incoming.id)
					settle(
						incoming.id,
						incoming.ok
							? { kind: 'value', value: incoming.value, failures: incoming.failures ?? [] }
							: { kind: 'failed', message: String(incoming.message) },
					)
					return
				case 'log':
					log.debug('Plugin hooks module console output', {
						...attrs,
						'namzu.hook_module.console_level': String(incoming.level),
						'namzu.hook_module.text': String(incoming.text),
					})
					return
				case 'call': {
					outstandingCalls += 1
					if (outstandingCalls === 1) pauseAll()
					const reply = (body: Record<string, unknown>): void => {
						outstandingCalls = Math.max(0, outstandingCalls - 1)
						if (outstandingCalls === 0) resumeAll()
						if (transport === worker) worker.post({ t: 'call-result', cid: incoming.cid, ...body })
					}
					bridge
						.call(
							String(incoming.noun),
							String(incoming.method),
							Array.isArray(incoming.args) ? incoming.args : [],
						)
						.then(
							(value) => reply({ ok: true, value }),
							(error) => reply({ ok: false, message: toErrorMessage(error) }),
						)
					return
				}
			}
		}

	const start = (): Promise<void> => {
		if (ready !== undefined) return ready
		const worker = (options.transport ?? workerTransport)()
		transport = worker
		worker.onMessage(onMessage(worker))
		worker.onExit((reason) => {
			if (transport !== worker) return
			transport = undefined
			ready = undefined
			for (const id of [...pending.keys()]) {
				settle(id, { kind: 'failed', message: `the hooks worker died (${reason})` })
			}
			loaded?.(`the hooks worker died (${reason})`)
		})
		const attempt = new Promise<void>((resolve, reject) => {
			const timer = clock.setTimeout(() => {
				loaded = undefined
				reject(new Error(`it did not finish loading within ${budgetMs}ms`))
			}, budgetMs)
			loaded = (registrations) => {
				clock.clearTimeout(timer)
				loaded = undefined
				if (typeof registrations === 'string') {
					reject(new Error(registrations))
					return
				}
				// What the module registered is judged here, where the patterns are known.
				const events: ReadonlySet<ShellHookEvent>[] = []
				const seen = new Map<string, number>()
				for (const [index, registration] of registrations.entries()) {
					const resolved = resolvePattern(registration.pattern)
					if (!resolved.ok) {
						reject(new Error(resolved.message))
						return
					}
					if (!registration.hasMatcher) {
						const earlier = seen.get(registration.pattern)
						if (earlier !== undefined) {
							reject(
								new Error(
									`on("${registration.pattern}") is registered twice without a matcher; the first is registration ${earlier + 1}`,
								),
							)
							return
						}
						seen.set(registration.pattern, index)
					}
					events.push(new Set(resolved.runs))
				}
				if (registrations.length === 0) {
					reject(new Error('it registers nothing'))
					return
				}
				registrationEvents = events
				resolve()
			}
			worker.post({
				t: 'load',
				program,
				name: plugin.name,
				root: plugin.root,
				options: options.options ?? {},
				nouns: Object.fromEntries(
					Object.entries(SUPPORTED_CAPABILITY_CALLS).map(([noun, methods]) => [noun, [...methods]]),
				),
			})
		})
		ready = attempt.catch(async (error) => {
			await endWorker('the hooks worker was ended')
			throw error
		})
		return ready
	}

	const dispatch = async (
		name: string,
		e: unknown,
		registrations: readonly number[],
		signal: AbortSignal | undefined,
	): Promise<DispatchOutcome> => {
		try {
			await start()
		} catch (error) {
			const why = withRecovery(`hooks module ${label} failed to load: ${toErrorMessage(error)}`)
			unload(why)
			return { kind: 'failed', message: why }
		}
		const worker = transport
		if (worker === undefined) return { kind: 'failed', message: 'the hooks worker is not running' }
		const id = nextId++
		return new Promise<DispatchOutcome>((resolve) => {
			const entry: Pending = {
				resolve,
				remaining: budgetMs,
				startedAt: clock.now(),
				timer: undefined,
				ceiling: clock.setTimeout(() => {
					if (!pending.has(id)) return
					settle(id, {
						kind: 'failed',
						message: `exceeded ${budgetMs * HOOK_MODULE_CEILING_FACTOR}ms in all, the time spent in calls included`,
					})
					void endWorker('the hooks worker was ended after a hook held its dispatch open')
				}, budgetMs * HOOK_MODULE_CEILING_FACTOR),
				phase: 'budget',
				paused: outstandingCalls > 0,
			}
			pending.set(id, entry)
			if (!entry.paused) armTimer(id)
			signal?.addEventListener(
				'abort',
				() => {
					if (!pending.has(id)) return
					transport?.post({ t: 'abort', id })
					settle(id, { kind: 'failed', message: 'the turn was cancelled' })
					// A hook stuck in a loop never answers: if the worker is silent for the grace, it is ended.
					abandoned.set(
						id,
						clock.setTimeout(() => {
							abandoned.delete(id)
							void endWorker('the hooks worker was ended after a cancelled hook did not stop')
						}, catchMs),
					)
				},
				{ once: true },
			)
			worker.post({ t: 'dispatch', id, name, e, regs: registrations })
		})
	}

	// --- the hooks ---------------------------------------------------------
	const hooks: PluginHookDefinition[] = []
	for (const event of MODULE_HOOK_EVENTS) {
		if (!runnable.has(event)) continue
		const eventName = classicEventName(event) as string
		hooks.push({
			event,
			handler: async (context: PluginHookContext): Promise<PluginHookResult> => {
				if (status === 'unloaded') {
					// A module that never loaded guards nothing, so a guarding event is answered as a failed guard is.
					if (disposed || !guards.has(event)) return { action: 'continue' }
					return failurePolicy(event, message ?? `hooks module ${label} is not loaded`)
				}
				const input = shellHookInputFor(event, context, options.shell, { toolNames: 'written' })
				const payload = JSON.parse(shellHookPayload(input)) as Record<string, unknown>
				const e = event === 'pre_tool_use' ? toolEnvelope(payload) : payload
				// The module may not have been started yet; its registrations tell which hooks hear this.
				try {
					await start()
				} catch (error) {
					const why = withRecovery(`hooks module ${label} failed to load: ${toErrorMessage(error)}`)
					unload(why)
					return guards.has(event) ? failurePolicy(event, why) : { action: 'continue', notice: why }
				}
				const registrations: number[] = []
				for (const [index, events] of registrationEvents.entries()) {
					if (events.has(event)) registrations.push(index)
				}
				if (registrations.length === 0) return { action: 'continue' }
				const outcome = await dispatch(eventName, e, registrations, context.signal)
				if (outcome.kind === 'failed') return failurePolicy(event, outcome.message)
				if (outcome.failures.length > 0) return failurePolicy(event, outcome.failures.join('; '))
				const json = answerAsJson(event, outcome.value)
				if ('problem' in json) return failurePolicy(event, json.problem)
				const call: ShellHookCall = {
					...(context.toolName !== undefined ? { toolName: context.toolName } : {}),
					...(context.toolInput !== undefined ? { toolInput: context.toolInput } : {}),
				}
				const verdict = shellHookVerdict(
					event,
					{ type: 'command', command: commandLabel },
					{ exitCode: 0, timedOut: false, stdout: JSON.stringify(json.json), stderr: '' },
					log,
					call,
				)
				return options.shell.restrictVerdicts === true
					? restrictHookVerdict(verdict, log, { event, command: commandLabel })
					: verdict
			},
		} as PluginHookDefinition)
	}

	return {
		scan,
		get status() {
			return status
		},
		get message() {
			return message
		},
		hooks,
		dispose: async () => {
			disposed = true
			status = 'unloaded'
			await endWorker('the hooks worker was stopped')
		},
	}
}
