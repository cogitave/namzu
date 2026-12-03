// The pane grid, measured in a real window. Changes, Files, Browser and Background tasks are tiles beside the
// conversation, each with a header of its own (44 high with a hairline under it, the title 20 in, controls 28
// square and 4 apart, the last 8 from the edge), a 1px edge on its left and, below another tile, on its top.
//   One column: a reading pane (Changes, Files, Browser) takes three fifths of the workspace, a tool pane
//   (Background tasks) a third, never under 280 and never leaving the conversation under 360. A second pane
//   goes under the first in the same column, half the height each; a third opens a second column, the two
//   sharing the side area (half the workspace, at least 560); a fourth goes under the third.
//   Seams: a 7px zone centred on the edge between the conversation and the first column, another between the
//   columns, and one across a column between its two tiles; each drags, takes the arrow keys 16 at a time,
//   goes back to its share on a double click, and stops at the limits (280 wide, 160 high, 360 for the
//   conversation); a dragged width is remembered for the conversation.
//   A workspace under 640 wide has no room for a column: one pane at a time lies over the conversation under a
//   40 high bar with the way back and a button per open pane. Two columns in a workspace that fits only one are
//   drawn stacked in one column and come back as they were when the window grows. Maximise makes a tile fill
//   the workspace and Restore puts it back.
// What the pane grid works out is unit-tested in src/renderer/pane-grid.test.ts; this file proves what it draws.
// Positions are relative to the grid's own box (the workspace under its header band). Scripted model, no paid
// call, no owner data.
// Run: pnpm --filter @namzu/desktop build && xvfb-run -a node --test --test-concurrency=1 e2e/ux-side-panels.test.mjs
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, relaunch, send } from "./harness.mjs";

const T = 60000;
const FOLDER = "src/some/very/deep/folder/for/the/list";
const RULES = [
	{
		match: /write the files/i,
		steps: [
			{ tool: "write", args: { path: `${FOLDER}/one/index.ts`, content: "export const one = 1\n" } },
			{ tool: "write", args: { path: `${FOLDER}/two/index.ts`, content: "export const two = 2\n" } },
			{ text: "Wrote the files." },
		],
	},
	{
		match: /\barka plan/,
		steps: [{ tool: "bash", args: { command: "sleep 300", run_in_background: true } }, { text: "Arka planda." }],
	},
];
const NAMES = { changes: "Changes", files: "Files", browser: "Browser", tasks: "Background tasks" };

const near = (a, b, why, tolerance = 1) => assert.ok(Math.abs(a - b) <= tolerance, `${why}: ${a} is not ${b}`);

async function size(w, width, height = 820) {
	await w.app.evaluate(
		({ BrowserWindow }, [wide, high]) => {
			for (const win of BrowserWindow.getAllWindows()) win.setSize(wide, high);
		},
		[width, height],
	);
	await expect
		.poll(() => w.page.evaluate(([x, y]) => Math.abs(window.innerWidth - x) + Math.abs(window.innerHeight - y), [width, height]), { timeout: T })
		.toBeLessThanOrEqual(3);
}

/** Every finite animation and transition has run to its end: the real final state, never a fixed wait. */
const finished = (w) =>
	w.page.evaluate(() =>
		Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY).map((a) => a.finished.catch(() => undefined))),
	);

