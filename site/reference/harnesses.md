# Harnesses

A harness is the program an agent session runs. DimSum runs each one as its real interactive CLI, never in a headless mode, so the CLI's own interface, permissions and approvals all still apply.

| Harness | Id | Executable | Path variable |
| --- | --- | --- | --- |
| Claude Code | `claude.cli` | `claude` | `WORKBENCH_CLAUDE_PATH` |
| Codex | `codex.cli` | `codex` | `WORKBENCH_CODEX_PATH` |
| GitHub Copilot CLI | `copilot.cli` | `copilot` | `WORKBENCH_COPILOT_PATH` |
| OpenCode | `opencode.cli` | `opencode` | `WORKBENCH_OPENCODE_PATH` |
| Local terminal | `terminal.local` | Your shell (`$SHELL`) | |

An agent CLI that isn't here can be [connected as an extension](/extend/agent-cli). Its id is the folder's name and `.agent`, such as `acme-cli.agent`.

Use the ids in [instruction conditions](/configure/config-files#conditions) and in extensions, for example to show an option only for Claude Code.

## What each supports

| | Claude Code | Codex | Copilot CLI | OpenCode |
| --- | --- | --- | --- | --- |
| Model and effort pickers | Yes | Yes | Yes, plus **Auto** | Yes, from your providers |
| **Plan** in the composer | Yes | Yes | No: use Copilot's own controls | Yes |
| Prompts while a turn runs | Queued or steered by the CLI | Queued or steered by the CLI | Waits for the turn; type in the terminal | Waits for the turn; type in the terminal |
| Resume a chosen conversation | Yes | Yes | Yes, in Copilot's picker | The latest in that folder |
| [Session activity](/guide/session-activity) replies and steps | Yes | Yes | Yes | Yes |
| [Session cost](/guide/ai-usage-resources#session-usage) | Yes | Yes | No | No |
| [Plan usage meter](/guide/ai-usage-resources#plan-usage) | Yes | Yes | No | No |
| [Built-in AI](/configure/settings#general) (commit messages, titles) | Yes | Yes | No | No |
| [The DimSum note](/guide/agent-sessions#what-agents-know-about-dimsum) | Yes | Yes | No | No |
| Folder-trust question skipped in a trusted workspace | Yes | Yes | No | No |

## Claude Code

- Model and effort come from the composer's pickers and are passed to `claude` when it starts.
- Attachment folders are passed with `--add-dir`, so Claude Code can read attached files.
- **Plan** uses Claude Code's own plan mode.
- The note that tells the agent it is in DimSum is passed with `--append-system-prompt`.
- Session status (working, ready, needs input) comes from Claude Code's [hooks](https://code.claude.com/docs/en/hooks). DimSum passes them with `--settings` for that session only, so your settings files aren't edited, and your own hooks still run alongside them. They need macOS or Linux with `curl`. If no hook ever reports (when hooks are turned off, for example), DimSum reads the status from the terminal screen instead.
- [Session usage](/guide/ai-usage-resources#session-usage) comes from Claude Code's status line, set the same way for that session only. Your own status line command runs inside it and still shows. A status line that isn't a command is left alone, and no usage shows.
- In a [trusted workspace](/guide/trust), DimSum marks the folder as trusted in `~/.claude.json` (or `$CLAUDE_CONFIG_DIR/.claude.json`), so Claude Code doesn't ask.

## Codex

- Runs `codex` interactively, with the model and effort from the composer.
- **Plan** uses Codex's own `/plan`.
- The note that tells the agent it is in DimSum is passed as `-c developer_instructions=…` for that session only. If your `config.toml` sets `developer_instructions`, DimSum's note takes its place in sessions DimSum starts.
- [Session usage](/guide/ai-usage-resources#session-usage) is read from the conversation file Codex has open. Nothing in Codex's configuration or footer changes.
- In a [trusted workspace](/guide/trust), Codex starts with a one-off setting that trusts the folder, without writing to Codex's config.

## GitHub Copilot CLI

The integration was verified with Copilot CLI 1.0.114.

- Sign in, and answer folder-trust and permission questions, in Copilot's terminal.
- The model list comes from `copilot help config`. Choose a model, or **Auto** to let Copilot pick for each request. Model and effort are passed as `--model` and `--reasoning-effort`.
- Copilot doesn't report which effort levels each model supports, so DimSum offers the same levels for every model. Copilot uses the model's default effort when it doesn't support the one you chose. **Auto** has no effort picker.
- Use Copilot's own controls for Plan mode.
- The composer waits for Copilot to finish its current turn. To queue a prompt during a turn, type it in Copilot's terminal.
- **Resume previous…** opens Copilot's own session picker. Each new conversation gets its own id (`--session-id`), so DimSum reopens exactly that conversation later.
- Copilot may ask in its terminal for access to attached files. Answer there.

## OpenCode

The integration was verified with OpenCode 2.5.0.

- Runs `opencode mini`, OpenCode's minimal interactive interface, because it is the one that takes a model when it starts.
- The model list is read from OpenCode's background service (`opencode api GET /api/model`), which sends nothing to a model: the chat models your OpenCode providers offer, plus **OpenCode default**, the model OpenCode's own configuration chooses.
- The effort picker offers the chosen model's own variants (for example `low`, `high` or `max`). A model without variants, and **OpenCode default**, has no effort picker. Both are passed as `--model=provider/model#variant`.
- Each new conversation gets its own OpenCode session id (`--session=ses_…`), so DimSum resumes exactly that conversation. The minimal interface has no session picker, so **Resume previous…** continues the most recent OpenCode session in that folder.
- **Plan** uses OpenCode's Plan agent. The minimal interface has no key for switching agents, so DimSum picks it in the command menu (<kbd>Ctrl</kbd><kbd>P</kbd> › Switch agent › plan) and checks each step on screen. **Code** switches back to the agent the session started with.
- **Interrupt** presses <kbd>Esc</kbd> twice, because OpenCode's first press only asks "Press esc again to interrupt".
- The composer waits for OpenCode to finish its current turn. To queue a prompt during a turn, type it in OpenCode's terminal.
- Sign in to providers, and answer permission questions, in OpenCode's terminal.
- Worktree names, and the conversations a reopened worktree brings back, come from OpenCode's session list (`opencode api GET /api/session`), which sends nothing to a model. A worktree where an OpenCode session ran is never removed as unused.
- The note that tells the agent it is in DimSum isn't passed to OpenCode: its instructions come from configuration its shared background service reads, not from the launch.

## Signing in

Install each CLI and sign in to it outside DimSum. DimSum never handles your account, and it never accepts sign-in or billing prompts for you. If a CLI isn't found, see [Installation](/install#finding-the-agent-clis) and [Troubleshooting](/reference/troubleshooting).
