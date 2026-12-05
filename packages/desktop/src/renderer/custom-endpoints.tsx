import { type FormEvent, useEffect, useState } from 'react'
import type {
	CustomEndpointAction,
	CustomEndpointView,
	CustomEndpointsView,
} from '../shared/custom-endpoint-protocol.js'
import { customEndpointOutcome } from './provider-connections-model.js'
import { Button } from './ui/button.js'

export function CustomEndpoints() {
	const [view, setView] = useState<CustomEndpointsView>()
	const [editing, setEditing] = useState<CustomEndpointView | 'new'>()
	const [pending, setPending] = useState(false)
	const [status, setStatus] = useState<string>()
	const [error, setError] = useState<string>()
	const api = typeof window === 'undefined' ? undefined : window.namzu
	const read = api?.customEndpoints
	const act = api?.customEndpointAction
	useEffect(() => {
		let current = true
		void read?.()
			.then((result) => {
				if (current) setView(result)
			})
			.catch(() => {})
		return () => {
			current = false
		}
	}, [read])
	if (!view || !act) return null

	const perform = async (input: CustomEndpointAction) => {
		setPending(true)
		setError(undefined)
		setStatus(undefined)
		try {
			const outcome = await act(input)
			if ('status' in outcome) setStatus(customEndpointOutcome[outcome.status])
			else {
				setView(outcome)
				setEditing(undefined)
			}
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : 'The endpoint action failed.')
		} finally {
			setPending(false)
		}
	}
	return (
		<section aria-label="Custom model endpoints">
			{view.editable && !editing && (
				<Button
					size="sm"
					variant="outline"
					disabled={pending}
					onClick={() => {
						setError(undefined)
						setStatus(undefined)
						setEditing('new')
					}}
				>
					Add endpoint
				</Button>
			)}
			<p className="settings-help">
				Saved endpoints appear in the model picker. Connection changes apply when a conversation
				opens or changes models.
			</p>
			{!view.editable && (
				<p className="settings-help">
					These endpoints are set for this launch, by a profile, or by managed settings.
				</p>
			)}
			{view.endpoints.length > 0 && (
				<ul className="models-list">
					{view.endpoints.map((endpoint) => (
						<li key={endpoint.id} className="models-row">
							<h3 className="models-row-name">{endpoint.name}</h3>
							<div className="models-row-actions">
								<Button
									size="sm"
									variant="outline"
									disabled={pending || !!editing}
									aria-label={`Check endpoint ${endpoint.name}`}
									onClick={() => void perform({ action: 'check', id: endpoint.id })}
								>
									Check
								</Button>
								{view.editable && (
									<>
										<Button
											size="sm"
											variant="outline"
											disabled={pending || !!editing}
											aria-label={`Edit endpoint ${endpoint.name}`}
											onClick={() => {
												setError(undefined)
												setStatus(undefined)
												setEditing(endpoint)
											}}
										>
											Edit
										</Button>
										<Button
											size="sm"
											variant="outline"
											disabled={pending || !!editing}
											aria-label={`Remove endpoint ${endpoint.name}`}
											onClick={() => void perform({ action: 'remove', id: endpoint.id })}
										>
											Remove
										</Button>
									</>
								)}
							</div>
						</li>
					))}
				</ul>
			)}
			{editing && (
				<EndpointForm
					key={editing === 'new' ? 'new' : editing.id}
					current={editing === 'new' ? undefined : editing}
					pending={pending}
					save={perform}
					cancel={() => {
						setEditing(undefined)
						setError(undefined)
					}}
				/>
			)}
			{status && <output>{status}</output>}
			{error && (
				<p role="alert" className="settings-error">
					{error}
				</p>
			)}
		</section>
	)
}

function EndpointForm({
	current,
	pending,
	save,
	cancel,
}: {
	current?: CustomEndpointView | undefined
	pending: boolean
	save(input: CustomEndpointAction): Promise<void>
	cancel(): void
}) {
	const submit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		const data = new FormData(event.currentTarget)
		const field = (name: string) => String(data.get(name) ?? '').trim()
		const lines = (name: string) =>
			field(name)
				.split('\n')
				.map((part) => part.trim())
				.filter(Boolean)
		const credential = field('credential')
		const input = event.currentTarget.elements.namedItem('credential')
		if (input instanceof HTMLInputElement) input.value = ''
		const endpoint = {
			name: field('name'),
			baseUrl: field('baseUrl'),
			wireKind:
				field('wireKind') === 'messages' ? ('messages' as const) : ('chat-completions' as const),
			models: lines('models'),
			headerNames: lines('headers'),
		}
		void save(
			current
				? {
						action: 'change',
						id: current.id,
						endpoint,
						...(credential ? { credential } : data.has('clear') ? { credential: null } : {}),
					}
				: { action: 'add', endpoint, ...(credential ? { credential } : {}) },
		)
	}
	return (
		<form className="models-key-form" onSubmit={submit}>
			<fieldset disabled={pending} className="custom-endpoint-fields">
				<label>
					Endpoint name <input name="name" required maxLength={100} defaultValue={current?.name} />
				</label>
				<label>
					Base URL{' '}
					<input
						name="baseUrl"
						type="url"
						required
						maxLength={2047}
						defaultValue={current?.baseUrl}
					/>
				</label>
				<label>
					Wire format{' '}
					<select name="wireKind" defaultValue={current?.wireKind}>
						<option value="chat-completions">Chat Completions</option>
						<option value="messages">Messages</option>
					</select>
				</label>
				<label>
					Model IDs, one per line{' '}
					<textarea name="models" required defaultValue={current?.models.join('\n')} />
				</label>
				<label>
					Credential header names, one per line (optional){' '}
					<textarea name="headers" defaultValue={current?.headerNames?.join('\n')} />
				</label>
				<label>
					Credential (optional){' '}
					<input name="credential" type="password" autoComplete="off" maxLength={4096} />
				</label>
				{current && (
					<>
						<p className="settings-help">
							Enter a credential again if you change the name, URL, wire format or header names.
						</p>
						<label>
							<input type="checkbox" name="clear" /> Clear saved credential
						</label>
					</>
				)}
				<div className="models-row-actions">
					<Button size="sm" type="submit">
						Save endpoint
					</Button>
					<Button size="sm" variant="outline" type="button" onClick={cancel}>
						Cancel
					</Button>
				</div>
			</fieldset>
		</form>
	)
}
