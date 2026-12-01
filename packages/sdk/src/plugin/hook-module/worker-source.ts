/**
 * The program a hooks module runs in, as the text of a worker thread.
 *
 * It is text, not a file, so it runs the same from the SDK's own build, from a
 * bundle and from a test, with nothing to locate on disk. It is plain script:
 * `require` is the worker's own (there is no import in it), and it holds no
 * dependency.
 *
 * The module itself runs in a `node:vm` context of its own: the language's
 * builtins, `console`, and nothing else. No `require`, no `process`, no timers,
 * no network, no web classes. What a module can do beyond computing goes through
 * `$`, and `$` is a set of messages to the host, which decides.
 *
 * Nothing the worker made in its own realm is handed to the module. Everything
 * the module can touch (`$`, `console`, the event, `next`, its signal, the
 * errors it catches) is made by a bootstrap script that runs inside the context,
 * and the worker talks to that script in strings only, so no object the module
 * can reach has the worker's `Function` behind its `constructor`. The context
 * is made from a sandbox with no prototype and with code generation from
 * strings off, and the worker's own function constructors are replaced by ones
 * that throw, so a reference that still leaked would not reach `process`. It is
 * a worker thread, not a process boundary, and it runs with the permissions of
 * the user who runs Namzu: these are layers that make an escape hard, not a
 * sandbox, and a hostile module is not contained against a flaw in V8 itself. A
 * module runs only after the person has been told what it does, and what it
 * calls on `$` is checked before it runs.
 *
 * Messages to the worker: `load`, `dispatch`, `overrun`, `grace-over`, `abort`,
 * `call-result`. Messages from it: `loaded`, `result`, `call`, `log`.
 */

