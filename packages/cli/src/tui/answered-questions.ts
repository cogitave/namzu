/**
 * What a finished `ask_user_question` call leaves in the transcript.
 *
 * The model reads the tool's result text; the person gets the same facts as a
 * short block, one row per question: `· question → answer`. A question the person set aside to talk over reads `· question (option / option)`. Read from the
 * result text so a resumed conversation draws it the same way as a live one.
 * Text this does not recognise is not drawn here, and the call keeps its
 * ordinary rows.
 */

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
function batchRows(lines: readonly string[]): string[] {
	const logical: string[] = []
	for (const line of lines) {
		if (line.startsWith(MEANS)) break
		if (ROW_START.test(line) || logical.length === 0) logical.push(line)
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

export function questionOutcome(output: string | undefined): QuestionOutcome | undefined {
	if (output === undefined) return undefined
	const lines = output.split('\n')
	const first = lines[0] ?? ''
	if (DISCUSS.test(first)) return { kind: 'discussed', lines: discussedRows(output) }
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
		const rows = batchRows(lines.slice(1))
		return rows.length > 0 ? { kind: 'answered', lines: rows } : undefined
	}
	return undefined
}
