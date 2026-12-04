// A conversation without a project keeps its own memory: it is made from the composer's project picker,
// a memory it saves lands in that conversation's own folder only, a second no-project conversation and the
// project's conversation do not read it, it keeps its row ("No project") and the same folder after a restart.
// Scripted model, no paid call, no owner data.
// Run: pnpm --filter @namzu/desktop build && xvfb-run -a node --test --test-concurrency=1 e2e/no-project-conversation.test.mjs
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ALLOWED } from "./log-allowlist.mjs";
import { createWorld, dispose, expect, launch, openProject, relaunch, send } from "./harness.mjs";

const T = 60000;

/** Every memory file under a Namzu home, as `relative path -> text`. */
function memories(home) {
	const found = new Map();
	const walk = (dir, rel) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) walk(path, `${rel}/${entry.name}`);
			else if (rel.split("/").includes("memory") && entry.name.endsWith(".md") && entry.name !== "MEMORY.md")
				found.set(`${rel}/${entry.name}`, readFileSync(path, "utf8"));
		}
	};
	if (existsSync(join(home, "projects"))) walk(join(home, "projects"), "projects");
	return found;
}
const holding = (home, text) => [...memories(home)].filter(([, body]) => body.includes(text)).map(([path]) => path);

test("a conversation without a project keeps its memory to itself", { timeout: 280000 }, async () => {
	const remember = (marker) => ({
		match: new RegExp(`remember ${marker}`, "i"),
		steps: [
			{ tool: "search_tools", args: { query: "select:save_memory" } },
			{
				tool: "save_memory",
				args: { title: `Fact ${marker}`, summary: `The fact is ${marker}`, content: `The fact is ${marker}` },
			},
			{ text: `Remembered ${marker}.` },
		],
	});
	const rules = [remember("zebra"), remember("quokka"), remember("ocelot")];
	const w = await createWorld({ rules });
	let failed = true;
	try {
		await launch(w);
		await openProject(w);
		const page = w.page;

		await page.locator(".composer-project-text").first().click();
		await page.getByRole("button", { name: /Don’t work in a project/ }).click();
		await send(w, "Please remember zebra");
		await expect(page.getByText("Remembered zebra.")).toBeVisible({ timeout: T });
		await expect(async () => assert.equal(holding(w.home, "zebra").length, 1)).toPass({ timeout: T });
		const [first] = holding(w.home, "zebra");
		assert.match(first, /^projects\/[^/]+\/[0-9a-f-]{36}\/memory\//);

		// A second conversation, also without a project.
		await page.getByRole("button", { name: "New conversation" }).first().click();
		await send(w, "Please remember quokka");
		await expect(page.getByText("Remembered quokka.")).toBeVisible({ timeout: T });
		await expect(async () => assert.equal(holding(w.home, "quokka").length, 1)).toPass({ timeout: T });
		const [second] = holding(w.home, "quokka");
		assert.notEqual(second.split("/")[2], first.split("/")[2]);
		assert.deepEqual(holding(w.home, "zebra"), [first]);

		// Its sidebar row says it has no project.
		await expect(page.locator(".conversation-row-project", { hasText: "No project" }).first()).toBeVisible({ timeout: T });

		// After a restart the same conversation writes to the same folder.
		await relaunch(w);
		const reopened = w.page;
		await reopened.getByRole("button", { name: /Please remember zebra/ }).first().click();
		await send(w, "Please remember ocelot");
		await expect(reopened.getByText("Remembered ocelot.")).toBeVisible({ timeout: T });
		await expect(async () => assert.equal(holding(w.home, "ocelot").length, 1)).toPass({ timeout: T });
		assert.equal(holding(w.home, "ocelot")[0].split("/")[2], first.split("/")[2]);
		failed = false;
	} finally {
		await dispose(w, { failed, allow: [...ALLOWED] });
	}
});
