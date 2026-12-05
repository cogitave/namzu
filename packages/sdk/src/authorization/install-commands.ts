/**
 * Commands that bring software onto the machine and run it.
 *
 * `pip install`, `winget install`, an installer `.exe`, a download that is then
 * made executable and run: each one executes code the person never read, from
 * a place the person never chose. In a mode that asks, each is asked about
 * every time, and no standing answer covers it:
 *
 * - "Allow for this conversation" is a latch for ordinary calls (deletes and
 *   commands included). It was the one answer that let a download, an install
 *   and a run through in a row without a card, because nothing in the call
 *   itself said "this installs software".
 * - A remembered rule (`pip install *`, `npm install *`) names a package
 *   manager, not a package. The floor is consulted before any rule, so a rule
 *   cannot reach these calls either.
 *
 * The finding is an `ask` of the dangerous-command floor with `kind:
 * 'install'`; the review layer reads that kind and marks the call as one a
 * standing yes does not answer (`ToolCallSummary.authorization.installs`).
 * `bypass` and `classify` and the unattended mode still lift it like any other
 * floor question: those are the modes a person chose to stop asking in.
 *
 * Not a security boundary (see `dangerous-commands.ts`): a command assembled at
 * runtime is read as far as the lexer can see it, and the sandbox is the
 * boundary. This closes the ordinary routes, and says why in the card.
 */

import { currentShellSessionId } from './shell-session-state.js'

/** The slice of a program invocation this module reads. */
export interface InstallLayer {
	readonly program: string
	/** The head word as written, with its directory, when the caller kept it. */
	readonly path?: string
	readonly args: readonly { readonly value: string }[]
}

/** The file name of a path in either separator, lower-cased and without a launcher extension. */
function programKey(program: string): string {
	const name = program.slice(Math.max(program.lastIndexOf('/'), program.lastIndexOf('\\')) + 1)
	return name.toLowerCase().replace(/\.(exe|cmd|bat|ps1|com)$/, '')
}

/** The head word as written: `./tools/jq`, not just `jq`. */
function written(layer: InstallLayer): string {
	return layer.path ?? layer.program
}

function fileName(path: string): string {
	return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}

/** The words that are not options, in order. */
function words(values: readonly string[]): string[] {
	return values.filter((value) => value !== '' && !value.startsWith('-'))
}

const NODE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun'])
const NODE_INSTALL_VERBS = new Set([
	'install',
	'i',
	'in',
	'ins',
	'add',
	'ci',
	'clean-install',
	'isntall',
	'update',
	'up',
	'upgrade',
	'link',
	'ln',
	'rebuild',
	'import',
	'dlx',
	'create',
])
const NODE_NOT_INSTALL = new Set(['run', 'run-script', 'test', 't', 'start', 'stop', 'restart'])

