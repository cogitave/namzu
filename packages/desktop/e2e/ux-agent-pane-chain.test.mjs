// The whole chain of the agent's browser in the Browser pane, in the real app: Desktop (Electron), the real
// engine process behind it, the scripted model, the engine's pane channel over ACP, the relay in the app's
// main process and a tab of the pane. Nothing is driven through a back door: the scripted model makes
// the browser tool calls, the engine chooses the pane, and the test reads the result off the pane's own
// state (the tab list the window shows) and off what the model was sent.
//
// Case 1: navigate and snapshot a fixture page on 127.0.0.1; the tab is Namzu's, marked, and holds the page;
//         no browser of the engine's own is running.
// Case 2: a sign-in page stops the turn; the card says "in the Browser pane", the tab shows the login page,
//         the person signs in there (the fixture moves on), Continue resumes and the engine reads the page again.
// Case 3: the setting "window": the app offers nothing, the engine opens its own browser, the card says so.
// Run: pnpm --filter @namzu/desktop build && xvfb-run -a node --test e2e/ux-agent-pane-chain.test.mjs
// Cases 1 and 2 need no browser engine; case 3 needs PLAYWRIGHT_BROWSERS_PATH to a folder that holds one.
// Pictures go to $NAMZU_E2E_SHOTS when set.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import {
	createWorld,
	dispose,
	expect,
	launch,
	openProject,
	send,
} from "./harness.mjs";

const T = 120000;
const SHOTS = process.env.NAMZU_E2E_SHOTS;
const SHOP =
	'<title>Fixture shop</title><body style="font-family:sans-serif;margin:24px"><h1>Fixture shop</h1><p>A page Namzu is reading.</p><button>Add to basket</button><p><a href="/welcome">Visit welcome page</a></p></body>';
const FORM =
	'<title>Sign in</title><body style="font-family:sans-serif;margin:24px"><h1>Sign in</h1><form><input name="u" aria-label="User"><input type="password" name="p" aria-label="Password"></form></body>';
const WELCOME =
	'<title>Welcome back</title><body style="font-family:sans-serif;margin:24px"><h1>Welcome back</h1><p>You are signed in to the fixture.</p></body>';

