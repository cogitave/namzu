---
'@namzu/sdk': minor
'@namzu/cli': minor
'@namzu/desktop': patch
---

A message written while an approval, a question or a plan is waiting for the person now settles it, so the reply no longer runs beside a request nobody will answer. In the Desktop app and the terminal, the approval card comes down, the call is answered to the model as not run ("Nobody refused it, so this is not the user's decision") and the message follows it; a question is answered "talk it over" and a plan is kept open for approval again. New in `@namzu/sdk`: `ResumeContext.waitForOperator`, `ToolReviewRequest.signal` on every review request when a host supplies it (it was only set for per-call review), and `AcpPermissionRequest.signal`; the ACP server sends `$/cancel_request` when it takes a request back, which a client that does not know the notice ignores. Nothing a caller does has to change; a host that supplies `waitForOperator` gets the new behaviour.
