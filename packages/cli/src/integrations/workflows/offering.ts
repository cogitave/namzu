/**
 * The `workflow` tool: its name, the text
 * the model reads, and who may start a run.
 *
 * A workflow is a lot of work started on one decision, so the model is told
 * when it may call the tool; a host that can run one always lists it, as a
 * name to load in a default turn and as a ready tool under hypermode (the
 * model is gated by wording, not by the list).
 * The opt-in is the operator's keyword (`hypermode`, shown as a tag and
 * dropped with Alt+W), hypermode being on, or their own words. Pure.
 */

import { CONTINUE_RUN_GUIDANCE } from '../subagents/stop-guidance.js'

export const WORKFLOW_TOOL_NAME = 'workflow'

/**
 * The line under a launch row for background work (a workflow, an agent): it is
 * running, and where to follow it. `↓` from an empty composer reaches the
 * rows under the status line, and `/tasks` opens the same work as a screen.
 */
export const WORKFLOW_BACKGROUND_NOTE = 'Running in the background · follow it with ↓ or /tasks'

/** The tool's description, as the model reads it. */
export const WORKFLOW_TOOL_DESCRIPTION = [
	'Run a workflow: a short JavaScript program you write once that starts many subagents, in order and in parallel, and returns one value. It runs in the background: this call returns once the first agent is requested, and one message arrives when the run ends. A script that fails before it requests any agent is an error of this call, and one that finishes without any returns its result here. Call it only after an explicit opt-in: the operator\'s message included the keyword "hypermode" or "workflow" (a note confirms it), hypermode is on for the session (a note confirms it), the operator asked for a workflow or multi-agent orchestration in their own words, they named a saved workflow to run, or the person asked to continue or resume a run of this conversation (resumeFromRunId). For any other task, even one that would clearly benefit from parallelism, do not call it; for a single subagent or a small fan-out, use the Agent tool. When hypermode is on, that is a standing opt-in for every substantive task, except that on an unclear request you ask one question first, and you work alone only on a conversational or trivial turn.',
	'',
	'The script is confined: no files, no network, no commands, no timers, no imports. Its only power is agent(), which starts a subagent with the same tools, permissions, sandbox and budget the Agent tool gives. A prompt you pass is data for that subagent and cannot widen what it may do.',
	'',
	'The first statement must be a pure literal, with no variables, calls or spreads:',
	'export const meta = { name: "check-stale-settings", description: "Check each package for stale settings, then fix the safe ones", phases: [{ title: "Scan", detail: "one read-only agent per package, side by side" }, { title: "Fix", detail: "safe fixes only, one agent at a time" }] }',
	'The operator reads these words, so write them for a person. name: lower-case words joined by hyphens, a verb first, saying what the run does (at most 80 characters). description: one plain line, what will happen and to what, no method words (at most 500). phases: one entry per stage of the script, a title of one or two capitalised words, used letter for letter in phase() and opts.phase (case is ignored when matching, the declared spelling is shown), and a detail saying what the stage does and how it fans out (at most 300). Give every agent() a label of the form kind:target under 40 characters, such as scan:core, never the prompt: without one the row shows the first 60 characters of the prompt. log() lines are short facts with counts, and say what was left out whenever the script capped something.',
	'',
	'Then plain code. Everything below is a global:',
	'- agent(prompt, opts?) starts one subagent and resolves to its final text, or to a parsed value when opts.schema (a JSON Schema) is given, or to null when it failed or was skipped. Always handle null. opts: label (kind:target), phase (a phase title), schema, agentType ("general-purpose", "explore", "plan", or a project agent), model, effort. The subagent cannot see this conversation or your variables: put everything it needs in the prompt.',
	'- parallel([() => agent(...), ...]) starts every thunk now and resolves when all are done. A thunk that throws, or whose agent failed, becomes null in its place and the reason goes through log(), so filter the nulls (.filter(Boolean)). A mistake in the script itself (wrong agent() arguments, a bad schema, a non-function item) is not turned into null: it fails the whole run with an error, so fix the script.',
	'- pipeline(items, stage1, stage2, ...) runs one chain per item with no barrier between stages; a stage gets (prevResult, originalItem, index), where the first stage gets the item as prevResult, and an item whose stage gives null stops there. A stage that throws drops its item to null and the reason goes through log(), so filter the nulls; a misused hook in a stage fails the run, as in parallel().',
	'- phase(title) names the stage that the following agents belong to; inside parallel() or pipeline() pass opts.phase instead. Use the same titles as in meta.phases.',
	'- log(message) writes a progress line. args is exactly the JSON you pass in the args input of the call (undefined when you omit it). budget is { total, spent(), remaining() }: total is the token target the person typed (a standalone "+500k" in their message) or null when there is none; spent() is the tokens this run has used; remaining() is max(0, total - spent()), or Infinity with no target. The target is a hard ceiling: once spent() reaches total, agent() throws, so wrap loops in try/catch and guard them on budget.total (with no target remaining() is Infinity). Example: while (budget.total && budget.remaining() > 50_000) { ... }.',
	"- return the result as structured data, not excerpts: it is what you get back, capped at about 8000 characters. Return the full merged records (ids, file:line, verdicts, counts), never a truncated slice of each agent's report that you would then have to fetch agent by agent. When the full result would be larger than the cap, have agents write it to files and return the paths plus the counts.",
	'',
	'Scripts must be deterministic: the same inputs make the same agent() calls in the same order. Date.now(), new Date() with no argument and Math.random() throw (they break resume): pass a timestamp through args, and for N independent samples put the index in the label or prompt. new Date(x), Date.parse and Date.UTC work.',
	'',
	'Resuming: the receipt of a started run names a script file and the run id. To change the script, edit that file and call workflow again with {scriptPath, resumeFromRunId}; to continue a run that failed, was stopped or was cut off, do the same. Agents whose prompt and options are unchanged return their saved results without running; the first call that differs, failed or never ran starts running again, and so does everything after it. Saved results are in journal.jsonl in the run folder and can be empty, so read it before assuming there is something to recover. Resuming asks the operator, like a start, and a run that is still going cannot be resumed. ' +
		CONTINUE_RUN_GUIDANCE,
	'',
	'Limits: a handful of agents run at once (the cap comes from the configuration; usually up to 16) and at most 1000 start per run (fewer if configured); a script that asks for more fails, so give any loop a hard iteration cap. The script may be up to 256 KiB and args 64 KiB, but the operator reads the script before it starts, so keep it as short as it can be: loops over lists, shared helpers, prompts built from args. Put long per-agent instructions in a file the agents read.',
	'',
	'Design the script before you write it (this is the workflow guidance; there is no separate page to read first):',
	'- Two parallel units at least. A workflow earns its cost by running independent units side by side. When the work has fewer than two (one scope, one small fix, one file), do not start a workflow: say so in a sentence and do the work yourself. A script that would run a single agent is refused.',
	'- Measure first for find-all and audit jobs. Before writing the script, count the candidates per area with one cheap shell or search call (hits per package, files per folder), then size the split from the counts: split a heavy area further, merge the empty ones. Do not guess the split.',
	"- Give every agent a schema (opts.schema) and merge in code. Agents return structured records, not prose; the script dedupes, sorts and counts them with plain JavaScript. Never paste one agent's free text into another agent's prompt as the merge.",
	'- For "list every X with evidence", fan out one cheap verifier per candidate (a low effort agent that re-checks the cited site and returns confirmed or corrected), then return the verified records.',
	'',
	'Quality patterns, when hypermode is on or the task is large: adversarial verify (a second agent tries to disprove each finding), a judge panel (several agents score the same candidates, keep the consensus), loop until dry (repeat a sweep until a pass finds nothing new), and a completeness critic (a last agent lists what the others missed). Pick what fits; skip them for trivial or already verified work.',
	'',
	'Example call, one agent per package and one pass over what they found: {"script":"export const meta = { name: \\"check-stale-settings\\", description: \\"Check each package for stale settings\\", phases: [{ title: \\"Scan\\", detail: \\"one agent per package, side by side\\" }] }\\nconst found = await parallel(args.packages.map((p) => () => agent(\\"List stale settings in \\" + p, { label: \\"scan:\\" + p, phase: \\"Scan\\" })))\\nreturn found.filter(Boolean)","args":{"packages":["core","web"]}}.',
	'',
	'Once the operator approves the script the run goes on in the background: say in one sentence that it is running. When asked how it is going, read its state with one `agent_task_list` call (set `run_id`) or the running-work note, not the launch message, which is only a receipt, and say it is still running until its completion message has arrived. stop_task with the run id ends a run that no longer serves the task, not one that is only slow; what its agents already finished is kept, so resumeFromRunId continues it later.',
	'',
	'Before it starts the operator sees the name, description, phases, limits and the script, and approves or declines. If they decline, do not retry with the same script; ask what to change.',
].join('\n')

