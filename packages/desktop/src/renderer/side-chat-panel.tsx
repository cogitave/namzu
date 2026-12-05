import { useEffect, useEffectEvent, useRef, useState } from 'react'

import type { ChatMessage, DesktopApi, SideChatRequest } from '../shared/protocol.js'
import { Button } from './ui/button.js'

type Message = Pick<ChatMessage, 'role' | 'text'>

function recentMessages(messages: readonly Message[]): Message[] {
	return messages.slice(-16).map(({ role, text }) => ({ role, text: text.slice(0, 1200) }))
}

export function SideChatPanel({
	api,
	sessionId,
	context,
	question,
	onClose,
}: {
	api: DesktopApi
	sessionId: string
	context: readonly Message[]
	question: string
	onClose: () => void
}) {
	const [turns] = useState(() => recentMessages(context))
	const [messages, setMessages] = useState<readonly Message[]>([])
	const [draft, setDraft] = useState('')
	const [pending, setPending] = useState(false)
	const [failure, setFailure] = useState('')
	const request = useRef<string | null>(null)
	const input = useRef<HTMLTextAreaElement>(null)
	const transcript = useRef<HTMLDivElement>(null)

	const send = async (value: string) => {
		const text = value.trim()
		if (!text || request.current || !api.askSideChat) return
		const requestId = crypto.randomUUID()
		const payload: SideChatRequest = {
			requestId,
			question: text,
			turns,
			history: recentMessages(messages),
		}
		request.current = requestId
		setDraft('')
		setFailure('')
		setPending(true)
		const next: Message[] = [...messages, { role: 'user', text }]
		setMessages(next)
		try {
			const answer = await api.askSideChat(sessionId, payload)
			if (request.current !== requestId) return
			if (answer) setMessages([...next, { role: 'assistant', text: answer }])
			else setFailure('No reply. Try sending your message again.')
		} catch (error) {
			if (request.current === requestId)
				setFailure(error instanceof Error ? error.message : 'Could not send the side message.')
		} finally {
			if (request.current === requestId) {
				request.current = null
				setPending(false)
			}
		}
	}

	const sendOpeningQuestion = useEffectEvent(() => void send(question))

	// biome-ignore lint/correctness/useExhaustiveDependencies: React effect events are intentionally excluded.
	useEffect(() => {
		input.current?.focus()
		let mounted = true
		queueMicrotask(() => {
			if (mounted) sendOpeningQuestion()
		})
		return () => {
			mounted = false
			const id = request.current
			request.current = null
			if (id) void api.cancelSideChat?.(sessionId, id).catch(() => {})
		}
	}, [api, sessionId])

	useEffect(() => {
		if (messages.length > 0 && transcript.current)
			transcript.current.scrollTop = transcript.current.scrollHeight
	}, [messages])

	return (
		<section
			className="temporary-side-chat"
			aria-label="Temporary side chat"
			onKeyDown={(event) => {
				if (event.key === 'Escape') {
					event.stopPropagation()
					onClose()
				}
			}}
		>
			<header className="temporary-side-chat-heading">
				<strong>Temporary side chat</strong>
				<Button type="button" size="xs" variant="ghost-muted" onClick={onClose}>
					Close
				</Button>
			</header>
			<div className="temporary-side-chat-messages" ref={transcript} aria-live="polite">
				{messages.map(({ role, text }, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: this transcript is append-only
					<div key={index} className="temporary-side-chat-message">
						<strong>{role === 'user' ? 'You' : 'Namzu'}</strong>
						<p>{text}</p>
					</div>
				))}
			</div>
			{pending && <output>Waiting for reply…</output>}
			{failure && <p role="alert">{failure}</p>}
			<form
				onSubmit={(event) => {
					event.preventDefault()
					void send(draft)
				}}
			>
				<textarea
					ref={input}
					aria-label="Message the side chat"
					placeholder="Message the side chat"
					rows={2}
					maxLength={2000}
					value={draft}
					onChange={(event) => setDraft(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
							event.preventDefault()
							void send(draft)
						}
					}}
				/>
				<Button type="submit" size="xs" disabled={pending || !draft.trim()}>
					Send
				</Button>
			</form>
		</section>
	)
}
