import assert from "node:assert/strict";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

test("Desktop applies a pending model after the reply and offers speed only where supported", { timeout: 120000 }, async () => {
	const fastModel = "gpt-5.5";
	const standardModel = "gpt-e2e-1";
	const world = await createWorld({
		model: fastModel,
		models: [fastModel, standardModel],
		strictHistory: true,
		answerHistory: true,
		rules: [
			{ match: /hold this reply/, steps: [{ hold: "reply", text: "First reply finished." }] },
			{ match: /use the pending model/, steps: [{ text: "Second reply finished." }] },
		],
	});
	const withdrawn = join(world.root, "withdraw-route");
	world.env = { NAMZU_E2E_WITHDRAW_ROUTE_FILE: withdrawn };
	let failed = true;
	try {
		await launch(world);
		await openProject(world);
		const { page } = world;
		const picker = page.getByRole("button", { name: /^Model:/ });
		const menu = page.getByRole("dialog", { name: "Model picker" });
		const speed = menu.getByRole("group", { name: "Speed" });
		const stop = page.getByRole("button", { name: "Stop reply" });
		await picker.click();
		await expect(speed.getByText("Billed at 2.5 times the standard rate.")).toBeVisible();
		await expect(speed.getByRole("button", { name: "Fast", exact: true })).toHaveAttribute("aria-pressed", "false");
		await speed.getByRole("button", { name: "Fast", exact: true }).click();
		await page.keyboard.press("Escape");

		await send(world, "hold this reply");
		await expect(stop).toBeVisible();
		await picker.click();
		await menu.getByRole("radio", { name: new RegExp(standardModel) }).click();
		const pending = page.getByRole("status").filter({ hasText: "Applies to your next message" });
		await expect(pending).toBeVisible();
		await expect(picker).toHaveAccessibleName(new RegExp(standardModel));
		await expect(page.getByText("First reply finished.")).toHaveCount(0);
		world.model.release("reply");
		await expect(page.getByText("First reply finished.")).toBeVisible();
		await expect(stop).toHaveCount(0);
		assert.equal(world.model.requests.find((request) => request.service_tier === "priority")?.model, fastModel);

		await picker.click();
		await expect(menu.getByRole("radio", { name: new RegExp(standardModel) }).first()).toBeChecked();
		await expect(menu.getByText("Loading effort levels…")).toHaveCount(0);
		await expect(speed).toHaveCount(0);
		await page.keyboard.press("Escape");

		writeFileSync(withdrawn, "");
		await send(world, "use the pending model");
		await expect(page.getByText(/This model is not set up yet/)).toBeVisible();
		await expect(pending).toBeVisible();
		await expect(page.getByRole("textbox", { name: "Message Namzu" })).toHaveValue("use the pending model");
		assert.equal(world.model.requests.some(({ model }) => model === standardModel), false);
		unlinkSync(withdrawn);

		await page.getByRole("button", { name: "Send message" }).click();
		await expect(page.getByText("Second reply finished.")).toBeVisible();
		await expect(pending).toHaveCount(0);
		assert.equal(world.model.requests.at(-1)?.model, standardModel);
		assert.equal(world.model.requests.at(-1)?.service_tier, undefined);
		failed = false;
	} finally {
		await dispose(world, { failed });
	}
});
