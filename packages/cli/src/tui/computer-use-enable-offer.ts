/**
 * `request_computer_use`: the model asks the person to turn computer use on.
 *
 * Computer use stays off until the person turns it on, and the model used to be able only to say
 * so in a sentence and name a setting. This gives it one step that is the person's own: the tool
 * shows a question card ("Turn on computer use?"), and only a yes writes `computerUse.enabled:
 * true` into the person's own config file. Nothing turns on by itself:
 *
 * - A run with nobody to ask never mounts the tool (the host leaves it out).
 * - A managed file that holds the switch off wins: the person is told, and nothing is written.
 * - A no is remembered for the conversation, so the model is not allowed to ask again.
 * - After a yes the whole cascade is read back, so a stronger layer that keeps it off is named.
 * - The `computer_use` tool itself appears from the person's next message, as for any other flip
 *   of the switch.
 */

import { type ToolDefinition, defineTool, mcpJsonSchemaToZod } from '@namzu/sdk'

import { formatConfigSource } from '../config/debug.js'
import { type LoadConfigOptions, loadConfigWithProvenance } from '../config/load.js'
import { setUserConfigValue } from '../config/user-config.js'
import type { QuestionFn } from './agent.js'
import { explainFailure } from './plain-failure.js'

export const COMPUTER_USE_ENABLE_TOOL_NAME = 'request_computer_use'

/** The id the question carries, so a host that draws its own card can tell it from any other. */
export const COMPUTER_USE_ENABLE_QUESTION_ID = 'computer-use-enable'

export const COMPUTER_USE_ENABLE_QUESTION = 'Turn on computer use?'

const inputSchema = {
	type: 'object' as const,
	properties: {
		reason: {
			type: 'string',
			minLength: 1,
			maxLength: 300,
			description:
				'One plain sentence for the person: what you need the screen, mouse or keyboard for.',
		},
	},
	required: ['reason'],
	additionalProperties: false,
}

export type ComputerUseEnableOutcome =
	| { readonly kind: 'enabled'; readonly file: string }
	| { readonly kind: 'held-off'; readonly file: string; readonly by: string }
	| { readonly kind: 'locked'; readonly by: string }
	| { readonly kind: 'failed'; readonly message: string }

type EnableOptions = Pick<LoadConfigOptions, 'cwd' | 'env' | 'home' | 'profile' | 'managedPath'>

/** The layer that holds computer use off, when one does that no write of the user file can change. */
export function computerUseLock(opts: EnableOptions = {}): string | undefined {
	try {
		const resolved = loadConfigWithProvenance(opts)
		const source = resolved.provenance.computerUse
		if (resolved.config.computerUse?.enabled === false && source?.kind === 'managed')
			return formatConfigSource(source)
	} catch {
		// A file that cannot be read is not a lock; the write below reports what is wrong.
	}
	return undefined
}

/**
 * Write the person's yes to their own config file and read the cascade back. Never throws.
 * Only the user file is written, and only `computerUse.enabled`.
 */
export function enableComputerUse(opts: EnableOptions = {}): ComputerUseEnableOutcome {
	const locked = computerUseLock(opts)
	if (locked !== undefined) return { kind: 'locked', by: locked }
	let file: string
	try {
		file = setUserConfigValue(['computerUse', 'enabled'], true, {
			...(opts.home ? { home: opts.home } : {}),
			...(opts.env ? { env: opts.env } : {}),
		})
	} catch (error) {
		return { kind: 'failed', message: explainFailure(error, 'Could not save that setting.') }
	}
	try {
		const resolved = loadConfigWithProvenance(opts)
		if (resolved.config.computerUse?.enabled !== true) {
			const source = resolved.provenance.computerUse
			return {
				kind: 'held-off',
				file,
				by: source ? formatConfigSource(source) : 'another config layer',
			}
		}
	} catch {
		// Unreadable elsewhere: the user file is written, and the next start says what is wrong.
	}
	return { kind: 'enabled', file }
}

export interface ComputerUseEnableToolDeps {
	/** Who answers a question this turn; absent when nobody can. */
	readonly ask: () => QuestionFn | undefined
	/** Whether the switch is on right now. */
	readonly isOn: () => boolean
	/** Told the new value after a yes was written, so the live switch follows at once. */
	readonly notify: (on: boolean) => void
	readonly load?: EnableOptions
	/** Injectable for a test; the default writes the user file. */
	readonly enable?: (opts: EnableOptions) => ComputerUseEnableOutcome
	/** Told when the person said no, so the host can drop the tool from the list for the rest of the conversation. */
	readonly onDeclined?: () => void
}

