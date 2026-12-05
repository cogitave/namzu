import { type RefObject, useLayoutEffect, useRef } from 'react'
import { type ThreadState, type TimelineEntry, threadPhase } from '../shared/projection.js'
import { COMPACTING_TEXT, compactedText } from './context-ring.js'
import { reducedMotion } from './motion-setting.js'
import { isTaskEntry, latestPlanTurn } from './plan-row.js'
import { toolTranscriptPresentation } from './tool-transcript-presentation.js'
import {
	actionRunLabel,
	elapsedLabel,
	runActionOf,
	transcriptOutcome,
	turnDurationMs,
} from './transcript-layout.js'
import { turnChanges } from './turn-changes.js'

export const transcriptMotion = {
	entry: { duration: 120, easing: 'ease-out' },
	phase: { duration: 120, easing: 'ease-out' },
	frame: { duration: 260, easing: 'cubic-bezier(0.42, 0, 0.58, 1)' },
	/** A message the person has just sent settles in with a small overshoot; nothing else does. */
	pop: { duration: 450, easing: 'cubic-bezier(0.34, 1.3, 0.64, 1)' },
} as const

/** Where a sent message starts from: a little smaller and lower, anchored to its own edge. */
export const sentMessageFrames: Keyframe[] = [
	{ opacity: 0, transform: 'scale(0.94) translateY(6px)', transformOrigin: '100% 100%' },
	{ opacity: 1, transform: 'none', transformOrigin: '100% 100%' },
]

export function transcriptEntryKey(entry: TimelineEntry): string {
	return entry.kind === 'message' ? `message-${entry.index}` : `${entry.kind}-${entry.id}`
}

function compactionText(compaction: NonNullable<ThreadState['compaction']>): string {
	return compaction.state === 'running' ? COMPACTING_TEXT : compactedText(compaction)
}

/** What the status says while an approval is open: the turn is stopped on the person, not working. */
export const WAITING_FOR_YOU = 'Waiting for you'

function engineActivityLabel(thread: ThreadState): string | undefined {
	if (thread.activity?.phase === 'model')
		return thread.responding ? 'Writing the reply' : 'Waiting for the model reply'
	if (thread.activity?.phase === 'computer-start') return 'Starting the computer helper'
	if (thread.activity?.phase === 'preparing') return 'Preparing the next step'
}

export function slowStepLabel(label: string, stepMs: number | undefined, action: boolean): string {
	if (stepMs === undefined || stepMs < 60_000) return label
	if (action) return `${label} · still running`
	switch (label) {
		case 'Waiting for the model reply':
			return 'Still waiting for the model reply'
		case 'Writing the reply':
			return 'Still writing the reply'
		case 'Starting the computer helper':
			return 'Still waiting for the computer helper to start'
		case 'Preparing the next step':
			return 'Still preparing the next step'
		default:
			return 'Still working'
	}
}

export function livePhaseLabel(thread: ThreadState): string | undefined {
	const phase = threadPhase(thread)
	if (phase === 'idle') return undefined
	if (phase === 'waiting') return WAITING_FOR_YOU
	if (thread.compaction) return compactionText(thread.compaction)
	const activity = engineActivityLabel(thread)
	if (activity) return activity
	if (phase === 'thinking') return 'Thinking'
	// Before anything of this turn has been drawn there is no action to name, so say what is happening.
	if (phase === 'working' && drawnEntries(thread).length === 0) return 'Reading your message'
	return 'Working'
}

export interface LiveStage {
	text: string
	/** Where the words came from; only `waiting` holds still instead of shimmering. */
	source: 'waiting' | 'reasoning' | 'gap' | 'compaction' | 'compacted'
}

/** What the live block's bottom line says, and which row it replaces. */
export interface LiveStatus {
	/** Undefined when the block already shows the live element itself. */
	stage?: LiveStage
	/** The reasoning row the status line stands in for; not drawn while it is the newest entry. */
	hiddenReasoningId?: string
}

const stageMax = 80

