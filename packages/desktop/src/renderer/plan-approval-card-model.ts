import type {
	PlanApprovalCard,
	PlanApprovalMode,
	QuestionResponse,
} from '../shared/question-protocol.js'

export function planApprovalResponse(
	card: PlanApprovalCard,
	choice: { mode: PlanApprovalMode; guarding: boolean } | { feedback: string },
): QuestionResponse | undefined {
	if ('mode' in choice) {
		if (choice.guarding || !card.modes.some(({ mode }) => mode === choice.mode)) return undefined
		return {
			kind: 'answer',
			answers: [{ questionId: card.revision, selectedOptionIds: [choice.mode] }],
		}
	}
	const feedback = choice.feedback.trim()
	if (!feedback) return undefined
	return {
		kind: 'answer',
		answers: [{ questionId: card.revision, selectedOptionIds: [], freeText: feedback }],
	}
}
