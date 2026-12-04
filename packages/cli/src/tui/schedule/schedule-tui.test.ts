/**
 * The TUI's scheduler surfaces: answering a parked scheduled run under the
 * job's rules, the model-tool host that computes what it shows, `/loop`'s
 * timing, and the startup line.
 */

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import {
	NOOP_LOGGER,
	buildScheduleTools,
	defineTool,
	generateScheduleRunId,
	mcpJsonSchemaToZod,
} from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { answerModelsListing } from '../../__fixtures__/models-endpoint.js'
import { openLivePeers } from '../../integrations/peers/runtime.js'
import { openSessions, startConversation } from '../../integrations/sessions/store.js'
import { __resetCliLoggerForTests } from '../../logging.js'
import {
	DEEPSEEK,
	type Sandbox,
	completion,
	confirmedJob,
	recordingContext,
	sandbox,
} from '../../schedule/__tests__/fixtures.js'
import { confirmJob } from '../../schedule/build.js'
import { settleAnsweredPark } from '../../schedule/commands/lifecycle.js'
import { ScheduleDaemon } from '../../schedule/daemon/daemon.js'
import { runFire } from '../../schedule/fire/fire.js'
import { plannedScratchFolder } from '../../schedule/folder.js'
import { appendHistory, foldHistory, readHistory } from '../../schedule/store/history.js'
import { confirmationHolds, listJobs, readJob, updateJob } from '../../schedule/store/jobs.js'
import { addNote } from '../../schedule/store/notes.js'
import { writePendingEdit } from '../../schedule/store/pending-edit.js'
import { readState, writeState } from '../../schedule/store/state.js'
import {
	type PermissionRequest,
	type ScreenPermissionRequest,
	type UserQuestion,
	createAgentSession,
} from '../agent.js'
import {
	type ScheduleCommandContext,
	listScheduleJobs,
	runScheduleCommand,
} from './host-commands.js'
import { SessionLoopScheduler } from './loop-host.js'
import {
	type ScheduledResumeParams,
	prepareScheduledResume,
	scheduledResumeMismatch,
} from './resume.js'
import { scheduleStartupLine } from './startup.js'
import { createScheduleToolHost } from './tool-host.js'

let sb: Sandbox
let responses: (() => Response)[]
beforeEach(() => {
	sb = sandbox()
	responses = []
	vi.stubGlobal(
		'fetch',
		answerModelsListing(vi.fn<typeof fetch>(async () => (responses.shift() ?? completion)())),
	)
})
afterEach(() => {
	vi.unstubAllGlobals()
	__resetCliLoggerForTests()
	sb.cleanup()
})

const agent = {
	probeAgentSession: async () => ({
		preferences: null,
		needsRepickReason: null,
		detected: [DEEPSEEK],
		credentialGap: null,
	}),
	createAgentSession,
}

const HANDOFF_REASON = 'Sign in to example.test in the browser, then continue.'
let probeRuns = 0

/** The real session, with one tool that asks for a person. */
const handoffAgent = {
	...agent,
	createAgentSession: ((prefs, detected, options) =>
		createAgentSession(prefs, detected, {
			toolLoading: 'eager',
			...options,
			extraTools: [handoffProbe()],
		})) as typeof createAgentSession,
}

function handoffProbe() {
	return defineTool({
		name: 'sign_in_probe',
		description: 'Opens a page that turns out to need a sign-in',
		inputSchema: mcpJsonSchemaToZod({ type: 'object', properties: {} }),
		category: 'custom',
		permissions: [],
		readOnly: true,
		destructive: false,
		concurrencySafe: true,
		async execute() {
			probeRuns++
			return {
				success: false,
				output: 'The page is a sign-in form.',
				error: 'sign-in required',
				handoff: {
					kind: 'human-required' as const,
					reason: HANDOFF_REASON,
					detail: { origin: 'https://example.test' },
				},
			}
		},
	})
}

/** Run the job once until it parks, as the daemon would, and record the park in its state. */
async function parkedRun(marker: string) {
	const job = confirmedJob(sb, { permissions: { preset: 'edit-in-folder' } })
	responses.push(() => completion({ name: 'bash', input: { command: `touch ${marker}` } }))
	return await runUntilParked(job, agent)
}

/** Run a job whose one tool call asks for a person, until it parks. */
async function handoffParkedRun() {
	probeRuns = 0
	const job = confirmedJob(sb, {
		permissions: { rules: {}, unmatched: 'allow' },
		allowUnattendedHost: true,
	})
	responses.push(() => completion({ name: 'sign_in_probe', input: {} }))
	return await runUntilParked(job, handoffAgent)
}

async function runUntilParked(job: ReturnType<typeof confirmedJob>, runAgent: typeof agent) {
	let childExit: Promise<number> | undefined
	const d = new ScheduleDaemon({
		paths: sb.paths,
		log: NOOP_LOGGER,
		version: 't',
		epoch: 'e',
		maxConcurrentRuns: 1,
		notifications: false,
		spawnFire: (req) => {
			childExit = runFire(
				recordingContext(),
				sb.paths,
				{
					jobId: req.job.id,
					runId: req.runId,
					key: req.key,
					revision: req.job.revision,
					trigger: req.trigger,
				},
				{ agent: runAgent, keepLogging: true },
			)
			return { exited: childExit, terminate: () => {} }
		},
		notify: async () => {},
		fingerprint: () => 'x',
		watchJobs: false,
	})
	await d.claimOwnership()
	d.requestRunNow(job.id)
	await d.tick()
	if (!childExit) throw new Error('the scheduled child was not started')
	await childExit
	await d.settled()
	const run = readState(sb.paths, job.id).activeRun
	expect(run?.status).toBe('awaiting-approval')
	return { job, run: run as NonNullable<typeof run>, daemon: d }
}

