import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startFakeModel } from "./fake-model.mjs";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";
import { engineStderrFile } from "./log-check.mjs";

test("adds an endpoint in Settings and gets an answer using a model from the picker", { timeout: 180_000 }, async () => {
	const key = "private-endpoint-fixture-value";
	const prompt = "Hello from Settings";
	const model = "model-from-settings";
	let endpoint;
	let refused;
	let world;
	let failed = true;
	try {
		endpoint = await startFakeModel([
			{ match: /^Hello from Settings$/, steps: [{ text: "The saved endpoint answered." }] },
		], { answerHistory: "endpoint history" });
		refused = await startFakeModel([
			{ match: /^Connection check$/, steps: [{ status: 401, body: JSON.stringify({ error: { message: key } }) }] },
		]);
		world = await createWorld({
			seed: (ctx) => writeFileSync(join(ctx.home, "config.yaml"), "network:\n  enabled: false\n"),
		});
		await launch(world);
		await openProject(world);
		const { page } = world;
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		await page.getByRole("navigation", { name: "Settings sections" })
			.getByRole("button", { name: "Models", exact: true }).click();
		const section = page.getByRole("region", { name: "Custom model endpoints" });
		const save = section.getByRole("button", { name: "Save endpoint" });
		const check = section.getByRole("button", { name: "Check endpoint My model server" });
		const baseUrl = section.getByLabel("Base URL");
		const credential = section.getByLabel("Credential (optional)", { exact: true });

		await section.getByRole("button", { name: "Add endpoint" }).click();
		await section.getByLabel("Endpoint name").fill("My model server");
		await baseUrl.fill(endpoint.url.replace("://", "://user:password@"));
		await section.getByLabel("Model IDs, one per line").fill(model);
		await save.click();
		await expect(section.getByRole("alert")).toContainText("without credentials");

		await baseUrl.fill(refused.url);
		await credential.fill(key);
		await save.click();
		await expect(section.getByRole("heading", { name: "My model server" })).toBeVisible();
		await check.click();
		await expect(section.getByRole("status")).toHaveText("The endpoint rejected the credential.");

		await section.getByRole("button", { name: "Edit endpoint My model server" }).click();
		await baseUrl.fill(endpoint.url);
		await credential.fill(key);
		await save.click();
		await check.click();
		await expect(section.getByRole("status")).toHaveText("The endpoint answered.");

		await page.getByRole("button", { name: "Close settings" }).click();
		const trigger = page.getByRole("button", { name: /^Model:/ });
		await trigger.click();
		const picker = page.getByRole("dialog", { name: "Model picker" });
		await picker.getByRole("button", { name: "Search models", exact: true }).click();
		await picker.getByRole("searchbox", { name: "Search models" }).fill(model);
		await picker.getByRole("radio", { name: /model-from-settings/ }).click();
		await expect(trigger).toHaveAccessibleName(/model-from-settings/);
		await send(world, prompt);
		await expect(page.getByText("The saved endpoint answered.", { exact: true })).toBeVisible();
		const carried = endpoint.requests.filter((r) => JSON.stringify(r.messages).includes(prompt));
		assert.ok(carried.length > 0, "the saved endpoint received the message");
		assert.ok(carried.every((r) => r.model === model), "every request used the endpoint's model");

		assert.ok(readFileSync(join(world.home, "api-keys.json"), "utf8").includes(key));
		const privatePaths = [
			join(world.home, "config.yaml"),
			join(world.userData, "desktop-settings.json"),
			join(world.userData, "logs", "desktop.ndjson"),
			engineStderrFile(world),
		];
		for (const path of privatePaths) {
			if (existsSync(path)) assert.ok(!readFileSync(path, "utf8").includes(key));
		}
		assert.ok(!(await page.content()).includes(key));
		assert.ok(!(world.logs ?? []).some(({ text }) => text.includes(key)));
		assert.deepEqual(world.faults, []);
		failed = false;
	} finally {
		try {
			if (world) await dispose(world, { failed });
		} finally {
			await Promise.all([endpoint?.close(), refused?.close()]);
		}
	}
});
