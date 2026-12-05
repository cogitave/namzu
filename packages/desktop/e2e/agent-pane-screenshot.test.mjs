// The picture of an agent tab that is not on screen, through the relay against the real Electron main.
// Split from agent-pane-relay.test.mjs so it can be measured on its own; it takes three pictures in a row.
// NAMZU_E2E_ELECTRON_ARGS adds switches to Electron (for example "--disable-gpu" to compose the way a machine
// with no graphics does); the flow must pass with and without them.
// Run: pnpm --filter @namzu/desktop build && xvfb-run -a node --test e2e/agent-pane-screenshot.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { freezeApp } from "./harness.mjs";
import { createRequire } from "node:module";
import { desktopRoot } from "./harness.mjs";

const require = createRequire(join(desktopRoot, "package.json"));
const { _electron } = require("@playwright/test");
const here = dirname(fileURLToPath(import.meta.url));

const PAGES = {
	"/": `<title>Fixture</title><h1>Fixture page</h1><a id=go href="/popup" target="_blank">Open popup</a>`,
	"/popup": "<title>Popup page</title><h1>Popup</h1>",
	"/drop": `<title>Drop</title><div id=z style="width:200px;height:200px">zone</div><script>
window.dropped = null;
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); window.dropped = [...e.dataTransfer.files].map((f) => f.name); });
</script>`,
	"/cookie": "<title>Cookie</title><p>sets one</p>",
};

let root;
let app;
let server;
let base;
let work;

