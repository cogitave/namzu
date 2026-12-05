import { useEffect, useState } from 'react'
import { restoreHistoryWork } from '../shared/history-work.js'
import { emptyThread } from '../shared/projection.js'
import type { AgentTranscriptPage, DesktopApi, LiveAgentActivity } from '../shared/protocol.js'
import { Transcript } from './transcript.js'

export function DelegationPane({
	label,
	read,
	close,
}: {
	label: string
	read: (cursor?: number) => Promise<AgentTranscriptPage>
	close: () => void
}) {
	const [pages, setPages] = useState<Map<number, AgentTranscriptPage>>(() => new Map())
	const [error, setError] = useState(false)
	const [cursor, setCursor] = useState(0)
	const last = pages.get(cursor)

	useEffect(() => {
		let closed = false
		let timer: ReturnType<typeof setTimeout> | undefined
		const refresh = async () => {
			try {
				const page = await read(cursor)
				if (closed) return
				setError(false)
				setPages((old) => new Map(old).set(cursor, page))
				if (page.running && page.nextCursor === undefined)
					timer = setTimeout(() => void refresh(), 1000)
			} catch {
				if (!closed) setError(true)
			}
		}
		void refresh()
		return () => {
			closed = true
			clearTimeout(timer)
		}
	}, [cursor, read])

	return (
		<section
			aria-label="Delegated transcript"
			style={{ padding: 12, overflowY: 'auto', maxHeight: '70vh' }}
		>
			<header>
				<strong>{label}</strong>{' '}
				<button type="button" onClick={close}>
					Close
				</button>
			</header>
			{error && <p role="alert">Could not read delegated work.</p>}
			{pages.size === 0 && !error && <p>Loading transcript…</p>}
			{[...pages].map(([offset, page]) => (
				<Transcript
					key={offset}
					thread={restoreHistoryWork(emptyThread(), page.messages, page.work)}
					dateSeparators={false}
				/>
			))}
			{last?.nextCursor !== undefined && last.nextCursor !== cursor && (
				<button type="button" onClick={() => setCursor(last.nextCursor ?? cursor)}>
					More messages
				</button>
			)}
		</section>
	)
}

export function useBackgroundAgents(api: DesktopApi, owner: string, watch: string | undefined) {
	const [snapshot, setSnapshot] = useState<{
		owner: string
		live: Map<string, LiveAgentActivity>
	}>()
	useEffect(() => {
		if (!watch || !api.listAgents) return
		let closed = false
		let timer: ReturnType<typeof setTimeout> | undefined
		const refresh = async () => {
			try {
				const result = await api.listAgents?.(owner)
				if (closed || !result) return
				const live = new Map<string, LiveAgentActivity>()
				for (const child of result.live) {
					if (child.sessionId) live.set(`session:${child.sessionId}`, child)
					if (child.toolUseId) live.set(`tool:${child.toolUseId}`, child)
				}
				setSnapshot({ owner, live })
				if (result.live.some((child) => child.running))
					timer = setTimeout(() => void refresh(), 1000)
			} catch {
				// The next conversation or launch takes a fresh snapshot.
			}
		}
		void refresh()
		return () => {
			closed = true
			clearTimeout(timer)
		}
	}, [api, owner, watch])
	return snapshot?.owner === owner ? snapshot.live : undefined
}
