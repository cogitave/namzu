#!/usr/bin/env node

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	realpath,
	rm,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TEST_ROOT_PREFIX = "namzu-sdk-tests-";
const TEST_ROOT_ENV = "NAMZU_SDK_TEST_ROOT";
const WORKER_VERIFIED_ENV = "NAMZU_SDK_TEST_WORKER_VERIFIED";
const DEBUG_ROOT_ENV = "NAMZU_SDK_TEST_DEBUG_ROOT";
const SIGNAL_GRACE_MS = 5_000;

const here = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(here, "..");
const sdkRoot = join(repositoryRoot, "packages", "sdk");
const requireFromSdk = createRequire(join(sdkRoot, "package.json"));

/**
 * The Vitest CLI entry point, read from Vitest's own `bin` field.
 *
 * This used to be `requireFromSdk.resolve("vitest/vitest.mjs")`, which worked
 * because Vitest 3's `exports` map ended in a `"./*": "./*"` catch-all, so any
 * file in the package was addressable. Vitest 4 removed that catch-all and the
 * old specifier now dies with ERR_PACKAGE_PATH_NOT_EXPORTED before a single
 * test is discovered.
 *
 * `./package.json` is still an exported subpath in both, and `bin` is the
 * declaration npm itself launches the CLI from — so going through it tracks
 * the entry point wherever it moves rather than hard-coding a filename that
 * has already moved once. A manifest without a usable `bin.vitest` is a broken
 * installation and is reported as one.
 */
const vitestManifestPath = requireFromSdk.resolve("vitest/package.json");
const vitestEntry = (() => {
	const manifest = JSON.parse(readFileSync(vitestManifestPath, "utf8"));
	const bin = manifest.bin;
	const entry = typeof bin === "string" ? bin : bin?.vitest;
	if (typeof entry !== "string" || entry.length === 0) {
		throw new Error(
			`The installed vitest declares no \`bin.vitest\`: ${vitestManifestPath}`,
		);
	}
	return join(dirname(vitestManifestPath), entry);
})();

const suites = new Map([
	["unit", "vitest.config.ts"],
	["proc", "vitest.proc.config.ts"],
]);

// These options can replace the root, config or process model that carries the
// isolation invariant. Supporting them would make `pnpm test -- <args>` look
// isolated while silently bypassing its owner.
const forbiddenOverrides = new Set([
	"-c",
	"-r",
	"--browser",
	"--browser.enabled",
	"--config",
	"--configLoader",
	"--dir",
	"--pool",
	"--root",
	"--setupFiles",
	// Vitest 4 renamed `--workspace` to `--project`; the old spelling is gone
	// from the CLI, so guarding only it would leave the v4 name of the same
	// escape hatch — one that can swap the project set the isolation invariant
	// is declared in — unguarded.
	"--project",
]);

function usage(message) {
	const error = new Error(
		`${message}\nUsage: node scripts/run-sdk-tests.mjs <unit|proc> [vitest arguments]`,
	);
	error.exitCode = 2;
	return error;
}

function validateArguments(args) {
	for (const argument of args) {
		const option = argument.split("=", 1)[0];
		if (option && forbiddenOverrides.has(option)) {
			throw usage(
				`${option} is owned by the SDK test runner and cannot be overridden.`,
			);
		}
	}
}

function validateOwnedRoot(path, temporaryRoot) {
	const name = basename(path);
	const suffix = name.slice(TEST_ROOT_PREFIX.length);
	if (
		dirname(path) !== temporaryRoot ||
		!name.startsWith(TEST_ROOT_PREFIX) ||
		suffix.length < 6 ||
		suffix.includes("/") ||
		suffix.includes("\\")
	) {
		throw new Error(
			`Refusing an SDK test root outside the owned temporary boundary: ${path}`,
		);
	}
}

async function makeFoldersWritable(root) {
	const pending = [root];
	while (pending.length > 0) {
		const current = pending.pop();
		let entry;
		try {
			entry = await lstat(current);
		} catch {
			continue;
		}
		if (!entry.isDirectory()) continue;
		if ((entry.mode & 0o700) !== 0o700) {
			await chmod(current, (entry.mode & 0o7777) | 0o700).catch(() => undefined);
		}
		let names = [];
		try {
			names = await readdir(current);
		} catch {
			continue;
		}
		for (const name of names) pending.push(join(current, name));
	}
}

