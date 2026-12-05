import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

test("a second launch reopens the last conversation after closing to the tray", { timeout: 180000 }, async () => {
	const world = await createWorld({
		env: { NAMZU_NETWORK: "off" },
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

test("another launch opens one visible, focused Home window after closing to the tray", { timeout: 180000 }, async () => {
	const world = await createWorld({
		env: { NAMZU_NETWORK: "off" },
		seed: (world) => writeFileSync(join(world.userData, "desktop-settings.json"), JSON.stringify({
			version: 1,
			systemTray: true,
		})),
	});
	let failed = true;
	try {
		const { app, page } = await launch(world);
		const home = "What would you like to work on?";
		await expect(page.getByRole("heading", { name: home })).toBeVisible();
		assert.equal((await page.evaluate(() => window.namzu.osState())).tray.shown, true);
		await Promise.all([
			page.waitForEvent("close"),
			app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()),
		]);
		const reopened = app.waitForEvent("window");
		const focused = app.evaluate(async ({ app, BrowserWindow }) => {
			if (BrowserWindow.getAllWindows().length !== 0) throw new Error("The old window still exists");
			const focus = new Promise((resolve) => app.once("browser-window-focus", (_, window) => resolve(window.id)));
			app.emit("second-instance", {}, [], process.cwd(), {});
			const id = await focus;
			const windows = BrowserWindow.getAllWindows();
			return windows.length === 1 && windows[0].id === id && windows[0].isVisible();
		});
		world.page = await reopened;
		await expect(world.page.getByRole("heading", { name: home })).toBeVisible();
		assert.equal(await focused, true);
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});

test("another launch raises the last focused of two workspace windows", { timeout: 180000 }, async () => {
	const world = await createWorld({
		env: { NAMZU_NETWORK: "off" },
		seed: (world) => writeFileSync(join(world.userData, "workspace-layout.json"), JSON.stringify({
			version: 1,
			revision: 0,
			windows: ["first-window", "second-window"].map((id) => ({ id, root: null, focusedGroupId: null })),
		})),
	});
	let failed = true;
	try {
		const { app, page } = await launch(world);
		const second = app.windows().find((window) => window !== page) ?? await app.waitForEvent("window");
		for (const window of [page, second])
			await expect(window.getByRole("heading", { name: "What would you like to work on?" })).toBeVisible();
		const raised = await app.evaluate(async ({ app, BrowserWindow }) => {
			const [first, last] = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id);
			const focus = async (window) => {
				const focused = new Promise((resolve) => window.once("focus", resolve));
				window.focus();
				await focused;
			};
			if (last.isFocused()) await focus(first);
			await focus(last);
			last.hide();
			const focused = new Promise((resolve) => last.once("focus", resolve));
			app.emit("second-instance", {}, [], process.cwd(), {});
			await focused;
			return last.isFocused() && last.isVisible() && BrowserWindow.getAllWindows().length === 2;
		});
		assert.equal(raised, true);
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
