import type { TeamsConfig } from '../../config/schema.js'
import type { TeamsSource } from './host.js'

/**
 * The tools a lead needs to run a team with nobody at the run: start a teammate, talk to it and wait
 * for it. A run whose permission set withholds one of them cannot use teammates, and says which.
 */
export const TEAM_TOOLS = ['Agent', 'send_message', 'wait_for_task'] as const

/**
 * The `teams` option of a headless run. `withheld` is what the run's permission set never offers
 * (`withheldTools`); `who` names the run in the refusal ("The job \"nightly\"", "This run").
 */
export function unattendedTeams(input: {
	readonly config: () => TeamsConfig | undefined
	readonly env?: () => NodeJS.ProcessEnv
	readonly withheld: readonly string[]
	readonly who: string
	readonly howToAllow: string
}): TeamsSource {
	const missing = TEAM_TOOLS.filter((tool) => input.withheld.includes(tool))
	return {
		config: input.config,
		...(input.env ? { env: input.env } : {}),
		unattended:
			missing.length === 0
				? {}
				: {
						refusal: `${input.who} does not allow ${missing.join(', ')}, so it starts no teammates. ${input.howToAllow}`,
					},
	}
}
