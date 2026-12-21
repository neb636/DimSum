# Extensions

An extension is a TypeScript file that adds to DimSum. You write it in the workspace or in your own `~/.dimsum` folder, and the app loads it as soon as you save it, or any file it imports. You don't need to build, install or restart anything.

DimSum's own features use the same API, so an extension can do what the built-in panels and menus do.

::: tip New to extensions?
Start with [Your first extension](/extend/first-extension), a ten-minute walkthrough, or see [Make it yours](/extend/recipes) for complete setups that use tasks, keys and extensions together.
:::

## What an extension can add

- **Views**: new tab types in the + menu, such as a level editor or a dashboard.
- **Panels**: new sections in the right sidebar.
- **Widgets** in the status bar, the sidebar, the composer toolbar or Settings.
- **Composer menus**: toggles, choices and text fields that add to the prompt, like [instructions](/guide/personas-instructions#instructions).
- **Prompt contributors**: text added to every prompt.
- **Context menu items** for workspaces, views, files and selected text.
- **Send checks**: guards that warn about a prompt, or block it, before it is sent.
- **Commands and events**: commands with checked arguments (which agents can call with `dimsum command` when you allow it), the app's public commands, and reactions when views open, close or change status. A command with a title shows in the [command palette](/guide/command-palette), which asks for the arguments it needs.
- **Keys**: default keys for its commands, single or in sequence, which you can move in Settings ▸ Keyboard shortcuts.
- **Questions**: ask for a line of text or a choice from a list in the app's own box, the one the command palette uses.
- **File viewers**: another way to show files of some kind inside the file's tab, such as a table for a CSV or a scene's hierarchy, beside the code.
- **View state and status**: a view saves its own state (it comes back after a restart), renames its tab and shows a live status such as working or needs you.
- **Notifications**: messages in the corner of the window, with progress and buttons, which can also reach your system's notifications when you look away.
- **Workspace files**: read and write text and binary files, change a file safely while an agent edits it too, and hear when files change.
- **Source control**: the workspace's branch, its changed files and a file's last committed text.
- **Tasks and secrets**: run the scripts the workspace declares in `tasks.json`, with live output, progress, cancel and the files they changed, and keep the API keys they need out of the extension's reach. See [Tasks and secrets](/guide/tasks).
- **Terminal programs**: open an interactive program the workspace declares (a REPL, a console, an engine's command line) in a tab you type into. See [Terminal programs](/guide/tasks#terminal-programs).
- **Services**: development servers the workspace declares in `tasks.json`, started for the view that shows them, one per worktree, and shared on your local network when you allow it. See [Services](/guide/tasks#services).
- **Local previews**: show a page from a development server on your machine (`127.0.0.1` or `localhost`) inside a view. Through the page bridge the page can call what the extension allows (its own methods, running tasks, saving a file, a screenshot of itself, filling in an agent's prompt) and hear about task runs, file changes and agent turns. See [Showing a local page](/extend/sdk#showing-a-local-page).
- **Agent sessions inside a view**: a real agent session drawn beside the extension's own content, in the same folder, with its composer, terminal and an **Open in tab** button. The extension can fill in the prompt, add context chips and attachments, follow each turn and the files it changed, and offer Undo. See [Agent sessions](/extend/sdk#agent-sessions).
- **The open sessions**: the workspace's agent sessions, with the harness, folder, conversation and what each is doing, for an extension that lists them, hands one off or follows them from elsewhere.
- **Layout**: a resizable split of two panes, and another view drawn inside an extension's view.

[Make it yours](/extend/recipes) shows how these fit together for game, data and hardware work, and for reaching other tools and machines.

## Where extensions live

| Folder | Who it is for | Runs |
| --- | --- | --- |
| `<workspace>/.dimsum/extensions/<name>/index.tsx` | Everyone who works in the workspace. Check it in. | Only after you [trust the workspace](/guide/trust). |
| `~/.dimsum/extensions/<name>/index.tsx` | You, in every workspace. | Only the version you [allowed](#allowing-your-own-extensions). |

A folder in `~/.dimsum/extensions/` with an `extension.json` is something else: a package that [connects another agent CLI](/extend/agent-cli). It never runs in the app's window.

A workspace extension's contributions appear only in its own workspace, and its section in Settings shows while that workspace is the active one. Two worktrees of the same repository each run their own copy.

## Allowing your own extensions

Your own extensions run in every workspace with the same access DimSum has, and any agent can write to `~/.dimsum/extensions/`. So DimSum asks you before one runs, and again when it changes. A notification names the ones that wait. Press **Allow…** beside the extension in **Settings ▸ Extensions**: a system dialog shows which files it was built from, or which changed since you last allowed it. Only allow code you wrote or have read.

- Extensions you had before DimSum started asking wait once, like new ones. Nothing was deleted or turned off.
- When one changes, the version you allowed keeps running until the window reloads or DimSum closes. After that, the extension waits for you.
- While you work on one, turn on **Develop** beside it. After you agree, every save runs at once, including what agents save there, until DimSum closes or you turn it off.
- An update of DimSum can build an extension differently. DimSum then asks again, and says that the files are the same.

On macOS, the system may ask once whether DimSum can use its own key in your keychain. It protects the record of what you allowed. If you refuse, your extensions wait to be allowed again.

## The Extensions panel

![The Extensions panel listing built-in and workspace extensions](/screenshots/extensions-panel.png)

The Extensions panel in the right sidebar lists **Built in**, **Yours everywhere** and the workspace's own extensions. From it you can:

- turn any extension on or off, which is saved in [`settings.json`](/configure/config-files#settingsjson). Your own extensions are turned off in `~/.dimsum/settings.json`, which covers every workspace;
- **Trust workspace**, to let its extensions run;
- **Allow…** one of your own extensions, or turn on **Develop** for it;
- **Reload extensions**;
- create a **New workspace extension**. See [Your first extension](/extend/first-extension).

[**Settings ▸ Extensions**](/configure/settings#extensions) shows the same lists with the same switches.

## When something goes wrong

- If an extension's `activate` throws, nothing it registered stays behind, and the panel shows the error.
- A view that fails while rendering shows its error in place. The rest of the app keeps working.
- A save that doesn't compile is reported, and the last version that compiled keeps running.

## The status file

After every build and activation, DimSum writes `.status.json` into the extension's folder (`.dimsum/extensions/<name>/.status.json`, or the same under `~/.dimsum/extensions/` for your own extensions). An agent that has just saved the extension reads it to see whether the extension is running, and can fix an error without asking you to read the panel.

```json
{ "status": "failed", "error": "Unexpected token (12:4)", "at": "2026-11-14T18:02:11.000Z" }
```

`status` is `running`, `failed`, `waiting-for-trust`, `waiting-for-approval` or `disabled`. `error` and `stack` appear when it failed, and `at` is when the file was written. It is a report only: don't edit it. DimSum keeps it out of Git by adding `.status.json` to `.dimsum/.gitignore`.

## Asking an agent to write one

Agents can write extensions too, and often the quickest way to one is to describe what you want. DimSum writes `.dimsum/AGENTS.md` into the workspace and sets `DIMSUM_GUIDE` in every session, so the agent can read the [SDK guide](/extend/sdk). Claude Code and Codex sessions are [pointed at it](/guide/agent-sessions#what-agents-know-about-dimsum) automatically. With other agents, ask them to read the file named in `$DIMSUM_GUIDE` first.

For example: "Add a workspace extension with a panel that lists the TODO comments in `src/`, and opens the file at the line when I click one." The agent writes it, reads the extension's [status file](#the-status-file) to check it runs, and fixes its own errors.
