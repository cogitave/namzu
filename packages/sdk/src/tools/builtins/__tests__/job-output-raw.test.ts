import { describe, expect, it } from 'vitest'

import type { ToolContext } from '../../../types/tool/index.js'
import { JobTool } from '../job.js'
import { WaitForJobTool } from '../wait-for-job.js'

/** Background output as the model reads it is the job's raw output. */

const COLOURED = '\u001b[32mok\u001b[39m'

function context(): ToolContext {
	return {
		workingDirectory: process.cwd(),
		abortSignal: new AbortController().signal,
		env: {},
		log: () => {},
		backgroundJobs: {
			get: () => ({ id: 'b00000001', status: 'exited' }),
			read: () => ({
				chunk: COLOURED,
				nextOffset: 9,
				droppedBytes: 0,
				status: 'exited',
				exitCode: 0,
			}),
			waitForExit: async () => ({
				kind: 'exited',
				status: 'exited',
				exitCode: 0,
				output: COLOURED,
				nextOffset: 9,
				droppedBytes: 0,
				omittedOutputBytes: 0,
			}),
			list: () => [],
		},
	} as unknown as ToolContext
}

describe('background job output read by the model', () => {
	it('job read returns the raw output', async () => {
		const result = await JobTool.execute({ action: 'read', id: 'b00000001' }, context())
		expect(result.output).toContain(COLOURED)
	})

	it('wait_for_job returns the raw output', async () => {
		const result = await WaitForJobTool.execute({ id: 'b00000001' } as never, context())
		expect(result.output).toContain(COLOURED)
	})
})
