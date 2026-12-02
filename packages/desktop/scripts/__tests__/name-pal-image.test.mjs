import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkManifestOnly } from '../check-pal-image.mjs'
import { namePalImage } from '../name-pal-image.mjs'

function built(overrides = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'name-pal-'))
	const manifest = {
		revision: 2,
		stage: 'base',
		imageRef: 'namzu-local-computer:2',
		imageId: `sha256:${'cd'.repeat(32)}`,
		protocol: '1',
		file: 'namzu-local-computer-2.tar.zst',
		sha256: 'ab'.repeat(32),
		tarSha256: 'ef'.repeat(32),
		sizeBytes: 10,
		compressedBytes: 5,
		format: 'zst',
		...overrides,
	}
	writeFileSync(join(dir, manifest.file), 'hello')
	writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
	return dir
}

test('the archive takes its release name and the manifest follows', () => {
	const dir = built()
	try {
		const manifest = namePalImage(dir)
		assert.equal(manifest.file, 'namzu-local-computer-2-abababababab.tar.zst')
		assert.deepEqual(readdirSync(dir).sort(), ['manifest.json', manifest.file])
		assert.equal(readFileSync(join(dir, manifest.file), 'utf8'), 'hello')
		assert.equal(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).file, manifest.file)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test('naming twice changes nothing more, and a missing archive is named', async () => {
	const dir = built()
	try {
		const first = namePalImage(dir)
		assert.deepEqual(namePalImage(dir), first)
		rmSync(join(dir, first.file))
		assert.deepEqual(namePalImage(dir), first, 'a manifest already named is left alone')
		writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...first, file: 'gone.tar.zst' }))
		assert.throws(() => namePalImage(dir), /There is no gone.tar.zst/)
		assert.equal(existsSync(join(dir, 'gone.tar.zst')), false)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test('the manifest it writes is the one the installer check accepts', async () => {
	const dir = built()
	try {
		namePalImage(dir)
		rmSync(join(dir, 'namzu-local-computer-2-abababababab.tar.zst'))
		assert.equal((await checkManifestOnly(dir)).manifest.file, 'namzu-local-computer-2-abababababab.tar.zst')
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})
