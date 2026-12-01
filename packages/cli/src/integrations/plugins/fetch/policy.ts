/**
 * Which marketplace sources the settings admit.
 *
 * Two lists, both managed or user-set for the block list and managed-only for
 * the allow list: `blockedMarketplaces` refuses what it names, and
 * `allowedMarketplaces`, when present, refuses everything it does not name
 * (an empty list admits nothing). Entries are compared with the source's
 * normalised address ({@link normalizeAddress}), so the spelling of an
 * address, a `www.` host, an scp form, a GitHub content host or a page inside
 * a repository does not change the answer.
 *
 * An entry is one of:
 *  - `*`: every source, local ones included;
 *  - `owner/repo`, `host/path`: that address;
 *  - `owner/*`, `host/path/*`: every address under it;
 *  - `host`: that host and every subdomain of it;
 *  - `*.host`: every subdomain of that host;
 *  - an absolute folder or file path, or `file:<path>`: that path and what is under it
 *    (a local source is named by its path, and `/` names every one);
 *  - `{ address, ref? }`: an `owner/repo`, `owner/*` or `host/path` entry bound to a branch, tag
 *    or commit id. In the block list it covers that ref, and a source pinned to a commit id too
 *    (a commit cannot be shown to lie outside a branch or tag without asking the host); a source
 *    with no ref reads the default branch and is not covered. In the allow list it admits only
 *    that ref, and an entry with no `ref`, like the string form of a repository, admits only a source
 *    with no ref. A host, `*.host`, `*`, path and pattern entry looks at no ref;
 *  - `{ hostPattern }`: a regular expression over the source's host. In the allow list it must
 *    match the whole host; in the block list it matches anywhere in it, so a pattern written
 *    without anchors blocks more, not less;
 *  - `{ pathPattern }`: the same over the path of a folder or file source.
 *
 * A pattern that does not compile or is longer than {@link MAX_PATTERN_LENGTH} is refused when the
 * settings load, and one that reaches here regardless blocks everything it is asked about and
 * admits nothing: a policy that cannot be read is not a policy that allows. A match runs under a
 * time limit ({@link MATCH_TIMEOUT_MS}); a pattern that backtracks past it counts as unusable for
 * that source, with the same answer, so no pattern can hold the process.
 */

import { realpathSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { domainToASCII } from 'node:url'
import { Script, createContext } from 'node:vm'

import { isCommitId, normalizeAddress, refProblem } from './source.js'

/** A policy entry: the string forms above, or one of the object forms. */
export type PolicyEntry =
	| string
	| { readonly address: string; readonly ref?: string | undefined }
	| { readonly hostPattern: string }
	| { readonly pathPattern: string }

/** The longest pattern a settings file may carry. */
export const MAX_PATTERN_LENGTH = 200
/** The longest a single pattern match may run before it is treated as unusable. */
const MATCH_TIMEOUT_MS = 50
/** The longest host or path a pattern is run against; a longer one is judged by the list's direction, not matched. */
const MAX_SUBJECT_LENGTH = 1024

export interface SourcePolicy {
	/** Entries that refuse a source. */
	readonly blocked?: readonly PolicyEntry[] | undefined
	/** When present, the only sources admitted. */
	readonly allowed?: readonly PolicyEntry[] | undefined
}

export type SourceLike = { readonly source: string; readonly [key: string]: unknown }

export type Refusal = 'blocked' | 'not-allowed'

interface Target {
	/** `host/path` of a remote source. */
	readonly key?: string
	/** The host a download of a url or git source contacts, before address normalising folds content hosts into the repository's. */
	readonly literalHost?: string
	/** The branch, tag or commit ids a remote source asks for: its `ref` and its pinned `sha`. */
	readonly refs?: readonly string[]
	/** A local path as written, before it was resolved (a block pattern is tested against both). */
	readonly rawPath?: string
	/** The folder or file of a local one, as a comparable path. */
	readonly path?: string
}

function foldsCase(): boolean {
	return process.platform === 'win32' || process.platform === 'darwin'
}

/** A path as policy compares it: absolute, forward slashes, no trailing slash, lower case where the file system is. */
function comparablePath(path: string): string {
	let real = resolve(path)
	try {
		// A recorded folder is a real path; an entry written through a link names the same folder.
		real = realpathSync(real)
	} catch {
		// Not on disk (a removed folder, a test): compared as written.
	}
	let text = real.replace(/\\/g, '/').replace(/\/+$/, '')
	if (foldsCase()) text = text.toLowerCase()
	return text === '' ? '/' : text
}

function refsOf(source: SourceLike): string[] {
	return [source.ref, source.sha].filter(
		(value): value is string => typeof value === 'string' && value !== '',
	)
}

function targetOf(source: SourceLike): Target {
	if (source.source === 'github')
		return {
			key: normalizeAddress(`github.com/${String(source.repo)}`),
			refs: refsOf(source),
		}
	if (source.source === 'git' || source.source === 'url')
		return {
			key: normalizeAddress(String(source.url)),
			refs: refsOf(source),
			literalHost: literalHostOf(String(source.url)),
		}
	if (typeof source.path === 'string' && source.path !== '')
		return { path: comparablePath(source.path), rawPath: source.path }
	return {}
}

/** The host name a url or an scp-style git address names, lower case, or `undefined`. */
function literalHostOf(address: string): string | undefined {
	const text = address.trim()
	try {
		const host = new URL(text).hostname.toLowerCase().replace(/\.$/, '')
		if (host !== '') return host
	} catch {
		// Not a URL: the scp form `user@host:path` is tried next.
	}
	const scp = /^(?:[^@/\s]+@)?([^:/\s]+):/.exec(text)
	return scp?.[1]?.toLowerCase()
}

/** `host/path` of a remote source, as an entry is compared with it, or `undefined` for a local one. */
export function sourceKey(source: SourceLike): string | undefined {
	return targetOf(source).key
}

function isPathEntry(entry: string): boolean {
	return /^file:/i.test(entry) || isAbsolute(entry) || /^[a-z]:[\\/]/i.test(entry)
}

function hostOf(key: string): string {
	return key.split('/')[0] as string
}

type Direction = 'block' | 'allow'

/** Why a regular expression entry is not accepted, or `undefined`. */
function patternProblem(pattern: unknown): string | undefined {
	if (typeof pattern !== 'string' || pattern === '') return 'must be a non-empty regular expression'
	if (pattern.length > MAX_PATTERN_LENGTH)
		return `may be at most ${MAX_PATTERN_LENGTH} characters long`
	try {
		new RegExp(pattern)
	} catch (error) {
		return `is not a regular expression (${error instanceof Error ? error.message : 'syntax error'})`
	}
	return undefined
}

const compiled = new Map<string, RegExp | null>()
const matchContext = createContext({ re: null as RegExp | null, subject: '' })
const matchScript = new Script('re.test(subject)')

function compile(pattern: string, mode: Direction, flags: string): RegExp | null {
	const id = `${mode}\u0000${flags}\u0000${pattern}`
	const known = compiled.get(id)
	if (known !== undefined) return known
	let regex: RegExp | null = null
	if (patternProblem(pattern) === undefined) {
		try {
			regex = new RegExp(mode === 'allow' ? `^(?:${pattern})$` : pattern, flags)
		} catch {
			regex = null
		}
	}
	if (compiled.size > 500) compiled.clear()
	compiled.set(id, regex)
	return regex
}

/** Run one match under the time limit; `undefined` when it did not finish. */
function boundedTest(regex: RegExp, subject: string): boolean | undefined {
	matchContext.re = regex
	matchContext.subject = subject
	try {
		return matchScript.runInContext(matchContext, { timeout: MATCH_TIMEOUT_MS }) === true
	} catch {
		return undefined
	} finally {
		matchContext.re = null
		matchContext.subject = ''
	}
}

/** Whether a pattern entry holds for `subjects`: a pattern that cannot be used blocks all and admits none. */
function patternMatches(
	pattern: string,
	subjects: readonly string[],
	mode: Direction,
	flags: string,
): boolean {
	const regex = compile(pattern, mode, flags)
	if (regex === null) return mode === 'block'
	return subjects.some((subject) => {
		if (subject.length > MAX_SUBJECT_LENGTH) return mode === 'block'
		const answer = boundedTest(regex, subject)
		return answer === undefined ? mode === 'block' : answer
	})
}

/** Whether the ref an entry names holds for the refs a source asks for. */
function refHolds(entryRef: string | undefined, target: Target, mode: Direction): boolean {
	const refs = target.refs ?? []
	// An allow entry is strict both ways: no ref admits only a source with no ref, a ref admits only that ref.
	if (mode === 'allow') return entryRef === undefined ? refs.length === 0 : refs.includes(entryRef)
	if (entryRef === undefined) return true
	// A pinned commit may sit on the branch or tag, so a branch or tag entry reaches it.
	return refs.some((ref) => ref === entryRef || (isCommitId(ref) && !isCommitId(entryRef)))
}

function entryMatches(raw: PolicyEntry, target: Target, mode: Direction): boolean {
	if (typeof raw === 'object' && raw !== null) {
		if ('hostPattern' in raw) {
			if (target.key === undefined) return false
			// A block pattern also covers the content host a download contacts (raw.githubusercontent.com);
			// an allow pattern must hold for the host actually contacted, as it is written.
			const normalised = hostOf(target.key)
			const literal = target.literalHost
			const subjects =
				literal === undefined ? [normalised] : mode === 'allow' ? [literal] : [normalised, literal]
			return patternMatches(raw.hostPattern, subjects, mode, 'i')
		}
		if ('pathPattern' in raw) {
			if (target.path === undefined) return false
			// An allow needs the path as it really is; a block looks at it as written too.
			const subjects =
				mode === 'allow' || target.rawPath === undefined
					? [target.path]
					: [target.path, target.rawPath]
			// A file system that folds case compares paths folded, so its patterns do too.
			return patternMatches(raw.pathPattern, subjects, mode, foldsCase() ? 'i' : '')
		}
		if ('address' in raw) {
			if (!stringMatches(raw.address, target)) return false
			// A host form (`github.com`, `*.host`, `*`) looks at no ref, as its string spelling does.
			const looksAtRef = mode === 'block' || raw.ref !== undefined || isRepositoryEntry(raw.address)
			return looksAtRef ? refHolds(raw.ref, target, mode) : true
		}
		return false
	}
	if (typeof raw !== 'string') return false
	if (!stringMatches(raw, target)) return false
	// A repository address in the allow list pins no ref, so it admits only a source with none.
	return mode === 'allow' && isRepositoryEntry(raw) ? refHolds(undefined, target, mode) : true
}

/** Whether a string entry names a repository (`owner/repo`, `owner/*`, `host/path`), the shape an `{ address }` entry takes. */
function isRepositoryEntry(raw: string): boolean {
	const written = raw.trim()
	return !(written.startsWith('*') || isPathEntry(written) || !written.includes('/'))
}

function stringMatches(raw: string, target: Target): boolean {
	const written = raw.trim()
	if (written === '') return false
	if (written === '*') return true
	// A path keeps its letter case; only a file system that folds case folds it, in `comparablePath`.
	if (isPathEntry(written)) {
		if (target.path === undefined) return false
		const wanted = comparablePath(written.replace(/^file:(\/\/)?/i, ''))
		return wanted === '/' || target.path === wanted || target.path.startsWith(`${wanted}/`)
	}
	const entry = written.toLowerCase()
	const key = target.key
	if (key === undefined) return false
	if (entry.startsWith('*.')) {
		const written = entry.slice(2).replace(/\.+$/, '')
		const host = /[^\u0020-\u007e]/.test(written) ? domainToASCII(written) || written : written
		return host !== '' && !host.includes('/') && hostOf(key).endsWith(`.${host}`)
	}
	let body = entry
	const wildcard = body.endsWith('/*')
	if (wildcard) body = body.slice(0, -2)
	const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//.test(body)
	// `owner/repo` and `owner/*` mean GitHub.
	if (!hasScheme && !body.split('/')[0]?.includes('.') && !body.includes('@'))
		body = `github.com/${body}`
	body = normalizeAddress(body)
	if (body === '') return false
	if (wildcard) return key.startsWith(`${body}/`)
	if (!body.includes('/')) return hostOf(key) === body || hostOf(key).endsWith(`.${body}`)
	return key === body
}

const STRING_ENTRY_HINT = 'must be a marketplace address such as owner/repo, host/*, *.host or *'
const REF_ENTRY_HINT =
	'ref goes with a repository address (owner/repo, owner/*, host/path), not with *, a host or a path'

/**
 * Why one entry of a settings list is not accepted, or `undefined`. Run when the settings load, so
 * a bad entry stops the load instead of quietly weakening the list.
 */
export function policyEntryProblem(entry: unknown): string | undefined {
	if (typeof entry === 'string')
		return entry.trim() === '' || entry.length > 300 ? STRING_ENTRY_HINT : undefined
	if (typeof entry !== 'object' || entry === null || Array.isArray(entry))
		return 'must be an address string, { address, ref }, { hostPattern } or { pathPattern }'
	const record = entry as Record<string, unknown>
	const kinds = ['address', 'hostPattern', 'pathPattern'].filter((key) => key in record)
	if (kinds.length !== 1) return 'must hold exactly one of address, hostPattern or pathPattern'
	const kind = kinds[0] as string
	const extra = Object.keys(record).find(
		(key) => key !== kind && !(kind === 'address' && key === 'ref'),
	)
	if (extra !== undefined) return `has "${extra}", which a ${kind} entry does not take`
	if (kind !== 'address') {
		const problem = patternProblem(record[kind])
		return problem === undefined ? undefined : `${kind} ${problem}`
	}
	const address = record.address
	if (typeof address !== 'string' || address.trim() === '' || address.length > 300)
		return 'address must be a marketplace address such as owner/repo or host/path'
	if (record.ref === undefined) return undefined
	if (typeof record.ref !== 'string') return 'ref must be a branch, tag or commit id'
	const written = address.trim()
	if (written.startsWith('*') || isPathEntry(written) || !written.includes('/'))
		return REF_ENTRY_HINT
	return refProblem(record.ref)
}

/** Whether `entries` name this source. */
export function matchesPolicyList(
	source: SourceLike,
	entries: readonly PolicyEntry[] | undefined,
	mode: Direction = 'block',
): boolean {
	if (entries === undefined || entries.length === 0) return false
	const target = targetOf(source)
	return entries.some((entry) => entryMatches(entry, target, mode))
}

/** Whether the block list names this source. */
export function isBlockedSource(
	source: SourceLike,
	blocked: readonly PolicyEntry[] | undefined,
): boolean {
	return matchesPolicyList(source, blocked, 'block')
}

/** Why the policy refuses a marketplace source, or `undefined` when it admits it. */
export function sourceRefusal(source: SourceLike, policy: SourcePolicy): Refusal | undefined {
	if (matchesPolicyList(source, policy.blocked, 'block')) return 'blocked'
	if (policy.allowed !== undefined && !matchesPolicyList(source, policy.allowed, 'allow'))
		return 'not-allowed'
	return undefined
}
