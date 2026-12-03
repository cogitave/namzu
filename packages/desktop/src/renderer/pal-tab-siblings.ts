import type { ConversationView } from '../shared/protocol.js'

/**
 * A Pal shows in one tab at a time. When one of its conversations is opened, any other tab of the
 * same Pal in the pane is a stale view of it and is closed, so "Open Kiro" never leaves two Kiro
 * tabs side by side. The conversations themselves are untouched.
 */
export function stalePalTabs(
	opened: Pick<ConversationView, 'id' | 'palId'>,
	groupTabs: readonly string[],
	conversations: readonly Pick<ConversationView, 'id' | 'palId'>[],
): string[] {
	if (!opened.palId) return []
	const owner = new Map(conversations.map((item) => [item.id, item.palId]))
	return groupTabs.filter((id) => id !== opened.id && owner.get(id) === opened.palId)
}

/** What a conversation holds that the person has not sent yet. */
export interface UnsentReader {
	draft(id: string): Promise<string>
	attachments(id: string): Promise<readonly unknown[]>
	/**
	 * The host's own answer for a tab this window is about to close: `gone` when it no longer has
	 * the tab. Preferred over `draft` and `attachments`, which the host refuses for such a tab: the
	 * page's copy of the layout lags the host's, so no check on the page is early enough.
	 */
	unsent?(id: string): Promise<'gone' | 'empty' | 'unsent'>
}

/**
 * The stale tabs that are safe to close. A tab with an unsent draft or attachments stays open,
 * and so does one that cannot be read: closing it could lose what the person wrote.
 *
 * `holds` says whether the pane still has the tab, as far as the page knows. It spares the reads
 * for a tab another flow has already closed. It cannot be exact, since the page's layout lags the
 * host's; when the reader has `unsent`, the host answers `gone` for a tab it no longer has, and
 * that is what makes the reads safe.
 */
export async function closableStaleTabs(
	stale: readonly string[],
	reader: UnsentReader,
	holds: (id: string) => boolean = () => true,
): Promise<string[]> {
	const empty = await Promise.all(
		stale.map(async (id) => {
			if (!holds(id)) return false
			try {
				if (reader.unsent) return (await reader.unsent(id)) === 'empty'
				const [draft, files] = await Promise.all([reader.draft(id), reader.attachments(id)])
				return draft.trim().length === 0 && files.length === 0
			} catch {
				return false
			}
		}),
	)
	return stale.filter((id, index) => empty[index] && holds(id))
}

/**
 * Closes the stale tabs that hold nothing unsent. Several flows can name the same tab (a new
 * conversation and a sidebar click in quick succession); `retiring` is the set of tabs a flow is
 * already reading or closing, so a second flow leaves them to the first instead of reading a tab
 * the first has just closed, which the host would refuse. The closes are started, not awaited: the
 * caller goes on while the pane settles, and a tab leaves `retiring` once its close has settled.
 *
 * A caller that is about to hand the composer to the person passes `settle`: a close in flight holds
 * the pane still and refuses typing until the host has answered, so a composer shown before that
 * lands would take the first keystrokes and lose them. With `settle` the promise resolves once every
 * close it started has settled. A close waits for the operations in flight in its pane, so a caller
 * inside one must not await it.
 */
export async function retireStaleTabs(options: {
	stale: readonly string[]
	reader: UnsentReader
	retiring: Set<string>
	holds: (id: string) => boolean
	close: (id: string) => Promise<unknown>
	settle?: boolean
}): Promise<void> {
	const mine = options.stale.filter((id) => !options.retiring.has(id) && options.holds(id))
	for (const id of mine) options.retiring.add(id)
	let closable: string[] = []
	try {
		closable = await closableStaleTabs(mine, options.reader, options.holds)
	} finally {
		for (const id of mine) if (!closable.includes(id)) options.retiring.delete(id)
	}
	const closes = closable.map((id) =>
		options
			.close(id)
			.catch(() => undefined)
			.finally(() => options.retiring.delete(id)),
	)
	if (options.settle) await Promise.all(closes)
}