before(async () => {
	root = mkdtempSync(join(tmpdir(), "namzu-agent-pane-"));
	work = join(root, "work");
	mkdirSync(work, { recursive: true });
	writeFileSync(join(work, "index.html"), "<title>Local page</title><p>from the work folder</p>");
	writeFileSync(join(root, "secret.txt"), "outside");
	server = createServer((request, response) => {
		const body = PAGES[request.url?.split("?")[0] ?? ""];
		const headers = { "content-type": "text/html" };
		if (request.url?.startsWith("/cookie")) headers["set-cookie"] = "sid=HTTPONLYSECRET; HttpOnly";
		response.writeHead(body ? 200 : 404, headers);
		response.end(body ?? "not found");
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	base = `http://127.0.0.1:${server.address().port}`;
	const appDir = freezeApp(root);
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	app = await _electron.launch({
		executablePath: require("electron"),
		args: [join(here, "agent-pane-lab-main.cjs"), `--user-data-dir=${join(root, "user-data")}`, "--no-sandbox", ...(process.env.NAMZU_E2E_ELECTRON_ARGS?.split(" ").filter(Boolean) ?? [])],
		env: {
			PATH: process.env.PATH ?? "",
			DISPLAY: process.env.DISPLAY ?? "",
			XAUTHORITY: process.env.XAUTHORITY ?? "",
			HOME: home,
			USERPROFILE: home,
			LAB_DIST: join(appDir, "dist"),
			LAB_WORK_FOLDERS: JSON.stringify({ c1: work, c2: join(root, "other") }),
		},
	});
	await app.evaluate(async () => {
		while (!globalThis.__lab) await new Promise((resolve) => setImmediate(resolve));
	});
});

after(async () => {
	await app?.close().catch(() => undefined);
	await new Promise((resolve) => server?.close(resolve));
	if (root) rmSync(root, { recursive: true, force: true });
});

const call = (name, input) => app.evaluate((_, [n, i]) => globalThis.__lab.call(n, i), [name, input]);
const cdp = (conversationId, tabId, method, params, sessionId) =>
	call("cdp", { conversationId, tabId, method, ...(params ? { params } : {}), ...(sessionId ? { sessionId } : {}) });
const evaluate = async (conversationId, tabId, expression) => {
	const answer = await cdp(conversationId, tabId, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
	assert.equal(answer.ok, true, JSON.stringify(answer));
	return answer.value.result.value;
};
const next = (fields, from = 0) => app.evaluate((_, [f, n]) => globalThis.__lab.next(f, n), [fields, from]);
const eventCount = () => app.evaluate(() => globalThis.__lab.events.length);

/** Goes to an address and waits for the page's own load event, so a read after it sees the page. */
async function go(conversationId, tabId, url) {
	const from = await eventCount();
	const started = await cdp(conversationId, tabId, "Page.navigate", { url });
	assert.equal(started.ok, true, JSON.stringify(started));
	await next({ kind: "cdp", tabId, method: "Page.loadEventFired" }, from);
	// The page's load event comes from the page; the host's own "loading stopped" (which it tells the interface
	// about) comes from the browser process and can follow it. Wait for it, so a flow that counts what the host
	// sends starts from a tab that has settled.
	await app.evaluate(async (_, [id, tabId]) => {
		const contents = globalThis.__lab.host.agentTab(id, tabId).contents;
		if (contents.isLoading()) await new Promise((resolve) => contents.once("did-stop-loading", resolve));
	}, [conversationId, tabId]);
}

let tab;

test("the page is opened and read", { timeout: 30000 }, async () => {
	const opened = await call("open", { conversationId: "c1" });
	assert.equal(opened.ok, true, JSON.stringify(opened));
	tab = opened.value.tabId;
	for (const method of ["Page.enable", "Runtime.enable", "Network.enable"])
		assert.equal((await cdp("c1", tab, method)).ok, true, method);
	await go("c1", tab, `${base}/`);
	assert.equal(await evaluate("c1", tab, "document.title"), "Fixture");
});

test("the picture of a page that is not on screen comes back as a PNG, every time it is asked for", { timeout: 30000 }, async () => {
	// (Playwright starts Electron with a debugging port of its own, so "the app opens none" is checked by
	// the source: nothing under src/main adds the switch.)
	// The agent's tab is in the window but hidden. Chromium's own screenshot of a hidden view answers the
	// first time after about four seconds and then not at all, so the relay takes the picture through
	// Electron's capture; a second and a clipped picture prove the tab keeps answering.
	for (const params of [{ format: "png" }, { format: "png" }, { format: "jpeg", quality: 50, clip: { x: 0, y: 0, width: 200, height: 100, scale: 1 } }]) {
		const shot = await cdp("c1", tab, "Page.captureScreenshot", params);
		assert.equal(shot.ok, true, JSON.stringify(shot).slice(0, 200));
		const bytes = Buffer.from(shot.value.data, "base64");
		if (params.format === "png") assert.equal(bytes.subarray(1, 4).toString(), "PNG");
		if (params.format === "jpeg") assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
	}
});

test("a tab never shown gives its first picture straight after its page loads, however the window composes", { timeout: 30000 }, async () => {
	// A view that has never been on screen refuses its first capture at once on some machines
	// (UnknownVizError). The relay asks again and, failing that, shows one pixel of the view inside the window's corner.
	const opened = await call("open", { conversationId: "c2" });
	assert.equal(opened.ok, true, JSON.stringify(opened));
	const fresh = opened.value.tabId;
	for (const method of ["Page.enable", "Runtime.enable"]) assert.equal((await cdp("c2", fresh, method)).ok, true, method);
	await go("c2", fresh, `${base}/`);
	const shot = await cdp("c2", fresh, "Page.captureScreenshot", { format: "png" });
	assert.equal(shot.ok, true, JSON.stringify(shot).slice(0, 200));
	assert.equal(Buffer.from(shot.value.data, "base64").subarray(1, 4).toString(), "PNG");
});

test("a picture that needs the view drawn shows one pixel of it in the window's corner: nothing else changes, focus and the active tab stay", { timeout: 60000 }, async () => {
	const opened = await call("open", { conversationId: "c3" });
	assert.equal(opened.ok, true, JSON.stringify(opened));
	const fresh = opened.value.tabId;
	for (const method of ["Page.enable", "Runtime.enable"]) assert.equal((await cdp("c3", fresh, method)).ok, true, method);
	await go("c3", fresh, `${base}/`);
	// Locally a hidden view answers at once, so to take the path a runner without graphics takes, this tab's capture
	// is made to refuse while its view is hidden, as a view that never drew does. A view that is shown is captured
	// for real, and at that moment the window's own picture, the focus and the host's messages are read.
	const report = await app.evaluate(async ({ nativeImage }, id) => {
		const lab = globalThis.__lab;
		const win = lab.window;
		const tab = lab.host.agentTab("c3", id);
		const view = win.contentView.children.find((child) => child.webContents === tab.contents);
		win.webContents.focus();
		const state = () => {
			const [width, height] = win.getContentSize();
			const bounds = view.getBounds();
			const inside = {
				width: Math.max(0, Math.min(bounds.x + bounds.width, width) - Math.max(bounds.x, 0)),
				height: Math.max(0, Math.min(bounds.y + bounds.height, height) - Math.max(bounds.y, 0)),
			};
			return {
				children: win.contentView.children.length,
				order: win.contentView.children.map((child) => child === view),
				visible: view.getVisible(),
				bounds,
				insideWindow: view.getVisible() ? inside : { width: 0, height: 0 },
				interfaceFocused: win.webContents.isFocused(),
				windowFocused: win.isFocused(),
				messages: lab.sent,
			};
		};
		const picture = async () => (await win.webContents.capturePage()).toBitmap();
		const before = { state: state(), pixels: await picture() };
		let during;
		let refusals = 0;
		const scale = await tab.contents.executeJavaScript("window.devicePixelRatio");
		const real = tab.contents.capturePage.bind(tab.contents);
		tab.contents.capturePage = async (...args) => {
			if (!view.getVisible()) {
				refusals++;
				throw new Error("UnknownVizError");
			}
			during ??= { state: state(), pixels: await picture() };
			return real(...args);
		};
		const answer = await lab.call("cdp", { conversationId: "c3", tabId: id, method: "Page.captureScreenshot", params: { format: "png" } });
		tab.contents.capturePage = real;
		const after = { state: state(), pixels: await picture() };
		const taken = answer.ok ? nativeImage.createFromBuffer(Buffer.from(answer.value.data, "base64")) : undefined;
		const colours = new Set();
		if (taken) {
			const bitmap = taken.toBitmap();
			for (let at = 0; at < bitmap.length; at += 4) colours.add(bitmap.readUInt32LE(at));
		}
		return {
			answer: answer.ok ? { ok: true } : answer,
			refusals,
			before: before.state,
			during: during?.state,
			after: after.state,
			duringSame: during ? during.pixels.equals(before.pixels) : null,
			afterSame: after.pixels.equals(before.pixels),
			pictureColours: colours.size,
			scale,
			pictureSize: taken ? taken.getSize() : null,
		};
	}, fresh);
	const detail = JSON.stringify(report);
	assert.equal(report.answer.ok, true, `no picture: ${detail}`);
	assert.equal(report.refusals >= 3, true, `the hidden tries did not run: ${detail}`);
	assert.ok(report.during, `the view was never shown for the capture: ${detail}`);
	// During: the view is shown, and what is inside the window is one pixel of it.
	assert.equal(report.during.visible, true, detail);
	assert.deepEqual(report.during.insideWindow, { width: 1, height: 1 }, detail);
	// The window's own picture is the same before, during and after (a child view is not part of it, so this
	// says the interface itself was not redrawn or moved).
	assert.equal(report.duringSame, true, `the interface looked different while the view was shown: ${detail}`);
	assert.equal(report.afterSame, true, `the interface looked different after: ${detail}`);
	// Focus, the children's order and the host's messages (the active tab, the tab list) do not move.
	for (const key of ["interfaceFocused", "windowFocused", "messages", "children", "order"]) {
		assert.deepEqual(report.during[key], report.before[key], `${key} during: ${detail}`);
		assert.deepEqual(report.after[key], report.before[key], `${key} after: ${detail}`);
	}
	// The view is back hidden where it was.
	assert.equal(report.after.visible, false, detail);
	assert.deepEqual(report.after.bounds, report.before.bounds, detail);
	// The nonblank picture spans the full logical view, encoded in device pixels.
	assert.ok(report.pictureColours > 1, `the picture is blank: ${detail}`);
	assert.equal(report.during.bounds.width, 1280, detail);
	assert.equal(report.during.bounds.height, 800, detail);
	assert.deepEqual(report.pictureSize, {
		width: Math.round(report.during.bounds.width * report.scale),
		height: Math.round(report.during.bounds.height * report.scale),
	}, detail);
});
