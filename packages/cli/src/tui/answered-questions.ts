/**
 * What a finished `ask_user_question` call leaves in the transcript.
 *
 * The model reads the tool's result text; the person gets the same facts as a
 * short block, one row per question: `· question → answer`. A question the
 * person set aside to talk over reads `· question (option / option)`.
 *
 * The rows are drawn from the typed facts the tool reports (`kind: 'questions'`),
 * which hold the questions, the picked labels and the person's own words as
 * written, live and from a saved conversation alike. The result text is read
 * only for a result saved before those facts existed, anchored on the
 * questions the call asked where the caller has them. Text this does not
 * recognise is not drawn here, and the call keeps its ordinary rows.
 */

import type { ToolFacts } from '@namzu/sdk'

export type QuestionFacts = Extract<ToolFacts, { readonly kind: 'questions' }>

/** What the call asked, to anchor the text fallback on known question text. */
export interface AskedQuestion {
	readonly question: string
	readonly header?: string
}

export type QuestionOutcome =
	| { readonly kind: 'answered'; readonly lines: readonly string[] }
	| { readonly kind: 'discussed'; readonly lines: readonly string[] }

const MEANS = 'What the picked options mean:'
/** `User answered "q": "A", "B"` (the line the labels are on), or `User answered "q" in their own words: "t"`. */
const SINGLE_PICKED = /^User answered "(.*?)": ("[^\n]*)$/u
const SINGLE_OWN = /^User answered "(.*?)" in their own words: "([\s\S]*)"$/u
const BATCH_HEAD = /^The user answered \d+ of \d+ questions:$/u
const NOTE_PREFIX = 'Additional note from the user: "'
const DISCUSS =
	/^The user doesn't want to answer yet: they want to talk (?:the question|these questions) over first\./u
const DISCUSS_ROW = /^- "([\s\S]*?)"(?:\n {2}Options: ([^\n]*))?\n {2}\(No answer provided\)$/u
/** A line that opens a batch row; anything else before the meanings block continues the row above it. */
const ROW_START = /^[^\n]*?(?:: "| \(own words\): "|: not answered, assume nothing$)/u

/**
 * `"a", "b"` as `a, b`. These are the labels the model wrote, not the person's words, and they are
 * not escaped, so the items are split where `", "` stands. The person's own text never goes through here.
 */
function pickedLabels(text: string): string {
	return text.replace(/^"/u, '').replace(/"$/u, '').split('", "').join(', ')
}

/** The rows of a talk-it-over: `· question (option / option)`, one per question left without an answer. */
function discussedRows(output: string): string[] {
	const at = output.indexOf('\n\nQuestions asked:\n')
	if (at < 0) return []
	const body = output.slice(at + '\n\nQuestions asked:\n'.length)
	const rows: string[] = []
	for (const block of body.split(/\n(?=- ")/u)) {
		const row = DISCUSS_ROW.exec(block)
		if (!row) continue
		rows.push(row[2] ? `· ${row[1]} (${row[2]})` : `· ${row[1]}`)
	}
	return rows
}

/** The batch rows, with a row's own text kept whole even where it runs over several lines. */
function batchRows(lines: readonly string[], asked: readonly AskedQuestion[]): string[] {
	// Where the call is known, a row opens only at a label it asked; otherwise by the shape of the line.
	const labels = asked.map((a) => a.header ?? a.question)
	const opensRow = (line: string): boolean =>
		labels.length > 0
			? labels.some(
					(label) =>
						line.startsWith(`${label}: "`) ||
						line.startsWith(`${label} (own words): "`) ||
						line === `${label}: not answered, assume nothing`,
				)
			: ROW_START.test(line)
	const logical: string[] = []
	for (const line of lines) {
		if (line.startsWith(MEANS)) break
		if (opensRow(line) || logical.length === 0) logical.push(line)
		else logical[logical.length - 1] += `\n${line}`
	}
	const rows: string[] = []
	for (const line of logical) {
		const own = /^(.*?) \(own words\): "([\s\S]*)"$/u.exec(line)
		if (own) {
			rows.push(`· ${own[1]} → ${own[2]}`)
			continue
		}
		if (/: not answered, assume nothing$/u.test(line)) continue
		const picked = /^(.*?): ("[^\n]*?")(?: \(note: "([\s\S]*)"\))?$/u.exec(line)
		if (picked) {
			const note = picked[3] ? `, ${picked[3]}` : ''
			rows.push(`· ${picked[1]} → ${pickedLabels(picked[2] ?? '')}${note}`)
		}
	}
	return rows
}

/** The block's rows from the tool's typed facts: the person's words exactly as given. */
export function questionOutcomeFromFacts(facts: QuestionFacts): QuestionOutcome {
	if (facts.outcome === 'discussed') {
		return {
			kind: 'discussed',
			lines: facts.questions.map((q) =>
				q.options && q.options.length > 0
					? `· ${q.question} (${q.options.join(' / ')})`
					: `· ${q.question}`,
			),
		}
	}
	const batch = facts.questions.length > 1
	const lines: string[] = []
	for (const q of facts.questions) {
		if (!q.answered) continue
		const picked = q.picked && q.picked.length > 0 ? q.picked.join(', ') : ''
		const typed = q.freeText ?? ''
		const answer = picked && typed ? `${picked}, ${typed}` : picked || typed
		lines.push(`· ${batch ? (q.header ?? q.question) : q.question} → ${answer}`)
	}
	return { kind: 'answered', lines }
}

/** The longest known question that `text` starts with, followed by `after`. */
function knownQuestion(
	text: string,
	asked: readonly AskedQuestion[],
	after: string,
): string | undefined {
	let best: string | undefined
	for (const { question } of asked) {
		if (
			text.startsWith(`${question}${after}`) &&
			(best === undefined || question.length > best.length)
		)
			best = question
	}
	return best
}

/** The single-question answer, with its question taken from the call when the call is known. */
function anchoredSingle(
	output: string,
	asked: readonly AskedQuestion[],
): QuestionOutcome | undefined {
	const head = 'User answered "'
	if (!output.startsWith(head) || asked.length === 0) return undefined
	const body = output.slice(head.length)
	const ownQ = knownQuestion(body, asked, '" in their own words: "')
	if (ownQ !== undefined) {
		const text = body.slice(ownQ.length + '" in their own words: "'.length)
		const end = text.indexOf('"\nWhat the picked options mean:')
		const words = end >= 0 ? text.slice(0, end) : text.endsWith('"') ? text.slice(0, -1) : undefined
		if (words !== undefined) return { kind: 'answered', lines: [`· ${ownQ} → ${words}`] }
	}
	const pickQ = knownQuestion(body, asked, '": "')
	if (pickQ === undefined) return undefined
	const rest = body.slice(pickQ.length + 3)
	const lines = rest.split('\n')
	let answer = pickedLabels(lines[0] ?? '')
	if (lines[1]?.startsWith(NOTE_PREFIX)) {
		const tail = lines.slice(1)
		const end = tail.findIndex((line) => line.startsWith(MEANS))
		const note = (end < 0 ? tail : tail.slice(0, end)).join('\n')
		if (note.endsWith('"')) answer = `${answer}, ${note.slice(NOTE_PREFIX.length, -1)}`
	}
	return { kind: 'answered', lines: [`· ${pickQ} → ${answer}`] }
}

export function questionOutcome(
	output: string | undefined,
	facts?: QuestionFacts,
	asked: readonly AskedQuestion[] = [],
): QuestionOutcome | undefined {
	if (facts) return questionOutcomeFromFacts(facts)
	if (output === undefined) return undefined
	const lines = output.split('\n')
	const first = lines[0] ?? ''
	if (DISCUSS.test(first)) return { kind: 'discussed', lines: discussedRows(output) }
	const anchored = anchoredSingle(output, asked)
	if (anchored) return anchored
	const own = SINGLE_OWN.exec(output)
	if (own) return { kind: 'answered', lines: [`· ${own[1]} → ${own[2]}`] }
	const single = SINGLE_PICKED.exec(first)
	if (single) {
		let answer = pickedLabels(single[2] ?? '')
		// The note is the person's own text and may run over several lines, up to the meanings block.
		if (lines[1]?.startsWith(NOTE_PREFIX)) {
			const rest = lines.slice(1)
			const end = rest.findIndex((line) => line.startsWith(MEANS))
			const note = (end < 0 ? rest : rest.slice(0, end)).join('\n')
			if (note.endsWith('"')) answer = `${answer}, ${note.slice(NOTE_PREFIX.length, -1)}`
		}
		return { kind: 'answered', lines: [`· ${single[1]} → ${answer}`] }
	}
	if (BATCH_HEAD.test(first)) {
		const rows = batchRows(lines.slice(1), asked)
		return rows.length > 0 ? { kind: 'answered', lines: rows } : undefined
	}
	return undefined
}
