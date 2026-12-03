---
'@namzu/cli': patch
---

Text typed ahead and its Enter now send the message. When Namzu was busy, for example drawing a reply, the keys you typed could reach the message box together, and the Enter was put into the draft as a character instead of sending it. Each Enter in such a group now acts as a pressed Enter, and what follows it is handled after it. A paste is unchanged: its line breaks stay text.
