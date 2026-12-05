// With a terminal in front of a conversation (hidden tab strip), the tab chords can return to the conversation.
// Split from ux-top-bar.test.mjs.
// Run: pnpm --filter @namzu/desktop build && xvfb-run -a node --test e2e/ux-top-bar-terminal.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

const T = 60000;
const ONE = "Explain the first thing in the project";
const rules = [{ match: /first thing/i, steps: [{ text: "First answer." }] }];
const bar = (w) => w.page.locator(".conversation-bar");
const frontTitle = (w) => bar(w).locator(".conversation-bar-title");

test("with a terminal in front the chords can return to the conversation", { timeout: 280000 }, async () => {
	const w = await createWorld({ rules, tabs: "hidden" });
	let failed = true;
	try {
		await launch(w);
		await openProject(w);
		await send(w, ONE);
		await expect(w.page.getByRole("button", { name: "Stop reply" })).toHaveCount(0, { timeout: T });
		// The Terminal pane button opens a shell in the pane; the conversation stays in front.
		await bar(w).getByRole("button", { name: "Terminal", exact: true }).click();
		await expect(w.page.getByRole("tablist", { name: "Terminals" }).getByRole("tab")).toHaveCount(1, { timeout: T });
		await expect(frontTitle(w)).toContainText("Explain the first thing", { timeout: T });
		// A second shell (Ctrl+Shift+`) opens in front of the conversation with its own title.
		await w.page.keyboard.press("ControlOrMeta+Shift+`");
		await expect(frontTitle(w)).not.toContainText("Explain the first thing", { timeout: T });
		const second = await frontTitle(w).innerText();
		// Order is conversation, terminal, terminal: next from the last one wraps to the conversation.
		await w.page.keyboard.press("Control+Tab");
		await expect(frontTitle(w)).toContainText("Explain the first thing", { timeout: T });
		// Ctrl+1 from a terminal reaches the conversation as well.
		await w.page.keyboard.press("Control+Tab");
		await expect(frontTitle(w)).not.toContainText("Explain the first thing", { timeout: T });
		await w.page.keyboard.press("Control+1");
		await expect(frontTitle(w)).toContainText("Explain the first thing", { timeout: T });
		assert.ok(second.length > 0);
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});
