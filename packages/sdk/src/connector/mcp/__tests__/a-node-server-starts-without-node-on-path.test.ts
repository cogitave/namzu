import { afterEach, describe, expect, it } from 'vitest'

import { StdioTransport } from '../stdio.js'

/**
 * A tool server written as `node server.js` must start on a machine with no Node when the app that
 * runs the engine declares its own. The test takes Node off PATH (the child is resolved against the
 * environment it is given) and shows the command still starts, because the declared toolchain makes
 * `node` the running executable. Without the declaration the same command cannot start.
 */
const saved = { ...process.env }
afterEach(() => {
	for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
	Object.assign(process.env, saved)
})

const script = "process.stdin.once('data', () => process.exit(0))"

describe('a node tool server on a machine with no node', () => {
	it('starts on the declared toolchain Node', async () => {
		process.env.PATH = '/namzu-no-such-folder'
		process.env.NAMZU_TOOLCHAIN_DIR = '/namzu-no-such-toolchain'
		process.env.NAMZU_TOOLCHAIN_NODE = 'bundled'
		const transport = new StdioTransport({ type: 'stdio', command: 'node', args: ['-e', script] })
		await transport.connect()
		expect((transport as unknown as { process: { pid?: number } }).process?.pid).toBeTypeOf(
			'number',
		)
		await transport.close()
	})

	it('cannot start without one', async () => {
		process.env.PATH = '/namzu-no-such-folder'
		Reflect.deleteProperty(process.env, 'NAMZU_TOOLCHAIN_DIR')
		const transport = new StdioTransport({ type: 'stdio', command: 'node', args: ['-e', script] })
		const failed = new Promise<Error>((resolve) => transport.onError(resolve))
		await transport.connect().catch(() => {})
		expect((await failed).message).toMatch(/ENOENT/)
	})
})
