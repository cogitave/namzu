// Voice input end to end in real Electron: Chromium's fake capture device plays a recorded Turkish
// command into the microphone, and the flow checks that the composer's microphone, the one-time
// agreement, the listening engine and the send path turn it into a normal message that the scripted
// model answers. Screenshots land in research/voice-input-20261016/ and are looked at, not asserted.
//
// Opt-in, because it needs the ~1 GB of listening models already on disk:
//   NAMZU_LOCAL_LISTENING_MODELS  a folder holding the four pinned model files (symlinks are fine)
//   NAMZU_LOCAL_LISTENING_WAVS    a folder holding cmd02.wav (16 kHz mono PCM, "Bugünkü toplantılarımı listele.")
// Run: pnpm --filter @namzu/desktop build && xvfb-run -a node --test e2e/ux-voice-input.test.mjs
import assert from "node:assert/strict";
import { linkSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, picture, repoRoot, send } from "./harness.mjs";
import { LISTENING_ASSETS, LISTENING_MODEL_REVISION } from "../dist/main/local-listening-assets.js";

const T = 90000;
const SHOTS = resolve(repoRoot, "research/voice-input-20261016");
const models = process.env.NAMZU_LOCAL_LISTENING_MODELS;
const wavs = process.env.NAMZU_LOCAL_LISTENING_WAVS;

/** The installed state the engine expects, made of hard links so nothing is copied or downloaded. */
function seedListening(userData) {
	const directory = join(userData, "local-listening");
	const target = join(directory, "models");
	mkdirSync(target, { recursive: true });
	let diskBytes = 0;
	for (const asset of LISTENING_ASSETS) {
		const source = realpathSync(join(models, asset.name));
		linkSync(source, join(target, asset.name));
		diskBytes += statSync(source).size;
	}
	writeFileSync(
		join(directory, "installation.json"),
		JSON.stringify({
			v: 1,
			modelRevision: LISTENING_MODEL_REVISION,
			diskBytes,
			installedAt: new Date().toISOString(),
			files: LISTENING_ASSETS.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })),
		}),
	);
}

async function setAppearance(w, value) {
	await w.page.evaluate((next) => {
		localStorage.setItem("namzu.appearance", next);
		window.dispatchEvent(new StorageEvent("storage", { key: "namzu.appearance", newValue: next }));
	}, value);
	await expect(w.page.locator("html")).toHaveClass(value === "dark" ? /dark/ : /^(?!.*dark)/);
}

async function shot(w, name) {
	mkdirSync(SHOTS, { recursive: true });
	await picture(w.page, { path: join(SHOTS, `${name}.png`) });
}

test(
	"a spoken Turkish command becomes a message the model answers",
	{ timeout: 240000, skip: !models || !wavs ? "set NAMZU_LOCAL_LISTENING_MODELS and NAMZU_LOCAL_LISTENING_WAVS" : false },
	async () => {
		const w = await createWorld({
			rules: [
				{ match: /merhaba/i, steps: [{ text: "Merhaba, buradayım." }] },
				{ match: /toplant/i, steps: [{ text: "Bugün takviminde toplantı yok." }] },
			],
			// Chromium plays the file once into the default microphone, then silence.
			electronArgs: [
				"--use-fake-device-for-media-stream",
				`--use-file-for-fake-audio-capture=${join(wavs, "cmd02.wav")}%noloop`,
			],
			seed: (world) => seedListening(world.userData),
		});
		let failed = true;
		try {
			await launch(w);
			await openProject(w);
			// The microphone works in a conversation that exists, so a first typed message makes one.
			await send(w, "merhaba");
			await expect(w.page.getByText("Merhaba, buradayım.")).toBeVisible({ timeout: T });

			const mic = w.page.getByRole("button", { name: "Turn on voice input", exact: true });
			await expect(mic).toBeVisible({ timeout: T });
			await shot(w, "1-mic-off");
			await mic.click();

			const consent = w.page.getByRole("region", { name: "Turn on voice input?" });
			await expect(consent).toBeVisible({ timeout: T });
			await shot(w, "2-consent");
			await consent.getByRole("button", { name: "Turn on voice input", exact: true }).click();

			await expect(w.page.locator(".voice-listening")).toBeVisible({ timeout: T });
			await shot(w, "3-listening");

			// The recorded command arrives as the person's message and the scripted model answers it.
			await expect(w.page.getByText(/toplantılarımı listele/i).first()).toBeVisible({ timeout: T });
			await expect(w.page.getByText("Bugün takviminde toplantı yok.")).toBeVisible({ timeout: T });
			await shot(w, "4-sent-and-answered");

			await setAppearance(w, "light");
			await shot(w, "4-sent-and-answered-light");
			await setAppearance(w, "dark");

			await w.page.getByRole("button", { name: "Turn off voice input", exact: true }).click();
			await expect(w.page.locator(".voice-listening")).toBeHidden({ timeout: T });
			await shot(w, "5-mic-off-again");

			// The installed engine's card in Settings, Speech, in both themes.
			await w.page.getByRole("button", { name: "Settings", exact: true }).click();
			const sections = w.page.getByRole("navigation", { name: "Settings sections" });
			await expect(sections).toBeVisible({ timeout: T });
			await sections.getByRole("button", { name: "Speech", exact: true }).click();
			const card = w.page.getByRole("heading", { name: "Voice input", exact: true });
			await expect(card).toBeVisible({ timeout: T });
			await card.scrollIntoViewIfNeeded();
			await shot(w, "6-settings-dark");
			await setAppearance(w, "light");
			await shot(w, "6-settings-light");
			assert.deepEqual(w.faults, [], "the renderer raised no uncaught errors");
			failed = false;
		} finally {
			await dispose(w, { failed });
		}
	},
);

