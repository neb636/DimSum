# Session overview and undo

A CLI's terminal shows everything as it happens and then scrolls it away. DimSum keeps the parts you need: what you asked, what the agent answered, what it did to get there, and which files each turn changed, with a way to undo them.

## Overview and Terminal

A running agent session shows one of two things, switched with the control above it or with <kbd>⇧</kbd><kbd>⌘</kbd><kbd>O</kbd>:

- **Overview**: a digest of the conversation in the terminal's colors, without its noise.
- **Terminal**: the CLI itself, for its own menus, slash commands and questions.

The CLI keeps running the same way behind either one, and the composer below works in both. Each session remembers which you chose. Sessions open on the overview; **Show sessions as** in [Settings ▸ General](/configure/settings#general) changes that.

![A session's overview, showing a prompt, the agent's answer, its steps and the files the turn changed, with the session's status line below it](/screenshots/session-overview.png)

While a turn runs, a line under the conversation says what the agent is doing this moment (the command, the file), how long the turn has run, and how far along its to-do list is. When the agent waits for you, the line says what for, and **Answer in terminal** takes you there. An orange dot on **Terminal** says the same.

## The conversation

The conversation reads from top to bottom, with the latest next to the composer. The overview follows it until you scroll back; **Latest** returns. Each prompt is followed, in order, by:

| Part | What it shows |
| --- | --- |
| **Your prompt** | As you wrote it, with the files you attached; a picture opens in the [viewer](/guide/attachments#the-picture-viewer). A prompt typed in the terminal is marked **Terminal**. |
| **What the agent said** | Its replies. Its answer, the last thing it said before the turn ended, stands out from what it said along the way. Once you send another prompt, what led to the earlier answer folds into one line you can open. |
| **What it did** | Each run of steps in one line, such as "Ran 3 commands, read r6.jpg, edited tiger.ts +2 −1". Open the line for each step: the command, the file (click to open it), the lines an edit changed, and which steps failed. Pictures the agent looked at or made show as thumbnails. |
| **The turn** | How it ended (completed, interrupted, or failed), how long it took, and the files it changed with lines added and removed. Click a file to open it, or **Undo turn** to put the files back. |

## The status line

One line below the overview, and below the terminal, sums up the session:

- **Figures**: the model, turns, working time, and the conversation's cost or tokens when the CLI reports them. A narrow window leaves out the time and the cost.
- **Files**: how many files the session's turns changed, with lines added and removed. Select it for the list; click a file to open it.
- **Prompts**: how many prompts the session has. Select it for the list; click one to go to it in the overview.

## Reusing a prompt

On each of your prompts:

- **Show as sent** has the whole prompt as it went to the CLI, with your persona and instructions.
- **Use as draft** puts the prompt and its files back in the composer, after any draft that is already there.
- The **⋯** menu copies it.

## Where it comes from

Your prompts and the turns are what DimSum itself saw. What the agent said and did is read from the CLI's own record of the conversation on your computer:

| Harness | Record |
| --- | --- |
| Claude Code | Its transcript |
| Codex | Its rollout file |
| GitHub Copilot CLI | Its session events |
| OpenCode | Its messages |

Nothing is sent to a model for the overview, and nothing is spent. A CLI [connected as an extension](/extend/agent-cli) keeps no record DimSum reads, so its sessions show your prompts from the composer, the turns and the files they changed, and open on their terminal.

When you resume a conversation, what its record already holds shows under **Earlier in this conversation**, with prompts as the CLI received them.

When you open a file from the overview and come back, it is where you left it. The overview keeps its contents until the session closes; a long session keeps its latest entries, and your prompts longest.

## What a turn changed

A **turn** runs from the agent starting work on a prompt until it is ready again. When the session's folder is under Git, DimSum snapshots it just before a prompt goes and again when the turn ends, so it knows which files the turn changed.

The strip above the composer then shows **N files changed**. Select it to see the files (click one to open it).

![The files changed by a turn, with Undo turn](/screenshots/turn-changes.png)

The snapshots count every change in the folder during the turn, whoever made it, so an edit you saved in the editor meanwhile counts too. Ignored files aren't included.

The snapshots don't touch your branch, what you've staged or your files. They are kept in the repository under `refs/dimsum/checkpoints/`, the last hundred for each checkout.

## Undo turn

**Undo turn**, in the strip or on a turn in the overview, puts the files the turn changed back as they were before it:

- Files the turn changed are restored.
- Files the turn created are deleted.
- Nothing else in the folder changes.

If you or someone else edited one of those files after the turn, DimSum asks again before overwriting that edit. **Cancel** leaves every file as it is.

Undo changes files only. It doesn't rewind the agent's conversation, so tell the agent what you undid if you carry on in the same session.
