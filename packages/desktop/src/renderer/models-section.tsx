import { LoaderCircle } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import type { ProviderConnectionView } from '../shared/protocol.js'
import { CustomEndpoints } from './custom-endpoints.js'
import {
	REJECTED_KEY_STATUS,
	ZEN_KEY_URL,
	connectedCount,
	connectionSource,
	connectionStatus,
	keyProblem,
	savedKeyIgnoredNote,
	testOutcome,
	unconnectedHint,
} from './provider-connections-model.js'
import { ProviderSignIn } from './provider-sign-in.js'
import { Button } from './ui/button.js'
import type { ProviderConnectionsControls } from './use-provider-connections.js'
import './models-section.css'

/**
 * Settings ▸ Models: which providers Namzu can answer with, how each is connected, and the one
 * place a first-timer pastes a key. A pasted key lives in this component only while the box is
 * open: it is cleared the moment it is sent and is never returned, shown again or logged.
 */
export function ModelsSection({ connections }: { connections: ProviderConnectionsControls }) {
	const heading = useId()
	const { rows, loading, error, supported } = connections
	if (!supported)
		return (
			<p className="settings-empty">
				This version of Namzu can’t connect providers from here. Update Namzu, then come back.
			</p>
		)
	return (
		<div id="setting-models" className="models-section">
			<p className="settings-help" id={heading}>
				{connectedCount(rows) > 0
					? 'Namzu answers with the providers marked connected.'
					: rows.some((row) => row.state === 'free')
						? 'Namzu is using the free Zen models for now. To connect a provider, sign in or add a key where available.'
						: 'Namzu needs one connected provider before it can answer. Sign in or add a key where available.'}{' '}
				Keys stay on this computer, in Namzu’s private folder.
			</p>
			{rows.some((row) => row.canSignIn) && (
				<p className="settings-help">
					New conversations can use a new sign-in at once, and a running reply keeps its provider.
				</p>
			)}
			{error && (
				<p role="alert" className="settings-error">
					{error}
				</p>
			)}
			<CustomEndpoints />
			{loading && rows.length === 0 ? (
				<p className="settings-empty">Looking for your providers…</p>
			) : (
				<ul className="models-list" aria-labelledby={heading}>
					{rows.map((row) => (
						<ProviderRow key={row.id} row={row} connections={connections} />
					))}
				</ul>
			)}
		</div>
	)
}

