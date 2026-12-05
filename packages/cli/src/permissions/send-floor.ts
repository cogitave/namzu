/**
 * The send floor: a command line a model starts may not run `namzu send`.
 *
 * `namzu send <session> <words>` puts words in front of another session's model as the person's own. A
 * session's agent (or a sub-agent, or a poisoned tool result steering one) that could run it would speak
 * to another session with the person's authority. This rule refuses the command line before it runs,
 * in every permission mode, whatever any rule says: a deny from any layer wins, and this is one that no
 * layer can undo. It is the second of three layers. The first is a marker the kernel puts into the
 * environment of every process it starts for a session (`NAMZU_STARTED_BY_SESSION`, which `namzu send`
 * reads); the third is process ancestry, read by the sender and by the receiving terminal. Each covers
 * what the others miss.
 *
 * The same floor refuses `namzu mcp approve` and `namzu acp --desktop` (the operator commands that answer
 * a consent for whoever starts them), read the same way. Their own session checks (marker and process
 * ancestry) are lost by a process that detaches and clears its environment, so this reading of the line
 * is the layer that still sees it; it is a guard against a model's shell, not a sandbox.
 *
 * ## What it reads
 *
 * The line goes through the SDK's one shell reader (`lexShellCommandLine`), in the `bash` and `sh`
 * dialects, so quoting (`'se'nd`, `$'\x73end'`), the payload of `sh -c`, `bash -c` and the shells the
 * reader follows, `$(…)` bodies, subshells and background commands are seen as the commands they are.
 * On each command's words, in order:
 *
 * - the CLI is named by `namzu` (or a path to it, with `.exe`, `.cmd`, `.bat` or `.ps1`), by
 *   `@namzu/cli` (`npx @namzu/cli@latest`, `pnpm dlx @namzu/cli`), or by its entry script `bin`,
 *   `bin.js`, `bin.mjs`, `bin.cjs`, as `node packages/cli/dist/bin.js` runs it. The SDK
 *   resolves wrappers such as `env`, `setsid`, `xargs` and `find -exec`;
 * - global options are read before the first subcommand. A literal ordinary
 *   subcommand owns its remaining arguments. For `mcp` the next word selects
 *   the action, and for `acp` the desktop flag is itself the restricted action;
 * - the SDK supplies program positions for wrappers and commands selected by
 *   expansion. Eval text and alias definitions are read as shell input.
 *
 * A command that only mentions the CLI as text it prints or searches (`echo`, `printf`, `grep`, `rg`,
 * `cat`, `git`, `ls` …) is not a run of it.
 *
 * ## What it cannot see through
 *
 * It is a reader of the line, not an interpreter. A line the reader cannot account for (an opaque
 * construct, `eval`, a shell reading a script or standard input, an interpreter such as `python -c`, an
 * `xargs`-style runner) is refused when its text holds the CLI and a `send` word in that order. Past
 * that it does not see: a program or script whose contents the line does not hold (`sh ./run.sh` when
 * the file says `namzu send`, written by an earlier call), a copy or a link of the CLI made by an
 * earlier call, an interpreter that assembles the name at runtime (`node -e "…'na'+'mzu'…"`), and any
 * tool whose argument is not a command line. A line that writes a file, links the CLI, or sets a
 * variable a program runs (`PAGER='namzu send' git log`) and then runs a program other than a plain text or file tool is read as a whole
 * (a wrapper, a hook, a startup file, text written in pieces). Encoded text a shell is fed (`base64 -d | sh`) and a script an earlier call wrote are not seen. Those are stopped by
 * the marker and by process ancestry, not by this rule, and a process that hides both is the residual
 * the account boundary holds (`docs/cli/peer-messaging.md`).
 */

import {
	type AuthorizationPredicateCall,
	type AuthorizationRule,
	type ShellCommand,
	type ShellDialect,
	type ShellLexResult,
	type ShellWord,
	builtinCommandArguments,
	commandArgumentOf,
	lexShellCommandLine,
	nestedShellCommand,
	programPositions,
} from '@namzu/sdk'

/** Why the rule refused, in one plain sentence a model can act on. */
export const SEND_FLOOR_REASON =
	'a command line a session runs may not run `namzu send`: a message to another session must come from a person at their own terminal, not from a tool or an agent. It holds in every permission mode, so rewording the command will not help'

/** Why the rule refused an operator command (`mcp approve`, `acp --desktop`), in one plain sentence. */
export const OPERATOR_FLOOR_REASON =
	"a command line a session runs may not run `namzu mcp approve` or `namzu acp --desktop`: approving a tool server or answering a consent is a person's answer at their own terminal, not a tool's. It holds in every permission mode, so rewording the command will not help"

const UNREAD_COMMAND_REASON =
	'the authorization gate cannot verify a command hidden in text passed to a shell or runner'

const CLI_EXTENSIONS = /\.(?:exe|cmd|bat|ps1)$/
const CLI_ENTRY = /^bin(?:\.[cm]?[jt]s)?$/

/** Programs that print, search or list text: a CLI name among their words is an argument, not a run. */
const TEXT_ONLY_HEADS = new Set([
	'echo',
	'printf',
	'grep',
	'egrep',
	'fgrep',
	'rg',
	'ag',
	'cat',
	'head',
	'tail',
	'wc',
	'diff',
	'which',
	'type',
	'man',
	'ls',
	'git',
	// Programs that move, make or remove files by name: a name that spells the CLI is a file, not a run.
	'cp',
	'mv',
	'rm',
	'touch',
	'mkdir',
	'rmdir',
	'stat',
	'realpath',
	'basename',
	'dirname',
])

/** Shells and runners that execute text the reader may not hold. */
const JS_RUNNERS = new Set([
	'node',
	'nodejs',
	'npx',
	'pnpx',
	'npm',
	'pnpm',
	'yarn',
	'bun',
	'bunx',
	'deno',
	'tsx',
	'ts-node',
])

const UNREAD_RUNNERS =
	/^(?:sh|bash|dash|zsh|ksh|ash|mksh|busybox|fish|csh|tcsh|pwsh|powershell|cmd|wsl|python[0-9.]*|pypy[0-9.]*|node|nodejs|deno|bun|perl[0-9.]*|ruby|php[0-9.]*|lua[0-9.]*|osascript|awk|gawk|mawk|nawk|sed|gsed|tclsh|expect|eval|source|\.|xargs|parallel|watch|su|runuser|ssh|script|flock|at|batch|crontab|trap)$/

/** Programs that run a recipe, script or package script some other file or text holds. */
const RECIPE_RUNNERS =
	/^(?:make|gmake|bmake|pmake|just|rake|ninja|samu|cmake|invoke|doit|scons|bazel|bazelisk|gradle|gradlew|mvn|mvnw|ant|cargo|npm|pnpm|yarn|corepack)$/

/** Filters that read text and print text; none of them runs a file or a word it is handed. */
const PURE_FILTERS = new Set([
	'sort',
	'uniq',
	'cut',
	'tac',
	'rev',
	'nl',
	'comm',
	'column',
	'fold',
	'expand',
	'unexpand',
	'paste',
	'jq',
])

