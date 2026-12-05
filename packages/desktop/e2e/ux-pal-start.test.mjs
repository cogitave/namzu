// Starting a Pal from a conversation, with the person's go: a message to an idle Pal, the
// question under it, Start, and what the Pal's own tab shows. No paid model, no owner data.
// The success flow runs the real CLI host and the real dispatch over a recorder computer (see
// cli-entry.mjs); the other flow runs with no container engine, as on most machines.
// Run: pnpm --filter @namzu/desktop build && cd packages/desktop && xvfb-run -a node --test e2e/ux-pal-start.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ALLOWED } from "./log-allowlist.mjs";
import { createWorld, dispose, expect, launch, openProject, picture, repoRoot, send } from "./harness.mjs";

// Opening Kiro's own tab leaves the model list and engine list of the sender's conversation in flight; the host
// answers that the conversation belongs to another project (Kiro's work is its own project), which is what it must
// say, and the page, which has moved on to Kiro's tab, drops the answer.
const KIRO_TAB = [
	...ALLOWED,
	{
		source: "main",
		pattern: /Error occurred in handler for 'namzu:(providers|harnesses)': Error: This conversation belongs to another project\./,
	},
	// The Pal's inbox is read for a conversation of the Pal's project that is not the open one yet: the host
	// answers that nothing is open for it, and the page asks again once it is.
	{
		source: "main",
		pattern: /Error occurred in handler for 'namzu:palInbox': Error: Open this conversation first\./,
	},
];
const SHOTS = join(repoRoot, "research/pal-wake-20261009");
mkdirSync(SHOTS, { recursive: true });
async function size(world, width, height) {
	await world.app.evaluate(
		({ BrowserWindow }, [w, h]) => {
			for (const window of BrowserWindow.getAllWindows()) window.setSize(w, h);
		},
		[width, height],
	);
	await expect.poll(() => world.page.evaluate(() => window.innerWidth), { timeout: 30000 }).toBe(width);
}
/** Model requests made by Kiro's own run: they carry the message but not the sender's conversation. */
const palRequests = (world) =>
	world.model.requests.filter((request) => {
		const text = JSON.stringify(request.messages ?? []);
		return /check the note in your workspace/i.test(text) && !/Ask Kiro to check the note/.test(text);
	});
const shot = (world, name) => picture(world.page, { path: join(SHOTS, `${name}.png`) });

const DRAFT = "A line I have not sent yet.";
const BODY = "Check the note in your workspace and tell me what it says.";

async function createKiro(world) {
	const page = world.page;
	await expect(async () => {
		await page.getByRole("button", { name: "Create your first Pal" }).click({ timeout: 2000 });
		await expect(page.getByRole("region", { name: "Meet your Pal" })).toBeVisible({ timeout: 2000 });
	}).toPass({ timeout: 60000 });
	await expect(async () => {
		const dialog = page.getByRole("dialog", { name: "Customize your Pal" });
		// The project's own first screen can still land after the Pals page opened and replace it;
		// opening the page again is the same click a person would make.
		if (
			!(await dialog.isVisible()) &&
			!(await page.getByRole("button", { name: "Customize your Pal" }).isVisible())
		)
			await page.getByRole("button", { name: "Create your first Pal" }).click({ timeout: 2000 });
		if (!(await dialog.isVisible()))
			await page.getByRole("button", { name: "Customize your Pal" }).click({ timeout: 2000 });
		await expect(page.getByRole("dialog", { name: "Customize your Pal" })).toBeVisible({
			timeout: 2000,
		});
	}).toPass({ timeout: 60000 });
	const customize = page.getByRole("dialog", { name: "Customize your Pal" });
	await customize.getByRole("textbox", { name: "Pal name" }).fill("Kiro");
	await customize.getByRole("textbox", { name: "Pal name" }).press("Enter");
	await expect(page.getByRole("tab", { name: "Kiro" })).toBeVisible({ timeout: 60000 });
	return readdirSync(join(world.home, "pals"))[0];
}

