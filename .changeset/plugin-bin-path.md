---
'@namzu/sdk': minor
'@namzu/cli': minor
---

An enabled plugin's `bin/` folder is now added to the end of the PATH of the shell tool and of background jobs, so its programs run by their bare names; turning the plugin off removes it from the next command. It goes after the existing PATH, so a program already installed (including any command a permission rule or the read-only list names) is never replaced by a plugin program of the same name. A `bin/` that is a link leaving the plugin folder, or that holds one, is left off and logged. Sandboxed commands do not get the folder. New SDK surface: `ToolContext.pluginBinDirs`, `PluginLifecycleManager.enabledBinDirs()`. The plugin consent now also lists links under `bin/`, and the "bin/ is not used" note is gone. If you relied on a plugin's `bin/` not being on PATH, a command with the same name as one of its programs still resolves to your own program first; only names you did not have now resolve to the plugin.
