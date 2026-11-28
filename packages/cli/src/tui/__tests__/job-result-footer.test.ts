import { describe, expect, it } from 'vitest'

import { withoutJobFooter } from '../job-result-footer.js'

describe('a background job result as the person reads it', () => {
	const FOOTER =
		'[job b3k3m1qa6 is exited with code 0; next_offset 2010; the whole output is in /tmp/x/namzu-1000/jobs/b3k3m1qa6.log]'

	it('drops the model-facing cursor line with its temp path', () => {
		expect(withoutJobFooter('job', `> tallybook test\n34 passing\n\n${FOOTER}`)).toBe(
			'> tallybook test\n34 passing',
		)
		expect(
			withoutJobFooter(
				'wait_for_job',
				'waited\n\n[next_offset 12; the whole output is in /tmp/y.log]',
			),
		).toBe('waited')
	})

	it('leaves other tools and output that only looks like it', () => {
		expect(withoutJobFooter('bash', `out\n${FOOTER}`)).toBe(`out\n${FOOTER}`)
		expect(withoutJobFooter('job', 'the [next_offset marker] is in the middle\nof it')).toBe(
			'the [next_offset marker] is in the middle\nof it',
		)
	})
})

describe('the sentences that name a job by its id', () => {
	it('say the job, not its id, in what the person reads', () => {
		expect(withoutJobFooter('job', 'Job bqvbc0018 is killed.')).toBe('The job was stopped.')
		expect(withoutJobFooter('job', 'Job bqvbc0018 is exited.')).toBe('The job is exited.')
		expect(
			withoutJobFooter(
				'wait_for_job',
				'Job bbbv9ma33 has been running for 45s without finishing. It has not been stopped — call wait_for_job or job read with from_offset 73 to see only what is new.',
			),
		).toBe('The job has been running for 45s without finishing. It has not been stopped.')
	})

	it('leave other tools alone', () => {
		expect(withoutJobFooter('bash', 'Job x is killed.')).toBe('Job x is killed.')
	})
})
