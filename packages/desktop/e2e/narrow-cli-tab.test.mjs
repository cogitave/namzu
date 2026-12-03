// A Namzu CLI tab in a narrow pane, against the real Electron app, the real CLI and the scripted model.
// The window is narrowed (as a split does to a pane) and what the program drew is read back: no screen
// line is longer than the terminal is wide, the message box is closed at the new width, and the footer
// keeps the model name. Run: pnpm --filter @namzu/desktop build && xvfb-run -a node --test --test-concurrency=1 e2e/narrow-cli-tab.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	createWorld,
	dispose,
	enableTerminalDebug,
	expect,
	launch,
	openModelMore,
	openProject,
	repoRoot,
} from "./harness.mjs";

const T = 60000;
const SHOTS = resolve(repoRoot, "research/narrow-20261009");
const REPLY = "SCRIPTED-ANTHROPIC-OK to: hello from the first message";

const pane = (w) => w.page.locator("section.terminal-pane");

const frontId = (w) =>
	w.page.evaluate(() =>
		document.querySelector("section.terminal-pane")?.getAttribute("data-terminal-tab"),
	);

/** What the terminal in front shows and how wide it is, read together so they agree. */
async function terminal(w) {
	return w.page.evaluate(() => {
		const id = document
			.querySelector("section.terminal-pane")
			?.getAttribute("data-terminal-tab");
		if (!id || !window.__namzuTerminals) return { cols: 0, lines: [], screen: [] };
		const size = window.__namzuTerminals.size(id);
		const text = window.__namzuTerminals.text(id) ?? "";
		const screen = window.__namzuTerminals.screen(id) ?? "";
		return {
			cols: size?.cols ?? 0,
			lines: text.split("\n").map((line) => line.trimEnd()),
			screen: screen.split("\n").map((line) => line.trimEnd()),
		};
	});
}

