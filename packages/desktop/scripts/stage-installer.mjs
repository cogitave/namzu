// Assemble the flat project that electron-builder packages into the Windows installer.
//
//   node scripts/stage-installer.mjs <out-dir> [--python-archive <file.tar.gz>]
//                                    [--pal-computer-image <file> [--pal-computer-manifest <file>]]
//                                    [--target win32-x64]
//
// <out-dir> receives: build/ (the app icon), package.json (generated from this package, same version), dist/ (the built
// desktop), node_modules/ (the main process's runtime dependencies), electron-builder.yml,
// extra/cli (the CLI and its dependencies as a flat, real-file node_modules: no links, no absolute
// paths), extra/python (a standalone CPython with venv and pip, for local speech) and
// extra/toolchain (node, npm and npx shims, a pinned npm and, on Windows, a portable Git; see stage-toolchain.mjs) and
// extra/pal-computer (the Pal computer image's manifest only, from
// packages/sandbox/local-computer/build-image.mjs; the archive is checked against it here but is not
// staged: it is a release asset of its own that the app downloads the first time a Pal's computer is
// needed).
// Nothing is written inside the repository. Run `pnpm -r build` first.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { palImageAssetName } from './check-pal-image.mjs'
import { STAGED_CLI_FILES } from './check-staged-cli.mjs'
import { stageToolchain } from './stage-toolchain.mjs'
import { kernelJsonText, readKernelFacts } from './kernel/facts.mjs'
import { isDeadWeight, prune, pruneDeadWeight, stageCliFolder } from './kernel/stage-cli.mjs'
import { parseTarget, pruneForeignPrebuilds } from './lean-cli.mjs'

export { isDeadWeight, pruneDeadWeight }

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(pkgRoot, '../..')

// python-build-standalone, "install_only_stripped": CPython 3.14 with venv, pip and ssl. The
// python.org embeddable zip lacks venv and pip, which local speech needs. Pinned by hash.
export const PYTHON = {
	release: '20261003',
	version: '3.14.8',
	file: 'cpython-3.14.8+20261003-x86_64-pc-windows-msvc-install_only_stripped.tar.gz',
	url: 'https://github.com/astral-sh/python-build-standalone/releases/download/20261003/cpython-3.14.8%2B20261003-x86_64-pc-windows-msvc-install_only_stripped.tar.gz',
	sha256: '10e5705e44938ee78de35c62b30fdfe2945b53438343d04c0f53548cdd8e91b6',
}
// What the main process imports as a value at run time. tsc emits bare imports and nothing bundles
// main, so a package missing here is missing from the installed app. @namzu/sdk is imported as a value
// (the safe git settings for the app's own git calls), and @namzu/computer-use loads it too.
export const RUNTIME_DEPENDENCIES = [
	'@namzu/computer-use',
	'@namzu/sdk',
	'electron-updater',
	'ignore',
	'sherpa-onnx-node',
	'ws',
	'yaml',
]

/** Files the staged app must carry for its sibling packages: the entry each package's `main` names. */
export const STAGED_SIBLING_FILES = [
	'node_modules/@namzu/computer-use/dist/index.js',
	'node_modules/@namzu/sdk/dist/index.js',
]

/**
 * What each runtime dependency is installed from. A `workspace:*` range means nothing to npm, which
 * installs the staged app, so it becomes what `sibling(name)` names: an archive packed from this
 * workspace (`file:siblings/<name>.tgz`, see packSibling). The app then carries the code it was built
 * with, whether or not that version is on the registry yet, as a version bump before the publish is not.
 */
export function runtimeDependencyVersions(desktop, sibling) {
	return Object.fromEntries(
		RUNTIME_DEPENDENCIES.map((name) => {
			const range = desktop.dependencies?.[name]
			if (!range) throw new Error(`${name} is not a dependency of @namzu/desktop.`)
			if (!range.startsWith('workspace:')) return [name, range]
			const spec = sibling(name)
			if (!spec) throw new Error(`${name} is a workspace package with no version.`)
			return [name, spec]
		}),
	)
}

