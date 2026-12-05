// NAMZU_DESKTOP_CLI for the e2e world: patch fetch so the chat-completions driver talks to
// the scripted local server, then hand over to the real CLI. Electron strips
// NODE_OPTIONS from its own environment, so a --require preload cannot be used.
import { appendFileSync, existsSync, unlinkSync, watch, writeFileSync } from "node:fs";
import { createRequire, register } from "node:module";
import { basename, dirname, join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
// A flow that walks the Pal computer row through its setup states answers `namzu computer ...` from a
// script instead of an engine. Only that command is answered; everything else is the real CLI.
if (process.argv[2] === "computer" && process.env.NAMZU_E2E_COMPUTER_SCRIPT) {
	const { runComputerStandIn } = await import("./computer-stand-in.mjs");
	await runComputerStandIn(process.argv.slice(3), process.env.NAMZU_E2E_COMPUTER_SCRIPT);
	process.exit(0);
}
// A flow about an engine that does not know the hooks question: `namzu hooks` is answered as an
// unknown command would be. Only that command changes; everything else is the real CLI.
if (process.argv[2] === "hooks" && process.env.NAMZU_E2E_NO_HOOKS_COMMAND) {
	process.stderr.write("unknown command: hooks\n");
	process.exit(2);
}
createRequire(import.meta.url)("./redirect-fetch.cjs");
// The world reads what the engine host wrote to stderr after the flow, to fail on an error line (log-check.mjs).
if (process.env.NAMZU_E2E_STDERR_FILE) {
	const write = process.stderr.write.bind(process.stderr);
	process.stderr.write = (chunk, ...rest) => {
		try {
			appendFileSync(process.env.NAMZU_E2E_STDERR_FILE, typeof chunk === "string" ? chunk : Buffer.from(chunk));
		} catch {}
		return write(chunk, ...rest);
	};
}
// A flow about the sign-in card for a page in the Browser pane: the engine that would say so is not under
// test here, so the one answer that carries a handoff is rewritten to name the pane. Nothing else changes.
if (process.env.NAMZU_E2E_HANDOFF_WINDOW === "pane") {
	const write = process.stdout.write.bind(process.stdout);
	process.stdout.write = (chunk, ...rest) => {
		const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
		if (!text.includes('"handoff"')) return write(chunk, ...rest);
		const lines = text.split("\n").map((line) => {
			if (!line.includes('"handoff"')) return line;
			try {
				const message = JSON.parse(line);
				const handoff = message?.result?.handoff;
				if (handoff) {
					handoff.window = "pane";
					delete handoff.loginCommand;
				}
				return JSON.stringify(message);
			} catch {
				return line;
			}
		});
		return write(lines.join("\n"), ...rest);
	};
}

// A flow about time (an idle conversation, an expiry) moves the engine's clock with a preload of its
// own, named here, instead of waiting. Nothing else changes; without the variable the clock is real.
if (process.env.NAMZU_E2E_CLOCK_PRELOAD) createRequire(import.meta.url)(process.env.NAMZU_E2E_CLOCK_PRELOAD);
// A flow that needs a Pal computer on a machine with no container engine asks for a stand-in:
// the optional sandbox package is answered by a small module whose guest is a recorder. Nothing
// else about the CLI changes; without the variable the real package is used.
if (process.env.NAMZU_E2E_PAL_COMPUTER === "fake" || process.env.NAMZU_E2E_PAL_COMPUTER === "fake-fails")
	register(pathToFileURL(join(here, "fake-pal-computer-hooks.mjs")).href);
// A flow about a browser window asks for a computer whose only window is a browser: the optional
// computer-use package keeps everything but its host. Nothing else changes.
if (process.env.NAMZU_E2E_BROWSER_COMPUTER === "1")
	register(pathToFileURL(join(here, "fake-browser-computer-hooks.mjs")).href);
// A flow that needs a slow answer asks for it: the first per-conversation provider read is held back, as
// a busy machine holds it, so a change of model made meanwhile overtakes it. Nothing else changes.
const holdMs = Number(process.env.NAMZU_E2E_HOLD_FIRST_PROVIDER_READ_MS ?? 0);
if (holdMs > 0) {
	let held = false;
	const emit = process.stdin.emit.bind(process.stdin);
	process.stdin.emit = (event, ...args) => {
		const text = event === "data" ? String(args[0]) : "";
		if (!held && /namzu\/providers\/status/.test(text) && /sessionId/.test(text)) {
			held = true;
			setTimeout(() => emit(event, ...args), holdMs);
			return true;
		}
		return emit(event, ...args);
	};
}
// A flow that needs projects to answer at times it controls asks for gates: a request for this
// folder's connection status (`connect`) or conversation list (`list`) waits while the file
// `<gate dir>/<folder>.<kind>.hold` exists, and goes through the moment the flow deletes it. The
// wait is a file-system event, never a timer. `.held` and `.done` files tell the flow where the
// request is. Nothing else changes.
const gateDir = process.env.NAMZU_E2E_GATE_DIR;
if (gateDir) {
	const folder = basename(process.cwd());
	const kinds = { connect: /namzu\/project\/status/, list: /namzu\/conversations\/list/ };
	const emit = process.stdin.emit.bind(process.stdin);
	process.stdin.emit = (event, ...args) => {
		const text = event === "data" ? String(args[0]) : "";
		for (const [kind, pattern] of Object.entries(kinds)) {
			const hold = join(gateDir, `${folder}.${kind}.hold`);
			if (!pattern.test(text) || !existsSync(hold)) continue;
			// Watching starts before the request is announced, so a release cannot slip past it.
			let released = false;
			const release = () => {
				if (released || existsSync(hold)) return;
				released = true;
				watcher.close();
				writeFileSync(join(gateDir, `${folder}.${kind}.done`), "");
				emit(event, ...args);
			};
			const watcher = watch(gateDir, release);
			writeFileSync(join(gateDir, `${folder}.${kind}.held`), "");
			release();
			return true;
		}
		return emit(event, ...args);
	};
}
// The restart flow makes one project host ignore requests from the next model selection onward.
const hang = process.env.NAMZU_E2E_HANG_HOST_FILE;
if (hang) {
	let hung = false;
	const emit = process.stdin.emit.bind(process.stdin);
	process.stdin.emit = (event, ...args) => {
		if (event !== "data") return emit(event, ...args);
		if (hung) return true;
		if (String(args[0]).includes("namzu/providers/select") && existsSync(hang)) {
			hung = true;
			unlinkSync(hang);
			return true;
		}
		return emit(event, ...args);
	};
}
// A flow can withdraw the chosen route between a catalogue read and model selection.
const withdrawRoute = process.env.NAMZU_E2E_WITHDRAW_ROUTE_FILE;
if (withdrawRoute) {
	const emit = process.stdin.emit.bind(process.stdin);
	process.stdin.emit = (event, ...args) => {
		if (event === "data" && existsSync(withdrawRoute)) {
			const text = String(args[0]);
			const refused = text.replace(
				/("method":"namzu\/providers\/select","params":\{[^\n]*?"provider":)"[^"]*"/g,
				'$1"withdrawn-provider"',
			);
			if (refused !== text) args[0] = Buffer.isBuffer(args[0]) ? Buffer.from(refused) : refused;
		}
		return emit(event, ...args);
	};
}
const bin = join(here, "../../cli/dist/bin.js");
await import(pathToFileURL(bin).href);