async function site() {
	const reorder = Promise.withResolvers();
	const reordered = Promise.withResolvers();
	const clicks = [];
	const server = createServer((request, response) => {
		const path = request.url ?? "/";
		if (path === "/alert") {
			response.setHeader("content-type", "text/html");
			response.end(`<title>Order alert</title>
				<button onclick="fetch('/click/alert'); alert('Order ready')">Open alert</button>
				<p>Waiting</p>`);
			return;
		}
		if (path === "/reorder") {
			response.setHeader("content-type", "text/html");
			response.end(`<title>Changing list</title>
				<ul id="items">
					<li><button onclick="record('first')">Add item</button></li>
					<li><button onclick="record('second')">Keep item</button></li>
				</ul>
				<script>
					function record(item) {
						document.title = "Clicked " + item;
						fetch("/click/" + item);
					}
					fetch("/reorder-barrier").then(() => {
						const items = document.querySelector("#items");
						items.firstElementChild.firstElementChild.textContent = "Delete item";
						items.prepend(items.lastElementChild);
						return fetch("/reordered");
					});
				</script>`);
			return;
		}
		if (path === "/reorder-barrier") {
			void reorder.promise.then(() => response.end());
			return;
		}
		if (path === "/reordered") {
			reordered.resolve();
			response.end();
			return;
		}
		if (path.startsWith("/click/")) {
			clicks.push(path);
			response.end();
			return;
		}
		response.statusCode = path.startsWith("/login") ? 401 : 200;
		response.setHeader("content-type", "text/html");
		response.end(
			path.startsWith("/login")
				? FORM
				: path.startsWith("/welcome")
					? WELCOME
					: SHOP,
		);
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = `http://127.0.0.1:${server.address().port}`;
	return {
		server,
		base,
		host: `127.0.0.1:${server.address().port}`,
		releaseReorder: reorder.resolve,
		reordered: reordered.promise,
		clicks,
	};
}

const requestText = (request) => JSON.stringify(request.messages ?? []);
const SEARCH = {
	tool: "search_tools",
	args: { query: "browser navigate page" },
};

async function settled(w) {
	await w.page.evaluate(
		() =>
			new Promise((resolve) => {
				const read = () =>
					[".chat-stage", "[data-browser-pane]", ".handoff-card", "aside"]
						.flatMap((q) => [...document.querySelectorAll(q)])
						.map((el) => {
							const b = el.getBoundingClientRect();
							return `${Math.round(b.left)},${Math.round(b.top)},${Math.round(b.width)},${Math.round(b.height)}`;
						})
						.join("|");
				let last = read();
				let still = 0;
				const tick = () => {
					const now = read();
					still = now === last ? still + 1 : 0;
					last = now;
					if (still >= 10) resolve();
					else requestAnimationFrame(tick);
				};
				requestAnimationFrame(tick);
			}),
	);
}

/** The picture is of the display cropped to the window: the page is a native view the app's own screenshot leaves out. */
async function shot(w, name) {
	if (!SHOTS) return;
	await settled(w);
	mkdirSync(SHOTS, { recursive: true });
	const file = join(SHOTS, `${name}.png`);
	const box = await w.app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0].getContentBounds(),
	);
	await w.page.evaluate(
		() =>
			new Promise((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(resolve)),
			),
	);
	try {
		execFileSync(
			"import",
			[
				"-window",
				"root",
				"-crop",
				`${box.width}x${box.height}+${box.x}+${box.y}`,
				"+repage",
				file,
			],
			{
				env: process.env,
				stdio: "ignore",
			},
		);
	} catch {
		await w.page.screenshot({ path: file });
	}
}

async function appearance(w, next) {
	await w.page.evaluate((value) => {
		localStorage.setItem("namzu.appearance", value);
		window.dispatchEvent(
			new StorageEvent("storage", { key: "namzu.appearance", newValue: value }),
		);
	}, next);
	await expect(w.page.locator("html")).toHaveClass(
		next === "dark" ? /dark/ : /^(?!.*dark)/,
	);
}

async function size(w, width, height) {
	await w.app.evaluate(
		({ BrowserWindow }, [x, y]) => {
			for (const b of BrowserWindow.getAllWindows()) b.setContentSize(x, y);
		},
		[width, height],
	);
	await w.page.waitForFunction(
		([x]) => Math.abs(window.innerWidth - x) < 2,
		[width],
	);
	await settled(w);
}

