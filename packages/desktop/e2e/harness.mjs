// Real-Electron harness for Namzu Desktop. No paid model, no owner data:
// a frozen copy of dist/, a temp userData, a temp NAMZU_HOME and a temp HOME,
// the real CLI host (packages/cli/dist) and a scripted local model server.
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
	existsSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { holdDisplayForThisProcess } from "./display-lock.mjs";
import { startFakeMessages } from "./fake-messages.mjs";
import { startFakeModel } from "./fake-model.mjs";
import { checkLogs, collectLogs, engineStderrFile } from "./log-check.mjs";

// Parallel test files share one display; only one of them drives Electron at a time (see display-lock.mjs).
await holdDisplayForThisProcess();

const here = dirname(fileURLToPath(import.meta.url));
export const desktopRoot = resolve(here, "..");
export const repoRoot = resolve(desktopRoot, "../..");
const require = createRequire(join(desktopRoot, "package.json"));
const { _electron, expect } = require("@playwright/test");
export { expect };

// Only what a display and a shell need is inherited; no credential variable of the caller reaches the app.
const INHERIT =
	/^(PATH|DISPLAY|XAUTHORITY|LANG|LC_[A-Z_]+|TMPDIR|TERM|TZ|SHELL|USER|LOGNAME|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|WSL_DISTRO_NAME|WSL_INTEROP)$/;

/** Freeze dist/ so a sibling rebuild cannot pull files out from under a run. */
export function freezeApp(root) {
	const app = join(root, "app");
	if (existsSync(app)) return app;
	mkdirSync(app, { recursive: true });
	cpSync(join(desktopRoot, "dist"), join(app, "dist"), { recursive: true });
	cpSync(join(desktopRoot, "package.json"), join(app, "package.json"));
	symlinkSync(
		join(desktopRoot, "node_modules"),
		join(app, "node_modules"),
		"dir",
	);
	return app;
}

/**
 * @param {{ rules?: any[], seed?: (ctx: any) => Promise<void> | void, models?: (string | { id: string, [key: string]: unknown })[], keepRoot?: string, files?: Record<string,string> }} opts
 */
export async function createWorld(opts = {}) {
	const root = opts.keepRoot ?? mkdtempSync(join(tmpdir(), "namzu-e2e-"));
	const dirs = {
		root,
		project: join(root, "project"),
		home: join(root, "namzu"),
		osHome: join(root, "os-home"),
		userData: join(root, "userdata"),
		shots: join(root, "shots"),
	};
	for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
	mkdirSync(join(dirs.project, ".git"), { recursive: true });
	writeFileSync(
		join(dirs.project, "namzu.config.json"),
		JSON.stringify({ sandbox: { enabled: false } }),
	);
	for (const [name, body] of Object.entries(opts.files ?? {})) {
		mkdirSync(dirname(join(dirs.project, name)), { recursive: true });
		writeFileSync(join(dirs.project, name), body);
	}
	if (!opts.noPrefs && !existsSync(join(dirs.home, "preferences.json"))) {
		writeFileSync(
			join(dirs.home, "preferences.json"),
			JSON.stringify({
				version: 3,
				providers: opts.providers ?? [{ id: "openai", model: opts.model ?? "gpt-e2e-1" }],
				subagents: { active: [] },
			}),
		);
	}
	const model = await startFakeModel(opts.rules ?? [], {
		models: opts.models,
		strictHistory: opts.strictHistory,
		title: opts.title,
		answerHistory: opts.answerHistory,
		answerAudit: opts.answerAudit,
		commitMessage: opts.commitMessage,
	});
	// A second scripted provider, on the Messages wire, for a flow that switches between two services.
	const messages = opts.messagesRules
		? await startFakeMessages(opts.messagesRules, { models: opts.messagesModels })
		: undefined;
	const world = {
		...dirs,
		model,
		messages,
		app: null,
		page: null,
		cleanup: null,
		pathPrefix: opts.pathPrefix,
		env: opts.env,
		noKey: opts.noKey === true,
		electronArgs: opts.electronArgs,
		tabs: opts.tabs,
		noCli: opts.noCli === true,
		pageNeverLoads: opts.pageNeverLoads === true,
	};
	await opts.seed?.(world);
	return world;
}

