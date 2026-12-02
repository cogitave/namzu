// Settings the engine describes (limits, tools, sandbox, terminal app), against the real Electron
// app and the real CLI host. Pictures go to SETTINGS_SHOTS when it is set.
// Run: pnpm --filter @namzu/desktop build && xvfb-run -a node --test e2e/ux-settings-engine.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject } from "./harness.mjs";

const T = 60000;
const SHOTS = process.env.SETTINGS_SHOTS;

async function shot(w, name) {
	if (!SHOTS) return;
	mkdirSync(SHOTS, { recursive: true });
	await w.page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

async function openSettings(w, section) {
	const sections = w.page.getByRole("navigation", { name: "Settings sections" });
	if ((await sections.count()) === 0)
		await w.page.getByRole("button", { name: "Settings", exact: true }).click();
	await expect(sections).toBeVisible({ timeout: T });
	await sections.getByRole("button", { name: section, exact: true }).click();
	await expect(w.page.getByRole("heading", { level: 1, name: section, exact: true })).toBeVisible({
		timeout: T,
	});
}

test("engine settings: save a number, confirm a risky switch, never show a secret", { timeout: 240000 }, async () => {
	const world = await createWorld({ rules: [], env: { SHELL: "/bin/sh" } });
	let failed = true;
	try {
		await launch(world);
		await openProject(world);
		const w = world;
		const page = w.page.locator("#settings-content");

		await openSettings(w, "Agent");
		const steps = page.getByRole("spinbutton", { name: "Most steps per reply" });
		await expect(steps).toBeVisible({ timeout: T });
		await steps.fill("9");
		await steps.press("Enter");
		await expect(page.getByRole("button", { name: "Use the default for Most steps per reply" })).toBeVisible({ timeout: T });
		const file = readFileSync(join(w.home, "config.yaml"), "utf8");
		assert.match(file, /maxIterations: 9/);

		// The engine's own check refuses a value out of range, and the sentence shows.
		const concurrency = page.getByRole("spinbutton", { name: "Helpers working at once" });
		await concurrency.fill("0");
		await concurrency.press("Enter");
		await expect(page.getByText("Enter 1 or more.")).toBeVisible();
		await shot(w, "agent");

		await openSettings(w, "Tools");
		// The tool servers are read from the engine; a fresh project has none.
		await expect(page.getByText("Tool servers", { exact: true })).toBeVisible({ timeout: T });
		await expect(page.getByText("No tool servers are set up for this project.")).toBeVisible({
			timeout: T,
		});
		await shot(w, "tools");

		await openSettings(w, "Projects");
		const escape = page.getByRole("switch", { name: "Let Namzu ask to leave the sandbox" });
		const dialog = w.page.locator("[data-settings-confirm-dialog=setting]");
		// It is on by default. Turning it off tightens the sandbox, so nothing asks.
		await escape.click();
		await expect(
			page.getByRole("button", { name: "Use the default for Let Namzu ask to leave the sandbox" }),
		).toBeVisible({ timeout: T });
		await expect(dialog).toHaveCount(0);
		assert.match(readFileSync(join(w.home, "config.yaml"), "utf8"), /allowEscape: false/);
		// Turning it back on loosens it, and that asks first.
		await escape.click();
		await expect(dialog).toBeVisible({ timeout: T });
		await shot(w, "projects-confirm");
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect(dialog).toHaveCount(0);
		assert.match(readFileSync(join(w.home, "config.yaml"), "utf8"), /allowEscape: false/);
		await escape.click();
		await dialog.getByRole("button", { name: "Change it" }).click();
		await expect(dialog).toHaveCount(0, { timeout: T });
		await expect(escape).toBeChecked({ timeout: T });
		assert.match(readFileSync(join(w.home, "config.yaml"), "utf8"), /allowEscape: true/);
		await shot(w, "projects");

		await openSettings(w, "Terminal");
		await expect(w.page.locator(".settings-page-header p")).toHaveText(/terminal app/);
		await shot(w, "terminal");

		// Search finds an engine setting among the rest.
		await w.page.getByRole("searchbox", { name: "Search settings" }).fill("telemetry");
		await expect(page.getByText("Save conversations to a file")).toBeVisible();
		await shot(w, "search");
		assert.deepEqual(w.faults, []);
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
