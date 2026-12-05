/**
 * `namzu schedule <verb>`: scheduled jobs that run while namzu is closed.
 * Each verb lives in `../schedule/commands/`. See docs/cli/scheduled-tasks.md
 * and docs/cli/scheduler-service.md.
 */

import { EXIT_USAGE } from '../exit-codes.js'
import { ScheduleUsageError } from '../schedule/commands/args.js'
import { applyTarget } from '../schedule/service/target.js'
import { withTerminationHandling } from '../termination.js'
import { SCHEDULE_ACTIONS } from './actions/schedule.js'
import type { CommandDef, CommandHandlerArgs } from './types.js'

export const SCHEDULE_HELP = [
	'Usage: namzu schedule <command> [options]',
	'',
	'Jobs that run later in a folder while namzu is closed: a model prompt, a',
	'fixed script, or a script that decides whether to wake the model. Model',
	'runs open conversations you can /resume; pure scripts use no model.',
	'Every run is recorded in the job’s history and may send a notification.',
	'',
	'Jobs',
	'  add <name> --when <spec> --permissions <preset|file.json>',
	'      [--kind agent|script|script+agent] --prompt <text>|--prompt-file <file>',
	'      [--script <text>|--script-file <file> --shell bash|sh|powershell [--script-timeout 2m]]',
	'      [--gate <command>|--gate-file <file> [--gate-shell bash|sh] [--gate-timeout 30s]]',
	'      [--child-provider <id> …]',
	'      [--folder <dir>] [--unmatched park|deny|allow] [--execution host|sandbox]',
	'      [--tz <zone>] [--expires <in 7d|at 2026-12-31 17:00>] [--model <provider>/<model>] [--token-budget <n>]',
	'      [--max-iterations <n>] [--timeout 30m] [--wait-for-provider 10m] [--save-grace 30s]',
	'      [--approval-ttl 7d] [--keep-sessions 20] [--pause-after-failures 5]',
	'      [--deliver-to <session>] [--add-dir <dir>] [--notify-summary] [--notify-finished true|false]',
	'      [--paused] [--yes]',
	'      [--allow-unattended-host]',
	'      [--browser <profile> --browser-site <site>=read|ask|act … [--browser-headed]]',
	'  edit <job> [same options]     Change a job (it is confirmed again);',
	'      --browser-site <site>=none takes a site off, --no-browser the whole grant,',
	'      --no-gate drops the gate, --expires never drops the expiry,',
	'      --delivery none drops the result delivery',
	'  confirm <job> [--paused]      Confirm a job on this terminal',
	'  say <job> <text>              Tell a running job something now; it reads it at its next step. With no run',
	'      in progress, or a job that reads no messages, it is left as a note for the next run',
	'  edit <job> --messages off|person|peers   Whether a run reads messages while it works (default person)',
	'  note <job> <text> [--sticky]  Leave information for the job’s next run (up to 8 notes of 2 KiB;',
	'      read once by that run, or by every run with --sticky; they grant it no permission)',
	'  note list <job> | note remove <job> <id>',
	'  edit <job> ... --pending      While a run is in progress, stage the edit and confirm it when the run ends',
	'  pending show|apply|drop <job> A staged edit: look at it, confirm it now, or throw it away',
	'  proposal list|show|accept|reject <job> [<id>]',
	'      Changes a run of the job suggested for itself; nothing changes until you accept one here,',
	'      with the ordinary edit and its confirmation',
	'  list [--json]                 Jobs, next run, last result',
	'  show <job> [--json]           One job in full, with its recent history',
	'  history <job> [--limit 20] [--json]',
	'  pause <job> | resume <job>    Paused occurrences are skipped, not caught up',
	'  remove <job> [--yes] [--force]',
	'  run <job>                     Run once now; the schedule is untouched',
	'  prune [--job <j>] [--older-than 30d] [--delete] [--yes]',
	'  Every job command takes --service <name> to act on that service’s home,',
	'  e.g. namzu schedule pause nightly --service autodev',
	'',
	'The scheduler service',
	'  service install [<name>] [--platform auto|systemd-user|launchd|windows-task|wsl-windows-task]',
	'          [--home <dir>] [--at-boot] [--dry-run]',
	'      With a <name>, the service keeps its home in the Namzu folder: ~/.namzu/services/<name>.',
	'      Without one, it is the scheduler of the current home.',
	'  service move <name> [--dry-run] [--wait 10m]   Bring an installed service’s home into',
	'      ~/.namzu/services/<name> (refused while a run is in progress)',
	'  service list [--json]         Installed services: name, home, platform, state',
	'  service uninstall [<name>] [--keep-data | --purge-data] [--wait 10m | --interrupt-runs]',
	'  service status [<name>] [--json]   Exit 0 healthy, 69 not running, 2 not installed',
	'  service start [<name>] | service stop [<name>]   Through the service manager',
	'  service logs [<name>] [--follow] [--job <j>] [--since 1h] [--run <id> --job <j>]',
	'  service daemon                Run the scheduler in this process',
	'  A <name> picks a service from `service list` and acts on its home, as if',
	'  NAMZU_HOME were set to it; without one, the current NAMZU_HOME is used.',
	'',
	'--when takes "every 30m", "0 9 * * 1-5" (cron, in --tz), "at 2026-09-24 09:00",',
	'"at 09:00" or "in 2h". Presets: read-only (read, glob, grep, ls; everything',
	'else denied, including bash) and edit-in-folder (also edit and write; bash',
	'waits for you). For pure scripts, use a JSON permission set with empty',
	'rules and unmatched deny; read-only refuses every script command.',
	'Neither reaches the network. Allows come only from the job; a deny in any',
	'config file still holds.',
	'',
	'--gate is a command that runs first: the model is called only when it exits',
	'0 and prints something; otherwise the run is skipped and costs nothing.',
	'',
	'--child-provider names a provider besides the job’s own that the run’s helpers',
	'may use, signed in from the job’s own home. A helper that asks for a provider',
	'not named there does not start.',
	'',
	'--save-grace is how long the run’s helpers (subagents, teammates) still working',
	'get to commit or write their work once the run is stopping, before they are',
	'cancelled; default 30s, 0 cancels at once. The run’s turn stops that much',
	'before --timeout, so the grace sits inside the time limit, not after it.',
	'',
	'--browser lets a run drive the browser profile you signed in with',
	'`namzu browser login <profile> <url>`, on the listed sites only: read opens',
	'and reads, act also clicks and types, ask waits for you before each change',
	'(needs --unmatched park). Every other site is denied. A page that needs you',
	'(a sign-in, a CAPTCHA) stops the run and notifies you. No window unless',
	'--browser-headed.',
	'',
	'A job is confirmed by a person, on a terminal or in the TUI (/schedule).',
	'Without a terminal, --yes creates it inert until someone confirms it.',
	'',
	'Exit codes: 0 done, 1 failed, 2 not installed, 64 wrong arguments,',
	'69 the scheduler is not running, 75 another scheduler owns this home.',
].join('\n')

