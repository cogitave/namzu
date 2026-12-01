/**
 * The managed switch that limits what a session customises itself from to plugin, managed and
 * built-in sources.
 *
 * `plugins.lockCustomization` in the managed file is `true` (every surface) or a list of the
 * surfaces to lock. A locked surface ignores what the person's own folder and the project's folder
 * hold for it:
 *
 *  - `skills`: skills and custom commands from `~/.namzu`, `~/.agents` and the project's
 *    `.namzu/skills`, `.namzu/commands`, `.agents/skills` and `skills/` folders;
 *  - `agents`: agent files from `~/.namzu/agents` and the project's `.namzu/agents`;
 *  - `hooks`: hook entries from the user, project and local files, a profile and a launch layer
 *    (the managed file's entries, and the entries plugins ship, still attach);
 *  - `servers`: `mcpServers` from the user, project and local files, the project's `.mcp.json`,
 *    a profile and a launch layer such as `--mcp-config` and `--settings` (the managed file's
 *    servers and the servers plugins ship stay).
 *
 * The managed file and plugins are the sources that stay, with what the program ships. The loader
 * records the answer here after every resolution, so each discovery reads one place and no entry
 * point can forget to ask.
 */

export const CUSTOMISATION_SURFACES = ['skills', 'agents', 'hooks', 'servers'] as const

export type CustomisationSurface = (typeof CUSTOMISATION_SURFACES)[number]

/** What `plugins.lockCustomization` may hold. */
export type CustomisationLockSetting = boolean | readonly CustomisationSurface[]

/** The surfaces a setting locks, in the order they are listed. */
export function lockedSurfacesOf(
	setting: CustomisationLockSetting | undefined,
): readonly CustomisationSurface[] {
	if (setting === undefined || setting === false) return []
	if (setting === true) return CUSTOMISATION_SURFACES
	return CUSTOMISATION_SURFACES.filter((surface) => setting.includes(surface))
}

let active: ReadonlySet<CustomisationSurface> = new Set()

/** Record what the managed file locks; the loader calls it after each resolution. */
export function recordCustomisationLock(setting: CustomisationLockSetting | undefined): void {
	active = new Set(lockedSurfacesOf(setting))
}

/** Whether the managed file limits this surface to plugin, managed and built-in sources. */
export function customisationLocked(surface: CustomisationSurface): boolean {
	return active.has(surface)
}

/** The locked surfaces, in a fixed order. */
export function lockedSurfaces(): readonly CustomisationSurface[] {
	return CUSTOMISATION_SURFACES.filter((surface) => active.has(surface))
}

const SURFACE_WORDS: Record<CustomisationSurface, string> = {
	skills: 'skills and commands',
	agents: 'agents',
	hooks: 'hooks',
	servers: 'tool servers',
}

/** The locked surfaces in words, or `undefined` when nothing is locked: the value of a status row. */
export function customisationLockSummary(
	surfaces: readonly CustomisationSurface[] = lockedSurfaces(),
): string | undefined {
	if (surfaces.length === 0) return undefined
	return `${surfaces.map((surface) => SURFACE_WORDS[surface]).join(', ')}: only plugins, managed settings and built-ins (set by your organization)`
}

/** One line for a listing, or `undefined` when nothing is locked. */
export function customisationLockNote(
	surfaces: readonly CustomisationSurface[] = lockedSurfaces(),
): string | undefined {
	if (surfaces.length === 0) return undefined
	return `Limited by your organization (plugins.lockCustomization): ${surfaces
		.map((surface) => SURFACE_WORDS[surface])
		.join(
			', ',
		)} come from plugins, managed settings and built-ins only. Your own and the project's are not used.`
}