/** Plain words: the markdown a model writes in a headline never reaches the status line. */
function stripMarkdown(text: string): string {
	return text
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*)/, '')
		.replace(/[*_`~]+/g, '')
		.replace(/\s+/g, ' ')
		.trim()
}

/** Cut at a word boundary, with an ellipsis, so the line never wraps or reads half a word. */
export function clipStage(text: string, max = stageMax): string {
	if (text.length <= max) return text
	const cut = text.slice(0, max - 1)
	const space = cut.lastIndexOf(' ')
	return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, '')}…`
}

/**
 * The stage a model stated in `text`: a leading bold run, else the first sentence. Undefined while it
 * is still being written, so a half-streamed headline never reaches the screen.
 */
export function statedStage(text: string, finished: boolean): string | undefined {
	const trimmed = text.trimStart()
	if (!trimmed) return undefined
	const bold = /^\*\*([\s\S]+?)\*\*/.exec(trimmed)
	if (bold) {
		const headline = stripMarkdown(bold[1] ?? '')
		return headline ? clipStage(headline) : undefined
	}
	// An opening bold run with no close yet is still being written.
	if (trimmed.startsWith('**') && !finished) return undefined
	const end = /[.!?…](?=\s|$)|\n/.exec(trimmed)
	if (!end && !finished) return undefined
	const sentence = stripMarkdown(
		end ? trimmed.slice(0, end.index + (end[0] === '\n' ? 0 : 1)) : trimmed,
	)
	return sentence ? clipStage(sentence) : undefined
}

/** The entries a person can see in this turn, in order. */
function drawnEntries(thread: ThreadState): TimelineEntry[] {
	return thread.timeline.filter((entry) => {
		if (entry.turn !== thread.turn) return false
		if (entry.kind === 'tool') return Boolean(thread.tools[entry.id])
		if (entry.kind === 'reasoning') return Boolean(thread.reasoning[entry.id]?.text.trim())
		const message = thread.messages[entry.index]
		return message?.role === 'assistant' && Boolean(message.text.trim())
	})
}

/**
 * The one muted line at the bottom of the live Worked block, only when it adds something the block
 * does not already show. It changes at stage boundaries, never with elapsed time:
 * a decision wait; the newest reasoning's headline (and that row stands down); a gap where nothing
 * runs and nothing new arrived ("Thinking"); otherwise nothing, because the newest entry is itself
 * the live element (a running action, a plan step in progress, narration being written).
 */
export function liveStatus(thread: ThreadState): LiveStatus {
	const phase = threadPhase(thread)
	if (phase === 'idle') return {}
	if (phase === 'waiting') return { stage: { text: WAITING_FOR_YOU, source: 'waiting' } }
	// Summarising can take many seconds with nothing else to show; the note that follows holds still.
	if (thread.compaction)
		return {
			stage: {
				text: compactionText(thread.compaction),
				source: thread.compaction.state === 'running' ? 'compaction' : 'compacted',
			},
		}
	if (phase === 'tools') return {}
	const activity = engineActivityLabel(thread)
	if (activity) return { stage: { text: activity, source: 'gap' } }
	const newest = drawnEntries(thread).at(-1)
	if (newest?.kind === 'reasoning') {
		const segment = thread.reasoning[newest.id]
		const headline = segment ? statedStage(segment.text, segment.status === 'completed') : undefined
		return {
			stage: headline
				? { text: headline, source: 'reasoning' }
				: { text: 'Thinking', source: 'gap' },
			hiddenReasoningId: newest.id,
		}
	}
	if (newest?.kind === 'message') {
		const message = thread.messages[newest.index]
		// Narration being written, or the answer itself: the text is the live element.
		if (message?.phase !== 'commentary' || message.status !== 'completed') return {}
	}
	if (
		latestPlanTurn(thread) === thread.turn &&
		thread.tasks.some((task) => task.status === 'in_progress')
	)
		return {}
	return { stage: { text: 'Thinking', source: 'gap' } }
}

/** True while the newest drawn entry is a commentary message still being written. */
export function narrationBeingWritten(thread: ThreadState): number | undefined {
	if (!thread.running || thread.stopReason !== undefined) return undefined
	const newest = drawnEntries(thread).at(-1)
	if (newest?.kind !== 'message') return undefined
	const message = thread.messages[newest.index]
	return message?.phase === 'commentary' && message.status !== 'completed'
		? newest.index
		: undefined
}

/**
 * The step a live turn is on, in the words the action's own row uses ("Waiting to edit session.ts",
 * "Running command"): the newest action that is waiting for an answer or running. Undefined when no
 * action is, so the line falls back to the stage.
 */
export function liveStep(
	thread: ThreadState,
	entries: TimelineEntry[],
): { label: string; state: 'waiting' | 'running' } | undefined {
	// A request waiting for the person is the step the turn is on, whether or not its row exists yet.
	if (threadPhase(thread) === 'waiting') return { label: WAITING_FOR_YOU, state: 'waiting' }
	const entry = liveStepEntry(thread, entries)
	const presentation =
		entry?.kind === 'tool' ? toolTranscriptPresentation(thread, entry.id) : undefined
	if (presentation?.state === 'waiting' || presentation?.state === 'running')
		return { label: presentation.label, state: presentation.state }
	return undefined
}

/** The action row the live header names: the newest one that is waiting or running. */
function liveStepEntry(thread: ThreadState, entries: TimelineEntry[]): TimelineEntry | undefined {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index]
		if (entry?.kind !== 'tool') continue
		const state = toolTranscriptPresentation(thread, entry.id)?.state
		if (state === 'waiting' || state === 'running') return entry
	}
	return undefined
}

