// What a window draws when main's events reach it badly: one lost, all lost until a reconnect, and a
// read that is answered before events main sent earlier. The delivery is controlled from the main
// process (the window's own send), so no clock decides the outcome. Real Electron, real CLI host,
// scripted model.
// Run: pnpm --filter @namzu/desktop build && cd packages/desktop && xvfb-run -a node --test e2e/transcript-delivery.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

const T = 90000;

const rules = [
	// Anchored: the host's recorded-context message quotes earlier prompts, and a loose match would claim it.
	{ match: /^Please answer second$/, steps: [{ text: "Second reply text, also long enough to arrive as several chunks." }] },
	{ match: /^Please answer first$/, steps: [{ text: "First reply text, long enough to arrive as several chunks of one answer." }] },
];

function flow(name, body) {
	test(name, { timeout: 240000 }, async () => {
		const world = await createWorld({ answerHistory: true, tabs: "hidden", rules });
		let failed = true;
		try {
			await launch(world);
			await openProject(world);
			await installWire(world);
			await body(world);
			assert.deepEqual(world.faults ?? [], [], "the renderer raised no uncaught errors");
			failed = false;
		} finally {
			await dispose(world, { failed });
		}
	});
}

/** Puts main's event delivery to the window under the test's control. */
async function installWire(w) {
	await w.app.evaluate(({ BrowserWindow }) => {
		const wire = {
			// "pass" delivers, "hold" keeps for release(), "drop" discards.
			mode: "pass",
			dropNextUpdate: false,
			held: [],
			dropped: [],
			delivered: [],
			raw: [],
		};
		globalThis.__e2eWire = wire;
		for (const win of BrowserWindow.getAllWindows()) {
			const contents = win.webContents;
			const original = contents.send.bind(contents);
			wire.raw.push(original);
			contents.send = (channel, ...args) => {
				if (channel !== "namzu:event") return original(channel, ...args);
				const event = args[0] ?? {};
				if (wire.dropNextUpdate && event.kind === "update") {
					wire.dropNextUpdate = false;
					wire.dropped.push(event.kind);
					return;
				}
				if (wire.mode === "hold") return void wire.held.push([channel, ...args]);
				if (wire.mode === "drop") return void wire.dropped.push(event.kind + (event.running === false ? ":stopped" : ""));
				wire.delivered.push(event.kind);
				return original(channel, ...args);
			};
		}
	});
}

const wire = (w, read) => w.app.evaluate((_e, source) => new Function("wire", `return (${source})(wire)`)(globalThis.__e2eWire), read.toString());

const setMode = (w, mode) =>
	w.app.evaluate((_e, value) => {
		globalThis.__e2eWire.mode = value;
	}, mode);

/** The window sees main's own connection notice for its project, which is what a reconnect sends. */
async function announceConnection(w) {
	const project = await w.page.evaluate(async () => (await window.namzu.projects())[0]);
	await w.app.evaluate(({ BrowserWindow }, view) => {
		const [original] = globalThis.__e2eWire.raw;
		const win = BrowserWindow.getAllWindows()[0];
		void win;
		original("namzu:event", { kind: "connection", project: view });
	}, project);
}

const transcriptText = (w) => w.page.evaluate(() => document.querySelector(".transcript")?.innerText ?? "");

flow("an event that never reaches the window is restored from main when the next one shows the gap", async (w) => {
	await w.app.evaluate(() => {
		globalThis.__e2eWire.dropNextUpdate = true;
	});
	await send(w, "Please answer first");
	await expect(w.page.getByText("First reply text, long enough to arrive as several chunks of one answer.")).toHaveCount(1, { timeout: T });
	assert.deepEqual(await wire(w, (x) => x.dropped), ["update"], "exactly one update was withheld from the window");
	await expect(w.page.getByRole("button", { name: "Stop reply" })).toHaveCount(0, { timeout: T });
});

flow("a reconnect reads the open conversation again, so what main holds is what the window shows", async (w) => {
	await setMode(w, "drop");
	await send(w, "Please answer first");
	// Main finished the reply while the window heard nothing.
	await expect.poll(() => wire(w, (x) => x.dropped.includes("state:stopped")), { timeout: T }).toBe(true);
	assert.equal(
		await w.page.getByText("First reply text, long enough to arrive as several chunks of one answer.").count(),
		0,
		"the window has not drawn the reply it never heard",
	);
	await setMode(w, "pass");
	await announceConnection(w);
	await expect(w.page.getByText("First reply text, long enough to arrive as several chunks of one answer.")).toHaveCount(1, { timeout: T });
	await expect(w.page.getByRole("button", { name: "Stop reply" })).toHaveCount(0, { timeout: T });
});

