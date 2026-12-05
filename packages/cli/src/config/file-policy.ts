import { AsyncLocalStorage } from 'node:async_hooks'
import type { LaunchSettingsLayer } from './load.js'

export interface ConfigFilePolicy {
	strictConfig?: boolean
	ignoreUserConfig?: boolean
	profile?: string
	launchLayers?: readonly LaunchSettingsLayer[]
}

// Startup helpers can read config again while resolving credentials, worktrees or session state.
export const configFilePolicy = new AsyncLocalStorage<ConfigFilePolicy>()