export async function launch(world) {
	const appDir = freezeApp(world.root);
	// The strip of conversation tabs is off by default now. The flows written for the strip keep it
	// on unless the world says `tabs: "hidden"`, which is the default a new person gets.
	const settingsFile = join(world.userData, "desktop-settings.json");
	if (world.tabs !== "hidden" && !existsSync(settingsFile))
		writeFileSync(settingsFile, JSON.stringify({ version: 1, showConversationTabs: true }));
	const env = {};
	for (const [k, v] of Object.entries(process.env))
		if (INHERIT.test(k) && v !== undefined) env[k] = v;
	// Programs the flow wants found first on PATH (a stand-in for an installed engine CLI).
	if (world.pathPrefix) env.PATH = `${world.pathPrefix}:${env.PATH ?? ""}`;
	// Nothing reaches the real npm registry: the engine update check asks a dead loopback port unless a flow serves one.
	env.NAMZU_ENGINE_REGISTRY = "http://127.0.0.1:9";
	Object.assign(env, world.env ?? {});
	Object.assign(env, {
		HOME: world.osHome,
		USERPROFILE: world.osHome,
		XDG_CONFIG_HOME: join(world.osHome, ".config"),
		NAMZU_HOME: world.home,
		NAMZU_DESKTOP_CLI: join(here, "cli-entry.mjs"),
		NAMZU_E2E_MODEL_URL: world.model.url,
		// The engine host appends its stderr here (cli-entry.mjs); log-check.mjs reads it when the flow ends.
		NAMZU_E2E_STDERR_FILE: engineStderrFile(world),
		...(world.messages
			? {
					NAMZU_E2E_MESSAGES_URL: world.messages.url,
					ANTHROPIC_API_KEY: "e2e-not-a-secret-anthropic",
				}
			: {}),
	});
	// A flow about the engine the app fetches runs the app with no developer override, so the engine
	// it chooses is the one it was given and not the checkout's own.
	if (world.noCli) delete env.NAMZU_DESKTOP_CLI;
	// A first-timer has no provider: nothing in the environment names a key.
	if (!world.noKey) env.OPENAI_API_KEY = "e2e-not-a-secret";
	// Under WSL the CLI also reads the sign-ins of the paired Windows account. The owner's must
	// never decide what a test sees: a first-timer has none, and a flow with a scripted key would
	// otherwise be answered by the real, possibly expired, sign-in instead of the scripted one.
	delete env.WSL_DISTRO_NAME;
	delete env.WSL_INTEROP;
	const app = await _electron.launch({
		executablePath: require("electron"),
		args: [appDir, `--user-data-dir=${world.userData}`, "--no-sandbox", ...(world.electronArgs ?? [])],
		env,
	});
	world.app = app;
	collectLogs(world);
	await app.evaluate(({ dialog }, project) => {
		globalThis.__e2eDialog = { open: [project], box: 1, boxes: [] };
		dialog.showOpenDialog = async () => ({
			canceled: false,
			filePaths: globalThis.__e2eDialog.open,
		});
		dialog.showMessageBox = async (...args) => {
			const options = args.at(-1);
			globalThis.__e2eDialog.boxes.push({
				title: options.title,
				message: options.message,
			});
			return { response: globalThis.__e2eDialog.box, checkboxChecked: false };
		};
	}, world.project);
	const page = await app.firstWindow();
	await app.evaluate(({ BrowserWindow }) => {
		for (const w of BrowserWindow.getAllWindows()) w.setSize(1280, 820);
	});
	// A flow that makes the page fail to load on purpose (`pageNeverLoads`) has no document to wait for:
	// the window shows the app's own card, a navigation Playwright's lifecycle events for the first
	// frame may never report as loaded. That flow awaits the card from the main process instead.
	if (!world.pageNeverLoads) await page.waitForLoadState("domcontentloaded");
	// Playwright's actions (click, fill, press) wait without a limit by default; a hang inside one then shows only as the
	// test's own timeout, with no line saying which step. Bounded, the step that never became actionable names itself.
	page.setDefaultTimeout(60000);
	world.page = page;
	world.faults = [];
	page.on("pageerror", (e) => world.faults.push(e.message));
	return { app, page };
}