export function turnActivityLabel(thread: ThreadState, turn: number): string {
	// The outer disclosure names the work; its live Thinking/Waiting phase is a separate status.
	if (thread.running && thread.stopReason === undefined && thread.turn === turn) return 'Working'
	const timing = thread.turns[turn]
	const reason =
		timing?.reason ??
		timing?.stopReason ??
		(turn === thread.turn ? (thread.reason ?? thread.stopReason) : undefined)
	const milliseconds = turnDurationMs(thread, turn)
	// "Worked for 0s" tells nobody anything: under a second, the label says no time at all.
	const duration =
		milliseconds === undefined || milliseconds < 1000 ? undefined : elapsedLabel(milliseconds)
	const outcome = transcriptOutcome(reason)
	// A turn a tool paused for the person (a sign-in) waits for them; its card says what to do.
	const waitsForPerson = turn === thread.turn && thread.handoff !== undefined
	const label =
		turn === thread.turn && thread.error
			? 'Work incomplete'
			: outcome === 'paused'
				? waitsForPerson
					? 'Waiting for you'
					: 'Paused'
				: outcome === 'stopped'
					? 'Stopped'
					: outcome === 'incomplete'
						? 'Work incomplete'
						: outcome === 'completed'
							? 'Worked'
							: 'Work details'
	return duration ? `${label}${label === 'Worked' ? ' for ' : ' · '}${duration}` : label
}

/** How many actions a turn took: its tool calls, not the plan's own bookkeeping. */
export function turnStepCount(thread: ThreadState, turn: number): number {
	let steps = 0
	for (const entry of thread.timeline)
		if (entry.turn === turn && entry.kind === 'tool' && !isTaskEntry(thread, entry)) steps++
	return steps
}

/**
 * The fold's name for a finished turn. A turn that ended well and did something is named by what
 * the work was, in the words a group of steps uses ("Searched, read a file, and 2 more"), with the
 * time after it ("... · 36s"). Anything else keeps the plain form: the outcome, the time, the count.
 * `sentence` says which of the two it is; `duration` is drawn apart, in the muted colour.
 */
export function foldParts(
	thread: ThreadState,
	turn: number,
): { text: string; duration?: string; took?: string; added?: number; sentence: boolean } {
	const outcomeReason =
		thread.turns[turn]?.reason ??
		thread.turns[turn]?.stopReason ??
		(turn === thread.turn ? (thread.reason ?? thread.stopReason) : undefined)
	const completed =
		!(turn === thread.turn && thread.error) && transcriptOutcome(outcomeReason) === 'completed'
	if (completed) {
		// A refused action did not happen: the flag on the line says so, the sentence does not count it.
		const actions = thread.timeline.flatMap((entry) => {
			if (entry.turn !== turn || entry.kind !== 'tool' || isTaskEntry(thread, entry)) return []
			const presentation = toolTranscriptPresentation(thread, entry.id)
			if (!presentation || presentation.state === 'declined') return []
			return [runActionOf(presentation)]
		})
		const text = actions.length ? actionRunLabel(actions, false) : ''
		if (text) {
			const milliseconds = turnDurationMs(thread, turn)
			const took =
				milliseconds === undefined || milliseconds < 1000 ? undefined : elapsedLabel(milliseconds)
			const added = turnChanges(thread).get(turn)?.added
			return {
				text,
				// A short turn adds a digit to every line for nothing: its time rides the tooltip, and
				// only a turn of a minute or more says it on the line.
				...(took && milliseconds !== undefined && milliseconds >= SHOWN_DURATION_MS
					? { duration: took }
					: {}),
				...(took ? { took } : {}),
				// The lines the turn added, as the reference writes it at the end of the sentence.
				...(added ? { added } : {}),
				sentence: true,
			}
		}
	}
	const label = turnActivityLabel(thread, turn)
	const steps = turnStepCount(thread, turn)
	if (steps === 0) return { text: label, sentence: false }
	const count = `${steps} ${steps === 1 ? 'step' : 'steps'}`
	return {
		text: label.startsWith('Worked for ') ? `${label}, ${count}` : `${label} · ${count}`,
		sentence: false,
	}
}

