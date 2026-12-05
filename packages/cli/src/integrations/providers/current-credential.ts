import type { DetectedProvider } from './discover.js'
import {
	CredentialWithdrawnError,
	ensureFreshAnthropicCredential,
	readSubscriptionCredential,
} from './oauth.js'

/** Serialize rotations and reread the admitted owner when an auxiliary client is built. */
export function createCurrentCredentialReader() {
	let tail: Promise<void> = Promise.resolve()
	return (
		detected: DetectedProvider | null,
		signal?: AbortSignal,
	): Promise<DetectedProvider | null> => {
		if (detected?.entry.id !== 'anthropic' || !detected.oauth) {
			signal?.throwIfAborted()
			return Promise.resolve(detected)
		}
		const oauth = detected.oauth
		const work = tail.then(async () => {
			signal?.throwIfAborted()
			const origin = oauth.origin ?? 'keychain'
			const credential = readSubscriptionCredential(origin, oauth.sourcePath)
			if (!credential) throw new CredentialWithdrawnError()
			// Keychain credentials remain owner-refreshed; only reread that source.
			const current =
				origin === 'keychain'
					? credential
					: await ensureFreshAnthropicCredential(
							credential.accessToken,
							{ ...oauth, ...credential, origin },
							signal,
						)
			signal?.throwIfAborted()
			if (current.expiresAt !== undefined && current.expiresAt <= Date.now()) {
				throw new CredentialWithdrawnError(
					'The subscription credential is still expired after renewal. Retry when its owner has refreshed it, or sign in with /login.',
				)
			}
			return {
				...detected,
				apiKey: current.accessToken,
				oauth: {
					origin,
					sourcePath: oauth.sourcePath,
					refreshToken: current.refreshToken,
					expiresAt: current.expiresAt,
					scopes: current.scopes,
				},
			}
		})
		tail = work.then(
			() => {},
			() => {},
		)
		return work
	}
}
