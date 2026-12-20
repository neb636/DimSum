# Agent sessions

An agent session runs a coding agent's own CLI in a terminal, with DimSum's composer underneath it. DimSum supports Claude Code, Codex, GitHub Copilot CLI, and OpenCode.

## The launcher

A new agent session view opens on the launcher. Choose the **coding harness** (it starts as the one you last chose in this workspace or its worktrees), where it should **run** (the checkout it was opened in, or a new worktree that it moves into when it starts), and a **model** if the composer offers a model picker. Then select **Start session**, or **Resume previous…** to pick up a saved conversation from that CLI. See [Your first session](/first-session) for a step-by-step walkthrough.

## GitHub Copilot CLI

Install [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) and select it in the launcher. If DimSum can't find it, set `WORKBENCH_COPILOT_PATH` to the executable's absolute path before starting DimSum. The integration was verified with Copilot CLI 1.0.114.

Sign in and answer folder-trust or permission questions in Copilot's terminal. Choose a Copilot model, or **Auto**, in the composer's model picker, and an effort in its effort picker. Copilot doesn't report which effort levels each model supports, so DimSum offers the same levels for every model; Copilot uses the model's default effort when it doesn't support the one you chose. **Auto** has no effort picker. Use Copilot's native controls for Plan mode. DimSum's composer waits for Copilot to finish its current turn. To queue a prompt during a turn, use Copilot's terminal. Choose **Resume previous…** to select a saved session in Copilot's picker.

## OpenCode

