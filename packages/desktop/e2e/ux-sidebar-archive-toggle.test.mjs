// The Recents heading carries one quiet button that switches the section to the archived
// conversations and back: the heading text and the button's tooltip change, an archived row offers
// Restore and nothing else, and the button sits on the Projects "+" button's right edge.
// Scripted model, no paid call, no owner data.
// Run: pnpm --filter @namzu/desktop build && xvfb-run -a node --test e2e/ux-sidebar-archive-toggle.test.mjs
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

const T = 60000;
const CHATS = [
	{ match: /alpha/, steps: [{ text: "Reply alpha." }] },
	{ match: /beta/, steps: [{ text: "Reply beta." }] },
];

function flow(name, options, body) {
	test(name, { timeout: 240000 }, async () => {
		const world = await createWorld({
			...options,
			env: { SHELL: "/bin/sh", ...(options.env ?? {}) },
		});
		let failed = true;
		try {
			await launch(world);
			await body(world);
			assert.deepEqual(world.faults, [], "the renderer raised no uncaught errors");
			failed = false;
		} finally {
			await dispose(world, { failed });
		}
	});
}

async function chat(w, text, reply) {
	await send(w, text);
	await expect(w.page.getByText(reply, { exact: true }).first()).toBeVisible({ timeout: T });
}
async function twoChats(w) {
	await openProject(w);
	await chat(w, "alpha chat", "Reply alpha.");
	await w.page.getByRole("button", { name: "New conversation tab" }).click();
	await chat(w, "beta chat", "Reply beta.");
}

const tip = (w, text) =>
	w.page.locator('[data-slot="tooltip-popup"]', { hasText: text });
const section = (w) => w.page.locator(".sidebar-recents");
const heading = (w) => section(w).locator(".sidebar-recents-label");
const archivedRow = (w, title) =>
	w.page.locator("li[data-thread-item][data-archived-row]", { hasText: title });
const projectRow = (w, title) =>
	w.page.locator("nav.conversations li[data-thread-item]", { hasText: title });

flow(
	"the Recents heading switches to the archived conversations and back",
	{ rules: CHATS },
	async (w) => {
		await twoChats(w);
		// Nothing archived and both conversations listed under their project: no section yet.
		await expect(section(w)).toHaveCount(0);
		const row = projectRow(w, "alpha chat");
		await row.hover();
		await row.getByRole("button", { name: "Archive", exact: true }).click();
		await expect(projectRow(w, "alpha chat")).toHaveCount(0, { timeout: T });
		await expect(w.page.getByText(/^Conversation archived\./)).toBeVisible({ timeout: T });

		// One archived conversation and no recents: the section is there and says so.
		await expect(heading(w)).toHaveText("Recents", { timeout: T });
		await expect(section(w).getByText("No recent conversations.")).toBeVisible();
		const toggle = section(w).getByRole("button", { name: "Show archived conversations" });
		await expect(toggle).toHaveAttribute("aria-pressed", "false");
		await toggle.hover();
		await expect(tip(w, "Show archived conversations")).toBeVisible({
			timeout: T,
		});

		// The button ends where the Projects "+" button ends.
		const edge = await w.page.evaluate(() => {
			const right = (selector) => document.querySelector(selector)?.getBoundingClientRect().right;
			return { toggle: right(".sidebar-archive-toggle"), add: right(".sidebar-add-project") };
		});
		assert.ok(edge.toggle !== undefined && edge.add !== undefined, "both buttons were measured");
		assert.ok(
			Math.abs(edge.toggle - edge.add) <= 1,
			`archive button right edge ${edge.toggle} matches the + button's ${edge.add}`,
		);

		// Switch: heading, button, tooltip and list all change.
		await toggle.click();
		await expect(heading(w)).toHaveText("Archived", { timeout: T });
		const back = section(w).getByRole("button", { name: "Back to recents" });
		await expect(back).toHaveAttribute("aria-pressed", "true");
		// A press closes the tooltip; it opens again when the pointer arrives afresh.
		await w.page.mouse.move(700, 400);
		await back.hover();
		await expect(tip(w, "Back to recents")).toBeVisible({
			timeout: T,
		});
		const archived = archivedRow(w, "alpha chat");
		await expect(archived).toHaveCount(1, { timeout: T });
		await expect(archived.locator(".conversation-row-project")).toHaveText("project");
		// The app cannot open an archived conversation, so the row is not a link.
		assert.equal(await archived.getByRole("button", { name: "alpha chat", exact: true }).count(), 0);
		const cursor = await archived
			.locator(".sidebar-conversation-button")
			.evaluate((el) => getComputedStyle(el).cursor);
		assert.notEqual(cursor, "pointer");

		// The keyboard toggles it: Enter and Space both, with the button focused.
		await back.focus();
		await expect(back).toBeFocused();
		await w.page.keyboard.press("Enter");
		await expect(heading(w)).toHaveText("Recents", { timeout: T });
		const again = section(w).getByRole("button", { name: "Show archived conversations" });
		await again.focus();
		await w.page.keyboard.press("Space");
		await expect(heading(w)).toHaveText("Archived", { timeout: T });
		await expect(archivedRow(w, "alpha chat")).toHaveCount(1, { timeout: T });

		// Restore is the row's one action, with its own tooltip.
		await archived.hover();
		const restore = archived.getByRole("button", { name: "Restore alpha chat" });
		await expect(restore).toBeVisible();
		await w.page.mouse.move(700, 400);
		await archived.hover();
		await restore.hover();
		await expect(tip(w, "Restore")).toBeVisible({ timeout: T });
		await restore.click();
		await expect(archivedRow(w, "alpha chat")).toHaveCount(0, { timeout: T });
		await expect(section(w).getByText("Nothing is archived.")).toBeVisible({ timeout: T });

		// With nothing left to show in either view, the section goes away.
		await back.click();
		await expect(section(w)).toHaveCount(0, { timeout: T });
		await expect(projectRow(w, "alpha chat")).toHaveCount(1, { timeout: T });
	},
);

