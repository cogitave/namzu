import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

for (const key of ["Escape", "Enter"]) {
	test(`answering a permission card with ${key} returns focus to the message box`, { timeout: 90000 }, async () => {
		const world = await createWorld({
			rules: [{
				match: /show the folder/i,
				steps: [
					{ tool: "bash", args: { command: "echo approval-test > approval.txt" }, hold: "command" },
					{ text: "Done." },
				],
			}],
		});
		let failed = true;
		try {
			await launch(world);
			await openProject(world);
			await send(world, "Show the folder");
			const { page } = world;
			const box = page.getByRole("textbox", { name: "Message Namzu" });
			await expect(box).toHaveValue("");
			await box.click();
			await expect(box).toBeFocused();
			world.model.release("command");

			const card = page.getByRole("region", { name: "Permission to act" });
			const accept = card.getByRole("button", { name: "Accept", exact: true });
			await expect(accept).toBeFocused({ timeout: 60000 });
			await expect(accept).toBeEnabled();
			await page.keyboard.press(key);
			await expect(card).toHaveCount(0);
			await page.keyboard.type("next step");
			await expect(box).toHaveValue("next step");
			await expect(box).toBeFocused();
			failed = false;
		} finally {
			await dispose(world, { failed });
		}
	});
}
