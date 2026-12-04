/**
 * The `schedule` tool in a desktop conversation. The tool and everything the person confirming is
 * shown come from the same host the terminal uses (`createScheduleToolHost`); only the place the
 * question is put differs: the terminal draws a review screen, the app draws a card (the relay's
 * `scheduleReview`). Nothing is saved until the person presses Confirm on that card.
 *
 * Only the `schedule` tool is mounted here. The session loops, timers and wake-up of the terminal
 * need its tick and its screen; a desktop conversation has neither.
 */

import { type ToolDefinition, buildScheduleTools } from '@namzu/sdk'

import type { ScheduleToolHost } from '@namzu/sdk'
import type { NamzuCliConfig } from '../config/schema.js'
import { scheduleCreatedLabel } from '../schedule/review-card.js'
import { type ScheduleUi, createScheduleToolHost } from '../tui/schedule/tool-host.js'
import type { QuestionRelay } from './acp-desktop-question.js'

export interface DesktopScheduleToolDeps {
	readonly relay: QuestionRelay
	/** The conversation the tool belongs to; its answers never reach another. */
	readonly sessionId: string
	readonly home: () => string
	readonly cwd: () => string
	readonly model: ScheduleUi['model']
	readonly config: () => Pick<NamzuCliConfig, 'limits'>
	readonly sourceConversation: NonNullable<ScheduleUi['sourceConversation']>
}

/** The host: what the tool calls, with the app's card as its only confirmation. */
export function desktopScheduleToolHost(deps: DesktopScheduleToolDeps): ScheduleToolHost {
	return createScheduleToolHost({
		home: deps.home,
		cwd: deps.cwd,
		extraRoots: () => [],
		model: deps.model,
		config: deps.config,
		sessionId: () => deps.sessionId,
		surface: 'desktop',
		sourceConversation: deps.sourceConversation,
		// The card carries the outcome; there is no transcript line to write to.
		say: () => {},
		ask: deps.relay.hostQuestion(deps.sessionId),
		review: deps.relay.scheduleReview(deps.sessionId),
	})
}

/**
 * The first line the tool's own result starts with after a confirmed `create` (the SDK writes it,
 * and only after the host saved the job): `Job "name" was created.` or `... was created paused.`
 * A live update presents a result from its text alone, so the card's source is read from there.
 */
const CREATED_RESULT = /^Job "(.+?)" was created( paused)?\./

export function buildDesktopScheduleTools(deps: DesktopScheduleToolDeps): ToolDefinition[] {
	return buildScheduleTools(desktopScheduleToolHost(deps)).map((tool) => ({
		...tool,
		// A job the person confirmed leaves a line the app draws as a card with a link to its page;
		// every other outcome reads as the shared presenter has it.
		presentResult: (input, result) => {
			const created = result.success ? CREATED_RESULT.exec(result.output ?? '') : null
			if (created?.[1])
				return {
					kind: 'generic',
					presentation: 'activity',
					label: scheduleCreatedLabel(created[1], created[2] !== undefined),
				}
			return tool.presentResult?.(input, result)
		},
	}))
}
