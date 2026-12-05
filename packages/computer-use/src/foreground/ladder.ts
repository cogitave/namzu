import { CallAbortedError, abortable } from '../util/call-scope.js'
import { timeStage } from '../util/stage-timing.js'
import { type LeaseAttempt, ScreenLease } from './lease.js'
import {
	type BurstContext,
	BurstInterrupted,
	type EditTextRequest,
	type EditTextResult,
	type ForegroundApprover,
	type ForegroundBlock,
	type ForegroundMonitor,
	type ForegroundOutcome,
	type ForegroundSubject,
	type MenuCommandRequest,
	type MenuCommandResult,
	type MonitorBurstEnd,
	type MonitorState,
	PROTECTED_PROCESSES,
	type SelectItemRequest,
	type SelectItemResult,
} from './types.js'

/** Time, replaceable so the waits below run on a fake clock in tests. */
export interface LadderClock {
	now(): number
	sleep(ms: number, signal?: AbortSignal): Promise<void>
}

export const realClock: LadderClock = {
	now: () => Date.now(),
	sleep(ms, signal) {
		return new Promise((resolve) => {
			if (signal?.aborted) return resolve()
			const timer = setTimeout(done, ms)
			function done() {
				clearTimeout(timer)
				signal?.removeEventListener('abort', done)
				resolve()
			}
			signal?.addEventListener('abort', done, { once: true })
		})
	},
}

/** The thresholds and bounds of the ladder. Every wait is bounded. */
export interface LadderTiming {
	/**
	 * How long the user must have been still before the screen is used.
	 * 2 000 ms: on the machine this was measured on, the gaps between a person's
	 * inputs rarely reach 5 s while 2 s is common between bursts of activity,
	 * and a keep-awake nudge every ~26 s leaves 24 s of every 26 free.
	 */
	readonly idleMs: number
	/** Idle needed once the user has agreed to give up the screen for a moment. */
	readonly approvedIdleMs: number
	/** How often the monitor is read while waiting. */
	readonly pollMs: number
	/** How long to wait for the user to go idle before asking them. */
	readonly userActiveWaitMs: number
	/** How long to keep waiting after they agreed. */
	readonly approvedWaitMs: number
	/** Where nobody can be asked (exec, scheduled): how long to wait for a still moment. */
	readonly parkMs: number
	readonly parkPollMs: number
	/** How long to wait for another session to release the lease. */
	readonly leaseWaitMs: number
	readonly leasePollMs: number
	/** How often a held lease is refreshed while a burst runs (well inside its time-to-live). */
	readonly leaseBeatMs: number
	/** Most time one turn may spend parked, over all its calls. */
	readonly parkTurnMs: number
}

export const DEFAULT_TIMING: LadderTiming = {
	idleMs: 2_000,
	approvedIdleMs: 500,
	pollMs: 50,
	userActiveWaitMs: 15_000,
	approvedWaitMs: 30_000,
	parkMs: 120_000,
	parkPollMs: 250,
	leaseWaitMs: 30_000,
	leasePollMs: 200,
	leaseBeatMs: 8_000,
	parkTurnMs: 600_000,
}

export interface ForegroundLadderOptions {
	/** A fresh monitor each time one is needed (it is stopped between turns). */
	readonly createMonitor: () => ForegroundMonitor
	/** Full path of the lease file. */
	readonly leasePath: string
	readonly session?: string
	/** Present where a person can be asked. */
	readonly approve?: ForegroundApprover
	readonly timing?: Partial<LadderTiming>
	readonly clock?: LadderClock
	readonly lease?: ScreenLease
}

/** What the model reads once Escape has stopped the turn. Fixed on purpose. */
export const STOPPED_TEXT =
	'The user pressed Escape, so computer use is stopped for the rest of this turn. Stop now: tell the user what is still undone, and do not call computer_use again until they send a new message.'

/**
 * A block's detail for a caller where controls by ref (ui_act) are a real
 * alternative to the screen (display actions, window actions): the helper
 * being down does not touch them, so it says so.
 */
