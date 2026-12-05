export interface SignInStart {
	attemptId: string
	kind: 'url' | 'device-code'
	url: string
	code?: string
	expiresAt: number
}

export type SignInStatus =
	| { state: 'pending' | 'connected' }
	| { state: 'expired' | 'cancelled' | 'failed'; reason: string }