/**
 * The packages an installed tree holds only because something lists them as a peer dependency.
 *
 * `npm install` puts the non-optional peers of every package into the tree, but electron-builder
 * builds the list of files to pack from `dependencies` and `optionalDependencies` alone, so a package
 * reachable only as a peer is left out of the app archive and the app fails to start with a missing
 * module. This walks the installed tree twice from the app's own dependencies, once the way the
 * packer does and once also following the peers a package does not mark optional, and returns what
 * only the second walk reaches, as top-level folders of <nodeModules>.
 *
 * Throws when a peer-only package is installed below another package (a direct dependency would put
 * a second copy beside it) or when a required peer is not installed at all.
 */
export function peerOnlyPackages(nodeModules, roots) {
	const manifests = new Map()
	const manifest = (dir) => {
		if (!manifests.has(dir)) {
			const file = join(dir, 'package.json')
			manifests.set(dir, existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null)
		}
		return manifests.get(dir)
	}
	// Node's lookup: the package folder below the nearest node_modules above `from`.
	const find = (name, from) => {
		for (let dir = from; ; dir = dirname(dir)) {
			const candidate = join(dir, 'node_modules', name)
			if (manifest(candidate)) return candidate
			if (dir === dirname(dir) || dir === dirname(nodeModules)) return undefined
		}
	}
	const walk = (withPeers) => {
		const seen = new Map()
		const missing = []
		const visit = (dir) => {
			if (seen.has(dir)) return
			seen.set(dir, manifest(dir))
			const pkg = manifest(dir)
			const wanted = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})]
			const optional = new Set(Object.keys(pkg.optionalDependencies ?? {}))
			if (withPeers)
				for (const name of Object.keys(pkg.peerDependencies ?? {}))
					if (pkg.peerDependenciesMeta?.[name]?.optional !== true) wanted.push(name)
			for (const name of wanted) {
				const found = find(name, dir)
				if (found) visit(found)
				else if (withPeers && !optional.has(name) && !(name in (pkg.dependencies ?? {})))
					missing.push(`${pkg.name} needs ${name}, which is not installed`)
			}
		}
		for (const name of roots) {
			const dir = join(nodeModules, name)
			if (!manifest(dir)) throw new Error(`${name} is not installed in ${nodeModules}.`)
			visit(dir)
		}
		return { seen, missing }
	}
	const direct = walk(false)
	const all = walk(true)
	if (all.missing.length > 0) throw new Error(`The staged tree lacks a required peer dependency: ${all.missing[0]}.`)
	const found = []
	for (const [dir, pkg] of all.seen) {
		if (direct.seen.has(dir)) continue
		if (dirname(dir) !== nodeModules && dirname(dirname(dir)) !== nodeModules)
			throw new Error(`${pkg.name} is installed below another package (${dir}) and only as a peer; pin it by hand.`)
		found.push({ name: pkg.name, version: pkg.version })
	}
	return found.sort((a, b) => a.name.localeCompare(b.name))
}

/** The `npm install` flags for the staged app: production packages, no scripts, for the target's platform. */
export function npmInstallArguments(target) {
	return [
		'install',
		'--omit=dev',
		'--ignore-scripts',
		'--no-audit',
		'--no-fund',
		'--no-package-lock',
		`--os=${target.platform}`,
		`--cpu=${target.arch}`,
	]
}

/**
 * The version of a package this workspace resolves (what pnpm's lockfile installed for the packages the
 * app is built from), or undefined when no workspace package installs it.
 */
function workspaceVersion(name) {
	for (const folder of ['desktop', 'sdk', 'computer-use']) {
		const file = join(repoRoot, 'packages', folder, 'node_modules', name, 'package.json')
		if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')).version
	}
	return undefined
}

/**
 * Pack a sibling package from this workspace into <dest> with `pnpm pack`, which writes the archive npm
 * would publish (its `files`, and `workspace:` ranges turned into versions), and return the archive's
 * file name. `pack(folder, dest)` is the packing step; tests pass their own.
 */