flow(
	"the command palette entry switches the sidebar to the archived list and back",
	{ rules: CHATS },
	async (w) => {
		await twoChats(w);
		const row = projectRow(w, "alpha chat");
		await row.hover();
		await row.getByRole("button", { name: "Archive", exact: true }).click();
		await expect(heading(w)).toHaveText("Recents", { timeout: T });

		await w.page.keyboard.press("ControlOrMeta+k");
		await w.page.getByRole("combobox", { name: "Search conversations and actions" }).fill("Archived");
		await w.page.getByRole("option", { name: /Archived conversations/ }).click();
		await expect(heading(w)).toHaveText("Archived", { timeout: T });
		await expect(archivedRow(w, "alpha chat")).toHaveCount(1, { timeout: T });
		await expect(w.page.locator("[data-archive-list]")).toBeFocused();

		await w.page.keyboard.press("ControlOrMeta+k");
		await w.page.getByRole("combobox", { name: "Search conversations and actions" }).fill("Archived");
		await w.page.getByRole("option", { name: /Archived conversations/ }).click();
		await expect(heading(w)).toHaveText("Recents", { timeout: T });
	},
);

// The archive is read as each project connects. A start with no remembered count and nothing in
// Recents used to read it before any project had connected, fail, and never ask again.
flow(
	"the archive is found on a start that remembers nothing about it",
	{ rules: CHATS },
	async (w) => {
		await twoChats(w);
		for (const title of ["alpha chat", "beta chat"]) {
			const row = projectRow(w, title);
			await row.hover();
			await row.getByRole("button", { name: "Archive", exact: true }).click();
			await expect(projectRow(w, title)).toHaveCount(0, { timeout: T });
		}
		// Let the picture of this run reach the disk, then forget the count and the rows.
		const file = join(w.userData, "sidebar-snapshot.json");
		await expect
			.poll(
				() => {
					try {
						return JSON.parse(readFileSync(file, "utf8")).archivedCount;
					} catch {
						return undefined;
					}
				},
				{ timeout: T },
			)
			.toBe(2);
		await w.app.close();
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.archivedCount = undefined;
		saved.conversations = [];
		writeFileSync(file, JSON.stringify(saved));
		await launch(w);
		// Nothing is in Recents and nothing is remembered: only the archive can bring the section.
		await expect(
			section(w).getByRole("button", { name: "Show archived conversations" }),
		).toBeVisible({ timeout: T });
	},
);

