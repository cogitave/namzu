import type { TaskHandle } from '../../types/agent/scheduler.js'
import type { SessionEventListener } from '../../types/session/events.js'
import type { ToolContext } from '../../types/tool/index.js'
import type { ToolFacts } from '../../types/tool/presentation.js'

export function delegationFacts(
	handle: TaskHandle,
	description: string,
): Extract<ToolFacts, { kind: 'delegate' }> {
	return {
		kind: 'delegate',
		description: description.slice(0, 240),
		childSessionId: handle.childSessionId,
		childStatus:
			handle.result?.status === 'cancelled'
				? 'canceled'
				: handle.result?.status === 'failed'
					? 'failed'
					: handle.state,
	}
}

export function delegationProgress(context: ToolContext): SessionEventListener {
	return (event) => {
		const message =
			event.type === 'tool_executing'
				? `Running ${event.toolName}`
				: event.type === 'agent_pending' || event.type === 'turn_started'
					? 'Starting delegated work'
					: event.type === 'message_started'
						? 'Writing a reply'
						: undefined
		if (message) {
			context.report?.(message, undefined, {
				childSessionId: event.sessionId,
				childStatus: 'running',
			})
		}
	}
}
