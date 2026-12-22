# Troubleshooting

Find the symptom, then the fix. If something here doesn't help, [open an issue](https://github.com/neb636/DimSum/issues) with what you did, what you expected and what happened.

## Installing

### `npm install` fails building the terminal module

Install the Xcode Command Line Tools (`xcode-select --install`) and check that `node --version` says 24. Then delete `node_modules` and run `npm install` again.

### macOS won't open the app

The app you build is signed ad hoc only. Open **System Settings ▸ Privacy & Security** and choose **Open Anyway** for DimSum.

## Agent sessions

### A harness is dimmed in the launcher, or marked Not installed

DimSum couldn't find the CLI. Apps started from the Dock or Finder get a short `PATH`, so DimSum also looks in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`. If yours is elsewhere:

1. Find it: run `which claude` (or `codex`, `copilot`, `opencode`) in a terminal.
2. Start DimSum with its path, for example `WORKBENCH_CLAUDE_PATH=/opt/tools/claude`. See [Environment variables](/configure/environment).

**Settings ▸ AI providers** shows what DimSum found. A harness you turned off there isn't offered either.

### The CLI asks me to sign in, or to trust the folder

Answer in the terminal, as you would outside DimSum. DimSum never signs in or accepts billing questions for you. Claude Code and Codex skip their folder-trust question in a workspace you have [trusted in DimSum](/guide/trust#trust-and-the-agent-clis).

### My prompt says Not sent

The CLI couldn't take input when you sent, usually because it was asking you something, such as a permission question. Look at the terminal and answer it; your draft is kept, so send it again once the CLI is ready.

### My prompt says Delivery uncertain

DimSum typed the prompt but couldn't confirm the CLI took it. Check the terminal before you send it again, so the agent doesn't get it twice. If the prompt is still in the CLI's input (Claude Code may show it as `[Pasted text #1 +7 lines]`), press <kbd>Enter</kbd> there to send it.

### The composer refuses my prompt

- **A slash command**: type the CLI's own commands, such as `/compact`, in the terminal.
- **Too long**: prompts are limited to 500,000 characters. Attach a long text as a file instead.
- **A warning about a credential**: the prompt contains something that looks like a key or token. Remove it, or choose **Send anyway** if it is a false alarm.
- **An extension's check**: the message names the extension. See [Extensions](/extend/).

### The session's status looks wrong

DimSum reads Claude Code's status from its hooks, which need `curl`, and the other CLIs' status from their screen. If a CLI changes how its screen looks, DimSum may not recognize it until it is updated. The terminal is always the CLI itself, so you can carry on there. **Interrupt** in the composer, or <kbd>Esc</kbd> in the terminal, stops a turn.

### My session restarted in a new conversation

Changing the model of a running session and choosing **Restart with…** starts a new conversation. To go back to the old one, start a session and choose **Resume previous…**.

## Session activity and usage

### Session activity shows my prompts but not what the agent said

What the agent said and did is read from the CLI's own record of the conversation. A CLI [connected as an extension](/extend/agent-cli) has no record DimSum reads. For the built-in CLIs, the record appears once the CLI has written it, which can take a moment after the turn starts.

### Undo turn is missing

DimSum can tell which files a turn changed only in a Git checkout. Run `git init` in the workspace, or work in a repository.

### The plan usage meter is empty or shows an error

The meter covers Claude Code and Codex. It reads Claude Code's usage with the credentials Claude Code already has, from `CLAUDE_CONFIG_DIR` if you set it, so sign in to Claude Code first. Select the meter and choose **Refresh**. You can hide a CLI's meter in **Settings ▸ General ▸ AI usage**.

### No cost shows beside a session

Session cost covers Claude Code and Codex. For Claude Code it comes through the status line: if your own status line isn't a command, DimSum leaves it alone and shows no cost. For Codex, a model with no published price shows tokens instead. See [Session usage](/guide/ai-usage-resources#session-usage).

## Source control and worktrees

### Pull requests don't show

DimSum asks GitHub through the GitHub CLI. Install [`gh`](https://cli.github.com/), run `gh auth login`, and check that **Settings ▸ General ▸ Show pull requests** is on. Choose **Refresh changes** in the Source control panel to ask straight away.

### A new worktree is missing my `.env`

A worktree only has the files Git tracks. List the ignored files it needs in `.worktreeinclude`, and [trust the workspace](/guide/trust) so DimSum may copy them. See [Bringing ignored files along](/guide/worktrees#bringing-ignored-files-along). For API keys, [Secrets](/guide/tasks#secrets) are safer.

### My worktrees disappeared after I moved the repository

DimSum reconnects them the next time it lists them: open **Manage Worktrees…** on the workspace.

## Tasks and configuration

### A task doesn't run

- The workspace must be [trusted](/guide/trust).
- The first run of a new or changed task asks you to allow it, in a system dialog. Look for it behind other windows.
- A task that needs a secret that isn't set stops before it starts and names it. Set it in **Settings ▸ Secrets**.
- If `tasks.json` isn't valid, DimSum reports it and uses none of it until it is fixed. A field DimSum doesn't know makes the file invalid.

### A change to a `.dimsum` file has no effect

DimSum reports a file that isn't valid JSON, or doesn't match the format, and doesn't use it until it is fixed. It also won't read a `.dimsum` folder, or a file in it, that is a symbolic link. Files over 2 MB are refused. See [Configuration files](/configure/config-files).

### A key binding doesn't work

Open **Settings ▸ Keyboard shortcuts**. It lists bindings DimSum couldn't use, with the reason. A workspace's keys apply only once you trust it, and a checked-in file can't take keys such as <kbd>⌘</kbd><kbd>C</kbd> or <kbd>⌘</kbd><kbd>W</kbd>. Keys wait while a dialog is open.

## Extensions

### A workspace extension doesn't run

Open the Extensions panel. It says why:

- **Waiting for trust**: choose **Trust workspace**.
- **Failed**: the error is shown, and the last version that compiled keeps running. The same error is in the extension's `.status.json`, where an agent can read it.
- **Off**: turn it back on in the panel; it is listed in a `settings.json`.

### My own extension is waiting

Your own extensions in `~/.dimsum/extensions/` wait until you allow them, and again after each change. Press **Allow…** beside it in **Settings ▸ Extensions**. While you work on one, turn on **Develop**. If macOS asks whether DimSum may use its key in your keychain, allow it, or your extensions wait to be allowed again. See [Allowing your own extensions](/extend/#allowing-your-own-extensions).

## Starting over

- To try something without touching your real workspaces, start DimSum with `WORKBENCH_USER_DATA_DIR` set to an empty folder.
- **Settings ▸ General ▸ Reset workspace execution trust** forgets every workspace you trusted.
- To start completely fresh, quit DimSum and delete its profile folder, `~/Library/Application Support/DimSum`. Your `~/.dimsum` configuration and your repositories aren't touched. See [Data and privacy](/reference/privacy).
