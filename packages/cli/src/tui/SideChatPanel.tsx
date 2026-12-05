import { Box, Text, useInput } from 'ink'
import { useState } from 'react'

import type { RecapTurn } from '../integrations/sessions/recap.js'
import type { SideChatState } from '../integrations/sessions/side-question.js'
import { Composer } from './Composer.js'
import { choiceDisplayWidth, truncateChoiceText, wrapChoiceText } from './terminal-choice-text.js'

const LABEL_COLUMNS = choiceDisplayWidth('Namzu ')

export function sideChatLines(messages: readonly RecapTurn[], columns: number): readonly string[] {
	return messages.flatMap(({ role, text }) => {
		const label = role === 'user' ? 'You' : 'Namzu'
		if (columns < LABEL_COLUMNS + 2) return wrapChoiceText(`${label} ${text}`, columns)
		return wrapChoiceText(text, columns - LABEL_COLUMNS).map((line, i) => {
			const prefix = i === 0 ? label : ''
			return prefix + ' '.repeat(LABEL_COLUMNS - choiceDisplayWidth(prefix)) + line
		})
	})
}

export function SideChatTranscript({
	lines,
	rows,
	offset,
}: {
	lines: readonly string[]
	rows: number
	offset: number
}) {
	const end = Math.max(Math.min(rows, lines.length), lines.length - offset)
	return (
		<Box flexDirection="column">
			{lines.slice(Math.max(0, end - rows), end).map((line, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: these are visual rows reused by position
				<Text key={index} wrap="truncate">
					{line}
				</Text>
			))}
		</Box>
	)
}

export function SideChatPanel({
	state,
	columns,
	rows,
	active,
	onSend,
	onClose,
}: {
	state: SideChatState
	columns: number
	rows: number
	active: boolean
	onSend: (text: string) => void
	onClose: () => void
}) {
	const lines = sideChatLines(state.messages, columns)
	const [offset, setOffset] = useState(0)
	const maxOffset = Math.max(0, lines.length - rows)
	useInput(
		(input, key) => {
			if (key.escape || (key.ctrl && input === 'c')) onClose()
			if (key.pageUp) setOffset((current) => Math.min(maxOffset, current + rows))
			if (key.pageDown) setOffset((current) => Math.max(0, Math.min(current, maxOffset) - rows))
		},
		{ isActive: active },
	)
	return (
		<Box width={columns} flexDirection="column">
			{active && (
				<>
					<Text bold>{truncateChoiceText('Temporary side chat · Esc to close', columns)}</Text>
					<SideChatTranscript lines={lines} rows={rows} offset={offset} />
					{state.pending && (
						<Text dimColor>{truncateChoiceText('Waiting for reply…', columns)}</Text>
					)}
					{state.failed && (
						<Text color="yellow">
							{truncateChoiceText('No reply. Try sending your message again.', columns)}
						</Text>
					)}
				</>
			)}
			<Composer
				plainText
				hidden={!active}
				disabled={state.pending}
				history={state.messages.filter(({ role }) => role === 'user').map(({ text }) => text)}
				placeholder="Message the side chat"
				onSubmit={(text) => {
					setOffset(0)
					onSend(text)
				}}
			/>
		</Box>
	)
}
