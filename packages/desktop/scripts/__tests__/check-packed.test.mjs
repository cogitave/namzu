import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, test } from 'node:test'
import {
	appEntries,
	asarVfs,
	checkPackedResources,
	checkVfs,
	describeFailures,
	findRuntimeDllGaps,
	folderVfs,
	specifiers,
	stripComments,
} from '../check-packed.mjs'
import { writeAsar } from './asar-fixture.mjs'

const roots = []
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const scratch = () => {
	const dir = mkdtempSync(join(tmpdir(), 'namzu-check-packed-'))
	roots.push(dir)
	return dir
}
const put = (root, files) => {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true })
		writeFileSync(join(root, path), text)
	}
}
const pkg = (name, extra = {}) => JSON.stringify({ name, version: '1.0.0', ...extra })

// A packed app as electron-builder leaves it: the main process imports the sdk, the sdk imports its peer.
const complete = {
	'package.json': pkg('namzu'),
	'dist/main/index.js': "import { sdk } from '@namzu/sdk'\nimport ws from 'ws'\nimport { app } from 'electron'\nimport fs from 'node:fs'\n",
	'dist/main/local-listening-worker.mjs': "import { createRequire } from 'node:module'\nconst require = createRequire(import.meta.url)\nrequire('sherpa-onnx-node')\n",
	'dist/preload.cjs': "const { contextBridge } = require('electron')\n",
	'node_modules/@namzu/sdk/package.json': pkg('@namzu/sdk', { main: 'dist/index.js', peerDependencies: { zod: '^4.6.6' } }),
	'node_modules/@namzu/sdk/dist/index.js': "import { z } from 'zod'\nimport './b.js'\nexport const sdk = z\n",
	'node_modules/@namzu/sdk/dist/b.js': 'export {}\n',
	'node_modules/zod/package.json': pkg('zod', { main: 'index.js' }),
	'node_modules/zod/index.js': 'module.exports = {}\n',
	'node_modules/ws/package.json': pkg('ws', { main: 'index.js' }),
	'node_modules/ws/index.js': "try { require('bufferutil') } catch {}\nmodule.exports = {}\n",
	'node_modules/sherpa-onnx-node/package.json': pkg('sherpa-onnx-node', { main: 'index.js' }),
	'node_modules/sherpa-onnx-node/index.js': 'module.exports = {}\n',
}
const UNPACKED = ['dist/main/local-listening-worker.mjs', 'node_modules/sherpa-onnx-node/package.json', 'node_modules/sherpa-onnx-node/index.js']

test('a complete app archive passes, and a guarded optional require is only listed', () => {
	const resources = scratch()
	writeAsar(resources, complete, { unpacked: UNPACKED })
	const { failures, report } = checkPackedResources(resources)
	assert.deepEqual(failures, [])
	assert.ok(report.app.roots >= 3, 'the main entry, the worker and the preload are entries')
	assert.equal(report.app.optional, 1, 'bufferutil is guarded by a try/catch')
})

test('a peer dependency missing from the archive fails, once per package', () => {
	const resources = scratch()
	const { 'node_modules/zod/package.json': _a, 'node_modules/zod/index.js': _b, ...withoutZod } = complete
	writeAsar(resources, withoutZod, { unpacked: UNPACKED })
	const { failures } = checkPackedResources(resources)
	assert.equal(failures.length, 1)
	assert.match(failures[0], /the package "zod" is not packed, and 1 file import it \(first: node_modules\/@namzu\/sdk\/dist\/index\.js\)/)
})

test('a package that is packed but lacks the file an import names fails', () => {
	const resources = scratch()
	writeAsar(resources, { ...complete, 'node_modules/@namzu/sdk/dist/index.js': "import './missing.js'\n" }, { unpacked: UNPACKED })
	const { failures } = checkPackedResources(resources)
	assert.match(failures.join('\n'), /imports "\.\/missing\.js" and relative file not found/)
})

test('an unpacked file the header lists but the disk lacks fails, and so does a worker that is not unpacked', () => {
	const resources = scratch()
	writeAsar(resources, complete, { unpacked: UNPACKED, skipUnpackedWrite: ['dist/main/local-listening-worker.mjs'] })
	assert.match(checkPackedResources(resources).failures.join('\n'), /lists \/dist\/main\/local-listening-worker\.mjs as unpacked|dist\/main\/local-listening-worker\.mjs as unpacked/)
	const second = scratch()
	writeAsar(second, complete, { unpacked: [] })
	const failures = checkPackedResources(second).failures.join('\n')
	assert.match(failures, /dist\/main\/local-listening-worker\.mjs must be unpacked/)
	assert.match(failures, /sherpa-onnx-node\/package\.json must be unpacked/)
})

test('an archive with no main entry is refused rather than passed empty', () => {
	const resources = scratch()
	writeAsar(resources, { 'package.json': pkg('namzu') })
	assert.match(checkPackedResources(resources).failures.join('\n'), /no dist\/main entry/)
})

