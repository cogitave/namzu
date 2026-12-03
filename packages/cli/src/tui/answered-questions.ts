/**
 * What a finished `ask_user_question` call leaves in the transcript.
 *
 * The model reads the tool's result text; the person gets the same facts as a
 * short block, one row per question: `· question → answer`. Read from the
 * result text so a resumed conversation draws it the same way as a live one.
 * Text this does not recognise is not drawn here, and the call keeps its
 * ordinary rows.
 */

export type QuestionOutcome =
	| { readonly kind: 'answered'; readonly lines: readonly string[] }
	| { readonly kind: 'discussed'; readonly lines: readonly string[] }

/** `User answered "q": "A", "B"` or `User answered "q" in their own words: "t"`, then an optional note line. */
const SINGLE = /^User answered "(.*?)"(?: in their own words)?: (.*)$/u
const BATCH_HEAD = /^The user answered \d+ of \d+ questions:$/u
const NOTE = /^Additional note from the user: "(.*)"$/u
const DISCUSS =
	/^The user did not answer and wants to talk (?:the question|these questions) over first\./u

/** `"a", "b"` as `a, b`. Labels are not escaped, so the items are split where `", "` stands. */
function plainAnswer(text: string): string {
	return text.replace(/^"/u, '').replace(/"$/u, '').split('", "').join(', ')
}

export function questionOutcome(output: string | undefined): QuestionOutcome | undefined {
	if (output === undefined) return undefined
	const lines = output.split('\n')
	const first = lines[0] ?? ''
	if (DISCUSS.test(first)) {
		const open = lines
			.slice(lines.indexOf('Questions left open:') + 1)
			.filter((line) => line.startsWith('- '))
			.map((line) => `· ${line.slice(2)}`)
		return { kind: 'discussed', lines: open }
	}
	const single = SINGLE.exec(first)
	if (single) {
		const question = single[1] ?? ''
		let answer = plainAnswer(single[2] ?? '')
		const note = NOTE.exec(lines[1] ?? '')
		if (note) answer = `${answer}, ${note[1]}`
		return { kind: 'answered', lines: [`· ${question} → ${answer}`] }
	}
	if (BATCH_HEAD.test(first)) {
		const rows: string[] = []
		for (const line of lines.slice(1)) {
			if (line.startsWith('What the picked options mean:')) break
			const answered = /^(.*?): ("(?:.*)")(?: \(note: "(.*)"\))?$/u.exec(line)
			const own = /^(.*?) \(own words\): "(.*)"$/u.exec(line)
			if (own) rows.push(`· ${own[1]} → ${own[2]}`)
			else if (answered && !/: not answered, assume nothing$/u.test(line)) {
				const note = answered[3] ? `, ${answered[3]}` : ''
				rows.push(`· ${answered[1]} → ${plainAnswer(answered[2] ?? '')}${note}`)
			}
		}
		return rows.length > 0 ? { kind: 'answered', lines: rows } : undefined
	}
	return undefined
}
