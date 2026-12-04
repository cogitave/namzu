import { SandboxExecStdinError } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'

import { HttpWorkerClient } from '../http-worker-client.js'

describe('a backend without a guest agent refuses stdin', () => {
	it('refuses it from the container worker client before any request', async () => {
		// Port 9 on a reserved name: a refusal that reached the network would be a
		// different error, so the named refusal shows nothing was attempted.
		const client = new HttpWorkerClient('http://worker.invalid:9')
		await expect(client.exec('/bin/cat', [], { stdin: 'x' })).rejects.toBeInstanceOf(
			SandboxExecStdinError,
		)
		await expect(client.exec('/bin/cat', [], { stdin: 'x' })).rejects.toMatchObject({
			reason: 'unsupported',
		})
	})
})
