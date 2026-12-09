# Source control

The Source control panel works with Git repositories. Its badge shows how many files have changed.

## Changes

Changed files are listed under **Changes** and **Staged Changes**. You can stage, unstage and discard each file, and open any change as a diff. Discarding a new, untracked file deletes it, so DimSum asks first.

## Committing

Write a message and choose **Commit**, **Commit & Push**, **Commit & Sync** or **Commit & Publish**. You can also **Amend Last Commit**.

**Generate commit message** asks your Default CLI (set in [Settings](/configure/settings)) to write the message from the staged changes. **Preview AI changes** shows exactly what will be sent to the CLI before you send it.

## Syncing and other actions

The panel's actions menu has:

- **Sync**, **Pull**, **Pull (Rebase)**, **Push** (or **Publish Branch** for a new branch), **Fetch** and **Fetch (Prune)**;
- **Stage All**, **Unstage All**, **Discard All** and **Undo Last Commit**;
- **Stash** and **Stash (Include Untracked)**;
- **Continue** or **Abort** for a merge, rebase, cherry-pick or revert that stopped on a conflict.

DimSum never force-pushes.

## Branches and worktrees

From the branch picker you can switch branches, create, delete, merge or rebase a branch, and create a worktree with **New worktree…**. A worktree gets its own branch in a folder in `~/dimsum/worktrees/<repository>-<id>/` and is listed under the workspace in the sidebar with its own tabs, so several agents can work at once without getting in each other's way. Source control always shows the checkout you are looking at. See [Local and worktrees](/guide/workbench#local-and-worktrees).

A new worktree only has the files git tracks. To bring over ignored files it needs, such as `.env` or `config/*.local.json`, list them in a `.worktreeinclude` file at the root of the repository, using the same syntax as `.gitignore`:

```
.env
.env.*
!.env.example
config/*.local.json
```

When DimSum creates a worktree in a [trusted](/guide/trust) workspace, it copies each file that is both ignored by git and matched by `.worktreeinclude` from the main checkout. It skips symbolic links and never replaces a file the worktree already has. Other tools that make worktrees, such as Claude Code, read the same file.

## Pull requests

When a checkout's branch has a pull request on GitHub, the panel shows it under the branch, with its number and whether it is open, a draft, merged or closed. Select it to open the pull request in your browser. In the sidebar, a worktree with a pull request is named after the pull request's title and shows its icon, GitHub's own for an open, draft, merged or closed pull request, in GitHub's colours; Local shows the pull request's number and title beside its branch. Hover a worktree to see its branch and folder.

DimSum asks GitHub through the GitHub CLI (`gh`), with the account you signed in to it with, so it needs `gh` installed and signed in. It works for github.com and for GitHub Enterprise hosts `gh` is signed in to.

Which pull request belongs to a checkout:

- the newest open (or draft) pull request from the checkout's branch, in the repository the branch is pushed to. A branch of the same name in someone else's fork doesn't count;
- otherwise a merged or closed one, but only while the checkout is still on that pull request's last commit, or behind it. Once you add commits after a merge, or reuse a branch name, the old pull request no longer names the checkout;
- nothing for a detached checkout, and only an open pull request on the default branch.

DimSum doesn't poll GitHub for every checkout. It asks about checkouts shown in the sidebar when they appear, when you come back to DimSum (at most every 30 seconds for an open pull request, every 5 minutes for a checkout without one), after you push, when the branch or commit changes, and when an agent session in the checkout finishes its turn. It also asks every 30 seconds while a session in the checkout is working, so a pull request an agent opens shows up while it carries on, and every 30 seconds for the checkout you're working in while its pull request is open. A merged or closed pull request is final and isn't asked about again until the checkout changes. Choose **Refresh changes** in the panel to ask straight away. Each answer is reused for 25 seconds, and if GitHub is rate-limiting or `gh` is signed out, DimSum waits before asking again and keeps showing what it last knew. Turn this off with **Show pull requests** in [Settings](/configure/settings).

## History and stashes

**History** lists recent commits, with **Load more** for older ones. Open a commit to see the files it changed, each as a read-only view, or revert it. **Stashes** can be applied, popped or dropped.

## Trust

Some Git actions run your repository's hooks, filters and helpers. DimSum asks you to [trust the workspace](/guide/trust) before the first one runs.