export function packSibling(folder, dest, pack = defaultPack) {
	const before = new Set(readdirSync(dest))
	pack(folder, dest)
	const made = readdirSync(dest).filter((file) => file.endsWith('.tgz') && !before.has(file))
	if (made.length !== 1)
		throw new Error(`Packing ${folder} made ${made.length} archives in ${dest}; expected one.`)
	return made[0]
}

function defaultPack(folder, dest) {
	execFileSync('pnpm', ['pack', '--pack-destination', dest], { cwd: folder, stdio: ['ignore', 'ignore', 'inherit'] })
}

/** Throws when the staged app at <out> lacks a sibling package's entry file. */
export function checkStagedSiblings(out) {
	for (const file of STAGED_SIBLING_FILES)
		if (!existsSync(join(out, file)))
			throw new Error(
				`The staged app has no ${file}; the main process imports it and would fail to start.`,
			)
}

const run = (program, args, options = {}) =>
	execFileSync(program, args, { stdio: 'inherit', ...options })
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

async function pythonArchive(explicit, scratch) {
	const file = explicit ?? join(scratch, PYTHON.file)
	if (!existsSync(file)) {
		const response = await fetch(PYTHON.url)
		if (!response.ok) throw new Error(`Python download failed: ${response.status}`)
		writeFileSync(file, Buffer.from(await response.arrayBuffer()))
	}
	if (sha256(file) !== PYTHON.sha256)
		throw new Error(`${file} does not match the pinned sha256 ${PYTHON.sha256}.`)
	return file
}

/** Arguments of this script. Pure, so the flags are tested without staging anything. */
export function parseArguments(args) {
	const options = {
		out: undefined,
		pythonArchive: undefined,
		palComputerImage: undefined,
		palComputerManifest: undefined,
		target: parseTarget('win32-x64'),
	}
	const flags = {
		'--python-archive': 'pythonArchive',
		'--pal-computer-image': 'palComputerImage',
		'--pal-computer-manifest': 'palComputerManifest',
		'--target': 'target',
	}
	const positional = []
	for (let index = 0; index < args.length; index += 1) {
		const key = flags[args[index]]
		if (!key) {
			positional.push(args[index])
			continue
		}
		const value = args[index + 1]
		if (value === undefined || value.startsWith('--')) throw new Error(`${args[index]} needs a file.`)
		if (key === 'target') {
			if (value !== 'win32-x64')
				throw new Error(`Unsupported installer target ${value}. Use win32-x64.`)
		} else {
			options[key] = resolve(value)
		}
		index += 1
	}
	if (positional.length !== 1)
		throw new Error(
			'Usage: stage-installer.mjs <out-dir> [--python-archive <file>] [--pal-computer-image <file> [--pal-computer-manifest <file>]] [--target win32-x64]',
		)
	if (options.palComputerManifest && !options.palComputerImage)
		throw new Error('--pal-computer-manifest needs --pal-computer-image.')
	options.out = resolve(positional[0])
	if (options.palComputerImage && !options.palComputerManifest)
		options.palComputerManifest = join(dirname(options.palComputerImage), 'manifest.json')
	return options
}

/** The reference the Pal computer provider is told to run; anything else is a test build. */
const PAL_IMAGE_REF = /^namzu-local-computer:\d+(-[A-Za-z0-9._]+)?$/

const MANIFEST_KEYS = [
	'revision',
	'imageRef',
	'imageId',
	'protocol',
	'sha256',
	'sizeBytes',
	'compressedBytes',
	'format',
	'file',
]

/**
 * Copy the Pal computer image's manifest into <out>/extra/pal-computer, after checking it describes
 * the archive given (name, size and SHA-256) and names it by its release asset name. The archive
 * itself stays out of the installer; the app downloads it on first use and trusts the digest in
 * this manifest, which came with the installer.
 */
