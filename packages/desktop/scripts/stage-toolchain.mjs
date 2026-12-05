// The tools an installed Namzu carries so nothing has to be installed by hand: extra/toolchain holds
//   bin/        node, npm and npx shims that run the app's own executable as Node (and the pinned npm)
//   npm/        a pinned npm, vendored from its registry tarball (it bundles its dependencies)
//   git/        on Windows, a pinned portable Git for Windows (MinGit), used only when the machine has no git
// stage-installer.mjs calls stageToolchain; this file owns everything about it, so the two installer
// staging changes (this and the Pal image) merge without touching each other.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

/** npm, from the registry tarball (sha512 is the registry's own integrity value, sha256 is what is checked here). */
export const NPM = {
	version: '11.21.3',
	file: 'npm-11.21.3.tgz',
	url: 'https://registry.npmjs.org/npm/-/npm-11.21.3.tgz',
	sha256: 'ee5fc68e724c4bdba38db9d96d9c661d4e736e4be7001ae44d2fbbaa52159514',
	sha512: '5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg==',
}

/** MinGit, the minimal Git for Windows, by architecture. The release page publishes each file's SHA-256. */
export const MINGIT = {
	version: '2.56.1.2',
	release: 'v2.56.1.windows.2',
	x64: {
		file: 'MinGit-2.56.1.2-64-bit.zip',
		url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip',
		sha256: 'e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28',
	},
	arm64: {
		file: 'MinGit-2.56.1.2-arm64.zip',
		url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-arm64.zip',
		sha256: '84ae1d8b39131a6ad363004a3681cc9fa7490ce8eb82bc4f956fa047a2701caf',
	},
}

/** Where the app's executable sits, from `<resources>/toolchain/bin`. */
const EXECUTABLE = {
	win32: String.raw`..\..\..\Namzu.exe`,
	darwin: '../../../MacOS/Namzu',
	linux: '../../../namzu',
}

/** What the files of `bin/` say, by platform. The app's executable runs as Node through ELECTRON_RUN_AS_NODE. */
export function shimFiles(platform) {
	const exe = EXECUTABLE[platform]
	if (!exe) throw new Error(`There is no toolchain shim for ${platform}.`)
	const programs = {
		node: '',
		npm: 'npm/bin/npm-cli.js',
		npx: 'npm/bin/npx-cli.js',
		...(platform === 'win32' ? { namzu: '../cli/dist/bin.js' } : {}),
	}
	const files = {}
	for (const [name, cli] of Object.entries(programs)) {
		if (platform === 'win32') {
			const script = cli ? ` "%~dp0..\\${cli.replaceAll('/', '\\')}"` : ''
			files[`${name}.cmd`] = `@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"%~dp0${exe}"${script} %*\r\nexit /b %ERRORLEVEL%\r\n`
		} else {
			const script = cli ? ` "$here/../${cli}"` : ''
			files[name] = `#!/bin/sh\nhere=$(cd "$(dirname "$0")" && pwd)\nELECTRON_RUN_AS_NODE=1 exec "$here/${exe}"${script} "$@"\n`
		}
	}
	return files
}

/** The archive for MinGit on `target`, or undefined where the app does not need one (git ships with the OS or its tools). */
export function mingitFor(target) {
	if (target.platform !== 'win32') return undefined
	return target.arch === 'arm64' ? MINGIT.arm64 : target.arch === 'x64' ? MINGIT.x64 : undefined
}

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

async function fetched(pin, scratch, explicit) {
	const file = explicit ?? join(scratch, pin.file)
	if (!existsSync(file)) {
		const response = await fetch(pin.url)
		if (!response.ok) throw new Error(`${pin.file} download failed: ${response.status}`)
		writeFileSync(file, Buffer.from(await response.arrayBuffer()))
	}
	if (sha256(file) !== pin.sha256)
		throw new Error(`${file} does not match the pinned sha256 ${pin.sha256}.`)
	return file
}

