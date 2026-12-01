/**
 * The agents screen's input from the workspaces host: each workspace with its git state and
 * each session with the state its terminal reports and the agents it lists in its record.
 * Pure over the roster; the clock and the git lookup are the caller's.
 */

import type { Entry, Roster } from '../workspaces/roster.js'
import type { AgentState, SessionInput, WorkspaceInput } from './model.js'

export interface WorkspaceGit {
	readonly branch?: string
	readonly ahead?: number
	readonly behind?: number
}

/** The state a session's row carries: what its terminal reports, a finished turn nobody has seen, an end. */
export function sessionState(entry: Entry): AgentState {
	switch (entry.activity()) {
		case 'needs-approval':
			return 'needs-you'
		case 'working':
			return 'working'
		case 'exited':
			return 'stopped'
		case 'idle':
			return entry.unseen ? 'finished' : 'idle'
		default:
			return 'idle'
	}
}

export function agentsInput(
	roster: Roster,
	git: (workspaceId: string) => WorkspaceGit | undefined = () => undefined,
	home?: string,
	/** The slots whose current turn the person stopped from the screen; their rows show as stopped. */
	interrupted: ReadonlySet<string> = new Set(),
): { workspaces: WorkspaceInput[]; sessions: SessionInput[] } {
	const shorten = (path: string): string =>
		home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path
	return {
		workspaces: roster.workspaces.map((ws) => {
			const info = git(ws.id)
			return {
				id: ws.id,
				name: ws.name,
				path: shorten(ws.cwd),
				...(info?.branch ? { branch: info.branch } : {}),
				...(info?.ahead ? { ahead: info.ahead } : {}),
				...(info?.behind ? { behind: info.behind } : {}),
			}
		}),
		sessions: roster.entries.map((entry) => ({
			key: entry.slot,
			workspaceId: entry.workspaceId,
			name: entry.peerName ?? entry.label,
			state: sessionState(entry),
			...(interrupted.has(entry.slot) ? { interrupted: true } : {}),
			...(entry.pinned ? { pinned: true } : {}),
			...(entry.limited
				? { detail: 'may be limited' }
				: entry.detail
					? { detail: entry.detail }
					: {}),
			since: entry.activityAt,
			nodes: entry.agents,
		})),
	}
}
