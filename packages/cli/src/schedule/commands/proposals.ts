/**
 * `namzu schedule proposal list|show|accept|reject <job> [<id>]`: what a
 * scheduled run suggested for its own job.
 *
 * A proposal changes nothing by being filed. Accepting one hands it to the
 * ordinary edit (`namzu schedule edit`) with its ordinary confirmation on this
 * terminal, pinned to the revision the proposal was made on, so a job that was
 * edited since refuses it. There is no `--yes` here, and a run cannot reach
 * this command: the scheduled-run floor refuses every `schedule` subcommand but
 * the read-only ones, and the confirmation needs a person at a terminal.
 */

import { revealHiddenCharacters } from '@namzu/sdk'
import type { CommandContext } from '../../commands/types.js'
import { EXIT_OK, EXIT_USAGE } from '../../exit-codes.js'
import { sanitizeLine } from '../../integrations/notifications/desktop/sanitize.js'
import type { SchedulePaths } from '../paths.js'
import { editArgvFor, proposalProblem } from '../self-host.js'
import { appendHistory } from '../store/history.js'
import { findJob } from '../store/jobs.js'
import {
	type ScheduleProposal,
	ScheduleProposalError,
	isOpen,
	readProposals,
	removeProposal,
} from '../store/proposals.js'
import type { ScheduleJob } from '../types.js'
import { visibleScheduleMessage } from '../visible-source.js'
import { has, parseArgs, pathsFor, rejectExtraArguments } from './args.js'

export type EditRunner = (ctx: CommandContext, argv: readonly string[]) => Promise<number>

const USAGE = [
	'usage: namzu schedule proposal list <job> [--json]',
	'       namzu schedule proposal show <job> [<id>]',
	'       namzu schedule proposal accept <job> [<id>]',
	'       namzu schedule proposal reject <job> [<id>]',
].join('\n')

/** What a proposal would change, in words: each field as the run asked for it, quoted and bounded. */
export function proposalLines(proposal: ScheduleProposal, full: boolean): string[] {
	const c = proposal.changes
	const quote = (text: string, max: number) =>
		JSON.stringify(revealHiddenCharacters(sanitizeLine(text, max)))
	return [
		...(c.prompt !== undefined ? [`  prompt   ${quote(c.prompt, full ? 4_000 : 160)}`] : []),
		...(c.when !== undefined ? [`  when     ${quote(c.when, 200)}`] : []),
		...(c.budget?.maxIterations !== undefined ? [`  steps    ${c.budget.maxIterations}`] : []),
		...(c.budget?.tokenBudget !== undefined
			? [`  tokens   ${c.budget.tokenBudget === 0 ? 'no limit' : c.budget.tokenBudget}`]
			: []),
		...(c.budget?.timeoutMs !== undefined ? [`  timeout  ${c.budget.timeoutMs} ms`] : []),
	]
}

function describe(job: ScheduleJob, proposal: ScheduleProposal, full: boolean): string[] {
	const stale = !isOpen(proposal, job.revision)
	return [
		`${proposal.id}  from run ${proposal.runId}, ${proposal.at}${stale ? `  STALE: the job was edited since (revision ${proposal.baseRevision}, now ${job.revision}); it cannot be accepted` : ''}`,
		`  reason   ${JSON.stringify(revealHiddenCharacters(sanitizeLine(proposal.reason, 500)))}`,
		...proposalLines(proposal, full),
	]
}

