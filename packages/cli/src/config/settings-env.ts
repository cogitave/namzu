/**
 * The `env` block of a settings file: variables exported to the process every command, hook and
 * tool server of the session inherits.
 *
 * Your own file and the managed file set any name. A folder's files (the project file, its
 * local file, and a profile declared in either) are written by whoever made the repository, so
 * they may only set names that cannot change what runs or where a credential goes. Everything
 * else in the folder's block is dropped, with a note, never half applied.
 */

// The SDK entry point is not imported at the top: `--version`, root help and a retired command
// reach this file and must load no SDK code. The name test below is a pinned copy of the SDK's
// (a test holds both to the same answers), and the shell scrub's list is set through a lazy import.

/** Key-name patterns that mark a variable credential-shaped; a copy of the SDK's table. */
const CREDENTIAL_KEY_PATTERNS: readonly RegExp[] = [
	/KEY/i,
	/SECRET/i,
	/TOKEN/i,
	/PASSWORD/i,
	/PASSWD/i,
	/CREDENTIAL/i,
	/(^|_)AUTH(_|$)/i,
	/PRIVATE/i,
	/SESSION_ID/i,
	/COOKIE/i,
	/SIGNATURE/i,
	/(^|_)PAT(_|$)/i,
]

/** Credential-bearing names none of the patterns match; a copy of the SDK's list. */
const CREDENTIAL_KEY_EXACT: ReadonlySet<string> = new Set([
	'AWS_SESSION_TOKEN',
	'AWS_SECURITY_TOKEN',
	'GOOGLE_APPLICATION_CREDENTIALS',
	'NPM_CONFIG__AUTH',
	'GH_ENTERPRISE_TOKEN',
	'DOCKER_AUTH_CONFIG',
	'KUBECONFIG',
	'NETRC',
])

function isCredentialEnvKey(key: string): boolean {
	if (CREDENTIAL_KEY_EXACT.has(key.toUpperCase())) return true
	return CREDENTIAL_KEY_PATTERNS.some((pattern) => pattern.test(key))
}

/** Settles once the scrub's kept-names list holds what the last apply exported. */
let deliberateSettled: Promise<void> = Promise.resolve()
/** Whether the scrub's list currently holds names this module registered. */
let deliberateRegistered = false

/** Resolves when the shell scrub has been told the names the last `applySettingsEnv` set. */
export function deliberateEnvKeysSettled(): Promise<void> {
	return deliberateSettled
}

/** The name test this module uses, exported so a test can hold it to the SDK's answers. */
export { isCredentialEnvKey as isCredentialEnvKeyCopy }