/** Runs inside the module's context, and is the only code there besides the module. */
const BOOTSTRAP_SOURCE = String.raw`
(function (hostSend, hostEvaluate) {
'use strict'
const MAX_LOG = 4000
const freeze = Object.freeze
const setPrototypeOf = Object.setPrototypeOf
const getPrototypeOf = Object.getPrototypeOf
const objectPrototype = Object.prototype

// What reaches module code from outside this realm is a frozen object with no prototype, never the object
// itself: an error made in the worker's realm has that realm's Function behind its constructor, and a stack
// that names its frames.
const seal = (name, message) => {
	const line = name + ': ' + message
	const toStr = () => line
	setPrototypeOf(toStr, null)
	freeze(toStr)
	return freeze({ __proto__: null, name, message, stack: line, toString: toStr })
}
const SENTINEL = seal('Error', 'a call to the host failed (details unavailable)')

// True only for an object whose prototype chain reaches this realm's Object.prototype within 64 hops: a
// foreign, null-terminated, throwing or over-long chain is not this realm's.
const ownRealm = (value) => {
	let proto = value
	for (let i = 0; i < 64; i++) {
		proto = getPrototypeOf(proto)
		if (proto === objectPrototype) return true
		if (proto === null) return false
	}
	return false
}
const launder = (error) => {
	if (error === null || (typeof error !== 'object' && typeof error !== 'function')) return error
	try {
		if (ownRealm(error)) return error
	} catch (inner) {
		// Not readable: sealed below.
	}
	let name = 'Error'
	let message = ''
	try {
		if (typeof error.name === 'string') name = error.name
	} catch (inner) {
		// Keep the default.
	}
	try {
		if (typeof error.message === 'string') message = error.message
	} catch (inner) {
		// Keep the default.
	}
	return seal(name, message)
}
// Every function the worker hands in is called through this: what it throws is laundered, and nothing is
// called or allocated between a failed launder and the throw.
const guarded = (hostFn) => (...args) => {
	try {
		return hostFn(...args)
	} catch (error) {
		let reason = SENTINEL
		try {
			reason = launder(error)
		} catch (inner) {
			// The sentinel stands.
		}
		throw reason
	}
}
const send = guarded(hostSend)
const evaluate = guarded(hostEvaluate)

const post = (message) => {
	try {
		send(JSON.stringify(message))
		return true
	} catch (error) {
		return false
	}
}

const text = (value) => {
	if (typeof value === 'string') return value
	try {
		const json = JSON.stringify(value)
		return json === undefined ? String(value) : json
	} catch (error) {
		return String(value)
	}
}
const log = (level, args) => {
	post({ t: 'log', level, text: args.map(text).join(' ').slice(0, MAX_LOG) })
}
const messageOf = (error) =>
	error !== null && typeof error === 'object' && typeof error.message === 'string'
		? error.message
		: String(error)

const consoleShim = {}
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
	consoleShim[level] = (...args) => log(level, args)
}
globalThis.console = Object.freeze(consoleShim)

const BUDGET = Object.freeze({ ms: 10000, catchMs: 1000, lingerMs: 5000 })

let pluginName = ''
let pluginRoot = ''
let dollar
let registrations = []
let registering = true
let nextCall = 1
const pendingCalls = new Map()
const dispatches = new Map()

function call(noun, method, args) {
	return new Promise((resolve, reject) => {
		const id = nextCall++
		pendingCalls.set(id, { resolve, reject })
		if (!post({ t: 'call', cid: id, noun, method, args })) {
			pendingCalls.delete(id)
			reject(seal('TypeError', 'the arguments of $.' + noun + '.' + method + ' are not plain data'))
		}
	})
}

function unavailable(path) {
	return () => {
		throw new Error(path + ' is not available in Namzu')
	}
}

const locked = {
	set() {
		throw new TypeError('$ cannot be changed')
	},
	defineProperty() {
		throw new TypeError('$ cannot be changed')
	},
	deleteProperty() {
		throw new TypeError('$ cannot be changed')
	},
}

// One noun of $: the calls Namzu answers go to the host, any other name throws where it is called.
function noun(name, methods) {
	const target = {}
	for (const method of methods) {
		target[method] = (...args) => call(name, method, args)
	}
	Object.freeze(target)
	return new Proxy(target, {
		get(object, key) {
			if (typeof key !== 'string') return undefined
			if (Object.prototype.hasOwnProperty.call(object, key)) return object[key]
			return unavailable('$.' + name + '.' + key)
		},
		...locked,
	})
}

function makeDollar(methodsByNoun) {
	const nouns = { plugin: Object.freeze({ name: pluginName, root: pluginRoot }) }
	for (const key of Object.keys(methodsByNoun)) nouns[key] = noun(key, methodsByNoun[key])
	Object.freeze(nouns)
	return new Proxy(nouns, {
		get(object, key) {
			if (typeof key !== 'string') return undefined
			if (Object.prototype.hasOwnProperty.call(object, key)) return object[key]
			return noun(key, [])
		},
		...locked,
	})
}

function deepFreeze(value, seen) {
	if (value === null || typeof value !== 'object' || seen.has(value)) return value
	seen.add(value)
	for (const key of Object.keys(value)) deepFreeze(value[key], seen)
	return Object.freeze(value)
}

const isRegExp = (value) => Object.prototype.toString.call(value) === '[object RegExp]'

// A matcher is an object of fields of the event: a scalar is ===, a RegExp tests the value as
// a string, an array matches if any element does, an object is a partial of an object.
function matchValue(matcher, value) {
	if (isRegExp(matcher)) {
		matcher.lastIndex = 0
		return typeof value === 'string' || typeof value === 'number' ? matcher.test(String(value)) : false
	}
	if (Array.isArray(matcher)) return matcher.some((item) => matchValue(item, value))
	if (matcher !== null && typeof matcher === 'object') {
		if (value === null || typeof value !== 'object') return false
		return Object.keys(matcher).every((key) => matchValue(matcher[key], value[key]))
	}
	return matcher === value
}

function matches(matcher, event) {
	if (matcher === undefined) return true
	return matchValue(matcher, event)
}

// The signal a hook is given: the parts of an AbortSignal a hook reads, made here.
function makeSignal() {
	const listeners = []
	const signal = {
		aborted: false,
		reason: undefined,
		onabort: null,
		addEventListener(type, listener, options) {
			if (type === 'abort' && typeof listener === 'function') {
				listeners.push({ listener, once: options !== null && typeof options === 'object' && options.once === true })
			}
		},
		removeEventListener(type, listener) {
			for (let i = listeners.length - 1; i >= 0; i--) {
				if (type === 'abort' && listeners[i].listener === listener) listeners.splice(i, 1)
			}
		},
		throwIfAborted() {
			if (signal.aborted) throw signal.reason
		},
	}
	const abort = (reason) => {
		if (signal.aborted) return
		signal.aborted = true
		signal.reason = reason === undefined ? new Error('aborted') : reason
		const event = { type: 'abort', target: signal }
		const calling = []
		if (typeof signal.onabort === 'function') calling.push(signal.onabort)
		for (let i = 0; i < listeners.length; i++) {
			calling.push(listeners[i].listener)
		}
		for (let i = listeners.length - 1; i >= 0; i--) if (listeners[i].once) listeners.splice(i, 1)
		for (const listener of calling) {
			try {
				listener.call(signal, event)
			} catch (error) {
				log('error', ['an abort listener threw: ' + messageOf(error)])
			}
		}
	}
	return { signal: Object.freeze(signal), abort }
}

function loadProgram(program) {
	const cache = new Map()
	const load = (rel) => {
		const cached = cache.get(rel)
		if (cached !== undefined) return cached
		const exports = Object.create(null)
		cache.set(rel, exports)
		const source = program.files[rel]
		if (typeof source !== 'string') throw new Error('no such file in the module: ' + rel)
		// The worker's evaluate is outside this realm: whatever it throws (a RangeError from a stack that ran
		// out is made in its realm) is turned into a message here, so no object of that realm is caught by a module.
		let compiled
		try {
			compiled = evaluate(rel, source)
		} catch (error) {
			compiled = 'the module could not be compiled'
		}
		if (typeof compiled === 'string') throw new Error(compiled)
		compiled(exports, load)
		return exports
	}
	return load(program.entry)
}

async function load(message) {
	pluginName = message.name
	pluginRoot = message.root
	dollar = makeDollar(message.nouns)
	const options = deepFreeze(message.options || {}, new Set())
	const exports = loadProgram(message.program)
	const register = typeof exports.register === 'function' ? exports.register : exports.default
	if (typeof register !== 'function') {
		throw new Error('the module does not export a function named register')
	}
	const on = (pattern, second, third) => {
		if (!registering) throw new Error('on() is called while register() runs, not after')
		const hasMatcher = third !== undefined
		const hook = hasMatcher ? third : second
		if (typeof pattern !== 'string') throw new TypeError('the event name passed to on() is not a string')
		if (typeof hook !== 'function') throw new TypeError('on("' + pattern + '") needs a function as its hook')
		const entry = { pattern, matcher: hasMatcher ? second : undefined, hasMatcher, hook, catcher: undefined }
		registrations.push(entry)
		return Object.freeze({
			catch(handler) {
				if (!registering) throw new Error('.catch() is set while register() runs, not after')
				if (typeof handler !== 'function') throw new TypeError('.catch() takes a function')
				if (entry.catcher !== undefined) throw new Error('on("' + pattern + '") already has a .catch')
				entry.catcher = handler
			},
		})
	}
	const answered = register(on, options)
	if (answered !== null && typeof answered === 'object' && typeof answered.then === 'function') {
		await answered
	}
	registering = false
	post({
		t: 'loaded',
		registrations: registrations.map((entry) => ({ pattern: entry.pattern, hasMatcher: entry.hasMatcher })),
	})
}

async function dispatch(message) {
	const { signal, abort } = makeSignal()
	const state = { abort, overrun: undefined, rejectOverrun: undefined, graceOver: undefined, rejectGrace: undefined }
	state.overrun = new Promise((_, reject) => {
		state.rejectOverrun = reject
	})
	state.overrun.catch(() => undefined)
	state.graceOver = new Promise((_, reject) => {
		state.rejectGrace = reject
	})
	state.graceOver.catch(() => undefined)
	dispatches.set(message.id, state)
	const failures = []
	const event = deepFreeze(message.e, new Set())

	const run = async (position, current) => {
		if (position >= message.regs.length) return {}
		const entry = registrations[message.regs[position]]
		if (!matches(entry.matcher, current)) return run(position + 1, current)
		let called = false
		let beneath
		const next = (changed) => {
			if (!called) {
				called = true
				beneath = run(position + 1, changed === undefined ? current : changed)
			}
			return beneath
		}
		const nextFor = (extra) => {
			const api = (changed) => next(changed)
			Object.assign(api, {
				signal,
				event: message.name,
				origin: Object.freeze({ plugin: pluginName }),
				budget: BUDGET,
				to: (changed) => next(changed),
				is: (pattern) =>
					pattern === message.name ||
					pattern === '*' ||
					(pattern.endsWith('.*') && message.name.startsWith(pattern.slice(0, -1))),
				...extra,
			})
			Object.defineProperty(api, 'called', { get: () => called })
			return api
		}
		let value
		try {
			value = await Promise.race([
				Promise.resolve().then(() => entry.hook(dollar, current, nextFor({}))),
				state.overrun,
			])
			if (value === undefined) throw new Error('the hook returned nothing')
			return value
		} catch (error) {
			const why = entry.pattern + ': ' + messageOf(error)
			if (entry.catcher !== undefined) {
				try {
					const answer = await Promise.race([
						Promise.resolve().then(() => entry.catcher(dollar, current, nextFor({ error: messageOf(error) }))),
						state.graceOver,
					])
					if (answer !== undefined) return answer
				} catch (inner) {
					failures.push(why + ' (and its .catch: ' + messageOf(inner) + ')')
					return called ? beneath : run(position + 1, current)
				}
			}
			failures.push(why)
			// The failed hook is absent: what is beneath it answers.
			return called ? beneath : run(position + 1, current)
		}
	}

	try {
		const value = await run(0, event)
		if (!post({ t: 'result', id: message.id, ok: true, value, failures })) {
			post({ t: 'result', id: message.id, ok: false, message: 'its answer is not plain data', failures })
		}
	} catch (error) {
		post({ t: 'result', id: message.id, ok: false, message: messageOf(error), failures })
	} finally {
		dispatches.delete(message.id)
	}
}

function receive(json) {
	const message = JSON.parse(json)
	switch (message.t) {
		case 'load':
			load(message).catch((error) => post({ t: 'loaded', error: messageOf(error) }))
			return
		case 'dispatch':
			dispatch(message)
			return
		case 'overrun': {
			const state = dispatches.get(message.id)
			if (state !== undefined) {
				state.abort()
				state.rejectOverrun(new Error('exceeded ' + BUDGET.ms + 'ms budget'))
			}
			return
		}
		case 'grace-over': {
			const state = dispatches.get(message.id)
			if (state !== undefined) state.rejectGrace(new Error('its .catch did not answer within the grace'))
			return
		}
		case 'abort': {
			const state = dispatches.get(message.id)
			if (state !== undefined) {
				state.abort()
				state.rejectOverrun(new Error('the turn was cancelled'))
				state.rejectGrace(new Error('the turn was cancelled'))
			}
			return
		}
		case 'call-result': {
			const pending = pendingCalls.get(message.cid)
			if (pending === undefined) return
			pendingCalls.delete(message.cid)
			if (message.ok) pending.resolve(message.value)
			else pending.reject(seal('Error', typeof message.message === 'string' ? message.message : 'the call failed'))
			return
		}
	}
}

return receive
})
`

