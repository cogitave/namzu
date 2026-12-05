// The schedule tool in a Desktop conversation, on a real Electron window: the model proposes a job,
// the composer dock shows the whole job on a card, nothing is saved until Confirm, and a created card
// links to the task in the Scheduled page. Also the sidebar order (Scheduled in the top navigation
// group) and the schedule line of a card with no time zone.
// Pictures go to SCHED_TOOL_SHOTS/<phase> (a folder outside the repository) at 1440x960 and 900x900.
// Run: pnpm --filter @namzu/desktop build && cd packages/desktop && xvfb-run -a node --test --test-concurrency=1 e2e/scheduled-tool.test.mjs
// SCHED_TOOL_PHASE=before takes only the sidebar and list pictures of a build made before this change.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, desktopRoot, dispose, expect, launch, openProject, send } from "./harness.mjs";

const T = 60000;
const PHASE = process.env.SCHED_TOOL_PHASE === "before" ? "before" : "after";
const SHOTS = process.env.SCHED_TOOL_SHOTS ? join(process.env.SCHED_TOOL_SHOTS, PHASE) : undefined;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const SIZES = [
	[1440, 960],
	[900, 900],
];

function seed(world) {
	execFileSync(
		process.execPath,
		["--import", "tsx", join(desktopRoot, "e2e/scheduled-seed.ts"), world.home, world.project],
		{
			cwd: join(desktopRoot, "../cli"),
			env: { PATH: process.env.PATH, HOME: world.osHome, NAMZU_NETWORK: "off" },
			stdio: "pipe",
		},
	);
}

async function size(w, width, height) {
	await w.app.evaluate(
		({ BrowserWindow }, [x, y]) => {
			for (const win of BrowserWindow.getAllWindows()) win.setSize(x, y);
		},
		[width, height],
	);
	await w.page.waitForFunction(([x, y]) => window.innerWidth === x && window.innerHeight >= y - 40, [width, height]);
	await w.page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}
const shoot = async (w, name, width, height) => {
	if (!SHOTS) return;
	await size(w, width, height);
	await w.page.waitForTimeout(700); // a picture waits for the transitions to settle
	await w.page.screenshot({ path: join(SHOTS, `${name}-${width}.png`) });
};

/** The layout audit of a screen or card: nothing outside the window, no cut-off text, no collisions, nothing collapsed. */
async function audit(w, selector) {
	return w.page.evaluate((sel) => {
		const root = document.querySelector(sel);
		if (!root) return { missing: sel };
		const win = { w: window.innerWidth, h: window.innerHeight };
		const out = { outside: [], overflow: [], collapsed: [], overlap: [], width: Math.round(root.getBoundingClientRect().width), windowWidth: win.w, docScroll: document.documentElement.scrollWidth };
		for (const el of root.querySelectorAll("*")) {
			const r = el.getBoundingClientRect();
			const style = getComputedStyle(el);
			if (style.visibility === "hidden" || style.display === "none") continue;
			if (!r.width || !r.height) {
				if ((el.tagName === "BUTTON" || el.tagName === "DT") && el.textContent?.trim()) out.collapsed.push(`${el.tagName}.${el.className}`.slice(0, 80));
				continue;
			}
			if (r.left < -1 || r.right > win.w + 1) out.outside.push(`${el.tagName}.${el.className}`.slice(0, 80));
			if (el.children.length === 0 && el.scrollWidth > el.clientWidth + 1 && style.overflow === "visible" && el.textContent?.trim())
				out.overflow.push(`${el.tagName}.${el.className}`.slice(0, 80));
		}
		for (const group of root.querySelectorAll("[data-audit-row], .approval-actions, .schedule-review-row")) {
			const kids = [...group.children]
				.map((k) => ({ r: k.getBoundingClientRect(), n: String(k.className) || k.tagName }))
				.filter((k) => k.r.width && k.r.height);
			for (let i = 0; i < kids.length; i++)
				for (let j = i + 1; j < kids.length; j++) {
					const a = kids[i].r;
					const b = kids[j].r;
					if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.overlap.push(`${kids[i].n} / ${kids[j].n}`);
				}
		}
		return out;
	}, selector);
}
const clean = (found, label) =>
	assert.deepEqual({ outside: found.outside, overflow: found.overflow, collapsed: found.collapsed, overlap: found.overlap }, { outside: [], overflow: [], collapsed: [], overlap: [] }, `${label}: ${JSON.stringify(found)}`);

