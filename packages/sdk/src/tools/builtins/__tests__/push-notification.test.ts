import { describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../../../types/tool/index.js'
import {
	PUSH_NOTIFICATION_MAX_CHARS,
	type PushNotificationOutcome,
	createPushNotificationTool,
	pushNotificationLine,
} from '../push-notification.js'

const context = {
	sessionId: '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b',
	turnId: '4adf3fdd-2823-4640-be0a-5d21fe28b6d2',
	workingDirectory: '/tmp',
	abortSignal: new AbortController().signal,
	env: {},
	log: () => {},
} as unknown as ToolContext

function build(outcome: PushNotificationOutcome = { status: 'sent' }) {
	let clock = 1_000_000
	const notify = vi.fn(async (_message: string) => outcome)
	const tool = createPushNotificationTool({ notify, now: () => clock })
	return {
		tool,
		notify,
		advance: (ms: number) => {
			clock += ms
		},
	}
}

describe('push_notification', () => {
	it('hands one cleaned line to the host', async () => {
		const { tool, notify } = build()
		const result = await tool.execute({ message: 'Build\x1b]9;x\x07 done\n  now' }, context)
		expect(result.success).toBe(true)
		expect(notify).toHaveBeenCalledWith('Build]9;x done now')
	})

	it('cuts a long message at the cap', async () => {
		const { tool, notify } = build()
		await tool.execute({ message: 'a'.repeat(500) }, context)
		const sent = notify.mock.calls[0]?.[0] as string
		expect([...sent]).toHaveLength(PUSH_NOTIFICATION_MAX_CHARS)
		expect(sent.endsWith('…')).toBe(true)
	})

	it('refuses a message with nothing left after cleaning', async () => {
		const { tool, notify } = build()
		const result = await tool.execute({ message: '\x07\x1b' }, context)
		expect(result.success).toBe(false)
		expect(notify).not.toHaveBeenCalled()
	})

	it('sends at most one a minute and counts only the ones sent', async () => {
		const { tool, notify, advance } = build()
		await tool.execute({ message: 'one' }, context)
		advance(30_000)
		const second = await tool.execute({ message: 'two' }, context)
		expect(second.output).toMatch(/one a minute/)
		expect(notify).toHaveBeenCalledTimes(1)
		advance(30_000)
		await tool.execute({ message: 'three' }, context)
		expect(notify).toHaveBeenCalledTimes(2)
	})

	it('does not start the wait for a notification that was not sent', async () => {
		const { tool, notify } = build({ status: 'user-present' })
		const first = await tool.execute({ message: 'one' }, context)
		expect(first.output).toMatch(/at the terminal/)
		await tool.execute({ message: 'two' }, context)
		expect(notify).toHaveBeenCalledTimes(2)
	})

	it('says why when notifications are off or unavailable', async () => {
		expect(
			(await build({ status: 'disabled' }).tool.execute({ message: 'x' }, context)).output,
		).toMatch(/turned notifications/)
		expect(
			(
				await build({ status: 'unavailable', detail: 'no terminal' }).tool.execute(
					{ message: 'x' },
					context,
				)
			).output,
		).toBe('Not sent: no terminal')
	})

	it('tells the model when not to use it', () => {
		const { tool } = build()
		expect(tool.name).toBe('push_notification')
		expect(tool.description).toMatch(/Do not use it for routine progress/)
	})

	it('pushNotificationLine drops bidirectional controls', () => {
		expect(pushNotificationLine('a‮b​c')).toBe('abc')
	})
})
