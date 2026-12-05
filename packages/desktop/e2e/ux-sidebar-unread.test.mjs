// A conversation row shows one status mark. A turn that finishes while no window shows that
// conversation leaves an unread mark in every window; showing the conversation clears it once,
// and main (not a window) is the only owner of the set. Recents groups rows by day, with the
// pinned ones apart.
// Real Electron, two real windows, real CLI host, scripted model. No paid call, no owner data.
// Run: pnpm --filter @namzu/desktop build && xvfb-run -a node --test --test-concurrency=1 e2e/ux-sidebar-unread.test.mjs
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, picture, pictureDir, relaunch, repoRoot, send } from "./harness.mjs";

const T = 60000;
const SHOTS = pictureDir(process.env.NAMZU_E2E_SHOTS, join(repoRoot, "research/sidebar-unread-20261107"));
mkdirSync(SHOTS, { recursive: true });

const RULES = [
	{ match: /alpha/, steps: [{ text: "Reply alpha." }] },
	{ match: /charlie/, steps: [{ text: "Reply charlie." }] },
	{ match: /beta/, steps: [{ text: "Reply beta." }] },
];

const row = (page, title) => page.locator("li[data-thread-item]", { hasText: title }).first();
const status = (page, title, kind) =>
	kind
		? expect(row(page, title)).toHaveAttribute("data-status", kind, { timeout: T })
		: expect(row(page, title)).not.toHaveAttribute("data-status", /.+/, { timeout: T });
/** What each window was told about unread, in the order it arrived. */
const told = (page) => page.evaluate(() => window.__unread);
const record = (page) =>
	page.evaluate(() => {
		window.__unread = [];
		window.namzu.onEvent((event) => {
			if (event.kind === "unread") window.__unread.push({ ids: event.ids, sequence: event.sequence });
		});
	});
/**
 * The reply text shows while the turn is still running; main decides "unread" at the turn's end,
 * from whichever tab is in front then. Leaving a conversation before its turn has ended makes that
 * end unread (correctly), so the flow waits for the turn to be over: the Stop button going away
 * follows main's own state change, which is after main made that decision.
 */
const turnOver = (page) => expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0, { timeout: T });
const mainsView = (page) => page.evaluate(() => window.namzu.conversationUnread());

