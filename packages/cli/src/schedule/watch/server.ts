/**
 * What a watch pins about the tool server it listens to. The server's name
 * is a pointer into a settings file, so the confirmation covers what the
 * name pointed at: a digest of the whole definition, and a line a person can
 * read (its command or address, never its environment or headers).
 */

import { createHash } from 'node:crypto'
import type { McpServerSpec } from '../../integrations/mcp/servers.js'
import { sanitizeLine } from '../../integrations/notifications/desktop/sanitize.js'
import { stableStringify } from '../store/jobs.js'

/** A digest of the server's definition, secrets included (one way), for a comparison. */
export function serverSpecDigest(spec: McpServerSpec): string {
	return createHash('sha256').update(stableStringify(spec)).digest('hex')
}

/** One line saying what the server is, for the confirmation: where it runs, never what it is given. */
export function describeServer(spec: McpServerSpec): string {
	if (spec.url) return sanitizeLine(`address ${spec.url}`, 200)
	if (spec.command) {
		return sanitizeLine(`runs ${[spec.command, ...(spec.args ?? [])].join(' ')}`, 200)
	}
	return 'unknown'
}
