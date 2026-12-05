// A shell command is one row with its output under it: the first lines, stderr in the error colour, how it
// ended said once, "(No output)", and a command handed to a background job says so and can be looked at.
// Real Electron app, real CLI host, scripted provider. No paid model.
// Run: pnpm --filter @namzu/desktop build && cd packages/desktop && xvfb-run -a node --test e2e/ux-shell-cells.test.mjs
// Pictures go to $NAMZU_E2E_SHOTS when set.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, relaunch, send } from "./harness.mjs";

const T = 60000;
const SHOTS = process.env.NAMZU_E2E_SHOTS;
/** Every finite animation and transition has run to its end: the real final state, never a fixed wait. */
const settled = (w) =>
	w.page.evaluate(() =>
		Promise.all(
			document
				.getAnimations()
				.filter((a) => a.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY)
				.map((a) => a.finished.catch(() => undefined)),
		),
	);
const shot = async (w, name) => {
	if (!SHOTS) return;
	mkdirSync(SHOTS, { recursive: true });
	await settled(w);
	await w.page.screenshot({ path: join(SHOTS, `${name}.png`) });
};
const row = (w, text) => w.page.locator(".tool[data-tool-call-id]", { hasText: text }).first();

test("commands show their output, how they ended once, and background ones say so", { timeout: 280000 }, async () => {
	const world = await createWorld({
		answerHistory: true,
		env: { NAMZU_NETWORK: "off" },
		rules: [
			{
				match: /\bkomutlar\b/,
				steps: [
					{ tool: "bash", args: { command: "for i in $(seq 1 40); do echo satir $i; done" } },
					{ tool: "bash", args: { command: "echo hata-mesaji >&2; exit 3" } },
					{ tool: "bash", args: { command: "true" } },
					{ tool: "bash", args: { command: "echo sunucu; sleep 300", run_in_background: true } },
					{ text: "Bitti.", hold: "slow" },
				],
			},
		],
	});
	// Full access is the person's own opt-in: the menu offers it only when their settings say so.
	writeFileSync(join(world.home, "config.yaml"), "permissions:\n  allowBypassMode: true\n");
	let failed = true;
	try {
		await launch(world);
		await openProject(world);
		const w = world;
		await w.page.getByRole("button", { name: /^Permissions/ }).click();
		await w.page.getByRole("menuitemradio", { name: /Full access/ }).click();
		await w.page.getByRole("alertdialog", { name: "Allow Namzu full access?" }).getByRole("button", { name: "Enable full access" }).click();
		await expect(w.page.getByRole("button", { name: /Permissions: Full access/ })).toBeVisible({ timeout: T });
		await send(w, "komutlar");
		await expect(w.page.locator("[data-shell-cell]")).toHaveCount(4, { timeout: T });
		// While the reply is still running the group says what is true about its commands.
		const group = w.page.locator(".tool-run-trigger, [data-run-summary]").first();
		const text = (await w.page.locator(".normal-transcript").innerText()).replace(/\s+/g, " ");
		assert.match(text, /commands?, 1 failed, 1 in the background/i, `the run header: ${text.slice(0, 400)}`);
		void group;
		await shot(w, "shell-running");
		// First three lines, then how many more.
		const seq = row(w, "for i in");
		await expect(seq.locator(".shell-cell-line")).toHaveCount(3);
		await expect(seq.getByRole("button", { name: "+37 lines" })).toBeVisible();
		// The failure: headline without a repeat, stderr in the error tone, "Exit code 3" once.
		const bad = row(w, "hata-mesaji");
		await expect(bad.locator(".shell-cell-err").first()).toContainText("hata-mesaji");
		await bad.hover();
		await bad.getByRole("button", { name: "Copy error", exact: true }).click();
		await expect.poll(() => w.app.evaluate(({ clipboard }) => clipboard.readText())).toBe("hata-mesaji");
		// The words for a failed command are plain: no "exit code" jargon, and said once.
		assert.equal((await bad.innerText()).match(/Didn’t finish \(code 3\)/g)?.length, 1);
		assert.ok(!(await bad.innerText()).includes("failed (exit"), "the headline does not repeat the failure");
		await expect(row(w, "Ran true")).toContainText("(No output)");
		const background = row(w, "sleep 300");
		await expect(background).toContainText("Running in background");
		await background.getByRole("button", { name: "See it" }).click();
		await expect(w.page.getByTestId("tasks-pane")).toBeVisible({ timeout: T });
		await shot(w, "shell-background-panel");
		await seq.getByRole("button", { name: "+37 lines" }).click();
		await expect(seq.getByRole("button", { name: "Show less" })).toBeVisible();
		w.model.release("slow");
		await expect(w.page.getByText("Bitti.")).toBeVisible({ timeout: T });
		await expect(w.page.getByRole("button", { name: "Background tasks, 1 running" })).toBeVisible({ timeout: T });
		await shot(w, "shell-finished");
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});

test("follows foreground output until scrolled away and copies the settled lines", { timeout: 180000 }, async () => {
	const first = "printf '\\033[32mİş 😀 東京 %s\\033[0m\\n' $(seq 1 45)";
	const command = `${first}; read -r gate < first-gate; printf 'İş 😀 東京 %s\\n' $(seq 46 55); read -r gate < last-gate`;
	const w = await createWorld({
		answerHistory: true,
		env: { NAMZU_NETWORK: "off" },
		rules: [{ match: /live fixture/, steps: [{ tool: "bash", args: { command } }, { text: "Live fixture done." }] }],
	});
	execFileSync("mkfifo", [join(w.project, "first-gate"), join(w.project, "last-gate")]);
	// Open the FIFO writers once the renderer proves the shell has reached each gate.
	const release = (file) => import("node:fs/promises").then(({ writeFile }) => writeFile(join(w.project, file), "go\n"));
	let failed = true;
	try {
		await openShellFixture(w);
		await send(w, "live fixture");
		await openShellWork(w);
		const shell = w.page.locator('.activity-block .tool[data-tool-state="running"].tool-kind-command');
		await shell.getByRole("button", { expanded: false }).click({ timeout: T });
		const output = shell.getByLabel("Command output");
		await expect(output).toContainText("İş 😀 東京 45");
		await expect.poll(() => output.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThan(2);
		await output.evaluate((node) => new Promise((resolve) => {
			node.addEventListener("scroll", resolve, { once: true });
			node.scrollTop = 0;
		}));
		await expect.poll(() => output.evaluate((node) => node.scrollTop)).toBe(0);
		await release("first-gate");
		await expect(output).toContainText("İş 😀 東京 55");
		expect(await output.evaluate((node) => node.scrollTop)).toBe(0);
		await release("last-gate");
		await expect(w.page.getByText("Live fixture done.")).toBeVisible({ timeout: T });
		const done = w.page.locator('.activity-block .tool[data-tool-state="completed"].tool-kind-command');
		const settledOutput = done.getByLabel("Command output");
		const expected = Array.from({ length: 55 }, (_, i) => `İş 😀 東京 ${i + 1}`).join("\n");
		await expect(settledOutput.locator(".shell-cell-line")).toHaveCount(55);
		for (const width of [640, 1200]) {
			await w.page.setViewportSize({ width, height: 800 });
			const leftEdges = await settledOutput.locator(".shell-cell-line").evaluateAll((lines) =>
				lines.map((line) => {
					const range = document.createRange();
					range.selectNodeContents(line);
					return range.getBoundingClientRect().left;
				}),
			);
			assert.equal(new Set(leftEdges).size, 1);
		}
		await done.hover();
		await done.getByRole("button", { name: "Copy output", exact: true }).click();
		await expect.poll(() => w.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(expected);
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

test("opens saved output, advances a page and reports expired output after reopening", { timeout: 180000 }, async () => {
	const command = `for i in $(seq 1 20000); do printf 'saved line %s\\n' "$i"; done`;
	const w = await createWorld({
		answerHistory: true,
		env: { NAMZU_NETWORK: "off" },
		rules: [{ match: /saved fixture/, steps: [{ tool: "bash", args: { command } }, { text: "Saved fixture done." }] }],
	});
	let failed = true;
	try {
		await openShellFixture(w);
		await send(w, "saved fixture");
		await expect(w.page.getByText("Saved fixture done.")).toBeVisible({ timeout: T });
		await openShellWork(w);
		const open = w.page.getByRole("button", { name: "Open saved output" });
		await open.click();
		const pane = () => w.page.getByRole("region", { name: "Saved output" });
		await expect(pane()).toContainText("saved line 1");
		await expect(pane().getByRole("status")).toHaveText("Full saved output");
		const first = await pane().locator("pre").textContent();
		await pane().getByRole("button", { name: "Next page" }).click();
		await expect(pane().locator("pre")).not.toHaveText(first ?? "");
		const artifacts = readdirSync(w.home, { recursive: true }).filter((file) => /tool-results[/\\].+\.txt$/.test(file));
		assert.ok(artifacts.length > 0);
		for (const file of artifacts) rmSync(join(w.home, file));
		await relaunch(w);
		await expect(w.page.getByText("Saved fixture done.")).toBeVisible({ timeout: T });
		await openShellWork(w);
		await w.page.getByRole("button", { name: "Open saved output" }).click();
		await expect(pane().getByRole("status")).toContainText(/expired|part of the output/);
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

async function openShellFixture(w) {
	writeFileSync(join(w.home, "config.yaml"), "permissions:\n  allowBypassMode: true\n");
	await launch(w);
	await openProject(w);
	await w.page.getByRole("button", { name: /^Permissions/ }).click();
	await w.page.getByRole("menuitemradio", { name: /Full access/ }).click();
	await w.page.getByRole("alertdialog", { name: "Allow Namzu full access?" }).getByRole("button", { name: "Enable full access" }).click();
	await expect(w.page.getByRole("button", { name: /Permissions: Full access/ })).toBeVisible({ timeout: T });
}


async function openShellWork(w) {
	const button = w.page.locator(".turn-activity > .activity-trigger").last();
	await expect(button).toBeVisible({ timeout: T });
	if (await button.getAttribute("aria-expanded") === "false") await button.click();
}
