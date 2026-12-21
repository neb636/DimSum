# What is DimSum

DimSum is a local workbench for working with coding agents. It runs the agents you already use, such as Claude Code and Codex, in their own command-line interfaces, and puts a prompt composer, a file editor, source control, worktrees and room for your own tools around them.

![The DimSum window with an agent session, its composer and the Session activity panel](/screenshots/workbench-dark.png)

## How it works

Each agent session is the real CLI running in a terminal. DimSum doesn't replace the agent's interface, and it doesn't talk to a model on its own. The composer under the terminal types your prompt into the CLI, so the CLI keeps its own permissions, slash commands, approvals and menus. Anything you can do in the CLI outside DimSum you can still do in its terminal.

Around the sessions, DimSum gives you:

- **Workspaces**: folders you work in, each with its own sessions, terminals and open files.
- **A composer**: drafts, attachments, personas and instructions that shape a prompt before it is sent.
- **Session activity**: what you asked, what the agent said and did, and which files each turn changed, with **Undo turn**.
- **Worktrees**: a branch and folder of its own for each session, so several agents can work in one repository at once.
- **Files and source control**: an editor with previews, search, diffs, commits, branches and pull requests.
- **Commands and keys**: a command palette for everything the app and your extensions can do, with keys you can change.
- **Tasks and programs**: the scripts, development servers and interactive tools a workspace declares, run with your approval and without handing out your keys.
- **Extensions**: TypeScript files that add views, panels, file viewers, commands, composer menus and checks before a prompt is sent. The app reloads them as you save.

These are building blocks. DimSum comes set up for writing software with coding agents, and you shape it to your own work from there: see [Make it yours](/extend/recipes).

## Supported agents

| Agent | Plan mode | Model and effort pickers | Session cost | Plan usage meter |
| --- | --- | --- | --- | --- |
| Claude Code | Yes | Yes | Yes | Yes |
| Codex | Yes | Yes | Yes | Yes |
| GitHub Copilot CLI | In its own terminal | Yes, plus **Auto** | No | No |
| OpenCode | Yes | Yes, from your OpenCode providers | No | No |

Each CLI must be installed and signed in on its own. Other agent CLIs can be [connected as extensions](/extend/agent-cli). The details of each are in [Harnesses](/reference/harnesses).

## Concepts

A few words come up throughout these pages:

| Term | Meaning |
| --- | --- |
| **Workspace** | A folder you added to the sidebar. Usually a Git repository. |
| **Checkout** | In a Git workspace, **Local** (the workspace folder itself) or one of its worktrees. Each checkout has its own tabs. |
| **Worktree** | Another checkout of the same repository, on its own branch, in its own folder. See [Worktrees](/guide/worktrees). |
| **View** | Something open in a tab: an agent session, a terminal, a file, or a view an extension adds. Views are saved with your layout. |
| **Session** | A running program behind a view, such as an agent CLI or a shell. Quitting DimSum stops sessions; reopening it brings the views back. |
| **Harness** | The agent CLI a session runs, such as Claude Code. |
| **Turn** | From the agent starting work on a prompt until it is ready for the next one. |
| **Composer** | The prompt editor under an agent session's terminal. |
| **Instruction** | A switch, choice or text field in the composer that adds text to the prompt. Instructions can be shared with a repository. |
| **Persona** | A block of text that goes before your next prompt, such as a reviewer's role. |
| **Task** | A program a workspace declares in `tasks.json` that DimSum runs for you, a person or an agent, after you approve it. |
| **Trust** | Your permission for a workspace to run code that comes from the repository: Git hooks, its tasks, its extensions. See [Workspace trust](/guide/trust). |
| **Extension** | TypeScript that adds to DimSum, kept in a workspace's `.dimsum/extensions/` or your own `~/.dimsum/extensions/`. |

## Where things live

DimSum keeps your own configuration in `~/.dimsum/`, a workspace's shared configuration in its `.dimsum/` folder, and your drafts, layout and attachments in its profile folder (`~/Library/Application Support/DimSum`). New worktrees go in `~/dimsum/worktrees/`. [Configuration files](/configure/config-files) and [Data and privacy](/reference/privacy) have the details.

## Local first

Everything runs on your computer. DimSum has no account and sends no telemetry. The only network traffic it makes itself is reading your plan usage for the [usage meter](/guide/ai-usage-resources), downloading public model prices for [cost estimates](/guide/ai-usage-resources#session-usage), and, if `gh` is installed and signed in, asking GitHub for each checkout's [pull request](/guide/source-control#pull-requests). Everything else is done by the agent CLIs themselves.

## Next steps

- [Install DimSum](/install), then [start your first session](/first-session).
- Learn [the window](/guide/workbench) and [the composer](/guide/agent-sessions).
- Share instructions, tasks and keys with your team through [configuration files](/configure/config-files).
