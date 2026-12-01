/**
 * Trusted worker bootstrap. Only vm.evalCode executes the untrusted program.
 * Kept as source so installed/bundled SDKs need no separate worker entry file.
 * No Node object or callback is injected into QuickJS: its native functions
 * exchange bounded strings and interpreter-owned promise handles.
 */
export const QUICKJS_WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const { newQuickJSWASMModuleFromVariant, newVariant } = require(workerData.corePath)
const variantModule = require(workerData.variantPath)
const variant = variantModule.default || variantModule

async function main() {
	const limits = workerData.limits
	const pages = Math.floor(limits.memoryLimitBytes / 65536)
	const wasmMemory = new WebAssembly.Memory({ initial: Math.min(256, pages), maximum: pages })
	const module = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory }))
	const runtime = module.newRuntime()
	runtime.setMemoryLimit(limits.memoryLimitBytes)
	runtime.setMaxStackSize(512 * 1024)
	// Two ways to bound a program's synchronous execution. Default: one wall
	// deadline for the whole run. With \`cpu\`: a budget per synchronous slice
	// (each entry into the interpreter) and a total across slices, so a program
	// that spends hours AWAITING the host is not stopped, but a busy loop is.
	const cpu = workerData.cpu
	let sliceDepth = 0
	let sliceStart = 0
	let cpuUsed = 0
	let interrupted = false
	// Slices are timed on the monotonic sub-millisecond clock. Date.now() is
	// whole milliseconds: a slice of 32 microtasks lasts a few microseconds, so
	// its start and end read the same value and add 0 to the total, and a loop
	// of such slices can run forever without the total ever growing.
	const clock = () => performance.now()
	function inSlice(fn) {
		if (!cpu) return fn()
		if (sliceDepth === 0) sliceStart = clock()
		sliceDepth++
		try { return fn() }
		finally {
			sliceDepth--
			if (sliceDepth === 0) cpuUsed += clock() - sliceStart
		}
	}
	runtime.setInterruptHandler(() => {
		const stop = cpu
			? sliceDepth > 0 && (clock() - sliceStart >= cpu.sliceMs || cpuUsed + (clock() - sliceStart) >= cpu.totalMs)
			: Date.now() >= workerData.deadline
		if (stop) interrupted = true
		return stop
	})
	const vm = runtime.newContext()
	const pending = new Map()
	let nextId = 0
	let printBytes = 0
	let printCount = 0
	let truncated = false
	let ended = false
	let pumping = false
	let scheduled = false
	let program
	const owned = []

	function keep(result) {
		const handle = vm.unwrapResult(result)
		owned.push(handle)
		return handle
	}
	// Capture intrinsics before the program may replace its own globals.
	const encode = keep(vm.evalCode('(' + function () {
		const stringify = JSON.stringify
		const finite = Number.isFinite
		const prototype = Object.getPrototypeOf
		const plain = Object.prototype
		const isArray = Array.isArray
		const keys = Object.keys
		const descriptor = Object.getOwnPropertyDescriptor
		return function (value) {
			if (value === undefined) return undefined
			const parents = new Set()
			function check(item, depth) {
				const kind = typeof item
				if (item === null || kind === 'string' || kind === 'boolean' || (kind === 'number' && finite(item))) return
				if (kind !== 'object' || depth > 64 || parents.has(item)) throw new Error('Code runtime values must be JSON-safe.')
				if (!isArray(item) && prototype(item) !== plain && prototype(item) !== null) throw new Error('Code runtime values must use plain objects and arrays.')
				parents.add(item)
				for (const key of keys(item)) {
					const property = descriptor(item, key)
					if (!property || !('value' in property)) throw new Error('Code runtime values must not contain accessors.')
					check(property.value, depth + 1)
				}
				parents.delete(item)
			}
			check(value, 0)
			return stringify(value)
		}
	}.toString() + ')()'))
	const decode = keep(vm.evalCode('(function () { const parse = JSON.parse; return function(value) { return parse(value); }; })()'))
	const errorText = keep(vm.evalCode('(function () { const string = String; return function(error) { try { return typeof error.message === "string" ? error.message : string(error); } catch { return "The program failed."; } }; })()'))

	const errorMeta = keep(vm.evalCode('(function () { const string = String; const stringify = JSON.stringify; return function(error) { try { return stringify({ name: typeof error.name === "string" ? error.name : "", stack: typeof error.stack === "string" ? error.stack : "" }); } catch { return "{}"; } }; })()'))

	function textValue(handle, maximum) {
		const length = vm.getProp(handle, 'length')
		try {
			if (vm.getNumber(length) > maximum) throw new Error('Code runtime value exceeds ' + maximum + ' bytes.')
		} finally { length.dispose() }
		const text = vm.getString(handle)
		if (Buffer.byteLength(text) > maximum) throw new Error('Code runtime value exceeds ' + maximum + ' bytes.')
		return text
	}
	function serialize(handle, maximum) {
		if (vm.typeof(handle) === 'undefined') return undefined
		const encoded = vm.callFunction(encode, vm.undefined, handle)
		if (encoded.error) {
			encoded.error.dispose()
			throw new Error('Code runtime values must be JSON-safe and serializable.')
		}
		try { return textValue(encoded.value, maximum) }
		finally { encoded.value.dispose() }
	}
	function failureText(handle) {
		const result = vm.callFunction(errorText, vm.undefined, handle)
		if (result.error) { result.error.dispose(); return 'The program failed.' }
		// Diagnostics have their own fixed bound. A deliberately tiny data
		// allowance must not erase the reason or the no-replay guidance for an
		// effect that completed but whose return value could not be delivered.
		try { return textValue(result.value, 4096) }
		catch { return 'The program failed with an oversized error.' }
		finally { result.value.dispose() }
	}
	// The guest error's message plus its name and stack, so the host can say
	// where in the program it failed. Stack text is untrusted and only parsed
	// for line and column numbers.
	function failureError(handle) {
		const error = new Error(failureText(handle))
		try {
			const result = vm.callFunction(errorMeta, vm.undefined, handle)
			if (result.error) result.error.dispose()
			else {
				try {
					const meta = JSON.parse(textValue(result.value, 4096))
					error.guestName = String(meta.name || '').slice(0, 64)
					error.guestStack = String(meta.stack || '').slice(0, 3072)
				} finally { result.value.dispose() }
			}
		} catch {}
		return error
	}
	function dispose() {
		for (const deferred of pending.values()) deferred.dispose()
		pending.clear()
		if (program && program.alive) program.dispose()
		for (const handle of owned) if (handle.alive) handle.dispose()
		vm.dispose()
		runtime.dispose()
	}
	function finish(message) {
		if (ended) return
		ended = true
		// A guest OOM can make QuickJS teardown throw. The worker still owns
		// the whole WASM module and is terminated by its parent on settlement.
		try { dispose() } catch {}
		parentPort.postMessage(message)
	}
	function fail(error) {
		finish(interrupted || Date.now() >= workerData.deadline
			? { kind: 'timed-out' }
			: { kind: 'error', error: String(error && error.message || error).slice(0, 4096), name: error && error.guestName, stack: error && error.guestStack })
	}
	function schedule() {
		if (ended || scheduled) return
		scheduled = true
		setImmediate(() => { scheduled = false; pump() })
	}
	function pump() {
		if (ended || pumping) return
		inSlice(pumpOnce)
	}
	function pumpOnce() {
		pumping = true
		try {
			// A program that never lets one slice run long (a loop of awaited
			// microtasks) is still bounded by the total CPU budget.
			if (cpu && cpuUsed >= cpu.totalMs) {
				interrupted = true
				throw new Error('The program used its CPU budget.')
			}
			const jobs = runtime.executePendingJobs(32)
			if (jobs.error) {
				const error = failureError(jobs.error)
				jobs.error.dispose()
				throw error
			}
			const state = vm.getPromiseState(program)
			if (state.type === 'fulfilled') {
				let json
				try { json = serialize(state.value, limits.maxValueBytes) }
				finally { state.value.dispose() }
				finish({ kind: 'done', json })
			} else if (state.type === 'rejected') {
				let error
				try { error = failureError(state.error) }
				finally { state.error.dispose() }
				fail(error)
			} else if (runtime.hasPendingJob()) schedule()
		} catch (error) { fail(error) }
		finally { pumping = false }
	}
	function rejected(message) {
		const deferred = vm.newPromise()
		const error = vm.newError(message)
		deferred.reject(error)
		error.dispose()
		return deferred.handle
	}
	const call = vm.newFunction('call', (name, input = vm.undefined) => {
		try {
			if (nextId >= limits.maxHostCalls) return rejected('Code runtime host-call limit reached.')
			if (pending.size >= limits.maxPendingHostCalls) return rejected('Code runtime pending host-call limit reached.')
			if (vm.typeof(name) !== 'string') return rejected('A host call requires a tool name string.')
			const tool = textValue(name, Math.min(limits.maxValueBytes, 1024))
			const json = serialize(input, limits.maxValueBytes)
			const id = ++nextId
			const deferred = vm.newPromise()
			pending.set(id, deferred)
			parentPort.postMessage({ kind: 'call', id, name: tool, json })
			return deferred.handle
		} catch (error) { return rejected(String(error.message || error)) }
	})
	vm.setProp(vm.global, 'call', call)
	call.dispose()
	const print = vm.newFunction('print', (...values) => {
		if (truncated) return vm.undefined
		try {
			const parts = []
			let remaining = workerData.maxOutputBytes - printBytes - (printCount > 0 ? 1 : 0)
			for (const value of values) {
				if (parts.length) remaining--
				if (remaining < 0) throw new Error('output limit')
				const text = vm.typeof(value) === 'string' ? textValue(value, remaining) : serialize(value, remaining)
				const part = text === undefined ? '' : text
				remaining -= Buffer.byteLength(part)
				parts.push(part)
			}
			const line = parts.join(' ')
			const size = Buffer.byteLength(line) + (printCount > 0 ? 1 : 0)
			if (printBytes + size > workerData.maxOutputBytes) throw new Error('output limit')
			// Empty prints consume a newline after the first, so the byte
			// budget also bounds the number of worker messages.
			printBytes += size
			printCount++
			parentPort.postMessage({ kind: 'print', line })
		} catch {
			truncated = true
			parentPort.postMessage({ kind: 'truncated' })
		}
		return vm.undefined
	})
	vm.setProp(vm.global, 'print', print)
	print.dispose()

	parentPort.on('message', (message) => {
		if (ended || message.kind !== 'call-result') return
		const deferred = pending.get(message.id)
		if (!deferred) return
		pending.delete(message.id)
		try {
			inSlice(() => {
			if (message.ok) {
				let value = vm.undefined
				if (message.json !== undefined) {
					if (typeof message.json !== 'string' || Buffer.byteLength(message.json) > limits.maxValueBytes) throw new Error('Host result exceeds the value limit.')
					const input = vm.newString(message.json)
					try { value = vm.unwrapResult(vm.callFunction(decode, vm.undefined, input)) }
					finally { input.dispose() }
				}
				deferred.resolve(value)
				if (value !== vm.undefined) value.dispose()
			} else {
				const error = vm.newError(String(message.error).slice(0, 4096))
				deferred.reject(error)
				error.dispose()
			}
			deferred.dispose()
			})
			schedule()
		} catch (error) { deferred.dispose(); fail(error) }
	})
	try {
		inSlice(() => {
			const result = vm.evalCode('(async () => {\\n' + workerData.source + '\\n})()', 'model-program.js')
			if (result.error) {
				const error = failureError(result.error)
				result.error.dispose()
				fail(error)
			} else { program = result.value; pump() }
		})
	} catch (error) { fail(error) }
}
main().catch((error) => parentPort.postMessage({ kind: 'error', error: String(error && error.message || error).slice(0, 4096) }))
`
