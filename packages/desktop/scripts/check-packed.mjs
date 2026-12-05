// Prove a packed app carries everything its own code imports, so a missing module fails the build
// and never reaches a person's machine.
//
//   node scripts/check-packed.mjs <resources-dir>             the app archive, its unpacked files and resources/cli
//   node scripts/check-packed.mjs --folder <dir> [<subdir>]   one plain folder, entries under <subdir> (default dist)
//
// The resolver follows what Node does: static imports, export-from, import('literal'),
// require('literal') and new Worker(new URL('literal')), with exports, main, imports and the
// node / import / require / default conditions, walking node_modules folders upward. Each file it
// resolves to is followed in turn, so a package that needs another package it was not given is found
// (a file nothing imports, such as a package's unused ESM build, is never read). installer-after-pack.cjs runs it on every packed app, whatever platform it is for.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// ---- the archive ---------------------------------------------------------------------------------

/**
 * The files of an Electron asar archive. The header is a Chromium pickle: a 4-byte size, a 4-byte
 * header size, a 4-byte payload size, a 4-byte string length, then the JSON tree. A file's `offset`
 * (a decimal string) counts from the end of the header; one marked `unpacked` lives under
 * `<archive>.unpacked` and has no bytes in the archive.
 */
export function readAsar(archive) {
	const fd = readFileSync(archive)
	const headerSize = fd.readUInt32LE(4)
	const jsonLength = fd.readUInt32LE(12)
	const tree = JSON.parse(fd.subarray(16, 16 + jsonLength).toString('utf8'))
	const dataStart = 8 + headerSize
	const entries = []
	const walk = (node, path) => {
		for (const [name, child] of Object.entries(node.files ?? {})) {
			const full = `${path}/${name}`
			if (child.files) {
				entries.push({ path: full, directory: true })
				walk(child, full)
			} else entries.push({ path: full, unpacked: child.unpacked === true, link: child.link, size: child.size, offset: Number(child.offset ?? 0) })
		}
	}
	walk(tree, '')
	const unpackedRoot = `${archive}.unpacked`
	return {
		entries,
		read(entry) {
			if (entry.unpacked) return readFileSync(join(unpackedRoot, ...entry.path.split('/').filter(Boolean)))
			return fd.subarray(dataStart + entry.offset, dataStart + entry.offset + entry.size)
		},
		unpackedRoot,
	}
}

// ---- virtual file system (posix paths rooted at "/") ----------------------------------------------

function makeVfs() {
	const files = new Map() // path -> () => Buffer
	const dirs = new Set(['/'])
	return {
		files,
		dirs,
		add(path, read) {
			files.set(path, read)
			for (let d = posix.dirname(path); !dirs.has(d); d = posix.dirname(d)) dirs.add(d)
		},
		isFile: (p) => files.has(p),
		isDir: (p) => dirs.has(p),
		text: (p) => files.get(p)().toString('utf8'),
	}
}

/** A plain folder as a file system. Links to folders are followed. */
export function folderVfs(root) {
	const vfs = makeVfs()
	const walk = (abs, virt) => {
		for (const entry of readdirSync(abs, { withFileTypes: true })) {
			const path = join(abs, entry.name)
			const v = posix.join(virt, entry.name)
			let directory = entry.isDirectory()
			if (entry.isSymbolicLink()) {
				try {
					directory = statSync(path).isDirectory()
				} catch {
					continue
				}
			}
			if (directory) {
				vfs.dirs.add(v)
				walk(path, v)
			} else vfs.add(v, () => readFileSync(path))
		}
	}
	walk(root, '/')
	return vfs
}

/** An asar archive as a file system. Returns the unpacked files the archive names but the disk lacks. */
export function asarVfs(archive) {
	const asar = readAsar(archive)
	const vfs = makeVfs()
	const missingUnpacked = []
	for (const entry of asar.entries) {
		if (entry.directory) {
			vfs.dirs.add(entry.path)
			continue
		}
		if (entry.link) continue
		if (entry.unpacked && !existsSync(join(asar.unpackedRoot, ...entry.path.split('/').filter(Boolean))))
			missingUnpacked.push(entry.path.slice(1))
		vfs.add(entry.path, () => asar.read(entry))
	}
	return { vfs, missingUnpacked, unpacked: asar.entries.filter((e) => e.unpacked && !e.directory).map((e) => e.path) }
}

