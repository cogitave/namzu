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
		pattern: /ERROR:gpu\/command_buffer\/service\/context_group\.cc.*WebGL2 blocklisted/,
		reason:
			"A bare Xvfb has no GPU, so Chromium refuses a WebGL2 context and says so. The Pal character falls back to its SVG when WebGL is unavailable, which is what the flow then sees. Environment, not the app.",
	},
	{
		source: "renderer",
		pattern: /^THREE\.WebGLRenderer: (A WebGL context could not be created|THREE\.WebGLRenderer: Error creating WebGL context)/,
		reason:
			"The same missing GPU, reported by the 3D library when the Pal character asks for a context. The character catches it and shows the SVG; the flow does not need the 3D scene.",
	},
	{
		source: "main",
		pattern: /ERROR:ui\/gfx\/x\/atom_cache\.cc.*_NET_WM_STATE_MODAL/,
		reason:
			"A bare Xvfb runs no window manager, so a modal window's state atom is unknown to the X server and the toolkit says so once. Environment, not the app.",
	},
	{
		source: "renderer",
		pattern: /^Failed to load resource: the server responded with a status of 401 \(Unauthorized\)$/,
		reason:
			"The flows that sign in to a page of the Browser pane serve a /login page that answers 401 on purpose; Chromium reports the status of that load as a console error. The behaviour under test is what the app does with it.",
	},
	{
		source: "main",
		pattern: /Error occurred in handler for 'namzu:(providers|harnesses)': Error: Namzu is not connected to this project\. Reconnect it, then try again\./,
		reason:
			"The flows that remove a project or move its folder leave the page asking for the model list of a project that is no longer connected; the host answers that it is not connected, which is what it must say, and the page shows the project as missing instead.",
	},
	{
		source: "main",
		pattern: /Error occurred in handler for 'namzu:openPal': Error: The Pal's host did not start\./,
		reason:
			"The flow makes the Pal's host fail to start on purpose (a start that fails) and checks the page says so and retries; the refusal reaches the page as this rejection.",
	},
	{
		source: "main",
		pattern: /Error occurred in handler for 'namzu:(providers|jobs|draftSettings)': Error: Open this conversation first\./,
		reason:
			"A flow that removes a project leaves the page's last reads (model list, jobs, draft settings) in flight for a conversation of that project, which the host has just let go. It answers that nothing is open for it, and the page, which has moved on, discards the answer.",
	},
];