export function blockDetailWithRefAdvice(block: ForegroundBlock): string {
	return block.code === 'monitor_unavailable'
		? `${block.detail} Controls by ref (ui_act) still work in the background.`
		: block.detail
}

/** A block's detail for ui_act's own fallbacks to the screen: the model must not be sent back into ui_act. */
export function uiActBlockDetail(block: ForegroundBlock): string {
	if (block.code !== 'monitor_unavailable') return block.detail
	return `The control could not be pressed in the background, and the screen could not be used because this computer cannot watch for the user's keyboard and mouse (${block.reason ?? 'the helper is not available'}). Nothing was sent. Try another control, or ask the user to do this step.`
}

const seconds = (ms: number): string => `${Math.max(1, Math.round(ms / 1000))} s`

const BLOCKS = {
	locked_desktop: (): ForegroundBlock => ({
		code: 'locked_desktop',
		detail:
			'The computer is locked or showing a sign-in screen, so nothing was sent. Ask the user to unlock it, then continue. Do not try to work around it.',
	}),
	secure_desktop: (): ForegroundBlock => ({
		code: 'secure_desktop',
		detail:
			'A system prompt that only the user can answer has the screen (an administrator-permission prompt, for example), so nothing was sent. Ask the user to answer it themselves. Never try to work around it.',
	}),
	uac_prompt: (): ForegroundBlock => ({
		code: 'uac_prompt',
		detail:
			'An administrator-permission prompt is in front, so nothing was sent. Ask the user to answer it themselves. Never try to work around it.',
	}),
	elevated_target: (inFront = false): ForegroundBlock => ({
		code: 'elevated_target',
		detail: inFront
			? 'An administrator window is in front; Namzu cannot type into it, so nothing was sent. Ask the user to click away from it, or to do this step themselves. Do not try to work around it.'
			: 'This program runs with administrator rights, so input from here is blocked and nothing was sent. Ask the user to act in it, or to restart it without administrator rights. Do not try to work around it.',
	}),
	monitor_unavailable: (reason: string): ForegroundBlock => ({
		code: 'monitor_unavailable',
		detail: `This computer cannot watch for the user's keyboard and mouse (${reason}), so the screen is not used and nothing was sent. Ask the user to do this step if it needs the screen.`,
		reason,
	}),
	declined: (app: string): ForegroundBlock => ({
		code: 'declined',
		detail: `The user did not allow ${app} to use the screen for this, so nothing was sent. Do not ask again this turn; tell them what you could not do.`,
	}),
	stopped: (): ForegroundBlock => ({ code: 'stopped', detail: STOPPED_TEXT }),
	lease_busy: (waited: number): ForegroundBlock => ({
		code: 'lease_busy',
		detail: `Another Namzu session has been using the screen for the last ${seconds(waited)}, so nothing was sent. Try this action again in a moment.`,
	}),
	user_active: (waited: number, asked: boolean): ForegroundBlock => ({
		code: 'user_active',
		detail: `The user kept using the keyboard or mouse for ${seconds(waited)}${asked ? ' even after agreeing' : ''}, so the screen was not taken and nothing was sent. Do other work that does not need the screen, or try this action again later.`,
	}),
}

/** Times a burst start is retried because input arrived between the last look and the start. */
const MAX_INTERFERED_STARTS = 3

/** What the monitor says when a request or the start gets no answer. */
const NO_ANSWER = 'did not answer in time'

function isNoAnswer(error: unknown): boolean {
	return error instanceof Error && error.message.includes(NO_ANSWER)
}

/**
 * A call made before anything was sent failed because the helper is gone or
 * hung, so it can be replaced and the run repeated. An error the helper
 * reports about one command while it runs is not this.
 */
function helperGone(monitor: ForegroundMonitor, error: unknown): boolean {
	return monitor.running === false || isNoAnswer(error)
}

/** The helper ended while a burst was sending; said to the caller as the burst's failure. */
export const HELPER_STOPPED_MID_BURST = 'the keyboard-and-mouse helper stopped during the action'

interface Stop {
	readonly turnId: string | undefined
}

