---
'@namzu/cli': patch
---

A scheduled job whose lead turn overran its time limit could leave teammates and background agents, and the commands they had started, running after the run ended. The watchdog's hard stop now cancels them at once, without the save grace, and the run closes its session before the process exits.