/** A turn shorter than this keeps its time in the tooltip, off the line. */
export const SHOWN_DURATION_MS = 60_000

/** The same line as one string: the accessible name of the fold and the text of its label. */
export function foldLabel(thread: ThreadState, turn: number): string {
	const { text, took } = foldParts(thread, turn)
	return took ? `${text} · ${took}` : text
}

function historyState(node: HTMLElement): string | undefined {
	return node.closest<HTMLElement>('[data-history-state]')?.dataset.historyState
}
function pendingHistory(state: string | undefined) {
	return state === 'loading' || state === 'saved'
}

function motionOptions(node: HTMLElement, kind: keyof typeof transcriptMotion) {
	const style = node.ownerDocument.defaultView?.getComputedStyle(node)
	const raw = style?.getPropertyValue?.(`--transcript-${kind}-duration`).trim() ?? ''
	const parsed = Number.parseFloat(raw)
	const duration =
		Number.isFinite(parsed) && parsed >= 0 && /(?:ms|s)$/.test(raw)
			? parsed * (raw.endsWith('ms') ? 1 : 1000)
			: transcriptMotion[kind].duration
	const easing =
		style?.getPropertyValue?.(`--transcript-${kind}-ease`).trim() || transcriptMotion[kind].easing
	return { duration, easing }
}

/** A mounted history is the baseline. Only an admitted live suffix can enter. */
export function createTranscriptEntryMotion(node: HTMLElement) {
	const view = node.ownerDocument.defaultView
	const media = reducedMotion(view)
	let previous:
		| {
				keys: string[]
				running: boolean
				turn: number
				history?: string
				enabled: boolean
		  }
		| undefined
	const effects = new Set<Animation>()
	const cancel = () => {
		for (const effect of effects) effect.cancel()
		effects.clear()
	}
	const reduce = () => {
		if (media?.matches) cancel()
	}
	media?.addEventListener('change', reduce)
	return {
		update(thread: ThreadState, enabled = true) {
			const entries = thread.timeline.filter((entry) =>
				entry.kind === 'message'
					? Boolean(
							thread.messages[entry.index]?.text.trim() ||
								thread.messages[entry.index]?.attachments?.length,
						)
					: entry.kind === 'reasoning'
						? Boolean(thread.reasoning[entry.id]?.text.trim())
						: Boolean(thread.tools[entry.id]),
			)
			const keys = entries.map(transcriptEntryKey)
			const history = historyState(node)
			const eligible =
				previous?.enabled &&
				enabled &&
				!pendingHistory(previous.history) &&
				!pendingHistory(history) &&
				(thread.running || previous.running) &&
				thread.turn >= previous.turn &&
				previous.keys.every((key, index) => keys[index] === key)
			const added =
				eligible && previous ? new Set(keys.slice(previous.keys.length)) : new Set<string>()
			previous = {
				keys,
				running: thread.running,
				turn: thread.turn,
				history,
				enabled,
			}
			if (!enabled || pendingHistory(history)) cancel()
			if (media?.matches || !added.size) return
			// Only the person's own live message pops; replies, tools and restored history keep the plain fade.
			const sentMessageKeys = new Set(
				entries
					.filter(
						(entry) => entry.kind === 'message' && thread.messages[entry.index]?.role === 'user',
					)
					.map(transcriptEntryKey),
			)
			for (const row of node.querySelectorAll<HTMLElement>('[data-transcript-entry-key]')) {
				if (!added.has(row.dataset.transcriptEntryKey ?? '') || !row.animate) continue
				const key = row.dataset.transcriptEntryKey ?? ''
				const sent = sentMessageKeys.has(key)
				const effect = row.animate(
					sent ? sentMessageFrames : [{ opacity: 0.65 }, { opacity: 1 }],
					motionOptions(node, sent ? 'pop' : 'entry'),
				)
				effect.id = sent ? 'namzu-transcript-sent' : 'namzu-transcript-entry'
				effects.add(effect)
				effect.addEventListener('finish', () => effects.delete(effect), {
					once: true,
				})
			}
		},
		dispose() {
			cancel()
			media?.removeEventListener('change', reduce)
		},
	}
}

