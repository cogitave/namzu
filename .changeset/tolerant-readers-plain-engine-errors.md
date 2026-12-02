---
'@namzu/sdk': patch
'@namzu/cli': patch
'@namzu/desktop': patch
---

A saved setting or project file that no longer fits what this version expects no longer stops Namzu: the config registry keeps the keys that are still valid, drops the one that is not and warns once with the file and key, and a project file the session store cannot read is skipped instead of failing the lookup. Desktop reads engine replies it does not fully know without failing the list: an unknown status or state shows as unknown, one unreadable row is dropped, and an engine validation error is shown as one plain sentence. Nothing to change on your side.
