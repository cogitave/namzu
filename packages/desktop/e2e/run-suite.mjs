// Runs the end-to-end files that are not quarantined, one at a time, under a virtual display on Linux.
// `pnpm --filter @namzu/desktop test:e2e` runs all of them; extra arguments go to `node --test`
// (the CI job passes `--test-shard=N/M`). A file listed in `quarantine.json` is not run: it was red
// when the suite first ran in CI and is waiting for a fix at its cause. `--quarantined` runs only those.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const quarantined = new Set(Object.keys(JSON.parse(readFileSync(join(here, "quarantine.json"), "utf8")).files));
const args = process.argv.slice(2);
const only = args.includes("--quarantined");
const rest = args.filter((a) => a !== "--quarantined");

const all = readdirSync(here).filter((n) => n.endsWith(".test.mjs")).sort();
const stale = [...quarantined].filter((n) => !all.includes(n));
if (stale.length > 0) {
	console.error(`quarantine.json names files that no longer exist: ${stale.join(", ")}`);
	process.exit(2);
}
const files = all.filter((n) => quarantined.has(n) === only).map((n) => join("e2e", n));
console.log(`${files.length} end-to-end file(s) to run, ${quarantined.size} quarantined`);

// A hung flow must fail rather than hold the job: the per-flow limit is generous (the slowest flow, a
// real engine staged cold, takes about four minutes) and a file that leaves a window open is forced out.
const nodeArgs = ["--test", "--test-concurrency=1", "--test-timeout=600000", "--test-force-exit", ...rest, ...files];
const linux = process.platform === "linux";
const command = linux ? "xvfb-run" : process.execPath;
const result = spawnSync(command, linux ? ["-a", process.execPath, ...nodeArgs] : nodeArgs, {
	stdio: "inherit",
	cwd: join(here, ".."),
});
if (result.error) console.error(`Could not start the Desktop end-to-end suite: ${result.error.message}`);
if (result.signal) console.error(`Desktop end-to-end suite stopped by ${result.signal}.`);
process.exitCode = result.status ?? 1;