/** What the pane grid has drawn: the grid, the conversation, each tile with its header and each seam. */
const READ = () => {
	const box = (el) => {
		const b = el.getBoundingClientRect();
		return { x: b.left, y: b.top, w: b.width, h: b.height, right: b.right, bottom: b.bottom };
	};
	const q = (selector) => document.querySelector(selector);
	const workspace = q(".workspace");
	// A window that is still starting has no workspace yet.
	if (!workspace || !q(".pane-grid") || !q(".topbar") || !q(".chat-stage")) return null;
	const tiles = {};
	for (const tile of document.querySelectorAll(".pane-tile")) {
		const header = tile.querySelector(".pane-header");
		const tileStyle = getComputedStyle(tile);
		const headerStyle = getComputedStyle(header);
		const buttons = [...header.querySelectorAll(".pane-actions button")].map((b) => ({ name: b.getAttribute("aria-label"), ...box(b) }));
		tiles[tile.dataset.pane] = {
			...box(tile),
			edge: [tileStyle.borderLeftWidth, tileStyle.borderTopWidth],
			header: { ...box(header), line: headerStyle.borderBottomWidth, padStart: headerStyle.paddingLeft, padEnd: headerStyle.paddingRight },
			title: box(tile.querySelector(".pane-title")),
			actions: box(tile.querySelector(".pane-actions")),
			buttons,
			body: box(tile.querySelector(".pane-body")),
			name: tile.getAttribute("aria-label"),
		};
	}
	const seams = [...document.querySelectorAll(".pane-divider")].map((d) => ({
		label: d.getAttribute("aria-label"),
		orientation: d.dataset.orientation,
		...box(d),
		now: Number(d.getAttribute("aria-valuenow")),
		min: Number(d.getAttribute("aria-valuemin")),
		max: Number(d.getAttribute("aria-valuemax")),
	}));
	const bar = q(".pane-overlay-bar");
	const chat = q(".chat-stage");
	return {
		win: { w: window.innerWidth, h: window.innerHeight },
		workspace: box(workspace),
		grid: box(q(".pane-grid")),
		topbar: box(q(".topbar")),
		chat: box(chat),
		chatHidden: getComputedStyle(chat).visibility === "hidden",
		mode: workspace.dataset.paneMode ?? "none",
		reserved: Number.parseFloat(workspace.style.getPropertyValue("--pane-reserved") || "0"),
		tiles,
		seams,
		bar: bar
			? { ...box(bar), line: getComputedStyle(bar).borderBottomWidth, buttons: [...bar.querySelectorAll("button")].map((b) => ({ name: b.textContent.trim(), pressed: b.getAttribute("aria-pressed") })) }
			: null,
		open: [...document.querySelectorAll("[data-pane-button]")].map((b) => ({ kind: b.dataset.paneButton, pressed: b.getAttribute("aria-pressed"), fill: getComputedStyle(b).backgroundColor, name: b.getAttribute("aria-label") })),
	};
};

/** The drawn state once the conversation has taken the width the panes leave it and every transition is over. */
async function drawn(w) {
	await expect
		.poll(async () => {
			const m = await w.page.evaluate(READ);
			return m !== null && Math.abs(m.chat.w - (m.grid.w - m.reserved)) < 0.6;
		}, { timeout: T })
		.toBe(true);
	await finished(w);
	return w.page.evaluate(READ);
}

/** The drawn state once `ready` holds for it (a resize is answered a moment after the window changes) and every transition is over. */
async function drawnWhen(w, ready) {
	await expect.poll(async () => {
		const read = await w.page.evaluate(READ);
		return read !== null && ready(read);
	}, { timeout: T }).toBe(true);
	return drawn(w);
}

const side = (kind, width) => Math.round(Math.min(Math.max(width * (kind === "tasks" ? 1 / 3 : 3 / 5), 280), width - 360));
const twoSide = (width) => Math.round(Math.min(Math.max(Math.max(560, Math.min(width / 2, width - 360)), 560), width - 360));

/** A world whose settings allow full access, so a command can be handed to a background job. */
async function world() {
	const w = await createWorld({ rules: RULES, tabs: "hidden" });
	writeFileSync(join(w.home, "config.yaml"), "permissions:\n  allowBypassMode: true\n");
	return w;
}

/** Writes two files (so Changes has something to list) and starts a background job (so Background tasks has a button). */
async function prepare(w, width = 1280, height = 820) {
	await launch(w);
	await openProject(w);
	await size(w, width, height);
	await w.page.getByRole("button", { name: /^Permissions/ }).click();
	await w.page.getByRole("menuitemradio", { name: /Full access/ }).click();
	await w.page.getByRole("alertdialog", { name: "Allow Namzu full access?" }).getByRole("button", { name: "Enable full access" }).click();
	await expect(w.page.getByRole("button", { name: /Permissions: Full access/ })).toBeVisible({ timeout: T });
	await send(w, "Please write the files");
	await expect(w.page.getByText("Wrote the files.")).toBeVisible({ timeout: T });
	await send(w, "arka plan");
	await expect(w.page.getByText("Arka planda.")).toBeVisible({ timeout: T });
	await expect(w.page.getByRole("button", { name: "Stop reply" })).toHaveCount(0, { timeout: T });
	await expect(w.page.locator('[data-pane-button="tasks"]')).toBeVisible({ timeout: T });
}

const paneButton = (w, kind) => w.page.locator(`[data-pane-button="${kind}"]`);
async function open(w, kind) {
	await paneButton(w, kind).click();
	await expect(w.page.locator(`.pane-tile[data-pane="${kind}"]`)).toBeVisible({ timeout: T });
	return drawn(w);
}
const seam = (m, label, at = 0) => m.seams.filter((s) => s.label === label)[at];
const centre = (s) => ({ x: s.x + s.w / 2, y: s.y + s.h / 2 });

