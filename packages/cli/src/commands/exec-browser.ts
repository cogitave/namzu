import type { AuthorizationRule } from '@namzu/sdk'

import type { BrowserSessionOptions } from '../browser/control.js'
import type { NamzuCliConfig } from '../config/schema.js'
import { compileBrowserSites, withBrowserSiteRules } from '../permissions/browser-sites.js'

/**
 * The browser tools for one headless run (`namzu exec --browser`, `namzu -p ... --browser`).
 *
 * Off unless the flag asks: the saved `browser` setting belongs to the terminal app and Desktop
 * and is not read as a reason to start a browser in a script. With the flag the same host, profile
 * and site rules the terminal uses apply, with two differences that come from nobody being there:
 * the browser runs `unattended` (headless where no display answers, never a window left open), and a
 * sign-in page is never put to a person. A site the rules would ask about is refused by the
 * permission mode, which answers every question with a no when nobody can say yes.
 */
export function headlessBrowser(
	config: Pick<NamzuCliConfig, 'browser'>,
	rules: readonly AuthorizationRule[],
	home: string | undefined,
): {
	readonly browser: BrowserSessionOptions
	readonly rules: readonly AuthorizationRule[]
	readonly diagnostics: readonly string[]
} {
	const browserConfig = config.browser
	const compiled = compileBrowserSites(browserConfig?.sites)
	return {
		browser: {
			...(browserConfig?.defaultProfile ? { profile: browserConfig.defaultProfile } : {}),
			...(browserConfig?.engine ? { engine: browserConfig.engine } : {}),
			...(browserConfig?.headless ? { headless: browserConfig.headless } : {}),
			sites: compiled.sites,
			...(browserConfig?.signInDetection ? { signInDetection: browserConfig.signInDetection } : {}),
			...(home ? { home } : {}),
			mode: 'unattended',
		},
		rules: withBrowserSiteRules(rules, compiled.rules),
		diagnostics: compiled.diagnostics,
	}
}
