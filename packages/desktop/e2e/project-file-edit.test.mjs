import { equal } from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

test("edit project text, resolve disk changes, and keep drafts across conversations", { timeout: 120000 }, async () => {
	const world = await createWorld({
		files: { "a.txt": "original" },
		rules: [
			{ match: /first conversation/, steps: [{ text: "First reply." }] },
			{ match: /second conversation/, steps: [{ text: "Second reply." }] },
		],
	});
	let failed = true;
	try {
		await launch(world);
		await openProject(world);
		const { page } = world;
		await send(world, "first conversation");
		await expect(page.getByText("First reply.", { exact: true })).toBeVisible({ timeout: 30000 });
		const active = page.locator('.conversation-tab[data-active="true"]');
		const firstId = await active.getAttribute("data-tab-id");
		const source = join(world.project, "a.txt");
		const pane = page.locator('[data-pane="files"]');
		const file = pane.locator(".file-source");
		const editor = pane.getByRole("textbox", { name: "Edit a.txt" });
		const edit = pane.getByRole("button", { name: "Edit", exact: true });
		const conflict = pane.getByRole("group", { name: "File conflict" });

		await page.locator('[data-pane-button="files"]').click();
		await pane.locator('.file-tree-row[title="a.txt"]').click();
		await edit.click();
		await expect(editor).toHaveValue("original");
		await editor.fill("saved by shortcut");
		await editor.press("ControlOrMeta+s");
		await expect(file.getByText("saved by shortcut")).toBeVisible();
		equal(readFileSync(source, "utf8"), "saved by shortcut");

		await edit.click();
		await editor.fill("first draft");
		writeFileSync(source, "first disk edit");
		await expect(conflict).toBeVisible();
		await expect(editor).toHaveValue("first draft");
		await conflict.getByRole("button", { name: "Reload" }).click();
		await expect(editor).toHaveValue("first disk edit");

		await editor.fill("second draft");
		writeFileSync(source, "second disk edit");
		await expect(conflict).toBeVisible();
		await conflict.getByRole("button", { name: "Keep mine" }).click();
		await expect(conflict).toBeHidden();
		await expect(editor).toHaveValue("second draft");
		equal(readFileSync(source, "utf8"), "second disk edit");

		writeFileSync(source, "third disk edit");
		await expect(conflict).toBeVisible();
		await conflict.getByRole("button", { name: "Overwrite" }).click();
		await expect(file.getByText("second draft")).toBeVisible();
		equal(readFileSync(source, "utf8"), "second draft");

		await edit.click();
		await editor.fill("draft across chats");
		await page.getByRole("button", { name: "New conversation tab" }).click();
		await send(world, "second conversation");
		await expect(page.getByText("Second reply.", { exact: true })).toBeVisible({ timeout: 30000 });
		await expect(active).not.toHaveAttribute("data-tab-id", firstId);
		await page.locator(`.conversation-tab[data-tab-id="${firstId}"] .conversation-tab-label`).click();
		await expect(editor).toHaveValue("draft across chats");

		const tab = pane.getByRole("tab", { name: "a.txt", exact: true });
		const close = pane.getByRole("button", { name: "Close a.txt" });
		const confirm = page.getByRole("alertdialog", { name: "Save changes to a.txt?" });
		await pane.getByRole("tab", { name: "Files", exact: true }).click();
		await expect(confirm).toBeVisible();
		await confirm.getByRole("button", { name: "Cancel" }).click();
		await expect(tab).toHaveAttribute("aria-selected", "true");
		await expect(editor).toHaveValue("draft across chats");

		await close.click();
		await expect(confirm).toBeVisible();
		await confirm.getByRole("button", { name: "Discard" }).click();
		await expect(tab).toHaveCount(0);
		equal(readFileSync(source, "utf8"), "second draft");

		await pane.locator('.file-tree-row[title="a.txt"]').click();
		await edit.click();
		await editor.fill("saved on close");
		await close.click();
		await confirm.getByRole("button", { name: "Save" }).click();
		// The open dialog hides the tabs from the accessibility tree, so wait for it to finish first.
		await expect(confirm).toHaveCount(0);
		await expect(tab).toHaveCount(0);
		equal(readFileSync(source, "utf8"), "saved on close");
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
