/**
 * Shared wire handling for decision drivers that speak the "System One"
 * request shape: a POST of `{ state, questions: { q: <question> } }` whose
 * response carries `{ answers: { q: <answer> } }`. Azure AI Foundry's
 * `microsoft/v1/systemone` endpoint and OpenRouter-style `/decisions`
 * servers both answer in this shape; a driver supplies the URL, the headers
 * and (optionally) a `model` field, and reuses the parsing here.
 */

import {
	type ChoiceDecision,
	DecisionError,
	type ScoreDecision,
	type YesNoDecision,
} from '../contract.js'

export function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function isProbability(value: unknown): value is number {
	return typeof value === 'number' && value >= 0 && value <= 1
}

function parseProbabilities(
	value: unknown,
	acceptsKey: (key: string) => boolean,
): Record<string, number> {
	if (value === undefined) return {}
	if (!isRecord(value)) throw new DecisionError('Invalid decision probability distribution')
	return Object.fromEntries(
		Object.entries(value).map(([key, probability]) => {
			if (!acceptsKey(key) || !isProbability(probability)) {
				throw new DecisionError('Invalid decision probability distribution')
			}
			return [key, probability]
		}),
	)
}

export type Question = Record<string, unknown>

export interface DecisionPost {
	/** Fully-qualified URL to POST to. */
	url: string
	/** Request headers, including any Authorization. */
	headers: Record<string, string>
	/** The request body, already carrying `state` + `questions`. */
	body: Record<string, unknown>
	fetch: typeof fetch
	signal?: AbortSignal
}

/**
 * POST one question and return the answer object (`answers.q`), or throw a
 * {@link DecisionError} carrying the service's status and code on a non-2xx.
 */
export async function postDecision(post: DecisionPost): Promise<unknown> {
	const res = await post.fetch(post.url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...post.headers },
		body: JSON.stringify(post.body),
		signal: post.signal,
	})
	let json: unknown
	try {
		json = await res.json()
	} catch {
		json = undefined
	}
	if (!res.ok) {
		const err = isRecord(json) && isRecord(json.error) ? json.error : {}
		// A validator may answer with its issue list as the whole body instead of an `error` object.
		const issueBody = Array.isArray(json) || (isRecord(json) && Array.isArray(json.issues))
		throw new DecisionError(
			typeof err.message === 'string'
				? err.message
				: issueBody
					? JSON.stringify(json)
					: `Decision request failed (${res.status})`,
			res.status,
			typeof err.code === 'string' ? err.code : undefined,
		)
	}
	const answers = isRecord(json) ? json.answers : undefined
	return isRecord(answers) ? answers.q : undefined
}

/** A yes/no question; `criteria` (what makes the answer yes) is added only when given. */
export function yesnoQuestion(instructions: string, criteria?: string): Question {
	return {
		type: 'noul',
		instructions,
		...(criteria !== undefined && criteria.length > 0 ? { criteria } : {}),
	}
}

/** The forms a yes/no question's `criteria` can take on the wire, in the order they are tried. */
export type YesNoCriteriaForm = 'object' | 'folded'

/**
 * Whether a service was found to refuse the published object for a yes/no `criteria`, per address
 * and model, for the life of the process (memory only). Only the fallback is stored, so a service
 * that takes the object is never touched.
 */
const rememberedForms = new Map<string, YesNoCriteriaForm>()

/** Test seam: forget what was learnt about services. */
export function forgetCriteriaForms(): void {
	rememberedForms.clear()
}

/**
 * A yes/no question in one of the criteria forms:
 * - `object`: `criteria` is `{ true: <sentence> }`, the object the services' published references
 *   describe (its `true` and `false` keys are each optional). The normal form;
 * - `folded`: no `criteria` field at all, the sentence appended to `instructions` under a label
 *   that keeps it reading as the definition of yes.
 */
export function yesnoQuestionAs(
	form: YesNoCriteriaForm,
	instructions: string,
	criteria: string,
): Question {
	if (form === 'object') return { type: 'noul', instructions, criteria: { true: criteria } }
	return { type: 'noul', instructions: `${instructions}\n\nThe answer is yes when: ${criteria}` }
}

export interface SchemaIssue {
	path: string[]
	message: string
}

/** The issue list a validator put in an error message or body, or none when the text is not one. */
export function schemaIssues(text: string): SchemaIssue[] {
	const trimmed = text.trim()
	if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return []
	let parsed: unknown
	try {
		parsed = JSON.parse(trimmed)
	} catch {
		return []
	}
	const list = Array.isArray(parsed)
		? parsed
		: isRecord(parsed) && Array.isArray(parsed.issues)
			? parsed.issues
			: []
	const out: SchemaIssue[] = []
	for (const item of list) {
		if (!isRecord(item) || !Array.isArray(item.path) || typeof item.message !== 'string') continue
		out.push({ path: item.path.map(String), message: item.message })
	}
	return out
}

/** A validator's issue list as one line (`questions.q.criteria: <message>`); other text comes back unchanged. */
export function readableServiceText(text: string): string {
	const issues = schemaIssues(text)
	if (issues.length === 0) return text
	return issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
}

