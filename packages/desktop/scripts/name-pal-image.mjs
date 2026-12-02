#!/usr/bin/env node
// Gives a freshly built Pal computer image its release name, in place.
//
//   node name-pal-image.mjs <dir>
//
// build-image.mjs writes <dir>/manifest.json and an archive named for the revision alone. The
// archive becomes a release asset of its own, and the installer carries only the manifest, so the
// archive is renamed to namzu-local-computer-<revision>-<first 12 digits of its sha256>.tar.<format>
// and manifest.file is rewritten to match. A different archive therefore never has the name of one
// already published, which installed apps still name. Run it before check-pal-image.mjs archive.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { palImageAssetName } from './check-pal-image.mjs'

/** Rename the archive in `dir` and rewrite its manifest. Returns the manifest as written. */
export function namePalImage(dir) {
	const manifestPath = join(dir, 'manifest.json')
	if (!existsSync(manifestPath)) throw new Error(`There is no manifest.json in ${dir}.`)
	const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
	if (typeof manifest.file !== 'string' || /[\\/]/.test(manifest.file))
		throw new Error('The manifest does not name its archive as a plain file name.')
	const name = palImageAssetName(manifest)
	if (manifest.file !== name) {
		if (!existsSync(join(dir, manifest.file))) throw new Error(`There is no ${manifest.file} in ${dir}.`)
		renameSync(join(dir, manifest.file), join(dir, name))
		manifest.file = name
		writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
	}
	return manifest
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const dir = process.argv[2]
	if (!dir) {
		process.stderr.write('Usage: name-pal-image.mjs <dir>\n')
		process.exitCode = 2
	} else {
		process.stdout.write(`${namePalImage(resolve(dir)).file}\n`)
	}
}