/** What one burst asks of the ladder. */
export interface LadderRequest {
	readonly subject: ForegroundSubject
	/** The burst leaves the cursor where it put it (a `mouse_move`). */
	readonly keepCursor?: boolean
	/** Stops waiting for the screen (the idle gate, the lease) when aborted. */
	readonly signal?: AbortSignal
	/** The burst sends keyboard or mouse input: the outcome says whether the system registered it. */
	readonly sendsInput?: boolean
	/**
	 * Awaited after the burst function returns or throws and before the window
	 * and cursor are put back: calls a cancelled burst left in flight must
	 * finish first, or they would act after the restore.
	 */
	readonly settle?: () => Promise<void>
}

/**
 * The foreground ladder. `run` takes a burst (a function that sends input
 * which can only be delivered in the foreground) through:
 *
 * 1. the lease: one session at a time, a stale lease taken over;
 * 2. the safety checks: lock screen, system prompts, administrator windows;
 * 3. the idle gate: the user still for `idleMs`;
 * 4. if the user stays busy for `userActiveWaitMs`: one question to them, or,
 *    where nobody can be asked, a bounded wait that retries;
 * 5. the burst, watched for real input from start to end;
 * 6. a conditional restore of the window and cursor that were there before.
 *
 * Nothing here sends input itself and nothing waits without a bound.
 */
export class ForegroundLadder {
	private readonly timing: LadderTiming
	private readonly clock: LadderClock
	private readonly lease: ScreenLease
	private monitor: ForegroundMonitor | undefined
	private queue: Promise<unknown> = Promise.resolve()
	/** The restore of a cancelled burst, which runs after its caller has been answered. */
	private background: Promise<void> = Promise.resolve()
	private stop: Stop | undefined
	private readonly leaseBeatMs: number
	private parkedMs = 0
	private turn: string | undefined
	private readonly allowed = new Set<string>()
	private readonly denied = new Set<string>()
	/** Programs the user could not be asked about this turn; they are not asked again. */
	private readonly unanswered = new Set<string>()
	/** Apps whose question the approver refused at once: later calls get the same words without waiting. */
	private readonly refused = new Map<string, string>()
	/** Why the helper could not be started twice in a row; answered until the turn ends. */
	private startFailure: string | undefined

	constructor(private readonly options: ForegroundLadderOptions) {
		this.timing = { ...DEFAULT_TIMING, ...options.timing }
		this.clock = options.clock ?? realClock
		this.leaseBeatMs = this.timing.leaseBeatMs
		this.lease =
			options.lease ??
			new ScreenLease({
				path: options.leasePath,
				session: options.session ?? 'session',
				now: () => this.clock.now(),
			})
	}

	/** True after a physical Escape, until the next user turn. */
	get stopped(): boolean {
		return this.stop !== undefined
	}

	/**
	 * The model's turn `turnId` is starting a tool call. A new turn lifts an
	 * Escape stop and forgets refused permissions. A caller that has no turn id
	 * passes undefined, which always counts as a new turn.
	 */
	beginTurn(turnId: string | undefined): void {
		if (this.stop && (turnId === undefined || turnId !== this.stop.turnId)) this.stop = undefined
		if (turnId === undefined || turnId !== this.turn) {
			this.denied.clear()
			this.unanswered.clear()
			this.refused.clear()
			this.startFailure = undefined
			this.parkedMs = 0
		}
		this.turn = turnId
	}

	/**
	 * Reads or changes a classic edit control by window message through the
	 * monitor. It uses neither the screen nor the lease: nothing is raised and
	 * no input is sent. Undefined where no monitor can reach controls.
	 */
	async editText(request: EditTextRequest): Promise<EditTextResult | undefined> {
		const monitor = await this.ensureMonitor()
		if (!monitor.ok || !monitor.monitor.editText) return undefined
		try {
			return await abortable('edit_text', monitor.monitor.editText(request))
		} catch (error) {
			if (error instanceof CallAbortedError) throw error
			return undefined
		}
	}

