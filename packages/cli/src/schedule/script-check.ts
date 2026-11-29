/**
 * The static check every `script`/`script+agent` job's script body — and,
 * for `script+agent`, its wake-gate script — passes before it is ever
 * confirmed to run unattended.
 *
 * A pure `script` job has no model in the loop, ever: nothing reviews a call
 * it makes the way a live agent's tool calls are reviewed one at a time. The
 * design here gives the script body the review a live call's `allow`/`ask`
 * rules and `unmatched` can never usefully give it (there is no person and
 * no per-turn review mode to resolve an undecided call FOR a script), and
 * instead treats the operator's own confirmation of the exact text — bound
 * to it by the job's security digest — as the allowance:
 *
 * - the scheduled-run floor (and, on the whole script, the kernel's
 *   dangerous-command patterns) still refuse anything they always would;
 * - every config file's `deny` rules, and the job's OWN rules narrowed to
 *   their `deny` entries, are checked against EACH lexed command of the
 *   script in turn, so a refusal names the exact command and the rule that
 *   denied it (`compileScriptCheckPolicy`, `policy.ts`);
 * - `allow`/`ask` rules and `unmatched` are never consulted for the script.
 *   Revision (design.md §6, 2026-09-24, after review): the first version of
 *   this design evaluated the WHOLE script against the job's FULL permission
 *   set, so a script needed an `allow` rule (in practice a blanket `bash:
 *   allow`, since a script rarely matches one exact pattern) to pass at
 *   all — and because a `script+agent` job has only one permission set, that
 *   same blanket rule then gave the model UNRESTRICTED bash in the agent
 *   phase too. Dropping `allow`/`ask`/`unmatched` from the script's own
 *   check removes the reason to ever write one for this purpose; the job's
 *   `rules`/`unmatched` (allow included) still govern the agent phase
 *   exactly as before, unchanged.
 *
 * Failing closed: a script the lexer cannot fully account for (a command
 * substitution, a construct it does not model, a syntax error) is refused
 * outright, naming the lexer's own reason. There is no textual-tripwire
 * fallback here the way there is for an opaque ARGUMENT inside an otherwise
 * read line — a whole script that cannot be verified does not get to run
 * unattended, full stop.
 */

import {
	AuthorizationGate,
	NOOP_LOGGER,
	lexShellCommandLine,
	resolveScriptPrograms,
} from '@namzu/sdk'
import { sanitizeLine } from '../integrations/notifications/desktop/sanitize.js'
import type { ScriptCheckPolicy } from './policy.js'
import type { ScriptShellName } from './script-shell.js'

export interface ScriptCheckResult {
	readonly ok: boolean
	/** Why the script was refused. Absent when `ok`. */
	readonly reason?: string
}

const MAX_SHOWN = 240

/**
 * Text as a refusal quotes it: sanitized (this can be the job's own
 * confirmed script text, but a fresh re-verification at `__fire` runs this
 * over CURRENT config files, and `fire.ts`'s `blocked-config` reason reaches
 * `schedule show`/`history` and a desktop notification), one line, cut to
 * fit, in backticks.
 */
function shown(text: string, max = MAX_SHOWN): string {
	const cut = sanitizeLine(text, max)
	return cut.includes('`') ? `\`\` ${cut} \`\`` : `\`${cut}\``
}

/** A one-rule-set-only gate: only ever answers `deny` or the default "nothing matched". */
function denyOnlyGate(
	rules: ScriptCheckPolicy['floorRules'] | ScriptCheckPolicy['denyRules'],
	denyDangerousPatterns: boolean | 'strict',
): AuthorizationGate {
	return new AuthorizationGate(
		{
			enabled: true,
			allowReadOnlyTools: false,
			denyDangerousPatterns,
			logDecisions: false,
			rules: [...rules],
		},
		NOOP_LOGGER,
	)
}