Install [OpenCode](https://opencode.ai) and select it in the launcher. If DimSum can't find it, set `WORKBENCH_OPENCODE_PATH` to the executable's absolute path before starting DimSum. The integration was verified with OpenCode 2.5.0.

DimSum runs OpenCode's minimal interface (`opencode mini`), the one that accepts a model and an effort when it starts. The model picker lists the chat models your OpenCode providers offer, read from OpenCode's background service, plus **OpenCode default**, which uses the model OpenCode's own configuration chooses. The effort picker offers the chosen model's own variants (for example `low`, `high` or `max`). A model without variants, and **OpenCode default**, has no effort picker. Answer permission questions and sign in to providers in OpenCode's terminal. **Plan** in the composer switches OpenCode to its Plan agent through its command menu (<kbd>Ctrl</kbd><kbd>P</kbd> › Switch agent), and **Code** switches back to the agent the session started with. **Interrupt** presses <kbd>Esc</kbd> twice, as OpenCode asks. DimSum's composer waits for OpenCode to finish its current turn. To queue a prompt during a turn, use OpenCode's terminal. The minimal interface has no session picker, so **Resume previous…** continues the most recent OpenCode session in that folder.

The **Default CLI** setting for built-in AI actions and the plan usage display support Claude Code and Codex.

## The composer

The composer toolbar has:

- **Model**, **Effort** and **Mode** pickers depend on the harness. When **Plan** is available in the composer, DimSum switches the CLI's native mode for you.
- **Interrupt**: stops what the agent is doing.
- **Attach files** (+) and **Collapse composer**.

Changing the model of a running session offers **Restart with…**, which restarts the CLI with the new model. The list of models is refreshed from each CLI about every 30 minutes.

Press <kbd>⌘</kbd><kbd>Enter</kbd> to send. Plain <kbd>Enter</kbd> adds a new line.

When the CLI accepts the first composer prompt in a new session, DimSum shows an excerpt in the sidebar and tab. Built-in AI generates a short title in the background, and the title is saved with the view. If generation fails or sending raised a warning, the excerpt stays visible. See [Built-in AI settings](/configure/settings) to choose the CLI or turn automatic naming off.

## Attachments

Add files with the + button, by dragging them onto the composer, or by pasting a screenshot. A prompt can carry up to 10 files of up to 25 MB each. Attachments are copied into your DimSum profile and the agent is given access to them. Remove the copies for closed views from [Settings](/configure/settings).

Click a picture to open it over the whole window. Use the arrows at the sides, or <kbd>←</kbd> and <kbd>→</kbd>, to go through every attachment on the prompt; files that aren't pictures show their name and size. From the top corners you can:

- Pick an attachment from the **Image** menu, which also shows the picture's dimensions and file size.
- Zoom with the **Fit** menu or by pinching.
- **Open** the picture in its default app, show it in Finder or copy it.
- Save a copy somewhere else.

The bar under the picture edits it:

- **Markup**: draw, add text, arrows, lines, rectangles and ellipses, and erase marks. The slider on the left sets the size. With **Select**, drag a mark to move it, double-click text to rewrite it, or press <kbd>⌫</kbd> to remove it. <kbd>⌘</kbd><kbd>Z</kbd> undoes.
- **Crop**: drag the corners or edges to choose what to keep, and drag inside the area to move it. The menu in the bar holds it to a square, the original proportions or another set ratio. <kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> move the area by a pixel, with <kbd>⇧</kbd> they resize it, and <kbd>↵</kbd> saves.
- **Resize**: type a width or height, or pick 25%, 50% or 75%. Turn off the lock to change the proportions.

**Save** puts the edited copy on the prompt in place of the picture. The file you attached isn't changed. PNG, JPEG and WebP pictures keep their format; others, such as GIF and SVG, are saved as a still PNG. Press <kbd>Esc</kbd> to leave an edit, and again to close the viewer.

## Context chips

An extension can add context to every prompt of a session, such as the tab a lab shows or the values you changed. Each piece shows as a chip above the prompt, and goes with each prompt until you remove it with its ×.

## What a turn changed, and Undo

A turn runs from the agent starting to work on a prompt until it is ready again. When the session's folder is under Git, DimSum snapshots it just before a prompt goes and again when the turn ends, so it knows which files the turn changed. The status strip under the terminal then shows **N files changed**. Click it to see the files (click one to open it), and **Undo turn** to put them back as they were before the turn. The [Session activity](#session-activity) panel has the same for every turn of the session, with the lines each file gained and lost. Files the turn created are deleted, and nothing else in the folder changes.

If you or someone else edited one of those files after the turn, DimSum asks again before overwriting that edit. Cancel leaves every file as it is.

The snapshots count every change in the folder during the turn, whoever made it. Ignored files aren't included. They don't touch your branch, what you've staged or your files: they are kept under `refs/dimsum/checkpoints/` in the repository, the last hundred for each checkout.

## Sending while the agent works

You can draft while the agent is busy. When you send, DimSum delivers the prompt through the CLI's own queue or steering, the same way typing it into the terminal would. Each send ends one of three ways:

| Result | Meaning |
| --- | --- |
| Handed to CLI | The prompt was typed into the CLI and submitted. |
| Not sent | The CLI couldn't take input. Your draft is kept, so send it again when the CLI is ready. |
| Delivery uncertain | DimSum couldn't confirm the CLI received it. Check the terminal before sending again. |

The [Session activity](#session-activity) panel keeps every prompt you sent, and **Use as draft** brings one back into the composer.

## Session activity

The **Session activity** panel in the right sidebar (the pulse icon) is a digest of the agent session you are looking at: what you asked, what the agent answered, and what it did to get there, without the terminal's noise. It appears once a session's CLI has started in the workspace, and goes when the last one closes.

At the top are the session's status, harness and model. Then:

- **Now**, while a turn runs: the step under way (the command, the file), how long the turn has run, and the agent's to-do list with how far along it is. When the agent waits for you, it says what for, and the panel's button in the sidebar shows a badge even while another panel is open.
- **The session in figures**: turns, lines and files changed, time spent working, and the conversation's cost or tokens when the CLI tells.
- **First prompt**: what the conversation set out to do, kept in view however long it gets.

Below is the conversation, newest prompt first. Each prompt is followed, in order, by:

- **Your prompt**, as you wrote it, with the files you attached. A picture opens in the viewer. A prompt typed in the terminal is marked **Terminal**. **Show as sent** has the whole prompt as it went, with your persona and instructions. **Use as draft** puts the prompt and its files back in the composer, after any draft that is already there. The **⋯** menu copies it.
- **What the agent said**. Its answer, the last thing it said before the turn ended, stands out from what it said along the way.
- **What it did**, each run of steps in one line, such as "Ran 3 commands, read r6.jpg, edited tiger.ts +2 −1". Open the line for each step: the command, the file (click to open it), the lines an edit changed, and which steps failed. Pictures the agent looked at or made show as thumbnails.
- **The turn**: how it ended (completed, interrupted, failed, or waiting for you), how long it took and the files it changed, with lines added and removed. Click a file to open it, or **Undo turn** to put the files back.

**Your prompts** above the conversation leaves only what you sent.

What the agent said and did is read from the CLI's own record of the conversation on your computer (Claude Code's transcript, Codex's rollout, Copilot's session events, OpenCode's messages). Nothing is sent to the model for it and nothing is spent. A CLI added by an extension keeps no record DimSum reads: its sessions show your prompts from the composer, the turns and the files they changed.

When you resume a conversation, what its record already holds shows under **Earlier in this conversation**, with prompts as the CLI received them. When you open a file from the panel, it keeps showing that session. If it shows a session that isn't the current tab, **Show session** goes back to it. The panel's contents are kept until the session closes; a long session keeps its latest entries, and your prompts longest.

## Checks before sending

Before a prompt goes out, DimSum checks it:

- Prompts over 500,000 characters are refused.
- The CLI's own slash commands are refused in the composer. Type those in the terminal.
- Text that looks like a credential (a private key, or an AWS, GitHub, Anthropic, OpenAI or Slack token) triggers a warning. This check catches common formats only and is not a full secret scanner.

Extensions can add their own checks. See [Extensions](/extend/).

## Sending code from a file

Select code in a file and press <kbd>⌘</kbd><kbd>L</kbd>, or choose **Send to Agent…** from the editor menu. With nothing selected, the current line is sent. Pick an existing session or start a new one. The code is added to that session's draft and isn't sent until you send it.

## Links in the terminal

File paths in the agent's output are links. Click one to open the file at that line.

Web links the agent prints open in your default browser, including long ones that wrap onto the next lines. The first time you click one in a workspace, DimSum asks before opening it. Choose **Open Link** and later links in that workspace open without asking. Choose **Cancel** and DimSum asks again next time.

## What agents know about DimSum

Every agent session DimSum starts carries a short note: it is running inside DimSum, before changing DimSum itself it should read DimSum's agent reference, and it can run the workspace's tasks with the `dimsum` command (see [Tasks for agents](/guide/tasks#agents-run-tasks)). The reference is a few short files that ship with DimSum and explain how to add or edit [instructions](/guide/personas-instructions#instructions), turn [extensions](/extend/) off or on, and build an extension. The agent reads a file only when your request needs it, so the note is all that sits in its context otherwise.

So you can ask the agent directly, for example "add a repo instruction called Run e2e tests that tells you to run `npm run e2e` before finishing". It writes the option into `.dimsum/instructions.json`, or into `.dimsum/instructions.local.json` if you say it's just for you, and the option appears in the Instructions menu.

The note is passed when the CLI starts (see [Harnesses](/reference/harnesses)), not written to the CLI's configuration. Sessions you start outside DimSum don't get it. The reference's path is also in `$DIMSUM_REFERENCE` in every terminal; see [Environment variables](/configure/environment#inside-sessions-and-terminals).

## Closing and stopping

Closing an agent session's view stops its CLI. DimSum asks first, because the CLI's own state may not be saved yet. Sessions keep running while you switch tabs or workspaces.
