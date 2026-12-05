import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
	createWorld,
	dispose,
	expect,
	launch,
	openProject,
	send,
} from "./harness.mjs";

const png =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const server = `import { createInterface } from "node:readline";
const tools = [{ name: "pictures", description: "Returns fixture pictures",
	inputSchema: { type: "object", properties: { group: { type: "number" } } },
	annotations: { readOnlyHint: true } }];
for await (const line of createInterface({ input: process.stdin })) {
	const { id, method, params } = JSON.parse(line);
	if (id === undefined) continue;
	const result = method === "initialize" ? {
		protocolVersion: params.protocolVersion, capabilities: { tools: {} },
		serverInfo: { name: "fixture", version: "1.0.0" },
	} : method === "tools/list" ? { tools } : method === "tools/call" ? {
		content: Array.from({ length: 4 }, () => ({ type: "image", mimeType: "image/png", data: "${png}" })),
	} : {};
	console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
`;

async function openWork(world) {
	const trigger = world.page
		.locator(".turn-activity > .activity-trigger")
		.last();
	await expect(trigger).toBeVisible();
	if ((await trigger.getAttribute("aria-expanded")) === "false")
		await trigger.click();
}

test(
	"opens a file from a completed search result",
	{ timeout: 120000 },
	async () => {
		const world = await createWorld({
			answerHistory: true,
			env: { NAMZU_NETWORK: "off" },
			files: { "search-target.txt": "Header\nlane-match marker\n" },
			rules: [
				{
					match: /search fixture/,
					steps: [
						{
							tool: "grep",
							args: {
								pattern: "lane-match",
								include: "search-target.txt",
								output_mode: "content",
							},
						},
						{ text: "Search fixture done." },
					],
				},
			],
		});
		let failed = true;
		try {
			await launch(world);
			await openProject(world);
			await send(world, "search fixture");
			await expect(world.page.getByText("Search fixture done.")).toBeVisible({
				timeout: 60000,
			});
			await openWork(world);
			const row = world.page
				.locator(".tool-kind-search")
				.filter({ hasText: "1 match in 1 file" });
			await row.getByRole("button", { expanded: false }).click();
			await row.getByRole("button", { name: "search-target.txt:2" }).click();
			await expect(
				world.page.getByRole("tab", { name: /search-target.txt/ }),
			).toBeVisible();
			failed = false;
		} finally {
			await dispose(world, { failed });
		}
	},
);

test(
	"loads visible tool images, retries a refused read, and opens the picture",
	{ timeout: 180000 },
	async () => {
		const world = await createWorld({
			answerHistory: true,
			env: { NAMZU_NETWORK: "off" },
			files: {
				"fixture-images.mjs": server,
			},
			rules: [
				{
					match: /image fixture/,
					steps: [
						{
							tool: "search_tools",
							args: { query: "select:mcp__fixture__pictures" },
						},
						...Array.from({ length: 5 }, (_, group) => ({
							tool: "mcp__fixture__pictures",
							args: { group },
						})),
						{ text: "Image fixture done." },
					],
				},
			],
		});
		writeFileSync(
			join(world.home, "config.yaml"),
			`permissions:\n  allowBypassMode: true\nmcpServers:\n  fixture:\n    command: ${JSON.stringify(process.execPath)}\n    args: [${JSON.stringify(join(world.project, "fixture-images.mjs"))}]\n`,
		);
		let failed = true;
		try {
			await launch(world);
			await openProject(world);
			await world.app.evaluate(({ ipcMain }) => {
				const channel = "namzu:readToolImage";
				const original = ipcMain._invokeHandlers.get(channel);
				if (!original) throw new Error("Missing tool image handler");
				ipcMain.removeHandler(channel);
				globalThis.toolImageReads = 0;
				globalThis.refuseToolImages = true;
				ipcMain.handle(channel, (event, ...args) => {
					globalThis.toolImageReads++;
					if (globalThis.refuseToolImages)
						throw new Error("Fixture refused the read");
					return original(event, ...args);
				});
			});
			await world.page.getByRole("button", { name: /^Permissions/ }).click();
			await world.page
				.getByRole("menuitemradio", { name: /Full access/ })
				.click();
			await world.page
				.getByRole("alertdialog")
				.getByRole("button", { name: "Enable full access" })
				.click();
			await send(world, "image fixture");
			await expect(world.page.getByText("Image fixture done.")).toBeVisible({
				timeout: 60000,
			});
			await openWork(world);
			const attachments = world.page.locator(".tool-image-attachment");
			await expect(attachments).toHaveCount(20);
			const retries = world.page.getByRole("button", {
				name: "Retry image",
				exact: true,
			});
			const retry = retries.first();
			await expect(retry).toBeVisible();
			// Pictures below the viewport wait until they scroll into view.
			const waiting = await world.page
				.locator(".tool-image-attachment output", { hasText: "Loading image" })
				.count();
			assert.ok(waiting > 0 && waiting < 20, `${waiting} of 20 images waiting`);
			const failedThumbnail = attachments.filter({ has: retries }).first();
			const location = await failedThumbnail.evaluate((node) =>
				[...document.querySelectorAll(".tool-image-attachment")].indexOf(node),
			);
			await world.app.evaluate(() => {
				globalThis.refuseToolImages = false;
			});
			await retry.click();
			const thumb = attachments.nth(location).getByTestId("tool-image-thumb");
			await expect(thumb).toBeVisible();
			await thumb.click();
			const image = world.page.getByTestId("tool-image-large").getByRole("img");
			await expect
				.poll(() => image.evaluate((node) => node.naturalWidth))
				.toBeGreaterThan(0);
			await world.page.getByRole("button", { name: "Copy image", exact: true }).click();
		await expect.poll(() => world.page.evaluate(async () => (await navigator.clipboard.read()).some((item) => item.types.includes("image/png")))).toBe(true);
		await world.page.keyboard.press("Escape");
			for (const attachment of await attachments.all())
				await attachment.scrollIntoViewIfNeeded();
			for (let left = await retries.count(); left > 0; left--)
				await retries.first().click();
			await expect(world.page.getByTestId("tool-image-thumb")).toHaveCount(20);
			failed = false;
		} finally {
			await dispose(world, { failed });
		}
	},
);
