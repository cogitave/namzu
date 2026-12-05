import { createServer } from 'node:net'

export const IS_NOT_LINUX = process.platform !== 'linux'

const loopbackProbes = new Map<string, Promise<boolean>>()

/** Allow an optional loopback alias to be absent on a developer host. */
export function hasLoopbackAlias(host: string): Promise<boolean> {
	// Linux must exercise the real sockets, even if the runner is misconfigured.
	if (!IS_NOT_LINUX) return Promise.resolve(true)

	const existing = loopbackProbes.get(host)
	if (existing) return existing

	const probe = new Promise<boolean>((resolve, reject) => {
		const server = createServer()
		server.once('error', (error: NodeJS.ErrnoException) => {
			if (error.code === 'EADDRNOTAVAIL') resolve(false)
			else reject(error)
		})
		server.listen(0, host, () => {
			server.close((error) => {
				if (error) reject(error)
				else resolve(true)
			})
		})
	})
	loopbackProbes.set(host, probe)
	return probe
}
