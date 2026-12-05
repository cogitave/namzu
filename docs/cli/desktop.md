---
type: Guide
title: Desktop application
description: Local native operator preview, its shared CLI runtime, conversation panes and windows, terminal tabs and the Desktop | CLI switch, folder trust, model choices, approvals and background work.
resource: packages/desktop
tags: [cli, desktop, sessions, permissions, workspace]
---

# Desktop application

The private `@namzu/desktop` application is a native operator preview. It uses
`namzu acp --desktop` as a child process per canonical project. The CLI composes
providers, tools, MCP servers, plugins, policy and the kernel; the app does not
import CLI code or create a second agent execution loop.

## Delegated work

A delegation row shows the child's latest activity while the parent waits.
**Open transcript** opens the child's read-only transcript in the right pane.
The transcript can also be opened after restarting Desktop. **Stop** cancels
the selected child and leaves the parent's reply running. These controls
require an engine that advertises the three delegated-work methods.

## Local Turkish speech

**Settings ▸ Speech** (see [Settings](#settings)) offers Turkish playback through EMA Lightning
1.0.1 on this device, and **Read aloud** on a reply stays where it was. **Speech language** reads
"Turkish" as plain text until a second language exists. This engine supplies one Turkish voice and
runs on CPU, with no speed or speaker setting, so Settings offers no voice style or speed row. It only speaks: it does not listen. Listening is a separate feature, **Voice input**
(**Settings ▸ Speech ▸ Voice input**, [Desktop voice input](desktop-listening.md)): once its on-device
recognition model is downloaded and consent is given, the composer shows a microphone, and what is said is
transcribed on the computer and sent as an ordinary message. The microphone is not drawn before that.

Speech is disabled initially. **Remove voice…** deletes the downloaded engine and models
(the saved preferences stay, and a running playback or download is stopped or refused first);
the folder is listed under Settings ▸ About ▸ Data folders, never as a raw path on the Speech page.
Before the download the page says what it does and how big it is and offers one **Download voice**;
the switches, the language, the resources and measurements appear once the voice is installed, and only
figures that were measured are shown (sizes read "33 MB"). While it downloads the row says one thing for the step it is on ("Preparing the voice engine…", then "Downloading the voice · 12 MB of 33 MB" with a progress bar, then "Checking the download…"); the installer reports bytes through `onProgress` and the service sends a new state only when the step or a whole percent changes. **Download voice** also turns the voice on when it finishes
installing, because the click is the person's ask to use it. It explicitly installs an isolated
Python environment below the profile's `local-speech/` directory. If setup fails
after creating a runtime, cleanup checks containment against resolved paths,
including when an ancestor of the voice folder is a symbolic link. An installed
app uses the CPython it carries under `resources/python`; a development run needs
Python 3.11–3.14 already available. Nothing is downloaded or loaded by opening
the application or changing a preference. The model is pinned to the speech model host
revision `7a6ba1ad216bb2f1da9863f80ac8770a6a807632`; both weights and the EMA wheel
are SHA-256 verified. The CPU runtime uses pinned Torch/NumPy/normalizer versions,
and weights load with restricted `weights_only=True`. Desktop uses Chromium's
native certificate/proxy policy for the download. An unsuccessful install rolls
back only its own new runtime directory after its owned process has closed.

**Preview voice** plays a fixed Turkish sample even while the preference is
disabled. Enabling voice adds **Read aloud** to settled assistant replies;
playback starts only when clicked. Replies are limited to 8,000 characters. A
separate Python worker sends mono 24 kHz signed 16-bit PCM in at most 200 ms
frames. No more than two frames await actual WebAudio playback acknowledgement.
Changing conversations, retiring a pane, moving its window ownership, document
reload, Stop or closing the application cancels the exact request and fences late
audio. Each stream belongs to the requesting window; audio is not broadcast to
other windows. Isolated Python explicitly uses UTF-8 so native Windows pipes
preserve Turkish text independently of the system locale. Global voice
installation does not delay conversation transfers or draft flushes.

The resource card separates the 34,389,147-byte model download from the Python
runtime and installed disk size. Worker resident memory, CPU use and first-audio
latency appear only after measurement; unavailable values say **Not measured**.
GPU memory is inapplicable to this CPU implementation. CPU percentage refers to
one core, so multithreaded work may exceed 100%. Measurements exclude Desktop
itself and are not an estimate for another device. **Free memory when idle**
unloads the model after 1, 5 (default) or 15 minutes without playback; **Never** retains it until
explicit cancellation or application shutdown. Reloading after an unload adds
latency to the next playback.

The [isolated renderer receipt](../../research/local-speech-20261007/artifacts/renderer-proof.json)
checks actual popovers, WebAudio playback acknowledgement, split-pane label
identity, owner cancellation and error visibility with synthetic PCM. Actual EMA
installation/inference and native application activation are separate checks.
The [native playback receipt](../../research/local-speech-20261007/artifacts/native-renderer-preview.json)
records real EMA PCM and WebAudio completion without changing the disabled voice
preference or speaking authored user messages. The
[verification notes](../../research/local-speech-20261007/README.md) separate initial
installation, corrected UTF-8 inference, and observed device resource use.

## Installing and updating

A host started for the app states two numbers in `initialize` (`kernel.desktopContract` and
`kernel.dataEpoch`) so that an app can tell whether an engine newer than the one in its installer is safe for it.
The inventory of what the app relies on, the tests that guard it and when to raise each number are in
[Kernel facts](../sdk/kernel-facts.md). The command line's own updater never replaces a copy the app keeps in its
data folder. The installer's copy also carries a `kernel.json` at its root (the command line and engine versions,
the two numbers and the platform, written from what the staged command line answers). How a newer engine is staged,
packed, signed and published for the app to fetch is in
[Desktop engine bundles](desktop-engine-bundles.md).

Installer staging supports `win32-x64` and rejects other targets before writing output.
The installer is a per-user NSIS setup built by `electron-builder`
(`packages/desktop/electron-builder.yml`): no administrator prompt, installed to
`%LOCALAPPDATA%\Programs\Namzu`, with a Start-menu entry and an uninstaller. The app is
`Namzu` (`appId` `com.cogitave.namzu`) and its profile stays `%APPDATA%\Namzu`, the
folder the development app already uses, so conversations, drafts and settings carry over
to an installed build. Because the folder is the same, an installed Namzu and a development
Namzu on one account are one instance: starting the second only focuses the first. Test
builds that must not touch a real profile start with `--user-data-dir=<folder>`.

The installed app is self-contained under `resources/`:

- `toolchain` carries node, npm and npx shims, a pinned npm and, on Windows, a portable Git, used when the
  computer has none, so no tool is installed by hand (`scripts/stage-toolchain.mjs`; how it is chosen, what
  is measured and what each platform does about git are on [Desktop toolchain](desktop-toolchain.md)).
- `app.asar` carries the main process's runtime dependencies as `dependencies` of the staged
  `package.json`, listed in `RUNTIME_DEPENDENCIES` in `scripts/stage-installer.mjs`. tsc emits bare
  imports and nothing bundles main, so a package imported as a value from `src/main` (such as
  `@namzu/computer-use`) must be in that list and under `dependencies` in `package.json`; a test
  fails otherwise. A `workspace:*` sibling is packed from this workspace with `pnpm pack` into
  `siblings/` and installed from that archive (`file:siblings/<name>.tgz`), never from the registry, so
  the app carries the code it was built with even when that version is not published yet (a version
  bump before its publish, a dry run of an unreleased change). Staging stops unless
  `node_modules/@namzu/computer-use/dist/index.js` is in the staged app.

- `cli/` is `@namzu/cli` with its workspace and npm dependencies as a flat, link-free
  `node_modules`. `app.isPackaged` makes the app run `resources/cli/dist/bin.js` on
  Electron's own Node (`ELECTRON_RUN_AS_NODE`), exactly as before; an explicit
  `NAMZU_DESKTOP_CLI` still wins. It also carries `node-pty`, the pseudo-terminal binding behind
  [host terminals](#host-terminals): the CLI runtime is outside the app archive, so its native
  files load where they are and no `asarUnpack` is needed. `scripts/installer-after-pack.cjs`
  trims the package to the target's `prebuilds/win32-x64` (about 60 MB to under 3 MB: other
  platforms' prebuilds, every `.pdb`, a Linux build tree and the compiler sources are removed) and
  fails the pack when the package or its binary for the target is missing; `stage-installer.mjs`
  fails earlier on the same condition.
  The CLI is already a bundle, so the staged `node_modules` is cut to what the bundle can load.
  `stage-installer.mjs` keeps the packages the bundle leaves external (the list in
  `packages/cli/scripts/externals.mjs`, the same file `bundle.mjs` hands to esbuild) and the closure of
  their `dependencies`, `optionalDependencies` and `peerDependencies` read from the deployed tree, and
  removes every other package. A package built for another platform (the `os`, `cpu` and `libc` fields
  of its manifest) and every `prebuilds/<platform>-<arch>` folder other than the target's go too;
  `--target <platform>-<arch>` (default `win32-x64`) names the target, whatever machine stages it.
  An external the deployed tree lacks stops the staging. The removed packages' licences and notices
  are written to `THIRD-PARTY-LICENSES.txt` in the runtime, because the bundle carries their code. The
  runtime's own `.map` and `.d.ts` files are dropped. Measured on a Linux staging run, 13,619 files and
  202 MB became 4,543 files and 104 MB with the same `--version` and `initialize` times. A Windows
  deploy made from Linux went from 27,726 files and 332 MB to 10,444 files and 193 MB by the package
  cut alone, before the dead-weight pass, and passed the check with `initialize` in about 300 ms. `scripts/check-staged-cli.mjs` then runs on the staged folder from outside
  the repository, with no `NODE_PATH`: `--version` must print the package version, `acp --desktop` must
  answer `initialize`, and every package the emitted chunks import (read with a tokeniser, so a name in a
  string is not one) and every declared external must resolve and, on the target's own platform, import.
  A native package is not imported when the staging machine is another platform; its files for the
  target are asserted instead, and a sharp, oxc-parser or `@lydell/node-pty` binding missing for the
  target fails the staging, whichever machine ran it: the CLI is deployed with `--os`, `--cpu` and,
  for Linux, `--libc` of the target, so a Linux runner still fetches the Windows bindings. A Linux
  target names its C library (`linux-x64` is glibc, `linux-x64-musl` is musl) and keeps only the
  platform packages built for it. The check also scans the emitted files of the `@namzu/*` packages
  that stay on disk, lazy `import()` and `require()` included, and fails when one imports something
  the tree lacks; and it fails when a file the CLI loads by path is missing (`dist/analysis-host.js`,
  `skills/`, the `assets/pal-*` files, `CHANGELOG.md`, the QuickJS `.wasm`, `playwright-core`'s
  `package.json`, the sandbox's `detached-worker.js`). `@namzu/telemetry` and
  `react-devtools-core` are listed as meant to be absent.
  What is verified where: the staging machine (Linux) starts the staged engine and checks every file
  and binding by presence, but cannot load the Windows bindings. It writes `packed-smoke.json` beside the
  staged project, holding the native packages that check found and the files it asserted, and copies
  `scripts/packed-smoke.mjs` next to the hook, so the Windows job (which has only the staged folder and
  no repository) works from the same lists. The Windows machine that builds the installer then runs
  `packed-smoke.mjs` from the after-pack hook, on the packed tree, when the build host is the installer's
  own platform: with the packed Electron executable as Node (`ELECTRON_RUN_AS_NODE=1`, a scratch home and
  `NAMZU_HOME` under the temp directory, every child bounded by a timeout and stopped by pid when it
  outlives it) it runs `resources/cli/dist/bin.js --version` and expects the CLI's version, starts
  `acp --desktop`, sends `initialize`, expects an answer and ends the input (an engine that does not
  exit is stopped and reported, not failed), loads each native package from `resources/cli` (sharp builds
  and reads a 1x1 image, oxc-parser parses `let a = 1`, the terminal binding is loaded and its
  `spawn` type read, no terminal is started), and confirms the files loaded by path exist in the packed
  tree. Any failure fails the packaging with a message naming what is missing, so a broken installer is
  never produced. On any other host the hook says it was skipped and why. What neither machine can
  prove is a person's install: the installer's own extraction, SmartScreen, antivirus, a path with
  non-ASCII characters, and the engine's first start from `%LOCALAPPDATA%`.
- What the installed app carries, and how packaging proves it. The main process is not bundled: it
  imports its packages by name from `app.asar`, so the archive must hold the whole run-time closure of
  `@namzu/sdk`, `@namzu/computer-use`, `electron-updater`, `ws`, `yaml`, `ignore` and
  `sherpa-onnx-node`, **including their peer dependencies** (`zod` and `@opentelemetry/api`, which the
  sdk imports in over a hundred files). `npm install` puts peers in the staged `node_modules`, but
  electron-builder lists the files to pack from `dependencies` and `optionalDependencies` alone and drops
  a package reachable only as a peer, so an app staged without the next step started with a
  missing-module error. `stage-installer.mjs` therefore reads the installed tree
  (`peerOnlyPackages`), finds every package that only a non-optional peer reaches, writes each into the
  staged `package.json` as a direct dependency, pinned to the version this workspace resolves (the
  installed version when no workspace package installs it), installs again and repeats until nothing is
  reachable only as a peer. The rule comes from the packages' own manifests, not from a list, so a new
  peer or a new import in a runtime package cannot slip past it.
  `scripts/check-packed.mjs` is the proof, run by the after-pack hook on every packed app whatever
  platform it is for (it reads files and starts nothing). It opens `app.asar` itself (header and unpacked
  files), resolves every `import`, `export … from`, `import('x')`, `require('x')` and
  `new Worker(new URL('x'))` of `dist/main`, `dist/preload` and each worker the way Node does (`exports`,
  `main`, `imports`, the node, import, require and default conditions, `node_modules` lookup upward),
  and follows each file it resolves to, so a package missing from the archive, a file an
  `exports` map names that is not packed, or a transitive package a dependency needs fails the build with
  one sentence per missing package. A require inside `try` or `.catch` is optional and only counted. It
  also fails when the header lists an unpacked file the disk does not have, when the worker or the speech
  addon's `package.json` is not unpacked (a worker thread cannot start from inside the archive), and, for
  `resources/cli`, when the engine's own chunks import a package the folder lacks. Bundled vendor chunks
  hold require strings no code path reaches (generated validators, a test runner's prompt helper), so for
  the engine only a missing package counts, except the ones `ENGINE_KNOWN_ABSENT` names with a reason.
  The scan also recognizes native loaders that probe a fallback package and require it inside a
  nested branch of the same try block, with a catch that records the failed attempt. A required
  import elsewhere in the same file still needs the package. The staging machine's
  `check-staged-cli.mjs` still checks for the target's native binding, and `packed-smoke.mjs` still
  starts it. The check also reads every `.node` and `.dll` outside the bundled Python and fails when one
  names a Visual C++ runtime DLL (`vcruntime140`, `msvcp140`, `vcomp`, `concrt`) that is not beside it,
  because a clean PC has none. Measured on the speech addon (`onnxruntime.dll`,
  `sherpa-onnx-c-api.dll`, `sherpa-onnx.node`) and on the engine's native bindings of this version: none
  imports the runtime, so nothing needs to be bundled; the Python build carries its own beside
  `python.exe`. The check is regression-tested against a hand-built archive and folders
  (`scripts/__tests__/check-packed.test.mjs`, `staged-peers.test.mjs`, and the hook in
  `src/main/installer-after-pack.test.ts`). Not proven here: a person's install on a PC with a Turkish or
  spaced user name, a redirected profile or SmartScreen and antivirus behaviour (the installer is
  unsigned), the Pal computer chain on a real PC, and that the kernel feed archive's engine loads its
  native bindings (its in-app self-check runs `--version` and `initialize`).
- The app icon is the pixel "N" of the wordmark in phosphor green on a dark rounded tile,
  generated by `scripts/generate-icon.mjs` (`pnpm --filter @namzu/desktop icon`) into
  `build/icon.png` (1024) and `build/icon.ico` (16, 20, 24, 32, 40, 48, 64, 128, 256, each
  drawn on its own whole-pixel grid, never downscaled). `electron-builder.yml` uses it for the
  executable, shortcuts, installer, uninstaller and installer header; the development app sets
  it as the window icon.
- `python/` is a standalone CPython 3.14 from python-build-standalone with `venv`, `pip` and
  `ssl` (the python.org embeddable zip has none of them). Local speech prefers it, then the
  Python Install Manager's `%LOCALAPPDATA%\Python`, then `python.exe` on `PATH`. The release,
  URL and SHA-256 are pinned in `scripts/stage-installer.mjs`, and `PYTHON-BUILD-STANDALONE.txt`
  and `LICENSE.txt` ship beside the interpreter. The pinned wheel and model hashes of local
  speech are unchanged.
  A clean Windows image has no Visual C++ runtime, so torch fails to load `c10.dll`; the
  speech installer therefore also installs the pinned `msvc-runtime` wheel into the venv and
  copies its DLLs into torch's own `lib` folder (the wheel alone is not enough, because the
  venv's `python.exe` is a launcher for the bundled interpreter).

- `pal-computer/` holds the manifest of the light Pal computer image (the `base` stage of
  `packages/sandbox/local-computer/Dockerfile`, see [Local Pal computers](../sdk/local-pal-computer.md#image-stages-and-the-bundled-light-image))
  and nothing else. The 323 MB archive is not in the installer: it is a release asset of its own on
  `desktop-latest` that the app downloads the first time a Pal's computer is needed (see
  [Pal computer on Windows](#pal-computer-on-windows)). The manifest is `manifest.json` with `revision`, `stage`,
  `imageRef`, `imageId`, `protocol`, `file`, `sha256`, `tarSha256`, `sizeBytes`, `compressedBytes` and `format`;
  it is the part that came with the installer, so the app trusts its digest and size, not what a host sends.
  `file` is the archive's release name, `namzu-local-computer-<revision>-<first 12 digits of sha256>.tar.zst`, so
  an archive with other bytes never has the name of one already published (installed apps name the archive they
  will download, and a release asset is never replaced).
  `stage-installer.mjs --pal-computer-image <archive>` checks the manifest against the archive (name, size,
  SHA-256, release name, `imageRef` of `namzu-local-computer:<revision>` so a test-tagged build is never carried) and
  stages the manifest only; without the flag a `README.txt` stands there and a Pal's computer cannot be set up.
  The installer is the size of the app without the image. Measured on 2026-12-02 for version 0.8.15 on Linux,
  staged without an image: 315 MB (`extra/cli` 152 MB, `extra/python` 65 MB), and packed with
  `electron-builder --win --dir` (`signAndEditExecutable=false`) it unpacked to 623 MB, of which `resources/` holds
  the app archive 47 MB, the CLI 122 MB, Python 65 MB and `pal-computer/` under 1 MB. The compressed installer was not
  built on that machine (the NSIS step runs on Windows), so its download size is not measured here; an installer
  that carried the archive was 503 MB against about 180 MB without it when 0.1.0 was measured. An older installer that still carries the archive beside its manifest works as before: the app loads
  that file and downloads nothing. The release workflow (`.github/workflows/desktop-release.yml`) handles the image
  in four places:
  - Its `image` job selects Docker's classic image store (proving it from `docker info`), runs
    `build-image.mjs --engine docker --stage base --tag namzu-local-computer:2 --format zst`, names the archive for
    the release (`scripts/name-pal-image.mjs`), and then reads the saved archive back with
    `packages/desktop/scripts/check-pal-image.mjs archive`. That check fails unless the archive is an
    OCI layout (`oci-layout`, `index.json` with one manifest, Docker `manifest.json`) tagged `namzu-local-computer:2`,
    the digest of its config blob equals `manifest.imageId`, and the config carries `manifest.protocol`. The app refuses
    a loaded image whose id differs from `manifest.imageId`, and Docker's containerd image store reports a manifest or
    index digest as the id, so without this a published installer could be rejected on every PC.
  - The `stage` job passes the archive and manifest to `stage-installer.mjs --pal-computer-image`, then runs
    `check-pal-image.mjs manifest` on `extra/pal-computer`, which must hold exactly the manifest.
  - The `package` job runs the same manifest check on `out/win-unpacked/resources/pal-computer` before the installer
    is uploaded, so an installer that names no archive, or that still carries one, is never published. That path is
    derived from `electron-builder.yml` and has not been seen on a runner; the job lists `resources/` first so the
    log shows the real layout.
  - The `publish` job uploads the archive, and a copy of the manifest beside it, to `desktop-latest` before the
    installer, so the feed never holds an installer that names an archive that is not there. An asset with the
    same name must have the same size or the job stops; an asset is never replaced. It keeps the two newest
    archives, one for each installer the feed keeps, and removes older ones.
    A dispatch with `dry_run` builds and checks everything, keeps the installer as a seven-day artifact and skips
    `publish`. Dispatch a dry run first and install that installer on a Windows PC before the first real release.
  - Each release rebuilds the image from the moving `node:22-bookworm-slim` tag and unpinned `apt` packages, so its
    id changes every time and no two releases are byte-identical. The checks prove an archive matches its own
    manifest and is structurally what the app loads; they do not prove it matches an image tested earlier. The job
    log prints `docker version`, `docker info` and the base image digest, and the manifest it writes is the record.
  - The first dry run has to show what reasoning cannot: that `wslc load -i` accepts a Docker-saved archive (the
    format matches `wslc save` output, which the check enforces, but no run has loaded one), that the loaded image
    id equals `manifest.imageId` and its protocol label equals `manifest.protocol`, that the runner's Docker really
    used the classic store, that `win-unpacked/resources/pal-computer` is where the check looks, and that GitHub's
    asset host answers the app's resumable download. See the
    [Local Pal computers](../sdk/local-pal-computer.md#image-stages-and-the-bundled-light-image) notes. A cold-store
    load (not only the warm 2.4 to 6.6 s) must still be measured before a first-run time is promised.

Build it with a staged copy, which `scripts/stage-installer.mjs` writes outside the
repository (it refuses a folder inside it). Run `pnpm -r build` first.

```sh
# WSL or Linux: stage the flat project (under 2 minutes, 260 MB of resources)
node packages/desktop/scripts/stage-installer.mjs "$STAGE"
# Windows: build the installer from the staged copy with Windows Node (about 2 minutes)
cd %STAGE% && npm install --save-exact electron-builder@26.17.0   # once, in a tools folder
node tools\node_modules\electron-builder\cli.js --win nsis --x64 --publish never ^
  --config electron-builder.yml --config.electronVersion=44.5.1
```

The staged runtimes (`extra/cli` and the app's own `node_modules`) leave out files a running
program never reads: source maps, `.d.ts`/`.d.cts`/`.d.mts` declarations, `*.test.*` files and
README, CHANGELOG and HISTORY notes (licence and notice files stay, and the `typescript` package is
kept whole because its compiler reads its own declaration files). Counted with `du` and `find` on a
Linux run of `scripts/stage-installer.mjs` for 0.2.7, before and after the change, the whole staged
tree went from 433 MB in 31,835 files to 337 MB in 17,559 files, and `extra/cli` from 320 MB in
27,665 files to 225 MB in 13,588; a copy of this many small files is what an
installer on NTFS with a virus scanner spends its time on. The staged CLI was run from the
staged tree (`--version`, and `acp --desktop` answering `initialize`) to check it still boots.

`--config.extraMetadata.version=<n>` builds a test version for update tests; never edit the
version by hand. electron-builder drops a `node_modules` folder given to `extraResources`,
so `scripts/installer-after-pack.cjs` copies the CLI's after packing. The result for 0.1.0 is
`Namzu-Setup-0.1.0.exe` (about 179 MB; it was 503 MB while the installer carried the Pal computer image) with its blockmap.

### App updates

`electron-updater` leaves the installer it downloaded in `%LOCALAPPDATA%\namzu-updater\pending` after the
update is installed, about 500 MB for each. When a check finds nothing newer (`onUpToDate`),
`clearInstalledPending` (`src/main/updater-cache.ts`) removes the pending installer, and its
`update-info.json`, whose version is not newer than the running one. A pending installer that is
newer (downloaded, not installed yet) stays, and so does `installer.exe` beside the `pending`
folder: it is the copy the next differential download is built from. The feed, the channel and the
file formats are unchanged. A removal is recorded as `update_cache_cleared` with the number of files.

The installed app updates itself with `electron-updater` (`src/main/updater.ts`), driven
by a state machine of `disabled | idle | checking | available | downloading | ready | installing | error`.
It downloads on its own unless **Download updates automatically** is off in Settings (then a
found update is `available`: the update button (in the sidebar foot, or in the rail while the sidebar is collapsed) offers **Download**, and nothing is
fetched until it is pressed; turning the setting back on takes an offered update at once),
never installs on quit (`autoInstallOnAppQuit` is off) and never
downgrades. The first check is 30 seconds after launch and then every four hours; a failed
check is quiet (a diagnostic, and **Check for updates** stays in Settings ▸ Updates, never a
dialog).

An installed build reads its feed from `resources/app-update.yml`, which `electron-builder` writes
from the `publish` block of `electron-builder.yml`: the generic provider on
`https://github.com/bahadirarda/namzu/releases/download/desktop-latest/` (the rolling release described
under [Releasing the installer](#releasing-the-installer)), with `useMultipleRangeRequest: false`
because GitHub's asset host does not answer multi-range requests. Builds always run with
`--publish never` (the generic provider cannot upload); the files are uploaded by
`.github/workflows/desktop-release.yml`.

The environment can still name a feed, for development and the clean-machine test.
`NAMZU_UPDATE_FEED_URL` names a generic `http(s)` folder holding `latest.yml`; the GitHub provider is
used only when `NAMZU_UPDATE_PROVIDER=github` and `NAMZU_UPDATE_GITHUB=owner/repo` are both set.
An installed (packaged) build accepts an environment feed only on loopback (`localhost`,
`127.0.0.1`, `[::1]`) or the GitHub provider for `bahadirarda/namzu` (or `cogitave/namzu`, the earlier address), because updates are
integrity-checked but not yet signed; any other value is ignored. A development build
accepts any `http(s)` feed.
A build with neither an environment feed nor a provider in `app-update.yml` has no updater and
shows nothing (`disabled`); Settings ▸ Updates then says "This copy can't update itself. Install the
latest version once to turn updates on." That is every installer built before the feed was baked in:
it needs one manual reinstall, after which updates arrive on their own. Settings reads "Not checked yet."
until a check has run, then "Up to date." or "Update available: version X." for a build with a feed; the
"Last checked" line keeps counting while the section is open.

A feed that answers 404 for `latest.yml` (the rolling release has no installer yet, or does not
exist) means "no Desktop release published yet": the state stays `idle`, nothing is shown, and only a
diagnostic is written. Any other failure keeps the quiet "Update check failed" behaviour.

Installing is always the person's choice and never interrupts work. **Restart now** runs the
install gate: it is refused while a turn is running, queued or admitting, a permission is
pending, background work reports running, a dialog other than the update dialog is open in
any window, someone typed in the last three seconds, or a Pal computer is open. A refused
restart is remembered and tried again every three seconds until the gate is clear, and
**Later** forgets it; an update the person never confirmed is never installed because the
app went idle. When the gate is clear the app runs its own graceful shutdown (the runtime,
local speech, the computer stream proxy) to completion and only then calls
`quitAndInstall(true, true)`, so the installer never starts over a running runtime. If the
shutdown fails the update stays `ready` and nothing is installed; if the installer refuses
to start after the runtime stopped, the app relaunches itself. Tabs, drafts and settings
come back from the profile after the restart.

When an update is ready a small download button appears in the foot of the open sidebar, at the far end of
the row after Settings (and directly above Settings in the rail while the sidebar is collapsed; tooltip
"Update ready — restart to install"; one polite announcement when it first appears).
Clicking it opens a dialog with **Restart now** and **Later**; while installing it reads
"Installing update / Namzu will restart when installation finishes." with a bar that is
indeterminate ("Preparing…", then "Installing…") because the installer reports no progress,
and it ignores Escape. When a restart is blocked the dialog is titled "Waiting to restart" and its first line
names what it waits for ("Waiting for the reply to finish", "…for you to finish typing", "…for you to close the open
dialog", and so on), above the full list of reasons. A download in progress shows its real percentage. The desktop
preview (`/preview?update=ready|available|downloading|installing|waiting`) draws every state without
an updater; `research/updater-20261008/shots.mjs` captures them in both themes.

The installer is **unsigned** (no `publisherName`). Windows SmartScreen shows "Windows
protected your PC / Unknown publisher" on the first run; choose *More info*, then *Run
anyway*. Updates are then checked by sha512 only, not by signature.

### Releasing the installer

Desktop versions come from changesets. A change to the app adds `.changeset/<slug>.md` with
`'@namzu/desktop': patch` (or `minor`); merging it makes `release.yml` open the "chore(release):
version packages" pull request, which bumps `packages/desktop/package.json` and writes its
`CHANGELOG.md`. Never edit that version by hand. `@namzu/desktop` is `private`, so changesets
versions it but never tags or publishes it to npm (the config's `privatePackages` default,
`{ version: true, tag: false }`, is what is wanted, so `.changeset/config.json` is unchanged), and
`stage-installer.mjs` copies the version into the installer, so the installer's version is that field.
A version is never reused: the feed would change bytes under a number people already run.

After the version pull request is merged, the owner starts **Desktop release**
(`.github/workflows/desktop-release.yml`, `workflow_dispatch`, refused on any branch but `main`)
with the version as input, which must equal `packages/desktop/package.json`. Three jobs, the same
split as the local build above: `stage` (Linux) builds the workspace and runs `stage-installer.mjs`;
`package` (`windows-latest`) unpacks the staged project and runs the pinned `electron-builder` with
`--win nsis --x64 --publish never` and `CSC_IDENTITY_AUTO_DISCOVERY=false`; `publish` (Linux, the
only job with `contents: write`) checks that `latest.yml` names exactly that version, installer and
sha512, refuses a version already on the feed, creates the rolling release `desktop-latest` once (a
prerelease, `--latest=false`, so the repository's "Latest" stays an npm package), uploads
`Namzu-Setup-<version>.exe` and its blockmap, and uploads `latest.yml` last so the feed never names a
missing file. It then names the release `Namzu Desktop <version>` and writes its notes
(`packages/desktop/scripts/feed-release-notes.mjs`, built before anything is uploaded from a
read-only checkout of the same commit): what the app is, the setup file's name, size and SHA-256,
the changelog sections newer than the newest installer already on the feed (read before the upload)
up to this version, and, while `electron-builder.yml` names no publisher or certificate, a note that
Windows warns before the first run. A version missing from `CHANGELOG.md` stops the job before the
upload. It keeps the installer and blockmap of the previous version (a differential download
needs the old blockmap; without it the app downloads the whole installer) and removes older ones.
The workflow is not part of the `ci.yml`/`release.yml` gate parity.

The installer is unsigned, so anyone who can write to that release can ship an update to every
install; restrict who has `contents: write`, and sign the installer before wide distribution.

### The install smoke

`.github/workflows/desktop-install-smoke.yml` (**Desktop install smoke**) runs on a pull request or push to
`main` that changes `packages/desktop`, `packages/sdk`, `packages/cli`, `packages/computer-use`,
`pnpm-lock.yaml` or `scripts/kernel`, and on dispatch. It exists because an app can build, pass every unit
test and still stop at start on a clean PC: Desktop 0.8.14 did, with `ERR_MODULE_NOT_FOUND` for `zod`
from `app.asar`, since nothing installed the installer or started the packed app.

`stage` (Linux) and `package` (`windows-latest`) repeat the release workflow's steps and build the same
unsigned NSIS installer, without the Pal computer image manifest (the installer carries no archive, and the smoke never reaches the first-use download). Then `install-smoke` runs on one fresh
`windows-latest` machine per account, with `packages/desktop/scripts/install-smoke.ps1`:

1. installs with `Namzu-Setup-<version>.exe /S` for the account, waits for the installer process to exit
   (bounded) and checks the install folder, `resources/app.asar`, `resources/cli`, the uninstaller and the
   per-user uninstall entry;
2. starts the installed `Namzu.exe` with a throwaway `NAMZU_HOME`, `NAMZU_NETWORK=off` and one saved
   project folder in `projects.json`, so the engine starts with no click and no key. Before that it asks
   the installed engine for the Pal list directly (`acp --desktop`, `namzu/pals/list`, another throwaway
   home) and fails with the engine's own message if the answer is an error instead of an empty list;
3. polls the app's own log, `%APPDATA%\Namzu\logs\desktop.ndjson`, up to 240 seconds, until it holds
   `window_shown`, `cli_started` and `engine_ready`. Each poll fails the run at once if the process has
   exited, if the log holds `startup_failed`, `unhandled_error`, `ipc_failed`, `cli_closed`,
   `cli_transport_failed`, `renderer_load_failed`, `renderer_process_gone`, `renderer_failed` or
   `project_restore_failed`, or if an error dialog of the app or Windows Error Reporting is on screen;
4. takes a screenshot of the window, closes the window, stops the app by its process id if it does not
   exit by itself, and checks the log has no `unhandled_error` or `shutdown_failed`;
5. uninstalls silently and checks the app files and the uninstall entry are gone and the app data folder
   was kept.

The accounts are `plain` (the runner's own) and `turkish`, a new standard local account named
`Test Kullan<dotless i>c<dotless i> <S with cedilla>` run as a scheduled task of that account
(`install-smoke-as-user.ps1`, which gives it the batch logon right and builds its profile), so the install folder, the app data folder and the Namzu
home all hold a space and Turkish letters. A task has no screen of its own, so that account's screenshot is
best effort and comes out blank (a window composed by the GPU does not paint itself into a bitmap), so
that account's evidence is the log, while the plain account's real screenshot is required. Each uploads `install-smoke-<account>`: `smoke.log`,
`result.json`, `logs/` (the app's two log files) and the screenshots.

What it does not prove: SmartScreen's "unknown publisher" page and antivirus on a person's PC (the
installer is unsigned and nothing here runs a real antivirus or the browser's download check), a machine
with a different region, language or a redirected profile folder, a first run with a network, the
updater, the Pal computer image and the engine on WSL, or what a person does after the window opens.
It proves that a freshly installed app starts, shows its window and starts its engine on a clean Windows
machine, for a standard account and one whose path is not plain ASCII.

The release workflow (`desktop-release.yml`) runs the same two checks as its `install-smoke` job on the
very installer it is about to publish, the one that carries the Pal computer image manifest, and `publish` needs
both to pass. A dry run runs them as well, so a dry run proves the installer it keeps.

### The same check in a Windows Sandbox

The CI smoke runs on a machine nobody uses. For a check on a real desktop, `packages/desktop/scripts/windows-sandbox/`
holds a one-command run in Windows Sandbox (Windows 10/11 Pro, Enterprise or Education with the "Windows Sandbox"
feature on). From a PowerShell prompt on that PC:

```powershell
powershell -File packages\desktop\scripts\windows-sandbox\start-sandbox.ps1
```

`start-sandbox.ps1` writes a configuration from `namzu-smoke.wsb` (the scripts folder read-only, an output folder
writable, networking on, clipboard, printers, audio and video off), opens a fresh sandbox, and waits for
`result.json`. Inside, `sandbox-smoke.ps1` downloads the current installer named by `latest.yml` on the
`desktop-latest` release (checking its sha512), or uses one you pass with `-Installer C:\path\Namzu-Setup-<version>.exe`
(copied in, never run from your folders), and runs `install-smoke.ps1` on it with the screenshot required: the
same install, start, `window_shown` / `cli_started` / `engine_ready` log events, failure events, stop and
uninstall as the CI smoke. `result.json`, `smoke.log`, `sandbox.log`, `window.png` and the app's logs are
left in the output folder, printed at the end; the sandbox itself is thrown away when its window closes.

What it proves beyond the CI smoke: the installer is judged by SmartScreen and Windows Defender as on a new
computer (an unsigned installer's "unknown publisher" page, or a quarantined file, shows in the log and the
screenshot), on a real desktop session with a screen, a GPU-composed window and a network, with the download
itself part of the run. It does not prove an upgrade over an existing install, a different region or a
redirected profile, a managed computer's policies, or what a person does once the window is open. Nothing in CI
runs it.

### Computer use on this PC

Desktop starts the engine as `namzu acp --desktop`. The assistant’s system prompt names Namzu Desktop as its host. In the transcript, delegated work is labeled with the task description when available. In this mode, the engine answers consent questions (plugin install, marketplace add, MCP approval, settings writes) from what its stdio says, so it refuses to start in a process a running session started (the session-child marker), such as a model's own shell, and a session's shell command that runs it is refused before it starts by the command-line floor (a guard, not a sandbox: a detached process with a cleared environment is not seen, and on Windows and macOS clearing the marker alone is enough; see [Permission layers](permission-layers.md)). That path mounts the host `computer_use` tool, so an agent in a Desktop conversation can look at and drive this PC the way the terminal can (`packages/cli/src/commands/acp.ts`, `CliAcpRuntimeOptions.computerUse`). A plain `namzu acp` client gets it too when the person turned computer use on, with nobody to ask: anything that needs a person is refused at once (see [Computer use settings](computer-use-settings.md#every-entry-point-reads-it)). Nothing about the approvals changes: the first look at the screen in a conversation is asked about, every action still follows the conversation's permission mode, and the host's `Escape` stops it. A conversation with a Pal keeps the Pal's own computer behind the same tool name and does not also get the PC's. When this device cannot offer computer use (the helper did not start, or the provider cannot return images), the tool is listed with the reason and the agent says so when it is asked. When an application needs the real keyboard and mouse for a moment while you are using them, Desktop shows a card, "Let <app> use your keyboard and mouse for a moment?", with two answers, "Allow this app" and "Not now". It travels as the permission request `namzu acp` already sends (a call named `screen_moment`, marked `alwaysAsk`; `packages/cli/src/commands/acp-screen-question.ts`), so "Allow for this conversation" never answers it and the card offers no such choice: Desktop never answers it for you. A yes is remembered by the foreground ladder for that application until the conversation ends (`packages/computer-use/src/foreground/ladder.ts`), so the same application is not asked again, and another application is. Enter and Esc both say "not now" (you are probably typing), and only Ctrl+Enter or the button allows it. As in the terminal, the question has no timeout of its own: it stays until you answer or the reply stops; when nobody can answer (the connection fails) Namzu waits for a still moment instead, and a stopped reply counts as no. The retry of a paused reply does not carry this channel. This is separate from the Pal computer below.

#### One question per application, the working pill, and what the model saw

Computer use in Desktop asks about an application, not about each click.

- **An application is asked once.** The agent tells Desktop which application a computer action works on (the window a window screenshot is bound to, the window under a click on the display, the window in front for keys and text; `computer` on each call of the permission request, `packages/cli/src/commands/acp.ts`, `describeComputerUseCall`). The first action in an application that this conversation has not allowed raises one card in place of the action's own: "Allow Namzu to use Notepad in this conversation?" with **Allow**, **Allow once** and **Deny**. Allow keeps the application for the conversation: its later actions are answered without a card. Allow once answers this step only and keeps nothing. Deny refuses, tells the agent the person did not allow the application, and keeps nothing. The conversation's yes is Desktop's to keep (`src/main/computer-grants.ts`); the engine is only ever told one plain yes, so its own "approve all" is never set by this question. A batch can act in more than one application (`computer.apps` lists each, `computer.app` is the first): the conversation's yes for one covers only that one, and the card asks about each other application in the batch. A yes is for the whole application, every window in it (a browser's yes covers every site open in it, and the card says so). On a computer where the engine cannot name windows (Linux and macOS today) the whole screen is the application, and the card says "the screen".
- **What is still asked.** An action the agent marks "asked every time" (the first look at the screen in a conversation), and an action whose own words say it closes, deletes, sends or submits (a key such as Alt+F4, Ctrl+Q or Delete, or a control whose name or intent says delete, discard, don't save, send, submit, close, pay, in English or Turkish; `ComputerUseTool.consequence`), keep their ordinary card in an allowed application, with the reason. Namzu's own window is never an application the agent may be allowed into, so it cannot answer its own question. The screen question ("Let X use your keyboard and mouse for a moment?") is answered by Desktop for an application the conversation allowed, and asked as before for another.
- **Full access** shows no application card: the permission mode already says yes. The first call that works in each application is listed in the conversation as a row, "Using Notepad".
- **Visible and revocable.** The conversation's details (the list icon at the top right) list the applications used, mark the ones allowed, and offer "Take back" for each; the next action in a taken-back application asks again. Grants are held in memory for the conversation while Desktop runs; closing the application ends them.

While a computer action runs in another application a small **pill** stays on top, near the top centre of the screen the pointer is on (`src/main/working-pill*.ts`). It says "Namzu is using Notepad" and the last step in a few words, and has **Stop**, which stops the conversation's turn exactly as the stop button does. When a question about the computer is waiting, the pill grows to hold it with Allow, Allow once and Deny, so the main window is never needed. It is shown only for computer work: it goes away when the turn ends, when the agent goes on to other tools, or when the agent works in Namzu's own window. It is a window that cannot be focused and is shown without activating it, so the application being driven keeps the keyboard; it is made with window content protection on, which leaves it out of screenshots and recordings so the agent neither sees nor clicks it. Windows (10 version 2004 and later) and macOS honour that; Linux has no such facility, so there the pill may appear in the agent's own screenshots (it is small and sits at the top edge). `NAMZU_PILL_CAPTURABLE=1` leaves the protection off, only so a picture of the desktop can show the pill. A question that is not about the computer (a command, a file change) is answered in the main window.

Each computer call that returned a screenshot shows what the model received as a small picture under its row, with the click point marked when the call clicked; a click opens it large and Escape closes it. The engine makes the picture small (720 pixels on its longest edge) and sends it as a `namzu/session/computer-frame` notification, one per call, beside the usage and outcome ones; Desktop keeps the newest eight per conversation and lets older pictures go, and a conversation reloaded from history shows none.

When a turn that drove the computer ends on a question, or asks something that needs the main window (anything the pill cannot answer) while the agent is driving the computer, and Namzu's window is not focused, the window is moved above the others without taking focus and its taskbar button flashes, once per wait; it arms again when the person focuses a Namzu window. A question in a conversation that never used the computer in that turn does not move any window; the ordinary notice covers it. The pill sits on the screen the pointer is on, which is where the agent's clicks have just moved it. A minimised window only flashes. On Windows, which drops a background program's request to move above the application in front, the window is made topmost and let go again, which puts it above the ordinary windows without activating it.

### Pal computer on Windows

On Windows a Pal's computer runs on Microsoft's Linux container support, as Namzu's own light
Linux, and Namzu sets the PC up by itself; the person never installs an engine. At start Desktop
sets `NAMZU_PAL_COMPUTER_ENGINE=wslc` unless the person already chose an engine, and, when
`resources/pal-computer/manifest.json` exists, `NAMZU_PAL_COMPUTER_BUNDLE` to that folder, so the
runtime takes the image from the manifest (`packages/desktop/src/main/pal-computer-env.ts`). Off
Windows nothing is set: Docker stays the default and the Docker help stays as it was.

**The image is downloaded the first time it is needed.** The installer carries the manifest only, so a PC that has
not loaded the image yet has a plan with a `download-image` step before `load-image`. The Pal row shows it like the
rest of setup: the consent sentence names the size ("download and prepare Kiro's computer (323 MB to download, ...)",
no Windows permission), pressing the action starts it, the row shows "Downloading Kiro's computer · 120 MB of 323 MB",
and then "Preparing Kiro's computer...". Setup downloads `namzu-local-computer-<revision>-<digest>.tar.zst` from
`https://github.com/bahadirarda/namzu/releases/download/desktop-latest/` into `%LOCALAPPDATA%\Namzu\setup\image\`
with the same resumable downloader that fetches Microsoft's WSL package (`packages/sandbox/src/local-virtual-computer/setup/download.ts`):
an interrupted download continues from the bytes already on disk with a single `Range` request, accepted only when
the answer starts at the byte asked for; network trouble and 5xx answers retry with growing waits; a 4xx answer
stops at once. The size and SHA-256 are the manifest's, so a file that is the wrong length or has the wrong digest is
deleted and fetched once more from the start, and a second failure ends setup with a plain sentence ("The
downloaded Pal computer did not check out. Try again.") and the row's *Try again* action. The loaded image's id is
checked against `manifest.imageId` as before, and the archive is deleted once the image is in the engine's own store,
so the 323 MB is on disk twice for a few seconds, not for good. A PC that already loaded the image (the record
`image.json` and the engine agree) has no such step and downloads nothing; an installer that still carries the
archive beside its manifest loads that file and downloads nothing.

Main drives the same CLI as the runtime (`ELECTRON_RUN_AS_NODE`, as its own short process) with
[`namzu computer status | setup | stop idle --json`](computer.md), parses the JSON lines (partial lines,
noise and unknown fields are skipped) and publishes one `PalComputerSetupState` to every window
(`namzu:pal-computer-setup`; `palComputerSetup(fresh?)`, `runPalComputerSetup(planId, palId?)` and
`restartPc()` on the desktop API). The state is read when the app starts, when a Pal's panel opens
and after a run, and reused for five seconds otherwise. The renderer never supplies what runs:
`runPalComputerSetup` takes a plan id only as a confirmation, and main runs it only when it is the id
of main's own latest check; any other id is refused, the plan is checked again and nothing is passed
to the CLI. Desktop keeps a record of the plan the person accepted (its steps and the time, in
`pal-computer-setup.json` in the profile folder) and clears it once the PC is ready.

What the Pal computer row says follows the state; the status text is the quiet action, as for every
Desktop action (no outline or filled buttons, no dialog):

| State | Status at rest | On hover or focus | Under the row |
|---|---|---|---|
| Ready | unchanged ("Offline", then "Starting…", "Connected") | "Start Kiro" | none |
| Only the bundled Pal computer has to be added | "Offline" | "Start Kiro": pressing it is the consent | none; status reads "Preparing Kiro's computer…", then "Starting…" |
| Something downloads or needs Windows' permission | "Needs setup" | "Set up and start Kiro" | one sentence (what Windows will add, the download size and about how long in brackets, then that Windows asks permission once and that a restart may be needed) with the text actions "Set up and start" and "Not now" |
| Running | "Checking this PC…", "Downloading Linux support · 120 MB of 351 MB", "Turning on Windows features…", "Installing Linux support…", "Preparing Kiro's computer…", "Continuing setup…" (one at a time) | none | none |
| Restart needed | "Restart to finish setup" | "Restart now" | "Namzu continues by itself after you sign in again." |
| Permission declined | "Needs your permission" | "Try again" | "Setup needs your permission." |
| No administrator | "Needs an administrator" | "Try again" | "Setup needs an administrator. Ask one to approve, or try again." |
| Failed | "Setup did not finish" | "Try again" | a plain sentence and a Details fold with the plain detail |
| A start that did not work out (setup ended with no answer, or the computer could not start after setup) | "Offline" | "Try again" (or "Start Kiro" when only setup stopped) | "Setup stopped before it finished." or "Kiro's computer could not start. Try again.", a Details fold, and one failure toast ("Kiro's computer could not start" always; "Setup stopped before it finished." only when the row is not showing it) |
| Blocked (virtualization off in the startup settings, an organisation policy, the Windows version, the processor, Namzu needs an update, the image missing from this copy) | "Offline" | none | a plain sentence, and a Details fold when there is one |

"How to set up" is the explanation and recovery place on Windows, collapsed by default: what Namzu
does, why Windows asks permission and may restart, how to turn virtualization on in the startup
settings, and the organisation-policy text. The Docker help and its "Get Docker Desktop" button do not
appear on Windows. A toast appears once when setup completes ("Kiro's computer is ready"), never per
step. A failed setup, a missing administrator or a required restart ("Restart your PC to finish
setting up Kiro's computer.", a plain sentence with no button: the row keeps the one "Restart now")
is toasted only when the person cannot see the row saying it: the Pal's card is closed, another page
or tab is in front, the window is not focused, or the row shows something else at that moment.
The waiting-message Start follows the same states: with only the image to add it runs setup and then
starts the Pal. When setup is needed, the receipt under the message offers no Start of its own; it
points at "Set up and start Kiro" on the Pal computer row.

"Restart now" runs `shutdown.exe /r /t 0` only on that click, and only while the state says a restart
is what setup waits for. Before a run that may restart, Desktop passes
`--resume-command "<Namzu.exe>" --continue-pal-computer-setup` to the CLI, which registers it to run
once at the next sign-in. A launch with `--continue-pal-computer-setup` (also through the single
instance path) opens the window, checks the PC and continues without asking again only when every
step of the new plan is in the consent record and none of them is elevated or downloads (the Pal computer image's download, whose size was on the plan the person agreed to, is the one exception); anything else
shows the ordinary row states. The row reads "Continuing setup…" meanwhile.

If the Pal computer was added to Linux support before Desktop kept a record of it (a reinstall, or a wiped profile folder), pressing Start does not stall: the setup run notices the PC is already ready,
writes the record, and the Start goes on. A setup that finds the PC changed under its plan checks again
and either goes on (ready) or says "Setup stopped before it finished."; the row never falls back to a silent "Offline".

Restart and resume are covered by unit tests and a scripted CLI only. Neither the "Restart now" click nor the sign-in
resume has been run on a real Windows PC yet (a restart or a Windows permission prompt was out of bounds
for the trials so far); treat both as unproven until someone runs them on a disposable machine. What a
resume command with spaces in the program path looks like when it reaches the setup is checked by `computer/run.test.ts`.

The consent record is a one-day agreement: an older record, or one left by a run that was declined or
failed, never lets Desktop continue by itself. The Linux machine for Pal computers stops by itself: when no Pal computer has run for 10 minutes
(Desktop watches the computer states it shows) it calls `computer stop idle`, which refuses while
anything runs, and it calls it once when the app quits and no Pal computer runs and no setup is running (the quit-time call gives up after 5 seconds and stops the child, so a Linux machine that does not answer never holds the app from quitting or updating). Reading a Pal computer's status never starts that machine on Windows (readiness comes from what
setup recorded, not from a probe), so a Pal panel that polls while open cannot bring it back. Only an end-to-end run or a trial started with its own `--user-data-dir` (an installed app never has one)
may shorten the delay, through `NAMZU_E2E_PAL_COMPUTER_IDLE_MS`; `NAMZU_E2E_PAL_COMPUTER_SETUP=1` lets
such a run stand in for Windows with a scripted CLI (`e2e/computer-stand-in.mjs`,
`e2e/ux-pal-computer-setup.test.mjs`).

The host is told which app it serves. At `initialize` the app sends `clientInfo: { name: 'namzu-desktop', version }`
where `version` is the app's own, read with `app.getVersion()` when the app starts; it was once a fixed `0.1.0`.
A test fails if a version literal returns to the client. The host does not compare it with anything: whether a
feature is on still comes only from the methods the host lists.

### The engine the app runs

The engine inside the installer is not the only one the app can run: in a build that carries a signing key the
app fetches a newer one by itself, checks it, and starts it the next time a project opens, with the one
inside the installer as the fallback. What it checks, where the files are, the setting **Keep the engine up
to date** and what a managed computer may block are on [Desktop engine updates](desktop-engine-updates.md).
The first signing key is listed, so a packaged, installed app does it; an app that is not packaged (a
development run, a preview) does none of it unless it is handed a feed address, and a build with an empty
key list does none of it, so Settings and About read as they always did there. The first engine arrives after
the first signed description is published; until then both screens stay quiet.

### Updates to the programs Namzu works with

Namzu Desktop updates through the state machine above. Codex CLI, the second external engine
(`claude-code`) and a standalone `namzu` on `PATH` are other people's programs, installed by other means, so they have a separate,
smaller mechanism in `src/main/engine-updates.ts`: it finds out that one is behind, and when the
person clicks **Update** it runs that program's own update command in a terminal tab they can
watch. It never installs by itself.

**What is checked.** For each program Namzu runs `<program> --version` directly (no shell, no
PowerShell; an npm `.cmd` shim goes through Command Prompt on one fixed line, because Node will not
start it otherwise; 8 seconds, hidden window) and asks the registry for the package's `latest`
(`GET https://registry.npmjs.org/<package>/latest`, only the `version` field, only a plain
`x.y.z`, never an alpha): `@openai/codex`, `@anthropic-ai/claude-code`, `@namzu/cli`, and `@namzu/sdk`, the engine
the bundled command line carries (asked the same way, kept in the same cache, and shown only in About; it has no row). The first
check is 30 seconds after launch, then every four hours, and a check that finds the cache
(`engine-updates.json` in the profile folder, `checkedAt` per program) newer than four hours skips
the network at launch. Offline, a timeout or an answer that is not a version is quiet: the last answer
stays, nothing is shown, and an answer older than seven days never produces a badge. Installed
versions are read at launch without waiting for the network. `NAMZU_ENGINE_REGISTRY` names another
registry base (a packaged app accepts only loopback), and `NAMZU_ENGINE_FIRST_CHECK_MS` (at most 30,000)
shortens the first delay; the end-to-end flows use both with a stand-in registry.

**How each was installed** is read only from where its program is, never guessed:

| Method | Where | The command a click runs |
| --- | --- | --- |
| `npm-global` | under `%APPDATA%\npm`, the npm prefix's `bin`, a `node_modules/@openai/codex` (and the other two packages) after following links, or a Windows `.cmd` shim that names the package it starts (so a custom prefix is read too) | `npm install -g <package>@latest`, with `npm.cmd` on Windows, never `npm.ps1` |
| `native` | `claude-code` in `~/.local/bin` | `claude update` |
| `standalone` | Codex under `~/.codex/packages` | `codex update` |
| `bundled` | the app's own command line, when no `namzu` is on `PATH` | none: it updates with the app, or by itself where the build carries a signing key ([engine updates](desktop-engine-updates.md)); then the row names the engine that runs now and says it keeps itself up to date (a newer one in the registry is said in the row and in About, see below) |
| `unknown` | anything else (Homebrew, winget, scoop, a download) | none: the command is shown with **Copy** |

**The update.** A click (never anything else) is refused while that program has a reply running,
queued or waiting for an answer in a conversation, or has a live engine terminal tab ("Close the
Codex CLI tab first."); nothing is stopped for the person. Otherwise Namzu ends its own idle
servers for that engine (`namzu/harnesses/release` to each project's host, because a running
`codex.exe` cannot be replaced on Windows), then opens a shell tab titled **Updating Codex CLI** in
the pane and a trusted project in front (the host starts terminals in a project folder, so none open without one; the
row then shows the command with **Copy**), running exactly that command. The person stays in Settings: the row
shows **Updating…** with a **Show terminal output** link that brings that tab to the front, and the row settles
to Up to date or Update failed by itself. The tab stays after the command ends so its output can be read. When it ends
Namzu reads the version again, drops every stored model list of that engine, emits
`model-catalogue-updated` so open pickers read again, and toasts "Codex CLI updated to 0.162.0".
An exit code of zero with the same version reads "Updated, but the installed version is still
0.154.0. Another copy may be earlier on PATH (<path>)."; any other end reads "Update failed — see
the terminal" with a **Try again**; on Windows output naming `EBUSY` or `EPERM` says to close other
Codex windows and retry, and `EACCES` says the install needs administrator rights. Namzu never
elevates and never changes the npm prefix. Open conversations keep running their old process until
they restart, and the row says so.

**Where it runs.** The update tab starts in a trusted project's folder (the terminal host refuses any folder outside a project), where npm still reads that folder's `.npmrc`; an npm update therefore passes `--registry=` with the registry the check used, which a project file cannot override. One update runs at a time, and the engine is checked for activity again after its servers stop.

**Where it shows.** Settings ▸ Updates lists the three programs under the app's own row (name,
`installed → latest`, how it was installed as a muted note, "The update runs in a terminal tab you can watch."
(the command itself only where the person must run it and uses **Copy**), and
**Update**, **Updating…**, **Up to date** or **Check failed**). The download button (in the sidebar foot, or in the rail while the sidebar is collapsed) appears
when any program is behind, labelled "Updates available. Open Settings to update" followed by the names of the programs
that are behind, and opening Settings ▸ Updates; the app's own *ready* state keeps priority over it.
The engine view of the model popup adds "Update available (0.162.0)" under an engine that is behind
and a small dot on the engine chip. Once per new version a quiet toast says "Codex CLI 0.162.0 is
available" (versions found together share one toast, "Updates available for <name> and <name>", so
none hides behind another) with **Update…**, which opens Settings ▸ Updates; which window announces is decided in
main, so two windows do not both toast. The renderer API is `engineUpdates()`, `checkEngineUpdates()`,
`updateEngine({ engine, groupId, projectId? })` (the command always comes from main, never from the
window), `claimEngineUpdateAnnouncements()`, `onEngineUpdates` and `onEngineUpdateNotice`.
Screenshots are in [`research/engines-20261009/`](../../research/engines-20261009/).

### Clean-machine test

`research/windows-sandbox-20261008/run.sh <v1.exe> <v2.exe>` tests the installers in a fresh
Windows Sandbox (6 GB, no GPU, networking on, an installer folder mapped read-only and a
results folder writable). It copies the inputs to `C:\namzu-sbx`, opens the sandbox, waits for
`done.json` and closes it. Inside, `run.ps1` installs v1 silently (`/S`) and
`driver.cjs` runs under a renamed copy of the installed Electron as plain Node, drives the app over
CDP and writes one JSON receipt per check plus screenshots: first launch, opening and trusting
a folder, a free Zen reply with no key, local speech (install with the bundled Python, then
one sentence checked for 24 kHz mono 16-bit PCM, contiguous frames, duration and level), the
updater (a static feed of a v2 build served from inside the sandbox, found and downloaded by v1, installed
through the real badge and dialog, the app relaunched as v2 with its draft and projects intact)
and a silent uninstall that keeps the profile. `make-feed.mjs` writes the generic
`latest.yml` for a build; a v2 is the same build with `--config.extraMetadata.version`.
The driver runs from a copy because the installer stops and replaces every `Namzu.exe`.

## Run from source

Install and build the workspace, then launch with the checkout's built CLI:

```sh
NAMZU_DESKTOP_CLI="$PWD/packages/cli/dist/bin.js" pnpm --filter @namzu/desktop start
```

Without `NAMZU_DESKTOP_CLI`, the app runs the installed `namzu` command. It checks
for desktop host support at initialization and reports an incompatible CLI.
`NAMZU_DESKTOP_CLI` is a main-process executable entry setting, never a renderer
argument or model input. On Windows the installed `.cmd` shim is invoked through
a fixed `namzu acp --desktop` command; project paths are passed as process cwd.
Closing first ends CLI stdin so session and guest cleanup can finish. After a
five-second grace period, Windows force-stops only the still-live owned CMD
process and its descendants with `taskkill /pid /t /f`, then awaits process
closure. It never kills by executable name. A failed OS stop rejects and can
be retried; an already-exited wrapper PID is never targeted. Protocol output
and retained stderr diagnostics use separate UTF-8 stream decoders.
The desktop retains ownership when shutdown fails, blocks new work and reports
the failure. On Windows and Linux its final window stays open until shutdown succeeds;
close it again to retry. A disconnected metadata or project client remains in
the shutdown set until its process closure is confirmed.
The app is not yet distributed through native installers or auto-update.

On Windows PowerShell, select the built CLI entry without a Bash assignment:

```powershell
$env:NAMZU_DESKTOP_CLI = (Resolve-Path .\packages\cli\dist\bin.js).Path
pnpm --filter @namzu/desktop start
```

On Windows, the desktop-owned Node child selected by `NAMZU_DESKTOP_CLI` adds
`--use-system-ca` before the entry point when its embedded Node supports that
flag. This includes Windows trusted roots alongside Node's bundled roots and
inherited `NODE_EXTRA_CA_CERTS`; certificate and hostname verification stay
enabled. An explicit CA option in inherited `NODE_OPTIONS` is preserved, and
unsupported runtimes keep their existing trust behavior. The installed `namzu`
command and standalone CLI trust defaults are unchanged.

When a Pal's computer cannot start, the app never shows the host's developer wording
(a Dockerfile path, an image tag, an engine command). It says what is missing: a Pal's
computer needs Docker Desktop or Podman, installed and running (the help offers **Get
Docker Desktop**; it never points at a document or names an image), and chatting works
without one. A stopped Podman machine, a remote or unregistered engine
and any other failure that names a path get their own plain sentence. The computer row's
status text (**Offline**, **Starting…**, **Connected**) is itself the quiet action: at rest
it reads the status, and on hover or keyboard focus the same spot reads **Start *name***
or **Stop computer**, with the same font and footprint (no layout shift) and no outline
button; its accessible name is the action and a hidden live region keeps announcing the
status. The row offers no Start while messages waiting already offer one, when Docker
Desktop or Podman is missing, or while the computer starts; the status is then plain text.
**This computer** ("Where Namzu is open") sits directly under the Pal's computer, and the
notes follow both rows. **Take over** on the computer page says "Offline. Start the computer to take over."
while the computer is off. There is one Start, named for the Pal: with messages waiting it
reads them, and it starts the computer first when that is needed (the host's
`namzu/pals/inbox/start` does both), so the page never offers "Start computer" beside "Start
*name*". The Desktop asks for the computer's state together with the inbox
(`palComputer`); when no container engine or image is available, or a Podman machine is
stopped, Start is switched off, the page and the offer under a sent message say so in one
sentence ("*name*'s computer cannot start yet: it needs Docker Desktop or Podman, and neither is
ready on this computer.") and **How to set up** opens the setup steps. The state is read again
when the window is focused, so installing or starting Docker or Podman and coming back switches
Start on without reopening the Pal. A card that is not
connected also says "Chatting works without a computer." under the two computer rows.

Pal computers inherit the CLI's local-engine settings from this native host.
The default is Docker. If this device uses an existing local Podman machine,
set `NAMZU_PAL_COMPUTER_ENGINE=podman` and its verified local machine/connection
settings before launching, or `NAMZU_PAL_COMPUTER_ENGINE=wslc` for Windows' own container CLI, as described in [Local Pal computer](../sdk/local-pal-computer.md).
Starting a renderer development server alone does not configure that native
host or start a Pal computer.

### Native Windows development snapshots

A copied development runtime must contain the complete CLI dependency graph.
Copying only the CLI and SDK while retaining older provider package junctions
can load two SDK registries and fail with `Unsupported provider type: zen`
before a model request starts. Keep one source checkout and deploy its built
main process, preload and renderer together; preserve the application's userData.

The research helper `research/runtime-desktop-20260930/prepare-windows-reused-consumer.mjs`
accepts a built WSL checkout, an existing compatible native consumer fixture and
a fresh Windows Temp snapshot directory. It copies every Namzu package in that
fixture, derives runtime assets from each package's `files`, and requires native
external dependency versions matching the checkout's installed dependencies.
`--check` performs preparation checks without writes. `--refresh-unlinked` is
limited to a matching snapshot that has not yet acquired dependency links.
Run the generated `link-native.mjs` using native Windows Node: it materializes
external package files, rebuilds internal junctions inside the new snapshot and
refuses split SDK roots. The result is a local runtime fixture, not an npm
installation or a native distribution. The
[coherence receipt](../../research/runtime-desktop-20260930/artifacts/development-source-consolidation-native-windows-safe-20261005.json)
records the actual Windows graph and isolated Zen registration check.

### A computer that is not set up, and reads that fail

The Pal screen reads the Pal's computer (`namzu/pals/computer/status`) every second while its page is
the one being watched and every five seconds otherwise, and slows down after failures (doubling to a
minute). Whether it asks again depends on what the computer said
(`packages/desktop/src/renderer/computer-read-pace.ts`):

| What the read found | Next read |
|---|---|
| Ready | the ordinary pace |
| Stopped | the ordinary pace: a Pal's own turn can start it |
| Unavailable for a reason that can pass (the read threw, or the engine answered but not usefully) | slower each time, to a minute |
| Unavailable because the PC lacks what the computer runs on (the container engine or its image, a stopped Podman machine, Linux support on Windows) | none: the screen reads once, shows one setup card, and stops |

A stopped read starts again only for a reason the person can see: Start was pressed, setup started or
finished (the setup state changed), the window came back into focus, or Refresh was used. The same
test (`computerNotSetUp`) parks the read and decides the card, so a parked Pal always has its card; on a PC
where Namzu offers to set Windows up, the Pal computer row is the surface instead. The card on the Pal
computer page is a labelled region that says what the computer is ("A private desktop where the Pal
can open apps and files, kept apart from yours."), the one action (Get Docker Desktop, a button the
keyboard reaches and the focus ring marks), and what it costs ("about 1.2 GB of disk for the computer
image", from one constant, `PAL_COMPUTER_IMAGE_BYTES`, which a test checks against the byte count on
[Local Pal computers](../sdk/local-pal-computer.md)). When the notice is a stopped Podman machine the card
(and the line in the Pal panel) says so ("Start your Podman machine") and offers no download. Before
this, an engine-less PC was read every five seconds for as long as the window stayed open.

Three reads used to be logged with the reason `unclassified` and shown as "That didn't work". They now
have a named reason and one plain sentence, shared by the log and the screen
(`packages/desktop/src/shared/named-failures.ts`): `undo-status-invalid` ("Namzu could not tell which files
this reply changed. Close this and open the conversation again."), `undo-status-unavailable`
(log only: an undo status that could not be read leaves the card as it was, so this sentence has no
place on screen and promises no retry), `settings-unavailable` ("Saved message settings could not be loaded. Try again.", in the message row),
`provider-not-configured` ("This model is not set up yet. Open the model list to set it up, or choose
another model.") and `provider-setup-unavailable` (in the model row). A read that has a message of its
own is named by the message; one that failed without saying why is named by the read it was.

A read that fails (the undo status, the message settings, the model settings) is asked once more when
the connection of the project that read it comes back (`ReconnectRetry`; the undo status in the main
process for any project, the message and model settings in the window for the project it has open), never on a timer. Other windows and projects
that are not open read afresh when opened. The undo retry is forgotten when its conversation closes and
dropped when its project is removed. A second failure is left to the person and their Try again. The repeating
reads follow the same rule: the activity panel's task list slows from two seconds to a minute and stops after four
failures in a row (it starts again, and reads at once, on a reconnect, a manual refresh or the window
being focused), the Pal start question stops asking a Pal whose inbox read failed four times until the
window is focused again, and the pull request look in the composer's row does the same on focus or
when the window is visible again.

### Diagnostic logs

The native host records startup, unhandled main-process failures, renderer
load/process failures and error-level renderer console reports, CLI transport
and stderr diagnostics, failed CLI
requests, unavailable capability notices, and failed IPC calls. An error
caught and displayed by the interface is still recorded at the native IPC
boundary. Pending observation requests cancelled by an explicit owned transport close are
expected cancellation; unexpected exits and OS shutdown failures remain failures.
An asynchronous turn whose successful RPC envelope carries `stopReason: error`
also creates a failure record, without recording its returned history.

Use **Help → Open diagnostic logs** in the native application menu, or
**Ctrl+Shift+L** (**Cmd+Shift+L** on macOS). The files
are `logs/desktop.ndjson` and `logs/desktop.previous.ndjson` inside Electron's
normal application `userData` directory. A trusted native renderer can also
call `window.namzu.diagnostics()` to inspect the exact file paths and whether
storage is available. This method is absent in the browser design preview.
No log destination override is taken from the renderer.

Each NDJSON record has a fixed event/body, severity, timestamp, process
instance and namespaced attributes. CLI request failures include the fixed
method, connection and request correlation, numeric RPC code when supplied,
and recognized failure reason or OS code. For example,
`docker-engine-or-image-required`, `podman-machine-stopped`,
`provider-not-configured` and `model-catalogue-unavailable` identify actionable
failures. A saved project folder that cannot be reopened at start is recorded as
`project_restore_failed` with `project-folder-missing`,
`project-folder-unreadable` or `project-folder-not-a-directory`; one folder
failing never stops the others from being restored. A window's read of providers, harnesses,
attachments or draft settings for a project that is still waiting its turn,
is missing or failed to open is answered empty instead of failing, and is not logged as
`ipc_failed`. Unrecognized errors retain their safe type and `unclassified`
reason. Raw stderr, error messages/stacks, prompts, tool inputs/results,
credentials, project paths and URLs are never stored. Renderer reports include
only a fixed failure kind and numeric source position.
Startup records include the platform and selected local engine, including
`default-docker` when `NAMZU_PAL_COMPUTER_ENGINE` is absent.
Complete CLI stderr lines retain the SDK structured or standard pretty logger's
recognized `debug`, `info`, `warn` or `error` level. Unknown stderr is a diagnostic
warning. INFO/debug output has no failure attributes; the words `JSON` or
`protocol` alone do not establish a protocol failure. Split UTF-8/line chunks
are reassembled with a bounded buffer, and a final partial line is recorded on
stream closure. Raw body and attribute content still remain excluded.

An external engine's start is recorded as `engine_timing` at INFO: the engine
(Codex or the second external engine), the step (`open` or `models`) and, as whole
milliseconds, `spawnMs` (until the operating system had created the process, where
antivirus scans show), `initializeMs`, `modelListMs` and `totalMs`, with `reused`
when a process that was already running served the step. The CLI measures them and
returns them with `namzu/harnesses/list`, `namzu/harnesses/select` and
`namzu/providers/models`; main records them and ignores nothing else in those
fields. No path, model id or account detail is part of a record.

A model settings read superseded by an owned provider or engine selection is
still rejected by the metadata fence. It records `ipc_superseded` at INFO with
the method, request correlation and fixed `conversation-settings-superseded`
reason. Only the main process's typed selection invalidation receives this
classification; connection, project, authorization and provider failures remain
errors, including wire errors with a matching name or message.

An expected condition that the person is told in words (a conversation that moved or changed, a
tab not open here, a project not yet trusted, a window that is closing, a Pal that is busy with a change)
is thrown by the main process as `ExpectedHostAnswer` (`src/shared/expected-host-answer.ts`). The handler
wrapper answers it as an envelope `{ __namzuExpectedHostAnswer: true, message }` instead of rejecting,
so Electron prints no "Error occurred in handler" line, and the preload turns the envelope back into an
`Error` with the same message, so the renderer code and the sentence do not change. The diagnostics file
records it as `ipc_expected` at INFO. A real fault (an unreadable engine answer, a disk error, a
malformed request) is still a plain `Error`, still rejects and is still logged as `ipc_failed`; the
end-to-end log check stays strict about it. An end-to-end test (`e2e/ipc-expected-answers.test.mjs`)
proves it through the real `ipcMain.handle`: two refusals reach the window with their usual sentence and no
handler-error line, the diagnostics file holds `ipc_expected` for each, and a malformed request still
rejects and is still logged.

Answered as an expected condition: the conversation, project, Pal and attachment state refusals in the
operator ("Open this conversation first.", "Trust this folder first.", "Wait for this Pal's changes to
finish.", "That conversation is not open.", "Stop this conversation's active work before ..."); the
workspace refusals while a tab moves or a window closes; every confirmation that expired; the Pal
communication refresh prompts; the terminal ones ("That terminal is not open."); a folder that has gone;
the limits a person reaches in normal use (a message that is too long, a full queue or draft store, more
than eight attachments, a file that is empty, too big or cannot be attached); what this computer lacks
(no editor, browser pane, terminal or program for a file); a Pal computer's setup preconditions; a
project that is still connecting or has background work when it is removed; the voice and listening
preconditions (consent, setup, a closed session); and a missing engine capability ("Update Namzu ...").
Two cases that look alike are kept apart. The recording sheet's Send after its recording expired or was
discarded ("Your recording expired before it was sent. Record again.") and a second start while one runs
("A recording is already running.") answer as expected conditions; the recording's own faults still fail:
a picture that cannot be taken (`The screen could not be captured.`, which the recorder counts and reports
as "Screenshots are failing." after three in a row, so no handler sees it), a window that cannot be hidden
from the pictures (returned to the chooser as its failed answer) and a malformed `recordingStart` request
("Invalid recording request."). A reply that was replaced while it waited to start ("Speech request was
superseded.", from `localSpeechSpeak`) answers as an expected condition; the window already drops it, and the
install errors that `local-speech.ts` compares are matched by the shared constants `VOICE_NEEDS_PYTHON` and
`VOICE_PARTIAL_FILES`, not by loose text. The engine-update check under `src/main/kernel/` never rejects (it
returns a `CheckResult`), and the extension page bridge answers the page itself, so neither reaches a
registered handler.

Still rejects, and is still logged: input and ownership checks ("Invalid ...", "Unknown ...", a window
acting on something that is not its own), an answer from the engine this app cannot read, an engine action
that was not confirmed or a failed read or write (the saved-data validation, a trusted-folders list that cannot
be read or written, a voice download or removal that fails, the operating system failing to open a folder or
page), and storage faults. A trusted-folders list another window is saving, and removing the voice while it is
still downloading, answer as expected conditions.

Each file is bounded to 512 KiB; rotation retains one previous file. A burst
above 200 records of one event per second produces one rate-limit record, then resumes in
the next second. Files/directories request owner-only POSIX permissions;
Windows uses the application's userData directory permissions. Redirected log
files/directories are refused; each write checks the original directory's
canonical identity again. Storage failure remains visible through the
diagnostic metadata and cannot replace the original operation failure.

### Live interface development

The development CSP permits the exact local reload connections and local Blob
workers used by Vite reconnection. The bundled renderer retains its production
policy.

```sh
NAMZU_DESKTOP_CLI="$PWD/packages/cli/dist/bin.js" pnpm --filter @namzu/desktop dev
```

The development runner serves the renderer through a loopback Vite server,
watches the native TypeScript code and opens Electron against that server.
Renderer changes appear automatically without rebuilding the application.
CSS updates keep the current page; component updates may reload it. The native
host still owns conversations, admitted work and drafts during a renderer reload.

For a separately launched native window, `pnpm --filter @namzu/desktop dev:renderer`
starts the server and native compiler without launching Electron. Set
`NAMZU_DESKTOP_DEV_URL=http://127.0.0.1:5173/` in that window's host environment.
Only unpackaged development hosts admit an explicit HTTP loopback root URL.
Packaged applications load their bundled renderer; native IPC keeps its sender
and main-frame checks in either mode. The development CSP permits the local
reload connection; the bundled renderer retains its restrictive production CSP.

Open `http://127.0.0.1:5173/preview` in a browser to review the same interface with
clearly labelled sample projects and conversations. This development-only
preview keeps changes in memory and has no access to the CLI, credentials,
filesystem or live tasks. Use the native development window for actual work.

Add `?connect=slow` to hold the first sample project in connecting for 3 s,
`?connect=error` to fail it (Try again fails again) or `?connect=untrusted` to open
it ready but not yet trusted, so each project state can be reviewed.

### Opening a folder

A project starts as not trusted and connecting; the CLI reports its real trust
only after it starts, which can take seconds on Windows. While connecting the
stage keeps the sidebar and tabs, stays blank for the first 400 ms, then shows
a small spinner and "Opening *name*…"; the trust gate never appears for it. "Make
this your workspace" with **Review folder access** shows only for a project that
connected and is genuinely not trusted. A folder that fails to connect shows
"Couldn’t open this folder", the error text once and **Try again**, which
reconnects it through the same path as the banner's Reconnect. Pal and chat
workspaces keep their previous failure handling. The main process still trusts
nothing early. [Proof](../../research/project-connecting-20261008/README.md).

**Going back to a project by its name.** Clicking a project's name in the sidebar shows the empty conversation kept for it. That conversation may be a tab behind another one, or no tab at all once a newer conversation replaced it (a hidden strip closes the empty one). The pane brings it to the front first (`bringDraftToFront`: it joins the pane as a tab, or is activated if it is already one) and closes the tabs it replaces as a sidebar row would. The message box is off while the tab in front is a different conversation from the one shown, so without this step a project opened by its name after a new conversation in it could not be typed in. Proof: `e2e/ux-first-run-project-typing.test.mjs` (a first run, each way a project is added, with the tab strip hidden and shown). Right after a restart the project row is drawn a little before the project's conversations are listed (the catalogue can read as ready from an empty project list); a click in that gap used to find no untouched conversation and made another one. `createProjectDraft` now waits (`catalogue-wait.ts`) until the catalogue was read for the projects now known. `e2e/ux-sidebar-tabs-terminals.test.mjs` clicks the row at once after a relaunch and expects the tab count not to grow. The conversation listing that fills the catalogue must end in a state that renders no further: a read that learned nothing (no project read, a list outcome already recorded) hands React the same catalogue and the same outcome map, because `mergeConversationCatalogues` and `noteListing` once built a new array and a new map every time. While a start was still reading its first project and a tab was not yet in the catalogue, the listing read nothing, answered with new state, rendered, and ran again until React stopped it with "Maximum update depth exceeded" (minified: error #185), which showed in the end-to-end flow `a split made in a narrow window stacks instead of overflowing` when the window was slow. Proof: `mergeConversationCatalogues` returns its input when nothing changed (`pal-navigation.test.ts`).

Folder access is asked inside the app, never in a native message box. A folder
chosen in the app's own folder picker is trusted by the main process right after
the pick with no second prompt: the pick is the consent, and main captures it,
never the renderer. A broad folder is the exception: a drive root, the home
folder itself, or a system folder (the Windows directory, Program Files and
ProgramData with everything under them, the roaming and local application-data
roots, `/etc`, `/usr` and the like; the list is data in
`src/main/folder-access.ts`). Main does not trust it, and it does not add it
either: the pick answers with a pending folder (`pending: true`, no project id,
nothing in the sidebar or in `projects.json`) that carries a `broadFolder` kind
and a one-time token bound to that exact canonical path and window, valid for
five minutes. The renderer shows an in-app dialog over a dark, blurred scrim
("This is your whole drive … Prefer a project folder.") with **Allow anyway**
and **Choose another folder**; **Allow anyway** sends the token to
`trustFolder`, and main opens and trusts the folder only when the token is
unspent, unexpired and matches the window. A used, expired or foreign-window
token is refused, and cancelling leaves no trace. A folder that is already
known but untrusted (restored, opened by path, created by the CLI) keeps the
gate; **Review folder access** opens the same in-app dialog, and its
confirmation is consent captured by the renderer, since the person already added
the folder. A known broad folder is answered with a token first (`trustProject`),
so it takes the broad dialog too.

A picked folder that holds settings able to run code on their own gets the same
kind of in-app consent. Main looks, without running anything, at the folder's
settings files, `namzu.config.json`, `.namzu/settings.json`,
`.namzu/settings.local.json` and the earlier `namzu.config.local.json` (the
sections `hooks`, `mcpServers`, `plugins`, `permissions`, `permissionChecks`,
`sandbox`, `web`, `additionalDirectories` and `profiles`; an unparseable file
counts, each finding names its file, and the two local files are listed once
when they hold the same settings, as the engine reads them once), and at `.namzu/plugins` and
`.namzu/commands` (links are not followed; the list is data in
`src/main/folder-settings.ts`). When it finds any, the pick does not add the
folder: main answers with a pending folder (`pending: true`) that carries
`riskySettings.found` (plain-language labels), `riskySettings.details` (the
commands, servers and names behind some of them) and a one-time token bound to
the canonical path and the window, valid for five minutes. The dialog "Trust
this folder?" quotes the folder's name, says what was found in plain words ("a
Namzu settings file that can start programs", "2 tools it can start (MCP
servers)", "commands that run by themselves at set moments (hooks)") and has a
**Details** disclosure that shows the real hook command (read through a group of the [common hook shape](../sdk/hooks.md#a-hooks-block-in-the-common-shape) to the hooks inside it; an `http` hook as `POST <address>`, a `prompt` hook as its question) and each server's
command or address. Details never carry environment values; a URL loses its
query and credentials, anything that looks like a token or password is shown as
`…`, and a list stops at eight lines (`safeLine` in `src/main/folder-settings.ts`).
**Trust and open** sends the token to `trustFolder`, and only then does main open
the folder, trust it and save the project list. Every trust (`trustFolder`, `trustProject`, a folder
made from scratch) also ends with a `connection` event carrying the trusted view, to every window: an
answer can reach the asking window before the connection event main sent while opening the folder,
and the window keeps the view of the last event it applied. **Cancel** adds nothing. A known
untrusted folder with such settings answers its confirmation with a token the
same way, and a broad folder keeps the broad dialog. An ordinary folder is
still trusted at once. The project's first conversation is made right after the answer, and the message box stays disabled until it is in front, so a message cannot be sent into a conversation that is about to be replaced and its permission card is never left in a tab behind.

A folder that was trusted but whose automatic settings have changed since asks
again on its next connect; see
[Trust again when automatic settings change](#trust-again-when-automatic-settings-change).

**Add new project** is a two-item menu in the sidebar (empty state and workspace
menu), the File menu, the welcome screen, the composer's
project chooser and the command palette. **Start from scratch** has main create
`Documents/Namzu/New project` (`New project 2`, `New project 3`… when the name is
taken; the folder is made without `recursive`, so two windows cannot share one),
run `git init` there when git is on the PATH (a missing or failing git never
fails the creation), trust it (a folder main created is its own consent) and open
it, and a one-line notice says where ("Created “New project” in ~/Documents/Namzu.", the
home folder as `~`, a long middle cut with an ellipsis and the full path as the tooltip) with
**Show in folder**. A failure reads "Couldn't create a new project: *message*". The
folder is named after its leaf. A project's **…** menu has **Rename project…**: it changes the name Namzu
shows (kept in `project-names.json` in the profile folder, by folder path; an empty name brings the
folder's own name back) and never the folder, so rename the folder itself in the file manager and use
**Locate folder** on the "Folder not found" row (see
[A project whose folder is gone](#a-project-whose-folder-is-gone)). **Use an
existing folder** is the folder picker above, and Ctrl/⌘+O still opens it.

A conversation without a project shows ideas that need no files ("Explain something",
"Draft a message", "Plan a task"), and once a conversation exists without a project the sidebar's Projects
section shows an **Add new project** row (the same two choices as the **+**) instead of a bare heading; the
chat workspace does not count as a project. A project whose folder held nothing the person made when it
connected (empty, or only `.git` and files a file manager adds; `ProjectView.emptyFolder`) shows ideas that
fit an empty folder, "Plan a project", "Create a first file" and "Describe what you want to build", instead
of "Explore this project" and "Review a change". A project that was just added,
or selected, and is trusted lands on its home at
once with the heading "What should we work on in *name*?" and the composer
focused, as soon as the composer is enabled; chats and Pal workspaces keep
"What would you like to work on?" (with no second wordmark: the sidebar carries it). Headings wrap
balanced (`text-wrap: balance`), so a long project name never leaves one word alone on a line. File lists in the project (the Files panel) sort names in the app's language: Turkish names
order ç, ğ, ı, ö, ş, ü after c, g, h, o, s, u, and "ışık" and "isik" stay two names.
A project leaves Namzu through [Removing a project](#removing-a-project).

## A project whose folder is gone

If a saved project's folder no longer exists at launch (moved, renamed, deleted or on a drive
that is not mounted), the project stays in the sidebar instead of vanishing: it shows its name,
"Folder not found", **Locate folder** and **Remove**; the row shares the other rows' grid and
13 px type (the small size of [the type scale](#the-type-scale)), with the warning and the buttons under the name. Main keeps it as a `missing`
project (no connection, listed in `projects.json` so it survives the next launch). **Locate folder** opens the
folder picker, and the folder it finds takes over the project's id, so its saved conversations
come along; the new folder goes through the normal pick checks and asks for trust like any other.
**Remove** forgets the saved project, its conversations and drafts in Namzu and touches nothing on
disk. A missing project is left out of Recents and the command palette. The composer's project chooser still lists it, dimmed, marked "Folder not found" and not selectable, so the person sees why it is not offered.

The open tab keeps the conversation's own title from its saved view (not "Conversation"), and the Pals
section of the sidebar says "Couldn’t load your Pals." with **Retry** if the list cannot be read instead of
offering a first Pal.

A folder that vanishes while its project is open gets the same screen (“*name*” can’t be found, **Locate folder…**,
**Remove project…**), and **Locate folder…** relinks it the same way. A name a person gave sits in curly quotes wherever it is inside a sentence on that page, and in the accessible names of the sidebar row's **Locate folder** and **Remove** buttons.

Main answers a draft (attached files, saved message choices, text draft) only for a project it has registered, and the start opens projects one at a time, so a project the window is told about first is still `connecting`. The pane reads none of its drafts until its project has connected (it shows the connecting stage meanwhile), so no read is made that cannot succeed and no banner is drawn for it; a read that fails after that shows **Saved message settings could not be loaded** with **Retry setup** at once. A conversation list that is refused is read once more before anything is said, and a restored tab waits for its project's list.

A restored tab whose project folder is gone shows that project's own page (its name, **Locate folder…**, **Remove project…**) and keeps its own title; no "could not be loaded" banner sits over another project's page.

## Errors that reach the screen

Every error a person reads goes through one function, `plainError(error, context)` in `shared/plain-error.ts` (`renderer/plain-error.ts` re-exports it, so the main process uses the same mapper): Electron's "Error invoking remote method '…':" prefix, class names such as `TypeError:`, stack lines and operating-system codes never appear. A sentence the product wrote for a person passes through; a known failure becomes one plain sentence with a next step ("That file or folder no longer exists. Choose another one."); anything else becomes "Couldn’t *the action that failed*. Try again." and the cleaned original is reachable only behind **Details** in the banner. The banner (`ChatErrorBanner`) applies the same cleaning to any message it is handed, so a raw error cannot reach it by mistake. Developer sentences thrown in the main process (the runtime connection, terminals, voice installation and cleanup) are written for a person at their source.

**Engine failures carry a code.** The engine words its own refusals in plain sentences and attaches a stable code as the JSON-RPC error's `data.code` (`no-provider`, `connection-closed`, `folder-not-trusted`, `conversation-in-other-folder`, `conversation-opening`, `message-not-sent`, `too-many-messages`, `permission-mode-needed`). `RuntimeClient` keeps it on the error (`engineCode`), and `engineFailureText` words the failure by the code first; an older engine that sends only its old sentence is matched by that sentence and reads the same. A code this Desktop does not know falls back to the engine's sentence. The native boxes for a failed start or stop (`main/native-failure.ts`) say "Namzu couldn’t start" or "Namzu couldn’t close cleanly" with a sentence first and the original under "Details:", and the support-folder box says "Couldn’t open the support folder". A static test (`shared/plain-words.test.ts`) fails when a sentence in the files that own on-screen wording carries a word a person should not read (session, ACP, protocol, LLM, credential, exit code, token, MCP, admitted, mailbox).

**A validation error becomes one sentence.** An engine error that carries validation detail (an issue list with `"code": "invalid_type"` and a `"path"`, "Invalid input: expected …, received …", `ZodError`) never reaches the screen as written. `plainError` shows "Namzu couldn’t use the value for “compaction.threshold”. Check that setting, then try again." when the issue path names the setting, and "Namzu got a value it couldn’t read. Check your settings, then try again." when it does not; the raw text stays behind Details. `ensurePlain` applies the same rule to a sentence that arrives already built.

**A reply from a newer engine is read, not refused.** Each reader of an engine reply ignores keys it does not know and drops one row it cannot read instead of failing the list: the task list (`shared/task-protocol.ts`), the provider list, the Pal inbox, the undo status. A closed set that gained a member reads it as the explicit `unknown`: a task status draws as a step that has not started, a provider state says "Status not known", a Pal message phase or source says it is not known. Undo is the careful case, because it changes files: a turn that cannot be fully read offers no undo, a file action it does not know is shown as a conflict (never touched), and a file result it does not know is read as skipped (nothing claimed changed). A live input in a state it does not know is left out of the status, so the message counts as not confirmed, never as delivered; a background job in a state it does not know makes the whole count `unknown` rather than understating it. A reply that is not the expected shape at all (a list that is not a list) still fails, in a plain sentence.

Picking a folder that is gone says "That folder no longer exists. Choose another folder." and opens no tab; a folder Namzu cannot read says so with the next step.

Attachments name the file and the limit in one size style (`shared/format-size.ts`: "12 KB", "1.2 MB", rounded up, never KiB or MiB): "“big.txt” is 6 MB. Text files can be up to 128 KB. Choose a smaller file.", "“bin.dat” can’t be attached. Namzu reads images and text files.", "You can attach up to 8 files to one message." The same style is used for the voice download and the 4 MB copy limit. A Pal that was created but did not start says "*name* was created, but Namzu couldn’t open it." with **Retry**, **Dismiss** and **Details** (the raw cause), and the first-run welcome that asks for a name is not shown for a Pal that exists.

A model or engine list read that a newer choice overtook is never an error and never leaves the model button on "Not available": the main process waits for the choice to settle and reads again against the current selection (`readCurrent`, `Operator.rereadCurrent`), a read whose connection was replaced runs once more against the new one, and a choice that a later choice replaced answers with what is selected now. The window has no message matching and no retry loop of its own.

## When a conversation needs you

While no Namzu window is focused and a conversation is running with an approval card or a question waiting (a question is a request like any other, carried by the `ask_user_question` call, so it counts through the same rule as the sidebar's "Approval needed" and "Question waiting" marks; a stopped turn does not count), Desktop shows a count on the app icon and flashes the taskbar or dock once; moving from one Namzu window to another does not flash. It uses the platform's own mark: the macOS and Linux icon badge (`app.setBadgeCount`) with one dock bounce (`app.dock.bounce('informational')`) on macOS, and on Windows a small taskbar overlay with the count drawn on it, described to screen readers as "N conversations need you", with one `flashFrame`. `setBadgeCount` is not used on Windows, where it does nothing. A finished reply that nobody has read is the separate unread marker and never counts here, and a Pal's conversation does not count.

The logic has two parts. `src/shared/attention-state.ts` is pure: given each conversation's running flag and number of waiting asks it returns the ids that need the person. The operator in main computes it from the same projection the transcript uses and reports it whenever a conversation starts or stops running, gains or loses a waiting ask, or goes away; `src/main/attention-signals.ts` applies it. It flashes only on the change from nothing needing the person to something, not on every event or every added count, and lets go of the badge, the overlay and the flash as soon as a window gains focus, nothing needs the person, or the setting is turned off. Losing focus with something still waiting signals again. The count and flash are the quiet path; the system notification below is a separate one with its own settings. There is no keep-awake.

**Settings > Notifications > On this computer > Draw attention when a conversation needs you** turns the badge and flash off (`attentionSignals` in `desktop-settings.json`, default on). The count follows the two levels below: a conversation waiting on an approval counts unless *Permission requests* is Off, one waiting on a question counts unless *Questions* is Off, so *Badge only* and *Banner* both draw it and *Off* does not (`countedForAttention` in `main/index.ts`; the operator reports the waiting ids split by the `ask_user_question` call, `attentionChanged(ids, { permission, question })`). Only the pure state, the controller with a fake window and app, the overlay pixels and the settings round trip are covered by tests; no real taskbar or dock was driven.

### A question the agent asks you

The agent can ask you a question, the way the terminal does: `ask_user_question` is mounted for every ordinary Desktop conversation (not a Pal's, and not a background or scheduled run, which have nobody to answer), and the question is drawn as a card directly above the message box, in the place and with the sizes of the approval card (see [the request for permission's numbers](#the-request-for-permissions-numbers); the card is `renderer/composer-question.tsx`, its rules are in `renderer/question-card-model.ts`). The engine session gets `questions: true`, which mounts the tool, tells the model to ask with it and never through the shell ("the shell has no keyboard"), and lets a tool server's request for input (MCP elicitation) use the same card. It does not turn on what the terminal's `askUser` brings with it: agents are not run in the background by default, there is no narration tool and no `!` line.

What the card shows:

- **One question at a time.** The band holds the question's header (or "Question 2" when it has none) and, for a batch of up to four, a pager (back, "2 of 3", next). The question is under the band in 14 px at weight 500.
- **Choice rows**, each a number to press (a checkbox for a multiple choice), the option, a line for its description and, on the one the model recommends, the word "Recommended" in a small outlined chip. A chosen row has a stronger ring and a check, so no state is colour alone. An option's `preview` is shown as text under the rows while that option has the focus.
- **Other** is the last row when the question allows it (`allowFreeText`, on by default): it opens a box for the person's own words. On a single choice it replaces the pick; on a multiple choice it sits beside the others. Blank words are not an answer.
- **Skip** (the quiet button at the left, Esc) and **Send** (Ctrl+Enter, Cmd+Return on macOS) or **Next** on all but the last question. Send stays off until at least one question has an answer, and it waits out the same short click guard as an approval's Accept.

Keys, working from anywhere in the card: Up and Down move between rows, Left and Right between questions, a digit 1 to 9 picks that row, Enter (the main key and the number pad's, which both say `Enter`) presses the focused row, and in the box for words goes on to the next question (Shift+Enter is a new line), Ctrl+Enter sends every answer at once, and Esc skips the card and leaves the reply running (the window's own Esc, which stops the reply, never sees it). In the box for words, with something written, the first Esc only leaves the box and keeps the text; the next one skips. A question the app cannot read (a text over 2,000 characters, more than 24 choices, more than 12 questions) shows no card and is answered as skipped, so the reply is never left waiting. A single choice is its own answer: it moves on to the next question, or on the last one the focus goes to Send, which still has to be pressed. A card that opens takes the keyboard unless the person was in the middle of a message.

What the model reads back is the tool's own result ([Asking the user a question](../sdk/user-questions.md)): the labels chosen, one line per question of a batch, the person's words as `in their own words` or `Additional note`, and "did not answer" for a skip. Words typed in the card go to the model and into the conversation record, so the prompt tells the model never to ask for a password or a secret there.

The question travels as a waiting request of the conversation, so the rest of the app reads it with no new rule: the sidebar row says "Question waiting" (the call is named `ask_user_question`), the icon count, the flash and the system notification count it under *Questions* in Settings > Notifications (the row is drawn now), a stopped turn does not count, and the transcript row says "Asked you a question" instead of the raw call. A question is never an approval: a yes or a no from an approval card, the pill or a mode change is refused for it (`respondPermission` throws "This is a question"), and a mode that approves open cards leaves it open. The wire is in [the optional methods table](#optional-operator-wire-methods) and [Question notices](#question-notices). A stop of the reply while a question waits closes it on both sides: the engine tells the app the question is closed and the card goes. An answer that does not reach the engine leaves the card open to be sent again, and a second answer to the same question finds it no longer open.

### A turn that needs you

A turn can pause because a tool needs the person: the browser met a sign-in page, a second factor, a CAPTCHA or a bot check, or an HTTP authentication challenge ([tool handoff](../sdk/tool-handoff.md)). The kernel has recorded the whole batch and a checkpoint; nothing needs approving. Desktop draws a card in the place of the approval card, "Namzu is waiting for you", with one sentence and two buttons (`renderer/composer-handoff.tsx`, its wording in `renderer/handoff-card-model.ts`, the same ring, band and buttons as the approval card):

- The sentence says what to do in plain words: "Sign in to github.com in the browser window Namzu opened, then choose Continue." The verb follows why the browser stopped (sign in, finish signing in, complete the check on, get past the check on, allow access to, type the password or code on); another tool, or a reason with no sentence, shows the tool's own words and "When that is done, choose Continue." The site is the address without scheme or path.
- **Continue** (also Ctrl+Enter, Cmd+Enter on a Mac, like Accept and Send on the other cards) resumes the paused turn from its checkpoint, under the same turn id, with a note to the model that the person chose to continue (that does not confirm the page is fine, so it looks again once). It is the same call the retry of a provider failure uses (`namzu/sessions/retry` with the handoff's turn and checkpoint), so nothing is sent again as a new message. If the page still needs the person, the turn pauses again and the card returns.
- **Stop** (Esc while the card has the focus) closes the turn durably (`namzu/sessions/abandon-paused`, the reason says the person stopped it); the message and what the tool found stay in the conversation and nothing goes back to the message box.
- **A message typed meanwhile** closes the turn the same way and runs as a new turn, as typing a message does in the terminal. The conversation is never held: the dead-end refusal ("This reply is waiting for a decision before it can go on.") is now only for a real approval that is still open.

While the card is open the turn's header reads "Waiting for you", not "Paused"; the call that handed the turn over is not counted as a failed command, and no "Paused." line is drawn under the turn, since the card says what to do.

The host sends the facts on the retry status as `handoff` (`reason`, `tool`, `cause`, `origin`, `profile`, `loginCommand`, `window`) with `closable: true`; the app keeps it on the conversation (`thread.handoff`) and it comes back after the conversation is opened again. A checkpoint that is gone leaves only a notice and `closable`, with no Continue.

**Is the browser visible?** Where the browser runs depends on the setting *Where Namzu browses* (see [The agent's browser in the pane](#the-agents-browser-in-the-pane)). In the built-in browser, the agent's work is a tab of the app's Browser pane (see [What you see](#what-you-see-when-the-agent-works-in-the-pane)) and the card says "in the Browser pane" (`window: 'pane'`). Otherwise (the other setting, an older engine or app, no pane, a run with nobody watching) it is a separate browser window the engine opens on the first browser call: a visible window where the computer has a display (the Windows browser on WSL, Chrome, Edge or Chromium on a desktop), and no window at all on a computer without one or with `browser.headless: always`. The card says which: with a window, "in the browser window Namzu opened"; without one (`window: 'none'`), that Namzu's browser has no window of its own here, and the login command to copy (`namzu browser login <profile> <address>`), which opens one on the same profile; the engine also closes its own windowless browser at the pause so the command can take the profile. After a restart it is not known whether a window exists, so the card keeps the sentence and adds the command for a window that is not on screen. Signing in there is saved in the profile, the same one the agent reuses.

**A sign-in page that does not stop the turn.** A page with a password field and an ordinary status (for example HTTP 200) does not pause. In a Desktop conversation, where `ask_user_question` is mounted and the agent's browser has a window, the note the browser gives the model says to ask the person with that tool to sign in in the browser window and answer when done ("I signed in" or "Skip this step"), then open the page again, and never to name a terminal command (`askPersonToSignIn`, `signInNotice`). Without a window the older note, with the login command, stays. Scheduled and unattended runs are unchanged. The wait is the question card, so it has the same keys.

### Status marks in the sidebar

Each conversation row carries at most one mark: a question or an approval waiting, a running turn, an error, or a new reply nobody has read (`conversationGlyph` in `src/shared/conversation-status.ts`). The mark is worked out from state the app already holds and never from a model call, so it uses none of your model usage. The config key `statusMarks` (default on, Settings > Appearance > Label conversations by status) turns the marks off: with it off the row shows no mark and no status words, and nothing else about the row changes. The window reads the key at start, when it takes focus and when the config file changes, so a change applies at once. The system notification and the taskbar count above are separate and do not follow it.

### A system notification when you are elsewhere

The icon count does not say that a conversation finished or stopped, so while no Namzu window is focused Desktop also shows one system notification (`Notification` from Electron, so the operating system's own do-not-disturb applies) for three events: a conversation needs an answer (an approval or a question), a turn finished, a turn stopped with an error. Nothing is shown while any Namzu window is focused, and a notification still waiting to be shown is dropped if a window is focused first. Where the system cannot show notifications (`Notification.isSupported()` is false) nothing happens and the icon count above is all there is.

A notification holds the project's name as its title and one fixed sentence as its body: "A conversation needs your answer", "Finished" or "Stopped with an error". The one exception is a single finished reply: its body is the reply's first 80 characters (`replyPreview` in `src/main/system-notices.ts`: one line, whitespace runs folded to a space, trimmed, an ellipsis when cut, cut by characters so an emoji is never split). A turn that ended with no reply text, such as a tool-only turn, keeps "Finished", and several conversations finishing together say "N conversations finished". A needs-your-answer or error notification never holds conversation text, a file name, a command or anything a model wrote, and a preview is only ever the reply's own opening words, shown while no Namzu window is focused. On Windows the app registers its identity (`com.cogitave.namzu`) so the toast is shown under Namzu. A test asserts the payload's fields. There is no sound unless the sound switch is on. A conversation is announced at most once per event until you come back to a window (focusing one clears the memory and closes what is still showing), and events that arrive within three seconds of the first are folded per kind into one notification titled "Namzu" ("3 conversations finished", "2 conversations need your answer"). A second event of the same kind for a conversation that has already been announced is dropped without a word until you focus a window: a conversation that fails, is retried by someone else (a Pal or a scripted run) and fails again while you are away gets one notification, not two. Clicking a notification focuses the window that already has that conversation open (one showing it first, then one with it in a background tab), or else the focused window, or else the first, and opens the conversation (the first of a folded group); the main process sends that window a `show-conversation` event and the renderer opens the tab as a click on the sidebar row would. The renderer waits for the conversation list to load (and for a move in progress to finish) if the click arrives first, and if the conversation is not in the list it opens Home instead of doing nothing.

"Finished" is announced only for a turn that ran *Long response time* seconds or more (30 by default; measured by main from the turn starting to its ending); a turn you just watched end needs no banner. Every end that is not an error counts as finished, including a reply cut short by its length limit, a refusal or a forced finish; only a turn the person stopped is never announced. A failure is announced at any length. A Pal's conversation is background work: it follows the same rule only for "needs your answer" (unlike the icon count, which leaves Pals out), never for finished or failed. A conversation that was already waiting when the window lost focus is not announced again.

**Settings > Notifications** is its own section (second nav group, after Appearance) with one heading, *On this computer*, because every row is about this computer. Its rows, in order, all in `desktop-settings.json`, read on every event and applied at once:

| Row | Key | Choices (default) |
|---|---|---|
| *Draw attention when a conversation needs you* | `attentionSignals` | switch (on) |
| *Permission requests* | `notifyPermission` | Off, Badge only, Banner (Banner) |
| *Questions* | `notifyQuestion` | Off, Badge only, Banner (Banner) |
| *Task complete* | `notifyTaskComplete` | Off, Banner (Banner) |
| *Long response time* (under Task complete) | `notifyLongReplySeconds` | whole seconds, 5 to 3600 (30; shown as the placeholder, an empty box is the default) |
| *Response errors* | `notifyError` | Off, Banner (Banner) |
| *Notification sound* | `notificationSound` | System sound, None (System sound) |

*Questions* is drawn (`DESKTOP_ASKS_QUESTIONS` in `renderer/settings-model.ts` is on): a conversation in this app asks with [a question card](#a-question-the-agent-asks-you). *Badge only* is the count on the icon without a system notification; *Banner* is the system notification and, as before, the count too; *Off* is neither. A banner needs no Draw attention; the count does, so the page greys *Badge only* in the Permission requests and Questions lists while Draw attention is off (a value already saved stays shown). A banner shows only the project's name, your system's do-not-disturb setting applies to it, and the terminal app has its own sound switch under Terminal. Task complete has no *Badge only* because the icon count means "needs you", and a finished reply does not; the finished-but-unread mark is the separate sidebar marker. *Response errors* keeps its own row rather than joining Task complete: an error is not "finished and waiting for you", it is announced at any length, and joining them would turn errors off for a person who only wanted fewer long-reply banners. *Long response time* is the old fixed 30 seconds as a setting: a reply that finishes in fewer seconds never notifies; one that ran exactly that long does. It is greyed while Task complete is Off. The old row names stay as search words (*Permission requests and questions*, *Finished long responses*). The default of *Notification sound* is System sound, the same as the other desktop app; a file that already saved None keeps it, and a file written by the old on-or-off switch keeps what that switch said.

Saved before these rows: `storedDesktopSettings` reads the four old switches (`notifyNeedsYou`, `notifyFailed`, `notifyFinished`, `notifySound`) when the new key is missing. On becomes Banner and off becomes Off, except that a permission request or question switched off keeps *Badge only* while the icon count was still on, since the old banner switch never touched the count (it reads Off when the count was off too). A sound switch on becomes System sound. A file with none of these keys loads the old defaults exactly; a saved new key wins over an old switch, and the old keys are dropped at the next write. `SystemNotices.needsYou(permission, question)` takes the two waiting sets and raises a banner for each only at its Banner level; the 30-second constant (`FINISHED_NOTICE_AFTER_SECONDS`) is now only the default, and main passes the saved seconds to `finishedAfterMs`.

The logic is pure (`SystemNotices` takes an injected notifier, clock, timer and focus check; its tests use fakes and drive the clock by hand). The operator reports facts only: which conversations wait, a turn starting, a turn ending as finished, failed or other. An end-to-end run sets `NAMZU_E2E_NOTICES=1` (ignored by a packaged app) to have main record each notification into `globalThis.__namzuNotices` instead of showing it, with `globalThis.__namzuNoticeClick(index)` to click one, to count any turn of a millisecond or more as long and to fold events for 50 ms instead of three seconds; `e2e/notices.test.mjs` drives the real app that way. A real notification on Windows, macOS and Linux was not shown by a test. Not verified: on Windows a toast needs an application identity. The packaged installer is expected to carry one (electron-builder sets the shortcut's identity from the `appId`; no installed build was checked), but the code never calls `app.setAppUserModelId`, so an unpackaged or development run on Windows may show no toast, and `Notification.isSupported()` does not detect that.

## The top of a conversation window

A conversation window spends 36 px on one bar (the same height as the strip of tabs, so showing or hiding the strip moves nothing). The bar holds the conversation's title (14 px, strong, cut with an ellipsis when it does not fit), the project's name (13 px, muted), then on the right its buttons (how full the conversation is lives in the row under the composer, not here). The sidebar is the one list of conversations; a title is shown once. Nothing sits above the bar: the window starts with it (see [One band at the top](#one-band-at-the-top)).

**The read-out** is not in the bar: it sits at the right end of the row under the composer box (see the composer section below), from the same figures (`contextRingModel`, so the two cannot disagree) and with the same rule for when it shows: nothing is drawn until the engine has reported both a context size and a window.

**The buttons** are the pane grid's: Session, a thin divider, Terminal, Changes, Browser, Files and "…" (View options), then the window buttons ([the top bar](#the-pane-grid)). The Changes button's accessible name says the file count ("Changes, 4 changed files, 35 added, 3 removed"), read from the same `changeTotals` as the result line and the pane. The title takes the room its text needs, with the "∨" right after it and the project's name after that; when the bar is too narrow the project's name shrinks first (and goes below 300 px of bar), then the title is cut with an ellipsis. When the conversation bar has less than 328 px available, View options stays in the header and lists the pane controls with their current open or closed state. The title is text until it is clicked: then it is a field (Enter saves, Esc puts the old name back, leaving the field saves, an empty name asks for the automatic title), and a "∨" button right after it, "More options for <title>", opens the conversation's menu (Open in, Rename, Fork, Copy, Pin, Mark as unread, Move to right pane, Move to new window, Archive: the sidebar's items in the sidebar's order).

**Reopen closed tab** in the command palette (Ctrl+Shift+T, or Cmd+Shift+T on a Mac) restores the most recently closed conversation. Each window keeps up to 20 closed conversations across restarts. A tab returns to its original pane and position when the pane still exists, or opens in the focused pane. If the conversation is already open, Desktop focuses its tab, including in another window. Archived and removed conversations are skipped.

**Conversation tabs** are hidden by default. **View > Show conversation tabs** (a checkbox), **Settings > Appearance > Show conversation tabs** and the command palette's **Show conversation tabs** / **Hide conversation tabs** switch them; the choice is `showConversationTabs` in `desktop-settings.json`, shared by the windows and by the menu's checkbox, and the window remembers the last answer for the first paint. With the switch on, the top of the window is as it was: the strip, in the same 36 px. The context read-out stays in the composer's row either way. A Pal's conversation always keeps the strip, because the Pal's computer is a tab in it.

With the strip hidden, every way of moving still works:

- A sidebar row, and the New conversation button, open their conversation in place of the one in front. The tabs behind it are closed (closing a tab never stops or deletes its conversation), except a tab holding an unsent draft or attachments, which stays in the pane. `tabsReplacedOnOpen` names what is closed; terminals and a Pal's tab are never closed this way. Two flows that name the same older tab (a new conversation and a sidebar click in quick succession) leave it to the first (`retireStaleTabs`), and a tab the pane no longer holds is neither read nor closed, so the host is never asked about a conversation that has already left the window.
- Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+1 to 9, the File menu's Next tab and Previous tab and the palette's tab commands step through the conversation in front (or the one behind a terminal that is in front), the open terminals, and every blank conversation kept open for unsent work (`visibleChordTabs`). A blank conversation has no sidebar row, so without this its draft or attachment could not be reached; the bar says so with an **Unsent drafts** button (a pencil and the count) that lists them and opens one. A user's saved tabs from the previous version have sidebar rows and are not stepped through. Ctrl+W (Ctrl+F4 in a terminal) and Close tab close the one in front.
- A terminal opened from the bar stays a tab of the pane; the bar's terminal button lists the open terminals and the conversation, and the bar names the terminal while one is in front.
- New conversation is the sidebar's button, Ctrl+N and the palette. The strip's "+" menu entries (conversation or terminal to the right or below, new window) remain in the palette and in the conversation's actions.

**A user of the previous version** starts with the strip hidden: the tabs they had open are still in the saved layout, the one that was in front is shown, and the others stay out of sight (each is a sidebar row; no chord lands on them) until they open another conversation from the sidebar, which closes them. Their conversations are all still in the sidebar; turn the switch on to see the tabs again.

**The column** is at most 768 px and centred, with or without the strip, for the input box and what is docked above it ([The input box and the home screen](#the-input-box-and-the-home-screen)); the transcript's own text column is narrower ([The turn's numbers](#the-turns-numbers)). The date between messages is a 12 px muted label.

`e2e/ux-top-bar.test.mjs` drives the real app for the hidden bar, the 960 px fit and the switch. The other end-to-end flows are written for the strip, so the harness turns it on for them unless a world says `tabs: "hidden"`.

## Settings

**Settings** is a dialog over the app, not a page: the gear (in the foot of the sidebar, or in the rail while it is collapsed), the
command palette's **Settings**, the File menu's **Settings…** (`Ctrl+,` or `⌘,`) and the slash commands `/config`, `/mcp`, `/hooks`, `/theme`, `/login` and `/release notes` all open it. Nothing behind it changes: the conversation, its draft, the panes and the scroll stay as they were, the app is dimmed (a 52 percent black layer, also over the title row) and inert while the dialog is open, and closing puts the focus back on the control that opened it.

The panel is 1024 by 761 pixels in a 1280 by 833 window (128 pixels at the sides, 36 above and below), never larger, with a 12 pixel corner, a hairline edge and no shadow; in a smaller window it keeps at least 16 pixels of the app around it, and below 520 pixels wide the left column shows only icons. The sizes are the `--settings-dialog-*` tokens in `theme.css`. A title band ("Settings", and a close button at the top right) sits over two columns: the left column (it never scrolls) holds the search field and the sections in four groups separated by hairlines (Models; General, Appearance, Speech; Agent, Tools, Projects, Terminal; Desktop app, Telemetry, Updates, About, `SETTINGS_NAV_GROUPS` in `settings-model.ts`); the right column shows one section under one heading and scrolls on its own.

It closes by the X button, **Esc** and a click on the dimmed area. **Esc** in a search that has text clears it first. A confirmation asked from inside Settings (a risky value, **Remove project**) stacks above the dialog and **Esc** closes only it. Settings opens on the section visited last, also after a restart (`lastSettingsSection` in `desktop-settings.json`); a command or link that names a section wins. Asking for Settings while it is open (the menu entry, a slash command's link, the update notice) moves it to the section asked for and clears a search typed earlier, so the section and row are the ones shown; one asked before the settings file has loaded settles on the stored section once it has. A section is addressed as `settings/<section>` (`general`, `models`, `projects`, `appearance`,
`updates`, `speech`, `about`); the search field at the top of the left column matches setting labels,
descriptions and keywords (`src/renderer/settings-model.ts`, case and accents folded so a Turkish
capital İ or a dotless ı finds the plain letters), lists only the sections with a match, and a result opens its section
and focuses that setting. Every control is a real input with a label, groups are
fieldsets, the section list is a `nav`, and the dialog works at the 560px minimum window.
Screenshots of every section in both themes, narrow, the search, and both removal
surfaces are in [`research/settings-20261008/`](../../research/settings-20261008/) (taken when Settings was a page).

Rows that hold a list or a small map are typed controls rather than JSON boxes (notification events, the workspaces key, each composer trigger, tool-result screens, the events and the secret-hiding of a saved conversation file, the extra folders with the system folder picker, the turned-off skills as a switch for each installed skill, the small model with the models Desktop knows, Models for automatic choice as a form, the auto mode model and rules as a model box and four lists, the permission rules and self-checks as lines you add and remove (a rule's add line is the next row of the table: its boxes where a rule's name sits, its answer and **Add** in the columns of the answer and **Remove**), and the browser sites as a site list with a line for every other site; see [Desktop settings for config keys](desktop-settings.md#list-and-map-controls)). Sections `agent`, `tools` and `telemetry`, the engine rows under the app's own in `terminal` and `updates`, and a **Namzu settings** group in General, Models and Projects hold the keys of the user config file, drawn from the engine's own list; see [Desktop settings for config keys](desktop-settings.md).

**How an engine row reads.** Engine rows are named for a person, not for the config file: *Model for quick tasks* (`smallModel`), *Models for automatic choice* (`routing`), *Model for background decisions* (`decision`), *Spending limit per task* (`limits.costLimitUsd`), *Site permissions* (`browser.sites`), *Terminal notification sound* (`tui.sound`). A renamed row keeps its old label and old phrases as search words, and a key, an id, a stored value or a default never changes with a name. Under a row there is no "Default: X." line and no fixed apply line. A choice marks its default inside the list (*Default · Ask*), a number or a text box shows its default as the placeholder, and a switch shows none; the control that cannot show it inside (a model box, a list, a table) says *Default · X* in one muted line, except a list that is empty by default, which says so itself (*No extra folders.*), and a text box with its own placeholder (*In the Namzu home*). Models, Agent, Tools and Projects carry one note under the title: most changes apply to new conversations, open ones keep what they have, and a row that waits for a restart says so. That row carries an *After restart* badge whose tooltip and accessible name are the engine's full sentence ("Applies the next time Namzu starts.", or "Applies the next time the terminal app starts." for the terminal app's own rows). A range, a requirement, an environment variable that overrides the row and the config file of a file-only row stay as one short muted line. When a layer other than the user's file decides the value (an environment variable, the project's file or the administrator's file), the row shows that value, turned off, with the line "Set by an environment variable (NAMZU_X)", "Set by this project" or "Set by your administrator"; see [Desktop settings](desktop-settings.md#which-layer-decides-a-value). In Models, a provider with a key in the environment and a key saved in Settings says the environment key is used and the saved one is not.

**How an app row reads.** The app's own rows follow the same naming rules as the engine's, with the reference name where the function matches (*Run on startup*, *Quick Entry keyboard shortcut*, *System tray*, *Keep computer awake*, *Storage*, *Trusted folders*, *Plugins*) and Namzu for the product. A drop-down list (a choice, a font list) marks its default (*Default · Namzu's own*), side-by-side choices (theme, text size, width, motion, the startup choice) show every option at once and carry no mark, a text box shows it as the placeholder, a switch shows none, and there is no "Default: X." line. A row that waits for a restart (*When Namzu starts*, *Use hardware acceleration*, *Restore terminal tabs*) carries the *After restart* badge; a row whose apply differs from its section says so in one short line (*Default terminal shell*, *Ask again when a trusted project changes*, *Download updates automatically*, *Keep the engine up to date*), and the rest say nothing. Sub-headings: General has **Notifications**; Models has **Providers**; Tools has **Tool servers and hooks**; Projects has **Your projects**; Appearance has **Code** and **Accessibility**; Updates has **Namzu Desktop** and **Programs Namzu works with**. In Agent and Tools the app's rows sit first under the engine's heading of the same name, so that heading is drawn once. The Trusted folders row says what removing does; the panel under it only names the list. The Quick Entry box follows the main window's light or dark look and uses the app's own font.

**The section map.** A row sits where its effect is. The nav has four groups: Models, Usage; General, Appearance, Notifications, Speech; Agent, Tools, Projects, Terminal; Desktop app, Telemetry, Updates, About. Where the app and the engine both have rows in a section, the app's come first, then the engine's under a heading the engine names (`group` and `groupLabel` on the descriptor):

- **Desktop app** (`desktop`) holds the rows about the app's own process: *Use hardware acceleration*, and the rows the system applies (see [Desktop app rows](#desktop-app-rows)). It holds no engine rows. *Keep computer awake while Namzu works* and its battery child sit in Agent.
- **Terminal** reads, top to bottom: **Terminal tabs** (the app's own terminal pane: *Default terminal shell*, *Restore terminal tabs*; the heading goes with the rows where there are no terminals), four **Terminal app** headings (*look*, *mouse and scrolling*, *notifications*, *message box*: `tui.*`, `statusLine` and `composerTriggers.*`, which only the namzu terminal app reads: the Desktop composer has no triggers) and **Command line** (*Output format* and *Quiet output*, which shape the output of one-shot commands such as `namzu exec`, and *Profiles*, which only `--profile` on the command line selects).
- **Updates** shows the app's own rows (version, check, download, engine) and then **Command line**: *Release channel*, *Install command line updates automatically*, *Check for command line updates* (`updates.channel`, `updates.auto`, `updates.check`).
- **Tools** holds *Computer use* (*Enable computer use* and *Denied apps*, see [Computer use settings](computer-use-settings.md); a Desktop conversation offers the computer tools only once the switch is on), *Browser* (`browser.enabled`, first among the browser rows) and *Code analysis* (`codeAnalysis.enabled`). A Desktop conversation reads both (browser tools only in a conversation that uses this computer, not in a Pal's): the engine host builds the browser tools from `browser.enabled` and the code analysis tool from `codeAnalysis`, so neither says "terminal app".
- *Hypermode* is in Agent, not General. The notification rows have a section of their own, Notifications ([A system notification when you are elsewhere](#a-system-notification-when-you-are-elsewhere)).
- *Default terminal shell* is **Windows only**: main offers a choice of shells only on Windows (`availableShells`), elsewhere a terminal tab runs the login shell and the setting is never read. The row and its search entry are drawn only where main offers more than one shell (`entryIsDrawn` in `settings-model.ts`, asked by the page and by search alike), so search never offers a row that is not drawn.
- A section stored before the move still opens, and `desktop` is a valid stored section (`lastSettingsSection`). `/mcp`, `/hooks`, `/theme`, `/login`, `/release notes`, Ctrl+, and the menu item land on the same sections and rows as before.

What it holds, and where each value lives (one source of truth per value):

- **General** — *When Namzu starts*: `Continue where I left off` (default) or `Start on the home
  screen` (see [Starting the app](#starting-the-app)).
- **Terminal tabs** (in Terminal) — *Default terminal shell* (Windows only; drawn only where there
  is more than one shell to choose, and left out of search where it is not) and *Restore terminal
  tabs* (see [Terminal tabs](#terminal-tabs)).
- **Desktop app** — *Use hardware acceleration* (default on; `hardwareAcceleration` in
  `desktop-settings.json`). Turn it off when windows flicker, go blank or stop working soon after
  they open. It is read once, before the app is ready, and applied with
  `app.disableHardwareAcceleration()`, so a change takes effect the next time Namzu starts; the
  running windows are unchanged.
- **Models** — which providers Namzu can answer with and how each is connected: a key in the
  environment (the variable's name, never its value), a key saved here, an existing `claude-code` or
  Codex sign-in, an OpenCode key, a local server, or the keyless free tier (listed as free, and
  used when nothing else is found). See [Connecting a provider](#connecting-a-provider).
- **Projects** — every project (name, path shortened with `~` and the whole path on hover, trusted state) with **Remove…**; a project whose folder is gone reads "Folder not found" and also offers **Locate folder**, and *Ask again when a
  project's automatic settings change* (default on). See
  [Trust again when automatic settings change](#trust-again-when-automatic-settings-change).
- **Appearance** — the theme (a three-part control: System, Light, Dark), the interface font (Namzu's
  own, the default, your device's, or a font installed on this computer; see [Typefaces](#typefaces)),
  the response font, the reading rows, *Show conversation tabs*, the code rows under **Code**, then
  *Auto-dismiss popups* and *Virtualize conversations* under **Accessibility**, in that order. The theme and the interface font stay in the
  renderer's own storage (`namzu.appearance`, `namzu.interface-font`) because only the renderer paints
  them; the rest are `desktop-settings.json` keys, among them the code colours, font and size that
  diffs, file views and the terminal draw with. See [Appearance rows](#appearance-rows).
- Every section opens with the same header, a title and one subtitle line, so the search box and
  the content start at the same height on every page (search results get the subtitle "Matches from
  every section.").
- **Updates** — the Namzu Desktop version, when the last check finished (omitted on a copy that
  cannot update itself, which made no check of its own), the state in words,
  **Check for updates** (the one button that checks the app and the programs below; a missing
  program's own **Check again** sits only in its install steps and says it looks for the program
  on this computer),
  **Download update** / **Restart to update…** where the state calls for them,
  *Programs Namzu works with* (Codex CLI, `claude-code`, the Namzu command line; see
  [Updates to the programs Namzu works with](#updates-to-the-programs-namzu-works-with); the
  command line that comes with the app is one row saying it updates with the app, and a copy
  installed on its own is labelled "(installed separately)" with its own version; when the registry holds
  a newer command line than the bundled one, the bundled row reads "A newer one exists" instead of "Up to date",
  with "Bundled with this app: 49.1.1. The newest known is 51.0.1. It arrives with an update of this app."
  (where the app keeps its engine current by itself the row reads "Running 49.1.1. The newest known is 51.0.1. It arrives by itself, or with an update of this app.")
  It has no button and names no command: a number the registry returned is never a reason to install
  a package, so the newer one reaches a person only inside a new installer; the rail badge, the toast and
  **Update** do not count it). A program that is
  installed but reported, when Namzu last started it, that no account is signed in shows "Signed out —
  sign in to *name* in a terminal" with **Open terminal** (the window remembers the engine's own
  "needs an account" error until the same engine connects without it; Namzu never runs an engine's
  login command to find out, because an unknown command could start a chat and spend tokens). A
  check that could not finish names its cause: one note above the list, "Namzu can't reach the update server. Check your internet connection, then choose Check for updates.", with each installed program reading "Could not check", or
  "*name* didn't answer when asked for its version". And
  *Download updates automatically* (default on; not drawn where the app cannot update itself). Where
  the build carries a signing key, the row **Namzu engine** (the engine version when known, its source, one
  sentence about the check, **Use this app's own engine**) and the switch *Keep the engine up to date*
  (default on; off means no request) follow, see [Desktop engine updates](desktop-engine-updates.md).
- **Speech** — its subtitle says what the voice does, so the section itself says only the language
  ("Available in Turkish for now.") and the size before the download; after it the voice status,
  Preview, Remove and the existing options (see [Local Turkish speech](#local-turkish-speech)).
- **About** — "Namzu Desktop", "Namzu command line (bundled with this app)" and "Namzu engine"
  versions (read from the `package.json` files beside the bundled runtime; unreadable ones read "Not
  found"), plus "Namzu command line (installed separately)" when a copy is on the computer's PATH
  (`installedCliVersion` of `desktopInfo()`), the system in words ("Windows (64-bit Intel or AMD)"),
  and, under the command line or the engine when the registry has a newer one than the bundled one, a
  second quiet line: "A newer one exists (51.0.1). It arrives with an update of this app." It is said
  only after a check that succeeded within a week, only where the app can update itself (a copy with no
  update feed, "This copy can't update itself", says nothing), and never when the bundled one is the
  newest or newer. It follows the check live, so it appears while About is open. Where the build can
  fetch engines, the command line and engine shown are the ones that run, one quiet line under them
  says where they came from ("This app's own engine.", "Updated by itself on 12 Nov." or "Developer
  override."), and when a fetched engine runs the bundled version is shown as the fallback. **Copy details** (versions only, never a path; the same newer-version facts) and the data folders with **Open** and **Copy path** (home as `~`, a long middle cut, the whole path on hover), each saying what
  deleting it does (logs and the downloaded voice are safe to delete; the Namzu home folder holds
  conversations, Pals and projects; the app data holds settings, tabs and drafts); raw paths appear
  only there. A folder is opened by kind (`app`, `namzu`,
  `diagnostics`, `speech`); the renderer never names a path. License texts ship in the install folder.

Everything main acts on lives in `desktop-settings.json` in the profile folder, written by
`src/main/desktop-settings.ts`: atomically (temporary file then rename, mode `0600`), validated
on every change (an unknown key or a value outside its set refuses the whole request and
changes nothing), and broadcast to every window as a `settings` event. It is a separate file
because `desktop-conversations.json` rejects unknown keys, so a new key there would make an
older app refuse the file. A missing, damaged or hand-edited file never blocks startup: each
bad entry reads as its default and the next change rewrites the file whole. The typed
renderer API is `settings()`, `setSettings(patch)`, `desktopInfo()` and `openDataFolder(kind)`.

## Connecting a provider

To connect a local or self-hosted model server, open **Settings → Models →
Add endpoint** and enter a name, base URL, wire format and model IDs. Add a
credential if the server requires one. **Check** sends a short request using the
first configured model and reports whether it answered, rejected the credential,
or could not serve the request. The endpoint’s models appear in the model picker
as soon as you save. Edits and removal affect new connections, and a live
conversation keeps its existing connection. See
[Named custom endpoints](model-profiles.md#named-custom-endpoints).


Models work on first open when something usable is found, and the free Zen models are experimental, so Zen may refuse them. When the project connects, the CLI host looks at
the computer (`discoverProviders`, the same discovery the terminal app runs) and the window starts on
the best thing it found, in this order when nothing is saved: a sign-in Namzu already reuses (see
[Provider credentials](credentials.md)), then an API key in the environment, then a local server
(Ollama on port 11434, LM Studio on port 1234; each probe has a 300 ms deadline, all probes run at
the same time, and the window never waits on them to paint or to type), then the keyless Zen free models, exactly as the
terminal app offers them. A saved choice always wins over all of these. `namzu/providers/status`
carries `via` on each provider (`sign-in`, `key`, `local` or `free`) and `selected.automatic` while
the pick is Namzu's own; the composer then shows one quiet line under the box, in plain words and
only while nothing was chosen: "Using your Codex sign-in, found on this computer.", "Using your
OpenAI key, found on this computer.", "Using Ollama running on this computer." or "Using Zen's free
models (experimental). You can connect your own provider in Settings." The keyless free
models count as usable, so the starter ideas show and Send works at once; the automatic pick is never
saved, so a key or sign-in added later wins on the next open.

A subscription sign-in made through Desktop's engine lives in the Windows home. The Namzu terminal inside WSL
uses it in place when it has none of its own (see [A sign-in made in Namzu Desktop on
Windows](credentials.md#a-sign-in-made-in-namzu-desktop-on-windows)); `shareDesktopSignIn` turns that off.

Only a computer with nothing at all to answer with shows the card: the composer then shows **Add an
API key or sign in to start** with one button, **Connect a provider**, which opens **Settings ▸
Models**. Send is visibly disabled (`aria-disabled`, so its tooltip "Connect a provider to send" can
still be read) and it, like Enter in the message box, only moves focus to that card and sends
nothing; the starter chips are hidden and the model trigger reads "No provider connected". In
Settings ▸ Models the free tier is listed as "Free models, experimental. Zen may refuse them." with
**Add key** and **Get a free key** (opens opencode.ai/zen). Zen may decline a free request; see
[What a failed reply says](#what-a-failed-reply-says).

Choose **Sign in** on a provider that offers it in **Settings ▸ Models**. Desktop opens
your browser and shows what you need to finish. For a device code, copy the code and enter
it in the browser. For a browser sign-in that returns a code or a finished address, paste
it into the same provider row and choose **Finish sign-in**. The row shows the time left.
Choose **Cancel** to stop the attempt or **Retry** to get a fresh one. When the provider
connects, the row shows **Connected via sign-in**. New conversations can use it at once,
and a running reply keeps its provider. External engines that manage their own accounts
still give you their own terminal sign-in instructions.

**Settings ▸ Models** lists every provider this build can drive, connected ones first. A row says in
plain words how it is connected ("Connected with the key you saved", "Connected via sign-in",
"…a key from your computer's settings"; the variable's name is only the status line's tooltip) and offers **Add key** or **Replace key**
(a password-type field, focused, Esc cancels and returns focus to the button that opened it),
**Check**, and **Remove key** for a key Namzu holds. A provider that signs in rather than takes a key
(the Codex subscription) says how to sign in, and every other unconnected row says what to do ("Add an
API key to use …", or "Start Ollama on this computer and Namzu will find it."). After a key is saved
Namzu checks it with the provider's own credential probe (a cheap authenticated call, never a model
turn) and says "OpenAI accepted the key.", "…did not accept this key…" (the row then reads **Key not
accepted** instead of "Connected" and leads with **Replace key**), that the account is out of credit,
that the provider is busy or had a problem on its side, that it did not answer, or, when the provider
has no probe, that Namzu can't check it ahead of time (a sign-in says so without mentioning a key).
`namzu/providers/test` answers `{ status, cause? }` where `cause` is `quota`, `busy`, `down` or
`no-answer` for an `unchecked` result. **Save key** is off while the field is empty and a line beside
it says to paste the key first; after a save the page scrolls to the changed row.

Where the key goes: main forwards it to the CLI host (`namzu/providers/save_key`), which writes it to
`api-keys.json` in the Namzu home with the same verified-private protection as the other credential
files (see [Provider credentials](credentials.md)); Google's key keeps its own file. The environment
still wins, so an exported key is never silently replaced. The renderer holds a pasted key only in the
open field and clears it before the request returns; the host answers with no key field (main also
drops any field it does not know), diagnostics record only the method name, and the key never appears
in the page, storage or a request body. Removing the last key deletes the file. Saving or removing
sends `namzu/providers/refresh` to every open project host and a `providers-changed` event to every
window, so the composer follows without a restart. The host methods are `namzu/providers/connections`,
`save_key`, `remove_key`, `test` and `refresh`; a host without them reads "Update Namzu to connect
providers here."

## What a failed reply says

The runtime words its failures for engineers (status codes, receipts, accounting, vendor bodies). The
window shows one plain sentence and a next step, and keeps the original behind **Details** (markup
removed, key-shaped text hidden, at most 500 characters): `src/renderer/friendly-errors.ts`.

| What happened | What the person reads | Action |
|---|---|---|
| Cannot reach the provider | Namzu couldn't reach OpenAI. Check your internet connection. | Retry |
| 401 | OpenAI didn't accept your key. Check it in Settings, then send again. | Open model settings |
| 403 naming a model | Your OpenAI account can't use gpt-5. Choose another model. | Open model settings |
| Zen 403 on a free model (no key was sent) | Zen didn’t accept the free model right now. Try again in a while, or choose another provider. A Zen API key also works. | Retry, open model settings |
| 404 | OpenAI doesn't offer that model to your account. Choose another model. | Open model settings |
| 408 / timeout | OpenAI took too long to answer. Try again. | Retry |
| 413 | This message is too large for OpenAI. Shorten it or remove an attachment, then send again. | none |
| 429, out of credit | Your OpenAI account is out of credit. Add credit in your OpenAI billing page, then send again. | Open model settings |
| 429, usage credits required | This model requires usage credits. Add credits or choose another model. | Open model settings |
| 429 | OpenAI asked Namzu to slow down… (and, while waiting, the countdown below) | Retry |
| A reply with no usage or unreadable | OpenAI sent a reply Namzu couldn't read. Try again. | Retry |
| 5xx | OpenAI had a problem on its side. Your message is saved. | Retry |
| Context window | This conversation is too long for the model. Try again, or choose a model with more room. | Retry, Open model settings |
| No key | There is no API key for Anthropic. Add one in Settings, then send again. | Open model settings |

The sentence sits directly under the reply's work and is followed by the same quiet row a settled reply ends with
(`MessageActions`, `turn-recovery.tsx`): the time first (when the reply stopped; the turn above draws no second clock), then **Retry** and **Copy** as icon buttons (Retry reads "Retry
with *model*" when the model selected now is not the one that stopped), then any other way on as small muted text (**Open
model settings**, **Continue without this reply**), then **Details** as a text toggle with no leading symbol (`aria-expanded`). Details start closed for every failure
the row has not shown before: the toggle is keyed on the conversation and the failure it describes (`recoveryKey`), so
Details left open on one failure do not open on the next conversation's. Every item sits on one centre line with the settled row's
spacing, the row wraps at the same gaps in a narrow window, Copy copies the sentence and the
details, and the details text opens under the row on the sentence's left edge. The e2e
`ux-failed-reply-row.test.mjs` measures the centre line and the spacing and saves pictures to
`research/ux-20261010/failed-reply-row/`.

**Retry** appears only when the runtime holds a reply it can safely repeat. A Desktop
conversation has no token limit of its own (the ACP session is opened without `limits`), so after a
5xx the stopped request is recorded as unknown usage and **Retry** sends a new request in the
same conversation; **Details** then reads the same labelled fields whichever wire answered
(`plainProviderDetails` in `friendly-errors.ts`): "OpenAI: the provider failed to complete the request"
then "Status: 502 · Provider said: “Bad Gateway”", a labelled "Request ID: …" when the vendor sent one and a
labelled vendor project ("Project: proj_…", the same as "Request ID"; a 403 reads "access was refused", never the runtime's
own sentence about credentials). Every wire reads as "Status: 403 · Provider said: “…” · Type: invalid_request_error · Code: model_not_found",
with **Type**, **Code** and **Field** wherever the vendor sent them. Anthropic's message carries its whole JSON body, so the host reads
them from it. The OpenAI SDK's own message is only the parsed sentence ("403 Your project does not have access to model …"),
but its error holds `type`, `code`, `param` and `requestID` (or the `x-request-id` header) as fields; the driver error
(`providerVendorError` in `@namzu/sdk`) now writes those, scrubbed and bounded, beside the sentence in the same
`{error: {message, type, code, param}, request_id}` body shape, so a 403 or 429 on the OpenAI wire shows the Type, Code
and Request ID Anthropic's does. Google's driver now reads its refusal body (`{error: {code, message, status}}`, its
`status` is the Type) and the `x-goog-request-id` header the same way (`providerHttpError`); a bare JSON string and a
reply with no body keep the status alone ("Google: access was refused" then "Status: 403"). An unknown shape becomes one capped excerpt with no braces or quotes (`friendly-errors.ts`). A request that
failed before any reply arrived carries no usage line in Details; "No usage was reported for the
failed attempts." appears only when a reply did arrive without a usage count. Details say each thing
once: a repeated HTML title, "(no body)" and a duplicated status are dropped, and token counts are
grouped ("131,452"). The status comes from `namzu/sessions/retry-status` as
`{ retry, unknownUsage: <count> }`. A Pal conversation shows the same provider wait line and countdown
as a project one ("Waiting for OpenAI to accept more requests… retrying in 8s").

When a finite limit applies (a turn begun under one), the runtime refuses to repeat the reply
because the unknown amount may already exceed the limit, and also refuses new messages in that
turn. The window then says "Namzu can't repeat this reply, because this conversation has a limit and
it can't tell how much the provider counted before it stopped. Continue without this reply to put
your message back in the message box and keep working here." with **Continue without this reply**.
That calls `continueWithoutReply` in main, which sends `namzu/sessions/abandon-paused` (the CLI
closes the paused turn with `turn_failed`, code `abandoned`, through the SDK's `abandonTurn`; the
unknown usage stays on the ledger), emits `turn-closed`, and puts the last message and its files
back in the composer, not sent (text already typed stays after it). The closed turn is withdrawn
from the history the next request carries (`withdrawMessages`), so sending the restored message shows the
provider that message once, with no copy of the closed turn and no empty or partial assistant message; the
log still holds the turn's records. `e2e/ux-providers-errors.test.mjs` and `e2e/ux-provider-replies.test.mjs`
assert it from the requests the scripted provider received. The message is back in the message box, so it
is no longer a sent message: its bubble leaves the transcript the moment the turn closes (`turn-closed` with
`withdrawn`, folded by `withdrawTurn` in `shared/projection.ts`, which removes the turn's messages, tools and
reasoning), no "You continued without this reply." stays for it, and once it is sent again the transcript shows
it once. A reload agrees: the history is read from the log's fold, which leaves a withdrawn turn out, and the
host also leaves out a stopped partial reply of that turn. A turn the person went on without by sending a
**different** message keeps its bubble and its "You continued without this reply." note, and the provider keeps
seeing it: that send passes `withdrawMessages: false` to `abandon-paused`. Covered by
`e2e/ux-message-put-back.test.mjs` (a Pal and a project conversation, live and after a restart). If closing the turn fails, the same card also offers **Copy
to a new conversation** (`reopenLastMessage`, a new tab in the same project with the message and its
files in its composer, not sent). When a failure message is shown, the "Paused." and limit lines are
not (they named a cause the person never hit; the stop reason `token_budget` is also what an
unmeasured request leaves behind, which is not a spent budget).

A reply that failed and cannot be repeated is one message, not two: the cause and the refusal are
joined (`combineStopped`), so a project or Pal conversation reads "OpenAI had a problem on its side. Namzu
can't repeat this reply, so continue without it to put your message back in the message box." in the
same row as any failed reply (time, Copy, **Continue without this reply**, Details), with no Retry. The
cause's own "Try again" and "Your message is saved" are dropped, and its labelled Details stay.

**Continue without this reply** works in a Pal as in any conversation: the Pal's session closes a
paused turn with `abandonTurn` on its own conversation log (it needs no computer and runs nothing), then
the message is back in the message box. The host closes the turn through the conversation's own log even when the live session carries no close method of its own, so the action does not depend on which session object is running. An older engine's refusal ("This connection cannot close paused turns") is shown as "Namzu can’t close this reply right now. Try again in a moment, or restart Namzu if it keeps happening."; Namzu never asks the person to copy their message into a new conversation. Covered by `e2e/ux-provider-replies.test.mjs` (a Pal fails with 500, 502 and 503, then the action
is clicked).

**Changing the model after a stopped reply.** Choosing another model is an explicit decision, so a reply
that stopped on a provider failure (a rate limit, a 5xx, a rejected key, no connection) never holds the
conversation. `namzu/sessions/retry-status` adds `closable: true` when the paused turn stopped on a provider
error and waits for no decision (an approval or a handoff is never closable). Then:

- **Send** is enabled. Sending a new message closes the stopped turn through the same durable path as
  **Continue without this reply** (`namzu/sessions/abandon-paused`; its unknown usage stays recorded, never as
  zero, and a configured limit still refuses a repeat; with `withdrawMessages: false`, so the failed message
  stays in what the provider is shown), the transcript keeps "You continued without this reply." under it, and the message runs on the model selected now. A turn waiting for an approval still refuses the
  message and says why.
- **Retry** runs the same turn on the model selected now. The renderer applies the selection first
  (`selectProvider`, as a send does), and the host keeps the approval settings the turn began under across the
  model change (`retryCarry`), so the repeat is not refused as "settings unavailable after reconnection". When
  the selected model is not the one that stopped, the Retry icon reads "Retry with *model*"; the status carries
  the model that stopped as `retry.original` (`{provider, model}`).
- The history crosses providers by the SDK's rules: reasoning and signatures are replayed only to the route that
  produced them, tool calls and results stay paired. `e2e/model-switch.test.mjs` runs a signed-reasoning model and gpt-6-luna
  against two scripted services, one per wire, that refuse an unpaired tool result or an unsigned thinking
  block.

A read of the model or engine list that a change of model overtakes (the first message of a conversation applies the
chosen model while its provider list is still being read, which is slow on Windows) is read again, up to three times,
instead of showing "SupersededConversationSettingsError: The conversation settings changed while loading" with the
model button stuck on "Not available" (`src/renderer/overtaken-read.ts`). The host still refuses to apply the stale
answer.

The browser's own "ResizeObserver loop completed with undelivered notifications" (raised by popups that follow
their content's height, such as the model picker) is not a failure; it is no longer recorded as
`renderer_failed`.

**Waiting on a rate limit.** The provider driver retries a transient failure after a delay. The SDK
already emitted `provider_retry`; the ACP bridge now maps it to a `provider_retry` session update
(attempt, `maxRetries`, `delayMs`, optional HTTP `status`, `serverDirected`, no body or header) and the
transcript draws "Waiting for Anthropic to accept more requests… retrying in 6s" (for any other
transient failure, "Couldn't get an answer from OpenAI… retrying in 6s") in place of the silent
"Working". The count is drawn each second but announced once ("Waiting for OpenAI to accept more
requests. Retrying soon."), and the line ends with the next thing that happens in the turn.

**Folder deleted or moved while open.** Every action on a project checks the folder first. A missing
folder turns the project into a failed one with `missing: true` and the pane reads "*name* can't be
found. This folder no longer exists. It may have been moved, renamed or deleted." with the path and
two buttons, **Locate folder…** (the folder picker) and **Remove project…**. It never says "Trust this
folder first". Reconnecting while the folder is still gone says the same; once it exists again the
project opens normally.

**The Namzu connection drops.** A connection that was working and closed (the host crashed) is not an
unopenable folder: the project keeps `lost: true`, the conversation stays on screen, and the app
reopens the host once by itself ("Namzu lost its connection. Reconnecting…"). If that fails the one
notice reads "Namzu couldn't reconnect. Your conversation is safe." with **Reconnect**. When the
connection is back the line that said it was lost (the failure shown for a turn the crash cut short,
and the banner's stale error) is cleared; a failed *first* open still shows the old full-pane
"Couldn’t open this folder" with **Try again**.

**An engine stops answering.** Choose **Restart engine** in the project’s actions menu or on the
notice shown when an engine request times out. If a reply is still running or a permission request
is waiting for an answer, Namzu asks before stopping that work. **Keep working** cancels the
restart. Only that project’s engine restarts, and its saved conversations remain available.

**An engine that cannot start.** When Codex or `claude-code` does not answer, the banner names the
engine ("… could not start. Check that it is installed on this computer and that you are signed in to it,
then choose Retry setup."), the model button reads "… unavailable" (or "Sign in to Codex" when the engine reported no account)
instead of a skeleton that never resolves. A conversation's banner takes its own row between the tab strip and the transcript
(`.connection-error` is in the column, not laid over it), so at every width it never covers the first row or the date line, and the
transcript starts where the tab strip ends again once it is dismissed; `e2e/ux-layout-geometry.test.mjs` measures the banner against the
conversation at 1280, 960, 900 and 760 px.

The window's own alert (`.workspace-window-error`, for example "This window is too small to split here.") is a row above the panes
and never over a tab strip or the **+** button. It always has **Dismiss**; **Try again** is offered only for a failure that a second
attempt can change, so a size message offers none. On the computer page the same banner is a grid row between the header and the
page (`.workspace[data-page="computer"] > .connection-error`), so it covers nothing and the page takes the row back when it closes;
`e2e/ux-layout-geometry.test.mjs` measures both.

**Approval cards.** A write whose "before" cannot be shown reads "Namzu couldn't show what's in
*file* now. This is what it wants to write." and the caution names the file: "This replaces *file*,
which already exists." (known), "This writes over *file* if it already exists." (not known), "This
deletes *file*.", "This command can change or remove files on your computer."

Pictures of each state in both themes are in
[`research/ux-20261009/providers-errors/`](../../research/ux-20261009/providers-errors/); the flows
that produce them are `packages/desktop/e2e/ux-providers-errors.test.mjs`.

## Starting the app

With *When Namzu starts* on `Continue where I left off` (the default) a launch brings back
the saved windows, panes and tabs, and no frame shows the home screen, the welcome or an
empty composer while a saved tab is on its way back.

- **Before the first paint.** The preload makes one synchronous read, `ipcRenderer.sendSync('namzu:boot')`,
  which main answers only to the authenticated main frame of one of its own windows. The reply
  (`DesktopBoot` in `src/shared/protocol.ts`, exposed as `window.namzu.boot`) holds the settings,
  that window's workspace view, the saved folders as `connecting` placeholders with the ids they
  will connect under, the saved views of the open tabs (used only to learn which folder a tab belongs to; they are never listed as rows, since a row is actionable only once its folder is connected), and `launch`, true once for a window the
  app start created. It is seed data only: the asynchronous reads that follow replace all of it
  by the same sequence rules as before, and a failed or missing reply leaves the old path in
  place. Only the panes mounted by the launch commit seed from it (`src/renderer/startup-restore.ts`);
  a pane opened later, or after a reload, reads live state.
- **How fast it opens.** The saved folders start their runtimes at the same time as the windows
  load their page, not after the windows finished, and up to three at a time
  (`restoreProjects`, `src/main/restore-projects.ts`), in the saved order; a folder that fails
  never stops the others and is still settled. With the staged CLI a runtime answers
  `initialize` in about 0.3 s, so six folders took 1.77 s one after another and 0.60 s three at a
  time. All saved windows are created first and load side by side, and a window is shown as soon
  as it paints (`ready-to-show`, over the window's dark background colour), never held back for
  the folders. The timeline is in the diagnostic log: `window_shown`, `engine_ready` (the first
  folder connected), `conversations_listed` (the first conversation list read) and
  `quit_requested`, each once per run with `elapsedMs` since the process started.
- **How fast it quits.** Quitting stops listening and writes the terminals' last screens first (their
  hosts are read for that), then stops the runtimes, releases the speech engines and stops an idle Pal
  computer's machine at once, and closes the live viewer's port after the runtimes have stopped,
  since a runtime lets go of its live viewers while it ends (`runShutdown`,
  `src/main/shutdown-sequence.ts`). The machine stop is safe beside the runtimes: it does nothing
  while a Pal computer runs, and `computer stop idle` refuses while anything does. A runtime still
  flushes its own journals and is waited for (up to its 5 second end-of-input wait before it is
  ended), and the machine stop is given at most 6 seconds. In the unit test's simulated worst case
  (fake timers, a 5 second runtime stop and a 5 second machine stop) quit waits 5.35 s where the
  steps one after another waited 10.55 s; this is not a measurement of a real quit. A runtime that cannot be confirmed
  stopped still fails the quit as before.
- **Folders still waiting their turn.** The restore reopens folders (see above), so a
  first `projects()` read used to answer "none" and the welcome screen painted. Main now
  registers the folders to reopen (`Operator.expectProjects`) before any window exists and
  lists them as `connecting` until their connection registers; a folder that never registers is
  reported as failed. `listProjects()`, from which `projects.json` is written, never carries a
  placeholder.
- **Skeleton, not home.** While the active tab restores (`restoreDecision`), the pane shows
  a skeleton of a conversation (`RestoreSkeleton`, `data-skeleton="restore"`). The tab opens only
  once its folder is connected, and when that folder failed to open, or is not trusted here, the
  ordinary screen and its explanation take over. A tab whose conversation was archived or
  removed falls back to its project's home.
- **First paint colours.** `public/theme-boot.js`, a classic script that runs before the bundle,
  puts the saved theme's `dark` class on `<html>` from the same `namzu.appearance` key, so the
  first painted frame is no longer light.
- **Start on the home screen.** The saved tab stays in the strip with nothing selected and the
  pane shows its project's home; choosing a tab, or any other open or activate action, ends it
  for that window. A window opened later is never affected.

Measured with the real Electron harness (`instrumentFrames` in `packages/desktop/e2e/harness.mjs`
records every painted frame, and the flow "a restart restores the same tab…" asserts on it), one
project and one conversation, three runs before: the first painted frames were a light empty
page (47–64 ms), the welcome with "What would you like to work on?" (268–291 ms), a blank body
(302–318 ms), the project home (633–670 ms) and an empty transcript with the composer
(875–893 ms), then the conversation (899–914 ms). After: an empty dark page, the skeleton, the
conversation. The conversation itself still arrives when the folder's CLI host is up and has
read the journal; what changed is what is painted until then.

## When a window crashes, hangs or does not load

A window whose page dies does not close, and does not loop. `WindowRecovery`
(`src/main/window-recovery.ts`) answers three events, each window on its own:

- **The process ended** (`render-process-gone`, any reason but a clean exit). The window loads its
  page again after 0.5 s, then 2 s, then 10 s: at most three automatic reloads in any 60 s. The
  fourth ends the reloading and shows the card below. Terminals and computer keyboard capture
  are released the moment the process ends, and the new document attaches afresh.
- **The window stops answering** (`unresponsive`). Namzu waits 20 s, because a long job that
  finishes is not a hang; if the window answers again (`responsive`) nothing happens. Otherwise it
  ends the stuck process with `forcefullyCrashRenderer()` and handles that exactly like a crash,
  so a hang counts toward the same three reloads, and the card says the window stopped
  responding instead of crashing.
- **The page fails to load** (`did-fail-load` for the main frame, except a load a newer one
  cancelled). Loading the same page again would fail the same way, so the card shows at once. A
  window whose first load failed is no longer closed; it stays and shows the card. A development
  server that is not running reads as that.

**The card** (`src/main/recovery-card.ts`) is one inline page loaded as a `data:` URL, with no script and
a content policy that allows no script and no request. It carries a plain title, one sentence
that says reloading did not help and that conversations and files are not affected, a **Reload**
link that has the focus, and **Details** (a `details` element): what ended the process in words
(crashed, ran out of memory, could not start), how many times Namzu reloaded the window in the
last minute, and "Press Ctrl+Shift+L to open the diagnostic logs, which show what Namzu
recorded." (**Cmd+Shift+L** on macOS). The heading and message sit in a `div` with
`role="alert"` inside `main`, so the page keeps its landmark. The top 36 px is a drag strip. The
colours follow the scheme main last heard from the renderer (`setWindowAppearance`), dark until
then. The Reload link is `namzu-recovery://reload`, which `will-navigate` honours only while the
card is showing; it starts the count again. **Restart without extensions** is also available
only from the card. It restarts Namzu with `--safe-start` for one launch and shows
“Namzu started without extensions.” Desktop skips extension pages and passes
`NAMZU_DESKTOP_SAFE_START=1` to its CLI hosts. A host that supports safe start skips supervising
installed extensions and serving their methods while keeping the core engine available.
Saved extension choices and trust decisions carry through to the next normal launch.
Extensions that already run independently at sign-in follow their own settings. Closing a window that shows the card, or whose
process is gone, closes it at once rather than waiting for a page to acknowledge. The preload does not
read the boot snapshot on a `data:` page.

### Saved files that cannot be read

`desktop-settings.json`, `workspace-layout.json` and `projects.json` are read at start. A file
that is missing is a first run. A file that is there but is not what Namzu wrote (not JSON, too
large, not an object or array, a layout that does not validate) is moved to `<name>.bad`
beside it, replacing an older `.bad`, and the app starts on defaults; the next save writes a
fresh file, so the damaged one is never overwritten. A file that cannot be opened at all
(permissions, a folder in its place) is left alone. Entries that are individually wrong inside
a valid settings file still fall back one by one, as before (`src/main/damaged-files.ts`).

The person is told once, in one sentence naming what was affected ("Namzu could not read your
saved settings and project list, so it started with the defaults. The damaged files were set
aside, not deleted."). It rides in `DesktopBoot.notice` as a sticky toast that stays until it is
dismissed; dismissing calls `acknowledgeNotice(id)`, and until then every window, including one
reloaded after a crash, is handed it again.

Proved in the real Electron app (`e2e/recovery.test.mjs`): a forced renderer crash is reloaded
three times and the fourth shows the card; a real click on Reload loads the app and restarts the
count; a missing page and a dead development server show the card and keep the window; a page
reported unresponsive (the test raises the `unresponsive` event on the window by hand; Chromium's
own detection of a real busy loop was not exercised) is ended after the grace period and reloaded,
and the end is written to the diagnostic log as `renderer-hung`; each damaged file is set aside and told
once, and told again to a window reloaded before the person dismissed it; the graphics switch
is saved and applied on the next start. Screenshots are in
[`research/desktop-recovery-20261108/`](../../research/desktop-recovery-20261108/).

## Trust again when automatic settings change

Trusting a folder in Desktop records a fingerprint of what the folder can run on its own:
the same nine sections of `namzu.config.json` and of `.namzu/settings.json` the CLI's project
digest covers (a test compares the two lists; the second file adds parts only when it is there, so a
folder without it keeps the fingerprint it had), plus a hash of every entry in `.namzu/commands`, `.namzu/plugins`,
`.namzu/skills` and `.namzu/agents`, and of `.agents/skills` and `skills` in the folder itself (the other
places a project's skills load from). A file is hashed by its whole content, streamed (not by size
and time), a link records where it points and then what is behind it, and a config of any size is
read. Key order and unrelated keys do not count. A part too large to read (past 64 MiB a file,
256 MiB a tree, or 20,000 entries) is reported changed every time rather than trusted unseen.
`MEMORY.md` is not covered: it is prompt text, not something that runs. Nor is the local
settings file (`.namzu/settings.local.json`): Namzu writes a remembered answer to it and a git
pull cannot change it, so it is no reason to ask about the folder again (the first-trust dialog
above does read it). The record is
`trusted-folders.json` in the profile folder (`src/main/trusted-folders.ts`): the canonical
path, a digest, one hash per part and a time. It holds hashes and entry names, never contents.

On every connect, main compares the folder's current fingerprint with the record:

- **No record** (a folder trusted before this existed): the current fingerprint is recorded
  and nothing is asked. This is trust on first use, so only later changes prompt.
- **Same**: nothing happens.
- **Changed, and the setting is on** (the default): the folder is shown as not trusted
  (`ProjectView.settingsChanged` lists what changed, such as "hooks changed" or "plugin a.js
  added") and the in-app dialog "Trust this folder?" opens by itself, once per change. It says the
  folder's automatic settings changed since it was last trusted and names them. Until it is
  confirmed, every operator action that needs a trusted project refuses, and the tab is not
  opened. **Trust and open** trusts and records the new fingerprint; **Cancel** leaves it
  untrusted and reopens nothing. A broad folder still takes its own dialog.
- **Changed, and the setting is off**: the record is brought up to date and the folder opens as
  before. Turning the setting off asks for confirmation in an in-app dialog (Cancel is focused first); main
  answers the first request with a one-time token bound to that window and that change, valid five
  minutes, and applies the change only when it comes back with the token, so the renderer cannot
  lower it alone, and turning it back on records every connected trusted folder as it is, so
  edits made meanwhile do not prompt later.

The same check runs again right before work that makes the CLI read the folder: a new
conversation, a conversation's reattach or turn start, and a plugin change. A folder that
changed since connect becomes untrusted at that moment and the work is refused with "This
folder's automatic settings changed". **Trust and open** in the first dialog opens a second one
with the same list in full (the change first, then the hooks, servers and plugins found in the
folder); only that one, issued with a main token, trusts. A Pal workspace is not checked: it lives under the
reserved `<home>-workspaces/pals` root that Namzu creates and trusts itself, and no repository
content is cloned into it.

The gate is Desktop's. The CLI host's own `trust.json` still says the folder is trusted, and
the host is already running in it; Desktop simply does not send it work until the person
answers. A fingerprint that cannot be read is recorded as a diagnostic and treated as
unchanged.

## Removing a project

A project can be removed from its sidebar row (a hover **×** button, and a right-click or
Shift+F10 menu with **Remove project…**) and from **Settings ▸ Projects**. Both ask first:
"Remove “*name*” from Namzu?" — "This removes “*name*” from Namzu and takes the folder off
Namzu’s trusted list, so Namzu asks again if you add it back. Its open tabs close. Files on
your computer and existing conversations won’t be deleted." — **Remove project** / **Cancel**.
The notice after it carries **Add it again** for ten seconds (a page with no composer, such as the
welcome, puts every notice at the bottom left so it never covers the page's own button): main hands the window a
one-time token for that exact folder (`readdToken`, five minutes, its own token store so it can
never trust a risky or broad folder), and `restoreProject` sends the folder through the same
pick checks as a new one. Pal workspaces and
the chat workspace have no remove action; a Pal's workspace goes with the Pal.

`Operator.removeProject` refuses a project that is still connecting, and while anything in it is active: a running, admitting
or queued turn, a pending permission, a plugin or engine change in progress, background work
the tracker knows about, or a running or recovery-needed job the host reports. The dialog stays
open and says "A reply is still running in *name*…". When it is idle it, in order:

1. asks the project's CLI host to remove the folder from the trust list
   (`namzu/project/untrust`, below); a failure here refuses the whole removal, so nothing is
   half done;
2. closes the project's CLI connection (the project leaves the table first, so the close is
   not reported as a failed connection);
3. drops the project's row, conversations, tabs, drafts, pins and draft attachments from
   `desktop-conversations.json`, `projects.json` and the open windows, and emits
   `project-removed`, which retires the tabs in every window.

It mirrors what archiving a conversation does to Desktop's own state, so drafts and pins go
with the project. It never deletes files, and it never touches a journal: those live under
`NAMZU_HOME/projects/<slug>` keyed by the folder, so adding the same folder back lists its
conversations again, under a new project id, with no pins or drafts and with the trust
question asked again.

Trust is shared with the terminal CLI (`~/.namzu/trust.json`), so removing a project from
Desktop also stops that folder being trusted for terminal use. `untrustDir(dir)` in
`packages/cli/src/integrations/trust/store.ts` removes only the entry that names exactly this
folder. An ancestor entry (trusting a repository root covers its subfolders) is never touched;
when one still covers the folder the notice says "Removed *name*. The folder is still trusted
through *path*." instead of claiming it was untrusted. A project that was not connected has no
host to ask, and a runtime that predates `namzu/project/untrust` cannot be asked; the notice
says the trust entry was left as it was.

## Persistent Pals

**New conversation** opens an ordinary conversation, including when a Pal or its
computer is selected. It reuses the current or last available trusted ordinary
project, never a Pal control directory. With no such project, the native host
creates a private normal chat context beneath its application data directory.
Only an app-created, unredirected directory with its exact ownership marker can
receive implicit folder trust. This context is not listed under Projects; its
conversations appear in Recents. In a ready trusted context, New conversation
creates an unstarted conversation slot; it starts no model or native engine.
Normal and Pal drafts, attachments and model choices retain separate
owners. Choosing an existing Pal returns to its owned chat.

Owned Pal drafts default to automatic approval for their guest tools, including
when only reasoning effort is selected. Ordinary conversation drafts retain Ask
first. An explicitly saved mode remains selected, including Ask first or Plan;
queued message editing retains the mode captured when that message was sent.
This default is based on the main process's claimed conversation ownership and
does not approve host access. The [Pal execution boundary](pals.md#computer-setup-and-execution)
retains configured denials, pause, takeover and current writer/control checks.

The Home sidebar puts **Create your first Pal** directly below New conversation.
The **Meet your Pal** title sits to the right of the window navigation buttons
with the sidebar expanded or collapsed.
After creation it lists each Pal followed by **New Pal**, under a **Pals**
heading. Four or more Pals appear in a collapsible **Pals** group. A Pal's tab
carries its own character instead of a chat bubble. Creating a Pal from an empty,
untouched "New conversation" closes that tab once the Pal has opened, so no
unrelated tab is left beside it. Create more than one Pal with a name, appearance and model from the
actual provider catalogue. Give work and preferences through the conversation;
customization does not require a purpose form. Customize uses the saved revision to reject
conflicting edits. Definitions and
conversation ownership come from the [shared CLI and SDK](pals.md), rather than
renderer storage. Existing conversations keep their original profile revision
for model, purpose and execution policy. Authenticated name and appearance edits
update the next turn's display identity. A conversation's model choice remains
local to that conversation.

Setup begins inside the conversation with a character, greeting, model picker
and invitation to choose a name; the page has one **Customize your Pal** action
and no nameless label. In the dialog an empty name shows "Give your Pal a name."
(Save stays off, and Enter says "Give your Pal a name to save it."), and a name
another Pal already has shows a warning but is allowed. These welcome messages are local interface
content; they do not start a model turn or the Pal's computer. Customize opens a
two-column dialog: color and character choices on the left, editable name and a
large animated preview on the right. Save publishes name, model and appearance
together. A failed save retains the choices for retry. Appearance offers three
original characters (Pixel, Sprout and Spark) in five colors. It is part of the
shared SDK profile, so CLI metadata edits and desktop edits survive restart.
Older profiles without appearance display Pixel in green without changing the
stored revision. An unavailable model catalogue leaves setup and customization
usable; the Pal may use the host's configured model when its own model is null.

A Pal has one model, and it is the model of its conversation. The Pal's settings ("Model") and the
model control under the composer's `+` menu are two views of it: both read the Pal, and a pick in
either one changes the Pal (the same update the Customize dialog makes, so it waits for active work to
stop like any Pal change). The next message, including in a conversation that was already messaged,
runs on that model, and nothing is saved per conversation: no model is pinned to a Pal's conversation,
and a choice an earlier version pinned there is ignored. Auto is not offered for a Pal.

Opening a Pal requires a ready, trusted CLI connection that reports the same
Pal id and approved workspace. If Windows path resolution changes only letter
casing, the host preserves the profile's stored spelling after verifying that
both paths name the same physical directory. A failed open keeps the profile
available for retry and retains the original metadata error.

Creating a Pal makes exactly one. Save holds the saving state only for the create call itself
(a synchronous guard in the dialog and in the app, so a double click or two Enter presses cannot
start two), and the renderer sends one request id per dialog: the main process keeps creates in
flight and the last 32 finished ones by that id, so a repeated id returns the same Pal and sends
nothing new to the host. Starting the new Pal's own host then runs separately: the Pals page shows
**Opening *name*…** (with seconds after two, **Still starting *name*…** after ten) and the sidebar
row says **Opening…**, with **Cancel**, and none of it disables Customize, **New Pal**, Pause or any
other Pal; a new Customize dialog always starts empty and enabled. A name that matches an existing
Pal ignoring case, spacing at the ends and the Turkish dotted and dotless i is refused, in the
dialog and again in the main process, with a suggestion ("You already have a Pal called “pamir”.
Try “pamir 2”."). The refusal is said once, in red, under the name as the person types, in a line that is always
reserved so nothing moves, with the suggested name kept together; Save is switched off while the
name is taken. There is no "you can keep this name" hint. A new Pal's default model is chosen from models a
connected provider lists: the composer's current choice first, then the configured default,
and when neither is listed that provider's recommended (else first) model. A configured model
no connected provider offers is never preselected. The sidebar's **Opening…** goes as soon as
the Pal's conversation is on screen, not when every background read behind it has finished. If the start fails or is cancelled the Pal stays created: the page says "*name* is
created, but it could not start." with the reason, **Retry** and **Dismiss**, and nothing stays
busy. The e2e flows hold or fail the start with a gate in the main process
(`e2e/pals-create.test.mjs`), so none of them waits on the clock.

### Starting a Pal for a waiting message

A message sent to a Pal from an ordinary conversation waits in the Pal's inbox
until the Pal next runs. The Desktop asks separately whether to run it now, and
the question never blocks the sender: the tool has already returned its receipt.

- After an approved send, the line under the tool row becomes a card: "*name* is
  not running. Start *name* to let it read your message on its own computer."
  with **Start *name***, **Not now** and the existing link to the Pal's messages.
  When the Pal's computer cannot start on this machine the card says what is missing,
  **Start *name*** is switched off and **How to set up** opens the steps, instead of offering
  a start that would fail.
  **Not now** puts the quiet "Sent to *name*'s inbox" line back. A Pal that is
  already running gets no question ("*name* will read it at its next step"); a paused
  Pal's card says so and offers **Resume *name***.
- The Pal's own page (the context card) shows "1 unread message" with **Start
  *name*** while the messages wait, "*name* is reading your messages." while a run
  reads them, and the failure with **Retry** and **Dismiss**. A failed start belongs to the
  moment it happened: it stops being shown when the person dismisses it, when the Pal's
  computer is in another state than when it failed, or after a successful start, and the
  message keeps waiting. The sidebar dot beside the Pal marks a message the person sent and has
  not opened; its tooltip says whether that message is waiting, being read, or could not be
  delivered ("*name* could not be started. Your message is still waiting." in an amber dot).
- **Start** is validated and recorded in the main process: `startPalInbox(palId)`
  checks the Pal still exists and is not paused, opens its own CLI host through the
  usual open path, mints the evidence for the click itself (the page supplies only
  the Pal) and calls `namzu/pals/inbox/start`. Repeated clicks while a start is live
  join it. `palInboxStart(palId)` only reads `namzu/pals/inbox/status`
  (`{ v, palId, waiting, state, message? }`); an older runtime without the two
  methods shows no question.
- While the host runs the dispatch the card says "*name* is reading your message."
  and then "*name* read your message." with **Open *name***, which opens the Pal on
  the conversation its run wrote to. Nothing is navigated for the person; the sender's
  conversation keeps focus. The Pal's tool approvals appear in the Pal's tab, never in
  the sender's.
- If the Pal's computer is missing, nothing starts and the card says "*name*'s
  computer is not available on this machine yet. Install and start Docker or Podman,
  then start *name* again." with **Retry**; any other failure reads "*name* could not
  be started. Try again in a moment." The e2e `ux-pal-start.test.mjs` runs both: the
  success flow swaps `@namzu/sandbox` for a recorder computer through
  `NAMZU_E2E_PAL_COMPUTER=fake` (test-owned, in `e2e/cli-entry.mjs`) so the real host
  and the real dispatch read the message on a machine with no container engine.

Save opens an owned conversation with a stable English introduction from the
original profile revision. It starts no paid inference or guest computer, and
the introduction remains visible through later messages, reloads and renames.
Pal chat presents user messages and completed public replies as chat bubbles.
Explicit final answers supersede unphased parts of the same identified message;
reasoning, commentary and tool narration stay outside the public chat. Actual
Typing, Working and approval-waiting states provide concise progress, and real
errors remain visible. Pal conversations have no separate Activity or Changes
pane. The Pal card summarizes recent actions and reveals completed file changes
inside Outputs. Live and moved panes preserve the admitted tool timeline without
rendering a technical activity list. Current cold history restores public messages,
not old tool receipts, so card summaries describe only the retained view.
Ordinary conversations keep their Activity and Changes panes.

The [native Windows Pal receipt](../../research/runtime-desktop-20260930/artifacts/pal-chat-native-windows-safe-20261005.json)
records two real Zen replies from `space-bunny-free`, saved-name identity,
English introduction, Turkish language follow-up, actual Typing and Working
states, matching messages through full restart and aligned composer centers.
It used a separate owned conversation and retained the existing Pal profile and
draft. Fresh profile customization remains covered by regression tests; this
native run did not start a guest or exercise tools/control. Final native
diagnostics reported no errors. The shared header remained 52px across ordinary
and Pal views; repeat warm samples were 41–62ms, while first cold external-engine
loads took about 1.2s. These are observations from that run, not latency guarantees.

The composer keeps text and its placeholder vertically aligned with its buttons.
Approvals remain readable; their decisions require actual current guest authority.
Once setup saves the profile, the central character disappears. A persistent card on the
right shows its live 3D character, computer, owned recent conversations and
current completed change receipts. The pencil beside the character opens
customization. At an available chat-stage width of at least 720px, the card
reserves its own right column without overlapping the transcript or composer.
It is 240–300px wide, with bounded vertical scrolling in short windows. Below
720px, the same profile becomes a compact identity and computer-status row above
the full-width conversation. Its keyboard-accessible trigger opens the existing
details in an anchored popover; dismissal restores focus, and the full character
scene mounts only with the visible details. The breakpoint follows the actual
pane rather than the browser viewport, so split panes use the same behavior.
A small settings icon beside the Pal's
name opens its communication settings. Planning tasks appear inside this same
card, between Computers and Recent activity, as **Progress** milestones with
reported state icons and a completed-step count whose two numerical values use
small keycap-style capsules; the words between and after them remain unboxed.
Step titles and compact state badges share a row; unresolved dependency context
sits beneath its owning step. Long titles wrap while the state badge keeps its
own column. The count is ordinary text rather than keyboard-input markup.
A finished plan starts folded;
its step titles remain available through the keyboard-accessible disclosure.
Open or failed steps start visible. Dependency labels resolve task subjects;
failed prerequisites remain visible as needing attention but do not invent an
unresolved wait after the runtime treats them as terminal. Pal progress appears
only inside the card, without a duplicate summary above the composer, including
while the profile catalogue loads. Saved Pal view preferences that previously
opened Activity or Changes restore with those panes closed. The Pal route excludes
their DOM and layout column even while its profile catalogue loads.
Recent activity rows are noninteractive summaries; completed file outputs expand
within the card. Empty activity and output sections are omitted. Pal views do not poll for background-shell counts that have no
visible consumer. Ordinary conversations retain their Activity
task list. Pal conversations hide the transcript scrollbar and its reserved
gutter while retaining wheel and keyboard scrolling through a named focusable
conversation region. The existing profile toggle can hide either the full card
or compact row. The computer-tab control uses a monitor icon and a descriptive
tooltip, distinct from the neighbouring new-conversation plus.
Neither empty outputs nor a disconnected computer imply completed work.
Customizing an existing profile preserves the selected
conversation. Its default model applies to future conversations.

The earlier [native responsive layout receipt](../../research/runtime-desktop-20260930/artifacts/pal-card-responsive-native-safe-20261005.json)
records the preceding card design at a 706px chat area, both sides of its former 720px breakpoint,
Activity open on Sıtkı, a wider window, a short window and the existing profile
toggle in a 380px pane.
It preserves the native viewport, profile visibility, messages, drafts, model
settings, workspace placement and computer allocations. The
[current card capture](../../research/runtime-desktop-20260930/artifacts/pal-card-responsive-native-20261005.png)
records its compact width before Communication moved into the settings icon. The earlier
[wide capture](../../research/runtime-desktop-20260930/artifacts/pal-context-layout-wide-native-20261005.png)
records the former separate transcript, Pal card and Tasks columns. The
[settings and tasks preview receipt](../../research/runtime-desktop-20260930/artifacts/pal-settings-browser-proof-20261005.json)
checks the current shared card, hidden-profile reopening, short-window scrolling,
keyboard focus and ordinary conversation behavior using isolated in-memory
fixtures. It makes no model requests or computer calls.
The [native Windows settings and task receipt](../../research/runtime-desktop-20260930/artifacts/pal-card-settings-native-safe-20261006.json)
verifies the real settings dialog, task summary focus/reopening and hidden
transcript scrollbar with wheel/PageDown access to the last message. A renderer
reload preserves the current window, tabs, messages, profiles, model selections,
drafts and computer generations/control. The final view retains the requested
Pal card and closes Activity; other conversations' presentation stays unchanged.
The [earlier native card](../../research/runtime-desktop-20260930/artifacts/pal-card-tasks-native-20261006.png)
records the task list before the Progress milestone presentation. The
[loaded native settings dialog](../../research/runtime-desktop-20260930/artifacts/pal-settings-dialog-native-20261006.png)
shows Sıtkı's existing outgoing message and wake grants for Kiro without changing
either grant.

The customization preview and saved Pal card use locally generated Three.js
geometry, loaded only when needed, with idle motion, blinking and pointer
tracking. Pausing freezes the card's scene; resuming restarts it. Hidden or
offscreen scenes stop rendering. Each visible character holds an exclusive
scene lease. A renderer retains at most two idle scenes for reuse with the same
character, color and size. Detaching a view removes its canvas, stops animation
frames and disconnects its listeners and observers; its idle scene may retain
the WebGL context without drawing. Eviction, invalid contexts and failed
initialization dispose the scene's renderer, geometry, materials and textures.
Reduced motion discards active and idle decorative scenes and uses a static
character with the same selected appearance, as does unavailable WebGL. This
decorative cache does not retain a guest computer connection.

Each Pal requires its own [local guest computer](../sdk/local-pal-computer.md) for tools.
Start computer uses the owning Pal runtime; a missing engine or image produces
an unavailable state with the setup reason. An unpaused Pal can still exchange
text while offline or while the operator controls its computer. These turns
expose no tools or host execution fallback. A later turn can use the actual
ready guest after explicit startup or returned control. Pausing still refuses
new model requests, and checkpoint continuation requires guest authority.
The card's **Computers** section
shows an actual guest thumbnail beside the Pal computer and a separate host row
from the native device's real hostname. Selecting the guest opens a full content
view, with a persistent noVNC framebuffer stream. PNG captures are used only
for the small card thumbnail; the full view does not poll screenshots.
Offline, capture failure and unsupported control remain explicit states; this
view does not simulate installed apps. The bundled guest supplies a real Openbox
desktop, a themed wallpaper, a tint2 dock and Chromium, Terminal and Files launchers.
Chromium's bundled New Tab page shows the clock, web search and 15 installed
application launchers, including Blender, FreeCAD, GIMP, Inkscape and Draw.
The omnibox is blank on home/new tabs; navigated sites retain their normal address.
The bundled extension and a scoped startup check select that page without
rewriting browser policies or the saved guest profile. Short guest
viewports keep all five-column application rows visible; narrow layouts scroll.
The launchers use a guest-only native messaging host with a fixed extension origin
and fixed application commands. Closing/reopening the browser leaves the desktop
running. Existing images need an explicit rebuild and computer restart for these apps.
Guest browser and file tools do not fall back to the operator's device.

The owning pane places ordinary conversations, Pal chat and the Pal's computer
in one tab row. All use equal 220px by 28px frames inside the shared outer header, each 4px from the header's top.
That header stays in place when switching between ordinary chat, Pal chat and
computer content. Its height follows the canonical workspace-header token (36px since 2026-11-13; 52px in the receipts below),
with common gutters, so changing the selected view does not move the tab row.
New conversation follows the scrollable tab list. Computer and layout controls
form a separate group aligned to the header's right gutter, including split and
floating chat views. They remain visible when the tab list overflows. The
[native alignment receipt](../../research/runtime-desktop-20260930/artifacts/toolbar-controls-right-native-safe-20261005.json)
checks these views and a narrow window while preserving the live computer,
conversation state and original viewport. Its
[header capture](../../research/runtime-desktop-20260930/artifacts/toolbar-controls-right-native-20261005.png)
shows the spacing between tab creation and the right controls.
Selecting chat returns to its transcript and profile without closing the computer
tab. Selecting the computer shows its live desktop. The computer plus button is
visible only while its tab is closed; an open computer uses its existing tab.
The separate New conversation action remains beside the conversation tabs.
The [native visibility receipt](../../research/runtime-desktop-20260930/artifacts/computer-tab-add-native-safe-20261005.json)
and [header capture](../../research/runtime-desktop-20260930/artifacts/computer-tab-add-native-20261005.png)
verify the current live view without changing the operator's control. Isolated
clones of the actual header check open/closed states, both toolbar roots, narrow
widths and independent panes using the loaded native stylesheet; this check does
not exercise native tab clicks. Closing its tab returns to the same Pal chat and leaves
the guest running. Keyboard arrows move tab focus and Enter selects; closing the
computer restores focus to chat. These selections do not change conversation navigation;
even a pending first send keeps its owning chat when its session is created.
Changing views invalidates pending guest input and control transfers.

The [native Windows unified-tab receipt](../../research/runtime-desktop-20260930/artifacts/pal-unified-tabs-native-safe-20261004.json)
verified one tab list with these equal frames on the same row before the common
header-height correction. Opening an
offline computer view and clicking back to Pal chat preserved the actual
conversation identity without errors. That check did not start the computer
or verify its live stream. The later [native header and activation receipt](../../research/runtime-desktop-20260930/artifacts/workspace-tabs-layout-latency-native-safe-20261005.json)
verified the same header node and stable 52px bounds across ordinary, Pal and
offline computer views. At a 900px viewport the tab list scrolled while New tab
and Pal controls stayed inside the header; native bounds were restored afterward.

Layout controls show chat beside the computer, hide it, or place that same chat
in a small floating window. The split header aligns with the two content panes.
The profile control shows/hides the existing card; in a computer view it opens
above the selected pane. A compact chat button on the full computer opens the
floating chat. Its frame expands from that same corner and shrinks into the
circular launcher when minimized; content fades within the changing frame.
Interrupted transitions continue from their current pixel bounds without scaling
text, and reduced motion settles immediately. Exiting content becomes inert
before its animation finishes. Minimizing/restoring, docking and tab selection preserve the
conversation, composer draft, attachments and model choice. These views do not
create an ordinary conversation. Pal chat uses a compact message composer, with
attachment, model and tool settings under its plus control. Ordinary conversations
keep their existing composer.
The Pal menu provides customization, guarded pause/resume and guarded computer
reboot and Delete Pal. Deletion is also available inside the customization dialog.
Confirmation lists one consequence per line: the Pal disappears from the sidebar and
its computer stops, and its conversations are not deleted and its files stay in its
folder. The folder is named, not spelled: the full path is only a tooltip on that line and
behind **Copy path**. The confirmation also has **Open folder**, which shows that
folder in the file manager and leaves the dialog open: the window names only the Pal
(`openPalFolder`), and main takes the path from its own record of that Pal and reveals it
only when it is an existing absolute directory. The saved conversations, workspace files, profile revisions
and persistent volume remain; this is not a storage purge.
A paused Pal shows **Paused** under its name and reads **Resume *name*** in the same place
on hover or keyboard focus (there is no separate Pause or Resume button), and its
composer says "*name* is paused. Resume *name* to chat." above whatever was typed.
Main validates the exact profile revision, refuses active/queued/review/recovery
work and confirms cleanup through the actual owning computer client before
publishing a terminal profile revision. Failed or unconfirmed cleanup keeps the
Pal visible for retry. Confirmed removal retires its projects and conversation
tabs in every registered window. Offline deletion does not initialize a sandbox
provider or start a guest. See [Pal lifecycle](pals.md#storage-and-conversation-ownership).

The native host validates the guest's exact generation and keeps its allocation
bearer private. An Origin-checked loopback WebSocket proxy exposes only an ephemeral,
single-view, read-only ticket. The renderer's CSP permits that exact local port.
noVNC draws changing framebuffer rectangles directly to its canvas without React
state or JSON IPC per frame. The view stays connecting until the visible canvas
has presented its first frame at the allocation's exact geometry; a successful
transport handshake alone never enables guest input. Disconnect immediately disables
input and offers a reconnect action; route/generation changes close the old viewer. Older images
report live observation as unsupported until explicitly rebuilt and restarted.

**Take over** verifies the allocation generation, fences new Pal work, cancels
owned foreground turns and confirms background job termination before requesting
exclusive operator control. A failed or uncertain stop keeps the control change
refused. The view then forwards mouse, drag, scroll, text and keys through native
IPC into that exact guest. The host pointer keeps its normal arrow. Coordinates
exclude letterboxing. Text input follows the keyboard layout, including Unicode
and AltGr; Tab remains host focus navigation.
Rapid input is serialized; adjacent pending text is combined into bounded UTF-8
batches without crossing key or pointer actions. Native menu accelerators are
suppressed only while the controlled guest has keyboard focus. Navigation and
allocation, chat layout and focus changes invalidate queued input. Host chat and
popups never own guest input, and returning focus cannot revive retired queued
actions. Deliberate input retirement is silent; genuine transport errors remain
visible. Worker credentials never enter the
renderer. Captures and delayed status
replies cannot certify another generation or replace a newer control transition.

**Return control** restores Pal authority explicitly. Queued work remains parked;
the button stays available during ordinary input and drains queued input before
handoff. Offline states and actual control transitions still disable it.
Returning control does not start a model turn. A later admitted Pal must capture
a fresh screen before GUI mutations. An already warm paused Pal can be controlled
by the operator without allowing model work. Providers without the optional
arbitration port remain view-only. The [SDK and local provider](../sdk/local-pal-computer.md#exclusive-operator-control)
document the boundary, including guest-process limitations.

The top Pal status reveals Pause *name* or Resume *name* on hover or keyboard focus, in the
same place and with the same footprint; it is a quiet action, never an outline or filled
button, and it shows no action while the Pal is busy or its change is being saved. A card
without a pause action shows the status as plain text. The computer
status reveals Start *name* over Offline, or Stop computer over Connected,
in the same position; there is no separate start/stop button row in the card.
Connecting is a status without a lifecycle action. A computer requiring stop
recovery reveals Stop computer over Offline before another start is possible.
When no stop recovery is required, unavailable start handlers, including paused
Pals, leave Offline as plain text; disabled stop actions retain their status
instead of showing an actionable label.
Touch layouts show the available action in the same status position. The card
has no separate pause footer.
Stop computer is refused while known turns, queued messages, approvals or
background jobs still own work. Cleanup failures retain a recovery notice and
allow a stop retry. Pausing blocks new admissions, model steps and subsequent
guest operations; it does not itself terminate an already running command.
Customization and pause controls are also guarded while owned work is active.
An unconfirmed background-job stop remains running. Its row displays the
recovery reason and offers Retry stop; only confirmed termination removes that
control. Model status belongs to both the project and selected conversation,
so a delayed landing-page response cannot replace a pinned conversation route.

A model list row may carry an optional `default: true` naming that engine's or provider's own recommended model; the picker marks that row with a muted "Recommended" chip (there is no separate Default row) and its note no longer repeats it. A row may also carry `current: true`, the source's own statement that the model is current rather than an older release: the second external engine marks its alias rows (a row whose id names no version), the Codex engine marks its default row. Codex rows are labelled as the Codex app labels them ("GPT-5.6 Sol"); ids are unchanged.

The native host uses a metadata-only registry connection for saved definitions
and model catalogues. Execution, captures and computer lifecycle requests go
through the Pal's own validated control-directory connection. A new session is
claimed before it is exposed to the renderer. Ordinary project sessions and
another Pal's sessions cannot be adopted. Private control directories are not
listed as ordinary projects or persisted in the desktop's project settings.
The named IPC methods have the same sender checks as ordinary desktop actions;
the CLI's [ACP extension table](pals.md#acp-host-extensions) describes the wire.

### Pal communication management

The settings icon in the Pal context card (a labelled **Settings** button on the
compact bar, when the window is narrow) opens one dialog named for the Pal, with
four sections: **General** (name, status, the model for new conversations, and the
buttons to change the name, look or model, pause or resume, and delete), **Messages**,
**Other Pals** and **Shared activity**. They use the
existing SDK message policies, durable inbox and activity subscription stores.
Opening or refreshing the dialog does not request a model turn or start a
computer. Choices are app-styled switches and pickers, in plain words.

**Other Pals** permissions are directional. The operator can change what this Pal
may send (**Let *name* message *other***) and whether those messages may start the
other Pal; incoming permission is shown separately and edited from the sending
Pal's own view. Turning sending off turns the start permission off too. The start
permission lets a host execute a delivery; it does not install an automatic idle
dispatcher. Active Pal turns can receive accepted messages at their existing safe
execution boundaries, and the CLI retains its explicit finite dispatch operation.

The [actual Sıtkı → Kiro Windows receipt](../../research/runtime-desktop-20260930/artifacts/pal-producer-native-safe-20261006.json)
records a free-model desktop turn using `list_pals` and one `send_pal_message`,
then matches its acceptance receipt to Kiro's durable pending inbox entry.
It preserves the two observed conversations' models, drafts, profiles, tasks,
workspace placement and computer generations, and restores the original
operator control. This producer check does not dispatch Kiro or establish a
recipient answer.

**Messages** lists what was sent to the Pal, with where it came from, when it was
accepted and where it is: **Waiting for *name* to read it** (accepted, not yet
picked up), ***name* is picking it up**, or **Delivered to *name*'s conversation**.
Delivered means the message entered the durable conversation, not that the
recipient answered or completed a task. A message the owner sent from their own
conversation also shows its text and the conversation's title, because the owner
wrote and approved it (the host's `namzu/pals/communication/inbox` answer carries
`receivedAt` for every row and `text`, at most 4,000 characters, only for those).
Messages from Pals and channels show no text. Private profile context, receipt
internals and journal cursors are omitted.

The same owner messages also appear in the Pal's own conversation, as a quoted block
on the person's side ("Sent at *time*") with the delivery status beneath it
(**Waiting for *name* to read it**, **Delivered to *name*'s conversation**), placed by
time among the chat bubbles. The window rereads the inbox when the Pal opens and when
a turn starts or ends. This is display only: it never starts or wakes the Pal. Until the
person opens the Pal, its sidebar row shows a small dot ("New message") after a message
sent from a conversation in this window (history reloaded from disk does not light it).
The dot is kept by main: the renderer tells it through `setPalUnread(id, unread)` when the
dot is set and when the Pal's conversation is opened, and `palUnread()` returns the ids at
startup. Main stores them as `unreadPals` (at most 1024 distinct ids, validated like the rest of
the file) in `desktop-conversations.json`, so the dot survives a restart and a deleted Pal's
entry is not returned. `e2e/pal-unread-restart.test.mjs` sends a message, restarts the app, sees
the dot, opens the Pal, restarts again and sees it gone.

An activity subscription selects a known owned source Pal and its exact original
conversation, plus a recipient. The currently opened Pal must be one participant.
Creation validates the original tenant and pinned profile, publishes a disabled
subscription, records explicit observation/disclosure/receive/wake consent, and
then enables it. A partial setup remains disabled. Disabling uses the displayed
record revision. Team membership is not implied by either permission type.

Main captures the existing conversation's exact Pal, runtime session and client.
Mutations consume a loaded snapshot token and carry the original expected record
revision; replaced connections and stale views must refresh. Failed or incomplete
reads retain previously confirmed rows with an unavailable notice and disable
editing that section. Older runtimes report unsupported management. The browser
design preview does not manufacture message or subscription records.

The browser design preview supports in-memory creation and customization, and
explicitly reports that a real computer needs the native application. This MVP
does not yet run an autonomous background loop, Pal Team or external channel adapter.

## Appearance and message display

The app opens in its dark appearance. **Settings ▸ Appearance** offers light,
system and dark, and the interface font; the local choices survive window reload. The
phosphor-green accents match the operator CLI; the sidebar's own word Namzu is plain serif text
(see [One band at the top](#one-band-at-the-top)). Menu,
panel and message transitions respect the system reduced-motion preference.
In the project and engine pickers the arrow keys only move the highlight; Enter,
Space or a click chooses and closes. Dark-theme muted text, placeholders, control
labels and muted icons use `#979797`, at least 4.5:1 on every dark surface.
The renderer's shared design tokens live in `packages/desktop/src/renderer/theme.css`
for both themes: five durations (`--dur-instant` 60 ms to `--dur-slow` 450 ms) and four easings,
semantic radii (`--radius-chip`, `--radius-control`, `--radius-card`, `--radius-panel`,
`--radius-pill`), shadows (`--shadow-1`, `--shadow-2`, `--shadow-popover`, `--shadow-dialog`,
stronger in dark), named layers (`--z-local` to `--z-toast`) and a translucent ink ramp
(`--ink-1` to `--ink-4`). The older `--motion-duration`, `--motion-ease` and `--control-radius`
keep their values. In dark, the popover layer sits between the surface and the raised surface
(`#2a2a2a`), so a menu is never darker than the control that opened it. Every control shows one
keyboard focus ring, `--focus-ring` (`--focus-ring-inset` inside clipped rows,
`--focus-ring-danger` on an invalid field): a two-pixel gap in the page colour and a two-pixel band in
the accent. It appears for keyboard focus only, never after a click, and in forced-colors mode
the control keeps a system-coloured outline.
Every surface draws its corners, elevation and stacking from those tokens instead of its own numbers:
corners fold onto the five radii (plain circles and 1-3 px corners stay), floating menus and the toast
use `--shadow-popover`, dialogs, the command palette and the update dialog use `--shadow-dialog`, and
layers use the named `--z-*` tiers (a dialog sits below menus, a tooltip is above the dialog, and a
toast is above everything, so a failure shown while a dialog is open is visible). A test fails on a
radius, elevation shadow or layer number written outside that scale.
Messages have a little life. A message you send settles in over 450 ms with a small overshoot (a
slightly smaller, lower start that eases past rest and back), only when it is sent in a live
conversation: a saved or restored conversation, a tab switch and every reply keep the plain fade, and
nothing about the text changes, so selection and the memoised Markdown blocks are untouched. The row of
actions under a message (clock, copy, retry) waits a 100 ms hover-intent beat before it fades in over
120 ms, leaves in 60 ms with no wait, and shows at once for keyboard focus; sweeping the pointer down a
long transcript no longer flickers the rows. A streaming block fades in over 300 ms, not 600 ms.
Panels that open and close by height-free travel (grid rows from 0fr to 1fr, with a fade, over the base
duration) are the task list, background job details, Pal output and folder-access details; the
transcript's own work disclosure keeps its measured height travel. All of it is off under the system
reduced-motion setting (Desktop has no separate in-app setting yet).
Loading is honest about its speed. A skeleton or a loading spinner (the restoring conversation, the
project and archive lists, a Pal's model, the model picker) is held back for 500 ms (`--placeholder-delay`)
and then fades in over 150 ms (`--placeholder-fade`), so a load that finishes first shows nothing at all.
With reduced motion the wait stays and the fade becomes a single step. In the design preview,
`/preview?slow=<ms>` holds the first project read so the placeholders can be looked at (under 500 ms
none shows).
The window keeps the operating system’s caption controls and resize frame; they are drawn at the
right end of the header band (see [One band at the top](#one-band-at-the-top)). Back and Forward
revisit the window’s admitted project and conversation views, with no prompt replay; the adjacent
panel control toggles the sidebar. The View menu offers zoom and full screen only: Namzu is an app,
not a browser, so it carries no Reload, Force Reload or developer-tools item (the tools return in a
development build). Native caption colours follow the chosen appearance.
The window is two flat regions divided by one 1px line: the sidebar and the conversation. Neither has a
rounded corner or a shadow, and the frame uses at most two fills (the sidebar side, which includes the
rail and the menu row, and the conversation). The icon rail is the collapsed sidebar: while the sidebar
is open the rail is not drawn and its controls are the foot of the sidebar, a row at the bottom with
Settings (same name, same tooltip with its shortcut) and, when there is something to install, the update
button with its badge and its announcement. Home is not repeated there, because it leads to the same
screen as the New conversation row; on the Settings and Customize pages, whose own sidebars have no such
row, the foot also carries Home, so the way back is never lost. While the sidebar is collapsed
(by the header's panel control, Ctrl/Cmd+B, a narrow window, or the Changes pane at 1280 px and
below) the 48 px rail is drawn with a New conversation icon button in its header band (36 px) at the top, Search under it (the sidebar's magnifier, one 28 px button) and Settings in its foot (45 px, with the same line above it as the sidebar's foot) at the bottom; a control that had the
focus when the rail and the foot swap keeps it. Opening or closing the sidebar moves the conversation by
exactly the width that changes (288 px open, 48 px collapsed). In a window of 767 px or less the sidebar is an
overlay beside the rail (its left edge is the rail's right edge, 48 px from the window's, and it is placed over the whole grid so it never starts a rail's width further in) that starts under the 36 px header band, so the band's menu, toggle, back, forward and title stay in view and reachable while it is open (the scrim leaves the band undimmed), and the foot is not drawn. The sidebar's header and the top bar's hairline end on
one line: both are 36 px, with the strip of tabs and without it, and in Settings (see
[The frame's numbers](#the-frames-numbers)). The sidebar's band holds the word Namzu at its left and the search at its right (see [One band at the top](#one-band-at-the-top)). Home
owns the chat and blank composer. Spaces, Scheduled and Plugins are not on the rail:
a destination that cannot open is not drawn (no disabled button, no "coming soon"), and
each returns when it exists. Plugins is still reached from the composer's + menu. When
Plugins returns to the rail it is a separate Customize destination with the actual
installed inventory in its sidebar and a searchable two-column list in the main
area. Public and Personal are separate tabs: Personal includes installed plugins
from both project and user locations; Public reads separate catalogue entries,
never installation scope. The native desktop has no public catalogue connection
yet and reports that explicitly. The design preview supplies labelled sample
catalogue entries. Compact rows place an icon, name and description beside an
actions menu containing exactly Try now, Manage and Uninstall.
Clicking a row or an installed name in Customize opens a separate plugin detail
page, with a breadcrumb back to Plugins, the complete description and an
Information section. Installation location, version, status, saved startup
settings and errors come from the actual installed inventory record. Public
details show catalogue metadata without claiming installed or startup state.
The existing live
enable/disable control retains the runtime's restrictions. Breadcrumb Back and
Escape retain the list's collection, search and restore focus. Installation
scope remains metadata in Personal rather than a catalogue category.
Long list descriptions wrap within two lines; their complete text remains in
details. Search uses a rounded field. Refresh reloads the same installed
inventory; sidebar Search returns from details and focuses that field. Narrow
views use one column. Manage opens the full detail page. Try now returns to the
current conversation only when that plugin is actually enabled there, preserving
the draft and sending no prompt. Uninstall remains disabled with an explanation
until a desktop uninstall API exists. The page shares its mutation and ownership guards with
the composer menu, including the restrictions on live changes. The rail has no
overflow menu: **Add new project** lives in the sidebar and the header's menu, and the
sidebar toggles from the header's panel control or Ctrl/Cmd+B. The rail has no
profile control and claims no signed-in account. Settings is the last item; the update icon sits beside it (above it in the rail) and appears
only while there is something to install: an installable update, an offered one when
automatic download is off, or a program that is behind. The manual **Check for updates** is
in Settings ▸ Updates. The sidebar list keeps a scrollbar lane (`scrollbar-gutter: stable`)
and gives it back to the rows through a smaller end inset, so opening or closing a project
never narrows or shifts a row, whether or not the list overflows.

The sidebar paints its final layout on the first frame, and nothing on screen moves because data
arrived. Projects keep their saved order (`projects.json`, the order main lists them in for the first
render, `projects()` and every connection or trust event), so a project that connects, fails, turns
missing or is trusted stays where it is. Main keeps a small picture of the sidebar per profile
(`sidebar-snapshot.json` under the app's user data folder: Pals with their avatar, the newest rows of
each project's conversations with no message content, the projects that were open, the archived count),
written atomically a moment after the lists settle or change and on quit (a Pals read or a project list that failed leaves what was remembered for it in place), and hands it to the page with
the synchronous boot read together with the folded sections. The first frame therefore shows the Pals, the
projects, the open project's conversations, Recents (with its archive button, kept there by the remembered archived count until the archive is read) and the folds as they were left, on a second launch, a
reload and a page that comes back from Settings; a fresh profile has no picture and keeps its
placeholders. The live reads then replace that picture in place: a project's own list replaces its
remembered rows when it arrives (rows that are gone leave, titles change in place) and the rows of a
project that is still connecting stay. The picture is only drawn: nothing that decides whether a
conversation, a Pal or a tab exists reads it, and a remembered row that is clicked before its project
has connected opens when the project lists it (or says it is no longer available), even while the
start is restoring the tab that was in front; only the person's own navigation retires that click, and a
remembered Pal, an archive or a pin asked for on such a row waits the same way. Once the person acts on the
sidebar, a conversation a list delivers is no longer held back by a project that is slow to answer. A project that
becomes ready is listed alone; the others are not listed again. While the start settles (`data-start-settled`
on the sidebar), a row that is shown keeps its place when a background list repeats it with another time,
a conversation that a list newly delivers appears only where it moves no shown row (below the last one),
and it otherwise appears when the start ends or when the person acts; a conversation the person makes,
pins or renames moves at once. Rows that change because a background list arrived never slide; the
150 ms list motion is for the person's own actions. The project in front is open in the first render
and its panel is open without travel; the expand and collapse animation stays for a click. The pane in front reads its
saved message choices on that first frame; while the start is still deciding which tab is in front, a refusal of that read is not
shown as an error (no frame carries the banner, `e2e/sidebar-startup-stability.test.mjs` refuses it once on purpose), and the read is
made again when the start settles, where a real failure is shown. Rows carry a
`data-sidebar-key` (`project:`, `conversation:`, `pal:` and `heading:` plus the id) so a test can follow
them frame by frame (`e2e/sidebar-startup-stability.test.mjs`). There is no Scheduled destination on the rail yet.
The sidebar has no brand button, no "Beta" badge and no workspace menu: the labelled New conversation row is the
primary creation action, rather than duplicating it across icon groups.
The rail has the sidebar's own surface (`--chrome` is `--sidebar`), so the sidebar, the rail and the menu
row are one fill, one step darker than the conversation page in the dark theme (`#121212` against `#181818`; in the light theme `#fbfbfb` against `#ffffff`), and a 1px line (`--sidebar-border`) on the right edge of the sidebar, or of the rail
while the sidebar is collapsed, separates them from the conversation. No corner is rounded and nothing
casts a shadow; the Plugins destination follows the same layout. The sidebar header carries no pixel accent.
The selected destination uses a filled icon and a neutral rounded background.
Hover, press and selection transitions are brief and respect reduced motion.
Navigation uses rounded stock outline icons and filled selected variants;
composer and result controls use licensed SVG assets. Known provider
routes show their service glyphs; other remote or local routes use cloud or
server symbols with the actual provider label.
Home opens an ordinary blank composer, using the same ownership rules as New
conversation. The sidebar control or
Cmd+B on macOS and Ctrl+B on other platforms toggle its list. On macOS, Control+B and Control+K retain their text-editing actions in the message box. On narrow windows the same control opens a drawer
below the title bar. Compact conversation rows appear underneath their owning
project groups. Group expansion is independent of project navigation, and opening a conversation
reveals its owning group. Folder glyphs follow the actual open/closed state with
a short crossfade and panel transition; reduced motion disables
those transitions. Running work, pending reviews and errors remain visible
in a reserved area on each conversation row.
An ordinary blank project or conversation keeps its composer at the bottom, where an open conversation has it (see [The input box and the home screen](#the-input-box-and-the-home-screen)); the first message moves nothing. Its inset upper strip shows the project and local computer, and only
while the conversation is empty (it fades and collapses over 150ms after the first send, and
never appears while a saved conversation loads); the execution engine is chosen in the model
popup instead. The project menu switches among ordinary project
contexts or opens the native folder chooser; it never adopts a Pal's managed
workspace. The message box is one row when it is empty and grows with the text. The lower row places attachment,
plugin and settings access beside the permission control on the left, with the
selected model and Send or Stop on the right. Only the selected model trigger
reads as text, with no provider glyph: the model name in normal weight, then the
effort in muted text (Low, Medium, Extra High, Max). Its accessible name carries both
("Model: GPT-5.6 Sol, effort: Extra High"); a composer narrower than 420px hides the
effort word and keeps the name. Model rows stay textual.
Send shows a busy indicator while the prompt is being admitted. Model popups
retain their mounted control while focus moves into the menu. The first-message
first message changes no layout; merely focusing the editor does not change its layout. Pal conversations use
the compact, always-docked composer described above; its plus popup keeps model,
permission, attachment and plugin controls accessible. The model control opens the
effort panel when the model offers a choice of effort, and the model list otherwise. This holds for
the second external engine too: its catalogue rows carry the levels the engine reports, and picking
a new level restarts the engine between turns (see [Native engines](native-engines.md)).
The effort panel's header is left-aligned: the effort in the accent colour above the model
link, and a compact engine chip on the right (the engine mark and a chevron, named "Engine:
<label>"). There is no reset icon: double-clicking the slider returns to the model's default
effort, the default stop is drawn as a larger dot, and the slider's value text says "(default)"
there. The engine chip, also in the model list's heading, opens a third view of the same
popup ("Choose an engine", Back returns to Effort or Models). Its rows show the engine mark,
a check on the current one and, on a started conversation, "Opens in a new tab" for every other
engine. An engine that is not on the computer is not a dead end: its row reads "Not installed" with
**How to install**, and opening it shows what to run for the system in use (Codex CLI:
`npm install -g @openai/codex`; the second external engine: its own installer, a shell command or,
on Windows, a PowerShell one, and its npm package as the other way), each with **Copy**, and **Check again**, which reads the engines again so a program installed
since turns into a choice without restarting the app ("Still not found." otherwise). Settings ▸
Updates shows the same commands and a **Check again** for a program that is missing, and says "Not
installed" once. An engine that is installed but signed out fails with its own error (Codex: "Codex
needs you to sign in with its own account."); the banner then adds "Sign in to Codex in a terminal
first" with the command to run (`codex login`; the second engine asks on its first run),
**Copy**, **Open terminal** (a shell tab in the project) and **Retry setup**, and the model trigger
reads "Sign in to Codex" (or "Not available" when the cause is not a missing account) instead of staying a grey bar. "Not available" always carries its reason in the tooltip and the accessible name ("OpenAI isn’t connected. Connect it in Settings.", "This engine offers no models right now.", or that the list did not arrive). When the engine is not Namzu, the
model trigger shows its small icon before the model name.

The popup keeps one width in all three views (effort, models, engine), so a step never changes its
shape; a heading that does not fit beside its controls wraps them under it, so the engine mark never
covers "Choose a model". Wherever the Desktop | CLI switch is shown, one line under the heading says
what the side in force means ("Desktop: you chat with this engine in this window." or "CLI: sending
opens this engine in a terminal tab."). The provider column's icons carry their name as a tooltip
and as their accessible name.

The model list is compact: 30px rows, 12px group headings, and a height of at most 60% of the window, scrolling inside. Its heading carries the engine chip and, on a long list, a search button (or the `/` key); there is no refresh button, no Retry button and no "Use a model ID" row. Opening the list re-reads a catalogue that failed or has gone stale (older than two minutes) once in the background, showing the last good list meanwhile; if that read fails the list shows one muted line, "Couldn’t load the model list. It will try again next time you open this." The list ends with the models; it has no "Current model" section for a model outside the visible list. The provider column marks the provider in use with a small dot, whichever provider's tab is open. GPT names written "GPT-5.6-Sol" by an API provider's catalogue read "GPT-5.6 Sol"; ids are unchanged. A Zen list shows its free models under a "Free" heading and the models with a stated non-zero price under an "API key" heading (a model with no published price follows under "Other models"); each catalogue row carries an optional `group: 'free' | 'key'`, set for Zen only and stored with the row in `model-lists.json` (an older stored row without it still reads). The headings use the 12px group-heading style, are not rows (arrow keys skip them), are read out as part of each row's name, and appear only when the list holds both groups: a list with only free models shows none, and one with only key models keeps the per-row "(API key)" note. Search keeps a heading only while a row under it still matches.

Starting an engine is cheap to the person and cheap to the machine. Choosing Codex or the second external engine in the engine view never waits for the engine to answer: the host starts reading its models in the background and the choice is acknowledged at once. While an engine process is actually being waited for (a build never read before, so no stored list can be shown) the model trigger reads **Starting Codex…** (or the second engine's name in the same form), with the seconds waited (`Starting Codex… 3s`) once it takes a second, instead of a blank or the previous model; it is announced as "Model, Starting Codex". A stored list shows at once and is revalidated in the background, so nothing is shown while it is. Behind that the CLI host spawns the engine's executable once per use: the Codex app-server that listed the models stays running (closed after two idle minutes, and when the connection closes) and the conversation's first message takes it over, so opening the picker, choosing the engine and sending a message start one process, not two or three. A model list read less than ten minutes ago is served from memory; an older one, or one read in the previous run, is read again in the background, and the last good list of each installed build is kept in `engine-models.json` in the CLI home so a later launch names the default model without waiting. A model the person chose that an older list lacks is looked for once more in a list read now before it is refused.

Model lists persist across launches. Main keeps the last good list per provider in `model-lists.json` in the app's data folder (at most 64 lists and 1 MiB, written to a temporary file and renamed; a corrupt, oversize or foreign file is ignored and rewritten by the next success). The key is the engine, the provider id and a short hash of the provider's id and label as `providers/status` reports them, plus, for an external engine, the `identity` the status row carries (a short hash of the installed executable's path, size and modification time), so an upgraded engine finds no list under its new build and the old one is pruned at once; the status exposes no account or credential field, and the selected-model echo and conversation ids are not part of the key, so every conversation of a provider shares one list. Because the status carries no credential, a sign-out or account change is seen only when a provider row leaves the status or changes: main then deletes that engine's lists for the missing keys, so the next sign-in reads fresh rows instead of the earlier account's. A source that fails is retried at most once a minute, not on every open. A stored list answers `models()` at once with its `fetchedAt`. Main then asks the CLI once per key in the background (never twice at the same time) when the key has not been read in this app run, when the list is older than 6 hours, or when the CLI refused a model choice (the list that offered it is marked stale). A refresh that returns different rows replaces the list and sends one `model-catalogue-updated` event (engine and provider); the renderer then re-reads the matching scopes while the old rows stay on screen, so "Loading models…" shows only for a provider's first-ever read. A failed or empty listing is never stored: the old rows stay and one diagnostics line is recorded. Pal projects and the Pal composer's `palModels` are always read live. A model id not in the previous stored list is stamped with `firstSeen` and wears a small muted "New" chip in the picker for 7 days; nothing is marked on a key's first stored list. A warm launch shows rows in about 0 ms instead of the source's 0.6 s (Codex) to 1.4 s (the second external engine).

The filled effort track is a WebGL2 ordered-dither surface in the accent ramp (deep green to teal to accent to mint) with drifting shimmer, rising sparkles and a thumb bloom that all grow with the level; without WebGL2, or after a lost context it is the plain CSS fill, and under reduced motion it draws one static frame.

Pasting keeps text: when the clipboard carries text, the text is inserted and any
accompanying image rendering is ignored. Files alone are attached when attaching is
allowed; otherwise the composer says "Files can’t be attached here." or, for an
engine without attachment support, "This engine doesn’t take attachments yet."
Attached files stay removable on such an engine, but Send is disabled with "Remove
attachments to send with this engine." Removing a chip moves focus to the next chip,
else the previous one, else the editor, and a button-initiated Send returns focus to
the editor. An attachment-only draft counts as a draft: Edit on a queued message
waits until it is sent or removed. The "delivered" strip for live input disappears
once the turn settles (pending and unconfirmed receipts stay), and queued messages
left behind by a stopped or failed turn are labelled "paused" because they only start
after the next message finishes.
The right side of an ordinary conversation's header holds the pane buttons and "…" (View options); the
conversation's actions are under the "∨" after the title. Returning to a blank project
also closes the conversation detail pane. Pal conversations keep their own header.
### In-app command shortcuts

Open **Settings → Keyboard** to find a command by name, scope or key. Click
its binding and press the new keys. **Clear** unbinds the command, **Reset**
restores its defaults, and **Reset all shortcuts** restores all in-app
bindings. Changes apply immediately and are kept across restarts. The
command palette and menu and tooltip hints use the active bindings.

| Command | Default |
|---|---|
| Command palette | Ctrl+K |
| New conversation | Ctrl+N |
| Toggle Terminal pane | Ctrl+' |
| Toggle Browser pane | Ctrl+Shift+B |
| Toggle Files pane | Ctrl+Shift+F |
| Rename conversation | Ctrl+Alt+R |
| Reopen closed tab | Ctrl+Shift+T (Cmd+Shift+T on macOS) |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab |
| Open Settings | Ctrl+, |

On macOS, the defaults that use the primary modifier use Command and Option
in place of Ctrl and Alt. Tab cycling uses Control on every platform.
When a key is already used in the same scope, Settings names the conflicting
command. Different scopes can reuse keys, such as Enter in the composer and
in an ended terminal. Shortcuts ignore AltGr and IME composition. Conversation
actions such as Rename require focus outside a text field. The Keyboard
section shows every available command and its current binding.

The actions menu offers Rename… (Ctrl+Alt+R), Pin or Unpin (Ctrl+Alt+P), New side
chat (Ctrl+Alt+S), Fork, Copy, Move to right pane, Move to new window and Archive…
(Ctrl+Shift+A), with Cmd and Option on a Mac. One component draws it for the header
and for each tab's "…" menu, so the two cannot drift; the tab menu adds Split down.
New side chat, Fork and Copy as Markdown are for Namzu-engine conversations. Rename and Pin
are also available for external engines. A Pal tab offers only its move items. An item that
cannot run is shown dimmed with the reason as its tooltip (a running reply blocks
Fork and Archive, queued messages, a pending approval and background work block
Archive, and a pane holding one conversation cannot move it right). Shortcuts match
the physical key and are ignored for AltGr (which many layouts, Turkish Q among them,
report as Ctrl+Alt), during IME composition and while a dialog is open.
For an external engine, Rename saves a title in Desktop. The dialog starts with the current
title. Enter saves, and an empty name restores the automatic title. Pinned conversations lead their project list and
Recents with a small pin glyph after the title, and in the conversation's tab. Rename, Pin, Fork and Copy as Markdown also work on a sidebar row that has no open tab, because the app adopts the conversation first; only a tab held by another window refuses them. A chord with nothing to do (a Pal conversation, an action the engine lacks) is left to the system; a chord whose action is blocked announces the reason. Fork copies the history into a new conversation in
the same project and opens it as a tab in this pane. Use **Fork from here** beneath
a prompt to copy only the history before it. The new tab opens with that prompt
as a saved composer draft, and the original conversation stays intact. Wait for
the reply to finish, clear queued messages and answer pending approvals before
forking from a prompt. **New side chat**, also
available as `/btw [question]` in an open Namzu conversation, opens a temporary
panel beside the conversation, even while a reply is running. The small model
uses a bounded excerpt of recent messages and can answer follow-up questions.
Close the panel or press Esc to discard it. Side messages stay out of the
sidebar and saved history. Copy offers the last reply, the conversation as
Markdown (refused with a message above 4 MiB), the conversation ID and the project
path, and confirms with a short "copied" toast. Archive keeps the confirmation
"Archive this conversation?" with Cancel and Archive.
Every transient message in the window is a toast (Base UI Toast, no extra package),
sent with `notify(text, { action?, tone?, timeoutMs? })` from `renderer/notify.ts`,
which any code path can call. The tone is `neutral`, `success`, `warning` or `error`;
an error is announced assertively and the others politely. A toast lasts 4 seconds, 6
for a warning, 8 with an action or for an error, and `timeoutMs: 0` keeps it until it is
dismissed. One shows at a time: a newer notice replaces the one on screen, unless that one is an
error, which is never closed by a newer notice before it has gone: the newer notice waits its turn
(errors wait ahead of the rest, only the newest of the others waits, and the same words are never
shown twice). Archiving
several conversations in a row merges into one notice, "3 conversations archived", whose one
**Undo** restores all of them. A conversation restored meanwhile (from the archived list, or by that Undo) leaves the notice: the count
follows ("3" becomes "2", and "2" becomes the singular form), the notice keeps the time it had left, a notice with nothing left to undo goes away,
and Undo restores only the conversations that are still archived (`archive-notice.ts`). `notify` also takes `tooltip` (the full text a sentence
shortened). Hovering or focusing the toast pauses its timer; reduced motion removes the
animation. Each pane has its own stack, centred in its conversation lane just above the
composer (the lane's `--composer-height`), so the side panel stays clear; `notify` goes
to the pane focused last. Pin and Unpin offer Undo, Archive offers Undo when the host
can restore the conversation, and an undone reply offers Show, which opens the Changes
tab.
The conversation-details popover is gone; its rows live in the Session pane (see [the session panel](#the-session-panel-the-plan-card-and-commit-changes)).
Opening a detail pane returns the transcript to the available width. Unsupported
artifact and child-session inventories are absent. No floating card sits beside the
conversation at any width.
A project or Recents row shows two icon buttons on its right while the pointer is over it or the keyboard
focus is on it: Pin (Unpin when pinned) and Archive. They take the place of the relative time in the same
frame, with no fade, so the time and the buttons are never shown together and the row does not shift; the
title fades under them instead of moving. Archive acts at once when the host can restore a conversation and
offers Undo in the toast; without a restore path it keeps the confirmation dialog. The full conversation menu
(rename, pin, fork, copy, open in, move, archive) opens on right-click or with the context-menu key or
Shift+F10 on a focused row. A name chosen while that conversation's reply is still running is kept by the host
(`CliAcpRuntime.holdName`) and also written to `pending-session-names.json` in the Namzu home, then saved to the
conversation when the reply ends, when the conversation closes or at the next start; the entry is removed only
after the name was written, and a failed save is logged once. After the pointer rests on a row for 450 ms a card opens to the right of the
sidebar with the full title, the relative time, the computer it runs on, the project folder and, when the
project exposes one, the git branch. The branch comes from the cached project repository read, never a
guess, and the line is left out when it is unknown or the head is detached. The card closes when the pointer
leaves, on scroll, on click or drag, and while a menu is open; it does not open for keyboard focus or touch.
The sidebar uses one folder glyph per project and plain conversation
titles. A project's conversations (and its terminals) are its children: a 1 px guide line runs down from the
centre of the project's folder, the rows sit inside it, and their titles (and "Show more") start 16 px right of the
project's name, so they read as belonging to it. The line, the 2 px gap and the rows' 6 px leading edge are tokens in
`theme.css` (`--sidebar-nest-line`, `--sidebar-nest-inset`, `--sidebar-nest-row-padding`); row height, spacing, the
hover and selected fill and the state marks are as in [The frame's numbers](#the-frames-numbers). Recents stays a
flat list grouped by day, at the full width. A conversation started while a project is the open one is listed under
that project (`e2e/sidebar-nesting.test.mjs`). Each group initially shows five conversations, keeping the active one
visible when it lies beyond that limit. Show more reveals additional loaded
rows. Project headings omit connection dots; connection failures and recovery
remain in the existing project status surfaces. Active and running conversations
remain visible beyond that initial limit. Only the accepted navigation's
originating list highlights the active conversation; selecting Recents does not
also select its project copy or folder.
Folder headings are selected only on a blank project route. Activity indicators
remain shared by both copies. Recents repeats the loaded conversation records
across known projects, deduplicated by session ID and sorted by their saved update
timestamps. It shows the ten most recent records plus any active or running
conversation outside that limit. A recent row opens the same conversation as its project row and reads the
same session state; it does not create another session. Recency reflects loaded
index metadata rather than an inferred visit history or live-event timestamp.
Equal timestamps use the immutable session ID as a final ordering key in Recents
and command search. Opening a conversation or refreshing a project index does
not reshuffle tied records; a newer saved update timestamp can change the order.
Idle timestamps appear on hover or keyboard focus. Running turns show a small
neutral spinner at the right of both rows; stopping the turn clears both
indicators even while another conversation is open. Approval requests retain
their approval icon priority. Pending tools, queued messages and background
shells alone do not imply a running turn. The state area keeps a fixed width to
avoid moving the truncated title; reduced motion leaves the running indicator
visible without rotation. Errors remain visible.
Search sits at the right of the sidebar brand header. Clicking it or pressing
Cmd+K on macOS and Ctrl+K on other platforms open the same centred command
palette. It searches conversation titles and project names, and includes New
conversation and Open folder actions. Arrow keys navigate while the search
field retains focus; Enter activates the selected action. Escape and an outside
click dismiss the palette and restore focus without cancelling a running turn.
The palette reads conversation indexes from connected, trusted projects when
opened. A failed or unavailable index produces an explicit partial-results
notice and Retry. Search does not start model work or resume sessions by itself.
Search also looks inside conversations: once two or more characters have been typed and
typing has paused, the palette asks each ready project's engine (`namzu/conversations/search`,
below) for conversations whose replies or tool output contain the text, and a conversation
that matches by what it said stays in the list with a one-line excerpt. The engine also finds titles
and replies from conversations older than the Recents list. Titles and project names already in the
palette still match at once, without waiting. Archived matches appear under **Archived**. Opening one
shows its transcript with a disabled composer and a **Restore** button that returns it to Recents. The search covers what a
reply said and what a tool returned; text typed by the person is not part of the engine's search
index. A match inside a tool's output shows only "Found in what “read” returned", never the text,
because that output can hold anything the tool read (a settings file, a key) and the list is one keystroke
away; the text of a reply is shown around the match. A search that fails leaves the title matches alone. The result is at most 20 conversations
per project, and the text typed and the excerpts are never logged.
Conversation history is also loaded when its project is opened; an unopened
group's lack of rows does not imply that the project has no saved conversations.
Other project groups default to collapsed. Opening a project or a conversation
from its project list expands that group; opening Search or refreshing its
catalogue preserves the operator's expansion choices. Selecting Recents does
not expand the owning project group.
The model control is one menu inside the composer; the
provider and exact model choice are edited there before the next message.

Assistant replies render headings, lists, fenced code and tables. User messages
stay literal. Raw HTML cannot execute and remote images do not load. A user click
opens validated HTTP(S) assistant links, including a sole safe inline-code URL,
through the main process's system-browser bridge; other schemes remain inert.
Hovering such a link for half a second, or focusing it from the keyboard, opens
a link card: site icon and name, page title, short description, the page's share
image and the destination address. Nothing is requested before that. The main
process then reads the page head from its own in-memory session, without cookies
or credentials, only for `https:` links on the default port whose host resolves
exclusively to public addresses (private, loopback, link-local, carrier-grade NAT,
documentation and other special-purpose ranges are refused, at every redirect
too). It reads at most 512 KiB up to `</head>`, with four redirects and an
8 second deadline; the renderer parses that head in an inert document. Pictures
are fetched the same way, capped at 2 MiB (256 KiB for icons) and shown only when
their bytes are PNG, JPEG, GIF, WebP, AVIF or, for icons, ICO; vector images are
never loaded. Every refusal or failure leaves a card with the address alone and
no error text, and no address or page text reaches diagnostics. Results are kept
in memory for 15 minutes (2 minutes for a page or picture that gave nothing,
including one a host answered with HTTP 429 "too many requests"; a share image
generated on demand, such as GitHub's, can be rate-limited while its icon still
loads, and the card then shows without the picture until the failure expires).
Under reduced motion the card appears without movement.
Tool output remains a separate tool view. Settled answers have a compact
**Copy reply** action alongside optional read-aloud; commentary, reasoning and
tool details do not receive the answer toolbar. In ordinary and Pal chat, the
known message clock and reply controls share one reserved footer row. They fade
in together on message hover or keyboard focus without changing the row's size
or the reader position; touch layouts keep the controls visible. Playback and
pending, successful or failed copy feedback remain visible until settled.
Copying uses the original reply
text, and reports success only after the native write completes. Code blocks
show their language and a separate **Copy code** control; their parsed code
payload excludes Markdown fences and the renderer's synthetic trailing newline.
Copy failure stays retryable without widening the control. The authenticated
bridge writes bounded plain text only and never reads the system clipboard.
Wide tables scroll within a focusable message region, including keyboard
horizontal scrolling, instead of being clipped by the transcript's outer frame.
Messages and tool rows retain their admitted event order. Repeated provider call
IDs in later turns have separate receipts; progress updates do not move a row.
Interface and composer text use Geist and code uses Geist Mono, both shipped with the
app (see [Typefaces](#typefaces)). The interface root is 16px (the base the rem lengths count from),
reply, message and composer text is 15px and fenced code/diff text is 13px (see
[the type scale](#the-type-scale)).
The project and conversation breadcrumb uses 14px medium labels with native
text-box trimming where supported; narrow windows retain the conversation title.
Completed file actions expose their bounded before/after previews in Changes.
Open diff opens the same previews (per reply, see [Reply summary, attachments and dates](#reply-summary-attachments-and-dates)); unified/split display and line wrapping work
without reading additional files. Line numbers refer to the preview, which may
contain only the changed fragment. These result views survive a window reload
while the connection lives; the current restart history projection contains text
messages rather than old tool previews. Tool-only assistant records with no text
do not create a media placeholder in ordinary history; text accompanying tools
and actual media placeholders remain visible. This is a display filter, not a
change to the model's recorded history. Syntax highlighting uses bundled WASM;
the renderer policy allows that compilation without enabling JavaScript eval.
Background work is a tool panel: it uses a separate column of 40 percent of the main area (320 to 560 px)
while the conversation keeps at least 360 px, which is a main area of 680 px or more; narrower workspaces let the
panel take the whole pane (the conversation is not squeezed into a
clipped sliver; a **Back to conversation** button at its top-left, and **Hide panel**, bring it back). See
[The side panels](#the-side-panels). The project and computer chips above an empty composer are one
flat row on the composer's own edges, and everything under and around the box (the row and the gap below it) is the page's own colour, with a soft 24 px fade above the box, at every width, so a long reply never shows
through below it. The panel and conversation widths animate together, and the
details control remains mounted during the transition. Closing the panel or
pressing Escape returns focus to the pane's button; automatic
navigation does not move focus back to an old panel. Reduced motion disables
these transitions. The composer and navigation remain inside the available width.

## The type scale

Every size, weight and line-height the renderer draws is one of the tokens in
`renderer/theme.css`: seven sizes, each with its line-height on a 2 px grid, and three weights. Nothing
is heavier than the strong weight (600), so bold in a reply is no heavier than the reply's own headings.
`renderer/type-scale.test.ts` reads every stylesheet and component and fails on a font size that is
neither a token nor a value of the scale, on a weight above 600, and on a size inside the `font`
shorthand. The pixel wordmark's sizes and the 16 px root (the rem base) are the only listed exceptions.
The font stacks are not part of the scale; they are described under [Typefaces](#typefaces). The roles, icon sizes and accent rules that go with the scale are in [Desktop sizes standard](desktop-ui-sizes.md).

| Token | Size / line | Where it is used |
| --- | --- | --- |
| `--text-caption` | 12 / 16 | tooltips, times, counts, badges, the sidebar's group headings (text weight), the counts on the result line |
| `--text-small` | 13 / 18 | quiet rows (the fold line, the result line, the row under the message box, the waiting bar), sidebar rows, buttons, menus and popups |
| `--text-interface` | 14 / 20 | the top bar's title (control weight), a reply's table (header row in the control weight), tool rows |
| `--text-reading` | 15 / 22 | a reply's paragraphs and lists, the person's message, the text in the message box, a reply's `h3` and below |
| `--text-heading` | 17 / 24 | a reply's `h2` |
| `--text-title` | 20 / 28 | a reply's `h1` |
| `--text-display` | 28 / 36 | the home heading (text weight), with the project's name in the display face |
| `--font-size-code` | 13 / 20 (`--leading-code`) | code blocks, tool output and diffs; `--diffs-font-size` follows it |

Weights: `--weight-text` 400, `--weight-control` 500, `--weight-strong` 600. Tailwind's `text-xs`,
`text-sm`, `text-base`, `text-lg`, `text-xl`, `text-2xl` and `text-3xl` and its weight utilities are
mapped onto these tokens in `theme.css`, so a component class and a stylesheet rule agree. Blocks in a
reply are 0.75em apart. Inline code is 0.9em of its sentence with line-height 1, padding 1 px 4 px and
4 px corners (`--radius-code`). Times, durations, the added and removed counts, percentages and the
cost beside the context percentage use tabular numbers so they keep their width as they change, and so
does every cell of a reply's table. Geist draws its figures proportional by default and has a
tabular set, so the places listed here really do draw every digit at one width.

## Typefaces

The app draws with its own typefaces, so every platform shows the same letters at the same weights.
Four variable files and one static file ship in `packages/desktop/public/fonts/` (built to
`dist/renderer/fonts/`, inside the application's own files):

| File | Face | Used for |
| --- | --- | --- |
| `Geist-wght.woff2` | Geist, upright, weight 100 to 900 | text of the interface and of replies |
| `Geist-Italic-wght.woff2` | Geist italic, weight 100 to 900 | emphasis in replies |
| `GeistMono-wght.woff2` | Geist Mono, weight 100 to 900 | code, tool output, diffs and the terminal |
| `GeistPixel-Square.woff2` | Geist Pixel, shape Square, weight 400 | the display voice: the project's name in the home heading (see [The display face](#the-display-face)) |
| `GeistSerifVF.woff2` | Geist Serif, weight 100 to 900 | the document serif: the word Namzu at the top of the sidebar, the title of Customize and the headings of a document page (see [The brand face](#the-brand-face)) |

They are release v1.9.2 of the type project's own files, unmodified. `theme.css` loads them with
`@font-face` and `font-display: block`, so text is held back for the few milliseconds a local file takes
(measured: the faces are ready 10 to 30 ms after the window's first text is laid out) rather than drawn in
the platform's face and then changed. A `<link rel="preload">` was tried and dropped: on `file:` addresses
the browser does not match it to the font request, warns and fetches twice. `index.html` instead holds
four hidden letters, one in each face (upright, italic, mono and display), which start the four files loading while the bundle is still being
read, so the italic, the mono and the display face are ready before the first italic word, code block or project name. The content security policy
needed no change: `default-src 'self'` covers files of the app's own folder. Weights 400, 500 and 600 are
exact on every platform because the files are variable. Mono italic is not shipped: italic code
(rare in a reply) is the upright mono slanted by the engine, which reads acceptably as a light slant.
Code ligatures stay off: Geist Mono keeps them in a stylistic set that is off unless asked for, and
nothing in the renderer asks.

The stacks are tokens in `theme.css`. `--font-sans-app` is `"Geist"` followed by `--font-sans-system`
(`-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`), and `--font-mono-app` is
`"Geist Mono"` followed by `--font-mono-system` (`ui-monospace, "SF Mono", SFMono-Regular, Menlo,
Consolas, "Liberation Mono", monospace`). `--font-sans` and `--font-mono` point at the first two, so a
machine where a file cannot load falls back to its own fonts. `--font-document` is the stack for the headings of a document page (`Georgia, "Iowan Old Style", "Palatino Linotype", "Times New Roman", serif`): a serif the machine already has, with no file shipped for it, used nowhere else.

**Settings > Appearance > Interface font** chooses *Namzu's own* (the default) or *Your device's*. With
the device's, the root carries `data-interface-font="system"`, `--font-sans` and `--font-mono` point at
the platform stacks alone, and the shipped files are not used for text or code. It applies at once in
every window with no restart. It is kept in the renderer's own storage (`namzu.interface-font`) and
`public/theme-boot.js` sets the attribute before the first paint, like the theme. The terminal reads
its own token, `--font-terminal` (the shipped mono), so this setting leaves the terminal as it is.

### Appearance rows

Each row below is one key in `desktop-settings.json` (`DesktopSettings`, described once in
`shared/settings-catalogue.ts`, so Settings search and deep links find it). A file saved before a key
existed loads with the default. Each is one attribute on the root element, set by
`renderer/appearance-prefs.ts` in every window when the saved value changes, so a change repaints all
windows at once. The window keeps a copy in its storage (`namzu.appearance-prefs`) and
`public/theme-boot.js` sets the same attributes before the first paint, so a restart shows no flash.
The copy is written once settings have loaded, so the first launch after an upgrade (or after the
storage was cleared) shows today's values for one paint, then the saved ones.
No attribute is the value Namzu has always had. The rules are in `renderer/appearance-prefs.css`.

| Row | Key and default | What it changes |
| --- | --- | --- |
| Response font | `responseFont`: `match` | `data-response-font` and `--font-response` set the font of `.chat-markdown` (replies only; `pre` and `code` keep the code font). Choices: Match interface, Namzu's own, Your device's, or an installed font. |
| Transcript text size | `transcriptTextSize`: `medium` | `data-transcript-size` re-points `--text-reading` and `--leading-reading` inside `.transcript`: small 14 / 20 px, medium 15 / 22 px (as before), large 17 / 26 px. The composer, sidebar and dialogs keep theirs. |
| Transcript width | `transcriptWidth`: `narrow` | `data-transcript-width` sets `--frame-column-width` (the composer's column and the home block) and `--turn-column-width` (the conversation): narrow 768 / 736 px (as before), medium 896 / 864 px, wide 1024 / 992 px. Settings keeps 768 px. |
| Motion | `motion`: `system` | `reduce` sets `data-motion="reduce"`: `animation`, `transition` and smooth scrolling are off everywhere, and the script-timed motion (`renderer/motion-setting.ts`, used by the sidebar, transcript, computer chat, Pal and effort-shader code) is skipped. `system` follows the device's flag. `full` ignores the flag in script and in the one global `prefers-reduced-motion` rule in `style.css`; every component stylesheet's own `@media (prefers-reduced-motion: reduce)` rule is gated on `:root:not([data-motion="full"])` too, and the diff view's shadow root asks its host with `:host-context`. Two things still follow the device under `full`: the `no-preference` blocks that switch an animation on, and the separate working-pill window. |
| Auto-dismiss popups | `autoDismissPopups`: on | Off, `notify` gives each notice a timeout of 0, so it stays until closed; a newer notice still replaces it, and only errors and explicit holds queue behind the one on screen. A notice whose time is part of its meaning (an undo or countdown window, `bound: true`) keeps it. |
| Virtualize conversations | `virtualizeConversations`: on | This is not virtualization: every message stays in the page. It switches `content-visibility: auto` on far turns and conversation rows (the browser skips painting them). Off sets `data-virtualize="off"` and paints all of them. The plan said to leave the row out where the transcript does not virtualize; it is kept because the switch changes real paint cost, and that deviation is for the owner to confirm. |
| Light code theme, Dark code theme | `lightCodeTheme`, `darkCodeTheme`: `default` | A select each, with a sample of code under the row drawn in that set (the light sample keeps its light background in a dark window). Diffs, file views, the approval card's diff and the code blocks of a reply take the set of the window's current appearance. The sample has no blank last row. See the table below. |
| Code font | `codeFont`: empty (Namzu's own) | A text box (saved on Enter or when it loses the focus; a name with anything but letters, digits, spaces and `. _ ( ) + & -` is refused with a line under the box; Escape puts the saved name back and leaves Settings open, and a second Escape closes it). Sets `--font-mono` and `--font-terminal` on the root to `"<name>", var(--font-mono-app)`, so code blocks, diffs, file views, tool output and the terminal use it. |
| Code font size | `codeFontSize`: 13 | A list from 11 to 18 px. Sets `--font-size-code` on the root, which `--diffs-font-size` and every code block already read, and the terminal's text size. |

**Code colours.** The five choices are Default, Soft, Vivid, High contrast and Warm. Each is a pair of
bundled highlighter themes, one for light and one for dark, listed in `shared/code-themes.ts`.
The Default light palette uses darker token colours for at least 4.5:1 contrast on plain code surfaces
and on tinted added and removed diff rows.

A fenced code block in a reply is drawn in the same colours (`renderer/chat-code.tsx`, rules in
`renderer/code-highlight.ts`). It uses the shared highlighter the preview card uses, with the set for the
window's current appearance (the root's `dark` class, watched, so a switch recolours without a reload). It is
coloured only once settled: every block before the tail of a streaming reply, and every block once the reply is
done; the tail shows plain text until then, so a growing reply is not highlighted on each update. The language
is the fence's own name (the highlighter resolves `ts`, `sh`, `py` and the rest itself, each loaded once on
demand). A block with no or an unknown language, one over 20,000 characters or 500 lines, and a highlighter that
cannot load stay plain. The coloured spans spell exactly the original text, so selecting, copying by hand and
the copy button are unchanged, and the header is unchanged. Every fenced block sits on `--code-background`, as diffs
and file views do, so the Default set looks the same everywhere, and a plain block (the open end of a streaming
reply, an unknown language) uses the same surface, so nothing jumps when its colours arrive. Inline code is not
coloured. The highlighter themes are not CSS, so `renderer/code-prefs.ts` holds
them: it starts from the mirror (`namzu.appearance-prefs`) and `useAppearancePrefs` updates it after
it sets the root's tokens. The font and size are in the same mirror and `public/theme-boot.js` sets the
two tokens before the first paint. **Open terminals:** `terminal-registry.ts` subscribes to
`code-prefs.ts` and, on every change, reads `--font-terminal` and `--font-size-code` again and calls
`TerminalSession.setFont`, which sets the emulator's `fontFamily` and `fontSize` and fits the terminal
to its pane again, so no restart is needed. A new terminal reads the same tokens when it is created.
**Terminal > Code theme and font** (**Open Appearance**, drawn as the same quiet button as **Find installed fonts**) opens Appearance at the first code row.

The interface font's list of installed fonts comes from the window's own font-listing call
(`queryLocalFonts`, in `renderer/installed-fonts.ts`): the names only, nothing is downloaded, and it
runs when the person presses **Find installed fonts** because the engine needs a click. The list is one
store for the window, so loading it in either font row fills both rows' lists, hides both buttons and shows
a failure in both. Where the call
is missing or refused, the two built-in choices remain. A chosen font is stored as `family:<name>` for
the interface and for replies (`family:<name>`, so a font called `System` is never read as the built-in choice); a name holding anything but letters, digits, spaces and
`. _ ( ) + & -` is refused so it cannot end a quoted CSS string.

Text that is measured once waits for the faces. A terminal opens its emulator after the mono face is
ready (the emulator measures a character cell when it opens and keeps that size), and the tab and
sidebar title fitter measures again when the document's fonts finish loading and when the interface font
changes. `renderer/typeface.test.ts` checks the `@font-face` rules, the stacks and the licence files;
`renderer/terminal-font-wait.test.ts` checks the terminal waits; `e2e/typeface.test.mjs` asks the real
app which font was used for a reply paragraph, a code block and a sidebar row, that the setting
changes it, that the home heading's
project name is drawn in the display face and nowhere else, that the setting turns it off, and that a
name the face cannot draw whole stays in Geist.

### Desktop app rows

The rows the operating system applies. Each is a key in `desktop-settings.json` (`DesktopSettings`,
described once in `shared/settings-catalogue.ts`), and a file saved before a key existed loads with the
default. What the system says is read back by the main process (`osState` on the bridge, type `OsState`
in `shared/os-state.ts`) and the page draws from that, so a change the system refused shows as it is,
with one plain line under the row. The page asks again whenever any window saves a setting and when the
window gets the focus.

| Row | Key and default | Where | What the main process does |
| --- | --- | --- | --- |
| Run on startup | `runOnStartup`: off | Desktop app; Windows and macOS, installed app only | `app.setLoginItemSettings`, then reads `app.getLoginItemSettings` back. The switch shows the system's answer. A refused change puts the saved wish back and says so under the row; a startup entry changed outside Namzu is adopted as the wish the next time it is read. Linux has no installer and no autostart file, so the row is not drawn there. An app run from source never registers itself (it would register the development runtime). |
| System tray (Menu bar on macOS) | `systemTray`: on | Desktop app | A tray icon with **Open Namzu** and **Quit Namzu** (right-click for the menu on macOS). A tray click, a Windows double-click, **Open Namzu**, or another launch shows and focuses the last used window, restoring it if minimised. If the most recently focused window is gone, Namzu uses the next most recently focused workspace window. If all windows are closed, Namzu opens one window with the saved workspace. While the icon is up, closing the last window leaves Namzu running, no longer asks about a running reply (it keeps going) and a closed window comes back from the saved layout, as on macOS. Off, or when the icon could not be drawn (the row says so), closing the last window quits as before. The icon is Namzu's own mark (`tray-icons.ts`) in a dark or a light tile chosen from the system's theme, with a picture for each screen scale (16, 20, 24 and 32 pixels on Windows), and it is drawn again when the system theme changes; when it cannot be made the executable's icon is used. Neither the icon nor its menu ever carries extension state: no dot and no extension rows. An instance started with its own `--user-data-dir` (a test copy) is a test profile (`test-profile.ts`): its tooltip and window title read `Namzu (test: <folder name>)`, its tray icon has a small orange dot (`tray-mark.ts`); the flag naming the usual folder changes nothing. The single-instance lock is per user-data folder. |
| Keep computer awake | `keepAwakeAppOpen`: off | Desktop app | `powerSaveBlocker` `prevent-app-suspension` for as long as Namzu runs: the computer does not sleep on its own, the screen still can. The per-conversation *Keep computer awake* in a conversation (display sleep) is separate and unchanged. |
| Keep computer awake while Namzu works | `keepAwakeWhileWorking`: on | Agent | The same blocker, held while at least one conversation has a reply running or waiting for an answer (`operator.runningReplies()`, looked at on every conversation state change and again right after it, because a conversation reports its end while it still counts as running), released when none has. Its own blocker, so it never lets go of the one above. It sits in Agent because it follows the work, not the window. |
| Keep awake on battery power | `keepAwakeOnBattery`: on | Agent, indented under the one above, disabled while that is off | While working and on battery (`powerMonitor.isOnBatteryPower`, and the `on-battery` and `on-ac` events), no block unless this is on. |
| Pause downloads on metered connections | `pauseOnMetered`: on | Desktop app; Windows only | Windows PowerShell asks for the internet connection's cost (`NetworkCostType`; `Fixed` and `Variable` are metered), at start and every five minutes (`metered-network.ts`). While metered the app does not start a download by itself: updates are found but not downloaded (the **Download** button still works) and the engine feed is not asked. A failed question reads as unknown and nothing waits on a guess. The row says what the system answered. The query was written from the Windows Runtime's documented API and has not been run on Windows in this lane. |
| Use Namzu's own Node | `alwaysUseBundledNode`: off | Tools; installed app | Run tool servers, plugins and hooks on the Node that comes with Namzu even when the computer has a new enough one. Off, the computer's Node is used when it is 22.13 or newer, and Namzu's own is used when there is none (`bundled-toolchain.ts`). Read when an engine starts, so it applies to the next conversation. |
| Command shortcuts | `commandShortcuts`: empty map (use defaults) | Keyboard | Search, rebind, clear or reset [in-app shortcuts](#in-app-command-shortcuts). |
| Quick Entry keyboard shortcut | `quickEntryShortcut`: `Ctrl+Alt+N` (empty is off; not Ctrl+Alt+Space, which another desktop assistant often holds on Windows) | Desktop app; every system | A global shortcut (`globalShortcut`, held by `shortcut-controller.ts`). Pressing it opens a small frameless box near the top of the screen with one line to type in (`quick-entry-page.ts`, a page with its own two-call preload, `quick-entry-preload.cts`). Enter keeps the line and brings an app window forward; the window starts a new conversation with it in the project the last conversation used, or on Home, and sends it. Escape, losing focus or pressing the shortcut again closes the box. If no window is open (the tray keeps Namzu running) one is opened and asks for the waiting line when it is up (`takePendingEntries`). Keys another program holds are not registered and the row says so; clearing removes the shortcut at once. A new conversation reads its saved choices for a moment, so the line waits for them (up to 10 seconds). If the message cannot be sent by then (no model connected), the line stays in the message box. |
| Dictation shortcut | `dictationShortcut`: `ctrl-d` (`ctrl-shift-d` or `off`) | Desktop app | A key handler in the window, only while typing in the message box: it starts and stops voice input the way the microphone button does, and only when that button would work (voice input set up, a conversation open). The default is Cmd+D on macOS and Ctrl+D elsewhere. The Shift option uses the same platform modifier. The stored choice IDs keep their spelling. |
| Voice shortcut | `voiceShortcut`: off | Desktop app; every system | A global shortcut. Pressing it brings an app window forward, focuses the message box and starts voice input when the microphone button would work. With no conversation open nothing starts (voice input needs one). |
| Storage | none (a view) | Desktop app, **Manage** | Opens a view under the row (`storageUsage` on the bridge, `main/storage-usage.ts`). It lists the space by part: *Conversations and work* (the Namzu home: conversations, Pals, the trusted folders list, scheduled tasks), *Engine* (`<app data>/kernel`), *Voice models* (`local-speech`, `local-listening`), *Logs*, *Caches* (Chromium's cache folders) and *Other* (the rest of the app's data). Files are counted, links are never followed, and a tree over 200,000 entries is counted up to there and shown as "more than". **Clear** is offered only on Logs and Caches, asks first (the button turns into "Clear logs?"), and the main process refuses any other part by name, so a request cannot reach conversations, settings or keys. The log being written stays. A file in use stays and the new size says so. |
| Trusted folders | none (a view) | Desktop app, **Manage** | Lists the folders in the engine's trust list, `trust.json` in the Namzu home, and names the list in one short line (it is the list the command line reads on every check; what removing does is said once, in the row's own text). **Remove** asks first, takes exactly that entry off (a parent entry that covers the folder is never touched) and also forgets Desktop's own fingerprint of the folder in `trusted-folders.json`, so adding it back is a first trust again. Desktop cannot import the command line, so `main/trust-list.ts` reads and writes the same file shape (`{ version, trusted }`) itself, under the same `trust.json.lock` the engine takes (`main/engine-state-file.ts` repeats the protocol), after a recovery copy in `backups/trust.json.backup.<epoch ms>`, through a flushed temporary file and a rename. Entries it does not show and keys it does not know are kept. A file that is empty reads as an empty list. A file that cannot be read, or that carries a newer version, is shown as unreadable, trusts nothing and is never rewritten, except by **Start a new list**, shown only then: it asks first, keeps the old file in `backups/trust.json.corrupted.<epoch ms>` (read back and compared before anything is replaced), writes an empty list and says where the old one is kept; if the copy cannot be made, nothing changes. Trusting a folder while the list cannot be read is refused with a sentence that points to this button. The lock protocol takes over a lock left by an exited process, an empty lock older than ten seconds, and a lock with Desktop's own pid that it does not hold. While the engine holds the lock for longer than about two seconds, **Remove** says the list is being saved in another window and changes nothing. A project already open keeps its trusted mark until the app starts again. |
| Plugins | none (a button) | Desktop app, **Manage** | Closes Settings and opens [Customize](desktop-customize.md) on its Plugins tab. (The row was called Extensions; Extensions is now its own section, see [Extensions in Desktop](desktop-extensions.md).) |
| Extensions | none (a list) | Extensions, after Tools | One row for each extension and **Add from file**; a row opens the extension's own screen. See [Extensions in Desktop](desktop-extensions.md). |

On macOS, the shortcut recorder displays Cmd, Control and Option for the corresponding accelerator modifiers.

Closing the window and the tray: `window-all-closed`, the close handler of a window and
`finishWindowClose` all ask one function, `staysRunningWithoutWindows` (macOS, or the tray icon is up).
Quitting from the tray uses the same confirmation as quitting from the menu or with Ctrl+Q
(Cmd+Q on macOS). Namzu asks before stopping a running reply or a known running background task.

**Not added.**

- *Release channel* (`SET-225`): one channel exists. The baked feed is the rolling release `desktop-latest`
  (`electron-builder.yml`, `desktop-release.yml` uploads only there). `NAMZU_UPDATE_FEED_URL` still
  decides the feed for a development run and for a loopback test.
- *Quick access shortcut* (`SET-213`): macOS only, and there is no macOS to check it on.
- *Storage folder, Change and Use recommended* (`SET-220`): Namzu has no movable artifacts or scheduled-task
  folder of its own. Scheduled tasks live in `schedule/` inside the Namzu home, which the command line
  shares and which `NAMZU_HOME` sets for both; there is no artifacts store. Moving it from Desktop alone
  would split the app from the command line's conversations, trust list and schedules. The place is shown
  and can be opened and copied under About, Data folders.
- *Only on this computer* (`SET-243`): Desktop starts no scheduler. The scheduler is the command line's
  (`schedule service install` makes an operating system service that runs without any window), so a switch
  here would describe nothing the app does. No row, no read-only line. The app reads scheduled jobs and pauses,
  resumes, runs and deletes them through the command line's own rules (see [Scheduled jobs, read only](#scheduled-jobs-read-only)
  and [Scheduled jobs, four actions](#scheduled-jobs-four-actions)); its screen is [Scheduled tasks in Desktop](desktop-scheduled.md).

**Data folders** (About, `SET-170`). Open and Copy path were already there; what was wrong were the notes.
The Namzu home note now names `trust.json` (the engine's trust list) and scheduled tasks, and the app data
note names `trusted-folders.json` (what Desktop remembers about each trusted folder) and the project list.
The Namzu home is labelled "conversations and trusted folders".


Shortcuts are stored as `Ctrl+Alt+Space` text: modifiers in the order Ctrl, Alt, Shift, Super, then one key (a letter, a digit, F1 to F24, Space, Tab, an arrow, Home, End, PageUp, PageDown, Insert or Delete), with at least one of Ctrl, Alt or Super (`shared/shortcuts.ts`). The shortcut box records a press by the physical key; Escape cancels; **Clear** removes it. A saved value that is not a shortcut loads as the default. The two global shortcuts cannot be the same keys. None of this has been run in Electron in this lane: the registration, the box and the hand-off to the window are tested with fakes only.

### The display face

The family has a face made of pixels, in five shapes. The app ships one, **Square**, as the display
voice for a few large words. It is never used for a sentence, for text a person or a model wrote, or at
a size below the title size. The serif cut of the family is a separate, single-purpose face (see
[The brand face](#the-brand-face)). The harness picker's pixel wordmark is its own artwork and is unchanged.

Where it is used: the **project's name inside the home heading** ("What should we work on in
*harbor-api*?"). The rest of the sentence stays in Geist. The app's own name is not written as large
text anywhere (About shows it at the size of a fact label), so nothing else carries the face. A project
folder can be named with any characters, so the name is drawn in the display face only when **every**
character of it is in that face; otherwise the whole name stays in Geist, never a mix inside one name.
The name is judged in composed (NFC) form, so a letter that arrives as a base letter plus a combining
mark counts as the composed letter. The face covers Latin letters (including Turkish ç ğ ı İ ş ö ü), digits
and common punctuation; Cyrillic, Greek beyond a few letters, CJK, emoji and control characters are
not covered. An empty name is not drawn in it.

The covered code points come from the font file itself. `scripts/woff2-cmap.mjs` reads its character
map (a woff2 file is one brotli stream, and only `glyf` and `loca` are transformed, so `cmap` is read
as stored); `scripts/generate-display-coverage.mjs` writes the ranges into
`renderer/display-face-coverage.ts`, and `scripts/__tests__/display-coverage.test.mjs` re-reads the file
and fails when that module is stale. After the font file changes, run the generator and format its
output with Biome. `renderer/display-face.ts` answers `displayFaceText(name)` from the ranges;
`renderer/home-heading-name.tsx` draws the name with `data-face="display"` or `"interface"`.

The token is `--font-display`, which is `--font-display-app` (`"Geist Pixel"` followed by
`--font-sans-app`, so a machine where the file cannot load draws the name in Geist). With
**Interface font** set to *Your device's* it is `--font-sans-system`, so no pixel letter is drawn. The
face is declared with `@font-face` (weight 400, `font-display: block`) and started loading by a fourth
hidden letter in `index.html`, like the others. Its ascent, descent and x-height match Geist's (1005,
295, 532 against 530 per 1000), so a line that mixes the two keeps its baseline and its height without a
size correction; the heading is 36 px high with the face or without it. `renderer/type-scale.test.ts`
allows the token in `theme.css` and in one rule of `composer.css` only, refuses it in any component
file, on a selector that styles replies, messages, inputs or code, and at a size under the title size.

The file is the type project's release v1.9.2, unmodified. It was fetched twice, from the tagged tree
(`raw.githubusercontent.com/vercel/geist-font/v1.9.2/fonts/GeistPixel/webfonts/GeistPixel-Square.woff2`)
and from the release archive `geist-font-v1.9.2.zip`, and both gave 28 540 bytes with SHA-256
`80887afede26bc861e92dbfbb17a775d769e46e7c84f336b1c9f17959f60606d`. The file's own copyright line reads
"Copyright 2026 The Geist Pixel Project Authors", which differs from the release's licence file, so
both lines are in `fonts/OFL.txt` and the notices.

Licence: Geist, Geist Mono, Geist Pixel and Geist Serif are under the SIL Open Font License 1.1 (Copyright 2026 The
Geist Project Authors; Geist Pixel's file also names The Geist Pixel Project Authors). The copyright
notice and the licence text travel with the files in `fonts/OFL.txt`, in
`licenses/fonts-geist-OFL.txt` (copied to `dist/licenses/` by `scripts/retain-notices.mjs`) and in item 15
of `THIRD-PARTY-NOTICES.txt`.

### The brand face

The document serif is **Geist Serif** (`GeistSerifVF.woff2`, 49 KB, one variable file, weight 100 to 900, from the
same v1.9.2 release as the other faces). It sets three things: the word **Namzu** at the top of the sidebar (400),
the title of **Customize** (400) and the headings of a **document page** (h1 to h4, weight 500, the Files pane's
rendered Markdown). Body text, tables and code stay in the interface face. The medium weight of the headings is why
the variable file ships and not the Regular file. `--font-document-app` is `"Geist Serif"` followed by
`--font-serif-system` (Georgia, Iowan Old Style, Palatino Linotype, Times New Roman, serif); `--font-document` and
`--font-brand` are that token. **Settings ▸ Appearance ▸ Interface font ▸ Your device's** points both at
`--font-serif-system`, so no Geist Serif letter is drawn then. `src/renderer/type-scale.test.ts` names the only
places that may use it (`.sidebar-wordmark`, `.customize-title`, the document headings), allows only weights 400 and
500, and refuses it in any component; `index.html` draws one hidden letter in it so the file loads before the first
paint.

## Conversation panes and windows

Drag an ordinary conversation tab to another group's centre to join its tabs,
or before/after a tab to change their order. Dropping near the left, right,
top or bottom edge creates a split when there is enough room for two readable
panes. A tinted preview shows the admitted destination. Dragging a tab outside
the native window opens that conversation in a separate registered Namzu window.
The tab's actions menu also offers Split right, Split down and Move to new window
for keyboard use; split actions appear when the owning group supports them.

Right-clicking the tab strip's + button or its terminal button (or Shift+F10 / the context-menu key on
it) opens a menu: New conversation, New terminal, then New conversation or New
terminal to the right or below, then New window. A left click on + still opens a
new conversation (on the terminal button, a terminal). The new tab joins the current pane, then leaves as the same
split or window move the tab menu uses, so the tab that was in front stays in
front. The terminal entries are shown disabled, with the reason, when the
folder is untrusted, not ready, a Pal workspace, or terminals are unavailable.
Each group selects its own conversation, with its own draft, model, attachments,
queued messages and pending reviews. The sidebar, navigation and application
shortcuts follow the focused group. Namzu tabs use the canonical wordmark's N;
native engines keep their engine marks, and thin separators distinguish tabs.

Splits form a recursive layout rather than a fixed two- or four-panel grid.
Each pane has a minimum width of 380px and height of 300px, with a 4px divider.
The available area determines how many additional splits fit; there is no
four- or eight-pane product limit. Existing splits remain readable after a
window shrinks: side-by-side panes whose two minimums no longer fit the width are stacked, one above the other, the
same way at every width (`fitWorkspaceDirections`; the saved direction and ratio are untouched, so widening the window puts them
side by side again), because stacking keeps both panes in view with the same dividers and tabs while a one-pane switch would hide a
running terminal; the page never scrolls sideways. Stacked panes still scroll vertically when their minimum heights exceed the window. The canvas is two boxes: a frame that is measured (its real, fractional size, so a display scale of 125 or 150 percent is exact) and a scroller inside it that scrolls only when the panes need more than the frame has, decided from the layout's own numbers. A scrollbar takes room from the scroller, never from the frame, so it cannot change the size the panes are laid out from; measuring the scrolling box itself once made the page flicker at 125 and 150 percent (a pane a fraction of a pixel too big drew a scrollbar, the smaller box shrank the panes, the scrollbar left, and the box grew back, every frame). `e2e/ux-home-layout-stable.test.mjs` samples the heading, the starters, the box and the canvas's scrollbars on every frame while the window is resized a pixel at a time across the thresholds at 100, 125, 150 and 200 percent, with the home screen, a long draft, an attachment and a split, and fails on any value that goes back and forth or keeps changing with no input. A pane at its minimum height never draws its body over its tab strip: the empty conversation's large heading ("What should we work on in …?") is not drawn when the pane has no room above the message box for it (the composer measures this and sets `data-heading-fits`), and the box with its suggestions scrolls inside the pane (`e2e/ux-layout-geometry.test.mjs`, one, two and three stacked panes at 700 and 900 px). Drag a divider to resize its branches, or focus it and use the
appropriate arrow keys; Shift makes a larger step, and Home/End reach the
readable bounds. Keyboard and pointer changes preserve both branches' minimums.
Group controllers keep stable identities when the tree gains or loses a split.

Returning to a fully loaded tab in the same pane reuses its current transcript,
draft, settings and files, together with confirmed provider, engine and model
metadata. Repeated requests to open the same tab share its pending load. This
reuse is valid only while the tab remains in its canonical group and its runtime
connection generation is unchanged. First opens, incoming transfers, cold
restarts, tabs returning after removal, and reconnects load authoritative state
again. An engine change invalidates affected confirmed runtime metadata and
requires an authoritative refresh. Model capability metadata stays keyed to
the exact session, provider and model choice; choosing another model cannot
reuse a different model's capabilities. Reusing display state does not bypass
the current ownership checks.

Opening an already indexed Recent does not relist every project or reread its
project's catalogue. Main retains the last successful catalogue as display
metadata on that exact project connection; strict history validation still
admits every first read. A replaced connection cannot publish its late catalogue.
Unknown restored or transferred IDs still resolve their catalogue against the
current connection. After canonical pane ownership is acknowledged, a cold selection
shows its own loading shell immediately, with no previous transcript and no
session metadata reads before main registers that session. Authoritative history
then displays before provider, draft, message settings, files and readiness finish
loading. Those independent reads run together after main admits the session.
For a first open, strict project/tenant/Pal history validation succeeds before
main registers the conversation. Runtime context loading is deferred to readiness
and shared with provider/engine reads, so full model context restoration does not
delay message display. Failed or obsolete history reads never register an empty
authoritative conversation.
Persisted, previously prompted sessions also restore strictly scoped history
before loading model context, including when the stable UI ID aliases a durable
runtime ID. Concurrent history display and admission share that exact read;
connection, execution and selection changes refuse obsolete results. Unsent
tabs display their owned local projection and saved draft before restoring a
replacement runtime slot and exact engine/model. Provider and engine metadata,
readiness and message admission still await that shared restoration. An unavailable
model leaves the draft visible and actions blocked; opening the display does not
replay a prompt or choose a replacement model.
If the first prompt is refused before the engine starts, main restores that
prompt only when its draft has not been edited or explicitly cleared since
admission. The state event carries the actual restored draft; the renderer
keeps it visible even if the send acknowledgement arrives after the refusal.
Newer typing, clearing and retyping the same text retain their edit ownership.
This recovery does not substitute a model or effort level or replay the prompt.
The [draft recovery browser proof](../../research/runtime-desktop-20260930/artifacts/send-draft-recovery-browser-proof-20261006.json)
checks the real composer and retained sample draft before and after held send
acknowledgements, edits, explicit clears, same-text retyping and navigation.
It simulates the protocol boundary and does not call a model.
The CLI history request opens one fresh session scope for ownership validation,
strict journal reading and Pal public-message projection. All three use that
scope's captured home. Reading one conversation does not construct or synchronize
the installation-wide listing index; indexed catalogue and write operations keep
their existing store. Folder trust and strict project/tenant and Pal claim checks
remain in place, including when a readable row is archived.
Task snapshots, retry-status checks and desktop metadata ownership reads also
use a fresh direct scope instead of opening the listing index. Retry status
uses the host-authenticated scope's captured home for trust, Pal binding and
checkpoint inspection; the actual retry retains its writer admission. ACP
history loading folds one strictly verified, in-scope, nonarchived snapshot
without an index or provider runtime. Existing embeddings that inject an
indexed storage opener retain it until they supply a direct-read opener.
The optional desktop `readyConversation(projectId, sessionId)` acknowledgement
refreshes tasks and retry state in parallel, sharing an in-flight read only for
the exact client, runtime session and execution/selection revisions. The renderer
awaits it alongside metadata before enabling actions; actual sends and retries
keep their own fresh admission. Failed or obsolete readiness cannot make saved
messages writable. Older bridges without this method retain their original
history-plus-readiness opening contract.
Reopening a previously loaded conversation in the same renderer can first show
its saved messages immediately after canonical opening, overlapping its metadata
reads with current history. An “Updating
conversation…” status identifies this read-only display while main's history
read is pending. It is not a current snapshot or permission to send: messages
received while the tab was closed replace the saved display when main returns,
and buffered live events merge by revision. A history failure leaves saved
messages labeled as such and offers Retry setup. Connection changes retire the
saved display's provenance. Incoming transfers and cold renderer restarts have
no such local history and read main first.
The composer, approvals, queued-message edits and retry controls remain disabled
until the complete load succeeds; a metadata failure leaves the history visible
and offers Retry setup. Shell polling, engine discovery and extra visible-task
refreshes start after core admission so their store reads do not compete with
first history and readiness. Until a shell read finishes, its state remains
unknown rather than reporting zero running jobs. A removed tab still refreshes main's live projection,
so the saved display cannot become admitted history in place of the current
snapshot. Initial attachment reads share an in-flight refresh for
the same owner, API and mutation revision rather than superseding its admission.
Pausing automatic reads while that owner changes engines or reloads history does
not retire the explicit snapshot awaited by setup. Leaving the owner, replacing
the API or changing its files still refuses an obsolete response; old API cleanup
cannot cancel the replacement API's read.
Saved message settings also share one explicit refresh for the same owner and
API while setup waits. Eligibility changes leave that refresh admitted; owner
navigation and API replacement retire it before late responses can publish.
Returning to the same conversation gets a new read lifetime, which an old
cleanup cannot cancel. A refresh waits for admitted local saves and retains an
unconfirmed choice after a failed save. Pending and queued saves keep the API
that admitted them rather than moving to a replacement bridge. A late read or
retry error cannot appear on another owner or API.
The [deferred restoration browser proof](../../research/runtime-desktop-20260930/artifacts/pal-reopen-progressive-browser-proof-20261006.json)
holds history and provider responses to verify saved and current history,
blocked actions, independent reads, error recovery, obsolete navigation
rejection and call-free warm tabs.
Its in-memory preview fixtures do not establish durable native history.
The [Recents opening browser proof](../../research/runtime-desktop-20260930/artifacts/recents-progressive-browser-proof-20261006.json)
separately holds cold history and readiness, verifies immediate selection,
disabled pending actions, retained metadata overlap, obsolete navigation,
failure recovery and no catalogue reread for known navigation. No model or
computer action is performed.
The [unsent draft browser proof](../../research/runtime-desktop-20260930/artifacts/recents-progressive-unsent-browser-proof-20261006.json)
holds provider preparation and readiness while verifying immediate saved-draft
display, a blocked composer, the exact nondefault model, and rejection of a draft
response from an obsolete navigation. These are synthetic deferred boundaries,
not native engine-restoration timings.
The [native Windows timing observations](../../research/runtime-desktop-20260930/artifacts/recents-native-performance-20261006.json)
retain the baseline and each deployed build on the same two conversations. The
preceding scoped build selected cold tabs in 40.5 and 36.5ms; warm navigation took about 13ms.
The authoritative-display markers took 1936.3 and 252.7ms, with composer readiness
at 2601.5 and 1738.1ms. The [native stage profile](../../research/runtime-desktop-20260930/artifacts/recents-scope-profile-native-20261006.json)
later identified the first example as an unsent external-engine draft with no
current runtime journal: its marker waited for replacement and model restoration,
not a strict history read. The second example is a durable 6KB conversation;
an isolated deployed history request took 226ms, with Windows ACL subprocesses
accounting for about 154ms of its direct-scope preparation. No permission checks
were cached or disabled. Immediate selection and warm reuse do not establish
instant cold history or a uniform readiness improvement. The latest direct-readiness
build selected the unsent draft in 38.3ms and displayed its empty owned projection
at that same marker, while model readiness still took 2866.1ms. Its durable
conversation selected in 207.1ms, reached the history marker in 1002.5ms and enabled
the composer in 2080.3ms. Warm readiness took 14.3 and 19.2ms. The latest probe's
original strict restoration failed because reactivating the original tab expanded
one previously closed project folder. A separate guarded correction restored that
single disclosure and verified all original protected state; the failed receipt
remains failed. Earlier successful probes and the supplemental corrected state
retain original workspace, drafts, settings and messages. These are two examples
per build, not latency percentiles or proof of uniformly faster cold history.
The [verification receipt](../../research/runtime-desktop-20260930/artifacts/recents-desktop-verification-20261006.json)
records the final source checks, UI fixtures, guarded native activation and
measurement limits. Local activation changed the desktop build and three
reviewed CLI modules, retaining the SDK and remaining runtime dependency graph.
The [native Windows close/reopen proof](../../research/runtime-desktop-20260930/artifacts/pal-reopen-saved-native-safe-20261006.json)
separately observes saved-message display, authoritative refresh and composer
readiness in the existing app. It verifies the refresh label and blocked
pending controls while preserving tabs, histories, drafts, model selections,
preferences and the running Pal computer's generation and operator control.
Recorded durations are observations of that run, not a latency guarantee.

The Pal sidebar uses this same activation path when its latest known conversation
is already an admitted tab in the current pane. It does not fetch the Pal record
and conversation catalogue again for each revisit. After an actual unchanged
catalogue confirmation it can also target that latest conversation after its
tab closes, while retaining canonical ownership checks and full history and
metadata hydration. This target shortcut grants no cache admission. An
unconfirmed catalogue, an ambiguous or unavailable project, or a replaced
runtime connection refreshes the Pal and catalogue first. Removed/moved tabs
and pending model changes still require fresh session admission. This is
navigation reuse; it grants no new message, computer or tool authority.
Authored prompts, streamed conversation updates and retries retire that Pal's
catalogue freshness without changing the displayed recency merely on selection.
Its next sidebar open refreshes the authoritative list once. Activity arriving
during that read cannot certify the returned list as current; other Pals' warm
routes remain unaffected. Pal edits and connection changes also retire catalogue
confirmation.

The [native Windows activation receipt](../../research/runtime-desktop-20260930/artifacts/workspace-tabs-layout-latency-native-safe-20261005.json)
verified that the same canonical tabs survived cold start and retained their
drafts, settings, files and selected model. With normal motion and an actual
WebGL character, the same scene canvas was reused; its idle canvas was detached,
its context retained and its draws stopped. Observed warm click-to-ready samples
were 37–46ms for the ordinary conversation and 44–56ms for Pal chat, compared
with earlier 406–1129ms and 734–1040ms samples respectively. These are local
observations for existing tabs in one pane, not timing assertions or guarantees
for first loads, transfers or reconnects. No messages were sent by this check,
the computer remained offline, and final native service diagnostics reported
no errors.

The [Pal sidebar receipt](../../research/runtime-desktop-20260930/artifacts/pal-navigation-native-windows-safe-20261005.json)
checks real Sıtkı and Kiro sidebar clicks as well as their tabs. Warm Sıtkı sidebar
samples fell from 2431–2509ms to 29–31ms; Kiro samples fell from 436–489ms to
15–18ms. The first Sıtkı open after renderer reload still needed 3475ms for
uncached history and metadata. The renderer update kept the native process,
computer allocation, user profiles, messages, drafts, settings, models and
window placement unchanged. These timings are observations for those existing
conversations, not thresholds enforced by tests. No inference or guest action
was requested, and the current native instance had no diagnostic errors.

One main-process Operator continues to own all runtime connections across these
views. Moving a tab does not start another SDK loop, restart its engine or replay
its prompt. The main-owned layout grants each conversation one writable window.
A cross-window move reserves the tab while the source saves pending editor
changes and the destination loads its history, draft, settings and attachments.
Both windows acknowledge readiness before main commits the new owner. A failed
or cancelled transfer leaves the source placement authoritative. Closing a
detached window returns its tabs to another open Namzu window without cancelling
their admitted work. Closing the final window uses the normal runtime shutdown.

Main persists the versioned window layout, tab identities, active groups,
split ratios and window bounds in `workspace-layout.json` beneath the native
application data directory. Draft text, attachment bytes, provider credentials
and model prompts are not part of that file. A pending native destination is
excluded until its transfer commits. Restored window bounds are clamped to an
available display's work area; missing displays cannot strand a window offscreen.
Reloading a view reopens its actual main-owned conversations without replaying
messages.

Private desktop state is separate from admitted CLI history. Main saves stable
project and conversation identities, their actual runtime IDs, unsent text,
composer choices and confirmed provider selections in `desktop-conversations.json`
under the native application data directory. Draft attachment bytes live in a
referenced `desktop-draft-attachments.<sha256>.json` file. Attachment changes write
the new blob before atomically replacing its metadata reference; typing updates
the small metadata file without repeatedly encoding image bytes. Preview images
are rebuilt from validated bytes instead of being stored twice. New files request
owner-only permissions on POSIX; Windows uses the application's user-data access
controls. Provider credentials, queued prompts, pending approvals and running
activity are not stored here. A second application launch focuses the existing
native instance so one main process owns the profile.

An unchanged metadata snapshot skips another atomic write and filesystem sync
only after an identical snapshot has committed successfully. Failed writes are
retried; this optimization does not acknowledge an unsaved draft or change the
attachment-before-metadata commit order.

A cold restart reopens durable history using its saved runtime ID, including
conversations outside the recent catalogue. An unsubmitted conversation has no
CLI journal yet: the desktop keeps its UI and draft owner, creates a replacement
runtime slot, and restores the exact selected Namzu provider/model or native
CLI engine/model before allowing Send. Saved effort, permissions and files remain
with that owner. Restoration failures retain the draft for retry; they do not
substitute another model. Neither reopening nor restoring a draft sends a prompt.

The geometry, ownership and persistence behavior have deterministic coverage.
Native Windows fixture checks verified four and eight panes, independent drafts,
pointer and keyboard divider resizing, centre joins, edge splits, menu detach and
an actual outside-window tab drag. The drag captured mouse-down, drag-start and
drag-end delivery, then retained the draft, selected model and file across two
native windows. The eight-pane fixture measured at least 463px by 652px per pane,
above the product's readable minimums. A full application restart retained empty
conversation UI IDs, draft settings and files while creating new runtime slots
without prompt replay. See the [eight-pane capture](../../research/runtime-desktop-20260930/artifacts/workspace-eight-panes-native-20261004.png)
and [detached-window capture](../../research/runtime-desktop-20260930/artifacts/workspace-detached-native-20261004.png).

A separate native Windows check selected an actual Codex CLI catalogue model
with its default effort, sent one prompt through the composer, and detached its
tab while the real CLI thread was running. The source tab disappeared and the
new native window received live updates while the same main process retained
the single prompt. A read-only command approval arrived after the transfer;
allowing it once in the destination led to the expected successful answer with
no reported errors. The [sanitized running-transfer receipt](../../research/runtime-desktop-20260930/artifacts/workspace-running-native-safe-20261004.json)
records these results without runtime IDs or raw history.

The same real CLI conversation then received a second read-only command prompt.
Its approval was already waiting in the source before another cross-window
move. The destination retained the exact pending approval identity; allowing
it once there completed the second command successfully. The conversation
still contained exactly two authored prompts, with no replay or reported
errors. See the [pending-approval transfer receipt](../../research/runtime-desktop-20260930/artifacts/workspace-approval-native-safe-20261004.json)
and the [workspace-only capture of both settled turns](../../research/runtime-desktop-20260930/artifacts/workspace-running-native-safe-20261004.png).
Closing all three extra native windows acknowledged their closes, returned
their owned conversations to the original window, flushed the latest draft
and retained that two-prompt history without errors; the [native-close receipt](../../research/runtime-desktop-20260930/artifacts/workspace-native-close-safe-20261004.json)
records the result. These actual-runtime checks exercised the installed Codex
CLI; they do not claim equivalent native proof for every provider or engine.

A final cold start of the compiled native app, using normal application data
and native window bounds restoration, also reopened that completed Codex
conversation. It retained both authored prompts, the expected second answer,
the latest unsent draft and the exact selected model, with no replay or reported
errors. The [completed-history cold-start receipt](../../research/runtime-desktop-20260930/artifacts/workspace-running-cold-safe-20261004.json)
records this separately from the earlier empty-conversation restoration.

## Transcript activity and timing

### The transcript follows the engine

Main numbers every event of a conversation that a window draws, one after the other (`revision`, stamped in `Operator.emit` from the conversation's own count; notices only the conversation list or a removal use take no number, `isInRow` in `src/shared/event-order.ts`). A window applies them in that order with `applyOrdered`: the next number applies, a number already counted is dropped, and a number ahead of the next waits in the thread's `held` list. A thread with something held has missed an event, so the window reads main's snapshot again and puts the waiting events on top of it (`rebase`, the same call the open uses for the events buffered while its read was in flight). The reply to a read can therefore never overtake an earlier event: it says which number it follows, and only later numbers apply. Usage and outcome notices carry a number too, so a buffered copy replayed over a snapshot does not bring back a compaction note the snapshot already settled. A turn's outcome notice that passes the turn's own updates is kept aside and placed when the turn is named. An answer or withdrawal for an approval that is seen before the approval itself leaves no card (`settledPermissions`). A tab that is closed keeps its approvals as well as its running flag and fullness, so the sidebar's "waiting on you" follows the engine; opening the tab reads main again. When a project's connection comes back, the tabs on screen are read again. Stopping a reply closes its open approval cards at once (the engine has stopped waiting for them) instead of when the reply settles, and the reads after a reply (retry, undo, planning) run side by side and cannot keep the conversation from being released.

### Planning tasks

Namzu conversations retain their existing session planning list in the shared
conversation projection. In Pal conversations, progress appears inside the
existing Pal card. An ordinary conversation draws its plan as one row inside
the "Worked" block of the latest turn that touched it, and no longer draws a
"Tasks" chip after the transcript:

- While the turn runs the plan is one box in the flow under the person's message,
  outside the folded work (see [The turn's numbers](#the-turns-numbers)): a row
  per task (done: a muted disc with a check and muted text; the task in progress:
  a spinning arc and full text; not started: a dashed ring and full text; failed:
  a disc with a cross) of at most six rows, then "+N more", which opens Activity.
  It updates in place by task id, so a task update never adds a row. When the
  answer lands the box is gone and the plan is one row inside the "Worked"
  block, as below.
- Inside the "Worked" block the row reads "Plan · 2/5 · *the task in progress*"
  and opens to the same checklist.
- When every task is done it reads "Plan · 5/5 done" in muted text and starts
  folded. A turn that ends with tasks left reads "Plan · 3/5" in normal text.
  An earlier turn that touched the plan shows one muted "Updated tasks" line.
- The task tools (`task_create`, `task_update`, `task_list`, `task_get` and an
  engine's `TodoWrite` or `update_plan`) fold into this row. They never draw as
  action rows and are not counted in "Used N tools". The row is built from the
  conversation's task list plus the turn's task tool calls, so a reload matches
  the live view. Updating a task replaces it at its place in the list.
Subjects, reported statuses and dependency subjects are shown without raw IDs.
Planning state is agent-maintained: a completed item does not independently
verify an artifact. Failed items remain distinct from completed items. The
project-context entry for background terminal jobs is labelled Shells.

Pal cards summarize the reported plan as **Progress**, counting only completed
steps rather than estimating an execution percentage. Finished plans start
folded; active, pending and failed rows start disclosed, with state icons and
dependency subjects. A failed dependency is terminal rather than an unresolved
wait, and its failed outcome stays visible. The ordinary Activity task list
retains its existing presentation.

The [composer-summary removal preview](../../research/runtime-desktop-20260930/artifacts/pal-progress-no-composer-browser-20261006.json)
verifies a single Pal progress region in the card, no transcript summary for
completed, mixed, failed or unavailable plans, keyboard disclosure and wide/short
layouts. Synthetic ordinary tasks still open Activity from their summary. This
preview uses in-memory fixtures without model or computer actions.
The [native Windows receipt](../../research/runtime-desktop-20260930/artifacts/pal-progress-no-composer-native-20261006.json)
verifies the renderer-only update: the extra summary changes from one to zero,
the card retains its three real completed steps and disclosure, and messages,
drafts, model choices, tasks, computer generation/control and native processes
remain unchanged. This update does not activate the separately staged SDK/CLI fixes.

**Recent activity** uses plain intent labels and actual execution states.
For example, `send_pal_message` appears as **Message to another Pal · Sent to
inbox**, and `list_pals` as **Available Pals · Checked**. Inbox acceptance does
not claim the recipient read or answered. Unknown tool names use a neutral
action label; arguments, commands, paths and receipt bodies are not mined for
card titles. Successful planning bookkeeping stays in the plan and retained
tool timeline, while failed planning actions remain visible on the card.
Recent activity does not open a technical pane. Output details expand inside
the existing card without adding a Changes column.

**Messaging a Pal from an ordinary conversation.** When a normal Namzu-engine
conversation calls `send_pal_message`, the approval card is titled **Message to
*Pal name*** (the name is looked up in the Pal list; an unknown ID reads "Message
to a Pal"), shows the whole message as a quoted block in the normal font (never
cut, so nothing is approved unseen, and not styled like a command), and says
where it goes and what happens next: "Goes to *name*'s inbox. You can start *name* after
sending, and it will read the message on its own computer." (a Pal that is already running:
"*name* will read it at its next step."). **Details** lists the call as labelled fields (**To** *name*, **Message** …), never raw keys, JSON or an id; the
terminal route, `namzu pal dispatch`, is developer detail and is not shown. After approval the transcript keeps a line outside the folded work,
"Sent to *name*'s inbox. *name* reads it the next time it runs.", with **See it in
*name*'s messages**, which opens that Pal's settings on **Messages**. It offers the usual Reject, Edit and Accept
only: there is no "allow for this conversation" choice. The action row reads
**Messaging *name*** while it runs and **Messaged *name*** once accepted, with the
hover text **Sent to inbox**; a failure reads "Couldn’t message *name*" and a No
reads "Declined message to *name*". The name comes from the tool's own call and
receipt labels, which a reload keeps, so a reloaded conversation keeps the wording.
A Pal's own `send_pal_message` row, which names no Pal, is unchanged. The Pal's
Messages list shows an owner message as **From your conversation "title"**, with its
text and time.

The [earlier progress preview receipt](../../research/runtime-desktop-20260930/artifacts/pal-progress-browser-proof-20261006.json)
checks completed disclosure, active/failed/dependent steps, unavailable reads,
safe action labels, exact disclosed receipts, error colors and narrow/short
layouts with synthetic fixtures. The
[native Windows receipt](../../research/runtime-desktop-20260930/artifacts/pal-progress-native-safe-20261006.json)
records the actual renderer deployment and a follow-up inspection without
another reload or model turn. Messages, models, drafts, tasks and computer
generations/control retain their observed state. The initial deployment check
rejected encoded presentation-preference string equality after verifying the
UI; the follow-up verifies parsed preferences against the deployed baseline.
The [earlier native folded card](../../research/runtime-desktop-20260930/artifacts/pal-progress-completed-collapsed-native-20261006.png)
and [disclosed steps](../../research/runtime-desktop-20260930/artifacts/pal-progress-completed-disclosed-native-20261006.png)
record the actual Sıtkı plan before the compact row treatment. The
[compact preview receipt](../../research/runtime-desktop-20260930/artifacts/pal-progress-compact-browser-proof-20261006.json)
checks right-aligned status badges, the count capsule, long titles and dependency
context at 240–300px card widths using isolated fixtures. The
[compact native Windows receipt](../../research/runtime-desktop-20260930/artifacts/pal-progress-compact-native-safe-20261006.json)
records the actual completed rows shrinking from 55.5px to 32px, preserving
planning records, conversations, drafts, models, presentation and computer
control during a renderer-only update. The
[earlier compact native steps](../../research/runtime-desktop-20260930/artifacts/pal-progress-compact-disclosed-native-20261006.png)
show the former full-count capsule and Done badges.

The [current card preview receipt](../../research/runtime-desktop-20260930/artifacts/pal-progress-card-only-browser-proof-20261006.json)
checks number-only keycaps, static action summaries, completed diff output
disclosure inside the card, absent Pal technical panes and ordinary conversation
panels. The preview store resets on reload; recreating its synthetic Pal with an
old open-pane preference verifies normalization, not durable history persistence.
The [native Windows receipt](../../research/runtime-desktop-20260930/artifacts/pal-progress-card-only-native-safe-20261006.json)
verifies an actual renderer reload, migration of the existing Pal's open pane,
numeric keycaps and the absence of a technical column while preserving messages,
drafts, models, tasks and computer control. The
[current native card](../../research/runtime-desktop-20260930/artifacts/pal-progress-card-only-disclosed-native-20261006.png)
shows the compact rows and two numerical capsules.

The [native Windows task receipt](../../research/runtime-desktop-20260930/artifacts/task-tracking-desktop-native-windows-safe-20261005.json)
records two actual Pal composer sends using the existing free model, guest file
reads, streamed task changes, a deliberately failed input, dependency removal
and three completed rows retained after normal process restart. It verifies
the durable desktop snapshot rather than accepting the provider's prose as
storage evidence. The model-facing `task_list` is a narrower current-turn view.

The desktop opts into `namzu/tasks` notifications and reads `namzu/tasks/list`
when opening durable history, replacing a runtime connection and reconciling
a settled turn. Opening ordinary Activity or showing the Pal card performs a read-only
idle refresh, including
background changes that occurred after the query's event subscription ended;
it starts no model request. No new polling or per-tab read is added. Reads
authorize and read through the same exact project, tenant and Pal scope where
applicable. A snapshot arriving after a newer live mutation or connection
replacement cannot overwrite that mutation. Deleted tasks are removed, and
updates replace the row so cleared owners and dependency lists do not linger.
Descriptions, task metadata, tenant IDs and storage paths are excluded from
these projections.

A corrupt or unreadable task list retains previously known rows and shows an
unavailable notice rather than clearing them as if the tasks were deleted.

Older CLI connections keep their existing behavior without this optional
extension. External harness transcripts are not silently interpreted as Namzu
planning tasks. See [task tracking](../sdk/task-tracking.md) for the existing
planning and delegated-invocation contracts.

### Reply summary, attachments and dates

Each reply that completed file edits ends with its own [result line](#the-result-line-at-the-foot-of-a-reply)
right under its final reply: "Done in 3s", "4 files +32 −1" and what the kernel's record says
about checking. The pane behind it lists each file with its own totals. A file's numbers are the sum of its edits' own counts, as the engine reported them
(`added` and `removed` on each edit's and write's facts), so a file edited twice reads what
`git diff` reads; only a receipt that arrived without counts (a conversation saved before edits
carried them, or a change still waiting for approval) is compared from its own two sides. A
batch edit or an insert carries no diff, only the engine's counts: it is counted like any other
edit (matched to its file by path, whether the engine named it by its full path or the model by a
short one), and the Changes panel says "No diff is available for this change" for a file made
only of such edits, or "Some edits to this file have no diff to show" when only some are. Edits
that undo each other (each starts where the one before ended and the last ends where the first
began) show no number, as `git diff` shows nothing. The sum still differs from `git diff` when
separate edits touch the same line without undoing each other, because each edit counts the
lines it changed itself. The cap of 400 lines the screen names is the kernel's own
(`MAX_CARRIED_DIFF_LINES`); a test keeps the two equal. One
function, `changeTotals` in `changes-totals.ts`, is the only source of these numbers: the card,
the Changes pane and its list, each edit row, the top bar's changes button, the details popover and the approval card all
read it. When the engine carried only the first 400 lines of an edit (`hunksTruncated`), the
number stays the true one and "First 400 lines shown" is said beside it; an approval preview
the engine cut says "Only part of the file is shown" beside its count, and a preview that
carries the engine's own `added` and `removed` shows those, so the figure on the approval is the
one on the card after the edit. With several files, a cut file says so beside its own diff in the Changes pane. A reply with no counted
change and no failing check has no result line. The
line appears when the turn settles, groups by the turn each receipt belongs to, and
works the same for history restored from the journal. Pal
conversations keep their own outputs.

### The result line at the foot of a reply

One 32 px line of text ends a finished turn (no border, no fill, no rule above it; its parts are 8 apart and the counts are 13 px; it starts at the reply's own left edge, the column's edge, and sits about 30 px under the reply's last row: the reply's own hover-only action row keeps 16 px there and its last 8 px lie over the line's empty top), in place of the old "Changed 4 files" card and the
sentence that used to sit under it: a state mark, "Done in 3s" (how long the turn took; just "Done"
under a second; "Stopped", "Paused", "Incomplete" or "Failed" when it did not end well; "Finished in 3s"
when the record's verdict is `failing`, because the turn ended but the kernel did not call it done), the size of
the change ("4 files +32 −1", the same number the top bar and the pane show) and a segment about
checking. The segment comes from the kernel's [turn outcome](../sdk/turn-outcome.md) record and from nothing
else: never from the model's words and never from a guess. It is the record's own sentence after
"Changed N files ·".

| Verdict | What the row shows |
|---|---|
| `checked` | "Tests passed" ("Checks passed" when the command is not a test run), with a green mark; the record's own sentence and the command are in the tooltip |
| `failing` | "Tests failed" ("Checks failed", or "Some checks failed" when several did), in bold red, with a red mark and no box; this is drawn even when no file changed ("No files changed" is then the record's lead and the row shows no counts) |
| `stale`, `inconclusive` | "Tests passed, then files changed again", "Couldn’t tell if the checks passed", "Checks didn’t finish" or "Checks passed, but files may have changed after", amber; the record's sentence is in the tooltip |
| `unchecked` | the counts and no check segment at all; it says nothing about checking |
| `unknown` | no file counted: nothing about changes, and the old quiet foot, which is the record's own sentence. Files counted from the edit tools: only the counts, no check segment, so the counts read as the whole change. The caveat stays reachable and is never dropped: the counts' tooltip, the row's accessible name and **Copy summary** say "These are the edits made with the edit tools." followed by the record's own sentence ("A command ran that may have changed files · cannot tell here …") |
| `unchanged` | nothing about changes; a turn with no changed files keeps the old quiet foot |

The chevron sits directly after the text. The row draws nothing round it at rest: on hover and on keyboard focus the whole row takes a soft fill with 8 px corners, and the "..." at its end is drawn only while the pointer is over the row, focus is inside it or its menu is open (always drawn where there is no hover, `@media (hover: none)`). **View changes** and **Undo** are also named at the end of the row, drawn together with the "..." (on hover, in focus, always where there is no hover). View changes does what the row does. Undo shows only while the reply can still be undone and runs the menu's own Undo, so it opens the same confirmation (`TurnResultLine`, `turn-result-line.tsx`). The whole row is one button that opens the changes pane (it never narrows the pane to the reply) and scrolls to the file of that
reply that changed most; its accessible name reads the same facts ("Done in 3s, 4 files changed, 35
added, 3 removed, Tests passed. Open changes"). A "..." at its end holds what the old card
offered: **Undo** (see [Undoing a reply](#undoing-a-reply)), **Open file** (one item per changed file,
largest change first, the order the pane uses to choose what to open, at most eight, "Open file" when
there is one), and **Copy summary** (the row's words and the changed paths). A turn that is undone
shows "Undone at 10:42" in place of the check segment, and its Open items leave out the files that
reply made, which the undo removed (the files it only edited were restored and are still offered). A
partly undone one adds "Partly undone, 2 files kept" after the check segment; when the check is
`failing` it stays where it was, in bold red, and the undo state is said beside it. When the column is under 480 px wide the check segment moves to a line
of its own below the size, so the row grows to two lines rather than cutting the sentence. A reply
that failed or was stopped keeps everything main showed for it (the header flags, the error rows and
banner); the row only adds how it ended.

The fold above the answer says what the work was, in the words a group of steps uses
(`actionRunLabel`): "Searched, read a file, and 2 more · 36s". At most three phrases are named, the
last one counting the kinds left out; the sentence is drawn in the muted text colour (the reply is the brightest text of a turn) and
brightens to the primary colour on hover and keyboard focus; the time follows after a middle dot, quieter
still. A
refused or failed action stays flagged on the same line. A turn that did not end well, or did nothing
countable, keeps the plain form ("Stopped · 47s · 2 steps", "Worked for 3s"). The labels while a turn
is running or waiting are unchanged. A closed fold has no rule under it; an open one has a rule below
the work, between it and the answer. When the open fold holds exactly one group and its label would
say the same sentence, the rows are drawn directly. The accessible name is the sentence and the time.

### Undoing a reply

The "..." menu of the [result line](#the-result-line-at-the-foot-of-a-reply) offers Undo when the connected CLI advertises
`namzu/turns/undo-status`, `namzu/turns/undo-preview` and `namzu/turns/undo` (an older CLI
shows no button) and the reply has a journal turn id. What the line and its menu show is only ever the
CLI's `undo-status`, read after a conversation's history loads and after every settled reply
and every undo; it is never kept in component state, so a reopened conversation shows the same
line. Five states: hidden (still streaming, no turn id, no files or coverage notes), enabled, disabled with
the reason ("Wait for the current reply", "Undo expired", a disabled menu item), undone (the check
segment reads "Undone at 10:42" when this window saw it happen and plain "Undone" after a reopen, and the
menu has no Undo) and partial ("Partly undone, 2 files kept", the count read from a fresh plan; the menu
item opens the plan again to finish the rest).

Undo opens a confirmation dialog built from `namzu/turns/undo-preview`. Each file is a row:
Restore, Delete (the reply created it) or Conflict with its reason (changed since this reply, a
later reply changed it too, the saved copy is gone, now a link, now outside the project). A
conflict is skipped; only a changed-since file offers "Restore anyway, keep my copy", which saves
the current file before the reply's version goes back. "Also undo later replies" appears when a
later reply changed the same files and reloads the plan with those replies' rows under their own
heading. Files captured from a command or child call are labelled "Command" or "Delegated work". Files the
history could not save or track are listed under "Not restorable" with the reason. The dialog also
warns when a command or child call could not be covered by a workspace snapshot. Queued messages
are named, since they will run after the undo against the restored files. The
primary button states the count ("Undo 3 files") and is disabled when nothing would change. Focus
starts on Cancel, Esc cancels, and nothing is written until the button is pressed. If the files or
the history moved since the preview, the CLI answers `plan-changed` and the dialog shows the new plan
in place with a notice; it never applies a plan the person did not see. After an undo the dialog
lists what happened to each file, the open file and the Changes view read the disk again, and the line
updates from a new status read.

In the main process `undoTurn` mirrors a retry's admission: it refuses while the conversation is
running, being admitted or changing plugins, takes the prompt-admission slot so no message starts
under the writes, validates its arguments and the CLI's answer, and releases the slot in `finally`.
`undoPreview` and `undoStatus` only read. The renderer API is optional (`undoStatus`, `undoPreview`,
`undoTurn`) and is fenced to the owning pane like the other session actions.


An undone or partly undone reply offers **Redo** while its saved changes are available. Open it to review the files, then confirm to put the reply's changes back. If a file changed after Undo, Redo shows the conflict and keeps the workspace as it is.

Each prompt's **Rewind** menu offers **Restore code**, **Restore conversation**, and **Both**. Restoring code takes back covered file changes from that prompt onward, leaving conflicts alone. Restoring the conversation opens a fork from before the prompt and puts the prompt in the new tab's composer. **Both** restores code first, reports any files it could not restore, then opens the fork. An older CLI hides Redo and Rewind and still offers **Fork from here** where supported.

### Changes review view

Select line numbers on one side of a diff and choose **Add to message** to quote
those lines. The chip identifies the **old** or **new** side. Select the chip to
return to that comparison and range.

Edits saved outside Namzu refresh the visible project's change list and open diffs. The
review keeps the selected file, open sections, scroll position and viewed marks as it
refreshes. A changed diff can show that a file was viewed before its latest edit.

The Changes pane is every changed file in one scroll, measured against a base the person picks. It has no
scope switch and no totals bar (the counts are on the top bar's Changes button, on the reply's result line and in the
Session pane). Its controls are in the pane's own 44 px header row, where a title would be: the **base chip**
("main → working tree ∨"), then **Go to file**, **Show files** (when the pane body is 400 px or wider), one "…" menu,
maximise and close. The pane has no second "…": the pane's own rows (Move left, Right, Up, Down and Close other
panes) are the last rows of this menu, under a rule (`pane-menu-context.tsx` hands them to the menu; the tile
draws its own "…" only for a pane that does not). A narrow pane shortens the chip (the working-tree side first); the icons
never shrink.

**The base.** The chip's menu offers **All changes** (the working tree against the point where the
current branch left the usual branch), **Uncommitted changes** (against HEAD), and **Conversation
edits** (file changes captured from this conversation). Conversation edits shows the net patch
from the first captured before-state to the last captured after-state for each file. Writes made
by shell commands can fall outside that capture, and the pane notes this when a command ran
without a file receipt. Outside a repository, Conversation edits is the only choice.

**Compare against** lists branches and the newest 50 commits. The usual and current branches are
listed first. The usual branch is `origin/HEAD`, else the first of `main`, `master`, `trunk`, and
`develop` that exists. Choosing it is the same as choosing All changes. A branch chip reads
`branch → working tree`. A commit chip reads `parent → commit` with short hashes, or
`empty → commit` for the first commit. The commit view shows changes made by that commit.
A new conversation starts on All changes when a usual branch exists and Uncommitted changes
otherwise. Without the Desktop comparison bridge, the pane can still read Uncommitted changes
through the host.

Uncommitted changes reads the host's [working-tree changes](#working-tree-changes). Desktop's Git
comparison uses read-only calls in the main process through `projectCompare` (`branches`,
`commits`, `resolve`, `changes`, and `diff`) for trusted project folders. The main process uses
the operator's project folder and checks branch names, commit hashes, and paths before reading.
Paths must stay inside the project folder and away from `.git`. Each Git call runs without a shell
or repository hook and has a 10-second bound and an output cap. A slow read shows
“Reading the changes took too long.” and can be retried.

**Search is Go to file** (Ctrl+P, Cmd+P on a Mac, from anywhere in the pane, the diff included, and from the conversation while the pane is open, unless the message box has text selected; a terminal keeps its own Ctrl+P), not a filter: a popover with
"Search changed files", the changed files with the matching letters marked and their counts, at most 100 rows
("n more files. Keep typing to narrow."), "No matching files"; Enter takes the first row, the arrows move, and a
pick scrolls the stack to that file and opens it.

**The file list** is off until it is turned on (the list button, or Ctrl+Shift+Y), and it exists only while the pane
is at least 400 px wide (240 px for the list and 160 for the diffs); below that the button and the two menu rows are
gone, not greyed. It is 160 to 640 px wide, 240 by default, resizable by its edge (also with the arrow keys), and sits
on the right or the left (**File list position**: Automatic, which is the side away from the conversation, Left or
Right). Selecting a row scrolls the stack to that file.

**The "…" menu** (the checks keep it open; it opens below or above the button, whichever has room, keeps 8 px from the
window edge and scrolls inside itself when neither fits; in a pane under 400 px the file list rows are left out and a
muted first line says the list needs a pane that wide): **Show files** (on; Ctrl+Shift+Y), **File list position**, **Group files by folder**
(off by default: the tree view), **Separate test, build, and generated files** (off: files are listed source first,
then "Test files", "Build files", "Generated files"; the rules are `changes-review/file-kind.ts`, and a path
that matches several takes generated, then build, then test), **Collapse all files**, **Expand all files** (disabled
with "This diff is too large to expand at once. Select a file to expand it." when more than 200 files or a loaded file trips the
rich-diff gate), **Side by side** (on; disabled with "Needs a wider pane" under 560 px of diff width, and the
pane then reads unified without changing the saved choice), **Word wrap** (on), **Highlight changed words** (on),
**Hide whitespace changes** (off; only where git reads the files: the counts then ignore whitespace and a file with
nothing else shows "Whitespace only" in place of its diff), **Refresh**, and the pane's own rows after a rule. The switches are kept in this window's local
storage (`namzu.changes.display`); without storage they hold for the session. A window that already stored its switches keeps them; only a window with nothing stored starts with Show files and Side by side on.

**The stack.** Each file is a section: a sticky 32 px row (chevron, file icon, path cut from the left, a note, `+N −M`,
the viewed mark, Open file, "…") over its diff. Notes: "New file", "Deleted file", "Binary file", "Renamed from
<path>", "Whitespace only". With 12 files or fewer every section is open; with more, the first three are. A section reads
its text when it is open and within 400 px of the scroll, at most three reads at a time, and says "Reading the file…" until then.
The **viewed mark** (a circle that becomes a check) is a review aid kept on this machine by conversation and base; it
changes nothing in git. A viewed file whose counts or text change shows "Changed since you viewed it". The file's "…" menu
holds Open in editor, Show in file manager, Copy path, Copy relative path, Copy file name and Copy diff. A gated file shows its note and
"Show full diff anyway".

**States:** "Loading changes", "Couldn’t load the changes" with the plain reason and **Try again**, "No uncommitted changes" and
"No changes to show". A list cut at 2,000 files says "Only the first changed files are shown."

**A reply's change row** opens Changes on **Conversation edits** and opens the named file at its
captured patch for that reply, so the patch is available after a commit or another edit. Undo stays
on the reply. Each conversation remembers its base, expanded and collapsed file sections, and
last selected file when you switch conversations or restart normally. A saved branch or commit
that has disappeared falls back to the default scope.

Up to 12 files are listed flat in the file list, by name (the folder is added only where two share a name), each with
`+N −M` ("binary" for a binary one, a struck-through name for a deleted one, and "old → new" in the tooltip of a
renamed one). With **Group files by folder** the list is a tree: it compresses chains of single-child folders
(`.work/sessions`), lists folders first and marks Markdown files. Arrow keys, Home and End move, Right and Left open
and close folders, and Enter or a click scrolls to the file. `[` and `]`, or Alt+Up and Alt+Down, step to the
previous and next file.

With the pane open in a window narrower than 1281 px the sidebar folds to its rail, and comes back when the pane
closes (the fold is not saved, so another window and the next launch see the person's own state). If the person opens
or closes the sidebar while the pane is open that choice stays when the pane closes, and a sidebar they had already
folded is left folded. Wider windows keep the sidebar as it is.

A binary or oversized file shows a plain message instead of a diff.

A diff past 180,000 characters (both sides together) or 1,200 changed lines (added plus removed)
is not drawn in the rich view, which would freeze the pane on a very large file. The pane
shows the plain unified patch in a monospaced block instead, under a sentence that names the
reason and a "Show full diff anyway" button. The button turns the rich view on for that file until another
file is chosen. The limits and the decision are in `changes-review/diff-gate.ts`. Diffs and file source are
drawn by `@pierre/diffs` 1.5.2 (exact); the worker pool is not used because a worker needs
`worker-src` in the renderer's content security policy, which has none.

A finished turn that did nothing countable reads "Worked for 4m 17s" when its duration is known (one that did something is named by [what the work was](#the-result-line-at-the-foot-of-a-reply)): the host's
start and end, the journal's recorded duration, or the host start and the last time
seen in the turn, in that order. Otherwise it reads "Worked" with no figure, and so does work that
took under a second ("Worked for 0s" tells nobody anything).

A sent message shows its image attachments as a right-aligned stack of thumbnail
cards (200px square, cropped to fill) above the bubble, and text files as compact
cards. While a message is still being delivered an image whose preview has not
arrived shows a spinner in a box of the same size, so nothing moves when it lands
(static under reduced motion); after a preview is evicted the card keeps saying
"Preview unavailable". A message with attachments and no text has no bubble.

A centred muted date separator ("Thu 6 Aug, 10:06", in the app locale) precedes
the first message with a known time, any later one on a different calendar day, and
any later one more than six hours after the previous known time. Messages with an
unknown time never produce or move a separator. Pal friend chat has none.

### Live phases

The transcript follows admitted runtime events. While the work runs, the turn is ONE line, 28 px high at 15/22 in one muted tone: the working mark (four 4 px square dots in a 14 by 14 grid of two by two, lit in turn, never the accent colour), the
step it is on, the elapsed time and a chevron ("Running pwd · 4s ›"). The work, in order, is behind the
chevron and stays closed unless an action failed or was refused (then it is open, so bad news is never behind a
click); a choice the person made always wins. The words follow the current stage. After a minute the line says the step is still running and shows its elapsed time. The step is, in this order:

1. A pending approval: "Waiting for you", with an amber, still mark. The card above the composer says what is asked.
2. A running action: its row's label ("Running pwd"), with the dots lit in turn.
3. The engine is starting the computer helper, preparing the next step, or waiting for the model reply. A finished tool lookup appears in the recent steps with its result. If the model stream reaches its idle deadline, Desktop says the provider took too long to answer.
4. For an engine without those activity notifications, the newest reasoning segment supplies its headline (a leading bold run, else the
   first sentence; Thinking while it has none yet) becomes the line, and that
   reasoning row is not drawn while it is the newest entry. As soon as anything newer
   arrives the row draws in place as usual, and a finished turn shows every reasoning row.
5. Otherwise the line falls back to "Thinking" or "Working".

A step carries its own clock beside the turn's total ("Running pwd 12s · 1m 4s"; "Thinking 8s"). The step's clock starts when the action starts (a step that was open during an approval counts from the answer) and has no number while the turn waits. The total is the time the turn worked: the wait for the person is not in it. The clock stops when an approval opens and goes on when the last open one is answered (`TurnState.waitingSince`, `waitedMs`, `resumedAt`; `turnActiveMs` and `liveStepMs` in `transcript-motion.ts`), so a request left open for an hour changes nothing about "Worked for". When the turn has no work block yet, or the reply text has already begun, the quiet status line at the end of the transcript is drawn and says the same words with the same clocks (it was kept out of sight while an approval was open, which left a wait with nothing on screen to say so).

While the line is live and its work is folded, the last two actions stay in view under it as ordinary rows, and "N more steps" above them (a button) opens the whole block. When the turn ends they fold into the "Worked for" line as before.

The text is plain (markdown stripped) and at most 80 characters, cut at a word boundary.
Each new stage fades in; reduced motion swaps it instantly and the dots hold still. The line's
accessible name is the step and the elapsed time, and the hidden live status announces each new stage once, never the
clock, never streaming narration word by word. The line becomes "Worked for 4s" when the turn ends. Before the work block exists the quiet end-of-transcript status stands in. Tool
work and answer streaming retain their own phase in the projection. A provider that withholds reasoning can indicate
an active block without supplying a readable body; the desktop does not expose
opaque reasoning, signatures or replay material. A provider that withholds reasoning can indicate
an active block without supplying a readable body; the desktop does not expose
opaque reasoning, signatures or replay material.

In ordinary conversations, work belongs to its admitted runtime turn. Saved
steering messages with the same recorded turn identity stay in that turn. Its public
reasoning, tool receipts and explicit commentary stay in admission order inside
a collapsible work summary. While live, its heading is the one line described above, with
the host-observed elapsed time when known and no second counter. With no public work disclosure, the live status alone can show
the elapsed time. Steering can create another ordered work segment in the same
turn; only the latest public segment owns the turn's time and outcome heading,
and earlier segments say **Earlier work**. Opaque reasoning alone does not
create an empty disclosure. Settled headings retain **Worked for** the observed
or recorded duration, Paused, Stopped or Work incomplete as appropriate. The
summary opens while that turn runs and folds to its **Worked for** line (without animation, so a reader at the end does not bounce) the moment the answer starts or
the turn ends, even if the person watched it; a restored one opens closed, and a choice
the person made wins and is kept. The whole process between the person's message and
the answer (narration, reasoning, every run and single action) is that one block, and
nothing inside it draws a clock: not the narration, thoughts, action rows, run
summaries or the heading. Each row keeps its full time in its tooltip and accessible
description ("Received at ...", or "Sent at ..." on the person's own message). A reply shows one clock, under its answer in the
footer row, or, when it ends without answer text (stopped, failed, only actions), at
the bottom of the turn; none while it is still being written. When the latest reply stopped
and the row under the transcript says so, that row carries the clock (the time the work
ended) and the turn draws none of its own, so the stop sits directly under the work. The answer appears below that group only when it is
a trailing answer; grouping never moves text across a later tool or reasoning event.
Message and text-part identities preserve distinct responses. Providers without
phase metadata retain their admitted order without invented commentary labels.
An authoritative completion replaces its streamed partial text, including an
explicit empty result that withdraws rejected output. A reply the operator
stopped mid-answer is not committed by the runtime, so ordinary cold history
restores its saved text from the journal's cancelled completion as a display-only
row marked `stopReason: 'cancelled'`, placed after the last row of its turn and
timed from the message's recorded start. A stopped reply with no text, one already
committed, or one later replaced adds no row, and Pal history is unchanged.

Public commentary and admitted readable reasoning appear as ordinary foreground
text inside work details, without visible internal phase labels. Their admitted
phase, accessible descriptions and known times remain available; the final
answer stays outside that disclosure. Whitespace-only entries do not hide a
substantive trailing answer.
Restored commentary keeps its phase only when unchanged selected journal text
proves it. A cold history with no completion metadata says **Work details**,
without inventing a successful outcome or elapsed duration.

Action rows distinguish Running, Waiting for approval, Completed, Failed,
Cancelled, Interrupted and recorded Skipped actions using the exact call's admitted state. An approval
for one call does not relabel its siblings. Cancelled confirmations are neutral;
failed command output remains inspectable. Command and file labels require
actual command/path metadata rather than a terminal-shaped result alone.
Mixed groups retain waiting and unsuccessful states in their heading.
The initial action caption survives a successful hidden receipt; redundant
single-line result text does not create an empty or duplicate disclosure.
Distinct output, diffs and progress retain their actual content. Empty pending
output says **No output yet**, while settled rows describe the actual outcome.

Expand a completed content search or file search to see a sample of its matches.
Select a match to open the file in the project pane. A content match opens at
its line when that location is available.

Tool result images appear as small thumbnails when you scroll to their rows.
Select a thumbnail to see it larger or copy the image. If the picture could
not be loaded, select **Retry image**. Computer actions keep their own screen
preview.

Open a running shell command to see its recent standard output and errors. The viewer
follows new output until you scroll away from the end. The finished command shows
its settled output in the same row. Hover over the row or move keyboard focus into
it to copy the command, the visible output or the error when available.

When a shell output preview has clipped text, **Open saved output** opens the
retained text with **Next page**. The pane indicates whether the saved text is
full, partial or expired. Older engines that do not advertise the method hide the
control.

An interrupted assistant lifecycle is not a delivered Pal reply. Live Pal chat
and cold history exclude explicitly cancelled partial messages, retaining
genuinely completed earlier replies and the durable journal. The
[content browser proof](../../research/runtime-desktop-20260930/artifacts/transcript-content-browser-proof-20261007.json)
checks real renderer disclosures, content boundaries, keyboard access, themes,
narrow layout and Pal delivery with isolated events and no model requests.

The [native preservation audit](../../research/runtime-desktop-20260930/artifacts/transcript-content-native-preservation-20261007.json)
checks the Windows update's 634 renderer files and three changed CLI modules;
the installed SDK remains unchanged. The original exact-state activation receipt
remains failed because four restored assistant messages gained source-backed
commentary/final phases. The separate audit proves those four additions from
strict, ordered journal projection and preserves all 22 displayed message bodies,
drafts, model choices and other protected state. Journal hashes are observed
after activation; this does not establish a before/after journal byte comparison.
A separate native process/window observation confirms the updated window remained
open after the read-only browser connection closed. This update makes no model
or computer request. The [verification summary](../../research/runtime-desktop-20260930/artifacts/transcript-content-verification-20261007.json)
records workspace checks, affected builds and the renderer tests; it does not
claim the remaining release gates passed.

New admitted transcript entries fade from 65% opacity over 120ms without moving
the text. A phase change retains one readable label and a 120ms opacity effect;
there is no outgoing label or moving text gradient. A small status dot indicates
ongoing work and stays still while a review waits. Status presence and work
disclosures change height over 260ms; the work panel also fades through the same
symmetric easing. Known clocks and durations reserve their row space before
hover; hover changes only opacity over 160ms, leaving message, action, chevron
and reader positions fixed. Missing clocks reserve no space. Keyboard focus
reveals a visible outline immediately. The height effect completes independently
of the shorter text effect. Streaming chunks do not restart an entry effect,
and mounted history, navigation and pending restoration do not replay it.
Interrupted changes retain the observed opacity and height without dimming the
new phase below 65%. Reduced motion settles the current state immediately. Pal
conversations retain their delivered chat bubbles and their own concise
Typing/Working states. The
[single live status browser proof](../../research/runtime-desktop-20260930/artifacts/transcript-single-live-status-motion-proof-20261006.json)
records the earlier expanded, collapsed and private-reasoning behavior. The
[supplemental calm-motion proof](../../research/runtime-desktop-20260930/artifacts/calm-transcript-motion-browser-proof-20261006.json)
records the preceding motion behavior. The [motion research overview](../../research/transcript-motion-20261007/README.md)
distinguishes those historical dimensional-hover measurements from the current
design. These proofs use isolated events rather than native/model actions. The
[current fixed-slot hover proof](../../research/transcript-motion-20261007/HOVER_PROOF.md)
checks constant parent, neighbour and scroll geometry through hover, reversal
and focus in four viewport and motion settings, with the [source-bound receipt](../../research/transcript-motion-20261007/artifacts/hover-fixed-layout-564aaf64-ce37969e.json).

### Context ring and compaction

Desktop receives the host's [usage and compaction notices](#usage-and-compaction-notices) (`shared/usage-protocol.ts` reads them; anything that does not read, or that names a conversation this connection does not own or a Pal conversation, is dropped) and keeps the last picture per conversation in the thread (`ThreadState.usage`, `ThreadState.compaction`). Usage outlives a closed tab, so the ring is right when the conversation is opened again.

- **Context ring.** A small ring at the right end of the row under the composer box (`renderer/context-ring-view.tsx`, model in `context-ring.ts`) fills with the share of the window the conversation holds. It is a focusable control named "6% of this conversation’s memory used, 12.4k of 200k." and its tooltip says the same in words, adds "about" before the figures when the host did not get a count from the provider, adds "Cost so far: $0.42" only when the engine priced every token, and from 75% (amber) and 90% (red) adds that older messages may be summarised to make room. It is **not drawn at all** until the engine has reported both a context size and a window (a custom model with no known window, or an engine that reports nothing); there is no placeholder. A figure the engine stops reporting disappears at the next notice.
- **Compacting line.** From the moment a pass starts the live status line reads "Shortening the conversation…" (shimmering, still under reduced motion), and when it finishes it reads "Conversation shortened · from 150k to 40k" without a shimmer until the turn goes on, when the next streamed update replaces it. A pass that changed nothing, the end of the turn and the next prompt clear it at once. A decision wait still takes the line first.

- **Context panel.** Pressing the ring (or the readout in the conversation bar) opens [the panel](#context-panel). An engine that does not offer `namzu/session/context` keeps the tooltip alone.

The ring and the line use the design tokens (`--radius-pill`, `--dur-quick`, `--dur-base`, `--focus-ring`, `--warning`, `--error`) and no animation under `prefers-reduced-motion`.

### Context panel

The panel's body (`ContextInline`) has no frame of its own and fills the width it is given. The popover above the composer wraps it in a frame (340 px wide, at most 70% of the window high, scrolling inside); the same body is also drawn inline in a panel that has room, with no frame (`renderer/context-panel.tsx`, `context-panel-model.ts`, `context-panel-reader.ts`). The popover opens from the ring and closes with Escape or a click outside. Top to bottom, at the measured sizes:

- A "Context" header (13/18, semibold) with its chevron right beside the word; collapsing hides everything under the bar. The note about how the numbers were counted ("The total comes from your AI service. The rows are Namzu’s own estimates (about 4 characters to a token)...") is the header's hover text, not a line on screen.
- One line: "8% used" at 14/20 on the left and "77.7k / 1M" at 13 in muted tabular numbers on the right. When Namzu counted the total itself the figure starts with a "~" (dotted underline, hover text "Estimated by Namzu") and the percent reads "about"; there is no tag.
- The sentence ("About 889.3k left before Namzu shortens this conversation.") is drawn only from 80% used, in the warning colour (the error colour from 90%), and while the shortening runs. Below 80% it is the bar's hover text. This is `showSentence` in the model.
- A 4 px bar with rounded ends and 1 px between segments: one segment per used row in a fixed colour, the kept-free reserve a flat grey (the hatch survives nowhere at this height), the rest the empty track; a segment under 2 px keeps 2 px; each has a hover title. 11 px under it, the rows.
- Rows are 24 px apart: a 10 px colour square, a plain name (14 px after the square), a size and a share in two right-hand columns (the share's column is 40 px wide, brighter than the label and the size; 13 px, tabular numbers), biggest first: Messages, Built-in tools, Tool server tools, Namzu’s instructions, Skills, Project notes, Custom agents, Tool server notes. Skills, custom agents and project notes open in place to their entries (8, then "Show N more").
- The groups under the used rows have no label and no paragraph. The tools that load only when needed come after a gap of 30 px, each name with "(deferred)" after it and a dash for its share; "Kept free for the next answer" and "Free space" (the room Namzu keeps so it can answer and shorten, drawn whenever automatic shortening is on) come after a gap of 24 px. Reserve and deferred squares are one grey, free space the lighter one. What each group is sits in the hover text of its first row ("Not in the conversation yet. Namzu loads them when it needs them.").
- A folded "Tool servers" row (chevron, label, the tool count at the right) opens to each server (tool count and size), each openable to its tools.

"Token" appears only in hover text, never in a label. Colours are eight categorical hues (`--context-c1` to `--context-c8`), lighter in dark mode; colour is never the only cue, since every row carries its name and size.

The panel asks, it is not pushed. The renderer's reader (`ContextReader`) sends `contextUsage(conversationId, 'full')` when the panel opens and `'summary'` after each usage notice while it stays open, at most once every 400 ms; the newest answer wins, an answer that fails keeps what is on screen, and the lists from the last full answer are kept while a summary refreshes the figures. A Pal conversation, an external engine, an older engine and a conversation the engine has not counted yet get no panel data: the panel then says "Namzu hasn’t counted this conversation yet. Send a message and look again." and repeats the ring's line.

The request and answer are `namzu/session/context` (`shared/context-protocol.ts` reads the answer; the host side is `packages/cli/src/commands/desktop-context.ts`):

| Request field | Meaning |
| --- | --- |
| `sessionId` | the conversation |
| `detail` | `summary` (the last figures; no lists) or `full` (also the lists, which may read skill, agent and note files; the host keeps those reads until a turn or a shortening ends). Default `summary`; anything else, and any other field, is refused |

| Answer field | Meaning |
| --- | --- |
| `measuredBy` | `provider` or `estimate`; absent when the engine did not say |
| `windowTokens`, `windowSource` | the window and where it came from (`config`, `provider`, `model-table`, `default`) |
| `totalTokens`, `percentage` | what is in use, and its whole percent |
| `autoCompact` | `{ enabled, bufferTokens, thresholdTokens? }`; the reserve and the size at which shortening starts |
| `categories` | `[{ id, name, tokens, kind }]` with `kind` `used`, `deferred`, `buffer` or `free`; `id` one of `system-prompt`, `system-tools`, `mcp-tools`, `mcp-instructions`, `agents`, `memory`, `skills`, `messages`, `deferred-tools`, `deferred-mcp-tools`, `buffer`, `free` (the panel words each itself; `name` is the engine's) |
| `lists` | on `full`: `mcpTools`, `deferredTools`, `skills`, `agents`, `memoryFiles`, each at most 500 entries, biggest first, with a name (a note file is its short label) and tokens; never contents |
| `sizeOutOfDate` | a shortening rewrote the history since the last count from the AI service |
| `approximate` | true unless the AI service counted the total and nothing has changed since |

An answer is `null` before the engine has reported a window. The host does not read the conversation's history for this; it uses the engine's own figure and the kernel's estimate rules (an estimate covers the messages and the tool catalogue, and the other parts are added on top).

### Action rows

The work list sits flush with its heading (no indent, no left rail); finished rows are a step
lighter than the running row and the run's summary line. Each action is one muted line (24 px, 14 px text, a 14 px icon);
the live heading is one phrase ("Working for 7s", no chevron until hover or
focus) and the current action shimmers (static under reduced motion, and still
while it waits for approval). Only the action that is running shimmers, not the finished
rows inside the same run.

| Action | Row | On hover or focus | On click |
| --- | --- | --- | --- |
| Command | Running *command*, Ran *command*, then ` · failed (exit 3)`, ` · timed out` or ` · stopped` when it did not succeed (the first line of the command, 60 characters at most, ending in …) | the whole command | opens its output |
| Edit | Editing, Edited, Updated, Created or Deleted *name* with the lines added and removed (`+2 −1`); Waiting to edit; Couldn’t change | the full path | the Changes panel on that file for that reply |
| Read | Reading, Read *name*; ` · Binary file, 4 KB` for a file that is not text | the full path | the file in a tab |
| Search | Searched for *pattern* · 2 matches in 2 files; Listed *pattern* · 5 files (` in src` for a folder other than the project's, ", more not shown" when the tool stopped early) | the whole text, "in this folder" for the project's own | nothing; the counts are the answer |
| Failure | Couldn’t read *name*: file not found; Blocked: this command needs administrator rights; Blocked: this command isn’t allowed; Namzu tried a tool it doesn’t have (*name*); Couldn’t change *name*: it already exists | the full path or the command | nothing |

Every word of these rows comes from typed fields the tools report beside their text, never from the text itself.
`ToolResult.facts` (see [Tool execution](../sdk/tool-execution.md#what-a-call-did-as-fields)) carries the exit code and
the two streams of a command, the path and size of a read, the counts of a search, whether a write created the file,
and the kind of a failure; the call's own view carries what it was about (`facts` on a generic `ToolCallView`)
so a row reads "Reading a.ts" before the result is in. `shared/projection.ts` keeps `facts` on the tool, and
`tool-transcript-presentation.ts` is the only place the words are chosen. A finished `edit` receipt is a sentence
for the model, so the projection promotes the call's own before and after to the receipt once the tool reports
that it edited the file: the Changes panel and the reply's card then count an edit the way they count a written
file, and the card says **Created** when every file is new, **Edited** when none is and **Changed** when it is
both. A conversation saved before tools reported facts keeps the older reading of the call's label for reads and
searches.

What a command row opens to is also drawn from fields. Colour is drawn with `anser` (maintained, no
dependencies) as classes on text nodes, so no output is ever parsed as markup; the sixteen colours are tuned
for both themes in `tool-output.css`, 256-colour and true-colour entries ride inline, and other escapes
(cursor moves, window titles) and a line a program rewrote with a carriage return are removed. Output that is not
text is never drawn: the row opens to "Binary output, 3 KB" (a kilobyte is 1,000 bytes). There are no `STDOUT:` or `STDERR:` labels;
when both streams printed, the errors sit under a quiet **Errors** label. The SDK sends each stream as its first
80 lines, its last 40 and a count of what lay between (`ToolTextWindow`); the row shows the first 8 lines, a line
saying how many are not shown, and the last 4, with **Show more** for the whole window (and **Show less**). The
note the runtime adds when a command's output had to be shortened for the model, the path of the saved copy and
the note about credential variables that were withheld from the command are the model's text and are never
drawn. Text wraps; a block taller than 28rem scrolls inside itself, never sideways.

Created, Updated and Deleted come from the write's own fields (or, for a receipt without them, an empty before
or after). The file name is the last path segment with a dotted underline; a relative path is shown in full against
the conversation's folder, with `.` and `..` resolved. Screen readers get the command or the path as the row's
description. An edit never expands in the transcript; its Before and After live in the Changes panel. When the
reply has no completed receipt for the path yet (or the path was never receipted) the click opens the file
instead. Status and time show on hover; a failure always shows. A row never draws a clock: a call that took a
second or more says "Took 6 s" in its hover text and to screen readers, and a faster one says nothing.

A row's tail ("· failed (exit 3)", "· 2 matches in 2 files", the `+2 −1`) never shrinks: only the words before
it are cut with an ellipsis. A run's summary row carries its whole text as its tooltip.

A reopened conversation names each action the way the live row did. The kernel journals one label
line (200 characters at most) for every call that has no diff, or a command's first line, never the
output, so "Added task · Map the repo", "Ran agent explore" and "Ran npm test" read the same after a
reload, together with the call's `facts` (a command's streams are dropped, so a restored row keeps its exit code and
never its output); an engine's own tools are named by a small map (shell, read, edit, write, search, agent,
task list) and anything else reads "Used" plus its name in words. A call whose view was never saved
(an older conversation) reads "Used" plus its name, is not expandable, and says "Details were not
saved" in its hover text. A command that printed nothing has nothing to open. Opening a small panel
while the transcript follows its end keeps following, so the page does not jump; a panel taller than
a third of the view pauses following as before.

Consecutive actions between two pieces of narration form a run. A run of two or more
gets a summary row, with a pencil if it holds an edit and otherwise the icon of its most
common kind, and a counted label in order of first appearance: "Edited a file, ran 2
commands", "Read 4 files", "Searched 3 times", "Used 2 tools", "Created a file" (a file counts once however
often it was edited; live it reads "Editing a file, running commands"; a failure adds
", 1 failed" so a folded run does not read as all done). A run is open while it works,
and a run the person watched work stays open when it ends (the block around it folds, so
it shows again when the person opens the block); a restored run of five or
fewer is open and a longer one folds to its summary. The person's choice is kept with the turn's other disclosure choices. One
action is just its row, and the run no longer scrolls inside a box.

`/preview?activity=1` adds saved replies of every shape above and `/preview?live=1`
plays a running turn (`&hold=edit` stops it while the edit is under way).

### What a finished turn says about itself

A turn's bad news is not left inside the folded "Worked" block. Three things say it, each from a typed field and never from the model's sentences.

- **The header.** After "Worked for 2s" a finished turn names what went wrong, each with a small status mark: a red mark for "1 command failed" (a command that ended with a non-zero exit, a timeout or a signal; "2 commands failed" for more) and an amber one for "1 action was not allowed" (an action the engine refused or blocked; a change the person declined is their own answer and is not counted). Nothing shows when everything went well. The same words are added to the header's accessible name. The "N failed" at the end of a run's own summary ("Ran 6 commands, 1 failed") is the same count, taken from the same function (`turnAttention`), so a failed read or edit is never counted there as a failed command and the two never disagree. A run of actions that holds a failed command or a refused action starts open even when it is longer than five rows, so opening the block shows it.
- **The rows.** A failed command shows the last ten lines of what it printed under its row, in the open block with no further click (a passing command keeps its first three lines); "+N lines" opens the rest. A refused action shows one fixed plain sentence under its row, chosen by the kind of refusal ("It was stopped before it ran, so nothing changed." for a blocked action; "It needs administrator rights, so it was stopped before it ran." for one that asked for them), whatever the rule said. The rule's or command guard's own wording (the failure's `note` field) is kept only as the line's hover text, never as its words.
- **The foot of the turn.** What changed and what the kernel's [turn outcome](../sdk/turn-outcome.md) record says about checking it is the [result line](#the-result-line-at-the-foot-of-a-reply). Where there is no result line (nothing changed and no check failed) the record's own sentence draws as one muted line with one status mark only when it is news: a check that failed (`failing`), one that ran before the last change (`stale`) or one whose result could not be read (`inconclusive`), in the words the terminal ends a turn with (`outcomeLine`, `packages/cli/src/tui/outcome-line.ts`; the host writes it and Desktop shows it as sent, so the two cannot drift). `unknown` ("A command ran that may have changed files · cannot tell") and `unchecked` ("not checked") are standing conditions of a folder, not something this turn did, so Desktop draws nothing for them, on the line and in the result line alike; the kernel's record keeps them and the terminal still tells them (`outcomeSpeaks`, `turn-outcome-line.tsx`). The mark is green for `checked`, red for `failing` and amber for every other verdict. A turn whose verdict is `unchanged` shows nothing, and so does a turn the kernel recorded nothing for. Neither is drawn once the person has undone that turn's changes (a partly undone turn keeps the result line), because "4 files" would no longer be true. It appears when the notice arrives, which can be just after the turn looks finished, so the transcript may grow by one row then; no height is reserved, because most turns have no result and a blank gap under each would cost more than the single shift.

The outcome travels as a `namzu/session/outcome` notification ([Outcome notices](#outcome-notices)); the renderer keeps it on the turn (`ThreadState.turns[n].outcome`, matched by the turn id; a notice for a turn this window does not know, such as a late one, one replayed after a reconnect or one meant for another window, is dropped rather than put on the current turn, and history brings it back). A reopened conversation gets it back from the history snapshot: each entry of `work.turns` carries `outcome` (`verdict`, `line`, `changed`), read by the CLI from the turn's `turn_outcome_recorded` record, so a conversation saved before outcome records existed shows no line.

### Streaming a long reply

A streamed reply is drawn in pieces. Its text is cut at blank lines outside code, and each
finished piece keeps its parsed tree while only the last one is parsed again. A text with a
link or footnote definition, an HTML block, indented code that a list follows, or a bare CR
line ending is never cut. A reply that is still streaming changes what is drawn at most every
50 ms; a settled reply shows its text at once. A turn that is not being written is not drawn
again for a streamed delta, and a finished turn away from the end uses
`content-visibility: auto`, so find, selection and `scrollIntoView` still reach it. The two
newest turns are never skipped. No virtualisation is used.

The transcript follows the end while a reply grows. A scroll the code makes itself is not read
as the reader leaving the end, and neither is a shift the browser makes itself: when a finished
turn lays out again, Chromium's scroll anchoring moves the scroller, and a scroll event counts as
the reader scrolling up only when it moved up within 300 ms of a wheel, touch or key on the
transcript or while the pointer is held on its scrollbar. Any other scroll while following pins the
view to the end again, and sending a message pins it at once, so the first message after a turn
that ran tools is followed like any other. A reader who scrolled up keeps the browser's anchoring
and so keeps their place. Opening a disclosure stops following while it grows and follows
again only if the reader is still at the end. Each conversation remembers its scroll position and
whether it was at the end.

In a real Chromium with 300 settled turns above a 788-delta reply, production React went from 323
long tasks (19.8 s) to 2 (0.6 s), main-thread time per delta from 34 ms to 6 ms, and the largest
gap to the end while streaming from 4,915 px to 161 px. The method, both React modes, anchor checks
and the work that remains outside the transcript are in
[the streaming measurements](../../research/transcript-streaming-20261007/README.md).
The preview's `/preview?stress=300` flag adds the long conversation and a timer-driven streamed
reply for repeating them.

The [transcript browser proof](../../research/runtime-desktop-20260930/artifacts/transcript-reference-motion-proof-20261006.json)
uses the actual Namzu renderer with synthetic runtime events, deterministic
animation frames, keyboard disclosures, rapid reversals, reduced motion and
Pal separation. It performs no native, model or computer action.

Cancellation, pause, refusal and error end the live phase without claiming a
successful answer. The exact runtime reason preserves Paused even when its ACP
stop category is `cancelled`. When preparation returns without a streamed end,
the native host admits the prompt response as the missing end once. A streamed
end followed by its response does not create a second completion. Pending
reviews are cleared; authored queued messages remain available after a stopped
turn.

**Stop reply** keeps any text already streamed in the conversation alongside
“Stopped.” The same partial reply appears when you reopen the conversation. If
you stop before any reply text arrives, the transcript shows only “Stopped.”
for the reply.

A successful configured `stop_condition` does not produce an incomplete-work
notice. Execution policy refusal is separate from an operator decision;
unmeasurable cost, answer review and plan review have their own explanations.
Pause/stop/timeout notices do not promise recovery. Only the authoritative
recovery controls below decide whether a turn can be retried or resumed.

Checkpointed provider faults retain their failure explanation in the live
transcript's error alert even when the compatibility stop category is
`cancelled`. Reopening that conversation while its runtime connection remains
alive retains the explanation; the next authored prompt clears it. Ordinary
review pauses and user cancellation do not create an error. Cold history restores
recorded terminal classifications and bounded public receipt views. It does not
restore raw provider fault text, a live permission or retry authority.

The desktop offers **Retry turn** only when the connected runtime confirms an
exact retryable provider checkpoint with resolved request accounting and known
original approval settings. Retry continues that original turn, using its
retained model and settings, without submitting another message or its
attachments. The current draft and authored queue remain available; Retry does
not consume or automatically start them. Its existing approvals and Stop action
remain effective, and moving a conversation preserves its window/pane writer
ownership. Stale checkpoints, user-decision pauses, unsafe accounting and
unverifiable original settings or Pal computer lifetimes show the runtime's notice instead of a Retry
button. A request with unresolved usage needs its actual provider usage receipt;
Retry does not fabricate usage or abandon the turn. Older CLI connections do not
offer this route. Ordinary new-message admission checks the paused status before
clearing drafts/files or appending an authored prompt; a follow-up is never
silently substituted for retry.
Admission remains reserved through the final status read and authored-queue
handoff. A concurrent send retains its draft, and engine, model and plugin
changes wait for admission/settlement to finish. Settings revisions and connection
ownership fence replies that arrive after metadata changes.

The host captures an original Pal computer's generation and environment identity
before sending, then checks that exact lifetime at status and resumed provider/tool
entries. Reboot, replacement, retirement and operator takeover refuse Retry. The
original approval options and computer lifetime are not currently durable; after
host reconnection this action is unavailable when either cannot be verified. A
currently ready computer does not substitute for the original one.

Elapsed time uses the native host's timestamps at prompt admission and turn
settlement. It includes preparation, model work, tools and approval waits; time
spent in an unstarted message queue is excluded. This is observed wall-clock
elapsed time, not provider compute time, billed latency or the sum of tool
durations. Clock adjustments can affect it. Reattaching the interface preserves
the same timestamps and settled duration while main lives. Cold ordinary history
can display an explicitly recorded runtime duration, with a tooltip identifying
it as saved work time. This is distinct from the native host admission clock;
the desktop does not invent historical start/end timestamps or reconstruct
reasoning bodies. Legacy history with no saved timing keeps it absent.

Message and work-row timestamps now preserve their source. Live updates retain
the native host's first observed time and actual observed settlement; cold
history uses validated journal timestamps attached to the same message/turn/tool
identity. Bounded history rows retain a journal message ID only when that ID
passes validation; older rows without a known ID remain readable. The clock
tooltip says **Sent at** *time* on the person's own messages and **Received at** *time* on replies and the work behind them; the same two phrases are used in the Pal conversation and in a Pal's Messages list, and nothing says where the time was read from. Every time and date in the transcript (the day header, the footer clock, the tooltip and the
"Undone at" chip) comes from `src/renderer/time-format.ts` in the operating system's locale and its own
12- or 24-hour habit; nothing forces `hour12`, and the footer clock has no seconds (the tooltip does). Reopening or switching tabs does not replace these values
with the current time. Missing legacy clocks remain absent. Timeline order still
follows admitted event/journal order rather than sorting by potentially adjusted
wall clocks.

Provider-hosted web searches/fetches appear as named work steps. Saved history
restores their actual terminal receipt and reported query/result count, including
conversations written before Desktop displayed those events. A missing terminal
receipt stays interrupted. Provider result counts do not supply result titles or
URLs. Assistant citations open only validated HTTP(S) links through main's
authenticated system-browser bridge, after a user click; remote message media
and privileged renderer navigation remain blocked. A sole HTTP(S) source URL in
inline code remains styled as code and opens through the same bridge. URLs in
fenced code, commands and unsafe schemes remain inert.

Work details use a compact rail of steps in admitted turn order. Exact
`search_conversation` actions say **Checked earlier messages**; their query
strings are available in the explicit detail rather than being mistaken for
tool names. Qualified provider-hosted search receipts say **Searched the web**.
Routine completion labels and exact row clocks stay visually quiet; hover and
keyboard focus reveal time and duration without replacing their recorded
values. Failed and waiting states remain visible. The outer live summary reports
**Working for** the observed elapsed time while actual Thinking or approval
waiting remains a separate status; settled work uses the saved outcome and
duration.

Design evidence comes from inspected WAI seeded UI and the public
[Beautiful UI](https://www.beautifului.dev/) Thinking, Tool Chips and Sources
examples, plus [AI Elements](https://elements.ai-sdk.dev/components/chain-of-thought)
and [shadcn Item](https://ui.shadcn.com/docs/components/item). These are component
and layout comparisons, not proof of execution or a claim of pixel-level agreement.
The [research and renderer checks](../../research/transcript-search-timing-20261007/README.md)
record inspected states, actual source-derived fixtures and supported window sizes.

Streaming follows the latest message only while the reader is at the bottom.
Reading older output preserves its position as new messages arrive. A small,
keyboard-accessible **Jump to latest messages** control (a 36 px circle on the text column's axis, 20 above the top of the dock) returns to the end and
resumes following; reduced motion uses immediate movement. Warm tab navigation
restores the saved reading position. Ordinary conversations also retain only
work disclosures the reader explicitly opened or closed, including an explicit
closed choice; untouched work keeps its live-open and settled-closed defaults.
These per-conversation choices are bounded and restored before the saved reading
position, including after reopening the app. Pal chat has no ordinary work
disclosure choices. While a retained history refresh is pending, a reader's
new wheel, keyboard, touch or disclosure action takes precedence over the old
saved position. Leaving before history finishes preserves that conversation's
saved position instead of writing the shorter loading view's offset. Ordinary
programmatic scroll events do not count as reader actions. Settled Markdown
bodies retain their parsed subtree when
only a live body changes. The [disclosure persistence proof](../../research/transcript-motion-20261007/artifacts/disclosure-persistence-e0661714-2e79d0ad.json)
checks independent owner choices, cached tab return and a held authoritative
history reload with the same reader anchor and follow state. The [held-history race proof](../../research/transcript-motion-20261007/artifacts/pending-scroll-races-e0661714-9b0eaf9b.json)
checks real reader input, programmatic scroll and a conversation switch before
the held read settles. The earlier [renderer proof](../../research/desktop-autonomy-20261007/artifacts/desktop-reading-browser-proof.json)
checks follow-scroll, ordinary background indicators, narrow light layouts and
the separate Pal chat, without model requests or computer actions.

## Files beside a conversation

In a text file's source view, click a line number or drag across line numbers, then
choose **Add to message**. Select the chip in the composer to reopen that range
in Files.

The conversation's right panel is resizable (see [The side panels](#the-side-panels) for its widths) and holds one ordered list of tabs: Changes, Activity and one tab per open file. All of them are ordinary closable tabs drawn by the same component (an icon, a label that truncates, a close button that shows on the active tab and on hover or focus, a middle click that closes); the active tab sits in a bordered, raised box and the others are plain muted text. Activity carries a small count while background work is running, in the warning colour when something needs attention. Arrow keys, Home and End move between tabs; Delete or Ctrl+W (Cmd+W) closes the focused one. The list and the active tab persist per conversation; a conversation saved before tabs existed gains Changes and Activity in front of its files and keeps the tab it was showing.

The "+" opens a menu: Changes and Activity (each only while closed) and, after a separator, "Open file…", which opens quick open with the filter ready. The result line, the top bar's changes button and the details popover's Changes add the Changes tab at the front if it was closed and show it with the requested scope; the popover's Background work does the same for Activity. Closing the last tab leaves an empty panel with three quiet buttons (Changes, Activity, Open a file); the panel stays open until it is hidden. At the right of the strip, "Expand panel" / "Restore panel" makes the panel fill the pane and hides the conversation (Escape does not undo it, and the state is kept per conversation with the rest of the view state), and "Hide panel" closes the panel as the old close button did.  A file opens as a Markdown document (its YAML front matter as a Metadata table, "View source" for the raw text), as highlighted source, as an image, or as a plain note with "Open in" when it is binary or larger than 2 MiB (images: 4 MiB). A filter box searches the project by fuzzy match; below it a lazy folder tree shows the project. When a turn settles, the open file and the tree read the disk again.

An editor save or terminal command also refreshes the visible project's file tree and Git
marks. An open preview rereads its file when that path changes. Namzu groups nearby
filesystem events into one refresh after 250 ms of quiet. On Linux it watches the
project root, the folders of open file tabs, and the folders expanded in the file tree.
On Windows and macOS it watches the project recursively. Dependency directories named
`node_modules` are skipped, and Git internals are skipped except for HEAD and index
updates. If watching fails or is unavailable, returning focus to the window refreshes
the visible project.

Choose **Edit** in a text file tab and press **Ctrl+S** or **Cmd+S** to save.
Closing the tab or choosing another file asks whether to **Save**, **Discard** or
**Cancel**. Switching conversations keeps unsaved edits in the current window,
where they can be resumed by opening the same path in the same project.

If the disk file changes while you are editing, **Reload** takes the disk version,
**Overwrite** saves against the disk revision that triggered the conflict, and **Keep
mine** keeps your draft without writing it. A further disk change requires a new
decision. Main checks the file's modification time, byte count and content hash
before replacing it atomically. Editing is available for existing UTF-8 text files
up to 2 MiB and follows the project's trust, path and ignore checks.

Replies turn paths and `code` spans that name a real project file into links that open the file at its line. Nothing becomes a link in a chat without a project or in a Pal conversation, and a reference that does not resolve stays plain text.

Every file call is confined to the folder of a trusted, ordinary project that the main process looked up by id; the renderer never supplies a root. These calls read the folder directly, so they do not need the project's Namzu connection. A path is refused when it is absolute, has a `..` segment, a control character, a drive letter, a UNC or `~` prefix, names `.git`, or resolves through a link that leaves the folder. Errors are plain sentences without paths.

The same visibility rules apply to listing, searching, reading and linking. `.git`, `node_modules` and anything matched by `.gitignore` files (root to the folder) or `.git/info/exclude` is neither listed, indexed, linked nor readable by exact path, so a secrets file the project keeps out of version control cannot be fetched by naming it. A link inside the project that points at such a file is judged by where it lands. Reads open the file without following a final link and without blocking on a named pipe, and check after opening that the path still resolves to the opened file; a folder swapped for a link in the instant between the check and the open can still not be ruled out, because Node has no `openat`-style descent.

The config key `respectGitignore` (default on; Settings > Projects > *Respect .gitignore*) decides the `.gitignore` half of this. With it off, files that `.gitignore` files and `.git/info/exclude` name are listed, indexed and readable like any other file, and the app asks first because a local secrets file or a build folder then shows in every file list; `.git` and `node_modules` stay hidden either way. The key is read from the user and managed files only, the app asks the engine for it at each listing (kept for a few seconds), and a failed read keeps the files hidden. The terminal app's `@` file list follows the same key by adding ignored files after the tracked and unignored ones, and a model's own `glob` and `grep` still skip ignored files unless a call asks for them.

The project index is a bounded walk (50,000 paths, depth 24, a 3 s budget checked inside each folder too) cached for 30 s, and it reports `truncated` when a cap was hit. "Open in" finds VS Code and Cursor in the per-user install folder, under Program Files and on `PATH`, and starts the first one found with separate arguments and no shell.

## Outputs beside a conversation

The Outputs tab described here was replaced by the pane grid (see [The pane grid](#the-pane-grid)): a page a turn writes opens in the Browser pane and other files in the Files pane. What follows about reading and previewing a file still holds for those panes.

The side panel has an **Outputs** tab, after Changes, that lists the files the conversation's turns wrote and shows the one chosen (`outputs-model.ts`; the tab itself was removed with the pane grid, and the list now lives in the Session pane, below). The list is the Changes panel's own edit receipts (`turnChanges`), one row per file, newest turn first, each with its folder and a word for its kind; a file whose turn was undone is no longer listed. The top bar has an Outputs button with the count, and the tab joins the strip when it is opened (by the button, by "+" or by itself) so a conversation that wrote nothing keeps its two tabs.

- **A page or a document opens by itself.** When a running turn creates or edits an `.html` or `.md` file, the panel opens on Outputs with that file; a file whose version the window already knew (a conversation opened from history) never opens on its own, and code, text and images wait to be chosen. The file is read again when it is written again, and when its turn ends.
- **A page** is drawn in a frame with no permission at all: `sandbox=""` (so no scripts, no same-origin access, no top navigation, no forms, no popups), `referrerpolicy="no-referrer"`, no address (the page is the frame's `srcdoc`, never a `file:` URL), and its own policy placed first in its head (`default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:`), so it can fetch nothing from the network and draws only what its file embeds (`output-frame.ts`). **A document** is formatted text, its links and images inert; **code and text** show with line numbers, syntax colours and a copy button; **an image** shows as itself. A file that is not text, or over 2 MiB (4 MiB for an image), says so.
- **Header.** The file's header row lives in the Files pane now (name, Rendered/Source switch for Markdown, copy, Open in). The header’s **More ways to open** menu offers **Open in Browser** for HTML files. The old Outputs panel's own menu (Open in app, Show in folder, Save a copy) and its `outputAddress` helper were removed with the panel.
- **Rows.** The Session panel's Outputs rows are 32 px apart, with a file-type icon and the name, newest first.
- **Beside the conversation.** Pressing an output (on a card or in a reply's link) shows it beside the conversation: a page in its sandboxed frame and a picture as itself (a vector `.svg` file too, drawn through an image element so its scripts never run; there is no separate browser pane in Desktop, so the pane is where they open), a Markdown file or a document as the page, code as the file view's source with line numbers. A later setting that opens written pages and pictures by themselves has its hook in `outputToOpen` and is not added here.
- **The host decides what may be read.** The renderer sends the conversation's id and a path; main reads it only if the file is inside the conversation's own work folder or is one that its turns wrote (its receipts name it), after symbolic links are resolved, never inside `.git`, with the project reader's limits (`session-output.ts`, `readSessionOutput`, `openSessionOutput`). Any other path is refused with a sentence that names no path, and the renderer never receives a `file:` path.
- **Width.** Outputs is a reading panel (60 percent of the main area, 360 px at least); with less than that to give it lies over the conversation with **Back to conversation** and **Hide panel**, as the other panels do.

The model is told so in one line of its environment facts, in a Desktop conversation only (not a Pal's): "Desktop shows the .html page you write in its Browser pane, and the .md and image files you write in its Files pane: to show a page or document, write the file and name it. Start a server only when the project has its own dev or start script and the person asked to run the app" (`DESKTOP_PREVIEW_FACT` in `packages/cli/src/context/environment.ts`).

## The Background tasks pane

A command the agent starts in the background, and a monitor it starts to watch a command's output, are tasks of the conversation. They have their own pane (`background-tasks-pane.tsx`), the fifth kind of [the pane grid](#the-pane-grid) beside Terminal, Changes, Browser and Files, so it docks, stacks, resizes and maximises like them.

- **Opening it.** The Background tasks button (a list icon with the number of tasks that run, `data-pane-button="tasks"`) sits after Files in the top bar. It is drawn only while the conversation has tasks or the pane is open, and it has no keyboard shortcut. The composer's button, the Session panel's rows and a command row's "See it" open the same pane. The pane's width and place are the grid's; whether it is open is the grid's choice, kept with the other panes.
- **Header.** The title "Background tasks" and a ghost icon button "Clear finished tasks", disabled while nothing has finished. Clearing hides the finished tasks from this conversation's lists (the pane, the Session panel, the composer button); it deletes nothing, and a task that runs again is shown again. The cleared ids and whether Finished is open are kept per conversation (`namzu.background-tasks.1.<conversation>`, at most 100 ids, forgotten with the conversation).
- **Sections.** "Running" with its count, oldest first, and "Finished" with its count, newest first. Finished is a folded section: it opens by itself only while nothing runs, and the person's choice is remembered for the conversation. With nothing to show the pane reads "Background tasks appear here" under a list icon.
- **A row** is 28 px: a kind icon (a terminal for a command, an eye for a monitor), the title (the command, or "Monitoring: <what it watches>"), a caret that opens the output, then on the right the state and the time, then Stop on a running task. While it runs the time is the elapsed time in tabular figures (a monitor also says "Watching"); a task that ended says how long it took, with a word only when the ending is worth one: **Failed** in the error colour (a non-zero exit), **Stopped**, and for a monitor **Ran out of time** or **Too much output**. A task whose stop was asked for and not confirmed says **Needs attention** and keeps its Stop button as "Retry stop"; while a stop is on its way the row says **Stopping…**. Stop is a ghost icon-only button named "Stop <title>".
- **The output** opens under the row: `$ <command>` first, then the end of what the task printed, in the code size, at most 200 px tall and scrolling inside itself. The window reads the last 64 KB and shows at most 8000 characters from a whole line, with "(Earlier output not shown)" above when there is more. It reads at once and then again while the row is open and the task runs: every 2 s, every 5 s once the output is over 128 KB and every 10 s over 512 KB (`pollIntervalMs`), and once more after the task ends. It follows the end of the output unless the person scrolled up more than 16 px. Fallback words: "Loading output…", "No output yet" and "Output unavailable" (a failed read, tried again every 10 s). The engine keeps at most 1 MiB of a task's output, so the window never meets a size it cannot show; the whole 1 MiB is read on each poll and cut to 64 KB in the main process. A conversation reads its task list once when it opens, so the Tasks button is there after a restart even when no pane is open. A fifth pane opened with four already in the grid takes the place of the bottom pane of the last column, so a reload shows what was drawn.
- **The composer's button** reads "N running task(s)" while any runs and "N task(s) finished" when none does, is pressed while the pane is open, and opens it. Desktop says "task" everywhere the earlier build said "shell".
- **The transcript.** A command that went to the background says what its task is doing now: "Running in background", "Finished in background", "Failed in background" (error colour) or "Stopped in background"; "Started in background" while the list is not known or the task is gone. When the command's own time limit moved it, a second line says "Moved to the background after its time limit of 2m 0s". The row's "See it" opens the pane at that task. The row finds its task by the job id the call's facts carry (`jobId`, and `timeLimitMs`).
- **Where the data comes from.** The window reads the conversation's jobs every 2 s while something shows them: the Session panel or this pane is open, the conversation has started a background command, or the engine says one runs. A job row carries `completedAt` (epoch milliseconds, from the engine's `exitedAt`; absent while it runs and from an older engine), and `readJob` answers the last 64 KB with `size`, the bytes the engine holds. Background agents, workflows and loops are not in the engine's job list and so are not in the pane.

## The session panel, the plan card and Commit changes

**The session panel** is the Session pane of [the pane grid](#the-pane-grid) (a 320 px column or a 280 px card), opened by the Session button in the top bar (`session-panel.tsx`; the choice is remembered in this window and starts closed, so the conversation keeps its full width until it is asked for). It reads one summary (`sessionSummary` in `session-summary-model.ts`). The conversation-details popover is gone: everything it showed is in this pane. Its sections, in this order:

- **Environment**: always first, for every conversation. "This computer", the folder (a click copies its path, which is shown with `~` for the home folder and a long middle cut; its "…" menu holds Copy path and Archived conversations, and is absent for a conversation without a folder) and the branch with the first line of its last commit under it (a commit mark and "Detached" for a detached head); in a folder that is not trusted the branch row says so instead of being missing. A chat in Namzu's own chats folder shows that folder as "Chat folder" and no branch row. There is no Remote Control row: Namzu has no remote attach.
- **Context**: the whole breakdown inline, with no frame (`ContextInline`, the same body as the usage popover): the 4 px bar, 24 px rows with a 10 px square, size and share, the deferred and reserve rows, and the tool servers folded under their own line. It is read while the pane is open and again after each usage notice. Where the engine cannot give the breakdown the section keeps the thin bar and the share ("7%", "about 7%" when estimated; "Not measured yet" before the engine has said, never zero). A conversation that was reopened, not yet resumed, answers from its own log without starting an engine: the last count the log holds (tagged "Last count", footnote "From the last reply"), or an estimate from the stored messages where the model's window is known (tagged "Estimate", footnote "Estimated from this conversation"); a count that a shortening has since made out of date says so in the footnote and in the ring's tooltip ("about", out of date until the next reply) instead of "From the last reply"; only the total (one row, "Used so far") and the free room are drawn until the next reply. See [what Desktop keeps across a restart](desktop-state.md).
- **Tool servers**: the project's tool servers with the count of connected ones ("2 connected", "None", "Checking…"), a warning line for ones that wait for approval or failed, and the list on a click. The section keeps Namzu's own word for them.
- **Outputs**: the files this conversation made (the Changes panel's edit receipts plus the result files the host found; `outputFiles`), newest first, one row 32 px apart with the file's kind mark and its name. Pressing one opens it where its kind belongs: a page or a picture in the Browser pane, a document or code in the Files pane. Not drawn while there are none.
- **Applications**: the applications computer use has been allowed or has used in this conversation, each with Take back; drawn only once there is one.
- **Sources**: the files and images sent in this conversation, newest first, three shown with "View all", and a "+" that opens the attach flow (it says why when it cannot); "Nothing attached yet" when empty.
- **Changes**: "+312 −0", counted from this conversation's edits (the tooltip says so), and **Commit changes** (below).
- **Background tasks**: the short form of [the Background tasks pane](#the-background-tasks-pane). A "N running" line, at most four running rows (each with its own running time and a stop square; a click opens the pane at that task, and a fifth or later shows as "N more running"), and an "N finished" link that opens the pane on its Finished section. Tasks the person cleared in the pane stay out of both counts. "None" when there are none; "Not known" when the host cannot say, with no count. There is no second full list: the output and the finished rows live in the pane.

**The Files pane draws a Markdown file as a document page** (`DocumentPage`, `document-page.tsx`): a 42rem sheet, serif headings, square tables that scroll sideways, the file's pictures and links as the Files pane draws them, and a floating outline button (hidden for a file with no headings). The file's header row holds a Rendered / Source switch; the choice does not carry to the next file. Other files draw as before.

It is not drawn for a Pal, a chat has no Tool servers or Changes sections, and below the width where it no longer docks it is a card over the conversation. When the Activity or Changes panel is open as well it sits to its right.

**The plan card** is the box under the person's message while the agent works (`PlanBox`). In an ordinary project conversation (not only a Pal's) it lists every step with its mark (a check, a spinning arc, a dashed ring, a cross), is titled by the step in hand with "N of M", and stays in the flow until every step is done, also while the reply is written. When the turn ends with a step left the plan row in the work block is open; once all are done it folds to "Plan · N/N done". The Activity panel's list uses the same marks. A conversation with no plan has no card.

**Commit changes** (`commit-dialog.tsx`, `commit-model.ts`; host side `desktop-commit.ts`) commits what one conversation changed and nothing else:

- The files are the ones the conversation's edits name that git still sees as changed. Changes made by hand or by something else are counted ("1 other change will not be included") and never committed. A file whose name suggests a secret (`.env`, keys, certificates) is left out of the commit and out of the message request, and so are Namzu's own settings for this computer (`.namzu/settings.local.json`, its earlier name `namzu.config.local.json`, and their lock and staging files), which hold the person's remembered answers: the dialog says "Namzu’s settings file for this computer is left out: it holds your own answers, not the project’s." and a commit that names one is refused.
- Only in a trusted folder; the button says why it is off ("Nothing to commit", "Trust this folder to commit in it", "Commit needs a Git repository", "Wait for the reply to finish"). A merge, rebase, cherry-pick or revert in progress blocks it with a sentence.
- A dialog shows the branch ("Not on a branch" on a detached head), the files with a checkbox each, an editable message and "Namzu will not push." Nothing is committed until Commit is pressed. The message is the small model's suggestion from the file list and a capped (6 KiB) diff of those files only, asked once when the dialog opens and never on its own; with no small model, an error or more than 8 seconds it is a plain line ("Update a.ts, b.ts", "Add a.ts", "Update 4 files"), and the dialog says which one it is.
- The host runs `git add -- <new files>` and `git commit -m <message> -- <files>` with an argument list and no shell. It never uses `add -A`, never skips hooks (a failing hook's words are shown and nothing is committed), never pushes, amends or switches branch, and never sets a name or email (git's own answer shows if none is set). A file that changed after the dialog opened is refused ("changed since you looked") and the dialog checks again.
- The totals count this conversation's edits, so they do not drop after a commit; the dialog says so.

`e2e/ux-session-panel.test.mjs`, `e2e/ux-task-card.test.mjs` and `e2e/ux-commit.test.mjs` drive the real app with a scripted model.

## Usage limits

The indicator beside the model opens **Your usage limits**: for each provider in use, only what is honestly known, in three row shapes (a window with its reset and percent, a spend estimate or credit); a provider that reports nothing has no row, and the popover ends with one Context row whose Details opens the Session panel. It turns amber at 75 percent and red at 90 of the worst of the context and the account's windows; a rejected window reads full; nothing is ever blocked by Desktop. What is shown per provider, where it comes from and what is kept is on [Usage limits](usage-limits.md).

While a turn is live, the action its header names is not drawn again as a row under the header: the
quiet rows there are the last two finished actions (and "N more steps" counts the finished ones
before them), so a lone running command shows no tail.

### Cards under a reply

Only a document gets a card. Ordinary files (code, data, pages, pictures, and plain Markdown the agent wrote with the file tools) have no card list: they show as steps in the activity line, as the reply's own links. A document is a file the built-in `document` skill wrote in this reply (`isDocumentFile` in `output-card-model.ts`, found by the reply's skill row); Word, PDF, slides and spreadsheets made by a document service join it later. The card is one compact row (`output-card-model.ts`, `output-card.tsx`, `output-card.css`); the turn-end line stays below it. The card and the reply's receipts read one source, `outputFiles(thread, made)`.

- **Which files.** A Markdown or text file the document skill created or changed in the reply, and a document write that is running, failed or was declined. A file a shell command or a tool made counts as an output (the host notes when a turn starts, lists the work folder when it ends and reports result-kind files written during the turn, by their own time: `made-files.ts`; at most 4,000 result files, 2,000 folders and 6 levels, skipping dot folders and build and dependency folders; when a limit cuts the walk short the turn reports none rather than a partial list; not kept across a restart); it gets a card only when it is a document of that reply. The system's own program is never started on older Word, Excel, PowerPoint or rich-text files, which can carry macros. The window asks `madeSessionFiles` when a turn ends.
- **The row.** 320 wide and 36 tall, flat (the page's own fill, a 1 px border, no lift): a 16 px document icon, the file's name cut with an ellipsis, one state word (Created, Edited, Opened once pressed, Writing, Failed, Declined, Missing), and a chevron. The kind and size ("Document · Markdown · 6 KB") are in the tooltip, not drawn. Hover shows the soft fill only. A group has no caption up to three cards; more fold behind "Show N more", failures first. A reply with one document, like most, shows one row with 12 px above and below.
- **States.** "Writing" with a moving line under the row while the call runs; a failed write keeps a compact red row (a red icon and "Failed") with one plain reason in a second line (no permission, not allowed, already exists, too long); "Declined"; "Missing" when the host cannot find the file any more.
- **Actions** show on hover and on keyboard focus, in the place of the state word and the chevron, so the row never changes size: open in the browser (pages), open with the system's own program, copy the text, and Save a copy (24 px buttons). On a touch screen they are not drawn and pressing the row opens the document. Pressing the row opens the document in the Files pane. Save a copy opens the system's save dialog in the main process; the window names only the conversation and the source file, and the destination is what the dialog returns (`saveSessionOutput`). Opening with the system's program is limited to result kinds, never a program, a script or a shortcut (`mayOpenWithSystem`).
- **Host calls.** `describeSessionOutputs(sessionId, paths)` answers size for files the conversation owns (anything else reads as gone), `madeSessionFiles(sessionId)`, `saveSessionOutput(sessionId, path)`, and `openSessionOutput` gained the target `system`. All go through the same check as `readSessionOutput`.

#### A file the agent hands over

The agent can hand a finished file to the person with `present_file` (see [Handing a file to the person](../sdk/present-file.md)). The call reports a `shared` fact on the tool row, and the reply gets one card for each file, with no document skill needed. The card is the same row as above, with these differences (`sharedFilesOf` and `sharedCard` in `output-card-model.ts`).

- **The row.** The state word is **Shared**; the tooltip says kind and size ("Document · PDF · 3 KB", the size from the call and read again from disk when the reply ends); the one line the agent gave with the call sits under the first card of that call in muted text; the same file handed over twice is one card.
- **Actions** (on hover and focus, as above): open with the system's own program (result kinds only), **Show in folder** (`openSessionOutput` with the target `file-manager`), copy the text, **Save a copy**.
- **Pressing the row.** A file inside the conversation's folder opens in the Files pane (the pane names files from the folder, so the absolute path is shortened to it first, `openOutputBeside`). A file outside it, in the scratch folder or an added directory, cannot be shown there: the row opens it with the system's program when the kind allows that, and shows it in its folder otherwise, and it draws no chevron.
- **Access.** The window may read, save and open a handed-over file outside the folder because the host adds the completed `shared` receipts of the conversation to the files it allows (`outputAccess` in `operator.ts`), never because the window asked. A call that was refused makes no card; the tool row says why.
- **A generated image.** `generate_image` ([Image generation](image-generation.md)) reports the same `shared` fact with `generatedImage.prompt`. Its card is the same row with the state word **Generated**, the picture itself under the row (read through `readSessionOutput`, up to 4 MiB), the prompt as its text, and **Copy** putting the picture, not text, on the clipboard.
- **Evidence.** `e2e/ux-present-file.test.mjs` hands over files from a scratch folder and from the project, checks the actions, the open-beside path, the refused folder and the layout at 1280 and 720 wide, and writes pictures.

#### The activity line

A finished reply's activity line is one quiet sentence at 14 px, muted, with the steps behind it: "Ran 3 commands, created 5 files", then the lines the reply added in green ("+124") and the failure flag when something failed. The time it took is no longer on the line for a reply under a minute; it is in the line's tooltip ("Took 8s") and in its accessible name, and a reply of a minute or more shows it in the same 14 px size and muted text colour as the sentence. Pressing the line opens a box of steps, one row per step: the verb, the file, its added lines ("Created kickoff.md +39") and the word Failed in red when it failed (`foldParts` in `transcript-motion.ts` returns `took`, `duration` and `added`). The turn-end line ("Done in 6s, 3 files +34 -0") stays but is quieter: its lead is muted and medium weight, only the counts are coloured.

## One band at the top

The window starts with the 36 px header band, on every platform: no strip sits above it. The sidebar's
header (the word Namzu at the left, the search at the right) is at the top left and the main header beside
it, both from y 0 to y 36. The numbers are `--frame-cluster-*` tokens in `theme.css`; `e2e/ux-one-band.test.mjs` measures
them in the running app at 1280 by 820.

- **The left cluster** is at the main header's left, 12 px in from the sidebar's edge (from the rail's edge
  when the sidebar is collapsed): a **Menu** button, the sidebar toggle, **Back** and **Forward**, each
  28 by 28, 4 apart and centred in the band. Back and Forward are at half strength while there is nowhere
  to go. The title, or the strip of tabs, starts 12 px after the cluster.
- **The word Namzu** is plain text, not a control, in the sidebar's band: Geist Serif at 20/28, in the
  text colour (no green), letter-spacing -0.01em, its left edge on the rows' icon slot (x 18), with the
  search button at the band's right end. The pixel lettering, its dither band, the Beta pill, the chevron
  and the one-item workspace menu are gone from the sidebar. In the narrow overlay the word is in the same
  band, in the place the brand was.
- **The Menu button** opens one menu with **File**, **Edit**, **View** and **Window** as rows with a chevron;
  a row opens its commands to the side, its top on the row's top and 4 px from the menu. File holds
  New conversation, Start from scratch and Use an existing folder. Edit, View and Window are the items of
  the application menu in the main process, read when the menu opens (`windowMenuModel`) and run by id
  (`runWindowMenuItem`), so a row and its accelerator run the same command and the View checkbox shows
  the state Settings keeps; the shortcut is shown at the right of each. Alt on its own opens the menu;
  the arrows move, Right opens a submenu, Enter runs, Escape closes the submenu and then the menu, and
  focus returns to the button (to the field that had it before, when a command ran, so Copy and Paste
  reach it). The accelerators work with the menu closed. The native menu bar stays hidden.
- **macOS** keeps the system menu bar as the menu, so the cluster has no Menu button (three controls). The
  traffic lights keep an 80 px inset at the sidebar header's left (the word Namzu starts after it); with the sidebar collapsed the cluster
  starts after them and Home sits in the first row under the band the lights cover.
- **A side panel** starts at the band's bottom edge and ends at the window's right edge, so the band runs
  the whole width of the main area over it and nothing of the panel sits under the window's own buttons.
  The same holds where the panel covers the whole pane (a narrow window).
- **The window's own buttons** (Windows and Linux) end the band: the caption overlay is 36 px high
  (`WINDOW_CHROME_HEIGHT`, which a test keeps equal to `--frame-header-height`), and the page reads its
  width from `env(titlebar-area-width)` into `--frame-controls-inset`, so no header control sits under
  it. The window's title is no longer drawn as text; the operating system still has it.
- **Dragging** comes from one empty element, `.window-drag-layer`, the first thing in the window and as
  tall as the band. Nothing else declares `-webkit-app-region: drag`. The reason is how Chromium builds the
  draggable region: it walks the elements in document order and each drag or no-drag rectangle overrides
  the earlier ones over the same pixels, so a drag element that comes after a button and overlaps it turns
  the button into window caption. On Windows and macOS the operating system asks the window what is under
  the pointer (`WM_NCHITTEST` answers caption, `HTCAPTION`), so a press on the menu, sidebar toggle or Back
  button started a window drag and the page never saw the click, while a browser-driven test click went
  through. With the layer first, every control (all `button`s, and the wrappers and tabs that set no-drag)
  comes after it and wins, and empty title space, a double click to maximise included, still belongs to the
  layer. Add a control to the band and it needs no rule of its own unless it is not a button, link or
  field. A pane under another pane in a split has no window drag of its own: only the top band moves the
  window. `e2e/ux-titlebar-hit.test.mjs` replays Chromium's rule at the centre and edges of every control
  in the band, in both themes, with the sidebar open and collapsed, wide and narrow, on the home screen,
  in a conversation, with the side panel open, in Settings, in fullscreen and with each platform's frame
  rules.

## The pane grid

The panes beside a conversation are a grid, not one tabbed panel. The model is `src/renderer/pane-grid.ts`
(pure arithmetic, tested in `pane-grid.test.ts`); `pane-grid-view.tsx` draws what `fit(layout, width, height)`
returns, and `pane-grid-state.ts` keeps the layout. What a person built (the stored layout) is kept apart from
what is drawn, so a window that shrinks folds panes together for a while and one that grows unfolds them again,
and no resize rewrites the layout.

- **The kinds** are Terminal, Changes, Browser and Files, plus the Session pane. There is no Outputs pane and no
  Activity pane: a page a turn writes opens in the Browser, any other file in Files, and the Session pane lists the
  work that is running.
- **Placement.** At most two columns, each holding at most two panes. The second pane goes below the first (the
  opening order reads top to bottom, and only when the height gives each at least 160 px), the third opens the
  second column, the fourth goes below it. Closing the fourth gives the second column back its full height;
  closing the third drops the column and the first widens again.
- **Widths.** The workspace (`W`) is the area right of the sidebar. One column takes three fifths of `W` when its first pane is
  Changes, Files or Browser (the reading panes) and a third when it is the terminal, and a width a
  person dragged is kept; with two columns the conversation takes half and the columns split the rest equally. A
  column is never under 280 px, a stacked pane never under 160 px, and the conversation is never under 360 px and
  never unmounted. Two columns need `W` of 920 or more, one column 640 or more.
- **Folding and the overlay.** Under 920 px every pane stacks in the one column, in the opening order. Under 640 px
  no column fits, so one pane at a time lies over the conversation under a **Back to conversation** row; the
  conversation stays mounted with its scroll and its composer. This is the only state where the conversation is
  covered. A pane button for a pane that is open but behind the one in front brings it forward instead of closing
  it, and a button that opens a pane puts it in front; only the pane in front closes on its button.
- **Dividers** are a 1 px line with a 7 px zone: conversation to first column, column to column, pane to pane. They
  drag, double click puts the equal share back, and the arrow keys move them 16 px.
- **Maximise** makes one pane fill the workspace (the conversation is hidden, not removed); the pane's header then
  carries Restore, and Esc steps back. The top bar stays, and the pane's own button stays pressed.
- **The Session pane** docks as a 320 px column at the right edge when the conversation would keep 560 px beside it,
  otherwise (with three or four panes at most widths) it is a 280 px card over the conversation, 8 px from the first column. The choice is kept even while
  there is no room, and the pane docks by itself when room appears. Esc inside the card and the button close it.
- **The top bar** reads, at the right, Session, a thin divider, Terminal, Changes, Browser, Files, "…" and then the
  window buttons. Each pane button toggles its pane; open is a filled rounded square behind the icon,
  `aria-pressed` is always a boolean. The tooltip ("Show terminal (Ctrl+')", "Hide terminal (Ctrl+')") is drawn to
  the left of the button, in the bar, so it never lies over a pane's header; a press hides it and it does not come
  back until the pointer has left the button and returned. Terminal is Ctrl+' (Cmd on a Mac), Browser Ctrl+Shift+B
  and Files Ctrl+Shift+F; Changes and the Session pane have no key. Plain Ctrl+B is still the sidebar's, and the
  three chords leave a terminal for the window instead of reaching its program. The line totals that used to sit in
  the bar are in the Session pane's Changes row and in the Changes pane.
- **Keyboard focus** moves through visible grid panes from top to bottom in each column, left column first.
  The command palette offers the same actions. These shortcuts also work inside a terminal or when a Browser
  page has focus.

  | Action | Windows and Linux | macOS |
  |---|---|---|
  | Next pane | Ctrl+Shift+J | Cmd+Shift+J |
  | Previous pane | Ctrl+Shift+H | Cmd+Shift+H |
  | Focus conversation | Ctrl+Shift+M | Cmd+Shift+M |

  Focus conversation returns to the message box even when a pane covers it.

- **"…" (View options)** opens a small card: *Side chat* (Ctrl+;, Cmd+; on a Mac, as well as the existing
  Ctrl+Alt+S) and, after a rule, *Keep computer awake* with "Only for this session" under it.
- **The title** is text; a click turns it into a field. Enter saves, Esc cancels, leaving the field saves. The "∨"
  right after it, "More options for <title>", holds the conversation's actions (Open in, Rename, Fork, Copy, Pin,
  Mark as unread, Move to right pane, Move to new window, Archive). A terminal's title is not editable and has no
  such menu.
- **Tabs in a pane's header** (Terminal, Files, Browser) keep the room their names need, up to the tab's own cap; in a
  narrow pane the strip scrolls instead of squeezing a name to a few letters, and the shown tab is scrolled into
  view when it changes, when a tab is added and when the pane is resized (`PaneTabs` in `pane-bodies.tsx`). A tab
  is never wider than the strip: one whose name does not fit ends it with an ellipsis rather than being cut at the
  strip's edge, and a soft edge shows on a side that has tabs out of sight. The "+" sits right after the last tab,
  however long that tab's name is.
- **A terminal** started from the Terminal pane or button opens in the conversation's project folder, and in the
  home folder for a conversation that has no project (its own folder would be Namzu's chats folder, which is nobody's
  work; `terminalFolder` in `src/main/terminal-env.ts`). The pane lists only the terminals of this conversation's
  project, so a terminal restored from an earlier run shows beside its own project and no other; opening the pane
  with no running terminal for the project starts a fresh one, and an ended one stays for its Close and Restart.
  Closing the pane only hides it: its shells keep running, and pressing the button again shows the one that was in
  front (`chooseTerminalForPane` in `terminal-pane-choice.ts`). The pane's shell joins the group behind the tab in front in one change (`background` on the open request, `keepFront` in the workspace), so the conversation never loses the front. Only the pane's "+" starts another shell; a second
  press before the first shell is listed does not start one either.
  In a narrow pane the ended note's words wrap above its two buttons.
- **Long lines** wrap by default in the Changes pane's diff ("Word wrap" is checked in its View menu, and can be
  turned off) and in the Files pane's code preview, with each line number beside the first row of its line; a file
  long enough to be drawn as a virtual list keeps one row per line.
- **Each pane** has a 44 px header (a title or tabs, then "...", maximise, close). "..." moves the pane left, right,
  up or down and closes the other panes. Terminal shows the group's terminals as tabs; Browser is a real browser
  page (see [The Browser pane](#the-browser-pane)); Files is a tree of the work folder with U (not in git yet)
  and M (modified) marks, a filter, and a file opens in a preview tab inside the pane (Markdown as a document, code
  with line numbers, an image).
- **Remembered** per conversation group in `namzu.panes.1.<group>`: the panes, their columns, dragged sizes, the
  maximised pane and the Session flag. Bad or foreign data reads as no layout.
- **The sidebar** no longer folds when a pane opens; it folds only by its own breakpoint.

## The Browser pane

The Browser pane shows a page for real: its own scripts, styles and images run, and a person can type an
`http` or `https` address as in any browser. Its header is a tab strip (the page title, a close on each tab,
and **+**); under it are Back, Forward, Reload and an address bar that can be edited. For a file the bar shows
the whole local path (`C:/Users/me/work/site/index.html`, or `/home/me/work/site/index.html`), and for a web
page its address; Enter opens what was typed, Esc puts back what was there. A bare host such as `example.com`
gets `https://`. A page or a picture (`.png`, `.jpg`, `.gif`, `.webp`) a turn writes opens here by itself while the turn runs
(unless **Auto-open files Namzu writes** is off), in the tab that has no page yet or in a new tab, and writing
it again reloads its tab.

A web link in a reply or its preview card follows **Open links in built-in browser**. Ctrl-click, Cmd-click
or middle-click reverses the choice for that click. When routed to the pane, the link activates a matching
tab you opened, ignoring fragments and trailing slashes. If there is no match and your tabs are full, or the
pane is unavailable, the link opens in the system browser.

A resolved project file link opens in Files. For `.html` and `.htm` files, choose **Open in Browser** from the
link's context menu or the Files header's **More ways to open** menu to view the page.

After a restart, each conversation restores up to eight tabs you opened, including their titles,
addresses and selected tab. Select a tab or choose **Load page** to load it. Web addresses and
files inside the conversation's work folder can be restored. Addresses are saved without
sign-in details, query strings or fragments. Agent tabs and page contents are never restored.
**Keep cookies** still controls how long sign-ins last.

**How it is kept apart from the app.** A page is untrusted web content, so it gets the same distance from the
app as a page in another browser.

- Each page is a `WebContentsView` the host (`src/main/browser-pane.ts`) lays into the pane's rectangle, never a
  `<webview>`: the main window still refuses those. The renderer only reports where the rectangle is
  (`BrowserPaneRequest`, read and checked in `src/shared/browser-pane.ts` because the renderer is not trusted).
- The view has no preload, no Node, context isolation and the sandbox on. A page can see neither `require`
  nor `process`.
- Its session is a partition of its own, and none of the app's cookies or storage is in it. How long a sign-in
  in it lasts is the **Keep cookies** setting (see [Browser rows in Settings](#browser-rows-in-settings)): one
  partition shared by every conversation and gone when the app closes, a `persist:` partition kept across
  restarts, or a partition for each conversation. The choice is read when a tab is made, so a change reaches
  new tabs and open ones keep what they have.
- Every permission a page can ask for (camera, microphone, notifications, location, a device) is denied, and a
  download is refused.
- `window.open` and links that ask for a new window open a tab in this pane, never a window. For a person's tab the new tab is the popup itself (it keeps `window.opener`, the form a page posts into it and an empty `window.open('')` the page points at its provider afterwards), so a sign-in with an outside provider (Google, a government portal) completes and the popup's `window.close()` closes its tab. The address is checked before the tab is made: only `http` and `https` (and a work-folder file) open. An agent's popup still opens a separate agent tab.
- A `file:` address is allowed only inside the conversation's work folder (`src/main/browser-address.ts`, tested
  in `browser-address.test.ts`). The rule holds for an address typed, a link, a redirect, and a script, style or
  image the page asks for. Dots in a path are resolved first and a drive's case is ignored on Windows, so
  `work/../secret.html` is refused. The work folder comes from the host's record of the conversation, never from
  the renderer's word. A path that leaves it, an address of any other kind (`javascript:`, `data:`, `ftp:`) and
  a conversation with no work folder (a Pal's) are refused with a plain sentence under the address bar.
- A native view sits above the app's own page, so a menu or dialog that reaches the page's rectangle, and a
  divider being dragged, make the page step aside until they are gone. The host takes a picture of the page first
  (`freeze`, answered through the pane's state as `still`) and the pane shows it in the page's place, so the area
  never goes blank under a menu; placing the page again takes the picture away.

Known limits: a symbolic link inside the work folder that points outside it is followed
for subresources (a navigation is checked against the real path).

### Agent tabs and the relay

The agent can work in a tab of this pane instead of a browser of its own. This section is the Desktop side of that: the tabs and the one door the agent reaches them through. How the engine asks for them over its connection, and what it does when the pane cannot be used, is [The agent's browser in the pane](#the-agents-browser-in-the-pane) below. What the person sees is under [What you see](#what-you-see-when-the-agent-works-in-the-pane).

**Tabs.** A tab has an owner, the person or the agent (`BrowserTabView.owner`). The agent's tabs are made by the host (`BrowserPaneHost.openAgentTab`), count against their own cap of 4 per conversation (`MAX_AGENT_BROWSER_TABS`) and leave the person's 8 alone. The person's *open this page* request never takes an agent tab, and the agent never gets a tab the person opened. A popup of an agent's page or a model's `tabs new` call opens another agent tab up to the same cap. The relay refuses tab creation while a person holds one of the conversation's agent tabs. The person must hand a tab back before the model can close it.

**Partition.** An agent's tabs live in a partition of their own, so the person's sign-ins are out of the agent's reach (the agent's tabs of different conversations share it, bar **Keep cookies** set to per conversation, and the setting's help says so): `persist:namzu-agent` when **Keep cookies** keeps sign-ins across restarts, one shared partition until the app closes, or one per conversation (`agentPartitionOf`). Turning **Keep cookies** off *across restarts* clears both `persist:` partitions, and any change of the setting lets go of the agent's tabs, since an open page cannot change partition.

**Hidden, not removed.** A page that is not in the window cannot be captured, so an agent's tab is put in the window when it is made and only hidden (`setVisible(false)`, at a normal window size) when the pane is closed or another tab is on screen; it is never removed or moved off screen while it exists. Background throttling is off for it, so a page nobody is looking at keeps running. A tab with no address holds `about:blank`, since a view with no page has nothing for a debugger to talk to. The first screenshot of a tab that was never on screen takes about four seconds (Chromium waits for a frame); later ones are fast.

**Take-over.** `BrowserPaneHost.setControl` (and `AgentPaneRelay.takeOver` / `handBack`) switch a tab between `agent` and `person` (`BrowserTabView.control`). While it is `person` every call to that tab is refused with `human-in-control`; the engine hears the change as a `state` event. The take-over also ends what the agent has running there: calls waiting on the page fail with `human-in-control`, a script still executing is stopped (`Runtime.terminateExecution`) and the scripts the agent set for every new document are removed. A timer a page script set for itself is the page's own and stays. While the person holds the tab the engine is told only where the page is (`Page.frameNavigated`, `Page.loadEventFired`, `Target.*`), so what is typed into a sign-in form, the form's body and the screen's frames never reach it; the relay catches up at hand-back.

**The relay** (`src/main/agent-pane-relay.ts`, instance `agentPaneRelay` in `src/main/index.ts`) is the only place a debugger is attached to a page. It uses the page's in-process `webContents.debugger`; no remote-debugging port or `/json` address exists anywhere in the app. Its interface, for the engine connection to call:

| Call | Does |
|---|---|
| `open({ conversationId, rules })` | opens (or reuses) the conversation's agent tab, attaches the debugger, returns `{ tabId, targetInfo }`. `rules` is `{ allow?, deny? }`, host patterns such as `example.com` or `*.example.com`, enforced here as a second layer under the engine's own. The first open that gives rules binds them; a later open from the same engine may only tighten them (every deny kept, an allow list only narrower), and looser rules are ignored. They start again when the engine lets go of the conversation, goes away, or the conversation ends. |
| `newTab({ conversationId, tabId?, url? })` | opens an additional agent tab and returns `{ tabId, targetInfo }`. The existing tab must belong to the conversation, and the address passes its address and site rules. |
| `cdp({ conversationId, tabId, method, params, sessionId? })` | one protocol call to the tab, or to a child session the page announced. |
| `close({ conversationId, tabId? })` | detaches and closes one agent tab, or all of the conversation's. |
| `onEvent(listener)` | `cdp` (a page event), `tab-added` (a popup, with `openerTabId` and `targetInfo`), `tab-closed`, `detached`, `state` (`agent` or `person`). |
| `releaseAll(reason, closeTabs)`, `releaseConversation(id, reason, closeTabs)`, `conversationEnded(id)` | every engine let go (the setting changed), one conversation's engine let go (it restarted or its connection closed; the tabs stay for the next open to reuse), or the conversation ended. |

What it enforces, in this order, on every call (tested in `agent-pane-relay.test.ts`; the real thing against a real page in `e2e/agent-pane-relay.test.mjs`):

1. **Ownership.** The tab must be an agent tab of that conversation, and a `sessionId` must be a child session that tab announced. A tab of another conversation, a person's tab and an invented id all fail the same way (`not-found`). The engine never names a `webContents`.
2. **Take-over.** A tab the person holds answers `human-in-control`.
3. **An allowlist of methods** (`method-refused`): the page, runtime, DOM, emulation, log and accessibility domains a driver needs, the input methods that act on a page (keys, mouse, touch, text, gestures, drag), the network's request lifecycle, request interception and the child-session subset of Target. Refused inside that: cookies in any form, storage, IndexedDB, the cache, downloads (`setDownloadBehavior`), the user-agent override, loading a URL by itself (`Network.loadNetworkResource`), body streams, `Browser.*` except `getVersion`, `Target.createTarget` and the rest of Target, `Debugger`, `Tracing`, `SystemInfo`, `Security`, `IO`, and reading a file by its path (`DOM.getFileInfo`; `DOM.setFileInputFiles` and the `files` of `Input.dispatchDragEvent` only for files inside the work folder; an input method not listed is refused).
4. **The address policy** (`address-refused`). `Page.navigate`, and a request continued to another address, pass the same rules as an address the person types (http and https; `file:` only inside the conversation's work folder, dots resolved) plus the site rules from `open`. The address sent on is the resolved one. A programmatic navigation does not always raise `will-navigate`, so the relay checks it itself; the session's request filter (files outside the work folder, and the site rules for pages and frames) stays underneath as a backstop.
5. **Size** (`too-large`): 1 MiB for a request, 4 MiB for a result. A screenshot over the limit is scaled down and re-encoded (a PNG stays a PNG); any other oversize answer is refused. At most 64 calls wait at once per conversation, and a call the page never answers ends with `timeout` (30 s for a screenshot, 60 s otherwise).

**A picture of a hidden tab.** Captures use device pixels, so a 1280 × 800 logical view at scale 2 yields a 2560 × 1600 image. An agent's tab is attached to the window but hidden, and Chromium's own `Page.captureScreenshot` of a hidden view waits for a frame it does not produce: the first one answers after about four seconds and the next ones not at all. The relay therefore answers a top-level `Page.captureScreenshot` of PNG or JPEG (the viewport, or a `clip` at scale 1) through Electron's `webContents.capturePage` with `stayHidden` and `stayAwake`, which shows nothing to the person and takes no focus. WebP, `captureBeyondViewport`, a scaled clip and a call to a child session stay protocol calls. A view that has never made a frame can refuse its first capture at once (`UnknownVizError`); the relay asks again twice, and if the view still gives nothing it shows the view at its own size with only its top-left pixel inside the window, in the bottom-right corner (on a machine that draws with software only, a view wholly outside the window or hidden was seen to give no frame, and this is the attempt to have one drawn; the window clips the rest, so what a person can see of it is one pixel for the length of the capture; the window's children keep their order, and focus and the active tab do not move), waits there until the page has drawn two frames or half a second has passed, asks up to three more times, and puts the view back hidden at its size. A picture that fails says in its message how many tries each mode took, where the call ended and the last refusal (`picture tries: hidden 3, in the corner 3, ended while corner, last refusal: UnknownVizError`). A tab the person is looking at is never moved. A picture that does not come within 30 seconds, or comes back empty, fails with `timeout` or `cdp-error`, and the view is put back hidden either way, unless the person has put the tab on screen meanwhile.

Events the page raises are filtered to the domains the driver uses; network body events (`dataReceived`), socket frames and the `*ExtraInfo` events are dropped, and `Cookie` and `Set-Cookie` headers are removed from the rest: in network events (the request, the response and the response a redirect answered with) and in the interception events (`Fetch.*`, both the header map and the `[{name, value}]` list). A page's HttpOnly cookie therefore never reaches the agent. A request's body (`postData`, `postDataEntries`) is removed from every network and interception event the same way and the event says `hasPostData: true`, so a password a person submits never reaches the engine.

`rules` are read strictly. Rules not given leave the conversation's rules as they were; rules given replace them; a malformed set, an entry over 253 characters or more than 512 entries fails the open with `method-refused` rather than being cut short. An empty `allow` allows every site, so "no site" is `deny: ['*']`.

It never records a call's parameters, which can hold what a person typed. A second client attached to the page (a developer tool, say) makes `open` fail with `debugger-busy` and removes the tab it could not drive. The debugger is let go when the tab closes (by the person or the engine), when the conversation ends, when the window closes, when **Keep cookies** changes, and on `releaseAll` for an engine restart. A tab belongs to the window that made it; moving a conversation to another window does not move its agent tabs yet.

### The agent's browser in the pane

The engine's browser tools (`browser`, `browser_act`) drive a tab of the Browser pane when the app offers one, and a browser of the engine's own otherwise. Both are the same driver; only where the page lives differs. The person watches the page in the pane and signs in there, in the agent's own cookie partition (see **Partition** above), so a sign-in in the agent's tab never reaches the person's own tabs.

**The setting.** *Where Namzu browses* (`agentBrowser`, in Settings, Tools, beside *Keep cookies*) is *In the built-in browser* (`pane`, the default) or *In its own window* (`window`). It is read when a project's engine starts, to decide what to tell the engine, and again at every request for a tab, so *In its own window* stops the next request at once: the engine then opens its own browser with a one-line note. Going back to *In the built-in browser* reaches a project the next time its engine starts. A browser Namzu is using now stays where it is.

**The capability.** At `initialize` the app adds `namzu/browser-pane` to the capabilities it names (`permission`, `namzu/tasks`) only when the setting says `pane` and there is a window or a display to hold a tab (`offersAgentPane` in `src/main/agent-pane-acp.ts`). The app also offers `namzu/browser-pane/new-tab` under the same conditions. The engine requests a new tab only when the app offers that capability. The engine lists `namzu/browser/pane/event` and `namzu/browser/pane/state` in its `initialize` answer; the app turns the group `agentBrowserPane` on only when both are there (`RuntimeClient.supportsAgentBrowserPane()`), and sends the engine nothing about a tab otherwise.

**Requests from the engine** (`src/main/agent-pane-acp.ts`, answered on the engine's own connection, each with `sessionId`: the engine's name for a conversation, which the app maps to the conversation that owns it, never trusting an id the engine invents. One engine serves every conversation of a project, so the id is only checked to belong to that project's engine; a confused engine that names another conversation of the same project reaches that conversation's tabs. That is a same-trust-domain limit, as the engine already holds every conversation of the project):

| Request | Parameters | Answer |
|---|---|---|
| `namzu/browser/pane/open` | `rules?` (`{ allow?, deny? }` host patterns) | `{ tabId, targetInfo }`: the conversation's agent tab, opened or found, with the debugger attached. |
| `namzu/browser/pane/new-tab` | `tabId?`, `url?` | `{ tabId, targetInfo }` for a new agent tab. With no address it starts blank. |
| `namzu/browser/pane/cdp` | `tabId`, `method`, `params?`, `cdpSessionId?` | `{ result }`, or an error. |
| `namzu/browser/pane/close` | `tabId?`, `release?` | `{}`: with a `tabId`, that additional agent tab is let go and closed. With `release: true` and no tab, the engine only lets go: the debuggers detach and the tabs stay open for you. The engine releases when its browser is disposed (a delegated run starting or ending, a profile switch, the session ending); tabs close when the conversation ends or you close them. |

A refusal or failure is a JSON-RPC error whose message is plain words and whose `data.code` is the relay's code (`method-refused`, `address-refused`, `human-in-control`, `not-found`, `no-window`, `tab-cap`, `debugger-busy`, `too-large`, `timeout`, `detached`, `unavailable`, `cdp-error`). A session the app has no conversation for, a Pal's, or a setting that says *In its own window*, answers `unavailable`. Every check described under **The relay** above still runs; the wire adds none and removes none, and calls reach the relay in the order they were sent.

**Notifications to the engine:** `namzu/browser/pane/event` `{ sessionId, kind, tabId, ... }` with `kind` `cdp` (a page event: `method`, `params`, and `cdpSessionId` for a frame or worker below the page), `tab-added` (a popup, with `openerTabId` and `targetInfo`), `tab-closed`, or `detached` (the debugger was taken away, with `reason`); and `namzu/browser/pane/state` `{ sessionId, tabId, state }` with `state` `agent` or `person` (who holds the tab).

**Lifecycle.** When an engine's connection ends (it restarted, dropped, or the app closed it) the debuggers on that engine's conversations are taken off and the tabs stay (`releaseConversation(id, 'engine-closed', false)`), so the page the person was reading is there when the next engine asks for its tab. A conversation that is removed, archived or whose project is removed closes its tabs (`conversationEnded`). The window closing and a change of *Keep cookies* are as described above.

**Fallback.** When a preferred pane fails to open and the engine starts its own browser, the first result includes a note for the model and `paneFallback: { reason }` for Desktop. Desktop shows a notice in the conversation. The diagnostic log keeps the opening stage and error category without recording the address. A failed open or a closed primary tab clears the pane channel’s cached open. The next call that needs the pane can try again once. When the engine has already started its own browser, it keeps using it until released.

**The sign-in pause.** The paused turn's handoff carries `window: 'pane'` while the engine's browser runs in the pane, and no terminal login command (a tab has no profile to name). Until the browser has started in the running engine its place is not known, and `window` is left out, as it is for any resumed conversation. The wording of the card for `window: 'pane'` is the renderer's.

**Old and new together.** No contract number changes: everything above is additive. An engine from before this change never lists the two methods, so the app sends it nothing and the pane stays the person's own. An app from before it never names the capability, so a new engine opens its own browser exactly as it did, and the card keeps its words.

## The top-bar menu, the composer and the reply rows

- **"…" in the conversation's top bar** is the View options card (see [the pane grid](#the-pane-grid)). *Side chat*
  (Ctrl+;, and Ctrl+Alt+S in the conversation's menu) is the side conversation: a copy of this conversation that
  opens in a pane to the right. *Keep computer awake*, with "Only for this session" under it, is a switch: while on,
  the host holds a power-save blocker that keeps the display and the computer from sleeping. It is released when the
  switch goes off, when the window that turned it on closes, and when the conversation is removed. It is per
  conversation and is not remembered across a restart. The rest of the conversation's actions are under the "∨"
  after the title.
- **The message box** shows a hint that is one short line and never wraps, so the empty box is one line high
  (44 px) at any width. While a reply runs it reads "Ctrl+Enter to queue" (Cmd on a Mac) and the full sentence
  ("Enter sends now · Ctrl+Enter or Tab sends after this reply") is its tooltip. After a message is sent the
  box goes back to one line.
- **Reply rows.** The time and the reply's buttons share one 24 px row; the time's digits sit 1.5 px below the
  buttons' centre line and the buttons are 24 px apart. What a command printed starts under its words (the row's
  own 12 px inset, not a further icon's width in). In an opened group the header's words start 5 px from the box
  edge, the rows' words 13 px, the box is 8 px under the header, and a row is 36 px high with a hairline, so
  rows are 37 px apart.

## The composer's menus

Use **Add selected lines to message** from the command palette to attach the
current Files or Changes selection. Line chips stay with the conversation's draft
across switches and restarts. Remove a chip with its close button. Sending quotes
each selection as `path:start-end` and a fenced excerpt. Excerpts show up to 20
lines and mark longer selections as truncated.

Three menus open from the message box. None of them takes the keyboard from it: the caret stays in the box and
the box's own key handler moves the highlight.

- **"/" lists commands.** It opens when the box's first character is "/" and no space lies between it and the
  caret (a "/" anywhere else is text), is read from the changed text and the caret, never from the key, so the
  Turkish layout (Shift+7) works, and is off in a Pal's box and in CLI mode. The list sits flush on the box's top
  edge, 240 px wide, up to 384 px high (it scrolls inside), its left 16 px before the text. A row is 28 px and
  shows a name without the slash; what the highlighted row does is a black tooltip beside the list, level with the
  row, 2 px away, up to 208 px wide (it flips to the left when the window has no room). The empty box says "Type /
  for commands" in an open conversation (the new-conversation screen keeps "Ask Namzu anything"), and a ghost "Type
  to filter" follows a lone "/".
  - **Filtering** ranks an exact name, then a name that starts with the text, then one that contains it, then a
    row whose alias or tooltip does; inside a tier the list's own order stays. Case and accents are folded. When
    nothing matches the list closes and the text stays; Enter then sends it as an ordinary message, so
    "/usr/bin/foo is missing" is sent. A line that starts with a command that takes no text but carries some
    ("/new feature ideas") is also a message.
  - **Keys.** Up and Down move (no wrap), PageUp and PageDown move seven rows, Enter and Tab choose, Esc closes
    and leaves the "/" in the box (the list stays closed until the text it was asked about changes), Backspace
    over the "/" closes it. Ctrl, Alt, Shift and an input method that is composing keep their keys.
  - **Choosing** a row that takes text (`effort`, `plan`, `rename`) leaves "/name " in the box with a grey hint
    after it ("[what to plan]"); the next Enter runs it with what was typed. A row without text runs at once and
    empties the box. No row starts a reply. The leading "/name" is drawn in the accent colour by a layer behind the
    box that has the box's own type and padding.
  - **Rows** are things this window already does: btw (a side chat), fork, mcp, model, effort, plan, permissions,
    rename, export, diff, terminal, browser, files, tasks, config, theme, hooks, resume, login, copy, new, archive
    and release-notes. A row that cannot run in this conversation is not listed (never greyed): effort needs a
    model with levels, resume another conversation, the pane rows an open conversation, mcp and hooks the Namzu
    engine. On the new-conversation screen only the rows that need no conversation show, with a muted line that
    more appear once it starts. Commands that need the engine (goal, skills, compact, memory, rewind) are not
    here: no call carries them yet.
- **"+" opens a menu** flush on the box's top edge, left edge level with the button, 240 px wide. Rows: *Add files
  or photos* (Ctrl+U, Cmd+U on a Mac, from anywhere in the box), *Slash commands* (puts "/" in an empty box and
  opens the list), *Tool servers* and *Plugins*, each opening a menu to its right, 2 px away and level with the
  row's bottom. Tool servers lists *Manage tool servers* and each server with a state word (Connected, Needs
  approval, Failed, Not started); a row opens Settings > Tools, because an approval is decided where it is
  explained. Plugins lists each plugin with a switch that changes it through the same call the conversation uses,
  and is held while work runs or a question waits. One Esc closes the side menu, another the menu, and the keyboard
  goes back to the box. A click on Tool servers or Plugins opens its side menu and keeps it open (the hover that
  comes first does not toggle it shut, and a pointer drifting off the row does not close what was asked for);
  hovering still opens it. Add folder is not offered: no call gives a running conversation another folder. A Pal's
  box keeps its older popover.
- **"@" lists files.** It opens at the start of the box or after white space (an address such as a@b is not one)
  and runs to the caret; `@"name with spaces"` is allowed. The list is the project's files, read the first time
  "@" is typed and kept for the project; an empty query shows the first eight, a query ranks by letters and draws
  the matched letters of the name strong, with the folder after it in grey. It is 420 px wide, its left at the "@"
  and its bottom on the top of the line that holds it. Enter or Tab writes `@path ` (a path with a space is
  quoted) and the caret goes after it; a file picked this way is drawn in the accent colour in the box, by the same
  layer that draws a chosen "/name" (only a picked token that stands whole is painted, an "@name" typed by hand is
  not). If the list cannot be read, nothing opens.
- **A resting pointer does not move the highlight.** A row takes the highlight only from a pointer that moved
  (`movementX` or `movementY` is not zero); the move the browser sends when a list appears or scrolls under a
  pointer at rest has no distance and is ignored, so Down starts from the first row.
- **Number keys in the model and mode popups.** Each row of the model popup (Auto first, then the models as drawn) and
  of the permission popup shows its number, 1 to 9, in muted small type at the row's right edge, after the check.
  A plain number key picks that row, as a click does; never with Ctrl, Alt, Shift or Meta, never while an input
  (the model search) has the keys. The pure helper is `numberedRow` in `composer-permissions.tsx`; the model popup
  reads `data-number` from the row it drew.

The pure parts (the filter and its order, the argument hint, the "@" grammar and list) are
`src/renderer/composer-menu-model.ts` and `composer-mention-list.ts`; the rows are `slash-actions.ts`.

## The frame's numbers

The header, the sidebar's rows and its foot sit on one rhythm, so edges that should meet do, and no
screen moves the line another screen drew. Each number is a token in `theme.css` (`--frame-*`) and every
rule that places a frame part reads the token; `src/renderer/frame-tokens.test.ts` pins the tokens and
the rules that read them, and `e2e/ux-frame-measures.test.mjs` measures them in the running app at 1280
by 820. The sidebar is 288 px wide including its 1 px edge line; x positions below are from its left edge.

- **One header band, 36 px**, on the sidebar side and on the main side, with the strip of tabs or the
  conversation bar, in Settings and on every other page, and above the collapsed rail. Controls in the band
  are 28 high, 4 from its top and bottom; a tab is 28 high, 4 from the top. The word Namzu (20/28) fits the
  sidebar's 36 band uncut, beside the search.
- **The line under the header** is the main header's only: the sidebar's header draws none. The main
  header draws its 1 px line on every screen except the home screen (a new conversation with nothing in
  it, where there is nothing to separate); Settings, Plugins and Pals, which have no top bar of their own,
  get the same line across the pane at the same y. It is an inset shadow inside the band, so it never
  changes the 36.
- **The main header's title** starts 12 px after the left cluster (so 148 px from the main area's left edge
  with the menu button, 116 on macOS); its controls end 8 px from the right edge and are 4 apart (on
  Windows and Linux, 8 px before the window's own buttons).
- **Rows are 32 px high** (a conversation row in a project's list or in Recents is 28, see below) with 2 px between neighbouring rows (tops 34 apart) and corners of 10 px. The first
  row starts 8 px under the header band. A row's box runs from x 8 to x 277: 8 from the sidebar's left
  edge and 10 from its right edge line. Inside it: 10 px of padding, a 16 px icon slot (x 18 to 34), a gap
  of 10. Every label therefore starts at x 44: the New conversation row, a Pal's row, a project row, a
  conversation row (in a project, in Recents and in the archive), a terminal row and a Settings or Plugins
  section. A conversation is not indented under its project: its icon slot is what keeps its label in line
  with the project's name.
- **A conversation row's state mark** (running, unread, error, approval or question) sits centred in the
  icon slot at the row's left. An idle, read row leaves the slot empty. What stays on the right is the age
  (shown on hover) and a terminal's badge.
- **The control at a row's end** (a conversation's buttons, a project's dots button) is 24 by 24 and sits
  4 px from the end of the row's box.
- **Section titles** ("Projects", "Recents", the day headings, the Installed list in Customize) are a band
  28 px high; the text is 12/16 at the control weight (500) and starts at x 18, on the left edge of the icon
  slot; the band has 22 px between it and the row above and 4 px between it and the first row under it. A
  title's own button (the plus beside Projects, the archive button beside Recents) is 24 by 24, centred in
  the band, 4 px from the end of the row box.
- **The Recents list is one compact list.** A day heading is a 22 px band (not 28), 8 px under the last row of
  the group above and 2 px above its first row; the first one is 4 px under the Recents title. A conversation
  row, in Recents and in a project's own list alike, is 28 px high with 1 px between rows (a project's first
  row is 1 px under the project row). Before this the heading was 28 high with 22 above and 4 below and rows
  were 32 high 2 apart, which read as airy. The numbers are the tokens `--frame-thread-height`,
  `--frame-thread-space`, `--frame-day-band`, `--frame-day-before` and `--frame-day-after` in `theme.css`; 28
  keeps the row easy to hit, and the project name beside a Recents title stays at most 38 percent of the row.
  `e2e/ux-recents-spacing.test.mjs` measures it with five day groups in both themes at 1280 and 900 wide.
- **The foot is 45 px high**: a 1 px line, 8, a 28 px button, 8. The first button is placed so that its icon's
  centre is on the icons' column (x 26). The collapsed rail keeps its 48 px width; its header band is 36
  and its foot 45 with the same line, so the lines meet across the window, and a button in a band is 28.
  The rail's own 32 px button is the update button, which sits between the bands.
- **The selected row** is filled with 16 percent of the text colour in both themes (hover stays 8 percent in
  the dark theme). In the light theme 16 matches the dark theme's step: 12 read a shade too faint beside it.

Spacings in the sidebar are 2, 4, 6, 8, 12, 16, 20, 24 or 32 px, except the frame values above
(10 and 22), which exist only as tokens.

## Menus and dialogs

Every menu, list popover and select looks and measures the same, so a person never has to relearn a row.
Each number is a token in `theme.css` (`--menu-*`, `--dialog-*`) and every rule reads the token;
`src/renderer/menu-tokens.test.ts` pins the tokens and the rules that read them, and
`e2e/ux-menu-measures.test.mjs` measures the permission menu, the model picker, the plus menu, a project
row's menu, a conversation row's menu and a confirm dialog in the running app at 1280 by 820 and 900 by
820 in both themes. The menu rules live in `menu.css`, the dialog rules in `dialog.css`; a menu family that
once had its own look (the conversation actions, the plugin actions, the computer workspace menu, the project
and workspace menus, selects, the composer's popovers) reads them.

- **The surface** has corners of 12 and 5 px of padding inside its 1 px edge, so a row starts 6 px in from the
  menu's edge. It is as wide as its content, at least 128 and at most 320. The model picker keeps its own
  width (340 px, 390 measured across its edge when it offers an engine choice) because it holds a search, provider tabs and the facts
  of a model, and the plugins popover keeps 384 because it holds switches and prose.
- **A row** is 28 high with one line (14/20) and 46 with a description under its title (title 14/20,
  description 13/18 muted). A description keeps its full wording and wraps
  inside the menu's width (at most 320, and never wider than the window less 16): a permission row
  is 46 high when its description fits one line and gains 18 for each further line. The project
  chooser's three actions (Start from scratch, Use an existing folder, Don't work in a project) are rows of
  28 with nothing between them, under a separator. A row has corners of 8, and its text starts 10 in; with a 16 px icon the label starts 38 in (10, the
  icon, 12). A group's caption is 12/16 at weight 500 in a 25 px block, muted. A separator is 1 px with 4
  above and 4 below, inset 10.
- **The highlight** (the pointer over a row, the keyboard's highlight, a row whose submenu is open) is 8
  percent of the text colour, `--menu-highlight`. The chosen row carries a 16 px check, 9 from the row's right
  edge and on the title's line, and the title keeps clear of it; there is no second fill on the chosen row.
- **The distance from the control** is 6 for every menu (`MENU_OFFSET` in `menu-metrics.ts`, read by every
  positioner), and while the menu is open the control that opened it carries the same 8 percent fill. A menu
  opened from the row under the input box still opens upward and stays inside the window; the first item is
  highlighted when the menu opens from the keyboard, and the keys and type-ahead are as they were. A
  context menu opens at the pointer, which is not a control, so it has no distance.
- **Not yet on these numbers:** the strip's own File, Edit, View and Window menus and the menu in the
  approval card keep their earlier sizes until the work that owns them lands.

A **dialog** has 16 px of padding and corners of 12. A confirm dialog is 400 wide: a title (15/22, weight
600), 8 below it the body (14/20, muted), 16 above the buttons, which are 28 high with corners of 8, 8 apart
and at the right. Behind it the window is covered, sidebar and header included, by black at 50 percent in
the dark theme and 40 in the light one (`--dialog-scrim`). The dialogs that are not confirmations (rename,
the folder's access, undo, the update dialog, a Pal's settings and customize, an attachment preview) keep
their own widths and take the same padding, corners, scrim and button height.

#### What you see when the agent works in the pane

The pane can show a tab before navigation finishes. The agent reports a page as open in the pane only after the browser confirms the requested page and its location. If a load fails or cannot be confirmed, the agent reports that outcome and leaves sign-in for a confirmed page.

- **A marked tab.** A tab Namzu opened carries a dot in place of the globe, and under the address bar a strip says "Namzu is using this tab" (`.browser-agent-bar`, `data-testid="agent-tab-bar"`). While a call is on the page the dot breathes and the strip adds "· working" (`BrowserTabView.working`, set by the relay around each call and kept for 600 ms after the last so a run of calls reads as one; reduced motion turns the breathing off).
- **The pane shows itself once.** The first time the agent opens a tab in a conversation the Browser pane is laid out beside the conversation, as the Files pane is for a page a turn wrote. Nothing is focused: a person typing in the message box keeps typing. Opening the conversation again with the tab already there does not reveal it again, and a pane the person closed stays closed for that conversation. In a window too narrow to hold the pane beside the conversation (it would cover it, and the sign-in card with it) the pane is not revealed; the card's Show the tab opens it.
- **Take over and Hand back.** The strip's button sends `{ kind: 'takeover' }` or `{ kind: 'handback' }` through the `browserPane` window call; main answers with the relay's `takeOver` / `handBack`, so the engine hears the `state` event. While the person has the tab the strip reads "You have control" and every call to it is refused with `human-in-control`. The relay suspends the driver’s request interception so links and browser history can load, clears any agent input suppression, and restores interception on Hand back. The driver stays in sync with document and frame changes so it can read the current page after Hand back. Popups opened while you have control belong to you. The pane’s address and site rules still apply. If the tab closes before a transfer can happen, the pane says the tab is unavailable. An empty tab says no page is open and prompts you to enter an address.
- **Counts.** The renderer's tab check (`MAX_BROWSER_TABS`, 8) counts only the person's tabs. The agent's tabs have their own cap of 4.
- **A sign-in in the pane.** When the handoff's `window` is `pane` the card reads "Sign in to <site> in the Browser pane, then choose Continue.", shows no terminal command and offers **Show the tab** as a quiet text action at the left of the card, with Stop and Continue together at the right on one row (the action drops away while the pane already shows Namzu's tab, and the pair only wraps to a second row when the card is too narrow for both), which selects the tab named by the handoff's optional `tabId` (the first of Namzu's tabs when none is named) and shows the pane. `window` accepts `visible`, `none` and `pane`.

Proof: `e2e/ux-agent-pane.test.mjs` (real app, the relay driving a fixture page on 127.0.0.1, both looks, three window widths, layout audit on each).

### Browser rows in Settings

Settings, Tools, has a **Built-in browser** heading right after the engine's **Browser** rows. The engine's
*Site permissions* (`browser.sites`) govern the browser Namzu drives, not this pane. The rows are the app's
own (`desktop-settings.json`), and each applies at once except where it says so:

| Row | Key | Default | Control | What main does |
| --- | --- | --- | --- | --- |
| *Auto-open files Namzu writes* | `autoOpenFiles` | on | switch | Nothing in main: the window reads it. On, a page or picture a turn writes opens in the Browser pane (`opensInBrowser`: `html`, `png`, `jpg`, `gif`, `webp`). Off, the file is still noted as seen, so turning the switch on later never opens old files, but nothing opens by itself. Documents (`.md`) have no auto-open path today, and a PDF has no preview kind, so neither is covered. |
| *Keep cookies* | `browserCookies` | *Per conversation* | drop-down | `BrowserPaneHost` reads it when a tab is made (`cookieScope`) and picks the partition (`partitionOf`): *Until you quit* is `namzu-browser-shared` (no `persist:`), *Across restarts* is `persist:namzu-browser`, *Per conversation* is one partition per conversation id, as before, and is the default so an upgrade changes nothing. A change applies to new tabs; the row says so. Leaving *Across restarts* clears the saved partition (`clearStorageData`), so its sign-ins do not come back later. A partition several conversations share judges a `file:` request by the work folder of the conversation whose tab asked (`webContentsId`), and a request from no known tab may load no file. |
| *Where Namzu browses* | `agentBrowser` | *In the built-in browser* | drop-down | *In the built-in browser* (`pane`) or *In its own window* (`window`). Read when a project's engine starts to decide whether to name the `namzu/browser-pane` capability, and at every request for a tab, so *In its own window* stops the next one. Applies to a conversation the next time its project opens; a browser Namzu is using now stays where it is. See [The agent's browser in the pane](#the-agents-browser-in-the-pane). |
| *Open links in built-in browser* | `openLinksInBrowser` | on | switch | On routes reply web links and preview cards to the Browser pane. Off routes them to the system browser. Ctrl-click, Cmd-click or middle-click reverses the choice for one click. The pane reuses matching tabs you opened. If it cannot take the link, the system browser opens it. |
| *Connected browsers* | none | | table, **Recheck** | Two lines. *Built-in browser* is ready when the window has a pane. *Browser Namzu uses* is the engine's answer to `namzu/browser/status` (a plain sentence from `browserStatus`: which browser, on Windows or this computer, with or without a window; the id, path and bridge stay in `namzu browser status`), read from the user file's `browser.enabled`, `browser.engine` and `browser.headless`, and launches nothing, like `namzu browser status`. States: ready, ready with a note, not available (with the reason), switched off, not installed. An engine without the method reads *Not known*. Recheck asks again. |

*Allowed sites for the built-in browser* is not a row. The pane has no per-site gate: an `http` or `https`
address is open to the whole web (`resolveAddress`), and the only address rule is the work-folder rule for
`file:`. A list would have to be enforced in `will-navigate`, `will-redirect` and the request filter, which
nothing does today, so a row that looked like a gate would not be one.

## Settings and the search overlay

Settings and the search overlay read their numbers from tokens in `theme.css` (`--settings-*`,
`--palette-*`); `e2e/ux-settings-measures.test.mjs` measures both in the running app (Settings at 1280 by 820,
the overlay at 1280 by 820, 900 by 820 and 700 by 1000, both themes). Every vertical position there is
measured against the element it sits next to, never as a window position.

- **The column.** A Settings section is one column no wider than 768 (`--settings-column-width`, the input
  box's column), centred in the main area with at least 32 px on each side (16 in a pane under 640). The title
  block stays under the 36 px header band. The search field is 28 high with corners of 8.
- **Section navigation.** Choosing a different section starts its content at the top. Choosing
  a Settings search result scrolls to the matching setting and focuses it.
- **Group headings** (**Namzu settings**, **Your projects**, **Data folders**, the search results' count) are
  15/22 at weight 600 with 40 above and 16 under. The first heading, or the first row when a section has no
  heading, sits 16 under the title block.
- **A row** has 12 above and below its content. A row with only a label and a control is 52 high (the
  control is 28); one with a single line of description is 68: the label is 14/20, then 4, then the description
  13/18 in the muted colour, and the copy block carries 1 px above and below its two lines
  (`--settings-row-copy-pad`). A 1 px hairline is drawn between rows, inside the row's top edge, so it takes
  no height and the first row of a group has none. Every control ends on the column's right edge and is
  centred on its row. Buttons, selects and text fields in a row are 28 high with corners of 8.
- **Every section follows those rules**, including the ones that bring their own markup. **Models** rows
  (a provider's name 14/20, 4 under it its status, 13/18 muted) are padded 12 with a hairline between them,
  and their buttons are 28 high, centred on the row and all drawn the same way: no provider row is lime, since
  a screen has one primary action at most. **Speech** shows its two cards (Voice and Voice input) as group
  headings (15/22, 40 apart) over rows: a download row is 68 high with its copy at the left and its 28 px
  button at the right edge, on the row's centre. **Updates** lists the programs Namzu works with as rows with
  their button centred, and the commands to copy stand 8 under the sentence that introduces them.
  `e2e/ux-settings-measures.test.mjs` measures all three.
- **The switch** is 36 by 20 with a 16 px knob 2 from its edge. On, it takes the text colour (a light track
  with a dark knob in the dark theme, the reverse in the light one); off, it is an outline with a muted knob on
  the left. A chosen radio (a dot) and a checked box (a tick) take the text colour as well. Lime is kept for the
  one primary action on a screen and for state marks. The on switch and the off outline stand at least 3 to 1
  against the page in both themes, and on and off differ by the knob's side, 16 px apart, not by colour alone.
- **The search overlay** (Ctrl+K) is `min(672px, 100vw - 32px)` wide and `min(584px, 70dvh)` high, centred
  across the window with its centre 18 below the window's centre, corners of 16. The input row is 33 high,
  18 under the top edge and 24 from each side, with no icon and no field chrome and a bare close glyph at the
  right. The list is inset 10; a row is 36 high with corners of 8, a 16 px icon 12 in and the title 40 in;
  only the highlighted row shows its right-hand hints (the project or a chord). A group's caption is 12/16
  and stands 8 above its first row. A footer 42 high under a full-width hairline lists the keys (move, open,
  close) in boxes 18 high with a 1 px edge, corners of 4 and 12 px text. Behind it is the dialog's scrim.

## The input box and the home screen

The input box, the row under it and the home screen sit on the same rhythm as the frame, so the box is where a person's hand expects it before and after the first message. `e2e/ux-composer-measures.test.mjs` measures all of it in the running app.

- **The empty box is one row, 44 px high** (`--frame-input-height`, read by every rule that sizes the box), with corners of 12 px (`--frame-input-radius`, through `--radius-composer`): padding 8 and a gap of 8 around the plus button (28), the text (which starts 44 from the box's left edge) and a 28 px slot 8 from the right edge. The box grows upward by one line (`--box-line`, 22 px) for each line of text: two lines make it 66 high, three 88 (44 + 2 x 22), and the text is a column of its own between the plus and the slot, with 3 px of air above and below. The plus stays pinned at the box's bottom-left corner and the right slot at its bottom-right corner, 8 px from each edge, so a long draft never moves them off the last line. An attachment or a notice sits in the same column above the text. The box grows with the text up to its present maximum, beyond which the text scrolls. While a question waits for the person the box stays one row.
- **The slot at the right holds one thing**: the voice control when the box is empty and voice input is set up, Send when there is something to send (text or an attachment), Stop while a reply runs (Send joins it once there is text to queue), and nothing otherwise. Send stays the one lime control on the screen: 28 by 28 with 8 px corners (`--box-send`, `--box-send-radius`). Stop is 28 by 28 with no fill and a 12 px square of 2 px corners in the text colour, which takes an 8 percent fill under the pointer: stopping is a normal action, so it is not red or round. When the Desktop opens a terminal for another engine instead of sending, its button stays where it was.
- **The row under the box** is 24 high and starts 8 below the box; its bottom is 8 above the bottom edge of the window. At rest the first control's content starts 10 inside the column's left edge and the last control's content ends 10 inside its right edge; its controls and menus are otherwise unchanged. No chevron is drawn in the row.
- **The column** (`--frame-column-width` 768 px) is as wide as `min(768px, 100% - 64px)` and centred in the main area, so the box keeps at least 32 px on each side; in a pane narrower than 560 px the side space is 16 (a container query on the conversation pane, `style.css`). The input box, its row and anything docked above the box (a notice, the approval card, a voice line) share it. The transcript's text sits in a column of its own, 16 px inside this one at full width ([The turn's numbers](#the-turns-numbers)).
- **The dock** is the box, its row and anything above them. It rests at the bottom of the conversation pane: 8 between a notice or the approval card and the box, 8 between the box and the row, 8 under the row. The home screen uses exactly the same place, so sending the first message does not move the box by a pixel (its rectangle is compared before and after in the test). The transcript and the toasts read the dock's real height (`--composer-height`), so a toast sits above the box on the home screen too.
- **The home screen** puts the heading (the display size, the project's name in the display face) and, 24 under it, the starters as one block, centred both ways in the free area above the box *as it is while the box is one line*. When the box grows (an attachment, a wrapped or longer draft) the block stays where it is, in every painted frame, until the box would touch it; then the starters go first, then the heading steps down from 28 to 20, then it is dropped; nothing is ever drawn over the dock. The free area gives up exactly the dock's growth at its bottom and the block is moved down by it (`--composer-dock`, written in the dock's own resize delivery; `composer.css`), and the thresholds are container queries on what is left. The home without a project (heading, two muted lines and the lime Add new project button) is centred in the main area the same way. Starters still fill the box and send nothing; once something is typed they step out of sight but keep their room.

Spacings here are 2, 4, 6, 8, 12, 16, 20, 24 or 32 px, except the frame value 10.

## The request for permission's numbers

The request for permission, the input box's growth, Send and Stop, the notice above the box and the home starters are laid out on measured numbers, each a token in `theme.css` (`--ask-*`, `--box-*`, `--notice-*`, `--start-*`) that every rule reads. `src/renderer/ask-tokens.test.ts` pins the values and the rules that read them; `e2e/ux-ask-measures.test.mjs` and `e2e/ux-composer-measures.test.mjs` measure them in the running app, each relative to a neighbour. The card stays docked above the box at the box's width, and every line on it is still a fact the kernel recorded, in the same words.

- **The card** has 16 px of padding (`--ask-pad`), a 1 px ring and 12 px corners. A **band** 48 high runs across its top with a faint fill (6 percent of the text colour) and 16 at the sides: the warning icon (16), the question at 14/20 weight 500 and, at the right, the counts, the "Only part of the file is shown" note, "1 of N" and the "..." menu, at 12/16.
- **The path row** is 10 under the band: 43 high, 8 px corners, the same faint fill, mono 13/20, its text 16 in. It holds the whole path, cut in the middle if it cannot fit; a command of one line is shown there; a command too long for the row is shown whole in the framed block instead (the row stays in place, unseen, so a wider card brings it back), so a command is on the card once.
- **The preview** is a framed block 16 under the row: a 1 px edge, 8 px corners, 6 of air above the first row and under the last, rows 20 high in mono 13/20. Line numbers end 28 in, the sign has its own column, the code starts 50 in. A changed row has a 6 px bar at its left (solid for an added row, hatched in 2 px stripes for a removed one) and a tint of 22 percent of the diff colour mixed into the page. Its maximum height and scrolling are unchanged.
- **The footer** is 24 under the last of them. Its fact line stays at the left; the buttons are at the right, 16 apart and 16 from the card's right and bottom edges: 28 high, 8 px corners, 13 px at weight 500. Reject is a quiet fill (16 percent of the text colour) in the normal text colour. The lasting yes is a split control: its label, a 1 px divider 14 tall and a 28 px square chevron part that opens its menu. Accept is the lime button. The bound keys are chips on the buttons (18 high, a 1 px outline, 4 px corners, 12 px, 8 after the label).
- **The question card** is the same card: padding, band, ring, corners and button sizes are the `--ask-*` tokens above. Choice rows are at least 36 high with 10 between the number badge (20 by 20, 4 px corners) and the text, the label at 14/20 weight 500, the description at 12/16 in the muted colour, 4 between rows; "Other" opens a box 56 high at least (140 at most) 8 under the rows; the footer is 16 under the last of them with Skip and Send/Next at the right. It has no accent fill: a chosen row is a stronger ring and a check.
- **A notice docked above the box** (the voice line's message) is a card 48 high at least, 8 above the box, its text 44 in from the left edge and its dismiss button 28 by 28, 10 from the right edge.

## The turn's numbers

The transcript is laid out on measured numbers, each a `--turn-*` token in `theme.css` that every rule reads (`src/renderer/turn-tokens.test.ts` pins the values and the rules that read them; `e2e/ux-turn-measures.test.mjs` measures them in the running app, each one relative to a neighbour, never to the top of the window). The rules are in `style.css`, `transcript-rhythm.css`, `transcript-motion.css`, `plan-row.css` and `turn-result-line.css`.

- **The text column** holds the messages, the rows of steps, the plan, the working row and the result line. It is `min(736px, pane - 2 x gutter)` wide, where the gutter is 58 px when the pane is 600 px or wider and 42 px below that, centred on the same axis as the input box (a container query on the conversation pane). At full width the text sits 16 px inside the box's edges; beside an open side panel both narrow by their own rule. The box and what is docked above it keep `min(768px, 100% - 64px)`. The transcript starts 32 px down (`--turn-top`).
- **The person's message** is a bubble with 10 px corners, 12 px above and below and 16 px at the sides, at most 80 percent of the column, its right edge on the column's right edge. From its bottom edge to the top of the first row under it (the folded row, the plan box, the working row or the reply) is 34 px. Its hover row (the clock) takes no height: it is drawn inside those 34, so showing it moves nothing.
- **The reply** is 15/22 text with paragraphs 12 px apart. A bulleted item has a 5 by 5 square in the muted colour 13 px in from the column's edge, its text starts 37 px in and items are 4 px apart (a numbered list draws its numbers, in the muted colour, starting on that same 13 px x with its text at 37 px, and a list inside an item starts under that item's text one item gap, 4 px, below its last line). Inline code is a chip 17 px high in the mono face at 13 px with 4 px corners and 4 px at each side. The row reserved under a reply for its hover actions is unchanged.
- **The folded row** is one sentence at 15/22 in the muted colour in a row 28 px high. Its chevron stands after the text, 7 px after the last letter, a thin glyph 6 px wide and 8 px high that points right when closed and down when open. A paragraph is 14 px above a folded row and 12 px below it; the row's first place, under the person's message or the plan box, takes that part's own gap instead.
- **The open block** starts 8 px under the row. It is one box with a 1 px edge (6 percent of the text colour) and 8 px corners; each step is a row 35 px high with a 1 px line between rows, its text 12 px in: the verb in the muted colour, what it acted on in the text colour (counts keep their own colours). The next paragraph is 20 px below the block.
- **The working row** is 28 px high at 15/22 in one muted tone for the label, the time and the chevron (the label's moving shine stays). Its mark is 14 by 14 with four 4 px square dots in two rows of two, lit in turn, in the muted colour and never the accent; reduced motion holds them still. It sits 34 px under the person's message, or 20 px under the plan box.
- **The plan** while the turn runs is one box in the flow under the person's message, outside the fold: a 1 px edge, 12 px corners, 16 px of padding and the page's own fill. Rows are on a 28 px pitch at 14/20 with a 16 by 16 mark and 8 px to the text. When the answer lands it folds into the work block (see [Planning tasks](#planning-tasks)).
- **The result line** keeps its place and its 32 px height; its counts are 13 px and its parts are 8 px apart.
- **Jump to latest** is a 36 px circle centred on the column, 20 px above the top of the dock.

Spacings here are 2, 4, 6, 8, 12, 16, 20, 24 or 32 px, except the numbers above.

## Sidebar, tabs and the command palette

**Sidebar.** The **Projects** heading carries the one **Add new project** button (a menu: *Start from
scratch* or *Use an existing folder*); the workspace menu no longer repeats it and an empty sidebar says
"Use + to add a project." instead of offering a second button. A project row has a **…** button (also the
right-click menu) with **Open folder**, **Archived conversations** and, last, **Remove project…**; there is
no one-click ×, so nothing starts a removal by a stray click. Each conversation is listed once: it sits
under its project, and **Recents** holds only the conversations a project's list is not showing (a
collapsed project, or the ones behind *Show more*), each with its project's name beside the title; Recents
is hidden when nothing is left for it. Opening a conversation from Recents does not expand its project.
**Folding the sections.** **Projects** has a foldable heading, and **Pals** has one only when there are more
than three Pals. Up to three Pals there is no heading, group or chevron: the Pal rows and the
"Create your first Pal" / "New Pal" row sit directly under **New conversation**, and so do the loading
placeholder and the "Couldn’t load your Pals." message with Retry. From the fourth Pal on, the rows sit under a
foldable **Pals** group. **Recents** keeps a plain heading and never folds. A foldable heading is a button: a
small chevron shows while the pointer or keyboard focus is on it and stays visible while the section is
folded (the Pals group always shows it). Enter and Space toggle it, and the **+** beside Projects is its own
button that opens the Add new project menu without folding anything. The body is hidden, not removed, so
folding never closes a tab or changes the open conversation. A folded heading shows a small dot with a
tooltip when something inside needs the person: "1 Pal has a new message" (the open Pal does not count), or
"A conversation is waiting for you" / "A conversation is running" (a conversation waiting on an approval
counts first). Main keeps which sections are folded, so a restart brings them back: the renderer reads
`sidebarCollapsed()` at startup and tells main with `setSidebarSectionCollapsed(id, collapsed)` (`pals` or
`projects`); main stores them as `collapsedSections` in `desktop-conversations.json`. A missing or invalid
value, an unknown name, or the `recents` value an earlier build saved reads as open without costing the rest
of the file, and a saved `pals` only applies while the group exists (more than three Pals).
`e2e/sidebar-sections.test.mjs` checks 0, 1 and 3 Pals have no heading, four make a group that folds, shows
the dot for a Pal message while folded and stays folded after a restart, Projects folds from the keyboard
with its + separate, and Recents has no toggle.
**Recents filters and selection.** The control beside the archive button cycles through **All**,
**Needs you**, and **Running**. Needs you shows approvals, questions, running conversations, errors
and unread replies in that order. Running shows the rows with a running mark. Both filters look
across projects, including folded projects, and show every match. Click the attention dot on the folded
Projects heading to go straight to Needs you. The app remembers the filter with the sidebar folds.
If the saved filter is unknown, Recents opens in All.

Ctrl-click or Cmd-click a conversation to start selecting, or press Ctrl+Space on a focused row.
Shift-click extends the selection between visible rows, starting from the open conversation when
there is no selection yet. Use the checkboxes to adjust it and press
Escape to leave selection mode. The footer offers Pin or Unpin and Archive, or Restore in the archived
view. Each conversation keeps its usual action checks. The app reports skipped items in the batch
notice, and one Undo brings back the conversations archived by the batch.

**Status mark, unread and days.** A conversation row shows one status mark in the slot where its age is,
and the mark is derived from facts the app holds, never from what the model wrote. From the one that needs the
person most: a request waiting for an answer (the shield for an approval; a question mark for a question the model
put to the person), a running turn (the spinner), a turn that ended in an error (the red dot), a finished turn nobody
has looked at yet (**unread**: an 8px accent dot, and the title in a firmer weight), and otherwise the age.
Each has words, not colour alone: the mark's accessible name is "Approval needed", "Question waiting", "Running",
"Needs attention" or "New reply", the row's status line (`aria-describedby`) repeats it, and `data-status` on the row
carries the kind. The pure rule is `conversationGlyph` in `src/shared/conversation-status.ts`.
*Unread* means a turn ended while no window showed that conversation, and it clears once, when a window shows it.
Main is the only owner: it sees the turn end (the projection goes from running to not running), asks which
conversations are in front (the active tab of every pane of every window that is shown and not minimized,
`viewedTabs` in `src/main/viewed-conversations.ts`), and keeps the set (`ConversationUnread`). Every window shows
what main holds, so two windows never disagree and none clears it for the other. Main announces each change with
`{ kind: 'unread', ids, sequence }`, the whole set, and answers `conversationUnread()` with the same shape; an invoke
reply can arrive before an event main sent earlier, so a window keeps whichever answer has the higher `sequence`
(`ConversationUnreadStore`). A marker is read when a tab comes to the front (the layout changed) or a window is shown
or restored; opening the conversation again later sets and clears nothing. The row menu has **Mark as unread** and
**Mark as read** (`setConversationUnread(id, unread)`); a conversation with no reply yet is not offered **Mark as unread** (a marker already set can always be cleared). Whether it has a reply is main's fact, `replied` on the conversation's entry in the list: the host reports it from the log (so it holds across a restart), main sets it when a turn ends with a reply and announces it to every window with `conversation-updated`, and a fork inherits it. A window reads `replied` for a conversation it has not loaded and its own thread for one it has. For such an unloaded row **Fork**, **Copy > Conversation as Markdown** and **Copy > Last reply** say "Open the conversation first." until the window holds the conversation. **New side chat** is available in the conversation in front; main holds at most 1024 markers and drops the oldest rather than fail a turn that ends; archiving a conversation or removing its project forgets its marker, saves and announces that; marking the conversation that is in front keeps the marker
until it is looked at again. Pal conversations keep their own "New message" dot. Main keeps the set in
`unread-conversations.json`, a file of its own (`desktop-conversations.json` refuses a key it does not know, which
would cost an older app its drafts), so a restart brings it back, and a marker whose tab is in front at launch is read. A collapsed Projects heading's dot also names "A conversation has a new reply" after waiting and
running.
**Recents by day.** The Recents list has small headings. Pinned conversations come first under **Pinned**, whatever
day they were last touched; the rest sit under **Today**, **Yesterday**, a short date for each of the five days
before that, and **Older**; an empty group has no heading. The day boundaries are local midnights built from the
calendar date, never 24 hours earlier, so a 23 or 25 hour day (a clock change) still starts at midnight
(`groupByDay`, tested with an injected clock in `America/New_York` across both changes), and the list draws again
when the local day changes. Project lists are not grouped.
`e2e/ux-sidebar-unread.test.mjs` runs two real windows on one app: a turn finishes in a conversation neither window
shows and both show the unread mark, main's `sequence` and both windows' `unread` events say one set and one clear,
showing the conversation reads it in both, leaving and returning changes nothing, and the menu marks unread and read
again; it also checks the Pinned and day headings, the approval mark and the sidebar at 1280, 1000, 900 and 640px.
Clicking a project row reuses the project's untouched "New conversation" (also after a restart) instead of
adding another empty tab. **Archived conversations** are a view of the Recents section, not a dialog. The Recents heading
carries one quiet icon button at its right edge, on the same right edge as the Projects **+**
(`e2e/ux-sidebar-archive-toggle.test.mjs` measures it to 1px). Its tooltip reads "Show archived
conversations"; pressing it changes the heading to **Archived** (a short slide, none under reduced motion)
and the list to the archived conversations of every project, newest first, each drawn like a Recents row
with its project's name. The button stays pressed, with the tooltip "Back to recents". An archived row is not a link
(the app cannot open an archived conversation without bringing it back): **Restore**, a quiet icon with a tooltip where
the pin and archive icons sit on a Recents row, returns a conversation to Recents and its project. **Show more**
adds the next page. The **Delete** icon beside Restore opens a confirmation. Deletion is permanent and leaves project
files and worktrees untouched. While the list loads there are placeholder rows; a read
that fails is one plain sentence with a retry icon; with nothing archived the list says "Nothing is
archived."; the notes ("Nothing is archived.", "No recent conversations.", a failed read) start where the row titles
start; a project that cannot be read says so and does not hide the others. The project menu's "Archived conversations" switches the view and moves
focus to the list, as the palette entry and the details menu do. The section shows whenever
there are conversations to filter or restore (with only archived ones, the Recents view says "No recent
conversations."), and always while the archived view is on. Each project's archive is read once, as that project
connects and is trusted (main refuses the archive of a folder that is still connecting or not trusted), so the button
knows whether to appear; a project that drops or stops being trusted is read again when it can answer once more, and every project
is read again each time the view is switched on. The remembered archived count is replaced only by a read that
covered every project that can be read (a connected folder that is not trusted is left out; one still connecting is waited for); a partial read is shown but never saved. The view lasts
for the window and starts as Recents on the next launch. The palette entry **Archived conversations** and the
entry in the conversation details menu and the project menu switch to the archived view (opening the sidebar
first when it is hidden or a drawer) and move focus to the list; the palette entry again goes back. Row titles are cut at a
word with `…` (34 characters in a row; a tab measures the room it has and keeps whole words, dropping
a terminal's ` · project` suffix before the part that tells tabs apart), and the full title is the tooltip.
The row and its hover card write the age the same way: "just now", "5 min ago", "2 h ago", "Yesterday", "3 d ago".
The hover card under a row says which engine answers, where it runs ("This computer" or "A Pal's
computer", in words beside the glyph), the last message when this window has it,
the project and the branch; it opens below the row, inside the sidebar, so it never covers the
conversation. The close, pin, archive and menu buttons at the end of a row are centred on the row
(`e2e/ux-sidebar-tabs-terminals.test.mjs` measures them at 100, 125 and 150% zoom, dark and light).
On hover the glyph replaces the row's status mark, so it is drawn on the mark's own centre: the 28px button ends on
the row's edge (centre 14px in) and each mark in the row's state slot is centred on that line (the 8px terminal
dot, the 4px error dot, the 14px approval shield and the 12px spinner each get the margin that puts them there).
The title's letters are in line with both: the title box is trimmed to the x-height line and the baseline
(`text-box: trim-both ex alphabetic`, with equal padding so descenders stay inside the clip), because Segoe UI
sets its x-height band about 1.75px below the middle of an 18px line box, which made a glyph centred on the row
read as sitting high. The row's button is a block, so its `<li>` is exactly its height (as an inline-block it sat on
the text baseline and the `<li>` grew by the line's strut, 0.875px once the title was trimmed, which moved the
glyphs, centred on the `<li>`, off the button's middle). `e2e/sidebar-row-geometry.test.mjs` hovers each row kind
(conversation, running and ended terminal), dark and light, and asserts that the `<li>` is its button's height,
that the glyph's drawn paths are within 0.5px of the row's middle,
that the status dot has the same centre across and down, and that the title's x-height band (from the font's
metrics) is within a pixel.

The hover buttons own the row's right edge, `--thread-actions-w` wide (one 28px button per action, `data-action-count`
on the row says how many). Nothing else is drawn under them: on hover the Recents row's project name
(`.conversation-row-project`), the state slot and the pin mark are hidden (hidden, not removed, so the title keeps
its place), and the whole row's content has a fade mask that ends 4px before the first button, measured from the
row's edge, so it is right for one button or two and for any width of project name. Each button's tooltip opens to
the right of the buttons' group, off the row, because above or below it sat on the neighbouring rows' titles and
buttons. `e2e/sidebar-row-geometry.test.mjs` hovers every project row and every Recents row, dark and light, and
asserts that no button shares pixels with the title's visible text (where its mask ends), the project name or
the state slot, that the buttons are evenly spaced and end on the row's edge, and that no tooltip covers a control.

**Archiving.** The menu entry reads **Archive** (no ellipsis: it acts at once). The toast says
"Conversation archived. Find it with the archive button next to Recents." and stays 20 seconds with
**Undo**; the Undo works at once, without opening the archived list first, and archiving
another conversation while it shows turns it into "*N* conversations archived" with one Undo for all.
Undo and Restore bring back unsent text, draft message settings and file attachments when you reopen the
conversation, including after restarting Desktop. Removing a project or permanently removing its conversation
also removes its archived draft. The [idle sweep](session-storage.md#archiving-idle-conversations) skips
pinned conversations, conversations open in any window's tabs, and conversations with unsent text or attachments.

**Folder trust.** The folder's path is shown with `~` for home and a middle ellipsis, the full path as the
tooltip. **Details** lists what the folder can run under short headings (Commands that run by themselves,
Tools it can start, Sandbox …) with labelled fields ("Enabled: off"), not raw keys. Picking a folder that
is already a trusted project opens it and says so ("“*name*” is already in your projects, so it was
opened."), with no second trust prompt.

**Tab strip.** The strip never scrolls and never leaves an empty band in front of the first tab: tabs
share the width and shrink to 136 px, and only then does a tab leave the strip (hidden whole, so none shows
half a letter or an empty slice). The tab in front always stays, the tabs that stay are contiguous from the
start of the strip, and any spare width, always less than one minimum tab, sits after the last one,
before the overflow control. The fit is worked out again after every render and whenever the pane is
resized (sidebar or panel opened or closed, window resized, tabs opened, closed or switched), each
pane for its own strip. A **Show all tabs** button lists every tab with a
check on the one in front, and says how many are out of sight (a small number beside the
chevron, "Show all tabs (3 hidden)" for a screen reader). The divider before the first tab in view
is dropped so none hangs at the strip's edge (`e2e/tab-strip-fill.test.mjs`, 900, 1180 and 1440 px,
sidebar and panel open and closed, front tab first, middle and last). A Pal has one tab: opening its newest conversation (**Open
*name*** under a message sent to it, or its row in the sidebar) replaces an older tab of the same
Pal instead of adding a second one beside it, unless that older tab holds an unsent draft or
attachments (or cannot be read), in which case it stays open so nothing the person wrote is lost. A caret beside **+** ("More ways to add a tab") opens the same menu as the
right-click on **+**. The menu of a terminal tab also offers **New terminal to the right** and **New
terminal below**. When a split needs more room than the pane has, the docked sidebar closes first
(remembered, like the toggle) and, if even that is not enough, **to the right** opens the new pane below instead (the window
says it is too small to split only when neither fits; the pane being split is judged as it is drawn, stacked or not, in the window and in the main process alike, so a refusal never reads as a changed workspace); the page never scrolls sideways. Below 768 px the sidebar is a drawer, so closing it
never counts as room. A split made while a terminal is in front leaves that terminal in front.

**Keyboard.** Ctrl+W closes the tab in front (⌘+W on a Mac), Ctrl+Tab and Ctrl+Shift+Tab (or Ctrl+PageDown
and Ctrl+PageUp) go to the next and previous tab, wrapping; Ctrl+1 to Ctrl+8 pick a tab by position and
Ctrl+9 the last one (⌘ on a Mac); Ctrl+Shift+PageUp and Ctrl+Shift+PageDown move the tab left and right;
Ctrl+Shift+backslash opens a terminal to the right. Inside a terminal these chords leave for the window,
Ctrl+W included (it closes the terminal tab instead of deleting a word; Ctrl+F4 does too); Ctrl+C, Ctrl+D and every
other chord stay the program's. Ctrl+, opens Settings from a terminal too. The File menu lists **Close tab**,
**Next tab** and **Previous tab** with their active shortcuts. The window handles key
presses, including when a terminal hands one on.

**Command palette** (Ctrl+K). The box reads "Search conversations and actions"; the groups are **Recent**
(the five newest conversations), **Conversations**, **Actions**, **Tabs** and **Projects**, and nothing is
listed twice: a conversation never written in (a new draft) is not a conversation. Actions: new
conversation and terminal, the four split entries, **Find in terminal** (while a terminal is in front),
rename, pin and archive the conversation in front, **Archived conversations** (switches the sidebar's
Recents to the archive, and back), **Settings**, **Add
project: start from scratch** and **Add project: use an existing folder**; Tabs: close, next, previous,
move left and right. A chord shows as one keycap, written as the menus write it (Ctrl+Shift+backtick). Closing
the palette puts focus back where it was, or in the composer.

**Search.** Every search box folds text the same way, whatever the system language is: the text is
decomposed, accents are dropped, the dotless `ı` counts as `i`, and then it is lower-cased, so `I`, `ı`,
`İ` and `i` match each other (`IŞIK`, `isik` and `ışık` find both "Işık raporu" and "ışık ölçümü"), and a
Turkish Windows does not turn `SETTINGS` into something that matches nothing. This covers the palette,
Settings search, the project picker, the plugin list and the model picker (`renderer/text-fold.ts`).

**Scroll.** A conversation's scroll position is saved with its view when the reader stops scrolling and
when the window closes, so it reopens where it was left after a restart.

## Terminal tabs

A terminal is a tab beside the conversations. It runs on this machine, in the project folder, as
you, so it needs a trusted folder like the agent's own tools do. The processes belong to the
project's CLI host (see [Host terminals](#host-terminals)); the window is a view of them.

**Opening one.** The terminal button beside the tab strip's **+** ("New terminal tab"), the command
palette's **New terminal**, and Ctrl+Shift with the backtick key (⌘+Shift on a Mac) open a shell. The tab joins the pane
that has focus and shares its strip with the conversations, in the order you put it: it drags,
splits (**Move to right pane**, **Split down**) and moves to a new window like a conversation tab,
and the sidebar lists it under its project with a terminal mark. Two shells of one project are told apart by the shell, a number and the folder (`sh · app`, `sh 2 · app`). The pane has no header of its own: the terminal fills it, the tab (strip and sidebar row) carries the title and status, closing is the tab's close, and the region is still named `<title> terminal` for assistive technology. A click on the pane's dead space hands the keyboard back to the program. The terminal on screen is made once
per tab and kept while the tab is in the window, so switching to a conversation and back costs
nothing and keeps the scrollback; reloading the window rebuilds the screen from the host's snapshot.

**The shell.** Linux and macOS open `$SHELL`. On Windows **Settings ▸ General ▸ Default terminal
shell** chooses `Automatic`, `PowerShell 7`, `Windows PowerShell`, `Command Prompt` or `WSL` (only
what is installed is offered; a missing choice falls back to `Automatic`). `Automatic` is PowerShell 7
when `pwsh.exe` is found and otherwise Command Prompt switched to UTF-8 (`cmd.exe /d /k chcp 65001>nul`),
never Windows PowerShell 5.1, which silently drops a typed `İ`. **Restore terminal tabs** (default
on) decides whether tabs return after a restart; while it is off no screen is kept at all: nothing is
written to `terminal-tabs.json`, and turning it off removes what an earlier run left there, because a
saved screen can hold what a program printed or what was typed into it, a token included. A program's
environment is the app's own: variables you exported, API keys included, reach a terminal as they do in
any shell, and the Namzu engine tab also carries `ELECTRON_RUN_AS_NODE=1` into its descendants, so an
Electron program started from that terminal's tools behaves as plain Node.

**The view** is `@xterm/xterm` with the fit, WebGL (the DOM renderer takes over when the context is
lost), Unicode 11, search and web-link add-ons, drawn from the app's own tokens in both themes (the
background and text are the app's, the sixteen colours differ per theme). Links open through the same
`openExternal` allowlist as every other link, including the links a program draws with the
hyperlink escape (OSC 8), which never raise the emulator's own confirm-and-open; the address shows as
the tooltip while the pointer is over a link. Pasted text has its control characters removed (escape
and the 8-bit controls, so it cannot close a bracketed paste and continue as typed commands), and
several lines pasted into a program that did not ask for bracketing ask first, in a note inside the pane that is announced and has **Paste** and **Cancel** (no native box). Text is drawn at a minimum
contrast of 4.5:1, selected text has its own opaque colours, and an ended session hides its cursor. Almost every key belongs to the program, including
`Ctrl+K`, `Ctrl+N` and `Escape`, which the rest of the app uses elsewhere: the pane stops them at its
edge. The exceptions are `Ctrl+C` (the interrupt, unless text is selected, then a copy; `Ctrl+Shift+C`
always copies), `Ctrl+V` and `Ctrl+Shift+V` (paste, bracketed when the program asks), `Ctrl+F` (a small find overlay inside the terminal, announced when it opens; `Escape` closes it), the new-terminal chord (Ctrl+Shift+backtick) and the window's own chords: Ctrl+, for Settings and the tab chords above; on a Mac the same chords use `⌘`. The terminal follows the pane's
size: the view fits itself, tells the host, and the program and the host's own screen resize together.
Only one view types into a terminal; a second window that opens the same tab watches and offers
**Take over**; when a window reloads, navigates or closes, its views are released so the new page
holds the keyboard at once. A terminal never outlives the trust of its folder: when the folder's
automatic settings change (or trust is withdrawn), the project's terminals are ended, and opening one
repeats the changed-settings check first, for a shell as well as an engine tab.

**Restart.** A running program does not survive the app closing. On quit each terminal's last screen
is read from its host and saved with the tab in `terminal-tabs.json` (a serialized screen over
512 KiB is dropped, and the file is written a few seconds after output goes quiet and at least every 12
seconds while a program never does); on the
next start the tab returns in the layout as an **ended** terminal showing that screen, with a line that
says why it is quiet and **Close terminal**. An ended terminal says "This terminal has ended." (with the code when it was not 0), or "The terminal was stopped." when it was killed; its strip and sidebar dot is named "Ended" (tooltip and accessible name), and the tab menu says **Close terminal**. A layout tab with nothing saved behind it is removed. Closing
a tab, or removing its project, ends the whole process tree.

### Desktop | CLI

The composer's engine popup has a two-way switch beside the engine chip. **Desktop** is the
conversation in this window, unchanged. **CLI** turns Send into **Open &lt;engine&gt; in a terminal**:
it opens a terminal tab titled *engine · project* that runs that engine's own command line in the
project folder with the composer's choices, and starts no conversation here. The switch is offered in
a trusted project for an engine conversation that has not started (a started one keeps its engine);
the choice is remembered per window.

The popup's header never overlaps itself. The back link, the title (**Choose a model**), the engine
chip (the NAMZU wordmark for Namzu), the switch and the search button keep their size; when they do not
fit one line, the chip, switch and search drop to a line of their own under the title, and a title that
is still too long is cut with an ellipsis. `e2e/model-header.test.mjs` measures every part's box in both
themes at window widths 900 to 1440 and 100, 125 and 150% zoom and fails on any overlap.

Every composer popup (model, effort, engine, permission, attach, project chooser, and the model
control inside a Pal's plus popup) stays inside the window. `PopoverPopup` gives every popover an
8px collision padding, a flip to the other side when its own side is full, a slide along the edge
instead of past it, and a width of at most the space left and the window minus 1rem. A popup that is open while the window is resized or zoomed is placed again two frames after each change, because the window can report a change before the page has laid out for it and the popup would otherwise stay at the old size's place.
`e2e/composer-popups.test.mjs` opens each popup on the landing composer, in a conversation and in a
Pal, at window widths 900, 1100 and 1440 and 100, 125 and 150% zoom in both themes, waits until the
popup's content has loaded and its box has held still for 20 frames, and measures the popup and its
positioner against the viewport. A popup left open while the window shrinks and zooms is measured
too. Its screenshots use Electron's own capture, because Playwright's crops a zoomed page to its
unzoomed width.

| Engine | Program and arguments |
| --- | --- |
| Namzu | the bundled CLI as the terminal's program (`process.execPath` with `ELECTRON_RUN_AS_NODE=1`, the Desktop runtime's Node flags, then the entry): `--provider <id> --model <id> --effort <level> --permission-mode <mode>` (the CLI's own words: `bypass` for Full access, `auto` for Auto). The [launch flags](launch-flags.md) apply to that session only and never write `preferences.json`. The composer's text goes after `--` as one argument (never re-parsed by a shell): the session sends it once, as a plain prompt, when its composer is ready, and shows it as the first user message |
| Codex CLI | `codex -m <model> -c model_reasoning_effort=<level>` and the approval and sandbox flags below, then `-- <message>` |
| Second engine | its own program `--model <id> --effort <level> --permission-mode <mode>`, then `-- <message>` |

An effort the engine does not offer is left out and named in a notice (`Codex CLI started without
the max effort.`); a model that was only the engine's default is left to the engine. The composer's
text is every engine's first message, and is cleared from the composer only after the tab opened and the message was passed. On Windows, text Command Prompt would read as syntax (`& | < > ^ % " !`, a backtick or a line break) or a line over 8000 characters is not passed: the engine still opens, the text stays in the composer, and a notice says so in one line. Plain words, `. , ? ' : ( )` and Turkish letters pass.

| Desktop mode | Codex CLI | Second engine |
| --- | --- | --- |
| Ask first | `-a on-request -s read-only` | `--permission-mode default` |
| Edit automatically | `-a on-request -s workspace-write` | `--permission-mode acceptEdits` |
| Full access | `-a on-request -s danger-full-access` | `--permission-mode bypassPermissions` |
| Preapproved only, Plan only | `-a never -s read-only` | `dontAsk`, `plan` |

Codex's `-a` flag accepts only `on-request` and `never`, and the installed Codex (0.161) refuses to
start with `-c approval_policy=untrusted` (`approval_policy = "untrusted" is no longer supported`), so
the two stricter modes ask on request under a sandbox that cannot write, or writes only in the workspace.

**Windows.** An engine installed as a native `.exe` is the terminal's program. An npm `.cmd` shim, and
the bundled CLI (Electron's executable prints nothing when it is the program itself), run as
`cmd.exe /d /c call <program> <arguments>`; `call` keeps Command Prompt from stripping the quotes of a
program path that holds a space. Command Prompt is started by its absolute path (`%ComSpec%`, else
`System32\cmd.exe`), never by name, because a bare name is searched for in the project folder first; for
the same reason the Namzu terminal is not offered on Windows without the bundled CLI, since a bare
`namzu` could be a file planted in the folder. Command Prompt reads `& | < > ^ % ! \``, a quote and a line
break in that line, and ends the line at 8,191 characters, so a launch holding one of them is refused, and
a message holding one of them, or one that would take the line past 8,000 characters, is left in the
composer instead. A provider or model that begins with a dash or holds a control character is refused
before anything is built.
`codex` and `claude` are found on `PATH`, `~/.local/bin` and `%APPDATA%\npm`.

### The composer, its popups and approval cards

**The box and the row under it.** The box is one quiet field, 16 px corners with the same fill and ring as before. It holds
the text, the attach **+** at the bottom left and Send at the bottom right (with its working states: Stop, and the queue
button beside it while a reply runs). Send is the only filled control, in the one lime the other primary actions use;
its dimmed look with an empty box is the disabled state of that same lime. The **microphone is not drawn until voice
input is set up** (**Settings ▸ Speech ▸ Voice input**, found by searching "microphone"); once it is, or while a voice
session is listening, the button is back, beside Send inside the box.

Under the box, outside it, as wide as it and about 6 px below, is **one row of the conversation's settings**
(`data-composer-row`): small quiet buttons, 13 px words, 28 px tall, no fill and no border at rest and the soft hover
fill. At the left: on the home screen "*project* · This computer" (it opens one menu: the project list, with search,
start from scratch, an existing folder, no project, and under it the computer the work runs on; there is one computer
to choose, so it is shown as the one checked choice), then the **permission mode** ("Ask first" and the others, the same
menu), then the background-tasks button and the pull request chip when they have something to say. At the right: the
**model** (with the effort as before, the same popup) and the **context read-out**, a pie with the share and the cost
("14% · $0.06", hover for the token counts; amber at 75% and red at 90%). Chevrons are not drawn at rest but their room is
kept, so nothing in the row moves when the pointer arrives; Full access keeps its warning mark and colour. After the
first message the project line fades out and the mode keeps its place. While an approval waits, the row stays under the
box; the model is left out then (it cannot change during a reply) and the permission mode and the read-out stay.

When the row is too narrow, the percentage text goes first (below 520 px of row), then the model's name is cut with an
ellipsis, then the row wraps to two lines (below 360 px); a long project name is cut with an ellipsis while the computer
stays readable. The permission mode is never hidden or cut. Popups open upward from their button and stay inside the window.
Nothing is hidden until hover: every control of the row is drawn at rest, so a keyboard user reaches them in order (the mode,
the model, the read-out, each with a focus ring) and a touch user sees them all. No chevron is drawn in the row, so nothing that only appears under the pointer keeps room at rest. The context ring is gone from the top bar;
the Pal composer keeps its own ring beside Send. The three starters are rows of 320 by 40 (`--start-*`), 12 apart, 12 px corners and a 1 px edge (8 percent of the text colour), no fill at rest and an 8 percent fill under the pointer, a 16 px icon 12 in and the label 8 after it at 14/20; the group is centred, 24 under the heading, and in a short window it goes before the heading steps down (the free area must be 236 px for it). A click puts the idea in the box and
focuses it, and never sends.

**The model popup** opens on the model list on every engine: 40 px rows, the model's name and a 12 px muted second
line with its context window and what a million tokens cost ("128k window · Free", "200k window · $3 in · $15 out
per 1M"). Those come from what the model's source published in its list (`contextWindow`, `inputPrice` and
`outputPrice` on a catalogue row, carried by `namzu/providers/models` and stored with the list); a value the source
did not publish is left out, a model carried with placeholder limits shows no window, and a row with nothing known has
no second line (its own note, if it has one, stays). Engines that list only names show none.
Under the list are the reasoning-effort slider (only where the model offers a choice, and only while the list on screen is the model in use's provider: beside another provider's models it is left out, since it would read as theirs; its fill is a neutral tone, lime stays on Send) and one **More** row, worded
from what it holds ("More: provider, engine, Desktop or CLI"), which is not drawn when there is nothing behind it.
The slider and its endpoint labels align with the Reasoning effort and Hypermode rows on both sides, including in narrow windows.
**More** holds the engine (its chip opens the engine list, with updates noted there), the **Desktop | CLI** switch
and its caption, and "Show models from" (the provider filter, drawn only when there are two or more providers;
choosing one returns to the list of that provider). Arrow keys move, Enter chooses, Escape inside More goes back one step to the list (focus returns to the **More** row) and Escape on the list closes the popup (focus returns to the model control), **/** or the search
icon filters a long list (as before: more than seven models or more than one provider). The popup shares one width,
388 px with engines (less than the window minus 16 px in a narrow window), its right edge stays on the trigger, and the
frame draws no scrollbar of its own. `e2e/composer-popups.test.mjs` measures every step (list, older models, More,
engine) on the Namzu and Codex engines at four window sizes in both themes; `e2e/ux-composer-chin.test.mjs` covers the
row's words, the project line, the starters and the list, and `e2e/ux-composer-row.test.mjs` the row's place, look,
popups, narrow behaviour and the approval card's shape.

**The approval card and the turn in flight.** One card (12 px corners, a 1 px ring, the panel fill, no shadow) sits
directly above the box with about 8 px between them: no surface is drawn behind both, there is no outer "Waiting for your
decision" box and no line of key hints. Inside it ([The request for permission's numbers](#the-request-for-permissions-numbers)) a band across the top holds the question, the path has a row of its own, and the preview of the change is a framed block with the darker code fill. While the card waits, the box under it is the ordinary box, one row
tall, with the waiting text and Stop, and the row of settings stays under it, the model included (disabled while the reply is held, as during any reply). The card states what the request itself carries
and nothing the model said about its action.

- **The question** is one 14/20 sentence at weight 500 in the band: the verb and the file's name ("Edit session.ts?",
  "Create a.txt?", "Delete old.txt?", "Run this command?"). A confirmed new file is labeled as a new file and the preview shows its proposed contents. For a conversation without a project, the engine checks the conversation’s own workspace. The file's path is in the row under the band, inside the
  project by its path in it or `~`-shortened outside it (`path-display.ts`), cut in the middle only when the row is too
  narrow (the whole text stays for a screen reader), and is also the question's tooltip; a command of one line is shown in that
  row instead, and a command of several lines, or one the row would cut, is shown in its framed block with the whole of it and not in the row. On the right are the counts (`+1 −1`, each with an accessible
  "1 line added" label), the engine's "Only part of the file is shown" when the preview was cut, and "1 of N" when
  more requests wait.
- **What the kernel knows comes first.** Straight after the question, each fact the request carries about the
  consequence is one line with a warning mark: "Namzu asks about this every time, whatever you allowed before." (the
  call is marked `alwaysAsk`), "Outside the project folder." (the call's path with its `.` and `..` segments resolved against the project folder, so `/project/../x` is outside; a `~` path is not judged either way),
  "This deletes *file*.", "This replaces *file*, which already exists." / "This writes over *file* if it already
  exists.", "Runs with elevated rights." (a `sudo` command), "Looks like it deletes or overwrites files." (the
  command check Desktop already used; a command in any call of the request is checked, not only the first), and, for a call the agent marked destructive with nothing more specific known,
  "This command can change or remove files on your computer." A new file, an ordinary edit and a plain command draw
  none, and where a command runs is the one muted line at the foot ("Runs in *project name*.", the folder as its
  tooltip). `approvalFlags` and `approvalConsequence` in `approval-card-model.ts` build these; a network reach is not
  claimed, because the request does not carry one. The flags are the request's own fields plus two text checks over a
  command (`sudo`, and a command that deletes); nothing is read from the model's description.
- **The body is four rows** of the change (starting one line before the first changed line, with line numbers and
  the added and removed lines tinted) or of the command (`$` before the first line), with a link that states what is
  hidden ("Show all 24 lines") and opens the whole change in place; rows wrap by default, so the far end of a long
  line is on the card, and with **Wrap lines** turned off a row cut at the box's edge brings its own link, "Show the
  whole line"; **Show less** closes it. The open diff is the
  same diff view the Changes pane uses; a change too large for it opens as a plain patch.
- **Accept is enabled at once.** Accept no longer waits for the end of a long command, message or diff to be scrolled
  to. What protects the person instead is what is above: the four rows, the size of everything hidden, the kernel's
  facts at the top of the card, and the asks that need a person keep every other protection (no standing yes, the
  keyboard starting on Reject for a delete or a risky command, the 400 ms click guard that keeps a click aimed at the
  previous card from answering the next).
- **Actions.** **Accept** is the one lime button. **Reject** is a quiet fill in the normal text colour (refusing is not
  an error). **Allow for this conversation** (below) is a split control, offered exactly when it was before. Enter accepts and Esc rejects as
  before; the keys are drawn on the buttons as small chips ("Esc" on Reject, "Ctrl+Enter" on Accept, "⌘↵" on a Mac; they are no part of a
  button's name) and are on the buttons' tooltips ("Accept · Enter", "Reject · Esc", and on a risky one "Reject ·
  Enter or Esc" and "Accept · Ctrl+Enter. This one looks risky, so Enter rejects it.") and on `aria-keyshortcuts`.
  Esc while a menu is open closes the menu, not the card.
  If the card took focus when it opened, closing it returns focus to the previous control
  when that control is still available and focus is still on the card.
- **The "..." menu** on the box (on the header when a card has no box) holds **Tell Namzu what to do instead**
  (which turns the foot into the note field, as before), **Wrap lines** and **Copy** (the change as a patch, the
  command, or the message).
- **The composer is a 40 px bar** while a decision waits: an amber dot, "Waiting for you. A message here closes the request.",
  the attach **+** and the permission word, and **Stop** as the quiet square it always is (no fill, an 8 percent fill under the pointer). The model
  word, the context ring, the microphone, the tasks button and the pull request chip are not drawn until the
  card is answered (the model cannot change while a reply runs). Typing in the bar is what it always was: Enter
  sends the text to the running reply and Ctrl+Enter or Tab holds it for after it. Enter closes the card
  instead of leaving it open beside the reply: the agent takes the request back (`$/cancel_request`), the card
  and the amber dot go, the call is answered as not run ("[Tool call not completed: a message from the user
  arrived while the approval request for this call was open or about to be shown, so the request was closed and
  the call did not run. Nobody refused it, so this is not the user's decision. The message follows; ask again
  if the action is still needed.]"), and the message follows it. A question card closes the same way and the
  model is told to talk the question over with the person. Ctrl+Enter and Tab still hold the message for after
  the reply, and neither answers the card. A send that cannot reach the running reply (an
  engine that takes no new message while it works, a Pal, a message with attachments) is queued behind it and
  the card stays until it is answered; there the empty bar reads "Waiting for you. A message here queues; the
  request stays open." and the queued row says "After this reply. The request above stays open until you answer it".
- **The turn in flight is one line**: the working mark (four dots, still while the turn waits for the person, lit in turn while it runs),
  the step in the kernel's words ("Waiting to edit session.ts", "Waiting to run command", "Running pwd", or the
  stage, "Thinking"), the elapsed time and a chevron. The work, with every action's row, is behind the chevron; if an
  action failed or was refused the work stays open, so bad news is never behind a click (`workBlockOpen` with the
  turn's attention flags). The earlier second line under the block (`.stage-line`) is gone; its words are the line.

The `+N` badge says what it counts, and the Queue control reads **Queue message**. When the file a write would
change already holds exactly that text, the CLI's permission preview is still sent (with `before` equal to `after`)
and the card says "No change to `name`." instead of "couldn't show what's in `name`".

**Allow for this conversation.** On the Namzu engine the card offers a split control **Allow for this conversation** (its label, a 1 px divider and a 28 px chevron part whose menu repeats the answer and says what it covers)
beside Reject and Accept. It sends `approve_all`, which the agent keeps as a latch for the rest of the
conversation: ordinary asks stop, deletes and commands included. The agent still asks about the few
things that always need a person (a run outside the sandbox, a path outside the project or a protected
one, a catastrophic removal, the first look at the screen and similar), and the tooltip and the
screen-reader text say so without listing them. The agent marks such a call `alwaysAsk: true` on the
permission request; the window reads only that literal mark (`shared/permission-protocol.ts`) and offers
the answer only when no call is marked. It also withholds it, by name, from a delete, a command that looks
like it deletes or overwrites, a destructive tool that is not a new file, and a screen or web action, since
the mark says nothing about a call it is absent from. Esc is a No that leaves the reply running, the
keyboard starts on Reject for a delete, a risky command and a destructive tool, and Allow waits 400 ms
after a card appears.

**Always allow this kind of action.** Open **More ways to allow** on an eligible approval to review
a rule prefilled with the tool and the exact command, file path or URL. The editor shows the pattern and
the user settings file it will change. **Save rule and allow once** confirms the rule and accepts the
pending call. New conversations read the saved rule. Manage it in **Settings → Projects → Permission
rules**. A deny from another settings layer still wins, and the shortcut preserves existing user
denies. Calls that always require a person and requests without a narrow rule have no save option.

A note typed when declining ("You asked Namzu to do this instead: ...") is drawn as the person's own
message, in the right-hand bubble. After a reload, a user message that carries the host's attachment
wrapper (`Attached text file: "name"` followed by the file's text, or `Attached image: "name"`) is read
back into the person's words plus one chip per file, in `shared/attachment-wrapper.ts`; the file's text
is never shown as typed. The sidebar row stops spinning as soon as a turn is stopped.

### The message box's keys

The message box decides a key press in `composer-keys.ts` (`decideComposerKey`), and nowhere wider:

- **Up and Down** walk back through the messages sent in this conversation (`composer-history.ts`, the newest hundred, a message sent twice in a row kept once). An empty box takes the newest waiting message back to edit first; after that Up recalls. A line under the box counts the walk ("Earlier message 2 of 5") and says that Down brings back what was being typed. The arrow key leaves the text only when the caret is at the very start going up or the very end going down and nothing is selected, so a long recalled paragraph that wraps over several rows keeps its caret moves until the caret reaches the edge; a recalled message is only text, so editing it ends the walk and nothing is sent or armed by it.
- **Enter** sends. While a reply runs and the engine takes input into it, Enter steers the message into the reply, and **Ctrl+Enter** (**Cmd+Enter** on a Mac) or **Tab** holds it for after the reply. The empty box says so in its placeholder. The chord lives on the box: an approval card has its own Ctrl+Enter that answers it, and a key pressed in the box never reaches it.
- An input method that is composing owns every key, including the legacy key code 229 some engines send instead of the composing flag.
- A paste that does not fit the 50,000 characters the box holds says so ("The box holds 50,000 characters, so the last N of that paste were left out.") instead of cutting silently; the next keystroke clears the notice.
- **Stop** is a request. From the click until the host reports the turn ended, the button reads "Stopping reply" (`stop-request.ts`, remembered with the turn it was asked for, so it never carries over to a later reply, and forgotten when the request fails).
- Closing a tab (its close button or Ctrl/Cmd+W) of a conversation never written in, whose box holds text or attachments, asks "Discard draft?" (`discard-draft.ts`). Cancel keeps the pane and the words; Discard clears the text and removes the attachments, then closes the tab. A conversation that has messages keeps its unsent text as before.
- While the provider makes a reply wait, the line adds which retry is next ("retry 2 of 10"); what a screen reader hears does not change with the countdown.

`e2e/composer-keys.test.mjs` drives all of it in the real app.

### Status badge

An engine's tab carries a dot (its accessible name says it in words) for what its program is doing, read
from nothing but its output and its end: **Working** (output in the last 1.5 s, or just started),
**Waiting for input** (it printed and went quiet), **Idle** (quiet for a minute) and **Exited** (red,
`Exited with code N`, when the code is not zero). When an engine's program ends with a non-zero code
a quiet notice names the tab and the code. The badge cannot yet tell an approval prompt from a
finished answer; that needs the screen and is a later step. A plain shell has a badge only once its session has ended (a hollow ring, "Session ended"), and an ended terminal reads as ended at a glance: its label is dimmed in the strip and the sidebar, and the pane says "This session ended. Press Enter to close, or R to restart." with **Close tab** and, for a shell, **Restart**. Enter closes the tab; R (or **Restart**) starts the same shell again in the same pane and closes the ended tab, so the new session has a new tab id. The dot's meaning is its tooltip, and the sidebar row's tooltip reads `<title> — <meaning>`. When Namzu's own update of an engine or of the command line finishes successfully, its terminal tab closes by itself; a failed one stays so its output can be read.

Screenshots of the tabs, the switch and the badges in both themes are in
[`research/terminal-20261008/`](../../research/terminal-20261008/), made by the real-Electron flows in
`packages/desktop/e2e/terminals.test.mjs`.

## Operator flow

Open a folder. If it is not already trusted by Namzu, the app shows its exact
canonical path and one native confirmation immediately after folder selection,
before allowing project access. Existing trusted folders do not ask again.
A new protocol session alone never grants trust. Cancel keeps the folder
untrusted, with an explicit action to review access again. Folder trust is
separate from the selected conversation's tool permissions and execution engine.
The composer project menu searches existing ordinary projects by name or path;
Don’t work in a project opens the app-owned ordinary chat context. Neither
project navigation nor opening the permission menu grants folder access.

Choose a saved conversation, or type directly in the selected project’s blank
composer. New conversation, Home and the tab plus button create a blank ACP
conversation slot in a ready trusted ordinary project; neither a model nor an
external engine starts until a prompt is sent. Disconnected or untrusted contexts
show the blank landing composer until preparation is possible. Ordinary peer tabs
retain separate drafts, models, queues and approvals. Closing a tab only hides its
view; reopening a recent conversation restores it. The mouse middle button on
an ordinary, Pal chat or computer tab label invokes the same close operation as
its existing X button. Nested menu/profile controls do not trigger middle close;
computer-view close does not stop the guest.

Opening a saved or newly customized Pal checks that its exact workspace client
is still current and ready, both before and after the conversation catalogue
read. Failed setup retains its original diagnostic and saved profile; it does
not attempt a new conversation, claim or computer start. An explicit reopening
can retry the same profile.
Retrying a disconnected, previously verified Pal reopens its current approved
profile, retaining its stored workspace spelling and existing project id.
A deleted profile is refused before a replacement client is started.

Archive is available in the conversation actions menu, ordinary tab menus and the
action menu on project/Recents rows. A confirmation says the conversation leaves the
sidebar and its history stays saved on this computer. Inactive Recents removal does not open or prepare the model.
Main verifies the selected project and each actual stable/runtime journal alias,
refuses active/queued/review/background/recovery work and uses the existing scoped
archive writer lease. For an ordinary native engine, only its matching idle writer
is closed before the archive; an in-memory reservation blocks new engine/model
admission until the archive settles. A failed close keeps the native owner for
retry. Claimed Pal journals retain their existing scoped path. Unknown or corrupt
journals keep the conversation visible.
A never-prompted local conversation is removed without claiming archival only
when every owned alias is confirmed absent. An acknowledgement retires the view
and tabs in every window; errors keep the dialog and retry choice. This is not a
journal or file purge. [The renderer removal proof](../../research/runtime-desktop-20260930/artifacts/removal-dialog-browser-proof-20261006.json)
uses isolated sample receipts; backend tests separately exercise real scoped
journal and cleanup behavior.

The [native Windows harness and removal proof](../../research/runtime-desktop-20260930/artifacts/native-harness-ui-proof-20261006.json)
records real answered turns through Namzu's free route, Codex CLI and the second external engine,
including model and effort changes. Ten warm model-popup reopens made no additional
catalogue RPCs. A subsequent GPT Luna turn and inactive Recents deletion confirmed
durable archival; a fresh, model-free Pal was created and deleted through the UI,
with its files and ordinary tabs retained. Earlier writer-release and Windows
path-spelling failures remain recorded separately. These tool-free turns verify
routes and selections, not actual write approval or sandbox effects for every
engine. The [deployment preservation audit](../../research/runtime-desktop-20260930/artifacts/pal-conversation-removal-semantic-audit-20261006-v8.json)
compares the original protected state across seven activation pairs and three strict
journal reads; it retains the earlier failed strict comparison and its explanation.
The final main-process update adds the verified Pal reconnect path. Its 86 Pal
tests and all 720 desktop tests pass; CLI/SDK runtime bytes remain identical to
the preceding native feature run. That update does not claim another model run.
The original window ceased during the isolated Pal run; its cause was not
established and that receipt's failed process-survival observation is retained.
A separate [normal-profile restoration check](../../research/runtime-desktop-20260930/artifacts/pal-conversation-removal-post-test-restore-native-20261006.json)
verifies the relaunched native window and exact protected state after read-only
Pal presence hydration, without rewriting the earlier observation.

Empty tabs are omitted from
the sidebar recent list. Suggestions fill the
editor for review rather than submitting a prompt. Navigation during creation
leaves the submitted prompt bound to its captured project and model; it cannot
redirect that prompt or switch the newly selected conversation. A failed provider
selection retains the created conversation and its draft for retry. Saved history comes from Namzu's
existing scoped logs and index; archived conversations cannot be resumed as
writers. The app's private records retain project paths, conversation identities
and acknowledged drafts separately from that history, without provider secrets.
Historical display is a bounded text
projection of the latest 200 messages/200,000 characters and marks a partial view.
The kernel loads the full admitted history for the model independently.

Provider and model choices use existing CLI credential discovery. Set up missing
credentials in Namzu. The desktop receives provider IDs, labels and default
model names, never keys or token objects. The engine view of the model popup chooses the
execution engine, before and after the first message. Namzu uses its wordmark without a duplicate text label and keeps
its own provider/tool runtime. `codex-cli` and `claude-code` use the installed native
engine and its actual model catalogue, surfaced under separate engine IDs. An
existing conversation keeps its durable engine; choosing another engine opens a
new peer tab. Selection is reflected immediately after the engine acknowledges
it, even if later model discovery fails. Model, permission and attachment
controls are disabled while engine selection is pending. A project reconnect
reapplies the exact engine and selected model for an unstarted native draft;
failure retains that draft and never replays its prompt through Namzu.
Failed saved-settings reads keep Send and model selection unavailable until
Retry setup retrieves the actual saved choices, rather than choosing a default.
Renderer reloads retain ordinary open tabs, groups and active conversations in
the main-owned window layout. Tab identities are revalidated against the actual
project and conversation catalogue before history, drafts and settings reopen.
Failed or incomplete restoration keeps the previous navigation for Retry setup
and disables Send/model controls; deliberate navigation starts a fresh view.
No model choice or draft text is duplicated in browser storage.

The permission chip beside "+" shows an icon and the current mode; Full access uses
the warning colour in the chip and the menu. It opens a popover titled "When should
Namzu (or Codex, or the second external engine) check with you?" with one row per mode the engine
supports: Ask first, Edit automatically (`accept-edits`, Namzu and Codex when the
engine reports it), Auto (`classify`, Namzu only: a second model checks each step), Full access (`bypass`) and Plan only (titled Read only for Codex).
Preapproved only (`strict`) appears only when it is the saved mode, and a saved mode
the engine no longer supports stays visible without changing the stored policy.
Arrow keys move the highlight; Enter, Space or a click chooses; Escape closes and
returns focus to the chip. Codex's Ask first mapping uses native read-only/untrusted
policy; it is not the current Codex app's workspace-write approval default, and
choosing Full access for Codex or for Namzu asks once first ("Allow Codex full access?"
or "Allow Namzu full access?"), says what it lets happen, and applies to that
conversation only; "Keep current permissions" leaves Ask first in place. Codex Full access is
computer-wide native access without tool review; Namzu Full access continues to respect
Namzu's configured tool rules.
The initial `claude-code` adapter offers Ask first and Plan only. The app does not
offer Codex's automatic safety reviewer. Native engines disable attachments and
Namzu plugin toggles rather than discarding inputs.
See [native engines](native-engines.md) for installation, sign-in, cancellation
and recovery limits.
Composer height and transcript follow-scroll writes are coalesced into animation
frames and skipped when unchanged. Resize callbacks do not immediately change
the sibling transcript layout, so native approval banners can appear and close
without undelivered resize notifications. Pending writes are cancelled when the
view is replaced.
An installed executable does not prove that a usable account session was found.
See [provider credentials](credentials.md#existing-claude-sessions) for the
native Windows credential locations and explicit profile overrides.
Opening the model menu asks the selected
configured provider for its real catalogue through `namzu/providers/models`.
This uses the CLI's existing bounded listing and access filter;
anonymous routes do not offer models that require an account credential.
The result contains only actual listed model IDs, labels, optional notes and a
notice. Registry defaults and saved choices absent from that list are not added
as available rows. The current choice remains visible in provider status, with
an explicit notice when the catalogue omits it. A failed, timed-out or unsupported
listing returns no invented rows; its notice explains the failure and the
exact-model field remains available. Credential rejection has a distinct safe
notice without the driver's raw diagnostic. A published model
list is not proof that the account can run every listed model. Listings are read
on demand rather than delaying project startup, shared while one request is in
flight, and cancelled when the CLI connection closes.
The renderer additionally retains a bounded, two-minute catalogue display cache
for the exact window API, project, conversation, provider, available-provider
metadata and selected harness. Reopening its popup or returning to the same
conversation can show the retained list immediately. Matching concurrent reads
share their promise. Connection replacement, confirmed harness changes, project
removal and Retry setup invalidate the affected scope. A provider refresh and
failed-list Retry explicitly read again. Late replies cannot refill a retired
scope or appear under another conversation or harness. Merely changing a model
within a provider does not invalidate that provider's list. Codex CLI and the second
external engine echo the current selection in their provider `defaultModel`; that route
echo is omitted from the display key, while Namzu provider defaults retain their
catalogue identity. Metadata cannot
detect an external credential replacement that retains every visible field;
the short lifetime and explicit refresh cover that limit. Catalogue display does
not grant access: model selection, settings and Send keep their fresh exact
backend admission. The cache is not persisted to browser storage.
The account catalogue uses the driver's strict listing when available, keeping
an authentication or network failure distinct from its legacy bundled menu.
The menu has a provider column when more than one provider is available and
selectable model rows with their catalogue labels. A single provider uses a
compact list headed "Choose a model". The effort panel and the list share one width per
engine (300px, or 360px with a provider column) and the popover eases its height when
the view changes. A single-engine list of seven models or fewer shows no search, refresh or typed-id controls; the search icon appears with a longer list or several providers. The menu opens from the end of the model
control, with collision handling at the window edges. Provider glyphs stay in their
navigation column; model rows use their names and selected checkmarks. A long list shows only the current models first, in the source's order, then one
muted row "Older models (N)" that expands in place inside the same scroller and radio group (the
arrow keys continue into the older rows); a model that is checked but older stays visible under
the current rows. Search reads every row and ignores the fold. A row is current when the source
says so (`current: true`) or, by one pure rule in `model-choice.ts`, when it is the newest version
of its family (the label or id without its version numbers; a date suffix such as 20251101 equals
the undated id) and its major version is not behind the newest major of its maker (the first word of its name, so a mixed list keeps every maker's latest). A list of six rows
or fewer, or one with no parseable version, is all current in source order. The checked row is
the saved choice. The row the engine flags `default` wears "Recommended" while it is current;
a provider default that the catalogue merely echoes is never shown as a recommendation.
In an ordinary conversation, you can pick a model while a reply runs. The composer says
**Applies to your next message** and keeps the pick across restarts. Let the reply finish before
sending with the new model. If the engine refuses the pick, Desktop shows why and keeps both the
pick and your draft so you can try again or choose a different model.

The model menu shows **Speed** when the engine confirms a faster tier for the selected model.
It shows the cost before you choose a tier. Your choice applies from the next message in that
conversation. Start at **Standard speed**, return to it any time, or pick a different model to
reset speed. Auto chooses its own route and uses standard speed.

A choice saved under the retired `preset: 'default'` is resolved once to the row the engine flags
and is an ordinary choice from the next save.
With an empty search, **Favourites** and **Recent** sit above the provider list. Star a model
to keep it in Favourites. Recent keeps the last five distinct model picks, newest first.
Each entry belongs to its engine and provider. If a saved model disappears, its row is dimmed
and explains why it cannot be chosen. The current model stays visible while its list is stale.

Use **Hide model** on a row to remove it from browsing and ordinary searches. The selected model
stays visible, including when hidden. Open **Manage models** to search the hidden list and unhide
a model. Desktop stores the three lists in `model-memory.json` in its app data folder.

By default, a new ordinary conversation starts with the last model picked on that engine.
Choose a fixed model in **Settings → Models → Model for new conversations** to keep that
starting choice after picking another model in a single conversation. If the fixed model is
unavailable, Desktop falls back to the last picked model, then to the engine’s recommendation
or first current model. Pals and conversations that have already started keep their own choices.
Main keeps the last pick per engine in `desktop-conversations.json` and drops a pick that the
engine no longer lists. The CLI preferences file
is never written. The trigger names a model from the catalogue row for its id, then the saved
label, then the id, and refreshes a saved label that the catalogue renamed. The
catalogue is read as soon as the composer is ready, through the shared display cache. Repeated provider-wide notes appear
once; distinct model notes remain beside their models. Catalogue notices,
errors and Retry actions have a separate bounded scroll area above the custom
model action, so scrolling model rows does not hide the feedback.
Quick search searches model IDs, labels and provider names across the
configured providers; `/` opens search while the menu has focus. Arrow keys move the
highlight only; Enter, Space or a click chooses. Escape dismisses the menu and
restores focus.
Typing in Quick search keeps the search field focused. Arrow Down/Up enters the
first/last matching row; Enter, clicking or Space chooses a result. Choosing a model
closes the menu, unless the list was opened from the effort panel, in which case it
returns to that panel. Escape dismisses the menu and restores focus to the model
control. Profile-only model pickers have no effort panel.
Catalogue errors use a readable message and a provider-specific Retry action;
they do not expose raw driver diagnostics or imply that the catalogue is empty.
Fallback notices also remain visible in global search.
The provider tab browses its models without changing the current choice. Use a
model ID remains available for custom endpoints and models absent from a list.
Opening or searching the catalogue does not submit a model prompt or create a
conversation. Navigating to another project or conversation closes the menu.
An idle Pal can browse and choose models while its computer is stopped,
unavailable or paused. Catalogue access requires its own connected, trusted
workspace and loaded provider settings. Sending still requires a ready computer
and an unpaused Pal; active work continues to block model changes.
The Pal landing retains its saved model label while provider metadata loads.
An ordinary conversation retains its claimed model route rather than adopting
an edited Pal default; a Pal's own conversation always follows the Pal.

Sending an idle turn applies the shown
choice before submitting the prompt. Failed selection is visible and prevents
sending on an unintended route. The CLI checks the chosen access path and
supported wire before closing the old model session; an anonymous Zen choice
that needs a credential leaves the previous conversation intact. New session
creation itself does not require a provider credential, so an unavailable saved
provider can be replaced before the first prompt is prepared.
Before that turn creates its journal, scoped model preparation accepts only
the normal session actually published on the current ACP connection with this
exact canonical workspace. Unknown IDs, foreign workspaces and stopped slots
remain refused; Pals still require their explicit durable claim.
A model change cannot silently kill active work.
Choices last for this connection and survive window reload, rather than editing
global CLI preferences. Existing fallback and delegation preferences remain in
force. Reload also restores live messages, pending reviews and queued prompts
from the main process; it does not restart the running turn.

The effort panel opens from the model control only when the actual model has two or
more known supported levels. It is a 300px popover above the control: a "Use default
effort" button on the left (disabled while the effort already equals the model's
default), the level named in the accent colour with the model's name beneath it as a
button back to the model list, and a discrete slider (Base UI) with one stop per
supported level, ordered from lower to higher effort, with the level names beneath the
stops (every stop on a scale of five or fewer; on a longer one the two ends and the stop in
force, an end beside the stop in force left out) with the stop in force in bold, and the line
"Lower is faster. Higher thinks longer." The model button is drawn as a button, with a border.
Arrow keys move one level, Home and End jump to the ends, and every move is saved at
once. The slider has focus when the panel opens, and Escape closes it and restores focus
to the control. The shown effort is the saved one while the model offers it, else the
model's reported default (muted in the trigger). Capability resolution includes
configured fallbacks. Changing the model keeps the saved effort when the new model offers
it and clears it, falling back to that model's default, once the new model's levels are
known and it does not. A settings read that failed decides nothing: the saved effort is
kept, and only the turn sent meanwhile leaves it off. These controls capture the model and conversation owner, so a late
interaction cannot modify another selection.
The underlying Namzu permission modes remain Ask first (`prompt`), Edit automatically
(`accept-edits`), Auto (`classify`), Full access (`bypass`), Preapproved only (`strict`) and Plan only
(`plan`). Full access (and Auto) remain subject to configured deny rules, `ask` rules and the
`permissions.disableBypassMode` / `permissions.disableAutoMode` settings; Plan refuses
changes. A conversation that saved Full access as the kernel's old `auto` shows as Full access and
means `bypass`. See [Permission modes](permission-modes.md#desktop-and-acp). Settings are captured with each submitted or queued message and do not
change the turn already running.

The attachment/settings popup exposes Attach images or files and Plugins.
Attach images or files opens the native chooser, closes the popup at once and returns the
keyboard to the message box, so the new file's chip is never covered. The picker,
drag and drop, and paste accept PNG, JPEG, GIF, and WebP images up to 20 MB. Images
over 3 MB are resized to at most 2,000 pixels on the longest edge and converted
to a still JPEG with a white background. Strict UTF-8 text files can be up to
128 KB each and 256 KB combined. PDF and other binary files are refused.
Image thumbnails open a full preview, and each file has a removal action.
A file-only message can be sent. A draft can carry up to eight ordinary files
totaling 3 MB after resizing. The main process retains at most 24 MiB of
attachment data across active messages, queues and drafts. Native paths stay
in main. The renderer receives the selected file names and bounded bytes to
prepare them for attachment.

Copied image previews in live message histories have a separate, profile-wide
budget of 16 MiB of encoded data URLs and 256 retained message references. Each
message copy counts, including repeated attempts with the same file. Reading an
owned projection promotes its retained previews; oldest references are retired
when either bound is exceeded. Retirement removes only the copied preview and
keeps the message, file name, media type and size. The image row says Preview
unavailable and offers no invented reload action. Revisioned retirement reaches
cached inactive conversations and other windows, and is replayed over an older
in-flight history response. A window that closes during delivery does not block
retirement in the remaining windows. Admitted provider bytes, chooser/draft files, queued
files, retry files and SDK durable history remain unchanged. This bounds encoded
message previews, not total process memory, in-flight IPC copies or decoded image
surfaces.

Files belong to their captured project or conversation. Changing folders during
a chooser cannot redirect its result. The first Send moves its draft files and
choices into the created conversation, including a failed route-selection retry.
Window reload and application restart restore acknowledged unsent text, files,
model and settings from private desktop storage. A queued message keeps its
original bytes and settings while main lives; Edit restores
them, and Remove releases its files. Cancellation or a provider error returns
active files to the draft for retry. Images reach the actual user-message path;
text files become labelled authored prompt content. The app checks the CLI's
attachment/options capabilities before consuming a draft, and refuses unsupported
explicit requests instead of silently losing their content.
The CLI also refuses new image/document inputs when the selected live provider
explicitly declares that it cannot receive them. Files remain available for
retry with a suitable model. An unknown declaration is not presented as proof
of model support.

Plugins shows installed manifests before the first turn without importing plugin
modules or creating a runtime. After a conversation starts, it displays actual
loaded states. Enable/Disable operates only on an idle conversation without
pending reviews or running background jobs. Choices survive that conversation's
model changes and remain session-local; they do not update startup configuration.

Tools stream their registry-owned presentations. A pending batch is answered in
the approval card attached above the composer; it answers the whole batch, and
"1 of N" shows when several reviews wait. The title names the call: "Edit
routes.ts?", "Create README.md?", "Delete x.ts?", "Run this command?" or "Allow
web fetch?", with the full path as a tooltip and `+N −M` line counts for a file
change. A file change shows an `@pierre/diffs` unified diff (line numbers, the
theme of the Changes tab, at most 280 px tall with a "Show more" toggle up to 60
percent of the window; a diff past the Changes tab's size gate falls back to its
plain patch). A command shows in a monospace box; any other tool shows a readable
key and value list. Details keeps the exact inputs, and a destructive call keeps
a warning line. The footer, right-aligned, holds a wrap toggle (only for a diff),
**Tell Namzu what to do instead**, **Reject** (outlined, red text) and **Accept** (the one
filled button). A short line says what saying yes lets happen: a command card names the
folder it runs in and what it can change (and warns on `rm -rf`, `sudo`, a hard reset and
similar), a file card says which file is added or changed, and the `+N`/`−M` counts read
"N lines added" to a screen reader and on hover. A muted line under the buttons says that
Enter accepts and Esc stops the reply (Esc is the app's Stop key everywhere, so it is not
a Reject). A new card moves the keyboard to Accept so Enter answers it (to Reject for a command that looks like it deletes, so a stray Enter cannot run it, and the line then says "Enter rejects it"), except when the
person has words typed in a field, which keep their place. The card sits above the
message box with room for its buttons. Reject sends a plain
reject. Accept approves. **Tell Namzu what to do instead** turns the footer into a one-line field, "Tell Namzu
what to do instead", with Send and Cancel: Send rejects the call and the model
reads "The user declined this change and said: <your note>" (at most 4,000
characters in all), and the turn goes on with that instruction. Escape cancels
the field. Ctrl or Cmd+Enter accepts only while focus is inside the card; nothing
listens on the window. While Namzu only waits for the person, the Stop button is neutral
instead of red and its tooltip says the waiting action will not run. While a reply runs and
Queue is not usable (nothing typed, attachments the engine cannot take, or an engine that
cannot take a message mid-reply), the Stop tooltip says why ("Queue is off until you type a
message."), because a disabled Queue button shows no tooltip of its own. The reply's live line
reads "Reading your message" until the first thought or action appears, and Queue says it
holds the message until the current reply is done.

The diff comes from the CLI, which dry-runs the SDK's own `dryRunEdit` (or the
`write` body) against the file as it is, so what the card shows is what the tool
will write. There is no preview, and the card says "Preview not available" with
the change as the call described it, for a file over 1 MiB, a binary file, a path
outside the turn's directory, a call the tool would refuse, and for the Codex and
external engines, which send none. The renderer API answers with
`respondPermission(sessionId, requestId, { outcome: 'approve' | 'reject', feedback? })`
(this replaces `approve`); the main process rejects a note longer than 4,000
characters and a note on an approval. A reject from the window also carries `note`,
the text as the person typed it (apart from the sentence that wraps it for the
model in `feedback`), and the main process tells the agent over ACP that the
person declined (`declined: { note? }`). The kernel records that on the call, so a
declined call is durable: its row reads "Declined edit to app.css" (or "Declined
command", "Declined read of x") in the muted state `declined`, with "Declined" as its
status. The note is drawn in the conversation, under the Worked block, as "You asked
Namzu to do this instead: *note*", so it is still there after the block folds. A row of
declined calls folds to "Declined 2 actions" rather than counting as edits or
commands, and its file name does not open the Changes panel, since nothing
changed. After a reload the same row comes back from history, because the recorded
presentation names the call's target and holds the note (at most 4,000
characters). A call a policy refused (strict mode, plan mode, an unattended
refusal, the authorization gate) is not marked, and its row stays "details
unavailable" after a reload, as it was; so does a call a TUI user declined, since
the TUI does not report that yet.
A turn stopped while an action waited for an answer ends "Stopped. The command waiting for
your answer was not run." (or "The change ... was not made."). The newest settled reply has a
**Retry** button beside Copy. This sends the same question as a new message and is
unavailable for a question that carried files or while a paused turn waits for recovery.
If a provider connection drops or times out, or a reply ends with a general error, the failed
reply shows **Try again** when the engine can repeat the saved message. Choose it when the
connection returns. This keeps the original message and its files and uses the engine's saved
retry point. Reconnecting alone does not repeat the request because it cannot establish whether
the provider processed the request or whether the turn already took actions. When there is no
retry point, the error explains that and asks you to review any completed work before sending
the message again. If the engine specifically refuses a saved retry, use **Continue without
this reply** when offered to put the message back in the composer. A message's clock is a button named "Sent at ..." (the
person's message) or "Received at ..." (a reply). The "Edited
*file*" card keeps the file name whole and moves its buttons to a second line before the
name loses a letter.

When quitting, including when closing the last window ends the app, Namzu asks before stopping
a running reply or a known running background task. The question says "A reply is still running"
or "A background task is still running" for a single item and lists both counts when both kinds
of work are active. **Keep working** (the default) leaves the work running. **Quit and stop**
ends it. Replies that were running are marked `closedWhileRunning` in the saved conversation, and the next launch ends
that conversation with "Stopped because Namzu was closed." until a new message is sent. The line shows whether the engine wrote the stop itself (`cancelled`), went away first and the next start closed the turn as failed (`error`), or went away before anything recorded an end (`interrupted`): the closing, not the engine's timing, is what the person is told.
Under that line the conversation says in one line what the reply's own actions did (for example "1 action
finished before it stopped; 1 did not"; an action that failed is counted as failed, never as finished) when it took any, and offers one button, **Ask Namzu to continue**,
with the line "This sends a new message. The stopped reply cannot be resumed." A turn cut off by closing the app has no
checkpoint to resume from, so the button sends "Please continue from where you stopped." as an ordinary new
message, on the model chosen now. Sending any message, that one included, settles the old stop. The button
is absent where a message cannot be sent now (an untrusted folder, no provider, a reply running).
A reply can also be left with only its start and the person's message written (the app went away in
its first instant). No host runs it, so the next host that is asked whether the conversation can go on
(`namzu/sessions/retry-status`) closes it as stopped, at once and with one record, and keeps the person's
message; a turn another host still holds, and one that was ever paused or resumed (it has a checkpoint and a choice behind it), are left alone and keep their notice. A message
sent to a host that never asked also closes it first, by the same rule. A host that was killed gives its writer lease back to nobody, so the lease would read as live for its five minutes; the lease names its holder as `namzu:<pid>:<turn>@<place>`, and when its place is this process's own (the same host name and process-id namespace) and no process has that pid, the turn is judged as of the lease's expiry and closed at once. A holder of another shape, one with no place (written by an older version), one from another place (a container or a second system sharing the home folder), or a pid that exists, is never judged gone and waits for the lease's five minutes.
A conversation title comes from the words typed, never from the attached file's text
(`Attached text file: "name"`): a message with only files is titled with the first file's name.

While the app is closing, main lets go of its projects and conversations before the windows are gone. A draft, message-settings or attached-files read a window still sends in that moment for an owner main no longer holds is answered empty (`releasedWhileClosing`); outside a close, a read for an owner main does not know is refused ("Unknown project.", "Open this conversation first.").

Follow-up drafting and queuing remain available while a
review waits. Cancellation aborts its permission wait. Approval IDs belong to
the conversation that asked; navigation does not redirect an answer to another
conversation. Background work shows session-owned shells, retained output and a
stop action. It does not list or stop another session's jobs. In ordinary Activity,
Background processes uses compact command rows, a confirmed running count and
state badges. Running rows appear first; retained finished output remains
inspectable while that CLI runtime owns its registry. Completed job buffers are
not persisted across a CLI restart. Done requires exit code zero; a missing exit code is only Finished.
The full command remains accessible when its visible label truncates. Hover or
keyboard focus reveals the named process's stop action; touch keeps it visible.

Each row opens its own bounded output snapshot, with explicit empty/truncated
states and a refresh action. Polling does not discard an open row or its output.
Read and stop responses belong to the session, navigation generation and job;
late output or errors cannot appear in another conversation. Pending actions
stay tracked during window close. Stopping waits for a fresh registry snapshot
after any older in-flight poll; failure never fabricates a stopped state and
unconfirmed termination keeps its retry action. A failed process-list read is
unconfirmed, rather than a zero running count.

Tabs and Recents also show a compact indicator for observed background work in
another ordinary Namzu conversation. One main-process observer serializes reads
across windows, starts at most one per second and refreshes a confirmed running
session no more often than every two seconds. Confirmations expire after 15
seconds and become unknown; terminal failure and zero-running confirmations do
not poll repeatedly. Owned conversation opening, tool settlement and stop actions
can seed a fresh observation. A late read cannot revive a removed conversation,
an old connection, runtime alias or harness. Closed process panels do not keep
their own polling loop. This display metadata never supplies stop, archive,
computer-idle or permission admission. Pal views and externally owned native
engine processes do not receive a Namzu shell-registry indicator.

Namzu keeps its own named-job controls and output history.
The [background processes browser proof](../../research/runtime-desktop-20260930/artifacts/background-processes-browser-proof-20261006.json)
checks overlapping reads, failed/retried stops, poll ordering, navigation,
long commands, narrow and short layouts, light/dark themes and reduced motion
without native, model or computer actions.

The [native live-work audit](../../research/runtime-desktop-20260930/artifacts/desktop-live-work-verification-20261006.json)
verifies the final built desktop and history handler, exact original message
bodies, saved choices, drafts, files, tasks, profiles and computer control.
The private strict restart comparisons remain failed: live tool presentation
and completed registry buffers are not persisted, and the corrected tool-only
media placeholder intentionally disappears. The supplemental audit records
these differences rather than claiming identical live projections.

Enter sends; Shift+Enter adds a line. IME composition does not submit. While a
composition is active, global Escape and other shortcuts do not cancel work or
open another surface. During a supported ordinary Namzu turn, text-only Send
admits the message to that turn's scoped inbox. A waiting delegated-agent call
can release its wait while the child continues, and the runtime consumes the
input at a legal conversation boundary. Admission and consumption are separate
receipts; neither promises a particular response time or cancels the child.
The composer also offers explicit queueing for the next turn. Native harnesses,
Pal chats, attachments and older runtimes retain next-turn queueing when live
input is unavailable. The existing `send` API keeps that behavior; the optional
`sendCurrent` action requests current-turn delivery. Existing queued messages
are never silently promoted into live input.

Queued prompts are visibly separate from started prompts. Open the queued-message count to inspect every pending
message, edit one or remove that exact item. Stop preserves queued text. Edit
latest (Alt+Up) returns an authored queued prompt to the composer; a non-empty
draft must be sent or cleared first, so editing cannot discard unrelated text.
A message that has already started cannot be edited or removed from the queue.
Current-turn admission captures the exact run, connection, runtime session and
opaque prompt scope. A stale scope or unsupported payload cannot authorize a
replacement turn. Acknowledged input is reconciled against consumption receipts
when the turn settles; unconsumed text returns to its unchanged composer draft,
or to the next-turn queue when a newer draft needs preservation. An unreadable
acknowledgement or status retains the text for review. A queued uncertain input
requires an explicit edit before replay; it never starts automatically. These
receipts and the queue are connection-local and do not persist across quitting.

Main owns an in-memory turn ledger for each conversation. Its `turn-state`
event carries the complete phase, queue rows, live-input receipts and pending
prompt summaries at the next conversation revision. Opening a conversation
returns the same ledger in the thread snapshot. The transcript continues to
use the existing message, queue and card events for display and actions.

Unsent drafts belong to their conversation or to a blank project composer scoped
to its window and tab group in the main process. A blank project draft survives
renderer reload and application restart without creating a session,
even when its conversation catalogue cannot currently be read. A newly selected
project waits for its own provider catalogue before allowing Send; the previous
project’s model route is never used during that load. Suggestions are hidden
when a draft is already authored so choosing an example cannot replace it.
Typing that arrives while the first conversation is being created moves into
that conversation’s draft and is preserved when the earlier prompt is sent. Reopening a
conversation after a window reload restores its acknowledged draft, even while
the runtime connection is unavailable. Each draft accepts at most 50,000
characters; the application retains at most 1,000,000 draft characters across
open conversations. A refused save remains visible as an error. Acknowledged
drafts are saved in private desktop storage; they are not model messages or
admitted CLI history. Queues, pending reviews and running activities remain
connection-local and end when the application quits; they are never replayed
from the draft store.

A draft-only conversation keeps its tab after reconnecting or restarting. Because
an unsubmitted conversation has no durable runtime history yet, the desktop
recreates its runtime slot while retaining the same conversation and draft
owner. Its first submitted message, review and answer stay in that conversation.

Rapid navigation keeps the most recently selected conversation in view. An
older history, model or output request cannot switch back to its former target
or show another conversation's background output. Reattaching a captured
history snapshot also retains newer live messages, queue changes and reviews;
already included chunks are not appended twice. Closing the app waits for the
runtime processes it owns to stop, including a connection already terminated
by a signal. A failed connection offers Reconnect; stopped work is never
silently replayed.

### Trying a failed reply again

When a reply ends with a general error, **Try again** starts a fresh turn in the same
conversation using the saved message and attachments. The original user message stays
in the transcript once, and any draft you are editing stays in the message box.
If the conversation is busy or unavailable, the action says what to do next.
A reply paused with a checkpoint uses its existing resume controls.

### Tool servers in Settings

**Settings ▸ Tools** opens with **Tool servers**, read from `namzu/mcp/servers` for the project in front (the
project's name is in the line under the heading). Each row shows the server's name, where it is defined
("Your own settings", "This project's settings", ".mcp.json in this project"), the command or address it uses, and its
state: Connected, Waiting for your approval, Failed (with the engine's reason) or Not connected right now (no open conversation in the project holds it: none
has started, or the ones that did are closed). The list is read again when the window regains focus, and a list
read for one project is never shown under another project's name. A failure is remembered with the server's settings
as they were; once those settings change it is no longer shown. The servers in the person's own settings (the user config file) can be changed here, the project's cannot. When servers from `.mcp.json` wait, a box above the list
says they have not started and that approving lets them run the listed programs, with one button, **Approve this
server** or **Approve these N servers**. It sends the names and fingerprints it was shown to `namzu/mcp/approve`,
the same record `namzu mcp approve` writes, and reads the list again. The engine takes a project's servers instead of the
user's whole table once the project has any approved, so the list shows what would start. A folder nobody
trusted shows nothing; a `.mcp.json` that cannot be read shows its error. The old "Not set" row for this setting is gone.

When the project’s `.mcp.json` gains a server, the conversation shows a **Tool server approval** card when the conversation is idle. **Approve** starts the server in that conversation. **Not now** dismisses the card for the session. **Never** suppresses the card for the entry as shown. The person answers on the card. For a private project server, use `namzu mcp add -s local`.

**Server sign-in and checks.** A **Needs authorization** row offers **Sign in**. Complete the request in your browser or cancel it from the row. The row shows **Connected** when authorization succeeds, and the server's tools are available from the next turn. A failed row offers **Test** for an immediate connection check and **Retry** to check whether the server can be used again. **Sign out** removes the saved authorization immediately. Waiting project and plugin servers must be approved first. The row shows the server's origin and connection status. Credentials and authorization addresses stay out of the row. Desktop shows these actions when the engine advertises `namzu/mcp/login`, its status and cancel methods, `namzu/mcp/test`, and `namzu/mcp/logout`.

**Add, change and remove.** A server that the user file holds shows **Edit** and **Remove** on its line, and **Add server**
sits under the list (with no project open the row lists the user file's own servers and the same buttons). The form asks
for a name (letters, digits, `_` and `-`, starting with a letter, up to 64: the rule `namzu mcp add` applies), then either a
program to run (a command and its arguments, one per line) or a web address (http or https, no user name or password in it,
and a query only on https or this computer). The name is fixed while editing. The row says "Variables and headers are
edited in the file" with the config file's path: an entry's `env`, `inheritEnv`, `headers`, `cwd` and every other field are
never read into the window and are kept exactly as written on an edit (the edit sets only `command` and `args`, or only `url`,
in one write that keeps the file's comments and order; switching between a command and an address drops only the other
kind's command, arguments or address). Adding a command, or editing one so the command or its arguments change, asks
first ("This server starts &lt;command line&gt; when a conversation starts.", the whole line: a command line over 1000 characters is refused rather than cut): main answers the save with a one-time
token bound to the window and the exact change and saves only when that change returns with it, after the engine has
checked the change without writing it (`dryRun`). An address, or an edit that leaves the command as it is, asks nothing.
Remove asks one inline question and drops the whole entry, variables included. An entry that is neither a command nor an
address can be removed here and edited in the file. The host methods are the optional group `userMcpServers`:
`namzu/mcp/user-servers` (the user file's servers, never variables or headers; the list carries the program, how many arguments it has, and only the origin of an address, because an argument or an address path can hold a key; `{ name }` returns that one entry whole, read when its Edit form opens),
`namzu/mcp/save-user-server` (`mode` add or edit, `name`, then `command` and `args` or `url`, optional `headers` for an address, and `dryRun`; a header is a name and a value written as an environment reference, `${EXAMPLE_TOKEN}` or `Bearer ${EXAMPLE_TOKEN}`, at most 20, a literal value is refused so no secret is stored, and a header never goes with a command or over `http` to another computer; on an edit, omitted `headers` keep the ones in the file, `headers: {}` clears them, and switching to a command removes them) and
`namzu/mcp/remove-user-server`; each refuses a Pal. A host without them shows the list with no buttons.

### Scheduled jobs, read only

The app can read the jobs the command line's scheduler keeps, for the [Scheduled screen](desktop-scheduled.md).
Four host methods in the optional group `scheduleView` do it, and a host that
lists fewer than all four turns the whole group off (the app's bridge answers `null`):

| Method | Takes | Answers |
|---|---|---|
| `namzu/schedule/jobs` | nothing | every job: id, name, state (`pending-confirmation`, `active`, `held` when its file changed outside Namzu, `paused` with who paused it, `completed`, `expired`), the schedule in words and its time zone, the folder, kind (`script`, `script+agent`), whether it has a gate, the next run, the last run and a run that is going or waiting for a person; a file that cannot be read is listed as a problem, not dropped (500 jobs and 20 problems at most) |
| `namzu/schedule/job` | `{ id }` | one job with its prompt (8,000 characters at most), script and gate, permissions in counts and the sites a browser may reach, budget, model, who is told, the pause-after-failures limit, when it was confirmed and its counters. The confirmation digest, the folder trust record and the project config pin are not sent |
| `namzu/schedule/history` | `{ id, limit? }` | the job's runs and changes, newest first, a run folded to its last record (`limit` is a whole number from 1 to 200, 50 by default; `more` counts what was left out) |
| `namzu/schedule/service` | nothing | `running` (the daemon wrote its heartbeat within 90 seconds), `installed` (a service was installed and no heartbeat is fresh) or `not-installed`, with the platform and name |

The reads are `commands/desktop-host-schedule.ts` over the scheduler's own store readers (`listJobs`,
`readJob`, `readState`, `readHistory`, `readManifest`). They write nothing, take no lease, do not call the
daemon, run no supervisor command and start no scheduler. A request names a job by id and nothing else: the id
has to be a lowercase UUID, an unknown key is refused, and no path ever comes from the app, so the files read
are the ones the scheduler derives from the Namzu home. A Pal's host refuses all four ("Pals do not read the host
schedule."). Text that a run or a model wrote (a summary, a reason, a hand-off) has its control characters
removed before it is sent and again before the app keeps it. The app side is `main/operator.ts`
(`scheduleJobs`, `scheduleJob`, `scheduleHistory`, `scheduleService`: they check the id and limit before
anything is sent and refuse an answer about another job than the one asked for), the typed readers are in
`shared/schedule-protocol.ts` (mirrored from the engine's types and pinned by digest in the desktop contract),
and the window reaches them as `scheduleJobs`, `scheduleJob`, `scheduleHistory` and `scheduleService`.

### Scheduled jobs, four actions

The Scheduled screen can pause, resume, run now and delete a job. Four more host methods, the optional group
`scheduleActions`, do it; a host that lists fewer than all four turns the group off (the app's bridge answers
`null` and the screen draws no action):

| Method | Takes | What it does |
|---|---|---|
| `namzu/schedule/pause` | `{ id }` | `pauseJob`: an active job (or one still waiting for its first confirmation) becomes paused by the operator, and the history says so |
| `namzu/schedule/resume` | `{ id }` | `pauseJob` with resume: only a paused job whose confirmation still holds becomes active again; one that changed since it was confirmed is refused with the line "confirm it with `namzu schedule confirm <name>`" |
| `namzu/schedule/run` | `{ id }` | `queueRunNow`: asks a running scheduler to start the job. The job must be active and confirmed and have no run going or waiting; with no scheduler answering the answer says "run it from a terminal: `namzu schedule run <name>`" and nothing is started here |
| `namzu/schedule/delete` | `{ id }` | `performRemove`, the part of `schedule remove` after its checks and question. A job with a run going, a run waiting for an answer or a result still being delivered is left to the terminal, where `--force` says what it throws away |

They are `commands/desktop-host-schedule-actions.ts` over three functions in `schedule/commands/lifecycle.ts`
(`pauseJob`, `queueRunNow`, `performRemove`) that the terminal commands call too, so the claim on a job, the
confirmation digest and the permission floor mean what they mean in the terminal. Each method takes exactly
`{ id }`: another key, a missing id or an id that is not a lowercase UUID is refused before any file is read, an
id that names no job file is "No such job.", and a Pal's host refuses all four ("Pals do not change the host
schedule."). The answer is one fixed shape, `{ v: 1, ok, message, state? }`: a refusal for a reason the person can
act on is `ok: false` with one plain line, and only a request that was never valid throws. Nothing here starts a
scheduler, confirms a job or edits one. The app side is `main/operator.ts` `scheduleAction(action, id)`, which
checks the name against the four and the id against the UUID rule before anything is sent; the answer's shape
is read back by `readScheduleAction` and pinned by digest in the desktop contract.

### Hooks in Settings and the trust dialog

**Settings ▸ Tools** has two rows after **Tool servers**, both read from the engine's answer to "what runs by itself
here" ([Hook events](../sdk/hooks.md#what-runs-by-itself-here-one-answer-for-a-program)): `namzu/hooks/list` on the
project's host, or on the app's own host when no project is open (then the list is the person's own hooks, which apply in
every folder, and the line under the heading says so). A host that does not list the method (`hooksView` in the
optional groups, which `src/main/rpc-client.ts` reads) gets the sentence "This version of Namzu cannot list hooks. Update
Namzu to see what runs by itself here." and nothing else; the switch still works from the settings the engine describes.

- **A broken config file** is said once per Settings page, in Desktop's words: the file, the line and column, and "Fix it and choose Try again." (`renderer/settings-file-error.ts` swaps the terminal's "start Namzu again" advice). Tool servers and Hooks show "Shown once your settings can be read." while the file cannot be read, and the hooks list leaves out the "Not loaded" row that would repeat the same failure. The window re-reads on Try again and on focus; a window opened on an already broken file does not watch the file until one read succeeds.
- **Run hooks** is the user-level `disableHooks` setting turned the other way round, saved through the same
  `namzu/config/set` road as every engine setting (it is left out of the plain list of Tools settings, so it is not shown
  twice or found twice by search; turning it on puts the default back, which removes the key). Where `disableHooks` was set
  by the environment (`NAMZU_DISABLE_HOOKS`), the managed file or a profile, or `hooksManagedOnly` is on, the switch is
  disabled and one line says which and where; the line reads the answer's `switches`, so it names a variable or a file
  and never invents one. Until the answer is in, the switch is left alone. The engine reads the setting again when a conversation starts, so new conversations take the change and a conversation that is already open keeps what it started with (the row says so, and so does a line that appears under the switch as soon as it is saved); `e2e/ux-hooks-view.test.mjs` shows a hook that leaves a mark stop leaving one in a new conversation after the switch is turned off, without restarting the app.
- **Hooks** lists every hook grouped by when it runs (for example "Before a tool runs", with the event name beside it),
  each as what it starts, its matcher, `if`, `once`, background and deadline options, where it comes from ("This
  folder's settings", "Your own settings", "Plugin review-bot", "Skill careful", "Agent file runner"), where to change it
  (the file's path, the plugin's folder, the skill's or the agent file's file), and its state: Runs, Off, When used (a skill
  or an agent file's hook, attached while it is in use) or Not loaded, with the engine's reason. When a switch holds
  every hook back the reason is said once above the list. A problem the readers reported sits under the event it names
  (a hook that could not be loaded is shown where it would have been) or, with no event, under the source it is about. A
  plugin's JavaScript modules are listed apart as "Code a plugin runs", named and never loaded. A folder that is not
  trusted yet says so in one line, with how many hooks wait for it. With nothing to list the row says one sentence: where
  hooks are written. The list is read when the page opens and again when the window regains focus, never under another
  project's name, and it is read-only.

Nothing in these rows runs a hook. The reader in `src/shared/hooks-report.ts` copies only the fields it knows, so an
`env` value or a header cannot reach the screen even if an engine sent one, removes control characters, and removes
credentials and queries from a line again; an entry it cannot read is counted ("could not be read, so the list may be
incomplete"), never dropped silently, and a state it does not know is shown as Not loaded, never as Runs.

**The folder trust dialog** takes what would start by itself from the same answer. A picked folder is not a project yet,
so main asks `namzu hooks --cwd=<folder> --json` as a short process of the same engine (`src/main/folder-hooks.ts`; no
host is started in the folder, and the command reads files as text and runs nothing), with a 20 second limit. The dialog
then lists, each named with its source, the hooks of the project's config files (as before), of project plugins, of project
skills (`the skill careful (when it is used)`) and of project agent files (`the agent file runner (when it runs)`), and
the entries in the folder that could not be loaded, since a guard that is lost is not a quiet folder; **Details** shows
each as `pre tool use: ./bin/guard.sh · matches Bash`, and a hook a switch turns off is listed with that reason. A hook
counts as the folder's when its source is the folder's own file, the engine holds it back until the folder is trusted, or
it lives under the folder. When the engine cannot answer (an engine that does not know the command, no answer in time, an
answer that cannot be read), the dialog's own reading of `namzu.config.json` is the fallback and the note under the list
adds "This list may be incomplete: this version of Namzu could not list every hook in the folder." (`riskySettings.incomplete`).

## Optional operator wire methods

These methods exist only under `--desktop`, and initialization advertises them.
Extensions are scoped to the child process's canonical project. They are not core
ACP methods and are not automatically installed in embedded SDK servers.

| Method | Arguments | Result |
| --- | --- | --- |
| `namzu/project/status` | none | canonical cwd and remembered trust |
| `namzu/hooks/list` | none | what runs by itself in the host's folder ([Hook events](../sdk/hooks.md#what-runs-by-itself-here-one-answer-for-a-program)); optional group `hooksView`. The Settings view asks it of the project's host, or of the app's own host when no project is open |
| `namzu/project/trust` | exact `cwd`, `confirmed: true` | updated trust; client must require an operator confirmation |
| `namzu/project/untrust` | exact `cwd`, `confirmed: true` | `{cwd, removed, trusted, stillTrustedBy?}`; removes only the trust entry that names exactly this folder. `trusted` stays `true` with `stillTrustedBy` set when an ancestor entry still covers it. Used by [Removing a project](#removing-a-project); a host that does not advertise it is simply not asked |
| `namzu/conversations/list` | optional `protect`, `idleArchivedRows`, `archivedDraftIds` | up to 100 recent project conversations, plus requested [idle archive and missing draft notices](session-storage.md#archiving-idle-conversations) |
| `namzu/conversations/history` | `sessionId`, optional `archived` state to verify | bounded text messages, text `partial`, and optional ordinary `work` v1 display snapshot. An explicit archive state also returns the conversation title, update time, and saved engine when available. |
| `namzu/conversations/archive` | exact `sessionId` | strict captured-project archive; `{sessionId, archived: true}` only for a confirmed archived journal, or `{sessionId, archived: false, missing: true}` for confirmed absence. A journal recorded under a different Namzu identity (regenerated `identity.json`) is refused with `This conversation was saved by a different Namzu identity.` and left untouched; the Desktop operator drops that sidebar row, and any restored or catalogue-only row the host reports missing, without archiving |
| `namzu/conversations/archived` | optional `offset` and `limit` (default 100) | the project's archived conversations, newest first, as rows shaped like `namzu/conversations/list`; empty in a Pal workspace; requires folder trust |
| `namzu/conversations/unarchive` | exact `sessionId` | restores one owned archived conversation (a single log append, no idle-writer gate) and returns its list row; rejects an unowned, unarchived or Pal conversation; requires folder trust |
| `namzu/conversations/rename` | exact `sessionId`, `title` (at most 200 characters) | `{title}`; names the conversation, and an empty title restores the title derived from its first message |
| `namzu/conversations/fork` | exact `sessionId`, optionally both `userOrdinal` and `expectedText` | `{id, title}` of a new owned copy, with `replied` for a prompt fork. The zero-based ordinal counts durable user messages. A prompt fork allows an empty prefix and requires the selected text to match before it creates the copy. Whole forks require existing messages. Both modes refuse an open turn or a Pal workspace. |
| `namzu/conversations/markdown` | exact `sessionId` | `{markdown, truncated}`; the strict transcript export, cut at 4 MiB of UTF-8 on a character boundary with `truncated: true` |
| `namzu/conversations/search` | `query` (2 to 200 characters), optional `limit` (1 to 50, default 20), `offset`, and `archived` (`false` by default, `true`, or `"both"`) | `{hits: [{sessionId, excerpt, archived}]}` with one hit per conversation in this project. Matches titles, replies, and tool output. Tool output matches show the tool name and withhold the output text. Needs a trusted folder. Empty for Pals. Queries and excerpts are never logged. |
| `namzu/conversations/delete` | `{ sessionId, confirmed: true }` | `{ sessionId, deleted: true }` after permanent removal of an owned, idle archived conversation and its private session data. Needs folder trust. Unavailable for Pals. |
| `namzu/mcp/servers` | `{}` | `{servers: [{name, origin, state, plugin?, detail?, reason?, fingerprint?, needsAuthorization?, hasSignIn?}], error?}`: the project's tool servers. `origin` is `your-config`, `this-project` (`namzu.config.json`), `project-file` (`.mcp.json`) or `plugin` (a remote server of an installed plugin that is on; `plugin` is the plugin's name, the Connectors table says `Plugin <name>`, and `name` is `<plugin>-<server>`); `state` is `connected` (a conversation or the latest connection check reached it), `waiting` (in `.mcp.json`, not approved), `failed` (`reason` says why; the last conversation start in this folder was refused for it) or `idle` (approved and not started yet) or `needs-setup` (a plugin's server that names a variable that is not set; `reason` says which). `detail` is a command name or a web origin, never arguments, headers or environment. `fingerprint` is on `waiting` rows only. Reads files; starts nothing; empty for an untrusted folder or a Pal |
| `namzu/mcp/approve` | `servers: [{name, fingerprint}]` | `{approved: [name]}`: records the approval the way `namzu mcp approve` does (a plugin's server goes to the `plugins` section of the approvals file, and a conversation that is open starts it now), bound to the entry as listed (an entry that changed since stays waiting) |
| `namzu/mcp/login` | exact `name` | `{attemptId, kind: 'url', url, expiresAt}` for the system browser. The project host handles the callback and keeps credentials in its URL-scoped store. |
| `namzu/mcp/login/status`, `namzu/mcp/login/cancel` | exact `attemptId` | `{state, reason?}` for an attempt owned by the host. Cancellation closes its callback listener. |
| `namzu/mcp/test`, `namzu/mcp/logout` | exact `name` | Test checks the named server and returns `{state}`. Sign-out removes its saved authorization and returns `{removed}`. These actions and sign-in require the current approval for a waiting project or plugin server. |
| `namzu/project/git` | `{}` | `{branch, subject}` for the host folder, or `null` when untrusted, not a repository, git is missing or slower than 3 s. `branch` is `null` on a detached HEAD, `subject` is the last commit's first line (200 characters). Runs `git -c core.fsmonitor=false --no-optional-locks` with no shell, `GIT_OPTIONAL_LOCKS=0`, a 64 KiB output cap and a 15 s cache per folder |
| `namzu/limits/refresh` | `{}` | `{providers: [{provider, label, kind, plan?, windows?, credit?, spend?, asOf?}]}`: what each provider in use says about its account ([Usage limits](usage-limits.md)); optional group `limits`. A provider that has to be asked is asked at most once a minute; one whose numbers ride on responses already made costs no request. The same shape is sent as the host-level notification `namzu/limits` after a turn when it changed |
| `namzu/project/commit-preview` | `sessionId`, `paths` (the files the conversation changed) | `{files: [{path, state, fingerprint}], otherDirty, skippedSecrets, skippedLocalSettings?, branch, detached, suggestedMessage, messageSource, blocker?}`; optional group `projectCommit`. Reads git; asks the small model once for the message; nothing is written |
| `namzu/project/commit` | `paths`, `message`, `fingerprints` | `{ok: true, hash, subject}`, or `{ok: false, reason}` with git's own words (a hook, no identity, a changed file, an untrusted folder). Commits only the named files, never pushes or skips a hook |
| `namzu/project/changes` | `{}` | `{files, truncated}` of the working tree against HEAD, or `null` when untrusted or not a repository (a timeout is an error, never an empty list). Each file is `{path, status, added, removed, oldPath?, binary?}` (a renamed binary file stays `renamed` and carries `binary: true`) with `status` one of `modified`, `added`, `deleted`, `renamed`, `untracked`, `binary`, paths relative to the host folder. At most 2,000 files, then `truncated: true` |
| `namzu/project/diff` | exact `path` | `{before, after, binary, truncated}`: the file in HEAD and in the working tree, `null` for a side that does not exist, `binary: true` for NUL bytes or invalid UTF-8, `truncated: true` over 2 MiB. Requires folder trust; the path is confined as the file panel's are |
| `namzu/conversations/input/status` | exact `sessionId`, optional `scopeId` | current or retained closed prompt scope, `available`, and input IDs classified as `pending` or `delivered` |
| `namzu/conversations/input` | exact `sessionId`, `scopeId`, `inputId`, text `prompt` | idempotent current-turn admission receipt; differing text under the same input ID is refused |
| `namzu/pals/delete` | exact `id`, `expectedRevision` | `{id, deleted: true}` after exact-revision terminal publication; retained data is not erased |
| `namzu/harnesses/release` | `engine` (`codex-cli` or `claude-code`) | `{released: true}`; ends the idle engine servers this connection keeps (the Codex app-server that discovery parked) so the engine's program can be replaced on disk, without touching a running conversation. Used by [engine updates](#updates-to-the-programs-namzu-works-with); a host that predates it answers `-32601` and the update goes on |
| `namzu/providers/status` | optional `sessionId` | safe configured provider metadata and saved default; an external engine's row also carries an optional `identity`, a short hash of the installed build, that the stored model list is keyed by; an optional `auto: { active }` appears only when the user config has a `routing` block and the conversation is not a Pal's or an external engine's (see [Auto model routing](auto-model-routing.md)) |
| `namzu/providers/models` | `provider`, optional `sessionId` | configured provider catalogue; `{ models: [{ id, label, note? }], notice }`, with at most 4,096 actual listed rows; unavailable selections and failed lists have explicit notices; an external engine's reply may add `timings` (spawn, initialize and model-list milliseconds of the start it waited for) |
| `namzu/providers/select` | `sessionId`, `provider`, optional `model` | checks access and supported wire before replacing a session-local choice; active work blocks changes |
| `namzu/providers/select_auto` | `sessionId` | makes Auto (per-task model routing) what the conversation runs on, with the same active-work and Pal guards as `select`; a hand-picked model through `select` ends it. Without a `routing` block it is refused in plain words |
| `namzu/providers/settings` | `provider`, `model`, optional `sessionId` | exact supported effort choices/default or a safe notice, without creating a session |
| `namzu/plugins/list` | optional `sessionId` | bounded installed or live plugin inventory and whether it can be changed. Each entry may also carry `skills` (`{ name, description }`, the name as typed, `<plugin>__<skill>`), `servers` (`{ name }`), `author` and `updatedAt` (the manifest file's time), all read from the manifest and the shipped `SKILL.md` files, so no plugin code runs; at most 100 skills and 100 servers per plugin. An entry that an install record names also carries `id`, `marketplace`, `layout`, `installed` (the scopes it is installed at), `findings` (counts by level) and, once `update_check` found a newer version, `updateKnown`. A plugin installed here by an install record that the plugin folders do not hold is added as a row too (`status` `installed`, `startupEnabled` from the saved record), so it lists with no conversation open |
| `namzu/skills/catalog` | none | every skill the Customize page lists: `{ skills: [{ name, description (at most 1,024 characters), tier, place, plugin?, state, updatedAt?, fileCount, uses7d?, lastUsedAt?, uses?, removable }] }`. `place` is `built-in`, `user`, `user, shared`, `project`, `project, shared`, `project, legacy` or `plugin`; `state` is `on`, `name-only`, `user-only` or `off`, the one the terminal `/skills` screen shows; use comes from `skill-usage.json`; `removable` is true for the user and project tiers only. A folder that is not trusted lists no project skills and no plugin skills; a Pal is refused. Optional group `skillsCatalog` |
| `namzu/skills/files` | `name` | `{ files: [{ path, size }] }`: the files of one skill's folder, relative `/` paths, at most 200, with no dot-folder and no link that leaves the folder. A skill a plugin ships has no folder here and is refused. Optional group `skillsCatalog` |
| `namzu/skills/read_file` | `name`, `path` | `{ text, truncated }`: one text file of a skill's folder, cut at 256 KiB. The path must be relative, with no `..`, NUL, drive or absolute form, no dot-folder part, and its real path must stay inside the skill's folder; a file with NUL bytes is refused as not text. Optional group `skillsCatalog` |
| `namzu/skills/stage` | `paths` (1 to 20 absolute paths, from the app's file dialog or a drop) | `{ stageId, items: [{ fileName, kind (file or folder), name?, description?, files?, bytes?, findings, grants, scripts, collides? (the places, user and project, that already hold this name), error? }], expiresAt }`: reads each input and checks it with the rules `namzu skills add` uses, and writes nothing. A bad input is an item with `error`; the rest are kept. What was read stays in the host's memory for ten minutes, at most four stages (a fifth drops the oldest), at most 64 MiB of unpacked files in one stage (an item past it is an item with `error`) and 128 MiB across all stages (the oldest stage goes first). Optional group `skillsManage`; a Pal is refused |
| `namzu/skills/install` | `stageId`, `scope` (`user` or `project`), `replace` (names), `accept` (names) | `{ results: [{ name, outcome (added, replaced or failed), path?, error? }], note }`: writes the staged skills, each independently. A name already in the place fails unless it is in `replace`; a skill that can run commands fails unless it is in `accept`. A name that is in neither the stage nor the lists, or a stage whose digest no longer matches what was shown, is refused with `What it does changed. Read it again.`; an expired stage with `This was shown a while ago. Choose the file again.`. The stage is used once. `project` needs a trusted folder. Optional group `skillsManage` |
| `namzu/skills/create` | `name` (64), `description` (1,024), `instructions` (64 KiB), `scope`, `replace?` | `{ outcome: created, exists or failed, path?, error?, note? }`: the same checks and writer as `namzu skills create`; `exists` when the name is taken and `replace` is not true. Optional group `skillsManage` |
| `namzu/skills/change` | `name`, `tier` (`user` or `project`), `action` (`read`, `edit` or `copy`). Edit adds `markdown` (128 KiB) and `revision`. Copy adds `copyName` | Read returns `{ outcome: "read", markdown, revision }`. Edit and copy return `{ outcome: "edited" or "copied", name }`. Refuses stale edits and occupied copy destinations. Optional group `skillsChange` |
| `namzu/skills/remove` | `name`, `tier` (`user` or `project`) | `{ outcome, backup?, error? }`: moves the skill's folder to `$NAMZU_HOME/backups/skills/` as `namzu skills remove` does; `outcome` is `removed` or the reason in `error` (`not-found`, `refused` for a built-in or plugin skill, `unsafe` for a link). Optional group `skillsManage` |
| `namzu/marketplaces/preview` | `source` | `{ source, kind, remote, description?, notice, blocked? }` or `{ error }`: what an address would be, read from its text alone by the parser `namzu plugin marketplace add` uses (no network, nothing written). `remote` is true for `owner/repo[#ref]`, an `https://` repository or `marketplace.json` address or a Git address (`user@host:path`); `description` is a plain sentence (`Will add github.com/acme/tools (default branch)`); `blocked` is set only when `plugins.blockedMarketplaces` matches the address, with the same normalisation as the command. Optional group `pluginsManage`; a Pal is refused |
| `namzu/marketplaces/review` | `source`, optional `opId` | `{ name, owner?, plugins, notInstallable, commit?, digest? (sha256 of the catalog file, the pin for an https address), ref?, existing? (same or other), warnings }`: reads a marketplace the way `add` does (fetched aside for a repository or an https address, a blocked address refused first) and keeps nothing, so the person sees the owner, the plugin count and the commit before anything is placed. Its own optional group `marketplaceReview`, so an engine without it leaves the app unable to add and plugin management otherwise intact. |
| `namzu/marketplaces/add` | `source`, `scope` (`user`, `project` or `local`), `accepted` (`marketplace-v1`, the notice the person read), optional `commit` (the commit the review showed: a repository that fetches at another one, or at none, is refused), optional `digest` (the review's catalog digest: a changed catalog is refused), optional `opId` | `{ name, plugins, outcome (added, declared or already-added), warnings }`: the same checks and records as the command, through the same functions (`integrations/plugins/remote-marketplace.ts`): a folder or a `.json` file on this computer, or a repository or https address, which is fetched aside through the fetch module (phases `checking`, `downloading`, `reading` on `namzu/ops/progress`; `namzu/ops/cancel` kills Git or drops the download and removes the staging folder), read, and only then moved into place with the desktop's consent record (`by: desktop`, `marketplace-v1`, the pinned commit). A blocked address is refused before any fetch; the name rules, a changed place and a repository that is not a marketplace are refused with the command's sentences; `warnings` also carry Git LFS pointers, submodules and plugins that cannot be installed here. There is no `--ref` or `--sparse`: put a ref in the address (`owner/repo#v1`). `project` and `local` need a trusted folder. Group `pluginsManage` |
| `namzu/marketplaces/list`, `/available`, `/update`, `/remove` | none; `marketplace`; optional `name` and `opId`; `name` and `confirm: true` | `{ marketplaces: [{ name, source, kind, lastUpdated?, autoUpdate, plugins, installed, problem? }], declaredByProject, problems }`; `{ marketplace, plugins: [{ name, id, description?, version?, author?, installable, reason?, installedAt }], warnings }` (at most 500, with why one cannot be installed here); `{ results: [{ name, outcome (updated, up-to-date, pinned or failed), plugins?, error?, message? }] }` (a repository or https marketplace is fetched aside and replaced, a marketplace pinned to a commit is not fetched, a blocked one is `failed`, and a newer plugin version it names marks that plugin `updateKnown`; a folder or file is read again); `{ outcome: removed, name, removedPlugins }`: removing a marketplace uninstalls its plugins (their data is kept) and never touches the marketplace's own folder |
| `namzu/plugins/stage` | `path` (absolute: a folder, `.zip` or `.plugin`, from the app's dialog or a drop), optional `opId` | `{ stageId, name, version, expiresAt }`: copies the plugin aside into the engine's staging folder and reads it there, so what is shown is the copy that would run. A link, a missing path or an archive the safety checks refuse is an error. At most four stages, ten minutes each; an expired or dropped stage's copy is removed. Group `pluginsManage` |
| `namzu/plugins/plan` | `id` (`name@marketplace`) or `stageId`, `scope`, optional `opId` | `{ planId, digest, id, name, version, layout, scope, components: { skills, commands, agents }, surface, findings, warnings, preview, installed?, loadingOn, expiresAt }`: the consent surface of the command line's install preview and its digest. `surface` lists every kind of thing the plugin runs: `hooks`, `fileHooks`, `mcpLocal` (the names of its environment variables, never their values), `mcpRemote` (origin, transport, `sendsEnv`, the header names), `modules` (a hook module, with what it declares or why it is refused), `allowedTools`, `scripts` (the first 100, with `scriptsTotal`) and `unpinnedDownload`. Runnable text is sent whole; a plugin with a runnable string over 2000 characters or a list over 100 rows is refused instead of cut. `preview` is the command's own text, ending `Surface: sha256:<digest>`. A name clash or a refusal is an error with the command's sentence. Nothing is installed. At most four plans, ten minutes each. A catalog entry that names a repository or an https archive is fetched into the staging folder first (phase `downloading`), after the block list is checked; the digest flow is the same, and `namzu/plugins/update` refuses a plugin that kept its version while its files changed |
| `namzu/plugins/install` | `planId`, `digest`, `scope`, `consent: true`, optional `enableLoading`, `opId` | `{ id, outcome (installed or already-installed), loading (on or off), message, notes? }`: installs what `plan` showed, once. The digest must be the one shown (`What it does changed. Read it again.` otherwise), the scope the one planned (`Read it again for this place before installing.`), and the host recomputes the digest from the staged files and refuses a copy that changed since. A plan that expired or was used is `This was shown a while ago. Choose the plugin again.`. `enableLoading` turns `plugins.enabled` on as `--enable-loading` does. `project` and `local` need a trusted folder. The message ends `It loads in new conversations.` |
| `namzu/plugins/enable` | `id`, `scope`, `enabled` | `{ outcome (enabled, disabled or unchanged), id, scope, effective: { enabled, by? }, loading, note }`: writes the saved yes or no in that scope's settings file, as `namzu plugin enable` and `disable` do. `set_enabled` stays the per-conversation switch and keeps refusing while a conversation runs |
| `namzu/plugins/update_check` | `id`, optional `opId` | `{ id, current, latest, upToDate, changesExecutable }`: for a plugin from a repository or https marketplace it first refreshes that one marketplace (a network step the person asked for; no other marketplace is touched), then reads the plugin's source again (fetched when the entry is a `github`, `url`, `git-subdir` or `archive` source), compares it with the install record and changes nothing; the list then marks the row `updateKnown`. A plugin that kept its version while its files changed is refused with the command's sentence |
| `namzu/plugins/update` | `id`, optional `acceptDigest`, `opId` | `{ outcome (updated, up-to-date or needs-consent), id, from, to, message?, digest?, changes?, surface?, preview? }`: nothing that runs changed means no new yes; otherwise the answer is `needs-consent` with the digest, changes and surface, and nothing is written until the call comes back with `acceptDigest` equal to it |
| `namzu/plugins/uninstall` | `id`, `scope`, `deleteData?`, `confirm: true` | `{ outcome: uninstalled, id, scope, dataKept, dataDeleted, remaining }`: as the command; the plugin's data is kept unless `deleteData` |
| `namzu/ops/cancel` | `opId` | `{ cancelled }`: stops the step the app named with that `opId` at its next check, before anything is written. A step that has an `opId` announces its phase as the notification `namzu/ops/progress` (`{ opId, phase: checking, downloading or reading }`). The `opId` is 8 to 64 letters, digits, `_` or `-` |
| `namzu/plugins/set_enabled` | `sessionId`, `name`, `enabled` | changes one loaded plugin in an idle conversation and returns its inventory |
| `namzu/agents/list` | `{sessionId}` | lists the conversation's children and any current status |
| `namzu/agents/read` | `{sessionId, childSessionId, cursor?}` | returns up to 50 read-only transcript messages and their work, with a numeric `nextCursor` when more messages are available |
| `namzu/agents/stop` | `{sessionId, childSessionId}` | requests cancellation of one live child and returns `{stopped}` |
| `namzu/tools/image` | `{sessionId, toolCallId, index}` | reads an image from an owned conversation in a trusted folder and returns `mediaType` and base64 `data`. The index is the one reported on the completed call. |
| `namzu/tools/output` | `{sessionId, turnId, toolCallId, byteOffset?}` | reads up to 64 KiB from an owned shell result in a trusted folder and returns `text`, `totalBytes`, `nextByteOffset` and `completeness` (`full`, `partial` or `expired`). Continue at the returned offset. Offsets are UTF-8 byte positions and must fall at character boundaries. |
| `namzu/turns/undo-status`, `namzu/turns/undo-preview`, `namzu/turns/undo` | see [Turn undo](turn-undo.md#acp-methods) | per-reply file undo, used by [Undoing a reply](#undoing-a-reply) |
| `namzu/turns/redo-preview`, `namzu/turns/redo`, `namzu/turns/rewind` | see [Turn undo](turn-undo.md#acp-methods) | redo a reply and restore files to a prompt boundary |
| `namzu/session/context` | `sessionId`, optional `detail` (`summary` or `full`) | where the conversation's context window goes: the [context panel](#context-panel)'s answer, or `null` before the engine has reported a window. Optional group `contextPanel` |
| `namzu/session/set-permission-mode` | `sessionId`, `mode` | sets the mode of the reply running now, so its next call is decided under it, and records the change; `{ mode, applied: 'now' }`, or `applied: 'next-message'` when no reply runs. Refused with the reason when the settings close the mode. See [changing the mode while Namzu is working](permission-modes.md#changing-the-mode-while-namzu-is-working). Optional group `livePermissionMode` |
| `namzu/session/revoke-browser` | `sessionId`, `app` | the person took a browser's click-and-type yes back in the app; the engine drops its own grant for that browser so it asks again; `{ revoked }` (whether it was held). Optional group `browserRevoke` |
| `namzu/session/answer-question` | `sessionId`, `requestId`, `answer` | the person's answer to a question the agent asked (see [Question notices](#question-notices)): `{ kind: 'answer', selectedOptionIds: [], answers: [{ questionId, selectedOptionIds, freeText? }] }`, `{ kind: 'skip' }` or `{ kind: 'abort' }`; `{ answered: true }`. Refused when the question is no longer open (answered, the turn stopped, another conversation's). Optional group `questionAnswer` |
| `namzu/jobs/list` | `sessionId` | this session's jobs; an ended job carries `exitedAt` (epoch milliseconds), which Desktop passes to the window as `completedAt` |
| `namzu/jobs/read` | `sessionId`, `jobId` | retained chunk, offsets and dropped-byte count |
| `namzu/jobs/stop` | `sessionId`, `jobId` | stopped job |

The desktop main process wraps these for the renderer. Host-backed rename, fork and Markdown export require a trusted folder, a host that advertises the methods, and an ordinary Namzu-engine conversation. For an external engine, `renameConversation` keeps a local title in `desktop-conversations.json` and overlays it on the project catalogue. An empty name clears the override. Both rename paths emit `conversation-updated`. `setConversationPinned` is desktop-local: it stores `pinned: true` on the saved conversation view (the strict validator accepts only `true`, never on a Pal conversation), keeps it across catalogue refreshes and emits `conversation-updated`. `forkConversation` refuses a conversation that is running, queued, awaiting review or never prompted, registers the copy in the same project with the source's draft settings and model choice (its history loads when it is first opened) and returns its view. A prompt fork takes a displayed user position and message ID,
checks them against the current conversation and journal, and includes
`composerText` in the returned view. Main saves that text as the new conversation’s
draft before the renderer opens it. The history route accepts
`includeForkPositions: true` to report durable user ordinals for this check.
`projectGit` returns `null` for an untrusted folder, a Pal workspace, an older host or any host error. The window-owner checks match the other session-scoped handlers: the calling window must own the conversation.

### Host terminals

`namzu acp --desktop` owns pseudo-terminals for the Desktop: the CLI host process, not the Electron main process, so a terminal is started, killed and cleaned up where the session lifecycle already lives, and the SDK stays free of native code. The Desktop is a view of them. The ten methods and two notifications below are advertised at initialization (`RuntimeClient.supportsTerminals()` is true only when the host answers all ten); a host that predates them answers `-32601`. Terminals are scoped to the connection's project folder: a terminal starts in the project folder or below it, and every one is ended when the connection closes.

| Method | Arguments | Result |
| --- | --- | --- |
| `namzu/terminal/status` | none | `{available, reason?, platform, limits}`; `available: false` carries why (the binding is not installed, or fails to load) |
| `namzu/terminal/create` | `cols`, `rows`, optional `cwd`, `command`, `args`, `env`, `title` | `{terminal}`. No `command` runs `$SHELL` (`ComSpec` on Windows). `env` maps a name to a value, or to `null` to remove it from the host's environment; `ELECTRON_RUN_AS_NODE` is removed unless asked for, so a shell does not turn Electron programs into plain interpreters. At most 16 terminals; ended ones make room |
| `namzu/terminal/list` | `{}` | `{terminals}` with id, pid, title, cwd, command, args, size, `status` (`running` or `exited`), `exitCode`, `signal`, `offset` and `writerHeld` |
| `namzu/terminal/attach` | `terminalId`, `viewerId`, optional `fromOffset`, `writer`, `force` | `{terminal, mode, screen, data, start, end, writer, truncated}`. `replay` mode: the view keeps what it drew and appends `data`, which starts at its own `fromOffset`. `snapshot` mode (no offset, or an offset older than the ring): the view resets, writes `screen` (serialized by a headless emulator, at most 1,000 scrollback rows and 2 MiB) and then `data`. Live notifications continue at `end` |
| `namzu/terminal/detach` | `terminalId`, `viewerId` | `{}` |
| `namzu/terminal/write` | `terminalId`, `viewerId`, `data` (at most 65,536 characters) | `{written}`; only the view holding the keyboard may write |
| `namzu/terminal/resize` | `terminalId`, `viewerId`, `cols` (1 to 500), `rows` (1 to 200) | `{}`; keyboard holder only; the program and the host's screen are resized together |
| `namzu/terminal/ack` | `terminalId`, `offset` | `{}`; output delivered so far |
| `namzu/terminal/kill` | `terminalId` | `{}` once the whole process tree has ended; the terminal stays listed, ended, with its last screen |
| `namzu/terminal/close` | `terminalId` | `{}`; ends it if running and forgets it |

Output is announced as `namzu/terminal/data` (`{terminalId, offset, data}`, at most 16,384 characters, never splitting a surrogate pair) and `namzu/terminal/exit` (`{terminalId, exitCode, signal?}`, after the last output). Offsets count UTF-16 code units of everything the program printed and only grow, which is how the Desktop's `TerminalHostClient` (`src/main/terminal-client.ts`) drops a chunk it has, cuts an overlap, and reports a **gap** so its owner re-attaches from the offset it has. Chunks are coalesced per event-loop turn, and nothing is announced while no view is attached. The host keeps the last 1 MiB of output per terminal for replay.

**A snapshot is drawn at the host's size.** The Desktop's attach answer also carries the `cols` and `rows` of the host's screen. A view that restores a snapshot sizes its emulator to those first, writes the screen, and only then fits itself to its pane (a view that holds the keyboard resizes the host; a watching or ended one just refits). Drawing the snapshot at the pane's own width left the cursor and the wraps of a long first prompt where the program did not expect them, and the Windows console's repaint on the first resize then wrote the first command over the prompt's `>`. Output after the snapshot is unaffected. Covered by `renderer/terminal-attach.test.ts` and the emulator-level `terminal/__tests__/screen.test.ts`.

One view holds the keyboard at a time. `attach` with `writer: true` takes it when it is free; a second claimant is refused (`Another view is typing in this terminal.`) unless it passes `force: true`. Flow control keeps a fast program from outrunning a slow view: with a view attached, the program is paused when more than 512 KiB is announced and not acknowledged, and resumed below 128 KiB, or when the last view detaches. The Desktop acknowledges in 64 KiB batches.

**Killing a terminal ends its whole process tree.** On Linux and macOS the program leads its own session, so its process group is signalled (hang-up, then kill after a grace). A program that detached itself (`nohup`, `setsid`) is no longer in that group, so the host lists the program's descendants first (`/proc` on Linux, `ps` elsewhere) and kills those still running once the terminal has ended. Every program started in a terminal also inherits `NAMZU_TERMINAL_ID`, set to the terminal's id (a request cannot set it to another value). On Linux, once the terminal has ended, the host also kills every process of this user whose starting environment still carries that id, read from `/proc/<pid>/environ`: this reaches a program that left the tree before anything could walk down to it, such as `setsid` started from an interactive shell, which forks and exits at once. This also ends a background service first started from that terminal (a `tmux` server, an agent such as `ssh-agent`) even if another terminal now uses it: start what must outlive a terminal outside it. The scan reads at most 64 environments at a time, one pass per closed terminal. A process caught inside `exec` reads as an empty environment for a moment, before its new program's environment is set up, so an empty read is read again up to five times, yielding in between, before it is believed; a process whose environment really is empty cannot carry the id anyway. On macOS only the descendant walk runs, so a program reparented that early is not found there; Windows programs get no extra variable. A terminal's folder is checked after links are resolved, so a link inside the project that leads out of it is refused. On Windows the console session's process list is ended through the binding, with `taskkill /T /F` as the forced step. The binding's Windows kill path forks a helper that prints `AttachConsole failed` to the inherited standard error whenever the session is already gone; the host re-forks that one helper with a piped standard error, so the line never reaches the Desktop's diagnostic channel.

**Starting the bundled CLI in a terminal on Windows.** The Electron executable is a Windows-subsystem program, and on a pseudo-console it behaves differently from `node.exe`: started directly as the terminal's program (`command` = the executable, `ELECTRON_RUN_AS_NODE=1`) it exits 0 and prints nothing; started through `cmd.exe` (`command: "cmd.exe"`, `args: ["/d", "/c", <executable>, <script>, …]`, no nested quoting) it prints, `process.stdout.isTTY` is true, but `process.stdin` is not the console, so the interactive screen could not read a key. The interactive screen therefore opens the console input device (`\\.\CONIN$`) as its input when, and only when, it runs on Windows with a terminal for output and none for input (`src/tui/console-input.ts`); every other launch keeps `process.stdin`. Measured on Windows 10 with Electron 44.5.1 against the staged CLI runtime: a terminal started as `cmd.exe /d /c electron.exe tui-entry.mjs --provider … --model … --effort high --permission-mode plan` showed the chosen model, `Plan (read-only)` and the effort notice, and accepted typed keys through `namzu/terminal/write`. Turkish text round-trips through `cmd.exe` after `chcp 65001` (`ğüşöçı İ` echoed intact); Windows PowerShell 5.1 drops a typed `İ`, so the default shell is `pwsh.exe` when installed, else `cmd.exe` with `chcp 65001`.

`node-pty@1.1.0` (N-API, no rebuild for Electron) is an **optional** dependency of `@namzu/cli`. It ships Windows and macOS binaries and compiles on Linux at install time; if that fails, everything else works and `namzu/terminal/status` reports `available: false`. Requests are validated on the host (`packages/cli/src/terminal/protocol.ts`: closed shapes, bounded sizes, a `__proto__` environment name is data) and every answer and notification is validated again by the Desktop (`src/shared/terminal-protocol.ts`); a test fails when the two files' method names or limits drift. The host's terminal command and the Desktop's Namzu engine terminals share one recipe: the bundled CLI is the program (`process.execPath` with `ELECTRON_RUN_AS_NODE=1`), with the [launch flags](launch-flags.md) for the composer's choices.

### Usage and compaction notices

The shared protocol bridge says nothing about how full a conversation is or that it is being compacted, and that stays so for every other client. Under `--desktop` only, the host announces both itself as one `namzu/session/usage` notification per conversation (`src/commands/desktop-usage-feed.ts`). It is sent without any request and needs no negotiation: a client that does not know it ignores it.

| Field | Meaning |
| --- | --- |
| `sessionId` | the conversation, as the client opened it |
| `contextTokens` | size of the conversation the model is sent now, in tokens; falls after a compaction |
| `contextWindowTokens` | the most the model accepts; absent when the engine resolved none |
| `contextMeasuredBy` | `provider` when counted by the provider, `estimate` otherwise |
| `cost` | cost so far in US dollars; present only when every token was priced and the total is above zero |
| `compaction` | `started` when a pass begins, `finished` when it ends (also when clearing old tool results made room), `failed` when it changed nothing |
| `tokensBefore`, `tokensAfter` | the size the pass started from and ended at, when known |

A field the engine did not report is left out, never sent as zero. Usage notices are coalesced to at most one per conversation every 400 ms (the first goes at once, a burst ends with one carrying the latest numbers); compaction notices are never delayed. Compaction that runs while no turn is open (the idle pass) is not announced.

### Computer frames

Under `--desktop` only, the host sends one `namzu/session/computer-frame` notification for each `computer_use` call that returned a screenshot (`src/commands/desktop-computer-feed.ts`, mirrored by `packages/desktop/src/shared/computer-protocol.ts`): the session id, the tool call id (`toolUseId`, the call row's own), the screenshot id, the call's words, the application when it could be told, the picture as base64 PNG (at most 720 pixels on its longest edge) and, for a click, where it landed as fractions of the picture. A frame that does not read, is not a PNG or is over 800,000 characters is dropped. A client that does not know the notification ignores it, and the model's own screenshot is unchanged.

### Question notices

The shared protocol bridge has one request a client answers (a yes or a no to a batch of calls), and an answer to "which of these?" is not one. So under `--desktop` the host says a question the agent put to the person as a `namzu/session/question` notification, `{ sessionId, requestId, question }` (the kernel's question as it parked: a lone question, or `questions` with one item per question, each with `id`, `question`, `header`, `options`, `multiSelect` and `allowFreeText`), and the app answers with `namzu/session/answer-question`. When the question can no longer be answered (the reply was stopped, the tool stopped waiting) the host says `namzu/session/question-closed`, `{ sessionId, requestId }`. Both names and the method are mirrored in `packages/desktop/src/shared/question-protocol.ts` with `src/commands/acp-desktop-question.ts` (listed in the desktop contract inventory), and the app reads every field bounded: at most twelve questions of twenty-four options, labels of 300 characters, own words up to 4,000, and a notice that does not read is not drawn. A question the app cannot show (no such conversation, a Pal's, not running) is answered "skip" at once, so a turn is never held for a card nobody sees. On the engine side `createQuestionRelay` holds each question until the app answers or the turn (or the caller waiting on it) stops: a stopped turn is `abort`, a caller that gave up is `skip`, and an answer that does not read is not an answer. A lone question's answer is lifted to the top level the kernel reads it from. The same function serves a reply resumed after a pause, so a resumed turn can ask too. The screen question of computer use keeps its own card over the permission request.

### Outcome notices

Under `--desktop` only, the host also sends one `namzu/session/outcome` notification when a turn ends (`src/commands/desktop-outcome-feed.ts`), without any request. It is read from the final `turn_completed` or `turn_failed` event's settlement, which carries the kernel's turn outcome record, and a turn that recorded none sends none. A client that does not know it ignores it.

| Field | Meaning |
| --- | --- |
| `sessionId`, `turnId` | the conversation and the turn |
| `verdict` | `unchanged`, `checked`, `stale`, `failing`, `inconclusive`, `unchecked` or `unknown`, as in [Turn outcome](../sdk/turn-outcome.md#the-verdict) |
| `line` | the terminal's end-of-turn wording for the record; absent when it has nothing to say (nothing changed, no check failed) |
| `changed` | how many files the turn's write tools changed |
| `outcome` | the record itself, as the kernel bounded it |

Desktop admits `verdict`, `line` (one line of at most 500 characters, control characters turned into spaces) and `changed`, and drops the rest; a notice that does not read, or names a conversation another connection owns, is ignored.

### Title notices

Under `--desktop` the host names each new conversation with the small model (`src/commands/desktop-title-feed.ts`, the same request and rules as the terminal's `ai-title.ts`). Beside the conversation's first turn it asks once for a title of two to five words in the language of the person's first message (the request says so in words, whatever language the rest of the prompt is in), saves it as a derived title (a name the person chose is never replaced) and sends one `namzu/session/title` notification, `{ sessionId, title }`, at most 60 characters. Desktop replaces the first words of the message in the sidebar and the header with it only while the title is still those words; a rename the person made in the meantime stays. If the request fails nothing is sent and the first words stay.

### Working-tree changes

`namzu/project/changes` and `namzu/project/diff` back the Changes view's "Uncommitted changes" scope. They run only in a trusted folder and read, never write. Git runs with no shell as `git -c core.fsmonitor=false --no-optional-locks` and `GIT_OPTIONAL_LOCKS=0`, a 10 s timeout and a 1 MiB output cap per call, with `--no-ext-diff --no-textconv`, so repository configuration cannot run a program. The list comes from `diff --numstat -z --find-renames HEAD` (binary files are `-\t-`) and `diff --name-status` for the status letters, with `--relative` so paths are relative to the host folder and changes outside it are left out. In a repository with no commit yet it compares against git's empty tree. Untracked files come from `ls-files --others --exclude-standard -z`: the first 200 are read and counted as added lines (text only, at most 2 MiB each, never through a link); the rest are listed as new with no count.

`namzu/project/diff` validates the path as text first (no absolute path, drive letter, backslash on Windows, control character, `..` or `.git` segment), then resolves links and requires the real file to be inside the folder and not under `.git`, a regular file and at most 2 MiB. The "before" side is `git cat-file blob HEAD:./<path>`, which refuses a directory (a renamed file is read from its old path); the "after" side is the working file, absent for a deleted one. Either side being binary or over the cap returns no text for both. Desktop's `projectChanges` and `projectDiff` need a trusted, ordinary project and a host advertising both methods, check every field of the answer, and return `null` (changes) or refuse with a plain sentence (diff) otherwise.

The additive ordinary history `work` snapshot has `v: 1`, a receipt-completeness
`partial` flag, and arrays `messages`, `turns`, and `tools`. Message anchors carry
the retained row index, actual message/turn IDs and journal order. Turns carry
the actual user-message identity, terminal classification and optional recorded
runtime duration. At most 100 selected tool receipts carry actual turn/call IDs,
latest-attempt order, name, outcome and an optional recorded public presentation.
Each presentation is cloned from known fields and bounded to 32 KiB, with a
128 KiB aggregate view limit. Text bounds remain unchanged. Missing legacy or
oversized details are explicit; raw inputs, structured spills and opaque
reasoning are excluded. The same strict owned snapshot supplies messages and
receipts; folded replacements and compaction determine which identities survive.
An unfinished historical action is Interrupted, never a restored running action
or approval. Pal friend-chat filtering and its history wire remain unchanged.

The native main process owns these methods. Its preload exposes only named UI
actions, and checks the requesting registered window, exact web contents,
main frame and renderer URL. Node integration is disabled, context isolation
and renderer sandboxing are enabled. Arbitrary renderer navigation,
`window.open` and webview attachment remain blocked. Detachable workspace
windows are created and registered explicitly by main under the same policy.
The built UI has a restrictive
content policy. Model and tool text is rendered as text, never executable HTML.

## Current scope

The preview covers local projects, conversation history, tab groups, split panes,
detachable native windows, formatted replies,
tool review, model settings, attachments, plugin inventory, message queues,
background shells and persistent Pals with local virtual computers. Each computer
runs its installed browser, terminal and Files applications; its live desktop
supports exclusive operator control. Remote hosts, native release packaging and
auto-update are not offered in this preview. Source comparisons and validation
receipts are in `research/runtime-desktop-20260930/`.

## First paint

Until the first list of projects has arrived the sidebar shows a quiet placeholder bar under
*Projects* instead of "Use + to add a project.", and a placeholder bar under *Pals* instead of
"Loading…", so a hint about an empty list never sits beside a list that is still loading. The
welcome page, which has no project, Pal or conversation, draws no "Workspace / Start a conversation"
breadcrumb above its heading.

## While a reply is running

Desktop follows the terminal's working surface (see [Terminal design](terminal-design.md)).

**Messages typed while Namzu replies.** Enter sends the text into the running reply: the CLI host
(`namzu/conversations/input`) hands it to the turn at its next model request. Tab, or the queue icon beside
the model, holds it for after the reply instead. Both wait **at the end of the conversation**, drawn as the ordinary right-aligned message bubble
(`pending-tail.tsx`, mounted by `Transcript` after the last message and above the working row): one bubble per
message in the order it will be used, the messages sent into the reply first and then the held ones. Nothing
is drawn in or above the message box. Under each bubble are quiet, always visible **Send now**, **Edit** and
**Remove** actions; a message already sent into the reply offers none of them, because it cannot be taken back and Send now has nothing left to do. The
"Sending to this reply" and "After this reply" notes are the bubble's tooltip and read by a screen reader; a
"Waiting" or "Delivery not confirmed" note is shown as text. Send now hands that message to the running reply
at its next step without stopping it (`operator.sendNow` sends it through `namzu/conversations/input` under
its own id, so the bubble keeps its place and its note becomes "Sending to this reply"). Every message held
ahead of it goes along, in order; the ones behind it still wait. A message already in the reply is left
alone. Where live input is not available (a Pal conversation, another engine, an engine that does not offer
it, a closed live scope, or a held message with files) Send now stops the reply and runs that message at
once instead, as it did before. Edit turns
the bubble into an inline editor (`operator.updateQueued`): Enter saves, Shift+Enter adds a line, Esc cancels,
and the message keeps its place. Up in an empty message box opens the newest held message the same way (Alt+Up
still pulls it into the box). A waiting message is not part of the history (`thread.messages`, undo and the
context never see it): the row list comes from `pendingMessages(thread)` over `thread.liveInputs` and
`thread.queuedItems`, which the engine host's queue and log own. When the model receives a message (the
`live-input` event) or its own turn starts, it appears as an ordinary message in the conversation and leaves
the tail. After a stopped or failed reply a muted line under the last waiting bubble says "Paused after the
stopped reply · send a message to run them". Which message is open in the editor is the view's own state, like
an open dialog: it is not kept across a restart, and a waiting message itself comes back only as the host
restores its queue. No operating-system notification is raised for a queued message.

The host reported live input as unavailable for the whole of every Namzu turn (the engine wrapper kept the
conversation reserved), so before this change every message typed while working silently waited for the
reply to end. `withCliHarnesses` now asks the turn itself.

**Shell commands.** A command is one row with its output under it (`shell-cell.ts`, `shell-cell-view.tsx`):
the first three lines (ten for a failed command), then "+N lines" to open the rest, stderr in the error
colour, how it ended once ("Didn’t finish (code 3)", "Timed out", "Stopped before it finished") instead of repeating it
beside the command, and "(No output)". A command handed to a background job reads "Running in the background"
with **See it**, which opens the activity panel. The run's header counts it: "Ran 4 commands, 1 failed, 1 in
the background".

**Footer.** In the row under the box, beside the mode, a quiet "N shells" (from the background-work status events; it opens the activity
panel) and "PR #n" for the conversation's branch, coloured by review state: approved green, changes requested
red, waiting for review amber, merged purple, draft muted. The pull request is read by the CLI host
(`namzu/project/pr`, the same `lookupPr` the terminal's footer uses) when the project opens, when a reply ends
and every 90 seconds while the window is visible; `gh` missing, signed out, no pull request or a folder that
is not a repository show nothing. Clicking it opens the pull request in the browser.

## Tools in Desktop conversations

In **Plan only**, the model can present its plan in a card above the message box. Approve it by choosing how work should continue, or write what should change and choose **No, keep planning**. The permission picker follows an approval immediately. A changed plan needs a fresh approval. See [Approving a plan in Desktop](plan-mode.md#approving-a-plan-in-desktop).

The app advertises `namzu/plan-approval-card` at initialization. The `namzu/session/question` notification carries a `planApproval` payload with the plan text, the name “the plan”, a SHA-256 revision and the offered modes. The answer echoes the revision as its question ID. A successful approval returns the applied `permissionMode`; a refusal sends the feedback to the model while staying in Plan only.

A conversation in the desktop app (`namzu acp --desktop`) offers the same tools the terminal does wherever the app can show what the tool needs. `code_analysis` is on with no setting: the index is built on the model's first call, so a conversation that never asks pays nothing. `codeAnalysis.enabled: false` removes it, here as in the terminal. `open_url` is offered too, because the person is at this machine's screen. Any other ACP client gets the code index and nothing that opens a page.

What the app leaves out, and why:

* the schedule tool waits for the schedule card, which is a separate Desktop change;
* the model switch and the command tool need a card or composer to answer on;
* goals are set in the terminal, and only the terminal drives their rounds.

Both hosts read one function, `toolOptionsFromConfig` in `packages/cli/src/config/session-options.ts`, and its table `HOST_TOOL_OFFERS` lists every tool for every entry point, offered or with the reason it is not. A guard test fails when a host or a tool is missing from the table.

## Conversations without a project

A conversation that has no project runs in Namzu's own chats folder (`<app data>/chats`, marked by `.desktop-chat.json`), but no longer shares anything with the other conversations there.

- **Working folder.** Each new one gets its own empty folder, made on first need inside its session folder: `~/.namzu/projects/<chats-slug>/<session-id>/scratch-<date>-<6 hex>/`. File tools and the sandbox are rooted there. A resume finds the same folder by name; removing the conversation removes it with the rest of its session folder.
- **Memory.** Stored memory (`search_memory`, `read_memory`, `save_memory`, `#note`) lives in `<session-id>/memory/` of that conversation. It is never written to the shared chats memory or to a project's memory, and a second no-project conversation or a project conversation does not read it. User-level instructions and user memory under the Namzu home still apply.
- **Older conversations.** One that already has a log and no scratch folder keeps the shared folder and memory it always had; nothing is moved or deleted. Old engines ignore the new subfolders.
- **Starting one.** The composer's project picker lists "Don’t work in a project" first; with no trusted project open, New conversation does the same. The sidebar keeps its by-day list and labels such a row "No project".
- **Code.** `packages/cli/src/commands/desktop-chat-workspace.ts` (`isDesktopChatFolder`, `chatConversationScope`), used in `acp.ts` `ensureSession`; `AgentSessionOptions.memoryDirectory`; `SessionPaths.sessionMemoryDir`.
