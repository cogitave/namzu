// Loaded by cli-entry.mjs before the real CLI. Sends the chat-completions
// driver's requests to the scripted local model server and refuses any other
// non-loopback host. Test-only: nothing in the product reads NAMZU_E2E_MODEL_URL.
const target = process.env.NAMZU_E2E_MODEL_URL;
const messagesTarget = process.env.NAMZU_E2E_MESSAGES_URL;
// The plan's image requests go to a scripted images server when a flow starts one.
const imagesTarget = process.env.NAMZU_E2E_IMAGES_URL;
const signInTarget = process.env.NAMZU_E2E_SIGNIN_URL;
if (target) {
	const real = globalThis.fetch;
	globalThis.fetch = (input, init) => {
		const raw =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: input.url;
		const url = new URL(raw);
		if (url.hostname === "api.openai.com" || (messagesTarget && url.hostname === "api.anthropic.com")) {
			const next = new URL(url.hostname === "api.anthropic.com" ? messagesTarget : target);
			next.pathname = url.pathname;
			next.search = url.search;
			return real(
				input instanceof Request ? new Request(next, input) : next,
				init,
			);
		}
		if (signInTarget && (url.hostname === "auth.openai.com" ||
			(url.hostname === "chatgpt.com" && url.pathname.startsWith("/backend-api/codex/")))) {
			const next = new URL(url.pathname + url.search, url.hostname === "auth.openai.com" ? signInTarget : target);
			return real(input instanceof Request ? new Request(next, input) : next, init);
		}
		if (imagesTarget && url.hostname === "chatgpt.com" && url.pathname.startsWith("/backend-api/codex/images/")) {
			const next = new URL(imagesTarget);
			next.pathname = url.pathname;
			return real(input instanceof Request ? new Request(next, input) : next, init);
		}
		if (url.hostname === "127.0.0.1" || url.hostname === "localhost")
			return real(input, init);
		return Promise.reject(
			new Error(`e2e: outbound request blocked: ${url.host}`),
		);
	};
}