// Run in the context before anything else is made there: the module's Error gets no way to read frames, and
// the globals a plain context should not have are gone.
const PREPARE_SOURCE = String.raw`(function () {
	'use strict'
	Object.defineProperty(Error, 'prepareStackTrace', {
		value: function () { return '' },
		writable: false,
		configurable: false,
	})
	// A stack that overflows is made by the engine, not by prepareStackTrace: with no frames kept it has none to read.
	Object.defineProperty(Error, 'stackTraceLimit', { value: 0, writable: false, configurable: false })
	for (const name of ['ShadowRealm', 'WebAssembly', 'FinalizationRegistry', 'WeakRef', 'Atomics',
		'SharedArrayBuffer', 'queueMicrotask', '$vm', 'gc', 'edenGC', 'fullGC', 'print', 'readFile', 'Loader']) {
		delete globalThis[name]
	}
})()`

// Run in the context once the bootstrap has made what the module is handed.
const FREEZE_SOURCE = String.raw`(function () {
	'use strict'
	// A frozen prototype makes the data properties on it read-only, so "this.name = x" in an Error subclass
	// would throw: those become accessors whose setter defines the property on the receiver instead.
	function enableOverride(proto, key) {
		const d = Object.getOwnPropertyDescriptor(proto, key)
		if (!d || 'get' in d) return
		const v = d.value
		Object.defineProperty(proto, key, {
			get() { return v },
			set(nv) {
				if (this === proto) return
				Object.defineProperty(this, key, { value: nv, writable: true, enumerable: true, configurable: true })
			},
			enumerable: d.enumerable,
			configurable: true,
		})
	}
	const errorCtors = [Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError,
		globalThis.AggregateError, globalThis.SuppressedError].filter(Boolean)
	for (const [proto, keys] of [
		[Object.prototype, Object.getOwnPropertyNames(Object.prototype)],
		[Function.prototype, ['toString', 'constructor', 'name', 'length']],
		[Array.prototype, ['toString', 'constructor']],
		[Date.prototype, ['toString', 'toLocaleString', 'valueOf', 'constructor']],
		...errorCtors.map((C) => [C.prototype, ['name', 'message', 'toString', 'constructor']]),
	]) for (const key of keys) enableOverride(proto, key)
	const freezeBoth = (C) => {
		Object.freeze(C)
		if (C.prototype) Object.freeze(C.prototype)
	}
	for (const C of [Promise, Object, Array, Function, globalThis.Iterator, Map, Set, WeakMap, WeakSet,
		String, Number, Boolean, Symbol, BigInt, Date, RegExp, ArrayBuffer, DataView, ...errorCtors,
		globalThis.DisposableStack, globalThis.AsyncDisposableStack, globalThis.Intl].filter(Boolean)) freezeBoth(C)
	for (const C of [Object.getPrototypeOf(Int8Array), Int8Array, Uint8Array, Uint8ClampedArray, Int16Array,
		Uint16Array, Int32Array, Uint32Array, globalThis.Float16Array, Float32Array, Float64Array,
		BigInt64Array, BigUint64Array].filter(Boolean)) freezeBoth(C)
	// The constructors of async, generator and async generator functions are reached only from an instance.
	for (const f of [async () => {}, function* () {}, async function* () {}]) {
		Object.freeze(f.constructor)
		Object.freeze(f.constructor.prototype)
	}
	for (const namespace of [JSON, Math, Reflect, Proxy]) Object.freeze(namespace)
	if (typeof Intl !== 'undefined') {
		for (const key of Object.getOwnPropertyNames(Intl)) {
			const C = Intl[key]
			if (typeof C === 'function') freezeBoth(C)
		}
	}
	const iterators = [
		[][Symbol.iterator](), ''[Symbol.iterator](), new Map()[Symbol.iterator](), new Set()[Symbol.iterator](),
		'a'.matchAll(/a/g), (function* () {})(), (async function* () {})(),
	]
	if (typeof Iterator !== 'undefined' && Iterator.from) {
		iterators.push([].values().map((x) => x), Iterator.from({ next: () => ({ done: true }) }))
	}
	try {
		if (typeof Intl !== 'undefined' && Intl.Segmenter) {
			const segments = new Intl.Segmenter().segment('a')
			iterators.push(segments, segments[Symbol.iterator]())
		}
	} catch (error) {
		// No segmenter here: nothing to freeze.
	}
	for (const it of iterators) {
		for (let p = Object.getPrototypeOf(it); p; p = Object.getPrototypeOf(p)) Object.freeze(p)
	}
	Object.defineProperty(globalThis, 'then', { value: undefined, writable: false, configurable: false })
	for (const key of Reflect.ownKeys(globalThis)) {
		const d = Object.getOwnPropertyDescriptor(globalThis, key)
		if (d && d.configurable && 'value' in d) {
			Object.defineProperty(globalThis, key, { value: d.value, writable: false, configurable: false, enumerable: d.enumerable })
		}
	}
})()`

