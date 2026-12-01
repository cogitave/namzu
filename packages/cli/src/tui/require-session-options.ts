import type { TuiContext } from './types.js'

/**
 * The context fields whose value the shared resolver turns into a session option. A context that
 * carries one of them but no `sessionOptions` was built by hand and would start a conversation
 * that silently ignores it.
 */
const RESOLVED_FIELDS = [
	'mcpServers',
	'hooks',
	'plugins',
	'memory',
	'compaction',
	'workflow',
	'sandbox',
	'decision',
	'web',
	'smallModel',
	'outputStyle',
	'attribution',
	'permissionSettings',
] as const satisfies readonly (keyof TuiContext)[]

/**
 * Throws when a conversation context carries saved settings the resolver maps but was handed no
 * `sessionOptions`, so a forgotten field in a hand-built context fails loudly instead of dropping
 * the settings. The Pal conversation has no resolver call and is exempt.
 */
export function requireSessionOptions(ctx: TuiContext): void {
	if (ctx.sessionOptions || ctx.palId) return
	const carried = RESOLVED_FIELDS.filter((key) => ctx[key] !== undefined)
	if (carried.length === 0) return
	throw new Error(
		`The terminal context carries ${carried.join(', ')} but no sessionOptions: build it from sessionOptionsFromConfig, or those settings never reach the session.`,
	)
}
