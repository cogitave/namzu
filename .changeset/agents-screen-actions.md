---
'@namzu/cli': minor
---

The agents screen now replies, stops, pins, regroups and finds, and `/tasks`, `/workflows` and bare `/team` open it on the matching row when you are inside it.

`space` on a session or an agent opens a reply panel (the question or its last words, the numbered answers, a reply line): a digit answers a numbered question, Enter sends your line to that session or, for an agent or a teammate, to that agent, and `→` on an empty line opens the session. A session that is waiting on an answer or an approval takes only a number from the list, so a typed line cannot answer an approval by accident. `ctrl+x` stops an agent, workflow, teammate or background task through the session's own stop (the host types `/stop <id>` into the session and never ends a process) and, on a session, asks first and then presses Esc in it; the row shows `⏹`. `ctrl+t` pins a session into a Pinned group, `ctrl+s` groups by state (Needs input, Working, Completed) instead of by workspace, and `ctrl+f` moves focus through the rows that match the box. Pins and the grouping are saved in `workspaces.json`. The footer and the `?` grid now list all of these keys.

A session that has a question open (`ask_user_question`) now publishes the same waiting state as an approval, so `namzu peers` and the network list it as waiting on a person and the agents screen marks it as needing you.

Typed in a session of the workspaces host, `/tasks`, `/workflows` and `/team` open the agents screen on the first running task, workflow or teammate instead of their own dialogs; outside the host, and with `tui.workspacesScreen: "sidebar"`, they behave as before. `/stop <id>` and `/tell <id> <message>` are new slash commands the screen types; they are not in the command menu and the model cannot run them.

A paste onto the screen is read as one block (into the reply panel as one line, else into the box) instead of as keys, numbered answers come only from the live prompt card, and the reply panel does not open on an ended agent.