test("one mark per row, unread in every window, cleared once", { timeout: 360000 }, async () => {
	const w = await createWorld({ rules: RULES, env: { SHELL: "/bin/sh" } });
	let failed = true;
	try {
		await launch(w);
		const one = w.page;
		await openProject(w);

		// Three conversations, all finished. Charlie then goes to a second window.
		await send(w, "alpha chat");
		await expect(one.getByText("Reply alpha.", { exact: true }).first()).toBeVisible({ timeout: T });
		await turnOver(one);
		await one.getByRole("button", { name: "New conversation tab" }).click();
		await send(w, "beta chat");
		await expect(one.getByText("Reply beta.", { exact: true }).first()).toBeVisible({ timeout: T });
		await turnOver(one);
		await one.getByRole("button", { name: "New conversation tab" }).click();
		await send(w, "charlie chat");
		await expect(one.getByText("Reply charlie.", { exact: true }).first()).toBeVisible({ timeout: T });
		await turnOver(one);
		await row(one, "charlie chat").click({ button: "right" });
		await one.getByRole("menuitem", { name: "Move to new window" }).click();
		await expect.poll(() => w.app.windows().length, { timeout: T }).toBe(2);
		const two = w.app.windows().find((page) => page !== one);
		await two.waitForLoadState("domcontentloaded");
		await w.app.evaluate(({ BrowserWindow }) => {
			for (const win of BrowserWindow.getAllWindows()) win.setSize(1280, 820);
		});
		await expect(two.getByText("Reply charlie.", { exact: true }).first()).toBeVisible({ timeout: T });

		// Beta gets a second turn in the first window, held there. Then the first window goes back
		// to alpha: beta is open in it but in front of nobody.
		await row(one, "beta chat").click();
		// Beta's next reply is parked at the model until released (the scripted rule is live).
		w.model.rules.find((rule) => rule.match.test("beta")).steps = [
			{ hold: "beta", text: "Reply beta again." },
		];
		await send(w, "beta again");
		await expect(one.getByRole("button", { name: "Stop" }).first()).toBeVisible({ timeout: T });
		await row(one, "alpha chat").click();
		await expect(one.getByText("Reply alpha.", { exact: true }).first()).toBeVisible({ timeout: T });
		// Sequences count from where main is now: what each window is told is judged against that.
		const base = (await mainsView(one)).sequence;
		await record(one);
		await record(two);

		// Beta is working, and both windows say so with the same mark, in words.
		await status(one, "beta chat", "running");
		await status(two, "beta chat", "running");
		// The mark carries its name; the row's button hides inner roles, so it is found by label.
		await expect(row(two, "beta chat").locator('[aria-label="Running"]')).toBeVisible();
		// Conversations someone is looking at, or that are quiet, carry no mark.
		await status(one, "alpha chat");
		await status(two, "charlie chat");

		await picture(one, { path: join(SHOTS, "running-mark.png") });

		// The turn ends while neither window shows beta.
		w.model.release("beta");
		await status(one, "beta chat", "unread");
		await status(two, "beta chat", "unread");
		await expect(row(one, "beta chat").locator('[aria-label="New reply"]')).toBeVisible();
		await expect(row(two, "beta chat").locator('[aria-label="New reply"]')).toBeVisible();
		// Other rows stay quiet, and main holds exactly that one id.
		await status(one, "alpha chat");
		await status(two, "charlie chat");
		const set = await mainsView(one);
		assert.equal(set.ids.length, 1);
		assert.deepEqual(await told(one), [{ ids: set.ids, sequence: base + 1 }]);
		assert.deepEqual(await told(two), [{ ids: set.ids, sequence: base + 1 }], "both windows heard the same change");
		await picture(one, { path: join(SHOTS, "two-windows-first.png") });
		await picture(two, { path: join(SHOTS, "two-windows-second.png") });

		// Showing beta reads it, once, in both windows.
		await row(one, "beta chat").click();
		await expect(one.getByText("Reply beta again.", { exact: true }).first()).toBeVisible({ timeout: T });
		await status(one, "beta chat");
		await status(two, "beta chat");
		const cleared = [{ ids: set.ids, sequence: base + 1 }, { ids: [], sequence: base + 2 }];
		assert.deepEqual(await told(one), cleared);
		assert.deepEqual(await told(two), cleared, "one clear, heard by both windows");

		// Leaving and coming back does not clear (or set) anything again.
		await row(one, "alpha chat").click();
		await row(one, "beta chat").click();
		await row(one, "alpha chat").click();
		assert.deepEqual(await mainsView(two), { ids: [], sequence: base + 2 });
		assert.deepEqual(await told(one), cleared);

		// The menu can mark a conversation unread and read again; both windows follow main.
		await row(two, "alpha chat").click({ button: "right" });
		await two.getByRole("menuitem", { name: "Mark as unread" }).click();
		await status(one, "alpha chat", "unread");
		await status(two, "alpha chat", "unread");
		await row(one, "alpha chat").click({ button: "right" });
		await one.getByRole("menuitem", { name: "Mark as read" }).click();
		await status(one, "alpha chat");
		await status(two, "alpha chat");

		assert.deepEqual(w.faults, [], "the renderer raised no uncaught errors");
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

test("Recents groups by day with pinned conversations apart, and shows no mark on a quiet row", {
	timeout: 240000,
}, async () => {
	const w = await createWorld({ rules: RULES, env: { SHELL: "/bin/sh" } });
	let failed = true;
	try {
		await launch(w);
		const page = w.page;
		await openProject(w);
		await send(w, "alpha chat");
		await expect(page.getByText("Reply alpha.", { exact: true }).first()).toBeVisible({ timeout: T });
		await page.getByRole("button", { name: "New conversation tab" }).click();
		await send(w, "charlie chat");
		await expect(page.getByText("Reply charlie.", { exact: true }).first()).toBeVisible({ timeout: T });

		// Folding the project puts every conversation in Recents. The folded panel keeps its rows
		// for the length of the fold, so the flow works on Recents' own rows.
		await page.getByRole("button", { name: /^Collapse .* conversations$/ }).click();
		const recents = page.locator(".sidebar-recents");
		const inRecents = (title) => recents.locator("li[data-thread-item]", { hasText: title });
		await expect(recents.getByRole("heading", { name: "Today" })).toBeVisible({ timeout: T });
		await expect(recents.locator("li[data-thread-item]")).toHaveCount(2);
		await expect(recents.getByRole("heading", { name: "Pinned" })).toHaveCount(0);

		// Pinning moves a conversation under its own heading above the days.
		await inRecents("alpha chat").click({ button: "right" });
		await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
		await expect(recents.getByRole("heading", { name: "Pinned" })).toBeVisible({ timeout: T });
		await expect(recents.getByRole("heading", { name: "Today" })).toHaveCount(1);
		const order = await recents
			.locator("h3, li[data-thread-item]")
			.evaluateAll((nodes) =>
				nodes
					.filter((node) => node.closest('[aria-hidden="true"]') === null)
					.map((node) => (node.tagName === "H3" ? `#${node.textContent}` : node.getAttribute("data-session-id"))),
			);
		assert.equal(order.length, 4, "two headings and two rows");
		assert.deepEqual([order[0], order[2]], ["#Pinned", "#Today"]);
		await expect(inRecents("alpha chat")).not.toHaveAttribute("data-status", /.+/);
		await expect(inRecents("charlie chat")).not.toHaveAttribute("data-status", /.+/);

		// Widths: the headings, the marks and the rows hold their shape. Under 768 px the
		// sidebar is a drawer.
		const settled = () =>
			expect
				.poll(() => page.evaluate(() => document.getAnimations().length), { timeout: T })
				.toBe(0);
		for (const width of [1280, 1000, 900, 640]) {
			await w.app.evaluate(({ BrowserWindow }, size) => {
				for (const win of BrowserWindow.getAllWindows()) win.setSize(size, 820);
			}, width);
			await page.waitForFunction((size) => Math.abs(window.innerWidth - size) < 24, width);
			const sidebar = page.locator("#namzu-sidebar");
			// Under 768 px the sidebar is a drawer: the toggle slides it over the page.
			if (width < 768) {
				await page.getByRole("button", { name: "Toggle sidebar" }).click();
				await expect(sidebar).toHaveClass(/\bopen\b/);
			}
			await settled();
			await picture(page, { path: join(SHOTS, `recents-days-${width}.png`) });
		}
		assert.deepEqual(w.faults, [], "the renderer raised no uncaught errors");
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

test("a conversation waiting for approval shows its own mark in the list", { timeout: 240000 }, async () => {
	const w = await createWorld({
		rules: [
			...RULES,
			{
				match: /write the file/i,
				steps: [
					{ tool: "write", args: { path: "out.txt", content: "hello from the model\n" } },
					{ text: "Wrote out.txt." },
				],
			},
		],
		env: { SHELL: "/bin/sh" },
	});
	let failed = true;
	try {
		await launch(w);
		const page = w.page;
		await openProject(w);
		await send(w, "alpha chat");
		await expect(page.getByText("Reply alpha.", { exact: true }).first()).toBeVisible({ timeout: T });
		await page.getByRole("button", { name: "New conversation tab" }).click();
		await send(w, "write the file please");
		await expect(page.getByRole("button", { name: "Accept", exact: true }).first()).toBeVisible({ timeout: T });
		await row(page, "alpha chat").click();
		await status(page, "write the file please", "permission");
		await expect(row(page, "write the file please").locator('[aria-label="Approval needed"]')).toBeVisible();
		await status(page, "alpha chat");
		await picture(page, { path: join(SHOTS, "approval-mark.png") });
		assert.deepEqual(w.faults, [], "the renderer raised no uncaught errors");
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

test("Recents filters three projects and a guarded archive batch uses one Undo", { timeout: 480000 }, async () => {
	const approval = "Approval fixture";
	const unread = "Unread fixture";
	const running = "Running fixture";
	const w = await createWorld({
		rules: [
			{ match: /Approval fixture/, steps: [
				{ tool: "write", args: { path: "out.txt", content: "Fixture output\n" } },
				{ text: "Wrote the file." },
			] },
			{ match: /Running fixture/, steps: [{ hold: "sidebar-batch", text: "Held reply finished." }] },
			{ match: /Unread fixture/, steps: [{ hold: "sidebar-unread", text: "Unread reply finished." }] },
			{ match: /fixture/i, steps: [{ text: "Fixture reply." }] },
		],
		env: { SHELL: "/bin/sh" },
	});
	let failed = true;
	try {
		await launch(w);
		let page = w.page;
		await openProject(w);
		const newTab = () => page.getByRole("button", { name: "New conversation tab" }).click();
		const reply = async (prompt) => {
			await send(w, prompt);
			await expect(page.getByText("Fixture reply.", { exact: true }).first()).toBeVisible({ timeout: T });
			await turnOver(page);
		};
		await send(w, approval);
		await expect(page.getByRole("button", { name: "Accept", exact: true }).first()).toBeVisible({ timeout: T });
		for (let project = 0; project < 3; project += 1) {
			if (project > 0) {
				const path = join(w.root, `project-${project}`);
				mkdirSync(join(path, ".git"), { recursive: true });
				await w.app.evaluate((_, folder) => { globalThis.__e2eDialog.open = [folder]; }, path);
				await page.getByRole("button", { name: "Add new project", exact: true }).first().click();
				await page.getByRole("menuitem", { name: "Use an existing folder" }).click();
				await expect(page.locator("[data-project-group]")).toHaveCount(project + 1, { timeout: T });
			}
			const start = project === 0 ? 1 : 0;
			const end = project === 2 ? 4 : 5;
			for (let index = start; index < end; index += 1) {
				if (project === 0 || index > 0) await newTab();
				if (project === 0 && index === 1) {
					await send(w, unread);
					await status(page, unread, "running");
				} else {
					await reply(`Quiet fixture ${project}-${index}`);
					if (project === 0 && index === 2) {
						w.model.release("sidebar-unread");
						await status(page, unread, "unread");
					}
				}
			}
		}
		await newTab();
		await send(w, running);
		await status(page, running, "running");
		const fixtureCount = await page.evaluate(async () => {
			const projects = (await window.namzu.projects()).filter((project) => !project.isChat);
			const rows = (await Promise.all(projects.map((project) => window.namzu.conversations(project.id)))).flat();
			return [projects.length, rows.filter((item) => item.title.includes("fixture")).length];
		});
		assert.deepEqual(fixtureCount, [3, 15]);
		// A first reply in a project that was just added can end before the window reports it as viewed.
		// This test needs exactly one unread conversation, so it reads the quiet ones as seen.
		await page.evaluate(async () => {
			const projects = (await window.namzu.projects()).filter((project) => !project.isChat);
			const rows = (await Promise.all(projects.map((project) => window.namzu.conversations(project.id)))).flat();
			for (const item of rows) if (item.title.startsWith("Quiet fixture")) await window.namzu.setConversationUnread(item.id, false);
		});

		const recents = () => page.locator(".sidebar-recents");
		const filter = (name) => recents().getByRole("button", { name: `Recents filter: ${name}` });
		const list = () => recents().locator("[data-thread-item]");
		const projects = page.locator('[data-sidebar-section="Projects"]');
		await projects.getByRole("button", { name: /^Projects/ }).click();
		await projects.getByRole("button", { name: "Show conversations that need you" }).click();
		await expect(filter("Needs you")).toBeVisible({ timeout: T });
		await expect(list().first().locator(".sidebar-conversation-button")).toHaveAttribute("aria-label", approval, { timeout: T });
		await expect(list()).toHaveCount(3, { timeout: T });
		assert.deepEqual(await list().evaluateAll((rows) => rows.map((item) => item.dataset.status)), ["permission", "running", "unread"]);

		await recents().getByRole("button", { name: approval, exact: true }).click();
		await expect(page.getByRole("button", { name: "Accept", exact: true }).first()).toBeVisible({ timeout: T });

		await filter("Needs you").click();
		await expect(list()).toHaveCount(1, { timeout: T });
		await expect(list().first()).toHaveAttribute("data-status", "running");
		await recents().getByRole("button", { name: running, exact: true }).click();
		await expect(page.getByRole("button", { name: "Stop" }).first()).toBeVisible({ timeout: T });
		await filter("Running").click();
		// All again: the ten most recent, plus the older conversation still waiting on its approval.
		await expect(list()).toHaveCount(11, { timeout: T });

		const runningRow = recents().getByRole("button", { name: running, exact: true });
		await runningRow.focus();
		await page.keyboard.press("Control+Space");
		const footer = () => page.getByRole("group", { name: "Selected conversations" });
		await expect(footer()).toContainText("1 selected");
		for (const width of [1280, 1000, 640]) {
			await w.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size, 820), width);
			await page.waitForFunction((size) => Math.abs(window.innerWidth - size) < 24, width);
			if (width === 640) {
				await page.getByRole("button", { name: "Toggle sidebar" }).click();
				await expect(page.locator("#namzu-sidebar")).toHaveClass(/\bopen\b/);
			}
			// The drawer slides in at 640px, so the footer's position settles after the class does.
			await expect.poll(async () => {
				const box = await footer().boundingBox();
				return box ? [Math.round(box.x) >= 0, Math.round(box.x + box.width) <= width] : [false, false];
			}, { timeout: T, message: `selection footer fits at ${width}px` }).toEqual([true, true]);
			await expect(filter("All")).toBeVisible();
		}
		await runningRow.focus();
		await page.keyboard.press("Escape");
		await expect(footer()).toHaveCount(0);
		await expect(runningRow).toBeFocused();

		// The open conversation anchors the range. One Shift-click selects four and one click archives.
		const ids = await list().evaluateAll((rows) => rows.map((item) => item.dataset.status));
		const at = ids.indexOf("running");
		assert.ok(at >= 0);
		const end = at + 3 < ids.length ? at + 3 : at - 3;
		assert.ok(ids.slice(Math.min(at, end), Math.max(at, end) + 1).every((kind) => kind === undefined || kind === "running"));
		await list().nth(end).locator(".sidebar-conversation-button").click({ modifiers: ["Shift"] });
		await expect(footer()).toContainText("4 selected");
		await footer().getByRole("button", { name: "Archive", exact: true }).click();
		await expect(page.getByText("Archived 3, 1 is still running.", { exact: true })).toHaveCount(1, { timeout: T });
		const archivedCount = () => page.evaluate(async () => {
			const projects = (await window.namzu.projects()).filter((project) => !project.isChat);
			return (await Promise.all(projects.map((project) => window.namzu.archivedConversations(project.id)))).flat().length;
		});
		assert.equal(await archivedCount(), 3);
		await expect(recents().locator("[data-thread-item]", { hasText: running })).toHaveAttribute("data-status", "running");
		await page.getByRole("button", { name: "Undo", exact: true }).click();
		await expect.poll(archivedCount, { timeout: T }).toBe(0);

		await filter("All").click();
		await expect(filter("Needs you")).toBeVisible();
		w.model.release("sidebar-batch");
		await turnOver(page);
		await relaunch(w);
		page = w.page;
		await expect(filter("Needs you")).toBeVisible({ timeout: T });
		await filter("Needs you").press("Enter");
		await expect(filter("Running")).toBeFocused();
		await filter("Running").press("Enter");
		await expect(filter("All")).toBeVisible();
		assert.deepEqual(w.faults, []);
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});
