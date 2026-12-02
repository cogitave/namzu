// Send now on a waiting message stops the reply and runs that message at once. Split out of
// ux-pending-messages.test.mjs, whose other flows run in the gate.
// Run: pnpm --filter @namzu/desktop build && cd packages/desktop && xvfb-run -a node --test e2e/ux-send-now.test.mjs
// Pictures go to $NAMZU_E2E_SHOTS when set.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

const T = 60000;
const SHOTS = process.env.NAMZU_E2E_SHOTS;
const flat = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p.text ?? "").join("") : "");
/** The messages a request carried that this flow typed. */
const typed = (request) =>
	(request.messages ?? [])
		.filter((m) => m.role === "user")
		.map((m) => flat(m.content))
		.filter((t) => /(^|\n)(ilk|ikinci|ucuncu|dorduncu|besinci|altinci)/.test(t));

async function shot(w, name) {
	if (!SHOTS) return;
	mkdirSync(SHOTS, { recursive: true });
	await w.page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

function flow(name, body) {
	test(name, { timeout: 280000 }, async () => {
		const world = await createWorld({
			rules: [
				// The first message of a conversation carries a "[Sent at ...]" line before it, so this rule is not anchored.
				{ match: /ilk-mesaj/, steps: [{ tool: "bash", args: { command: "echo birinci" }, hold: "h" }, { text: "Ilk cevap." }] },
				{ match: /^ikinci/, steps: [{ text: "Ikinci cevap." }] },
				{ match: /^ucuncu/, steps: [{ text: "Ucuncu cevap." }] },
				{ match: /^dorduncu/, steps: [{ text: "Dorduncu cevap." }] },
				{ match: /^besinci/, steps: [{ text: "Besinci cevap." }] },
				{ match: /^altinci/, steps: [{ text: "Altinci cevap." }] },
			],
		});
		// Full access is offered only after the person opts in (Allow bypass permissions mode), and only the
		// user's own file can say so.
		writeFileSync(join(world.home, "config.yaml"), "permissions:\n  allowBypassMode: true\n");
		let failed = true;
		try {
			await launch(world);
			await openProject(world);
			await world.page.getByRole("button", { name: /^Permissions/ }).click();
			await world.page.getByRole("menuitemradio", { name: /Full access/ }).click();
			await world.page.getByRole("alertdialog", { name: "Allow Namzu full access?" }).getByRole("button", { name: "Enable full access" }).click();
			await expect(world.page.getByRole("button", { name: /Permissions: Full access/ })).toBeVisible({ timeout: T });
			await send(world, "ilk-mesaj");
			await expect.poll(() => world.model.requests.length, { timeout: T }).toBeGreaterThanOrEqual(1);
			await body(world);
			failed = false;
		} finally {
			await dispose(world, { failed });
		}
	});
}

const rows = (w) => w.page.locator("[data-pending-tail] [data-pending-message-id]");
const box = (w) => w.page.getByRole("textbox", { name: "Message Namzu" });

async function steer(w, text) {
	await box(w).fill(text);
	await box(w).press("Enter");
}
async function hold(w, text) {
	await box(w).fill(text);
	await box(w).press("Tab");
}

flow("send now stops the reply and runs that message at once", async (w) => {
	await hold(w, "ucuncu-mesaj");
	await hold(w, "dorduncu-mesaj");
	await expect(rows(w)).toHaveCount(2);
	await rows(w).nth(1).getByRole("button", { name: /^Send now/ }).click();
	try {
		await expect
			.poll(() => w.model.requests.some((r) => typed(r).at(-1) === "dorduncu-mesaj"), { timeout: T })
			.toBe(true);
	} catch (error) {
		throw new Error(`${error.message}\nno request ended on the sent message; the typed messages of each request were ${JSON.stringify(w.model.requests.map((r) => typed(r)))}`);
	}
	await expect(w.page.locator("[data-message-role=user]", { hasText: "dorduncu-mesaj" })).toHaveCount(1);
	// The one that did not jump the line still follows.
	await expect(rows(w)).toHaveCount(0, { timeout: T });
	await expect(w.page.locator("[data-message-role=user]", { hasText: "ucuncu-mesaj" })).toHaveCount(1);
	await shot(w, "pending-after-send-now");
});