/** Every picture of a moment, at both widths and both looks, each one through the layout audit. */
async function pictures(w, moment) {
	for (const [width, height] of [
		[1280, 833],
		[900, 700],
	]) {
		await size(w, width, height);
		for (const mode of ["light", "dark"]) {
			await appearance(w, mode);
			await settled(w);
			const found = await w.page.evaluate(() => {
				const bad = [];
				if (document.documentElement.scrollWidth > window.innerWidth + 1)
					bad.push("the window scrolls sideways");
				const pane = document.querySelector("[data-browser-pane]");
				if (pane) {
					const b = pane.getBoundingClientRect();
					if (b.width < 120)
						bad.push(`the pane is only ${Math.round(b.width)} wide`);
					if (b.left < 0 || b.right > window.innerWidth + 0.5)
						bad.push("the pane leaves the window");
					const bar = document.querySelector(".browser-agent-bar");
					if (bar) {
						const r = bar.getBoundingClientRect();
						if (r.right > b.right + 0.5 || r.left < b.left - 0.5)
							bad.push("the agent strip sticks out");
						if (bar.scrollWidth > bar.clientWidth + 1)
							bad.push("the agent strip scrolls sideways");
						const button = bar.querySelector("button")?.getBoundingClientRect();
						const words = bar
							.querySelector(".browser-agent-words")
							?.getBoundingClientRect();
						if (button && words && words.right > button.left + 0.5)
							bad.push("the words run under the button");
					}
				}
				const card = document.querySelector(".handoff-card");
				if (card) {
					const b = card.getBoundingClientRect();
					if (b.left < 0 || b.right > window.innerWidth + 0.5)
						bad.push("the card leaves the window");
					if (card.scrollWidth > card.clientWidth + 1)
						bad.push("the card scrolls sideways");
					for (const el of card.querySelectorAll(
						".handoff-text, .approval-button",
					)) {
						const r = el.getBoundingClientRect();
						if (r.right > b.right + 0.5 || r.left < b.left - 0.5)
							bad.push(`${el.className} sticks out`);
					}
					const buttons = [
						...card.querySelectorAll(".approval-button, .handoff-link"),
					].map((el) => Math.round(el.getBoundingClientRect().top));
					if (new Set(buttons).size > 1)
						bad.push("the card's actions are on more than one row");
					const link = card
						.querySelector(".handoff-link")
						?.getBoundingClientRect();
					const stop = card
						.querySelector("[data-action=stop]")
						?.getBoundingClientRect();
					const go = card
						.querySelector("[data-action=continue]")
						?.getBoundingClientRect();
					if (link && stop && link.right > stop.left)
						bad.push("Show the tab is not left of Stop");
					if (
						stop &&
						go &&
						(stop.right > go.left || Math.abs(go.right - b.right) > 40)
					)
						bad.push("Stop and Continue are not together on the right");
					const composer = document
						.querySelector("[data-chat-composer-body]")
						?.getBoundingClientRect();
					if (composer && b.bottom > composer.top + 24)
						bad.push("the card covers the message box");
				}
				return bad;
			});
			assert.deepEqual(found, [], `${moment} ${mode} ${width}: layout audit`);
			await shot(w, `${moment}-${width}-${mode}`);
		}
	}
	await size(w, 1280, 833);
	await appearance(w, "dark");
}

/** The tabs of the window's Browser pane for a conversation, as the window itself holds them. */
const paneTabs = (w, id) =>
	w.page.evaluate(
		async (c) => (await window.namzu.browserPane(c, { kind: "state" })).tabs,
		id,
	);
const conversationId = (w) =>
	w.page.evaluate(async () => {
		const project = (await window.namzu.projects())[0];
		return (await window.namzu.conversations(project.id))[0].id;
	});

/** Every process below the app, as its arguments say. */
async function descendants(w) {
	const root = await w.app.evaluate(() => process.pid);
	const rows = execFileSync("ps", ["-eo", "pid=,ppid=,args="], {
		encoding: "utf8",
	})
		.split("\n")
		.map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
		.filter(Boolean)
		.map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] }));
	const found = new Set([root]);
	for (let grew = true; grew; ) {
		grew = false;
		for (const row of rows)
			if (found.has(row.ppid) && !found.has(row.pid))
				found.add(row.pid), (grew = true);
	}
	return rows.filter((row) => found.has(row.pid) && row.pid !== root);
}

/** A browser of its own would be a Chromium of the engine's, never one of Electron's own helpers. */
const ownBrowsers = (rows) =>
	rows.filter(
		(row) =>
			/ms-playwright|chrome-linux|headless_shell/.test(row.args) &&
			!/electron@/.test(row.args),
	);

const card = (w) =>
	w.page.getByRole("region", { name: "Namzu is waiting for you" });
const accept = async (w) => {
	await w.page
		.getByRole("button", { name: /Accept/ })
		.first()
		.click({ timeout: T });
};

