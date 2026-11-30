import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

import { removeTempDir } from './__fixtures__/temp-dir.js'
import { SDK_PEER_PACKAGES, createPackageNameLookup, installSdkPeerHook } from './sdk-peer-hook.js'

type Hook = Parameters<
	NonNullable<NonNullable<Parameters<typeof installSdkPeerHook>[0]['module']>['registerHooks']>
>[0]['resolve']

const PEER = new URL('file:///dist/sdk-peer.js')

function install(names: Record<string, string>) {
	let resolve: Hook | undefined
	let deregistered = false
	const outcome = installSdkPeerHook({
		peerUrl: PEER,
		module: {
			registerHooks: (hooks) => {
				resolve = hooks.resolve
				return {
					deregister: () => {
						deregistered = true
					},
				}
			},
		},
		exists: () => true,
		packageNameOf: (file) => names[file],
	})
	if (resolve === undefined) throw new Error('the hook was not registered')
	return { outcome, resolve, wasDeregistered: () => deregistered }
}

const next = (specifier: string) => ({ url: `file:///resolved/${specifier}` })

describe('the shared SDK for optional packages', () => {
	it('points the browser package at the bundle copy of the SDK', () => {
		const { resolve } = install({ '/nm/@namzu/browser/dist/host.js': '@namzu/browser' })

		const result = resolve(
			'@namzu/sdk',
			{ parentURL: 'file:///nm/@namzu/browser/dist/host.js' },
			next,
		)

		expect(result.url).toBe(PEER.href)
		expect(result.shortCircuit).toBe(true)
	})

	it('leaves the SDK import of any other package alone', () => {
		const { resolve } = install({
			'/nm/@namzu/telemetry/dist/index.js': '@namzu/telemetry',
			'/nm/@namzu/sandbox/dist/index.js': '@namzu/sandbox',
		})

		for (const parent of ['telemetry', 'sandbox']) {
			const result = resolve(
				'@namzu/sdk',
				{ parentURL: `file:///nm/@namzu/${parent}/dist/index.js` },
				next,
			)
			expect(result.url).toBe('file:///resolved/@namzu/sdk')
		}
	})

	it('leaves every other specifier of the browser package alone', () => {
		const { resolve } = install({ '/nm/@namzu/browser/dist/host.js': '@namzu/browser' })

		const result = resolve(
			'playwright-core',
			{ parentURL: 'file:///nm/@namzu/browser/dist/host.js' },
			next,
		)

		expect(result.url).toBe('file:///resolved/playwright-core')
	})

	it('leaves an import with no file parent, or from an unnamed package, alone', () => {
		const { resolve } = install({})

		expect(resolve('@namzu/sdk', {}, next).url).toBe('file:///resolved/@namzu/sdk')
		expect(resolve('@namzu/sdk', { parentURL: 'data:text/javascript,0' }, next).url).toBe(
			'file:///resolved/@namzu/sdk',
		)
		expect(resolve('@namzu/sdk', { parentURL: 'file:///somewhere/else.js' }, next).url).toBe(
			'file:///resolved/@namzu/sdk',
		)
	})

	it('names only the browser package', () => {
		expect([...SDK_PEER_PACKAGES]).toEqual(['@namzu/browser'])
	})

	it('installs nothing where Node has no module hooks, and says why', () => {
		const outcome = installSdkPeerHook({ peerUrl: PEER, module: {}, exists: () => true })

		expect(outcome).toEqual({ state: 'skipped', reason: 'this Node has no module.registerHooks' })
	})

	it('installs nothing when the shared module is not beside the entry', () => {
		let registered = false
		const outcome = installSdkPeerHook({
			peerUrl: PEER,
			module: {
				registerHooks: () => {
					registered = true
					return { deregister: () => undefined }
				},
			},
			exists: () => false,
		})

		expect(outcome.state).toBe('skipped')
		expect(registered).toBe(false)
	})

	it('reports a refused registration as a skip, never a throw', () => {
		const outcome = installSdkPeerHook({
			peerUrl: PEER,
			module: {
				registerHooks: () => {
					throw new Error('refused')
				},
			},
			exists: () => true,
		})

		expect(outcome).toEqual({ state: 'skipped', reason: 'refused' })
	})

	it('can be taken out again', () => {
		const { outcome, wasDeregistered } = install({})

		if (outcome.state !== 'installed') throw new Error('expected the hook to be installed')
		outcome.deregister()

		expect(wasDeregistered()).toBe(true)
	})
})

describe('the package name of a file', () => {
	it('reads the nearest manifest above the file and remembers it per directory', () => {
		const root = mkdtempSync(join(tmpdir(), 'namzu-sdk-peer-'))
		try {
			const pkg = join(root, 'node_modules', '@namzu', 'browser')
			mkdirSync(join(pkg, 'dist'), { recursive: true })
			writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@namzu/browser' }))
			const lookup = createPackageNameLookup()

			expect(lookup(join(pkg, 'dist', 'host.js'))).toBe('@namzu/browser')
			expect(lookup(join(pkg, 'dist', 'policy.js'))).toBe('@namzu/browser')
			expect(lookup(pathToFileURL(join(pkg, 'index.js')).pathname)).toBe('@namzu/browser')
		} finally {
			removeTempDir(root)
		}
	})

	it('answers undefined for a manifest that cannot be read', () => {
		const root = mkdtempSync(join(tmpdir(), 'namzu-sdk-peer-'))
		try {
			writeFileSync(join(root, 'package.json'), '{ not json')

			expect(createPackageNameLookup()(join(root, 'file.js'))).toBeUndefined()
		} finally {
			removeTempDir(root)
		}
	})
})
