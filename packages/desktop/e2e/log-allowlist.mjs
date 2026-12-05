// The reviewed list of log lines a flow may produce without failing. One file, a reason per entry.
// An entry matches a collected line when its `source` is the same and its `pattern` matches the text.
// Add an entry only for a line that is correct behaviour of the code under test (say why), never to
// silence a real fault. A warning is reported but never fails; only `error` lines are checked here.
//
// files (optional): the basenames of the test files whose flows may produce the line; a line from any other file still fails.
//   An entry without `files` is environment noise every flow shares (no display bus, no GPU, no window manager).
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
		pattern: /ERROR:components\/viz\/service\/display\/display\.cc:\d+\] Frame latency is negative: -[\d.]+ ms/,
		reason:
			"Chromium's compositor compares a frame's presentation time with when it was drawn; on a bare Xvfb with software drawing and a virtual machine's clock the two can come out a fraction of a millisecond the wrong way round, and it logs that. Seen on a flow that only changes engines. Environment, not the app.",
	},
	{
		source: "main",
		pattern: /ERROR:ui\/base\/x\/x11_software_bitmap_presenter\.cc:\d+\] XGetWindowAttributes failed for window \d+/,
		reason:
			"On a bare Xvfb Chromium draws in software and hands each frame to X11; when a window is closed while a frame is on its way (a flow closing the app at its end), the X11 call finds the window already gone and Chromium logs it. Seen at the end of flows that change engines and in unrelated flows across shards. Environment, not the app.",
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
	{
		source: "main",
		files: ["ux-engine-delivery.test.mjs"],
		pattern: /Error occurred in handler for 'namzu:(pals|configSettings)': Error: Update Namzu to a version that (supports Pals|can connect providers)\./,
		reason:
			"The engine delivery flows run a stand-in engine that declares only the project and conversation methods. The host answers a Pals or provider read with its own plain \"Update Namzu\" refusal, which is what it must say to an engine without those methods; the flows test the delivery, not those pages.",
	},
	{
		source: "main",
		files: ["ux-engine-delivery.test.mjs"],
		pattern: /Error occurred in handler for 'namzu:(pals|extensionsCall|configSettings|scheduleJobs|scheduleService)': Error: spawn namzu ENOENT/,
		reason:
			"The flow that gives an unpackaged app no feed address and no engine on the path checks that nothing is fetched or started for delivery; the page's own reads then find no program to start and the host reports that.",
	},
	{
		source: "main",
		files: ["ux-pal-computer-row.test.mjs", "ux-pal-computer-setup-recovery.test.mjs"],
		pattern: /Error occurred in handler for 'namzu:palScreen': Error: The e2e guest has no display\./,
		reason:
			"The flow's stand-in Pal computer has no screen on purpose; asking it for one is refused with this text and the row shows its status without a picture.",
	},
	{
		source: "main",
		files: ["recovery.test.mjs"],
		pattern: /FATAL:content\/child\/child_thread_impl\.cc:\d+\] Crashing because hung/,
		reason:
			"The recovery flows hang or crash the window's renderer on purpose; Chromium's watchdog ends a process that stopped answering and says so with this line. The behaviour under test is what the app does next (reload, then the card).",
	},
	{
		source: "main",
		files: ["recovery.test.mjs"],
		pattern: /ERROR:gpu\/ipc\/client\/command_buffer_proxy_impl\.cc:\d+\] ContextResult::kTransientFailure: Failed to send GpuControl\.CreateCommandBuffer\./,
		reason:
			"Chromium's GPU client reports that the GPU process refused to create a drawing context for now (kTransientFailure, a refusal it retries by itself). Seen once on CI, at the end of the load-failure card flow on a bare Xvfb with no GPU; the flow's own checks had passed and the card was drawn. Not reproduced locally in 13 loaded runs, so its trigger is not known; it is a transient report of the GPU process, not of the app.",
	},
	{
		source: "main",
		files: ["recovery.test.mjs"],
		pattern: /ERROR:gpu\/command_buffer\/service\/shared_image\/shared_image_manager\.cc:\d+\] SharedImageManager::ProduceMemory: Trying to Produce a Memory representation from a non-existent mailbox\./,
		reason:
			"A window whose renderer was just ended on purpose leaves one picture request of its last frame with nothing to answer it; the GPU process reports the missing buffer once. Environment of the crash flows, not the app.",
	},
	{
		source: "main",
		files: ["recovery.test.mjs"],
		pattern: /ERROR:mojo\/public\/cpp\/bindings\/lib\/interface_endpoint_client\.cc:\d+\] Message \d+ rejected by interface blink\.mojom\.Widget(Host)?\b/,
		reason:
			"A window of the recovery flows loses its renderer (ended on purpose, or swapped out when the page that failed to load is replaced by the card), and can have one message still in flight to its widget or widget host (which of the two depends on which end Chromium tears down first); Chromium refuses it and says so. Seen on a flow that only removes the page, so it is Chromium's renderer swap, not the app. The list scopes an entry by file, not by flow, so every flow of recovery.test.mjs may log this line without failing; the file is the recovery flows, and most of them take a window's renderer away on purpose.",
	},
	{
		source: "main",
		files: ["recovery.test.mjs"],
		pattern: /electron: Failed to load URL: .* with error: ERR_(UNEXPECTED|CONNECTION_REFUSED|FILE_NOT_FOUND)/,
		reason:
			"The recovery flows take the page's file away, or point the window at a server that is not running, to see the card and Reload; Electron reports the failed load on stderr. The behaviour under test is the card that follows.",
	},
	{
		source: "main",
		files: ["ux-pal-computer-setup-recovery.test.mjs"],
		pattern: /Error occurred in handler for 'namzu:startPalComputer': Error: The computer exited with code 125\./,
		reason:
			"The flow that starts a computer which cannot start (NAMZU_E2E_PAL_COMPUTER=fake-fails) checks the row says so with Details and Try again; the refusal reaches the page as this rejection, which is what it must do.",
	},
	{
		source: "main",
		files: ["ux-plan-approval.test.mjs"],
		pattern: /Error occurred in handler for 'namzu:readProjectFile': ProjectPathError: That path is not inside this project\./,
		reason:
			"The model writes its plan to the session's plan file, which lives outside the project; the file view offers to open that write, the read is refused by design and the view shows the plain refusal. The flow checks the plan card, not that view.",
	},
	{
		source: "main",
		files: ["model-next-message.test.mjs"],
		pattern: /Error occurred in handler for 'namzu:selectProvider': Error: This provider is not configured\. Set it up in Namzu first\./,
		reason:
			"The flow withdraws the chosen route between the model list and the next send to check the pick stays visible with the reason and the message stays in the box; the refusal reaches the page as this rejection, which is what it must do.",
	},
	{
		source: "main",
		files: ["ux-tool-result-views.test.mjs"],
		pattern: /Error occurred in handler for 'namzu:readToolImage': Error: Fixture refused the read/,
		reason:
			"The flow makes the host refuse every picture read on purpose, to check each thumbnail offers Try again and loads once the refusal is lifted; the refusal reaches the page as this rejection, which is what it must do.",
	},
	{
		source: "main",
		files: ["ux-tool-result-views.test.mjs"],
		pattern: /ERROR:ui\/gfx\/x\/atom_cache\.cc.*application\/vnd\.portal\.(filetransfer|files)/,
		reason:
			"Copying a picture puts it on the X clipboard; a bare Xvfb has no desktop portal, so the toolkit reports its portal file-transfer types as unknown atoms. Environment, not the app.",
	},
];
