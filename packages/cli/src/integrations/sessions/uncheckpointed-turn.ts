/**
 * A turn whose process died before its first checkpoint.
 *
 * The turn is `interrupted` in the session log and has nothing to continue
 * from: `namzu drain` can only say so, and a headless `-c`, `-r` or `exec -r`
 * used to stop at "already has an interrupted turn". Nothing else would ever
 * close it, so the conversation stayed unusable without a terminal. The
 * terminal's own next prompt closes such a turn; this is the same step for a
 * caller that has no terminal.
 *
 * A turn that DID reach a checkpoint is left alone: it can be continued, and
 * dropping it would throw that work away without anybody saying so.
 */

import {
	type ProjectId,
	type SessionCheckpointStore,
	type SessionId,
	type SessionLog,
	type TenantId,
	type TopicId,
	type TurnId,
	loadTurnState,
} from '@namzu/sdk'

/** What the log and the store need to say whether a turn can be continued. */
export interface TurnCheckpointScope {
	readonly tenantId: TenantId
	readonly projectId: ProjectId
	readonly topicId: TopicId
	readonly sessionId: SessionId
}

/** Recorded on a turn closed this way. */
export const UNCHECKPOINTED_TURN_REASON =
	'The process running this turn stopped before its first checkpoint, so there was nothing to continue from; closed so the conversation can take its next turn.'

/**
 * Close `turnId` as abandoned when it has no checkpoint. Returns whether it
 * was closed: `false` means a checkpoint exists (the turn is continued with
 * `namzu drain`, or closed on purpose with `namzu drain --abandon`).
 */
export async function closeTurnWithoutCheckpoint(params: {
	readonly log: SessionLog
	readonly store: SessionCheckpointStore
	readonly scope: TurnCheckpointScope
	readonly turnId: TurnId
	readonly abandon: (turnId: TurnId, reason: string) => Promise<void>
}): Promise<boolean> {
	const state = await loadTurnState(params.log, params.store, {
		...params.scope,
		turnId: params.turnId,
	})
	if (state?.checkpointId) return false
	await params.abandon(params.turnId, UNCHECKPOINTED_TURN_REASON)
	return true
}

/**
 * `namzu drain` as a person can paste it: the home and the session are all
 * it needs, the rest it reads from the session's own log.
 */
export function drainCommandLine(home: string | undefined, sessionId: string): string {
	const store = home ? ` --store ${shellWord(home)}` : ''
	return `namzu drain${store} --session ${sessionId}`
}

function shellWord(value: string): string {
	return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

/** What a headless run says when the conversation already has an active turn and none was started. */
export function busyTurnMessage(
	busy: { readonly sessionId: string; readonly state: string; readonly activeTurnId: string },
	home: string | undefined,
): string {
	const drain = drainCommandLine(home, busy.sessionId)
	const prefix = `conversation ${busy.sessionId} already has ${busy.state === 'interrupted' ? 'an' : 'a'} ${busy.state} turn ${busy.activeTurnId}; nothing was started.`
	if (busy.state === 'running') return `${prefix} Wait for it to finish, then run this again.`
	return `${prefix} Continue it with \`${drain}\`, or close it without continuing with \`${drain} --abandon\`.`
}