// ---- scanning ------------------------------------------------------------------------------------
const JS = /\.(?:m|c)?js$/
const builtin = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]))
const isBuiltin = (s) => s === 'electron' || s.startsWith('electron/') || s.startsWith('node:') || builtin.has(s)

/**
 * Source without comments, and with the body of every string that cannot be a module specifier
 * (one holding a space, a line break or a backslash) blanked, so prose and template text that
 * quote an `import ... from "./x.js"` line are not read as imports. A specifier never holds either.
 */
export function stripComments(src) {
	let out = ''
	let i = 0
	while (i < src.length) {
		const c = src[i]
		const n = src[i + 1]
		if (c === '"' || c === "'" || c === '`') {
			let j = i + 1
			while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1
			const body = src.slice(i + 1, j)
			out += /[\s\\]/.test(body) ? `${c}${c}` : src.slice(i, j + 1)
			i = j + 1
			continue
		}
		if (c === '/' && n === '*') {
			const end = src.indexOf('*/', i + 2)
			i = end < 0 ? src.length : end + 2
			out += ' '
			continue
		}
		if (c === '/' && n === '/' && src[i - 1] !== ':') {
			const end = src.indexOf('\n', i)
			i = end < 0 ? src.length : end
			continue
		}
		out += c
		i++
	}
	return out
}

