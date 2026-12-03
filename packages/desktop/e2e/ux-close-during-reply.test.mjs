// Closing the window while a reply runs asks first, and the reply later says why it stopped. Real Electron,
// real CLI host, scripted model. Split out of ux-transcript-composer.test.mjs, whose other flows run in the gate.
// Run: pnpm --filter @namzu/desktop build && cd packages/desktop && xvfb-run -a node --test e2e/ux-close-during-reply.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { answerDialogs, createWorld, dialogsSeen, dispose, expect, launch, openProject, relaunch, send } from "./harness.mjs";

const T = 60000;
const SHOTS = process.env.NAMZU_E2E_SHOTS;

async function shot(w, name) {
	if (!SHOTS) return;
	mkdirSync(SHOTS, { recursive: true });
	await w.page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

function flow(name, options, body) {
	test(name, { timeout: 180000 }, async () => {
		const world = await createWorld(options);
		let failed = true;
		try {
			await launch(world);
			await body(world);
			assert.deepEqual(world.faults, [], "the renderer raised no uncaught errors");
			failed = false;
		} finally {
			await dispose(world, { failed });
		}
	});
}

flow(
	"closing the window during a reply asks first, and the reply later says why it stopped",
	{
		// The tray is on by default, and with it closing the last window leaves the app and its replies running,
		// so nothing asks. This flow is about the person who quits: the tray is off, as in ux-honest-dead-ends.
		seed: (w) =>
			writeFileSync(
				join(w.userData, "desktop-settings.json"),
				JSON.stringify({ version: 1, showConversationTabs: true, systemTray: false }),
			),
		rules: [
			{ match: /hello first/, steps: [{ text: "Hello back." }] },
			{ match: /slow/, steps: [{ hold: "slow", text: "Slow reply done." }] },
		],
	},
	async (w) => {
		await openProject(w);
		await send(w, "hello first");
		await expect(w.page.getByText("Hello back.")).toBeVisible({ timeout: T });
		await send(w, "slow please");
		await expect(w.page.getByRole("button", { name: "Stop reply" })).toBeVisible({ timeout: T });
		await answerDialogs(w, 0);
		await w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
		await expect
			.poll(async () => (await dialogsSeen(w)).map((box) => box.title), { timeout: T })
			.toContain("A reply is still running");
		assert.equal(await w.page.getByRole("button", { name: "Stop reply" }).count(), 1, "still open");
		await shot(w, "close-asks-1280");
		await answerDialogs(w, 1);
		await w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
		// The last window closing ends the app; wait for that exit itself before starting it again.
		const child = w.app.process();
		if (child.exitCode === null && child.signalCode === null) await new Promise((done) => child.once("exit", done));
		await relaunch(w);
		const row = w.page.getByRole("button", { name: /hello first/ }).first();
		await expect(row).toBeVisible({ timeout: T });
		await row.click();
		await expect(w.page.getByText("Stopped because Namzu was closed.")).toBeVisible({
			timeout: T,
		});
		await shot(w, "stopped-because-closed-1280");
	},
);