/** Unpack a zip with whatever the build machine has: unzip, then bsdtar (macOS, Windows), then Python. */
function unzip(archive, into) {
	const tools = [
		['unzip', ['-q', archive, '-d', into]],
		['bsdtar', ['-xf', archive, '-C', into]],
		['python3', ['-I', '-m', 'zipfile', '-e', archive, into]],
	]
	for (const [program, args] of tools) {
		try {
			execFileSync(program, args, { stdio: 'inherit' })
			return
		} catch (error) {
			if (error?.code !== 'ENOENT') throw error
		}
	}
	throw new Error('No tool to unpack a zip: install unzip, bsdtar or Python 3.')
}

/** Sizes in MB of what was staged, for the build log. */
function mb(path) {
	const total = (dir) => {
		let sum = 0
		const walk = (p) => {
			const info = statSync(p)
			if (!info.isDirectory()) sum += info.size
			else for (const entry of readdirSync(p)) walk(join(p, entry))
		}
		walk(dir)
		return sum
	}
	return (total(path) / 1e6).toFixed(1)
}

/**
 * Stage <out>/extra/toolchain for `target`. `pins` and the archive paths are for tests; a build
 * downloads each archive once into <out>/.download and checks the pinned hash before it unpacks.
 */
export async function stageToolchain(out, target, options = {}) {
	const pins = { npm: options.npm ?? NPM, git: options.git ?? mingitFor(target) }
	const root = join(out, 'extra/toolchain')
	rmSync(root, { recursive: true, force: true })
	mkdirSync(join(root, 'bin'), { recursive: true })
	const scratch = join(out, '.download-toolchain')
	mkdirSync(scratch, { recursive: true })

	// bin/: shims. A POSIX shim must be executable.
	for (const [name, text] of Object.entries(shimFiles(target.platform))) {
		writeFileSync(join(root, 'bin', name), text)
		if (!name.endsWith('.cmd')) chmodSync(join(root, 'bin', name), 0o755)
	}

	// npm/: the registry tarball unpacks to package/, which bundles its dependencies.
	const npmArchive = await fetched(pins.npm, scratch, options.npmArchive)
	const npmUnpacked = join(scratch, 'npm')
	mkdirSync(npmUnpacked, { recursive: true })
	execFileSync('tar', ['-xzf', npmArchive, '-C', npmUnpacked], { stdio: 'inherit' })
	cpSync(join(npmUnpacked, 'package'), join(root, 'npm'), { recursive: true })
	// Manuals and the docs site are for people at a terminal.
	for (const folder of ['docs', 'man']) rmSync(join(root, 'npm', folder), { recursive: true, force: true })
	writeFileSync(
		join(root, 'npm/NAMZU-NPM.txt'),
		`npm ${pins.npm.version} from the npm registry\n${pins.npm.url}\nsha256 ${pins.npm.sha256}\nsha512 ${pins.npm.sha512}\nnpm is under the Artistic License 2.0 (LICENSE in this folder); its bundled packages carry their own licenses.\n`,
	)

	// git/: MinGit, only where the OS has no git of its own to lean on.
	let gitMb
	if (pins.git) {
		const archive = await fetched(pins.git, scratch, options.gitArchive)
		mkdirSync(join(root, 'git'), { recursive: true })
		unzip(archive, join(root, 'git'))
		if (!existsSync(join(root, 'git/cmd/git.exe')))
			throw new Error('The MinGit archive has no cmd/git.exe.')
		writeFileSync(
			join(root, 'git/NAMZU-GIT.txt'),
			`MinGit ${MINGIT.version} (Git for Windows ${MINGIT.release})\n${pins.git.url}\nsha256 ${pins.git.sha256}\nGit for Windows is under the GNU General Public License version 2 (LICENSE.txt in this folder). Its source is published at https://github.com/git-for-windows/git/releases/tag/${MINGIT.release}.\n`,
		)
		gitMb = mb(join(root, 'git'))
	}
	const npmMb = mb(join(root, 'npm'))
	rmSync(scratch, { recursive: true, force: true })
	return { root, npmMb, gitMb }
}