async function removeOwnedRoot(path, temporaryRoot, identity) {
	let entry;
	try {
		entry = await lstat(path);
	} catch (error) {
		if (error && typeof error === "object" && error.code === "ENOENT") {
			throw new Error(
				`SDK test root disappeared before its owner could clean it: ${path}`,
			);
		}
		throw error;
	}

	if (
		!entry.isDirectory() ||
		entry.isSymbolicLink() ||
		entry.dev !== identity.dev ||
		entry.ino !== identity.ino
	) {
		throw new Error(
			`Refusing to remove an SDK test root whose identity changed: ${path}`,
		);
	}

	const canonical = await realpath(path);
	validateOwnedRoot(canonical, temporaryRoot);
	if (canonical !== path) {
		throw new Error(
			`Refusing to remove an SDK test root whose canonical path changed: ${path}`,
		);
	}

	// A test may leave a folder it made read-only (an installed extension is
	// locked that way); such a folder's entries cannot be removed until it is
	// writable again. Links are not followed: only the root's own folders change.
	await makeFoldersWritable(path);

	// Tests are trusted code and can still race this final removal. The identity
	// check prevents accidental path reuse; it is not a hostile-code boundary.
	await rm(path, {
		recursive: true,
		force: true,
		maxRetries: 10,
		retryDelay: 50,
	});

	try {
		await lstat(path);
	} catch (error) {
		if (error && typeof error === "object" && error.code === "ENOENT") return;
		throw error;
	}
	throw new Error(`SDK test root still exists after cleanup: ${path}`);
}

function waitForChild(child) {
	return new Promise((resolveChild, rejectChild) => {
		let settled = false;
		child.once("error", (error) => {
			if (settled) return;
			settled = true;
			rejectChild(error);
		});
		child.once("exit", (code, signal) => {
			if (settled) return;
			settled = true;
			resolveChild({ code, signal });
		});
	});
}

