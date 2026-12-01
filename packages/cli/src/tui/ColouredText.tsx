import { Text } from 'ink'

import { sgrSpans } from './sgr-colour.js'

/**
 * One line of command output drawn with the colour it was printed in. A line
 * with no colour is the plain text it always was; `color` is the tone of the
 * row, which a coloured stretch overrides and the rest keeps.
 */
export function ColouredText({
	text,
	color,
	wrap,
}: {
	readonly text: string
	readonly color: string
	readonly wrap?: 'wrap' | 'truncate-end'
}) {
	if (!text.includes('\u001b')) {
		return (
			<Text color={color} {...(wrap ? { wrap } : {})}>
				{text}
			</Text>
		)
	}
	return (
		<Text color={color} {...(wrap ? { wrap } : {})}>
			{sgrSpans(text).map((span, index) => (
				<Text
					// biome-ignore lint/suspicious/noArrayIndexKey: spans are positional and hold no state.
					key={index}
					{...(span.style.fg ? { color: span.style.fg } : {})}
					{...(span.style.bg ? { backgroundColor: span.style.bg } : {})}
					{...(span.style.bold ? { bold: true } : {})}
					{...(span.style.dim ? { dimColor: true } : {})}
					{...(span.style.italic ? { italic: true } : {})}
					{...(span.style.strike ? { strikethrough: true } : {})}
					{...(span.style.inverse ? { inverse: true } : {})}
				>
					{span.text}
				</Text>
			))}
		</Text>
	)
}
