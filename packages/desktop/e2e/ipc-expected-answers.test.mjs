// An expected refusal (a conversation that is not open, a tab that belongs to no window here) crosses the real
// IPC wire as a value: the window gets the same words as before, Electron logs no handler error for it,
// and the diagnostics record is ipc_expected. A real fault (a malformed request) still rejects and is
// still logged. Real Electron app, real ipcMain.handle. No network, no paid model.
// Run: pnpm --filter @namzu/desktop build && cd packages/desktop && xvfb-run -a node --test e2e/ipc-expected-answers.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch } from "./harness.mjs";
import { ALLOWED } from "./log-allowlist.mjs";

const HANDLER_ERROR = /Error occurred in handler for 'namzu:(\w+)'/;
// The one line this flow is meant to produce: a malformed request is a fault, and Electron logs it.
const FAULT = {
	source: "main",
	pattern: /Error occurred in handler for 'namzu:setConversationUnread'.*Invalid conversation\./s,
	files: ["ipc-expected-answers.test.mjs"],
	reason: "the flow sends a malformed conversation id on purpose, to prove a real fault still rejects and is logged",
};

/** What the window's own API says for a call: the message it rejected with, or undefined if it resolved. */
const reject = (world, method, ...args) =>
	world.page.evaluate(
		async ([name, values]) => {
			try {
				await window.namzu[name](...values);
				return undefined;
			} catch (error) {
				return error instanceof Error ? error.message : String(error);
			}
		},
		[method, args],
	);

const handlerLines = (world) =>
	(world.logs ?? []).filter((entry) => entry.source === "main" && HANDLER_ERROR.test(entry.text));

test("expected refusals cross the wire as values; a real fault still rejects and is logged", { timeout: 280000 }, async () => {
	const world = await createWorld();
	let failed = true;
	try {
		await launch(world);

		const notOpen = await reject(world, "setConversationUnread", "conversation-that-is-not-open", true);
		const noTerminal = await reject(world, "writeTerminal", "terminal-gone", "viewer-1", "x");
		// Sending a screen recording when none is waiting (a project draft owner skips the tab-ownership check): the refusal is the recording's own words, and no screen is captured.
		const noRecording = await reject(world, "recordingSend", "project:no-such-project", undefined);
		assert.equal(notOpen, "That conversation is not open.", "the window gets the words it always got");
		assert.equal(noRecording, "Your recording expired before it was sent. Record again.", "a recording that is not waiting is refused in its own words");
		assert.equal(noTerminal, "This conversation moved to another window. Open it there to continue.", "a tab this window does not own is refused in words");

		const fault = await reject(world, "setConversationUnread", 7, true);
		assert.equal(fault, "Invalid conversation.", "a real fault still rejects, with its message");

		// Stderr arrives by event; wait for the fault's line, which was written after the two refusals.
		await expect.poll(() => handlerLines(world).length).toBeGreaterThan(0);
		const lines = handlerLines(world).map((entry) => entry.text);
		assert.equal(lines.length, 1, `only the fault is logged, got:\n${lines.join("\n")}`);
		assert.match(lines[0], /Invalid conversation\./);
		assert.doesNotMatch(lines.join("\n"), /not open|moved to another window|recording expired/);

		const records = readFileSync(join(world.userData, "logs", "desktop.ndjson"), "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line));
		const expected = records.filter((record) => record.eventName === "namzu.desktop.ipc_expected");
		// Diagnostics names only the operations it knows; the terminal call is recorded under "unknown".
		const operations = expected.map((record) => record.attributes?.["namzu.desktop.operation"]);
		assert.deepEqual(operations, ["setConversationUnread", "unknown", "unknown"], "one ipc_expected record for each refusal, none for the fault");
		const failedOps = records.filter((record) => record.eventName === "namzu.desktop.ipc_failed").map((record) => String(record.attributes?.["namzu.desktop.operation"]));
		assert.ok(failedOps.includes("setConversationUnread"), "the fault is recorded as ipc_failed");

		assert.deepEqual(world.faults, [], "the renderer raised no uncaught errors");
		failed = false;
	} finally {
		await dispose(world, { failed, allow: [...ALLOWED, FAULT] });
	}
});
