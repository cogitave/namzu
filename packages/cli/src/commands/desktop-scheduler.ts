import { randomUUID } from 'node:crypto'
import {
	selectDesktopBackend,
	sendDesktopNotification,
} from '../integrations/notifications/desktop.js'
import { resolveNamzuHome } from '../integrations/state/home.js'
import { cliLogger } from '../logging.js'
import { ScheduleDaemon, spawnFireProcess } from '../schedule/daemon/daemon.js'
import { schedulePaths } from '../schedule/paths.js'
import { mcpWatchConnector } from '../schedule/watch/connector.js'
import { CLI_VERSION } from '../version.js'
import type { CommandContext } from './types.js'

/** The user-level Desktop engine shares the service's scheduler and on-disk lease. */
export function startDesktopScheduler(config: CommandContext['config']): () => Promise<void> {
	const bin = process.argv[1]
	if (!bin) throw new Error('The Desktop engine has no CLI entry point.')
	const paths = schedulePaths(resolveNamzuHome())
	const log = cliLogger()
	const backend = selectDesktopBackend()
	const daemon = new ScheduleDaemon({
		paths,
		log,
		desktop: true,
		version: CLI_VERSION,
		epoch: randomUUID(),
		maxConcurrentRuns: config.schedule?.maxConcurrentRuns ?? 2,
		notifications: config.schedule?.notifications ?? true,
		notificationBackend: `${backend.kind}: ${backend.detail}`,
		spawnFire: spawnFireProcess({
			node: process.execPath,
			bin,
			nodeArgs: process.execArgv.filter((arg) => arg === '--use-system-ca'),
			paths,
			env: process.env,
			electron: process.env.ELECTRON_RUN_AS_NODE === '1',
		}),
		notify: async (notice) => {
			const result = await sendDesktopNotification(backend, notice)
			if (result.kind !== 'sent')
				log.warn('scheduled run notification not shown', {
					'namzu.schedule.job_id': notice.jobId,
					'namzu.schedule.notify_result': result.kind,
				})
		},
		fingerprint: () => CLI_VERSION,
		watchConnector: mcpWatchConnector(),
	})
	const running = daemon.run().catch(async (error: unknown) => {
		log.warn('Desktop scheduler stopped', { 'exception.message': String(error) })
		await daemon.releaseOwnership().catch(() => undefined)
	})
	return async () => {
		daemon.stop()
		await running
	}
}
