---
"@namzu/sandbox": minor
---

Opt in to per-sandbox hostname families with `egress.perSandbox.permittedHostsParam.families`. The family admission companion and local validation allow exact names from the ConfigMap or a full match against an anchored hostname family, with explicit permitted destination ports. Family mode refuses wildcard policy entries.