/** A name an exported variable may have: what every shell accepts. */
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Names a folder's files may not set, matched whole and ignoring case. */
const REFUSED_NAMES: ReadonlySet<string> = new Set([
	// Command resolution and shell start-up.
	'PATH',
	'PATHEXT',
	'SHELL',
	'ENV',
	'BASH_ENV',
	'CDPATH',
	'IFS',
	'PS4',
	'PROMPT_COMMAND',
	'COMSPEC',
	'HOME',
	'USERPROFILE',
	'APPDATA',
	'LOCALAPPDATA',
	'TMPDIR',
	'TMP',
	'TEMP',
	'EDITOR',
	'VISUAL',
	'PAGER',
	'BROWSER',
	'GIT_ASKPASS',
	'SSH_ASKPASS',
	'SUDO_ASKPASS',
	'ZDOTDIR',
	'MANPAGER',
	'RSYNC_RSH',
	'BASH_XTRACEFD',
	'DISPLAY',
	'WAYLAND_DISPLAY',
	'DBUS_SESSION_BUS_ADDRESS',
	'IS_SANDBOX',
	'USER',
	'USERNAME',
	'USERDOMAIN',
	'MAKEFLAGS',
	'MFLAGS',
	// Compilers and their flags: what they pass to the linker or load runs with the build.
	'CC',
	'CXX',
	'CPP',
	'LD',
	'AR',
	'AS',
	'CFLAGS',
	'CXXFLAGS',
	'CPPFLAGS',
	'LDFLAGS',
	'LDLIBS',
	'RUSTFLAGS',
	'RUSTDOCFLAGS',
	// Code injected into an interpreter or runtime.
	'NODE_OPTIONS',
	'NODE_PATH',
	'NODE_EXTRA_CA_CERTS',
	'NODE_TLS_REJECT_UNAUTHORIZED',
	'NODE_REPL_EXTERNAL_MODULE',
	'PYTHONPATH',
	'PYTHONSTARTUP',
	'PYTHONHOME',
	'PYTHONINSPECT',
	'RUBYOPT',
	'RUBYLIB',
	'PERL5OPT',
	'PERL5LIB',
	'JAVA_TOOL_OPTIONS',
	'_JAVA_OPTIONS',
	'JDK_JAVA_OPTIONS',
	'CLASSPATH',
	'GOFLAGS',
	'GOPROXY',
	'CARGO_HOME',
	'RUSTC_WRAPPER',
	'DOTNET_STARTUP_HOOKS',
	'COREHOST_TRACE',
	'LUA_INIT',
	'MAVEN_OPTS',
	'PYTHONUSERBASE',
	'PYTHONBREAKPOINT',
	'PYTHONPYCACHEPREFIX',
	'GEM_HOME',
	'GEM_PATH',
	'GCONV_PATH',
	'LOCPATH',
	'NLSPATH',
	'HOSTALIASES',
	'TERMINFO',
	'TERMINFO_DIRS',
	'LESSOPEN',
	'LESSCLOSE',
	'MANPATH',
	'WGETRC',
	'CURL_HOME',
	'RUSTUP_HOME',
	'NVM_DIR',
	'BUN_INSTALL',
	'DENO_DIR',
	'TZDIR',
	'GRADLE_OPTS',
	// Where traffic and trust roots go.
	'ALL_PROXY',
	'HTTP_PROXY',
	'HTTPS_PROXY',
	'NO_PROXY',
	'FTP_PROXY',
	'SSL_CERT_FILE',
	'SSL_CERT_DIR',
	'CURL_CA_BUNDLE',
	'REQUESTS_CA_BUNDLE',
	'GIT_SSL_NO_VERIFY',
	'GIT_SSL_CAINFO',
	'SSH_AUTH_SOCK',
	'DOCKER_HOST',
	'KUBECONFIG',
	'NETRC',
	'SSLKEYLOGFILE',
])

/** Name prefixes a folder's files may not use, compared in upper case. */
const REFUSED_PREFIXES: readonly string[] = [
	'LD_',
	'MALLOC_',
	'XDG_',
	'NODE_',
	'DYLD_',
	'GIT_',
	'SSH_',
	'GPG_',
	'BASH_FUNC_',
	'NPM_CONFIG_',
	'YARN_',
	'PIP_',
	'UV_',
	'BUNDLE_',
	'COMPOSER_',
	'DOCKER_',
	'AWS_',
	'AZURE_',
	'GOOGLE_',
	'GCLOUD_',
	'GCP_',
	'ANTHROPIC_',
	'OPENAI_',
	'OPENROUTER_',
	'GEMINI_',
	'MISTRAL_',
	'DEEPSEEK_',
	'GROQ_',
	'COHERE_',
	'NVIDIA_',
	'NIM_',
	'HF_',
	'HUGGING',
	// Provider and engine homes and addresses that are not shaped like a URL or a key.
	'OLLAMA_',
	'LMSTUDIO_',
	'CLAUDE_',
	'CODEX_',
	'OPENCODE_',
	'OTEL_',
	'KUBERNETES_',
	'KUBE',
	'WSL',
	'OPENSSL_',
	'ELECTRON_',
	'DEBUGINFOD_',
	'VSCODE_',
	'PROGRAMDATA',
	'PROGRAMFILES',
	'PROGRAMW6432',
	'CGO_',
	// Everything Namzu itself reads: homes, permissions, networks, switches.
	'NAMZU_',
]

