/**
 * The four settings that shape what the model is told about where and when it
 * is, and in which language it answers: `includeGitInstructions`, `language`,
 * `timeZone` and `timeFormat`.
 *
 * They are read from the person's configuration once, when a session starts
 * (`applyPromptSettings`), and read back where the facts are composed
 * (`readEnvironmentFacts`), where a message's time line is written, and where
 * the closing clock of a reply is drawn. A process holds one configuration, so
 * one value here is the same answer in every place that asks.
 */

export type TimeFormat = 'auto' | '12-hour' | '24-hour'

export interface PromptSettings {
	/** `false` leaves the repository facts out of what the model is told. */
	readonly includeGitInstructions?: boolean
	/** A language name; replies are written in it. */
	readonly language?: string
	/** An IANA zone name; an unknown one is ignored. */
	readonly timeZone?: string
	readonly timeFormat?: TimeFormat
}

let current: PromptSettings = {}

/** Replace the settings; `{}` returns to every default. */
export function applyPromptSettings(next: PromptSettings): void {
	current = { ...next }
}

export function promptSettings(): PromptSettings {
	return current
}

/** The configured zone name when the system accepts it, otherwise `undefined`. */
export function configuredTimeZone(settings: PromptSettings = current): string | undefined {
	const name = settings.timeZone
	if (!name) return undefined
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: name })
		return name
	} catch {
		return undefined
	}
}

/** The settings a session option carries, in the shape `applyPromptSettings` takes. */
export function promptSettingsFromOptions(options: {
	readonly includeGitInstructions?: boolean
	readonly language?: string
	readonly timeZone?: string
	readonly timeFormat?: TimeFormat
}): PromptSettings {
	return {
		...(options.includeGitInstructions === false ? { includeGitInstructions: false } : {}),
		...(options.language ? { language: options.language } : {}),
		...(options.timeZone ? { timeZone: options.timeZone } : {}),
		...(options.timeFormat ? { timeFormat: options.timeFormat } : {}),
	}
}

/**
 * Apply what a session option carries, but only when it carries something. A
 * session started for another purpose (a pal dispatch, a learning pass) names
 * no keys, and must not return the process to the defaults under a screen that
 * already reads them.
 */
export function applyPromptSettingsFromOptions(
	options: Parameters<typeof promptSettingsFromOptions>[0],
): void {
	const next = promptSettingsFromOptions(options)
	if (Object.keys(next).length > 0) applyPromptSettings(next)
}
