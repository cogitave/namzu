import {
	Fragment,
	type ReactNode,
	memo,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from 'react'
import { unfinishedReply } from '../shared/history-work.js'
import { type ThreadState, type TimelineEntry, threadPhase } from '../shared/projection.js'
import type { ChatMessage } from '../shared/protocol.js'
import {
	type ActivityActions,
	ActivityActionsContext,
	type DelegationActions,
} from './activity-actions.js'
import { AttachmentList } from './attachment-list.js'
import { describeFailure, providerWaitAnnouncement, providerWaitText } from './friendly-errors.js'
import { ChevronRightIcon } from './icons.js'
import { Message, MessageContent, MessageFooter, timeDescription, timeRoleOf } from './message.js'
import { TurnOutputs } from './output-card.js'
import { PalMessageReceipts } from './pal-message-receipts.js'
import type { PendingMessages } from './pending-messages.js'
import { type PendingActions, PendingTail } from './pending-tail.js'
import { PlanBox, PlanRow, PlanTouched } from './plan-row-view.js'
import { isTaskEntry, latestPlanTurn, planSummary } from './plan-row.js'
import { ProviderNameContext } from './provider-name-context.js'
import { renderedEqual } from './rendered-equal.js'
import { useSavedToolOutput } from './saved-tool-output.js'
import { toolTranscriptPresentation } from './tool-transcript-presentation.js'
import { ToolTranscriptRow, actionIcon } from './tool-transcript-row.js'
import {
	actionRunKind,
	actionRunLabel,
	dateSeparatorFlags,
	dateSeparatorLabel,
	elapsedLabel,
	replyClock,
	runActionOf,
	runDefaultOpen,
	splitActivity,
	stoppedWorkSummary,
	terminalNotice,
	toolGroupLabel,
	transcriptTurns,
	turnDurationMs,
	turnNotice,
	workBlockOpen,
} from './transcript-layout.js'
import { turnInputsUnchanged } from './transcript-memo.js'
import {
	foldParts,
	livePhaseLabel,
	liveRecentSteps,
	liveStatus,
	liveStep,
	liveStepMs,
	narrationBeingWritten,
	transcriptEntryKey,
	turnActiveMs,
	turnActivityLabel,
	useTranscriptEntryMotion,
	useTranscriptPhaseMotion,
} from './transcript-motion.js'
import { attentionFlags, turnAttention } from './turn-attention.js'
import { type TurnChanges, turnChanges, turnUndo } from './turn-changes.js'
import { AttentionFlags, TurnOutcomeLine, visibleOutcome } from './turn-outcome-line.js'
import { TurnRecovery } from './turn-recovery.js'
import { TurnResultLine } from './turn-result-line.js'
import { turnResultModel } from './turn-result-model.js'
import { Button } from './ui/button.js'
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from './ui/collapsible.js'
import type { UndoCardView } from './undo-model.js'
import { type WorkDisclosureChoices, workDisclosureKey } from './workspace-presentation.js'
import './transcript-motion.css'
import './transcript-rhythm.css'

/** A reply is settled once it stops streaming; only then are its file references looked up. */
function replySettled(
	thread: ThreadState,
	entry: Extract<TimelineEntry, { kind: 'message' }>,
	message: ChatMessage | undefined,
): boolean {
	return (
		message?.status !== 'pending' &&
		(!thread.running || entry.turn !== thread.turn || !!thread.turns[entry.turn]?.stopReason)
	)
}

function Entry({
	entry,
	thread,
	action,
	quiet = false,
	showTime = true,
	streaming = false,
}: {
	entry: TimelineEntry
	thread: ThreadState
	/** The reply's action row; shown once the reply has settled. */
	action?: ReactNode
	/** Narration still being written: its newest words shimmer until it completes. */
	streaming?: boolean
	/** Inside a Worked block: no visible clock; the time stays in the row's tooltip. */
	quiet?: boolean
	/** A reply shows one clock, under its last answer; the other answer messages leave it out. */
	showTime?: boolean
}) {
	if (entry.kind === 'tool') {
		const tool = thread.tools[entry.id]
		return tool ? (
			<div
				className="tool-list"
				data-timeline-turn={entry.turn}
				data-transcript-entry-key={transcriptEntryKey(entry)}
			>
				<ToolTranscriptRow thread={thread} id={entry.id} quiet={quiet} />
			</div>
		) : null
	}
	if (entry.kind === 'reasoning') {
		const thought = thread.reasoning[entry.id]
		// A redacted block can drive Thinking, but cannot invent a public body.
		return thought?.text.trim() ? (
			<section
				className="reasoning"
				aria-label="Thinking"
				data-timeline-turn={entry.turn}
				data-reasoning-id={entry.id}
				data-transcript-entry-key={transcriptEntryKey(entry)}
				title={timeDescription(thought.startedTime ?? thought.endedTime)}
			>
				<MessageContent text={thought.text} markdown />
			</section>
		) : null
	}
	const message = thread.messages[entry.index]
	const settled = replySettled(thread, entry, message)
	return message?.text.trim() || message?.attachments?.length ? (
		<Message
			from={message.role}
			className={`message ${message.role}${message.phase === 'commentary' ? ' commentary' : ''}`}
			role={message.phase === 'commentary' ? 'group' : undefined}
			aria-label={message.phase === 'commentary' ? 'Progress update' : undefined}
			title={
				quiet || !showTime ? timeDescription(message.time, timeRoleOf(message.role)) : undefined
			}
			data-timeline-turn={entry.turn}
			data-message-phase={message.phase}
			data-streaming={streaming ? '' : undefined}
			data-transcript-entry-key={transcriptEntryKey(entry)}
		>
			{message.role === 'user' && message.attachments?.length ? (
				<AttachmentList
					attachments={message.attachments}
					layout="cards"
					delivering={message.status === 'pending'}
				/>
			) : null}
			{/* A message of attachments alone has no bubble. */}
			{(message.text.trim() || message.role !== 'user') && (
				<MessageContent
					className={message.role === 'user' ? 'message-bubble' : 'message-body'}
					text={message.text}
					markdown={message.role === 'assistant'}
					settled={settled && message.role === 'assistant'}
				/>
			)}
			{message.role !== 'user' && message.attachments && (
				<div className="mt-2">
					<AttachmentList attachments={message.attachments} />
				</div>
			)}
			<MessageFooter
				time={quiet || !showTime ? undefined : message.time}
				direction={timeRoleOf(message.role)}
				focusable
			>
				{(message.role === 'user' || (message.text.trim() && settled)) && action}
			</MessageFooter>
		</Message>
	) : null
}

const entryKey = transcriptEntryKey

function DateSeparator({ at }: { at: number }) {
	return (
		<p className="transcript-date-separator">
			<time dateTime={new Date(at).toISOString()}>{dateSeparatorLabel(at)}</time>
		</p>
	)
}

/** Times of the visible messages that start a new stretch of the conversation, by entry key. */
function separatorTimes(
	groups: ReturnType<typeof transcriptTurns>,
	thread: ThreadState,
): Map<string, number> {
	const visible: { key: string; at: number | undefined }[] = []
	for (const group of groups)
		for (const segment of group.segments)
			for (const entry of [...segment.user, ...segment.answer])
				visible.push({
					key: entryKey(entry),
					at: entry.kind === 'message' ? thread.messages[entry.index]?.time?.at : undefined,
				})
	const flags = dateSeparatorFlags(visible.map((item) => item.at))
	const result = new Map<string, number>()
	visible.forEach((item, index) => {
		if (flags[index] && item.at !== undefined) result.set(item.key, item.at)
	})
	return result
}

/** The fold's chevron: a thin glyph 6 wide and 8 high that points right when closed and down when open. */
function FoldChevron() {
	return (
		<svg
			className="fold-chevron"
			viewBox="0 0 6 8"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.25"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M1.25 1 4.75 4 1.25 7" />
		</svg>
	)
}

/** Four square dots in two rows of two, lit in turn; still while the turn waits on the person. */
function WorkMark({ state, className }: { state?: string; className?: string }) {
	return (
		<span
			className={className ? `working-mark ${className}` : 'working-mark'}
			data-state={state}
			aria-hidden="true"
		>
			<i />
			<i />
			<i />
			<i />
		</span>
	)
}

function PhaseLabel({ label, animate }: { label: string; animate: boolean }) {
	const ref = useRef<HTMLSpanElement>(null)
	useTranscriptPhaseMotion(ref, label, animate)
	return (
		<span className="transcript-phase-label" ref={ref} aria-hidden="true">
			<span className="transcript-phase-text">{label}</span>
		</span>
	)
}

/**
 * Two or more consecutive actions between narration: one summary row that counts what was done,
 * with the rows under it. Open while the work is going, and when it is short.
 */
function ToolRun({
	entries,
	thread,
	last,
	turnLive,
	disclosureKey,
	workDisclosures,
	onWorkDisclosureChange,
	soleOf,
}: {
	entries: TimelineEntry[]
	thread: ThreadState
	/** Nothing but this run follows it in the work, so more actions may still join it. */
	last: boolean
	turnLive: boolean
	/** The sentence on the fold line, when this run is all the fold holds: a label that says the same is not drawn twice. */
	soleOf?: string
	disclosureKey?: string
	workDisclosures?: WorkDisclosureChoices
	onWorkDisclosureChange?: (key: string, open: boolean) => void
}) {
	const [chosenOpen, setChosenOpen] = useState<boolean>()
	const presentations = entries.flatMap((entry) => {
		const presentation =
			entry.kind === 'tool' ? toolTranscriptPresentation(thread, entry.id) : undefined
		return presentation ? [presentation] : []
	})
	const active = presentations.some((item) => item.state === 'running' || item.state === 'waiting')
	const live = active || (turnLive && last)
	const states = presentations.map((item) => item.state)
	const actions = presentations.map(runActionOf)
	const attention = turnAttention(thread, entries)
	const lookups = presentations.length > 0 && presentations.every((item) => item.kind === 'lookup')
	const label = lookups
		? toolGroupLabel(
				entries.flatMap((entry) =>
					entry.kind === 'tool' && thread.tools[entry.id] ? [thread.tools[entry.id]] : [],
				),
				active,
				states,
			)
		: actionRunLabel(actions, live, false, attention.failedCommands)
	// The short line hides some kinds; the tooltip lists them all.
	const fullLabel = lookups ? label : actionRunLabel(actions, live, true, attention.failedCommands)
	const Icon = actionIcon(actionRunKind(actions))
	// A run the person watched work stays open when it ends, however long it grew.
	const watched = useRef(false)
	if (live) watched.current = true
	const badNews = attentionFlags(attention).length > 0
	const defaultOpen = watched.current || runDefaultOpen(live, entries.length, badNews)
	const controlled = !!disclosureKey && !!onWorkDisclosureChange
	const saved = disclosureKey ? workDisclosures?.[disclosureKey] : undefined
	// The fold line carries the failure flag itself, so a group that only adds "1 failed" says the same.
	const sameSentence = lookups ? label : actionRunLabel(actions, live, false, 0)
	if (soleOf !== undefined && !live && sameSentence === soleOf)
		return (
			<div className="tool-group-entries" data-sole>
				{entries.map((entry) => (
					<Entry key={entryKey(entry)} entry={entry} thread={thread} quiet />
				))}
			</div>
		)
	return (
		<Collapsible
			className={`tool tool-group${active ? ' active' : ''}${states.includes('waiting') ? ' waiting' : ''}`}
			open={controlled ? (saved ?? defaultOpen) : (chosenOpen ?? defaultOpen)}
			onOpenChange={(open) => {
				if (disclosureKey && onWorkDisclosureChange) onWorkDisclosureChange(disclosureKey, open)
				else setChosenOpen(open)
			}}
		>
			<CollapsibleTrigger className="tool-trigger tool-run-trigger">
				<Icon className="tool-icon" aria-hidden="true" />
				<span className="tool-label" title={fullLabel}>
					{label}
				</span>
				<ChevronRightIcon className="disclosure-chevron" aria-hidden="true" />
			</CollapsibleTrigger>
			<CollapsiblePanel keepMounted>
				<div className="tool-group-entries">
					{entries.map((entry) => (
						<Entry key={entryKey(entry)} entry={entry} thread={thread} quiet />
					))}
				</div>
			</CollapsiblePanel>
		</Collapsible>
	)
}

function ActivityEntries({
	entries,
	thread,
	turn,
	turnLive,
	workDisclosures,
	onWorkDisclosureChange,
	hiddenReasoningId,
	streamingMessage,
	foldSentence,
}: {
	entries: TimelineEntry[]
	thread: ThreadState
	turn: number
	turnLive: boolean
	/** What the fold line says when it is a sentence about the work. */
	foldSentence?: string
	/** The reasoning row the status line stands in for. */
	hiddenReasoningId?: string
	/** The narration message being written. */
	streamingMessage?: number
	workDisclosures?: WorkDisclosureChoices
	onWorkDisclosureChange?: (key: string, open: boolean) => void
}) {
	const parts = splitActivity(
		entries.filter(
			(entry) =>
				!(entry.kind === 'reasoning' && entry.id === hiddenReasoningId) &&
				(entry.kind !== 'tool' || (Boolean(thread.tools[entry.id]) && !isTaskEntry(thread, entry))),
		),
	)
	return parts.map((part, index) => {
		if ('entry' in part)
			return (
				<Entry
					key={entryKey(part.entry)}
					entry={part.entry}
					thread={thread}
					quiet
					streaming={part.entry.kind === 'message' && part.entry.index === streamingMessage}
				/>
			)
		const first = part.run[0]
		if (!first) return null
		// One action is just its row; the summary starts at two.
		if (part.run.length === 1)
			return <Entry key={entryKey(first)} entry={first} thread={thread} quiet />
		return (
			<ToolRun
				key={entryKey(first)}
				entries={part.run}
				thread={thread}
				last={index === parts.length - 1}
				turnLive={turnLive}
				soleOf={parts.length === 1 ? foldSentence : undefined}
				disclosureKey={workDisclosureKey(turn, `run:${entryKey(first)}`)}
				workDisclosures={workDisclosures}
				onWorkDisclosureChange={onWorkDisclosureChange}
			/>
		)
	})
}

function hasPublicActivity(entries: TimelineEntry[], thread: ThreadState): boolean {
	return entries.some((entry) => {
		if (entry.kind === 'tool') return Boolean(thread.tools[entry.id])
		if (entry.kind === 'reasoning') return Boolean(thread.reasoning[entry.id]?.text.trim())
		const message = thread.messages[entry.index]
		return Boolean(message?.text.trim() || message?.attachments?.length)
	})
}

function TurnActivity({
	thread,
	turn,
	entries,
	ownsTurnSummary,
	disclosureKey,
	workDisclosures,
	onWorkDisclosureChange,
	answered,
	animate,
	now,
	planTurn,
	onOpenTasks,
}: {
	thread: ThreadState
	turn: number
	entries: TimelineEntry[]
	/** The latest turn that touched the plan; only it draws the plan itself. */
	planTurn?: number
	onOpenTasks?: () => void
	/** The reply text has started, so this work is done even though the turn is still running. */
	answered: boolean
	ownsTurnSummary: boolean
	disclosureKey?: string
	workDisclosures?: WorkDisclosureChoices
	onWorkDisclosureChange?: (key: string, open: boolean) => void
	animate: boolean
	now: number
}) {
	const live = thread.running && thread.stopReason === undefined && thread.turn === turn
	// The task tools' rows fold into one plan row, drawn where the first of them was.
	const planAt = entries.findIndex((entry) => isTaskEntry(thread, entry))
	const planKey = workDisclosureKey(turn, 'plan')
	// While the turn runs, its plan stands in the flow under the person's message, outside the fold;
	// when the answer lands it folds into the work block.
	// Only the block that owns the clock names the stage, and only until the answer starts.
	const liveLine = live && ownsTurnSummary && !answered
	const status = liveLine ? liveStatus(thread) : undefined
	// It stays in the flow until every step is done, so a plan with steps left is not folded away by the reply.
	const planOutside =
		live &&
		ownsTurnSummary &&
		planAt >= 0 &&
		planTurn === turn &&
		thread.tasks.length > 0 &&
		(!answered || !planSummary(thread.tasks).finished)
	const stage = status?.stage
	const streamingMessage = status ? narrationBeingWritten(thread) : undefined
	// Open while the reply is written, folded once it ends; a choice the person made always wins.
	const [chosenOpen, setChosenOpen] = useState<boolean>()
	const controlled = !!disclosureKey && !!onWorkDisclosureChange
	const savedOpen = disclosureKey ? workDisclosures?.[disclosureKey] : undefined
	// While the turn is live the header is its one line: the step it is on in the kernel's words,
	// or what the stage says when no action is running yet.
	const step = liveLine ? liveStep(thread, entries) : undefined
	// A finished turn's line says what the work was, then the time apart from it.
	const fold = ownsTurnSummary && !live && !liveLine ? foldParts(thread, turn) : undefined
	const label = liveLine
		? (step?.label ?? stage?.text ?? 'Working')
		: ownsTurnSummary
			? live
				? turnActivityLabel(thread, turn)
				: (fold?.text ?? '')
			: 'Earlier work'
	const attentionNow = attentionFlags(turnAttention(thread, entries))
	// A failed, refused or skipped action of this turn is bad news that stays in view even while the line is the whole display.
	const badStep =
		liveLine &&
		entries.some((entry) => {
			if (entry.kind !== 'tool') return false
			const state = toolTranscriptPresentation(thread, entry.id)?.state
			return state === 'failed' || state === 'declined' || state === 'skipped'
		})
	// Bad news is said in the header, so a finished turn never looks fine while a command failed.
	const flags = live ? [] : attentionNow
	// The turn's clock leaves out the time it spent waiting for the person.
	const activeMs = live && ownsTurnSummary ? turnActiveMs(thread, turn, now) : undefined
	const elapsed = activeMs === undefined ? undefined : elapsedLabel(activeMs)
	// The step on its own clock, beside the total; a wait for the person has none.
	const stepMs = liveLine && step?.state !== 'waiting' ? liveStepMs(thread, now) : undefined
	const savedTime = ownsTurnSummary
		? (thread.turns[turn]?.startedTime ??
			(thread.turns[turn]?.startedAt === undefined
				? undefined
				: { at: thread.turns[turn].startedAt, source: 'host' as const }))
		: undefined
	const savedDuration =
		ownsTurnSummary &&
		!live &&
		thread.turns[turn]?.recordedDurationMs !== undefined &&
		thread.turns[turn]?.startedAt === undefined
	const delegatedWork =
		live &&
		entries.some(
			(entry) => entry.kind === 'tool' && thread.tools[entry.id]?.childStatus === 'running',
		)
	const blockOpen = workBlockOpen(
		controlled ? savedOpen : chosenOpen,
		live && !answered && (attentionNow.length > 0 || badStep || delegatedWork),
	)
	const setBlockOpen = (open: boolean) => {
		if (disclosureKey && onWorkDisclosureChange) onWorkDisclosureChange(disclosureKey, open)
		else setChosenOpen(open)
	}
	// While the block is folded under the live line, its last actions stay in view.
	const recent = liveLine && !blockOpen ? liveRecentSteps(thread, entries) : undefined
	return (
		<>
			{planOutside && <PlanBox tasks={thread.tasks} onOpenTasks={onOpenTasks} />}
			<Collapsible
				className="turn-activity"
				// Fold when the answer arrives, not after it: folding later shrinks the page under a reader at the end.
				// The work stays behind the line unless something failed or was refused: that stays in view.
				open={blockOpen}
				onOpenChange={setBlockOpen}
				data-activity-turn={turn}
				// No choice yet, so any fold is the work finishing: it settles at once, in the same frame the answer lands.
				data-automatic={(controlled ? savedOpen : chosenOpen) === undefined ? '' : undefined}
			>
				<CollapsibleTrigger
					className="activity-trigger"
					aria-label={[
						elapsed ? `${label} for ${elapsed}` : fold?.took ? `${label} · ${fold.took}` : label,
						...flags.map((flag) => flag.text),
					].join('. ')}
					title={
						savedDuration
							? 'How long this work took'
							: live
								? undefined
								: [timeDescription(savedTime), fold?.took ? `Took ${fold.took}` : undefined]
										.filter(Boolean)
										.join('. ') || undefined
					}
					data-duration-source={savedDuration ? 'recorded-runtime' : undefined}
					data-live={live ? '' : undefined}
					data-sentence={fold?.sentence ? '' : undefined}
				>
					<span className="activity-text">
						{liveLine && (
							<WorkMark
								className="live-mark"
								state={step?.state ?? (stage?.source === 'waiting' ? 'waiting' : 'running')}
							/>
						)}
						<PhaseLabel label={label} animate={animate} />
						{stepMs !== undefined && elapsedLabel(stepMs) !== elapsed && (
							<span className="turn-activity-step" data-live-step-clock="">
								{elapsedLabel(stepMs)}
							</span>
						)}
						{elapsed && (
							<span className="turn-activity-elapsed">
								{liveLine ? `· ${elapsed}` : `for ${elapsed}`}
							</span>
						)}
						{fold?.duration && (
							<span className="turn-activity-elapsed" aria-hidden="true">
								· {fold.duration}
							</span>
						)}
						{fold?.added ? (
							<span className="turn-activity-added" data-tone="added">
								+{fold.added}
							</span>
						) : null}
						<AttentionFlags flags={flags} />
					</span>
					<FoldChevron />
				</CollapsibleTrigger>
				<CollapsiblePanel keepMounted>
					<div className="activity-entries">
						<div className="activity-block">
							{planAt < 0 || planOutside ? (
								<ActivityEntries
									foldSentence={fold?.sentence ? fold.text : undefined}
									entries={entries}
									thread={thread}
									turn={turn}
									turnLive={live}
									workDisclosures={workDisclosures}
									onWorkDisclosureChange={onWorkDisclosureChange}
									hiddenReasoningId={status?.hiddenReasoningId}
									streamingMessage={streamingMessage}
								/>
							) : (
								<>
									<ActivityEntries
										entries={entries.slice(0, planAt)}
										thread={thread}
										turn={turn}
										turnLive={live}
										workDisclosures={workDisclosures}
										onWorkDisclosureChange={onWorkDisclosureChange}
										hiddenReasoningId={status?.hiddenReasoningId}
										streamingMessage={streamingMessage}
									/>
									{planTurn === turn ? (
										<PlanRow
											tasks={thread.tasks}
											turnLive={live}
											open={planKey ? workDisclosures?.[planKey] : undefined}
											onOpenChange={
												planKey && onWorkDisclosureChange
													? (open) => onWorkDisclosureChange(planKey, open)
													: undefined
											}
											onOpenTasks={onOpenTasks}
										/>
									) : (
										<PlanTouched />
									)}
									<ActivityEntries
										entries={entries.slice(planAt)}
										thread={thread}
										turn={turn}
										turnLive={live}
										workDisclosures={workDisclosures}
										onWorkDisclosureChange={onWorkDisclosureChange}
										hiddenReasoningId={status?.hiddenReasoningId}
										streamingMessage={streamingMessage}
									/>
								</>
							)}
						</div>
					</div>
				</CollapsiblePanel>
			</Collapsible>
			{recent && recent.shown.length > 0 && (
				<div className="live-steps" data-live-steps="">
					{recent.more > 0 && (
						<button type="button" className="live-steps-more" onClick={() => setBlockOpen(true)}>
							{recent.more} more {recent.more === 1 ? 'step' : 'steps'}
						</button>
					)}
					{recent.shown.map((entry) => (
						<Entry key={entryKey(entry)} entry={entry} thread={thread} quiet />
					))}
				</div>
			)}
			{redirectNotes(thread, entries).map((note) => (
				// What the person typed when they declined, so it is drawn as their own message.
				<Message key={note.id} from="user" className="message user redirect-note">
					<span className="redirect-note-lead">You asked Namzu to do this instead:</span>
					<MessageContent className="message-bubble" text={note.text} />
				</Message>
			))}
		</>
	)
}

/** The words a person typed when they declined a change and said what to do instead. */
export function redirectNotes(
	thread: ThreadState,
	entries: TimelineEntry[],
): { id: string; text: string }[] {
	return entries.flatMap((entry) => {
		if (entry.kind !== 'tool') return []
		const note = toolTranscriptPresentation(thread, entry.id)?.note
		return note ? [{ id: entry.id, text: note }] : []
	})
}

function LiveStatus({
	thread,
	animate,
	now,
	visuallyHidden,
	showElapsed,
}: {
	thread: ThreadState
	animate: boolean
	now: number
	visuallyHidden: boolean
	showElapsed: boolean
}) {
	const phase = threadPhase(thread)
	// With no work header above it, a running action is named in the status itself.
	const label =
		phase === 'tools' && !visuallyHidden
			? (liveStep(
					thread,
					thread.timeline.filter((entry) => entry.turn === thread.turn),
				)?.label ?? livePhaseLabel(thread))
			: livePhaseLabel(thread)
	const provider = useContext(ProviderNameContext)
	const wait = thread.running && thread.stopReason === undefined ? thread.providerWait : undefined
	const retained = useRef(label)
	const ref = useRef<HTMLOutputElement>(null)
	useTranscriptPhaseMotion(ref, label, animate, true)
	useEffect(() => {
		if (label) retained.current = label
	}, [label])
	const total = turnActiveMs(thread, thread.turn, now)
	const stepMs = liveStepMs(thread, now)
	// While the first step is the whole turn so far, its clock is the total's twin: show one.
	const stepClock =
		stepMs === undefined || (total !== undefined && elapsedLabel(stepMs) === elapsedLabel(total))
			? undefined
			: elapsedLabel(stepMs)
	if (wait)
		return (
			<output className="working working-wait" aria-live="polite" data-transcript-phase="working">
				<WorkMark />
				{/* The count below changes every second; what is announced does not. */}
				<span className="transcript-visually-hidden">
					{providerWaitAnnouncement(wait, provider)}
				</span>
				<span className="working-label" aria-hidden="true">
					{providerWaitText(wait, now, provider)}
				</span>
			</output>
		)
	return (
		<output
			ref={ref}
			className={`working ${phase === 'waiting' ? 'waiting' : ''}${visuallyHidden ? ' transcript-status-only' : ''}`}
			aria-live={label && !visuallyHidden ? 'polite' : 'off'}
			aria-label={label}
			aria-hidden={!label}
			inert={!label}
			data-transcript-phase={phase === 'idle' ? undefined : phase}
		>
			{!visuallyHidden && <WorkMark state={phase === 'waiting' ? 'waiting' : 'running'} />}
			<span className="working-label transcript-phase-label" aria-hidden="true">
				<span className="transcript-phase-text">{label ?? retained.current}</span>
			</span>
			{stepClock !== undefined && !visuallyHidden && (
				<span className="working-step" aria-hidden="true" data-live-step-clock="">
					{stepClock}
				</span>
			)}
			{total !== undefined && showElapsed && !visuallyHidden && (
				<span className="working-elapsed" aria-hidden="true">
					{elapsedLabel(total)}
				</span>
			)}
		</output>
	)
}

interface TurnGroupProps {
	readSavedOutput?: ActivityActions['readSavedOutput']
	thread: ThreadState
	delegation?: DelegationActions
	group: ReturnType<typeof transcriptTurns>[number]
	/** Entry key to the time of the date separator drawn above that entry. */
	separators: Record<string, number>
	/** Entry key to the settled reply's action row. */
	actions: Record<string, ReactNode>
	changes: ReturnType<typeof turnChanges> extends Map<number, infer Value>
		? Value | undefined
		: never
	live: boolean
	/** The person went on without this turn's reply, and a later turn follows; its notice stays under it. */
	abandoned: boolean
	/** A finished turn away from the end; the browser may skip drawing it while it is off screen. */
	deferred: boolean
	animate: boolean
	now: number
	workDisclosures?: WorkDisclosureChoices
	undoKept?: Record<string, number>
	/** Absent when the caller offers nothing to do; the same function for the life of the transcript. */
	onWorkDisclosureChange?: (key: string, open: boolean) => void
	onOpenTurnChanges?: (path: string | undefined, turn: number) => void
	onOpenChangedFile?: (path: string) => void
	/** Leads from a "sent to a Pal" line to that Pal's messages; the same function for the life of the transcript. */
	onOpenPalInbox?: (palName: string) => void
	onUndoTurn?: (turnId: string) => void
	/** Copies the result line's summary; the same function for the life of the transcript. */
	onCopySummary?: (text: string) => void
	projectRoot?: string
	/** The latest turn that touched the plan. */
	planTurn?: number
	/** Opens the full task list; the same function for the life of the transcript. */
	onOpenTasks?: () => void
	/** The stop row under the transcript carries this turn's time, so the turn draws no clock of its own. */
	clockShownBelow: boolean
}

function shallowEqual(a: object | undefined, b: object | undefined): boolean {
	if (a === b) return true
	if (!a || !b) return false
	const left = a as Record<string, unknown>
	const right = b as Record<string, unknown>
	const keys = Object.keys(left)
	return (
		keys.length === Object.keys(right).length &&
		keys.every((key) => Object.is(left[key], right[key]))
	)
}

/**
 * What a finished turn ends with: the result line when it changed files or its record names a
 * failing check, otherwise the record's own sentence if it has one, otherwise nothing.
 */
function TurnFoot({
	thread,
	turn,
	changes,
	onOpen,
	onOpenFile,
	onCopy,
	undo,
	onUndo,
}: {
	thread: ThreadState
	turn: number
	changes?: TurnChanges
	onOpen?: (path?: string) => void
	onOpenFile?: (path: string) => void
	onCopy?: (text: string) => void
	undo?: UndoCardView
	onUndo?: () => void
}) {
	const outcome = visibleOutcome(thread, turn)
	const timing = thread.turns[turn]
	const model = turnResultModel({
		reason:
			timing?.reason ??
			timing?.stopReason ??
			(turn === thread.turn ? thread.stopReason : undefined),
		failed: turn === thread.turn && Boolean(thread.error),
		durationMs: turnDurationMs(thread, turn),
		changes,
		outcome,
		undo,
	})
	if (!model) return <TurnOutcomeLine outcome={outcome} />
	return (
		<TurnResultLine
			model={model}
			changes={changes}
			onOpen={onOpen}
			onOpenFile={onOpenFile}
			undo={undo}
			onUndo={onUndo}
			onCopy={onCopy}
		/>
	)
}

/**
 * A turn that is not being written redraws only when its own rows' data changes, so a streamed
 * delta in the last turn no longer reconciles every earlier turn.
 */
const TurnGroupView = memo(function TurnGroupView({
	thread,
	delegation,
	readSavedOutput,
	group,
	separators,
	actions,
	changes,
	live,
	abandoned,
	deferred,
	animate,
	now,
	workDisclosures,
	undoKept,
	onWorkDisclosureChange,
	onOpenTurnChanges,
	onOpenChangedFile,
	onOpenPalInbox,
	onUndoTurn,
	onCopySummary,
	projectRoot,
	planTurn,
	onOpenTasks,
	clockShownBelow,
}: TurnGroupProps) {
	const actionsValue = useMemo<ActivityActions>(
		() => ({
			changes,
			projectRoot,
			onOpenTurnChanges: onOpenTurnChanges && ((path) => onOpenTurnChanges(path, group.turn)),
			onOpenChangedFile,
			delegation,
			readSavedOutput,
		}),
		[
			changes,
			projectRoot,
			onOpenTurnChanges,
			onOpenChangedFile,
			readSavedOutput,
			group.turn,
			delegation,
		],
	)
	const turn = thread.turns[group.turn]
	const failure =
		!live && !clockShownBelow && (turn?.error || turn?.stopReason === 'error')
			? describeFailure(turn.error || unfinishedReply)
			: undefined
	const retry = turn?.stopReason === 'error' && failure?.actions.includes('try-again')
	const clock = replyClock(thread, group, live)
	return (
		<ActivityActionsContext.Provider value={actionsValue}>
			<div
				className="transcript-turn"
				data-transcript-turn={group.turn}
				data-transcript-live={live ? '' : undefined}
				data-transcript-deferred={deferred && !live ? '' : undefined}
			>
				{group.segments.map((segment, index) => (
					<Fragment
						key={
							segment.user[0]
								? entryKey(segment.user[0])
								: segment.activity[0]
									? entryKey(segment.activity[0])
									: segment.answer[0]
										? entryKey(segment.answer[0])
										: `${group.turn}:${index}`
						}
					>
						{segment.user.map((entry) => (
							<Fragment key={entryKey(entry)}>
								{entryKey(entry) in separators && (
									<DateSeparator at={separators[entryKey(entry)] as number} />
								)}
								<Entry entry={entry} thread={thread} action={actions[entryKey(entry)]} />
							</Fragment>
						))}
						{hasPublicActivity(segment.activity, thread) && (
							<TurnActivity
								thread={thread}
								turn={group.turn}
								entries={segment.activity}
								disclosureKey={
									segment.activity[0]
										? workDisclosureKey(group.turn, entryKey(segment.activity[0]))
										: undefined
								}
								workDisclosures={workDisclosures}
								onWorkDisclosureChange={onWorkDisclosureChange}
								ownsTurnSummary={
									!group.segments
										.slice(index + 1)
										.some((later) => hasPublicActivity(later.activity, thread))
								}
								answered={hasPublicActivity(segment.answer, thread)}
								animate={animate}
								now={now}
								planTurn={planTurn}
								onOpenTasks={onOpenTasks}
							/>
						)}
						{segment.activity.map((entry) => {
							if (entry.kind !== 'tool') return null
							const view = thread.tools[entry.id]?.view
							if (view?.kind !== 'terminal' || !view.paneFallback) return null
							return (
								<p key={entry.id} className="notice" data-pane-fallback={view.paneFallback.reason}>
									The Browser pane couldn’t open. Namzu opened its own browser.
								</p>
							)
						})}
						<PalMessageReceipts
							entries={segment.activity}
							thread={thread}
							onOpen={onOpenPalInbox}
						/>
						{segment.answer.map((entry) => (
							<Fragment key={entryKey(entry)}>
								{entryKey(entry) in separators && (
									<DateSeparator at={separators[entryKey(entry)] as number} />
								)}
								<Entry
									entry={entry}
									thread={thread}
									action={actions[entryKey(entry)]}
									showTime={clock?.at === 'answer' && clock.entry === entry}
								/>
							</Fragment>
						))}
					</Fragment>
				))}
				{clock?.at === 'turn' &&
					!clockShownBelow &&
					!failure &&
					!abandoned &&
					(hasPublicActivity(group.activity, thread) ||
						hasPublicActivity(group.answer, thread)) && (
						<Message from="assistant" className="message assistant turn-clock">
							<MessageFooter time={clock.time} focusable />
						</Message>
					)}
				<TurnOutputs thread={thread} turn={group.turn} changes={changes} />
				{!live && (
					<TurnFoot
						thread={thread}
						turn={group.turn}
						changes={onOpenTurnChanges ? changes : undefined}
						onOpen={actionsValue.onOpenTurnChanges}
						onOpenFile={onOpenChangedFile}
						onCopy={onCopySummary}
						{...turnUndo(thread, group.turn, onUndoTurn, undoKept)}
					/>
				)}
				{failure && (
					<TurnRecovery
						failures={[{ ...failure, actions: retry ? ['try-again'] : [] }]}
						time={clock?.at === 'turn' ? clock.time : undefined}
						retrySavedMessage={retry}
						retryUnavailable={
							retry ? 'Only the latest failed reply can be tried again.' : undefined
						}
					/>
				)}
				{abandoned && !failure && <p className="notice">{terminalNotice('abandoned')}</p>}
			</div>
		</ActivityActionsContext.Provider>
	)
}, turnGroupPropsEqual)

function turnGroupPropsEqual(previous: TurnGroupProps, next: TurnGroupProps): boolean {
	if (
		previous.live !== next.live ||
		previous.delegation !== next.delegation ||
		previous.abandoned !== next.abandoned ||
		previous.deferred !== next.deferred ||
		previous.animate !== next.animate ||
		previous.now !== next.now ||
		previous.changes !== next.changes ||
		previous.projectRoot !== next.projectRoot ||
		previous.readSavedOutput !== next.readSavedOutput ||
		previous.workDisclosures !== next.workDisclosures ||
		// The caller builds this record anew on every render.
		!shallowEqual(previous.undoKept, next.undoKept) ||
		previous.onWorkDisclosureChange !== next.onWorkDisclosureChange ||
		previous.onOpenTurnChanges !== next.onOpenTurnChanges ||
		previous.onOpenChangedFile !== next.onOpenChangedFile ||
		previous.onOpenPalInbox !== next.onOpenPalInbox ||
		previous.onUndoTurn !== next.onUndoTurn ||
		previous.onCopySummary !== next.onCopySummary ||
		previous.planTurn !== next.planTurn ||
		previous.onOpenTasks !== next.onOpenTasks ||
		previous.clockShownBelow !== next.clockShownBelow ||
		!shallowEqual(previous.separators, next.separators)
	)
		return false
	const keys = Object.keys(next.actions)
	if (
		keys.length !== Object.keys(previous.actions).length ||
		!keys.every((key) => renderedEqual(previous.actions[key], next.actions[key]))
	)
		return false
	return turnInputsUnchanged(previous, next)
}

export function Transcript({
	thread,
	delegation,
	sessionId,
	animate = false,
	renderMessageAction,
	renderPromptAction,
	workDisclosures,
	onWorkDisclosureChange,
	onOpenTurnChanges,
	onOpenChangedFile,
	onOpenPalInbox,
	onUndoTurn,
	onCopySummary,
	onOpenTasks,
	undoKept,
	projectRoot,
	closedWhileRunning = false,
	onContinueStopped,
	stopShownBelow = false,
	dateSeparators = true,
	pending,
	pendingActions,
	pendingEditing = null,
	onPendingEditingChange,
}: {
	thread: ThreadState
	delegation?: DelegationActions
	sessionId?: string
	animate?: boolean
	renderMessageAction?: (message: ChatMessage, key: string) => ReactNode
	renderPromptAction?: (message: ChatMessage, userOrdinal: number) => ReactNode
	workDisclosures?: WorkDisclosureChoices
	onWorkDisclosureChange?: (key: string, open: boolean) => void
	/** Receipt ids of the edits one reply made; without it no per-reply edit card shows. */
	onOpenTurnChanges?: (path: string | undefined, turn: number) => void
	/** Shows an edited file in the side panel; absent when the project's files are not available. */
	onOpenChangedFile?: (path: string) => void
	/** Opens a Pal's messages by its name, from the line that says a message was sent to it. */
	onOpenPalInbox?: (palName: string) => void
	/** Opens the undo dialog for a reply by its journal turn id; absent where the CLI cannot undo. */
	onUndoTurn?: (turnId: string) => void
	/** Copies a reply's result summary to the clipboard; absent hides "Copy summary". */
	onCopySummary?: (text: string) => void
	/** Opens the full task list, for the plan row's "+N more". */
	onOpenTasks?: () => void
	/** Files a partly undone reply still has to finish, by turn id. */
	undoKept?: Record<string, number>
	/** The conversation's folder; relative paths in action rows show in full against it. */
	projectRoot?: string
	/** The window was closed while the latest reply ran, which is why it stopped. */
	closedWhileRunning?: boolean
	/**
	 * Asks Namzu to carry on after such a stop. It sends a new message: the stopped reply cannot be
	 * resumed. Absent where a message cannot be sent now.
	 */
	onContinueStopped?: () => void
	/**
	 * The latest reply's stop is drawn under the transcript with its own time and actions. Its turn
	 * then draws no clock of its own: a second time row would only open a gap above the stop.
	 */
	stopShownBelow?: boolean
	dateSeparators?: boolean
	/**
	 * Messages typed while a reply runs and not read yet, drawn after the last message and above the
	 * working row. They are not part of the conversation's history until the model receives them.
	 */
	pending?: PendingMessages
	pendingActions?: PendingActions
	/** The waiting message being edited in place, if any. */
	pendingEditing?: string | null
	onPendingEditingChange?: (id: string | null) => void
}) {
	const readSavedOutput = useSavedToolOutput(sessionId)
	const ref = useRef<HTMLDivElement>(null)
	useTranscriptEntryMotion(ref, thread, animate)
	// The caller builds these handlers anew on every render. A settled turn must not redraw for
	// that, so each is passed as one function that calls the newest one.
	const handlers = useRef({
		onWorkDisclosureChange,
		onOpenTurnChanges,
		onOpenChangedFile,
		onOpenPalInbox,
		onUndoTurn,
		onCopySummary,
		onOpenTasks,
	})
	handlers.current = {
		onWorkDisclosureChange,
		onOpenTurnChanges,
		onOpenChangedFile,
		onOpenPalInbox,
		onUndoTurn,
		onCopySummary,
		onOpenTasks,
	}
	const stable = useMemo(
		() => ({
			onWorkDisclosureChange: (key: string, open: boolean) =>
				handlers.current.onWorkDisclosureChange?.(key, open),
			onOpenTurnChanges: (path: string | undefined, turn: number) =>
				handlers.current.onOpenTurnChanges?.(path, turn),
			onOpenChangedFile: (path: string) => handlers.current.onOpenChangedFile?.(path),
			onOpenPalInbox: (palName: string) => handlers.current.onOpenPalInbox?.(palName),
			onUndoTurn: (turnId: string) => handlers.current.onUndoTurn?.(turnId),
			onCopySummary: (text: string) => handlers.current.onCopySummary?.(text),
			onOpenTasks: () => handlers.current.onOpenTasks?.(),
		}),
		[],
	)
	const notice =
		!thread.running && thread.stopReason !== 'abandoned'
			? turnNotice(thread, closedWhileRunning)
			: undefined
	const groups = transcriptTurns(thread)
	const { timeline, tools } = thread
	const planTurn = useMemo(() => latestPlanTurn({ timeline, tools }), [timeline, tools])
	// Line totals are costly to recompute for every streamed token, so they follow the receipts. The
	// handler is built anew on every render, so only whether there is one may key the totals.
	const showsChanges = Boolean(onOpenTurnChanges)
	const changes = useMemo(
		() => (showsChanges ? turnChanges({ timeline, tools }) : new Map()),
		[timeline, tools, showsChanges],
	)
	const separators = dateSeparators ? separatorTimes(groups, thread) : new Map<string, number>()
	const hasLiveActivity =
		thread.running &&
		groups.some(
			(group) =>
				group.turn === thread.turn &&
				group.segments.some((segment) => hasPublicActivity(segment.activity, thread)),
		)
	// The status line below is the one place the live step is said, unless the work header already
	// says it: that is only so while the turn has work to show and no reply text has started.
	const headerSaysStep =
		thread.running &&
		thread.stopReason === undefined &&
		groups.some((group) => {
			if (group.turn !== thread.turn) return false
			const owner = [...group.segments]
				.reverse()
				.find((segment) => hasPublicActivity(segment.activity, thread))
			return owner !== undefined && !hasPublicActivity(owner.answer, thread)
		})
	const visuallyHidden = headerSaysStep
	const [now, setNow] = useState(Date.now)
	const start = thread.turns[thread.turn]?.startedAt
	useEffect(() => {
		if (!thread.running || thread.stopReason !== undefined || start === undefined) return
		setNow(Date.now())
		const timer = window.setInterval(() => setNow(Date.now()), 1000)
		return () => window.clearInterval(timer)
	}, [thread.running, thread.stopReason, start])
	const promptOrdinals = new Map<ChatMessage, number>()
	if (renderPromptAction)
		for (const message of thread.messages)
			if (message.role === 'user') promptOrdinals.set(message, promptOrdinals.size)
	return (
		<div className="normal-transcript" ref={ref}>
			{thread.historyWorkPartial && (
				<p className="notice">Some saved work details are unavailable.</p>
			)}
			{groups.map((group, position) => {
				const live = thread.running && thread.stopReason === undefined && thread.turn === group.turn
				const groupSeparators: Record<string, number> = {}
				const actions: Record<string, ReactNode> = {}
				for (const entry of group.segments.flatMap((segment) => [
					...segment.user,
					...segment.answer,
				])) {
					const at = separators.get(entryKey(entry))
					if (at !== undefined) groupSeparators[entryKey(entry)] = at
					if (renderPromptAction && entry.kind === 'message') {
						const message = thread.messages[entry.index]
						const ordinal = message && promptOrdinals.get(message)
						if (ordinal !== undefined)
							actions[entryKey(entry)] = renderPromptAction(message, ordinal)
					}
				}
				if (renderMessageAction)
					for (const entry of group.answer) {
						const message = entry.kind === 'message' ? thread.messages[entry.index] : undefined
						if (
							entry.kind === 'message' &&
							message?.role === 'assistant' &&
							message.text.trim() &&
							replySettled(thread, entry, message)
						)
							actions[entryKey(entry)] = renderMessageAction(message, entryKey(entry))
					}
				return (
					<TurnGroupView
						key={group.turn}
						readSavedOutput={readSavedOutput}
						thread={thread}
						delegation={delegation}
						group={group}
						separators={groupSeparators}
						actions={actions}
						changes={changes.get(group.turn)}
						live={live}
						abandoned={
							group.turn !== thread.turn && thread.turns[group.turn]?.reason === 'abandoned'
						}
						deferred={position < groups.length - 2}
						animate={animate}
						// Only the turn being written shows an elapsed clock.
						now={live ? now : 0}
						workDisclosures={workDisclosures}
						undoKept={undoKept}
						projectRoot={projectRoot}
						onWorkDisclosureChange={
							onWorkDisclosureChange ? stable.onWorkDisclosureChange : undefined
						}
						onOpenTurnChanges={onOpenTurnChanges ? stable.onOpenTurnChanges : undefined}
						onOpenChangedFile={onOpenChangedFile ? stable.onOpenChangedFile : undefined}
						onOpenPalInbox={onOpenPalInbox ? stable.onOpenPalInbox : undefined}
						onUndoTurn={onUndoTurn ? stable.onUndoTurn : undefined}
						onCopySummary={onCopySummary ? stable.onCopySummary : undefined}
						planTurn={planTurn}
						onOpenTasks={onOpenTasks ? stable.onOpenTasks : undefined}
						clockShownBelow={stopShownBelow && !live && group.turn === thread.turn}
					/>
				)
			})}
			{pending && pendingActions && (
				<PendingTail
					pending={pending}
					actions={pendingActions}
					editing={pendingEditing}
					onEditingChange={onPendingEditingChange ?? (() => {})}
				/>
			)}
			<LiveStatus
				thread={thread}
				animate={animate}
				now={now}
				visuallyHidden={visuallyHidden}
				showElapsed={!hasLiveActivity}
			/>
			{notice && <p className="notice">{notice}</p>}
			{notice && closedWhileRunning && (
				<div className="stopped-continue">
					{stoppedWorkSummary(thread) && <p className="notice">{stoppedWorkSummary(thread)}</p>}
					{onContinueStopped && (
						<>
							<Button variant="outline" size="sm" onClick={onContinueStopped}>
								Ask Namzu to continue
							</Button>
							<p className="notice">
								This sends a new message. The stopped reply cannot be resumed.
							</p>
						</>
					)}
				</div>
			)}
		</div>
	)
}
