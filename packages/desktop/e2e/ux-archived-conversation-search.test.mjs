// Search and permanent deletion through the real Desktop and CLI using private seeded journals.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, relaunch } from "./harness.mjs";

const runFile = promisify(execFile);

const seedScript = `
import { DiskSessionLog, MockLLMProvider, createUserMessage, drainQuery } from ${JSON.stringify(
	new URL("../../sdk/dist/index.js", import.meta.url).href,
)};
import { archiveConversation, closeSessions, openSessions, setTitle, startConversation } from ${JSON.stringify(
	new URL("../../cli/src/integrations/sessions/store.ts", import.meta.url).href,
)};
const cwd = process.argv[1];
const state = await openSessions(cwd);
async function seed(title, answer) {
	const sessionId = await startConversation(state);
	await drainQuery({
		provider: new MockLLMProvider({ responseText: answer }),
		messages: [createUserMessage(title)],
		toolsets: [],
		agentId: "fixture",
		agentName: "Fixture",
		sessionLog: DiskSessionLog.at(state.paths, { sessionId }),
		sessionId, tenantId: state.tenantId, projectId: state.projectId, topicId: state.topicId,
		workingDirectory: cwd,
		turnConfig: { model: "mock", maxIterations: 2, tokenBudget: 100000, timeoutMs: 30000 },
	});
	return sessionId;
}
const old = await seed("Early conversation", "The search word is cerulean.");
for (let i = 0; i < 119; i++) await seed("Later conversation " + i, "Filler reply");
const archived = await seed("Saved conversation", "The archive word is ochre.");
await setTitle(state, archived, "Saved conversation");
await archiveConversation(state, archived);
process.stdout.write(JSON.stringify({ old, archived, archivedLog: state.paths.sessionLog({ sessionId: archived }) }));
closeSessions(state);
`;

const installedClocks = new WeakSet();
async function search(page, query) {
	if (!installedClocks.has(page)) {
		await page.clock.install();
		installedClocks.add(page);
	}
	await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1_000));
	await page.keyboard.press("Control+k");
	await page.getByRole("combobox", { name: "Search conversations and actions" }).fill(query);
	await page.clock.runFor(250);
	await page.clock.resume();
}

test("finds an old reply and restores, cancels, and deletes an archived search hit", { timeout: 240_000 }, async () => {
	const world = await createWorld({
		env: { NAMZU_NETWORK: "off" },
		files: { "keep.txt": "Project file stays intact." },
	});
	let failed = true;
	try {
		const { stdout } = await runFile(
			process.execPath,
			["--import", "tsx", "--input-type=module", "-e", seedScript, world.project],
			{ env: { ...process.env, NAMZU_HOME: world.home, HOME: world.osHome, NAMZU_NETWORK: "off" }, encoding: "utf8" },
		);
		const { old, archived, archivedLog } = JSON.parse(stdout);
		await launch(world);
		await openProject(world);
		let page = world.page;
		await search(page, "cerulean");
		const oldHit = page.locator(`[data-command-id="conversation:${old}"]`);
		await expect(oldHit).toContainText("cerulean");
		await oldHit.click();
		await expect(page.getByText("The search word is cerulean.", { exact: true })).toBeVisible();

		await search(page, "ochre");
		const hit = page.locator(".command-palette-item", { hasText: "ochre" });
		await expect(hit).toHaveCount(1);
		await expect(hit.locator("xpath=ancestor::*[contains(@class,'command-palette-group')][1]")).toContainText("Archived");
		await hit.click();
		const preview = page.getByRole("dialog", { name: "Saved conversation" });
		await expect(preview.getByText("The archive word is ochre.")).toBeVisible();
		await expect(preview.getByRole("textbox", { name: "Message" })).toBeDisabled();
		await preview.getByRole("button", { name: "Restore", exact: true }).click();
		await expect(preview).toHaveCount(0);

		const restored = page.locator("nav.conversations li[data-thread-item]", { hasText: "Saved conversation" });
		await expect(restored.first()).toBeVisible();
		await restored.first().hover();
		await restored.first().getByRole("button", { name: "Archive", exact: true }).click();
		await page.getByRole("button", { name: "Show archived conversations" }).click();
		const row = page.locator(`[data-archived-row="${archived}"]`);
		const askToDelete = async () => {
			await row.hover();
			await row.getByRole("button", { name: "Delete Saved conversation" }).click();
			return page.getByRole("alertdialog", { name: "Permanently delete this conversation?" });
		};
		let confirm = await askToDelete();
		await confirm.getByRole("button", { name: "Cancel" }).click();
		await expect(row).toBeVisible();
		assert.equal(existsSync(archivedLog), true);

		confirm = await askToDelete();
		await confirm.getByRole("button", { name: "Delete permanently" }).click();
		await expect(row).toHaveCount(0);
		assert.equal(existsSync(archivedLog), false);
		assert.equal(readFileSync(join(world.project, "keep.txt"), "utf8"), "Project file stays intact.");
		await search(page, "ochre");
		await expect(page.getByText("No matching conversations or actions.")).toBeVisible();
		await relaunch(world);
		page = world.page;
		await search(page, "ochre");
		await expect(page.getByText("No matching conversations or actions.")).toBeVisible();
		assert.equal(existsSync(archivedLog), false);
		assert.deepEqual(world.faults, []);
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
