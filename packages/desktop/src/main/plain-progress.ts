import { type AcpSessionUpdate, plainTerminalText } from '@namzu/sdk'

/**
 * The engine reports a running command's output as the command printed it,
 * escape codes included. The window shows text, so a tool update leaves the
 * main process with its progress message already plain: colour and link codes
 * gone, a progress bar at its last frame; progress that is only codes is dropped. Every other update is returned as is.
 */
export function withPlainProgress(update: AcpSessionUpdate): AcpSessionUpdate {
	if (update.kind !== 'tool_call' || !update.progress) return update
	const message = plainTerminalText(update.progress.message)
	if (message === update.progress.message) return update
	// Codes with no text (a spinner clearing its line) say nothing: leave the
	// row's last real line alone rather than replace it with an empty one.
	if (message.trim() === '') {
		const { progress: _dropped, ...rest } = update
		return rest as AcpSessionUpdate
	}
	return { ...update, progress: { ...update.progress, message } }
}
