import { useEffect, useState } from 'react'
import type { ProviderView } from '../shared/protocol.js'
import { ModelPicker } from './model-picker.js'
import { Button } from './ui/button.js'
import type { DesktopSettingsControls } from './use-desktop-settings.js'

export interface ModelSettingsTarget {
	projectId: string
	sessionId?: string
	engine: string
}

export function NewConversationModelSetting({
	settings,
	target,
}: {
	settings: DesktopSettingsControls
	target?: ModelSettingsTarget
}) {
	const api = typeof window === 'undefined' ? undefined : window.namzu
	const [chatProject, setChatProject] = useState<string>()
	const projectId = target?.projectId ?? chatProject
	const sessionId = target?.sessionId
	const engine = target?.engine ?? 'namzu'
	const [catalogue, setCatalogue] = useState<ProviderView>()
	const [loading, setLoading] = useState(false)
	const [error, setError] = useState(false)
	useEffect(() => {
		setCatalogue(undefined)
		setError(false)
		if (!api || !projectId) return
		let generation = 0
		const read = () => {
			const current = ++generation
			void api.providers(projectId, sessionId).then(
				(value) => {
					if (current !== generation) return
					setCatalogue(value)
					setError(false)
				},
				() => {
					if (current !== generation) return
					setCatalogue(undefined)
					setError(true)
				},
			)
		}
		read()
		const unsubscribe = api.onEvent((event) => {
			if (event.kind === 'providers-changed') read()
		})
		return () => {
			generation++
			unsubscribe()
		}
	}, [api, projectId, sessionId])

	const saved = settings.settings?.newConversationModel
	return (
		<section id="setting-new-conversation-model" aria-labelledby="new-conversation-model-heading">
			<h2 className="settings-section-title" id="new-conversation-model-heading">
				Model for new conversations
			</h2>
			<p className="settings-help">
				Applies to new conversations on the chosen engine. If the model is unavailable, Namzu uses
				the last picked model.
			</p>
			<p className="settings-help">
				Current preference:{' '}
				{saved ? `${saved.label ?? saved.model} · ${saved.provider}` : 'Use last picked'}
			</p>
			<div className="model-default-controls">
				<Button
					size="sm"
					variant="outline"
					disabled={!settings.settings || !saved}
					onClick={() => void settings.change({ newConversationModel: null })}
				>
					Use last picked
				</Button>
				{projectId && catalogue?.available.length ? (
					<ModelPicker
						projectId={projectId}
						sessionId={sessionId}
						catalogueHarnessScope={engine}
						triggerText="Choose a fixed model"
						providers={catalogue}
						choice={
							saved?.engine === engine
								? saved
								: { provider: catalogue.selected?.id ?? catalogue.available[0].id, model: '' }
						}
						disabled={!settings.settings}
						onChange={(choice, source) => {
							if (source !== 'person') return
							const { provider, model, label } = choice
							void settings.change({ newConversationModel: { engine, provider, model, label } })
						}}
					/>
				) : !projectId && api?.openChat ? (
					<Button
						size="sm"
						variant="outline"
						disabled={loading}
						onClick={async () => {
							setLoading(true)
							setError(false)
							try {
								const project = await api.openChat?.()
								if (project) setChatProject(project.id)
							} catch {
								setError(true)
							} finally {
								setLoading(false)
							}
						}}
					>
						Browse models
					</Button>
				) : null}
			</div>
			{projectId && !catalogue && !error && (
				<output className="settings-help">Loading models…</output>
			)}
			{catalogue?.available.length === 0 && (
				<p className="settings-help">Connect a provider to choose a model.</p>
			)}
			{error && (
				<p className="settings-error" role="alert">
					Couldn’t load models for this engine.
				</p>
			)}
		</section>
	)
}