/** Tiles inside a column are one above the other: the tops add up to the heights, from the grid's top. */
function assertFills(m, kinds, label) {
	const tiles = kinds.map((k) => m.tiles[k]);
	near(tiles[0].y, m.grid.y, `${label}: the first tile starts at the grid's top`);
	tiles.forEach((t, i) => {
		if (i > 0) near(t.y, tiles[i - 1].bottom, `${label}: ${kinds[i]} starts where ${kinds[i - 1]} ends`);
	});
	near(tiles.at(-1).bottom, m.grid.bottom, `${label}: the last tile ends at the grid's bottom`);
}

for (const [width, height] of [
	[1280, 820],
	[1440, 900],
]) {
	test(`${width} by ${height}: a reading pane takes three fifths and has a header 44 high, controls 28 square, a seam and an edge`, { timeout: 280000 }, async () => {
		const w = await world();
		let failed = true;
		try {
			await prepare(w, width, height);
			let m = await drawn(w);
			assert.equal(m.mode, "none", "no pane is open at the start");
			near(m.chat.w, m.grid.w, "the conversation has the whole workspace");
			assert.deepEqual(Object.keys(m.tiles), [], "no tile");
			assert.deepEqual(m.seams, [], "no seam");
			for (const kind of ["changes", "browser", "files", "tasks"]) assert.equal(m.open.find((o) => o.kind === kind).pressed, "false", `${kind}: its button says it is closed`);
			const closedFill = m.open.find((o) => o.kind === "files").fill;

			m = await open(w, "changes");
			assert.equal(m.mode, "grid");
			const t = m.tiles.changes;
			const width3 = side("changes", m.grid.w);
			near(t.w, width3, "a reading pane is three fifths of the workspace");
			near(m.reserved, t.w, "the conversation is told how much room the pane leaves it");
			near(m.chat.w, m.grid.w - t.w, "the conversation keeps the rest");
			assert.ok(m.chat.w >= 360, "which is at least 360");
			near(t.x, m.grid.x + m.chat.w, "the pane is at the right of the conversation");
			near(t.right, m.grid.right, "and ends at the workspace's right edge");
			near(t.y, m.topbar.bottom, "it starts under the header band");
			near(t.bottom, m.workspace.bottom, "and runs to the window's bottom");
			assert.deepEqual(t.edge, ["1px", "0px"], "a 1px edge on its left and none on its top");
			// Its header: 44 high with a hairline under it, the title 20 in, the controls 28 square, 4 apart, the last 8 from the edge.
			near(t.header.h, 44, "the header is 44 high");
			near(t.header.y, t.y, "the header is the pane's first row");
			near(t.header.x, t.x + 1, "the header starts inside the edge");
			assert.equal(t.header.line, "1px", "a 1px line under the header");
			assert.deepEqual([t.header.padStart, t.header.padEnd], ["20px", "8px"], "the title is 20 in and the controls 8 from the edge");
			near(t.title.x - t.header.x, 20, "the title is 20 in");
			assert.ok(t.buttons.length >= 3, `Changes has its own controls and the grid's (${t.buttons.map((b) => b.name).join(", ")})`);
			t.buttons.forEach((b, i) => {
				near(b.w, 28, `${b.name}: 28 wide`);
				near(b.h, 28, `${b.name}: 28 high`);
				near(b.y + b.h / 2, t.header.y + (t.header.h - 1) / 2, `${b.name}: centred in the header`, 1);
				if (i > 0) near(b.x - t.buttons[i - 1].right, 4, `${b.name}: 4 from the control before it`);
			});
			near(t.right - t.buttons.at(-1).right, 8, "the last control is 8 from the right edge");
			assert.deepEqual(t.buttons.slice(-2).map((b) => b.name), ["Maximise Changes", "Close Changes"], "every tile ends with Maximise and Close");
			near(t.body.y, t.header.bottom, "the body is under the header");
			near(t.body.bottom, t.bottom, "and runs to the pane's bottom");
			// The seam between the conversation and the pane: 7 wide, centred on the pane's edge, as high as the grid.
			const s = seam(m, "Resize panes");
			assert.equal(s.orientation, "vertical");
			near(s.w, 7, "the seam is a 7px zone", 0.01);
			near(s.x + s.w / 2, t.x, "centred on the pane's edge");
			near(s.y, m.grid.y, "it starts at the grid's top");
			near(s.h, m.grid.h, "and is as high as the grid");
			near(s.now, t.w, "its value is the pane's width");
			assert.equal(s.min, 280, "no narrower than 280");
			near(s.max, m.grid.w - 360, "and the conversation keeps 360");
			assert.equal(m.seams.length, 1, "one seam with one pane");
			// The button of the open pane is pressed and filled; the others are neither.
			for (const o of m.open) {
				if (o.kind === "changes") {
					assert.equal(o.pressed, "true");
					assert.notEqual(o.fill, closedFill, "the open pane's button is filled");
				} else if (o.kind !== "session") assert.equal(o.pressed, "false", `${o.kind}: not pressed`);
			}
			// Closing puts the conversation back to the whole workspace.
			await w.page.getByRole("button", { name: "Close Changes" }).click();
			await expect(w.page.locator(".pane-tile")).toHaveCount(0, { timeout: T });
			m = await drawn(w);
			assert.equal(m.mode, "none");
			near(m.chat.w, m.grid.w, "the conversation has the whole workspace again");
			assert.equal(m.seams.length, 0, "and no seam");
			assert.equal(m.open.find((o) => o.kind === "changes").pressed, "false");
			failed = false;
		} finally {
			await dispose(w, { failed });
		}
	});
}

