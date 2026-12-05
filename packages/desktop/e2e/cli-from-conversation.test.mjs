import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
	createWorld,
	dispose,
	enableTerminalDebug,
	expect as baseExpect,
	launch,
	openModelMore,
	openProject,
	send,
} from "./harness.mjs";

const expect = baseExpect.configure({ timeout: 60000 });

for (const running of [false, true]) {
	test(`Models > More opens a new CLI tab during a ${running ? "running" : "settled"} conversation`, async () => {
		const reply = "The conversation reply stayed here.";
		const w = await createWorld({
			rules: [{ match: /stay in Desktop/, steps: [{ text: reply, ...(running ? { hold: "reply" } : {}) }] }],
		});
		let failed = true;
		try {
			await launch(w);
			await openProject(w);
			await enableTerminalDebug(w);
			const { page } = w;
			await page.locator(".model-picker-trigger").click();
			await page.getByRole("radio", { name: "OpenAI gpt-e2e-0" }).click();
			await send(w, "Please stay in Desktop");
			if (running) await expect(page.getByRole("button", { name: "Stop reply" })).toBeVisible();
			else await expect(page.getByText(reply)).toBeVisible();
			const conversation = page.locator(".conversation-tab:not([data-terminal-tab-id])");
			await expect(conversation).toHaveCount(1);
			const id = await conversation.getAttribute("data-tab-id");
			const composer = page.getByRole("textbox", { name: "Message Namzu" });
			if (!running) await composer.fill("Keep this draft here");
			await page.locator(".model-picker-trigger").click();
			await openModelMore(page);
			await expect(page.getByText("CLI opens this engine’s command line in a new terminal tab.")).toBeVisible();
			await page.getByRole("radio", { name: "CLI", exact: true }).click();
			await expect(page.locator("[data-terminal-tab-id]")).toHaveCount(1);
			await expect(page.getByRole("region", { name: "Namzu · project terminal" })).toBeVisible();
			await expect.poll(() => page.evaluate(() => {
				const id = document.querySelector("section.terminal-pane")?.getAttribute("data-terminal-tab");
				return id ? window.__namzuTerminals?.text(id) : "";
			})).toContain("gpt-e2e-0");
			await expect(conversation).toHaveCount(1);
			await expect(conversation).toHaveAttribute("data-tab-id", id);
			await conversation.getByRole("tab").click();
			await expect(page.locator(".message-text", { hasText: "Please stay in Desktop" })).toBeVisible();
			if (running) {
				await expect(page.getByRole("button", { name: "Stop reply" })).toBeVisible();
				w.model.release("reply");
			} else {
				await expect(composer).toHaveValue("Keep this draft here");
			}
			await expect(page.getByText(reply)).toBeVisible();
			assert.deepEqual(w.faults, []);
			failed = false;
		} finally {
			await dispose(w, { failed });
		}
	});
}

test("an untrusted project shows why CLI is unavailable", async () => {
	const w = await createWorld({
		rules: [{ match: /before trust changed/, steps: [{ text: "Saved reply." }] }],
	});
	let failed = true;
	try {
		await launch(w);
		await openProject(w);
		await send(w, "before trust changed");
		await expect(w.page.getByText("Saved reply.")).toBeVisible();
		await expect.poll(() => {
			try {
				return readFileSync(join(w.userData, "desktop-conversations.json"), "utf8")
					.includes("before trust changed");
			} catch {
				return false;
			}
		}).toBe(true);
		await w.app.close();
		writeFileSync(
			join(w.project, "namzu.config.json"),
			JSON.stringify({ sandbox: { enabled: false }, mcpServers: { x: { command: "x" } } }),
		);
		await launch(w);
		await expect(w.page.getByRole("dialog", { name: "Trust this folder?" })).toBeVisible();
		await expect(w.page.getByText("Open a trusted project to run this in a terminal.")).toBeVisible();
		await expect(w.page.locator("[data-terminal-tab-id]")).toHaveCount(0);
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});
