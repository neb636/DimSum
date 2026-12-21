# Installation

DimSum runs on macOS with Apple silicon. Other operating systems haven't been tested.

::: warning No downloadable release yet
There are no published builds yet. For now, build DimSum from source. It takes a few minutes.
:::

## Requirements

- macOS on Apple silicon.
- [Node.js](https://nodejs.org/) 24 and npm.
- Xcode Command Line Tools (`xcode-select --install`), to build the native terminal module.
- At least one agent CLI, installed and signed in on its own:

| Agent | Command | Install |
| --- | --- | --- |
| Claude Code | `claude` | [Claude Code docs](https://code.claude.com/docs) |
| Codex | `codex` | [Codex on GitHub](https://github.com/openai/codex) |
| GitHub Copilot CLI | `copilot` | [Install Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) |
| OpenCode | `opencode` | [opencode.ai](https://opencode.ai) |

DimSum doesn't sign you in or ask for an API key. It runs the CLI you already use, with the account that CLI is already signed in to. Before you start DimSum, check that the CLI works on its own: run `claude`, `codex`, `copilot` or `opencode` in a terminal and send it a prompt.

Optional:

- [GitHub CLI](https://cli.github.com/) (`gh`), signed in, to show each checkout's [pull request](/guide/source-control#pull-requests).

## Build and install the app

```sh
git clone https://github.com/neb636/DimSum.git
cd DimSum
npm install
npm run dist
```

`npm install` rebuilds the terminal module for Electron, which can take a minute the first time. `npm run dist` builds a DMG and an app bundle in `release/`, then opens `release/mac-arm64/DimSum.app`. Drag it to your Applications folder to keep it.

The app is signed ad hoc only, so macOS may ask you to confirm the first time you open it. If it refuses to open the app, choose **Open Anyway** in **System Settings ▸ Privacy & Security**. To build only the app bundle, without a DMG, run `npm run dist:dir`.

## Run from source

To work on DimSum itself, run it with live reload instead:

```sh
npm run dev
```

When run this way the app keeps its data in a separate profile (`DimSum Dev`), so it doesn't touch the workspaces of an installed copy.

## Finding the agent CLIs

DimSum looks for `claude`, `codex`, `copilot` and `opencode` on your `PATH`, and in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`, where installers usually put them. Open **Settings ▸ AI providers** to see which it found: each one is marked **Ready** or **Not installed**.

If a CLI is somewhere else, set its path before starting DimSum:

```sh
WORKBENCH_CLAUDE_PATH=/opt/tools/claude npm run dev
```

See [Environment variables](/configure/environment) for the full list.

## Updating

Pull the latest source and build again:

```sh
git pull
npm install
npm run dist
```

Your workspaces, drafts and settings are kept: they live in your profile and in `~/.dimsum`, not in the app.

## Uninstalling

1. Quit DimSum and move `DimSum.app` to the Trash.
2. To remove your data too, delete the profile folder `~/Library/Application Support/DimSum` and your configuration in `~/.dimsum`.
3. Worktrees DimSum made are ordinary Git worktrees in `~/dimsum/worktrees/`. Remove the ones you no longer need with `git worktree remove`, or from [Manage worktrees](/guide/worktrees#cleaning-up-worktrees) before you uninstall.

Secrets for tasks are stored encrypted in the profile, so deleting it deletes them too.

Next: [your first session](/first-session).
