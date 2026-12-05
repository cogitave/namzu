---
"@namzu/computer-use": minor
"@namzu/sdk": minor
---

Window-input verdicts can include a tree observation sequence. When the final
batch step verifies an effect through its window tree, the tool can reuse that
tree for the diff and still report newly opened windows.
