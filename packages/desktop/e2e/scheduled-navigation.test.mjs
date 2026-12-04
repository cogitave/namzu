import { test } from "node:test";
import { createWorld, dispose, expect, launch } from "./harness.mjs";

test("title-bar history goes back to a new conversation and forward to Scheduled", async () => {
	const world = await createWorld({ tabs: "hidden" });
	let failed = true;
	try {
		await launch(world);
		const { page } = world;
		const sidebar = page.locator("#namzu-sidebar");
		const back = page.getByRole("button", { name: "Go back" });
		const forward = page.getByRole("button", { name: "Go forward" });
		const draft = page.getByRole("heading", { name: "New conversation", exact: true });
		const scheduled = page.getByRole("heading", { name: "Scheduled tasks" });

		await expect(sidebar.getByRole("button", { name: "Add new project", exact: true }).last()).toBeVisible();
		await sidebar.getByRole("button", { name: "New conversation", exact: true }).click();
		await expect(draft).toBeVisible();
		await sidebar.getByRole("button", { name: "Scheduled", exact: true }).click();
		await expect(scheduled).toBeVisible();
		await expect(back).toBeEnabled();
		await expect(forward).toBeDisabled();

		await back.click();
		await expect(draft).toBeVisible();
		await expect(back).toBeEnabled();
		await expect(forward).toBeEnabled();

		await back.click();
		await expect(page.getByRole("heading", { name: "Start a conversation" })).toBeVisible();
		await expect(back).toBeDisabled();
		await expect(forward).toBeEnabled();

		await forward.click();
		await expect(draft).toBeVisible();
		await expect(forward).toBeEnabled();
		await forward.click();
		await expect(scheduled).toBeVisible();
		await expect(back).toBeEnabled();
		await expect(forward).toBeDisabled();
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
