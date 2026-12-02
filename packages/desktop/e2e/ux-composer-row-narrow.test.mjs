// The composer's settings row in a narrow window, at high zoom: the percentage goes first, the model name is cut, the permission mode is never cut,
// and the permission menu stays inside the window. Split from ux-composer-row.test.mjs, whose other flows run; this one is in quarantine.json.
// Run: pnpm --filter @namzu/desktop build && cd packages/desktop && xvfb-run -a node --test e2e/ux-composer-row-narrow.test.mjs
// Pictures go to $NAMZU_E2E_SHOTS when set.
import assert from "node:assert/strict";
import { mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject } from "./harness.mjs";

const T = 60000;
const SHOTS = process.env.NAMZU_E2E_SHOTS;
const shot = async (w, name) => {
	if (!SHOTS) return;
	mkdirSync(SHOTS, { recursive: true });
	await w.page.screenshot({ path: join(SHOTS, `${name}.png`) });
};
const size = (w, width, height) =>
	w.app.evaluate(
		({ BrowserWindow }, [x, y]) => {
			for (const win of BrowserWindow.getAllWindows()) win.setSize(x, y);
		},
		[width, height],
	);
const rect = (locator) => locator.evaluate((el) => {
	const r = el.getBoundingClientRect();
	return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
});
/** The popup is wholly inside the window, whatever the window size is. */
const insideWindow = async (w, locator, label) => {
	const read = async () => {
		const box = await rect(locator);
		const win = await w.page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
		return { box, win };
	};
	const fits = ({ box, win }) =>
		box.left >= 0 && box.top >= 0 && box.right <= win.width + 0.5 && box.bottom <= win.height + 0.5;
	// A popup is placed again once the window has taken its size or zoom: wait for it to be inside, then judge that picture.
	let last;
	await expect
		.poll(async () => fits((last = await read())), { timeout: T, message: `${label}: never inside the window` })
		.toBe(true)
		.catch((error) => {
			throw new Error(`${label}: never inside the window; last seen ${JSON.stringify(last)}`, { cause: error });
		});
	const { box, win } = await read();
	assert.ok(box.left >= 0 && box.top >= 0, `${label}: starts inside the window (${box.left}, ${box.top})`);
	assert.ok(box.right <= win.width + 0.5 && box.bottom <= win.height + 0.5, `${label}: ends inside the window (box ${JSON.stringify(box)} in ${win.width}x${win.height})`);
};
async function inWorld(options, body) {
	const world = await createWorld({ tabs: "hidden", ...options });
	let failed = true;
	try {
		if (options.longProject) {
			const named = join(dirname(world.project), options.longProject);
			renameSync(world.project, named);
			world.project = named;
		}
		await launch(world);
		await openProject(world);
		await body(world);
		assert.deepEqual(world.faults ?? [], [], "the renderer raised no uncaught errors");
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
}


test("in a narrow window the percentage goes first, the model name is cut, and the permission mode is never cut", { timeout: 280000 }, async () => {
	const longModel = "claude-sonnet-5-5-20261105-extended-context-preview-with-a-very-long-name";
	await inWorld(
		{
			models: [longModel, "gpt-e2e-1"],
			model: longModel,
			longProject: "a-very-long-project-name-that-keeps-going-on-and-on-and-on-x",
		},
		async (w) => {
			const page = w.page;
			await size(w, 960, 700);
			const row = page.locator("[data-composer-row]");
			const permission = row.getByRole("button", { name: /^Permissions:/ });
			const model = row.getByRole("button", { name: /^Model:/ });
			await expect(model).toBeVisible({ timeout: T });
			const uncut = (locator) => locator.locator("span.truncate").first().evaluate((el) => el.scrollWidth <= el.clientWidth);
			const cut = (locator) => locator.locator("span.truncate").first().evaluate((el) => el.scrollWidth > el.clientWidth);
			// Home, 960px: the long project and the long model both give way; the mode stays whole.
			await expect.poll(() => cut(model), { timeout: T }).toBe(true);
			assert.equal(await uncut(permission), true, "the permission mode is not cut");
			await expect.poll(() => row.locator(".composer-project-title").evaluate((el) => el.scrollWidth > el.clientWidth), { timeout: T }).toBe(true);
			await expect(row.locator(".composer-project-place")).toContainText("This computer");
			await insideWindow(w, row, "row at 960");
			await shot(w, "row-long-960");
			// Zoomed in until the row is very narrow: it may wrap to two lines, but the mode is still whole and reachable.
			await w.app.evaluate(({ BrowserWindow }) => {
				for (const win of BrowserWindow.getAllWindows()) win.webContents.setZoomFactor(2);
			});
			await expect.poll(async () => (await rect(row)).width, { timeout: T }).toBeLessThan(420);
			// Measured in one go and re-read until the zoom has settled, so no two readings straddle a reflow.
			const whole = () =>
				page.evaluate(() => {
					const row = document.querySelector("[data-composer-row]").getBoundingClientRect();
					const button = document.querySelector('[data-composer-row] button[aria-label^="Permissions:"]');
					const word = button.querySelector("span.truncate");
					const box = button.getBoundingClientRect();
					return word.scrollWidth <= word.clientWidth && box.left >= row.left - 0.5 && box.right <= row.right + 0.5;
				});
			await expect.poll(whole, { timeout: T }).toBe(true);
			await permission.click();
			await expect(page.getByRole("menu", { name: /check with you/ })).toBeVisible({ timeout: T });
			await insideWindow(w, page.locator(".composer-permission-menu"), "permission menu when narrow");
			await page.keyboard.press("Escape");
			await shot(w, "row-long-narrow");
			// Narrower still: the row wraps to two lines, the model and the context under the mode, and nothing is cut but the names.
			await w.app.evaluate(({ BrowserWindow }) => {
				for (const win of BrowserWindow.getAllWindows()) win.webContents.setZoomFactor(2.4);
			});
			await expect.poll(async () => (await rect(row)).width, { timeout: T }).toBeLessThan(360);
			const wrapped = () =>
				page.evaluate(() => {
					const start = document.querySelector(".composer-row-start").getBoundingClientRect();
					const end = document.querySelector(".composer-row-end").getBoundingClientRect();
					const row = document.querySelector("[data-composer-row]").getBoundingClientRect();
					return end.top >= start.bottom - 1 && end.right <= row.right + 0.5;
				});
			await expect.poll(wrapped, { timeout: T }).toBe(true);
			await expect.poll(whole, { timeout: T }).toBe(true);
			await w.app.evaluate(({ BrowserWindow }) => {
				for (const win of BrowserWindow.getAllWindows()) win.webContents.setZoomFactor(1);
			});
		},
	);
});
