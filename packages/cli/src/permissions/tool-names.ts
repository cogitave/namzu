/**
 * The name a permission rule is written under, resolved to the name the tool
 * is registered under.
 *
 * Built-in tool names are lower-case snake_case (`web_fetch`), apart from the
 * delegation tool, `Agent`. A person writes `WebFetch`, `webfetch` or `agent`;
 * the gate compares names exactly, so a rule left in the spelling it was
 * written in decides nothing, and a deny that decides nothing is a hole. The
 * lookup is case-insensitive and ignores underscores, and answers with the
 * registered name. A server's tool (`mcp__server__tool`) is exact.
 */

import { WEB_FETCH_TOOL_NAME, WEB_SEARCH_TOOL_NAME, getBuiltinTools } from '@namzu/sdk'

/** Registered names that are not lower-case, which no case rule could derive. */
export const AGENT_TOOL_NAME = 'Agent'

let registered: ReadonlyMap<string, string> | undefined

function squash(name: string): string {
	return name.replaceAll('_', '').toLowerCase()
}

function registry(): ReadonlyMap<string, string> {
	if (registered === undefined) {
		const byKey = new Map<string, string>()
		for (const tool of getBuiltinTools()) byKey.set(squash(tool.name), tool.name)
		for (const name of [AGENT_TOOL_NAME, WEB_FETCH_TOOL_NAME, WEB_SEARCH_TOOL_NAME]) {
			byKey.set(squash(name), name)
		}
		registered = byKey
	}
	return registered
}

/** `WebFetch` becomes `web_fetch`, `agent` becomes `Agent`; unknown names keep their own spelling. */
export function canonicalToolName(written: string): string {
	if (written.startsWith('mcp__')) return written
	const known = registry().get(squash(written))
	if (known !== undefined) return known
	if (/^[a-z]/.test(written)) return written
	return written.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
}