test(
	"saying “Dur.” stops a running reply and sends nothing",
	{
		timeout: 240000,
		skip: !models || !wavs ? "set NAMZU_LOCAL_LISTENING_MODELS and NAMZU_LOCAL_LISTENING_WAVS" : false,
	},
	async () => {
		const w = await createWorld({
			rules: [
				{ match: /merhaba/i, steps: [{ text: "Merhaba, buradayım." }] },
				{ match: /uzun/i, steps: [{ hold: "long", text: "Uzun iş bitti." }] },
			],
			// One second of silence, "Dur.", then silence: the reply is already running when it is heard.
			electronArgs: [
				"--use-fake-device-for-media-stream",
				`--use-file-for-fake-audio-capture=${join(wavs, "dur-padded.wav")}%noloop`,
			],
			seed: (world) => seedListening(world.userData),
		});
		let failed = true;
		try {
			await launch(w);
			await openProject(w);
			await send(w, "merhaba");
			await expect(w.page.getByText("Merhaba, buradayım.")).toBeVisible({ timeout: T });
			await send(w, "uzun bir iş yap");
			const stop = w.page.getByRole("button", { name: "Stop" }).first();
			await expect(stop).toBeVisible({ timeout: T });

			await w.page.getByRole("button", { name: "Turn on voice input", exact: true }).click();
			const consent = w.page.getByRole("region", { name: "Turn on voice input?" });
			await consent.getByRole("button", { name: "Turn on voice input", exact: true }).click();

			// The spoken stop ends the reply the way the Stop button does, and is not a message.
			await expect(stop).toBeHidden({ timeout: T });
			await shot(w, "7-stopped-by-voice");
			await expect(w.page.getByText("Uzun iş bitti.")).toHaveCount(0);
			const spoken = w.page.locator("[data-message-role='user']", { hasText: /^\s*dur\.?\s*$/i });
			await expect(spoken).toHaveCount(0);
			w.model.release("long");
			assert.deepEqual(w.faults, [], "the renderer raised no uncaught errors");
			failed = false;
		} finally {
			await dispose(w, { failed });
		}
	},
);

test(
	"while a tool approval waits on screen, speech is held, not sent, and approves nothing",
	{
		timeout: 240000,
		skip: !models || !wavs ? "set NAMZU_LOCAL_LISTENING_MODELS and NAMZU_LOCAL_LISTENING_WAVS" : false,
	},
	async () => {
		const w = await createWorld({
			rules: [
				{ match: /merhaba/i, steps: [{ text: "Merhaba, buradayım." }] },
				{
					match: /write the file/i,
					steps: [
						{ tool: "write", args: { path: "out.txt", content: "hello from the model\n" } },
						{ text: "Wrote out.txt." },
					],
				},
				{ match: /toplant/i, steps: [{ text: "Bu cevap hiç gelmemeli." }] },
			],
			electronArgs: [
				"--use-fake-device-for-media-stream",
				`--use-file-for-fake-audio-capture=${join(wavs, "cmd02.wav")}%noloop`,
			],
			seed: (world) => seedListening(world.userData),
		});
		let failed = true;
		try {
			await launch(w);
			await openProject(w);
			await send(w, "merhaba");
			await expect(w.page.getByText("Merhaba, buradayım.")).toBeVisible({ timeout: T });
			await send(w, "Please write the file");
			const card = w.page.getByRole("region", { name: "Permission to act" });
			await expect(card).toBeVisible({ timeout: T });

			await w.page.getByRole("button", { name: "Turn on voice input", exact: true }).click();
			const consent = w.page.getByRole("region", { name: "Turn on voice input?" });
			await consent.getByRole("button", { name: "Turn on voice input", exact: true }).click();

			// What was heard is shown back with the reason it was not sent; the question still waits.
			await expect(w.page.getByText(/A question is waiting on the screen/)).toBeVisible({ timeout: T });
			await expect(w.page.locator(".voice-notice q")).toContainText(/toplantılarımı listele/i);
			// The notice above the box: 48 high at least, its text 44 in, its dismiss button 28 square and 10 from the right edge.
			const notice = await w.page.evaluate(() => {
				const box = (el) => el.getBoundingClientRect();
				const n = document.querySelector(".voice-notice");
				const t = n.querySelector("span");
				const close = n.querySelector("button");
				const range = document.createRange();
				range.selectNodeContents(t);
				return { n: box(n), text: range.getBoundingClientRect(), close: box(close) };
			});
			assert.ok(notice.n.height >= 48, `the notice is at least 48 high (${notice.n.height})`);
			assert.equal(notice.text.left - notice.n.left, 1 + 44, "its text starts 44 in (inside the 1px edge)");
			assert.equal(notice.close.width, 28, "the dismiss button is 28 wide");
			assert.equal(notice.close.height, 28, "and 28 high");
			assert.equal(notice.n.right - notice.close.right, 1 + 10, "10 from the right edge");
			await shot(w, "8-held-while-approval-waits");
			await expect(card).toBeVisible();
			await expect(
				w.page.locator("[data-message-role='user']", { hasText: /toplantılarımı/i }),
			).toHaveCount(0);
			await expect(w.page.getByText("Bu cevap hiç gelmemeli.")).toHaveCount(0);
			await expect(w.page.getByText("Wrote out.txt.")).toHaveCount(0);
			assert.deepEqual(w.faults, [], "the renderer raised no uncaught errors");
			failed = false;
		} finally {
			await dispose(w, { failed });
		}
	},
);
