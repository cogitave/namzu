// The Recents list is one compact list: a day heading is a 22 high band, 8 under the last row of the
// group above and 2 above its first row; a conversation row is 28 high with 1 between rows, in Recents
// and in a project's own list alike; the project label sits at the row's right and never takes the
// title's room. Measured in the real app with five days of conversations (today, yesterday, two dated
// days and Older), in both themes, at 1280 and 900 wide.
// Scripted model, no paid call, no owner data.
// Run: pnpm --filter @namzu/desktop build && xvfb-run -a node --test --test-concurrency=1 e2e/ux-recents-spacing.test.mjs
// NAMZU_E2E_SHOTS names a folder for the pictures and the numbers. NAMZU_E2E_DIST names another built
// dist/ to measure instead of this checkout's (the numbers are then written down and not asserted).
import assert from "node:assert/strict";
import { cpSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createWorld, desktopRoot, dispose, expect, launch, openProject, send } from "./harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const T = 60000;
const RULES = [{ match: /chat/, steps: [{ text: "Noted." }] }];
const SHOTS = process.env.NAMZU_E2E_SHOTS;
const OTHER_DIST = process.env.NAMZU_E2E_DIST;
const DAY = 24 * 60 * 60 * 1000;
/** The open project keeps three conversations; the folded one holds seven, so Recents has seven. */
const OPEN_ROWS = 3;
const RECENTS = 7;

/** Put another build's dist where the harness looks for its frozen copy. */
function useOtherDist(w) {
	const app = join(w.root, "app");
	mkdirSync(app, { recursive: true });
	cpSync(OTHER_DIST, join(app, "dist"), { recursive: true });
	cpSync(join(desktopRoot, "package.json"), join(app, "package.json"));
	symlinkSync(join(desktopRoot, "node_modules"), join(app, "node_modules"), "dir");
}

async function size(w, width) {
	await w.app.evaluate(({ BrowserWindow }, wide) => {
		for (const win of BrowserWindow.getAllWindows()) win.setSize(wide, 820);
	}, width);
	await expect.poll(() => w.page.evaluate((x) => Math.abs(window.innerWidth - x), width), { timeout: T }).toBeLessThanOrEqual(2);
	await w.page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
}

async function theme(w, mode) {
	await w.page.evaluate((value) => {
		localStorage.setItem("namzu.appearance", value);
		window.dispatchEvent(new StorageEvent("storage", { key: "namzu.appearance", newValue: value }));
	}, mode);
	if (mode === "dark") await expect(w.page.locator("html")).toHaveClass(/dark/);
	else await expect(w.page.locator("html")).not.toHaveClass(/dark/);
}

const MEASURE = () => {
	const rect = (el) => {
		const b = el.getBoundingClientRect();
		return { x: b.left, y: b.top, w: b.width, h: b.height, top: b.top, bottom: b.bottom, right: b.right };
	};
	const recents = document.querySelector(".sidebar-recents");
	const list = recents.querySelector(".sidebar-recent-list");
	const items = [...list.children].filter((el) => el.getBoundingClientRect().height > 0);
	const kinds = items.map((el) => {
		if (el.classList.contains("sidebar-day-heading")) return { kind: "day", text: el.textContent.trim(), ...rect(el) };
		const row = el.querySelector(".conversation-row");
		const title = el.querySelector(".conversation-row-title");
		const label = el.querySelector(".conversation-row-project");
		return {
			kind: "row",
			...rect(row ?? el),
			titleRight: title ? title.getBoundingClientRect().right : null,
			titleClipped: title ? title.scrollWidth > title.clientWidth : null,
			labelLeft: label ? label.getBoundingClientRect().left : null,
			labelRight: label ? label.getBoundingClientRect().right : null,
		};
	});
	const gaps = [];
	for (let i = 1; i < kinds.length; i++) gaps.push({ from: kinds[i - 1].kind, to: kinds[i].kind, gap: kinds[i].top - kinds[i - 1].bottom });
	const projectRows = [...document.querySelectorAll(".sidebar-project-list .conversation-row")].map(rect);
	// The heading of the project whose rows these are (the open one; the folded project has none).
	const projectHeading = document.querySelector(".sidebar-project-list .conversation-row")?.closest("[data-project-group]")?.querySelector(".sidebar-project-heading");
	return {
		head: rect(recents.querySelector(".sidebar-recents-head")),
		items: kinds,
		gaps,
		projectRows,
		projectRowGaps: projectRows.slice(1).map((r, i) => r.top - projectRows[i].bottom),
		projectToFirst: projectRows.length && projectHeading ? projectRows[0].top - projectHeading.getBoundingClientRect().bottom : null,
	};
};

/** The days back each conversation is made, oldest first: the app is started with the engine's clock that far in the past. */
const MADE_DAYS_AGO = [20, 5, 5, 3, 1, 1, 0];

