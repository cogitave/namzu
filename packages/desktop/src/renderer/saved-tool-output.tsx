import { useEffect, useMemo, useState } from 'react'
import type { SavedToolOutput } from '../shared/protocol.js'
import { OutputText } from './tool-output-view.js'
import { Button } from './ui/button.js'

type ReadOutput = (turnId: string, toolCallId: string, offset?: number) => Promise<SavedToolOutput>
export function useSavedToolOutput(sessionId?: string): ReadOutput | undefined {
	const [owner, setOwner] = useState<string>()
	useEffect(() => {
		if (!sessionId) return
		let current = true
		void window.namzu
			?.toolOutputSupported?.(sessionId)
			.then((supported) => {
				if (current && supported) setOwner(sessionId)
			})
			.catch(() => undefined)
		return () => {
			current = false
		}
	}, [sessionId])
	const read = typeof window === 'undefined' ? undefined : window.namzu?.toolOutput
	return useMemo(() => {
		if (!sessionId || sessionId !== owner || !read) return undefined
		return (turn, call, offset) => read(sessionId, turn, call, offset)
	}, [owner, read, sessionId])
}

const STATE = {
	full: 'Full saved output',
	partial: 'Only part of the output was saved.',
	expired: 'The saved output has expired or is unavailable.',
}

export function SavedToolOutputPane({
	read,
	close,
}: {
	read: (offset?: number) => Promise<SavedToolOutput>
	close: () => void
}) {
	const [page, setPage] = useState<SavedToolOutput>()
	const [loading, setLoading] = useState(true)
	const [error, setError] = useState(false)
	async function load(offset?: number) {
		setLoading(true)
		setError(false)
		try {
			setPage(await read(offset))
		} catch {
			setError(true)
		} finally {
			setLoading(false)
		}
	}
	// biome-ignore lint/correctness/useExhaustiveDependencies: the pane mounts on request and owns its initial page
	useEffect(() => {
		void load()
	}, [])
	return (
		<section aria-label="Saved output">
			<output>
				{loading
					? 'Loading output…'
					: error
						? 'Could not open saved output.'
						: page && STATE[page.completeness]}
			</output>
			{page?.text && (
				<pre
					key={page.nextByteOffset}
					className="task-output"
					aria-label="Saved output page"
					// biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard readers can scroll the page
					tabIndex={0}
				>
					<OutputText text={page.text} />
				</pre>
			)}
			{page?.nextByteOffset != null && (
				<Button
					variant="ghost-muted"
					size="xs"
					disabled={loading}
					onClick={() => void load(page.nextByteOffset ?? undefined)}
				>
					Next page
				</Button>
			)}
			<Button variant="ghost-muted" size="xs" onClick={close}>
				Close saved output
			</Button>
		</section>
	)
}