const PYTHON_MANAGERS = new Set(['pip', 'pip3', 'pipx', 'pip2'])
const GENERIC_INSTALL_VERBS: Readonly<Record<string, readonly string[]>> = {
	uv: ['add'],
	poetry: ['add', 'install', 'update', 'self'],
	pipenv: ['install', 'update', 'sync'],
	pdm: ['add', 'install', 'update', 'sync'],
	conda: ['install', 'create', 'update', 'upgrade'],
	mamba: ['install', 'create', 'update', 'upgrade'],
	micromamba: ['install', 'create', 'update', 'upgrade'],
	winget: ['install', 'upgrade', 'import', 'configure'],
	choco: ['install', 'upgrade'],
	chocolatey: ['install', 'upgrade'],
	cinst: ['*'],
	cup: ['*'],
	scoop: ['install', 'update', 'import'],
	brew: ['install', 'upgrade', 'reinstall', 'tap', 'bundle', 'cask'],
	apt: ['install', 'upgrade', 'full-upgrade', 'dist-upgrade', 'reinstall'],
	'apt-get': ['install', 'upgrade', 'dist-upgrade', 'reinstall', 'build-dep'],
	aptitude: ['install', 'upgrade', 'full-upgrade', 'safe-upgrade'],
	dnf: ['install', 'upgrade', 'update', 'reinstall', 'localinstall', 'swap'],
	yum: ['install', 'upgrade', 'update', 'reinstall', 'localinstall'],
	zypper: ['install', 'in', 'update', 'up', 'dist-upgrade', 'dup'],
	apk: ['add', 'upgrade', 'fix'],
	snap: ['install', 'refresh', 'try'],
	flatpak: ['install', 'update'],
	port: ['install', 'upgrade', 'selfupdate'],
	cargo: ['install', 'binstall'],
	go: ['install', 'get'],
	gem: ['install', 'update'],
	bundle: ['install', 'add', 'update'],
	bundler: ['install', 'add', 'update'],
	composer: ['require', 'install', 'update', 'global', 'create-project'],
	nuget: ['install', 'restore', 'update'],
	cpan: ['*'],
	cpanm: ['*'],
	luarocks: ['install'],
	opam: ['install', 'upgrade'],
	rustup: ['toolchain', 'component', 'target', 'update', 'self'],
	nvm: ['install'],
	fnm: ['install'],
	volta: ['install'],
	pyenv: ['install'],
	rbenv: ['install'],
	sdk: ['install', 'upgrade'],
	asdf: ['install', 'plugin'],
	mise: ['install', 'plugin'],
	deno: ['install', 'add'],
	helm: ['install', 'upgrade'],
	dotnet: ['tool', 'workload', 'add'],
	msiexec: ['*'],
	installer: ['*'],
}

/** Programs whose every run installs or unpacks an installer. */
const ALWAYS_INSTALLS = new Set([
	'msiexec',
	'installer',
	'dism',
	'pnputil',
	'add-appxpackage',
	'install-module',
	'install-package',
	'install-script',
])

/** What an installer is given to install without a window: `/quiet`, `/S`, `/VERYSILENT`, `InstallAllUsers=0`. */
const SILENT_INSTALL_FLAG =
	/^(?:\/(?:quiet|silent|verysilent|passive|qn|qb|norestart|suppressmsgboxes|sp-)|\/S|--silent|--quiet|InstallAllUsers=.*|ALLUSERS=.*|TargetDir=.*)$/i

/** Scripts named for what they do: `install.sh`, `setup.ps1`, `bootstrap.py`, `get-docker.sh`. */
const INSTALL_SCRIPT =
	/^(?:install|installer|setup|bootstrap|get-[\w.-]+|[\w.-]*-install(?:er)?)\.(?:sh|bash|ps1|bat|cmd|py|js|rb|pl)$/i

function installerFileName(name: string): boolean {
	return /(?:^|[-_. ])(?:setup|install|installer|unins\w*)[\w.-]*\.(?:exe|msi|msix|run|bin|pkg|appimage)$/i.test(
		name,
	)
}

/** Files whose run is an install: handed to a launcher, they are what the call is about. */
const INSTALLER_EXTENSION =
	/\.(?:msi|msix|msixbundle|appx|appxbundle|pkg|dmg|deb|rpm|appimage|run)$/i
/** Files a download leaves that are code to run. */
const EXECUTABLE_EXTENSION =
	/\.(?:exe|msi|msix|msixbundle|appx|appxbundle|bat|cmd|ps1|psm1|vbs|jse?|wsf|scr|com|jar|pkg|dmg|deb|rpm|appimage|run|bin|sh|bash|command)$/i

/**
 * What a download leaves that is plainly data, not something to run. A download whose file is none of
 * these (no extension, `.exe`, `.sh`, `.py`, an unknown one) may be a program, and is asked about.
 */