/** Every file under a folder, to see whether a job was written. */
function files(dir) {
	const out = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) out.push(...files(path));
		else out.push(path);
	}
	return out;
}
const jobFilesOf = (home, name) => {
	try {
		return files(join(home, "schedule")).filter((path) => path.endsWith(".json") && readFileSync(path, "utf8").includes(`"${name}"`));
	} catch {
		return [];
	}
};

const CHANGE = (name, text) => ({
	match: new RegExp(text, "i"),
	steps: [
		{ tool: "search_tools", args: { query: "select:schedule" } },
		{ tool: "schedule", args: { action: "update", job: name, when: "0 10 * * 1-5", prompt: "Summarise the merged pull requests of the last two days." } },
		{ text: `Changed ${name}.` },
	],
});

const PROPOSE = (name, text) => ({
	match: new RegExp(text, "i"),
	steps: [
		// The tool is listed by name and loaded on request, as in the terminal.
		{ tool: "search_tools", args: { query: "select:schedule" } },
		{
			tool: "schedule",
			args: {
				action: "create",
				name,
				prompt: "Summarise yesterday's merged pull requests and list anything still waiting for review.",
				when: "30 9 * * 1-5",
				tz: "UTC",
				permissions: { preset: "read-only", unmatched: "deny" },
			},
		},
		{ text: `Done with ${name}.` },
	],
});