/**
 * Make the frozen copy record every frame it paints (window.__frames), from before the bundle.
 * Call with the app closed and before the launch to measure; the file lives only in the copy.
 */
export function instrumentFrames(world) {
	const renderer = join(freezeApp(world.root), "dist/renderer");
	cpSync(join(here, "frame-probe.js"), join(renderer, "frame-probe.js"));
	const index = join(renderer, "index.html");
	const html = readFileSync(index, "utf8");
	if (!html.includes("frame-probe.js"))
		writeFileSync(
			index,
			html.replace("<title>", '<script src="./frame-probe.js"></script><title>'),
		);
}

/**
 * Let the page read terminal screens (the terminals draw to a canvas, so there is no text to find).
 * The flag is read when the first terminal is made, so the page is loaded again after it is set.
 */
export async function enableTerminalDebug(world) {
	await world.page.evaluate(() => localStorage.setItem("namzu.terminal.debug", "1"));
	await world.page.reload();
	await world.page.waitForLoadState("domcontentloaded");
}

export async function relaunch(world) {
	await world.app?.close().catch(() => undefined);
	return launch(world);
}

/**
 * Documentation pictures are opt-in: nothing is photographed (a picture can take longer than the flow
 * it documents on a loaded machine, and a run must not rewrite tracked files) unless NAMZU_E2E_PICTURES=1,
 * or the file's own folder variable (for example ENGINE_SHOTS) is set, which turns them on for that run.
 * A picture a test reads or asserts on, or the failure picture, never goes through here.
 */
export const picturesOn = () => process.env.NAMZU_E2E_PICTURES === "1";

/** The folder a file's pictures go to: its own variable when set (which also turns pictures on), else the default. */
export function pictureDir(override, fallback) {
	if (override) process.env.NAMZU_E2E_PICTURES = "1";
	return override ?? fallback;
}

/** `target.screenshot(options)` when pictures are on, nothing otherwise. The folder is made on the way. */
export async function picture(target, options) {
	if (!picturesOn()) return undefined;
	mkdirSync(dirname(options.path), { recursive: true });
	return target.screenshot(options);
}

/** Writes the PNG `makePng` returns (base64) to `file` when pictures are on; `makePng` is not called otherwise. */
export async function pictureFromBase64(file, makePng) {
	if (!picturesOn()) return;
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, Buffer.from(await makePng(), "base64"));
}

export async function shoot(world, name) {
	try {
		await world.page?.screenshot({ path: join(world.shots, `${name}.png`) });
	} catch {}
}