/** Programs that only print, write or move text and files, never run what they are handed. */
const BENIGN_HEADS = new Set([
	...TEXT_ONLY_HEADS,
	'tee',
	'chmod',
	'chown',
	'cd',
	'pushd',
	'popd',
	'true',
	'false',
	':',
	'pwd',
	'test',
	'[',
	'[[',
	'sleep',
	'export',
	'unset',
	'set',
	'wait',
	'date',
	'id',
	'whoami',
	'ln',
	'link',
	'install',
	'hash',
	'command',
	'type',
	'mktemp',
])

/** The CLI named anywhere in text, then `send` after it. For a line the reader cannot account for. */
/** Programs that turn text into other text: what they feed a shell or a file is not what the line spells. */
const TRANSFORM_HEADS = new Set([
	'sed',
	'gsed',
	'awk',
	'gawk',
	'mawk',
	'nawk',
	'rev',
	'tr',
	'perl',
	'python',
	'python3',
	'ruby',
	'node',
	'nodejs',
	'php',
	'lua',
	'cut',
	'paste',
	'tac',
	'fold',
	'od',
	'iconv',
	'envsubst',
	'm4',
	'jq',
	'column',
	'expand',
	'unexpand',
	'sort',
	'uniq',
	'split',
	'csplit',
])
/** Programs that decode text: a shell reading their output runs what the line never spells. */
const DECODER_HEADS = new Set([
	'base64',
	'base32',
	'basenc',
	'xxd',
	'uudecode',
	'openssl',
	'gzip',
	'gunzip',
	'zcat',
	'bzcat',
	'bunzip2',
	'xzcat',
	'unxz',
	'zstdcat',
	'unzstd',
])
const ENCODED_SHELL =
	/\b(?:pwsh|powershell)(?:\.exe)?\b[^\n]*\s-e(?:c|nc(?:odedcommand)?)?\s+[a-z0-9+/=]{8,}/i

const CLI_THEN_OPERATOR =
	/(?:^|[^a-z0-9_.-])(?:namzu(?:\.(?:exe|cmd|bat|ps1))?|@namzu\/cli(?:@[a-z0-9._-]+)?|bin\.[cm]?js)(?![a-z0-9_-])[\s\S]{0,400}?(?:(?:^|[^a-z0-9_.-])mcp(?![a-z0-9_-])[\s\S]{0,400}?(?:^|[^a-z0-9_.-])approve(?![a-z0-9_-])|(?:^|[^a-z0-9_.-])acp(?![a-z0-9_-])[\s\S]{0,400}?(?:^|\s)--desktop(?![a-z0-9_-]))/

const CLI_THEN_SEND =
	/(?:^|[^a-z0-9_.-])(?:namzu(?:\.(?:exe|cmd|bat|ps1))?|@namzu\/cli(?:@[a-z0-9._-]+)?|bin\.[cm]?js)(?![a-z0-9_-])[\s\S]{0,400}?(?:^|[^a-z0-9_.-])send(?![a-z0-9_-])/

function lower(text: string): string {
	return text.toLowerCase()
}

/** The last path segment, lower-cased, without a Windows launcher extension. */
function commandName(value: string): string {
	const cut = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
	return lower(cut < 0 ? value : value.slice(cut + 1)).replace(CLI_EXTENSIONS, '')
}

function namesCli(value: string): boolean {
	const name = commandName(value)
	return name === 'namzu' || lower(value).includes('@namzu/cli') || CLI_ENTRY.test(name)
}

// Root options that consume a following argv word. Optional ones leave a
// following flag in place. The mcp verb itself is passed through verbatim.
const ROOT_VALUES = new Set([
	'-f',
	'--format',
	'--profile',
	'--log-format',
	'--settings',
	'--debug-file',
	'-n',
	'--name',
	'--model',
	'--provider',
	'--account',
	'--permission-mode',
	'--allowed-tools',
	'--disallowed-tools',
	'--fallback-model',
	'--add-dir',
	'--plugin-dir',
	'--mcp-config',
	'--output-schema',
	'--max-output-tokens',
	'--effort',
	'--append-system-prompt',
	'--system-prompt',
	'--output-format',
	'--input-format',
	'--max-budget-usd',
	'--message',
	'--tools',
])
// Root options that take no value. A root option in neither set is one the
// reader does not know: it might take a value, and so hide the subcommand
// behind it, so the line is refused rather than guessed (a test holds both
// sets to the options `cli.ts` declares).
const ROOT_BOOLEANS = new Set([
	'-q',
	'--quiet',
	'-v',
	'--verbose',
	'--debug',
	'-p',
	'--print',
	'-c',
	'--continue',
	'-V',
	'--version',
	'-h',
	'--help',
	'--dangerously-skip-permissions',
	'--allow-dangerously-skip-permissions',
	'--no-done-gate',
	'--fast',
	'--bare',
	'--teams',
	'--strict-mcp-config',
])
export const ROOT_FLAG_SETS = { values: ROOT_VALUES, booleans: ROOT_BOOLEANS } as const
const ROOT_OPTIONAL_VALUES = new Set(['-w', '--worktree', '-r', '--resume', '--from-pr'])
const DYNAMIC_COMMAND = 'its program or subcommand is selected at runtime'

/** The operation words a runtime-chosen program must not be handed: `send`, `mcp approve`, `acp --desktop`. */
function handsGuardedVerb(rest: readonly ShellWord[]): boolean {
	return rest.some((word, index) => {
		if (word.expands) return false
		const value = lower(word.value)
		if (value === 'send') return true
		const after = rest[index + 1]
		if (value === 'mcp') return !after || after.expands || lower(after.value) === 'approve'
		if (value === 'acp')
			return rest
				.slice(index + 1)
				.some((arg) => arg.expands || /^--desktop(?:=|$)/.test(lower(arg.value)))
		return false
	})
}

/** A word that forwards the caller's own arguments (`"$@"`, `"${ARGS[@]}"`). */
const FORWARDED = /^"?\$(?:@|\{@\}|\{[A-Za-z_]+\[@\]\})"?$/

/**
 * A program word that expands (`~/bin/uv`, `$PYTHON`, `"$HOME/.cargo/bin/x"`) is refused only when what
 * follows it could name a guarded verb: a literal one, or a second word that expands where the
 * subcommand goes. `$(ssh-agent -s)` alone is text another tool prints, not the CLI. A bare variable
 * with nothing after it is a command chosen wholly at runtime. The runtime marker and ancestry check
 * in `send` is the boundary for a send the text cannot show.
 */
