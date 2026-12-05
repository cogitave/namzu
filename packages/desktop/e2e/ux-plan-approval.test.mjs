import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

const plan = "# Add the welcome note\n\nWrite a short welcome in `welcome.txt`.\n";
const writePlan = {
	tool: "write",
	args: (messages) => {
		const path = JSON.stringify(messages).match(/at ([^"\\]+\/plans\/plan\.md)(?=[. ;])/u)?.[1];
		assert.ok(path, "the model received the session plan path");
		return { path, content: plan };
	},
};
const showPlan = { tool: "exit_plan_mode", args: {} };

for (const approve of [true, false]) {
	test(approve ? "approving a plan applies accept-edits to the next call" : "feedback keeps the conversation in Plan only", { timeout: 240000 }, async () => {
		const world = await createWorld({
			answerHistory: true,
			tabs: "hidden",
			rules: [{
				match: /prepare a welcome note/i,
				steps: [
					writePlan,
					showPlan,
					...(approve ? [{ tool: "write", args: { path: "welcome.txt", content: "Welcome!\n" } }] : []),
					{ text: approve ? "The welcome note is ready." : "I will revise the plan." },
				],
			}],
		});
		let failed = true;
		try {
			await launch(world);
			await openProject(world);
			await world.page.getByRole("button", { name: /^Permissions:/ }).click();
			await world.page.getByRole("menuitemradio", { name: /Plan only/ }).click();
			await expect(world.page.locator('[data-composer-permission="plan"]')).toBeVisible();
			await send(world, "Prepare a welcome note.");
			const card = world.page.getByRole("region", { name: "Plan approval" });
			await expect(card.getByRole("heading", { name: "Add the welcome note" })).toBeVisible({ timeout: 90000 });
			if (approve) {
				await card.getByRole("button", { name: "Yes, and auto-accept edits" }).click();
				await expect(world.page.locator('[data-composer-permission="accept-edits"]')).toBeVisible();
				await expect(world.page.getByText("The welcome note is ready.", { exact: true })).toBeVisible();
				assert.equal(await readFile(join(world.project, "welcome.txt"), "utf8"), "Welcome!\n");
			} else {
				await card.getByRole("textbox", { name: "What should change in the plan?" }).fill("Use a shorter greeting.");
				await card.getByRole("button", { name: "No, keep planning" }).click();
				await expect(world.page.getByText("I will revise the plan.", { exact: true })).toBeVisible();
				await expect(world.page.locator('[data-composer-permission="plan"]')).toBeVisible();
				assert.ok(world.model.requests.some(({ messages }) => JSON.stringify(messages).includes("Use a shorter greeting.")));
			}
			assert.deepEqual(world.faults ?? [], []);
			failed = false;
		} finally {
			await dispose(world, { failed });
		}
	});
}