// The notice after archiving names only what is still archived: a conversation restored from the
// archived list leaves it, the count follows, and Undo restores only what is left.
flow(
	"restoring a conversation takes it out of the archive notice",
	{ rules: CHATS },
	async (w) => {
		await twoChats(w);
		const notice = (text) => w.page.getByText(text).first();
		const archiveRow = async (title) => {
			const row = projectRow(w, title);
			await row.hover();
			await row.getByRole("button", { name: "Archive", exact: true }).click();
			await expect(projectRow(w, title)).toHaveCount(0, { timeout: T });
		};
		await archiveRow("alpha chat");
		await expect(notice(/^Conversation archived\./)).toBeVisible({ timeout: T });
		await archiveRow("beta chat");
		await expect(notice(/^2 conversations archived\./)).toBeVisible({ timeout: T });

		await section(w).getByRole("button", { name: "Show archived conversations" }).click();
		await expect(archivedRow(w, "alpha chat")).toHaveCount(1, { timeout: T });
		await archivedRow(w, "alpha chat").hover();
		await archivedRow(w, "alpha chat").getByRole("button", { name: "Restore alpha chat" }).click();
		await expect(archivedRow(w, "alpha chat")).toHaveCount(0, { timeout: T });
		// One is back: the notice is about the one that is still archived.
		await expect(notice(/^Conversation archived\./)).toBeVisible({ timeout: T });
		await expect(w.page.getByText(/^2 conversations archived\./)).toHaveCount(0);

		// Undo restores what is still archived, and only that.
		await w.page.getByRole("button", { name: "Undo", exact: true }).click();
		await expect(archivedRow(w, "beta chat")).toHaveCount(0, { timeout: T });
		await expect(projectRow(w, "beta chat")).toHaveCount(1, { timeout: T });
		await expect(projectRow(w, "alpha chat")).toHaveCount(1);
		await expect(w.page.getByText(/conversations? archived\./)).toHaveCount(0, { timeout: T });
		await section(w).getByRole("button", { name: "Back to recents" }).click();

		// Archive again and restore it: nothing is left to undo, so the notice goes away, and the next
		// archive starts a count of one.
		await archiveRow("alpha chat");
		await expect(notice(/^Conversation archived\./)).toBeVisible({ timeout: T });
		await section(w).getByRole("button", { name: "Show archived conversations" }).click();
		await archivedRow(w, "alpha chat").hover();
		await archivedRow(w, "alpha chat").getByRole("button", { name: "Restore alpha chat" }).click();
		await expect(w.page.getByText(/conversations? archived\./)).toHaveCount(0, { timeout: T });
		await section(w).getByRole("button", { name: "Back to recents" }).click();
		await archiveRow("alpha chat");
		await expect(notice(/^Conversation archived\./)).toBeVisible({ timeout: T });
		await expect(w.page.getByText(/^[0-9]+ conversations archived\./)).toHaveCount(0);
	},
);

// A note under the Recents heading starts where the row titles start, and the project menu's
// "Archived conversations" lands on the list like the palette does.
flow(
	"the notes in the archive list line up with the row titles and the project menu focuses the list",
	{ rules: CHATS },
	async (w) => {
		await twoChats(w);
		const row = projectRow(w, "alpha chat");
		await row.hover();
		await row.getByRole("button", { name: "Archive", exact: true }).click();
		await expect(heading(w)).toHaveText("Recents", { timeout: T });
		await expect(section(w).getByText("No recent conversations.")).toBeVisible({ timeout: T });
		const contentLeft = (selector) =>
			w.page.evaluate((sel) => {
				const el = document.querySelector(sel);
				return el
					? el.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(el).paddingLeft)
					: null;
			}, selector);
		const noteLeft = await contentLeft(".sidebar-recents-body .sidebar-empty-note");

		// The project menu switches the view and puts focus on the list.
		const project = w.page.locator(".sidebar-project-heading").first();
		await project.hover();
		await project.getByRole("button", { name: /^Actions for / }).click();
		await w.page.getByRole("menuitem", { name: "Archived conversations" }).click();
		await expect(heading(w)).toHaveText("Archived", { timeout: T });
		await expect(archivedRow(w, "alpha chat")).toHaveCount(1, { timeout: T });
		await expect(w.page.locator("[data-archive-list]")).toBeFocused();

		const titleLeft = await w.page.evaluate(() =>
			document.querySelector("li[data-archived-row] .conversation-row-title")?.getBoundingClientRect().left,
		);
		assert.ok(noteLeft !== null && titleLeft !== undefined, "the note and a title were measured");
		assert.ok(
			Math.abs(noteLeft - titleLeft) <= 1,
			`the note starts at ${noteLeft} and the row title at ${titleLeft}`,
		);
		// The same holds for the empty archived list.
		await archivedRow(w, "alpha chat").hover();
		await archivedRow(w, "alpha chat").getByRole("button", { name: "Restore alpha chat" }).click();
		await expect(section(w).getByText("Nothing is archived.")).toBeVisible({ timeout: T });
		const emptyLeft = await contentLeft(".sidebar-recents-body .sidebar-empty-note");
		assert.ok(
			emptyLeft !== null && Math.abs(emptyLeft - titleLeft) <= 1,
			`the empty note starts at ${emptyLeft}, the row title at ${titleLeft}`,
		);
	},
);

const composer = (w) => w.page.getByRole("textbox", { name: "Message Namzu" });
const localDraft = "Çalışma taslağı 📝 東京";
const noteFile = "notlar.txt";

