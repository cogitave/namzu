// The reviewed list of log lines a flow may produce without failing. One file, a reason per entry.
// An entry matches a collected line when its `source` is the same and its `pattern` matches the text.
// Add an entry only for a line that is correct behaviour of the code under test (say why), never to
// silence a real fault. A warning is reported but never fails; only `error` lines are checked here.
//
// source: "renderer" (console.error in a page), "main" (the app's own stderr) or "engine" (the engine host's stderr).
export const ALLOWED = [
	{
		source: "main",
		pattern: /ERROR:dbus\/(bus|object_proxy)\.cc/,
		reason:
			"Chromium looks for a desktop session bus; the e2e run (a bare Xvfb, no session) has none, so it logs the failed connection. Environment noise, not the app.",
	},
	{
		source: "main",
		pattern: /Error occurred in handler for '[^']+': Error: Namzu is closing\./,
		reason:
			"A request that was in flight when the flow closed the app is refused with the closing error. Only seen after close; the person never sees it.",
	},
];
