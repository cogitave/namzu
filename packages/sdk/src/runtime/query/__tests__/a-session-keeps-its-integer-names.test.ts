import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { lexShellCommandLine } from '../../../authorization/shell-lexer.js'
import { forgetAllShellSessions } from '../../../authorization/shell-session-state.js'
import { recordShellCommand } from '../../../authorization/shell-session.js'
import { ActivityStore } from '../../../store/activity/memory.js'
import { BashTool } from '../../../tools/builtins/bash.js'
import type { ToolManager } from '../../../toolsets/manager.js'
import type { TurnId } from '../../../types/ids/index.js'
import { generateSessionId } from '../../../utils/id.js'
import type { Logger } from '../../../utils/logger.js'
import { ToolExecutor } from '../executor.js'

/**
 * A name given the integer attribute in one tool call makes a later call that
 * stores a subscript into it opaque. The executor reads every line of its
 * session's calls with the names the session has recorded, and the `bash`
 * tool records the names a line declares as it runs.
 */

const TURN_ID = '5fb9bccf-9833-4de4-98ea-007296e4f93f' as TurnId
const LATER = "x='a[$(:>M)]'"

afterEach(() => forgetAllShellSessions())

function makeLogger(): Logger {
	const stub = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
	return { ...stub, child: vi.fn(() => ({ ...stub, child: vi.fn() })) } as unknown as Logger
}

function executorOf(sessionId: ReturnType<typeof generateSessionId>) {
	const readings: boolean[] = []
	const executor = new ToolExecutor(
		{
			sessionId,
			tools: {
				get: vi.fn(() => undefined),
				has: vi.fn(() => false),
				listNames: vi.fn(() => []),
			} as unknown as ToolManager,
			turnId: TURN_ID,
			workingDirectory: '/tmp',
			permissionMode: 'auto',
			env: {},
			abortSignal: new AbortController().signal,
			authorizationGate: {
				evaluate: () => {
					readings.push(lexShellCommandLine(LATER).opaque)
					return { decision: 'review', matchedRule: null, reason: 'probe' }
				},
			},
		} as never,
		new ActivityStore(TURN_ID, { enabled: true, trackToolCalls: true, trackLlmTurns: true }),
		async () => {},
		makeLogger(),
	)
	return { executor, readings }
}

describe('the integer names of a shell session', () => {
	it('are read back by the executor of that session and no other', () => {
		const mine = generateSessionId()
		const theirs = generateSessionId()
		const a = executorOf(mine)
		const b = executorOf(theirs)
		a.executor.evaluatePreparedAuthorization('bash', { command: LATER })
		recordShellCommand(mine, 'declare -i x')
		a.executor.evaluatePreparedAuthorization('bash', { command: LATER })
		b.executor.evaluatePreparedAuthorization('bash', { command: LATER })
		expect(a.readings).toEqual([false, true])
		expect(b.readings).toEqual([false])
	})

	it('are recorded when the bash tool runs a line that declares one', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'namzu-int-attr-tool-'))
		try {
			const sessionId = generateSessionId()
			const context = {
				sessionId,
				workingDirectory: dir,
				abortSignal: new AbortController().signal,
				env: {},
			} as never
			// Recorded before the shell starts: whether the line then runs is not what is asked.
			await BashTool.execute({ command: 'declare -i x; echo declared' } as never, context)
			const { executor, readings } = executorOf(sessionId)
			executor.evaluatePreparedAuthorization('bash', { command: LATER })
			expect(readings).toEqual([true])
		} finally {
			await rm(dir, { recursive: true, force: true })
		}
	})
})