function ProviderRow({
	row,
	connections,
}: { row: ProviderConnectionView; connections: ProviderConnectionsControls }) {
	const inputId = useId()
	const messageId = useId()
	const input = useRef<HTMLInputElement>(null)
	const opener = useRef<HTMLButtonElement>(null)
	const [editing, setEditing] = useState(false)
	const [draft, setDraft] = useState('')
	const [problem, setProblem] = useState<string>()
	const [outcome, setOutcome] = useState<{ text: string; tone: 'good' | 'bad' | 'quiet' }>()
	// A check showed the provider turns this key down: the row stops saying "Connected".
	const [rejected, setRejected] = useState(false)
	const item = useRef<HTMLLIElement>(null)
	const busy = connections.busy === row.id
	const anyBusy = connections.busy !== undefined
	const connected = row.state === 'connected'
	const signedIn = connected && row.canSignIn && row.how?.endsWith('-sign-in')
	const api = typeof window === 'undefined' ? undefined : window.namzu

	const close = () => {
		setEditing(false)
		setDraft('')
		setProblem(undefined)
		// The button that opened the box is back after it closes; put focus there.
		queueMicrotask(() => opener.current?.focus())
	}
	const check = async () => {
		setOutcome(undefined)
		const result = await connections.test(row.id)
		if (result) {
			setRejected(result === 'rejected')
			setOutcome(testOutcome(result, row.label, row.how))
		}
	}
	const submit = async () => {
		const found = keyProblem(draft)
		if (found) {
			setProblem(found)
			input.current?.focus()
			return
		}
		// Take the key out of component state before anything is awaited.
		const key = draft
		setDraft('')
		setProblem(undefined)
		setOutcome(undefined)
		setRejected(false)
		const saved = await connections.save(row.id, key)
		if (!saved) {
			// The error line says why; the box stays so the person can paste again.
			input.current?.focus()
			return
		}
		close()
		// The list reorders after a save; keep the changed row in view.
		requestAnimationFrame(() => item.current?.scrollIntoView?.({ block: 'nearest' }))
		await check()
	}
	return (
		<li ref={item} className="models-row" data-state={rejected ? 'rejected' : row.state}>
			<div className="models-row-main">
				<div className="models-row-copy">
					<h3 className="models-row-name">{row.label}</h3>
					<p
						className="models-row-status"
						data-state={rejected ? 'rejected' : row.state}
						title={connectionSource(row)}
					>
						{rejected
							? REJECTED_KEY_STATUS
							: signedIn
								? 'Connected via sign-in'
								: connectionStatus(row)}
					</p>
					{!row.canSignIn && unconnectedHint(row) && (
						<p className="models-row-help">{unconnectedHint(row)}</p>
					)}
					{savedKeyIgnoredNote(row) && (
						<p className="models-row-help">{savedKeyIgnoredNote(row)}</p>
					)}
				</div>
				<div className="models-row-actions">
					{connected && (
						<Button
							size="sm"
							variant="outline"
							disabled={anyBusy}
							aria-label={`Check the connection to ${row.label}`}
							onClick={() => void check()}
						>
							{busy && !editing ? (
								<LoaderCircle
									aria-hidden="true"
									className="animate-spin motion-reduce:animate-none"
								/>
							) : null}
							Check
						</Button>
					)}
					{row.canSaveKey && !editing && (
						<Button
							ref={opener}
							size="sm"
							variant="outline"
							disabled={anyBusy}
							aria-label={
								row.hasSavedKey
									? `Replace the API key for ${row.label}`
									: `Add an API key for ${row.label}`
							}
							onClick={() => {
								setOutcome(undefined)
								setEditing(true)
								queueMicrotask(() => input.current?.focus())
							}}
						>
							{row.hasSavedKey ? 'Replace key' : 'Add key'}
						</Button>
					)}
					{row.state === 'free' &&
						!editing &&
						typeof window !== 'undefined' &&
						window.namzu?.openExternal && (
							<Button
								size="sm"
								variant="outline"
								aria-label={`Open the page where you get a free key for ${row.label}`}
								onClick={() => void window.namzu?.openExternal?.(ZEN_KEY_URL).catch(() => {})}
							>
								Get a free key
							</Button>
						)}
					{row.hasSavedKey && !editing && (
						<Button
							size="sm"
							variant="outline"
							disabled={anyBusy}
							aria-label={`Remove the saved API key for ${row.label}`}
							onClick={() =>
								void connections.remove(row.id).then((removed) => {
									if (removed) setOutcome({ text: 'The saved key was removed.', tone: 'quiet' })
								})
							}
						>
							Remove key
						</Button>
					)}
				</div>
			</div>
			{row.canSignIn &&
				api?.startProviderSignIn &&
				api.providerSignInStatus &&
				api.cancelProviderSignIn &&
				api.completeProviderSignIn && (
					<ProviderSignIn
						api={{
							startProviderSignIn: api.startProviderSignIn,
							providerSignInStatus: api.providerSignInStatus,
							cancelProviderSignIn: api.cancelProviderSignIn,
							completeProviderSignIn: api.completeProviderSignIn,
						}}
						provider={row.id}
						label={row.label}
						reload={connections.reload}
						disabled={anyBusy}
						connected={Boolean(signedIn)}
					/>
				)}
			{editing && (
				<form
					className="models-key-form"
					onSubmit={(event) => {
						event.preventDefault()
						void submit()
					}}
				>
					<label htmlFor={inputId} className="models-key-label">
						{row.label} API key
					</label>
					<div className="models-key-controls">
						<input
							ref={input}
							id={inputId}
							type="password"
							className="models-key-input"
							autoComplete="off"
							autoCapitalize="off"
							autoCorrect="off"
							spellCheck={false}
							value={draft}
							disabled={busy}
							aria-invalid={problem ? true : undefined}
							aria-describedby={problem ? messageId : undefined}
							onChange={(event) => {
								setDraft(event.target.value)
								if (problem) setProblem(undefined)
							}}
							onKeyDown={(event) => {
								if (event.key === 'Escape') {
									event.stopPropagation()
									close()
								}
							}}
						/>
						<Button
							type="submit"
							size="sm"
							disabled={busy || draft.length === 0}
							title={draft.length === 0 ? 'Paste your API key first.' : undefined}
						>
							{busy ? (
								<LoaderCircle
									aria-hidden="true"
									className="animate-spin motion-reduce:animate-none"
								/>
							) : null}
							Save key
						</Button>
						<Button type="button" size="sm" variant="ghost-muted" disabled={busy} onClick={close}>
							Cancel
						</Button>
					</div>
					{draft.length === 0 && !problem && !busy && (
						<p className="models-key-hint">Paste your API key to save it.</p>
					)}
					{problem && (
						<p id={messageId} role="alert" className="models-key-problem">
							{problem}
						</p>
					)}
				</form>
			)}
			<output className="models-row-result" data-tone={outcome?.tone} aria-live="polite">
				{outcome?.text}
			</output>
		</li>
	)
}
