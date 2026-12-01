/**
 * What a person types after `marketplace add`, and what a catalog entry says
 * its plugin's source is, read into plain values. Nothing here touches the
 * disk or the network: the parser runs first, the fetchers act on its result.
 *
 * Marketplace addresses are read in a fixed order: the scp-like ssh form
 * (`user@host:path[.git][#ref]`), then `https://`, then a local path (handled
 * by the caller, it needs the disk), then `owner/repo[#ref|@ref]` for GitHub.
 * Every ref, path and host that ends up in a command line is checked here so a
 * value can never be taken for an option.
 */

import { domainToASCII } from 'node:url'

import { isPrivateAddress } from '@namzu/sdk'

export type MarketplaceSource =
	| {
			readonly source: 'github'
			readonly repo: string
			readonly ref?: string
			readonly sparsePaths?: readonly string[]
	  }
	| {
			readonly source: 'git'
			readonly url: string
			readonly ref?: string
			readonly sparsePaths?: readonly string[]
	  }
	| { readonly source: 'url'; readonly url: string }

export type RemoteAddress =
	| {
			readonly ok: true
			readonly form: 'github' | 'git' | 'https'
			readonly source: MarketplaceSource
	  }
	| { readonly ok: false; readonly message: string }

export const NOT_AN_ADDRESS =
	'Not a marketplace address. Use owner/repo, an https:// address, or a folder path.'

const KNOWN_GIT_HOSTS = ['github.com', 'gitlab.com', 'bitbucket.org']
/**
 * Hosts that serve the content of a GitHub repository under another name; each is read as
 * `github.com`, so a policy that names the repository covers it. `ssh.github.com` is GitHub's
 * ssh-over-443 front, `api` hosts carry the repository under `/repos/`.
 */
