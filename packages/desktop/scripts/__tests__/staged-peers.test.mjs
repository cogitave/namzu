import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { npmInstallArguments, peerOnlyPackages } from '../stage-installer.mjs'

const roots = []
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function tree(packages) {
	const out = mkdtempSync(join(tmpdir(), 'namzu-peers-'))
	roots.push(out)
	const nodeModules = join(out, 'node_modules')
	for (const [path, manifest] of Object.entries(packages)) {
		const dir = join(nodeModules, path)
		mkdirSync(dir, { recursive: true })
		writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: path.split('node_modules/').pop(), version: '1.2.3', ...manifest }))
	}
	return nodeModules
}

test('a package reachable only as a peer is found, with its installed version', () => {
	const nodeModules = tree({
		'@namzu/sdk': { dependencies: { ms: '1' }, peerDependencies: { zod: '^4', '@opentelemetry/api': '^1.9' } },
		'@namzu/computer-use': { peerDependencies: { '@namzu/sdk': '>=1' } },
		ms: {},
		zod: { version: '4.1.5' },
		'@opentelemetry/api': { version: '1.9.0' },
	})
	assert.deepEqual(peerOnlyPackages(nodeModules, ['@namzu/computer-use', '@namzu/sdk']), [
		{ name: '@opentelemetry/api', version: '1.9.0' },
		{ name: 'zod', version: '4.1.5' },
	])
})

test('a package that is also a plain dependency, or an optional peer, is not reported', () => {
	const nodeModules = tree({
		a: { dependencies: { zod: '^4' }, peerDependencies: { zod: '^4', extra: '*' }, peerDependenciesMeta: { extra: { optional: true } } },
		zod: {},
	})
	assert.deepEqual(peerOnlyPackages(nodeModules, ['a']), [])
})

test('the dependencies of a peer come with it, and a pinned peer leaves nothing behind on the next pass', () => {
	const nodeModules = tree({
		app: { peerDependencies: { lib: '*' } },
		lib: { dependencies: { leaf: '1' } },
		leaf: {},
	})
	assert.deepEqual(peerOnlyPackages(nodeModules, ['app']).map((p) => p.name), ['leaf', 'lib'])
	assert.deepEqual(peerOnlyPackages(nodeModules, ['app', 'lib']), [])
})

test('a required peer that is not installed, or a peer-only package nested below another, stops staging', () => {
	assert.throws(() => peerOnlyPackages(tree({ a: { peerDependencies: { gone: '*' } } }), ['a']), /lacks a required peer dependency: a needs gone/)
	const nested = tree({ a: { peerDependencies: { b: '*' } }, 'x/node_modules/b': {}, x: { dependencies: {} } })
	assert.throws(() => peerOnlyPackages(nested, ['a', 'x']), /lacks a required peer|below another package/)
	assert.throws(() => peerOnlyPackages(tree({}), ['missing']), /missing is not installed/)
})

test('the staged install is for the target platform and leaves out dev packages and scripts', () => {
	const args = npmInstallArguments({ platform: 'win32', arch: 'x64' })
	for (const flag of ['--omit=dev', '--ignore-scripts', '--no-package-lock', '--os=win32', '--cpu=x64']) assert.ok(args.includes(flag))
})
