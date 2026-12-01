/**
 * The real way to listen: connect the one tool server the job names, from
 * the configuration of the job's own folder, and subscribe to its resource.
 * Nothing else the server offers is used, and no tool of it is ever called.
 */

import { loadConfig } from '../../config/load.js'
import type {
	McpServerSpec,
	McpServersConfig,
	connectMcpServers,
} from '../../integrations/mcp/servers.js'
import type { ScheduleJob } from '../types.js'
import type { WatchConnector } from './hub.js'
import { serverSpecDigest } from './server.js'

/** How long one read of the watched resource may take before it counts as unreadable. */
export const WATCH_READ_TIMEOUT_MS = 30_000

export interface McpWatchConnectorDependencies {
	/** The tool servers of a folder's effective configuration. */
	readonly servers?: (folder: string) => McpServersConfig | undefined
	readonly connect?: typeof connectMcpServers
}

/** The servers a folder's configuration declares, as a job there would be given them. */
export function folderMcpServers(folder: string): McpServersConfig | undefined {
	return loadConfig({ cwd: folder }).mcpServers as McpServersConfig | undefined
}

export function mcpWatchConnector(deps: McpWatchConnectorDependencies = {}): WatchConnector {
	const servers = deps.servers ?? folderMcpServers
	return {
		async open(job: ScheduleJob, hooks) {
			const spec = job.schedule.kind === 'watch' ? job.schedule : undefined
			if (!spec || !job.watch) return { ok: false, reason: 'the job is not a watch' }
			let definition: McpServerSpec | undefined
			try {
				definition = servers(job.folder.canonical)?.[spec.server]
			} catch (error) {
				return {
					ok: false,
					reason: `the folder's configuration could not be read: ${error instanceof Error ? error.message : String(error)}`,
				}
			}
			if (!definition) {
				return {
					ok: false,
					reason: `the tool server "${spec.server}" is no longer configured for ${job.folder.canonical}`,
				}
			}
			if (serverSpecDigest(definition) !== job.watch.serverDigest) {
				return {
					ok: false,
					reason: `the tool server "${spec.server}" is not the one that was confirmed (its definition changed); run namzu schedule confirm ${job.name} to confirm it again`,
				}
			}
			// Loaded when a watch opens, not when the command line starts.
			const connect =
				deps.connect ?? (await import('../../integrations/mcp/servers.js')).connectMcpServers
			const connection = await connect({ [spec.server]: definition }, { cwd: job.folder.canonical })
			const failed = connection.failed.find((entry) => entry.name === spec.server)
			if (failed) {
				await connection.close().catch(() => {})
				return {
					ok: false,
					reason: `the tool server "${spec.server}" is unavailable: ${failed.reason}`,
				}
			}
			const watching = await connection.watchResource(spec.server, spec.uri, hooks)
			if (!watching.ok) {
				await connection.close().catch(() => {})
				return { ok: false, reason: watching.reason }
			}
			return {
				ok: true,
				handle: {
					read: async () => {
						try {
							// A server that never answers must not hold the watch: a read has a deadline.
							return await connection.readResource(
								spec.server,
								spec.uri,
								AbortSignal.timeout(WATCH_READ_TIMEOUT_MS),
							)
						} catch {
							return null
						}
					},
					stop: async () => {
						await watching.stop().catch(() => {})
						await connection.close().catch(() => {})
					},
				},
			}
		},
	}
}
