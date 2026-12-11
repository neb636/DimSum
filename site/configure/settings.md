# Settings

Open Settings with the button at the bottom of the left sidebar. It fills the window: choose a section in its sidebar, and press **Done** or <kbd>Esc</kbd> to go back. Appearance and composer changes apply at once.

## General

The General section groups its settings into **Built-in AI**, **Pull requests**, **Storage and trust** and **AI usage**.

- **Default CLI** runs DimSum’s built-in AI actions, including writing commit messages and naming sessions. You choose the agent session’s harness separately. Harnesses turned off in [AI providers](#ai-providers) aren't offered.
- **Automatically name sessions** is on by default. DimSum uses the Default CLI to generate a short title from up to 8,000 characters of the first submitted composer draft. The title request excludes attachments and instructions added by the composer. Turning this off keeps the first-line excerpt for new sessions.
- **Show pull requests** is on by default. DimSum asks GitHub, through the GitHub CLI (`gh`), for the pull request of each checkout shown in the sidebar, names worktrees after it, and links it from the Source control panel. Turn it off and DimSum never runs `gh`. See [Pull requests](/guide/source-control#pull-requests).
- **Remove attachments for closed views**: deletes attachment copies that belong to views you have closed. Attachments for open views are kept so their conversations still work.
- **Reset workspace execution trust**: forgets which workspaces you trusted. See [Workspace trust](/guide/trust).
- **AI usage**: show or hide the plan-usage meter, and choose which CLIs it shows. See [AI usage and resources](/guide/ai-usage-resources).

Extensions can add their own groups to this section.

## AI providers

Lists every coding harness DimSum supports (Claude Code, Codex, GitHub Copilot CLI and OpenCode), each marked **Ready** when DimSum found its CLI or **Not installed** with how to fix that.

Turn a harness off with its switch to leave it out of the new-session launcher and out of the **Default CLI** list. All harnesses are on by default. A saved conversation still resumes in the harness it ran in, even when that harness is turned off.

## Appearance

- **Theme**: **Light**, **Dark**, or **System**, which follows your Mac's appearance (System Settings ▸ Appearance) and switches when it does. Terminals and the file editor stay dark in every theme.
- **Terminal**: the font and size of terminals and agent sessions. Open terminals change at once.
- **File editor**: the font and size of files opened in a tab and of commit diffs, and the syntax theme, which also colors Markdown previews. Choose from **Gatito** (the default), **One Dark Pro**, **Dracula**, **Tokyo Night**, **Night Owl**, **One Monokai** and **DimSum**, DimSum's original palette. Each is DimSum's closest match to the VS Code theme of that name; each card shows a sample in its colors.

The font lists show the monospace fonts installed on your Mac; **System (SF Mono)** is the default.

## Quick commands

Add, edit, run and delete the shell commands and housekeeping tasks the menu bar item runs, even when the window is closed. **Run** starts a command straight away. See [Menu bar and quick commands](/guide/quick-commands).

## Secrets

The secrets the active workspace's [tasks](/guide/tasks) use, for its repository and every worktree of it: whether each is set and which tasks use it. Set or replace one in a masked field, import them from a `.env` file, or delete one. Values are stored encrypted and are never shown again. See [Tasks and secrets](/guide/tasks#secrets).

## Prompt composer

Show or hide each menu under the prompt, such as **Persona** and **Instructions**. A hidden menu adds nothing to your prompts, even if something was chosen in it, until you show it again. Menus that extensions add are listed here too.

## Personas

Create, edit and delete personas. See [Personas and instructions](/guide/personas-instructions#personas).

## Instructions

Manage the instructions the composer offers in the current workspace:

- Edit any option's label, text, kind and choices.
- Move an option between *Everywhere*, *Shared in repo* and *Only me here*.
- Turn an option on or off for this repository only.
- **Restore default instructions**.

See [Personas and instructions](/guide/personas-instructions#instructions).
