# The workbench

The DimSum window has four parts: your workspaces on the left, the open views in the middle, panels on the right, and a status bar along the bottom.

![The DimSum window: workspaces and worktrees on the left, an agent session in the middle, Session activity on the right, the status bar along the bottom](/screenshots/workbench-dark.png)

Everything here can also be done from the keyboard. Press <kbd>⇧</kbd><kbd>⌘</kbd><kbd>P</kbd> for the [command palette](/guide/command-palette), which lists every command and its key.

## Workspaces

The left sidebar lists your workspaces. Each one is a folder, and its agent sessions are listed under it, one line each, with a status dot and their status on the right. Hover a session for the full detail.

| Status | Meaning |
| --- | --- |
| **Starting** | The CLI is starting up. |
| **Working** | The agent is working on a turn. |
| **Needs input** | The agent is waiting for you in its terminal, for example to answer a permission question. |
| **Ready** | The turn is over and the agent is waiting for your next prompt. A dot marks one that finished while you weren't looking. |
| **Resumable** | The CLI isn't running, but the conversation is saved. Select the session, or send a prompt, to resume it. |
| **Setup** | A new session still on its launcher. |
| **Exited** or **Failed** | The CLI has stopped. |

To collapse or expand a row, select the chevron to the left of its name, or its icon. A collapsed row shows how many sessions it holds, with a dot when one of them has news you haven't seen.

Select **Add workspace** (the **+** at the top of the sidebar) to add a folder. Right-click a workspace to:

- create a new view in it;
- make or manage its [worktrees](/guide/worktrees);
- reveal its folder in Finder, open it in a terminal, or copy its path;
- give it a custom icon;
- remove it. Removing a workspace takes it out of DimSum, with its worktrees, and leaves every folder on disk alone.

A Git workspace lists **Local** and each of its [worktrees](/guide/worktrees) once you open one, each with its own sessions and tabs. Once it does, only the workspace's own row can remove it: Local's menu acts on that checkout alone.

Files you open on their own, from Finder or with <kbd>⌘</kbd><kbd>O</kbd>, are collected under a separate entry that only holds files. The **Settings** button is at the bottom of the sidebar.

## Views and tabs

A view is something open in a tab. DimSum comes with these:

| View | What it is |
| --- | --- |
| Agent session | An agent CLI in a terminal, with the composer below it. See [Agent sessions](/guide/agent-sessions). |
| Terminal | A plain shell in the checkout's folder. |
| File | A file open in the editor. Open one from the Files panel. See [Files and the editor](/guide/files). |
| Commit file | A read-only view of how one commit changed a file. Open one from source-control history. |
| Task run | The output and progress of a [task](/guide/tasks). |
| Terminal program | An interactive program the workspace declares, such as a REPL. See [Terminal programs](/guide/tasks#terminal-programs). |

Open a new view with the **+** at the end of the tabs. A workspace's [terminal programs](/guide/tasks#terminal-programs) are listed there too, under **Programs**, and [extensions](/extend/) can add more view types.

- Drag tabs to reorder them. When there are more than fit, the rest go into a **+N more** menu.
- Right-click a tab to close it, the others, the tabs to its right, or all of them. File tabs also offer **Keep open**, **Copy Path**, **Copy Relative Path**, and revealing the file in the Files panel or in Finder.
- A tab shows a live status when its view has one: a spinner while an agent or a program works, and an orange dot when it waits for you.

## Panels

The right sidebar has an activity bar that switches between panels:

| Panel | What it shows |
| --- | --- |
| **Files** | The checkout's files, search and file operations. See [Files and the editor](/guide/files). |
| **Source control** | Changes, commits, branches, pull requests and history, with a badge for how many files changed. See [Source control](/guide/source-control). |
| **Session activity** | A digest of the agent session on screen: your prompts, what the agent said and did, and what each turn changed. It appears once a session has started. See [Session activity and undo](/guide/session-activity). |
| **Extensions** | Built-in, personal and workspace extensions, with their switches. See [Extensions](/extend/). |

Extensions can add panels of their own. Drag the edge of either sidebar to resize it, and run **View: Toggle Sidebar** or **Toggle Side Panel** to hide one.

## Status bar

The left side summarizes the active session, and shows the keys you have pressed so far while a [key sequence](/guide/command-palette#keys) waits for its next key. The right side shows the current branch, the [AI usage meter](/guide/ai-usage-resources#plan-usage) and the [Resource Manager](/guide/ai-usage-resources#resource-manager). Extensions can add their own widgets to it.

## Settings

Select **Settings** at the bottom of the left sidebar, or press <kbd>⌘</kbd><kbd>,</kbd>. Settings fills the window; choose a section in its sidebar, and press **Done** or <kbd>Esc</kbd> to go back. See [Settings](/configure/settings).

## What DimSum remembers

When you quit and reopen DimSum, it brings back your workspaces, open views, drafts, panel sizes and which panels were open. Agent CLIs and terminals don't keep running after you quit, because quitting stops the processes DimSum started. The session you were looking at reopens its conversation. Other sessions wait until you select them, choose **Resume previous…**, or send a prompt.

DimSum stays in the [menu bar](/guide/quick-commands) when you close its window, and **Open DimSum** there brings the window back.
