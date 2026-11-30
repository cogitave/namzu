---
'@namzu/desktop': patch
'@namzu/cli': major
---

Desktop's keep-awake, sound and Changes pane start on, and `@namzu/cli` reports the new defaults in the agent's list of Desktop settings. Old and new values: `keepAwakeWhileWorking` false -> true, `keepAwakeOnBattery` false -> true, `notificationSound` 'none' -> 'system', Changes pane Show files false -> true, Changes pane Side by side false -> true (side by side still needs 560 px of room). Only fresh profiles, and settings files that do not yet hold these keys, change; a choice already saved is kept. To keep the old behaviour, turn each off in Settings (Agent and Notifications) or in the Changes pane's "..." menu. A caller that reads these defaults from the agent's settings list and compares them to the old values must expect the new ones; the major on `@namzu/cli` is for that reported default change only, nothing else in the CLI changes.