describe('answering a parked scheduled run', () => {
	it('runs exactly the parked batch, asks about every later call under the job’s rules, and the daemon records it completed', async () => {
		const marker = join(sb.project, 'marker')
		const second = join(sb.project, 'second')
		const third = join(sb.project, 'third')
		const { job, run, daemon } = await parkedRun(marker)
		expect(existsSync(marker)).toBe(false)

		const asked: ScreenPermissionRequest[] = []
		const ask = async (request: ScreenPermissionRequest) => {
			asked.push(request)
			// The parked batch: yes. The next: "allow all" — which the screen
			// does not offer a scheduled turn, and which, arriving anyway, is
			// taken as yes for that batch only. The one after: no.
			return asked.length === 1
				? ({ kind: 'approve' } as const)
				: asked.length === 2
					? ({ kind: 'approve-all' } as const)
					: ({ kind: 'reject', feedback: 'not now' } as const)
		}
		const scheduled = (await prepareScheduledResume({
			home: sb.home,
			sessionId: run.sessionId as string,
			operatorMode: 'auto',
			environment: { cwd: sb.project, roots: [], sandboxed: false },
			ask,
			say: () => {},
		})) as ScheduledResumeParams | undefined
		expect(scheduled?.pendingDecision).toEqual({ action: 'approve_tools' })
		// Told the time now: the park may have waited days for this answer.
		expect(scheduled?.systemNote).toMatch(/^It is now \w+day, .*This is the current local time/)
		expect(scheduled?.model).toEqual({
			provider: 'deepseek',
			model: 'deepseek-chat',
		})
		expect(scheduled?.permissionMode).toBe('prompt')
		expect(asked[0]?.toolCalls[0]?.name).toBe('bash')

		// After the parked batch's result, the model asks for two more commands.
		const requestedModels: unknown[] = []
		vi.stubGlobal(
			'fetch',
			answerModelsListing(
				vi.fn<typeof fetch>(async (_input, init) => {
					const body = String(init?.body ?? '')
					requestedModels.push((JSON.parse(body) as { model?: unknown }).model)
					if (!body.includes('call_2'))
						return completion({
							name: 'bash',
							input: { command: `touch ${second}` },
							id: 'call_2',
						})
					if (!body.includes('call_3'))
						return completion({
							name: 'bash',
							input: { command: `touch ${third}` },
							id: 'call_3',
						})
					return completion()
				}),
			),
		)
		// The TUI's session for this folder: its own rules would allow bash
		// outright, and it is on another model than the job's.
		const sessions = await openSessions(sb.project, { stateRoot: sb.home })
		const session = await createAgentSession(
			{
				version: 3,
				providers: [{ id: 'deepseek', model: 'deepseek-reasoner' }],
				subagents: { active: [] },
			},
			[DEEPSEEK],
			{
				cwd: sb.project,
				stateRoot: sb.home,
				conversationSessions: sessions,
				rules: [{ type: 'allow_by_name', toolNames: ['bash'] }],
				scope: {
					sessionId: run.sessionId as never,
					topicId: sessions.topicId,
					projectId: sessions.projectId,
					tenantId: sessions.tenantId,
				},
			},
		)
		try {
			for await (const event of session.resumePaused({
				turnId: run.turnId as string,
				...scheduled,
			})) {
				if (event.kind === 'error') throw new Error(event.message)
			}
		} finally {
			await session.close()
		}
		expect(existsSync(marker)).toBe(true)
		expect(existsSync(second)).toBe(true)
		expect(existsSync(third)).toBe(false)
		expect(asked).toHaveLength(3)
		// Every request of the resumed turn went to the job's model, not the session's.
		expect(requestedModels.length).toBeGreaterThan(0)
		expect(new Set(requestedModels)).toEqual(new Set(['deepseek-chat']))
		// Every prompt was put to the screen as batch-only: no "allow all" on it.
		expect(asked.every((request) => request.batchOnly === true)).toBe(true)

		await daemon.tick()
		const record = foldHistory(readHistory(sb.paths, job.id)).find(
			(r) => r.kind === 'run' && r.runId === run.runId,
		)
		expect(record).toMatchObject({ status: 'completed' })
	})

	it('offers Continue or Abandon for a run a tool paused for a person, and Continue calls the model with the results', async () => {
		const { job, run, daemon } = await handoffParkedRun()
		await daemon.releaseOwnership()
		expect(probeRuns).toBe(1)
		const said: string[] = []
		const questions: UserQuestion[] = []
		const asked: ScreenPermissionRequest[] = []
		const scheduled = await prepareScheduledResume({
			home: sb.home,
			sessionId: run.sessionId as string,
			operatorMode: 'auto',
			environment: { cwd: sb.project, roots: [], sandboxed: false },
			ask: async (request) => {
				asked.push(request)
				return { kind: 'approve' }
			},
			choose: async (question) => {
				questions.push(question)
				return { kind: 'answer', selectedOptionIds: ['continue'] }
			},
			say: (text) => said.push(text),
		})
		// No batch to approve: the choice is all that is asked.
		expect(asked).toHaveLength(0)
		expect(questions).toHaveLength(1)
		expect(questions[0]?.options.map((option) => option.label)).toEqual(['Continue', 'Abandon'])
		expect(said.join('\n')).toContain(HANDOFF_REASON)
		expect(said.join('\n')).toContain('site https://example.test')
		expect(said.join('\n')).not.toContain('origin: ')
		// Continuing permits one retry without claiming the handoff is resolved.
		const note = scheduled && 'systemNote' in scheduled ? scheduled.systemNote : undefined
		expect(note).toContain(`a tool needed a person: ${HANDOFF_REASON}`)
		expect(note).toContain('that choice does not confirm the issue was resolved')
		expect(note).toContain('Try the step that stopped again once')
		expect(note).toContain('never type a password or a code')
		expect(note).toMatch(/It is now \w+day, /)
		expect(scheduled && 'pendingDecision' in scheduled).toBe(false)
		expect(scheduled && 'model' in scheduled ? scheduled.model : undefined).toEqual({
			provider: 'deepseek',
			model: 'deepseek-chat',
		})

		const bodies: string[] = []
		vi.stubGlobal(
			'fetch',
			answerModelsListing(
				vi.fn<typeof fetch>(async (_input, init) => {
					bodies.push(String(init?.body ?? ''))
					return completion()
				}),
			),
		)
		const sessions = await openSessions(sb.project, { stateRoot: sb.home })
		const session = await createAgentSession(
			{
				version: 3,
				providers: [{ id: 'deepseek' }],
				subagents: { active: [] },
			},
			[DEEPSEEK],
			{
				cwd: sb.project,
				stateRoot: sb.home,
				conversationSessions: sessions,
				extraTools: [handoffProbe()],
				scope: {
					sessionId: run.sessionId as never,
					topicId: sessions.topicId,
					projectId: sessions.projectId,
					tenantId: sessions.tenantId,
				},
			},
		)
		try {
			for await (const event of session.resumePaused({
				turnId: run.turnId as string,
				...(scheduled as ScheduledResumeParams),
			})) {
				if (event.kind === 'error') throw new Error(event.message)
			}
		} finally {
			await session.close()
		}
		// The next step was a model call that saw the tool's result; the tool
		// did not run again.
		// The turn's own requests; a history lookup the session makes on the
		// side is not one.
		const turnRequests = bodies.filter((body) => body.includes('You are Namzu'))
		expect(turnRequests).toHaveLength(1)
		expect(turnRequests[0]).toContain('The page is a sign-in form.')
		expect(probeRuns).toBe(1)
		const settled = await settleAnsweredPark(sb.paths, job.id)
		expect(settled?.lastRun).toMatchObject({
			runId: run.runId,
			status: 'completed',
		})
	})

	it('abandons a handoff park when the operator chooses Abandon, and leaves it waiting on Esc', async () => {
		const { job, run } = await handoffParkedRun()
		const prepare = (answer: 'continue' | 'abandon' | 'skip') =>
			prepareScheduledResume({
				home: sb.home,
				sessionId: run.sessionId as string,
				operatorMode: 'auto',
				environment: { cwd: sb.project, roots: [], sandboxed: false },
				ask: async () => ({ kind: 'approve' }),
				choose: async () =>
					answer === 'skip' ? { kind: 'skip' } : { kind: 'answer', selectedOptionIds: [answer] },
				say: () => {},
			})
		expect(await prepare('skip')).toEqual({ leave: true })
		expect(readState(sb.paths, job.id).activeRun?.status).toBe('awaiting-approval')
		const choice = await prepare('abandon')
		expect(choice && 'abandon' in choice).toBe(true)
	})

	it('is not a scheduled park for any other session', async () => {
		const sessions = await openSessions(sb.project, { stateRoot: sb.home })
		const id = await startConversation(sessions)
		expect(
			await prepareScheduledResume({
				home: sb.home,
				sessionId: id,
				operatorMode: 'auto',
				environment: { cwd: sb.project, roots: [], sandboxed: false },
				ask: async () => ({ kind: 'approve' }),
				say: () => {},
			}),
		).toBeUndefined()
	})

	it('refuses a session whose sandbox or roots differ from the job’s, before asking anything', async () => {
		const marker = join(sb.project, 'marker')
		const { run } = await parkedRun(marker)
		const asked: PermissionRequest[] = []
		const attempt = (environment: {
			cwd: string
			roots: string[]
			sandboxed: boolean
			providers?: string[]
		}) =>
			prepareScheduledResume({
				home: sb.home,
				sessionId: run.sessionId as string,
				operatorMode: 'auto',
				environment,
				ask: async (request) => {
					asked.push(request)
					return { kind: 'approve' }
				},
				say: () => {},
			})
		await expect(attempt({ cwd: sb.project, roots: [], sandboxed: true })).rejects.toThrow(
			/runs commands on this computer and this conversation runs them in a sandbox.*namzu resume/,
		)
		await expect(attempt({ cwd: sb.project, roots: [sb.root], sandboxed: false })).rejects.toThrow(
			/also reaches/,
		)
		await expect(
			attempt({
				cwd: sb.project,
				roots: [],
				sandboxed: false,
				providers: ['anthropic'],
			}),
		).rejects.toThrow(
			/runs on deepseek\/deepseek-chat and this conversation has no credential for deepseek/,
		)
		expect(asked).toHaveLength(0)
	})

	it('records the run’s end in its job once the answered turn is over, with no scheduler, once', async () => {
		const marker = join(sb.project, 'marker')
		const { job, run, daemon } = await parkedRun(marker)
		await daemon.releaseOwnership()
		// Still parked: nothing to settle, the run stays waiting.
		await settleAnsweredPark(sb.paths, job.id)
		expect(readState(sb.paths, job.id).activeRun?.status).toBe('awaiting-approval')

		const scheduled = await prepareScheduledResume({
			home: sb.home,
			sessionId: run.sessionId as string,
			operatorMode: 'auto',
			environment: { cwd: sb.project, roots: [], sandboxed: false },
			ask: async () => ({ kind: 'approve' }),
			say: () => {},
		})
		vi.stubGlobal('fetch', answerModelsListing(vi.fn<typeof fetch>(async () => completion())))
		const sessions = await openSessions(sb.project, { stateRoot: sb.home })
		const session = await createAgentSession(
			{
				version: 3,
				providers: [{ id: 'deepseek' }],
				subagents: { active: [] },
			},
			[DEEPSEEK],
			{
				cwd: sb.project,
				stateRoot: sb.home,
				conversationSessions: sessions,
				scope: {
					sessionId: run.sessionId as never,
					topicId: sessions.topicId,
					projectId: sessions.projectId,
					tenantId: sessions.tenantId,
				},
			},
		)
		try {
			for await (const event of session.resumePaused({
				turnId: run.turnId as string,
				...scheduled,
			})) {
				if (event.kind === 'error') throw new Error(event.message)
			}
		} finally {
			await session.close()
		}
		// No scheduler ticks here: the answer path settles it.
		const settled = await settleAnsweredPark(sb.paths, job.id)
		expect(settled?.activeRun).toBeUndefined()
		expect(settled?.lastRun).toMatchObject({
			runId: run.runId,
			status: 'completed',
		})
		// Settling again (a scheduler doing it too) writes nothing more.
		await settleAnsweredPark(sb.paths, job.id)
		const runs = readHistory(sb.paths, job.id).filter(
			(r) => r.kind === 'run' && r.runId === run.runId && r.status === 'completed',
		)
		expect(runs).toHaveLength(1)
		expect(foldHistory(readHistory(sb.paths, job.id)).find((r) => r.kind === 'run')).toMatchObject({
			status: 'completed',
		})
	})

	it('names every way a session differs from the job', () => {
		const other = mkdtempSync(join(sb.osHome, 'extra-'))
		const job = confirmedJob(sb, {
			// A job that can run commands: where they run is one of the differences.
			permissions: {
				preset: 'edit-in-folder',
				execution: 'sandbox',
				additionalDirectories: [other],
			},
		})
		expect(
			scheduledResumeMismatch(job, {
				cwd: sb.project,
				roots: [other],
				sandboxed: true,
			}),
		).toEqual([])
		const reasons = scheduledResumeMismatch(job, {
			cwd: sb.osHome,
			roots: [],
			sandboxed: false,
		})
		expect(reasons).toEqual([
			expect.stringMatching(/in a sandbox and this conversation runs them on this computer/),
			expect.stringMatching(/folder is not the job/),
			expect.stringMatching(/does not reach/),
		])
	})
})