export async function dispose(world, { failed = false, allow } = {}) {
	const wasFailed = failed;
	const opts = { allow };
	if (failed) await shoot(world, "failure");
	// A quit that never completes (a native error dialog held open in the main process, a shutdown that never
	// ends) used to hold the whole flow until the runner's own limit, with no word about it. The app is closed
	// by its own quit; if that has not finished by the limit, the process is killed and the flow fails saying so.
	let quitStuck = false;
	if (world.app) {
		// A flow that already closed the app (to relaunch it, or to check what outlives it) leaves an object
		// whose process can no longer be asked for; closing it again is a no-op.
		let proc;
		try {
			proc = world.app.process();
		} catch {}
		const closed = world.app.close().then(() => true, () => true);
		const limit = new Promise((resolve) => setTimeout(resolve, 60000, false).unref());
		if (!(await Promise.race([closed, limit]))) {
			quitStuck = true;
			proc?.kill("SIGKILL");
			await closed;
		}
	}
	// The app's stderr is complete only once its pipe has closed; judge after that, not after the close call returns.
	await Promise.all(world.logsSettled ?? []);
	await world.model?.close().catch(() => undefined);
	await world.messages?.close().catch(() => undefined);
	// Judged after the app has closed, so everything it wrote on the way out is in. A flow that already
	// failed keeps its own error; the lines are still printed.
	let logError;
	try {
		if (world.logs) checkLogs(world, opts?.allow);
	} catch (error) {
		logError = error;
		failed = true;
	}
	if (quitStuck) {
		logError ??= new Error("the app did not finish quitting within 60 s (killed); see the kept artifacts");
		failed = true;
	}
	if (failed) console.error(`e2e artifacts kept: ${world.root}`);
	else rmSync(world.root, { recursive: true, force: true });
	if (logError && !wasFailed) throw logError;
	if (logError) console.error(logError.message);
}

/** Open the stubbed project through the real "Add new project" menu. */
export async function openProject(world) {
	const { page } = world;
	const welcome = page.getByRole("button", {
		name: "Add new project",
		exact: true,
	});
	await expect(welcome.first()).toBeVisible({ timeout: 30000 });
	await welcome.last().click();
	await page.getByRole("menuitem", { name: "Use an existing folder" }).click();
	// The fixture's namzu.config.json carries sandbox settings, so the in-app consent
	// asks "Trust this folder?" before the project opens; the user must confirm it.
	const consent = page.getByRole("dialog", { name: "Trust this folder?" });
	await expect(consent).toBeVisible({ timeout: 30000 });
	await consent.getByRole("button", { name: "Trust and open" }).click();
	// Typing starts only once the box accepts it: the app holds sending while the project's first
	// conversation is made.
	await expect(
		page.getByRole("textbox", { name: "Message Namzu" }),
	).toBeEnabled({ timeout: 60000 });
}

export async function send(world, text) {
	const box = world.page.getByRole("textbox", { name: "Message Namzu" });
	await box.fill(text);
	await world.page.getByRole("button", { name: "Send message" }).click();
}

/** Answer the next native message boxes with this button index (1 = the affirmative one). */
export const answerDialogs = (world, index) =>
	world.app.evaluate((_e, i) => {
		globalThis.__e2eDialog.box = i;
	}, index);
export const dialogsSeen = (world) =>
	world.app.evaluate(() => globalThis.__e2eDialog.boxes);

/**
 * What a scripted provider received for one request, reduced to what a flow asserts about history:
 * how many messages carry `text`, and each message's role with its length, so a leftover empty or
 * partial assistant message from an abandoned turn shows in the failure.
 */
export function historySeenBy(request, text) {
	const flat = (content) =>
		typeof content === "string"
			? content
			: Array.isArray(content)
				? content.map((part) => part.text ?? "").join("")
				: "";
	const messages = request?.messages ?? [];
	return {
		copies: messages.filter((message) => flat(message.content).includes(text)).length,
		roles: messages.map((message) => `${message.role}:${flat(message.content).length}`),
	};
}

/**
 * The model popup keeps the engine, where it runs and the provider filter behind its "More" row.
 * Opens that view (the popup must already be open on its model list).
 */
export async function openModelMore(page) {
	await page.locator(".model-picker-more").click();
	await expect(page.getByRole("heading", { name: "More", exact: true })).toBeVisible({
		timeout: 30000,
	});
}

/** From the open model popup, to the engine list: More, then the engine chip. */
export async function openEngineView(page) {
	await openModelMore(page);
	await page.getByRole("button", { name: /^Engine:/ }).click();
}

/** From the open model popup, list the models of another provider: More, then that provider. */
export async function showProvider(page, name) {
	await openModelMore(page);
	await page.getByRole("radio", { name, exact: typeof name === "string" }).click();
}