/** From the Pal's page to a fresh conversation that sends one approved message to Kiro. */
async function messageKiro(world) {
	const page = world.page;
	await page.getByRole("button", { name: "New conversation" }).first().click();
	// The new conversation is the sender: until Kiro's own tab gives up the selection the box still belongs
	// to Kiro's conversation, and a message typed now would go there (a Pal cannot message itself).
	await expect(page.getByRole("tab", { name: "Kiro", exact: true })).toHaveAttribute(
		"aria-selected",
		"false",
		{ timeout: 60000 },
	);
	await expect(page.getByRole("textbox", { name: "Message Namzu" })).toBeEnabled({ timeout: 60000 });
	await send(world, "Ask Kiro to check the note");
	const approval = page.getByRole("region", { name: "Permission to act" });
	await expect(approval).toBeVisible({ timeout: 60000 });
	await approval.getByRole("button", { name: /Accept/ }).click();
	return page.getByRole("list", { name: "Messages sent to Pals" });
}

function rules(palId) {
	return [
		{
			match: /ask kiro to check the note/i,
			steps: [
				// The Pal tools load on demand: the model asks for the tool by name, then calls it.
				{ tool: "search_tools", args: { query: "select:send_pal_message" } },
				{ tool: "send_pal_message", args: { palId, body: BODY } },
				{ text: "I sent Kiro your request." },
			],
		},
		{ match: /check the note in your workspace/i, steps: [{ text: "The note says: all clear." }] },
	];
}

test(
	"Start Kiro: the question under the send, the run on Kiro's own computer, and Kiro's own tab",
	{ timeout: 280000 },
	async () => {
		const scripted = [];
		const world = await createWorld({ rules: scripted, env: { NAMZU_E2E_PAL_COMPUTER: "fake" } });
		let failed = true;
		try {
			await launch(world);
			await size(world, 1440, 900);
			await openProject(world);
			const page = world.page;
			const palId = await createKiro(world);
			scripted.push(...rules(palId));
			const receipt = await messageKiro(world);

			// The tool returned its receipt: the question is its own card and the sender is not held.
			await expect(receipt).toContainText(
				"Kiro is not running. Start Kiro to let it read your message on its own computer.",
				{ timeout: 60000 },
			);
			await expect(receipt.getByRole("button", { name: "Start Kiro" })).toBeVisible();
			await expect(receipt.getByRole("button", { name: "Not now" })).toBeVisible();
			const composer = page.getByRole("textbox", { name: "Message Namzu" });
			await composer.fill("still typing while Kiro waits");
			await expect(composer).toBeEnabled();
			await composer.fill("");
			assert.equal(
				palRequests(world).length > 0,
				false,
				"nothing started Kiro before the click",
			);
			await shot(world, "01-question-1440");

			await receipt.getByRole("button", { name: "Start Kiro" }).click();
			// Kiro's run reads the message on its computer; the card follows it to the end.
			await expect(receipt).toContainText("Kiro read your message.", { timeout: 90000 });
			await expect(receipt.getByRole("button", { name: "Open Kiro" })).toBeVisible();
			await expect(receipt.getByRole("button", { name: "Start Kiro" })).toHaveCount(0);
			await shot(world, "02-read-1440");
			assert.equal(palRequests(world).length >= 1, true, "Kiro's own run read the message");

			// Kiro's own tab shows what it did, in Kiro's own conversation.
			await receipt.getByRole("button", { name: "Open Kiro" }).click();
			await expect(page.getByText("The note says: all clear.")).toBeVisible({ timeout: 60000 });
			// Kiro has one tab: opening it shows its newest conversation in place of the older one.
			await expect(page.getByRole("tab", { name: "Kiro", exact: true })).toHaveCount(1);
			await shot(world, "03-kiro-tab-1440");
			assert.deepEqual(world.faults, [], "the renderer raised no uncaught errors");
			failed = false;
		} finally {
			await dispose(world, { failed, allow: KIRO_TAB });
		}
	},
);

