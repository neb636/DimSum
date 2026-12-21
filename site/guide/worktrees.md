# Worktrees

A worktree is another checkout of the same Git repository, on its own branch and in its own folder. Give each agent session a worktree and several agents can work in one repository at once, without editing the same files or switching each other's branch. Your own checkout stays as you left it.

## Local and worktrees in the sidebar

A workspace that is a Git repository lists its sessions directly until you open a worktree. From then on it lists its checkouts, each with its sessions under it:

- **Local** is the workspace folder itself, with its branch beside it.
- Each **worktree** is another checkout on its own branch, in `~/dimsum/worktrees/<repository>-<id>/` (the id tells apart repositories with the same name). Set [`DIMSUM_WORKTREES`](/configure/environment) to keep them somewhere else.

Each checkout has its own tabs: selecting Local or a worktree shows only what is open there. Terminals, the Files panel, Source control and new agent sessions all work in the checkout you are looking at, so you can open a terminal in a worktree to run its tests without touching your own checkout.

A worktree is named after what was done in it, so you can tell them apart even when its branch name was generated:

- When its branch has a [pull request](/guide/source-control#pull-requests) on GitHub, the pull request's title, with an icon for whether it is open, a draft, merged or closed.
- Otherwise, the title Claude Code, Codex or OpenCode gave the latest agent conversation in it, with its branch beneath.

Hover a worktree to see its branch and folder.

## Making a worktree

There are three ways:

- **From a new agent session**: choose **New worktree** under **Run in** in the launcher. The worktree is created when the session starts, appears under the workspace, and the session moves into it.
- **From the sidebar**: select the **+** on the workspace's row, or **New Worktree…** in its right-click menu.
- **From the command palette or Source control**: run **Worktrees: New Worktree…**, or choose **New worktree…** in the branch picker.

![The New worktree dialog](/screenshots/new-worktree.png)

In the dialog, name the branch, pick the branch to create it from, and choose what it opens with: an agent session, a terminal or nothing.

The same dialog lists the repository's other worktrees that aren't in the sidebar, including ones made outside DimSum, newest first, so you can open them. When you reopen one, every Claude Code, Codex and OpenCode conversation ever run in it opens as a tab of its own, named after its title. The newest resumes straight away; the others resume when you select them. DimSum reads these titles from the CLIs' own files on your computer, which sends nothing and costs nothing.

### Bringing ignored files along

A new worktree only has the files Git tracks. To bring over ignored files it needs, such as `.env` or `config/*.local.json`, list them in a `.worktreeinclude` file at the root of the repository, using the same syntax as `.gitignore`:

```
.env
.env.*
!.env.example
config/*.local.json
```

When DimSum creates a worktree in a [trusted](/guide/trust) workspace, it copies each file that is both ignored by Git and matched by `.worktreeinclude` from the main checkout. It skips symbolic links and never replaces a file the worktree already has. Other tools that make worktrees, such as Claude Code, read the same file.

::: tip Keep secrets out of worktrees
Rather than copy a `.env` with API keys into every worktree, store the keys once per repository in [Settings ▸ Secrets](/guide/tasks#secrets). Every worktree's tasks can use them, and agents never see the values.
:::

## What worktrees share

- The workspace's personas, your personal instructions and settings, and which instructions you turned off.
- [Secrets](/guide/tasks#secrets) and your answers to [task approvals](/guide/tasks#running-a-task), which hold for the repository and all its worktrees.
- [Workspace trust](/guide/trust): trusting the repository trusts its worktrees.

Instructions, tasks and extensions shared in the repository's `.dimsum/` come from the worktree's own branch, so a worktree sees the versions on its branch. Each worktree runs its own copy of the workspace's extensions, its own tasks and its own [services](/guide/tasks#services), on their own ports.

## Closing a worktree

Right-click a worktree and choose **Close Worktree** to take it out of the sidebar. Its open views close, but its folder and branch stay on disk, and you can reopen it from the New worktree dialog.

The exception is a worktree you made in DimSum and never used. If no agent session in it was ever prompted, and it has no uncommitted changes, no ignored files (such as a `.env`), no commits, no branch switches and no agent conversations, closing it deletes its folder and branch. Trying a worktree and closing it leaves nothing behind. Removing a workspace does the same for its unused worktrees.

When you close the last tab in a worktree, the confirmation also offers **Also close the worktree**, so you aren't left with an empty row. DimSum remembers your choice until you quit.

## Cleaning up worktrees

Worktrees add up, especially when every agent session gets one. Right-click a workspace and choose **Manage Worktrees…**, or select **Manage worktrees…** in the New worktree dialog.

![The Manage worktrees dialog, listing worktrees with their state](/screenshots/manage-worktrees.png)

It lists every worktree of the repository, named as in the sidebar, with which ones are open in the sidebar, have uncommitted changes or are locked. Sort them by **Newest** (the default), **Oldest** or **Idle longest**. The time on each row is when it was created or, sorted by Idle longest, when it was last used.

- **Clean up idle worktrees** deletes every worktree with no commits or file changes in the last week, 2 weeks or month. It leaves alone any that have uncommitted changes or are open in the sidebar. Hover the button to see which ones it will delete.
- Select worktrees with their checkboxes and choose **Delete** to delete several at once, or use the bin on a row to delete one.

Deleting a worktree removes its folder from disk, after you confirm, and can't be undone. Its branch is kept. A worktree with uncommitted changes can still be deleted, and the confirmation says those changes will be lost. One open in the sidebar is closed first, stopping its sessions and terminals. Locked worktrees can't be deleted here.

## When the repository moves

If you move or rename the repository's folder, its worktrees lose track of it. DimSum notices when it lists them and reconnects them to the repository where it is now (`git worktree repair`), so they still show up and can be opened and deleted.

Worktrees made by older versions of DimSum, in a `<workspace>-worktrees/` folder next to the workspace, keep working where they are.