/**
 * These flows are about the pane's tabs, not about the site question: the fixture is allowed to act, so
 * no card stands between a call and its tab. A site at the default level "ask" is asked about on every
 * navigation and every new tab, and a retry of a navigation that never landed asks again.
 */
const allowFixture = (world, fixture) =>
	writeFileSync(
		join(world.home, "config.yaml"),
		`browser:\n  sites:\n    "${fixture.base}": act\n`,
	);

function chain(name, options, body) {
	test(name, { timeout: 480000 }, async () => {
		const fixture = await site();
		const world = await createWorld({
			answerHistory: true,
			tabs: "hidden",
			...options(fixture),
		});
		let failed = true;
		try {
			await launch(world);
			await openProject(world);
			await body(world, fixture);
			assert.deepEqual(
				world.faults ?? [],
				[],
				"the renderer raised no uncaught errors",
			);
			failed = false;
		} finally {
			fixture.releaseReorder();
			fixture.server.close();
			await dispose(world, { failed });
		}
	});
}

const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH
	? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH }
	: {};

chain(
	"the agent reads a page in a tab of the Browser pane, then reads the new document after Hand back",
	(fixture) => ({
		rules: [
			{
				match: /^read the shop page$/i,
				steps: [
					SEARCH,
					{
						tool: "browser",
						args: { action: "navigate", url: `${fixture.base}/` },
					},
					{ tool: "browser", args: { action: "snapshot" } },
					{ text: "I read the shop page in the pane.", hold: "finish" },
				],
			},
			{
				match: /^read the current page$/i,
				steps: [
					SEARCH,
					{ tool: "browser", args: { action: "snapshot" } },
					{ text: "I checked the current page." },
				],
			},
		],
	}),
	async (w, fixture) => {
		await send(w, "read the shop page");
		await accept(w);
		// Held before the last answer: the tool calls are done and the tab is at rest.
		await expect
			.poll(() => w.model.requests.length, { timeout: T })
			.toBeGreaterThanOrEqual(4);
		const id = await conversationId(w);
		await expect(w.page.locator("[data-browser-pane]")).toBeVisible({
			timeout: T,
		});
		await expect(w.page.locator(".pane-tabs .agent-mark")).toHaveCount(1);
		await expect(w.page.getByTestId("agent-tab-bar")).toContainText(
			"Namzu is using this tab",
		);
		await expect(w.page.getByTestId("agent-tab-bar")).not.toHaveAttribute(
			"data-working",
			"true",
			{ timeout: T },
		);

		// The page in Namzu's tab is the fixture's, read through the pane and not through the engine.
		const tabs = await paneTabs(w, id);
		const mine = tabs.filter((t) => t.owner === "agent");
		assert.equal(mine.length, 1, "one tab is Namzu's");
		assert.equal(mine[0].address, `${fixture.base}/`);
		assert.equal(mine[0].title, "Fixture shop");
		assert.equal(
			tabs.filter((t) => t.owner === "person").length,
			0,
			"no tab of the person's was used",
		);

		// The tool results reached the model, and say what the page holds.
		const seen = w.model.requests.map(requestText).join("\n");
		assert.match(seen, /Fixture shop/);
		assert.match(seen, /Add to basket/);
		assert.match(seen, /Fixture shop/);

		// No browser of the engine's own is running under the app.
		assert.deepEqual(
			ownBrowsers(await descendants(w)).map((r) => r.args.slice(0, 120)),
			[],
			"the engine started no Chromium of its own",
		);

		await pictures(w, "chain-working");
		const bar = w.page.getByTestId("agent-tab-bar");
		await bar.getByRole("button", { name: "Take over" }).click();
		await expect(bar).toHaveAttribute("data-control", "person");
		await settled(w);
		// Send mouse input to the visible native guest. A DOM click would skip native input handling.
		await w.app.evaluate(async ({ BrowserWindow }, url) => {
			const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
				(child) => child.webContents?.getURL() === url,
			);
			if (!view?.getVisible()) throw new Error("The Browser page is hidden");
			const guest = view.webContents;
			const point = await guest.executeJavaScript(`(() => {
				const box = document.querySelector('a[href="/welcome"]').getBoundingClientRect();
				return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
			})()`);
			for (const type of ["mouseDown", "mouseUp"]) {
				guest.sendInputEvent({ type, ...point, button: "left", clickCount: 1 });
			}
		}, `${fixture.base}/`);
		const browser = w.page.locator("[data-browser-pane]");
		const address = browser.getByRole("textbox", { name: "Address" });
		await expect(address).toHaveValue(`${fixture.base}/welcome`);
		await expect(w.page.locator(".pane-tabs")).toContainText("Welcome back");
		await bar.getByRole("button", { name: "Hand back" }).click();
		await expect(bar).toHaveAttribute("data-control", "agent");
		w.model.release("finish");
		await expect(
			w.page.getByText("I read the shop page in the pane.").first(),
		).toBeVisible({ timeout: T });
		const before = w.model.requests.length;
		await send(w, "read the current page");
		await expect(w.page.getByText("I checked the current page.", { exact: true })).toBeVisible({
			timeout: T,
		});
		const results = w.model.requests.slice(before).flatMap((request) =>
			(request.messages ?? []).filter((message) => message.role === "tool"),
		);
		assert.match(JSON.stringify(results), /You are signed in to the fixture\./);
		await shot(w, "chain-done-1280-dark");
	},
);

