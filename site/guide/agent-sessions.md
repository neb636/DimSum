# Agent sessions

An agent session runs a coding agent's own CLI in a terminal, with DimSum's composer underneath it. DimSum supports Claude Code, Codex, GitHub Copilot CLI and OpenCode, and you can [connect other CLIs](/extend/agent-cli).

The terminal is the real CLI: approvals, slash commands, menus and sign-in all happen there, as they would outside DimSum. The composer is a better place to write prompts, and DimSum keeps track of what each prompt did.

## The launcher

A new agent session view opens on the launcher.

![The launcher, with a tile for each coding harness, Run in and Model](/screenshots/launcher.png)

| Choice | What it does |
| --- | --- |
| **Coding harness** | The CLI to run. It starts as the one you last chose in this workspace or its worktrees. A CLI DimSum can't find is dimmed, with a note on how to install it. |
| **Run in** | **Local checkout** runs the agent in the checkout the session was opened in. **New worktree** gives it its own branch and folder, and the session moves into the new [worktree](/guide/worktrees) when it starts. |
| **Model** and **Effort** | The model to start with, when the harness has a model picker. |

Then select **Start session**, or **Resume previous…** to pick up a saved conversation from that CLI. How each harness resumes is in [Harnesses](/reference/harnesses).

## The composer

![The composer, with a draft, an attached picture and the toolbar](/screenshots/composer.png)

Type your prompt and press <kbd>⌘</kbd><kbd>Enter</kbd> to send it. Plain <kbd>Enter</kbd> adds a new line. Drafts are saved as you type, and come back after a restart.

The toolbar has:

- **Model**, **Effort** and **Mode** pickers, depending on the harness. Choosing **Plan** switches the CLI into its own plan mode for you.
- **Instructions**, a menu that adds standing text to the prompt, including a persona. See [Personas and instructions](/guide/personas-instructions).
- **Interrupt**, which stops what the agent is doing, as <kbd>Esc</kbd> or <kbd>Ctrl</kbd><kbd>C</kbd> would in the CLI.
- **Attach files** (**+**) and **Collapse composer**, which gives the terminal the whole height.

Changing the model of a running session offers **Restart with…**, which restarts the CLI with the new model in a new conversation. Your draft stays. The list of models is refreshed from each CLI about every 30 minutes.

