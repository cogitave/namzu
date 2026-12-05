import type { ForegroundApprover } from '@namzu/computer-use'
import type { BrowserWindowAnswer, BrowserWindowQuestion } from '@namzu/sdk'
import type { QuestionFn } from './agent.js'

/**
 * The one question computer use asks: an application needs the screen for a
 * moment while the person is using it. It goes through the turn's question
 * card, so a run with nobody to answer (exec, scheduled) gets `unavailable`
 * and waits for a still moment instead.
 */
/** The id every screen question carries, so a host can tell it from any other question. */
export const SCREEN_QUESTION_PREFIX = 'screen-'
const NO_APP = 'An application'

const screenQuestionText = (name: string): string => `Let ${name} use the screen for a moment?`

/**
 * The application a screen question is about, or `undefined` when the question is some other one.
 * A host that draws its own card for it (Desktop) reads the name here rather than parsing text.
 */
export function screenQuestionApp(question: {
	readonly questionId: string
	readonly question: string
}): string | undefined {
	if (!question.questionId.startsWith(SCREEN_QUESTION_PREFIX)) return undefined
	const match = /^Let (.+) use the screen for a moment\?$/s.exec(question.question)
	return match?.[1]
}

/**
 * What the model reads when a run that nobody can answer needs the person's yes to use the screen.
 * Plain on purpose: it says why, that nothing was sent, and where the yes can be given.
 */
export const SCREEN_NEEDS_PERSON =
	'This needs a person to allow it, and nobody can be asked in this run, so the screen was not used and nothing was sent. Do not try again in this run. Tell the user to run this in the terminal app (`namzu`), where they can answer, or to leave the keyboard and mouse alone while it runs.'

export function screenApprover(
	currentAsk: () => QuestionFn | undefined,
	/**
	 * True for a host that has nobody to ask for the whole run (exec, a scheduled run, drain): the
	 * answer is then a refusal at once, never a wait for a still moment.
	 */
	unattended: () => boolean = () => false,
): ForegroundApprover {
	return async (subject, signal) => {
		if (unattended()) return { kind: 'refused', reason: SCREEN_NEEDS_PERSON }
		const ask = currentAsk()
		if (!ask) return 'unavailable'
		const name = subject.app.trim().length > 0 ? subject.app : NO_APP
		const answer = await ask(
			{
				questionId: `${SCREEN_QUESTION_PREFIX}${subject.exe ?? subject.app}`,
				question: screenQuestionText(name),
				header: 'Screen needed',
				options: [
					{
						id: 'allow',
						label: 'Yes, this session',
						description:
							'It cannot be done in the background. Your window and pointer are put back afterwards, and Escape stops it.',
					},
					{ id: 'deny', label: 'Not now' },
				],
				multiSelect: false,
				allowFreeText: false,
			},
			signal,
		)
		if (answer.kind === 'answer')
			return answer.selectedOptionIds.includes('allow') ? 'allow' : 'deny'
		return answer.kind === 'abort' ? 'deny' : 'unavailable'
	}
}

/** The id every browser-window question carries, so a host can tell it from any other question. */
export const BROWSER_WINDOW_QUESTION_PREFIX = 'browser-window-'

const browserWindowQuestionText = (name: string): string =>
	`Let Namzu click and type in ${name} in this conversation?`

/**
 * The browser a browser-window question is about, or `undefined` when the question is some other
 * one. A host that draws its own card for it (Desktop) reads the name here rather than parsing text.
 */
export function browserWindowQuestionApp(question: {
	readonly questionId: string
	readonly question: string
}): string | undefined {
	if (!question.questionId.startsWith(BROWSER_WINDOW_QUESTION_PREFIX)) return undefined
	const match = /^Let .+? click and type in (.+) in this conversation\?$/s.exec(question.question)
	return match?.[1]
}

/**
 * The question computer use asks before it acts in a person's own browser window: may Namzu click
 * and type there for this conversation. It goes through the turn's question card, so a run with
 * nobody to answer (exec, scheduled) gets `unavailable` and the window stays look-only. Only an
 * answer of `allow` grants; a skipped question, an abort or any other reply does not.
 */
export function browserWindowApprover(
	currentAsk: () => QuestionFn | undefined,
): (question: BrowserWindowQuestion, signal?: AbortSignal) => Promise<BrowserWindowAnswer> {
	return async (subject, signal) => {
		const ask = currentAsk()
		if (!ask) return 'unavailable'
		const answer = await ask(
			{
				questionId: `${BROWSER_WINDOW_QUESTION_PREFIX}${subject.app}${subject.windowId ? `-${subject.windowId}` : ''}`,
				question: browserWindowQuestionText(
					subject.windowId ? `${subject.name} window ${subject.windowId}` : subject.name,
				),
				header: 'Browser window',
				options: [
					{
						id: 'allow',
						label: 'Allow for this conversation',
						description:
							'Namzu can click, type and scroll in this window for this conversation. It is told to ask before it sends, deletes, pays or changes admin settings, and it does not type into a password field.',
					},
					{ id: 'deny', label: 'Not now' },
				],
				multiSelect: false,
				allowFreeText: false,
			},
			signal,
		)
		if (answer.kind === 'answer')
			return answer.selectedOptionIds.includes('allow') ? 'allow' : 'deny'
		return answer.kind === 'abort' ? 'deny' : 'unavailable'
	}
}