describe('/schedule confirm for a script job', () => {
	it('reviews the full saved script in the bounded screen and confirms it paused only after consent', async () => {
		const body = 'echo first\necho second'
		const original = confirmedJob(sb, {
			name: 'reviewed-script',
			runKind: 'script',
			script: { body, shell: 'sh' as const },
			permissions: { rules: { bash: 'allow' }, unmatched: 'deny' },
		})
		updateJob(sb.paths, original.id, original.revision, (job) => ({
			...job,
			state: 'pending-confirmation',
			confirmation: null,
		}))
		const said: string[] = []
		const reviewed: string[] = []
		const context: ScheduleCommandContext = {
			home: sb.home,
			cwd: sb.project,
			config: {},
			say: (text: string) => said.push(text),
			ask: async () => {
				throw new Error('the old question must not open')
			},
			review: async (request) => {
				expect(request.action).toBe('confirm')
				expect(request.preview.name).toBe(original.name)
				expect(request.preview.script?.body).toBe(body)
				expect(request.fullText).toContain('  │ echo first\n  │ echo second')
				expect(request.fullText).toContain('Permissions')
				reviewed.push(request.fullText)
				return reviewed.length === 1 ? 'cancel' : 'create-paused'
			},
		}
		await runScheduleCommand(['confirm', original.name], context)
		expect(readJob(sb.paths, original.id)?.state).toBe('pending-confirmation')
		expect(said).toEqual([`Not confirmed; ${original.name} stays pending-confirmation.`])
		await runScheduleCommand(['confirm', original.name], context)
		expect(reviewed).toHaveLength(2)
		expect(said).toEqual([
			`Not confirmed; ${original.name} stays pending-confirmation.`,
			`Confirmed ${original.name} (paused).`,
		])
		const stored = readJob(sb.paths, original.id)
		expect(stored?.state).toBe('paused')
		expect(stored && confirmationHolds(stored)).toBe(true)
	})

	it('shows control and bidi characters as code points without changing the confirmed script', async () => {
		const body = `echo 'a\u001b[2J\u202e'`
		const original = confirmedJob(sb, {
			name: 'hidden-script',
			runKind: 'script',
			script: { body, shell: 'sh' as const },
			permissions: { rules: { bash: 'allow' }, unmatched: 'deny' },
		})
		updateJob(sb.paths, original.id, original.revision, (job) => ({
			...job,
			state: 'pending-confirmation',
			confirmation: null,
		}))
		const said: string[] = []
		await runScheduleCommand(['confirm', original.name], {
			home: sb.home,
			cwd: sb.project,
			config: {},
			say: (text) => said.push(text),
			ask: async () => {
				const preview = said.join('\n')
				expect(preview).toContain('\\u{001b}[2J\\u{202e}')
				expect(preview).not.toContain('\u001b')
				expect(preview).not.toContain('\u202e')
				return { kind: 'answer', selectedOptionIds: ['create'] }
			},
		})
		const stored = readJob(sb.paths, original.id)
		expect(stored?.script?.body).toBe(body)
		expect(stored && confirmationHolds(stored)).toBe(true)
	})

	it('projects hidden characters in a persisted folder path on the job list', async () => {
		const original = confirmedJob(sb, { name: 'listed' })
		const folder = `${sb.project}\u001b[2J\u202e`
		updateJob(sb.paths, original.id, original.revision, (job) => ({
			...job,
			folder: { path: folder, canonical: folder },
		}))
		const listed = await listScheduleJobs({
			home: sb.home,
			cwd: sb.project,
			config: {},
			say: () => {},
			ask: async () => ({ kind: 'answer', selectedOptionIds: [] }),
		})
		expect(listed).toContain('\\u{001b}[2J\\u{202e}')
		expect(listed).not.toContain('\u001b')
		expect(listed).not.toContain('\u202e')
	})

	it.each(['script', 'script+agent'] as const)(
		'shows the exact %s body and shell before binding its confirmation',
		async (runKind) => {
			const name = runKind === 'script' ? 'pending-script' : 'pending-gate'
			const shell = 'sh' as const
			const body = 'echo first\necho second'
			const original = confirmedJob(sb, {
				name,
				runKind,
				script: { body, shell },
				permissions: { rules: { bash: 'allow' }, unmatched: 'deny' },
			})
			updateJob(sb.paths, original.id, original.revision, (job) => ({
				...job,
				state: 'pending-confirmation',
				confirmation: null,
			}))
			const said: string[] = []
			let asked = 0
			await runScheduleCommand(['confirm', name], {
				home: sb.home,
				cwd: sb.project,
				config: {},
				say: (text) => said.push(text),
				ask: async () => {
					asked++
					expect(said[0]).toContain(
						`${runKind === 'script' ? 'Script' : 'Wake-gate script'} (exactly as it will run, ${shell}`,
					)
					expect(said[0]).toContain('  │ echo first\n  │ echo second')
					if (runKind === 'script') expect(said[0]).not.toContain('\nPrompt\n')
					else expect(said[0]).toContain('Prompt (used only when the wake-gate says wake: true)')
					return { kind: 'answer', selectedOptionIds: ['create'] }
				},
			})
			expect(asked).toBe(1)
			const confirmed = readJob(sb.paths, original.id)
			expect(confirmed?.state).toBe('active')
			expect(confirmed && confirmationHolds(confirmed)).toBe(true)
		},
	)

	it('refuses a hand-edited dangerous script before asking for confirmation', async () => {
		const original = confirmedJob(sb, {
			name: 'unsafe-script',
			runKind: 'script',
			script: { body: 'echo safe', shell: 'sh' as const },
			permissions: { rules: { bash: 'allow' }, unmatched: 'deny' },
		})
		const path = sb.paths.job(original.id)
		const edited = JSON.parse(readFileSync(path, 'utf8'))
		edited.script.body = 'systemctl --user stop namzu-scheduler'
		writeFileSync(path, JSON.stringify(edited))
		const said: string[] = []
		let asked = 0
		await runScheduleCommand(['confirm', original.name], {
			home: sb.home,
			cwd: sb.project,
			config: {},
			say: (text) => said.push(text),
			ask: async () => {
				asked++
				return { kind: 'answer', selectedOptionIds: ['create'] }
			},
		})
		expect(asked).toBe(0)
		expect(said.join('\n')).toMatch(/script was refused.*scheduled-run floor refused/is)
		expect(
			confirmationHolds(readJob(sb.paths, original.id) as NonNullable<ReturnType<typeof readJob>>),
		).toBe(false)
	})
})

describe('/schedule confirm for an agent job', () => {
	it.each([0, 125_000])(
		'reviews the saved %s token budget without a zero daily ceiling',
		async (tokenBudget) => {
			const original = confirmedJob(sb, { when: 'every 5m', budget: { tokenBudget } })
			updateJob(sb.paths, original.id, original.revision, (job) => ({
				...job,
				state: 'pending-confirmation',
				confirmation: null,
			}))
			let reviewed = false
			await runScheduleCommand(['confirm', original.name], {
				home: sb.home,
				cwd: sb.project,
				config: { limits: { tokenBudget: 25_000 } },
				say: () => {},
				ask: async () => {
					throw new Error('the legacy question must not open')
				},
				review: async (request) => {
					reviewed = true
					expect(request.preview.budget.tokenBudget).toBe(tokenBudget)
					expect(request.preview.dailyTokenCeiling).toBe(
						tokenBudget === 0 ? undefined : 288 * tokenBudget,
					)
					if (tokenBudget === 0) {
						expect(request.fullText).toContain('no token limit')
						expect(request.fullText).not.toContain('0 tokens')
					}
					return 'cancel'
				},
			})
			expect(reviewed).toBe(true)
			expect(readJob(sb.paths, original.id)?.state).toBe('pending-confirmation')
		},
	)
})

describe('/schedule add', () => {
	it('uses the bounded review without calling an operator request model-proposed', async () => {
		const said: string[] = []
		let reviewed = false
		await runScheduleCommand(['add', 'manual-job', '"every 5m"', 'read-only', 'Check status.'], {
			home: sb.home,
			cwd: sb.project,
			config: {},
			model: { provider: 'deepseek', model: 'deepseek-chat' },
			say: (text) => said.push(text),
			ask: async () => {
				throw new Error('the old question must not open')
			},
			review: async (request) => {
				reviewed = true
				expect(request.action).toBe('create')
				expect(request.proposedByModel).toBe(false)
				expect(request.fullText).toContain('Prompt\n  │ Check status.')
				return 'cancel'
			},
		})
		expect(reviewed).toBe(true)
		expect(said).toEqual(['Not created.'])
		expect(listJobs(sb.paths).jobs).toHaveLength(0)
	})
})