test("sidebar and list: Scheduled sits under New conversation, and a card without a time zone has no gap", { timeout: 600000 }, async () => {
	const world = await createWorld({ seed, electronArgs: ["--safe-start"] });
	let failed = true;
	try {
		await launch(world);
		await size(world, 1440, 960);
		await openProject(world);
		const row = world.page.locator("aside.sidebar .sidebar-scheduled-row");
		await expect(row).toBeVisible({ timeout: T });
		for (const [x, y] of SIZES) {
			await shoot(world, "sidebar", x, y);
			await size(world, x, y);
			if (x < 1000) continue; // the sidebar is a drawer at 900; the order is checked wide
		}
		await size(world, 1440, 960);
		const box = (locator) => locator.evaluate((n) => n.getBoundingClientRect().toJSON());
		const newConversation = await box(world.page.locator("aside.sidebar .sidebar-new-conversation"));
		const scheduled = await box(row);
		const projects = await box(world.page.getByRole("heading", { name: "Projects" }).first());
		if (PHASE === "after") {
			assert.ok(scheduled.top >= newConversation.bottom - 1, "Scheduled is under New conversation");
			assert.ok(scheduled.bottom <= projects.top + 1, "Scheduled is above the Projects section");
			assert.ok(scheduled.top - newConversation.bottom <= 8, `a small gap between the two rows, got ${scheduled.top - newConversation.bottom}`);
		} else {
			assert.ok(scheduled.top >= projects.bottom, "before: Scheduled is below Projects");
		}
		await row.click();
		await expect(world.page.getByRole("heading", { name: "Scheduled tasks" })).toBeVisible({ timeout: T });
		await expect(world.page.locator("li.schedule-card")).toHaveCount(5, { timeout: T });
		await shoot(world, "list", 1440, 960);
		// The disk-watch card has no time zone: its schedule line has no empty stretch before the folder.
		const line = world.page.locator("li.schedule-card", { hasText: "disk-watch" }).locator(".schedule-card-line");
		const gap = await line.evaluate((el) => {
			const when = el.querySelector(".schedule-card-when");
			const range = document.createRange();
			range.selectNodeContents(when);
			return Math.round(when.getBoundingClientRect().width - range.getBoundingClientRect().width);
		});
		if (PHASE === "after") assert.ok(gap <= 1, `the schedule text fills its box, gap ${gap}px`);
		console.log(`LINE_GAP ${PHASE} ${gap}`);
		clean(await audit(world, "[data-schedule-page]"), "list 1440");
		await shoot(world, "list", 900, 900);
		clean(await audit(world, "[data-schedule-page]"), "list 900");
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});

test("the card: nothing is saved until Confirm, then a link to the task in Scheduled", {
	skip: PHASE === "before",
	timeout: 600000,
}, async () => {
	const world = await createWorld({
		rules: [PROPOSE("morning-merged-prs", "first reminder"), PROPOSE("second-digest", "second reminder"), CHANGE("second-digest", "change the digest")],
	});
	let failed = true;
	try {
		await launch(world);
		await size(world, 1440, 960);
		await openProject(world);
		const w = world;
		await send(w, "Please set up the first reminder");
		const card = w.page.getByRole("region", { name: "A scheduled task to confirm" });
		await expect(card).toBeVisible({ timeout: T });
		for (const label of ["Name", "When", "Folder", "Results", "Runs", "Credential", "Prompt", "Permissions", "Budget", "Expires"])
			await expect(card.locator("dt", { hasText: new RegExp(`^${label}$`) })).toBeVisible();
		await expect(card.getByText("morning-merged-prs").first()).toBeVisible();
		await expect(card.getByRole("button", { name: "Confirm" })).toBeVisible();
		await expect(card.getByRole("button", { name: /^Cancel/ })).toBeVisible();
		for (const [x, y] of SIZES) {
			await size(w, x, y);
			await expect(card).toBeVisible();
			clean(await audit(w, ".schedule-review-card"), `card ${x}`);
			// The dock stays inside the window and Confirm is reachable without scrolling the page.
			const confirm = await card.getByRole("button", { name: "Confirm" }).evaluate((n) => n.getBoundingClientRect().toJSON());
			assert.ok(confirm.bottom <= y && confirm.top >= 0, `Confirm is on screen at ${x}x${y}: ${JSON.stringify(confirm)}`);
			await shoot(w, "card", x, y);
		}
		await size(w, 1440, 960);
		assert.deepEqual(jobFilesOf(w.home, "morning-merged-prs"), [], "nothing is saved while the card waits");
		// Cancel: nothing is saved and the conversation goes on.
		await card.getByRole("button", { name: /^Cancel/ }).click();
		await expect(card).toHaveCount(0, { timeout: T });
		await expect(w.page.getByText("Done with morning-merged-prs.").first()).toBeVisible({ timeout: T });
		assert.deepEqual(jobFilesOf(w.home, "morning-merged-prs"), [], "Cancel saves nothing");
		// The model's own words never answer it: a second proposal waits again, saved or not by the click alone.
		await send(w, "Please set up the second reminder");
		await expect(card).toBeVisible({ timeout: T });
		await expect(card.getByText("second-digest").first()).toBeVisible();
		assert.deepEqual(jobFilesOf(w.home, "second-digest"), [], "a new proposal is asked again");
		await w.page.waitForTimeout(1200); // the click guard: a click straight after the card appears is not meant
		await card.getByRole("button", { name: "Confirm" }).click();
		await expect(card).toHaveCount(0, { timeout: T });
		const created = w.page.getByRole("region", { name: "Scheduled task second-digest" });
		await expect(created).toBeVisible({ timeout: T });
		assert.equal(jobFilesOf(w.home, "second-digest").length, 1, "Confirm saves exactly one job");
		for (const [x, y] of SIZES) {
			await size(w, x, y);
			clean(await audit(w, "[data-kind=schedule-created]"), `created ${x}`);
			await shoot(w, "created", x, y);
		}
		await size(w, 1440, 960);
		await created.getByRole("button", { name: "Open in Scheduled" }).click();
		await expect(w.page.getByRole("heading", { name: "Scheduled tasks" }).or(w.page.getByRole("heading", { name: "second-digest" })).first()).toBeVisible({ timeout: T });
		await expect(w.page.getByRole("region", { name: "second-digest details" })).toBeVisible({ timeout: T });
		await shoot(w, "task-page", 1440, 960);
		// A change says what changes first, on the face of the card.
		// The scripted model repeats a call id inside one conversation, so the change goes in a new one.
		await w.page.getByRole("button", { name: "Open project" }).first().click();
		await w.page.getByRole("button", { name: "New conversation" }).first().click();
		await send(w, "Please change the digest");
		await expect(card).toBeVisible({ timeout: T });
		const changes = card.getByRole("region", { name: "What changes" });
		await expect(changes).toBeVisible({ timeout: T });
		await expect(changes.getByText(/^\+ When/)).toBeVisible();
		for (const [x, y] of SIZES) {
			await size(w, x, y);
			clean(await audit(w, ".schedule-review-card"), `change card ${x}`);
			await shoot(w, "card-change", x, y);
		}
		await size(w, 1440, 960);
		await card.getByRole("button", { name: /^Cancel/ }).click();
		await expect(card).toHaveCount(0, { timeout: T });
		assert.deepEqual(w.faults ?? [], []);
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