chain(
	"a sign-in page in the pane stops the turn, the person signs in there, and Continue makes the engine read the page again",
	(fixture) => ({
		rules: [
			{
				match: /open the login/i,
				steps: [
					SEARCH,
					{
						tool: "browser",
						args: { action: "navigate", url: `${fixture.base}/login` },
					},
					{ tool: "browser", args: { action: "snapshot" } },
					{ text: "The sign-in worked and I am carrying on." },
				],
			},
		],
	}),
	async (w, fixture) => {
		await send(w, "open the login page");
		await accept(w);
		await expect(card(w)).toBeVisible({ timeout: T });
		await expect(card(w)).toContainText(
			`Sign in to ${fixture.host} in the Browser pane, then choose Continue.`,
		);
		assert.equal(
			await card(w)
				.getByText(/namzu browser login|terminal|browser window Namzu opened/i)
				.count(),
			0,
			"no terminal command, no window",
		);
		const id = await conversationId(w);
		// The tab is Namzu's and holds the login page.
		await expect(w.page.locator("[data-browser-pane]")).toBeVisible({
			timeout: T,
		});
		const tabs = await paneTabs(w, id);
		const mine = tabs.filter((t) => t.owner === "agent");
		assert.equal(mine.length, 1);
		assert.equal(mine[0].address, `${fixture.base}/login`);
		assert.equal(mine[0].title, "Sign in");
		assert.deepEqual(
			ownBrowsers(await descendants(w)).map((r) => r.args.slice(0, 120)),
			[],
		);
		// The pane shows Namzu's tab, so the card has nothing to show: Stop and Continue are all it offers.
		assert.equal(
			await card(w).getByRole("button", { name: "Show the tab" }).count(),
			0,
		);
		await pictures(w, "chain-signin");
		// The person closed the pane: the card offers to show the tab, left of Stop and Continue, on one row.
		await w.page.keyboard.press("Control+Shift+B");
		await expect(w.page.locator("[data-browser-pane]")).toHaveCount(0, {
			timeout: T,
		});
		await expect(
			card(w).getByRole("button", { name: "Show the tab" }),
		).toBeVisible();
		await pictures(w, "chain-signin-pane-closed");
		await card(w).getByRole("button", { name: "Show the tab" }).click();
		await expect(w.page.locator("[data-browser-pane]")).toBeVisible({
			timeout: T,
		});
		await expect(
			card(w).getByRole("button", { name: "Show the tab" }),
		).toHaveCount(0);

		// The person signs in in the tab: here the page moves on, as a real sign-in would.
		await w.page.evaluate(
			async ([c, tab, url]) => {
				await window.namzu.browserPane(c, { kind: "select", tabId: tab });
				await window.namzu.browserPane(c, { kind: "go", address: url });
			},
			[id, mine[0].id, `${fixture.base}/welcome`],
		);
		await expect
			.poll(
				async () =>
					(await paneTabs(w, id)).find((t) => t.owner === "agent")?.title,
				{ timeout: T },
			)
			.toBe("Welcome back");
		const before = w.model.requests.length;
		await card(w)
			.getByRole("button", { name: /^Continue/ })
			.click();
		await expect(card(w)).toHaveCount(0, { timeout: T });
		await expect(
			w.page.getByText("The sign-in worked and I am carrying on.").first(),
		).toBeVisible({ timeout: T });
		const asked = w.model.requests.slice(before).map(requestText).join("\n");
		assert.match(asked, /The person chose to continue/);
		assert.match(
			asked,
			/Welcome back/,
			"the engine read the page again, and the model got what it holds",
		);
		await pictures(w, "chain-continued");
	},
);