/** A single readable label brightens gently; phase changes never overlap old text. */
export function createTranscriptPhaseMotion(node: HTMLElement, presence = false) {
	const view = node.ownerDocument.defaultView
	const media = reducedMotion(view)
	let initialized = false
	let previous: string | undefined
	let previousHistory: string | undefined
	let previousEnabled = false
	let generation = 0
	const effects = new Set<Animation>()
	const opacity = (target: HTMLElement | null | undefined) => {
		const value = Number.parseFloat(target ? (view?.getComputedStyle(target).opacity ?? '1') : '0')
		return Number.isFinite(value) ? value : 1
	}
	const cancel = () => {
		generation++
		for (const effect of effects) effect.cancel()
		effects.clear()
	}
	const clearFrame = () => {
		for (const property of [
			'height',
			'overflow',
			'padding-top',
			'padding-bottom',
			'opacity',
			'display',
		])
			node.style.removeProperty(property)
	}
	const settle = () => {
		cancel()
		clearFrame()
		if (presence && !previous) node.style.display = 'none'
	}
	const reduce = () => {
		if (media?.matches) settle()
	}
	media?.addEventListener('change', reduce)
	const animate = (
		target: HTMLElement,
		frames: Keyframe[],
		options: KeyframeAnimationOptions,
		id: string,
		onFinish?: () => void,
	) => {
		const effect = target.animate(frames, options)
		effect.id = id
		effects.add(effect)
		const ownedGeneration = generation
		effect.addEventListener(
			'finish',
			() => {
				effects.delete(effect)
				if (generation === ownedGeneration) onFinish?.()
			},
			{ once: true },
		)
		return effect
	}
	return {
		update(label: string | undefined, enabled = true) {
			const history = historyState(node)
			const eligible =
				initialized &&
				enabled &&
				previousEnabled &&
				!pendingHistory(history) &&
				!pendingHistory(previousHistory)
			previousEnabled = enabled
			previousHistory = history
			if (initialized && label === previous) {
				if (!enabled || pendingHistory(history)) settle()
				return
			}
			initialized = true
			const text = node.querySelector<HTMLElement>('.transcript-phase-text')
			const old = previous
			const fromOpacity = opacity(text)
			const wasAnimating = effects.size > 0
			const fromHeight = node.getBoundingClientRect().height
			const style = view?.getComputedStyle(node)
			const from = {
				opacity: opacity(node),
				height: `${fromHeight}px`,
				paddingTop: fromHeight > 0 ? (style?.paddingTop ?? '0px') : '0px',
				paddingBottom: fromHeight > 0 ? (style?.paddingBottom ?? '0px') : '0px',
			}
			const interruptedFrame =
				effects.size > 0 && (from.opacity < 1 || fromHeight < node.scrollHeight)
			cancel()
			clearFrame()
			previous = label
			if (!eligible || media?.matches || !node.animate || !text) {
				if (presence && !label) node.style.display = 'none'
				return
			}
			const visibilityChanged = Boolean(old) !== Boolean(label)
			if (presence && (visibilityChanged || (label && interruptedFrame))) {
				const height = label ? node.getBoundingClientRect().height : 0
				const endStyle = view?.getComputedStyle(node)
				const end = {
					height: `${height}px`,
					paddingTop: label ? (endStyle?.paddingTop ?? '0px') : '0px',
					paddingBottom: label ? (endStyle?.paddingBottom ?? '0px') : '0px',
				}
				Object.assign(node.style, {
					...end,
					overflow: 'hidden',
					opacity: label ? '1' : '0',
				})
				animate(
					node,
					[from, end],
					motionOptions(node, 'frame'),
					'namzu-transcript-status-frame',
					settle,
				)
				animate(
					node,
					[{ opacity: fromHeight > 0 ? from.opacity : 0 }, { opacity: label ? 1 : 0 }],
					motionOptions(node, 'phase'),
					'namzu-transcript-status-opacity',
				)
				if (visibilityChanged) return
			}
			if (!label || !old || !text.animate) return
			animate(
				text,
				[{ opacity: Math.max(0.65, wasAnimating ? fromOpacity : 0.65) }, { opacity: 1 }],
				motionOptions(node, 'phase'),
				'namzu-transcript-phase-in',
			)
		},
		dispose() {
			settle()
			media?.removeEventListener('change', reduce)
		},
	}
}

