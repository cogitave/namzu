/**
 * The plan approval box: the plan the model wrote, and the way out of plan mode.
 *
 * Shaped like the permission box beside it — a titled box, the thing itself in
 * a fixed-height pager, one question, a numbered choice with a cursor — and
 * quiet in the same way: the plan mode's own colour for the frame, plain text
 * for the plan, no fills. It owns its keys while it is up and App steps aside,
 * as it does for the skill-save box.
 *
 * Keys: ↑/↓ or a digit picks a row, Enter takes it, PgUp/PgDn page the plan, Esc
 * keeps planning without a word, Ctrl+C stops the reply. The keep-planning row is a text
 * row: type what to change and press Enter, and the words go back to the model.
 * Shift+Tab approves the first row with whatever is typed. Approving waits out the settle window
 * every consent screen waits out,
 * so a key already in flight cannot approve a plan its owner has not read;
 * refusing never waits.
 */

import { Box, Text, useInput } from 'ink'
import { Fragment, useMemo, useRef, useState } from 'react'

import { permissionModeLabel } from '../permissions/mode.js'
import {
	KEEP_PLANNING_PLACEHOLDER,
	type PlanApprovalAnswer,
	type PlanApprovalRequest,
	planApprovalRows,
} from '../plan/approval.js'
import { approvalIsDeliberate } from './consent-timing.js'
import { isSessionPlanPath } from './display-path.js'
import { markdownRows } from './fullscreen/markdown-rows.js'
import { boxedHintWidth, fitHints } from './key-hints.js'
import { displayWidth } from './markdown-wrap.js'
import { scriptText, terminalDisplayText } from './terminal-display.js'
import { theme } from './theme.js'

export interface PlanApprovalOverlayProps {
	readonly request: PlanApprovalRequest
	readonly columns?: number
	readonly rows?: number
	readonly onAnswer: (answer: PlanApprovalAnswer) => void
	/** Ctrl+C: stop the reply this plan belongs to. */
	readonly onInterrupt?: () => void
	/** The clock the settle window reads; tests pass their own. */
	readonly now?: () => number
}

/** Two borders, the plan paging line, the question and the key hints. */
const FIXED_ROWS = 5
/** The title, top margin and two blank rows in the full layout. */
const SPACING_ROWS = 4
/** The path line under the title, shown only for a plan that is not in the session's own folder. */
const PATH_ROWS = 1
/** Terminal rows reserved outside the card for the conversation and cursor. */
const ABOVE_ROWS = 4

function planApprovalLayout(terminalRows: number, showsPath: boolean, answers: number) {
	const contentRows = terminalRows - ABOVE_ROWS - FIXED_ROWS - (showsPath ? PATH_ROWS : 0)
	const spacious = contentRows >= answers + SPACING_ROWS + 1
	const remaining = contentRows - (spacious ? SPACING_ROWS : 0)
	const pageRows = Math.max(1, Math.min(30, remaining - answers))
	const choiceCount = Math.max(1, Math.min(answers, remaining - pageRows))
	return { spacious, pageRows, choiceCount }
}

