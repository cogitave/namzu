// The model asks to turn computer use on ("Turn on computer use?"), the person chooses "Turn on" and sends, and
// the next message can use the computer. Real Electron, real CLI host, scripted model, a stand-in computer whose
// only window is a browser (nothing of the owner's desktop is touched).
// Run: pnpm --filter @namzu/desktop build && cd packages/desktop && xvfb-run -a node --test e2e/computer-use-offer.test.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

const T = 60000;

function flow(name, body) {
	test(name, { timeout: 240000 }, async () => {
		const world = await createWorld({
			providers: [{ id: "anthropic", model: "claude-sonnet-5-5" }],
			messagesRules: [
				{
					match: /turn it on/i,
					steps: [
						{ tool: "request_computer_use", args: { reason: "I need to read a window on your screen." } },
						{ text: "Computer use is on. Send me a message and I will start." },
					],
				},
				{
					match: /list the windows/i,
					steps: [
						{ tool: "search_tools", args: { query: "select:computer_use" } },
						{ tool: "computer_use", args: { type: "list_windows" } },
						{ text: "Listed the windows." },
					],
				},
			],
		});
		world.log = join(world.root, "clicks.jsonl");
		world.env = { NAMZU_E2E_BROWSER_COMPUTER: "1", NAMZU_E2E_BROWSER_LOG: world.log };
		let failed = true;
		try {
			await launch(world);
			await openProject(world);
			await body(world);
			assert.deepEqual(world.faults ?? [], [], "the renderer raised no uncaught errors");
			failed = false;
		} finally {
			await dispose(world, { failed });
		}
	});
}

const card = (w) => w.page.getByRole("region", { name: "A question from Namzu" });
const toolNames = (request) => (request.tools ?? []).map((tool) => tool.name);

flow("choosing Turn on writes the setting, and the next message has the computer tool", async (w) => {
	await send(w, "Please turn it on");
	await expect(card(w)).toContainText("Turn on computer use?", { timeout: T });
	const before = w.messages.requests.length;
	assert.ok(
		w.messages.requests.every((request) => !toolNames(request).includes("computer_use")),
		"the computer tool is not offered while the switch is off",
	);
	await card(w).locator('[role="radio"], [role="checkbox"]').filter({ hasText: "Turn on" }).click();
	await card(w).getByRole("button", { name: /^Send/ }).click();
	await expect(w.page.getByText("Computer use is on. Send me a message and I will start.")).toBeVisible({ timeout: T });
	const config = join(w.home, "config.yaml");
	assert.ok(existsSync(config), "the person's own config file was written");
	assert.match(readFileSync(config, "utf8"), /computerUse:\s*\n\s*enabled: true/);
	await expect(w.page.getByRole("button", { name: "Stop" })).toHaveCount(0, { timeout: T });
	// The next message: the computer tool is offered, and the model's use of it is not refused.
	await send(w, "Now list the windows");
	// Each computer action is the person's to accept; accept until the model's last words show.
	const act = w.page.getByRole("region", { name: "Permission to act" });
	const access = w.page.getByRole("region", { name: "Use of an app" });
	await expect
		.poll(
			async () => {
				if (await w.page.getByText("Listed the windows.").first().isVisible()) return true;
				if (await access.count()) await access.getByRole("button", { name: "Allow", exact: true }).click();
				else if (await act.count()) await act.getByRole("button", { name: "Accept", exact: true }).click();
				return false;
			},
			{ timeout: T },
		)
		.toBe(true);
	const offered = w.messages.requests.slice(before).some((request) => toolNames(request).includes("computer_use"));
	assert.ok(offered, "computer_use is in the tool list of a request after the yes");
});
