import { useContext, useId, useState } from 'react'
import {
	ActivityActionsContext,
	BackgroundJobsContext,
	BackgroundWorkContext,
} from './activity-actions.js'
import { CopyButton } from './copy-button.js'
import { SavedToolOutputPane } from './saved-tool-output.js'
import {
	type ShellCellData,
	type ShellOutputWindow,
	liveShellRows,
	shellCellRows,
	shellOutputClipped,
} from './shell-cell.js'
import { useOutputFollow } from './task-output.js'
import { OutputText } from './tool-output-view.js'
import { plainTerminalText } from './tool-output.js'
import { Button } from './ui/button.js'
import './shell-cell.css'

/** A finished command's output under its row: first lines, errors in the error colour, how it ended once. */
export function ShellCell({
	cell,
	output,
	initiallyExpanded = false,
	turnId,
	callId,
}: {
	cell: ShellCellData
	output?: ShellOutputWindow
	initiallyExpanded?: boolean
	turnId?: string
	callId?: string
}) {
	const [expanded, setExpanded] = useState(initiallyExpanded)
	const [saved, setSaved] = useState(false)
	const read = useContext(ActivityActionsContext)?.readSavedOutput
	const scroll = useOutputFollow(output?.sequence, output !== undefined)

	const id = useId()
	const openBackground = useContext(BackgroundWorkContext)
	const jobs = useContext(BackgroundJobsContext)
	const job = cell.jobId && jobs?.known ? jobs.jobs.find((row) => row.id === cell.jobId) : undefined
	const rows = output ? liveShellRows(output) : shellCellRows(cell, expanded, job)
	const canFold = !output && (rows.hidden > 0 || expanded)
	const clipped = shellOutputClipped(cell)
	const visible = rows.lines
		.filter((line) => line.tone !== 'gap')
		.map((line) => plainTerminalText(line.text))
		.join('\n')
	const error =
		rows.lines
			.filter((line) => line.tone === 'err')
			.map((line) => plainTerminalText(line.text))
			.join('\n') || cell.status
	const canRead = !output && clipped && read && turnId && callId
	return (
		<div className="shell-cell" data-shell-cell data-failed={cell.failed || undefined}>
			{rows.lines.length > 0 && (
				<pre
					className="shell-cell-output"
					id={id}
					{...scroll}
					aria-label="Command output"
					// biome-ignore lint/a11y/noNoninteractiveTabindex: the output can be scrolled by keyboard
					tabIndex={0}
				>
					{rows.lines.map((line, index) => (
						<span
							// biome-ignore lint/suspicious/noArrayIndexKey: lines are positional and never reordered
							key={index}
							className={`shell-cell-line shell-cell-${line.tone}`}
						>
							{line.tone === 'gap' ? line.text : <OutputText text={line.text} />}
							{'\n'}
						</span>
					))}
				</pre>
			)}
			<p className="shell-cell-foot">
				{rows.note && (
					<span className={`shell-cell-note shell-cell-${rows.noteTone ?? 'dim'}`}>
						{rows.note}
					</span>
				)}
				{rows.extraNote && <span className="shell-cell-note shell-cell-dim">{rows.extraNote}</span>}
				{canFold && (
					<button
						type="button"
						className="shell-cell-more"
						aria-expanded={expanded}
						aria-controls={id}
						onClick={() => setExpanded(!expanded)}
					>
						{expanded
							? 'Show less'
							: `+${rows.hidden.toLocaleString('en')} ${rows.hidden === 1 ? 'line' : 'lines'}`}
					</button>
				)}
				{canRead && (
					<Button variant="ghost-muted" size="xs" onClick={() => setSaved(true)}>
						Open saved output
					</Button>
				)}
				{cell.command && (
					<CopyButton className="tool-copy-action" label="Copy command" text={cell.command} />
				)}
				{visible && (
					<CopyButton
						className="tool-copy-action"
						label="Copy output"
						description={clipped || rows.hidden > 0 || output ? 'Copy visible output' : undefined}
						text={visible}
					/>
				)}
				{cell.failed && error && (
					<CopyButton className="tool-copy-action" label="Copy error" text={error} />
				)}
				{cell.background && openBackground && (
					<Button
						variant="ghost-muted"
						size="xs"
						onClick={() => openBackground(cell.jobId ? { id: cell.jobId } : undefined)}
					>
						See it
					</Button>
				)}
			</p>
			{canRead && saved && (
				<SavedToolOutputPane
					read={(offset) => read(turnId, callId, offset)}
					close={() => setSaved(false)}
				/>
			)}
		</div>
	)
}