	/**
	 * Selects one list or tree item through its selection pattern. Like
	 * `editText` it uses neither the screen nor the lease. Undefined where no
	 * monitor can reach controls.
	 */
	async selectItem(request: SelectItemRequest): Promise<SelectItemResult | undefined> {
		const monitor = await this.ensureMonitor()
		if (!monitor.ok || !monitor.monitor.selectItem) return undefined
		try {
			return await abortable('select_item', monitor.monitor.selectItem(request))
		} catch (error) {
			if (error instanceof CallAbortedError) throw error
			return undefined
		}
	}

	/**
	 * Sends the menu command a shortcut stands for, as a window message: no
	 * screen, no lease, no key. Undefined where no monitor can reach windows.
	 */
	async menuCommand(request: MenuCommandRequest): Promise<MenuCommandResult | undefined> {
		const monitor = await this.ensureMonitor()
		if (!monitor.ok || !monitor.monitor.menuCommand) return undefined
		try {
			return await abortable('menu_command', monitor.monitor.menuCommand(request))
		} catch (error) {
			if (error instanceof CallAbortedError) throw error
			return undefined
		}
	}

	/**
	 * Whether the computer is locked, read from the long-lived helper (cheap once
	 * it runs): the input desktop is not the normal one, or the lock screen's own
	 * program is in front. `null` when unsure (no helper, or a state that is not
	 * clearly either), so a caller treats it as unlocked.
	 */
	async lockState(): Promise<'locked' | 'unlocked' | null> {
		const monitor = await this.ensureMonitor()
		if (!monitor.ok) return null
		try {
			const state = await abortable('lock_state', monitor.monitor.state())
			const desktop = state.desktop.toLowerCase()
			if (desktop === 'default') {
				const front = state.foreground?.exe.toLowerCase()
				return front !== undefined && PROTECTED_PROCESSES.get(front) === 'locked_desktop'
					? 'locked'
					: 'unlocked'
			}
			// A desktop that cannot be read says nothing; a named one that is not the normal one is a lock or sign-in screen.
			return desktop === '(unreadable)' ? null : 'locked'
		} catch (error) {
			if (error instanceof CallAbortedError) throw error
			return null
		}
	}

	/** The model's turn ended or was interrupted: nothing stays watched or held. */
	async endTurn(): Promise<void> {
		this.denied.clear()
		this.unanswered.clear()
		this.refused.clear()
		// A burst in flight puts its window and cursor back through the monitor
		// when it ends; dropping the monitor first would restore under it.
		await this.queue
		// After the wait: a queued run that finished meanwhile may have set it.
		this.startFailure = undefined
		await this.dropMonitor()
	}

	async dispose(): Promise<void> {
		this.allowed.clear()
		await this.endTurn()
	}

	run<T>(
		request: LadderRequest,
		burst: (context: BurstContext) => Promise<T>,
	): Promise<ForegroundOutcome<T>> {
		const run = this.queue.then(() => this.runOne(request, burst))
		// The next burst, and the end of the turn, wait for the restore a cancelled burst left running.
		this.queue = run.catch(() => undefined).then(() => this.background)
		return run
	}

