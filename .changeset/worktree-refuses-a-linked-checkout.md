---
'@namzu/sdk': major
---

Creating a worktree refuses a checkout whose Git directory is not its own:
`.git` is a symbolic link, a state entry under `.git` (`objects`, `refs`,
`HEAD`, `config`) is a symbolic link, or a file directly under `.git` is one
of several hard links. A `git-new-workdir` layout and a `cp -al` copy both
look like ordinary checkouts, and `git worktree add` run in one writes the new
worktree registration, the branch and the checkout's files into the repository
on the other end — refs and object store included.

`GitWorktreeDriver.create` checks the checkout before it runs Git and throws
the new exported `LinkedCheckoutError`, which names what was found and asks
for a plain clone. A checkout with no `.git` at all is left to Git, which
reports it better, and the object store is not judged: `git clone --local`
hard-links object files by design. A `.git` file is Git's own indirection — a
linked worktree and a submodule both use one — and is not refused.

**Breaking:** `GitWorktreeDriver.create` previously accepted a checkout whose
Git directory is a link or a hard-linked copy and now refuses it, with no
opt-out. An operator working in such a checkout moves to a plain clone; a
linked worktree, whose `.git` is a file, keeps working.
