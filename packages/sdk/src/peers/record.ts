/**
 * The live-session registry record (design §1.2): one JSON file per
 * participating session, written into a hardened runtime directory's
 * `sessions/` subdirectory (`resolvePeerRuntimeDir`, `dir.ts`).
 *
 * Kept separate from `registry.ts` (which reads and writes these files) so
 * `client.ts` can depend on the record SHAPE without depending on file I/O,
 * and `registry.ts` can depend on `client.ts` (to ping a peer for liveness)
 * without a cycle.
 *
 * @experimental
 */

import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
	PEER_PROTOCOL_VERSION,
	PeerRefSchema,
	PeerSessionKindSchema,
	PeerSessionStateSchema,
} from './protocol.js'

/** Bumped only if the on-disk record shape changes incompatibly. */
export const PEER_RECORD_VERSION = 1

/**
 * One exchange this terminal took part in: who with (their short reference), which way
 * it went, and when. Never the text, never a size: a host that draws who is talking to
 * whom needs nothing more, and a record is readable by every process of the user.
 */
export const PeerExchangeSchema = z
	.object({
		with: PeerRefSchema,
		dir: z.enum(['in', 'out']),
		at: z.number().int().nonnegative(),
	})
	.strict()

export type PeerExchange = z.infer<typeof PeerExchangeSchema>

/** The most recent exchanges a record keeps, newest last. A burst between two reads of a record is not lost for four or fewer. */
export const PEER_TRAIL_MAX = 4

/** The most agent rows a record carries; a session with more says nothing about the rest. */
export const PEER_AGENTS_MAX = 40

/**
 * One row of a session's own agents: a workflow, an agent, a teammate or a background shell
 * task, flat with the id of its parent (a workflow's agents name the workflow). A host that
 * draws the tree needs a state, a name, one line of detail and a start time and nothing else:
 * never a prompt, a transcript or a command's output.
 */
export const PeerAgentNodeSchema = z
	.object({
		id: z.string().min(1).max(64),
		/** Absent for a row directly under the session. */
		parent: z.string().min(1).max(64).optional(),
		kind: z.enum(['workflow', 'agent', 'teammate', 'task']),
		state: z.enum(['needs-you', 'working', 'finished', 'idle', 'failed', 'stopped']),
		name: z.string().max(80),
		detail: z.string().max(160).optional(),
		/** When it started or last changed state (epoch ms); the host shows its age. */
		since: z.number().int().nonnegative(),
	})
	.strict()

export type PeerAgentNode = z.infer<typeof PeerAgentNodeSchema>

export const PeerRecordSchema = z
	.object({
		v: z.literal(PEER_RECORD_VERSION),
		sessionId: z.string().min(1),
		/** First 6 hex characters of `sha256(sessionId)`; disambiguates a colliding display name. */
		ref: PeerRefSchema,
		pid: z.number().int().positive(),
		startedAt: z.number().int().nonnegative(),
		kind: PeerSessionKindSchema,
		/** Absent until the operator or the host sets one; the display name then falls back (design §1.2). */
		title: z.string().optional(),
		cwd: z.string().min(1),
		/** The host's own permission-mode vocabulary; the SDK does not constrain its spelling. */
		permissionMode: z.string().min(1),
		state: PeerSessionStateSchema,
		acceptsMessages: z.boolean(),
		address: z.string().min(1),
		token: z.string().min(1),
		protocol: z.literal(PEER_PROTOCOL_VERSION),
		cliVersion: z.string(),
		/** The slot a spaces host gave this terminal at launch; how the host finds its own sessions. */
		hostSlot: z.string().min(1).max(128).optional(),
		/** The conversation this terminal is on, once it has one. */
		conversationId: z.string().min(1).optional(),
		/** The label of the non-default account the conversation is bound to; absent for the default. */
		account: z.string().min(1).optional(),
		/** True while the bound account is out of allowance and the terminal is waiting for a choice. */
		limited: z.boolean().optional(),
		/** When the allowance is expected back (epoch ms); absent when the provider did not say. */
		limitedUntil: z.number().int().positive().optional(),
		/** The latest exchanges with other terminals, newest last; absent for a terminal that has had none or does not report them. */
		trail: z.array(PeerExchangeSchema).max(PEER_TRAIL_MAX).optional(),
		/** The session's own agents, workflows, teammates and background tasks, for a host that draws them as a tree; written inside a workspaces host, or in a plain terminal after its first left arrow, at most once a second. */
		agents: z.array(PeerAgentNodeSchema).max(PEER_AGENTS_MAX).optional(),
		/** One line of what the session is on: the question it waits on, else the last line of its latest reply; at most 160 characters, never the prompt. Written where `agents` is. */
		detail: z.string().max(160).optional(),
		/** A role another machine (or the person) set for this session; descriptive only, never a permission. */
		role: z.string().min(1).max(500).optional(),
		/** The name of the machine that set the role. */
		roleBy: z.string().min(1).max(80).optional(),
		roleAt: z.number().int().nonnegative().optional(),
		/** `kind: 'run'` only: the name of the scheduled job this run belongs to. */
		jobName: z.string().min(1).max(64).optional(),
		/** `kind: 'run'` only: the id of this run. */
		runId: z.string().min(1).max(128).optional(),
	})
	.strict()

/**
 * The reader's view of a record: the same fields, but a key this build does
 * not know is dropped instead of failing the whole record. A record written by
 * a newer build (extra optional fields) stays visible to an older reader.
 * Writers keep using the strict `PeerRecordSchema`.
 */
export const PeerRecordReaderSchema = PeerRecordSchema.extend({
	// A list that does not fit its schema drops only the list, never the whole session.
	agents: z
		.preprocess((value) => {
			const parsed = z.array(PeerAgentNodeSchema).max(PEER_AGENTS_MAX).safeParse(value)
			return parsed.success ? parsed.data : undefined
		}, z.array(PeerAgentNodeSchema).max(PEER_AGENTS_MAX).optional())
		.optional(),
	// A line that does not fit (too long, not a string) drops only the line, never the whole session.
	detail: z
		.preprocess((value) => {
			const parsed = z.string().max(160).safeParse(value)
			return parsed.success ? parsed.data : undefined
		}, z.string().max(160).optional())
		.optional(),
}).strip()

export type PeerRecord = z.infer<typeof PeerRecordSchema>

const PEER_REF_HEX_LENGTH = 6

/** `ref`: the first 6 hex characters of `sha256(sessionId)`, for a short, stable, collision-resistant tag. */
export function derivePeerRef(sessionId: string): string {
	return createHash('sha256').update(sessionId, 'utf8').digest('hex').slice(0, PEER_REF_HEX_LENGTH)
}
