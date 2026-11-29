---
"@namzu/cli": patch
---

`/status` names each marketplace whose catalogue no update ever fetches — a source `plugins.blockedMarketplaces` or `plugins.allowedMarketplaces` refuses, or one pinned at a commit — with the sentence `namzu plugin marketplace update` prints for it, so an operator can see which catalogues go stale without trying an update. The row is absent when every marketplace is one a refresh would update, and nothing to change on your side.
