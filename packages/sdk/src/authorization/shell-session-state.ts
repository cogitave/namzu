/**
 * What one shell session has been told about its variables, kept between the
 * lines the session runs.
 *
 * Once a name has the integer attribute (`declare -i`, `typeset -i`,
 * `local -i`, also `-n`), bash evaluates every later value stored into it as
 * arithmetic, and a value such as `a[$(cmd)]` runs `cmd`. The lexer reads one
 * line at a time, so a later line that stores such a value looks harmless on
 * its own. This module keeps the names, and whether the set of names is
 * known at all, for the session; the lexer reads them back (see
 * {@link currentShellAttributes}) and the `bash` tool records into them.
 */

import { AsyncLocalStorage } from 'node:async_hooks'

/** An immutable view of one session's attributes. A new object replaces it on every change. */
export interface ShellAttributes {
	/** Names given the integer (or name-reference) attribute by an earlier line. */
	readonly integers: ReadonlySet<string>
	/**
	 * An earlier line gave the attribute to a name that cannot be known
	 * (`declare -i "$v"`, `declare -i $(…)`, `eval`, `source`): any later
	 * stored value that may hold a subscript is then opaque.
	 */
	readonly unknown: boolean
}

/** Sessions remembered; the oldest is forgotten first. */
const MAX_SESSIONS = 256
const sessions = new Map<string, ShellAttributes>()
const scope = new AsyncLocalStorage<string>()

/**
 * Runs `fn` with `sessionId`'s attributes visible to every line read inside
 * it, however deep the async calls go. Without a session id it runs as is.
 */
export function withShellSession<T>(sessionId: string | undefined, fn: () => T): T {
	if (sessionId === undefined) return fn()
	return scope.run(sessionId, fn)
}

/** The attributes of the session the caller runs in, or undefined when it has recorded none. */
export function currentShellAttributes(): ShellAttributes | undefined {
	const id = scope.getStore()
	return id === undefined ? undefined : sessions.get(id)
}

/** Adds what a line declared to the session's attributes. */
export function noteShellAttributes(
	sessionId: string,
	declared: { readonly integers: readonly string[]; readonly unknown: boolean },
): void {
	if (declared.integers.length === 0 && !declared.unknown) return
	const before = sessions.get(sessionId)
	const integers = new Set(before?.integers)
	for (const name of declared.integers) integers.add(name)
	sessions.delete(sessionId)
	sessions.set(sessionId, {
		integers,
		unknown: (before?.unknown ?? false) || declared.unknown,
	})
	if (sessions.size > MAX_SESSIONS) {
		const oldest = sessions.keys().next().value
		if (oldest !== undefined) sessions.delete(oldest)
	}
}

/** A restarted shell session starts with no attributes. */
export function forgetShellSession(sessionId: string): void {
	sessions.delete(sessionId)
}

/** For tests: forget every session. */
export function forgetAllShellSessions(): void {
	sessions.clear()
}
