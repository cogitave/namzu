---
'@namzu/desktop': patch
---

Signing in to a site through an outside provider in the Browser pane (Continue with Google, a government sign-in portal) no longer stops on a blank tab. A popup the page opens is now the new tab itself, so the page can point it at the provider afterwards, receive the result, and close it; before, the popup's address was loaded into an unrelated tab and the opener was lost. Nothing needs to be done.
