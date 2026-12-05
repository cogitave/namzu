import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, send } from "./harness.mjs";

async function startToolServer() {
	let origin;
	const token = "fixture-access-token";
	const server = createServer(async (request, response) => {
		let body = "";
		for await (const chunk of request) body += chunk;
		const path = new URL(request.url, origin).pathname;
		const json = (status, value, headers = {}) =>
			response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
		switch (path) {
			case "/.well-known/oauth-protected-resource/mcp":
				return json(200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
			case "/.well-known/oauth-authorization-server":
				return json(200, {
					issuer: origin,
					authorization_endpoint: `${origin}/authorize`,
					token_endpoint: `${origin}/token`,
					registration_endpoint: `${origin}/register`,
					response_types_supported: ["code"],
					grant_types_supported: ["authorization_code"],
					code_challenge_methods_supported: ["S256"],
				});
			case "/register":
				return json(201, { ...JSON.parse(body), client_id: "fixture-client", token_endpoint_auth_method: "none" });
			case "/token": {
				const form = new URLSearchParams(body);
				if (form.get("code") !== "fixture-code" || !form.get("code_verifier"))
					return json(400, { error: "invalid_grant" });
				return json(200, { access_token: token, token_type: "Bearer" });
			}
			case "/mcp": {
				if (request.method !== "POST") return response.writeHead(405).end();
				if (request.headers.authorization !== `Bearer ${token}`)
					return json(401, {}, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` });
				const { id, method } = JSON.parse(body);
				const reply = (result) => json(200, { jsonrpc: "2.0", id, result });
				if (method === "initialize") return reply({
					protocolVersion: "2025-06-18", capabilities: { tools: {} },
					serverInfo: { name: "calendar-fixture", version: "1.0.0" },
				});
				if (method === "tools/list") return reply({ tools: [{
					name: "agenda", description: "Read the agenda",
					inputSchema: { type: "object", properties: {} },
					annotations: { readOnlyHint: true },
				}] });
				if (method === "notifications/initialized") return response.writeHead(202).end();
				return json(200, { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
			}
			default:
				return response.writeHead(404).end();
		}
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	origin = `http://127.0.0.1:${server.address().port}`;
	return {
		endpoint: `${origin}/mcp`, token,
		close: () => new Promise((resolve) => {
			server.close(resolve);
			server.closeAllConnections();
		}),
	};
}

test("authorizes a tool server from Settings and offers its tool on the next send", { timeout: 120_000 }, async () => {
	const server = await startToolServer();
	let world;
	let failed = true;
	try {
		world = await createWorld({
			answerHistory: true,
			seed: (w) => writeFileSync(join(w.home, "config.yaml"), `network: { enabled: false }\nmcpServers:\n  calendar:\n    url: ${server.endpoint}\n    alwaysLoad: true\n`),
			rules: [{ match: /check agenda/i, steps: [{ text: "Calendar is ready." }] }],
		});
		await launch(world);
		await world.app.evaluate(({ shell }) => {
			globalThis.toolSignInUrl = undefined;
			shell.openExternal = async (url) => { globalThis.toolSignInUrl = url; };
		});
		await openProject(world);
		await send(world, "Check agenda before sign-in");
		const page = world.page;
		await page.getByRole("button", { name: "Details", exact: true }).click();
		await expect(page.getByText(/The connected tool .*calendar.* isn’t available/).first()).toBeVisible();
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		await page.getByRole("navigation", { name: "Settings sections" })
			.getByRole("button", { name: "Tools", exact: true }).click();
		const row = page.getByRole("list", { name: "Tool server list" }).getByRole("listitem").filter({ hasText: "calendar" });
		await expect(row.getByText("Needs authorization", { exact: true })).toBeVisible();
		await expect(row.getByRole("button", { name: "Test", exact: true })).toBeVisible();
		await expect(row.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
		await row.getByRole("button", { name: "Sign in", exact: true }).click();
		await expect(row.getByRole("button", { name: "Cancel sign-in" })).toBeVisible();
		const authorization = new URL(await world.app.evaluate(() => globalThis.toolSignInUrl));
		const callback = new URL(authorization.searchParams.get("redirect_uri"));
		callback.searchParams.set("code", "fixture-code");
		callback.searchParams.set("state", authorization.searchParams.get("state"));
		assert.equal((await fetch(callback)).status, 200);
		await expect(row.getByText("Connected", { exact: true })).toBeVisible();
		await expect(row.getByRole("button", { name: "Sign out" })).toBeVisible();
		const content = await row.textContent();
		assert.ok(!content.includes(server.token));
		assert.ok(!content.includes(authorization.search));
		await page.getByRole("button", { name: "Close settings" }).click();
		await send(world, "Check agenda after sign-in");
		await expect(page.getByText("Calendar is ready.", { exact: true })).toBeVisible();
		// The server's tool is offered to the model by name (loaded on demand); before sign-in the first message never reached the model at all.
		assert.equal(world.model.requests.length, 1);
		assert.ok(JSON.stringify(world.model.requests[0]).includes("mcp__calendar__agenda"));
		assert.deepEqual(world.faults, []);
		failed = false;
	} finally {
		try {
			if (world) await dispose(world, { failed });
		} finally {
			await server.close();
		}
	}
});