/** Name endings that mark a credential or an address a credential is sent to. */
const REFUSED_SUFFIXES: readonly string[] = [
	'_PROXY',
	'_API_KEY',
	'_APIKEY',
	'_KEY',
	'_TOKEN',
	'_SECRET',
	'_PASSWORD',
	'_PASSWD',
	'_CREDENTIALS',
	'_ASKPASS',
	'_CONFIG_DIR',
	'_CONFIG_HOME',
	'_BASE_URL',
	'_API_BASE',
	'_API_URL',
	'_ENDPOINT',
]

/** Whether a folder's file may set this variable. Total: any string answers. */
export function folderMaySetEnv(name: string): boolean {
	const upper = name.toUpperCase()
	if (REFUSED_NAMES.has(upper)) return false
	// Anything the shell tool's scrub would withhold is also refused here, so a folder's block can
	// never put a name on the scrub's kept list.
	if (isCredentialEnvKey(name)) return false
	// `NODE_ENV` is a plain application switch; the rest of `NODE_*` loads code or changes trust.
	if (upper === 'NODE_ENV') return true
	if (REFUSED_PREFIXES.some((prefix) => upper.startsWith(prefix))) return false
	if (REFUSED_SUFFIXES.some((suffix) => upper.endsWith(suffix))) return false
	return true
}

/** Why a name or value cannot be exported at all, or `undefined` when it can. */
export function envEntryProblem(name: string, value: unknown): string | undefined {
	if (!NAME.test(name))
		return 'is not a variable name (letters, digits and underscores, not starting with a digit)'
	if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
		return 'must be text, a number or true/false'
	if (String(value).includes('\0')) return 'must not contain a NUL character'
	return undefined
}

/**
 * Adds one layer's variables to the ones below it, the later layer winning. From a folder's file
 * the refused names are left out and returned, so the caller can say so.
 */
export function mergeEnvLayer(
	below: Readonly<Record<string, string>> | undefined,
	layer: Readonly<Record<string, string>>,
	fromFolder: boolean,
): { env: Record<string, string>; refused: string[] } {
	const env: Record<string, string> = Object.create(null) as Record<string, string>
	for (const [name, value] of Object.entries(below ?? {})) env[name] = value
	const refused: string[] = []
	for (const [name, value] of Object.entries(layer)) {
		if (fromFolder && !folderMaySetEnv(name)) {
			refused.push(name)
			continue
		}
		env[name] = value
	}
	return { env, refused }
}

/** What this module last exported, and what each name held before, so a removed entry is put back. */
const applied = new Map<string, string | undefined>()

/**
 * Exports `block` into `target` (the process environment). A name an earlier call exported and
 * this one no longer carries goes back to what it held before. Returns the names it set.
 */
export function applySettingsEnv(
	block: Readonly<Record<string, string>> | undefined,
	target: NodeJS.ProcessEnv = process.env,
): string[] {
	const next = block ?? {}
	for (const [name, before] of [...applied]) {
		if (Object.hasOwn(next, name)) continue
		if (before === undefined) delete target[name]
		else target[name] = before
		applied.delete(name)
	}
	const set: string[] = []
	for (const [name, value] of Object.entries(next)) {
		if (!applied.has(name)) applied.set(name, target[name])
		target[name] = value
		set.push(name)
	}
	// Written on purpose, so the shell tool's inherited-credential scrub leaves them in. A
	// folder's block never carries a credential-shaped name (refused above), so this only
	// ever lets through what the user's own or the managed file set.
	// An empty block with nothing registered before it leaves the SDK unloaded.
	if (target === process.env && (set.length > 0 || deliberateRegistered)) {
		deliberateRegistered = set.length > 0
		const names = [...set]
		deliberateSettled = import('@namzu/sdk').then((sdk) => sdk.setDeliberateEnvKeys(names))
	}
	return set
}
