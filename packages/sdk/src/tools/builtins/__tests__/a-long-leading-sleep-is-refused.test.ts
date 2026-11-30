import { describe, expect, it } from 'vitest'

import { BackgroundJobRegistry, bindOwner } from '../../../runtime/jobs/registry.js'
import type { ToolContext } from '../../../types/tool/index.js'
import { BashTool } from '../bash.js'
import { cappedSignIn, chainedSleeps, leadingLongSleep, longSleepRefusal } from '../sleep-guard.js'

function turn(withJobs: boolean): ToolContext {
	return {
		workingDirectory: '/workspace',
		...(withJobs
			? {
					backgroundJobs: bindOwner(new BackgroundJobRegistry(), 'turn-1', {
						workingDirectory: '/workspace',
					}),
				}
			: {}),
	} as ToolContext
}

describe('leadingLongSleep', () => {
	it('names a standalone or leading sleep of 25 seconds or more', () => {
		expect(leadingLongSleep('sleep 30')).toBe('standalone sleep 30')
		expect(leadingLongSleep('sleep 25')).toBe('standalone sleep 25')
		expect(leadingLongSleep('sleep 60 && make test')).toBe('sleep 60 followed by: make test')
	})

	it('leaves shorter, suffixed and later sleeps alone', () => {
		expect(leadingLongSleep('sleep 24.9')).toBeNull()
		expect(leadingLongSleep('sleep 30s')).toBeNull()
		expect(leadingLongSleep('make test; sleep 60')).toBeNull()
		expect(leadingLongSleep('echo sleep 60')).toBeNull()
	})
})

describe('bash refuses a long leading sleep where a job can be waited on', () => {
	it('refuses it and points at the better ways to wait', async () => {
		const result = await BashTool.execute({ command: 'sleep 120', timeout: 1000 }, turn(true))
		expect(result.success).toBe(false)
		expect(result.error).toContain('Blocked: standalone sleep 120')
		expect(result.error).toContain('run_in_background')
		expect(result.error).toContain('monitor')
	})
})

describe('long-sleep guard boundary and command shape', () => {
	it.each([
		'sleep 25; echo done',
		'sleep 25 || echo done',
		'sleep 25 | cat',
		'sleep 25\necho done',
	])('recognizes a leading literal wait in %s', (command) => {
		expect(leadingLongSleep(command)).toContain('sleep 25 followed by:')
	})

	it('does not mistake quoted prose or an invalid sleep operand for a leading wait', () => {
		expect(leadingLongSleep('echo "sleep 100"')).toBeNull()
		expect(leadingLongSleep('sleep $SECONDS')).toBeNull()
		expect(leadingLongSleep('sleep -1')).toBeNull()
		expect(leadingLongSleep('sleep 24.999')).toBeNull()
		expect(leadingLongSleep('sleep 25.001')).toBe('standalone sleep 25.001')
	})
})

describe('waiting by chained sleeps or a timeout wrapper', () => {
	it('names a chain of sleeps that adds up to a long wait', () => {
		expect(chainedSleeps('sleep 10; check; sleep 10; check; sleep 10')).toBe(
			'3 chained sleeps adding up to 30 seconds',
		)
		expect(chainedSleeps('sleep 5 && sleep 5')).toBeNull()
		expect(chainedSleeps('until grep -q ok log; do sleep 2; done')).toBeNull()
		expect(chainedSleeps('make test; sleep 30')).toBeNull()
	})

	it('names a short `timeout` wrapped round a sign-in or an until-loop', () => {
		expect(cappedSignIn('timeout 20 ./login.sh')).toContain('timeout 20')
		expect(cappedSignIn('timeout 2m sh -c "until test -f .session; do sleep 1; done"')).toContain(
			'timeout 120',
		)
		expect(cappedSignIn('timeout 20 make test')).toBeNull()
		expect(cappedSignIn('timeout 900 ./login.sh')).toBeNull()
	})

	it('points the refusal at a background job and an exit notice, never at a timeout', () => {
		const text = longSleepRefusal('standalone sleep 60')
		expect(text).toContain('run_in_background')
		expect(text).toContain('monitor')
		expect(text).not.toMatch(/timeout/i)
	})

	it('refuses both in the foreground', async () => {
		const chain = await BashTool.execute(
			{ command: 'sleep 10; ls; sleep 10; ls; sleep 10', timeout: 1000 },
			turn(true),
		)
		expect(chain.success).toBe(false)
		expect(chain.error).toContain('chained sleeps')
		const capped = await BashTool.execute(
			{ command: 'timeout 20 ./login.sh', timeout: 1000 },
			turn(true),
		)
		expect(capped.success).toBe(false)
		expect(capped.error).toContain('end your turn')
	})

	it('reads every sub-command and looks through env, assignments and gtimeout', () => {
		for (const line of [
			'cd app && timeout 20 ./login.sh',
			'NAMZU=1 timeout 20 ./login.sh',
			'env timeout 20 ./login.sh',
			'gtimeout 20 ./login.sh',
			'timeout -k 5 20 gh auth login',
			"timeout 30 bash -c 'until test -f .session; do sleep 1; done'",
		]) {
			expect(cappedSignIn(line), line).toContain('timeout')
		}
	})

	it('leaves ordinary commands that only mention a login word in a flag, a path or a URL', () => {
		for (const line of [
			'timeout 30 npm test -- --auth',
			'timeout 5 curl localhost:3000/auth/health',
			'timeout 5 curl https://example.test/login',
			'timeout 20 grep -rn until src',
			'timeout 20 make test',
		]) {
			expect(cappedSignIn(line), line).toBeNull()
		}
	})

	it('refuses a timeout wrapper on a background launch too, saying to drop it', async () => {
		const result = await BashTool.execute(
			{ command: 'timeout 20 ./login.sh', timeout: 1000, run_in_background: true },
			turn(true),
		)
		expect(result.success).toBe(false)
		expect(result.error).toContain('no timeout wrapper')
		expect(result.error).toContain('even in the background')
		const review = await BashTool.refuseBeforeReview?.(
			{ command: 'timeout 20 ./login.sh', timeout: 1000, run_in_background: true },
			turn(true),
		)
		expect(review?.error).toContain('even in the background')
	})
})