	private async runOne<T>(
		request: LadderRequest,
		burst: (context: BurstContext) => Promise<T>,
		attempt = 0,
		restarted = false,
	): Promise<ForegroundOutcome<T>> {
		const { subject, signal } = request
		if (this.stop) return { kind: 'blocked', block: BLOCKS.stopped() }
		const monitor = await this.ensureMonitor()
		if (!monitor.ok)
			return {
				kind: 'blocked',
				block: BLOCKS.monitor_unavailable(monitor.reason),
			}

		const leaseStart = this.clock.now()
		const token = await this.acquireLease(signal)
		if (token === undefined)
			return {
				kind: 'blocked',
				block: BLOCKS.lease_busy(this.clock.now() - leaseStart),
			}
		let deferred = false
		try {
			let state: Awaited<ReturnType<ForegroundLadder['gate']>>
			let begun: Awaited<ReturnType<ForegroundMonitor['begin']>>
			let startedAt: number
			let beginSent = false
			try {
				state = await timeStage('foreground_gate', () =>
					this.gate(monitor.monitor, subject, signal),
				)
				if ('block' in state) return { kind: 'blocked', block: state.block }
				startedAt = this.clock.now()
				beginSent = true
				begun = await monitor.monitor.begin({
					leasePath: this.lease.path,
					token,
					// Checked by the monitor before it raises anything, so a person who
					// started typing after the last look is not displaced.
					idleMs: state.needed,
					...(subject.hwnd !== undefined
						? { raise: subject.hwnd }
						: state.state.foreground
							? { watch: state.state.foreground.hwnd }
							: {}),
				})
			} catch (error) {
				if (error instanceof CallAbortedError) throw error
				const gone = helperGone(monitor.monitor, error)
				// A helper that is still answering may have raised the target window
				// before it failed: put it back, as an interfered start does.
				if (beginSent && !gone) await monitor.monitor.end({ restore: true }).catch(() => undefined)
				// An error the live helper reported about this command is the caller's.
				if (!gone) throw error
				// Nothing has been sent yet: a helper that died or hung here is replaced,
				// once, and the run goes again. A second failure is a block, never a throw.
				await this.dropMonitor()
				if (restarted)
					return {
						kind: 'blocked',
						block: BLOCKS.monitor_unavailable(
							error instanceof Error ? error.message : String(error),
						),
					}
				this.lease.release(token)
				return await this.runOne(request, burst, attempt, true)
			}
			// A person touched input between the last look and now: not yet.
			if (begun.refused === true || begun.userInputs !== state.state.userInputs) {
				if (attempt >= MAX_INTERFERED_STARTS) {
					await monitor.monitor.end({ restore: true }).catch(() => undefined)
					return {
						kind: 'blocked',
						block: BLOCKS.user_active(this.clock.now() - startedAt, false),
					}
				}
				return await this.retryAfterInterference(
					monitor.monitor,
					request,
					burst,
					token,
					attempt + 1,
					restarted,
				)
			}
			const beat = setInterval(
				() => void this.lease.heartbeat(token),
				Math.max(1, Math.floor(this.leaseBeatMs)),
			)
			beat.unref?.()
			let value: T | undefined
			let failure: { readonly error: unknown } | undefined
			try {
				value = await burst({
					checkpoint: async () => {
						if (!this.lease.heartbeat(token)) throw new BurstInterrupted()
						const now = await monitor.monitor.state().catch((error: unknown) => {
							// A helper that ended mid-burst is never restarted inside it: the burst stops here.
							if (monitor.monitor.running === false) throw new Error(HELPER_STOPPED_MID_BURST)
							throw error
						})
						if (now.userInputs !== begun.userInputs) throw new BurstInterrupted()
						// The hooks see nothing typed into a window above this program's rights,
						// so a person there cannot be told from silence: stop rather than guess.
						// Only a window positively read above this program's rights counts; one
						// that cannot be read (no front window, a closing menu) is not a reason.
						const above = now.foreground?.integrity
						if (
							!now.selfElevated &&
							above !== undefined &&
							above >= 0 &&
							above > (now.selfIntegrity ?? Number.MAX_SAFE_INTEGER)
						)
							throw new BurstInterrupted('administrator_window')
					},
				})
			} catch (error) {
				// A helper that ended during the burst's own calls is the burst's failure, in the same words.
				failure = {
					error:
						monitor.monitor.running === false && !(error instanceof BurstInterrupted)
							? new Error(HELPER_STOPPED_MID_BURST)
							: error,
				}
			} finally {
				clearInterval(beat)
			}
			// Calls the burst abandoned (an abort) may still be sending: they finish
			// before the window and cursor are put back. The burst ends, and what it
			// moved is put back, whether it returned or threw; an Escape pressed on
			// the way stops the turn either way.
			const finish = async (): Promise<MonitorBurstEnd | undefined> => {
				await request.settle?.().catch(() => undefined)
				const result = await monitor.monitor
					.end({
						restore: true,
						...(request.keepCursor ? { keepCursor: true } : {}),
					})
					.catch(() => undefined)
				if ((result?.escapesDuring ?? 0) > 0) this.stop = { turnId: this.turn }
				return result
			}
			if (failure && request.signal?.aborted) {
				// A cancelled turn does not wait for the driver to let go: the caller gets
				// its answer now, and the screen is given back, and the lease released,
				// once the abandoned calls have finished. The next burst and the end of
				// the turn wait for that (see `background`).
				deferred = true
				this.background = finish()
					.then(() => undefined)
					.finally(() => {
						this.lease.release(token)
						return this.monitor
							?.release({ leasePath: this.lease.path, token })
							.catch(() => undefined)
					})
				throw failure.error
			}
			const ended = await finish()
			const stopped = (ended?.escapesDuring ?? 0) > 0
			if (failure) throw failure.error
			// A tick that did not move proves a drop only when a window above this
			// program's rights was positively in front: input posted as messages
			// does not move it, and calling that dropped would invite a duplicate.
			const dropped =
				request.sendsInput === true &&
				ended?.inputMoved === false &&
				ended.inputsDuring === 0 &&
				ended.frontElevated === true
			return {
				kind: 'ran',
				value: value as T,
				// Input went out; if the monitor cannot say what happened around it,
				// the result is not proof either way.
				interfered: ended === undefined || ended.inputsDuring > 0,
				stopped,
				restoredForeground: ended?.restoredForeground ?? false,
				restoredCursor: ended?.restoredCursor ?? false,
				...(ended?.restoreNote ? { restoreNote: ended.restoreNote } : {}),
				...(request.sendsInput === true && (dropped || ended?.inputMoved === true)
					? { inputLanded: !dropped }
					: {}),
				...(dropped
					? {
							inputDroppedWhy: 'An administrator window is in front; Namzu cannot type into it.',
						}
					: {}),
				heldMs: this.clock.now() - startedAt,
			}
		} finally {
			if (!deferred) {
				this.lease.release(token)
				await this.monitor?.release({ leasePath: this.lease.path, token }).catch(() => undefined)
			}
		}
	}

