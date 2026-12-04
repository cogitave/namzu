// A message written while the agent waits for the person (an approval card, a question card), in the
// real app: the message settles what was waiting, the card comes down, nothing runs on the strength of
// a request nobody answered, and the model is told exactly that. Real Electron, real CLI host, scripted model.
// Run: pnpm --filter @namzu/desktop build && cd packages/desktop && xvfb-run -a node --test e2e/message-during-prompt.test.mjs
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

const T = 90000;

function flow(name, options, body) {
	test(name, { timeout: 240000 }, async () => {
		const world = await createWorld({ answerHistory: true, tabs: "hidden", ...options });
		let failed = true;
		try {
			await launch(world);
			await openProject(world);
			await body(world);
			assert.deepEqual(world.faults ?? [], [], "the renderer raised no uncaught errors");
			failed = false;
		} finally {
			await dispose(world, { failed });
		}
	});
}

const approval = (w) => w.page.getByRole("region", { name: "Permission to act" });
const question = (w) => w.page.getByRole("region", { name: "A question from Namzu" });

/** Write into the message box and send with Enter, which reaches the running reply. */
async function write(w, text) {
	const box = w.page.getByRole("textbox", { name: "Message Namzu" });
	await box.fill(text);
	await box.press("Enter");
}

/** What the model was handed after the message: the tool message and the user message, as text. */
function lastRequest(w) {
	const flat = (c) =>
		typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p.text ?? "").join("") : "";
	const request = [...w.model.requests].reverse().find((r) => r.messages?.some((m) => m.role === "tool"));
	assert.ok(request, "the model received a request that carries the tool result");
	return {
		tool: flat([...request.messages].reverse().find((m) => m.role === "tool").content),
		users: request.messages.filter((m) => m.role === "user").map((m) => flat(m.content)),
	};
}

flow(
	"a message written while an approval card is open closes the card, and the call does not run",
	{
		rules: [
			{
				match: /write the file/i,
				steps: [
					{ tool: "write", args: { path: "a.txt", content: "first\n" } },
					{ text: "Understood, I will not write it." },
				],
			},
		],
	},
	async (w) => {
		await send(w, "Please write the file");
		await expect(approval(w)).toBeVisible({ timeout: T });
		await write(w, "Actually use the notes file instead");
		// The card and the message agree: the card is gone, and the reply carried on from the message.
		await expect(approval(w)).toHaveCount(0, { timeout: T });
		await expect(w.page.getByText("Understood, I will not write it.").first()).toBeVisible({ timeout: T });
		assert.equal(existsSync(join(w.project, "a.txt")), false, "nothing was written on an unanswered request");
		// The message reaches the model on the request after the reply that closed the call.
		await expect
			.poll(() => JSON.stringify(w.model.requests.at(-1)?.messages ?? []), { timeout: T })
			.toContain("Actually use the notes file instead");
		const seen = lastRequest(w);
		assert.equal(
			seen.tool,
			"Error: Tool \"write\" was not executed. [Tool call not completed: a message from the user arrived while the approval request for this call was open or about to be shown, so the request was closed and the call did not run. Nobody refused it, so this is not the user's decision. The message follows; ask again if the action is still needed.]",
		);
		assert.ok(
			seen.users.some((text) => text.includes("Actually use the notes file instead")),
			"the message reached the model after the closed call",
		);
	},
);

flow(
	"a message written while a question card is open closes the card, and the model is told to talk it over",
	{
		rules: [
			{
				match: /make the deck/i,
				steps: [
					{
						tool: "ask_user_question",
						args: {
							questions: [
								{
									question: "Who is the audience for the deck?",
									header: "Audience",
									options: [
										{ label: "Board", description: "High level" },
										{ label: "Engineers", description: "Details" },
									],
								},
							],
						},
					},
					{ text: "Talking it over." },
				],
			},
		],
	},
	async (w) => {
		await send(w, "Please make the deck");
		await expect(question(w)).toBeVisible({ timeout: T });
		await write(w, "It is for the board, keep it short");
		await expect(question(w)).toHaveCount(0, { timeout: T });
		await expect(w.page.getByText("Talking it over.").first()).toBeVisible({ timeout: T });
		await expect
			.poll(() => JSON.stringify(w.model.requests.at(-1)?.messages ?? []), { timeout: T })
			.toContain("It is for the board, keep it short");
		const seen = lastRequest(w);
		assert.ok(
			seen.tool.startsWith(
				"The user doesn't want to answer yet: they want to talk the question over first. Do not assume a choice or consent, and do not ask again. Reply briefly, ask what is unclear, and follow what they say next.",
			),
			`the model is told nothing was picked: ${seen.tool}`,
		);
		assert.ok(seen.users.some((text) => text.includes("It is for the board, keep it short")));
	},
);

flow(
	"Stop while a question card is open takes the card down and ends the reply",
	{
		rules: [
			{
				match: /make the deck/i,
				steps: [
					{
						tool: "ask_user_question",
						args: {
							questions: [
								{
									question: "Who is the audience for the deck?",
									header: "Audience",
									options: [
										{ label: "Board", description: "High level" },
										{ label: "Engineers", description: "Details" },
									],
								},
							],
						},
					},
					{ text: "Never reached." },
				],
			},
		],
	},
	async (w) => {
		await send(w, "Please make the deck");
		await expect(question(w)).toBeVisible({ timeout: T });
		await w.page.getByRole("button", { name: "Stop reply" }).click();
		await expect(question(w)).toHaveCount(0, { timeout: T });
		await expect(w.page.getByRole("button", { name: "Stop reply" })).toHaveCount(0, { timeout: T });
		assert.equal(await w.page.getByText("Never reached.").count(), 0, "the reply did not go on");
	},
);

flow(
	"a message written while the computer use question is open closes it, turns nothing on, and is not remembered as a no",
	{
		providers: [{ id: "anthropic", model: "claude-sonnet-5-5" }],
		messagesRules: [
			{
				match: /turn it on/i,
				steps: [
					{ tool: "request_computer_use", args: { reason: "I need to read a window on your screen." } },
					{ text: "Talking it over first." },
				],
			},
		],
	},
	async (w) => {
		await send(w, "Please turn it on");
		await expect(question(w)).toContainText("Turn on computer use?", { timeout: T });
		await write(w, "Not sure yet, what would it see?");
		await expect(question(w)).toHaveCount(0, { timeout: T });
		await expect(w.page.getByText("Talking it over first.").first()).toBeVisible({ timeout: T });
		await expect
			.poll(() => JSON.stringify(w.messages.requests.at(-1)?.messages ?? []), { timeout: T })
			.toContain("Not sure yet, what would it see?");
		assert.equal(existsSync(join(w.home, "config.yaml")), false, "nothing was written to the person's settings");
		const sent = JSON.stringify(w.messages.requests.at(-1).messages);
		assert.match(sent, /has not decided about computer use/);
		assert.doesNotMatch(sent, /said no to computer use/);
	},
);
