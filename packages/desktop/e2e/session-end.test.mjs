import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch } from "./harness.mjs";

test("session end saves soft view state before the process exits", { timeout: 180000 }, async () => {
	const world = await createWorld({ env: { NAMZU_NETWORK: "off" } });
	let failed = true;
	try {
		const { app, page } = await launch(world);
		const home = "What would you like to work on?";
		await expect(page.getByRole("heading", { name: home })).toBeVisible();
		const key = "namzu.workspace.presentation:session-end-test";
		const value = JSON.stringify({ scrollTop: 42 });
		const file = join(world.userData, "view-state.json");
		const saved = () => JSON.parse(readFileSync(file, "utf8"));
		assert.equal(saved().cleanShutdown, false);

		await app.evaluate(async ({ BrowserWindow, powerMonitor }, { key, value }) => {
			const window = BrowserWindow.getAllWindows()[0];
			await window.webContents.executeJavaScript(`
				window.namzu.viewState.set(${JSON.stringify(key)}, ${JSON.stringify(value)});
				window.namzu.osState();
			`);
			if (process.platform === "win32") window.emit("session-end", {});
			else powerMonitor.emit("shutdown", {});
		}, { key, value });
		assert.equal(saved().cleanShutdown, true);
		assert.equal(saved().entries[key]?.v, value);

		const child = app.process();
		const exited = once(child, "exit");
		child.kill("SIGKILL");
		await exited;
		const { page: restored } = await launch(world);
		await expect(restored.getByRole("heading", { name: home })).toBeVisible();
		const boot = await restored.evaluate((key) => ({
			value: window.namzu.viewState.snapshot[key],
			notice: window.namzu.boot?.notice ?? null,
		}), key);
		assert.deepEqual(boot, { value, notice: null });
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
