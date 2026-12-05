import { describe, expect, it, vi } from 'vitest'

import { BackgroundJobRegistry, bindOwner } from '../registry.js'

/**
 * Some work never becomes a process: a remote server answers a call with a
 * task and runs it itself. Such a job is still a job — the model reads its
 * result through an id, the output and the exit notice it already knows — and
 * `registerExternal` is the handle its owner reports through.
 */
describe('a job whose work the host runs itself', () => {
	it('is read and announced like a command: output, then one exit', () => {
		const registry = new BackgroundJobRegistry()
		const exits: string[] = []
		registry.onExit((job) => exits.push(job.id))

		const job = registry.registerExternal({ owner: 'turn-1', command: 'mcp svc/long' })
		expect(registry.get(job.id)).toMatchObject({ status: 'running', owner: 'turn-1' })

		job.write('half')
		job.write(' done\n')
		job.settle({ exitCode: 0 })

		expect(registry.read(job.id).chunk).toBe('half done\n')
		expect(registry.get(job.id)).toMatchObject({ status: 'exited', exitCode: 0 })
		expect(exits).toEqual([job.id])

		// An ending is the end: what a late write says is not part of the result.
		job.write(' after the fact')
		job.settle({ exitCode: 1 })
		expect(registry.read(job.id).chunk).toBe('half done\n')
		expect(registry.get(job.id).exitCode).toBe(0)
	})

	it('tells its owner to stop when the job is killed, and ends the job', async () => {
		const registry = new BackgroundJobRegistry()
		const job = registry.registerExternal({ owner: 'turn-1', command: 'mcp svc/long' })
		const stop = vi.fn()
		job.onStop(stop)

		const stopped = await registry.kill(job.id)

		expect(stop).toHaveBeenCalledTimes(1)
		expect(stopped).toMatchObject({ status: 'killed', signal: 'SIGTERM' })
		expect(registry.get(job.id).status).toBe('killed')
	})

	it('is started through an owner-bound ref and torn down with its owner', async () => {
		const registry = new BackgroundJobRegistry()
		const bound = bindOwner(registry, 'turn-1')
		const job = bound.startExternal?.({ command: 'mcp svc/long' })
		if (!job) throw new Error('bindOwner must expose startExternal')
		const stop = vi.fn()
		job.onStop(stop)

		await registry.killOwner('turn-1')

		expect(stop).toHaveBeenCalledTimes(1)
		expect(registry.get(job.id).status).toBe('killed')
	})
})