const DATA_EXTENSION =
	/\.(?:json|jsonl|txt|csv|tsv|md|markdown|html?|xml|ya?ml|toml|ini|cfg|conf|log|svg|png|jpe?g|gif|webp|ico|pdf|zip|tar|tgz|gz|bz2|xz|zst|7z|rar|sha256|sha256sum|sha512|md5|sig|asc|sum|sums|diff|patch|css|map|woff2?|ttf|otf|mp[34]|webm|wav|ogg|mov|parquet|sql|lock|tex|rst|ipynb|whl|crt|pem|cer|der|pub|gpg|tmp|part)$/i

/** The reason a single program invocation installs software, or undefined. */
export function installReason(layer: InstallLayer): string | undefined {
	const key = programKey(layer.program)
	const values = layer.args.map((arg) => arg.value)
	const named = words(values)
	const first = named[0]

	if (ALWAYS_INSTALLS.has(key)) return `it runs ${key}, an installer`
	if (installerFileName(fileName(layer.program))) return 'it runs an installer program'
	if (INSTALLER_EXTENSION.test(layer.program)) return 'it opens an installer package'
	if (
		(EXECUTABLE_EXTENSION.test(written(layer)) || /[\\/]/.test(written(layer))) &&
		values.some((value) => SILENT_INSTALL_FLAG.test(value))
	) {
		return 'it runs an installer with silent-install options'
	}

	if (NODE_MANAGERS.has(key)) {
		// `yarn` and `bun` with no word at all install the project's packages.
		if (values.length === 0) return key === 'yarn' ? 'it installs packages (yarn)' : undefined
		const verb = named.slice(0, 2).find((word) => NODE_INSTALL_VERBS.has(word.toLowerCase()))
		if (verb !== undefined && !NODE_NOT_INSTALL.has((first ?? '').toLowerCase())) {
			return `it installs packages (${key} ${verb})`
		}
		if (key === 'yarn' && values.includes('global')) return 'it installs packages (yarn global)'
		return undefined
	}
	if (key === 'npx' || key === 'bunx' || key === 'pnpx') {
		const explicit = values.some((value) =>
			/^(?:-y|--yes|-p|--package(?:=.*)?|--call)$/.test(value),
		)
		if (key !== 'npx' || explicit) return `it downloads a package and runs it (${key})`
		return undefined
	}
	if (PYTHON_MANAGERS.has(key) || /^pip3?\.\d+$/.test(key)) {
		const verb = named.find((word) =>
			['install', 'run', 'upgrade', 'inject', 'reinstall'].includes(word.toLowerCase()),
		)
		if (verb !== undefined) return `it installs packages (${key} ${verb})`
		return undefined
	}
	if (/^(?:python|pythonw|py|pypy)[\d.]*$/.test(key)) {
		const joined = values.findIndex((value) => /^-m\S+/.test(value))
		const m = values.indexOf('-m') >= 0 ? values.indexOf('-m') : joined
		const module =
			m < 0 ? undefined : values[m] === '-m' ? values[m + 1] : (values[m] as string).slice(2)
		if (
			module !== undefined &&
			/^(?:pip[\d.]*(?:\.__main__)?|ensurepip|pipx|uv|virtualenv|venv)$/.test(module)
		) {
			if (module === 'venv' || module === 'virtualenv') return undefined
			const after = words(values.slice(values[m] === '-m' ? m + 2 : m + 1))
			if (module === 'ensurepip') return 'it installs pip (ensurepip)'
			if (
				after.some((word) => ['install', 'run', 'upgrade', 'inject'].includes(word.toLowerCase()))
			) {
				return `it installs packages (${key} -m ${module})`
			}
			return undefined
		}
		if (named.some((word) => /(?:^|[\\/])get-pip\.py$/i.test(word)))
			return 'it installs pip (get-pip.py)'
		return undefined
	}
	if (
		/^(?:make|gmake|ninja|cmake|meson)$/.test(key) &&
		named.some((word) => /^install(?:-\w+)?$/.test(word))
	) {
		return `it installs software (${key} install)`
	}
	if (SHELL_INTERPRETERS.has(key) || SCRIPT_INTERPRETERS.test(key)) {
		const script = named.find((word) => INSTALL_SCRIPT.test(fileName(word)))
		if (script !== undefined) return `it runs an install script (${fileName(script)})`
	}
	if (key === 'uv' || key === 'uvx') {
		if (key === 'uvx') return 'it downloads a package and runs it (uvx)'
		if (named[0] === 'pip' && named[1] === 'install') return 'it installs packages (uv pip install)'
		if (
			named[0] === 'tool' &&
			(named[1] === 'install' || named[1] === 'run' || named[1] === 'upgrade')
		) {
			return `it installs a tool (uv tool ${named[1]})`
		}
		if (named[0] === 'python' && named[1] === 'install')
			return 'it installs Python (uv python install)'
		if (named[0] === 'self') return 'it updates uv itself'
		if (named[0] === 'sync' || named[0] === 'add') return `it installs packages (uv ${named[0]})`
		if (
			named[0] === 'run' &&
			values.some((value) => /^--with(?:-requirements)?(?:=.*)?$/.test(value))
		) {
			return 'it installs packages for one run (uv run --with)'
		}
		return undefined
	}
	const verbs = GENERIC_INSTALL_VERBS[key]
	if (verbs !== undefined) {
		if (verbs.includes('*')) return `it installs software (${key})`
		if (key === 'dotnet' && named[0] === 'tool' && named[1] === 'install') {
			return 'it installs a .NET tool'
		}
		if (key === 'dotnet' && named[0] === 'add' && named.includes('package')) {
			return 'it installs a .NET package'
		}
		if (key === 'dotnet' && named[0] === 'workload') return 'it installs a .NET workload'
		if (key === 'dotnet') return undefined
		const verb = named.slice(0, 3).find((word) => verbs.includes(word.toLowerCase()))
		if (verb !== undefined && key !== 'go') return `it installs software (${key} ${verb})`
		if (key === 'go' && (first === 'install' || first === 'get'))
			return `it installs software (go ${first})`
		return undefined
	}
	if (key === 'pacman' && values.some((value) => /^-[A-Za-z]*[SU][A-Za-z]*$/.test(value))) {
		return 'it installs packages (pacman)'
	}
	if (
		(key === 'dpkg' && values.some((value) => /^(?:-i|--install|-R|--recursive)$/.test(value))) ||
		(key === 'rpm' &&
			values.some((value) => /^-[A-Za-z]*[iU][A-Za-z]*$/.test(value) || value === '--install'))
	) {
		return `it installs a package file (${key})`
	}
	if (key === 'nix-env' && values.some((value) => /^(?:-i|--install|-iA)$/.test(value))) {
		return 'it installs a package (nix-env)'
	}
	if (key === 'nix' && (first === 'profile' || first === 'run'))
		return 'it installs or runs a package (nix)'
	if (key === 'emerge' || key === 'xbps-install' || key === 'pkg' || key === 'pkg_add') {
		return `it installs software (${key})`
	}
	return undefined
}

