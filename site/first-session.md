# Your first session

This walks you through opening a folder, starting an agent and sending it a prompt. You need DimSum [installed](/install) and at least one agent CLI that works on its own.

## 1. Add a workspace

Select **Add workspace** (the **+** at the top of the left sidebar) and choose a folder, usually a Git repository. It becomes a workspace in the sidebar, and its sessions, terminals and open files are listed under it.

## 2. Start an agent session

A new workspace opens on a new **Agent session** view. To open another, select the **+** at the end of the tabs and choose **Agent session**, or press <kbd>⇧</kbd><kbd>⌘</kbd><kbd>P</kbd> and run **New Agent Session**.

![The launcher of a new agent session, with a tile for each coding harness](/screenshots/launcher.png)

The launcher asks three things:

- **Coding harness**: the CLI to run. A CLI DimSum can't find is dimmed, and the note under the tiles says how to install it. A new session starts with the harness you last chose in that workspace.
- **Run in**: where the agent works.
  - **Local checkout**, the default, runs the agent in the folder the session was opened in.
  - **New worktree** (in a Git repository) gives the session its own branch and folder, so it can't get in the way of your own work or of other agents. It is created from the default branch, or from a branch you pick under **Create from**. See [Worktrees](/guide/worktrees).
- **Model**: choose a model, and an effort where the harness has one. Copilot also offers **Auto**, which lets Copilot pick, and OpenCode offers **OpenCode default**, the model its own configuration chooses.

Select **Start session**. The CLI starts in the terminal, and the composer appears below it.

::: tip The CLI may ask questions first
The first time a CLI starts in a folder it may ask whether to trust it, or to sign in. Answer in the terminal, as you would outside DimSum. If you have [trusted the workspace](/guide/trust) in DimSum, Claude Code and Codex skip their own folder-trust question.
:::

## 3. Send a prompt

![The composer under the session's overview, with a draft and an attached screenshot](/screenshots/composer.png)

Type in the composer and press <kbd>⌘</kbd><kbd>Enter</kbd>. Plain <kbd>Enter</kbd> adds a new line. To include a screenshot, paste it or drag it onto the composer.

The sidebar and tab show an excerpt of your first prompt straight away, and DimSum names the session with a short title a moment later (see [Built-in AI](/configure/settings#general)).

Keep drafting while the agent works. When you send, the prompt goes through the CLI's own queue or steering. Answer the agent's approval questions, and run slash commands, in the terminal itself: choose **Terminal** above the session, or **Answer in terminal** when it asks.

## 4. See what happened

When the turn ends, the strip above the composer shows **N files changed**. Select it to see the files and open them, or **Undo turn** to put them back. The session's **Overview** is a readable digest of the whole conversation: your prompts, the agent's answers, the commands it ran and the files each turn changed. Switch to **Terminal** above it for the CLI itself. See [Session overview and undo](/guide/session-activity).

## 5. Come back later

Sessions keep running while you switch tabs or workspaces. Closing a session's tab stops its CLI, after asking first.

When you quit and reopen DimSum, your workspaces, tabs, drafts and layout come back. The session you were looking at reopens its conversation; others resume when you select them. To pick up any saved conversation of that CLI, start a new session and choose **Resume previous…** in the launcher.

## Next steps

- [The workbench](/guide/workbench): the parts of the window.
- [Agent sessions](/guide/agent-sessions): everything the composer does.
- [Personas and instructions](/guide/personas-instructions): add your standing requests to every prompt with a click.
- [Worktrees](/guide/worktrees): run several agents in one repository at once.
