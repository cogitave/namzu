// The Settings dialog and the search overlay obey one set of numbers, measured in the real app.
//   The dialog (1280 by 820): min(1024, window - 256) wide and min(761, window - 72) high, centred, radius 12 with a
//   1px edge, over a scrim of 52 percent black; its title band is 44 high with a hairline under it, the title 16
//   from the left, a 28 square close button 8 from the top and right edges. The section list on the left is 211
//   wide (never under 168, 56 once the dialog is under 520 wide and the names are left to the screen reader),
//   with a 28 high search box 16 from its top and sides (radius 8), rows 32 high 2 apart in groups 24 apart, the
//   open one marked and filled. The section on the right starts at the list's edge; its column is 768 wide (less
//   in a narrow dialog), 16 from the list and 16 under the title band, with the section title block first.
//   In the column: a group heading is 15/22 at weight 600 with 40 above and 16 under; a row is padded 12 above and
//   below its taller side, so a row with only a label and a control is 52 high and one with a single line of
//   description 68; every control ends on the column's right edge and is centred on its row; buttons and
//   selects are 28 high with radius 8; the switch is 36 by 20 with a 16 px knob 2 from its edge.
//   Selection controls are not lime: a switch that is on, a chosen radio and a checked box use the text
//   colour, the control stands at least 3 to 1 against its ground in both themes, and on and off differ by the
//   knob's side, not only by colour.
//   In a narrower dialog (900, 700 and 600 wide windows) the list narrows to 168 and then to icons, a lone switch
//   stays beside its label and nothing runs past the dialog's edge.
//   The search overlay: min(672px, 100vw - 32px) wide, min(584px, 70dvh) high, its centre 18 below the window's
//   centre, radius 16; the input row 33 high, 18 under the top edge and 24 from each side, with a bare close
//   glyph at the right; rows 36 high with radius 8, a 16 px icon 12 in and the title 40 in; only the
//   highlighted row shows its right-hand hints; a group's caption 12/16 with 8 above the first row; a footer
//   42 high under a full-width hairline with key boxes 18 high; the same 50 percent scrim as a dialog.
//   Models, Speech and Updates follow the same group and row rules: their rows are padded 12, a download row is
//   68 high, buttons are 28 and centred on their row, and no row button is lime.
// Every vertical position is measured against the element it sits next to or the window's centre, never as an
// absolute window y. Scripted model, no paid call, no owner data.
// Run: pnpm --filter @namzu/desktop build && xvfb-run -a node --test --test-concurrency=1 e2e/ux-settings-measures.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject } from "./harness.mjs";

const T = 60000;

async function size(w, width, height) {
	await w.app.evaluate(
		({ BrowserWindow }, [wide, high]) => {
			for (const win of BrowserWindow.getAllWindows()) win.setSize(wide, high);
		},
		[width, height],
	);
	await expect
		.poll(() => w.page.evaluate(([x, y]) => Math.abs(window.innerWidth - x) + Math.abs(window.innerHeight - y), [width, height]), { timeout: T })
		.toBeLessThanOrEqual(4);
}

async function theme(w, value) {
	await w.page.evaluate((next) => {
		localStorage.setItem("namzu.appearance", next);
		window.dispatchEvent(new StorageEvent("storage", { key: "namzu.appearance", newValue: next }));
	}, value);
	await expect(w.page.locator("html")).toHaveClass(value === "dark" ? /dark/ : /^(?!.*dark)/);
}

const settled = (w) =>
	w.page.evaluate(() =>
		Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))),
	);

/** Settings is a dialog: it opens from the sidebar's button and stays over the app until it is closed. */
async function openSettings(w) {
	const nav = w.page.getByRole("navigation", { name: "Settings sections" });
	if ((await nav.count()) === 0) await w.page.getByRole("button", { name: "Settings", exact: true }).click();
	await expect(nav).toBeVisible({ timeout: T });
	await settled(w);
	return nav;
}