export function stagePalComputer(out, imageFile, manifestFile) {
	const target = join(out, 'extra/pal-computer')
	mkdirSync(target, { recursive: true })
	if (!imageFile) {
		writeFileSync(
			join(target, 'README.txt'),
			'This build carries no Pal computer image manifest (stage-installer ran without --pal-computer-image).\n',
		)
		return undefined
	}
	if (!existsSync(imageFile)) throw new Error(`${imageFile} does not exist.`)
	if (!existsSync(manifestFile)) throw new Error(`${manifestFile} does not exist.`)
	const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
	for (const key of MANIFEST_KEYS)
		if (manifest[key] === undefined) throw new Error(`The Pal computer manifest has no "${key}".`)
	if (!PAL_IMAGE_REF.test(manifest.imageRef))
		throw new Error(
			`The Pal computer manifest names the image ${manifest.imageRef}; an installer carries only namzu-local-computer:<revision> (a test tag such as namzu-t2-base:2 is never bundled).`,
		)
	if (manifest.file !== basename(imageFile))
		throw new Error(`The manifest describes ${manifest.file}, not ${basename(imageFile)}.`)
	if (statSync(imageFile).size !== manifest.compressedBytes)
		throw new Error(`${basename(imageFile)} is not ${manifest.compressedBytes} bytes, as its manifest says.`)
	if (sha256(imageFile) !== manifest.sha256)
		throw new Error(`${basename(imageFile)} does not match the manifest sha256 ${manifest.sha256}.`)
	if (manifest.file !== palImageAssetName(manifest))
		throw new Error(
			`The manifest names ${manifest.file}; the archive is published as ${palImageAssetName(manifest)}, so a different archive never has the same name.`,
		)
	copyFileSync(manifestFile, join(target, 'manifest.json'))
	return manifest
}