{
	const snapshotReceived = Promise.withResolvers();
	chain(
		"the agent's stale ref cannot click a renamed control in a reordered list",
		(fixture) => ({
			seed: (world) => writeFileSync(
				join(world.home, "config.yaml"),
				`browser:\n  sites:\n    "${fixture.base}": act\n`,
			),
			rules: [{
				match: /check the changing list/i,
				steps: [
					{ tool: "search_tools", args: { query: "browser navigate snapshot browser_act click" } },
					{ tool: "browser", args: { action: "navigate", url: `${fixture.base}/reorder` } },
					{ tool: "browser", args: { action: "snapshot" } },
					{
						tool: "browser_act",
						hold: "attempt-click",
						args: (messages) => {
							const snapshot = messages.filter((message) => message.role === "tool").at(-1);
							const ref = /Add item[^\n]*?\[ref=([\w-]+)\]/.exec(JSON.stringify(snapshot))?.[1];
							snapshotReceived.resolve(ref);
							return { action: "click", origin: fixture.base, ref };
						},
					},
					{ text: "The changing list was checked." },
				],
			}],
		}),
		async (w, fixture) => {
			await send(w, "check the changing list");
			assert.ok(await snapshotReceived.promise, "the model received the Add item ref");
			fixture.releaseReorder();
			await fixture.reordered;
			w.model.release("attempt-click");
			await expect(w.page.getByText("The changing list was checked.").first())
				.toBeVisible({ timeout: T });
			assert.match(requestText(w.model.requests.at(-1)), /Nothing was done.*Take a new snapshot/);
			assert.deepEqual(fixture.clicks, []);
			const tabs = await paneTabs(w, await conversationId(w));
			assert.equal(tabs.find((tab) => tab.owner === "agent")?.title, "Changing list");
		},
	);
}

chain(
	"the model receives a pane alert in the click result, and the click ran exactly once",
	(fixture) => ({
		seed: (world) => allowFixture(world, fixture),
		rules: [{
			match: /report the order alert/i,
			steps: [
				{ tool: "search_tools", args: { query: "browser navigate snapshot browser_act click dialog" } },
				{ tool: "browser", args: { action: "navigate", url: `${fixture.base}/alert` } },
				{ tool: "browser_act", args: { action: "click", text: "Open alert", origin: fixture.base } },
				{ text: "The order alert reached the model." },
			],
		}],
	}),
	async (w, fixture) => {
		// The test's own Playwright connection is a second client of the same page, and Chromium
		// hands a held dialog to the first client that asks, so answering is covered by the pane
		// channel test in packages/browser. This listener only stops the harness from dismissing it.
		w.app.context().on("dialog", () => undefined);
		await send(w, "report the order alert");
		await expect(w.page.getByText("The order alert reached the model.").first())
			.toBeVisible({ timeout: T });
		assert.match(w.model.requests.map(requestText).join("\n"), /Dialog \(alert\): Order ready/);
		assert.match(w.model.requests.map(requestText).join("\n"), /Call browser_act dialog/);
		assert.deepEqual(fixture.clicks, ["/click/alert"]);
		const tabs = await paneTabs(w, await conversationId(w));
		assert.equal(tabs.find((tab) => tab.owner === "agent")?.title, "Order alert");
	},
);

