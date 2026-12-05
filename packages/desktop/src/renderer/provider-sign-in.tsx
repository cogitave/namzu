import { useEffect, useId, useState } from 'react'
import type { DesktopApi } from '../shared/protocol.js'
import type { SignInStart, SignInStatus } from '../shared/sign-in-protocol.js'
import { CopyButton } from './copy-button.js'
import { Button } from './ui/button.js'

export function providerSignInRow(
	status: SignInStatus | undefined,
	expiresAt: number,
	now: number,
) {
	switch (status?.state) {
		case 'pending':
			return {
				action: 'cancel',
				seconds: Math.max(0, Math.ceil((expiresAt - now) / 1000)),
			} as const
		case 'connected':
			return { action: 'done' } as const
		case 'failed':
		case 'expired':
		case 'cancelled':
			return { action: 'retry', reason: status.reason } as const
		default:
			return { action: 'start' } as const
	}
}

type Bridge = Required<
	Pick<
		DesktopApi,
		| 'startProviderSignIn'
		| 'providerSignInStatus'
		| 'cancelProviderSignIn'
		| 'completeProviderSignIn'
	>
>

export function ProviderSignIn({
	api,
	provider,
	label,
	reload,
	disabled,
	connected,
}: {
	api: Bridge
	provider: string
	label: string
	reload: () => void
	disabled: boolean
	connected: boolean
}) {
	const inputId = useId()
	const [attempt, setAttempt] = useState<SignInStart>()
	const [status, setStatus] = useState<SignInStatus>()
	const [now, setNow] = useState(Date.now)
	const [busy, setBusy] = useState(false)
	const [submitted, setSubmitted] = useState(false)
	const [error, setError] = useState<string>()
	const readStatus = api.providerSignInStatus
	const row = providerSignInRow(status, attempt?.expiresAt ?? 0, now)

	useEffect(() => {
		if (!attempt || status?.state !== 'pending') return
		let live = true
		let timer: ReturnType<typeof setTimeout>
		const poll = async () => {
			setNow(Date.now())
			try {
				const next = await readStatus(attempt.attemptId)
				if (!live) return
				if (next.state === 'pending') timer = setTimeout(poll, 1_000)
				else {
					setStatus(next)
					if (next.state === 'connected') reload()
				}
			} catch {
				if (live)
					setStatus({ state: 'failed', reason: 'Could not read sign-in progress. Try again.' })
			}
		}
		timer = setTimeout(poll, 1_000)
		return () => {
			live = false
			clearTimeout(timer)
		}
	}, [readStatus, attempt, reload, status?.state])

	const start = async () => {
		setBusy(true)
		setError(undefined)
		setSubmitted(false)
		try {
			setAttempt(await api.startProviderSignIn(provider))
			setNow(Date.now())
			setStatus({ state: 'pending' })
		} catch {
			setStatus({ state: 'failed', reason: 'Could not start sign-in. Try again.' })
		} finally {
			setBusy(false)
		}
	}
	const cancel = async (id: string) => {
		setBusy(true)
		try {
			const next = await api.cancelProviderSignIn(id)
			setError(undefined)
			setStatus(next)
			if (next.state === 'connected') reload()
		} catch {
			setError('Could not cancel sign-in. Try again.')
		} finally {
			setBusy(false)
		}
	}
	const complete = async (id: string, code: string) => {
		setBusy(true)
		setError(undefined)
		try {
			await api.completeProviderSignIn(id, code)
			setSubmitted(true)
		} catch {
			setError('Could not send the sign-in code. Check the code or try again.')
		} finally {
			setBusy(false)
		}
	}

	if (row.action === 'done' || (row.action === 'start' && connected)) return null
	return (
		<div className="models-key-form">
			{row.action === 'retry' && <output className="models-key-problem">{row.reason}</output>}
			{row.action === 'cancel' && attempt ? (
				<>
					<output className="models-row-help">
						{attempt.kind === 'device-code'
							? 'Enter this code in your browser.'
							: submitted
								? 'Finishing sign-in…'
								: 'Sign in in your browser, then paste the code or finished address here.'}
					</output>
					<div className="models-key-controls">
						<code className="models-sign-in-value">{attempt.code ?? attempt.url}</code>
						<CopyButton
							text={attempt.code ?? attempt.url}
							label={attempt.code ? 'Copy sign-in code' : 'Copy sign-in address'}
						/>
						{attempt.code && <CopyButton text={attempt.url} label="Copy sign-in address" />}
					</div>
					{attempt.kind === 'url' && !submitted && (
						<form
							className="models-key-form"
							onSubmit={(event) => {
								event.preventDefault()
								const form = event.currentTarget
								const code = new FormData(form).get('code')
								form.reset()
								if (typeof code === 'string') void complete(attempt.attemptId, code)
							}}
						>
							<label htmlFor={inputId} className="models-key-label">
								Code or address from the browser
							</label>
							<div className="models-key-controls">
								<input
									id={inputId}
									className="models-key-input"
									name="code"
									type="password"
									required
									autoComplete="off"
									maxLength={8192}
									spellCheck={false}
								/>
								<Button size="sm" type="submit" disabled={busy || row.seconds === 0}>
									Finish sign-in
								</Button>
							</div>
						</form>
					)}
					<div className="models-key-controls">
						<span className="models-key-hint">Expires in {row.seconds}s</span>
						<Button
							size="sm"
							variant="outline"
							disabled={busy}
							onClick={() => void cancel(attempt.attemptId)}
						>
							Cancel
						</Button>
					</div>
				</>
			) : (
				<div className="models-row-actions">
					<Button
						size="sm"
						variant="outline"
						disabled={disabled || busy}
						aria-label={
							row.action === 'retry' ? `Retry sign-in for ${label}` : `Sign in to ${label}`
						}
						onClick={() => void start()}
					>
						{busy ? 'Starting sign-in…' : row.action === 'retry' ? 'Retry' : 'Sign in'}
					</Button>
				</div>
			)}
			{error && (
				<p className="models-key-problem" role="alert">
					{error}
				</p>
			)}
		</div>
	)
}