/**
 * Why a turn may not start a workflow, or `undefined` when it may.
 *
 * A workflow is reviewed before it starts, like a destructive call: someone
 * has to approve the script. A session set to run tools without asking
 * (bypass, or the unattended default) has already decided that.
 * Anything else with nobody to ask refuses, in words the model can pass on.
 */
export function workflowRefusal(turn: {
	readonly interactive: boolean
	readonly mode: string
}): string | undefined {
	if (turn.mode === 'auto' || turn.mode === 'bypass' || turn.interactive) return undefined
	return 'A workflow starts many agents on one decision, so a person has to approve it first. This session has nobody to ask and is not set to run without asking, so no workflow was started. Run it from the terminal, or start the session with --permission-mode bypass.'
}

/**
 * The script's text with comments and string or template literals blanked
 * out, so a prompt that mentions `agent(` is not counted as a call. This is
 * for counting, not for running.
 */
function codeOnly(script: string): string {
	let out = ''
	let i = 0
	while (i < script.length) {
		const c = script[i] as string
		const next = script[i + 1]
		if (c === '/' && next === '/') {
			while (i < script.length && script[i] !== '\n') i++
		} else if (c === '/' && next === '*') {
			const end = script.indexOf('*/', i + 2)
			i = end < 0 ? script.length : end + 2
		} else if (c === '"' || c === "'" || c === '`') {
			i++
			while (i < script.length && script[i] !== c) {
				if (script[i] === '\\') i++
				i++
			}
			i++
			out += '""'
		} else {
			out += c
			i++
		}
	}
	return out
}