async function main() {
	const [suiteName, ...forwarded] = process.argv.slice(2);
	const configName = suites.get(suiteName);
	if (!configName)
		throw usage(`Unknown SDK test suite: ${suiteName ?? "(missing)"}.`);
	// pnpm keeps the conventional `--` script separator in the child argv, after
	// any arguments already written in package.json. It is not a Vitest filter
	// boundary here: forwarding it made a focused package command discover the
	// entire suite. Remove that one separator and preserve every caller value.
	const separator = forwarded.indexOf("--");
	const vitestArguments =
		separator === -1
			? forwarded
			: [...forwarded.slice(0, separator), ...forwarded.slice(separator + 1)];
	validateArguments(vitestArguments);

	let requestedSignal;
	let child;
	let signalEscalation;
	const signalChild = (signal) => {
		if (!child?.pid) return;
		try {
			if (process.platform === "win32") child.kill(signal);
			else process.kill(-child.pid, signal);
		} catch (error) {
			if (!error || typeof error !== "object" || error.code !== "ESRCH")
				throw error;
		}
	};
	const forwardSignal = (signal) => {
		if (requestedSignal) {
			signalChild("SIGKILL");
			return;
		}
		requestedSignal = signal;
		signalChild(signal);
		signalEscalation = setTimeout(
			() => signalChild("SIGKILL"),
			SIGNAL_GRACE_MS,
		);
	};
	const onInterrupt = () => forwardSignal("SIGINT");
	const onTerminate = () => forwardSignal("SIGTERM");
	process.on("SIGINT", onInterrupt);
	process.on("SIGTERM", onTerminate);

	let temporaryRoot;
	let ownedRoot;
	let ownedRootIdentity;
	let runnerEntries;
	let leftoverEntries = [];
	let outcome;
	let childFailure;
	try {
		temporaryRoot = await realpath(tmpdir());
		const created = await mkdtemp(join(temporaryRoot, TEST_ROOT_PREFIX));
		ownedRoot = created;
		const identity = await lstat(created);
		ownedRootIdentity = { dev: identity.dev, ino: identity.ino };
		ownedRoot = await realpath(created);
		validateOwnedRoot(ownedRoot, temporaryRoot);

		// `NAMZU_HOME` is the session layout's home (`~/.namzu` by default,
		// `packages/sdk/src/session/home.ts`). `resolveNamzuHome` requires an
		// explicit value to be an existing real directory, so it is created
		// inside the owned root and removed with it.
		const namzuHome = join(ownedRoot, "namzu-home");
		await mkdir(namzuHome);
		// Every temporary file a test makes goes inside the owned root too, so
		// a test that never removes its `mkdtemp(tmpdir())` folder, a session's
		// scratch folder and a crashed child's leftovers all go with the root.
		// Kept short (`t`): a socket path made under it must stay within the
		// platform's limit.
		const temporaryFiles = join(ownedRoot, "t");
		await mkdir(temporaryFiles, { mode: 0o700 });
		runnerEntries = new Set(await readdir(ownedRoot));

		if (!requestedSignal) {
			// macOS commonly exposes the temporary directory as `/var/...` while
			// `realpath` returns `/private/var/...`. Product code intentionally
			// canonicalizes filesystem authority paths, so fixtures created through
			// the alias otherwise compare two spellings of the same directory and
			// report false containment, freshness, and ownership failures. Give every
			// test process the already-resolved root used by this runner.
			const childEnvironment = {
				...process.env,
				TMPDIR: temporaryFiles,
				TMP: temporaryFiles,
				TEMP: temporaryFiles,
				[TEST_ROOT_ENV]: ownedRoot,
				// Product code given no session storage writes under
				// `NAMZU_HOME` (`~/.namzu` otherwise). Tests must never write
				// into the user's home: point it into the owned root.
				NAMZU_HOME: namzuHome,
			};
			delete childEnvironment[WORKER_VERIFIED_ENV];
			delete childEnvironment[DEBUG_ROOT_ENV];
			// Namzu's own temporary folder follows TMPDIR into the owned root
			// unless an inherited NAMZU_TMPDIR sends it elsewhere.
			delete childEnvironment.NAMZU_TMPDIR;

			child = spawn(
				process.execPath,
				[
					vitestEntry,
					"run",
					"--root",
					sdkRoot,
					"--config",
					join(sdkRoot, configName),
					...vitestArguments,
				],
				{
					cwd: ownedRoot,
					detached: process.platform !== "win32",
					env: childEnvironment,
					stdio: "inherit",
				},
			);

			if (process.env[DEBUG_ROOT_ENV] === "1") {
				process.stderr.write(`[namzu:sdk-test-root] ${ownedRoot}\n`);
			}
			outcome = await waitForChild(child);
		}
	} catch (error) {
		childFailure = error;
	}

	let cleanupFailure;
	try {
		if (ownedRoot && temporaryRoot && ownedRootIdentity) {
			// The parent of the workers' tmpdir is private to this run. A fixture
			// escaping its temporary tree into this parent must not go unnoticed.
			try {
				if (runnerEntries) {
					leftoverEntries = (await readdir(ownedRoot)).filter(
						(name) => !runnerEntries.has(name),
					);
				}
			} finally {
				await removeOwnedRoot(ownedRoot, temporaryRoot, ownedRootIdentity);
			}
		} else if (ownedRoot) {
			throw new Error(
				`SDK test root identity could not be established: ${ownedRoot}`,
			);
		}
	} catch (error) {
		cleanupFailure = error;
	} finally {
		if (signalEscalation) clearTimeout(signalEscalation);
		process.off("SIGINT", onInterrupt);
		process.off("SIGTERM", onTerminate);
	}

	if (cleanupFailure) {
		const reason =
			cleanupFailure instanceof Error
				? cleanupFailure.message
				: String(cleanupFailure);
		process.stderr.write(`[namzu:sdk-test-root] cleanup failed: ${reason}\n`);
	}

	const terminalSignal = outcome?.signal ?? requestedSignal;
	if (terminalSignal) {
		process.kill(process.pid, terminalSignal);
		return;
	}
	if (childFailure) throw childFailure;
	if (!outcome)
		throw new Error("SDK test process ended without an exit outcome.");

	if (leftoverEntries.length) {
		process.stderr.write(
			`[namzu:sdk-test-root] entries outside the test temporary directory: ${JSON.stringify(leftoverEntries.sort())}\n`,
		);
	}
	process.exitCode = cleanupFailure || leftoverEntries.length ? 1 : (outcome.code ?? 1);
}

main().catch((error) => {
	const reason = error instanceof Error ? error.message : String(error);
	process.stderr.write(`[namzu:sdk-test-runner] ${reason}\n`);
	process.exitCode =
		error && typeof error === "object" && Number.isInteger(error.exitCode)
			? error.exitCode
			: 1;
});