flow(
	"a read answered before events main sent after its snapshot does not reorder or repeat the transcript",
	async (w) => {
		// The window hears nothing of the first turn, so only a read of main can bring it up to date.
		await setMode(w, "drop");
		await send(w, "Please answer first");
		await expect
			.poll(() => wire(w, (x) => x.dropped.includes("state:stopped")), {
				timeout: T,
			})
			.toBe(true);
		// The window now hears the second turn: its first event shows a gap, so the window reads main.
		// That read is answered with a snapshot taken when it arrives, but the answer itself is kept back
		// until the test lets it go; everything main emits after the snapshot is held on the wire.
		await w.app.evaluate(({ ipcMain }) => {
			const channel = "namzu:openConversation";
			const original = ipcMain._invokeHandlers.get(channel);
			const wire = globalThis.__e2eWire;
			let stale = null;
			ipcMain._invokeHandlers.set(channel, async (...args) => {
				// Every later read in this flow gets the same stale snapshot, so no re-read can heal the
				// order: only the events the window held (and applied in order) can bring it up to date.
				if (stale) return structuredClone(stale);
				const answer = await original(...args);
				stale = structuredClone(answer);
				wire.mode = "hold";
				wire.snapshotRevision = answer?.thread?.revision ?? null;
				const gate = new Promise((resolve) => {
					// The events main sent after the snapshot go out first, then the reply is sent: on one
					// connection they arrive in that order, so the window holds events above a revision it
					// has not been given yet.
					wire.releaseAnswer = () => {
						wire.mode = "pass";
						const [send] = wire.raw;
						for (const held of wire.held.splice(0)) send(...held);
						wire.released = true;
						resolve();
					};
				});
				wire.snapshotTaken = true;
				await gate;
				return answer;
			});
		});
		await setMode(w, "pass");
		await send(w, "Please answer second");
		await expect
			.poll(() => wire(w, (x) => x.snapshotTaken === true), { timeout: T })
			.toBe(true);
		await expect
			.poll(
				() =>
					wire(w, (x) =>
						x.held.some(
							([, event]) => event.kind === "state" && event.running === false,
						),
					),
				{ timeout: T },
			)
			.toBe(true);
		const lowest = await wire(w, (x) =>
			Math.min(
				...x.held.map(
					([, event]) => event.revision ?? Number.POSITIVE_INFINITY,
				),
			),
		);
		const snapshotRevision = await wire(w, (x) => x.snapshotRevision);
		assert.ok(
			Number.isFinite(snapshotRevision) && lowest > snapshotRevision,
			`every held event is above the snapshot (${lowest} > ${snapshotRevision})`,
		);
		assert.equal(
			await w.page.getByText("Second reply text").count(),
			0,
			"the window has not drawn what came after the snapshot",
		);
		// Now the held events go out first and the reply follows them.
		await w.app.evaluate(() => globalThis.__e2eWire.releaseAnswer());
		await expect
			.poll(() => wire(w, (x) => x.released === true), { timeout: T })
			.toBe(true);
		await expect(
			w.page.getByText(
				"Second reply text, also long enough to arrive as several chunks.",
			),
		).toHaveCount(1, { timeout: T });
		await expect(
			w.page.getByText(
				"First reply text, long enough to arrive as several chunks of one answer.",
			),
		).toHaveCount(1);
		await expect(
			w.page.getByRole("button", { name: "Stop reply" }),
		).toHaveCount(0, { timeout: T });
		const text = await transcriptText(w);
		const order = [
			"Please answer first",
			"First reply text",
			"Please answer second",
			"Second reply text",
		].map((part) => text.indexOf(part));
		assert.ok(
			order.every((at) => at >= 0),
			`every row is drawn: ${JSON.stringify(order)}`,
		);
		assert.deepEqual(
			[...order].sort((a, b) => a - b),
			order,
			"the rows keep the order main sent them in",
		);
		for (const part of ["Please answer first", "First reply text", "Please answer second", "Second reply text"])
			assert.equal(text.split(part).length - 1, 1, `${part} is drawn once`);
	},
);