export async function proposalCommand(
	ctx: CommandContext,
	argv: readonly string[],
	edit: EditRunner,
): Promise<number> {
	const args = parseArgs(argv, ['home', 'json!'])
	const [verb, ref, id] = args.positionals
	if (rejectExtraArguments(ctx, args, verb === 'list' ? 2 : 3)) return EXIT_USAGE
	if (
		args.unknown.length > 0 ||
		!ref ||
		!['list', 'show', 'accept', 'reject'].includes(verb ?? '')
	) {
		ctx.formatter.error({
			message: `${args.unknown.length > 0 ? `unknown option: ${args.unknown.join(', ')}\n` : ''}${USAGE}`,
		})
		return EXIT_USAGE
	}
	const paths: SchedulePaths = pathsFor(args)
	try {
		const job = findJob(paths, ref)
		const proposals = readProposals(paths, job.id)
		if (verb === 'list') {
			if (has(args, 'json') || ctx.formatter.name !== 'text') {
				const payload = {
					v: 1,
					job: { id: job.id, name: job.name, revision: job.revision },
					proposals: proposals.map((p) => ({ ...p, open: isOpen(p, job.revision) })),
				}
				ctx.formatter.print(
					ctx.formatter.name === 'text' ? JSON.stringify(payload, null, 2) : payload,
				)
				return EXIT_OK
			}
			ctx.formatter.print(
				visibleScheduleMessage(
					proposals.length === 0
						? `${job.name} has no proposals waiting.`
						: [
								`${job.name}: ${proposals.length} proposal${proposals.length === 1 ? '' : 's'} from its own runs (nothing has changed; you decide)`,
								...proposals.flatMap((p) => describe(job, p, false)),
							].join('\n'),
				),
			)
			return EXIT_OK
		}
		let chosen: ScheduleProposal | undefined
		if (id !== undefined) {
			const hits = proposals.filter((p) => p.id.startsWith(id))
			if (hits.length > 1)
				throw new ScheduleProposalError(
					`"${id}" matches ${hits.length} proposals; give more of the id`,
				)
			chosen = hits[0]
			if (!chosen) {
				ctx.formatter.error({ message: `${job.name} has no proposal "${id}"` })
				return 1
			}
		} else if (proposals.length === 1) {
			chosen = proposals[0]
		} else if (proposals.length === 0) {
			ctx.formatter.info(`${job.name} has no proposals waiting.`)
			return verb === 'show' ? EXIT_OK : 1
		} else {
			ctx.formatter.error({
				message: `${job.name} has ${proposals.length} proposals; name one: namzu schedule proposal ${verb} ${job.name} <id>`,
			})
			return EXIT_USAGE
		}
		if (!chosen) return 1
		if (verb === 'show') {
			ctx.formatter.print(
				visibleScheduleMessage(
					[
						'This is a suggestion from a scheduled run of the job, not something you wrote. The run may have been misled by what it read, so read each field before accepting.',
						...describe(job, chosen, true),
					].join('\n'),
				),
			)
			return EXIT_OK
		}
		if (verb === 'reject') {
			removeProposal(paths, job.id, chosen.id)
			appendHistory(paths, job.id, {
				v: 1,
				kind: 'job',
				at: new Date().toISOString(),
				action: 'proposal-rejected',
				by: 'cli',
				detail: `proposal ${chosen.id} from run ${chosen.runId}`,
			})
			ctx.formatter.print({
				text: `Rejected proposal ${chosen.id} for ${job.name}.`,
				id: chosen.id,
			})
			return EXIT_OK
		}
		// accept
		if (!isOpen(chosen, job.revision)) {
			ctx.formatter.error({
				message: `Proposal ${chosen.id} was made on revision ${chosen.baseRevision} and ${job.name} is at ${job.revision} now, so it is refused. Reject it, and let a later run propose again.`,
			})
			return 1
		}
		const problem = proposalProblem(paths, ctx.config, job, chosen.changes, new Date())
		if (problem) {
			ctx.formatter.error({ message: `Proposal ${chosen.id} cannot be accepted: ${problem}` })
			return 1
		}
		ctx.formatter.info(
			visibleScheduleMessage(
				[
					`Proposal ${chosen.id}, filed by run ${chosen.runId}; the run's own reason:`,
					...describe(job, chosen, true).slice(1),
				].join('\n'),
			),
		)
		const code = await edit(ctx, [
			job.name,
			...editArgvFor(chosen.changes),
			`--expect-revision=${chosen.baseRevision}`,
			'--home',
			paths.home,
		])
		if (code !== EXIT_OK) return code
		removeProposal(paths, job.id, chosen.id)
		appendHistory(paths, job.id, {
			v: 1,
			kind: 'job',
			at: new Date().toISOString(),
			action: 'proposal-accepted',
			by: 'cli',
			detail: `proposal ${chosen.id} from run ${chosen.runId}, confirmed on this terminal`,
		})
		return EXIT_OK
	} catch (error) {
		ctx.formatter.error({
			message: visibleScheduleMessage(error instanceof Error ? error.message : String(error)),
		})
		return error instanceof ScheduleProposalError ? EXIT_USAGE : 1
	}
}
