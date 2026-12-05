import type { DesktopSendOptions } from './protocol.js'

/** Default only after main has established conversation ownership. */
export function resolveComposerSendOptions(
	options: Omit<DesktopSendOptions, 'attachmentIds'> | undefined,
	palId?: string,
): Omit<DesktopSendOptions, 'attachmentIds'> {
	return {
		...(options?.speed ? { speed: options.speed } : {}),
		...(options?.effort ? { effort: options.effort } : {}),
		...(typeof options?.hypermode === 'boolean' ? { hypermode: options.hypermode } : {}),
		permissionMode: options?.permissionMode ?? (palId ? 'auto' : 'prompt'),
	}
}
