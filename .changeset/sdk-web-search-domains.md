---
"@namzu/sdk": minor
---

`web_search` takes optional `allowed_domains` and `blocked_domains` lists. Results are filtered by URL host (a domain also covers its subdomains; `www.` and case are ignored), the tool asks the backend for extra results so `limit` is still met, and a call that sets both lists is refused (`Cannot specify both allowed_domains and blocked_domains in the same request`), so send one or the other. `WebSearchRequest` gains optional `allowedDomains` and `blockedDomains` so a search backend can filter natively; a backend that ignores them keeps working. `web_search` now also trims a backend's reply to `limit`.
