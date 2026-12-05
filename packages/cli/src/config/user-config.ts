/**
 * Write one key of the user config (`$NAMZU_HOME/config.yaml`), keeping the
 * rest of the file — comments, order, other keys — as the operator wrote it.
 *
 * For switches the operator flips from the terminal (`/skills save off`).
 * The file is parsed as a YAML document, the one path is set, and the result
 * is written through a temporary file and a rename. A file that does not
 * parse is refused rather than rewritten: rewriting it would drop whatever
 * the operator was in the middle of writing.
 *
 * The terminal and the Desktop engine both write this file, so each change
 * holds `config.yaml.lock` from its read to its rename, and the file as it was
 * is copied to `backups/config.yaml.backup.<ms>` first.
 */

import {
	chmodSync,
	closeSync,
	existsSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { platform } from 'node:os'
import { dirname, join } from 'node:path'
import { backupStateFile } from '@namzu/sdk'
import { Document, isMap, isScalar, parseDocument } from 'yaml'

import {
	CredentialStoreError,
	restrictToOwner,
} from '../integrations/providers/credential-store.js'
import { resolveNamzuHome } from '../integrations/state/home.js'
import {
	newestStateBackup,
	recoveryCopySentence,
	withStateFileLock,
} from '../integrations/state/state-file.js'
import { temporaryNameFor } from '../temp-name.js'

export interface UserConfigWriteOptions {
	/** Override the user's home dir (testing). */
	readonly home?: string
	readonly env?: NodeJS.ProcessEnv
}

export function userConfigPath(opts: UserConfigWriteOptions = {}): string {
	return join(
		resolveNamzuHome({ ...(opts.home ? { home: opts.home } : {}), env: opts.env ?? process.env }),
		'config.yaml',
	)
}

/**
 * The refusal for a user config that does not read as settings, naming the
 * newest recovery copy when there is one. The file itself is left as it is.
 */
export function unreadableUserConfig(file: string, problem: string): Error {
	const copy = newestStateBackup(dirname(file), file)
	const recovery = copy ? ` ${recoveryCopySentence(file, copy, (path) => path)}` : ''
	return new Error(`${file} ${problem}; fix it first.${recovery}`)
}

function parseProblem(doc: Document): string | undefined {
	if (doc.errors.length > 0) return `is not valid YAML (${doc.errors[0]?.message ?? 'parse error'})`
	if (doc.contents !== null && !isMap(doc.contents)) return 'is not a mapping of settings'
	return undefined
}

function readWritableDocument(file: string): Document {
	const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
	const doc = text.trim().length > 0 ? parseDocument(text) : new Document({})
	const root = doc.contents
	// A document marker or an explicit YAML null can produce a scalar node.
	// The config loader treats both as empty settings.
	if (isScalar(root) && root.value === null) {
		const mapping = doc.createNode({})
		mapping.commentBefore = [root.commentBefore, root.comment].filter(Boolean).join('\n') || null
		doc.contents = mapping
	}
	const problem = parseProblem(doc)
	if (problem) throw unreadableUserConfig(file, problem)
	return doc
}

/**
 * Run `operation` holding the user config's lock, so a change that reads the
 * file, checks it and then writes it is one change. The writers below take the
 * same lock inside, which is re-entrant, so they can be called from here.
 */
export function withUserConfigLock<T>(operation: () => T, opts: UserConfigWriteOptions = {}): T {
	return withStateFileLock(userConfigPath(opts), operation)
}

/**
 * Set `path` (for example `['skills', 'suggest']`) to `value` in the user
 * config and return the file written. Throws with a sentence naming the file
 * when it cannot be read as YAML or written.
 */
export function setUserConfigValue(
	path: readonly string[],
	value: unknown,
	opts: UserConfigWriteOptions = {},
): string {
	const file = userConfigPath(opts)
	return withStateFileLock(file, () => setValue(file, path, value))
}

function setValue(file: string, path: readonly string[], value: unknown): string {
	const doc = readWritableDocument(file)
	for (let depth = 1; depth < path.length; depth += 1) {
		const parent = doc.getIn(path.slice(0, depth), true)
		if (parent !== undefined && parent !== null && !isMap(parent)) {
			throw new Error(`${file}: ${path.slice(0, depth).join('.')} is not a mapping; fix it first`)
		}
	}
	doc.setIn(path, value)
	writePrivateUserConfig(file, doc)
	return file
}

/**
 * Change the user config as one document: `change` edits it in place (set and delete paths, as a
 * YAML document keeps comments and order) and the result is written once, so an edit that touches
 * several keys is never left half done. A file that does not parse is refused, not rewritten.
 */
export function editUserConfigDocument(
	change: (doc: Document) => void,
	opts: UserConfigWriteOptions = {},
): string {
	const file = userConfigPath(opts)
	return withStateFileLock(file, () => editDocument(file, change))
}

function editDocument(file: string, change: (doc: Document) => void): string {
	const doc = readWritableDocument(file)
	change(doc)
	writePrivateUserConfig(file, doc)
	return file
}

/** Remove one user-owned setting while preserving the rest of the YAML document. */
export function deleteUserConfigValue(
	path: readonly string[],
	opts: UserConfigWriteOptions = {},
): boolean {
	const file = userConfigPath(opts)
	return withStateFileLock(file, () => deleteValue(file, path))
}

function deleteValue(file: string, path: readonly string[]): boolean {
	if (!existsSync(file)) return false
	const doc = readWritableDocument(file)
	for (let depth = 1; depth < path.length; depth += 1) {
		const parent = doc.getIn(path.slice(0, depth), true)
		if (parent === undefined || parent === null) return false
		if (!isMap(parent)) {
			throw new Error(`${file}: ${path.slice(0, depth).join('.')} is not a mapping; fix it first`)
		}
	}
	if (!doc.hasIn(path)) return false
	doc.deleteIn(path)
	// A block this removal left empty goes with it, so the file does not keep a bare `tui: {}`.
	for (let depth = path.length - 1; depth >= 1; depth -= 1) {
		const parentPath = path.slice(0, depth)
		const parent = doc.getIn(parentPath, true)
		if (!isMap(parent) || parent.items.length > 0) break
		doc.deleteIn(parentPath)
	}
	writePrivateUserConfig(file, doc)
	return true
}

/** What the Windows write path asks of the machine; a test supplies a fake for each step. */
export interface UserConfigWriteIo {
	readonly platform: () => NodeJS.Platform
	/** Make a path private to the current account and prove it (the Windows ACL step). */
	readonly restrict: (path: string) => void
	readonly rename: (from: string, to: string) => void
	/** Clear the read-only attribute of a file. */
	readonly makeWritable: (file: string) => void
	/** Wait before asking again. */
	readonly pause: (ms: number) => void
}

const REAL_IO: UserConfigWriteIo = {
	platform,
	restrict: restrictToOwner,
	rename: renameSync,
	makeWritable: (file) => chmodSync(file, 0o666),
	pause: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
}

/** Windows answers these while another program still holds the file; they pass on their own. */
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY'])
const ACL_ATTEMPTS = 3
const RENAME_ATTEMPTS = 6

export type UserConfigWriteProblem = 'private-folder' | 'private-file' | 'in-use' | 'read-only'

/**
 * A settings file Namzu could not write on a machine that would not let it, with the reason and
 * what to do about it. The message is a finished sentence for a person.
 */
export class UserConfigWriteError extends Error {
	override readonly name = 'UserConfigWriteError'
	constructor(
		readonly file: string,
		readonly problem: UserConfigWriteProblem,
		/** True when Windows did not answer, so asking again later may work. */
		readonly transient: boolean,
		options?: { readonly cause?: unknown },
	) {
		super(
			writeSentence(file, problem, transient, (path) => path),
			options,
		)
	}
	sentence(show: (path: string) => string): string {
		return writeSentence(this.file, this.problem, this.transient, show)
	}
}

function writeSentence(
	file: string,
	problem: UserConfigWriteProblem,
	transient: boolean,
	show: (path: string) => string,
): string {
	const name = show(file)
	const folder = show(dirname(file))
	switch (problem) {
		case 'private-folder':
		case 'private-file': {
			const what = problem === 'private-folder' ? `the folder ${folder}` : name
			return transient
				? `Windows did not answer when Namzu asked it to make ${what} private to your account, so ${name} was not changed. A security tool or a busy disk can cause that. Try again in a moment.`
				: `${what[0]?.toUpperCase()}${what.slice(1)} gives other accounts access that Namzu cannot remove, so ${name} was not changed. Ask your administrator to remove that access, or set NAMZU_HOME to a folder inside your own profile and move your settings there.`
		}
		case 'in-use':
			return `Another program is holding ${name} (a cloud-sync folder such as OneDrive, an antivirus scan or an editor), so it was not changed. Close it or pause syncing, then try again.`
		case 'read-only':
			return `${name} is read-only or you are not allowed to replace it, so it was not changed. Clear Read-only in its Properties, or ask your administrator, then try again.`
	}
}

function restrictWithRetry(
	io: UserConfigWriteIo,
	path: string,
	file: string,
	problem: 'private-folder' | 'private-file',
): void {
	for (let attempt = 1; ; attempt += 1) {
		try {
			io.restrict(path)
			return
		} catch (error) {
			if (!(error instanceof CredentialStoreError)) throw error
			// Windows that did not answer is asked again, briefly; one that answered "other accounts
			// have access" will answer the same again.
			if (error.transient && attempt < ACL_ATTEMPTS) {
				io.pause(100 * attempt)
				continue
			}
			throw new UserConfigWriteError(file, problem, error.transient, { cause: error })
		}
	}
}

function renameIntoPlace(io: UserConfigWriteIo, temp: string, file: string): void {
	let clearedReadOnly = false
	for (let attempt = 1; ; attempt += 1) {
		try {
			io.rename(temp, file)
			return
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code ?? ''
			if (!HELD.has(code)) throw error
			if (attempt < RENAME_ATTEMPTS) {
				io.pause(25 * attempt)
				continue
			}
			// Still refused after the wait: a read-only attribute on the old file is the one cause
			// Namzu can clear itself, once.
			if (!clearedReadOnly && existsSync(file)) {
				clearedReadOnly = true
				try {
					io.makeWritable(file)
					io.rename(temp, file)
					return
				} catch {
					// Fall through to the sentence below.
				}
			}
			throw new UserConfigWriteError(file, code === 'EBUSY' ? 'in-use' : 'read-only', false, {
				cause: error,
			})
		}
	}
}

/** Replacing an old config must never carry its broad mode onto a secret-bearing copy. */
function writePrivateUserConfig(file: string, doc: Document): void {
	writePrivateUserConfigWith(file, doc, REAL_IO)
}

/** Exported for its tests: the write with the Windows steps behind `io`. */
export function writePrivateUserConfigWith(
	file: string,
	doc: Document,
	io: UserConfigWriteIo,
): void {
	const parent = dirname(file)
	mkdirSync(parent, { recursive: true, mode: 0o700 })
	const windows = io.platform() === 'win32'
	if (windows) {
		const entry = lstatSync(parent)
		if (entry.isSymbolicLink() || !entry.isDirectory()) {
			throw new Error(`User config directory must be a real directory: ${parent}`)
		}
		// POSIX 0600 has no ACL meaning on Windows. Secure the parent before
		// opening a temp file and prove that file private while it is still empty.
		restrictWithRetry(io, parent, file, 'private-folder')
	}
	// The settings as they were, kept in backups/ before they are replaced.
	backupStateFile(file, { home: parent })
	const temp = temporaryNameFor(file)
	let fd: number | undefined
	try {
		fd = openSync(temp, 'wx', 0o600)
		if (windows) restrictWithRetry(io, temp, file, 'private-file')
		else io.restrict(temp)
		writeFileSync(fd, doc.toString())
		fsyncSync(fd)
		closeSync(fd)
		fd = undefined
		if (windows) restrictWithRetry(io, temp, file, 'private-file')
		else io.restrict(temp)
		renameIntoPlace(io, temp, file)
	} catch (error) {
		if (fd !== undefined) {
			try {
				closeSync(fd)
			} catch {
				// The file remains private; still try to remove its name.
			}
		}
		try {
			rmSync(temp, { force: true })
		} catch (cleanupError) {
			throw new Error(`Private user-config temporary file could not be removed: ${temp}`, {
				cause: new AggregateError([error, cleanupError]),
			})
		}
		throw error
	}
}