chain(
	"with the setting on a window of its own the app offers no pane, and the engine says so on the card",
	(fixture) => {
		return {
			env: browsers,
			seed: (world) => {
				writeFileSync(
					join(world.userData, "desktop-settings.json"),
					JSON.stringify({ version: 1, agentBrowser: "window" }),
				);
			},
			rules: [
				{
					match: /open the login/i,
					steps: [
						SEARCH,
						{
							tool: "browser",
							args: { action: "navigate", url: `${fixture.base}/login` },
						},
						{ text: "Should not be reached." },
					],
				},
			],
		};
	},
	async (w, fixture) => {
		await send(w, "open the login page");
		await accept(w);
		await expect(card(w)).toBeVisible({ timeout: T });
		await expect(card(w)).toContainText(
			`Sign in to ${fixture.host} in the browser window Namzu opened`,
		);
		assert.equal(
			await card(w)
				.getByText(/Browser pane/)
				.count(),
			0,
			"the card does not name the pane",
		);
		const id = await conversationId(w);
		assert.equal(
			(await paneTabs(w, id)).filter((t) => t.owner === "agent").length,
			0,
			"no tab of Namzu's in the pane",
		);
		assert.equal(
			await w.page.locator(".agent-mark, .browser-agent-bar").count(),
			0,
		);
		await shot(w, "chain-window-setting-1280-dark");
		await card(w).getByRole("button", { name: /^Stop/ }).click();
		await expect(card(w)).toHaveCount(0, { timeout: T });
	},
);

/** Hold the first open in the relay until the flow is ready to release its typed failure. */
async function failFirstPaneOpen(world) {
	await world.app.evaluate(async () => {
		const relay = globalThis.__namzuAgentPane;
		const open = relay.open.bind(relay);
		const RelayError = await open({ conversationId: "" }).catch((error) => error.constructor);
		globalThis.__paneOpenCalls = 0;
		const entered = Promise.withResolvers();
		globalThis.__paneOpenEntered = entered.promise;
		relay.open = async (...args) => {
			if (++globalThis.__paneOpenCalls !== 1) return open(...args);
			await new Promise((resolve) => {
				globalThis.__releasePaneOpen = resolve;
				entered.resolve();
			});
			throw new RelayError("no-window", "Test Browser pane has no window.");
		};
	});
}

async function releaseFailedOpen(world) {
	await world.app.evaluate(async () => {
		await globalThis.__paneOpenEntered;
		globalThis.__releasePaneOpen();
	});
}

chain(
	"one failed pane open can be retried on the next browser call",
	(fixture) => ({
		env: { NAMZU_E2E_AGENT_PANE: "1", NAMZU_NETWORK: "off" },
		// An unavailable window engine makes the first browser call report the pane error.
		seed: (w) => {
			writeFileSync(join(w.project, "namzu.config.json"), JSON.stringify({
				sandbox: { enabled: false },
				browser: { engine: "windows" },
			}));
			allowFixture(w, fixture);
		},
		rules: [{
			match: /retry the pane/,
			steps: [
				SEARCH,
				{ tool: "browser", args: { action: "navigate", url: fixture.base } },
				{ tool: "browser", args: { action: "navigate", url: fixture.base }, hold: "retry" },
				{ text: "The pane recovered." },
			],
		}],
	}),
	async (w) => {
		await failFirstPaneOpen(w);
		await send(w, "retry the pane");
		await releaseFailedOpen(w);
		await expect.poll(() => w.model.requests.map(requestText).join("\n"), { timeout: T })
			.toMatch(/no-window/);
		w.model.release("retry");
		await expect(w.page.getByText("The pane recovered.", { exact: true })).toBeVisible({ timeout: T });
		assert.equal(await w.app.evaluate(() => globalThis.__paneOpenCalls), 2);
		assert.equal((await paneTabs(w, await conversationId(w))).filter((tab) => tab.owner === "agent").length, 1);
	},
);