test(
	"Start Kiro with no computer: Start is switched off with what is missing, never a start that fails",
	{ timeout: 280000 },
	async () => {
		const scripted = [];
		const world = await createWorld({ rules: scripted });
		let failed = true;
		try {
			await launch(world);
			await size(world, 1440, 900);
			await openProject(world);
			const page = world.page;
			const palId = await createKiro(world);
			scripted.push(...rules(palId));
			const receipt = await messageKiro(world);
			// No container engine here: the offer says what is missing, in plain words, and Start is off.
			await expect(receipt).toContainText("Kiro’s computer cannot start yet", { timeout: 60000 });
			await expect(receipt).toContainText("needs Docker Desktop or Podman");
			await expect(receipt.getByRole("button", { name: "Start Kiro" })).toBeDisabled();
			await receipt.getByText("How to set up", { exact: true }).click();
			await expect(receipt.locator(".pal-setup-help p")).toContainText("Docker Desktop or Podman");
			await shot(world, "04-blocked-offer-1440");

			// The Pal's own page says the same, with the same single Start.
			await receipt.getByRole("button", { name: "See it in Kiro’s messages" }).click();
			await page.keyboard.press("Escape");
			const waiting = page.getByRole("region", { name: "Waiting messages" });
			await expect(waiting).toContainText("1 unread message", { timeout: 60000 });
			await expect(waiting).toContainText("cannot start yet");
			await expect(waiting.getByRole("button", { name: "Start Kiro" })).toBeDisabled();
			await waiting.getByText("How to set up", { exact: true }).click();
			const text = await waiting.innerText();
			assert.doesNotMatch(text, /Dockerfile|packages\/|ECONN|Error:|at \S+\.js/);
			await shot(world, "05-no-computer-1440");
			assert.equal(
				palRequests(world).length > 0,
				false,
				"a Pal that could not be started read nothing",
			);
			assert.deepEqual(world.faults, [], "the renderer raised no uncaught errors");
			failed = false;
		} finally {
			await dispose(world, { failed, allow: KIRO_TAB });
		}
	},
);

test(
	"Open Kiro keeps an older Kiro tab that holds an unsent draft, and the draft with it",
	{ timeout: 280000 },
	async () => {
		const scripted = [];
		const world = await createWorld({ rules: scripted, env: { NAMZU_E2E_PAL_COMPUTER: "fake" } });
		let failed = true;
		try {
			await launch(world);
			await size(world, 1440, 900);
			await openProject(world);
			const page = world.page;
			const palId = await createKiro(world);
			scripted.push(...rules(palId));
			const receipt = await messageKiro(world);
			await expect(receipt.getByRole("button", { name: "Start Kiro" })).toBeVisible({ timeout: 60000 });
			await receipt.getByRole("button", { name: "Start Kiro" }).click();
			await expect(receipt).toContainText("Kiro read your message.", { timeout: 90000 });

			// Kiro's first tab holds a line the person has not sent.
			await page.getByRole("tab", { name: "Kiro", exact: true }).click();
			const composer = page.getByRole("textbox", { name: /Message Kiro|Message Namzu/ });
			await composer.fill(DRAFT);
			await expect(composer).toHaveValue(DRAFT);
			await shot(world, "06-draft-in-kiro-tab-1440");
			// Back to the message that was sent, and open Kiro's newest conversation.
			await page.getByRole("tab", { name: /Ask Kiro/ }).click();
			await receipt.getByRole("button", { name: "Open Kiro" }).click();
			await expect(page.getByText("The note says: all clear.")).toBeVisible({ timeout: 60000 });
			// Both Kiro tabs stay, and the draft is where it was left.
			await expect(page.getByRole("tab", { name: "Kiro", exact: true })).toHaveCount(2);
			await page.getByRole("tab", { name: "Kiro", exact: true }).first().click();
			await expect(page.getByRole("textbox", { name: /Message Kiro|Message Namzu/ })).toHaveValue(DRAFT);
			await shot(world, "07-draft-kept-1440");
			assert.deepEqual(world.faults, [], "the renderer raised no uncaught errors");
			failed = false;
		} finally {
			await dispose(world, { failed, allow: KIRO_TAB });
		}
	},
);
