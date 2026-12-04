import { z } from 'zod'

import { GoalNotFoundError, type SessionGoalStore, StaleGoalError } from '../../store/goal/index.js'
import type { GoalRoundAuthority, SessionGoal } from '../../types/goal/index.js'
import type { TurnId } from '../../types/ids/index.js'
import type { ToolDefinition } from '../../types/tool/index.js'
import { defineTool } from '../defineTool.js'
import {
	GOAL_AUDIT_RUBRIC,
	type GoalConfirmation,
	NO_CHECK_REASON_CODE,
	parseGoalEvidence,
} from './confirmation.js'

export const SESSION_GOAL_TOOL_NAMES = ['get_goal', 'update_goal'] as const
export const MIN_GOAL_BLOCK_ROUND = 3

/**
 * Resolve the authority captured for one caller-reserved turn id. Each goal
 * round is its own turn (`origin.kind: 'goal-round'`), so the turn id names
 * exactly one admitted round.
 */
export type ResolveGoalRoundAuthority = (turnId: TurnId) => GoalRoundAuthority | null | undefined

/** A goal tool was reached outside the one turn whose admission authorized it. */
export class GoalRoundAuthorityError extends Error {
	constructor(turnId: TurnId) {
		super(`Turn ${turnId} has no admitted goal-round authority.`)
		this.name = 'GoalRoundAuthorityError'
	}
}

async function currentGoal(
	store: SessionGoalStore,
	authority: GoalRoundAuthority,
): Promise<SessionGoal> {
	const goal = await store.getGoal(authority.sessionId, authority.tenantId)
	if (!goal) throw new GoalNotFoundError(authority.sessionId)
	if (goal.id !== authority.id || goal.revision !== authority.revision) {
		throw new StaleGoalError({
			sessionId: authority.sessionId,
			expectedRevision: authority.revision,
			actualRevision: goal.revision,
		})
	}
	return goal
}

function authorityFor(
	resolveAuthority: ResolveGoalRoundAuthority,
	turnId: TurnId,
): GoalRoundAuthority {
	const authority = resolveAuthority(turnId)
	if (!authority) throw new GoalRoundAuthorityError(turnId)
	return authority
}

/**
 * Turn-scoped tools for an admitted SessionGoal round.
 *
 * Registration is not authorization. A host must also withhold these names
 * from every non-goal provider request and executor allow-list.
 */
