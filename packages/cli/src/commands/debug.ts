/**
 * `namzu debug startup` — what the last starts of Namzu spent their time on.
 *
 * Reads the start-up record (`startup-record.ts`): one line per interactive,
 * `exec` or `-p` start, kept in `<namzu home>/logs/startup.jsonl`, the last
 * twenty. It prints them as a plain table with the slowest step of each start
 * named first, or as JSON (`--json`). Nothing is measured here and nothing is
 * written: it only reads.
 */

import { EXIT_OK, EXIT_USAGE } from '../exit-codes.js'
import {
	KEEP_STARTS,
	type SpanRow,
	type StartRecord,
	readStartRecords,
	slowestFirst,
	startupRecordDir,
} from '../startup-record.js'
import type { CommandDef } from './types.js'

const HELP = `namzu debug — look at how Namzu itself behaves

Usage:
  namzu debug startup [--last <n>] [--spans] [--json]

Times are milliseconds. The record holds step names and times only and is kept
in the logs folder of the Namzu home. NAMZU_STARTUP_RECORD=off stops it.`

export interface DebugStartupArgs {
	readonly last: number
	readonly spans: boolean
	readonly json: boolean
}

/** `undefined` for arguments the command does not take. */
export function parseDebugStartupArgs(args: readonly string[]): DebugStartupArgs | undefined {
	let last = 10
	let spans = false
	let json = false
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as string
		if (arg === '--json') json = true
		else if (arg === '--spans') spans = true
		else if (arg === '--last' || arg.startsWith('--last=')) {
			let value: string | undefined
			if (arg === '--last') {
				i += 1
				value = args[i]
			} else value = arg.slice('--last='.length)
			if (value === undefined || !/^[1-9]\d?$/.test(value)) return undefined
			last = Number(value)
			if (last > KEEP_STARTS) return undefined
		} else return undefined
	}
	return { last, spans, json }
}

const two = (n: number): string => String(n).padStart(2, '0')

function when(iso: string): string {
	const at = new Date(iso)
	if (Number.isNaN(at.getTime())) return iso.slice(0, 19)
	return `${at.getUTCFullYear()}-${two(at.getUTCMonth() + 1)}-${two(at.getUTCDate())} ${two(at.getUTCHours())}:${two(at.getUTCMinutes())}:${two(at.getUTCSeconds())}`
}

const ms = (value: number): string => String(Math.round(value))

function stepList(record: StartRecord, count: number): string {
	const rows = slowestFirst(record).filter((row) => row[0] !== 'ready')
	if (rows.length === 0) return 'no timed step'
	return rows
		.slice(0, count)
		.map((row) => `${row[0]} ${ms(row[2])}`)
		.join(' · ')
}

/** The table, newest first. */
export function renderStartups(records: readonly StartRecord[], showSpans: boolean): string {
	if (records.length === 0) {
		return [
			'No starts are recorded yet. Start Namzu once (or run `namzu exec`) and ask again.',
			'If it still shows nothing, NAMZU_STARTUP_RECORD may be off, or the Namzu home may not exist yet.',
			'',
		].join('\n')
	}
	const newest = [...records].reverse()
	const rows = newest.map((record) => ({
		when: when(record.at),
		mode: record.wsl ? `${record.mode} (WSL)` : record.mode,
		ready: record.readyMs === null ? 'not ready' : ms(record.readyMs),
		steps: stepList(record, 3),
		record,
	}))
	const width = (pick: (row: (typeof rows)[number]) => string, head: string): number =>
		Math.max(head.length, ...rows.map((row) => pick(row).length))
	const w = {
		when: width((r) => r.when, 'start (UTC)'),
		mode: width((r) => r.mode, 'mode'),
		ready: width((r) => r.ready, 'ready ms'),
	}
	const line = (a: string, b: string, c: string, d: string): string =>
		`${a.padEnd(w.when)}  ${b.padEnd(w.mode)}  ${c.padStart(w.ready)}  ${d}`
	const out: string[] = [
		`The last ${rows.length} start${rows.length === 1 ? '' : 's'}, newest first. Times are milliseconds; 0 is when the process started.`,
		'',
		line('start (UTC)', 'mode', 'ready ms', 'slowest steps first'),
	]
	for (const row of rows) {
		out.push(line(row.when, row.mode, row.ready, row.steps))
		if (showSpans) {
			for (const span of row.record.spans) out.push(`    ${spanLine(span)}`)
		}
	}
	out.push('')
	return out.join('\n')
}

function spanLine(span: SpanRow): string {
	const [name, start, duration, count] = span
	const times = duration > 0 ? `at ${ms(start)}, ${ms(duration)} long` : `at ${ms(start)}`
	return `${name}: ${times}${count !== undefined && count > 1 ? `, ${count} times` : ''}`
}

/** The starts as the JSON answer: newest first, each with its steps slowest first. */
export function startupsJson(records: readonly StartRecord[]): unknown {
	return {
		schemaVersion: 1,
		starts: [...records].reverse().map((record) => ({
			at: record.at,
			mode: record.mode,
			cli: record.cli,
			platform: record.platform,
			wsl: record.wsl,
			outcome: record.outcome,
			readyMs: record.readyMs,
			spans: record.spans.map(([name, startMs, durationMs, count]) => ({
				name,
				startMs,
				durationMs,
				count: count ?? 1,
			})),
			slowest: slowestFirst(record)
				.filter((row) => row[0] !== 'ready')
				.map((row) => row[0]),
		})),
	}
}

export const debugCommand: CommandDef = {
	name: 'debug',
	description:
		'Look at how Namzu itself behaves; `startup` shows what the last starts spent time on',
	passThrough: true,
	help: HELP,
	actions: [
		{
			path: ['startup'],
			summary: 'Show recent starts, newest first, and what each step spent time on.',
			flags: [
				{
					flag: '--last <n>',
					description: `Number of starts to show (1 to ${KEEP_STARTS}, default 10).`,
				},
				{
					flag: '--spans',
					description: 'Show when each step began and how long it ran.',
				},
				{ flag: '--json', description: 'Print the starts as JSON.' },
			],
			example: 'namzu debug startup --last 3',
		},
	],
	handler: async ({ ctx, rawArgs }) => {
		const [area, ...rest] = rawArgs
		const parsed = area === 'startup' ? parseDebugStartupArgs(rest) : undefined
		if (parsed === undefined) {
			ctx.formatter.error({ message: HELP })
			return EXIT_USAGE
		}
		const dir = startupRecordDir()
		const records = dir === null ? [] : readStartRecords(dir, parsed.last)
		if (parsed.json) {
			const { createFormatter } = await import('../output/index.js')
			createFormatter('json', { quiet: false }).print(startupsJson(records))
		} else if (ctx.formatter.name === 'text') {
			ctx.formatter.print({ text: renderStartups(records, parsed.spans) })
		} else {
			ctx.formatter.print(startupsJson(records))
		}
		return EXIT_OK
	},
}