async function resize(w, width, height) {
	await w.app.evaluate(
		({ BrowserWindow }, size) => {
			for (const win of BrowserWindow.getAllWindows()) win.setSize(size.width, size.height);
		},
		{ width, height },
	);
	await expect.poll(() => w.page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(width);
}

const isRule = (line) => /^\s*─+\s*$/.test(line);

/**
 * The message box is a line of its own between two rules, and the footer names the model at the
 * right edge. Was that drawn for this width: both rules reach across the pane, and the footer's
 * model sits at its right end?
 */
function drawnFor({ cols, lines, screen }) {
	if (cols === 0) return false;
	const rules = lines.filter(isRule);
	const footer = lines.findLast((line) => line.includes("shift+tab"));
	// The transcript is on screen once, whole: neither a stale copy of it nor half of it. The screen is
	// what a person sees without scrolling back. When the pane narrows, the emulator wraps the rows of a
	// short region and moves the top ones into the scrollback above it, where no cursor movement
	// reaches; what it keeps there is the emulator's reflow, not a second copy drawn on the screen.
	// So the reply must be somewhere once, and on the screen not more than once.
	const once = (needle) => lines.filter((line) => line.includes(needle)).length === 1;
	// The program draws the frame for a new size at once and then, when the size has stopped changing,
	// clears the screen and draws it whole. Until that second drawing the screen still holds what the
	// first one left of the older width (a row wider than the terminal, the model-window notice twice,
	// extra rules), so a screen that has any is not yet the program's answer to this size.
	const wide = lines.some((line) => [...line].length > cols);
	const warnings = lines.filter((line) => line.includes("window for this model")).length;
	const onScreen = (needle) => screen.filter((line) => line.includes(needle)).length;
	return (
		!wide &&
		warnings <= 1 &&
		rules.length === 2 &&
		once("› hello from") &&
		lines.some((line) => line.includes("SCRIPTED-ANTHROPIC-OK")) &&
		onScreen("SCRIPTED-ANTHROPIC-OK") <= 1 &&
		rules.slice(-2).every((rule) => [...rule.trimEnd()].length >= cols - 4) &&
		footer !== undefined &&
		footer.trimEnd().endsWith("gpt-e2e-0") &&
		[...footer.trimEnd()].length >= cols - 4
	);
}

async function shot(w, name, text) {
	mkdirSync(SHOTS, { recursive: true });
	if (process.env.NARROW_TEXT_DIR) {
		mkdirSync(process.env.NARROW_TEXT_DIR, { recursive: true });
		writeFileSync(join(process.env.NARROW_TEXT_DIR, `${name}.txt`), `${text.join("\n")}\n`);
	}
	await w.page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

test(
	"a Namzu CLI tab redraws to each narrower pane: no line wider than the terminal, the model kept in the footer",
	{ timeout: 300000 },
	async () => {
		const world = await createWorld({
			rules: [{ match: /first message/, steps: [{ text: REPLY }] }],
			env: { SHELL: "/bin/sh" },
		});
		let failed = true;
		try {
			await launch(world);
			const w = world;
			await openProject(w);
			await enableTerminalDebug(w);
			await resize(w, 1400, 800);
			await w.page.getByRole("button", { name: /gpt-e2e-1|gpt-e2e-0/ }).first().click();
			await w.page.getByRole("radio", { name: "OpenAI gpt-e2e-0" }).click();
			await w.page.getByRole("button", { name: /gpt-e2e-1|gpt-e2e-0/ }).first().click().catch(() => undefined);
			await openModelMore(w.page);
			await w.page.getByRole("radio", { name: "CLI", exact: true }).click();
			await w.page.keyboard.press("Escape");
			// The first Escape goes back from More to the list, the second closes the popup.
			await w.page.keyboard.press("Escape");
			await w.page
				.getByRole("textbox", { name: "Message Namzu" })
				.fill("hello from the first message");
			const send = w.page.getByRole("button", { name: "Open Namzu in a terminal" });
			await expect(send).toBeEnabled({ timeout: T });
			await send.click();
			await expect(pane(w)).toBeVisible({ timeout: T });
			await expect
				.poll(async () => (await terminal(w)).lines.join("\n"), { timeout: T })
				.toContain(REPLY);
			await expect.poll(async () => drawnFor(await terminal(w)), { timeout: T }).toBe(true);
			const seen = [];
			for (const width of [1400, 1000, 760, 620, 560, 1000]) {
				await resize(w, width, 800);
				// The program has answered the new size once its frame is closed at that width.
				// One snapshot is polled for and then judged, so the judgement is of a screen that was complete.
				let snapshot;
				await expect
					.poll(
						async () => {
							const now = await terminal(w);
							if (!drawnFor(now)) return false;
							snapshot = now;
							return true;
						},
						{ timeout: T },
					)
					.toBe(true);
				const { cols, lines } = snapshot;
				const longest = Math.max(...lines.map((line) => [...line].length));
				assert.ok(longest <= cols, `${width}px window, ${cols} columns: a line is ${longest} wide`);
				const rules = lines.filter(isRule).slice(-2);
				assert.equal(
					[...rules[0]].length,
					[...rules[1]].length,
					`${cols} columns: the two rules around the message box are as long as each other\n${lines.join("\n")}`,
				);
				// A reply is one block however narrow the pane: its words are wrapped, never cut.
				const joined = lines.join(" ").replace(/\s+/g, " ");
				assert.ok(joined.includes("hello from the first message"), `${cols} columns: the reply reads whole`);
				seen.push(cols);
				await shot(w, `cli-tab-${cols}-columns`, snapshot.screen);
			}
			// A split narrows the pane further than the window can: the Namzu tab keeps the left half.
			await resize(w, 1000, 800);
			await w.page.getByRole("button", { name: "More ways to add a tab" }).click();
			await w.page.getByRole("menuitem", { name: "New terminal to the right" }).click();
			// Both halves are drawn once the split is laid out: the Namzu tab and the new terminal.
			await expect(pane(w)).toHaveCount(2, { timeout: T });
			const namzuTab = () =>
				w.page.evaluate((marker) => {
					const t = window.__namzuTerminals;
					for (const id of t?.ids() ?? []) {
						const text = t.text(id) ?? "";
						if (text.includes(marker)) {
							const size = t.size(id);
							const screen = t.screen(id) ?? "";
							return {
								cols: size?.cols ?? 0,
								lines: text.split("\n").map((line) => line.trimEnd()),
								screen: screen.split("\n").map((line) => line.trimEnd()),
							};
						}
					}
					return { cols: 0, lines: [], screen: [] };
				}, "SCRIPTED-ANTHROPIC-OK");
			const narrowest = Math.min(...seen);
			let split;
			let last;
			try {
				await expect
					.poll(
						async () => {
							const now = await namzuTab();
							last = now;
							if (!(now.cols > 0 && now.cols < narrowest && drawnFor(now))) return false;
							split = now;
							return true;
						},
						{ timeout: T },
					)
					.toBe(true);
			} catch (error) {
				throw new Error(
					`the split pane was never drawn: ${last?.cols} columns (whole-window minimum ${narrowest})\n${last?.lines.join("\n")}`,
					{ cause: error },
				);
			}
			{
				const { cols, lines } = split;
				const longest = Math.max(...lines.map((line) => [...line].length));
				assert.ok(longest <= cols, `split, ${cols} columns: a line is ${longest} wide`);
				assert.ok(cols < Math.min(...seen), `the split pane is narrower than any whole-window width: ${cols}`);
				seen.push(cols);
				await shot(w, `cli-tab-split-${cols}-columns`, split.screen);
			}
			assert.ok(Math.min(...seen) < Math.max(...seen) - 20, `the terminal really narrowed: ${seen}`);
			assert.deepEqual(w.faults, [], "the renderer raised no uncaught errors");
			failed = false;
		} finally {
			await dispose(world, { failed });
		}
	},
);
