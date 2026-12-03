---
'@namzu/cli': minor
---

Messages you typed while a reply was running are no longer lost when you quit, close the terminal or Namzu crashes. The ones still waiting (queued with Tab, or sent with Enter and not yet read by the reply) are written to `pending-input.json` in the conversation's own folder as they change, and resuming the conversation puts them back in the input box, one per line in the order you sent them, with a line saying so. Nothing is sent for you: press Enter to send, so a message is never sent twice, and a message that was already sent is not in the file. Opening another conversation with `/resume` or `/clear` now keeps the queued messages with the conversation you left (the notice says "stay with the conversation you left" where it said "Discarded"). The new file is ignored by older versions; nothing to do on upgrade.
