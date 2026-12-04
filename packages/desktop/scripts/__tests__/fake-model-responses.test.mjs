// The e2e fake model answers the Responses route as well as Chat Completions, and a request that
// arrives on either route is logged in the same chat shape.
import assert from "node:assert/strict";
import { test } from "node:test";
import { startFakeModel } from "../../e2e/fake-model.mjs";

const rules = [{ match: /hello/, steps: [{ tool: "Read", args: { path: "a" } }, { text: "done" }] }];

async function events(url, body) {
	const res = await fetch(`${url}/v1/responses`, { method: "POST", body: JSON.stringify({ model: "gpt-6", stream: true, ...body }) });
	return (await res.text())
		.split("\n\n")
		.filter((b) => b.includes("data: "))
		.map((b) => JSON.parse(b.slice(b.indexOf("data: ") + 6)));
}

test("a Responses request is matched like a chat one and answered with Responses events", async () => {
	const api = await startFakeModel(rules);
	try {
		const first = await events(api.url, {
			instructions: "be brief",
			input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] }],
		});
		const added = first.find((e) => e.type === "response.output_item.added");
		assert.equal(added.item.type, "function_call");
		assert.equal(added.item.name, "Read");
		const completed = first.at(-1);
		assert.equal(completed.type, "response.completed");
		assert.equal(completed.response.usage.total_tokens, 15);

		const callId = completed.response.output[0].call_id;
		const second = await events(api.url, {
			input: [
				{ type: "message", role: "user", content: "hello" },
				{ type: "function_call", call_id: callId, name: "Read", arguments: "{}" },
				{ type: "function_call_output", call_id: callId, output: "ok" },
			],
		});
		assert.equal(second.find((e) => e.type === "response.output_text.delta").delta, "done");
		assert.deepEqual(api.requests.map((r) => r.route), ["responses", "responses"]);
		assert.deepEqual(api.requests[0].messages.map((m) => m.role), ["system", "user"]);
		assert.deepEqual(api.requests[1].messages.map((m) => m.role), ["user", "assistant", "tool"]);
	} finally {
		await api.close();
	}
});