test("the Recents list is compact: day headings close to their rows, rows 28 high", { timeout: 600000 }, async () => {
	const w = await createWorld({ rules: RULES, tabs: "hidden", env: { SHELL: "/bin/sh", NAMZU_E2E_CLOCK_PRELOAD: join(here, "engine-clock.cjs") } });
	let failed = true;
	try {
		if (OTHER_DIST) useOtherDist(w);
		// The first project holds the conversations that end up in Recents. Each one is made through the app in
		// its own start of it, with the engine's clock moved back, so the engine itself dates it.
		let made = 0;
		for (const [launched, days] of MADE_DAYS_AGO.entries()) {
			w.env = { ...w.env, NAMZU_E2E_CLOCK_OFFSET_MS: String(-days * DAY) };
			if (launched > 0) await w.app.close();
			await launch(w);
			if (launched === 0) await openProject(w);
			else await w.page.getByRole("button", { name: "New conversation" }).first().click();
			made += 1;
			await send(w, `chat number ${made}`);
			await expect(w.page.getByText("Noted.", { exact: true }).first()).toBeVisible({ timeout: T });
			await expect(w.page.locator("li[data-thread-item]")).toHaveCount(made, { timeout: T });
		}
		// A second project, added the way a person adds one, becomes the open one; it keeps three conversations.
		const open = join(w.root, "open");
		mkdirSync(join(open, ".git"), { recursive: true });
		await w.app.evaluate((_e, path) => {
			globalThis.__e2eDialog.open = [path];
		}, open);
		await w.page.getByRole("button", { name: "Add new project", exact: true }).last().click();
		await w.page.getByRole("menuitem", { name: "Use an existing folder" }).click();
		const consent = w.page.getByRole("dialog", { name: "Trust this folder?" });
		if (await consent.isVisible({ timeout: 5000 }).catch(() => false)) await consent.getByRole("button", { name: "Trust and open" }).click();
		const group = w.page.locator("[data-project-group]").filter({ hasText: "open" });
		await expect(group).toHaveCount(1, { timeout: T });
		for (let i = 0; i < OPEN_ROWS; i++) {
			if (i > 0) await w.page.getByRole("button", { name: "New conversation" }).first().click();
			await send(w, `chat number ${made + i + 1}`);
			await expect(group.locator("li[data-thread-item]")).toHaveCount(i + 1, { timeout: T });
		}
		// Fold the first project: its conversations are all Recents, each with its project's name.
		const folded = w.page.locator("[data-project-group]").first().locator(".sidebar-project-toggle");
		await folded.click();
		await expect(folded).toHaveAttribute("aria-expanded", "false", { timeout: T });
		await expect(w.page.locator(".sidebar-project-list li[data-thread-item]:visible")).toHaveCount(OPEN_ROWS, { timeout: T });
		const recents = w.page.locator(".sidebar-recents");
		await expect(recents.locator("li[data-thread-item]")).toHaveCount(RECENTS, { timeout: T });
		await expect(recents.locator(".sidebar-day-heading")).toHaveCount(5, { timeout: T });

		const all = {};
		for (const width of [1280, 900]) {
			await size(w, width);
			if (width < 768) await w.page.getByRole("button", { name: "Toggle sidebar" }).click();
			for (const mode of ["light", "dark"]) {
				await theme(w, mode);
				const m = await w.page.evaluate(MEASURE);
				all[`${mode}-${width}`] = m;
				if (SHOTS) {
					mkdirSync(SHOTS, { recursive: true });
					await w.page.screenshot({ path: join(SHOTS, `recents-${mode}-${width}.png`) });
					await w.page.locator("aside.sidebar").screenshot({ path: join(SHOTS, `sidebar-${mode}-${width}.png`) });
				}
				if (OTHER_DIST) continue;
				const tag = `${mode} at ${width}`;
				const rows = m.items.filter((i) => i.kind === "row");
				const days = m.items.filter((i) => i.kind === "day");
				assert.ok(days.length === 5 && rows.length === RECENTS, `${tag}: five day groups and every row`);
				for (const d of days) assert.equal(d.h, 22, `${tag}: a day heading is 22 high`);
				for (const r of rows) assert.equal(r.h, 28, `${tag}: a conversation row is 28 high`);
				for (const g of m.gaps) {
					if (g.from === "row" && g.to === "row") assert.equal(g.gap, 1, `${tag}: rows are 1 apart`);
					if (g.from === "row" && g.to === "day") assert.equal(g.gap, 8, `${tag}: a heading is 8 under the group above`);
					if (g.from === "day" && g.to === "row") assert.equal(g.gap, 2, `${tag}: a heading is 2 above its first row`);
				}
				// The first heading sits right under the section title: the title's own 4 below it.
				assert.equal(days[0].top - m.head.bottom, 4, `${tag}: the first heading is 4 under the Recents title`);
				assert.equal(m.projectRows.length, OPEN_ROWS, `${tag}: the open project lists its conversations`);
				for (const r of m.projectRows) assert.equal(r.h, 28, `${tag}: a conversation row of a project is 28 high too`);
				for (const g of m.projectRowGaps) assert.equal(g, 1, `${tag}: a project's rows are 1 apart too`);
				assert.equal(m.projectToFirst, 1, `${tag}: a project's first row is 1 under the project row`);
				for (const r of rows) {
					assert.ok(r.labelLeft === null || r.titleRight <= r.labelLeft, `${tag}: the project label never overlaps the title`);
				}
			}
		}
		if (SHOTS) writeFileSync(join(SHOTS, "numbers.json"), JSON.stringify(all, null, 1));
		assert.deepEqual(w.faults, [], "the renderer raised no uncaught errors");
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});
