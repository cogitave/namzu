import type { ProjectFilesChanged } from '../shared/protocol.js'

export interface ProjectRefresh {
	tree: number
	preview: number
}

export const refreshAllFiles = ({ tree, preview }: ProjectRefresh): ProjectRefresh => ({
	tree: tree + 1,
	preview: preview + 1,
})

export function refreshChangedFiles(
	refresh: ProjectRefresh,
	projectId: string | undefined,
	openPath: string | undefined,
	event: ProjectFilesChanged,
	windows: boolean,
): ProjectRefresh {
	if (event.projectId !== projectId) return refresh
	if (event.paths.length === 0) return refreshAllFiles(refresh)
	const fold = (path: string) => (windows ? path.toLowerCase() : path)
	const open = openPath && fold(openPath)
	const changed =
		open &&
		event.paths.some((path) => {
			const candidate = fold(path)
			return open === candidate || open.startsWith(`${candidate}/`)
		})
	return { tree: refresh.tree + 1, preview: refresh.preview + (changed ? 1 : 0) }
}