export function PlanApprovalOverlay({
	request,
	columns,
	rows: terminalRows = 24,
	onAnswer,
	onInterrupt,
	now = Date.now,
}: PlanApprovalOverlayProps) {
	const [choosingMode, setChoosingMode] = useState(false)
	const choices = choosingMode
		? planApprovalRows(false, request.autoAvailable)
				.filter((row) => row.mode)
				.concat(
					request.newSessionBypassAvailable
						? [{ id: 'approve-auto', label: permissionModeLabel('bypass'), mode: 'bypass' }]
						: [],
				)
		: planApprovalRows(request.bypassAvailable, request.autoAvailable, request.newSessionAvailable)
	const textRow = choices.findIndex((row) => row.id === 'keep-planning')
	const [cursor, setCursor] = useState(0)
	const [text, setText] = useState('')
	const [offset, setOffset] = useState(0)
	const shownAt = useRef(now())

	const showsPath = !isSessionPlanPath(request.planPath)
	const { spacious, pageRows, choiceCount } = planApprovalLayout(
		terminalRows,
		showsPath,
		choices.length,
	)
	const firstChoice = Math.max(0, cursor - choiceCount + 1)
	const choicesScroll = choiceCount < choices.length
	const question = choicesScroll
		? choosingMode
			? 'New session permissions'
			: 'Start this plan?'
		: choosingMode
			? 'Permissions for the new session'
			: 'Do you want to start on this plan?'
	// The plan as the transcript draws it, laid out to the width the box has
	// (border 2, padding 2, indent 2); the pager counts these rows, not the lines
	// of the source, so a table or a wrapped bullet is paged by what is on screen.
	const textWidth = Math.max(1, (columns ?? 80) - 6)
	const planRows = useMemo(
		() => markdownRows(request.plan.trimEnd(), textWidth, theme.text.primary),
		[request.plan, textWidth],
	)
	const maxOffset = Math.max(0, planRows.length - pageRows)
	const top = Math.min(offset, maxOffset)
	const visible = planRows.slice(top, top + pageRows)
	const paged = planRows.length > pageRows

	const feedback = text.trim()
	const approve = (index: number, withText: boolean): void => {
		if (!approvalIsDeliberate(shownAt.current, now())) return
		const row = choices[index]
		if (row?.id === 'new-session') {
			setChoosingMode(true)
			setCursor(0)
			return
		}
		if (!row?.mode) return
		if (choosingMode) {
			onAnswer({ kind: 'new-session', mode: row.mode })
			return
		}
		onAnswer({
			kind: 'approve',
			mode: row.mode,
			...(withText && feedback ? { feedback } : {}),
		})
	}

	useInput((input, key) => {
		if (key.ctrl && input === 'c') {
			onInterrupt?.()
			return
		}
		if (key.escape) {
			if (choosingMode) {
				setChoosingMode(false)
				setCursor(0)
				return
			}
			onAnswer({ kind: 'keep-planning' })
			return
		}
		if (key.shift && key.tab) {
			if (!choosingMode) approve(0, true)
			return
		}
		if (key.pageUp) {
			setOffset(Math.max(0, top - pageRows))
			return
		}
		if (key.pageDown) {
			setOffset(Math.min(maxOffset, top + pageRows))
			return
		}
		if (key.upArrow) {
			setCursor((value) => Math.max(0, value - 1))
			return
		}
		if (key.downArrow || key.tab) {
			setCursor((value) => Math.min(choices.length - 1, value + 1))
			return
		}
		if (key.return) {
			if (cursor === textRow) {
				// An empty row is not an answer: "keep planning" says what to change.
				if (feedback) onAnswer({ kind: 'keep-planning', feedback })
				return
			}
			approve(cursor, false)
			return
		}
		if (cursor === textRow) {
			if (key.backspace || key.delete) {
				setText((value) => [...value].slice(0, -1).join(''))
				return
			}
			if (key.ctrl && input === 'u') {
				setText('')
				return
			}
			if (key.ctrl && input === 'w') {
				setText((value) => value.replace(/\s*\S*$/u, ''))
				return
			}
		}
		if (key.ctrl || key.meta || input.length === 0) return
		// A digit on a row is a pick; on the text row it is text.
		if ((cursor !== textRow || choosingMode) && /^[1-9]$/.test(input)) {
			const index = Number(input) - 1
			if (index >= choices.length) return
			if (index === textRow) setCursor(textRow)
			else approve(index, false)
			return
		}
		if (choosingMode) return
		// Typing starts the feedback, wherever the cursor was.
		setCursor(textRow)
		setText((value) => value + input.replace(/[\r\n]+/g, ' '))
	})

	const hintWidth = boxedHintWidth(columns)
	return (
		<Box
			flexDirection="column"
			borderStyle="round"
			borderColor={theme.accent.plan}
			paddingX={1}
			marginTop={spacious ? 1 : 0}
			flexShrink={0}
		>
			{spacious ? (
				<Text color={theme.accent.plan} bold wrap="truncate-end">
					Plan ready for review
				</Text>
			) : null}
			{showsPath ? (
				<Text color={theme.text.secondary} wrap="truncate-start">
					{terminalDisplayText(request.planPath)}
				</Text>
			) : null}
			<Box flexDirection="column" paddingLeft={2} paddingTop={spacious ? 1 : 0}>
				{visible.map((row, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: the rows of a page have no identity of their own
					<Box key={top + index} width="100%" flexShrink={0}>
						<Text color={theme.text.primary} wrap="truncate-end">
							{row.spans.length === 0
								? ' '
								: row.spans.map((span, at) => (
										// biome-ignore lint/suspicious/noArrayIndexKey: the spans of a row have no identity of their own
										<Fragment key={at}>
											<Text
												{...(span.color ? { color: span.color } : {})}
												{...(span.bold ? { bold: true } : {})}
												{...(span.italic ? { italic: true } : {})}
												{...(span.underline ? { underline: true } : {})}
											>
												{span.text}
											</Text>
										</Fragment>
									))}
						</Text>
					</Box>
				))}
			</Box>
			{paged ? (
				<Text color={theme.text.muted} wrap="truncate-end">
					rows {top + 1}-{Math.min(planRows.length, top + pageRows)}/{planRows.length} · PgUp/PgDn
					page
				</Text>
			) : null}
			<Box flexDirection="column" paddingTop={spacious ? 1 : 0}>
				<Text color={theme.text.primary} bold wrap="truncate-end">
					{question}
					{choicesScroll
						? ` · ${firstChoice + 1}-${firstChoice + choiceCount}/${choices.length}`
						: ''}
				</Text>
				{choices.slice(firstChoice, firstChoice + choiceCount).map((row, visibleIndex) => {
					const index = firstChoice + visibleIndex
					const selected = index === cursor
					const color = selected ? theme.accent.user : theme.text.secondary
					const label = `${selected ? '❯ ' : '  '}${index + 1}. ${choosingMode && row.mode ? permissionModeLabel(row.mode) : row.label}`
					if (index !== textRow) {
						return (
							<Text key={row.id} color={color} wrap="truncate-end">
								{label}
							</Text>
						)
					}
					const prefix = text || selected ? `${label}: ` : label
					const feedbackWidth = Math.max(
						1,
						hintWidth - displayWidth([{ text: prefix }]) - (selected ? 1 : 0),
					)
					return (
						<Text key={row.id} color={color} wrap="truncate-end">
							{prefix}
							{text ? (
								<Text color={theme.text.primary}>
									{scriptText(text, { maxCells: feedbackWidth })}
								</Text>
							) : selected ? (
								<Text color={theme.text.muted}>
									{scriptText(KEEP_PLANNING_PLACEHOLDER, { maxCells: feedbackWidth })}
								</Text>
							) : null}
							{selected ? <Text inverse> </Text> : null}
						</Text>
					)
				})}
			</Box>
			<Text color={theme.text.muted} wrap="truncate-end">
				{fitHints(
					[
						{ text: '↑↓ select', rank: 5 },
						{ text: 'enter confirm', rank: 5 },
						{ text: 'esc cancel', rank: 5 },
						...(!choosingMode
							? [
									{
										text: 'shift+tab approve with note',
										short: 'shift+tab',
										rank: 2,
									},
								]
							: []),
						{ text: 'ctrl+c stop', rank: 4 },
					],
					hintWidth,
				)}
			</Text>
		</Box>
	)
}
