# Your first session

This walks through opening a folder and sending a first prompt to an agent.

## Add a workspace

Select **Add workspace** (the + at the top of the left sidebar) and choose a folder. The folder becomes a workspace in the sidebar. Its sessions, terminals and open files are listed under it. Once you make a [worktree](/guide/workbench#local-and-worktrees) of a Git repository, the repository lists **Local** (its own folder) and each worktree under it, each with its own sessions.

## Start an agent session

Create a new **Agent session** view in the workspace. The launcher asks for:

- **Coding harness**: the CLI to run, one tile each. DimSum supports Claude Code, Codex, GitHub Copilot CLI, and OpenCode. A CLI DimSum can't find is dimmed, and the note under the tiles says how to install it; **Settings → AI providers** shows which are ready and lets you turn harnesses off. A new session starts with the harness you last chose in that workspace (its worktrees share it).
- **Run in**: where the agent works.
  - **Local checkout** (the default) runs the agent in the folder the session was opened in: the workspace itself, or the worktree whose tabs it's in (shown as **This worktree**).
  - **New worktree** (in a Git repository) gives the session its own branch and folder, in `~/dimsum/worktrees/<repository>-<id>/`. It is created from the default branch, or from a branch you pick under **Create from**. When the session starts, the worktree appears under the workspace in the sidebar and the session moves into it.
- **Model**: when the harness offers a model picker in the composer, choose a model to enable **Start session**. Copilot also offers **Auto**, which lets Copilot pick the model, and OpenCode offers **OpenCode default**, the model its own configuration chooses.

Select **Start session**. The CLI starts in the terminal, and the composer appears below it.

## Send a prompt

Type in the composer and press <kbd>⌘</kbd><kbd>Enter</kbd>. Plain <kbd>Enter</kbd> adds a new line. The sidebar and tab show an excerpt from your first prompt right away. DimSum generates a short session title in the background using your [Built-in AI settings](/configure/settings).

You can keep drafting while the agent works. When you send, the prompt goes through the CLI's own queue or steering. Answer approvals and run slash commands in the terminal itself, just as you would outside DimSum.

## Resume later

Sessions keep running while you switch tabs or workspaces. Closing a session's view stops its CLI, after asking first. When you reopen the app, your drafts and layout come back. To pick up a saved conversation, choose **Resume previous…** in the launcher.

Next: [the workbench layout](/guide/workbench) and [everything the composer does](/guide/agent-sessions).
