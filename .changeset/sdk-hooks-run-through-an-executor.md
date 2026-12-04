---
'@namzu/cli': patch
'@namzu/sdk': minor
---

A host that runs an agent's tools in a sandbox can now attach plugin hooks without running hook code on the host. `ShellHookOptions.execute` runs every command hook through your executor (no host child process, no host environment), `ShellHookOptions.restrictVerdicts` keeps only the answers that narrow (it drops allow, `updatedInput` and retry), and `StartHookModuleOptions.refuseCapabilities` and `bridge` refuse a hooks module that declares process, file, store, network or environment calls or answer them from your own bridge; `HOOK_WORKER_SOURCE`, `workerTransport` and `createCapabilityBridge` are exported for running the worker elsewhere. Nothing changes unless you set them. The `createCliPluginRuntime` host argument takes `execute`, `restrictVerdicts` and `refuseModuleCapabilities`. Closes #1306.
