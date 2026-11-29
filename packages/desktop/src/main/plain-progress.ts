import { type AcpSessionUpdate, plainTerminalText } from '@namzu/sdk'

/**
 * The engine reports a running command's output as the command printed it,
 * escape codes included. The window shows text, so a tool update leaves the
 * main process with its progress message already plain: colour and link codes
 * gone, a progress bar at its last frame. Every other update is returned as is.
 */
export function withPlainProgress(update: AcpSessionUpdate): AcpSessionUpdate {
	if (update.kind !== 'tool_call' || !update.progress) return update
	const message = plainTerminalText(update.progress.message)
	return message === update.progress.message
		? update
		: { ...update, progress: { ...update.progress, message } }
}
