import type { ToolPresenter } from '../../registry/tool/presentation.js'
import { admitToolFacts } from '../../tools/admit-facts.js'
import { admitSearchSample } from '../../tools/search-sample.js'
import { limitOutputWindow } from '../../tools/shell-output-window.js'
import { admitToolImageReferences, toolShowsImages } from '../../tools/tool-images.js'
import type { AcpSessionUpdate, AcpStopReason } from '../../types/acp/index.js'
import type { SessionEvent } from '../../types/session/events.js'
import type { StopReason } from '../../types/session/stop-reason.js'

// Leave room for the notification envelope and its session routing fields.
const MAX_SEARCH_UPDATE_BYTES = 3800

function clipSearchLabel(text: string): string {
	return Array.from(text.slice(0, 120)).slice(0, 60).join('')
}

/**
 * Internal session events, in the peer's vocabulary.
 *
 * Mirrors `bridge/sse/mapper.ts`: one pure function over one event,
 * returning `null` for the events this protocol has no word for. Pure so a
 * test can assert the whole mapping without a turn, and `null` rather than a
 * thrown error because "this protocol does not carry that" is an ordinary
 * answer — a turn emits far more than any one peer surface renders.
 *
 * The registry's presenter supplies the call view, including views for tools
 * from plugins and MCP servers. The computer screen already has a dedicated
 * notification, so its picture is not sent as a generic attachment.
 */

/**
 * The kernel's stop reasons, in the peer's.
 *
 * A table rather than a pass-through, because the two vocabularies are not
 * the same set and a peer receiving a word its own union does not contain
 * cannot render it. Anything unmapped becomes `error` rather than being
 * forwarded: an unrecognised terminal state is a state this bridge does not
 * understand, and saying so is more useful than inventing a word for it.
 */
const STOP_REASONS: Readonly<Record<string, AcpStopReason>> = {
	end_turn: 'end_turn',
	stop_condition: 'end_turn',
	max_iterations: 'max_turns',
	max_tokens: 'max_turns',
	token_budget: 'max_turns',
	cost_limit: 'max_turns',
	cost_unmeasurable: 'error',
	timeout: 'error',
	cancelled: 'cancelled',
	canceled: 'cancelled',
	aborted: 'cancelled',
	paused: 'cancelled',
	guardrail_blocked: 'refused',
	input_guardrail: 'refused',
	output_guardrail: 'refused',
	step_refused: 'refused',
	refused: 'refused',
	plan_rejected: 'refused',
	answer_rejected: 'refused',
	structured_output_failed: 'error',
	output_limit: 'error',
	error: 'error',
	provider_error: 'error',
}

export function toAcpStopReason(reason: StopReason | string | undefined): AcpStopReason {
	if (reason === undefined) return 'end_turn'
	return STOP_REASONS[reason] ?? 'error'
}

function messageIdentity(event: {
	messageId?: string
	turnId?: string
	iteration?: number
}) {
	return {
		...(event.messageId === undefined ? {} : { messageId: event.messageId }),
		...(event.turnId === undefined ? {} : { turnId: event.turnId }),
		...(event.iteration === undefined ? {} : { iteration: event.iteration }),
	}
}

function thoughtIdentity(event: {
	messageId?: string
	turnId?: string
	iteration?: number
	blockIndex?: number
}) {
	return {
		...messageIdentity(event),
		...(event.messageId === undefined || event.blockIndex === undefined
			? {}
			: { blockId: `${event.messageId}:${event.blockIndex}` }),
	}
}

/**
 * One session event as a session update, or `null`.
 *
 * Takes the presenter rather than reaching for a registry, so this stays
 * pure and so a caller with a narrowed registry gets that narrowing.
 */
