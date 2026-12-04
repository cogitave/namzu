import { describe, expect, it } from 'vitest'

import { NOOP_LOGGER } from '../../utils/log/create-logger.js'
import {
	SANDBOX_EXEC_STDIN_MAX_BYTES,
	SandboxExecStdinError,
	execStdinOf,
	refuseExecStdin,
} from '../exec-stdin.js'
import { LocalSandboxProvider } from '../provider/local.js'

describe('execStdinOf', () => {
	it('passes none, text within the bound, and refuses the rest', () => {
		expect(execStdinOf(undefined)).toBeUndefined()
		expect(execStdinOf({})).toBeUndefined()
		expect(execStdinOf({ stdin: '' })).toBe('')
		expect(execStdinOf({ stdin: 'a'.repeat(SANDBOX_EXEC_STDIN_MAX_BYTES) })).toHaveLength(
			SANDBOX_EXEC_STDIN_MAX_BYTES,
		)
		expect(() => execStdinOf({ stdin: 'a'.repeat(SANDBOX_EXEC_STDIN_MAX_BYTES + 1) })).toThrow(
			SandboxExecStdinError,
		)
		expect(() => execStdinOf({ stdin: Buffer.from('x') as unknown as string })).toThrow(
			/must be a string/,
		)
	})
})

describe('refuseExecStdin', () => {
	it('is silent without stdin and names the backend when it refuses', () => {
		expect(() => refuseExecStdin({}, 'x')).not.toThrow()
		expect(() => refuseExecStdin({ stdin: 'a' }, 'local')).toThrow(/local sandbox cannot/)
	})
})

describe('the local sandbox', () => {
	it('refuses stdin before it runs anything', async () => {
		const provider = new LocalSandboxProvider(NOOP_LOGGER)
		const sandbox = await provider.create({})
		try {
			await expect(sandbox.exec('/bin/cat', [], { stdin: 'x' })).rejects.toMatchObject({
				name: 'SandboxExecStdinError',
				reason: 'unsupported',
			})
		} finally {
			await sandbox.destroy()
		}
	})
})
