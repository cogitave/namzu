/**
 * Everything the command shell uses that needs `@namzu/sdk`, behind one
 * dynamic import.
 *
 * `cli.ts` imports this module from its `preAction` hook, once a command is
 * going to run, and not at the top: commander answers `--version` and
 * `--help` before any hook, and a static import of the config reader, the
 * logger or the permission compiler made them compile the SDK first (about
 * 400 ms to print a version). The functions are re-exported unchanged.
 */

export { emitBootNarrative } from './boot-narrative.js'
export { createConfigDebugSnapshot } from './config/debug.js'
export {
	ConfigLoadError,
	ConfigValueError,
	loadBootstrapConfigWithProvenance,
	loadConfigWithProvenance,
} from './config/load.js'
export { launchMcpServers, parseExecFlags } from './commands/exec-flags.js'
export { launchLayersFor } from './commands/launch-extras.js'
export { resolveRunFlags } from './commands/run-flags.js'
export { startOtlpExport } from './integrations/telemetry/otlp-export.js'
export { startZenCatalogueRefresh } from './integrations/providers/zen-catalogue.js'
export { configureDesktopSignInSharing } from './integrations/providers/desktop-sign-in.js'
export { NamzuHomeError, resolveNamzuHome } from './integrations/state/home.js'
export {
	cliLogger,
	createStderrSink,
	installCliLogging,
	openDebugFile,
	resolveLogFormat,
	resolveLogLevel,
} from './logging.js'
export { compileBrowserSites, withBrowserSiteRules } from './permissions/browser-sites.js'
export { hasAcknowledgedBypass, acknowledgeBypass } from './permissions/consent.js'
export { askBypassConsent } from './permissions/consent-prompt.js'
export { warnBroadAllowRules } from './permissions/broad-allow.js'
export { planLaunchMode } from './permissions/launch.js'
export { permissionModeFromName } from './permissions/mode.js'
export { createLivePermissionRules } from './permissions/live-rules.js'
export {
	compilePermissionLayers,
	compilePermissions,
	permissionLayersOf,
	warnLegacyMcpPermissionNames,
} from './permissions/rules.js'