	private async retryAfterInterference<T>(
		monitor: ForegroundMonitor,
		request: LadderRequest,
		burst: (context: BurstContext) => Promise<T>,
		token: string,
		attempt: number,
		restarted: boolean,
	): Promise<ForegroundOutcome<T>> {
		// A raise that happened just before a person's input is undone too.
		await monitor.end({ restore: true }).catch(() => undefined)
		// The lease is ours until runOne's finally; release it so the nested run takes it afresh.
		this.lease.release(token)
		return this.runOne(request, burst, attempt, restarted)
	}

	private async ensureMonitor(): Promise<
		{ readonly ok: true; readonly monitor: ForegroundMonitor } | { ok: false; reason: string }
	> {
		if (this.monitor) {
			if (this.monitor.running !== false) return { ok: true, monitor: this.monitor }
			// The helper ended since it was last used: it is replaced, not reported.
			await this.dropMonitor()
		}
		if (this.startFailure !== undefined) return { ok: false, reason: this.startFailure }
		let reason = ''
		// A transient spawn or pipe failure gets one more try before it costs the user the action.
		for (let attempt = 0; attempt < 2; attempt++) {
			const monitor = this.options.createMonitor()
			try {
				await monitor.start()
			} catch (error) {
				await monitor.dispose().catch(() => undefined)
				reason = error instanceof Error ? error.message : String(error)
				// A start that waited out its whole timeout is not tried again: that would wait twice as long.
				if (isNoAnswer(error)) break
				continue
			}
			this.monitor = monitor
			return { ok: true, monitor }
		}
		this.startFailure = reason
		return { ok: false, reason }
	}

	private async dropMonitor(): Promise<void> {
		const monitor = this.monitor
		this.monitor = undefined
		await monitor?.dispose().catch(() => undefined)
	}

	private async acquireLease(signal?: AbortSignal): Promise<string | undefined> {
		const deadline = this.clock.now() + this.timing.leaseWaitMs
		for (;;) {
			const attempt: LeaseAttempt = this.lease.tryAcquire()
			if (attempt.held) return attempt.token
			if (this.clock.now() >= deadline || signal?.aborted) return undefined
			await this.clock.sleep(this.timing.leasePollMs, signal)
		}
	}

