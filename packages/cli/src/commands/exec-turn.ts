import type { CommandContext } from './types.js'

// Use the original launch context so formatter overrides share the same record.
const started = new WeakSet<CommandContext>()

export function markExecTurnStarted(ctx: CommandContext): void {
	started.add(ctx)
}

export function execTurnStarted(ctx: CommandContext): boolean {
	return started.has(ctx)
}
