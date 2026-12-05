import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

test("a quiet model reply takes over the activity line after deferred tools load", { timeout: 180000 }, async () => {
	const world = await createWorld({
		rules: [
			{
				match: /load tools and reply/,
				steps: [
					{ tool: "search_tools", args: { query: "select:task_create" } },
					{ hold: "reply", text: "The reply arrived." },
				],
			},
		],
	});
	let failed = true;
	try {
		await launch(world);
		await openProject(world);
		await world.page.clock.install();
		await send(world, "load tools and reply");
		const activity = world.page.locator(".activity-trigger[data-live]");
		await expect(activity).toContainText("Waiting for the model reply", { timeout: 60000 });
		await world.page.clock.fastForward(120_000);
		await expect(activity).toContainText("Still waiting for the model reply");
		await expect(activity).toContainText(/[1-9]\d*m /);
		world.model.release("reply");
		await expect(world.page.getByText("The reply arrived.")).toBeVisible();
		await expect(activity).toHaveCount(0);
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