export function buildSessionGoalTools(
	store: SessionGoalStore,
	resolveAuthority: ResolveGoalRoundAuthority,
	options: { readonly confirmation?: GoalConfirmation } = {},
): ToolDefinition[] {
	const getGoal = defineTool({
		name: 'get_goal',
		description:
			'Read the exact completion goal and admitted-round budget that authorized this automatic turn.',
		inputSchema: z.object({}),
		category: 'analysis',
		permissions: [],
		readOnly: true,
		destructive: false,
		concurrencySafe: true,
		async execute(_input, context) {
			const authority = authorityFor(resolveAuthority, context.turnId)
			const goal = await currentGoal(store, authority)
			return {
				success: true,
				output: JSON.stringify({
					id: goal.id,
					objective: goal.objective,
					phase: goal.phase,
					round: authority.round,
					maxGoalRounds: goal.maxGoalRounds,
					roundsAdmitted: goal.roundsAdmitted,
					tokensUsed: goal.tokensUsed ?? 0,
					costUsd: goal.costUsd ?? 0,
					...(goal.guards?.tokenBudget !== undefined
						? { tokenBudget: goal.guards.tokenBudget }
						: {}),
					...(authority.wrapUp ? { wrapUp: true } : {}),
				}),
				data: goal,
			}
		},
	})

	const updateGoal = defineTool({
		name: 'update_goal',
		description: `Mark this admitted goal complete, or blocked after at least three admitted rounds. Completion takes evidence: one entry per requirement of the objective, with what you checked and the result. ${GOAL_AUDIT_RUBRIC} This does not end the turn; explain the final state to the operator afterward.`,
		inputSchema: z.object({
			status: z.enum(['complete', 'blocked']),
			reasonCode: z
				.string()
				.optional()
				.describe('Lower-kebab-case reason code; required when status is blocked.'),
			reason: z.string().optional().describe('Operator-readable reason; required when blocked.'),
			evidence: z
				.array(
					z.object({
						requirement: z.string().describe('One requirement of the objective, restated.'),
						checked: z.string().describe('What you did to check it against the current state.'),
						result: z.string().describe('What the check showed.'),
					}),
				)
				.optional()
				.describe('Required when status is complete: one entry per requirement.'),
		}),
		category: 'custom',
		permissions: [],
		readOnly: false,
		destructive: false,
		concurrencySafe: false,
		async execute({ status, reasonCode, reason, evidence }, context) {
			const authority = authorityFor(resolveAuthority, context.turnId)
			const current = await currentGoal(store, authority)
			const ref = { id: authority.id, revision: authority.revision }
			const confirmation = options.confirmation
			if (confirmation && confirmation.confirmedByFor(current) === 'record') {
				// The report is held until the model finishes its answer; the kernel then
				// reads the record of the work and the goal ends as the record allows.
				if (status === 'complete') {
					confirmation.claim(
						authority.id,
						reasonCode === NO_CHECK_REASON_CODE ? 'no-check' : 'met',
						reason,
					)
					return {
						success: true,
						output:
							'Completion reported. This goal is confirmed by the record: when you finish your answer the kernel reads the record of the work done, and the goal ends as that record allows. Give your final answer now.',
					}
				}
				if (
					authority.round < MIN_GOAL_BLOCK_ROUND &&
					confirmation.refusalsFor(authority.id) === 0
				) {
					throw new Error(
						`A goal cannot be marked blocked before admitted round ${MIN_GOAL_BLOCK_ROUND}, unless the record has already sent it back once; this is round ${authority.round}.`,
					)
				}
				if (!reasonCode || !reason) {
					throw new TypeError('Blocked goal updates require reasonCode and reason.')
				}
				confirmation.claim(authority.id, 'could-not', reason)
				return {
					success: true,
					output:
						'Reported as not met. The goal ends as not confirmed when you finish your answer, and the record of the work is shown with your reason. Give your final answer now.',
				}
			}
			if (status === 'complete') {
				// A goal with gates is complete only when the host has run them on the files
				// as they are, which it does when the answer is finished: the report is held.
				const gated = confirmation?.gating(current) === true
				if (confirmation && gated && !confirmation.requiresEvidence) {
					confirmation.claimEvidence(authority.id, [], reason)
					return {
						success: true,
						output:
							'Completion reported. This goal has completion gates: when you finish your answer the host runs them, and the goal is complete only if they all pass. Give your final answer now.',
					}
				}
				if (confirmation?.requiresEvidence) {
					const parsed = parseGoalEvidence(evidence)
					if (!parsed.ok) throw new TypeError(`${parsed.problem} ${GOAL_AUDIT_RUBRIC}`)
					if (confirmation.judging || gated) {
						// A judge reads the report together with the final answer, so the
						// report is held until the model has given it.
						confirmation.claimEvidence(authority.id, parsed.evidence, reason)
						return {
							success: true,
							output: gated
								? 'Completion reported. This goal has completion gates: when you finish your answer the host runs them, and the goal is complete only if they all pass. Give your final answer now; if a gate fails you will be told what it printed.'
								: 'Completion reported. The evidence is checked when you finish your answer: give your final answer now, and if something is found missing you will be told what.',
						}
					}
					const decision = confirmation.selfAudit(authority.id, parsed.evidence)
					if (decision.kind === 'hold') throw new Error(decision.note)
				}
				const goal = await store.completeGoal(authority.sessionId, authority.tenantId, ref)
				return { success: true, output: 'Goal marked complete.', data: goal }
			}

			if (authority.round < MIN_GOAL_BLOCK_ROUND) {
				throw new Error(
					`A goal cannot be marked blocked before admitted round ${MIN_GOAL_BLOCK_ROUND}; this is round ${authority.round}.`,
				)
			}
			if (!reasonCode || !reason) {
				throw new TypeError('Blocked goal updates require reasonCode and reason.')
			}
			const goal = await store.blockGoal(authority.sessionId, authority.tenantId, ref, {
				code: reasonCode,
				message: reason,
			})
			return { success: true, output: 'Goal marked blocked.', data: goal }
		},
	})

	return [getGoal, updateGoal]
}