const fail = (error: string) => ({ success: false as const, output: '', error })

export function createComputerUseEnableTool(deps: ComputerUseEnableToolDeps): ToolDefinition {
	let declined = false
	return defineTool({
		name: COMPUTER_USE_ENABLE_TOOL_NAME,
		description:
			'Ask the person to turn on computer use (seeing the screen, the mouse and the keyboard in apps on this computer), which is off. They see one question and decide; only their yes turns it on, and the computer_use tool appears from their next message. Call it when the task needs an app on their screen and computer_use is not in your tool list. If they say no, do not ask again; carry on another way.',
		inputSchema: mcpJsonSchemaToZod(inputSchema),
		category: 'custom',
		permissions: [],
		// Asks the person and changes nothing itself: the file is written only after their own yes on
		// the card, so the permission review is not stacked on top of that question.
		readOnly: true,
		destructive: false,
		concurrencySafe: false,
		// A question waits for the person however long they take; a message or Stop ends the wait.
		timeoutMs: Number.POSITIVE_INFINITY,
		presentCall: () => ({ kind: 'generic', label: 'Ask to turn on computer use' }),
		async execute(input, context) {
			if (deps.isOn())
				return {
					success: true,
					output:
						'Computer use is already on. If computer_use is not in your tool list yet, it appears from the next message.',
				}
			if (declined)
				return fail(
					'The person said no to computer use in this conversation. Do not ask again; carry on another way or say what is needed.',
				)
			const locked = computerUseLock(deps.load)
			if (locked !== undefined)
				return fail(
					`Computer use is held off by ${locked}, which the person cannot change from here. Nothing was asked. Tell them it is off by their organisation's setting.`,
				)
			const ask = deps.ask()
			if (!ask)
				return fail(
					'Nobody can be asked in this run, so computer use was not turned on. Tell the person to turn it on with /config computerUse.enabled on.',
				)
			const reason = String(input.reason ?? '').trim()
			const answer = await ask(
				{
					questionId: COMPUTER_USE_ENABLE_QUESTION_ID,
					question: COMPUTER_USE_ENABLE_QUESTION,
					header: 'Computer use',
					options: [
						{
							id: 'enable',
							label: 'Turn on',
							description: `${reason.length > 0 ? `${reason} ` : ''}Namzu will be able to see your screen and use the mouse and keyboard in apps on this computer. It still asks before it uses an app. This changes only your own settings file; turn it off again in Settings, Tools.`,
						},
						{ id: 'decline', label: 'Not now' },
					],
					multiSelect: false,
					allowFreeText: false,
				},
				context?.abortSignal,
			)
			// A message written instead of choosing is not a no: nothing is remembered, nothing is turned on.
			if (answer.kind === 'discuss')
				return fail(
					'The person has not decided about computer use: they want to talk it over first. Nothing was turned on. Do not assume consent and do not ask again yet. Reply briefly, ask what is unclear, and follow what they say next.',
				)
			if (answer.kind !== 'answer' || !answer.selectedOptionIds.includes('enable')) {
				declined = true
				deps.onDeclined?.()
				return fail(
					'The person did not turn computer use on. Do not ask again in this conversation; carry on another way or say what is needed.',
				)
			}
			const outcome = (deps.enable ?? enableComputerUse)(deps.load ?? {})
			switch (outcome.kind) {
				case 'enabled':
					deps.notify(true)
					return {
						success: true,
						output:
							'The person turned computer use on. The computer_use tool is in your tool list from their next message: finish this reply by saying what you will do with it and asking them to send a message.',
					}
				case 'held-off':
					return fail(
						`The person said yes and it was saved, but ${outcome.by} sets computer use itself, so it stays off. Tell them to change it there.`,
					)
				case 'locked':
					return fail(
						`Computer use is held off by ${outcome.by}; nothing was changed. Tell the person.`,
					)
				case 'failed':
					return fail(
						`${outcome.message} Computer use was not turned on. Tell the person this reason and what to do about it.`,
					)
			}
		},
	})
}
