import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, test } from 'node:test'
import { checkToolchain, toolchainFiles } from '../check-packed.mjs'
import { toolchainCommands } from '../packed-smoke.mjs'
import { MINGIT, NPM, mingitFor, shimFiles, stageToolchain } from '../stage-toolchain.mjs'

const roots = []
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const scratch = () => {
	const dir = mkdtempSync(join(tmpdir(), 'namzu-toolchain-'))
	roots.push(dir)
	return dir
}
const put = (root, files) => {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true })
		writeFileSync(join(root, path), text)
	}
}
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

test('the pins are complete: https urls, 64 hex digits, one file name each', () => {
	for (const pin of [NPM, MINGIT.x64, MINGIT.arm64]) {
		assert.match(pin.url, /^https:\/\//)
		assert.match(pin.sha256, /^[0-9a-f]{64}$/)
		assert.ok(pin.url.endsWith(encodeURI(pin.file)) || pin.url.endsWith(pin.file))
	}
	assert.match(NPM.sha512, /^[A-Za-z0-9+/]{86}==$/)
})

test('MinGit is for Windows only, by architecture', () => {
	assert.equal(mingitFor({ platform: 'win32', arch: 'x64' }), MINGIT.x64)
	assert.equal(mingitFor({ platform: 'win32', arch: 'arm64' }), MINGIT.arm64)
	assert.equal(mingitFor({ platform: 'linux', arch: 'x64' }), undefined)
	assert.equal(mingitFor({ platform: 'darwin', arch: 'arm64' }), undefined)
})

test('the Windows shims run the app executable as Node, and the npm ones run the pinned npm', () => {
	const files = shimFiles('win32')
	assert.deepEqual(Object.keys(files).sort(), ['namzu.cmd', 'node.cmd', 'npm.cmd', 'npx.cmd'])
	assert.match(files['node.cmd'], /set "ELECTRON_RUN_AS_NODE=1"\r\n"%~dp0\.\.\\\.\.\\\.\.\\Namzu\.exe" %\*/)
	assert.match(files['npm.cmd'], /Namzu\.exe" "%~dp0\.\.\\npm\\bin\\npm-cli\.js" %\*/)
	assert.match(files['npx.cmd'], /npx-cli\.js" %\*/)
	assert.match(files['node.cmd'], /setlocal/, 'the variable does not leak into the caller shell')
})

test('the Windows toolchain exposes the bundled CLI for schedule commands', () => {
	const shim = shimFiles('win32')['namzu.cmd']
	assert.match(shim, /ELECTRON_RUN_AS_NODE=1/)
	assert.match(shim, /Namzu\.exe" "%~dp0\.\.\\\.\.\\cli\\dist\\bin\.js" %\*/)
	assert.ok(toolchainFiles('win32').includes('bin/namzu.cmd'))
})

test('the POSIX shims are shell scripts that exec the app executable', () => {
	for (const platform of ['linux', 'darwin']) {
		const files = shimFiles(platform)
		assert.deepEqual(Object.keys(files).sort(), ['node', 'npm', 'npx'])
		assert.match(files.npm, /^#!\/bin\/sh\n/)
		assert.match(files.npm, /ELECTRON_RUN_AS_NODE=1 exec "\$here\/.*" "\$here\/\.\.\/npm\/bin\/npm-cli\.js" "\$@"/)
	}
	assert.throws(() => shimFiles('freebsd'), /no toolchain shim/)
})

test('stageToolchain unpacks a pinned npm and MinGit, checks hashes, and writes the notices', async () => {
	const work = scratch()
	const src = join(work, 'src')
	put(src, {
		'npm/package/package.json': '{"name":"npm","version":"1.2.3"}',
		'npm/package/bin/npm-cli.js': '',
		'npm/package/bin/npx-cli.js': '',
		'npm/package/docs/x.md': 'docs',
		'npm/package/man/x.1': 'man',
		'npm/package/node_modules/semver/package.json': '{}',
		'git/cmd/git.exe': 'exe',
		'git/LICENSE.txt': 'gpl',
	})
	const tgz = join(work, 'npm.tgz')
	execFileSync('tar', ['-czf', tgz, '-C', join(src, 'npm'), 'package'])
	const zip = join(work, 'mingit.zip')
	execFileSync('python3', ['-I', '-c', 'import shutil,sys; shutil.make_archive(sys.argv[1], "zip", sys.argv[2])', zip.replace(/\.zip$/, ''), join(src, 'git')])
	const out = join(work, 'out')
	mkdirSync(out)
	const target = { platform: 'win32', arch: 'x64' }
	const pins = {
		npm: { ...NPM, version: '1.2.3', sha256: sha(tgz) },
		git: { ...MINGIT.x64, sha256: sha(zip) },
	}
	const staged = await stageToolchain(out, target, { ...pins, npmArchive: tgz, gitArchive: zip })
	const root = join(out, 'extra/toolchain')
	assert.equal(staged.root, root)
	assert.deepEqual(checkToolchain(join(out, 'extra'), 'win32'), [], 'the packed-app check accepts the staged tree')
	assert.equal(existsSync(join(root, 'npm/docs')), false)
	assert.equal(existsSync(join(root, 'npm/man')), false)
	assert.match(readFileSync(join(root, 'npm/NAMZU-NPM.txt'), 'utf8'), /npm 1\.2\.3/)
	assert.match(readFileSync(join(root, 'git/NAMZU-GIT.txt'), 'utf8'), /General Public License/)
	assert.equal(existsSync(join(out, '.download-toolchain')), false, 'the scratch folder is gone')

	await assert.rejects(
		stageToolchain(out, target, { ...pins, npm: { ...pins.npm, sha256: '0'.repeat(64) }, npmArchive: tgz, gitArchive: zip }),
		/does not match the pinned sha256/,
	)
})

test('a Linux staging has no git folder', async () => {
	const work = scratch()
	put(join(work, 'src'), { 'package/package.json': '{}', 'package/bin/npm-cli.js': '', 'package/bin/npx-cli.js': '' })
	const tgz = join(work, 'npm.tgz')
	execFileSync('tar', ['-czf', tgz, '-C', join(work, 'src'), 'package'])
	const out = join(work, 'out')
	mkdirSync(out)
	await stageToolchain(out, { platform: 'linux', arch: 'x64' }, { npm: { ...NPM, sha256: sha(tgz) }, npmArchive: tgz })
	assert.equal(existsSync(join(out, 'extra/toolchain/git')), false)
	assert.ok(existsSync(join(out, 'extra/toolchain/bin/npx')))
})

test('the packed-app check names what a toolchain lacks', () => {
	const resources = scratch()
	assert.match(checkToolchain(resources, 'win32')[0], /does not exist/)
	put(resources, { 'toolchain/bin/node.cmd': '' })
	const missing = checkToolchain(resources, 'win32').join('\n')
	assert.match(missing, /toolchain\/bin\/npm\.cmd is not packed/)
	assert.match(missing, /toolchain\/git\/cmd\/git\.exe is not packed/)
	assert.ok(toolchainFiles('linux').every((file) => !file.startsWith('git/')))
})

test('the packed smoke runs node, npm, npx and git through the shims', () => {
	const root = scratch()
	put(root, { 'npm/package.json': '{"version":"11.21.3"}', 'git/cmd/git.exe': '' })
	const win = toolchainCommands(root, 'win32')
	assert.deepEqual(win.map((c) => c.name), ['node', 'npm', 'npx', 'git'])
	assert.ok(win[0].path.endsWith('node.cmd'))
	assert.ok(win[1].expect.test('11.21.3') && !win[1].expect.test('11.21.30'))
	assert.ok(win[3].direct)
	assert.deepEqual(toolchainCommands(scratch(), 'linux').map((c) => c.name), ['node', 'npm', 'npx'])
})
