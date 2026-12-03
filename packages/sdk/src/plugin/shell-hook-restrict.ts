/**
 * Limiting what a hook's answer may do.
 *
 * A host that cannot vouch for the code behind a hook may still want its
 * refusals and its notes to the model. `ShellHookOptions.restrictVerdicts`
 * keeps those and drops every answer that widens what the session may do:
 *
 * - an `allow` (a hook's `permissionDecision: allow`, `decision: approve`, a
 *   module's `allow: true`) stands in for no one's yes; `ask` is kept, since it
 *   only sends the call to a person;
 * - `updatedInput` does not rewrite the call;
 * - `retry` does not run a call again;
 * - an elicitation answer does not stand in for the person's;
 * - a worktree folder, files to watch and a retryable mark are not taken.
 *
 * Kept: `deny`, `block`, `skip`, `error`, `halt`, `additionalContext`
 * (`context`, `annotate`), notices, and a replacement of a tool's result
 * (which only narrows what the model reads; a guard that failed closed
 * answers with one).
 */

import type { PluginHookResult } from '../types/plugin/index.js'
import type { Logger } from '../utils/logger.js'

/** What a restricted answer was stripped of, named for the log. */
function dropped(result: PluginHookResult): string[] {
	const names: string[] = []
	if (result.action === 'modify') names.push('updatedInput')
	if (result.action === 'retry') names.push('retry')
	if ('permission' in result && result.permission?.decision === 'allow') names.push('allow')
	if ('elicitation' in result && result.elicitation !== undefined) names.push('elicitation')
	if ('worktreePath' in result && result.worktreePath !== undefined) names.push('worktreePath')
	if ('watchPaths' in result && result.watchPaths !== undefined) names.push('watchPaths')
	if ('retryable' in result && result.retryable !== undefined) names.push('retryable')
	return names
}

/**
 * `result` as a restricted host accepts it. A verdict that only narrows is
 * returned as it came; one that widens is returned without the widening part.
 */
export function restrictHookVerdict(
	result: PluginHookResult,
	log: Logger,
	where: { readonly event: string; readonly command: string },
): PluginHookResult {
	const names = dropped(result)
	if (names.length === 0) return result
	log.warn('a hook answer was narrowed by the host', {
		'namzu.hook.event': where.event,
		'namzu.hook.command': where.command,
		'namzu.hook.dropped': names.join(','),
	})
	if (result.action === 'retry') return { action: 'continue' }
	const { elicitation, worktreePath, watchPaths, retryable, ...rest } = result as PluginHookResult &
		Record<string, unknown>
	const kept = rest as Record<string, unknown>
	if (kept.action === 'modify') {
		kept.action = 'continue'
		kept.input = undefined
	}
	const permission = kept.permission as { decision: string } | undefined
	if (permission?.decision === 'allow') kept.permission = undefined
	for (const key of Object.keys(kept)) if (kept[key] === undefined) delete kept[key]
	return kept as PluginHookResult
}