export const HOOK_WORKER_SOURCE =
	// 'use strict' is the first statement: a directive after any other statement is only an expression, so
	// it must come before the BOOTSTRAP constant for the worker's own realm to be strict.
	`'use strict'\nconst BOOTSTRAP = ${JSON.stringify('(' + BOOTSTRAP_SOURCE.trim() + ')')}\n` +
	`const PREPARE_SOURCE = ${JSON.stringify(PREPARE_SOURCE)}\nconst FREEZE_SOURCE = ${JSON.stringify(FREEZE_SOURCE)}\n` +
	String.raw`
const { parentPort } = require('node:worker_threads')
const vm = require('node:vm')

// The worker's own realm gives a script nothing to read its stack with: a stack that overflows or throws
// is made of call sites, and a call site reaches the function that was running.
for (const key of ['prepareStackTrace', 'stackTraceLimit']) {
	Object.defineProperty(Error, key, {
		value: key === 'stackTraceLimit' ? 0 : undefined,
		writable: false,
		configurable: false,
	})
}

// Whatever of the worker's own realm might still be reached must not be able to make code: its
// function constructors throw.
{
	const refuse = function () {
		throw new Error('code cannot be made from text here')
	}
	const protos = [
		Function.prototype,
		Object.getPrototypeOf(async function () {}),
		Object.getPrototypeOf(function* () {}),
		Object.getPrototypeOf(async function* () {}),
	]
	for (const proto of protos) {
		try {
			Object.defineProperty(proto, 'constructor', { value: refuse, writable: false, configurable: false })
		} catch (error) {
			// Already fixed: nothing more to do.
		}
	}
}

// A rejected import() hands the module an error the engine made in the worker's realm. The scan refuses
// import() in a module, so it is a second line of defence: freeze that realm's shared prototypes, so
// nothing set on an error's chain reaches the next dispatch.
{
	const shared = [
		Object,
		Function,
		Array,
		Error,
		TypeError,
		RangeError,
		SyntaxError,
		ReferenceError,
		EvalError,
		URIError,
		Promise,
		Symbol,
		Object.getPrototypeOf(Uint8Array),
	]
	for (const item of shared) {
		for (const target of [item, item.prototype]) {
			try {
				if (target !== undefined && target !== null) Object.freeze(target)
			} catch (error) {
				// Already fixed, or not ours to fix: nothing more to do.
			}
		}
	}
}

// The error the engine makes for a refused import() has a class prototype of its own, below the ones above.
// Make one in a throwaway context and freeze its whole chain; the rejection settles before any message.
{
	const scratch = vm.createContext(Object.create(null))
	new vm.Script('import("node:fs")').runInContext(scratch).then(
		() => {},
		(error) => {
			for (let at = error; at !== null && at !== undefined; at = Object.getPrototypeOf(at)) {
				try {
					Object.freeze(at)
				} catch (inner) {
					// Not ours to fix: nothing more to do.
				}
			}
		},
	)
}

const send = (json) => {
	try {
		parentPort.postMessage(JSON.parse(json))
	} catch (error) {
		// A message that cannot be sent is dropped; the host's budget answers for it.
	}
}
const post = (message) => parentPort.postMessage(message)
const messageOf = (error) =>
	error !== null && typeof error === 'object' && typeof error.message === 'string'
		? error.message
		: String(error)

// Source text in, a function of the context out; a failure comes back as its message, never as an object.
let context
let refuseImport
const evaluate = (rel, source) => {
	try {
		const script = new vm.Script('(function (__exports, __import) {"use strict";' + source + '\n})', {
			filename: 'plugin:' + rel,
			// Made inside the context, so what an import() would call is not a worker-realm function.
			importModuleDynamically: refuseImport,
		})
		return script.runInContext(context)
	} catch (error) {
		return String(messageOf(error))
	}
}

function prepareContext() {
	// 'use strict' first, then the one Error the module has loses captureStackTrace.
	vm.runInContext("'use strict'; delete Error.captureStackTrace", context)
	vm.runInContext(PREPARE_SOURCE, context, { filename: 'plugin:prepare' })
}

function freezeIntrinsics() {
	vm.runInContext(FREEZE_SOURCE, context, { filename: 'plugin:freeze' })
}

let receive

function start() {
	// No prototype on the context's global, so nothing of the worker's realm is found through the global.
	context = vm.createContext(Object.create(null), {
		name: 'plugin',
		codeGeneration: { strings: false, wasm: false },
	})
	prepareContext()
	refuseImport = vm.runInContext(
		"'use strict'; (function () { throw new Error('import() is not available in a hooks module') })",
		context,
		{ filename: 'plugin:import' },
	)
	receive = vm.runInContext(BOOTSTRAP, context, { filename: 'plugin:bootstrap' })(send, evaluate)
	freezeIntrinsics()
}

parentPort.on('message', (message) => {
	try {
		if (message.t === 'load') start()
		if (receive !== undefined) receive(JSON.stringify(message))
	} catch (error) {
		if (message.t === 'load') post({ t: 'loaded', error: messageOf(error) })
		else post({ t: 'log', level: 'error', text: 'the hooks worker failed on a message: ' + messageOf(error) })
	}
})

process.on('unhandledRejection', (reason) =>
	post({ t: 'log', level: 'error', text: 'an unhandled rejection: ' + messageOf(reason) }),
)
process.on('uncaughtException', (error) =>
	post({ t: 'log', level: 'error', text: 'an uncaught error: ' + messageOf(error) }),
)
`
