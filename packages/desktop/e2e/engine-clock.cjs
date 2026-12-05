// The engine's clock, moved by NAMZU_E2E_CLOCK_OFFSET_MS (a negative number is the past). A flow that
// needs conversations with older dates starts the app with this preload (cli-entry.mjs loads it through
// NAMZU_E2E_CLOCK_PRELOAD) and makes them through the app's own flows, instead of writing the engine's
// logs by hand. Only `Date` moves; timers and the file system keep the real time.
//
// NAMZU_E2E_CLOCK_AT (an ISO instant) says it absolutely: the clock reads that instant when this preload
// loads and runs on from there, so a flow that depends on the time of day (a schedule's next run, an
// "ago" line) sees the same morning whenever the suite runs. It wins over the offset.
// NAMZU_E2E_CLOCK_FILE freezes the clock until the test replaces the file with a new timestamp.
const { readFileSync } = require("node:fs");
const clockFile = process.env.NAMZU_E2E_CLOCK_FILE;
const at = process.env.NAMZU_E2E_CLOCK_AT ? Date.parse(process.env.NAMZU_E2E_CLOCK_AT) : Number.NaN;
const offset = Number.isFinite(at) ? at - Date.now() : Number(process.env.NAMZU_E2E_CLOCK_OFFSET_MS ?? 0);
if (clockFile || (Number.isFinite(offset) && offset !== 0)) {
	const Real = Date;
	const now = clockFile ? () => Number(readFileSync(clockFile, "utf8")) : () => Real.now() + offset;
	globalThis.Date = new Proxy(Real, {
		construct: (target, args, newTarget) =>
			Reflect.construct(target, args.length === 0 ? [now()] : args, newTarget),
		apply: () => new Real(now()).toString(),
		get: (target, key, receiver) => (key === "now" ? now : Reflect.get(target, key, receiver)),
	});
}
