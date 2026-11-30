---
'@namzu/desktop': patch
---

A packaged Desktop would have failed to start with "Cannot find package '@namzu/computer-use'". The screen recorder loads that package when the app starts, and the installer did not carry it. The installer now ships it, and the build refuses to produce an app that lacks it. No installer with the fault was released, so there is nothing to change on your side. The app now also ships `@namzu/sdk`, which its main process imports for the safe git settings of its own git calls.
