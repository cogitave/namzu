import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

test("pane focus cycles in grid order and leaves a focused Browser page", async () => {
	const w = await createWorld({
		rules: [{ match: /pane focus/, steps: [{ text: "Ready for pane focus." }] }],
		files: { "focus.html": '<title>Pane focus fixture</title><input id="guest-input">' },
		env: { NAMZU_NETWORK: "off" },
	});
	let failed = true;
	try {
		await launch(w);
		await openProject(w);
		await w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 820));
		await send(w, "Prepare pane focus");
		await expect(w.page.getByText("Ready for pane focus.")).toBeVisible();

		const tile = (kind) => w.page.locator(`.pane-tile[data-pane="${kind}"]`);
		const box = w.page.getByRole("textbox", { name: "Message Namzu" });
		for (const kind of ["files", "terminal", "browser"]) {
			await w.page.locator(`[data-pane-button="${kind}"]`).click();
			await expect(tile(kind)).toBeVisible();
		}
		const primary = process.platform === "darwin" ? "Meta" : "Control";
		const press = (key) => w.page.keyboard.press(`${primary}+Shift+${key}`);
		await box.focus();
		for (const kind of ["files", "terminal", "browser", "files"]) {
			await press("J");
			await expect(tile(kind)).toBeFocused();
		}
		await press("H");
		await expect(tile("browser")).toBeFocused();

		await tile("terminal").locator(".xterm-helper-textarea").focus();
		await press("J");
		await expect(tile("browser")).toBeFocused();

		const url = pathToFileURL(join(w.project, "focus.html")).href;
		const address = tile("browser").getByRole("textbox", { name: "Address" });
		await address.fill(url);
		await address.press("Enter");
		await expect.poll(() => w.app.evaluate(({ webContents }, url) =>
			webContents.getAllWebContents().some((contents) =>
				contents.getURL() === url && contents.getTitle() === "Pane focus fixture"), url),
		).toBe(true);

		const fromGuest = (keyCode) => w.app.evaluate(async ({ webContents }, { url, keyCode, mac }) => {
			const guest = webContents.getAllWebContents().find((contents) => contents.getURL() === url);
			guest.focus();
			if (!(await guest.executeJavaScript("document.querySelector('#guest-input').focus(); document.hasFocus()"))) {
				throw new Error("The Browser page did not receive focus");
			}
			guest.sendInputEvent({ type: "keyDown", keyCode, modifiers: [mac ? "meta" : "control", "shift"] });
		}, { url, keyCode, mac: process.platform === "darwin" });

		await fromGuest("J");
		await expect(tile("files")).toBeFocused();
		await fromGuest("H");
		await expect(tile("terminal")).toBeFocused();
		await fromGuest("M");
		await expect(box).toBeFocused();

		await tile("files").getByRole("button", { name: "Maximise Files" }).click();
		await press("J");
		await expect(tile("files")).toBeFocused();
		await press("M");
		await expect(box).toBeFocused();
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});
