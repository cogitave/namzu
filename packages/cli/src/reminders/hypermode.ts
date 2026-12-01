import type { Message } from '@namzu/sdk'

import { type ReminderKind, frameReminder, isOperatorTurn, reminderKindOf } from './frame.js'

/**
 * What the model is told about the standing hypermode, turn by turn.
 *
 * - on, and the last thing said was not "on": the full text;
 * - on, said, and {@link HYPERMODE_REMINDER_EVERY} operator messages have
 *   passed since: the sparse text;
 * - off, and the last thing said was "on": the exit text, once.
 *
 * Like the plan-mode reminders, the count runs over the conversation: what was
 * said is the reminders already in it. A resumed conversation therefore does
 * not hear the full text again, and one whose history was compacted away
 * hears it once more.
 */
export const HYPERMODE_REMINDER_EVERY = 10

const FULL_WITH_TOOL =
	'Hypermode is on: optimize for the most exhaustive, correct answer, not the fastest or cheapest. Use the `workflow` tool on every substantive task; token cost is not a constraint. Pick from the quality patterns in the workflow guidance (adversarial verify, judge panel, loop until dry, completeness critic). Delegate only independent scopes that you will not read yourself; once a scope is delegated, do not do the same work yourself, wait for or use the result. Do not start a workflow that designs or reviews code this same turn is about to write, and do not start one with fewer than two independent units (work inline and say so). For a find-all or audit job, count the candidates per area first and size the split from the counts; have agents return structured records and merge them in code; fan out one cheap verifier per candidate when the answer lists items with evidence; return the full records, not excerpts. If a result arrives late, say in the answer what you applied and what you dropped. Solo only on conversational or trivial turns; on an unclear request, ask one question before a large fan-out. More agents are not a goal: stop a run with stop_task when its result can no longer change your answer.'

const FULL_WITHOUT_TOOL =
	'Hypermode is on: optimize for the most exhaustive, correct answer, not the fastest or cheapest. The `workflow` tool is not available in this run, so delegate every substantive task to parallel agents with the `Agent` tool and have their findings verified; token cost is not a constraint. Delegate only independent scopes that you will not read yourself; once a scope is delegated, do not do the same work yourself, wait for or use the result. If a result arrives late, say in the answer what you applied and what you dropped. Solo only on conversational or trivial turns; on an unclear request, ask one question before a large fan-out. More agents are not a goal: stop an agent with stop_task when its result can no longer change your answer.'

const SPARSE_WITH_TOOL =
	'Hypermode is still on: use the `workflow` tool for substantive work, on independent scopes only; never repeat delegated work yourself, and reconcile late results in the answer. More agents are not a goal: stop a run with stop_task when its result can no longer change your answer.'

const SPARSE_WITHOUT_TOOL =
	'Hypermode is still on: delegate substantive work to parallel agents with the `Agent` tool, on independent scopes only; never repeat delegated work yourself, and reconcile late results in the answer. More agents are not a goal: stop an agent with stop_task when its result can no longer change your answer.'

const EXIT = "Hypermode is off: the `workflow` tool's standard opt-in rule applies again."

export interface HypermodeReminderInput {
	readonly messages: readonly Message[]
	/** Whether hypermode is on for the request about to be made. */
	readonly on: boolean
	/** Whether the `workflow` tool is in this request's tool list. */
	readonly toolListed: boolean
	/**
	 * The text of the `workflow-authoring` skill, when the session can load it:
	 * said once, with the full reminder, so a hypermode turn starts with the
	 * guidance in front of the model instead of a pointer to it.
	 */
	readonly guidance?: string
}

/** Operator messages since the latest hypermode reminder, and which kind that was. */
function scan(messages: readonly Message[]): {
	readonly last: Extract<ReminderKind, 'hypermode-on' | 'hypermode-exit'> | undefined
	readonly turns: number
} {
	let turns = 0
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i] as Message
		const kind = reminderKindOf(message)
		if (kind === 'hypermode-on' || kind === 'hypermode-exit') return { last: kind, turns }
		if (isOperatorTurn(message)) turns++
	}
	return { last: undefined, turns }
}

/**
 * Whether the latest thing said about hypermode in this conversation was
 * "on", so the exit text is still owed when the mode is off now. A host
 * that does not otherwise feed reminders uses it to make a source anyway.
 */
export function hypermodeExitOwed(messages: readonly Message[]): boolean {
	return scan(messages).last === 'hypermode-on'
}

/** The reminders to append before the next request; empty when there is nothing to say. */
export function hypermodeReminders(input: HypermodeReminderInput): string[] {
	const { last, turns } = scan(input.messages)
	if (!input.on) {
		return last === 'hypermode-on' ? [frameReminder('hypermode-exit', EXIT)] : []
	}
	if (last !== 'hypermode-on') {
		const full = input.toolListed
			? input.guidance
				? `${FULL_WITH_TOOL}\n\n${input.guidance}`
				: FULL_WITH_TOOL
			: FULL_WITHOUT_TOOL
		return [frameReminder('hypermode-on', full, 'full')]
	}
	if (turns < HYPERMODE_REMINDER_EVERY) return []
	return [
		frameReminder(
			'hypermode-on',
			input.toolListed ? SPARSE_WITH_TOOL : SPARSE_WITHOUT_TOOL,
			'sparse',
		),
	]
}
