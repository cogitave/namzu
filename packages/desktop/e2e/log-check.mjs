// Collects what the app logs while a flow runs and decides, at the end of the flow, whether any of it is a fault.
// Collection is by event (page console, the app process's stderr, a file the engine host appends to);
// nothing here waits on a clock. The decision is made once, when the flow ends.
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ALLOWED } from "./log-allowlist.mjs";

/** Where the engine host of this world appends its stderr (see cli-entry.mjs). */
export const engineStderrFile = (world) => join(world.root, "engine-stderr.log");

/** Sort one engine or main stderr line: "error", "warning" or "info". */
export function classifyLine(line) {
	try {
		const record = JSON.parse(line);
		if (record && typeof record === "object" && typeof record.severityText === "string") {
			const level = record.severityText.toLowerCase();
			if (level === "error" || level === "fatal") return "error";
			if (level === "warn" || level === "warning") return "warning";
			return "info";
		}
	} catch {}
	const pretty = line.match(/^\[\d{4}-\d{2}-\d{2}T[^\]]+\]\s+\[(DEBUG|INFO|WARN|ERROR)\]/);
	if (pretty) {
		if (pretty[1] === "ERROR") return "error";
		return pretty[1] === "WARN" ? "warning" : "info";
	}
	if (/\b(error|exception|unhandled|uncaught|zoderror|fatal)\b/i.test(line)) return "error";
	return "info";
}

/** Start collecting for a launched world. Returns nothing; lines land in world.logs. */
export function collectLogs(world) {
	world.logs ??= []; // a relaunch keeps what the first run logged
	const add = (source, level, text) => {
		if (text) world.logs.push({ source, level, text: String(text).trim() });
	};
	world.app.context().on("console", (message) => {
		const type = message.type();
		if (type === "error") add("renderer", "error", message.text());
		else if (type === "warning") add("renderer", "warning", message.text());
	});
	let pending = "";
	const stderr = world.app.process().stderr;
	const flush = () => {
		if (pending.trim()) add("main", classifyLine(pending), pending);
		pending = "";
	};
	// Settled when the pipe has closed, so a trailing line without a newline and the last writes of a
	// shutdown are in world.logs before the flow is judged.
	world.logsSettled ??= [];
	world.logsSettled.push(
		new Promise((resolve) => {
			if (!stderr || stderr.destroyed) return resolve();
			stderr.once("close", () => {
				flush();
				resolve();
			});
		}),
	);
	stderr?.on("data", (chunk) => {
		pending += chunk.toString("utf8");
		const lines = pending.split("\n");
		pending = lines.pop() ?? "";
		for (const line of lines) if (line.trim()) add("main", classifyLine(line), line);
	});
}

function engineLines(world) {
	const file = engineStderrFile(world);
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => ({ source: "engine", level: classifyLine(line), text: line.trim() }));
}

/** The test file this process is running (node --test starts one process per file). */
const runningFile = () => basename(process.argv[1] ?? "");

const allowed = (entry, allow, file = runningFile()) =>
	allow.some(
		(rule) =>
			rule.source === entry.source &&
			rule.pattern.test(entry.text) &&
			(rule.files === undefined || rule.files.includes(file)),
	);

/** What the flow logged: errors that are not allowed, and the warnings (reported, never failing). */
export function reviewLogs(world, allow = ALLOWED) {
	const all = [...(world.logs ?? []), ...engineLines(world)];
	return {
		failures: all.filter((entry) => entry.level === "error" && !allowed(entry, allow)),
		warnings: all.filter((entry) => entry.level === "warning" && !allowed(entry, allow)),
	};
}

const show = (entries) => entries.map((e) => `  [${e.source}] ${e.text}`).join("\n");

/** Print warnings; throw when an error was logged that the allow-list does not name. */
export function checkLogs(world, allow = ALLOWED) {
	const { failures, warnings } = reviewLogs(world, allow);
	if (warnings.length) console.error(`e2e: ${warnings.length} warning line(s) logged (not failing):\n${show(warnings)}`);
	if (failures.length)
		throw new Error(
			`the app logged ${failures.length} error line(s) the flow did not expect (allow-list: e2e/log-allowlist.mjs):\n${show(failures)}`,
		);
}