async function openSection(w, name) {
	const nav = await openSettings(w);
	await nav.getByRole("button", { name, exact: true }).click();
	await expect(w.page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible({ timeout: T });
	await expect(nav.getByRole("button", { name, exact: true })).toHaveAttribute("aria-current", "page", { timeout: T });
	await settled(w);
}

const near = (actual, want, label, slack = 0.5) => assert.ok(Math.abs(actual - want) <= slack, `${label}: ${actual} is not ${want}`);

/** A colour of any CSS form, as [r, g, b, a] on a 0..255 scale, read by painting it. */
const PAINT = (css) => {
	const c = document.createElement("canvas").getContext("2d");
	c.clearRect(0, 0, 1, 1);
	c.fillStyle = css;
	c.fillRect(0, 0, 1, 1);
	return [...c.getImageData(0, 0, 1, 1).data];
};

const world = (options = {}) =>
	createWorld({ tabs: "hidden", models: [{ id: "gpt-e2e-1", context_window: 128000 }, "gpt-e2e-0"], rules: [{ match: /hello/, steps: [{ text: "Hello there." }] }], ...options });

/** What the dialog's frame draws: the panel, its scrim, title band, close button and section list. */
const FRAME = () => {
	const box = (el) => {
		const b = el.getBoundingClientRect();
		return { x: b.left, y: b.top, w: b.width, h: b.height, right: b.right, bottom: b.bottom };
	};
	const q = (selector) => document.querySelector(selector);
	const dialog = q(".settings-dialog");
	const dialogStyle = getComputedStyle(dialog);
	const title = q(".settings-dialog-title");
	const heading = title.querySelector("h2");
	const nav = q(".settings-dialog-nav");
	const search = q(".settings-nav-search");
	const buttons = [...document.querySelectorAll(".settings-sidebar-navigation button")];
	const current = buttons.filter((b) => b.getAttribute("aria-current") === "page");
	return {
		win: { w: window.innerWidth, h: window.innerHeight },
		dialog: box(dialog),
		radius: dialogStyle.borderTopLeftRadius,
		edge: dialogStyle.borderTopWidth,
		scrim: getComputedStyle(q(".settings-dialog-scrim")).backgroundColor,
		title: { ...box(title), line: getComputedStyle(title).boxShadow },
		heading: { ...box(heading), size: getComputedStyle(heading).fontSize, lineHeight: getComputedStyle(heading).lineHeight, weight: getComputedStyle(heading).fontWeight, text: heading.textContent },
		close: box(q(".settings-dialog-close")),
		nav: box(nav),
		search: { ...box(search), radius: getComputedStyle(search).borderTopLeftRadius },
		buttons: buttons.map((b) => ({ ...box(b), name: b.textContent.trim(), radius: getComputedStyle(b).borderTopLeftRadius, label: box(b.querySelector("span")) })),
		current: current.map((b) => ({ name: b.textContent.trim(), fill: getComputedStyle(b).backgroundColor })),
		idle: getComputedStyle(buttons.find((b) => b.getAttribute("aria-current") !== "page")).backgroundColor,
		page: box(q(".settings-page")),
		content: box(q(".settings-page-content")),
		header: box(q(".settings-page-header")),
		pageClient: q(".settings-page").clientWidth,
		pageScroll: q(".settings-page").scrollWidth,
	};
};

test("Settings dialog at 1280 by 820: size and centre, title band, close button, section list and the column beside it", { timeout: 280000 }, async () => {
	const w = await world();
	let failed = true;
	try {
		await launch(w);
		await openProject(w);
		await size(w, 1280, 820);
		for (const mode of ["dark", "light"]) {
			await theme(w, mode);
			await openSection(w, "General");
			const m = await w.page.evaluate(FRAME);
			const label = (what) => `${mode}: ${what}`;
			near(m.dialog.w, Math.min(1024, m.win.w - 256), label("the dialog width"));
			near(m.dialog.h, Math.min(761, m.win.h - 72), label("the dialog height"));
			near(m.dialog.x + m.dialog.w / 2, m.win.w / 2, label("the dialog is centred across the window"), 1);
			near(m.dialog.y + m.dialog.h / 2, m.win.h / 2, label("the dialog is centred down the window"), 1);
			assert.equal(m.radius, "12px", label("the dialog radius"));
			assert.equal(m.edge, "1px", label("the dialog's edge"));
			// The scrim is the overlay's: black at 52 percent.
			assert.ok(m.scrim.includes("0.52"), label(`the scrim is 52 percent black (${m.scrim})`));
			// The title band: 44 high across the dialog, a hairline under it, the word Settings 16 in at 15/22 and 600.
			near(m.title.h, 44, label("the title band height"));
			near(m.title.w, m.dialog.w - 2, label("the title band runs the dialog's width"));
			assert.match(m.title.line, /0px -1px 0px 0px/, label(`a hairline under the title band (${m.title.line})`));
			assert.equal(m.heading.text, "Settings");
			assert.deepEqual([m.heading.size, m.heading.lineHeight, m.heading.weight], ["15px", "22px", "600"], label("the title's type"));
			near(m.heading.x - m.title.x, 16, label("the title is 16 in"));
			near(m.heading.y + m.heading.h / 2, m.title.y + m.title.h / 2, label("the title is centred in its band"), 1);
			// The close button: 28 square, 8 from the dialog's outer top and right edges.
			near(m.close.w, 28, label("close width"));
			near(m.close.h, 28, label("close height"));
			near(m.close.y - m.dialog.y, 8, label("close from the top edge"), 1);
			near(m.dialog.right - m.close.right, 8, label("close from the right edge"), 1);
			// The section list: 211 wide under the band, to the dialog's bottom edge.
			near(m.nav.w, 211, label("the section list width"));
			near(m.nav.x - m.dialog.x, 1, label("the list starts inside the edge"));
			near(m.nav.y, m.title.bottom, label("the list starts under the title band"));
			near(m.nav.bottom, m.dialog.bottom - 1, label("the list runs to the dialog's bottom"));
			near(m.search.h, 28, label("the search field height"));
			assert.equal(m.search.radius, "8px", label("the search field radius"));
			near(m.search.x - m.nav.x, 16, label("the search field is 16 from the list's left"));
			near(m.search.y - m.nav.y, 16, label("the search field is 16 under the list's top"));
			near(m.nav.right - m.search.right, 16, label("the search field is 16 from the list's right"));
			const names = m.buttons.map((b) => b.name);
			for (const name of ["Models", "General", "Appearance", "Notifications", "Updates", "About"]) assert.ok(names.includes(name), label(`${name} is a section`));
			assert.ok(names.indexOf("Models") < names.indexOf("General") && names.indexOf("General") < names.indexOf("Updates") && names.indexOf("Updates") < names.indexOf("About"), label(`the sections keep their order (${names.join(", ")})`));
			// Rows: 32 high, as wide as the search field and 16 from the list's left, 2 apart in a group and 24 between groups.
			let apart = 0;
			let between = 0;
			m.buttons.forEach((b, i) => {
				near(b.h, 32, label(`${b.name}: a section row's height`));
				near(b.w, m.search.w, label(`${b.name}: a section row is as wide as the search field`));
				near(b.x - m.nav.x, 16, label(`${b.name}: a section row is 16 from the list's left`));
				assert.equal(b.radius, "8px", label(`${b.name}: a section row's corner`));
				if (i === 0) return;
				const gap = b.y - m.buttons[i - 1].bottom;
				assert.ok(Math.abs(gap - 2) <= 0.5 || Math.abs(gap - 24) <= 0.5, label(`${b.name}: ${gap} between section rows is neither 2 (one group) nor 24 (a hairline between groups)`));
				if (Math.abs(gap - 2) <= 0.5) apart += 1;
				else between += 1;
			});
			assert.ok(apart > 0 && between > 0, label("the list has rows in a group and more than one group"));
			// Only the open section is marked, and it is filled.
			assert.deepEqual(m.current.map((c) => c.name), ["General"], label("one section is open"));
			assert.notEqual(m.current[0].fill, m.idle, label("the open section is filled"));
			assert.equal(m.idle, "rgba(0, 0, 0, 0)", label("a section that is not open is not"));
			// The section beside the list: it starts at the list's edge; the column is 768, 16 from the list, 16 under the band.
			near(m.page.x, m.nav.right, label("the section starts where the list ends"));
			near(m.page.y, m.nav.y, label("the section starts at the list's top"));
			near(m.page.right, m.dialog.right - 1, label("and runs to the dialog's right edge"));
			near(m.content.w, Math.min(768, m.pageClient - 32), label("the content column"));
			near(m.content.x - m.page.x, 16, label("the column is 16 from the list"));
			near(m.header.y - m.page.y, 16, label("the title block is 16 under the band"));
			await w.page.keyboard.press("Escape");
			await expect(w.page.getByRole("navigation", { name: "Settings sections" })).toHaveCount(0, { timeout: T });
		}
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

for (const [width, height, nav, rule] of [
	[1280, 820, 211, "the full list, switches beside their labels"],
	[900, 820, 168, "the list at its narrowest, names drawn, switches beside their labels"],
	[700, 1000, 168, "a lone switch stays beside its label"],
	[600, 700, 56, "the list as icons only, switches beside their labels"],
]) {
	test(`Settings dialog at ${width} by ${height}: ${rule}, never past the window's edge`, { timeout: 280000 }, async () => {
		const w = await world();
		let failed = true;
		try {
			await launch(w);
			await openProject(w);
			await size(w, width, height);
			await theme(w, "dark");
			await openSection(w, "Agent");
			const m = await w.page.evaluate(FRAME);
			const label = (what) => `${width}x${height}: ${what}`;
			// The dialog keeps at least 16 of the app around it, and is never wider than 1024 or taller than 761.
			near(m.dialog.w, Math.min(1024, m.win.w - 2 * Math.min(128, Math.max(16, 0.1 * m.win.w))), label("the dialog width"), 1);
			near(m.dialog.h, Math.min(761, m.win.h - 2 * Math.min(36, Math.max(16, 0.044 * m.win.h))), label("the dialog height"), 1);
			assert.ok(m.dialog.x >= 16 - 0.5 && m.win.w - m.dialog.right >= 16 - 0.5, label("at least 16 of the app shows at each side"));
			assert.ok(m.dialog.y >= 16 - 0.5 && m.win.h - m.dialog.bottom >= 16 - 0.5, label("at least 16 of the app shows above and below"));
			near(m.nav.w, nav, label("the section list width"));
			near(m.content.w, Math.min(768, m.pageClient - 32), label("the content column"));
			assert.ok(m.content.right <= m.page.right + 0.5, label("the column stays inside the section"));
			assert.ok(m.pageScroll <= m.pageClient + 0.5, label(`the section does not scroll sideways (${m.pageScroll} in ${m.pageClient})`));
			const rows = await w.page.evaluate(() =>
				[...document.querySelectorAll(".settings-row:not([data-stacked])")].map((el) => {
					const b = (node) => {
						const r = node.getBoundingClientRect();
						return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
					};
					const control = el.querySelector(".settings-row-control");
					return { id: el.id, row: b(el), copy: b(el.querySelector(".settings-row-copy")), control: control ? b(control) : null, lone: Boolean(control?.querySelector(".settings-switch")) };
				}),
			);
			const switches = rows.filter((r) => r.lone && r.control);
			assert.ok(switches.length >= 3, label("Agent has rows with a lone switch"));
			for (const r of switches) {
				// A lone switch stays on its label's line at every width.
				assert.ok(r.control.x >= r.copy.right - 0.5, label(`${r.id}: the switch is beside its label (${r.control.x} against ${r.copy.right})`));
				near(r.control.right, m.content.right, label(`${r.id}: the switch ends on the column's right edge`), 1);
				near(r.control.y + r.control.h / 2, r.row.y + r.row.h / 2, label(`${r.id}: the switch is centred on its row`), 1.5);
			}
			for (const r of rows) assert.ok(r.row.right <= m.content.right + 0.5 && r.row.x >= m.content.x - 0.5, label(`${r.id}: the row stays in the column`));
			if (nav === 56) {
				// Icons only: the names are for the screen reader, and the search field is a button-sized box.
				for (const b of m.buttons) assert.ok(b.label.w <= 1.5 && b.label.h <= 1.5, label(`${b.name}: the name is not drawn (${b.label.w} by ${b.label.h})`));
				assert.ok(m.search.x >= m.nav.x - 0.5 && m.search.right <= m.nav.right + 0.5, label("the search field stays in the list"));
				assert.ok(m.search.w >= 28, label(`the search field keeps a box of its own (${m.search.w})`));
			} else {
				for (const b of m.buttons) assert.ok(b.label.w > 8, label(`${b.name}: the name is drawn`));
			}
			failed = false;
		} finally {
			await dispose(w, { failed });
		}
	});
}

test("Settings dialog: rows 52 and 68, headings 40 and 16, switch 36 by 20, controls on one right edge, in every section", { timeout: 280000 }, async () => {
	const w = await world();
	let failed = true;
	try {
		await launch(w);
		await openProject(w);
		await size(w, 1280, 820);
		await theme(w, "dark");
		let described = 0;
		let plain = 0;
		let switches = 0;
		let headingsSeen = 0;
		for (const section of ["General", "Models", "Updates", "Terminal", "Projects", "Agent", "Appearance", "Notifications", "Tools"]) {
			await openSection(w, section);
			const m = await w.page.evaluate(() => {
				const rect = (el) => {
					const b = el.getBoundingClientRect();
					return { x: b.left, y: b.top, w: b.width, h: b.height, right: b.right, bottom: b.bottom };
				};
				const style = (el, ...keys) => Object.fromEntries(keys.map((k) => [k, getComputedStyle(el)[k]]));
				const page = document.querySelector(".settings-page");
				const content = document.querySelector(".settings-page-content");
				const header = document.querySelector(".settings-page-header");
				const sectionEl = document.querySelector(".settings-section");
				// What the section's own content sits under: the title block, or the note that follows it.
				const above = sectionEl.previousElementSibling;
				const headings = [...document.querySelectorAll(".settings-section-title, .settings-subtitle")].filter((el) => !el.classList.contains("sr-only")).map((el) => ({
					...rect(el),
					...style(el, "fontSize", "lineHeight", "fontWeight"),
					prev: el.previousElementSibling ? rect(el.previousElementSibling).bottom : null,
					next: el.nextElementSibling ? rect(el.nextElementSibling).y : null,
					first: sectionEl.firstElementChild === el || sectionEl.firstElementChild?.firstElementChild === el,
				}));
				const rows = [...document.querySelectorAll(".settings-row")].map((el) => {
					const control = el.querySelector(".settings-row-control");
					const copy = el.querySelector(".settings-row-copy");
					return {
						id: el.id,
						...rect(el),
						stacked: el.hasAttribute("data-stacked"),
						below: el.hasAttribute("data-below") ? rect(el.querySelector(".settings-row-below")) : null,
						// Lines of description, when the copy is a label and one paragraph and nothing else.
						descLines: el.querySelector(".settings-row-copy p") ? Math.round(rect(el.querySelector(".settings-row-copy p")).h / 18) : 0,
						plainCopy: copy ? copy.children.length === (el.querySelector(".settings-row-copy p") ? 2 : 1) : false,
						control: control ? rect(control) : null,
						copy: copy ? rect(copy) : null,
						pad: style(el, "paddingTop", "paddingBottom"),
					};
				});
				const sw = [...document.querySelectorAll(".settings-switch")].map((el) => ({
					...rect(el),
					after: (({ width, height, left, top }) => ({ width, height, left, top }))(getComputedStyle(el, "::after")),
				}));
				const buttons = [...document.querySelectorAll(".settings-row-control button, .settings-row-control select, .settings-row-control input.settings-config-input")].map((el) => ({
					...rect(el),
					tag: el.tagName,
					radius: getComputedStyle(el).borderTopLeftRadius,
				}));
				return {
					page: { ...rect(page), right: page.getBoundingClientRect().left + page.clientWidth },
					content: rect(content),
					header: rect(header),
					above: above ? { ...rect(above), isHeader: above === header } : null,
					headings,
					rows,
					sw,
					buttons,
				};
			});
			const label = (what) => `${section}: ${what}`;
			near(m.content.w, 768, label("the content column"));
			near(m.content.x - m.page.x, 16, label("the column is 16 from the list"));
			near(m.header.y - m.page.y, 16, label("the title block is 16 under the band"));
			for (const heading of m.headings) {
				headingsSeen += 1;
				assert.equal(heading.fontSize, "15px", label(`heading "${heading.fontSize}" size`));
				assert.equal(heading.lineHeight, "22px");
				assert.equal(heading.fontWeight, "600");
				if (heading.first && m.above?.isHeader) near(heading.y - m.header.bottom, 16, label("the first heading is 16 under the title block"));
				else if (!heading.first && heading.prev !== null) near(heading.y - heading.prev, 40, label("a heading is 40 under what came before"));
				if (heading.next !== null) near(heading.next - heading.bottom, 16, label("a heading is 16 above what follows"));
			}
			for (const row of m.rows) {
				assert.equal(row.pad.paddingTop, "12px", label(`${row.id} padding above`));
				assert.equal(row.pad.paddingBottom, "12px", label(`${row.id} padding below`));
				if (row.stacked || !row.control) continue;
				// The control ends on the column's right edge and is centred on the row.
				near(row.control.right, m.content.right, label(`${row.id}: the control ends on the column's right edge`), 1);
				if (row.below) {
					// A preview under the row has a line of its own, 12 under the copy and control.
					near(row.control.y + row.control.h / 2, row.copy.y + row.copy.h / 2, label(`${row.id}: the control is centred on its copy`), 1.5);
					near(row.below.y - Math.max(row.copy.bottom, row.control.bottom), 12, label(`${row.id}: the preview is 12 under its row`), 1.5);
					continue;
				}
				near(row.control.y + row.control.h / 2, row.y + row.h / 2, label(`${row.id}: the control is centred on its row`), 1.5);
				// A row is its taller side with 12 above and below.
				near(row.h, 24 + Math.max(row.control.h, row.copy.h), label(`${row.id}: the row is padded 12 around its taller side`), 1.5);
				if (row.plainCopy && row.descLines === 0 && row.control.h <= 28.5) {
					near(row.h, 52, label(`${row.id}: a row with only a label and a control`));
					plain += 1;
				}
				if (row.plainCopy && row.descLines === 1 && row.control.h <= 28.5) {
					near(row.h, 68, label(`${row.id}: a row with one line of description`), 1.5);
					described += 1;
				}
			}
			for (const control of m.buttons) {
				near(control.h, 28, label(`a ${control.tag.toLowerCase()} in a row`));
				assert.equal(control.radius, "8px", label(`a ${control.tag.toLowerCase()} corner`));
			}
			for (const sw of m.sw) {
				switches += 1;
				near(sw.w, 36, label("switch width"));
				near(sw.h, 20, label("switch height"));
				assert.equal(sw.after.width, "16px", label("knob width"));
				assert.equal(sw.after.height, "16px");
				assert.equal(sw.after.left, "2px", label("knob 2 from the edge"));
				assert.equal(sw.after.top, "2px");
			}
		}
		assert.ok(plain > 0, "a row with only a label and a control was measured");
		assert.ok(described > 0, "a row with one line of description was measured");
		assert.ok(switches >= 5, "switches were measured");
		assert.ok(headingsSeen > 0, "group headings were measured");
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

test("Models, Speech and Updates keep the page's group and row rules: headings 15/22 and 40 apart, rows 68, controls 28 and centred, no column of lime", { timeout: 280000 }, async () => {
	const w = await world();
	let failed = true;
	try {
		await launch(w);
		await openProject(w);
		await size(w, 1280, 820);
		await theme(w, "dark");
		// Speech: two cards, each a group heading and a download row with its button on the right.
		await openSection(w, "Speech");
		const speech = await w.page.evaluate(() => {
			const rect = (el) => {
				const b = el.getBoundingClientRect();
				return { x: b.left, y: b.top, w: b.width, h: b.height, right: b.right, bottom: b.bottom };
			};
			const content = rect(document.querySelector(".settings-page-content"));
			const header = rect(document.querySelector(".settings-page-header"));
			const cards = [...document.querySelectorAll(".settings-speech .local-speech-settings")].map((card) => {
				const h = card.querySelector(".local-speech-heading");
				const title = h.querySelector("h3");
				const engine = card.querySelector(".local-speech-engine");
				const button = card.querySelector(".local-speech-actions button");
				const cs = getComputedStyle(title);
				return {
					card: rect(card),
					heading: rect(h),
					title: { size: cs.fontSize, line: cs.lineHeight, weight: cs.fontWeight },
					engine: engine ? rect(engine) : null,
					button: button ? { ...rect(button), radius: getComputedStyle(button).borderTopLeftRadius } : null,
				};
			});
			return { content, header, cards };
		});
		assert.equal(speech.cards.length, 2, "Speech shows its two cards");
		const [voice, input] = speech.cards;
		near(voice.heading.y - speech.header.bottom, 16, "Speech: the first heading is 16 under the title block");
		near(input.heading.y - voice.card.bottom, 40, "Speech: the second heading is 40 under the card before");
		for (const card of speech.cards) {
			assert.deepEqual([card.title.size, card.title.line, card.title.weight], ["15px", "22px", "600"], "Speech: the group heading is 15/22 at 600");
			assert.ok(card.engine && card.button, "Speech: a download row with its button");
			near(card.engine.h, 68, "Speech: a download row with one line of description");
			near(card.button.h, 28, "Speech: the download button height");
			assert.equal(card.button.radius, "8px");
			near(card.button.right, speech.content.right, "Speech: the button ends on the column's right edge", 1);
			near(card.button.y + card.button.h / 2, card.engine.y + card.engine.h / 2, "Speech: the button is centred on its row", 1.5);
		}

		// Models: rows with a name and a line of status, a hairline between rows, buttons centred and one look.
		await openSection(w, "Models");
		const models = await w.page.evaluate(() => {
			const rect = (el) => {
				const b = el.getBoundingClientRect();
				return { x: b.left, y: b.top, w: b.width, h: b.height, right: b.right, bottom: b.bottom };
			};
			const content = rect(document.querySelector(".settings-page-content"));
			const rows = [...document.querySelectorAll(".models-row")].map((row) => {
				const copy = row.querySelector(".models-row-copy");
				const name = row.querySelector(".models-row-name");
				const status = row.querySelector(".models-row-status");
				const buttons = [...row.querySelectorAll(".models-row-main .models-row-actions button")].map((b) => ({ ...rect(b), radius: getComputedStyle(b).borderTopLeftRadius, bg: getComputedStyle(b).backgroundColor }));
				const cs = getComputedStyle(row);
				return { row: rect(row), main: rect(row.querySelector(".models-row-main")), copy: rect(copy), name: rect(name), status: rect(status), buttons, pad: [cs.paddingTop, cs.paddingBottom], border: cs.borderTopWidth };
			});
			return { content, rows };
		});
		assert.ok(models.rows.length >= 3, "Models lists its providers");
		const backgrounds = new Set();
		for (const row of models.rows) {
			assert.deepEqual(row.pad, ["12px", "12px"], "Models: a row is padded 12 above and below");
			assert.equal(row.border, "0px", "Models: the hairline is drawn inside the row, not as a border");
			near(row.status.y - row.name.bottom, 4, "Models: 4 between the name and its status");
			for (const b of row.buttons) {
				near(b.h, 28, "Models: a button in a row");
				assert.equal(b.radius, "8px");
				// The row's own buttons, centred on its own line: a provider that can sign in carries a second block (the sign-in control, with its own actions) below it.
				near(b.y + b.h / 2, row.main.y + row.main.h / 2, "Models: a button is centred on its row", 1.5);
				backgrounds.add(b.bg);
			}
			if (row.buttons.length > 0) near(row.buttons.at(-1).right, models.content.right, "Models: the buttons end on the column's right edge", 1);
		}
		assert.equal(backgrounds.size, 1, `Models: every row button has one look, so no column of lime (${[...backgrounds].join(" | ")})`);

		// Updates: the programs list's rows are centred on their control, and the install commands stand apart.
		await openSection(w, "Updates");
		const updates = await w.page.evaluate(() => {
			const rect = (el) => {
				const b = el.getBoundingClientRect();
				return { x: b.left, y: b.top, w: b.width, h: b.height, right: b.right, bottom: b.bottom };
			};
			const content = rect(document.querySelector(".settings-page-content"));
			const rows = [...document.querySelectorAll(".engine-updates li")].map((li) => {
				const control = li.querySelector(".engine-update-control button");
				const install = li.querySelector(".engine-update-install");
				const before = install?.previousElementSibling;
				return {
					row: rect(li),
					button: control ? { ...rect(control), radius: getComputedStyle(control).borderTopLeftRadius } : null,
					install: install ? rect(install) : null,
					before: before ? rect(before) : null,
					title: getComputedStyle(li.querySelector("h4")).fontSize,
				};
			});
			return { content, rows };
		});
		assert.ok(updates.rows.length >= 1, "Updates lists its programs");
		let installs = 0;
		for (const row of updates.rows) {
			assert.equal(row.title, "14px", "Updates: a program's name is 14");
			if (row.button) {
				near(row.button.h, 28, "Updates: a button in a row");
				near(row.button.y + row.button.h / 2, row.row.y + row.row.h / 2, "Updates: a button is centred on its row", 1.5);
				near(row.button.right, updates.content.right, "Updates: the buttons end on the column's right edge", 1);
			}
			if (row.install && row.before) {
				installs += 1;
				assert.ok(row.install.y - row.before.bottom >= 8 - 0.5, `Updates: the commands start at least 8 under the text above (${row.install.y - row.before.bottom})`);
			}
		}
		assert.ok(installs > 0, "Updates: a program that is not installed shows its commands");
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

test("selection controls use the text colour, stand 3 to 1 off their ground and differ by more than colour, in both themes", { timeout: 280000 }, async () => {
	const w = await world();
	let failed = true;
	try {
		await launch(w);
		await openProject(w);
		await size(w, 1280, 820);
		await openSection(w, "Appearance");
		for (const mode of ["dark", "light"]) {
			await theme(w, mode);
			await openSection(w, "Appearance");
			const read = await w.page.evaluate(
				([paint]) => {
					const toRgb = new Function("css", `return (${paint})(css)`);
					const luminance = ([r, g, b]) => {
						const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
						return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
					};
					const ratio = (a, b) => {
						const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
						return (hi + 0.05) / (lo + 0.05);
					};
					const over = (top, ground) => {
						const a = top[3] / 255;
						return [0, 1, 2].map((i) => top[i] * a + ground[i] * (1 - a));
					};
					const ground = toRgb(getComputedStyle(document.querySelector(".settings-dialog")).backgroundColor);
					const text = toRgb(getComputedStyle(document.querySelector(".settings-page")).color);
					const lime = toRgb(getComputedStyle(document.documentElement).getPropertyValue("--primary").trim());
					const switches = [...document.querySelectorAll(".settings-switch")];
					const on = switches.find((s) => s.checked);
					const off = switches.find((s) => !s.checked);
					const info = (s) => {
						const cs = getComputedStyle(s);
						const knob = getComputedStyle(s, "::after");
						return { track: toRgb(cs.backgroundColor), edge: cs.boxShadow, knobBg: toRgb(knob.backgroundColor), knobMove: knob.transform };
					};
					const result = { on: on && info(on), off: off && info(off), ground, text, lime };
					if (result.on) result.on.contrast = ratio(over(result.on.track, ground), ground);
					if (result.on) result.on.knobContrast = ratio(result.on.knobBg, over(result.on.track, ground));
					if (result.off) {
						const edgeColour = /(rgba?\([^)]*\)|color\([^)]*\))/.exec(result.off.edge)?.[1];
						result.off.edgeContrast = edgeColour ? ratio(over(toRgb(edgeColour), ground), ground) : 0;
					}
					return result;
				},
				[PAINT.toString()],
			);
			assert.ok(read.on && read.off, `${mode}: Appearance has a switch that is on and one that is off`);
			assert.deepEqual(read.on.track.slice(0, 3), read.text.slice(0, 3), `${mode}: a switch that is on takes the text colour`);
			assert.notDeepEqual(read.on.track.slice(0, 3), read.lime.slice(0, 3), `${mode}: a switch that is on is not lime`);
			assert.ok(read.on.contrast >= 3, `${mode}: the on switch stands ${read.on.contrast.toFixed(2)} to 1 against its ground`);
			assert.ok(read.on.knobContrast >= 3, `${mode}: the knob stands ${read.on.knobContrast.toFixed(2)} to 1 against the on track`);
			assert.ok(read.off.edgeContrast >= 3, `${mode}: the off switch's outline stands ${read.off.edgeContrast.toFixed(2)} to 1 against its ground`);
			// On and off differ by the knob's side, not by colour alone.
			assert.notEqual(read.on.knobMove, read.off.knobMove, `${mode}: the knob sits on another side when on`);
			assert.match(read.on.knobMove, /matrix\(1, 0, 0, 1, 16, 0\)/, `${mode}: the knob travels 16 px`);
		}
		// A chosen radio and a checked box: General's start-up choice is a group of radios.
		await openSection(w, "General");
		const choice = await w.page.evaluate(() => {
			const radio = document.querySelector(".settings-choice input[type=radio]:checked");
			const other = document.querySelector(".settings-choice input[type=radio]:not(:checked)");
			const cs = getComputedStyle(radio);
			const dot = getComputedStyle(radio, "::after");
			return {
				appearance: cs.appearance,
				background: cs.backgroundColor,
				text: getComputedStyle(document.querySelector(".settings-page")).color,
				dot: dot.content,
				otherDot: getComputedStyle(other, "::after").content,
				accent: cs.accentColor,
				size: [radio.getBoundingClientRect().width, radio.getBoundingClientRect().height],
			};
		});
		assert.equal(choice.appearance, "none", "a radio is drawn by the app, not by the system");
		assert.equal(choice.background, choice.text, "a chosen radio takes the text colour");
		assert.notEqual(choice.dot, "none", "a chosen radio has a dot");
		assert.ok(choice.otherDot === "none" || choice.otherDot === "normal", "an unchosen radio has none");
		assert.deepEqual(choice.size, [16, 16]);
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});

for (const [width, height] of [
	[1280, 820],
	[900, 820],
	[700, 1000],
]) {
	test(`search overlay at ${width} by ${height}: size, centre, input row, rows, hints, footer and scrim`, { timeout: 280000 }, async () => {
		const w = await world();
		let failed = true;
		try {
			await launch(w);
			await openProject(w);
			await size(w, width, height);
			for (const mode of ["dark", "light"]) {
				await theme(w, mode);
				await w.page.keyboard.press("ControlOrMeta+k");
				await w.page.locator(".command-palette-popup").waitFor({ state: "visible", timeout: T });
				await settled(w);
				const m = await w.page.evaluate(() => {
					const rect = (el) => {
						const b = el.getBoundingClientRect();
						return { x: b.left, y: b.top, w: b.width, h: b.height, right: b.right, bottom: b.bottom };
					};
					const popup = document.querySelector(".command-palette-popup");
					const pc = getComputedStyle(popup);
					const input = document.querySelector(".command-palette-input");
					const close = document.querySelector(".command-palette-close");
					const list = document.querySelector(".command-palette-list");
					const rows = [...document.querySelectorAll(".command-palette-item")];
					const first = rows[0];
					const captions = [...document.querySelectorAll(".command-palette-group-label")];
					const visible = (el) => !!el && getComputedStyle(el).display !== "none";
					const footer = document.querySelector(".command-palette-footer");
					const key = footer.querySelector("kbd");
					const kc = getComputedStyle(key);
					const backdrop = document.querySelector(".command-palette-backdrop");
					const border = popup.clientTop;
					return {
						win: { w: window.innerWidth, h: window.innerHeight },
						popup: rect(popup),
						border,
						radius: pc.borderTopLeftRadius,
						input: rect(input),
						close: close ? { ...rect(close), bg: getComputedStyle(close).backgroundColor, borderWidth: getComputedStyle(close).borderTopWidth } : null,
						inputChrome: [getComputedStyle(input).borderTopWidth, getComputedStyle(input).backgroundColor],
						icons: document.querySelectorAll(".command-palette-search svg:not(.command-palette-close svg)").length,
						list: rect(list),
						rows: rows.map((r) => ({
							...rect(r),
							radius: getComputedStyle(r).borderTopLeftRadius,
							icon: rect(r.querySelector(".command-palette-icon")),
							label: rect(r.querySelector(".command-palette-label")),
							shown: visible(r.querySelector(".command-palette-shortcut")) || visible(r.querySelector(".command-palette-meta")),
							hinted: !!(r.querySelector(".command-palette-shortcut") || r.querySelector(".command-palette-meta")),
							highlighted: r.hasAttribute("data-highlighted"),
						})),
						caption: captions[0] ? { ...rect(captions[0]), fontSize: getComputedStyle(captions[0]).fontSize, lineHeight: getComputedStyle(captions[0]).lineHeight, firstRowY: rect(first).y } : null,
						footer: { ...rect(footer), border: getComputedStyle(footer).borderTopWidth },
						key: { h: key.getBoundingClientRect().height, border: kc.borderTopWidth, radius: kc.borderTopLeftRadius, fontSize: kc.fontSize },
						scrim: getComputedStyle(backdrop).backgroundColor,
					};
				});
				const label = (what) => `${mode} ${width}x${height}: ${what}`;
				near(m.popup.w, Math.min(672, m.win.w - 32), label("width"));
				near(m.popup.h, Math.min(584, 0.7 * m.win.h), label("height"));
				near(m.popup.y + m.popup.h / 2 - m.win.h / 2, 18, label("centre below the window's centre"), 1);
				near(m.popup.x + m.popup.w / 2 - m.win.w / 2, 0, label("centred across the window"), 1);
				assert.equal(m.radius, "16px", label("radius"));
				near(m.input.h, 33, label("input row height"));
				near(m.input.y - (m.popup.y + m.border), 18, label("input row under the top edge"));
				near(m.input.x - (m.popup.x + m.border), 24, label("input row from the left edge"));
				assert.ok(m.close, label("a close glyph"));
				near(m.popup.right - m.border - m.close.right, 24, label("close glyph from the right edge"));
				assert.equal(m.close.bg, "rgba(0, 0, 0, 0)", label("the close glyph is bare"));
				assert.equal(m.close.borderWidth, "0px");
				assert.equal(m.inputChrome[0], "0px", label("no field chrome"));
				assert.equal(m.icons, 0, label("no search icon"));
				near(m.rows[0].x - (m.popup.x + m.border), 10, label("the list inset"));
				assert.ok(m.rows.length >= 3, label("rows were measured"));
				for (const row of m.rows) {
					near(row.h, 36, label("row height"));
					assert.equal(row.radius, "8px", label("row radius"));
					near(row.icon.w, 16, label("icon width"));
					near(row.icon.x - row.x, 12, label("icon 12 in"));
					near(row.label.x - row.x, 40, label("title 40 in"));
					if (!row.highlighted) assert.equal(row.shown, false, label("only the highlighted row shows its hints"));
				}
				assert.ok(m.caption, label("a group caption"));
				assert.equal(m.caption.fontSize, "12px");
				assert.equal(m.caption.lineHeight, "16px");
				near(m.caption.firstRowY - m.caption.bottom, 8, label("the caption stands 8 above the first row"));
				near(m.footer.h, 42, label("footer height"));
				assert.equal(m.footer.border, "1px", label("footer hairline"));
				near(m.footer.w, m.popup.w - 2 * m.border, label("the footer hairline runs full width"));
				near(m.popup.bottom - m.border - m.footer.bottom, 0, label("the footer ends at the surface's bottom"));
				near(m.key.h, 18, label("key box height"));
				assert.equal(m.key.border, "1px");
				assert.equal(m.key.radius, "4px");
				assert.equal(m.key.fontSize, "12px");
				// The scrim is the dialog's: 50 percent black in the dark theme, 40 in the light.
				const alpha = mode === "dark" ? "0.5" : "0.4";
				assert.ok(m.scrim.includes(alpha), label(`the scrim is ${alpha} black (${m.scrim})`));
				await w.page.keyboard.press("Escape");
				await expect(w.page.locator(".command-palette-popup")).toHaveCount(0, { timeout: T });
			}
			failed = false;
		} finally {
			await dispose(w, { failed });
		}
	});
}

test("the search overlay shows hints for the highlighted row only, and its close glyph closes it", { timeout: 280000 }, async () => {
	const w = await world();
	let failed = true;
	try {
		await launch(w);
		await openProject(w);
		await size(w, 1280, 820);
		await w.page.keyboard.press("ControlOrMeta+k");
		await w.page.locator(".command-palette-popup").waitFor({ state: "visible", timeout: T });
		await w.page.keyboard.type("conversation");
		const count = () => w.page.evaluate(() => [...document.querySelectorAll(".command-palette-item")].filter((r) => [".command-palette-shortcut", ".command-palette-meta"].some((s) => r.querySelector(s) && getComputedStyle(r.querySelector(s)).display !== "none")).length);
		assert.ok((await count()) <= 1, "at most the highlighted row shows hints");
		await w.page.getByRole("button", { name: "Close search" }).click();
		await expect(w.page.locator(".command-palette-popup")).toHaveCount(0, { timeout: T });
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});