// ---------------------------------------------------------------------------
// downloads, and what runs them
// ---------------------------------------------------------------------------

const DOWNLOADERS = new Set([
	'curl',
	'wget',
	'aria2c',
	'axel',
	'http',
	'https',
	'xh',
	'lwp-download',
	'bitsadmin',
	'invoke-webrequest',
	'iwr',
	'invoke-restmethod',
	'irm',
	'start-bitstransfer',
])

const SHELL_INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'source', '.'])
const SCRIPT_INTERPRETERS =
	/^(?:python|py|pypy|node|nodejs|deno|bun|perl|ruby|php|lua|java|pwsh|powershell|wscript|cscript|mshta|rundll32|regsvr32|start|explorer|xdg-open|open)[\d.]*$/

/** Where a download leaves its file: `-o f`, `--output f`, `-OutFile f`, `-O` (the URL's last segment). */
export function downloadTargets(layer: InstallLayer): string[] {
	const key = programKey(layer.program)
	if (!DOWNLOADERS.has(key)) return []
	const values = layer.args.map((arg) => arg.value)
	const out: string[] = []
	const urlName = (): void => {
		for (const value of values) {
			if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
				const last = value
					.replace(/[?#].*$/, '')
					.split('/')
					.filter(Boolean)
					.pop()
				if (last !== undefined) out.push(last)
			}
		}
	}
	for (let i = 0; i < values.length; i += 1) {
		const value = values[i] as string
		const next = values[i + 1]
		if (
			/^(?:-o|--output|-outfile|-destination|-out|-O|--output-document)$/i.test(value) &&
			next !== undefined &&
			(!/^-O$/.test(value) || key === 'wget')
		) {
			out.push(fileName(next))
			continue
		}
		const joined = /^(?:--output|--output-document|-outfile|-destination)[=:](.+)$/i.exec(value)
		if (joined?.[1] !== undefined) out.push(fileName(joined[1]))
		if (
			/^(?:-[A-Za-z]*O[A-Za-z]*|--remote-name|--remote-name-all)$/.test(value) &&
			key !== 'wget'
		) {
			// curl -O / -J: the file is named by the URL.
			if (/^(?:-[A-Za-z]*O[A-Za-z]*|--remote-name|--remote-name-all)$/.test(value)) urlName()
		}
	}
	if (key === 'wget' && !values.some((v) => /^-O$|^--output-document/.test(v))) urlName()
	return out.filter((name) => name !== '' && name !== '-')
}

/** Whether the invocation is a download program (it may write nothing, or write to stdout). */
export function isDownload(layer: InstallLayer): boolean {
	return DOWNLOADERS.has(programKey(layer.program))
}

/** Whether the invocation executes a file: a path, an interpreter given a script, or `chmod +x`. */
function runsAFile(layer: InstallLayer): string | undefined {
	const program = layer.program
	const key = programKey(program)
	const values = layer.args.map((arg) => arg.value)
	if (key === 'chmod') {
		return values.some((value) =>
			/^(?:[ugoa]*[+=][rwst]*x[rwxst]*|0?[0-7]*[1357][0-7]{0,2})$/.test(value),
		) && words(values).length > 1
			? 'it makes a file executable'
			: undefined
	}
	const head = written(layer)
	if (/[\\/]/.test(head) || EXECUTABLE_EXTENSION.test(head)) {
		return `it runs a file (${fileName(head)})`
	}
	if (SHELL_INTERPRETERS.has(key) || SCRIPT_INTERPRETERS.test(key)) {
		const file = words(values).find((word) => !/^[a-z][a-z0-9+.-]*:\/\//i.test(word))
		const eager = values.some((value) => /^-(?:c|e|command|encodedcommand|enc|file)$/i.test(value))
		if (file !== undefined && !eager && !values.includes('-m'))
			return `it runs a file (${fileName(file)})`
		if (/^(?:start|explorer|open|xdg-open)$/.test(key) && file !== undefined)
			return `it opens a file (${fileName(file)})`
	}
	return undefined
}

/**
 * What the downloads in a line leave behind, and what else the line runs.
 * `undefined` when the line downloads nothing, or runs no file.
 */
export function downloadThenRunReason(layers: readonly InstallLayer[]): string | undefined {
	const downloads = layers.filter(isDownload)
	if (downloads.length === 0) return undefined
	for (const layer of layers) {
		if (isDownload(layer)) continue
		const runs = runsAFile(layer)
		if (runs !== undefined) return `it downloads a file and then ${runs.replace(/^it /, '')}`
	}
	// A download whose own output is an installer or an executable is asked about even before it is
	// run: the run is the next call, which must not be the first time anyone looked.
	for (const layer of downloads) {
		const target = downloadTargets(layer).find((name) => !DATA_EXTENSION.test(name))
		if (target !== undefined) return `it downloads a file that may be a program (${target})`
	}
	return undefined
}

// ---------------------------------------------------------------------------
// what this session downloaded, run in a later call
// ---------------------------------------------------------------------------

const MAX_SESSIONS = 256
const MAX_NAMES = 200
const downloaded = new Map<string, Set<string>>()

/** Remember the files a call downloads, in this shell session, so a later call that runs one is recognised. */
export function noteDownloads(
	layers: readonly InstallLayer[],
	extra: readonly string[] = [],
): void {
	remember([...layers.flatMap(downloadTargets), ...extra])
}

/** The files a PowerShell or `cmd` text writes a download to: `-OutFile f`, `-o f`, `DownloadFile(url, 'f')`. */
export function downloadTargetsInText(text: string): string[] {
	const plain = readable(text)
	if (!DOWNLOAD_TEXT.test(plain)) return []
	const out: string[] = []
	for (const m of plain.matchAll(/-(?:outfile|destination|o|out)\s+['"]?([^\s'";|&)]+)/gi)) {
		if (m[1] !== undefined) out.push(fileName(m[1]))
	}
	for (const m of plain.matchAll(
		/download(?:file|data)(?:async)?\(\s*[^,]+,\s*['"]?([^'")\s]+)/gi,
	)) {
		if (m[1] !== undefined) out.push(fileName(m[1]))
	}
	for (const m of plain.matchAll(/-urlcache\s+(?:-\w+\s+)*\S+\s+['"]?([^\s'"&|]+)/gi)) {
		if (m[1] !== undefined) out.push(fileName(m[1]))
	}
	for (const m of plain.matchAll(
		/https?:\/\/[^\s'"]+?\/([^/\s'"?#]+)(?:[?#]\S*)?['"]?(?:\s|$)/gi,
	)) {
		if (m[1] !== undefined && /\./.test(m[1])) out.push(m[1])
	}
	return out
}

export function noteDownloadText(text: string): void {
	remember(downloadTargetsInText(text))
}

function remember(targets: readonly string[]): void {
	const id = currentShellSessionId()
	if (id === undefined) return
	const names = targets.map((name) => name.toLowerCase()).filter((name) => name !== '')
	if (names.length === 0) return
	const known = downloaded.get(id) ?? new Set<string>()
	downloaded.delete(id)
	for (const name of names) {
		known.add(name)
		if (known.size > MAX_NAMES) {
			const oldest = known.values().next().value
			if (oldest !== undefined) known.delete(oldest)
		}
	}
	downloaded.set(id, known)
	if (downloaded.size > MAX_SESSIONS) {
		const oldest = downloaded.keys().next().value
		if (oldest !== undefined) downloaded.delete(oldest)
	}
}

/** The reason a script text or `cmd` line names a file an earlier call of this session downloaded. */
export function textRunsDownloadedReason(text: string): string | undefined {
	const id = currentShellSessionId()
	const known = id === undefined ? undefined : downloaded.get(id)
	if (known === undefined || known.size === 0) return undefined
	const plain = readable(text).toLowerCase()
	for (const name of known) {
		const at = plain.indexOf(name)
		if (at < 0) continue
		const before = plain.charAt(at - 1)
		const after = plain.charAt(at + name.length)
		if (/[\w.-]/.test(before) || /[\w-]/.test(after)) continue
		return `it runs ${name}, a file this session downloaded`
	}
	return undefined
}

/** For tests. */
export function forgetDownloads(): void {
	downloaded.clear()
}

/** The reason a call runs a file an earlier call of this session downloaded, or undefined. */
export function runsDownloadedReason(layers: readonly InstallLayer[]): string | undefined {
	const id = currentShellSessionId()
	const known = id === undefined ? undefined : downloaded.get(id)
	if (known === undefined || known.size === 0) return undefined
	for (const layer of layers) {
		if (isDownload(layer)) continue
		const key = programKey(layer.program)
		const values = layer.args.map((arg) => arg.value)
		const candidates: string[] = []
		const head = written(layer)
		if (
			/[\\/]/.test(head) ||
			EXECUTABLE_EXTENSION.test(head) ||
			known.has(layer.program.toLowerCase())
		) {
			candidates.push(fileName(head))
		}
		if (SHELL_INTERPRETERS.has(key) || SCRIPT_INTERPRETERS.test(key)) {
			candidates.push(...words(values).map(fileName))
		}
		if (key === 'chmod') candidates.push(...words(values).map(fileName))
		const hit = candidates.find((name) => known.has(name.toLowerCase()))
		if (hit !== undefined) return `it runs ${hit}, a file this session downloaded`
	}
	return undefined
}

// ---------------------------------------------------------------------------
// PowerShell, cmd and any line the lexer cannot read
// ---------------------------------------------------------------------------

const DOWNLOAD_TEXT =
	/\b(?:invoke-webrequest|invoke-restmethod|iwr|irm|start-bitstransfer|bitsadmin|downloadfile|downloadstring|downloaddata|downloadfileasync|net\.webclient|webclient|httpclient|urlretrieve|urlopen|curl(?:\.exe)?|wget(?:\.exe)?)\b|certutil[^\n]*-urlcache|\b(?:requests|http|https|axios|fetch)\.(?:get|request)\b|\bhttps?['"]\)\.(?:get|request)\b/i
const RUN_TEXT =
	/\b(?:start-process|saps|invoke-expression|iex|invoke-item|msiexec|invoke-command|add-appxpackage|os\.system|subprocess|popen|child_process|startfile|execsync|spawnsync|spawn)\b|\.(?:msi|msix|bat|cmd|ps1|vbs|jar|scr)\b|\bstart\s+["']?[\w.\\/:%-]+|\bcall\s+\S|(?:^|[\s;&|(])&\s*["'$.\\/]/i
const EXE_TEXT = /[\w.\\/:%$"'-]+\.exe\b/gi
/** System tools that are named by their `.exe` in a download line without being what it runs. */
const SYSTEM_EXE =
	/(^|[\s;&|(])(?:[A-Za-z]:\\Windows\\System32\\)?(?:curl|wget|powershell|pwsh|cmd|where|findstr|tar|whoami|hostname|ipconfig|ping|tasklist|netsh|reg|sc|net|robocopy|xcopy|attrib|icacls|certutil|bitsadmin)\.exe\b/gi
const INSTALL_TEXT: readonly [RegExp, string][] = [
	[/\bwinget(?:\.exe)?\s+(?:install|upgrade|import|configure)\b/i, 'it installs software (winget)'],
	[
		/\bchoco(?:latey)?(?:\.exe)?\s+(?:install|upgrade)\b|\bcinst\b/i,
		'it installs software (chocolatey)',
	],
	[/\bscoop(?:\.cmd)?\s+(?:install|update|bucket)\b/i, 'it installs software (scoop)'],
	[/\bmsiexec(?:\.exe)?\b/i, 'it runs msiexec, an installer'],
	[
		/\b(?:install-module|install-package|install-script|install-packageprovider|add-appxpackage|add-appxprovisionedpackage|install-windowsfeature|enable-windowsoptionalfeature|install-wimboot)\b/i,
		'it installs software (PowerShell)',
	],
	[
		/\bpip[\d.]*(?:\.exe)?\s+(?:--?[\w-]+\s+)*(?:install|download\s+--)\b|\b(?:python|py)[\d.]*(?:\.exe)?\s+(?:-[\w.]+\s+)*-m\s+(?:pip|ensurepip)\b/i,
		'it installs packages (pip)',
	],
	[
		/\b(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:--?[\w-]+\s+)*(?:install|i|add|ci|dlx|exec)\b/i,
		'it installs packages (npm)',
	],
	[
		/\b(?:cargo|gem|go|dotnet\s+tool|composer|nuget|brew|apt(?:-get)?|dnf|yum|snap)\s+(?:--?[\w-]+\s+)*(?:install|add|require)\b/i,
		'it installs software',
	],
	[
		/(?:^|\s)\/(?:quiet|silent|verysilent|passive|qn|qb|norestart|suppressmsgboxes)\b|\bInstallAllUsers=|\bALLUSERS=|\.exe\s+\/S\b/i,
		'it runs an installer with silent-install options',
	],
	[
		/\bdism(?:\.exe)?\b[^\n]*\/(?:online|add-package|enable-feature)/i,
		'it changes Windows features (dism)',
	],
	[
		/(?:^|[\s"'\\/])(?:[\w.-]*(?:setup|installer?)[\w.-]*)\.(?:exe|msi)\b/i,
		'it runs an installer program',
	],
]
const ENCODED = /(?:^|\s)-([a-z]+)\s+['"]?([A-Za-z0-9+/=]{16,})/i
/** Whether a switch is PowerShell's `-EncodedCommand`: the name may be cut short at any letter, and `-ec` is its own spelling. */
function isEncodedSwitch(name: string): boolean {
	const lower = name.toLowerCase()
	return lower === 'ec' || 'encodedcommand'.startsWith(lower)
}
;/(?:^|\s)-e(?:nc(?:o(?:d(?:e(?:d(?:c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?)?)?)?)?)?)?\s+['"]?([A-Za-z0-9+/=]{16,})/i

/**
 * A script or `cmd` line with the characters that only break a word up taken out: the caret `cmd`
 * escapes with, PowerShell's backtick and the double quotes `cu""rl` splits a name with.
 */
function readable(text: string): string {
	return text.replace(/[\^`]/g, '').replace(/""/g, '')
}

function decodeUtf16Base64(text: string): string | undefined {
	try {
		const decoded = Buffer.from(text, 'base64').toString('utf16le')
		// UTF-16 text decoded from bytes that were not UTF-16 is full of control characters.
		for (let i = 0; i < decoded.length; i += 1) if (decoded.charCodeAt(i) < 9) return undefined
		return decoded
	} catch {
		return undefined
	}
}

/**
 * The reason a line of text (a PowerShell script, a `cmd` line, a line the lexer
 * could not read) installs software or downloads and runs something, or undefined.
 * Read as text: callers pass it only for lines they cannot read as commands, so a
 * quoted mention in a lexed bash line is never tested here.
 */
export function textInstallReason(raw: string, depth = 0): string | undefined {
	const text = readable(raw)
	const encoded = ENCODED.exec(text)
	if (
		encoded?.[1] !== undefined &&
		encoded[2] !== undefined &&
		isEncodedSwitch(encoded[1]) &&
		depth < 2
	) {
		const decoded = decodeUtf16Base64(encoded[2])
		if (decoded === undefined) return 'it runs an encoded PowerShell command that cannot be read'
		return textInstallReason(decoded, depth + 1) ?? 'it runs an encoded PowerShell command'
	}
	for (const [pattern, reason] of INSTALL_TEXT) if (pattern.test(text)) return reason
	if (/\bpip\.main\s*\(|\bpip\._internal\b|\bensurepip\.bootstrap\b|-MCPAN\b/.test(text)) {
		return 'it installs packages'
	}
	if (
		/frombase64string/i.test(text) &&
		/\b(?:iex|invoke-expression|start-process|assembly\.load)\b/i.test(text)
	) {
		return 'it decodes hidden text and runs it'
	}
	const downloaded = textRunsDownloadedReason(text)
	if (downloaded !== undefined) return downloaded
	if (DOWNLOAD_TEXT.test(text)) {
		const exes = text.replace(SYSTEM_EXE, '$1').match(EXE_TEXT) ?? []
		if (RUN_TEXT.test(text.replace(/curl\.exe|wget\.exe/gi, 'curl')) || exes.length > 0) {
			return 'it downloads a file and runs it'
		}
	}
	return undefined
}
