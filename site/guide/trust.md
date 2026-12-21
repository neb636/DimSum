# Workspace trust

Opening a repository shouldn't run its code. DimSum asks before anything from the repository runs, and remembers your answer.

## What needs trust

Some things DimSum does run code that comes from the repository, not from DimSum. Before the first of these runs in a workspace, DimSum asks **Trust workspace?**:

- Source-control actions, which can run Git hooks, filters and configured helpers.
- AI change preparation, such as generating a commit message.
- Workspace extensions in `<workspace>/.dimsum/extensions/`, which run inside the app with the same access the app has.
- [Tasks](/guide/tasks) the workspace declares, [terminal programs](/guide/tasks#terminal-programs) included. Trust alone doesn't let one run: DimSum also asks you to allow each new or changed command.
- The workspace's own [key bindings](/guide/command-palette#keys). Until you trust it, only your keys and the defaults apply. Even then a repository's shared file can't take your editing and window keys, such as ⌘C or ⌘W, and can only run commands the command palette lists.

- Copying ignored files listed in `.worktreeinclude` into a new [worktree](/guide/worktrees#bringing-ignored-files-along).

Browsing files, editing them and running agent sessions don't need trust. The agent CLIs have permissions of their own, below.

Only trust repositories you know. DimSum remembers your answer for that folder and for its [worktrees](/guide/worktrees).

## Trust and the agent CLIs

Claude Code and Codex each ask whether to trust a folder the first time they start in it. When you have trusted a workspace in DimSum, an agent session started in it or in one of its worktrees skips that question: DimSum marks the folder as trusted for Claude Code in its `~/.claude.json` (or `$CLAUDE_CONFIG_DIR/.claude.json`), and starts Codex with a one-off setting that trusts the folder without writing to Codex's config. Folders you haven't trusted in DimSum still get the CLI's own question. DimSum also marks its own attachments folder as trusted for Claude Code, so a session that can read your attached files doesn't ask about that folder; it holds only files you attached.

GitHub Copilot CLI and OpenCode manage folder trust and tool permissions in their own terminals. Answer their questions there.

Otherwise trust in DimSum doesn't change what the agent CLIs may do. Their approval prompts for commands and edits still decide what the agent can run.

## Resetting trust

**Settings ▸ General ▸ Reset workspace execution trust** forgets every workspace you have trusted and stops their workspace extensions. Running agent sessions keep their own permissions, and folders already marked as trusted for Claude Code stay trusted there. DimSum asks again the next time it needs trust.

Your own extensions in `~/.dimsum/extensions/` don't depend on a workspace's trust. DimSum asks you to allow each one, and asks again when it changes. See [Allowing your own extensions](/extend/#allowing-your-own-extensions).