const FANS_OUT =
	/(?<![\w$.])(?:parallel|pipeline)\s*\(|\bPromise\s*\.\s*(?:all|allSettled|race|any)\b|\bfunction\b|=>|\b(?:for|while|do)\b|\.(?:map|forEach|flatMap|reduce)\s*\(|\bArray\.from\b/

/**
 * Why a script is not worth a workflow, or `undefined` when it may run: it
 * has exactly one `agent(` call site and nothing that repeats or fans out
 * (`parallel`, `pipeline`, `Promise.all`, a loop, `.map`, `.forEach`,
 * `Array.from`, or any function or arrow, since a helper that wraps `agent(`
 * may be called many times), so it
 * can only ever run a single agent. A workflow of one is a subagent with a
 * review box and a large bill. A script with no `agent(` at all is left to
 * the runtime.
 */
export function singleAgentRefusal(script: string): string | undefined {
	const code = codeOnly(script)
	const calls = code.match(/(?<![\w$.])agent\s*\(/g)?.length ?? 0
	if (calls !== 1 || FANS_OUT.test(code)) return undefined
	return 'This script would run a single agent. A workflow is for two or more independent units run side by side; with one, it only adds a review step and cost. No workflow was started. Do the work yourself, or use the Agent tool for one subagent, and say in one sentence that the task has fewer than two parallel parts.'
}
