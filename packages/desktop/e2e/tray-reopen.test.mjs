import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

test("a second launch reopens the last conversation after closing to the tray", { timeout: 180000 }, async () => {
	const world = await createWorld({
		rules: [{ match: /keep this conversation/, steps: [{ text: "Ready to reopen." }] }],
	});
	let failed = true;
	try {
		const { app, page } = await launch(world);
		await openProject(world);
		await send(world, "keep this conversation");
		await expect(page.getByText("Ready to reopen.")).toBeVisible({ timeout: 60000 });
		assert.equal((await page.evaluate(() => window.namzu.osState())).tray.shown, true);
		await Promise.all([
			page.waitForEvent("close"),
			app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()),
		]);

		const reopened = app.waitForEvent("window");
		await app.evaluate(({ app, BrowserWindow }) => {
			if (BrowserWindow.getAllWindows().length !== 0) throw new Error("The old window still exists");
			app.emit("second-instance", {}, [], process.cwd(), {});
			app.emit("second-instance", {}, [], process.cwd(), {});
		});
		world.page = await reopened;
		await expect(world.page.getByText("Ready to reopen.")).toBeVisible({ timeout: 60000 });
		assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
