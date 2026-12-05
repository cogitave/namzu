// A computer-use host whose only window is a browser (Brave on a SharePoint admin page), for e2e and live
// model runs. Nothing reaches a display: a picture is drawn, every click is recorded in a file named by
// NAMZU_E2E_BROWSER_LOG (when set), and `listWindows` answers the one window. See fake-browser-computer-hooks.mjs.
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// What the window shows: a SharePoint admin page drawn once (1000x640), so a model has real controls to aim at.
const page = readFileSync(
	join(dirname(fileURLToPath(import.meta.url)), "fake-browser-page.png"),
);
const WIDTH = 1000;
const HEIGHT = 640;
const win = {
	id: "0x4a00007",
	title: "Active sites - SharePoint admin center - Brave",
	app: process.env.NAMZU_E2E_BROWSER_APP ?? "brave-browser",
	pid: 4242,
	bounds: { x: 0, y: 0, width: WIDTH, height: HEIGHT },
	focused: true,
	minimized: false,
};
const log = (entry) => {
	if (process.env.NAMZU_E2E_BROWSER_LOG)
		appendFileSync(
			process.env.NAMZU_E2E_BROWSER_LOG,
			`${JSON.stringify(entry)}\n`,
		);
};

export class SubprocessComputerUseHost {
	id = "e2e-browser-host";
	capabilities = {
		displayServer: "x11",
		screenshot: true,
		mouse: true,
		keyboard: true,
		cursorPosition: false,
		clipboard: false,
		windows: true,
		windowCapture: true,
	};
	constructor(options = {}) {
		this.onBackend = options.onBackend;
	}
	async initialize() {
		const fallback = process.env.NAMZU_E2E_COMPUTER_FALLBACK;
		if (!fallback) return;
		this.onBackend?.({
			backend: fallback === "yes" ? "powershell" : "cua-driver",
			version: fallback === "yes" ? "5.1" : "0.38.0",
			...(fallback === "yes" ? { fallbackReason: "Pinned build unavailable in fixture" } : {}),
			capabilities: { windowInput: true, uiTree: false, regionCapture: false },
		});
	}
	async dispose() {}
	async getDisplayGeometry() {
		return { width: WIDTH, height: HEIGHT, scaleFactor: 1 };
	}
	async execute(action) {
		if (action.type === "screenshot")
			return {
				type: "screenshot",
				result: {
					data: page,
					mimeType: "image/png",
					width: WIDTH,
					height: HEIGHT,
				},
			};
		log({ via: "execute", action });
		return { type: "ok" };
	}
	async listWindows() {
		return [win];
	}
	async focusWindow() {
		return { ok: true };
	}
	async captureWindow() {
		return {
			data: page,
			mimeType: "image/png",
			width: WIDTH,
			height: HEIGHT,
			window: win,
			captureId: "cap-1",
		};
	}
	async executeWindow(captureId, action) {
		log({ via: "executeWindow", action });
		return { delivery: "delivered_unverified", retrySafety: "unsafe" };
	}
	beginTurn() {}
	endTurn() {}
}
