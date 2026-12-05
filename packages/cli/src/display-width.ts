import stringWidth from 'string-width'

/**
 * Terminal columns a string takes, the same answer `string-width` gives, without paying for it
 * when the text is plain.
 *
 * Almost every string the command line measures (help rows, usage errors) is Latin text and
 * punctuation: no escape sequence, no emoji, no wide character, no combining mark. Each of those
 * characters is one column wide and breaks from its neighbours, so the width is the length.
 * Anything else, including every ANSI colour sequence, goes to `string-width` unchanged.
 *
 * The set below is checked code point by code point against `string-width` in
 * `display-width.test.ts`: every member is one column wide and never joins its neighbours.
 * It is written as ranges, inclusive, so the test and the pattern read the same list.
 */
export const ONE_COLUMN_RANGES: ReadonlyArray<readonly [number, number]> = [
	[0x20, 0x7e], // printable ASCII
	[0xa0, 0xac], // Latin-1 punctuation and symbols, without the soft hyphen at 0xad
	[0xae, 0x2ff], // Latin letters, Turkish ones included, and spacing modifier letters
	[0x2010, 0x2027], // dashes, quotes, bullets, the ellipsis
	[0x2030, 0x205e], // per mille, primes, and the rest of general punctuation that is not a space or a mark
	[0x2190, 0x21ff], // arrows
	[0x2500, 0x25fc], // box drawing, block elements, geometric shapes up to the first wide one
]

const hex = (point: number): string => `\\u{${point.toString(16)}}`

const ONE_COLUMN_EACH = new RegExp(
	`^[${ONE_COLUMN_RANGES.map(([from, to]) => `${hex(from)}-${hex(to)}`).join('')}]*$`,
	'u',
)

export function displayWidth(text: string): number {
	return ONE_COLUMN_EACH.test(text) ? text.length : stringWidth(text)
}
