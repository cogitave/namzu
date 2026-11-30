---
"@namzu/sdk": major
---

The built-in `read` tool's `offset` now counts lines from 1, the way `grep` reports line numbers and the way `readRange` already counted. It used to count from 0, so `offset: 100` started at line 101; now it starts at line 100. A missing `offset` and `offset: 0` both still mean the first line, and `offset: 1` now means the same.

What breaks: any caller, saved prompt or script that passes a 0-based `offset` to `read` now starts one line earlier than before (and sees one line repeated when it pages). To keep the old window, add 1 to the offset. The notices the tool prints for the next page (`offset: 2001`, `offset=N limit=N`) name the next unseen line in the new numbering, and the tool description says so.