async function main() {
	const {
		out,
		pythonArchive: explicitArchive,
		palComputerImage,
		palComputerManifest,
		target,
	} = parseArguments(process.argv.slice(2))
	if (out === repoRoot || out.startsWith(`${repoRoot}/`) || out.startsWith(`${repoRoot}\\`))
		throw new Error('Stage outside the repository; build output does not belong in Git.')
	const desktop = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'))
	if (!existsSync(join(pkgRoot, 'dist/main/index.js')))
		throw new Error('Build first: pnpm -r build')
	rmSync(out, { recursive: true, force: true })
	mkdirSync(out, { recursive: true })

	// 1. The app project: package.json is generated, so its version is the package's own.
	const siblings = join(out, 'siblings')
	mkdirSync(siblings, { recursive: true })
	const dependencies = runtimeDependencyVersions(
		desktop,
		(name) => `file:siblings/${packSibling(join(repoRoot, 'packages', name.replace(/^@namzu\//, '')), siblings)}`,
	)
	writeFileSync(
		join(out, 'package.json'),
		`${JSON.stringify(
			{
				name: 'namzu',
				productName: 'Namzu',
				version: desktop.version,
				description: 'Namzu, the operator application for AI agents.',
				author: { name: 'Namzu Contributors' },
				homepage: 'https://namzu.ai',
				license: desktop.license,
				type: 'module',
				main: 'dist/main/index.js',
				dependencies,
			},
			null,
			2,
		)}\n`,
	)
	cpSync(join(pkgRoot, 'dist'), join(out, 'dist'), { recursive: true })
	cpSync(join(pkgRoot, 'build'), join(out, 'build'), { recursive: true })
	cpSync(join(pkgRoot, 'electron-builder.yml'), join(out, 'electron-builder.yml'))
	cpSync(join(pkgRoot, 'scripts/installer-after-pack.cjs'), join(out, 'installer-after-pack.cjs'))
	cpSync(join(pkgRoot, 'scripts/packed-smoke.mjs'), join(out, 'packed-smoke.mjs'))
	cpSync(join(pkgRoot, 'dist/main/kernel/native-probe.mjs'), join(out, 'native-probe.mjs'))
	cpSync(join(pkgRoot, 'scripts/check-packed.mjs'), join(out, 'check-packed.mjs'))
	// The installer is for --target (Windows x64 by default) whatever machine stages it, so the
	// platform-specific optional packages (the speech engine's native addon) are chosen for it, not
	// for this host.
	run('npm', npmInstallArguments(target), { cwd: out })
	// Peers are direct dependencies of the packed app (see peerOnlyPackages), pinned to the version the
	// workspace itself resolves, so the app runs on what its packages were built and tested against.
	const stagedManifest = JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))
	for (let pass = 0; pass < 4; pass += 1) {
		const peers = peerOnlyPackages(join(out, 'node_modules'), Object.keys(stagedManifest.dependencies))
		if (peers.length === 0) break
		for (const peer of peers)
			stagedManifest.dependencies[peer.name] = workspaceVersion(peer.name) ?? peer.version
		stagedManifest.dependencies = Object.fromEntries(Object.entries(stagedManifest.dependencies).sort(([a], [b]) => a.localeCompare(b)))
		writeFileSync(join(out, 'package.json'), `${JSON.stringify(stagedManifest, null, 2)}\n`)
		console.log(`Staged peers pinned as dependencies: ${peers.map((p) => p.name).join(', ')}`)
		run('npm', npmInstallArguments(target), { cwd: out })
	}
	if (peerOnlyPackages(join(out, 'node_modules'), Object.keys(stagedManifest.dependencies)).length > 0)
		throw new Error('The staged app still has packages reachable only as peers.')
	checkStagedSiblings(out)
	const sherpaAddon = `sherpa-onnx-${target.platform === 'win32' ? 'win' : target.platform}-${target.arch}`
	if (!existsSync(join(out, `node_modules/${sherpaAddon}/sherpa-onnx.node`)))
		throw new Error(`The staged app has no ${sherpaAddon} addon; local listening would not work.`)

	prune(join(out, 'node_modules'), (entry) => entry.name === '.bin')
	pruneDeadWeight(join(out, 'node_modules'))
	pruneForeignPrebuilds(out, target)

	// 2. The CLI runtime: the shared staging steps (scripts/kernel/stage-cli.mjs), the same ones the
	// kernel staging uses, then the facts the staged engine states about itself.
	const cli = join(out, 'extra/cli')
	const staged = await stageCliFolder({ repoRoot, cli, target })
	const { report, targetName } = staged
	writeFileSync(join(cli, 'kernel.json'), kernelJsonText(await readKernelFacts({ cliDir: cli, target })))
	// What the Windows build machine checks on the packed tree (installer-after-pack.cjs): the native
	// packages this check found and the files it asserted, so the two machines never keep separate lists.
	writeFileSync(
		join(out, 'packed-smoke.json'),
		`${JSON.stringify({ target: targetName, natives: report.natives, requiredFiles: STAGED_CLI_FILES }, null, 2)}\n`,
	)

	// 3. The Pal computer image, when this build carries one.
	const palComputer = stagePalComputer(out, palComputerImage, palComputerManifest)

	// 4. Python.
	const scratch = join(out, '.download')
	mkdirSync(scratch)
	const archive = await pythonArchive(explicitArchive, scratch)
	const extract = join(scratch, 'x')
	mkdirSync(extract)
	run('tar', ['-xzf', archive, '-C', extract])
	cpSync(join(extract, 'python'), join(out, 'extra/python'), { recursive: true })
	writeFileSync(
		join(out, 'extra/python/PYTHON-BUILD-STANDALONE.txt'),
		`CPython ${PYTHON.version} from python-build-standalone ${PYTHON.release}\n${PYTHON.url}\nsha256 ${PYTHON.sha256}\nCPython is under the PSF License (LICENSE.txt in this folder); python-build-standalone is MPL-2.0.\n`,
	)
	// Measured before the scratch folder goes: a downloaded archive lives inside it.
	const archiveMb = (statSync(archive).size / 1e6).toFixed(1)
	rmSync(scratch, { recursive: true, force: true })

	// 5. The toolchain: node, npm and npx for tool servers, and a portable Git on Windows.
	const toolchain = await stageToolchain(out, target)

	const imageMb = palComputer
		? `; pal computer image ${(palComputer.compressedBytes / 1e6).toFixed(1)} MB (downloaded on first use, not in the installer)`
		: ''
	console.log(`Staged ${out} (version ${desktop.version}); python archive ${archiveMb} MB; toolchain npm ${toolchain.npmMb} MB${toolchain.gitMb ? `, git ${toolchain.gitMb} MB` : ''}${imageMb}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
