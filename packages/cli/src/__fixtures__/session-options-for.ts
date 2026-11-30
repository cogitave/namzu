import type { ConfigSessionOptions } from '../config/session-options.js'
import type { TuiContext } from '../tui/types.js'

/**
 * A hand-built terminal context carries each saved setting under its own name, but a real launch
 * also hands the App the same values as `sessionOptions` (what `sessionOptionsFromConfig`
 * resolved), and the App refuses a context that has one without the other. This returns the
 * context with `sessionOptions` filled from the resolver-mapped fields it carries, so a fixture
 * keeps writing the setting once and the session still receives it the real way.
 */
export function withSessionOptions<T extends Partial<TuiContext>>(ctx: T): T {
	const c = ctx as Partial<TuiContext>
	const mapped = {
		...(c.mcpServers !== undefined ? { mcpServers: c.mcpServers } : {}),
		...(c.hooks !== undefined ? { hooks: c.hooks } : {}),
		...(c.plugins !== undefined ? { plugins: c.plugins } : {}),
		...(c.memory !== undefined ? { memory: c.memory } : {}),
		...(c.compaction !== undefined ? { compaction: c.compaction } : {}),
		...(c.workflow !== undefined ? { workflow: c.workflow } : {}),
		...(c.sandbox !== undefined ? { sandbox: c.sandbox } : {}),
		...(c.decision !== undefined ? { decision: c.decision } : {}),
		...(c.web !== undefined ? { web: c.web } : {}),
		...(c.smallModel !== undefined ? { smallModel: c.smallModel } : {}),
		...(c.outputStyle !== undefined ? { outputStyle: c.outputStyle } : {}),
		...(c.attribution !== undefined ? { attribution: c.attribution } : {}),
		...(c.permissionSettings !== undefined ? { permissionSettings: c.permissionSettings } : {}),
	} as ConfigSessionOptions
	return { ...ctx, sessionOptions: { ...mapped, ...c.sessionOptions } }
}
