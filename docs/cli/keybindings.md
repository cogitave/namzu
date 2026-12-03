---
type: Reference
title: Keyboard shortcuts file
description: The keybindings.json file in the Namzu home that rebinds or unbinds terminal shortcuts, its format, reload on save, reserved keys, the /keybindings command and every action id.
resource: packages/cli/src/tui/keybindings.ts
tags: [cli, tui, keys]
---

# Keyboard shortcuts file

Namzu's terminal screen answers a fixed set of shortcuts. `keybindings.json` in the Namzu home (`~/.namzu/keybindings.json`, or under `NAMZU_HOME`) changes them. Type `/keybindings` to create the file with a commented starting point and open it in your editor (`VISUAL` or `EDITOR`); it says where the file is. `/help keys` lists the keys now in force, including yours, and shows `unbound` for an action you cleared.

Saving the file applies the change at once, in every running terminal session; there is nothing to restart.

## Format

Keys of the file are contexts, each holding action ids. An action's value is one key, one chord, a list of those, or `null` to unbind it. The file may hold `//` and `/* */` comments and a trailing comma after the last entry, so any single commented sample line in the starting point can be switched on by removing its `//`.

```json
{
  "Chat": {
    "chat:stash": "alt+y",
    "chat:newline": ["shift+return", "ctrl+j"],
    "chat:sendNow": "ctrl+q ctrl+w",
    "chat:thinkingToggle": null
  }
}
```

A key is written `ctrl+s`, `alt+p`, `shift+tab`, `escape`, `return`, `up`, `pageup`. Modifiers are `ctrl`, `alt` (also `meta`) and `shift`. A letter or symbol on its own is typing, so it needs `ctrl` or `alt`. Two keys separated by a space are a chord: `ctrl+x ctrl+s` is Ctrl+X, then Ctrl+S. A chord has at most two keys. Naming an action replaces all its default keys.

## Entries that are ignored

An entry Namzu cannot use is left out, the defaults keep working, and one notice lists the entries when the file is read (again only when the list changes). `/doctor` reports the same list. An entry is ignored when:

- the file is not valid JSON once comments and trailing commas are set aside (every key keeps its default);
- the context is not one below, or the action is not listed under that context;
- a key is not a key Namzu knows, or has more than two strokes;
- the key is reserved: `ctrl+c`, `ctrl+d` and `ctrl+z` can never be bound, and `app:interrupt` and `app:exit` cannot be moved or unbound, so a way out always exists;
- the key is already used by another action in the same context or in `Global`, or is the first key of another action's chord. Unbind or move the other action in the same file to free it.

## Actions

Contexts: `Global` shortcuts work everywhere in the chat screen, `Chat` ones in the message box, `HistorySearch` while searching earlier messages, `Task` on a running shell command.

| Action | Context | Default keys | What it does |
|---|---|---|---|
| `app:interrupt` | Global | `ctrl+c` | Stop the reply; press twice to exit |
| `app:exit` | Global | `ctrl+d` | Exit, on an empty message (press twice) |
| `app:toggleTranscript` | Global | `ctrl+o` | Open the detailed transcript |
| `app:toggleTodos` | Global | `ctrl+t` | Show or hide the task checklist |
| `history:search` | Global | `ctrl+r` | Search earlier messages |
| `app:searchTranscript` | Global | `meta+s` | Search the conversation on screen (fullscreen mode) |
| `historySearch:newer` | HistorySearch | `ctrl+s` | While searching, go to a newer match |
| `chat:cancel` | Chat | `escape` | Interrupt a reply; twice clears a draft, or on an empty message opens rewind |
| `chat:clearScreen` | Chat | `ctrl+l` | Clear the screen (the conversation is kept) |
| `chat:submit` | Chat | `return` | Send the message, or queue it for the reply in progress |
| `chat:queue` | Chat | `tab` | Hold the message until the reply ends |
| `chat:newline` | Chat | `shift+return`, `meta+return`, `ctrl+j` | New line |
| `chat:sendNow` | Chat | `ctrl+x ctrl+s` | Send what is queued now (with text in the box, send that text) |
| `chat:recallQueued` | Chat | `meta+up` | Bring the last queued message back into the box |
| `chat:stash` | Chat | `ctrl+s` | Set the draft aside; press again on an empty message to bring it back |
| `chat:undo` | Chat | `ctrl+_`, `ctrl+-` | Undo the last edit to the draft |
| `chat:externalEditor` | Chat | `ctrl+g`, `ctrl+x ctrl+e` | Edit the draft in your editor |
| `chat:imagePaste` | Chat | `ctrl+v`, `alt+v` (Windows: `alt+v`) | Paste an image from the clipboard |
| `chat:triggerToggle` | Chat | `meta+w` | Drop or restore the keyword nearest the cursor |
| `chat:cycleMode` | Chat | `shift+tab` | Change the permission mode |
| `chat:modelPicker` | Chat | `meta+p` | Choose a model |
| `chat:thinkingToggle` | Chat | `meta+t` | Switch thinking on or off |
| `chat:effortLower` | Chat | `shift+down`, `meta+,` | Think less |
| `chat:effortRaise` | Chat | `shift+up`, `meta+.` | Think more |
| `task:background` | Task | `ctrl+b` | Move a running shell command to the background |
| `chat:killAgents` | Chat | `ctrl+x ctrl+k` | Stop all background agents |
| `edit:lineStart` | Chat | `ctrl+a`, `home` | Start of the line |
| `edit:lineEnd` | Chat | `ctrl+e`, `end` | End of the line |
| `edit:charLeft` | Chat | `ctrl+b`, `left` | Back one character |
| `edit:charRight` | Chat | `ctrl+f`, `right` | Forward one character |
| `edit:wordLeft` | Chat | `meta+b`, `ctrl+left`, `meta+left` | Back one word |
| `edit:wordRight` | Chat | `meta+f`, `ctrl+right`, `meta+right` | Forward one word |
| `edit:linePrevious` | Chat | `up`, `ctrl+p` | Up a line, then through earlier messages |
| `edit:lineNext` | Chat | `down`, `ctrl+n` | Down a line, then back to the draft |
| `edit:deleteForward` | Chat | `delete`, `ctrl+d` | Delete the character after the cursor |
| `edit:deleteWordBack` | Chat | `ctrl+w`, `meta+backspace`, `ctrl+backspace` | Delete the word before the cursor |
| `edit:deleteWordForward` | Chat | `meta+d` | Delete the word after the cursor |
| `edit:deleteToLineStart` | Chat | `ctrl+u` | Delete to the start of the line |
| `edit:deleteToLineEnd` | Chat | `ctrl+k` | Delete to the end of the line |
| `edit:yank` | Chat | `ctrl+y` | Paste what was last deleted |

`chat:imagePaste` is also described in [Pasting images](clipboard-and-images.md#keys).
