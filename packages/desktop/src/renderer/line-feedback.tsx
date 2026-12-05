import type { SelectedLineRange } from '@pierre/diffs'
import { createContext, useContext, useEffect, useId, useState } from 'react'
import type { ChangesBase } from './changes-review/base.js'
import type { LineReference } from './line-reference.js'
import { Button } from './ui/button.js'

export type ReferenceJump = { reference: LineReference; sequence: number }

export const LineFeedback = createContext<{
	select: (id: string, reference?: LineReference) => void
	selection?: { id: string; reference: LineReference }
	add: () => void
	jump?: ReferenceJump
} | null>(null)

export function useLineFeedback(
	contents: string | object,
	request?: ReferenceJump,
	sticky = false,
) {
	const feedback = useContext(LineFeedback)
	const id = useId()
	const select = feedback?.select
	const [current, setCurrent] = useState<{
		contents: string | object
		request?: ReferenceJump
		range: SelectedLineRange | null
	}>()
	// biome-ignore lint/correctness/useExhaustiveDependencies: stale selections are cleared on refresh and navigation.
	useEffect(() => {
		return () => select?.(id)
	}, [select, id, contents, request])
	return {
		enabled: Boolean(feedback),
		range:
			current?.contents === contents && current.request === request ? current.range : undefined,
		onSelect: (range: SelectedLineRange | null, reference?: LineReference) => {
			setCurrent({ contents, request, range })
			select?.(id, reference)
		},
		action: <LineSelectionAction source={id} sticky={sticky} />,
	}
}

export function LineSelectionAction({ source, sticky }: { source: string; sticky?: boolean }) {
	const feedback = useContext(LineFeedback)
	if (feedback?.selection?.id !== source) return null
	return (
		<Button
			type="button"
			size="xs"
			variant="outline"
			className={sticky ? 'sticky top-0 z-10' : undefined}
			onClick={feedback.add}
		>
			Add to message
		</Button>
	)
}

export function comparisonOf(base: ChangesBase, turn?: number): string {
	if (base.kind === 'branch') return `branch ${base.ref}`
	if (base.kind === 'commit') return `commit ${base.sha}`
	if (base.kind === 'conversation' && turn !== undefined) return `conversation reply ${turn}`
	return base.kind
}

export function comparisonTarget(comparison?: string): { base: ChangesBase; turn?: number } {
	if (comparison?.startsWith('branch '))
		return { base: { kind: 'branch', ref: comparison.slice(7) } }
	if (comparison?.startsWith('commit '))
		return { base: { kind: 'commit', sha: comparison.slice(7) } }
	if (comparison?.startsWith('conversation reply '))
		return { base: { kind: 'conversation' }, turn: Number(comparison.slice(19)) }
	if (comparison === 'all' || comparison === 'uncommitted') return { base: { kind: comparison } }
	return { base: { kind: 'conversation' } }
}

/** Reveal a selected line after the highlighted view has drawn its shadow contents. */
export function revealLine(node: HTMLElement, range: SelectedLineRange) {
	const side = range.side === 'deletions' ? 'deletion' : 'addition'
	const lines = Array.from(
		node.shadowRoot?.querySelectorAll<HTMLElement>(`[data-column-number="${range.start}"]`) ?? [],
	)
	const line =
		lines.find((item) => range.side && item.closest(`[data-${range.side}]`)) ??
		lines.find((item) => item.dataset.lineType?.includes(side)) ??
		lines[0]
	if (line) requestAnimationFrame(() => line.scrollIntoView({ block: 'center', inline: 'nearest' }))
	return Boolean(line)
}