test('the engine folder: a missing package fails, a known absent vendor require does not, relative noise is ignored', () => {
	const resources = scratch()
	writeAsar(resources, complete, { unpacked: UNPACKED })
	const cli = join(resources, 'cli')
	put(cli, {
		'dist/bin.js': "import 'sharp'\nimport('react-devtools-core')\nimport('./html_renderer')\n",
		'node_modules/sharp/package.json': pkg('sharp', { main: 'index.js' }),
		'node_modules/sharp/index.js': 'module.exports = {}\n',
	})
	assert.deepEqual(checkPackedResources(resources).failures, [])
	put(cli, { 'dist/chunks/more.js': "import 'oxc-parser'\n" })
	const failures = checkPackedResources(resources).failures
	assert.equal(failures.length, 1)
	assert.match(failures[0], /The engine cannot load: the package "oxc-parser" is not packed/)
})

test('the engine accepts missing guarded binding fallbacks and still rejects a required use', () => {
	const resources = scratch()
	writeAsar(resources, complete, { unpacked: UNPACKED })
	const cli = join(resources, 'cli')
	const loader = 'node_modules/parser/index.js'
	const fallback = `
		try {
			candidateError = resolveCandidate('@bindings/fallback', true, undefined)
			candidateFailed = candidateError !== null
			if (!candidateFailed) {
				if (checkVersion) {
					const version = require('@bindings/fallback/package.json').version
					if (version !== '1') {
						throw new Error(\`Unexpected binding version: \${version}\`)
					}
				}
				binding = require('@bindings/fallback')
			}
		} catch (error) {
			candidateError = error
			candidateFailed = true
		}
	`
	put(cli, {
		'dist/bin.js': "import('parser')\n",
		'node_modules/parser/package.json': pkg('parser', { main: 'index.js' }),
		[loader]: fallback,
	})
	const result = checkPackedResources(resources)
	assert.deepEqual(result.failures, [])
	assert.equal(result.report.engine.optional, 2)

	put(cli, { [loader]: `${fallback}\nrequire('@bindings/fallback')\n` })
	assert.match(checkPackedResources(resources).failures.join('\n'), /The engine cannot load: the package "@bindings\/fallback"/)
})

test('a native file that needs a Visual C++ runtime DLL which is not beside it is reported', () => {
	const root = scratch()
	put(root, {
		'a/needs.node': 'MZ....VCRUNTIME140.dll....KERNEL32.dll',
		'b/fine.node': 'MZ....KERNEL32.dll',
		'c/needs.dll': 'x MSVCP140.dll y',
		'c/msvcp140.dll': 'MZ KERNEL32.dll',
	})
	const gaps = findRuntimeDllGaps(root)
	assert.equal(gaps.length, 1)
	assert.match(gaps[0], /a[/\\]needs\.node needs vcruntime140\.dll/)
})

test('specifiers: every import form is found, and quoted prose and comments are not imports', () => {
	const found = specifiers(
		[
			"import a from 'a'",
			"import 'b'",
			"export * from 'c'",
			"export { x } from 'd'",
			"const e = await import('e')",
			"const f = require('f')",
			"new Worker(new URL('./g.js', import.meta.url))",
			'// import nothing from "h"',
			"/* require('i') */",
			'const note = \'an import such as import { name } from "./file.js"\'',
			'const text = `import x from "y"`',
		].join('\n'),
	)
	assert.deepEqual(found.map((f) => f.spec), ['a', 'b', 'c', 'd', 'e', 'f', './g.js'])
	assert.equal(stripComments("const u = 'http://x' // c\n").trim(), "const u = 'http://x'")
})

test('a package whose exports hide a subpath, or name a missing file, is unresolved', () => {
	const root = scratch()
	put(root, {
		'dist/main/index.js': "import 'pkg/hidden'\nimport 'pkg'\n",
		'node_modules/pkg/package.json': pkg('pkg', { exports: { '.': './lib.js' } }),
	})
	const result = checkVfs(folderVfs(root), { entries: appEntries })
	assert.equal(result.failing.length, 2)
	assert.match(result.failing.map((p) => p.error).join('\n'), /is not exported by pkg/)
	assert.match(result.failing.map((p) => p.error).join('\n'), /which is not packed/)
})

test('asarVfs reads packed and unpacked files alike', () => {
	const resources = scratch()
	writeAsar(resources, { 'a/b.txt': 'packed', 'a/c.txt': 'outside' }, { unpacked: ['a/c.txt'] })
	const { vfs, unpacked } = asarVfs(join(resources, 'app.asar'))
	assert.equal(vfs.text('/a/b.txt'), 'packed')
	assert.equal(vfs.text('/a/c.txt'), 'outside')
	assert.deepEqual(unpacked, ['/a/c.txt'])
})

test('describeFailures groups a missing package into one sentence', () => {
	const p = (file) => ({ file, spec: 'zod', error: 'x', missingPackage: 'zod' })
	assert.deepEqual(describeFailures([p('/a.js'), p('/b.js')], 'Lead'), ['Lead: the package "zod" is not packed, and 2 files import it (first: a.js).'])
})

test('a require of a folder path with a trailing slash finds the folder index', () => {
	const root = scratch()
	put(root, {
		'dist/main/index.js': "require('./lib/')\nrequire('./lib/deep/../')\n",
		'dist/main/lib/index.js': 'module.exports = {}\n',
	})
	assert.deepEqual(checkVfs(folderVfs(root), { entries: appEntries }).failing, [])
})