/** Old spellings that no longer run; each names the one new spelling. */
const RENAMED: Readonly<Record<string, string>> = {
	'run-now': 'namzu schedule run <job>',
	install: 'namzu schedule service install',
	uninstall: 'namzu schedule service uninstall',
	status: 'namzu schedule service status',
	start: 'namzu schedule service start',
	stop: 'namzu schedule service stop',
	logs: 'namzu schedule service logs',
}

const dispatchSchedule = withTerminationHandling<CommandHandlerArgs>(
	async ({ ctx, rawArgs }, termination) => {
		const [verb, ...rest] = rawArgs
		const add = () => import('../schedule/commands/add.js')
		const list = () => import('../schedule/commands/list.js')
		const notes = () => import('../schedule/commands/notes.js')
		const lifecycle = () => import('../schedule/commands/lifecycle.js')
		const service = () => import('../schedule/commands/service.js')
		// A job command's `--service <name>` runs it on that service's home.
		// `byName`: with no `--service` and no `--home`, the job is looked for by name
		// in this home and in every installed service's home.
		const onService = async (
			act: (argv: string[]) => Promise<number>,
			byName = false,
			keywords: readonly string[] = [],
		) => {
			let args = rest
			let found = false
			const ref = keywords.includes(rest[0] ?? '') && rest.length > 1 ? rest[1] : rest[0]
			if (
				byName &&
				ref !== undefined &&
				!ref.startsWith('--') &&
				!rest.some((a) => a === '--service' || a.startsWith('--service=')) &&
				!rest.some((a) => a === '--home' || a.startsWith('--home='))
			) {
				const homes = await import('../schedule/service/homes.js')
				const { resolveNamzuHome } = await import('../integrations/state/home.js')
				let located: ReturnType<typeof homes.locateJob> | undefined
				try {
					located = homes.locateJob(ref, resolveNamzuHome())
				} catch {
					// the verb reports the same problem in its own words
				}
				if (located?.kind === 'several') {
					ctx.formatter.error({ message: homes.severalLine(ref, located.at) })
					return EXIT_USAGE
				}
				if (located?.kind === 'found' && located.at.service) {
					args = [...rest, '--service', located.at.service]
					found = true
				}
			}
			const targeted = applyTarget(ctx, args, 'flag', true, found)
			if ('code' in targeted) return targeted.code
			try {
				return await act(targeted.argv)
			} finally {
				targeted.restore()
			}
		}
		switch (verb) {
			case 'add':
				return onService(async (a) => (await add()).addCommand(ctx, a))
			case 'edit':
				return onService(async (a) => (await add()).editCommand(ctx, a), true)
			case 'confirm':
				return onService(async (a) => (await add()).confirmCommand(ctx, a), true)
			case 'say':
				return onService(
					async (a) => (await import('../schedule/commands/say.js')).sayCommand(ctx, a),
					true,
				)
			case 'note':
				return onService(async (a) => (await notes()).noteCommand(ctx, a), true, [
					'list',
					'remove',
					'add',
				])
			case 'pending':
				return onService(
					async (a) =>
						(await import('../schedule/commands/pending.js')).pendingCommand(
							ctx,
							a,
							(await add()).editCommand,
						),
					true,
					['show', 'apply', 'drop'],
				)
			case 'proposal':
				return onService(
					async (a) =>
						(await import('../schedule/commands/proposals.js')).proposalCommand(
							ctx,
							a,
							(await add()).editCommand,
						),
					true,
					['list', 'show', 'accept', 'reject'],
				)
			case 'list':
			case 'ls':
				return onService(async (a) => (await list()).listCommand(ctx, a))
			case 'show':
				return onService(async (a) => (await list()).showCommand(ctx, a), true)
			case 'history':
				return onService(async (a) => (await list()).historyCommand(ctx, a), true)
			case 'pause':
				return onService(async (a) => (await lifecycle()).pauseCommand(ctx, a, false), true)
			case 'resume':
				return onService(async (a) => (await lifecycle()).pauseCommand(ctx, a, true), true)
			case 'remove':
			case 'rm':
				return onService(async (a) => (await lifecycle()).removeCommand(ctx, a), true)
			case 'run':
				return onService(async (a) => (await lifecycle()).runNowCommand(ctx, a), true)
			case 'prune':
				return onService(async (a) => (await lifecycle()).pruneCommand(ctx, a))
			case 'service':
				switch (rest[0]) {
					case 'list':
						return (await service()).listCommand(ctx, rest.slice(1))
					case 'status':
					case 'start':
					case 'stop':
					case 'logs':
					case 'uninstall': {
						const targeted = applyTarget(ctx, rest.slice(1), 'word', false)
						if ('code' in targeted) return targeted.code
						try {
							switch (rest[0]) {
								case 'status':
									return await (await service()).statusCommand(ctx, targeted.argv)
								case 'start':
								case 'stop':
									return await (await service()).startStopCommand(ctx, targeted.argv, rest[0])
								case 'logs':
									return await (await import('../schedule/commands/logs.js')).logsCommand(
										ctx,
										targeted.argv,
									)
								default:
									return await (await service()).uninstallCommand(
										ctx,
										targeted.argv,
										targeted.target?.name,
									)
							}
						} finally {
							targeted.restore()
						}
					}
					case 'move': {
						const [, target, ...more] = rest
						return (await service()).moveCommand(
							ctx,
							more,
							target !== undefined && !target.startsWith('--') ? target : undefined,
						)
					}
					case 'install':
						return (await service()).installCommand(ctx, rest.slice(1))
					case 'daemon':
						termination.dispose()
						return (await service()).daemonCommand(ctx, rest.slice(1))
					default:
						ctx.formatter.error({
							message: rest[0]
								? `unknown schedule service command: ${rest[0]}`
								: 'a schedule service command is required: install, move, list, uninstall, status, start, stop, logs or daemon',
						})
						return EXIT_USAGE
				}
			// The one old spelling that still runs: a service installed before the
			// keyword grammar starts `schedule daemon`, and must keep working until
			// it is reinstalled.
			case 'daemon':
				termination.dispose()
				return (await service()).daemonCommand(ctx, rest)
			case '__fire':
				return (await service()).fireCommand(ctx, rest, termination)
			default: {
				const renamed = verb ? RENAMED[verb] : undefined
				if (renamed) {
					ctx.formatter.error({ message: `This command is now \`${renamed}\`.` })
					return EXIT_USAGE
				}
				ctx.formatter.error({
					message: verb ? `unknown schedule command: ${verb}` : 'a schedule command is required',
				})
				ctx.formatter.print({ text: SCHEDULE_HELP })
				return EXIT_USAGE
			}
		}
	},
)

export const scheduleCommand: CommandDef = {
	name: 'schedule',
	description: 'Scheduled jobs that run while namzu is closed, and the service that runs them',
	passThrough: true,
	help: SCHEDULE_HELP,
	actions: SCHEDULE_ACTIONS,
	async handler(args) {
		try {
			return await dispatchSchedule(args)
		} catch (error) {
			if (!(error instanceof ScheduleUsageError)) throw error
			args.ctx.formatter.error({ message: error.message })
			return EXIT_USAGE
		}
	},
}
