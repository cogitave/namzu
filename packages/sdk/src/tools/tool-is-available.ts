import type { ToolContext } from '../types/tool/index.js'

/** Whether the model can call a follow-up tool in the current step. */
export function toolIsAvailable(context: ToolContext, name: string): boolean {
	const registry = context.toolRegistry
	return (
		registry?.has(name) === true &&
		registry.availability(name) === 'active' &&
		(context.allowedTools === undefined || context.allowedTools.includes(name))
	)
}