const GITHUB_CONTENT_HOSTS: Readonly<Record<string, 'api' | 'content'>> = {
	'codeload.github.com': 'content',
	'raw.githubusercontent.com': 'content',
	'raw.github.com': 'content',
	'ssh.github.com': 'content',
	'api.github.com': 'api',
}
const SCP_FORM = /^([A-Za-z0-9_][\w.-]*)@([A-Za-z0-9][\w.-]*):([^\s\\]+)$/
const SHORTHAND = /^([\w][\w.-]*)\/([\w][\w.-]*?)(?:\.git)?(?:[#@](.+))?$/
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/** A full commit id: a ref that pins and is fetched by id. */
export function isCommitId(value: string): boolean {
	return COMMIT_ID.test(value)
}

/** Why a ref may not be used, or `undefined` when it is fine. A ref never starts with a dash. */
export function refProblem(ref: string): string | undefined {
	if (
		!/^[A-Za-z0-9_][A-Za-z0-9._/+-]{0,199}$/.test(ref) ||
		ref.includes('..') ||
		ref.includes('//') ||
		ref.endsWith('/') ||
		ref.endsWith('.') ||
		ref.endsWith('.lock')
	)
		return `"${ref}" is not a branch, tag or commit name Namzu will pass to Git.`
	return undefined
}

/** Why a path inside a repository may not be used, or `undefined`. */
export function repoPathProblem(path: string): string | undefined {
	if (
		path === '' ||
		path.length > 300 ||
		path.startsWith('/') ||
		path.startsWith('-') ||
		path.startsWith('~') ||
		/^[A-Za-z]:/.test(path) ||
		path.includes('\\') ||
		// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
		/[\u0000-\u001f\u007f]/.test(path) ||
		path.split('/').some((part) => part === '..' || part === '.' || part === '')
	)
		return `"${path}" is not a folder inside the repository (no .., no absolute path).`
	return undefined
}

function splitRef(value: string): { base: string; ref?: string } {
	const at = value.indexOf('#')
	if (at < 0) return { base: value }
	return { base: value.slice(0, at), ref: value.slice(at + 1) }
}

/**
 * The remote forms, after the local-path form has been ruled out by the
 * caller. `https://` addresses with sign-in details, a query or a page inside
 * a repository are refused here too.
 */
export function parseRemoteAddress(input: string): RemoteAddress {
	const value = input.trim()
	if (value === '' || value.startsWith('-') || /\s/.test(value))
		return { ok: false, message: NOT_AN_ADDRESS }
	const scp = SCP_FORM.exec(splitRef(value).base)
	if (scp !== null) {
		const { base, ref } = splitRef(value)
		if (ref !== undefined) {
			const problem = refProblem(ref)
			if (problem !== undefined) return { ok: false, message: problem }
		}
		return {
			ok: true,
			form: 'git',
			source: { source: 'git', url: base, ...(ref !== undefined ? { ref } : {}) },
		}
	}
	if (/^https:\/\//i.test(value)) return parseHttps(value)
	const short = SHORTHAND.exec(value)
	if (short !== null && !value.includes(':')) {
		const [, owner, repo, ref] = short as unknown as [string, string, string, string | undefined]
		if (owner === '.' || owner === '..' || repo === '.' || repo === '..')
			return { ok: false, message: NOT_AN_ADDRESS }
		if (ref !== undefined) {
			const problem = refProblem(ref)
			if (problem !== undefined) return { ok: false, message: problem }
		}
		return {
			ok: true,
			form: 'github',
			source: { source: 'github', repo: `${owner}/${repo}`, ...(ref !== undefined ? { ref } : {}) },
		}
	}
	if (value.includes('/') && !value.includes(':'))
		return {
			ok: false,
			message: `'${value.slice(0, 80)}' is not a valid GitHub owner/repo shorthand. For a Git repository use its full https:// address. For a hosted marketplace.json use its https:// address. For a folder on this computer start with ./ or use an absolute path.`,
		}
	return { ok: false, message: NOT_AN_ADDRESS }
}

function parseHttps(value: string): RemoteAddress {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
	if (/[\\\u0000-\u001f\u007f]/.test(value)) return { ok: false, message: NOT_AN_ADDRESS }
	const { base, ref } = splitRef(value)
	let url: URL
	try {
		url = new URL(base)
	} catch {
		return { ok: false, message: NOT_AN_ADDRESS }
	}
	if (url.username !== '' || url.password !== '' || url.search !== '')
		return {
			ok: false,
			message: 'Remove the sign-in details from the address; Namzu uses your own Git setup.',
		}
	if (ref !== undefined) {
		const problem = refProblem(ref)
		if (problem !== undefined) return { ok: false, message: problem }
	}
	const host = url.hostname.toLowerCase()
	const path = url.pathname.replace(/\/+$/, '')
	if (host === 'github.com' && /\/(tree|blob)\//.test(path))
		return {
			ok: false,
			message: 'Use the repository address (owner/repo), not a page inside it.',
		}
	const isGit = path.endsWith('.git') || path.includes('/_git/')
	const hosted = KNOWN_GIT_HOSTS.includes(host)
		? /^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(path)
		: null
	if (hosted !== null && host === 'github.com')
		return {
			ok: true,
			form: 'https',
			source: {
				source: 'github',
				repo: `${hosted[1]}/${hosted[2]}`,
				...(ref !== undefined ? { ref } : {}),
			},
		}
	if (isGit || hosted !== null) {
		const clean =
			hosted !== null
				? `https://${host}/${hosted[1]}/${hosted[2]}.git`
				: `https://${host}${url.port ? `:${url.port}` : ''}${path}`
		return {
			ok: true,
			form: 'https',
			source: { source: 'git', url: clean, ...(ref !== undefined ? { ref } : {}) },
		}
	}
	if (ref !== undefined)
		return {
			ok: false,
			message: 'A hosted marketplace.json address takes no #ref: it is one file, not a repository.',
		}
	return {
		ok: true,
		form: 'https',
		source: { source: 'url', url: `https://${host}${url.port ? `:${url.port}` : ''}${path}` },
	}
}

/** The address Git is given for a marketplace source. */
export function gitUrlOf(source: Extract<MarketplaceSource, { source: 'github' | 'git' }>): string {
	return source.source === 'github' ? `https://github.com/${source.repo}.git` : source.url
}

/** How a source is named to a person. */
export function describeSource(source: {
	readonly source: string
	readonly [key: string]: unknown
}): string {
	switch (source.source) {
		case 'github':
			return `github.com/${String(source.repo)}`
		case 'git':
		case 'url':
			return String(source.url)
		default:
			return String(source.path ?? source.source)
	}
}

/**
 * An address as `host/path`: lowercase, no scheme, sign-in details or port, no
 * trailing dot on the host, no `www.` on a well-known host, repeated slashes
 * collapsed, no `.git` and no trailing slash. `ssh://git@host/x`, `host:443/x`
 * and the scp form all read the same as `https://host/x`, so a block-list
 * entry cannot be got around by spelling.
 */
export function normalizeAddress(text: string): string {
	let value = text.trim()
	const scp = /^[^@/\s]+@([^:/\s]+):\/?(.+)$/.exec(value)
	let host: string
	let path: string
	if (scp !== null && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
		host = scp[1] as string
		path = scp[2] as string
	} else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
		try {
			const url = new URL(value)
			// What would be contacted is the host Git reads, which a backslash can make differ from the
			// URL parser's; a block or allow entry is compared with that one.
			host = gitStyleHost(value) ?? url.hostname
			path = url.pathname
		} catch {
			value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
			const at = value.indexOf('/')
			host = at < 0 ? value : value.slice(0, at)
			path = at < 0 ? '' : value.slice(at)
		}
	} else {
		const at = value.indexOf('/')
		host = at < 0 ? value : value.slice(0, at)
		path = at < 0 ? '' : value.slice(at)
	}
	host = host
		.replace(/^[^@]*@/, '')
		.replace(/:\d*$/, '')
		.toLowerCase()
		.replace(/\.+$/, '')
	// A host written in Unicode reads as the punycode the URL parser makes of it, so an entry and
	// an address agree whichever way each was typed.
	if (/[^\u0020-\u007e]/.test(host)) host = domainToASCII(host) || host
	if (host.startsWith('www.') && KNOWN_GIT_HOSTS.includes(host.slice(4))) host = host.slice(4)
	const alias = Object.hasOwn(GITHUB_CONTENT_HOSTS, host) ? GITHUB_CONTENT_HOSTS[host] : undefined
	if (alias !== undefined) {
		host = 'github.com'
		// The API names a repository as `/repos/<owner>/<repo>/...`.
		if (alias === 'api') path = path.replace(/^\/repos(?=\/)/i, '')
	}
	try {
		path = decodeURIComponent(path)
	} catch {
		// Kept as written.
	}
	path = path
		.toLowerCase()
		.replace(/\/{2,}/g, '/')
		.replace(/\/+$/, '')
		.replace(/\.git$/, '')
		.replace(/\/+$/, '')
	// Every address on GitHub that belongs to one repository (a page, an archive, a release asset)
	// is read as that repository, so a block entry for the repository covers each way into it.
	if (host === 'github.com') {
		const segments = path.split('/').filter((part) => part !== '')
		if (segments.length > 2) path = `/${segments.slice(0, 2).join('/')}`.replace(/\.git$/, '')
	}
	return `${host}${path.startsWith('/') || path === '' ? '' : '/'}${path}`
}

// ---------------------------------------------------------------------------
// Plugin entry sources
// ---------------------------------------------------------------------------

export type RemoteEntrySource =
	| { readonly kind: 'github'; readonly repo: string; readonly ref?: string; readonly sha?: string }
	| { readonly kind: 'git'; readonly url: string; readonly ref?: string; readonly sha?: string }
	| {
			readonly kind: 'git-subdir'
			readonly url: string
			readonly path: string
			readonly ref?: string
			readonly sha?: string
	  }
	| { readonly kind: 'archive'; readonly url: string; readonly sha256?: string }

export type EntrySourceRead =
	| { readonly ok: true; readonly source: RemoteEntrySource }
	| { readonly ok: false; readonly unsupported: boolean; readonly reason: string }

const SHA256 = /^[0-9a-f]{64}$/i
const INSIDE_HOST = "it names a host inside this computer's own network"

/** Whether a host written as an address (or `localhost`) is inside this computer's own network. */
export function isInsideHost(host: string): boolean {
	const bare = host
		.toLowerCase()
		.replace(/^\[|\]$/g, '')
		.replace(/\.+$/, '')
	if (bare === 'localhost' || bare.endsWith('.localhost')) return true
	// An address in any spelling the URL parser reads (`2130706433`, `0x7f.1`) is checked as it reads it.
	let canonical = bare
	if (/^[0-9a-fx.]+$/i.test(bare) || bare.includes(':')) {
		try {
			canonical = new URL(`http://${bare.includes(':') ? `[${bare}]` : bare}/`).hostname.replace(
				/^\[|\]$/g,
				'',
			)
		} catch {
			return false
		}
	}
	return isPrivateAddress(canonical)
}

/**
 * The host the way Git and curl read it: the text after the last `@` of the authority, which
 * ends at the first `/`, `?` or `#`, without a port. The URL parser reads some spellings
 * differently (a backslash ends its authority, Git's does not), so the two are compared.
 */
export function gitStyleHost(url: string): string | undefined {
	const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url)
	if (match === null) return undefined
	let host = (match[1] as string).slice((match[1] as string).lastIndexOf('@') + 1)
	if (host.startsWith('[')) {
		const close = host.indexOf(']')
		host = close < 0 ? host : host.slice(0, close + 1)
	} else {
		host = host.replace(/:[^:]*$/, '')
	}
	host = host.toLowerCase().replace(/\.+$/, '')
	if (/[^\u0020-\u007e]/.test(host)) host = domainToASCII(host) || host
	return host
}

/** Whether the URL parser and Git would read different hosts out of this address. */
function hostsDiffer(url: string, parsedHostname: string): boolean {
	const git = gitStyleHost(url)
	if (git === undefined) return true
	let parsed = parsedHostname.toLowerCase().replace(/\.+$/, '')
	if (/[^\u0020-\u007e]/.test(parsed)) parsed = domainToASCII(parsed) || parsed
	return git !== parsed
}

/** Why a git address (not a person's typing: a catalog's) may not be used, or `undefined`. */
export function gitUrlProblem(url: string, allowFile: boolean): string | undefined {
	if (url.startsWith('-') || /\s/.test(url)) return 'it is not a Git address'
	// A backslash or a control character is read one way by the URL parser and another by Git, so
	// every check made on the parsed host could be about a different host than the one contacted.
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
	if (/[\\\u0000-\u001f\u007f]/.test(url)) return 'it is not a Git address'
	const scpHost = SCP_FORM.exec(url)
	if (scpHost !== null) {
		if (!allowFile && isInsideHost(scpHost[2] as string)) return INSIDE_HOST
		return undefined
	}
	if (/^https:\/\//i.test(url) || /^ssh:\/\//i.test(url)) {
		let parsed: URL
		try {
			parsed = new URL(url)
		} catch {
			return 'it is not a Git address'
		}
		if (parsed.password !== '' || (parsed.protocol === 'https:' && parsed.username !== ''))
			return 'it has sign-in details in it'
		if (parsed.hostname === '' || parsed.hostname.startsWith('-')) return 'it names no host'
		if (!allowFile && isInsideHost(parsed.hostname)) return INSIDE_HOST
		if (hostsDiffer(url, parsed.hostname)) return 'it is not a Git address'
		if (parsed.protocol === 'ssh:') {
			let user = parsed.username
			try {
				user = decodeURIComponent(user)
			} catch {
				return 'it has sign-in details Namzu cannot read'
			}
			// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
			if (user.startsWith('-') || /[\u0000-\u001f\u007f\s]/.test(user))
				return 'its user name is not one Namzu will pass to Git'
		}
		return undefined
	}
	if (allowFile && (url.startsWith('/') || /^file:\/\//i.test(url))) return undefined
	return 'only https and ssh addresses are accepted'
}

/** Read a catalog entry's `source` mapping into a source Namzu can fetch, or the reason it cannot. */
export function parseEntrySource(
	name: string,
	source: Readonly<Record<string, unknown>>,
	entry: Readonly<Record<string, unknown>>,
	allowFile = false,
): EntrySourceRead {
	const kind = typeof source.source === 'string' ? source.source : ''
	const invalid = (reason: string): EntrySourceRead => ({ ok: false, unsupported: false, reason })
	const text = (value: unknown): string | undefined =>
		typeof value === 'string' && value !== '' ? value : undefined
	if (kind === 'npm' || kind === 'command' || kind === '')
		return {
			ok: false,
			unsupported: true,
			reason: `${name} is obtained by ${kind === '' ? 'an unknown means' : kind}, which Namzu does not install: it would run a package manager or another program to get the code.`,
		}
	if (
		kind !== 'github' &&
		kind !== 'url' &&
		kind !== 'git' &&
		kind !== 'git-subdir' &&
		kind !== 'archive'
	)
		return {
			ok: false,
			unsupported: true,
			reason: `${name} is obtained by ${kind}, which Namzu does not install.`,
		}
	if (
		'headers' in entry ||
		'headersHelper' in entry ||
		'headers' in source ||
		'headersHelper' in source
	)
		return {
			ok: false,
			unsupported: true,
			reason: `${name} needs request headers or a helper program to download, which Namzu does not run.`,
		}
	const ref = text(source.ref)
	const sha = text(source.sha)
	if (ref !== undefined) {
		const problem = refProblem(ref)
		if (problem !== undefined) return invalid(`${name}: ${problem}`)
	}
	if (sha !== undefined && !isCommitId(sha.toLowerCase()))
		return invalid(`${name}: the sha pin must be a full 40 or 64 character commit id.`)
	const pins = {
		...(ref !== undefined ? { ref } : {}),
		...(sha !== undefined ? { sha: sha.toLowerCase() } : {}),
	}
	if (kind === 'github') {
		const repo = text(source.repo)
		if (repo === undefined || !/^[\w][\w.-]*\/[\w][\w.-]*$/.test(repo))
			return invalid(`${name}: the GitHub source needs repo as owner/repo.`)
		return { ok: true, source: { kind: 'github', repo, ...pins } }
	}
	if (kind === 'archive') {
		const url = text(source.url)
		if (url === undefined || !/^https:\/\//i.test(url))
			return invalid(`${name}: an archive must be downloaded over https.`)
		let parsed: URL
		try {
			parsed = new URL(url)
		} catch {
			return invalid(`${name}: the archive address is not an address.`)
		}
		if (parsed.username !== '' || parsed.password !== '')
			return invalid(`${name}: remove the sign-in details from the archive address.`)
		const sha256 = text(source.sha256)
		if (sha256 !== undefined && !SHA256.test(sha256))
			return invalid(`${name}: sha256 must be 64 hexadecimal characters.`)
		return {
			ok: true,
			source: {
				kind: 'archive',
				url,
				...(sha256 !== undefined ? { sha256: sha256.toLowerCase() } : {}),
			},
		}
	}
	const url = text(source.url)
	if (url === undefined) return invalid(`${name}: the source has no url.`)
	const problem = gitUrlProblem(url, allowFile)
	if (problem !== undefined) return invalid(`${name}: ${problem}.`)
	if (kind === 'url') return { ok: true, source: { kind: 'git', url, ...pins } }
	const path = text(source.path)
	if (path === undefined) return invalid(`${name}: a git-subdir source needs a path.`)
	const pathProblem = repoPathProblem(path)
	if (pathProblem !== undefined) return invalid(`${name}: ${pathProblem}`)
	return { ok: true, source: { kind: 'git-subdir', url, path, ...pins } }
}
