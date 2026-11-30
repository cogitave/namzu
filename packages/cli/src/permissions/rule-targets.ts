/**
 * Rules whose subject is one part of a call rather than its serialised input:
 * `Agent(name)` reads the sub-agent type, and `WebFetch(domain:host)` reads the
 * host of the URL.
 *
 * Matched against the whole serialised input, a rule for `Agent(Explore)`
 * fired on any call whose prompt said "explore", and an allow for
 * `domain:example.com` admitted `https://other.test/?r=https://example.com/`
 * and any call whose model-written `prompt` named the host. Here the subject is
 * the field itself, and a URL is parsed before its host is compared.
 */

import type { AuthorizationRule } from '@namzu/sdk'
import { matchesPattern } from './rules.js'
import type { PermissionEffect } from './rules.js'
import { AGENT_TOOL_NAME } from './tool-names.js'

type Verdict = 'allow' | 'deny' | 'review'

function verdictOf(effect: PermissionEffect): Verdict {
	return effect === 'ask' ? 'review' : effect
}

function fieldOf(input: unknown, name: string): string | undefined {
	if (typeof input !== 'object' || input === null) return undefined
	const value = (input as Record<string, unknown>)[name]
	return typeof value === 'string' ? value : undefined
}

/** `Agent(name)`: the call's `subagent_type`; an allow compares it exactly, a deny or ask without regard to case. */
export function agentTypeRule(pattern: string, effect: PermissionEffect): AuthorizationRule {
	const decision = verdictOf(effect)
	const decide = (call: { toolName: string; toolInput: unknown }): Verdict | null => {
		if (call.toolName !== AGENT_TOOL_NAME) return null
		const type = fieldOf(call.toolInput, 'subagent_type')
		// The tool runs its only registered sub-agent when the type is left out,
		// and a rule cannot see the roster. A restriction therefore applies to
		// the unnamed call; an allow never does.
		if (type === undefined) return decision === 'allow' ? null : decision
		// The tool looks a type up exactly as written, so an allow compares it
		// exactly; a restriction also catches a differently cased spelling.
		const same =
			decision === 'allow'
				? matchesPattern(type, pattern)
				: matchesPattern(type.toLowerCase(), pattern.toLowerCase())
		return same ? decision : null
	}
	return {
		type: 'predicate',
		description: `${decision === 'allow' ? 'allowed' : decision === 'deny' ? 'denied' : 'asked about'} by the permission rule Agent(${pattern})`,
		decide,
	}
}

const HOST_PATTERN = /^(?:\*\.)?[a-z0-9_*-]+(?:\.[a-z0-9_*-]+)*$/i

/**
 * The host a fetch pattern names when it is the shape `domain:host` is folded
 * to (`*://host/*`, or `*://host*` for a deny and an ask); undefined for any
 * other pattern, which is then read against the whole URL.
 */
export function fetchHostOf(pattern: string): string | undefined {
	const match = /^\*:\/\/(.+?)(?:\/\*|\*)?$/.exec(pattern)
	const host = match?.[1]
	return host !== undefined && HOST_PATTERN.test(host) ? host.toLowerCase() : undefined
}

/**
 * Whether a URL's host is the one a rule names. An exact host matches only
 * itself. A leading `*.` matches the host's subdomains at any depth, not the
 * bare domain, and a `*` inside a label stays inside that label: wildcards
 * match text between dots only.
 */
export function hostMatches(rule: string, host: string): boolean {
	const bare = host.replace(/\.$/, '').toLowerCase()
	if (!rule.includes('*')) return bare === rule
	const source = rule
		.split('.')
		.map((label, i) =>
			i === 0 && label === '*'
				? '(?:[^.]+\\.)*[^.]+'
				: label.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replaceAll('*', '[^.]*'),
		)
		.join('\\.')
	return new RegExp(`^${source}$`).test(bare)
}

/** `WebFetch(domain:host)`: compares the parsed host of the call's `url`. */
export function fetchHostRule(host: string, effect: PermissionEffect): AuthorizationRule {
	const decision = verdictOf(effect)
	const literal = host.replace(/^\*\./, '')
	const decide = (call: { toolName: string; toolInput: unknown }): Verdict | null => {
		if (call.toolName !== 'web_fetch') return null
		const url = fieldOf(call.toolInput, 'url')
		if (url === undefined) return null
		let parsed: string | undefined
		try {
			parsed = new URL(url.trim()).hostname
		} catch {
			parsed = undefined
		}
		if (parsed !== undefined) return hostMatches(host, parsed) ? decision : null
		// An address that cannot be read has no host to compare. A restriction
		// still applies when the text names the domain; an allow never does.
		return decision !== 'allow' && url.toLowerCase().includes(literal) ? decision : null
	}
	return {
		type: 'predicate',
		description: `${decision === 'allow' ? 'allowed' : decision === 'deny' ? 'denied' : 'asked about'} by the permission rule WebFetch(domain:${host})`,
		decide,
	}
}
