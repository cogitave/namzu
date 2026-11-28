export type PermissionMode = 'plan' | 'auto'

/**
 * What the model is told when a mutating call is refused under plan mode.
 *
 * Here rather than beside the review policy because two doors say it: the
 * review-time policy (`createReviewPolicy({ mode: 'plan' })`) and the
 * execution-time floor in the tool registry. One text, so the model gets
 * the same instruction whichever door it hit.
 */
export const PLAN_MODE_REFUSAL =
	'Refused: plan mode is read-only. Explore with the reading tools, then present the plan as your reply — what you would change, in which files, and in what order. The user will switch out of plan mode to have it carried out.'

/**
 * What the model is told when a call is refused under the review mode that
 * runs only what a rule allows (`strict`). Beside the plan-mode texts because
 * the executor reads all three to tell a refusal by the session's mode from
 * one by a rule.
 */
export const STRICT_MODE_REFUSAL =
	'Refused: this turn only permits tools an explicit rule allows, and no rule covers this call. Asking again will not change it — either the operator adds a rule, or this has to be done another way.'

/**
 * The same refusal for a session whose plan mode has a plan file and a way to
 * ask for approval: the plan goes in the file, and the exit tool puts it in
 * front of the person. Telling that model to "present the plan as your reply"
 * would send it around the approval dialog.
 */
export const PLAN_MODE_REFUSAL_WITH_PLAN_FILE =
	'Refused: plan mode is read-only. Explore with the reading tools (read, glob, grep, and shell commands that only read; run git on its own, not after cd), write the plan to the plan file, then call exit_plan_mode so the user can approve it. Change nothing else before then.'

/**
 * Why a call made from inside another tool (a command a skill holds, run while
 * it loads) may not run under a mode, or `undefined` when the mode has nothing
 * to say about it.
 *
 * The tool that makes the call is read-only (the `skill` tool), so the mode
 * never saw the call and the nested one has to be answered here, the way the
 * mode answers the same call made directly:
 *
 * - `plan` runs only calls that read, whatever a rule or a skill's grant says.
 * - `strict` runs only calls a rule allowed (or that only read). A skill's
 *   grant is not a rule, so it never lifts this.
 *
 * - `classify` (auto) sends every call but a read, or one a narrow rule allows, to
 *   the classifier. A nested call has no classifier to go to, so it is refused,
 *   as the direct call would not have run unreviewed. A rule that covers a whole
 *   shell tool or a program that runs whatever it is given is too wide to stand
 *   in for the reviewer (`ruleTooWide`), as it is for a direct call.
 *
 * Every other mode answers a call that no rule decided by asking a person,
 * which a load cannot do; that stays the caller's refusal.
 */
export const CLASSIFY_NESTED_REFUSAL =
	'auto mode reviews only the commands you run yourself, so it does not run this one from inside a skill; run it as a direct call so it can be reviewed'

export function nestedCallModeRefusal(
	mode: string | undefined,
	call: {
		readonly readOnly: boolean
		readonly allowedByRule: boolean
		/** The rule that allowed it covers a whole tool, or a line that launches code. */
		readonly ruleTooWide?: boolean
	},
): string | undefined {
	if (mode === 'classify' && !call.readOnly && !(call.allowedByRule && call.ruleTooWide !== true)) {
		return CLASSIFY_NESTED_REFUSAL
	}
	if (mode === 'plan' && !call.readOnly) {
		return 'plan mode only runs commands that read, and this one can change something'
	}
	if (mode === 'strict' && !call.readOnly && !call.allowedByRule) {
		return 'strict mode only runs what a rule allows by name or pattern, and no rule covers this (a skill’s allowed-tools is not a rule)'
	}
	return undefined
}
