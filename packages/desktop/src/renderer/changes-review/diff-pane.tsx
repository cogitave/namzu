import type { SelectedLineRange } from '@pierre/diffs'
import { MultiFileDiff } from '@pierre/diffs/react'
import { useContext, useMemo, useRef, useState } from 'react'
import { CUT_NOTE, formatLineCount } from '../changes-totals.js'
import { useCodePrefs } from '../code-prefs.js'
import { DIFF_VIEW_UNSAFE_CSS } from '../diff-theme.js'
import { LineFeedback, revealLine, useLineFeedback } from '../line-feedback.js'
import { lineReference, referenceRange } from '../line-reference.js'
import { gateNotice, richDiffVerdict } from './diff-gate.js'
import { type ReviewFile, unifiedDiff } from './model.js'

export type DiffBody =
	| { state: 'loading' }
	| { state: 'error'; message: string }
	| {
			state: 'ready'
			before: string | null
			after: string | null
			binary: boolean
			truncated: boolean
	  }

/** The patch text of a file: one block per edit when it was edited more than once. */
export function patchOf(file: ReviewFile, before: string, after: string): string {
	if (file.edits && file.edits.length > 1)
		return file.edits.map((edit) => unifiedDiff(file.path, edit.before, edit.after)).join('')
	return unifiedDiff(file.path, before, after, file.oldPath)
}

function PaneMessage({ children }: { children: string }) {
	return <p className="changes-message">{children}</p>
}

function SelectableDiff({
	path,
	oldPath,
	before,
	after,
	options,
	comparison,
	edit,
}: {
	path: string
	oldPath?: string
	before: string
	after: string
	options: NonNullable<Parameters<typeof MultiFileDiff>[0]['options']>
	comparison: string
	edit?: number
}) {
	const jump = useContext(LineFeedback)?.jump
	const target =
		jump?.reference.path === path &&
		jump.reference.comparison === comparison &&
		jump.reference.edit === edit
			? jump
			: undefined
	const contents = useMemo(() => ({ comparison, before, after }), [comparison, before, after])
	const feedback = useLineFeedback(contents, target, true)
	const requested = useMemo(() => (target ? referenceRange(target.reference) : null), [target])
	const revealed = useRef<SelectedLineRange | null>(null)
	return (
		<>
			{feedback.action}
			<MultiFileDiff
				className="diff-code-view"
				oldFile={{ name: oldPath ?? path, contents: before }}
				newFile={{ name: path, contents: after }}
				selectedLines={feedback.range === undefined ? requested : feedback.range}
				options={{
					...options,
					enableLineSelection: feedback.enabled,
					expandUnchanged: options.expandUnchanged || Boolean(target),
					onLineSelected: (range) =>
						feedback.onSelect(
							range,
							range
								? lineReference(path, range.side === 'deletions' ? before : after, range, {
										comparison,
										edit,
									})
								: undefined,
						),
					onPostRender: (node) => {
						if (requested && revealed.current !== requested && revealLine(node, requested))
							revealed.current = requested
					},
				}}
			/>
		</>
	)
}

/** One file's diff body: the pierre view, or the note that says why there is none. */
export function FileBody({
	file,
	body,
	split,
	wrap,
	highlight,
	dark,
	fullContext,
	comparison,
}: {
	file: ReviewFile
	body: DiffBody
	split: boolean
	wrap: boolean
	/** Changed words inside a changed line are marked. */
	highlight: boolean
	dark: boolean
	/** A working-tree file shows every line; a receipt shows its hunks. */
	fullContext: boolean
	comparison: string
}) {
	const themes = useCodePrefs()
	const options = useMemo(
		() => ({
			theme: { light: themes.light, dark: themes.dark },
			themeType: dark ? ('dark' as const) : ('light' as const),
			preferredHighlighter: 'shiki-wasm' as const,
			diffStyle: split ? ('split' as const) : ('unified' as const),
			diffIndicators: 'bars' as const,
			overflow: wrap ? ('wrap' as const) : ('scroll' as const),
			lineDiffType: highlight ? ('word-alt' as const) : ('none' as const),
			hunkSeparators: 'line-info' as const,
			disableFileHeader: true,
			expandUnchanged: fullContext,
			unsafeCSS: DIFF_VIEW_UNSAFE_CSS,
		}),
		[dark, split, wrap, highlight, fullContext, themes],
	)
	// Which file the person asked to see in full; a different file is gated again.
	const [forcedPath, setForcedPath] = useState<string | null>(null)
	const verdict = useMemo(
		() =>
			body.state === 'ready' && !body.binary && file.status !== 'binary'
				? richDiffVerdict({
						before: body.before,
						after: body.after,
						added: file.added,
						removed: file.removed,
					})
				: ({ rich: true } as const),
		[body, file.added, file.removed, file.status],
	)
	const jump = useContext(LineFeedback)?.jump?.reference
	const reopening = jump?.path === file.path && jump.comparison === comparison
	const gated = !verdict.rich && forcedPath !== file.path && !reopening
	// Only built once the gate trips: parsing a huge file is the cost the gate avoids.
	const patch = useMemo(
		() =>
			gated && body.state === 'ready' ? patchOf(file, body.before ?? '', body.after ?? '') : '',
		[gated, body, file],
	)
	return (
		<div className="changes-diff-body">
			{body.state === 'loading' ? (
				<PaneMessage>Reading the file…</PaneMessage>
			) : body.state === 'error' ? (
				<p className="changes-message" role="alert">
					{body.message}
				</p>
			) : body.binary || file.status === 'binary' ? (
				<PaneMessage>This file is binary, so there is no text to compare.</PaneMessage>
			) : file.whitespaceOnly ? (
				<PaneMessage>Only whitespace changed in this file.</PaneMessage>
			) : (
				<>
					{body.truncated && (
						<PaneMessage>
							This file is too large to show in full; only part of it is compared.
						</PaneMessage>
					)}
					{file.cut && <p className="changes-note changes-cut-note">{CUT_NOTE}</p>}
					{file.partial && (
						<p className="changes-note">Some edits to this file have no diff to show.</p>
					)}
					{file.noDiff ? (
						<PaneMessage>No diff is available for this change.</PaneMessage>
					) : gated && !verdict.rich ? (
						<>
							<p className="changes-note changes-gate-note">
								<span>{gateNotice(verdict)}</span>
								<button
									type="button"
									className="changes-gate-button"
									onClick={() => setForcedPath(file.path)}
								>
									Show full diff anyway
								</button>
							</p>
							<pre className="changes-plain-patch" data-wrap={wrap || undefined}>
								{patch}
							</pre>
						</>
					) : file.edits && file.edits.length > 1 ? (
						file.edits.map((edit, index) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: edits have no id and keep their order
							<section key={index} className="changes-edit" data-edit={index + 1}>
								<p className="changes-edit-head">
									<span>
										Edit {index + 1} of {file.edits?.length}
									</span>
									<span className="changes-added">+{formatLineCount(edit.added)}</span>
									<span className="changes-removed">−{formatLineCount(edit.removed)}</span>
									{edit.cut && <span className="changes-cut-note">{CUT_NOTE}</span>}
								</p>
								<SelectableDiff
									path={file.path}
									before={edit.before}
									after={edit.after}
									options={options}
									comparison={comparison}
									edit={index}
								/>
							</section>
						))
					) : (
						<SelectableDiff
							key={file.path}
							path={file.path}
							oldPath={file.oldPath}
							before={body.before ?? ''}
							after={body.after ?? ''}
							options={options}
							comparison={comparison}
						/>
					)}
				</>
			)}
		</div>
	)
}
