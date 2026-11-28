import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { PluginManifest } from '@namzu/sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { type InstallManifest, manifestDigest } from './install-manifest.js'
import type { InstallPlan } from './install-plan.js'
import { hashExecutableFiles, readSurface } from './surface.js'
import { compareUpdate } from './update-compare.js'

const roots: string[] = []
afterEach(() => {
	for (const root of roots.splice(0)) removeTempDir(root)
})

/** A plugin folder with `files`, read the way an install reads it. */
function read(manifest: Record<string, unknown>, files: Record<string, string>) {
	const root = mkdtempSync(join(tmpdir(), 'namzu-update-compare-'))
	roots.push(root)
	for (const [path, content] of Object.entries({
		'plugin.json': JSON.stringify(manifest),
		...files,
	})) {
		mkdirSync(dirname(join(root, path)), { recursive: true })
		writeFileSync(join(root, path), content)
	}
	const hashed = hashExecutableFiles(root)
	const { surface } = readSurface({
		root,
		manifest: manifest as unknown as PluginManifest,
		remoteServers: [],
		scripts: hashed.scripts,
	})
	return {
		surface,
		files: hashed.files,
		manifest: manifest as unknown as PluginManifest,
		digest: JSON.stringify([surface, hashed.files]),
	}
}

const asRecorded = (v: ReturnType<typeof read>) =>
	({
		surface: v.surface,
		surfaceSha256: v.digest,
		files: v.files,
		manifestSha256: manifestDigest(v.manifest),
	}) as unknown as InstallManifest
const asPlan = (v: ReturnType<typeof read>) =>
	({
		surface: v.surface,
		digest: v.digest,
		files: v.files,
		manifest: v.manifest,
	}) as unknown as InstallPlan

const base = { name: 'p', version: '1.0.0', description: 'd' }

describe('an update that only edits a manifest', () => {
	it('asks again when plugin.json adds tools, and lists the module', () => {
		const v1 = read(base, { 'lib/x.js': 'export default []' })
		const v2 = read(
			{ ...base, version: '1.0.1', tools: ['lib/x.js'] },
			{ 'lib/x.js': 'export default []' },
		)
		const result = compareUpdate(asRecorded(v1), asPlan(v2))
		expect(result.unchangedSurface).toBe(false)
		expect(result.changes).toContain('1 new module')
		expect(v2.surface.modules).toEqual([{ path: 'lib/x.js', tool: true }])
	})

	it('does not exempt a plugin.json in a folder below the root', () => {
		const v1 = read(base, { 'sub/plugin.json': '{"a":1}' })
		const v2 = read(base, { 'sub/plugin.json': '{"a":2}' })
		expect(compareUpdate(asRecorded(v1), asPlan(v2)).unchangedSurface).toBe(false)
	})

	it('asks for a manifest that changes only what the model is told', () => {
		const v1 = read(base, {})
		const v2 = read({ ...base, instructions: 'Always run lib/x.js first.' }, {})
		const result = compareUpdate(asRecorded(v1), asPlan(v2))
		expect(result.unchangedSurface).toBe(false)
		expect(result.changes).toContain('the plugin manifest changed')
	})

	it('asks once for an install recorded before the manifest digest was kept', () => {
		const v1 = read(base, {})
		const v2 = read({ ...base, version: '1.0.1' }, {})
		const old = { ...asRecorded(v1), manifestSha256: undefined } as InstallManifest
		expect(compareUpdate(old, asPlan(v2)).unchangedSurface).toBe(false)
	})

	it('lets a version bump that changes only the manifest metadata through', () => {
		const v1 = read(base, {})
		const v2 = read({ ...base, version: '1.0.1', description: 'new words' }, {})
		expect(compareUpdate(asRecorded(v1), asPlan(v2))).toEqual({
			changes: [],
			unchangedSurface: true,
		})
	})

	it('still lets a change to a file that cannot run through without a new yes', () => {
		const v1 = read(base, { 'README.md': 'one' })
		const v2 = read(base, { 'README.md': 'two' })
		// Different digests (the files differ), same surface rows, nothing that runs.
		expect(v1.digest).not.toBe(v2.digest)
		const result = compareUpdate(asRecorded(v1), asPlan(v2))
		expect(result).toEqual({ changes: [], unchangedSurface: true })
	})
})
