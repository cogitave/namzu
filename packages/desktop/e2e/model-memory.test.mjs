import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

test("the model picker remembers picks and keeps a fixed model for new conversations", { timeout: 180000 }, async () => {
	const first = "gpt-e2e-1";
	const second = "gpt-e2e-2";
	const third = "gpt-e2e-3";
	const world = await createWorld({
		model: first,
		models: [first, second, third],
		rules: [{ match: /^Answer on the fixed model$/, steps: [{ text: "Fixed model answered." }] }],
		answerHistory: "fixed model history",
	});
	let failed = true;
	try {
		await launch(world);
		await openProject(world);
		const { page } = world;
		const trigger = page.getByRole("button", { name: /^Model:/ });
		const picker = page.getByRole("dialog", { name: "Model picker" });
		const row = (id, scope = picker) => scope.getByRole("radio", { name: new RegExp(id) });
		const action = (name, id) => picker.getByRole("button", { name: new RegExp(`^${name} .*${id}`) });
		const choose = async (id) => {
			await trigger.click();
			await row(id).click();
			await expect(trigger).toHaveAccessibleName(new RegExp(id));
		};

		await choose(second);
		await choose(third);
		await trigger.click();
		const recent = picker.getByRole("group", { name: "Recent", exact: true });
		await expect(recent.getByRole("radio")).toHaveCount(2);
		await expect(recent.getByRole("radio").first()).toHaveAccessibleName(new RegExp(third));
		await expect(recent.getByRole("radio").last()).toHaveAccessibleName(new RegExp(second));
		await action("Favourite", second).click();
		await page.keyboard.press("Escape");
		await trigger.click();
		const favourites = picker.getByRole("group", { name: "Favourites", exact: true });
		await row(second, favourites).click();
		await expect(trigger).toHaveAccessibleName(new RegExp(second));

		await trigger.click();
		await action("Hide", second).click();
		await expect(row(second, favourites)).toBeVisible();
		await row(first).click();
		await trigger.click();
		await expect(row(second)).toHaveCount(0);
		await picker.getByRole("button", { name: "Search models", exact: true }).click();
		await picker.getByRole("searchbox", { name: "Search models" }).fill(second);
		await expect(row(second)).toHaveCount(0);
		await picker.getByRole("button", { name: "Manage models" }).click();
		await picker.getByRole("searchbox", { name: "Search hidden models" }).fill(second);
		await action("Unhide", second).click();
		await picker.getByRole("button", { name: "Back to models" }).click();
		await expect(row(second, favourites)).toBeVisible();

		for (const width of [560, 1120]) {
			await world.app.evaluate(({ BrowserWindow }, size) => {
				BrowserWindow.getFocusedWindow().setSize(size, 740);
			}, width);
			await expect.poll(() => picker.evaluate((element, windowWidth) => {
				if (innerWidth !== windowWidth) return false;
				const bounds = element.getBoundingClientRect();
				for (const button of element.querySelectorAll(".model-picker-row-actions button")) {
					const buttonBounds = button.getBoundingClientRect();
					if (buttonBounds.left < bounds.left || buttonBounds.right > bounds.right) return false;
				}
				return bounds.left >= 0 && bounds.right <= innerWidth;
			}, width)).toBe(true);
		}

		await page.keyboard.press("Escape");
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Models", exact: true }).click();
		const setting = page.getByRole("region", { name: "Model for new conversations" });
		await setting.getByRole("button", { name: "Choose a fixed model" }).click();
		await row(first).click();
		await expect(setting.getByText(/Current preference:/)).toContainText(first);
		await page.getByRole("button", { name: "Close settings" }).click();

		await choose(third);
		await page.getByRole("button", { name: "New conversation", exact: true }).first().click();
		await expect(trigger).toHaveAccessibleName(new RegExp(first));
		await send(world, "Answer on the fixed model");
		await expect(page.getByText("Fixed model answered.", { exact: true })).toBeVisible();
		assert.equal(world.model.requests.at(-1)?.model, first);
		assert.deepEqual(world.faults, []);

		world.model.answerListing({
			status: 200,
			body: JSON.stringify({ data: [first, third].map((id) => ({ id, object: "model", created: 1, owned_by: "fixture" })) }),
		});
		// Start with no provider list on disk so the first catalogue after restart comes from the fixture.
		await world.app.close();
		rmSync(join(world.userData, "model-lists.json"), { force: true });
		rmSync(join(world.home, "model-listings.json"), { force: true });
		await launch(world);
		const reopened = world.page;
		await reopened.getByRole("button", { name: /^Model:/ }).click();
		const missing = reopened.getByRole("group", { name: "Favourites", exact: true })
			.getByRole("radio", { name: new RegExp(`${second}.*Model no longer listed`) });
		await expect(missing).toBeDisabled();
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
