---
'@namzu/cli': patch
'@namzu/sdk': patch
---

Three permission rules now decide what they say. A `deny` written as the list entry `Agent` (or `agent`, or in the table under either spelling) used to match nothing, so sub-agents were never refused; it now refuses them, as do `--disallowed-tools Agent` and the other flags. `Agent(explore)` matches the sub-agent type of the call instead of any call whose prompt or label contains the word. `WebFetch(domain:example.com)` compares the parsed host of the address: before, an allow also admitted `https://other.test/?r=https://example.com/` and any call whose `prompt` field named the host, and a bare `http://example.com` was not matched; now only the host (any scheme, port, path or query) is allowed, `domain:*.example.com` covers its subdomains and not the bare domain, and a deny or ask for the host also catches an address spelled `EXAMPLE.COM.`. A `WebFetch(...)` pattern that is not a `domain:` entry now tests the address, not the whole call. `@namzu/sdk`: `web_fetch` declares `urlArgument: 'url'`, so a rule on its address tests it whole.

What to check: an allow you wrote for a host that relied on the old over-broad match (a URL on another host, or a subdomain without `*.`) now asks again; add the host or `domain:*.host` if you meant it. A deny for `Agent` that did nothing before now takes effect, so delegation is refused where you wrote it.