export function toAcpSessionUpdate(
	event: SessionEvent,
	presenter: ToolPresenter,
): AcpSessionUpdate | null {
	switch (event.type) {
		case 'text_delta':
			return {
				kind: 'agent_message_chunk',
				text: event.text,
				...messageIdentity(event),
				...(event.textPart
					? {
							textPart: {
								id: event.textPart.id,
								...(event.textPart.phase === undefined ? {} : { phase: event.textPart.phase }),
							},
							...(event.textPart.phase === undefined ? {} : { phase: event.textPart.phase }),
						}
					: {}),
			}

		case 'message_completed':
			return {
				kind: 'agent_message',
				status: 'completed',
				...messageIdentity(event),
				stopReason: event.stopReason,
				...(event.content === undefined ? {} : { content: event.content }),
				...(event.textParts
					? {
							textParts: event.textParts.map((part) => ({
								id: part.id,
								text: part.text,
								...(part.phase === undefined ? {} : { phase: part.phase }),
							})),
						}
					: {}),
			}

		case 'reasoning_started':
			return { kind: 'agent_thought', status: 'pending', ...thoughtIdentity(event) }

		case 'reasoning_delta':
			return { kind: 'agent_thought_chunk', text: event.text, ...thoughtIdentity(event) }

		case 'reasoning_completed':
			// Readable text arrived as deltas. Never copy signed or opaque replay material.
			return { kind: 'agent_thought', status: 'completed', ...thoughtIdentity(event) }

		case 'tool_executing':
			return {
				kind: 'tool_call',
				toolCallId: event.toolUseId,
				title: event.toolName,
				status: 'pending',
				view: presenter.presentCall(event.toolName, event.input),
			}

		case 'tool_progress':
			return {
				kind: 'tool_call',
				toolCallId: event.toolUseId,
				title: event.toolName,
				status: 'pending',
				view: { kind: 'generic', label: event.toolName },
				...childFields(event),
				progress: {
					message: event.message,
					...(event.output ? { output: limitOutputWindow(event.output) } : {}),
					...(event.fraction === undefined ? {} : { fraction: event.fraction }),
				},
			}

		case 'tool_completed': {
			let facts = event.facts
			if (facts?.kind === 'delegate') facts = admitToolFacts(facts)
			else if (facts?.kind === 'search' || facts?.kind === 'list') {
				const { sample, ...search } = facts
				const admitted = admitSearchSample(sample)
				facts = admitted ? { ...search, sample: admitted } : search
			}
			const attachments = toolShowsImages(event.toolName)
				? admitToolImageReferences(event.attachments)
				: undefined
			const update = {
				kind: 'tool_call',
				toolCallId: event.toolUseId,
				title: event.toolName,
				// The runtime already presented the result with its real input and
				// data. Older producers may only carry text; keep that fallback.
				status: event.isError === true ? 'failed' : 'completed',
				...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
				...(facts?.kind === 'delegate' ? childFields(facts) : {}),
				...(facts === undefined ? {} : { facts }),
				...(attachments ? { attachments } : {}),
				view:
					event.presentation ??
					presenter.presentResult(event.toolName, undefined, {
						success: event.isError !== true,
						output: typeof event.result === 'string' ? event.result : String(event.result ?? ''),
					}),
			} satisfies AcpSessionUpdate
			if (
				(facts?.kind === 'search' || facts?.kind === 'list') &&
				facts.sample &&
				Buffer.byteLength(JSON.stringify(update)) >= MAX_SEARCH_UPDATE_BYTES
			) {
				// Search details already carry the useful preview. A large terminal result
				// would otherwise send the entire list again beside it.
				return {
					...update,
					facts: {
						...facts,
						pattern: clipSearchLabel(facts.pattern),
						...(facts.path === undefined ? {} : { path: clipSearchLabel(facts.path) }),
					},
					view: {
						kind: 'generic',
						label: event.toolName,
						presentation: 'activity',
					},
				}
			}
			return update
		}

		case 'hosted_tool': {
			// This is provider-executed activity, not a local tool request. Reuse
			// the peer's existing display-only tool row without exposing a raw
			// provider item or asking the host to execute or approve anything.
			const page = Boolean(event.tool.url && !event.tool.query)
			const title = page ? 'Web fetch' : 'Web search'
			const target = (page ? event.tool.url : event.tool.query)?.replace(/\s+/g, ' ').trim()
			const label =
				event.tool.status === 'running'
					? ''
					: `${title}${target ? `: ${target.slice(0, 200)}` : ''}${
							event.tool.status === 'failed'
								? ' failed'
								: !page &&
										Number.isSafeInteger(event.tool.results) &&
										(event.tool.results ?? -1) >= 0
									? ` · ${event.tool.results} ${event.tool.results === 1 ? 'source' : 'sources'}`
									: ''
						}`
			return {
				kind: 'tool_call',
				toolCallId: `provider-hosted-web-search:${event.iteration}:${event.tool.id}`,
				title,
				status:
					event.tool.status === 'running'
						? 'pending'
						: event.tool.status === 'completed'
							? 'completed'
							: 'failed',
				view: { kind: 'generic', label, presentation: 'activity' },
			}
		}

		case 'provider_retry':
			return {
				kind: 'provider_retry',
				attempt: event.attempt,
				maxRetries: event.maxRetries,
				delayMs: event.delayMs,
				...(event.status === undefined ? {} : { status: event.status }),
				serverDirected: event.serverDirected,
				...(event.turnId === undefined ? {} : { turnId: event.turnId }),
			}

		case 'turn_completed':
			return {
				kind: 'turn_ended',
				stopReason: toAcpStopReason(event.stopReason),
				...(event.turnId === undefined ? {} : { turnId: event.turnId }),
				...(event.settlement?.resultMessageId === undefined
					? {}
					: { messageId: event.settlement.resultMessageId }),
				...(event.stopReason === undefined ? {} : { reason: event.stopReason }),
				...(event.result === undefined ? {} : { result: event.result }),
			}

		case 'turn_paused':
			return {
				kind: 'turn_ended',
				stopReason: 'cancelled',
				reason: 'paused',
				// A checkpointed provider fault is still a failure the operator
				// needs to see. Ordinary review/handoff pauses remain non-errors.
				...(event.failure || event.providerError
					? { error: event.failure?.message || event.reason }
					: {}),
				...(event.turnId === undefined ? {} : { turnId: event.turnId }),
			}

		case 'turn_failed':
			return {
				kind: 'turn_ended',
				stopReason: 'error',
				reason: 'error',
				error: event.error,
				...(event.turnId === undefined ? {} : { turnId: event.turnId }),
			}

		default:
			// Everything else: iteration boundaries, token accounting, plan and
			// activity events, compaction. Real events with no word in this
			// protocol, and forwarding them as a generic blob would put text on a
			// client's screen that nothing there knows how to lay out.
			return null
	}
}

function childFields(value: { childSessionId?: string; childStatus?: string }) {
	const facts = admitToolFacts({
		kind: 'delegate',
		childSessionId: value.childSessionId,
		childStatus: value.childStatus,
	})
	return facts?.kind === 'delegate'
		? {
				...(facts.childSessionId ? { childSessionId: facts.childSessionId } : {}),
				...(facts.childStatus ? { childStatus: facts.childStatus } : {}),
			}
		: {}
}
