#!/usr/bin/env node
/**
 * Regenerates the copy of the session-log reader that the compatibility test
 * holds this engine's log to: the real `parseSessionLogLine` of the data epoch
 * before the compaction measures, with the schemas it reads by.
 *
 *   node scripts/generate-epoch-1-reader.mjs           write the copy
 *   node scripts/generate-epoch-1-reader.mjs --check   fail when the copy is not what the commit holds
 *
 * The files are the sources of `packages/sdk/src/session/log-hash.ts` and
 * every module it reads values from, at the commit named below, with their
 * types stripped and nothing else changed (`ts.transpileModule`). Run from a
 * full clone: the write needs the commit. `--check` always verifies the
 * checked-in files against the digests recorded when they were written, and
 * also regenerates from the commit when the checkout has it (a shallow one
 * does not).
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'

export const COMMIT = '0e3671f0adc6f98df67888f691956071bd2ad6b1'
const ENTRY = 'session/log-hash.ts'
const SRC = 'packages/sdk/src/'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'packages/sdk/src/__fixtures__/epoch-1-reader')
const manifestPath = join(outDir, 'manifest.json')
const sha = (text) => createHash('sha256').update(text).digest('hex')

function show(rel) {
	return execFileSync('git', ['show', `${COMMIT}:${SRC}${rel}`], {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 1 << 26,
		stdio: ['ignore', 'pipe', 'pipe'],
	})
}

function hasCommit() {
	try {
		execFileSync('git', ['cat-file', '-e', `${COMMIT}^{commit}`], { cwd: root, stdio: 'ignore' })
		return true
	} catch {
		return false
	}
}

/** Modules a file reads values from: every relative import or re-export that is not type-only. */
function valueImports(rel, source) {
	const found = []
	const re = /^(import|export)\s+(type\s+)?([\s\S]*?)\s+from\s+'(\.[^']+)'/gm
	for (const m of source.matchAll(re)) {
		if (m[2]) continue
		const names = m[3].trim()
		if (
			/^\{[^}]*\}$/.test(names) &&
			names
				.replace(/[{}]/g, '')
				.split(',')
				.map((x) => x.trim())
				.filter(Boolean)
				.every((x) => x.startsWith('type '))
		)
			continue
		found.push(m[4])
	}
	for (const m of source.matchAll(/^import\s+'(\.[^']+)'/gm)) found.push(m[1])
	return found.map((spec) => posix.join(posix.dirname(rel), spec.replace(/\.js$/, '.ts')))
}

function generate() {
	const ts = createRequire(join(root, 'packages/sdk/package.json'))('typescript')
	const sources = new Map()
	const queue = [ENTRY]
	while (queue.length > 0) {
		const rel = queue.pop()
		if (sources.has(rel)) continue
		const source = show(rel)
		sources.set(rel, source)
		queue.push(...valueImports(rel, source))
	}
	const files = {}
	const outputs = new Map()
	for (const [rel, source] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
		const { outputText } = ts.transpileModule(source, {
			compilerOptions: {
				target: ts.ScriptTarget.ES2022,
				module: ts.ModuleKind.ESNext,
				verbatimModuleSyntax: false,
			},
		})
		const out = rel.replace(/\.ts$/, '.js')
		outputs.set(out, outputText)
		files[out] = { source: sha(source), output: sha(outputText) }
	}
	return { outputs, manifest: { commit: COMMIT, entry: ENTRY.replace(/\.ts$/, '.js'), files } }
}

function listOutputs(dir, base = '') {
	const found = []
	for (const entry of readdirSync(join(dir, base), { withFileTypes: true })) {
		const rel = posix.join(base, entry.name)
		if (entry.isDirectory()) found.push(...listOutputs(dir, rel))
		else if (rel.endsWith('.js')) found.push(rel)
	}
	return found
}

const check = process.argv.includes('--check')
const problems = []

if (check) {
	if (!existsSync(manifestPath)) {
		console.error(`The reader copy has no manifest at ${manifestPath}; run the script without --check.`)
		process.exit(1)
	}
	const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
	if (manifest.commit !== COMMIT) problems.push(`manifest names ${manifest.commit}, not ${COMMIT}`)
	const onDisk = listOutputs(outDir).sort()
	const recorded = Object.keys(manifest.files).sort()
	if (JSON.stringify(onDisk) !== JSON.stringify(recorded)) {
		problems.push(`the copy holds ${onDisk.join(', ')} but the manifest lists ${recorded.join(', ')}`)
	}
	for (const [rel, digests] of Object.entries(manifest.files)) {
		const path = join(outDir, rel)
		if (!existsSync(path) || sha(readFileSync(path, 'utf8')) !== digests.output) {
			problems.push(`${rel} was changed after it was generated`)
		}
	}
	if (hasCommit()) {
		const fresh = generate()
		if (JSON.stringify(fresh.manifest) !== JSON.stringify(manifest)) {
			problems.push(`the manifest is not what ${COMMIT} generates`)
		}
	}
	if (problems.length > 0) {
		console.error(`The older engine's reader copy has drifted:\n- ${problems.join('\n- ')}`)
		console.error('Run: node scripts/generate-epoch-1-reader.mjs')
		process.exit(1)
	}
	console.log(`The reader copy matches ${COMMIT.slice(0, 9)}${hasCommit() ? '' : ' (digests only: the commit is not in this checkout)'}.`)
} else {
	if (!hasCommit()) {
		console.error(`This checkout does not have ${COMMIT}; fetch the full history first.`)
		process.exit(1)
	}
	const { outputs, manifest } = generate()
	rmSync(outDir, { recursive: true, force: true })
	for (const [rel, text] of outputs) {
		mkdirSync(dirname(join(outDir, rel)), { recursive: true })
		writeFileSync(join(outDir, rel), text)
	}
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, '\t')}\n`)
	console.log(`Wrote ${outputs.size} files to ${outDir}.`)
}