export function useTranscriptEntryMotion(
	ref: RefObject<HTMLDivElement | null>,
	thread: ThreadState,
	enabled: boolean,
) {
	const motion = useRef<ReturnType<typeof createTranscriptEntryMotion> | null>(null)
	useLayoutEffect(() => {
		if (!ref.current) return
		motion.current ??= createTranscriptEntryMotion(ref.current)
		motion.current.update(thread, enabled)
	})
	useLayoutEffect(
		() => () => {
			motion.current?.dispose()
			motion.current = null
		},
		[],
	)
}

export function useTranscriptPhaseMotion(
	ref: RefObject<HTMLElement | null>,
	label: string | undefined,
	enabled: boolean,
	presence = false,
) {
	const motion = useRef<ReturnType<typeof createTranscriptPhaseMotion> | null>(null)
	useLayoutEffect(() => {
		if (!ref.current) return
		motion.current ??= createTranscriptPhaseMotion(ref.current, presence)
		motion.current.update(label, enabled)
	})
	useLayoutEffect(
		() => () => {
			motion.current?.dispose()
			motion.current = null
		},
		[],
	)
}

/**
 * How long the turn has been working, in milliseconds, leaving out the time it spent waiting for
 * the person: the clock stops when an approval opens and goes on when the last one is answered.
 */
export function turnActiveMs(thread: ThreadState, turn: number, now: number): number | undefined {
	const timing = thread.turns[turn]
	if (timing?.startedAt === undefined) return undefined
	const until = timing.waitingSince ?? now
	return Math.max(0, until - timing.startedAt - (timing.waitedMs ?? 0))
}

/**
 * How long the current step has been going, in milliseconds: the running action, else the thinking
 * in progress, else the quiet since the last thing the turn showed. Undefined while the turn waits
 * for the person, when no step is running and no time is known.
 */
export function liveStepMs(thread: ThreadState, now: number): number | undefined {
	if (!thread.running || thread.stopReason !== undefined) return undefined
	if (threadPhase(thread) === 'waiting') return undefined
	const timing = thread.turns[thread.turn]
	let began: number | undefined
	const entries = drawnEntries(thread)
	for (let index = entries.length - 1; index >= 0 && began === undefined; index--) {
		const entry = entries[index]
		if (entry?.kind !== 'tool') continue
		const state = toolTranscriptPresentation(thread, entry.id)?.state
		if (state === 'running') began = thread.tools[entry.id]?.startedTime?.at
	}
	if (began === undefined && thread.activity?.phase === 'model' && thread.responding) {
		const latest = entries.at(-1)
		if (latest?.kind === 'message') began = thread.messages[latest.index]?.time?.at
	}
	if (began === undefined && thread.activity?.phase !== 'preparing') began = thread.activity?.at
	if (began === undefined && thread.activeReasoningId)
		began = thread.reasoning[thread.activeReasoningId]?.startedTime?.at
	if (began === undefined) {
		// A gap: counted from the newest thing the turn finished, or from the turn's start.
		for (let index = entries.length - 1; index >= 0 && began === undefined; index--) {
			const entry = entries[index]
			if (!entry) continue
			const time =
				entry.kind === 'tool'
					? (thread.tools[entry.id]?.endedTime ?? thread.tools[entry.id]?.startedTime)
					: entry.kind === 'reasoning'
						? (thread.reasoning[entry.id]?.endedTime ?? thread.reasoning[entry.id]?.startedTime)
						: thread.messages[entry.index]?.time
			began = time?.at
		}
	}
	if (thread.activity?.phase === 'preparing' && !liveStepEntry(thread, entries))
		began = Math.max(began ?? 0, thread.activity.at)
	began ??= timing?.startedAt
	if (began === undefined) return undefined
	// A step that was open while the person decided counts from the decision.
	return Math.max(0, now - Math.max(began, timing?.resumedAt ?? 0))
}

export const LIVE_STEPS_SHOWN = 2

/**
 * The last actions of a live turn kept in view under the status line, and how many came before them.
 * The action the header names is left out, so a running step is drawn once; with nothing finished
 * there is no tail.
 */
export function liveRecentSteps(
	thread: ThreadState,
	entries: TimelineEntry[],
): { shown: TimelineEntry[]; more: number } {
	const named = threadPhase(thread) === 'waiting' ? undefined : liveStepEntry(thread, entries)
	const steps = entries.filter(
		(entry) =>
			entry !== named &&
			entry.kind === 'tool' &&
			Boolean(thread.tools[entry.id]) &&
			!isTaskEntry(thread, entry),
	)
	return {
		shown: steps.slice(-LIVE_STEPS_SHOWN),
		more: Math.max(0, steps.length - LIVE_STEPS_SHOWN),
	}
}
