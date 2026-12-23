# DimSum reference for agents

You are running in a session that DimSum started. DimSum is a local agent workbench: it opens workspaces (folders, often git worktrees), runs agent CLIs and terminals in them, and offers a prompt composer with appended instructions and extensions. This folder tells you how to change DimSum itself on the person's behalf. Read only the topic you need.

| The person asks you to… | Read |
| --- | --- |
| Add, change or remove an appended instruction (an option in the composer's Instructions menu) | `instructions.md` |
| Turn a DimSum extension off or back on | `settings.md` |
| Set up or run adversarial review | [Adversarial review](review.md) |
| Turn automatic session titles off or on | `settings.md` |
| Add, change or remove a quick command (a shell command or folder clean-up in DimSum's menu bar item) | `quick-commands.md` |
| Change a keyboard shortcut, or give a key to a command or a task | `keybindings.md` |
| Build or change a view, panel, file viewer, menu, command (with its key) or send check inside DimSum | `extensions.md` |
| Connect an agent CLI that DimSum doesn't support | Tell them to press **Add a CLI…** in **Settings ▸ AI providers**, which opens a session in the new extension's folder. The guide for that session is `agent-provider.md`. |
| Declare a script DimSum may run (a task in `.dimsum/tasks.json`), or explain a secret it needs | `tasks.md` |
| Have DimSum run a development server for a view (a service in `.dimsum/tasks.json`) | `tasks.md` |
| Put an interactive program (a REPL, a database shell, a device console) in a tab they type into (a terminal program in `.dimsum/tasks.json`) | `tasks.md` |
| Have a script show what it is doing, or that it waits for them, on its tab | `tasks.md` |
| Start this workspace's dev server, run a declared task that needs a stored secret (or that they ask for by name), or call a command an extension offers you (the `dimsum` command) | `tasks.md` |
| Have new worktrees get ignored files such as `.env` | Below |

## Where DimSum's files live

Configuration is plain JSON in three layers. Later layers win for options with the same `id`.

| Layer | File | Use it for |
| --- | --- | --- |
| Yours | `$DIMSUM_HOME/<name>.json` (normally `~/.dimsum/`) | The person's own setting in every workspace. |
| Workspace | `<workspace>/.dimsum/<name>.json` | Everyone who works in this repository. Commit it with the change. |
| Local | `<workspace>/.dimsum/<name>.local.json` | Just this person, just this workspace. Never commit it. |

- When the workspace is a git worktree, the local layer is read from the main checkout's `.dimsum/`, not the worktree's. Find it with `git rev-parse --path-format=absolute --git-common-dir` (its parent folder).
- The files must be ordinary files: DimSum ignores a `.dimsum` that is, or contains, a symbolic link.
- DimSum watches the files and picks up a save at once. An invalid file is flagged in the app and ignored until fixed, so always leave valid JSON behind. Each file must stay under 2 MB.
- Write `.dimsum/.gitignore` only to add rules; DimSum keeps `*.local.*`, `.status.json`, `.sdk/` and `node_modules/` in it.

## Files new worktrees get

A new worktree has only the files git tracks. To have DimSum copy ignored files into each worktree it creates, list them in `.worktreeinclude` at the repository's root, in `.gitignore` syntax (for example `.env`, `config/*.local.json`). A file is copied only when git ignores it and `.worktreeinclude` matches it, and only in a trusted workspace. Symbolic links and files already there are skipped. Commit the file so it applies to everyone.

## Setting a workspace up for the person's kind of work

DimSum's parts are meant to be combined for the work at hand (a game, a data project, a board), mostly as data you can write: tasks, terminal programs and services in `tasks.json`, keys in `keybindings.json`, what agents are told in `instructions.json`, and an extension for what the person should see (a file viewer, a view, a command). Start with the JSON: it needs no code and the person approves every program it declares. The guide named in `$DIMSUM_GUIDE` starts with a table of which part fits which need.

## Files panel

In the Files panel, the person can move a file, folder or selection by dragging it onto a folder, or into the blank space below the tree to move it to the workspace root. The file menu's **Undo Move** reverses it.

## What files can't change

Personas, appearance (theme, terminal and editor fonts, syntax theme), composer layouts and their repository overrides, the workspace list, open views, drafts and workspace trust live in DimSum's own profile, not in files you should edit. Tell the person to change them in the app (personas: **Settings ▸ Prompt composer ▸ Personas**; theme, fonts and syntax theme: **Settings ▸ Appearance**; composer menus: **Settings ▸ Prompt composer**; trust: DimSum's **Trust workspace?** prompt).
