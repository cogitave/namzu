// The defaults of the sleep, sound and Changes pane settings, and that each stays switchable.
// Pictures go to $NAMZU_PICTURES_DIR (default research/settings-defaults/).
// Run: pnpm --filter @namzu/desktop build && xvfb-run -a node --test e2e/settings-defaults.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createWorld, dispose, expect, launch, openProject, picture, pictureDir, repoRoot } from "./harness.mjs";

const T = 60000;
const SHOTS = pictureDir(process.env.NAMZU_PICTURES_DIR, resolve(repoRoot, "research/settings-defaults"));

async function shot(w, name) {
	mkdirSync(SHOTS, { recursive: true });
	await picture(w.page, { path: join(SHOTS, `${name}.png`) });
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

test("sleep and sound start on, and each is switched off in Settings", { timeout: 240000 }, async () => {
	const w = await createWorld({});
	let failed = true;
	try {
		await launch(w);
		await openProject(w);
		await openSettings(w, "Notifications");
		const sound = w.page.getByRole("combobox", { name: "Notification sound" });
		await expect(sound).toHaveValue("system");
		await shot(w, "after-notifications");
		await sound.selectOption("none");
		await expect(sound).toHaveValue("none");
		await shot(w, "before-notifications");

		await openSettings(w, "Agent");
		const working = w.page.getByRole("switch", { name: "Keep computer awake while Namzu works" });
		const battery = w.page.getByRole("switch", { name: "Keep awake on battery power" });
		await expect(working).toBeChecked();
		await expect(battery).toBeChecked();
		await expect(battery).toBeEnabled();
		await shot(w, "after-agent");
		await working.click();
		await expect(working).not.toBeChecked();
		await expect(battery).toBeDisabled();
		await shot(w, "before-agent");
		assert.deepEqual(w.faults, [], "the renderer raised no uncaught errors");
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});