for (const restart of [false, true]) {
	flow(
		restart ? "Restore after restart recovers the draft and file" : "Undo recovers the draft and file",
		{ rules: CHATS, env: { NAMZU_NETWORK: "off" } },
		async (w) => {
			await openProject(w);
			await chat(w, "alpha chat", "Reply alpha.");
			await composer(w).fill(localDraft);
			const path = join(w.root, noteFile);
			writeFileSync(path, "unsent notes");
			await w.app.evaluate((_electron, file) => {
				globalThis.__e2eDialog.open = [file];
			}, path);
			await w.page.getByRole("button", { name: "Add", exact: true }).click();
			await w.page.getByRole("menuitem", { name: /Add files or photos/ }).click();
			await expect(w.page.getByText(noteFile, { exact: true })).toBeVisible();
			await projectRow(w, "alpha chat").hover();
			await projectRow(w, "alpha chat").getByRole("button", { name: "Archive", exact: true }).click();
			await expect(projectRow(w, "alpha chat")).toHaveCount(0, { timeout: T });

			if (restart) {
				await w.app.close();
				await launch(w);
				await section(w).getByRole("button", { name: "Show archived conversations" }).click({ timeout: T });
				const archived = archivedRow(w, "alpha chat");
				await archived.hover();
				await archived.getByRole("button", { name: "Restore alpha chat" }).click();
				await section(w).getByRole("button", { name: "Back to recents" }).click();
			} else {
				await w.page.getByRole("button", { name: "Undo", exact: true }).click();
			}
			await projectRow(w, "alpha chat").getByRole("button", { name: "alpha chat", exact: true }).click({ timeout: T });
			await expect(composer(w)).toHaveValue(localDraft, { timeout: T });
			await expect(w.page.getByText(noteFile, { exact: true })).toBeVisible();
		},
	);
}

flow(
	"an idle sweep leaves pinned, open and draft-bearing conversations alone",
	{
		rules: ["alpha", "beta", "draft", "idle"].map((word) => ({
			match: new RegExp(word),
			steps: [{ text: `Reply to ${word}.` }],
		})),
		env: {
			NAMZU_NETWORK: "off",
			NAMZU_E2E_CLOCK_PRELOAD: fileURLToPath(new URL("./engine-clock.cjs", import.meta.url)),
			NAMZU_E2E_CLOCK_AT: "2026-11-01T12:00:00Z",
		},
	},
	async (w) => {
		await openProject(w);
		for (const word of ["alpha", "idle", "draft", "beta"]) {
			if (word !== "alpha")
				await w.page.getByRole("button", { name: "New conversation tab" }).click();
			await chat(w, `${word} chat`, `Reply to ${word}.`);
			if (word === "alpha") {
				await projectRow(w, "alpha chat").click({ button: "right" });
				await w.page.getByRole("menuitem", { name: "Pin", exact: true }).click();
			}
			if (word === "draft") await composer(w).fill(localDraft);
		}
		for (const word of ["alpha", "idle", "draft"]) {
			// The strip clips with four tabs, so each is made active from its sidebar row first.
			await projectRow(w, `${word} chat`).getByRole("button", { name: `${word} chat`, exact: true }).click();
			await expect(w.page.locator('.conversation-tab[data-active="true"]')).toContainText(`${word} chat`);
			await w.page.keyboard.press("Control+w");
			await expect(w.page.locator(".conversation-tab", { hasText: `${word} chat` })).toHaveCount(0);
		}
		await expect(w.page.locator(".conversation-tab", { hasText: "beta chat" })).toBeVisible();
		await w.app.close();
		writeFileSync(join(w.home, "config.yaml"), "archiveInactive: 1d\n");
		w.env = { ...w.env, NAMZU_E2E_CLOCK_AT: "2026-11-04T12:00:00Z" };
		await launch(w);
		// The idle conversation leaves the sidebar; the three the sweep must spare stay listed.
		for (const word of ["alpha", "beta", "draft"])
			await expect(w.page.locator("li[data-thread-item]", { hasText: `${word} chat` }).first()).toBeVisible();
		await expect(projectRow(w, "idle chat")).toHaveCount(0, { timeout: T });
		const projects = join(w.home, "projects");
		const logs = readdirSync(projects).flatMap((dir) =>
			readdirSync(join(projects, dir))
				.filter((name) => name.endsWith(".jsonl"))
				.map((name) => readFileSync(join(projects, dir, name), "utf8")),
		);
		const archived = logs.filter((log) => log.includes('"archived":true'));
		assert.equal(archived.length, 1, "exactly one conversation was archived");
		assert.match(archived[0], /idle chat/);
	},
);
