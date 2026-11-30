---
'@namzu/desktop': patch
'@namzu/cli': patch
---

Desktop's keep-awake, sound and Changes pane start on. Keep computer awake while Namzu works and Keep awake on battery power are on (a long reply no longer dies when the computer falls asleep), Notification sound is System sound, and the Changes pane starts with Show files and Side by side on (side by side still needs 560 px of room). To keep the old behaviour, turn each off in Settings (Agent and Notifications) or in the Changes pane's "…" menu. A choice you already saved is kept. `@namzu/cli` only reports the new defaults in the agent's list of Desktop settings.
