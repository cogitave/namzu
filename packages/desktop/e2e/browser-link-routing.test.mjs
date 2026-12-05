import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

test("reply links reuse person tabs and resolved HTML opens from Files or its link menu", { timeout: 120_000 }, async () => {
	const server = createServer((_, response) => {
		response.setHeader("Content-Type", "text/html");
		response.end("<title>Local web fixture</title><p>Local web fixture</p>");
	});
	await once(server.listen(0, "127.0.0.1"), "listening");
	const origin = `http://127.0.0.1:${server.address().port}`;
	const first = `${origin}/page/`;
	const other = `${origin}/other`;
	const world = await createWorld({
		files: {
			"index.html": "<h1>Local HTML fixture</h1>",
			"../outside.html": "<h1>Outside the project</h1>",
		},
		rules: [{
			match: /show my links/i,
			steps: [{ text: `[First page](${first}) · [Other page](${other}) · [Same page](${origin}/page#heading)\n\n[Local HTML](index.html) · [Outside HTML](../outside.html)` }],
		}],
	});
	try {
		await launch(world);
		await openProject(world);
		await world.app.evaluate(({ shell }) => {
			globalThis.__opened = [];
			shell.openExternal = async (url) => {
				globalThis.__opened.push(url);
			};
		});
		await send(world, "show my links");
		const page = world.page;
		const browser = page.locator("[data-browser-pane]");
		const address = browser.getByRole("textbox", { name: "Address" });
		const tabs = page.getByRole("tablist", { name: "Browser" }).getByRole("tab");
		await page.getByRole("link", { name: "First page" }).click();
		await expect(address).toHaveValue(first);
		await page.getByRole("link", { name: "Other page" }).click();
		await expect(address).toHaveValue(other);
		await expect(tabs).toHaveCount(2);
		await page.getByRole("link", { name: "Same page" }).click();
		await expect(address).toHaveValue(first);
		await expect(tabs).toHaveCount(2);
		await page.getByRole("link", { name: "Other page" }).click({ modifiers: ["Control"] });
		await expect.poll(() => world.app.evaluate(() => globalThis.__opened)).toEqual([other]);

		const local = page.getByRole("button", { name: "Local HTML" });
		await local.click();
		await expect(page.locator(".file-panel-main .file-source").getByText("Local HTML fixture", { exact: true })).toBeVisible();
		await page.getByRole("button", { name: "More ways to open" }).click();
		await page.getByRole("menuitem", { name: "Open in Browser" }).click();
		const html = join(world.project, "index.html");
		await expect(address).toHaveValue(html.replaceAll("\\", "/"));
		const fileUrl = pathToFileURL(html).href;
		await expect.poll(() => world.app.evaluate(({ webContents }) =>
			webContents.getAllWebContents().map((contents) => contents.getURL()),
		)).toContain(fileUrl);

		await local.click({ button: "right" });
		await expect(page.getByRole("menuitem", { name: "Open in Browser" })).toBeVisible();
		await page.keyboard.press("Escape");
		await page.getByText("Outside HTML", { exact: true }).click({ button: "right" });
		await expect(page.getByRole("menuitem", { name: "Open in Browser" })).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Outside HTML" })).toHaveCount(0);
	} finally {
		await dispose(world);
		server.close();
	}
});
