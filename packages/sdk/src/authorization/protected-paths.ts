/**
 * Paths a write is always asked about, in every mode.
 *
 * A repository carries files that are not data but triggers: a git hook runs
 * on the next commit, a shell rc file on the next terminal, `.vscode/tasks.json`
 * when a folder opens, `.envrc` on the next `cd`. A model that can write them
 * does not need to run anything now; it plants code that runs later, outside
 * the turn, with the operator's own rights. So a write to one of them is a
 * question for a person, whatever the mode and whatever a rule or an earlier
 * "approve all" said. That is what a mode is, an answer given before the call
 * existed, and none of them saw this path.
 *
 * The lists name the protected directories and protected files. The project
 * directory is `.namzu`, which also holds the project's `settings.json` and
 * `settings.local.json`, and the project file is `namzu.config.json`.
 *
 * Matching is by name, on every segment of the path. `.git` anywhere above a
 * file protects it, and `.config/git` counts as one two-segment unit. Names
 * are case-folded, including the dotless `ı` and long `ſ` that fold to `i`
 * and `s`, so `.GIT` and `.gıt` on a case-insensitive file system are the
 * same directory.
 *
 * This module is supported public API (`isProtectedPath`,
 * `ProtectedPathOptions` and the name lists are exported from `@namzu/sdk`).
 * Adding an entry to a list is a minor change and removing one is a major
 * change; `docs/sdk/protected-paths.md` says why. The check reads the spelling
 * it is given: it never touches the file system, so a link in a remote
 * environment is not resolved.
 */

/** Directory names; a path with one of these as any segment is protected. */
export const PROTECTED_DIRECTORIES: readonly string[] = [
	'.git',
	'.vscode',
	'.idea',
	'.namzu',
	'.husky',
	'.cargo',
	'.devcontainer',
	'.yarn',
	'.mvn',
	// Credential homes: a key, token or kubeconfig written here is used later
	// by every command that signs in with it.
	'.ssh',
	'.aws',
	'.azure',
	'.gnupg',
	'.kube',
	'.docker',
]

/** Directory sequences; the segments must be adjacent. */
export const PROTECTED_NESTED_DIRECTORIES: readonly (readonly string[])[] = [
	['.config', 'git'],
	['.config', 'gh'],
	['.config', 'glab-cli'],
	['.config', 'gcloud'],
	// A skill, agent or command folder is read back as instructions, and a
	// skill's hooks run commands. `.agents/skills` is one of the folders Namzu
	// loads skills from, at every level from the checkout root down.
	['.agents', 'skills'],
]

/** File names; a path whose last segment is one of these is protected. */
export const PROTECTED_FILE_NAMES: readonly string[] = [
	'.gitconfig',
	'.gitmodules',
	'.bashrc',
	'.bash_profile',
	'.zshrc',
	'.zprofile',
	'.profile',
	'.zshenv',
	'.zlogin',
	'.zlogout',
	'.bash_login',
	'.bash_aliases',
	'.bash_logout',
	'.envrc',
	'.ripgreprc',
	'.mcp.json',
	'namzu.config.json',
	// The earlier name of the project's local settings, still read until a
	// session moves it into `.namzu/settings.local.json`.
	'namzu.config.local.json',
	'.npmrc',
	'.yarnrc',
	'.yarnrc.yml',
	'.pnp.cjs',
	'.pnp.loader.mjs',
	'.pnpmfile.cjs',
	'bunfig.toml',
	'.bunfig.toml',
	'.bazelrc',
	'.bazelversion',
	'.bazeliskrc',
	'.pre-commit-config.yaml',
	'lefthook.yml',
	'.lefthook.yml',
	'lefthook.yaml',
	'.lefthook.yaml',
	'gradle-wrapper.properties',
	'maven-wrapper.properties',
	'.devcontainer.json',
	'pyrightconfig.json',
	// The person's approval of a project's completion gates. A model that could
	// write it would approve its own list, so it is asked about wherever the
	// Namzu home is (a home not named `.namzu` is not covered by the folder name).
	'goal-gate-approvals.json',
	// A skill file declares hooks (shell commands run later, outside the bash
	// prompt) and the tools it pre-approves, wherever the folder it sits in is.
	'SKILL.md',
]

/**
 * Names that are protected as the first segment of a path below a working
 * root: the legacy project skills folder is `<root>/skills`, which a nested
 * `src/skills` is not. Only a spelling relative to the root can say which, so a
 * caller that has an absolute path passes the part below its root.
 */
export const PROTECTED_ROOT_DIRECTORIES: readonly string[] = ['skills']

