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
 *    (a local source is named by its path, and `/` names every one).
 */

import { realpathSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { domainToASCII } from 'node:url'

import { normalizeAddress } from './source.js'

export interface SourcePolicy {
	/** Entries that refuse a source. */
	readonly blocked?: readonly string[] | undefined
	/** When present, the only sources admitted. */
	readonly allowed?: readonly string[] | undefined
}

export type SourceLike = { readonly source: string; readonly [key: string]: unknown }

export type Refusal = 'blocked' | 'not-allowed'

interface Target {
	/** `host/path` of a remote source. */
	readonly key?: string
	/** The folder or file of a local one, as a comparable path. */
	readonly path?: string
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
	if (process.platform === 'win32' || process.platform === 'darwin') text = text.toLowerCase()
	return text === '' ? '/' : text
}

function targetOf(source: SourceLike): Target {
	if (source.source === 'github')
		return { key: normalizeAddress(`github.com/${String(source.repo)}`) }
	if (source.source === 'git' || source.source === 'url')
		return { key: normalizeAddress(String(source.url)) }
	if (typeof source.path === 'string' && source.path !== '')
		return { path: comparablePath(source.path) }
	return {}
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

function entryMatches(raw: string, target: Target): boolean {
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

/** Whether `entries` name this source. */
export function matchesPolicyList(
	source: SourceLike,
	entries: readonly string[] | undefined,
): boolean {
	if (entries === undefined || entries.length === 0) return false
	const target = targetOf(source)
	return entries.some((entry) => entryMatches(entry, target))
}

/** Whether the block list names this source. */
export function isBlockedSource(
	source: SourceLike,
	blocked: readonly string[] | undefined,
): boolean {
	return matchesPolicyList(source, blocked)
}

/** Why the policy refuses a marketplace source, or `undefined` when it admits it. */
export function sourceRefusal(source: SourceLike, policy: SourcePolicy): Refusal | undefined {
	if (matchesPolicyList(source, policy.blocked)) return 'blocked'
	if (policy.allowed !== undefined && !matchesPolicyList(source, policy.allowed))
		return 'not-allowed'
	return undefined
}
