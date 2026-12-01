import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PermissionView } from '../shared/protocol.js'
import type { QuestionResponse, ScheduleReviewChoice } from '../shared/question-protocol.js'
import { createClickGuard } from './approval-gate.js'
import { ClockIcon } from './icons.js'
import {
	SCHEDULE_REVIEW_LABELS,
	scheduleReviewResponse,
	scheduleReviewView,
} from './schedule-review-card-model.js'
import './composer-approval.css'
import './composer-question.css'
import './composer-skill-save.css'
import './composer-schedule-review.css'

/**
 * A scheduled task the model proposed, drawn where an approval is: every part of the job the host
 * would save (what it does, when, where, with which permissions and budget), then Cancel and
 * Confirm. Nothing is saved until the person presses Confirm; Esc and Cancel save nothing, and no
 * permission mode, no earlier yes in the conversation and no text from the model answers it.
 */
export function ComposerScheduleReview({
	permission,
	count,
	onAnswer,
}: {
	permission: PermissionView
	/** How many requests wait, this one included. */
	count: number
	onAnswer: (permission: PermissionView, response: QuestionResponse) => unknown
}) {
	const card = permission.scheduleReview
	const view = useMemo(() => (card ? scheduleReviewView(card) : undefined), [card])
	const answered = useRef(false)
	// A click that lands just after the card replaced another was aimed at the old one.
	const [guarding, setGuarding] = useState(true)
	const guard = useRef<ReturnType<typeof createClickGuard>>(undefined)
	const cancel = useRef<HTMLButtonElement>(null)
	// biome-ignore lint/correctness/useExhaustiveDependencies: the guard restarts for each request, so the id is the trigger
	useLayoutEffect(() => {
		setGuarding(true)
		const started = createClickGuard(() => setGuarding(false))
		guard.current = started
		return () => {
			started.dispose()
			if (guard.current === started) guard.current = undefined
		}
	}, [permission.id])

	const respond = useCallback(
		(choice: ScheduleReviewChoice) => {
			if (!card) return
			// Saving needs a click that was meant; leaving never does.
			if (choice !== 'cancel' && (guard.current?.active() ?? true)) return
			if (answered.current) return
			answered.current = true
			const release = (delivered: unknown) => {
				if (delivered === false) answered.current = false
			}
			try {
				const result = onAnswer(permission, scheduleReviewResponse(choice, card))
				if (result instanceof Promise) result.then(release, () => release(false))
				else release(result)
			} catch {
				release(false)
			}
		},
		[card, onAnswer, permission],
	)
	useEffect(() => {
		const active = document.activeElement
		const typing =
			(active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) &&
			active.value.trim().length > 0
		// Cancel takes the focus, never Confirm: a stray Enter or Space leaves, saving takes a click or Tab.
		if (!typing) cancel.current?.focus()
	}, [])

	if (!view) return null
	return (
		<section
			className="approval-surface question-surface"
			aria-label="A scheduled task to confirm"
			onKeyDown={(event) => {
				if (event.key === 'Escape') {
					event.preventDefault()
					respond('cancel')
				}
			}}
		>
			<div className="approval-card schedule-review-card" data-kind="schedule-review">
				<header className="approval-head">
					<ClockIcon aria-hidden="true" className="approval-head-icon question-head-icon" />
					<h3 className="approval-title" title={view.title}>
						{view.title}
					</h3>
					<span className="approval-spacer" />
					{count > 1 && <span className="approval-count">1 of {count} waiting</span>}
				</header>
				<p className="schedule-review-byline">{view.byline}</p>
				<div className="schedule-review-body">
					{view.changes.length > 0 && (
						<section className="schedule-review-changes" aria-label="What changes">
							<h4>What changes</h4>
							<ul>
								{view.changes.map((line, index) => (
									<li key={`${index}:${line}`} data-sign={line.startsWith('-') ? 'minus' : 'plus'}>
										{line}
									</li>
								))}
							</ul>
						</section>
					)}
					<dl className="schedule-review-rows">
						{view.rows.map((row) => (
							<div
								key={row.label}
								className="schedule-review-row"
								data-block={row.block || undefined}
								data-tone={row.tone}
								data-changed={row.changed || undefined}
							>
								<dt>{row.label}</dt>
								<dd>
									{row.block ? (
										<pre
											className="schedule-review-text"
											aria-label={row.label}
											// A long text scrolls in its box, so it must be reachable by keyboard.
											// biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region takes focus to scroll
											tabIndex={0}
										>
											{row.value}
										</pre>
									) : (
										<span className="schedule-review-value">{row.value}</span>
									)}
									{row.note && <span className="schedule-review-note">{row.note}</span>}
									{row.list && (
										<details className="schedule-review-list">
											<summary>{row.list.summary}</summary>
											<ul>
												{row.list.items.map((item, index) => (
													<li key={`${index}:${item}`}>{item}</li>
												))}
											</ul>
										</details>
									)}
								</dd>
							</div>
						))}
					</dl>
					{view.warnings.length > 0 && (
						<ul className="skill-save-warnings schedule-review-warnings" aria-label="Warnings">
							{view.warnings.map((warning) => (
								<li key={warning}>{warning}</li>
							))}
						</ul>
					)}
					<details className="schedule-review-all">
						<summary>Show everything Namzu will save</summary>
						{view.hiddenCharactersNote && (
							<p className="schedule-review-note">{view.hiddenCharactersNote}</p>
						)}
						<pre
							className="schedule-review-text schedule-review-full"
							aria-label="The whole task, as it will be saved"
							// biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region takes focus to scroll
							tabIndex={0}
						>
							{view.fullText}
						</pre>
					</details>
				</div>
				<footer className="approval-footer">
					<div className="approval-actions">
						<button
							type="button"
							className="approval-button"
							data-action="cancel"
							ref={cancel}
							title="Cancel · Esc. Nothing is saved."
							aria-keyshortcuts="Escape"
							onClick={() => respond('cancel')}
						>
							{SCHEDULE_REVIEW_LABELS.cancel}
							<span className="approval-key" aria-hidden="true">
								Esc
							</span>
						</button>
						<button
							type="button"
							className="approval-button"
							data-action="confirm"
							data-tone="accept"
							data-held={guarding || undefined}
							aria-disabled={guarding || undefined}
							onClick={() => respond('confirm')}
						>
							{view.confirmLabel}
						</button>
					</div>
				</footer>
			</div>
		</section>
	)
}