describe('the schedule tool’s host', () => {
	function host(
		answer: string,
		cwd = () => sb.project,
		review?: Parameters<typeof createScheduleToolHost>[0]['review'],
		sourceConversation?: Parameters<typeof createScheduleToolHost>[0]['sourceConversation'],
		config: Parameters<typeof createScheduleToolHost>[0]['config'] = () => ({}),
	) {
		const said: string[] = []
		const questions: { options: { id: string }[] }[] = []
		const h = createScheduleToolHost({
			home: () => sb.home,
			cwd,
			extraRoots: () => [],
			model: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
			config,
			sessionId: () => undefined,
			...(sourceConversation ? { sourceConversation } : {}),
			say: (t) => said.push(t),
			ask: async (q) => {
				questions.push(q as never)
				return answer === 'skip'
					? { kind: 'skip' }
					: { kind: 'answer', selectedOptionIds: [answer] }
			},
			...(review ? { review } : {}),
		})
		const [tool] = buildScheduleTools(h)
		return { host: h, tool: tool as NonNullable<typeof tool>, said, questions }
	}
	const input = {
		action: 'create',
		name: 'proposed',
		prompt: 'List the TODO comments.',
		when: '0 9 * * 1-5',
		tz: 'UTC',
		permissions: { preset: 'read-only', unmatched: 'deny' },
	}
	const sourceConversation = {
		kind: 'source-conversation' as const,
		sessionId: 'source-session',
		projectSlug: 'source-project',
		projectId: 'project-id',
		tenantId: 'tenant-id',
	}

	it.each([
		{ inherited: undefined, proposed: undefined, expected: 0 },
		{ inherited: 0, proposed: undefined, expected: 0 },
		{ inherited: 125_000, proposed: undefined, expected: 125_000 },
		{ inherited: 125_000, proposed: 0, expected: 0 },
		{ inherited: 0, proposed: 125_000, expected: 125_000 },
	])(
		'previews inherited $inherited and proposed $proposed tokens without turning unlimited into free',
		async ({ inherited, proposed, expected }) => {
			const h = host(
				'cancel',
				() => sb.project,
				undefined,
				undefined,
				() => ({
					limits: { ...(inherited === undefined ? {} : { tokenBudget: inherited }) },
				}),
			)
			const draft = {
				...input,
				when: 'every 5m',
				permissions: { preset: 'read-only' as const, unmatched: 'deny' as const },
				...(proposed === undefined ? {} : { budget: { tokenBudget: proposed } }),
			}
			const preview = await h.host.preview(draft)
			expect(preview.budget.tokenBudget).toBe(expected)
			expect(preview.dailyTokenCeiling).toBe(expected === 0 ? undefined : 288 * expected)
			await h.tool.execute(draft, {} as never)
			const shown = h.said.join('\n')
			if (expected === 0) {
				expect(shown).toContain('Budget      no token limit, 50 iterations, 30 min per run')
				expect(shown).toContain('Ceiling     no daily token limit')
				expect(shown).not.toContain('0 tokens')
				expect(shown).not.toContain('may not cover even a few model calls')
			} else {
				expect(shown).toContain('Budget      125,000 tokens')
				expect(shown).toContain('36,000,000 tokens a day')
			}
			if (proposed === 0 && inherited !== 0) {
				expect(shown).toContain('no token limit per run (the default is 125,000)')
			}
			if (proposed !== undefined && inherited === 0) {
				expect(shown).toContain('125,000 tokens per run (the default is no token limit)')
			}
		},
	)

	it('previews a no-project script without creating a folder and binds its source conversation on confirmation', async () => {
		const {
			host: scheduleHost,
			tool,
			said,
		} = host(
			'create',
			() => sb.home,
			undefined,
			() => sourceConversation,
		)
		const draft = {
			name: 'project-free',
			runKind: 'script' as const,
			workspace: 'none' as const,
			script: { body: 'echo status', shell: 'bash' as const },
			when: 'every 1m',
			permissions: { rules: {}, unmatched: 'deny' as const },
		}
		const preview = await scheduleHost.preview(draft)
		expect(preview.workspace).toBe('none')
		expect(preview.delivery).toEqual(sourceConversation)
		expect(existsSync(preview.folder)).toBe(false)
		const result = await tool.execute({ action: 'create', ...draft, kind: 'script' }, {} as never)
		expect(result.success).toBe(true)
		const [job] = listJobs(sb.paths).jobs
		expect(job?.workspace).toBe('none')
		expect(job?.delivery).toEqual(sourceConversation)
		expect(existsSync(job?.folder.canonical as string)).toBe(true)
		expect(said[0]).toContain('private scratch directory')
		expect(said[0]).toContain('post back to the source conversation')
		expect(said[0]).not.toContain(job?.folder.canonical)
		const listed = await tool.execute({ action: 'list' }, {} as never)
		expect(listed.output).toContain('Private scheduler workspace (no project)')
	})

	it('an edit preserves a no-project script workspace, job id and source binding', async () => {
		const create = host(
			'create',
			() => sb.home,
			undefined,
			() => sourceConversation,
		)
		const made = await create.tool.execute(
			{
				action: 'create',
				name: 'project-free',
				kind: 'script',
				workspace: 'none',
				script: { body: 'echo status', shell: 'bash' },
				when: 'every 1m',
				permissions: { rules: {}, unmatched: 'deny' },
			},
			{} as never,
		)
		expect(made.success).toBe(true)
		const [before] = listJobs(sb.paths).jobs
		const changed = await host('save', () => sb.home).tool.execute(
			{ action: 'update', job: 'project-free', when: 'every 5m' },
			{} as never,
		)
		expect(changed.success).toBe(true)
		const [after] = listJobs(sb.paths).jobs
		expect(after?.id).toBe(before?.id)
		expect(after?.folder).toEqual(before?.folder)
		expect(after?.workspace).toBe('none')
		expect(after?.delivery).toEqual(sourceConversation)
	})

	it('a model edit preserves source waiver run IDs confirmed by the operator', async () => {
		const original = confirmedJob(sb, {
			runKind: 'script',
			script: { body: 'echo status', shell: 'bash' },
			permissions: { rules: {}, unmatched: 'deny' },
		})
		const runId = generateScheduleRunId()
		updateJob(sb.paths, original.id, original.revision, (job) =>
			confirmJob(
				{ ...job, delivery: undefined, deliveryWaiverRunIds: [runId] },
				'cli-tty',
				new Date(),
				{ paths: sb.paths },
			),
		)
		const changed = await host('save', () => sb.home).tool.execute(
			{ action: 'update', job: original.name, when: 'every 5m' },
			{} as never,
		)
		expect(changed.success).toBe(true)
		const after = readJob(sb.paths, original.id)
		expect(after?.deliveryWaiverRunIds).toEqual([runId])
		expect(after && confirmationHolds(after)).toBe(true)
	})

	it('changes a pure script between a project and private workspace only after review', async () => {
		const script = {
			action: 'create',
			name: 'project-check',
			kind: 'script',
			script: { body: 'echo status', shell: 'bash' },
			when: 'every 1m',
			permissions: { rules: {}, unmatched: 'deny' },
		}
		expect((await host('create').tool.execute(script, {} as never)).success).toBe(true)
		const [before] = listJobs(sb.paths).jobs
		const scratch = plannedScratchFolder(sb.home, before?.id as string)
		expect(existsSync(scratch)).toBe(false)
		const proposal = { action: 'update', job: 'project-check', workspace: 'none' }
		expect((await host('cancel').tool.execute(proposal, {} as never)).success).toBe(false)
		expect(existsSync(scratch)).toBe(false)
		expect((await host('save').tool.execute(proposal, {} as never)).success).toBe(true)
		const [privateJob] = listJobs(sb.paths).jobs
		expect(privateJob?.id).toBe(before?.id)
		expect(privateJob?.workspace).toBe('none')
		expect(privateJob?.folder.canonical).toBe(scratch)
		expect(existsSync(scratch)).toBe(true)
		const restored = await host('save').tool.execute(
			{ action: 'update', job: 'project-check', folder: sb.project },
			{} as never,
		)
		expect(restored.success).toBe(true)
		const [projectJob] = listJobs(sb.paths).jobs
		expect(projectJob?.id).toBe(before?.id)
		expect(projectJob?.workspace).toBeUndefined()
		expect(projectJob?.folder.canonical).toBe(sb.project)
	})

	it('refuses TUI and model deletion while a source result awaits delivery', async () => {
		const job = confirmedJob(sb, { name: 'pending-result' })
		writeState(sb.paths, {
			...readState(sb.paths, job.id),
			deliveryPending: [
				{
					result: {
						v: 1,
						kind: 'schedule-run-result',
						jobId: job.id,
						runId: generateScheduleRunId(),
						status: 'completed',
						exitCode: 0,
						startedAt: '2026-09-30T08:00:00.000Z',
						endedAt: '2026-09-30T08:00:01.000Z',
					},
				},
			],
		})
		const said: string[] = []
		let asked = false
		await runScheduleCommand(['remove', job.name], {
			home: sb.home,
			cwd: sb.project,
			config: {},
			say: (line) => said.push(line),
			ask: async () => {
				asked = true
				return { kind: 'answer', selectedOptionIds: ['yes'] }
			},
		})
		expect(asked).toBe(false)
		expect(said.join('\n')).toContain('result that is still being saved')
		const blocked = await host('yes').tool.execute({ action: 'delete', job: job.name }, {} as never)
		expect(blocked.success).toBe(false)
		expect(blocked.error).toContain('result that is still being saved')
		expect(listJobs(sb.paths).jobs).toContainEqual(expect.objectContaining({ id: job.id }))
	})

	it('refuses deletion while a scheduled run is active', async () => {
		const job = confirmedJob(sb, { name: 'active-run' })
		writeState(sb.paths, {
			...readState(sb.paths, job.id),
			activeRun: {
				runId: generateScheduleRunId(),
				key: 'due-1',
				trigger: 'manual',
				startedAt: '2026-09-30T08:00:00.000Z',
				daemonEpoch: 'test',
				status: 'running',
			},
		})
		const blocked = await host('yes').tool.execute({ action: 'delete', job: job.name }, {} as never)
		expect(blocked.success).toBe(false)
		expect(listJobs(sb.paths).jobs).toContainEqual(expect.objectContaining({ id: job.id }))
	})

	it('shows its own computation with Cancel first, and creates a job only on Create', async () => {
		const { tool, said, questions } = host('cancel')
		expect((await tool.execute(input, {} as never)).success).toBe(false)
		expect(listJobs(sb.paths).jobs).toHaveLength(0)
		expect(questions[0]?.options[0]?.id).toBe('cancel')
		expect(said[0]).toContain('PROPOSED BY THE MODEL, NOT BY YOU')
		expect(said[0]).toContain(sb.project)
		expect(said[0]).toMatch(/at 09:00 on Monday through Friday \(UTC\)/)
		const yes = host('create')
		expect((await yes.tool.execute(input, {} as never)).success).toBe(true)
		const [job] = listJobs(sb.paths).jobs
		expect(job?.confirmation?.surface).toBe('tool-confirmed')
		expect(job?.state).toBe('active')
		expect(job?.model).toEqual({
			provider: 'deepseek',
			model: 'deepseek-chat',
		})
	})

	it('binds a job to a named live session in its folder, shows it, and refuses one that is not there', async () => {
		// The session registers under the same environment the tool's host reads, as a terminal and
		// the schedule tool inside it do: a runner that sets XDG_RUNTIME_DIR puts both in that folder.
		const peers = await openLivePeers({
			home: sb.home,
			cwd: sb.project,
			version: 'test',
			env: process.env,
			mode: () => 'auto',
			owner: () => 0,
			state: () => 'idle' as const,
			ready: () => true,
			available: () => {},
			report: () => {},
		})
		try {
			let fullText = ''
			const { tool } = host(
				'create',
				() => sb.project,
				async (review) => {
					fullText = review.fullText
					expect(review.preview.delivery).toMatchObject({ kind: 'session', ref: peers.ref })
					return 'create'
				},
			)
			expect((await tool.execute({ ...input, deliverTo: peers.ref }, {} as never)).success).toBe(
				true,
			)
			const [job] = listJobs(sb.paths).jobs
			expect(job?.delivery).toMatchObject({ kind: 'session', ref: peers.ref })
			expect(fullText).toMatch(/handed to the live session/)
			expect(fullText).toMatch(
				/Chosen by the model, not the default: the result goes to the live session/,
			)
			const refused = await tool.execute(
				{ ...input, name: 'ghost', deliverTo: 'no-such-session' },
				{} as never,
			)
			expect(refused.success).toBe(false)
			expect(refused.error).toMatch(/no live session/)
		} finally {
			await peers.close()
		}
	})

	it('shows a model-proposed expiry as one absolute instant, flagged as the model’s choice', async () => {
		let fullText = ''
		const { tool } = host(
			'create',
			() => sb.project,
			async (review) => {
				fullText = review.fullText
				expect(review.preview.expiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
				return 'create'
			},
		)
		expect((await tool.execute({ ...input, expires: 'in 30d' }, {} as never)).success).toBe(true)
		const [job] = listJobs(sb.paths).jobs
		expect(job?.expiresAt).toBeDefined()
		expect(fullText).toContain(job?.expiresAt)
		expect(fullText).toMatch(/Chosen by the model, not the default: a time limit/)
		const refused = await tool.execute({ ...input, name: 'early', expires: 'in 1m' }, {} as never)
		expect(refused.success).toBe(false)
		expect(refused.error).toMatch(/not after the first run/)
	})

	it('passes the whole host-computed proposal to the bounded review instead of printing it', async () => {
		let fullText = ''
		const { tool, said, questions } = host(
			'create',
			() => sb.project,
			async (review) => {
				fullText = review.fullText
				expect(review.action).toBe('create')
				expect(review.preview.name).toBe('proposed')
				return 'cancel'
			},
		)
		const result = await tool.execute(input, {} as never)
		expect(result.success).toBe(false)
		expect(said).toEqual([])
		expect(questions).toEqual([])
		expect(fullText).toContain('Permissions')
		expect(fullText).toContain('Prompt (exactly as the run will read it)')
		expect(listJobs(sb.paths).jobs).toHaveLength(0)
	})

	it('a skipped question is a cancel', async () => {
		const { tool } = host('skip')
		expect((await tool.execute(input, {} as never)).success).toBe(false)
		expect(listJobs(sb.paths).jobs).toHaveLength(0)
	})

	it('lists every job, whatever folder it runs in, and marks the session folder’s', async () => {
		// The operator's trial: the TUI ran in the home directory, the model
		// created a job in a folder below it, and `list` (no `allFolders`)
		// said "No scheduled jobs." while `namzu schedule list` showed it.
		const below = join(sb.project, 'scheduled-test')
		mkdirSync(below)
		const { tool } = host('create')
		expect((await tool.execute({ ...input, folder: below }, {} as never)).success).toBe(true)
		confirmedJob(sb, { name: 'here', folder: sb.project })
		const listed = await tool.execute({ action: 'list' }, {} as never)
		expect(listed.output).not.toMatch(/No scheduled jobs/)
		const jobs = (
			listed.data as {
				jobs: { name: string; prompt?: string; inSessionFolder?: boolean }[]
			}
		).jobs
		expect(jobs.map((j) => j.name).sort()).toEqual(['here', 'proposed'])
		expect(jobs.find((j) => j.name === 'here')).toMatchObject({
			inSessionFolder: true,
		})
		expect(jobs.find((j) => j.name === 'here')?.prompt).toBeDefined()
		const proposed = jobs.find((j) => j.name === 'proposed')
		expect(proposed?.prompt).toBeUndefined()
		expect(proposed?.inSessionFolder).toBeUndefined()
		expect(listed.output).toMatch(/^here · .*\(this folder\)$/m)
		expect(listed.output).toMatch(/^proposed · .*scheduled-test$/m)
		// Reached through a symbolic link, the session folder is still the job's.
		const link = join(sb.root, 'link')
		symlinkSync(sb.project, link)
		const viaLink = await host('create', () => link).tool.execute({ action: 'list' }, {} as never)
		expect(viaLink.output).toMatch(/^here · .*\(this folder\)$/m)
	})

	it('carries the last run, the run count and a one-line preview of what it said', async () => {
		const job = confirmedJob(sb, { name: 'here', folder: sb.project })
		const { tool } = host('create')
		const listedBefore = await tool.execute({ action: 'list' }, {} as never)
		expect(listedBefore.output).toContain('· 0 runs ·')
		expect(listedBefore.output).not.toContain('last output')
		const at = '2026-11-29T09:00:00.000Z'
		const say = (runId: string, summary: string | undefined, startedAt: string) =>
			appendHistory(sb.paths, job.id, {
				v: 1,
				kind: 'run',
				at: startedAt,
				runId,
				key: runId,
				trigger: 'scheduled',
				startedAt,
				endedAt: startedAt,
				status: 'completed',
				...(summary ? { summary } : {}),
			})
		say('r1', 'first run said this', '2026-11-28T09:00:00.000Z')
		say('r2', `\u001b[31mred\u001b[0m\nsecond line ${'y'.repeat(400)}`, at)
		say('r3', undefined, '2026-11-29T10:00:00.000Z')
		writeState(sb.paths, {
			...readState(sb.paths, job.id),
			lastRun: { runId: 'r3', status: 'completed', endedAt: '2026-11-29T10:00:01.000Z' },
			counters: { runs: 3, failures: 0, failureStreak: 0 },
		})
		const listed = await tool.execute({ action: 'list' }, {} as never)
		const entry = (
			listed.data as {
				jobs: { lastRunAt?: string; runCount?: number; lastOutputPreview?: string }[]
			}
		).jobs[0]
		expect(entry?.lastRunAt).toBe('2026-11-29T10:00:01.000Z')
		expect(entry?.runCount).toBe(3)
		// The newest run that said anything, one line, capped.
		expect(entry?.lastOutputPreview?.startsWith('[31mred[0m second line yyy')).toBe(true)
		expect([...(entry?.lastOutputPreview ?? '')]).toHaveLength(160)
		expect(listed.output).toContain('· 3 runs ·')
		expect(listed.output.split('\n')).toHaveLength(2)
	})

	it("keeps another folder's run output out of the list, still showing its run count", async () => {
		const other = join(sb.root, 'other-project')
		mkdirSync(other)
		const job = confirmedJob(sb, { name: 'elsewhere', folder: other })
		const at = '2026-11-29T09:00:00.000Z'
		appendHistory(sb.paths, job.id, {
			v: 1,
			kind: 'run',
			at,
			runId: 'r1',
			key: 'r1',
			trigger: 'scheduled',
			startedAt: at,
			endedAt: at,
			status: 'completed',
			summary: 'prod db password is hunter2',
		})
		writeState(sb.paths, {
			...readState(sb.paths, job.id),
			lastRun: { runId: 'r1', status: 'completed', endedAt: at },
			counters: { runs: 1, failures: 0, failureStreak: 0 },
		})
		const listed = await host('create').tool.execute({ action: 'list' }, {} as never)
		expect(listed.output).not.toContain('hunter2')
		expect(JSON.stringify(listed.data)).not.toContain('hunter2')
		expect(listed.output).toContain('· 1 run ·')
	})

	it('reports unreadable job files in both the TUI list and model-facing list', async () => {
		mkdirSync(sb.paths.jobs, { recursive: true })
		writeFileSync(join(sb.paths.jobs, 'broken.json'), '{')
		const shown = await listScheduleJobs({
			home: sb.home,
			cwd: sb.project,
			config: {},
			say: () => {},
			ask: async () => ({ kind: 'skip' }),
		})
		expect(shown).toContain('No readable scheduled jobs.')
		expect(shown).toContain('1 job file could not be read')
		expect(shown).not.toContain('No scheduled jobs.')
		const listed = await host('create').tool.execute({ action: 'list' }, {} as never)
		expect(listed.success).toBe(false)
		expect(listed.error).toContain('1 job file could not be read')
		expect(listed.output).not.toContain('No scheduled jobs.')
	})

	describe('update', () => {
		// The operator's trial: asked to change a job, the model deleted it
		// and created it again, and its history went with it.
		const every2 = {
			...input,
			name: 'alert',
			when: 'every 2m',
			prompt: 'Show the alert.',
		}

		it('changes the job in place after the operator saves: same id, history kept, confirmed again', async () => {
			expect((await host('create').tool.execute(every2, {} as never)).success).toBe(true)
			const [before] = listJobs(sb.paths).jobs
			const { tool, said, questions } = host('save')
			const result = await tool.execute(
				{
					action: 'update',
					job: 'alert',
					when: 'every 5m',
					prompt: 'Show the alert twice.',
				},
				{} as never,
			)
			expect(result.success).toBe(true)
			expect(result.output).toMatch(/updated in place and keeps its history/)
			const [after] = listJobs(sb.paths).jobs
			expect(after?.id).toBe(before?.id)
			expect(after?.createdAt).toBe(before?.createdAt)
			expect(after?.revision).toBe((before?.revision ?? 0) + 1)
			expect(after?.prompt).toBe('Show the alert twice.')
			expect(after?.schedule).toMatchObject({
				kind: 'every',
				everyMs: 5 * 60_000,
			})
			expect(after?.confirmation?.surface).toBe('tool-confirmed')
			expect(after && confirmationHolds(after)).toBe(true)
			// What changes is shown above the job, as `schedule edit` shows it.
			expect(said.at(-2)).toContain(
				'PROPOSED BY THE MODEL, NOT BY YOU — a change to the scheduled job alert',
			)
			expect(said.at(-2)).toMatch(
				/Changed since it was last confirmed\n {2}- When {8}every 2 minutes/,
			)
			expect(said.at(-2)).toContain('+ When        every 5 minutes')
			expect(said.at(-2)).toContain('+ Prompt  Show the alert twice.')
			expect(said.at(-2)).not.toContain('THE PERMISSIONS CHANGE')
			expect(questions.at(-1)?.options.map((o) => o.id)).toEqual(['cancel', 'save'])
			const history = readHistory(sb.paths, after?.id as string)
			expect(history.map((r) => (r.kind === 'job' ? r.action : r.kind))).toEqual([
				'created',
				'edited',
			])
			const edited = history.at(-1)
			expect(edited?.kind === 'job' && edited.by).toBe('tool')
			expect(edited?.kind === 'job' && edited.changes).toContain('+ When        every 5 minutes')
		})

		it('changes nothing unless the operator saves', async () => {
			await host('create').tool.execute(every2, {} as never)
			const [before] = listJobs(sb.paths).jobs
			const result = await host('cancel').tool.execute(
				{ action: 'update', job: 'alert', when: 'every 5m' },
				{} as never,
			)
			expect(result.success).toBe(false)
			expect(result.data).toEqual({ cancelled: true })
			expect(listJobs(sb.paths).jobs[0]).toEqual(before)
		})

		it('says so when the permissions change, and they are what the job runs under after', async () => {
			await host('create').tool.execute(every2, {} as never)
			const { tool, said } = host('save')
			const result = await tool.execute(
				{
					action: 'update',
					job: 'alert',
					permissions: {
						preset: 'edit-in-folder',
						rules: { bash: { 'powershell.exe -NoProfile -Command*': 'allow' } },
						unmatched: 'deny',
					},
				},
				{} as never,
			)
			expect(result.success).toBe(true)
			expect(said.at(-2)).toContain('THE PERMISSIONS CHANGE')
			expect(said.at(-2)).toMatch(/\+ bash "powershell\.exe -NoProfile -Command\*": allow/)
			const [job] = listJobs(sb.paths).jobs
			expect(job?.permissions.rules.bash).toEqual({
				'powershell.exe -NoProfile -Command*': 'allow',
			})
			expect(job && confirmationHolds(job)).toBe(true)
		})

		it('keeps a paused job paused', async () => {
			await host('create-paused').tool.execute(every2, {} as never)
			await host('save').tool.execute(
				{ action: 'update', job: 'alert', when: 'every 5m' },
				{} as never,
			)
			expect(listJobs(sb.paths).jobs[0]?.state).toBe('paused')
		})

		it('refuses what changes nothing, a time zone alone on a schedule that has none, and a job that moved on', async () => {
			await host('create').tool.execute(every2, {} as never)
			const { tool } = host('save')
			expect(
				(await tool.execute({ action: 'update', job: 'alert', when: 'every 2m' }, {} as never))
					.error,
			).toMatch(/changes nothing/)
			expect(
				(await tool.execute({ action: 'update', job: 'alert', tz: 'Europe/Istanbul' }, {} as never))
					.error,
			).toMatch(/only a cron schedule/)
			// The job is changed elsewhere while the operator is being asked.
			const racing = createScheduleToolHost({
				home: () => sb.home,
				cwd: () => sb.project,
				extraRoots: () => [],
				model: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
				config: () => ({}),
				sessionId: () => undefined,
				say: () => {},
				ask: async () => {
					const job = listJobs(sb.paths).jobs[0]
					if (job)
						updateJob(sb.paths, job.id, job.revision, (j) => ({
							...j,
							prompt: 'meanwhile',
						}))
					return { kind: 'answer', selectedOptionIds: ['save'] }
				},
			})
			const [raced] = buildScheduleTools(racing)
			const lost = await raced?.execute(
				{ action: 'update', job: 'alert', when: 'every 5m' },
				{} as never,
			)
			expect(lost?.error).toMatch(/changed while the operator was being asked/)
			expect(readJob(sb.paths, listJobs(sb.paths).jobs[0]?.id as string)?.prompt).toBe('meanwhile')
		})
	})

	it('refuses a folder the CLI would refuse, and lists other folders without prompts', async () => {
		const { tool } = host('create')
		const refused = await tool.execute({ ...input, folder: sb.home }, {} as never)
		expect(refused.error).toMatch(/NAMZU_HOME/)
		confirmedJob(sb, {
			name: 'elsewhere',
			folder: mkdtempSync(join(sb.osHome, 'other-')),
		})
		const listed = await tool.execute({ action: 'list', allFolders: true }, {} as never)
		const jobs = (listed.data as { jobs: { name: string; prompt?: string }[] }).jobs
		expect(jobs.find((j) => j.name === 'elsewhere')?.prompt).toBeUndefined()
	})

	// A gate is a command that runs unattended before every run, so only the
	// person sets one. The tool refuses to, says so, and keeps the one a job has.
	describe('a gate', () => {
		const GATE = 'find inbox -type f -mmin -10'

		it('cannot be set by the tool on create: refused with the reason, nothing shown or stored', async () => {
			const { tool, said } = host('create')
			const result = await tool.execute({ ...input, gate: { command: GATE } }, {} as never)
			expect(result.success).toBe(false)
			expect(result.error).toMatch(/cannot set or change a gate/)
			expect(result.error).toMatch(/namzu schedule add --gate/)
			expect(said).toEqual([])
			expect(listJobs(sb.paths).jobs).toHaveLength(0)
		})

		it('cannot be set or changed by the tool on update: refused, the job unchanged', async () => {
			const job = confirmedJob(sb, {
				name: 'queue',
				gate: { command: GATE },
				permissions: { rules: {}, unmatched: 'deny' },
			})
			const { tool, said } = host('save')
			const result = await tool.execute(
				{ action: 'update', job: 'queue', gate: { command: 'echo changed' } },
				{} as never,
			)
			expect(result.success).toBe(false)
			expect(result.error).toMatch(/cannot set or change a gate/)
			expect(said).toEqual([])
			expect(readJob(sb.paths, job.id)).toEqual(job)
		})

		it('is kept as the person wrote it when the tool updates something else, and shown on the screen', async () => {
			const job = confirmedJob(sb, {
				name: 'queue',
				gate: { command: GATE, timeoutMs: 20_000 },
				permissions: { rules: {}, unmatched: 'deny' },
			})
			const { tool, said } = host('save')
			const result = await tool.execute(
				{ action: 'update', job: 'queue', when: 'every 7m' },
				{} as never,
			)
			expect(result.success).toBe(true)
			const stored = readJob(sb.paths, job.id)
			expect(stored?.gate).toEqual({ command: GATE, shell: 'sh', timeoutMs: 20_000 })
			expect(stored && confirmationHolds(stored)).toBe(true)
			expect(said.at(-2)).toContain('Gate (set by the operator')
			expect(said.at(-2)).toContain(`│ ${GATE}`)
		})

		it('is not carried to a script kind: the tool cannot strand it there', async () => {
			confirmedJob(sb, {
				name: 'queue',
				gate: { command: GATE },
				permissions: { rules: {}, unmatched: 'deny' },
			})
			const { tool } = host('save')
			const result = await tool.execute(
				{
					action: 'update',
					job: 'queue',
					kind: 'script',
					script: { body: 'echo hi', shell: 'bash' },
					permissions: { rules: { bash: 'allow' }, unmatched: 'deny' },
				},
				{} as never,
			)
			expect(result.success).toBe(false)
			expect(result.error).toMatch(/only applies to an agent job/)
		})
	})

	describe('a model-proposed script/script+agent job', () => {
		const scriptInput = {
			action: 'create',
			name: 'ticker',
			kind: 'script',
			script: { body: 'echo hi', shell: 'bash' },
			when: 'every 1m',
			permissions: { rules: {}, unmatched: 'deny' },
		}

		it('previews effective zero model budget and the script timeout', async () => {
			const { host: scheduleHost } = host('cancel')
			const preview = await scheduleHost.preview({
				name: 'ticker',
				runKind: 'script',
				script: { body: 'echo hi', shell: 'bash', timeoutMs: 7_000 },
				when: 'every 1m',
				permissions: { rules: {}, unmatched: 'deny' },
			})
			expect(preview.budget).toEqual({
				maxIterations: 0,
				tokenBudget: 0,
				timeoutMs: 7_000,
			})
			expect(preview.model).toBeUndefined()
			expect(preview.networkAccess).toBe(true)
			expect(preview.networkGrantAccess).toBe(false)
			expect(preview.warnings).toContain('This run can reach the network.')
			expect(preview.credentialSource).toBeUndefined()
			expect(preview.dailyTokenCeiling).toBeUndefined()
			expect(listJobs(sb.paths).jobs).toHaveLength(0)
			await expect(
				scheduleHost.preview({
					name: 'ticker',
					runKind: 'script',
					script: { body: 'echo hi', shell: 'bash', timeoutMs: 7_000 },
					when: 'every 1m',
					permissions: { rules: {}, unmatched: 'deny' },
					budget: { tokenBudget: 10_000 },
				}),
			).rejects.toThrow(/pure script job has no agent budget/)
			const shellAgent = await scheduleHost.preview({
				name: 'shell-agent',
				prompt: 'Check status',
				when: 'every 1m',
				permissions: { rules: { bash: 'allow' }, unmatched: 'deny' },
			})
			expect(shellAgent.networkAccess).toBe(true)
			expect(shellAgent.networkGrantAccess).toBe(false)
		})

		it('shows the exact script text on its own confirmation screen, verified before it is shown', async () => {
			const { tool, said } = host('create')
			const result = await tool.execute(scriptInput, {} as never)
			expect(result.success).toBe(true)
			expect(said[0]).toContain('Script (exactly as it will run, bash')
			expect(said[0]).toContain('echo hi')
			expect(said[0]).toContain(
				'code passed to another interpreter is not parsed by the shell checker',
			)
			expect(said[0]).not.toContain('Prompt (exactly as the run will read it)')
			const [job] = listJobs(sb.paths).jobs
			expect(job?.runKind).toBe('script')
			expect(job?.script).toMatchObject({ body: 'echo hi', shell: 'bash' })
			expect(job?.prompt).toBe('')
			const rejected = await tool.execute(
				{ action: 'update', job: 'ticker', budget: { tokenBudget: 10_000 } },
				{} as never,
			)
			expect(rejected.error).toMatch(/pure script job has no agent budget/)
		})

		it('keeps the optional structured report in the saved pure script and names it in review', async () => {
			const { tool, said } = host('create')
			const result = await tool.execute(
				{
					...scriptInput,
					name: 'reported-ticker',
					script: {
						body: 'printf \'{"v":1,"state":"quiet"}\\n\'',
						shell: 'bash',
						report: 'json-v1',
					},
				},
				{} as never,
			)
			expect(result.success).toBe(true)
			expect(said[0]).toContain('Script report: JSON v1 (quiet/changed; optional scheduler state)')
			const [job] = listJobs(sb.paths).jobs
			expect(job?.script?.report).toBe('json-v1')
		})

		it('confirms a polling script without generic success notices, then updates that choice', async () => {
			const { tool, said } = host('create')
			const created = await tool.execute(
				{ ...scriptInput, name: 'quiet-ticker', notifyOnFinish: false },
				{} as never,
			)
			expect(created.success).toBe(true)
			expect(said[0]).toContain('generic successful-run notification is off')
			const first = listJobs(sb.paths).jobs.find((job) => job.name === 'quiet-ticker')
			expect(first?.notify).toMatchObject({ finished: false, failed: true })
			const updated = await host('save').tool.execute(
				{ action: 'update', job: 'quiet-ticker', notifyOnFinish: true },
				{} as never,
			)
			expect(updated.success).toBe(true)
			const next = listJobs(sb.paths).jobs.find((job) => job.name === 'quiet-ticker')
			expect(next?.notify).toMatchObject({ finished: true, failed: true })
		})

		it('projects controls and bidi in model-proposed script text before a TUI answer', async () => {
			const body = `echo 'a\u001b[2J\u202e'`
			const { tool, said } = host('create')
			const result = await tool.execute(
				{
					...scriptInput,
					name: 'hidden-tool-script',
					script: { body, shell: 'bash' },
				},
				{} as never,
			)
			expect(result.success).toBe(true)
			expect(said[0]).toContain('\\u{001b}[2J\\u{202e}')
			expect(said[0]).not.toContain('\u001b')
			expect(said[0]).not.toContain('\u202e')
			expect(listJobs(sb.paths).jobs[0]?.script?.body).toBe(body)
		})

		it('refuses a script the floor denies before any confirmation is shown, the same as schedule add', async () => {
			const { tool, said } = host('create')
			const result = await tool.execute(
				{
					...scriptInput,
					script: {
						body: 'systemctl --user stop namzu-scheduler',
						shell: 'bash',
					},
				},
				{} as never,
			)
			expect(result.success).toBe(false)
			expect(result.error).toMatch(/scheduled-run floor refused/)
			expect(said).toEqual([])
			expect(listJobs(sb.paths).jobs).toHaveLength(0)
		})

		it('explains that read-only denies every script command before showing a review', async () => {
			const { tool, said, questions } = host('create')
			const result = await tool.execute(
				{
					...scriptInput,
					permissions: { preset: 'read-only', unmatched: 'deny' },
				},
				{} as never,
			)
			expect(result.success).toBe(false)
			expect(result.error).toMatch(/bash deny rule blocks every script command/)
			expect(said).toEqual([])
			expect(questions).toEqual([])
			expect(listJobs(sb.paths).jobs).toHaveLength(0)
		})

		it('an update keeps the job’s runKind and script when the model does not touch them', async () => {
			expect((await host('create').tool.execute(scriptInput, {} as never)).success).toBe(true)
			const { tool } = host('save')
			const result = await tool.execute(
				{ action: 'update', job: 'ticker', when: 'every 5m' },
				{} as never,
			)
			expect(result.success).toBe(true)
			const job = listJobs(sb.paths).jobs.find((j) => j.name === 'ticker')
			expect(readJob(sb.paths, job?.id as string)?.runKind).toBe('script')
			expect(readJob(sb.paths, job?.id as string)?.script).toMatchObject({
				body: 'echo hi',
			})
		})

		// A UX/security review found that `update` accepted `kind`/`script` in
		// its input schema but silently dropped both from the change it
		// actually applied — reporting success with no error or warning that
		// the model's new script was ignored (`schedule-tool.ts`'s `CHANGEABLE`
		// list, and `updateRequest` here, never named them).
		it('an update actually changes the script body, verified fresh and shown in full', async () => {
			expect((await host('create').tool.execute(scriptInput, {} as never)).success).toBe(true)
			const { tool, said } = host('save')
			const result = await tool.execute(
				{
					action: 'update',
					job: 'ticker',
					script: { body: 'echo bye', shell: 'bash' },
				},
				{} as never,
			)
			expect(result.success).toBe(true)
			expect(result.data).toMatchObject({
				changes: expect.arrayContaining([expect.stringContaining('echo bye')]),
			})
			expect(said.at(-2)).toContain('Script (exactly as it will run, bash')
			expect(said.at(-2)).toContain('│ echo bye')
			// The old body shows only as what changed, not as the script's text.
			expect(said.at(-2)).toContain('- Script  echo hi')
			expect(said.at(-2)).toContain('+ Script  echo bye')
			const job = listJobs(sb.paths).jobs.find((j) => j.name === 'ticker')
			expect(readJob(sb.paths, job?.id as string)?.script).toMatchObject({
				body: 'echo bye',
			})
		})

		it('an update refuses a script the floor denies, the same as a new one would be, before showing anything', async () => {
			expect((await host('create').tool.execute(scriptInput, {} as never)).success).toBe(true)
			const { tool, said } = host('save')
			const result = await tool.execute(
				{
					action: 'update',
					job: 'ticker',
					script: {
						body: 'systemctl --user stop namzu-scheduler',
						shell: 'bash',
					},
				},
				{} as never,
			)
			expect(result.success).toBe(false)
			expect(result.error).toMatch(/scheduled-run floor refused/)
			expect(said).toEqual([])
			const job = listJobs(sb.paths).jobs.find((j) => j.name === 'ticker')
			expect(readJob(sb.paths, job?.id as string)?.script).toMatchObject({
				body: 'echo hi',
			})
		})

		it('an update can change a job’s kind, going through the same static check and confirmation', async () => {
			expect((await host('create').tool.execute(scriptInput, {} as never)).success).toBe(true)
			const { tool, said } = host('save')
			const result = await tool.execute(
				{
					action: 'update',
					job: 'ticker',
					kind: 'script+agent',
					script: { body: 'echo hi', shell: 'bash' },
					prompt: 'summarise what changed',
				},
				{} as never,
			)
			expect(result.success).toBe(true)
			expect(said.at(-2)).toContain('Wake-gate script (exactly as it will run')
			const job = listJobs(sb.paths).jobs.find((j) => j.name === 'ticker')
			const stored = readJob(sb.paths, job?.id as string)
			expect(stored?.runKind).toBe('script+agent')
			expect(stored?.prompt).toBe('summarise what changed')
			expect(stored?.wakeGate).toMatchObject({
				maxContextChars: expect.any(Number),
			})
		})

		it('converts an agent job to a model-free script without carrying its prompt', async () => {
			expect((await host('create').tool.execute(input, {} as never)).success).toBe(true)
			const { tool } = host('save')
			const result = await tool.execute(
				{
					action: 'update',
					job: 'proposed',
					kind: 'script',
					script: { body: 'echo hi', shell: 'bash' },
					permissions: { rules: { bash: 'allow' }, unmatched: 'deny' },
				},
				{} as never,
			)
			expect(result.success).toBe(true)
			const stored = readJob(sb.paths, listJobs(sb.paths).jobs[0]?.id as string)
			expect(stored?.runKind).toBe('script')
			expect(stored?.prompt).toBe('')
			expect(stored).not.toHaveProperty('model')
		})

		it('refuses kind-only conversion when the inherited host permissions reach the network', async () => {
			for (const kind of ['script', 'script+agent'] as const) {
				const name = kind === 'script' ? 'network-script' : 'network-gate'
				const created = await host('create').tool.execute(
					{
						...input,
						name,
						permissions: {
							rules: { web_fetch: 'allow', bash: { 'rm*': 'deny' } },
							unmatched: 'deny',
						},
					},
					{} as never,
				)
				expect(created.success, kind).toBe(true)
				const { tool, said } = host('save')
				const result = await tool.execute(
					{
						action: 'update',
						job: name,
						kind,
						script: { body: 'echo hi', shell: 'bash' },
					},
					{} as never,
				)
				expect(result.error, kind).toMatch(
					/cannot combine web or browser access with a shell on the host/,
				)
				expect(said, kind).toEqual([])
				const job = listJobs(sb.paths).jobs.find((j) => j.name === name)
				expect(job?.runKind, kind).toBeUndefined()
			}
		})

		it('the /schedule list marks a zero-token script job and a script+agent one', async () => {
			expect((await host('create').tool.execute(scriptInput, {} as never)).success).toBe(true)
			expect(
				(
					await host('create').tool.execute(
						{
							...scriptInput,
							name: 'gate',
							kind: 'script+agent',
							prompt: 'summarise',
						},
						{} as never,
					)
				).success,
			).toBe(true)
			const listed = await listScheduleJobs({
				home: sb.home,
				cwd: sb.project,
			} as never)
			expect(listed).toContain('ticker  [active]  [script, 0 tokens]')
			expect(listed).not.toMatch(/[⏲⚠]/)
			expect(listed).toMatch(/gate {2}\[active\]\s+\[script\+agent\]/)
		})
	})
})

describe('/loop', () => {
	it('fires only when idle, once for several missed intervals, and comes back on resume unless expired', async () => {
		const file = join(sb.root, 'loops.json')
		let now = Date.parse('2026-09-23T10:00:00Z')
		let idle = false
		const fired: string[] = []
		const make = () =>
			new SessionLoopScheduler({
				file: () => file,
				isIdle: () => idle,
				fire: (l) => fired.push(l.id),
				now: () => now,
			})
		const loops = make()
		const loop = await loops.create({
			interval: '5m',
			prompt: 'check the build',
			createdBy: 'operator',
		})
		now += 16 * 60_000
		loops.tick()
		expect(fired).toEqual([])
		idle = true
		loops.tick()
		loops.tick()
		expect(fired).toEqual([loop.id])
		const restored = make()
		expect(restored.list().map((l) => l.id)).toEqual([loop.id])
		now += 8 * 24 * 60 * 60_000
		expect(make().list()).toEqual([])
		await expect(
			loops.create({ interval: '30s', prompt: 'x', createdBy: 'operator' }),
		).rejects.toThrow(/1m/)
	})
})

describe('the startup line', () => {
	it('says nothing when nothing happened, and names waiting approvals and failures once', () => {
		expect(scheduleStartupLine(sb.home, sb.project)).toBeUndefined()
		const job = confirmedJob(sb)
		const at = new Date().toISOString()
		appendHistory(sb.paths, job.id, {
			v: 1,
			kind: 'run',
			at,
			runId: 'r',
			key: '1',
			trigger: 'scheduled',
			startedAt: at,
			status: 'failed',
			reason: 'provider credential expired',
		})
		const line = scheduleStartupLine(sb.home, sb.project, Date.now() + 1)
		expect(line).toMatch(/1 failed: nightly failed \(provider credential expired\)/)
		expect(line).toMatch(/not installed/)
		const again = scheduleStartupLine(sb.home, sb.project, Date.now() + 2)
		expect(again).not.toMatch(/failed/)
	})
})

describe('/schedule across the installed scheduler services', () => {
	let svc: Sandbox
	beforeEach(async () => {
		const { mkdirSync: mk } = await import('node:fs')
		const { recordService } = await import('../../schedule/service/registry.js')
		const { schedulePaths } = await import('../../schedule/paths.js')
		const home = join(sb.osHome, 'autodev-home')
		mk(home, { recursive: true })
		svc = { ...sb, home, paths: schedulePaths(home) }
		vi.stubEnv('HOME', sb.osHome)
		vi.stubEnv('USERPROFILE', sb.osHome)
		recordService(
			{ name: 'autodev', home, platform: 'systemd-user', installedAt: new Date().toISOString() },
			sb.osHome,
		)
	})
	afterEach(() => vi.unstubAllEnvs())

	function context(over: Partial<ScheduleCommandContext> = {}) {
		const said: string[] = []
		const context: ScheduleCommandContext = {
			home: sb.home,
			cwd: sb.project,
			config: {},
			say: (text) => said.push(text),
			ask: async () => ({ kind: 'answer', selectedOptionIds: ['yes'] }),
			...over,
		}
		return { said, context }
	}

	it('groups the jobs under this home and each service', async () => {
		confirmedJob(sb, { name: 'local-job' })
		confirmedJob(svc, { name: 'autodev-scout' })
		const { said, context: c } = context()
		await runScheduleCommand([], c)
		const text = said.join('\n')
		expect(text.indexOf('This home')).toBeLessThan(text.indexOf('Service autodev'))
		expect(text.indexOf('autodev-scout')).toBeGreaterThan(text.indexOf('Service autodev'))
		expect(text.indexOf('local-job')).toBeLessThan(text.indexOf('Service autodev'))
	})

	it('shows the notes waiting for a job and an edit staged for it in the job list', async () => {
		const job = confirmedJob(sb, { name: 'local-job' })
		addNote(sb.paths, job.id, 'Use the staging bucket.', { surface: 'cli' })
		writePendingEdit(sb.paths, {
			jobId: job.id,
			baseRevision: job.revision,
			argv: ['--when', 'every 2h'],
			at: new Date().toISOString(),
			surface: 'cli',
		})
		const { said, context: c } = context()
		await runScheduleCommand([], c)
		const text = said.join('\n')
		expect(text).toContain('1 waiting for the next run')
		expect(text).toContain('Use the staging bucket.')
		expect(text).toContain('namzu schedule pending apply local-job')
	})

	it('confirms a service job by a person, on the service’s home', async () => {
		const original = confirmedJob(svc, { name: 'autodev-scout' })
		updateJob(svc.paths, original.id, original.revision, (job) => ({
			...job,
			state: 'pending-confirmation',
			confirmation: null,
		}))
		const reviewed: string[] = []
		const { said, context: c } = context({
			review: async (request) => {
				reviewed.push(`${request.preview.name} ${request.service ?? '(this home)'}`)
				return 'create'
			},
		})
		await runScheduleCommand(['confirm', 'autodev-scout'], c)
		// The review says whose job it is, so a person never confirms a service's job unknowingly.
		expect(reviewed).toEqual(['autodev-scout autodev'])
		const stored = readJob(svc.paths, original.id)
		expect(stored?.state).toBe('active')
		expect(stored?.confirmation?.surface).toBe('tui')
		expect(stored && confirmationHolds(stored)).toBe(true)
		expect(said.join('\n')).toContain('Using the scheduler service autodev')
		expect(said.join('\n')).toContain('Confirmed autodev-scout (active).')
	})

	it('does not confirm when the person cancels', async () => {
		const original = confirmedJob(svc, { name: 'autodev-scout' })
		updateJob(svc.paths, original.id, original.revision, (job) => ({
			...job,
			state: 'pending-confirmation',
			confirmation: null,
		}))
		const { context: c } = context({ review: async () => 'cancel' })
		await runScheduleCommand(['confirm', 'autodev-scout'], c)
		expect(readJob(svc.paths, original.id)?.state).toBe('pending-confirmation')
	})

	it('pauses a service job, and refuses a name found in two homes', async () => {
		const there = confirmedJob(svc, { name: 'autodev-scout' })
		const { context: c } = context()
		await runScheduleCommand(['pause', 'autodev-scout'], c)
		expect(readJob(svc.paths, there.id)?.state).toBe('paused')
		const same = confirmedJob(sb, { name: 'twin' })
		const twin = confirmedJob(svc, { name: 'twin' })
		const second = context()
		await runScheduleCommand(['pause', 'twin'], second.context)
		expect(second.said.join('\n')).toContain('more than one scheduler home')
		expect(readJob(sb.paths, same.id)?.state).toBe('active')
		expect(readJob(svc.paths, twin.id)?.state).toBe('active')
		await runScheduleCommand(['pause', 'twin', '--service', 'autodev'], second.context)
		expect(readJob(svc.paths, twin.id)?.state).toBe('paused')
	})

	it('keeps --service and --home words in an added job prompt', async () => {
		const prompts: string[] = []
		const { context: c } = context({
			model: { provider: 'deepseek', model: 'deepseek-chat' },
			review: async (request) => {
				prompts.push(request.preview.prompt)
				return 'cancel'
			},
		})
		await runScheduleCommand(
			['add', 'x', '"every 5m"', 'read-only', 'explain', 'the', '--home', 'flag', '--service=a'],
			c,
		)
		expect(prompts).toEqual(['explain the --home flag --service=a'])
	})

	it('refuses --home that is not this home, and a flag without a value', async () => {
		const there = confirmedJob(svc, { name: 'autodev-scout' })
		const { said, context: c } = context()
		await runScheduleCommand(['pause', 'autodev-scout', '--home', svc.home], c)
		await runScheduleCommand(['pause', 'autodev-scout', '--service'], c)
		expect(said.join('\n')).toContain('--home here means this home')
		expect(said.join('\n')).toContain('--service needs a value')
		expect(readJob(svc.paths, there.id)?.state).toBe('active')
	})
})
