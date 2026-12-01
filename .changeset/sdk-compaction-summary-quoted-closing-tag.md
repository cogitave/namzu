---
"@namzu/sdk": patch
---

A model-written compaction summary that quotes its own closing `</summary>` tag in its text, which happens when the earlier conversation it summarises showed that markup in a tool result or a file, is now read whole. The summary is taken from its opening tag to the last closing tag of the reply, so the quoted tag no longer cuts it short and the session no longer resumes from half a summary. The reasoning block before the summary is removed up to the closing tag that hands over to the summary, so a tag the reasoning quotes does not leak into it, and a reply cut off before its closing tag still reads from its opening tag.