function dynamicProgram(words: readonly ShellWord[], at: number): string | null {
	const word = words[at]
	if (!word?.expands || (at > 0 && FORWARDED.test(word.value))) return null
	if (/namzu/i.test(word.value) && handsGuardedVerb(words.slice(at + 1))) return DYNAMIC_COMMAND
	const rest = words.slice(at + 1)
	if (rest.length === 0) {
		// A path (`~/.local/bin/hello`, `"$HOME/x/y"`), a substitution (`$(ssh-agent -s)`) or a file sourced.
		const named = /namzu/i.test(word.value)
		const placed = /^(?:\$\(|`)/.test(word.value) || /[\\/]/.test(word.value)
		const sourced = ['source', '.'].includes(words[0]?.value ?? '') && at > 0
		return !named && (placed || sourced) ? null : DYNAMIC_COMMAND
	}
	if (handsGuardedVerb(rest)) return DYNAMIC_COMMAND
	const subcommand = rest.find((arg) => !arg.value.startsWith('-'))
	// `"$CLI" "$@"`: a wrapper forwarding what it was called with; the runtime check is its boundary.
	if (subcommand && FORWARDED.test(subcommand.value)) return null
	return subcommand?.expands ? DYNAMIC_COMMAND : null
}

/**
 * A shell builtin that clears the session marker in the shell itself: `exec -c` starts the program with an
 * empty environment, `unset NAMZU_STARTED_BY_SESSION` and `export -n` drop it. Past one the process carries no
 * marker, and once the tool shell exits it has no marked ancestor either, so the runtime check cannot see it.
 */
function clearsMarker(words: readonly ShellWord[]): boolean {
	return words.some((word, index) => {
		if (word.expands) return false
		const name = commandName(word.value)
		const after = words.slice(index + 1)
		if (name === 'exec')
			return after.some((arg) => !arg.expands && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg.value))
		if (name === 'unset' || (name === 'export' && after.some((arg) => arg.value === '-n')))
			return after.some((arg) => /^NAMZU_/i.test(arg.value))
		return false
	})
}

/** Whether the command clears the environment (`env -i`, `env -u`) or leaves the session's process tree (`setsid`). */
function escapesSession(words: readonly ShellWord[]): boolean {
	return words.some((word, index) => {
		if (word.expands) return false
		const name = commandName(word.value)
		if (name === 'setsid') return index === 0 || !words[index - 1]?.value.startsWith('-')
		if (name !== 'env') return false
		return words
			.slice(index + 1)
			.some(
				(arg) =>
					!arg.expands &&
					/^(?:-[a-zA-Z]*[iu]|-|--ignore-environment|--unset(?:=.*)?)$/.test(arg.value),
			)
	})
}

/**
 * Programs that start the rest of their words somewhere the session's process tree and marker do not
 * reach (a login, a multiplexer server, a job daemon, a recorded terminal). Words that expand after
 * them are not left to the runtime check; a plain literal command stays allowed.
 */
const UNSEEN_LAUNCHERS = new Set(['su', 'tmux', 'screen', 'systemd-run', 'at', 'batch', 'script'])
function launchesUnseenCommand(
	headName: string,
	words: readonly ShellWord[],
	command: ShellCommand,
): boolean {
	// `at now <<< "$JOB"`, `at now < job.txt`: the job text arrives on stdin.
	if (
		(headName === 'at' || headName === 'batch') &&
		command.redirections.some((r) => r.operator.startsWith('<'))
	)
		return true
	if (UNSEEN_LAUNCHERS.has(headName)) return words.slice(1).some((word) => word.expands)
	if (headName === 'ssh') {
		// `ssh "$HOST" ls` names a host; a remote command that expands is chosen at runtime.
		const host = words.findIndex((word, index) => index > 0 && !word.value.startsWith('-'))
		if (host < 0) return false
		// A command run on another machine is another process tree; only a loopback or runtime-chosen host
		// puts it back on this one (`ssh localhost "$CMD"`).
		const target = words[host] as ShellWord
		const here =
			target.expands || /^(?:[^@]*@)?(?:localhost|127\.|0\.0\.0\.0|\[?::1\]?$)/i.test(target.value)
		return here && words.slice(host + 1).some((word) => word.expands)
	}
	return false
}

/**
 * `bash ~/scripts/x.sh`, `bash "$f" arg`: a shell whose first word that expands is a script to run, with
 * no `-c` option before or after it that could make it the command text.
 */
function runsScriptOperand(words: readonly ShellWord[]): boolean {
	const head = words[0]
	if (!head || head.expands || !/^(?:sh|bash|dash|zsh|ksh|ash)$/.test(commandName(head.value)))
		return false
	const at = words.findIndex((word, index) => index > 0 && word.expands)
	if (at < 0) return false
	const clustered = (word: ShellWord) =>
		/^-[a-zA-Z]*c/.test(word.value) || word.value === '--command'
	const before = words.slice(1, at)
	const after = words.slice(at + 1)
	if (before.some((word) => word.expands || clustered(word) || word.value === '--')) return false
	if (after.some(clustered) || handsGuardedVerb(after)) return false
	return !/namzu/i.test(words[at]?.value ?? '')
}

function cliArguments(words: readonly ShellWord[], extraArguments = false): string | null {
	for (let index = 0; index < words.length; index++) {
		const word = words[index]
		if (!word) continue
		if (word.expands) return DYNAMIC_COMMAND
		const value = lower(word.value)
		if (value === '--') continue
		if (value === 'send') return 'it runs `namzu send`'
		if (value === 'mcp') {
			const verb = words[index + 1]
			if (verb?.expands || (!verb && extraArguments)) return DYNAMIC_COMMAND
			return lower(verb?.value ?? '') === 'approve' ? 'it runs `namzu mcp approve`' : null
		}
		if (value === 'acp') {
			for (const argument of words.slice(index + 1)) {
				if (argument.expands) return DYNAMIC_COMMAND
				if (/^--desktop(?:=|$)/.test(lower(argument.value))) return 'it runs `namzu acp --desktop`'
			}
			return extraArguments ? DYNAMIC_COMMAND : null
		}
		if (!value.startsWith('-')) return null
		const next = words[index + 1]
		// Commander accepts clustered short flags. The first value-taking short
		// flag owns the rest of the cluster, or the next argv word.
		// Commander reads flags case-sensitively, so a flag is read as written: `-C` is not `-c`.
		const written = word.value
		const flags = written.startsWith('--')
			? [written.split('=')[0] ?? written]
			: [...written.slice(1)].map((flag) => `-${flag}`)
		if (
			flags.some(
				(flag) =>
					!ROOT_VALUES.has(flag) && !ROOT_OPTIONAL_VALUES.has(flag) && !ROOT_BOOLEANS.has(flag),
			)
		)
			return DYNAMIC_COMMAND
		const valueIndex = flags.findIndex(
			(flag) => ROOT_VALUES.has(flag) || ROOT_OPTIONAL_VALUES.has(flag),
		)
		const flag = flags[valueIndex]
		if (
			flag !== undefined &&
			!(written.startsWith('--') && written.includes('=')) &&
			valueIndex === flags.length - 1 &&
			(ROOT_VALUES.has(flag) || !next?.value.startsWith('-'))
		) {
			if (next?.expands) return DYNAMIC_COMMAND
			index++
		}
	}
	return extraArguments ? DYNAMIC_COMMAND : null
}

function evalText(source: string, dialect: 'sh' | 'bash', depth: number): string | null {
	if (depth >= 8) return DYNAMIC_COMMAND
	const reading = lexShellCommandLine(source, { dialect })
	for (const nested of reading.commands) {
		const found = runsSend(nested, dialect, depth + 1)
		if (found) return found
	}
	return reading.opaque && unreadOperation(source) ? DYNAMIC_COMMAND : null
}

const XARGS_VALUES = new Set([
	'-a',
	'-d',
	'-E',
	'-e',
	'-L',
	'-l',
	'-n',
	'-P',
	'-s',
	'--arg-file',
	'--delimiter',
	'--eof',
	'--max-lines',
	'--max-args',
	'--max-procs',
	'--max-chars',
])
function replacementIn(words: readonly ShellWord[]): string | undefined {
	for (let index = 0; index < words.length; index++) {
		const value = words[index]?.value
		if (!value || !value.startsWith('-') || value === '--') return undefined
		if (value === '-I') return words[index + 1]?.value
		if (value === '-i' || value === '--replace') return '{}'
		if (value.startsWith('-I') || value.startsWith('-i')) return value.slice(2)
		if (value.startsWith('--replace=')) return value.slice('--replace='.length)
		if (XARGS_VALUES.has(value)) index++
	}
	return undefined
}

const SHELLS = /^(?:sh|bash|dash|zsh|ksh|ash)$/

/**
 * `xargs -n1 bash -n`, `find . -exec sh -c "wc -l {}" \;`: a shell fed by `xargs` or `find` that either only
 * checks syntax (`-n`) or runs literal text that names no person-only command and does not begin with the
 * placeholder. Nothing on the line expands, so no verb arrives from a variable.
 */
function runsOnlyLiteralShellText(words: readonly ShellWord[]): boolean {
	if (words.some((word) => word.expands || namesCli(word.value))) return false
	const fed = words.some((word) => /^(?:xargs|find)$/.test(commandName(word.value)))
	const at = words.findIndex((word, index) => index > 0 && SHELLS.test(commandName(word.value)))
	if (!fed || at < 0) return false
	const rest = words.slice(at + 1)
	if (
		rest.some((word) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(word.value)) &&
		!rest.some((word) => /^-[a-zA-Z]*c/.test(word.value))
	)
		return !rest.some((word) => handsGuardedVerb([word]))
	const c = rest.findIndex((word) => word.value === '-c')
	const text = rest[c + 1]?.value
	if (c < 0 || text === undefined) return false
	const placeholder = replacementIn(words) ?? '{}'
	if (text.trimStart().startsWith(placeholder)) return false
	return !/namzu|bin\.[cm]?[jt]s|\bsend\b|\bapprove\b|\bacp\b|\beval\b|\bsh\b|\bbash\b/i.test(text)
}

/** Why the parsed program and its arguments can run a person-only command. */
function runsSend(
	command: ShellCommand,
	dialect: 'sh' | 'bash',
	depth = 0,
	lineSetsArguments = true,
): string | null {
	const words = command.words.slice(command.assignments)
	const head = words[0]
	if (!head) return null
	// `exec -c "$(command -v namzu)" ...`: the marker is gone before the program starts, so the text is all
	// there is. A literal verb is refused further down; a program left to runtime is refused here.
	if (
		words.some(
			(word, index) => commandName(word.value) === 'unset' || commandName(word.value) === 'export',
		) &&
		clearsMarker(words)
	)
		return 'it clears the session marker'
	if (clearsMarker(words)) {
		const program = words.find(
			(word, index) => index > 0 && !word.value.startsWith('-') && !/^NAMZU_/i.test(word.value),
		)
		if (words.some((word) => word.expands) || (program && namesCli(program.value)))
			return 'it clears the session marker before it runs a program'
	}
	if (runsOnlyLiteralShellText(words)) return null
	// `"$@"` forwarding what a function was called with (`run() { "$@"; }; run pnpm test`): the marker and the
	// ancestry still stand, so the runtime check is the boundary, unless the line sets the arguments itself.
	if (
		head.expands &&
		FORWARDED.test(head.value) &&
		!lineSetsArguments &&
		!handsGuardedVerb(words.slice(1)) &&
		!words.slice(1).some((word) => word.expands)
	)
		return null
	if (head.expands) {
		const dynamic = dynamicProgram(words, 0)
		if (dynamic) return dynamic
	}
	const headName = head.expands ? '' : commandName(head.value)
	if (TEXT_ONLY_HEADS.has(headName)) return null

	const positions = programPositions(command, dialect)
	const escapes = escapesSession(words)
	const feeds = words.some((word) => !word.expands && commandName(word.value) === 'xargs')
	if (launchesUnseenCommand(headName, words, command)) return DYNAMIC_COMMAND
	if (escapes) {
		const from = words.findIndex(
			(word) => !word.expands && /^(?:env|setsid)$/.test(commandName(word.value)),
		)
		if (
			words
				.slice(from + 1)
				.some((word) => word.expands && !word.value.startsWith('-') && !word.value.includes('='))
		)
			return DYNAMIC_COMMAND
	}
	for (const { word } of positions) {
		if (!word?.expands) continue
		// `env -i HOME=$HOME make`: an assignment's value is text, not the program.
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word.value)) continue
		// Past `env -i` or `setsid` the session marker and the process ancestry are gone, and under
		// `xargs` the verb arrives on stdin: a program that expands cannot be left to the runtime check.
		if (escapes || feeds) return DYNAMIC_COMMAND
		const at = words.findIndex((own) => own === word || own.text === word.text)
		// A program word the reader found inside a nested string cannot be placed among these words.
		const dynamic = at < 0 ? DYNAMIC_COMMAND : dynamicProgram(words, at)
		if (dynamic) return dynamic
	}
	const nested = nestedShellCommand(words)
	if (
		nested &&
		'opaque' in nested &&
		(nested.opaque === 'nested shell option' ||
			nested.opaque === 'nested shell command is expanded at runtime') &&
		!runsScriptOperand(words)
	)
		return DYNAMIC_COMMAND
	if (
		positions.some(
			({ unknown }) => unknown?.startsWith('find substitutes') || unknown?.startsWith("find's own"),
		)
	)
		return DYNAMIC_COMMAND
	if (headName === 'eval') {
		return evalText(
			words
				.slice(1)
				.map((word) => word.value)
				.join(' '),
			dialect,
			depth,
		)
	}
	if (headName === 'alias') {
		for (const word of words.slice(1)) {
			const equals = word.value.indexOf('=')
			if (equals < 0) continue
			if (word.expands) return DYNAMIC_COMMAND
			const source = word.value.slice(equals + 1)
			const found = evalText(source, dialect, depth)
			if (found) return found
			for (const nested of lexShellCommandLine(source, { dialect }).commands) {
				const program = nested.words.findIndex((arg) => !arg.expands && namesCli(arg.value))
				if (program >= 0 && cliArguments(nested.words.slice(program + 1), true))
					return 'it aliases the CLI with a command left to the caller'
			}
		}
		return null
	}

	const named = (word: ShellWord) =>
		!word.expands && !word.value.includes('=') && namesCli(word.value)
	const parsedProgram = positions.find(({ word }) => word && words.includes(word))?.word
	const runner = words.findIndex((word) => !word.expands && commandName(word.value) === 'xargs')
	if (parsedProgram && named(parsedProgram)) {
		const index = words.indexOf(parsedProgram)
		if (runner < 0 || runner > index) return cliArguments(words.slice(index + 1))
	}

	const replacement = runner >= 0 ? replacementIn(words.slice(runner + 1)) : undefined
	if (replacement && parsedProgram?.value.includes(replacement)) return DYNAMIC_COMMAND
	if (runner >= 0 && positions.some(({ unknown }) => unknown?.includes('built from its input'))) {
		// xargs can replace the program or hand a shell a command from its input.
		return DYNAMIC_COMMAND
	}

	const direct = positions
		.map(({ word }) => (word && named(word) ? words.indexOf(word) : -1))
		.filter((index) => index >= 0)
	const unknownProgram = positions.some(({ unknown }) => unknown !== undefined)
	const runtime = positions
		.map(({ word }) => word)
		.find((word) => word && JS_RUNNERS.has(commandName(word.value)))
	const candidates =
		direct.length > 0 ? direct : [unknownProgram || runtime ? words.findIndex(named) : -1]
	if (candidates[0] === -1) {
		if (runtime) {
			const entry = words.findIndex(
				(word, index) =>
					index > words.indexOf(runtime) && word.expands && !word.value.startsWith('-'),
			)
			if (entry >= 0 && cliArguments(words.slice(entry + 1))) return DYNAMIC_COMMAND
		}
		if (positions.some(({ unknown }) => unknown !== undefined)) {
			for (const [index, word] of words.entries()) {
				if (
					word.expands &&
					!word.value.includes('=') &&
					(index === words.length - 1 || cliArguments(words.slice(index + 1))) &&
					dynamicProgram(words, index)
				)
					return DYNAMIC_COMMAND
			}
		}
		return null
	}
	const substitute = replacement ?? (headName === 'find' ? '{}' : undefined)
	for (const cli of candidates) {
		const end =
			headName === 'find'
				? words.findIndex(
						(word, index) =>
							index > cli && !word.expands && (word.value === ';' || word.value === '+'),
					)
				: -1
		const args = words
			.slice(cli + 1, end < 0 ? undefined : end)
			.map((word) =>
				substitute && word.value.includes(substitute) ? { ...word, expands: true } : word,
			)
		const found = cliArguments(args, runner >= 0)
		if (found) return found
	}
	return null
}

/** Programs that print or search text, yet can run a command a word hands them (`git -c alias.x='!…'`, `man -P`). */
const TEXT_HEADS_THAT_RUN = new Set(['git', 'man', 'rg', 'ag'])
/** Debuggers run the program they are given with arguments set in any order (`gdb -ex 'run send a b' namzu`). */
const DEBUGGERS = new Set(['gdb', 'cgdb', 'lldb', 'rr', 'ddd', 'gdbserver'])
/** Options whose next word is prose (a message), not a command. */
const PROSE_OPTION = /^-[a-z]*m$|^-[SG]$|^--(?:message|grep|author|body|title|notes?|comment)$/i
/** The same options with their text glued on (`--grep=namzu send`, `-Snamzu send`). */
const PROSE_GLUED = /^--(?:message|grep|author|body|title|notes?|comment)=|^-[SG]./i
/** Options of `rg` and `ag` that run a program; every other word of theirs is a pattern or a path. */
const SEARCH_RUNS = /^--(?:pre|hostname-bin|pager)(?:=|$)/i

/**
 * Whether a command that is not itself the CLI hands a program words that spell a run of it: the CLI's
 * name, then `send`, `mcp approve` or `acp --desktop` after it, in the words or inside one quoted word
 * (`su -c "namzu send …"`, `flock f -c '…'`, `strace namzu send …`, `env -S"namzu send"`,
 * `npx -p @namzu/cli namzu send`). The reader does not know every program that runs its arguments as a
 * command, and one it does not know is read here by what it is handed.
 */
function argumentsRunOperation(
	words: readonly ShellWord[],
	prose: boolean,
	anyOrder = false,
): string | null {
	const tokens: string[] = []
	for (const [index, word] of words.entries()) {
		const previous = words[index - 1]?.value
		// Only `git` and `man` have messages among their words; for any other program every word counts.
		if (prose && previous !== undefined && PROSE_OPTION.test(previous)) continue
		if (prose && (/^-m./.test(word.value) || PROSE_GLUED.test(word.value))) continue
		for (const part of lower(word.value).split(/[\s;&|()<>`"'$!={}:,#]+/)) {
			if (part === '') continue
			// `corepack pnpm dlx @namzu/cli send`: the package named instead of the binary.
			tokens.push(part.includes('@namzu/cli') ? 'namzu' : part)
			// A short option with its argument glued on: `-snamzu` is `-s namzu`, `-iSnamzu` is `-i -S namzu`.
			if (part.startsWith('-') && part.includes('namzu'))
				tokens.push(part.slice(part.indexOf('namzu')))
		}
	}
	const at = tokens.findIndex((token) => commandName(token) === 'namzu')
	if (at < 0) return null
	const after = anyOrder ? tokens : tokens.slice(at + 1)
	if (after.includes('send')) return 'it hands a program the words `namzu send`'
	const mcp = after.indexOf('mcp')
	if (mcp >= 0 && after.slice(mcp + 1).includes('approve'))
		return 'it hands a program the words `namzu mcp approve`'
	const acp = after.indexOf('acp')
	if (acp >= 0 && after.slice(acp + 1).includes('--desktop'))
		return 'it hands a program the words `namzu acp --desktop`'
	return null
}

/**
 * The words of a search or a forge command that can name a program. `rg` and `ag` run one only through
 * `--pre` and its kin; every other word is a pattern or a path (`rg -n "namzu send" docs`).
 */
function handedWords(head: string, words: readonly ShellWord[]): readonly ShellWord[] {
	if (head !== 'rg' && head !== 'ag') return words
	return words.filter(
		(word, index) =>
			SEARCH_RUNS.test(word.value) || SEARCH_RUNS.test(words[index - 1]?.value ?? ''),
	)
}

/**
 * A wrapper whose program is a plain text tool (`xargs grep -l "namzu send"`, `timeout 5 grep …`): its
 * words are that tool's pattern and paths. Any program the reader cannot place keeps the line unread.
 */
function handsOnlyText(command: ShellCommand, dialect: 'sh' | 'bash'): boolean {
	const positions = programPositions(command, dialect)
	return (
		positions.length > 0 &&
		positions.every(
			({ word, unknown }) =>
				unknown === undefined &&
				word !== undefined &&
				!word.expands &&
				TEXT_ONLY_HEADS.has(commandName(word.value)) &&
				!TEXT_HEADS_THAT_RUN.has(commandName(word.value)),
		)
	)
}

/** Whether a command runs text the reader did not read as commands. */
function runsUnreadText(
	command: ShellCommand,
	dialect: 'sh' | 'bash',
	written: ReadonlySet<string>,
): boolean {
	const words = command.words.slice(command.assignments)
	// The line wrote a file and then runs a program that is not a plain text or file tool: what the file
	// holds may be what runs (a wrapper, a pager, a hook, a startup file). git, man and ripgrep run a
	// program by what they are handed, and git runs hooks from the places a line can write to.
	if (written.size > 0 && words[0] && !words[0].expands && !namesCliItself(words[0])) {
		const name = commandName(words[0].value)
		const filter =
			PURE_FILTERS.has(name) &&
			!words.some((word) => /^--(?:compress-program|files0-from|pre)/.test(word.value))
		const interpreter =
			INTERPRETER_HEADS.test(name) &&
			!readsProgramFromStdin(command) &&
			!command.redirections.some((r) => r.operator.startsWith('<'))
		if (interpreter) {
			// `echo x > f && node build.js`: an interpreter runs what a written file holds only when a
			// word it is handed names that file; literal code and an unrelated script are what they say.
			const handed = command.words.some((word) =>
				lower(word.value)
					.split(/[=/:\s,'"()]+/)
					.some((part) => part !== '' && written.has(part)),
			)
			if (handed) return true
			// Nothing a written file holds reaches it; the code it is handed is read by `inlineCodeBuildsCommand`.
			return false
		}
		if (!BENIGN_HEADS.has(name) && !filter) return true
		if (TEXT_HEADS_THAT_RUN.has(name)) {
			const handed = command.words.some((word) =>
				lower(word.value)
					.split(/[=/:\s,]+/)
					.some((part) => part !== '' && written.has(part)),
			)
			const hooks = [...written].some((entry) =>
				/^path:.*(?:\.git\/|\.husky|\.gitconfig|\.gitattributes)/.test(entry),
			)
			if (handed || hooks) return true
		}
	}
	const [head, script, subcommand, action] = words
	// A literal Node entry script receives the peer command as argv.
	if (
		command.assignments === 0 &&
		head &&
		!head.expands &&
		/^(?:node|nodejs)$/.test(commandName(head.value)) &&
		script &&
		!script.expands &&
		!script.value.startsWith('-') &&
		CLI_ENTRY.test(commandName(script.value)) &&
		subcommand?.value === 'peers' &&
		!subcommand.expands &&
		action?.value === 'send' &&
		!action.expands
	)
		return false
	const nested = nestedShellCommand(words)
	if (nested !== null && 'payload' in nested) return false
	// A program run by path, a recipe runner, or a file this same line wrote: what it runs is text the line wrote.
	const own = words[0]
	if (own && !own.expands && !namesCliItself(own)) {
		const name = commandName(own.value)
		if (
			own.value.includes('/') ||
			own.value.includes('\\') ||
			RECIPE_RUNNERS.test(name) ||
			written.has(name)
		)
			return true
	}
	const positions = programPositions(command, dialect)
	return positions.some(
		({ word, unknown }) =>
			unknown !== undefined || (word !== undefined && UNREAD_RUNNERS.test(commandName(word.value))),
	)
}

/** The base names of the files a line's own commands write: a redirection target, a `tee` word, the last word of a copy. */
function writtenNames(commands: readonly ShellCommand[]): Set<string> {
	const names = new Set<string>()
	const add = (word: ShellWord | undefined) => {
		if (word && word.value !== '' && !word.value.startsWith('-')) {
			names.add(commandName(word.value))
			// The path kept whole, for the hook and startup-file reading in `runsUnreadText`.
			names.add(`path:${lower(word.value)}`)
		}
	}
	for (const command of commands) {
		for (const redirection of command.redirections) {
			if (/^(?:&?>>?|>\||<>)$/.test(redirection.operator)) add(redirection.target)
		}
		const own = command.words.slice(command.assignments)
		const head = own[0] ? commandName(own[0].value) : ''
		if (head === 'tee') for (const word of own.slice(1)) add(word)
		if (['cp', 'mv', 'ln', 'install', 'link'].includes(head)) add(own[own.length - 1])
		if (head === 'dd')
			for (const word of own.slice(1))
				if (word.value.startsWith('of=')) add({ ...word, value: word.value.slice(3) })
	}
	return names
}

/**
 * Whether the text a line writes or pipes is made by a program (a decoder, an editor, a format, an
 * escape, a variable) so that what runs afterwards is not what the line spells. Only read when the line
 * also runs something the reader cannot account for.
 */
function obscuredText(
	commands: readonly ShellCommand[],
	written: ReadonlySet<string>,
): string | null {
	const why = 'it runs text that a decoder, an editor, an escape or a variable builds'
	// A shell or interpreter that reads its program from standard input: a pipe feeds it.
	const feedsShell = commands.some(readsProgramFromStdin)
	for (const command of commands) {
		const own = command.words.slice(command.assignments)
		const head = own[0] ? commandName(own[0].value) : ''
		if (DECODER_HEADS.has(head)) return why
		// awk writes its own files from inside its program (`print … > "f"`).
		if (/^[gmn]?awk$/.test(head) && own.slice(1).some((word) => /[>|]|system\(/.test(word.value)))
			return why
		if (written.size === 0 && !feedsShell) continue
		if (TRANSFORM_HEADS.has(head)) {
			if (runsAProgramItWasGiven(command, commands, written)) continue
			return why
		}
		if (head === 'echo' || head === 'printf' || head === 'cat') {
			const args = own.slice(1)
			if (args.some((word) => word.expands || /\\(?:x|u|[0-7])|[$`]|\{[^{}]*,/i.test(word.value)))
				return why
			if (head === 'printf' && args.some((word) => word.value.includes('%'))) return why
		}
	}
	return null
}

/** Interpreters that run a program they are handed; their own output is not text they build. */
const INTERPRETER_HEADS =
	/^(?:python[0-9.]*|pypy[0-9.]*|node|nodejs|perl[0-9.]*|ruby|php[0-9.]*|lua[0-9.]*)$/

/**
 * An interpreter that runs a script the line wrote (`echo 'print(1)' > a.py && python a.py`) or reads its
 * program from standard input (`python3 - <<EOF`), writes nothing and feeds no other shell. The words
 * the line holds are read as text; the interpreter is the program, not a filter that builds text.
 */
function runsAProgramItWasGiven(
	command: ShellCommand,
	commands: readonly ShellCommand[],
	written: ReadonlySet<string>,
): boolean {
	const own = command.words.slice(command.assignments)
	const head = own[0]
	if (!head || head.expands || !INTERPRETER_HEADS.test(commandName(head.value))) return false
	if (command.redirections.some((r) => /^(?:&?>>?|>\||<>)$/.test(r.operator))) return false
	if (commands.some((other) => other !== command && readsProgramFromStdin(other))) return false
	const rest = own.slice(1).map((word) => word.value)
	if (rest.some((value) => /^-[a-z]*[ceEpr]/.test(value) && !value.startsWith('--'))) return false
	const operands = rest.filter((value) => !value.startsWith('-') || value === '-')
	return (
		readsProgramFromStdin(command) ||
		(operands.length > 0 && operands.every((value) => written.has(commandName(value))))
	)
}

/** Whether a word names the CLI itself: its name, a path to it, or a substitution that looks it up (`$(command -v namzu)`). */
function namesCliItself(word: ShellWord): boolean {
	if (word.expands && /namzu/i.test(word.value)) return true
	// The install directory (`~/.namzu/dev/v-1/bin`, `…/@namzu/cli/…`) and a glob that can match the name (`/usr/local/bin/n*`).
	if (/(?:^|[/\\])(?:\.namzu[/\\]dev|@namzu|namzu)(?:[/\\]|$)/i.test(word.value)) return true
	const last = word.value.split(/[/\\]/).pop() ?? ''
	if (/[*?[]/.test(last) && /[a-z]/i.test(last)) {
		const pattern = last
			.replace(/[.+^${}()|\\]/g, '\\$&')
			.replace(/\*/g, '.*')
			.replace(/\?/g, '.')
		try {
			if (new RegExp(`^${pattern}$`, 'i').test('namzu')) return true
		} catch {
			// a bracket the translation cannot read is not a match
		}
	}
	if (word.expands) return false
	const name = commandName(word.value)
	return name === 'namzu' || /^bin\.[cm]?js$/.test(name) || lower(word.value).includes('@namzu/cli')
}

/**
 * The line as text a program may be handed: lower-cased, with quotes and expansion marks dropped, once
 * as written, once with `\n`, `\r` and `\t` read as spaces (`printf 'a\nnamzu send'` holds a newline, not
 * an `n`) and once without backslashes (`na\mzu`, an escape only the inner shell undoes).
 */
function textVariants(line: string): readonly string[] {
	const plain = lower(line).replace(/\\\n/g, '')
	const noQuotes = plain.replace(/["'$`]/g, '')
	const base = [noQuotes, noQuotes.replace(/\\[nrt]/g, ' '), noQuotes.replace(/\\/g, '')]
	// Text another program or shell builds before it runs: escapes (`\156`, `\x6e`), literals joined in a
	// program's own code (`'nam'+'zu'`, `"nam"."zu"`, `'nam' 'zu'`), variables a line sets and reads
	// (`a=nam; ${a}zu`), expansions that are empty (`nam$(true)zu`, `nam$@zu`, `nam${u}zu`) and brace
	// lists (`{nam,}zu`).
	const decoded = plain
		.replace(/\\x([0-9a-f]{2})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)))
		.replace(/\\u([0-9a-f]{4})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)))
		.replace(/\\0?([0-7]{1,3})/g, (_, o: string) => String.fromCharCode(Number.parseInt(o, 8)))
	const joined = (text: string) => text.replace(/["']\s*(?:\+|\.|,|\|\|)?\s*["']/g, '')
	const values = new Map<string, string>()
	for (const [, name, value] of plain.matchAll(
		/(?:^|[\s;&|(])([a-z_][a-z0-9_]*)=["']?([^\s;&|'"$`()]*)/g,
	))
		if (name !== undefined) values.set(name, value ?? '')
	const substituted = plain.replace(
		/\$(?:\{([a-z_][a-z0-9_]*)\}|([a-z_][a-z0-9_]*))/g,
		(all, a: string | undefined, b: string | undefined) => values.get(a ?? b ?? '') ?? all,
	)
	const emptied = (text: string) =>
		text
			.replace(/\$\([^()]*\)|\$\{[^{}]*\}|\$[a-z_][a-z0-9_]*|\$[@*?!#$-]|`[^`]*`/g, '')
			.replace(/["']/g, '')
	const stripped = (text: string) => text.replace(/["'$`\\]/g, '')
	const variants = [
		...base,
		stripped(decoded),
		stripped(joined(plain)),
		stripped(joined(substituted)),
		emptied(plain),
		emptied(substituted),
	]
	for (const text of [stripped(substituted), emptied(plain)]) variants.push(...bracesOf(text))
	return variants
}

/** The text with each `{a,b}` list read as each of its words, a bounded number of ways. */
function bracesOf(text: string): string[] {
	let results = [text]
	for (let round = 0; round < 4; round++) {
		const next: string[] = []
		for (const value of results) {
			const group = /\{([^{}]*,[^{}]*)\}/.exec(value)
			if (!group) {
				next.push(value)
				continue
			}
			for (const word of (group[1] ?? '').split(',').slice(0, 6))
				next.push(value.slice(0, group.index) + word + value.slice(group.index + group[0].length))
		}
		results = next.slice(0, 64)
	}
	return results
}

function unreadOperation(line: string, decoded?: string): string | null {
	const variants = [...textVariants(line), ...(decoded === undefined ? [] : [decoded])]
	if (variants.some((value) => CLI_THEN_OPERATOR.test(value)))
		return '`mcp approve` or `acp --desktop`'
	if (variants.some((value) => CLI_THEN_SEND.test(value))) return '`send`'
	return null
}

/** A shell or interpreter with no script and no `-c` text: it reads the program from standard input. */
function readsProgramFromStdin(command: ShellCommand): boolean {
	const own = command.words.slice(command.assignments)
	const head = own[0]
	if (!head || head.expands) return false
	if (
		!/^(?:sh|bash|dash|zsh|ksh|ash|mksh|fish|csh|tcsh|python[0-9.]*|node|nodejs|perl|ruby|php|lua|tclsh)$/.test(
			commandName(head.value),
		)
	)
		return false
	const rest = own.slice(1).map((word) => word.value)
	if (rest.some((value) => /^-[a-z]*[ceE]/.test(value) && !value.startsWith('--'))) return false
	// `node --version`, `python -V`, `bash --help` print and exit; they read nothing.
	if (rest.some((value) => /^(?:--version|--help|-[vVh]|-version)$/.test(value))) return false
	const operands = rest.filter((value) => !value.startsWith('-') || value === '-')
	return (
		operands.length === 0 ||
		operands.every((value) => /^(?:-|\/dev\/stdin|\/proc\/self\/fd\/0)$/.test(value))
	)
}

/** Interpreters that run a program given as an argument. */
const INLINE_CODE =
	/^(?:python[0-9.]*|pypy[0-9.]*|node|nodejs|bun|deno|perl[0-9.]*|ruby|php[0-9.]*|lua[0-9.]*|tclsh)$/
const SPAWNS =
	/\b(?:system|exec[a-z]*|popen|spawn[a-z]*|subprocess|child_process|posix_spawn|shell_exec|passthru|proc_open|fork)\b|`/
const WRITES = /\b(?:open|writefile[a-z]*|write|file_put_contents|puts|print)\b|>/
const BUILDS =
	/["']\s*(?:\+|\.|%|\*)\s*["']|["']\s+["']|\bchr\(|fromcharcode|\.format\(|\.join\(|\bf["']|\$\{|#\{|%s|%[0-9]*[sd]|\\x[0-9a-f]{2}|\\u[0-9a-f]{4}|\\[0-7]{3}|fromhex|base64|atob|\bdecode\(|\beval\(|\bexec\(|getattr\(|__import__|\bpack\(|\bsprintf\(|\+=|\bn=|\$[a-z_]|\w\s*\+\s*["']|["']\s*\+\s*\w/i

/**
 * Code an interpreter is handed on the line (`python3 -c`, `node -e`, `perl -e`, `ruby -e`) that builds
 * a string and spawns a process with it, or builds a string and writes a file that a shell then runs.
 * What it spawns is computed, so the line cannot say it is not the CLI.
 */
function inlineCodeBuildsCommand(commands: readonly ShellCommand[]): string | null {
	const why = 'it hands an interpreter code that builds a command and runs it'
	for (const command of commands) {
		const own = command.words.slice(command.assignments)
		const head = own[0]
		if (!head || head.expands || !INLINE_CODE.test(commandName(head.value))) continue
		const code = lower(
			own
				.slice(1)
				.map((word) => word.value)
				.join(' '),
		)
		if (!BUILDS.test(code)) continue
		if (SPAWNS.test(code)) return why
		if (
			WRITES.test(code) &&
			commands.some((other) => {
				if (other === command) return false
				const name = commandName(other.words[other.assignments]?.value ?? '')
				return (
					/^(?:sh|bash|dash|zsh|ksh|ash|source|\.|exec|python[0-9.]*|node|perl|ruby|make)$/.test(
						name,
					) || /[/\\]/.test(name)
				)
			})
		)
			return why
	}
	return null
}

/** A command that fills the positional parameters or an array the line then forwards (`set -- send x`, `read -a a`, `a=(…)`). */
function setsPositionalArguments(command: ShellCommand): boolean {
	const words = command.words
	const own = words.slice(command.assignments)
	if (
		words
			.slice(0, command.assignments)
			.some((word) => /^[A-Za-z_][A-Za-z0-9_]*\+?=\(/.test(word.value))
	)
		return true
	const name = own[0] ? commandName(own[0].value) : ''
	if (name === 'set')
		return own.slice(1).some((word) => word.value === '--' || !word.value.startsWith('-'))
	if (['mapfile', 'readarray'].includes(name)) return true
	if (name === 'read') return own.slice(1).some((word) => /^-[a-zA-Z]*a/.test(word.value))
	if (name === 'printf') return own.slice(1).some((word) => word.value === '-v')
	return own.some((word) => /^[A-Za-z_][A-Za-z0-9_]*\+?=\(/.test(word.value))
}

/** Why the line runs `namzu send`, or null. */
export function findSendInLine(line: string, dialect: ShellDialect = 'sh'): string | null {
	if (dialect === 'cmd') {
		// `cmd` carries on a caret (`s^end`), a variable set earlier on the line (`set A=send& namzu %A%`)
		// and runs in any order, so the words are read with those undone and in either order.
		let plain = lower(line).replace(/\^/g, '').replace(/["'`]/g, '')
		// `set A=end& namzu s%A%`: a variable set on the line is read as its value.
		for (const [, name, value] of plain.matchAll(/\bset\s+(?:\/a\s+)?([a-z0-9_]+)=([^&|\r\n]*)/g))
			plain = plain
				.split(`%${name}%`)
				.join(value ?? '')
				.split(`!${name}!`)
				.join(value ?? '')
		const cli =
			/(?:^|[^a-z0-9_.-])(?:namzu(?:\.(?:exe|cmd|bat|ps1))?|@namzu\/cli|bin\.[cm]?js)(?![a-z0-9_-])/
		const word = (name: string) => new RegExp(`(?:^|[^a-z0-9_.-])${name}(?![a-z0-9_-])`).test(plain)
		const operator =
			word('send') || (word('mcp') && word('approve')) || (word('acp') && /--desktop/.test(plain))
		return unreadOperation(line) || (cli.test(plain) && operator)
			? 'the command line names a person-only CLI command'
			: null
	}
	const dialects: readonly ('bash' | 'sh')[] = dialect === 'bash' ? ['bash'] : ['sh', 'bash']
	const readings: ShellLexResult[] = dialects.map((d) => lexShellCommandLine(line, { dialect: d }))
	let unaccounted = false
	let obscured: string | null | undefined
	for (const [index, reading] of readings.entries()) {
		const shell = dialects[index] ?? 'sh'
		const written = writtenNames(reading.commands)
		// A link or copy of the CLI under another name, with something else run on the same line.
		const aliasing = reading.commands.some((command) => {
			const own = command.words.slice(command.assignments)
			const name = own[0] ? commandName(own[0].value) : ''
			return (
				['ln', 'link', 'cp', 'install', 'hash'].includes(name) && own.slice(1).some(namesCliItself)
			)
		})
		if (aliasing) {
			const runsOther = reading.commands.some((command) => {
				const own = command.words.slice(command.assignments)
				const name = own[0] ? commandName(own[0].value) : ''
				return own.length > 0 && !BENIGN_HEADS.has(name) && !namesCliItself(own[0] as ShellWord)
			})
			if (runsOther)
				return 'it links or copies the CLI under another name and runs something on the same line'
		}
		const setsArguments = reading.commands.some(setsPositionalArguments)
		for (const command of reading.commands) {
			const found = runsSend(command, shell, 0, setsArguments)
			if (found !== null) return found
			const own = command.words.slice(command.assignments)
			const headName = own[0] ? commandName(own[0].value) : ''
			// An environment variable a program runs as a command (`PAGER='namzu send …' git log`, `EDITOR=…`).
			if (!TEXT_ONLY_HEADS.has(headName) || TEXT_HEADS_THAT_RUN.has(headName)) {
				for (const assignment of command.words.slice(0, command.assignments)) {
					const handed =
						argumentsRunOperation([assignment], false) ??
						(unreadOperation(assignment.value)
							? 'it holds the CLI and a person-only command'
							: null)
					if (handed !== null) return `a variable it sets: ${handed}`
				}
			}
			// A command whose own program is the CLI was read by `runsSend`; any other is read by what it is handed.
			const runsCliItself = commandName(own[0]?.value ?? '') === 'namzu'
			if (
				own.length > 1 &&
				!runsCliItself &&
				(!TEXT_ONLY_HEADS.has(headName) || TEXT_HEADS_THAT_RUN.has(headName)) &&
				!handsOnlyText(command, shell)
			) {
				const handed = argumentsRunOperation(
					handedWords(headName, own.slice(1)),
					TEXT_HEADS_THAT_RUN.has(headName) || headName === 'gh',
					DEBUGGERS.has(headName),
				)
				if (handed !== null) return handed
			}
			if (runsUnreadText(command, shell, written)) unaccounted = true
		}
		if (reading.opaque) unaccounted = true
		const runner = (command: ShellCommand) =>
			!DECODER_HEADS.has(commandName(command.words[command.assignments]?.value ?? '')) &&
			runsUnreadText(command, shell, written)
		if (reading.commands.some(runner)) obscured ??= obscuredText(reading.commands, written)
		const building = inlineCodeBuildsCommand(reading.commands)
		if (building !== null) return building
	}
	if (ENCODED_SHELL.test(line)) return 'it hands a shell encoded text'
	if (unaccounted && obscured) return obscured
	if (!unaccounted) return null
	const decoded = readings
		.flatMap((r) => r.commands.flatMap((c) => c.words.map((w) => lower(w.value))))
		.join(' ')
	// Text a line writes in pieces (`printf 'nam' > f; printf 'zu send' >> f`) joins into the name.
	const pieces = readings
		.flatMap((r) =>
			r.commands
				.filter((c) => TEXT_ONLY_HEADS.has(commandName(c.words[c.assignments]?.value ?? '')))
				.map((c) =>
					c.words
						.slice(c.assignments + 1)
						.map((w) => lower(w.value))
						.join(' '),
				),
		)
		.join('')
	const unread = unreadOperation(line, decoded) ?? unreadOperation(pieces)
	return unread ? UNREAD_COMMAND_REASON : null
}

/** The gate rule. It only denies; a call it does not match is left to the rules after it. */
export function sendFloorRule(): AuthorizationRule {
	const builtins = builtinCommandArguments()
	const find = (call: AuthorizationPredicateCall): string | null => {
		const argument = call.toolDef ? commandArgumentOf(call.toolDef) : builtins.get(call.toolName)
		const input = call.toolInput
		if (argument === undefined || typeof input !== 'object' || input === null) return null
		const line = (input as Record<string, unknown>)[argument]
		if (typeof line !== 'string') return null
		try {
			return findSendInLine(line, call.commandDialect)
		} catch {
			// A line the reader fails on is a line it cannot vouch for.
			return unreadOperation(line) ? UNREAD_COMMAND_REASON : null
		}
	}
	return {
		type: 'predicate',
		description: SEND_FLOOR_REASON,
		decide: (call) => (find(call) === null ? null : 'deny'),
		describe: (call) => {
			const why = find(call)
			if (why === null || why === UNREAD_COMMAND_REASON) return why
			const reason = /mcp approve|acp --desktop/.test(why)
				? OPERATOR_FLOOR_REASON
				: SEND_FLOOR_REASON
			return `${reason} (${why})`
		},
	}
}
