import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, desktopRoot, dispose, expect, launch, openProject, send } from "./harness.mjs";

function waitForFile(directory, read, signal) {
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const watcher = watch(directory, check);
		const cleanup = () => {
			watcher.close();
			signal.removeEventListener("abort", abort);
		};
		const abort = () => {
			cleanup();
			reject(signal.reason);
		};
		function check() {
			try {
				const result = read();
				if (result === undefined) return;
				cleanup();
				resolve(result);
			} catch (error) {
				cleanup();
				reject(error);
			}
		}
		signal.addEventListener("abort", abort, { once: true });
		check();
	});
}

test("a task created in Scheduled runs with only the tray open", { timeout: 180000 }, async (t) => {
	const env = { NAMZU_E2E_CLOCK_PRELOAD: join(desktopRoot, "e2e/engine-clock.cjs") };
	// Keep the engine clock still until the native window is gone, then advance one minute.
	const start = Date.now() - 120_000;
	const world = await createWorld({
		env,
		seed(world) {
			env.NAMZU_E2E_CLOCK_FILE = join(world.root, "clock");
			writeFileSync(env.NAMZU_E2E_CLOCK_FILE, String(start));
			for (const dir of ["daemon", "state"])
				mkdirSync(join(world.home, "schedule", dir), { recursive: true });
		},
		rules: [{
			match: /one-shot project report/,
			steps: [
				{ tool: "search_tools", args: { query: "select:schedule" } },
				{
					tool: "schedule",
					args: {
						action: "create",
						name: "is-raporlari",
						when: "in 1m",
						kind: "script",
						script: {
							shell: "sh",
							body: `printf '%s\\n' '{"v":1,"state":"changed","summary":"Report ready from the tray."}'`,
							report: "json-v1",
						},
						permissions: { rules: {}, unmatched: "deny" },
						notifyOnFinish: false,
					},
				},
				{ text: "Report scheduled." },
			],
		}],
	});
	let failed = true;
	try {
		const { app, page } = await launch(world);
		await openProject(world);
		const scheduled = (page) => page.locator("#namzu-sidebar").getByRole("button", { name: "Scheduled", exact: true });
		await scheduled(page).click();
		await expect(page.getByText(/Tasks run while Namzu is open, including in the tray/)).toBeVisible();
		await page.getByRole("button", { name: "New task", exact: true }).click();
		await page.getByRole("menuitem", { name: "Create with Namzu" }).click();
		await send(world, "Set up a one-shot project report.");
		const card = page.getByRole("region", { name: "A scheduled task to confirm" });
		const confirm = card.getByRole("button", { name: "Confirm", exact: true });
		await expect(confirm).toBeEnabled({ timeout: 60000 });
		await confirm.click();
		await expect(page.getByRole("region", { name: "Scheduled task is-raporlari" })).toBeVisible();
		await expect(page.getByText("Report scheduled.", { exact: true })).toBeVisible();
		assert.equal((await page.evaluate(() => window.namzu.osState())).tray.shown, true);

		const root = join(world.home, "schedule");
		const [jobFile] = readdirSync(join(root, "jobs")).filter((name) => name.endsWith(".json"));
		const job = JSON.parse(readFileSync(join(root, "jobs", jobFile), "utf8"));
		assert.equal(job.name, "is-raporlari");
		assert.equal(Date.parse(job.schedule.at), start + 60_000);
		assert.equal(existsSync(join(root, "service.json")), false);
		const heartbeat = await waitForFile(
			join(root, "daemon"),
			() => {
				const file = join(root, "daemon/heartbeat.json");
				return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
			},
			t.signal,
		);
		assert.equal(heartbeat.desktop, true);
		await Promise.all([
			page.waitForEvent("close"),
			app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()),
		]);
		assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 0);

		const next = join(world.root, "next-clock");
		writeFileSync(next, String(start + 60_000));
		renameSync(next, env.NAMZU_E2E_CLOCK_FILE);
		// The daemon watches jobs for changes. A dotfile wakes the loop and is ignored by the job store.
		writeFileSync(join(root, "jobs/.clock-advanced"), "");
		const stateFile = join(root, "state", jobFile);
		const status = await waitForFile(
			join(root, "state"),
			() => existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")).lastRun?.status : undefined,
			t.signal,
		);
		assert.equal(status, "completed");
		assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 0);

		const reopened = app.waitForEvent("window");
		await app.evaluate(({ app }) => app.emit("second-instance", {}, [], process.cwd(), {}));
		world.page = await reopened;
		// A window opened from the tray starts at the default size, where the sidebar is collapsed.
		await app.evaluate(({ BrowserWindow }) => {
			for (const w of BrowserWindow.getAllWindows()) w.setSize(1280, 820);
		});
		await scheduled(world.page).click();
		await world.page.getByRole("button", { name: "Show completed", exact: true }).click();
		await world.page.locator("li.schedule-card").filter({ hasText: "is-raporlari" }).getByText("is-raporlari", { exact: true }).click();
		await expect(world.page.locator(".schedule-run-summary")).toHaveText("Report ready from the tray.");
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
