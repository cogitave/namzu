import { afterEach, describe, expect, it } from 'vitest'

import { NOOP_LOGGER } from '../../utils/log/create-logger.js'
import { decomposeCommandLine } from '../command-line.js'
import { AuthorizationGate } from '../gate.js'
import { forgetAllShellSessions } from '../shell-session-state.js'
import { recordShellCommand } from '../shell-session.js'

/**
 * An operator's allow rule decides on the line as the session reads it: a
 * line that stores a subscript into a name an earlier call made an integer is
 * not the plain assignment the rule was written for. The gate enters the
 * session itself, so no caller has to.
 */

afterEach(() => forgetAllShellSessions())

const LATER = "x='a[$(:>M)]'"

function gateAllowingPlainLines(): AuthorizationGate {
	return new AuthorizationGate(
		{
			enabled: true,
			rules: [
				{
					type: 'predicate',
					description: 'plain lines only',
					decide: (call) => {
						const line = (call.toolInput as { command: string }).command
						return decomposeCommandLine(line, call.commandDialect).opaque ? null : 'allow'
					},
				},
			],
			allowReadOnlyTools: false,
			denyDangerousPatterns: false,
			logDecisions: false,
		},
		NOOP_LOGGER,
	)
}

const ask = (gate: AuthorizationGate, sessionId?: string) =>
	gate.evaluate({
		toolName: 'bash',
		toolInput: { command: LATER },
		toolDef: undefined,
		commandDialect: 'bash',
		...(sessionId !== undefined ? { sessionId } : {}),
	}).decision

describe('the gate reads a line with its session', () => {
	it('allows the plain assignment when the session declared nothing', () => {
		expect(ask(gateAllowingPlainLines(), 's1')).toBe('allow')
	})

	it('no longer allows it once an earlier call made the name an integer', () => {
		recordShellCommand('s1', 'declare -i x')
		const gate = gateAllowingPlainLines()
		expect(ask(gate, 's1')).not.toBe('allow')
		expect(ask(gate, 's2')).toBe('allow')
		expect(ask(gate)).toBe('allow')
	})
})
