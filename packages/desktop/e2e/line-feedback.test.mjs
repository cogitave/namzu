import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, historySeenBy, launch, openProject, relaunch, send } from "./harness.mjs";

test("selected file and diff lines stay with the draft and reach the model", { timeout: 120000 }, async () => {
	const world = await createWorld({
		files: { "a.txt": "first line\nold line\nlast line\n" },
		rules: [
			{ match: /first conversation/, steps: [{ text: "First reply." }] },
			{ match: /second conversation/, steps: [{ text: "Second reply." }] },
			{ match: /File excerpt/, steps: [{ text: "I received the excerpts." }] },
		],
		seed: (w) => writeFileSync(join(w.home, "config.yaml"), "network:\n  enabled: false\n"),
	});
	let failed = true;
	try {
		const git = (...args) => execFileSync("git", args, { cwd: world.project });
		git("init", "-q", "-b", "main");
		git("add", "a.txt");
		git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Baseline");
		writeFileSync(join(world.project, "a.txt"), "first line\nnew line\nlast line\n");
		await launch(world);
		await openProject(world);
		let { page } = world;
		await send(world, "first conversation");
		await expect(page.getByText("First reply.", { exact: true })).toBeVisible({ timeout: 30000 });
		const id = await page.locator('.conversation-tab[data-active="true"]').getAttribute("data-tab-id");
		const firstTab = () => page.locator(`.conversation-tab[data-tab-id="${id}"] .conversation-tab-label`);
		const pane = (kind) => page.locator(`[data-pane="${kind}"]`);
		const toggle = (kind) => page.locator(`[data-pane-button="${kind}"]`);
		const file = () => pane("files").locator(".file-source");
		const chips = () => page.getByRole("list", { name: "Line references" });
		const fileChip = () => chips().getByRole("button", { name: /a\.txt:2-2 Selected lines/ });
		const oldChip = () => chips().getByRole("button", { name: /a\.txt:2-2 \(old\) Selected lines/ });

		await toggle("files").click();
		await pane("files").locator('.file-tree-row[title="a.txt"]').click();
		const line = () => file().locator('[data-column-number="2"]');
		const add = () => file().getByRole("button", { name: "Add to message" });
		await expect(add()).toHaveCount(0);
		await line().click();
		await expect(add()).toBeVisible();
		await add().click();
		await expect(fileChip()).toBeVisible();

		await file().locator('[data-column-number="1"]').click();
		await add().click();
		await chips().getByRole("button", { name: "Remove a.txt:1-1", exact: true }).click();
		await expect(chips().getByRole("button", { name: "Remove a.txt:1-1", exact: true })).toHaveCount(0);
		await expect(fileChip()).toBeVisible();

		await toggle("files").click();
		await fileChip().click();
		await expect(line()).toHaveAttribute("data-selected-line", "single");

		await toggle("changes").click();
		const changed = () => pane("changes").getByRole("region", { name: "Changes to a.txt" });
		const oldLine = () => changed().locator('[data-column-number="2"][data-line-type="change-deletion"]');
		await oldLine().click();
		await page.keyboard.press("ControlOrMeta+k");
		await page.getByRole("combobox", { name: "Search conversations and actions" })
			.fill("Add selected lines to message");
		await page.keyboard.press("Enter");
		await expect(oldChip()).toBeVisible();
		await toggle("changes").click();
		await oldChip().click();
		await expect(oldLine()).toHaveAttribute("data-selected-line", "single");

		await page.getByRole("button", { name: "New conversation tab" }).click();
		await send(world, "second conversation");
		await expect(page.getByText("Second reply.", { exact: true })).toBeVisible({ timeout: 30000 });
		await expect(chips()).toHaveCount(0);
		await firstTab().click();
		await expect(fileChip()).toBeVisible();
		await expect(oldChip()).toBeVisible();

		await relaunch(world);
		page = world.page;
		await expect(fileChip()).toBeVisible({ timeout: 30000 });
		await expect(oldChip()).toBeVisible();
		await page.getByRole("button", { name: "Send message", exact: true }).click();
		await expect(page.getByText("I received the excerpts.", { exact: true })).toBeVisible({ timeout: 30000 });
		const request = world.model.requests.at(-1);
		expect(historySeenBy(request, "a.txt:2-2\n```\nnew line\n```").copies).toBe(1);
		expect(historySeenBy(request, "a.txt:2-2\n```\nold line\n```").copies).toBe(1);
		await expect(chips()).toHaveCount(0);
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