chain(
	"the model can create, select, navigate and close a second agent tab",
	(fixture) => ({
		env: { NAMZU_E2E_AGENT_PANE: "1", NAMZU_NETWORK: "off" },
		seed: (w) => allowFixture(w, fixture),
		rules: [{
			match: /exercise the second pane tab/,
			steps: [
				SEARCH,
				{ tool: "browser", args: { action: "navigate", url: fixture.base } },
				{ tool: "browser", args: { action: "tabs", op: "new", url: `${fixture.base}/welcome` } },
				{ tool: "browser", args: { action: "tabs", op: "select", tab: "t2" }, hold: "select" },
				{ tool: "browser", args: { action: "navigate", url: `${fixture.base}/second` } },
				{ tool: "browser", args: { action: "tabs", op: "close", tab: "t2" }, hold: "person-close" },
				{ tool: "browser", args: { action: "tabs", op: "close", tab: "t2" }, hold: "agent-close" },
				{ text: "The second tab is closed." },
			],
		}],
	}),
	async (w, fixture) => {
		await send(w, "exercise the second pane tab");
		await expect(w.page.locator(".pane-tabs .agent-mark")).toHaveCount(2, { timeout: T });
		const id = await conversationId(w);
		w.model.release("select");
		await expect.poll(async () => (await paneTabs(w, id)).at(-1)?.address, { timeout: T })
			.toBe(`${fixture.base}/second`);
		const second = (await paneTabs(w, id)).at(-1);
		await w.page.evaluate(([c, tabId]) =>
			window.namzu.browserPane(c, { kind: "takeover", tabId }), [id, second.id]);
		w.model.release("person-close");
		await expect.poll(() => w.model.requests.map(requestText).join("\n"), { timeout: T })
			.toMatch(/human-in-control/);
		assert.equal((await paneTabs(w, id)).length, 2);
		await w.page.evaluate(([c, tabId]) =>
			window.namzu.browserPane(c, { kind: "handback", tabId }), [id, second.id]);
		w.model.release("agent-close");
		await expect(w.page.getByText("The second tab is closed.", { exact: true })).toBeVisible({ timeout: T });
		assert.equal((await paneTabs(w, id)).length, 1);
	},
);

chain(
	"a pane fallback gives the model a note and Desktop a typed notice",
	(fixture) => ({
		env: { ...browsers, NAMZU_E2E_AGENT_PANE: "1", NAMZU_NETWORK: "off" },
		seed: (w) => allowFixture(w, fixture),
		rules: [{
			match: /show the pane fallback/,
			steps: [
				SEARCH,
				{ tool: "browser", args: { action: "navigate", url: fixture.base } },
				{ text: "I opened the page." },
			],
		}],
	}),
	async (w) => {
		await failFirstPaneOpen(w);
		await send(w, "show the pane fallback");
		await releaseFailedOpen(w);
		await expect(w.page.locator('[data-pane-fallback="no-window"]'))
			.toHaveText("The Browser pane couldn’t open. Namzu opened its own browser.", { timeout: T });
		await expect(w.page.getByText("I opened the page.", { exact: true })).toBeVisible({ timeout: T });
		assert.match(w.model.requests.map(requestText).join("\n"), /so Namzu opened its own browser/);
	},
);
