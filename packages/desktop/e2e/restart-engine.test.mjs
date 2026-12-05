import assert from "node:assert/strict";
import { existsSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, historySeenBy, launch, openProject, send } from "./harness.mjs";
import { ALLOWED } from "./log-allowlist.mjs";

const T = 60_000;
const EARLIER = "Remember the blue notebook.";
const RETRY = "What did I ask you to remember?";

test("restarts a project from the timeout notice and reads its earlier history", { timeout: 180_000 }, async () => {
	const world = await createWorld({
		rules: [
			{ match: /what did i ask/i, steps: [{ text: "The blue notebook." }] },
			{ match: /remember the blue notebook/i, steps: [{ text: "I will remember it." }] },
		],
	});
	const hold = join(world.root, "hang-host");
	world.env = { NAMZU_E2E_HANG_HOST_FILE: hold };
	let watcher;
	let failed = true;
	try {
		await launch(world);
		await openProject(world);
		await send(world, EARLIER);
		await expect(world.page.getByText("I will remember it.")).toBeVisible({ timeout: T });
		await expect(world.page.getByRole("button", { name: "Copy reply" })).toBeVisible({ timeout: T });

		await world.page.locator(".project-row").first().click({ button: "right" });
		await expect(world.page.getByRole("menuitem", { name: "Restart engine" })).toBeVisible();
		await world.page.keyboard.press("Escape");

		// Advance just the model-selection request's deadline, after the host receives that request.
		await world.app.evaluate(() => {
			const set = globalThis.setTimeout;
			const clear = globalThis.clearTimeout;
			globalThis.setTimeout = (callback, delay, ...args) => {
				if (delay !== 30_000 || !new Error().stack.includes("Operator.selectProvider"))
					return set(callback, delay, ...args);
				const timer = set(() => {}, 2 ** 31 - 1);
				globalThis.setTimeout = set;
				globalThis.expireRestartTestRequest = () => {
					clear(timer);
					callback(...args);
				};
				return timer;
			};
		});
		writeFileSync(hold, "");
		const hung = new Promise((resolve) => {
			watcher = watch(world.root, () => {
				if (!existsSync(hold)) resolve();
			});
		});
		await send(world, RETRY);
		await hung;
		watcher.close();
		await world.app.evaluate(() => {
			globalThis.expireRestartTestRequest();
			delete globalThis.expireRestartTestRequest;
		});

		await expect(world.page.locator(".toast-title", { hasText: /engine for .* did not answer/i })).toBeVisible({ timeout: T });
		await world.page.evaluate(() => {
			window.restartTestReady = new Promise((resolve) => {
				const unsubscribe = window.namzu.onEvent((event) => {
					if (event.kind !== "connection" || event.project.name !== "project" || event.project.status !== "ready")
						return;
					unsubscribe();
					resolve();
				});
			});
		});
		await world.page.locator(".toast-action", { hasText: "Restart engine" }).click();
		await world.page.evaluate(() => window.restartTestReady);
		await expect(world.page.locator(".message-text", { hasText: EARLIER })).toBeVisible();
		await send(world, RETRY);
		await expect(world.page.getByText("The blue notebook.", { exact: true })).toBeVisible({ timeout: T });
		assert.equal(historySeenBy(world.model.requests.at(-1), EARLIER).copies, 1);
		assert.deepEqual(world.faults, []);
		failed = false;
	} finally {
		watcher?.close();
		await dispose(world, {
			failed,
			allow: [
				...ALLOWED,
				{
					source: "main",
					pattern: /Error occurred in handler for 'namzu:selectProvider': Error: Namzu did not answer\./,
					reason: "The deliberately unanswered request is delivered to the window as a timeout.",
				},
			],
		});
	}
});