/**
 * A PowerShell script. The shell lexer reads POSIX shells and cannot read
 * PowerShell, so the exact line-by-line account a bash script gets does not
 * exist here; the operator's confirmation of the exact text (bound by the
 * digest, with the shell) is the allowance, as it is for interpreter code
 * inside a bash script. What is checked fails closed, the way the bash check
 * does for a program it cannot see:
 *
 * - a construct that hides which program runs (a call through a variable or
 *   an expression, `Invoke-Expression`, `Start-Process`, `Invoke-Command`, a
 *   nested shell's command string, a backtick or variable as the command
 *   word) is refused, because no deny rule can be trusted to have matched it;
 * - each statement is matched against the scheduled-run floor and the deny
 *   rules in its literal form and again normalised (call operator, quotes
 *   and an `.exe`/`.cmd`/`.bat`/`.com`/`.ps1` suffix removed), so
 *   `& "npm" publish` and `git.exe push` read as `npm publish` and `git push`;
 * - PowerShell's own destructive and download-and-run forms are refused by
 *   pattern.
 *
 * It is still a tripwire, not a parse of every PowerShell construct, and the
 * confirmation screen says so.
 */
const PS_HIDDEN_CALLS: ReadonlyArray<readonly [RegExp, string]> = [
	[/(?:^|[;|{}(]|\r?\n)\s*[&.]\s*[$(@]/, 'a command called through a variable or an expression'],
	[/(?:^|[;|{}(]|\r?\n)\s*&\s*(['"])[^'"\r\n]*\1\s*\+/, 'a command name built by joining strings'],
	[/(?:^|[;|{}(&\s])(?:invoke-expression|iex)\b/i, 'Invoke-Expression'],
	[
		/(?:^|[;|{}(&\s])(?:start-process|saps|invoke-command|icm|invoke-item|ii)\b/i,
		'a program started through a cmdlet',
	],
	[
		/(?:^|[;|{}(&\s])(?:set-alias|new-alias|sal|nal)\b/i,
		'an alias that renames a command (no deny rule can follow the new name)',
	],
	[/\[[\w.]*process\]\s*::\s*start/i, 'a process started through .NET'],
	[/\[scriptblock\]\s*::\s*create/i, 'a script block built from text'],
	[
		/\b(?:cmd(?:\.exe)?\s+\/[ck]|(?:powershell|pwsh)(?:\.exe)?\s+(?:\S+\s+)*-(?:c|command|e|ec|encodedcommand)\b|wsl(?:\.exe)?\b)/i,
		'a nested shell command string',
	],
]

const PS_WORD_OPERATORS =
	/^(?:=|\+=|-=|\*=|\/=|%=|\+\+|--|-(?:eq|ne|lt|gt|le|ge|like|notlike|match|notmatch|and|or|xor|is|isnot|as|in|notin|contains|notcontains|join|split|replace|f|band|bor|shl|shr|ceq|cne|ieq|ine)\b|[+*\/%.|\[<>])/i

const PS_REMOVE_WORD = '(?:remove-item|ri|rm|del|erase|rd|rmdir)'
const PS_RECURSIVE_REMOVE = new RegExp(
	`^${PS_REMOVE_WORD}\\b(?=[^|;]*(?:\\s-r(?:e(?:c(?:u(?:r(?:se?)?)?)?)?)?\\b|\\s/s\\b))`,
	'i',
)
const PS_BROAD_TARGET =
	/(?:^|\s)(['"]?)(?:[a-z]:[\\/]?(?:windows|users|program ?files(?: \(x86\))?|programdata)?|[\\/]|~[\\/]?|\*|\$home|\$\{home\}|\$env:(?:userprofile|homedrive|homepath|systemdrive|systemroot|windir|programfiles|appdata|localappdata)|\$\{env:(?:userprofile|homedrive|homepath|systemdrive|systemroot|windir|programfiles|appdata|localappdata)\}|\$pshome)[\\/]?\*?\1(?=\s|$)/i
/** A recursive delete whose target is an expression: nothing can say what it deletes. */
const PS_COMPUTED_REMOVE_TARGET = new RegExp(
	`(?:^|[;|{}]|\\r?\\n)\\s*&?\\s*(?:[\\w.]+\\\\)?${PS_REMOVE_WORD}\\b[^\\r\\n;|]*(?:\\s-r(?:e(?:c(?:u(?:r(?:se?)?)?)?)?)?\\b|\\s/s\\b)[^\\r\\n;|]*[($]\\s*[(\\w]`,
	'i',
)

interface PsView {
	/** Comments blanked, strings intact: what a statement is matched as. */
	readonly plain: string
	/** Same length as `plain`, with the inside of string literals blanked too: where to look for structure. */
	readonly masked: string
}

/**
 * Two same-length views of the body: comments are blanked in both; string
 * literals are blanked only in the masked one, so a word inside quoted text
 * or a comment is never read as a command, while a command name that is
 * itself quoted (`& "npm" publish`) stays intact in the plain one. A
 * double-quoted string that holds a `$(` subexpression is left readable in
 * both: code runs there.
 */
function psView(body: string): PsView {
	const plain: string[] = []
	const masked: string[] = []
	const n = body.length
	const blank = (c: string) => (c === '\n' || c === '\r' ? c : ' ')
	let i = 0
	while (i < n) {
		const c = body[i] as string
		const next = body[i + 1]
		const prev = i === 0 ? '\n' : (body[i - 1] as string)
		if (c === '<' && next === '#') {
			const end = body.indexOf('#>', i + 2)
			const stop = end === -1 ? n : end + 2
			for (; i < stop; i++) {
				plain.push(blank(body[i] as string))
				masked.push(blank(body[i] as string))
			}
			continue
		}
		if (c === '#' && /[\s;{}()|]/.test(prev)) {
			for (; i < n && body[i] !== '\n' && body[i] !== '\r'; i++) {
				plain.push(' ')
				masked.push(' ')
			}
			continue
		}
		if (c === '@' && (next === "'" || next === '"') && /^[ \t]*\r?\n/.test(body.slice(i + 2))) {
			const closer = new RegExp(`\\r?\\n${next}@`)
			const m = closer.exec(body.slice(i + 2))
			const stop = m ? i + 2 + m.index + m[0].length : n
			const text = body.slice(i, stop)
			const live = next === '"' && text.includes('$(')
			for (const ch of text) {
				plain.push(ch)
				masked.push(live ? ch : blank(ch) === ch ? ch : ' ')
			}
			i = stop
			continue
		}
		if (c === "'" || c === '"') {
			let j = i + 1
			while (j < n) {
				const d = body[j] as string
				if (c === '"' && d === '`') {
					j += 2
					continue
				}
				if (d === c) {
					if (body[j + 1] === c) {
						j += 2
						continue
					}
					break
				}
				j++
			}
			const stop = Math.min(j + 1, n)
			const text = body.slice(i, stop)
			const live = c === '"' && text.includes('$(')
			plain.push(...text)
			masked.push(c)
			for (const ch of text.slice(1, -1)) masked.push(live || ch === '\n' || ch === '\r' ? ch : 'x')
			if (text.length > 1) masked.push(text[text.length - 1] as string)
			i = stop
			continue
		}
		plain.push(c)
		masked.push(c)
		i++
	}
	return { plain: plain.join(''), masked: masked.join('') }
}

function psStatements(view: PsView): string[] {
	const out: string[] = []
	// `foreach ($f in <expr>)` is a loop header, not a call through `$f`.
	const masked = view.masked
		// `${env:NAME}` is a variable name, its braces are not a block.
		.replace(/\$\{[^}\r\n]*\}/g, (m) => '$'.padEnd(m.length, '_'))
		.replace(/\b(?:foreach|for)\s*\(\s*\$[\w:]+\s+in\s+/gi, (m) => ';'.padEnd(m.length))
	let start = 0
	const cut = (end: number) => {
		const text = view.plain.slice(start, end).trim()
		if (text !== '') out.push(text)
	}
	const splitter = /\r?\n|&&|\|\||[;|{}()]/g
	for (let m = splitter.exec(masked); m !== null; m = splitter.exec(masked)) {
		cut(m.index)
		start = m.index + m[0].length
	}
	cut(masked.length)
	return out
}

/**
 * `& "C:\Program Files\Git\cmd\git.EXE" push` -> `git push`: the form a deny
 * pattern is written in. Windows commands are case-insensitive and found by
 * name or by path, so the command word loses its call operator, quotes,
 * directory, `.exe`/`.cmd`/`.bat`/`.com`/`.ps1` suffix and case.
 */
function psNormalise(statement: string): string {
	let rest = statement
		.replace(/^&\s*/, '')
		.replace(/^\.\s+/, '')
		// An unquoted path with spaces is not one PowerShell word, but a policy
		// written for `git push` should still read it as `git push`.
		.replace(/^[a-z]:[\\/].*?[\\/]([^\\/\s]+?\.(?:exe|cmd|bat|com))(?=\s|$)/i, '$1')
	let word: string
	const quoted = /^(['"])([^'"]*)\1/.exec(rest)
	if (quoted) {
		word = quoted[2] as string
		rest = rest.slice(quoted[0].length)
	} else {
		const m = /^\S+/.exec(rest)
		word = m ? m[0] : ''
		rest = rest.slice(word.length)
	}
	word = word.replace(/`/g, '')
	const base = word.split(/[\\/]/).pop() ?? ''
	if (base !== '') word = base
	word = word.replace(/\.(?:exe|cmd|bat|com|ps1)$/i, '').toLowerCase()
	return `${word}${rest}`.replace(/\s+/g, ' ').trim()
}

const PS_ASSIGNMENT = /^\$(?:\{[^}]*\}|[\w:.]+)(?:\[[^\]]*\])?\s*(?:[+\-*/%]?=)\s*/

function verifyPowerShellScript(body: string, policy: ScriptCheckPolicy): ScriptCheckResult {
	const refuse = (what: string, text: string): ScriptCheckResult => ({
		ok: false,
		reason: `the PowerShell script contains ${what} (${shown(text)}) that cannot be verified ahead of time; a script whose commands cannot be verified is refused rather than run unattended`,
	})
	const view = psView(body)
	for (const [pattern, what] of PS_HIDDEN_CALLS) {
		const hit = pattern.exec(view.masked)
		if (hit) return refuse(what, view.plain.slice(hit.index, hit.index + 80).trim())
	}
	const computed = PS_COMPUTED_REMOVE_TARGET.exec(view.masked)
	if (computed) {
		return {
			ok: false,
			reason: `the line ${shown(view.plain.slice(computed.index, computed.index + 80).trim())} is denied (floor): a recursive delete whose target is computed cannot be checked`,
		}
	}
	const floorGate = denyOnlyGate(policy.floorRules, 'strict')
	const denyGate = policy.denyRules.length > 0 ? denyOnlyGate(policy.denyRules, false) : undefined
	for (const statement of psStatements(view)) {
		const words = statement.split(/\s+/)
		const first = words[0] ?? ''
		if (first.includes('`')) return refuse('a command name written with escapes', statement)
		const assignment = PS_ASSIGNMENT.exec(statement)
		if (
			first.startsWith('$') &&
			words.length > 1 &&
			!assignment &&
			!PS_WORD_OPERATORS.test(words[1] ?? '')
		) {
			return refuse('a command called through a variable', statement)
		}
		if (/\|\s*(?:iex|invoke-expression)\b/i.test(statement)) {
			return {
				ok: false,
				reason: `the line ${shown(statement)} is denied (floor): a download piped to Invoke-Expression runs unreviewed code`,
			}
		}
		// `$x = Cmdlet args`: the right-hand side is the command; a bare
		// `$expr` statement runs nothing by name.
		const command = assignment ? statement.slice(assignment[0].length) : statement
		if (command === '' || (command.startsWith('$') && !assignment)) continue
		const normal = psNormalise(command)
		if (PS_RECURSIVE_REMOVE.test(normal) && PS_BROAD_TARGET.test(` ${normal}`)) {
			return {
				ok: false,
				reason: `the line ${shown(statement)} is denied (floor): a recursive delete of a drive root, home or wildcard`,
			}
		}
		for (const text of new Set([command, normal, normal.replace(/`/g, ''), normal.toLowerCase()])) {
			for (const [gate, label] of [
				[floorGate, 'floor'],
				[denyGate, 'deny'],
			] as const) {
				if (gate === undefined) continue
				const result = gate.evaluate({
					toolName: 'bash',
					toolInput: { command: text },
					toolDef: undefined,
					commandDialect: 'sh',
				})
				if (result.decision === 'deny') {
					return {
						ok: false,
						reason: `the line ${shown(statement)} is denied (${label}): ${result.reason}`,
					}
				}
			}
		}
	}
	return { ok: true }
}

/**
 * Verify one script body against the policy a script gets
 * (`compileScriptCheckPolicy`): the lexer can fully account for it, the
 * whole text clears the scheduled-run floor and the kernel's dangerous-
 * command patterns, and no single lexed command in it is denied by a
 * config file or by the job's own `deny` rules.
 */
export function verifyScheduledScript(
	body: string,
	shell: ScriptShellName,
	policy: ScriptCheckPolicy,
): ScriptCheckResult {
	if (shell === 'powershell') return verifyPowerShellScript(body, policy)
	const reading = lexShellCommandLine(body, { dialect: shell })
	if (reading.opaque) {
		return {
			ok: false,
			reason: `the script cannot be verified line-for-line (${reading.reasons[0] ?? 'a construct the lexer does not model'}); a script that cannot be read is refused rather than run unattended`,
		}
	}
	// A command whose own name is decided at runtime (`$(echo rm) -rf x`,
	// `env $(echo git) push`, `timeout 5 $(echo systemctl) stop …`) is not
	// opaque — the lexer read it fine — but no deny rule can be trusted to
	// have matched it: a pattern written against the command's real name
	// never sees a name that does not appear as such anywhere in the
	// script's text, and it never sees one hidden behind a re-exec wrapper's
	// own name either. `resolveScriptPrograms` is the SDK's one answer to
	// "where does this script actually exec a program" — it unwraps
	// `sudo`/`env`/`nice`/`timeout`/… with their real option grammars,
	// reads `find -exec`'s own clauses, and threads `PATH`/`LD_PRELOAD`/…
	// poisoning from an earlier command through to later ones, so the same
	// answer the live `bash` tool's escalation and the scheduled-run floor
	// use is the one a script is checked against too. A script confirmed
	// once and never reviewed live cannot lean on the operator noticing at
	// run time the way a live call's own review can; this is the same
	// posture as opaque, and for the same reason — refused rather than
	// guessed at.
	for (const { command, positions } of resolveScriptPrograms(reading.commands, shell)) {
		for (const position of positions) {
			if (position.unknown !== undefined) {
				return {
					ok: false,
					reason: `the command ${shown(command.text)}'s program cannot be verified ahead of time (${position.unknown}); a script whose commands cannot be verified is refused rather than run unattended`,
				}
			}
		}
	}
	// The floor (and the kernel's own dangerous-command patterns) read the
	// WHOLE script at once, exactly as they would a live call's command
	// line: both track state across commands (a `cd` earlier in the script,
	// a pipeline's two sides for `curl … | sh`), which per-command text
	// alone would lose.
	const floorGate = denyOnlyGate(policy.floorRules, 'strict')
	const floorResult = floorGate.evaluate({
		toolName: 'bash',
		toolInput: { command: body },
		toolDef: undefined,
		commandDialect: shell,
	})
	if (floorResult.decision === 'deny') {
		return { ok: false, reason: floorResult.reason }
	}
	// The job's own `deny` rules (and every config file's) are the
	// operator's own glob patterns, written with one command in mind
	// ("npm publish*": "deny"); checked per lexed command so a refusal
	// names the exact command that matched, not "somewhere in the script".
	if (policy.denyRules.length > 0) {
		const denyGate = denyOnlyGate(policy.denyRules, false)
		for (const command of reading.commands) {
			if (!command.text.trim()) continue
			const result = denyGate.evaluate({
				toolName: 'bash',
				toolInput: { command: command.text },
				toolDef: undefined,
				commandDialect: shell,
			})
			if (result.decision === 'deny') {
				const blanketBashDeny = result.reason.includes('denied by name (bash)')
				return {
					ok: false,
					reason: `the command ${shown(command.text)} is denied: ${result.reason}${blanketBashDeny ? '; a bash deny rule blocks every script command, so changing the script text cannot fix it' : ''}`,
				}
			}
		}
	}
	return { ok: true }
}
