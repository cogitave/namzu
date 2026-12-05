import { useLayoutEffect, useRef, useState } from 'react'
import {
	type PlanApprovalCard,
	QUESTION_TEXT_MAX,
	type QuestionResponse,
} from '../shared/question-protocol.js'
import { createClickGuard } from './approval-gate.js'
import { MarkdownContent } from './message.js'
import { planApprovalResponse } from './plan-approval-card-model.js'
import './composer-approval.css'
import './composer-question.css'
import './composer-plan-approval.css'

export function ComposerPlanApproval({
	card,
	onAnswer,
}: {
	card: PlanApprovalCard
	onAnswer: (response: QuestionResponse) => unknown
}) {
	const [guarding, setGuarding] = useState(true)
	const [feedback, setFeedback] = useState('')
	const guard = useRef<ReturnType<typeof createClickGuard>>(undefined)
	const answering = useRef(false)
	useLayoutEffect(() => {
		const started = createClickGuard(() => setGuarding(false))
		guard.current = started
		return () => {
			started.dispose()
			guard.current = undefined
		}
	}, [])

	async function respond(response: QuestionResponse | undefined) {
		if (!response || answering.current) return
		answering.current = true
		try {
			if ((await onAnswer(response)) === false) answering.current = false
		} catch {
			answering.current = false
		}
	}

	return (
		<section className="approval-surface question-surface" aria-label="Plan approval">
			<div className="approval-card">
				<header className="approval-head">
					<h3 className="approval-title">Review {card.name}</h3>
				</header>
				<section
					className="approval-box plan-approval-preview"
					aria-label="Plan text"
					// biome-ignore lint/a11y/noNoninteractiveTabindex: the scroll region takes keyboard focus.
					tabIndex={0}
					data-prose
				>
					<MarkdownContent text={card.plan} settled />
				</section>
				<textarea
					className="question-other"
					rows={2}
					aria-label="What should change in the plan?"
					placeholder="What should change in the plan?"
					maxLength={QUESTION_TEXT_MAX}
					value={feedback}
					onChange={(event) => setFeedback(event.target.value)}
				/>
				<footer className="approval-footer">
					<div className="approval-actions">
						<button
							type="button"
							className="approval-button"
							disabled={!feedback.trim()}
							onClick={() => void respond(planApprovalResponse(card, { feedback }))}
						>
							No, keep planning
						</button>
						{card.modes.map(({ mode, label }) => (
							<button
								key={mode}
								type="button"
								className="approval-button"
								data-tone="accept"
								disabled={guarding}
								onKeyDown={(event) => {
									if (event.repeat && (event.key === 'Enter' || event.key === ' '))
										event.preventDefault()
								}}
								onClick={() =>
									void respond(
										planApprovalResponse(card, {
											mode,
											guarding: guard.current?.active() ?? true,
										}),
									)
								}
							>
								{label}
							</button>
						))}
					</div>
				</footer>
			</div>
		</section>
	)
}
