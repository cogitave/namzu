import { describe, expect, it } from 'vitest'

import { BashTool } from '../bash.js'
import { JobTool } from '../job.js'
import { MonitorTool } from '../monitor.js'
import { WaitForJobTool } from '../wait-for-job.js'

const text = (tool: { description: string }): string => tool.description

describe('what the model is told about waiting', () => {
	it('bash says a background command exits with a notice, and a person step is not capped', () => {
		const schema = JSON.stringify(
			(
				BashTool.inputSchema as unknown as {
					shape: { run_in_background: { description?: string } }
				}
			).shape.run_in_background.description,
		)
		expect(schema).toContain('You are told when it exits')
		expect(schema).toContain('end your turn')
		expect(schema).toContain('no `timeout` wrapper')
	})

	it('wait_for_job is for a result needed inside the step, never for a person', () => {
		expect(text(WaitForJobTool)).toContain('inside this step')
		expect(text(WaitForJobTool)).toContain(
			'Never use it, or a short timeout_ms, for something that waits for a person',
		)
	})

	it('job does not suggest waiting or polling', () => {
		expect(text(JobTool)).toContain('do not poll')
	})

	it('monitor says events wake the session, are not the reply, and long watches start again', () => {
		expect(text(MonitorTool)).toContain('an event is not their reply')
		expect(text(MonitorTool)).toContain('starts again on that notice')
	})
})
