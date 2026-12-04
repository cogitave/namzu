import type { PlanApprovalFn } from '../plan/approval.js'
import type { QuestionFn } from './agent.js'

/**
 * What the model reads when the person wrote instead of deciding on a plan. Nobody turned the
 * plan down, and the text says so; their message follows it.
 */
export const PLAN_CLOSED_BY_MESSAGE =
	'The user sent a message before deciding on the plan, so the plan was neither approved nor turned down. Their message follows; carry on from it, and ask for approval again when the plan is ready.'

type Wake = (signal: AbortSignal) => Promise<void>

/**
 * Run one question to a person, and close it when they write a message instead.
 *
 * The question is handed a signal that joins the turn's own with this one, so a card on screen
 * comes down; the answer is `closed()`. A message already waiting settles the question before it
 * is shown. An ended or aborted wait is the turn ending, not a message.
 */
function untilMessage<T>(
	wake: Wake,
	turn: AbortSignal | undefined,
	ask: (signal: AbortSignal | undefined) => Promise<T>,
	closed: () => T,
): Promise<T> {
	const closing = new AbortController()
	const signal = turn ? AbortSignal.any([turn, closing.signal]) : closing.signal
	const watching = new AbortController()
	return new Promise<T>((resolve, reject) => {
		let done = false
		const finish = (settle: () => void): void => {
			if (done) return
			done = true
			watching.abort()
			settle()
		}
		turn?.addEventListener('abort', () => watching.abort(), { once: true })
		Promise.resolve(wake(watching.signal)).then(
			() =>
				finish(() => {
					// Settled before the close, so the card's own answer to it is ignored.
					resolve(closed())
					closing.abort(new Error('A message from the user closed the question.'))
				}),
			() => {},
		)
		queueMicrotask(() => {
			if (done) return
			ask(signal).then(
				(answer) => finish(() => resolve(answer)),
				(error: unknown) => finish(() => reject(error)),
			)
		})
	})
}

/** A question the person's own message closes: nothing is picked, and the message is the way on. */
export function questionClosedByMessage(ask: QuestionFn, wake: Wake): QuestionFn {
	return (question, signal) =>
		untilMessage(
			wake,
			signal,
			(joined) => ask(question, joined),
			() => ({ kind: 'discuss' as const }),
		)
}

/** A plan approval the person's own message closes: the plan stays open to be asked again. */
export function planApprovalClosedByMessage(ask: PlanApprovalFn, wake: Wake): PlanApprovalFn {
	return (request, signal) =>
		untilMessage(
			wake,
			signal,
			(joined) => ask(request, joined),
			() => ({ kind: 'keep-planning' as const, feedback: PLAN_CLOSED_BY_MESSAGE }),
		)
}
