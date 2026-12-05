import type { PermissionMode } from '../permissions/mode.js'

/**
 * The approval the person gives a plan.
 *
 * The host advertises which ways of continuing it can offer.
 */
export interface PlanApprovalRequest {
	/** The plan as the file holds it now. */
	readonly plan: string
	/** Where the plan file is. */
	readonly planPath: string
	/** The session may run without asking (the launch flag or an earlier grant). */
	readonly bypassAvailable: boolean
	/** The session can enter auto mode (a model is there to check each call): adds the row that continues in it. */
	readonly autoAvailable?: boolean
	readonly newSessionAvailable?: boolean
	readonly newSessionBypassAvailable?: boolean
}

export type PlanApprovalAnswer =
	/** Leave plan mode for `mode`; `feedback` is any words the person typed with it. */
	| {
			readonly kind: 'approve'
			readonly mode: PermissionMode
			/** The text approved when the host refreshed a changed plan. */
			readonly plan?: string
			readonly feedback?: string
	  }
	| { readonly kind: 'new-session'; readonly mode: PermissionMode }
	/** Stay in plan mode; `feedback` is what to change, absent when the person only backed out. */
	| { readonly kind: 'keep-planning'; readonly feedback?: string }

/** Asks the person; resolves when they answer. `signal` closes the dialog when nobody is waiting any more. */
export type PlanApprovalFn = (
	request: PlanApprovalRequest,
	signal?: AbortSignal,
) => Promise<PlanApprovalAnswer>

export interface PlanApprovalRow {
	readonly id:
		| 'approve-classify'
		| 'approve-auto'
		| 'approve-accept-edits'
		| 'approve-ask'
		| 'keep-planning'
		| 'new-session'
	readonly label: string
	/** The mode an approving row leaves plan mode for. */
	readonly mode?: PermissionMode
}

export const KEEP_PLANNING_PLACEHOLDER = 'Tell namzu what to change'

/** The rows in the order they are shown and numbered. */
export function planApprovalRows(
	bypassAvailable: boolean,
	autoAvailable = false,
	newSessionAvailable = false,
): readonly PlanApprovalRow[] {
	return [
		...(autoAvailable
			? [
					{
						id: 'approve-classify',
						label: 'Yes, and use auto mode',
						mode: 'classify',
					} as const,
				]
			: []),
		bypassAvailable
			? {
					id: 'approve-auto',
					label: 'Yes, and run every tool without asking',
					mode: 'bypass',
				}
			: {
					id: 'approve-accept-edits',
					label: 'Yes, and auto-accept edits',
					mode: 'accept-edits',
				},
		{
			id: 'approve-ask',
			label: 'Yes, and ask before each edit',
			mode: 'prompt',
		},
		{ id: 'keep-planning', label: 'No, keep planning' },
		...(newSessionAvailable
			? [{ id: 'new-session', label: 'Start a new session with this plan' } as const]
			: []),
	]
}

export const EXIT_PLAN_MODE_TOOL_NAME = 'exit_plan_mode'
export const ENTER_PLAN_MODE_TOOL_NAME = 'enter_plan_mode'