/**
 * True when a 400 names one of the question's fields as what it refused. A body that parses as a
 * validator's issue list is judged by the issue paths alone; the wording pattern is only for
 * bodies that are not an issue list.
 */
export function refusesQuestionField(error: unknown, fields: readonly string[]): boolean {
	if (!(error instanceof DecisionError) || error.status !== 400) return false
	const issues = schemaIssues(error.message)
	if (issues.length > 0) {
		return issues.some((i) => i.path.some((part) => fields.includes(part)))
	}
	const named = fields.join('|')
	return new RegExp(
		`(missing|null|required).*(${named})|(${named}).*(missing|null|required)`,
		'i',
	).test(error.message)
}

/**
 * Post a yes/no question. With `criteria`, it goes as the published object (`{ true: <sentence> }`);
 * a service that answers 400 naming `criteria` is asked once more with the sentence folded into
 * `instructions`, and that is remembered for this address and model for the life of the process.
 * Any other failure, and a refusal of the folded form, is thrown as is.
 */
export async function postYesNo(opts: {
	post: (question: Question) => Promise<unknown>
	instructions: string
	criteria?: string
	/** Names the service and model the learnt form belongs to. */
	memoryKey: string
}): Promise<unknown> {
	const criteria = opts.criteria
	if (criteria === undefined || criteria.length === 0) {
		return opts.post(yesnoQuestion(opts.instructions))
	}
	if (rememberedForms.get(opts.memoryKey) === 'folded') {
		return opts.post(yesnoQuestionAs('folded', opts.instructions, criteria))
	}
	try {
		return await opts.post(yesnoQuestionAs('object', opts.instructions, criteria))
	} catch (error) {
		if (!refusesQuestionField(error, ['criteria'])) throw error
	}
	const answer = await opts.post(yesnoQuestionAs('folded', opts.instructions, criteria))
	rememberedForms.set(opts.memoryKey, 'folded')
	return answer
}

/**
 * A choice question: the options are the keys of `criteria` (2 to 255 of them), each with a
 * description or `null` for a bare label. Verified against the live service.
 */
export function choiceQuestion(instructions: string, options: readonly string[]): Question {
	return {
		type: 'choice',
		instructions,
		criteria: Object.fromEntries(options.map((option) => [option, null])),
	}
}

/** A score question: `criteria` is the ordered scale, lowest first (2 to 10 levels). Verified against the live service. */
export function scoreQuestion(instructions: string, levels: readonly string[]): Question {
	return { type: 'score', instructions, criteria: [...levels] }
}

export function parseYesNo(answer: unknown): YesNoDecision {
	const noul = isRecord(answer) ? answer.noul : undefined
	if (!isProbability(noul)) {
		throw new DecisionError('Decision response carried no valid "noul" probability')
	}
	return { p: noul }
}

/** A choice answer is `{ choice, probabilities, confidence }`; the most probable option stands in if `choice` is absent. */
export function parseChoice<const T extends string>(
	answer: unknown,
	options: readonly T[],
): ChoiceDecision<T> {
	const body = isRecord(answer) ? answer : {}
	const offered = new Set<string>(options)
	const probabilities = parseProbabilities(body.probabilities, (key) => offered.has(key))
	let option: unknown = body.choice
	if (option === undefined) {
		option = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0]?.[0]
	}
	if (typeof option !== 'string' || !offered.has(option)) {
		throw new DecisionError('Decision response did not choose an offered option')
	}
	return {
		option: option as T,
		probabilities: probabilities as Record<T, number>,
		...(typeof body.confidence === 'number' ? { confidence: body.confidence } : {}),
	}
}

/**
 * A score answer is `{ score, probabilities, legend, confidence }`: `score` is the
 * probability-weighted average of the level indices (so it can fall between levels),
 * `probabilities` is keyed by index. `level` is the most probable level.
 */
export function parseScore(answer: unknown, levelCount: number): ScoreDecision {
	const body = isRecord(answer) ? answer : {}
	const score = body.score
	if (
		score !== undefined &&
		!(typeof score === 'number' && score >= 0 && score <= levelCount - 1)
	) {
		throw new DecisionError('Decision response score was outside the offered scale')
	}
	const keyed = parseProbabilities(body.probabilities, (key) => {
		const index = Number(key)
		return String(index) === key && Number.isInteger(index) && index >= 0 && index < levelCount
	})
	const size = Object.keys(keyed).reduce((n, k) => Math.max(n, Number(k) + 1), 0)
	const probabilities = Array.from({ length: size }, (_, i) => keyed[String(i)] ?? 0)
	let level = 0
	probabilities.forEach((p, i) => {
		if (p > (probabilities[level] ?? 0)) level = i
	})
	if (probabilities.length === 0 && typeof body.score !== 'number') {
		throw new DecisionError('Decision response carried no "score" answer')
	}
	return {
		level: probabilities.length > 0 ? level : Math.round(body.score as number),
		probabilities,
		...(typeof body.score === 'number' ? { score: body.score } : {}),
		...(typeof body.confidence === 'number' ? { confidence: body.confidence } : {}),
	}
}
