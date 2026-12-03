---
'@namzu/desktop': patch
---

A read of the changes that runs past its ten-second bound (a large repository, a busy machine) is now answered by the host as a value instead of a rejected call, so it is no longer logged as a host error. The Changes pane still says "Reading the changes took too long." and asks again on the next refresh; a missing git, a bad request or an unreadable repository still fail as before.
