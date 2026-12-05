import { expect, it } from 'vitest'
import type { ProjectFilesChanged } from '../shared/protocol.js'
import { refreshChangedFiles } from './project-refresh.js'

const refresh = { tree: 2, preview: 4 }
const event = (projectId: string, ...paths: string[]): ProjectFilesChanged => ({
	kind: 'project-files-changed',
	projectId,
	paths,
})

it('ignores a late event from another project even when the preview path is the same', () => {
	expect(refreshChangedFiles(refresh, 'next', 'a.txt', event('previous', 'a.txt'), false)).toBe(
		refresh,
	)
	expect(refreshChangedFiles(refresh, 'next', 'a.txt', event('previous'), false)).toBe(refresh)
})

it('refreshes the tree and review for the visible project, and only rereads an affected preview', () => {
	expect(
		refreshChangedFiles(refresh, 'project', 'src/a.txt', event('project', 'src/b.txt'), false),
	).toEqual({ tree: 3, preview: 4 })
	expect(
		refreshChangedFiles(refresh, 'project', 'src/a.txt', event('project', 'src/a.txt'), false),
	).toEqual({ tree: 3, preview: 5 })
	expect(
		refreshChangedFiles(refresh, 'project', 'src/a.txt', event('project', 'SRC'), true),
	).toEqual({ tree: 3, preview: 5 })
	expect(
		refreshChangedFiles(refresh, 'project', 'src/a.txt', event('project', 'src2'), false),
	).toEqual({ tree: 3, preview: 4 })
})

it('rereads everything when a focus fallback or unnamed filesystem event arrives', () => {
	expect(refreshChangedFiles(refresh, 'project', 'src/a.txt', event('project'), false)).toEqual({
		tree: 3,
		preview: 5,
	})
})
