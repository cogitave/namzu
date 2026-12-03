// The log check itself: a line the app logs fails a flow, an allow-listed one does not, a warning is only reported.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyLine, checkLogs, engineStderrFile, reviewLogs } from "./log-check.mjs";
import { createWorld, dispose, launch, openProject } from "./harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));

test("engine and main stderr lines are sorted by their own level", () => {
	assert.equal(classifyLine('{"severityText":"error","severityNumber":17}'), "error");
	assert.equal(classifyLine('{"severityText":"warn"}'), "warning");
	assert.equal(classifyLine("[2026-12-01T00:00:00.000Z] [ERROR] [x] boom"), "error");
	assert.equal(classifyLine("[2026-12-01T00:00:00.000Z] [WARN] [x] careful"), "warning");
	assert.equal(classifyLine("[2026-12-01T00:00:00.000Z] [INFO] [x] fine"), "info");
	assert.equal(classifyLine("ZodError: Invalid input"), "error");
	assert.equal(classifyLine("listening on 127.0.0.1"), "info");
});

test("an error fails, an allow-listed error does not, a warning only reports", () => {
	const root = mkdtempSync(join(tmpdir(), "namzu-e2e-logcheck-"));
	const world = { root, logs: [
		{ source: "renderer", level: "error", text: "boom" },
		{ source: "renderer", level: "warning", text: "careful" },
	] };
	writeFileSync(engineStderrFile(world), '{"severityText":"error","body":"engine boom"}\n');
	const { failures, warnings } = reviewLogs(world, []);
	assert.equal(failures.length, 2);
	assert.equal(warnings.length, 1);
	assert.throws(() => checkLogs(world, []), /boom[\s\S]*engine boom/);
	const allow = [
		{ source: "renderer", pattern: /^boom$/, reason: "test" },
		{ source: "engine", pattern: /engine boom/, reason: "test" },
	];
	assert.equal(reviewLogs(world, allow).failures.length, 0);
	assert.doesNotThrow(() => checkLogs(world, allow));
	mkdirSync(root, { recursive: true });
});

test("an entry scoped to files allows its line only in those files", () => {
	const world = { root: mkdtempSync(join(tmpdir(), "namzu-e2e-logcheck-")), logs: [{ source: "main", level: "error", text: "scoped line" }] };
	const entry = (files) => [{ source: "main", pattern: /scoped line/, files, reason: "test" }];
	const me = basename(process.argv[1] ?? "");
	assert.equal(reviewLogs(world, entry([me])).failures.length, 0);
	assert.equal(reviewLogs(world, entry(["some-other-flow.test.mjs"])).failures.length, 1);
	assert.equal(reviewLogs(world, entry(undefined)).failures.length, 0);
});

test("a console.error in the real renderer is caught when the flow ends", async () => {
	const world = await createWorld({});
	let failed = true;
	try {
		await launch(world);
		await openProject(world);
		await world.page.evaluate(() => console.error("planted renderer error"));
		await world.page.evaluate(() => console.warn("planted renderer warning"));
		await world.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
		const caught = [];
		const { failures, warnings } = reviewLogs(world);
		caught.push(...failures);
		assert.ok(failures.some((e) => e.text.includes("planted renderer error")), "the planted error was collected");
		assert.ok(warnings.some((e) => e.text.includes("planted renderer warning")), "the planted warning was reported");
		await assert.rejects(() => dispose(world, { failed: false }), /planted renderer error/);
		failed = false;
	} finally {
		if (failed) await dispose(world, { failed: true }).catch(() => undefined);
	}
});

test("the app's own stderr is caught, including a last line with no newline", async () => {
	const world = await createWorld({});
	let failed = true;
	try {
		await launch(world);
		await openProject(world);
		await world.app.evaluate(() => {
			process.stderr.write("ZodError: planted main error without a newline");
		});
		await assert.rejects(() => dispose(world, { failed: false }), /planted main error without a newline/);
		failed = false;
	} finally {
		if (failed) await dispose(world, { failed: true }).catch(() => undefined);
	}
});

test("the engine host's stderr reaches the world's log file through the real entry point", async () => {
	const world = await createWorld({});
	let failed = true;
	try {
		await launch(world);
		await openProject(world);
		// The app hands the engine host the file the world reads; the real cli-entry tees into it.
		const file = await world.app.evaluate(() => process.env.NAMZU_E2E_STDERR_FILE);
		assert.equal(file, engineStderrFile(world));
		const run = spawnSync(process.execPath, [join(here, "cli-entry.mjs"), "exec"], {
			env: { ...process.env, HOME: world.osHome, NAMZU_HOME: world.home, NAMZU_NETWORK: "off", NAMZU_E2E_STDERR_FILE: file, NAMZU_E2E_MODEL_URL: world.model.url },
			encoding: "utf8",
		});
		assert.ok(existsSync(file), `the entry point wrote nothing to the stderr file (exit ${run.status}): ${run.stderr}`);
		await assert.rejects(() => dispose(world, { failed: false }), /no prompt/);
		failed = false;
	} finally {
		if (failed) await dispose(world, { failed: true }).catch(() => undefined);
	}
});
