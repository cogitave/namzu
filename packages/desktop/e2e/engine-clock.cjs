// The engine's clock, moved by NAMZU_E2E_CLOCK_OFFSET_MS (a negative number is the past). A flow that
// needs conversations with older dates starts the app with this preload (cli-entry.mjs loads it through
// NAMZU_E2E_CLOCK_PRELOAD) and makes them through the app's own flows, instead of writing the engine's
// logs by hand. Only `Date` moves; timers and the file system keep the real time.
const offset = Number(process.env.NAMZU_E2E_CLOCK_OFFSET_MS ?? 0);
if (Number.isFinite(offset) && offset !== 0) {
	const Real = Date;
	const now = () => Real.now() + offset;
	globalThis.Date = new Proxy(Real, {
		construct: (target, args, newTarget) =>
			Reflect.construct(target, args.length === 0 ? [now()] : args, newTarget),
		apply: () => new Real(now()).toString(),
		get: (target, key, receiver) => (key === "now" ? now : Reflect.get(target, key, receiver)),
	});
}
