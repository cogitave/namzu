/**
 * The `schedule` and `session_loop` tools exist only where a person can
 * confirm: the interactive TUI. Never in `exec`, a scheduled run,
 * ACP, or a sub-agent (whose registry `createAgentSession` builds
 * separately from the host's `extraTools`).
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { HOSTS } from '../../config/session-options.js'

const SRC = fileURLToPath(new URL('../../', import.meta.url))

function sources(dir: string): string[] {
	const out: string[] = []
	for (const name of readdirSync(dir)) {
		const path = join(dir, name)
		if (statSync(path).isDirectory()) {
			if (name === '__tests__' || name === '__fixtures__') continue
			out.push(...sources(path))
		} else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path)
	}
	return out
}

function filesMentioning(pattern: RegExp): string[] {
	return sources(SRC)
		.filter((file) => pattern.test(readFileSync(file, 'utf8')))
		.map((file) => relative(SRC, file).replaceAll('\\', '/'))
		.sort()
}

describe('where the schedule tools are registered', () => {
	it('only the TUI integration and the desktop host build them, and only the TUI builds the loops', () => {
		expect(filesMentioning(/buildScheduleTools|buildSessionLoopTools/)).toEqual([
			'commands/desktop-host-schedule-tool.ts',
			'tui/schedule/integration.ts',
		])
		// A desktop conversation has no tick and no screen of its own: the schedule tool alone.
		expect(filesMentioning(/buildSessionLoopTools|buildSessionTimerTools|buildWakeUpTool/)).toEqual(
			['tui/schedule/integration.ts'],
		)
	})

	it('only the App and the desktop host hand a session extra tools, and agent.ts adds them to the main registry alone', () => {
		// A scheduled run hands its session `schedule_self` alone (see the guard below).
		expect(filesMentioning(/extraTools:/)).toEqual([
			'commands/acp.ts',
			'schedule/fire/fire.ts',
			'tui/App.tsx',
		])
		// The desktop host hands over the skill-save tool and, when its host descriptor says a person
		// can confirm on a card, the schedule tool: never the loops, timers or wake-up.
		const acp = readFileSync(join(SRC, 'commands/acp.ts'), 'utf8')
		const extra = acp.slice(
			acp.indexOf('extraTools: ['),
			acp.indexOf('settingsTools', acp.indexOf('extraTools: [')),
		)
		expect(extra).toContain('buildSaveSkillTool(')
		expect(extra).toContain('host.mountsScheduleTool')
		expect(extra).not.toMatch(/buildScheduleTools|buildSessionLoopTools/)
		const agent = readFileSync(join(SRC, 'tui/agent.ts'), 'utf8')
		const buildToolsAt = agent.indexOf('buildTools: () => {')
		const extraAt = agent.indexOf(
			"if (options.extraTools && options.extraTools.length > 0) {\n\t\ttoolsets.push(toolset('extra', options.extraTools))",
		)
		expect(extraAt).toBeGreaterThan(buildToolsAt)
		const buildToolsBody = agent.slice(
			buildToolsAt,
			agent.indexOf('authorizationGate: gateFor(sessionRules),', buildToolsAt),
		)
		expect(buildToolsBody).not.toContain('extraTools')
	})

	it('a scheduled run never offers the question tool or the schedule tools, and hands over schedule_self alone', () => {
		const fire = readFileSync(join(SRC, 'schedule/fire/fire.ts'), 'utf8')
		expect(fire).not.toMatch(/askUser:\s*true/)
		expect(fire).not.toMatch(/buildScheduleTools|buildSessionLoopTools/)
		// One `extraTools` entry, and it is the run's own door to its own job.
		expect(fire.match(/extraTools/g)).toHaveLength(1)
		expect(fire).toContain('buildScheduleSelfTool(')
		expect(fire).toContain('HOSTS.scheduled.mountsScheduleSelfTool')
	})

	it('only a scheduled run mounts schedule_self, and a host that mounts schedule never does', () => {
		const hosts = Object.entries(HOSTS) as [string, (typeof HOSTS)[keyof typeof HOSTS]][]
		expect(hosts.filter(([, h]) => h.mountsScheduleSelfTool).map(([name]) => name)).toEqual([
			'scheduled',
		])
		expect(HOSTS.scheduled.mountsScheduleTool).toBe(false)
		for (const [name, host] of hosts)
			expect(host.mountsScheduleTool && host.mountsScheduleSelfTool, name).toBe(false)
		// Nothing but the scheduled run's fire builds the tool.
		expect(filesMentioning(/buildScheduleSelfTool/)).toEqual(['schedule/fire/fire.ts'])
	})
})
