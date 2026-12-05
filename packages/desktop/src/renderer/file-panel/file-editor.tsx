import { useCallback, useEffect, useRef, useState } from 'react'
import type { DesktopApi, ProjectFileContent } from '../../shared/protocol.js'
import { ConfirmRemovalDialog } from '../confirm-removal-dialog.js'
import { plainErrorText } from '../plain-error.js'
import { Button } from '../ui/button.js'
import { type FileDraft, fileDraftKey, updateFileDraft } from './file-tabs.js'
import { baseNameOf } from './project-refs.js'

export function useFileEdits(api: DesktopApi) {
	const [drafts, setDrafts] = useState<ReadonlyMap<string, FileDraft>>(() => new Map())
	const [saving, setSaving] = useState<string>()
	const inFlight = useRef<string>(undefined)
	const [refresh, setRefresh] = useState(0)
	const [leave, setLeave] = useState<{
		projectId: string
		path: string
		draft: FileDraft
		proceed: () => void
		trigger: HTMLElement | null
	}>()
	const update = useCallback((key: string, draft?: FileDraft) => {
		setDrafts((value) => updateFileDraft(value, key, draft))
	}, [])
	const reload = useCallback(() => setRefresh((value) => value + 1), [])
	const save = useCallback(
		async (projectId: string, path: string, draft: FileDraft, revision = draft.revision) => {
			if (!api.writeProjectFile) throw new Error('Saving files is unavailable.')
			if (inFlight.current) throw new Error('A file is already saving.')
			const key = fileDraftKey(projectId, path)
			inFlight.current = key
			setSaving(key)
			try {
				const result = await api.writeProjectFile(projectId, path, draft.text, revision)
				if (result.kind === 'conflict') {
					update(key, { ...draft, acknowledged: undefined })
					throw new Error('The file changed on disk. Review the conflict in the editor.')
				}
				update(key)
			} finally {
				reload()
				inFlight.current = undefined
				setSaving(undefined)
			}
		},
		[api, reload, update],
	)
	const guard = useCallback(
		(projectId: string | undefined, path: string | undefined, proceed: () => void) => {
			const draft = projectId && path ? drafts.get(fileDraftKey(projectId, path)) : undefined
			if (draft && projectId && path) {
				setLeave({
					projectId,
					path,
					draft,
					proceed,
					trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null,
				})
			} else proceed()
		},
		[drafts],
	)
	const dialog = leave && (
		<ConfirmRemovalDialog
			title={`Save changes to ${baseNameOf(leave.path)}?`}
			description="Save your edits before leaving this file, or discard them."
			actionLabel="Save"
			pendingLabel="Saving…"
			tone="default"
			failureAction="save the file"
			onConfirm={async () => {
				await save(leave.projectId, leave.path, leave.draft)
				leave.proceed()
			}}
			onClose={() => setLeave(undefined)}
			returnFocus={() => (leave.trigger?.isConnected ? leave.trigger : null)}
			sideAction={{
				label: 'Discard',
				run: async () => {
					update(fileDraftKey(leave.projectId, leave.path))
					leave.proceed()
					setLeave(undefined)
				},
			}}
		/>
	)
	return { drafts, saving, refresh, update, reload, save, guard, dialog }
}

export type FileEdits = ReturnType<typeof useFileEdits>

export function FileEditor({
	edits,
	projectId,
	path,
	content,
	loading,
	onExit,
}: {
	edits: FileEdits
	projectId: string
	path: string
	content?: ProjectFileContent
	loading: boolean
	onExit: () => void
}) {
	const key = fileDraftKey(projectId, path)
	const draft = edits.drafts.get(key)
	const revision = content?.revision
	const baseline = content?.text
	const [error, setError] = useState('')
	const input = useRef<HTMLTextAreaElement>(null)
	useEffect(() => input.current?.focus(), [])
	const observed = revision ?? ''
	const conflict =
		!loading && draft && observed !== draft.revision && observed !== draft.acknowledged
	const save = async (overwrite = false) => {
		if (!draft) return
		setError('')
		try {
			await edits.save(projectId, path, draft, overwrite ? revision : draft.revision)
			onExit()
		} catch (failure) {
			setError(plainErrorText(failure, 'save the file'))
		}
	}
	return (
		<section
			className="file-editor"
			aria-label="File editor"
			onKeyDown={(event) => {
				if (
					(event.ctrlKey || event.metaKey) &&
					!event.altKey &&
					!event.shiftKey &&
					event.key.toLowerCase() === 's'
				) {
					event.preventDefault()
					event.stopPropagation()
					if (!edits.saving) void save()
				}
			}}
		>
			<div className="file-editor-actions">
				<Button
					type="button"
					size="xs"
					disabled={!draft || !!edits.saving}
					onClick={() => void save()}
				>
					Save
				</Button>
				<Button
					type="button"
					size="xs"
					variant="outline"
					onClick={() => edits.guard(projectId, path, onExit)}
				>
					Preview
				</Button>
			</div>
			{conflict && (
				<fieldset className="file-editor-actions" aria-label="File conflict">
					<output>This file changed on disk.</output>
					<Button
						type="button"
						size="xs"
						variant="outline"
						disabled={!!edits.saving}
						onClick={() => {
							edits.update(key)
							edits.reload()
							setError('')
							if (!revision) onExit()
						}}
					>
						Reload
					</Button>
					<Button
						type="button"
						size="xs"
						variant="outline"
						disabled={!revision || !!edits.saving}
						onClick={() => void save(true)}
					>
						Overwrite
					</Button>
					<Button
						type="button"
						size="xs"
						variant="outline"
						disabled={!!edits.saving}
						onClick={() => {
							edits.update(key, { ...draft, acknowledged: observed })
							setError('')
						}}
					>
						Keep mine
					</Button>
				</fieldset>
			)}
			{error && <p role="alert">{error}</p>}
			<textarea
				ref={input}
				aria-label={`Edit ${baseNameOf(path)}`}
				spellCheck={false}
				value={draft?.text ?? baseline ?? ''}
				disabled={edits.saving === key || (!draft && !revision)}
				onChange={(event) => {
					const original = draft?.original ?? baseline
					const baseRevision = draft?.revision ?? revision
					if (original === undefined || !baseRevision) return
					const entered = event.target.value
					if (entered === original.replace(/\r\n?/g, '\n')) {
						edits.update(key)
						return
					}
					const text =
						original.includes('\r\n') && !original.replaceAll('\r\n', '').includes('\n')
							? entered.replaceAll('\n', '\r\n')
							: entered
					edits.update(key, { ...draft, original, revision: baseRevision, text })
				}}
			/>
		</section>
	)
}