You can [rearrange the toolbar](/configure/settings#layout), pin the instructions you use most, and hide the ones you don't.

### Attachments

Add files with the **+** button, by dragging them onto the composer, or by pasting a screenshot. Click a picture to open it, then mark it up, crop or resize it before you send. See [Attachments and pictures](/guide/attachments).

### Context chips

An extension can add context to every prompt of a session, such as the tab a lab shows or the values you changed. Each piece shows as a chip above the prompt, and goes with each prompt until you remove it with its ×.

## Sending a prompt

When the CLI accepts the first prompt of a new session, the sidebar and tab show an excerpt of it, and DimSum generates a short title in the background with your [Built-in AI](/configure/settings#general) CLI. The title is saved with the view. If generation fails, the excerpt stays.

### While the agent works

You can keep drafting while the agent is busy. When you send, DimSum delivers the prompt through the CLI's own queue or steering, the same way typing it into the terminal would. Copilot and OpenCode don't take prompts mid-turn from the composer; it waits until their turn ends, or you can type in their terminal.

If you typed something in the terminal and didn't send it, DimSum holds your prompt until you send or clear that text. A prompt the CLI suggests in its own empty input doesn't count. If DimSum takes one for your text after all, select **Send anyway**. Text that really is there is sent along with your prompt.

Each send ends one of three ways:

| Result | Meaning |
| --- | --- |
| **Handed to CLI** | The prompt was typed into the CLI and submitted. |
| **Not sent** | The CLI couldn't take input, for example because it was asking you something. Your draft is kept: send it again when the CLI is ready. |
| **Delivery uncertain** | DimSum couldn't confirm the CLI received it. Check the terminal before you send again. |

[Session activity](/guide/session-activity) keeps every prompt you sent, and **Use as draft** brings one back into the composer.

### Checks before sending

Before a prompt goes out, DimSum checks it:

- Prompts over 500,000 characters are refused.
- The CLI's own slash commands are refused in the composer. Type those in the terminal.
- Text that looks like a credential (a private key, or an AWS, GitHub, Anthropic, OpenAI or Slack token) asks **Send this prompt?** first. **Send anyway** sends it, and that prompt isn't used to name the session. This catches common formats only and isn't a full secret scanner.

Extensions can add their own checks; see [Send checks](/extend/sdk).

## Adversarial review

Ask a second agent to look for concrete bugs before the working agent finishes. This works in a trusted Git checkout with the DimSum session command available (macOS or Linux with `curl`). Claude Code and Codex can review. The working agent can use a different CLI.

1. In **Settings → General → Adversarial review**, choose a provider, model, effort and maximum rounds.
2. In Code mode, open **Instructions** and turn on **Adversarial review**. You can override the settings here. The switch and overrides reset after a successful send.
3. Send your task. The working agent is instructed to announce the review and run `dimsum review` before finishing. Open the review indicator beside the session status to see progress, cancel a review or inspect findings.

![Adversarial review controls in the Instructions menu](/screenshots/review-options.png)

The reviewer looks for critical failures (P1), significant regressions (P2) and smaller reproducible defects (P3). The working agent gets the findings directly and settles each one on evidence. It fixes what it can trace or reproduce, rejects what the code disproves and reports anything it can’t settle without changing code for it. A finding is not an order, so a less capable reviewer shouldn’t cause unneeded changes. Two rounds means one initial review and one recheck after fixes. A clean pass ends the review immediately. Each pass has up to 90 seconds and the reviewer has up to three minutes in total. The working agent’s fixes and checks take their own time. Fixes after the last pass may still need verification.

![A review finding and link to the affected line](/screenshots/review-result.png)

**What gets shared.** Your chosen CLI receives a task excerpt (omitted on a send warning), a bounded diff from this live session and relevant code. The reviewer can request a batch of read-only excerpts and literal searches from the same snapshot. Each pass can use up to two model requests against your allowance. Common credential files are excluded and DimSum tries to mask secrets, but source code may still contain sensitive data.

Review includes earlier turns in this live session, even changes already committed. A resumed session starts fresh. Like [turn changes](/guide/session-activity#what-a-turn-changed), snapshots can include edits anyone made during the turn. Use a separate worktree to isolate parallel work. Changes between turns can interrupt the history for a file. Missing history, overlapping sessions, binary files and size limits can all cause partial coverage.

**Review not run** means the agent finished without calling the command. Open the indicator to prepare a follow-up prompt. For an incomplete, outdated or failed review, check Session activity and enable review again on a new prompt. Cancellation stops the reviewer and leaves the working session running.

## What a turn changed

A **turn** runs from the agent starting work on a prompt until it is ready again. In a Git checkout, DimSum notes the state of the folder before each prompt and when the turn ends. The strip under the terminal then shows **N files changed**: select it to see and open the files, or choose **Undo turn** to put them back.

![The files a turn changed, with Undo turn](/screenshots/turn-changes.png)

[Session activity and undo](/guide/session-activity#what-a-turn-changed) explains how this works and what Undo touches.

## Sending code from a file

Select code in the editor and press <kbd>⌘</kbd><kbd>L</kbd>, or choose **Send to Agent…** from the editor's menu. With nothing selected, the current line is sent. Pick an existing session or start a new one. The code, with its file path and line numbers, is added to that session's draft, and isn't sent until you send it.

## Links in the terminal

File paths in the agent's output are links: click one to open the file at that line.

Web links open in your default browser, including long ones that wrap onto the next lines. The first time you click one in a workspace, DimSum asks before opening it. Choose **Open Link** and later links in that workspace open without asking; choose **Cancel** and DimSum asks again next time.

## What agents know about DimSum

Claude Code and Codex sessions that DimSum starts carry a short note: they are running inside DimSum, they should read DimSum's agent reference before changing DimSum itself, and they can run the workspace's tasks with the `dimsum` command (see [Tasks for agents](/guide/tasks#agents-run-tasks)). A [connected CLI](/extend/agent-cli) gets the note too when it has a way to take one. Copilot and OpenCode don't: their instructions come from their own configuration.

The reference is a few short files that ship with DimSum and explain how to add or edit [instructions](/guide/personas-instructions#instructions), turn [extensions](/extend/) on and off, and build an extension. The agent reads a file only when your request needs it, so otherwise only the note sits in its context.

So you can ask the agent directly. For example: "add a repo instruction called Run e2e tests that tells you to run `npm run e2e` before finishing". It writes the option into `.dimsum/instructions.json`, or into `.dimsum/instructions.local.json` if you say it's just for you, and the option appears in the Instructions menu.

The note is passed when the CLI starts (see [Harnesses](/reference/harnesses)), and never written into the CLI's configuration. Sessions you start outside DimSum don't get it. The reference's path is also in `$DIMSUM_REFERENCE` in every terminal and session, so you can point any agent at it; see [Environment variables](/configure/environment#inside-sessions-and-terminals).

## Closing and stopping

Sessions keep running while you switch tabs or workspaces. Closing an agent session's tab stops its CLI. DimSum asks first, because the CLI's own state may not be saved yet.

To see every running session and stop ones whose tab you closed, open the [Resource Manager](/guide/ai-usage-resources#resource-manager).
