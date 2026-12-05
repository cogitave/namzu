import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject } from "./harness.mjs";

async function fakeSignIn() {
	let starts = 0;
	let approved;
	const claims = Buffer.from(JSON.stringify({
		"https://api.openai.com/auth": { ["chatgpt" + "_account_id"]: "test-account" },
	})).toString("base64url");
	const token = `header.${claims}.test-signature`;
	const server = createServer(async (request, response) => {
		response.setHeader("content-type", "application/json");
		switch (request.url) {
			case "/api/accounts/deviceauth/usercode":
				starts++;
				response.end(JSON.stringify({
					device_auth_id: String(starts), user_code: `TEST-${starts}`, interval: "0.05",
				}));
				break;
			case "/api/accounts/deviceauth/token": {
				let body = "";
				for await (const chunk of request) body += chunk;
				if (JSON.parse(body).device_auth_id === approved)
					response.end(JSON.stringify({ authorization_code: "authorized", code_verifier: "test-verifier" }));
				else response.writeHead(404).end("{}");
				break;
			}
			case "/oauth/token":
				response.end(JSON.stringify({ access_token: token }));
				break;
			default:
				response.writeHead(404).end("{}");
		}
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	return {
		url: `http://127.0.0.1:${server.address().port}`,
		token,
		approve: (id) => { approved = id; },
		close: () => new Promise((resolve) => {
			server.close(resolve);
			server.closeAllConnections();
		}),
	};
}

test("signs in from a fresh home, cancels and retries, then gets the first answer", { timeout: 180_000 }, async () => {
	const auth = await fakeSignIn();
	let world;
	let failed = true;
	try {
		world = await createWorld({
			noKey: true,
			noPrefs: true,
			env: { NAMZU_E2E_SIGNIN_URL: auth.url },
			seed: (w) => writeFileSync(join(w.home, "config.yaml"), "network:\n  enabled: false\n"),
			rules: [{ match: /hello account/i, steps: [{ text: "First answer after sign-in." }] }],
		});
		await launch(world);
		await world.app.evaluate(({ shell }) => {
			// Keep the operating system browser out of the flow and record the launch.
			globalThis.signInLinks = [];
			shell.openExternal = async (url) => { globalThis.signInLinks.push(url); };
		});
		await openProject(world);
		const page = world.page;
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		await page.getByRole("navigation", { name: "Settings sections" })
			.getByRole("button", { name: "Models", exact: true }).click();
		const row = page.locator(".models-row").filter({ hasText: /subscription/i });
		await expect(row.getByText("Not connected", { exact: true })).toBeVisible();
		await row.getByRole("button", { name: /^Sign in to / }).click();
		await expect(row.getByText("Enter this code in your browser.")).toBeVisible();
		await expect(row.getByText("TEST-1", { exact: true })).toBeVisible();
		await expect(row.getByRole("button", { name: "Copy sign-in code" })).toBeEnabled();
		await expect(row.getByText(/^Expires in \d+s$/)).toBeVisible();
		assert.equal((await world.app.evaluate(() => globalThis.signInLinks)).length, 1);
		await row.getByRole("button", { name: "Cancel", exact: true }).click();
		await expect(row.getByText("Sign-in was cancelled.")).toBeVisible();
		await expect(row.getByText("TEST-1", { exact: true })).toHaveCount(0);
		assert.equal(existsSync(join(world.home, "credentials.json")), false);

		await row.getByRole("button", { name: /^Retry sign-in for / }).click();
		await expect(row.getByText("TEST-2", { exact: true })).toBeVisible();
		auth.approve("2");
		await expect(row.getByText("Connected via sign-in", { exact: true })).toBeVisible();
		assert.ok(readFileSync(join(world.home, "credentials.json"), "utf8").includes(auth.token));
		assert.ok(!(await page.content()).includes(auth.token));
		await page.getByRole("button", { name: "Close settings" }).click();
		await page.getByRole("button", { name: "New conversation", exact: true }).first().click();
		await page.getByRole("textbox", { name: "Message Namzu" }).fill("hello account");
		await page.getByRole("button", { name: "Send message" }).click();
		await expect(page.getByText("First answer after sign-in.", { exact: true })).toBeVisible();
		assert.equal(world.model.requests[0]?.route, "responses");
		assert.deepEqual(world.faults, []);
		failed = false;
	} finally {
		try {
			if (world) await dispose(world, { failed });
		} finally {
			await auth.close();
		}
	}
});
