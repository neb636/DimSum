# Session activity and undo

A CLI's terminal shows everything as it happens and then scrolls it away. DimSum keeps the parts you need afterwards: what you asked, what the agent answered, what it did to get there, and which files each turn changed, with a way to undo them.

## The Session activity panel

Open **Session activity** in the right sidebar (the pulse icon). It is a digest of the agent session on screen, without the terminal's noise. The panel appears once a session's CLI has started in the workspace, and goes when the last one closes. When you start a new session, the right sidebar opens on Session activity, even if it was closed. To keep the sidebar as it is, turn off **Show Session activity when a session starts** in [Settings ▸ General](/configure/settings#general).

![The Session activity panel beside an agent session, showing a prompt, the agent's answer, its steps and the files the turn changed](/screenshots/session-activity.png)

At the top are the session's status, harness and model. Then:

- **Now**, while a turn runs: the step under way (the command, the file), how long the turn has run, and the agent's to-do list with how far along it is. When the agent waits for you, it says what for, and the panel's button shows a badge even while another panel is open.
- **The session in figures**: turns, lines and files changed, time spent working, and the conversation's cost or tokens when the CLI reports them.
- **First prompt**: what the conversation set out to do, kept in view however long it gets.

Below is the conversation, newest prompt first. Each prompt is followed, in order, by:

| Part | What it shows |
| --- | --- |
| **Your prompt** | As you wrote it, with the files you attached; a picture opens in the [viewer](/guide/attachments#the-picture-viewer). A prompt typed in the terminal is marked **Terminal**. |
| **What the agent said** | Its replies. Its answer, the last thing it said before the turn ended, stands out from what it said along the way. |
| **What it did** | Each run of steps in one line, such as "Ran 3 commands, read r6.jpg, edited tiger.ts +2 −1". Open the line for each step: the command, the file (click to open it), the lines an edit changed, and which steps failed. Pictures the agent looked at or made show as thumbnails. |
| **The turn** | How it ended (completed, interrupted, failed, or waiting for you), how long it took, and the files it changed with lines added and removed. Click a file to open it, or **Undo turn** to put the files back. |

Switch **Show** to **Your prompts** to leave only what you sent.

### Reusing a prompt

On each of your prompts:

- **Show as sent** has the whole prompt as it went to the CLI, with your persona and instructions.
- **Use as draft** puts the prompt and its files back in the composer, after any draft that is already there.
- The **⋯** menu copies it.

### Where it comes from

Your prompts and the turns are what DimSum itself saw. What the agent said and did is read from the CLI's own record of the conversation on your computer:

| Harness | Record |
| --- | --- |
| Claude Code | Its transcript |
| Codex | Its rollout file |
| GitHub Copilot CLI | Its session events |
| OpenCode | Its messages |

Nothing is sent to a model for the panel, and nothing is spent. A CLI [connected as an extension](/extend/agent-cli) keeps no record DimSum reads, so its sessions show your prompts from the composer, the turns and the files they changed.

When you resume a conversation, what its record already holds shows under **Earlier in this conversation**, with prompts as the CLI received them.

When you open a file from the panel, the panel keeps showing that session. If it shows a session that isn't on screen, **Show session** goes back to it. The panel keeps its contents until the session closes; a long session keeps its latest entries, and your prompts longest.

## What a turn changed

A **turn** runs from the agent starting work on a prompt until it is ready again. When the session's folder is under Git, DimSum snapshots it just before a prompt goes and again when the turn ends, so it knows which files the turn changed.

The strip under the terminal then shows **N files changed**. Select it to see the files (click one to open it).

![The files changed by a turn, with Undo turn](/screenshots/turn-changes.png)

The snapshots count every change in the folder during the turn, whoever made it, so an edit you saved in the editor meanwhile counts too. Ignored files aren't included.

The snapshots don't touch your branch, what you've staged or your files. They are kept in the repository under `refs/dimsum/checkpoints/`, the last hundred for each checkout.

## Undo turn

**Undo turn**, in the strip or on a turn in Session activity, puts the files the turn changed back as they were before it:

- Files the turn changed are restored.
- Files the turn created are deleted.
- Nothing else in the folder changes.

If you or someone else edited one of those files after the turn, DimSum asks again before overwriting that edit. **Cancel** leaves every file as it is.

Undo changes files only. It doesn't rewind the agent's conversation, so tell the agent what you undid if you carry on in the same session.
