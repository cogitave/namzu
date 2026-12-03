import type { ProjectCompareReply } from '../shared/protocol.js'

/** What the person is told when a read of the changes ran past its bound; the host answers it as `{ op: 'slow' }`. */
export const SLOW_COMPARE_MESSAGE = 'Reading the changes took too long.'

/**
 * The host answers an expected slow read with a value so it is not logged as an error. The pane
 * handles a failed read in one place, so a slow answer is turned back into the same failure it
 * showed before: the same sentence, and the same retry on the next refresh.
 */
export function unlessSlow(reply: ProjectCompareReply | null): ProjectCompareReply | null {
	if (reply?.op === 'slow') throw new Error(SLOW_COMPARE_MESSAGE)
	return reply
}
