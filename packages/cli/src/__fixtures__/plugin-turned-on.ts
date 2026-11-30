import { realpathSync } from 'node:fs'

import { PluginSettingsStore } from '../integrations/plugins/settings.js'

/**
 * A plugin folder a repository carries starts off until the person turns it on.
 * A test that wants such a plugin loaded records that yes the way the plugin
 * screen does.
 */
export function turnPluginOn(home: string, dir: string, name: string): void {
	new PluginSettingsStore(home).write({ rootDir: realpathSync(dir), name }, true)
}