/**
 * Folders under the project directory that hold what is authored on purpose
 * (skills, agent definitions, commands). They are excused from the protection
 * of `.namzu` only for a remote session: one whose working folder is a
 * checkout the operator is not sitting at, where authoring through the model is
 * the way the folder gets written. In a local session they are protected like
 * the rest of `.namzu`, because a skill written there is loaded by a later
 * session, which attaches its hooks and honours the tools it allows. Only the
 * first project directory in a path can be excused: a second one deeper down,
 * or any other protected name below, still protects the path.
 *
 * `worktrees` is not one of them. The checkouts of delegated work live in the
 * Namzu home (`projects/<slug>/worktrees/`), whose writes are judged by their
 * own worktree root; a project's `.namzu/worktrees` is state an earlier version
 * left there, and writing into it is asked about like the rest of `.namzu`.
 */
export const PROJECT_DIRECTORY_AUTHORED_FOLDERS: readonly string[] = [
	'skills',
	'agents',
	'commands',
]

const PROJECT_DIRECTORY = '.namzu'
const SKILL_FILE = 'skill.md'

/** Lower case, with the two letters that fold into ASCII on some file systems. */
function lower(name: string): string {
	return name.toLowerCase().replace(/ı/g, 'i').replace(/ſ/g, 's')
}

/** The six letters an 8.3 short name keeps of a long one: no dots, no spaces. */
function shortStem(name: string): string {
	return name.replace(/[^a-z0-9]/g, '').slice(0, 6)
}

// Protected names by the stem their NTFS short alias (`GIT~1` for `.git`) starts with.
const SHORT_STEMS = new Map<string, string>()
function rememberShortNames(names: readonly string[]): void {
	for (const raw of names) {
		const name = lower(raw)
		const stem = shortStem(name)
		if (stem !== '' && !SHORT_STEMS.has(stem)) SHORT_STEMS.set(stem, name)
	}
}

/**
 * A path segment as the file system names it: lower case, with the two letters
 * that fold into ASCII, a stream suffix (`:$INDEX_ALLOCATION`) dropped, the
 * trailing dots and spaces Windows ignores removed, and an 8.3 alias read as
 * the long name it stands for.
 */
function fold(name: string): string {
	let out = lower(name)
	const colon = out.indexOf(':')
	if (colon > 0) out = out.slice(0, colon)
	const trimmed = out.replace(/[. ]+$/, '')
	if (trimmed !== '') out = trimmed
	const alias = /^([a-z0-9]{1,6})~\d+$/.exec(out)
	if (alias !== null) return SHORT_STEMS.get(alias[1] as string) ?? out
	return out
}

rememberShortNames([...PROTECTED_DIRECTORIES, ...PROTECTED_FILE_NAMES])
const AUTHORED = new Set(PROJECT_DIRECTORY_AUTHORED_FOLDERS.map(fold))
const DIRECTORIES = new Set(PROTECTED_DIRECTORIES.map(fold))
const FILE_NAMES = new Set(PROTECTED_FILE_NAMES.map(fold))
const ROOT_DIRECTORIES = new Set(PROTECTED_ROOT_DIRECTORIES.map(fold))
const NESTED = PROTECTED_NESTED_DIRECTORIES.map((sequence) => sequence.map(fold))

export interface ProtectedPathOptions {
	/**
	 * The session is a remote one, so the authored folders under `.namzu` are
	 * not asked about. False (the default) for every local session.
	 */
	readonly remoteSession?: boolean
}

/**
 * Whether a write to `path` is one of the protected kinds. Pure: it reads the
 * spelling it is given, so a caller that wants a symlink's target covered
 * passes the canonical path as well.
 */
export function isProtectedPath(path: string, options: ProtectedPathOptions = {}): boolean {
	const segments = path.split(/[\\/]+/).map(fold)
	const first = segments[0]
	if (first !== undefined && ROOT_DIRECTORIES.has(first) && segments.length > 1) return true
	let excused = false
	for (let index = 0; index < segments.length; index += 1) {
		const segment = segments[index] as string
		if (!DIRECTORIES.has(segment)) continue
		if (segment === PROJECT_DIRECTORY && !excused && options.remoteSession === true) {
			const next = segments[index + 1]
			if (next !== undefined && AUTHORED.has(next)) {
				excused = true
				continue
			}
		}
		return true
	}
	for (const sequence of NESTED) {
		for (let start = 0; start + sequence.length <= segments.length; start += 1) {
			if (sequence.every((name, offset) => segments[start + offset] === name)) return true
		}
	}
	const last = segments[segments.length - 1]
	if (last === undefined || last === '' || !FILE_NAMES.has(last)) return false
	// A skill file inside an excused authored folder is the point of the excuse.
	return !(excused && last === SKILL_FILE)
}