const PATTERNS = [
	[/\bimport\s*(?:[\w*${}\s,]+?\s*from\s*)?(['"])([^'"\n]+)\1/g, 'import'],
	[/\bexport\s*(?:\*|\{[^}]*\})(?:\s*as\s+\w+)?\s*from\s*(['"])([^'"\n]+)\1/g, 'export-from'],
	[/\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g, 'dynamic-import'],
	[/\brequire\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g, 'require'],
	[/\brequire\.resolve\s*\(\s*(['"])([^'"\n]+)\1/g, 'require.resolve'],
	[/\bnew\s+Worker\s*\(\s*new\s+URL\s*\(\s*(['"])([^'"\n]+)\1/g, 'worker-url'],
]

/**
 * Find native loader fallback attempts that probe a package, load it inside the same try, and
 * record the caught error for later candidates. The probe names the package that can be absent.
 */
function bindingFallbacks(text) {
	const fallbacks = []
	const probes = /\btry\s*\{\s*(\w+)\s*=\s*\w+\(\s*(['"])([^'"]+)\2\s*,\s*true\s*,\s*undefined\s*\)/g
	// Quoted braces do not close the try. Stop on syntax this small recognizer cannot balance safely.
	const tokens = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|``|[{}]|[^{}'"`/]+|./sy
	for (const probe of text.matchAll(probes)) {
		const start = probe.index + probe[0].length
		tokens.lastIndex = start
		let depth = 1
		for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
			if (['/', '`', '"', "'"].includes(token[0])) break
			if (token[0] === '{') depth++
			if (token[0] !== '}') continue
			depth--
			if (depth !== 0) continue
			const catchBlock = /^\s*catch\s*\(\s*(\w+)\s*\)\s*\{\s*(\w+)\s*=\s*\1\s*;?\s*\w+\s*=\s*true\s*;?\s*\}/.exec(
				text.slice(tokens.lastIndex),
			)
			if (catchBlock?.[2] === probe[1]) fallbacks.push({ start, end: token.index, name: probe[3] })
			break
		}
	}
	return fallbacks
}

/** Every literal specifier in a source file, with its kind and whether a try/catch guards it. */
export function specifiers(src) {
	const text = stripComments(src)
	const fallbacks = bindingFallbacks(text)
	const found = []
	for (const [pattern, kind] of PATTERNS) {
		pattern.lastIndex = 0
		let m = pattern.exec(text)
		while (m) {
			const before = text.slice(Math.max(0, m.index - 160), m.index)
			const guarded =
				/\btry\s*\{[^}]*$/.test(before) ||
				/\.catch\(|catch\s*\{?\s*$/.test(before) ||
				(kind === 'require' &&
					fallbacks.some(
						({ start, end, name }) =>
							m.index >= start && m.index < end && (m[2] === name || m[2] === `${name}/package.json`),
					))
			found.push({ spec: m[2], kind, guarded })
			m = pattern.exec(text)
		}
	}
	return found
}

// ---- resolver ------------------------------------------------------------------------------------
function pickCondition(target, conditions) {
	if (target == null) return null
	if (typeof target === 'string') return target
	if (Array.isArray(target)) {
		for (const item of target) {
			const r = pickCondition(item, conditions)
			if (r) return r
		}
		return null
	}
	for (const [key, value] of Object.entries(target))
		if (key === 'default' || conditions.has(key)) {
			const r = pickCondition(value, conditions)
			if (r) return r
		}
	return null
}

// undefined = subpath not exported, null = exported but no condition matched
function exportsResolve(field, subpath, conditions) {
	let table = field
	if (
		typeof table === 'string' ||
		Array.isArray(table) ||
		(table && !Object.keys(table).some((k) => k.startsWith('.') || k.startsWith('#')))
	)
		table = { '.': table }
	if (Object.hasOwn(table, subpath)) return pickCondition(table[subpath], conditions)
	let best = null
	for (const key of Object.keys(table)) {
		const star = key.indexOf('*')
		if (star < 0) continue
		const pre = key.slice(0, star)
		const post = key.slice(star + 1)
		if (subpath.startsWith(pre) && subpath.endsWith(post) && subpath.length >= key.length - 1 && (!best || pre.length > best.pre.length))
			best = { key, pre, mid: subpath.slice(pre.length, subpath.length - post.length) }
	}
	if (best) {
		const t = pickCondition(table[best.key], conditions)
		return t ? t.replaceAll('*', best.mid) : null
	}
	return undefined
}

const EXTENSIONS = ['', '.js', '.json', '.node', '.mjs', '.cjs']

function createResolver(vfs) {
	const pkgCache = new Map()
	const readPkg = (dir) => {
		if (pkgCache.has(dir)) return pkgCache.get(dir)
		let value = null
		if (vfs.isFile(`${dir}/package.json`)) {
			try {
				value = JSON.parse(vfs.text(`${dir}/package.json`))
			} catch {
				value = null
			}
		}
		pkgCache.set(dir, value)
		return value
	}
	const fileCandidate = (given, loose) => {
		const p = given.length > 1 ? given.replace(/\/+$/, '') : given // a trailing slash names the folder
		if (vfs.isFile(p)) return p
		if (!loose) return null
		for (const e of EXTENSIONS) if (vfs.isFile(p + e)) return p + e
		for (const e of EXTENSIONS) if (vfs.isFile(`${p}/index${e}`)) return `${p}/index${e}`
		return null
	}
	const inPackage = (dir, subpath, conditions, loose) => {
		const pkg = readPkg(dir)
		if (pkg?.exports != null) {
			const t = exportsResolve(pkg.exports, subpath, conditions)
			if (t === undefined) return { error: `"${subpath}" is not exported by ${pkg.name}` }
			if (t === null) return { error: `no matching condition for "${subpath}" in ${pkg.name} exports` }
			const f = posix.join(dir, t)
			return vfs.isFile(f) ? { file: f } : { error: `${pkg.name} exports "${subpath}" -> ${t}, which is not packed` }
		}
		if (subpath !== '.') {
			const f = fileCandidate(posix.join(dir, subpath), true)
			return f ? { file: f } : { error: `${subpath} not found in ${pkg?.name ?? dir}` }
		}
		if (pkg?.main) {
			const f = fileCandidate(posix.join(dir, pkg.main), true)
			if (f) return { file: f }
		}
		const f = fileCandidate(posix.join(dir, 'index'), true)
		return f ? { file: f } : { error: `no main or index in ${pkg?.name ?? dir}` }
	}
	return function resolveSpec(spec, fromFile, kind) {
		const cjs = kind === 'require' || kind === 'require.resolve'
		const conditions = new Set(['node', cjs ? 'require' : 'import', 'default'])
		const fromDir = posix.dirname(fromFile)
		if (spec.startsWith('./') || spec.startsWith('../') || spec === '.' || spec === '..') {
			const f = fileCandidate(posix.join(fromDir, spec), cjs || kind === 'worker-url')
			return f ? { file: f } : { error: `relative file not found: ${posix.join(fromDir, spec)}`, relative: true }
		}
		if (spec.startsWith('/') || /^(?:https?|data|file):/.test(spec)) return { skip: true }
		if (spec.startsWith('#')) {
			for (let d = fromDir; ; d = posix.dirname(d)) {
				const pkg = readPkg(d)
				if (pkg) {
					const t = pkg.imports ? exportsResolve(pkg.imports, spec, conditions) : undefined
					if (t) return vfs.isFile(posix.join(d, t)) ? { file: posix.join(d, t) } : { error: `#import ${spec} -> ${t} is not packed` }
					return { error: `package imports ${spec} not defined` }
				}
				if (d === '/') return { error: `no package.json for ${spec}` }
			}
		}
		const parts = spec.split('/')
		const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
		const sub = `.${spec.slice(name.length)}`
		for (let d = fromDir; ; d = posix.dirname(d)) {
			if (!d.endsWith('/node_modules')) {
				const pdir = posix.join(d, 'node_modules', name)
				if (vfs.isDir(pdir)) {
					const r = inPackage(pdir, sub, conditions, cjs)
					return r.file ? { ...r, pkgDir: pdir } : r // Node stops at the first package folder it finds
				}
			}
			if (d === '/') break
		}
		return { error: `package "${name}" not found in any node_modules above ${fromDir}`, missingPackage: name }
	}
}

// ---- the walk ------------------------------------------------------------------------------------

/**
 * Packages a bundled vendor file requires only on a path the engine never takes. Each is named with
 * the file that carries the require and the reason; anything else unresolved fails the check.
 */
export const ENGINE_KNOWN_ABSENT = [
	{ from: /^\/dist\//, packages: ['react-devtools-core'], why: 'developer tooling, deliberately not shipped' },
	{ from: /^\/(?:dist\/chunks\/|node_modules\/playwright-core\/)/, packages: ['ajv', 'ajv-formats'], why: 'require strings inside generated validator code, loaded only for standalone validators' },
	{ from: /^\/node_modules\/playwright-core\//, packages: ['vite', 'playwright', 'chromium-bidi', 'enquirer'], why: 'test-runner and prompt helpers playwright-core loads only for its own CLI' },
]

/**
 * Walk everything the entries reach and list what cannot be resolved.
 *
 * `entries(vfs)` returns the files to start from. In `strict: false` (the engine folder, whose bundled
 * vendor chunks hold require strings no code path reaches) only a missing package counts, and only when
 * `knownAbsent` does not name it for that file.
 */
export function checkVfs(vfs, { entries, strict = true, knownAbsent = [] }) {
	const resolveSpec = createResolver(vfs)
	const queue = []
	const seen = new Set()
	const reached = new Set()
	const push = (f) => {
		if (!seen.has(f) && JS.test(f) && vfs.isFile(f)) {
			seen.add(f)
			queue.push(f)
		}
	}
	const roots = entries(vfs)
	for (const f of roots) push(f)
	const problems = new Map()
	let scanned = 0
	while (queue.length) {
		const file = queue.shift()
		let src
		try {
			src = vfs.text(file)
		} catch (error) {
			problems.set(`${file}|read`, { spec: '(read)', file, kind: 'read', error: String(error.message), guarded: false })
			continue
		}
		scanned++
		if (file.includes('/node_modules/') && /\/\.yarn\/|\/eslint\.config\.|\/(?:test|tests|__tests__|example|examples)\//.test(file)) continue
		for (const { spec, kind, guarded } of specifiers(src)) {
			if (isBuiltin(spec)) continue
			// Template text and prose that happen to look like an import are not specifiers.
			if (!/^(?:\.{0,2}\/|#|@[\w.~-]+\/[\w.~-]+|[\w.~-]+)/.test(spec) || /[\s$`]/.test(spec) || (spec.endsWith('/') && !spec.startsWith('.'))) continue
			const r = resolveSpec(spec, file, kind)
			if (r.skip) continue
			if (r.error) {
				const key = `${file}|${spec}`
				const previous = problems.get(key)
				if (!previous || (previous.guarded && !guarded))
					problems.set(key, { spec, file, kind, error: r.error, guarded, relative: r.relative === true, missingPackage: r.missingPackage })
				continue
			}
			if (r.pkgDir) reached.add(r.pkgDir)
			if (r.file) push(r.file)
		}
	}
	const all = [...problems.values()]
	const absentHere = (p) =>
		p.missingPackage !== undefined &&
		knownAbsent.some((k) => k.from.test(p.file) && k.packages.includes(p.missingPackage))
	const failing = all.filter((p) => !p.guarded && (strict || (p.missingPackage !== undefined && !absentHere(p))))
	const optional = all.filter((p) => !failing.includes(p))
	const missingPackages = [...new Set(failing.map((p) => p.missingPackage).filter(Boolean))]
	return { roots: roots.length, scanned, packages: reached.size, failing, optional, missingPackages }
}

// ---- the packed layout ---------------------------------------------------------------------------

/** The entry files of the app archive: the main process, the preload and every worker. */
export function appEntries(vfs) {
	const out = []
	for (const f of vfs.files.keys()) {
		if (f.includes('/node_modules/') || !JS.test(f)) continue
		if (/^\/dist\/(?:main|preload)[/.]/.test(f) || (/^\/dist\//.test(f) && /worker/i.test(posix.basename(f)))) out.push(f)
	}
	return out
}

/** The files the archive must hold unpacked: a worker thread cannot start from inside it. */
export const REQUIRED_UNPACKED = ['/dist/main/local-listening-worker.mjs', '/node_modules/sherpa-onnx-node/package.json']

const VC_RUNTIME = /\b(?:vcruntime|msvcp|vcomp|concrt)\d*(?:_\d+)?\.dll\b/i

/**
 * Native files that name a Visual C++ runtime DLL which is not beside them. A clean PC has none, so
 * loading the file fails there while it works on a build machine that has Visual Studio.
 */
export function findRuntimeDllGaps(root) {
	const gaps = []
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name)
			if (entry.isDirectory()) walk(path)
			else if (/\.(?:node|dll)$/i.test(entry.name)) {
				const text = readFileSync(path).toString('latin1')
				const needed = new Set()
				for (const m of text.matchAll(new RegExp(VC_RUNTIME.source, 'gi'))) needed.add(m[0].toLowerCase())
				const beside = new Set(readdirSync(dir).map((n) => n.toLowerCase()))
				for (const name of needed)
					if (name !== entry.name.toLowerCase() && !beside.has(name)) gaps.push(`${path} needs ${name}, which is not beside it`)
			}
		}
	}
	if (existsSync(root)) walk(root)
	return gaps
}

/** One sentence per missing package (with how many files import it) and one per other miss. */
export function describeFailures(failing, lead) {
	const byPackage = new Map()
	const lines = []
	for (const p of failing) {
		if (p.missingPackage === undefined) {
			lines.push(`${lead}: ${p.file.slice(1)} imports "${p.spec}" and ${p.error}.`)
			continue
		}
		const entry = byPackage.get(p.missingPackage) ?? { files: new Set(), first: p }
		entry.files.add(p.file)
		byPackage.set(p.missingPackage, entry)
	}
	for (const [name, { files, first }] of byPackage)
		lines.push(`${lead}: the package "${name}" is not packed, and ${files.size} file${files.size === 1 ? '' : 's'} import it (first: ${first.file.slice(1)}).`)
	return lines
}

/**
 * Files the packed toolchain (`<resources>/toolchain`, staged by stage-toolchain.mjs) must hold: the
 * node, npm and npx shims, the pinned npm they run, and on Windows the portable Git used when the
 * machine has none.
 */
export function toolchainFiles(platform) {
	const shims = platform === 'win32' ? ['node.cmd', 'npm.cmd', 'npx.cmd'] : ['node', 'npm', 'npx']
	return [
		...shims.map((name) => `bin/${name}`),
		'npm/package.json',
		'npm/bin/npm-cli.js',
		'npm/bin/npx-cli.js',
		'npm/node_modules/semver/package.json',
		...(platform === 'win32' ? ['git/cmd/git.exe'] : []),
	]
}

/** The plain sentences for what a packed toolchain lacks; empty when it is complete. */
export function checkToolchain(resources, platform) {
	const root = join(resources, 'toolchain')
	if (!existsSync(root))
		return [`${root} does not exist; the app would ask the person to install Node and git by hand.`]
	return toolchainFiles(platform)
		.filter((file) => !existsSync(join(root, file)))
		.map((file) => `toolchain/${file} is not packed; the tools the engine starts would need Node or git installed by hand.`)
}

/**
 * Check a packed app's resources folder. Returns the failures as plain sentences (empty when the
 * app is complete) and a report of what was scanned.
 */
export function checkPackedResources(resources, options = {}) {
	const failures = []
	const report = {}
	const archive = join(resources, 'app.asar')
	if (!existsSync(archive)) {
		failures.push(`${archive} does not exist; nothing to check.`)
		return { failures, report }
	}
	const { vfs, missingUnpacked, unpacked } = asarVfs(archive)
	for (const file of missingUnpacked) failures.push(`The archive lists ${file} as unpacked, but ${archive}.unpacked does not have it.`)
	for (const file of REQUIRED_UNPACKED)
		if (!unpacked.includes(file)) failures.push(`${file.slice(1)} must be unpacked beside the archive, and is not.`)
	const app = checkVfs(vfs, { entries: appEntries })
	report.app = { roots: app.roots, scanned: app.scanned, packages: app.packages, optional: app.optional.length }
	if (app.roots === 0) failures.push('The app archive has no dist/main entry; the packed layout is not what this check expects.')
	failures.push(...describeFailures(app.failing, 'The app cannot start'))
	const cli = join(resources, 'cli')
	if (existsSync(join(cli, 'dist'))) {
		const engine = checkVfs(folderVfs(cli), {
			entries: (v) => [...v.files.keys()].filter((f) => f.startsWith('/dist/') && JS.test(f)),
			strict: false,
			knownAbsent: ENGINE_KNOWN_ABSENT,
		})
		report.engine = { roots: engine.roots, scanned: engine.scanned, packages: engine.packages, optional: engine.optional.length }
		failures.push(...describeFailures(engine.failing, 'The engine cannot load'))
	}
	// The bundled Python carries its own runtime beside its executable; every other native file must not need one.
	for (const root of [join(resources, 'app.asar.unpacked'), cli])
		for (const gap of findRuntimeDllGaps(root)) failures.push(`${gap}; a PC without the Visual C++ runtime could not load it.`)
	if (options.requireToolchain) failures.push(...checkToolchain(resources, options.platform ?? process.platform))
	return { failures, report }
}

// ---- command line --------------------------------------------------------------------------------
function describe(result) {
	return Object.entries(result.report)
		.map(([name, r]) => `${name}: ${r.roots} entries, ${r.scanned} files, ${r.packages} packages${r.optional ? `, ${r.optional} optional or guarded` : ''}`)
		.join('; ')
}

async function main(args) {
	if (args[0] === '--folder') {
		const root = resolve(args[1] ?? '')
		if (!existsSync(root)) {
			console.error('usage: check-packed.mjs <resources-dir> | --folder <dir> [subdir]')
			process.exit(2)
		}
		const sub = args[2] ?? 'dist'
		const result = checkVfs(folderVfs(root), {
			entries: (v) => [...v.files.keys()].filter((f) => f.startsWith(`/${sub}/`) && JS.test(f)),
		})
		for (const p of result.failing) console.error(`${p.file} imports "${p.spec}" and ${p.error}`)
		console.log(`${result.roots} entries, ${result.scanned} files, ${result.packages} packages; missing packages: ${result.missingPackages.join(', ') || 'none'}`)
		process.exit(result.failing.length ? 1 : 0)
	}
	if (!args[0] || !existsSync(resolve(args[0]))) {
		console.error('usage: check-packed.mjs <resources-dir> | --folder <dir> [subdir]')
		process.exit(2)
	}
	const result = checkPackedResources(resolve(args[0]))
	for (const failure of result.failures) console.error(failure)
	console.log(describe(result))
	process.exit(result.failures.length ? 1 : 0)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2))
