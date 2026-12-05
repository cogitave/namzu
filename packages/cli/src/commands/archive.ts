/** List, archive and restore conversations in the current project. */

import { EXIT_OK, EXIT_USAGE } from '../exit-codes.js'
import { displayConversationTitle } from '../integrations/sessions/display-title.js'
import {
	archiveConversation,
	closeSessions,
	listActiveConversations,
	listArchived,
	openSessions,
	unarchiveConversation,
} from '../integrations/sessions/store.js'
import { terminalDisplayText } from '../tui/terminal-display.js'
import { ARCHIVE_ACTIONS } from './actions/small.js'
import { parseConversationId } from './conversation-id.js'
import type { CommandDef } from './types.js'

const HELP = `namzu archive — list, archive and restore conversations in this folder

Usage:
  namzu archive list [--page <n>]
  namzu [--format json] archive active [--page <n>]
  namzu archive add <conversation-id>
  namzu archive restore <conversation-id>

Lists up to 100 conversations per page. Restoring makes the conversation
available to namzu resume <conversation-id>.
The history remains in the same project. No files are deleted.\n`

export const archiveCommand: CommandDef = {
	name: 'archive',
	description: 'List, archive or restore conversations in this project',
	passThrough: true,
	help: HELP,
	actions: ARCHIVE_ACTIONS,
	handler: async ({ ctx, rawArgs }) => {
		const [verb = 'list', ...operands] = rawArgs
		let page = 1
		let id: ReturnType<typeof parseConversationId> | undefined
		try {
			if (verb === 'list' || verb === 'active') {
				const [option, value, extra] = operands
				if (option !== undefined) {
					if (option !== '--page') throw new Error(`Unexpected argument ${JSON.stringify(option)}.`)
					if (value === undefined) throw new Error('--page takes a page number.')
					if (!/^[1-9]\d*$/.test(value) || Number(value) > 1_000_000)
						throw new Error(
							`Invalid page ${JSON.stringify(value)}. Use an integer from 1 to 1000000.`,
						)
					if (extra !== undefined) throw new Error(`Unexpected argument ${JSON.stringify(extra)}.`)
					page = Number(value)
				}
			} else if (verb === 'restore' || verb === 'add') {
				const [value, extra] = operands
				if (value === undefined) throw new Error(`${verb} takes a conversation ID.`)
				if (extra !== undefined) throw new Error(`Unexpected argument ${JSON.stringify(extra)}.`)
				id = parseConversationId(value)
			} else {
				throw new Error(`Unknown archive action ${JSON.stringify(verb)}.`)
			}
		} catch (cause) {
			ctx.formatter.error({
				message: `${(cause as Error).message} Run namzu archive --help for usage.`,
			})
			return EXIT_USAGE
		}
		let sessions: Awaited<ReturnType<typeof openSessions>> | undefined
		try {
			sessions = await openSessions(process.cwd())
			if (id === undefined) {
				const offset = (page - 1) * 100
				if (verb === 'active') {
					const conversations = (await listActiveConversations(sessions, 100, offset)).map(
						({ id, title }) => ({ id, title }),
					)
					const text = conversations.length
						? conversations
								.map(({ id, title }) => `${displayConversationTitle(title)} (${id})`)
								.join('\n')
						: `No active conversations on page ${page} in this project.`
					ctx.formatter.print({ page, conversations, text: terminalDisplayText(text) })
					return EXIT_OK
				}
				const conversations = await listArchived(sessions, 100, offset)
				const text =
					conversations.length === 0
						? `No archived conversations on page ${page} in this project.`
						: conversations
								.map((entry) => `${entry.id}  ${displayConversationTitle(entry.title)}`)
								.join('\n')
				ctx.formatter.print({ page, conversations, text: terminalDisplayText(text) })
				return EXIT_OK
			}
			if (verb === 'add') {
				await archiveConversation(sessions, id)
				ctx.formatter.print({
					id,
					text: `Archived ${id}. Restore it with namzu archive restore ${id}.`,
				})
				return EXIT_OK
			}
			await unarchiveConversation(sessions, id)
			ctx.formatter.print({
				id,
				text: `Restored ${id}. Open it with namzu resume ${id}.`,
			})
			return EXIT_OK
		} catch (cause) {
			ctx.formatter.error({
				message: terminalDisplayText(cause instanceof Error ? cause.message : String(cause)),
			})
			return EXIT_USAGE
		} finally {
			if (sessions) closeSessions(sessions)
		}
	},
}
