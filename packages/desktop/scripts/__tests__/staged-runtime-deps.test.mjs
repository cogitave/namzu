import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
	RUNTIME_DEPENDENCIES,
	checkStagedSiblings,
	packSibling,
	runtimeDependencyVersions,
} from '../stage-installer.mjs'

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '../..')
const desktop = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'))

function* sourceFiles(dir) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name)
		if (entry.isDirectory()) yield* sourceFiles(path)
		else if (/\.tsx?$/.test(entry.name) && !/\.(test|d)\.ts$/.test(entry.name)) yield path
	}
}

// `import type ...` and `import { type A }` only are erased by tsc; everything else survives as a bare import.
function valueImports(text) {
	const found = new Set()
	const pattern = /(?:^|\n)\s*(import|export)\s+([^'"]*?)\s*from\s*['"](@namzu\/[^/'"]+)[^'"]*['"]|import\(\s*['"](@namzu\/[^/'"]+)[^'"]*['"]\s*\)|(?:^|\n)\s*import\s*['"](@namzu\/[^/'"]+)[^'"]*['"]/g
	for (const match of text.matchAll(pattern)) {
		const [, , clause, from, dynamic, bare] = match
		if (from) {
			if (/^type\s/.test(clause)) continue
			const named = clause.match(/^\{([\s\S]*)\}$/)
			if (named && named[1].split(',').map((p) => p.trim()).filter(Boolean).every((p) => p.startsWith('type ')))
				continue
			found.add(from)
		} else found.add(dynamic ?? bare)
	}
	return found
}

test('every value import from @namzu/* in the main process is a runtime dependency', () => {
	const needed = new Set()
	for (const file of sourceFiles(join(pkgRoot, 'src/main')))
		for (const name of valueImports(readFileSync(file, 'utf8'))) needed.add(name)
	assert.ok(needed.has('@namzu/computer-use'), 'the scan must see the computer-use import')
	for (const name of needed) {
		assert.ok(RUNTIME_DEPENDENCIES.includes(name), `${name} is imported by main but not in RUNTIME_DEPENDENCIES`)
		assert.ok(desktop.dependencies[name], `${name} must be under dependencies, not devDependencies`)
		assert.equal(desktop.devDependencies?.[name], undefined)
	}
})

test('workspace ranges become what the sibling step names, an archive packed from this workspace', () => {
	const sibling = {
		'@namzu/computer-use': 'file:siblings/namzu-computer-use-9.8.7.tgz',
		'@namzu/sdk': 'file:siblings/namzu-sdk-70.1.0.tgz',
	}
	const versions = runtimeDependencyVersions(desktop, (name) => sibling[name])
	assert.equal(versions['@namzu/computer-use'], sibling['@namzu/computer-use'])
	assert.equal(versions['@namzu/sdk'], sibling['@namzu/sdk'])
	for (const version of Object.values(versions)) assert.doesNotMatch(version, /workspace:/)
	assert.throws(() => runtimeDependencyVersions(desktop, () => undefined), /no version/)
})

test('a sibling is packed from the workspace, so a version not yet on the registry still stages', () => {
	const dest = mkdtempSync(join(tmpdir(), 'siblings-'))
	writeFileSync(join(dest, 'older.tgz'), '')
	const name = packSibling('/workspace/packages/sdk', dest, (folder, into) => {
		assert.equal(folder, '/workspace/packages/sdk')
		writeFileSync(join(into, 'namzu-sdk-99.0.0.tgz'), '')
	})
	assert.equal(name, 'namzu-sdk-99.0.0.tgz')
	assert.throws(() => packSibling('/workspace/packages/sdk', dest, () => {}), /made 0 archives/)
})

test('the staged app must carry the entry file of each sibling package it imports', () => {
	const out = mkdtempSync(join(tmpdir(), 'staged-'))
	assert.throws(() => checkStagedSiblings(out), /computer-use\/dist\/index\.js/)
	mkdirSync(join(out, 'node_modules/@namzu/computer-use/dist'), { recursive: true })
	writeFileSync(join(out, 'node_modules/@namzu/computer-use/dist/index.js'), '')
	assert.throws(() => checkStagedSiblings(out), /sdk\/dist\/index\.js/)
	mkdirSync(join(out, 'node_modules/@namzu/sdk/dist'), { recursive: true })
	writeFileSync(join(out, 'node_modules/@namzu/sdk/dist/index.js'), '')
	checkStagedSiblings(out)
	assert.ok(existsSync(out))
})

// The built output is what runs: any bare @namzu/* specifier tsc left in dist/main must be staged.
// Needs `pnpm build` first, so it is skipped on a tree that has not been built.
const builtMain = join(pkgRoot, 'dist/main')
test(
	'every @namzu/* specifier left in the built main process is a runtime dependency',
	{ skip: !existsSync(builtMain) && 'dist/main is not built' },
	() => {
		const found = new Set()
		for (const entry of readdirSync(builtMain, { recursive: true })) {
			if (!/\.js$/.test(entry) || /\.test\.js$/.test(entry)) continue
			const text = readFileSync(join(builtMain, entry), 'utf8')
			for (const m of text.matchAll(/(?:from\s*|import\s*\(\s*|require\(\s*|import\s*)['"](@namzu\/[^/'"]+)/g))
				found.add(m[1])
		}
		for (const name of found) {
			assert.ok(RUNTIME_DEPENDENCIES.includes(name), `${name} is in dist/main but not in RUNTIME_DEPENDENCIES`)
			// The sdk reaches the staged app as computer-use's peer dependency, which it loads at run time.
			assert.ok(desktop.dependencies[name], `${name} must be under dependencies`)
		}
	},
)