	/** Safety checks and the idle gate, with the one question to the user. */
	private async gate(
		monitor: ForegroundMonitor,
		subject: ForegroundSubject,
		signal?: AbortSignal,
	): Promise<
		{ readonly state: MonitorState; readonly needed: number } | { readonly block: ForegroundBlock }
	> {
		const started = this.clock.now()
		let phase: 'gate' | 'approved' | 'parked' = 'gate'
		let phaseStart = started
		let asked = false
		let first = true
		for (;;) {
			const state = await monitor.state(subject.pid !== undefined ? { pid: subject.pid } : {})
			const unsafe = this.unsafe(state)
			if (unsafe) return { block: unsafe }
			const who = effectiveSubject(subject, state)
			const key = (who.exe ?? who.app).toLowerCase()
			if (first && this.allowed.has(key)) {
				phase = 'approved'
				asked = true
			}
			first = false
			if (phase === 'gate' && state.userIdleMs < this.timing.idleMs) {
				const reason = this.refused.get(key)
				if (reason !== undefined) return { block: { code: 'declined', detail: reason } }
			}
			const needed = phase === 'approved' ? this.timing.approvedIdleMs : this.timing.idleMs
			if (state.userIdleMs >= needed) return { state, needed }
			const now = this.clock.now()
			const limit =
				phase === 'gate'
					? this.timing.userActiveWaitMs
					: phase === 'approved'
						? this.timing.approvedWaitMs
						: this.timing.parkMs
			if (
				now - phaseStart >= limit ||
				signal?.aborted ||
				(phase === 'parked' && this.parkedMs >= this.timing.parkTurnMs)
			) {
				if (phase === 'gate' && !signal?.aborted) {
					if (this.denied.has(key)) return { block: BLOCKS.declined(who.app) }
					// A run repeated with a fresh helper does not put the question again.
					const given = this.unanswered.has(key)
						? 'unavailable'
						: ((await this.options.approve?.(who, signal)) ?? 'unavailable')
					// Nobody can answer in this run: say so at once, with the approver's own words.
					if (typeof given === 'object') {
						this.refused.set(key, given.reason)
						return { block: { code: 'declined', detail: given.reason } }
					}
					const answer = given
					if (answer === 'unavailable') this.unanswered.add(key)
					if (answer === 'deny') {
						this.denied.add(key)
						return { block: BLOCKS.declined(who.app) }
					}
					if (answer === 'allow') {
						this.allowed.add(key)
						phase = 'approved'
						asked = true
					} else {
						phase = 'parked'
					}
					phaseStart = this.clock.now()
					continue
				}
				return { block: BLOCKS.user_active(now - started, asked) }
			}
			const wait = phase === 'parked' ? this.timing.parkPollMs : this.timing.pollMs
			if (phase === 'parked') this.parkedMs += wait
			await this.clock.sleep(wait, signal)
		}
	}

	private unsafe(state: MonitorState): ForegroundBlock | undefined {
		if (state.desktop.toLowerCase() !== 'default') return BLOCKS.secure_desktop()
		const front = state.foreground?.exe.toLowerCase()
		const protectedKind = front === undefined ? undefined : PROTECTED_PROCESSES.get(front)
		if (protectedKind) return BLOCKS[protectedKind]()
		if (state.selfElevated) return undefined
		if (state.target?.elevated) return BLOCKS.elevated_target()
		// Windows will not let a program with lower rights take the front from one
		// with higher rights, so the burst could neither raise its target nor type.
		if (state.foreground?.elevated) return BLOCKS.elevated_target(true)
		return undefined
	}
}

/** A burst for the desktop as such is for whichever program is in front when it starts. */
function effectiveSubject(subject: ForegroundSubject, state: MonitorState): ForegroundSubject {
	if (subject.exe !== undefined || subject.pid !== undefined || !state.foreground) return subject
	const exe = state.foreground.exe
	return {
		app: exe.replace(/\.exe$/i, '') || subject.app,
		exe,
		pid: state.foreground.pid,
	}
}
