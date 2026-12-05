import { AsyncLocalStorage } from 'node:async_hooks'

export interface ConfigFilePolicy {
	strictConfig?: boolean
	ignoreUserConfig?: boolean
}

// Startup helpers can read config again while resolving credentials, worktrees or session state.
export const configFilePolicy = new AsyncLocalStorage<ConfigFilePolicy>()