test("Files and Browser are reading panes; Background tasks is a tool pane and takes a third; a wide window does not cap them", { timeout: 280000 }, async () => {
	const w = await world();
	let failed = true;
	try {
		await prepare(w, 1760, 900);
		for (const kind of ["files", "browser", "tasks"]) {
			let m = await open(w, kind);
			const t = m.tiles[kind];
			assert.deepEqual(Object.keys(m.tiles), [kind]);
			near(t.w, side(kind, m.grid.w), `${kind}: ${kind === "tasks" ? "a third" : "three fifths"} of ${m.grid.w}`);
			near(m.chat.w, m.grid.w - t.w, `${kind}: the conversation keeps the rest`);
			assert.equal(t.name, NAMES[kind], `${kind}: the tile is named for its pane`);
			near(t.header.h, 44, `${kind}: its header is 44 high`);
			assert.deepEqual(t.buttons.slice(-2).map((b) => b.name), [`Maximise ${NAMES[kind]}`, `Close ${NAMES[kind]}`], `${kind}: it ends with Maximise and Close`);
			near(t.right - t.buttons.at(-1).right, 8, `${kind}: the last control is 8 from the right edge`);
			for (const b of t.buttons) near(b.h, 28, `${kind}: ${b.name} is 28 high`);
			await w.page.getByRole("button", { name: `Close ${NAMES[kind]}` }).click();
			await expect(w.page.locator(".pane-tile")).toHaveCount(0, { timeout: T });
			await drawn(w);
		}
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

test("a second pane goes under the first, a third opens a second column and a fourth goes under it, each tile with its own header", { timeout: 280000 }, async () => {
	const w = await world();
	let failed = true;
	try {
		await prepare(w);
		await open(w, "changes");
		let m = await open(w, "files");
		// Two panes: one column, one above the other, half the grid's height each, a hairline on the lower one's top.
		assert.equal(m.mode, "grid");
		const [upper, lower] = [m.tiles.changes, m.tiles.files];
		near(upper.w, side("changes", m.grid.w), "the column keeps its width");
		near(lower.x, upper.x, "the second pane is in the same column");
		near(lower.w, upper.w, "and as wide");
		assertFills(m, ["changes", "files"], "one column");
		near(upper.h, m.grid.h / 2, "half the height each", 1);
		near(lower.h, m.grid.h / 2, "half the height each", 1);
		assert.deepEqual(lower.edge, ["1px", "1px"], "the lower tile has a hairline on its top as well");
		assert.deepEqual(upper.edge, ["1px", "0px"]);
		for (const t of [upper, lower]) {
			near(t.header.h, 44, `${t.name}: its own header is 44 high`);
			near(t.header.y, t.name === "Files" ? lower.y + 1 : upper.y, `${t.name}: the header is the tile's first row`, 1);
			assert.equal(t.header.line, "1px", `${t.name}: a line under its header`);
		}
		// The seam across the column: 7 high, as wide as the column, centred on the line between the tiles.
		const across = seam(m, "Resize panes in this column");
		assert.equal(across.orientation, "horizontal");
		near(across.h, 7, "the seam between two tiles is a 7px zone", 0.01);
		near(across.w, upper.w, "as wide as the column");
		near(across.x, upper.x, "from the column's left edge");
		near(across.y + across.h / 2, lower.y, "centred on the line between them");
		near(across.now, upper.h, "its value is the upper tile's height");
		assert.equal(across.min, 160, "no shorter than 160");
		near(across.max, m.grid.h - 160, "the lower tile keeps 160");
		assert.equal(m.seams.length, 2, "the side seam and the one across the column");

		// A third pane opens a second column: the side area is half the workspace (at least 560), shared equally.
		m = await open(w, "browser");
		const sideTwo = twoSide(m.grid.w);
		near(m.reserved, sideTwo, "the panes take half the workspace between them");
		near(m.chat.w, m.grid.w - sideTwo, "the conversation keeps the rest");
		const [first, second] = [m.tiles.changes, m.tiles.browser];
		near(first.w, sideTwo / 2, "the first column is half of the side area");
		near(second.w, sideTwo / 2, "the second column is the other half");
		near(second.x, first.right, "the second column starts where the first ends");
		near(second.right, m.grid.right, "and ends at the workspace's right edge");
		near(second.y, m.grid.y, "the third pane is at the top of the new column");
		near(second.h, m.grid.h, "and fills it");
		near(m.tiles.files.x, first.x, "Files stays under Changes");
		near(m.tiles.files.w, first.w, "at the column's width");
		const columns = seam(m, "Resize columns");
		assert.equal(columns.orientation, "vertical");
		near(columns.w, 7, "the seam between columns is a 7px zone", 0.01);
		near(columns.x + columns.w / 2, second.x, "centred on the second column's edge");
		near(columns.now, first.w, "its value is the first column's width");

		// A fourth pane goes under the third.
		m = await open(w, "tasks");
		const [top, bottom] = [m.tiles.browser, m.tiles.tasks];
		near(bottom.x, top.x, "the fourth pane is in the second column");
		near(bottom.w, top.w, "and as wide");
		assertFills(m, ["browser", "tasks"], "the second column");
		assertFills(m, ["changes", "files"], "the first column");
		for (const kind of ["changes", "files", "browser", "tasks"]) {
			const t = m.tiles[kind];
			near(t.header.h, 44, `${kind}: its own header is 44 high`);
			assert.deepEqual(t.buttons.slice(-2).map((b) => b.name), [`Maximise ${NAMES[kind]}`, `Close ${NAMES[kind]}`], `${kind}: it ends with Maximise and Close`);
			near(t.right - t.buttons.at(-1).right, 8, `${kind}: the last control is 8 from its right edge`);
		}
		assert.equal(m.seams.filter((s) => s.label === "Resize panes in this column").length, 2, "a seam across each column");
		// Closing a pane gives its column's room to the one that is left.
		await w.page.getByRole("button", { name: "Close Files" }).click();
		await expect(w.page.locator('.pane-tile[data-pane="files"]')).toHaveCount(0, { timeout: T });
		m = await drawn(w);
		near(m.tiles.changes.h, m.grid.h, "a tile left alone in its column fills it");
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

test("a workspace under 640 wide has one pane at a time over the conversation, at the edge and not before", { timeout: 280000 }, async () => {
	const w = await world();
	let failed = true;
	try {
		await prepare(w);
		const closed = await drawn(w);
		const rail = closed.win.w - closed.workspace.w;
		await open(w, "changes");
		await open(w, "tasks");
		// 640 is the first workspace that leaves a conversation of 360 beside a column of 280.
		await size(w, rail + 640);
		let m = await drawnWhen(w, (read) => read.mode === "grid" && Math.abs(read.workspace.w - 640) < 2 && Math.abs(read.tiles.changes?.w - 280) < 2);
		near(m.workspace.w, 640, "the workspace is 640 wide", 2);
		assert.equal(m.mode, "grid", "at 640 the panes still sit beside the conversation");
		assert.equal(m.bar, null, "with no bar");
		near(m.chat.w, 360, "which keeps 360", 2);
		near(m.tiles.changes.w, 280, "beside a column at its floor of 280", 2);
		assert.equal(m.tiles.tasks.x, m.tiles.changes.x, "both panes stack in the one column that fits");
		await size(w, rail + 638);
		m = await drawnWhen(w, (read) => read.mode === "overlay");
		assert.equal(m.mode, "overlay", "two pixels narrower the pane lies over the conversation");
		// The bar: 40 high at the grid's top with a hairline under it, the way back and a button per open pane.
		assert.ok(m.bar, "a bar over the pane");
		near(m.bar.y, m.grid.y, "the bar starts at the grid's top");
		near(m.bar.h, 40, "the bar is 40 high");
		near(m.bar.w, m.grid.w, "and as wide as the grid");
		assert.equal(m.bar.line, "1px");
		assert.deepEqual(m.bar.buttons.map((b) => b.name), ["Back to conversation", "Changes", "Background tasks"], "the way back is a word, then a button per open pane");
		assert.deepEqual(m.bar.buttons.slice(1).map((b) => b.pressed), ["false", "true"], "the pane that was opened last is in front");
		// One pane fills the grid under the bar; the conversation is underneath, still there but out of sight.
		assert.deepEqual(Object.keys(m.tiles), ["tasks"], "only the front pane is drawn");
		const front = m.tiles.tasks;
		near(front.x, m.grid.x, "the pane takes the grid's width");
		near(front.w, m.grid.w, "the pane takes the grid's width");
		near(front.y, m.bar.bottom, "it starts under the bar");
		near(front.bottom, m.grid.bottom, "and runs to the bottom");
		near(m.reserved, 0, "the conversation is not told to make room");
		assert.equal(m.chatHidden, true, "the conversation is hidden, not removed");
		assert.equal(m.seams.length, 0, "no seam to move while it lies over");
		// The other button brings the other pane forward.
		await w.page.locator(".pane-overlay-bar").getByRole("button", { name: "Changes", exact: true }).click();
		await expect(w.page.locator('.pane-tile[data-pane="changes"]')).toBeVisible({ timeout: T });
		m = await drawn(w);
		assert.deepEqual(Object.keys(m.tiles), ["changes"], "Changes is in front");
		assert.deepEqual(m.bar.buttons.slice(1).map((b) => b.pressed), ["true", "false"]);
		// The way back shows the conversation again and closes the panes.
		await w.page.getByRole("button", { name: "Back to conversation" }).click();
		await expect(w.page.locator(".pane-tile")).toHaveCount(0, { timeout: T });
		m = await drawn(w);
		assert.equal(m.mode, "none");
		assert.equal(m.chatHidden, false, "the conversation is back");
		near(m.chat.w, m.grid.w, "and has the whole workspace");
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

test("two columns in a workspace that fits one are drawn stacked in one column, and come back as they were", { timeout: 280000 }, async () => {
	const w = await world();
	let failed = true;
	try {
		await prepare(w);
		const closed = await drawn(w);
		const rail = closed.win.w - closed.workspace.w;
		for (const kind of ["changes", "files", "browser", "tasks"]) await open(w, kind);
		const before = await drawn(w);
		assert.equal(before.seams.filter((s) => s.label === "Resize columns").length, 1, "two columns at 1280");
		// 800 wide fits one column (920 fits two).
		await size(w, rail + 800);
		let m = await drawnWhen(w, (read) => read.mode === "grid" && new Set(Object.values(read.tiles).map((t) => Math.round(t.x))).size === 1 && Object.keys(read.tiles).length === 4);
		assert.equal(m.mode, "grid", "still beside the conversation");
		assert.deepEqual(Object.keys(m.tiles).sort(), ["browser", "changes", "files", "tasks"], "every pane is still drawn");
		const xs = new Set(Object.values(m.tiles).map((t) => Math.round(t.x)));
		assert.equal(xs.size, 1, "all four are in one column");
		assertFills(m, ["changes", "files", "browser", "tasks"], "the folded column");
		for (const t of Object.values(m.tiles)) near(t.h, m.grid.h / 4, `${t.name}: a quarter of the height each`, 1.5);
		assert.equal(m.seams.filter((s) => s.label === "Resize columns").length, 0, "no seam between columns");
		assert.equal(m.seams.filter((s) => s.label === "Resize panes in this column").length, 0, "and none between tiles that are folded together");
		near(m.tiles.changes.w, side("changes", m.grid.w), "the column is three fifths of the workspace");
		for (const t of Object.values(m.tiles)) near(t.header.h, 44, `${t.name}: each still has its header`);
		// Back to 1280: the layout is the one that was built, nothing was rewritten on the way.
		await size(w, rail + 992);
		m = await drawnWhen(w, (read) => read.seams.some((seam) => seam.label === "Resize columns"));
		for (const kind of ["changes", "files", "browser", "tasks"]) {
			for (const key of ["x", "y", "w", "h"]) near(m.tiles[kind][key], before.tiles[kind][key], `${kind}: ${key} as before`, 1.5);
		}
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

test("the side seam drags, takes the arrows 16 at a time, stops at its limits, goes back on a double click and is remembered", { timeout: 280000 }, async () => {
	const w = await world();
	let failed = true;
	try {
		await prepare(w);
		// The window's saved state lives in the app's main process: view-state.json in its data folder.
		const stored = () => {
			try {
				const entries = JSON.parse(readFileSync(join(w.userData, "view-state.json"), "utf8")).entries ?? {};
				return Object.entries(entries)
					.filter(([key]) => key.startsWith("namzu.panes.1."))
					.map(([, entry]) => JSON.parse(entry.v ?? "{}"));
			} catch {
				return [];
			}
		};
		const dragTo = async (x) => {
			const m = await w.page.evaluate(READ);
			const at = centre(seam(m, "Resize panes"));
			await w.page.mouse.move(at.x, at.y);
			await w.page.mouse.down();
			await w.page.mouse.move((at.x + x) / 2, at.y, { steps: 5 });
			await w.page.mouse.move(x, at.y, { steps: 5 });
			await w.page.mouse.up();
		};
		let m = await open(w, "changes");
		const natural = m.tiles.changes.w;
		near(natural, side("changes", m.grid.w), "it starts at its share");
		// Drag the seam 100 to the right: the pane is 100 narrower.
		await dragTo(m.tiles.changes.x + 100);
		await expect.poll(async () => Math.round((await w.page.evaluate(READ)).tiles.changes.w), { timeout: T }).toBe(natural - 100);
		m = await drawn(w);
		near(m.tiles.changes.w, natural - 100, "a drag moves the seam");
		near(m.chat.w, m.grid.w - m.tiles.changes.w, "the conversation takes what the pane gives up");
		near(seam(m, "Resize panes").now, natural - 100, "the seam's value follows");
		await expect.poll(() => stored().map((l) => l.oneWidth), { timeout: T }).toEqual([natural - 100]);
		// The arrows: left makes the pane wider by 16, right narrower by 16.
		await w.page.getByRole("separator", { name: "Resize panes", exact: true }).focus();
		await w.page.keyboard.press("ArrowLeft");
		await expect.poll(async () => Math.round((await w.page.evaluate(READ)).tiles.changes.w), { timeout: T }).toBe(natural - 100 + 16);
		await w.page.keyboard.press("ArrowRight");
		await w.page.keyboard.press("ArrowRight");
		await expect.poll(async () => Math.round((await w.page.evaluate(READ)).tiles.changes.w), { timeout: T }).toBe(natural - 100 - 16);
		// The line on the seam shows while the pointer or focus is on it.
		const line = await w.page.evaluate(() => getComputedStyle(document.querySelector(".pane-divider"), "::after"));
		assert.notEqual(line.backgroundColor, "rgba(0, 0, 0, 0)", "the line shows while the seam has focus");
		assert.equal(line.width, "2px", "and is 2 wide");
		// The limits: dragged all the way left the conversation keeps 360, all the way right the pane keeps 280.
		m = await drawn(w);
		await dragTo(m.grid.x + 5);
		m = await drawn(w);
		near(m.chat.w, 360, "dragged to the left the conversation keeps 360");
		near(m.tiles.changes.w, m.grid.w - 360, "and the pane takes the rest");
		await dragTo(m.grid.right - 5);
		m = await drawn(w);
		near(m.tiles.changes.w, 280, "dragged to the right the pane keeps 280");
		// A double click puts the share back and forgets the width.
		const at = centre(seam(m, "Resize panes"));
		await w.page.mouse.dblclick(at.x, at.y);
		await expect.poll(async () => Math.round((await w.page.evaluate(READ)).tiles.changes.w), { timeout: T }).toBe(natural);
		await expect.poll(() => stored().map((l) => l.oneWidth ?? null), { timeout: T }).toEqual([null]);
		// A drag is remembered over a restart: the pane comes back at the dragged width.
		m = await drawn(w);
		await dragTo(m.tiles.changes.x + 60);
		await expect.poll(async () => Math.round((await w.page.evaluate(READ)).tiles.changes.w), { timeout: T }).toBe(natural - 60);
		await expect.poll(() => stored().map((l) => l.oneWidth), { timeout: T }).toEqual([natural - 60]);
		await relaunch(w);
		await size(w, 1280, 820);
		// The pane comes back with the conversation, at the width it was dragged to.
		await expect(w.page.locator('.pane-tile[data-pane="changes"]')).toBeVisible({ timeout: T });
		m = await drawnWhen(w, (read) => Math.abs(read.tiles.changes?.w - (natural - 60)) < 1.5);
		near(m.tiles.changes.w, natural - 60, "a restart keeps the pane and the dragged width");
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

test("the seams across a column and between columns drag, take the arrows, stop at their limits and go back on a double click", { timeout: 280000 }, async () => {
	const w = await world();
	let failed = true;
	try {
		// A wide window: at 1280 the two columns are each at their floor of 280 and have nowhere to go.
		await prepare(w, 1760, 900);
		await open(w, "changes");
		let m = await open(w, "files");
		const half = m.tiles.changes.h;
		const dragSeam = async (label, to) => {
			const read = await w.page.evaluate(READ);
			const at = centre(seam(read, label));
			await w.page.mouse.move(at.x, at.y);
			await w.page.mouse.down();
			await w.page.mouse.move(to.x ?? at.x, to.y ?? at.y, { steps: 8 });
			await w.page.mouse.up();
		};
		const upperHeight = async () => Math.round((await w.page.evaluate(READ)).tiles.changes.h);
		// Across the column: drag 100 down, and the upper tile is 100 taller.
		let at = centre(seam(m, "Resize panes in this column"));
		await dragSeam("Resize panes in this column", { y: at.y + 100 });
		await expect.poll(upperHeight, { timeout: T }).toBe(Math.round(half + 100));
		m = await drawn(w);
		assertFills(m, ["changes", "files"], "after the drag");
		near(m.tiles.files.h, m.grid.h - half - 100, "the lower tile has what is left");
		near(seam(m, "Resize panes in this column").now, half + 100, "the seam's value follows");
		// The arrows move it 16: down makes the upper tile taller.
		await w.page.getByRole("separator", { name: "Resize panes in this column" }).focus();
		await w.page.keyboard.press("ArrowDown");
		await expect.poll(upperHeight, { timeout: T }).toBe(Math.round(half + 100 + 16));
		await w.page.keyboard.press("ArrowUp");
		await w.page.keyboard.press("ArrowUp");
		await expect.poll(upperHeight, { timeout: T }).toBe(Math.round(half + 100 - 16));
		// The limits: neither tile goes under 160.
		m = await drawn(w);
		await dragSeam("Resize panes in this column", { y: m.grid.y + 5 });
		await expect.poll(upperHeight, { timeout: T }).toBe(160);
		await dragSeam("Resize panes in this column", { y: m.grid.bottom - 5 });
		m = await drawn(w);
		near(m.tiles.files.h, 160, "the lower tile keeps 160");
		// A double click puts the halves back.
		at = centre(seam(m, "Resize panes in this column"));
		await w.page.mouse.dblclick(at.x, at.y);
		await expect.poll(upperHeight, { timeout: T }).toBe(Math.round(half));

		// Between columns: a third pane makes a second one; the seam moves the first column's width.
		m = await open(w, "browser");
		const column = m.tiles.changes.w;
		at = centre(seam(m, "Resize columns"));
		await dragSeam("Resize columns", { x: at.x + 40 });
		await expect.poll(async () => Math.round((await w.page.evaluate(READ)).tiles.changes.w), { timeout: T }).toBe(Math.round(column + 40));
		m = await drawn(w);
		near(m.tiles.browser.w, m.reserved - m.tiles.changes.w, "the second column has what the first leaves");
		near(m.tiles.browser.x, m.tiles.changes.right, "and starts where it ends");
		// Neither column goes under 280.
		await dragSeam("Resize columns", { x: m.grid.x + m.chat.w + 5 });
		await expect.poll(async () => Math.round((await w.page.evaluate(READ)).tiles.changes.w), { timeout: T }).toBe(280);
		m = await drawn(w);
		await dragSeam("Resize columns", { x: m.grid.right - 5 });
		await expect.poll(async () => Math.round((await w.page.evaluate(READ)).tiles.browser.w), { timeout: T }).toBe(280);
		m = await drawn(w);
		at = centre(seam(m, "Resize columns"));
		await w.page.mouse.dblclick(at.x, at.y);
		await expect.poll(async () => Math.round((await w.page.evaluate(READ)).tiles.changes.w), { timeout: T }).toBe(Math.round(column));
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

test("Maximise makes a tile fill the workspace, the conversation stays underneath, and Restore puts everything back", { timeout: 280000 }, async () => {
	const w = await world();
	let failed = true;
	try {
		await prepare(w);
		await open(w, "changes");
		const before = await open(w, "files");
		await w.page.getByRole("button", { name: "Maximise Files" }).click();
		await expect(w.page.getByRole("button", { name: "Restore Files" })).toBeVisible({ timeout: T });
		let m = await drawn(w);
		assert.equal(m.mode, "maximised");
		assert.deepEqual(Object.keys(m.tiles), ["files"], "only the maximised tile is drawn");
		const t = m.tiles.files;
		near(t.x, m.grid.x, "it starts at the grid's left");
		near(t.w, m.grid.w, "it takes the grid's width");
		near(t.y, m.grid.y, "it starts at the grid's top");
		near(t.h, m.grid.h, "and its height");
		assert.equal(m.chatHidden, true, "the conversation is hidden underneath, not removed");
		near(m.reserved, 0, "it is not asked to make room");
		assert.equal(m.seams.length, 0, "there is no seam to move");
		near(t.header.h, 44, "the tile keeps its header");
		near(t.right - t.buttons.at(-1).right, 8, "and its controls");
		await w.page.getByRole("button", { name: "Restore Files" }).click();
		await expect(w.page.getByRole("button", { name: "Maximise Files" })).toBeVisible({ timeout: T });
		m = await drawn(w);
		assert.equal(m.mode, "grid");
		assert.equal(m.chatHidden, false);
		for (const kind of ["changes", "files"]) {
			for (const key of ["x", "y", "w", "h"]) near(m.tiles[kind][key], before.tiles[kind][key], `${kind}: ${key} as before`, 1.5);
		}
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});
