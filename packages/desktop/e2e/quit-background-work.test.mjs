import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { answerDialogs, createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

const command = "tail -f /dev/null";
const question = {
	title: "A background task is still running",
	message: "A background task is still running.",
};

test("quitting with only a background task asks first and keeping working preserves it", { timeout: 120000 }, async () => {
	const world = await createWorld({
		answerHistory: true,
		env: { NAMZU_NETWORK: "off", SHELL: "/bin/sh" },
		files: {
			"namzu.config.json": JSON.stringify({
				sandbox: { enabled: false },
				permissions: { bash: { [command]: "allow" } },
			}),
		},
		rules: [{
			match: /start the job/i,
			steps: [{ tool: "bash", args: { command, run_in_background: true } }, { text: "The job runs." }],
		}],
	});
	let failed = true;
	try {
		const { app, page } = await launch(world);
		await openProject(world);
		await page.getByTestId("session-panel-toggle").click();
		await page.evaluate(() => {
			window.backgroundTaskRunning = new Promise((resolve) => {
				const unsubscribe = window.namzu.onEvent((event) => {
					if (event.kind !== "background-work-status" || event.status.state !== "known" || event.status.runningCount !== 1) return;
					unsubscribe();
					resolve(event.sessionId);
				});
			});
		});
		await send(world, "start the job");
		await expect(page.getByText("The job runs.", { exact: true })).toBeVisible();
		await expect(page.getByRole("button", { name: "Stop reply" })).toHaveCount(0);
		const sessionId = await page.evaluate(() => window.backgroundTaskRunning);
		const running = page.getByTestId("session-jobs").locator('[data-state="running"]', { hasText: command });
		await expect(running).toBeVisible();

		await answerDialogs(world, 0);
		const exited = once(app.process(), "exit");
		const shown = await app.evaluate(({ app }) => {
			globalThis.__e2eDialog.boxes.length = 0;
			app.quit();
			return globalThis.__e2eDialog.boxes;
		});
		if (shown.length === 0) await exited;
		assert.deepEqual(shown, [question], "quit must ask before stopping the background task");
		await expect(running).toBeVisible();
		const jobs = await page.evaluate((id) => window.namzu.jobs(id), sessionId);
		assert.ok(jobs.some((job) => job.command === command && job.status === "running"));

		await answerDialogs(world, 1);
		await app.evaluate(({ app }) => {
			setImmediate(() => app.quit());
		});
		const [code] = await exited;
		assert.equal(code, 0);
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
