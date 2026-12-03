/** What a conversation tab holds that the person has not sent yet, as the host sees it. */
export type TabUnsent = 'gone' | 'empty' | 'unsent'

/**
 * Whether a tab this window is about to close holds anything unsent. The host's layout is the
 * authority on whether the window still has the tab: a tab it no longer has is answered `gone`
 * (nothing to read, nothing to close) instead of being refused, because the page's own copy of the
 * layout lags the host's and the page cannot know in time. The layout check and the start of the
 * reads happen in the same turn of the event loop, so the tab cannot leave between them.
 */
export async function unsentOfTab(
	tabId: unknown,
	deps: {
		holds(tabId: string): boolean
		draft(tabId: string): Promise<string>
		attachments(tabId: string): Promise<readonly unknown[]>
	},
): Promise<TabUnsent> {
	if (typeof tabId !== 'string' || !deps.holds(tabId)) return 'gone'
	const reads = Promise.all([deps.draft(tabId), deps.attachments(tabId)])
	const [draft, files] = await reads
	return draft.trim().length === 0 && files.length === 0 ? 'empty' : 'unsent'
}
