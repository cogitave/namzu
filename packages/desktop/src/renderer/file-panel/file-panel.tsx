import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { DesktopApi } from '../../shared/protocol.js'
import { FileTextIcon } from '../icons.js'
import { LineFeedback } from '../line-feedback.js'
import { isHtmlPage } from '../outputs-model.js'
import { Button } from '../ui/button.js'
import type { FileEdits } from './file-editor.js'
import { FolderTreeIcon } from './file-icons.js'
import { type FileMark, FileTree, type TreeReveal } from './file-tree.js'
import { FileBreadcrumb, FileView } from './file-view.js'
import { type Editor, OpenInButton, type OpenTarget } from './open-in.js'
import { isMarkdownPath } from './project-refs.js'
import './file-panel.css'
import { plainErrorText } from '../plain-error.js'

/** The body under the tab strip for an open file, or for "+" before one is chosen. */
export function FilePanelBody({
	api,
	projectId,
	projectName,
	activePath,
	line,
	editors,
	dark,
	wide,
	browsing,
	onOpenPath,
	onOpenInBrowser,
	onNotice,
	refreshToken,
	previewRefreshToken,
	edits,
	onExpandedFolders,
	marks,
}: {
	refreshToken?: number
	previewRefreshToken?: number
	edits: FileEdits
	onExpandedFolders?: (folders: readonly string[]) => void
	marks?: ReadonlyMap<string, FileMark>
	api: DesktopApi
	projectId: string
	projectName: string
	/** The open file, and where it should scroll to. */
	activePath?: string
	line?: number
	editors: readonly Editor[]
	dark: boolean
	/** Room for the tree beside the document; otherwise it opens over it. */
	wide: boolean
	browsing: boolean
	onOpenPath: (path: string, line?: number) => void
	onOpenInBrowser?: (path: string) => void
	onNotice: (text: string) => void
}) {
	const path = browsing ? undefined : activePath
	// Until the person chooses, the tree is open when there is room beside the document.
	const [treeChoice, setTreeChoice] = useState<boolean>()
	const treeOpen = treeChoice ?? wide
	const jump = useContext(LineFeedback)?.jump
	const reference = jump && !jump.reference.side && jump.reference.path === path ? jump : undefined
	const [sourceChoice, setSourceChoice] = useState<{ sequence?: number; source: boolean }>()
	const showSource =
		sourceChoice?.sequence === reference?.sequence
			? (sourceChoice?.source ?? false)
			: Boolean(reference)
	const setShowSource = (source: boolean) =>
		setSourceChoice({ sequence: reference?.sequence, source })
	const [reveal, setReveal] = useState<TreeReveal>()
	const [focusFilter, setFocusFilter] = useState(0)
	// A file's own source toggle never carries to the next file.
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset on every new file.
	useEffect(() => setSourceChoice(undefined), [path])
	// Opening a file shows where it lives; "+" opens the tree with the filter ready.
	const revealTick = useRef(0)
	useEffect(() => {
		if (path) setReveal({ path, folder: false, token: `${path}:${++revealTick.current}` })
	}, [path])
	useEffect(() => {
		if (!browsing) return
		setTreeChoice(true)
		setFocusFilter((value) => value + 1)
	}, [browsing])
	const open = useCallback(
		(target: string) => {
			// Over the document, the tree has done its job once a file is chosen.
			if (!wide) setTreeChoice(false)
			onOpenPath(target)
		},
		[onOpenPath, wide],
	)
	const openIn = (target: OpenTarget) => {
		if (!api.openProjectPath) return
		if (!path) return
		api.openProjectPath(projectId, path, target, line).catch((failure) => {
			onNotice(plainErrorText(failure, 'open it'))
		})
	}
	const markdown = path ? isMarkdownPath(path) : false
	const [editor] = editors
	return (
		<div className="file-panel" data-tree={treeOpen || undefined} data-wide={wide || undefined}>
			<div className="file-toolbar">
				{path ? (
					<FileBreadcrumb
						projectName={projectName}
						path={path}
						onReveal={(folder) => {
							setTreeChoice(true)
							setReveal({ path: folder, folder: true, token: `${folder}:${++revealTick.current}` })
						}}
					/>
				) : (
					<span className="file-toolbar-hint">Choose a file</span>
				)}
				<div className="file-toolbar-actions">
					{markdown && (
						<div className="file-view-toggle">
							<Button
								type="button"
								size="xs"
								variant={showSource ? 'ghost-muted' : 'secondary'}
								aria-pressed={!showSource}
								onClick={() => setShowSource(false)}
							>
								Rendered
							</Button>
							<Button
								type="button"
								size="xs"
								variant={showSource ? 'secondary' : 'ghost-muted'}
								aria-pressed={showSource}
								onClick={() => setShowSource(true)}
							>
								Source
							</Button>
						</div>
					)}
					<Button
						type="button"
						size="icon-xs"
						variant="ghost-muted"
						aria-label={treeOpen ? 'Hide file tree' : 'Show file tree'}
						aria-pressed={treeOpen}
						title={treeOpen ? 'Hide file tree' : 'Show file tree'}
						onClick={() => setTreeChoice(!treeOpen)}
					>
						<FolderTreeIcon className="size-4" />
					</Button>
					{path && (
						<OpenInButton
							editors={editors}
							onOpen={openIn}
							onOpenInBrowser={
								onOpenInBrowser && isHtmlPage(path) ? () => onOpenInBrowser(path) : undefined
							}
						/>
					)}
				</div>
			</div>
			<div className="file-panel-body">
				<div className="file-panel-main">
					{path ? (
						<FileView
							key={reference ? `${path}:${reference.sequence}` : path}
							edits={edits}
							api={api}
							projectId={projectId}
							path={path}
							line={line}
							showSource={showSource}
							dark={dark}
							editorLabel={editor?.label}
							onOpenPath={open}
							onOpenInEditor={() => openIn('editor')}
							refreshToken={previewRefreshToken ?? refreshToken}
						/>
					) : (
						<div className="file-view-note">
							<FileTextIcon className="size-5" />
							<p>Pick a file from the tree, or type in the filter to find one.</p>
						</div>
					)}
				</div>
				{treeOpen && (
					<FileTree
						api={api}
						projectId={projectId}
						activePath={path}
						reveal={reveal}
						focusFilter={focusFilter}
						onOpen={open}
						refreshToken={refreshToken}
						onExpandedFolders={onExpandedFolders}
						marks={marks}
					/>
				)}
			</div>
		</div>
	)
}
